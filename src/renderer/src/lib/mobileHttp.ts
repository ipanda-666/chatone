import { Capacitor, CapacitorHttp } from '@capacitor/core'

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

/**
 * Performs an HTTP request that bypasses WebView CORS via CapacitorHttp when running natively on Android/iOS.
 */
export async function corsSafeHttp(
  url: string,
  options: {
    method?: string
    headers?: Record<string, string>
    body?: string
    timeoutMs?: number
  } = {}
): Promise<SimpleHttpResult> {
  const method = (options.method || 'GET').toUpperCase()
  const timeoutMs = options.timeoutMs ?? 20000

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

    const res = await CapacitorHttp.request({
      url,
      method,
      headers,
      data: parsedData,
      connectTimeout: timeoutMs,
      readTimeout: timeoutMs,
      responseType: 'text'
    })
    const text = extractBodyString(res.data)
    const lowerHeaders: Record<string, string> = {}
    for (const [k, v] of Object.entries(res.headers ?? {})) {
      lowerHeaders[k.toLowerCase()] = String(v)
    }
    return {
      status: res.status,
      ok: res.status >= 200 && res.status < 300,
      headers: lowerHeaders,
      text,
      data: res.data
    }
  }

  const res = await fetch(url, {
    method,
    headers: options.headers,
    body: options.body,
    signal: AbortSignal.timeout(timeoutMs)
  })
  const text = await res.text()
  const lowerHeaders: Record<string, string> = {}
  res.headers.forEach((v, k) => {
    lowerHeaders[k.toLowerCase()] = v
  })
  return {
    status: res.status,
    ok: res.ok,
    headers: lowerHeaders,
    text,
    data: text
  }
}

/**
 * Streams via standard fetch() for real-time token SSE; if CORS blocks fetch on native mobile,
 * falls back to CapacitorHttp and returns a synthetic Response with the full body stream.
 */
export async function streamFetchWithCorsFallback(
  url: string,
  init: RequestInit & { timeoutMs?: number } = {}
): Promise<Response> {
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
      timeoutMs: init.timeoutMs ?? 180000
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
  timeoutMs = 30000
): Promise<{ status: number; ok: boolean; bytes: Uint8Array }> {
  if (isNativeMobile()) {
    const res = await CapacitorHttp.request({
      url,
      method: 'GET',
      headers,
      connectTimeout: timeoutMs,
      readTimeout: timeoutMs,
      responseType: 'arraybuffer'
    })
    let bytes: Uint8Array
    if (typeof res.data === 'string') {
      // Capacitor Android returns base64 string for arraybuffer/blob
      const binStr = atob(res.data)
      bytes = new Uint8Array(binStr.length)
      for (let i = 0; i < binStr.length; i++) {
        bytes[i] = binStr.charCodeAt(i)
      }
    } else if (res.data instanceof ArrayBuffer) {
      bytes = new Uint8Array(res.data)
    } else if (ArrayBuffer.isView(res.data)) {
      bytes = new Uint8Array(res.data.buffer)
    } else {
      bytes = new TextEncoder().encode(extractBodyString(res.data))
    }
    return {
      status: res.status,
      ok: res.status >= 200 && res.status < 300,
      bytes
    }
  }

  const res = await fetch(url, {
    method: 'GET',
    headers,
    signal: AbortSignal.timeout(timeoutMs)
  })
  const ab = await res.arrayBuffer()
  return {
    status: res.status,
    ok: res.ok,
    bytes: new Uint8Array(ab)
  }
}

function uint8ToBase64(bytes: Uint8Array): string {
  let bin = ''
  const chunk = 0x8000
  for (let i = 0; i < bytes.length; i += chunk) {
    bin += String.fromCharCode(...bytes.subarray(i, i + chunk))
  }
  return btoa(bin)
}

export async function corsSafeBinaryPut(
  url: string,
  bytes: Uint8Array,
  headers: Record<string, string>,
  timeoutMs = 30000
): Promise<{ status: number; ok: boolean }> {
  if (isNativeMobile()) {
    const mergedHeaders = {
      'Content-Type': 'application/octet-stream',
      ...headers
    }
    const res = await CapacitorHttp.request({
      url,
      method: 'PUT',
      headers: mergedHeaders,
      data: uint8ToBase64(bytes),
      dataType: 'file',
      connectTimeout: timeoutMs,
      readTimeout: timeoutMs,
      responseType: 'text'
    })
    return { status: res.status, ok: res.status >= 200 && res.status < 300 }
  }

  const ab = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer
  const res = await fetch(url, {
    method: 'PUT',
    headers,
    body: new Blob([ab]),
    signal: AbortSignal.timeout(timeoutMs)
  })
  return { status: res.status, ok: res.ok }
}
