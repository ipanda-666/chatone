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

/**
 * Lightweight heuristic guard against nested unbounded quantifiers (e.g. `(a+)+`, `(.+)+`).
 * Prevents catastrophic backtracking on user-supplied patterns without blocking normal rules.
 */
export function isSuspiciousRegexPattern(pattern: string): boolean {
  if (!pattern || pattern.length > 1000) return Boolean(pattern && pattern.length > 1000)
  // Track per-group whether the group contains an unbounded quantifier (`+`, `*`, `{m,}`).
  const stack: boolean[] = []
  let inCharClass = false
  let escaped = false
  for (let i = 0; i < pattern.length; i++) {
    const ch = pattern[i]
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
      stack.push(false)
      continue
    }
    if (ch === ')') {
      const hadQuant = stack.pop() ?? false
      const next = pattern[i + 1]
      const outerQuant =
        next === '+' ||
        next === '*' ||
        (next === '{' && /^\{\d+,\d*\}/.test(pattern.slice(i + 1)))
      if (hadQuant && outerQuant) {
        return true
      }
      if (outerQuant && stack.length > 0) {
        stack[stack.length - 1] = true
      }
      continue
    }
    const isUnbounded =
      ch === '+' ||
      ch === '*' ||
      (ch === '{' && /^\{\d+,\d*\}/.test(pattern.slice(i)))
    if (isUnbounded && stack.length > 0) {
      stack[stack.length - 1] = true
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
      skippedRuleNames: ['文本过长已跳过正则']
    }
  }

  let current = text
  let matched = false
  const matchedRuleNames: string[] = []
  const skippedRuleNames: string[] = []

  for (const rule of rules) {
    if (!rule.enabled || !rule.pattern) continue
    if (!isRuleActiveForScope(rule, channel)) continue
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
        matched = true
        matchedRuleNames.push(rule.name || '未命名规则')
        current = next
        if (current.length > MAX_REGEX_INPUT_CHARS * 2) {
          skippedRuleNames.push(`${rule.name || '规则'} (输出超长截断)`)
          current = current.slice(0, MAX_REGEX_INPUT_CHARS * 2)
          break
        }
      }
    } catch {
      skippedRuleNames.push(rule.name || '语法错误规则')
    }
  }

  return { output: current, matched, matchedRuleNames, skippedRuleNames }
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
    try {
      const flags = sanitizeRegexFlags(regexMatch[2], false)
      return new RegExp(body, flags).test(haystack)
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

  const scanDepth = Math.max(1, Math.round(trig.scanDepth ?? 4))
  const recentText = nonSystemMessages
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
    // Partition conversation into user-initiated turns to evaluate sticky retention deterministically.
    const turnStarts: number[] = []
    for (let i = 0; i < nonSystemMessages.length; i++) {
      if (nonSystemMessages[i].role === 'user') turnStarts.push(i)
    }
    const lastTurnIdx = turnStarts.length - 1
    for (let k = 1; k <= stickyTurns; k++) {
      const turnIdx = lastTurnIdx - k
      if (turnIdx < 0) break
      const start = turnStarts[turnIdx]
      const end = turnIdx + 1 < turnStarts.length ? turnStarts[turnIdx + 1] : nonSystemMessages.length
      const turnText = nonSystemMessages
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
  modelId: string
): { injections: ActiveInjection[]; triggerHits: TriggerHitResult[] } {
  const injections: ActiveInjection[] = []
  const triggerHits: TriggerHitResult[] = []
  const varExtra = { model: modelId, user: '用户' }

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
  const entries: MemoryEntry[] = []
  const lines: string[] = []
  const truncatedIds: string[] = []
  let remaining = isUnlimitedChars ? Infinity : Math.max(0, charBudget)
  let usedChars = 0

  for (let i = 0; i < sorted.length; i++) {
    const mem = sorted[i]
    const cat = CATEGORY_LABELS[mem.category] ?? '记忆'
    const pinTag = mem.pinned ? '·置顶' : ''
    const line = `- [${cat}${pinTag}] ${mem.title ? `${mem.title}：` : ''}${mem.content.trim()}`
    const overCount = !isUnlimitedCount && (i >= maxCount || maxCount <= 0)
    const mustAllowFirst = allowFirstOverflow && lines.length === 0
    const overBudget = !isUnlimitedChars && !mustAllowFirst && remaining - line.length < 0
    if (overCount || overBudget) {
      truncatedIds.push(mem.id)
      continue
    }
    entries.push(mem)
    lines.push(line)
    if (!isUnlimitedChars) remaining -= line.length
    usedChars += line.length
  }

  const promptText =
    lines.length > 0 ? `[${headerTitle}]\n${headerDesc}\n${lines.join('\n')}` : ''

  return {
    entries,
    lines,
    promptText,
    injectedCount: entries.length,
    totalEnabled: sorted.length,
    truncatedCount: truncatedIds.length,
    truncatedIds,
    usedChars,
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
  const canOverflowGlobal = local.usedChars === 0 && reservedChars <= 0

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
  const allowGlobalOverflow = local.usedChars === 0 && tableStats.usedChars === 0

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

/**
 * Keep the latest 2 assistant messages verbatim so active H5 cards stay intact;
 * in older assistant messages, trim bulky `<style>`/`<script>` boilerplate (>400 chars).
 */
export function compactOldHtmlBoilerplate(raw: string): string {
  if (!/<(?:style|script)[\s>]/i.test(raw)) return raw
  return raw
    .replace(/<style\b[^>]*>([\s\S]*?)<\/style>/gi, (m, inner: string) =>
      inner.length > 400 ? '<style>/* CSS样式已省略 */</style>' : m
    )
    .replace(/<script\b[^>]*>([\s\S]*?)<\/script>/gi, (m, inner: string) =>
      inner.length > 400 ? '<script>/* JS脚本已省略 */</script>' : m
    )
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
}): PromptPreviewResult {
  const nonSystemMessages = params.messages.filter((m) => m.role !== 'system')
  const { injections, triggerHits } = collectActiveInjections(
    params.settings,
    nonSystemMessages,
    params.osName,
    params.modelId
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
    const text = applyPromptVariables(params.globalSystemPrompt.trim(), params.osName, {
      model: params.modelId,
      user: '用户'
    })
    const tokens = estimateTokens(text)
    sysTokens += tokens
    systemSections.push({ id: 'global-sys', label: '全局系统提示词', content: text, tokens })
  }

  if (params.settings.systemPrompt?.trim()) {
    const text = applyPromptVariables(params.settings.systemPrompt.trim(), params.osName, {
      model: params.modelId,
      user: '用户'
    })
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
    const raw = m.role === 'assistant' && compactFlags[i] ? compactOldHtmlBoilerplate(m.content) : m.content
    const regexRes = applySafeRegexRules(raw, combinedRules, 'prompt')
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
      role: m.role === 'user' ? 'user' : 'assistant',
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
