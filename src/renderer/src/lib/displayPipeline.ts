import type { RegexRule } from '@shared/types'

export type ContentSegment =
  | { type: 'markdown'; content: string }
  | { type: 'html-card'; html: string; label?: string; fromFence?: boolean }

const ALLOWED_FLAGS = new Set(['g', 'i', 'm', 's', 'u'])

function sanitizeFlags(raw?: string): string {
  const seen = new Set<string>()
  for (const ch of raw ?? 'gs') {
    if (ALLOWED_FLAGS.has(ch)) seen.add(ch)
  }
  if (!seen.has('g')) seen.add('g')
  return Array.from(seen).join('')
}

/**
 * Applies display-only regex replacement rules without mutating stored chat history.
 */
export function applyDisplayRegexRules(
  text: string,
  rules: RegexRule[]
): { output: string; matched: boolean } {
  if (!text || !rules.length) return { output: text, matched: false }
  let current = text
  let matched = false

  for (const rule of rules) {
    if (!rule.enabled || !rule.pattern) continue
    try {
      const flags = sanitizeFlags(rule.flags)
      const re = new RegExp(rule.pattern, flags)
      // Quick test for empty-pattern safety: avoid infinite zero-width loop if needed
      const next = current.replace(re, rule.replacement)
      if (next !== current) {
        matched = true
        current = next
      }
    } catch {
      // Ignore invalid user-supplied regex patterns safely
    }
  }

  return { output: current, matched }
}

const CARD_FENCE_LANGS = new Set(['card', 'ui', 'widget', 'html-preview', 'chatone-card', 'chatpp-card'])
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
 * Finds the end index (after closing `</tag>`) of a balanced HTML tag starting at `startIdx`.
 * Returns -1 if not closed.
 */
function findBalancedTagEnd(src: string, startIdx: number, tagName: string): number {
  const lowerTag = tagName.toLowerCase()
  const openEnd = src.indexOf('>', startIdx)
  if (openEnd === -1) return -1

  // Self-closing tag like <div ... />
  if (src[openEnd - 1] === '/') return openEnd + 1

  // `<style>` content doesn't nest `<style>` tags
  if (lowerTag === 'style') {
    const closeRe = /<\/style\s*>/i
    const rest = src.slice(openEnd + 1)
    const m = closeRe.exec(rest)
    if (!m) return -1
    return openEnd + 1 + m.index + m[0].length
  }

  const tagRe = new RegExp(`<(\\/)?${lowerTag}(?=[\\s>/])[^>]*>`, 'gi')
  tagRe.lastIndex = openEnd + 1
  let depth = 1
  let match: RegExpExecArray | null

  while ((match = tagRe.exec(src)) !== null) {
    const full = match[0]
    const isClosing = Boolean(match[1])
    const isSelfClosing = !isClosing && full.endsWith('/>')
    if (isClosing) {
      depth--
      if (depth === 0) {
        return match.index + full.length
      }
    } else if (!isSelfClosing) {
      depth++
    }
  }

  return -1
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

  while (cursor < len) {
    // Find next candidate line-start or standalone `<tag` outside inline backticks
    let foundIdx = -1
    let foundTag = ''
    let scan = cursor

    while (scan < len) {
      const ltIdx = chunk.indexOf('<', scan)
      if (ltIdx === -1) break

      // Skip inline backtick spans on the same line
      const lineStart = chunk.lastIndexOf('\n', ltIdx - 1) + 1
      const beforeOnLine = chunk.slice(lineStart, ltIdx)
      const backtickCount = (beforeOnLine.match(/`/g) ?? []).length
      if (backtickCount % 2 === 1) {
        scan = ltIdx + 1
        continue
      }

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
      const openEnd = chunk.indexOf('>', foundIdx)
      if (openEnd !== -1) {
        const closeRe = /<\/script\s*>/i
        const m = closeRe.exec(chunk.slice(openEnd + 1))
        endIdx = m ? openEnd + 1 + m.index + m[0].length : -1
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
        const openEnd = chunk.indexOf('>', nextPos)
        if (openEnd !== -1) {
          const m = /<\/script\s*>/i.exec(chunk.slice(openEnd + 1))
          nextEnd = m ? openEnd + 1 + m.index + m[0].length : -1
        }
      } else {
        nextEnd = findBalancedTagEnd(chunk, nextPos, nextTag)
      }
      if (nextEnd === -1) break
      endIdx = nextEnd
      probe = nextEnd
    }

    const htmlBlock = chunk.slice(foundIdx, endIdx).trim()
    // Only promote to inline card if it actually looks like styled/structured HTML (has style/class/tags)
    const looksStyled =
      foundTag === 'doctype' ||
      foundTag === 'html' ||
      foundTag === 'svg' ||
      foundTag === 'card' ||
      /<(?:style|script)[\s>]/i.test(htmlBlock) ||
      /\b(?:style|class|data-chatone-send|data-chatone-fill|data-chatpp-send|data-chatpp-fill)\s*=/i.test(htmlBlock) ||
      htmlBlock.includes('\n')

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
  // Match closed fenced code blocks (``` or ~~~)
  const fenceRe = /(^|\n)([ \t]*)(`{3,}|~{3,})([^\n]*)\n([\s\S]*?)\n\2\3(?=\n|$)/g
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
    const code = match[5]
    const shouldRenderInline =
      CARD_FENCE_LANGS.has(lang) ||
      (inlineHtmlMode === 'all-html' && HTML_FENCE_LANGS.has(lang))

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
