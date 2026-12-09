import React, { useEffect, useMemo, useRef, useState } from 'react'
import {
  ArrowDown,
  Bot,
  Brain,
  Check,
  ChevronDown,
  Code2,
  Download,
  Eye,
  FolderOpen,
  KeyRound,
  MessageSquarePlus,
  Search,
  SlidersHorizontal,
  Sparkles,
  Wrench,
  X
} from 'lucide-react'
import type { AssistantPreset } from '@shared/types'
import { useAppStore } from '@/store/useAppStore'
import { getBridge } from '@/lib/bridge'
import { cn } from '@/lib/utils'
import { Composer } from './Composer'
import { MessageItem } from './MessageItem'

export const ChatView: React.FC = () => {
  const conversations = useAppStore((s) => s.conversations)
  const activeConversationId = useAppStore((s) => s.activeConversationId)
  const providers = useAppStore((s) => s.providers)
  const presets = useAppStore((s) => s.presets)
  const settings = useAppStore((s) => s.settings)
  const streamingByConv = useAppStore((s) => s.streamingByConv)
  const artifact = useAppStore((s) => s.artifact)
  const workPanelOpen = useAppStore((s) => s.workPanelOpen)

  const setActiveTab = useAppStore((s) => s.setActiveTab)
  const createConversation = useAppStore((s) => s.createConversation)
  const setConversationModel = useAppStore((s) => s.setConversationModel)
  const updateConversationSettings = useAppStore((s) => s.updateConversationSettings)
  const openArtifact = useAppStore((s) => s.openArtifact)
  const closeArtifact = useAppStore((s) => s.closeArtifact)
  const setWorkPanelOpen = useAppStore((s) => s.setWorkPanelOpen)

  const activeConv = useMemo(
    () => conversations.find((c) => c.id === activeConversationId) ?? null,
    [conversations, activeConversationId]
  )

  const [modelDropdownOpen, setModelDropdownOpen] = useState(false)
  const [modelSearch, setModelSearch] = useState('')
  const [paramsOpen, setParamsOpen] = useState(false)
  const [exportOpen, setExportOpen] = useState(false)
  const [promptModalOpen, setPromptModalOpen] = useState(false)
  const [promptDraft, setPromptDraft] = useState('')
  const [exportStatus, setExportStatus] = useState<string | null>(null)
  const [showScrollBottom, setShowScrollBottom] = useState(false)

  const modelRef = useRef<HTMLDivElement>(null)
  const paramsRef = useRef<HTMLDivElement>(null)
  const exportRef = useRef<HTMLDivElement>(null)
  const scrollContainerRef = useRef<HTMLDivElement>(null)
  const autoScrollRef = useRef(true)
  const exportTimerRef = useRef<number | null>(null)

  useEffect(() => {
    const onDocClick = (e: MouseEvent) => {
      if (modelRef.current && !modelRef.current.contains(e.target as Node)) {
        setModelDropdownOpen(false)
      }
      if (paramsRef.current && !paramsRef.current.contains(e.target as Node)) {
        setParamsOpen(false)
      }
      if (exportRef.current && !exportRef.current.contains(e.target as Node)) {
        setExportOpen(false)
      }
    }
    document.addEventListener('mousedown', onDocClick)
    return () => {
      document.removeEventListener('mousedown', onDocClick)
      if (exportTimerRef.current) clearTimeout(exportTimerRef.current)
    }
  }, [])

  useEffect(() => {
    if (!promptModalOpen) return
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setPromptModalOpen(false)
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [promptModalOpen])

  useEffect(() => {
    if (activeConv) {
      setPromptDraft(activeConv.settings.systemPrompt ?? '')
      autoScrollRef.current = true
      setShowScrollBottom(false)
    }
  }, [activeConv?.id])

  const activeStreaming = activeConv ? streamingByConv[activeConv.id] : undefined
  const lastMsg = activeConv?.messages[activeConv.messages.length - 1]

  useEffect(() => {
    if (!autoScrollRef.current) return
    const el = scrollContainerRef.current
    if (!el) return
    el.scrollTo({ top: el.scrollHeight, behavior: activeStreaming ? 'auto' : 'smooth' })
  }, [
    activeConv?.id,
    activeConv?.messages.length,
    lastMsg?.content,
    lastMsg?.reasoning,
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

  const currentProvider = useMemo(() => {
    if (!activeConv) return undefined
    const pid = activeConv.providerId || settings.defaultProviderId
    const matched = pid ? providers.find((p) => p.id === pid && p.enabled) : undefined
    return (
      matched ??
      providers.find((p) => p.enabled && p.models.length > 0) ??
      providers.find((p) => p.enabled)
    )
  }, [activeConv, providers, settings.defaultProviderId])

  const currentModelId =
    activeConv?.modelId ||
    settings.defaultModelId ||
    currentProvider?.models[0]?.id ||
    '未选择模型'

  const currentModelInfo = currentProvider?.models.find((m) => m.id === currentModelId)
  const activePreset = presets.find((p) => p.id === activeConv?.settings.presetId)

  const hasReadyProvider = useMemo(
    () =>
      providers.some(
        (p) =>
          p.enabled &&
          p.models.length > 0 &&
          (p.protocol === 'ollama' || Boolean(p.apiKey.trim()))
      ),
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
    await updateConversationSettings(activeConv.id, {
      presetId: preset.id,
      systemPrompt: preset.systemPrompt,
      temperature: preset.temperature ?? activeConv.settings.temperature,
      maxTokens: preset.maxTokens ?? activeConv.settings.maxTokens,
      contextMessages: preset.contextMessages ?? activeConv.settings.contextMessages,
      enableSearch: preset.enableSearch ?? activeConv.settings.enableSearch,
      enableThinking: preset.enableThinking ?? activeConv.settings.enableThinking
    })
    if (preset.defaultProviderId && preset.defaultModelId) {
      await setConversationModel(activeConv.id, preset.defaultProviderId, preset.defaultModelId)
    }
    setPromptDraft(preset.systemPrompt)
  }

  const handleSaveSystemPrompt = async () => {
    if (!activeConv) return
    await updateConversationSettings(activeConv.id, {
      systemPrompt: promptDraft
    })
    setPromptModalOpen(false)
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
      <div className="flex flex-1 flex-col items-center justify-center bg-white dark:bg-[#0f1117] p-8 text-center">
        <div className="mb-4 flex h-14 w-14 items-center justify-center rounded-2xl bg-indigo-50 dark:bg-indigo-500/15 text-indigo-600 dark:text-indigo-300">
          <Bot className="h-7 w-7" />
        </div>
        <h2 className="text-lg font-semibold text-zinc-900 dark:text-zinc-100">暂无选中的对话</h2>
        <p className="mt-1.5 text-sm text-zinc-500 dark:text-zinc-400">
          创建一个新对话，开始使用多模型智能工作台
        </p>
        <button
          type="button"
          onClick={() => void createConversation()}
          className="mt-5 inline-flex items-center gap-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 px-4 py-2.5 text-sm font-medium text-white shadow-sm transition-colors"
        >
          <MessageSquarePlus className="h-4 w-4" />
          <span>新建对话</span>
        </button>
      </div>
    )
  }

  return (
    <div className="flex flex-1 flex-col min-w-0 h-full bg-white dark:bg-[#0f1117]">
      {/* Top Header */}
      <header className="flex items-center justify-between gap-3 border-b border-zinc-200/80 dark:border-white/[0.08] px-4 py-2.5 bg-white/80 dark:bg-[#0f1117]/90 backdrop-blur-sm z-10">
        <div className="flex items-center gap-2 min-w-0">
          {/* Searchable Provider/Model Selector */}
          <div className="relative" ref={modelRef}>
            <button
              type="button"
              onClick={() => {
                setModelDropdownOpen((v) => !v)
                setModelSearch('')
              }}
              className="flex items-center gap-2 rounded-xl border border-zinc-200 dark:border-white/10 bg-zinc-50/80 hover:bg-zinc-100 dark:bg-white/[0.04] dark:hover:bg-white/[0.08] px-3 py-1.5 text-xs transition-colors max-w-[280px]"
            >
              <span className="truncate font-semibold text-zinc-900 dark:text-zinc-100">
                {currentModelInfo?.name || currentModelId}
              </span>
              {currentProvider && (
                <span className="hidden sm:inline-block truncate rounded bg-zinc-200/70 dark:bg-white/10 px-1.5 py-0.5 text-[10px] text-zinc-600 dark:text-zinc-300">
                  {currentProvider.name}
                </span>
              )}
              <ChevronDown className="h-3.5 w-3.5 flex-shrink-0 text-zinc-400" />
            </button>

            {modelDropdownOpen && (
              <div className="absolute left-0 top-10 z-50 w-80 rounded-xl border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 shadow-xl overflow-hidden">
                <div className="border-b border-zinc-200/80 dark:border-zinc-800 p-2">
                  <div className="relative">
                    <Search className="h-3.5 w-3.5 text-zinc-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
                    <input
                      autoFocus
                      type="text"
                      value={modelSearch}
                      onChange={(e) => setModelSearch(e.target.value)}
                      placeholder="搜索服务商或模型名称..."
                      className="w-full rounded-lg bg-zinc-100 dark:bg-zinc-800 pl-8 pr-3 py-1.5 text-xs text-zinc-900 dark:text-zinc-100 placeholder:text-zinc-400 focus:outline-none"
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
                          {!prov.apiKey && prov.protocol !== 'ollama' && (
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
                                'flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs transition-colors',
                                selected
                                  ? 'bg-indigo-50 text-indigo-900 dark:bg-indigo-500/20 dark:text-indigo-100'
                                  : 'text-zinc-700 dark:text-zinc-200 hover:bg-zinc-100 dark:hover:bg-zinc-800'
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
                                    <Brain className="h-3 w-3 text-violet-500" />
                                  </span>
                                )}
                                {m.capabilities?.tools && (
                                  <span title="支持工具调用">
                                    <Wrench className="h-3 w-3 text-amber-500" />
                                  </span>
                                )}
                                {selected && <Check className="h-3.5 w-3.5 text-indigo-500 ml-1" />}
                              </div>
                            </button>
                          )
                        })}
                      </div>
                    ))
                  )}
                </div>
              </div>
            )}
          </div>

          {/* System Prompt & Preset Quick Button */}
          <button
            type="button"
            onClick={() => {
              setPromptDraft(activeConv.settings.systemPrompt ?? '')
              setPromptModalOpen(true)
            }}
            title="编辑系统提示词 / 切换预设"
            className={cn(
              'hidden md:flex items-center gap-1.5 rounded-xl border px-2.5 py-1.5 text-xs transition-colors max-w-[200px]',
              activeConv.settings.systemPrompt
                ? 'border-indigo-200 bg-indigo-50/70 text-indigo-700 dark:border-indigo-500/30 dark:bg-indigo-500/10 dark:text-indigo-300'
                : 'border-zinc-200 dark:border-white/10 text-zinc-600 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-white/[0.06]'
            )}
          >
            <Sparkles className="h-3.5 w-3.5 flex-shrink-0" />
            <span className="truncate">
              {activePreset
                ? `${activePreset.icon} ${activePreset.name}`
                : activeConv.settings.systemPrompt
                  ? '已设提示词'
                  : '系统提示词'}
            </span>
          </button>
        </div>

        {/* Right Controls */}
        <div className="flex items-center gap-1.5">
          {exportStatus && (
            <span className="rounded-md bg-emerald-50 dark:bg-emerald-500/15 px-2 py-1 text-[11px] text-emerald-600 dark:text-emerald-300">
              {exportStatus}
            </span>
          )}

          {/* Parameters Popover */}
          <div className="relative" ref={paramsRef}>
            <button
              type="button"
              onClick={() => setParamsOpen((v) => !v)}
              title="模型参数设置"
              className={cn(
                'flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-xs transition-colors',
                paramsOpen
                  ? 'bg-zinc-200/80 dark:bg-white/10 text-zinc-900 dark:text-zinc-100'
                  : 'text-zinc-600 hover:bg-zinc-100 dark:text-zinc-300 dark:hover:bg-white/[0.06]'
              )}
            >
              <SlidersHorizontal className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">参数</span>
            </button>

            {paramsOpen && (
              <div className="absolute right-0 top-10 z-50 w-72 rounded-xl border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 shadow-xl p-4 space-y-3.5 text-xs">
                <div className="flex items-center justify-between">
                  <span className="font-semibold text-zinc-900 dark:text-zinc-100">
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
                    className="text-[11px] text-indigo-600 hover:underline dark:text-indigo-400"
                  >
                    恢复默认
                  </button>
                </div>

                {/* Temperature */}
                <div className="space-y-1">
                  <div className="flex justify-between text-zinc-600 dark:text-zinc-300">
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
                    className="w-full accent-indigo-600"
                  />
                </div>

                {/* Top P */}
                <div className="space-y-1">
                  <div className="flex justify-between text-zinc-600 dark:text-zinc-300">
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
                    className="w-full accent-indigo-600"
                  />
                </div>

                {/* Max Tokens */}
                <div className="space-y-1">
                  <div className="flex justify-between text-zinc-600 dark:text-zinc-300">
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
                    className="w-full rounded-lg border border-zinc-200 dark:border-zinc-700 bg-zinc-50 dark:bg-zinc-800 px-2.5 py-1.5 text-xs text-zinc-900 dark:text-zinc-100 outline-none focus:border-indigo-400"
                  />
                </div>

                {/* Context Messages */}
                <div className="space-y-1">
                  <div className="flex justify-between text-zinc-600 dark:text-zinc-300">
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
                    className="w-full accent-indigo-600"
                  />
                </div>
              </div>
            )}
          </div>

          {/* Export Dropdown */}
          <div className="relative" ref={exportRef}>
            <button
              type="button"
              onClick={() => setExportOpen((v) => !v)}
              title="导出当前对话"
              className="flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-xs text-zinc-600 hover:bg-zinc-100 dark:text-zinc-300 dark:hover:bg-white/[0.06] transition-colors"
            >
              <Download className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">导出</span>
            </button>

            {exportOpen && (
              <div className="absolute right-0 top-10 z-50 w-36 rounded-xl border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 shadow-xl py-1 text-xs">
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
                    className="w-full text-left px-3 py-1.5 text-zinc-700 dark:text-zinc-200 hover:bg-zinc-100 dark:hover:bg-zinc-800"
                  >
                    {label}
                  </button>
                ))}
              </div>
            )}
          </div>

          {/* Artifact Toggle */}
          <button
            type="button"
            onClick={handleToggleArtifact}
            title="打开/关闭实时预览抽屉 (Artifacts)"
            className={cn(
              'flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-xs font-medium transition-colors',
              artifact.open
                ? 'bg-indigo-50 text-indigo-700 dark:bg-indigo-500/20 dark:text-indigo-300'
                : 'text-zinc-600 hover:bg-zinc-100 dark:text-zinc-300 dark:hover:bg-white/[0.06]'
            )}
          >
            <Code2 className="h-3.5 w-3.5" />
            <span className="hidden lg:inline">预览</span>
          </button>

          {/* Work Panel Toggle */}
          <button
            type="button"
            onClick={() => setWorkPanelOpen(!workPanelOpen)}
            title="打开/关闭工作区面板"
            className={cn(
              'flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-xs font-medium transition-colors',
              workPanelOpen
                ? 'bg-indigo-50 text-indigo-700 dark:bg-indigo-500/20 dark:text-indigo-300'
                : 'text-zinc-600 hover:bg-zinc-100 dark:text-zinc-300 dark:hover:bg-white/[0.06]'
            )}
          >
            <FolderOpen className="h-3.5 w-3.5" />
            <span className="hidden lg:inline">工作区</span>
          </button>
        </div>
      </header>

      {/* Message List / Empty State */}
      <div className="relative flex-1 min-h-0">
        <div
          ref={scrollContainerRef}
          onScroll={handleScroll}
          className="h-full overflow-y-auto px-4 py-6"
        >
          {activeConv.messages.length === 0 ? (
            <div className="mx-auto flex max-w-3xl flex-col items-center justify-center pt-10 pb-8">
              <div className="mb-4 flex h-12 w-12 items-center justify-center rounded-2xl bg-gradient-to-br from-indigo-500 to-violet-600 text-white shadow-md">
                <Sparkles className="h-6 w-6" />
              </div>
              <h1 className="text-2xl font-semibold tracking-tight text-zinc-900 dark:text-zinc-100">
                今天想一起解决什么问题？
              </h1>
              <p className="mt-1.5 text-sm text-zinc-500 dark:text-zinc-400 text-center max-w-md">
                当前模型：
                <span className="font-medium text-zinc-700 dark:text-zinc-200">
                  {currentModelInfo?.name || currentModelId}
                </span>
                {activePreset ? ` · 预设：${activePreset.icon} ${activePreset.name}` : ''}
              </p>

              {!hasReadyProvider && (
                <div className="mt-6 flex w-full items-center justify-between gap-4 rounded-2xl border border-amber-200 bg-amber-50/80 px-4 py-3.5 text-left dark:border-amber-500/30 dark:bg-amber-500/10">
                  <div className="flex items-start gap-3">
                    <div className="mt-0.5 flex h-8 w-8 flex-shrink-0 items-center justify-center rounded-xl bg-amber-500/15 text-amber-600 dark:text-amber-300">
                      <KeyRound className="h-4 w-4" />
                    </div>
                    <div>
                      <div className="text-xs font-semibold text-amber-900 dark:text-amber-200">
                        欢迎使用 ChatPP！请先配置一个模型服务商
                      </div>
                      <div className="mt-0.5 text-[11px] text-amber-700 dark:text-amber-300/80">
                        支持 OpenAI、Claude、Gemini、DeepSeek、OpenRouter 或本地 Ollama（无需 Key）。
                      </div>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => setActiveTab('settings')}
                    className="flex-shrink-0 rounded-xl bg-amber-600 hover:bg-amber-700 px-3.5 py-2 text-xs font-medium text-white shadow-xs transition-colors"
                  >
                    立即配置
                  </button>
                </div>
              )}

              {/* Quick-Start Preset Cards */}
              {presets.length > 0 && (
                <div className="mt-8 w-full">
                  <div className="mb-3 flex items-center justify-between text-xs font-medium text-zinc-400 dark:text-zinc-500 px-1">
                    <span>快速选择助手预设</span>
                    <span>输入 / 调用指令 · @ 切换预设 · Ctrl+K 全局切换</span>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5">
                    {presets.slice(0, 6).map((preset) => {
                      const isSelected = activeConv.settings.presetId === preset.id
                      return (
                        <button
                          key={preset.id}
                          type="button"
                          onClick={() => void handleApplyPreset(preset)}
                          className={cn(
                            'group flex flex-col items-start gap-1.5 rounded-xl border p-3.5 text-left transition-all',
                            isSelected
                              ? 'border-indigo-400 bg-indigo-50/70 dark:border-indigo-500/50 dark:bg-indigo-500/10'
                              : 'border-zinc-200/90 dark:border-white/[0.08] bg-zinc-50/50 hover:bg-zinc-100/70 hover:border-zinc-300 dark:bg-white/[0.02] dark:hover:bg-white/[0.05]'
                          )}
                        >
                          <div className="flex w-full items-center justify-between">
                            <span className="text-lg leading-none">{preset.icon}</span>
                            <span className="rounded-md bg-zinc-200/70 dark:bg-white/[0.08] px-1.5 py-0.5 text-[10px] text-zinc-600 dark:text-zinc-300">
                              {preset.category}
                            </span>
                          </div>
                          <div className="text-xs font-semibold text-zinc-900 dark:text-zinc-100">
                            {preset.name}
                          </div>
                          <div className="text-[11px] leading-relaxed text-zinc-500 dark:text-zinc-400 line-clamp-2">
                            {preset.description}
                          </div>
                        </button>
                      )
                    })}
                  </div>
                </div>
              )}
            </div>
          ) : (
            <div className="mx-auto max-w-4xl space-y-6 pb-4">
              {activeConv.messages.map((msg) => (
                <MessageItem
                  key={msg.id}
                  conversationId={activeConv.id}
                  message={msg}
                  isStreaming={activeStreaming?.messageId === msg.id}
                />
              ))}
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

      {/* System Prompt & Preset Modal */}
      {promptModalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-xs p-4"
          onClick={() => setPromptModalOpen(false)}
        >
          <div
            className="w-full max-w-2xl rounded-2xl border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 shadow-2xl overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between border-b border-zinc-200 dark:border-zinc-800 px-5 py-3.5">
              <div className="flex items-center gap-2">
                <Sparkles className="h-4 w-4 text-indigo-500" />
                <h3 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                  系统提示词与助手预设
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setPromptModalOpen(false)}
                className="rounded-lg p-1 text-zinc-400 hover:bg-zinc-100 hover:text-zinc-700 dark:hover:bg-zinc-800 dark:hover:text-zinc-200"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="p-5 space-y-4">
              {presets.length > 0 && (
                <div className="space-y-2">
                  <div className="text-xs font-medium text-zinc-500 dark:text-zinc-400">
                    从预设快速填充：
                  </div>
                  <div className="flex flex-wrap gap-1.5 max-h-28 overflow-y-auto">
                    {presets.map((preset) => (
                      <button
                        key={preset.id}
                        type="button"
                        onClick={() => {
                          setPromptDraft(preset.systemPrompt)
                          void updateConversationSettings(activeConv.id, {
                            presetId: preset.id,
                            temperature: preset.temperature ?? activeConv.settings.temperature,
                            contextMessages:
                              preset.contextMessages ?? activeConv.settings.contextMessages
                          })
                        }}
                        className={cn(
                          'inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-xs transition-colors',
                          activeConv.settings.presetId === preset.id
                            ? 'border-indigo-400 bg-indigo-50 text-indigo-700 dark:border-indigo-500/50 dark:bg-indigo-500/15 dark:text-indigo-200'
                            : 'border-zinc-200 dark:border-zinc-700 hover:bg-zinc-100 dark:hover:bg-zinc-800 text-zinc-700 dark:text-zinc-300'
                        )}
                      >
                        <span>{preset.icon}</span>
                        <span>{preset.name}</span>
                      </button>
                    ))}
                  </div>
                </div>
              )}

              <div className="space-y-1.5">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-medium text-zinc-700 dark:text-zinc-300">
                    当前对话 System Prompt
                  </span>
                  <span className="text-[11px] text-zinc-400">
                    支持变量：{'{{date}}'} {'{{time}}'} {'{{weekday}}'}
                  </span>
                </div>
                <textarea
                  rows={7}
                  value={promptDraft}
                  onChange={(e) => setPromptDraft(e.target.value)}
                  placeholder="输入系统提示词来设定 AI 的角色、语气、输出格式或约束条件..."
                  className="w-full rounded-xl border border-zinc-200 dark:border-zinc-700 bg-zinc-50 dark:bg-zinc-800/80 p-3 text-xs leading-relaxed text-zinc-900 dark:text-zinc-100 focus:border-indigo-400 focus:outline-none"
                />
              </div>
            </div>

            <div className="flex items-center justify-between border-t border-zinc-200 dark:border-zinc-800 px-5 py-3 bg-zinc-50/70 dark:bg-zinc-900/50">
              <button
                type="button"
                onClick={() => setPromptDraft('')}
                className="text-xs text-zinc-500 hover:text-zinc-800 dark:text-zinc-400 dark:hover:text-zinc-200"
              >
                清空提示词
              </button>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setPromptModalOpen(false)}
                  className="rounded-lg px-3 py-1.5 text-xs text-zinc-600 hover:bg-zinc-200/70 dark:text-zinc-300 dark:hover:bg-zinc-800"
                >
                  取消
                </button>
                <button
                  type="button"
                  onClick={() => void handleSaveSystemPrompt()}
                  className="rounded-lg bg-indigo-600 hover:bg-indigo-700 px-4 py-1.5 text-xs font-medium text-white"
                >
                  保存设置
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
