const LRC_TIMESTAMP = /\[(\d{1,3}):(\d{1,2}(?:\.\d{1,3})?)\]/g
const PLAIN_TIMESTAMP = /^\s*\[?(\d{1,3}):(\d{1,2}(?:\.\d{1,3})?)\]?\s*(.*)$/
const OFFSET_TAG = /\[offset:([+-]?\d+)\]/i

const toSeconds = (minutes, seconds) => Number(minutes) * 60 + Number(seconds)

export function parseLyrics(text, duration = 0, offset = 0) {
  if (!text || !text.trim()) return []
  let raw = text.replace(/\r\n?/g, '\n')
  const offsetMatch = raw.match(OFFSET_TAG)
  const extraOffset = offsetMatch ? Number(offsetMatch[1]) / 100 : 0
  raw = raw.replace(OFFSET_TAG, '')

  const lines = []
  for (const line of raw.split('\n')) {
    const stamps = [...line.matchAll(LRC_TIMESTAMP)]
    if (stamps.length) {
      const content = line.replace(LRC_TIMESTAMP, '').trim()
      if (!content) continue
      for (const match of stamps) {
        lines.push({ time: toSeconds(match[1], match[2]) + offset + extraOffset, text: content })
      }
      continue
    }
    const plain = line.match(PLAIN_TIMESTAMP)
    if (plain && plain[3].trim()) {
      lines.push({ time: toSeconds(plain[1], plain[2]) + offset + extraOffset, text: plain[3].trim() })
    }
  }

  if (lines.length) {
    lines.sort((a, b) => a.time - b.time)
    return lines.filter((item, index) => index === 0 || item.text !== lines[index - 1].text || Math.abs(item.time - lines[index - 1].time) > 0.01)
  }

  const plainLines = raw.split('\n').map((line) => line.trim()).filter(Boolean)
  if (!plainLines.length) return []
  const total = duration > 0 ? duration : Math.max(4, plainLines.length * 4)
  const step = total / (plainLines.length + 1)
  return plainLines.map((text, index) => ({ time: (index + 1) * step + offset, text }))
}

export function currentLyricIndex(lines, time) {
  let index = -1
  for (let i = 0; i < lines.length; i += 1) {
    if (lines[i].time <= time) index = i
    else break
  }
  return index
}
