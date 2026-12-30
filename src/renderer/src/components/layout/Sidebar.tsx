import React, { useEffect, useMemo, useRef, useState } from 'react'
import {
  BookOpen,
  Check,
  ChevronDown,
  Download,
  GitBranch,
  MessageSquare,
  Monitor,
  Moon,
  MoreHorizontal,
  Palette,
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
import type { AssistantPreset, ConversationKind } from '@shared/types'
import { useAppStore, type NavTab } from '@/store/useAppStore'
import { getBridge } from '@/lib/bridge'
import { cn, formatDateGroup } from '@/lib/utils'

const NAV_ITEMS: Array<{
  id: NavTab
  label: string
  shortLabel: string
  icon: React.ComponentType<{ className?: string }>
}> = [
  { id: 'chat', label: '对话工作台', shortLabel: '对话', icon: MessageSquare },
  { id: 'presets', label: '提示词与助手预设中心', shortLabel: '预设', icon: Sparkles },
  { id: 'knowledge', label: '本地知识库', shortLabel: '知识库', icon: BookOpen },
  { id: 'mcp', label: 'MCP 工具', shortLabel: 'MCP', icon: Plug },
  { id: 'settings', label: '应用设置', shortLabel: '设置', icon: Settings }
]

const DATE_GROUP_ORDER = ['今天', '昨天', '最近 7 天', '更早'] as const
type DateBucket = (typeof DATE_GROUP_ORDER)[number]

interface SidebarConvMeta {
  id: string
  title: string
  pinned: boolean
  kind?: ConversationKind
  parentConversationId?: string
  dateBucket: DateBucket
}

function normalizeDateBucket(ts: number): DateBucket {
  const g = formatDateGroup(ts)
  if (g === '今天' || g === '昨天' || g === '最近 7 天') return g
  return '更早'
}

export const Sidebar: React.FC = () => {
  const activeTab = useAppStore((s) => s.activeTab)
  const settingsTab = useAppStore((s) => s.settingsTab)
  const setActiveTab = useAppStore((s) => s.setActiveTab)
  const setSettingsTab = useAppStore((s) => s.setSettingsTab)
  const sidebarCollapsed = useAppStore((s) => s.sidebarCollapsed)
  const toggleSidebar = useAppStore((s) => s.toggleSidebar)
  const theme = useAppStore((s) => s.settings.theme)
  const updateSettings = useAppStore((s) => s.updateSettings)
  const activeConversationId = useAppStore((s) => s.activeConversationId)
  const presets = useAppStore((s) => s.presets)
  const appUpdateStage = useAppStore((s) => s.appUpdate.stage)
  const appUpdateVersion = useAppStore((s) => s.appUpdate.latestVersion)
  const createConversation = useAppStore((s) => s.createConversation)
  const selectConversation = useAppStore((s) => s.selectConversation)
  const renameConversation = useAppStore((s) => s.renameConversation)
  const togglePinConversation = useAppStore((s) => s.togglePinConversation)
  const deleteConversation = useAppStore((s) => s.deleteConversation)

  // Subscribe only to sorted metadata signature so streaming chunks do not re-render the sidebar
  const convListKey = useAppStore((s) => {
    const sorted = [...s.conversations].sort((a, b) => b.updatedAt - a.updatedAt)
    return sorted
      .map(
        (c) =>
          `${c.id}\x00${c.title}\x00${c.pinned ? 1 : 0}\x00${c.kind ?? ''}\x00${c.parentConversationId ?? ''}\x00${normalizeDateBucket(c.updatedAt)}`
      )
      .join('\x01')
  })
  const streamingIdsKey = useAppStore((s) => Object.keys(s.streamingByConv).sort().join('\x00'))

  const convMetas = useMemo<SidebarConvMeta[]>(() => {
    if (!convListKey) return []
    return convListKey.split('\x01').map((row) => {
      const [id, title, pinnedStr, kindStr, parentId, bucket] = row.split('\x00')
      return {
        id,
        title,
        pinned: pinnedStr === '1',
        kind: (kindStr || undefined) as ConversationKind | undefined,
        parentConversationId: parentId || undefined,
        dateBucket: (bucket as DateBucket) || '更早'
      }
    })
  }, [convListKey])

  const streamingIdSet = useMemo(
    () => new Set(streamingIdsKey ? streamingIdsKey.split('\x00') : []),
    [streamingIdsKey]
  )

  const [searchQuery, setSearchQuery] = useState('')
  const [presetMenuOpen, setPresetMenuOpen] = useState(false)
  const [editingId, setEditingId] = useState<string | null>(null)
  const [editingTitle, setEditingTitle] = useState('')
  const [exportMenuId, setExportMenuId] = useState<string | null>(null)
  const [mobileMenuId, setMobileMenuId] = useState<string | null>(null)
  const [exportNotice, setExportNotice] = useState<string | null>(null)

  const presetMenuRef = useRef<HTMLDivElement>(null)
  const exportMenuRef = useRef<HTMLDivElement>(null)
  const mobileMenuRef = useRef<HTMLDivElement>(null)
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
      if (mobileMenuRef.current && !mobileMenuRef.current.contains(e.target as Node)) {
        setMobileMenuId(null)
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
    const idx = order.indexOf(theme)
    const nextTheme = order[(idx + 1) % order.length]
    void updateSettings({ theme: nextTheme })
  }

  const ThemeIcon = theme === 'light' ? Sun : theme === 'dark' ? Moon : Monitor
  const themeLabel =
    theme === 'light'
      ? '主题：浅色（点击切换）'
      : theme === 'dark'
        ? '主题：深色（点击切换）'
        : '主题：跟随系统（点击切换）'

  const convIdSet = useMemo(() => new Set(convMetas.map((c) => c.id)), [convMetas])

  const childrenByParent = useMemo(() => {
    const map = new Map<string, SidebarConvMeta[]>()
    for (const c of convMetas) {
      if (c.parentConversationId && convIdSet.has(c.parentConversationId)) {
        const arr = map.get(c.parentConversationId) ?? []
        arr.push(c)
        map.set(c.parentConversationId, arr)
      }
    }
    return map
  }, [convMetas, convIdSet])

  const filteredConversations = useMemo(() => {
    const q = searchQuery.trim().toLowerCase()
    if (!q) {
      // When not searching, top-level groups exclude child subagents (which render nested under parents)
      return convMetas.filter((c) => !c.parentConversationId || !convIdSet.has(c.parentConversationId))
    }
    const allConvs = useAppStore.getState().conversations
    const contentHitIds = new Set<string>()
    for (const c of allConvs) {
      if (
        c.title.toLowerCase().includes(q) ||
        c.messages.some((m) => m.content.toLowerCase().includes(q))
      ) {
        contentHitIds.add(c.id)
      }
    }
    return convMetas.filter((c) => contentHitIds.has(c.id))
  }, [convMetas, searchQuery, convIdSet])

  const pinnedList = useMemo(
    () => filteredConversations.filter((c) => c.pinned),
    [filteredConversations]
  )

  const groupedList = useMemo(() => {
    const unpinned = filteredConversations.filter((c) => !c.pinned)
    const buckets: Record<DateBucket, SidebarConvMeta[]> = {
      今天: [],
      昨天: [],
      '最近 7 天': [],
      更早: []
    }
    for (const c of unpinned) {
      buckets[c.dateBucket].push(c)
    }
    return DATE_GROUP_ORDER.map((label) => ({ label, items: buckets[label] })).filter(
      (g) => g.items.length > 0
    )
  }, [filteredConversations])

  const handleCreateFromPreset = async (preset: AssistantPreset) => {
    setPresetMenuOpen(false)
    await createConversation({ preset })
  }

  const startRename = (conv: SidebarConvMeta, e?: React.MouseEvent) => {
    e?.stopPropagation()
    renameCancelledRef.current = false
    setExportMenuId(null)
    setMobileMenuId(null)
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
    convId: string,
    format: 'markdown' | 'html' | 'json' | 'doc'
  ) => {
    setExportMenuId(null)
    setMobileMenuId(null)
    const conv = useAppStore.getState().conversations.find((c) => c.id === convId)
    if (!conv) return
    try {
      const res = await getBridge().exportConversation(conv, format)
      if (res.saved) {
        showNotice(`已导出 ${conv.title}`)
      }
    } catch {
      showNotice('导出失败')
    }
  }

  const handleDeleteConversation = (conv: SidebarConvMeta, e?: React.MouseEvent) => {
    e?.stopPropagation()
    setMobileMenuId(null)
    setExportMenuId(null)
    const hasLocalMem = useAppStore
      .getState()
      .memories.some((m) => m.scope === 'conversation' && m.conversationId === conv.id)
    const tip = hasLocalMem
      ? `确定删除对话「${conv.title || '新对话'}」吗？该对话的专属记忆也会被一并删除且无法恢复。`
      : `确定删除对话「${conv.title || '新对话'}」吗？该操作会一并清除其专属记忆且无法恢复。`
    if (!window.confirm(tip)) return
    void deleteConversation(conv.id).catch(() => {
      showNotice('删除对话失败')
    })
  }

  const renderConversationRow = (conv: SidebarConvMeta, isNestedChild = false) => {
    const isActive = conv.id === activeConversationId && activeTab === 'chat'
    const isStreaming = streamingIdSet.has(conv.id)
    const isEditing = editingId === conv.id
    const showExportMenu = exportMenuId === conv.id
    const showMobileMenu = mobileMenuId === conv.id
    const isSubagent = conv.kind === 'subagent' || Boolean(conv.parentConversationId)
    const nestedChildren =
      !isNestedChild && !searchQuery.trim() ? childrenByParent.get(conv.id) ?? [] : []

    return (
      <div key={conv.id} className="space-y-0.5">
        <div
          onClick={() => {
            if (!isEditing) {
              selectConversation(conv.id)
              if (typeof window !== 'undefined' && window.innerWidth < 768) {
                toggleSidebar()
              }
            }
          }}
          className={cn(
            'group relative flex items-center gap-2 rounded-xl px-2.5 py-2 text-sm transition-all cursor-pointer select-none',
            isNestedChild && 'py-1.5',
            isActive
              ? 'chatone-sidebar-active'
              : 'text-[var(--text-secondary)] hover:bg-stone-900/[0.04] hover:text-[var(--text-primary)] dark:hover:bg-white/[0.05]'
          )}
        >
          <div className="relative flex-shrink-0">
            {isStreaming ? (
              <span className="flex h-2 w-2">
                <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-teal-400 opacity-75" />
                <span className="relative inline-flex rounded-full h-2 w-2 bg-teal-600 dark:bg-teal-400" />
              </span>
            ) : isSubagent ? (
              <GitBranch className="w-3.5 h-3.5 text-teal-600 dark:text-teal-400" />
            ) : conv.pinned ? (
              <Pin className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400" />
            ) : (
              <MessageSquare className="w-3.5 h-3.5 text-stone-400 dark:text-zinc-500" />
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
                  if (e.key === 'Enter' && !e.nativeEvent.isComposing && e.keyCode !== 229) {
                    e.preventDefault()
                    void commitRename(conv.id)
                  } else if (e.key === 'Escape') {
                    e.preventDefault()
                    renameCancelledRef.current = true
                    setEditingId(null)
                  }
                }}
                onBlur={() => void commitRename(conv.id)}
                className="w-full rounded bg-white dark:bg-zinc-900 border border-teal-500 px-1.5 py-0.5 text-xs text-stone-900 dark:text-zinc-100 outline-none"
              />
              <button
                type="button"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => void commitRename(conv.id)}
                className="inline-flex min-w-7 min-h-7 items-center justify-center rounded text-emerald-600 hover:text-emerald-500"
                title="保存"
              >
                <Check className="w-3.5 h-3.5" />
              </button>
            </div>
          ) : (
            <div className="flex flex-1 items-center gap-1.5 min-w-0">
              <span className={cn('truncate leading-snug', isNestedChild ? 'text-xs' : 'text-[13px]')}>
                {conv.title || '新对话'}
              </span>
              {isSubagent && (
                <span className="shrink-0 rounded bg-teal-600/10 px-1 py-0.5 text-[9px] font-medium text-teal-700 dark:bg-teal-400/15 dark:text-teal-300">
                  支线
                </span>
              )}
            </div>
          )}

          {/* Desktop Hover Actions */}
          {!isEditing && (
            <div
              className={cn(
                'chatone-conv-actions hidden md:items-center gap-0.5 shrink-0',
                showExportMenu ? 'md:flex' : 'md:group-hover:flex md:group-focus-within:flex'
              )}
              onClick={(e) => e.stopPropagation()}
            >
              {!isSubagent && (
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation()
                    void togglePinConversation(conv.id)
                  }}
                  className="inline-flex min-w-6 min-h-6 items-center justify-center p-1 rounded hover:bg-zinc-200/80 dark:hover:bg-white/10 text-zinc-500 hover:text-zinc-800 dark:text-zinc-400 dark:hover:text-zinc-100"
                  title={conv.pinned ? '取消置顶' : '置顶对话'}
                >
                  {conv.pinned ? <PinOff className="w-3 h-3" /> : <Pin className="w-3 h-3" />}
                </button>
              )}
              <button
                type="button"
                onClick={(e) => startRename(conv, e)}
                className="inline-flex min-w-6 min-h-6 items-center justify-center p-1 rounded hover:bg-zinc-200/80 dark:hover:bg-white/10 text-zinc-500 hover:text-zinc-800 dark:text-zinc-400 dark:hover:text-zinc-100"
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
                  className="inline-flex min-w-6 min-h-6 items-center justify-center p-1 rounded hover:bg-zinc-200/80 dark:hover:bg-white/10 text-zinc-500 hover:text-zinc-800 dark:text-zinc-400 dark:hover:text-zinc-100"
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
                        onClick={() => void handleExport(conv.id, fmt)}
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
                onClick={(e) => handleDeleteConversation(conv, e)}
                className="inline-flex min-w-6 min-h-6 items-center justify-center p-1 rounded hover:bg-red-100 dark:hover:bg-red-500/20 text-zinc-500 hover:text-red-600 dark:text-zinc-400 dark:hover:text-red-400"
                title="删除对话"
              >
                <Trash2 className="w-3 h-3" />
              </button>
            </div>
          )}

          {/* Mobile / Touch Always-Accessible Overflow Button (works for non-active conversations too) */}
          {!isEditing && (
            <div
              className="relative md:hidden shrink-0"
              ref={showMobileMenu ? mobileMenuRef : undefined}
              onClick={(e) => e.stopPropagation()}
            >
              <button
                type="button"
                onClick={() => setMobileMenuId(showMobileMenu ? null : conv.id)}
                className="inline-flex min-w-8 min-h-8 items-center justify-center rounded-lg text-[var(--text-muted)] hover:bg-[var(--bg-muted)] hover:text-[var(--text-primary)]"
                title="管理对话"
                aria-label="管理对话"
              >
                <MoreHorizontal className="h-4 w-4" />
              </button>

              {showMobileMenu && (
                <div className="absolute right-0 top-9 z-50 w-40 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] py-1 shadow-xl text-xs">
                  {!isSubagent && (
                    <button
                      type="button"
                      onClick={() => {
                        setMobileMenuId(null)
                        void togglePinConversation(conv.id)
                      }}
                      className="flex w-full items-center gap-2 px-3 py-2 text-left text-[var(--text-primary)] hover:bg-[var(--bg-muted)]"
                    >
                      {conv.pinned ? <PinOff className="h-3.5 w-3.5" /> : <Pin className="h-3.5 w-3.5" />}
                      <span>{conv.pinned ? '取消置顶' : '置顶对话'}</span>
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => startRename(conv)}
                    className="flex w-full items-center gap-2 px-3 py-2 text-left text-[var(--text-primary)] hover:bg-[var(--bg-muted)]"
                  >
                    <Pencil className="h-3.5 w-3.5" />
                    <span>重命名</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleExport(conv.id, 'markdown')}
                    className="flex w-full items-center gap-2 px-3 py-2 text-left text-[var(--text-primary)] hover:bg-[var(--bg-muted)]"
                  >
                    <Download className="h-3.5 w-3.5" />
                    <span>导出 Markdown</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => handleDeleteConversation(conv)}
                    className="flex w-full items-center gap-2 px-3 py-2 text-left text-rose-600 hover:bg-rose-500/10 dark:text-rose-400"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                    <span>删除对话</span>
                  </button>
                </div>
              )}
            </div>
          )}
        </div>

        {nestedChildren.length > 0 && (
          <div className="ml-3.5 space-y-0.5 border-l border-teal-600/25 pl-2 dark:border-teal-400/25">
            {nestedChildren.map((child) => renderConversationRow(child, true))}
          </div>
        )}
      </div>
    )
  }

  return (
    <aside className="relative flex h-full flex-shrink-0 select-none">
      {/* Left Icon Rail (desktop/tablet >=768px; mobile uses bottom nav bar) */}
      <nav className="chatone-rail max-md:hidden flex w-[64px] shrink-0 flex-col items-center justify-between overflow-y-auto border-r border-[var(--border-subtle)] bg-[var(--bg-rail)] py-3.5">
        <div className="flex flex-col items-center gap-1.5 w-full px-1.5">
          <div
            className="chatone-brand-badge relative mb-2 flex h-10 w-10 items-center justify-center rounded-2xl font-bold text-sm"
            title="ChatOne Studio"
          >
            C1
            <span className="absolute -right-0.5 -top-0.5 h-2.5 w-2.5 rounded-full bg-amber-400 ring-2 ring-[var(--bg-rail)]" />
          </div>

          {NAV_ITEMS.map((item) => {
            const Icon = item.icon
            const active = activeTab === item.id
            const hasUpdateBadge =
              item.id === 'settings' &&
              (appUpdateStage === 'available' || appUpdateStage === 'downloaded')
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setActiveTab(item.id)}
                title={
                  hasUpdateBadge
                    ? `${item.label}（发现新版本 v${appUpdateVersion}）`
                    : item.label
                }
                aria-label={item.label}
                className={cn(
                  'relative flex w-full flex-col items-center justify-center gap-1 rounded-xl py-1.5 transition-all',
                  active
                    ? 'chatone-nav-active'
                    : 'text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-stone-900/[0.05] dark:hover:bg-white/[0.06]'
                )}
              >
                <span className="relative">
                  <Icon className="h-[17px] w-[17px]" />
                  {hasUpdateBadge && (
                    <span className="absolute -right-1 -top-0.5 h-2 w-2 rounded-full bg-amber-500 ring-2 ring-[var(--bg-rail)]" />
                  )}
                </span>
                <span className="text-[10px] font-medium leading-none tracking-tight">
                  {item.shortLabel}
                </span>
              </button>
            )
          })}
        </div>

        <div className="flex flex-col items-center gap-1.5 w-full px-1.5">
          <button
            type="button"
            onClick={() => {
              setSettingsTab('beautify')
              setActiveTab('settings')
            }}
            title="皮肤、壁纸与 AI 美化工坊"
            aria-label="皮肤、壁纸与 AI 美化工坊"
            className={cn(
              'flex h-9 w-full items-center justify-center rounded-xl transition-colors',
              activeTab === 'settings' && settingsTab === 'beautify'
                ? 'chatone-nav-active'
                : 'text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-stone-900/[0.05] dark:hover:bg-white/[0.06]'
            )}
          >
            <Palette className="h-[17px] w-[17px]" />
          </button>

          <button
            type="button"
            onClick={cycleTheme}
            title={themeLabel}
            aria-label={themeLabel}
            className="flex h-9 w-full items-center justify-center rounded-xl text-stone-500 hover:text-stone-900 hover:bg-stone-900/[0.05] dark:text-zinc-400 dark:hover:text-zinc-100 dark:hover:bg-white/[0.06] transition-colors"
          >
            <ThemeIcon className="h-[17px] w-[17px]" />
          </button>

          <button
            type="button"
            onClick={toggleSidebar}
            title={sidebarCollapsed ? '展开对话列表' : '收起对话列表'}
            aria-label={sidebarCollapsed ? '展开对话列表' : '收起对话列表'}
            className="flex h-9 w-full items-center justify-center rounded-xl text-stone-500 hover:text-stone-900 hover:bg-stone-900/[0.05] dark:text-zinc-400 dark:hover:text-zinc-100 dark:hover:bg-white/[0.06] transition-colors"
          >
            {sidebarCollapsed ? (
              <PanelLeftOpen className="h-[17px] w-[17px]" />
            ) : (
              <PanelLeftClose className="h-[17px] w-[17px]" />
            )}
          </button>
        </div>
      </nav>

      {/* Mobile Backdrop for Conversation Drawer */}
      {!sidebarCollapsed && (
        <div
          onClick={toggleSidebar}
          className="md:hidden fixed inset-0 z-[44] bg-black/35 backdrop-blur-[1px]"
        />
      )}

      {/* Collapsible Conversation Sidebar */}
      {!sidebarCollapsed && (
        <div className="chatone-sidebar max-lg:absolute max-lg:left-[64px] max-md:left-0 max-md:w-[min(18rem,84vw)] max-lg:top-0 max-lg:bottom-0 max-lg:z-[45] max-lg:shadow-2xl flex h-full w-60 xl:w-64 shrink-0 flex-col border-r border-[var(--border-subtle)] bg-[var(--bg-sidebar)]">
          {/* Top Action Bar */}
          <div className="p-3 space-y-2.5 border-b border-[var(--border-subtle)]">
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => void createConversation()}
                className="chatone-btn-primary flex-1 flex items-center justify-center gap-1.5 rounded-xl px-3 py-2 text-xs font-medium whitespace-nowrap"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>新建对话</span>
              </button>

              <div className="relative" ref={presetMenuRef}>
                <button
                  type="button"
                  onClick={() => setPresetMenuOpen((v) => !v)}
                  title="从预设新建对话"
                  className="flex items-center gap-1 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:border-teal-500/40 px-2.5 py-2 text-xs text-stone-700 dark:text-zinc-200 transition-colors shadow-2xs"
                >
                  <Sparkles className="w-3.5 h-3.5 text-teal-600 dark:text-teal-400" />
                  <ChevronDown className="w-3 h-3 opacity-70" />
                </button>

                {presetMenuOpen && (
                  <div className="absolute right-0 top-10 z-50 w-64 max-h-80 overflow-y-auto rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] shadow-xl p-1.5">
                    <div className="flex items-center justify-between px-2.5 py-1.5 text-[11px] font-medium text-stone-400 dark:text-zinc-500">
                      <span>从助手预设新建</span>
                      <button
                        type="button"
                        onClick={() => {
                          setPresetMenuOpen(false)
                          setActiveTab('presets')
                        }}
                        className="text-teal-700 dark:text-teal-400 hover:underline"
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
              <Search className="w-3.5 h-3.5 text-stone-400 dark:text-zinc-500 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="搜索历史对话..."
                className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] pl-8 pr-7 py-1.5 text-xs text-[var(--text-primary)] placeholder:text-stone-400 dark:placeholder:text-zinc-500 focus:border-teal-600/60 dark:focus:border-teal-400/50 focus:outline-none"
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
          <div className="flex-1 overflow-y-auto px-2 py-2.5 space-y-4">
            {pinnedList.length > 0 && (
              <div className="space-y-0.5">
                <div className="px-2.5 py-1 text-[10px] font-semibold uppercase tracking-wider text-stone-400 dark:text-zinc-500">
                  置顶对话
                </div>
                {pinnedList.map((c) => renderConversationRow(c))}
              </div>
            )}

            {groupedList.map((group) => (
              <div key={group.label} className="space-y-0.5">
                <div className="px-2.5 py-1 text-[10px] font-semibold uppercase tracking-wider text-stone-400 dark:text-zinc-500">
                  {group.label}
                </div>
                {group.items.map((c) => renderConversationRow(c))}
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
