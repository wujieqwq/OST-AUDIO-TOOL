import { decodeAudioForExport } from '../audio/spectrum.js'
import { parseLyrics } from '../lyrics.js'

export function ensureWebCodecsSupport() {
  if (typeof VideoEncoder === 'undefined' || typeof AudioEncoder === 'undefined') {
    throw new Error('当前浏览器不支持 WebCodecs API，请使用最新版 Chrome / Edge / Safari。')
  }
  if (typeof OffscreenCanvas === 'undefined') {
    throw new Error('当前浏览器不支持 OffscreenCanvas，无法进行离线导出。')
  }
}

/**
 * 在浏览器端完成音频解码、WebGL 同构逐帧渲染与 WebCodecs 硬编码封装 MP4。
 */
export async function exportTrackToMp4({
  track,
  coverFile,
  backgroundFile,
  config,
  gameTitle,
  lyrics,
  rawLyricsText,
  onProgress,
  signal,
}) {
  ensureWebCodecsSupport()
  if (signal?.aborted) throw new DOMException('已终止导出', 'AbortError')

  // H.264 编码要求宽高为偶数
  const width = Math.max(320, Math.floor(Number(config.width) || 1920) & ~1)
  const height = Math.max(240, Math.floor(Number(config.height) || 1080) & ~1)
  const fps = Math.max(1, Math.min(120, Math.floor(Number(config.fps) || 30)))

  onProgress?.({ progress: 0.01, stage: '解码音频与准备素材…' })
  const [audioData, coverBitmap, backgroundBitmap] = await Promise.all([
    decodeAudioForExport(track.file),
    coverFile ? createImageBitmap(coverFile) : Promise.resolve(null),
    backgroundFile ? createImageBitmap(backgroundFile) : Promise.resolve(null),
  ])

  const resolvedLyrics = Array.isArray(lyrics)
    ? lyrics
    : parseLyrics(rawLyricsText || '', audioData.duration, Number(track.offset) || 0)

  if (signal?.aborted) {
    coverBitmap?.close()
    backgroundBitmap?.close()
    throw new DOMException('已终止导出', 'AbortError')
  }

  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('../workers/exportWorker.js', import.meta.url), {
      type: 'module',
    })

    let settled = false
    const cleanup = () => {
      signal?.removeEventListener('abort', onAbort)
      worker.terminate()
    }

    const onAbort = () => {
      if (settled) return
      settled = true
      worker.postMessage({ type: 'cancel' })
      cleanup()
      reject(new DOMException('已终止导出', 'AbortError'))
    }

    if (signal) {
      if (signal.aborted) {
        onAbort()
        return
      }
      signal.addEventListener('abort', onAbort, { once: true })
    }

    worker.onmessage = (event) => {
      if (settled) return
      const msg = event.data || {}
      if (msg.type === 'stage' || msg.type === 'progress') {
        onProgress?.({ progress: msg.progress, stage: msg.message })
        return
      }
      if (msg.type === 'done') {
        settled = true
        cleanup()
        resolve({
          blob: new Blob([msg.buffer], { type: 'video/mp4' }),
          duration: audioData.duration,
          hardwareAcceleration: msg.hardwareAcceleration,
        })
        return
      }
      if (msg.type === 'error') {
        settled = true
        cleanup()
        reject(new Error(msg.error || '视频渲染失败'))
      }
    }

    worker.onerror = (event) => {
      if (settled) return
      settled = true
      cleanup()
      reject(new Error(event.message || '导出工作线程发生异常'))
    }

    const transferList = [audioData.mono.buffer, ...audioData.channels.map((c) => c.buffer)]
    if (coverBitmap) transferList.push(coverBitmap)
    if (backgroundBitmap) transferList.push(backgroundBitmap)

    worker.postMessage(
      {
        type: 'start',
        payload: {
          config,
          width,
          height,
          fps,
          gameTitle,
          title: track.title || '',
          lyrics: resolvedLyrics,
          duration: audioData.duration,
          coverBitmap,
          backgroundBitmap,
          fftSampleRate: audioData.fftSampleRate,
          mono: audioData.mono,
          encodeSampleRate: audioData.encodeSampleRate,
          channels: audioData.channels,
        },
      },
      transferList,
    )
  })
}
