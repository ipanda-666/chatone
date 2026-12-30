import JSZip from 'jszip'
import {
  BUILTIN_PRESETS,
  BUILTIN_PROVIDERS,
  BUILTIN_SNIPPETS,
  DEFAULT_APP_SETTINGS
} from '@shared/presets'
import { normalizeMirrorList } from '@shared/updater'
import type {
  AppSettings,
  AppStateSnapshot,
  AssistantPreset,
  Conversation,
  KnowledgeBase,
  MCPServerConfig,
  MemoryEntry,
  ProviderConfig,
  SlashSnippet
} from '@shared/types'

const DB_NAME = 'chatone-mobile-db'
const STORE_NAME = 'kv'
const LS_PREFIX = 'chatone_mobile_'
const CORRUPT_BACKUP_PREFIX = 'chatone_corrupt_backup_'
const MAX_IMPORT_BYTES = 100 * 1024 * 1024 // 100 MB safety cap
const DEBOUNCE_WRITE_MS = 250

type StoreKey =
  | 'settings'
  | 'providers'
  | 'presets'
  | 'snippets'
  | 'conversations'
  | 'memories'
  | 'knowledgeBases'
  | 'mcpServers'

interface StoredEnvelope<T> {
  __chatoneEnvelope: true
  _rev: number
  _savedAt: number
  data: T
}

interface ReadCandidate<T> {
  data: T
  rev: number
  savedAt: number
  source: 'idb' | 'ls'
}

const VALID_PROTOCOLS = new Set(['openai', 'openai-responses', 'anthropic', 'gemini', 'ollama'])
const VALID_TRANSPORTS = new Set(['stdio', 'sse', 'streamable-http'])
const VALID_SEARCH_PROVIDERS = new Set(['duckduckgo', 'bing', 'tavily', 'searxng'])

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}

function isEnvelope<T>(v: unknown): v is StoredEnvelope<T> {
  return (
    isPlainObject(v) &&
    v.__chatoneEnvelope === true &&
    typeof v._rev === 'number' &&
    typeof v._savedAt === 'number' &&
    'data' in v
  )
}

function stripUrlCredentials(rawUrl: string | undefined): string | undefined {
  if (!rawUrl || !rawUrl.trim()) return rawUrl
  const trimmed = rawUrl.trim()
  try {
    const parsed = new URL(trimmed)
    if (parsed.username || parsed.password) {
      parsed.username = ''
      parsed.password = ''
      return parsed.toString()
    }
    return trimmed
  } catch {
    return trimmed.replace(/\/\/[^/@\s]+@/, '//')
  }
}

function backupCorruptLocalStorage(key: StoreKey, raw: string): void {
  try {
    localStorage.setItem(`${CORRUPT_BACKUP_PREFIX}${Date.now()}_${key}`, raw)
  } catch (err) {
    console.warn(`[MobileStore] Failed to backup corrupt localStorage entry "${key}":`, err)
  }
}

function extractPairingSettings(
  current: AppSettings,
  incoming: Record<string, unknown>
): AppSettings {
  const next: Partial<AppSettings> = {
    ...current,
    webdav: current.webdav
  }
  if (typeof incoming.globalSystemPrompt === 'string') {
    next.globalSystemPrompt = incoming.globalSystemPrompt
  }
  if (typeof incoming.useGlobalSystemPrompt === 'boolean') {
    next.useGlobalSystemPrompt = incoming.useGlobalSystemPrompt
  }
  if (isPlainObject(incoming.webSearch)) {
    const ws = incoming.webSearch
    const mergedSearch = { ...current.webSearch }
    if (typeof ws.provider === 'string' && VALID_SEARCH_PROVIDERS.has(ws.provider)) {
      mergedSearch.provider = ws.provider as AppSettings['webSearch']['provider']
    }
    if (typeof ws.tavilyApiKey === 'string') {
      mergedSearch.tavilyApiKey = ws.tavilyApiKey
    }
    if (typeof ws.searxngUrl === 'string') {
      mergedSearch.searxngUrl = ws.searxngUrl
    }
    if (typeof ws.maxResults === 'number' && Number.isFinite(ws.maxResults)) {
      mergedSearch.maxResults = Math.max(1, Math.min(20, Math.floor(ws.maxResults)))
    }
    if (typeof ws.fetchPageContent === 'boolean') {
      mergedSearch.fetchPageContent = ws.fetchPageContent
    }
    next.webSearch = mergedSearch
  }
  return mergeMobileSettings(next)
}

function isValidProvider(p: unknown): p is ProviderConfig {
  return (
    isPlainObject(p) &&
    typeof p.id === 'string' &&
    p.id.length > 0 &&
    typeof p.name === 'string' &&
    typeof p.protocol === 'string' &&
    VALID_PROTOCOLS.has(p.protocol) &&
    typeof p.baseUrl === 'string' &&
    Array.isArray(p.models)
  )
}

function isValidPreset(p: unknown): p is AssistantPreset {
  return (
    isPlainObject(p) &&
    typeof p.id === 'string' &&
    p.id.length > 0 &&
    typeof p.name === 'string' &&
    typeof p.systemPrompt === 'string'
  )
}

function isValidSnippet(s: unknown): s is SlashSnippet {
  return (
    isPlainObject(s) &&
    typeof s.id === 'string' &&
    s.id.length > 0 &&
    typeof s.command === 'string' &&
    typeof s.content === 'string'
  )
}

function isValidConversation(c: unknown): c is Conversation {
  return (
    isPlainObject(c) &&
    typeof c.id === 'string' &&
    c.id.length > 0 &&
    typeof c.title === 'string' &&
    isPlainObject(c.settings) &&
    Array.isArray(c.messages) &&
    c.messages.every(
      (m) =>
        isPlainObject(m) &&
        typeof m.id === 'string' &&
        (m.role === 'user' || m.role === 'assistant' || m.role === 'system') &&
        typeof m.content === 'string'
    )
  )
}

function isValidMemory(m: unknown): m is MemoryEntry {
  return (
    isPlainObject(m) &&
    typeof m.id === 'string' &&
    m.id.length > 0 &&
    typeof m.title === 'string' &&
    typeof m.content === 'string'
  )
}

function isValidKnowledgeBase(k: unknown): k is KnowledgeBase {
  return (
    isPlainObject(k) &&
    typeof k.id === 'string' &&
    k.id.length > 0 &&
    typeof k.name === 'string' &&
    Array.isArray(k.documents) &&
    Array.isArray(k.chunks)
  )
}

function isValidMCPServer(m: unknown): m is MCPServerConfig {
  return (
    isPlainObject(m) &&
    typeof m.id === 'string' &&
    m.id.length > 0 &&
    typeof m.name === 'string' &&
    typeof m.transport === 'string' &&
    VALID_TRANSPORTS.has(m.transport)
  )
}

interface JSZipStreamHelper {
  on(event: 'data', listener: (chunk: Uint8Array) => void): JSZipStreamHelper
  on(event: 'error', listener: (err: Error) => void): JSZipStreamHelper
  on(event: 'end', listener: () => void): JSZipStreamHelper
  pause(): void
  resume(): void
}

async function readZipEntryBounded(zip: JSZip, entryName: string, maxBytes: number): Promise<Uint8Array> {
  const entry = zip.file(entryName)
  if (!entry) throw new Error(`无效的 ChatOne ZIP 备份：未找到 ${entryName}`)

  // Also guard against zip bombs across all entries
  const declaredTotal = Object.values(zip.files).reduce((sum, f) => {
    const size = (f as { _data?: { uncompressedSize?: number } })._data?.uncompressedSize
    return sum + (typeof size === 'number' && size > 0 ? size : 0)
  }, 0)
  if (declaredTotal > maxBytes) {
    throw new Error('ZIP 备份声明的解压体积过大（超过 100MB 限制）')
  }

  const streamFactory = (entry as unknown as { internalStream?: (type: 'uint8array') => JSZipStreamHelper })
    .internalStream
  if (typeof streamFactory !== 'function') {
    const raw = await entry.async('uint8array')
    if (raw.byteLength > maxBytes) {
      throw new Error('解压后的备份内容过大（超过 100MB 限制）')
    }
    return raw
  }

  return new Promise<Uint8Array>((resolve, reject) => {
    const chunks: Uint8Array[] = []
    let total = 0
    let settled = false
    const stream = streamFactory.call(entry, 'uint8array')
    stream
      .on('data', (chunk: Uint8Array) => {
        if (settled) return
        total += chunk.byteLength
        if (total > maxBytes) {
          settled = true
          stream.pause()
          reject(new Error('解压后的备份内容过大（超过 100MB 限制）'))
          return
        }
        chunks.push(chunk)
      })
      .on('error', (err: Error) => {
        if (settled) return
        settled = true
        reject(err)
      })
      .on('end', () => {
        if (settled) return
        settled = true
        const out = new Uint8Array(total)
        let offset = 0
        for (const c of chunks) {
          out.set(c, offset)
          offset += c.byteLength
        }
        resolve(out)
      })
    stream.resume()
  })
}

export function mergeMobileSettings(partial?: Partial<AppSettings> | null): AppSettings {
  const src = isPlainObject(partial) ? (partial as Partial<AppSettings>) : {}
  return {
    ...DEFAULT_APP_SETTINGS,
    ...src,
    updateMirrorEnabled:
      typeof src.updateMirrorEnabled === 'boolean'
        ? src.updateMirrorEnabled
        : DEFAULT_APP_SETTINGS.updateMirrorEnabled,
    updateMirrorUrls:
      src.updateMirrorUrls !== undefined
        ? normalizeMirrorList(src.updateMirrorUrls)
        : DEFAULT_APP_SETTINGS.updateMirrorUrls,
    webSearch: {
      ...DEFAULT_APP_SETTINGS.webSearch,
      ...(isPlainObject(src.webSearch) ? src.webSearch : {})
    },
    webdav: src.webdav
      ? {
          url: String(src.webdav.url ?? ''),
          username: String(src.webdav.username ?? ''),
          password: String(src.webdav.password ?? ''),
          remotePath: String(src.webdav.remotePath ?? '/chatone-backup.zip'),
          ...(typeof src.webdav.lastBackupAt === 'number'
            ? { lastBackupAt: src.webdav.lastBackupAt }
            : {})
        }
      : DEFAULT_APP_SETTINGS.webdav
  }
}

function openDB(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null)
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open(DB_NAME, 1)
      req.onupgradeneeded = () => {
        const db = req.result
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          db.createObjectStore(STORE_NAME)
        }
      }
      req.onsuccess = () => resolve(req.result)
      req.onerror = () => {
        console.warn('[MobileStore] Failed to open IndexedDB, will use localStorage fallback:', req.error)
        resolve(null)
      }
    } catch (err) {
      console.warn('[MobileStore] IndexedDB open threw, will use localStorage fallback:', err)
      resolve(null)
    }
  })
}

async function idbGetWithMeta<T>(
  db: IDBDatabase | null,
  key: StoreKey
): Promise<{ value: T | null; rev: number; savedAt: number }> {
  let idbCandidate: ReadCandidate<T> | null = null
  let lsCandidate: ReadCandidate<T> | null = null

  if (db) {
    try {
      const raw = await new Promise<unknown>((resolve, reject) => {
        const tx = db.transaction(STORE_NAME, 'readonly')
        const req = tx.objectStore(STORE_NAME).get(key)
        req.onsuccess = () => resolve(req.result)
        req.onerror = () => reject(req.error || tx.error)
      })
      if (raw !== undefined && raw !== null) {
        if (isEnvelope<T>(raw)) {
          idbCandidate = { data: raw.data, rev: raw._rev, savedAt: raw._savedAt, source: 'idb' }
        } else {
          idbCandidate = { data: raw as T, rev: 0, savedAt: 0, source: 'idb' }
        }
      }
    } catch (err) {
      console.warn(`[MobileStore] IndexedDB read failed for "${key}":`, err)
    }
  }

  let lsRaw: string | null = null
  try {
    lsRaw = localStorage.getItem(`${LS_PREFIX}${key}`)
  } catch (err) {
    console.warn(`[MobileStore] localStorage read failed for "${key}":`, err)
  }
  if (lsRaw) {
    try {
      const parsed: unknown = JSON.parse(lsRaw)
      if (isEnvelope<T>(parsed)) {
        lsCandidate = { data: parsed.data, rev: parsed._rev, savedAt: parsed._savedAt, source: 'ls' }
      } else {
        lsCandidate = { data: parsed as T, rev: 0, savedAt: 0, source: 'ls' }
      }
    } catch (err) {
      console.warn(`[MobileStore] Corrupt JSON in localStorage for "${key}", backing up and resetting:`, err)
      backupCorruptLocalStorage(key, lsRaw)
      try {
        localStorage.removeItem(`${LS_PREFIX}${key}`)
      } catch {
        // ignore removal failure
      }
    }
  }

  if (idbCandidate && lsCandidate) {
    const winner =
      lsCandidate.rev > idbCandidate.rev ||
      (lsCandidate.rev === idbCandidate.rev && lsCandidate.savedAt > idbCandidate.savedAt)
        ? lsCandidate
        : idbCandidate
    return { value: winner.data, rev: winner.rev, savedAt: winner.savedAt }
  }
  const single = idbCandidate ?? lsCandidate
  if (single) {
    return { value: single.data, rev: single.rev, savedAt: single.savedAt }
  }
  return { value: null, rev: 0, savedAt: 0 }
}

async function idbSetEnvelope<T>(
  db: IDBDatabase | null,
  key: StoreKey,
  envelope: StoredEnvelope<T>
): Promise<void> {
  let idbError: unknown = null
  if (db) {
    try {
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(STORE_NAME, 'readwrite')
        const req = tx.objectStore(STORE_NAME).put(envelope, key)
        tx.oncomplete = () => resolve()
        tx.onerror = () => reject(tx.error || req.error)
        tx.onabort = () => reject(tx.error || new Error('IndexedDB transaction aborted'))
      })
      // Clean up stale fallback copy so future reads never see outdated data
      try {
        localStorage.removeItem(`${LS_PREFIX}${key}`)
      } catch {
        // ignore cleanup error
      }
      return
    } catch (err) {
      idbError = err
      console.warn(`[MobileStore] IndexedDB write failed for "${key}", falling back to localStorage:`, err)
    }
  }

  try {
    localStorage.setItem(`${LS_PREFIX}${key}`, JSON.stringify(envelope))
  } catch (lsErr) {
    console.warn(`[MobileStore] localStorage write failed for "${key}":`, lsErr)
    const msg =
      lsErr instanceof Error
        ? lsErr.message
        : idbError instanceof Error
          ? idbError.message
          : String(lsErr)
    throw new Error(`本地存储写入失败 (${key}): ${msg}`)
  }
}

export class MobileStore {
  private dbPromise: Promise<IDBDatabase | null>
  private state: AppStateSnapshot | null = null
  private loadPromise: Promise<AppStateSnapshot> | null = null
  private writeQueues = new Map<StoreKey, Promise<void>>()
  private debounceTimers = new Map<StoreKey, { timer: ReturnType<typeof setTimeout>; flushFn: () => Promise<void> }>()
  private keyRevs = new Map<StoreKey, number>()
  private lastWriteError: Error | null = null

  constructor() {
    this.dbPromise = openDB()
  }

  getLastWriteError(): Error | null {
    return this.lastWriteError
  }

  private nextEnvelope<T>(key: StoreKey, data: T): StoredEnvelope<T> {
    const rev = (this.keyRevs.get(key) ?? 0) + 1
    this.keyRevs.set(key, rev)
    return {
      __chatoneEnvelope: true,
      _rev: rev,
      _savedAt: Date.now(),
      data
    }
  }

  private enqueueWrite<T>(key: StoreKey, value: T): Promise<void> {
    const existing = this.debounceTimers.get(key)
    if (existing) {
      clearTimeout(existing.timer)
      this.debounceTimers.delete(key)
    }
    const envelope = this.nextEnvelope(key, structuredClone(value))
    const prev = this.writeQueues.get(key) ?? Promise.resolve()
    const next = prev
      .catch(() => {})
      .then(async () => {
        const db = await this.dbPromise
        await idbSetEnvelope(db, key, envelope)
        this.lastWriteError = null
      })
      .catch((err) => {
        const error = err instanceof Error ? err : new Error(String(err))
        this.lastWriteError = error
        console.warn(`[MobileStore] Persist failed for "${key}":`, error)
        throw error
      })
    this.writeQueues.set(key, next)
    void next.finally(() => {
      if (this.writeQueues.get(key) === next) {
        this.writeQueues.delete(key)
      }
    })
    return next
  }

  private scheduleDebouncedWrite<T>(
    key: StoreKey,
    getData: () => T,
    delayMs = DEBOUNCE_WRITE_MS
  ): void {
    const existing = this.debounceTimers.get(key)
    if (existing) {
      clearTimeout(existing.timer)
    }
    const flushFn = () => {
      this.debounceTimers.delete(key)
      return this.enqueueWrite(key, getData())
    }
    const timer = setTimeout(() => {
      void flushFn().catch(() => {
        // Error is already logged via console.warn and recorded in lastWriteError
      })
    }, delayMs)
    this.debounceTimers.set(key, { timer, flushFn })
  }

  async flushPendingWrites(): Promise<void> {
    const flushed: Promise<void>[] = []
    for (const [, entry] of Array.from(this.debounceTimers.entries())) {
      clearTimeout(entry.timer)
      flushed.push(entry.flushFn())
    }
    this.debounceTimers.clear()
    const pending = [...flushed, ...Array.from(this.writeQueues.values())]
    if (pending.length > 0) {
      const results = await Promise.allSettled(pending)
      for (const r of results) {
        if (r.status === 'rejected') {
          console.warn('[MobileStore] Flush write error:', r.reason)
        }
      }
    }
  }

  async ensureLoaded(): Promise<AppStateSnapshot> {
    if (this.state) return this.state
    if (this.loadPromise) return this.loadPromise

    this.loadPromise = (async () => {
      const db = await this.dbPromise
      const [
        rawSettings,
        rawProviders,
        rawPresets,
        rawSnippets,
        rawConvs,
        rawMemories,
        rawKbs,
        rawMcps
      ] = await Promise.all([
        idbGetWithMeta<Partial<AppSettings>>(db, 'settings'),
        idbGetWithMeta<ProviderConfig[]>(db, 'providers'),
        idbGetWithMeta<AssistantPreset[]>(db, 'presets'),
        idbGetWithMeta<SlashSnippet[]>(db, 'snippets'),
        idbGetWithMeta<Conversation[]>(db, 'conversations'),
        idbGetWithMeta<MemoryEntry[]>(db, 'memories'),
        idbGetWithMeta<KnowledgeBase[]>(db, 'knowledgeBases'),
        idbGetWithMeta<MCPServerConfig[]>(db, 'mcpServers')
      ])

      this.keyRevs.set('settings', rawSettings.rev)
      this.keyRevs.set('providers', rawProviders.rev)
      this.keyRevs.set('presets', rawPresets.rev)
      this.keyRevs.set('snippets', rawSnippets.rev)
      this.keyRevs.set('conversations', rawConvs.rev)
      this.keyRevs.set('memories', rawMemories.rev)
      this.keyRevs.set('knowledgeBases', rawKbs.rev)
      this.keyRevs.set('mcpServers', rawMcps.rev)

      this.state = {
        schemaVersion: 1,
        exportedAt: Date.now(),
        settings: mergeMobileSettings(rawSettings.value),
        providers: Array.isArray(rawProviders.value)
          ? rawProviders.value
          : structuredClone(BUILTIN_PROVIDERS),
        presets: Array.isArray(rawPresets.value)
          ? rawPresets.value
          : structuredClone(BUILTIN_PRESETS),
        snippets: Array.isArray(rawSnippets.value)
          ? rawSnippets.value
          : structuredClone(BUILTIN_SNIPPETS),
        conversations: Array.isArray(rawConvs.value) ? rawConvs.value : [],
        memories: Array.isArray(rawMemories.value) ? rawMemories.value : [],
        knowledgeBases: Array.isArray(rawKbs.value) ? rawKbs.value : [],
        mcpServers: Array.isArray(rawMcps.value) ? rawMcps.value : []
      }
      return this.state
    })().finally(() => {
      this.loadPromise = null
    })

    return this.loadPromise
  }

  getSnapshotSync(includeSecrets = true): AppStateSnapshot {
    const base = this.state ?? {
      schemaVersion: 1 as const,
      exportedAt: Date.now(),
      settings: mergeMobileSettings(null),
      providers: structuredClone(BUILTIN_PROVIDERS),
      presets: structuredClone(BUILTIN_PRESETS),
      snippets: structuredClone(BUILTIN_SNIPPETS),
      conversations: [],
      memories: [],
      knowledgeBases: [],
      mcpServers: []
    }
    const snap = structuredClone(base)
    snap.exportedAt = Date.now()
    if (!includeSecrets) {
      snap.providers = snap.providers.map((p) => ({
        ...p,
        apiKey: '',
        customHeaders: undefined
      }))
      snap.settings = {
        ...snap.settings,
        proxyUrl: stripUrlCredentials(snap.settings.proxyUrl),
        webSearch: { ...snap.settings.webSearch, tavilyApiKey: '' },
        ...(snap.settings.webdav ? { webdav: { ...snap.settings.webdav, password: '' } } : {})
      }
      snap.mcpServers = snap.mcpServers.map((s) => ({ ...s, env: undefined, headers: undefined }))
    }
    return snap
  }

  async saveSettings(settings: AppSettings): Promise<AppSettings> {
    const state = await this.ensureLoaded()
    const normalized = mergeMobileSettings(settings)
    state.settings = normalized
    this.scheduleDebouncedWrite('settings', () => state.settings, DEBOUNCE_WRITE_MS)
    return structuredClone(normalized)
  }

  async saveProviders(providers: ProviderConfig[]): Promise<ProviderConfig[]> {
    const state = await this.ensureLoaded()
    state.providers = structuredClone(providers)
    await this.enqueueWrite('providers', state.providers)
    return structuredClone(state.providers)
  }

  async savePresets(presets: AssistantPreset[]): Promise<AssistantPreset[]> {
    const state = await this.ensureLoaded()
    state.presets = structuredClone(presets)
    await this.enqueueWrite('presets', state.presets)
    return structuredClone(state.presets)
  }

  async saveSnippets(snippets: SlashSnippet[]): Promise<SlashSnippet[]> {
    const state = await this.ensureLoaded()
    state.snippets = structuredClone(snippets)
    await this.enqueueWrite('snippets', state.snippets)
    return structuredClone(state.snippets)
  }

  async saveConversations(conversations: Conversation[]): Promise<Conversation[]> {
    const state = await this.ensureLoaded()
    state.conversations = structuredClone(conversations)
    this.scheduleDebouncedWrite('conversations', () => state.conversations, DEBOUNCE_WRITE_MS)
    return structuredClone(state.conversations)
  }

  async saveMemories(memories: MemoryEntry[]): Promise<MemoryEntry[]> {
    const state = await this.ensureLoaded()
    state.memories = structuredClone(memories)
    await this.enqueueWrite('memories', state.memories)
    return structuredClone(state.memories)
  }

  async saveKnowledgeBases(kbs: KnowledgeBase[]): Promise<KnowledgeBase[]> {
    const state = await this.ensureLoaded()
    state.knowledgeBases = structuredClone(kbs)
    await this.enqueueWrite('knowledgeBases', state.knowledgeBases)
    return structuredClone(state.knowledgeBases)
  }

  async saveMCPServers(servers: MCPServerConfig[]): Promise<MCPServerConfig[]> {
    const state = await this.ensureLoaded()
    state.mcpServers = structuredClone(servers)
    await this.enqueueWrite('mcpServers', state.mcpServers)
    return structuredClone(state.mcpServers)
  }

  async exportZipBytes(includeSecrets = false): Promise<Uint8Array> {
    await this.ensureLoaded()
    await this.flushPendingWrites()
    const zip = new JSZip()
    const snap = this.getSnapshotSync(includeSecrets)
    zip.file('chatone-backup.json', JSON.stringify(snap, null, 2))
    return zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' })
  }

  async importFromBytes(bytes: Uint8Array): Promise<AppStateSnapshot> {
    await this.ensureLoaded()
    await this.flushPendingWrites()

    if (bytes.byteLength > MAX_IMPORT_BYTES) {
      throw new Error('备份文件过大（超过 100MB 限制）')
    }

    const looksLikeZip =
      bytes.byteLength >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b && (bytes[2] === 0x03 || bytes[2] === 0x05)

    let jsonText = ''
    if (looksLikeZip) {
      const zip = await JSZip.loadAsync(bytes)
      const rawBytes = await readZipEntryBounded(zip, 'chatone-backup.json', MAX_IMPORT_BYTES)
      jsonText = new TextDecoder('utf-8').decode(rawBytes)
    } else {
      jsonText = new TextDecoder('utf-8').decode(bytes)
    }

    const parsed: unknown = JSON.parse(jsonText)
    if (!isPlainObject(parsed)) throw new Error('备份文件格式无效：根节点必须是 JSON 对象')

    const snap = parsed as Partial<AppStateSnapshot> & { type?: unknown }
    const hasKnownField =
      isPlainObject(snap.settings) ||
      Array.isArray(snap.providers) ||
      Array.isArray(snap.presets) ||
      Array.isArray(snap.snippets) ||
      Array.isArray(snap.conversations) ||
      Array.isArray(snap.memories) ||
      Array.isArray(snap.knowledgeBases) ||
      Array.isArray(snap.mcpServers)

    if (!hasKnownField) throw new Error('备份文件不包含任何有效的 ChatOne 数据字段')

    const current = this.getSnapshotSync(true).settings
    const isPairing = snap.type === 'chatone-mobile-pairing'

    // Validate all sections before mutating stored state
    const nextSettings = isPlainObject(snap.settings)
      ? isPairing
        ? extractPairingSettings(current, snap.settings)
        : mergeMobileSettings(snap.settings as Partial<AppSettings>)
      : null
    const nextProviders = Array.isArray(snap.providers)
      ? snap.providers.filter(isValidProvider)
      : null
    const nextPresets = Array.isArray(snap.presets)
      ? snap.presets.filter(isValidPreset)
      : null
    const nextSnippets = Array.isArray(snap.snippets)
      ? snap.snippets.filter(isValidSnippet)
      : null
    const nextConvs = Array.isArray(snap.conversations)
      ? snap.conversations.filter(isValidConversation)
      : null
    const nextMemories = Array.isArray(snap.memories)
      ? snap.memories.filter(isValidMemory)
      : null
    const nextKBs = Array.isArray(snap.knowledgeBases)
      ? snap.knowledgeBases.filter(isValidKnowledgeBase)
      : null
    const nextMCPs = Array.isArray(snap.mcpServers)
      ? snap.mcpServers.filter(isValidMCPServer)
      : null

    if (nextSettings) {
      const state = await this.ensureLoaded()
      state.settings = nextSettings
      await this.enqueueWrite('settings', nextSettings)
    }
    if (nextProviders) await this.saveProviders(nextProviders)
    if (nextPresets) await this.savePresets(nextPresets)
    if (nextSnippets) await this.saveSnippets(nextSnippets)
    if (nextConvs) {
      const state = await this.ensureLoaded()
      state.conversations = structuredClone(nextConvs)
      await this.enqueueWrite('conversations', state.conversations)
    }
    if (nextMemories) await this.saveMemories(nextMemories)
    if (nextKBs) await this.saveKnowledgeBases(nextKBs)
    if (nextMCPs) await this.saveMCPServers(nextMCPs)

    return this.getSnapshotSync(true)
  }

  async exportPairingJson(includeSecrets: boolean): Promise<string> {
    await this.ensureLoaded()
    await this.flushPendingWrites()
    const snap = this.getSnapshotSync(includeSecrets)
    return JSON.stringify(
      {
        schemaVersion: 1,
        type: 'chatone-mobile-pairing',
        exportedAt: Date.now(),
        providers: snap.providers,
        presets: snap.presets,
        snippets: snap.snippets,
        settings: {
          globalSystemPrompt: snap.settings.globalSystemPrompt,
          useGlobalSystemPrompt: snap.settings.useGlobalSystemPrompt,
          webSearch: snap.settings.webSearch
        }
      },
      null,
      2
    )
  }
}
