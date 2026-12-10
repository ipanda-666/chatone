import React, { useEffect, useMemo, useRef, useState } from 'react'
import {
  BookOpen,
  Check,
  ChevronDown,
  Columns2,
  Download,
  MessageSquare,
  Monitor,
  Moon,
  PanelLeftClose,
  PanelLeftOpen,
  Pencil,
  Pin,
  PinOff,
  Plus,
  Plug,
  Search,
  Settings,
  Sparkles,
  Sun,
  Trash2,
  X
} from 'lucide-react'
import type { AssistantPreset, Conversation } from '@shared/types'
import { useAppStore, type NavTab } from '@/store/useAppStore'
import { getBridge } from '@/lib/bridge'
import { cn, formatDateGroup } from '@/lib/utils'

const NAV_ITEMS: Array<{ id: NavTab; label: string; shortLabel: string; icon: React.ComponentType<{ className?: string }> }> = [
  { id: 'chat', label: '对话工作台', shortLabel: '对话', icon: MessageSquare },
  { id: 'compare', label: '多模型对比', shortLabel: '对比', icon: Columns2 },
  { id: 'presets', label: '提示词与助手预设中心', shortLabel: '预设', icon: Sparkles },
  { id: 'knowledge', label: '本地知识库', shortLabel: '知识库', icon: BookOpen },
  { id: 'mcp', label: 'MCP 工具', shortLabel: 'MCP', icon: Plug },
  { id: 'settings', label: '应用设置', shortLabel: '设置', icon: Settings }
]

const DATE_GROUP_ORDER = ['今天', '昨天', '最近 7 天', '更早'] as const

function normalizeDateBucket(ts: number): (typeof DATE_GROUP_ORDER)[number] {
  const g = formatDateGroup(ts)
  if (g === '今天' || g === '昨天' || g === '最近 7 天') return g
  return '更早'
}

export const Sidebar: React.FC = () => {
  const activeTab = useAppStore((s) => s.activeTab)
  const setActiveTab = useAppStore((s) => s.setActiveTab)
  const sidebarCollapsed = useAppStore((s) => s.sidebarCollapsed)
  const toggleSidebar = useAppStore((s) => s.toggleSidebar)
  const settings = useAppStore((s) => s.settings)
  const updateSettings = useAppStore((s) => s.updateSettings)
  const conversations = useAppStore((s) => s.conversations)
  const activeConversationId = useAppStore((s) => s.activeConversationId)
  const presets = useAppStore((s) => s.presets)
  const streamingByConv = useAppStore((s) => s.streamingByConv)
  const createConversation = useAppStore((s) => s.createConversation)
  const selectConversation = useAppStore((s) => s.selectConversation)
  const renameConversation = useAppStore((s) => s.renameConversation)
  const togglePinConversation = useAppStore((s) => s.togglePinConversation)
  const deleteConversation = useAppStore((s) => s.deleteConversation)

  const [searchQuery, setSearchQuery] = useState('')
  const [presetMenuOpen, setPresetMenuOpen] = useState(false)
  const [editingId, setEditingId] = useState<string | null>(null)
  const [editingTitle, setEditingTitle] = useState('')
  const [exportMenuId, setExportMenuId] = useState<string | null>(null)
  const [exportNotice, setExportNotice] = useState<string | null>(null)

  const presetMenuRef = useRef<HTMLDivElement>(null)
  const exportMenuRef = useRef<HTMLDivElement>(null)
  const renameCancelledRef = useRef(false)
  const exportTimerRef = useRef<number | null>(null)

  useEffect(() => {
    const onDocClick = (e: MouseEvent) => {
      if (presetMenuRef.current && !presetMenuRef.current.contains(e.target as Node)) {
        setPresetMenuOpen(false)
      }
      if (exportMenuRef.current && !exportMenuRef.current.contains(e.target as Node)) {
        setExportMenuId(null)
      }
    }
    document.addEventListener('mousedown', onDocClick)
    return () => {
      document.removeEventListener('mousedown', onDocClick)
      if (exportTimerRef.current) clearTimeout(exportTimerRef.current)
    }
  }, [])

  const showNotice = (msg: string) => {
    setExportNotice(msg)
    if (exportTimerRef.current) clearTimeout(exportTimerRef.current)
    exportTimerRef.current = window.setTimeout(() => setExportNotice(null), 2400)
  }

  const cycleTheme = () => {
    const order: Array<'light' | 'dark' | 'system'> = ['light', 'dark', 'system']
    const idx = order.indexOf(settings.theme)
    const nextTheme = order[(idx + 1) % order.length]
    void updateSettings({ theme: nextTheme })
  }

  const ThemeIcon =
    settings.theme === 'light' ? Sun : settings.theme === 'dark' ? Moon : Monitor
  const themeLabel =
    settings.theme === 'light'
      ? '主题：浅色（点击切换）'
      : settings.theme === 'dark'
        ? '主题：深色（点击切换）'
        : '主题：跟随系统（点击切换）'

  const filteredConversations = useMemo(() => {
    const q = searchQuery.trim().toLowerCase()
    const sorted = [...conversations].sort((a, b) => b.updatedAt - a.updatedAt)
    if (!q) return sorted
    return sorted.filter(
      (c) =>
        c.title.toLowerCase().includes(q) ||
        c.messages.some((m) => m.content.toLowerCase().includes(q))
    )
  }, [conversations, searchQuery])

  const pinnedList = useMemo(
    () => filteredConversations.filter((c) => c.pinned),
    [filteredConversations]
  )

  const groupedList = useMemo(() => {
    const unpinned = filteredConversations.filter((c) => !c.pinned)
    const buckets: Record<(typeof DATE_GROUP_ORDER)[number], Conversation[]> = {
      今天: [],
      昨天: [],
      '最近 7 天': [],
      更早: []
    }
    for (const c of unpinned) {
      buckets[normalizeDateBucket(c.updatedAt)].push(c)
    }
    return DATE_GROUP_ORDER.map((label) => ({ label, items: buckets[label] })).filter(
      (g) => g.items.length > 0
    )
  }, [filteredConversations])

  const handleCreateFromPreset = async (preset: AssistantPreset) => {
    setPresetMenuOpen(false)
    await createConversation({ preset })
  }

  const startRename = (conv: Conversation, e: React.MouseEvent) => {
    e.stopPropagation()
    renameCancelledRef.current = false
    setExportMenuId(null)
    setEditingId(conv.id)
    setEditingTitle(conv.title)
  }

  const commitRename = async (id: string) => {
    if (renameCancelledRef.current) {
      renameCancelledRef.current = false
      setEditingId(null)
      return
    }
    if (editingId !== id) return
    const nextTitle = editingTitle.trim()
    setEditingId(null)
    if (nextTitle) {
      await renameConversation(id, nextTitle)
    }
  }

  const handleExport = async (
    conv: Conversation,
    format: 'markdown' | 'html' | 'json' | 'doc'
  ) => {
    setExportMenuId(null)
    try {
      const res = await getBridge().exportConversation(conv, format)
      if (res.saved) {
        showNotice(`已导出 ${conv.title}`)
      }
    } catch {
      showNotice('导出失败')
    }
  }

  const renderConversationRow = (conv: Conversation) => {
    const isActive = conv.id === activeConversationId && activeTab === 'chat'
    const isStreaming = Boolean(streamingByConv[conv.id])
    const isEditing = editingId === conv.id
    const showExportMenu = exportMenuId === conv.id

    return (
      <div
        key={conv.id}
        onClick={() => {
          if (!isEditing) selectConversation(conv.id)
        }}
        className={cn(
          'group relative flex items-center gap-2 rounded-lg px-2.5 py-2 text-sm transition-colors cursor-pointer select-none',
          isActive
            ? 'bg-indigo-50 text-indigo-950 dark:bg-indigo-500/15 dark:text-indigo-100 font-medium'
            : 'text-zinc-700 hover:bg-zinc-100/80 dark:text-zinc-300 dark:hover:bg-white/[0.05]'
        )}
      >
        <div className="relative flex-shrink-0">
          {isStreaming ? (
            <span className="flex h-2 w-2">
              <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-indigo-400 opacity-75" />
              <span className="relative inline-flex rounded-full h-2 w-2 bg-indigo-500" />
            </span>
          ) : conv.pinned ? (
            <Pin className="w-3.5 h-3.5 text-indigo-500 dark:text-indigo-400" />
          ) : (
            <MessageSquare className="w-3.5 h-3.5 text-zinc-400 dark:text-zinc-500" />
          )}
        </div>

        {isEditing ? (
          <div
            className="flex-1 flex items-center gap-1 min-w-0"
            onClick={(e) => e.stopPropagation()}
          >
            <input
              autoFocus
              value={editingTitle}
              onChange={(e) => setEditingTitle(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                  e.preventDefault()
                  void commitRename(conv.id)
                } else if (e.key === 'Escape') {
                  e.preventDefault()
                  renameCancelledRef.current = true
                  setEditingId(null)
                }
              }}
              onBlur={() => void commitRename(conv.id)}
              className="w-full rounded bg-white dark:bg-zinc-900 border border-indigo-400 px-1.5 py-0.5 text-xs text-zinc-900 dark:text-zinc-100 outline-none"
            />
            <button
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => void commitRename(conv.id)}
              className="p-0.5 text-emerald-600 hover:text-emerald-500"
              title="保存"
            >
              <Check className="w-3.5 h-3.5" />
            </button>
          </div>
        ) : (
          <span className="flex-1 truncate text-[13px] leading-snug">{conv.title || '新对话'}</span>
        )}

        {!isEditing && (
          <div
            className={cn(
              'flex items-center gap-0.5 transition-opacity',
              showExportMenu ? 'opacity-100' : 'opacity-0 group-hover:opacity-100'
            )}
            onClick={(e) => e.stopPropagation()}
          >
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation()
                void togglePinConversation(conv.id)
              }}
              className="p-1 rounded hover:bg-zinc-200/80 dark:hover:bg-white/10 text-zinc-500 hover:text-zinc-800 dark:text-zinc-400 dark:hover:text-zinc-100"
              title={conv.pinned ? '取消置顶' : '置顶对话'}
            >
              {conv.pinned ? <PinOff className="w-3 h-3" /> : <Pin className="w-3 h-3" />}
            </button>
            <button
              type="button"
              onClick={(e) => startRename(conv, e)}
              className="p-1 rounded hover:bg-zinc-200/80 dark:hover:bg-white/10 text-zinc-500 hover:text-zinc-800 dark:text-zinc-400 dark:hover:text-zinc-100"
              title="重命名"
            >
              <Pencil className="w-3 h-3" />
            </button>
            <div className="relative" ref={showExportMenu ? exportMenuRef : undefined}>
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation()
                  setExportMenuId(showExportMenu ? null : conv.id)
                }}
                className="p-1 rounded hover:bg-zinc-200/80 dark:hover:bg-white/10 text-zinc-500 hover:text-zinc-800 dark:text-zinc-400 dark:hover:text-zinc-100"
                title="导出对话"
              >
                <Download className="w-3 h-3" />
              </button>
              {showExportMenu && (
                <div className="absolute right-0 top-7 z-40 w-32 rounded-lg border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 shadow-lg py-1 text-xs">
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
                      onClick={() => void handleExport(conv, fmt)}
                      className="w-full text-left px-3 py-1.5 text-zinc-700 dark:text-zinc-200 hover:bg-zinc-100 dark:hover:bg-zinc-800"
                    >
                      {label}
                    </button>
                  ))}
                </div>
              )}
            </div>
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation()
                void deleteConversation(conv.id)
              }}
              className="p-1 rounded hover:bg-red-100 dark:hover:bg-red-500/20 text-zinc-500 hover:text-red-600 dark:text-zinc-400 dark:hover:text-red-400"
              title="删除对话"
            >
              <Trash2 className="w-3 h-3" />
            </button>
          </div>
        )}
      </div>
    )
  }

  return (
    <aside className="flex h-full flex-shrink-0 select-none">
      {/* Left Icon Rail */}
      <nav className="flex w-[64px] flex-col items-center justify-between border-r border-zinc-200 dark:border-white/[0.08] bg-zinc-100/90 dark:bg-[#090a0f] py-3">
        <div className="flex flex-col items-center gap-1.5 w-full px-1.5">
          <div
            className="mb-1 flex h-9 w-9 items-center justify-center rounded-xl bg-gradient-to-br from-indigo-500 to-violet-600 text-white font-bold text-sm shadow-sm"
            title="ChatPP"
          >
            C+
          </div>

          {NAV_ITEMS.map((item) => {
            const Icon = item.icon
            const active = activeTab === item.id
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setActiveTab(item.id)}
                title={item.label}
                aria-label={item.label}
                className={cn(
                  'flex w-full flex-col items-center justify-center gap-0.5 rounded-xl py-1.5 transition-all',
                  active
                    ? 'bg-white dark:bg-indigo-500/20 text-indigo-600 dark:text-indigo-300 shadow-sm ring-1 ring-zinc-200/80 dark:ring-indigo-400/30'
                    : 'text-zinc-500 hover:text-zinc-900 hover:bg-zinc-200/70 dark:text-zinc-400 dark:hover:text-zinc-100 dark:hover:bg-white/[0.06]'
                )}
              >
                <Icon className="h-[17px] w-[17px]" />
                <span className="text-[10px] font-medium leading-none">{item.shortLabel}</span>
              </button>
            )
          })}
        </div>

        <div className="flex flex-col items-center gap-2 w-full px-2">
          <button
            type="button"
            onClick={cycleTheme}
            title={themeLabel}
            aria-label={themeLabel}
            className="flex h-9 w-9 items-center justify-center rounded-xl text-zinc-500 hover:text-zinc-900 hover:bg-zinc-200/70 dark:text-zinc-400 dark:hover:text-zinc-100 dark:hover:bg-white/[0.06] transition-colors"
          >
            <ThemeIcon className="h-[18px] w-[18px]" />
          </button>

          <button
            type="button"
            onClick={toggleSidebar}
            title={sidebarCollapsed ? '展开对话列表' : '收起对话列表'}
            aria-label={sidebarCollapsed ? '展开对话列表' : '收起对话列表'}
            className="flex h-9 w-9 items-center justify-center rounded-xl text-zinc-500 hover:text-zinc-900 hover:bg-zinc-200/70 dark:text-zinc-400 dark:hover:text-zinc-100 dark:hover:bg-white/[0.06] transition-colors"
          >
            {sidebarCollapsed ? (
              <PanelLeftOpen className="h-[18px] w-[18px]" />
            ) : (
              <PanelLeftClose className="h-[18px] w-[18px]" />
            )}
          </button>
        </div>
      </nav>

      {/* Collapsible Conversation Sidebar */}
      {!sidebarCollapsed && (
        <div className="flex w-64 flex-col border-r border-zinc-200 dark:border-white/[0.08] bg-zinc-50/80 dark:bg-[#13161f]">
          {/* Top Action Bar */}
          <div className="p-3 space-y-2.5 border-b border-zinc-200/70 dark:border-white/[0.06]">
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => void createConversation()}
                className="flex-1 flex items-center justify-center gap-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 active:bg-indigo-800 text-white px-3 py-2 text-xs font-medium shadow-xs transition-colors"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>新建对话</span>
              </button>

              <div className="relative" ref={presetMenuRef}>
                <button
                  type="button"
                  onClick={() => setPresetMenuOpen((v) => !v)}
                  title="从预设新建对话"
                  className="flex items-center gap-1 rounded-lg border border-zinc-200 dark:border-white/10 bg-white dark:bg-zinc-900/70 hover:bg-zinc-100 dark:hover:bg-zinc-800 px-2.5 py-2 text-xs text-zinc-700 dark:text-zinc-200 transition-colors"
                >
                  <Sparkles className="w-3.5 h-3.5 text-indigo-500" />
                  <ChevronDown className="w-3 h-3 opacity-70" />
                </button>

                {presetMenuOpen && (
                  <div className="absolute right-0 top-10 z-50 w-64 max-h-80 overflow-y-auto rounded-xl border border-zinc-200 dark:border-zinc-700/80 bg-white dark:bg-zinc-900 shadow-xl p-1.5">
                    <div className="flex items-center justify-between px-2.5 py-1.5 text-[11px] font-medium text-zinc-400 dark:text-zinc-500">
                      <span>从助手预设新建</span>
                      <button
                        type="button"
                        onClick={() => {
                          setPresetMenuOpen(false)
                          setActiveTab('presets')
                        }}
                        className="text-indigo-500 hover:underline"
                      >
                        管理/导入 →
                      </button>
                    </div>
                    {[...presets]
                      .sort((a, b) => Number(Boolean(b.pinned)) - Number(Boolean(a.pinned)))
                      .map((preset) => (
                      <button
                        key={preset.id}
                        type="button"
                        onClick={() => void handleCreateFromPreset(preset)}
                        className="w-full flex items-start gap-2 rounded-lg px-2.5 py-2 text-left hover:bg-zinc-100 dark:hover:bg-zinc-800 transition-colors"
                      >
                        <span className="text-base leading-none mt-0.5">{preset.icon}</span>
                        <div className="min-w-0 flex-1">
                          <div className="text-xs font-medium text-zinc-800 dark:text-zinc-100 truncate">
                            {preset.name}
                          </div>
                          <div className="text-[11px] text-zinc-500 dark:text-zinc-400 line-clamp-1">
                            {preset.description}
                          </div>
                        </div>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            </div>

            {/* Search Filter */}
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-zinc-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="搜索历史对话..."
                className="w-full rounded-lg border border-zinc-200/90 dark:border-white/10 bg-white dark:bg-zinc-900/60 pl-8 pr-7 py-1.5 text-xs text-zinc-800 dark:text-zinc-100 placeholder:text-zinc-400 focus:border-indigo-400 focus:outline-none"
              />
              {searchQuery && (
                <button
                  type="button"
                  onClick={() => setSearchQuery('')}
                  className="absolute right-2 top-1/2 -translate-y-1/2 text-zinc-400 hover:text-zinc-600 dark:hover:text-zinc-200"
                >
                  <X className="w-3 h-3" />
                </button>
              )}
            </div>
          </div>

          {/* Conversation List */}
          <div className="flex-1 overflow-y-auto px-2 py-2 space-y-4">
            {pinnedList.length > 0 && (
              <div className="space-y-0.5">
                <div className="px-2.5 py-1 text-[11px] font-medium uppercase tracking-wider text-zinc-400 dark:text-zinc-500">
                  置顶对话
                </div>
                {pinnedList.map(renderConversationRow)}
              </div>
            )}

            {groupedList.map((group) => (
              <div key={group.label} className="space-y-0.5">
                <div className="px-2.5 py-1 text-[11px] font-medium text-zinc-400 dark:text-zinc-500">
                  {group.label}
                </div>
                {group.items.map(renderConversationRow)}
              </div>
            ))}

            {filteredConversations.length === 0 && (
              <div className="px-3 py-10 text-center text-xs text-zinc-400 dark:text-zinc-500">
                {searchQuery ? '没有匹配的对话记录' : '暂无对话，点击上方新建'}
              </div>
            )}
          </div>

          {exportNotice && (
            <div className="mx-3 mb-2 rounded-lg bg-zinc-900 dark:bg-zinc-800 text-white px-3 py-1.5 text-xs text-center shadow">
              {exportNotice}
            </div>
          )}
        </div>
      )}
    </aside>
  )
}
