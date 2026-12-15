export async function saveExportToServer(blob, filename) {
  const formData = new FormData()
  formData.append('file', blob, filename)
  formData.append('filename', filename)
  const response = await fetch('/api/exports', { method: 'POST', body: formData })
  if (!response.ok) {
    const detail = await response.text()
    throw new Error(detail || `保存失败：${response.status}`)
  }
  return response.json()
}

export async function extractEmbeddedLyrics(file) {
  const formData = new FormData()
  formData.append('file', file, file.name)
  const response = await fetch('/api/lyrics/extract', { method: 'POST', body: formData })
  if (!response.ok) throw new Error('读取内嵌歌词失败')
  return response.json()
}
