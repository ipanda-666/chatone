const CACHE_VERSION = '__CHATONE_BUILD_VERSION__'
const CACHE_PREFIX = 'chatone-web-'
const CACHE_NAME = `${CACHE_PREFIX}${CACHE_VERSION}`

const PRECACHE_URLS = [
  './',
  './index.html',
  './sandbox.html',
  './manifest.webmanifest',
  './icons/favicon-32.png',
  './icons/apple-touch-icon.png',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/icon-maskable-512.png'
]
const PRECACHE_ENTRY_ASSETS = __CHATONE_PRECACHE_ASSETS__

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then(async (cache) => {
      const urls = Array.from(new Set([...PRECACHE_URLS, ...PRECACHE_ENTRY_ASSETS]))
      await cache.addAll(PRECACHE_URLS)
      await Promise.allSettled(urls.map((u) => cache.add(u)))
    })
  )
})

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((key) => key.startsWith(CACHE_PREFIX) && key !== CACHE_NAME)
            .map((key) => caches.delete(key))
        )
      )
      .then(() => self.clients.claim())
  )
})

self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') {
    self.skipWaiting()
  }
})

function isCacheableStaticAsset(url, scopePath) {
  const rel = url.pathname.startsWith(scopePath) ? url.pathname.slice(scopePath.length) : url.pathname
  if (rel === 'sw.js') return false
  if (rel.startsWith('api/')) return false
  return /\.(?:js|mjs|css|woff2|png|svg|ico|webp|jpg|jpeg|webmanifest)$/i.test(rel)
}

function isImmutableHashedAsset(url, scopePath) {
  const rel = url.pathname.startsWith(scopePath) ? url.pathname.slice(scopePath.length) : url.pathname
  return rel.startsWith('assets/') && /-[A-Za-z0-9_-]{6,}\.(?:js|mjs|css|woff2|png|svg|webp)$/i.test(rel)
}

async function storeIfOk(request, response) {
  if (response && response.ok && response.type === 'basic') {
    const cache = await caches.open(CACHE_NAME)
    await cache.put(request, response.clone())
  }
  return response
}

self.addEventListener('fetch', (event) => {
  const { request } = event
  if (request.method !== 'GET') return

  const accept = request.headers.get('accept') || ''
  if (accept.includes('text/event-stream')) return

  let url
  try {
    url = new URL(request.url)
  } catch {
    return
  }

  if (url.protocol !== 'http:' && url.protocol !== 'https:') return
  // Never intercept or cache external LLM / WebDAV / GitHub / API requests
  if (url.origin !== self.location.origin) return

  const scopeUrl = new URL(self.registration.scope)
  const scopePath = scopeUrl.pathname.endsWith('/') ? scopeUrl.pathname : `${scopeUrl.pathname}/`
  if (!url.pathname.startsWith(scopePath)) return

  const relPath = url.pathname.slice(scopePath.length)
  if (relPath === 'sw.js' || relPath.startsWith('api/')) return

  // Sandboxed preview document: never mix into cached index.html
  if (relPath === 'sandbox.html') {
    event.respondWith(
      caches.match('./sandbox.html').then((cached) => {
        const net = fetch(request)
          .then(async (response) => {
            if (response && response.ok && response.type === 'basic') {
              const cache = await caches.open(CACHE_NAME)
              await cache.put('./sandbox.html', response.clone())
            }
            return response
          })
          .catch(() => cached || new Response('', { status: 504, statusText: 'Offline' }))
        return cached || net
      })
    )
    return
  }

  // Navigation requests: Network-First with offline fallback to cached index.html
  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request)
        .then(async (response) => {
          if (response && response.ok && response.type === 'basic') {
            const cache = await caches.open(CACHE_NAME)
            await cache.put('./index.html', response.clone())
          }
          return response
        })
        .catch(async () => {
          const cached = await caches.match('./index.html')
          if (cached) return cached
          return caches.match('./')
        })
    )
    return
  }

  if (!isCacheableStaticAsset(url, scopePath)) return

  // Hashed Vite assets: Cache-First (content hash guarantees immutability)
  if (isImmutableHashedAsset(url, scopePath)) {
    event.respondWith(
      caches.match(request).then((cached) => {
        if (cached) return cached
        return fetch(request)
          .then((response) => storeIfOk(request, response))
          .catch(() => new Response('', { status: 504, statusText: 'Offline' }))
      })
    )
    return
  }

  // Unhashed same-origin static assets (manifest, icons, etc.): Stale-While-Revalidate
  event.respondWith(
    caches.match(request).then((cached) => {
      const networkFetch = fetch(request)
        .then((response) => storeIfOk(request, response))
        .catch(() => cached)
      return cached || networkFetch
    })
  )
})
