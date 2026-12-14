import React, { useEffect, useMemo, useRef, useState } from 'react'
import { cancelJob, createJob, extractEmbeddedLyrics, getJob } from './api.js'
import { parseLyrics } from './lyrics.js'
import { drawPreviewFrame, idleBars } from './preview.js'

const DEFAULT_CONFIG = {
  template: 'reference',
  width: 1920,
  height: 1080,
  fps: 30,
  bars: 60,
  accent: '#5eead4',
  rotationPeriod: 10,
  vinylScale: 1,
  vinylX: 0.31,
  vinylY: 0.53,
  spectrumCenterY: 0.58,
  spectrumHeight: 0.36,
  waveBars: 96,
  waveColor: '#ffffff',
  referenceDarkness: 0.10,
  lyricSize: 52,
  lyricY: 0.29,
  backgroundBlur: 0,
  darkness: 0.12,
  crf: 20,
  preset: 'veryfast',
  audioBitrate: '192k',
}

const RESOLUTIONS = {
  '1920x1080': [1920, 1080],
  '2560x1440': [2560, 1440],
  '3840x2160': [3840, 2160],
  '1080x1920': [1080, 1920],
  '1080x1080': [1080, 1080],
  custom: null,
}

const uid = () => Math.random().toString(36).slice(2, 10)
const stripExt = (name) => name.replace(/\.[^/.]+$/, '')
const isAudio = (file) => /\.(mp3|wav|flac|m4a|aac|ogg|opus)$/i.test(file.name)
const isLrc = (file) => /\.lrc$/i.test(file.name)
const cleanTitle = (name) => stripExt(name).replace(/^\d+[\s._-]+/, '').replace(/[_]+/g, ' ').trim() || stripExt(name)
const formatBytes = (size) => {
  if (!size) return '0 B'
  const units = ['B', 'KB', 'MB', 'GB']
  const index = Math.min(units.length - 1, Math.floor(Math.log(size) / Math.log(1024)))
  return `${(size / 1024 ** index).toFixed(index === 0 ? 0 : 1)} ${units[index]}`
}

function mapFrequencyData(data, bars, sampleRate) {
  const binHz = sampleRate / 2 / Math.max(1, data.length)
  const low = 40
  const high = Math.min(16000, sampleRate / 2 - 100)
  const edges = Array.from({ length: bars + 1 }, (_, index) => low * (high / low) ** (index / bars))
  const result = new Array(bars).fill(0)
  for (let band = 0; band < bars; band += 1) {
    const start = Math.max(0, Math.floor(edges[band] / binHz))
    const end = Math.max(start + 1, Math.min(data.length, Math.ceil(edges[band + 1] / binHz)))
    let peak = 0
    for (let bin = start; bin < end; bin += 1) peak = Math.max(peak, data[bin])
    result[band] = peak / 255
  }
  return result
}

function Slider({ label, value, min, max, step, suffix = '', onChange }) {
  return (
    <label className="field slider-field">
      <span className="field-label">
        {label}
        <em>{value}{suffix}</em>
      </span>
      <input type="range" min={min} max={max} step={step} value={value} onChange={(event) => onChange(Number(event.target.value))} />
    </label>
  )
}

function Section({ title, children }) {
  return (
    <section className="setting-section">
      <h3>{title}</h3>
      {children}
    </section>
  )
}

export default function App() {
  const [gameTitle, setGameTitle] = useState('')
  const [cover, setCover] = useState(null)
  const [background, setBackground] = useState(null)
  const [config, setConfig] = useState(DEFAULT_CONFIG)
  const [tracks, setTracks] = useState([])
  const [selectedId, setSelectedId] = useState(null)
  const [previewImages, setPreviewImages] = useState({ cover: null, background: null })
  const [audioUrl, setAudioUrl] = useState('')
  const [job, setJob] = useState(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')

  const canvasRef = useRef(null)
  const audioRef = useRef(null)
  const audioContextRef = useRef(null)
  const analyserRef = useRef(null)
  const frequencyDataRef = useRef(null)
  const coverInputRef = useRef(null)
  const backgroundInputRef = useRef(null)
  const audioInputRef = useRef(null)
  const lyricsInputRef = useRef(null)
  const lyricsFileInputRef = useRef(null)

  const selected = tracks.find((track) => track.id === selectedId) || tracks[0] || null

  const previewLyrics = useMemo(() => {
    if (!selected) return []
    if (selected.lyricsMode === 'none') return []
    if (selected.lyricsMode === 'manual') return parseLyrics(selected.manualLyrics)
    if (selected.lyricsMode === 'embedded') return parseLyrics(selected.extractedLyrics || '')
    // auto 模式按后端同样优先级回退：同名 LRC → 内嵌 → 手动，保证手动歌词在无 LRC/内嵌时可见
    if (selected.lyrics && selected.lyrics.length) return selected.lyrics
    if (selected.extractedLyrics) return parseLyrics(selected.extractedLyrics)
    return parseLyrics(selected.manualLyrics)
  }, [selected])

  const updateConfig = (key, value) => setConfig((current) => ({ ...current, [key]: value }))
  const updateTrack = (id, patch) => setTracks((current) => current.map((track) => (track.id === id ? { ...track, ...patch } : track)))

  useEffect(() => {
    let cancelled = false
    const load = (file) => new Promise((resolve) => {
      if (!file) {
        resolve(null)
        return
      }
      const url = URL.createObjectURL(file)
      const image = new Image()
      image.onload = () => {
        URL.revokeObjectURL(url)
        resolve(image)
      }
      image.onerror = () => {
        URL.revokeObjectURL(url)
        resolve(null)
      }
      image.src = url
    })
    Promise.all([load(cover), load(background)]).then(([coverImage, backgroundImage]) => {
      if (!cancelled) setPreviewImages({ cover: coverImage, background: backgroundImage })
    })
    return () => { cancelled = true }
  }, [cover, background])

  useEffect(() => {
    if (!selected) {
      setAudioUrl('')
      return undefined
    }
    const url = URL.createObjectURL(selected.file)
    setAudioUrl(url)
    return () => URL.revokeObjectURL(url)
  }, [selected?.id]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    let animation = 0
    const render = () => {
      const canvas = canvasRef.current
      if (canvas) {
        const bars = Math.max(48, Math.min(120, Number(config.waveBars) || 96))
        let values = idleBars(bars, performance.now() / 1000)
        const analyser = analyserRef.current
        if (analyser && audioRef.current && !audioRef.current.paused) {
          if (!frequencyDataRef.current || frequencyDataRef.current.length !== analyser.frequencyBinCount) {
            frequencyDataRef.current = new Uint8Array(analyser.frequencyBinCount)
          }
          analyser.getByteFrequencyData(frequencyDataRef.current)
          values = mapFrequencyData(frequencyDataRef.current, bars, audioContextRef.current?.sampleRate || 44100)
        }
        drawPreviewFrame({
          canvas,
          backgroundImage: previewImages.background,
          coverImage: previewImages.cover,
          config,
          time: audioRef.current?.currentTime || 0,
          values,
          lyrics: previewLyrics,
          title: selected?.title || '',
          gameTitle,
          duration: audioRef.current?.duration || 0,
        })
      }
      animation = requestAnimationFrame(render)
    }
    animation = requestAnimationFrame(render)
    return () => cancelAnimationFrame(animation)
  }, [config, previewImages, previewLyrics, selected?.title, gameTitle])

  useEffect(() => {
    if (!job || ['completed', 'failed', 'cancelled'].includes(job.status)) return undefined
    const timer = setTimeout(async () => {
      try {
        setJob(await getJob(job.id))
      } catch (requestError) {
        if (requestError.code === 404) {
          // 服务重启导致任务记录丢失：终止轮询并给出明确提示，避免无限刷错误
          setJob((current) => (current ? { ...current, status: 'failed', error: requestError.message } : current))
          setError(requestError.message)
        } else {
          setError(requestError.message)
        }
      }
    }, 900)
    return () => clearTimeout(timer)
  }, [job])

  async function handleCancel() {
    if (!job) return
    try {
      await cancelJob(job.id)
      setJob((current) => (current ? { ...current, message: '正在终止…' } : current))
    } catch (requestError) {
      // 任务可能刚好结束，刷新一次真实状态
      try {
        setJob(await getJob(job.id))
      } catch (_) {
        setError(requestError.message)
      }
    }
  }

  async function ensureAnalyser() {
    try {
      if (!audioContextRef.current && audioRef.current) {
        const AudioContextClass = window.AudioContext || window.webkitAudioContext
        if (!AudioContextClass) return
        const context = new AudioContextClass()
        const analyser = context.createAnalyser()
        analyser.fftSize = 2048
        analyser.smoothingTimeConstant = 0.78
        const source = context.createMediaElementSource(audioRef.current)
        source.connect(analyser)
        analyser.connect(context.destination)
        audioContextRef.current = context
        analyserRef.current = analyser
      }
      if (audioContextRef.current?.state === 'suspended') await audioContextRef.current.resume()
    } catch {
      analyserRef.current = null
    }
  }

  async function addAudioFiles(fileList) {
    const files = Array.from(fileList || [])
    const audioFiles = files.filter(isAudio)
    if (!audioFiles.length) {
      setNotice('没有找到可识别的音频文件。')
      return
    }
    const additions = await Promise.all(audioFiles.map(async (file) => {
      const base = stripExt(file.name)
      const matchedLrc = files.find((item) => isLrc(item) && stripExt(item.name) === base) || null
      const lyrics = matchedLrc ? parseLyrics(await matchedLrc.text()) : []
      return {
        id: uid(),
        file,
        title: cleanTitle(file.name),
        lyricsMode: matchedLrc ? 'lrc' : 'auto',
        lyricsFile: matchedLrc,
        extractedLyrics: '',
        manualLyrics: '',
        lyrics,
        offset: 0,
      }
    }))
    setTracks((current) => [...current, ...additions])
    setSelectedId((current) => current || additions[0].id)
    setNotice(`已添加 ${additions.length} 首曲目。`)
  }

  function stopCurrentPlayback(id) {
    if (selected?.id === id && audioRef.current) {
      audioRef.current.pause()
      audioRef.current.currentTime = 0
    }
  }

  function removeTrack(id) {
    const next = tracks.filter((track) => track.id !== id)
    stopCurrentPlayback(id)
    setTracks(next)
    if (selected?.id === id) setSelectedId(next[0]?.id || null)
    setNotice('已移除 1 首曲目。')
  }

  function clearTracks() {
    if (!tracks.length) return
    if (audioRef.current) {
      audioRef.current.pause()
      audioRef.current.currentTime = 0
    }
    setTracks([])
    setSelectedId(null)
    setNotice('已清空曲目。')
  }

  async function importMatchedLyrics(fileList) {
    const files = Array.from(fileList || []).filter(isLrc)
    if (!files.length) {
      setNotice('没有找到 LRC 歌词文件。')
      return
    }
    const updated = await Promise.all(tracks.map(async (track) => {
      const match = files.find((file) => stripExt(file.name) === stripExt(track.file.name))
      if (!match) return track
      const text = await match.text()
      return { ...track, lyricsFile: match, lyricsMode: 'lrc', lyrics: parseLyrics(text) }
    }))
    setTracks(updated)
    setNotice(`已匹配 ${files.length} 个歌词文件。`)
  }

  async function readEmbeddedLyrics() {
    if (!selected) return
    try {
      const result = await extractEmbeddedLyrics(selected.file)
      updateTrack(selected.id, {
        extractedLyrics: result.lyrics || '',
        lyrics: result.found ? parseLyrics(result.lyrics) : selected.lyrics,
      })
      setNotice(result.found ? '已读取内嵌歌词。' : '该音频未发现内嵌歌词。')
    } catch (requestError) {
      setError(requestError.message)
    }
  }

  function changeLyricsFile(file) {
    if (!file || !selected) return
    file.text().then((text) => {
      updateTrack(selected.id, { lyricsFile: file, lyricsMode: 'lrc', lyrics: parseLyrics(text) })
      setNotice('已载入 LRC 歌词。')
    })
  }

  async function handleExport() {
    setError('')
    setNotice('')
    if (!cover) {
      setError('请先选择游戏封面。')
      return
    }
    if (!tracks.length) {
      setError('请先添加至少一首 OST。')
      return
    }

    setBusy(true)
    try {
      const manifest = {
        gameTitle,
        config,
        tracks: tracks.map((track, index) => ({
          title: track.title,
          audioKey: `audio_${index}`,
          lyricsMode: track.lyricsMode,
          lyricsKey: track.lyricsFile ? `lyrics_${index}` : null,
          manualLyrics: track.manualLyrics,
          offset: Number(track.offset) || 0,
        })),
      }
      const formData = new FormData()
      formData.append('manifest', JSON.stringify(manifest))
      formData.append('cover', cover, cover.name)
      if (background) formData.append('background', background, background.name)
      tracks.forEach((track, index) => {
        formData.append(`audio_${index}`, track.file, track.file.name)
        if (track.lyricsFile) formData.append(`lyrics_${index}`, track.lyricsFile, track.lyricsFile.name)
      })

      const result = await createJob(formData)
      setJob({ id: result.jobId, status: 'queued', progress: 0, message: '任务已提交', outputs: [] })
      setNotice('任务已提交，正在后台渲染。')
    } catch (requestError) {
      setError(requestError.message)
    } finally {
      setBusy(false)
    }
  }

  const resolutionKey = useMemo(() => {
    const key = Object.keys(RESOLUTIONS).find((item) => {
      const value = RESOLUTIONS[item]
      return value && value[0] === Number(config.width) && value[1] === Number(config.height)
    })
    return key || 'custom'
  }, [config.width, config.height])

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="brand">
          <div className="brand-mark">OV</div>
          <div>
            <h1>OST 视频工坊</h1>
            <p>黑胶旋转 · 音频频谱 · 同步歌词 · 批量导出</p>
          </div>
        </div>
        <div className="top-actions">
          <div className={`status-pill ${job?.status || 'idle'}`}>
            <span className="dot" />
            {job ? job.message : '准备就绪'}
          </div>
          <button className="button primary" onClick={handleExport} disabled={busy}>
            {busy ? '提交中…' : '批量导出 MP4'}
          </button>
        </div>
      </header>

      <div className="workspace">
        <aside className="panel tracks-panel">
          <div className="panel-header">
            <div>
              <h2>曲目列表</h2>
              <p>{tracks.length} 首 · 同一个游戏共用封面与背景</p>
            </div>
            <div className="header-actions">
              <button className="button ghost small" onClick={clearTracks} disabled={!tracks.length}>清空</button>
              <button className="button ghost small" onClick={() => audioInputRef.current?.click()}>+ 添加</button>
            </div>
          </div>
          <input
            ref={audioInputRef}
            type="file"
            accept="audio/*,.flac,.m4a,.ogg,.opus"
            multiple
            hidden
            onChange={(event) => addAudioFiles(event.target.files)}
          />
          <input
            ref={lyricsInputRef}
            type="file"
            accept=".lrc,text/plain"
            multiple
            hidden
            onChange={(event) => importMatchedLyrics(event.target.files)}
          />
          <div
            className="dropzone"
            onDragOver={(event) => event.preventDefault()}
            onDrop={(event) => {
              event.preventDefault()
              addAudioFiles(event.dataTransfer.files)
            }}
          >
            <div className="drop-icon">＋</div>
            <strong>拖入 OST 音频</strong>
            <span>支持 MP3 / FLAC / WAV / M4A / OGG</span>
            <button className="link-button" onClick={() => audioInputRef.current?.click()}>选择文件</button>
          </div>

          <div className="track-list">
            {tracks.map((track, index) => (
              <div
                role="button"
                tabIndex={0}
                key={track.id}
                className={`track-item ${selected?.id === track.id ? 'active' : ''}`}
                onClick={() => setSelectedId(track.id)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' || event.key === ' ') {
                    event.preventDefault()
                    setSelectedId(track.id)
                  }
                }}
              >
                <span className="track-index">{String(index + 1).padStart(2, '0')}</span>
                <span className="track-info">
                  <strong>{track.title}</strong>
                  <small>{formatBytes(track.file.size)} · {track.lyricsMode === 'none' ? '无歌词' : `${track.lyricsMode} 歌词`}</small>
                </span>
                <button
                  type="button"
                  className="track-remove"
                  title="移除此曲目"
                  aria-label={`移除 ${track.title}`}
                  onClick={(event) => {
                    event.stopPropagation()
                    removeTrack(track.id)
                  }}
                >
                  ×
                </button>
                <span className="track-arrow">›</span>
              </div>
            ))}
            {!tracks.length && <div className="empty-list">还没有曲目。先拖入这个游戏的 OST 吧。</div>}
          </div>
          <button className="button quiet full" onClick={() => lyricsInputRef.current?.click()}>按文件名批量匹配 LRC</button>
        </aside>

        <main className="stage">
          <div className="stage-head">
            <div>
              <h2>实时预览</h2>
              <p>{selected ? `当前：${selected.title}` : '添加曲目后可预览该曲目的画面'}</p>
            </div>
            <div className="preview-badge">{config.width} × {config.height} · {config.fps} FPS</div>
          </div>
          <div className="canvas-frame">
            <canvas ref={canvasRef} width={config.width} height={config.height} />
          </div>
          <audio ref={audioRef} src={audioUrl} controls onPlay={ensureAnalyser} className="audio-player" />
          <p className="stage-hint">预览播放时显示真实频谱；导出时会对每首曲目逐帧计算频谱并保证音视频同步。</p>
          {(notice || error) && (
            <div className={`message ${error ? 'error' : ''}`}>{error || notice}</div>
          )}
        </main>

        <aside className="panel settings-panel">
          <div className="panel-header compact">
            <div>
              <h2>项目设置</h2>
              <p>封面和背景只设置一次</p>
            </div>
          </div>

          <Section title="游戏与素材">
            <label className="field">
              <span className="field-label">游戏名称</span>
              <input value={gameTitle} onChange={(event) => setGameTitle(event.target.value)} placeholder="例如：某某游戏 Original Soundtrack" />
            </label>
            <div className="file-row">
              <div>
                <span className="field-label">游戏封面</span>
                <small>{cover?.name || '未选择'}</small>
              </div>
              <button className="button ghost small" onClick={() => coverInputRef.current?.click()}>选择</button>
              <input ref={coverInputRef} type="file" accept="image/*" hidden onChange={(event) => setCover(event.target.files?.[0] || null)} />
            </div>
            <div className="file-row">
              <div>
                <span className="field-label">自定义背景</span>
                <small>{background?.name || '未选择，使用封面'}</small>
              </div>
              <button className="button ghost small" onClick={() => backgroundInputRef.current?.click()}>选择</button>
              <input ref={backgroundInputRef} type="file" accept="image/*" hidden onChange={(event) => setBackground(event.target.files?.[0] || null)} />
            </div>
          </Section>

          <Section title="输出设置">
            <label className="field">
              <span className="field-label">分辨率预设</span>
              <select
                value={resolutionKey}
                onChange={(event) => {
                  const key = event.target.value
                  if (RESOLUTIONS[key]) {
                    const [width, height] = RESOLUTIONS[key]
                    setConfig((current) => ({ ...current, width, height }))
                  }
                }}
              >
                {Object.keys(RESOLUTIONS).map((key) => <option key={key} value={key}>{key === 'custom' ? '自定义' : key}</option>)}
              </select>
            </label>
            <div className="field-pair">
              <label className="field">
                <span className="field-label">宽度</span>
                <input type="number" min="320" value={config.width} onChange={(event) => updateConfig('width', Number(event.target.value))} />
              </label>
              <label className="field">
                <span className="field-label">高度</span>
                <input type="number" min="240" value={config.height} onChange={(event) => updateConfig('height', Number(event.target.value))} />
              </label>
            </div>
            <div className="field-pair">
              <label className="field">
                <span className="field-label">FPS</span>
                <select value={config.fps} onChange={(event) => updateConfig('fps', Number(event.target.value))}>
                  <option value={24}>24</option>
                  <option value={30}>30</option>
                  <option value={60}>60</option>
                </select>
              </label>
              <label className="field color-field">
                <span className="field-label">进度条颜色</span>
                <input type="color" value={config.accent} onChange={(event) => updateConfig('accent', event.target.value)} />
              </label>
            </div>
            <label className="field color-field">
              <span className="field-label">频谱波形颜色</span>
              <input type="color" value={config.waveColor} onChange={(event) => updateConfig('waveColor', event.target.value)} />
            </label>
          </Section>

          <Section title="画面布局">
            <Slider label="唱片大小" value={config.vinylScale} min={0.7} max={1.3} step={0.01} onChange={(value) => updateConfig('vinylScale', value)} />
            <Slider label="旋转周期" value={config.rotationPeriod} min={3} max={30} step={1} suffix=" 秒" onChange={(value) => updateConfig('rotationPeriod', value)} />
            <Slider label="频谱柱数" value={config.waveBars} min={48} max={120} step={4} onChange={(value) => updateConfig('waveBars', value)} />
            <Slider label="歌词字号" value={config.lyricSize} min={28} max={88} step={2} onChange={(value) => updateConfig('lyricSize', value)} />
            <Slider label="背景虚化" value={config.backgroundBlur} min={0} max={24} step={1} onChange={(value) => updateConfig('backgroundBlur', value)} />
            <Slider label="背景暗化" value={config.darkness} min={0} max={0.85} step={0.01} onChange={(value) => updateConfig('darkness', value)} />
          </Section>

          <Section title="当前曲目歌词">
            {selected ? (
              <>
                <label className="field">
                  <span className="field-label">曲目标题</span>
                  <input value={selected.title} onChange={(event) => updateTrack(selected.id, { title: event.target.value })} />
                </label>
                <label className="field">
                  <span className="field-label">歌词来源</span>
                  <select value={selected.lyricsMode} onChange={(event) => updateTrack(selected.id, { lyricsMode: event.target.value })}>
                    <option value="auto">自动：同名 LRC → 内嵌 → 手动</option>
                    <option value="lrc">LRC 文件</option>
                    <option value="embedded">音频内嵌歌词</option>
                    <option value="manual">手动文本</option>
                    <option value="none">不显示歌词</option>
                  </select>
                </label>
                <div className="button-row">
                  <button className="button ghost small" onClick={() => lyricsFileInputRef.current?.click()}>选择 LRC</button>
                  <button className="button ghost small" onClick={readEmbeddedLyrics}>读取内嵌歌词</button>
                  <input
                    ref={lyricsFileInputRef}
                    type="file"
                    accept=".lrc,text/plain"
                    hidden
                    onChange={(event) => changeLyricsFile(event.target.files?.[0])}
                  />
                </div>
                <label className="field">
                  <span className="field-label">歌词时间偏移（秒）</span>
                  <input type="number" step="0.1" value={selected.offset} onChange={(event) => updateTrack(selected.id, { offset: Number(event.target.value) || 0 })} />
                </label>
                <label className="field">
                  <span className="field-label">手动歌词 / 无时间戳时自动均分</span>
                  <textarea
                    rows="5"
                    value={selected.manualLyrics}
                    placeholder={'[00:12.00]第一行歌词\n[00:18.50]第二行歌词\n或直接每行写一句歌词'}
                    onChange={(event) => updateTrack(selected.id, { manualLyrics: event.target.value })}
                  />
                </label>
              </>
            ) : (
              <div className="empty-list">添加曲目后可以为每首歌设置歌词。</div>
            )}
          </Section>
        </aside>
      </div>

      {job && (
        <div className="job-dock">
          <div className="job-main">
            <strong>渲染任务 {job.id}</strong>
            <span>{job.message}</span>
            <div className="progress-track"><div style={{ width: `${Math.round((job.progress || 0) * 100)}%` }} /></div>
          </div>
          {['queued', 'running'].includes(job.status) && (
            <button className="button danger small" onClick={handleCancel}>终止导出</button>
          )}
          {job.status === 'completed' && (
            <span className="job-exported">已保存到项目 exports 文件夹</span>
          )}
          {job.status === 'failed' && <span className="job-error">{job.error}</span>}
          {job.status === 'cancelled' && <span className="job-cancelled">已终止</span>}
        </div>
      )}
    </div>
  )
}
