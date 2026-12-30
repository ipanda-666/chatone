import React, { useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import {
  ArrowDown,
  ArrowLeft,
  ArrowUp,
  Bot,
  Brain,
  BrainCircuit,
  Check,
  ChevronDown,
  Code2,
  CornerUpLeft,
  Download,
  Eye,
  FolderOpen,
  GitBranch,
  KeyRound,
  Loader2,
  Minimize2,
  MessageSquarePlus,
  MoreHorizontal,
  Palette,
  PanelLeftOpen,
  Search,
  SlidersHorizontal,
  Sparkles,
  Wrench,
  X
} from 'lucide-react'
import { assemblePromptPreview, detectRuntimeOsName } from '@shared/promptAssembly'
import { providerNeedsApiKey } from '@shared/presets'
import type { AssistantPreset } from '@shared/types'
import { getActiveModel, useAppStore } from '@/store/useAppStore'
import { getBridge } from '@/lib/bridge'
import { THEME_PACKS } from '@/lib/beautifyPacks'
import { cn } from '@/lib/utils'
import { Composer } from './Composer'
import { MessageItem } from './MessageItem'
import { MemoryTableModal } from '@/components/modals/MemoryTableModal'
import { PromptPreviewModal } from '@/components/modals/PromptPreviewModal'

export const ChatView: React.FC = () => {
  const conversations = useAppStore((s) => s.conversations)
  const memories = useAppStore((s) => s.memories)
  const activeConversationId = useAppStore((s) => s.activeConversationId)
  const providers = useAppStore((s) => s.providers)
  const presets = useAppStore((s) => s.presets)
  const settings = useAppStore((s) => s.settings)
  const streamingByConv = useAppStore((s) => s.streamingByConv)
  const artifact = useAppStore((s) => s.artifact)
  const workPanelOpen = useAppStore((s) => s.workPanelOpen)
  const presetDrawerOpen = useAppStore((s) => s.presetDrawerOpen)
  const memoryDrawerOpen = useAppStore((s) => s.memoryDrawerOpen)
  const promptPreviewOpen = useAppStore((s) => s.promptPreviewOpen)
  const memoryTableModalOpen = useAppStore((s) => s.memoryTableModalOpen)
  const turnNoteByConv = useAppStore((s) => s.turnNoteByConv)
  const memoryTableStatus = useAppStore((s) =>
    s.activeConversationId ? s.memoryTableStatusByConv[s.activeConversationId] : undefined
  )

  const setActiveTab = useAppStore((s) => s.setActiveTab)
  const setSettingsTab = useAppStore((s) => s.setSettingsTab)
  const updateSettings = useAppStore((s) => s.updateSettings)
  const sendMessage = useAppStore((s) => s.sendMessage)
  const createConversation = useAppStore((s) => s.createConversation)
  const selectConversation = useAppStore((s) => s.selectConversation)
  const setConversationModel = useAppStore((s) => s.setConversationModel)
  const updateConversationSettings = useAppStore((s) => s.updateConversationSettings)
  const applyPresetToConversation = useAppStore((s) => s.applyPresetToConversation)
  const openArtifact = useAppStore((s) => s.openArtifact)
  const closeArtifact = useAppStore((s) => s.closeArtifact)
  const setWorkPanelOpen = useAppStore((s) => s.setWorkPanelOpen)
  const setPresetDrawerOpen = useAppStore((s) => s.setPresetDrawerOpen)
  const setMemoryDrawerOpen = useAppStore((s) => s.setMemoryDrawerOpen)
  const setPromptPreviewOpen = useAppStore((s) => s.setPromptPreviewOpen)
  const setMemoryTableModalOpen = useAppStore((s) => s.setMemoryTableModalOpen)
  const toggleSidebar = useAppStore((s) => s.toggleSidebar)
  const openSubagentModal = useAppStore((s) => s.openSubagentModal)
  const handoffSubagentToParent = useAppStore((s) => s.handoffSubagentToParent)
  const compactConversationHistory = useAppStore((s) => s.compactConversationHistory)

  const activeConv = useMemo(
    () => conversations.find((c) => c.id === activeConversationId) ?? null,
    [conversations, activeConversationId]
  )

  const [modelDropdownOpen, setModelDropdownOpen] = useState(false)
  const [modelSearch, setModelSearch] = useState('')
  const [paramsOpen, setParamsOpen] = useState(false)
  const [tokenPopoverOpen, setTokenPopoverOpen] = useState(false)
  const [moreMenuOpen, setMoreMenuOpen] = useState(false)
  const [compactBusy, setCompactBusy] = useState(false)
  const [themeMenuOpen, setThemeMenuOpen] = useState(false)
  const [exportOpen, setExportOpen] = useState(false)
  const [exportStatus, setExportStatus] = useState<string | null>(null)
  const [handoffBusy, setHandoffBusy] = useState(false)
  const [showScrollBottom, setShowScrollBottom] = useState(false)
  const [findOpen, setFindOpen] = useState(false)
  const [findQuery, setFindQuery] = useState('')
  const [findIndex, setFindIndex] = useState(0)
  const [wallpaperFailedUrl, setWallpaperFailedUrl] = useState<string | null>(null)
  const [isMobileViewport, setIsMobileViewport] = useState(() =>
    typeof window !== 'undefined' ? window.innerWidth < 768 : false
  )

  const modelRef = useRef<HTMLDivElement>(null)
  const modelPortalRef = useRef<HTMLDivElement>(null)
  const paramsRef = useRef<HTMLDivElement>(null)
  const paramsPortalRef = useRef<HTMLDivElement>(null)
  const tokenRef = useRef<HTMLDivElement>(null)
  const tokenPortalRef = useRef<HTMLDivElement>(null)
  const themeMenuRef = useRef<HTMLDivElement>(null)
  const themeMenuPortalRef = useRef<HTMLDivElement>(null)
  const exportRef = useRef<HTMLDivElement>(null)
  const exportPortalRef = useRef<HTMLDivElement>(null)
  const moreMenuRef = useRef<HTMLDivElement>(null)
  const moreSheetPortalRef = useRef<HTMLDivElement>(null)
  const findInputRef = useRef<HTMLInputElement>(null)
  const scrollContainerRef = useRef<HTMLDivElement>(null)
  const autoScrollRef = useRef(true)
  const prevScrollConvIdRef = useRef<string | null>(null)
  const exportTimerRef = useRef<number | null>(null)
  const lastTokenStatsRef = useRef<{
    convId: string
    sysTokens: number
    memTokens: number
    tableTokens: number
    triggerTokens: number
    histTokens: number
    attachmentTokens: number
    turnNoteTokens: number
    matchedTriggerCount: number
    truncatedMemCount: number
    truncatedTableRowCount: number
    total: number
    limit: number
    pct: number
  } | null>(null)

  useEffect(() => {
    const mq = window.matchMedia('(max-width: 767px)')
    const sync = () => setIsMobileViewport(mq.matches)
    sync()
    mq.addEventListener('change', sync)
    return () => mq.removeEventListener('change', sync)
  }, [])

  useEffect(() => {
    const onDocClick = (e: MouseEvent) => {
      const target = e.target as Node
      if (
        modelRef.current &&
        !modelRef.current.contains(target) &&
        !(modelPortalRef.current && modelPortalRef.current.contains(target))
      ) {
        setModelDropdownOpen(false)
      }
      if (
        paramsRef.current &&
        !paramsRef.current.contains(target) &&
        !(paramsPortalRef.current && paramsPortalRef.current.contains(target))
      ) {
        setParamsOpen(false)
      }
      if (
        tokenRef.current &&
        !tokenRef.current.contains(target) &&
        !(tokenPortalRef.current && tokenPortalRef.current.contains(target))
      ) {
        setTokenPopoverOpen(false)
      }
      if (
        themeMenuRef.current &&
        !themeMenuRef.current.contains(target) &&
        !(themeMenuPortalRef.current && themeMenuPortalRef.current.contains(target))
      ) {
        setThemeMenuOpen(false)
      }
      if (
        exportRef.current &&
        !exportRef.current.contains(target) &&
        !(exportPortalRef.current && exportPortalRef.current.contains(target))
      ) {
        setExportOpen(false)
      }
      if (
        moreMenuRef.current &&
        !moreMenuRef.current.contains(target) &&
        !(moreSheetPortalRef.current && moreSheetPortalRef.current.contains(target))
      ) {
        setMoreMenuOpen(false)
      }
    }
    document.addEventListener('mousedown', onDocClick)
    return () => {
      document.removeEventListener('mousedown', onDocClick)
      if (exportTimerRef.current) clearTimeout(exportTimerRef.current)
    }
  }, [])

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f') {
        if (useAppStore.getState().activeTab !== 'chat') return
        e.preventDefault()
        setFindOpen(true)
        requestAnimationFrame(() => {
          findInputRef.current?.focus()
          findInputRef.current?.select()
        })
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [])

  useEffect(() => {
    if (activeConv) {
      autoScrollRef.current = true
      setShowScrollBottom(false)
      setFindIndex(0)
    }
  }, [activeConv?.id])

  const activeStreaming = activeConv ? streamingByConv[activeConv.id] : undefined
  const lastMsg = activeConv?.messages[activeConv.messages.length - 1]

  useEffect(() => {
    const convChanged = prevScrollConvIdRef.current !== (activeConv?.id ?? null)
    prevScrollConvIdRef.current = activeConv?.id ?? null
    if (!autoScrollRef.current && !convChanged) return
    const el = scrollContainerRef.current
    if (!el) return
    el.scrollTo({
      top: el.scrollHeight,
      behavior: convChanged || activeStreaming ? 'auto' : 'smooth'
    })
  }, [
    activeConv?.id,
    activeConv?.messages.length,
    lastMsg?.content,
    lastMsg?.reasoning,
    lastMsg?.toolCalls,
    lastMsg?.error,
    lastMsg?.searchCitations,
    lastMsg?.kbCitations,
    activeStreaming
  ])

  const handleScroll = () => {
    const el = scrollContainerRef.current
    if (!el) return
    const distFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight
    const nearBottom = distFromBottom < 100
    autoScrollRef.current = nearBottom
    setShowScrollBottom(!nearBottom)
  }

  const scrollToBottom = () => {
    const el = scrollContainerRef.current
    if (!el) return
    autoScrollRef.current = true
    setShowScrollBottom(false)
    el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' })
  }

  const resolvedActiveModel = useMemo(
    () => (activeConv ? getActiveModel(providers, settings, activeConv) : { provider: undefined, modelId: '' }),
    [providers, settings, activeConv]
  )
  const currentProvider = resolvedActiveModel.provider
  const currentModelId = resolvedActiveModel.modelId || '未选择模型'

  const currentModelInfo = currentProvider?.models.find((m) => m.id === currentModelId)
  const activePreset = presets.find((p) => p.id === activeConv?.settings.presetId)
  const activeEntryCount = (activeConv?.settings.entries ?? []).filter((e) => e.enabled).length
  const activeTriggerCount = (activeConv?.settings.triggers ?? []).filter((t) => t.enabled).length
  const enabledMemoryCount = useMemo(() => {
    const convId = activeConv?.id
    const includeGlobal = settings.enableGlobalMemory !== false && !activeConv?.settings.disableGlobalMemory
    return memories.filter((m) => {
      if (!m.enabled) return false
      if (m.scope === 'conversation') return Boolean(convId && m.conversationId === convId)
      return includeGlobal
    }).length
  }, [memories, activeConv?.id, activeConv?.settings.disableGlobalMemory, settings.enableGlobalMemory])

  const activeTurnNote = activeConv ? (turnNoteByConv[activeConv.id] ?? '') : ''
  const isActiveStreaming = Boolean(activeStreaming)

  const tokenStats = useMemo(() => {
    const limit = currentModelInfo?.contextLength || 64000
    if (!activeConv) {
      return {
        sysTokens: 0,
        memTokens: 0,
        tableTokens: 0,
        triggerTokens: 0,
        histTokens: 0,
        attachmentTokens: 0,
        turnNoteTokens: 0,
        matchedTriggerCount: 0,
        truncatedMemCount: 0,
        truncatedTableRowCount: 0,
        total: 0,
        limit,
        pct: 0
      }
    }
    // Skip expensive full prompt re-assembly on every streaming token unless popover/preview is open
    if (
      isActiveStreaming &&
      !tokenPopoverOpen &&
      !moreMenuOpen &&
      !promptPreviewOpen &&
      lastTokenStatsRef.current &&
      lastTokenStatsRef.current.convId === activeConv.id
    ) {
      return lastTokenStatsRef.current
    }
    const preview = assemblePromptPreview({
      conversationId: activeConv.id,
      messages: activeConv.messages,
      settings: activeConv.settings,
      globalSystemPrompt: settings.useGlobalSystemPrompt ? settings.globalSystemPrompt : '',
      enableGlobalMemory: settings.enableGlobalMemory !== false,
      memoryMaxCount: settings.memoryMaxCount,
      memoryCharBudget: settings.memoryCharBudget,
      memories,
      memoryTables: activeConv.memoryTables,
      globalRegexRules: settings.regexRules,
      turnNote: activeTurnNote,
      osName: detectRuntimeOsName(),
      modelId: currentModelId || '',
      assistantName: activePreset?.name
    })
    const {
      sysTokens,
      memTokens,
      tableTokens,
      triggerTokens,
      histTokens,
      attachmentTokens,
      turnNoteTokens,
      total
    } = preview.tokenBreakdown
    const pct = Math.min(100, Math.round((total / limit) * 100))
    const computed = {
      convId: activeConv.id,
      sysTokens,
      memTokens,
      tableTokens,
      triggerTokens,
      histTokens,
      attachmentTokens,
      turnNoteTokens,
      matchedTriggerCount: preview.triggers.filter((t) => t.matched).length,
      truncatedMemCount: preview.memoryStats.truncatedCount,
      truncatedTableRowCount: preview.tableStats.truncatedRowCount,
      total,
      limit,
      pct
    }
    lastTokenStatsRef.current = computed
    return computed
  }, [
    isActiveStreaming,
    tokenPopoverOpen,
    moreMenuOpen,
    promptPreviewOpen,
    settings.useGlobalSystemPrompt,
    settings.globalSystemPrompt,
    settings.enableGlobalMemory,
    settings.memoryMaxCount,
    settings.memoryCharBudget,
    settings.regexRules,
    activeConv?.id,
    isActiveStreaming && !tokenPopoverOpen && !moreMenuOpen && !promptPreviewOpen
      ? null
      : activeConv?.messages,
    activeConv?.settings,
    activeConv?.memoryTables,
    activePreset?.name,
    memories,
    activeTurnNote,
    currentModelId,
    currentModelInfo?.contextLength
  ])

  const findMatches = useMemo(() => {
    const q = findQuery.trim().toLowerCase()
    if (!q || !activeConv) return [] as string[]
    return activeConv.messages
      .filter(
        (m) =>
          m.content.toLowerCase().includes(q) ||
          (m.reasoning && m.reasoning.toLowerCase().includes(q))
      )
      .map((m) => m.id)
  }, [findQuery, activeConv?.messages])

  const findMatchSet = useMemo(() => new Set(findMatches), [findMatches])

  const activeMatchMsgId =
    findMatches.length > 0 ? findMatches[((findIndex % findMatches.length) + findMatches.length) % findMatches.length] : null

  useEffect(() => {
    if (!findOpen || !activeMatchMsgId) return
    const container = scrollContainerRef.current
    if (!container) return
    const target = container.querySelector(`[data-msg-id="${CSS.escape(activeMatchMsgId)}"]`)
    if (target) {
      target.scrollIntoView({ behavior: 'smooth', block: 'center' })
    }
  }, [findOpen, activeMatchMsgId, findIndex])
  const parentConv = useMemo(
    () =>
      activeConv?.parentConversationId
        ? conversations.find((c) => c.id === activeConv.parentConversationId) ?? null
        : null,
    [conversations, activeConv?.parentConversationId]
  )
  const childSubagents = useMemo(
    () =>
      activeConv
        ? conversations
            .filter((c) => c.parentConversationId === activeConv.id)
            .sort((a, b) => b.updatedAt - a.updatedAt)
        : [],
    [conversations, activeConv?.id]
  )
  const quickPresets = useMemo(
    () =>
      [...presets]
        .sort((a, b) => Number(Boolean(b.pinned)) - Number(Boolean(a.pinned)))
        .slice(0, 9),
    [presets]
  )

  const hasReadyProvider = useMemo(
    () => providers.some((p) => p.enabled && p.models.length > 0 && !providerNeedsApiKey(p)),
    [providers]
  )

  const filteredProviders = useMemo(() => {
    const q = modelSearch.trim().toLowerCase()
    return providers
      .filter((p) => p.enabled && p.models.length > 0)
      .map((p) => ({
        ...p,
        models: q
          ? p.models.filter(
              (m) =>
                m.name.toLowerCase().includes(q) ||
                m.id.toLowerCase().includes(q) ||
                p.name.toLowerCase().includes(q)
            )
          : p.models
      }))
      .filter((p) => p.models.length > 0)
  }, [providers, modelSearch])

  const handleApplyPreset = async (preset: AssistantPreset) => {
    if (!activeConv) return
    await applyPresetToConversation(activeConv.id, preset, 'all')
  }

  const showExportNotice = (msg: string) => {
    setExportStatus(msg)
    if (exportTimerRef.current) clearTimeout(exportTimerRef.current)
    exportTimerRef.current = window.setTimeout(() => setExportStatus(null), 2000)
  }

  const handleExport = async (format: 'markdown' | 'html' | 'json' | 'doc') => {
    if (!activeConv) return
    setExportOpen(false)
    try {
      const res = await getBridge().exportConversation(activeConv, format)
      if (res.saved) {
        showExportNotice('导出成功')
      }
    } catch {
      showExportNotice('导出失败')
    }
  }

  const handleToggleArtifact = () => {
    if (artifact.open) {
      closeArtifact()
    } else {
      openArtifact(
        artifact.title || 'Artifact 实时预览',
        artifact.language || 'html',
        artifact.code ||
          '<div style="font-family:sans-serif;padding:24px;color:#52525b;">点击任意 HTML / SVG / Mermaid 代码块上的「实时预览」即可在此查看渲染效果。</div>'
      )
    }
  }

  if (!activeConv) {
    return (
      <div className="chatone-hero-glow flex h-full flex-1 flex-col items-center justify-center bg-[var(--bg-app)] p-8 text-center">
        <div className="mb-4 flex h-14 w-14 items-center justify-center rounded-2xl bg-gradient-to-br from-teal-700 to-emerald-600 text-white shadow-lg shadow-teal-900/15 ring-1 ring-white/20">
          <Bot className="h-7 w-7" />
        </div>
        <h2 className="text-lg font-semibold tracking-tight text-[var(--text-primary)]">
          暂无选中的对话
        </h2>
        <p className="mt-1.5 text-sm text-[var(--text-secondary)]">
          创建一个新对话，开始使用多模型智能工作台
        </p>
        <button
          type="button"
          onClick={() => void createConversation()}
          className="chatone-btn-primary mt-5 inline-flex items-center gap-2 rounded-xl px-4 py-2.5 text-sm font-medium"
        >
          <MessageSquarePlus className="h-4 w-4" />
          <span>新建对话</span>
        </button>
      </div>
    )
  }

  const wallpaperUrl = settings.wallpaperUrl?.trim() || ''
  const wallpaperOpacity = settings.wallpaperOpacity ?? 0.3
  const wallpaperBlur = settings.wallpaperBlur ?? 0
  const wallpaperScrim = settings.wallpaperScrim ?? 0.12
  const wallpaperFit = settings.wallpaperFit ?? 'cover'
  const isCssWallpaper = /^(linear-gradient|radial-gradient|conic-gradient|url\()/i.test(wallpaperUrl)

  const formatTokenCount = (n: number) => (n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n))

  const handleCompactHistory = async () => {
    if (!activeConv || compactBusy) return
    if (
      !window.confirm(
        '确定要将早期消息压缩为一条前情提要吗？原早期消息会被合并替换，且无法撤销。'
      )
    ) {
      return
    }
    setCompactBusy(true)
    try {
      const res = await compactConversationHistory(activeConv.id)
      setTokenPopoverOpen(false)
      setMoreMenuOpen(false)
      showExportNotice(`已压缩 ${res.compactedCount} 条早期记录`)
    } catch (err) {
      showExportNotice(err instanceof Error ? err.message : '压缩失败')
    } finally {
      setCompactBusy(false)
    }
  }

  const hasMemoryTableError = Boolean(memoryTableStatus?.failed || memoryTableStatus?.error)
  const wallpaperImgBroken = Boolean(!isCssWallpaper && wallpaperUrl && wallpaperFailedUrl === wallpaperUrl)

  return (
    <div
      className={cn(
        'chatone-chat-view relative flex flex-1 flex-col min-w-0 h-full bg-[var(--bg-app)] overflow-hidden',
        wallpaperUrl && !wallpaperImgBroken && 'chatone-has-wallpaper'
      )}
    >
      {wallpaperUrl && !wallpaperImgBroken && (
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 z-0 overflow-hidden"
        >
          {isCssWallpaper ? (
            <div
              className="h-full w-full bg-cover bg-center"
              style={{
                backgroundImage: wallpaperUrl,
                opacity: wallpaperOpacity,
                filter: wallpaperBlur > 0 ? `blur(${wallpaperBlur}px)` : undefined,
                transform: wallpaperBlur > 0 ? 'scale(1.06)' : undefined
              }}
            />
          ) : (
            <img
              src={wallpaperUrl}
              alt=""
              onError={() => setWallpaperFailedUrl(wallpaperUrl)}
              className={cn('h-full w-full', wallpaperFit === 'contain' ? 'object-contain' : 'object-cover')}
              style={{
                opacity: wallpaperOpacity,
                filter: wallpaperBlur > 0 ? `blur(${wallpaperBlur}px)` : undefined,
                transform: wallpaperBlur > 0 ? 'scale(1.06)' : undefined
              }}
            />
          )}
          {wallpaperScrim > 0 && (
            <div
              className="absolute inset-0"
              style={{ backgroundColor: 'var(--bg-app)', opacity: wallpaperScrim }}
            />
          )}
        </div>
      )}

      {/* Top Header */}
      <header
        className={cn(
          'chatone-chat-header relative flex items-center justify-between gap-1.5 @md:gap-2 border-b border-[var(--border-subtle)] px-2.5 @md:px-4 py-2 @md:py-2.5 backdrop-blur-md z-10',
          wallpaperUrl && !wallpaperImgBroken ? 'bg-[var(--bg-app)]/70' : 'bg-[var(--bg-app)]/80'
        )}
      >
        <div className="flex items-center gap-1.5 @md:gap-2 min-w-0 flex-1">
          <button
            type="button"
            onClick={toggleSidebar}
            title="打开会话列表"
            className="md:hidden flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)]"
          >
            <PanelLeftOpen className="h-4 w-4" />
          </button>

          {/* Searchable Provider/Model Selector */}
          <div className="relative min-w-0 flex-1 @md:flex-none @md:shrink" ref={modelRef}>
            <button
              type="button"
              onClick={() => {
                setModelDropdownOpen((v) => !v)
                setModelSearch('')
              }}
              className="flex w-full items-center gap-1.5 @sm:gap-2 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:border-teal-600/40 dark:hover:border-teal-400/40 px-2.5 @sm:px-3.5 py-1.5 text-xs shadow-2xs transition-colors @md:max-w-[240px] @lg:max-w-[280px] whitespace-nowrap"
            >
              <span className="h-1.5 w-1.5 rounded-full bg-teal-600 dark:bg-teal-400 flex-shrink-0" />
              <span className="min-w-0 flex-1 truncate text-left font-semibold text-[var(--text-primary)]">
                {currentModelInfo?.name || currentModelId}
              </span>
              {currentProvider && (
                <span className="hidden @xl:inline-block truncate max-w-[88px] rounded-full bg-[var(--bg-muted)] px-2 py-0.5 text-[10px] font-medium text-[var(--text-secondary)]">
                  {currentProvider.name}
                </span>
              )}
              <ChevronDown className="h-3.5 w-3.5 flex-shrink-0 text-stone-400" />
            </button>

            {modelDropdownOpen &&
              (() => {
                const dropdown = (
                  <div
                    ref={modelPortalRef}
                    className={cn(
                      'z-50 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] shadow-xl overflow-hidden',
                      isMobileViewport
                        ? 'fixed inset-x-3 top-14'
                        : 'absolute left-0 top-10 w-80'
                    )}
                  >
                    <div className="border-b border-[var(--border-subtle)] p-2">
                      <div className="relative">
                        <Search className="h-3.5 w-3.5 text-stone-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
                        <input
                          autoFocus
                          type="text"
                          value={modelSearch}
                          onChange={(e) => setModelSearch(e.target.value)}
                          placeholder="搜索服务商或模型名称..."
                          className="w-full rounded-xl bg-[var(--bg-muted)] pl-8 pr-3 py-1.5 text-xs text-[var(--text-primary)] placeholder:text-stone-400 focus:outline-none"
                        />
                      </div>
                    </div>

                    <div className="max-h-80 overflow-y-auto p-1.5 space-y-2">
                      {filteredProviders.length === 0 ? (
                        <div className="px-3 py-6 text-center text-xs text-zinc-400">
                          未找到可用模型，请在设置中配置服务商或拉取模型列表
                        </div>
                      ) : (
                        filteredProviders.map((prov) => (
                          <div key={prov.id} className="space-y-0.5">
                            <div className="flex items-center justify-between px-2.5 py-1 text-[11px] font-semibold text-zinc-400 dark:text-zinc-500">
                              <span>{prov.name}</span>
                              {providerNeedsApiKey(prov) && (
                                <span className="text-[10px] font-normal text-amber-500">
                                  未填 Key
                                </span>
                              )}
                            </div>
                            {prov.models.map((m) => {
                              const selected =
                                currentProvider?.id === prov.id && currentModelId === m.id
                              return (
                                <button
                                  key={`${prov.id}:${m.id}`}
                                  type="button"
                                  onClick={() => {
                                    setModelDropdownOpen(false)
                                    void setConversationModel(activeConv.id, prov.id, m.id)
                                  }}
                                  className={cn(
                                    'flex w-full items-center justify-between gap-2 rounded-xl px-2.5 py-1.5 text-left text-xs transition-colors',
                                    selected
                                      ? 'bg-teal-500/10 text-teal-900 dark:bg-teal-500/20 dark:text-teal-100'
                                      : 'text-stone-700 dark:text-zinc-200 hover:bg-stone-100 dark:hover:bg-white/[0.06]'
                                  )}
                                >
                                  <div className="min-w-0 flex-1">
                                    <div className="truncate font-medium">{m.name}</div>
                                    <div className="truncate text-[10px] text-zinc-400 font-mono">
                                      {m.id}
                                    </div>
                                  </div>
                                  <div className="flex items-center gap-1 flex-shrink-0 text-zinc-400">
                                    {m.capabilities?.vision && (
                                      <span title="支持视觉理解">
                                        <Eye className="h-3 w-3 text-sky-500" />
                                      </span>
                                    )}
                                    {m.capabilities?.reasoning && (
                                      <span title="支持深度推理">
                                        <Brain className="h-3 w-3 text-teal-500" />
                                      </span>
                                    )}
                                    {m.capabilities?.tools && (
                                      <span title="支持工具调用">
                                        <Wrench className="h-3 w-3 text-amber-500" />
                                      </span>
                                    )}
                                    {selected && (
                                      <Check className="h-3.5 w-3.5 text-teal-600 dark:text-teal-400 ml-1" />
                                    )}
                                  </div>
                                </button>
                              )
                            })}
                          </div>
                        ))
                      )}
                    </div>
                  </div>
                )
                return isMobileViewport && typeof document !== 'undefined'
                  ? createPortal(dropdown, document.body)
                  : dropdown
              })()}
          </div>

          {/* System Prompt & Preset Drawer Toggle */}
          <button
            type="button"
            onClick={() => setPresetDrawerOpen(!presetDrawerOpen)}
            title="打开/关闭预设与提示词工作台"
            className={cn(
              'flex shrink-0 items-center gap-1 @sm:gap-1.5 rounded-full border px-2 @sm:px-3 py-1.5 text-xs transition-colors max-w-[112px] @sm:max-w-[160px] @lg:max-w-[240px] whitespace-nowrap',
              presetDrawerOpen ||
                activeConv.settings.systemPrompt ||
                activeEntryCount > 0 ||
                activeTriggerCount > 0
                ? 'chatone-accent-pill'
                : 'border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:border-teal-600/30'
            )}
          >
            <Sparkles className="h-3.5 w-3.5 flex-shrink-0 text-amber-600 dark:text-amber-400" />
            <span className="truncate font-medium">
              {activePreset
                ? `${activePreset.icon} ${activePreset.name}`
                : activeConv.settings.systemPrompt || activeEntryCount > 0
                  ? '已设提示词'
                  : '预设'}
            </span>
            {(activeEntryCount > 0 || activeTriggerCount > 0) && (
              <span className="hidden @md:inline shrink-0 rounded-full bg-teal-700/15 px-1.5 py-0.5 text-[10px] font-semibold text-teal-800 dark:bg-teal-400/20 dark:text-teal-200">
                {activeEntryCount + activeTriggerCount}
              </span>
            )}
          </button>
        </div>

        {/* Right Controls */}
        <div className="flex shrink-0 items-center gap-1">
          {exportStatus && (
            <span className="hidden @md:inline whitespace-nowrap rounded-md bg-emerald-50 dark:bg-emerald-500/15 px-2 py-1 text-[11px] text-emerald-600 dark:text-emerald-300">
              {exportStatus}
            </span>
          )}

          {/* Live Context Token Pill */}
          <div className="relative hidden @lg:block" ref={tokenRef}>
            <button
              type="button"
              onClick={() => setTokenPopoverOpen((v) => !v)}
              title="查看上下文 Token 估算、预览本轮提示词与触发命中"
              className={cn(
                'flex items-center gap-1 rounded-full border px-2 py-1 text-[11px] font-mono transition-colors',
                tokenStats.pct >= 80 || tokenStats.truncatedMemCount > 0
                  ? 'border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-300'
                  : 'border-[var(--border-subtle)] bg-[var(--bg-surface)]/80 text-[var(--text-muted)] hover:text-[var(--text-primary)]'
              )}
            >
              <span
                className={cn(
                  'h-1.5 w-1.5 rounded-full',
                  tokenStats.pct >= 80 || tokenStats.truncatedMemCount > 0
                    ? 'bg-amber-500'
                    : 'bg-emerald-500'
                )}
              />
              <span>~{formatTokenCount(tokenStats.total)}</span>
            </button>

            {tokenPopoverOpen &&
              (() => {
                const popover = (
                  <div
                    ref={tokenPortalRef}
                    className={cn(
                      'z-50 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-3.5 text-xs shadow-xl space-y-2.5',
                      isMobileViewport ? 'fixed inset-x-3 top-14' : 'absolute right-0 top-9 w-72'
                    )}
                  >
                <div className="flex items-center justify-between font-semibold text-[var(--text-primary)]">
                  <span>上下文用量估算</span>
                  <span className="font-mono text-[11px] text-[var(--text-muted)]">
                    {formatTokenCount(tokenStats.total)} / {formatTokenCount(tokenStats.limit)}
                  </span>
                </div>
                <div className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--bg-muted)]">
                  <div
                    className={cn(
                      'h-full rounded-full transition-all',
                      tokenStats.pct >= 80 ? 'bg-amber-500' : ''
                    )}
                    style={{
                      width: `${Math.max(4, tokenStats.pct)}%`,
                      ...(tokenStats.pct < 80 ? { backgroundColor: 'var(--accent)' } : {})
                    }}
                  />
                </div>
                <div className="space-y-1 text-[11px] text-[var(--text-secondary)]">
                  <div className="flex justify-between">
                    <span>系统提示 / 预设条目</span>
                    <span className="font-mono">{formatTokenCount(tokenStats.sysTokens)}</span>
                  </div>
                  <div className="flex justify-between">
                    <span>
                      记忆注入
                      {tokenStats.truncatedMemCount > 0 ? `（${tokenStats.truncatedMemCount} 超额）` : ''}
                    </span>
                    <span className="font-mono">{formatTokenCount(tokenStats.memTokens)}</span>
                  </div>
                  {(tokenStats.tableTokens > 0 || tokenStats.truncatedTableRowCount > 0) && (
                    <div className="flex justify-between">
                      <span>
                        结构化记忆表
                        {tokenStats.truncatedTableRowCount > 0
                          ? `（${tokenStats.truncatedTableRowCount} 行超额）`
                          : ''}
                      </span>
                      <span className="font-mono">{formatTokenCount(tokenStats.tableTokens)}</span>
                    </div>
                  )}
                  <div className="flex justify-between">
                    <span>关键词触发（命中 {tokenStats.matchedTriggerCount}）</span>
                    <span className="font-mono">{formatTokenCount(tokenStats.triggerTokens)}</span>
                  </div>
                  <div className="flex justify-between">
                    <span>近期历史消息</span>
                    <span className="font-mono">{formatTokenCount(tokenStats.histTokens)}</span>
                  </div>
                  {tokenStats.attachmentTokens > 0 && (
                    <div className="flex justify-between">
                      <span>附件内容估算</span>
                      <span className="font-mono">{formatTokenCount(tokenStats.attachmentTokens)}</span>
                    </div>
                  )}
                  {tokenStats.turnNoteTokens > 0 && (
                    <div className="flex justify-between text-amber-700 dark:text-amber-300">
                      <span>本轮临时叮嘱</span>
                      <span className="font-mono">{formatTokenCount(tokenStats.turnNoteTokens)}</span>
                    </div>
                  )}
                </div>
                <div className="space-y-1.5 pt-0.5">
                  <button
                    type="button"
                    onClick={() => {
                      setTokenPopoverOpen(false)
                      setPromptPreviewOpen(true)
                    }}
                    className="flex w-full items-center justify-center gap-1.5 rounded-xl border border-[var(--border-subtle)] py-1.5 text-[11px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-muted)]"
                  >
                    <Eye className="h-3 w-3" />
                    <span>预览本轮提示词 &amp; 触发命中</span>
                  </button>
                  <button
                    type="button"
                    disabled={compactBusy || activeConv.messages.length <= 6}
                    onClick={() => void handleCompactHistory()}
                    className="chatone-btn-primary flex w-full items-center justify-center gap-1.5 rounded-xl py-1.5 text-[11px] font-medium disabled:opacity-45"
                  >
                    {compactBusy ? (
                      <Loader2 className="h-3 w-3 animate-spin" />
                    ) : (
                      <Minimize2 className="h-3 w-3" />
                    )}
                    <span>{compactBusy ? '压缩前情中...' : '一键压缩早期前情'}</span>
                  </button>
                </div>
              </div>
                )
                return isMobileViewport && typeof document !== 'undefined'
                  ? createPortal(popover, document.body)
                  : popover
              })()}
          </div>

          {/* In-Conversation Find (Ctrl+F) */}
          <button
            type="button"
            onClick={() => {
              setFindOpen((v) => {
                const next = !v
                if (next) {
                  requestAnimationFrame(() => findInputRef.current?.focus())
                }
                return next
              })
            }}
            title="在当前对话中搜索消息 (Ctrl+F)"
            className={cn(
              'hidden @lg:flex items-center gap-1 whitespace-nowrap shrink-0 rounded-lg px-2 py-1.5 text-xs transition-colors',
              findOpen
                ? 'chatone-accent-pill border'
                : 'text-[var(--text-secondary)] hover:bg-stone-900/[0.05] dark:hover:bg-white/[0.06]'
            )}
          >
            <Search className="h-3.5 w-3.5 shrink-0" />
          </button>

          {/* Parameters Popover */}
          <div className="relative hidden @lg:block" ref={paramsRef}>
            <button
              type="button"
              onClick={() => setParamsOpen((v) => !v)}
              title="模型参数设置"
              className={cn(
                'flex items-center gap-1 whitespace-nowrap shrink-0 rounded-lg px-2 @lg:px-2.5 py-1.5 text-xs transition-colors',
                paramsOpen
                  ? 'bg-zinc-200/80 dark:bg-white/10 text-zinc-900 dark:text-zinc-100'
                  : 'text-zinc-600 hover:bg-zinc-100 dark:text-zinc-300 dark:hover:bg-white/[0.06]'
              )}
            >
              <SlidersHorizontal className="h-3.5 w-3.5 shrink-0" />
              <span className="hidden @2xl:inline">参数</span>
            </button>

            {paramsOpen &&
              (() => {
                const popover = (
                  <div
                    ref={paramsPortalRef}
                    className={cn(
                      'z-50 max-h-[min(26rem,75vh)] overflow-y-auto rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] shadow-xl p-4 space-y-3.5 text-xs',
                      isMobileViewport ? 'fixed inset-x-3 top-14' : 'absolute right-0 top-10 w-72'
                    )}
                  >
                <div className="flex items-center justify-between">
                  <span className="font-semibold text-[var(--text-primary)]">
                    对话推理参数
                  </span>
                  <button
                    type="button"
                    onClick={() =>
                      void updateConversationSettings(activeConv.id, {
                        temperature: 0.7,
                        topP: undefined,
                        maxTokens: undefined,
                        contextMessages: 16
                      })
                    }
                    className="text-[11px] text-teal-700 hover:underline dark:text-teal-400"
                  >
                    恢复默认
                  </button>
                </div>

                {/* Temperature */}
                <div className="space-y-1">
                  <div className="flex justify-between text-[var(--text-secondary)]">
                    <span>Temperature (随机性)</span>
                    <span className="font-mono font-medium">
                      {(activeConv.settings.temperature ?? 0.7).toFixed(2)}
                    </span>
                  </div>
                  <input
                    type="range"
                    min={0}
                    max={2}
                    step={0.05}
                    value={activeConv.settings.temperature ?? 0.7}
                    onChange={(e) =>
                      void updateConversationSettings(activeConv.id, {
                        temperature: parseFloat(e.target.value)
                      })
                    }
                    className="w-full accent-teal-600 dark:accent-teal-400"
                  />
                </div>

                {/* Top P */}
                <div className="space-y-1">
                  <div className="flex justify-between text-[var(--text-secondary)]">
                    <span>Top P (核采样)</span>
                    <span className="font-mono font-medium">
                      {activeConv.settings.topP !== undefined
                        ? activeConv.settings.topP.toFixed(2)
                        : '默认'}
                    </span>
                  </div>
                  <input
                    type="range"
                    min={0.05}
                    max={1}
                    step={0.05}
                    value={activeConv.settings.topP ?? 1}
                    onChange={(e) =>
                      void updateConversationSettings(activeConv.id, {
                        topP: parseFloat(e.target.value)
                      })
                    }
                    className="w-full accent-teal-600 dark:accent-teal-400"
                  />
                </div>

                {/* Max Tokens */}
                <div className="space-y-1">
                  <div className="flex justify-between text-[var(--text-secondary)]">
                    <span>Max Tokens (最大输出)</span>
                  </div>
                  <input
                    type="number"
                    min={128}
                    max={128000}
                    step={256}
                    placeholder="留空使用模型默认"
                    value={activeConv.settings.maxTokens ?? ''}
                    onChange={(e) => {
                      const val = e.target.value.trim()
                      if (!val) {
                        void updateConversationSettings(activeConv.id, { maxTokens: undefined })
                        return
                      }
                      const parsed = parseInt(val, 10)
                      if (Number.isFinite(parsed) && parsed > 0) {
                        void updateConversationSettings(activeConv.id, { maxTokens: parsed })
                      }
                    }}
                    className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-muted)] px-2.5 py-1.5 text-xs text-[var(--text-primary)] outline-none focus:border-teal-600"
                  />
                </div>

                {/* Context Messages */}
                <div className="space-y-1">
                  <div className="flex justify-between text-[var(--text-secondary)]">
                    <span>上下文消息数</span>
                    <span className="font-mono font-medium">
                      {activeConv.settings.contextMessages ?? 16} 条
                    </span>
                  </div>
                  <input
                    type="range"
                    min={2}
                    max={60}
                    step={2}
                    value={activeConv.settings.contextMessages ?? 16}
                    onChange={(e) =>
                      void updateConversationSettings(activeConv.id, {
                        contextMessages: parseInt(e.target.value, 10)
                      })
                    }
                    className="w-full accent-teal-600 dark:accent-teal-400"
                  />
                </div>
              </div>
                )
                return isMobileViewport && typeof document !== 'undefined'
                  ? createPortal(popover, document.body)
                  : popover
              })()}
          </div>

          {/* Quick Theme / Wallpaper Switcher */}
          <div className="relative hidden @lg:block" ref={themeMenuRef}>
            <button
              type="button"
              onClick={() => setThemeMenuOpen((v) => !v)}
              title="快速切换皮肤、壁纸与 AI 美化"
              className={cn(
                'flex items-center gap-1 whitespace-nowrap shrink-0 rounded-full px-2 @lg:px-2.5 py-1.5 text-xs font-medium transition-colors',
                themeMenuOpen || (settings.themePackId && settings.themePackId !== 'default') || wallpaperUrl
                  ? 'chatone-accent-pill border'
                  : 'text-[var(--text-secondary)] hover:bg-stone-900/[0.05] dark:hover:bg-white/[0.06]'
              )}
            >
              <Palette className="h-3.5 w-3.5 shrink-0" />
              <span className="hidden @2xl:inline">皮肤</span>
            </button>

            {themeMenuOpen &&
              (() => {
                const popover = (
                  <div
                    ref={themeMenuPortalRef}
                    className={cn(
                      'z-50 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2 shadow-xl',
                      isMobileViewport ? 'fixed inset-x-3 top-14' : 'absolute right-0 top-10 w-64'
                    )}
                  >
                <div className="mb-1.5 flex items-center justify-between px-1.5 text-[11px] font-medium text-[var(--text-muted)]">
                  <span>快速氛围换肤</span>
                  {wallpaperUrl && (
                    <button
                      type="button"
                      onClick={() => void updateSettings({ wallpaperUrl: '' })}
                      className="text-rose-500 hover:underline"
                    >
                      清除壁纸
                    </button>
                  )}
                </div>
                <div className="grid grid-cols-2 gap-1.5">
                  {THEME_PACKS.map((pack) => {
                    const selected = (settings.themePackId || 'default') === pack.id
                    return (
                      <button
                        key={pack.id}
                        type="button"
                        onClick={() => {
                          void updateSettings({ themePackId: pack.id })
                          setThemeMenuOpen(false)
                        }}
                        className={cn(
                          'flex items-center gap-2 rounded-xl border px-2.5 py-2 text-left text-xs transition-all',
                          selected
                            ? 'chatone-accent-pill font-semibold'
                            : 'border-[var(--border-subtle)] bg-[var(--bg-muted)]/35 hover:border-teal-600/40'
                        )}
                      >
                        <span
                          className="h-3 w-3 shrink-0 rounded-full border border-black/15 dark:border-white/25"
                          style={{ backgroundColor: pack.swatches[1] }}
                        />
                        <span className="truncate">{pack.name}</span>
                      </button>
                    )
                  })}
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setThemeMenuOpen(false)
                    setSettingsTab('beautify')
                    setActiveTab('settings')
                  }}
                  className="chatone-btn-primary mt-2 flex w-full items-center justify-center gap-1.5 rounded-xl py-1.5 text-xs font-medium"
                >
                  <Sparkles className="h-3.5 w-3.5" />
                  上传壁纸 / AI 一句话美化
                </button>
              </div>
                )
                return isMobileViewport && typeof document !== 'undefined'
                  ? createPortal(popover, document.body)
                  : popover
              })()}
          </div>

          {/* Export Dropdown */}
          <div className="relative hidden @lg:block" ref={exportRef}>
            <button
              type="button"
              onClick={() => setExportOpen((v) => !v)}
              title="导出当前对话"
              className="flex items-center gap-1 whitespace-nowrap shrink-0 rounded-lg px-2 @lg:px-2.5 py-1.5 text-xs text-[var(--text-secondary)] hover:bg-stone-900/[0.05] dark:hover:bg-white/[0.06] transition-colors"
            >
              <Download className="h-3.5 w-3.5 shrink-0" />
              <span className="hidden @2xl:inline">导出</span>
            </button>

            {exportOpen &&
              (() => {
                const popover = (
                  <div
                    ref={exportPortalRef}
                    className={cn(
                      'z-50 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] shadow-xl py-1 text-xs',
                      isMobileViewport ? 'fixed inset-x-3 top-14' : 'absolute right-0 top-10 w-36'
                    )}
                  >
                {(
                  [
                    ['markdown', 'Markdown (.md)'],
                    ['html', '网页 (.html)'],
                    ['doc', 'Word (.doc)'],
                    ['json', 'JSON (.json)']
                  ] as const
                ).map(([fmt, label]) => (
                  <button
                    key={fmt}
                    type="button"
                    onClick={() => void handleExport(fmt)}
                    className="w-full text-left px-3 py-1.5 text-[var(--text-primary)] hover:bg-[var(--bg-muted)]"
                  >
                    {label}
                  </button>
                ))}
              </div>
                )
                return isMobileViewport && typeof document !== 'undefined'
                  ? createPortal(popover, document.body)
                  : popover
              })()}
          </div>

          <span className="mx-0.5 hidden @lg:block h-4 w-px bg-[var(--border-subtle)]" />

          {/* Sub-Agent Branch Launcher */}
          <button
            type="button"
            onClick={() => openSubagentModal(parentConv ? parentConv.id : activeConv.id)}
            title="开启隔离支线 / 子 Agent（不污染主窗口上下文）"
            className="hidden @lg:flex items-center gap-1 whitespace-nowrap shrink-0 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 @lg:px-2.5 py-1.5 text-xs font-medium text-[var(--text-secondary)] hover:border-teal-600/35 hover:text-teal-800 dark:hover:text-teal-200 transition-colors"
          >
            <GitBranch className="h-3.5 w-3.5 shrink-0 text-teal-600 dark:text-teal-400" />
            <span className="hidden @lg:inline">子 Agent</span>
          </button>

          {/* Global Shared Memory Toggle */}
          <button
            type="button"
            onClick={() => setMemoryDrawerOpen(!memoryDrawerOpen)}
            title={
              hasMemoryTableError
                ? `记忆库（记忆表自动更新失败：${memoryTableStatus?.error || '请点击查看'}）`
                : '打开/关闭全局跨对话共享记忆库'
            }
            className={cn(
              'relative flex items-center gap-1 whitespace-nowrap shrink-0 rounded-full px-2 @lg:px-2.5 py-1.5 text-xs font-medium transition-colors',
              memoryDrawerOpen
                ? 'chatone-accent-pill border'
                : 'text-[var(--text-secondary)] hover:bg-stone-900/[0.05] dark:hover:bg-white/[0.06]'
            )}
          >
            <span className="relative">
              <BrainCircuit className="h-3.5 w-3.5 shrink-0" style={{ color: 'var(--accent)' }} />
              {hasMemoryTableError && (
                <span className="absolute -right-1 -top-1 h-2 w-2 rounded-full bg-rose-500 ring-2 ring-[var(--bg-app)]" />
              )}
            </span>
            <span className="hidden @xl:inline">记忆</span>
            {enabledMemoryCount > 0 && (
              <span className="chatone-accent-pill rounded-full border px-1.5 py-0.5 text-[10px] font-semibold">
                {enabledMemoryCount}
              </span>
            )}
          </button>

          {/* Artifact Toggle */}
          <button
            type="button"
            onClick={handleToggleArtifact}
            title="打开/关闭实时预览抽屉 (Artifacts)"
            className={cn(
              'hidden @lg:flex items-center gap-1 whitespace-nowrap shrink-0 rounded-full px-2 @lg:px-2.5 py-1.5 text-xs font-medium transition-colors',
              artifact.open
                ? 'chatone-accent-pill border'
                : 'text-[var(--text-secondary)] hover:bg-stone-900/[0.05] dark:hover:bg-white/[0.06]'
            )}
          >
            <Code2 className="h-3.5 w-3.5 shrink-0" />
            <span className="hidden @2xl:inline">预览</span>
          </button>

          {/* Work Panel Toggle */}
          <button
            type="button"
            onClick={() => setWorkPanelOpen(!workPanelOpen)}
            title="打开/关闭工作区面板"
            className={cn(
              'hidden @lg:flex items-center gap-1 whitespace-nowrap shrink-0 rounded-full px-2 @lg:px-2.5 py-1.5 text-xs font-medium transition-colors',
              workPanelOpen
                ? 'chatone-accent-pill border'
                : 'text-[var(--text-secondary)] hover:bg-stone-900/[0.05] dark:hover:bg-white/[0.06]'
            )}
          >
            <FolderOpen className="h-3.5 w-3.5 shrink-0" />
            <span className="hidden @2xl:inline">工作区</span>
          </button>

          {/* Compact Mobile / Narrow Overflow Menu (< @lg) */}
          <div className="relative @lg:hidden" ref={moreMenuRef}>
            <button
              type="button"
              onClick={() => setMoreMenuOpen((v) => !v)}
              title="更多功能"
              aria-label="更多功能"
              className={cn(
                'flex h-8 w-8 items-center justify-center rounded-full border transition-colors',
                moreMenuOpen
                  ? 'chatone-accent-pill border'
                  : 'border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)]'
              )}
            >
              <MoreHorizontal className="h-4 w-4" />
            </button>

            {moreMenuOpen &&
              typeof document !== 'undefined' &&
              createPortal(
                <div ref={moreSheetPortalRef}>
                  <div
                    onClick={() => setMoreMenuOpen(false)}
                    className="fixed inset-0 z-[55] bg-black/25 backdrop-blur-[1px]"
                  />
                  <div className="fixed inset-x-3 bottom-16 max-h-[75dvh] overflow-y-auto z-[56] rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-3 shadow-2xl space-y-3 text-xs">
                  <div className="flex items-center justify-between border-b border-[var(--border-subtle)] pb-2">
                    <span className="font-semibold text-[var(--text-primary)]">更多工具与对话设置</span>
                    <button
                      type="button"
                      onClick={() => setMoreMenuOpen(false)}
                      className="inline-flex min-w-7 min-h-7 items-center justify-center rounded-lg text-[var(--text-muted)] hover:bg-[var(--bg-muted)]"
                    >
                      <X className="h-4 w-4" />
                    </button>
                  </div>

                  {/* Quick Actions Grid */}
                  <div className="grid grid-cols-2 gap-1.5">
                    <button
                      type="button"
                      onClick={() => {
                        setMoreMenuOpen(false)
                        setFindOpen(true)
                        requestAnimationFrame(() => findInputRef.current?.focus())
                      }}
                      className="flex items-center gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-muted)]/35 px-3 py-2 text-left font-medium text-[var(--text-primary)]"
                    >
                      <Search className="h-3.5 w-3.5 shrink-0 text-[var(--text-secondary)]" />
                      <span>搜索消息</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setMoreMenuOpen(false)
                        setPromptPreviewOpen(true)
                      }}
                      className="flex items-center gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-muted)]/35 px-3 py-2 text-left font-medium text-[var(--text-primary)]"
                    >
                      <Eye className="h-3.5 w-3.5 shrink-0 text-teal-600 dark:text-teal-400" />
                      <span>提示词预览</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setMoreMenuOpen(false)
                        openSubagentModal(parentConv ? parentConv.id : activeConv.id)
                      }}
                      className="flex items-center gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-muted)]/35 px-3 py-2 text-left font-medium text-[var(--text-primary)]"
                    >
                      <GitBranch className="h-3.5 w-3.5 shrink-0 text-teal-600 dark:text-teal-400" />
                      <span>开启子 Agent</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setMoreMenuOpen(false)
                        setWorkPanelOpen(!workPanelOpen)
                      }}
                      className="flex items-center gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-muted)]/35 px-3 py-2 text-left font-medium text-[var(--text-primary)]"
                    >
                      <FolderOpen className="h-3.5 w-3.5 shrink-0 text-[var(--text-secondary)]" />
                      <span>工作区面板</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setMoreMenuOpen(false)
                        handleToggleArtifact()
                      }}
                      className="flex items-center gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-muted)]/35 px-3 py-2 text-left font-medium text-[var(--text-primary)]"
                    >
                      <Code2 className="h-3.5 w-3.5 shrink-0 text-[var(--text-secondary)]" />
                      <span>实时预览</span>
                    </button>
                    <button
                      type="button"
                      disabled={compactBusy || activeConv.messages.length <= 6}
                      onClick={() => void handleCompactHistory()}
                      className="flex items-center gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-muted)]/35 px-3 py-2 text-left font-medium text-[var(--text-primary)] disabled:opacity-45"
                    >
                      {compactBusy ? (
                        <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin" />
                      ) : (
                        <Minimize2 className="h-3.5 w-3.5 shrink-0 text-amber-600 dark:text-amber-400" />
                      )}
                      <span>压缩早期前情</span>
                    </button>
                  </div>

                  {/* Token Summary */}
                  <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-muted)]/30 p-2.5 text-[11px] space-y-1">
                    <div className="flex items-center justify-between font-medium text-[var(--text-primary)]">
                      <span>上下文估算</span>
                      <span className="font-mono text-[var(--text-muted)]">
                        ~{formatTokenCount(tokenStats.total)} / {formatTokenCount(tokenStats.limit)} ({tokenStats.pct}%)
                      </span>
                    </div>
                    <div className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--bg-muted)]">
                      <div
                        className={cn('h-full rounded-full', tokenStats.pct >= 80 ? 'bg-amber-500' : '')}
                        style={{
                          width: `${Math.max(4, tokenStats.pct)}%`,
                          ...(tokenStats.pct < 80 ? { backgroundColor: 'var(--accent)' } : {})
                        }}
                      />
                    </div>
                  </div>

                  {/* Parameters */}
                  <div className="space-y-2 border-t border-[var(--border-subtle)] pt-2.5">
                    <div className="flex items-center justify-between">
                      <span className="font-medium text-[var(--text-secondary)]">推理参数</span>
                      <button
                        type="button"
                        onClick={() =>
                          void updateConversationSettings(activeConv.id, {
                            temperature: 0.7,
                            topP: undefined,
                            maxTokens: undefined,
                            contextMessages: 16
                          })
                        }
                        className="text-[11px] text-teal-700 hover:underline dark:text-teal-400"
                      >
                        恢复默认
                      </button>
                    </div>
                    <div className="grid grid-cols-2 gap-3 text-[11px]">
                      <label className="space-y-1">
                        <div className="flex justify-between text-[var(--text-muted)]">
                          <span>温度</span>
                          <span className="font-mono">{(activeConv.settings.temperature ?? 0.7).toFixed(2)}</span>
                        </div>
                        <input
                          type="range"
                          min={0}
                          max={2}
                          step={0.05}
                          value={activeConv.settings.temperature ?? 0.7}
                          onChange={(e) =>
                            void updateConversationSettings(activeConv.id, {
                              temperature: parseFloat(e.target.value)
                            })
                          }
                          className="w-full accent-teal-600"
                        />
                      </label>
                      <label className="space-y-1">
                        <div className="flex justify-between text-[var(--text-muted)]">
                          <span>上下文</span>
                          <span className="font-mono">{activeConv.settings.contextMessages ?? 16} 条</span>
                        </div>
                        <input
                          type="range"
                          min={2}
                          max={60}
                          step={2}
                          value={activeConv.settings.contextMessages ?? 16}
                          onChange={(e) =>
                            void updateConversationSettings(activeConv.id, {
                              contextMessages: parseInt(e.target.value, 10)
                            })
                          }
                          className="w-full accent-teal-600"
                        />
                      </label>
                    </div>
                  </div>

                  {/* Theme & Export */}
                  <div className="space-y-2 border-t border-[var(--border-subtle)] pt-2.5">
                    <div className="flex items-center justify-between text-[11px]">
                      <span className="font-medium text-[var(--text-secondary)]">皮肤与壁纸</span>
                      <button
                        type="button"
                        onClick={() => {
                          setMoreMenuOpen(false)
                          setSettingsTab('beautify')
                          setActiveTab('settings')
                        }}
                        className="text-teal-700 hover:underline dark:text-teal-400"
                      >
                        更多美化 →
                      </button>
                    </div>
                    <div className="flex gap-1.5 overflow-x-auto pb-0.5">
                      {THEME_PACKS.map((pack) => {
                        const selected = (settings.themePackId || 'default') === pack.id
                        return (
                          <button
                            key={pack.id}
                            type="button"
                            onClick={() => {
                              void updateSettings({ themePackId: pack.id })
                              setMoreMenuOpen(false)
                            }}
                            className={cn(
                              'shrink-0 flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px]',
                              selected
                                ? 'chatone-accent-pill font-semibold'
                                : 'border-[var(--border-subtle)] bg-[var(--bg-muted)]/35'
                            )}
                          >
                            <span
                              className="h-2.5 w-2.5 rounded-full border border-black/15"
                              style={{ backgroundColor: pack.swatches[1] }}
                            />
                            <span>{pack.name}</span>
                          </button>
                        )
                      })}
                    </div>
                  </div>

                  <div className="space-y-1.5 border-t border-[var(--border-subtle)] pt-2.5">
                    <div className="text-[11px] font-medium text-[var(--text-secondary)]">导出当前对话</div>
                    <div className="grid grid-cols-4 gap-1.5">
                      {(
                        [
                          ['markdown', 'MD'],
                          ['html', 'HTML'],
                          ['doc', 'Word'],
                          ['json', 'JSON']
                        ] as const
                      ).map(([fmt, label]) => (
                        <button
                          key={fmt}
                          type="button"
                          onClick={() => {
                            setMoreMenuOpen(false)
                            void handleExport(fmt)
                          }}
                          className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-muted)]/35 py-1.5 text-[11px] font-medium text-[var(--text-primary)]"
                        >
                          {label}
                        </button>
                      ))}
                    </div>
                  </div>
                </div>
                </div>,
                document.body
              )}
          </div>
        </div>
      </header>

      {/* Floating In-Conversation Search Bar (Ctrl+F) */}
      {findOpen && (
        <div className="relative z-10 flex items-center justify-between gap-2 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)]/92 px-4 py-2 text-xs backdrop-blur-md">
          <div className="flex flex-1 items-center gap-2 max-w-md">
            <Search className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
            <input
              ref={findInputRef}
              type="text"
              value={findQuery}
              onChange={(e) => {
                setFindQuery(e.target.value)
                setFindIndex(0)
              }}
              onKeyDown={(e) => {
                if (e.key === 'Escape') {
                  setFindOpen(false)
                } else if (e.key === 'Enter' && findMatches.length > 0) {
                  e.preventDefault()
                  setFindIndex((i) => (e.shiftKey ? i - 1 : i + 1))
                }
              }}
              placeholder="搜索当前对话中的消息或思考内容..."
              className="w-full bg-transparent text-xs text-[var(--text-primary)] placeholder:text-[var(--text-muted)] outline-none"
            />
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            <span className="font-mono text-[11px] text-[var(--text-muted)]">
              {findQuery.trim()
                ? findMatches.length > 0
                  ? `${(((findIndex % findMatches.length) + findMatches.length) % findMatches.length) + 1} / ${findMatches.length}`
                  : '0 匹配'
                : ''}
            </span>
            <button
              type="button"
              disabled={findMatches.length === 0}
              onClick={() => setFindIndex((i) => i - 1)}
              className="rounded-md p-1 text-[var(--text-secondary)] hover:bg-[var(--bg-muted)] disabled:opacity-35"
              title="上一条 (Shift+Enter)"
            >
              <ArrowUp className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              disabled={findMatches.length === 0}
              onClick={() => setFindIndex((i) => i + 1)}
              className="rounded-md p-1 text-[var(--text-secondary)] hover:bg-[var(--bg-muted)] disabled:opacity-35"
              title="下一条 (Enter)"
            >
              <ArrowDown className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onClick={() => setFindOpen(false)}
              className="rounded-md p-1 text-[var(--text-muted)] hover:bg-[var(--bg-muted)] hover:text-[var(--text-primary)]"
              title="关闭搜索 (Esc)"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      )}

      {/* Sub-Agent Context Banner (when inside a sub-agent or parent with active branches) */}
      {parentConv && (
        <div className="relative z-10 flex flex-wrap items-center justify-between gap-2 border-b border-teal-600/20 bg-teal-600/[0.06] backdrop-blur-sm px-4 py-2 text-xs dark:border-teal-400/20 dark:bg-teal-400/[0.08]">
          <div className="flex items-center gap-2 min-w-0 flex-1">
            <GitBranch className="h-3.5 w-3.5 shrink-0 text-teal-700 dark:text-teal-300" />
            <span className="truncate font-medium text-teal-900 dark:text-teal-100">
              隔离支线「{activeConv.title}」
            </span>
            <span className="hidden @md:inline truncate text-[11px] text-teal-700/80 dark:text-teal-300/80">
              · 隶属主对话《{parentConv.title}》
              {activeConv.subagentGoal ? ` · 目标：${activeConv.subagentGoal}` : ''}
            </span>
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={() => selectConversation(parentConv.id)}
              className="inline-flex items-center gap-1 whitespace-nowrap rounded-lg border border-teal-600/25 bg-[var(--bg-surface)] px-2.5 py-1 text-[11px] font-medium text-teal-800 hover:bg-teal-600/10 dark:border-teal-400/30 dark:text-teal-200"
            >
              <ArrowLeft className="h-3 w-3 shrink-0" />
              <span>返回主对话</span>
            </button>
            <button
              type="button"
              disabled={handoffBusy || activeConv.messages.length === 0}
              onClick={() => {
                setHandoffBusy(true)
                void handoffSubagentToParent({
                  subagentId: activeConv.id,
                  mode: 'ai-summary',
                  alsoSaveMemory: true
                })
                  .catch((err) => {
                    showExportNotice(err instanceof Error ? err.message : '回传失败')
                  })
                  .finally(() => setHandoffBusy(false))
              }}
              className="chatone-btn-primary inline-flex items-center gap-1 whitespace-nowrap rounded-lg px-2.5 py-1 text-[11px] font-medium disabled:opacity-45"
              title="总结本支线结果并回传到主对话，同时沉淀为全局共享记忆"
            >
              {handoffBusy ? (
                <Loader2 className="h-3 w-3 shrink-0 animate-spin" />
              ) : (
                <CornerUpLeft className="h-3 w-3 shrink-0" />
              )}
              <span>{handoffBusy ? '总结回传中...' : '回传主对话（存全局记忆）'}</span>
            </button>
          </div>
        </div>
      )}

      {!parentConv && childSubagents.length > 0 && (
        <div className="relative z-10 flex items-center gap-2 overflow-x-auto border-b border-[var(--border-subtle)] bg-[var(--bg-muted)]/60 backdrop-blur-sm px-4 py-1.5 text-[11px]">
          <span className="inline-flex shrink-0 items-center gap-1 font-medium text-[var(--text-secondary)]">
            <GitBranch className="h-3 w-3 text-teal-600 dark:text-teal-400" />
            子 Agent 支线 ({childSubagents.length}):
          </span>
          {childSubagents.map((sub) => {
            const subStreaming = Boolean(streamingByConv[sub.id])
            return (
              <button
                key={sub.id}
                type="button"
                onClick={() => selectConversation(sub.id)}
                className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-0.5 text-[11px] font-medium text-[var(--text-primary)] hover:border-teal-600/40 hover:text-teal-800 dark:hover:text-teal-200 transition-colors"
              >
                {subStreaming && (
                  <span className="h-1.5 w-1.5 rounded-full bg-teal-500 animate-pulse" />
                )}
                <span className="max-w-[160px] truncate">{sub.title}</span>
              </button>
            )
          })}
        </div>
      )}

      {/* Message List / Empty State */}
      <div className="relative z-10 flex-1 min-h-0">
        <div
          ref={scrollContainerRef}
          onScroll={handleScroll}
          className={cn(
            'chatone-chat-scroll h-full overflow-y-auto px-4 py-6',
            activeConv.messages.length === 0 && !wallpaperUrl && 'chatone-hero-glow'
          )}
        >
          {activeConv.messages.length === 0 ? (
            <div className="mx-auto flex max-w-3xl flex-col items-center justify-center pt-6 pb-8">
              <div className="chatone-brand-badge relative mb-5 flex h-14 w-14 items-center justify-center rounded-2xl ring-4 ring-white/20 dark:ring-white/5">
                <Sparkles className="h-6 w-6" />
                <span className="absolute -right-1 -top-1 h-3 w-3 rounded-full bg-amber-400 ring-2 ring-[var(--bg-app)]" />
              </div>
              <h1 className="text-2xl font-semibold tracking-tight text-[var(--text-primary)]">
                今天想一起探索什么？
              </h1>
              <div className="mt-2.5 inline-flex flex-wrap items-center justify-center gap-2 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)]/90 backdrop-blur-sm px-3.5 py-1 text-xs text-[var(--text-secondary)] shadow-2xs">
                <span
                  className="h-1.5 w-1.5 rounded-full"
                  style={{ backgroundColor: 'var(--accent)' }}
                />
                <span>
                  模型：<strong className="font-medium text-[var(--text-primary)]">{currentModelInfo?.name || currentModelId}</strong>
                </span>
                {activePreset && (
                  <>
                    <span className="opacity-40">·</span>
                    <span>
                      {activePreset.icon} {activePreset.name}
                    </span>
                  </>
                )}
                <span className="opacity-40">·</span>
                <button
                  type="button"
                  onClick={() => {
                    setSettingsTab('beautify')
                    setActiveTab('settings')
                  }}
                  className="inline-flex items-center gap-1 font-medium hover:underline"
                  style={{ color: 'var(--accent)' }}
                >
                  <Palette className="h-3 w-3" />
                  换肤/壁纸
                </button>
              </div>

              {!hasReadyProvider && (
                <div className="mt-6 flex w-full items-center justify-between gap-4 rounded-2xl border border-amber-200 bg-amber-50/80 px-4 py-3.5 text-left dark:border-amber-500/30 dark:bg-amber-500/10">
                  <div className="flex items-start gap-3">
                    <div className="mt-0.5 flex h-8 w-8 flex-shrink-0 items-center justify-center rounded-xl bg-amber-500/15 text-amber-600 dark:text-amber-300">
                      <KeyRound className="h-4 w-4" />
                    </div>
                    <div>
                      <div className="text-xs font-semibold text-amber-900 dark:text-amber-200">
                        欢迎使用 ChatOne！请先配置一个模型服务商
                      </div>
                      <div className="mt-0.5 text-[11px] text-amber-700 dark:text-amber-300/80">
                        支持 OpenAI、Claude、Gemini、DeepSeek、OpenRouter 或本地 Ollama（无需 Key）。
                      </div>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => setActiveTab('settings')}
                    className="flex-shrink-0 whitespace-nowrap rounded-xl bg-amber-600 hover:bg-amber-700 px-3.5 py-2 text-xs font-medium text-white shadow-xs transition-colors"
                  >
                    立即配置
                  </button>
                </div>
              )}

              {/* Quick-Start Preset Cards */}
              {quickPresets.length > 0 && (
                <div className="mt-8 w-full">
                  <div className="mb-3 flex items-center justify-between text-xs font-medium text-[var(--text-muted)] px-1">
                    <span>快速选择助手预设（置顶优先）</span>
                    <button
                      type="button"
                      onClick={() => setPresetDrawerOpen(true)}
                      className="text-teal-700 dark:text-teal-400 hover:underline font-medium"
                    >
                      打开预设工作台 →
                    </button>
                  </div>
                  <div className="grid grid-cols-1 @sm:grid-cols-2 @xl:grid-cols-3 gap-3">
                    {quickPresets.map((preset) => {
                      const isSelected = activeConv.settings.presetId === preset.id
                      return (
                        <button
                          key={preset.id}
                          type="button"
                          onClick={() => void handleApplyPreset(preset)}
                          className={cn(
                            'chatone-card group flex flex-col items-start gap-1.5 rounded-2xl p-4 text-left transition-all duration-150 hover:-translate-y-0.5 hover:shadow-md',
                            isSelected
                              ? 'border-teal-600/50 bg-teal-50/70 dark:border-teal-400/50 dark:bg-teal-500/10'
                              : 'hover:border-teal-600/35 dark:hover:border-teal-400/35'
                          )}
                        >
                          <div className="flex w-full items-center justify-between">
                            <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-[var(--bg-muted)] text-base leading-none">
                              {preset.icon}
                            </span>
                            <span className="rounded-full bg-[var(--bg-muted)] px-2 py-0.5 text-[10px] font-medium text-[var(--text-secondary)]">
                              {preset.category}
                            </span>
                          </div>
                          <div className="mt-1 text-xs font-semibold text-[var(--text-primary)]">
                            {preset.name}
                          </div>
                          <div className="text-[11px] leading-relaxed text-[var(--text-secondary)] line-clamp-2">
                            {preset.description}
                          </div>
                        </button>
                      )
                    })}
                  </div>
                </div>
              )}

              {/* Quick Starter Prompts */}
              <div className="mt-6 flex flex-wrap items-center justify-center gap-2">
                {[
                  { label: '💡 拆解复杂问题', prompt: '请帮我结构化拆解一个复杂问题，先给出核心框架，再逐步展开。' },
                  { label: '💻 代码架构评审', prompt: '请扮演资深架构师，帮我评审一段代码的可维护性、性能隐患和边界情况。' },
                  { label: '🎭 沉浸剧情 / 角色扮演', prompt: '我们来开启一段沉浸式互动故事吧！请先用简洁有画面感的文字设定开场场景。' },
                  { label: '📝 提炼文章核心', prompt: '接下来我会发给你一段资料，请帮我提炼出 5 条最关键的洞察与行动建议。' }
                ].map((starter) => (
                  <button
                    key={starter.label}
                    type="button"
                    onClick={() => {
                      if (!hasReadyProvider) {
                        setSettingsTab('providers')
                        setActiveTab('settings')
                        return
                      }
                      void sendMessage(activeConv.id, starter.prompt).then((res) => {
                        if (!res.ok && res.error) showExportNotice(res.error)
                      })
                    }}
                    className="rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)]/85 backdrop-blur-xs px-3 py-1.5 text-xs text-[var(--text-secondary)] shadow-2xs transition-all hover:-translate-y-0.5 hover:border-teal-600/40 hover:text-[var(--text-primary)]"
                  >
                    {starter.label}
                  </button>
                ))}
              </div>
            </div>
          ) : (
            <div className="mx-auto max-w-4xl space-y-6 pb-4">
              {activeConv.messages.map((msg, idx) => {
                const isMatch = findOpen && findQuery.trim() && findMatchSet.has(msg.id)
                const searchMatch = isMatch
                  ? activeMatchMsgId === msg.id
                    ? 'active'
                    : 'match'
                  : null
                return (
                  <MessageItem
                    key={msg.id}
                    conversationId={activeConv.id}
                    message={msg}
                    isStreaming={activeStreaming?.messageId === msg.id}
                    searchMatch={searchMatch}
                    messagesFromEnd={activeConv.messages.length - 1 - idx}
                    convRegexRules={activeConv.settings.regexRules}
                    parentConversationId={activeConv.parentConversationId}
                  />
                )
              })}
            </div>
          )}
        </div>

        {/* Jump to Bottom Button */}
        {showScrollBottom && (
          <button
            type="button"
            onClick={scrollToBottom}
            className="absolute bottom-4 left-1/2 -translate-x-1/2 flex items-center gap-1.5 rounded-full border border-zinc-200 dark:border-zinc-700 bg-white/95 dark:bg-zinc-900/95 px-3 py-1.5 text-xs font-medium text-zinc-700 dark:text-zinc-200 shadow-lg hover:bg-zinc-50 dark:hover:bg-zinc-800 transition-all"
          >
            <ArrowDown className="h-3.5 w-3.5" />
            <span>回到底部</span>
          </button>
        )}
      </div>

      {/* Composer */}
      <Composer conversation={activeConv} />

      {promptPreviewOpen && (
        <PromptPreviewModal
          conversation={activeConv}
          modelId={currentModelId || ''}
          onClose={() => setPromptPreviewOpen(false)}
        />
      )}

      {memoryTableModalOpen && (
        <MemoryTableModal
          conversation={activeConv}
          onClose={() => setMemoryTableModalOpen(false)}
        />
      )}
    </div>
  )
}
