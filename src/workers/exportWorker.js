import { ArrayBufferTarget, Muxer } from 'mp4-muxer'
import { computeSpectrumFeatures } from '../audio/spectrum.js'
import { WebGLStudioRenderer } from '../renderer/webglRenderer.js'

let cancelled = false

function pickVideoCodecs(width, height, fps) {
  const macroblocksPerSec = Math.ceil(width / 16) * Math.ceil(height / 16) * fps
  // 根据分辨率与帧率选择匹配的 H.264 AVC Level（3.1 / 4.2 / 5.1 / 5.2）
  if (macroblocksPerSec <= 245760) {
    return ['avc1.640028', 'avc1.4d0028', 'avc1.42e028', 'avc1.64002a', 'avc1.4d002a']
  }
  if (macroblocksPerSec <= 522240) {
    return ['avc1.64002a', 'avc1.4d002a', 'avc1.42e02a', 'avc1.640033']
  }
  if (macroblocksPerSec <= 983040) {
    return ['avc1.640033', 'avc1.4d0033', 'avc1.640034', 'avc1.4d0034']
  }
  return ['avc1.640034', 'avc1.4d0034', 'avc1.640033']
}

async function resolveVideoConfig(width, height, fps, bitrate) {
  const codecs = pickVideoCodecs(width, height, fps)
  for (const hardwareAcceleration of ['prefer-hardware', 'no-preference']) {
    for (const codec of codecs) {
      const candidate = {
        codec,
        width,
        height,
        bitrate,
        framerate: fps,
        hardwareAcceleration,
        avc: { format: 'avc' },
      }
      try {
        const support = await VideoEncoder.isConfigSupported(candidate)
        if (support.supported) {
          return { config: support.config || candidate, hardwareAcceleration }
        }
      } catch {
        // 忽略不支持的 codec 字符串，继续尝试下一个候选
      }
    }
  }
  throw new Error(`当前浏览器不支持 ${width}x${height}@${fps}fps 的 H.264 WebCodecs 视频编码。`)
}

async function resolveAudioConfig(sampleRate, numberOfChannels, bitrate) {
  const candidates = [
    { muxerCodec: 'aac', codec: 'mp4a.40.2', bitrate },
    { muxerCodec: 'opus', codec: 'opus', bitrate: Math.min(bitrate, 192_000) },
  ]
  for (const item of candidates) {
    const config = {
      codec: item.codec,
      sampleRate,
      numberOfChannels,
      bitrate: item.bitrate,
    }
    try {
      const support = await AudioEncoder.isConfigSupported(config)
      if (support.supported) {
        return { muxerCodec: item.muxerCodec, config: support.config || config }
      }
    } catch {
      // 忽略并尝试回退
    }
  }
  throw new Error('当前浏览器不支持 AAC 或 Opus 的 WebCodecs 音频编码。')
}

function waitForQueueBelow(encoder, maxQueue) {
  if (encoder.encodeQueueSize <= maxQueue) return Promise.resolve()
  return new Promise((resolve) => {
    const check = () => {
      if (encoder.encodeQueueSize <= maxQueue || cancelled) {
        encoder.removeEventListener?.('dequeue', check)
        resolve()
      }
    }
    if (typeof encoder.addEventListener === 'function') {
      encoder.addEventListener('dequeue', check)
    } else {
      const poll = () => {
        if (encoder.encodeQueueSize <= maxQueue || cancelled) resolve()
        else setTimeout(poll, 4)
      }
      setTimeout(poll, 4)
    }
  })
}

const yieldEventLoop = () => new Promise((resolve) => setTimeout(resolve, 0))

async function runExport(payload) {
  const {
    config,
    width,
    height,
    fps,
    gameTitle,
    title,
    lyrics,
    duration,
    coverBitmap,
    backgroundBitmap,
    fftSampleRate,
    mono,
    encodeSampleRate,
    channels,
  } = payload

  let renderer = null
  let videoEncoder = null
  let audioEncoder = null

  try {
    if (typeof OffscreenCanvas === 'undefined') {
      throw new Error('当前浏览器不支持 OffscreenCanvas，无法在后台线程导出视频。')
    }

    const waveBars = Math.max(48, Math.min(120, Number(config.waveBars) || 96))
    self.postMessage({ type: 'stage', message: '计算音频频谱…', progress: 0.02 })
    const { frameCount, features } = computeSpectrumFeatures(mono, fftSampleRate, fps, waveBars)
    if (cancelled) return

    const videoBitrate = Math.round(
      Math.max(2_500_000, Math.min(45_000_000, width * height * Math.sqrt(fps / 30) * 4.2)),
    )
    const audioBitrate = 192_000
    const numberOfChannels = channels.length

    const [{ config: videoConfig, hardwareAcceleration }, audioResolved] = await Promise.all([
      resolveVideoConfig(width, height, fps, videoBitrate),
      resolveAudioConfig(encodeSampleRate, numberOfChannels, audioBitrate),
    ])

    const target = new ArrayBufferTarget()
    const muxer = new Muxer({
      target,
      video: {
        codec: 'avc',
        width,
        height,
        frameRate: fps,
      },
      audio: {
        codec: audioResolved.muxerCodec,
        numberOfChannels,
        sampleRate: encodeSampleRate,
      },
      fastStart: 'in-memory',
      firstTimestampBehavior: 'offset',
    })

    let encoderError = null
    videoEncoder = new VideoEncoder({
      output: (chunk, meta) => muxer.addVideoChunk(chunk, meta),
      error: (err) => {
        encoderError = err
      },
    })
    audioEncoder = new AudioEncoder({
      output: (chunk, meta) => muxer.addAudioChunk(chunk, meta),
      error: (err) => {
        encoderError = err
      },
    })

    videoEncoder.configure(videoConfig)
    audioEncoder.configure(audioResolved.config)

    // 1. 编码音轨（分段馈送 f32-planar AudioData）
    self.postMessage({ type: 'stage', message: '编码音轨…', progress: 0.06 })
    const totalSamples = channels[0].length
    const chunkSamples = 4096
    const planarScratch = new Float32Array(chunkSamples * numberOfChannels)

    for (let offset = 0; offset < totalSamples; offset += chunkSamples) {
      if (cancelled || encoderError) break
      const count = Math.min(chunkSamples, totalSamples - offset)
      const dataBuffer = count === chunkSamples ? planarScratch : new Float32Array(count * numberOfChannels)
      for (let ch = 0; ch < numberOfChannels; ch += 1) {
        dataBuffer.set(channels[ch].subarray(offset, offset + count), ch * count)
      }
      const audioData = new AudioData({
        format: 'f32-planar',
        sampleRate: encodeSampleRate,
        numberOfFrames: count,
        numberOfChannels,
        timestamp: Math.round((offset / encodeSampleRate) * 1_000_000),
        data: dataBuffer,
      })
      audioEncoder.encode(audioData)
      audioData.close()
      if (audioEncoder.encodeQueueSize > 16) {
        await waitForQueueBelow(audioEncoder, 8)
      }
    }
    if (encoderError) throw encoderError
    if (cancelled) return

    // 2. 使用与预览完全同构的 WebGL2 着色器逐帧渲染并硬编码
    const canvas = new OffscreenCanvas(width, height)
    renderer = new WebGLStudioRenderer(canvas)

    const hwHint = hardwareAcceleration === 'prefer-hardware' ? 'GPU 加速' : 'WebCodecs'
    self.postMessage({ type: 'stage', message: `正在渲染并编码（${hwHint}）…`, progress: 0.08 })

    const frameDurationUs = Math.round(1_000_000 / fps)
    const keyFrameInterval = Math.max(1, fps * 2)
    const reportEvery = Math.max(1, Math.floor(frameCount / 50))
    const barSlice = new Float32Array(waveBars)

    for (let frameIndex = 0; frameIndex < frameCount; frameIndex += 1) {
      if (cancelled) return
      if (encoderError) throw encoderError

      const rowOffset = frameIndex * waveBars
      barSlice.set(features.subarray(rowOffset, rowOffset + waveBars))

      renderer.render({
        backgroundImage: backgroundBitmap,
        coverImage: coverBitmap,
        config: { ...config, width, height },
        time: frameIndex / fps,
        values: barSlice,
        lyrics,
        title,
        gameTitle,
        duration,
      })

      const frame = new VideoFrame(canvas, {
        timestamp: Math.round((frameIndex / fps) * 1_000_000),
        duration: frameDurationUs,
      })
      videoEncoder.encode(frame, { keyFrame: frameIndex % keyFrameInterval === 0 })
      frame.close()

      if (videoEncoder.encodeQueueSize >= 8) {
        await waitForQueueBelow(videoEncoder, 4)
      } else if (frameIndex % 16 === 15) {
        // 定期让出事件循环，确保终止指令能即时被响应
        await yieldEventLoop()
      }

      if ((frameIndex + 1) % reportEvery === 0 || frameIndex === frameCount - 1) {
        const progress = 0.08 + ((frameIndex + 1) / frameCount) * 0.88
        self.postMessage({ type: 'progress', progress })
      }
    }

    if (cancelled) return
    if (encoderError) throw encoderError

    self.postMessage({ type: 'stage', message: '封装 MP4…', progress: 0.97 })
    await Promise.all([videoEncoder.flush(), audioEncoder.flush()])
    if (encoderError) throw encoderError

    muxer.finalize()
    const buffer = target.buffer
    self.postMessage({ type: 'done', buffer, hardwareAcceleration }, [buffer])
  } finally {
    try {
      if (videoEncoder && videoEncoder.state !== 'closed') videoEncoder.close()
    } catch {}
    try {
      if (audioEncoder && audioEncoder.state !== 'closed') audioEncoder.close()
    } catch {}
    try {
      renderer?.dispose()
    } catch {}
    try {
      coverBitmap?.close()
    } catch {}
    try {
      backgroundBitmap?.close()
    } catch {}
  }
}

self.onmessage = async (event) => {
  const { type, payload } = event.data || {}
  if (type === 'cancel') {
    cancelled = true
    return
  }
  if (type === 'start') {
    cancelled = false
    try {
      await runExport(payload)
    } catch (err) {
      if (!cancelled) {
        self.postMessage({
          type: 'error',
          error: err instanceof Error ? err.message : String(err || '导出失败'),
        })
      }
    }
  }
}
