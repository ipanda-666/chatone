import type {
  AssistantPreset,
  KeywordTrigger,
  PromptEntry,
  PromptPosition,
  PromptRole,
  RegexRule
} from '@shared/types'
import { uid } from './utils'

export function cloneEntries(entries?: PromptEntry[]): PromptEntry[] {
  return (entries ?? []).map((e) => ({
    ...e,
    id: e.id || uid()
  }))
}

export function cloneTriggers(triggers?: KeywordTrigger[]): KeywordTrigger[] {
  return (triggers ?? []).map((t) => ({
    ...t,
    id: t.id || uid(),
    keywords: [...(t.keywords ?? [])]
  }))
}

export function cloneRegexRules(rules?: RegexRule[]): RegexRule[] {
  return (rules ?? []).map((r) => ({
    ...r,
    id: r.id || uid()
  }))
}

function normalizeRole(raw: unknown): PromptRole {
  return raw === 'user' || raw === 'assistant' || raw === 'system' ? raw : 'system'
}

function normalizePosition(raw: unknown): PromptPosition {
  return raw === 'top' || raw === 'bottom' || raw === 'depth' ? raw : 'top'
}

function sanitizeEntries(raw: unknown): PromptEntry[] | undefined {
  if (!Array.isArray(raw)) return undefined
  const list: PromptEntry[] = []
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue
    const rec = item as Record<string, unknown>
    if (typeof rec.content !== 'string') continue
    list.push({
      id: typeof rec.id === 'string' && rec.id.trim() ? rec.id : uid(),
      name: typeof rec.name === 'string' && rec.name.trim() ? rec.name.trim() : '未命名条目',
      content: rec.content,
      enabled: rec.enabled !== false,
      role: normalizeRole(rec.role),
      position: normalizePosition(rec.position),
      depth:
        typeof rec.depth === 'number' && Number.isFinite(rec.depth)
          ? Math.max(0, Math.round(rec.depth))
          : 0
    })
  }
  return list.length > 0 ? list : undefined
}

function sanitizeTriggers(raw: unknown): KeywordTrigger[] | undefined {
  if (!Array.isArray(raw)) return undefined
  const list: KeywordTrigger[] = []
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue
    const rec = item as Record<string, unknown>
    if (typeof rec.content !== 'string') continue
    const rawKeywords = Array.isArray(rec.keywords)
      ? rec.keywords.map((k) => String(k).trim()).filter(Boolean)
      : typeof rec.keywords === 'string'
        ? rec.keywords
            .split(/[,，\n]/)
            .map((k) => k.trim())
            .filter(Boolean)
        : []
    list.push({
      id: typeof rec.id === 'string' && rec.id.trim() ? rec.id : uid(),
      name: typeof rec.name === 'string' && rec.name.trim() ? rec.name.trim() : '关键词规则',
      keywords: rawKeywords,
      content: rec.content,
      enabled: rec.enabled !== false,
      role: normalizeRole(rec.role),
      position: normalizePosition(rec.position),
      depth:
        typeof rec.depth === 'number' && Number.isFinite(rec.depth)
          ? Math.max(0, Math.round(rec.depth))
          : 1,
      scanDepth:
        typeof rec.scanDepth === 'number' && Number.isFinite(rec.scanDepth)
          ? Math.max(1, Math.round(rec.scanDepth))
          : 4
    })
  }
  return list.length > 0 ? list : undefined
}

function sanitizeRegexRules(raw: unknown): RegexRule[] | undefined {
  if (!Array.isArray(raw)) return undefined
  const list: RegexRule[] = []
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue
    const rec = item as Record<string, unknown>
    if (typeof rec.pattern !== 'string' || !rec.pattern) continue
    if (typeof rec.replacement !== 'string') continue
    list.push({
      id: typeof rec.id === 'string' && rec.id.trim() ? rec.id : uid(),
      name: typeof rec.name === 'string' && rec.name.trim() ? rec.name.trim() : '正则美化规则',
      pattern: rec.pattern,
      flags: typeof rec.flags === 'string' ? rec.flags : 'gs',
      replacement: rec.replacement,
      enabled: rec.enabled !== false
    })
  }
  return list.length > 0 ? list : undefined
}

export function parsePresetsJsonText(jsonText: string): AssistantPreset[] {
  const parsed = JSON.parse(jsonText) as unknown
  const arr = Array.isArray(parsed) ? parsed : [parsed]
  const out: AssistantPreset[] = []

  for (const item of arr) {
    if (!item || typeof item !== 'object') continue
    const rec = item as Record<string, unknown>
    if (typeof rec.name !== 'string' || !rec.name.trim()) continue
    const entries = sanitizeEntries(rec.entries)
    const regexRules = sanitizeRegexRules(rec.regexRules)
    const customCss = typeof rec.customCss === 'string' && rec.customCss.trim() ? rec.customCss : undefined
    const systemPrompt = typeof rec.systemPrompt === 'string' ? rec.systemPrompt : ''
    if (!systemPrompt && !entries?.length && typeof rec.firstMessage !== 'string') continue

    const quickReplies = Array.isArray(rec.quickReplies)
      ? rec.quickReplies.map((q) => String(q).trim()).filter(Boolean)
      : undefined

    out.push({
      id: typeof rec.id === 'string' && rec.id.trim() ? rec.id : uid(),
      name: rec.name.trim(),
      icon: typeof rec.icon === 'string' && rec.icon.trim() ? rec.icon : '✨',
      category: typeof rec.category === 'string' && rec.category.trim() ? rec.category.trim() : '导入',
      description: typeof rec.description === 'string' ? rec.description : '',
      systemPrompt,
      firstMessage: typeof rec.firstMessage === 'string' ? rec.firstMessage : undefined,
      entries,
      triggers: sanitizeTriggers(rec.triggers),
      quickReplies: quickReplies?.length ? quickReplies : undefined,
      customCss,
      regexRules,
      pinned: Boolean(rec.pinned),
      defaultProviderId: typeof rec.defaultProviderId === 'string' ? rec.defaultProviderId : undefined,
      defaultModelId: typeof rec.defaultModelId === 'string' ? rec.defaultModelId : undefined,
      temperature:
        typeof rec.temperature === 'number' && Number.isFinite(rec.temperature)
          ? Math.max(0, Math.min(2, rec.temperature))
          : 0.7,
      topP:
        typeof rec.topP === 'number' && Number.isFinite(rec.topP)
          ? Math.max(0.05, Math.min(1, rec.topP))
          : undefined,
      maxTokens:
        typeof rec.maxTokens === 'number' && Number.isFinite(rec.maxTokens) && rec.maxTokens > 0
          ? Math.round(rec.maxTokens)
          : undefined,
      contextMessages:
        typeof rec.contextMessages === 'number' &&
        Number.isFinite(rec.contextMessages) &&
        rec.contextMessages > 0
          ? Math.round(rec.contextMessages)
          : 16,
      enableSearch: Boolean(rec.enableSearch),
      enableThinking: rec.enableThinking !== false,
      isBuiltin: false,
      createdAt: typeof rec.createdAt === 'number' ? rec.createdAt : Date.now()
    })
  }

  return out
}
