export async function createJob(formData) {
  const response = await fetch('/api/jobs', { method: 'POST', body: formData })
  if (!response.ok) {
    const detail = await response.text()
    throw new Error(detail || `请求失败：${response.status}`)
  }
  return response.json()
}

export async function getJob(jobId) {
  const response = await fetch(`/api/jobs/${jobId}`)
  if (!response.ok) {
    if (response.status === 404) {
      const error = new Error('任务记录已丢失（服务重启过），请重新导出。')
      error.code = 404
      throw error
    }
    throw new Error('查询任务失败')
  }
  return response.json()
}

export async function cancelJob(jobId) {
  const response = await fetch(`/api/jobs/${jobId}/cancel`, { method: 'POST' })
  if (!response.ok) {
    const detail = await response.text()
    throw new Error(detail || '终止失败')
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
