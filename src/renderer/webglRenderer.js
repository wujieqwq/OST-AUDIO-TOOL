import { currentLyricIndex } from '../lyrics.js'

const FONT_FAMILY = '"Microsoft YaHei", "PingFang SC", "Noto Sans CJK SC", sans-serif'

function createCanvas2D(width, height) {
  if (typeof OffscreenCanvas !== 'undefined') {
    return new OffscreenCanvas(Math.max(1, width), Math.max(1, height))
  }
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, width)
  canvas.height = Math.max(1, height)
  return canvas
}

function hexToRgbNorm(value, fallback = [94 / 255, 234 / 255, 212 / 255]) {
  let text = String(value || '').replace('#', '').trim()
  if (text.length === 3) text = text.split('').map((c) => c + c).join('')
  if (text.length !== 6) return fallback
  const num = Number.parseInt(text, 16)
  if (Number.isNaN(num)) return fallback
  return [((num >> 16) & 255) / 255, ((num >> 8) & 255) / 255, (num & 255) / 255]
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

function computeLayout(width, height, config) {
  const groupScale = 0.8
  const leftX = width * 0.05
  const cardSide = Math.max(120, Math.min(height * 0.66, width * 0.36))
  const cardX = width * 0.55
  const cardY = (height - cardSide) / 2
  const cardRadius = Math.max(10, cardSide * 0.05)
  const discRadius = cardSide * 0.60 * (Number(config.vinylScale) || 1)
  const discX = cardX + cardSide * 0.56
  const discY = cardY + cardSide * 0.56

  const waveX0 = leftX
  const waveX1 = width * 0.51
  const waterY = height * 0.64
  const waveHeight = height * 0.06
  const waveBars = Math.max(48, Math.min(120, Number(config.waveBars) || 96))
  const waveSlot = (waveX1 - waveX0) / waveBars
  const waveBarWidth = Math.max(2, waveSlot * 0.5)
  const waveStep = (waveX1 - waveX0 - waveBarWidth) / Math.max(1, waveBars - 1)

  const progressX0 = leftX
  const progressX1 = width * 0.32
  const progressY = height * 0.565
  const progressWidth = Math.max(2, height * 0.004)
  const thumbRadius = Math.max(4, height * 0.009)

  const lyricSize = Math.max(13, Math.round((height / 1080) * (Number(config.lyricSize) || 52)))
  const lyricY = height * 0.79

  return {
    width,
    height,
    groupScale,
    leftX,
    cardSide,
    cardX,
    cardY,
    cardRadius,
    discRadius,
    discX,
    discY,
    waveX0,
    waveX1,
    waterY,
    waveHeight,
    waveBars,
    waveSlot,
    waveStep,
    waveBarWidth,
    progressX0,
    progressX1,
    progressY,
    progressWidth,
    thumbRadius,
    lyricSize,
    lyricY,
  }
}

/** 按字形实际墨迹左边界对齐到 targetX，消除不同字号字体左边距差异。 */
function fillTextInkLeft(ctx, text, targetX, y) {
  const metrics = ctx.measureText(text)
  const bearing = typeof metrics.actualBoundingBoxLeft === 'number' ? metrics.actualBoundingBoxLeft : 0
  ctx.fillText(text, targetX + bearing, y)
}

function bakeBackgroundCanvas(width, height, backgroundImage, coverImage, config) {
  const canvas = createCanvas2D(width, height)
  const ctx = canvas.getContext('2d')
  const source = backgroundImage || coverImage
  const blur = Math.max(0, Number(config.backgroundBlur) || 0)

  ctx.clearRect(0, 0, width, height)
  if (!source) {
    const gradient = ctx.createLinearGradient(0, 0, width, height)
    gradient.addColorStop(0, '#172033')
    gradient.addColorStop(1, '#0d1017')
    ctx.fillStyle = gradient
    ctx.fillRect(0, 0, width, height)
  } else {
    ctx.save()
    // 略微外扩以消除高斯模糊在边缘处产生的暗角透明边
    const pad = blur > 0 ? blur * 2 : 0
    const targetW = width + pad * 2
    const targetH = height + pad * 2
    const ratio = Math.max(targetW / source.width, targetH / source.height)
    const drawW = source.width * ratio
    const drawH = source.height * ratio
    if (blur > 0 && 'filter' in ctx) ctx.filter = `blur(${blur}px)`
    ctx.drawImage(source, (width - drawW) / 2, (height - drawH) / 2, drawW, drawH)
    ctx.restore()
  }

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

  return canvas
}

function bakeVinylCanvas(discRadius, coverImage) {
  // 2x 超采样绘制唱片底图，配合 WebGL Mipmap 保证旋转时纹理与高光弧平滑无锯齿
  const scale = 2
  const padding = 4
  const size = Math.ceil((discRadius + padding) * 2 * scale)
  const canvas = createCanvas2D(size, size)
  const ctx = canvas.getContext('2d')
  const cx = size / 2
  const cy = size / 2
  const r = discRadius * scale

  ctx.translate(cx, cy)
  ctx.beginPath()
  ctx.arc(0, 0, r, 0, Math.PI * 2)
  ctx.fillStyle = '#0d0d10'
  ctx.fill()
  ctx.lineWidth = Math.max(1, r * 0.012)
  ctx.strokeStyle = '#26262d'
  ctx.stroke()

  for (let step = 8; step < 96; step += 7) {
    ctx.beginPath()
    ctx.arc(0, 0, (r * step) / 100, 0, Math.PI * 2)
    ctx.strokeStyle = step % 14 === 0 ? 'rgba(175,180,190,0.20)' : 'rgba(175,180,190,0.10)'
    ctx.lineWidth = Math.max(1, scale * 0.75)
    ctx.stroke()
  }

  ctx.beginPath()
  ctx.arc(0, 0, r * 0.96, Math.PI * 1.12, Math.PI * 1.7)
  ctx.strokeStyle = 'rgba(235,240,250,0.28)'
  ctx.lineWidth = Math.max(2, r * 0.012)
  ctx.stroke()

  const labelRadius = r * 0.45
  ctx.save()
  ctx.beginPath()
  ctx.arc(0, 0, labelRadius, 0, Math.PI * 2)
  ctx.clip()
  if (coverImage) {
    const ratio = Math.max((labelRadius * 2) / coverImage.width, (labelRadius * 2) / coverImage.height)
    const dw = coverImage.width * ratio
    const dh = coverImage.height * ratio
    ctx.drawImage(coverImage, -dw / 2, -dh / 2, dw, dh)
  } else {
    ctx.fillStyle = '#243244'
    ctx.fillRect(-labelRadius, -labelRadius, labelRadius * 2, labelRadius * 2)
  }
  ctx.restore()

  ctx.beginPath()
  ctx.arc(0, 0, labelRadius, 0, Math.PI * 2)
  ctx.strokeStyle = 'rgba(255,255,255,0.32)'
  ctx.lineWidth = 2 * scale
  ctx.stroke()

  ctx.beginPath()
  ctx.arc(0, 0, Math.max(3 * scale, r * 0.025), 0, Math.PI * 2)
  ctx.fillStyle = '#050507'
  ctx.fill()
  ctx.strokeStyle = 'rgba(255,255,255,0.25)'
  ctx.lineWidth = 1 * scale
  ctx.stroke()

  return { canvas, logicalRadius: discRadius + padding }
}

function bakeTopStaticCanvas(layout, coverImage, gameTitle, title) {
  const { width, height, leftX, cardSide, cardX, cardY, cardRadius } = layout
  const canvas = createCanvas2D(width, height)
  const ctx = canvas.getContext('2d')

  ctx.save()
  ctx.shadowColor = 'rgba(0,0,0,0.45)'
  ctx.shadowBlur = height * 0.035
  ctx.shadowOffsetY = height * 0.012
  ctx.fillStyle = 'rgba(250,250,252,1)'
  roundRectPath(ctx, cardX, cardY, cardSide, cardSide, cardRadius)
  ctx.fill()
  ctx.restore()

  const padding = Math.max(4, cardSide * 0.025)
  drawRoundedImage(
    ctx,
    coverImage,
    cardX + padding,
    cardY + padding,
    cardSide - padding * 2,
    cardSide - padding * 2,
    Math.max(6, cardRadius * 0.8),
  )

  const shownGame = String(gameTitle || '').trim() || 'GAME OST'
  ctx.textAlign = 'left'
  ctx.textBaseline = 'alphabetic'
  ctx.shadowColor = 'rgba(0,0,0,0.65)'
  ctx.shadowBlur = 12
  ctx.fillStyle = '#ffffff'
  ctx.font = `800 ${Math.max(18, Math.round(Math.min(height * 0.085, width * 0.045)))}px ${FONT_FAMILY}`
  fillTextInkLeft(ctx, shownGame, leftX, height * 0.30)

  if (title) {
    ctx.fillStyle = 'rgba(245,248,252,0.92)'
    ctx.font = `400 ${Math.max(14, Math.round(Math.min(height * 0.050, width * 0.028)))}px ${FONT_FAMILY}`
    fillTextInkLeft(ctx, title, leftX, height * 0.41)
  }

  return canvas
}

// --- WebGL2 着色器源码 ---

const QUAD_VS = `#version 300 es
precision highp float;
layout(location = 0) in vec2 aUnit; // [0, 1] x [0, 1]
uniform vec4 uRect; // x0, y0, w, h in group-space pixels
uniform vec2 uResolution;
uniform float uGroupScale;
out vec2 vUv;
void main() {
  vec2 groupPos = uRect.xy + aUnit * uRect.zw;
  vec2 ndcGroup = (groupPos / uResolution) * 2.0 - 1.0;
  ndcGroup.y = -ndcGroup.y;
  gl_Position = vec4(ndcGroup * uGroupScale, 0.0, 1.0);
  vUv = aUnit;
}
`

const TEX_FS = `#version 300 es
precision highp float;
in vec2 vUv;
uniform sampler2D uTex;
out vec4 outColor;
void main() {
  outColor = texture(uTex, vUv);
}
`

const VINYL_FS = `#version 300 es
precision highp float;
in vec2 vUv;
uniform sampler2D uTex;
uniform float uAngle;
out vec4 outColor;
void main() {
  vec2 centered = vUv - 0.5;
  float c = cos(-uAngle);
  float s = sin(-uAngle);
  vec2 rotated = vec2(centered.x * c - centered.y * s, centered.x * s + centered.y * c) + 0.5;
  if (rotated.x < 0.0 || rotated.x > 1.0 || rotated.y < 0.0 || rotated.y > 1.0) {
    outColor = vec4(0.0);
    return;
  }
  outColor = texture(uTex, rotated);
}
`

// 进度条 + 频谱柱 + 水下镜面倒影 + 水面高光 全程在单次片元着色器中解析 SDF 绘制
const DYNAMIC_FS = `#version 300 es
precision highp float;
in vec2 vUv;
uniform vec2 uResolution;
uniform float uGroupScale;

uniform vec4 uProgressRect; // x0, x1, y, width
uniform float uProgress;
uniform float uThumbR;
uniform vec3 uAccentColor;

uniform vec4 uWaveRect; // x0, x1, waterY, waveHeight
uniform float uWaveSlot;
uniform float uWaveBarWidth;
uniform int uWaveBars;
uniform vec3 uWaveColor;
uniform float uBars[120];

out vec4 outColor;

float sdRoundBox(vec2 p, vec2 b, float r) {
  vec2 q = abs(p) - b + r;
  return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - r;
}

float sdCapsule(vec2 p, vec2 a, vec2 b, float r) {
  vec2 pa = p - a;
  vec2 ba = b - a;
  float h = clamp(dot(pa, ba) / max(dot(ba, ba), 1e-6), 0.0, 1.0);
  return length(pa - ba * h) - r;
}

vec4 blendOver(vec4 dst, vec4 srcPremul) {
  return srcPremul + dst * (1.0 - srcPremul.a);
}

vec4 premul(vec3 rgb, float a) {
  return vec4(rgb * a, a);
}

void main() {
  // 顶点着色器已将 uRect=(0,0,W,H) 整体缩放了 uGroupScale，因此 vUv * uResolution 即为 group-space 像素坐标
  vec2 p = vUv * uResolution;
  float aa = 1.0 / uGroupScale;

  vec4 col = vec4(0.0);

  // 1. 进度条（左端严格与 px0 对齐，底轨 + 高亮进度 + 圆形滑块）
  float pw = uProgressRect.w * 0.5;
  float px0 = uProgressRect.x;
  float px1 = uProgressRect.y;
  float py = uProgressRect.z;
  float capStart = px0 + pw;
  float capEnd = max(capStart, px1 - pw);
  float thumbStart = px0 + uThumbR;
  float thumbEnd = max(thumbStart, px1 - uThumbR);
  float thumbX = mix(thumbStart, thumbEnd, clamp(uProgress, 0.0, 1.0));

  if (abs(p.y - py) <= uThumbR + 3.0 && p.x >= px0 - 3.0 && p.x <= px1 + 3.0) {
    float dBg = sdCapsule(p, vec2(capStart, py), vec2(capEnd, py), pw);
    float aBg = 1.0 - smoothstep(-aa * 0.7, aa * 0.7, dBg);
    col = blendOver(col, premul(vec3(1.0), 0.38 * aBg));

    float dFg = sdCapsule(p, vec2(capStart, py), vec2(max(capStart, thumbX), py), pw);
    float aFg = 1.0 - smoothstep(-aa * 0.7, aa * 0.7, dFg);
    col = blendOver(col, premul(uAccentColor, 0.95 * aFg));

    float dThumb = length(p - vec2(thumbX, py)) - uThumbR;
    float aThumb = 1.0 - smoothstep(-aa * 0.7, aa * 0.7, dThumb);
    col = blendOver(col, premul(vec3(1.0), aThumb));
  }

  // 2. 频谱柱与水中倒影（第 0 根柱子左边界严格对齐 wx0，基于槽位索引 O(1) 求值）
  float wx0 = uWaveRect.x;
  float wx1 = uWaveRect.y;
  float waterY = uWaveRect.z;
  float waveH = uWaveRect.w;
  float glintHalfH = max(1.0, uResolution.y * 0.002);

  if (p.x >= wx0 - 2.0 && p.x <= wx1 + 2.0 && p.y >= waterY - waveH - 2.0 && p.y <= waterY + waveH + 2.0) {
    float halfW = uWaveBarWidth * 0.5;
    int idx = clamp(int(floor((p.x - wx0 - halfW) / uWaveSlot + 0.5)), 0, uWaveBars - 1);
    float val = clamp(uBars[idx], 0.0, 1.0);
    float barH = max(2.0, val * waveH);
    float cx = wx0 + halfW + float(idx) * uWaveSlot;
    float radius = min(halfW, barH * 0.5);

    // 倒影（waterY 下方）
    if (p.y >= waterY - aa) {
      float cyRef = waterY + barH * 0.5;
      float dRef = sdRoundBox(p - vec2(cx, cyRef), vec2(halfW, barH * 0.5), radius);
      float covRef = 1.0 - smoothstep(-aa * 0.75, aa * 0.75, dRef);
      if (covRef > 0.001) {
        float t = clamp((p.y - waterY) / max(waveH, 1.0), 0.0, 1.0);
        float alphaGrad = t < 0.6
          ? mix(0.62, 0.34, t / 0.6)
          : mix(0.34, 0.16, (t - 0.6) / 0.4);
        vec3 refColor = uWaveColor * 0.72 + vec3(12.0 / 255.0);
        col = blendOver(col, premul(refColor, alphaGrad * covRef));
      }
    }

    // 实体柱（waterY 上方）
    if (p.y <= waterY + aa) {
      float cyBar = waterY - barH * 0.5;
      float dBar = sdRoundBox(p - vec2(cx, cyBar), vec2(halfW, barH * 0.5), radius);
      float covBar = 1.0 - smoothstep(-aa * 0.75, aa * 0.75, dBar);
      if (covBar > 0.001) {
        vec3 barColor = mix(uWaveColor, vec3(1.0), 0.08 + val * 0.22);
        col = blendOver(col, premul(barColor, 0.94 * covBar));
      }
    }

    // 3. 水面高光横线
    if (abs(p.y - waterY) <= glintHalfH && p.x >= wx0 && p.x <= wx1) {
      float u = (p.x - wx0) / max(wx1 - wx0, 1.0);
      float fade = 1.0 - abs(u * 2.0 - 1.0);
      vec3 glintColor = mix(uWaveColor, vec3(1.0), 0.55);
      float yCov = 1.0 - smoothstep(glintHalfH - aa * 0.5, glintHalfH + aa * 0.5, abs(p.y - waterY));
      col = blendOver(col, premul(glintColor, 0.8 * fade * yCov));
    }
  }

  outColor = col;
}
`

function compileShader(gl, type, source) {
  const shader = gl.createShader(type)
  gl.shaderSource(shader, source)
  gl.compileShader(shader)
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    const info = gl.getShaderInfoLog(shader)
    gl.deleteShader(shader)
    throw new Error(`WebGL 着色器编译失败：${info}`)
  }
  return shader
}

function createProgram(gl, vsSource, fsSource) {
  const vs = compileShader(gl, gl.VERTEX_SHADER, vsSource)
  const fs = compileShader(gl, gl.FRAGMENT_SHADER, fsSource)
  const program = gl.createProgram()
  gl.attachShader(program, vs)
  gl.attachShader(program, fs)
  gl.linkProgram(program)
  gl.deleteShader(vs)
  gl.deleteShader(fs)
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    const info = gl.getProgramInfoLog(program)
    gl.deleteProgram(program)
    throw new Error(`WebGL 程序链接失败：${info}`)
  }
  return program
}

function createTexture(gl, linearMipmap = false) {
  const tex = gl.createTexture()
  gl.bindTexture(gl.TEXTURE_2D, tex)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
  gl.texParameteri(
    gl.TEXTURE_2D,
    gl.TEXTURE_MIN_FILTER,
    linearMipmap ? gl.LINEAR_MIPMAP_LINEAR : gl.LINEAR,
  )
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
  return tex
}

function uploadTexture(gl, tex, source, generateMipmap = false) {
  gl.bindTexture(gl.TEXTURE_2D, tex)
  gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true)
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source)
  if (generateMipmap) {
    gl.generateMipmap(gl.TEXTURE_2D)
  }
}

export class WebGLStudioRenderer {
  constructor(canvas) {
    this.canvas = canvas
    const gl = canvas.getContext('webgl2', {
      alpha: false,
      antialias: false,
      depth: false,
      stencil: false,
      preserveDrawingBuffer: true,
      powerPreference: 'high-performance',
    })
    if (!gl) {
      throw new Error('当前环境不支持 WebGL2，无法启用同构着色器渲染。')
    }
    this.gl = gl

    this.texProgram = createProgram(gl, QUAD_VS, TEX_FS)
    this.vinylProgram = createProgram(gl, QUAD_VS, VINYL_FS)
    this.dynamicProgram = createProgram(gl, QUAD_VS, DYNAMIC_FS)

    this.vao = gl.createVertexArray()
    this.vbo = gl.createBuffer()
    gl.bindVertexArray(this.vao)
    gl.bindBuffer(gl.ARRAY_BUFFER, this.vbo)
    gl.bufferData(
      gl.ARRAY_BUFFER,
      new Float32Array([0, 0, 1, 0, 0, 1, 0, 1, 1, 0, 1, 1]),
      gl.STATIC_DRAW,
    )
    gl.enableVertexAttribArray(0)
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0)
    gl.bindVertexArray(null)

    this.bgTex = createTexture(gl, false)
    this.vinylTex = createTexture(gl, true)
    this.topStaticTex = createTexture(gl, false)
    this.timeTex = createTexture(gl, false)
    this.lyricTex = createTexture(gl, false)

    this._texUniforms = {
      rect: gl.getUniformLocation(this.texProgram, 'uRect'),
      res: gl.getUniformLocation(this.texProgram, 'uResolution'),
      scale: gl.getUniformLocation(this.texProgram, 'uGroupScale'),
      tex: gl.getUniformLocation(this.texProgram, 'uTex'),
    }
    this._vinylUniforms = {
      rect: gl.getUniformLocation(this.vinylProgram, 'uRect'),
      res: gl.getUniformLocation(this.vinylProgram, 'uResolution'),
      scale: gl.getUniformLocation(this.vinylProgram, 'uGroupScale'),
      tex: gl.getUniformLocation(this.vinylProgram, 'uTex'),
      angle: gl.getUniformLocation(this.vinylProgram, 'uAngle'),
    }
    this._dynUniforms = {
      rect: gl.getUniformLocation(this.dynamicProgram, 'uRect'),
      res: gl.getUniformLocation(this.dynamicProgram, 'uResolution'),
      scale: gl.getUniformLocation(this.dynamicProgram, 'uGroupScale'),
      progressRect: gl.getUniformLocation(this.dynamicProgram, 'uProgressRect'),
      progress: gl.getUniformLocation(this.dynamicProgram, 'uProgress'),
      thumbR: gl.getUniformLocation(this.dynamicProgram, 'uThumbR'),
      accentColor: gl.getUniformLocation(this.dynamicProgram, 'uAccentColor'),
      waveRect: gl.getUniformLocation(this.dynamicProgram, 'uWaveRect'),
      waveSlot: gl.getUniformLocation(this.dynamicProgram, 'uWaveSlot'),
      waveBarWidth: gl.getUniformLocation(this.dynamicProgram, 'uWaveBarWidth'),
      waveBars: gl.getUniformLocation(this.dynamicProgram, 'uWaveBars'),
      waveColor: gl.getUniformLocation(this.dynamicProgram, 'uWaveColor'),
      bars: gl.getUniformLocation(this.dynamicProgram, 'uBars[0]'),
    }

    this._barsBuffer = new Float32Array(120)
    this._bgKey = ''
    this._vinylKey = ''
    this._topKey = ''
    this._timeKey = ''
    this._lyricKey = ''
    this._timeRect = [0, 0, 1, 1]
    this._lyricRect = [0, 0, 1, 1]
    this._vinylLogicalRadius = 100
    this._imageVersionMap = new WeakMap()
    this._nextImageId = 1
    this._lyricsVersionMap = new WeakMap()
    this._nextLyricsId = 1
  }

  _imageId(image) {
    if (!image) return 0
    let id = this._imageVersionMap.get(image)
    if (!id) {
      id = this._nextImageId++
      this._imageVersionMap.set(image, id)
    }
    return id
  }

  _lyricsId(lyrics) {
    if (!lyrics || !lyrics.length) return 0
    let id = this._lyricsVersionMap.get(lyrics)
    if (!id) {
      id = this._nextLyricsId++
      this._lyricsVersionMap.set(lyrics, id)
    }
    return id
  }

  _ensureStaticTextures(layout, { backgroundImage, coverImage, config, gameTitle, title }) {
    const gl = this.gl
    const { width, height, discRadius } = layout
    const bgId = this._imageId(backgroundImage)
    const coverId = this._imageId(coverImage)

    const bgKey = `${width}x${height}|${bgId}|${coverId}|${config.backgroundBlur}|${config.darkness}`
    if (bgKey !== this._bgKey) {
      const bgCanvas = bakeBackgroundCanvas(width, height, backgroundImage, coverImage, config)
      uploadTexture(gl, this.bgTex, bgCanvas, false)
      this._bgKey = bgKey
    }

    const vinylKey = `${Math.round(discRadius * 10)}|${coverId}`
    if (vinylKey !== this._vinylKey) {
      const { canvas: vinylCanvas, logicalRadius } = bakeVinylCanvas(discRadius, coverImage)
      uploadTexture(gl, this.vinylTex, vinylCanvas, true)
      this._vinylLogicalRadius = logicalRadius
      this._vinylKey = vinylKey
    }

    const topKey = `${width}x${height}|${coverId}|${gameTitle}|${title}`
    if (topKey !== this._topKey) {
      const topCanvas = bakeTopStaticCanvas(layout, coverImage, gameTitle, title)
      uploadTexture(gl, this.topStaticTex, topCanvas, false)
      this._topKey = topKey
    }
  }

  _ensureTimeTexture(layout, time) {
    const label = formatTime(time)
    const key = `${layout.width}x${layout.height}|${label}`
    if (key === this._timeKey) return

    const fontSize = Math.max(12, Math.round(layout.height * 0.036))
    const pad = 20
    const boxW = Math.ceil(fontSize * 4.5 + pad * 2)
    const boxH = Math.ceil(fontSize * 1.6 + pad * 2)
    const canvas = createCanvas2D(boxW, boxH)
    const ctx = canvas.getContext('2d')

    ctx.textAlign = 'left'
    ctx.textBaseline = 'alphabetic'
    ctx.shadowColor = 'rgba(0,0,0,0.65)'
    ctx.shadowBlur = 12
    ctx.fillStyle = 'rgba(255,255,255,0.9)'
    ctx.font = `500 ${fontSize}px ${FONT_FAMILY}`
    const baselineY = pad + fontSize
    fillTextInkLeft(ctx, label, pad, baselineY)

    uploadTexture(this.gl, this.timeTex, canvas, false)
    this._timeRect = [layout.leftX - pad, layout.height * 0.485 - baselineY, boxW, boxH]
    this._timeKey = key
  }

  _ensureLyricTexture(layout, lyrics, time) {
    const lyricIndex = currentLyricIndex(lyrics, time)
    const lId = this._lyricsId(lyrics)
    const key = `${layout.width}x${layout.height}|${layout.lyricSize}|${lId}|${lyricIndex}`
    if (key === this._lyricKey) return

    const pad = 24
    const maxWidth = layout.waveX1 - layout.waveX0
    const boxW = Math.ceil(maxWidth + pad * 2)
    const lineHeight = layout.lyricSize * 1.3
    const boxH = Math.ceil(lineHeight * 2.5 + pad * 2)
    const canvas = createCanvas2D(boxW, boxH)
    const ctx = canvas.getContext('2d')

    if (lyricIndex >= 0 && lyrics[lyricIndex]) {
      const lyricFont = `700 ${layout.lyricSize}px ${FONT_FAMILY}`
      const wrapped = wrapLines(ctx, lyrics[lyricIndex].text, lyricFont, maxWidth).slice(0, 2)
      ctx.textAlign = 'left'
      ctx.textBaseline = 'middle'
      ctx.shadowColor = 'rgba(0,0,0,0.8)'
      ctx.shadowBlur = 14
      ctx.fillStyle = 'rgba(255,255,255,0.95)'
      ctx.font = lyricFont
      const firstLineY = pad + lineHeight * 0.5
      wrapped.forEach((line, i) => fillTextInkLeft(ctx, line, pad, firstLineY + i * lineHeight))
    }

    uploadTexture(this.gl, this.lyricTex, canvas, false)
    this._lyricRect = [layout.leftX - pad, layout.lyricY - (pad + lineHeight * 0.5), boxW, boxH]
    this._lyricKey = key
  }

  render({
    backgroundImage,
    coverImage,
    config,
    time = 0,
    values = [],
    lyrics = [],
    title = '',
    gameTitle = '',
    duration = 0,
  }) {
    const width = Math.max(2, Math.floor(Number(config.width) || 1920))
    const height = Math.max(2, Math.floor(Number(config.height) || 1080))
    if (this.canvas.width !== width || this.canvas.height !== height) {
      this.canvas.width = width
      this.canvas.height = height
    }

    const layout = computeLayout(width, height, config)
    this._ensureStaticTextures(layout, { backgroundImage, coverImage, config, gameTitle, title })
    this._ensureTimeTexture(layout, time)
    this._ensureLyricTexture(layout, lyrics, time)

    const gl = this.gl
    gl.viewport(0, 0, width, height)
    gl.enable(gl.BLEND)
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA)
    gl.bindVertexArray(this.vao)

    // 1. 背景层（全画幅不缩放）
    gl.useProgram(this.texProgram)
    gl.uniform2f(this._texUniforms.res, width, height)
    gl.uniform1f(this._texUniforms.scale, 1.0)
    gl.uniform4f(this._texUniforms.rect, 0, 0, width, height)
    gl.activeTexture(gl.TEXTURE0)
    gl.bindTexture(gl.TEXTURE_2D, this.bgTex)
    gl.uniform1i(this._texUniforms.tex, 0)
    gl.drawArrays(gl.TRIANGLES, 0, 6)

    // 2. 旋转黑胶唱片（0.8 缩放组底层）
    const angle = (time / Math.max(1, Number(config.rotationPeriod) || 10)) * Math.PI * 2
    const r = this._vinylLogicalRadius
    gl.useProgram(this.vinylProgram)
    gl.uniform2f(this._vinylUniforms.res, width, height)
    gl.uniform1f(this._vinylUniforms.scale, layout.groupScale)
    gl.uniform4f(this._vinylUniforms.rect, layout.discX - r, layout.discY - r, r * 2, r * 2)
    gl.uniform1f(this._vinylUniforms.angle, angle)
    gl.bindTexture(gl.TEXTURE_2D, this.vinylTex)
    gl.uniform1i(this._vinylUniforms.tex, 0)
    gl.drawArrays(gl.TRIANGLES, 0, 6)

    // 3. 静态卡片 + 封面 + 标题（遮挡唱片左侧）
    gl.useProgram(this.texProgram)
    gl.uniform2f(this._texUniforms.res, width, height)
    gl.uniform1f(this._texUniforms.scale, layout.groupScale)
    gl.uniform4f(this._texUniforms.rect, 0, 0, width, height)
    gl.bindTexture(gl.TEXTURE_2D, this.topStaticTex)
    gl.drawArrays(gl.TRIANGLES, 0, 6)

    // 4. GPU 着色器绘制进度条 + 频谱柱 + 水下倒影 + 高光
    this._barsBuffer.fill(0)
    for (let i = 0; i < layout.waveBars; i += 1) {
      this._barsBuffer[i] = Math.max(0, Math.min(1, Number(values[i]) || 0))
    }
    const accent = hexToRgbNorm(config.accent)
    const waveColor = hexToRgbNorm(config.waveColor, [1, 1, 1])
    const progress = Math.max(0, Math.min(1, time / Math.max(0.001, Number(duration) || 0)))

    gl.useProgram(this.dynamicProgram)
    gl.uniform2f(this._dynUniforms.res, width, height)
    gl.uniform1f(this._dynUniforms.scale, layout.groupScale)
    gl.uniform4f(this._dynUniforms.rect, 0, 0, width, height)
    gl.uniform4f(
      this._dynUniforms.progressRect,
      layout.progressX0,
      layout.progressX1,
      layout.progressY,
      layout.progressWidth,
    )
    gl.uniform1f(this._dynUniforms.progress, progress)
    gl.uniform1f(this._dynUniforms.thumbR, layout.thumbRadius)
    gl.uniform3f(this._dynUniforms.accentColor, accent[0], accent[1], accent[2])
    gl.uniform4f(
      this._dynUniforms.waveRect,
      layout.waveX0,
      layout.waveX1,
      layout.waterY,
      layout.waveHeight,
    )
    gl.uniform1f(this._dynUniforms.waveSlot, layout.waveStep)
    gl.uniform1f(this._dynUniforms.waveBarWidth, layout.waveBarWidth)
    gl.uniform1i(this._dynUniforms.waveBars, layout.waveBars)
    gl.uniform3f(this._dynUniforms.waveColor, waveColor[0], waveColor[1], waveColor[2])
    gl.uniform1fv(this._dynUniforms.bars, this._barsBuffer)
    gl.drawArrays(gl.TRIANGLES, 0, 6)

    // 5. 缓存的时间文本 & 同步歌词纹理
    gl.useProgram(this.texProgram)
    gl.uniform2f(this._texUniforms.res, width, height)
    gl.uniform1f(this._texUniforms.scale, layout.groupScale)
    gl.uniform4f(this._texUniforms.rect, ...this._timeRect)
    gl.bindTexture(gl.TEXTURE_2D, this.timeTex)
    gl.drawArrays(gl.TRIANGLES, 0, 6)

    gl.uniform4f(this._texUniforms.rect, ...this._lyricRect)
    gl.bindTexture(gl.TEXTURE_2D, this.lyricTex)
    gl.drawArrays(gl.TRIANGLES, 0, 6)

    gl.bindVertexArray(null)
  }

  dispose() {
    const gl = this.gl
    gl.deleteTexture(this.bgTex)
    gl.deleteTexture(this.vinylTex)
    gl.deleteTexture(this.topStaticTex)
    gl.deleteTexture(this.timeTex)
    gl.deleteTexture(this.lyricTex)
    gl.deleteBuffer(this.vbo)
    gl.deleteVertexArray(this.vao)
    gl.deleteProgram(this.texProgram)
    gl.deleteProgram(this.vinylProgram)
    gl.deleteProgram(this.dynamicProgram)
  }
}
