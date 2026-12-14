import { currentLyricIndex } from './lyrics.js'

function hexToRgb(value, fallback = [94, 234, 212]) {
  let text = String(value || '').replace('#', '')
  if (text.length === 3) text = text.split('').map((char) => char + char).join('')
  if (text.length !== 6) return fallback
  const number = Number.parseInt(text, 16)
  if (Number.isNaN(number)) return fallback
  return [(number >> 16) & 255, (number >> 8) & 255, number & 255]
}

function lighten(rgb, ratio) {
  return rgb.map((channel) => Math.round(channel + (255 - channel) * ratio))
}

function drawCover(ctx, image, width, height, blur) {
  ctx.save()
  if (blur > 0 && 'filter' in ctx) ctx.filter = `blur(${blur}px)`
  if (!image) {
    const gradient = ctx.createLinearGradient(0, 0, width, height)
    gradient.addColorStop(0, '#172033')
    gradient.addColorStop(1, '#0d1017')
    ctx.fillStyle = gradient
    ctx.fillRect(0, 0, width, height)
    ctx.restore()
    return
  }
  const ratio = Math.max(width / image.width, height / image.height)
  const drawWidth = image.width * ratio
  const drawHeight = image.height * ratio
  ctx.drawImage(image, (width - drawWidth) / 2, (height - drawHeight) / 2, drawWidth, drawHeight)
  ctx.restore()
}

function roundedBar(ctx, x, y, width, height, radius, fill) {
  ctx.fillStyle = fill
  if (typeof ctx.roundRect === 'function') {
    ctx.beginPath()
    ctx.roundRect(x, y, width, height, radius)
    ctx.fill()
  } else {
    ctx.fillRect(x, y, width, height)
  }
}

function wrapLines(ctx, text, font, maxWidth) {
  ctx.font = font
  const result = []
  for (const paragraph of String(text).split('\n')) {
    if (!paragraph.trim()) {
      result.push('')
      continue
    }
    let current = ''
    for (const char of paragraph) {
      const trial = current + char
      if (current && ctx.measureText(trial).width > maxWidth) {
        result.push(current.trimEnd())
        current = char.trimStart()
      } else {
        current = trial
      }
    }
    if (current) result.push(current.trimEnd())
  }
  return result
}

function drawVinyl(ctx, cx, cy, radius, coverImage, angle) {
  ctx.save()
  ctx.translate(cx, cy)
  ctx.rotate(angle)

  ctx.beginPath()
  ctx.arc(0, 0, radius, 0, Math.PI * 2)
  ctx.fillStyle = '#0d0d10'
  ctx.fill()
  ctx.lineWidth = Math.max(1, radius * 0.012)
  ctx.strokeStyle = '#26262d'
  ctx.stroke()

  for (let step = 8; step < 96; step += 7) {
    ctx.beginPath()
    ctx.arc(0, 0, radius * step / 100, 0, Math.PI * 2)
    ctx.strokeStyle = step % 14 === 0 ? 'rgba(175,180,190,0.20)' : 'rgba(175,180,190,0.10)'
    ctx.lineWidth = 1
    ctx.stroke()
  }

  ctx.beginPath()
  ctx.arc(0, 0, radius * 0.96, Math.PI * 1.12, Math.PI * 1.7)
  ctx.strokeStyle = 'rgba(235,240,250,0.28)'
  ctx.lineWidth = Math.max(2, radius * 0.012)
  ctx.stroke()

  const labelRadius = radius * 0.45
  ctx.save()
  ctx.beginPath()
  ctx.arc(0, 0, labelRadius, 0, Math.PI * 2)
  ctx.clip()
  if (coverImage) {
    ctx.drawImage(coverImage, -labelRadius, -labelRadius, labelRadius * 2, labelRadius * 2)
  } else {
    ctx.fillStyle = '#243244'
    ctx.fillRect(-labelRadius, -labelRadius, labelRadius * 2, labelRadius * 2)
  }
  ctx.restore()
  ctx.beginPath()
  ctx.arc(0, 0, labelRadius, 0, Math.PI * 2)
  ctx.strokeStyle = 'rgba(255,255,255,0.32)'
  ctx.lineWidth = 2
  ctx.stroke()
  ctx.restore()

  ctx.beginPath()
  ctx.arc(cx, cy, Math.max(3, radius * 0.025), 0, Math.PI * 2)
  ctx.fillStyle = '#050507'
  ctx.fill()
  ctx.strokeStyle = 'rgba(255,255,255,0.25)'
  ctx.lineWidth = 1
  ctx.stroke()
}

function formatTime(seconds) {
  const total = Math.max(0, Math.floor(Number(seconds) || 0))
  return `${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`
}

function roundRectPath(ctx, x, y, width, height, radius) {
  if (typeof ctx.roundRect === 'function') {
    ctx.beginPath()
    ctx.roundRect(x, y, width, height, radius)
    return
  }
  const r = Math.min(radius, width / 2, height / 2)
  ctx.beginPath()
  ctx.moveTo(x + r, y)
  ctx.arcTo(x + width, y, x + width, y + height, r)
  ctx.arcTo(x + width, y + height, x, y + height, r)
  ctx.arcTo(x, y + height, x, y, r)
  ctx.arcTo(x, y, x + width, y, r)
  ctx.closePath()
}

function drawRoundedImage(ctx, image, x, y, width, height, radius) {
  ctx.save()
  roundRectPath(ctx, x, y, width, height, radius)
  ctx.clip()
  if (!image) {
    ctx.fillStyle = '#1c263a'
    ctx.fillRect(x, y, width, height)
    ctx.restore()
    return
  }
  const ratio = Math.max(width / image.width, height / image.height)
  const drawWidth = image.width * ratio
  const drawHeight = image.height * ratio
  ctx.drawImage(image, x + (width - drawWidth) / 2, y + (height - drawHeight) / 2, drawWidth, drawHeight)
  ctx.restore()
}

function drawReferenceFrame({
  canvas,
  backgroundImage,
  coverImage,
  config,
  time,
  values,
  lyrics = [],
  title = '',
  gameTitle = '',
  duration = 0,
}) {
  if (!canvas) return
  const ctx = canvas.getContext('2d')
  const width = canvas.width
  const height = canvas.height
  const accent = hexToRgb(config.accent)
  const fontFamily = '"Microsoft YaHei", "PingFang SC", "Noto Sans CJK SC", sans-serif'
  const shownGame = gameTitle || 'GAME OST'

  ctx.clearRect(0, 0, width, height)
  drawCover(ctx, backgroundImage, width, height, Number(config.backgroundBlur) || 0)
  const darkness = Math.max(0, Math.min(0.9, Number(config.darkness) ?? 0.12))
  if (darkness > 0) {
    ctx.fillStyle = `rgba(0,0,0,${darkness})`
    ctx.fillRect(0, 0, width, height)
  }
  const sideGradient = ctx.createLinearGradient(0, 0, width, 0)
  const sideEdge = width * 0.56
  const sideRamp = width * 0.06
  sideGradient.addColorStop(0, 'rgba(4,8,18,0.16)')
  sideGradient.addColorStop(Math.max(0, (sideEdge - sideRamp) / width), 'rgba(4,8,18,0.16)')
  sideGradient.addColorStop(Math.min(1, sideEdge / width), 'rgba(4,8,18,0)')
  sideGradient.addColorStop(1, 'rgba(4,8,18,0)')
  ctx.fillStyle = sideGradient
  ctx.fillRect(0, 0, width, height)
  const bottomGradient = ctx.createLinearGradient(0, 0, 0, height)
  bottomGradient.addColorStop(0, 'rgba(0,0,0,0)')
  bottomGradient.addColorStop(1, 'rgba(0,0,0,0.28)')
  ctx.fillStyle = bottomGradient
  ctx.fillRect(0, 0, width, height)

  const groupScale = 0.8
  ctx.save()
  ctx.translate(width / 2, height / 2)
  ctx.scale(groupScale, groupScale)
  ctx.translate(-width / 2, -height / 2)

  const cardSide = Math.max(120, Math.min(height * 0.66, width * 0.36))
  const cardX = width * 0.55
  const cardY = (height - cardSide) / 2
  const cardRadius = Math.max(10, cardSide * 0.05)
  const discRadius = cardSide * 0.60 * (Number(config.vinylScale) || 1)
  const discX = cardX + cardSide * 0.56
  const discY = cardY + cardSide * 0.56
  const angle = (time / Math.max(1, Number(config.rotationPeriod) || 10)) * Math.PI * 2
  drawVinyl(ctx, discX, discY, discRadius, coverImage, angle)

  ctx.save()
  ctx.shadowColor = 'rgba(0,0,0,0.45)'
  ctx.shadowBlur = height * 0.035
  ctx.shadowOffsetY = height * 0.012
  ctx.fillStyle = 'rgba(250,250,252,1)'
  roundRectPath(ctx, cardX, cardY, cardSide, cardSide, cardRadius)
  ctx.fill()
  ctx.restore()
  const padding = Math.max(4, cardSide * 0.025)
  drawRoundedImage(ctx, coverImage, cardX + padding, cardY + padding, cardSide - padding * 2, cardSide - padding * 2, Math.max(6, cardRadius * 0.8))

  ctx.textAlign = 'left'
  ctx.textBaseline = 'alphabetic'
  ctx.shadowColor = 'rgba(0,0,0,0.65)'
  ctx.shadowBlur = 12
  ctx.fillStyle = '#ffffff'
  ctx.font = `800 ${Math.max(18, Math.round(Math.min(height * 0.085, width * 0.045)))}px ${fontFamily}`
  ctx.fillText(shownGame, width * 0.05, height * 0.30)
  if (title) {
    ctx.fillStyle = 'rgba(245,248,252,0.92)'
    ctx.font = `400 ${Math.max(14, Math.round(Math.min(height * 0.050, width * 0.028)))}px ${fontFamily}`
    ctx.fillText(title, width * 0.05, height * 0.41)
  }
  ctx.fillStyle = 'rgba(255,255,255,0.9)'
  ctx.font = `500 ${Math.max(12, Math.round(height * 0.036))}px ${fontFamily}`
  ctx.fillText(formatTime(time), width * 0.05, height * 0.485)
  ctx.shadowBlur = 0

  const progressX0 = width * 0.05
  const progressX1 = width * 0.32
  const progressY = height * 0.565
  const progress = Math.max(0, Math.min(1, time / Math.max(0.001, Number(duration) || 0)))
  const thumbX = progressX0 + (progressX1 - progressX0) * progress
  ctx.lineWidth = Math.max(2, height * 0.004)
  ctx.lineCap = 'round'
  ctx.strokeStyle = 'rgba(255,255,255,0.38)'
  ctx.beginPath()
  ctx.moveTo(progressX0, progressY)
  ctx.lineTo(progressX1, progressY)
  ctx.stroke()
  ctx.strokeStyle = `rgba(${accent.join(',')},0.95)`
  ctx.beginPath()
  ctx.moveTo(progressX0, progressY)
  ctx.lineTo(thumbX, progressY)
  ctx.stroke()
  ctx.fillStyle = '#ffffff'
  ctx.beginPath()
  ctx.arc(thumbX, progressY, Math.max(4, height * 0.009), 0, Math.PI * 2)
  ctx.fill()

  const waveX0 = width * 0.05
  const waveX1 = width * 0.51
  const waterY = height * 0.64
  const waveHeight = height * 0.06
  const waveColor = hexToRgb(config.waveColor, [255, 255, 255])
  const waveBars = Math.max(48, Math.min(120, Number(config.waveBars) || 96))
  const waveSlot = (waveX1 - waveX0) / waveBars
  const waveBarWidth = Math.max(2, waveSlot * 0.5)

  // 水中倒影：镜像柱 + 竖直渐隐 + 轻微水波扰动
  const refColor = waveColor.map((c) => Math.round(c * 0.72 + 12))
  const refGradient = ctx.createLinearGradient(0, waterY, 0, waterY + waveHeight)
  refGradient.addColorStop(0, `rgba(${refColor.join(',')},0.62)`)
  refGradient.addColorStop(0.6, `rgba(${refColor.join(',')},0.34)`)
  refGradient.addColorStop(1, `rgba(${refColor.join(',')},0.16)`)
  for (let i = 0; i < waveBars; i += 1) {
    const value = Math.max(0, Math.min(1, Number(values[i]) || 0))
    const barHeight = Math.max(2, value * waveHeight)
    // 倒影柱与实体柱严格等高、逐柱镜像，长度完全一致，无横向抖动
    const refH = barHeight
    const x = waveX0 + i * waveSlot + (waveSlot - waveBarWidth) / 2
    roundedBar(ctx, x, waterY, waveBarWidth, refH, waveBarWidth / 2, refGradient)
  }

  // 水面高光
  const surfaceGradient = ctx.createLinearGradient(waveX0, 0, waveX1, 0)
  const glint = lighten(waveColor, 0.55).join(',')
  surfaceGradient.addColorStop(0, `rgba(${waveColor.join(',')},0)`)
  surfaceGradient.addColorStop(0.5, `rgba(${glint},0.8)`)
  surfaceGradient.addColorStop(1, `rgba(${waveColor.join(',')},0)`)
  ctx.fillStyle = surfaceGradient
  ctx.fillRect(waveX0, waterY - Math.max(1, height * 0.002), waveX1 - waveX0, Math.max(2, height * 0.004))

  // 水面之上的实体波形
  for (let i = 0; i < waveBars; i += 1) {
    const value = Math.max(0, Math.min(1, Number(values[i]) || 0))
    const barHeight = Math.max(2, value * waveHeight)
    const color = lighten(waveColor, 0.08 + value * 0.22)
    const x = waveX0 + i * waveSlot + (waveSlot - waveBarWidth) / 2
    roundedBar(ctx, x, waterY - barHeight, waveBarWidth, barHeight, waveBarWidth / 2, `rgba(${color.join(',')},0.94)`)
  }

  const lyricIndex = currentLyricIndex(lyrics, time)
  const lyricSize = Math.max(13, Math.round(height / 1080 * (Number(config.lyricSize) || 52)))
  const lyricFont = `700 ${lyricSize}px ${fontFamily}`
  if (lyricIndex >= 0) {
    const wrapped = wrapLines(ctx, lyrics[lyricIndex].text, lyricFont, waveX1 - waveX0).slice(0, 2)
    const lineHeight = lyricSize * 1.3
    ctx.textAlign = 'left'
    ctx.textBaseline = 'middle'
    ctx.shadowColor = 'rgba(0,0,0,0.8)'
    ctx.shadowBlur = 14
    ctx.fillStyle = 'rgba(255,255,255,0.95)'
    ctx.font = lyricFont
    wrapped.forEach((line, index) => ctx.fillText(line, waveX0, height * 0.79 + index * lineHeight))
    ctx.shadowBlur = 0
  }

  ctx.restore()
}

export function drawPreviewFrame(args) {
  drawReferenceFrame(args)
}

export function idleBars(bars, time) {
  return Array.from({ length: bars }, (_, index) => {
    const wave = Math.sin(time * 1.8 + index * 0.36) * 0.5 + 0.5
    const falloff = 1 - index / (bars * 1.6)
    return Math.max(0.03, wave * falloff * 0.42)
  })
}
