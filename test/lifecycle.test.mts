// @ts-nocheck
/**
 * 生命周期：插件卸载 / 热重载时旧通道必须停掉（issue #3 问题 1），
 * 以及整轮思考期间「正在输入」持续续期、轮次结束后停止（issue #3 问题 2）。
 * 不访问真实微信：startMonitor / sendTyping / agent 均打桩。
 */

import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { WeixinChannel, apply, Config, TYPING_KEEPALIVE_MS } from '../src/index.mjs'
import { WeixinHub } from '../src/hub.mjs'
import { createStore } from '../src/creds.mjs'

const DEAD = 'http://127.0.0.1:9'
const BOT = 'botlife1@im.bot'
const FROM = 'lifecycle-user@im.wechat'
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const tmpDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'wx-life-'))

/* ------------------------------ 问题 1：卸载 / 重载 ------------------------------ */

/** 只模拟 cordis fiber 的 effect 语义：卸载时逆序执行 effect 返回的 disposer；不发 'dispose' 事件。 */
function makeFiberCtx() {
  const disposers = []
  const registry = { list: () => [], create: async () => ({ id: 'ws', sessionIds: [] }), insertBefore: async () => {} }
  const ctx = {
    on: () => () => {},
    get: (name) => (name === 'workspaceRegistry' ? registry : undefined),
    logger: { info() {}, warn() {}, error() {} },
    effect(execute) {
      const dispose = execute()
      disposers.push(dispose)
      return dispose
    },
    provide(name, value) { ctx[name] = value },
    tools: { register: () => () => {} },
    connection: { rpc: { handle: () => () => {} } },
    async unload() {
      for (const dispose of disposers.splice(0).reverse()) await dispose?.()
    },
  }
  return ctx
}

function writeBot(dir) {
  fs.writeFileSync(path.join(dir, 'bots.json'), JSON.stringify({
    version: 2,
    bots: [{ id: BOT, bot_token: 'tok-life', baseurl: DEAD, ilink_bot_id: BOT, ilink_user_id: 'scanner@im.wechat', loggedInAt: 1, enabled: true }],
  }))
}

/** 把长轮询换成「等到被 abort 才退出」的假循环，并记录启动过的通道实例。 */
function stubMonitor(t) {
  const started = []
  const realStart = WeixinChannel.prototype.startMonitor
  WeixinChannel.prototype.startMonitor = async function () {
    started.push(this)
    this.monitorRunning = true
    const signal = this.monitorAbort.signal
    if (!signal.aborted) await new Promise((r) => signal.addEventListener('abort', r, { once: true }))
    if (this.monitorAbort.signal === signal) this.monitorRunning = false
  }
  t.after(async () => {
    WeixinChannel.prototype.startMonitor = realStart
    for (const ch of started) await ch.stop()
  })
  return started
}

const pluginConfig = (dir) => ({ stateDir: dir, cwd: path.join(dir, 'workspace'), replyMode: 'full', replyTimeoutMs: 60_000, maxChunk: 1500, sendIntervalMs: 0 })

test('插件卸载（fiber unload）会停掉所有通道的长轮询', async (t) => {
  const started = stubMonitor(t)
  const dir = tmpDir()
  writeBot(dir)
  const ctx = makeFiberCtx()
  apply(ctx, pluginConfig(dir))
  assert.equal(started.length, 1)
  const [ch] = started
  assert.equal(ch.monitorRunning, true)

  await ctx.unload()

  assert.equal(ch.stopped, true, '卸载后通道应已 stop')
  assert.equal(ch.monitorAbort.signal.aborted, true, '长轮询应被 abort')
  assert.equal(ch.monitorRunning, false)
})

test('同一状态目录再次 apply（热重载）时，先停掉上一轮残留的通道', async (t) => {
  const started = stubMonitor(t)
  const dir = tmpDir()
  writeBot(dir)
  const first = makeFiberCtx()
  apply(first, pluginConfig(dir))
  // 模拟旧 fiber 的清理没跑到：不调用 first.unload()，直接再 apply 一轮
  const second = makeFiberCtx()
  apply(second, pluginConfig(dir))

  assert.equal(started.length, 2)
  const [oldCh, newCh] = started
  assert.equal(oldCh.stopped, true, '旧通道应被新一轮 apply 停掉')
  assert.equal(newCh.stopped, false, '新通道照常运行')
  assert.equal(newCh.monitorRunning, true)
  await second.unload()
})

test('hub.dispose：停掉所有通道，并把延迟中的最近消息立即落盘', async (t) => {
  const started = stubMonitor(t)
  const dir = tmpDir()
  writeBot(dir)
  const store = createStore(dir)
  const cfg = pluginConfig(dir)
  const ctx = makeFiberCtx()
  const hub = new WeixinHub(ctx, cfg, store, { createChannel: (s, o) => new WeixinChannel(ctx, cfg, s, o) })
  hub.logSink = () => {}
  hub.noteActivity(BOT, FROM, { lastMessageAt: 42, preview: 'hi', direction: 'inbound' })
  assert.ok(hub.activityTimer, '最近消息应在延迟落盘中')

  await hub.dispose()

  assert.equal(hub.activityTimer, null)
  assert.deepEqual(store.loadActivity()[BOT][FROM].preview, 'hi')
  assert.equal(started[0].stopped, true)
})

test('已停止的通道不再处理排队中的入站消息', async () => {
  const store = { loadCredentials: () => null, loadSessionMap: () => ({}), loadBuf: () => '', saveBuf: () => {}, saveSessionMap: () => {}, saveCredentials: () => {} }
  const ch = new WeixinChannel({ on: () => () => {}, get: () => undefined, logger: console }, { cwd: '/tmp', replyMode: 'full', replyTimeoutMs: 60_000, maxChunk: 1500, sendIntervalMs: 0 }, store)
  ch.creds = { bot_token: 'tok', baseurl: DEAD }
  ch.getTypingTicket = async () => ''
  let ensured = false
  ch.ensureAgentFor = async () => { ensured = true; return { id: 's', followup() {} } }
  const replies = []
  ch.sendReply = async (to, token, text) => { replies.push(text); return true }
  ch.stopped = true
  await ch.handleInbound({ from: FROM, to: BOT, contextToken: 'c', text: 'hi', hasText: true })
  assert.equal(ensured, false, '停止后的旧实例不应再访问 agents 服务')
  assert.deepEqual(replies, [], '也不应回复任何错误')
})

/* ------------------------------ 问题 2：正在输入续期 ------------------------------ */

function makeTypingChannel() {
  const store = { loadCredentials: () => null, loadSessionMap: () => ({}), loadBuf: () => '', saveBuf: () => {}, saveSessionMap: () => {}, saveCredentials: () => {} }
  const ch = new WeixinChannel({ on: () => () => {}, get: () => undefined, logger: console }, { cwd: '/tmp', replyMode: 'full', replyTimeoutMs: 60_000, maxChunk: 1500, sendIntervalMs: 0 }, store)
  ch.creds = { bot_token: 'tok', baseurl: DEAD }
  ch.logSink = () => {}
  ch.typingKeepaliveMs = 10 // 直接覆盖实例属性，绕过 1 秒下限，让测试快速跑完
  // 与真实 getTypingTicket 一致：取到后缓存，stopTyping(status=2) 读缓存
  ch.getTypingTicket = async (userId) => { ch.typingTickets.set(userId, 'ticket-1'); return 'ticket-1' }
  const typing = []
  ch.sendTyping = async (args) => { typing.push(args.status) }
  const replies = []
  ch.sendReply = async (to, token, text) => { replies.push(text); return true }
  let followed = null
  ch.ensureAgentFor = async () => ({ id: 'session-typing', options: {}, followup(m) { followed = m } })
  return { ch, typing, replies, followed: () => followed }
}

const countStatus = (list, s) => list.filter((x) => x === s).length

test('整轮思考期间持续续发「正在输入」，轮次结束后停止续期并取消', async () => {
  const { ch, typing, replies, followed } = makeTypingChannel()
  const done = ch.handleInbound({ from: FROM, to: BOT, contextToken: 'c', text: '慢慢想', hasText: true })
  await sleep(60)
  assert.ok(countStatus(typing, 1) >= 3, `思考期间应多次续发 status=1，实际 ${countStatus(typing, 1)} 次`)

  const msg = followed()
  assert.ok(msg, '应已把消息交给代理')
  ch.handleSessionEvent({ id: 'session-typing' }, { type: 'turn/start', data: { turn: 1 } })
  ch.handleSessionEvent({ id: 'session-typing' }, { type: 'user/message', data: { id: msg.id } })
  ch.handleSessionEvent({ id: 'session-typing' }, { type: 'assistant/message', data: { turn: 1, step: 1, message: { content: [{ type: 'text', text: '想好了' }] } } })
  ch.handleSessionEvent({ id: 'session-typing' }, { type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } })
  await done

  const afterEnd = countStatus(typing, 1)
  await sleep(50)
  assert.equal(countStatus(typing, 1), afterEnd, '轮次结束后不应再续发')
  assert.equal(countStatus(typing, 2), 1, '应只取消一次')
  assert.deepEqual(replies, ['想好了'])
})

test('通道 stop 时停止所有「正在输入」续期', async () => {
  const { ch, typing } = makeTypingChannel()
  ch.handleInbound({ from: FROM, to: BOT, contextToken: 'c', text: '想想', hasText: true })
  await sleep(30)
  assert.ok(countStatus(typing, 1) >= 2)
  await ch.stop()
  const afterStop = countStatus(typing, 1)
  await sleep(50)
  assert.equal(countStatus(typing, 1), afterStop, 'stop 后不应再续发')
  for (const p of ch.pending.values()) clearTimeout(p.timer)
})

test('会话准备失败时也停止「正在输入」续期', async () => {
  const { ch, typing, replies } = makeTypingChannel()
  ch.ensureAgentFor = async () => { throw new Error('boom') }
  await ch.handleInbound({ from: FROM, to: BOT, contextToken: 'c', text: 'hi', hasText: true })
  const after = countStatus(typing, 1)
  await sleep(40)
  assert.equal(countStatus(typing, 1), after, '失败返回后不应再续发')
  assert.equal(countStatus(typing, 2), 1)
  assert.match(replies[0], /会话准备失败/)
})

test('通道 dispose 时清掉进行中轮次的超时定时器，旧实例不会在稍后发「处理超时」', async () => {
  const { ch, replies } = makeTypingChannel()
  ch.cfg.replyTimeoutMs = 40
  let cancelled = false
  ch.ensureAgentFor = async () => ({ id: 'session-typing', options: {}, followup() {}, cancel() { cancelled = true } })
  const done = ch.handleInbound({ from: FROM, to: BOT, contextToken: 'c', text: '想想', hasText: true })
  await sleep(10)
  assert.equal(ch.pending.size, 1)
  await ch.dispose()
  await done
  await sleep(60)
  assert.equal(ch.pending.size, 0)
  assert.deepEqual(replies, [], '卸载后不应再发超时提示')
  assert.equal(cancelled, false, '卸载后不应再取消 DSH 里的会话轮次')
})

test('hub.dispose 幂等：重复调用不会用旧快照覆盖最近消息', async (t) => {
  stubMonitor(t)
  const dir = tmpDir()
  writeBot(dir)
  const store = createStore(dir)
  const cfg = pluginConfig(dir)
  const ctx = makeFiberCtx()
  const hub = new WeixinHub(ctx, cfg, store, { createChannel: (s, o) => new WeixinChannel(ctx, cfg, s, o) })
  hub.logSink = () => {}
  hub.noteActivity(BOT, FROM, { lastMessageAt: 1, preview: 'old', direction: 'inbound' })
  await hub.dispose()
  // 新一轮 hub 写入了更新的最近消息
  store.saveActivity({ [BOT]: { [FROM]: { lastMessageAt: 2, preview: 'new', direction: 'inbound' } } })
  await hub.dispose()
  assert.equal(store.loadActivity()[BOT][FROM].preview, 'new')
})

test('「正在输入」续期间隔：默认 3 秒，可配置为 1 秒，低于 1 秒被拒绝', () => {
  assert.equal(TYPING_KEEPALIVE_MS, 3_000)
  assert.equal(Config({}).typingKeepaliveMs, 3_000)
  assert.equal(Config({ typingKeepaliveMs: 1_000 }).typingKeepaliveMs, 1_000)
  assert.throws(() => Config({ typingKeepaliveMs: 500 }))

  const store = { loadCredentials: () => null, loadSessionMap: () => ({}), loadBuf: () => '', saveBuf: () => {}, saveSessionMap: () => {}, saveCredentials: () => {} }
  const ctx = { on: () => () => {}, get: () => undefined, logger: console }
  const base = { cwd: '/tmp', replyMode: 'full', replyTimeoutMs: 60_000, maxChunk: 1500, sendIntervalMs: 0 }
  assert.equal(new WeixinChannel(ctx, base, store).typingKeepaliveMs, 3_000, '未配置时用默认值')
  assert.equal(new WeixinChannel(ctx, { ...base, typingKeepaliveMs: 1_000 }, store).typingKeepaliveMs, 1_000)
  assert.equal(new WeixinChannel(ctx, { ...base, typingKeepaliveMs: 10 }, store).typingKeepaliveMs, 1_000, '绕过 schema 传入过小值时兜底为 1 秒')
})

test('准备会话期间通道被停（热重载）：不再把消息交给代理，也不再挂超时定时器', async () => {
  const { ch, replies } = makeTypingChannel()
  let release
  const gate = new Promise((r) => { release = r })
  let followed = false
  ch.ensureAgentFor = async () => { await gate; return { id: 'session-typing', options: {}, followup() { followed = true } } }
  const done = ch.handleInbound({ from: FROM, to: BOT, contextToken: 'c', text: '慢慢想', hasText: true })
  await sleep(10)
  await ch.dispose()
  release()
  await done
  assert.equal(followed, false, '旧实例不应再把消息交给代理')
  assert.equal(ch.pending.size, 0, '不应留下待回复记录和超时定时器')
  assert.deepEqual(replies, [])
})

test('hub 卸载后 noteActivity 不再安排落盘，不会用旧快照覆盖新一轮的最近消息', async (t) => {
  stubMonitor(t)
  const dir = tmpDir()
  writeBot(dir)
  const store = createStore(dir)
  const cfg = pluginConfig(dir)
  const ctx = makeFiberCtx()
  const hub = new WeixinHub(ctx, cfg, store, { createChannel: (s, o) => new WeixinChannel(ctx, cfg, s, o) })
  hub.logSink = () => {}
  await hub.dispose()
  store.saveActivity({ [BOT]: { [FROM]: { lastMessageAt: 2, preview: 'new', direction: 'inbound' } } })
  hub.noteActivity(BOT, FROM, { lastMessageAt: 1, preview: 'stale', direction: 'outbound' })
  assert.equal(hub.activityTimer, null, '卸载后不应再安排延迟落盘')
  assert.equal(store.loadActivity()[BOT][FROM].preview, 'new')
})
