import { randomUUID } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import { basename, extname } from 'node:path'
import { app, dialog, ipcMain, shell, type BrowserWindow, type OpenDialogOptions, type SaveDialogOptions } from 'electron'
import { IPC_CHANNELS } from '@shared/ipc-contract'
import type {
  AppSettings,
  AssistantPreset,
  Attachment,
  ChatStreamRequest,
  Conversation,
  KnowledgeBase,
  MCPServerConfig,
  MemoryEntry,
  ProviderConfig,
  SlashSnippet,
  WebDAVConfig,
  WebSearchConfig
} from '@shared/types'
import { listWorkspaceTree, readWorkspaceFileSnippet } from './agent/workTools'
import { fetchProviderModels, StreamEngine, testProviderConnection } from './llm/streamEngine'
import type { MCPManager } from './mcp/mcpManager'
import { parseBufferAttachment, parseFileAttachment } from './parsers/documentParser'
import { addFileToKB, addTextToKB, addUrlToKB, removeDocFromKB, searchKB } from './rag/kbEngine'
import { executeWebSearch } from './search/webSearch'
import type { LocalStore } from './storage/store'
import type { AppUpdaterManager } from './updater'

export function isAllowedExternalUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl.trim())
    return parsed.protocol === 'http:' || parsed.protocol === 'https:' || parsed.protocol === 'mailto:'
  } catch {
    return false
  }
}

function escapeHtml(str: string): string {
  return str
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')
}

function conversationToMarkdown(conv: Conversation): string {
  const lines: string[] = [`# ${conv.title}`, '']
  if (conv.settings.systemPrompt?.trim()) {
    lines.push(`> **System Prompt:** ${conv.settings.systemPrompt.trim()}`, '')
  }
  for (const m of conv.messages) {
    const roleLabel =
      m.role === 'user'
        ? 'User'
        : m.role === 'assistant'
          ? `Assistant (${m.modelId ?? 'AI'})`
          : 'System'
    lines.push(`## ${roleLabel}`, '')
    if (m.reasoning?.trim()) {
      lines.push(`<details><summary>Thinking</summary>\n\n${m.reasoning.trim()}\n\n</details>`, '')
    }
    lines.push(m.content || '', '')
  }
  return lines.join('\n')
}

function conversationToHtml(conv: Conversation): string {
  const sysBlock = conv.settings.systemPrompt?.trim()
    ? `<blockquote style="margin:0 0 20px 0;padding:12px 16px;border-left:4px solid #4f46e5;background:#f8fafc;color:#475569;"><strong>System Prompt:</strong> ${escapeHtml(conv.settings.systemPrompt.trim())}</blockquote>`
    : ''

  const body = conv.messages
    .map((m) => {
      const role =
        m.role === 'user'
          ? 'User'
          : m.role === 'assistant'
            ? `Assistant (${m.modelId ?? 'AI'})`
            : 'System'
      const reasoningBlock = m.reasoning?.trim()
        ? `<details style="margin-bottom:10px;padding:8px 12px;background:#f9fafb;border-radius:6px;"><summary style="cursor:pointer;font-size:12px;color:#6b7280;">Thinking Process</summary><pre style="white-space:pre-wrap;font-size:12px;color:#6b7280;margin:8px 0 0 0;">${escapeHtml(m.reasoning.trim())}</pre></details>`
        : ''
      return `<section style="margin-bottom:20px;padding:16px;border:1px solid #e5e7eb;border-radius:10px;">
        <h3 style="margin:0 0 8px 0;font-size:14px;color:#4f46e5;">${escapeHtml(role)}</h3>
        ${reasoningBlock}
        <pre style="white-space:pre-wrap;font-family:system-ui,sans-serif;margin:0;line-height:1.6;">${escapeHtml(m.content || '')}</pre>
      </section>`
    })
    .join('\n')

  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8" />
  <title>${escapeHtml(conv.title)}</title>
</head>
<body style="max-width:860px;margin:32px auto;padding:0 20px;font-family:system-ui,sans-serif;color:#111827;">
  <h1>${escapeHtml(conv.title)}</h1>
  ${sysBlock}
  ${body}
</body>
</html>`
}

export function registerIpcHandlers(deps: {
  mainWindowGetter: () => BrowserWindow | null
  store: LocalStore
  mcpManager: MCPManager
  streamEngine: StreamEngine
  updaterManager: AppUpdaterManager
  shortcutErrorGetter: () => string | undefined
  onSettingsApplied: (settings: AppSettings) => void
}): { cancelApprovalsForWindow: () => void } {
  const {
    mainWindowGetter,
    store,
    mcpManager,
    streamEngine,
    updaterManager,
    shortcutErrorGetter,
    onSettingsApplied
  } = deps

  const pendingApprovals = new Map<
    string,
    { requestId: string; resolve: (approved: boolean) => void }
  >()

  const resolvePending = (approvalId: string, approved: boolean) => {
    const entry = pendingApprovals.get(approvalId)
    if (entry) {
      pendingApprovals.delete(approvalId)
      entry.resolve(approved)
    }
  }

  const cancelApprovalsForRequest = (requestId: string) => {
    for (const [id, entry] of Array.from(pendingApprovals.entries())) {
      if (entry.requestId === requestId) {
        pendingApprovals.delete(id)
        entry.resolve(false)
      }
    }
  }

  const cancelApprovalsForWindow = () => {
    for (const [id, entry] of Array.from(pendingApprovals.entries())) {
      pendingApprovals.delete(id)
      entry.resolve(false)
    }
  }

  const openDialog = (opts: OpenDialogOptions) => {
    const win = mainWindowGetter()
    return win && !win.isDestroyed() ? dialog.showOpenDialog(win, opts) : dialog.showOpenDialog(opts)
  }

  const saveDialog = (opts: SaveDialogOptions) => {
    const win = mainWindowGetter()
    return win && !win.isDestroyed() ? dialog.showSaveDialog(win, opts) : dialog.showSaveDialog(opts)
  }

  mcpManager.setStatusListener((statuses) => {
    const win = mainWindowGetter()
    if (win && !win.isDestroyed() && !win.webContents.isDestroyed()) {
      win.webContents.send(IPC_CHANNELS.MCP_STATUS_EVENT, statuses)
    }
  })

  const requestApproval = (info: {
    requestId: string
    toolName: string
    commandOrPath: string
    description: string
    signal: AbortSignal
  }): Promise<boolean> => {
    if (info.signal.aborted) return Promise.resolve(false)
    const win = mainWindowGetter()
    if (!win || win.isDestroyed() || win.webContents.isDestroyed()) {
      return Promise.resolve(false)
    }
    const approvalId = randomUUID()
    return new Promise<boolean>((resolve) => {
      const onAbort = () => resolvePending(approvalId, false)
      info.signal.addEventListener('abort', onAbort, { once: true })

      pendingApprovals.set(approvalId, {
        requestId: info.requestId,
        resolve: (approved) => {
          info.signal.removeEventListener('abort', onAbort)
          resolve(approved)
        }
      })

      try {
        win.webContents.send(IPC_CHANNELS.AGENT_APPROVAL_REQUEST, {
          approvalId,
          requestId: info.requestId,
          toolName: info.toolName,
          commandOrPath: info.commandOrPath,
          description: info.description
        })
      } catch {
        resolvePending(approvalId, false)
      }
    })
  }

  ipcMain.handle(IPC_CHANNELS.GET_BOOTSTRAP, () => store.getSnapshot(true))
  ipcMain.handle(IPC_CHANNELS.SAVE_SETTINGS, (_, settings: AppSettings) => {
    const saved = store.saveSettings(settings)
    onSettingsApplied(saved)
    return saved
  })
  ipcMain.handle(IPC_CHANNELS.SAVE_PROVIDERS, (_, providers: ProviderConfig[]) =>
    store.saveProviders(providers)
  )
  ipcMain.handle(IPC_CHANNELS.SAVE_PRESETS, (_, presets: AssistantPreset[]) =>
    store.savePresets(presets)
  )
  ipcMain.handle(IPC_CHANNELS.SAVE_SNIPPETS, (_, snippets: SlashSnippet[]) =>
    store.saveSnippets(snippets)
  )
  ipcMain.handle(IPC_CHANNELS.SAVE_CONVERSATIONS, (_, conversations: Conversation[]) =>
    store.saveConversations(conversations)
  )
  ipcMain.handle(IPC_CHANNELS.SAVE_MEMORIES, (_, memories: MemoryEntry[]) =>
    store.saveMemories(memories)
  )
  ipcMain.handle(IPC_CHANNELS.SAVE_KBS, (_, kbs: KnowledgeBase[]) => store.saveKnowledgeBases(kbs))
  ipcMain.handle(IPC_CHANNELS.SAVE_MCP_SERVERS, async (_, servers: MCPServerConfig[]) => {
    const saved = store.saveMCPServers(servers)
    await mcpManager.syncServerConfigs(saved)
    return saved
  })

  ipcMain.handle(IPC_CHANNELS.TEST_PROVIDER, (_, provider: ProviderConfig) =>
    testProviderConnection(provider)
  )
  ipcMain.handle(IPC_CHANNELS.FETCH_MODELS, (_, provider: ProviderConfig) =>
    fetchProviderModels(provider)
  )

  ipcMain.handle(IPC_CHANNELS.START_CHAT_STREAM, (_, req: ChatStreamRequest) => {
    const sendToCurrentWindow = (ev: Parameters<Parameters<StreamEngine['startChatStream']>[1]>[0]) => {
      const win = mainWindowGetter()
      if (win && !win.isDestroyed() && !win.webContents.isDestroyed()) {
        win.webContents.send(IPC_CHANNELS.CHAT_STREAM_EVENT, ev)
      }
    }

    void streamEngine
      .startChatStream(req, sendToCurrentWindow, { store, mcpManager, requestApproval })
      .catch((err) => {
        sendToCurrentWindow({
          requestId: req.requestId,
          type: 'error',
          error: err instanceof Error ? err.message : String(err)
        })
      })
    return { ok: true }
  })

  ipcMain.handle(IPC_CHANNELS.ABORT_CHAT_STREAM, (_, requestId: string) => {
    streamEngine.abortRequest(requestId)
    cancelApprovalsForRequest(requestId)
  })

  ipcMain.handle(IPC_CHANNELS.PICK_ATTACHMENTS, async () => {
    const res = await openDialog({
      properties: ['openFile', 'multiSelections'],
      filters: [
        {
          name: '支持的文件与图片',
          extensions: [
            'png',
            'jpg',
            'jpeg',
            'webp',
            'gif',
            'bmp',
            'pdf',
            'docx',
            'xlsx',
            'xls',
            'csv',
            'txt',
            'md',
            'json',
            'ts',
            'tsx',
            'js',
            'py',
            'go',
            'rs',
            'java'
          ]
        }
      ]
    })
    if (res.canceled || res.filePaths.length === 0) return []
    const parsed: Attachment[] = []
    for (const p of res.filePaths) {
      parsed.push(await parseFileAttachment(p))
    }
    return parsed
  })

  ipcMain.handle(IPC_CHANNELS.PARSE_DROPPED_FILE, (_, filePath: string) =>
    parseFileAttachment(filePath)
  )
  ipcMain.handle(
    IPC_CHANNELS.PARSE_PASTED_FILE,
    (_, name: string, mimeType: string, base64Data: string) =>
      parseBufferAttachment(name, mimeType, base64Data)
  )

  ipcMain.handle(IPC_CHANNELS.PICK_DIRECTORY, async () => {
    const res = await openDialog({
      properties: ['openDirectory', 'createDirectory']
    })
    if (res.canceled || res.filePaths.length === 0) return null
    return res.filePaths[0]
  })

  ipcMain.handle(IPC_CHANNELS.LIST_WORKSPACE_TREE, (_, dirPath: string) =>
    listWorkspaceTree(dirPath)
  )

  ipcMain.handle(IPC_CHANNELS.READ_WORKSPACE_FILE, (_, dirPath: string, relPath: string) =>
    readWorkspaceFileSnippet(dirPath, relPath)
  )

  ipcMain.handle(IPC_CHANNELS.KB_ADD_FILE, async (_, kbId: string) => {
    const res = await openDialog({
      properties: ['openFile'],
      filters: [
        {
          name: '文档文件',
          extensions: ['pdf', 'docx', 'xlsx', 'xls', 'csv', 'txt', 'md', 'json']
        }
      ]
    })
    if (res.canceled || res.filePaths.length === 0) return null
    return addFileToKB(store, kbId, res.filePaths[0])
  })

  ipcMain.handle(IPC_CHANNELS.KB_ADD_URL, (_, kbId: string, url: string) =>
    addUrlToKB(store, kbId, url)
  )
  ipcMain.handle(IPC_CHANNELS.KB_ADD_TEXT, (_, kbId: string, title: string, content: string) =>
    addTextToKB(store, kbId, title, content)
  )
  ipcMain.handle(IPC_CHANNELS.KB_REMOVE_DOC, (_, kbId: string, docId: string) =>
    removeDocFromKB(store, kbId, docId)
  )
  ipcMain.handle(IPC_CHANNELS.KB_SEARCH, (_, kbIds: string[], query: string, topK?: number) =>
    searchKB(store, kbIds, query, topK)
  )

  ipcMain.handle(IPC_CHANNELS.WEB_SEARCH, (_, query: string, config: WebSearchConfig) =>
    executeWebSearch(query, config)
  )

  ipcMain.handle(IPC_CHANNELS.MCP_STATUSES, () => mcpManager.getStatuses())
  ipcMain.handle(IPC_CHANNELS.MCP_CONNECT, (_, server: MCPServerConfig) =>
    mcpManager.connectServer(server)
  )
  ipcMain.handle(IPC_CHANNELS.MCP_DISCONNECT, (_, serverId: string) =>
    mcpManager.disconnectServer(serverId)
  )
  ipcMain.handle(
    IPC_CHANNELS.MCP_CALL_TOOL,
    (_, serverId: string, toolName: string, args: Record<string, unknown>) =>
      mcpManager.callTool(serverId, toolName, args)
  )

  ipcMain.handle(IPC_CHANNELS.AGENT_APPROVAL_RESOLVE, (_, approvalId: string, approved: boolean) => {
    resolvePending(approvalId, Boolean(approved))
  })

  ipcMain.handle(
    IPC_CHANNELS.EXPORT_CONVERSATION,
    async (_, conversation: Conversation, format: 'markdown' | 'html' | 'json' | 'doc') => {
      const extMap = { markdown: 'md', html: 'html', json: 'json', doc: 'doc' } as const
      if (!(format in extMap)) {
        throw new Error(`不支持的导出格式: ${String(format)}`)
      }
      const ext = extMap[format]
      const safeTitle = (conversation.title || 'chatone-export').replace(/[\\/:*?"<>|]/g, '_')
      const res = await saveDialog({
        defaultPath: `${safeTitle}.${ext}`,
        filters: [{ name: ext.toUpperCase(), extensions: [ext] }]
      })
      if (res.canceled || !res.filePath) return { saved: false }

      let content = ''
      if (format === 'json') content = JSON.stringify(conversation, null, 2)
      else if (format === 'html' || format === 'doc') content = conversationToHtml(conversation)
      else content = conversationToMarkdown(conversation)

      await writeFile(res.filePath, content, 'utf8')
      return { saved: true, path: res.filePath }
    }
  )

  ipcMain.handle(
    IPC_CHANNELS.EXPORT_TEXT_FILE,
    async (_, filename: string, content: string, _mimeType: string) => {
      const safeName = basename((filename || 'chatone-export.txt').replace(/[\\/:*?"<>|]/g, '_'))
      const ext = extname(safeName).replace(/^\./, '').toLowerCase()
      const res = await saveDialog({
        defaultPath: safeName,
        filters: ext ? [{ name: ext.toUpperCase(), extensions: [ext] }] : undefined
      })
      if (res.canceled || !res.filePath) return { saved: false }
      await writeFile(res.filePath, content ?? '', 'utf8')
      return { saved: true, path: res.filePath }
    }
  )

  ipcMain.handle(IPC_CHANNELS.EXPORT_BACKUP, async (_, includeSecrets: boolean) => {
    const res = await saveDialog({
      defaultPath: `chatone-backup-${new Date().toISOString().slice(0, 10)}.zip`,
      filters: [{ name: 'ZIP 备份包', extensions: ['zip'] }]
    })
    if (res.canceled || !res.filePath) return { saved: false }
    const buf = await store.exportZipBuffer(Boolean(includeSecrets))
    await writeFile(res.filePath, buf)
    return { saved: true, path: res.filePath }
  })

  ipcMain.handle(IPC_CHANNELS.IMPORT_BACKUP, async () => {
    const res = await openDialog({
      properties: ['openFile'],
      filters: [{ name: 'ChatOne 备份文件', extensions: ['zip', 'json'] }]
    })
    if (res.canceled || res.filePaths.length === 0) return null
    const buf = await readFile(res.filePaths[0])
    const snap = await store.importFromBuffer(buf)
    onSettingsApplied(snap.settings)
    await mcpManager.syncServerConfigs(snap.mcpServers)
    return snap
  })

  ipcMain.handle(IPC_CHANNELS.EXPORT_PAIRING, (_, includeSecrets: boolean) => {
    const snap = store.getSnapshot(Boolean(includeSecrets))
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
  })

  ipcMain.handle(IPC_CHANNELS.WEBDAV_BACKUP, (_, config: WebDAVConfig, includeSecrets?: boolean) =>
    store.backupToWebDAV(config, Boolean(includeSecrets))
  )
  ipcMain.handle(IPC_CHANNELS.WEBDAV_RESTORE, async (_, config: WebDAVConfig) => {
    const snap = await store.restoreFromWebDAV(config)
    onSettingsApplied(snap.settings)
    await mcpManager.syncServerConfigs(snap.mcpServers)
    return snap
  })

  ipcMain.handle(IPC_CHANNELS.OPEN_EXTERNAL, (_, url: string) => {
    if (!isAllowedExternalUrl(url)) {
      throw new Error('出于安全限制，仅允许打开 http/https/mailto 链接')
    }
    return shell.openExternal(url)
  })

  ipcMain.handle(IPC_CHANNELS.GET_PLATFORM_INFO, () => {
    const shortcutError = shortcutErrorGetter()
    return {
      platform: process.platform,
      arch: process.arch,
      version: app.getVersion(),
      ...(shortcutError ? { shortcutError } : {})
    }
  })

  ipcMain.handle(IPC_CHANNELS.UPDATE_GET_STATE, () => updaterManager.getState())
  ipcMain.handle(IPC_CHANNELS.UPDATE_CHECK, (_, manual = true) =>
    updaterManager.checkForUpdates(Boolean(manual))
  )
  ipcMain.handle(IPC_CHANNELS.UPDATE_DOWNLOAD, () => updaterManager.downloadUpdate())
  ipcMain.handle(IPC_CHANNELS.UPDATE_INSTALL, () => updaterManager.installUpdate())
  ipcMain.handle(IPC_CHANNELS.UPDATE_CANCEL, () => updaterManager.cancelDownload())

  return { cancelApprovalsForWindow }
}
