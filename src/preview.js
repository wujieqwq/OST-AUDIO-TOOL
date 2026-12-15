import { WebGLStudioRenderer } from './renderer/webglRenderer.js'

const rendererMap = new WeakMap()

export function getPreviewRenderer(canvas) {
  let renderer = rendererMap.get(canvas)
  if (!renderer) {
    renderer = new WebGLStudioRenderer(canvas)
    rendererMap.set(canvas, renderer)
  }
  return renderer
}

export function disposePreviewRenderer(canvas) {
  const renderer = rendererMap.get(canvas)
  if (renderer) {
    renderer.dispose()
    rendererMap.delete(canvas)
  }
}

export function drawPreviewFrame({ canvas, ...args }) {
  if (!canvas) return
  getPreviewRenderer(canvas).render(args)
}

export function idleBars(bars, time) {
  return Array.from({ length: bars }, (_, index) => {
    const wave = Math.sin(time * 1.8 + index * 0.36) * 0.5 + 0.5
    const falloff = 1 - index / (bars * 1.6)
    return Math.max(0.03, wave * falloff * 0.42)
  })
}
