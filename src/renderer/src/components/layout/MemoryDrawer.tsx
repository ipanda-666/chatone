import React, { useEffect, useMemo, useRef, useState } from 'react'
import {
  AlertTriangle,
  BrainCircuit,
  Check,
  Edit3,
  Loader2,
  Pin,
  PinOff,
  Plus,
  Search,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  X
} from 'lucide-react'
import {
  MEMORY_CHAR_BUDGET,
  MEMORY_MAX_COUNT,
  resolveMemoryBudget,
  selectMemoriesAndTablesForInjection
} from '@shared/promptAssembly'
import type { MemoryCategory, MemoryEntry, MemoryScope } from '@shared/types'
import { useAppStore } from '@/store/useAppStore'
import { cn, uid } from '@/lib/utils'
import { MemoryTableTab } from './MemoryTableTab'

const CATEGORY_META: Array<{ id: MemoryCategory; label: string; badgeClass: string }> = [
  {
    id: 'project',
    label: '项目',
    badgeClass: 'bg-teal-600/12 text-teal-800 dark:bg-teal-400/15 dark:text-teal-300'
  },
  {
    id: 'preference',
    label: '偏好',
    badgeClass: 'bg-amber-500/12 text-amber-800 dark:bg-amber-400/15 dark:text-amber-300'
  },
  {
    id: 'fact',
    label: '事实',
    badgeClass: 'bg-sky-500/12 text-sky-800 dark:bg-sky-400/15 dark:text-sky-300'
  },
  {
    id: 'character',
    label: '设定',
    badgeClass: 'bg-purple-500/12 text-purple-800 dark:bg-purple-400/15 dark:text-purple-300'
  },
  {
    id: 'rule',
    label: '规则',
    badgeClass: 'bg-rose-500/12 text-rose-800 dark:bg-rose-400/15 dark:text-rose-300'
  }
]

function getCategoryMeta(cat: MemoryCategory) {
  return CATEGORY_META.find((c) => c.id === cat) ?? CATEGORY_META[2]
}

const MemoryDrawerContent: React.FC = () => {
  const setMemoryDrawerOpen = useAppStore((s) => s.setMemoryDrawerOpen)
  const settings = useAppStore((s) => s.settings)
  const updateSettings = useAppStore((s) => s.updateSettings)
  const memories = useAppStore((s) => s.memories)
  const conversations = useAppStore((s) => s.conversations)
  const activeConversationId = useAppStore((s) => s.activeConversationId)
  const updateConversationSettings = useAppStore((s) => s.updateConversationSettings)
  const upsertMemory = useAppStore((s) => s.upsertMemory)
  const addMemoriesBatch = useAppStore((s) => s.addMemoriesBatch)
  const deleteMemory = useAppStore((s) => s.deleteMemory)
  const toggleMemoryEnabled = useAppStore((s) => s.toggleMemoryEnabled)
  const toggleMemoryPinned = useAppStore((s) => s.toggleMemoryPinned)
  const extractMemoryCandidatesFromConversation = useAppStore(
    (s) => s.extractMemoryCandidatesFromConversation
  )
  const selectConversation = useAppStore((s) => s.selectConversation)

  const activeConv = useMemo(
    () => conversations.find((c) => c.id === activeConversationId) ?? null,
    [conversations, activeConversationId]
  )
  const activeConvId = activeConv?.id ?? null

  const [scopeTab, setScopeTab] = useState<MemoryScope | 'tables'>('global')
  const [budgetPanelOpen, setBudgetPanelOpen] = useState(false)
  const [search, setSearch] = useState('')
  const [filterCat, setFilterCat] = useState<MemoryCategory | 'all'>('all')
  const [extracting, setExtracting] = useState(false)
  const [pendingCandidates, setPendingCandidates] = useState<MemoryEntry[]>([])
  const [selectedCandidateIds, setSelectedCandidateIds] = useState<Record<string, boolean>>({})
  const [notice, setNotice] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  const [editorOpen, setEditorOpen] = useState(false)
  const [editingId, setEditingId] = useState<string | null>(null)
  const [titleDraft, setTitleDraft] = useState('')
  const [categoryDraft, setCategoryDraft] = useState<MemoryCategory>('project')
  const [scopeDraft, setScopeDraft] = useState<MemoryScope>('global')
  const [contentDraft, setContentDraft] = useState('')
  const [pinnedDraft, setPinnedDraft] = useState(false)

  const activeConvIdRef = useRef<string | null>(activeConvId)
  const extractSeqRef = useRef(0)

  const globalMemoryOn = settings.enableGlobalMemory !== false
  const convOptOut = Boolean(activeConv?.settings.disableGlobalMemory)
  const resolvedBudget = useMemo(
    () =>
      resolveMemoryBudget({
        maxCount: settings.memoryMaxCount,
        charBudget: settings.memoryCharBudget
      }),
    [settings.memoryMaxCount, settings.memoryCharBudget]
  )

  const [charBudgetDraft, setCharBudgetDraft] = useState(() => String(resolvedBudget.rawCharBudget))
  const [maxCountDraft, setMaxCountDraft] = useState(() => String(resolvedBudget.rawMaxCount))

  useEffect(() => {
    setCharBudgetDraft(String(resolvedBudget.rawCharBudget))
  }, [resolvedBudget.rawCharBudget])

  useEffect(() => {
    setMaxCountDraft(String(resolvedBudget.rawMaxCount))
  }, [resolvedBudget.rawMaxCount])

  useEffect(() => {
    activeConvIdRef.current = activeConvId
    extractSeqRef.current += 1
    setExtracting(false)
    setPendingCandidates([])
    setSelectedCandidateIds({})
    setEditorOpen(false)
    setEditingId(null)
    setTitleDraft('')
    setContentDraft('')
    setPinnedDraft(false)
    setNotice(null)
    setError(null)
  }, [activeConvId])

  const commitCharBudget = (raw: string) => {
    const trimmed = raw.trim()
    if (!trimmed) {
      setCharBudgetDraft(String(resolvedBudget.rawCharBudget))
      return
    }
    const parsed = Number(trimmed)
    if (!Number.isFinite(parsed) || parsed < 0) {
      setCharBudgetDraft(String(resolvedBudget.rawCharBudget))
      return
    }
    const nextVal = Math.round(parsed)
    setCharBudgetDraft(String(nextVal))
    if (nextVal !== resolvedBudget.rawCharBudget) {
      void updateSettings({ memoryCharBudget: nextVal }).catch((err) => {
        setError(err instanceof Error ? err.message : '保存预算失败')
      })
    }
  }

  const commitMaxCount = (raw: string) => {
    const trimmed = raw.trim()
    if (!trimmed) {
      setMaxCountDraft(String(resolvedBudget.rawMaxCount))
      return
    }
    const parsed = Number(trimmed)
    if (!Number.isFinite(parsed) || parsed < 0) {
      setMaxCountDraft(String(resolvedBudget.rawMaxCount))
      return
    }
    const nextVal = Math.round(parsed)
    setMaxCountDraft(String(nextVal))
    if (nextVal !== resolvedBudget.rawMaxCount) {
      void updateSettings({ memoryMaxCount: nextVal }).catch((err) => {
        setError(err instanceof Error ? err.message : '保存上限失败')
      })
    }
  }

  const { memoryStats: budgetStats, tableStats } = useMemo(
    () =>
      selectMemoriesAndTablesForInjection(
        memories,
        activeConv?.memoryTables,
        activeConv?.id,
        globalMemoryOn,
        convOptOut,
        {
          maxCount: settings.memoryMaxCount,
          charBudget: settings.memoryCharBudget
        }
      ),
    [
      memories,
      activeConv?.memoryTables,
      activeConv?.id,
      globalMemoryOn,
      convOptOut,
      settings.memoryMaxCount,
      settings.memoryCharBudget
    ]
  )

  const tableCount = activeConv?.memoryTables?.length ?? 0

  const truncatedIdSet = useMemo(
    () => new Set(budgetStats.truncatedIds),
    [budgetStats.truncatedIds]
  )

  const scopedCounts = useMemo(() => {
    const localCount = activeConv
      ? memories.filter((m) => m.scope === 'conversation' && m.conversationId === activeConv.id).length
      : 0
    const globalCount = memories.filter((m) => (m.scope ?? 'global') !== 'conversation').length
    return { localCount, globalCount }
  }, [memories, activeConv?.id])

  const filteredMemories = useMemo(() => {
    const q = search.trim().toLowerCase()
    return [...memories]
      .filter((m) => {
        if (scopeTab === 'conversation') {
          if (m.scope !== 'conversation' || !activeConv || m.conversationId !== activeConv.id) {
            return false
          }
        } else if ((m.scope ?? 'global') === 'conversation') {
          return false
        }
        if (filterCat !== 'all' && m.category !== filterCat) return false
        if (!q) return true
        return (
          m.title.toLowerCase().includes(q) ||
          m.content.toLowerCase().includes(q)
        )
      })
      .sort(
        (a, b) =>
          Number(Boolean(b.pinned)) - Number(Boolean(a.pinned)) || b.updatedAt - a.updatedAt
      )
  }, [memories, search, filterCat, scopeTab, activeConv?.id])

  const openNewForm = () => {
    setEditingId(null)
    setTitleDraft('')
    setCategoryDraft('project')
    setScopeDraft(scopeTab === 'conversation' && activeConv ? 'conversation' : 'global')
    setContentDraft('')
    setPinnedDraft(false)
    setEditorOpen(true)
  }

  const openEditForm = (m: MemoryEntry) => {
    setEditingId(m.id)
    setTitleDraft(m.title)
    setCategoryDraft(m.category)
    setScopeDraft(m.scope === 'conversation' ? 'conversation' : 'global')
    setContentDraft(m.content)
    setPinnedDraft(Boolean(m.pinned))
    setEditorOpen(true)
  }

  const handleSaveForm = async () => {
    if (!contentDraft.trim()) return
    const now = Date.now()
    const existing = editingId ? memories.find((m) => m.id === editingId) : undefined
    const targetScope: MemoryScope =
      scopeDraft === 'conversation' && (existing?.conversationId || activeConv?.id)
        ? 'conversation'
        : 'global'
    const targetConvId =
      targetScope === 'conversation'
        ? existing?.conversationId || activeConv?.id
        : undefined
    try {
      await upsertMemory({
        id: existing?.id ?? uid(),
        title: titleDraft.trim() || contentDraft.trim().slice(0, 24),
        content: contentDraft.trim(),
        category: categoryDraft,
        enabled: existing ? existing.enabled : true,
        pinned: pinnedDraft,
        scope: targetScope,
        ...(targetConvId ? { conversationId: targetConvId } : {}),
        sourceConversationId: existing?.sourceConversationId ?? activeConv?.id,
        createdAt: existing?.createdAt ?? now,
        updatedAt: now
      })
      setEditorOpen(false)
      setNotice(
        existing
          ? '已更新记忆'
          : targetScope === 'conversation'
            ? '已存入本对话记忆'
            : '已存入全局共享记忆'
      )
      setError(null)
    } catch (err) {
      setError(err instanceof Error ? err.message : '保存记忆失败')
    }
  }

  const handleExtract = async () => {
    if (!activeConv || extracting) return
    const reqConvId = activeConv.id
    const seq = ++extractSeqRef.current
    setExtracting(true)
    setError(null)
    setNotice(null)
    try {
      const targetScope: MemoryScope = scopeTab === 'conversation' ? 'conversation' : 'global'
      const candidates = await extractMemoryCandidatesFromConversation(reqConvId, targetScope)
      if (activeConvIdRef.current !== reqConvId || extractSeqRef.current !== seq) return
      setPendingCandidates(candidates)
      const sel: Record<string, boolean> = {}
      for (const c of candidates) sel[c.id] = true
      setSelectedCandidateIds(sel)
      setNotice(`提炼完成，请勾选要保存的记忆（${candidates.length} 条候选）`)
    } catch (err) {
      if (activeConvIdRef.current !== reqConvId || extractSeqRef.current !== seq) return
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      if (activeConvIdRef.current === reqConvId && extractSeqRef.current === seq) {
        setExtracting(false)
      }
    }
  }

  const handleSaveCandidates = async () => {
    const chosen = pendingCandidates.filter((c) => selectedCandidateIds[c.id])
    if (chosen.length === 0) return
    try {
      await addMemoriesBatch(chosen)
      setPendingCandidates([])
      setSelectedCandidateIds({})
      setNotice(`已保存 ${chosen.length} 条记忆`)
    } catch (err) {
      setError(err instanceof Error ? err.message : '批量保存失败')
    }
  }

  const handleDeleteMemory = (mem: MemoryEntry) => {
    if (!window.confirm(`确定删除记忆「${mem.title}」吗？`)) return
    void deleteMemory(mem.id).catch((err) => {
      setError(err instanceof Error ? err.message : '删除记忆失败')
    })
  }

  const budgetPct =
    resolvedBudget.rawCharBudget > 0
      ? Math.min(100, Math.round((budgetStats.usedChars / resolvedBudget.rawCharBudget) * 100))
      : 0

  const editorTitle = editingId
    ? scopeDraft === 'conversation'
      ? '编辑本对话记忆'
      : '编辑全局共享记忆'
    : scopeDraft === 'conversation'
      ? '新增本对话记忆'
      : '新增全局共享记忆'

  return (
    <>
      <div
        onClick={() => setMemoryDrawerOpen(false)}
        className="2xl:hidden fixed inset-0 z-[41] bg-black/30 backdrop-blur-[1px]"
      />
      <aside
        className={cn(
          'flex h-full w-full max-w-[92vw] md:max-w-[400px] 2xl:w-[390px] shrink-0 flex-col border-l border-[var(--border-subtle)] bg-[var(--bg-surface)]',
          'max-2xl:absolute max-2xl:top-0 max-2xl:right-0 max-2xl:bottom-0 max-2xl:z-[42] max-2xl:shadow-2xl'
        )}
      >
        {/* Header */}
        <div className="flex items-center justify-between border-b border-[var(--border-subtle)] px-4 py-3">
          <div className="flex items-center gap-2 min-w-0">
            <BrainCircuit className="h-4 w-4 shrink-0 text-teal-600 dark:text-teal-400" />
            <span className="truncate text-xs font-semibold text-[var(--text-primary)]">
              记忆库
            </span>
          </div>
          <button
            type="button"
            onClick={() => setMemoryDrawerOpen(false)}
            className="inline-flex min-w-7 min-h-7 items-center justify-center rounded-lg p-1 text-zinc-400 hover:bg-zinc-100 hover:text-zinc-700 dark:hover:bg-white/[0.08] dark:hover:text-zinc-200"
            title="关闭记忆面板"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Scope Tabs */}
        <div className="flex items-center gap-1 border-b border-[var(--border-subtle)] px-3 py-2">
          <button
            type="button"
            onClick={() => setScopeTab('global')}
            className={cn(
              'flex-1 whitespace-nowrap rounded-lg py-1.5 text-xs font-medium transition-colors',
              scopeTab === 'global'
                ? 'bg-teal-600/12 text-teal-800 dark:bg-teal-400/15 dark:text-teal-200'
                : 'text-[var(--text-secondary)] hover:bg-[var(--bg-muted)]'
            )}
          >
            全局 ({scopedCounts.globalCount})
          </button>
          <button
            type="button"
            onClick={() => setScopeTab('conversation')}
            className={cn(
              'flex-1 whitespace-nowrap rounded-lg py-1.5 text-xs font-medium transition-colors',
              scopeTab === 'conversation'
                ? 'bg-teal-600/12 text-teal-800 dark:bg-teal-400/15 dark:text-teal-200'
                : 'text-[var(--text-secondary)] hover:bg-[var(--bg-muted)]'
            )}
          >
            本对话 ({scopedCounts.localCount})
          </button>
          <button
            type="button"
            onClick={() => setScopeTab('tables')}
            className={cn(
              'flex-1 whitespace-nowrap rounded-lg py-1.5 text-xs font-medium transition-colors',
              scopeTab === 'tables'
                ? 'bg-teal-600/12 text-teal-800 dark:bg-teal-400/15 dark:text-teal-200'
                : 'text-[var(--text-secondary)] hover:bg-[var(--bg-muted)]'
            )}
          >
            记忆表 ({tableCount})
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-3.5 space-y-3.5">
          {/* Injection Budget Indicator */}
          <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-muted)]/35 px-3 py-2 text-[11px] space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <span className="min-w-0 truncate text-[var(--text-secondary)]">
                已注入：记忆 {budgetStats.totalInjected}/
                {resolvedBudget.rawMaxCount > 0
                  ? Math.min(resolvedBudget.rawMaxCount, budgetStats.totalEnabled)
                  : budgetStats.totalEnabled}
                {tableStats.totalRows > 0
                  ? ` · 表格 ${tableStats.injectedRowCount}/${tableStats.totalRows} 行`
                  : ''}
              </span>
              <div className="flex shrink-0 items-center gap-1.5">
                <span className="font-mono text-[var(--text-muted)]">
                  {resolvedBudget.rawCharBudget > 0
                    ? `${budgetStats.usedChars} / ${resolvedBudget.rawCharBudget} 字`
                    : `${budgetStats.usedChars} 字 · 不限`}
                </span>
                <button
                  type="button"
                  onClick={() => setBudgetPanelOpen((v) => !v)}
                  className={cn(
                    'inline-flex items-center gap-0.5 rounded-md border px-1.5 py-0.5 text-[10px] transition-colors',
                    budgetPanelOpen
                      ? 'border-teal-600/45 bg-teal-600/12 text-teal-800 dark:text-teal-200'
                      : 'border-[var(--border-subtle)] text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                  )}
                  title="调整记忆与表格注入上限"
                >
                  <SlidersHorizontal className="h-2.5 w-2.5" />
                  上限
                </button>
              </div>
            </div>
            {resolvedBudget.rawCharBudget > 0 && (
              <div className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--bg-muted)]">
                <div
                  className={cn(
                    'h-full rounded-full transition-all',
                    budgetStats.truncatedCount > 0 || tableStats.truncatedRowCount > 0
                      ? 'bg-amber-500'
                      : 'bg-teal-600 dark:bg-teal-400'
                  )}
                  style={{
                    width: `${Math.max(budgetStats.totalInjected > 0 || tableStats.injectedRowCount > 0 ? 4 : 0, budgetPct)}%`
                  }}
                />
              </div>
            )}
            {budgetPanelOpen && (
              <div className="space-y-2 border-t border-[var(--border-subtle)] pt-2 text-[10px]">
                <div className="flex flex-wrap items-center gap-1">
                  {[
                    { label: '16k', chars: 16000 },
                    { label: '32k', chars: 32000 },
                    { label: '64k', chars: 64000 },
                    { label: '128k', chars: 128000 },
                    { label: '不限', chars: 0 }
                  ].map((opt) => {
                    const active = resolvedBudget.rawCharBudget === opt.chars
                    return (
                      <button
                        key={opt.label}
                        type="button"
                        onClick={() =>
                          void updateSettings({ memoryCharBudget: opt.chars }).catch((err) => {
                            setError(err instanceof Error ? err.message : '保存失败')
                          })
                        }
                        className={cn(
                          'rounded-md border px-2 py-0.5 font-medium transition-colors',
                          active
                            ? 'border-teal-600/50 bg-teal-600/15 text-teal-800 dark:text-teal-200'
                            : 'border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:border-teal-600/40'
                        )}
                      >
                        {opt.label}
                      </button>
                    )
                  })}
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <label className="space-y-0.5">
                    <span className="block text-[var(--text-muted)]">字符上限（0=不限）</span>
                    <input
                      type="text"
                      inputMode="numeric"
                      value={charBudgetDraft}
                      onChange={(e) => {
                        const raw = e.target.value
                        if (!/^\d*$/.test(raw)) return
                        setCharBudgetDraft(raw)
                        const n = Number(raw)
                        if (raw.length > 0 && Number.isFinite(n) && n > 0) {
                          void updateSettings({ memoryCharBudget: Math.round(n) }).catch(() => {})
                        }
                      }}
                      onBlur={() => commitCharBudget(charBudgetDraft)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.currentTarget.blur()
                        }
                      }}
                      className="h-7 w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 font-mono text-[11px] outline-none focus:border-teal-600"
                    />
                  </label>
                  <label className="space-y-0.5">
                    <span className="block text-[var(--text-muted)]">记忆条数（0=不限）</span>
                    <input
                      type="text"
                      inputMode="numeric"
                      value={maxCountDraft}
                      onChange={(e) => {
                        const raw = e.target.value
                        if (!/^\d*$/.test(raw)) return
                        setMaxCountDraft(raw)
                        const n = Number(raw)
                        if (raw.length > 0 && Number.isFinite(n) && n > 0) {
                          void updateSettings({ memoryMaxCount: Math.round(n) }).catch(() => {})
                        }
                      }}
                      onBlur={() => commitMaxCount(maxCountDraft)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.currentTarget.blur()
                        }
                      }}
                      className="h-7 w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 font-mono text-[11px] outline-none focus:border-teal-600"
                    />
                  </label>
                </div>
                <div className="flex items-center justify-between text-[var(--text-muted)]">
                  <span>优先保留：本对话 &gt; 记忆表 &gt; 全局</span>
                  <button
                    type="button"
                    onClick={() =>
                      void updateSettings({
                        memoryCharBudget: MEMORY_CHAR_BUDGET,
                        memoryMaxCount: MEMORY_MAX_COUNT
                      }).catch((err) => {
                        setError(err instanceof Error ? err.message : '恢复默认失败')
                      })
                    }
                    className="text-teal-700 hover:underline dark:text-teal-400"
                  >
                    恢复默认
                  </button>
                </div>
              </div>
            )}
            {(budgetStats.truncatedCount > 0 || tableStats.truncatedRowCount > 0) && (
              <div className="flex items-center gap-1 text-[10px] text-amber-700 dark:text-amber-300">
                <AlertTriangle className="h-3 w-3 shrink-0" />
                <span>
                  超出预算上限（优先保留：本对话 &gt; 记忆表 &gt; 全局）
                  {budgetStats.truncatedCount > 0 ? `，记忆截断 ${budgetStats.truncatedCount} 条` : ''}
                  {tableStats.truncatedRowCount > 0 ? `，表格截断 ${tableStats.truncatedRowCount} 行` : ''}
                  。
                </span>
              </div>
            )}
          </div>

          {scopeTab === 'tables' ? (
            <MemoryTableTab key={activeConv?.id ?? 'none'} conversation={activeConv} />
          ) : (
            <>
              {/* Global & Per-Conv Toggles */}
              <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-muted)]/40 p-3 space-y-2 text-xs">
                <label className="flex cursor-pointer items-center justify-between gap-2">
                  <div>
                    <div className="font-medium text-[var(--text-primary)]">全局跨窗口自动注入</div>
                    <div className="text-[11px] text-[var(--text-muted)]">
                      主窗口与所有子 Agent 自动共享已启用的全局记忆
                    </div>
                  </div>
                  <input
                    type="checkbox"
                    checked={globalMemoryOn}
                    onChange={(e) =>
                      void updateSettings({ enableGlobalMemory: e.target.checked }).catch((err) => {
                        setError(err instanceof Error ? err.message : '保存设置失败')
                      })
                    }
                    className="h-4 w-4 rounded accent-teal-600"
                  />
                </label>

                {activeConv && (
                  <label className="flex cursor-pointer items-center justify-between gap-2 border-t border-[var(--border-subtle)] pt-2">
                    <div className="text-[11px] text-[var(--text-secondary)]">
                      当前对话屏蔽全局记忆（仍保留「本对话专属」）
                    </div>
                    <input
                      type="checkbox"
                      checked={convOptOut}
                      onChange={(e) =>
                        void updateConversationSettings(activeConv.id, {
                          disableGlobalMemory: e.target.checked
                        }).catch((err) => {
                          setError(err instanceof Error ? err.message : '保存对话设置失败')
                        })
                      }
                      className="h-3.5 w-3.5 rounded accent-teal-600"
                    />
                  </label>
                )}
              </div>

              {/* Action Buttons */}
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={scopeTab === 'conversation' && !activeConv}
                  onClick={openNewForm}
                  className="chatone-btn-primary inline-flex flex-1 items-center justify-center gap-1.5 whitespace-nowrap rounded-xl px-3 py-2 text-xs font-medium disabled:opacity-45"
                >
                  <Plus className="h-3.5 w-3.5 shrink-0" />
                  <span>{scopeTab === 'conversation' ? '新增本对话记忆' : '新增全局记忆'}</span>
                </button>
                <button
                  type="button"
                  disabled={!activeConv || activeConv.messages.length === 0 || extracting}
                  onClick={() => void handleExtract()}
                  className="chatone-accent-pill inline-flex flex-1 items-center justify-center gap-1.5 whitespace-nowrap rounded-xl border px-3 py-2 text-xs font-medium hover:opacity-90 disabled:opacity-45"
                  title="调用当前模型从本对话提取候选记忆，勾选确认后再写入"
                >
                  {extracting ? (
                    <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin" />
                  ) : (
                    <Sparkles className="h-3.5 w-3.5 shrink-0" />
                  )}
                  <span>{extracting ? '提炼中...' : 'AI 提炼本对话'}</span>
                </button>
              </div>

              {/* Candidate Review Checklist */}
              {pendingCandidates.length > 0 && (
                <div className="rounded-xl border border-teal-600/40 bg-teal-600/[0.04] p-3 space-y-2.5 text-xs dark:border-teal-400/35">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold text-[var(--text-primary)]">
                      请勾选要保存的记忆候选
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        setPendingCandidates([])
                        setSelectedCandidateIds({})
                      }}
                      className="text-[11px] text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                    >
                      放弃
                    </button>
                  </div>
                  <div className="space-y-2">
                    {pendingCandidates.map((cand) => {
                      const checked = Boolean(selectedCandidateIds[cand.id])
                      const catMeta = getCategoryMeta(cand.category)
                      return (
                        <div
                          key={cand.id}
                          className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2 space-y-1"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-1.5">
                              <input
                                type="checkbox"
                                checked={checked}
                                onChange={(e) =>
                                  setSelectedCandidateIds((prev) => ({
                                    ...prev,
                                    [cand.id]: e.target.checked
                                  }))
                                }
                                className="h-3.5 w-3.5 shrink-0 rounded accent-teal-600"
                              />
                              <span className={cn('shrink-0 rounded px-1.5 py-0.5 text-[10px] font-medium', catMeta.badgeClass)}>
                                {catMeta.label}
                              </span>
                              <span className="truncate font-medium text-[var(--text-primary)]">
                                {cand.title}
                              </span>
                            </label>
                            <button
                              type="button"
                              onClick={() =>
                                setPendingCandidates((prev) =>
                                  prev.map((item) => {
                                    if (item.id !== cand.id) return item
                                    const nextScope: MemoryScope =
                                      item.scope === 'conversation' ? 'global' : 'conversation'
                                    return {
                                      ...item,
                                      scope: nextScope,
                                      conversationId:
                                        nextScope === 'conversation' ? activeConv?.id : undefined
                                    }
                                  })
                                )
                              }
                              className="shrink-0 rounded border border-[var(--border-subtle)] px-1.5 py-0.5 text-[10px] text-[var(--text-secondary)] hover:border-teal-600/50"
                              title="点击切换保存范围"
                            >
                              {cand.scope === 'conversation' ? '存本对话' : '存全局'}
                            </button>
                          </div>
                          <p className="pl-5 text-[11px] leading-relaxed text-[var(--text-secondary)]">
                            {cand.content}
                          </p>
                        </div>
                      )
                    })}
                  </div>
                  <div className="flex justify-end gap-2">
                    <button
                      type="button"
                      disabled={pendingCandidates.filter((c) => selectedCandidateIds[c.id]).length === 0}
                      onClick={() => void handleSaveCandidates()}
                      className="chatone-btn-primary rounded-lg px-3 py-1.5 text-[11px] font-medium disabled:opacity-40"
                    >
                      保存选中 ({pendingCandidates.filter((c) => selectedCandidateIds[c.id]).length})
                    </button>
                  </div>
                </div>
              )}

              {notice && (
                <div className="chatone-accent-pill flex items-center justify-between gap-2 rounded-xl border px-3 py-2 text-[11px] font-medium">
                  <span className="flex items-center gap-1.5">
                    <Check className="h-3.5 w-3.5 shrink-0" />
                    {notice}
                  </span>
                  <button type="button" onClick={() => setNotice(null)}>
                    <X className="h-3 w-3" />
                  </button>
                </div>
              )}
              {error && (
                <div className="flex items-center justify-between gap-2 rounded-xl border border-rose-300/60 bg-rose-50/70 px-3 py-2 text-[11px] text-rose-700 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-300">
                  <span>{error}</span>
                  <button type="button" onClick={() => setError(null)}>
                    <X className="h-3 w-3" />
                  </button>
                </div>
              )}

              {/* Inline Editor */}
              {editorOpen && (
                <div className="rounded-xl border border-teal-600/40 bg-[var(--bg-surface)] p-3 space-y-2.5 shadow-sm">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-semibold text-[var(--text-primary)]">
                      {editorTitle}
                    </span>
                    <button
                      type="button"
                      onClick={() => setEditorOpen(false)}
                      className="text-zinc-400 hover:text-zinc-700"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  </div>
                  <div className="grid grid-cols-3 gap-2">
                    <input
                      type="text"
                      value={titleDraft}
                      onChange={(e) => setTitleDraft(e.target.value)}
                      placeholder="记忆标题..."
                      className="col-span-2 h-8 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-muted)]/60 px-2.5 text-xs outline-none focus:border-teal-600"
                    />
                    <select
                      value={categoryDraft}
                      onChange={(e) => setCategoryDraft(e.target.value as MemoryCategory)}
                      className="h-8 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-muted)]/60 px-2 text-xs outline-none focus:border-teal-600"
                    >
                      {CATEGORY_META.map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.label}
                        </option>
                      ))}
                    </select>
                  </div>
                  <textarea
                    rows={3}
                    value={contentDraft}
                    onChange={(e) => setContentDraft(e.target.value)}
                    placeholder={
                      scopeDraft === 'conversation'
                        ? '输入仅在当前对话生效的角色状态、阶段目标或临时约定...'
                        : '输入跨窗口共享的关键背景、约定、偏好或角色设定...'
                    }
                    className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-muted)]/60 px-2.5 py-2 text-xs leading-relaxed outline-none focus:border-teal-600"
                  />
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-3">
                      <label className="inline-flex items-center gap-1.5 text-[11px] text-[var(--text-secondary)]">
                        <input
                          type="checkbox"
                          checked={pinnedDraft}
                          onChange={(e) => setPinnedDraft(e.target.checked)}
                          className="h-3.5 w-3.5 rounded accent-teal-600"
                        />
                        置顶优先
                      </label>
                      {activeConv && (
                        <select
                          value={scopeDraft}
                          onChange={(e) => setScopeDraft(e.target.value as MemoryScope)}
                          className="h-7 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-muted)]/60 px-2 text-[11px] outline-none"
                          title="作用范围"
                        >
                          <option value="global">全局共享</option>
                          <option value="conversation">仅本对话</option>
                        </select>
                      )}
                    </div>
                    <button
                      type="button"
                      disabled={!contentDraft.trim()}
                      onClick={() => void handleSaveForm()}
                      className="chatone-btn-primary rounded-lg px-3 py-1 text-xs font-medium disabled:opacity-40"
                    >
                      保存
                    </button>
                  </div>
                </div>
              )}

              {/* Search & Filter */}
              <div className="space-y-2">
                <div className="relative">
                  <Search className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-zinc-400" />
                  <input
                    type="text"
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    placeholder={scopeTab === 'conversation' ? '搜索本对话记忆...' : '搜索全局记忆...'}
                    className="h-8 w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-muted)]/50 pr-3 pl-8 text-xs outline-none focus:border-teal-600"
                  />
                </div>
                <div className="flex flex-wrap gap-1">
                  <button
                    type="button"
                    onClick={() => setFilterCat('all')}
                    className={cn(
                      'rounded-full px-2.5 py-0.5 text-[11px] font-medium transition',
                      filterCat === 'all'
                        ? 'bg-teal-600 text-white'
                        : 'bg-[var(--bg-muted)] text-[var(--text-secondary)]'
                    )}
                  >
                    全部
                  </button>
                  {CATEGORY_META.map((c) => (
                    <button
                      key={c.id}
                      type="button"
                      onClick={() => setFilterCat(c.id)}
                      className={cn(
                        'rounded-full px-2.5 py-0.5 text-[11px] font-medium transition',
                        filterCat === c.id
                          ? 'bg-teal-600 text-white'
                          : 'bg-[var(--bg-muted)] text-[var(--text-secondary)]'
                      )}
                    >
                      {c.label}
                    </button>
                  ))}
                </div>
              </div>

              {/* Memory List */}
              {filteredMemories.length === 0 ? (
                <div className="rounded-xl border border-dashed border-[var(--border-subtle)] px-4 py-8 text-center text-xs text-[var(--text-muted)]">
                  {scopeTab === 'conversation'
                    ? '当前对话暂无专属记忆。适合存放只在本窗口生效的角色状态、阶段目标或临时约束。'
                    : scopedCounts.globalCount === 0
                      ? scopedCounts.localCount > 0
                        ? `暂无全局记忆（当前对话已有 ${scopedCounts.localCount} 条专属记忆，可切换到「本对话」查看）。`
                        : '暂无全局记忆。可点击「新增全局记忆」、让 AI 提炼并勾选保存，或在任意消息下方点击「存入记忆」。'
                      : '没有匹配的记忆条目。'}
                </div>
              ) : (
                <div className="space-y-2">
                  {filteredMemories.map((mem) => {
                    const catMeta = getCategoryMeta(mem.category)
                    const isTruncated = mem.enabled && truncatedIdSet.has(mem.id)
                    const sourceConv = mem.sourceConversationId
                      ? conversations.find((c) => c.id === mem.sourceConversationId)
                      : undefined
                    return (
                      <div
                        key={mem.id}
                        className={cn(
                          'rounded-xl border p-2.5 text-xs transition',
                          !mem.enabled
                            ? 'border-[var(--border-subtle)] bg-[var(--bg-muted)]/40 opacity-60'
                            : isTruncated
                              ? 'border-amber-400/50 bg-amber-500/[0.04]'
                              : 'border-[var(--border-subtle)] bg-[var(--bg-surface)]'
                        )}
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div className="flex flex-wrap items-center gap-1.5 min-w-0">
                            <input
                              type="checkbox"
                              checked={mem.enabled}
                              onChange={() =>
                                void toggleMemoryEnabled(mem.id).catch((err) => {
                                  setError(err instanceof Error ? err.message : '操作失败')
                                })
                              }
                              className="h-3.5 w-3.5 rounded accent-teal-600"
                              title={mem.enabled ? '已启用注入' : '已停用'}
                            />
                            <span className={cn('rounded-md px-1.5 py-0.5 text-[10px] font-medium', catMeta.badgeClass)}>
                              {catMeta.label}
                            </span>
                            {isTruncated && (
                              <span className="rounded-md bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-medium text-amber-700 dark:text-amber-300">
                                超额未注入
                              </span>
                            )}
                            <span className="truncate font-semibold text-[var(--text-primary)]">
                              {mem.title}
                            </span>
                          </div>
                          <div className="flex items-center gap-0.5 shrink-0">
                            <button
                              type="button"
                              onClick={() =>
                                void toggleMemoryPinned(mem.id).catch((err) => {
                                  setError(err instanceof Error ? err.message : '操作失败')
                                })
                              }
                              className={cn(
                                'inline-flex min-w-7 min-h-7 items-center justify-center rounded p-1 hover:bg-[var(--bg-muted)]',
                                mem.pinned ? 'text-amber-600 dark:text-amber-400' : 'text-zinc-400'
                              )}
                              title={mem.pinned ? '取消置顶' : '置顶记忆'}
                            >
                              {mem.pinned ? <PinOff className="h-3 w-3" /> : <Pin className="h-3 w-3" />}
                            </button>
                            <button
                              type="button"
                              onClick={() => openEditForm(mem)}
                              className="inline-flex min-w-7 min-h-7 items-center justify-center rounded p-1 text-zinc-400 hover:bg-[var(--bg-muted)] hover:text-zinc-700 dark:hover:text-zinc-200"
                              title="编辑"
                            >
                              <Edit3 className="h-3 w-3" />
                            </button>
                            <button
                              type="button"
                              onClick={() => handleDeleteMemory(mem)}
                              className="inline-flex min-w-7 min-h-7 items-center justify-center rounded p-1 text-zinc-400 hover:bg-rose-50 hover:text-rose-600 dark:hover:bg-rose-500/15 dark:hover:text-rose-400"
                              title="删除"
                            >
                              <Trash2 className="h-3 w-3" />
                            </button>
                          </div>
                        </div>
                        <p className="mt-1.5 whitespace-pre-wrap leading-relaxed text-[11px] text-[var(--text-secondary)]">
                          {mem.content}
                        </p>
                        {sourceConv && (
                          <button
                            type="button"
                            onClick={() => {
                              selectConversation(sourceConv.id)
                              if (typeof window !== 'undefined' && window.innerWidth < 1024) {
                                setMemoryDrawerOpen(false)
                              }
                            }}
                            className="mt-1.5 text-[10px] text-teal-700 hover:underline dark:text-teal-400"
                          >
                            来源对话：{sourceConv.title} →
                          </button>
                        )}
                      </div>
                    )
                  })}
                </div>
              )}
            </>
          )}
        </div>
      </aside>
    </>
  )
}

export const MemoryDrawer: React.FC = () => {
  const memoryDrawerOpen = useAppStore((s) => s.memoryDrawerOpen)
  if (!memoryDrawerOpen) return null
  return <MemoryDrawerContent />
}
