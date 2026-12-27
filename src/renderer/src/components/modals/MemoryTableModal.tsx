import React, { useEffect, useMemo, useState } from 'react'
import { Download, Plus, Table2, Trash2, Undo2, X } from 'lucide-react'
import { formatSingleTableMarkdown } from '@shared/memoryTables'
import type { Conversation, MemoryTable, MemoryTableColumnType } from '@shared/types'
import { useAppStore } from '@/store/useAppStore'
import { getBridge } from '@/lib/bridge'
import { cn, uid } from '@/lib/utils'

interface MemoryTableModalProps {
  conversation: Conversation
  onClose: () => void
}

export const MemoryTableModal: React.FC<MemoryTableModalProps> = ({ conversation, onClose }) => {
  const updateConversationMemoryTables = useAppStore((s) => s.updateConversationMemoryTables)
  const undoConversationMemoryTables = useAppStore((s) => s.undoConversationMemoryTables)
  const undoCount = useAppStore(
    (s) => s.memoryTableUndoByConv[conversation.id]?.length ?? 0
  )

  const tables = conversation.memoryTables ?? []
  const [selectedId, setSelectedId] = useState<string | null>(tables[0]?.id ?? null)
  const [newColName, setNewColName] = useState('')
  const [newColType, setNewColType] = useState<MemoryTableColumnType>('text')

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [onClose])

  const activeTable = useMemo(
    () => tables.find((t) => t.id === selectedId) ?? tables[0] ?? null,
    [tables, selectedId]
  )

  const save = (next: MemoryTable[], pushUndo = false) => {
    void updateConversationMemoryTables(conversation.id, next, { pushUndo })
  }

  const handleCellChange = (rowId: string, colId: string, value: string) => {
    if (!activeTable) return
    const next = tables.map((t) =>
      t.id === activeTable.id
        ? {
            ...t,
            rows: t.rows.map((r) =>
              r.id === rowId
                ? { ...r, cells: { ...r.cells, [colId]: value }, updatedAt: Date.now() }
                : r
            ),
            updatedAt: Date.now()
          }
        : t
    )
    save(next, false)
  }

  const handleAddRow = () => {
    if (!activeTable) return
    const cells: Record<string, string> = {}
    for (const c of activeTable.columns) cells[c.id] = ''
    const next = tables.map((t) =>
      t.id === activeTable.id
        ? { ...t, rows: [...t.rows, { id: uid(), cells, updatedAt: Date.now() }], updatedAt: Date.now() }
        : t
    )
    save(next, false)
  }

  const handleDeleteRow = (rowId: string) => {
    if (!activeTable) return
    const next = tables.map((t) =>
      t.id === activeTable.id
        ? { ...t, rows: t.rows.filter((r) => r.id !== rowId), updatedAt: Date.now() }
        : t
    )
    save(next, true)
  }

  const handleAddColumn = () => {
    if (!activeTable || !newColName.trim()) return
    const next = tables.map((t) =>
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
    save(next, false)
    setNewColName('')
    setNewColType('text')
  }

  const handleExportMd = async () => {
    if (!activeTable) return
    const md = formatSingleTableMarkdown(activeTable)
    if (!md) return
    const safeName = activeTable.name.replace(/[\\/:*?"<>|]/g, '_').slice(0, 30) || 'table'
    await getBridge().exportTextFile(`chatone-${safeName}.md`, md, 'text/markdown')
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-4 backdrop-blur-xs"
      onClick={onClose}
    >
      <div
        className="flex max-h-[86vh] w-full max-w-5xl flex-col overflow-hidden rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between gap-3 border-b border-[var(--border-subtle)] px-5 py-3.5">
          <div className="flex items-center gap-2 min-w-0">
            <Table2 className="h-4 w-4 shrink-0 text-teal-600 dark:text-teal-400" />
            <div className="min-w-0">
              <div className="truncate text-sm font-semibold text-[var(--text-primary)]">
                记忆表大表视图 · {conversation.title}
              </div>
              <div className="text-[11px] text-[var(--text-muted)]">
                直接点击单元格即可编辑，实时自动保存并随对话同步备份
              </div>
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-1.5">
            {undoCount > 0 && (
              <button
                type="button"
                onClick={() => void undoConversationMemoryTables(conversation.id)}
                className="inline-flex items-center gap-1 rounded-lg border border-[var(--border-subtle)] px-2.5 py-1 text-[11px] text-amber-700 hover:bg-amber-500/10 dark:text-amber-300"
              >
                <Undo2 className="h-3.5 w-3.5" />
                撤销 ({undoCount})
              </button>
            )}
            {activeTable && activeTable.rows.length > 0 && (
              <button
                type="button"
                onClick={() => void handleExportMd()}
                className="inline-flex items-center gap-1 rounded-lg border border-[var(--border-subtle)] px-2.5 py-1 text-[11px] text-[var(--text-secondary)] hover:bg-[var(--bg-muted)]"
              >
                <Download className="h-3.5 w-3.5" />
                导出 Markdown
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg p-1.5 text-zinc-400 hover:bg-zinc-100 hover:text-zinc-700 dark:hover:bg-white/[0.08] dark:hover:text-zinc-200"
              title="关闭"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Tabs */}
        {tables.length > 0 && (
          <div className="flex items-center gap-1.5 overflow-x-auto border-b border-[var(--border-subtle)] px-5 py-2">
            {tables.map((t) => (
              <button
                key={t.id}
                type="button"
                onClick={() => setSelectedId(t.id)}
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
        <div className="flex-1 overflow-auto p-5">
          {!activeTable ? (
            <div className="rounded-xl border border-dashed border-[var(--border-subtle)] py-12 text-center text-xs text-[var(--text-muted)]">
              当前对话还没有记忆表，请在右侧「记忆库 → 记忆表」中选择模板创建。
            </div>
          ) : (
            <div className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={handleAddRow}
                    className="chatone-btn-primary inline-flex items-center gap-1 rounded-lg px-3 py-1.5 text-xs font-medium"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    新增一行
                  </button>
                </div>

                <div className="flex items-center gap-1.5">
                  <input
                    type="text"
                    value={newColName}
                    onChange={(e) => setNewColName(e.target.value)}
                    onKeyDown={(e) => {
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
                          <span>{col.name}</span>
                          {col.type === 'number' && (
                            <span className="ml-1 rounded bg-teal-600/10 px-1 py-0.5 text-[9px] font-normal text-teal-700 dark:text-teal-300">
                              数值
                            </span>
                          )}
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
                          {activeTable.columns.map((col) => (
                            <td
                              key={col.id}
                              className="border-l border-[var(--border-subtle)] p-0"
                            >
                              <input
                                type="text"
                                inputMode={col.type === 'number' ? 'decimal' : 'text'}
                                value={row.cells[col.id] ?? ''}
                                onChange={(e) => handleCellChange(row.id, col.id, e.target.value)}
                                className="h-9 w-full bg-transparent px-3 text-xs outline-none focus:bg-teal-600/[0.06]"
                              />
                            </td>
                          ))}
                          <td className="border-l border-[var(--border-subtle)] px-2 py-1.5 text-center">
                            <button
                              type="button"
                              onClick={() => handleDeleteRow(row.id)}
                              className="rounded p-1 text-zinc-400 hover:bg-rose-50 hover:text-rose-600 dark:hover:bg-rose-500/15"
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
