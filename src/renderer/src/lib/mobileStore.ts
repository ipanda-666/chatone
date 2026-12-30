import JSZip from 'jszip'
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
  SlashSnippet
} from '@shared/types'

const DB_NAME = 'chatone-mobile-db'
const STORE_NAME = 'kv'
const LS_PREFIX = 'chatone_mobile_'
const CORRUPT_BACKUP_PREFIX = 'chatone_corrupt_backup_'
const MAX_IMPORT_BYTES = 100 * 1024 * 1024 // 100 MB safety cap
const MAX_ZIP_ENTRIES = 1000
const DEBOUNCE_WRITE_MS = 250
const BROADCAST_CHANNEL_NAME = 'chatone-mobile-store'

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

function sanitizeOptionalUrl(rawUrl: string | undefined): string | undefined {
  if (!rawUrl || !rawUrl.trim()) return rawUrl
  return stripUrlCredentials(rawUrl)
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

function isValidKBDocument(d: unknown): boolean {
  return (
    isPlainObject(d) &&
    typeof d.id === 'string' &&
    d.id.length > 0 &&
    typeof d.name === 'string'
  )
}

function isValidKBChunk(c: unknown): boolean {
  if (!isPlainObject(c)) return false
  if (typeof c.id !== 'string' || c.id.length === 0) return false
  if (typeof c.docId !== 'string' || c.docId.length === 0) return false
  if (typeof c.content !== 'string') return false
  if (c.embedding !== undefined) {
    if (!Array.isArray(c.embedding) || !c.embedding.every((n) => typeof n === 'number' && Number.isFinite(n))) {
      return false
    }
  }
  return true
}

function isValidKnowledgeBase(k: unknown): k is KnowledgeBase {
  return (
    isPlainObject(k) &&
    typeof k.id === 'string' &&
    k.id.length > 0 &&
    typeof k.name === 'string' &&
    Array.isArray(k.documents) &&
    k.documents.every(isValidKBDocument) &&
    Array.isArray(k.chunks) &&
    k.chunks.every(isValidKBChunk)
  )
}

function validateImportedCollection<T>(
  raw: unknown,
  validator: (item: unknown) => item is T,
  label: string
): T[] | null {
  if (!Array.isArray(raw)) return null
  const valid = raw.filter(validator)
  if (raw.length > 0 && valid.length === 0) {
    throw new Error(`备份中的「${label}」数据全部无效，已中止导入以避免清空现有数据`)
  }
  return valid
}

function sanitizeImportedConversation(c: Conversation): Conversation {
  if (!('workDir' in c.settings) && !('autoApproveAgent' in c.settings)) return c
  const nextSettings = { ...c.settings }
  delete nextSettings.workDir
  delete nextSettings.autoApproveAgent
  return { ...c, settings: nextSettings }
}

function sanitizeImportedMCPServer(s: MCPServerConfig): MCPServerConfig {
  return s.transport === 'stdio' ? { ...s, enabled: false } : s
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
  const allEntries = Object.values(zip.files)
  if (allEntries.length > MAX_ZIP_ENTRIES) {
    throw new Error(`ZIP 备份条目数量过多（超过 ${MAX_ZIP_ENTRIES} 个限制）`)
  }

  const entry = zip.file(entryName)
  if (!entry) throw new Error(`无效的 ChatOne ZIP 备份：未找到 ${entryName}`)

  // Also guard against zip bombs across all entries
  const declaredTotal = allEntries.reduce((sum, f) => {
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
): Promise<StoredEnvelope<T>> {
  let idbError: unknown = null
  if (db) {
    try {
      const committed = await new Promise<StoredEnvelope<T>>((resolve, reject) => {
        const tx = db.transaction(STORE_NAME, 'readwrite')
        const store = tx.objectStore(STORE_NAME)
        const getReq = store.get(key)
        let finalEnv = envelope
        getReq.onsuccess = () => {
          const existing = getReq.result
          if (isEnvelope(existing) && existing._rev >= finalEnv._rev) {
            finalEnv = { ...finalEnv, _rev: existing._rev + 1 }
          }
          const putReq = store.put(finalEnv, key)
          putReq.onerror = () => reject(putReq.error || tx.error)
        }
        getReq.onerror = () => reject(getReq.error || tx.error)
        tx.oncomplete = () => resolve(finalEnv)
        tx.onerror = () => reject(tx.error || new Error('IndexedDB transaction failed'))
        tx.onabort = () => reject(tx.error || new Error('IndexedDB transaction aborted'))
      })
      // Clean up stale fallback copy so future reads never see outdated data
      try {
        localStorage.removeItem(`${LS_PREFIX}${key}`)
      } catch {
        // ignore cleanup error
      }
      return committed
    } catch (err) {
      idbError = err
      console.warn(`[MobileStore] IndexedDB write failed for "${key}", falling back to localStorage:`, err)
    }
  }

  let finalEnv = envelope
  try {
    const existingRaw = localStorage.getItem(`${LS_PREFIX}${key}`)
    if (existingRaw) {
      const parsed: unknown = JSON.parse(existingRaw)
      if (isEnvelope(parsed) && parsed._rev >= finalEnv._rev) {
        finalEnv = { ...finalEnv, _rev: parsed._rev + 1 }
      }
    }
  } catch {
    // ignore read/parse error when advancing rev
  }

  try {
    localStorage.setItem(`${LS_PREFIX}${key}`, JSON.stringify(finalEnv))
    return finalEnv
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

async function idbSetEnvelopesBatch(
  db: IDBDatabase | null,
  entries: Array<{ key: StoreKey; envelope: StoredEnvelope<unknown> }>
): Promise<Array<{ key: StoreKey; rev: number }>> {
  if (entries.length === 0) return []
  let idbError: unknown = null
  if (db) {
    try {
      const committed = await new Promise<Array<{ key: StoreKey; rev: number }>>((resolve, reject) => {
        const tx = db.transaction(STORE_NAME, 'readwrite')
        const store = tx.objectStore(STORE_NAME)
        const results: Array<{ key: StoreKey; rev: number }> = []
        for (const item of entries) {
          const getReq = store.get(item.key)
          getReq.onsuccess = () => {
            const existing = getReq.result
            const finalEnv =
              isEnvelope(existing) && existing._rev >= item.envelope._rev
                ? { ...item.envelope, _rev: existing._rev + 1 }
                : item.envelope
            results.push({ key: item.key, rev: finalEnv._rev })
            const putReq = store.put(finalEnv, item.key)
            putReq.onerror = () => reject(putReq.error || tx.error)
          }
          getReq.onerror = () => reject(getReq.error || tx.error)
        }
        tx.oncomplete = () => resolve(results)
        tx.onerror = () => reject(tx.error || new Error('IndexedDB batch transaction failed'))
        tx.onabort = () => reject(tx.error || new Error('IndexedDB batch transaction aborted'))
      })
      for (const item of entries) {
        try {
          localStorage.removeItem(`${LS_PREFIX}${item.key}`)
        } catch {
          // ignore cleanup error
        }
      }
      return committed
    } catch (err) {
      idbError = err
      console.warn('[MobileStore] IndexedDB batch write failed, falling back to localStorage:', err)
    }
  }

  // Fallback: snapshot previous localStorage values so we can roll back on partial failure
  const previous = new Map<StoreKey, string | null>()
  const committed: Array<{ key: StoreKey; rev: number }> = []
  for (const item of entries) {
    const lsKey = `${LS_PREFIX}${item.key}`
    try {
      previous.set(item.key, localStorage.getItem(lsKey))
    } catch {
      previous.set(item.key, null)
    }
  }
  try {
    for (const item of entries) {
      const prevRaw = previous.get(item.key)
      let finalEnv = item.envelope
      if (prevRaw) {
        try {
          const parsed: unknown = JSON.parse(prevRaw)
          if (isEnvelope(parsed) && parsed._rev >= finalEnv._rev) {
            finalEnv = { ...finalEnv, _rev: parsed._rev + 1 }
          }
        } catch {
          // ignore
        }
      }
      localStorage.setItem(`${LS_PREFIX}${item.key}`, JSON.stringify(finalEnv))
      committed.push({ key: item.key, rev: finalEnv._rev })
    }
    return committed
  } catch (lsErr) {
    for (const [key, prevRaw] of previous.entries()) {
      try {
        if (prevRaw === null) localStorage.removeItem(`${LS_PREFIX}${key}`)
        else localStorage.setItem(`${LS_PREFIX}${key}`, prevRaw)
      } catch {
        // ignore rollback error
      }
    }
    const msg =
      lsErr instanceof Error
        ? lsErr.message
        : idbError instanceof Error
          ? idbError.message
          : String(lsErr)
    throw new Error(`批量写入本地存储失败: ${msg}`)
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
  private writeErrorListeners = new Set<(error: Error) => void>()
  private broadcastChannel: BroadcastChannel | null = null
  private tabId =
    typeof crypto !== 'undefined' && crypto.randomUUID
      ? crypto.randomUUID()
      : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`

  constructor() {
    this.dbPromise = openDB()
    if (typeof BroadcastChannel !== 'undefined') {
      try {
        const ch = new BroadcastChannel(BROADCAST_CHANNEL_NAME)
        ch.addEventListener('message', (ev: MessageEvent) => {
          const msg = ev.data as { tabId?: string; keys?: StoreKey[]; revMap?: Record<string, number> } | undefined
          if (!msg || msg.tabId === this.tabId || !Array.isArray(msg.keys)) return
          void this.syncKeysFromStorage(msg.keys)
        })
        this.broadcastChannel = ch
      } catch {
        // ignore BroadcastChannel failures in restricted environments
      }
    }
  }

  onWriteError(listener: (error: Error) => void): () => void {
    this.writeErrorListeners.add(listener)
    return () => {
      this.writeErrorListeners.delete(listener)
    }
  }

  private notifyWriteError(error: Error): void {
    this.lastWriteError = error
    for (const fn of this.writeErrorListeners) {
      try {
        fn(error)
      } catch {
        // ignore listener error
      }
    }
  }

  private broadcastKeysUpdated(keys: StoreKey[]): void {
    if (!this.broadcastChannel || keys.length === 0) return
    try {
      this.broadcastChannel.postMessage({ tabId: this.tabId, keys })
    } catch {
      // ignore broadcast errors
    }
  }

  private async syncKeysFromStorage(keys: StoreKey[]): Promise<void> {
    if (!this.state) return
    const db = await this.dbPromise
    for (const key of keys) {
      if (this.debounceTimers.has(key) || this.writeQueues.has(key)) continue
      try {
        const meta = await idbGetWithMeta<unknown>(db, key)
        const currentRev = this.keyRevs.get(key) ?? 0
        if (meta.rev > currentRev && meta.value !== null) {
          this.keyRevs.set(key, meta.rev)
          if (key === 'settings') this.state.settings = mergeMobileSettings(meta.value as Partial<AppSettings>)
          else if (key === 'providers' && Array.isArray(meta.value)) this.state.providers = meta.value as ProviderConfig[]
          else if (key === 'presets' && Array.isArray(meta.value)) this.state.presets = meta.value as AssistantPreset[]
          else if (key === 'snippets' && Array.isArray(meta.value)) this.state.snippets = meta.value as SlashSnippet[]
          else if (key === 'conversations' && Array.isArray(meta.value)) this.state.conversations = meta.value as Conversation[]
          else if (key === 'memories' && Array.isArray(meta.value)) this.state.memories = meta.value as MemoryEntry[]
          else if (key === 'knowledgeBases' && Array.isArray(meta.value)) this.state.knowledgeBases = meta.value as KnowledgeBase[]
          else if (key === 'mcpServers' && Array.isArray(meta.value)) this.state.mcpServers = meta.value as MCPServerConfig[]
        }
      } catch {
        // ignore cross-tab sync failure
      }
    }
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

  private enqueueWrite<T>(key: StoreKey, value: T, cloneValue = true): Promise<void> {
    const existing = this.debounceTimers.get(key)
    if (existing) {
      clearTimeout(existing.timer)
      this.debounceTimers.delete(key)
    }
    const envelope = this.nextEnvelope(key, cloneValue ? structuredClone(value) : value)
    const prev = this.writeQueues.get(key) ?? Promise.resolve()
    const next = prev
      .catch(() => {})
      .then(async () => {
        const db = await this.dbPromise
        const committed = await idbSetEnvelope(db, key, envelope)
        if (committed._rev > (this.keyRevs.get(key) ?? 0)) {
          this.keyRevs.set(key, committed._rev)
        }
        this.lastWriteError = null
        this.broadcastKeysUpdated([key])
      })
      .catch((err) => {
        const error = err instanceof Error ? err : new Error(String(err))
        this.notifyWriteError(error)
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
    delayMs = DEBOUNCE_WRITE_MS,
    cloneValue = true
  ): void {
    const existing = this.debounceTimers.get(key)
    if (existing) {
      clearTimeout(existing.timer)
    }
    const flushFn = () => {
      this.debounceTimers.delete(key)
      return this.enqueueWrite(key, getData(), cloneValue)
    }
    const timer = setTimeout(() => {
      void flushFn().catch(() => {
        // Error is logged and dispatched to onWriteError listeners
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
        baseUrl: stripUrlCredentials(p.baseUrl),
        apiKey: '',
        customHeaders: undefined
      }))
      snap.settings = {
        ...snap.settings,
        proxyUrl: sanitizeOptionalUrl(snap.settings.proxyUrl),
        webSearch: {
          ...snap.settings.webSearch,
          tavilyApiKey: '',
          searxngUrl: sanitizeOptionalUrl(snap.settings.webSearch.searxngUrl)
        },
        ...(snap.settings.webdav
          ? {
              webdav: {
                ...snap.settings.webdav,
                url: stripUrlCredentials(snap.settings.webdav.url),
                username: '',
                password: ''
              }
            }
          : {})
      }
      snap.mcpServers = snap.mcpServers.map((s) => ({
        ...s,
        url: sanitizeOptionalUrl(s.url),
        env: undefined,
        headers: undefined
      }))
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
    // Store the cloned snapshot directly and return it without extra redundant deep clones
    const stored = structuredClone(conversations)
    state.conversations = stored
    this.scheduleDebouncedWrite('conversations', () => state.conversations, DEBOUNCE_WRITE_MS, false)
    return stored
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
    const nextProviders = validateImportedCollection(snap.providers, isValidProvider, '服务商')
    const nextPresets = validateImportedCollection(snap.presets, isValidPreset, '预设')
    const nextSnippets = validateImportedCollection(snap.snippets, isValidSnippet, '快捷指令')
    const rawConvs = validateImportedCollection(snap.conversations, isValidConversation, '对话')
    const nextConvs = rawConvs ? rawConvs.map(sanitizeImportedConversation) : null
    const nextMemories = validateImportedCollection(snap.memories, isValidMemory, '记忆')
    const nextKBs = validateImportedCollection(snap.knowledgeBases, isValidKnowledgeBase, '知识库')
    const rawMCPs = validateImportedCollection(snap.mcpServers, isValidMCPServer, 'MCP 服务')
    const nextMCPs = rawMCPs ? rawMCPs.map(sanitizeImportedMCPServer) : null

    const state = await this.ensureLoaded()
    const batch: Array<{ key: StoreKey; envelope: StoredEnvelope<unknown> }> = []
    const staged: Partial<Record<StoreKey, unknown>> = {}

    const stage = (key: StoreKey, val: unknown) => {
      staged[key] = structuredClone(val)
      batch.push({ key, envelope: this.nextEnvelope(key, staged[key]) })
    }

    if (nextSettings) stage('settings', nextSettings)
    if (nextProviders) stage('providers', nextProviders)
    if (nextPresets) stage('presets', nextPresets)
    if (nextSnippets) stage('snippets', nextSnippets)
    if (nextConvs) stage('conversations', nextConvs)
    if (nextMemories) stage('memories', nextMemories)
    if (nextKBs) stage('knowledgeBases', nextKBs)
    if (nextMCPs) stage('mcpServers', nextMCPs)

    if (batch.length > 0) {
      const db = await this.dbPromise
      // Wait for any in-flight single-key queues touching the staged keys
      const pending = batch
        .map((b) => this.writeQueues.get(b.key))
        .filter((p): p is Promise<void> => Boolean(p))
      if (pending.length > 0) {
        await Promise.allSettled(pending)
      }
      try {
        const committed = await idbSetEnvelopesBatch(db, batch)
        for (const c of committed) {
          if (c.rev > (this.keyRevs.get(c.key) ?? 0)) {
            this.keyRevs.set(c.key, c.rev)
          }
        }
        this.lastWriteError = null
      } catch (err) {
        const error = err instanceof Error ? err : new Error(String(err))
        this.notifyWriteError(error)
        throw error
      }

      if (nextSettings) state.settings = staged.settings as AppSettings
      if (nextProviders) state.providers = staged.providers as ProviderConfig[]
      if (nextPresets) state.presets = staged.presets as AssistantPreset[]
      if (nextSnippets) state.snippets = staged.snippets as SlashSnippet[]
      if (nextConvs) state.conversations = staged.conversations as Conversation[]
      if (nextMemories) state.memories = staged.memories as MemoryEntry[]
      if (nextKBs) state.knowledgeBases = staged.knowledgeBases as KnowledgeBase[]
      if (nextMCPs) state.mcpServers = staged.mcpServers as MCPServerConfig[]
      this.broadcastKeysUpdated(batch.map((b) => b.key))
    }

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
