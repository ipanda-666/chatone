import type {
  AgentApprovalRequest,
  AppSettings,
  AppStateSnapshot,
  AppUpdateState,
  AssistantPreset,
  Attachment,
  ChatStreamEvent,
  ChatStreamRequest,
  Conversation,
  FileTreeEntry,
  KBSearchHit,
  KnowledgeBase,
  MCPServerConfig,
  MCPServerStatus,
  MemoryEntry,
  ModelInfo,
  ProviderConfig,
  SearchCitation,
  SlashSnippet,
  WebDAVConfig,
  WebSearchConfig
} from './types'

export interface ChatOneBridge {
  getBootstrap(): Promise<AppStateSnapshot>
  saveSettings(settings: AppSettings): Promise<AppSettings>
  saveProviders(providers: ProviderConfig[]): Promise<ProviderConfig[]>
  savePresets(presets: AssistantPreset[]): Promise<AssistantPreset[]>
  saveSnippets(snippets: SlashSnippet[]): Promise<SlashSnippet[]>
  saveConversations(conversations: Conversation[]): Promise<Conversation[]>
  saveMemories(memories: MemoryEntry[]): Promise<MemoryEntry[]>
  saveKnowledgeBases(kbs: KnowledgeBase[]): Promise<KnowledgeBase[]>
  saveMCPServers(servers: MCPServerConfig[]): Promise<MCPServerConfig[]>

  testProviderConnection(
    provider: ProviderConfig
  ): Promise<{ ok: boolean; latencyMs: number; message: string; models?: ModelInfo[] }>
  fetchProviderModels(provider: ProviderConfig): Promise<ModelInfo[]>
  startChatStream(req: ChatStreamRequest): Promise<{ ok: boolean }>
  abortChatStream(requestId: string): Promise<void>
  onChatStreamEvent(listener: (ev: ChatStreamEvent) => void): () => void

  pickAndParseAttachments(): Promise<Attachment[]>
  parseDroppedFile(filePath: string): Promise<Attachment>
  parsePastedFile(name: string, mimeType: string, base64Data: string): Promise<Attachment>
  getPathForFile(file: File): string
  pickDirectory(): Promise<string | null>
  listWorkspaceTree(dirPath: string): Promise<FileTreeEntry[]>
  readWorkspaceFile(
    dirPath: string,
    relPath: string
  ): Promise<{ name: string; path: string; content: string; size: number; truncated: boolean }>

  addFileToKB(kbId: string): Promise<KnowledgeBase | null>
  addUrlToKB(kbId: string, url: string): Promise<KnowledgeBase>
  addTextToKB(kbId: string, title: string, content: string): Promise<KnowledgeBase>
  removeDocFromKB(kbId: string, docId: string): Promise<KnowledgeBase>
  searchKB(kbIds: string[], query: string, topK?: number): Promise<KBSearchHit[]>

  webSearch(
    query: string,
    config: WebSearchConfig
  ): Promise<{ citations: SearchCitation[]; contextText: string }>

  getMCPStatuses(): Promise<MCPServerStatus[]>
  onMCPStatusChange(listener: (statuses: MCPServerStatus[]) => void): () => void
  connectMCPServer(server: MCPServerConfig): Promise<MCPServerStatus>
  disconnectMCPServer(serverId: string): Promise<void>
  callMCPTool(serverId: string, toolName: string, args: Record<string, unknown>): Promise<string>

  onAgentApprovalRequest(listener: (req: AgentApprovalRequest) => void): () => void
  resolveAgentApproval(approvalId: string, approved: boolean): Promise<void>
  setConversationAutoApprove?(conversationId: string, approved: boolean): Promise<boolean>

  exportConversation(
    conversation: Conversation,
    format: 'markdown' | 'html' | 'json' | 'doc'
  ): Promise<{ saved: boolean; path?: string }>
  exportTextFile(
    filename: string,
    content: string,
    mimeType: string
  ): Promise<{ saved: boolean; path?: string }>
  exportFullBackup(includeSecrets: boolean): Promise<{ saved: boolean; path?: string }>
  importFullBackup(): Promise<AppStateSnapshot | null>
  exportMobilePairingJson(includeSecrets: boolean): Promise<string>
  backupWebDAV(config: WebDAVConfig, includeSecrets?: boolean): Promise<{ ok: boolean; path: string }>
  restoreWebDAV(config: WebDAVConfig): Promise<AppStateSnapshot>
  openExternal(url: string): Promise<void>
  getPlatformInfo(): Promise<{
    platform: string
    arch: string
    version: string
    shortcutError?: string
    secretsEncrypted?: boolean
  }>

  getUpdateState(): Promise<AppUpdateState>
  checkForUpdates(manual?: boolean): Promise<AppUpdateState>
  downloadUpdate(): Promise<AppUpdateState>
  installUpdate(): Promise<{ ok: boolean; error?: string }>
  cancelUpdateDownload(): Promise<void>
  onAppUpdateState(listener: (state: AppUpdateState) => void): () => void
}

export const IPC_CHANNELS = {
  GET_BOOTSTRAP: 'chatone:get-bootstrap',
  SAVE_SETTINGS: 'chatone:save-settings',
  SAVE_PROVIDERS: 'chatone:save-providers',
  SAVE_PRESETS: 'chatone:save-presets',
  SAVE_SNIPPETS: 'chatone:save-snippets',
  SAVE_CONVERSATIONS: 'chatone:save-conversations',
  SAVE_MEMORIES: 'chatone:save-memories',
  SAVE_KBS: 'chatone:save-kbs',
  SAVE_MCP_SERVERS: 'chatone:save-mcp-servers',

  TEST_PROVIDER: 'chatone:test-provider',
  FETCH_MODELS: 'chatone:fetch-models',
  START_CHAT_STREAM: 'chatone:start-chat-stream',
  ABORT_CHAT_STREAM: 'chatone:abort-chat-stream',
  CHAT_STREAM_EVENT: 'chatone:chat-stream-event',

  PICK_ATTACHMENTS: 'chatone:pick-attachments',
  PARSE_DROPPED_FILE: 'chatone:parse-dropped-file',
  PARSE_PASTED_FILE: 'chatone:parse-pasted-file',
  PICK_DIRECTORY: 'chatone:pick-directory',
  LIST_WORKSPACE_TREE: 'chatone:list-workspace-tree',
  READ_WORKSPACE_FILE: 'chatone:read-workspace-file',

  KB_ADD_FILE: 'chatone:kb-add-file',
  KB_ADD_URL: 'chatone:kb-add-url',
  KB_ADD_TEXT: 'chatone:kb-add-text',
  KB_REMOVE_DOC: 'chatone:kb-remove-doc',
  KB_SEARCH: 'chatone:kb-search',

  WEB_SEARCH: 'chatone:web-search',

  MCP_STATUSES: 'chatone:mcp-statuses',
  MCP_STATUS_EVENT: 'chatone:mcp-status-event',
  MCP_CONNECT: 'chatone:mcp-connect',
  MCP_DISCONNECT: 'chatone:mcp-disconnect',
  MCP_CALL_TOOL: 'chatone:mcp-call-tool',

  AGENT_APPROVAL_REQUEST: 'chatone:agent-approval-request',
  AGENT_APPROVAL_RESOLVE: 'chatone:agent-approval-resolve',
  SET_AGENT_AUTO_APPROVE: 'chatone:set-agent-auto-approve',

  EXPORT_CONVERSATION: 'chatone:export-conversation',
  EXPORT_TEXT_FILE: 'chatone:export-text-file',
  EXPORT_BACKUP: 'chatone:export-backup',
  IMPORT_BACKUP: 'chatone:import-backup',
  EXPORT_PAIRING: 'chatone:export-pairing',
  WEBDAV_BACKUP: 'chatone:webdav-backup',
  WEBDAV_RESTORE: 'chatone:webdav-restore',
  OPEN_EXTERNAL: 'chatone:open-external',
  GET_PLATFORM_INFO: 'chatone:get-platform-info',

  UPDATE_GET_STATE: 'chatone:update-get-state',
  UPDATE_CHECK: 'chatone:update-check',
  UPDATE_DOWNLOAD: 'chatone:update-download',
  UPDATE_INSTALL: 'chatone:update-install',
  UPDATE_CANCEL: 'chatone:update-cancel',
  UPDATE_EVENT: 'chatone:update-event'
} as const
