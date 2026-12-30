import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  Check,
  ChevronDown,
  ChevronRight,
  Download,
  Loader2,
  Maximize2,
  Pencil,
  Plus,
  RefreshCw,
  Settings2,
  Sparkles,
  Table2,
  Trash2,
  Undo2,
  Upload,
  X
} from 'lucide-react'
import {
  createEmptyMemoryTable,
  createTablesFromTemplate,
  formatNumberDelta,
  formatSingleTableMarkdown,
  MEMORY_TABLE_TEMPLATES,
  parseImportedMemoryTablesJson,
  type MemoryTableDiffOp,
  type MemoryTableTemplateId
} from '@shared/memoryTables'
import type { Conversation, MemoryTable, MemoryTableColumnType } from '@shared/types'
import { useAppStore } from '@/store/useAppStore'
import { getBridge } from '@/lib/bridge'
import { cn, uid } from '@/lib/utils'

interface MemoryTableTabProps {
  conversation: Conversation | null
}

function summarizeRowPreview(table: MemoryTable, cells: Record<string, string>): string {
  const firstVal = table.columns
    .map((c) => (cells[c.id] ?? '').trim())
    .find(Boolean)
  return firstVal ? firstVal.slice(0, 32) : '（空行）'
}

interface PendingCellPatch {
  convId: string
  tableId: string
  rowId: string
  colId: string
  value: string
}

export const MemoryTableTab: React.FC<MemoryTableTabProps> = ({ conversation }) => {
  const settings = useAppStore((s) => s.settings)
  const providers = useAppStore((s) => s.providers)
  const updateSettings = useAppStore((s) => s.updateSettings)
  const updateConversationMemoryTables = useAppStore((s) => s.updateConversationMemoryTables)
  const undoConversationMemoryTables = useAppStore((s) => s.undoConversationMemoryTables)
  const generateMemoryTableDiffOps = useAppStore((s) => s.generateMemoryTableDiffOps)
  const applyMemoryTableOps = useAppStore((s) => s.applyMemoryTableOps)
  const setMemoryTableModalOpen = useAppStore((s) => s.setMemoryTableModalOpen)
  const undoCount = useAppStore((s) =>
    conversation ? (s.memoryTableUndoByConv[conversation.id]?.length ?? 0) : 0
  )
  const lastUndo = useAppStore((s) => {
    if (!conversation) return undefined
    const stack = s.memoryTableUndoByConv[conversation.id]
    return stack && stack.length > 0 ? stack[stack.length - 1] : undefined
  })
  const bgStatus = useAppStore((s) =>
    conversation ? s.memoryTableStatusByConv[conversation.id] : undefined
  )

  const convId = conversation?.id ?? null
  const [selectedTableId, setSelectedTableId] = useState<string | null>(null)
  const [editingRowId, setEditingRowId] = useState<string | null>(null)
  const [renamingTableId, setRenamingTableId] = useState<string | null>(null)
  const [renameDraft, setRenameDraft] = useState('')
  const [colEditorOpen, setColEditorOpen] = useState(false)
  const [newColName, setNewColName] = useState('')
  const [newColType, setNewColType] = useState<MemoryTableColumnType>('text')
  const [autoPanelOpen, setAutoPanelOpen] = useState(false)
  const [updating, setUpdating] = useState(false)
  const [pendingOps, setPendingOps] = useState<MemoryTableDiffOp[]>([])
  const [pendingCursorMsgId, setPendingCursorMsgId] = useState<string | undefined>(undefined)
  const [pendingBatchInfo, setPendingBatchInfo] = useState<{
    hasMore: boolean
    remainingCount: number
  } | null>(null)
  const [selectedOpIds, setSelectedOpIds] = useState<Record<string, boolean>>({})
  const [cellDrafts, setCellDrafts] = useState<Record<string, string>>({})
  const [notice, setNotice] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const fileInputRef = useRef<HTMLInputElement | null>(null)
  const activeConvIdRef = useRef<string | null>(convId)
  const reqSeqRef = useRef(0)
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
    for (const [targetConvId, patches] of grouped.entries()) {
      const curConv = store.conversations.find((c) => c.id === targetConvId)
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
        .updateConversationMemoryTables(targetConvId, nextTables, {
          pushUndo: true,
          undoKind: 'manual',
          undoLabel: '单元格编辑'
        })
        .catch(() => {})
    }
  }, [])

  useEffect(() => {
    activeConvIdRef.current = convId
    reqSeqRef.current += 1
    setPendingOps([])
    setPendingCursorMsgId(undefined)
    setPendingBatchInfo(null)
    setSelectedOpIds({})
    setUpdating(false)
    setEditingRowId(null)
    setRenamingTableId(null)
    setRenameDraft('')
    setSelectedTableId(null)
    setNotice(null)
    setError(null)
    return () => {
      flushCellDrafts()
    }
  }, [convId, flushCellDrafts])

  useEffect(() => {
    return () => {
      flushCellDrafts()
    }
  }, [flushCellDrafts])

  const tables = conversation?.memoryTables ?? []
  const activeTable = useMemo(() => {
    if (tables.length === 0) return null
    return tables.find((t) => t.id === selectedTableId) ?? tables[0]
  }, [tables, selectedTableId])

  const modelChoices = useMemo(() => {
    const list: Array<{ value: string; label: string; providerId: string; modelId: string }> = []
    for (const p of providers) {
      if (!p.enabled) continue
      for (const m of p.models) {
        list.push({
          value: `${p.id}::${m.id}`,
          label: `${p.name} / ${m.name || m.id}`,
          providerId: p.id,
          modelId: m.id
        })
      }
    }
    return list
  }, [providers])

  if (!conversation) {
    return (
      <div className="rounded-xl border border-dashed border-[var(--border-subtle)] px-4 py-8 text-center text-xs text-[var(--text-muted)]">
        请先选择或新建一个对话来使用记忆表。
      </div>
    )
  }

  const getLatestTables = () =>
    useAppStore.getState().conversations.find((c) => c.id === conversation.id)?.memoryTables ?? tables

  const saveTables = async (next: MemoryTable[], pushUndo = false, undoLabel?: string) => {
    try {
      await updateConversationMemoryTables(conversation.id, next, {
        pushUndo,
        undoKind: 'manual',
        ...(undoLabel ? { undoLabel } : {})
      })
    } catch (err) {
      setError(err instanceof Error ? err.message : '保存记忆表失败')
    }
  }

  const handleApplyTemplate = async (tplId: MemoryTableTemplateId) => {
    flushCellDrafts()
    const created = createTablesFromTemplate(tplId, uid)
    const latest = getLatestTables()
    await saveTables([...latest, ...created], latest.length > 0, '应用模板')
    if (created[0]) setSelectedTableId(created[0].id)
    setNotice(`已添加「${MEMORY_TABLE_TEMPLATES.find((t) => t.id === tplId)?.name ?? ''}」模板（${created.length} 张表）`)
    setError(null)
  }

  const handleCreateEmpty = async () => {
    flushCellDrafts()
    const latest = getLatestTables()
    const nextTable = createEmptyMemoryTable(`记忆表 ${latest.length + 1}`, uid)
    await saveTables([...latest, nextTable], latest.length > 0, '新建表')
    setSelectedTableId(nextTable.id)
    setColEditorOpen(true)
    setNotice('已新建空白记忆表')
    setError(null)
  }

  const handleCommitRename = async () => {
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
    await saveTables(next, true, '重命名表')
    setNotice(`已重命名为「${nextName}」`)
  }

  const handleDeleteTable = async (tableId: string, tableName: string) => {
    if (!window.confirm(`确定删除记忆表「${tableName}」吗？（删除后仍可点击撤销恢复）`)) return
    flushCellDrafts()
    const latest = getLatestTables()
    const next = latest.filter((t) => t.id !== tableId)
    await saveTables(next, true, '删除表')
    if (selectedTableId === tableId) setSelectedTableId(next[0]?.id ?? null)
    setNotice('已删除记忆表（可点击撤销恢复）')
  }

  const handleToggleTableEnabled = async (tableId: string) => {
    flushCellDrafts()
    const latest = getLatestTables()
    const next = latest.map((t) =>
      t.id === tableId ? { ...t, enabled: !t.enabled, updatedAt: Date.now() } : t
    )
    await saveTables(next, false)
  }

  const handleAddRow = async (table: MemoryTable) => {
    flushCellDrafts()
    const latest = getLatestTables()
    const curTable = latest.find((t) => t.id === table.id)
    if (!curTable) return
    const newRowId = uid()
    const cells: Record<string, string> = {}
    for (const c of curTable.columns) cells[c.id] = ''
    const next = latest.map((t) =>
      t.id === curTable.id
        ? {
            ...t,
            rows: [...t.rows, { id: newRowId, cells, updatedAt: Date.now() }],
            updatedAt: Date.now()
          }
        : t
    )
    await saveTables(next, true, '新增行')
    setEditingRowId(newRowId)
  }

  const handleUpdateCell = (tableId: string, rowId: string, colId: string, val: string) => {
    const key = `${conversation.id}::${tableId}::${rowId}::${colId}`
    draftsRef.current.set(key, { convId: conversation.id, tableId, rowId, colId, value: val })
    setCellDrafts((prev) => ({ ...prev, [key]: val }))
    if (flushTimerRef.current !== null) clearTimeout(flushTimerRef.current)
    flushTimerRef.current = window.setTimeout(() => {
      flushCellDrafts()
    }, 300)
  }

  const handleDeleteRow = async (tableId: string, rowId: string) => {
    flushCellDrafts()
    const latest = getLatestTables()
    const next = latest.map((t) =>
      t.id === tableId
        ? { ...t, rows: t.rows.filter((r) => r.id !== rowId), updatedAt: Date.now() }
        : t
    )
    await saveTables(next, true, '删除行')
    if (editingRowId === rowId) setEditingRowId(null)
  }

  const handleClearRows = async (tableId: string, tableName: string) => {
    if (!window.confirm(`确定清空「${tableName}」的所有数据行吗？（可点击撤销恢复）`)) return
    flushCellDrafts()
    const latest = getLatestTables()
    const next = latest.map((t) =>
      t.id === tableId ? { ...t, rows: [], updatedAt: Date.now() } : t
    )
    await saveTables(next, true, '清空表')
    setNotice('已清空当前表格数据（可点击撤销恢复）')
  }

  const handleAddColumn = async (tableId: string) => {
    const name = newColName.trim()
    if (!name) return
    flushCellDrafts()
    const latest = getLatestTables()
    const next = latest.map((t) =>
      t.id === tableId
        ? {
            ...t,
            columns: [...t.columns, { id: uid(), name: name.slice(0, 20), type: newColType }],
            updatedAt: Date.now()
          }
        : t
    )
    await saveTables(next, true, '新增列')
    setNewColName('')
    setNewColType('text')
  }

  const handleRemoveColumn = async (tableId: string, colId: string, colName: string) => {
    flushCellDrafts()
    const latest = getLatestTables()
    const target = latest.find((t) => t.id === tableId)
    if (!target || target.columns.length <= 1) return
    if (!window.confirm(`确定删除列「${colName}」及其数据吗？`)) return
    const next = latest.map((t) =>
      t.id === tableId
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
    await saveTables(next, true, '删除列')
  }

  const handleAiUpdate = async (fullRescan = false) => {
    if (updating || bgStatus?.busy) return
    flushCellDrafts()
    const reqConvId = conversation.id
    const seq = ++reqSeqRef.current
    setUpdating(true)
    setError(null)
    setNotice(null)
    setPendingBatchInfo(null)
    try {
      const { ops, latestMsgId, hasMore, remainingCount } = await generateMemoryTableDiffOps(
        reqConvId,
        { fullRescan }
      )
      if (activeConvIdRef.current !== reqConvId || reqSeqRef.current !== seq) return

      if (ops.length === 0) {
        if (latestMsgId) {
          // Read latest tables from store so edits made during AI analysis are never overwritten
          const curTables = useAppStore
            .getState()
            .conversations.find((c) => c.id === reqConvId)?.memoryTables
          if (curTables) {
            await updateConversationMemoryTables(reqConvId, curTables, {
              pushUndo: false,
              nextCursorMsgId: latestMsgId
            })
          }
        }
        setPendingBatchInfo(hasMore ? { hasMore, remainingCount } : null)
        setNotice(
          hasMore
            ? `本批 20 条无变更，尚有 ${remainingCount} 条待分析，可再次点击「AI 更新表格」继续`
            : '没有检测到需要更新的表格变更'
        )
        return
      }
      setPendingOps(ops)
      setPendingCursorMsgId(latestMsgId)
      setPendingBatchInfo(hasMore ? { hasMore, remainingCount } : null)
      const sel: Record<string, boolean> = {}
      for (const op of ops) sel[op.id] = true
      setSelectedOpIds(sel)
      setNotice(`发现 ${ops.length} 项变更建议，请勾选确认后写入`)
    } catch (err) {
      if (activeConvIdRef.current !== reqConvId || reqSeqRef.current !== seq) return
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      if (activeConvIdRef.current === reqConvId && reqSeqRef.current === seq) {
        setUpdating(false)
      }
    }
  }

  const handleConfirmOps = async () => {
    flushCellDrafts()
    const reqConvId = conversation.id
    const chosen = pendingOps.filter((op) => selectedOpIds[op.id])
    const remainingInfo = pendingBatchInfo
    if (chosen.length === 0) {
      setPendingOps([])
      setPendingCursorMsgId(undefined)
      setPendingBatchInfo(null)
      return
    }
    try {
      await applyMemoryTableOps(reqConvId, chosen, pendingCursorMsgId)
      if (activeConvIdRef.current !== reqConvId) return
      setPendingOps([])
      setPendingCursorMsgId(undefined)
      setSelectedOpIds({})
      setNotice(
        remainingInfo?.hasMore
          ? `已应用 ${chosen.length} 项变更；还有 ${remainingInfo.remainingCount} 条消息待更新，可再次点击继续分析`
          : `已应用 ${chosen.length} 项表格变更（可随时撤回）`
      )
    } catch (err) {
      if (activeConvIdRef.current !== reqConvId) return
      setError(err instanceof Error ? err.message : '应用变更失败')
    }
  }

  const handleExportJson = async () => {
    flushCellDrafts()
    try {
      const latest = getLatestTables()
      const safeTitle = (conversation.title || 'chat').replace(/[\\/:*?"<>|]/g, '_').slice(0, 30)
      const res = await getBridge().exportTextFile(
        `chatone-tables-${safeTitle}.json`,
        JSON.stringify({ tables: latest }, null, 2),
        'application/json'
      )
      if (res.saved) setNotice('已导出记忆表 JSON')
    } catch {
      setError('导出失败')
    }
  }

  const handleExportMarkdown = async () => {
    flushCellDrafts()
    try {
      const latest = getLatestTables()
      const md = latest
        .map(formatSingleTableMarkdown)
        .filter(Boolean)
        .join('\n\n')
      if (!md) {
        setNotice('当前表格均为空，无需导出')
        return
      }
      const safeTitle = (conversation.title || 'chat').replace(/[\\/:*?"<>|]/g, '_').slice(0, 30)
      const res = await getBridge().exportTextFile(
        `chatone-tables-${safeTitle}.md`,
        md,
        'text/markdown'
      )
      if (res.saved) setNotice('已导出 Markdown 表格')
    } catch {
      setError('导出失败')
    }
  }

  const handleImportFile = async (file: File) => {
    flushCellDrafts()
    const reqConvId = conversation.id
    try {
      const text = await file.text()
      if (activeConvIdRef.current !== reqConvId) return
      const imported = parseImportedMemoryTablesJson(text, uid)
      if (imported.length === 0) {
        setError('未在 JSON 中找到有效的记忆表结构')
        return
      }
      const latest = getLatestTables()
      await saveTables([...latest, ...imported], latest.length > 0, '导入表')
      setSelectedTableId(imported[0].id)
      setNotice(`已导入 ${imported.length} 张记忆表`)
      setError(null)
    } catch {
      if (activeConvIdRef.current === reqConvId) {
        setError('导入失败：JSON 格式无效')
      }
    }
  }

  const selectedModelValue =
    settings.memoryTableProviderId && settings.memoryTableModelId
      ? `${settings.memoryTableProviderId}::${settings.memoryTableModelId}`
      : ''

  const selectedOpCount = pendingOps.filter((op) => selectedOpIds[op.id]).length

  return (
    <div className="space-y-3 text-xs">
      {/* Hidden import file input */}
      <input
        ref={fileInputRef}
        type="file"
        accept=".json,application/json"
        className="hidden"
        onChange={(e) => {
          const f = e.target.files?.[0]
          if (f) void handleImportFile(f)
          e.target.value = ''
        }}
      />

      {/* Empty State with 3 Ready Templates */}
      {tables.length === 0 ? (
        <div className="space-y-3">
          <div className="rounded-xl border border-dashed border-[var(--border-subtle)] bg-[var(--bg-muted)]/30 p-3.5 text-center space-y-1">
            <Table2 className="mx-auto h-5 w-5 text-teal-600 dark:text-teal-400" />
            <div className="font-semibold text-[var(--text-primary)]">给本对话启用轻量记忆表</div>
            <p className="text-[11px] leading-relaxed text-[var(--text-muted)]">
              按结构记录角色状态、好感数值、物品约定或项目决策，自动注入上下文且不污染正文。
            </p>
          </div>

          <div className="space-y-2">
            {MEMORY_TABLE_TEMPLATES.map((tpl) => (
              <button
                key={tpl.id}
                type="button"
                onClick={() => void handleApplyTemplate(tpl.id)}
                className="flex w-full items-start justify-between gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-3 text-left transition hover:border-teal-600/45 hover:bg-teal-600/[0.03]"
              >
                <div className="min-w-0">
                  <div className="font-semibold text-[var(--text-primary)]">{tpl.name}</div>
                  <div className="mt-0.5 text-[11px] text-[var(--text-muted)]">{tpl.description}</div>
                  <div className="mt-1 flex flex-wrap gap-1">
                    {tpl.tables.map((t) => (
                      <span
                        key={t.name}
                        className="rounded bg-[var(--bg-muted)] px-1.5 py-0.5 text-[10px] text-[var(--text-secondary)]"
                      >
                        {t.name}（{t.columns.length} 列）
                      </span>
                    ))}
                  </div>
                </div>
                <span className="shrink-0 rounded-lg bg-teal-600/12 px-2 py-1 text-[11px] font-medium text-teal-800 dark:bg-teal-400/15 dark:text-teal-200">
                  启用
                </span>
              </button>
            ))}
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => void handleCreateEmpty()}
              className="inline-flex flex-1 items-center justify-center gap-1 rounded-xl border border-[var(--border-subtle)] py-2 text-[11px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-muted)]"
            >
              <Plus className="h-3.5 w-3.5" />
              新建空白表
            </button>
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="inline-flex flex-1 items-center justify-center gap-1 rounded-xl border border-[var(--border-subtle)] py-2 text-[11px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-muted)]"
            >
              <Upload className="h-3.5 w-3.5" />
              导入 JSON
            </button>
          </div>
        </div>
      ) : (
        <>
          {/* Action Row */}
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              disabled={updating || Boolean(bgStatus?.busy) || conversation.messages.length === 0}
              onClick={() => void handleAiUpdate(false)}
              className="chatone-btn-primary inline-flex flex-1 items-center justify-center gap-1.5 whitespace-nowrap rounded-xl px-3 py-2 text-xs font-medium disabled:opacity-45"
              title="增量读取新对话（每批最多 20 条），生成变更建议并勾选确认后写入"
            >
              {updating ? (
                <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin" />
              ) : (
                <Sparkles className="h-3.5 w-3.5 shrink-0" />
              )}
              <span>{updating ? '分析中...' : bgStatus?.busy ? '后台更新中...' : 'AI 更新表格'}</span>
            </button>
            <button
              type="button"
              onClick={() => {
                flushCellDrafts()
                setMemoryTableModalOpen(true)
              }}
              className="inline-flex min-h-8 items-center gap-1 whitespace-nowrap rounded-xl border border-[var(--border-subtle)] px-2.5 py-2 text-[11px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-muted)]"
              title="打开宽屏表格视图"
            >
              <Maximize2 className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">大表</span>
            </button>
            {undoCount > 0 && (
              <button
                type="button"
                onClick={() => {
                  flushCellDrafts()
                  void undoConversationMemoryTables(conversation.id).catch((err) => {
                    setError(err instanceof Error ? err.message : '撤销失败')
                  })
                }}
                className="inline-flex min-h-8 items-center gap-1 whitespace-nowrap rounded-xl border border-[var(--border-subtle)] px-2.5 py-2 text-[11px] font-medium text-amber-700 hover:bg-amber-500/10 dark:text-amber-300"
                title={
                  lastUndo?.kind === 'ai'
                    ? '撤回本次 AI 批量更新'
                    : `撤销${lastUndo?.label || '上次变更'}（剩余 ${undoCount} 步）`
                }
              >
                <Undo2 className="h-3.5 w-3.5" />
                {lastUndo?.kind === 'ai' ? '撤回AI' : '撤销'}
              </button>
            )}
            <button
              type="button"
              onClick={() => setAutoPanelOpen((v) => !v)}
              className={cn(
                'inline-flex min-w-8 min-h-8 items-center justify-center rounded-xl border p-2 transition-colors',
                autoPanelOpen || settings.memoryTableAutoUpdate
                  ? 'border-teal-600/40 bg-teal-600/10 text-teal-700 dark:text-teal-300'
                  : 'border-[var(--border-subtle)] text-[var(--text-muted)] hover:bg-[var(--bg-muted)]'
              )}
              title="后台自动更新与导入导出设置"
            >
              <Settings2 className="h-3.5 w-3.5" />
            </button>
          </div>

          {/* Background Auto-update & IO Settings */}
          {autoPanelOpen && (
            <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-muted)]/35 p-3 space-y-2.5 text-[11px]">
              <label className="flex cursor-pointer items-center justify-between gap-2">
                <div>
                  <div className="font-medium text-[var(--text-primary)]">后台静默自动更新</div>
                  <div className="text-[10px] text-[var(--text-muted)]">
                    每满 N 轮回复后在后台增量更新，失败不打断聊天
                  </div>
                </div>
                <input
                  type="checkbox"
                  checked={Boolean(settings.memoryTableAutoUpdate)}
                  onChange={(e) =>
                    void updateSettings({ memoryTableAutoUpdate: e.target.checked })
                  }
                  className="h-4 w-4 rounded accent-teal-600"
                />
              </label>

              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="mb-1 block text-[10px] text-[var(--text-muted)]">触发间隔（轮）</label>
                  <select
                    value={settings.memoryTableUpdateInterval ?? 3}
                    onChange={(e) =>
                      void updateSettings({ memoryTableUpdateInterval: Number(e.target.value) })
                    }
                    className="h-8 w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 outline-none"
                  >
                    <option value={1}>每 1 轮</option>
                    <option value={2}>每 2 轮</option>
                    <option value={3}>每 3 轮（推荐）</option>
                    <option value={5}>每 5 轮</option>
                  </select>
                </div>
                <div>
                  <label className="mb-1 block text-[10px] text-[var(--text-muted)]">后台更新模型</label>
                  <select
                    value={selectedModelValue}
                    onChange={(e) => {
                      const val = e.target.value
                      if (!val) {
                        void updateSettings({
                          memoryTableProviderId: undefined,
                          memoryTableModelId: undefined
                        })
                        return
                      }
                      const [providerId, modelId] = val.split('::')
                      void updateSettings({
                        memoryTableProviderId: providerId,
                        memoryTableModelId: modelId
                      })
                    }}
                    className="h-8 w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 outline-none"
                  >
                    <option value="">跟随当前对话模型</option>
                    {modelChoices.map((c) => (
                      <option key={c.value} value={c.value}>
                        {c.label}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-1.5 border-t border-[var(--border-subtle)] pt-2">
                <button
                  type="button"
                  disabled={updating || Boolean(bgStatus?.busy) || conversation.messages.length === 0}
                  onClick={() => void handleAiUpdate(true)}
                  className="inline-flex items-center gap-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1 hover:bg-[var(--bg-muted)] disabled:opacity-45"
                >
                  <RefreshCw className="h-3 w-3" />
                  重扫近 20 条
                </button>
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  className="inline-flex items-center gap-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1 hover:bg-[var(--bg-muted)]"
                >
                  <Upload className="h-3 w-3" />
                  导入 JSON
                </button>
                <button
                  type="button"
                  onClick={() => void handleExportJson()}
                  className="inline-flex items-center gap-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1 hover:bg-[var(--bg-muted)]"
                >
                  <Download className="h-3 w-3" />
                  导出 JSON
                </button>
                <button
                  type="button"
                  onClick={() => void handleExportMarkdown()}
                  className="inline-flex items-center gap-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1 hover:bg-[var(--bg-muted)]"
                >
                  <Download className="h-3 w-3" />
                  Markdown
                </button>
              </div>
            </div>
          )}

          {/* Status & Notices */}
          {bgStatus?.busy && (
            <div className="flex items-center gap-1.5 rounded-xl border border-teal-500/30 bg-teal-500/[0.06] px-3 py-1.5 text-[11px] text-teal-800 dark:text-teal-200">
              <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin" />
              <span>{bgStatus.message || '后台更新记忆表中...'}</span>
            </div>
          )}
          {!bgStatus?.busy && bgStatus?.message && !notice && (
            <div className="flex items-center gap-1.5 rounded-xl border border-teal-500/25 bg-teal-500/[0.05] px-3 py-1.5 text-[11px] text-teal-800 dark:text-teal-200">
              <Check className="h-3.5 w-3.5 shrink-0" />
              <span>{bgStatus.message}</span>
            </div>
          )}
          {!bgStatus?.busy && bgStatus?.error && !error && (
            <div className="rounded-xl border border-amber-400/40 bg-amber-500/10 px-3 py-1.5 text-[11px] text-amber-800 dark:text-amber-300">
              {bgStatus.error}
            </div>
          )}
          {notice && (
            <div className="chatone-accent-pill flex items-center justify-between gap-2 rounded-xl border px-3 py-1.5 text-[11px] font-medium">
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
            <div className="flex items-center justify-between gap-2 rounded-xl border border-rose-300/60 bg-rose-50/70 px-3 py-1.5 text-[11px] text-rose-700 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-300">
              <span>{error}</span>
              <button type="button" onClick={() => setError(null)}>
                <X className="h-3 w-3" />
              </button>
            </div>
          )}

          {/* Diff Review Checklist */}
          {pendingOps.length > 0 && (
            <div className="rounded-xl border border-teal-600/40 bg-teal-600/[0.04] p-3 space-y-2 dark:border-teal-400/35">
              <div className="flex items-center justify-between gap-2">
                <span className="font-semibold text-[var(--text-primary)]">
                  请勾选要应用的表格变更
                </span>
                <button
                  type="button"
                  onClick={() => {
                    setPendingOps([])
                    setPendingCursorMsgId(undefined)
                    setPendingBatchInfo(null)
                    setSelectedOpIds({})
                  }}
                  className="text-[11px] text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                >
                  放弃
                </button>
              </div>
              {pendingBatchInfo?.hasMore && (
                <div className="rounded-lg border border-amber-400/40 bg-amber-500/10 px-2.5 py-1.5 text-[10px] text-amber-800 dark:text-amber-300">
                  本次处理 20 条，还有 {pendingBatchInfo.remainingCount} 条待更新，应用后可继续分析。
                </div>
              )}
              <div className="max-h-56 space-y-1.5 overflow-y-auto">
                {pendingOps.map((op) => {
                  const targetTable = tables.find((t) => t.id === op.tableId)
                  const checked = Boolean(selectedOpIds[op.id])
                  const badgeClass =
                    op.kind === 'add'
                      ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                      : op.kind === 'update'
                        ? 'bg-sky-500/15 text-sky-700 dark:text-sky-300'
                        : 'bg-rose-500/15 text-rose-700 dark:text-rose-300'
                  const badgeLabel = op.kind === 'add' ? '新增' : op.kind === 'update' ? '修改' : '删除'
                  return (
                    <label
                      key={op.id}
                      className="flex cursor-pointer items-start gap-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2"
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={(e) =>
                          setSelectedOpIds((prev) => ({ ...prev, [op.id]: e.target.checked }))
                        }
                        className="mt-0.5 h-3.5 w-3.5 shrink-0 rounded accent-teal-600"
                      />
                      <div className="min-w-0 flex-1 space-y-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className={cn('rounded px-1.5 py-0.5 text-[10px] font-medium', badgeClass)}>
                            {badgeLabel}
                          </span>
                          <span className="font-medium text-[var(--text-primary)]">{op.tableName}</span>
                          {op.kind !== 'add' && (
                            <span className="font-mono text-[10px] text-[var(--text-muted)]">
                              ({op.rowAlias})
                            </span>
                          )}
                        </div>
                        <div className="space-y-0.5 text-[11px] text-[var(--text-secondary)]">
                          {op.kind === 'add' &&
                            (targetTable?.columns ?? [])
                              .filter((c) => op.values[c.id])
                              .map((c) => (
                                <div key={c.id} className="break-words">
                                  <span className="text-[var(--text-muted)]">{c.name}：</span>
                                  {op.values[c.id]}
                                </div>
                              ))}
                          {op.kind === 'update' &&
                            Object.entries(op.values).map(([colId, afterVal]) => {
                              const col = targetTable?.columns.find((c) => c.id === colId)
                              const beforeVal = op.before[colId] ?? ''
                              const delta =
                                col?.type === 'number' ? formatNumberDelta(beforeVal, afterVal) : null
                              return (
                                <div key={colId} className="break-words">
                                  <span className="text-[var(--text-muted)]">{col?.name ?? colId}：</span>
                                  <span className="line-through opacity-60">{beforeVal || '空'}</span>
                                  <span className="mx-1">→</span>
                                  <span className="font-medium text-[var(--text-primary)]">{afterVal || '空'}</span>
                                  {delta && (
                                    <span
                                      className={cn(
                                        'ml-1 rounded px-1 py-0.2 font-mono text-[10px]',
                                        delta.startsWith('+')
                                          ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                                          : 'bg-rose-500/15 text-rose-700 dark:text-rose-300'
                                      )}
                                    >
                                      {delta}
                                    </span>
                                  )}
                                </div>
                              )
                            })}
                          {op.kind === 'delete' && (
                            <div className="text-[var(--text-muted)]">
                              {targetTable
                                ? summarizeRowPreview(targetTable, op.before)
                                : '删除该行'}
                            </div>
                          )}
                        </div>
                      </div>
                    </label>
                  )
                })}
              </div>
              <div className="flex justify-end">
                <button
                  type="button"
                  disabled={selectedOpCount === 0}
                  onClick={() => void handleConfirmOps()}
                  className="chatone-btn-primary rounded-lg px-3 py-1.5 text-[11px] font-medium disabled:opacity-40"
                >
                  确认应用 ({selectedOpCount})
                </button>
              </div>
            </div>
          )}

          {/* Table Selector Chips */}
          <div className="flex items-center gap-1.5 overflow-x-auto pb-0.5">
            {tables.map((t) => {
              const active = activeTable?.id === t.id
              return (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => {
                    flushCellDrafts()
                    setRenamingTableId(null)
                    setSelectedTableId(t.id)
                    setEditingRowId(null)
                  }}
                  className={cn(
                    'shrink-0 whitespace-nowrap rounded-full border px-2.5 py-1 text-[11px] font-medium transition-colors',
                    active
                      ? 'border-teal-600/50 bg-teal-600/12 text-teal-800 dark:border-teal-400/50 dark:bg-teal-400/15 dark:text-teal-200'
                      : 'border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:border-teal-600/35',
                    !t.enabled && 'opacity-55'
                  )}
                >
                  {t.name}
                  <span className="ml-1 font-mono text-[10px] opacity-75">{t.rows.length}</span>
                </button>
              )
            })}
            <button
              type="button"
              onClick={() => void handleCreateEmpty()}
              className="shrink-0 inline-flex items-center gap-0.5 whitespace-nowrap rounded-full border border-dashed border-[var(--border-subtle)] px-2.5 py-1 text-[11px] text-[var(--text-muted)] hover:border-teal-600/45 hover:text-teal-700"
              title="新建一张空白记忆表"
            >
              <Plus className="h-3 w-3" />
              新表
            </button>
          </div>

          {/* Active Table Card Editor (mobile-friendly stacked rows) */}
          {activeTable && (
            <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-3 space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                {renamingTableId === activeTable.id ? (
                  <div className="flex min-w-0 flex-1 items-center gap-1">
                    <input
                      autoFocus
                      type="text"
                      value={renameDraft}
                      onChange={(e) => setRenameDraft(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.nativeEvent.isComposing || e.keyCode === 229) return
                        if (e.key === 'Enter') {
                          e.preventDefault()
                          void handleCommitRename()
                        } else if (e.key === 'Escape') {
                          setRenamingTableId(null)
                        }
                      }}
                      onBlur={() => void handleCommitRename()}
                      className="h-7 min-w-0 flex-1 rounded-md border border-teal-600 bg-[var(--bg-surface)] px-2 text-xs outline-none"
                    />
                    <button
                      type="button"
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => void handleCommitRename()}
                      className="inline-flex min-w-7 min-h-7 shrink-0 items-center justify-center rounded text-emerald-600 hover:bg-emerald-500/10"
                      title="保存表名"
                    >
                      <Check className="h-3.5 w-3.5" />
                    </button>
                  </div>
                ) : (
                  <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-2">
                    <input
                      type="checkbox"
                      checked={activeTable.enabled}
                      onChange={() => void handleToggleTableEnabled(activeTable.id)}
                      className="h-3.5 w-3.5 rounded accent-teal-600"
                      title="勾选后该表非空内容会注入模型上下文"
                    />
                    <span className="truncate font-semibold text-[var(--text-primary)]">
                      {activeTable.name}
                    </span>
                  </label>
                )}
                <div className="flex shrink-0 items-center gap-1">
                  <button
                    type="button"
                    onClick={() => {
                      setRenamingTableId(activeTable.id)
                      setRenameDraft(activeTable.name)
                    }}
                    className="inline-flex min-w-7 min-h-7 items-center justify-center rounded-lg p-1 text-zinc-400 hover:bg-[var(--bg-muted)] hover:text-[var(--text-primary)]"
                    title="重命名表"
                  >
                    <Pencil className="h-3 w-3" />
                  </button>
                  <button
                    type="button"
                    onClick={() => setColEditorOpen((v) => !v)}
                    className="inline-flex min-h-7 items-center gap-0.5 rounded-lg border border-[var(--border-subtle)] px-2 py-0.5 text-[10px] text-[var(--text-secondary)] hover:bg-[var(--bg-muted)]"
                  >
                    {colEditorOpen ? (
                      <ChevronDown className="h-3 w-3" />
                    ) : (
                      <ChevronRight className="h-3 w-3" />
                    )}
                    列({activeTable.columns.length})
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleAddRow(activeTable)}
                    className="inline-flex min-h-7 items-center gap-0.5 rounded-lg bg-teal-600/12 px-2 py-0.5 text-[10px] font-medium text-teal-800 hover:bg-teal-600/20 dark:bg-teal-400/15 dark:text-teal-200"
                  >
                    <Plus className="h-3 w-3" />
                    加行
                  </button>
                  {activeTable.rows.length > 0 && (
                    <button
                      type="button"
                      onClick={() => void handleClearRows(activeTable.id, activeTable.name)}
                      className="min-h-7 rounded-lg px-1.5 py-0.5 text-[10px] text-[var(--text-muted)] hover:bg-[var(--bg-muted)] hover:text-amber-700"
                      title="清空本表所有行（可撤销）"
                    >
                      清空
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => void handleDeleteTable(activeTable.id, activeTable.name)}
                    className="inline-flex min-w-7 min-h-7 items-center justify-center rounded p-1 text-zinc-400 hover:bg-rose-50 hover:text-rose-600 dark:hover:bg-rose-500/15"
                    title="删除整张表"
                  >
                    <Trash2 className="h-3 w-3" />
                  </button>
                </div>
              </div>

              {colEditorOpen && (
                <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-muted)]/35 p-2 space-y-2">
                  <div className="flex flex-wrap gap-1">
                    {activeTable.columns.map((col) => (
                      <span
                        key={col.id}
                        className="inline-flex items-center gap-1 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-0.5 text-[10px]"
                      >
                        <span>{col.name}</span>
                        <span className="text-[var(--text-muted)]">
                          {col.type === 'number' ? '数' : '文'}
                        </span>
                        {activeTable.columns.length > 1 && (
                          <button
                            type="button"
                            onClick={() => void handleRemoveColumn(activeTable.id, col.id, col.name)}
                            className="inline-flex min-w-5 min-h-5 items-center justify-center text-zinc-400 hover:text-rose-600"
                            title="删除该列"
                          >
                            <X className="h-2.5 w-2.5" />
                          </button>
                        )}
                      </span>
                    ))}
                  </div>
                  <div className="flex items-center gap-1.5">
                    <input
                      type="text"
                      value={newColName}
                      onChange={(e) => setNewColName(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.nativeEvent.isComposing || e.keyCode === 229) return
                        if (e.key === 'Enter') {
                          e.preventDefault()
                          void handleAddColumn(activeTable.id)
                        }
                      }}
                      placeholder="新列名..."
                      className="h-7 min-w-0 flex-1 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 text-[11px] outline-none focus:border-teal-600"
                    />
                    <select
                      value={newColType}
                      onChange={(e) => setNewColType(e.target.value as MemoryTableColumnType)}
                      className="h-7 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1.5 text-[10px] outline-none"
                    >
                      <option value="text">文本</option>
                      <option value="number">数值</option>
                    </select>
                    <button
                      type="button"
                      disabled={!newColName.trim()}
                      onClick={() => void handleAddColumn(activeTable.id)}
                      className="chatone-btn-primary h-7 rounded-md px-2 text-[10px] font-medium disabled:opacity-40"
                    >
                      添加
                    </button>
                  </div>
                </div>
              )}

              {activeTable.rows.length === 0 ? (
                <div className="rounded-lg border border-dashed border-[var(--border-subtle)] px-3 py-5 text-center text-[11px] text-[var(--text-muted)]">
                  当前为空表（空表不占 Token）。可点击「加行」手动填写，或点击「AI 更新表格」。
                </div>
              ) : (
                <div className="space-y-1.5">
                  {activeTable.rows.map((row, idx) => {
                    const expanded = editingRowId === row.id
                    return (
                      <div
                        key={row.id}
                        className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-muted)]/20"
                      >
                        <div className="flex items-center justify-between gap-2 px-2.5 py-1.5">
                          <button
                            type="button"
                            onClick={() => setEditingRowId(expanded ? null : row.id)}
                            className="flex min-w-0 flex-1 items-center gap-1.5 text-left"
                          >
                            {expanded ? (
                              <ChevronDown className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
                            ) : (
                              <ChevronRight className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
                            )}
                            <span className="shrink-0 font-mono text-[10px] text-[var(--text-muted)]">
                              #{idx + 1}
                            </span>
                            <span className="truncate font-medium text-[var(--text-primary)]">
                              {summarizeRowPreview(activeTable, row.cells)}
                            </span>
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleDeleteRow(activeTable.id, row.id)}
                            className="inline-flex min-w-7 min-h-7 items-center justify-center rounded p-1 text-zinc-400 hover:bg-rose-50 hover:text-rose-600 dark:hover:bg-rose-500/15"
                            title="删除行"
                          >
                            <Trash2 className="h-3 w-3" />
                          </button>
                        </div>

                        {expanded && (
                          <div className="space-y-2 border-t border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2.5">
                            {activeTable.columns.map((col) => {
                              const draftKey = `${conversation.id}::${activeTable.id}::${row.id}::${col.id}`
                              const cellVal =
                                draftKey in cellDrafts
                                  ? cellDrafts[draftKey]
                                  : (row.cells[col.id] ?? '')
                              return (
                                <div key={col.id} className="space-y-0.5">
                                  <label className="block text-[10px] text-[var(--text-muted)]">
                                    {col.name}
                                    {col.type === 'number' ? '（数值）' : ''}
                                  </label>
                                  <input
                                    type="text"
                                    inputMode={col.type === 'number' ? 'decimal' : 'text'}
                                    value={cellVal}
                                    onChange={(e) =>
                                      handleUpdateCell(activeTable.id, row.id, col.id, e.target.value)
                                    }
                                    onBlur={flushCellDrafts}
                                    className="h-8 w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-muted)]/45 px-2.5 text-xs outline-none focus:border-teal-600 focus:bg-[var(--bg-surface)]"
                                  />
                                </div>
                              )
                            })}
                          </div>
                        )}
                      </div>
                    )
                  })}
                </div>
              )}
            </div>
          )}
        </>
      )}
    </div>
  )
}
