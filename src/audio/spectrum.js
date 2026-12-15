function buildBitReversal(n) {
  const rev = new Uint32Array(n)
  const bits = Math.log2(n) | 0
  for (let i = 0; i < n; i += 1) {
    let x = i
    let r = 0
    for (let b = 0; b < bits; b += 1) {
      r = (r << 1) | (x & 1)
      x >>= 1
    }
    rev[i] = r
  }
  return rev
}

function createFftContext(fftSize) {
  const rev = buildBitReversal(fftSize)
  const half = fftSize >> 1
  const cosTable = new Float32Array(half)
  const sinTable = new Float32Array(half)
  for (let i = 0; i < half; i += 1) {
    const angle = (-2 * Math.PI * i) / fftSize
    cosTable[i] = Math.cos(angle)
    sinTable[i] = Math.sin(angle)
  }
  const re = new Float32Array(fftSize)
  const im = new Float32Array(fftSize)

  function transform() {
    for (let i = 0; i < fftSize; i += 1) {
      const j = rev[i]
      if (i < j) {
        const tr = re[i]
        re[i] = re[j]
        re[j] = tr
        const ti = im[i]
        im[i] = im[j]
        im[j] = ti
      }
    }

    for (let size = 2; size <= fftSize; size <<= 1) {
      const halfSize = size >> 1
      const step = fftSize / size
      for (let i = 0; i < fftSize; i += size) {
        for (let k = 0; k < halfSize; k += 1) {
          const tableIdx = k * step
          const wr = cosTable[tableIdx]
          const wi = sinTable[tableIdx]
          const evenIdx = i + k
          const oddIdx = evenIdx + halfSize
          const tr = wr * re[oddIdx] - wi * im[oddIdx]
          const ti = wr * im[oddIdx] + wi * re[oddIdx]
          re[oddIdx] = re[evenIdx] - tr
          im[oddIdx] = im[evenIdx] - ti
          re[evenIdx] += tr
          im[evenIdx] += ti
        }
      }
    }
  }

  return { re, im, transform }
}

/**
 * 计算与原服务端一致的逐帧对数频带 FFT 频谱特征。
 * 返回扁平化 Float32Array，长度为 frameCount * bars。
 */
export function computeSpectrumFeatures(pcm, sampleRate, fps, bars, windowSize = 2048) {
  if (!pcm || pcm.length === 0) {
    return {
      frameCount: 1,
      bars,
      features: new Float32Array(bars),
    }
  }

  const duration = pcm.length / sampleRate
  const frameCount = Math.max(1, Math.ceil(duration * fps))
  const maxPow2 = 2 ** Math.floor(Math.log2(Math.max(512, pcm.length)))
  const fftSize = Math.min(windowSize, Math.max(512, maxPow2))
  const bins = (fftSize >> 1) + 1

  const window = new Float32Array(fftSize)
  for (let i = 0; i < fftSize; i += 1) {
    window[i] = 0.5 * (1 - Math.cos((2 * Math.PI * i) / (fftSize - 1)))
  }

  const lowHz = 40.0
  let highHz = Math.min(16000.0, sampleRate / 2 - 100)
  if (highHz <= lowHz) highHz = sampleRate / 2

  const binHz = sampleRate / fftSize
  const bandStart = new Int32Array(bars)
  const bandEnd = new Int32Array(bars)
  for (let b = 0; b < bars; b += 1) {
    const f0 = lowHz * (highHz / lowHz) ** (b / bars)
    const f1 = lowHz * (highHz / lowHz) ** ((b + 1) / bars)
    const s = Math.max(0, Math.min(bins - 1, Math.ceil(f0 / binHz)))
    const e = Math.max(s + 1, Math.min(bins, Math.ceil(f1 / binHz)))
    bandStart[b] = s
    bandEnd[b] = e
  }

  const fft = createFftContext(fftSize)
  const magnitudes = new Float32Array(bins)
  const features = new Float32Array(frameCount * bars)
  const step = sampleRate / fps
  const halfFft = fftSize >> 1

  for (let frame = 0; frame < frameCount; frame += 1) {
    const center = Math.floor(frame * step)
    const start = center - halfFft
    for (let i = 0; i < fftSize; i += 1) {
      const idx = start + i
      fft.re[i] = idx >= 0 && idx < pcm.length ? pcm[idx] * window[i] : 0
      fft.im[i] = 0
    }
    fft.transform()

    for (let k = 0; k < bins; k += 1) {
      magnitudes[k] = Math.hypot(fft.re[k], fft.im[k])
    }

    const rowOffset = frame * bars
    for (let b = 0; b < bars; b += 1) {
      const s = bandStart[b]
      const e = bandEnd[b]
      let sum = 0
      for (let k = s; k < e; k += 1) sum += magnitudes[k]
      features[rowOffset + b] = sum / (e - s)
    }
  }

  // 每个频段按 96 分位数归一化并限幅
  const colScratch = new Float32Array(frameCount)
  const p96Index = Math.min(frameCount - 1, Math.floor((frameCount - 1) * 0.96))
  for (let b = 0; b < bars; b += 1) {
    for (let f = 0; f < frameCount; f += 1) {
      colScratch[f] = features[f * bars + b]
    }
    colScratch.sort()
    const ref = Math.max(colScratch[p96Index], 1e-6)
    for (let f = 0; f < frameCount; f += 1) {
      const v = features[f * bars + b] / ref
      features[f * bars + b] = v < 0 ? 0 : v > 1.4 ? 1.4 : v
    }
  }

  // Attack / Decay 时间平滑
  const attack = 0.62
  const decay = 0.14
  for (let f = 1; f < frameCount; f += 1) {
    const currOffset = f * bars
    const prevOffset = (f - 1) * bars
    for (let b = 0; b < bars; b += 1) {
      const cur = features[currOffset + b]
      const prev = features[prevOffset + b]
      const alpha = cur > prev ? attack : decay
      features[currOffset + b] = prev * (1 - alpha) + cur * alpha
    }
  }

  return { frameCount, bars, features }
}

/**
 * 在浏览器主线程解码音频文件，输出用于 FFT 的单声道 PCM 与用于编码的标准化立体声/单声道 PCM。
 */
export async function decodeAudioForExport(file) {
  const AudioContextClass = window.AudioContext || window.webkitAudioContext
  if (!AudioContextClass) {
    throw new Error('当前浏览器不支持 Web Audio API，无法解码音频。')
  }

  const arrayBuffer = await file.arrayBuffer()
  const context = new AudioContextClass()
  let decoded
  try {
    decoded = await context.decodeAudioData(arrayBuffer)
  } finally {
    await context.close().catch(() => {})
  }

  const duration = decoded.duration
  const numChannels = decoded.numberOfChannels
  const length = decoded.length
  const fftSampleRate = decoded.sampleRate

  const mono = new Float32Array(length)
  for (let ch = 0; ch < numChannels; ch += 1) {
    const data = decoded.getChannelData(ch)
    for (let i = 0; i < length; i += 1) {
      mono[i] += data[i] / numChannels
    }
  }

  // AAC / Opus 编码对采样率（44100/48000）与声道数（<=2）最兼容；必要时用 OfflineAudioContext 重采样
  const targetChannels = Math.min(2, Math.max(1, numChannels))
  const validRates = [44100, 48000]
  let encodeBuffer = decoded
  if (!validRates.includes(decoded.sampleRate) || numChannels > 2) {
    const targetRate = 48000
    const frameLength = Math.max(1, Math.ceil(duration * targetRate))
    const offline = new OfflineAudioContext(targetChannels, frameLength, targetRate)
    const source = offline.createBufferSource()
    source.buffer = decoded
    source.connect(offline.destination)
    source.start(0)
    encodeBuffer = await offline.startRendering()
  }

  const channels = []
  for (let ch = 0; ch < encodeBuffer.numberOfChannels; ch += 1) {
    // 拷贝为独立 Float32Array 以便通过 Transferable 零拷贝送入 Worker
    channels.push(new Float32Array(encodeBuffer.getChannelData(ch)))
  }

  return {
    duration,
    fftSampleRate,
    mono,
    encodeSampleRate: encodeBuffer.sampleRate,
    channels,
  }
}
