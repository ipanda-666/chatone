import type {
  AssistantPreset,
  KeywordTrigger,
  PromptEntry,
  PromptPosition,
  PromptRole,
  RegexRule,
  RegexRuleScope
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
    keywords: [...(t.keywords ?? [])],
    ...(t.excludeKeywords ? { excludeKeywords: [...t.excludeKeywords] } : {})
  }))
}

export function cloneRegexRules(rules?: RegexRule[]): RegexRule[] {
  return (rules ?? []).map((r) => ({
    ...r,
    id: r.id || uid()
  }))
}

function normalizeScope(raw: unknown): RegexRuleScope | undefined {
  return raw === 'display' || raw === 'prompt' || raw === 'both' ? raw : undefined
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
    const rawExclude = Array.isArray(rec.excludeKeywords)
      ? rec.excludeKeywords.map((k) => String(k).trim()).filter(Boolean)
      : typeof rec.excludeKeywords === 'string'
        ? rec.excludeKeywords
            .split(/[,，\n]/)
            .map((k) => k.trim())
            .filter(Boolean)
        : []
    const stickyTurns =
      typeof rec.stickyTurns === 'number' && Number.isFinite(rec.stickyTurns)
        ? Math.max(0, Math.round(rec.stickyTurns))
        : undefined
    list.push({
      id: typeof rec.id === 'string' && rec.id.trim() ? rec.id : uid(),
      name: typeof rec.name === 'string' && rec.name.trim() ? rec.name.trim() : '关键词规则',
      keywords: rawKeywords,
      ...(rawExclude.length > 0 ? { excludeKeywords: rawExclude } : {}),
      ...(stickyTurns && stickyTurns > 0 ? { stickyTurns } : {}),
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
    const pattern =
      typeof rec.pattern === 'string'
        ? rec.pattern
        : typeof rec.findRegex === 'string'
          ? rec.findRegex
          : ''
    const replacement =
      typeof rec.replacement === 'string'
        ? rec.replacement
        : typeof rec.replaceString === 'string'
          ? rec.replaceString
          : null
    if (!pattern || replacement === null) continue
    const name =
      typeof rec.name === 'string' && rec.name.trim()
        ? rec.name.trim()
        : typeof rec.scriptName === 'string' && rec.scriptName.trim()
          ? rec.scriptName.trim()
          : '正则美化规则'
    const enabled = rec.disabled === true ? false : rec.enabled !== false
    const scope = normalizeScope(rec.scope)
    list.push({
      id: typeof rec.id === 'string' && rec.id.trim() ? rec.id : uid(),
      name,
      pattern,
      flags: typeof rec.flags === 'string' ? rec.flags : 'gs',
      replacement,
      enabled,
      ...(scope ? { scope } : {})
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

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]

function isPngBytes(bytes: Uint8Array): boolean {
  if (bytes.length < 8) return false
  for (let i = 0; i < 8; i++) {
    if (bytes[i] !== PNG_SIGNATURE[i]) return false
  }
  return true
}

function readUint32BE(bytes: Uint8Array, offset: number): number {
  return (
    ((bytes[offset] << 24) |
      (bytes[offset + 1] << 16) |
      (bytes[offset + 2] << 8) |
      bytes[offset + 3]) >>>
    0
  )
}

function indexOfZero(bytes: Uint8Array, start: number, end: number): number {
  for (let i = start; i < end; i++) {
    if (bytes[i] === 0) return i
  }
  return -1
}

function decodeLatin1(bytes: Uint8Array): string {
  let out = ''
  for (let i = 0; i < bytes.length; i++) {
    out += String.fromCharCode(bytes[i])
  }
  return out
}

function decodeUtf8(bytes: Uint8Array): string {
  return new TextDecoder('utf-8', { fatal: false }).decode(bytes)
}

async function inflateZlibBytes(compressed: Uint8Array): Promise<Uint8Array> {
  if (typeof DecompressionStream === 'undefined') {
    throw new Error('当前环境不支持压缩预设卡片解压')
  }
  const tryFormat = async (format: 'deflate' | 'deflate-raw'): Promise<Uint8Array> => {
    const copy = new Uint8Array(compressed.byteLength)
    copy.set(compressed)
    const ds = new DecompressionStream(format)
    const stream = new Blob([copy]).stream().pipeThrough(ds)
    const ab = await new Response(stream).arrayBuffer()
    return new Uint8Array(ab)
  }
  try {
    return await tryFormat('deflate')
  } catch {
    return await tryFormat('deflate-raw')
  }
}

function decodePresetPayloadText(rawValue: string): string {
  const trimmed = rawValue.trim()
  if (!trimmed) throw new Error('预设数据为空')
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    return trimmed
  }
  const normalized = trimmed.replace(/-/g, '+').replace(/_/g, '/').replace(/\s+/g, '')
  const padded = normalized.padEnd(normalized.length + ((4 - (normalized.length % 4)) % 4), '=')
  const binary = atob(padded)
  const outBytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) {
    outBytes[i] = binary.charCodeAt(i)
  }
  return decodeUtf8(outBytes)
}

export async function extractPresetJsonFromPngBytes(bytes: Uint8Array): Promise<string> {
  if (!isPngBytes(bytes)) {
    throw new Error('不是有效的 PNG 图像文件')
  }

  const candidates = new Map<string, string>()
  let offset = 8
  while (offset + 12 <= bytes.length) {
    const length = readUint32BE(bytes, offset)
    const type = String.fromCharCode(
      bytes[offset + 4],
      bytes[offset + 5],
      bytes[offset + 6],
      bytes[offset + 7]
    )
    const dataStart = offset + 8
    const dataEnd = dataStart + length
    if (dataEnd + 4 > bytes.length) break

    if (type === 'tEXt') {
      const sep = indexOfZero(bytes, dataStart, dataEnd)
      if (sep > dataStart) {
        const kw = decodeLatin1(bytes.subarray(dataStart, sep)).toLowerCase()
        if (kw === 'ccv3' || kw === 'chara' || kw === 'chatone') {
          candidates.set(kw, decodeLatin1(bytes.subarray(sep + 1, dataEnd)))
        }
      }
    } else if (type === 'zTXt') {
      const sep = indexOfZero(bytes, dataStart, dataEnd)
      if (sep > dataStart && sep + 2 <= dataEnd) {
        const kw = decodeLatin1(bytes.subarray(dataStart, sep)).toLowerCase()
        const method = bytes[sep + 1]
        if (method === 0 && (kw === 'ccv3' || kw === 'chara' || kw === 'chatone')) {
          const inflated = await inflateZlibBytes(bytes.subarray(sep + 2, dataEnd))
          candidates.set(kw, decodeLatin1(inflated))
        }
      }
    } else if (type === 'iTXt') {
      const sep1 = indexOfZero(bytes, dataStart, dataEnd)
      if (sep1 > dataStart && sep1 + 3 <= dataEnd) {
        const kw = decodeLatin1(bytes.subarray(dataStart, sep1)).toLowerCase()
        const compFlag = bytes[sep1 + 1]
        const compMethod = bytes[sep1 + 2]
        const sep2 = indexOfZero(bytes, sep1 + 3, dataEnd)
        const sep3 = sep2 >= 0 ? indexOfZero(bytes, sep2 + 1, dataEnd) : -1
        if (sep3 >= 0 && (kw === 'ccv3' || kw === 'chara' || kw === 'chatone')) {
          const rawSlice = bytes.subarray(sep3 + 1, dataEnd)
          if (compFlag === 1) {
            if (compMethod === 0) {
              const inflated = await inflateZlibBytes(rawSlice)
              candidates.set(kw, decodeUtf8(inflated))
            }
          } else {
            candidates.set(kw, decodeUtf8(rawSlice))
          }
        }
      }
    } else if (type === 'IEND') {
      break
    }

    offset = dataEnd + 4
  }

  const rawPayload = candidates.get('ccv3') ?? candidates.get('chatone') ?? candidates.get('chara')
  if (!rawPayload) {
    throw new Error('该 PNG 图片中未嵌入预设卡片数据 (ccv3/chara)')
  }
  return decodePresetPayloadText(rawPayload)
}

export function parsePlainTextAsPreset(text: string): AssistantPreset {
  const clean = text.trim()
  const firstLine = clean
    .split(/\r?\n/)
    .map((line) => line.replace(/^[#>*\-\s]+/, '').trim())
    .find(Boolean)
  const name = (firstLine || '自定义文本预设').slice(0, 28)
  return {
    id: uid(),
    name,
    icon: '✨',
    category: '导入',
    description: clean.replace(/\s+/g, ' ').slice(0, 80),
    systemPrompt: clean,
    temperature: 0.7,
    contextMessages: 16,
    enableSearch: false,
    enableThinking: true,
    isBuiltin: false,
    createdAt: Date.now()
  }
}

/**
 * Auto-detects JSON presets vs plain-text system prompt when pasting.
 * If the text looks like JSON (starts with `{` or `[`), parses strictly so malformed JSON surfaces an error.
 */
export function parsePresetPasteText(
  raw: string
): { presets: AssistantPreset[]; mode: 'json' | 'text' } {
  const trimmed = raw.trim()
  if (!trimmed) return { presets: [], mode: 'text' }
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    return { presets: parsePresetsJsonText(trimmed), mode: 'json' }
  }
  return { presets: [parsePlainTextAsPreset(trimmed)], mode: 'text' }
}

export async function parsePresetImportFile(file: File): Promise<AssistantPreset[]> {
  const bytes = new Uint8Array(await file.arrayBuffer())
  if (isPngBytes(bytes) || file.type === 'image/png' || file.name.toLowerCase().endsWith('.png')) {
    const jsonText = await extractPresetJsonFromPngBytes(bytes)
    return parsePresetsJsonText(jsonText)
  }
  const text = decodeUtf8(bytes)
  return parsePresetsJsonText(text)
}

