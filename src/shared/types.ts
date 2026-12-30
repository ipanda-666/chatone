export type ProviderProtocol =
  | 'openai'
  | 'openai-responses'
  | 'anthropic'
  | 'gemini'
  | 'ollama'

export interface ModelCapabilities {
  vision?: boolean
  reasoning?: boolean
  tools?: boolean
  embedding?: boolean
  imageGen?: boolean
}

export interface ModelInfo {
  id: string
  name: string
  capabilities?: ModelCapabilities
  contextLength?: number
}

export interface ProviderConfig {
  id: string
  name: string
  protocol: ProviderProtocol
  baseUrl: string
  apiKey: string
  enabled: boolean
  models: ModelInfo[]
  isBuiltin?: boolean
  customHeaders?: Record<string, string>
}

export interface Attachment {
  id: string
  name: string
  type: 'image' | 'file'
  mimeType: string
  size: number
  dataUrl?: string
  extractedText?: string
}

export interface ToolCallRecord {
  id: string
  name: string
  source: 'mcp' | 'search' | 'kb' | 'agent'
  serverName?: string
  args: Record<string, unknown>
  result?: string
  status: 'running' | 'success' | 'error'
  durationMs?: number
}

export interface SearchCitation {
  title: string
  url: string
  snippet: string
}

export interface KBCitation {
  kbId: string
  kbName: string
  docName: string
  content: string
  score: number
}

export interface MessageVariant {
  content: string
  reasoning?: string
  reasoningDurationMs?: number
  durationMs?: number
  firstTokenMs?: number
  toolCalls?: ToolCallRecord[]
  searchCitations?: SearchCitation[]
  kbCitations?: KBCitation[]
  modelId?: string
  providerId?: string
  createdAt: number
  error?: string
}

export interface ChatMessage {
  id: string
  role: 'user' | 'assistant' | 'system'
  content: string
  reasoning?: string
  reasoningDurationMs?: number
  durationMs?: number
  firstTokenMs?: number
  attachments?: Attachment[]
  toolCalls?: ToolCallRecord[]
  searchCitations?: SearchCitation[]
  kbCitations?: KBCitation[]
  modelId?: string
  providerId?: string
  createdAt: number
  error?: string
  variants?: MessageVariant[]
  activeVariantIndex?: number
}

export type PromptRole = 'system' | 'user' | 'assistant'

export type PromptPosition = 'top' | 'bottom' | 'depth'

export interface PromptEntry {
  id: string
  name: string
  content: string
  enabled: boolean
  role: PromptRole
  position: PromptPosition
  depth?: number
}

export interface KeywordTrigger {
  id: string
  name: string
  keywords: string[]
  excludeKeywords?: string[]
  stickyTurns?: number
  content: string
  enabled: boolean
  role: PromptRole
  position: PromptPosition
  depth?: number
  scanDepth?: number
}

export type RegexRuleScope = 'display' | 'prompt' | 'both'

export interface RegexRule {
  id: string
  name: string
  pattern: string
  flags?: string
  replacement: string
  enabled: boolean
  scope?: RegexRuleScope
}

export type ConversationKind = 'chat' | 'subagent'

export type SubagentContextMode = 'isolated' | 'summary' | 'fork'

export type MemoryCategory = 'fact' | 'preference' | 'project' | 'character' | 'rule'

export type MemoryScope = 'global' | 'conversation'

export interface MemoryEntry {
  id: string
  title: string
  content: string
  category: MemoryCategory
  tags?: string[]
  enabled: boolean
  pinned?: boolean
  scope?: MemoryScope
  conversationId?: string
  sourceConversationId?: string
  createdAt: number
  updatedAt: number
}

export type MemoryTableColumnType = 'text' | 'number'

export interface MemoryTableColumn {
  id: string
  name: string
  type?: MemoryTableColumnType
}

export interface MemoryTableRow {
  id: string
  cells: Record<string, string>
  updatedAt: number
}

export interface MemoryTable {
  id: string
  name: string
  description?: string
  enabled: boolean
  columns: MemoryTableColumn[]
  rows: MemoryTableRow[]
  updatedAt: number
}

export interface ConversationSettings {
  systemPrompt?: string
  presetId?: string
  entries?: PromptEntry[]
  triggers?: KeywordTrigger[]
  quickReplies?: string[]
  customCss?: string
  regexRules?: RegexRule[]
  disableGlobalMemory?: boolean
  temperature?: number
  topP?: number
  maxTokens?: number
  contextMessages?: number
  enableThinking?: boolean
  enableSearch?: boolean
  kbIds?: string[]
  mcpServerIds?: string[]
  workDir?: string
  autoApproveAgent?: boolean
}

export interface Conversation {
  id: string
  title: string
  kind?: ConversationKind
  parentConversationId?: string
  forkedFromMessageId?: string
  subagentGoal?: string
  handoffSummary?: string
  folder?: string
  pinned?: boolean
  providerId?: string
  modelId?: string
  settings: ConversationSettings
  messages: ChatMessage[]
  memoryTables?: MemoryTable[]
  memoryTableCursorMsgId?: string
  createdAt: number
  updatedAt: number
}

export interface AssistantPreset {
  id: string
  name: string
  icon: string
  category: string
  description: string
  systemPrompt: string
  firstMessage?: string
  entries?: PromptEntry[]
  triggers?: KeywordTrigger[]
  quickReplies?: string[]
  customCss?: string
  regexRules?: RegexRule[]
  pinned?: boolean
  defaultProviderId?: string
  defaultModelId?: string
  temperature?: number
  topP?: number
  maxTokens?: number
  contextMessages?: number
  enableSearch?: boolean
  enableThinking?: boolean
  isBuiltin?: boolean
  createdAt: number
}

export interface SlashSnippet {
  id: string
  command: string
  title: string
  content: string
}

export interface KBChunk {
  id: string
  docId: string
  docName: string
  index: number
  content: string
  embedding?: number[]
}

export interface KBDocument {
  id: string
  name: string
  sourceType: 'file' | 'url' | 'note'
  mimeType?: string
  charCount: number
  chunkCount: number
  createdAt: number
}

export interface KnowledgeBase {
  id: string
  name: string
  description: string
  embeddingProviderId?: string
  embeddingModelId?: string
  chunkSize: number
  chunkOverlap: number
  documents: KBDocument[]
  chunks: KBChunk[]
  createdAt: number
  updatedAt: number
}

export interface KBSearchHit {
  kbId: string
  kbName: string
  chunkId: string
  docId: string
  docName: string
  content: string
  score: number
  bm25Score: number
  vectorScore: number
}

export interface MCPServerConfig {
  id: string
  name: string
  description?: string
  transport: 'stdio' | 'sse' | 'streamable-http'
  command?: string
  args?: string[]
  env?: Record<string, string>
  url?: string
  headers?: Record<string, string>
  enabled: boolean
}

export interface MCPToolInfo {
  name: string
  description?: string
  inputSchema?: Record<string, unknown>
}

export interface MCPServerStatus {
  id: string
  connected: boolean
  error?: string
  tools: MCPToolInfo[]
}

export interface WebSearchConfig {
  provider: 'duckduckgo' | 'bing' | 'tavily' | 'searxng'
  tavilyApiKey?: string
  searxngUrl?: string
  maxResults: number
  fetchPageContent: boolean
}

export interface WebDAVConfig {
  url: string
  username: string
  password: string
  remotePath: string
  lastBackupAt?: number
}

export interface AppSettings {
  theme: 'light' | 'dark' | 'system'
  language: 'zh-CN' | 'en-US'
  globalSystemPrompt: string
  useGlobalSystemPrompt: boolean
  globalShortcut: string
  minimizeToTray: boolean
  proxyUrl?: string
  fontSize: 'sm' | 'md' | 'lg'
  sendWithEnter: boolean
  themePackId?: string
  wallpaperUrl?: string
  wallpaperOpacity?: number
  wallpaperBlur?: number
  wallpaperScrim?: number
  wallpaperFit?: 'cover' | 'contain'
  customCss?: string
  inlineHtmlMode?: 'off' | 'cards' | 'all-html'
  allowInlineScripts?: boolean
  maxInlineCardDepth?: number
  quickReplyDirectSend?: boolean
  regexRules?: RegexRule[]
  enableGlobalMemory?: boolean
  memoryMaxCount?: number
  memoryCharBudget?: number
  memoryTableAutoUpdate?: boolean
  memoryTableUpdateInterval?: number
  memoryTableProviderId?: string
  memoryTableModelId?: string
  autoGenerateTitle?: boolean
  autoCheckUpdates?: boolean
  updateMirrorEnabled?: boolean
  updateMirrorUrls?: string[]
  defaultProviderId?: string
  defaultModelId?: string
  webSearch: WebSearchConfig
  webdav?: WebDAVConfig
}

export type AppUpdateMode = 'electron-updater' | 'github-release' | 'android-apk' | 'android-ota'

export type AppUpdateStage =
  | 'idle'
  | 'checking'
  | 'up-to-date'
  | 'available'
  | 'downloading'
  | 'downloaded'
  | 'installing'
  | 'error'

export interface AppUpdateState {
  stage: AppUpdateStage
  currentVersion: string
  latestVersion?: string
  releaseNotes?: string
  releaseUrl?: string
  downloadUrl?: string
  progressPercent?: number
  mode?: AppUpdateMode
  source?: string
  canInstallInApp?: boolean
  error?: string
  checkedAt?: number
}

export interface AppStateSnapshot {
  schemaVersion: 1
  exportedAt: number
  settings: AppSettings
  providers: ProviderConfig[]
  presets: AssistantPreset[]
  snippets: SlashSnippet[]
  conversations: Conversation[]
  memories?: MemoryEntry[]
  knowledgeBases: KnowledgeBase[]
  mcpServers: MCPServerConfig[]
}

export interface ChatStreamRequest {
  requestId: string
  conversationId: string
  provider: ProviderConfig
  modelId: string
  messages: ChatMessage[]
  settings: ConversationSettings
  globalSystemPrompt?: string
  turnNote?: string
  assistantName?: string
  disableLocalMemory?: boolean
  memoryTables?: MemoryTable[]
  webSearchConfig: WebSearchConfig
}

export type ChatStreamEvent =
  | { requestId: string; type: 'delta'; text: string }
  | { requestId: string; type: 'reasoning'; text: string }
  | { requestId: string; type: 'tool-call'; toolCall: ToolCallRecord }
  | { requestId: string; type: 'citations'; searchCitations?: SearchCitation[]; kbCitations?: KBCitation[] }
  | { requestId: string; type: 'done'; durationMs: number; reasoningDurationMs?: number; firstTokenMs?: number }
  | { requestId: string; type: 'error'; error: string }

export interface AgentApprovalRequest {
  approvalId: string
  requestId: string
  toolName: string
  commandOrPath: string
  description: string
}

export interface FileTreeEntry {
  name: string
  path: string
  isDirectory: boolean
  size?: number
  children?: FileTreeEntry[]
}
