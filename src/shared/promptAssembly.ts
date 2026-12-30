import {
  formatMemoryTablesForInjection,
  type MemoryTableSelectionResult
} from './memoryTables'
import { applyPromptVariables } from './presets'
import type {
  ChatMessage,
  ConversationSettings,
  KeywordTrigger,
  MemoryEntry,
  MemoryTable,
  PromptPosition,
  PromptRole,
  RegexRule
} from './types'

export const MEMORY_MAX_COUNT = 200
export const MEMORY_CHAR_BUDGET = 32000
export const MAX_REGEX_INPUT_CHARS = 200_000

export interface MemoryBudgetOptions {
  maxCount?: number
  charBudget?: number
}

/**
 * Normalizes user-configured memory injection limits.
 * `0` means unlimited; undefined / invalid values fall back to generous defaults.
 */
export function resolveMemoryBudget(opts?: MemoryBudgetOptions): {
  maxCount: number
  charBudget: number
  rawMaxCount: number
  rawCharBudget: number
} {
  const rawMaxCount =
    typeof opts?.maxCount === 'number' && Number.isFinite(opts.maxCount) && opts.maxCount >= 0
      ? Math.round(opts.maxCount)
      : MEMORY_MAX_COUNT
  const rawCharBudget =
    typeof opts?.charBudget === 'number' && Number.isFinite(opts.charBudget) && opts.charBudget >= 0
      ? Math.round(opts.charBudget)
      : MEMORY_CHAR_BUDGET
  return {
    maxCount: rawMaxCount === 0 ? Infinity : rawMaxCount,
    charBudget: rawCharBudget === 0 ? Infinity : rawCharBudget,
    rawMaxCount,
    rawCharBudget
  }
}

const ALLOWED_REGEX_FLAGS = new Set(['g', 'i', 'm', 's', 'u'])

const CATEGORY_LABELS: Record<string, string> = {
  project: '项目',
  preference: '偏好',
  fact: '事实',
  character: '设定',
  rule: '规则'
}

export interface ActiveInjection {
  id: string
  name: string
  kind: 'entry' | 'trigger'
  role: PromptRole
  position: PromptPosition
  depth: number
  content: string
  reason?: string
}

export interface TriggerHitResult {
  triggerId: string
  name: string
  enabled: boolean
  matched: boolean
  keyword?: string
  excludedBy?: string
  stickyRemaining?: number
  reason: string
}

export interface RegexApplyResult {
  output: string
  matched: boolean
  matchedRuleNames: string[]
  skippedRuleNames: string[]
  truncated?: boolean
}

export interface MemorySelectionBlock {
  entries: MemoryEntry[]
  lines: string[]
  promptText: string
  injectedCount: number
  totalEnabled: number
  truncatedCount: number
  truncatedIds: string[]
  usedChars: number
  charBudget: number
}

export interface MemorySelectionResult {
  local: MemorySelectionBlock
  global: MemorySelectionBlock
  totalInjected: number
  totalEnabled: number
  truncatedCount: number
  truncatedIds: string[]
  usedChars: number
  charBudget: number
  maxCount: number
}

export interface PromptPreviewSection {
  id: string
  label: string
  content: string
  tokens: number
}

export interface PromptPreviewMessage {
  role: 'system' | 'user' | 'assistant'
  content: string
  source: 'history' | 'entry' | 'trigger'
  label?: string
  compacted?: boolean
  promptRegexApplied?: boolean
  tokens: number
}

export interface PromptPreviewResult {
  systemSections: PromptPreviewSection[]
  combinedSystemPrompt: string
  triggers: TriggerHitResult[]
  memoryStats: MemorySelectionResult
  tableStats: MemoryTableSelectionResult
  messages: PromptPreviewMessage[]
  promptRegexAppliedCount: number
  promptRegexSkippedRules: string[]
  tokenBreakdown: {
    sysTokens: number
    memTokens: number
    tableTokens: number
    triggerTokens: number
    histTokens: number
    attachmentTokens: number
    turnNoteTokens: number
    total: number
  }
}

export function detectRuntimeOsName(): string {
  if (typeof navigator === 'undefined') return 'Desktop'
  const ua = navigator.userAgent || ''
  if (/Android/i.test(ua)) return 'Android'
  if (/iPhone|iPad|iPod/i.test(ua)) return 'iOS'
  if (/Windows/i.test(ua)) return 'Windows'
  if (/Macintosh|Mac OS/i.test(ua)) return 'macOS'
  if (/Linux/i.test(ua)) return 'Linux'
  return 'Desktop'
}

export function estimateTokens(text: string): number {
  if (!text) return 0
  const cjk = (text.match(/[\u4e00-\u9fff\u3040-\u30ff]/g) ?? []).length
  const rest = Math.max(0, text.length - cjk)
  return Math.ceil(cjk / 1.45 + rest / 3.8)
}

export function sanitizeRegexFlags(raw?: string, forceGlobal = true): string {
  const seen = new Set<string>()
  for (const ch of raw ?? 'gs') {
    if (ALLOWED_REGEX_FLAGS.has(ch)) {
      if (!forceGlobal && ch === 'g') continue
      seen.add(ch)
    }
  }
  if (forceGlobal && !seen.has('g')) seen.add('g')
  return Array.from(seen).join('')
}

interface ParsedQuantifier {
  matched: boolean
  isUnbounded: boolean
  isVariable: boolean
  isOptional: boolean
  maxRepeat: number
  varMax: number
  endPos: number
}

function parseQuantifierAt(pattern: string, pos: number): ParsedQuantifier {
  const ch = pattern[pos]
  if (ch === '+' || ch === '*') {
    let endPos = pos + 1
    if (pattern[endPos] === '?' || pattern[endPos] === '+') endPos++
    return {
      matched: true,
      isUnbounded: true,
      isVariable: true,
      isOptional: ch === '*',
      maxRepeat: Infinity,
      varMax: Infinity,
      endPos
    }
  }
  if (ch === '?') {
    let endPos = pos + 1
    if (pattern[endPos] === '?' || pattern[endPos] === '+') endPos++
    return {
      matched: true,
      isUnbounded: false,
      isVariable: false,
      isOptional: true,
      maxRepeat: 1,
      varMax: 1,
      endPos
    }
  }
  if (ch === '{') {
    const m = /^\{(\d+)(?:,(\d*))?\}/.exec(pattern.slice(pos))
    if (m) {
      let endPos = pos + m[0].length
      if (pattern[endPos] === '?' || pattern[endPos] === '+') endPos++
      const minVal = Number(m[1])
      const hasComma = m[0].includes(',')
      const maxStr = m[2]
      if (hasComma && maxStr === '') {
        return {
          matched: true,
          isUnbounded: true,
          isVariable: true,
          isOptional: minVal === 0,
          maxRepeat: Infinity,
          varMax: Infinity,
          endPos
        }
      }
      const maxVal = hasComma ? Number(maxStr) : minVal
      const isVariable = hasComma && maxVal > minVal && maxVal >= 2
      return {
        matched: true,
        isUnbounded: false,
        isVariable,
        isOptional: minVal === 0 && maxVal === 1,
        maxRepeat: Number.isFinite(maxVal) ? maxVal : minVal,
        varMax: isVariable && Number.isFinite(maxVal) ? maxVal : 1,
        endPos
      }
    }
  }
  return {
    matched: false,
    isUnbounded: false,
    isVariable: false,
    isOptional: false,
    maxRepeat: 1,
    varMax: 1,
    endPos: pos
  }
}

function stripGroupPrefix(body: string): string {
  if (!body.startsWith('?')) return body
  if (body.startsWith('?:') || body.startsWith('?=') || body.startsWith('?!')) {
    return body.slice(2)
  }
  if (body.startsWith('?<=') || body.startsWith('?<!')) {
    return body.slice(3)
  }
  const named = /^\?<[^>]+>/.exec(body)
  if (named) return body.slice(named[0].length)
  return body
}

function splitTopLevelAlternation(body: string): string[] {
  const parts: string[] = []
  let start = 0
  let depth = 0
  let inCharClass = false
  let escaped = false
  for (let i = 0; i < body.length; i++) {
    const ch = body[i]
    if (escaped) {
      escaped = false
      continue
    }
    if (ch === '\\') {
      escaped = true
      continue
    }
    if (inCharClass) {
      if (ch === ']') inCharClass = false
      continue
    }
    if (ch === '[') {
      inCharClass = true
      continue
    }
    if (ch === '(') {
      depth++
    } else if (ch === ')') {
      if (depth > 0) depth--
    } else if (ch === '|' && depth === 0) {
      parts.push(body.slice(start, i))
      start = i + 1
    }
  }
  if (parts.length > 0) {
    parts.push(body.slice(start))
  }
  return parts
}

function extractLeadingAtomMatcher(branch: string): ((ch: string) => boolean) | null {
  if (!branch) return null
  if (branch.startsWith('\\.')) {
    return (ch) => ch === '.'
  }
  if (branch[0] === '.') {
    return (ch) => ch !== '\n' && ch !== '\r'
  }
  if (branch[0] === '\\' && branch.length >= 2) {
    const esc = branch[1]
    if (esc === 'w') return (ch) => /[a-zA-Z0-9_]/.test(ch)
    if (esc === 'W') return (ch) => !/[a-zA-Z0-9_]/.test(ch)
    if (esc === 'd') return (ch) => /[0-9]/.test(ch)
    if (esc === 'D') return (ch) => !/[0-9]/.test(ch)
    if (esc === 's') return (ch) => /\s/.test(ch)
    if (esc === 'S') return (ch) => !/\s/.test(ch)
    if (esc === 'n') return (ch) => ch === '\n'
    if (esc === 'r') return (ch) => ch === '\r'
    if (esc === 't') return (ch) => ch === '\t'
    return (ch) => ch === esc
  }
  if (branch[0] === '[') {
    let escaped = false
    for (let i = 1; i < branch.length; i++) {
      const ch = branch[i]
      if (escaped) {
        escaped = false
        continue
      }
      if (ch === '\\') {
        escaped = true
        continue
      }
      if (ch === ']') {
        const cls = branch.slice(0, i + 1)
        try {
          const re = new RegExp(`^${cls}$`)
          return (c) => re.test(c)
        } catch {
          return null
        }
      }
    }
    return null
  }
  if ('()^$*+?{}|'.includes(branch[0])) return null
  const first = branch[0]
  return (ch) => ch === first
}

function isPlainLiteralBranch(branch: string): boolean {
  return Boolean(branch) && !/[\\^$.|?*+()[\]{}]/.test(branch)
}

function hasOverlappingAlternation(rawGroupBody: string): boolean {
  const body = stripGroupPrefix(rawGroupBody)
  if (!body.includes('|')) return false
  const branches = splitTopLevelAlternation(body)
  if (branches.length < 2) return false

  const seen = new Set<string>()
  const matchers: Array<((ch: string) => boolean) | null> = []
  const sampleChars = Array.from({ length: 95 }, (_, i) => String.fromCharCode(32 + i))
  sampleChars.push('\t', '\n', '\r')

  for (const b of branches) {
    if (!b) return true // Empty branch inside a repeated group `(a|)+`
    if (seen.has(b)) return true // Exact duplicate `(a|a)+`
    // Literal prefix overlap like `(a|ab)+`, `(ab|a)+`, `(中|中文)+`
    if (isPlainLiteralBranch(b)) {
      for (const prev of seen) {
        if (isPlainLiteralBranch(prev) && (prev.startsWith(b) || b.startsWith(prev))) {
          return true
        }
      }
    }
    seen.add(b)
    matchers.push(extractLeadingAtomMatcher(b))
  }

  for (let i = 0; i < matchers.length; i++) {
    const mi = matchers[i]
    if (!mi) continue
    for (let j = i + 1; j < matchers.length; j++) {
      const mj = matchers[j]
      if (!mj) continue
      // Only treat as overlapping if branches share a matching leading char AND
      // at least one branch is a wildcard/class/shorthand or exact single-char duplicate
      const bi = branches[i]
      const bj = branches[j]
      if (bi === bj) return true
      const isWild = (s: string) =>
        s.startsWith('.') ||
        s.startsWith('[') ||
        /^\\[wWdDsS]/.test(s)
      if (isWild(bi) || isWild(bj)) {
        for (const ch of sampleChars) {
          if (mi(ch) && mj(ch)) return true
        }
        const extraChars = [bi[0], bj[0]].filter((c) => c && !'\\[.'.includes(c))
        for (const ch of extraChars) {
          if (mi(ch) && mj(ch)) return true
        }
      }
    }
  }
  return false
}

function readAtomAt(pattern: string, pos: number): { atom: string; endPos: number } | null {
  const ch = pattern[pos]
  if (!ch || ch === '(' || ch === ')' || ch === '|' || ch === '^' || ch === '$') return null
  if (ch === '\\' && pos + 1 < pattern.length) {
    return { atom: pattern.slice(pos, pos + 2), endPos: pos + 2 }
  }
  if (ch === '[') {
    let escaped = false
    for (let i = pos + 1; i < pattern.length; i++) {
      const c = pattern[i]
      if (escaped) {
        escaped = false
        continue
      }
      if (c === '\\') {
        escaped = true
        continue
      }
      if (c === ']') {
        return { atom: pattern.slice(pos, i + 1), endPos: i + 1 }
      }
    }
    return null
  }
  return { atom: ch, endPos: pos + 1 }
}

function unboundedAtomsOverlap(a: string, b: string): boolean {
  if (a === b) return true
  const ma = extractLeadingAtomMatcher(a)
  const mb = extractLeadingAtomMatcher(b)
  if (!ma || !mb) return false
  const sampleChars = Array.from({ length: 95 }, (_, i) => String.fromCharCode(32 + i))
  sampleChars.push('\t', '\n', '\r')
  for (const ch of sampleChars) {
    if (ma(ch) && mb(ch)) return true
  }
  if (a === '.' && mb(b[0]) && b[0] !== '\n' && b[0] !== '\r') return true
  if (b === '.' && ma(a[0]) && a[0] !== '\n' && a[0] !== '\r') return true
  return false
}

/**
 * Lightweight heuristic guard against nested unbounded/bounded quantifiers,
 * adjacent overlapping unbounded atoms, wildcard repeating groups, and overlapping
 * alternations (e.g. `(a+)+`, `((a+)b)+`, `.*.*`, `a+a+`, `(a{1,5}){20}`, `(a+){10}`,
 * `(a|a)+`, `(中|中文)+`, `(.*a){10}`).
 */
export function isSuspiciousRegexPattern(pattern: string): boolean {
  if (!pattern || pattern.length > 1000) return Boolean(pattern && pattern.length > 1000)
  interface GroupFrame {
    hasUnbounded: boolean
    hasVariable: boolean
    hasOptional: boolean
    hasOverlappingAlt: boolean
    varMax: number
    startIdx: number
    lastUnboundedAtom: string | null
  }
  const topFrame: GroupFrame = {
    hasUnbounded: false,
    hasVariable: false,
    hasOptional: false,
    hasOverlappingAlt: false,
    varMax: 1,
    startIdx: 0,
    lastUnboundedAtom: null
  }
  const stack: GroupFrame[] = []
  const currentFrame = () => (stack.length > 0 ? stack[stack.length - 1] : topFrame)

  for (let i = 0; i < pattern.length; i++) {
    const ch = pattern[i]
    if (ch === '|' || ch === '^' || ch === '$') {
      currentFrame().lastUnboundedAtom = null
      continue
    }
    if (ch === '(') {
      currentFrame().lastUnboundedAtom = null
      stack.push({
        hasUnbounded: false,
        hasVariable: false,
        hasOptional: false,
        hasOverlappingAlt: false,
        varMax: 1,
        startIdx: i + 1,
        lastUnboundedAtom: null
      })
      continue
    }
    if (ch === ')') {
      const frame = stack.pop()
      const outer = parseQuantifierAt(pattern, i + 1)
      if (frame) {
        const groupBody = pattern.slice(frame.startIdx, i)
        const altOverlap = frame.hasOverlappingAlt || hasOverlappingAlternation(groupBody)
        const outerRepeats = outer.isUnbounded || outer.maxRepeat >= 2
        if (outerRepeats) {
          if (frame.hasUnbounded) return true
          if (
            frame.hasVariable &&
            (outer.isUnbounded ||
              outer.maxRepeat >= 5 ||
              Math.pow(Math.max(2, frame.varMax), outer.maxRepeat) > 1024)
          ) {
            return true
          }
          if (frame.hasOptional && (outer.isUnbounded || outer.maxRepeat >= 15)) {
            return true
          }
          if (altOverlap) return true
        }
        const parent = currentFrame()
        if (stack.length > 0) {
          parent.hasUnbounded = parent.hasUnbounded || frame.hasUnbounded || outer.isUnbounded
          parent.hasVariable = parent.hasVariable || frame.hasVariable || outer.isVariable
          parent.hasOptional = parent.hasOptional || frame.hasOptional || outer.isOptional
          parent.hasOverlappingAlt = parent.hasOverlappingAlt || altOverlap
          if (frame.hasVariable || outer.isVariable) {
            const innerMax = frame.hasVariable ? Math.max(2, frame.varMax) : 1
            const outerFactor = Number.isFinite(outer.maxRepeat) ? Math.max(1, outer.maxRepeat) : 10000
            const nestedVarMax =
              frame.hasVariable && outerFactor >= 2
                ? Math.min(10000, Math.pow(innerMax, outerFactor))
                : Math.min(10000, innerMax * outerFactor)
            parent.varMax = Math.min(10000, Math.max(parent.varMax, nestedVarMax))
          }
        }
        if (!outer.isOptional) {
          parent.lastUnboundedAtom = null
        }
      }
      if (outer.matched) {
        i = outer.endPos - 1
      }
      continue
    }

    const atomInfo = readAtomAt(pattern, i)
    if (atomInfo) {
      const q = parseQuantifierAt(pattern, atomInfo.endPos)
      const cur = currentFrame()
      if (q.matched) {
        if (q.isUnbounded) {
          if (cur.lastUnboundedAtom && unboundedAtomsOverlap(cur.lastUnboundedAtom, atomInfo.atom)) {
            return true
          }
          cur.lastUnboundedAtom = atomInfo.atom
        } else if (!q.isOptional) {
          cur.lastUnboundedAtom = null
        }
        if (stack.length > 0) {
          if (q.isUnbounded) cur.hasUnbounded = true
          if (q.isVariable) {
            cur.hasVariable = true
            cur.varMax = Math.min(10000, Math.max(cur.varMax, q.varMax))
          }
          if (q.isOptional) cur.hasOptional = true
        }
        i = q.endPos - 1
      } else {
        cur.lastUnboundedAtom = null
        i = atomInfo.endPos - 1
      }
      continue
    }

    const q = parseQuantifierAt(pattern, i)
    if (q.matched) {
      const cur = currentFrame()
      if (stack.length > 0) {
        if (q.isUnbounded) cur.hasUnbounded = true
        if (q.isVariable) {
          cur.hasVariable = true
          cur.varMax = Math.min(10000, Math.max(cur.varMax, q.varMax))
        }
        if (q.isOptional) cur.hasOptional = true
      }
      i = q.endPos - 1
    }
  }
  return false
}

export function validateTriggerKeywordPattern(keyword: string): string | null {
  const kw = keyword.trim()
  if (!kw) return null
  const regexMatch = kw.match(/^\/(.+)\/([gimsuy]*)$/)
  if (!regexMatch) return null
  const body = regexMatch[1]
  if (isSuspiciousRegexPattern(body)) {
    return `可能存在性能风险的嵌套量词：${kw}`
  }
  try {
    new RegExp(body, sanitizeRegexFlags(regexMatch[2], false))
    return null
  } catch (err) {
    return err instanceof Error ? err.message : '正则语法错误'
  }
}

export function isRuleActiveForScope(rule: RegexRule, channel: 'display' | 'prompt'): boolean {
  const scope = rule.scope ?? 'display'
  if (scope === 'both') return true
  return scope === channel
}

export function applySafeRegexRules(
  text: string,
  rules: RegexRule[],
  channel: 'display' | 'prompt'
): RegexApplyResult {
  if (!text || !rules.length) {
    return { output: text, matched: false, matchedRuleNames: [], skippedRuleNames: [] }
  }
  if (text.length > MAX_REGEX_INPUT_CHARS) {
    return {
      output: text,
      matched: false,
      matchedRuleNames: [],
      skippedRuleNames: ['文本过长已跳过正则'],
      truncated: true
    }
  }

  let current = text
  let matched = false
  let truncated = false
  const matchedRuleNames: string[] = []
  const skippedRuleNames: string[] = []

  for (const rule of rules) {
    if (!rule.enabled || !rule.pattern) continue
    if (!isRuleActiveForScope(rule, channel)) continue
    if (current.length > MAX_REGEX_INPUT_CHARS) {
      skippedRuleNames.push(`${rule.name || '规则'} (文本超长已跳过)`)
      truncated = true
      break
    }
    if (isSuspiciousRegexPattern(rule.pattern)) {
      skippedRuleNames.push(rule.name || rule.pattern.slice(0, 20))
      continue
    }
    try {
      const flags = sanitizeRegexFlags(rule.flags, true)
      const re = new RegExp(rule.pattern, flags)
      const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now()
      const next = current.replace(re, rule.replacement)
      const elapsed = (typeof performance !== 'undefined' ? performance.now() : Date.now()) - t0
      if (elapsed > 150) {
        skippedRuleNames.push(`${rule.name || '规则'} (耗时${Math.round(elapsed)}ms)`)
        continue
      }
      if (next !== current) {
        if (next.length > MAX_REGEX_INPUT_CHARS * 2) {
          skippedRuleNames.push(`${rule.name || '规则'} (输出超长已跳过)`)
          truncated = true
          continue
        }
        matched = true
        matchedRuleNames.push(rule.name || '未命名规则')
        current = next
      }
    } catch {
      skippedRuleNames.push(rule.name || '语法错误规则')
    }
  }

  return {
    output: current,
    matched,
    matchedRuleNames,
    skippedRuleNames,
    ...(truncated ? { truncated: true } : {})
  }
}

interface TextCodeSegment {
  text: string
  isCode: boolean
}

function splitMarkdownFences(raw: string): TextCodeSegment[] {
  if (!raw) return []
  const out: TextCodeSegment[] = []
  const lines = raw.match(/[^\n]*\n|[^\n]+/g) ?? [raw]
  let buf = ''
  let inFence = false
  let fenceChar = ''
  let fenceLen = 0

  const flush = (isCode: boolean) => {
    if (buf) {
      out.push({ text: buf, isCode })
      buf = ''
    }
  }

  for (const line of lines) {
    const trimmedLine = line.replace(/\r?\n$/, '')
    if (!inFence) {
      const openMatch = /^[ \t]*(`{3,}|~{3,})/.exec(trimmedLine)
      if (openMatch) {
        const marker = openMatch[1]
        const ch = marker[0]
        const after = trimmedLine.slice(openMatch[0].length)
        // Backtick info strings cannot contain backticks (CommonMark)
        if (ch === '~' || !after.includes('`')) {
          flush(false)
          inFence = true
          fenceChar = ch
          fenceLen = marker.length
          buf += line
          continue
        }
      }
      buf += line
    } else {
      buf += line
      const closeMatch = new RegExp(`^[ \\t]*${fenceChar}{${fenceLen},}[ \\t]*$`).exec(trimmedLine)
      if (closeMatch) {
        flush(true)
        inFence = false
        fenceChar = ''
        fenceLen = 0
      }
    }
  }
  flush(inFence)
  return out
}

function splitInlineBackticks(chunk: string): TextCodeSegment[] {
  if (!chunk || !chunk.includes('`')) return chunk ? [{ text: chunk, isCode: false }] : []
  const out: TextCodeSegment[] = []
  let cursor = 0
  let plainStart = 0
  const len = chunk.length

  while (cursor < len) {
    const tickIdx = chunk.indexOf('`', cursor)
    if (tickIdx === -1) break
    let runEnd = tickIdx
    while (runEnd < len && chunk[runEnd] === '`') runEnd++
    const runLen = runEnd - tickIdx

    // Find matching closing run of exact same length
    let search = runEnd
    let closeStart = -1
    let closeEnd = -1
    while (search < len) {
      const nextTick = chunk.indexOf('`', search)
      if (nextTick === -1) break
      let nextEnd = nextTick
      while (nextEnd < len && chunk[nextEnd] === '`') nextEnd++
      if (nextEnd - nextTick === runLen) {
        closeStart = nextTick
        closeEnd = nextEnd
        break
      }
      search = nextEnd
    }

    if (closeStart !== -1) {
      if (tickIdx > plainStart) {
        out.push({ text: chunk.slice(plainStart, tickIdx), isCode: false })
      }
      out.push({ text: chunk.slice(tickIdx, closeEnd), isCode: true })
      cursor = closeEnd
      plainStart = closeEnd
    } else {
      cursor = runEnd
    }
  }

  if (plainStart < len) {
    out.push({ text: chunk.slice(plainStart), isCode: false })
  }
  return out
}

function splitMarkdownCodeSegments(text: string): TextCodeSegment[] {
  const out: TextCodeSegment[] = []
  for (const seg of splitMarkdownFences(text)) {
    if (seg.isCode) out.push(seg)
    else out.push(...splitInlineBackticks(seg.text))
  }
  return out
}

/**
 * Applies regex replacement rules only to non-code portions of Markdown text,
 * preserving fenced code blocks (``` / ~~~) and inline backtick code spans verbatim.
 */
export function applySafeRegexRulesOutsideCode(
  text: string,
  rules: RegexRule[],
  channel: 'display' | 'prompt'
): RegexApplyResult {
  if (!text || !rules.length) {
    return { output: text, matched: false, matchedRuleNames: [], skippedRuleNames: [] }
  }
  const hasActiveRule = rules.some((r) => r.enabled && r.pattern && isRuleActiveForScope(r, channel))
  if (!hasActiveRule) {
    return { output: text, matched: false, matchedRuleNames: [], skippedRuleNames: [] }
  }
  if (text.length > MAX_REGEX_INPUT_CHARS) {
    return {
      output: text,
      matched: false,
      matchedRuleNames: [],
      skippedRuleNames: ['文本过长已跳过正则'],
      truncated: true
    }
  }

  const segments = splitMarkdownCodeSegments(text)
  const parts: string[] = []
  let matched = false
  let truncated = false
  const matchedSet = new Set<string>()
  const skippedSet = new Set<string>()
  let cumulativeLength = 0

  for (const seg of segments) {
    if (seg.isCode || truncated) {
      parts.push(seg.text)
      cumulativeLength += seg.text.length
      continue
    }
    if (cumulativeLength > MAX_REGEX_INPUT_CHARS) {
      skippedSet.add('文本过长已跳过后续正则')
      truncated = true
      parts.push(seg.text)
      cumulativeLength += seg.text.length
      continue
    }
    const res = applySafeRegexRules(seg.text, rules, channel)
    if (res.matched) {
      matched = true
      for (const name of res.matchedRuleNames) matchedSet.add(name)
    }
    for (const s of res.skippedRuleNames) skippedSet.add(s)
    if (res.truncated) truncated = true
    if (cumulativeLength + res.output.length > MAX_REGEX_INPUT_CHARS * 2) {
      skippedSet.add('输出超长已跳过后续正则')
      truncated = true
      parts.push(seg.text)
      cumulativeLength += seg.text.length
    } else {
      parts.push(res.output)
      cumulativeLength += res.output.length
    }
  }

  return {
    output: parts.join(''),
    matched,
    matchedRuleNames: Array.from(matchedSet),
    skippedRuleNames: Array.from(skippedSet),
    ...(truncated ? { truncated: true } : {})
  }
}

export function sanitizeUserMessageForPrompt(
  msg: ChatMessage,
  rules: RegexRule[]
): { msg: ChatMessage; regexRes: RegexApplyResult } {
  const baseRes = applySafeRegexRulesOutsideCode(msg.content, rules, 'prompt')
  let matched = baseRes.matched
  let truncated = Boolean(baseRes.truncated)
  const matchedSet = new Set<string>(baseRes.matchedRuleNames)
  const skippedSet = new Set<string>(baseRes.skippedRuleNames)
  let attachmentsChanged = false

  const nextAttachments = msg.attachments?.map((att) => {
    if (att.type !== 'file' || !att.extractedText) return att
    const attRes = applySafeRegexRulesOutsideCode(att.extractedText, rules, 'prompt')
    if (attRes.matched) {
      matched = true
      for (const name of attRes.matchedRuleNames) matchedSet.add(name)
    }
    for (const s of attRes.skippedRuleNames) skippedSet.add(s)
    if (attRes.truncated) truncated = true
    if (attRes.output !== att.extractedText) {
      attachmentsChanged = true
      return { ...att, extractedText: attRes.output }
    }
    return att
  })

  const changed = baseRes.output !== msg.content || attachmentsChanged
  return {
    msg: changed
      ? {
          ...msg,
          content: baseRes.output,
          ...(attachmentsChanged ? { attachments: nextAttachments } : {})
        }
      : msg,
    regexRes: {
      output: baseRes.output,
      matched,
      matchedRuleNames: Array.from(matchedSet),
      skippedRuleNames: Array.from(skippedSet),
      ...(truncated ? { truncated: true } : {})
    }
  }
}

export function buildUserTextWithAttachments(msg: ChatMessage): string {
  const parts: string[] = []
  if (msg.content) parts.push(msg.content)
  for (const att of msg.attachments ?? []) {
    if (att.type === 'file' && att.extractedText) {
      parts.push(`\n\n[附件文件: ${att.name}]\n\`\`\`\n${att.extractedText}\n\`\`\``)
    }
  }
  return parts.join('\n')
}

export function matchesTriggerKeyword(keyword: string, haystack: string): boolean {
  const kw = keyword.trim()
  if (!kw || !haystack) return false
  const regexMatch = kw.match(/^\/(.+)\/([gimsuy]*)$/)
  if (regexMatch) {
    const body = regexMatch[1]
    if (isSuspiciousRegexPattern(body)) return false
    const target =
      haystack.length > MAX_REGEX_INPUT_CHARS ? haystack.slice(0, MAX_REGEX_INPUT_CHARS) : haystack
    try {
      const flags = sanitizeRegexFlags(regexMatch[2], false)
      return new RegExp(body, flags).test(target)
    } catch {
      return false
    }
  }
  return haystack.toLowerCase().includes(kw.toLowerCase())
}

function findFirstMatch(keywords: string[] | undefined, haystack: string): string | undefined {
  if (!keywords?.length || !haystack) return undefined
  for (const raw of keywords) {
    const kw = raw.trim()
    if (!kw) continue
    if (matchesTriggerKeyword(kw, haystack)) return kw
  }
  return undefined
}

export function evaluateTriggerMatch(
  trig: KeywordTrigger,
  nonSystemMessages: ChatMessage[]
): TriggerHitResult {
  const baseName = trig.name || '关键词规则'
  if (!trig.enabled) {
    return { triggerId: trig.id, name: baseName, enabled: false, matched: false, reason: '已停用' }
  }
  if (!trig.content?.trim()) {
    return { triggerId: trig.id, name: baseName, enabled: true, matched: false, reason: '内容为空' }
  }
  const activeKeywords = (trig.keywords ?? []).map((k) => k.trim()).filter(Boolean)
  if (activeKeywords.length === 0) {
    return { triggerId: trig.id, name: baseName, enabled: true, matched: false, reason: '未设置触发词' }
  }
  if (nonSystemMessages.length === 0) {
    return { triggerId: trig.id, name: baseName, enabled: true, matched: false, reason: '暂无消息' }
  }

  const scannableMessages = nonSystemMessages.filter(
    (m) => !(m.role === 'assistant' && (Boolean(m.error) || !m.content?.trim()))
  )
  if (scannableMessages.length === 0) {
    return { triggerId: trig.id, name: baseName, enabled: true, matched: false, reason: '暂无有效消息' }
  }

  const scanDepth = Math.max(1, Math.round(trig.scanDepth ?? 4))
  const recentText = scannableMessages
    .slice(-scanDepth)
    .map(buildUserTextWithAttachments)
    .join('\n')

  const excludedNow = findFirstMatch(trig.excludeKeywords, recentText)
  if (excludedNow) {
    return {
      triggerId: trig.id,
      name: baseName,
      enabled: true,
      matched: false,
      excludedBy: excludedNow,
      reason: `命中排除词「${excludedNow}」`
    }
  }

  const hitNow = findFirstMatch(activeKeywords, recentText)
  if (hitNow) {
    return {
      triggerId: trig.id,
      name: baseName,
      enabled: true,
      matched: true,
      keyword: hitNow,
      reason: `命中「${hitNow}」`
    }
  }

  const stickyTurns = Math.max(0, Math.round(trig.stickyTurns ?? 0))
  if (stickyTurns > 0) {
    // Partition conversation into turns (including an opening assistant greeting if present).
    const turnStarts: number[] = []
    if (scannableMessages[0].role !== 'user') {
      turnStarts.push(0)
    }
    for (let i = 0; i < scannableMessages.length; i++) {
      if (scannableMessages[i].role === 'user') turnStarts.push(i)
    }
    const lastTurnIdx = turnStarts.length - 1
    for (let k = 1; k <= stickyTurns; k++) {
      const turnIdx = lastTurnIdx - k
      if (turnIdx < 0) break
      const start = turnStarts[turnIdx]
      const end = turnIdx + 1 < turnStarts.length ? turnStarts[turnIdx + 1] : scannableMessages.length
      const turnText = scannableMessages
        .slice(start, end)
        .map(buildUserTextWithAttachments)
        .join('\n')
      if (findFirstMatch(trig.excludeKeywords, turnText)) {
        break
      }
      const prevHit = findFirstMatch(activeKeywords, turnText)
      if (prevHit) {
        const remaining = stickyTurns - k + 1
        return {
          triggerId: trig.id,
          name: baseName,
          enabled: true,
          matched: true,
          keyword: prevHit,
          stickyRemaining: remaining,
          reason: `持续生效（剩 ${remaining} 轮 · 原命中「${prevHit}」）`
        }
      }
    }
  }

  return {
    triggerId: trig.id,
    name: baseName,
    enabled: true,
    matched: false,
    reason: `近 ${scanDepth} 条未命中`
  }
}

export function collectActiveInjections(
  settings: ConversationSettings,
  nonSystemMessages: ChatMessage[],
  osName: string,
  modelId: string,
  assistantName?: string
): { injections: ActiveInjection[]; triggerHits: TriggerHitResult[] } {
  const injections: ActiveInjection[] = []
  const triggerHits: TriggerHitResult[] = []
  const varExtra = {
    model: modelId,
    user: '用户',
    ...(assistantName ? { assistant: assistantName } : {})
  }

  for (const entry of settings.entries ?? []) {
    if (!entry.enabled || !entry.content?.trim()) continue
    const resolved = applyPromptVariables(entry.content.trim(), osName, varExtra)
    if (!resolved) continue
    injections.push({
      id: entry.id,
      name: entry.name || '模块化条目',
      kind: 'entry',
      role: entry.role || 'system',
      position: entry.position || 'top',
      depth: Math.max(0, Math.round(entry.depth ?? 0)),
      content: resolved
    })
  }

  for (const trig of settings.triggers ?? []) {
    const hit = evaluateTriggerMatch(trig, nonSystemMessages)
    triggerHits.push(hit)
    if (!hit.matched) continue
    const resolved = applyPromptVariables(trig.content.trim(), osName, varExtra)
    if (!resolved) continue
    injections.push({
      id: trig.id,
      name: trig.name || '关键词规则',
      kind: 'trigger',
      role: trig.role || 'system',
      position: trig.position || 'depth',
      depth: Math.max(0, Math.round(trig.depth ?? 1)),
      content: resolved,
      reason: hit.reason
    })
  }

  return { injections, triggerHits }
}

function formatMemoryBlock(
  candidates: MemoryEntry[],
  headerTitle: string,
  headerDesc: string,
  maxCount: number,
  charBudget: number,
  allowFirstOverflow = true
): MemorySelectionBlock {
  const sorted = [...candidates]
    .filter((m) => m.enabled && m.content.trim())
    .sort((a, b) => Number(Boolean(b.pinned)) - Number(Boolean(a.pinned)) || b.updatedAt - a.updatedAt)

  const isUnlimitedCount = maxCount === Infinity
  const isUnlimitedChars = charBudget === Infinity
  const headerText = `[${headerTitle}]\n${headerDesc}`
  const entries: MemoryEntry[] = []
  const lines: string[] = []
  const truncatedIds: string[] = []
  let remaining = isUnlimitedChars ? Infinity : Math.max(0, charBudget)

  for (let i = 0; i < sorted.length; i++) {
    const mem = sorted[i]
    const cat = CATEGORY_LABELS[mem.category] ?? '记忆'
    const pinTag = mem.pinned ? '·置顶' : ''
    const line = `- [${cat}${pinTag}] ${mem.title ? `${mem.title}：` : ''}${mem.content.trim()}`
    const overCount = !isUnlimitedCount && (entries.length >= maxCount || maxCount <= 0)
    const mustAllowFirst = allowFirstOverflow && lines.length === 0
    const addCost = lines.length === 0 ? headerText.length + 1 + line.length : 1 + line.length
    const overBudget = !isUnlimitedChars && !mustAllowFirst && remaining - addCost < 0
    if (overCount || overBudget) {
      truncatedIds.push(mem.id)
      continue
    }
    entries.push(mem)
    lines.push(line)
    if (!isUnlimitedChars) remaining -= addCost
  }

  const promptText = lines.length > 0 ? `${headerText}\n${lines.join('\n')}` : ''

  return {
    entries,
    lines,
    promptText,
    injectedCount: entries.length,
    totalEnabled: sorted.length,
    truncatedCount: truncatedIds.length,
    truncatedIds,
    usedChars: promptText.length,
    charBudget: isUnlimitedChars ? 0 : Math.max(0, charBudget)
  }
}

export function isLocalMemory(mem: MemoryEntry, conversationId?: string): boolean {
  if (mem.scope !== 'conversation') return false
  if (!conversationId) return true
  return mem.conversationId === conversationId
}

export function selectMemoriesForInjection(
  allMemories: MemoryEntry[],
  conversationId: string | undefined,
  globalEnabled: boolean,
  convDisableGlobal: boolean,
  reservedChars = 0,
  budgetOpts?: MemoryBudgetOptions
): MemorySelectionResult {
  const budget = resolveMemoryBudget(budgetOpts)
  const localCandidates = conversationId
    ? allMemories.filter((m) => m.scope === 'conversation' && m.conversationId === conversationId)
    : []

  const globalCandidates =
    globalEnabled && !convDisableGlobal
      ? allMemories.filter((m) => (m.scope ?? 'global') !== 'conversation')
      : []

  const local = formatMemoryBlock(
    localCandidates,
    '本对话专属记忆',
    '以下是仅对当前对话生效的关键约定与状态，请优先衔接：',
    budget.maxCount,
    budget.charBudget,
    true
  )
  const remainingCount = budget.maxCount === Infinity ? Infinity : Math.max(0, budget.maxCount - local.injectedCount)
  const remainingBudget =
    budget.charBudget === Infinity
      ? Infinity
      : Math.max(0, budget.charBudget - local.usedChars - Math.max(0, reservedChars))
  const canOverflowGlobal = local.usedChars === 0 && local.truncatedCount === 0 && reservedChars <= 0

  const global = formatMemoryBlock(
    globalCandidates,
    '全局共享记忆库（跨对话与子 Agent 自动共享）',
    '以下是用户沉淀的持久化跨窗口上下文，请在回答时自然衔接，无需用户重复说明：',
    remainingCount,
    remainingBudget,
    canOverflowGlobal
  )

  return {
    local,
    global,
    totalInjected: local.injectedCount + global.injectedCount,
    totalEnabled: local.totalEnabled + global.totalEnabled,
    truncatedCount: local.truncatedCount + global.truncatedCount,
    truncatedIds: [...local.truncatedIds, ...global.truncatedIds],
    usedChars: local.usedChars + global.usedChars,
    charBudget: budget.rawCharBudget,
    maxCount: budget.rawMaxCount
  }
}

/**
 * Unified priority injection across local memories > memory tables > global memories
 * sharing the user-configurable budget (`0` = unlimited) so long conversations stay predictable.
 */
export function selectMemoriesAndTablesForInjection(
  allMemories: MemoryEntry[],
  tables: MemoryTable[] | undefined,
  conversationId: string | undefined,
  globalEnabled: boolean,
  convDisableGlobal: boolean,
  budgetOpts?: MemoryBudgetOptions
): { memoryStats: MemorySelectionResult; tableStats: MemoryTableSelectionResult } {
  const budget = resolveMemoryBudget(budgetOpts)
  const localCandidates = conversationId
    ? allMemories.filter((m) => m.scope === 'conversation' && m.conversationId === conversationId)
    : []

  const local = formatMemoryBlock(
    localCandidates,
    '本对话专属记忆',
    '以下是仅对当前对话生效的关键约定与状态，请优先衔接：',
    budget.maxCount,
    budget.charBudget,
    true
  )
  const remainingAfterLocal =
    budget.charBudget === Infinity ? Infinity : Math.max(0, budget.charBudget - local.usedChars)
  const tableStats = formatMemoryTablesForInjection(tables, remainingAfterLocal)
  const remainingAfterTables =
    budget.charBudget === Infinity
      ? Infinity
      : Math.max(0, remainingAfterLocal - tableStats.usedChars)

  const globalCandidates =
    globalEnabled && !convDisableGlobal
      ? allMemories.filter((m) => (m.scope ?? 'global') !== 'conversation')
      : []

  const remainingCount = budget.maxCount === Infinity ? Infinity : Math.max(0, budget.maxCount - local.injectedCount)
  const allowGlobalOverflow =
    local.usedChars === 0 &&
    local.truncatedCount === 0 &&
    tableStats.usedChars === 0 &&
    tableStats.totalRows === 0 &&
    !tableStats.truncated

  const global = formatMemoryBlock(
    globalCandidates,
    '全局共享记忆库（跨对话与子 Agent 自动共享）',
    '以下是用户沉淀的持久化跨窗口上下文，请在回答时自然衔接，无需用户重复说明：',
    remainingCount,
    remainingAfterTables,
    allowGlobalOverflow
  )

  return {
    memoryStats: {
      local,
      global,
      totalInjected: local.injectedCount + global.injectedCount,
      totalEnabled: local.totalEnabled + global.totalEnabled,
      truncatedCount: local.truncatedCount + global.truncatedCount,
      truncatedIds: [...local.truncatedIds, ...global.truncatedIds],
      usedChars: local.usedChars + tableStats.usedChars + global.usedChars,
      charBudget: budget.rawCharBudget,
      maxCount: budget.rawMaxCount
    },
    tableStats
  }
}

const REGEX_PREV_KEYWORDS = new Set(['return', 'case', 'throw', 'typeof', 'in', 'of'])
const REGEX_PREV_PUNCT = new Set(['(', ',', '=', ':', '[', '!', '&', '|', '?', '{', '}', ';'])

function canStartRegexLiteral(prevToken: string, prevTokenIsNewline: boolean): boolean {
  if (!prevToken) return true
  if (prevTokenIsNewline) return true
  if (REGEX_PREV_PUNCT.has(prevToken)) return true
  if (REGEX_PREV_KEYWORDS.has(prevToken)) return true
  return false
}

function findScriptCloseTagEnd(src: string, contentStart: number): number {
  const len = src.length
  let inStr: string | null = null
  let inRegex = false
  let inRegexCharClass = false
  let escaped = false
  let inLineComment = false
  let inBlockComment = false
  let prevToken = ''
  let prevTokenIsNewline = true

  for (let i = contentStart; i < len; i++) {
    const ch = src[i]
    const next = src[i + 1]
    if (inLineComment) {
      if (ch === '\n' || ch === '\r') {
        inLineComment = false
        prevTokenIsNewline = true
      }
      continue
    }
    if (inBlockComment) {
      if (ch === '*' && next === '/') {
        inBlockComment = false
        i++
      }
      continue
    }
    if (inRegex) {
      if (escaped) {
        escaped = false
        continue
      }
      if (ch === '\\') {
        escaped = true
        continue
      }
      if (inRegexCharClass) {
        if (ch === ']') inRegexCharClass = false
        continue
      }
      if (ch === '[') {
        inRegexCharClass = true
        continue
      }
      if (ch === '/') {
        inRegex = false
        prevToken = '/'
        prevTokenIsNewline = false
        continue
      }
      if (ch === '\n' || ch === '\r') {
        // Unterminated regex literal ends at newline in JS
        inRegex = false
        prevTokenIsNewline = true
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
        prevToken = 'str'
        prevTokenIsNewline = false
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
    if (ch === '/' && canStartRegexLiteral(prevToken, prevTokenIsNewline)) {
      inRegex = true
      inRegexCharClass = false
      escaped = false
      continue
    }
    if (ch === '"' || ch === '\'' || ch === '`') {
      inStr = ch
      continue
    }
    if (ch === '<' && next === '/') {
      const m = /^<\/script\s*>/i.exec(src.slice(i, i + 16))
      if (m) {
        return i
      }
    }
    if (ch === '\n' || ch === '\r') {
      prevTokenIsNewline = true
      continue
    }
    if (ch === ' ' || ch === '\t' || ch === '\f' || ch === '\v') {
      continue
    }
    if (/[A-Za-z_$]/.test(ch)) {
      let end = i + 1
      while (end < len && /[A-Za-z0-9_$]/.test(src[end])) end++
      prevToken = src.slice(i, end)
      prevTokenIsNewline = false
      i = end - 1
      continue
    }
    prevToken = ch
    prevTokenIsNewline = false
  }
  return -1
}

function compactHtmlChunk(chunk: string): string {
  if (!/<(?:style|script)[\s>]/i.test(chunk)) return chunk
  const tagRe = /<(style|script)\b[^>]*>/gi
  let out = ''
  let cursor = 0
  let match: RegExpExecArray | null

  while ((match = tagRe.exec(chunk)) !== null) {
    if (match.index < cursor) continue
    const tag = match[1].toLowerCase()
    const contentStart = match.index + match[0].length
    let closeStart = -1
    let closeEnd = -1

    if (tag === 'script') {
      closeStart = findScriptCloseTagEnd(chunk, contentStart)
      if (closeStart !== -1) {
        const cm = /^<\/script\s*>/i.exec(chunk.slice(closeStart, closeStart + 16))
        if (cm) closeEnd = closeStart + cm[0].length
      }
    } else {
      const rest = chunk.slice(contentStart)
      const cm = /<\/style\s*>/i.exec(rest)
      if (cm) {
        closeStart = contentStart + cm.index
        closeEnd = closeStart + cm[0].length
      }
    }

    if (closeStart === -1 || closeEnd === -1) {
      // Unclosed tag: keep as-is and advance past opening tag
      continue
    }

    const innerLen = closeStart - contentStart
    out += chunk.slice(cursor, match.index)
    if (innerLen > 400) {
      out +=
        tag === 'style'
          ? '<style>/* CSS样式已省略 */</style>'
          : '<script>/* JS脚本已省略 */</script>'
    } else {
      out += chunk.slice(match.index, closeEnd)
    }
    cursor = closeEnd
    tagRe.lastIndex = closeEnd
  }

  out += chunk.slice(cursor)
  return out
}

/**
 * Keep the latest 2 assistant messages verbatim so active H5 cards stay intact;
 * in older assistant messages, trim bulky `<style>`/`<script>` boilerplate (>400 chars),
 * skipping fenced code blocks, inline code spans, and literals inside `<script>`.
 */
export function compactOldHtmlBoilerplate(raw: string): string {
  if (!/<(?:style|script)[\s>]/i.test(raw)) return raw
  return splitMarkdownCodeSegments(raw)
    .map((seg) => (seg.isCode ? seg.text : compactHtmlChunk(seg.text)))
    .join('')
}

export function formatTurnNoteBlock(turnNote?: string): string {
  const clean = turnNote?.trim()
  if (!clean) return ''
  return `[本轮临时叮嘱（仅对本轮回复生效，完成后自动清除）]\n${clean}`
}

export function assemblePromptPreview(params: {
  conversationId: string
  messages: ChatMessage[]
  settings: ConversationSettings
  globalSystemPrompt?: string
  enableGlobalMemory: boolean
  memoryMaxCount?: number
  memoryCharBudget?: number
  memories: MemoryEntry[]
  memoryTables?: MemoryTable[]
  globalRegexRules?: RegexRule[]
  turnNote?: string
  osName: string
  modelId: string
  assistantName?: string
}): PromptPreviewResult {
  const varExtra = {
    model: params.modelId,
    user: '用户',
    ...(params.assistantName ? { assistant: params.assistantName } : {})
  }
  const nonSystemMessages = params.messages.filter((m) => m.role !== 'system')
  const { injections, triggerHits } = collectActiveInjections(
    params.settings,
    nonSystemMessages,
    params.osName,
    params.modelId,
    params.assistantName
  )
  const { memoryStats, tableStats } = selectMemoriesAndTablesForInjection(
    params.memories,
    params.memoryTables,
    params.conversationId,
    params.enableGlobalMemory,
    Boolean(params.settings.disableGlobalMemory),
    {
      maxCount: params.memoryMaxCount,
      charBudget: params.memoryCharBudget
    }
  )
  const combinedRules = [
    ...(params.globalRegexRules ?? []),
    ...(params.settings.regexRules ?? [])
  ]

  const systemSections: PromptPreviewSection[] = []
  let sysTokens = 0
  let memTokens = 0
  let tableTokens = 0
  let triggerTokens = 0
  let turnNoteTokens = 0

  if (params.globalSystemPrompt?.trim()) {
    const text = applyPromptVariables(params.globalSystemPrompt.trim(), params.osName, varExtra)
    const tokens = estimateTokens(text)
    sysTokens += tokens
    systemSections.push({ id: 'global-sys', label: '全局系统提示词', content: text, tokens })
  }

  if (params.settings.systemPrompt?.trim()) {
    const text = applyPromptVariables(params.settings.systemPrompt.trim(), params.osName, varExtra)
    const tokens = estimateTokens(text)
    sysTokens += tokens
    systemSections.push({ id: 'conv-sys', label: '当前预设 / 对话系统提示词', content: text, tokens })
  }

  for (const inj of injections) {
    if (inj.position === 'top' && inj.role === 'system') {
      const tokens = estimateTokens(inj.content)
      if (inj.kind === 'trigger') triggerTokens += tokens
      else sysTokens += tokens
      systemSections.push({
        id: `top-${inj.id}`,
        label: inj.kind === 'trigger' ? `触发命中 · ${inj.name}` : `条目 · ${inj.name}`,
        content: inj.content,
        tokens
      })
    }
  }

  if (memoryStats.local.promptText) {
    const tokens = estimateTokens(memoryStats.local.promptText)
    memTokens += tokens
    systemSections.push({
      id: 'local-mem',
      label: `本对话记忆 (${memoryStats.local.injectedCount}/${memoryStats.local.totalEnabled})`,
      content: memoryStats.local.promptText,
      tokens
    })
  }

  if (tableStats.promptText) {
    const tokens = estimateTokens(tableStats.promptText)
    tableTokens += tokens
    systemSections.push({
      id: 'memory-tables',
      label: `结构化记忆表 (${tableStats.injectedTableCount} 表 · ${tableStats.injectedRowCount}/${tableStats.totalRows} 行)`,
      content: tableStats.promptText,
      tokens
    })
  }

  if (memoryStats.global.promptText) {
    const tokens = estimateTokens(memoryStats.global.promptText)
    memTokens += tokens
    systemSections.push({
      id: 'global-mem',
      label: `全局共享记忆 (${memoryStats.global.injectedCount}/${memoryStats.global.totalEnabled})`,
      content: memoryStats.global.promptText,
      tokens
    })
  }

  for (const m of params.messages) {
    if (m.role === 'system' && m.content?.trim()) {
      const content = m.content.trim()
      const tokens = estimateTokens(content)
      sysTokens += tokens
      systemSections.push({
        id: `msg-sys-${m.id}`,
        label: '历史内嵌系统消息',
        content,
        tokens
      })
    }
  }

  const turnNoteBlock = formatTurnNoteBlock(params.turnNote)
  if (turnNoteBlock) {
    const tokens = estimateTokens(turnNoteBlock)
    turnNoteTokens += tokens
    systemSections.push({
      id: 'turn-note',
      label: '本轮临时叮嘱（阅后即焚）',
      content: turnNoteBlock,
      tokens
    })
  }

  const maxContext = params.settings.contextMessages ?? 20
  const trimmed =
    maxContext > 0 && nonSystemMessages.length > maxContext
      ? nonSystemMessages.slice(-maxContext)
      : [...nonSystemMessages]
  const filtered = trimmed.filter(
    (m) => m.role === 'user' || (m.role === 'assistant' && Boolean(m.content?.trim()))
  )

  let assistantSeen = 0
  const compactFlags = new Array<boolean>(filtered.length).fill(false)
  for (let i = filtered.length - 1; i >= 0; i--) {
    if (filtered[i].role === 'assistant' && ++assistantSeen > 2) {
      compactFlags[i] = true
    }
  }

  let histTokens = 0
  let attachmentTokens = 0
  let promptRegexAppliedCount = 0
  const skippedRulesSet = new Set<string>()

  const baseMessages: PromptPreviewMessage[] = filtered.map((m, i) => {
    if (m.role === 'user') {
      const { msg: sanitizedMsg, regexRes } = sanitizeUserMessageForPrompt(m, combinedRules)
      if (regexRes.matched) promptRegexAppliedCount++
      for (const s of regexRes.skippedRuleNames) skippedRulesSet.add(s)

      const wrappedText = buildUserTextWithAttachments(sanitizedMsg)
      const contentOnlyTokens = estimateTokens(sanitizedMsg.content)
      const bodyTokens = contentOnlyTokens + 12
      histTokens += bodyTokens

      const imageCount = (sanitizedMsg.attachments ?? []).filter((a) => a.type === 'image').length
      const attTok = Math.max(0, estimateTokens(wrappedText) - contentOnlyTokens) + imageCount * 256
      attachmentTokens += attTok

      return {
        role: 'user',
        content: wrappedText,
        source: 'history',
        compacted: false,
        promptRegexApplied: regexRes.matched,
        tokens: bodyTokens + attTok
      }
    }

    const raw = compactFlags[i] ? compactOldHtmlBoilerplate(m.content) : m.content
    const regexRes = applySafeRegexRulesOutsideCode(raw, combinedRules, 'prompt')
    if (regexRes.matched) promptRegexAppliedCount++
    for (const s of regexRes.skippedRuleNames) skippedRulesSet.add(s)

    const bodyTokens = estimateTokens(regexRes.output) + 12
    histTokens += bodyTokens

    let attTok = 0
    for (const att of m.attachments ?? []) {
      if (att.type === 'file' && att.extractedText) {
        attTok += estimateTokens(att.extractedText)
      } else if (att.type === 'image') {
        attTok += 256
      }
    }
    attachmentTokens += attTok

    return {
      role: 'assistant',
      content: regexRes.output,
      source: 'history',
      compacted: compactFlags[i] && raw !== m.content,
      promptRegexApplied: regexRes.matched,
      tokens: bodyTokens + attTok
    }
  })

  const slotBuckets = new Map<number, PromptPreviewMessage[]>()
  const addSlot = (idx: number, item: PromptPreviewMessage) => {
    const arr = slotBuckets.get(idx) ?? []
    arr.push(item)
    slotBuckets.set(idx, arr)
  }

  for (const inj of injections) {
    if (inj.position === 'top' && inj.role === 'system') continue
    const tokens = estimateTokens(inj.content)
    if (inj.kind === 'trigger') triggerTokens += tokens
    else sysTokens += tokens
    const item: PromptPreviewMessage = {
      role: inj.role,
      content: inj.content,
      source: inj.kind,
      label: inj.name,
      tokens
    }
    if (inj.position === 'top') addSlot(0, item)
    else if (inj.position === 'bottom') addSlot(baseMessages.length, item)
    else addSlot(Math.max(0, baseMessages.length - inj.depth), item)
  }

  const finalMessages: PromptPreviewMessage[] = []
  for (let i = 0; i <= baseMessages.length; i++) {
    const bucket = slotBuckets.get(i)
    if (bucket) finalMessages.push(...bucket)
    if (i < baseMessages.length) finalMessages.push(baseMessages[i])
  }

  const total =
    sysTokens + memTokens + tableTokens + triggerTokens + histTokens + attachmentTokens + turnNoteTokens
  return {
    systemSections,
    combinedSystemPrompt: systemSections.map((s) => s.content).join('\n\n'),
    triggers: triggerHits,
    memoryStats,
    tableStats,
    messages: finalMessages,
    promptRegexAppliedCount,
    promptRegexSkippedRules: Array.from(skippedRulesSet),
    tokenBreakdown: {
      sysTokens,
      memTokens,
      tableTokens,
      triggerTokens,
      histTokens,
      attachmentTokens,
      turnNoteTokens,
      total
    }
  }
}
