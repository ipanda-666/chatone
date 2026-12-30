import { app, safeStorage } from 'electron'
import { randomUUID } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs'
import { rename, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import JSZip from 'jszip'
import { createClient } from 'webdav'
import {
  BUILTIN_PRESETS,
  BUILTIN_PROVIDERS,
  BUILTIN_SNIPPETS,
  DEFAULT_APP_SETTINGS
} from '@shared/presets'
import { normalizeMirrorList, stripUrlCredentials } from '@shared/updater'
import type {
  AppSettings,
  AppStateSnapshot,
  AssistantPreset,
  Conversation,
  KnowledgeBase,
  MCPServerConfig,
  MemoryEntry,
  ProviderConfig,
  SlashSnippet,
  WebDAVConfig
} from '@shared/types'
import { sanitizeMCPServerConfig } from '../mcp/mcpManager'

interface EncryptedProviderRecord extends Omit<ProviderConfig, 'apiKey'> {
  apiKey?: string
  apiKeyEncrypted?: string
}

interface EncryptedProviderFile {
  providers: EncryptedProviderRecord[]
}

const MAX_IMPORT_BYTES = 100 * 1024 * 1024 // 100 MB safety cap
const MAX_ZIP_ENTRIES = 200
const ENC_PREFIX = '__chatone_enc_v1__:'
const VALID_THEMES = new Set<AppSettings['theme']>(['light', 'dark', 'system'])
const VALID_LANGUAGES = new Set<AppSettings['language']>(['zh-CN', 'en-US'])
const VALID_FONT_SIZES = new Set<AppSettings['fontSize']>(['sm', 'md', 'lg'])
const VALID_SEARCH_PROVIDERS = new Set<AppSettings['webSearch']['provider']>([
  'duckduckgo',
  'bing',
  'tavily',
  'searxng'
])
const VALID_INLINE_HTML_MODES = new Set<NonNullable<AppSettings['inlineHtmlMode']>>([
  'off',
  'cards',
  'all-html'
])
const VALID_WALLPAPER_FITS = new Set<NonNullable<AppSettings['wallpaperFit']>>(['cover', 'contain'])

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}

function sanitizeStringRecord(raw: unknown): Record<string, string> | undefined {
  if (!isPlainObject(raw)) return undefined
  const out: Record<string, string> = {}
  for (const [k, v] of Object.entries(raw)) {
    if (typeof v === 'string') {
      out[k] = v
    }
  }
  return out
}

export function stripProxyCredentials(rawProxyUrl: string | undefined): string | undefined {
  if (typeof rawProxyUrl !== 'string') return rawProxyUrl
  return stripUrlCredentials(rawProxyUrl)
}

function stripOptionalUrlCredentials(rawUrl: string | undefined): string | undefined {
  if (typeof rawUrl !== 'string') return rawUrl
  return stripUrlCredentials(rawUrl)
}

function sanitizeWebSearchPatch(
  raw: unknown,
  base: AppSettings['webSearch']
): AppSettings['webSearch'] {
  if (!isPlainObject(raw)) return { ...base }
  const provider =
    typeof raw.provider === 'string' &&
    VALID_SEARCH_PROVIDERS.has(raw.provider as AppSettings['webSearch']['provider'])
      ? (raw.provider as AppSettings['webSearch']['provider'])
      : base.provider
  const maxResults =
    typeof raw.maxResults === 'number' && Number.isFinite(raw.maxResults)
      ? Math.max(1, Math.min(50, Math.round(raw.maxResults)))
      : base.maxResults
  return {
    provider,
    ...(typeof raw.tavilyApiKey === 'string'
      ? { tavilyApiKey: raw.tavilyApiKey }
      : base.tavilyApiKey !== undefined
        ? { tavilyApiKey: base.tavilyApiKey }
        : {}),
    ...(typeof raw.searxngUrl === 'string'
      ? { searxngUrl: raw.searxngUrl }
      : base.searxngUrl !== undefined
        ? { searxngUrl: base.searxngUrl }
        : {}),
    maxResults,
    fetchPageContent:
      typeof raw.fetchPageContent === 'boolean' ? raw.fetchPageContent : base.fetchPageContent
  }
}

function mergeSettings(partial?: Partial<AppSettings> | null): AppSettings {
  const src = isPlainObject(partial) ? (partial as Record<string, unknown>) : {}
  const d = DEFAULT_APP_SETTINGS
  return {
    ...d,
    theme:
      typeof src.theme === 'string' && VALID_THEMES.has(src.theme as AppSettings['theme'])
        ? (src.theme as AppSettings['theme'])
        : d.theme,
    language:
      typeof src.language === 'string' && VALID_LANGUAGES.has(src.language as AppSettings['language'])
        ? (src.language as AppSettings['language'])
        : d.language,
    globalSystemPrompt:
      typeof src.globalSystemPrompt === 'string' ? src.globalSystemPrompt : d.globalSystemPrompt,
    useGlobalSystemPrompt:
      typeof src.useGlobalSystemPrompt === 'boolean'
        ? src.useGlobalSystemPrompt
        : d.useGlobalSystemPrompt,
    globalShortcut:
      typeof src.globalShortcut === 'string' ? src.globalShortcut : d.globalShortcut,
    minimizeToTray:
      typeof src.minimizeToTray === 'boolean' ? src.minimizeToTray : d.minimizeToTray,
    proxyUrl: typeof src.proxyUrl === 'string' ? src.proxyUrl : '',
    fontSize:
      typeof src.fontSize === 'string' && VALID_FONT_SIZES.has(src.fontSize as AppSettings['fontSize'])
        ? (src.fontSize as AppSettings['fontSize'])
        : d.fontSize,
    sendWithEnter:
      typeof src.sendWithEnter === 'boolean' ? src.sendWithEnter : d.sendWithEnter,
    themePackId: typeof src.themePackId === 'string' ? src.themePackId : d.themePackId,
    wallpaperUrl: typeof src.wallpaperUrl === 'string' ? src.wallpaperUrl : d.wallpaperUrl,
    wallpaperOpacity:
      typeof src.wallpaperOpacity === 'number' && Number.isFinite(src.wallpaperOpacity)
        ? src.wallpaperOpacity
        : d.wallpaperOpacity,
    wallpaperBlur:
      typeof src.wallpaperBlur === 'number' && Number.isFinite(src.wallpaperBlur)
        ? src.wallpaperBlur
        : d.wallpaperBlur,
    wallpaperScrim:
      typeof src.wallpaperScrim === 'number' && Number.isFinite(src.wallpaperScrim)
        ? src.wallpaperScrim
        : d.wallpaperScrim,
    wallpaperFit:
      typeof src.wallpaperFit === 'string' &&
      VALID_WALLPAPER_FITS.has(src.wallpaperFit as NonNullable<AppSettings['wallpaperFit']>)
        ? (src.wallpaperFit as NonNullable<AppSettings['wallpaperFit']>)
        : d.wallpaperFit,
    customCss: typeof src.customCss === 'string' ? src.customCss : d.customCss,
    inlineHtmlMode:
      typeof src.inlineHtmlMode === 'string' &&
      VALID_INLINE_HTML_MODES.has(src.inlineHtmlMode as NonNullable<AppSettings['inlineHtmlMode']>)
        ? (src.inlineHtmlMode as NonNullable<AppSettings['inlineHtmlMode']>)
        : d.inlineHtmlMode,
    allowInlineScripts:
      typeof src.allowInlineScripts === 'boolean'
        ? src.allowInlineScripts
        : d.allowInlineScripts,
    maxInlineCardDepth:
      typeof src.maxInlineCardDepth === 'number' && Number.isFinite(src.maxInlineCardDepth)
        ? src.maxInlineCardDepth
        : d.maxInlineCardDepth,
    quickReplyDirectSend:
      typeof src.quickReplyDirectSend === 'boolean'
        ? src.quickReplyDirectSend
        : d.quickReplyDirectSend,
    regexRules: Array.isArray(src.regexRules)
      ? (src.regexRules.filter((r) => isPlainObject(r) && typeof r.id === 'string') as AppSettings['regexRules'])
      : d.regexRules,
    enableGlobalMemory:
      typeof src.enableGlobalMemory === 'boolean'
        ? src.enableGlobalMemory
        : d.enableGlobalMemory,
    memoryMaxCount:
      typeof src.memoryMaxCount === 'number' && Number.isFinite(src.memoryMaxCount)
        ? src.memoryMaxCount
        : d.memoryMaxCount,
    memoryCharBudget:
      typeof src.memoryCharBudget === 'number' && Number.isFinite(src.memoryCharBudget)
        ? src.memoryCharBudget
        : d.memoryCharBudget,
    memoryTableAutoUpdate:
      typeof src.memoryTableAutoUpdate === 'boolean'
        ? src.memoryTableAutoUpdate
        : d.memoryTableAutoUpdate,
    memoryTableUpdateInterval:
      typeof src.memoryTableUpdateInterval === 'number' &&
      Number.isFinite(src.memoryTableUpdateInterval)
        ? src.memoryTableUpdateInterval
        : d.memoryTableUpdateInterval,
    ...(typeof src.memoryTableProviderId === 'string'
      ? { memoryTableProviderId: src.memoryTableProviderId }
      : {}),
    ...(typeof src.memoryTableModelId === 'string'
      ? { memoryTableModelId: src.memoryTableModelId }
      : {}),
    autoGenerateTitle:
      typeof src.autoGenerateTitle === 'boolean'
        ? src.autoGenerateTitle
        : d.autoGenerateTitle,
    autoCheckUpdates:
      typeof src.autoCheckUpdates === 'boolean' ? src.autoCheckUpdates : d.autoCheckUpdates,
    updateMirrorEnabled:
      typeof src.updateMirrorEnabled === 'boolean'
        ? src.updateMirrorEnabled
        : d.updateMirrorEnabled,
    updateMirrorUrls: Array.isArray(src.updateMirrorUrls)
      ? normalizeMirrorList(src.updateMirrorUrls)
      : d.updateMirrorUrls,
    ...(typeof src.defaultProviderId === 'string'
      ? { defaultProviderId: src.defaultProviderId }
      : d.defaultProviderId
        ? { defaultProviderId: d.defaultProviderId }
        : {}),
    ...(typeof src.defaultModelId === 'string'
      ? { defaultModelId: src.defaultModelId }
      : d.defaultModelId
        ? { defaultModelId: d.defaultModelId }
        : {}),
    webSearch: sanitizeWebSearchPatch(src.webSearch, d.webSearch),
    webdav: isPlainObject(src.webdav)
      ? {
          url: typeof src.webdav.url === 'string' ? src.webdav.url : '',
          username: typeof src.webdav.username === 'string' ? src.webdav.username : '',
          password: typeof src.webdav.password === 'string' ? src.webdav.password : '',
          remotePath:
            typeof src.webdav.remotePath === 'string'
              ? src.webdav.remotePath
              : '/chatone-backup.zip',
          ...(typeof src.webdav.lastBackupAt === 'number' && Number.isFinite(src.webdav.lastBackupAt)
            ? { lastBackupAt: src.webdav.lastBackupAt }
            : {})
        }
      : d.webdav
  }
}

function isValidConversation(c: unknown): c is Conversation {
  if (!isPlainObject(c) || typeof c.id !== 'string' || !c.id.trim() || !Array.isArray(c.messages)) {
    return false
  }
  if (
    !c.messages.every(
      (m) =>
        isPlainObject(m) &&
        typeof m.id === 'string' &&
        Boolean(m.id.trim()) &&
        typeof m.role === 'string' &&
        typeof m.content === 'string'
    )
  ) {
    return false
  }
  if (c.settings !== undefined && !isPlainObject(c.settings)) return false
  if (c.memoryTables !== undefined) {
    if (!Array.isArray(c.memoryTables)) return false
    const tablesOk = c.memoryTables.every(
      (t) =>
        isPlainObject(t) &&
        typeof t.id === 'string' &&
        Array.isArray(t.columns) &&
        Array.isArray(t.rows)
    )
    if (!tablesOk) return false
  }
  return true
}

function isValidKnowledgeBase(k: unknown): k is KnowledgeBase {
  if (
    !isPlainObject(k) ||
    typeof k.id !== 'string' ||
    !k.id.trim() ||
    !Array.isArray(k.documents) ||
    !Array.isArray(k.chunks)
  ) {
    return false
  }
  const docsOk = k.documents.every(
    (d) => isPlainObject(d) && typeof d.id === 'string' && typeof d.name === 'string'
  )
  if (!docsOk) return false
  const chunksOk = k.chunks.every(
    (ch) =>
      isPlainObject(ch) &&
      typeof ch.id === 'string' &&
      typeof ch.docId === 'string' &&
      typeof ch.content === 'string'
  )
  return chunksOk
}

function sanitizeProviderRecord(raw: unknown): ProviderConfig | null {
  if (!isPlainObject(raw) || typeof raw.id !== 'string' || typeof raw.baseUrl !== 'string') {
    return null
  }
  const models = Array.isArray(raw.models)
    ? raw.models.filter((m) => isPlainObject(m) && typeof m.id === 'string')
    : []
  const customHeaders = sanitizeStringRecord(raw.customHeaders)
  const out = {
    ...(raw as unknown as ProviderConfig),
    apiKey: typeof raw.apiKey === 'string' ? raw.apiKey : '',
    models: models as ProviderConfig['models']
  }
  if (customHeaders) {
    out.customHeaders = customHeaders
  } else {
    delete out.customHeaders
  }
  return out
}

function normalizeWorkDirForCompare(dir: string | undefined): string {
  if (typeof dir !== 'string') return ''
  const trimmed = dir.trim()
  if (!trimmed) return ''
  return process.platform === 'win32' ? trimmed.toLowerCase() : trimmed
}

async function readZipEntryCapped(
  entry: JSZip.JSZipObject,
  maxBytes: number
): Promise<Buffer> {
  return new Promise<Buffer>((resolvePromise, rejectPromise) => {
    const chunks: Buffer[] = []
    let total = 0
    let done = false
    const stream = entry.nodeStream('nodebuffer')

    const fail = (err: Error) => {
      if (done) return
      done = true
      if ('destroy' in stream && typeof stream.destroy === 'function') {
        stream.destroy()
      }
      rejectPromise(err)
    }

    stream.on('data', (chunk: Buffer) => {
      if (done) return
      total += chunk.byteLength
      if (total > maxBytes) {
        fail(new Error('解压后的备份内容过大（超过 100MB 限制）'))
        return
      }
      chunks.push(chunk)
    })
    stream.on('error', (err) => fail(err instanceof Error ? err : new Error(String(err))))
    stream.on('end', () => {
      if (done) return
      done = true
      resolvePromise(Buffer.concat(chunks))
    })
  })
}

export class LocalStore {
  private baseDir: string
  private state!: AppStateSnapshot
  // Preserves encrypted blobs if safeStorage decryption temporarily fails (e.g., locked keyring)
  private unreadableEncryptedKeys = new Map<string, string>()
  private writeQueues = new Map<string, Promise<void>>()
  private writeErrors = new Map<string, unknown>()
  private debounceTimers = new Map<string, { timer: NodeJS.Timeout; flushFn: () => void }>()

  constructor(customBaseDir?: string) {
    this.baseDir = customBaseDir ?? join(app.getPath('userData'), 'chatone-data')
    if (!existsSync(this.baseDir)) {
      mkdirSync(this.baseDir, { recursive: true })
    }
    this.loadAll()
  }

  private filePath(name: string): string {
    return join(this.baseDir, `${name}.json`)
  }

  private async writeAtomicAsync(name: string, json: string): Promise<void> {
    const target = this.filePath(name)
    const tmp = `${target}.${randomUUID()}.tmp`
    try {
      await writeFile(tmp, json, 'utf8')
      let lastErr: unknown
      for (let attempt = 0; attempt < 5; attempt++) {
        try {
          await rename(tmp, target)
          return
        } catch (err) {
          lastErr = err
          const code = (err as NodeJS.ErrnoException)?.code
          if (code !== 'EPERM' && code !== 'EBUSY' && code !== 'EACCES') {
            throw err
          }
          // Non-blocking backoff for Windows Defender / indexer lock release
          await new Promise<void>((resolve) => setTimeout(resolve, 25 * (attempt + 1)))
        }
      }
      throw lastErr
    } catch (err) {
      await unlink(tmp).catch(() => {})
      throw err
    }
  }

  private enqueueWrite(name: string, data: unknown, compact = false): void {
    const existing = this.debounceTimers.get(name)
    if (existing) {
      clearTimeout(existing.timer)
      this.debounceTimers.delete(name)
    }
    const json = compact ? JSON.stringify(data) : JSON.stringify(data, null, 2)
    const prev = this.writeQueues.get(name) ?? Promise.resolve()
    const next = prev
      .catch(() => {})
      .then(() => this.writeAtomicAsync(name, json))
      .then(
        () => {
          this.writeErrors.delete(name)
        },
        (err) => {
          this.writeErrors.set(name, err)
          console.error(`[LocalStore] Failed writing ${name}.json:`, err)
        }
      )
    this.writeQueues.set(name, next)
    void next.finally(() => {
      if (this.writeQueues.get(name) === next) {
        this.writeQueues.delete(name)
      }
    })
  }

  private scheduleDebouncedWrite(
    name: string,
    getData: () => unknown,
    delayMs = 200,
    compact = false
  ): void {
    const existing = this.debounceTimers.get(name)
    if (existing) {
      clearTimeout(existing.timer)
    }
    const flushFn = () => {
      this.debounceTimers.delete(name)
      this.enqueueWrite(name, getData(), compact)
    }
    const timer = setTimeout(flushFn, delayMs)
    this.debounceTimers.set(name, { timer, flushFn })
  }

  isSecretsEncrypted(): boolean {
    try {
      return safeStorage.isEncryptionAvailable()
    } catch {
      return false
    }
  }

  async flushPendingWrites(): Promise<void> {
    for (const [name, entry] of Array.from(this.debounceTimers.entries())) {
      clearTimeout(entry.timer)
      this.debounceTimers.delete(name)
      entry.flushFn()
      void name
    }
    while (this.writeQueues.size > 0) {
      await Promise.allSettled(Array.from(this.writeQueues.values()))
    }
    if (this.writeErrors.size > 0) {
      const entries = Array.from(this.writeErrors.entries())
      this.writeErrors.clear()
      const detail = entries
        .map(([k, e]) => `${k}.json: ${e instanceof Error ? e.message : String(e)}`)
        .join('; ')
      throw new Error(`数据写入磁盘失败: ${detail}`)
    }
  }

  private readJson<T>(
    name: string,
    fallback: T,
    validator: (val: unknown) => val is T
  ): T {
    const target = this.filePath(name)
    if (!existsSync(target)) return fallback
    try {
      const parsed: unknown = JSON.parse(readFileSync(target, 'utf8'))
      if (validator(parsed)) return parsed
    } catch {
      // fall through to corrupt backup
    }
    try {
      copyFileSync(target, `${target}.corrupt.${Date.now()}`)
    } catch {
      // ignore backup failure
    }
    return fallback
  }

  private encryptSecret(secret: string): { plain?: string; encrypted?: string } {
    if (!secret) return { plain: '' }
    try {
      if (safeStorage.isEncryptionAvailable()) {
        const buf = safeStorage.encryptString(secret)
        return { encrypted: buf.toString('base64') }
      }
    } catch {
      // fallback below
    }
    return { plain: secret }
  }

  private decryptSecret(
    id: string,
    plain?: string,
    encrypted?: string
  ): string {
    if (encrypted) {
      try {
        if (safeStorage.isEncryptionAvailable()) {
          this.unreadableEncryptedKeys.delete(id)
          return safeStorage.decryptString(Buffer.from(encrypted, 'base64'))
        }
      } catch {
        // preserve unreadable blob so saveProviders doesn't wipe it
      }
      this.unreadableEncryptedKeys.set(id, encrypted)
      return ''
    }
    this.unreadableEncryptedKeys.delete(id)
    return plain ?? ''
  }

  private encryptPrefixedString(
    key: string,
    value: string,
    preserveUnreadable = true
  ): string {
    if (!value) {
      if (preserveUnreadable) {
        const preserved = this.unreadableEncryptedKeys.get(key)
        return preserved ? `${ENC_PREFIX}${preserved}` : ''
      }
      this.unreadableEncryptedKeys.delete(key)
      return ''
    }
    this.unreadableEncryptedKeys.delete(key)
    const sec = this.encryptSecret(value)
    return sec.encrypted ? `${ENC_PREFIX}${sec.encrypted}` : (sec.plain ?? '')
  }

  private decryptPrefixedString(key: string, value: string | undefined): string {
    if (typeof value !== 'string') {
      this.unreadableEncryptedKeys.delete(key)
      return ''
    }
    if (!value.startsWith(ENC_PREFIX)) {
      this.unreadableEncryptedKeys.delete(key)
      return value
    }
    const blob = value.slice(ENC_PREFIX.length)
    return this.decryptSecret(key, undefined, blob)
  }

  private serializeSettings(settings: AppSettings, preserveUnreadable = true): AppSettings {
    const copy = structuredClone(settings)
    if (copy.webSearch?.tavilyApiKey !== undefined) {
      copy.webSearch.tavilyApiKey = this.encryptPrefixedString(
        'settings:tavilyApiKey',
        copy.webSearch.tavilyApiKey,
        preserveUnreadable
      )
    }
    if (copy.webdav) {
      copy.webdav.password = this.encryptPrefixedString(
        'settings:webdav.password',
        copy.webdav.password,
        preserveUnreadable
      )
    }
    if (copy.proxyUrl !== undefined) {
      copy.proxyUrl = this.encryptPrefixedString(
        'settings:proxyUrl',
        copy.proxyUrl,
        preserveUnreadable
      )
    }
    return copy
  }

  private deserializeSettings(raw: Partial<AppSettings>): AppSettings {
    const merged = mergeSettings(raw)
    if (merged.webSearch.tavilyApiKey !== undefined) {
      merged.webSearch.tavilyApiKey = this.decryptPrefixedString(
        'settings:tavilyApiKey',
        merged.webSearch.tavilyApiKey
      )
    }
    if (merged.webdav) {
      merged.webdav.password = this.decryptPrefixedString(
        'settings:webdav.password',
        merged.webdav.password
      )
    }
    if (merged.proxyUrl !== undefined) {
      merged.proxyUrl = this.decryptPrefixedString('settings:proxyUrl', merged.proxyUrl)
    }
    return merged
  }

  private serializeMCPServers(
    servers: MCPServerConfig[],
    preserveUnreadable = true
  ): MCPServerConfig[] {
    return servers.map((s) => {
      const copy = structuredClone(s)
      if (copy.env) {
        const encEnv: Record<string, string> = {}
        for (const [k, v] of Object.entries(copy.env)) {
          encEnv[k] = this.encryptPrefixedString(`mcp:${s.id}:env:${k}`, v, preserveUnreadable)
        }
        copy.env = encEnv
      }
      if (copy.headers) {
        const encHeaders: Record<string, string> = {}
        for (const [k, v] of Object.entries(copy.headers)) {
          encHeaders[k] = this.encryptPrefixedString(
            `mcp:${s.id}:headers:${k}`,
            v,
            preserveUnreadable
          )
        }
        copy.headers = encHeaders
      }
      return copy
    })
  }

  private deserializeMCPServers(servers: MCPServerConfig[]): MCPServerConfig[] {
    const out: MCPServerConfig[] = []
    for (const raw of servers) {
      const s = sanitizeMCPServerConfig(raw)
      if (!s) continue
      if (s.env) {
        const decEnv: Record<string, string> = {}
        for (const [k, v] of Object.entries(s.env)) {
          decEnv[k] = this.decryptPrefixedString(`mcp:${s.id}:env:${k}`, v)
        }
        s.env = decEnv
      }
      if (s.headers) {
        const decHeaders: Record<string, string> = {}
        for (const [k, v] of Object.entries(s.headers)) {
          decHeaders[k] = this.decryptPrefixedString(`mcp:${s.id}:headers:${k}`, v)
        }
        s.headers = decHeaders
      }
      out.push(s)
    }
    return out
  }

  private loadAll(): void {
    const rawSettings = this.readJson<Partial<AppSettings>>(
      'settings',
      {},
      (v): v is Partial<AppSettings> => isPlainObject(v)
    )
    const settings = this.deserializeSettings(rawSettings)

    const rawProviders = this.readJson<EncryptedProviderFile | null>(
      'providers',
      null,
      (v): v is EncryptedProviderFile => isPlainObject(v) && Array.isArray(v.providers)
    )
    let providers: ProviderConfig[]
    if (rawProviders === null) {
      providers = structuredClone(BUILTIN_PROVIDERS)
    } else {
      providers = rawProviders.providers.map((p) => {
        const { apiKey, apiKeyEncrypted, ...rest } = p
        return {
          ...rest,
          apiKey: this.decryptSecret(p.id, apiKey, apiKeyEncrypted)
        }
      })
    }

    const presets = this.readJson<AssistantPreset[]>(
      'presets',
      structuredClone(BUILTIN_PRESETS),
      (v): v is AssistantPreset[] => Array.isArray(v)
    )
    const snippets = this.readJson<SlashSnippet[]>(
      'snippets',
      structuredClone(BUILTIN_SNIPPETS),
      (v): v is SlashSnippet[] => Array.isArray(v)
    )
    const conversations = this.readJson<Conversation[]>(
      'conversations',
      [],
      (v): v is Conversation[] => Array.isArray(v)
    )
    const memories = this.readJson<MemoryEntry[]>(
      'memories',
      [],
      (v): v is MemoryEntry[] => Array.isArray(v)
    )
    const knowledgeBases = this.readJson<KnowledgeBase[]>(
      'knowledge-bases',
      [],
      (v): v is KnowledgeBase[] => Array.isArray(v)
    )
    const rawMcpServers = this.readJson<MCPServerConfig[]>(
      'mcp-servers',
      [],
      (v): v is MCPServerConfig[] => Array.isArray(v)
    )
    const mcpServers = this.deserializeMCPServers(rawMcpServers)

    this.state = {
      schemaVersion: 1,
      exportedAt: Date.now(),
      settings,
      providers,
      presets,
      snippets,
      conversations,
      memories,
      knowledgeBases,
      mcpServers
    }
  }

  getSnapshot(includeSecrets = true): AppStateSnapshot {
    const snap = structuredClone(this.state)
    snap.exportedAt = Date.now()
    if (!includeSecrets) {
      snap.providers = snap.providers.map((p) => ({
        ...p,
        baseUrl: stripOptionalUrlCredentials(p.baseUrl) ?? '',
        apiKey: '',
        customHeaders: undefined
      }))
      snap.settings = {
        ...snap.settings,
        ...(snap.settings.proxyUrl !== undefined
          ? { proxyUrl: stripOptionalUrlCredentials(snap.settings.proxyUrl) }
          : {}),
        webSearch: {
          ...snap.settings.webSearch,
          tavilyApiKey: '',
          ...(snap.settings.webSearch.searxngUrl !== undefined
            ? { searxngUrl: stripOptionalUrlCredentials(snap.settings.webSearch.searxngUrl) }
            : {})
        },
        ...(snap.settings.webdav
          ? {
              webdav: {
                ...snap.settings.webdav,
                url: stripOptionalUrlCredentials(snap.settings.webdav.url) ?? '',
                username: '',
                password: ''
              }
            }
          : {})
      }
      snap.mcpServers = snap.mcpServers.map((s) => ({
        ...s,
        ...(s.url !== undefined ? { url: stripOptionalUrlCredentials(s.url) } : {}),
        env: undefined,
        headers: undefined
      }))
    }
    return snap
  }

  getSettings(): AppSettings {
    return structuredClone(this.state.settings)
  }

  saveSettings(settings: AppSettings, opts?: { preserveUnreadableSecrets?: boolean }): AppSettings {
    const preserve = opts?.preserveUnreadableSecrets !== false
    if (!preserve) {
      this.unreadableEncryptedKeys.delete('settings:tavilyApiKey')
      this.unreadableEncryptedKeys.delete('settings:webdav.password')
      this.unreadableEncryptedKeys.delete('settings:proxyUrl')
    }
    const normalized = mergeSettings(settings)
    this.state.settings = normalized
    this.scheduleDebouncedWrite(
      'settings',
      () => this.serializeSettings(this.state.settings, preserve),
      180
    )
    return structuredClone(normalized)
  }

  getProviders(): ProviderConfig[] {
    return structuredClone(this.state.providers)
  }

  saveProviders(
    providers: ProviderConfig[],
    opts?: { preserveUnreadableSecrets?: boolean }
  ): ProviderConfig[] {
    const preserve = opts?.preserveUnreadableSecrets !== false
    const clean = providers.map((p) => {
      const copy = { ...p } as ProviderConfig & { apiKeyEncrypted?: string }
      delete copy.apiKeyEncrypted
      return copy
    })

    if (!preserve) {
      for (const k of Array.from(this.unreadableEncryptedKeys.keys())) {
        if (!k.startsWith('settings:') && !k.startsWith('mcp:')) {
          this.unreadableEncryptedKeys.delete(k)
        }
      }
    }

    const serialized: EncryptedProviderFile = {
      providers: clean.map((p) => {
        const { apiKey, ...rest } = p
        if (apiKey) {
          this.unreadableEncryptedKeys.delete(p.id)
          const sec = this.encryptSecret(apiKey)
          return {
            ...rest,
            ...(sec.encrypted ? { apiKeyEncrypted: sec.encrypted } : { apiKey: sec.plain ?? '' })
          }
        }
        if (preserve) {
          const preservedEncrypted = this.unreadableEncryptedKeys.get(p.id)
          if (preservedEncrypted) {
            return { ...rest, apiKeyEncrypted: preservedEncrypted }
          }
        }
        return { ...rest, apiKey: '' }
      })
    }

    this.state.providers = clean
    this.enqueueWrite('providers', serialized)
    return structuredClone(clean)
  }

  getPresets(): AssistantPreset[] {
    return structuredClone(this.state.presets)
  }

  savePresets(presets: AssistantPreset[]): AssistantPreset[] {
    this.state.presets = structuredClone(presets)
    this.enqueueWrite('presets', presets)
    return structuredClone(presets)
  }

  getSnippets(): SlashSnippet[] {
    return structuredClone(this.state.snippets)
  }

  saveSnippets(snippets: SlashSnippet[]): SlashSnippet[] {
    this.state.snippets = structuredClone(snippets)
    this.enqueueWrite('snippets', snippets)
    return structuredClone(snippets)
  }

  getConversations(): Conversation[] {
    return structuredClone(this.state.conversations)
  }

  saveConversations(
    conversations: Conversation[],
    opts?: { preserveAutoApprove?: boolean }
  ): Conversation[] {
    const preserveAutoApprove = opts?.preserveAutoApprove !== false
    const existingById = preserveAutoApprove
      ? new Map(this.state.conversations.map((c) => [c.id, c]))
      : null

    const next = structuredClone(conversations).map((conv) => {
      if (!isPlainObject(conv.settings)) {
        conv.settings = {}
      }
      if (preserveAutoApprove && existingById) {
        const prev = existingById.get(conv.id)
        const prevDir = normalizeWorkDirForCompare(prev?.settings?.workDir)
        const nextDir = normalizeWorkDirForCompare(conv.settings.workDir)
        const keepApproved =
          Boolean(prev?.settings?.autoApproveAgent) && Boolean(nextDir) && prevDir === nextDir
        conv.settings.autoApproveAgent = keepApproved
      }
      return conv
    })

    this.state.conversations = next
    this.scheduleDebouncedWrite('conversations', () => this.state.conversations, 250, true)
    return next
  }

  async setConversationAutoApprove(conversationId: string, approved: boolean): Promise<boolean> {
    const target = this.state.conversations.find((c) => c.id === conversationId)
    if (!target) {
      throw new Error('对话不存在')
    }
    if (!isPlainObject(target.settings)) {
      target.settings = {}
    }
    const effective = approved && Boolean(target.settings.workDir?.trim())
    target.settings.autoApproveAgent = effective
    this.scheduleDebouncedWrite('conversations', () => this.state.conversations, 100, true)
    await this.flushPendingWrites()
    return effective
  }

  getMemories(): MemoryEntry[] {
    return structuredClone(this.state.memories ?? [])
  }

  saveMemories(memories: MemoryEntry[]): MemoryEntry[] {
    this.state.memories = structuredClone(memories)
    this.enqueueWrite('memories', memories)
    return structuredClone(memories)
  }

  getKnowledgeBases(): KnowledgeBase[] {
    return structuredClone(this.state.knowledgeBases)
  }

  saveKnowledgeBases(kbs: KnowledgeBase[]): KnowledgeBase[] {
    this.state.knowledgeBases = structuredClone(kbs)
    this.enqueueWrite('knowledge-bases', kbs)
    return structuredClone(kbs)
  }

  getMCPServers(): MCPServerConfig[] {
    return structuredClone(this.state.mcpServers)
  }

  saveMCPServers(
    servers: MCPServerConfig[],
    opts?: { preserveUnreadableSecrets?: boolean }
  ): MCPServerConfig[] {
    const preserve = opts?.preserveUnreadableSecrets !== false
    const clean = servers
      .map((s) => sanitizeMCPServerConfig(s))
      .filter((s): s is MCPServerConfig => s !== null)
    if (!preserve) {
      for (const k of Array.from(this.unreadableEncryptedKeys.keys())) {
        if (k.startsWith('mcp:')) {
          this.unreadableEncryptedKeys.delete(k)
        }
      }
    }
    this.state.mcpServers = structuredClone(clean)
    this.enqueueWrite('mcp-servers', this.serializeMCPServers(clean, preserve))
    return structuredClone(clean)
  }

  async exportZipBuffer(includeSecrets = false): Promise<Buffer> {
    await this.flushPendingWrites()
    const zip = new JSZip()
    const snapshot = this.getSnapshot(includeSecrets)
    zip.file('chatone-backup.json', JSON.stringify(snapshot, null, 2))
    return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' })
  }

  async importFromBuffer(buf: Buffer): Promise<AppStateSnapshot> {
    if (buf.byteLength > MAX_IMPORT_BYTES) {
      throw new Error('备份文件过大（超过 100MB 限制）')
    }

    const looksLikeZip =
      buf.byteLength >= 4 && buf[0] === 0x50 && buf[1] === 0x4b && (buf[2] === 0x03 || buf[2] === 0x05)

    let jsonText = ''
    if (looksLikeZip) {
      const zip = await JSZip.loadAsync(buf)
      const entryNames = Object.keys(zip.files)
      if (entryNames.length > MAX_ZIP_ENTRIES) {
        throw new Error(`无效的 ZIP 备份：条目数量超过上限 (${MAX_ZIP_ENTRIES})`)
      }
      const entry = zip.file('chatone-backup.json')
      if (!entry || entry.dir) {
        throw new Error('无效的 ChatOne ZIP 备份：未找到 chatone-backup.json')
      }
      let cumulativeBytes = 0
      const rawBytes = await readZipEntryCapped(entry, MAX_IMPORT_BYTES - cumulativeBytes)
      cumulativeBytes += rawBytes.byteLength
      if (cumulativeBytes > MAX_IMPORT_BYTES) {
        throw new Error('解压后的备份内容过大（超过 100MB 限制）')
      }
      jsonText = rawBytes.toString('utf8')
    } else {
      jsonText = buf.toString('utf8')
    }

    const parsed: unknown = JSON.parse(jsonText)
    if (!isPlainObject(parsed)) {
      throw new Error('备份文件格式无效：根节点必须是 JSON 对象')
    }

    const snap = parsed as Partial<AppStateSnapshot> & { type?: unknown }
    const isPairing = snap.type === 'chatone-mobile-pairing'
    const hasKnownField =
      isPlainObject(snap.settings) ||
      Array.isArray(snap.providers) ||
      Array.isArray(snap.presets) ||
      Array.isArray(snap.snippets) ||
      Array.isArray(snap.conversations) ||
      Array.isArray(snap.memories) ||
      Array.isArray(snap.knowledgeBases) ||
      Array.isArray(snap.mcpServers)

    if (!hasKnownField) {
      throw new Error('备份文件不包含任何有效的 ChatOne 数据字段')
    }

    // Validate all sections before mutating disk state
    const nextSettings = isPlainObject(snap.settings)
      ? isPairing
        ? (() => {
            const rawPairing = snap.settings as Record<string, unknown>
            return mergeSettings({
              ...this.state.settings,
              ...(typeof rawPairing.globalSystemPrompt === 'string'
                ? { globalSystemPrompt: rawPairing.globalSystemPrompt }
                : {}),
              ...(typeof rawPairing.useGlobalSystemPrompt === 'boolean'
                ? { useGlobalSystemPrompt: rawPairing.useGlobalSystemPrompt }
                : {}),
              webSearch: sanitizeWebSearchPatch(rawPairing.webSearch, this.state.settings.webSearch),
              webdav: this.state.settings.webdav
            })
          })()
        : mergeSettings(snap.settings)
      : null
    const nextProviders = Array.isArray(snap.providers)
      ? snap.providers
          .map((p) => sanitizeProviderRecord(p))
          .filter((p): p is ProviderConfig => p !== null)
      : null
    if (Array.isArray(snap.providers) && snap.providers.length > 0 && nextProviders?.length === 0) {
      throw new Error('备份中的 providers 列表全部无效，已中止导入以避免清空现有数据')
    }

    const nextPresets = Array.isArray(snap.presets)
      ? snap.presets.filter(
          (p): p is AssistantPreset =>
            isPlainObject(p) && typeof p.id === 'string' && typeof p.name === 'string'
        )
      : null
    if (Array.isArray(snap.presets) && snap.presets.length > 0 && nextPresets?.length === 0) {
      throw new Error('备份中的 presets 列表全部无效，已中止导入以避免清空现有数据')
    }

    const nextSnippets = Array.isArray(snap.snippets)
      ? snap.snippets.filter(
          (s): s is SlashSnippet =>
            isPlainObject(s) && typeof s.id === 'string' && typeof s.command === 'string'
        )
      : null
    if (Array.isArray(snap.snippets) && snap.snippets.length > 0 && nextSnippets?.length === 0) {
      throw new Error('备份中的 snippets 列表全部无效，已中止导入以避免清空现有数据')
    }

    const nextConvs = Array.isArray(snap.conversations)
      ? snap.conversations.filter(isValidConversation).map((c) => {
          const settings = isPlainObject(c.settings) ? { ...c.settings } : {}
          // Never trust imported workspace paths or auto-approve flags
          delete settings.workDir
          settings.autoApproveAgent = false
          return {
            ...c,
            settings
          }
        })
      : null
    if (
      Array.isArray(snap.conversations) &&
      snap.conversations.length > 0 &&
      nextConvs?.length === 0
    ) {
      throw new Error('备份中的 conversations 列表全部无效，已中止导入以避免清空现有数据')
    }

    const nextMemories = Array.isArray(snap.memories)
      ? snap.memories.filter(
          (m): m is MemoryEntry =>
            isPlainObject(m) && typeof m.id === 'string' && typeof m.content === 'string'
        )
      : null
    if (Array.isArray(snap.memories) && snap.memories.length > 0 && nextMemories?.length === 0) {
      throw new Error('备份中的 memories 列表全部无效，已中止导入以避免清空现有数据')
    }

    const nextKBs = Array.isArray(snap.knowledgeBases)
      ? snap.knowledgeBases.filter(isValidKnowledgeBase)
      : null
    if (
      Array.isArray(snap.knowledgeBases) &&
      snap.knowledgeBases.length > 0 &&
      nextKBs?.length === 0
    ) {
      throw new Error('备份中的 knowledgeBases 列表全部无效，已中止导入以避免清空现有数据')
    }

    const nextMCPs = Array.isArray(snap.mcpServers)
      ? snap.mcpServers
          .map((m) => sanitizeMCPServerConfig(m))
          .filter((m): m is MCPServerConfig => m !== null)
          .map((m) =>
            // Force imported stdio MCP servers disabled to prevent arbitrary command execution on restore
            m.transport === 'stdio' ? { ...m, enabled: false } : m
          )
      : null
    if (Array.isArray(snap.mcpServers) && snap.mcpServers.length > 0 && nextMCPs?.length === 0) {
      throw new Error('备份中的 mcpServers 列表全部无效，已中止导入以避免清空现有数据')
    }

    if (nextSettings) this.saveSettings(nextSettings, { preserveUnreadableSecrets: false })
    if (nextProviders) this.saveProviders(nextProviders, { preserveUnreadableSecrets: false })
    if (nextPresets) this.savePresets(nextPresets)
    if (nextSnippets) this.saveSnippets(nextSnippets)
    if (nextConvs) this.saveConversations(nextConvs, { preserveAutoApprove: false })
    if (nextMemories) this.saveMemories(nextMemories)
    if (nextKBs) this.saveKnowledgeBases(nextKBs)
    if (nextMCPs) this.saveMCPServers(nextMCPs, { preserveUnreadableSecrets: false })

    await this.flushPendingWrites()
    return this.getSnapshot(true)
  }

  private validateWebDAVConfig(config: WebDAVConfig): { url: string; remotePath: string } {
    let parsed: URL
    try {
      parsed = new URL(config.url.trim())
    } catch {
      throw new Error('WebDAV 服务器地址格式无效')
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      throw new Error('WebDAV 地址必须使用 http 或 https 协议')
    }
    const rawPath = (config.remotePath || '').trim().replace(/\\/g, '/')
    if (!rawPath || rawPath === '/' || rawPath.endsWith('/') || rawPath.includes('\0')) {
      throw new Error('WebDAV 远程文件路径无效，请指定具体文件名（如 /chatone-backup.zip）')
    }
    const segments = rawPath.split('/')
    const cleanSegments: string[] = []
    for (const seg of segments) {
      if (!seg) continue
      let decoded = seg
      try {
        decoded = decodeURIComponent(seg)
      } catch {
        throw new Error('WebDAV 远程文件路径包含无效编码')
      }
      if (
        decoded === '.' ||
        decoded === '..' ||
        decoded.includes('/') ||
        decoded.includes('\\') ||
        decoded.includes('\0')
      ) {
        throw new Error('WebDAV 远程文件路径不允许包含 .、.. 或路径分隔符')
      }
      cleanSegments.push(seg)
    }
    if (cleanSegments.length === 0) {
      throw new Error('WebDAV 远程文件路径无效，请指定具体文件名（如 /chatone-backup.zip）')
    }
    const remotePath = `/${cleanSegments.join('/')}`
    const cleanBase = parsed.pathname.replace(/\/+$/, '')
    parsed.pathname = cleanBase ? `${cleanBase}/` : '/'
    parsed.search = ''
    parsed.hash = ''
    return { url: parsed.toString(), remotePath }
  }

  async backupToWebDAV(
    config: WebDAVConfig,
    includeSecrets = false
  ): Promise<{ ok: boolean; path: string }> {
    const { url, remotePath } = this.validateWebDAVConfig(config)
    const client = createClient(url, {
      username: config.username,
      password: config.password
    })
    const dir = remotePath.slice(0, remotePath.lastIndexOf('/')) || '/'
    if (dir !== '/') {
      let dirExists = false
      try {
        dirExists = await client.exists(dir, { signal: AbortSignal.timeout(30000) })
      } catch (err) {
        const status = (err as { status?: number })?.status
        if (status !== 404) throw err
      }
      if (!dirExists) {
        await client.createDirectory(dir, {
          recursive: true,
          signal: AbortSignal.timeout(30000)
        })
      }
    }
    const zipBuf = await this.exportZipBuffer(includeSecrets)
    await client.putFileContents(remotePath, zipBuf, {
      overwrite: true,
      signal: AbortSignal.timeout(30000)
    })
    const latest = this.state.settings
    const updatedSettings: AppSettings = {
      ...latest,
      webdav: { ...config, remotePath, lastBackupAt: Date.now() }
    }
    this.saveSettings(updatedSettings)
    return { ok: true, path: remotePath }
  }

  async restoreFromWebDAV(config: WebDAVConfig): Promise<AppStateSnapshot> {
    const { url, remotePath } = this.validateWebDAVConfig(config)
    const client = createClient(url, {
      username: config.username,
      password: config.password
    })
    try {
      const info = await client.stat(remotePath, { signal: AbortSignal.timeout(30000) })
      const size =
        info && typeof info === 'object' && 'size' in info
          ? Number((info as { size?: number }).size ?? 0)
          : 0
      if (Number.isFinite(size) && size > MAX_IMPORT_BYTES) {
        throw new Error('远程备份文件过大（超过 100MB 限制）')
      }
    } catch (err) {
      if (err instanceof Error && err.message.includes('超过 100MB')) {
        throw err
      }
      // Continue to streaming download with hard byte cap if server doesn't support PROPFIND size
    }

    const buf = await new Promise<Buffer>((resolvePromise, rejectPromise) => {
      const stream = client.createReadStream(remotePath, {
        signal: AbortSignal.timeout(30000)
      })
      const chunks: Buffer[] = []
      let total = 0
      let settled = false
      const fail = (err: Error) => {
        if (settled) return
        settled = true
        if ('destroy' in stream && typeof stream.destroy === 'function') {
          stream.destroy()
        }
        rejectPromise(err)
      }
      stream.on('data', (chunk: Buffer | Uint8Array | string) => {
        if (settled) return
        const piece = typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : Buffer.from(chunk)
        total += piece.byteLength
        if (total > MAX_IMPORT_BYTES) {
          fail(new Error('远程备份文件过大（超过 100MB 限制）'))
          return
        }
        chunks.push(piece)
      })
      stream.on('error', (err) => fail(err instanceof Error ? err : new Error(String(err))))
      stream.on('end', () => {
        if (settled) return
        settled = true
        resolvePromise(Buffer.concat(chunks))
      })
    })
    return this.importFromBuffer(buf)
  }
}
