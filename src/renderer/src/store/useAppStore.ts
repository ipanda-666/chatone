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
import { DEFAULT_APP_SETTINGS } from '@shared/presets'
import { getBridge } from '@/lib/bridge'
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

function getActiveModel(
  providers: ProviderConfig[],
  settings: AppSettings,
  conv?: Conversation
): { provider?: ProviderConfig; modelId: string } {
  const pid = conv?.providerId || settings.defaultProviderId
  const mid = conv?.modelId || settings.defaultModelId
  let provider = providers.find((p) => p.id === pid && p.enabled)
  if (!provider) {
    provider = providers.find((p) => p.enabled && p.models.length > 0) ?? providers[0]
  }
  const modelId =
    mid && provider?.models.some((m) => m.id === mid)
      ? mid
      : provider?.models[0]?.id || mid || 'gpt-4o-mini'
  return { provider, modelId }
}

export interface AppStore {
  initialized: boolean
  activeTab: NavTab
  sidebarCollapsed: boolean
  workPanelOpen: boolean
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
  continueCompareInChat: (prompt: string, providerId: string, modelId: string, answer: string) => Promise<void>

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
  applySnapshot: (snapshot: AppStateSnapshot) => void
}

export const useAppStore = create<AppStore>((set, get) => ({
  initialized: false,
  activeTab: 'chat',
  sidebarCollapsed: false,
  workPanelOpen: false,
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
      await bridge.saveConversations(conversations)
    }

    const statuses = await bridge.getMCPStatuses().catch(() => [])
    const statusMap: Record<string, MCPServerStatus> = {}
    for (const s of statuses) statusMap[s.id] = s

    if (streamUnsubscribe) streamUnsubscribe()
    streamUnsubscribe = bridge.onChatStreamEvent((ev: ChatStreamEvent) => {
      const target = streamTargets.get(ev.requestId)
      if (!target) return

      if (target.kind === 'chat') {
        const { conversationId, messageId } = target
        set((state) => {
          const convs = state.conversations.map((c) => {
            if (c.id !== conversationId) return c
            const msgs = c.messages.map((m) => {
              if (m.id !== messageId) return m
              const updated = { ...m }
              if (ev.type === 'delta') {
                updated.content = (updated.content || '') + ev.text
              } else if (ev.type === 'reasoning') {
                updated.reasoning = (updated.reasoning || '') + ev.text
              } else if (ev.type === 'tool-call') {
                const list = [...(updated.toolCalls ?? [])]
                const idx = list.findIndex((t) => t.id === ev.toolCall.id)
                if (idx >= 0) list[idx] = ev.toolCall
                else list.push(ev.toolCall)
                updated.toolCalls = list
              } else if (ev.type === 'citations') {
                if (ev.searchCitations) updated.searchCitations = ev.searchCitations
                if (ev.kbCitations) updated.kbCitations = ev.kbCitations
              } else if (ev.type === 'done') {
                updated.reasoningDurationMs = ev.reasoningDurationMs
              } else if (ev.type === 'error') {
                updated.error = ev.error
              }
              if (updated.variants && updated.variants.length > 0) {
                const activeIdx = updated.activeVariantIndex ?? updated.variants.length - 1
                const nextVariants = [...updated.variants]
                nextVariants[activeIdx] = {
                  content: updated.content,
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
                updated.variants = nextVariants
              }
              return updated
            })
            return { ...c, messages: msgs, updatedAt: Date.now() }
          })

          const nextStreaming = { ...state.streamingByConv }
          if (ev.type === 'done' || ev.type === 'error') {
            delete nextStreaming[conversationId]
          }
          return { conversations: convs, streamingByConv: nextStreaming }
        })

        if (ev.type === 'done' || ev.type === 'error') {
          streamTargets.delete(ev.requestId)
          void bridge.saveConversations(get().conversations)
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
                if (ev.type === 'reasoning') return { ...t, reasoning: (t.reasoning ?? '') + ev.text }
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
  },

  setActiveTab: (activeTab) => set({ activeTab }),
  toggleSidebar: () => set((s) => ({ sidebarCollapsed: !s.sidebarCollapsed })),
  setWorkPanelOpen: (workPanelOpen) => set({ workPanelOpen }),
  setQuickSwitcherOpen: (quickSwitcherOpen) => set({ quickSwitcherOpen }),
  openArtifact: (title, language, code) => set({ artifact: { open: true, title, language, code } }),
  closeArtifact: () => set((s) => ({ artifact: { ...s.artifact, open: false } })),
  setQuotedText: (quotedText) => set({ quotedText }),

  updateSettings: async (patch) => {
    const next = { ...get().settings, ...patch }
    set({ settings: next })
    await getBridge().saveSettings(next)
  },

  upsertProvider: async (provider) => {
    const list = [...get().providers]
    const idx = list.findIndex((p) => p.id === provider.id)
    if (idx >= 0) list[idx] = provider
    else list.push(provider)
    set({ providers: list })
    await getBridge().saveProviders(list)
  },

  deleteProvider: async (id) => {
    const list = get().providers.filter((p) => p.id !== id)
    set({ providers: list })
    await getBridge().saveProviders(list)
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
    set({ presets: list })
    await getBridge().savePresets(list)
  },

  deletePreset: async (id) => {
    const list = get().presets.filter((p) => p.id !== id)
    set({ presets: list })
    await getBridge().savePresets(list)
  },

  upsertSnippet: async (snippet) => {
    const list = [...get().snippets]
    const idx = list.findIndex((s) => s.id === snippet.id)
    if (idx >= 0) list[idx] = snippet
    else list.push(snippet)
    set({ snippets: list })
    await getBridge().saveSnippets(list)
  },

  deleteSnippet: async (id) => {
    const list = get().snippets.filter((s) => s.id !== id)
    set({ snippets: list })
    await getBridge().saveSnippets(list)
  },

  createConversation: async (opts) => {
    const { providers, settings, conversations } = get()
    const def = getActiveModel(providers, settings)
    const preset = opts?.preset
    const conv: Conversation = {
      id: uid(),
      title: opts?.title || (preset ? `${preset.icon} ${preset.name}` : '新对话'),
      providerId: opts?.providerId || preset?.defaultProviderId || def.provider?.id,
      modelId: opts?.modelId || preset?.defaultModelId || def.modelId,
      settings: {
        systemPrompt: preset?.systemPrompt ?? '',
        presetId: preset?.id,
        temperature: preset?.temperature ?? 0.7,
        maxTokens: preset?.maxTokens,
        contextMessages: preset?.contextMessages ?? 16,
        enableThinking: preset?.enableThinking ?? true,
        enableSearch: preset?.enableSearch ?? false,
        kbIds: [],
        mcpServerIds: []
      },
      messages: [],
      createdAt: Date.now(),
      updatedAt: Date.now()
    }
    const next = [conv, ...conversations]
    set({ conversations: next, activeConversationId: conv.id, activeTab: 'chat' })
    await getBridge().saveConversations(next)
    return conv
  },

  selectConversation: (id) => set({ activeConversationId: id, activeTab: 'chat' }),

  deleteConversation: async (id) => {
    const next = get().conversations.filter((c) => c.id !== id)
    let activeId = get().activeConversationId
    if (activeId === id) {
      activeId = next[0]?.id ?? null
    }
    set({ conversations: next, activeConversationId: activeId })
    await getBridge().saveConversations(next)
  },

  renameConversation: async (id, title) => {
    const next = get().conversations.map((c) =>
      c.id === id ? { ...c, title: title.trim() || c.title, updatedAt: Date.now() } : c
    )
    set({ conversations: next })
    await getBridge().saveConversations(next)
  },

  togglePinConversation: async (id) => {
    const next = get().conversations.map((c) =>
      c.id === id ? { ...c, pinned: !c.pinned, updatedAt: Date.now() } : c
    )
    set({ conversations: next })
    await getBridge().saveConversations(next)
  },

  updateConversationSettings: async (id, patch) => {
    const next = get().conversations.map((c) =>
      c.id === id
        ? { ...c, settings: { ...c.settings, ...patch }, updatedAt: Date.now() }
        : c
    )
    set({ conversations: next })
    await getBridge().saveConversations(next)
  },

  setConversationModel: async (id, providerId, modelId) => {
    const next = get().conversations.map((c) =>
      c.id === id ? { ...c, providerId, modelId, updatedAt: Date.now() } : c
    )
    set({ conversations: next })
    await getBridge().saveConversations(next)
  },

  sendMessage: async (conversationId, text, attachments = []) => {
    const state = get()
    const conv = state.conversations.find((c) => c.id === conversationId)
    if (!conv) return
    const { provider, modelId } = getActiveModel(state.providers, state.settings, conv)
    if (!provider) return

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

    await getBridge().saveConversations(nextConvs)

    try {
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
        delete nextStream[conversationId]
        return {
          streamingByConv: nextStream,
          conversations: s.conversations.map((c) =>
            c.id === conversationId
              ? {
                  ...c,
                  messages: c.messages.map((m) =>
                    m.id === assistantMsg.id ? { ...m, error: msg } : m
                  )
                }
              : c
          )
        }
      })
    }
  },

  stopStreaming: async (conversationId) => {
    const active = get().streamingByConv[conversationId]
    if (!active) return
    await getBridge().abortChatStream(active.requestId)
    streamTargets.delete(active.requestId)
    set((s) => {
      const next = { ...s.streamingByConv }
      delete next[conversationId]
      return { streamingByConv: next }
    })
    await getBridge().saveConversations(get().conversations)
  },

  regenerateMessage: async (conversationId, assistantMessageId, overrideModel) => {
    const state = get()
    const conv = state.conversations.find((c) => c.id === conversationId)
    if (!conv) return
    const targetIdx = conv.messages.findIndex((m) => m.id === assistantMessageId)
    if (targetIdx < 0) return

    const providerId = overrideModel?.providerId ?? conv.providerId
    const resolved = getActiveModel(state.providers, state.settings, {
      ...conv,
      providerId,
      modelId: overrideModel?.modelId ?? conv.modelId
    })
    if (!resolved.provider) return

    const historyToSend = conv.messages.slice(0, targetIdx)
    const requestId = uid()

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
          activeVariantIndex: existingVariants.length - 1
        }
      })
      return { ...c, messages: msgs, updatedAt: Date.now() }
    })

    streamTargets.set(requestId, {
      kind: 'chat',
      conversationId,
      messageId: assistantMessageId,
      startedAt: Date.now()
    })

    set((s) => ({
      conversations: nextConvs,
      streamingByConv: {
        ...s.streamingByConv,
        [conversationId]: { requestId, messageId: assistantMessageId }
      }
    }))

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
  },

  editAndResendMessage: async (conversationId, userMessageId, newContent) => {
    const state = get()
    const conv = state.conversations.find((c) => c.id === conversationId)
    if (!conv) return
    const idx = conv.messages.findIndex((m) => m.id === userMessageId)
    if (idx < 0) return

    const kept = conv.messages.slice(0, idx)
    const original = conv.messages[idx]
    const nextConvs = state.conversations.map((c) =>
      c.id === conversationId ? { ...c, messages: kept, updatedAt: Date.now() } : c
    )
    set({ conversations: nextConvs })
    await get().sendMessage(conversationId, newContent, original.attachments)
  },

  switchMessageVariant: async (conversationId, messageId, index) => {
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
    await getBridge().saveConversations(next)
  },

  deleteMessage: async (conversationId, messageId) => {
    const next = get().conversations.map((c) =>
      c.id === conversationId
        ? { ...c, messages: c.messages.filter((m) => m.id !== messageId), updatedAt: Date.now() }
        : c
    )
    set({ conversations: next })
    await getBridge().saveConversations(next)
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
        const provider = state.providers.find((p) => p.id === target.providerId)
        if (!provider) return
        const requestId = target.id
        streamTargets.set(requestId, {
          kind: 'compare',
          sessionId,
          targetId: target.id,
          startedAt: Date.now()
        })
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
      })
    )
  },

  stopCompareSession: async (sessionId) => {
    const sess = get().compareSessions.find((s) => s.id === sessionId)
    if (!sess) return
    await Promise.all(
      sess.targets.map(async (t) => {
        if (t.status === 'streaming') {
          await getBridge().abortChatStream(t.id)
          streamTargets.delete(t.id)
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
    await getBridge().saveConversations(next)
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
    set({ knowledgeBases: next })
    await getBridge().saveKnowledgeBases(next)
    return kb
  },

  updateKnowledgeBase: async (kb) => {
    const next = get().knowledgeBases.map((item) => (item.id === kb.id ? kb : item))
    set({ knowledgeBases: next })
    await getBridge().saveKnowledgeBases(next)
  },

  deleteKnowledgeBase: async (id) => {
    const next = get().knowledgeBases.filter((kb) => kb.id !== id)
    set({ knowledgeBases: next })
    await getBridge().saveKnowledgeBases(next)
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
    set({ mcpServers: list })
    await getBridge().saveMCPServers(list)
  },

  deleteMCPServer: async (id) => {
    await getBridge().disconnectMCPServer(id).catch(() => undefined)
    const list = get().mcpServers.filter((s) => s.id !== id)
    set({ mcpServers: list })
    await getBridge().saveMCPServers(list)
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
    await getBridge().resolveAgentApproval(approvalId, approved)
    set((s) => ({
      pendingApprovals: s.pendingApprovals.filter((a) => a.approvalId !== approvalId)
    }))
  },

  applySnapshot: (snap) => {
    set({
      settings: snap.settings,
      providers: snap.providers,
      presets: snap.presets,
      snippets: snap.snippets,
      conversations: snap.conversations,
      activeConversationId: snap.conversations[0]?.id ?? null,
      knowledgeBases: snap.knowledgeBases,
      mcpServers: snap.mcpServers
    })
  }
}))
