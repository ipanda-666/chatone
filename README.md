# ChatOne

<p align="center">
  <strong>Cross-Platform AI Workspace & Multi-Model Client</strong><br />
  Electron (Windows / macOS / Linux) + Capacitor Android + Web / PWA
</p>

ChatOne 是一个面向桌面端、移动端与浏览器的跨平台 AI 对话与效率工作台，支持多模型协议接入、本地知识库（RAG）、MCP 工具生态、助手预设工作流、分支子代理、跨对话共享记忆、界面美化工坊、WebDAV 云备份以及基于 GitHub Releases 的跨平台自动更新。

---

## 核心特性

### 1. 多协议模型服务商与灵活对话
- **全面协议支持**：原生支持 `OpenAI Chat Completions`、`OpenAI Responses`、`Anthropic Messages`、`Google Gemini` 与 `Ollama`。
- **内置常用预设源**：预置 OpenAI、Anthropic Claude、Google Gemini、DeepSeek、硅基流动（SiliconFlow）、OpenRouter、Ollama 与 LM Studio，并支持自定义服务商与自定义请求头。
- **精细化交互体验**：
  - 支持流式输出、深度思考（Reasoning）折叠展示与独立开关。
  - 显示每条回复的 **TTFT（首字延迟）** 与总耗时。
  - 支持首轮对话结束后由当前模型自动提炼并更新对话标题（可在通用设置中开关）。
  - 支持多版本重新生成（Variant 切换）、消息编辑重发、引用回复与单条记忆收藏。
  - 粘贴 ≥ 4000 字长文本时自动转为 `.txt` 附件，并提供一键「改为文本粘贴」回退。
  - 支持全局唤起快捷键（默认 `CommandOrControl+Shift+Space`）、`Ctrl/Cmd + K` 快速跳转弹窗与系统托盘常驻。

### 2. 助手预设中心、PNG 预设卡与斜杠指令
- **模块化预设架构**：支持基础 System Prompt、开场白（`firstMessage`）、快捷操作胶囊、模块化提示词条目（顶部 / 底部 / 深度注入）、关键词动态触发与动态变量（`{{date}}`、`{{time}}`、`{{datetime}}`、`{{weekday}}`、`{{os}}`、`{{model}}` 等）。
- **多种导入方式**：支持粘贴 JSON、拖拽导入 `.json` 以及嵌入 `ccv3` / `chara`（`tEXt` / `iTXt` / `zTXt`）数据的 `.png` 预设卡片文件。
- **斜杠指令（`/`）**：输入 `/` 快速呼出常用提示词模板并支持自定义管理。

### 3. 子代理支线、共享记忆与本地工作区
- **分支与子代理（Sub-agent）**：支持从任意对话或指定消息节点分叉独立支线（`isolated` 隔离、`summary` 摘要继承、`fork` 完整上下文复制），并支持任务完成后将原始结论或 AI 总结回传至主对话。
- **全局共享记忆**：跨对话持久化的结构化记忆（事实、偏好、项目、角色、规则），支持自动/手动注入与 AI 一键提炼。
- **本地工作区与文件解析**：桌面端可挂载项目文件夹，支持 `@` 快速引用工作区文件、预览/编辑文件树，以及在人工审批弹窗确认后执行工作区工具；支持解析 `PDF`、`DOCX`、`XLSX`/`CSV`、文本与常见代码文件以及图片多模态输入。

### 4. 本地知识库（RAG）、联网搜索与 MCP 工具
- **本地知识库**：支持文档、网页 URL 与纯文本笔记导入，采用 BM25 关键词 + 向量检索混合召回并标注引用来源。
- **联网搜索**：支持 DuckDuckGo、Bing、Tavily 与自建 SearXNG，可选抓取命中网页正文提升回答准确度。
- **MCP（Model Context Protocol）**：桌面端支持 `stdio`、`SSE` 与 `Streamable HTTP`；Android 端支持基于原生 HTTP 通道的 `SSE` 与 `Streamable HTTP`。

### 5. 美化工坊、Artifact 预览与实时渲染
- **界面美化工坊**：内置多套主题皮肤（支持浅色/深色自适应）、壁纸工坊、全局/单对话自定义 CSS、AI 一句话生成样式以及正则美化规则。
- **安全渲染管线**：支持 Markdown、LaTeX 数学公式（KaTeX）、代码高亮、Mermaid 图表、右侧 Artifact 实时预览抽屉（HTML / SVG / Mermaid）以及沙盒内联交互卡片。

### 6. 数据安全、多端同步与自动更新
- **本地加密与数据主权**：所有对话、配置与密钥均保存在本地（桌面端结合系统 `safeStorage` 加密凭据，移动端使用原生 OkHttp 绕过 WebView CORS 并存储于本地持久化层）。
- **多端备份迁移**：支持导出/导入全量 `.zip` 备份（默认脱敏 API Key，可按需开启含密导出）、WebDAV 云同步（兼容坚果云等标准 WebDAV 服务），以及桌面端导出配对 JSON 供移动端一键同步。
- **应用内自动更新**：接入 GitHub Releases；桌面端通过 `electron-updater`（及直链兜底）实现检查、下载与更新安装，Android 端支持版本检测、原生 OkHttp 下载校验与拉起系统安装器。

---

## 技术栈

- **桌面端框架**：Electron 35 + `electron-vite` + `electron-builder` + `electron-updater`
- **网页版（Web / PWA）**：独立 Vite 静态构建 + `manifest.webmanifest` + Service Worker 离线壳缓存
- **前端界面**：React 19 + TypeScript + Tailwind CSS v4 + Zustand + Lucide Icons
- **移动端运行时**：Capacitor 9（Android SDK 37, Java 21）+ 自研 `ChatOneNative` OkHttp 4.12 原生插件
- **文档与渲染**：`pdfjs-dist`、`mammoth`、`xlsx`、`cheerio`、`mermaid`、`katex`、`react-markdown`、`jszip`、`webdav`、`@modelcontextprotocol/sdk`

---

## 本地开发与构建

### 环境要求
- Node.js `>= 22`（桌面端与 Web/PWA）；若构建 Android APK（`@capacitor/cli` v9）需要 Node.js `>= 24`
- `pnpm`（项目通过 `packageManager` 锁定 `pnpm@12.4.1`，可执行 `corepack enable` 启用）
- 若构建 Android APK：JDK 21 与 Android SDK（含 Platform API 37 / Build Tools 36）

### 安装依赖与启动桌面开发

```bash
pnpm install
pnpm dev
```

### 类型检查

```bash
pnpm run typecheck
```

### 构建桌面安装包

```bash
# Windows (NSIS 安装包 + Portable 便携版)
pnpm run package:win

# macOS (arm64 / x64 DMG 与 ZIP)
pnpm run package:mac

# Linux (AppImage 与 deb)
pnpm run package:linux
```

### 构建网页版（Web / PWA）

构建纯静态站点到 `dist-web/`：

```bash
pnpm run build:web
```

同时生成含部署说明 `DEPLOY.md` 的发布压缩包 `dist/ChatOne-<version>-Web.zip`：

```bash
pnpm run package:web
```

静态部署与浏览器端说明：
- **部署方式**：将 `dist-web/` 或压缩包解压后直接托管到 Cloudflare Pages、Netlify、Vercel、GitHub Pages 或 Nginx（构建产物使用相对路径 `./`，兼容根路径与任意子路径）。
- **PWA / Service Worker**：仅在 HTTPS 或 `localhost` 环境下生效；`sw.js` 仅缓存同源静态资源与离线入口壳，**不会**缓存任何外部 LLM API、WebDAV、MCP 或 GitHub 请求。
- **CORS 限制**：网页版受浏览器同源策略约束，直连的模型服务商 API / WebDAV / MCP HTTP 接口必须返回允许当前站点 Origin 的 CORS 响应头；若目标服务不支持 CORS，请通过同域反向代理转发，或使用桌面端 / Android 客户端。
- **数据存储**：对话、预设与密钥仅存储在当前浏览器的本地存储中，请定期导出 `.zip` 备份或配置 WebDAV 同步。

### 构建 Android APK

调试版（无需签名配置）：

```bash
pnpm run package:apk -- --debug
```

正式签名版（Release）：

通过环境变量提供签名信息后执行：

```bash
export ANDROID_KEYSTORE_PATH=/path/to/release.jks
export ANDROID_KEYSTORE_PASSWORD=your_store_password
export ANDROID_KEY_ALIAS=your_alias
export ANDROID_KEY_PASSWORD=your_key_password

pnpm run package:apk
```

打包完成后，Windows 安装包与 Android APK 将输出到 `dist/` 目录。

---

## 自动构建与发布（GitHub Actions）

仓库内置两个工作流：
- `.github/workflows/release.yml`：在推送形如 `v1.0.0` 的版本标签（或手动触发 `workflow_dispatch`）时自动执行类型检查并构建：
  - Windows (`Setup.exe` + `Portable.exe` + `latest.yml`)
  - Linux (`AppImage` + `.deb` + `latest-linux.yml`)
  - Android（Signed Release `.apk`；发布模式若缺少签名 Secret 会直接失败，避免误发 Debug 包）
  - Web / PWA（`ChatOne-<version>-Web.zip`）
  - macOS (`arm64` / `x64` `.dmg` 与 `.zip` + `latest-mac.yml`，独立解耦构建，完成后自动补传同一 Release 并刷新 `SHA256SUMS.txt`)
- `.github/workflows/web-pages.yml`：支持手动触发 `workflow_dispatch` 部署网页版到 GitHub Pages；若仓库变量 `ENABLE_GH_PAGES` 设为 `true`，推送 `v*` 标签时也会自动同步发布。

如需启用 Android Release 自动签名，请在 GitHub 仓库 `Settings -> Secrets and variables -> Actions` 中配置以下 Secrets：
- `ANDROID_KEYSTORE_BASE64`（`.jks` 文件的 Base64 编码）
- `ANDROID_KEYSTORE_PASSWORD`
- `ANDROID_KEY_ALIAS`
- `ANDROID_KEY_PASSWORD`

---

## 开源协议

本项目基于 [GNU General Public License v3.0 (GPL-3.0)](LICENSE) 开源。
