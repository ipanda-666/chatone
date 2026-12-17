import { Capacitor } from '@capacitor/core'
import type { ChatOneBridge } from '@shared/ipc-contract'
import type { ChatStreamEvent, Conversation } from '@shared/types'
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
import { MobileStore } from './mobileStore'
import { fetchProviderModelsMobile, MobileStreamEngine, testProviderConnectionMobile } from './mobileStream'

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

class MobileBridge implements ChatOneBridge {
  private store = new MobileStore()
  private mcpManager = new MobileMCPManager()
  private streamEngine = new MobileStreamEngine()
  private streamListeners = new Set<(ev: ChatStreamEvent) => void>()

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
        window.open(url, '_blank', 'noopener,noreferrer')
      }
    } catch {
      // ignore invalid URL
    }
  }

  async getPlatformInfo() {
    const platform = Capacitor.isNativePlatform() ? Capacitor.getPlatform() : 'mobile-web'
    return { platform, arch: 'mobile', version: '1.0.0' }
  }
}

let singleton: ChatOneBridge | null = null

export function getMobileBridge(): ChatOneBridge {
  const inst = singleton ?? new MobileBridge()
  singleton = inst
  return inst
}
