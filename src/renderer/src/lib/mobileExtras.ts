import * as cheerio from 'cheerio'
import JSZip from 'jszip'
import mammoth from 'mammoth'
import * as XLSX from 'xlsx'
import { Directory, Encoding, Filesystem } from '@capacitor/filesystem'
import { Share } from '@capacitor/share'
import { isDisallowedMirrorHost } from '@shared/updater'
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
const MAX_FILE_BYTES = 25 * 1024 * 1024 // 25 MB
const MAX_OFFICE_ZIP_ENTRIES = 2000
const MAX_OFFICE_ENTRY_BYTES = 30 * 1024 * 1024 // 30 MB
const MAX_OFFICE_TOTAL_BYTES = 80 * 1024 * 1024 // 80 MB
const MAX_XLSX_ROWS = 2000
const MAX_XLSX_COLS = 100
const MAX_PDF_PAGES = 200
const EMBED_BATCH_SIZE = 32

interface JSZipStreamHelper {
  on(event: 'data', listener: (chunk: Uint8Array) => void): JSZipStreamHelper
  on(event: 'error', listener: (err: Error) => void): JSZipStreamHelper
  on(event: 'end', listener: () => void): JSZipStreamHelper
  pause(): void
  resume(): void
}

async function precheckOfficeZip(bytes: Uint8Array, label: string): Promise<void> {
  if (bytes.byteLength < 4 || bytes[0] !== 0x50 || bytes[1] !== 0x4b) {
    return
  }
  const zip = await JSZip.loadAsync(bytes)
  const entries = Object.values(zip.files)
  if (entries.length > MAX_OFFICE_ZIP_ENTRIES) {
    throw new Error(`${label} 文件包含过多条目（超过 ${MAX_OFFICE_ZIP_ENTRIES} 个），已拒绝解析`)
  }
  let declaredTotal = 0
  for (const entry of entries) {
    const size = (entry as { _data?: { uncompressedSize?: number } })._data?.uncompressedSize
    if (typeof size === 'number' && size > 0) {
      if (size > MAX_OFFICE_ENTRY_BYTES) {
        throw new Error(`${label} 文件单个解压条目超过 30MB 限制，已拒绝解析`)
      }
      declaredTotal += size
      if (declaredTotal > MAX_OFFICE_TOTAL_BYTES) {
        throw new Error(`${label} 文件解压总大小超过 80MB 限制，已拒绝解析`)
      }
    }
  }
  // Stream-verify actual uncompressed sizes in case ZIP headers spoof uncompressedSize
  let actualTotal = 0
  for (const entry of entries) {
    if (entry.dir) continue
    const streamFactory = (entry as unknown as { internalStream?: (type: 'uint8array') => JSZipStreamHelper })
      .internalStream
    if (typeof streamFactory !== 'function') continue
    const entryBytes = await new Promise<number>((resolve, reject) => {
      let count = 0
      let settled = false
      const stream = streamFactory.call(entry, 'uint8array')
      stream
        .on('data', (chunk: Uint8Array) => {
          if (settled) return
          count += chunk.byteLength
          if (count > MAX_OFFICE_ENTRY_BYTES || actualTotal + count > MAX_OFFICE_TOTAL_BYTES) {
            settled = true
            stream.pause()
            reject(new Error(`${label} 文件解压体积异常，已拒绝解析`))
          }
        })
        .on('error', (err: Error) => {
          if (settled) return
          settled = true
          reject(err)
        })
        .on('end', () => {
          if (settled) return
          settled = true
          resolve(count)
        })
      stream.resume()
    })
    actualTotal += entryBytes
  }
}

function clampSheetRange(sheet: XLSX.WorkSheet): void {
  const ref = sheet['!ref']
  if (typeof ref !== 'string' || !ref) return
  try {
    const range = XLSX.utils.decode_range(ref)
    let changed = false
    if (range.e.r - range.s.r + 1 > MAX_XLSX_ROWS) {
      range.e.r = range.s.r + MAX_XLSX_ROWS - 1
      changed = true
    }
    if (range.e.c - range.s.c + 1 > MAX_XLSX_COLS) {
      range.e.c = range.s.c + MAX_XLSX_COLS - 1
      changed = true
    }
    if (changed) {
      sheet['!ref'] = XLSX.utils.encode_range(range)
    }
  } catch {
    // ignore invalid sheet ref
  }
}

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
    await precheckOfficeZip(bytes, 'DOCX')
    const res = await mammoth.extractRawText({ arrayBuffer: ab })
    return res.value.trim()
  }
  if (lower.endsWith('.xlsx') || lower.endsWith('.xls')) {
    await precheckOfficeZip(bytes, 'XLSX')
    const wb = XLSX.read(bytes, { type: 'array', sheetRows: MAX_XLSX_ROWS })
    const out: string[] = []
    for (const sheetName of wb.SheetNames) {
      const sheet = wb.Sheets[sheetName]
      if (!sheet) continue
      clampSheetRange(sheet)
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
      const task = pdfjs.getDocument({ data: bytes, disableFontFace: true, isEvalSupported: false })
      const doc = await task.promise
      const pages: string[] = []
      try {
        const maxPages = Math.min(doc.numPages, MAX_PDF_PAGES)
        for (let i = 1; i <= maxPages; i++) {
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
        if (doc.numPages > MAX_PDF_PAGES) {
          pages.push(`...(共 ${doc.numPages} 页，仅解析前 ${MAX_PDF_PAGES} 页)`)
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
  if (file.size > MAX_FILE_BYTES) {
    throw new Error(`文件 "${file.name}" 超过 25MB 限制`)
  }
  const lowerMime = (file.type || '').toLowerCase()
  const isSvg = lowerMime === 'image/svg+xml' || /\.svgz?$/i.test(file.name)
  const isRasterImage =
    !isSvg &&
    (lowerMime.startsWith('image/') || /\.(png|jpe?g|webp|gif|bmp)$/i.test(file.name))
  if (isRasterImage) {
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
  if (bytes.byteLength > MAX_FILE_BYTES) {
    throw new Error(`文件 "${file.name}" 超过 25MB 限制`)
  }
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
    const av = a[i]
    const bv = b[i]
    if (!Number.isFinite(av) || !Number.isFinite(bv)) return 0
    dot += av * bv
    na += av * av
    nb += bv * bv
  }
  const d = Math.sqrt(na) * Math.sqrt(nb)
  if (!Number.isFinite(d) || d <= 0) return 0
  const sim = dot / d
  return Number.isFinite(sim) ? sim : 0
}

function resolveOpenAIEmbeddingsUrl(base: string): string {
  const clean = base.trim().replace(/\/+$/, '')
  if (clean.endsWith('/embeddings')) return clean
  if (clean.endsWith('/v1')) return `${clean}/embeddings`
  if (/\/v\d+(?:alpha|beta)?$/i.test(clean)) return `${clean}/embeddings`
  return `${clean}/v1/embeddings`
}

async function embedBatchMobile(
  texts: string[],
  provider: ProviderConfig,
  modelId: string,
  signal?: AbortSignal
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
      timeoutMs: 30000,
      signal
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
      timeoutMs: 30000,
      signal
    })
    if (res.ok) {
      const json = JSON.parse(res.text) as { embeddings?: number[][] }
      if (Array.isArray(json.embeddings)) return json.embeddings
    }
    // Fallback for older Ollama versions exposing only /api/embeddings
    if (res.status === 404 || res.status === 405 || !res.ok) {
      const legacyResults: number[][] = []
      for (const prompt of texts) {
        const legacyRes = await corsSafeHttp(`${base}/api/embeddings`, {
          method: 'POST',
          headers,
          body: JSON.stringify({ model: modelId, prompt }),
          timeoutMs: 30000,
          signal
        })
        if (!legacyRes.ok) {
          throw new Error(`Ollama Embedding 失败 HTTP ${res.status} / fallback HTTP ${legacyRes.status}`)
        }
        const legacyJson = JSON.parse(legacyRes.text) as { embedding?: number[] }
        if (!Array.isArray(legacyJson.embedding)) {
          throw new Error('Ollama /api/embeddings 返回格式无效')
        }
        legacyResults.push(legacyJson.embedding)
      }
      return legacyResults
    }
    throw new Error(`Ollama Embedding 失败 HTTP ${res.status}`)
  }

  const url = resolveOpenAIEmbeddingsUrl(base)
  const res = await corsSafeHttp(url, {
    method: 'POST',
    headers,
    body: JSON.stringify({ model: modelId, input: texts }),
    timeoutMs: 30000,
    signal
  })
  if (!res.ok) throw new Error(`Embedding 请求失败 HTTP ${res.status}`)
  const json = JSON.parse(res.text) as { data?: Array<{ index: number; embedding: number[] }> }
  return [...(json.data ?? [])].sort((a, b) => a.index - b.index).map((i) => i.embedding)
}

async function embedTextsMobile(
  texts: string[],
  provider: ProviderConfig,
  modelId: string,
  signal?: AbortSignal
): Promise<number[][]> {
  const out: number[][] = []
  for (let i = 0; i < texts.length; i += EMBED_BATCH_SIZE) {
    const batch = texts.slice(i, i + EMBED_BATCH_SIZE)
    const vecs = await embedBatchMobile(batch, provider, modelId, signal)
    out.push(...vecs)
  }
  return out
}

const kbIngestQueues = new Map<string, Promise<unknown>>()

export async function ingestTextIntoKBMobile(
  store: MobileStore,
  kbId: string,
  params: { name: string; sourceType: 'file' | 'url' | 'note'; mimeType?: string; text: string }
): Promise<KnowledgeBase> {
  const prev = kbIngestQueues.get(kbId) ?? Promise.resolve()
  const task = prev
    .catch(() => {})
    .then(async (): Promise<KnowledgeBase> => {
      const snap = await store.ensureLoaded()
      const kb = snap.knowledgeBases.find((k) => k.id === kbId)
      if (!kb) throw new Error(`知识库不存在: ${kbId}`)
      const cleanText = params.text.trim()
      if (!cleanText) throw new Error('文档内容为空，无法建立索引')
      const pieces = chunkTextMobile(cleanText, kb.chunkSize, kb.chunkOverlap)
      if (pieces.length === 0) throw new Error('文档切片为空')

      let embeddings: number[][] | undefined
      if (kb.embeddingProviderId && kb.embeddingModelId) {
        const prov = snap.providers.find((p) => p.id === kb.embeddingProviderId && p.enabled)
        if (prov) {
          try {
            embeddings = await embedTextsMobile(pieces, prov, kb.embeddingModelId)
          } catch (err) {
            console.warn(
              `[MobileKB] Embedding generation failed for KB "${kb.name}", falling back to BM25:`,
              err
            )
            embeddings = undefined
          }
        }
      }

      // Re-read knowledge bases after async embedding so concurrent mutations/deletions are respected
      const latestSnap = await store.ensureLoaded()
      const latestIdx = latestSnap.knowledgeBases.findIndex((k) => k.id === kbId)
      if (latestIdx < 0) {
        throw new Error(`知识库已被删除: ${kbId}`)
      }
      const latestKb = latestSnap.knowledgeBases[latestIdx]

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
        ...(Array.isArray(embeddings?.[i]) && embeddings[i].length > 0
          ? { embedding: embeddings[i] }
          : {})
      }))

      const updated: KnowledgeBase = {
        ...latestKb,
        documents: [...latestKb.documents, doc],
        chunks: [...latestKb.chunks, ...newChunks],
        updatedAt: Date.now()
      }
      const nextList = [...latestSnap.knowledgeBases]
      nextList[latestIdx] = updated
      await store.saveKnowledgeBases(nextList)
      return updated
    })

  kbIngestQueues.set(kbId, task)
  return task.finally(() => {
    if (kbIngestQueues.get(kbId) === task) {
      kbIngestQueues.delete(kbId)
    }
  })
}

const MAX_FETCH_PAGE_BYTES = 2 * 1024 * 1024 // 2 MB
const EXPORT_CLEANUP_DELAY_MS = 60 * 1000

function isPrivateOrMetadataHost(hostname: string): boolean {
  const host = hostname.trim().toLowerCase().replace(/^\[|\]$/g, '').replace(/\.+$/, '')
  if (!host) return true
  if (
    host.endsWith('.local') ||
    host === 'metadata.google.internal' ||
    host === 'metadata.goog' ||
    host === '0:0:0:0:0:0:0:1' ||
    host === '0:0:0:0:0:0:0:0'
  ) {
    return true
  }
  return isDisallowedMirrorHost(host)
}

function isAllowedReadableContentType(contentType: string): boolean {
  const mime = contentType.split(';')[0].trim().toLowerCase()
  if (!mime) return false
  if (
    mime === 'text/html' ||
    mime === 'text/plain' ||
    mime === 'text/markdown' ||
    mime === 'text/csv' ||
    mime === 'text/xml' ||
    mime === 'application/xhtml+xml' ||
    mime === 'application/json' ||
    mime === 'application/xml'
  ) {
    return true
  }
  return mime.endsWith('+json') || mime.endsWith('+xml')
}

export async function fetchReadablePageMobile(
  url: string,
  signal?: AbortSignal
): Promise<{ title: string; text: string }> {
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
    maxResponseBytes: MAX_FETCH_PAGE_BYTES,
    blockPrivateNetwork: true,
    signal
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
  topK = 6,
  signal?: AbortSignal
): Promise<KBSearchHit[]> {
  if (!kbIds.length || !query.trim()) return []
  const snap = await store.ensureLoaded()
  const targetKBs = snap.knowledgeBases.filter((k) => kbIds.includes(k.id))
  const allHits: KBSearchHit[] = []

  for (const kb of targetKBs) {
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError')
    if (!kb.chunks.length) continue
    const bm25 = computeBM25Scores(query, kb.chunks.map((c) => c.content))
    const maxBm25 = Math.max(0.0001, ...bm25)
    let qVec: number[] | null = null
    if (kb.embeddingProviderId && kb.embeddingModelId && kb.chunks.some((c) => c.embedding?.length)) {
      const prov = snap.providers.find((p) => p.id === kb.embeddingProviderId && p.enabled)
      if (prov) {
        try {
          const vecs = await embedTextsMobile([query], prov, kb.embeddingModelId, signal)
          if (vecs[0]?.length) qVec = vecs[0]
        } catch (err) {
          if (signal?.aborted) throw err
          qVec = null
        }
      }
    }
    kb.chunks.forEach((chunk, idx) => {
      const bNorm = bm25[idx] / maxBm25
      const hasMatchingVec = Boolean(qVec && chunk.embedding && chunk.embedding.length === qVec.length)
      const vScore = hasMatchingVec ? Math.max(0, cosineSim(qVec!, chunk.embedding!)) : 0
      const score = hasMatchingVec ? 0.35 * bNorm + 0.65 * vScore : bNorm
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

function decodeBingRedirectUrl(rawHref: string): string {
  try {
    const parsed = new URL(rawHref)
    if (parsed.hostname.endsWith('bing.com') && parsed.pathname.startsWith('/ck/a')) {
      const u = parsed.searchParams.get('u')
      if (u && u.startsWith('a1')) {
        const b64url = u.slice(2)
        const b64 = b64url.replace(/-/g, '+').replace(/_/g, '/')
        const padded = b64 + '='.repeat((4 - (b64.length % 4)) % 4)
        const decodedBytes = base64ToUint8(padded)
        const target = new TextDecoder('utf-8').decode(decodedBytes)
        if (target.startsWith('http://') || target.startsWith('https://')) {
          return target
        }
      }
    }
  } catch {
    // keep raw href
  }
  return rawHref
}

async function runBingSearchMobile(
  query: string,
  maxResults: number,
  signal?: AbortSignal
): Promise<SearchCitation[]> {
  const res = await corsSafeHttp(`https://www.bing.com/search?q=${encodeURIComponent(query)}`, {
    headers: { 'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8' },
    timeoutMs: 12000,
    signal
  })
  if (!res.ok) throw new Error(`Bing 请求失败: HTTP ${res.status}`)
  const $ = cheerio.load(res.text)
  const citations: SearchCitation[] = []
  $('li.b_algo').each((_, el) => {
    if (citations.length >= maxResults) return
    const a = $(el).find('h2 a').first()
    const rawHref = a.attr('href') || ''
    const href = decodeBingRedirectUrl(rawHref)
    const title = a.text().trim()
    const snippet = $(el).find('.b_caption p').first().text().trim()
    if (title && href.startsWith('http')) citations.push({ title, url: href, snippet })
  })
  return citations
}

export async function executeWebSearchMobile(
  query: string,
  config: WebSearchConfig,
  signal?: AbortSignal
): Promise<{ citations: SearchCitation[]; contextText: string }> {
  const maxResults = Math.max(1, Math.min(10, Number(config.maxResults) || 5))
  let citations: SearchCitation[] = []

  if (config.provider === 'tavily') {
    if (!config.tavilyApiKey) throw new Error('未配置 Tavily API Key')
    const res = await corsSafeHttp('https://api.tavily.com/search', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ api_key: config.tavilyApiKey, query, max_results: maxResults }),
      timeoutMs: 15000,
      signal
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
    const res = await corsSafeHttp(`${clean}/search?q=${encodeURIComponent(query)}&format=json`, {
      timeoutMs: 15000,
      signal
    })
    if (!res.ok) throw new Error(`SearXNG 请求失败: HTTP ${res.status}`)
    const json = JSON.parse(res.text) as { results?: Array<{ title?: string; url?: string; content?: string }> }
    citations = (json.results ?? [])
      .filter((r) => r.url?.startsWith('http'))
      .slice(0, maxResults)
      .map((r) => ({ title: r.title || r.url!, url: r.url!, snippet: r.content ?? '' }))
  } else if (config.provider === 'bing') {
    citations = await runBingSearchMobile(query, maxResults, signal)
  } else {
    let ddgErr: unknown = null
    try {
      const res = await corsSafeHttp(`https://html.duckduckgo.com/html/?q=${encodeURIComponent(query)}`, {
        timeoutMs: 12000,
        signal
      })
      if (!res.ok) {
        throw new Error(`DuckDuckGo 请求失败: HTTP ${res.status}`)
      }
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
    } catch (err) {
      if (signal?.aborted) throw err
      ddgErr = err
    }
    if (citations.length === 0) {
      try {
        citations = await runBingSearchMobile(query, maxResults, signal)
      } catch (bingErr) {
        if (signal?.aborted) throw bingErr
        if (ddgErr) throw ddgErr
        throw bingErr
      }
    }
  }

  const enriched = await Promise.all(
    citations.map(async (item, idx) => {
      let detail = item.snippet || ''
      if (config.fetchPageContent && idx < 2) {
        try {
          const page = await fetchReadablePageMobile(item.url, signal)
          if (page.text.length > detail.length) detail = page.text.slice(0, 2000)
        } catch (err) {
          if (signal?.aborted) throw err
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

function normalizeWebDAVTarget(config: WebDAVConfig): {
  base: string
  url: string
  remotePath: string
  encodedSegments: string[]
} {
  const rawUrl = config.url?.trim()
  if (!rawUrl) throw new Error('请先填写 WebDAV 服务器地址')
  const parsed = new URL(rawUrl)
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('WebDAV 服务器地址仅支持 http:// 或 https://')
  }
  if (parsed.search || parsed.hash) {
    throw new Error('WebDAV 服务器地址不允许包含查询参数或锚点')
  }
  const raw = (config.remotePath || '/chatone-backup.zip').trim().replace(/\\/g, '/')
  const remotePath = raw.startsWith('/') ? raw : `/${raw}`
  if (remotePath === '/' || remotePath.endsWith('/')) {
    throw new Error('远端路径需包含备份文件名，例如 /ChatOne/chatone-backup.zip')
  }
  const segments = remotePath.split('/')
  const encodedSegments: string[] = []
  for (const seg of segments) {
    if (!seg) continue
    let decoded = seg
    try {
      decoded = decodeURIComponent(seg)
    } catch {
      throw new Error('WebDAV 远端路径包含无效的百分号编码')
    }
    if (
      seg === '..' ||
      seg === '.' ||
      decoded === '..' ||
      decoded === '.' ||
      decoded.includes('/') ||
      decoded.includes('\\')
    ) {
      throw new Error('WebDAV 远端路径不允许包含非法跳转字符')
    }
    encodedSegments.push(encodeURIComponent(decoded))
  }
  if (encodedSegments.length === 0) {
    throw new Error('远端路径需包含备份文件名，例如 /ChatOne/chatone-backup.zip')
  }
  const basePath = parsed.pathname.replace(/\/+$/, '')
  const base = `${parsed.origin}${basePath}`
  const encodedPath = `/${encodedSegments.join('/')}`
  return { base, url: `${base}${encodedPath}`, remotePath, encodedSegments }
}

async function ensureWebDAVParentDirs(
  base: string,
  encodedSegments: string[],
  authHeader: string,
  signal?: AbortSignal
): Promise<void> {
  if (encodedSegments.length <= 1) return
  let acc = ''
  for (let i = 0; i < encodedSegments.length - 1; i++) {
    acc += `/${encodedSegments[i]}`
    const res = await corsSafeHttp(`${base}${acc}/`, {
      method: 'MKCOL',
      headers: { Authorization: authHeader },
      timeoutMs: 12000,
      signal
    })
    if (res.status === 401) {
      throw new Error(`WebDAV 鉴权失败 (HTTP ${res.status})，请检查账号或应用专用密码`)
    }
    // 200, 201 created, 405 already exists, 301/302/409/403-by-proxy etc. proceed to PUT
  }
}

export async function backupWebDAVMobile(
  store: MobileStore,
  config: WebDAVConfig,
  includeSecrets = false,
  signal?: AbortSignal
): Promise<{ ok: boolean; path: string }> {
  const { base, url, remotePath, encodedSegments } = normalizeWebDAVTarget(config)
  const authHeader = buildWebDAVAuthHeader(config)
  await ensureWebDAVParentDirs(base, encodedSegments, authHeader, signal)
  const zipBytes = await store.exportZipBytes(includeSecrets)
  const putRes = await corsSafeBinaryPut(
    url,
    zipBytes,
    {
      Authorization: authHeader,
      'Content-Type': 'application/zip'
    },
    30000,
    signal
  )
  if (!putRes.ok) throw new Error(`WebDAV 上传失败: HTTP ${putRes.status}`)
  const settings = store.getSnapshotSync(true).settings
  await store.saveSettings({ ...settings, webdav: { ...config, remotePath, lastBackupAt: Date.now() } })
  return { ok: true, path: remotePath }
}

export async function restoreWebDAVMobile(
  store: MobileStore,
  config: WebDAVConfig,
  signal?: AbortSignal
): Promise<AppStateSnapshot> {
  const { url } = normalizeWebDAVTarget(config)
  const res = await corsSafeBinaryGet(
    url,
    { Authorization: buildWebDAVAuthHeader(config) },
    30000,
    undefined,
    signal
  )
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
  private serverLocks = new Map<string, Promise<unknown>>()
  private serverGenerations = new Map<string, number>()
  private nextRpcId = 1

  onStatusChange(listener: (statuses: MCPServerStatus[]) => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  private emit() {
    const list = Array.from(this.statuses.values())
    for (const fn of this.listeners) fn(list)
  }

  private withServerLock<T>(serverId: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.serverLocks.get(serverId) ?? Promise.resolve()
    const next = prev.catch(() => {}).then(fn)
    this.serverLocks.set(serverId, next)
    return next.finally(() => {
      if (this.serverLocks.get(serverId) === next) {
        this.serverLocks.delete(serverId)
      }
    })
  }

  private bumpGeneration(serverId: string): number {
    const gen = (this.serverGenerations.get(serverId) ?? 0) + 1
    this.serverGenerations.set(serverId, gen)
    return gen
  }

  getStatuses(): MCPServerStatus[] {
    return Array.from(this.statuses.values())
  }

  getEnabledTools(serverIds: string[]): Array<{ serverId: string; serverName: string; tool: MCPToolInfo }> {
    const out: Array<{ serverId: string; serverName: string; tool: MCPToolInfo }> = []
    for (const id of serverIds) {
      const entry = this.servers.get(id)
      if (!entry || !entry.config.enabled) continue
      for (const tool of entry.tools) {
        out.push({ serverId: id, serverName: entry.config.name, tool })
      }
    }
    return out
  }

  async syncServerConfigs(configs: MCPServerConfig[]): Promise<void> {
    const byId = new Map(configs.map((c) => [c.id, c]))
    const activeIds = new Set<string>([
      ...Array.from(this.servers.keys()),
      ...Array.from(this.statuses.keys())
    ])
    for (const id of activeIds) {
      const cfg = byId.get(id)
      if (!cfg || !cfg.enabled) {
        await this.disconnectServer(id)
        continue
      }
      const existing = this.servers.get(id)
      if (existing) {
        const changed =
          existing.config.transport !== cfg.transport ||
          existing.config.url !== cfg.url ||
          JSON.stringify(existing.config.headers ?? {}) !== JSON.stringify(cfg.headers ?? {})
        if (changed) {
          await this.disconnectServer(id)
        } else {
          existing.config = { ...cfg }
        }
      }
    }
  }

  private parseSseRpcPayload(raw: string): string {
    const events = raw.split(/\r?\n\r?\n/)
    let lastPayload = ''
    for (const block of events) {
      const dataLines: string[] = []
      for (const line of block.split(/\r?\n/)) {
        if (line.startsWith('data:')) {
          dataLines.push(line.slice(5).trimStart())
        }
      }
      if (dataLines.length > 0) {
        lastPayload = dataLines.join('\n')
      }
    }
    return lastPayload || '{}'
  }

  private async rpcCall(
    url: string,
    headers: Record<string, string>,
    method: string,
    params: Record<string, unknown>,
    sessionId?: string,
    signal?: AbortSignal
  ): Promise<{ result: unknown; sessionId?: string }> {
    const id = this.nextRpcId++
    const res = await corsSafeHttp(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
        ...(sessionId ? { 'mcp-session-id': sessionId } : {}),
        ...headers
      },
      body: JSON.stringify({ jsonrpc: '2.0', id, method, params }),
      timeoutMs: 20000,
      signal
    })
    if (!res.ok) throw new Error(`MCP 请求失败 HTTP ${res.status}: ${res.text.slice(0, 180)}`)
    const nextSession = res.headers['mcp-session-id'] || sessionId
    const ct = res.headers['content-type'] || ''
    let payloadText = res.text.trim()
    if (ct.includes('text/event-stream') || payloadText.startsWith('data:') || payloadText.startsWith('event:')) {
      payloadText = this.parseSseRpcPayload(payloadText)
    }
    const json = JSON.parse(payloadText) as { result?: unknown; error?: { message?: string } }
    if (json.error) throw new Error(json.error.message || 'MCP RPC 错误')
    return { result: json.result, sessionId: nextSession }
  }

  async connectServer(config: MCPServerConfig): Promise<MCPServerStatus> {
    const gen = this.bumpGeneration(config.id)
    return this.withServerLock(config.id, async () => {
      if (this.serverGenerations.get(config.id) !== gen) {
        return this.statuses.get(config.id) ?? { id: config.id, connected: false, tools: [] }
      }
      if (config.transport === 'stdio') {
        this.servers.delete(config.id)
        const status: MCPServerStatus = {
          id: config.id,
          connected: false,
          error: '本地 stdio MCP 仅支持桌面端，移动端请使用 Streamable HTTP 远程服务',
          tools: []
        }
        this.statuses.set(config.id, status)
        this.emit()
        return status
      }
      if (config.transport === 'sse') {
        this.servers.delete(config.id)
        const status: MCPServerStatus = {
          id: config.id,
          connected: false,
          error: '移动端/Web 端仅支持 Streamable HTTP（POST JSON-RPC / SSE 响应）MCP 服务，暂不支持传统 GET SSE 握手协议',
          tools: []
        }
        this.statuses.set(config.id, status)
        this.emit()
        return status
      }
      if (!config.url?.trim()) {
        this.servers.delete(config.id)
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
        if (this.serverGenerations.get(config.id) !== gen) {
          return this.statuses.get(config.id) ?? { id: config.id, connected: false, tools: [] }
        }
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
        if (this.serverGenerations.get(config.id) !== gen) {
          return this.statuses.get(config.id) ?? { id: config.id, connected: false, tools: [] }
        }
        const tools = ((listed.result as { tools?: MCPToolInfo[] } | undefined)?.tools ?? []).map((t) => ({
          name: t.name,
          description: t.description,
          inputSchema: t.inputSchema
        }))
        this.servers.set(config.id, { config: { ...config }, postUrl, sessionId: init.sessionId, tools })
        const status: MCPServerStatus = { id: config.id, connected: true, tools }
        this.statuses.set(config.id, status)
        this.emit()
        return status
      } catch (err) {
        if (this.serverGenerations.get(config.id) !== gen) {
          return this.statuses.get(config.id) ?? { id: config.id, connected: false, tools: [] }
        }
        this.servers.delete(config.id)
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
    })
  }

  async disconnectServer(serverId: string): Promise<void> {
    this.bumpGeneration(serverId)
    return this.withServerLock(serverId, async () => {
      this.servers.delete(serverId)
      this.statuses.set(serverId, { id: serverId, connected: false, tools: [] })
      this.emit()
    })
  }

  async callTool(
    serverId: string,
    toolName: string,
    args: Record<string, unknown>,
    signal?: AbortSignal
  ): Promise<string> {
    const entry = this.servers.get(serverId)
    if (!entry || !entry.config.enabled) throw new Error('MCP 服务器未连接')
    const res = await this.rpcCall(
      entry.postUrl,
      entry.config.headers ?? {},
      'tools/call',
      { name: toolName, arguments: args },
      entry.sessionId,
      signal
    )
    const obj = res.result as
      | { isError?: boolean; content?: Array<{ type?: string; text?: string }> }
      | undefined
    const text = Array.isArray(obj?.content)
      ? obj.content
          .map((c) => (c.type === 'text' && c.text ? c.text : JSON.stringify(c)))
          .join('\n')
      : JSON.stringify(res.result ?? {})
    if (obj?.isError) {
      throw new Error(text || `MCP 工具 ${toolName} 执行失败`)
    }
    return text
  }
}
