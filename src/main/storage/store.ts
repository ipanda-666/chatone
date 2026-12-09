import { app, safeStorage } from 'electron'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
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
  ProviderConfig,
  SlashSnippet,
  WebDAVConfig
} from '@shared/types'

interface EncryptedProviderFile {
  providers: Array<
    Omit<ProviderConfig, 'apiKey'> & {
      apiKey?: string
      apiKeyEncrypted?: string
    }
  >
}

export class LocalStore {
  private baseDir: string
  private state!: AppStateSnapshot

  constructor(customBaseDir?: string) {
    this.baseDir = customBaseDir ?? join(app.getPath('userData'), 'chatpp-data')
    if (!existsSync(this.baseDir)) {
      mkdirSync(this.baseDir, { recursive: true })
    }
    this.loadAll()
  }

  private filePath(name: string): string {
    return join(this.baseDir, `${name}.json`)
  }

  private writeAtomic(name: string, data: unknown): void {
    const target = this.filePath(name)
    const tmp = `${target}.tmp`
    writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8')
    renameSync(tmp, target)
  }

  private readJson<T>(name: string, fallback: T): T {
    const target = this.filePath(name)
    if (!existsSync(target)) return fallback
    try {
      return JSON.parse(readFileSync(target, 'utf8')) as T
    } catch {
      return fallback
    }
  }

  private encryptSecret(secret: string): { plain?: string; encrypted?: string } {
    if (!secret) return { plain: '' }
    try {
      if (safeStorage.isEncryptionAvailable()) {
        const buf = safeStorage.encryptString(secret)
        return { encrypted: buf.toString('base64') }
      }
    } catch {
      // fallback to plain
    }
    return { plain: secret }
  }

  private decryptSecret(plain?: string, encrypted?: string): string {
    if (encrypted) {
      try {
        if (safeStorage.isEncryptionAvailable()) {
          return safeStorage.decryptString(Buffer.from(encrypted, 'base64'))
        }
      } catch {
        // ignore decryption failure
      }
    }
    return plain ?? ''
  }

  private loadAll(): void {
    const settings = {
      ...DEFAULT_APP_SETTINGS,
      ...this.readJson<Partial<AppSettings>>('settings', {})
    }

    const rawProviders = this.readJson<EncryptedProviderFile | null>('providers', null)
    let providers: ProviderConfig[]
    if (!rawProviders?.providers?.length) {
      providers = structuredClone(BUILTIN_PROVIDERS)
    } else {
      providers = rawProviders.providers.map((p) => ({
        ...p,
        apiKey: this.decryptSecret(p.apiKey, p.apiKeyEncrypted)
      }))
    }

    const presets = this.readJson<AssistantPreset[]>('presets', structuredClone(BUILTIN_PRESETS))
    const snippets = this.readJson<SlashSnippet[]>('snippets', structuredClone(BUILTIN_SNIPPETS))
    const conversations = this.readJson<Conversation[]>('conversations', [])
    const knowledgeBases = this.readJson<KnowledgeBase[]>('knowledge-bases', [])
    const mcpServers = this.readJson<MCPServerConfig[]>('mcp-servers', [])

    this.state = {
      schemaVersion: 1,
      exportedAt: Date.now(),
      settings,
      providers,
      presets,
      snippets,
      conversations,
      knowledgeBases,
      mcpServers
    }
  }

  getSnapshot(includeSecrets = true): AppStateSnapshot {
    return {
      ...this.state,
      exportedAt: Date.now(),
      providers: this.state.providers.map((p) => ({
        ...p,
        apiKey: includeSecrets ? p.apiKey : ''
      }))
    }
  }

  getSettings(): AppSettings {
    return this.state.settings
  }

  saveSettings(settings: AppSettings): AppSettings {
    this.state.settings = settings
    this.writeAtomic('settings', settings)
    return settings
  }

  getProviders(): ProviderConfig[] {
    return this.state.providers
  }

  saveProviders(providers: ProviderConfig[]): ProviderConfig[] {
    this.state.providers = providers
    const serialized: EncryptedProviderFile = {
      providers: providers.map((p) => {
        const { apiKey, ...rest } = p
        const sec = this.encryptSecret(apiKey)
        return {
          ...rest,
          ...(sec.encrypted ? { apiKeyEncrypted: sec.encrypted } : { apiKey: sec.plain ?? '' })
        }
      })
    }
    this.writeAtomic('providers', serialized)
    return providers
  }

  getPresets(): AssistantPreset[] {
    return this.state.presets
  }

  savePresets(presets: AssistantPreset[]): AssistantPreset[] {
    this.state.presets = presets
    this.writeAtomic('presets', presets)
    return presets
  }

  getSnippets(): SlashSnippet[] {
    return this.state.snippets
  }

  saveSnippets(snippets: SlashSnippet[]): SlashSnippet[] {
    this.state.snippets = snippets
    this.writeAtomic('snippets', snippets)
    return snippets
  }

  getConversations(): Conversation[] {
    return this.state.conversations
  }

  saveConversations(conversations: Conversation[]): Conversation[] {
    this.state.conversations = conversations
    this.writeAtomic('conversations', conversations)
    return conversations
  }

  getKnowledgeBases(): KnowledgeBase[] {
    return this.state.knowledgeBases
  }

  saveKnowledgeBases(kbs: KnowledgeBase[]): KnowledgeBase[] {
    this.state.knowledgeBases = kbs
    this.writeAtomic('knowledge-bases', kbs)
    return kbs
  }

  getMCPServers(): MCPServerConfig[] {
    return this.state.mcpServers
  }

  saveMCPServers(servers: MCPServerConfig[]): MCPServerConfig[] {
    this.state.mcpServers = servers
    this.writeAtomic('mcp-servers', servers)
    return servers
  }

  async exportZipBuffer(includeSecrets = false): Promise<Buffer> {
    const zip = new JSZip()
    const snapshot = this.getSnapshot(includeSecrets)
    zip.file('chatpp-backup.json', JSON.stringify(snapshot, null, 2))
    return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' })
  }

  async importFromBuffer(buf: Buffer): Promise<AppStateSnapshot> {
    let jsonText = ''
    try {
      const zip = await JSZip.loadAsync(buf)
      const entry = zip.file('chatpp-backup.json')
      if (entry) {
        jsonText = await entry.async('string')
      }
    } catch {
      jsonText = buf.toString('utf8')
    }

    const parsed = JSON.parse(jsonText) as Partial<AppStateSnapshot>
    if (parsed.settings) this.saveSettings({ ...DEFAULT_APP_SETTINGS, ...parsed.settings })
    if (Array.isArray(parsed.providers)) this.saveProviders(parsed.providers)
    if (Array.isArray(parsed.presets)) this.savePresets(parsed.presets)
    if (Array.isArray(parsed.snippets)) this.saveSnippets(parsed.snippets)
    if (Array.isArray(parsed.conversations)) this.saveConversations(parsed.conversations)
    if (Array.isArray(parsed.knowledgeBases)) this.saveKnowledgeBases(parsed.knowledgeBases)
    if (Array.isArray(parsed.mcpServers)) this.saveMCPServers(parsed.mcpServers)

    return this.getSnapshot(true)
  }

  async backupToWebDAV(config: WebDAVConfig): Promise<{ ok: boolean; path: string }> {
    const client = createClient(config.url, {
      username: config.username,
      password: config.password
    })
    const remotePath = config.remotePath.startsWith('/') ? config.remotePath : `/${config.remotePath}`
    const dir = remotePath.slice(0, remotePath.lastIndexOf('/')) || '/'
    if (dir !== '/') {
      const exists = await client.exists(dir).catch(() => false)
      if (!exists) {
        await client.createDirectory(dir, { recursive: true })
      }
    }
    const zipBuf = await this.exportZipBuffer(true)
    await client.putFileContents(remotePath, zipBuf, { overwrite: true })
    const updatedSettings: AppSettings = {
      ...this.state.settings,
      webdav: { ...config, lastBackupAt: Date.now() }
    }
    this.saveSettings(updatedSettings)
    return { ok: true, path: remotePath }
  }

  async restoreFromWebDAV(config: WebDAVConfig): Promise<AppStateSnapshot> {
    const client = createClient(config.url, {
      username: config.username,
      password: config.password
    })
    const remotePath = config.remotePath.startsWith('/') ? config.remotePath : `/${config.remotePath}`
    const content = await client.getFileContents(remotePath)
    const buf =
      content instanceof ArrayBuffer
        ? Buffer.from(content)
        : typeof content === 'string'
          ? Buffer.from(content, 'utf8')
          : Buffer.from(content as Uint8Array)
    return this.importFromBuffer(buf)
  }
}
