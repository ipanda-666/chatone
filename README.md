# ChatOne

<p align="center">
  <strong>把 OpenAI、Claude、Gemini、DeepSeek 等常用 AI 接进同一个聊天软件，支持电脑、手机和浏览器。</strong>
</p>

<p align="center">
  <a href="https://ipanda-666.github.io/chatone/"><strong>打开网页版（免安装）</strong></a> ·
  <a href="https://github.com/ipanda-666/chatone/releases/latest"><strong>下载最新版本</strong></a> ·
  <a href="#常见问题"><strong>常见问题</strong></a>
</p>

不用折腾环境，也不用编译源码：网页版点开就能用，电脑和手机下载安装包直接装。聊天记录、助手预设和 API Key 都存在你自己的设备本地。

> 使用前需要准备自己的模型 API Key（ChatOne 本身不内置账号或免费额度）。

---

## 下载与安装

下面链接会自动指向 **GitHub 最新正式版**；想看全部历史版本和校验和，请打开 [Releases 页面](https://github.com/ipanda-666/chatone/releases/latest)。

| 平台 | 下载 / 打开 | 安装与使用 |
| --- | --- | --- |
| **网页版 / PWA** | [直接打开在线版](https://ipanda-666.github.io/chatone/) | 浏览器打开即用（电脑、手机都能适配），也可以点浏览器菜单「安装应用 / 添加到主屏幕」 |
| **Windows（推荐安装版）** | [ChatOne-Setup.exe](https://github.com/ipanda-666/chatone/releases/latest/download/ChatOne-Setup.exe) | 双击按向导安装，支持桌面快捷方式和应用内自动更新 |
| **Windows（免安装便携版）** | [ChatOne-Portable.exe](https://github.com/ipanda-666/chatone/releases/latest/download/ChatOne-Portable.exe) | 双击直接运行，适合放在 U 盘或不想安装系统的情况 |
| **Android 手机** | [ChatOne.apk](https://github.com/ipanda-666/chatone/releases/latest/download/ChatOne.apk) | 需 Android 8.0 及以上；点击安装（首次需允许「安装未知应用」），后续版本支持应用内覆盖更新 |
| **Linux（AppImage）** | [ChatOne-x86_64.AppImage](https://github.com/ipanda-666/chatone/releases/latest/download/ChatOne-x86_64.AppImage) | 执行 `chmod +x ChatOne-*.AppImage && ./ChatOne-*.AppImage` 直接运行 |
| **Linux（Debian / Ubuntu）** | [ChatOne-amd64.deb](https://github.com/ipanda-666/chatone/releases/latest/download/ChatOne-amd64.deb) | 双击用软件中心安装，或执行 `sudo apt install ./ChatOne-*.deb` |
| **macOS** | [前往 Releases 查看](https://github.com/ipanda-666/chatone/releases/latest) | 由于 GitHub 免费 macOS 构建机排队不稳定，部分版本可能暂缺 `.dmg`；如已有包，拖入「应用程序」即可 |
| **网页版离线包 / 校验** | [ChatOne-Web.zip](https://github.com/ipanda-666/chatone/releases/latest/download/ChatOne-Web.zip) · [SHA256SUMS.txt](https://github.com/ipanda-666/chatone/releases/latest/download/SHA256SUMS.txt) | 适合自建静态托管，或核验下载文件完整性 |

---

## 3 分钟上手

1. **打开软件**
   网页版直接访问上方网址；Windows、Android 或 Linux 下载后直接打开。
2. **填入 API Key（二选一）**
   输入一句话点发送时，如果还没填过 Key，会自动弹出配置框：
   - **主流服务商填令牌**：选 OpenAI、Anthropic Claude、Google Gemini、DeepSeek、硅基流动、OpenRouter 等，粘贴自己的 API Key，保存后会自动把刚才的消息发出去。
   - **新建第三方 API**：自行填写接口地址（Base URL）、API Key 和模型名，兼容各类 OpenAI / Anthropic / Gemini / Ollama 接口。
3. **默认模型与本地模型**
   内置默认选中 DeepSeek（`deepseek-flash`）；如果你用的是 Ollama 或 LM Studio 等本地服务，在「设置 → 模型服务商」里点「拉取模型列表」或手动添加模型名即可。
4. **怎么更新**
   - **网页版**：后台会自动检查新版，打开页面或点击提示条刷新即可更新。
   - **Windows / Linux / Android**：打开「设置 → 通用与快捷键（移动端为 `通用与关于`）→ 应用版本与自动更新」，默认启动及每 24 小时自动检查，也可随时点「检查更新」在线下载。
   - **国内下载慢怎么办**：在同一栏开启「优先使用镜像加速更新」，填入你自己可信的 HTTPS 反代前缀（仓库附带了只代理本项目的 Cloudflare Worker 模板 `scripts/cf-update-mirror-worker.js`）。失败或校验不通过时会自动回退 GitHub 原站。
5. **数据备份**
   所有对话、预设和设置都存在你自己的设备本地。需要换设备或防丢失时，打开「设置 → 备份与同步」导出 `.zip` 备份或配置 WebDAV 云同步。**注意：导出 `.zip` 默认不包含 API Key**，如需一并导出请先勾上「包含 API Key 及凭据」。

---

## 常见问题

- **Windows 双击提示「Windows 已保护你的电脑」？**
  目前安装包没有购买商业代码签名证书，属于正常拦截。点「更多信息」→「仍要运行」即可。
- **Android 安装提示需要权限，或无法覆盖旧版？**
  仅支持 Android 8.0 及以上系统。首次安装按提示开启「允许安装未知应用」；只要一直使用本仓库发布的正式签名包，后续都可以直接覆盖安装保留数据（Debug 测试包和正式包签名不同，不能互相覆盖）。
- **网页版发消息提示网络或跨域（CORS）错误？**
  受浏览器安全规则限制，网页版只能直连允许跨域访问的模型接口、WebDAV 和 MCP 服务。遇到跨域报错时，改用 Windows / Android 客户端即可直接连通（不受浏览器跨域限制），或者给接口套一层同域反向代理。
- **恢复 `.zip` 备份后发现 API Key 是空的？**
  这是出于安全考虑的默认行为（导出默认脱敏）。重新导出时勾选「包含 API Key 及凭据」，或者恢复后再填一次 Key 就行。
- **怎么在电脑和手机之间同步？**
  方式一：用「设置 → 备份与同步」配置同一个 WebDAV（比如坚果云）来备份/恢复；方式二：桌面端导出配对 JSON，在移动端一键导入。
- **下载下来的文件怎么确认没被改过？**
  对照同版本的 `SHA256SUMS.txt` 核验 SHA-256 即可；应用内自动更新会强制校验哈希，Android 端还会额外核对包名与固定签名证书。

---

## 主要功能

### 多模型对话
- 支持 OpenAI（Chat Completions & Responses）、Anthropic Messages、Google Gemini 与 Ollama 接口。
- 预置 OpenAI、Anthropic Claude、Google Gemini、DeepSeek、硅基流动（SiliconFlow）、OpenRouter、Ollama 与 LM Studio，也可自由新建第三方服务商。
- 支持流式输出、深度思考（Reasoning）折叠显示与独立开关、首字延迟与耗时统计、首轮自动生成对话标题、重新生成多版本切换、消息编辑重发、引用回复与单条记忆收藏。
- 粘贴超过 4000 字长文本会自动转为 `.txt` 附件，也可一键「改为文本粘贴」。
- 常用快捷键：`Ctrl/Cmd + K` 快速跳转、`Ctrl/Cmd + F` 对话内搜索、`Ctrl+Shift+Space`（macOS 为 `Cmd+Shift+Space`）全局唤起（桌面端）。

### 助手预设、预设卡与斜杠指令
- 支持基础 System Prompt、开场白、快捷操作胶囊、模块化提示词条目（顶部 / 底部 / 深度注入）、关键词触发，以及 `{{date}}`、`{{time}}`、`{{datetime}}`、`{{weekday}}`、`{{os}}`、`{{model}}`、`{{user}}`、`{{assistant}}` 等动态变量。
- 支持粘贴 JSON、拖拽 `.json`，以及内嵌 `ccv3` / `chara` / `chatone` 元数据的 `.png` 预设卡片文件。
- 输入 `/` 快速呼出常用提示词片段，支持自定义增删改。

### 分支子代理、共享记忆与记忆表
- 可以从任意对话或某一条消息分叉独立支线（隔离上下文 / 摘要继承 / 完整复制），跑完后把原始结论或 AI 总结回传给主对话。
- **全局共享记忆**：跨对话保存事实、偏好、项目、设定、规则，支持自动/手动注入和 AI 一键提炼。
- **结构化记忆表**：以表格形式记录和更新角色状态、剧情或项目进度，方便长对话保持一致。
- **提示词预览**：发送前可直接查看最终拼装好的完整上下文与提示词。

### 本地工作区、文件与工具
- **本地工作区（桌面端）**：挂载项目文件夹后，可浏览目录树、用 `@` 引用文件内容，并在弹出审批窗口确认后让 AI 读写文件、搜索或执行命令。
- **文档与图片解析**：支持 `PDF`、`DOCX`、`XLSX`/`XLS`/`CSV`、常见文本与代码文件（单文件上限 25MB）以及图片输入。
- **本地知识库**：导入文档、网页链接或纯文本笔记，结合关键词（BM25）与向量一起检索（未配置 Embedding 模型时自动只用关键词检索）并标注来源。
- **联网搜索**：支持 DuckDuckGo、Bing、Tavily 与自建 SearXNG，可选抓取命中网页正文辅助回答（网页端直连 DuckDuckGo/Bing 同受跨域限制）。
- **MCP 工具**：桌面端支持 `stdio`、`SSE` 与 `Streamable HTTP`；Android 端支持远程 `Streamable HTTP`（兼容 POST 返回 SSE 事件流）。

### 美化工坊与实时预览
- 内置多套浅色/深色主题皮肤、壁纸、全局/单对话自定义 CSS、AI 一句话生成样式与正则美化规则。
- 支持 Markdown、LaTeX 公式（KaTeX）、代码高亮、Mermaid 图表、右侧 Artifact 预览（HTML / SVG / Mermaid）以及沙盒内联交互卡片。

### 本地存储与隐私
- 桌面端尽量使用系统 `safeStorage` 加密凭据（无系统密钥环的 Linux 环境会降级为本地明文存储）；网页版与移动端保存在本地数据库（IndexedDB，降级时使用 localStorage），Android 端通过原生 OkHttp 发起请求，绕过浏览器跨域限制。
- 除你主动调用的模型、搜索、WebDAV 或检查更新请求外，不会把聊天记录上传到其他服务器。

---

## 开发者与本地构建

普通用户跳过本节即可。

### 技术栈
- 桌面端：Electron 35 + `electron-vite` + `electron-builder` + `electron-updater`
- 网页版：Vite 静态构建 + Web Manifest + Service Worker 离线壳
- 界面：React 19 + TypeScript + Tailwind CSS v4 + Zustand + Lucide Icons
- 移动端：Capacitor 9（Android SDK 37 / Java 21 / `minSdkVersion` 26）+ `ChatOneNative` OkHttp 4.12 插件
- 文档与渲染：`pdfjs-dist`、`mammoth`、`xlsx`、`cheerio`、`mermaid`、`katex`、`react-markdown`、`jszip`、`webdav`、`@modelcontextprotocol/sdk`

### 环境要求
- Node.js `>= 22`（桌面端与网页版）；构建 Android APK 需要 Node.js `>= 24`（`@capacitor/cli` v9 要求）
- `pnpm`（项目锁定 `pnpm@12.4.1`，可执行 `corepack enable` 启用）
- 构建 Android APK 另需 JDK 21 与 Android SDK（Platform API 37 / Build Tools 36）

### 常用命令

```bash
pnpm install
pnpm dev              # 启动桌面开发模式
pnpm run typecheck    # 类型检查

pnpm run package:win    # 打包 Windows（Setup.exe + Portable.exe）
pnpm run package:mac    # 打包 macOS（arm64 / x64 DMG 与 ZIP）
pnpm run package:linux  # 打包 Linux（AppImage 与 deb）

pnpm run build:web      # 构建网页版到 dist-web/
pnpm run package:web    # 构建并打出 dist/ChatOne-<version>-Web.zip（含部署说明）

pnpm run package:apk -- --debug   # 构建 Android 调试版 APK
```

正式签名 Android APK 需先设置环境变量：

```bash
export ANDROID_KEYSTORE_PATH=/path/to/release.jks
export ANDROID_KEYSTORE_PASSWORD=your_store_password
export ANDROID_KEY_ALIAS=your_alias
export ANDROID_KEY_PASSWORD=your_key_password

pnpm run package:apk
```

所有构建产物均输出到 `dist/` 目录（其中 `dist/builder-debug.yml` 仅作本地排障，切勿上传到 Release）。

### 自建更新镜像（可选）
`scripts/cf-update-mirror-worker.js` 是一个只读 Cloudflare Worker 模板，仅透传 `ipanda-666/chatone` 的 Releases 查询、安装包下载与 GitHub 资产 CDN，拒绝其他仓库与写操作。部署后把自定义域名（如 `https://你的域名/`）填进应用的「HTTPS 镜像前缀」即可。

### GitHub Actions 自动发布
- `.github/workflows/release.yml`：推送 `v*` 标签（或手动触发）后自动跑类型检查并构建 Windows、Linux、Android（缺签名 Secret 会拒绝发包）、Web 离线包，并同时生成带版本号文件和不带版本号的 `latest` 别名；macOS 任务单独跑，避免因免费构建机排队卡住其他平台发版。
- `.github/workflows/web-pages.yml`：部署网页版到 GitHub Pages（仓库变量 `ENABLE_GH_PAGES=true` 时随 `v*` 标签自动同步）。
- 启用 Android 自动签名需在仓库 Secrets 中配置：`ANDROID_KEYSTORE_BASE64`、`ANDROID_KEYSTORE_PASSWORD`、`ANDROID_KEY_ALIAS`、`ANDROID_KEY_PASSWORD`。

---

## 说明与开源协议

- 请求底层已预留 `customHeaders` 自定义请求头字段，目前设置界面尚未开放编辑入口。
- 本项目基于 [GNU General Public License v3.0 (GPL-3.0)](LICENSE) 开源。
