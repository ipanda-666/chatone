import { readFileSync, statSync } from 'node:fs'
import { basename, extname } from 'node:path'
import { randomUUID } from 'node:crypto'
import mammoth from 'mammoth'
import * as XLSX from 'xlsx'
import * as cheerio from 'cheerio'
import type { Attachment } from '@shared/types'

const IMAGE_EXTS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif', '.bmp'])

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

export async function extractPdfText(buffer: Buffer): Promise<string> {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs')
  const loadingTask = pdfjs.getDocument({
    data: new Uint8Array(buffer),
    useSystemFonts: true,
    disableFontFace: true
  })
  const doc = await loadingTask.promise
  const pages: string[] = []
  for (let i = 1; i <= doc.numPages; i++) {
    const page = await doc.getPage(i)
    const content = await page.getTextContent()
    const line = content.items
      .map((item) => ('str' in item ? item.str : ''))
      .join(' ')
      .replace(/\s+/g, ' ')
      .trim()
    if (line) {
      pages.push(`[第 ${i} 页]\n${line}`)
    }
  }
  return pages.join('\n\n')
}

export async function extractTextFromBuffer(buffer: Buffer, fileName: string): Promise<string> {
  const ext = extname(fileName).toLowerCase()

  if (ext === '.pdf') {
    return extractPdfText(buffer)
  }

  if (ext === '.docx') {
    const res = await mammoth.extractRawText({ buffer })
    return res.value.trim()
  }

  if (ext === '.xlsx' || ext === '.xls' || ext === '.csv') {
    const wb = XLSX.read(buffer, { type: 'buffer' })
    const sections: string[] = []
    for (const sheetName of wb.SheetNames) {
      const sheet = wb.Sheets[sheetName]
      const csv = XLSX.utils.sheet_to_csv(sheet)
      if (csv.trim()) {
        sections.push(`### 工作表: ${sheetName}\n\`\`\`csv\n${csv.trim()}\n\`\`\``)
      }
    }
    return sections.join('\n\n')
  }

  return buffer.toString('utf8')
}

export async function parseFileAttachment(filePath: string): Promise<Attachment> {
  const buf = readFileSync(filePath)
  const stat = statSync(filePath)
  const name = basename(filePath)
  const ext = extname(name).toLowerCase()
  const mimeType = guessMime(ext)

  if (IMAGE_EXTS.has(ext)) {
    return {
      id: randomUUID(),
      name,
      type: 'image',
      mimeType,
      size: stat.size,
      dataUrl: `data:${mimeType};base64,${buf.toString('base64')}`
    }
  }

  const extractedText = await extractTextFromBuffer(buf, name)
  return {
    id: randomUUID(),
    name,
    type: 'file',
    mimeType,
    size: stat.size,
    extractedText: extractedText.slice(0, 120000)
  }
}

export async function parseBufferAttachment(
  name: string,
  mimeType: string,
  base64Data: string
): Promise<Attachment> {
  const buf = Buffer.from(base64Data, 'base64')
  const ext = extname(name).toLowerCase()
  const resolvedMime = mimeType || guessMime(ext)

  if (resolvedMime.startsWith('image/') || IMAGE_EXTS.has(ext)) {
    return {
      id: randomUUID(),
      name,
      type: 'image',
      mimeType: resolvedMime,
      size: buf.length,
      dataUrl: `data:${resolvedMime};base64,${base64Data}`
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

export async function fetchReadableWebpage(url: string): Promise<{ title: string; text: string }> {
  const res = await fetch(url, {
    headers: {
      'User-Agent':
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36'
    },
    signal: AbortSignal.timeout(12000)
  })
  if (!res.ok) {
    throw new Error(`HTTP ${res.status}`)
  }
  const html = await res.text()
  const $ = cheerio.load(html)
  $('script, style, noscript, nav, footer, header, iframe, svg').remove()
  const title = $('title').text().trim() || url
  const bodyText = ($('article').text() || $('main').text() || $('body').text())
    .replace(/\s+/g, ' ')
    .trim()
  return { title, text: bodyText.slice(0, 15000) }
}
