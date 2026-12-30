import { contextBridge, ipcRenderer, webUtils } from 'electron'
import { IPC_CHANNELS, type ChatOneBridge } from '@shared/ipc-contract'
import type { AgentApprovalRequest, AppUpdateState, ChatStreamEvent, MCPServerStatus } from '@shared/types'

const bridge: ChatOneBridge = {
  getBootstrap: () => ipcRenderer.invoke(IPC_CHANNELS.GET_BOOTSTRAP),
  saveSettings: (settings) => ipcRenderer.invoke(IPC_CHANNELS.SAVE_SETTINGS, settings),
  saveProviders: (providers) => ipcRenderer.invoke(IPC_CHANNELS.SAVE_PROVIDERS, providers),
  savePresets: (presets) => ipcRenderer.invoke(IPC_CHANNELS.SAVE_PRESETS, presets),
  saveSnippets: (snippets) => ipcRenderer.invoke(IPC_CHANNELS.SAVE_SNIPPETS, snippets),
  saveConversations: (conversations) =>
    ipcRenderer.invoke(IPC_CHANNELS.SAVE_CONVERSATIONS, conversations),
  saveMemories: (memories) => ipcRenderer.invoke(IPC_CHANNELS.SAVE_MEMORIES, memories),
  saveKnowledgeBases: (kbs) => ipcRenderer.invoke(IPC_CHANNELS.SAVE_KBS, kbs),
  saveMCPServers: (servers) => ipcRenderer.invoke(IPC_CHANNELS.SAVE_MCP_SERVERS, servers),

  testProviderConnection: (provider) => ipcRenderer.invoke(IPC_CHANNELS.TEST_PROVIDER, provider),
  fetchProviderModels: (provider) => ipcRenderer.invoke(IPC_CHANNELS.FETCH_MODELS, provider),
  startChatStream: (req) => ipcRenderer.invoke(IPC_CHANNELS.START_CHAT_STREAM, req),
  abortChatStream: (requestId) => ipcRenderer.invoke(IPC_CHANNELS.ABORT_CHAT_STREAM, requestId),
  onChatStreamEvent: (listener) => {
    const handler = (_: Electron.IpcRendererEvent, ev: ChatStreamEvent) => listener(ev)
    ipcRenderer.on(IPC_CHANNELS.CHAT_STREAM_EVENT, handler)
    return () => ipcRenderer.removeListener(IPC_CHANNELS.CHAT_STREAM_EVENT, handler)
  },

  pickAndParseAttachments: () => ipcRenderer.invoke(IPC_CHANNELS.PICK_ATTACHMENTS),
  parseDroppedFile: (filePath) => ipcRenderer.invoke(IPC_CHANNELS.PARSE_DROPPED_FILE, filePath),
  parsePastedFile: (name, mimeType, base64Data) =>
    ipcRenderer.invoke(IPC_CHANNELS.PARSE_PASTED_FILE, name, mimeType, base64Data),
  getPathForFile: (file) => {
    try {
      return webUtils.getPathForFile(file) || ''
    } catch {
      return ''
    }
  },
  pickDirectory: () => ipcRenderer.invoke(IPC_CHANNELS.PICK_DIRECTORY),
  listWorkspaceTree: (dirPath) => ipcRenderer.invoke(IPC_CHANNELS.LIST_WORKSPACE_TREE, dirPath),
  readWorkspaceFile: (dirPath, relPath) =>
    ipcRenderer.invoke(IPC_CHANNELS.READ_WORKSPACE_FILE, dirPath, relPath),

  addFileToKB: (kbId) => ipcRenderer.invoke(IPC_CHANNELS.KB_ADD_FILE, kbId),
  addUrlToKB: (kbId, url) => ipcRenderer.invoke(IPC_CHANNELS.KB_ADD_URL, kbId, url),
  addTextToKB: (kbId, title, content) =>
    ipcRenderer.invoke(IPC_CHANNELS.KB_ADD_TEXT, kbId, title, content),
  removeDocFromKB: (kbId, docId) => ipcRenderer.invoke(IPC_CHANNELS.KB_REMOVE_DOC, kbId, docId),
  searchKB: (kbIds, query, topK) => ipcRenderer.invoke(IPC_CHANNELS.KB_SEARCH, kbIds, query, topK),

  webSearch: (query, config) => ipcRenderer.invoke(IPC_CHANNELS.WEB_SEARCH, query, config),

  getMCPStatuses: () => ipcRenderer.invoke(IPC_CHANNELS.MCP_STATUSES),
  onMCPStatusChange: (listener) => {
    const handler = (_: Electron.IpcRendererEvent, statuses: MCPServerStatus[]) => listener(statuses)
    ipcRenderer.on(IPC_CHANNELS.MCP_STATUS_EVENT, handler)
    return () => ipcRenderer.removeListener(IPC_CHANNELS.MCP_STATUS_EVENT, handler)
  },
  connectMCPServer: (server) => ipcRenderer.invoke(IPC_CHANNELS.MCP_CONNECT, server),
  disconnectMCPServer: (serverId) => ipcRenderer.invoke(IPC_CHANNELS.MCP_DISCONNECT, serverId),
  callMCPTool: (serverId, toolName, args) =>
    ipcRenderer.invoke(IPC_CHANNELS.MCP_CALL_TOOL, serverId, toolName, args),

  onAgentApprovalRequest: (listener) => {
    const handler = (_: Electron.IpcRendererEvent, req: AgentApprovalRequest) => listener(req)
    ipcRenderer.on(IPC_CHANNELS.AGENT_APPROVAL_REQUEST, handler)
    return () => ipcRenderer.removeListener(IPC_CHANNELS.AGENT_APPROVAL_REQUEST, handler)
  },
  resolveAgentApproval: (approvalId, approved) =>
    ipcRenderer.invoke(IPC_CHANNELS.AGENT_APPROVAL_RESOLVE, approvalId, approved),
  setConversationAutoApprove: (conversationId, approved) =>
    ipcRenderer.invoke(IPC_CHANNELS.SET_AGENT_AUTO_APPROVE, conversationId, approved),

  exportConversation: (conversation, format) =>
    ipcRenderer.invoke(IPC_CHANNELS.EXPORT_CONVERSATION, conversation, format),
  exportTextFile: (filename, content, mimeType) =>
    ipcRenderer.invoke(IPC_CHANNELS.EXPORT_TEXT_FILE, filename, content, mimeType),
  exportFullBackup: (includeSecrets) => ipcRenderer.invoke(IPC_CHANNELS.EXPORT_BACKUP, includeSecrets),
  importFullBackup: () => ipcRenderer.invoke(IPC_CHANNELS.IMPORT_BACKUP),
  exportMobilePairingJson: (includeSecrets) =>
    ipcRenderer.invoke(IPC_CHANNELS.EXPORT_PAIRING, includeSecrets),
  backupWebDAV: (config, includeSecrets) =>
    ipcRenderer.invoke(IPC_CHANNELS.WEBDAV_BACKUP, config, includeSecrets),
  restoreWebDAV: (config) => ipcRenderer.invoke(IPC_CHANNELS.WEBDAV_RESTORE, config),
  openExternal: (url) => ipcRenderer.invoke(IPC_CHANNELS.OPEN_EXTERNAL, url),
  getPlatformInfo: () => ipcRenderer.invoke(IPC_CHANNELS.GET_PLATFORM_INFO),

  getUpdateState: () => ipcRenderer.invoke(IPC_CHANNELS.UPDATE_GET_STATE),
  checkForUpdates: (manual = true) => ipcRenderer.invoke(IPC_CHANNELS.UPDATE_CHECK, manual),
  downloadUpdate: () => ipcRenderer.invoke(IPC_CHANNELS.UPDATE_DOWNLOAD),
  installUpdate: () => ipcRenderer.invoke(IPC_CHANNELS.UPDATE_INSTALL),
  cancelUpdateDownload: () => ipcRenderer.invoke(IPC_CHANNELS.UPDATE_CANCEL),
  onAppUpdateState: (listener) => {
    const handler = (_: Electron.IpcRendererEvent, state: AppUpdateState) => listener(state)
    ipcRenderer.on(IPC_CHANNELS.UPDATE_EVENT, handler)
    return () => ipcRenderer.removeListener(IPC_CHANNELS.UPDATE_EVENT, handler)
  }
}

contextBridge.exposeInMainWorld('chatoneBridge', bridge)
