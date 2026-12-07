# Resource Grabber

本地网页全资源嗅探与下载工具（Node.js + TypeScript + Fastify + Playwright + React）。

## 核心功能

- **双模式抓取**
  - **指定 URL（大网站 / 单页精准模式）**：复用本机 Chrome/Edge 无头渲染与实时网络嗅探，支持自动滚动懒加载、唤醒播放器、拦截 XHR/JSON 与流媒体清单，不乱跑子页。
  - **全站抓取（小网站 / 整站扫描模式）**：同域 BFS 多层并发扫描（默认 50 页，可调 10–300 页），遇到动态/视频页自动调起浏览器补抓，支持随时停止并查看已扫到的去重资源。
- **全类型资源识别与下载**
  - 图片（含 `srcset` 与懒加载属性）、视频、音频、文档、压缩包、字体。
  - 种子（`.torrent`）、磁力链接（`magnet:`）、`ed2k:`、常见网盘链接及提取码自动识别。
  - 代理下载（自动透传 `Referer` 防盗链）与批量勾选 ZIP 打包下载。
  - 支持导出 TXT / Aria2 下载清单及一键复制全部磁力链接。
- **流媒体无损合流与在线预览**
  - **HLS (`.m3u8`)**：支持卡片抽帧缩略图、内置 `hls.js` 弹窗在线播放、本机 `ffmpeg` 无损合并为 MP4。
  - **DASH 音画分离（如 B 站 `.m4s`）**：自动配对视频轨与最高码率音频轨，本机 `ffmpeg -c copy` 无损音画合流为带声音的 MP4。
- **Windows 友好特性**
  - 自动读取 Windows 系统代理设置，直连/代理智能回退。
  - 自动发现本机 Chrome/Edge 与 `ffmpeg`，无需额外下载 Playwright 浏览器体积。

## 运行环境

- Node.js 20+（推荐 24+）
- 本机已安装 Google Chrome 或 Microsoft Edge（用于深度嗅探）
- 可选：本机已安装 `ffmpeg`（用于 HLS/DASH 无损合并 MP4 与视频抽帧缩略图）

## 快速启动

```bash
npm install
npm run build
npm start
```

Windows 下可直接双击项目根目录的 `start.bat`（后台静默启动并自动打开 `http://127.0.0.1:18642`），停止服务双击 `stop.bat`。

开发模式：

```bash
npm run dev
```

## 技术栈

- **后端**：Node.js、TypeScript、Fastify、undici、cheerio、playwright-core、archiver
- **前端**：React 19、Vite、Tailwind CSS、lucide-react、hls.js
