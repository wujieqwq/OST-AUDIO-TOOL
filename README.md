# OST 视频工坊

把游戏原声带（OST）批量制作成带**黑胶旋转、音频频谱、同步歌词**的 MP4 视频。

渲染与编码全部在浏览器本地完成：**预览与导出共用同一套 WebGL2 着色器管线**，导出时在 Web Worker 中用 WebCodecs 硬编码并直接封装 MP4。音频不会上传到任何外部服务，也**不再依赖 FFmpeg / Pillow / NumPy**。

轻量后端（可选）只负责两件事：读取音频内嵌歌词、把编码完成的 MP4 落盘到项目 `exports/` 目录；后端未启动时自动降级为浏览器下载。

## 功能特性

- **所见即所得**：实时预览与离线导出共用 `WebGLStudioRenderer`，黑胶 UV 旋转、频谱柱、水面镜面倒影、进度条均由 WebGL2 片元着色器绘制
- **WebCodecs 硬编码**：后台 Worker 内用 `VideoEncoder`（H.264）+ `AudioEncoder`（AAC / Opus）+ `mp4-muxer` 直出带 `fastStart` 的标准 MP4
- **批量导出**：一次导入多首曲目，逐首编码；文件名形如 `01_曲目标题.mp4`，同名自动加序号，不覆盖历史导出
- **随时终止**：导出中点击「终止导出」，通过 `AbortController` 中止当前任务并终止 Worker，不产生半成品文件
- **同步歌词**：支持同名 LRC、音频内嵌歌词、手动输入、不显示四种模式；无时间戳文本按曲长自动均分
- **丰富可调参数**：分辨率（1080p / 2K / 4K / 竖屏 / 方形 / 自定义）、帧率（24 / 30 / 60）、唱片大小与旋转周期、频谱柱数、歌词字号、背景虚化与暗化、进度条与频谱配色
- **纯本地处理**：音频解码、FFT、渲染、编码全在浏览器内完成，无需安装 FFmpeg

## 架构概览

```
音频 / 封面 / 背景
        ↓  Web Audio API 解码
单声道 PCM → 自研 Radix-2 FFT → 对数频带频谱特征
        ↓
WebGL2 同构渲染器（预览主线程 / 导出 Worker 共用）
        ↓  OffscreenCanvas 逐帧渲染
VideoEncoder(H.264) + AudioEncoder(AAC/Opus)
        ↓  mp4-muxer（fastStart: in-memory）
MP4 Blob ──后端在线──→ POST /api/exports ──→ exports/
        └─后端离线──→ 浏览器直接下载
```

预览使用 `AnalyserNode` 实时取频谱，导出则基于整段 PCM 预计算频谱特征；两者使用同一个渲染器与同一套布局参数，因此视觉逻辑一致。

## 技术栈

| 层 | 技术 |
|---|---|
| 前端框架 | React 19 + Vite 7 |
| 渲染引擎 | WebGL2 着色器 + OffscreenCanvas（预览 / 导出同构） |
| 音频处理 | Web Audio API 解码 + 浏览器端 Radix-2 FFT、对数频带归一化、Attack/Decay 平滑 |
| 视频编码 | WebCodecs `VideoEncoder` / `AudioEncoder` + `mp4-muxer` |
| 轻量后端 | FastAPI + Uvicorn + mutagen（内嵌歌词提取、导出落盘、静态托管） |

## 环境要求

- **现代桌面浏览器**：推荐 Chrome / Edge 94+ 或 Safari 16.4+，需支持 WebGL2、OffscreenCanvas 与 WebCodecs
- **Node.js 18+** 与 npm
- **Python 3.10+**（仅在使用轻量后端时需要）

不需要安装 FFmpeg，也不需要配置任何视频编码环境变量。

## 快速开始

### 1. 安装前端依赖

```bash
npm install
```

### 2. （可选）安装后端依赖

```bash
python -m venv .venv
# Windows
.venv\Scripts\activate
# macOS / Linux
source .venv/bin/activate

pip install -r server/requirements.txt
```

> 不装后端也能正常使用：可以完成全部渲染和导出，只是无法读取内嵌歌词，成品会通过浏览器下载。

### 3. 启动

一键启动前后端：

```bash
python start.py
```

或者分别启动：

```bash
# 终端 1：轻量后端
python -m uvicorn server.app:app --host 127.0.0.1 --port 8000

# 终端 2：前端
npm run dev
```

打开 **http://127.0.0.1:5173** 即可使用。

如需生产模式，由后端托管构建产物：

```bash
npm run build
python -m uvicorn server.app:app --host 127.0.0.1 --port 8000
```

然后访问 **http://127.0.0.1:8000**。

## 使用说明

1. **添加曲目**：拖入或选择多个音频文件，支持 `mp3 / wav / flac / m4a / aac / ogg / opus`
2. **设置项目素材**：填写游戏名称，选择游戏封面（必填）和自定义背景（可选，不填则用封面）
3. **调整输出**：选择分辨率预设、帧率、进度条颜色、频谱颜色
4. **调整布局**：唱片大小、旋转周期、频谱柱数、歌词字号、背景虚化与暗化
5. **配置歌词**：为每首曲目选择来源
   - **自动**：同名 LRC → 音频内嵌 → 手动文本，按顺序回退
   - **LRC 文件**：手动选择 `.lrc`，也可在左侧用「按文件名批量匹配 LRC」一次匹配多首
   - **音频内嵌歌词**：点击「读取内嵌歌词」（需要后端在线）
   - **手动文本**：直接粘贴，可带 LRC 时间戳，也可每行一句自动均分
   - **不显示歌词**
   - 可设置「歌词时间偏移（秒）」微调同步
6. **实时预览**：点击播放器播放，频谱会跟随音乐跳动；预览与导出使用同一套渲染器
7. **批量导出**：点击「批量导出 MP4」，底部任务栏实时显示进度；需要中断时点击「终止导出」
8. **获取成品**：
   - 后端在线：自动保存到项目根目录的 `exports/`，同名自动加序号
   - 后端离线：自动触发浏览器下载

## 项目结构

```
ost-video-studio/
├── server/                          # 可选轻量后端
│   ├── app.py                       # FastAPI 接口：健康检查 / 导出落盘 / 内嵌歌词 / 静态托管
│   ├── lyrics.py                    # mutagen 内嵌歌词读取
│   ├── requirements.txt             # Python 依赖
│   └── __init__.py
├── src/                             # 前端与同构渲染核心
│   ├── renderer/
│   │   └── webglRenderer.js         # WebGL2 着色器渲染器（预览 / 导出共用）
│   ├── audio/
│   │   └── spectrum.js              # Web Audio 解码、Radix-2 FFT、频谱特征
│   ├── exporter/
│   │   └── webcodecsExporter.js     # 导出编排、Worker 通信、取消控制
│   ├── workers/
│   │   └── exportWorker.js          # 离屏渲染 + WebCodecs 编码 + MP4 封装
│   ├── App.jsx                      # 界面与批量导出流程
│   ├── preview.js                   # 预览渲染器封装
│   ├── api.js                       # 后端接口封装
│   ├── lyrics.js                    # 歌词解析与时间轴
│   ├── main.jsx                     # React 入口
│   └── styles.css                   # 样式
├── data/samples/                    # 示例素材
├── exports/                         # 成品输出目录（后端在线时自动保存）
├── .gitignore
├── LICENSE
├── README.md
├── index.html
├── package.json
├── start.py                         # 一键启动脚本
└── vite.config.js                   # Vite 配置（含 /api 代理）
```

## 接口说明

后端仅提供以下轻量接口，渲染任务不再走服务端队列。

| 方法 | 路径 | 说明 |
|---|---|---|
| `GET` | `/api/health` | 健康检查 |
| `POST` | `/api/exports` | 接收前端编码完成的 MP4 并保存到 `exports/` |
| `GET` | `/api/exports/{filename}` | 下载已保存的导出成品 |
| `POST` | `/api/lyrics/extract` | 提取音频内嵌歌词 |

## 常见问题

**Q：可以只启动前端吗？**  
可以。渲染和导出不依赖后端；只是无法读取内嵌歌词，成品会改为浏览器下载。

**Q：提示「当前浏览器不支持 WebCodecs / OffscreenCanvas」？**  
请使用最新版 Chrome 或 Edge，并通过 `http://` 访问（不要直接双击打开本地 HTML 文件）。

**Q：还需要安装 FFmpeg 吗？**  
不需要。旧版的服务端 FFmpeg 渲染管线已被浏览器端 WebCodecs 方案完全替代。

**Q：成品在哪里？**  
后端在线时在 `exports/` 文件夹；后端离线时在浏览器默认下载目录。任务完成后界面也会提示实际保存方式。

**Q：内嵌歌词读不到？**  
需要启动后端才能提取音频标签中的歌词；也可以改用同名 LRC 文件或手动粘贴。

**Q：导出很慢或内存占用高？**  
4K / 60fps 对内存和显存要求较高。可在「输出设置」中降低分辨率或帧率，或减小频谱柱数。

## 许可证

MIT，详见 [LICENSE](./LICENSE)。
