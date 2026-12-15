/**
 * 入站媒体固定落地：微信发来的图片、文件、视频都存到微信工作区里的固定目录，不管模型能不能看图。
 * 图片：<工作区>/weixin-images/<联系人>/<YYYY-MM-DD>/<HHMMSS>-<序号>.<扩展名>
 * 文件/视频：<工作区>/weixin-files/<联系人>/<YYYY-MM-DD>/<原文件名>
 * 换了模型、过了几轮，模型或用户仍可按路径找到原件（issue：看不了图时图片不落地）。
 */

import fsp from 'node:fs/promises'
import path from 'node:path'
import * as ilink from './ilink.mjs'

export const IMAGE_DIR = 'weixin-images'
export const FILE_DIR = 'weixin-files'
const MAX_PEER_DIR = 48
/** 文件名字节上限：Linux 单个文件名最多 255 字节，留出重名后缀（-NN）和余量。 */
const MAX_FILE_NAME_BYTES = 200
const MAX_EXT_BYTES = 20
/** 以「文件」形式发来、但其实是图片的扩展名（与 sniffImageMime 能识别的格式一致）。 */
const IMAGE_FILE_EXT = /\.(jpe?g|png|gif|webp)$/i
const MAX_NAME_ATTEMPTS = 100

const pad = (n) => String(n).padStart(2, '0')

/** 联系人目录名：取微信 id 的本地部分，只保留字母数字、_、-，防止路径穿越。 */
export function safePeerDir(peerId) {
  const local = String(peerId ?? '').split('@')[0]
  const safe = local.replace(/[^A-Za-z0-9_-]+/g, '_').replace(/_+/g, '_').replace(/^_|_$/g, '')
  return safe.slice(-MAX_PEER_DIR) || 'unknown'
}

/** 文件名只留最后一段，去掉控制字符和路径分隔符，防止路径穿越。 */
export function safeFileName(name) {
  const base = String(name ?? '').split(/[\\/]/).pop() ?? ''
  const clean = base.replace(/[\u0000-\u001f\u007f]+/g, '_').trim()
  if (!clean || /^\.+$/.test(clean)) return 'file'
  if (Buffer.byteLength(clean) <= MAX_FILE_NAME_BYTES) return clean
  // 按 UTF-8 字节截断主名（中文一字 3 字节），保留扩展名；逐个码点截，不切坏字符
  const rawExt = path.extname(clean)
  const ext = Buffer.byteLength(rawExt) <= MAX_EXT_BYTES ? rawExt : ''
  const chars = Array.from(ext ? clean.slice(0, -ext.length) : clean)
  const budget = MAX_FILE_NAME_BYTES - Buffer.byteLength(ext)
  let stem = ''
  for (const ch of chars) {
    if (Buffer.byteLength(stem + ch) > budget) break
    stem += ch
  }
  return `${stem || 'file'}${ext}`
}

/** 以文件形式发来的图片（如 .webp 截图）：按扩展名识别，交给图片流程处理。 */
export function isImageFileName(name) {
  return IMAGE_FILE_EXT.test(String(name ?? ''))
}

function dayDir(root, sub, peerId, now) {
  const day = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`
  return path.join(path.resolve(root), sub, safePeerDir(peerId), day)
}

/** 以 wx 方式写入：存在同名文件就按 makeName(i) 换名重试，绝不覆盖。 */
async function writeUnique(dir, makeName, bytes) {
  await fsp.mkdir(dir, { recursive: true })
  for (let i = 0; i < MAX_NAME_ATTEMPTS; i++) {
    const file = path.join(dir, makeName(i))
    try {
      await fsp.writeFile(file, bytes, { flag: 'wx' })
      return file
    } catch (err) {
      if (err?.code !== 'EEXIST') throw err
    }
  }
  throw new Error(`保存失败：${dir} 下同名文件过多`)
}

/** 保存一个入站文件或视频，保留原文件名；同名时在扩展名前加 -1、-2…，返回绝对路径。 */
export async function saveInboundFile({ root, peerId, bytes, name, now = new Date() }) {
  const safe = safeFileName(name)
  const ext = path.extname(safe)
  const stem = ext ? safe.slice(0, -ext.length) : safe
  return writeUnique(dayDir(root, FILE_DIR, peerId, now), (i) => (i ? `${stem}-${i}${ext}` : safe), bytes)
}

function imageExt(bytes) {
  return ilink.sniffImageMime(bytes).split('/')[1].replace('jpeg', 'jpg')
}

/** 保存一张入站图片，返回绝对路径。同名时加后缀，绝不覆盖已有文件。 */
export async function saveInboundImage({ root, peerId, bytes, now = new Date(), seq = 1 }) {
  const stem = `${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}-${seq}`
  const ext = imageExt(bytes)
  return writeUnique(dayDir(root, IMAGE_DIR, peerId, now), (i) => `${stem}${i ? `-${i}` : ''}.${ext}`, bytes)
}

/** 「先存着等用户提问」的图片多久内有效：超过后不再自动带进下一轮。 */
export const PENDING_IMAGE_TTL_MS = 30 * 60_000

/**
 * 附在用户消息后、告诉模型图片存在哪里。
 * @param items 已落地的图片 [{ path }]
 * @param vision 本轮是否把图片内容交给了模型
 * @param earlier 其中有几张是用户之前发来、等到这一轮才处理的
 * @param fileMode 是否按配置只给路径（imageMode=file）
 */
export function imagePathsNote(items, { vision, earlier = 0, fileMode = false }) {
  const head = earlier > 0 ? `用户之前发来的 ${earlier} 张图片也一并附上。` : ''
  const list = items.map((item) => `- ${item.path}`).join('\n')
  const tail = vision ? ''
    : fileMode ? '\n（按配置，图片只以文件路径提供，内容没有直接交给你；需要时可用文件工具读取。）'
      : '\n（当前模型看不了图，图片内容没有交给你；需要时可用文件工具读取，或请用户换一个能看图的模型。）'
  return `${head}图片已保存到：\n${list}${tail}`
}

/** 只发图片、本轮不交给模型时回给用户的确认。 */
export function imagesKeptReply(savedCount, { fileMode = false } = {}) {
  if (savedCount === 0) return '图片接收失败了 🙏 可以再发一次'
  const why = fileMode ? '' : '（当前模型看不了图）'
  return `收到 ${savedCount} 张图片，已保存好了${why}。想让我怎么处理？直接发文字告诉我就行～`
}

/** 附在用户消息后、告诉模型文件和视频存在哪里。 */
export function filePathsNote(items) {
  const list = items.map((item) => `- ${item.path}`).join('\n')
  return `文件已保存到：\n${list}\n（需要时用文件工具读取。）`
}
