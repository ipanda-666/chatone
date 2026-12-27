import { applySafeRegexRulesOutsideCode } from '@shared/promptAssembly'
import type { RegexRule } from '@shared/types'

export type ContentSegment =
  | { type: 'markdown'; content: string }
  | { type: 'html-card'; html: string; label?: string; fromFence?: boolean }

/**
 * Applies display-only regex replacement rules outside code blocks without mutating stored chat history.
 */
export function applyDisplayRegexRules(
  text: string,
  rules: RegexRule[]
): {
  output: string
  matched: boolean
  matchedRuleNames: string[]
  skippedRuleNames: string[]
  truncated?: boolean
} {
  return applySafeRegexRulesOutsideCode(text, rules, 'display')
}

const CARD_FENCE_LANGS = new Set(['card', 'ui', 'widget', 'html-preview', 'chatone-card'])
const HTML_FENCE_LANGS = new Set(['html', 'htm', 'xhtml'])

const RAW_BLOCK_TAGS = new Set([
  'html',
  'style',
  'script',
  'div',
  'section',
  'article',
  'main',
  'aside',
  'header',
  'footer',
  'nav',
  'form',
  'fieldset',
  'dialog',
  'table',
  'details',
  'card',
  'svg'
])

const ABSORBABLE_FOLLOW_TAGS = new Set([...RAW_BLOCK_TAGS, 'style', 'script'])

export function hasInteractiveHtmlFeatures(html: string): boolean {
  if (!html) return false
  return /<script[\s>]/i.test(html) || /\son[a-z]+\s*=/i.test(html)
}

/**
 * Finds the end index of an opening tag's `>` while skipping quoted attribute values.
 * Returns -1 if unclosed.
 */
function findTagOpenEnd(src: string, startIdx: number): number {
  let quote: string | null = null
  for (let i = startIdx + 1; i < src.length; i++) {
    const ch = src[i]
    if (quote) {
      if (ch === quote) quote = null
      continue
    }
    if (ch === '"' || ch === '\'') {
      quote = ch
      continue
    }
    if (ch === '>') return i
  }
  return -1
}

/**
 * Finds the end index (after closing `</script>`) starting after the opening `<script...>` tag,
 * skipping quoted JS strings, template literals, and comments so `"</div>"` or `"</script>"`
 * literals do not prematurely close the block.
 */
function findScriptBlockEnd(src: string, contentStart: number): number {
  const len = src.length
  let inStr: string | null = null
  let escaped = false
  let inLineComment = false
  let inBlockComment = false

  for (let i = contentStart; i < len; i++) {
    const ch = src[i]
    const next = src[i + 1]
    if (inLineComment) {
      if (ch === '\n' || ch === '\r') inLineComment = false
      continue
    }
    if (inBlockComment) {
      if (ch === '*' && next === '/') {
        inBlockComment = false
        i++
      }
      continue
    }
    if (inStr) {
      if (escaped) {
        escaped = false
        continue
      }
      if (ch === '\\') {
        escaped = true
        continue
      }
      if (ch === inStr) {
        inStr = null
      }
      continue
    }
    if (ch === '/' && next === '/') {
      inLineComment = true
      i++
      continue
    }
    if (ch === '/' && next === '*') {
      inBlockComment = true
      i++
      continue
    }
    if (ch === '"' || ch === '\'' || ch === '`') {
      inStr = ch
      continue
    }
    if (ch === '<' && next === '/') {
      const m = /^<\/script\s*>/i.exec(src.slice(i, i + 16))
      if (m) return i + m[0].length
    }
  }
  return -1
}

/**
 * Finds the end index (after closing `</style>`) starting after the opening `<style...>` tag,
 * skipping CSS comments and quoted strings.
 */
function findStyleBlockEnd(src: string, contentStart: number): number {
  const len = src.length
  let inStr: string | null = null
  let escaped = false
  let inComment = false

  for (let i = contentStart; i < len; i++) {
    const ch = src[i]
    const next = src[i + 1]
    if (inComment) {
      if (ch === '*' && next === '/') {
        inComment = false
        i++
      }
      continue
    }
    if (inStr) {
      if (escaped) {
        escaped = false
        continue
      }
      if (ch === '\\') {
        escaped = true
        continue
      }
      if (ch === inStr) inStr = null
      continue
    }
    if (ch === '/' && next === '*') {
      inComment = true
      i++
      continue
    }
    if (ch === '"' || ch === '\'') {
      inStr = ch
      continue
    }
    if (ch === '<' && next === '/') {
      const m = /^<\/style\s*>/i.exec(src.slice(i, i + 16))
      if (m) return i + m[0].length
    }
  }
  return -1
}

/**
 * Finds the end index (after closing `</tag>`) of a balanced HTML tag starting at `startIdx`.
 * Skips HTML comments, quoted attribute values, and `<script>` / `<style>` raw contents.
 * Returns -1 if not closed.
 */
function findBalancedTagEnd(src: string, startIdx: number, tagName: string): number {
  const lowerTag = tagName.toLowerCase()
  const openEnd = findTagOpenEnd(src, startIdx)
  if (openEnd === -1) return -1

  // Self-closing tag like <div ... />
  if (src.slice(startIdx, openEnd).trimEnd().endsWith('/')) return openEnd + 1

  if (lowerTag === 'style') {
    return findStyleBlockEnd(src, openEnd + 1)
  }
  if (lowerTag === 'script') {
    return findScriptBlockEnd(src, openEnd + 1)
  }

  let depth = 1
  let i = openEnd + 1
  const len = src.length

  while (i < len) {
    const lt = src.indexOf('<', i)
    if (lt === -1) return -1

    // Skip HTML comments <!-- ... -->
    if (src.startsWith('<!--', lt)) {
      const commentEnd = src.indexOf('-->', lt + 4)
      if (commentEnd === -1) return -1
      i = commentEnd + 3
      continue
    }

    const rawMatch = /^<(\/)?([a-zA-Z][a-zA-Z0-9-]*)(?=[\s>/])/.exec(src.slice(lt, lt + 64))
    if (!rawMatch) {
      i = lt + 1
      continue
    }

    const isClosing = Boolean(rawMatch[1])
    const foundName = rawMatch[2].toLowerCase()
    const tagEnd = findTagOpenEnd(src, lt)
    if (tagEnd === -1) return -1

    const isSelfClosing = !isClosing && src.slice(lt, tagEnd).trimEnd().endsWith('/')

    // Skip raw contents of nested <script> and <style> elements
    if (!isClosing && !isSelfClosing && (foundName === 'script' || foundName === 'style')) {
      const rawEnd =
        foundName === 'script'
          ? findScriptBlockEnd(src, tagEnd + 1)
          : findStyleBlockEnd(src, tagEnd + 1)
      if (rawEnd === -1) return -1
      i = rawEnd
      continue
    }

    if (foundName === lowerTag) {
      if (isClosing) {
        depth--
        if (depth === 0) return tagEnd + 1
      } else if (!isSelfClosing) {
        depth++
      }
    }

    i = tagEnd + 1
  }

  return -1
}

/**
 * Computes inline backtick code span ranges across the entire chunk (including multiline spans).
 */
function findInlineCodeRanges(chunk: string): Array<[number, number]> {
  const ranges: Array<[number, number]> = []
  if (!chunk.includes('`')) return ranges
  const len = chunk.length
  let cursor = 0
  while (cursor < len) {
    const tickIdx = chunk.indexOf('`', cursor)
    if (tickIdx === -1) break
    let runEnd = tickIdx
    while (runEnd < len && chunk[runEnd] === '`') runEnd++
    const runLen = runEnd - tickIdx

    let search = runEnd
    let closeEnd = -1
    while (search < len) {
      const nextTick = chunk.indexOf('`', search)
      if (nextTick === -1) break
      let nextEnd = nextTick
      while (nextEnd < len && chunk[nextEnd] === '`') nextEnd++
      if (nextEnd - nextTick === runLen) {
        closeEnd = nextEnd
        break
      }
      search = nextEnd
    }

    if (closeEnd !== -1) {
      ranges.push([tickIdx, closeEnd])
      cursor = closeEnd
    } else {
      cursor = runEnd
    }
  }
  return ranges
}

function isInsideRanges(idx: number, ranges: Array<[number, number]>): boolean {
  for (const [start, end] of ranges) {
    if (idx < start) break
    if (idx >= start && idx < end) return true
  }
  return false
}

function looksLikeStyledHtmlCard(foundTag: string, htmlBlock: string): boolean {
  if (foundTag === 'doctype' || foundTag === 'html' || foundTag === 'svg' || foundTag === 'card') {
    return true
  }
  if (/<(?:style|script)[\s>]/i.test(htmlBlock)) {
    return true
  }
  if (/\b(?:style|class|data-chatone-send|data-chatone-fill)\s*=/i.test(htmlBlock)) {
    return true
  }
  // Avoid promoting plain Markdown/LLM <details><summary>Thinking</summary>...</details> blocks
  if (foundTag === 'details') {
    return false
  }
  // Multi-line HTML alone is not enough for plain semantic wrappers without styling/controls
  if (htmlBlock.includes('\n')) {
    return /<(?:button|input|select|textarea|progress|meter|canvas|svg|table|form|fieldset)\b/i.test(
      htmlBlock
    )
  }
  return false
}

/**
 * Splits a non-fenced markdown chunk into plain markdown and standalone HTML/CSS card blocks.
 */
function splitRawHtmlFromText(
  chunk: string,
  segments: ContentSegment[]
): void {
  let cursor = 0
  const len = chunk.length
  const codeRanges = findInlineCodeRanges(chunk)

  while (cursor < len) {
    // Find next candidate line-start `<tag` outside inline backticks (including multiline code spans)
    let foundIdx = -1
    let foundTag = ''
    let scan = cursor

    while (scan < len) {
      const ltIdx = chunk.indexOf('<', scan)
      if (ltIdx === -1) break

      if (isInsideRanges(ltIdx, codeRanges)) {
        scan = ltIdx + 1
        continue
      }

      const lineStart = chunk.lastIndexOf('\n', ltIdx - 1) + 1
      const beforeOnLine = chunk.slice(lineStart, ltIdx)

      // Only treat as block card when `<tag` or `<!DOCTYPE` starts at beginning of line (ignoring whitespace)
      if (/^\s*$/.test(beforeOnLine)) {
        if (/^<!doctype\s+html/i.test(chunk.slice(ltIdx))) {
          foundIdx = ltIdx
          foundTag = 'doctype'
          break
        }
        const tagMatch = /^<([a-zA-Z][a-zA-Z0-9-]*)(?=[\s>/])/.exec(chunk.slice(ltIdx))
        if (tagMatch && RAW_BLOCK_TAGS.has(tagMatch[1].toLowerCase())) {
          foundIdx = ltIdx
          foundTag = tagMatch[1].toLowerCase()
          break
        }
      }

      scan = ltIdx + 1
    }

    if (foundIdx === -1) {
      const tail = chunk.slice(cursor)
      if (tail) segments.push({ type: 'markdown', content: tail })
      break
    }

    let endIdx = -1
    if (foundTag === 'doctype') {
      const htmlClose = /<\/html\s*>/i.exec(chunk.slice(foundIdx))
      endIdx = htmlClose ? foundIdx + htmlClose.index + htmlClose[0].length : -1
    } else if (foundTag === 'script') {
      const openEnd = findTagOpenEnd(chunk, foundIdx)
      if (openEnd !== -1) {
        endIdx = findScriptBlockEnd(chunk, openEnd + 1)
      }
    } else {
      endIdx = findBalancedTagEnd(chunk, foundIdx, foundTag)
    }

    if (endIdx === -1) {
      // Unclosed tag (e.g. during streaming): leave as markdown
      const tail = chunk.slice(cursor)
      if (tail) segments.push({ type: 'markdown', content: tail })
      break
    }

    // Absorb consecutive HTML comments, <style>, <script>, and sibling card/block tags
    let probe = endIdx
    while (probe < len) {
      const ws = /^\s*/.exec(chunk.slice(probe))?.[0].length ?? 0
      const nextPos = probe + ws
      if (chunk.slice(nextPos, nextPos + 4) === '<!--') {
        const commentEnd = chunk.indexOf('-->', nextPos + 4)
        if (commentEnd === -1) break
        endIdx = commentEnd + 3
        probe = endIdx
        continue
      }
      const nextTagMatch = /^<([a-zA-Z][a-zA-Z0-9-]*)(?=[\s>/])/.exec(chunk.slice(nextPos))
      if (!nextTagMatch) break
      const nextTag = nextTagMatch[1].toLowerCase()
      const shouldAbsorb =
        foundTag === 'style' || foundTag === 'script'
          ? ABSORBABLE_FOLLOW_TAGS.has(nextTag)
          : nextTag === 'style' || nextTag === 'script'
      if (!shouldAbsorb) break

      let nextEnd = -1
      if (nextTag === 'script') {
        const openEnd = findTagOpenEnd(chunk, nextPos)
        if (openEnd !== -1) {
          nextEnd = findScriptBlockEnd(chunk, openEnd + 1)
        }
      } else {
        nextEnd = findBalancedTagEnd(chunk, nextPos, nextTag)
      }
      if (nextEnd === -1) break
      endIdx = nextEnd
      probe = nextEnd
    }

    const htmlBlock = chunk.slice(foundIdx, endIdx).trim()
    const looksStyled = looksLikeStyledHtmlCard(foundTag, htmlBlock)

    if (!looksStyled) {
      const mdSlice = chunk.slice(cursor, endIdx)
      if (mdSlice) segments.push({ type: 'markdown', content: mdSlice })
      cursor = endIdx
      continue
    }

    const prefix = chunk.slice(cursor, foundIdx)
    if (prefix.trim()) {
      segments.push({ type: 'markdown', content: prefix })
    }
    segments.push({ type: 'html-card', html: htmlBlock, label: '美化卡片' })
    cursor = endIdx
  }
}

/**
 * Splits markdown content into standard Markdown segments and inline sandboxed HTML/CSS cards.
 */
export function splitContentSegments(
  rawContent: string,
  inlineHtmlMode: 'off' | 'cards' | 'all-html' = 'all-html',
  streaming = false
): ContentSegment[] {
  if (!rawContent) return []
  const content = rawContent.replace(/\r\n?/g, '\n')
  if (inlineHtmlMode === 'off') {
    return [{ type: 'markdown', content }]
  }

  const segments: ContentSegment[] = []
  // Match closed fenced code blocks (``` or ~~~), including empty fences like ```html\n```
  const fenceRe = /(^|\n)([ \t]*)(`{3,}|~{3,})([^\n]*)\n(?:([\s\S]*?)\n)?\2\3(?=\n|$)/g
  let lastIndex = 0
  let match: RegExpExecArray | null

  const pushNonFence = (chunk: string) => {
    if (!chunk) return
    splitRawHtmlFromText(chunk, segments)
  }

  while ((match = fenceRe.exec(content)) !== null) {
    const matchStart = match.index + match[1].length
    const before = content.slice(lastIndex, matchStart)
    pushNonFence(before)

    const lang = match[4].trim().split(/\s+/)[0]?.toLowerCase() ?? ''
    const code = match[5] ?? ''
    const shouldRenderInline =
      Boolean(code.trim()) &&
      (CARD_FENCE_LANGS.has(lang) ||
        (inlineHtmlMode === 'all-html' && HTML_FENCE_LANGS.has(lang)))

    if (shouldRenderInline && (!streaming || match[0].length > 0)) {
      segments.push({
        type: 'html-card',
        html: code,
        label: CARD_FENCE_LANGS.has(lang) ? '美化组件' : 'HTML 渲染',
        fromFence: true
      })
    } else {
      segments.push({
        type: 'markdown',
        content: content.slice(matchStart, match.index + match[0].length)
      })
    }

    lastIndex = match.index + match[0].length
  }

  const tail = content.slice(lastIndex)
  if (tail) {
    if (streaming && /(?:^|\n)[ \t]*(?:`{3,}|~{3,})/.test(tail)) {
      // Unclosed code fence while streaming -> keep as markdown
      segments.push({ type: 'markdown', content: tail })
    } else {
      pushNonFence(tail)
    }
  }

  // Merge adjacent markdown segments to avoid unnecessary ReactMarkdown splits
  const merged: ContentSegment[] = []
  for (const seg of segments) {
    const prev = merged[merged.length - 1]
    if (seg.type === 'markdown' && prev?.type === 'markdown') {
      prev.content += seg.content
    } else {
      merged.push(seg)
    }
  }

  return merged
}
