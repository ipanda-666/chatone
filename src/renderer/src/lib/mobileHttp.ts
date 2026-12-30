import { Capacitor, CapacitorHttp, type PluginListenerHandle } from '@capacitor/core'
import { ChatOneNative, hasChatOneNative, type NativeStreamEvent } from './chatoneNative'

export function isNativeMobile(): boolean {
  try {
    return Capacitor.isNativePlatform()
  } catch {
    return false
  }
}

export interface SimpleHttpResult {
  status: number
  ok: boolean
  headers: Record<string, string>
  text: string
  data: unknown
  bytes?: Uint8Array
}

function normalizeHeadersMap(headers?: HeadersInit): Record<string, string> {
  const out: Record<string, string> = {}
  if (!headers) return out
  if (headers instanceof Headers) {
    headers.forEach((v, k) => {
      out[k] = v
    })
    return out
  }
  if (Array.isArray(headers)) {
    for (const [k, v] of headers) {
      out[k] = v
    }
    return out
  }
  for (const [k, v] of Object.entries(headers)) {
    if (v !== undefined) out[k] = String(v)
  }
  return out
}

function extractBodyString(data: unknown): string {
  if (typeof data === 'string') return data
  if (data === null || data === undefined) return ''
  try {
    return JSON.stringify(data)
  } catch {
    return String(data)
  }
}

export function uint8ToBase64(bytes: Uint8Array): string {
  let bin = ''
  const chunk = 0x8000
  for (let i = 0; i < bytes.length; i += chunk) {
    bin += String.fromCharCode(...bytes.subarray(i, i + chunk))
  }
  return btoa(bin)
}

export function base64ToUint8(b64: string): Uint8Array {
  const bin = atob(b64)
  const out = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) {
    out[i] = bin.charCodeAt(i)
  }
  return out
}

interface StreamConsumer {
  onEvent: (ev: NativeStreamEvent) => void
}

const activeStreamConsumers = new Map<string, StreamConsumer>()
let streamListenerInitPromise: Promise<PluginListenerHandle> | null = null

async function ensureNativeStreamListener(): Promise<void> {
  if (!streamListenerInitPromise) {
    streamListenerInitPromise = ChatOneNative.addListener('streamEvent', (ev) => {
      const consumer = activeStreamConsumers.get(ev.requestId)
      if (consumer) {
        consumer.onEvent(ev)
      }
    }).catch((err) => {
      streamListenerInitPromise = null
      throw err
    })
  }
  await streamListenerInitPromise
}

const DEFAULT_MAX_BINARY_GET_BYTES = 100 * 1024 * 1024

function raceWithAbortSignal<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise
  if (signal.aborted) {
    return Promise.reject(new DOMException('Aborted', 'AbortError'))
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => {
      reject(new DOMException('Aborted', 'AbortError'))
    }
    signal.addEventListener('abort', onAbort, { once: true })
    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort)
        resolve(value)
      },
      (err) => {
        signal.removeEventListener('abort', onAbort)
        reject(err)
      }
    )
  })
}

async function readResponseBytesWithCap(res: Response, maxBytes?: number): Promise<Uint8Array> {
  const contentLen = Number(res.headers.get('content-length'))
  if (maxBytes && Number.isFinite(contentLen) && contentLen > maxBytes) {
    await res.body?.cancel().catch(() => {})
    throw new Error(`响应体超过 ${Math.round(maxBytes / (1024 * 1024))}MB 限制`)
  }
  if (!maxBytes || !res.body) {
    const ab = await res.arrayBuffer()
    const full = new Uint8Array(ab)
    if (maxBytes && full.byteLength > maxBytes) {
      throw new Error(`响应体超过 ${Math.round(maxBytes / (1024 * 1024))}MB 限制`)
    }
    return full
  }
  const reader = res.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      if (!value) continue
      total += value.byteLength
      if (total > maxBytes) {
        await reader.cancel().catch(() => {})
        throw new Error(`响应体超过 ${Math.round(maxBytes / (1024 * 1024))}MB 限制`)
      }
      chunks.push(value)
    }
  } finally {
    reader.releaseLock()
  }
  const out = new Uint8Array(total)
  let offset = 0
  for (const c of chunks) {
    out.set(c, offset)
    offset += c.byteLength
  }
  return out
}

function decodeCapacitorBinaryData(data: unknown): Uint8Array {
  if (typeof data === 'string') {
    return base64ToUint8(data)
  }
  if (data instanceof ArrayBuffer) {
    return new Uint8Array(data)
  }
  if (ArrayBuffer.isView(data)) {
    return new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
  }
  return new TextEncoder().encode(extractBodyString(data))
}

/**
 * Performs an HTTP request that bypasses WebView CORS via ChatOneNative (OkHttp) on native Android.
 */
export async function corsSafeHttp(
  url: string,
  options: {
    method?: string
    headers?: Record<string, string>
    body?: string
    responseType?: 'text' | 'base64'
    timeoutMs?: number
    maxResponseBytes?: number
    blockPrivateNetwork?: boolean
    strictHttps?: boolean
    disableRedirects?: boolean
    signal?: AbortSignal
  } = {}
): Promise<SimpleHttpResult> {
  const method = (options.method || 'GET').toUpperCase()
  const timeoutMs = options.timeoutMs ?? 20000
  const maxResponseBytes = options.maxResponseBytes

  if (options.signal?.aborted) {
    throw new DOMException('Aborted', 'AbortError')
  }

  if (options.strictHttps) {
    let parsed: URL
    try {
      parsed = new URL(url)
    } catch {
      throw new Error('无效的请求地址')
    }
    if (parsed.protocol !== 'https:') {
      throw new Error('仅允许 HTTPS 请求')
    }
  }

  if (hasChatOneNative()) {
    const res = await raceWithAbortSignal(
      ChatOneNative.request({
        url,
        method,
        headers: options.headers,
        body: options.body,
        responseType: options.responseType ?? 'text',
        timeoutMs,
        ...(maxResponseBytes !== undefined ? { maxResponseBytes } : {}),
        ...(options.blockPrivateNetwork ? { blockPrivateNetwork: true } : {}),
        ...(options.strictHttps ? { strictHttps: true } : {}),
        ...(options.disableRedirects ? { disableRedirects: true } : {})
      }),
      options.signal
    )
    const lowerHeaders: Record<string, string> = {}
    for (const [k, v] of Object.entries(res.headers ?? {})) {
      lowerHeaders[k.toLowerCase()] = String(v)
    }
    const contentLen = Number(lowerHeaders['content-length'])
    if (maxResponseBytes && Number.isFinite(contentLen) && contentLen > maxResponseBytes) {
      throw new Error(`响应体超过 ${Math.round(maxResponseBytes / (1024 * 1024))}MB 限制`)
    }
    const bytes = res.base64 ? base64ToUint8(res.base64) : undefined
    if (maxResponseBytes && bytes && bytes.byteLength > maxResponseBytes) {
      throw new Error(`响应体超过 ${Math.round(maxResponseBytes / (1024 * 1024))}MB 限制`)
    }
    const text = res.text || (bytes ? new TextDecoder('utf-8').decode(bytes) : '')
    if (maxResponseBytes && !bytes && new TextEncoder().encode(text).byteLength > maxResponseBytes) {
      throw new Error(`响应体超过 ${Math.round(maxResponseBytes / (1024 * 1024))}MB 限制`)
    }
    return {
      status: res.status,
      ok: Boolean(res.ok),
      headers: lowerHeaders,
      text,
      data: text,
      bytes
    }
  }

  if (isNativeMobile()) {
    let parsedData: unknown = options.body
    const headers = { ...(options.headers ?? {}) }
    const ct = Object.entries(headers).find(([k]) => k.toLowerCase() === 'content-type')?.[1] || ''
    if (typeof options.body === 'string' && ct.includes('application/json')) {
      try {
        parsedData = JSON.parse(options.body)
      } catch {
        parsedData = options.body
      }
    }

    const res = await raceWithAbortSignal(
      CapacitorHttp.request({
        url,
        method,
        headers,
        data: parsedData,
        connectTimeout: timeoutMs,
        readTimeout: timeoutMs,
        responseType: options.responseType === 'base64' ? 'arraybuffer' : 'text'
      }),
      options.signal
    )
    const lowerHeaders: Record<string, string> = {}
    for (const [k, v] of Object.entries(res.headers ?? {})) {
      lowerHeaders[k.toLowerCase()] = String(v)
    }
    if (options.responseType === 'base64') {
      const bytes = decodeCapacitorBinaryData(res.data)
      if (maxResponseBytes && bytes.byteLength > maxResponseBytes) {
        throw new Error(`响应体超过 ${Math.round(maxResponseBytes / (1024 * 1024))}MB 限制`)
      }
      return {
        status: res.status,
        ok: res.status >= 200 && res.status < 300,
        headers: lowerHeaders,
        text: '',
        data: bytes,
        bytes
      }
    }
    const text = extractBodyString(res.data)
    if (maxResponseBytes && new TextEncoder().encode(text).byteLength > maxResponseBytes) {
      throw new Error(`响应体超过 ${Math.round(maxResponseBytes / (1024 * 1024))}MB 限制`)
    }
    return {
      status: res.status,
      ok: res.status >= 200 && res.status < 300,
      headers: lowerHeaders,
      text,
      data: res.data
    }
  }

  const fetchSignal = options.signal
    ? AbortSignal.any([options.signal, AbortSignal.timeout(timeoutMs)])
    : AbortSignal.timeout(timeoutMs)
  const res = await fetch(url, {
    method,
    headers: options.headers,
    body: options.body,
    ...(options.disableRedirects ? { redirect: 'manual' as const } : {}),
    signal: fetchSignal
  })
  const lowerHeaders: Record<string, string> = {}
  res.headers.forEach((v, k) => {
    lowerHeaders[k.toLowerCase()] = v
  })

  if (options.responseType === 'base64') {
    const bytes = await readResponseBytesWithCap(res, maxResponseBytes)
    return {
      status: res.status,
      ok: res.ok,
      headers: lowerHeaders,
      text: '',
      data: bytes,
      bytes
    }
  }
  const text = maxResponseBytes
    ? new TextDecoder('utf-8').decode(await readResponseBytesWithCap(res, maxResponseBytes))
    : await res.text()
  return {
    status: res.status,
    ok: res.ok,
    headers: lowerHeaders,
    text,
    data: text
  }
}

async function streamViaNativeOkHttp(
  url: string,
  init: RequestInit & { timeoutMs?: number } = {}
): Promise<Response> {
  if (init.signal?.aborted) {
    throw new DOMException('Aborted', 'AbortError')
  }

  await ensureNativeStreamListener()
  if (init.signal?.aborted) {
    throw new DOMException('Aborted', 'AbortError')
  }

  const requestId =
    typeof crypto !== 'undefined' && crypto.randomUUID
      ? crypto.randomUUID()
      : `st-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
  const headers = normalizeHeadersMap(init.headers)
  const bodyStr = typeof init.body === 'string' ? init.body : undefined
  const method = (init.method || 'POST').toUpperCase()
  const timeoutMs = init.timeoutMs ?? 180000
  const encoder = new TextEncoder()

  return new Promise<Response>((resolveResponse, rejectResponse) => {
    let responseResolved = false
    let streamController: ReadableStreamDefaultController<Uint8Array> | null = null
    let closed = false

    const cleanup = () => {
      activeStreamConsumers.delete(requestId)
      if (init.signal) {
        init.signal.removeEventListener('abort', onAbort)
      }
    }

    const onAbort = () => {
      void ChatOneNative.abortStream({ requestId }).catch(() => {})
      if (!responseResolved) {
        cleanup()
        rejectResponse(new DOMException('Aborted', 'AbortError'))
      } else if (!closed && streamController) {
        closed = true
        cleanup()
        try {
          streamController.error(new DOMException('Aborted', 'AbortError'))
        } catch {
          // ignore closed stream
        }
      }
    }

    if (init.signal) {
      init.signal.addEventListener('abort', onAbort, { once: true })
    }

    const readable = new ReadableStream<Uint8Array>({
      start(controller) {
        streamController = controller
      },
      cancel() {
        closed = true
        cleanup()
        void ChatOneNative.abortStream({ requestId }).catch(() => {})
      }
    })

    activeStreamConsumers.set(requestId, {
      onEvent(ev) {
        if (ev.type === 'response') {
          if (responseResolved) return
          responseResolved = true
          const rawStatus = typeof ev.status === 'number' && ev.status >= 200 && ev.status <= 599 ? ev.status : 502
          const noBody = rawStatus === 204 || rawStatus === 205 || rawStatus === 304
          resolveResponse(
            new Response(noBody ? null : readable, {
              status: rawStatus,
              headers: ev.headers ?? {}
            })
          )
          if (noBody && !closed) {
            closed = true
            cleanup()
            try {
              streamController?.close()
            } catch {
              // ignore
            }
          }
          return
        }

        if (ev.type === 'chunk') {
          if (closed || !streamController || !ev.data) return
          try {
            streamController.enqueue(encoder.encode(ev.data))
          } catch {
            // stream cancelled
          }
          return
        }

        if (ev.type === 'end') {
          if (!responseResolved) {
            responseResolved = true
            resolveResponse(new Response(readable, { status: 200 }))
          }
          if (!closed) {
            closed = true
            cleanup()
            try {
              if (ev.aborted) {
                streamController?.error(new DOMException('Aborted', 'AbortError'))
              } else {
                streamController?.close()
              }
            } catch {
              // ignore
            }
          }
          return
        }

        if (ev.type === 'error') {
          const errObj = ev.aborted
            ? new DOMException('Aborted', 'AbortError')
            : new Error(ev.error || 'Native stream request failed')
          cleanup()
          if (!responseResolved) {
            responseResolved = true
            rejectResponse(errObj)
          } else if (!closed) {
            closed = true
            try {
              streamController?.error(errObj)
            } catch {
              // ignore
            }
          }
        }
      }
    })

    ChatOneNative.startStream({
      requestId,
      url,
      method,
      headers,
      body: bodyStr,
      timeoutMs
    }).catch((err) => {
      cleanup()
      if (!responseResolved) {
        responseResolved = true
        rejectResponse(err instanceof Error ? err : new Error(String(err)))
      }
    })
  })
}

/**
 * Streams via native OkHttp SSE bridge on Android (bypasses CORS and supports true chunk streaming + abort),
 * or standard fetch() in browser environments.
 */
export async function streamFetchWithCorsFallback(
  url: string,
  init: RequestInit & { timeoutMs?: number } = {}
): Promise<Response> {
  if (hasChatOneNative()) {
    return streamViaNativeOkHttp(url, init)
  }

  try {
    return await fetch(url, init)
  } catch (err) {
    if (init.signal?.aborted) throw err
    if (!isNativeMobile()) throw err

    const headers = normalizeHeadersMap(init.headers)
    const bodyStr = typeof init.body === 'string' ? init.body : undefined
    const res = await corsSafeHttp(url, {
      method: init.method || 'GET',
      headers,
      body: bodyStr,
      timeoutMs: init.timeoutMs ?? 180000,
      signal: init.signal ?? undefined
    })
    if (init.signal?.aborted) {
      throw new DOMException('Aborted', 'AbortError')
    }
    return new Response(res.text, {
      status: res.status,
      headers: res.headers
    })
  }
}

export async function corsSafeBinaryGet(
  url: string,
  headers: Record<string, string>,
  timeoutMs = 30000,
  maxResponseBytes = DEFAULT_MAX_BINARY_GET_BYTES,
  signal?: AbortSignal
): Promise<{ status: number; ok: boolean; bytes: Uint8Array }> {
  if (signal?.aborted) {
    throw new DOMException('Aborted', 'AbortError')
  }
  if (hasChatOneNative()) {
    const res = await raceWithAbortSignal(
      ChatOneNative.request({
        url,
        method: 'GET',
        headers,
        responseType: 'base64',
        timeoutMs,
        maxResponseBytes
      }),
      signal
    )
    const bytes = res.base64 ? base64ToUint8(res.base64) : new Uint8Array(0)
    if (maxResponseBytes && bytes.byteLength > maxResponseBytes) {
      throw new Error(`响应体超过 ${Math.round(maxResponseBytes / (1024 * 1024))}MB 限制`)
    }
    return {
      status: res.status,
      ok: Boolean(res.ok),
      bytes
    }
  }

  if (isNativeMobile()) {
    const res = await raceWithAbortSignal(
      CapacitorHttp.request({
        url,
        method: 'GET',
        headers,
        connectTimeout: timeoutMs,
        readTimeout: timeoutMs,
        responseType: 'arraybuffer'
      }),
      signal
    )
    const bytes = decodeCapacitorBinaryData(res.data)
    if (maxResponseBytes && bytes.byteLength > maxResponseBytes) {
      throw new Error(`响应体超过 ${Math.round(maxResponseBytes / (1024 * 1024))}MB 限制`)
    }
    return {
      status: res.status,
      ok: res.status >= 200 && res.status < 300,
      bytes
    }
  }

  const fetchSignal = signal
    ? AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)])
    : AbortSignal.timeout(timeoutMs)
  const res = await fetch(url, {
    method: 'GET',
    headers,
    signal: fetchSignal
  })
  const bytes = await readResponseBytesWithCap(res, maxResponseBytes)
  return {
    status: res.status,
    ok: res.ok,
    bytes
  }
}

export async function corsSafeBinaryPut(
  url: string,
  bytes: Uint8Array,
  headers: Record<string, string>,
  timeoutMs = 30000,
  signal?: AbortSignal
): Promise<{ status: number; ok: boolean }> {
  if (signal?.aborted) {
    throw new DOMException('Aborted', 'AbortError')
  }
  if (hasChatOneNative()) {
    const mergedHeaders = {
      'Content-Type': 'application/octet-stream',
      ...headers
    }
    const res = await raceWithAbortSignal(
      ChatOneNative.request({
        url,
        method: 'PUT',
        headers: mergedHeaders,
        bodyBase64: uint8ToBase64(bytes),
        responseType: 'text',
        timeoutMs
      }),
      signal
    )
    return { status: res.status, ok: Boolean(res.ok) }
  }

  if (isNativeMobile()) {
    const mergedHeaders = {
      'Content-Type': 'application/octet-stream',
      ...headers
    }
    const ab = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer
    const res = await raceWithAbortSignal(
      CapacitorHttp.request({
        url,
        method: 'PUT',
        headers: mergedHeaders,
        data: new Blob([ab], { type: mergedHeaders['Content-Type'] }),
        connectTimeout: timeoutMs,
        readTimeout: timeoutMs,
        responseType: 'text'
      }),
      signal
    )
    return { status: res.status, ok: res.status >= 200 && res.status < 300 }
  }

  const ab = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer
  const fetchSignal = signal
    ? AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)])
    : AbortSignal.timeout(timeoutMs)
  const res = await fetch(url, {
    method: 'PUT',
    headers,
    body: new Blob([ab]),
    signal: fetchSignal
  })
  return { status: res.status, ok: res.ok }
}
