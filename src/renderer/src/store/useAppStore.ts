import { create } from 'zustand'
import type {
  AgentApprovalRequest,
  AppSettings,
  AppStateSnapshot,
  AppUpdateState,
  AssistantPreset,
  Attachment,
  ChatMessage,
  ChatStreamEvent,
  Conversation,
  ConversationSettings,
  KnowledgeBase,
  MCPServerConfig,
  MCPServerStatus,
  MemoryCategory,
  MemoryEntry,
  MemoryTable,
  ModelInfo,
  ProviderConfig,
  SlashSnippet,
  SubagentContextMode,
  ToolCallRecord
} from '@shared/types'
import {
  applyMemoryTableDiffOps,
  buildMemoryTableUpdatePrompt,
  countCompletedTurnsSinceCursor,
  parseMemoryTableDiffOps,
  type MemoryTableDiffOp
} from '@shared/memoryTables'
import { detectRuntimeOsName } from '@shared/promptAssembly'
import {
  applyPromptVariables,
  DEFAULT_APP_SETTINGS,
  providerNeedsApiKey,
  upgradeBuiltinProviderModels
} from '@shared/presets'
import { getBridge } from '@/lib/bridge'
import { isWebRuntime } from '@/lib/runtime'
import { CHATONE_STYLE_CONTRACT_PROMPT } from '@/lib/beautifyPacks'
import { cloneEntries, cloneRegexRules, cloneTriggers } from '@/lib/presetUtils'
import { uid } from '@/lib/utils'

export type NavTab = 'chat' | 'presets' | 'knowledge' | 'mcp' | 'settings'
export type SettingsTab = 'providers' | 'search' | 'beautify' | 'general' | 'backup'

export interface SendMessageResult {
  ok: boolean
  error?: string
  needsApiKey?: boolean
}

export interface MemoryTableUndoEntry {
  tables: MemoryTable[]
  cursorMsgId?: string
  kind?: 'ai' | 'manual'
  label?: string
}

export interface ArtifactState {
  open: boolean
  title: string
  language: string
  code: string
}

interface StreamingTarget {
  kind: 'chat'
  conversationId: string
  messageId: string
  variantIndex: number
  startedAt: number
}

interface OneShotStreamTarget {
  kind: 'oneshot'
  conversationId?: string
  buffer: string
  timer?: number
  resolve: (text: string) => void
  reject: (err: Error) => void
}

interface PendingStreamChunk {
  conversationId: string
  messageId: string
  variantIndex: number
  delta: string
  reasoning: string
}

type ActiveStreamTarget = StreamingTarget | OneShotStreamTarget

const streamTargets = new Map<string, ActiveStreamTarget>()
const autoTitleTargets = new Map<string, { conversationId: string; expectedTitle: string }>()
const pendingStreamChunks = new Map<string, PendingStreamChunk>()
let streamFlushTimer: number | null = null
let streamUnsubscribe: (() => void) | null = null
let approvalUnsubscribe: (() => void) | null = null
let mcpStatusUnsubscribe: (() => void) | null = null
let updateUnsubscribe: (() => void) | null = null
let bootstrapPromise: Promise<void> | null = null
let saveConvQueue: Promise<unknown> = Promise.resolve()
let saveSettingsQueue: Promise<unknown> = Promise.resolve()
let settingsSeq = 0
let saveProvidersQueue: Promise<unknown> = Promise.resolve()
let providersSeq = 0
let savePresetsQueue: Promise<unknown> = Promise.resolve()
let presetsSeq = 0
let saveMemoriesQueue: Promise<unknown> = Promise.resolve()
let memoriesSeq = 0
let saveMCPServersQueue: Promise<unknown> = Promise.resolve()
let mcpServersSeq = 0
let saveSnippetsQueue: Promise<unknown> = Promise.resolve()
let snippetsSeq = 0
let storeEpoch = 0

function detectDisplayOsName(): string {
  return detectRuntimeOsName()
}

const MAX_TABLE_UNDO_HISTORY = 10
const memoryTableInFlight = new Set<string>()
const memoryTableBackoffByConv = new Map<
  string,
  { consecutiveFailures: number; nextRetryTurnCount: number }
>()

function formatStreamError(rawError: string): string {
  const msg = rawError || '请求失败'
  if (
    isWebRuntime() &&
    /failed to fetch|networkerror|cors|load failed/i.test(msg) &&
    !msg.includes('浏览器跨域限制')
  ) {
    return `${msg}\n浏览器跨域限制拦截了该请求，请确认 API 服务已开启 CORS，或改用支持跨域的代理/中转地址（桌面端与 Android 客户端无此限制）。`
  }
  return msg
}

function finalizeRunningToolCalls(
  toolCalls: ToolCallRecord[] | undefined,
  fallbackResult: string
): ToolCallRecord[] | undefined {
  if (!toolCalls || toolCalls.length === 0) return toolCalls
  let changed = false
  const next = toolCalls.map((tc) => {
    if (tc.status === 'running') {
      changed = true
      return { ...tc, status: 'error' as const, result: tc.result || fallbackResult }
    }
    return tc
  })
  return changed ? next : toolCalls
}

function extractFirstJsonArray(input: string): string | null {
  const stripped = input
    .replace(/<think>[\s\S]*?<\/think>/gi, '')
    .replace(/```(?:json)?\s*/gi, '')
    .replace(/\s*```/g, '')
    .trim()

  for (let start = stripped.indexOf('['); start !== -1; start = stripped.indexOf('[', start + 1)) {
    let depth = 0
    let inString = false
    let escaped = false
    for (let i = start; i < stripped.length; i++) {
      const ch = stripped[i]
      if (inString) {
        if (escaped) {
          escaped = false
        } else if (ch === '\\') {
          escaped = true
        } else if (ch === '"') {
          inString = false
        }
        continue
      }
      if (ch === '"') {
        inString = true
      } else if (ch === '[') {
        depth++
      } else if (ch === ']') {
        depth--
        if (depth === 0) {
          const slice = stripped.slice(start, i + 1)
          try {
            const parsed = JSON.parse(slice)
            if (Array.isArray(parsed)) return slice
          } catch {
            break
          }
        }
      }
    }
  }
  return null
}

function getPrevNonSystemMsgId(messages: ChatMessage[], targetId: string): string | undefined {
  const idx = messages.findIndex((m) => m.id === targetId)
  if (idx <= 0) return undefined
  for (let i = idx - 1; i >= 0; i--) {
    if (messages[i].role !== 'system') return messages[i].id
  }
  return undefined
}

function reconcileCursorAfterRemoval(
  prevMessages: ChatMessage[],
  remainingMessages: ChatMessage[],
  cursorMsgId: string | undefined
): string | undefined {
  if (!cursorMsgId) return undefined
  if (remainingMessages.some((m) => m.id === cursorMsgId)) return cursorMsgId
  const oldIdx = prevMessages.findIndex((m) => m.id === cursorMsgId)
  if (oldIdx < 0) return undefined
  const remainingIds = new Set(remainingMessages.map((m) => m.id))
  for (let i = oldIdx - 1; i >= 0; i--) {
    const m = prevMessages[i]
    if (m.role !== 'system' && remainingIds.has(m.id)) {
      return m.id
    }
  }
  return undefined
}

function clearOneShotTarget(requestId: string, reason: Error): boolean {
  const target = streamTargets.get(requestId)
  if (!target || target.kind !== 'oneshot') return false
  if (target.timer !== undefined) {
    clearTimeout(target.timer)
    target.timer = undefined
  }
  streamTargets.delete(requestId)
  target.reject(reason)
  return true
}

function clearPendingStreamChunk(requestId?: string): void {
  if (requestId) {
    pendingStreamChunks.delete(requestId)
    if (pendingStreamChunks.size === 0 && streamFlushTimer !== null) {
      clearTimeout(streamFlushTimer)
      streamFlushTimer = null
    }
    return
  }
  pendingStreamChunks.clear()
  if (streamFlushTimer !== null) {
    clearTimeout(streamFlushTimer)
    streamFlushTimer = null
  }
}

function enqueueSaveConversations(conversations: Conversation[]): Promise<void> {
  const snapshot = conversations
  saveConvQueue = saveConvQueue
    .catch(() => {})
    .then(() => getBridge().saveConversations(snapshot))
  return saveConvQueue as Promise<void>
}

export function getActiveModel(
  providers: ProviderConfig[],
  settings: AppSettings,
  conv?: Conversation,
  explicitOverride?: { providerId?: string; modelId?: string }
): { provider?: ProviderConfig; modelId: string } {
  const pid = explicitOverride?.providerId ?? conv?.providerId ?? settings.defaultProviderId
  const mid = explicitOverride?.modelId ?? conv?.modelId ?? settings.defaultModelId

  let provider = pid ? providers.find((p) => p.id === pid && p.enabled) : undefined
  if (!provider && !explicitOverride?.providerId && !conv?.providerId) {
    provider =
      providers.find((p) => p.id === settings.defaultProviderId && p.enabled) ??
      providers.find((p) => p.enabled && p.models.length > 0) ??
      providers.find((p) => p.enabled)
  }

  if (!provider) {
    return { provider: undefined, modelId: mid || '' }
  }

  const modelId =
    mid && provider.models.some((m) => m.id === mid)
      ? mid
      : provider.models[0]?.id || mid || ''
  return { provider, modelId }
}

export interface AppStore {
  initialized: boolean
  activeTab: NavTab
  settingsTab: SettingsTab
  sidebarCollapsed: boolean
  workPanelOpen: boolean
  presetDrawerOpen: boolean
  memoryDrawerOpen: boolean
  promptPreviewOpen: boolean
  memoryTableModalOpen: boolean
  turnNoteByConv: Record<string, string>
  memoryTableUndoByConv: Record<string, MemoryTableUndoEntry[]>
  memoryTableStatusByConv: Record<
    string,
    {
      busy: boolean
      message?: string
      error?: string
      failed?: boolean
      consecutiveFailures?: number
    }
  >
  subagentModal: {
    open: boolean
    parentConversationId: string | null
    forkedFromMessageId?: string
  }
  quickSwitcherOpen: boolean
  apiSetupModal: {
    open: boolean
    conversationId: string | null
    pendingText: string
    pendingAttachments: Attachment[]
    pendingTurnNote?: string
    clearComposerOnSuccess?: boolean
  }
  composerClearRequest: {
    id: string
    conversationId: string
    expectedText?: string
    expectedAttachmentIds?: string[]
  } | null
  artifact: ArtifactState
  quotedText: string | null
  quotedTextByConv: Record<string, string | null>
  composerInsertRequest: { id: string; text: string } | null

  settings: AppSettings
  providers: ProviderConfig[]
  presets: AssistantPreset[]
  snippets: SlashSnippet[]
  conversations: Conversation[]
  memories: MemoryEntry[]
  activeConversationId: string | null
  knowledgeBases: KnowledgeBase[]
  mcpServers: MCPServerConfig[]
  mcpStatuses: Record<string, MCPServerStatus>
  streamingByConv: Record<string, { requestId: string; messageId: string }>
  pendingApprovals: AgentApprovalRequest[]
  appUpdate: AppUpdateState

  bootstrap: () => Promise<void>
  checkForUpdates: (manual?: boolean) => Promise<AppUpdateState>
  downloadUpdate: () => Promise<AppUpdateState>
  installUpdate: () => Promise<{ ok: boolean; error?: string }>
  cancelUpdateDownload: () => Promise<void>
  setActiveTab: (tab: NavTab) => void
  setSettingsTab: (tab: SettingsTab) => void
  toggleSidebar: () => void
  setSidebarCollapsed: (collapsed: boolean) => void
  setWorkPanelOpen: (open: boolean) => void
  setPresetDrawerOpen: (open: boolean) => void
  setMemoryDrawerOpen: (open: boolean) => void
  setPromptPreviewOpen: (open: boolean) => void
  setMemoryTableModalOpen: (open: boolean) => void
  closeTopOverlay: () => boolean
  setTurnNote: (conversationId: string, note: string) => void
  openSubagentModal: (parentConversationId: string, forkedFromMessageId?: string) => void
  closeSubagentModal: () => void
  setQuickSwitcherOpen: (open: boolean) => void
  openApiSetupModal: (opts: {
    conversationId: string | null
    pendingText?: string
    pendingAttachments?: Attachment[]
    pendingTurnNote?: string
    clearComposerOnSuccess?: boolean
  }) => void
  closeApiSetupModal: () => void
  requestComposerClear: (
    conversationId: string,
    expectedText?: string,
    expectedAttachmentIds?: string[]
  ) => void
  clearComposerClearRequest: () => void
  openArtifact: (title: string, language: string, code: string) => void
  closeArtifact: () => void
  setQuotedText: (text: string | null, conversationId?: string) => void
  requestComposerInsert: (text: string) => void
  clearComposerInsert: () => void

  updateSettings: (patch: Partial<AppSettings>) => Promise<void>
  upsertProvider: (provider: ProviderConfig) => Promise<void>
  deleteProvider: (id: string) => Promise<void>
  testProvider: (
    provider: ProviderConfig
  ) => Promise<{ ok: boolean; latencyMs: number; message: string; models?: ModelInfo[] }>
  fetchModels: (provider: ProviderConfig) => Promise<ModelInfo[]>

  upsertPreset: (preset: AssistantPreset) => Promise<void>
  deletePreset: (id: string) => Promise<void>
  togglePinPreset: (id: string) => Promise<void>
  applyPresetToConversation: (
    conversationId: string,
    preset: AssistantPreset,
    mode?: 'all' | 'prompt-only'
  ) => Promise<void>
  saveConversationAsPreset: (
    conversationId: string,
    meta: {
      name: string
      icon?: string
      category?: string
      description?: string
      firstMessage?: string
    }
  ) => Promise<AssistantPreset | null>
  updatePresetFromConversation: (
    conversationId: string,
    presetId: string
  ) => Promise<AssistantPreset | null>
  upsertSnippet: (snippet: SlashSnippet) => Promise<void>
  deleteSnippet: (id: string) => Promise<void>

  createConversation: (opts?: {
    preset?: AssistantPreset
    title?: string
    providerId?: string
    modelId?: string
  }) => Promise<Conversation>
  selectConversation: (id: string) => void
  deleteConversation: (id: string) => Promise<void>
  renameConversation: (id: string, title: string) => Promise<void>
  togglePinConversation: (id: string) => Promise<void>
  updateConversationSettings: (id: string, patch: Partial<ConversationSettings>) => Promise<void>
  setConversationAutoApprove: (id: string, approved: boolean) => Promise<boolean>
  setConversationModel: (id: string, providerId: string, modelId: string) => Promise<void>

  upsertMemory: (entry: MemoryEntry) => Promise<void>
  addMemoriesBatch: (entries: MemoryEntry[]) => Promise<void>
  deleteMemory: (id: string) => Promise<void>
  toggleMemoryEnabled: (id: string) => Promise<void>
  toggleMemoryPinned: (id: string) => Promise<void>
  extractMemoryCandidatesFromConversation: (
    conversationId: string,
    scope?: 'global' | 'conversation'
  ) => Promise<MemoryEntry[]>
  extractMemoriesFromConversation: (conversationId: string) => Promise<MemoryEntry[]>
  updateConversationMemoryTables: (
    conversationId: string,
    tables: MemoryTable[],
    opts?: {
      pushUndo?: boolean
      nextCursorMsgId?: string
      undoKind?: 'ai' | 'manual'
      undoLabel?: string
    }
  ) => Promise<void>
  undoConversationMemoryTables: (conversationId: string) => Promise<boolean>
  generateMemoryTableDiffOps: (
    conversationId: string,
    opts?: { fullRescan?: boolean }
  ) => Promise<{
    ops: MemoryTableDiffOp[]
    latestMsgId?: string
    hasMore: boolean
    remainingCount: number
  }>
  applyMemoryTableOps: (
    conversationId: string,
    ops: MemoryTableDiffOp[],
    nextCursorMsgId?: string
  ) => Promise<void>
  generateAiBeautifyCss: (description: string) => Promise<{ css: string; summary?: string }>

  spawnSubagent: (opts: {
    parentConversationId: string
    title: string
    goal?: string
    mode: SubagentContextMode
    forkedFromMessageId?: string
    providerId?: string
    modelId?: string
    initialPrompt?: string
  }) => Promise<Conversation>
  handoffSubagentToParent: (opts: {
    subagentId: string
    mode: 'raw' | 'ai-summary'
    customContent?: string
    alsoSaveMemory?: boolean
  }) => Promise<{ ok: boolean; summary: string }>

  sendMessage: (
    conversationId: string,
    text: string,
    attachments?: Attachment[],
    opts?: { turnNote?: string; clearComposerOnSuccess?: boolean }
  ) => Promise<SendMessageResult>
  compactConversationHistory: (
    conversationId: string
  ) => Promise<{ compactedCount: number; summary: string }>
  stopStreaming: (conversationId: string) => Promise<void>
  regenerateMessage: (
    conversationId: string,
    assistantMessageId: string,
    overrideModel?: { providerId: string; modelId: string }
  ) => Promise<void>
  editAndResendMessage: (
    conversationId: string,
    userMessageId: string,
    newContent: string
  ) => Promise<void>
  switchMessageVariant: (conversationId: string, messageId: string, index: number) => Promise<void>
  deleteMessage: (conversationId: string, messageId: string) => Promise<void>

  createKnowledgeBase: (input: {
    name: string
    description: string
    chunkSize?: number
    chunkOverlap?: number
    embeddingProviderId?: string
    embeddingModelId?: string
  }) => Promise<KnowledgeBase>
  updateKnowledgeBase: (kb: KnowledgeBase) => Promise<void>
  deleteKnowledgeBase: (id: string) => Promise<void>
  addFileToKB: (kbId: string) => Promise<void>
  addUrlToKB: (kbId: string, url: string) => Promise<void>
  addTextToKB: (kbId: string, title: string, content: string) => Promise<void>
  removeDocFromKB: (kbId: string, docId: string) => Promise<void>

  upsertMCPServer: (server: MCPServerConfig) => Promise<void>
  deleteMCPServer: (id: string) => Promise<void>
  connectMCPServer: (server: MCPServerConfig) => Promise<MCPServerStatus>
  disconnectMCPServer: (id: string) => Promise<void>
  refreshMCPStatuses: () => Promise<void>

  resolveApproval: (approvalId: string, approved: boolean) => Promise<void>
  importBackup: () => Promise<AppStateSnapshot | null>
  restoreWebDAV: (config: NonNullable<AppSettings['webdav']>) => Promise<AppStateSnapshot>
  applySnapshot: (snapshot: AppStateSnapshot) => Promise<void>
}

export const useAppStore = create<AppStore>((set, get) => ({
  initialized: false,
  activeTab: 'chat',
  settingsTab: 'providers',
  sidebarCollapsed: false,
  workPanelOpen: false,
  presetDrawerOpen: false,
  memoryDrawerOpen: false,
  promptPreviewOpen: false,
  memoryTableModalOpen: false,
  turnNoteByConv: {},
  memoryTableUndoByConv: {},
  memoryTableStatusByConv: {},
  subagentModal: { open: false, parentConversationId: null },
  quickSwitcherOpen: false,
  apiSetupModal: {
    open: false,
    conversationId: null,
    pendingText: '',
    pendingAttachments: []
  },
  composerClearRequest: null,
  artifact: { open: false, title: '', language: 'html', code: '' },
  quotedText: null,
  quotedTextByConv: {},
  composerInsertRequest: null,

  settings: DEFAULT_APP_SETTINGS,
  providers: [],
  presets: [],
  snippets: [],
  conversations: [],
  memories: [],
  activeConversationId: null,
  knowledgeBases: [],
  mcpServers: [],
  mcpStatuses: {},
  streamingByConv: {},
  pendingApprovals: [],
  appUpdate: { stage: 'idle', currentVersion: '1.0.0' },

  bootstrap: async () => {
    if (get().initialized) return
    if (bootstrapPromise) return bootstrapPromise

    bootstrapPromise = (async () => {
      const bridge = getBridge()
      const snap = await bridge.getBootstrap()
      const upgraded = upgradeBuiltinProviderModels(snap.providers ?? [])
      const effectiveProviders = upgraded.providers
      let effectiveSettings = snap.settings
      if (upgraded.changed) {
        await bridge.saveProviders(effectiveProviders).catch(() => {})
        const defProv = effectiveProviders.find((p) => p.id === snap.settings.defaultProviderId)
        if (
          defProv &&
          defProv.models.length > 0 &&
          !defProv.models.some((m) => m.id === snap.settings.defaultModelId)
        ) {
          effectiveSettings = { ...snap.settings, defaultModelId: defProv.models[0].id }
          await bridge.saveSettings(effectiveSettings).catch(() => {})
        }
      }
      let conversations = snap.conversations ?? []
      if (conversations.length === 0) {
        const def = getActiveModel(effectiveProviders, effectiveSettings)
        const initialConv: Conversation = {
          id: uid(),
          title: '新对话',
          providerId: def.provider?.id,
          modelId: def.modelId,
          settings: {
            temperature: 0.7,
            contextMessages: 16,
            enableThinking: true,
            enableSearch: false,
            kbIds: [],
            mcpServerIds: []
          },
          messages: [],
          createdAt: Date.now(),
          updatedAt: Date.now()
        }
        conversations = [initialConv]
        await enqueueSaveConversations(conversations)
      }

      const statuses = await bridge.getMCPStatuses().catch(() => [])
      const statusMap: Record<string, MCPServerStatus> = {}
      for (const s of statuses) statusMap[s.id] = s

      const flushPendingStreamChunks = (onlyRequestId?: string) => {
        if (pendingStreamChunks.size === 0) return
        const entries: Array<[string, PendingStreamChunk]> = []
        if (onlyRequestId) {
          const item = pendingStreamChunks.get(onlyRequestId)
          if (!item) return
          entries.push([onlyRequestId, item])
          pendingStreamChunks.delete(onlyRequestId)
          if (pendingStreamChunks.size === 0 && streamFlushTimer !== null) {
            clearTimeout(streamFlushTimer)
            streamFlushTimer = null
          }
        } else {
          for (const [reqId, item] of pendingStreamChunks.entries()) {
            entries.push([reqId, item])
          }
          pendingStreamChunks.clear()
          if (streamFlushTimer !== null) {
            clearTimeout(streamFlushTimer)
            streamFlushTimer = null
          }
        }

        const byConv = new Map<string, PendingStreamChunk[]>()
        for (const [, chunk] of entries) {
          if (!chunk.delta && !chunk.reasoning) continue
          const arr = byConv.get(chunk.conversationId) ?? []
          arr.push(chunk)
          byConv.set(chunk.conversationId, arr)
        }
        if (byConv.size === 0) return

        const now = Date.now()
        set((state) => {
          let changed = false
          const convs = state.conversations.map((c) => {
            const chunks = byConv.get(c.id)
            if (!chunks) return c
            changed = true
            let msgs = c.messages
            for (const chunk of chunks) {
              const mIdx = msgs.findIndex((m) => m.id === chunk.messageId)
              if (mIdx < 0) continue
              const m = msgs[mIdx]
              const updated = { ...m }
              const variants = [...(updated.variants ?? [])]
              const targetVar = variants[chunk.variantIndex] ?? {
                content: updated.content || '',
                reasoning: updated.reasoning,
                reasoningDurationMs: updated.reasoningDurationMs,
                durationMs: updated.durationMs,
                firstTokenMs: updated.firstTokenMs,
                toolCalls: updated.toolCalls,
                searchCitations: updated.searchCitations,
                kbCitations: updated.kbCitations,
                modelId: updated.modelId,
                providerId: updated.providerId,
                createdAt: updated.createdAt,
                error: updated.error
              }
              const nextVar = { ...targetVar }
              if (chunk.delta) nextVar.content = (nextVar.content || '') + chunk.delta
              if (chunk.reasoning) nextVar.reasoning = (nextVar.reasoning || '') + chunk.reasoning
              if (variants.length > 0) {
                variants[chunk.variantIndex] = nextVar
                updated.variants = variants
              }
              const viewingIdx = updated.activeVariantIndex ?? variants.length - 1
              if (viewingIdx === chunk.variantIndex || variants.length === 0) {
                updated.content = nextVar.content
                updated.reasoning = nextVar.reasoning
              }
              if (msgs === c.messages) msgs = [...c.messages]
              msgs[mIdx] = updated
            }
            return { ...c, messages: msgs, updatedAt: now }
          })
          return changed ? { conversations: convs } : state
        })
      }

      const scheduleStreamFlush = () => {
        if (streamFlushTimer !== null) return
        streamFlushTimer = window.setTimeout(() => {
          streamFlushTimer = null
          flushPendingStreamChunks()
        }, 40)
      }

      const runBackgroundMemoryTableUpdate = (conversationId: string, epochAtStart: number) => {
        const latestState = get()
        const targetConv = latestState.conversations.find((c) => c.id === conversationId)
        const hasEnabledTables = Boolean(
          targetConv?.memoryTables?.some((t) => t.enabled && t.columns.length > 0)
        )
        const lastAssistant = targetConv
          ? [...targetConv.messages].reverse().find((m) => m.role === 'assistant')
          : undefined
        if (
          !latestState.settings.memoryTableAutoUpdate ||
          !targetConv ||
          !hasEnabledTables ||
          memoryTableInFlight.has(conversationId) ||
          !lastAssistant ||
          lastAssistant.error ||
          lastAssistant.content.trim().length === 0
        ) {
          return
        }

        const interval = Math.max(1, Math.round(latestState.settings.memoryTableUpdateInterval ?? 3))
        const turnsSince = countCompletedTurnsSinceCursor(
          targetConv.messages,
          targetConv.memoryTableCursorMsgId
        )
        const backoff = memoryTableBackoffByConv.get(conversationId)
        const requiredTurns = backoff ? Math.max(interval, backoff.nextRetryTurnCount) : interval
        if (turnsSince < requiredTurns) return

        memoryTableInFlight.add(conversationId)
        set((s) => ({
          memoryTableStatusByConv: {
            ...s.memoryTableStatusByConv,
            [conversationId]: { busy: true, message: '后台更新记忆表中...' }
          }
        }))

        void (async () => {
          const state = get()
          const conv = state.conversations.find((c) => c.id === conversationId)
          if (!conv) return
          const enabledTables = (conv.memoryTables ?? []).filter((t) => t.enabled && t.columns.length > 0)
          if (enabledTables.length === 0 || conv.messages.length === 0) return

          const overridePid = state.settings.memoryTableProviderId
          const overrideMid = state.settings.memoryTableModelId
          const resolved =
            overridePid && overrideMid
              ? getActiveModel(state.providers, state.settings, conv, {
                  providerId: overridePid,
                  modelId: overrideMid
                })
              : getActiveModel(state.providers, state.settings, conv)
          if (!resolved.provider || !resolved.modelId) {
            throw new Error('没有可用的模型服务商来更新记忆表')
          }

          const promptPack = buildMemoryTableUpdatePrompt(
            enabledTables,
            conv.messages,
            conv.memoryTableCursorMsgId
          )
          if (
            conv.memoryTableCursorMsgId &&
            promptPack.latestMsgId === conv.memoryTableCursorMsgId
          ) {
            return {
              ops: [] as MemoryTableDiffOp[],
              latestMsgId: promptPack.latestMsgId,
              hasMore: promptPack.hasMore,
              remainingCount: promptPack.remainingCount
            }
          }

          const rawOutput = await new Promise<string>((resolve, reject) => {
            const requestId = uid()
            const target: OneShotStreamTarget = {
              kind: 'oneshot',
              conversationId,
              buffer: '',
              resolve: (text) => {
                if (target.timer !== undefined) clearTimeout(target.timer)
                resolve(text)
              },
              reject: (err) => {
                if (target.timer !== undefined) clearTimeout(target.timer)
                reject(err)
              }
            }
            target.timer = window.setTimeout(() => {
              if (streamTargets.has(requestId)) {
                streamTargets.delete(requestId)
                void getBridge().abortChatStream(requestId).catch(() => {})
                reject(new Error('记忆表更新超时'))
              }
            }, 60000)

            streamTargets.set(requestId, target)

            getBridge()
              .startChatStream({
                requestId,
                conversationId,
                provider: resolved.provider!,
                modelId: resolved.modelId,
                messages: [
                  {
                    id: uid(),
                    role: 'user',
                    content: promptPack.userPrompt,
                    createdAt: Date.now()
                  }
                ],
                settings: {
                  systemPrompt: promptPack.systemPrompt,
                  disableGlobalMemory: true,
                  temperature: 0.1,
                  maxTokens: 1500,
                  enableThinking: false,
                  enableSearch: false
                },
                disableLocalMemory: true,
                webSearchConfig: state.settings.webSearch
              })
              .catch((err) => {
                if (target.timer !== undefined) clearTimeout(target.timer)
                streamTargets.delete(requestId)
                reject(err instanceof Error ? err : new Error(String(err)))
              })
          })

          const ops = parseMemoryTableDiffOps(rawOutput, enabledTables, promptPack.aliasMap)
          return {
            ops,
            latestMsgId: promptPack.latestMsgId,
            hasMore: promptPack.hasMore,
            remainingCount: promptPack.remainingCount
          }
        })()
          .then(async (res) => {
            if (storeEpoch !== epochAtStart) return
            if (!res) {
              set((s) => {
                const prev = s.memoryTableStatusByConv[conversationId]
                if (!prev?.busy) return s
                return {
                  memoryTableStatusByConv: {
                    ...s.memoryTableStatusByConv,
                    [conversationId]: { ...prev, busy: false, message: undefined }
                  }
                }
              })
              return
            }
            const cur = get().conversations.find((c) => c.id === conversationId)
            if (!cur) {
              set((s) => {
                const prev = s.memoryTableStatusByConv[conversationId]
                if (!prev?.busy) return s
                return {
                  memoryTableStatusByConv: {
                    ...s.memoryTableStatusByConv,
                    [conversationId]: { ...prev, busy: false, message: undefined }
                  }
                }
              })
              return
            }

            memoryTableBackoffByConv.delete(conversationId)
            const moreTip = res.hasMore ? `（尚有 ${res.remainingCount} 条待后续处理）` : ''
            if (res.ops.length > 0) {
              await get().applyMemoryTableOps(conversationId, res.ops, res.latestMsgId)
              if (storeEpoch !== epochAtStart || !get().conversations.some((c) => c.id === conversationId)) {
                return
              }
              set((s) => ({
                memoryTableStatusByConv: {
                  ...s.memoryTableStatusByConv,
                  [conversationId]: {
                    busy: false,
                    failed: false,
                    consecutiveFailures: 0,
                    message: `已自动更新 ${res.ops.length} 项变更（可撤销）${moreTip}`
                  }
                }
              }))
            } else {
              if (res.latestMsgId && cur.memoryTables) {
                await get().updateConversationMemoryTables(conversationId, cur.memoryTables, {
                  pushUndo: false,
                  nextCursorMsgId: res.latestMsgId
                })
              }
              if (storeEpoch !== epochAtStart || !get().conversations.some((c) => c.id === conversationId)) {
                return
              }
              set((s) => ({
                memoryTableStatusByConv: {
                  ...s.memoryTableStatusByConv,
                  [conversationId]: {
                    busy: false,
                    failed: false,
                    consecutiveFailures: 0,
                    ...(res.hasMore ? { message: `本批无变更${moreTip}` } : {})
                  }
                }
              }))
            }
          })
          .catch((err) => {
            if (storeEpoch !== epochAtStart || !get().conversations.some((c) => c.id === conversationId)) {
              return
            }
            const curConv = get().conversations.find((c) => c.id === conversationId)
            const curTurns = curConv
              ? countCompletedTurnsSinceCursor(curConv.messages, curConv.memoryTableCursorMsgId)
              : turnsSince
            const prevFailures = memoryTableBackoffByConv.get(conversationId)?.consecutiveFailures ?? 0
            const nextFailures = prevFailures + 1
            const delayTurns = Math.min(8, Math.pow(2, nextFailures - 1)) // 1 -> 2 -> 4 -> 8
            memoryTableBackoffByConv.set(conversationId, {
              consecutiveFailures: nextFailures,
              nextRetryTurnCount: curTurns + delayTurns
            })
            const msg = formatStreamError(err instanceof Error ? err.message : String(err))
            set((s) => ({
              memoryTableStatusByConv: {
                ...s.memoryTableStatusByConv,
                [conversationId]: {
                  busy: false,
                  failed: true,
                  consecutiveFailures: nextFailures,
                  error: `自动更新记忆表失败（已退避 ${delayTurns} 轮后重试）：${msg}`
                }
              }
            }))
          })
          .finally(() => {
            if (storeEpoch === epochAtStart) {
              memoryTableInFlight.delete(conversationId)
              set((s) => {
                const prev = s.memoryTableStatusByConv[conversationId]
                if (!prev?.busy) return s
                return {
                  memoryTableStatusByConv: {
                    ...s.memoryTableStatusByConv,
                    [conversationId]: { ...prev, busy: false }
                  }
                }
              })
            }
          })
      }

      if (streamUnsubscribe) streamUnsubscribe()
      streamUnsubscribe = bridge.onChatStreamEvent((ev: ChatStreamEvent) => {
        const target = streamTargets.get(ev.requestId)
        if (!target) return

        if (target.kind === 'chat') {
          const { conversationId, messageId, variantIndex } = target
          if (ev.type === 'delta' || ev.type === 'reasoning') {
            let pending = pendingStreamChunks.get(ev.requestId)
            if (!pending) {
              pending = { conversationId, messageId, variantIndex, delta: '', reasoning: '' }
              pendingStreamChunks.set(ev.requestId, pending)
            }
            if (ev.type === 'delta') pending.delta += ev.text
            else pending.reasoning += ev.text
            scheduleStreamFlush()
            return
          }

          // Flush buffered text immediately before tool calls / citations / done / error
          flushPendingStreamChunks(ev.requestId)

          const formattedErr = ev.type === 'error' ? formatStreamError(ev.error) : undefined
          set((state) => {
            const convs = state.conversations.map((c) => {
              if (c.id !== conversationId) return c
              const msgs = c.messages.map((m) => {
                if (m.id !== messageId) return m
                const updated = { ...m }
                const variants = [...(updated.variants ?? [])]
                const targetVar = variants[variantIndex] ?? {
                  content: updated.content || '',
                  reasoning: updated.reasoning,
                  reasoningDurationMs: updated.reasoningDurationMs,
                  durationMs: updated.durationMs,
                  firstTokenMs: updated.firstTokenMs,
                  toolCalls: updated.toolCalls,
                  searchCitations: updated.searchCitations,
                  kbCitations: updated.kbCitations,
                  modelId: updated.modelId,
                  providerId: updated.providerId,
                  createdAt: updated.createdAt,
                  error: updated.error
                }

                const nextVar = { ...targetVar }
                if (ev.type === 'tool-call') {
                  const list = [...(nextVar.toolCalls ?? [])]
                  const idx = list.findIndex((t) => t.id === ev.toolCall.id)
                  if (idx >= 0) list[idx] = ev.toolCall
                  else list.push(ev.toolCall)
                  nextVar.toolCalls = list
                } else if (ev.type === 'citations') {
                  if (ev.searchCitations) nextVar.searchCitations = ev.searchCitations
                  if (ev.kbCitations) nextVar.kbCitations = ev.kbCitations
                } else if (ev.type === 'done') {
                  nextVar.reasoningDurationMs = ev.reasoningDurationMs
                  nextVar.durationMs = ev.durationMs
                  nextVar.firstTokenMs = ev.firstTokenMs
                  nextVar.toolCalls = finalizeRunningToolCalls(nextVar.toolCalls, '未完成')
                } else if (ev.type === 'error') {
                  nextVar.error = formattedErr
                  nextVar.toolCalls = finalizeRunningToolCalls(
                    nextVar.toolCalls,
                    formattedErr || '未完成'
                  )
                }

                if (variants.length > 0) {
                  variants[variantIndex] = nextVar
                  updated.variants = variants
                }

                // Only mirror to top-level message fields if user is still viewing this variant
                const viewingIdx = updated.activeVariantIndex ?? variants.length - 1
                if (viewingIdx === variantIndex || variants.length === 0) {
                  updated.content = nextVar.content
                  updated.reasoning = nextVar.reasoning
                  updated.reasoningDurationMs = nextVar.reasoningDurationMs
                  updated.durationMs = nextVar.durationMs
                  updated.firstTokenMs = nextVar.firstTokenMs
                  updated.toolCalls = nextVar.toolCalls
                  updated.searchCitations = nextVar.searchCitations
                  updated.kbCitations = nextVar.kbCitations
                  updated.error = nextVar.error
                }
                return updated
              })
              return { ...c, messages: msgs, updatedAt: Date.now() }
            })

            const nextStreaming = { ...state.streamingByConv }
            const nextApprovals =
              ev.type === 'done' || ev.type === 'error'
                ? state.pendingApprovals.filter((a) => a.requestId !== ev.requestId)
                : state.pendingApprovals
            if (
              (ev.type === 'done' || ev.type === 'error') &&
              nextStreaming[conversationId]?.requestId === ev.requestId
            ) {
              delete nextStreaming[conversationId]
            }
            return {
              conversations: convs,
              streamingByConv: nextStreaming,
              pendingApprovals: nextApprovals
            }
          })

          if (ev.type === 'done' || ev.type === 'error') {
            streamTargets.delete(ev.requestId)
            const autoTitleMeta = autoTitleTargets.get(ev.requestId)
            autoTitleTargets.delete(ev.requestId)
            const epochAtDone = storeEpoch
            void enqueueSaveConversations(get().conversations).catch(() => {})

            if (ev.type === 'done') {
              runBackgroundMemoryTableUpdate(conversationId, epochAtDone)
            }

            if (ev.type === 'done' && autoTitleMeta && get().settings.autoGenerateTitle !== false) {
              const latestState = get()
              const targetConv = latestState.conversations.find(
                (c) => c.id === autoTitleMeta.conversationId
              )
              const firstUser = targetConv?.messages.find((m) => m.role === 'user')
              const firstAssistant = targetConv?.messages.find((m) => m.role === 'assistant')
              if (
                targetConv &&
                targetConv.title === autoTitleMeta.expectedTitle &&
                firstUser &&
                firstAssistant &&
                !firstAssistant.error &&
                firstAssistant.content.trim().length >= 8
              ) {
                const resolved = getActiveModel(
                  latestState.providers,
                  latestState.settings,
                  targetConv
                )
                if (resolved.provider && resolved.modelId) {
                  const titleReqId = uid()
                  const userSnippet = firstUser.content.replace(/\s+/g, ' ').trim().slice(0, 600)
                  const assistantSnippet = firstAssistant.content
                    .replace(/\s+/g, ' ')
                    .trim()
                    .slice(0, 600)

                  void new Promise<string>((resolve, reject) => {
                    const oneShot: OneShotStreamTarget = {
                      kind: 'oneshot',
                      conversationId: targetConv.id,
                      buffer: '',
                      resolve: (txt) => {
                        if (oneShot.timer !== undefined) clearTimeout(oneShot.timer)
                        resolve(txt)
                      },
                      reject: (err) => {
                        if (oneShot.timer !== undefined) clearTimeout(oneShot.timer)
                        reject(err)
                      }
                    }
                    oneShot.timer = window.setTimeout(() => {
                      if (streamTargets.has(titleReqId)) {
                        streamTargets.delete(titleReqId)
                        void getBridge().abortChatStream(titleReqId).catch(() => {})
                        reject(new Error('title timeout'))
                      }
                    }, 15000)

                    streamTargets.set(titleReqId, oneShot)

                    getBridge()
                      .startChatStream({
                        requestId: titleReqId,
                        conversationId: targetConv.id,
                        provider: resolved.provider!,
                        modelId: resolved.modelId,
                        messages: [
                          {
                            id: uid(),
                            role: 'user',
                            content: `请根据下面这段首轮对话，起一个简洁准确的标题（使用与对话相同的语言，4~14个字，不要加引号、书名号或句号等标点，只输出标题本身）：\n\n用户: ${userSnippet}\n助手: ${assistantSnippet}`,
                            createdAt: Date.now()
                          }
                        ],
                        settings: {
                          systemPrompt: '你是标题提炼器，只返回一行精简标题。',
                          disableGlobalMemory: true,
                          temperature: 0.2,
                          maxTokens: 48,
                          enableThinking: false,
                          enableSearch: false
                        },
                        disableLocalMemory: true,
                        webSearchConfig: latestState.settings.webSearch
                      })
                      .catch((err) => {
                        if (oneShot.timer !== undefined) clearTimeout(oneShot.timer)
                        streamTargets.delete(titleReqId)
                        reject(err)
                      })
                  })
                    .then((rawTitle) => {
                      if (storeEpoch !== epochAtDone) return
                      const cleanTitle = rawTitle
                        .replace(/<think>[\s\S]*?<\/think>/gi, '')
                        .split(/\r?\n/)[0]
                        .replace(/^["'《「【#*\s]+|["'》」】。.!！?？\s]+$/g, '')
                        .trim()
                        .slice(0, 28)
                      if (!cleanTitle) return
                      const cur = get().conversations.find((c) => c.id === autoTitleMeta.conversationId)
                      if (cur && cur.title === autoTitleMeta.expectedTitle) {
                        void get().renameConversation(cur.id, cleanTitle)
                      }
                    })
                    .catch(() => {
                      // Keep initial fallback title silently
                    })
                }
              }
            }
          }
        } else {
          if (ev.type === 'delta') {
            target.buffer += ev.text
          } else if (ev.type === 'done') {
            if (target.timer !== undefined) clearTimeout(target.timer)
            streamTargets.delete(ev.requestId)
            target.resolve(target.buffer)
          } else if (ev.type === 'error') {
            if (target.timer !== undefined) clearTimeout(target.timer)
            streamTargets.delete(ev.requestId)
            target.reject(new Error(formatStreamError(ev.error)))
          }
        }
      })

      if (approvalUnsubscribe) approvalUnsubscribe()
      approvalUnsubscribe = bridge.onAgentApprovalRequest((req) => {
        set((state) => ({ pendingApprovals: [...state.pendingApprovals, req] }))
      })

      if (mcpStatusUnsubscribe) mcpStatusUnsubscribe()
      mcpStatusUnsubscribe = bridge.onMCPStatusChange((latestStatuses) => {
        const map: Record<string, MCPServerStatus> = {}
        for (const st of latestStatuses) map[st.id] = st
        set({ mcpStatuses: map })
      })

      if (updateUnsubscribe) updateUnsubscribe()
      updateUnsubscribe = bridge.onAppUpdateState((nextUpdate) => {
        set({ appUpdate: nextUpdate })
      })
      const initialUpdateState = await bridge
        .getUpdateState()
        .catch((): AppUpdateState => ({ stage: 'idle', currentVersion: '1.0.0' }))

      set({
        initialized: true,
        settings: effectiveSettings,
        providers: effectiveProviders,
        presets: snap.presets,
        snippets: snap.snippets,
        conversations,
        memories: snap.memories ?? [],
        activeConversationId: conversations[0]?.id ?? null,
        knowledgeBases: snap.knowledgeBases ?? [],
        mcpServers: snap.mcpServers ?? [],
        mcpStatuses: statusMap,
        appUpdate: initialUpdateState
      })
    })().finally(() => {
      bootstrapPromise = null
    })

    return bootstrapPromise
  },

  checkForUpdates: async (manual = true) => {
    const res = await getBridge().checkForUpdates(manual)
    set({ appUpdate: res })
    return res
  },

  downloadUpdate: async () => {
    const res = await getBridge().downloadUpdate()
    set({ appUpdate: res })
    return res
  },

  installUpdate: async () => getBridge().installUpdate(),

  cancelUpdateDownload: async () => {
    await getBridge().cancelUpdateDownload()
    const st = await getBridge().getUpdateState().catch(() => get().appUpdate)
    set({ appUpdate: st })
  },

  setActiveTab: (activeTab) => set({ activeTab }),
  setSettingsTab: (settingsTab) => set({ settingsTab }),
  toggleSidebar: () => set((s) => ({ sidebarCollapsed: !s.sidebarCollapsed })),
  setSidebarCollapsed: (sidebarCollapsed) => set({ sidebarCollapsed }),
  setWorkPanelOpen: (workPanelOpen) =>
    set((s) => ({
      workPanelOpen,
      ...(workPanelOpen
        ? {
            presetDrawerOpen: false,
            memoryDrawerOpen: false,
            artifact: { ...s.artifact, open: false }
          }
        : {})
    })),
  setPresetDrawerOpen: (presetDrawerOpen) =>
    set((s) => ({
      presetDrawerOpen,
      ...(presetDrawerOpen
        ? {
            memoryDrawerOpen: false,
            workPanelOpen: false,
            artifact: { ...s.artifact, open: false }
          }
        : {})
    })),
  setMemoryDrawerOpen: (memoryDrawerOpen) =>
    set((s) => ({
      memoryDrawerOpen,
      ...(memoryDrawerOpen
        ? {
            presetDrawerOpen: false,
            workPanelOpen: false,
            artifact: { ...s.artifact, open: false }
          }
        : {})
    })),
  setPromptPreviewOpen: (promptPreviewOpen) => set({ promptPreviewOpen }),
  setMemoryTableModalOpen: (memoryTableModalOpen) => set({ memoryTableModalOpen }),
  closeTopOverlay: () => {
    const store = get()
    if (store.apiSetupModal.open) {
      store.closeApiSetupModal()
      return true
    }
    if (store.quickSwitcherOpen) {
      store.setQuickSwitcherOpen(false)
      return true
    }
    if (store.memoryTableModalOpen) {
      store.setMemoryTableModalOpen(false)
      return true
    }
    if (store.promptPreviewOpen) {
      store.setPromptPreviewOpen(false)
      return true
    }
    if (store.subagentModal.open) {
      store.closeSubagentModal()
      return true
    }
    if (typeof window !== 'undefined' && window.innerWidth < 768 && !store.sidebarCollapsed) {
      store.setSidebarCollapsed(true)
      return true
    }
    if (store.presetDrawerOpen) {
      store.setPresetDrawerOpen(false)
      return true
    }
    if (store.memoryDrawerOpen) {
      store.setMemoryDrawerOpen(false)
      return true
    }
    if (store.workPanelOpen) {
      store.setWorkPanelOpen(false)
      return true
    }
    if (store.artifact.open) {
      store.closeArtifact()
      return true
    }
    return false
  },
  setTurnNote: (conversationId, note) =>
    set((s) => {
      const next = { ...s.turnNoteByConv }
      if (note.trim()) next[conversationId] = note
      else delete next[conversationId]
      return { turnNoteByConv: next }
    }),
  openSubagentModal: (parentConversationId, forkedFromMessageId) =>
    set({ subagentModal: { open: true, parentConversationId, forkedFromMessageId } }),
  closeSubagentModal: () =>
    set({ subagentModal: { open: false, parentConversationId: null, forkedFromMessageId: undefined } }),
  setQuickSwitcherOpen: (quickSwitcherOpen) => set({ quickSwitcherOpen }),
  openApiSetupModal: (opts) =>
    set({
      apiSetupModal: {
        open: true,
        conversationId: opts.conversationId,
        pendingText: opts.pendingText ?? '',
        pendingAttachments: opts.pendingAttachments ?? [],
        pendingTurnNote: opts.pendingTurnNote,
        clearComposerOnSuccess: opts.clearComposerOnSuccess
      }
    }),
  closeApiSetupModal: () =>
    set({
      apiSetupModal: {
        open: false,
        conversationId: null,
        pendingText: '',
        pendingAttachments: [],
        pendingTurnNote: undefined,
        clearComposerOnSuccess: undefined
      }
    }),
  requestComposerClear: (conversationId, expectedText, expectedAttachmentIds) =>
    set({
      composerClearRequest: {
        id: uid(),
        conversationId,
        expectedText,
        expectedAttachmentIds
      }
    }),
  clearComposerClearRequest: () => set({ composerClearRequest: null }),
  openArtifact: (title, language, code) =>
    set({
      artifact: { open: true, title, language, code },
      presetDrawerOpen: false,
      memoryDrawerOpen: false,
      workPanelOpen: false
    }),
  closeArtifact: () => set((s) => ({ artifact: { ...s.artifact, open: false } })),
  setQuotedText: (quotedText, conversationId) =>
    set((s) => {
      const targetConvId = conversationId ?? s.activeConversationId
      const nextByConv = { ...s.quotedTextByConv }
      if (targetConvId) {
        if (quotedText) nextByConv[targetConvId] = quotedText
        else delete nextByConv[targetConvId]
      }
      const syncActive = !conversationId || conversationId === s.activeConversationId
      return {
        quotedTextByConv: nextByConv,
        ...(syncActive ? { quotedText } : {})
      }
    }),
  requestComposerInsert: (text) =>
    set({ composerInsertRequest: { id: uid(), text } }),
  clearComposerInsert: () => set({ composerInsertRequest: null }),

  updateSettings: async (patch) => {
    const epochAtCall = storeEpoch
    const mySeq = ++settingsSeq
    set((s) => ({ settings: { ...s.settings, ...patch } }))
    const run = async () => {
      if (storeEpoch !== epochAtCall) return
      const snapshot = { ...get().settings }
      const saved = await getBridge().saveSettings(snapshot)
      if (storeEpoch === epochAtCall && mySeq === settingsSeq) {
        set({ settings: saved })
      }
    }
    const task = saveSettingsQueue.catch(() => {}).then(run)
    saveSettingsQueue = task
    return task
  },

  upsertProvider: async (provider) => {
    const epochAtCall = storeEpoch
    const mySeq = ++providersSeq
    set((s) => {
      const list = [...s.providers]
      const idx = list.findIndex((p) => p.id === provider.id)
      if (idx >= 0) list[idx] = provider
      else list.push(provider)
      return { providers: list }
    })
    const run = async () => {
      if (storeEpoch !== epochAtCall) return
      const saved = await getBridge().saveProviders(get().providers)
      if (storeEpoch === epochAtCall && mySeq === providersSeq) {
        set({ providers: saved })
      }
    }
    const task = saveProvidersQueue.catch(() => {}).then(run)
    saveProvidersQueue = task
    return task
  },

  deleteProvider: async (id) => {
    const epochAtCall = storeEpoch
    const mySeq = ++providersSeq
    const hadDefault = get().settings.defaultProviderId === id
    const hadMemoryTableProvider = get().settings.memoryTableProviderId === id
    let nextDefault: ProviderConfig | undefined
    let remappedAnyConv = false
    set((s) => {
      const list = s.providers.filter((p) => p.id !== id)
      nextDefault = list.find((p) => p.enabled && p.models.length > 0) ?? list.find((p) => p.enabled)
      const convs = s.conversations.map((c) => {
        if (c.providerId !== id) return c
        remappedAnyConv = true
        return {
          ...c,
          providerId: nextDefault?.id || undefined,
          modelId: nextDefault?.models[0]?.id || '',
          updatedAt: Date.now()
        }
      })
      return {
        providers: list,
        ...(remappedAnyConv ? { conversations: convs } : {})
      }
    })
    const run = async () => {
      if (storeEpoch !== epochAtCall) return
      const saved = await getBridge().saveProviders(get().providers)
      if (storeEpoch === epochAtCall && mySeq === providersSeq) {
        set({ providers: saved })
      }
    }
    const task = saveProvidersQueue.catch(() => {}).then(run)
    saveProvidersQueue = task
    await task
    if (remappedAnyConv && storeEpoch === epochAtCall) {
      await enqueueSaveConversations(get().conversations)
    }
    if (storeEpoch === epochAtCall && (hadDefault || hadMemoryTableProvider)) {
      await get().updateSettings({
        ...(hadDefault
          ? {
              defaultProviderId: nextDefault?.id ?? '',
              defaultModelId: nextDefault?.models[0]?.id ?? ''
            }
          : {}),
        ...(hadMemoryTableProvider
          ? { memoryTableProviderId: undefined, memoryTableModelId: undefined }
          : {})
      })
    }
  },

  testProvider: async (provider) => getBridge().testProviderConnection(provider),

  fetchModels: async (provider) => {
    const models = await getBridge().fetchProviderModels(provider)
    const updated: ProviderConfig = { ...provider, models }
    await get().upsertProvider(updated)
    return models
  },

  upsertPreset: async (preset) => {
    const epochAtCall = storeEpoch
    const mySeq = ++presetsSeq
    set((s) => {
      const list = [...s.presets]
      const idx = list.findIndex((p) => p.id === preset.id)
      if (idx >= 0) list[idx] = preset
      else list.unshift(preset)
      return { presets: list }
    })
    const run = async () => {
      if (storeEpoch !== epochAtCall) return
      const saved = await getBridge().savePresets(get().presets)
      if (storeEpoch === epochAtCall && mySeq === presetsSeq) {
        set({ presets: saved })
      }
    }
    const task = savePresetsQueue.catch(() => {}).then(run)
    savePresetsQueue = task
    return task
  },

  deletePreset: async (id) => {
    const epochAtCall = storeEpoch
    const mySeq = ++presetsSeq
    set((s) => ({ presets: s.presets.filter((p) => p.id !== id) }))
    const run = async () => {
      if (storeEpoch !== epochAtCall) return
      const saved = await getBridge().savePresets(get().presets)
      if (storeEpoch === epochAtCall && mySeq === presetsSeq) {
        set({ presets: saved })
      }
    }
    const task = savePresetsQueue.catch(() => {}).then(run)
    savePresetsQueue = task
    return task
  },

  togglePinPreset: async (id) => {
    const epochAtCall = storeEpoch
    const mySeq = ++presetsSeq
    set((s) => ({
      presets: s.presets.map((p) => (p.id === id ? { ...p, pinned: !p.pinned } : p))
    }))
    const run = async () => {
      if (storeEpoch !== epochAtCall) return
      const saved = await getBridge().savePresets(get().presets)
      if (storeEpoch === epochAtCall && mySeq === presetsSeq) {
        set({ presets: saved })
      }
    }
    const task = savePresetsQueue.catch(() => {}).then(run)
    savePresetsQueue = task
    return task
  },

  applyPresetToConversation: async (conversationId, preset, mode = 'all') => {
    const conv = get().conversations.find((c) => c.id === conversationId)
    if (!conv) return
    const nextSettings: ConversationSettings = {
      ...conv.settings,
      presetId: preset.id,
      systemPrompt: preset.systemPrompt,
      entries: cloneEntries(preset.entries),
      triggers: cloneTriggers(preset.triggers),
      quickReplies: preset.quickReplies ? [...preset.quickReplies] : undefined,
      customCss: preset.customCss,
      regexRules: cloneRegexRules(preset.regexRules)
    }
    if (mode === 'all') {
      if (preset.temperature !== undefined) nextSettings.temperature = preset.temperature
      if (preset.topP !== undefined) nextSettings.topP = preset.topP
      if (preset.maxTokens !== undefined) nextSettings.maxTokens = preset.maxTokens
      if (preset.contextMessages !== undefined) nextSettings.contextMessages = preset.contextMessages
      if (preset.enableSearch !== undefined) nextSettings.enableSearch = preset.enableSearch
      if (preset.enableThinking !== undefined) nextSettings.enableThinking = preset.enableThinking
    }

    let nextMessages = conv.messages
    if (conv.messages.length === 0 && preset.firstMessage?.trim()) {
      nextMessages = [
        {
          id: uid(),
          role: 'assistant',
          content: applyPromptVariables(preset.firstMessage.trim(), detectDisplayOsName(), {
            model: conv.modelId,
            user: '用户',
            assistant: preset.name
          }),
          createdAt: Date.now()
        }
      ]
    }

    const resolved =
      mode === 'all' && preset.defaultProviderId && preset.defaultModelId
        ? getActiveModel(get().providers, get().settings, conv, {
            providerId: preset.defaultProviderId,
            modelId: preset.defaultModelId
          })
        : null

    const next = get().conversations.map((c) =>
      c.id === conversationId
        ? {
            ...c,
            ...(resolved?.provider ? { providerId: resolved.provider.id, modelId: resolved.modelId } : {}),
            settings: nextSettings,
            messages: nextMessages,
            updatedAt: Date.now()
          }
        : c
    )
    set({ conversations: next })
    await enqueueSaveConversations(next)
  },

  saveConversationAsPreset: async (conversationId, meta) => {
    const conv = get().conversations.find((c) => c.id === conversationId)
    if (!conv || !meta.name.trim()) return null
    const newPreset: AssistantPreset = {
      id: uid(),
      name: meta.name.trim(),
      icon: meta.icon?.trim() || '✨',
      category: meta.category?.trim() || '自定义',
      description: meta.description?.trim() || '',
      systemPrompt: conv.settings.systemPrompt ?? '',
      firstMessage: meta.firstMessage?.trim() || undefined,
      entries: cloneEntries(conv.settings.entries),
      triggers: cloneTriggers(conv.settings.triggers),
      quickReplies: conv.settings.quickReplies ? [...conv.settings.quickReplies] : undefined,
      customCss: conv.settings.customCss?.trim() || undefined,
      regexRules:
        conv.settings.regexRules && conv.settings.regexRules.length > 0
          ? cloneRegexRules(conv.settings.regexRules)
          : undefined,
      pinned: true,
      defaultProviderId: conv.providerId,
      defaultModelId: conv.modelId,
      temperature: conv.settings.temperature,
      topP: conv.settings.topP,
      maxTokens: conv.settings.maxTokens,
      contextMessages: conv.settings.contextMessages,
      enableSearch: conv.settings.enableSearch,
      enableThinking: conv.settings.enableThinking,
      isBuiltin: false,
      createdAt: Date.now()
    }
    await get().upsertPreset(newPreset)
    await get().updateConversationSettings(conversationId, { presetId: newPreset.id })
    return newPreset
  },

  updatePresetFromConversation: async (conversationId, presetId) => {
    const conv = get().conversations.find((c) => c.id === conversationId)
    const existing = get().presets.find((p) => p.id === presetId)
    if (!conv || !existing) return null
    const updated: AssistantPreset = {
      ...existing,
      systemPrompt: conv.settings.systemPrompt ?? '',
      entries: cloneEntries(conv.settings.entries),
      triggers: cloneTriggers(conv.settings.triggers),
      quickReplies: conv.settings.quickReplies ? [...conv.settings.quickReplies] : undefined,
      customCss: conv.settings.customCss?.trim() || undefined,
      regexRules:
        conv.settings.regexRules && conv.settings.regexRules.length > 0
          ? cloneRegexRules(conv.settings.regexRules)
          : undefined,
      temperature: conv.settings.temperature,
      topP: conv.settings.topP,
      maxTokens: conv.settings.maxTokens,
      contextMessages: conv.settings.contextMessages,
      enableSearch: conv.settings.enableSearch,
      enableThinking: conv.settings.enableThinking
    }
    await get().upsertPreset(updated)
    return updated
  },

  upsertSnippet: async (snippet) => {
    const epochAtCall = storeEpoch
    const mySeq = ++snippetsSeq
    set((s) => {
      const list = [...s.snippets]
      const idx = list.findIndex((sn) => sn.id === snippet.id)
      if (idx >= 0) list[idx] = snippet
      else list.push(snippet)
      return { snippets: list }
    })
    const run = async () => {
      if (storeEpoch !== epochAtCall) return
      const saved = await getBridge().saveSnippets(get().snippets)
      if (storeEpoch === epochAtCall && mySeq === snippetsSeq) {
        set({ snippets: saved })
      }
    }
    const task = saveSnippetsQueue.catch(() => {}).then(run)
    saveSnippetsQueue = task
    return task
  },

  deleteSnippet: async (id) => {
    const epochAtCall = storeEpoch
    const mySeq = ++snippetsSeq
    set((s) => ({ snippets: s.snippets.filter((sn) => sn.id !== id) }))
    const run = async () => {
      if (storeEpoch !== epochAtCall) return
      const saved = await getBridge().saveSnippets(get().snippets)
      if (storeEpoch === epochAtCall && mySeq === snippetsSeq) {
        set({ snippets: saved })
      }
    }
    const task = saveSnippetsQueue.catch(() => {}).then(run)
    saveSnippetsQueue = task
    return task
  },

  createConversation: async (opts) => {
    const { providers, settings, conversations } = get()
    const preset = opts?.preset
    const requestedPid = opts?.providerId || preset?.defaultProviderId
    const requestedMid = opts?.modelId || preset?.defaultModelId
    const resolved = getActiveModel(providers, settings, undefined, {
      providerId: requestedPid,
      modelId: requestedMid
    })
    const conv: Conversation = {
      id: uid(),
      title: opts?.title || (preset ? `${preset.icon} ${preset.name}` : '新对话'),
      providerId: resolved.provider?.id,
      modelId: resolved.modelId,
      settings: {
        systemPrompt: preset?.systemPrompt ?? '',
        presetId: preset?.id,
        entries: cloneEntries(preset?.entries),
        triggers: cloneTriggers(preset?.triggers),
        quickReplies: preset?.quickReplies ? [...preset.quickReplies] : undefined,
        customCss: preset?.customCss,
        regexRules: cloneRegexRules(preset?.regexRules),
        temperature: preset?.temperature ?? 0.7,
        topP: preset?.topP,
        maxTokens: preset?.maxTokens,
        contextMessages: preset?.contextMessages ?? 16,
        enableThinking: preset?.enableThinking ?? true,
        enableSearch: preset?.enableSearch ?? false,
        kbIds: [],
        mcpServerIds: []
      },
      messages: preset?.firstMessage?.trim()
        ? [
            {
              id: uid(),
              role: 'assistant',
              content: applyPromptVariables(preset.firstMessage.trim(), detectDisplayOsName(), {
                model: resolved.modelId,
                user: '用户',
                assistant: preset.name
              }),
              createdAt: Date.now()
            }
          ]
        : [],
      createdAt: Date.now(),
      updatedAt: Date.now()
    }
    const next = [conv, ...conversations]
    set((s) => ({
      conversations: next,
      activeConversationId: conv.id,
      activeTab: 'chat',
      quotedText: s.quotedTextByConv[conv.id] ?? null
    }))
    await enqueueSaveConversations(next)
    return conv
  },

  selectConversation: (id) =>
    set((s) => ({
      activeConversationId: id,
      activeTab: 'chat',
      quotedText: s.quotedTextByConv[id] ?? null
    })),

  deleteConversation: async (id) => {
    const activeStreamReqId = get().streamingByConv[id]?.requestId
    if (activeStreamReqId) {
      await get().stopStreaming(id)
    }

    // Abort and reject any in-flight oneshot requests tied to this conversation
    const deletedReqIds = new Set<string>()
    if (activeStreamReqId) deletedReqIds.add(activeStreamReqId)
    for (const [reqId, target] of Array.from(streamTargets.entries())) {
      if (target.conversationId === id) {
        deletedReqIds.add(reqId)
        if (target.kind === 'oneshot') {
          clearOneShotTarget(reqId, new Error('对话已删除'))
        } else {
          streamTargets.delete(reqId)
          clearPendingStreamChunk(reqId)
        }
        autoTitleTargets.delete(reqId)
        void getBridge().abortChatStream(reqId).catch(() => {})
      }
    }
    memoryTableInFlight.delete(id)
    memoryTableBackoffByConv.delete(id)

    const next = get()
      .conversations.filter((c) => c.id !== id)
      .map((c) =>
        c.parentConversationId === id
          ? { ...c, parentConversationId: undefined, kind: 'chat' as const }
          : c
      )
    let activeId = get().activeConversationId
    if (activeId === id) {
      activeId = next[0]?.id ?? null
    }
    const hadLocalMemories = get().memories.some(
      (m) => m.scope === 'conversation' && m.conversationId === id
    )
    set((s) => {
      const nextTurnNotes = { ...s.turnNoteByConv }
      delete nextTurnNotes[id]
      const nextQuoted = { ...s.quotedTextByConv }
      delete nextQuoted[id]
      const nextTableUndo = { ...s.memoryTableUndoByConv }
      delete nextTableUndo[id]
      const nextTableStatus = { ...s.memoryTableStatusByConv }
      delete nextTableStatus[id]
      return {
        conversations: next,
        memories: hadLocalMemories
          ? s.memories.filter((m) => !(m.scope === 'conversation' && m.conversationId === id))
          : s.memories,
        activeConversationId: activeId,
        quotedTextByConv: nextQuoted,
        quotedText: activeId ? (nextQuoted[activeId] ?? null) : null,
        turnNoteByConv: nextTurnNotes,
        memoryTableUndoByConv: nextTableUndo,
        memoryTableStatusByConv: nextTableStatus,
        pendingApprovals: s.pendingApprovals.filter((a) => !deletedReqIds.has(a.requestId))
      }
    })
    await enqueueSaveConversations(next)
    if (hadLocalMemories) {
      const epochAtCall = storeEpoch
      const mySeq = ++memoriesSeq
      const run = async () => {
        if (storeEpoch !== epochAtCall) return
        const latestRemaining = get().memories.filter(
          (m) => !(m.scope === 'conversation' && m.conversationId === id)
        )
        const savedMems = await getBridge().saveMemories(latestRemaining)
        if (storeEpoch === epochAtCall && mySeq === memoriesSeq) {
          set({ memories: savedMems })
        }
      }
      const task = saveMemoriesQueue.catch(() => {}).then(run)
      saveMemoriesQueue = task
      await task
    }
  },

  renameConversation: async (id, title) => {
    const trimmed = title.trim()
    if (!trimmed) return
    const next = get().conversations.map((c) =>
      c.id === id ? { ...c, title: trimmed, updatedAt: Date.now() } : c
    )
    set({ conversations: next })
    await enqueueSaveConversations(next)
  },

  togglePinConversation: async (id) => {
    const next = get().conversations.map((c) =>
      c.id === id ? { ...c, pinned: !c.pinned, updatedAt: Date.now() } : c
    )
    set({ conversations: next })
    await enqueueSaveConversations(next)
  },

  updateConversationSettings: async (id, patch) => {
    const next = get().conversations.map((c) =>
      c.id === id
        ? { ...c, settings: { ...c.settings, ...patch }, updatedAt: Date.now() }
        : c
    )
    set({ conversations: next })
    await enqueueSaveConversations(next)
  },

  setConversationAutoApprove: async (id, approved) => {
    const epochAtCall = storeEpoch
    const bridge = getBridge()
    let effective = approved
    if (typeof bridge.setConversationAutoApprove === 'function') {
      effective = await bridge.setConversationAutoApprove(id, approved)
      if (storeEpoch !== epochAtCall) return effective
      set((s) => ({
        conversations: s.conversations.map((c) =>
          c.id === id
            ? {
                ...c,
                settings: { ...c.settings, autoApproveAgent: effective },
                updatedAt: Date.now()
              }
            : c
        )
      }))
      return effective
    }
    const next = get().conversations.map((c) =>
      c.id === id
        ? {
            ...c,
            settings: { ...c.settings, autoApproveAgent: effective },
            updatedAt: Date.now()
          }
        : c
    )
    set({ conversations: next })
    await enqueueSaveConversations(next)
    return effective
  },

  setConversationModel: async (id, providerId, modelId) => {
    const next = get().conversations.map((c) =>
      c.id === id ? { ...c, providerId, modelId, updatedAt: Date.now() } : c
    )
    set({ conversations: next })
    await enqueueSaveConversations(next)
  },

  upsertMemory: async (entry) => {
    const epochAtCall = storeEpoch
    const mySeq = ++memoriesSeq
    set((s) => {
      const list = [...s.memories]
      const idx = list.findIndex((m) => m.id === entry.id)
      if (idx >= 0) list[idx] = entry
      else list.unshift(entry)
      return { memories: list }
    })
    const run = async () => {
      if (storeEpoch !== epochAtCall) return
      const saved = await getBridge().saveMemories(get().memories)
      if (storeEpoch === epochAtCall && mySeq === memoriesSeq) {
        set({ memories: saved })
      }
    }
    const task = saveMemoriesQueue.catch(() => {}).then(run)
    saveMemoriesQueue = task
    return task
  },

  addMemoriesBatch: async (entries) => {
    if (entries.length === 0) return
    const epochAtCall = storeEpoch
    const mySeq = ++memoriesSeq
    set((s) => ({ memories: [...entries, ...s.memories] }))
    const run = async () => {
      if (storeEpoch !== epochAtCall) return
      const saved = await getBridge().saveMemories(get().memories)
      if (storeEpoch === epochAtCall && mySeq === memoriesSeq) {
        set({ memories: saved })
      }
    }
    const task = saveMemoriesQueue.catch(() => {}).then(run)
    saveMemoriesQueue = task
    return task
  },

  deleteMemory: async (id) => {
    const epochAtCall = storeEpoch
    const mySeq = ++memoriesSeq
    set((s) => ({ memories: s.memories.filter((m) => m.id !== id) }))
    const run = async () => {
      if (storeEpoch !== epochAtCall) return
      const saved = await getBridge().saveMemories(get().memories)
      if (storeEpoch === epochAtCall && mySeq === memoriesSeq) {
        set({ memories: saved })
      }
    }
    const task = saveMemoriesQueue.catch(() => {}).then(run)
    saveMemoriesQueue = task
    return task
  },

  toggleMemoryEnabled: async (id) => {
    const epochAtCall = storeEpoch
    const mySeq = ++memoriesSeq
    set((s) => ({
      memories: s.memories.map((m) =>
        m.id === id ? { ...m, enabled: !m.enabled, updatedAt: Date.now() } : m
      )
    }))
    const run = async () => {
      if (storeEpoch !== epochAtCall) return
      const saved = await getBridge().saveMemories(get().memories)
      if (storeEpoch === epochAtCall && mySeq === memoriesSeq) {
        set({ memories: saved })
      }
    }
    const task = saveMemoriesQueue.catch(() => {}).then(run)
    saveMemoriesQueue = task
    return task
  },

  toggleMemoryPinned: async (id) => {
    const epochAtCall = storeEpoch
    const mySeq = ++memoriesSeq
    set((s) => ({
      memories: s.memories.map((m) =>
        m.id === id ? { ...m, pinned: !m.pinned, updatedAt: Date.now() } : m
      )
    }))
    const run = async () => {
      if (storeEpoch !== epochAtCall) return
      const saved = await getBridge().saveMemories(get().memories)
      if (storeEpoch === epochAtCall && mySeq === memoriesSeq) {
        set({ memories: saved })
      }
    }
    const task = saveMemoriesQueue.catch(() => {}).then(run)
    saveMemoriesQueue = task
    return task
  },

  extractMemoryCandidatesFromConversation: async (conversationId, scope = 'global') => {
    const state = get()
    const conv = state.conversations.find((c) => c.id === conversationId)
    if (!conv || conv.messages.length === 0) {
      throw new Error('当前对话暂无内容可提炼')
    }
    const { provider, modelId } = getActiveModel(state.providers, state.settings, conv)
    if (!provider || !modelId) {
      throw new Error('没有可用的模型服务商来执行记忆提炼')
    }

    const transcript = conv.messages
      .slice(-18)
      .map((m) => `${m.role === 'user' ? '用户' : '助手'}: ${m.content.slice(0, 1200)}`)
      .join('\n\n')

    const rawOutput = await new Promise<string>((resolve, reject) => {
      const requestId = uid()
      const target: OneShotStreamTarget = {
        kind: 'oneshot',
        conversationId,
        buffer: '',
        resolve: (text) => {
          if (target.timer !== undefined) clearTimeout(target.timer)
          resolve(text)
        },
        reject: (err) => {
          if (target.timer !== undefined) clearTimeout(target.timer)
          reject(err)
        }
      }
      target.timer = window.setTimeout(() => {
        if (streamTargets.has(requestId)) {
          streamTargets.delete(requestId)
          void getBridge().abortChatStream(requestId).catch(() => {})
          reject(new Error('记忆提炼超时'))
        }
      }, 60000)

      streamTargets.set(requestId, target)

      getBridge()
        .startChatStream({
          requestId,
          conversationId,
          provider,
          modelId,
          messages: [
            {
              id: uid(),
              role: 'user',
              content: `请从以下对话中提炼 1~4 条值得保留的关键记忆（项目背景、技术决策、用户偏好、角色设定或规则），只输出 JSON 数组，不要 Markdown 代码块，每项格式为 {"title":"简短标题","category":"project|preference|fact|character|rule","content":"精简准确的描述"}：\n\n${transcript}`,
              createdAt: Date.now()
            }
          ],
          settings: {
            systemPrompt:
              '你是一个精确的记忆提炼器。只返回合法 JSON 数组，不要任何多余说明。',
            disableGlobalMemory: true,
            temperature: 0.2,
            enableThinking: false,
            enableSearch: false
          },
          disableLocalMemory: true,
          webSearchConfig: state.settings.webSearch
        })
        .catch((err) => {
          if (target.timer !== undefined) clearTimeout(target.timer)
          streamTargets.delete(requestId)
          reject(err instanceof Error ? err : new Error(String(err)))
        })
    })

    const jsonArrayStr = extractFirstJsonArray(rawOutput)
    let parsed: Array<{ title?: string; category?: string; content?: string }> = []
    if (jsonArrayStr) {
      parsed = JSON.parse(jsonArrayStr) as Array<{ title?: string; category?: string; content?: string }>
    }
    const validCategories: MemoryCategory[] = ['fact', 'preference', 'project', 'character', 'rule']
    const now = Date.now()
    const candidates: MemoryEntry[] = parsed
      .filter((item) => item && typeof item.content === 'string' && item.content.trim())
      .slice(0, 5)
      .map((item, idx) => ({
        id: uid(),
        title: (item.title || `对话提炼 ${idx + 1}`).trim().slice(0, 40),
        content: item.content!.trim(),
        category: validCategories.includes(item.category as MemoryCategory)
          ? (item.category as MemoryCategory)
          : 'fact',
        enabled: true,
        pinned: false,
        scope,
        ...(scope === 'conversation' ? { conversationId } : {}),
        sourceConversationId: conversationId,
        createdAt: now + idx,
        updatedAt: now + idx
      }))

    if (candidates.length === 0) {
      throw new Error('未能从对话中解析出有效记忆条目')
    }
    return candidates
  },

  extractMemoriesFromConversation: async (conversationId) => {
    const created = await get().extractMemoryCandidatesFromConversation(conversationId, 'global')
    await get().addMemoriesBatch(created)
    return created
  },

  updateConversationMemoryTables: async (conversationId, tables, opts) => {
    const state = get()
    const conv = state.conversations.find((c) => c.id === conversationId)
    if (!conv) return
    const pushUndo = opts?.pushUndo ?? false
    const undoKind = opts?.undoKind ?? 'manual'
    const nextUndoList = pushUndo
      ? [
          ...(state.memoryTableUndoByConv[conversationId] ?? []).slice(-(MAX_TABLE_UNDO_HISTORY - 1)),
          {
            tables: structuredClone(conv.memoryTables ?? []),
            cursorMsgId: conv.memoryTableCursorMsgId,
            kind: undoKind,
            ...(opts?.undoLabel ? { label: opts.undoLabel } : {})
          }
        ]
      : undefined
    const nextConvs = state.conversations.map((c) =>
      c.id === conversationId
        ? {
            ...c,
            memoryTables: tables,
            ...(opts && 'nextCursorMsgId' in opts
              ? { memoryTableCursorMsgId: opts.nextCursorMsgId }
              : {}),
            updatedAt: Date.now()
          }
        : c
    )
    set((s) => ({
      conversations: nextConvs,
      ...(nextUndoList
        ? {
            memoryTableUndoByConv: {
              ...s.memoryTableUndoByConv,
              [conversationId]: nextUndoList
            }
          }
        : {})
    }))
    await enqueueSaveConversations(nextConvs)
  },

  undoConversationMemoryTables: async (conversationId) => {
    const stack = get().memoryTableUndoByConv[conversationId] ?? []
    if (stack.length === 0) return false
    const prev = stack[stack.length - 1]
    const rest = stack.slice(0, -1)
    const nextConvs = get().conversations.map((c) => {
      if (c.id !== conversationId) return c
      const nextCursor =
        prev.kind === 'ai'
          ? prev.cursorMsgId && c.messages.some((m) => m.id === prev.cursorMsgId)
            ? prev.cursorMsgId
            : undefined
          : c.memoryTableCursorMsgId
      return {
        ...c,
        memoryTables: structuredClone(prev.tables),
        memoryTableCursorMsgId: nextCursor,
        updatedAt: Date.now()
      }
    })
    set((s) => ({
      conversations: nextConvs,
      memoryTableUndoByConv: {
        ...s.memoryTableUndoByConv,
        [conversationId]: rest
      },
      memoryTableStatusByConv: {
        ...s.memoryTableStatusByConv,
        [conversationId]: {
          busy: false,
          failed: false,
          message:
            prev.kind === 'ai'
              ? '已撤回上次 AI 记忆表更新'
              : `已撤销${prev.label || '上次编辑'}`
        }
      }
    }))
    await enqueueSaveConversations(nextConvs)
    return true
  },

  generateMemoryTableDiffOps: async (conversationId, opts) => {
    if (memoryTableInFlight.has(conversationId)) {
      throw new Error('记忆表正在更新中，请稍候完成后再试')
    }
    const state = get()
    const conv = state.conversations.find((c) => c.id === conversationId)
    if (!conv) throw new Error('未找到当前对话')
    const enabledTables = (conv.memoryTables ?? []).filter((t) => t.enabled && t.columns.length > 0)
    if (enabledTables.length === 0) {
      throw new Error('请先新建并启用至少一张记忆表')
    }
    if (conv.messages.length === 0) {
      throw new Error('当前对话暂无内容可整理')
    }

    const overridePid = state.settings.memoryTableProviderId
    const overrideMid = state.settings.memoryTableModelId
    const resolved =
      overridePid && overrideMid
        ? getActiveModel(state.providers, state.settings, conv, {
            providerId: overridePid,
            modelId: overrideMid
          })
        : getActiveModel(state.providers, state.settings, conv)
    if (!resolved.provider || !resolved.modelId) {
      throw new Error('没有可用的模型服务商来更新记忆表')
    }

    const promptPack = buildMemoryTableUpdatePrompt(
      enabledTables,
      conv.messages,
      opts?.fullRescan ? undefined : conv.memoryTableCursorMsgId
    )
    if (
      !opts?.fullRescan &&
      conv.memoryTableCursorMsgId &&
      promptPack.latestMsgId === conv.memoryTableCursorMsgId
    ) {
      return {
        ops: [],
        latestMsgId: promptPack.latestMsgId,
        hasMore: promptPack.hasMore,
        remainingCount: promptPack.remainingCount
      }
    }

    const epochAtStart = storeEpoch
    memoryTableInFlight.add(conversationId)
    try {
      const rawOutput = await new Promise<string>((resolve, reject) => {
        const requestId = uid()
        const target: OneShotStreamTarget = {
          kind: 'oneshot',
          conversationId,
          buffer: '',
          resolve: (text) => {
            if (target.timer !== undefined) clearTimeout(target.timer)
            resolve(text)
          },
          reject: (err) => {
            if (target.timer !== undefined) clearTimeout(target.timer)
            reject(err)
          }
        }
        target.timer = window.setTimeout(() => {
          if (streamTargets.has(requestId)) {
            streamTargets.delete(requestId)
            void getBridge().abortChatStream(requestId).catch(() => {})
            reject(new Error('记忆表更新超时'))
          }
        }, 60000)

        streamTargets.set(requestId, target)

        getBridge()
          .startChatStream({
            requestId,
            conversationId,
            provider: resolved.provider!,
            modelId: resolved.modelId,
            messages: [
              {
                id: uid(),
                role: 'user',
                content: promptPack.userPrompt,
                createdAt: Date.now()
              }
            ],
            settings: {
              systemPrompt: promptPack.systemPrompt,
              disableGlobalMemory: true,
              temperature: 0.1,
              maxTokens: 1500,
              enableThinking: false,
              enableSearch: false
            },
            disableLocalMemory: true,
            webSearchConfig: state.settings.webSearch
          })
          .catch((err) => {
            if (target.timer !== undefined) clearTimeout(target.timer)
            streamTargets.delete(requestId)
            reject(err instanceof Error ? err : new Error(String(err)))
          })
      })

      if (storeEpoch !== epochAtStart || !get().conversations.some((c) => c.id === conversationId)) {
        throw new Error('会话已切换或重置，本次分析结果已丢弃')
      }

      const ops = parseMemoryTableDiffOps(rawOutput, enabledTables, promptPack.aliasMap)
      memoryTableBackoffByConv.delete(conversationId)
      set((s) => {
        const prev = s.memoryTableStatusByConv[conversationId]
        if (!prev?.failed && !prev?.error) return s
        return {
          memoryTableStatusByConv: {
            ...s.memoryTableStatusByConv,
            [conversationId]: { busy: false, failed: false, consecutiveFailures: 0 }
          }
        }
      })
      return {
        ops,
        latestMsgId: promptPack.latestMsgId,
        hasMore: promptPack.hasMore,
        remainingCount: promptPack.remainingCount
      }
    } finally {
      if (storeEpoch === epochAtStart) {
        memoryTableInFlight.delete(conversationId)
      }
    }
  },

  applyMemoryTableOps: async (conversationId, ops, nextCursorMsgId) => {
    const conv = get().conversations.find((c) => c.id === conversationId)
    if (!conv) return
    const currentTables = conv.memoryTables ?? []
    const updatedTables = applyMemoryTableDiffOps(currentTables, ops)
    await get().updateConversationMemoryTables(conversationId, updatedTables, {
      pushUndo: ops.length > 0,
      undoKind: 'ai',
      undoLabel: 'AI 记忆表更新',
      ...(nextCursorMsgId !== undefined ? { nextCursorMsgId } : {})
    })
  },

  generateAiBeautifyCss: async (description) => {
    const prompt = description.trim()
    if (!prompt) {
      throw new Error('请先输入你想要的美化风格描述')
    }
    const state = get()
    const activeConv = state.conversations.find((c) => c.id === state.activeConversationId)
    const { provider, modelId } = getActiveModel(state.providers, state.settings, activeConv)
    if (!provider || !modelId) {
      throw new Error('当前没有可用的模型服务商，请先在「设置 → 模型服务商」中配置 API Key。')
    }

    const rawOutput = await new Promise<string>((resolve, reject) => {
      const requestId = uid()
      const target: OneShotStreamTarget = {
        kind: 'oneshot',
        conversationId: activeConv?.id,
        buffer: '',
        resolve: (text) => {
          if (target.timer !== undefined) clearTimeout(target.timer)
          resolve(text)
        },
        reject: (err) => {
          if (target.timer !== undefined) clearTimeout(target.timer)
          reject(err)
        }
      }
      target.timer = window.setTimeout(() => {
        if (streamTargets.has(requestId)) {
          streamTargets.delete(requestId)
          void getBridge().abortChatStream(requestId).catch(() => {})
          reject(new Error('AI 美化生成超时，请稍后重试'))
        }
      }, 65000)

      streamTargets.set(requestId, target)

      getBridge()
        .startChatStream({
          requestId,
          conversationId: activeConv?.id ?? 'beautify-generator',
          provider,
          modelId,
          messages: [
            {
              id: uid(),
              role: 'user',
              content: `${CHATONE_STYLE_CONTRACT_PROMPT}

【用户想要的风格描述】：
${prompt}

【严格输出格式】：
请直接输出一段合法、可直接注入页面的 CSS 代码（放在 \`\`\`css ... \`\`\` 代码块内），并在代码块外用一句话简短说明设计亮点。不要修改 html/body/#root 的 overflow:hidden 和 h-screen/w-screen 布局宽高，同时使用 html, html.dark { ... } 保证自定义配色在当前亮/暗模式下都能正确生效、文字清晰可读。`,
              createdAt: Date.now()
            }
          ],
          settings: {
            systemPrompt: '你是资深前端视觉设计师，精通 CSS 变量、渐变、毛玻璃与各类古风/科幻/西幻/手账视觉主题设计。只输出高质量可用的 CSS。',
            disableGlobalMemory: true,
            temperature: 0.65,
            enableThinking: false,
            enableSearch: false
          },
          disableLocalMemory: true,
          webSearchConfig: state.settings.webSearch
        })
        .catch((err) => {
          if (target.timer !== undefined) clearTimeout(target.timer)
          streamTargets.delete(requestId)
          reject(err instanceof Error ? err : new Error(String(err)))
        })
    })

    const cssBlockMatch = rawOutput.match(/```(?:css)?\s*([\s\S]*?)```/i)
    const css = (cssBlockMatch ? cssBlockMatch[1] : rawOutput).trim()
    if (!css || !css.includes('{') || !css.includes('}')) {
      throw new Error('模型未能返回有效的 CSS 代码，请换一种描述再试')
    }
    const summary = cssBlockMatch
      ? rawOutput.replace(cssBlockMatch[0], '').trim().slice(0, 120)
      : undefined
    return { css, summary }
  },

  spawnSubagent: async (opts) => {
    const state = get()
    const parent = state.conversations.find((c) => c.id === opts.parentConversationId)
    if (!parent) throw new Error('未找到父对话')

    const resolved = getActiveModel(state.providers, state.settings, parent, {
      providerId: opts.providerId,
      modelId: opts.modelId
    })

    let baseMessages: ChatMessage[] = []
    const sliceMessages = (() => {
      if (!opts.forkedFromMessageId) return parent.messages
      const idx = parent.messages.findIndex((m) => m.id === opts.forkedFromMessageId)
      return idx >= 0 ? parent.messages.slice(0, idx + 1) : parent.messages
    })()

    if (opts.mode === 'fork') {
      baseMessages = sliceMessages.map((m) => ({
        ...structuredClone(m),
        id: uid()
      }))
    } else if (opts.mode === 'summary' && sliceMessages.length > 0) {
      let summaryText = ''
      if (resolved.provider && resolved.modelId) {
        try {
          const transcript = sliceMessages
            .slice(-14)
            .map((m) => `${m.role === 'user' ? '用户' : '助手'}: ${m.content.slice(0, 900)}`)
            .join('\n\n')

          summaryText = await new Promise<string>((resolve, reject) => {
            const requestId = uid()
            const target: OneShotStreamTarget = {
              kind: 'oneshot',
              conversationId: parent.id,
              buffer: '',
              resolve: (text) => {
                if (target.timer !== undefined) clearTimeout(target.timer)
                resolve(text)
              },
              reject: (err) => {
                if (target.timer !== undefined) clearTimeout(target.timer)
                reject(err)
              }
            }
            target.timer = window.setTimeout(() => {
              if (streamTargets.has(requestId)) {
                streamTargets.delete(requestId)
                void getBridge().abortChatStream(requestId).catch(() => {})
                reject(new Error('timeout'))
              }
            }, 30000)

            streamTargets.set(requestId, target)

            getBridge()
              .startChatStream({
                requestId,
                conversationId: parent.id,
                provider: resolved.provider!,
                modelId: resolved.modelId,
                messages: [
                  {
                    id: uid(),
                    role: 'user',
                    content: `请用 3~6 句精炼要点概括以下主对话的前情提要与已确定结论，供子 Agent 支线快速接手（不要寒暄）：\n\n${transcript}`,
                    createdAt: Date.now()
                  }
                ],
                settings: {
                  systemPrompt: '只输出精炼中文前情提要要点。',
                  disableGlobalMemory: true,
                  temperature: 0.2,
                  enableThinking: false,
                  enableSearch: false
                },
                disableLocalMemory: true,
                webSearchConfig: state.settings.webSearch
              })
              .catch((err) => {
                if (target.timer !== undefined) clearTimeout(target.timer)
                streamTargets.delete(requestId)
                reject(err)
              })
          })
        } catch {
          summaryText = ''
        }
      }

      if (!summaryText.trim()) {
        summaryText = sliceMessages
          .slice(-6)
          .map(
            (m) =>
              `- ${m.role === 'user' ? '用户' : '助手'}: ${m.content.replace(/\s+/g, ' ').slice(0, 180)}`
          )
          .join('\n')
      }

      baseMessages = [
        {
          id: uid(),
          role: 'assistant',
          content: `**【支线初始化 · 来自主对话《${parent.title}》的前情提要】**\n\n${summaryText.trim()}${
            opts.goal?.trim() ? `\n\n**当前支线任务目标：** ${opts.goal.trim()}` : ''
          }`,
          createdAt: Date.now()
        }
      ]
    } else if (opts.goal?.trim()) {
      baseMessages = [
        {
          id: uid(),
          role: 'assistant',
          content: `**【隔离支线子 Agent 已就绪】**\n- 隶属主对话：《${parent.title}》\n- 任务目标：${opts.goal.trim()}\n- 上下文模式：隔离上下文 + 全局共享记忆`,
          createdAt: Date.now()
        }
      ]
    }

    const goalDirective = opts.goal?.trim()
      ? `\n\n[子 Agent 支线任务目标]\n你当前正在一个隔离的子 Agent 支线中独立运行，专注于解决以下目标：\n${opts.goal.trim()}`
      : ''

    const subagent: Conversation = {
      id: uid(),
      title: opts.title.trim() || `支线 · ${parent.title}`,
      kind: 'subagent',
      parentConversationId: parent.id,
      forkedFromMessageId: opts.forkedFromMessageId,
      subagentGoal: opts.goal?.trim() || undefined,
      providerId: resolved.provider?.id,
      modelId: resolved.modelId,
      settings: {
        ...structuredClone(parent.settings),
        systemPrompt: `${parent.settings.systemPrompt ?? ''}${goalDirective}`.trim()
      },
      messages: baseMessages,
      createdAt: Date.now(),
      updatedAt: Date.now()
    }

    const next = [subagent, ...get().conversations]
    set({ conversations: next, activeConversationId: subagent.id, activeTab: 'chat' })
    await enqueueSaveConversations(next)

    if (opts.initialPrompt?.trim()) {
      void get().sendMessage(subagent.id, opts.initialPrompt.trim())
    }

    return subagent
  },

  handoffSubagentToParent: async (opts) => {
    const state = get()
    const sub = state.conversations.find((c) => c.id === opts.subagentId)
    if (!sub || !sub.parentConversationId) {
      throw new Error('当前对话不是可回传的子 Agent 支线')
    }
    const parent = state.conversations.find((c) => c.id === sub.parentConversationId)
    if (!parent) {
      throw new Error('关联的主对话已不存在')
    }

    let summary = opts.customContent?.trim() || ''
    if (!summary) {
      if (opts.mode === 'ai-summary' && sub.messages.length > 0) {
        const { provider, modelId } = getActiveModel(state.providers, state.settings, sub)
        if (provider && modelId) {
          const transcript = sub.messages
            .slice(-16)
            .map((m) => `${m.role === 'user' ? '用户' : '子Agent'}: ${m.content.slice(0, 1200)}`)
            .join('\n\n')
          summary = await new Promise<string>((resolve, reject) => {
            const requestId = uid()
            const target: OneShotStreamTarget = {
              kind: 'oneshot',
              conversationId: sub.id,
              buffer: '',
              resolve: (text) => {
                if (target.timer !== undefined) clearTimeout(target.timer)
                resolve(text)
              },
              reject: (err) => {
                if (target.timer !== undefined) clearTimeout(target.timer)
                reject(err)
              }
            }
            target.timer = window.setTimeout(() => {
              if (streamTargets.has(requestId)) {
                streamTargets.delete(requestId)
                void getBridge().abortChatStream(requestId).catch(() => {})
                reject(new Error('支线总结超时'))
              }
            }, 60000)

            streamTargets.set(requestId, target)

            getBridge()
              .startChatStream({
                requestId,
                conversationId: sub.id,
                provider,
                modelId,
                messages: [
                  {
                    id: uid(),
                    role: 'user',
                    content: `请将以下子 Agent 支线讨论浓缩为一份清晰的结论汇报，以便回传给主对话继续推进：\n\n${transcript}`,
                    createdAt: Date.now()
                  }
                ],
                settings: {
                  systemPrompt: '你是一个技术与任务汇报总结助手，请直接输出条理清晰的结论要点。',
                  disableGlobalMemory: true,
                  temperature: 0.2,
                  enableThinking: false,
                  enableSearch: false
                },
                disableLocalMemory: true,
                webSearchConfig: state.settings.webSearch
              })
              .catch((err) => {
                if (target.timer !== undefined) clearTimeout(target.timer)
                streamTargets.delete(requestId)
                reject(err instanceof Error ? err : new Error(String(err)))
              })
          })
        }
      }

      if (!summary.trim()) {
        const lastAssistant = [...sub.messages]
          .reverse()
          .find((m) => m.role === 'assistant' && m.content.trim())
        summary = lastAssistant?.content.trim() || ''
      }
    }

    if (!summary) {
      throw new Error('子 Agent 支线暂无可回传的结果')
    }

    const handoffMsg: ChatMessage = {
      id: uid(),
      role: 'assistant',
      content: `**【子 Agent 支线结论回传 · ${sub.title}】**\n${sub.subagentGoal ? `> 任务目标：${sub.subagentGoal}\n\n` : '\n'}${summary.trim()}`,
      createdAt: Date.now()
    }

    const now = Date.now()
    const nextConvs = get().conversations.map((c) => {
      if (c.id === parent.id) {
        return { ...c, messages: [...c.messages, handoffMsg], updatedAt: now }
      }
      if (c.id === sub.id) {
        return { ...c, handoffSummary: summary.trim(), updatedAt: now }
      }
      return c
    })

    set({ conversations: nextConvs, activeConversationId: parent.id, activeTab: 'chat' })
    await enqueueSaveConversations(nextConvs)

    if (opts.alsoSaveMemory) {
      const mem: MemoryEntry = {
        id: uid(),
        title: `支线结论：${sub.title}`.slice(0, 40),
        content: summary.trim().slice(0, 1200),
        category: 'project',
        enabled: true,
        pinned: false,
        sourceConversationId: sub.id,
        createdAt: now,
        updatedAt: now
      }
      await get().upsertMemory(mem)
    }

    return { ok: true, summary: summary.trim() }
  },

  compactConversationHistory: async (conversationId) => {
    const state = get()
    if (state.streamingByConv[conversationId]) {
      throw new Error('请先等待或停止当前流式生成，再压缩历史上下文。')
    }
    const conv = state.conversations.find((c) => c.id === conversationId)
    if (!conv) throw new Error('对话不存在')
    const keepTail = 4
    if (conv.messages.length <= keepTail + 2) {
      throw new Error('当前对话消息较少（不足 7 条），暂无需压缩。')
    }

    const olderMessages = conv.messages.slice(0, conv.messages.length - keepTail)
    const recentMessages = conv.messages.slice(conv.messages.length - keepTail)
    const { provider, modelId } = getActiveModel(state.providers, state.settings, conv)

    const transcript = olderMessages
      .map((m) => {
        const clean = m.content
          .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, '')
          .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
          .replace(/<[^>]+>/g, ' ')
          .replace(/\s+/g, ' ')
          .trim()
        return `${m.role === 'user' ? '用户' : '助手'}: ${clean.slice(0, 700)}`
      })
      .join('\n')
      .slice(0, 14000)

    let summary = ''
    if (provider && modelId) {
      try {
        summary = await new Promise<string>((resolve, reject) => {
          const requestId = uid()
          const target: OneShotStreamTarget = {
            kind: 'oneshot',
            conversationId: conv.id,
            buffer: '',
            resolve: (text) => {
              if (target.timer !== undefined) clearTimeout(target.timer)
              resolve(text)
            },
            reject: (err) => {
              if (target.timer !== undefined) clearTimeout(target.timer)
              reject(err)
            }
          }
          target.timer = window.setTimeout(() => {
            if (streamTargets.has(requestId)) {
              streamTargets.delete(requestId)
              void getBridge().abortChatStream(requestId).catch(() => {})
              reject(new Error('timeout'))
            }
          }, 35000)

          streamTargets.set(requestId, target)

          getBridge()
            .startChatStream({
              requestId,
              conversationId: conv.id,
              provider,
              modelId,
              messages: [
                {
                  id: uid(),
                  role: 'user',
                  content: `请将以下历史对话浓缩为一份结构化前情提要（保留关键事实、当前状态数值、角色关系、待办事项或技术决策，去掉寒暄，控制在 300 字以内）：\n\n${transcript}`,
                  createdAt: Date.now()
                }
              ],
              settings: {
                systemPrompt: '只输出精炼中文前情提要要点，不要解释。',
                disableGlobalMemory: true,
                temperature: 0.2,
                enableThinking: false,
                enableSearch: false
              },
              disableLocalMemory: true,
              webSearchConfig: state.settings.webSearch
            })
            .catch((err) => {
              if (target.timer !== undefined) clearTimeout(target.timer)
              streamTargets.delete(requestId)
              reject(err)
            })
        })
      } catch {
        summary = ''
      }
    }

    if (!summary.trim()) {
      summary = olderMessages
        .slice(-6)
        .map((m) => `- ${m.role === 'user' ? '用户' : '助手'}: ${m.content.replace(/\s+/g, ' ').slice(0, 140)}`)
        .join('\n')
    }

    const summaryMsg: ChatMessage = {
      id: uid(),
      role: 'assistant',
      content: `**【前情提要压缩 · 已合并早期 ${olderMessages.length} 条记录】**\n\n${summary.trim()}`,
      createdAt: Date.now()
    }

    const nextMessages = [summaryMsg, ...recentMessages]
    const nextConvs = get().conversations.map((c) =>
      c.id === conversationId
        ? {
            ...c,
            messages: nextMessages,
            memoryTableCursorMsgId: reconcileCursorAfterRemoval(
              c.messages,
              nextMessages,
              c.memoryTableCursorMsgId
            ),
            updatedAt: Date.now()
          }
        : c
    )
    set({ conversations: nextConvs })
    await enqueueSaveConversations(nextConvs)
    return { compactedCount: olderMessages.length, summary: summary.trim() }
  },

  sendMessage: async (conversationId, text, attachments = [], opts) => {
    if (get().streamingByConv[conversationId]) {
      await get().stopStreaming(conversationId)
    }
    const state = get()
    const conv = state.conversations.find((c) => c.id === conversationId)
    if (!conv) return { ok: false, error: '未找到目标对话' }
    const { provider, modelId } = getActiveModel(state.providers, state.settings, conv)
    if (!provider || !modelId || providerNeedsApiKey(provider)) {
      get().openApiSetupModal({
        conversationId,
        pendingText: text,
        pendingAttachments: attachments,
        pendingTurnNote: opts?.turnNote,
        clearComposerOnSuccess: opts?.clearComposerOnSuccess
      })
      return {
        ok: false,
        needsApiKey: true,
        error: !provider || !modelId
          ? '当前没有可用的模型服务商，请先配置 API 令牌或新建第三方 API。'
          : `「${provider.name}」尚未填写 API 令牌，请先填写令牌或新建第三方 API。`
      }
    }

    const userMsg: ChatMessage = {
      id: uid(),
      role: 'user',
      content: text,
      attachments: attachments.length ? attachments : undefined,
      createdAt: Date.now()
    }

    const assistantMsg: ChatMessage = {
      id: uid(),
      role: 'assistant',
      content: '',
      modelId,
      providerId: provider.id,
      createdAt: Date.now(),
      variants: [{ content: '', modelId, providerId: provider.id, createdAt: Date.now() }],
      activeVariantIndex: 0
    }

    const shouldRename = conv.messages.length === 0 && (conv.title === '新对话' || !conv.title)
    const autoTitle = shouldRename
      ? text.replace(/\s+/g, ' ').trim().slice(0, 26) || attachments[0]?.name || '新对话'
      : conv.title

    const historyToSend = [...conv.messages, userMsg]
    const requestId = uid()

    if (shouldRename && state.settings.autoGenerateTitle !== false && !conv.parentConversationId) {
      autoTitleTargets.set(requestId, {
        conversationId,
        expectedTitle: autoTitle
      })
    }

    const nextConvs = state.conversations.map((c) =>
      c.id === conversationId
        ? {
            ...c,
            title: autoTitle,
            providerId: provider.id,
            modelId,
            messages: [...historyToSend, assistantMsg],
            updatedAt: Date.now()
          }
        : c
    )

    streamTargets.set(requestId, {
      kind: 'chat',
      conversationId,
      messageId: assistantMsg.id,
      variantIndex: 0,
      startedAt: Date.now()
    })

    set((s) => ({
      conversations: nextConvs,
      streamingByConv: {
        ...s.streamingByConv,
        [conversationId]: { requestId, messageId: assistantMsg.id }
      }
    }))

    const epochAtStart = storeEpoch
    const activePreset = conv.settings.presetId
      ? state.presets.find((p) => p.id === conv.settings.presetId)
      : undefined
    try {
      await enqueueSaveConversations(nextConvs)
      if (storeEpoch !== epochAtStart || !streamTargets.has(requestId)) {
        return { ok: false, error: '请求已取消' }
      }
      await getBridge().startChatStream({
        requestId,
        conversationId,
        provider,
        modelId,
        messages: historyToSend,
        settings: conv.settings,
        globalSystemPrompt: state.settings.useGlobalSystemPrompt
          ? state.settings.globalSystemPrompt
          : '',
        turnNote: opts?.turnNote?.trim() || undefined,
        assistantName: activePreset?.name,
        memoryTables: conv.memoryTables,
        webSearchConfig: state.settings.webSearch
      })
      if (storeEpoch !== epochAtStart || !streamTargets.has(requestId)) {
        return { ok: false, error: '请求已取消' }
      }
      // Clear quotedText only after stream launch succeeds
      set((s) => {
        const nextQuoted = { ...s.quotedTextByConv }
        delete nextQuoted[conversationId]
        return {
          quotedTextByConv: nextQuoted,
          ...(s.activeConversationId === conversationId ? { quotedText: null } : {})
        }
      })
      return { ok: true }
    } catch (err) {
      if (storeEpoch !== epochAtStart) {
        return { ok: false, error: '请求已取消' }
      }
      const msg = formatStreamError(err instanceof Error ? err.message : String(err))
      streamTargets.delete(requestId)
      autoTitleTargets.delete(requestId)
      clearPendingStreamChunk(requestId)
      set((s) => {
        const nextStream = { ...s.streamingByConv }
        if (nextStream[conversationId]?.requestId === requestId) {
          delete nextStream[conversationId]
        }
        return {
          streamingByConv: nextStream,
          pendingApprovals: s.pendingApprovals.filter((a) => a.requestId !== requestId),
          conversations: s.conversations.map((c) =>
            c.id === conversationId
              ? {
                  ...c,
                  messages: c.messages.map((m) =>
                    m.id === assistantMsg.id
                      ? {
                          ...m,
                          error: msg,
                          toolCalls: finalizeRunningToolCalls(m.toolCalls, msg),
                          variants: m.variants?.map((v, i) =>
                            i === 0
                              ? {
                                  ...v,
                                  error: msg,
                                  toolCalls: finalizeRunningToolCalls(v.toolCalls, msg)
                                }
                              : v
                          )
                        }
                      : m
                  )
                }
              : c
          )
        }
      })
      void enqueueSaveConversations(get().conversations).catch(() => {})
      return { ok: false, error: msg }
    }
  },

  stopStreaming: async (conversationId) => {
    const active = get().streamingByConv[conversationId]
    if (!active) return
    const reqId = active.requestId
    const target = streamTargets.get(reqId)
    const variantIdx = target && target.kind === 'chat' ? target.variantIndex : undefined
    // Transition any still-running tool calls to cancelled before removing target
    set((s) => {
      const next = { ...s.streamingByConv }
      if (next[conversationId]?.requestId === reqId) {
        delete next[conversationId]
      }
      const nextConvs = s.conversations.map((c) => {
        if (c.id !== conversationId) return c
        let convChanged = false
        const msgs = c.messages.map((m) => {
          if (m.id !== active.messageId) return m
          const updated = { ...m }
          let msgChanged = false
          const finalizedTop = finalizeRunningToolCalls(updated.toolCalls, '操作已取消')
          if (finalizedTop !== updated.toolCalls) {
            updated.toolCalls = finalizedTop
            msgChanged = true
          }
          if (updated.variants && updated.variants.length > 0) {
            const nextVariants = updated.variants.map((v, idx) => {
              if (variantIdx !== undefined && idx !== variantIdx) return v
              const finalizedVar = finalizeRunningToolCalls(v.toolCalls, '操作已取消')
              if (finalizedVar !== v.toolCalls) {
                msgChanged = true
                return { ...v, toolCalls: finalizedVar }
              }
              return v
            })
            if (msgChanged) updated.variants = nextVariants
          }
          if (msgChanged) {
            convChanged = true
            return updated
          }
          return m
        })
        return convChanged ? { ...c, messages: msgs, updatedAt: Date.now() } : c
      })
      return {
        conversations: nextConvs,
        streamingByConv: next,
        pendingApprovals: s.pendingApprovals.filter((a) => a.requestId !== reqId)
      }
    })
    // Remove targets & approvals synchronously before awaiting IPC abort
    streamTargets.delete(reqId)
    autoTitleTargets.delete(reqId)
    clearPendingStreamChunk(reqId)
    try {
      await getBridge().abortChatStream(reqId)
    } catch {
      // ignore abort IPC failures
    } finally {
      await enqueueSaveConversations(get().conversations).catch(() => {})
    }
  },

  regenerateMessage: async (conversationId, assistantMessageId, overrideModel) => {
    if (get().streamingByConv[conversationId]) {
      await get().stopStreaming(conversationId)
    }
    const state = get()
    const conv = state.conversations.find((c) => c.id === conversationId)
    if (!conv) return
    const targetIdx = conv.messages.findIndex((m) => m.id === assistantMessageId)
    if (targetIdx < 0) return

    const resolved = getActiveModel(state.providers, state.settings, conv, overrideModel)
    if (!resolved.provider || !resolved.modelId || providerNeedsApiKey(resolved.provider)) {
      get().openApiSetupModal({ conversationId })
      throw new Error(
        !resolved.provider || !resolved.modelId
          ? '当前没有可用的模型服务商，请先配置 API 令牌'
          : `「${resolved.provider.name}」尚未填写 API 令牌，请先填写令牌或新建第三方 API`
      )
    }

    const historyToSend = conv.messages.slice(0, targetIdx)
    const requestId = uid()
    let targetVariantIndex = 0

    const nextConvs = state.conversations.map((c) => {
      if (c.id !== conversationId) return c
      const nextCursor =
        c.memoryTableCursorMsgId === assistantMessageId
          ? getPrevNonSystemMsgId(c.messages, assistantMessageId)
          : c.memoryTableCursorMsgId
      const msgs = c.messages.map((m) => {
        if (m.id !== assistantMessageId) return m
        const existingVariants =
          m.variants && m.variants.length > 0
            ? [...m.variants]
            : [
                {
                  content: m.content,
                  reasoning: m.reasoning,
                  reasoningDurationMs: m.reasoningDurationMs,
                  durationMs: m.durationMs,
                  firstTokenMs: m.firstTokenMs,
                  toolCalls: m.toolCalls,
                  searchCitations: m.searchCitations,
                  kbCitations: m.kbCitations,
                  modelId: m.modelId,
                  providerId: m.providerId,
                  createdAt: m.createdAt,
                  error: m.error
                }
              ]
        existingVariants.push({
          content: '',
          modelId: resolved.modelId,
          providerId: resolved.provider!.id,
          createdAt: Date.now()
        })
        targetVariantIndex = existingVariants.length - 1
        return {
          ...m,
          content: '',
          reasoning: '',
          reasoningDurationMs: undefined,
          durationMs: undefined,
          firstTokenMs: undefined,
          toolCalls: [],
          searchCitations: undefined,
          kbCitations: undefined,
          error: undefined,
          modelId: resolved.modelId,
          providerId: resolved.provider!.id,
          variants: existingVariants,
          activeVariantIndex: targetVariantIndex
        }
      })
      return { ...c, messages: msgs, memoryTableCursorMsgId: nextCursor, updatedAt: Date.now() }
    })

    streamTargets.set(requestId, {
      kind: 'chat',
      conversationId,
      messageId: assistantMessageId,
      variantIndex: targetVariantIndex,
      startedAt: Date.now()
    })

    set((s) => ({
      conversations: nextConvs,
      streamingByConv: {
        ...s.streamingByConv,
        [conversationId]: { requestId, messageId: assistantMessageId }
      }
    }))

    const epochAtStart = storeEpoch
    const activePreset = conv.settings.presetId
      ? state.presets.find((p) => p.id === conv.settings.presetId)
      : undefined
    try {
      await enqueueSaveConversations(nextConvs)
      if (storeEpoch !== epochAtStart || !streamTargets.has(requestId)) {
        return
      }
      await getBridge().startChatStream({
        requestId,
        conversationId,
        provider: resolved.provider,
        modelId: resolved.modelId,
        messages: historyToSend,
        settings: conv.settings,
        globalSystemPrompt: state.settings.useGlobalSystemPrompt
          ? state.settings.globalSystemPrompt
          : '',
        assistantName: activePreset?.name,
        memoryTables: conv.memoryTables,
        webSearchConfig: state.settings.webSearch
      })
    } catch (err) {
      if (storeEpoch !== epochAtStart) {
        return
      }
      const msg = formatStreamError(err instanceof Error ? err.message : String(err))
      streamTargets.delete(requestId)
      autoTitleTargets.delete(requestId)
      clearPendingStreamChunk(requestId)
      set((s) => {
        const nextStream = { ...s.streamingByConv }
        if (nextStream[conversationId]?.requestId === requestId) {
          delete nextStream[conversationId]
        }
        return {
          streamingByConv: nextStream,
          pendingApprovals: s.pendingApprovals.filter((a) => a.requestId !== requestId),
          conversations: s.conversations.map((c) =>
            c.id === conversationId
              ? {
                  ...c,
                  messages: c.messages.map((m) =>
                    m.id === assistantMessageId
                      ? {
                          ...m,
                          error: msg,
                          toolCalls: finalizeRunningToolCalls(m.toolCalls, msg),
                          variants: m.variants?.map((v, i) =>
                            i === targetVariantIndex
                              ? {
                                  ...v,
                                  error: msg,
                                  toolCalls: finalizeRunningToolCalls(v.toolCalls, msg)
                                }
                              : v
                          )
                        }
                      : m
                  )
                }
              : c
          )
        }
      })
      void enqueueSaveConversations(get().conversations).catch(() => {})
    }
  },

  editAndResendMessage: async (conversationId, userMessageId, newContent) => {
    const preState = get()
    const preConv = preState.conversations.find((c) => c.id === conversationId)
    if (!preConv) return
    const preIdx = preConv.messages.findIndex((m) => m.id === userMessageId)
    if (preIdx < 0) return

    const { provider, modelId } = getActiveModel(preState.providers, preState.settings, preConv)
    if (!provider || !modelId || providerNeedsApiKey(provider)) {
      get().openApiSetupModal({ conversationId })
      throw new Error(
        !provider || !modelId
          ? '当前没有可用的模型服务商，请先配置 API 令牌'
          : `「${provider.name}」尚未填写 API 令牌，请先填写令牌或新建第三方 API`
      )
    }

    if (get().streamingByConv[conversationId]) {
      await get().stopStreaming(conversationId)
    }
    const state = get()
    const conv = state.conversations.find((c) => c.id === conversationId)
    if (!conv) return
    const idx = conv.messages.findIndex((m) => m.id === userMessageId)
    if (idx < 0) return

    const kept = conv.messages.slice(0, idx)
    const original = conv.messages[idx]
    const nextConvs = state.conversations.map((c) =>
      c.id === conversationId
        ? {
            ...c,
            messages: kept,
            memoryTableCursorMsgId: reconcileCursorAfterRemoval(
              c.messages,
              kept,
              c.memoryTableCursorMsgId
            ),
            updatedAt: Date.now()
          }
        : c
    )
    set({ conversations: nextConvs })
    const res = await get().sendMessage(conversationId, newContent, original.attachments)
    if (!res.ok && res.error) {
      throw new Error(res.error)
    }
  },

  switchMessageVariant: async (conversationId, messageId, index) => {
    if (get().streamingByConv[conversationId]?.messageId === messageId) return
    const next = get().conversations.map((c) => {
      if (c.id !== conversationId) return c
      const nextCursor =
        c.memoryTableCursorMsgId === messageId
          ? getPrevNonSystemMsgId(c.messages, messageId)
          : c.memoryTableCursorMsgId
      return {
        ...c,
        memoryTableCursorMsgId: nextCursor,
        messages: c.messages.map((m) => {
          if (m.id !== messageId || !m.variants || !m.variants[index]) return m
          const v = m.variants[index]
          return {
            ...m,
            content: v.content,
            reasoning: v.reasoning,
            reasoningDurationMs: v.reasoningDurationMs,
            durationMs: v.durationMs,
            firstTokenMs: v.firstTokenMs,
            toolCalls: v.toolCalls,
            searchCitations: v.searchCitations,
            kbCitations: v.kbCitations,
            modelId: v.modelId,
            providerId: v.providerId,
            error: v.error,
            activeVariantIndex: index
          }
        })
      }
    })
    set({ conversations: next })
    await enqueueSaveConversations(next)
  },

  deleteMessage: async (conversationId, messageId) => {
    if (get().streamingByConv[conversationId]?.messageId === messageId) {
      await get().stopStreaming(conversationId)
    }
    const next = get().conversations.map((c) => {
      if (c.id !== conversationId) return c
      const remaining = c.messages.filter((m) => m.id !== messageId)
      return {
        ...c,
        messages: remaining,
        memoryTableCursorMsgId: reconcileCursorAfterRemoval(
          c.messages,
          remaining,
          c.memoryTableCursorMsgId
        ),
        updatedAt: Date.now()
      }
    })
    set({ conversations: next })
    await enqueueSaveConversations(next)
  },

  createKnowledgeBase: async (input) => {
    const kb: KnowledgeBase = {
      id: uid(),
      name: input.name,
      description: input.description,
      chunkSize: input.chunkSize ?? 600,
      chunkOverlap: input.chunkOverlap ?? 100,
      embeddingProviderId: input.embeddingProviderId,
      embeddingModelId: input.embeddingModelId,
      documents: [],
      chunks: [],
      createdAt: Date.now(),
      updatedAt: Date.now()
    }
    const next = [kb, ...get().knowledgeBases]
    const saved = await getBridge().saveKnowledgeBases(next)
    set({ knowledgeBases: saved })
    return kb
  },

  updateKnowledgeBase: async (kb) => {
    const next = get().knowledgeBases.map((item) => (item.id === kb.id ? kb : item))
    const saved = await getBridge().saveKnowledgeBases(next)
    set({ knowledgeBases: saved })
  },

  deleteKnowledgeBase: async (id) => {
    const nextKbs = get().knowledgeBases.filter((kb) => kb.id !== id)
    const saved = await getBridge().saveKnowledgeBases(nextKbs)
    const nextConvs = get().conversations.map((c) =>
      c.settings.kbIds?.includes(id)
        ? { ...c, settings: { ...c.settings, kbIds: c.settings.kbIds.filter((k) => k !== id) } }
        : c
    )
    set({ knowledgeBases: saved, conversations: nextConvs })
    await enqueueSaveConversations(nextConvs).catch(() => {})
  },

  addFileToKB: async (kbId) => {
    const updated = await getBridge().addFileToKB(kbId)
    if (!updated) return
    set({
      knowledgeBases: get().knowledgeBases.map((k) => (k.id === kbId ? updated : k))
    })
  },

  addUrlToKB: async (kbId, url) => {
    const updated = await getBridge().addUrlToKB(kbId, url)
    set({
      knowledgeBases: get().knowledgeBases.map((k) => (k.id === kbId ? updated : k))
    })
  },

  addTextToKB: async (kbId, title, content) => {
    const updated = await getBridge().addTextToKB(kbId, title, content)
    set({
      knowledgeBases: get().knowledgeBases.map((k) => (k.id === kbId ? updated : k))
    })
  },

  removeDocFromKB: async (kbId, docId) => {
    const updated = await getBridge().removeDocFromKB(kbId, docId)
    set({
      knowledgeBases: get().knowledgeBases.map((k) => (k.id === kbId ? updated : k))
    })
  },

  upsertMCPServer: async (server) => {
    const epochAtCall = storeEpoch
    const mySeq = ++mcpServersSeq
    set((s) => {
      const list = [...s.mcpServers]
      const idx = list.findIndex((item) => item.id === server.id)
      if (idx >= 0) list[idx] = server
      else list.push(server)
      return { mcpServers: list }
    })
    const run = async () => {
      if (storeEpoch !== epochAtCall) return
      const saved = await getBridge().saveMCPServers(get().mcpServers)
      if (storeEpoch === epochAtCall && mySeq === mcpServersSeq) {
        set({ mcpServers: saved })
      }
    }
    const task = saveMCPServersQueue.catch(() => {}).then(run)
    saveMCPServersQueue = task
    return task
  },

  deleteMCPServer: async (id) => {
    const epochAtCall = storeEpoch
    await getBridge().disconnectMCPServer(id).catch(() => undefined)
    if (storeEpoch !== epochAtCall) return
    const mySeq = ++mcpServersSeq
    let updatedConvs = false
    set((s) => {
      const list = s.mcpServers.filter((srv) => srv.id !== id)
      const nextConvs = s.conversations.map((c) => {
        if (!c.settings.mcpServerIds?.includes(id)) return c
        updatedConvs = true
        return {
          ...c,
          settings: {
            ...c.settings,
            mcpServerIds: c.settings.mcpServerIds.filter((m) => m !== id)
          }
        }
      })
      const nextStatuses = { ...s.mcpStatuses }
      delete nextStatuses[id]
      return {
        mcpServers: list,
        mcpStatuses: nextStatuses,
        ...(updatedConvs ? { conversations: nextConvs } : {})
      }
    })
    const run = async () => {
      if (storeEpoch !== epochAtCall) return
      const saved = await getBridge().saveMCPServers(get().mcpServers)
      if (storeEpoch === epochAtCall && mySeq === mcpServersSeq) {
        set({ mcpServers: saved })
      }
    }
    const task = saveMCPServersQueue.catch(() => {}).then(run)
    saveMCPServersQueue = task
    await task
    if (updatedConvs && storeEpoch === epochAtCall) {
      await enqueueSaveConversations(get().conversations).catch(() => {})
    }
  },

  connectMCPServer: async (server) => {
    const status = await getBridge().connectMCPServer(server)
    set((s) => ({ mcpStatuses: { ...s.mcpStatuses, [server.id]: status } }))
    return status
  },

  disconnectMCPServer: async (id) => {
    await getBridge().disconnectMCPServer(id)
    set((s) => ({
      mcpStatuses: {
        ...s.mcpStatuses,
        [id]: { id, connected: false, tools: [] }
      }
    }))
  },

  refreshMCPStatuses: async () => {
    const statuses = await getBridge().getMCPStatuses()
    const map: Record<string, MCPServerStatus> = {}
    for (const st of statuses) map[st.id] = st
    set({ mcpStatuses: map })
  },

  resolveApproval: async (approvalId, approved) => {
    try {
      await getBridge().resolveAgentApproval(approvalId, approved)
    } finally {
      set((s) => ({
        pendingApprovals: s.pendingApprovals.filter((a) => a.approvalId !== approvalId)
      }))
    }
  },

  importBackup: async () => {
    const snap = await getBridge().importFullBackup()
    if (snap) {
      await get().applySnapshot(snap)
    }
    return snap
  },

  restoreWebDAV: async (config) => {
    const snap = await getBridge().restoreWebDAV(config)
    await get().applySnapshot(snap)
    return snap
  },

  applySnapshot: async (snap) => {
    const bridge = getBridge()
    storeEpoch += 1
    const activeConvIds = Object.keys(get().streamingByConv)
    await Promise.allSettled(activeConvIds.map((cid) => get().stopStreaming(cid)))

    // Reject and clear all pending oneshot targets & timers
    for (const [reqId, target] of Array.from(streamTargets.entries())) {
      if (target.kind === 'oneshot') {
        clearOneShotTarget(reqId, new Error('应用状态已重置'))
      } else {
        streamTargets.delete(reqId)
      }
      void bridge.abortChatStream(reqId).catch(() => {})
    }
    autoTitleTargets.clear()
    clearPendingStreamChunk()
    memoryTableInFlight.clear()
    memoryTableBackoffByConv.clear()

    let conversations = snap.conversations ?? []
    if (conversations.length === 0) {
      const def = getActiveModel(snap.providers, snap.settings)
      const initialConv: Conversation = {
        id: uid(),
        title: '新对话',
        providerId: def.provider?.id,
        modelId: def.modelId,
        settings: {
          temperature: 0.7,
          contextMessages: 16,
          enableThinking: true,
          enableSearch: false,
          kbIds: [],
          mcpServerIds: []
        },
        messages: [],
        createdAt: Date.now(),
        updatedAt: Date.now()
      }
      conversations = [initialConv]
      await enqueueSaveConversations(conversations).catch(() => {})
    }

    const statuses = await bridge.getMCPStatuses().catch(() => [])
    const statusMap: Record<string, MCPServerStatus> = {}
    for (const st of statuses) statusMap[st.id] = st

    set({
      settings: snap.settings,
      providers: snap.providers,
      presets: snap.presets,
      snippets: snap.snippets,
      conversations,
      memories: snap.memories ?? [],
      activeConversationId: conversations[0]?.id ?? null,
      knowledgeBases: snap.knowledgeBases ?? [],
      mcpServers: snap.mcpServers ?? [],
      mcpStatuses: statusMap,
      streamingByConv: {},
      pendingApprovals: [],
      turnNoteByConv: {},
      memoryTableUndoByConv: {},
      memoryTableStatusByConv: {},
      quotedText: null,
      quotedTextByConv: {},
      promptPreviewOpen: false,
      memoryTableModalOpen: false,
      presetDrawerOpen: false,
      memoryDrawerOpen: false,
      workPanelOpen: false,
      quickSwitcherOpen: false,
      apiSetupModal: {
        open: false,
        conversationId: null,
        pendingText: '',
        pendingAttachments: []
      },
      composerClearRequest: null,
      subagentModal: { open: false, parentConversationId: null, forkedFromMessageId: undefined },
      artifact: { open: false, title: '', language: 'html', code: '' }
    })
  }
}))
