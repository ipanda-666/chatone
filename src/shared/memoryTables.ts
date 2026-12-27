import type {
  ChatMessage,
  MemoryTable,
  MemoryTableColumn,
  MemoryTableColumnType,
  MemoryTableRow
} from './types'

export type MemoryTableTemplateId = 'story' | 'character' | 'project'

export interface MemoryTableTemplate {
  id: MemoryTableTemplateId
  name: string
  description: string
  tables: Array<{
    name: string
    description: string
    columns: Array<{ name: string; type?: MemoryTableColumnType }>
  }>
}

export const MEMORY_TABLE_TEMPLATES: MemoryTableTemplate[] = [
  {
    id: 'story',
    name: '剧情通用',
    description: '记录关键事件与重要信息，适合长篇创作与叙事对话',
    tables: [
      {
        name: '事件记录',
        description: '按顺序记录已发生的重要事件或剧情转折',
        columns: [
          { name: '时间', type: 'text' },
          { name: '事件', type: 'text' },
          { name: '备注', type: 'text' }
        ]
      },
      {
        name: '关键信息',
        description: '跟踪需要持续记住的线索、设定与当前状态',
        columns: [
          { name: '名称', type: 'text' },
          { name: '当前状态', type: 'text' },
          { name: '说明', type: 'text' }
        ]
      }
    ]
  },
  {
    id: 'character',
    name: '角色互动',
    description: '跟踪在场角色位置、状态、好感数值与物品约定',
    tables: [
      {
        name: '角色状态',
        description: '维护每个主要角色的当前处境与关系变化',
        columns: [
          { name: '角色', type: 'text' },
          { name: '位置', type: 'text' },
          { name: '状态', type: 'text' },
          { name: '好感', type: 'number' },
          { name: '备注', type: 'text' }
        ]
      },
      {
        name: '物品与约定',
        description: '记录关键道具数量、任务进度或双方承诺',
        columns: [
          { name: '名称', type: 'text' },
          { name: '数量/进度', type: 'text' },
          { name: '备注', type: 'text' }
        ]
      }
    ]
  },
  {
    id: 'project',
    name: '项目协作',
    description: '沉淀方案决策、待办进度与关键约束',
    tables: [
      {
        name: '决策与待办',
        description: '记录已拍板的结论、未完成事项与阻塞说明',
        columns: [
          { name: '事项', type: 'text' },
          { name: '结论/状态', type: 'text' },
          { name: '备注', type: 'text' }
        ]
      }
    ]
  }
]

export interface MemoryTableSelectionResult {
  includedTables: MemoryTable[]
  promptText: string
  injectedTableCount: number
  injectedRowCount: number
  totalEnabledTables: number
  totalRows: number
  truncatedRowCount: number
  usedChars: number
  charBudget: number
}

export type MemoryTableDiffOp =
  | {
      id: string
      kind: 'add'
      tableId: string
      tableName: string
      values: Record<string, string>
    }
  | {
      id: string
      kind: 'update'
      tableId: string
      tableName: string
      rowId: string
      rowAlias: string
      before: Record<string, string>
      values: Record<string, string>
    }
  | {
      id: string
      kind: 'delete'
      tableId: string
      tableName: string
      rowId: string
      rowAlias: string
      before: Record<string, string>
    }

export type MemoryTableAliasMap = Record<string, Record<string, string>>

const MAX_CELL_CHARS = 400
const MAX_OPS_PER_UPDATE = 30
const MAX_MESSAGES_PER_UPDATE = 20

function defaultIdGen(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID()
  }
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 9)}`
}

export function createTablesFromTemplate(
  templateId: MemoryTableTemplateId,
  idGen: () => string = defaultIdGen
): MemoryTable[] {
  const tpl = MEMORY_TABLE_TEMPLATES.find((t) => t.id === templateId)
  if (!tpl) return []
  const now = Date.now()
  return tpl.tables.map((t) => ({
    id: idGen(),
    name: t.name,
    description: t.description,
    enabled: true,
    columns: t.columns.map((c) => ({
      id: idGen(),
      name: c.name,
      type: c.type ?? 'text'
    })),
    rows: [],
    updatedAt: now
  }))
}

export function createEmptyMemoryTable(
  name = '新记忆表',
  idGen: () => string = defaultIdGen
): MemoryTable {
  const now = Date.now()
  return {
    id: idGen(),
    name: name.trim() || '新记忆表',
    description: '',
    enabled: true,
    columns: [
      { id: idGen(), name: '项目', type: 'text' },
      { id: idGen(), name: '状态', type: 'text' },
      { id: idGen(), name: '备注', type: 'text' }
    ],
    rows: [],
    updatedAt: now
  }
}

export function escapeMarkdownCell(raw: string): string {
  return String(raw ?? '')
    .replace(/\r?\n/g, ' ')
    .replace(/\|/g, '／')
    .trim()
}

export function formatSingleTableMarkdown(table: MemoryTable): string {
  if (!table.columns.length || !table.rows.length) return ''
  const headers = table.columns.map((c) => escapeMarkdownCell(c.name) || '列')
  const sep = table.columns.map(() => '---')
  const lines = [
    `### ${table.name}`,
    `| ${headers.join(' | ')} |`,
    `| ${sep.join(' | ')} |`
  ]
  for (const row of table.rows) {
    const cells = table.columns.map((c) => escapeMarkdownCell(row.cells[c.id] ?? ''))
    lines.push(`| ${cells.join(' | ')} |`)
  }
  return lines.join('\n')
}

export function formatMemoryTablesForInjection(
  tables: MemoryTable[] | undefined,
  charBudget: number
): MemoryTableSelectionResult {
  const enabled = (tables ?? []).filter((t) => t.enabled && t.columns.length > 0)
  const nonEmpty = enabled.filter((t) => t.rows.length > 0)
  const totalRows = nonEmpty.reduce((sum, t) => sum + t.rows.length, 0)
  const isUnlimited = charBudget === Infinity

  if (nonEmpty.length === 0 || (!isUnlimited && charBudget <= 0)) {
    return {
      includedTables: [],
      promptText: '',
      injectedTableCount: 0,
      injectedRowCount: 0,
      totalEnabledTables: enabled.length,
      totalRows,
      truncatedRowCount: totalRows,
      usedChars: 0,
      charBudget: isUnlimited ? 0 : Math.max(0, charBudget)
    }
  }

  const intro =
    '[本对话结构化记忆表]\n以下是当前对话维护的结构化状态表，请保持前后一致并自然衔接：'
  let remaining = charBudget
  const blocks: string[] = []
  const includedTables: MemoryTable[] = []
  let injectedRowCount = 0
  let truncatedRowCount = 0
  let usedChars = 0

  for (const table of nonEmpty) {
    const headers = table.columns.map((c) => escapeMarkdownCell(c.name) || '列')
    const sep = table.columns.map(() => '---')
    const headLines = [
      `### ${table.name}`,
      `| ${headers.join(' | ')} |`,
      `| ${sep.join(' | ')} |`
    ]
    const headText = headLines.join('\n')
    const overhead = (blocks.length > 0 ? 2 : intro.length + 1) + headText.length
    if (!isUnlimited && remaining <= overhead) {
      truncatedRowCount += table.rows.length
      continue
    }

    let tableCost = overhead
    const acceptedRows: string[] = []
    for (const row of table.rows) {
      const cells = table.columns.map((c) => escapeMarkdownCell(row.cells[c.id] ?? ''))
      const line = `| ${cells.join(' | ')} |`
      const rowCost = 1 + line.length
      if (!isUnlimited && tableCost + rowCost > remaining) {
        truncatedRowCount += 1
        continue
      }
      acceptedRows.push(line)
      tableCost += rowCost
    }

    if (acceptedRows.length > 0) {
      blocks.push([headText, ...acceptedRows].join('\n'))
      includedTables.push(table)
      injectedRowCount += acceptedRows.length
      if (!isUnlimited) remaining -= tableCost
      usedChars += tableCost
    }
  }

  const promptText = blocks.length > 0 ? `${intro}\n${blocks.join('\n\n')}` : ''
  return {
    includedTables,
    promptText,
    injectedTableCount: includedTables.length,
    injectedRowCount,
    totalEnabledTables: enabled.length,
    totalRows,
    truncatedRowCount,
    usedChars,
    charBudget: isUnlimited ? 0 : Math.max(0, charBudget)
  }
}

export function getMessagesSinceCursor(
  messages: ChatMessage[],
  cursorMsgId?: string
): ChatMessage[] {
  const nonSys = messages.filter(
    (m) =>
      (m.role === 'user' || m.role === 'assistant') &&
      Boolean(m.content?.trim()) &&
      !m.error
  )
  if (!cursorMsgId) return nonSys.slice(-MAX_MESSAGES_PER_UPDATE)
  const idx = nonSys.findIndex((m) => m.id === cursorMsgId)
  if (idx < 0) return nonSys.slice(-MAX_MESSAGES_PER_UPDATE)
  return nonSys.slice(idx + 1).slice(-MAX_MESSAGES_PER_UPDATE)
}

export function countCompletedTurnsSinceCursor(
  messages: ChatMessage[],
  cursorMsgId?: string
): number {
  const recent = getMessagesSinceCursor(messages, cursorMsgId)
  return recent.filter((m) => m.role === 'assistant').length
}

export function buildMemoryTableUpdatePrompt(
  tables: MemoryTable[],
  messages: ChatMessage[],
  cursorMsgId?: string
): { systemPrompt: string; userPrompt: string; aliasMap: MemoryTableAliasMap; latestMsgId?: string } {
  const enabledTables = tables.filter((t) => t.enabled && t.columns.length > 0)
  const newMsgs = getMessagesSinceCursor(messages, cursorMsgId)
  const latestMsgId = newMsgs.length > 0 ? newMsgs[newMsgs.length - 1].id : cursorMsgId

  const aliasMap: MemoryTableAliasMap = {}
  const tableSections: string[] = []
  for (const table of enabledTables) {
    const map: Record<string, string> = {}
    aliasMap[table.id] = map
    const colDesc = table.columns
      .map((c) => `${c.name}(${c.type === 'number' ? '数值' : '文本'})`)
      .join('、')
    const lines = [
      `表名：「${table.name}」${table.description ? ` — ${table.description}` : ''}`,
      `列名：${colDesc}`
    ]
    if (table.rows.length === 0) {
      lines.push('当前行：（空）')
    } else {
      lines.push('当前行：')
      table.rows.forEach((row, idx) => {
        const alias = `r${idx + 1}`
        map[alias] = row.id
        const kv = table.columns
          .map((c) => `${c.name}=${JSON.stringify((row.cells[c.id] ?? '').slice(0, 160))}`)
          .join(', ')
        lines.push(`  - ${alias}: { ${kv} }`)
      })
    }
    tableSections.push(lines.join('\n'))
  }

  const transcript = newMsgs
    .map((m) => `${m.role === 'user' ? '用户' : '助手'}: ${m.content.trim().slice(0, 1200)}`)
    .join('\n\n')

  const systemPrompt =
    '你是精确的结构化记忆表增量更新器。只输出合法 JSON 对象，不要任何解释或 Markdown 代码块。'

  const userPrompt = `请根据【最新对话】更新【当前记忆表】。只输出确实发生新增、变化或明确失效的差量操作；如果没有需要更新的内容，返回 {"ops":[]}。

输出格式（严格 JSON）：
{
  "ops": [
    { "op": "add", "table": "表名", "values": { "列名": "值" } },
    { "op": "update", "table": "表名", "row": "r1", "values": { "需要修改的列名": "新值" } },
    { "op": "delete", "table": "表名", "row": "r1" }
  ]
}

规则：
1. 表名和列名必须与下方定义完全一致。
2. update 和 delete 必须使用下方给定的行编号（如 r1、r2），不要编造编号。
3. 数值列请只填写纯数字（如 "75"），不要附带单位或文字说明。
4. 尽量精简，避免重复新增已有主体（已有主体请用 update 修改对应行）。

【当前记忆表】
${tableSections.join('\n\n')}

【最新对话】
${transcript || '（无新对话）'}`

  return { systemPrompt, userPrompt, aliasMap, latestMsgId }
}

function cleanCellValue(raw: unknown): string {
  if (raw === null || raw === undefined) return ''
  return String(raw).trim().slice(0, MAX_CELL_CHARS)
}

function mapColumnValues(
  table: MemoryTable,
  rawValues: unknown
): Record<string, string> {
  if (!rawValues || typeof rawValues !== 'object' || Array.isArray(rawValues)) return {}
  const src = rawValues as Record<string, unknown>
  const out: Record<string, string> = {}
  const byName = new Map<string, MemoryTableColumn>()
  const byId = new Map<string, MemoryTableColumn>()
  for (const col of table.columns) {
    byName.set(col.name.trim().toLowerCase(), col)
    byId.set(col.id, col)
  }
  for (const [k, v] of Object.entries(src)) {
    const col = byId.get(k) ?? byName.get(k.trim().toLowerCase())
    if (!col) continue
    out[col.id] = cleanCellValue(v)
  }
  return out
}

export function parseMemoryTableDiffOps(
  rawOutput: string,
  tables: MemoryTable[],
  aliasMap: MemoryTableAliasMap,
  idGen: () => string = defaultIdGen
): MemoryTableDiffOp[] {
  const cleaned = rawOutput
    .trim()
    .replace(/<think>[\s\S]*?<\/think>/gi, '')
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim()

  let parsed: unknown
  const objMatch = cleaned.match(/\{[\s\S]*\}/)
  const arrMatch = cleaned.match(/\[[\s\S]*\]/)
  const jsonText = objMatch ? objMatch[0] : arrMatch ? arrMatch[0] : cleaned
  try {
    parsed = JSON.parse(jsonText)
  } catch {
    throw new Error('模型返回的记忆表更新内容不是合法 JSON')
  }

  const rawOps = Array.isArray(parsed)
    ? parsed
    : parsed && typeof parsed === 'object' && Array.isArray((parsed as Record<string, unknown>).ops)
      ? ((parsed as Record<string, unknown>).ops as unknown[])
      : []

  const ops: MemoryTableDiffOp[] = []
  for (const item of rawOps.slice(0, MAX_OPS_PER_UPDATE)) {
    if (!item || typeof item !== 'object') continue
    const rec = item as Record<string, unknown>
    const opType = String(rec.op ?? '').trim().toLowerCase()
    const tableRef = String(rec.table ?? rec.tableName ?? '').trim()
    if (!tableRef) continue

    const table =
      tables.find((t) => t.id === tableRef) ??
      tables.find((t) => t.name.trim().toLowerCase() === tableRef.toLowerCase())
    if (!table || !table.enabled || table.columns.length === 0) continue

    if (opType === 'add' || opType === 'insert') {
      const values = mapColumnValues(table, rec.values ?? rec.cells ?? rec.row)
      if (Object.values(values).every((v) => !v)) continue
      ops.push({
        id: idGen(),
        kind: 'add',
        tableId: table.id,
        tableName: table.name,
        values
      })
    } else if (opType === 'update' || opType === 'modify') {
      const rowAlias = String(rec.row ?? rec.rowId ?? '').trim()
      const rowId = aliasMap[table.id]?.[rowAlias] ?? (table.rows.some((r) => r.id === rowAlias) ? rowAlias : '')
      const targetRow = table.rows.find((r) => r.id === rowId)
      if (!targetRow) continue

      const mapped = mapColumnValues(table, rec.values ?? rec.cells)
      const changed: Record<string, string> = {}
      const before: Record<string, string> = {}
      for (const [colId, val] of Object.entries(mapped)) {
        const prev = targetRow.cells[colId] ?? ''
        if (val !== prev) {
          changed[colId] = val
          before[colId] = prev
        }
      }
      if (Object.keys(changed).length === 0) continue

      ops.push({
        id: idGen(),
        kind: 'update',
        tableId: table.id,
        tableName: table.name,
        rowId: targetRow.id,
        rowAlias: rowAlias || targetRow.id.slice(0, 6),
        before,
        values: changed
      })
    } else if (opType === 'delete' || opType === 'remove') {
      const rowAlias = String(rec.row ?? rec.rowId ?? '').trim()
      const rowId = aliasMap[table.id]?.[rowAlias] ?? (table.rows.some((r) => r.id === rowAlias) ? rowAlias : '')
      const targetRow = table.rows.find((r) => r.id === rowId)
      if (!targetRow) continue
      ops.push({
        id: idGen(),
        kind: 'delete',
        tableId: table.id,
        tableName: table.name,
        rowId: targetRow.id,
        rowAlias: rowAlias || targetRow.id.slice(0, 6),
        before: { ...targetRow.cells }
      })
    }
  }

  return ops
}

export function applyMemoryTableDiffOps(
  tables: MemoryTable[],
  ops: MemoryTableDiffOp[],
  idGen: () => string = defaultIdGen
): MemoryTable[] {
  if (ops.length === 0) return tables
  const now = Date.now()
  const next = tables.map((t) => ({
    ...t,
    columns: t.columns.map((c) => ({ ...c })),
    rows: t.rows.map((r) => ({ ...r, cells: { ...r.cells } }))
  }))
  const byId = new Map(next.map((t) => [t.id, t]))

  for (const op of ops) {
    const table = byId.get(op.tableId)
    if (!table) continue
    if (op.kind === 'add') {
      const cells: Record<string, string> = {}
      for (const col of table.columns) {
        cells[col.id] = op.values[col.id] ?? ''
      }
      table.rows.push({
        id: idGen(),
        cells,
        updatedAt: now
      })
      table.updatedAt = now
    } else if (op.kind === 'update') {
      const row = table.rows.find((r) => r.id === op.rowId)
      if (!row) continue
      for (const [colId, val] of Object.entries(op.values)) {
        if (table.columns.some((c) => c.id === colId)) {
          row.cells[colId] = val
        }
      }
      row.updatedAt = now
      table.updatedAt = now
    } else if (op.kind === 'delete') {
      const idx = table.rows.findIndex((r) => r.id === op.rowId)
      if (idx >= 0) {
        table.rows.splice(idx, 1)
        table.updatedAt = now
      }
    }
  }

  return next
}

export function formatNumberDelta(beforeRaw: string, afterRaw: string): string | null {
  const bStr = String(beforeRaw ?? '').trim()
  const aStr = String(afterRaw ?? '').trim()
  if (!bStr || !aStr) return null
  const b = Number(bStr)
  const a = Number(aStr)
  if (!Number.isFinite(b) || !Number.isFinite(a) || a === b) return null
  const diff = Number((a - b).toFixed(2))
  return diff > 0 ? `+${diff}` : String(diff)
}

export function parseImportedMemoryTablesJson(
  rawText: string,
  idGen: () => string = defaultIdGen
): MemoryTable[] {
  const parsed = JSON.parse(rawText) as unknown
  const arr = Array.isArray(parsed)
    ? parsed
    : parsed && typeof parsed === 'object' && Array.isArray((parsed as Record<string, unknown>).tables)
      ? ((parsed as Record<string, unknown>).tables as unknown[])
      : [parsed]

  const now = Date.now()
  const out: MemoryTable[] = []
  for (const item of arr) {
    if (!item || typeof item !== 'object') continue
    const rec = item as Record<string, unknown>
    if (typeof rec.name !== 'string' || !rec.name.trim()) continue
    if (!Array.isArray(rec.columns) || rec.columns.length === 0) continue

    const colIdMap = new Map<string, string>()
    const columns: MemoryTableColumn[] = []
    for (const rawCol of rec.columns) {
      if (!rawCol || typeof rawCol !== 'object') continue
      const c = rawCol as Record<string, unknown>
      if (typeof c.name !== 'string' || !c.name.trim()) continue
      const newId = idGen()
      if (typeof c.id === 'string' && c.id) colIdMap.set(c.id, newId)
      colIdMap.set(c.name.trim(), newId)
      columns.push({
        id: newId,
        name: c.name.trim(),
        type: c.type === 'number' ? 'number' : 'text'
      })
    }
    if (columns.length === 0) continue

    const rows: MemoryTableRow[] = []
    if (Array.isArray(rec.rows)) {
      for (const rawRow of rec.rows) {
        if (!rawRow || typeof rawRow !== 'object') continue
        const r = rawRow as Record<string, unknown>
        const srcCells =
          r.cells && typeof r.cells === 'object' && !Array.isArray(r.cells)
            ? (r.cells as Record<string, unknown>)
            : r
        const cells: Record<string, string> = {}
        for (const col of columns) {
          cells[col.id] = ''
        }
        for (const [k, v] of Object.entries(srcCells)) {
          if (k === 'id' || k === 'updatedAt') continue
          const mappedColId = colIdMap.get(k)
          if (mappedColId) cells[mappedColId] = cleanCellValue(v)
        }
        rows.push({
          id: idGen(),
          cells,
          updatedAt: typeof r.updatedAt === 'number' ? r.updatedAt : now
        })
      }
    }

    out.push({
      id: idGen(),
      name: rec.name.trim().slice(0, 40),
      description: typeof rec.description === 'string' ? rec.description.trim().slice(0, 160) : '',
      enabled: rec.enabled !== false,
      columns,
      rows,
      updatedAt: typeof rec.updatedAt === 'number' ? rec.updatedAt : now
    })
  }
  return out
}
