import { Capacitor, type PluginListenerHandle } from '@capacitor/core'
import type { ChatOneBridge } from '@shared/ipc-contract'
import type { AppUpdateState, ChatStreamEvent, Conversation } from '@shared/types'
import {
  buildAssetDownloadCandidates,
  buildLatestApiCandidates,
  compareSemver,
  getMirrorHostnames,
  GITHUB_RELEASES_PAGE,
  isDebugApkAsset,
  isTrustedReleaseDownloadUrl,
  normalizeMirrorList,
  parseSha256Sums,
  pickMatchingAssetHash,
  stripReleaseNotes,
  type GitHubAsset,
  type GitHubReleaseResponse
} from '@shared/updater'
import { ChatOneNative, hasChatOneNative } from './chatoneNative'
import {
  backupWebDAVMobile,
  executeWebSearchMobile,
  fetchReadablePageMobile,
  ingestTextIntoKBMobile,
  MobileMCPManager,
  parseBrowserFile,
  parsePastedBytes,
  pickBrowserFiles,
  restoreWebDAVMobile,
  saveOrShareFileMobile,
  searchKBMobile
} from './mobileExtras'
import { corsSafeHttp } from './mobileHttp'
import { MobileStore } from './mobileStore'
import { fetchProviderModelsMobile, MobileStreamEngine, testProviderConnectionMobile } from './mobileStream'
import { isMobileUserAgent } from './runtime'

function escapeHtml(str: string): string {
  return str.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;')
}

function conversationToMarkdown(conv: Conversation): string {
  const lines: string[] = [`# ${conv.title}`, '']
  if (conv.settings.systemPrompt?.trim()) lines.push(`> **System Prompt:** ${conv.settings.systemPrompt.trim()}`, '')
  for (const m of conv.messages) {
    lines.push(`## ${m.role === 'user' ? 'User' : m.role === 'assistant' ? `Assistant (${m.modelId ?? 'AI'})` : 'System'}`, '')
    if (m.reasoning?.trim()) lines.push(`<details><summary>Thinking</summary>\n\n${m.reasoning.trim()}\n\n</details>`, '')
    lines.push(m.content || '', '')
  }
  return lines.join('\n')
}

function conversationToHtml(conv: Conversation): string {
  const body = conv.messages
    .map((m) => `<section style="margin-bottom:18px;padding:14px;border:1px solid #e5e7eb;border-radius:10px;"><h3 style="margin:0 0 8px 0;font-size:14px;">${escapeHtml(m.role)}</h3><pre style="white-space:pre-wrap;font-family:system-ui,sans-serif;margin:0;line-height:1.6;">${escapeHtml(m.content || '')}</pre></section>`)
    .join('\n')
  return `<!doctype html><html><head><meta charset="utf-8"><title>${escapeHtml(conv.title)}</title></head><body style="max-width:860px;margin:24px auto;padding:0 16px;font-family:system-ui,sans-serif;"><h1>${escapeHtml(conv.title)}</h1>${body}</body></html>`
}

const UPDATE_META_STORAGE_KEY = 'chatone_mobile_update_meta_v1'
const UPDATE_FAILURE_BACKOFF_MS = [15 * 60 * 1000, 60 * 60 * 1000, 6 * 60 * 60 * 1000]
const FALLBACK_APP_VERSION =
  typeof __CHATONE_APP_VERSION__ === 'string' && __CHATONE_APP_VERSION__.trim()
    ? __CHATONE_APP_VERSION__.trim()
    : '1.0.0'

interface PersistedDownloadedApkInfo {
  version: string
  filePath: string
  sha256: string
  releaseUrl?: string
  releaseNotes?: string
  downloadUrl?: string
}

export interface PersistedMobileUpdateMeta {
  lastSuccessfulCheckAt?: number
  consecutiveFailures?: number
  nextAllowedAutoCheckAt?: number
  downloadedApkInfo?: PersistedDownloadedApkInfo
}

function pickApkAsset(assets: GitHubAsset[], abi: string): GitHubAsset | undefined {
  const apks = assets.filter((a) => {
    const lower = a.name.toLowerCase()
    return (
      lower.endsWith('.apk') &&
      !isDebugApkAsset(a.name) &&
      isTrustedReleaseDownloadUrl(a.browser_download_url)
    )
  })
  if (apks.length === 0) return undefined
  const lowerAbi = abi.toLowerCase()
  if (lowerAbi.includes('arm64')) {
    return (
      apks.find((a) => a.name.toLowerCase().includes('arm64')) ??
      apks.find((a) => !/armeabi|x86/i.test(a.name)) ??
      apks[0]
    )
  }
  return (
    apks.find((a) => lowerAbi && a.name.toLowerCase().includes(lowerAbi)) ??
    apks.find((a) => !/arm64|armeabi|x86/i.test(a.name)) ??
    apks[0]
  )
}

function pickSha256SumsAsset(assets: GitHubAsset[]): GitHubAsset | undefined {
  return assets.find(
    (a) =>
      a.name.trim().toLowerCase() === 'sha256sums.txt' &&
      isTrustedReleaseDownloadUrl(a.browser_download_url)
  )
}

function createDownloadId(): string {
  return typeof crypto !== 'undefined' && crypto.randomUUID
    ? crypto.randomUUID()
    : `dl-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
}

class MobileBridge implements ChatOneBridge {
  private store = new MobileStore()
  private mcpManager = new MobileMCPManager()
  private streamEngine = new MobileStreamEngine()
  private streamListeners = new Set<(ev: ChatStreamEvent) => void>()

  constructor() {
    if (typeof window !== 'undefined') {
      const flush = () => {
        void this.store.flushPendingWrites().catch(() => {})
      }
      window.addEventListener('pagehide', flush)
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'hidden') flush()
      })
    }
  }

  private updateListeners = new Set<(state: AppUpdateState) => void>()
  private updateState: AppUpdateState = {
    stage: 'idle',
    currentVersion: FALLBACK_APP_VERSION,
    mode: hasChatOneNative() ? 'android-apk' : 'github-release',
    canInstallInApp: hasChatOneNative()
  }
  private deviceAbi = 'arm64-v8a'
  private downloadedApkPath: string | undefined
  private expectedApkSha256: string | undefined
  private apkListenerPromise: Promise<PluginListenerHandle> | null = null
  private checkingPromise: Promise<AppUpdateState> | null = null
  private downloadingPromise: Promise<AppUpdateState> | null = null
  private downloadGeneration = 0
  private activeDownloadId: string | null = null
  private pendingDownload: {
    downloadId: string
    resolve: (res: { stage: 'downloaded' | 'cancelled' | 'error'; state: AppUpdateState; error?: string }) => void
  } | null = null
  private updateMetaLoaded = false
  private updateMeta: PersistedMobileUpdateMeta = {}

  private loadUpdateMeta(): PersistedMobileUpdateMeta {
    if (this.updateMetaLoaded) return this.updateMeta
    this.updateMetaLoaded = true
    try {
      const raw = localStorage.getItem(UPDATE_META_STORAGE_KEY)
      if (raw) {
        const parsed: unknown = JSON.parse(raw)
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          this.updateMeta = parsed as PersistedMobileUpdateMeta
        }
      }
    } catch {
      this.updateMeta = {}
    }
    return this.updateMeta
  }

  private saveUpdateMeta(patch: Partial<PersistedMobileUpdateMeta>): void {
    const current = this.loadUpdateMeta()
    const next: PersistedMobileUpdateMeta = { ...current, ...patch }
    if ('downloadedApkInfo' in patch && patch.downloadedApkInfo === undefined) {
      delete next.downloadedApkInfo
    }
    if ('nextAllowedAutoCheckAt' in patch && patch.nextAllowedAutoCheckAt === undefined) {
      delete next.nextAllowedAutoCheckAt
    }
    this.updateMeta = next
    try {
      localStorage.setItem(UPDATE_META_STORAGE_KEY, JSON.stringify(next))
    } catch {
      // ignore storage quota errors for update metadata
    }
  }

  getPersistedUpdateMeta(): PersistedMobileUpdateMeta {
    return { ...this.loadUpdateMeta() }
  }

  private setUpdateState(patch: Partial<AppUpdateState>): AppUpdateState {
    this.updateState = { ...this.updateState, ...patch }
    const snapshot = { ...this.updateState }
    for (const fn of this.updateListeners) fn(snapshot)
    return snapshot
  }

  private async syncNativeAppInfo(): Promise<void> {
    const meta = this.loadUpdateMeta()
    if (hasChatOneNative()) {
      try {
        const info = await ChatOneNative.getAppInfo()
        if (info.abi) this.deviceAbi = info.abi
        if (info.versionName && info.versionName !== this.updateState.currentVersion) {
          this.setUpdateState({ currentVersion: info.versionName })
        }
      } catch {
        // keep fallback version
      }
    }

    const saved = meta.downloadedApkInfo
    if (saved && saved.version && saved.filePath && saved.sha256) {
      if (compareSemver(saved.version, this.updateState.currentVersion) > 0) {
        if (
          this.updateState.stage === 'idle' ||
          this.updateState.stage === 'up-to-date' ||
          (this.updateState.stage === 'downloaded' && !this.downloadedApkPath)
        ) {
          this.downloadedApkPath = saved.filePath
          this.expectedApkSha256 = saved.sha256
          this.setUpdateState({
            stage: 'downloaded',
            latestVersion: saved.version,
            releaseUrl: saved.releaseUrl,
            releaseNotes: saved.releaseNotes,
            downloadUrl: saved.downloadUrl,
            progressPercent: 100,
            mode: hasChatOneNative() ? 'android-apk' : 'github-release',
            canInstallInApp: hasChatOneNative(),
            error: undefined,
            checkedAt: this.updateState.checkedAt ?? meta.lastSuccessfulCheckAt
          })
        }
      } else {
        this.downloadedApkPath = undefined
        this.saveUpdateMeta({ downloadedApkInfo: undefined })
      }
    } else if (this.updateState.checkedAt === undefined && meta.lastSuccessfulCheckAt) {
      this.setUpdateState({ checkedAt: meta.lastSuccessfulCheckAt })
    }
  }

  private async ensureApkProgressListener(): Promise<void> {
    if (!hasChatOneNative() || this.apkListenerPromise) {
      if (this.apkListenerPromise) await this.apkListenerPromise
      return
    }
    this.apkListenerPromise = ChatOneNative.addListener('apkDownloadProgress', (ev) => {
      if (!ev.downloadId) return
      const matchesPending = this.pendingDownload?.downloadId === ev.downloadId
      const matchesActive = this.activeDownloadId === ev.downloadId
      if (!matchesPending && !matchesActive) {
        // Ignore events from stale or cancelled downloads
        return
      }

      let next: AppUpdateState | null = null
      let evOutcome: 'downloaded' | 'cancelled' | 'error' | null = null
      let evError: string | undefined
      if (ev.stage === 'downloading') {
        if (!matchesActive) return
        next = this.setUpdateState({
          stage: 'downloading',
          progressPercent: ev.progressPercent,
          error: undefined
        })
      } else if (ev.stage === 'downloaded') {
        evOutcome = 'downloaded'
        if (matchesActive) {
          const sha256 = (ev.sha256 || this.expectedApkSha256 || '').toLowerCase()
          this.downloadedApkPath = ev.filePath
          this.activeDownloadId = null
          if (ev.filePath && this.updateState.latestVersion && sha256) {
            this.expectedApkSha256 = sha256
            this.saveUpdateMeta({
              downloadedApkInfo: {
                version: this.updateState.latestVersion,
                filePath: ev.filePath,
                sha256,
                releaseUrl: this.updateState.releaseUrl,
                releaseNotes: this.updateState.releaseNotes,
                downloadUrl: this.updateState.downloadUrl
              }
            })
          }
          next = this.setUpdateState({
            stage: 'downloaded',
            progressPercent: 100,
            error: undefined
          })
        }
      } else if (ev.stage === 'cancelled') {
        evOutcome = 'cancelled'
        if (matchesActive) {
          this.activeDownloadId = null
          next = this.setUpdateState({
            stage: this.updateState.latestVersion ? 'available' : 'idle',
            progressPercent: undefined,
            error: undefined
          })
        }
      } else if (ev.stage === 'error') {
        evOutcome = 'error'
        evError = ev.error || 'APK 下载失败'
        if (matchesActive) {
          this.activeDownloadId = null
          // Defer emitting stage:'error' until downloadUpdate exhausts all mirror/origin candidates
          next = { ...this.updateState }
        }
      }

      if (evOutcome && matchesPending && this.pendingDownload) {
        const resolve = this.pendingDownload.resolve
        this.pendingDownload = null
        resolve({ stage: evOutcome, state: next ?? { ...this.updateState }, error: evError })
      }
    }).catch((err) => {
      this.apkListenerPromise = null
      throw err
    })
    await this.apkListenerPromise
  }

  getBootstrap = () => this.store.ensureLoaded()
  saveSettings = (settings: Parameters<ChatOneBridge['saveSettings']>[0]) => this.store.saveSettings(settings)
  saveProviders = (providers: Parameters<ChatOneBridge['saveProviders']>[0]) => this.store.saveProviders(providers)
  savePresets = (presets: Parameters<ChatOneBridge['savePresets']>[0]) => this.store.savePresets(presets)
  saveSnippets = (snippets: Parameters<ChatOneBridge['saveSnippets']>[0]) => this.store.saveSnippets(snippets)
  saveConversations = (convs: Parameters<ChatOneBridge['saveConversations']>[0]) => this.store.saveConversations(convs)
  saveMemories = (memories: Parameters<ChatOneBridge['saveMemories']>[0]) => this.store.saveMemories(memories)
  saveKnowledgeBases = (kbs: Parameters<ChatOneBridge['saveKnowledgeBases']>[0]) => this.store.saveKnowledgeBases(kbs)
  saveMCPServers = (servers: Parameters<ChatOneBridge['saveMCPServers']>[0]) => this.store.saveMCPServers(servers)

  testProviderConnection = (provider: Parameters<ChatOneBridge['testProviderConnection']>[0]) =>
    testProviderConnectionMobile(provider)
  fetchProviderModels = (provider: Parameters<ChatOneBridge['fetchProviderModels']>[0]) =>
    fetchProviderModelsMobile(provider)

  async startChatStream(req: Parameters<ChatOneBridge['startChatStream']>[0]) {
    const emit = (ev: ChatStreamEvent) => {
      for (const fn of this.streamListeners) fn(ev)
    }
    void this.streamEngine
      .startChatStream(req, emit, { store: this.store, mcpManager: this.mcpManager })
      .catch((err) => {
        emit({ requestId: req.requestId, type: 'error', error: err instanceof Error ? err.message : String(err) })
      })
    return { ok: true }
  }

  async abortChatStream(requestId: string) {
    this.streamEngine.abortRequest(requestId)
  }

  onChatStreamEvent(listener: (ev: ChatStreamEvent) => void) {
    this.streamListeners.add(listener)
    return () => {
      this.streamListeners.delete(listener)
    }
  }

  async pickAndParseAttachments() {
    const files = await pickBrowserFiles(
      'image/*,.pdf,.docx,.xlsx,.xls,.csv,.txt,.md,.json,.ts,.tsx,.js,.py,.go,.rs,.java',
      true
    )
    if (!files.length) return []
    return Promise.all(files.map((f) => parseBrowserFile(f)))
  }

  async parseDroppedFile(): Promise<never> {
    throw new Error('移动端不支持本地文件路径拖拽，请点击回形针选择文件')
  }

  parsePastedFile = (name: string, mimeType: string, base64Data: string) =>
    parsePastedBytes(name, mimeType, base64Data)

  getPathForFile = (file: File) => file.name

  async pickDirectory() {
    return null
  }

  async listWorkspaceTree() {
    return []
  }

  async readWorkspaceFile(): Promise<never> {
    throw new Error('移动端暂不支持本地工作区目录读取')
  }

  async addFileToKB(kbId: string) {
    const files = await pickBrowserFiles('.pdf,.docx,.xlsx,.xls,.csv,.txt,.md,.json', false)
    if (!files.length) return null
    const parsed = await parseBrowserFile(files[0])
    return ingestTextIntoKBMobile(this.store, kbId, {
      name: parsed.name,
      sourceType: 'file',
      mimeType: parsed.mimeType,
      text: parsed.extractedText || ''
    })
  }

  async addUrlToKB(kbId: string, url: string) {
    const page = await fetchReadablePageMobile(url)
    return ingestTextIntoKBMobile(this.store, kbId, {
      name: page.title,
      sourceType: 'url',
      mimeType: 'text/html',
      text: page.text
    })
  }

  addTextToKB = (kbId: string, title: string, content: string) =>
    ingestTextIntoKBMobile(this.store, kbId, {
      name: title.trim() || '未命名笔记',
      sourceType: 'note',
      mimeType: 'text/plain',
      text: content
    })

  async removeDocFromKB(kbId: string, docId: string) {
    const snap = await this.store.ensureLoaded()
    const idx = snap.knowledgeBases.findIndex((k) => k.id === kbId)
    if (idx < 0) throw new Error(`知识库不存在: ${kbId}`)
    const kb = snap.knowledgeBases[idx]
    const updated = {
      ...kb,
      documents: kb.documents.filter((d) => d.id !== docId),
      chunks: kb.chunks.filter((c) => c.docId !== docId),
      updatedAt: Date.now()
    }
    const next = [...snap.knowledgeBases]
    next[idx] = updated
    await this.store.saveKnowledgeBases(next)
    return updated
  }

  searchKB = (kbIds: string[], query: string, topK = 6) => searchKBMobile(this.store, kbIds, query, topK)

  webSearch = (query: string, config: Parameters<ChatOneBridge['webSearch']>[1]) =>
    executeWebSearchMobile(query, config)

  getMCPStatuses = async () => this.mcpManager.getStatuses()
  onMCPStatusChange = (listener: Parameters<ChatOneBridge['onMCPStatusChange']>[0]) =>
    this.mcpManager.onStatusChange(listener)
  connectMCPServer = (server: Parameters<ChatOneBridge['connectMCPServer']>[0]) =>
    this.mcpManager.connectServer(server)
  disconnectMCPServer = (serverId: string) => this.mcpManager.disconnectServer(serverId)
  callMCPTool = (serverId: string, toolName: string, args: Record<string, unknown>) =>
    this.mcpManager.callTool(serverId, toolName, args)

  onAgentApprovalRequest = () => () => {}
  async resolveAgentApproval() {}

  async exportConversation(conversation: Conversation, format: 'markdown' | 'html' | 'json' | 'doc') {
    const safeTitle = (conversation.title || 'chatone-export').replace(/[\\/:*?"<>|]/g, '_')
    if (format === 'json') {
      return saveOrShareFileMobile(`${safeTitle}.json`, JSON.stringify(conversation, null, 2), 'application/json')
    }
    if (format === 'html' || format === 'doc') {
      return saveOrShareFileMobile(`${safeTitle}.${format}`, conversationToHtml(conversation), 'text/html')
    }
    return saveOrShareFileMobile(`${safeTitle}.md`, conversationToMarkdown(conversation), 'text/markdown')
  }

  exportTextFile = (filename: string, content: string, mimeType: string) =>
    saveOrShareFileMobile(filename, content, mimeType)

  async exportFullBackup(includeSecrets: boolean) {
    const zipBytes = await this.store.exportZipBytes(includeSecrets)
    const name = `chatone-backup-${new Date().toISOString().slice(0, 10)}.zip`
    return saveOrShareFileMobile(name, zipBytes, 'application/zip')
  }

  async importFullBackup() {
    const files = await pickBrowserFiles('.zip,.json,application/zip,application/json', false)
    if (!files.length) return null
    const bytes = new Uint8Array(await files[0].arrayBuffer())
    return this.store.importFromBytes(bytes)
  }

  exportMobilePairingJson = (includeSecrets: boolean) => this.store.exportPairingJson(includeSecrets)
  backupWebDAV = (config: Parameters<ChatOneBridge['backupWebDAV']>[0], includeSecrets = false) =>
    backupWebDAVMobile(this.store, config, includeSecrets)
  restoreWebDAV = (config: Parameters<ChatOneBridge['restoreWebDAV']>[0]) =>
    restoreWebDAVMobile(this.store, config)

  async openExternal(url: string) {
    try {
      const parsed = new URL(url.trim())
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:' || parsed.protocol === 'mailto:') {
        if (hasChatOneNative()) {
          await ChatOneNative.openExternal({ url: parsed.toString() })
        } else {
          window.open(parsed.toString(), '_blank', 'noopener,noreferrer')
        }
      }
    } catch {
      // ignore invalid URL
    }
  }

  async getPlatformInfo() {
    const platform = Capacitor.isNativePlatform()
      ? Capacitor.getPlatform()
      : isMobileUserAgent()
        ? 'mobile-web'
        : 'desktop-web'
    if (hasChatOneNative()) {
      await this.syncNativeAppInfo()
      return {
        platform,
        arch: this.deviceAbi || 'arm64-v8a',
        version: this.updateState.currentVersion || '1.0.0'
      }
    }
    return { platform, arch: 'web', version: this.updateState.currentVersion }
  }

  async getUpdateState(): Promise<AppUpdateState> {
    await this.syncNativeAppInfo()
    return { ...this.updateState }
  }

  async checkForUpdates(manual = true): Promise<AppUpdateState> {
    if (this.checkingPromise) {
      return this.checkingPromise
    }

    const run = (async (): Promise<AppUpdateState> => {
      await this.syncNativeAppInfo()
      const meta = this.loadUpdateMeta()
      const currentStage = this.updateState.stage

      if (!manual) {
        if (
          currentStage === 'available' ||
          currentStage === 'downloaded' ||
          currentStage === 'downloading' ||
          currentStage === 'installing'
        ) {
          return { ...this.updateState }
        }
        if (meta.nextAllowedAutoCheckAt && Date.now() < meta.nextAllowedAutoCheckAt) {
          return { ...this.updateState }
        }
      } else if (
        currentStage === 'downloading' ||
        currentStage === 'downloaded' ||
        currentStage === 'installing'
      ) {
        return { ...this.updateState }
      }

      if (manual) {
        this.setUpdateState({ stage: 'checking', error: undefined, progressPercent: undefined })
      }

      try {
        const { settings } = await this.store.ensureLoaded()
        const mirrorEnabled = settings.updateMirrorEnabled !== false
        const mirrorUrls = normalizeMirrorList(settings.updateMirrorUrls ?? [])
        const apiCandidates = buildLatestApiCandidates(mirrorUrls, mirrorEnabled)

        let release: GitHubReleaseResponse | null = null
        let usedSource = 'GitHub 原站'
        let lastErr: unknown = null
        const now = Date.now()

        for (const candidate of apiCandidates) {
          try {
            const res = await corsSafeHttp(candidate.url, {
              method: 'GET',
              headers: {
                Accept: 'application/vnd.github+json',
                'User-Agent': `ChatOne-Mobile/${this.updateState.currentVersion}`
              },
              timeoutMs: candidate.isMirror ? 10000 : 15000
            })

            if (res.status === 404) {
              if (candidate.isMirror) {
                throw new Error(`${candidate.source} 返回 HTTP 404`)
              }
              this.saveUpdateMeta({
                lastSuccessfulCheckAt: now,
                consecutiveFailures: 0,
                nextAllowedAutoCheckAt: undefined
              })
              return this.setUpdateState({
                stage: 'up-to-date',
                latestVersion: this.updateState.currentVersion,
                releaseUrl: GITHUB_RELEASES_PAGE,
                source: candidate.source,
                error: undefined,
                checkedAt: now
              })
            }

            if (!res.ok) {
              throw new Error(`检查更新失败: ${candidate.source} HTTP ${res.status}`)
            }

            const parsed = JSON.parse(res.text) as GitHubReleaseResponse
            if (
              !parsed ||
              typeof parsed !== 'object' ||
              (!parsed.tag_name && !parsed.name && !Array.isArray(parsed.assets))
            ) {
              throw new Error(`${candidate.source} 返回了无效的发布信息`)
            }
            release = parsed
            usedSource = candidate.source
            break
          } catch (err) {
            lastErr = err
          }
        }

        if (!release) {
          throw lastErr instanceof Error ? lastErr : new Error('检查更新失败: 无法连接更新源或 GitHub API')
        }

        const trustedReleaseUrl =
          release.html_url && isTrustedReleaseDownloadUrl(release.html_url)
            ? release.html_url
            : GITHUB_RELEASES_PAGE

        const latestVersion = (release.tag_name || release.name || '').trim().replace(/^v/i, '')
        if (!latestVersion) {
          this.saveUpdateMeta({
            lastSuccessfulCheckAt: now,
            consecutiveFailures: 0,
            nextAllowedAutoCheckAt: undefined
          })
          return this.setUpdateState({
            stage: 'up-to-date',
            latestVersion: this.updateState.currentVersion,
            releaseUrl: trustedReleaseUrl,
            source: usedSource,
            error: undefined,
            checkedAt: now
          })
        }

        const assets = release.assets ?? []
        const apkAsset = pickApkAsset(assets, this.deviceAbi)
        const hasNewer = compareSemver(latestVersion, this.updateState.currentVersion) > 0
        let expectedSha256: string | undefined

        if (hasNewer && apkAsset) {
          const sumsAsset = pickSha256SumsAsset(assets)
          if (sumsAsset) {
            // Always try GitHub official origin first for SHA256SUMS.txt integrity, falling back to mirror if blocked
            const sumsCandidates = buildAssetDownloadCandidates(
              sumsAsset.browser_download_url,
              mirrorUrls,
              mirrorEnabled,
              true
            )
            for (const sumsCandidate of sumsCandidates) {
              try {
                const sumsRes = await corsSafeHttp(sumsCandidate.url, {
                  method: 'GET',
                  headers: {
                    Accept: 'text/plain',
                    'User-Agent': `ChatOne-Mobile/${this.updateState.currentVersion}`
                  },
                  timeoutMs: sumsCandidate.isMirror ? 10000 : 15000
                })
                if (sumsRes.ok && sumsRes.text) {
                  const matched = pickMatchingAssetHash(parseSha256Sums(sumsRes.text), apkAsset.name)
                  if (matched) {
                    expectedSha256 = matched
                    break
                  }
                }
              } catch {
                // try next candidate
              }
            }
          }
        }

        this.expectedApkSha256 = expectedSha256
        this.saveUpdateMeta({
          lastSuccessfulCheckAt: now,
          consecutiveFailures: 0,
          nextAllowedAutoCheckAt: undefined,
          ...(hasNewer ? {} : { downloadedApkInfo: undefined })
        })

        return this.setUpdateState({
          stage: hasNewer ? 'available' : 'up-to-date',
          latestVersion,
          releaseNotes: stripReleaseNotes(release.body),
          releaseUrl: trustedReleaseUrl,
          downloadUrl: apkAsset?.browser_download_url,
          mode: hasChatOneNative() ? 'android-apk' : 'github-release',
          source: usedSource,
          canInstallInApp:
            hasChatOneNative() && Boolean(apkAsset?.browser_download_url && expectedSha256),
          progressPercent: undefined,
          error: undefined,
          checkedAt: now
        })
      } catch (err) {
        const failures = (meta.consecutiveFailures ?? 0) + 1
        const backoffDelay =
          UPDATE_FAILURE_BACKOFF_MS[Math.min(failures - 1, UPDATE_FAILURE_BACKOFF_MS.length - 1)]
        this.saveUpdateMeta({
          consecutiveFailures: failures,
          nextAllowedAutoCheckAt: Date.now() + backoffDelay
        })

        if (!manual) {
          return { ...this.updateState }
        }
        return this.setUpdateState({
          stage: 'error',
          error: err instanceof Error ? err.message : String(err)
        })
      }
    })()

    this.checkingPromise = run
    return run.finally(() => {
      if (this.checkingPromise === run) {
        this.checkingPromise = null
      }
    })
  }

  async downloadUpdate(): Promise<AppUpdateState> {
    if (this.downloadingPromise) {
      return this.downloadingPromise
    }

    if (!hasChatOneNative()) {
      const target = this.updateState.downloadUrl || this.updateState.releaseUrl || GITHUB_RELEASES_PAGE
      await this.openExternal(target)
      return { ...this.updateState }
    }

    if (!this.updateState.downloadUrl) {
      if (this.updateState.releaseUrl) {
        await this.openExternal(this.updateState.releaseUrl)
        return { ...this.updateState }
      }
      return this.setUpdateState({ stage: 'error', error: '未找到可用的 APK 下载地址' })
    }

    if (!isTrustedReleaseDownloadUrl(this.updateState.downloadUrl)) {
      return this.setUpdateState({
        stage: 'error',
        error: 'APK 下载地址不在受信任的 GitHub HTTPS 白名单内，已阻止下载'
      })
    }

    if (!this.expectedApkSha256 || !/^[0-9a-f]{64}$/i.test(this.expectedApkSha256)) {
      return this.setUpdateState({
        stage: 'error',
        error: '该版本未提供有效的 SHA256SUMS.txt 校验文件，已阻止应用内下载。请点击「发布页」手动核验并下载安装包。'
      })
    }

    const expectedSha256 = this.expectedApkSha256.toLowerCase()
    const downloadUrl = this.updateState.downloadUrl
    const gen = ++this.downloadGeneration

    const run = (async (): Promise<AppUpdateState> => {
      try {
        await this.ensureApkProgressListener()
        this.downloadedApkPath = undefined

        const { settings } = await this.store.ensureLoaded()
        const mirrorEnabled = settings.updateMirrorEnabled !== false
        const mirrorUrls = normalizeMirrorList(settings.updateMirrorUrls ?? [])
        const allowedMirrorHosts = mirrorEnabled ? getMirrorHostnames(mirrorUrls) : []
        const candidates = buildAssetDownloadCandidates(downloadUrl, mirrorUrls, mirrorEnabled, false)

        let lastError = 'APK 下载失败'

        for (const candidate of candidates) {
          if (gen !== this.downloadGeneration) {
            return { ...this.updateState }
          }
          const downloadId = createDownloadId()
          this.activeDownloadId = downloadId
          this.setUpdateState({
            stage: 'downloading',
            source: candidate.source,
            progressPercent: 0,
            error: undefined
          })

          const waitCompletion = new Promise<{
            stage: 'downloaded' | 'cancelled' | 'error'
            state: AppUpdateState
            error?: string
          }>((resolve) => {
            this.pendingDownload = { downloadId, resolve }
          })

          try {
            await ChatOneNative.downloadApk({
              url: candidate.url,
              fileName: `ChatOne-${this.updateState.latestVersion || 'update'}.apk`,
              downloadId,
              expectedSha256,
              ...(candidate.isMirror && allowedMirrorHosts.length > 0
                ? { allowedMirrorHosts }
                : {})
            })
            const outcome = await waitCompletion
            if (gen !== this.downloadGeneration || outcome.stage === 'cancelled') {
              return outcome.state
            }
            if (outcome.stage === 'downloaded') {
              return outcome.state
            }
            lastError = `${candidate.source}: ${outcome.error || 'APK 下载失败'}`
          } catch (candidateErr) {
            if (this.pendingDownload?.downloadId === downloadId) {
              this.pendingDownload = null
            }
            if (this.activeDownloadId === downloadId) {
              this.activeDownloadId = null
            }
            if (gen !== this.downloadGeneration) {
              return { ...this.updateState }
            }
            lastError = `${candidate.source}: ${
              candidateErr instanceof Error ? candidateErr.message : String(candidateErr)
            }`
          }
        }

        return this.setUpdateState({
          stage: 'error',
          progressPercent: undefined,
          error: lastError
        })
      } catch (err) {
        if (gen !== this.downloadGeneration) {
          return { ...this.updateState }
        }
        return this.setUpdateState({
          stage: 'error',
          progressPercent: undefined,
          error: err instanceof Error ? err.message : String(err)
        })
      }
    })()

    this.downloadingPromise = run
    return run.finally(() => {
      if (this.downloadingPromise === run) {
        this.downloadingPromise = null
      }
    })
  }

  async installUpdate(): Promise<{ ok: boolean; error?: string }> {
    if (!hasChatOneNative()) {
      await this.openExternal(this.updateState.downloadUrl || this.updateState.releaseUrl || GITHUB_RELEASES_PAGE)
      return { ok: true }
    }
    try {
      const res = await ChatOneNative.installApk({
        filePath: this.downloadedApkPath,
        expectedSha256: this.expectedApkSha256
      })
      if (res.needsPermission) {
        return {
          ok: false,
          error: '请在系统设置中允许 ChatOne「安装未知应用」后，返回再点击安装'
        }
      }
      if (res.installed) {
        return { ok: true }
      }
      return { ok: false, error: '未能启动系统安装器' }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      if (/不存在|校验失败|非受控路径|未找到已下载/.test(msg)) {
        this.downloadedApkPath = undefined
        this.saveUpdateMeta({ downloadedApkInfo: undefined })
        this.setUpdateState({
          stage: this.updateState.downloadUrl ? 'available' : 'error',
          progressPercent: undefined,
          error: msg
        })
      }
      return { ok: false, error: msg }
    }
  }

  async cancelUpdateDownload(): Promise<void> {
    this.downloadGeneration++
    const targetDownloadId = this.activeDownloadId
    const pending = this.pendingDownload
    this.activeDownloadId = null
    this.pendingDownload = null
    this.downloadingPromise = null

    const cancelledState = this.setUpdateState({
      stage: this.updateState.latestVersion ? 'available' : 'idle',
      progressPercent: undefined,
      error: undefined
    })
    if (pending) {
      pending.resolve({ stage: 'cancelled', state: cancelledState })
    }

    if (hasChatOneNative()) {
      await ChatOneNative.cancelApkDownload(
        targetDownloadId ? { downloadId: targetDownloadId } : undefined
      ).catch(() => {})
    }
  }

  onAppUpdateState(listener: (state: AppUpdateState) => void) {
    this.updateListeners.add(listener)
    return () => {
      this.updateListeners.delete(listener)
    }
  }
}

let singleton: ChatOneBridge | null = null

export function getMobileBridge(): ChatOneBridge {
  const inst = singleton ?? new MobileBridge()
  singleton = inst
  return inst
}
