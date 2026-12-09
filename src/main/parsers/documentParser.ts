import { randomUUID } from 'node:crypto'
import { lookup } from 'node:dns/promises'
import { readFile, stat } from 'node:fs/promises'
import { isIP } from 'node:net'
import { basename, extname } from 'node:path'
import * as cheerio from 'cheerio'
import mammoth from 'mammoth'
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

function isPrivateOrReservedIp(ip: string): boolean {
  const ver = isIP(ip)
  if (ver === 4) {
    const parts = ip.split('.').map(Number)
    if (parts.length !== 4 || parts.some((n) => Number.isNaN(n))) return true
    const [a, b] = parts
    if (a === 0 || a === 10 || a === 127) return true
    if (a === 169 && b === 254) return true
    if (a === 172 && b >= 16 && b <= 31) return true
    if (a === 192 && b === 168) return true
    if (a === 100 && b >= 64 && b <= 127) return true // CGNAT
    if (a >= 224) return true // Multicast & reserved
    return false
  }
  if (ver === 6) {
    const lower = ip.toLowerCase()
    if (
      lower === '::' ||
      lower === '::1' ||
      lower.startsWith('fc') ||
      lower.startsWith('fd') ||
      lower.startsWith('fe80:') ||
      lower.startsWith('ff')
    ) {
      return true
    }
    if (lower.startsWith('::ffff:')) {
      return isPrivateOrReservedIp(lower.slice(7))
    }
    return false
  }
  return true
}

export async function assertSafePublicHttpUrl(rawUrl: string): Promise<URL> {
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
  if (isIP(host)) {
    if (isPrivateOrReservedIp(host)) {
      throw new Error('出于安全限制，不允许抓取私有/回环 IP 地址')
    }
    return parsed
  }
  const resolved = await lookup(host, { all: true })
  if (!resolved.length || resolved.some((entry) => isPrivateOrReservedIp(entry.address))) {
    throw new Error('出于安全限制，目标域名解析到了本地或内网 IP')
  }
  return parsed
}

function looksBinaryBuffer(buf: Buffer): boolean {
  const sampleLen = Math.min(buf.length, 4096)
  for (let i = 0; i < sampleLen; i++) {
    if (buf[i] === 0) return true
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
  const loadingTask = pdfjs.getDocument({
    data: new Uint8Array(buffer),
    useSystemFonts: true,
    disableFontFace: true
  })
  let doc: Awaited<typeof loadingTask.promise> | null = null
  try {
    doc = await loadingTask.promise
    const pages: string[] = []
    for (let i = 1; i <= doc.numPages; i++) {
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
    return pages.join('\n\n')
  } finally {
    try {
      await doc?.destroy()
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
    const res = await mammoth.extractRawText({ buffer })
    return res.value.trim()
  }

  if (ext === '.csv') {
    const csvStr = buffer.toString('utf8').replace(/^\uFEFF/, '')
    const wb = XLSX.read(csvStr, { type: 'string' })
    const sections: string[] = []
    for (const sheetName of wb.SheetNames) {
      const sheet = wb.Sheets[sheetName]
      if (!sheet) continue
      const csv = XLSX.utils.sheet_to_csv(sheet)
      if (csv.trim()) {
        sections.push(`### 工作表: ${sheetName}\n\`\`\`csv\n${csv.trim()}\n\`\`\``)
      }
    }
    return sections.join('\n\n')
  }

  if (ext === '.xlsx' || ext === '.xls') {
    const wb = XLSX.read(buffer, { type: 'buffer' })
    const sections: string[] = []
    for (const sheetName of wb.SheetNames) {
      const sheet = wb.Sheets[sheetName]
      if (!sheet) continue
      const csv = XLSX.utils.sheet_to_csv(sheet)
      if (csv.trim()) {
        sections.push(`### 工作表: ${sheetName}\n\`\`\`csv\n${csv.trim()}\n\`\`\``)
      }
    }
    return sections.join('\n\n')
  }

  if (looksBinaryBuffer(buffer)) {
    throw new Error(`文件 "${fileName}" 包含二进制内容，无法作为纯文本解析`)
  }

  return buffer.toString('utf8')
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

export async function parseBufferAttachment(
  name: string,
  mimeType: string,
  base64Data: string
): Promise<Attachment> {
  const buf = Buffer.from(base64Data, 'base64')
  if (buf.byteLength > MAX_FILE_BYTES) {
    throw new Error(`文件体积超过限制（最大 ${(MAX_FILE_BYTES / 1024 / 1024).toFixed(0)}MB）`)
  }
  const ext = extname(name).toLowerCase()
  const guessed = guessMime(ext)
  const resolvedMime =
    mimeType && mimeType !== 'application/octet-stream' ? mimeType : guessed

  if (resolvedMime.startsWith('image/') || IMAGE_EXTS.has(ext)) {
    const imgMime = resolvedMime.startsWith('image/') ? resolvedMime : guessed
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

async function readResponseTextCapped(res: Response, maxBytes: number): Promise<string> {
  if (!res.body) return ''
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
  return Buffer.concat(chunks).toString('utf8')
}

export async function fetchReadableWebpage(rawUrl: string): Promise<{ title: string; text: string }> {
  let currentUrl = await assertSafePublicHttpUrl(rawUrl)
  let res: Response | null = null

  for (let hop = 0; hop < 4; hop++) {
    res = await fetch(currentUrl.toString(), {
      headers: {
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36'
      },
      redirect: 'manual',
      signal: AbortSignal.timeout(12000)
    })
    if (res.status >= 300 && res.status < 400) {
      const loc = res.headers.get('location')
      if (!loc) break
      const nextUrl = new URL(loc, currentUrl).toString()
      currentUrl = await assertSafePublicHttpUrl(nextUrl)
      continue
    }
    break
  }

  if (!res) throw new Error('网页请求未收到响应')
  if (!res.ok) throw new Error(`HTTP ${res.status}`)

  const ctype = (res.headers.get('content-type') || '').toLowerCase()
  if (
    ctype &&
    !ctype.includes('text/') &&
    !ctype.includes('html') &&
    !ctype.includes('xml') &&
    !ctype.includes('json')
  ) {
    throw new Error(`不支持抓取非文本网页类型: ${ctype}`)
  }

  const html = await readResponseTextCapped(res, MAX_WEBPAGE_BYTES)
  if (!ctype.includes('html') && !html.includes('<')) {
    return {
      title: currentUrl.toString(),
      text: html.replace(/\s+/g, ' ').trim().slice(0, 15000)
    }
  }

  const $ = cheerio.load(html)
  $('script, style, noscript, nav, footer, header, iframe, svg').remove()
  $('p, div, li, h1, h2, h3, h4, h5, h6, br, tr').after('\n')
  const title = $('title').text().trim() || currentUrl.toString()
  const articleText = $('article').text().trim()
  const mainText = $('main').text().trim()
  const rawBody = articleText || mainText || $('body').text().trim()
  const bodyText = rawBody.replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim()
  return { title, text: bodyText.slice(0, 15000) }
}
