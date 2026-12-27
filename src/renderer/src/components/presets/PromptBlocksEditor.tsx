import { useEffect, useState } from 'react'
import {
  ArrowDown,
  ArrowUp,
  ChevronDown,
  ChevronRight,
  Layers,
  Plus,
  Trash2,
  Zap
} from 'lucide-react'
import { validateTriggerKeywordPattern, type TriggerHitResult } from '@shared/promptAssembly'
import type {
  KeywordTrigger,
  PromptEntry,
  PromptPosition,
  PromptRole
} from '@shared/types'
import { cn, uid } from '@/lib/utils'

interface EntriesEditorProps {
  entries: PromptEntry[]
  onChange: (next: PromptEntry[]) => void
  compact?: boolean
}

const ROLE_OPTIONS: Array<{ value: PromptRole; label: string }> = [
  { value: 'system', label: 'System' },
  { value: 'user', label: 'User' },
  { value: 'assistant', label: 'Assistant' }
]

const POSITION_OPTIONS: Array<{ value: PromptPosition; label: string }> = [
  { value: 'top', label: '顶部' },
  { value: 'bottom', label: '末尾' },
  { value: 'depth', label: '指定深度' }
]

function positionBadge(position: PromptPosition, depth?: number): string {
  if (position === 'top') return '顶部'
  if (position === 'bottom') return '末尾'
  return `深度 ${depth ?? 0}`
}

export function PromptEntriesEditor({ entries, onChange, compact }: EntriesEditorProps) {
  const [expandedIds, setExpandedIds] = useState<Record<string, boolean>>({})
  const [depthDrafts, setDepthDrafts] = useState<Record<string, string>>({})

  useEffect(() => {
    setDepthDrafts((prev) => {
      const next: Record<string, string> = {}
      let changed = false
      for (const e of entries) {
        if (e.id in prev) {
          const parsed = Number(prev[e.id])
          const normalized = prev[e.id].trim() !== '' && Number.isFinite(parsed)
            ? Math.max(0, Math.round(parsed))
            : null
          if (normalized !== null && normalized === (e.depth ?? 1)) {
            next[e.id] = prev[e.id]
          } else if (prev[e.id].trim() === '') {
            next[e.id] = prev[e.id]
          } else {
            next[e.id] = String(e.depth ?? 1)
            changed = true
          }
        }
      }
      if (Object.keys(prev).length !== Object.keys(next).length) changed = true
      return changed ? next : prev
    })
  }, [entries])

  const toggleExpand = (id: string) => {
    setExpandedIds((prev) => ({ ...prev, [id]: !prev[id] }))
  }

  const addEntry = () => {
    const newEntry: PromptEntry = {
      id: uid(),
      name: `条目 ${entries.length + 1}`,
      content: '',
      enabled: true,
      role: 'system',
      position: 'depth',
      depth: 1
    }
    onChange([...entries, newEntry])
    setExpandedIds((prev) => ({ ...prev, [newEntry.id]: true }))
  }

  const updateEntry = (id: string, patch: Partial<PromptEntry>) => {
    onChange(entries.map((e) => (e.id === id ? { ...e, ...patch } : e)))
  }

  const moveEntry = (idx: number, dir: -1 | 1) => {
    const target = idx + dir
    if (target < 0 || target >= entries.length) return
    const next = [...entries]
    const [item] = next.splice(idx, 1)
    next.splice(target, 0, item)
    onChange(next)
  }

  const removeEntry = (id: string) => {
    onChange(entries.filter((e) => e.id !== id))
    setDepthDrafts((prev) => {
      const next = { ...prev }
      delete next[id]
      return next
    })
  }

  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-1.5 text-xs font-medium text-[var(--text-secondary)]">
          <Layers className="h-3.5 w-3.5 text-teal-600 dark:text-teal-400" />
          <span>模块化提示词条目 ({entries.length})</span>
        </div>
        <button
          type="button"
          onClick={addEntry}
          className="inline-flex items-center gap-1 rounded-lg bg-teal-600/10 px-2.5 py-1 text-[11px] font-medium text-teal-800 hover:bg-teal-600/15 dark:bg-teal-400/15 dark:text-teal-200 dark:hover:bg-teal-400/25"
        >
          <Plus className="h-3 w-3" />
          添加条目
        </button>
      </div>

      {entries.length === 0 ? (
        <div className="rounded-xl border border-dashed border-zinc-200 px-3 py-4 text-center text-[11px] text-zinc-400 dark:border-zinc-800">
          暂无模块化条目。可把规则拆分成多个条目，随时独立开关或插入指定对话深度。
        </div>
      ) : (
        <div className="space-y-2">
          {entries.map((entry, idx) => {
            const expanded = expandedIds[entry.id] ?? false
            return (
              <div
                key={entry.id}
                className={cn(
                  'rounded-xl border transition-colors',
                  entry.enabled
                    ? 'border-zinc-200 bg-white dark:border-zinc-700/80 dark:bg-zinc-900'
                    : 'border-zinc-200/70 bg-zinc-50/70 opacity-75 dark:border-zinc-800 dark:bg-zinc-900/40'
                )}
              >
                <div className="flex items-center gap-2 px-2.5 py-2">
                  {/* Switch Toggle */}
                  <button
                    type="button"
                    role="switch"
                    aria-checked={entry.enabled}
                    onClick={() => updateEntry(entry.id, { enabled: !entry.enabled })}
                    title={entry.enabled ? '点击关闭此条目' : '点击启用此条目'}
                    className={cn(
                      'relative inline-flex h-4.5 w-8 shrink-0 items-center rounded-full transition-colors',
                      entry.enabled ? 'bg-teal-600 dark:bg-teal-500' : 'bg-zinc-300 dark:bg-zinc-700'
                    )}
                  >
                    <span
                      className={cn(
                        'inline-block h-3.5 w-3.5 transform rounded-full bg-white shadow-xs transition-transform',
                        entry.enabled ? 'translate-x-4' : 'translate-x-0.5'
                      )}
                    />
                  </button>

                  <button
                    type="button"
                    onClick={() => toggleExpand(entry.id)}
                    className="flex min-w-0 flex-1 items-center gap-1.5 text-left"
                  >
                    {expanded ? (
                      <ChevronDown className="h-3.5 w-3.5 shrink-0 text-zinc-400" />
                    ) : (
                      <ChevronRight className="h-3.5 w-3.5 shrink-0 text-zinc-400" />
                    )}
                    <span className="truncate text-xs font-medium text-zinc-800 dark:text-zinc-100">
                      {entry.name || '未命名条目'}
                    </span>
                  </button>

                  <div className="flex shrink-0 items-center gap-1">
                    <span className="hidden sm:inline whitespace-nowrap rounded bg-zinc-100 px-1.5 py-0.5 font-mono text-[10px] text-zinc-500 dark:bg-zinc-800 dark:text-zinc-400">
                      {entry.role}
                    </span>
                    <span className="whitespace-nowrap rounded bg-teal-600/10 px-1.5 py-0.5 text-[10px] font-medium text-teal-700 dark:bg-teal-400/15 dark:text-teal-300">
                      {positionBadge(entry.position, entry.depth)}
                    </span>
                    <button
                      type="button"
                      disabled={idx === 0}
                      onClick={() => moveEntry(idx, -1)}
                      className="inline-flex min-w-7 min-h-7 items-center justify-center rounded p-1 text-zinc-400 hover:bg-zinc-100 hover:text-zinc-700 disabled:opacity-30 dark:hover:bg-zinc-800"
                      title="上移"
                    >
                      <ArrowUp className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      disabled={idx === entries.length - 1}
                      onClick={() => moveEntry(idx, 1)}
                      className="inline-flex min-w-7 min-h-7 items-center justify-center rounded p-1 text-zinc-400 hover:bg-zinc-100 hover:text-zinc-700 disabled:opacity-30 dark:hover:bg-zinc-800"
                      title="下移"
                    >
                      <ArrowDown className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => removeEntry(entry.id)}
                      className="inline-flex min-w-7 min-h-7 items-center justify-center rounded p-1 text-zinc-400 hover:bg-rose-50 hover:text-rose-600 dark:hover:bg-rose-500/15"
                      title="删除条目"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>

                {expanded && (
                  <div className="space-y-2.5 border-t border-zinc-100 p-3 text-xs dark:border-zinc-800">
                    <div className={cn('grid gap-2', compact ? 'grid-cols-1' : 'grid-cols-1 sm:grid-cols-4')}>
                      <div className={compact ? '' : 'sm:col-span-2'}>
                        <label className="mb-1 block text-[11px] text-zinc-500">条目名称</label>
                        <input
                          type="text"
                          value={entry.name}
                          onChange={(e) => updateEntry(entry.id, { name: e.target.value })}
                          placeholder="例如：输出格式 / 风格约束"
                          className="h-8 w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-muted)]/60 px-2.5 text-xs outline-none focus:border-teal-600"
                        />
                      </div>

                      <div>
                        <label className="mb-1 block text-[11px] text-zinc-500">角色身份</label>
                        <select
                          value={entry.role}
                          onChange={(e) =>
                            updateEntry(entry.id, { role: e.target.value as PromptRole })
                          }
                          className="h-8 w-full rounded-lg border border-zinc-200 bg-zinc-50 px-2 text-xs outline-none dark:border-zinc-700 dark:bg-zinc-800"
                        >
                          {ROLE_OPTIONS.map((r) => (
                            <option key={r.value} value={r.value}>
                              {r.label}
                            </option>
                          ))}
                        </select>
                      </div>

                      <div className={cn('flex gap-1.5', compact ? '' : 'sm:col-span-1')}>
                        <div className="min-w-0 flex-1">
                          <label className="mb-1 block text-[11px] text-zinc-500">注入位置</label>
                          <select
                            value={entry.position}
                            onChange={(e) =>
                              updateEntry(entry.id, {
                                position: e.target.value as PromptPosition,
                                depth: e.target.value === 'depth' ? (entry.depth ?? 1) : entry.depth
                              })
                            }
                            className="h-8 w-full rounded-lg border border-zinc-200 bg-zinc-50 px-2 text-xs outline-none dark:border-zinc-700 dark:bg-zinc-800"
                          >
                            {POSITION_OPTIONS.map((p) => (
                              <option key={p.value} value={p.value}>
                                {p.label}
                              </option>
                            ))}
                          </select>
                        </div>

                        {entry.position === 'depth' && (
                          <div className="w-16 shrink-0">
                            <label className="mb-1 block text-[11px] text-zinc-500">深度</label>
                            <input
                              type="number"
                              min={0}
                              max={50}
                              value={depthDrafts[entry.id] ?? String(entry.depth ?? 1)}
                              onChange={(e) => {
                                const raw = e.target.value
                                setDepthDrafts((prev) => ({ ...prev, [entry.id]: raw }))
                                if (raw.trim() === '') return
                                const parsed = Number(raw)
                                if (Number.isFinite(parsed)) {
                                  updateEntry(entry.id, {
                                    depth: Math.max(0, Math.min(50, Math.round(parsed)))
                                  })
                                }
                              }}
                              onBlur={() => {
                                const raw = depthDrafts[entry.id]
                                setDepthDrafts((prev) => {
                                  const next = { ...prev }
                                  delete next[entry.id]
                                  return next
                                })
                                if (raw !== undefined) {
                                  const parsed = Number(raw)
                                  const nextDepth =
                                    raw.trim() !== '' && Number.isFinite(parsed)
                                      ? Math.max(0, Math.min(50, Math.round(parsed)))
                                      : 0
                                  if (nextDepth !== (entry.depth ?? 1)) {
                                    updateEntry(entry.id, { depth: nextDepth })
                                  }
                                }
                              }}
                              title="0 = 末尾，1 = 最新一条消息之前，数值越大越靠前"
                              className="h-8 w-full rounded-lg border border-zinc-200 bg-zinc-50 px-2 text-xs outline-none dark:border-zinc-700 dark:bg-zinc-800"
                            />
                          </div>
                        )}
                      </div>
                    </div>

                    <div>
                      <textarea
                        rows={3}
                        value={entry.content}
                        onChange={(e) => updateEntry(entry.id, { content: e.target.value })}
                        placeholder="输入此条目的提示词内容（支持 {{date}}、{{time}} 等变量）..."
                        className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-muted)]/60 px-2.5 py-2 text-xs leading-relaxed outline-none focus:border-teal-600"
                      />
                    </div>
                  </div>
                )}
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}

interface TriggersEditorProps {
  triggers: KeywordTrigger[]
  onChange: (next: KeywordTrigger[]) => void
  compact?: boolean
  hitResults?: Record<string, TriggerHitResult>
}

function splitKeywordsInput(raw: string): string[] {
  return raw
    .split(/[,，]/)
    .map((s) => s.trim())
    .filter(Boolean)
}

export function KeywordTriggersEditor({
  triggers,
  onChange,
  compact,
  hitResults
}: TriggersEditorProps) {
  const [expandedIds, setExpandedIds] = useState<Record<string, boolean>>({})
  const [advancedIds, setAdvancedIds] = useState<Record<string, boolean>>({})
  const [keywordDrafts, setKeywordDrafts] = useState<Record<string, string>>({})
  const [excludeDrafts, setExcludeDrafts] = useState<Record<string, string>>({})
  const [scanDepthDrafts, setScanDepthDrafts] = useState<Record<string, string>>({})
  const [depthDrafts, setDepthDrafts] = useState<Record<string, string>>({})
  const [stickyDrafts, setStickyDrafts] = useState<Record<string, string>>({})

  // Sync drafts when triggers are replaced externally (e.g. switching conversation/preset)
  useEffect(() => {
    setKeywordDrafts((prev) => {
      const next: Record<string, string> = {}
      let changed = false
      for (const t of triggers) {
        if (t.id in prev) {
          const parsedDraft = splitKeywordsInput(prev[t.id]).join('\0')
          const parsedProp = t.keywords.join('\0')
          next[t.id] = parsedDraft === parsedProp ? prev[t.id] : t.keywords.join(', ')
          if (next[t.id] !== prev[t.id]) changed = true
        }
      }
      if (Object.keys(prev).length !== Object.keys(next).length) changed = true
      return changed ? next : prev
    })
    setExcludeDrafts((prev) => {
      const next: Record<string, string> = {}
      let changed = false
      for (const t of triggers) {
        if (t.id in prev) {
          const propList = t.excludeKeywords ?? []
          const parsedDraft = splitKeywordsInput(prev[t.id]).join('\0')
          const parsedProp = propList.join('\0')
          next[t.id] = parsedDraft === parsedProp ? prev[t.id] : propList.join(', ')
          if (next[t.id] !== prev[t.id]) changed = true
        }
      }
      if (Object.keys(prev).length !== Object.keys(next).length) changed = true
      return changed ? next : prev
    })
    const syncNumDraft = (
      prev: Record<string, string>,
      getVal: (t: KeywordTrigger) => number
    ): Record<string, string> => {
      const next: Record<string, string> = {}
      let changed = false
      for (const t of triggers) {
        if (t.id in prev) {
          const propVal = getVal(t)
          const raw = prev[t.id]
          const parsed = Number(raw)
          if (raw.trim() === '' || (Number.isFinite(parsed) && Math.round(parsed) === propVal)) {
            next[t.id] = raw
          } else {
            next[t.id] = String(propVal)
            changed = true
          }
        }
      }
      if (Object.keys(prev).length !== Object.keys(next).length) changed = true
      return changed ? next : prev
    }
    setScanDepthDrafts((prev) => syncNumDraft(prev, (t) => t.scanDepth ?? 4))
    setDepthDrafts((prev) => syncNumDraft(prev, (t) => t.depth ?? 1))
    setStickyDrafts((prev) => syncNumDraft(prev, (t) => t.stickyTurns ?? 0))
  }, [triggers])

  const toggleExpand = (id: string) => {
    setExpandedIds((prev) => ({ ...prev, [id]: !prev[id] }))
  }

  const toggleAdvanced = (id: string) => {
    setAdvancedIds((prev) => ({ ...prev, [id]: !prev[id] }))
  }

  const addTrigger = () => {
    const newTrig: KeywordTrigger = {
      id: uid(),
      name: `触发规则 ${triggers.length + 1}`,
      keywords: [],
      content: '',
      enabled: true,
      role: 'system',
      position: 'depth',
      depth: 1,
      scanDepth: 4
    }
    onChange([...triggers, newTrig])
    setExpandedIds((prev) => ({ ...prev, [newTrig.id]: true }))
  }

  const updateTrigger = (id: string, patch: Partial<KeywordTrigger>) => {
    onChange(triggers.map((t) => (t.id === id ? { ...t, ...patch } : t)))
  }

  const moveTrigger = (idx: number, delta: -1 | 1) => {
    const target = idx + delta
    if (target < 0 || target >= triggers.length) return
    const next = [...triggers]
    const [item] = next.splice(idx, 1)
    next.splice(target, 0, item)
    onChange(next)
  }

  const removeTrigger = (id: string) => {
    onChange(triggers.filter((t) => t.id !== id))
    const dropKey = (prev: Record<string, string>) => {
      const next = { ...prev }
      delete next[id]
      return next
    }
    setKeywordDrafts(dropKey)
    setExcludeDrafts(dropKey)
    setScanDepthDrafts(dropKey)
    setDepthDrafts(dropKey)
    setStickyDrafts(dropKey)
  }

  const hitCount = hitResults
    ? triggers.filter((t) => hitResults[t.id]?.matched).length
    : 0

  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 text-xs font-medium text-zinc-600 dark:text-zinc-300">
          <Zap className="h-3.5 w-3.5 text-amber-500" />
          <span>关键词自动触发 ({triggers.length})</span>
          {hitResults && triggers.length > 0 && (
            <span
              className={cn(
                'rounded-full px-1.5 py-0.5 text-[10px] font-medium',
                hitCount > 0
                  ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                  : 'bg-zinc-100 text-zinc-500 dark:bg-zinc-800 dark:text-zinc-400'
              )}
              title="根据当前对话最新消息实时计算的命中数"
            >
              {hitCount > 0 ? `已命中 ${hitCount}` : '未命中'}
            </span>
          )}
        </div>
        <button
          type="button"
          onClick={addTrigger}
          className="inline-flex items-center gap-1 rounded-lg bg-amber-50 px-2.5 py-1 text-[11px] font-medium text-amber-700 hover:bg-amber-100 dark:bg-amber-500/15 dark:text-amber-300 dark:hover:bg-amber-500/25"
        >
          <Plus className="h-3 w-3" />
          添加触发规则
        </button>
      </div>

      {triggers.length === 0 ? (
        <div className="rounded-xl border border-dashed border-zinc-200 px-3 py-4 text-center text-[11px] text-zinc-400 dark:border-zinc-800">
          暂无触发规则。对话中提到指定关键词（或正则）时，自动将对应设定或规范注入上下文。
        </div>
      ) : (
        <div className="space-y-2">
          {triggers.map((trig, idx) => {
            const expanded = expandedIds[trig.id] ?? false
            const hasAdvancedValue = Boolean(
              (trig.excludeKeywords && trig.excludeKeywords.length > 0) ||
                (trig.stickyTurns && trig.stickyTurns > 0)
            )
            const advancedOpen = advancedIds[trig.id] ?? hasAdvancedValue
            const rawKwText = keywordDrafts[trig.id] ?? trig.keywords.join(', ')
            const rawExText = excludeDrafts[trig.id] ?? (trig.excludeKeywords ?? []).join(', ')
            const keywordErrors = [
              ...splitKeywordsInput(rawKwText).map(validateTriggerKeywordPattern),
              ...splitKeywordsInput(rawExText).map(validateTriggerKeywordPattern)
            ].filter((e): e is string => Boolean(e))
            const hit = hitResults?.[trig.id]

            return (
              <div
                key={trig.id}
                className={cn(
                  'rounded-xl border transition-colors',
                  trig.enabled
                    ? 'border-zinc-200 bg-white dark:border-zinc-700/80 dark:bg-zinc-900'
                    : 'border-zinc-200/70 bg-zinc-50/70 opacity-75 dark:border-zinc-800 dark:bg-zinc-900/40'
                )}
              >
                <div className="flex items-center gap-1.5 px-2.5 py-2">
                  <button
                    type="button"
                    role="switch"
                    aria-checked={trig.enabled}
                    onClick={() => updateTrigger(trig.id, { enabled: !trig.enabled })}
                    title={trig.enabled ? '点击关闭此规则' : '点击启用此规则'}
                    className={cn(
                      'relative inline-flex h-4.5 w-8 shrink-0 items-center rounded-full transition-colors',
                      trig.enabled ? 'bg-amber-500' : 'bg-zinc-300 dark:bg-zinc-700'
                    )}
                  >
                    <span
                      className={cn(
                        'inline-block h-3.5 w-3.5 transform rounded-full bg-white shadow-xs transition-transform',
                        trig.enabled ? 'translate-x-4' : 'translate-x-0.5'
                      )}
                    />
                  </button>

                  <button
                    type="button"
                    onClick={() => toggleExpand(trig.id)}
                    className="flex min-w-0 flex-1 items-center gap-1.5 text-left"
                  >
                    {expanded ? (
                      <ChevronDown className="h-3.5 w-3.5 shrink-0 text-zinc-400" />
                    ) : (
                      <ChevronRight className="h-3.5 w-3.5 shrink-0 text-zinc-400" />
                    )}
                    {hit && (
                      <span
                        title={hit.reason}
                        className={cn(
                          'h-2 w-2 shrink-0 rounded-full',
                          hit.matched
                            ? 'bg-emerald-500 ring-2 ring-emerald-500/25'
                            : hit.excludedBy
                              ? 'bg-amber-500'
                              : 'bg-zinc-300 dark:bg-zinc-600'
                        )}
                      />
                    )}
                    <span className="truncate text-xs font-medium text-zinc-800 dark:text-zinc-100">
                      {trig.name || '关键词规则'}
                    </span>
                    {keywordErrors.length > 0 && (
                      <span className="shrink-0 whitespace-nowrap rounded bg-rose-500/15 px-1.5 py-0.5 text-[10px] text-rose-600 dark:text-rose-400">
                        正则有误
                      </span>
                    )}
                    {!keywordErrors.length && trig.keywords.length > 0 && (
                      <span className="max-w-[100px] shrink-0 truncate rounded bg-amber-50 px-1.5 py-0.5 text-[10px] text-amber-700 dark:bg-amber-500/15 dark:text-amber-300">
                        {trig.keywords.slice(0, 2).join(', ')}
                        {trig.keywords.length > 2 ? ` +${trig.keywords.length - 2}` : ''}
                      </span>
                    )}
                  </button>

                  <div className="flex shrink-0 items-center gap-0.5">
                    <span className="hidden @sm:inline whitespace-nowrap rounded bg-zinc-100 px-1.5 py-0.5 text-[10px] text-zinc-500 dark:bg-zinc-800 dark:text-zinc-400">
                      {positionBadge(trig.position, trig.depth)}
                    </span>
                    <button
                      type="button"
                      disabled={idx === 0}
                      onClick={() => moveTrigger(idx, -1)}
                      className="inline-flex min-w-7 min-h-7 items-center justify-center rounded p-1 text-zinc-400 hover:bg-zinc-100 disabled:opacity-30 dark:hover:bg-zinc-800"
                      title="上移"
                    >
                      <ArrowUp className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      disabled={idx === triggers.length - 1}
                      onClick={() => moveTrigger(idx, 1)}
                      className="inline-flex min-w-7 min-h-7 items-center justify-center rounded p-1 text-zinc-400 hover:bg-zinc-100 disabled:opacity-30 dark:hover:bg-zinc-800"
                      title="下移"
                    >
                      <ArrowDown className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => removeTrigger(trig.id)}
                      className="inline-flex min-w-7 min-h-7 items-center justify-center rounded p-1 text-zinc-400 hover:bg-rose-50 hover:text-rose-600 dark:hover:bg-rose-500/15"
                      title="删除规则"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>

                {expanded && (
                  <div className="space-y-2.5 border-t border-zinc-100 p-3 text-xs dark:border-zinc-800">
                    {hit && (
                      <div
                        className={cn(
                          'flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-[11px]',
                          hit.matched
                            ? 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                            : 'bg-zinc-100/80 text-zinc-500 dark:bg-zinc-800/70 dark:text-zinc-400'
                        )}
                      >
                        <span
                          className={cn(
                            'h-1.5 w-1.5 rounded-full',
                            hit.matched ? 'bg-emerald-500' : 'bg-zinc-400'
                          )}
                        />
                        <span>当前状态：{hit.reason}</span>
                      </div>
                    )}

                    <div className={cn('grid gap-2', compact ? 'grid-cols-1' : 'grid-cols-1 sm:grid-cols-2')}>
                      <div>
                        <label className="mb-1 block text-[11px] text-zinc-500">规则名称</label>
                        <input
                          type="text"
                          value={trig.name}
                          onChange={(e) => updateTrigger(trig.id, { name: e.target.value })}
                          placeholder="例如：世界观补充 / SQL 规范"
                          className="h-8 w-full rounded-lg border border-zinc-200 bg-zinc-50 px-2.5 text-xs outline-none focus:border-amber-500 dark:border-zinc-700 dark:bg-zinc-800"
                        />
                      </div>

                      <div>
                        <label className="mb-1 block text-[11px] text-zinc-500">
                          触发词（逗号分隔，支持 /正则/i）
                        </label>
                        <input
                          type="text"
                          value={rawKwText}
                          onChange={(e) => {
                            const val = e.target.value
                            setKeywordDrafts((prev) => ({ ...prev, [trig.id]: val }))
                            updateTrigger(trig.id, { keywords: splitKeywordsInput(val) })
                          }}
                          onBlur={() => {
                            setKeywordDrafts((prev) => {
                              const next = { ...prev }
                              delete next[trig.id]
                              return next
                            })
                          }}
                          placeholder="如：数据库, SQL, /select\s+/i"
                          className="h-8 w-full rounded-lg border border-zinc-200 bg-zinc-50 px-2.5 text-xs outline-none focus:border-amber-500 dark:border-zinc-700 dark:bg-zinc-800"
                        />
                      </div>
                    </div>

                    {keywordErrors.length > 0 && (
                      <div className="rounded-lg bg-rose-500/10 px-2.5 py-1 text-[11px] text-rose-600 dark:text-rose-400">
                        {keywordErrors[0]}
                      </div>
                    )}

                    <div className={cn('grid gap-2', compact ? 'grid-cols-2' : 'grid-cols-2 sm:grid-cols-4')}>
                      <div>
                        <label className="mb-1 block text-[11px] text-zinc-500">扫描最近消息</label>
                        <input
                          type="number"
                          min={1}
                          max={30}
                          value={scanDepthDrafts[trig.id] ?? String(trig.scanDepth ?? 4)}
                          onChange={(e) => {
                            const raw = e.target.value
                            setScanDepthDrafts((prev) => ({ ...prev, [trig.id]: raw }))
                            if (raw.trim() === '') return
                            const parsed = Number(raw)
                            if (Number.isFinite(parsed)) {
                              updateTrigger(trig.id, {
                                scanDepth: Math.max(1, Math.min(30, Math.round(parsed)))
                              })
                            }
                          }}
                          onBlur={() => {
                            const raw = scanDepthDrafts[trig.id]
                            setScanDepthDrafts((prev) => {
                              const next = { ...prev }
                              delete next[trig.id]
                              return next
                            })
                            if (raw !== undefined) {
                              const parsed = Number(raw)
                              const nextScan =
                                raw.trim() !== '' && Number.isFinite(parsed)
                                  ? Math.max(1, Math.min(30, Math.round(parsed)))
                                  : 4
                              if (nextScan !== (trig.scanDepth ?? 4)) {
                                updateTrigger(trig.id, { scanDepth: nextScan })
                              }
                            }
                          }}
                          className="h-8 w-full rounded-lg border border-zinc-200 bg-zinc-50 px-2 text-xs outline-none dark:border-zinc-700 dark:bg-zinc-800"
                        />
                      </div>

                      <div>
                        <label className="mb-1 block text-[11px] text-zinc-500">角色身份</label>
                        <select
                          value={trig.role}
                          onChange={(e) =>
                            updateTrigger(trig.id, { role: e.target.value as PromptRole })
                          }
                          className="h-8 w-full rounded-lg border border-zinc-200 bg-zinc-50 px-2 text-xs outline-none dark:border-zinc-700 dark:bg-zinc-800"
                        >
                          {ROLE_OPTIONS.map((r) => (
                            <option key={r.value} value={r.value}>
                              {r.label}
                            </option>
                          ))}
                        </select>
                      </div>

                      <div>
                        <label className="mb-1 block text-[11px] text-zinc-500">注入位置</label>
                        <select
                          value={trig.position}
                          onChange={(e) =>
                            updateTrigger(trig.id, {
                              position: e.target.value as PromptPosition,
                              depth: e.target.value === 'depth' ? (trig.depth ?? 1) : trig.depth
                            })
                          }
                          className="h-8 w-full rounded-lg border border-zinc-200 bg-zinc-50 px-2 text-xs outline-none dark:border-zinc-700 dark:bg-zinc-800"
                        >
                          {POSITION_OPTIONS.map((p) => (
                            <option key={p.value} value={p.value}>
                              {p.label}
                            </option>
                          ))}
                        </select>
                      </div>

                      {trig.position === 'depth' && (
                        <div>
                          <label className="mb-1 block text-[11px] text-zinc-500">深度</label>
                          <input
                            type="number"
                            min={0}
                            max={50}
                            value={depthDrafts[trig.id] ?? String(trig.depth ?? 1)}
                            onChange={(e) => {
                              const raw = e.target.value
                              setDepthDrafts((prev) => ({ ...prev, [trig.id]: raw }))
                              if (raw.trim() === '') return
                              const parsed = Number(raw)
                              if (Number.isFinite(parsed)) {
                                updateTrigger(trig.id, {
                                  depth: Math.max(0, Math.min(50, Math.round(parsed)))
                                })
                              }
                            }}
                            onBlur={() => {
                              const raw = depthDrafts[trig.id]
                              setDepthDrafts((prev) => {
                                const next = { ...prev }
                                delete next[trig.id]
                                return next
                              })
                              if (raw !== undefined) {
                                const parsed = Number(raw)
                                const nextDepth =
                                  raw.trim() !== '' && Number.isFinite(parsed)
                                    ? Math.max(0, Math.min(50, Math.round(parsed)))
                                    : 0
                                if (nextDepth !== (trig.depth ?? 1)) {
                                  updateTrigger(trig.id, { depth: nextDepth })
                                }
                              }
                            }}
                            className="h-8 w-full rounded-lg border border-zinc-200 bg-zinc-50 px-2 text-xs outline-none dark:border-zinc-700 dark:bg-zinc-800"
                          />
                        </div>
                      )}
                    </div>

                    {/* Folded optional advanced settings */}
                    <div>
                      <button
                        type="button"
                        onClick={() => toggleAdvanced(trig.id)}
                        className="inline-flex items-center gap-1 text-[11px] text-zinc-500 hover:text-zinc-800 dark:text-zinc-400 dark:hover:text-zinc-200"
                      >
                        {advancedOpen ? (
                          <ChevronDown className="h-3 w-3" />
                        ) : (
                          <ChevronRight className="h-3 w-3" />
                        )}
                        <span>高级选项（排除词 / 持续生效轮数）</span>
                      </button>

                      {advancedOpen && (
                        <div className={cn('mt-2 grid gap-2', compact ? 'grid-cols-1' : 'grid-cols-1 sm:grid-cols-3')}>
                          <div className={compact ? '' : 'sm:col-span-2'}>
                            <label className="mb-1 block text-[11px] text-zinc-500">
                              排除词（命中任一则跳过本规则）
                            </label>
                            <input
                              type="text"
                              value={rawExText}
                              onChange={(e) => {
                                const val = e.target.value
                                setExcludeDrafts((prev) => ({ ...prev, [trig.id]: val }))
                                const parsed = splitKeywordsInput(val)
                                updateTrigger(trig.id, {
                                  excludeKeywords: parsed.length > 0 ? parsed : undefined
                                })
                              }}
                              onBlur={() => {
                                setExcludeDrafts((prev) => {
                                  const next = { ...prev }
                                  delete next[trig.id]
                                  return next
                                })
                              }}
                              placeholder="如：回忆, 梦境"
                              className="h-8 w-full rounded-lg border border-zinc-200 bg-zinc-50 px-2.5 text-xs outline-none focus:border-amber-500 dark:border-zinc-700 dark:bg-zinc-800"
                            />
                          </div>
                          <div>
                            <label className="mb-1 block text-[11px] text-zinc-500">
                              命中后持续轮数
                            </label>
                            <input
                              type="number"
                              min={0}
                              max={20}
                              value={stickyDrafts[trig.id] ?? String(trig.stickyTurns ?? 0)}
                              onChange={(e) => {
                                const raw = e.target.value
                                setStickyDrafts((prev) => ({ ...prev, [trig.id]: raw }))
                                if (raw.trim() === '') return
                                const parsed = Number(raw)
                                if (Number.isFinite(parsed)) {
                                  const val = Math.max(0, Math.min(20, Math.round(parsed)))
                                  updateTrigger(trig.id, { stickyTurns: val > 0 ? val : undefined })
                                }
                              }}
                              onBlur={() => {
                                const raw = stickyDrafts[trig.id]
                                setStickyDrafts((prev) => {
                                  const next = { ...prev }
                                  delete next[trig.id]
                                  return next
                                })
                                if (raw !== undefined) {
                                  const parsed = Number(raw)
                                  const val =
                                    raw.trim() !== '' && Number.isFinite(parsed)
                                      ? Math.max(0, Math.min(20, Math.round(parsed)))
                                      : 0
                                  const normalized = val > 0 ? val : undefined
                                  if (normalized !== trig.stickyTurns) {
                                    updateTrigger(trig.id, { stickyTurns: normalized })
                                  }
                                }
                              }}
                              className="h-8 w-full rounded-lg border border-zinc-200 bg-zinc-50 px-2 text-xs outline-none dark:border-zinc-700 dark:bg-zinc-800"
                            />
                          </div>
                        </div>
                      )}
                    </div>

                    <div>
                      <textarea
                        rows={3}
                        value={trig.content}
                        onChange={(e) => updateTrigger(trig.id, { content: e.target.value })}
                        placeholder="命中关键词后注入的设定或指令内容..."
                        className="w-full rounded-lg border border-zinc-200 bg-zinc-50 px-2.5 py-2 text-xs leading-relaxed outline-none focus:border-amber-500 dark:border-zinc-700 dark:bg-zinc-800"
                      />
                    </div>
                  </div>
                )}
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}
