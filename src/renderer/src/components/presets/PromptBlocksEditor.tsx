import { useState } from 'react'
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
                      className="rounded p-0.5 text-zinc-400 hover:bg-zinc-100 hover:text-zinc-700 disabled:opacity-30 dark:hover:bg-zinc-800"
                      title="上移"
                    >
                      <ArrowUp className="h-3 w-3" />
                    </button>
                    <button
                      type="button"
                      disabled={idx === entries.length - 1}
                      onClick={() => moveEntry(idx, 1)}
                      className="rounded p-0.5 text-zinc-400 hover:bg-zinc-100 hover:text-zinc-700 disabled:opacity-30 dark:hover:bg-zinc-800"
                      title="下移"
                    >
                      <ArrowDown className="h-3 w-3" />
                    </button>
                    <button
                      type="button"
                      onClick={() => removeEntry(entry.id)}
                      className="rounded p-0.5 text-zinc-400 hover:bg-rose-50 hover:text-rose-600 dark:hover:bg-rose-500/15"
                      title="删除条目"
                    >
                      <Trash2 className="h-3 w-3" />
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
                              value={entry.depth ?? 1}
                              onChange={(e) =>
                                updateEntry(entry.id, {
                                  depth: Math.max(0, Math.round(Number(e.target.value) || 0))
                                })
                              }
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
}

export function KeywordTriggersEditor({ triggers, onChange, compact }: TriggersEditorProps) {
  const [expandedIds, setExpandedIds] = useState<Record<string, boolean>>({})

  const toggleExpand = (id: string) => {
    setExpandedIds((prev) => ({ ...prev, [id]: !prev[id] }))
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

  const removeTrigger = (id: string) => {
    onChange(triggers.filter((t) => t.id !== id))
  }

  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-1.5 text-xs font-medium text-zinc-600 dark:text-zinc-300">
          <Zap className="h-3.5 w-3.5 text-amber-500" />
          <span>关键词自动触发 ({triggers.length})</span>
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
          {triggers.map((trig) => {
            const expanded = expandedIds[trig.id] ?? false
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
                <div className="flex items-center gap-2 px-2.5 py-2">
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
                    <span className="truncate text-xs font-medium text-zinc-800 dark:text-zinc-100">
                      {trig.name || '关键词规则'}
                    </span>
                    {trig.keywords.length > 0 && (
                      <span className="max-w-[120px] shrink-0 truncate rounded bg-amber-50 px-1.5 py-0.5 text-[10px] text-amber-700 dark:bg-amber-500/15 dark:text-amber-300">
                        {trig.keywords.slice(0, 3).join(', ')}
                        {trig.keywords.length > 3 ? ` +${trig.keywords.length - 3}` : ''}
                      </span>
                    )}
                  </button>

                  <div className="flex shrink-0 items-center gap-1">
                    <span className="whitespace-nowrap rounded bg-zinc-100 px-1.5 py-0.5 text-[10px] text-zinc-500 dark:bg-zinc-800 dark:text-zinc-400">
                      {positionBadge(trig.position, trig.depth)}
                    </span>
                    <button
                      type="button"
                      onClick={() => removeTrigger(trig.id)}
                      className="rounded p-0.5 text-zinc-400 hover:bg-rose-50 hover:text-rose-600 dark:hover:bg-rose-500/15"
                      title="删除规则"
                    >
                      <Trash2 className="h-3 w-3" />
                    </button>
                  </div>
                </div>

                {expanded && (
                  <div className="space-y-2.5 border-t border-zinc-100 p-3 text-xs dark:border-zinc-800">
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
                          value={trig.keywords.join(', ')}
                          onChange={(e) =>
                            updateTrigger(trig.id, {
                              keywords: e.target.value
                                .split(/[,，]/)
                                .map((s) => s.trim())
                                .filter(Boolean)
                            })
                          }
                          placeholder="如：数据库, SQL, /select\s+/i"
                          className="h-8 w-full rounded-lg border border-zinc-200 bg-zinc-50 px-2.5 text-xs outline-none focus:border-amber-500 dark:border-zinc-700 dark:bg-zinc-800"
                        />
                      </div>
                    </div>

                    <div className={cn('grid gap-2', compact ? 'grid-cols-2' : 'grid-cols-2 sm:grid-cols-4')}>
                      <div>
                        <label className="mb-1 block text-[11px] text-zinc-500">扫描最近消息</label>
                        <input
                          type="number"
                          min={1}
                          max={30}
                          value={trig.scanDepth ?? 4}
                          onChange={(e) =>
                            updateTrigger(trig.id, {
                              scanDepth: Math.max(1, Math.round(Number(e.target.value) || 4))
                            })
                          }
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
                            value={trig.depth ?? 1}
                            onChange={(e) =>
                              updateTrigger(trig.id, {
                                depth: Math.max(0, Math.round(Number(e.target.value) || 0))
                              })
                            }
                            className="h-8 w-full rounded-lg border border-zinc-200 bg-zinc-50 px-2 text-xs outline-none dark:border-zinc-700 dark:bg-zinc-800"
                          />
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
