import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Check, Download, Pencil, Plus, Table2, Trash2, Undo2, X } from 'lucide-react'
import { formatSingleTableMarkdown } from '@shared/memoryTables'
import type { Conversation, MemoryTable, MemoryTableColumnType } from '@shared/types'
import { useAppStore } from '@/store/useAppStore'
import { getBridge } from '@/lib/bridge'
import { cn, uid } from '@/lib/utils'

interface MemoryTableModalProps {
  conversation: Conversation
  onClose: () => void
}

interface PendingCellPatch {
  convId: string
  tableId: string
  rowId: string
  colId: string
  value: string
}

export const MemoryTableModal: React.FC<MemoryTableModalProps> = ({ conversation, onClose }) => {
  const updateConversationMemoryTables = useAppStore((s) => s.updateConversationMemoryTables)
  const undoConversationMemoryTables = useAppStore((s) => s.undoConversationMemoryTables)
  const undoCount = useAppStore(
    (s) => s.memoryTableUndoByConv[conversation.id]?.length ?? 0
  )
  const lastUndo = useAppStore((s) => {
    const stack = s.memoryTableUndoByConv[conversation.id]
    return stack && stack.length > 0 ? stack[stack.length - 1] : undefined
  })

  const tables = conversation.memoryTables ?? []
  const [selectedId, setSelectedId] = useState<string | null>(tables[0]?.id ?? null)
  const [newColName, setNewColName] = useState('')
  const [newColType, setNewColType] = useState<MemoryTableColumnType>('text')
  const [renamingTableId, setRenamingTableId] = useState<string | null>(null)
  const [renameDraft, setRenameDraft] = useState('')
  const [cellDrafts, setCellDrafts] = useState<Record<string, string>>({})
  const [error, setError] = useState<string | null>(null)

  const draftsRef = useRef<Map<string, PendingCellPatch>>(new Map())
  const flushTimerRef = useRef<number | null>(null)

  const flushCellDrafts = useCallback(() => {
    if (flushTimerRef.current !== null) {
      clearTimeout(flushTimerRef.current)
      flushTimerRef.current = null
    }
    if (draftsRef.current.size === 0) return

    const grouped = new Map<string, PendingCellPatch[]>()
    for (const patch of draftsRef.current.values()) {
      const list = grouped.get(patch.convId) ?? []
      list.push(patch)
      grouped.set(patch.convId, list)
    }
    draftsRef.current.clear()
    setCellDrafts({})

    const store = useAppStore.getState()
    const now = Date.now()
    for (const [convId, patches] of grouped.entries()) {
      const curConv = store.conversations.find((c) => c.id === convId)
      if (!curConv?.memoryTables) continue
      const nextTables = curConv.memoryTables.map((t) => {
        const tablePatches = patches.filter((p) => p.tableId === t.id)
        if (tablePatches.length === 0) return t
        return {
          ...t,
          rows: t.rows.map((r) => {
            const rowPatches = tablePatches.filter((p) => p.rowId === r.id)
            if (rowPatches.length === 0) return r
            const nextCells = { ...r.cells }
            for (const p of rowPatches) nextCells[p.colId] = p.value
            return { ...r, cells: nextCells, updatedAt: now }
          }),
          updatedAt: now
        }
      })
      void store
        .updateConversationMemoryTables(convId, nextTables, {
          pushUndo: true,
          undoKind: 'manual',
          undoLabel: '单元格编辑'
        })
        .catch(() => {})
    }
  }, [])

  const handleClose = useCallback(() => {
    flushCellDrafts()
    onClose()
  }, [flushCellDrafts, onClose])

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') handleClose()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => {
      window.removeEventListener('keydown', onKeyDown)
      flushCellDrafts()
    }
  }, [handleClose, flushCellDrafts])

  useEffect(() => {
    setSelectedId(conversation.memoryTables?.[0]?.id ?? null)
    setRenamingTableId(null)
    setRenameDraft('')
    setError(null)
    return () => {
      flushCellDrafts()
    }
  }, [conversation.id, flushCellDrafts])

  const activeTable = useMemo(
    () => tables.find((t) => t.id === selectedId) ?? tables[0] ?? null,
    [tables, selectedId]
  )

  const save = (next: MemoryTable[], pushUndo = false, undoLabel?: string) => {
    void updateConversationMemoryTables(conversation.id, next, {
      pushUndo,
      undoKind: 'manual',
      ...(undoLabel ? { undoLabel } : {})
    }).catch((err) => {
      setError(err instanceof Error ? err.message : '保存失败')
    })
  }

  const getLatestTables = () =>
    useAppStore.getState().conversations.find((c) => c.id === conversation.id)?.memoryTables ?? tables

  const handleCellChange = (tableId: string, rowId: string, colId: string, value: string) => {
    const key = `${conversation.id}::${tableId}::${rowId}::${colId}`
    draftsRef.current.set(key, { convId: conversation.id, tableId, rowId, colId, value })
    setCellDrafts((prev) => ({ ...prev, [key]: value }))
    if (flushTimerRef.current !== null) clearTimeout(flushTimerRef.current)
    flushTimerRef.current = window.setTimeout(() => {
      flushCellDrafts()
    }, 300)
  }

  const handleAddRow = () => {
    if (!activeTable) return
    flushCellDrafts()
    const latest = getLatestTables()
    const curTable = latest.find((t) => t.id === activeTable.id)
    if (!curTable) return
    const cells: Record<string, string> = {}
    for (const c of curTable.columns) cells[c.id] = ''
    const next = latest.map((t) =>
      t.id === curTable.id
        ? { ...t, rows: [...t.rows, { id: uid(), cells, updatedAt: Date.now() }], updatedAt: Date.now() }
        : t
    )
    save(next, true, '新增行')
  }

  const handleDeleteRow = (rowId: string) => {
    if (!activeTable) return
    flushCellDrafts()
    const latest = getLatestTables()
    const next = latest.map((t) =>
      t.id === activeTable.id
        ? { ...t, rows: t.rows.filter((r) => r.id !== rowId), updatedAt: Date.now() }
        : t
    )
    save(next, true, '删除行')
  }

  const handleAddColumn = () => {
    if (!activeTable || !newColName.trim()) return
    flushCellDrafts()
    const latest = getLatestTables()
    const next = latest.map((t) =>
      t.id === activeTable.id
        ? {
            ...t,
            columns: [
              ...t.columns,
              { id: uid(), name: newColName.trim().slice(0, 20), type: newColType }
            ],
            updatedAt: Date.now()
          }
        : t
    )
    save(next, true, '新增列')
    setNewColName('')
    setNewColType('text')
  }

  const handleRemoveColumn = (colId: string, colName: string) => {
    if (!activeTable || activeTable.columns.length <= 1) return
    if (!window.confirm(`确定删除列「${colName}」及其所有单元格数据吗？`)) return
    flushCellDrafts()
    const latest = getLatestTables()
    const next = latest.map((t) =>
      t.id === activeTable.id
        ? {
            ...t,
            columns: t.columns.filter((c) => c.id !== colId),
            rows: t.rows.map((r) => {
              const cells = { ...r.cells }
              delete cells[colId]
              return { ...r, cells }
            }),
            updatedAt: Date.now()
          }
        : t
    )
    save(next, true, '删除列')
  }

  const handleCommitRename = () => {
    if (!renamingTableId) return
    const nextName = renameDraft.trim().slice(0, 40)
    const targetId = renamingTableId
    setRenamingTableId(null)
    if (!nextName) return
    flushCellDrafts()
    const latest = getLatestTables()
    const next = latest.map((t) =>
      t.id === targetId ? { ...t, name: nextName, updatedAt: Date.now() } : t
    )
    save(next, true, '重命名表')
  }

  const handleExportMd = async () => {
    flushCellDrafts()
    const latest = getLatestTables()
    const target = latest.find((t) => t.id === activeTable?.id) ?? latest[0]
    if (!target) return
    const md = formatSingleTableMarkdown(target)
    if (!md) return
    try {
      const safeName = target.name.replace(/[\\/:*?"<>|]/g, '_').slice(0, 30) || 'table'
      await getBridge().exportTextFile(`chatone-${safeName}.md`, md, 'text/markdown')
    } catch {
      setError('导出 Markdown 失败')
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-2 sm:p-4 backdrop-blur-xs"
      onClick={handleClose}
    >
      <div
        className="flex max-h-[90vh] w-full max-w-5xl flex-col overflow-hidden rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex flex-wrap items-start justify-between gap-2 border-b border-[var(--border-subtle)] px-4 sm:px-5 py-3">
          <div className="flex items-center gap-2 min-w-0 flex-1 basis-[200px]">
            <Table2 className="h-4 w-4 shrink-0 text-teal-600 dark:text-teal-400" />
            <div className="min-w-0">
              <div className="truncate text-sm font-semibold text-[var(--text-primary)]">
                记忆表大表视图 · {conversation.title}
              </div>
              <div className="text-[11px] text-[var(--text-muted)]">
                直接点击单元格即可编辑，停止输入后自动保存并随对话同步备份
              </div>
            </div>
          </div>

          <div className="flex shrink-0 flex-wrap items-center gap-1.5">
            {undoCount > 0 && (
              <button
                type="button"
                onClick={() => {
                  flushCellDrafts()
                  void undoConversationMemoryTables(conversation.id).catch((err) => {
                    setError(err instanceof Error ? err.message : '撤销失败')
                  })
                }}
                title={
                  lastUndo?.kind === 'ai'
                    ? '撤回上次 AI 批量更新'
                    : `撤销${lastUndo?.label || '上次变更'}（共 ${undoCount} 步）`
                }
                className="inline-flex min-h-7 items-center gap-1 rounded-lg border border-[var(--border-subtle)] px-2.5 py-1 text-[11px] text-amber-700 hover:bg-amber-500/10 dark:text-amber-300"
              >
                <Undo2 className="h-3.5 w-3.5" />
                {lastUndo?.kind === 'ai' ? '撤回AI更新' : `撤销 (${undoCount})`}
              </button>
            )}
            {activeTable && activeTable.rows.length > 0 && (
              <button
                type="button"
                onClick={() => void handleExportMd()}
                className="inline-flex min-h-7 items-center gap-1 rounded-lg border border-[var(--border-subtle)] px-2.5 py-1 text-[11px] text-[var(--text-secondary)] hover:bg-[var(--bg-muted)]"
              >
                <Download className="h-3.5 w-3.5" />
                导出 MD
              </button>
            )}
            <button
              type="button"
              onClick={handleClose}
              className="inline-flex min-w-7 min-h-7 items-center justify-center rounded-lg p-1.5 text-zinc-400 hover:bg-zinc-100 hover:text-zinc-700 dark:hover:bg-white/[0.08] dark:hover:text-zinc-200"
              title="关闭 (Esc)"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {error && (
          <div className="flex items-center justify-between gap-2 border-b border-rose-300/60 bg-rose-50/70 px-4 py-1.5 text-[11px] text-rose-700 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-300">
            <span>{error}</span>
            <button type="button" onClick={() => setError(null)} className="min-w-7 min-h-7 inline-flex items-center justify-center">
              <X className="h-3 w-3" />
            </button>
          </div>
        )}

        {/* Tabs */}
        {tables.length > 0 && (
          <div className="flex items-center gap-1.5 overflow-x-auto border-b border-[var(--border-subtle)] px-4 sm:px-5 py-2">
            {tables.map((t) => (
              <button
                key={t.id}
                type="button"
                onClick={() => {
                  flushCellDrafts()
                  setRenamingTableId(null)
                  setSelectedId(t.id)
                }}
                className={cn(
                  'shrink-0 whitespace-nowrap rounded-lg px-3 py-1.5 text-xs font-medium transition-colors',
                  activeTable?.id === t.id
                    ? 'bg-teal-600/12 text-teal-800 dark:bg-teal-400/15 dark:text-teal-200'
                    : 'text-[var(--text-secondary)] hover:bg-[var(--bg-muted)]'
                )}
              >
                {t.name} ({t.rows.length})
              </button>
            ))}
          </div>
        )}

        {/* Spreadsheet Body */}
        <div className="flex-1 overflow-auto p-3 sm:p-5">
          {!activeTable ? (
            <div className="rounded-xl border border-dashed border-[var(--border-subtle)] py-12 text-center text-xs text-[var(--text-muted)]">
              当前对话还没有记忆表，请在右侧「记忆库 → 记忆表」中选择模板创建。
            </div>
          ) : (
            <div className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={handleAddRow}
                    className="chatone-btn-primary inline-flex min-h-8 items-center gap-1 rounded-lg px-3 py-1.5 text-xs font-medium"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    新增一行
                  </button>

                  {renamingTableId === activeTable.id ? (
                    <div className="flex items-center gap-1">
                      <input
                        autoFocus
                        type="text"
                        value={renameDraft}
                        onChange={(e) => setRenameDraft(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.nativeEvent.isComposing || e.keyCode === 229) return
                          if (e.key === 'Enter') {
                            e.preventDefault()
                            handleCommitRename()
                          } else if (e.key === 'Escape') {
                            e.stopPropagation()
                            setRenamingTableId(null)
                          }
                        }}
                        onBlur={handleCommitRename}
                        className="h-8 w-36 rounded-lg border border-teal-600 bg-[var(--bg-surface)] px-2 text-xs outline-none"
                      />
                      <button
                        type="button"
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={handleCommitRename}
                        className="inline-flex min-w-7 min-h-7 items-center justify-center rounded-lg text-emerald-600 hover:bg-emerald-500/10"
                        title="保存表名"
                      >
                        <Check className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      onClick={() => {
                        setRenamingTableId(activeTable.id)
                        setRenameDraft(activeTable.name)
                      }}
                      className="inline-flex min-h-8 items-center gap-1 rounded-lg border border-[var(--border-subtle)] px-2.5 py-1 text-xs text-[var(--text-secondary)] hover:bg-[var(--bg-muted)]"
                      title="重命名当前表"
                    >
                      <Pencil className="h-3 w-3" />
                      重命名表
                    </button>
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-1.5">
                  <input
                    type="text"
                    value={newColName}
                    onChange={(e) => setNewColName(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.nativeEvent.isComposing || e.keyCode === 229) return
                      if (e.key === 'Enter') {
                        e.preventDefault()
                        handleAddColumn()
                      }
                    }}
                    placeholder="添加新列名..."
                    className="h-8 w-36 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-muted)]/50 px-2.5 text-xs outline-none focus:border-teal-600"
                  />
                  <select
                    value={newColType}
                    onChange={(e) => setNewColType(e.target.value as MemoryTableColumnType)}
                    className="h-8 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-muted)]/50 px-2 text-xs outline-none"
                  >
                    <option value="text">文本</option>
                    <option value="number">数值</option>
                  </select>
                  <button
                    type="button"
                    disabled={!newColName.trim()}
                    onClick={handleAddColumn}
                    className="h-8 rounded-lg border border-[var(--border-subtle)] px-2.5 text-xs font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-muted)] disabled:opacity-40"
                  >
                    + 加列
                  </button>
                </div>
              </div>

              <div className="overflow-x-auto rounded-xl border border-[var(--border-subtle)]">
                <table className="w-full border-collapse text-left text-xs">
                  <thead>
                    <tr className="border-b border-[var(--border-subtle)] bg-[var(--bg-muted)]/55">
                      <th className="w-10 px-3 py-2 text-center font-mono text-[11px] text-[var(--text-muted)]">
                        #
                      </th>
                      {activeTable.columns.map((col) => (
                        <th
                          key={col.id}
                          className="min-w-[140px] border-l border-[var(--border-subtle)] px-3 py-2 font-semibold text-[var(--text-primary)]"
                        >
                          <div className="flex items-center justify-between gap-1.5">
                            <span className="truncate">
                              {col.name}
                              {col.type === 'number' && (
                                <span className="ml-1 rounded bg-teal-600/10 px-1 py-0.5 text-[9px] font-normal text-teal-700 dark:text-teal-300">
                                  数值
                                </span>
                              )}
                            </span>
                            {activeTable.columns.length > 1 && (
                              <button
                                type="button"
                                onClick={() => handleRemoveColumn(col.id, col.name)}
                                className="inline-flex min-w-7 min-h-7 shrink-0 items-center justify-center rounded text-zinc-400 hover:bg-rose-50 hover:text-rose-600 dark:hover:bg-rose-500/15"
                                title={`删除列「${col.name}」`}
                              >
                                <X className="h-3 w-3" />
                              </button>
                            )}
                          </div>
                        </th>
                      ))}
                      <th className="w-12 border-l border-[var(--border-subtle)] px-2 py-2 text-center text-[var(--text-muted)]">
                        删
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {activeTable.rows.length === 0 ? (
                      <tr>
                        <td
                          colSpan={activeTable.columns.length + 2}
                          className="px-4 py-10 text-center text-[var(--text-muted)]"
                        >
                          暂无数据行，点击左上角「新增一行」开始记录。
                        </td>
                      </tr>
                    ) : (
                      activeTable.rows.map((row, idx) => (
                        <tr
                          key={row.id}
                          className="border-b border-[var(--border-subtle)] last:border-b-0 hover:bg-[var(--bg-muted)]/20"
                        >
                          <td className="px-3 py-1.5 text-center font-mono text-[11px] text-[var(--text-muted)]">
                            {idx + 1}
                          </td>
                          {activeTable.columns.map((col) => {
                            const draftKey = `${conversation.id}::${activeTable.id}::${row.id}::${col.id}`
                            const cellVal =
                              draftKey in cellDrafts
                                ? cellDrafts[draftKey]
                                : (row.cells[col.id] ?? '')
                            return (
                              <td
                                key={col.id}
                                className="border-l border-[var(--border-subtle)] p-0"
                              >
                                <input
                                  type="text"
                                  inputMode={col.type === 'number' ? 'decimal' : 'text'}
                                  value={cellVal}
                                  onChange={(e) =>
                                    handleCellChange(activeTable.id, row.id, col.id, e.target.value)
                                  }
                                  onBlur={flushCellDrafts}
                                  className="h-9 w-full bg-transparent px-3 text-xs outline-none focus:bg-teal-600/[0.06]"
                                />
                              </td>
                            )
                          })}
                          <td className="border-l border-[var(--border-subtle)] px-2 py-1.5 text-center">
                            <button
                              type="button"
                              onClick={() => handleDeleteRow(row.id)}
                              className="inline-flex min-w-7 min-h-7 items-center justify-center rounded p-1 text-zinc-400 hover:bg-rose-50 hover:text-rose-600 dark:hover:bg-rose-500/15"
                              title="删除行"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
