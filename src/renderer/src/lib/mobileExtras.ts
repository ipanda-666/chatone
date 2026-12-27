import * as cheerio from 'cheerio'
import mammoth from 'mammoth'
import * as XLSX from 'xlsx'
import { Directory, Encoding, Filesystem } from '@capacitor/filesystem'
import { Share } from '@capacitor/share'
import type {
  AppStateSnapshot,
  Attachment,
  KBChunk,
  KBDocument,
  KBSearchHit,
  KnowledgeBase,
  MCPServerConfig,
  MCPServerStatus,
  MCPToolInfo,
  ProviderConfig,
  SearchCitation,
  WebDAVConfig,
  WebSearchConfig
} from '@shared/types'
import { ChatOneNative, hasChatOneNative } from './chatoneNative'
import {
  base64ToUint8,
  corsSafeBinaryGet,
  corsSafeBinaryPut,
  corsSafeHttp,
  isNativeMobile,
  uint8ToBase64
} from './mobileHttp'
import type { MobileStore } from './mobileStore'

const BINARY_REJECT_EXTS = new Set([
  '.exe', '.dll', '.so', '.dylib', '.zip', '.7z', '.rar', '.tar', '.gz',
  '.iso', '.dmg', '.pkg', '.msi', '.deb', '.appimage', '.bin', '.apk'
])

function randomId(): string {
  return typeof crypto !== 'undefined' && crypto.randomUUID
    ? crypto.randomUUID()
    : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
}

export function pickBrowserFiles(accept: string, multiple = false): Promise<File[]> {
  if (hasChatOneNative()) {
    return ChatOneNative.pickFiles({ multiple }).then((res) =>
      (res.files ?? []).map((item) => {
        const bytes = base64ToUint8(item.base64)
        const ab = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer
        return new File([ab], item.name || 'file', {
          type: item.mimeType || 'application/octet-stream'
        })
      })
    )
  }

  return new Promise((resolve) => {
    const input = document.createElement('input')
    input.type = 'file'
    if (accept) input.accept = accept
    input.multiple = multiple
    input.style.position = 'fixed'
    input.style.left = '-9999px'
    let settled = false
    let focusTimer: number | null = null

    const finish = (files: File[]) => {
      if (settled) return
      settled = true
      if (focusTimer !== null) clearTimeout(focusTimer)
      window.removeEventListener('focus', onFocus)
      input.remove()
      resolve(files)
    }

    input.addEventListener('change', () => {
      finish(input.files ? Array.from(input.files) : [])
    })
    input.addEventListener('cancel', () => {
      finish([])
    })

    const onFocus = () => {
      if (focusTimer !== null) clearTimeout(focusTimer)
      focusTimer = window.setTimeout(() => {
        if (!settled) finish(input.files ? Array.from(input.files) : [])
      }, 1500)
    }

    window.addEventListener('focus', onFocus, { once: true })
    document.body.appendChild(input)
    input.click()
  })
}

function readBlobAsDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result || ''))
    reader.onerror = () => reject(reader.error || new Error('读取文件失败'))
    reader.readAsDataURL(blob)
  })
}

function decodeBytesWithFallback(bytes: Uint8Array, contentType = ''): string {
  const ctMatch = contentType.match(/charset\s*=\s*["']?([a-zA-Z0-9_-]+)/i)
  let charset = ctMatch?.[1]?.toLowerCase() || ''
  if (!charset && bytes.length > 0) {
    const headLatin1 = new TextDecoder('latin1').decode(bytes.subarray(0, 2048))
    const metaMatch =
      headLatin1.match(/<meta[^>]+charset\s*=\s*["']?\s*([a-zA-Z0-9_-]+)/i) ??
      headLatin1.match(/content\s*=\s*["'][^"']*charset\s*=\s*([a-zA-Z0-9_-]+)/i)
    if (metaMatch?.[1]) charset = metaMatch[1].toLowerCase()
  }
  if (charset === 'gb2312' || charset === 'gbk') charset = 'gb18030'
  if (charset && charset !== 'utf-8' && charset !== 'utf8') {
    try {
      return new TextDecoder(charset).decode(bytes)
    } catch {
      // fall through
    }
  }
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch {
    try {
      return new TextDecoder('gb18030').decode(bytes)
    } catch {
      return new TextDecoder('utf-8').decode(bytes)
    }
  }
}

async function extractTextFromBytes(name: string, bytes: Uint8Array): Promise<string> {
  const lower = name.toLowerCase()
  const dotIdx = lower.lastIndexOf('.')
  const ext = dotIdx >= 0 ? lower.slice(dotIdx) : ''
  if (BINARY_REJECT_EXTS.has(ext)) {
    throw new Error(`不支持直接解析二进制或压缩包文件 (${ext})`)
  }
  const ab = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer
  if (lower.endsWith('.docx')) {
    const res = await mammoth.extractRawText({ arrayBuffer: ab })
    return res.value.trim()
  }
  if (lower.endsWith('.xlsx') || lower.endsWith('.xls')) {
    const wb = XLSX.read(bytes, { type: 'array' })
    const out: string[] = []
    for (const sheetName of wb.SheetNames) {
      const sheet = wb.Sheets[sheetName]
      if (!sheet) continue
      const csv = XLSX.utils.sheet_to_csv(sheet).trim()
      if (csv) out.push(`### 工作表: ${sheetName}\n${csv}`)
    }
    return out.join('\n\n')
  }
  if (lower.endsWith('.pdf')) {
    try {
      const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs')
      // @ts-expect-error pdfjs worker bundle does not ship TypeScript declarations
      const workerMod = await import('pdfjs-dist/legacy/build/pdf.worker.mjs')
      ;(globalThis as { pdfjsWorker?: unknown }).pdfjsWorker = workerMod
      const task = pdfjs.getDocument({ data: bytes, disableFontFace: true })
      const doc = await task.promise
      const pages: string[] = []
      try {
        for (let i = 1; i <= doc.numPages; i++) {
          const page = await doc.getPage(i)
          try {
            const content = await page.getTextContent()
            const txt = content.items
              .map((it) => ('str' in it ? it.str : ''))
              .join(' ')
              .trim()
            if (txt) pages.push(`[第 ${i} 页]\n${txt}`)
          } finally {
            page.cleanup()
          }
        }
      } finally {
        await doc.destroy().catch(() => {})
      }
      return pages.join('\n\n')
    } catch {
      throw new Error('移动端暂无法解析该加密或特殊 PDF，请转为 Markdown/TXT/Word 后上传')
    }
  }
  return decodeBytesWithFallback(bytes)
}

export async function parseBrowserFile(file: File): Promise<Attachment> {
  if (file.type.startsWith('image/') || /\.(png|jpe?g|webp|gif|bmp)$/i.test(file.name)) {
    const dataUrl = await readBlobAsDataUrl(file)
    return {
      id: randomId(),
      name: file.name,
      type: 'image',
      mimeType: file.type || 'image/png',
      size: file.size,
      dataUrl
    }
  }
  const bytes = new Uint8Array(await file.arrayBuffer())
  const text = await extractTextFromBytes(file.name, bytes)
  const MAX_CHARS = 160000
  const extractedText =
    text.length > MAX_CHARS ? `${text.slice(0, MAX_CHARS)}\n\n...(内容过长已截断)` : text
  return {
    id: randomId(),
    name: file.name,
    type: 'file',
    mimeType: file.type || 'text/plain',
    size: file.size,
    extractedText
  }
}

export async function parsePastedBytes(
  name: string,
  mimeType: string,
  base64Data: string
): Promise<Attachment> {
  const bytes = base64ToUint8(base64Data)
  const file = new File(
    [bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer],
    name,
    { type: mimeType || 'application/octet-stream' }
  )
  return parseBrowserFile(file)
}

export function chunkTextMobile(text: string, chunkSize = 600, chunkOverlap = 100): string[] {
  const normalized = text.replace(/\r\n/g, '\n').trim()
  if (!normalized) return []
  const size = Math.max(100, Math.min(8000, Math.floor(chunkSize || 600)))
  const overlap = Math.max(0, Math.min(size - 20, Math.floor(chunkOverlap || 100)))
  if (normalized.length <= size) return [normalized]
  const chunks: string[] = []
  let start = 0
  while (start < normalized.length) {
    let end = Math.min(normalized.length, start + size)
    if (end < normalized.length) {
      const searchStart = Math.max(start + Math.floor(size * 0.6), start + overlap + 1, start + 1)
      if (searchStart < end) {
        const slice = normalized.slice(searchStart, end)
        const br = Math.max(
          slice.lastIndexOf('\n\n'),
          slice.lastIndexOf('\n'),
          slice.lastIndexOf('。'),
          slice.lastIndexOf('. '),
          slice.lastIndexOf(' ')
        )
        if (br > 0) end = searchStart + br + 1
      }
    }
    const chunk = normalized.slice(start, end).trim()
    if (chunk) chunks.push(chunk)
    if (end >= normalized.length) break
    const next = end - overlap
    start = next > start ? next : end
  }
  return chunks
}

function tokenize(text: string): string[] {
  const lower = text.toLowerCase()
  const tokens: string[] = []
  const words = lower.match(/[\p{L}\p{N}_]+/gu)
  if (words) {
    for (const w of words) {
      if (!/[\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]/.test(w)) tokens.push(w)
    }
  }
  const cjk = lower.match(/[\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]+/g)
  if (cjk) {
    for (const seg of cjk) {
      for (let i = 0; i < seg.length; i++) {
        tokens.push(seg[i])
        if (i + 1 < seg.length) tokens.push(seg.slice(i, i + 2))
      }
    }
  }
  return tokens
}

function computeBM25Scores(query: string, docs: string[]): number[] {
  if (docs.length === 0) return []
  const qTokens = Array.from(new Set(tokenize(query)))
  if (qTokens.length === 0) return docs.map(() => 0)
  const k1 = 1.5
  const b = 0.75
  const counts: Array<{ tf: Map<string, number>; len: number }> = []
  const df = new Map<string, number>()
  let totalLen = 0
  for (const doc of docs) {
    const toks = tokenize(doc)
    totalLen += toks.length
    const tf = new Map<string, number>()
    for (const t of toks) tf.set(t, (tf.get(t) ?? 0) + 1)
    for (const qt of qTokens) if (tf.has(qt)) df.set(qt, (df.get(qt) ?? 0) + 1)
    counts.push({ tf, len: toks.length })
  }
  const N = docs.length
  const avgdl = totalLen / Math.max(1, N)
  return counts.map(({ tf, len }) => {
    let score = 0
    for (const qt of qTokens) {
      const f = tf.get(qt) ?? 0
      if (!f) continue
      const idf = Math.log(1 + (N - (df.get(qt) ?? 0) + 0.5) / ((df.get(qt) ?? 0) + 0.5))
      score += idf * ((f * (k1 + 1)) / (f + k1 * (1 - b + b * (len / Math.max(1, avgdl)))))
    }
    return score
  })
}

function cosineSim(a: number[], b: number[]): number {
  if (!a.length || a.length !== b.length) return 0
  let dot = 0
  let na = 0
  let nb = 0
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i]
    na += a[i] * a[i]
    nb += b[i] * b[i]
  }
  const d = Math.sqrt(na) * Math.sqrt(nb)
  return d > 0 ? dot / d : 0
}

async function embedTextsMobile(
  texts: string[],
  provider: ProviderConfig,
  modelId: string
): Promise<number[][]> {
  const base = provider.baseUrl.trim().replace(/\/+$/, '')
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...(provider.customHeaders ?? {})
  }
  if (provider.protocol === 'gemini') {
    if (provider.apiKey) headers['x-goog-api-key'] = provider.apiKey
    const normModel = modelId.startsWith('models/') ? modelId : `models/${modelId}`
    const requests = texts.map((text) => ({
      model: normModel,
      content: { parts: [{ text }] }
    }))
    const res = await corsSafeHttp(`${base}/${normModel}:batchEmbedContents`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ requests }),
      timeoutMs: 30000
    })
    if (!res.ok) throw new Error(`Gemini Embedding 失败 HTTP ${res.status}`)
    const json = JSON.parse(res.text) as { embeddings?: Array<{ values: number[] }> }
    return (json.embeddings ?? []).map((e) => e.values)
  }

  if (provider.apiKey) headers.Authorization = `Bearer ${provider.apiKey}`
  if (provider.protocol === 'ollama') {
    const res = await corsSafeHttp(`${base}/api/embed`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ model: modelId, input: texts }),
      timeoutMs: 30000
    })
    if (!res.ok) throw new Error(`Ollama Embedding 失败 HTTP ${res.status}`)
    const json = JSON.parse(res.text) as { embeddings?: number[][] }
    return json.embeddings ?? []
  }

  const url = base.endsWith('/embeddings') ? base : `${base}/embeddings`
  const res = await corsSafeHttp(url, {
    method: 'POST',
    headers,
    body: JSON.stringify({ model: modelId, input: texts }),
    timeoutMs: 30000
  })
  if (!res.ok) throw new Error(`Embedding 请求失败 HTTP ${res.status}`)
  const json = JSON.parse(res.text) as { data?: Array<{ index: number; embedding: number[] }> }
  return [...(json.data ?? [])].sort((a, b) => a.index - b.index).map((i) => i.embedding)
}

export async function ingestTextIntoKBMobile(
  store: MobileStore,
  kbId: string,
  params: { name: string; sourceType: 'file' | 'url' | 'note'; mimeType?: string; text: string }
): Promise<KnowledgeBase> {
  const snap = await store.ensureLoaded()
  const idx = snap.knowledgeBases.findIndex((k) => k.id === kbId)
  if (idx < 0) throw new Error(`知识库不存在: ${kbId}`)
  const kb = snap.knowledgeBases[idx]
  const cleanText = params.text.trim()
  if (!cleanText) throw new Error('文档内容为空，无法建立索引')
  const pieces = chunkTextMobile(cleanText, kb.chunkSize, kb.chunkOverlap)
  if (pieces.length === 0) throw new Error('文档切片为空')

  let embeddings: number[][] | undefined
  if (kb.embeddingProviderId && kb.embeddingModelId) {
    const prov = snap.providers.find((p) => p.id === kb.embeddingProviderId)
    if (prov) {
      try {
        embeddings = await embedTextsMobile(pieces, prov, kb.embeddingModelId)
      } catch {
        embeddings = undefined
      }
    }
  }

  const docId = randomId()
  const doc: KBDocument = {
    id: docId,
    name: params.name,
    sourceType: params.sourceType,
    mimeType: params.mimeType,
    charCount: cleanText.length,
    chunkCount: pieces.length,
    createdAt: Date.now()
  }
  const newChunks: KBChunk[] = pieces.map((content, i) => ({
    id: randomId(),
    docId,
    docName: params.name,
    index: i,
    content,
    ...(embeddings?.[i] ? { embedding: embeddings[i] } : {})
  }))

  const updated: KnowledgeBase = {
    ...kb,
    documents: [...kb.documents, doc],
    chunks: [...kb.chunks, ...newChunks],
    updatedAt: Date.now()
  }
  const nextList = [...snap.knowledgeBases]
  nextList[idx] = updated
  await store.saveKnowledgeBases(nextList)
  return updated
}

const MAX_FETCH_PAGE_BYTES = 2 * 1024 * 1024 // 2 MB
const EXPORT_CLEANUP_DELAY_MS = 60 * 1000

function isPrivateOrMetadataHost(hostname: string): boolean {
  const host = hostname.trim().toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '')
  if (!host) return true
  if (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host === 'metadata.google.internal' ||
    host === 'metadata.goog' ||
    host === '::1' ||
    host === '0:0:0:0:0:0:0:1' ||
    host === '::' ||
    host === '0.0.0.0'
  ) {
    return true
  }

  // IPv4 check
  const ipv4Match = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/)
  if (ipv4Match) {
    const o1 = Number(ipv4Match[1])
    const o2 = Number(ipv4Match[2])
    const o3 = Number(ipv4Match[3])
    const o4 = Number(ipv4Match[4])
    if (o1 > 255 || o2 > 255 || o3 > 255 || o4 > 255) return true
    if (o1 === 0) return true
    if (o1 === 10) return true
    if (o1 === 127) return true
    if (o1 === 169 && o2 === 254) return true
    if (o1 === 172 && o2 >= 16 && o2 <= 31) return true
    if (o1 === 192 && o2 === 168) return true
    if (o1 === 100 && o2 >= 64 && o2 <= 127) return true // CGNAT
    return false
  }

  // IPv6 check (link-local, unique local, IPv4-mapped)
  if (host.includes(':')) {
    if (host.startsWith('fe8') || host.startsWith('fe9') || host.startsWith('fea') || host.startsWith('feb')) {
      return true
    }
    if (host.startsWith('fc') || host.startsWith('fd')) {
      return true
    }
    const mappedDotted = host.match(/^::ffff:(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})$/)
    if (mappedDotted) {
      return isPrivateOrMetadataHost(mappedDotted[1])
    }
    const mappedHex = host.match(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/)
    if (mappedHex) {
      const hi = parseInt(mappedHex[1], 16)
      const lo = parseInt(mappedHex[2], 16)
      const dotted = `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`
      return isPrivateOrMetadataHost(dotted)
    }
  }

  return false
}

function isAllowedReadableContentType(contentType: string): boolean {
  const mime = contentType.split(';')[0].trim().toLowerCase()
  if (!mime) return false
  if (
    mime === 'text/html' ||
    mime === 'text/plain' ||
    mime === 'text/xml' ||
    mime === 'application/xhtml+xml' ||
    mime === 'application/json' ||
    mime === 'application/xml'
  ) {
    return true
  }
  return mime.endsWith('+json') || mime.endsWith('+xml')
}

export async function fetchReadablePageMobile(url: string): Promise<{ title: string; text: string }> {
  const parsed = new URL(url.trim())
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('仅支持 http / https 网页链接')
  }
  if (isPrivateOrMetadataHost(parsed.hostname)) {
    throw new Error('出于安全限制，不允许抓取本地、局域网或云元数据地址')
  }
  const isMobileUa =
    typeof navigator !== 'undefined' &&
    /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent || '')
  const pageUa = isMobileUa
    ? 'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 Chrome/131.0 Mobile Safari/537.36'
    : 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0 Safari/537.36'
  const res = await corsSafeHttp(parsed.toString(), {
    method: 'GET',
    headers: { 'User-Agent': pageUa },
    responseType: 'base64',
    timeoutMs: 15000,
    maxResponseBytes: MAX_FETCH_PAGE_BYTES
  })
  if (!res.ok) throw new Error(`网页请求失败 HTTP ${res.status}`)
  const ctype = res.headers['content-type'] || ''
  if (!isAllowedReadableContentType(ctype)) {
    throw new Error(`不支持的响应内容类型: ${ctype || '未知'}`)
  }
  if (res.bytes && res.bytes.byteLength > MAX_FETCH_PAGE_BYTES) {
    throw new Error('网页响应体积超过 2MB 上限')
  }
  const html = res.bytes ? decodeBytesWithFallback(res.bytes, ctype) : res.text
  if (!ctype.toLowerCase().includes('html') && !html.includes('<')) {
    return { title: parsed.toString(), text: html.replace(/\s+/g, ' ').trim().slice(0, 60000) }
  }
  const $ = cheerio.load(html)
  $('script, style, noscript, iframe, nav, footer, header, aside, svg').remove()
  $('p, div, li, h1, h2, h3, h4, h5, h6, br, tr').after('\n')
  const title = $('title').first().text().trim() || url
  const text = $('body').text().replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim()
  return { title, text: text.slice(0, 60000) }
}

export async function searchKBMobile(
  store: MobileStore,
  kbIds: string[],
  query: string,
  topK = 6
): Promise<KBSearchHit[]> {
  if (!kbIds.length || !query.trim()) return []
  const snap = await store.ensureLoaded()
  const targetKBs = snap.knowledgeBases.filter((k) => kbIds.includes(k.id))
  const allHits: KBSearchHit[] = []

  for (const kb of targetKBs) {
    if (!kb.chunks.length) continue
    const bm25 = computeBM25Scores(query, kb.chunks.map((c) => c.content))
    const maxBm25 = Math.max(0.0001, ...bm25)
    let qVec: number[] | null = null
    if (kb.embeddingProviderId && kb.embeddingModelId && kb.chunks.some((c) => c.embedding?.length)) {
      const prov = snap.providers.find((p) => p.id === kb.embeddingProviderId)
      if (prov) {
        try {
          const vecs = await embedTextsMobile([query], prov, kb.embeddingModelId)
          if (vecs[0]) qVec = vecs[0]
        } catch {
          qVec = null
        }
      }
    }
    kb.chunks.forEach((chunk, idx) => {
      const bNorm = bm25[idx] / maxBm25
      const vScore = qVec && chunk.embedding ? Math.max(0, cosineSim(qVec, chunk.embedding)) : 0
      const score = qVec && chunk.embedding ? 0.35 * bNorm + 0.65 * vScore : bNorm
      if (score > 0.01) {
        allHits.push({
          kbId: kb.id,
          kbName: kb.name,
          chunkId: chunk.id,
          docId: chunk.docId,
          docName: chunk.docName,
          content: chunk.content,
          score: Number(score.toFixed(4)),
          bm25Score: Number(bNorm.toFixed(4)),
          vectorScore: Number(vScore.toFixed(4))
        })
      }
    })
  }
  return allHits.sort((a, b) => b.score - a.score).slice(0, topK)
}

export async function executeWebSearchMobile(
  query: string,
  config: WebSearchConfig
): Promise<{ citations: SearchCitation[]; contextText: string }> {
  const maxResults = Math.max(1, Math.min(10, Number(config.maxResults) || 5))
  let citations: SearchCitation[] = []

  if (config.provider === 'tavily') {
    if (!config.tavilyApiKey) throw new Error('未配置 Tavily API Key')
    const res = await corsSafeHttp('https://api.tavily.com/search', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ api_key: config.tavilyApiKey, query, max_results: maxResults }),
      timeoutMs: 15000
    })
    if (!res.ok) throw new Error(`Tavily 请求失败: HTTP ${res.status}`)
    const json = JSON.parse(res.text) as { results?: Array<{ title?: string; url?: string; content?: string }> }
    citations = (json.results ?? [])
      .filter((r) => r.url?.startsWith('http'))
      .map((r) => ({ title: r.title || r.url!, url: r.url!, snippet: r.content ?? '' }))
  } else if (config.provider === 'searxng') {
    if (!config.searxngUrl) throw new Error('未配置 SearXNG 地址')
    let parsedSearx: URL
    try {
      parsedSearx = new URL(config.searxngUrl.trim())
    } catch {
      throw new Error('SearXNG 地址格式无效')
    }
    if (parsedSearx.protocol !== 'http:' && parsedSearx.protocol !== 'https:') {
      throw new Error('SearXNG 地址仅支持 http:// 或 https://')
    }
    const clean = parsedSearx.toString().replace(/\/+$/, '')
    const res = await corsSafeHttp(`${clean}/search?q=${encodeURIComponent(query)}&format=json`, { timeoutMs: 15000 })
    if (!res.ok) throw new Error(`SearXNG 请求失败: HTTP ${res.status}`)
    const json = JSON.parse(res.text) as { results?: Array<{ title?: string; url?: string; content?: string }> }
    citations = (json.results ?? [])
      .filter((r) => r.url?.startsWith('http'))
      .slice(0, maxResults)
      .map((r) => ({ title: r.title || r.url!, url: r.url!, snippet: r.content ?? '' }))
  } else if (config.provider === 'bing') {
    const res = await corsSafeHttp(`https://www.bing.com/search?q=${encodeURIComponent(query)}`, {
      headers: { 'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8' },
      timeoutMs: 12000
    })
    if (!res.ok) throw new Error(`Bing 请求失败: HTTP ${res.status}`)
    const $ = cheerio.load(res.text)
    $('li.b_algo').each((_, el) => {
      if (citations.length >= maxResults) return
      const a = $(el).find('h2 a').first()
      const href = a.attr('href') || ''
      const title = a.text().trim()
      const snippet = $(el).find('.b_caption p').first().text().trim()
      if (title && href.startsWith('http')) citations.push({ title, url: href, snippet })
    })
  } else {
    const res = await corsSafeHttp(`https://html.duckduckgo.com/html/?q=${encodeURIComponent(query)}`, {
      timeoutMs: 12000
    })
    if (res.ok) {
      const $ = cheerio.load(res.text)
      $('.result').each((_, el) => {
        if (citations.length >= maxResults) return
        const a = $(el).find('.result__a').first()
        let href = a.attr('href') || ''
        const m = href.match(/uddg=([^&]+)/)
        if (m) try { href = decodeURIComponent(m[1]) } catch { /* ignore */ }
        const title = a.text().trim()
        const snippet = $(el).find('.result__snippet').first().text().trim()
        if (title && href.startsWith('http')) citations.push({ title, url: href, snippet })
      })
    }
  }

  const enriched = await Promise.all(
    citations.map(async (item, idx) => {
      let detail = item.snippet || ''
      if (config.fetchPageContent && idx < 2) {
        try {
          const page = await fetchReadablePageMobile(item.url)
          if (page.text.length > detail.length) detail = page.text.slice(0, 2000)
        } catch {
          // keep snippet
        }
      }
      return `[${idx + 1}] 标题: ${item.title}\n来源: ${item.url}\n内容摘要: ${detail}`
    })
  )
  return { citations, contextText: enriched.join('\n\n') }
}

function buildWebDAVAuthHeader(config: WebDAVConfig): string {
  const bytes = new TextEncoder().encode(`${config.username}:${config.password}`)
  return `Basic ${uint8ToBase64(bytes)}`
}

function normalizeWebDAVTarget(config: WebDAVConfig): { base: string; url: string; remotePath: string } {
  const rawUrl = config.url?.trim()
  if (!rawUrl) throw new Error('请先填写 WebDAV 服务器地址')
  const parsed = new URL(rawUrl)
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('WebDAV 服务器地址仅支持 http:// 或 https://')
  }
  const raw = (config.remotePath || '/chatone-backup.zip').trim().replace(/\\/g, '/')
  const remotePath = raw.startsWith('/') ? raw : `/${raw}`
  if (remotePath === '/' || remotePath.endsWith('/')) {
    throw new Error('远端路径需包含备份文件名，例如 /ChatOne/chatone-backup.zip')
  }
  const segments = remotePath.split('/')
  for (const seg of segments) {
    let decoded = seg
    try {
      decoded = decodeURIComponent(seg)
    } catch {
      // keep raw segment
    }
    if (seg === '..' || seg === '.' || decoded === '..' || decoded === '.') {
      throw new Error('WebDAV 远端路径不允许包含 ".." 或 "." 路径段')
    }
  }
  const encodedPath = segments
    .map((seg) => (seg ? encodeURIComponent(seg) : ''))
    .join('/')
  const base = parsed.toString().replace(/\/+$/, '')
  return { base, url: `${base}${encodedPath}`, remotePath }
}

async function ensureWebDAVParentDirs(
  base: string,
  remotePath: string,
  authHeader: string
): Promise<void> {
  const parts = remotePath.split('/').filter(Boolean)
  if (parts.length <= 1) return
  let acc = ''
  for (let i = 0; i < parts.length - 1; i++) {
    acc += `/${encodeURIComponent(parts[i])}`
    const res = await corsSafeHttp(`${base}${acc}/`, {
      method: 'MKCOL',
      headers: { Authorization: authHeader },
      timeoutMs: 12000
    })
    if (res.status === 401 || res.status === 403) {
      throw new Error(`WebDAV 鉴权失败 (HTTP ${res.status})，请检查账号或应用专用密码`)
    }
    // 200, 201 created, 405 already exists, 301/302/409/403-by-proxy etc. proceed to PUT
  }
}

export async function backupWebDAVMobile(
  store: MobileStore,
  config: WebDAVConfig,
  includeSecrets = false
): Promise<{ ok: boolean; path: string }> {
  const { base, url, remotePath } = normalizeWebDAVTarget(config)
  const authHeader = buildWebDAVAuthHeader(config)
  await ensureWebDAVParentDirs(base, remotePath, authHeader)
  const zipBytes = await store.exportZipBytes(includeSecrets)
  const putRes = await corsSafeBinaryPut(url, zipBytes, {
    Authorization: authHeader,
    'Content-Type': 'application/zip'
  })
  if (!putRes.ok) throw new Error(`WebDAV 上传失败: HTTP ${putRes.status}`)
  const settings = store.getSnapshotSync(true).settings
  await store.saveSettings({ ...settings, webdav: { ...config, remotePath, lastBackupAt: Date.now() } })
  return { ok: true, path: remotePath }
}

export async function restoreWebDAVMobile(
  store: MobileStore,
  config: WebDAVConfig
): Promise<AppStateSnapshot> {
  const { url } = normalizeWebDAVTarget(config)
  const res = await corsSafeBinaryGet(url, { Authorization: buildWebDAVAuthHeader(config) })
  if (!res.ok) throw new Error(`WebDAV 下载失败: HTTP ${res.status}`)
  return store.importFromBytes(res.bytes)
}

export async function saveOrShareFileMobile(
  filename: string,
  content: string | Uint8Array,
  mimeType: string
): Promise<{ saved: boolean; path?: string }> {
  const cleaned = (filename || 'chatone-export.txt').replace(/[\\/:*?"<>|]/g, '_').replace(/^\.+/, '')
  const safeName = cleaned && cleaned !== '.' && cleaned !== '..' ? cleaned : 'chatone-export.txt'
  if (isNativeMobile()) {
    const exportDir = `exports/${randomId()}`
    const exportPath = `${exportDir}/${safeName}`
    const cleanupExport = (delayMs: number) => {
      const runCleanup = () => {
        void Filesystem.deleteFile({ path: exportPath, directory: Directory.Cache })
          .catch(() => {})
          .finally(() => {
            void Filesystem.rmdir({ path: exportDir, directory: Directory.Cache, recursive: true }).catch(() => {})
          })
      }
      if (delayMs <= 0) {
        runCleanup()
      } else {
        window.setTimeout(runCleanup, delayMs)
      }
    }

    const isBinary = content instanceof Uint8Array
    if (isBinary) {
      await Filesystem.writeFile({
        path: exportPath,
        data: uint8ToBase64(content),
        directory: Directory.Cache,
        recursive: true
      })
    } else {
      await Filesystem.writeFile({
        path: exportPath,
        data: content,
        directory: Directory.Cache,
        encoding: Encoding.UTF8,
        recursive: true
      })
    }
    const uriRes = await Filesystem.getUri({ path: exportPath, directory: Directory.Cache })
    try {
      await Share.share({ title: safeName, url: uriRes.uri, dialogTitle: `导出 ${safeName}` })
      cleanupExport(EXPORT_CLEANUP_DELAY_MS)
      return { saved: true, path: uriRes.uri }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      if (msg.toLowerCase().includes('cancel')) {
        cleanupExport(0)
        return { saved: false }
      }
      cleanupExport(0)
      throw err
    }
  }

  const ab =
    content instanceof Uint8Array
      ? (content.buffer.slice(content.byteOffset, content.byteOffset + content.byteLength) as ArrayBuffer)
      : content
  const blob = new Blob([ab], { type: mimeType })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = safeName
  document.body.appendChild(a)
  a.click()
  document.body.removeChild(a)
  window.setTimeout(() => URL.revokeObjectURL(url), 1000)
  return { saved: true, path: safeName }
}

export class MobileMCPManager {
  private servers = new Map<string, { config: MCPServerConfig; postUrl: string; sessionId?: string; tools: MCPToolInfo[] }>()
  private statuses = new Map<string, MCPServerStatus>()
  private listeners = new Set<(statuses: MCPServerStatus[]) => void>()

  onStatusChange(listener: (statuses: MCPServerStatus[]) => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  private emit() {
    const list = Array.from(this.statuses.values())
    for (const fn of this.listeners) fn(list)
  }

  getStatuses(): MCPServerStatus[] {
    return Array.from(this.statuses.values())
  }

  getEnabledTools(serverIds: string[]): Array<{ serverId: string; serverName: string; tool: MCPToolInfo }> {
    const out: Array<{ serverId: string; serverName: string; tool: MCPToolInfo }> = []
    for (const id of serverIds) {
      const entry = this.servers.get(id)
      if (!entry) continue
      for (const tool of entry.tools) {
        out.push({ serverId: id, serverName: entry.config.name, tool })
      }
    }
    return out
  }

  private async rpcCall(
    url: string,
    headers: Record<string, string>,
    method: string,
    params: Record<string, unknown>,
    sessionId?: string,
    signal?: AbortSignal
  ): Promise<{ result: unknown; sessionId?: string }> {
    const res = await corsSafeHttp(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
        ...(sessionId ? { 'mcp-session-id': sessionId } : {}),
        ...headers
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: Date.now(), method, params }),
      timeoutMs: 20000,
      signal
    })
    if (!res.ok) throw new Error(`MCP 请求失败 HTTP ${res.status}: ${res.text.slice(0, 180)}`)
    const nextSession = res.headers['mcp-session-id'] || sessionId
    const ct = res.headers['content-type'] || ''
    let payloadText = res.text.trim()
    if (ct.includes('text/event-stream') || payloadText.startsWith('data:') || payloadText.startsWith('event:')) {
      const dataLines = payloadText
        .split(/\r?\n/)
        .filter((l) => l.startsWith('data:'))
        .map((l) => l.slice(5).trimStart())
      payloadText = dataLines[dataLines.length - 1] || '{}'
    }
    const json = JSON.parse(payloadText) as { result?: unknown; error?: { message?: string } }
    if (json.error) throw new Error(json.error.message || 'MCP RPC 错误')
    return { result: json.result, sessionId: nextSession }
  }

  async connectServer(config: MCPServerConfig): Promise<MCPServerStatus> {
    if (config.transport === 'stdio') {
      const status: MCPServerStatus = {
        id: config.id,
        connected: false,
        error: '本地 stdio MCP 仅支持桌面端，移动端请使用 SSE 或 Streamable HTTP 远程服务',
        tools: []
      }
      this.statuses.set(config.id, status)
      this.emit()
      return status
    }
    if (!config.url?.trim()) {
      const status: MCPServerStatus = { id: config.id, connected: false, error: '缺少服务器 URL', tools: [] }
      this.statuses.set(config.id, status)
      this.emit()
      return status
    }

    try {
      const postUrl = config.url.trim()
      const headers = config.headers ?? {}
      const init = await this.rpcCall(postUrl, headers, 'initialize', {
        protocolVersion: '2024-11-05',
        capabilities: {},
        clientInfo: { name: 'ChatOne-Mobile', version: '1.0.0' }
      })
      // Best-effort MCP notifications/initialized handshake
      await corsSafeHttp(postUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json, text/event-stream',
          ...(init.sessionId ? { 'mcp-session-id': init.sessionId } : {}),
          ...headers
        },
        body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }),
        timeoutMs: 8000
      }).catch(() => {})

      const listed = await this.rpcCall(postUrl, headers, 'tools/list', {}, init.sessionId)
      const tools = ((listed.result as { tools?: MCPToolInfo[] } | undefined)?.tools ?? []).map((t) => ({
        name: t.name,
        description: t.description,
        inputSchema: t.inputSchema
      }))
      this.servers.set(config.id, { config, postUrl, sessionId: init.sessionId, tools })
      const status: MCPServerStatus = { id: config.id, connected: true, tools }
      this.statuses.set(config.id, status)
      this.emit()
      return status
    } catch (err) {
      const status: MCPServerStatus = {
        id: config.id,
        connected: false,
        error: err instanceof Error ? err.message : String(err),
        tools: []
      }
      this.statuses.set(config.id, status)
      this.emit()
      return status
    }
  }

  async disconnectServer(serverId: string): Promise<void> {
    this.servers.delete(serverId)
    this.statuses.set(serverId, { id: serverId, connected: false, tools: [] })
    this.emit()
  }

  async callTool(
    serverId: string,
    toolName: string,
    args: Record<string, unknown>,
    signal?: AbortSignal
  ): Promise<string> {
    const entry = this.servers.get(serverId)
    if (!entry) throw new Error('MCP 服务器未连接')
    const res = await this.rpcCall(
      entry.postUrl,
      entry.config.headers ?? {},
      'tools/call',
      { name: toolName, arguments: args },
      entry.sessionId,
      signal
    )
    const obj = res.result as { content?: Array<{ type?: string; text?: string }> } | undefined
    if (Array.isArray(obj?.content)) {
      return obj.content
        .map((c) => (c.type === 'text' && c.text ? c.text : JSON.stringify(c)))
        .join('\n')
    }
    return JSON.stringify(res.result ?? {})
  }
}
