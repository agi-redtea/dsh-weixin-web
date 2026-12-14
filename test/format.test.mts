// @ts-nocheck
/** 微信回复排版：模型输出的 Markdown 转成微信里易读的纯文本（issue #2）。 */

import test from 'node:test'
import assert from 'node:assert/strict'
import { formatForWeixin } from '../src/format.mjs'
import { WeixinChannel, Config } from '../src/index.mjs'

test('标题转成【】，去掉 # 号', () => {
  assert.equal(formatForWeixin('# 总结\n## 第一步\n内容'), '【总结】\n【第一步】\n内容')
})

test('加粗、斜体、删除线、行内代码去掉标记，保留文字', () => {
  assert.equal(
    formatForWeixin('这是**重点**和__强调__，*斜体*与_下划线_，~~删掉~~，运行 `pnpm test`'),
    '这是重点和强调，斜体与下划线，删掉，运行 pnpm test',
  )
})

test('无序列表转成 •，嵌套一层转成 ◦，有序列表保留', () => {
  const md = '- 苹果\n* 香蕉\n  - 小香蕉\n+ 橙子\n1. 第一\n2. 第二'
  assert.equal(formatForWeixin(md), '• 苹果\n• 香蕉\n  ◦ 小香蕉\n• 橙子\n1. 第一\n2. 第二')
})

test('任务列表转成 ☐ / ☑', () => {
  assert.equal(formatForWeixin('- [ ] 待办\n- [x] 已完成'), '☐ 待办\n☑ 已完成')
})

test('链接转成「文字 网址」，图片只留网址，裸链接不变', () => {
  assert.equal(formatForWeixin('看[文档](https://a.com/doc)'), '看文档 https://a.com/doc')
  assert.equal(formatForWeixin('![图](https://a.com/x.png)'), 'https://a.com/x.png')
  assert.equal(formatForWeixin('访问 https://a.com/a_b_c'), '访问 https://a.com/a_b_c')
  assert.equal(formatForWeixin('[https://a.com](https://a.com)'), 'https://a.com')
})

test('代码块去掉围栏，代码原样保留（不处理里面的 Markdown 符号）', () => {
  const md = '示例：\n```js\nconst a = **b** // # 注释\n- x\n```\n完'
  assert.equal(formatForWeixin(md), '示例：\nconst a = **b** // # 注释\n- x\n完')
})

test('未闭合的代码块也保留内容', () => {
  assert.equal(formatForWeixin('```\nline1\nline2'), 'line1\nline2')
})

test('引用去掉 >，前面加竖线', () => {
  assert.equal(formatForWeixin('> 名言一句\n> 第二行'), '│ 名言一句\n│ 第二行')
})

test('分割线转成一行短横', () => {
  assert.equal(formatForWeixin('上\n---\n下'), '上\n——————\n下')
  assert.equal(formatForWeixin('上\n***\n下'), '上\n——————\n下')
})

test('表格逐行转成「表头：值」', () => {
  const md = '| 算法 | 平均复杂度 | 稳定 |\n| --- | :---: | --- |\n| 快排 | O(n log n) | 否 |\n| 归并 | O(n log n) | 是 |'
  assert.equal(
    formatForWeixin(md),
    '• 算法：快排；平均复杂度：O(n log n)；稳定：否\n• 算法：归并；平均复杂度：O(n log n)；稳定：是',
  )
})

test('模型用竖线排的伪表格（无首尾竖线、无分隔行）也逐行转换，序号列变成编号', () => {
  const text = '名次 | 插件 | Stars | 一句话\n1 | huashu-nuwa | 40367 | 蒸馏思维方式的 skill\n2 | dsh-web | 10796 | DSH 插件聚合生态'
  assert.equal(
    formatForWeixin(text),
    '1. 插件：huashu-nuwa；Stars：40367；一句话：蒸馏思维方式的 skill\n2. 插件：dsh-web；Stars：10796；一句话：DSH 插件聚合生态',
  )
})

test('不带首尾竖线的标准表格也能识别', () => {
  const md = '名字 | 价格\n--- | ---\n苹果 | 5 元\n香蕉 | 3 元'
  assert.equal(formatForWeixin(md), '• 名字：苹果；价格：5 元\n• 名字：香蕉；价格：3 元')
})

test('标准表格第一列是序号时也转成编号', () => {
  const md = '| # | 名字 |\n| --- | --- |\n| 1 | 苹果 |\n| 2 | 香蕉 |'
  assert.equal(formatForWeixin(md), '1. 名字：苹果\n2. 名字：香蕉')
})

test('偶尔出现竖线的普通句子不当表格', () => {
  const text = '用法：a | b 表示或\n第二行没有竖线'
  assert.equal(formatForWeixin(text), text)
  const two = '甲 | 乙 | 丙\n丁 | 戊 | 己'
  assert.equal(formatForWeixin(two), two, '只有两行时不足以判定为表格')
})

test('多余空行压缩成一个空行，首尾空白去掉', () => {
  assert.equal(formatForWeixin('\n\n第一段\n\n\n\n第二段\n\n'), '第一段\n\n第二段')
})

test('普通文字、算式、表情不受影响', () => {
  const text = '2 * 3 = 6，a_b 和 snake_case 不变，价格 $5 😀'
  assert.equal(formatForWeixin(text), text)
})

test('空输入返回空字符串', () => {
  assert.equal(formatForWeixin(''), '')
  assert.equal(formatForWeixin(undefined), '')
})

/* ------------------------------ 接入通道 ------------------------------ */


function makeChannel(extra = {}) {
  const store = { loadCredentials: () => null, loadSessionMap: () => ({ 'u@im.wechat': 's1' }), loadBuf: () => '', saveBuf: () => {}, saveSessionMap: () => {}, saveCredentials: () => {} }
  const ch = new WeixinChannel({ on: () => () => {}, get: () => undefined, logger: console }, { cwd: '/tmp', replyMode: 'full', replyTimeoutMs: 60_000, maxChunk: 1500, sendIntervalMs: 0, ...extra }, store)
  ch.creds = { bot_token: 'tok', baseurl: 'http://127.0.0.1:9' }
  ch.logSink = () => {}
  const sent = []
  ch.sendChunk = async (to, token, piece) => { sent.push(piece) }
  return { ch, sent }
}

async function replyWith(ch, text) {
  let done
  const finished = new Promise((r) => { done = r })
  ch.pending.set('m1', { from: 'u@im.wechat', contextToken: 't', sessionId: 's1', resolve: done, timer: null })
  ch.handleSessionEvent({ id: 's1' }, { type: 'turn/start', data: { turn: 1 } })
  ch.handleSessionEvent({ id: 's1' }, { type: 'user/message', data: { id: 'm1' } })
  ch.handleSessionEvent({ id: 's1' }, { type: 'assistant/message', data: { turn: 1, step: 1, message: { content: [{ type: 'text', text }] } } })
  ch.handleSessionEvent({ id: 's1' }, { type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } })
  await finished
}

test('replyFormat 默认 plain', () => {
  assert.equal(Config({}).replyFormat, 'plain')
  assert.equal(Config({ replyFormat: 'markdown' }).replyFormat, 'markdown')
})

test('模型回复默认转成纯文本再发', async () => {
  const { ch, sent } = makeChannel()
  await replyWith(ch, '## 结论\n**快排**更快')
  assert.deepEqual(sent, ['【结论】\n快排更快'])
})

test('replyFormat=markdown 时原样发送', async () => {
  const { ch, sent } = makeChannel({ replyFormat: 'markdown' })
  await replyWith(ch, '## 结论\n**快排**更快')
  assert.deepEqual(sent, ['## 结论\n**快排**更快'])
})

test('push_weixin 主动推送的文字也会转换', async () => {
  const { ch, sent } = makeChannel()
  await ch.push('u@im.wechat', '- 提醒：**明天**开会')
  assert.deepEqual(sent, ['• 提醒：明天开会'])
})

test('plain 模式在通道指令里要求模型用纯文本；markdown 模式不加', async () => {
  const sectionsFor = async (extra) => {
    const { ch } = makeChannel(extra)
    const sections = []
    await (await ch.composeSetup())({ systemPrompt: { section: (s) => sections.push(s) } })
    return sections.find((s) => s.name === 'weixin:channel-instruction').text
  }
  const plain = await sectionsFor({})
  assert.match(plain, /不渲染 Markdown/)
  assert.match(plain, /竖线/, '要明确禁止竖线对齐的伪表格')
  assert.match(plain, /不要.*提及|不要向用户提/, '不要把格式要求说给用户听')
  assert.doesNotMatch(await sectionsFor({ replyFormat: 'markdown' }), /不渲染 Markdown/)
})
