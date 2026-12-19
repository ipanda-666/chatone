import JSZip from 'jszip'
import {
  BUILTIN_PRESETS,
  BUILTIN_PROVIDERS,
  BUILTIN_SNIPPETS,
  DEFAULT_APP_SETTINGS
} from '@shared/presets'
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

type StoreKey =
  | 'settings'
  | 'providers'
  | 'presets'
  | 'snippets'
  | 'conversations'
  | 'memories'
  | 'knowledgeBases'
  | 'mcpServers'

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}

export function mergeMobileSettings(partial?: Partial<AppSettings> | null): AppSettings {
  const src = isPlainObject(partial) ? (partial as Partial<AppSettings>) : {}
  return {
    ...DEFAULT_APP_SETTINGS,
    ...src,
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
      req.onerror = () => resolve(null)
    } catch {
      resolve(null)
    }
  })
}

async function idbGet<T>(db: IDBDatabase | null, key: StoreKey): Promise<T | null> {
  if (db) {
    try {
      const val = await new Promise<T | null>((resolve) => {
        const tx = db.transaction(STORE_NAME, 'readonly')
        const req = tx.objectStore(STORE_NAME).get(key)
        req.onsuccess = () => resolve((req.result as T | undefined) ?? null)
        req.onerror = () => resolve(null)
      })
      if (val !== null) return val
    } catch {
      // fall back to localStorage
    }
  }
  try {
    const raw = localStorage.getItem(`${LS_PREFIX}${key}`)
    if (raw) return JSON.parse(raw) as T
  } catch {
    // ignore
  }
  return null
}

async function idbSet<T>(db: IDBDatabase | null, key: StoreKey, value: T): Promise<void> {
  if (db) {
    try {
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(STORE_NAME, 'readwrite')
        const req = tx.objectStore(STORE_NAME).put(value, key)
        tx.oncomplete = () => resolve()
        tx.onerror = () => reject(tx.error || req.error)
        tx.onabort = () => reject(tx.error || new Error('IndexedDB transaction aborted'))
      })
      return
    } catch {
      // fall back to localStorage
    }
  }
  try {
    localStorage.setItem(`${LS_PREFIX}${key}`, JSON.stringify(value))
  } catch {
    // ignore quota errors
  }
}

export class MobileStore {
  private dbPromise: Promise<IDBDatabase | null>
  private state: AppStateSnapshot | null = null
  private loadPromise: Promise<AppStateSnapshot> | null = null
  private writeQueues = new Map<StoreKey, Promise<void>>()

  constructor() {
    this.dbPromise = openDB()
  }

  private enqueueWrite<T>(key: StoreKey, value: T): Promise<void> {
    const prev = this.writeQueues.get(key) ?? Promise.resolve()
    const next = prev
      .catch(() => {})
      .then(async () => {
        const db = await this.dbPromise
        await idbSet(db, key, value)
      })
    this.writeQueues.set(key, next)
    return next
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
        idbGet<Partial<AppSettings>>(db, 'settings'),
        idbGet<ProviderConfig[]>(db, 'providers'),
        idbGet<AssistantPreset[]>(db, 'presets'),
        idbGet<SlashSnippet[]>(db, 'snippets'),
        idbGet<Conversation[]>(db, 'conversations'),
        idbGet<MemoryEntry[]>(db, 'memories'),
        idbGet<KnowledgeBase[]>(db, 'knowledgeBases'),
        idbGet<MCPServerConfig[]>(db, 'mcpServers')
      ])

      this.state = {
        schemaVersion: 1,
        exportedAt: Date.now(),
        settings: mergeMobileSettings(rawSettings),
        providers: Array.isArray(rawProviders) ? rawProviders : structuredClone(BUILTIN_PROVIDERS),
        presets: Array.isArray(rawPresets) ? rawPresets : structuredClone(BUILTIN_PRESETS),
        snippets: Array.isArray(rawSnippets) ? rawSnippets : structuredClone(BUILTIN_SNIPPETS),
        conversations: Array.isArray(rawConvs) ? rawConvs : [],
        memories: Array.isArray(rawMemories) ? rawMemories : [],
        knowledgeBases: Array.isArray(rawKbs) ? rawKbs : [],
        mcpServers: Array.isArray(rawMcps) ? rawMcps : []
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
      snap.providers = snap.providers.map((p) => ({ ...p, apiKey: '' }))
      snap.settings = {
        ...snap.settings,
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
    await this.enqueueWrite('settings', normalized)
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
    await this.enqueueWrite('conversations', state.conversations)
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
    const zip = new JSZip()
    const snap = this.getSnapshotSync(includeSecrets)
    zip.file('chatone-backup.json', JSON.stringify(snap, null, 2))
    return zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' })
  }

  async importFromBytes(bytes: Uint8Array): Promise<AppStateSnapshot> {
    await this.ensureLoaded()
    const looksLikeZip =
      bytes.byteLength >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b && (bytes[2] === 0x03 || bytes[2] === 0x05)

    let jsonText = ''
    if (looksLikeZip) {
      const zip = await JSZip.loadAsync(bytes)
      const entry = zip.file('chatone-backup.json')
      if (!entry) throw new Error('无效的 ChatOne ZIP 备份：未找到 chatone-backup.json')
      jsonText = await entry.async('string')
    } else {
      jsonText = new TextDecoder('utf-8').decode(bytes)
    }

    const parsed: unknown = JSON.parse(jsonText)
    if (!isPlainObject(parsed)) throw new Error('备份文件格式无效：根节点必须是 JSON 对象')

    const snap = parsed as Partial<AppStateSnapshot> & { type?: string }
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

    if (isPlainObject(snap.settings)) {
      const current = this.getSnapshotSync(true).settings
      const isPairing = snap.type === 'chatone-mobile-pairing'
      const incomingSettings = snap.settings as Partial<AppSettings>
      await this.saveSettings(
        isPairing
          ? mergeMobileSettings({
              ...current,
              ...incomingSettings,
              webSearch: {
                ...current.webSearch,
                ...(isPlainObject(incomingSettings.webSearch) ? incomingSettings.webSearch : {})
              },
              webdav: current.webdav
            })
          : mergeMobileSettings(incomingSettings)
      )
    }
    if (Array.isArray(snap.providers)) {
      await this.saveProviders(
        snap.providers.filter((p): p is ProviderConfig => isPlainObject(p) && typeof p.id === 'string')
      )
    }
    if (Array.isArray(snap.presets)) {
      await this.savePresets(
        snap.presets.filter((p): p is AssistantPreset => isPlainObject(p) && typeof p.id === 'string')
      )
    }
    if (Array.isArray(snap.snippets)) {
      await this.saveSnippets(
        snap.snippets.filter((s): s is SlashSnippet => isPlainObject(s) && typeof s.id === 'string')
      )
    }
    if (Array.isArray(snap.conversations)) {
      await this.saveConversations(
        snap.conversations.filter((c): c is Conversation => isPlainObject(c) && typeof c.id === 'string')
      )
    }
    if (Array.isArray(snap.memories)) {
      await this.saveMemories(
        snap.memories.filter((m): m is MemoryEntry => isPlainObject(m) && typeof m.id === 'string')
      )
    }
    if (Array.isArray(snap.knowledgeBases)) {
      await this.saveKnowledgeBases(
        snap.knowledgeBases.filter((k): k is KnowledgeBase => isPlainObject(k) && typeof k.id === 'string')
      )
    }
    if (Array.isArray(snap.mcpServers)) {
      await this.saveMCPServers(
        snap.mcpServers.filter((m): m is MCPServerConfig => isPlainObject(m) && typeof m.id === 'string')
      )
    }
    return this.getSnapshotSync(true)
  }

  async exportPairingJson(includeSecrets: boolean): Promise<string> {
    await this.ensureLoaded()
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
