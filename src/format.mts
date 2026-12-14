/**
 * 微信回复排版：微信不渲染 Markdown，模型写出的 #、**、表格等符号会原样显示。
 * formatForWeixin 把常见 Markdown 转成微信里易读的纯文本（issue #2）：
 * 标题 →【标题】、列表 → •、表格 → 逐行「表头：值」、去掉强调/代码标记，代码块内容原样保留。
 */

const FENCE = /^\s{0,3}(`{3,}|~{3,})/
const HEADING = /^\s{0,3}#{1,6}\s+(.+?)\s*#*\s*$/
const RULE = /^\s{0,3}([-*_])(\s*\1){2,}\s*$/
const TASK = /^(\s*)[-*+]\s+\[([ xX])\]\s+/
const BULLET = /^(\s*)[-*+]\s+/
const QUOTE = /^\s{0,3}(>\s?)+/
const TABLE_SEPARATOR = /^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)*\|?\s*$/
/** 模型用竖线排的伪表格（无分隔行）：至少连续这么多行、每行列数相同，才按表格处理。 */
const PSEUDO_TABLE_MIN_ROWS = 3
const INDEX_CELL = /^\d{1,4}\.?$/

const RULE_TEXT = '——————'
const NESTED_INDENT = 2

/** 占位符：保护行内代码与网址，避免其中的 _ * 被当成强调标记。 */
const HOLD = '\u0000'

function protect(text, held) {
  const keep = (value) => `${HOLD}${held.push(value) - 1}${HOLD}`
  return text
    .replace(/`([^`\n]+)`/g, (_, code) => keep(code))
    .replace(/!\[([^\]]*)\]\(\s*([^)\s]+)(?:\s+"[^"]*")?\s*\)/g, (_, _alt, url) => keep(url))
    .replace(/\[([^\]]+)\]\(\s*([^)\s]+)(?:\s+"[^"]*")?\s*\)/g, (_, label, url) => keep(label.trim() === url ? url : `${label.trim()} ${url}`))
    .replace(/https?:\/\/[^\s<>()（）]+/g, (url) => keep(url))
}

function restore(text, held) {
  return text.replace(new RegExp(`${HOLD}(\\d+)${HOLD}`, 'g'), (_, i) => held[Number(i)])
}

/** 行内标记：加粗、斜体、删除线、行内代码、链接、图片。 */
export function formatInline(text) {
  const held: string[] = []
  const out = protect(String(text ?? ''), held)
    .replace(/\*\*(?=\S)(.+?)(?<=\S)\*\*/g, '$1')
    .replace(/__(?=\S)(.+?)(?<=\S)__/g, '$1')
    .replace(/~~(?=\S)(.+?)(?<=\S)~~/g, '$1')
    .replace(/(^|[^\w*])\*(?=\S)([^*\n]+?)(?<=\S)\*(?![\w*])/g, '$1$2')
    .replace(/(^|[^\w])_(?=\S)([^_\n]+?)(?<=\S)_(?!\w)/g, '$1$2')
  return restore(out, held)
}

function splitRow(line) {
  const cells = line.trim().replace(/^\|/, '').replace(/\|$/, '').split('|')
  return cells.map((c) => formatInline(c.trim()))
}

/** 一行的列数（不含竖线返回 0）。 */
function columnCount(line) {
  return line.includes('|') ? splitRow(line).length : 0
}

/**
 * 表格：每个数据行转成「• 表头：值；表头：值」。
 * 第一列全是序号（1、2、3…）时改成编号列表「1. 表头：值」，序号列本身不再重复列出。
 */
function formatTable(headerLine, rowLines) {
  const header = splitRow(headerLine)
  const rows = rowLines.map(splitRow)
  const numbered = rows.length > 0 && rows.every((cells) => INDEX_CELL.test(cells[0] ?? ''))
  return rows.map((cells) => {
    const start = numbered ? 1 : 0
    const pairs = cells.slice(start).map((cell, i) => (header[i + start] ? `${header[i + start]}：${cell}` : cell))
    const body = pairs.filter(Boolean).join('；')
    return numbered ? `${cells[0].replace(/\.$/, '')}. ${body}` : `• ${body}`
  })
}

/**
 * 从第 i 行开始识别表格，返回 { lines, next }；不是表格返回 null。
 * 支持标准 Markdown 表格（首尾竖线可省）和模型自己用竖线排的伪表格（无分隔行，连续多行列数一致）。
 */
function matchTable(lines, i) {
  const cols = columnCount(lines[i])
  if (cols < 2) return null
  const sep = lines[i + 1] ?? ''
  if (TABLE_SEPARATOR.test(sep) && columnCount(sep.includes('|') ? sep : '') === cols) {
    let j = i + 2
    while (j < lines.length && lines[j].trim() && columnCount(lines[j]) >= 2) j++
    return { lines: formatTable(lines[i], lines.slice(i + 2, j)), next: j }
  }
  let j = i + 1
  while (j < lines.length && columnCount(lines[j]) === cols) j++
  if (j - i < PSEUDO_TABLE_MIN_ROWS) return null
  return { lines: formatTable(lines[i], lines.slice(i + 1, j)), next: j }
}

function formatLine(line) {
  if (RULE.test(line)) return RULE_TEXT
  const heading = line.match(HEADING)
  if (heading) return `【${formatInline(heading[1])}】`
  const task = line.match(TASK)
  if (task) return `${task[1]}${task[2] === ' ' ? '☐' : '☑'} ${formatInline(line.slice(task[0].length))}`
  const bullet = line.match(BULLET)
  if (bullet) {
    const indent = bullet[1]
    return `${indent}${indent.length >= NESTED_INDENT ? '◦' : '•'} ${formatInline(line.slice(bullet[0].length))}`
  }
  const quote = line.match(QUOTE)
  if (quote) return `│ ${formatInline(line.slice(quote[0].length))}`
  return formatInline(line)
}

/** 把 Markdown 文本转成适合微信显示的纯文本。 */
export function formatForWeixin(text) {
  const lines = String(text ?? '').replace(/\r\n?/g, '\n').split('\n')
  const out: string[] = []
  let fence: string | null = null
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    const fenceMatch = line.match(FENCE)
    if (fence) {
      if (fenceMatch && fenceMatch[1][0] === fence[0] && fenceMatch[1].length >= fence.length) fence = null
      else out.push(line)
      continue
    }
    if (fenceMatch) {
      fence = fenceMatch[1]
      continue
    }
    const table = matchTable(lines, i)
    if (table) {
      out.push(...table.lines)
      i = table.next - 1
      continue
    }
    out.push(formatLine(line).replace(/\s+$/, ''))
  }
  return out.join('\n').replace(/\n{3,}/g, '\n\n').trim()
}
