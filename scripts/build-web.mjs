import { execSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import JSZip from 'jszip'

const rootDir = resolve('.')
const webOutDir = join(rootDir, 'dist-web')
const distDir = join(rootDir, 'dist')
const shouldZip = process.argv.includes('--zip')

const pkg = JSON.parse(readFileSync(join(rootDir, 'package.json'), 'utf8'))
const appVersion = String(process.env.CHATONE_VERSION_NAME || pkg.version || '1.0.0')
  .trim()
  .replace(/^v/i, '')

function collectFiles(dir) {
  const results = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) {
      results.push(...collectFiles(full))
    } else if (entry.isFile()) {
      results.push(full)
    }
  }
  return results.sort()
}

function buildDeployGuide(version) {
  return `# ChatOne Web / PWA 部署说明 (v${version})

本压缩包为 ChatOne 纯静态 Web / PWA 构建产物，可直接部署到任意支持 HTTPS 的静态托管平台或反向代理服务器。

## 目录内容
- \`index.html\`：应用入口
- \`assets/\`：JS / CSS / 字体资源（含内容哈希，可长期强缓存）
- \`manifest.webmanifest\`：PWA 应用清单
- \`sw.js\`：Service Worker 离线壳缓存（仅缓存同源静态资源，不缓存 API / LLM / WebDAV 请求）
- \`icons/\`：桌面与移动端 PWA 图标

## 托管平台快速部署
- **Cloudflare Pages / Netlify / Vercel**：上传本目录或 \`dist-web/\` 作为静态站点根目录即可。
- **GitHub Pages**：在仓库设置中开启 Pages（部署源选 GitHub Actions），并在 Actions 手动触发 \`.github/workflows/web-pages.yml\`，或设置仓库变量 \`ENABLE_GH_PAGES=true\` 后随 \`v*\` 标签自动发布。
- **子路径部署**：所有静态资源均为相对路径（\`./\`），可部署在根路径或任意子路径（如 \`/chatone/\`）。

## Nginx 参考配置（根路径部署示例；若放在子路径如 \`/chatone/\`，请给对应 location 加上前缀）
\`\`\`nginx
server {
    listen 443 ssl http2;
    server_name chatone.example.com;
    root /var/www/chatone-web;
    index index.html;

    location /assets/ {
        expires 1y;
        add_header Cache-Control "public, immutable";
    }

    location = /sw.js {
        add_header Cache-Control "no-cache";
    }

    location = /index.html {
        add_header Cache-Control "no-cache";
    }

    location / {
        try_files $uri $uri/ /index.html;
    }
}
\`\`\`

## 浏览器端 CORS 与数据说明
- **HTTPS 要求**：Service Worker 与 PWA 安装提示仅在 HTTPS 或 \`localhost\` 下生效。
- **CORS 限制**：网页版受浏览器同源策略限制，直连的模型 API / WebDAV / MCP HTTP 服务必须允许你的站点 Origin（CORS），否则请使用同域反向代理，或改用 ChatOne 桌面端 / Android 客户端（无 CORS 限制）。
- **数据存储**：对话、预设与设置均保存在当前浏览器的本地数据库（IndexedDB，降级时使用 localStorage）中；建议定期在「设置 → 备份与同步」导出 \`.zip\` 备份（注意默认不含 API Key，如需一并备份请勾选含密导出）或开启 WebDAV 同步。
`
}

console.log(`[1/3] Building ChatOne Web / PWA bundle (v${appVersion})...`)
execSync('pnpm exec vite build --config vite.config.web.ts', {
  cwd: rootDir,
  stdio: 'inherit',
  env: {
    ...process.env,
    ELECTRON_SKIP_BINARY_DOWNLOAD: '1'
  }
})

for (const required of ['index.html', 'manifest.webmanifest', 'sw.js']) {
  const full = join(webOutDir, required)
  if (!existsSync(full)) {
    throw new Error(`Expected Web build output missing: ${full}`)
  }
}

console.log('[2/3] Injecting build version hash into sw.js...')
const files = collectFiles(webOutDir)
const hash = createHash('sha256')
hash.update(appVersion)
for (const file of files) {
  const rel = relative(webOutDir, file).replace(/\\/g, '/')
  if (rel === 'sw.js') continue
  hash.update(`|${rel}:${statSync(file).size}`)
  if (rel === 'index.html' || rel === 'manifest.webmanifest') {
    hash.update(readFileSync(file))
  }
}
const swVersion = `${appVersion}-${hash.digest('hex').slice(0, 8)}`
const indexHtml = readFileSync(join(webOutDir, 'index.html'), 'utf8')
const entryAssets = Array.from(
  new Set(
    Array.from(indexHtml.matchAll(/(?:src|href)=["'](\.\/assets\/[^"']+)["']/g)).map((m) => m[1])
  )
)
// Also precache essential woff2 fonts / entry CSS if present in assets/
for (const file of files) {
  const rel = relative(webOutDir, file).replace(/\\/g, '/')
  if (/^assets\/index-[^/]+\.(?:js|css)$/i.test(rel)) {
    const assetUrl = `./${rel}`
    if (!entryAssets.includes(assetUrl)) entryAssets.push(assetUrl)
  }
}
const swPath = join(webOutDir, 'sw.js')
const swSource = readFileSync(swPath, 'utf8')
if (!swSource.includes('__CHATONE_BUILD_VERSION__')) {
  throw new Error('Placeholder __CHATONE_BUILD_VERSION__ not found in dist-web/sw.js')
}
let nextSwSource = swSource.replaceAll('__CHATONE_BUILD_VERSION__', swVersion)
if (nextSwSource.includes('__CHATONE_PRECACHE_ASSETS__')) {
  nextSwSource = nextSwSource.replace(
    '__CHATONE_PRECACHE_ASSETS__',
    JSON.stringify(entryAssets)
  )
}
writeFileSync(swPath, nextSwSource, 'utf8')
console.log(`  sw.js cache version: chatone-web-${swVersion} (precached ${entryAssets.length} entry assets)`)

if (shouldZip) {
  console.log('[3/3] Packaging Web distribution archive...')
  if (!existsSync(distDir)) {
    mkdirSync(distDir, { recursive: true })
  }
  const zip = new JSZip()
  const finalFiles = collectFiles(webOutDir)
  for (const file of finalFiles) {
    const rel = relative(webOutDir, file).replace(/\\/g, '/')
    zip.file(rel, readFileSync(file))
  }
  zip.file('DEPLOY.md', buildDeployGuide(appVersion))

  const zipName = `ChatOne-${appVersion}-Web.zip`
  const zipPath = join(distDir, zipName)
  const buffer = await zip.generateAsync({
    type: 'nodebuffer',
    compression: 'DEFLATE',
    compressionOptions: { level: 9 }
  })
  writeFileSync(zipPath, buffer)
  console.log(`  Archive ready: ${zipPath} (${(buffer.length / 1024 / 1024).toFixed(2)} MB)`)
} else {
  console.log(`[3/3] Web bundle ready: ${webOutDir}`)
}
