/**
 * ChatOne 专属只读更新镜像代理脚本（Cloudflare Worker 模板）
 *
 * 作用：
 * - 仅代理 ipanda-666/chatone 的 GitHub Releases 查询与安装包下载
 * - 自动在服务端跟随跳转到 objects.githubusercontent.com / release-assets.githubusercontent.com，
 *   避免客户端在部分网络环境下无法直连 GitHub CDN
 * - 拒绝其他任何仓库、域名与非 GET/HEAD 请求，防止被滥用为开放代理
 *
 * 部署步骤：
 * 1. 登录 Cloudflare Dashboard -> Workers & Pages -> Create Worker
 * 2. 将本文件完整内容粘贴到 Worker 编辑器（ES Module 格式）并 Deploy
 * 3. 可选：绑定自定义域名（国内访问通常比默认 *.workers.dev 更稳定）
 * 4. 在 ChatOne「设置 -> 通用与快捷键（移动端为 通用与关于）-> 应用版本与自动更新 -> HTTPS 镜像前缀」填入：https://你的域名/
 */

const GITHUB_OWNER = 'ipanda-666'
const GITHUB_REPO = 'chatone'
const MAX_REDIRECTS = 5

const ALLOWED_ASSET_HOSTS = new Set([
  'objects.githubusercontent.com',
  'release-assets.githubusercontent.com'
])

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
  'Access-Control-Allow-Headers': 'Accept, Range, If-None-Match',
  'Access-Control-Expose-Headers': 'Content-Length, Content-Range, Content-Type, ETag'
}

function hasDisallowedPath(pathname) {
  if (/%2f|%5c/i.test(pathname)) return true
  if (pathname.split('/').includes('..')) return true
  try {
    const decoded = decodeURIComponent(pathname)
    if (/%2f|%5c/i.test(decoded)) return true
    if (decoded.split(/[\\/]/).includes('..')) return true
  } catch {
    return true
  }
  return false
}

function isAllowedTargetUrl(rawUrl, allowAssetHosts = false) {
  let parsed
  try {
    parsed = new URL(rawUrl)
  } catch {
    return false
  }
  if (parsed.protocol !== 'https:') return false
  if (parsed.username || parsed.password) return false
  if (parsed.port !== '') return false

  const host = parsed.hostname.toLowerCase()
  const path = parsed.pathname
  if (hasDisallowedPath(path)) return false

  if (host === 'api.github.com') {
    const allowedApiPrefix = `/repos/${GITHUB_OWNER}/${GITHUB_REPO}/releases`
    return path === `${allowedApiPrefix}/latest` || path === allowedApiPrefix
  }

  if (host === 'github.com') {
    return path.startsWith(`/${GITHUB_OWNER}/${GITHUB_REPO}/releases/download/`)
  }

  if (ALLOWED_ASSET_HOSTS.has(host)) {
    return allowAssetHosts === true
  }

  return false
}

const MUTABLE_ALIAS_FILES = new Set([
  'sha256sums.txt',
  'chatone-setup.exe',
  'chatone-portable.exe',
  'chatone.apk',
  'chatone-x86_64.appimage',
  'chatone-amd64.deb',
  'chatone-web.zip'
])

function resolveCacheControl(status, isApiRequest, initialTarget) {
  if (status !== 304 && (status < 200 || status >= 300)) return 'no-store'
  if (isApiRequest) return 'public, max-age=60'
  try {
    const fileName = (new URL(initialTarget).pathname.split('/').pop() || '').toLowerCase()
    if (MUTABLE_ALIAS_FILES.has(fileName) || /^latest.*\.yml$/.test(fileName)) {
      return 'public, max-age=30'
    }
  } catch {
    return 'no-store'
  }
  return 'public, max-age=3600'
}

function extractTargetUrl(requestUrl) {
  const url = new URL(requestUrl)
  if (!url.pathname || url.pathname === '/') return { isRoot: true, target: null }

  let target = url.pathname.slice(1) + url.search
  // 兼容部分边缘节点将路径中的 "https://" 折叠为 "https:/" 的情况
  target = target.replace(/^(https?):\/([^/])/i, '$1://$2')

  if (!/^https:\/\//i.test(target)) return { isRoot: false, target: null }
  return { isRoot: false, target }
}

function buildResponseHeaders(upstreamHeaders, status, isApiRequest, initialTarget) {
  const headers = new Headers()
  const hasContentEncoding = upstreamHeaders.has('content-encoding')
  for (const [key, value] of upstreamHeaders.entries()) {
    const lower = key.toLowerCase()
    if (lower === 'content-length' && hasContentEncoding) {
      continue
    }
    if (
      lower === 'content-type' ||
      lower === 'content-length' ||
      lower === 'content-range' ||
      lower === 'accept-ranges' ||
      lower === 'content-disposition' ||
      lower === 'etag' ||
      lower === 'last-modified'
    ) {
      headers.set(key, value)
    }
  }
  headers.set('Cache-Control', resolveCacheControl(status, isApiRequest, initialTarget))
  headers.set('X-Content-Type-Options', 'nosniff')
  for (const [key, value] of Object.entries(CORS_HEADERS)) {
    headers.set(key, value)
  }
  return headers
}

export default {
  async fetch(request) {
    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: CORS_HEADERS })
    }

    if (request.method !== 'GET' && request.method !== 'HEAD') {
      return new Response('Method Not Allowed', { status: 405, headers: CORS_HEADERS })
    }

    const { isRoot, target: initialTarget } = extractTargetUrl(request.url)
    if (isRoot) {
      return new Response(
        `ChatOne 只读更新镜像代理（仅限 ${GITHUB_OWNER}/${GITHUB_REPO}）\nUsage: /https://api.github.com/repos/${GITHUB_OWNER}/${GITHUB_REPO}/releases/latest`,
        { status: 200, headers: { 'Content-Type': 'text/plain; charset=utf-8', ...CORS_HEADERS } }
      )
    }

    if (!initialTarget || !isAllowedTargetUrl(initialTarget, false)) {
      return new Response('Forbidden: target URL is not in ChatOne release allowlist', {
        status: 403,
        headers: CORS_HEADERS
      })
    }

    const isApiRequest = new URL(initialTarget).hostname.toLowerCase() === 'api.github.com'
    const forwardHeaders = new Headers()
    forwardHeaders.set('User-Agent', 'ChatOne-Update-Mirror/1.0')
    const accept = request.headers.get('Accept')
    if (accept) forwardHeaders.set('Accept', accept)
    const ifNoneMatch = request.headers.get('If-None-Match')
    if (ifNoneMatch) forwardHeaders.set('If-None-Match', ifNoneMatch)
    const range = request.headers.get('Range')
    if (range && !isApiRequest) forwardHeaders.set('Range', range)

    let currentUrl = initialTarget
    let allowAssetHosts = false
    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
      let upstream
      try {
        upstream = await fetch(currentUrl, {
          method: request.method,
          headers: forwardHeaders,
          redirect: 'manual'
        })
      } catch {
        return new Response('Bad Gateway: upstream fetch failed', {
          status: 502,
          headers: CORS_HEADERS
        })
      }

      if (
        upstream.status === 301 ||
        upstream.status === 302 ||
        upstream.status === 303 ||
        upstream.status === 307 ||
        upstream.status === 308
      ) {
        const location = upstream.headers.get('Location')
        upstream.body?.cancel().catch(() => {})
        if (!location) {
          return new Response('Upstream redirect missing Location header', {
            status: 502,
            headers: CORS_HEADERS
          })
        }
        if (hop === MAX_REDIRECTS) {
          return new Response('Too many upstream redirects', {
            status: 502,
            headers: CORS_HEADERS
          })
        }
        let nextUrl
        try {
          nextUrl = new URL(location, currentUrl).toString()
        } catch {
          return new Response('Invalid upstream redirect URL', {
            status: 502,
            headers: CORS_HEADERS
          })
        }
        let currentParsed
        try {
          currentParsed = new URL(currentUrl)
        } catch {
          return new Response('Invalid upstream URL', {
            status: 502,
            headers: CORS_HEADERS
          })
        }
        if (
          currentParsed.hostname.toLowerCase() === 'github.com' &&
          currentParsed.pathname.startsWith(`/${GITHUB_OWNER}/${GITHUB_REPO}/releases/download/`)
        ) {
          allowAssetHosts = true
        }
        if (!isAllowedTargetUrl(nextUrl, allowAssetHosts)) {
          return new Response('Forbidden: redirect target is not in ChatOne release allowlist', {
            status: 403,
            headers: CORS_HEADERS
          })
        }
        currentUrl = nextUrl
        continue
      }

      const isNullBodyStatus =
        request.method === 'HEAD' ||
        upstream.status === 204 ||
        upstream.status === 205 ||
        upstream.status === 304
      if (isNullBodyStatus) {
        upstream.body?.cancel().catch(() => {})
      }

      return new Response(isNullBodyStatus ? null : upstream.body, {
        status: upstream.status,
        statusText: upstream.statusText,
        headers: buildResponseHeaders(upstream.headers, upstream.status, isApiRequest, initialTarget)
      })
    }

    return new Response('Too many upstream redirects', { status: 502, headers: CORS_HEADERS })
  }
}
