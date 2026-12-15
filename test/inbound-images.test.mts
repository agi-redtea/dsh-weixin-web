// @ts-nocheck
/**
 * 入站图片：固定路径保存、按模型能力自动交给模型、看不了图时先存着等用户提问、多选连发合并成一轮。
 * 不访问真实微信：下载、附件服务、代理均打桩。
 */

import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { FILE_DIR, IMAGE_DIR, isImageFileName, safeFileName, safePeerDir, saveInboundFile, saveInboundImage } from '../src/inbound-media.mjs'
import { InboundBatcher, mergeInbound } from '../src/inbound-batch.mjs'
import { WeixinChannel, Config } from '../src/index.mjs'

const tmpDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'wx-img-'))
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xdb, 1, 2, 3])
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

/* ------------------------------ 固定路径保存 ------------------------------ */

test('safePeerDir：取微信 id 本地部分并去掉不安全字符', () => {
  assert.equal(safePeerDir('o9cq807dznGkTbwKZl3Q0b@im.wechat'), 'o9cq807dznGkTbwKZl3Q0b')
  assert.equal(safePeerDir('../../etc/passwd@x'), 'etc_passwd')
  assert.equal(safePeerDir(''), 'unknown')
})

test('saveInboundImage：存到 根目录/weixin-images/联系人/日期/时分秒-序号.扩展名，按真实格式定扩展名', async () => {
  const root = tmpDir()
  const now = new Date(2026, 11, 15, 9, 5, 7)
  const p1 = await saveInboundImage({ root, peerId: 'alice@im.wechat', bytes: JPEG, now, seq: 1 })
  const p2 = await saveInboundImage({ root, peerId: 'alice@im.wechat', bytes: PNG, now, seq: 2 })
  assert.equal(p1, path.join(root, IMAGE_DIR, 'alice', '2026-12-15', '090507-1.jpg'))
  assert.equal(p2, path.join(root, IMAGE_DIR, 'alice', '2026-12-15', '090507-2.png'))
  assert.deepEqual(fs.readFileSync(p1), JPEG)
})

test('saveInboundImage：重名时不覆盖，自动加后缀', async () => {
  const root = tmpDir()
  const now = new Date(2026, 11, 15, 9, 5, 7)
  const a = await saveInboundImage({ root, peerId: 'bob@im.wechat', bytes: JPEG, now, seq: 1 })
  const b = await saveInboundImage({ root, peerId: 'bob@im.wechat', bytes: JPEG, now, seq: 1 })
  assert.notEqual(a, b)
  assert.ok(fs.existsSync(a) && fs.existsSync(b))
})

/* ------------------------------ 连发合并 ------------------------------ */

const img = (from, p) => ({ from, to: 'bot@im.bot', contextToken: `ctx-${p}`, text: '', voiceText: '', images: [{ encrypt_query_param: p }], image: { encrypt_query_param: p }, files: [], videos: [], voices: [] })
const txt = (from, t) => ({ from, to: 'bot@im.bot', contextToken: `ctx-${t}`, text: t, voiceText: '', images: [], files: [], videos: [], voices: [], hasText: true })

test('mergeInbound：图片按顺序合并，文字拼接，用最后一条的 context_token', () => {
  const m = mergeInbound([img('u', 'p1'), img('u', 'p2'), txt('u', '这两张有什么区别')])
  assert.deepEqual(m.images.map((i) => i.encrypt_query_param), ['p1', 'p2'])
  assert.equal(m.image.encrypt_query_param, 'p1')
  assert.equal(m.text, '这两张有什么区别')
  assert.equal(m.contextToken, 'ctx-这两张有什么区别')
  assert.equal(m.hasText, true)
})

test('InboundBatcher：窗口内连续的纯图片合并成一次处理', async () => {
  const out = []
  const b = new InboundBatcher({ windowMs: 30, onFlush: (m) => out.push(m) })
  b.push(img('u', 'p1'))
  b.push(img('u', 'p2'))
  await sleep(10)
  b.push(img('u', 'p3'))
  assert.equal(out.length, 0, '窗口内先不处理')
  await sleep(60)
  assert.equal(out.length, 1)
  assert.deepEqual(out[0].images.map((i) => i.encrypt_query_param), ['p1', 'p2', 'p3'])
})

test('InboundBatcher：图片后面紧跟文字时立即连同图片一起处理', () => {
  const out = []
  const b = new InboundBatcher({ windowMs: 10_000, onFlush: (m) => out.push(m) })
  b.push(img('u', 'p1'))
  b.push(txt('u', '看看这张'))
  assert.equal(out.length, 1)
  assert.equal(out[0].text, '看看这张')
  assert.equal(out[0].images.length, 1)
  b.clear()
})

test('InboundBatcher：单独的文字立即处理；不同联系人互不合并；窗口为 0 时不合并', () => {
  const out = []
  const b = new InboundBatcher({ windowMs: 10_000, onFlush: (m) => out.push(m) })
  b.push(txt('u', 'hi'))
  assert.equal(out.length, 1)
  b.push(img('a', 'p1'))
  b.push(txt('b', '你好'))
  assert.equal(out.length, 2, 'b 的文字不带上 a 的图片')
  assert.equal(out[1].images.length, 0)
  b.clear()

  const direct = []
  const off = new InboundBatcher({ windowMs: 0, onFlush: (m) => direct.push(m) })
  off.push(img('u', 'p1'))
  off.push(img('u', 'p2'))
  assert.equal(direct.length, 2)
})

test('InboundBatcher：clear 丢弃还在等待的批次，不再处理', async () => {
  const out = []
  const b = new InboundBatcher({ windowMs: 20, onFlush: (m) => out.push(m) })
  b.push(img('u', 'p1'))
  b.clear()
  await sleep(40)
  assert.equal(out.length, 0)
})

/* ------------------------------ 接入通道 ------------------------------ */


const FROM = 'alice@im.wechat'
const media = (p) => ({ encrypt_query_param: p, aes_key: '' })

function makeChannel(config = {}, { vision = false } = {}) {
  const store = { loadCredentials: () => null, loadSessionMap: () => ({}), loadBuf: () => '', saveBuf: () => {}, saveSessionMap: () => {}, saveCredentials: () => {} }
  const cwd = tmpDir()
  const ch = new WeixinChannel({ on: () => () => {}, get: () => undefined, logger: console }, {
    cwd, replyMode: 'full', replyTimeoutMs: 60_000, maxChunk: 1500, sendIntervalMs: 0, ...config,
  }, store)
  ch.logSink = () => {}
  ch.sent = []
  ch.sendReply = async (to, _ctx, text) => { ch.sent.push(text); return true }
  ch.getTypingTicket = async () => ''
  ch.downloadImageBytes = async () => JPEG
  ch.visionAsked = 0
  ch.supportsVision = async () => { ch.visionAsked += 1; return ch.vision }
  ch.vision = vision
  ch.savedImages = []
  ch.ctx.attachments = {
    imageLimits: { maxImageBytes: 10 * 1024 * 1024 },
    saveImage: async (input) => { ch.savedImages.push(input); return { attachmentId: `img-${ch.savedImages.length}` } },
    saveFile: async (input) => ({ attachmentId: 'f', name: input.name }),
  }
  ch.followed = []
  // 模拟代理正常接下这一轮：记录消息后立即结算 pending，不等真实的 turn/end
  ch.ensureAgentFor = async () => ({ id: 'session-i', options: {}, followup(u) {
    ch.followed.push(u)
    queueMicrotask(() => {
      const pend = ch.pending.get(u.id)
      if (!pend) return
      clearTimeout(pend.timer)
      ch.pending.delete(u.id)
      pend.resolve()
    })
  } })
  return { ch, cwd }
}

const imageMsg = (...ps) => ({ from: FROM, to: 'bot@im.bot', contextToken: 'c', text: '', voiceText: '', images: ps.map(media), image: media(ps[0]), files: [], videos: [], voices: [] })
const textMsg = (t) => ({ from: FROM, to: 'bot@im.bot', contextToken: 'c', text: t, voiceText: '', images: [], files: [], videos: [], voices: [], hasText: true })
const savedFiles = (cwd) => {
  const base = path.join(cwd, IMAGE_DIR)
  return fs.existsSync(base) ? fs.readdirSync(base, { recursive: true }).filter((f) => /\.(jpg|png)$/.test(f)) : []
}

test('配置项：imageMode 默认 auto，inboundMergeMs 默认 3000', () => {
  assert.equal(Config({}).imageMode, 'auto')
  assert.equal(Config({ imageMode: 'file' }).imageMode, 'file')
  assert.equal(Config({}).inboundMergeMs, 3000)
})

test('看不了图 + 只发图片：图片存到固定路径，回一句确认，不跑模型；下一条文字连同图片路径交给模型', async () => {
  const { ch, cwd } = makeChannel()
  await ch.handleInbound(imageMsg('p1', 'p2'))
  assert.equal(savedFiles(cwd).length, 2, '两张图都落地')
  assert.equal(ch.followed.length, 0, '不跑模型')
  assert.equal(ch.sent.length, 1)
  assert.match(ch.sent[0], /收到 2 张图片/)
  assert.match(ch.sent[0], /已保存/)

  await ch.handleInbound(textMsg('这两张是什么'))
  assert.equal(ch.followed.length, 1)
  const u = ch.followed[0]
  assert.ok(u.content.every((b) => b.type !== 'image'), '不进视觉通道')
  const text = u.content.map((b) => b.text ?? '').join('\n')
  assert.match(text, /这两张是什么/)
  for (const f of savedFiles(cwd)) assert.ok(text.includes(path.join(cwd, IMAGE_DIR, f)), `带上保存路径 ${f}`)
  assert.match(text, /看不了图/)
  assert.equal(ch.pendingImages.size, 0, '用过就清掉')
})

test('能看图：图片落地，同时作为 image 块交给模型，并附上保存路径', async () => {
  const { ch, cwd } = makeChannel({}, { vision: true })
  await ch.handleInbound(imageMsg('p1'))
  assert.equal(savedFiles(cwd).length, 1)
  const u = ch.followed[0]
  assert.deepEqual(u.content.map((b) => b.type), ['text', 'image'])
  assert.ok(u.content[0].text.includes(path.join(cwd, IMAGE_DIR)))
  assert.deepEqual(ch.savedImages[0].data, JPEG)
})

test('imageMode=file：即使模型能看图也只给路径，不进视觉通道', async () => {
  const { ch, cwd } = makeChannel({ imageMode: 'file' }, { vision: true })
  await ch.handleInbound({ ...imageMsg('p1'), text: '存一下', hasText: true })
  assert.equal(savedFiles(cwd).length, 1)
  const u = ch.followed[0]
  assert.ok(u.content.every((b) => b.type !== 'image'))
  assert.equal(ch.savedImages.length, 0)
  assert.equal(ch.visionAsked, 0, 'file 模式不需要探测模型能力')
})

test('先发图（当时看不了图），之后换成看图模型再提问：从保存的文件读出图片交给模型', async () => {
  const { ch } = makeChannel()
  await ch.handleInbound(imageMsg('p1'))
  ch.vision = true
  await ch.handleInbound(textMsg('现在能看了吗'))
  const u = ch.followed[0]
  assert.deepEqual(u.content.map((b) => b.type), ['text', 'image'])
  assert.deepEqual(ch.savedImages[0].data, JPEG, '读的是落地文件的内容')
})

test('待处理图片超过有效期就不再带上', async () => {
  const { ch } = makeChannel()
  await ch.handleInbound(imageMsg('p1'))
  ch.pendingImages.get(FROM).at -= 24 * 60 * 60 * 1000
  await ch.handleInbound(textMsg('你好'))
  const text = ch.followed[0].content.map((b) => b.text ?? '').join('\n')
  assert.doesNotMatch(text, new RegExp(IMAGE_DIR))
})

test('多选连发：receiveInbound 把窗口内的几张图合成一次处理', async () => {
  const { ch } = makeChannel({ inboundMergeMs: 30 })
  const handled = []
  ch.handleInbound = async (msg) => { handled.push(msg) }
  ch.receiveInbound(imageMsg('p1'))
  ch.receiveInbound(imageMsg('p2'))
  ch.receiveInbound(imageMsg('p3'))
  await sleep(80)
  assert.equal(handled.length, 1)
  assert.deepEqual(handled[0].images.map((i) => i.encrypt_query_param), ['p1', 'p2', 'p3'])
})

test('通道 stop 时丢弃还在合并窗口里的消息', async () => {
  const { ch } = makeChannel({ inboundMergeMs: 30 })
  const handled = []
  ch.handleInbound = async (msg) => { handled.push(msg) }
  ch.receiveInbound(imageMsg('p1'))
  await ch.stop()
  await sleep(60)
  assert.equal(handled.length, 0)
})

/* ------------------------------ 文件与视频 ------------------------------ */

test('safeFileName：只留文件名本身，去掉路径和控制字符', () => {
  assert.equal(safeFileName('报告.pdf'), '报告.pdf')
  assert.equal(safeFileName('../../etc/passwd'), 'passwd')
  assert.equal(safeFileName('a\\b\u0000c.txt'), 'b_c.txt')
  assert.equal(safeFileName(''), 'file')
  assert.equal(safeFileName('..'), 'file')
})

test('isImageFileName：按扩展名识别以文件形式发来的图片', () => {
  for (const n of ['a.jpg', 'B.JPEG', 'c.png', 'd.gif', 'grok.webp']) assert.equal(isImageFileName(n), true, n)
  for (const n of ['a.pdf', 'b.zip', 'webp', 'c.svg', '']) assert.equal(isImageFileName(n), false, n)
})

test('saveInboundFile：存到 根目录/weixin-files/联系人/日期/原文件名，重名加后缀不覆盖', async () => {
  const root = tmpDir()
  const now = new Date(2026, 11, 15, 9, 5, 7)
  const a = await saveInboundFile({ root, peerId: 'alice@im.wechat', bytes: Buffer.from('1'), name: '报告.pdf', now })
  const b = await saveInboundFile({ root, peerId: 'alice@im.wechat', bytes: Buffer.from('2'), name: '报告.pdf', now })
  assert.equal(a, path.join(root, FILE_DIR, 'alice', '2026-12-15', '报告.pdf'))
  assert.equal(b, path.join(root, FILE_DIR, 'alice', '2026-12-15', '报告-1.pdf'))
  assert.equal(fs.readFileSync(a, 'utf8'), '1')
  assert.equal(fs.readFileSync(b, 'utf8'), '2')
})

const fileMsg = (name, p = 'f1') => ({ from: FROM, to: 'bot@im.bot', contextToken: 'c', text: '', voiceText: '', images: [], files: [{ encrypt_query_param: p, name, size: 10 }], videos: [], voices: [] })

test('普通文件存到工作区 weixin-files，模型拿到保存路径，不再另存 DSH 附件', async () => {
  const { ch, cwd } = makeChannel()
  await ch.handleInbound(fileMsg('报告.pdf'))
  const u = ch.followed[0]
  assert.deepEqual(u.content.map((b) => b.type), ['text'])
  const saved = path.join(cwd, FILE_DIR)
  assert.ok(u.content[0].text.includes(saved), '带上保存路径')
  assert.match(u.content[0].text, /报告\.pdf/)
  assert.equal(fs.readdirSync(saved, { recursive: true }).filter((f) => f.endsWith('报告.pdf')).length, 1)
})

test('以文件形式发来的图片按图片处理：存进 weixin-images，能看图就交给模型看', async () => {
  const { ch, cwd } = makeChannel({}, { vision: true })
  await ch.handleInbound(fileMsg('grok.webp'))
  assert.equal(savedFiles(cwd).length, 1, '落在 weixin-images')
  assert.ok(!fs.existsSync(path.join(cwd, FILE_DIR)), '不进 weixin-files')
  assert.deepEqual(ch.followed[0].content.map((b) => b.type), ['text', 'image'])
})

test('以文件形式发来的图片、模型看不了图：和普通图片一样先存着等提问', async () => {
  const { ch } = makeChannel()
  await ch.handleInbound(fileMsg('截图.png'))
  assert.equal(ch.followed.length, 0)
  assert.match(ch.sent[0], /收到 1 张图片/)
})

test('视频存到工作区 weixin-files，看图模型额外看封面', async () => {
  const { ch, cwd } = makeChannel({}, { vision: true })
  await ch.handleInbound({ from: FROM, to: 'bot@im.bot', contextToken: 'c', text: '', voiceText: '', images: [], files: [], voices: [],
    videos: [{ encrypt_query_param: 'v1', size: 10, thumb: { encrypt_query_param: 't1' } }] })
  const u = ch.followed[0]
  assert.deepEqual(u.content.map((b) => b.type), ['text', 'image'])
  const videos = fs.readdirSync(path.join(cwd, FILE_DIR), { recursive: true }).filter((f) => f.endsWith('.mp4'))
  assert.equal(videos.length, 1)
  assert.ok(u.content[0].text.includes(videos[0].split(path.sep).pop()))
})

test('纯媒体进入合并等待时先记一行日志，便于确认消息已经到达', async () => {
  const { ch } = makeChannel({ inboundMergeMs: 30 })
  const logs = []
  ch.logSink = (_level, line) => logs.push(line)
  ch.handleInbound = async () => {}
  ch.receiveInbound(imageMsg('p1', 'p2'))
  assert.ok(logs.some((l) => /收到.*\[图片×2\].*合并/.test(l)), logs.join('\n'))
  await ch.stop()
})

/* ------------------------------ Bugbot 评审跟进 ------------------------------ */

test('合并窗口里的图片 + 紧跟的引用回复：被引用的图片也要下载交给模型', async () => {
  const { ch } = makeChannel({}, { vision: true })
  const downloads = []
  ch.downloadImageBytes = async (a) => { downloads.push(a.encryptQueryParam); return JPEG }
  const quoteReply = { ...textMsg('和这张比呢'), quote: { text: '[图片]', media: { kind: 'image', encrypt_query_param: 'qi' } } }
  await ch.handleInbound(mergeInbound([imageMsg('p1'), quoteReply]))
  assert.deepEqual(downloads.sort(), ['p1', 'qi'])
  assert.equal(ch.followed[0].content.filter((b) => b.type === 'image').length, 2)
})

test('被引用的媒体和本条已有的媒体相同时不重复下载', async () => {
  const { ch } = makeChannel({}, { vision: true })
  const downloads = []
  ch.downloadImageBytes = async (a) => { downloads.push(a.encryptQueryParam); return JPEG }
  const msg = { ...imageMsg('p1'), text: '看看', hasText: true, quote: { text: '[图片]', media: { kind: 'image', encrypt_query_param: 'p1' } } }
  await ch.handleInbound(msg)
  assert.deepEqual(downloads, ['p1'])
})

test('safeFileName：按 UTF-8 字节截断长文件名，保留扩展名并给重名后缀留余量', async () => {
  const long = `${'很长的中文文件名'.repeat(20)}.pdf`
  const safe = safeFileName(long)
  assert.ok(Buffer.byteLength(safe) <= 200, `${Buffer.byteLength(safe)} 字节`)
  assert.ok(safe.endsWith('.pdf'))
  const root = tmpDir()
  const a = await saveInboundFile({ root, peerId: 'u@im.wechat', bytes: Buffer.from('1'), name: long })
  const b = await saveInboundFile({ root, peerId: 'u@im.wechat', bytes: Buffer.from('2'), name: long })
  assert.ok(fs.existsSync(a) && fs.existsSync(b), '长中文名和它的重名后缀都能保存')
})

test('交给代理失败时，暂存的图片放回待处理，用户重发文字时还能带上', async () => {
  const { ch } = makeChannel()
  await ch.handleInbound(imageMsg('p1'))
  ch.ensureAgentFor = async () => ({ id: 'session-i', options: {}, followup() { throw new Error('agent gone') } })
  await ch.handleInbound(textMsg('这张是什么'))
  assert.match(ch.sent.at(-1), /处理失败/)
  assert.equal(ch.pendingImages.get(FROM)?.items.length, 1, '图片放回待处理')
})

test('引用一张还在待处理里的图片：不再重复下载，只带上已保存的那份', async () => {
  const { ch, cwd } = makeChannel()
  const downloads = []
  ch.downloadImageBytes = async (a) => { downloads.push(a.encryptQueryParam); return JPEG }
  await ch.handleInbound(imageMsg('p1'))
  const quoteReply = { ...textMsg('这张是什么'), quote: { text: '[图片]', media: { kind: 'image', encrypt_query_param: 'p1' } } }
  await ch.handleInbound(quoteReply)
  assert.deepEqual(downloads, ['p1'], '待处理里已有的图片不再下载')
  assert.equal(savedFiles(cwd).length, 1, '不重复落地')
  const text = ch.followed[0].content.map((b) => b.text ?? '').join('\n')
  assert.equal(text.split(IMAGE_DIR).length - 1, 1, '只列出一个图片路径')
})

test('只引用一张待处理里的图片、没带文字：不当成「不支持的格式」，图片照样带上', async () => {
  const { ch } = makeChannel()
  const downloads = []
  ch.downloadImageBytes = async (a) => { downloads.push(a.encryptQueryParam); return JPEG }
  await ch.handleInbound(imageMsg('p1'))
  const quoteOnly = { ...textMsg(''), hasText: false, quote: { text: '[图片]', media: { kind: 'image', encrypt_query_param: 'p1' } } }

  // 还是看不了图：继续存着，回一句确认，不说「格式不支持」
  await ch.handleInbound(quoteOnly)
  assert.doesNotMatch(ch.sent.at(-1), /不支持/)
  assert.match(ch.sent.at(-1), /收到 1 张图片/)
  assert.equal(ch.pendingImages.get(FROM)?.items.length, 1, '仍在待处理')
  assert.equal(ch.followed.length, 0)

  // 换成看图模型后再引用：从已保存的文件交给模型看
  ch.vision = true
  await ch.handleInbound(quoteOnly)
  assert.equal(ch.followed.length, 1)
  assert.equal(ch.followed[0].content.filter((b) => b.type === 'image').length, 1)
  assert.deepEqual(downloads, ['p1'], '始终只下载过一次')
})
