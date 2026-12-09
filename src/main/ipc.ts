import { randomUUID } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { app, dialog, ipcMain, shell, type BrowserWindow } from 'electron'
import { IPC_CHANNELS } from '@shared/ipc-contract'
import type {
  AppSettings,
  AssistantPreset,
  Attachment,
  ChatStreamRequest,
  Conversation,
  KnowledgeBase,
  MCPServerConfig,
  ProviderConfig,
  SlashSnippet,
  WebDAVConfig,
  WebSearchConfig
} from '@shared/types'
import { listWorkspaceTree } from './agent/workTools'
import { fetchProviderModels, StreamEngine, testProviderConnection } from './llm/streamEngine'
import type { MCPManager } from './mcp/mcpManager'
import { parseBufferAttachment, parseFileAttachment } from './parsers/documentParser'
import { addFileToKB, addTextToKB, addUrlToKB, removeDocFromKB, searchKB } from './rag/kbEngine'
import { executeWebSearch } from './search/webSearch'
import type { LocalStore } from './storage/store'

function conversationToMarkdown(conv: Conversation): string {
  const lines: string[] = [`# ${conv.title}`, '']
  if (conv.settings.systemPrompt?.trim()) {
    lines.push(`> **System Prompt:** ${conv.settings.systemPrompt.trim()}`, '')
  }
  for (const m of conv.messages) {
    const roleLabel = m.role === 'user' ? 'User' : m.role === 'assistant' ? `Assistant (${m.modelId ?? 'AI'})` : 'System'
    lines.push(`## ${roleLabel}`, '')
    if (m.reasoning?.trim()) {
      lines.push(`<details><summary>Thinking</summary>\n\n${m.reasoning.trim()}\n\n</details>`, '')
    }
    lines.push(m.content || '', '')
  }
  return lines.join('\n')
}

function escapeHtml(str: string): string {
  return str
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
}

function conversationToHtml(conv: Conversation): string {
  const body = conv.messages
    .map((m) => {
      const role = m.role === 'user' ? 'User' : `Assistant (${m.modelId ?? 'AI'})`
      return `<section style="margin-bottom:20px;padding:16px;border:1px solid #e5e7eb;border-radius:10px;">
        <h3 style="margin:0 0 8px 0;font-size:14px;color:#4f46e5;">${escapeHtml(role)}</h3>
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
  ${body}
</body>
</html>`
}

export function registerIpcHandlers(deps: {
  mainWindowGetter: () => BrowserWindow | null
  store: LocalStore
  mcpManager: MCPManager
  streamEngine: StreamEngine
}): void {
  const { mainWindowGetter, store, mcpManager, streamEngine } = deps
  const pendingApprovals = new Map<string, (approved: boolean) => void>()

  const requestApproval = (info: {
    requestId: string
    toolName: string
    commandOrPath: string
    description: string
  }): Promise<boolean> => {
    const win = mainWindowGetter()
    if (!win) return Promise.resolve(false)
    const approvalId = randomUUID()
    return new Promise<boolean>((resolve) => {
      pendingApprovals.set(approvalId, resolve)
      win.webContents.send(IPC_CHANNELS.AGENT_APPROVAL_REQUEST, {
        approvalId,
        ...info
      })
    })
  }

  ipcMain.handle(IPC_CHANNELS.GET_BOOTSTRAP, () => store.getSnapshot(true))
  ipcMain.handle(IPC_CHANNELS.SAVE_SETTINGS, (_, settings: AppSettings) =>
    store.saveSettings(settings)
  )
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
  ipcMain.handle(IPC_CHANNELS.SAVE_KBS, (_, kbs: KnowledgeBase[]) => store.saveKnowledgeBases(kbs))
  ipcMain.handle(IPC_CHANNELS.SAVE_MCP_SERVERS, (_, servers: MCPServerConfig[]) =>
    store.saveMCPServers(servers)
  )

  ipcMain.handle(IPC_CHANNELS.TEST_PROVIDER, (_, provider: ProviderConfig) =>
    testProviderConnection(provider)
  )
  ipcMain.handle(IPC_CHANNELS.FETCH_MODELS, (_, provider: ProviderConfig) =>
    fetchProviderModels(provider)
  )

  ipcMain.handle(IPC_CHANNELS.START_CHAT_STREAM, (_, req: ChatStreamRequest) => {
    const win = mainWindowGetter()
    void streamEngine.startChatStream(
      req,
      (ev) => {
        if (win && !win.isDestroyed()) {
          win.webContents.send(IPC_CHANNELS.CHAT_STREAM_EVENT, ev)
        }
      },
      { store, mcpManager, requestApproval }
    )
    return { ok: true }
  })

  ipcMain.handle(IPC_CHANNELS.ABORT_CHAT_STREAM, (_, requestId: string) => {
    streamEngine.abortRequest(requestId)
  })

  ipcMain.handle(IPC_CHANNELS.PICK_ATTACHMENTS, async () => {
    const win = mainWindowGetter()
    const res = await dialog.showOpenDialog(win ?? undefined!, {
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
    const win = mainWindowGetter()
    const res = await dialog.showOpenDialog(win ?? undefined!, {
      properties: ['openDirectory', 'createDirectory']
    })
    if (res.canceled || res.filePaths.length === 0) return null
    return res.filePaths[0]
  })

  ipcMain.handle(IPC_CHANNELS.LIST_WORKSPACE_TREE, (_, dirPath: string) =>
    listWorkspaceTree(dirPath)
  )

  ipcMain.handle(IPC_CHANNELS.KB_ADD_FILE, async (_, kbId: string) => {
    const win = mainWindowGetter()
    const res = await dialog.showOpenDialog(win ?? undefined!, {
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
    const resolver = pendingApprovals.get(approvalId)
    if (resolver) {
      pendingApprovals.delete(approvalId)
      resolver(approved)
    }
  })

  ipcMain.handle(
    IPC_CHANNELS.EXPORT_CONVERSATION,
    async (_, conversation: Conversation, format: 'markdown' | 'html' | 'json' | 'doc') => {
      const extMap = { markdown: 'md', html: 'html', json: 'json', doc: 'doc' }
      const ext = extMap[format]
      const safeTitle = (conversation.title || 'chatpp-export').replace(/[\\/:*?"<>|]/g, '_')
      const win = mainWindowGetter()
      const res = await dialog.showSaveDialog(win ?? undefined!, {
        defaultPath: `${safeTitle}.${ext}`,
        filters: [{ name: ext.toUpperCase(), extensions: [ext] }]
      })
      if (res.canceled || !res.filePath) return { saved: false }

      let content = ''
      if (format === 'json') content = JSON.stringify(conversation, null, 2)
      else if (format === 'html' || format === 'doc') content = conversationToHtml(conversation)
      else content = conversationToMarkdown(conversation)

      writeFileSync(res.filePath, content, 'utf8')
      return { saved: true, path: res.filePath }
    }
  )

  ipcMain.handle(IPC_CHANNELS.EXPORT_BACKUP, async (_, includeSecrets: boolean) => {
    const win = mainWindowGetter()
    const res = await dialog.showSaveDialog(win ?? undefined!, {
      defaultPath: `chatpp-backup-${new Date().toISOString().slice(0, 10)}.zip`,
      filters: [{ name: 'ZIP 备份包', extensions: ['zip'] }]
    })
    if (res.canceled || !res.filePath) return { saved: false }
    const buf = await store.exportZipBuffer(includeSecrets)
    writeFileSync(res.filePath, buf)
    return { saved: true, path: res.filePath }
  })

  ipcMain.handle(IPC_CHANNELS.IMPORT_BACKUP, async () => {
    const win = mainWindowGetter()
    const res = await dialog.showOpenDialog(win ?? undefined!, {
      properties: ['openFile'],
      filters: [{ name: 'ChatPP 备份文件', extensions: ['zip', 'json'] }]
    })
    if (res.canceled || res.filePaths.length === 0) return null
    const buf = readFileSync(res.filePaths[0])
    return store.importFromBuffer(buf)
  })

  ipcMain.handle(IPC_CHANNELS.EXPORT_PAIRING, (_, includeSecrets: boolean) => {
    const snap = store.getSnapshot(includeSecrets)
    return JSON.stringify(
      {
        schemaVersion: 1,
        type: 'chatpp-mobile-pairing',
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

  ipcMain.handle(IPC_CHANNELS.WEBDAV_BACKUP, (_, config: WebDAVConfig) =>
    store.backupToWebDAV(config)
  )
  ipcMain.handle(IPC_CHANNELS.WEBDAV_RESTORE, (_, config: WebDAVConfig) =>
    store.restoreFromWebDAV(config)
  )

  ipcMain.handle(IPC_CHANNELS.OPEN_EXTERNAL, (_, url: string) => shell.openExternal(url))
  ipcMain.handle(IPC_CHANNELS.GET_PLATFORM_INFO, () => ({
    platform: process.platform,
    arch: process.arch,
    version: app.getVersion()
  }))
}
