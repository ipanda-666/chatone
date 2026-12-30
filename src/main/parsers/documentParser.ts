import { randomUUID } from 'node:crypto'
import { lookup } from 'node:dns/promises'
import { readFile, stat } from 'node:fs/promises'
import { isIP } from 'node:net'
import { basename, dirname, extname, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import * as cheerio from 'cheerio'
import JSZip from 'jszip'
import mammoth from 'mammoth'
import {
  Agent,
  EnvHttpProxyAgent,
  ProxyAgent,
  fetch as undiciFetch,
  getGlobalDispatcher,
  type Response as UndiciResponse
} from 'undici'
import * as XLSX from 'xlsx'
import type { Attachment } from '@shared/types'

const IMAGE_EXTS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif', '.bmp'])
const BINARY_REJECT_EXTS = new Set([
  '.exe',
  '.dll',
  '.so',
  '.dylib',
  '.zip',
  '.7z',
  '.rar',
  '.tar',
  '.gz',
  '.iso',
  '.dmg',
  '.pkg',
  '.msi',
  '.deb',
  '.appimage',
  '.bin'
])
const MAX_FILE_BYTES = 25 * 1024 * 1024 // 25 MB
const MAX_WEBPAGE_BYTES = 3 * 1024 * 1024 // 3 MB
const MAX_ZIP_ENTRY_COUNT = 2000
const MAX_ZIP_ENTRY_BYTES = 30 * 1024 * 1024 // 30 MB per entry
const MAX_ZIP_TOTAL_BYTES = 80 * 1024 * 1024 // 80 MB total uncompressed
const MAX_XLSX_SHEETS = 20
const MAX_XLSX_ROWS = 2000
const MAX_XLSX_COLS = 100
const MAX_PDF_PAGES = 200
const PDF_PARSE_TIMEOUT_MS = 45_000

let pdfWorkerLoaded = false

function guessMime(ext: string): string {
  switch (ext) {
    case '.png':
      return 'image/png'
    case '.jpg':
    case '.jpeg':
      return 'image/jpeg'
    case '.webp':
      return 'image/webp'
    case '.gif':
      return 'image/gif'
    case '.bmp':
      return 'image/bmp'
    case '.pdf':
      return 'application/pdf'
    case '.docx':
      return 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
    case '.xlsx':
      return 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
    case '.csv':
      return 'text/csv'
    default:
      return 'text/plain'
  }
}

function isPrivateOrReservedIpv4(ip: string): boolean {
  const parts = ip.split('.').map(Number)
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return true
  }
  const [a, b] = parts
  if (a === 0 || a === 10 || a === 127) return true
  if (a === 169 && b === 254) return true
  if (a === 172 && b >= 16 && b <= 31) return true
  if (a === 192 && b === 168) return true
  if (a === 100 && b >= 64 && b <= 127) return true // CGNAT
  if (a === 192 && b === 0) return true // 192.0.0.0/24, 192.0.2.0/24
  if (a === 198 && (b === 18 || b === 19)) return true // benchmarking
  if (a >= 224) return true // Multicast & reserved
  return false
}

function parseIpv6Groups(raw: string): number[] | null {
  const noZone = raw.split('%')[0].toLowerCase()
  const halves = noZone.split('::')
  if (halves.length > 2) return null

  const parseSide = (side: string): number[] | null => {
    if (!side) return []
    const tokens = side.split(':')
    const out: number[] = []
    for (let i = 0; i < tokens.length; i++) {
      const tok = tokens[i]
      if (tok.includes('.')) {
        if (i !== tokens.length - 1) return null
        const v4 = tok.split('.').map(Number)
        if (v4.length !== 4 || v4.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
          return null
        }
        out.push((v4[0] << 8) | v4[1], (v4[2] << 8) | v4[3])
      } else {
        if (!/^[0-9a-f]{1,4}$/.test(tok)) return null
        out.push(parseInt(tok, 16))
      }
    }
    return out
  }

  const left = parseSide(halves[0])
  if (!left) return null
  if (halves.length === 1) {
    return left.length === 8 ? left : null
  }
  const right = parseSide(halves[1])
  if (!right) return null
  const missing = 8 - left.length - right.length
  if (missing < 1) return null
  return [...left, ...new Array<number>(missing).fill(0), ...right]
}

function groupsToIpv4(g6: number, g7: number): string {
  return `${(g6 >> 8) & 0xff}.${g6 & 0xff}.${(g7 >> 8) & 0xff}.${g7 & 0xff}`
}

export function isPrivateOrReservedIp(ip: string): boolean {
  const cleaned = ip.split('%')[0]
  const ver = isIP(cleaned)
  if (ver === 4) {
    return isPrivateOrReservedIpv4(cleaned)
  }
  if (ver === 6) {
    const g = parseIpv6Groups(cleaned)
    if (!g) return true
    const allZeroPrefix = g[0] === 0 && g[1] === 0 && g[2] === 0 && g[3] === 0 && g[4] === 0
    // ::/128, ::1/128, and deprecated IPv4-compatible ::/96 (e.g. ::127.0.0.1)
    if (allZeroPrefix && g[5] === 0) return true
    // IPv4-mapped ::ffff:0:0/96
    if (allZeroPrefix && g[5] === 0xffff) {
      return isPrivateOrReservedIpv4(groupsToIpv4(g[6], g[7]))
    }
    // NAT64 64:ff9b::/96 & local 64:ff9b:1::/48
    if (g[0] === 0x0064 && g[1] === 0xff9b && g[2] === 0 && g[3] === 0 && g[4] === 0 && g[5] === 0) {
      return isPrivateOrReservedIpv4(groupsToIpv4(g[6], g[7]))
    }
    if (g[0] === 0x0064 && g[1] === 0xff9b && g[2] === 0x0001) return true
    // Discard-Only 100::/64
    if (g[0] === 0x0100 && g[1] === 0 && g[2] === 0 && g[3] === 0) return true
    // 2001::/32 (Teredo), 2001:2::/48, 2001:db8::/32 (Doc)
    if (g[0] === 0x2001 && (g[1] === 0 || g[1] === 0x0002 || g[1] === 0x0db8)) return true
    // 6to4 2002::/16 carrying embedded IPv4 in g[1],g[2]
    if (g[0] === 0x2002 && isPrivateOrReservedIpv4(groupsToIpv4(g[1], g[2]))) return true
    // ULA fc00::/7
    if ((g[0] & 0xfe00) === 0xfc00) return true
    // Link-Local fe80::/10 (fe80..febf)
    if ((g[0] & 0xffc0) === 0xfe80) return true
    // Deprecated Site-Local fec0::/10
    if ((g[0] & 0xffc0) === 0xfec0) return true
    // Multicast ff00::/8
    if ((g[0] & 0xff00) === 0xff00) return true
    return false
  }
  return true
}

export async function assertSafePublicHttpUrl(
  rawUrl: string
): Promise<{ url: URL; pinnedAddress?: { address: string; family: 4 | 6 } }> {
  let parsed: URL
  try {
    parsed = new URL(rawUrl.trim())
  } catch {
    throw new Error('无效的网页地址')
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`不允许访问非 HTTP(S) 协议: ${parsed.protocol}`)
  }
  const host = parsed.hostname.replace(/^\[|\]$/g, '').toLowerCase()
  if (!host || host === 'localhost' || host.endsWith('.local') || host.endsWith('.internal')) {
    throw new Error('出于安全限制，不允许抓取本地或内网地址')
  }
  const ipVer = isIP(host)
  if (ipVer) {
    if (isPrivateOrReservedIp(host)) {
      throw new Error('出于安全限制，不允许抓取私有/回环 IP 地址')
    }
    return { url: parsed, pinnedAddress: { address: host, family: ipVer as 4 | 6 } }
  }
  const resolved = await lookup(host, { all: true })
  if (!resolved.length || resolved.some((entry) => isPrivateOrReservedIp(entry.address))) {
    throw new Error('出于安全限制，目标域名解析到了本地或内网 IP')
  }
  const first = resolved[0]
  return {
    url: parsed,
    pinnedAddress: { address: first.address, family: (first.family === 6 ? 6 : 4) }
  }
}

function looksBinaryBuffer(buf: Buffer): boolean {
  const sampleLen = Math.min(buf.length, 4096)
  for (let i = 0; i < sampleLen; i++) {
    if (buf[i] === 0) return true
  }
  return false
}

function resolvePdfResourceDir(subDir: 'standard_fonts' | 'cmaps'): string | undefined {
  try {
    const pkgPath = require.resolve('pdfjs-dist/package.json')
    let base = dirname(pkgPath)
    if (base.includes('app.asar') && !base.includes('app.asar.unpacked')) {
      base = base.replace('app.asar', 'app.asar.unpacked')
    }
    const dir = join(base, subDir)
    const href = pathToFileURL(dir).href
    return href.endsWith('/') ? href : `${href}/`
  } catch {
    return undefined
  }
}

function decodeTextBuffer(buf: Buffer): string {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buf)
  } catch {
    try {
      return new TextDecoder('gb18030').decode(buf)
    } catch {
      return buf.toString('utf8')
    }
  }
}

async function verifyZipSafety(buffer: Buffer, label: string): Promise<void> {
  const zip = await JSZip.loadAsync(buffer)
  const files = Object.values(zip.files)
  if (files.length > MAX_ZIP_ENTRY_COUNT) {
    throw new Error(`${label} 文件内部条目过多（超过 ${MAX_ZIP_ENTRY_COUNT} 项），已中止解析`)
  }
  let totalBytes = 0
  for (const entry of files) {
    if (entry.dir) continue
    await new Promise<void>((resolvePromise, rejectPromise) => {
      let entryBytes = 0
      let settled = false
      const stream = entry.nodeStream('nodebuffer')
      const fail = (err: Error) => {
        if (settled) return
        settled = true
        if ('destroy' in stream && typeof stream.destroy === 'function') {
          stream.destroy()
        }
        rejectPromise(err)
      }
      stream.on('data', (chunk: Buffer) => {
        if (settled) return
        entryBytes += chunk.byteLength
        totalBytes += chunk.byteLength
        if (entryBytes > MAX_ZIP_ENTRY_BYTES) {
          fail(
            new Error(
              `${label} 内部单文件解压体积超过 ${Math.round(MAX_ZIP_ENTRY_BYTES / 1024 / 1024)}MB 限制，已中止解析`
            )
          )
          return
        }
        if (totalBytes > MAX_ZIP_TOTAL_BYTES) {
          fail(
            new Error(
              `${label} 解压总体积超过 ${Math.round(MAX_ZIP_TOTAL_BYTES / 1024 / 1024)}MB 限制，已中止解析`
            )
          )
        }
      })
      stream.on('error', (err) => fail(err instanceof Error ? err : new Error(String(err))))
      stream.on('end', () => {
        if (settled) return
        settled = true
        resolvePromise()
      })
    })
  }
}

function clampSheetRef(sheet: XLSX.WorkSheet): void {
  const ref = sheet['!ref']
  if (typeof ref !== 'string' || !ref) return
  try {
    const range = XLSX.utils.decode_range(ref)
    const maxRow = range.s.r + MAX_XLSX_ROWS - 1
    const maxCol = range.s.c + MAX_XLSX_COLS - 1
    let changed = false
    if (range.e.r > maxRow) {
      range.e.r = maxRow
      changed = true
    }
    if (range.e.c > maxCol) {
      range.e.c = maxCol
      changed = true
    }
    if (changed) {
      sheet['!ref'] = XLSX.utils.encode_range(range)
    }
  } catch {
    // ignore malformed range
  }
}

function isZipContainerBuffer(buffer: Buffer): boolean {
  return (
    buffer.byteLength >= 4 &&
    buffer[0] === 0x50 &&
    buffer[1] === 0x4b &&
    (buffer[2] === 0x03 || buffer[2] === 0x05)
  )
}

function hasActiveProxyDispatcher(): boolean {
  try {
    const dispatcher = getGlobalDispatcher()
    if (dispatcher instanceof ProxyAgent) return true
    if (dispatcher instanceof EnvHttpProxyAgent) {
      return Boolean(
        process.env.HTTP_PROXY ||
          process.env.HTTPS_PROXY ||
          process.env.ALL_PROXY ||
          process.env.http_proxy ||
          process.env.https_proxy ||
          process.env.all_proxy
      )
    }
  } catch {
    // ignore
  }
  return false
}

export async function extractPdfText(buffer: Buffer): Promise<string> {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs')
  if (!pdfWorkerLoaded) {
    try {
      // @ts-expect-error pdfjs worker bundle does not ship TypeScript declarations
      await import('pdfjs-dist/legacy/build/pdf.worker.mjs')
      pdfWorkerLoaded = true
    } catch {
      // Fallback: pdfjs will attempt internal resolution if available
    }
  }
  const standardFontDataUrl = resolvePdfResourceDir('standard_fonts')
  const cMapUrl = resolvePdfResourceDir('cmaps')
  const loadingTask = pdfjs.getDocument({
    data: new Uint8Array(buffer),
    useSystemFonts: true,
    disableFontFace: true,
    isEvalSupported: false,
    ...(standardFontDataUrl ? { standardFontDataUrl } : {}),
    ...(cMapUrl ? { cMapUrl, cMapPacked: true } : {})
  })
  const docRef: { current: Awaited<typeof loadingTask.promise> | null } = { current: null }
  let timer: NodeJS.Timeout | undefined
  let timedOut = false
  const timeoutPromise = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      timedOut = true
      reject(new Error(`PDF 解析超时（超过 ${Math.round(PDF_PARSE_TIMEOUT_MS / 1000)}s）`))
      void loadingTask.destroy().catch(() => {})
    }, PDF_PARSE_TIMEOUT_MS)
  })
  try {
    const extractTask = (async () => {
      const doc = await loadingTask.promise
      docRef.current = doc
      const pages: string[] = []
      const totalPages = doc.numPages
      const pageLimit = Math.min(totalPages, MAX_PDF_PAGES)
      for (let i = 1; i <= pageLimit; i++) {
        if (timedOut) break
        const page = await doc.getPage(i)
        try {
          const content = await page.getTextContent()
          const parts: string[] = []
          for (const item of content.items) {
            if (!('str' in item)) continue
            parts.push(item.str)
            if ('hasEOL' in item && item.hasEOL) {
              parts.push('\n')
            } else {
              parts.push(' ')
            }
          }
          const text = parts
            .join('')
            .replace(/[ \t]+\n/g, '\n')
            .replace(/\n{3,}/g, '\n\n')
            .trim()
          if (text) {
            pages.push(`[第 ${i} 页]\n${text}`)
          }
        } finally {
          page.cleanup()
        }
      }
      if (totalPages > MAX_PDF_PAGES) {
        pages.push(`...[PDF 共 ${totalPages} 页，仅解析前 ${MAX_PDF_PAGES} 页]`)
      }
      return pages.join('\n\n')
    })()
    return await Promise.race([extractTask, timeoutPromise])
  } finally {
    if (timer) clearTimeout(timer)
    try {
      await docRef.current?.destroy()
    } catch {
      // ignore
    }
    try {
      await loadingTask.destroy()
    } catch {
      // ignore
    }
  }
}

export async function extractTextFromBuffer(buffer: Buffer, fileName: string): Promise<string> {
  const ext = extname(fileName).toLowerCase()

  if (BINARY_REJECT_EXTS.has(ext)) {
    throw new Error(`不支持解析二进制/压缩文件格式: ${ext}`)
  }

  if (ext === '.pdf') {
    return extractPdfText(buffer)
  }

  if (ext === '.docx') {
    await verifyZipSafety(buffer, 'DOCX')
    const res = await mammoth.extractRawText({ buffer })
    return res.value.trim()
  }

  if (ext === '.csv') {
    const csvStr = decodeTextBuffer(buffer).replace(/^\uFEFF/, '')
    const wb = XLSX.read(csvStr, { type: 'string', sheetRows: MAX_XLSX_ROWS })
    const sections: string[] = []
    for (const sheetName of wb.SheetNames.slice(0, MAX_XLSX_SHEETS)) {
      const sheet = wb.Sheets[sheetName]
      if (!sheet) continue
      clampSheetRef(sheet)
      const csv = XLSX.utils.sheet_to_csv(sheet)
      if (csv.trim()) {
        sections.push(`### 工作表: ${sheetName}\n\`\`\`csv\n${csv.trim()}\n\`\`\``)
      }
    }
    return sections.join('\n\n')
  }

  if (ext === '.xlsx' || ext === '.xls') {
    if (ext === '.xlsx' || isZipContainerBuffer(buffer)) {
      await verifyZipSafety(buffer, ext.toUpperCase().slice(1))
    }
    const wb = XLSX.read(buffer, { type: 'buffer', sheetRows: MAX_XLSX_ROWS })
    const sections: string[] = []
    const sheetNames = wb.SheetNames.slice(0, MAX_XLSX_SHEETS)
    for (const sheetName of sheetNames) {
      const sheet = wb.Sheets[sheetName]
      if (!sheet) continue
      clampSheetRef(sheet)
      const csv = XLSX.utils.sheet_to_csv(sheet)
      if (csv.trim()) {
        sections.push(`### 工作表: ${sheetName}\n\`\`\`csv\n${csv.trim()}\n\`\`\``)
      }
    }
    if (wb.SheetNames.length > MAX_XLSX_SHEETS) {
      sections.push(`...[工作簿共 ${wb.SheetNames.length} 个工作表，仅解析前 ${MAX_XLSX_SHEETS} 个]`)
    }
    return sections.join('\n\n')
  }

  if (looksBinaryBuffer(buffer)) {
    throw new Error(`文件 "${fileName}" 包含二进制内容，无法作为纯文本解析`)
  }

  return decodeTextBuffer(buffer)
}

export async function parseFileAttachment(filePath: string): Promise<Attachment> {
  const st = await stat(filePath)
  if (!st.isFile()) {
    throw new Error('仅支持读取普通文件，不支持文件夹')
  }
  if (st.size > MAX_FILE_BYTES) {
    throw new Error(`文件体积超过限制（最大 ${(MAX_FILE_BYTES / 1024 / 1024).toFixed(0)}MB）`)
  }

  const buf = await readFile(filePath)
  const name = basename(filePath)
  const ext = extname(name).toLowerCase()
  const mimeType = guessMime(ext)

  if (IMAGE_EXTS.has(ext)) {
    return {
      id: randomUUID(),
      name,
      type: 'image',
      mimeType,
      size: st.size,
      dataUrl: `data:${mimeType};base64,${buf.toString('base64')}`
    }
  }

  const extractedText = await extractTextFromBuffer(buf, name)
  return {
    id: randomUUID(),
    name,
    type: 'file',
    mimeType,
    size: st.size,
    extractedText: extractedText.slice(0, 120000)
  }
}

function estimateBase64DecodedBytes(base64Data: string): number {
  const maxAllowedChars = Math.ceil((MAX_FILE_BYTES * 4) / 3) + 4
  let nonWs = 0
  for (let i = 0; i < base64Data.length; i++) {
    const code = base64Data.charCodeAt(i)
    if (code === 32 || code === 10 || code === 13 || code === 9) continue
    nonWs++
    if (nonWs > maxAllowedChars) {
      return MAX_FILE_BYTES + 1
    }
  }
  let padding = 0
  let seen = 0
  for (let i = base64Data.length - 1; i >= 0 && seen < 2; i--) {
    const code = base64Data.charCodeAt(i)
    if (code === 32 || code === 10 || code === 13 || code === 9) continue
    if (code === 61) padding++
    seen++
  }
  return Math.max(0, Math.floor((nonWs * 3) / 4) - padding)
}

export async function parseBufferAttachment(
  name: string,
  mimeType: string,
  base64Data: string
): Promise<Attachment> {
  if (typeof base64Data !== 'string') {
    throw new Error('无效的附件数据')
  }
  if (estimateBase64DecodedBytes(base64Data) > MAX_FILE_BYTES) {
    throw new Error(`文件体积超过限制（最大 ${(MAX_FILE_BYTES / 1024 / 1024).toFixed(0)}MB）`)
  }
  const buf = Buffer.from(base64Data, 'base64')
  if (buf.byteLength > MAX_FILE_BYTES) {
    throw new Error(`文件体积超过限制（最大 ${(MAX_FILE_BYTES / 1024 / 1024).toFixed(0)}MB）`)
  }
  const ext = extname(name).toLowerCase()
  const guessed = guessMime(ext)
  const resolvedMime =
    mimeType && mimeType !== 'application/octet-stream' ? mimeType : guessed
  const lowerMime = resolvedMime.toLowerCase().trim()
  const isSvg = lowerMime === 'image/svg+xml' || lowerMime.includes('svg') || ext === '.svg'
  const isSafeImageMime = /^image\/(?!svg)[a-z0-9.+-]+$/i.test(lowerMime)

  if (!isSvg && (isSafeImageMime || IMAGE_EXTS.has(ext))) {
    const imgMime = isSafeImageMime ? lowerMime : guessed
    return {
      id: randomUUID(),
      name,
      type: 'image',
      mimeType: imgMime,
      size: buf.length,
      dataUrl: `data:${imgMime};base64,${buf.toString('base64')}`
    }
  }

  const extractedText = await extractTextFromBuffer(buf, name)
  return {
    id: randomUUID(),
    name,
    type: 'file',
    mimeType: resolvedMime,
    size: buf.length,
    extractedText: extractedText.slice(0, 120000)
  }
}

async function readResponseBytesCapped(res: Pick<UndiciResponse, 'body'>, maxBytes: number): Promise<Buffer> {
  if (!res.body) return Buffer.alloc(0)
  const reader = res.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      if (value) {
        total += value.byteLength
        if (total > maxBytes) {
          const keep = value.byteLength - (total - maxBytes)
          if (keep > 0) chunks.push(value.subarray(0, keep))
          await reader.cancel().catch(() => {})
          break
        }
        chunks.push(value)
      }
    }
  } finally {
    reader.releaseLock()
  }
  return Buffer.concat(chunks)
}

function decodeHtmlBytes(buf: Buffer, contentType: string): string {
  const ctMatch = contentType.match(/charset\s*=\s*["']?([a-zA-Z0-9_-]+)/i)
  let charset = ctMatch?.[1]?.toLowerCase() || ''
  if (!charset) {
    const headLatin1 = buf.subarray(0, 2048).toString('latin1')
    const metaMatch =
      headLatin1.match(/<meta[^>]+charset\s*=\s*["']?\s*([a-zA-Z0-9_-]+)/i) ??
      headLatin1.match(/content\s*=\s*["'][^"']*charset\s*=\s*([a-zA-Z0-9_-]+)/i)
    if (metaMatch?.[1]) charset = metaMatch[1].toLowerCase()
  }
  if (charset === 'gb2312' || charset === 'gbk') charset = 'gb18030'
  if (charset && charset !== 'utf-8' && charset !== 'utf8') {
    try {
      return new TextDecoder(charset).decode(buf)
    } catch {
      // fall back to utf-8
    }
  }
  return buf.toString('utf8')
}

function combineSignal(signal: AbortSignal | undefined, timeoutMs: number): AbortSignal {
  return signal ? AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]) : AbortSignal.timeout(timeoutMs)
}

export async function fetchReadableWebpage(
  rawUrl: string,
  signal?: AbortSignal
): Promise<{ title: string; text: string }> {
  let resolved = await assertSafePublicHttpUrl(rawUrl)
  let res: UndiciResponse | null = null
  const useGlobalProxy = hasActiveProxyDispatcher()

  for (let hop = 0; hop < 4; hop++) {
    const expectedHost = resolved.url.hostname.replace(/^\[|\]$/g, '').toLowerCase()
    const pinned = !useGlobalProxy ? resolved.pinnedAddress : undefined
    const pinnedDispatcher = pinned
      ? new Agent({
          connect: {
            lookup: (hostname, opts, cb) => {
              if (hostname.replace(/^\[|\]$/g, '').toLowerCase() === expectedHost) {
                if (opts && (opts as { all?: boolean }).all) {
                  cb(null, [{ address: pinned.address, family: pinned.family }])
                } else {
                  cb(null, pinned.address, pinned.family)
                }
                return
              }
              if (opts && (opts as { all?: boolean }).all) {
                void lookup(hostname, { all: true }).then(
                  (r) => cb(null, r),
                  (err) => cb(err as NodeJS.ErrnoException, [])
                )
              } else {
                void lookup(hostname).then(
                  (r) => cb(null, r.address, r.family),
                  (err) => cb(err as NodeJS.ErrnoException, '', 4)
                )
              }
            }
          }
        })
      : null

    try {
      res = await undiciFetch(resolved.url.toString(), {
        headers: {
          'User-Agent':
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36'
        },
        redirect: 'manual',
        signal: combineSignal(signal, 12000),
        ...(pinnedDispatcher ? { dispatcher: pinnedDispatcher } : {})
      })
    } finally {
      if (pinnedDispatcher) {
        void pinnedDispatcher.close().catch(() => {})
      }
    }

    if (res.status >= 300 && res.status < 400) {
      const loc = res.headers.get('location')
      await res.body?.cancel().catch(() => {})
      if (!loc) throw new Error(`网页重定向缺少 Location 头 (HTTP ${res.status})`)
      if (hop === 3) throw new Error('网页重定向次数过多')
      const nextUrl = new URL(loc, resolved.url).toString()
      resolved = await assertSafePublicHttpUrl(nextUrl)
      continue
    }
    break
  }

  if (!res) throw new Error('网页请求未收到响应')
  if (!res.ok) {
    await res.body?.cancel().catch(() => {})
    throw new Error(`HTTP ${res.status}`)
  }

  const ctype = (res.headers.get('content-type') || '').toLowerCase()
  if (
    ctype &&
    !ctype.includes('text/') &&
    !ctype.includes('html') &&
    !ctype.includes('xml') &&
    !ctype.includes('json')
  ) {
    await res.body?.cancel().catch(() => {})
    throw new Error(`不支持抓取非文本网页类型: ${ctype}`)
  }

  const bytes = await readResponseBytesCapped(res, MAX_WEBPAGE_BYTES)
  const html = decodeHtmlBytes(bytes, ctype)
  if (!ctype.includes('html') && !html.includes('<')) {
    return {
      title: resolved.url.toString(),
      text: html.replace(/\s+/g, ' ').trim().slice(0, 15000)
    }
  }

  const $ = cheerio.load(html)
  $('script, style, noscript, nav, footer, header, iframe, svg').remove()
  $('p, div, li, h1, h2, h3, h4, h5, h6, br, tr').after('\n')
  const title = $('title').text().trim() || resolved.url.toString()
  const articleText = $('article').text().trim()
  const mainText = $('main').text().trim()
  const rawBody = articleText || mainText || $('body').text().trim()
  const bodyText = rawBody.replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim()
  return { title, text: bodyText.slice(0, 15000) }
}
