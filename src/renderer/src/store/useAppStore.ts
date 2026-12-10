import { create } from 'zustand'
import type {
  AgentApprovalRequest,
  AppSettings,
  AppStateSnapshot,
  AssistantPreset,
  Attachment,
  ChatMessage,
  ChatStreamEvent,
  CompareSession,
  Conversation,
  ConversationSettings,
  KnowledgeBase,
  MCPServerConfig,
  MCPServerStatus,
  ModelInfo,
  ProviderConfig,
  SlashSnippet
} from '@shared/types'
import { applyPromptVariables, DEFAULT_APP_SETTINGS } from '@shared/presets'
import { getBridge } from '@/lib/bridge'
import { cloneEntries, cloneTriggers } from '@/lib/presetUtils'
import { uid } from '@/lib/utils'

export type NavTab = 'chat' | 'compare' | 'presets' | 'knowledge' | 'mcp' | 'settings'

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

interface CompareStreamTarget {
  kind: 'compare'
  sessionId: string
  targetId: string
  startedAt: number
}

type ActiveStreamTarget = StreamingTarget | CompareStreamTarget

const streamTargets = new Map<string, ActiveStreamTarget>()
let streamUnsubscribe: (() => void) | null = null
let approvalUnsubscribe: (() => void) | null = null
let mcpStatusUnsubscribe: (() => void) | null = null
let bootstrapPromise: Promise<void> | null = null
let saveConvQueue: Promise<unknown> = Promise.resolve()

function enqueueSaveConversations(conversations: Conversation[]): Promise<void> {
  const snapshot = conversations
  saveConvQueue = saveConvQueue
    .catch(() => {})
    .then(() => getBridge().saveConversations(snapshot))
  return saveConvQueue as Promise<void>
}

function getActiveModel(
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
  sidebarCollapsed: boolean
  workPanelOpen: boolean
  presetDrawerOpen: boolean
  quickSwitcherOpen: boolean
  artifact: ArtifactState
  quotedText: string | null

  settings: AppSettings
  providers: ProviderConfig[]
  presets: AssistantPreset[]
  snippets: SlashSnippet[]
  conversations: Conversation[]
  activeConversationId: string | null
  knowledgeBases: KnowledgeBase[]
  mcpServers: MCPServerConfig[]
  mcpStatuses: Record<string, MCPServerStatus>
  streamingByConv: Record<string, { requestId: string; messageId: string }>
  pendingApprovals: AgentApprovalRequest[]
  compareSessions: CompareSession[]

  bootstrap: () => Promise<void>
  setActiveTab: (tab: NavTab) => void
  toggleSidebar: () => void
  setWorkPanelOpen: (open: boolean) => void
  setPresetDrawerOpen: (open: boolean) => void
  setQuickSwitcherOpen: (open: boolean) => void
  openArtifact: (title: string, language: string, code: string) => void
  closeArtifact: () => void
  setQuotedText: (text: string | null) => void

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
  setConversationModel: (id: string, providerId: string, modelId: string) => Promise<void>

  sendMessage: (conversationId: string, text: string, attachments?: Attachment[]) => Promise<void>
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

  runComparePrompt: (
    prompt: string,
    targets: Array<{ providerId: string; modelId: string; label: string }>
  ) => Promise<void>
  stopCompareSession: (sessionId: string) => Promise<void>
  continueCompareInChat: (
    prompt: string,
    providerId: string,
    modelId: string,
    answer: string
  ) => Promise<void>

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
  sidebarCollapsed: false,
  workPanelOpen: false,
  presetDrawerOpen: false,
  quickSwitcherOpen: false,
  artifact: { open: false, title: '', language: 'html', code: '' },
  quotedText: null,

  settings: DEFAULT_APP_SETTINGS,
  providers: [],
  presets: [],
  snippets: [],
  conversations: [],
  activeConversationId: null,
  knowledgeBases: [],
  mcpServers: [],
  mcpStatuses: {},
  streamingByConv: {},
  pendingApprovals: [],
  compareSessions: [],

  bootstrap: async () => {
    if (get().initialized) return
    if (bootstrapPromise) return bootstrapPromise

    bootstrapPromise = (async () => {
      const bridge = getBridge()
      const snap = await bridge.getBootstrap()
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
        await enqueueSaveConversations(conversations)
      }

      const statuses = await bridge.getMCPStatuses().catch(() => [])
      const statusMap: Record<string, MCPServerStatus> = {}
      for (const s of statuses) statusMap[s.id] = s

      if (streamUnsubscribe) streamUnsubscribe()
      streamUnsubscribe = bridge.onChatStreamEvent((ev: ChatStreamEvent) => {
        const target = streamTargets.get(ev.requestId)
        if (!target) return

        if (target.kind === 'chat') {
          const { conversationId, messageId, variantIndex } = target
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
                  toolCalls: updated.toolCalls,
                  searchCitations: updated.searchCitations,
                  kbCitations: updated.kbCitations,
                  modelId: updated.modelId,
                  providerId: updated.providerId,
                  createdAt: updated.createdAt,
                  error: updated.error
                }

                const nextVar = { ...targetVar }
                if (ev.type === 'delta') {
                  nextVar.content = (nextVar.content || '') + ev.text
                } else if (ev.type === 'reasoning') {
                  nextVar.reasoning = (nextVar.reasoning || '') + ev.text
                } else if (ev.type === 'tool-call') {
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
                } else if (ev.type === 'error') {
                  nextVar.error = ev.error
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
            if (
              (ev.type === 'done' || ev.type === 'error') &&
              nextStreaming[conversationId]?.requestId === ev.requestId
            ) {
              delete nextStreaming[conversationId]
            }
            return { conversations: convs, streamingByConv: nextStreaming }
          })

          if (ev.type === 'done' || ev.type === 'error') {
            streamTargets.delete(ev.requestId)
            void enqueueSaveConversations(get().conversations).catch(() => {})
          }
        } else {
          set((state) => ({
            compareSessions: state.compareSessions.map((sess) => {
              if (sess.id !== target.sessionId) return sess
              return {
                ...sess,
                targets: sess.targets.map((t) => {
                  if (t.id !== target.targetId) return t
                  if (ev.type === 'delta') return { ...t, content: t.content + ev.text }
                  if (ev.type === 'reasoning')
                    return { ...t, reasoning: (t.reasoning ?? '') + ev.text }
                  if (ev.type === 'done') return { ...t, status: 'done', durationMs: ev.durationMs }
                  if (ev.type === 'error') return { ...t, status: 'error', error: ev.error }
                  return t
                })
              }
            })
          }))
          if (ev.type === 'done' || ev.type === 'error') {
            streamTargets.delete(ev.requestId)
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

      set({
        initialized: true,
        settings: snap.settings,
        providers: snap.providers,
        presets: snap.presets,
        snippets: snap.snippets,
        conversations,
        activeConversationId: conversations[0]?.id ?? null,
        knowledgeBases: snap.knowledgeBases ?? [],
        mcpServers: snap.mcpServers ?? [],
        mcpStatuses: statusMap
      })
    })().finally(() => {
      bootstrapPromise = null
    })

    return bootstrapPromise
  },

  setActiveTab: (activeTab) => set({ activeTab }),
  toggleSidebar: () => set((s) => ({ sidebarCollapsed: !s.sidebarCollapsed })),
  setWorkPanelOpen: (workPanelOpen) => set({ workPanelOpen }),
  setPresetDrawerOpen: (presetDrawerOpen) => set({ presetDrawerOpen }),
  setQuickSwitcherOpen: (quickSwitcherOpen) => set({ quickSwitcherOpen }),
  openArtifact: (title, language, code) => set({ artifact: { open: true, title, language, code } }),
  closeArtifact: () => set((s) => ({ artifact: { ...s.artifact, open: false } })),
  setQuotedText: (quotedText) => set({ quotedText }),

  updateSettings: async (patch) => {
    const next = { ...get().settings, ...patch }
    const saved = await getBridge().saveSettings(next)
    set({ settings: saved })
  },

  upsertProvider: async (provider) => {
    const list = [...get().providers]
    const idx = list.findIndex((p) => p.id === provider.id)
    if (idx >= 0) list[idx] = provider
    else list.push(provider)
    const saved = await getBridge().saveProviders(list)
    set({ providers: saved })
  },

  deleteProvider: async (id) => {
    const list = get().providers.filter((p) => p.id !== id)
    const saved = await getBridge().saveProviders(list)
    set({ providers: saved })
    if (get().settings.defaultProviderId === id) {
      const nextDefault = list.find((p) => p.enabled)
      await get().updateSettings({
        defaultProviderId: nextDefault?.id ?? '',
        defaultModelId: nextDefault?.models[0]?.id ?? ''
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
    const list = [...get().presets]
    const idx = list.findIndex((p) => p.id === preset.id)
    if (idx >= 0) list[idx] = preset
    else list.unshift(preset)
    const saved = await getBridge().savePresets(list)
    set({ presets: saved })
  },

  deletePreset: async (id) => {
    const list = get().presets.filter((p) => p.id !== id)
    const saved = await getBridge().savePresets(list)
    set({ presets: saved })
  },

  togglePinPreset: async (id) => {
    const list = get().presets.map((p) => (p.id === id ? { ...p, pinned: !p.pinned } : p))
    const saved = await getBridge().savePresets(list)
    set({ presets: saved })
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
      quickReplies: preset.quickReplies ? [...preset.quickReplies] : undefined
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
          content: applyPromptVariables(preset.firstMessage.trim(), 'Desktop', {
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

  upsertSnippet: async (snippet) => {
    const list = [...get().snippets]
    const idx = list.findIndex((s) => s.id === snippet.id)
    if (idx >= 0) list[idx] = snippet
    else list.push(snippet)
    const saved = await getBridge().saveSnippets(list)
    set({ snippets: saved })
  },

  deleteSnippet: async (id) => {
    const list = get().snippets.filter((s) => s.id !== id)
    const saved = await getBridge().saveSnippets(list)
    set({ snippets: saved })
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
              content: applyPromptVariables(preset.firstMessage.trim(), 'Desktop', {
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
    set({ conversations: next, activeConversationId: conv.id, activeTab: 'chat' })
    await enqueueSaveConversations(next)
    return conv
  },

  selectConversation: (id) => set({ activeConversationId: id, activeTab: 'chat' }),

  deleteConversation: async (id) => {
    if (get().streamingByConv[id]) {
      await get().stopStreaming(id)
    }
    const next = get().conversations.filter((c) => c.id !== id)
    let activeId = get().activeConversationId
    if (activeId === id) {
      activeId = next[0]?.id ?? null
    }
    set((s) => ({
      conversations: next,
      activeConversationId: activeId,
      pendingApprovals: s.pendingApprovals
    }))
    await enqueueSaveConversations(next)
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

  setConversationModel: async (id, providerId, modelId) => {
    const next = get().conversations.map((c) =>
      c.id === id ? { ...c, providerId, modelId, updatedAt: Date.now() } : c
    )
    set({ conversations: next })
    await enqueueSaveConversations(next)
  },

  sendMessage: async (conversationId, text, attachments = []) => {
    if (get().streamingByConv[conversationId]) {
      await get().stopStreaming(conversationId)
    }
    const state = get()
    const conv = state.conversations.find((c) => c.id === conversationId)
    if (!conv) return
    const { provider, modelId } = getActiveModel(state.providers, state.settings, conv)
    if (!provider || !modelId) {
      throw new Error('当前没有可用的模型服务商，请先在「设置 → 模型服务商」中启用并配置 API Key。')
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
      quotedText: null,
      streamingByConv: {
        ...s.streamingByConv,
        [conversationId]: { requestId, messageId: assistantMsg.id }
      }
    }))

    try {
      await enqueueSaveConversations(nextConvs)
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
        webSearchConfig: state.settings.webSearch
      })
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      streamTargets.delete(requestId)
      set((s) => {
        const nextStream = { ...s.streamingByConv }
        if (nextStream[conversationId]?.requestId === requestId) {
          delete nextStream[conversationId]
        }
        return {
          streamingByConv: nextStream,
          conversations: s.conversations.map((c) =>
            c.id === conversationId
              ? {
                  ...c,
                  messages: c.messages.map((m) =>
                    m.id === assistantMsg.id
                      ? {
                          ...m,
                          error: msg,
                          variants: m.variants?.map((v, i) => (i === 0 ? { ...v, error: msg } : v))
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

  stopStreaming: async (conversationId) => {
    const active = get().streamingByConv[conversationId]
    if (!active) return
    try {
      await getBridge().abortChatStream(active.requestId)
    } catch {
      // ignore abort IPC failures
    } finally {
      streamTargets.delete(active.requestId)
      set((s) => {
        const next = { ...s.streamingByConv }
        if (next[conversationId]?.requestId === active.requestId) {
          delete next[conversationId]
        }
        return { streamingByConv: next }
      })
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
    if (!resolved.provider || !resolved.modelId) {
      throw new Error('当前没有可用的模型服务商')
    }

    const historyToSend = conv.messages.slice(0, targetIdx)
    const requestId = uid()
    let targetVariantIndex = 0

    const nextConvs = state.conversations.map((c) => {
      if (c.id !== conversationId) return c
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
      return { ...c, messages: msgs, updatedAt: Date.now() }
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

    try {
      await enqueueSaveConversations(nextConvs)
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
        webSearchConfig: state.settings.webSearch
      })
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      streamTargets.delete(requestId)
      set((s) => {
        const nextStream = { ...s.streamingByConv }
        if (nextStream[conversationId]?.requestId === requestId) {
          delete nextStream[conversationId]
        }
        return {
          streamingByConv: nextStream,
          conversations: s.conversations.map((c) =>
            c.id === conversationId
              ? {
                  ...c,
                  messages: c.messages.map((m) =>
                    m.id === assistantMessageId
                      ? {
                          ...m,
                          error: msg,
                          variants: m.variants?.map((v, i) =>
                            i === targetVariantIndex ? { ...v, error: msg } : v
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
    if (get().streamingByConv[conversationId]) {
      await get().stopStreaming(conversationId)
    }
    const state = get()
    const conv = state.conversations.find((c) => c.id === conversationId)
    if (!conv) return
    const idx = conv.messages.findIndex((m) => m.id === userMessageId)
    if (idx < 0) return

    const { provider, modelId } = getActiveModel(state.providers, state.settings, conv)
    if (!provider || !modelId) {
      throw new Error('当前没有可用的模型服务商，无法重新发送')
    }

    const kept = conv.messages.slice(0, idx)
    const original = conv.messages[idx]
    const nextConvs = state.conversations.map((c) =>
      c.id === conversationId ? { ...c, messages: kept, updatedAt: Date.now() } : c
    )
    set({ conversations: nextConvs })
    await get().sendMessage(conversationId, newContent, original.attachments)
  },

  switchMessageVariant: async (conversationId, messageId, index) => {
    if (get().streamingByConv[conversationId]?.messageId === messageId) return
    const next = get().conversations.map((c) => {
      if (c.id !== conversationId) return c
      return {
        ...c,
        messages: c.messages.map((m) => {
          if (m.id !== messageId || !m.variants || !m.variants[index]) return m
          const v = m.variants[index]
          return {
            ...m,
            content: v.content,
            reasoning: v.reasoning,
            reasoningDurationMs: v.reasoningDurationMs,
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
    const next = get().conversations.map((c) =>
      c.id === conversationId
        ? { ...c, messages: c.messages.filter((m) => m.id !== messageId), updatedAt: Date.now() }
        : c
    )
    set({ conversations: next })
    await enqueueSaveConversations(next)
  },

  runComparePrompt: async (prompt, targets) => {
    const state = get()
    const sessionId = uid()
    const compareTargets = targets.map((t) => ({
      id: uid(),
      providerId: t.providerId,
      modelId: t.modelId,
      label: t.label,
      content: '',
      reasoning: '',
      status: 'streaming' as const
    }))

    const session: CompareSession = {
      id: sessionId,
      prompt,
      targets: compareTargets,
      createdAt: Date.now()
    }

    set((s) => ({ compareSessions: [session, ...s.compareSessions] }))

    const userMsg: ChatMessage = {
      id: uid(),
      role: 'user',
      content: prompt,
      createdAt: Date.now()
    }

    await Promise.all(
      compareTargets.map(async (target) => {
        const markError = (errMsg: string) => {
          streamTargets.delete(target.id)
          set((s) => ({
            compareSessions: s.compareSessions.map((sess) =>
              sess.id === sessionId
                ? {
                    ...sess,
                    targets: sess.targets.map((t) =>
                      t.id === target.id ? { ...t, status: 'error', error: errMsg } : t
                    )
                  }
                : sess
            )
          }))
        }

        const provider = state.providers.find((p) => p.id === target.providerId && p.enabled)
        if (!provider) {
          markError('模型服务商未启用或已被删除')
          return
        }

        const requestId = target.id
        streamTargets.set(requestId, {
          kind: 'compare',
          sessionId,
          targetId: target.id,
          startedAt: Date.now()
        })

        try {
          await getBridge().startChatStream({
            requestId,
            conversationId: sessionId,
            provider,
            modelId: target.modelId,
            messages: [userMsg],
            settings: { temperature: 0.7, enableThinking: true },
            globalSystemPrompt: state.settings.useGlobalSystemPrompt
              ? state.settings.globalSystemPrompt
              : '',
            webSearchConfig: state.settings.webSearch
          })
        } catch (err) {
          markError(err instanceof Error ? err.message : String(err))
        }
      })
    )
  },

  stopCompareSession: async (sessionId) => {
    const sess = get().compareSessions.find((s) => s.id === sessionId)
    if (!sess) return
    await Promise.allSettled(
      sess.targets.map(async (t) => {
        if (t.status === 'streaming') {
          try {
            await getBridge().abortChatStream(t.id)
          } finally {
            streamTargets.delete(t.id)
          }
        }
      })
    )
    set((s) => ({
      compareSessions: s.compareSessions.map((item) =>
        item.id === sessionId
          ? {
              ...item,
              targets: item.targets.map((t) =>
                t.status === 'streaming' ? { ...t, status: 'done' } : t
              )
            }
          : item
      )
    }))
  },

  continueCompareInChat: async (prompt, providerId, modelId, answer) => {
    const conv = await get().createConversation({
      title: `对比延续: ${prompt.slice(0, 18)}`,
      providerId,
      modelId
    })
    const msgs: ChatMessage[] = [
      { id: uid(), role: 'user', content: prompt, createdAt: Date.now() },
      {
        id: uid(),
        role: 'assistant',
        content: answer,
        providerId,
        modelId,
        createdAt: Date.now()
      }
    ]
    const next = get().conversations.map((c) => (c.id === conv.id ? { ...c, messages: msgs } : c))
    set({ conversations: next, activeConversationId: conv.id, activeTab: 'chat' })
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
    const list = [...get().mcpServers]
    const idx = list.findIndex((s) => s.id === server.id)
    if (idx >= 0) list[idx] = server
    else list.push(server)
    const saved = await getBridge().saveMCPServers(list)
    set({ mcpServers: saved })
  },

  deleteMCPServer: async (id) => {
    await getBridge().disconnectMCPServer(id).catch(() => undefined)
    const list = get().mcpServers.filter((s) => s.id !== id)
    const saved = await getBridge().saveMCPServers(list)
    const nextConvs = get().conversations.map((c) =>
      c.settings.mcpServerIds?.includes(id)
        ? {
            ...c,
            settings: {
              ...c.settings,
              mcpServerIds: c.settings.mcpServerIds.filter((m) => m !== id)
            }
          }
        : c
    )
    set((s) => {
      const nextStatuses = { ...s.mcpStatuses }
      delete nextStatuses[id]
      return { mcpServers: saved, mcpStatuses: nextStatuses, conversations: nextConvs }
    })
    await enqueueSaveConversations(nextConvs).catch(() => {})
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
    const activeConvIds = Object.keys(get().streamingByConv)
    const activeCompareIds = get().compareSessions.map((s) => s.id)
    await Promise.allSettled([
      ...activeConvIds.map((cid) => get().stopStreaming(cid)),
      ...activeCompareIds.map((sid) => get().stopCompareSession(sid))
    ])
    streamTargets.clear()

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
      activeConversationId: conversations[0]?.id ?? null,
      knowledgeBases: snap.knowledgeBases ?? [],
      mcpServers: snap.mcpServers ?? [],
      mcpStatuses: statusMap,
      streamingByConv: {},
      pendingApprovals: [],
      compareSessions: [],
      quotedText: null,
      artifact: { open: false, title: '', language: 'html', code: '' }
    })
  }
}))
