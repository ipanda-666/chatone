import { useEffect, useMemo, useRef, useState } from 'react'
import {
  BookMarked,
  Columns3,
  CornerDownLeft,
  Database,
  MessageSquare,
  Search,
  Settings,
  Sparkles,
  Wrench
} from 'lucide-react'
import { useAppStore, type NavTab } from '@/store/useAppStore'
import { cn, formatTime } from '@/lib/utils'

interface PaletteItem {
  id: string
  group: '页面导航' | '最近对话' | '助手预设'
  title: string
  subtitle?: string
  icon: React.ReactNode
  onSelect: () => void
}

const TAB_ITEMS: Array<{ tab: NavTab; label: string; subtitle: string; icon: React.ReactNode }> = [
  {
    tab: 'chat',
    label: '对话工作台',
    subtitle: '返回 AI 对话与 Agent 工作区',
    icon: <MessageSquare className="h-4 w-4 text-teal-600 dark:text-teal-400" />
  },
  {
    tab: 'compare',
    label: '多模型 Arena 对比',
    subtitle: '同时对比 2~4 个模型的输出',
    icon: <Columns3 className="h-4 w-4 text-sky-500" />
  },
  {
    tab: 'presets',
    label: '提示词与助手预设',
    subtitle: '全局 System Prompt、助手预设与斜杠指令',
    icon: <BookMarked className="h-4 w-4 text-amber-500" />
  },
  {
    tab: 'knowledge',
    label: '本地知识库 (RAG)',
    subtitle: '管理文档索引与召回测试',
    icon: <Database className="h-4 w-4 text-emerald-500" />
  },
  {
    tab: 'mcp',
    label: 'MCP 工具服务器',
    subtitle: '连接与调试外部 MCP 工具',
    icon: <Wrench className="h-4 w-4 text-violet-500" />
  },
  {
    tab: 'settings',
    label: '应用设置',
    subtitle: '服务商、联网搜索、外观与备份同步',
    icon: <Settings className="h-4 w-4 text-zinc-500" />
  }
]

export function QuickSwitcher() {
  const open = useAppStore((s) => s.quickSwitcherOpen)
  const setOpen = useAppStore((s) => s.setQuickSwitcherOpen)
  const conversations = useAppStore((s) => s.conversations)
  const presets = useAppStore((s) => s.presets)
  const setActiveTab = useAppStore((s) => s.setActiveTab)
  const selectConversation = useAppStore((s) => s.selectConversation)
  const createConversation = useAppStore((s) => s.createConversation)

  const [query, setQuery] = useState('')
  const [activeIndex, setActiveIndex] = useState(0)
  const inputRef = useRef<HTMLInputElement | null>(null)
  const activeItemRef = useRef<HTMLButtonElement | null>(null)

  useEffect(() => {
    if (open) {
      setQuery('')
      setActiveIndex(0)
      requestAnimationFrame(() => inputRef.current?.focus())
    }
  }, [open])

  const items = useMemo<PaletteItem[]>(() => {
    const q = query.trim().toLowerCase()
    const result: PaletteItem[] = []

    for (const t of TAB_ITEMS) {
      if (
        !q ||
        t.label.toLowerCase().includes(q) ||
        t.subtitle.toLowerCase().includes(q) ||
        t.tab.toLowerCase().includes(q)
      ) {
        result.push({
          id: `tab-${t.tab}`,
          group: '页面导航',
          title: t.label,
          subtitle: t.subtitle,
          icon: t.icon,
          onSelect: () => {
            setActiveTab(t.tab)
            setOpen(false)
          }
        })
      }
    }

    const matchingConvs = [...conversations]
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .filter((c) => {
        if (!q) return true
        if (c.title.toLowerCase().includes(q)) return true
        return c.messages.some((m) => m.content.toLowerCase().includes(q))
      })
      .slice(0, 8)

    for (const c of matchingConvs) {
      result.push({
        id: `conv-${c.id}`,
        group: '最近对话',
        title: c.title || '未命名对话',
        subtitle: `${c.messages.length} 条消息 · ${formatTime(c.updatedAt)}`,
        icon: <MessageSquare className="h-4 w-4 text-zinc-400" />,
        onSelect: () => {
          selectConversation(c.id)
          setOpen(false)
        }
      })
    }

    const matchingPresets = [...presets]
      .sort((a, b) => Number(Boolean(b.pinned)) - Number(Boolean(a.pinned)))
      .filter((p) => {
        if (!q) return true
        return (
          p.name.toLowerCase().includes(q) ||
          p.category.toLowerCase().includes(q) ||
          p.description.toLowerCase().includes(q)
        )
      })
      .slice(0, 8)

    for (const p of matchingPresets) {
      result.push({
        id: `preset-${p.id}`,
        group: '助手预设',
        title: `${p.icon} ${p.name}`,
        subtitle: p.description || p.category,
        icon: <Sparkles className="h-4 w-4 text-amber-500" />,
        onSelect: () => {
          void createConversation({ preset: p })
          setOpen(false)
        }
      })
    }

    return result
  }, [query, conversations, presets, setActiveTab, setOpen, selectConversation, createConversation])

  useEffect(() => {
    setActiveIndex(0)
  }, [query])

  useEffect(() => {
    activeItemRef.current?.scrollIntoView({ block: 'nearest' })
  }, [activeIndex])

  if (!open) return null

  const clampedIndex = Math.min(activeIndex, Math.max(0, items.length - 1))

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.nativeEvent.isComposing) return
    if (e.key === 'Escape') {
      e.preventDefault()
      setOpen(false)
    } else if (e.key === 'ArrowDown') {
      e.preventDefault()
      setActiveIndex((prev) => (items.length ? (prev + 1) % items.length : 0))
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      setActiveIndex((prev) => (items.length ? (prev - 1 + items.length) % items.length : 0))
    } else if (e.key === 'Enter') {
      e.preventDefault()
      const target = items[clampedIndex]
      if (target) target.onSelect()
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center bg-black/50 px-4 pt-[min(14vh,5rem)] pb-4 backdrop-blur-xs"
      onClick={() => setOpen(false)}
    >
      <div
        className="flex max-h-full w-full max-w-xl flex-col overflow-hidden rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] shadow-2xl"
        onClick={(e) => e.stopPropagation()}
        onKeyDown={handleKeyDown}
      >
        <div className="flex shrink-0 items-center gap-2.5 border-b border-[var(--border-subtle)] px-4 py-3">
          <Search className="h-4 w-4 shrink-0 text-zinc-400" />
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="搜索对话、切换助手预设或跳转页面..."
            className="min-w-0 flex-1 bg-transparent text-sm text-[var(--text-primary)] outline-none placeholder:text-zinc-400"
          />
          <kbd className="shrink-0 rounded border border-[var(--border-subtle)] bg-[var(--bg-muted)] px-1.5 py-0.5 font-mono text-[10px] text-zinc-500">
            ESC
          </kbd>
        </div>

        <div className="min-h-0 flex-1 max-h-[55vh] overflow-y-auto p-2">
          {items.length === 0 ? (
            <div className="py-10 text-center text-xs text-zinc-400">没有匹配的结果</div>
          ) : (
            items.map((item, idx) => {
              const showGroupHeader = idx === 0 || items[idx - 1].group !== item.group
              const selected = idx === clampedIndex
              return (
                <div key={item.id}>
                  {showGroupHeader && (
                    <div className="px-2.5 pt-2 pb-1 text-[11px] font-semibold text-zinc-400">
                      {item.group}
                    </div>
                  )}
                  <button
                    ref={selected ? activeItemRef : undefined}
                    type="button"
                    onMouseEnter={() => setActiveIndex(idx)}
                    onClick={item.onSelect}
                    className={cn(
                      'flex w-full items-center justify-between gap-3 rounded-xl px-3 py-2 text-left transition',
                      selected
                        ? 'bg-teal-600/10 text-teal-900 dark:bg-teal-400/15 dark:text-teal-100'
                        : 'text-[var(--text-primary)] hover:bg-[var(--bg-muted)]'
                    )}
                  >
                    <div className="flex min-w-0 items-center gap-2.5">
                      <span className="shrink-0">{item.icon}</span>
                      <div className="min-w-0">
                        <div className="truncate text-xs font-medium">{item.title}</div>
                        {item.subtitle && (
                          <div className="truncate text-[11px] text-zinc-400">{item.subtitle}</div>
                        )}
                      </div>
                    </div>
                    {selected && <CornerDownLeft className="h-3.5 w-3.5 shrink-0 text-teal-600 dark:text-teal-400" />}
                  </button>
                </div>
              )
            })
          )}
        </div>
      </div>
    </div>
  )
}
