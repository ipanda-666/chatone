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

interface EncryptedProviderRecord extends Omit<ProviderConfig, 'apiKey'> {
  apiKey?: string
  apiKeyEncrypted?: string
}

interface EncryptedProviderFile {
  providers: EncryptedProviderRecord[]
}

const MAX_IMPORT_BYTES = 100 * 1024 * 1024 // 100 MB safety cap

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}

function mergeSettings(partial?: Partial<AppSettings> | null): AppSettings {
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

export class LocalStore {
  private baseDir: string
  private state!: AppStateSnapshot
  // Preserves encrypted blobs if safeStorage decryption temporarily fails (e.g., locked keyring)
  private unreadableEncryptedKeys = new Map<string, string>()
  private writeQueues = new Map<string, Promise<void>>()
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

  private enqueueWrite(name: string, data: unknown): void {
    const existing = this.debounceTimers.get(name)
    if (existing) {
      clearTimeout(existing.timer)
      this.debounceTimers.delete(name)
    }
    const json = JSON.stringify(data, null, 2)
    const prev = this.writeQueues.get(name) ?? Promise.resolve()
    const next = prev
      .catch(() => {})
      .then(() => this.writeAtomicAsync(name, json))
      .catch((err) => {
        console.error(`[LocalStore] Failed writing ${name}.json:`, err)
      })
    this.writeQueues.set(name, next)
    void next.finally(() => {
      if (this.writeQueues.get(name) === next) {
        this.writeQueues.delete(name)
      }
    })
  }

  private scheduleDebouncedWrite(name: string, getData: () => unknown, delayMs = 200): void {
    const existing = this.debounceTimers.get(name)
    if (existing) {
      clearTimeout(existing.timer)
    }
    const flushFn = () => {
      this.debounceTimers.delete(name)
      this.enqueueWrite(name, getData())
    }
    const timer = setTimeout(flushFn, delayMs)
    this.debounceTimers.set(name, { timer, flushFn })
  }

  async flushPendingWrites(): Promise<void> {
    for (const [name, entry] of Array.from(this.debounceTimers.entries())) {
      clearTimeout(entry.timer)
      this.debounceTimers.delete(name)
      entry.flushFn()
      void name
    }
    if (this.writeQueues.size > 0) {
      await Promise.allSettled(Array.from(this.writeQueues.values()))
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

  private loadAll(): void {
    const rawSettings = this.readJson<Partial<AppSettings>>(
      'settings',
      {},
      (v): v is Partial<AppSettings> => isPlainObject(v)
    )
    const settings = mergeSettings(rawSettings)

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
    const mcpServers = this.readJson<MCPServerConfig[]>(
      'mcp-servers',
      [],
      (v): v is MCPServerConfig[] => Array.isArray(v)
    )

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
        apiKey: ''
      }))
      snap.settings = {
        ...snap.settings,
        webSearch: {
          ...snap.settings.webSearch,
          tavilyApiKey: ''
        },
        ...(snap.settings.webdav
          ? {
              webdav: {
                ...snap.settings.webdav,
                password: ''
              }
            }
          : {})
      }
      snap.mcpServers = snap.mcpServers.map((s) => ({
        ...s,
        env: undefined,
        headers: undefined
      }))
    }
    return snap
  }

  getSettings(): AppSettings {
    return structuredClone(this.state.settings)
  }

  saveSettings(settings: AppSettings): AppSettings {
    const normalized = mergeSettings(settings)
    this.state.settings = normalized
    this.scheduleDebouncedWrite('settings', () => this.state.settings, 180)
    return structuredClone(normalized)
  }

  getProviders(): ProviderConfig[] {
    return structuredClone(this.state.providers)
  }

  saveProviders(providers: ProviderConfig[]): ProviderConfig[] {
    const clean = providers.map((p) => {
      const copy = { ...p } as ProviderConfig & { apiKeyEncrypted?: string }
      delete copy.apiKeyEncrypted
      return copy
    })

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
        const preservedEncrypted = this.unreadableEncryptedKeys.get(p.id)
        if (preservedEncrypted) {
          return { ...rest, apiKeyEncrypted: preservedEncrypted }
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

  saveConversations(conversations: Conversation[]): Conversation[] {
    this.state.conversations = structuredClone(conversations)
    this.scheduleDebouncedWrite('conversations', () => this.state.conversations, 250)
    return structuredClone(conversations)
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

  saveMCPServers(servers: MCPServerConfig[]): MCPServerConfig[] {
    this.state.mcpServers = structuredClone(servers)
    this.enqueueWrite('mcp-servers', servers)
    return structuredClone(servers)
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
      const entry = zip.file('chatone-backup.json')
      if (!entry) {
        throw new Error('无效的 ChatOne ZIP 备份：未找到 chatone-backup.json')
      }
      const rawBytes = await entry.async('nodebuffer')
      if (rawBytes.byteLength > MAX_IMPORT_BYTES) {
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
        ? mergeSettings({
            ...this.state.settings,
            ...(snap.settings as Partial<AppSettings>),
            webSearch: {
              ...this.state.settings.webSearch,
              ...(isPlainObject((snap.settings as Partial<AppSettings>).webSearch)
                ? (snap.settings as Partial<AppSettings>).webSearch
                : {})
            },
            webdav: this.state.settings.webdav
          })
        : mergeSettings(snap.settings)
      : null
    const nextProviders = Array.isArray(snap.providers)
      ? snap.providers.filter((p): p is ProviderConfig => isPlainObject(p) && typeof p.id === 'string')
      : null
    const nextPresets = Array.isArray(snap.presets)
      ? snap.presets.filter((p): p is AssistantPreset => isPlainObject(p) && typeof p.id === 'string')
      : null
    const nextSnippets = Array.isArray(snap.snippets)
      ? snap.snippets.filter((s): s is SlashSnippet => isPlainObject(s) && typeof s.id === 'string')
      : null
    const nextConvs = Array.isArray(snap.conversations)
      ? snap.conversations.filter((c): c is Conversation => isPlainObject(c) && typeof c.id === 'string')
      : null
    const nextMemories = Array.isArray(snap.memories)
      ? snap.memories.filter((m): m is MemoryEntry => isPlainObject(m) && typeof m.id === 'string')
      : null
    const nextKBs = Array.isArray(snap.knowledgeBases)
      ? snap.knowledgeBases.filter((k): k is KnowledgeBase => isPlainObject(k) && typeof k.id === 'string')
      : null
    const nextMCPs = Array.isArray(snap.mcpServers)
      ? snap.mcpServers.filter((m): m is MCPServerConfig => isPlainObject(m) && typeof m.id === 'string')
      : null

    if (nextSettings) this.saveSettings(nextSettings)
    if (nextProviders) this.saveProviders(nextProviders)
    if (nextPresets) this.savePresets(nextPresets)
    if (nextSnippets) this.saveSnippets(nextSnippets)
    if (nextConvs) this.saveConversations(nextConvs)
    if (nextMemories) this.saveMemories(nextMemories)
    if (nextKBs) this.saveKnowledgeBases(nextKBs)
    if (nextMCPs) this.saveMCPServers(nextMCPs)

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
    if (!rawPath || rawPath === '/' || rawPath.endsWith('/')) {
      throw new Error('WebDAV 远程文件路径无效，请指定具体文件名（如 /chatone-backup.zip）')
    }
    const remotePath = rawPath.startsWith('/') ? rawPath : `/${rawPath}`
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
        dirExists = await client.exists(dir)
      } catch (err) {
        const status = (err as { status?: number })?.status
        if (status !== 404) throw err
      }
      if (!dirExists) {
        await client.createDirectory(dir, { recursive: true })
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
    const content = await client.getFileContents(remotePath, {
      format: 'binary',
      signal: AbortSignal.timeout(30000)
    })
    const buf =
      content instanceof ArrayBuffer
        ? Buffer.from(content)
        : typeof content === 'string'
          ? Buffer.from(content, 'utf8')
          : Buffer.from(content as Uint8Array)
    return this.importFromBuffer(buf)
  }
}
