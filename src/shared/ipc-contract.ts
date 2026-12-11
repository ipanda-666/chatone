import type {
  AgentApprovalRequest,
  AppSettings,
  AppStateSnapshot,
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

export interface ChatPPBridge {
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

  exportConversation(
    conversation: Conversation,
    format: 'markdown' | 'html' | 'json' | 'doc'
  ): Promise<{ saved: boolean; path?: string }>
  exportFullBackup(includeSecrets: boolean): Promise<{ saved: boolean; path?: string }>
  importFullBackup(): Promise<AppStateSnapshot | null>
  exportMobilePairingJson(includeSecrets: boolean): Promise<string>
  backupWebDAV(config: WebDAVConfig, includeSecrets?: boolean): Promise<{ ok: boolean; path: string }>
  restoreWebDAV(config: WebDAVConfig): Promise<AppStateSnapshot>
  openExternal(url: string): Promise<void>
  getPlatformInfo(): Promise<{ platform: string; arch: string; version: string }>
}

export const IPC_CHANNELS = {
  GET_BOOTSTRAP: 'chatpp:get-bootstrap',
  SAVE_SETTINGS: 'chatpp:save-settings',
  SAVE_PROVIDERS: 'chatpp:save-providers',
  SAVE_PRESETS: 'chatpp:save-presets',
  SAVE_SNIPPETS: 'chatpp:save-snippets',
  SAVE_CONVERSATIONS: 'chatpp:save-conversations',
  SAVE_MEMORIES: 'chatpp:save-memories',
  SAVE_KBS: 'chatpp:save-kbs',
  SAVE_MCP_SERVERS: 'chatpp:save-mcp-servers',

  TEST_PROVIDER: 'chatpp:test-provider',
  FETCH_MODELS: 'chatpp:fetch-models',
  START_CHAT_STREAM: 'chatpp:start-chat-stream',
  ABORT_CHAT_STREAM: 'chatpp:abort-chat-stream',
  CHAT_STREAM_EVENT: 'chatpp:chat-stream-event',

  PICK_ATTACHMENTS: 'chatpp:pick-attachments',
  PARSE_DROPPED_FILE: 'chatpp:parse-dropped-file',
  PARSE_PASTED_FILE: 'chatpp:parse-pasted-file',
  PICK_DIRECTORY: 'chatpp:pick-directory',
  LIST_WORKSPACE_TREE: 'chatpp:list-workspace-tree',
  READ_WORKSPACE_FILE: 'chatpp:read-workspace-file',

  KB_ADD_FILE: 'chatpp:kb-add-file',
  KB_ADD_URL: 'chatpp:kb-add-url',
  KB_ADD_TEXT: 'chatpp:kb-add-text',
  KB_REMOVE_DOC: 'chatpp:kb-remove-doc',
  KB_SEARCH: 'chatpp:kb-search',

  WEB_SEARCH: 'chatpp:web-search',

  MCP_STATUSES: 'chatpp:mcp-statuses',
  MCP_STATUS_EVENT: 'chatpp:mcp-status-event',
  MCP_CONNECT: 'chatpp:mcp-connect',
  MCP_DISCONNECT: 'chatpp:mcp-disconnect',
  MCP_CALL_TOOL: 'chatpp:mcp-call-tool',

  AGENT_APPROVAL_REQUEST: 'chatpp:agent-approval-request',
  AGENT_APPROVAL_RESOLVE: 'chatpp:agent-approval-resolve',

  EXPORT_CONVERSATION: 'chatpp:export-conversation',
  EXPORT_BACKUP: 'chatpp:export-backup',
  IMPORT_BACKUP: 'chatpp:import-backup',
  EXPORT_PAIRING: 'chatpp:export-pairing',
  WEBDAV_BACKUP: 'chatpp:webdav-backup',
  WEBDAV_RESTORE: 'chatpp:webdav-restore',
  OPEN_EXTERNAL: 'chatpp:open-external',
  GET_PLATFORM_INFO: 'chatpp:get-platform-info'
} as const
