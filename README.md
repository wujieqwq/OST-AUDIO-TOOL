# OST 视频工坊

把游戏原声带（OST）批量制作成带**黑胶旋转、音频频谱、同步歌词**的 MP4 视频。所有处理在本机完成，无需上传音频到任何外部服务。

前端提供实时预览，后端负责逐帧渲染与编码，渲染完成的视频自动保存到项目根目录的 `exports/` 文件夹。

## 功能特性

- **批量导出**：一次导入多首曲目，逐首渲染为 MP4，完成后自动保存到 `exports/`
- **黑胶旋转唱片**：封面唱片持续旋转，带高光弧，视觉线索清晰
- **音频频谱波形**：逐帧 FFT 计算频谱柱，水下镜面倒影逐柱对齐、长度一致
- **同步歌词**：支持 LRC 文件、音频内嵌歌词、手动输入三种来源；无时间戳文本自动均分到全曲
- **实时预览**：浏览器内预览真实频谱与歌词效果，导出与预览一致
- **可终止导出**：渲染中可随时终止，自动清理半成品，不留无效文件
- **多线程渲染**：并行渲染 + 流水线编码，画面无损的前提下显著提速
- **丰富可调参数**：分辨率、帧率、配色、布局位置、频谱柱数等均可自定义

## 效果预览

> 黑胶旋转 · 音频频谱 · 同步歌词 · 批量导出

## 技术栈

| 层 | 技术 |
|---|---|
| 前端 | React 19 + Vite 7（原生 Canvas 预览） |
| 后端 | FastAPI + Uvicorn |
| 图像处理 | Pillow + NumPy |
| 音频/歌词 | mutagen（读取内嵌歌词）、FFmpeg（解码/编码） |
| 视频编码 | FFmpeg + libx264（H.264 / AAC） |

## 环境要求

- **Python 3.10+**
- **Node.js 18+** 与 npm
- **FFmpeg**（需安装并将 `ffmpeg` 加入 PATH，`ffprobe` 可选，用于读取音频时长）

验证 FFmpeg 是否就绪：

```bash
ffmpeg -version
```

## 快速开始

### 1. 安装后端依赖

```bash
python -m venv .venv
# Windows
.venv\Scripts\activate
# macOS / Linux
source .venv/bin/activate

pip install -r server/requirements.txt
```

### 2. 安装前端依赖

```bash
npm install
```

### 3. 启动

一键启动前后端：

```bash
python start.py
```

或者分别启动两个终端：

```bash
# 终端 1：后端
python -m uvicorn server.app:app --host 127.0.0.1 --port 8000

# 终端 2：前端
npm run dev
```

启动后打开浏览器访问 **http://127.0.0.1:5173**。

> `start.py` 会以 `--reload` 模式启动后端（改代码自动重载），适合开发调试。

## 使用说明

1. **添加曲目**：拖入或选择音频文件，支持 `mp3 / wav / flac / m4a / aac / ogg / opus`
2. **设置封面与背景**：封面必填，背景可选（整体只设置一次）
3. **调整输出**：选择分辨率预设（1080p / 2K / 4K / 竖屏 / 方形 / 自定义）、帧率、进度条与频谱配色
4. **调整布局**：旋转周期、唱片缩放与位置、频谱中心与高度、背景暗度、歌词字号与位置等
5. **配置歌词**：在右侧为每首曲目选择歌词来源
   - **自动**：同名 LRC → 音频内嵌 → 手动歌词，按顺序回退
   - **LRC 文件**：手动选择 `.lrc` 文件
   - **音频内嵌歌词**：读取文件标签中的歌词
   - **手动文本**：直接粘贴歌词，可带 LRC 时间戳，也可每行一句（自动均分）
   - **不显示歌词**
6. **批量导出**：点击「批量导出 MP4」，渲染中可实时查看进度或点击「终止导出」
7. **获取成品**：任务完成后，MP4 自动保存到项目根目录的 `exports/` 文件夹，同名文件自动加序号，不覆盖历史导出

## 项目结构

```
ost-video-studio/
├── server/                 # 后端
│   ├── app.py              # FastAPI 接口（上传/任务/导出/歌词提取）
│   ├── jobs.py             # 任务队列、取消、成品导出
│   ├── render.py           # 逐帧渲染（黑胶/频谱/倒影/歌词/进度条）
│   ├── audio.py            # 音频解码、频谱计算、时长探测
│   ├── lyrics.py           # 歌词解析、内嵌歌词读取
│   └── requirements.txt    # Python 依赖
├── src/                    # 前端
│   ├── App.jsx             # 界面与交互
│   ├── preview.js          # Canvas 实时预览
│   ├── api.js              # 后端接口封装
│   ├── lyrics.js           # 前端歌词解析
│   └── styles.css          # 样式
├── exports/                # 成品输出目录（任务完成后自动保存）
├── data/                   # 运行时数据（上传素材、任务中间产物，已 gitignore）
├── .gitignore              # Git 忽略规则
├── LICENSE                 # MIT 许可证
├── start.py                # 一键启动脚本
├── package.json            # 前端依赖与脚本
└── vite.config.js          # Vite 配置（含 /api 代理）
```

## 接口说明

| 方法 | 路径 | 说明 |
|---|---|---|
| `GET` | `/api/health` | 健康检查 |
| `POST` | `/api/jobs` | 提交导出任务（multipart/form-data） |
| `GET` | `/api/jobs/{id}` | 查询任务状态与进度 |
| `POST` | `/api/jobs/{id}/cancel` | 终止任务 |
| `GET` | `/api/exports/{filename}` | 下载导出成品 |
| `POST` | `/api/lyrics/extract` | 提取音频内嵌歌词 |

## 常见问题

**Q：提示 "Failed to fetch"？**
后端服务未启动或已退出。确认 `http://127.0.0.1:8000/api/health` 返回 `{"status":"ok"}`，必要时重启服务。

**Q：导出时提示未找到 ffmpeg？**
需先安装 FFmpeg 并确保 `ffmpeg` 命令在 PATH 中。Windows 可从 [ffmpeg.org](https://ffmpeg.org/download.html) 下载后加入 PATH，或用 `winget install FFmpeg`。

**Q：渲染速度慢？**
渲染耗时与分辨率、帧率、音频时长正相关。默认已启用多线程并行渲染；如需更快，可在「输出设置」中降低分辨率或帧率。

**Q：成品在哪里？**
项目根目录的 `exports/` 文件夹。前端任务卡片完成后也会提示保存位置。

## 许可证

MIT，详见 [LICENSE](./LICENSE)。
