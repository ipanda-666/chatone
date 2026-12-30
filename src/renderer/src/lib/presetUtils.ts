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

function normalizeKeywordArray(raw: unknown): string[] {
  if (Array.isArray(raw)) {
    return raw
      .filter((k): k is string | number => typeof k === 'string' || typeof k === 'number')
      .map((k) => String(k).trim())
      .filter(Boolean)
  }
  if (typeof raw === 'string') {
    return raw
      .split(/[,，\n]/)
      .map((k) => k.trim())
      .filter(Boolean)
  }
  return []
}

function splitRegexLiteral(
  rawPattern: string,
  fallbackFlags: unknown
): { pattern: string; flags: string } {
  const trimmed = rawPattern
  if (trimmed.startsWith('/') && trimmed.length >= 2) {
    const lastSlash = trimmed.lastIndexOf('/')
    if (lastSlash > 0) {
      let backslashes = 0
      for (let i = lastSlash - 1; i >= 0 && trimmed[i] === '\\'; i--) {
        backslashes++
      }
      const tail = trimmed.slice(lastSlash + 1)
      if (backslashes % 2 === 0 && /^[gimsuy]*$/.test(tail)) {
        const body = trimmed.slice(1, lastSlash)
        if (body) {
          const flags = tail || (typeof fallbackFlags === 'string' ? fallbackFlags : 'gs')
          return { pattern: body, flags }
        }
      }
    }
  }
  return {
    pattern: rawPattern,
    flags: typeof fallbackFlags === 'string' ? fallbackFlags : 'gs'
  }
}

function sanitizeEntries(raw: unknown): PromptEntry[] | undefined {
  if (!Array.isArray(raw)) return undefined
  const list: PromptEntry[] = []
  for (const item of raw) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue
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
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue
    const rec = item as Record<string, unknown>
    if (typeof rec.content !== 'string') continue
    const rawKeywords = normalizeKeywordArray(rec.keywords)
    const rawExclude = normalizeKeywordArray(rec.excludeKeywords)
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
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue
    const rec = item as Record<string, unknown>
    const rawPattern =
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
    if (!rawPattern || replacement === null) continue
    const { pattern, flags } = splitRegexLiteral(rawPattern, rec.flags)
    if (!pattern) continue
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
      flags,
      replacement,
      enabled,
      ...(scope ? { scope } : {})
    })
  }
  return list.length > 0 ? list : undefined
}

export function parsePresetsJsonText(jsonText: string): AssistantPreset[] {
  const parsed = JSON.parse(jsonText) as unknown
  if (!parsed || typeof parsed !== 'object') return []
  const arr = Array.isArray(parsed) ? parsed : [parsed]
  const out: AssistantPreset[] = []

  for (const item of arr) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue
    const rawItem = item as Record<string, unknown>
    const rec =
      rawItem.data && typeof rawItem.data === 'object' && !Array.isArray(rawItem.data)
        ? ({ ...rawItem, ...(rawItem.data as Record<string, unknown>) } as Record<string, unknown>)
        : rawItem
    if (typeof rec.name !== 'string' || !rec.name.trim()) continue

    let entries = sanitizeEntries(rec.entries)
    let triggers = sanitizeTriggers(rec.triggers)
    const charBook =
      rec.character_book && typeof rec.character_book === 'object' && !Array.isArray(rec.character_book)
        ? (rec.character_book as Record<string, unknown>)
        : undefined
    const loreBookObj =
      rec.lorebook && typeof rec.lorebook === 'object' && !Array.isArray(rec.lorebook)
        ? (rec.lorebook as Record<string, unknown>)
        : undefined
    const lorebookRaw = charBook?.entries ?? loreBookObj?.entries ?? rec.lorebook
    if (!entries && !triggers && Array.isArray(lorebookRaw)) {
      const extraEntries: PromptEntry[] = []
      const extraTriggers: KeywordTrigger[] = []
      for (const lb of lorebookRaw) {
        if (!lb || typeof lb !== 'object' || Array.isArray(lb)) continue
        const lbr = lb as Record<string, unknown>
        const content = typeof lbr.content === 'string' ? lbr.content : ''
        if (!content.trim()) continue
        const keysRaw = Array.isArray(lbr.keys)
          ? normalizeKeywordArray(lbr.keys)
          : Array.isArray(lbr.keywords)
            ? normalizeKeywordArray(lbr.keywords)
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
            depth:
              typeof lbr.depth === 'number' && Number.isFinite(lbr.depth)
                ? Math.max(0, Math.round(lbr.depth))
                : 1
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
            depth:
              typeof lbr.depth === 'number' && Number.isFinite(lbr.depth)
                ? Math.max(0, Math.round(lbr.depth))
                : 1,
            scanDepth:
              typeof lbr.scanDepth === 'number' && Number.isFinite(lbr.scanDepth)
                ? Math.max(1, Math.round(lbr.scanDepth))
                : 4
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
    if (
      !systemPrompt &&
      !entries?.length &&
      !triggers?.length &&
      !regexRules?.length &&
      typeof firstMessage !== 'string'
    ) {
      continue
    }

    const quickReplies = Array.isArray(rec.quickReplies)
      ? rec.quickReplies
          .filter((q): q is string | number => typeof q === 'string' || typeof q === 'number')
          .map((q) => String(q).trim())
          .filter(Boolean)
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
      createdAt:
        typeof rec.createdAt === 'number' && Number.isFinite(rec.createdAt)
          ? rec.createdAt
          : Date.now()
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

const MAX_INFLATED_PRESET_BYTES = 16 * 1024 * 1024

async function inflateZlibBytes(compressed: Uint8Array): Promise<Uint8Array> {
  if (typeof DecompressionStream === 'undefined') {
    throw new Error('当前环境不支持压缩预设卡片解压')
  }
  const tryFormat = async (format: 'deflate' | 'deflate-raw'): Promise<Uint8Array> => {
    const copy = new Uint8Array(compressed.byteLength)
    copy.set(compressed)
    const ds = new DecompressionStream(format)
    const stream = new Blob([copy]).stream().pipeThrough(ds)
    const reader = stream.getReader()
    const chunks: Uint8Array[] = []
    let total = 0
    try {
      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        if (!value || value.byteLength === 0) continue
        total += value.byteLength
        if (total > MAX_INFLATED_PRESET_BYTES) {
          await reader.cancel('decompressed size exceeded limit').catch(() => {})
          throw new Error('压缩预设数据解压后超过 16 MB 安全上限，已中止读取')
        }
        chunks.push(value)
      }
    } finally {
      reader.releaseLock()
    }
    const out = new Uint8Array(total)
    let pos = 0
    for (const chunk of chunks) {
      out.set(chunk, pos)
      pos += chunk.byteLength
    }
    return out
  }
  try {
    return await tryFormat('deflate')
  } catch (err) {
    if (err instanceof Error && err.message.includes('16 MB')) {
      throw err
    }
    return await tryFormat('deflate-raw')
  }
}

function isRawJsonBytes(bytes: Uint8Array): boolean {
  let i = 0
  if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    i = 3
  }
  while (i < bytes.length) {
    const b = bytes[i]
    if (b === 0x20 || b === 0x09 || b === 0x0a || b === 0x0d) {
      i++
      continue
    }
    return b === 0x7b || b === 0x5b
  }
  return false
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

function decodePresetPayloadEntry(entry: { bytes: Uint8Array; isUtf8: boolean }): string {
  if (isRawJsonBytes(entry.bytes)) {
    return decodeUtf8(entry.bytes).trim()
  }
  const text = entry.isUtf8 ? decodeUtf8(entry.bytes) : decodeLatin1(entry.bytes)
  return decodePresetPayloadText(text)
}

export async function extractPresetJsonFromPngBytes(bytes: Uint8Array): Promise<string> {
  if (!isPngBytes(bytes)) {
    throw new Error('不是有效的 PNG 图像文件')
  }

  const candidates = new Map<string, { bytes: Uint8Array; isUtf8: boolean }>()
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
          candidates.set(kw, { bytes: bytes.slice(sep + 1, dataEnd), isUtf8: false })
        }
      }
    } else if (type === 'zTXt') {
      const sep = indexOfZero(bytes, dataStart, dataEnd)
      if (sep > dataStart && sep + 2 <= dataEnd) {
        const kw = decodeLatin1(bytes.subarray(dataStart, sep)).toLowerCase()
        const method = bytes[sep + 1]
        if (method === 0 && (kw === 'ccv3' || kw === 'chara' || kw === 'chatone')) {
          const inflated = await inflateZlibBytes(bytes.subarray(sep + 2, dataEnd))
          candidates.set(kw, { bytes: inflated, isUtf8: false })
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
              candidates.set(kw, { bytes: inflated, isUtf8: true })
            }
          } else {
            candidates.set(kw, { bytes: rawSlice.slice(), isUtf8: true })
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
  return decodePresetPayloadEntry(rawPayload)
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

