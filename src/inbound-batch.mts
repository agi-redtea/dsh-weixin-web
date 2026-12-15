/**
 * 入站连发合并：连续发来的多张图片、多个文件会各自成为一条独立消息。同一联系人在窗口期内连续发来的纯媒体
 * （图片/文件/视频）先攒着，窗口内没有新消息就合成一条处理；紧接着来了文字（或语音）则立即
 * 连同之前的媒体一起处理。单独的文字不等待。这样连发的图片只跑一轮、只回一次。
 */

/** 只有图片/文件/视频、没有文字语音引用的消息：这类消息会进合并窗口等待。 */
export const isMediaOnly = (msg) => {
  const hasText = [msg?.text, msg?.voiceText].some((t) => String(t ?? '').trim())
  const hasMedia = ['images', 'files', 'videos'].some((k) => Array.isArray(msg?.[k]) && msg[k].length > 0)
  return hasMedia && !hasText && !(msg?.voices?.length) && !msg?.quote
}

const joinText = (msgs, key) => msgs.map((m) => String(m?.[key] ?? '').trim()).filter(Boolean).join('\n')

/** 把同一联系人的多条入站消息合成一条：媒体按顺序拼接，文字换行拼接，其余字段取最后一条。 */
export function mergeInbound(msgs) {
  if (msgs.length === 1) return msgs[0]
  const last = msgs[msgs.length - 1]
  const concat = (key) => msgs.flatMap((m) => (Array.isArray(m?.[key]) ? m[key] : []))
  const images = concat('images')
  const text = joinText(msgs, 'text')
  const voiceText = joinText(msgs, 'voiceText')
  return {
    ...last,
    text,
    voiceText,
    hasText: Boolean(text || voiceText),
    images,
    image: images[0] ?? null,
    files: concat('files'),
    videos: concat('videos'),
    voices: concat('voices'),
    quote: [...msgs].reverse().find((m) => m?.quote)?.quote ?? null,
  }
}

export class InboundBatcher {
  [key: string]: any

  /**
   * @param windowMs 合并窗口（毫秒），0 = 不合并
   * @param onFlush 合并后的一条消息交给它处理
   */
  constructor({ windowMs, onFlush }) {
    this.windowMs = Math.max(0, Number(windowMs) || 0)
    this.onFlush = onFlush
    this.pending = new Map() // 联系人 -> { msgs, timer }
  }

  push(msg) {
    if (this.windowMs === 0) return this.onFlush(msg)
    const key = msg?.from || '(unknown)'
    const batch = this.pending.get(key)
    if (!isMediaOnly(msg)) {
      if (!batch) return this.onFlush(msg)
      this.take(key)
      return this.onFlush(mergeInbound([...batch.msgs, msg]))
    }
    const next = batch ?? { msgs: [], timer: null }
    if (next.timer) clearTimeout(next.timer)
    next.msgs.push(msg)
    next.timer = setTimeout(() => {
      const done = this.take(key)
      if (done) this.onFlush(mergeInbound(done.msgs))
    }, this.windowMs)
    next.timer.unref?.()
    this.pending.set(key, next)
    return undefined
  }

  take(key) {
    const batch = this.pending.get(key)
    if (!batch) return null
    if (batch.timer) clearTimeout(batch.timer)
    this.pending.delete(key)
    return batch
  }

  /** 丢弃所有还在等待的批次（通道停止时调用），返回丢弃的消息条数。 */
  clear() {
    let dropped = 0
    for (const key of [...this.pending.keys()]) dropped += this.take(key)?.msgs.length ?? 0
    return dropped
  }
}
