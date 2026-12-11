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
    const rawItem = item as Record<string, unknown>
    const rec =
      rawItem.data && typeof rawItem.data === 'object' && !Array.isArray(rawItem.data)
        ? ({ ...rawItem, ...(rawItem.data as Record<string, unknown>) } as Record<string, unknown>)
        : rawItem
    if (typeof rec.name !== 'string' || !rec.name.trim()) continue

    let entries = sanitizeEntries(rec.entries)
    let triggers = sanitizeTriggers(rec.triggers)
    const lorebookRaw =
      (rec.character_book as Record<string, unknown> | undefined)?.entries ??
      (rec.lorebook as Record<string, unknown> | undefined)?.entries ??
      rec.lorebook
    if (!entries && !triggers && Array.isArray(lorebookRaw)) {
      const extraEntries: PromptEntry[] = []
      const extraTriggers: KeywordTrigger[] = []
      for (const lb of lorebookRaw) {
        if (!lb || typeof lb !== 'object') continue
        const lbr = lb as Record<string, unknown>
        const content = typeof lbr.content === 'string' ? lbr.content : ''
        if (!content.trim()) continue
        const keysRaw = Array.isArray(lbr.keys)
          ? lbr.keys.map((k) => String(k).trim()).filter(Boolean)
          : Array.isArray(lbr.keywords)
            ? lbr.keywords.map((k) => String(k).trim()).filter(Boolean)
            : []
        const isConstant = Boolean(lbr.constant) || keysRaw.length === 0
        if (isConstant) {
          extraEntries.push({
            id: uid(),
            name:
              typeof lbr.name === 'string' && lbr.name.trim()
                ? lbr.name.trim()
                : typeof lbr.comment === 'string' && lbr.comment.trim()
                  ? lbr.comment.trim()
                  : '常驻设定条目',
            content,
            enabled: lbr.enabled !== false,
            role: normalizeRole(lbr.role),
            position: normalizePosition(lbr.position),
            depth: typeof lbr.depth === 'number' ? Math.max(0, Math.round(lbr.depth)) : 1
          })
        } else {
          extraTriggers.push({
            id: uid(),
            name:
              typeof lbr.name === 'string' && lbr.name.trim()
                ? lbr.name.trim()
                : typeof lbr.comment === 'string' && lbr.comment.trim()
                  ? lbr.comment.trim()
                  : keysRaw[0] || '关键词设定',
            keywords: keysRaw,
            content,
            enabled: lbr.enabled !== false,
            role: normalizeRole(lbr.role),
            position: normalizePosition(lbr.position),
            depth: typeof lbr.depth === 'number' ? Math.max(0, Math.round(lbr.depth)) : 1,
            scanDepth:
              typeof lbr.scanDepth === 'number' ? Math.max(1, Math.round(lbr.scanDepth)) : 4
          })
        }
      }
      if (extraEntries.length > 0) entries = extraEntries
      if (extraTriggers.length > 0) triggers = extraTriggers
    }

    const regexRules = sanitizeRegexRules(rec.regexRules ?? rec.regex_scripts)
    const customCss =
      typeof rec.customCss === 'string' && rec.customCss.trim() ? rec.customCss : undefined

    const firstMessage =
      typeof rec.firstMessage === 'string'
        ? rec.firstMessage
        : typeof rec.first_mes === 'string'
          ? rec.first_mes
          : typeof rec.greeting === 'string'
            ? rec.greeting
            : undefined

    const promptSegments: string[] = []
    if (typeof rec.systemPrompt === 'string' && rec.systemPrompt.trim()) {
      promptSegments.push(rec.systemPrompt.trim())
    } else if (typeof rec.system_prompt === 'string' && rec.system_prompt.trim()) {
      promptSegments.push(rec.system_prompt.trim())
    } else {
      if (typeof rec.description === 'string' && rec.description.trim()) {
        promptSegments.push(`[角色/场景设定]\n${rec.description.trim()}`)
      }
      if (typeof rec.personality === 'string' && rec.personality.trim()) {
        promptSegments.push(`[性格特征]\n${rec.personality.trim()}`)
      }
      if (typeof rec.scenario === 'string' && rec.scenario.trim()) {
        promptSegments.push(`[当前情境]\n${rec.scenario.trim()}`)
      }
      if (typeof rec.mes_example === 'string' && rec.mes_example.trim()) {
        promptSegments.push(`[对话风格示例]\n${rec.mes_example.trim()}`)
      }
    }
    const systemPrompt = promptSegments.join('\n\n')
    if (!systemPrompt && !entries?.length && typeof firstMessage !== 'string') continue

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
      firstMessage,
      entries,
      triggers,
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
