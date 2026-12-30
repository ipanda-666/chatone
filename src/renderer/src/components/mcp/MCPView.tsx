import { useEffect, useState } from 'react'
import {
  AlertCircle,
  ChevronDown,
  ChevronRight,
  Edit3,
  Loader2,
  Play,
  Plug,
  Plus,
  RefreshCw,
  Server,
  Trash2,
  Unplug,
  Wrench,
  X
} from 'lucide-react'
import type { MCPServerConfig, MCPToolInfo } from '@shared/types'
import { useAppStore } from '@/store/useAppStore'
import { getBridge, isDesktopRuntime } from '@/lib/bridge'
import { cn, uid } from '@/lib/utils'

interface MCPTemplate {
  label: string
  config: Omit<MCPServerConfig, 'id'>
}

const MCP_TEMPLATES: MCPTemplate[] = [
  {
    label: 'Filesystem (本地文件)',
    config: {
      name: 'Filesystem',
      description: '读写指定本地目录的文件（请按需修改末尾目录路径）',
      transport: 'stdio',
      command: 'npx',
      args: ['-y', '@modelcontextprotocol/server-filesystem', '.'],
      enabled: true
    }
  },
  {
    label: 'Fetch (网页抓取)',
    config: {
      name: 'Fetch',
      description: '通过 uvx 抓取网页并转为 Markdown',
      transport: 'stdio',
      command: 'uvx',
      args: ['mcp-server-fetch'],
      enabled: true
    }
  },
  {
    label: 'Memory (知识图谱记忆)',
    config: {
      name: 'Memory',
      description: '持久化记忆实体与关系图谱',
      transport: 'stdio',
      command: 'npx',
      args: ['-y', '@modelcontextprotocol/server-memory'],
      enabled: true
    }
  },
  {
    label: 'Streamable HTTP 远程服务',
    config: {
      name: 'Remote MCP',
      description: '连接远程 Streamable HTTP / SSE MCP 端点',
      transport: 'streamable-http',
      url: 'http://127.0.0.1:8080/mcp',
      enabled: true
    }
  }
]

function parseCommandArgs(input: string): string[] {
  const args: string[] = []
  let current = ''
  let quote: '"' | "'" | null = null
  for (let i = 0; i < input.length; i++) {
    const ch = input[i]
    if (quote) {
      if (ch === '\\' && quote === '"' && i + 1 < input.length) {
        current += input[++i]
      } else if (ch === quote) {
        quote = null
      } else {
        current += ch
      }
    } else if (ch === '"' || ch === "'") {
      quote = ch
    } else if (/\s/.test(ch)) {
      if (current.length > 0) {
        args.push(current)
        current = ''
      }
    } else {
      current += ch
    }
  }
  if (current.length > 0) args.push(current)
  return args
}

function formatCommandArgs(args: string[]): string {
  return args
    .map((a) => (/[\s"']/.test(a) ? `"${a.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"` : a))
    .join(' ')
}

function buildDefaultArgsJson(tool: MCPToolInfo): string {
  const schema = tool.inputSchema as
    | { properties?: Record<string, { type?: string; default?: unknown }> }
    | undefined
  if (!schema?.properties) return '{}'
  const obj: Record<string, unknown> = {}
  for (const [key, prop] of Object.entries(schema.properties)) {
    if (prop.default !== undefined) obj[key] = prop.default
    else if (prop.type === 'number' || prop.type === 'integer') obj[key] = 0
    else if (prop.type === 'boolean') obj[key] = false
    else if (prop.type === 'array') obj[key] = []
    else if (prop.type === 'object') obj[key] = {}
    else obj[key] = ''
  }
  return JSON.stringify(obj, null, 2)
}

export function MCPView() {
  const mcpServers = useAppStore((s) => s.mcpServers)
  const mcpStatuses = useAppStore((s) => s.mcpStatuses)
  const upsertMCPServer = useAppStore((s) => s.upsertMCPServer)
  const deleteMCPServer = useAppStore((s) => s.deleteMCPServer)
  const connectMCPServer = useAppStore((s) => s.connectMCPServer)
  const disconnectMCPServer = useAppStore((s) => s.disconnectMCPServer)
  const refreshMCPStatuses = useAppStore((s) => s.refreshMCPStatuses)
  const isDesktop = isDesktopRuntime()

  const [connectingIds, setConnectingIds] = useState<Record<string, boolean>>({})
  const [expandedTools, setExpandedTools] = useState<Record<string, boolean>>({})
  const [viewError, setViewError] = useState<string | null>(null)

  // Server editor modal
  const [modalOpen, setModalOpen] = useState(false)
  const [editing, setEditing] = useState<MCPServerConfig | null>(null)
  const [argsText, setArgsText] = useState('')
  const [envText, setEnvText] = useState('')
  const [headersText, setHeadersText] = useState('')
  const [formError, setFormError] = useState<string | null>(null)

  // Tool tester modal
  const [tester, setTester] = useState<{ serverId: string; tool: MCPToolInfo } | null>(null)
  const [toolArgsJson, setToolArgsJson] = useState('{}')
  const [toolRunning, setToolRunning] = useState(false)
  const [toolOutput, setToolOutput] = useState<string | null>(null)
  const [toolError, setToolError] = useState<string | null>(null)

  useEffect(() => {
    if (!modalOpen && !tester) return
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setModalOpen(false)
        setTester(null)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [modalOpen, tester])

  const openEditor = (server: MCPServerConfig) => {
    setEditing({ ...server })
    setArgsText(formatCommandArgs(server.args ?? []))
    setEnvText(
      server.env
        ? Object.entries(server.env)
            .map(([k, v]) => `${k}=${v}`)
            .join('\n')
        : ''
    )
    setHeadersText(server.headers ? JSON.stringify(server.headers, null, 2) : '')
    setFormError(null)
    setModalOpen(true)
  }

  const openNewFromTemplate = (tpl?: MCPTemplate) => {
    const base: MCPServerConfig = tpl
      ? { id: uid(), ...tpl.config }
      : isDesktop
        ? {
            id: uid(),
            name: '',
            description: '',
            transport: 'stdio',
            command: 'npx',
            args: [],
            enabled: true
          }
        : {
            id: uid(),
            name: '',
            description: '',
            transport: 'streamable-http',
            url: 'http://127.0.0.1:8080/mcp',
            enabled: true
          }
    openEditor(base)
  }

  const handleSaveServer = async () => {
    if (!editing || !editing.name.trim()) {
      setFormError('请填写服务器名称')
      return
    }
    if (editing.transport === 'stdio' && !editing.command?.trim()) {
      setFormError('stdio 传输协议必须填写启动命令 (Command)')
      return
    }
    if (editing.transport !== 'stdio' && !/^https?:\/\//i.test((editing.url || '').trim())) {
      setFormError('远程传输协议必须填写有效的 http:// 或 https:// URL')
      return
    }

    let parsedHeaders: Record<string, string> | undefined
    if (headersText.trim()) {
      try {
        const raw = JSON.parse(headersText) as unknown
        if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
          setFormError('Headers 必须是 JSON 键值对对象')
          return
        }
        parsedHeaders = {}
        for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
          parsedHeaders[k] = String(v ?? '')
        }
      } catch {
        setFormError('Headers 必须是合法的 JSON 对象')
        return
      }
    }

    const envMap: Record<string, string> = {}
    for (const line of envText.split('\n')) {
      const trimmed = line.trim()
      if (!trimmed) continue
      const eq = trimmed.indexOf('=')
      if (eq > 0) {
        envMap[trimmed.slice(0, eq).trim()] = trimmed.slice(eq + 1).trim()
      }
    }

    const next: MCPServerConfig = {
      ...editing,
      name: editing.name.trim(),
      command: editing.transport === 'stdio' ? editing.command?.trim() : undefined,
      url: editing.transport !== 'stdio' ? editing.url?.trim() : undefined,
      args: editing.transport === 'stdio' ? parseCommandArgs(argsText) : undefined,
      env:
        editing.transport === 'stdio' && Object.keys(envMap).length > 0 ? envMap : undefined,
      headers: editing.transport !== 'stdio' ? parsedHeaders : undefined
    }

    try {
      await upsertMCPServer(next)
      setModalOpen(false)
      setEditing(null)
    } catch (err) {
      setFormError(err instanceof Error ? err.message : String(err))
    }
  }

  const handleConnect = async (server: MCPServerConfig) => {
    setViewError(null)
    setConnectingIds((prev) => ({ ...prev, [server.id]: true }))
    try {
      await connectMCPServer(server)
      setExpandedTools((prev) => ({ ...prev, [server.id]: true }))
    } catch (err) {
      setViewError(err instanceof Error ? err.message : String(err))
    } finally {
      setConnectingIds((prev) => ({ ...prev, [server.id]: false }))
    }
  }

  const handleDisconnect = async (serverId: string) => {
    setViewError(null)
    setConnectingIds((prev) => ({ ...prev, [serverId]: true }))
    try {
      await disconnectMCPServer(serverId)
    } catch (err) {
      setViewError(err instanceof Error ? err.message : String(err))
    } finally {
      setConnectingIds((prev) => ({ ...prev, [serverId]: false }))
    }
  }

  const openToolTester = (serverId: string, tool: MCPToolInfo) => {
    setTester({ serverId, tool })
    setToolArgsJson(buildDefaultArgsJson(tool))
    setToolOutput(null)
    setToolError(null)
  }

  const handleCallTool = async () => {
    if (!tester) return
    let parsedArgs: Record<string, unknown>
    try {
      const raw = toolArgsJson.trim() ? (JSON.parse(toolArgsJson) as unknown) : {}
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
        setToolError('参数必须是 JSON 对象')
        return
      }
      parsedArgs = raw as Record<string, unknown>
    } catch {
      setToolError('参数必须是合法的 JSON 对象')
      return
    }
    setToolRunning(true)
    setToolError(null)
    setToolOutput(null)
    try {
      const res = await getBridge().callMCPTool(tester.serverId, tester.tool.name, parsedArgs)
      setToolOutput(res)
    } catch (err) {
      setToolError(err instanceof Error ? err.message : String(err))
    } finally {
      setToolRunning(false)
    }
  }

  return (
    <div className="flex h-full min-w-0 flex-col bg-[var(--bg-app)] text-[var(--text-primary)]">
      {/* Header */}
      <header className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)]/80 px-4 py-3 backdrop-blur-md @lg:px-6 @lg:py-4">
        <div className="flex min-w-0 items-center gap-2.5">
          <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl chatone-accent-pill border">
            <Wrench className="h-4.5 w-4.5" />
          </div>
          <div className="min-w-0">
            <h1 className="truncate text-base font-semibold">MCP 工具服务器管理</h1>
            <p className="truncate text-xs text-[var(--text-muted)]">
              {isDesktop
                ? '管理 stdio / SSE / Streamable HTTP 协议的 Model Context Protocol 工具扩展'
                : '当前环境仅支持远程 Streamable HTTP MCP 服务（不支持本地 stdio 与旧版 GET SSE）'}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => void refreshMCPStatuses()}
            className="inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 text-xs font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-muted)]"
          >
            <RefreshCw className="h-3.5 w-3.5 shrink-0" />
            刷新状态
          </button>
          <button
            type="button"
            onClick={() => openNewFromTemplate()}
            className="chatone-btn-primary inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg px-3 text-xs font-medium"
          >
            <Plus className="h-3.5 w-3.5 shrink-0" />
            添加 MCP 服务器
          </button>
        </div>
      </header>

      <div className="min-h-0 flex-1 overflow-y-auto p-4 @lg:p-6">
        <div className="mx-auto max-w-5xl space-y-6">
          {viewError && (
            <div className="flex items-center gap-2 rounded-xl border border-rose-200 bg-rose-50 px-4 py-2.5 text-xs text-rose-700 dark:border-rose-900/60 dark:bg-rose-950/40 dark:text-rose-300">
              <AlertCircle className="h-4 w-4 shrink-0" />
              <span>{viewError}</span>
            </div>
          )}

          {/* Quick Templates */}
          <section className="chatone-card rounded-2xl p-4">
            <div className="mb-2.5 text-xs font-semibold text-[var(--text-secondary)]">
              快速添加常用模板
            </div>
            <div className="flex flex-wrap gap-2">
              {MCP_TEMPLATES.map((tpl) => {
                const disabled = !isDesktop && tpl.config.transport === 'stdio'
                return (
                  <button
                    key={tpl.label}
                    type="button"
                    disabled={disabled}
                    title={disabled ? '本地 stdio 服务仅桌面端支持' : undefined}
                    onClick={() => openNewFromTemplate(tpl)}
                    className={cn(
                      'inline-flex items-center gap-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-muted)] px-3 py-1.5 text-xs font-medium text-[var(--text-secondary)] transition',
                      disabled
                        ? 'opacity-50 cursor-not-allowed'
                        : 'hover:border-[var(--accent)]/50 hover:bg-[var(--accent-soft)] hover:text-[var(--accent)]'
                    )}
                  >
                    <Plus className="h-3.5 w-3.5" />
                    <span>{tpl.label}</span>
                    {disabled && (
                      <span className="rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] text-amber-700 dark:text-amber-300">
                        仅桌面端支持
                      </span>
                    )}
                  </button>
                )
              })}
            </div>
          </section>

          {/* Server List */}
          {mcpServers.length === 0 ? (
            <div className="chatone-card rounded-2xl border-dashed py-14 text-center">
              <Server className="mx-auto mb-2 h-8 w-8 text-[var(--text-muted)]" />
              <p className="text-sm font-medium">尚未配置 MCP 服务器</p>
              <p className="mt-1 text-xs text-[var(--text-muted)]">
                点击上方快速模板或「添加 MCP 服务器」开始接入外部工具能力。
              </p>
            </div>
          ) : (
            <div className="space-y-3">
              {mcpServers.map((server) => {
                const status = mcpStatuses[server.id]
                const connected = status?.connected ?? false
                const loading = connectingIds[server.id] ?? false
                const tools = status?.tools ?? []
                const expanded = expandedTools[server.id] ?? false

                return (
                  <div
                    key={server.id}
                    className="chatone-card overflow-hidden rounded-2xl"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-3 p-4">
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-sm font-semibold">{server.name}</span>
                          <span className="rounded bg-zinc-100 px-1.5 py-0.5 font-mono text-[10px] text-zinc-600 dark:bg-zinc-800 dark:text-zinc-400">
                            {server.transport}
                          </span>
                          {connected ? (
                            <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2 py-0.5 text-[11px] font-medium text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300">
                              <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
                              已连接 · {tools.length} 个工具
                            </span>
                          ) : status?.error ? (
                            <span className="inline-flex items-center gap-1 rounded-full bg-rose-50 px-2 py-0.5 text-[11px] font-medium text-rose-600 dark:bg-rose-500/15 dark:text-rose-300">
                              连接失败
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1 rounded-full bg-zinc-100 px-2 py-0.5 text-[11px] text-zinc-500 dark:bg-zinc-800 dark:text-zinc-400">
                              未连接
                            </span>
                          )}
                        </div>

                        <div className="mt-1 truncate font-mono text-[11px] text-zinc-500 dark:text-zinc-400">
                          {server.transport === 'stdio'
                            ? `${server.command || ''} ${formatCommandArgs(server.args ?? [])}`
                            : server.url || ''}
                        </div>

                        {status?.error && (
                          <div className="mt-1.5 text-xs text-rose-600 dark:text-rose-400">
                            错误: {status.error}
                          </div>
                        )}
                      </div>

                      <div className="flex shrink-0 items-center gap-2">
                        {connected ? (
                          <button
                            type="button"
                            disabled={loading}
                            onClick={() => void handleDisconnect(server.id)}
                            className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border border-zinc-200 px-3 py-1.5 text-xs font-medium text-zinc-700 hover:bg-zinc-50 disabled:opacity-50 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-800"
                          >
                            {loading ? (
                              <Loader2 className="h-3.5 w-3.5 animate-spin" />
                            ) : (
                              <Unplug className="h-3.5 w-3.5" />
                            )}
                            断开
                          </button>
                        ) : (
                          <button
                            type="button"
                            disabled={loading}
                            onClick={() => void handleConnect(server)}
                            className="chatone-btn-primary inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg px-3 py-1.5 text-xs font-medium disabled:opacity-50"
                          >
                            {loading ? (
                              <Loader2 className="h-3.5 w-3.5 animate-spin" />
                            ) : (
                              <Plug className="h-3.5 w-3.5" />
                            )}
                            连接
                          </button>
                        )}

                        <button
                          type="button"
                          onClick={() => openEditor(server)}
                          className="rounded-lg p-1.5 text-zinc-400 hover:bg-zinc-100 hover:text-zinc-700 dark:hover:bg-zinc-800 dark:hover:text-zinc-200"
                          title="编辑"
                        >
                          <Edit3 className="h-4 w-4" />
                        </button>
                        <button
                          type="button"
                          onClick={() => void deleteMCPServer(server.id)}
                          className="rounded-lg p-1.5 text-zinc-400 hover:bg-rose-50 hover:text-rose-600 dark:hover:bg-rose-500/15 dark:hover:text-rose-400"
                          title="删除"
                        >
                          <Trash2 className="h-4 w-4" />
                        </button>
                      </div>
                    </div>

                    {/* Expandable Tools Section */}
                    {connected && tools.length > 0 && (
                      <div className="border-t border-zinc-100 bg-zinc-50/70 dark:border-zinc-800 dark:bg-zinc-950/40">
                        <button
                          type="button"
                          onClick={() =>
                            setExpandedTools((prev) => ({ ...prev, [server.id]: !expanded }))
                          }
                          className="flex w-full items-center gap-1.5 px-4 py-2 text-left text-xs font-medium text-zinc-600 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-200"
                        >
                          {expanded ? (
                            <ChevronDown className="h-3.5 w-3.5" />
                          ) : (
                            <ChevronRight className="h-3.5 w-3.5" />
                          )}
                          可用工具列表 ({tools.length})
                        </button>

                        {expanded && (
                          <div className="grid grid-cols-1 gap-2 px-4 pb-3 @lg:grid-cols-2">
                            {tools.map((tool) => (
                              <div
                                key={tool.name}
                                className="flex items-start justify-between gap-2 rounded-xl border border-zinc-200 bg-white p-3 dark:border-zinc-800 dark:bg-zinc-900"
                              >
                                <div className="min-w-0">
                                  <div className="truncate font-mono text-xs font-semibold text-violet-700 dark:text-violet-300">
                                    {tool.name}
                                  </div>
                                  {tool.description && (
                                    <p className="mt-0.5 line-clamp-2 text-[11px] text-zinc-500 dark:text-zinc-400">
                                      {tool.description}
                                    </p>
                                  )}
                                </div>
                                <button
                                  type="button"
                                  onClick={() => openToolTester(server.id, tool)}
                                  className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-lg bg-zinc-100 px-2.5 py-1 text-[11px] font-medium text-zinc-700 hover:bg-violet-600 hover:text-white dark:bg-zinc-800 dark:text-zinc-200 dark:hover:bg-violet-600"
                                >
                                  <Play className="h-3 w-3" />
                                  调试
                                </button>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                )
              })}
            </div>
          )}
        </div>
      </div>

      {/* Add/Edit Server Modal */}
      {modalOpen && editing && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-xs"
          onClick={() => setModalOpen(false)}
        >
          <div
            className="flex max-h-[90vh] w-full max-w-lg flex-col overflow-hidden rounded-2xl border border-zinc-200 bg-white shadow-2xl dark:border-zinc-800 dark:bg-zinc-900"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex shrink-0 items-center justify-between border-b border-zinc-200 px-5 py-3.5 dark:border-zinc-800">
              <h3 className="text-sm font-semibold">配置 MCP 服务器</h3>
              <button
                type="button"
                onClick={() => setModalOpen(false)}
                className="rounded-lg p-1 text-zinc-400 hover:bg-zinc-100 dark:hover:bg-zinc-800"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="flex-1 space-y-3.5 overflow-y-auto p-5 text-xs">
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block font-medium text-zinc-500">名称 *</label>
                  <input
                    type="text"
                    value={editing.name}
                    onChange={(e) => setEditing({ ...editing, name: e.target.value })}
                    placeholder="例如：Filesystem"
                    className="h-9 w-full rounded-lg border border-zinc-200 bg-zinc-50 px-3 text-sm outline-none focus:border-violet-500 dark:border-zinc-700 dark:bg-zinc-800"
                  />
                </div>
                <div>
                  <label className="mb-1 block font-medium text-zinc-500">传输协议</label>
                  <select
                    value={editing.transport}
                    onChange={(e) =>
                      setEditing({
                        ...editing,
                        transport: e.target.value as MCPServerConfig['transport']
                      })
                    }
                    className="h-9 w-full rounded-lg border border-zinc-200 bg-zinc-50 px-3 outline-none dark:border-zinc-700 dark:bg-zinc-800"
                  >
                    <option value="stdio" disabled={!isDesktop}>
                      {isDesktop ? 'stdio (本地进程)' : 'stdio (仅桌面端支持)'}
                    </option>
                    <option value="sse" disabled={!isDesktop}>
                      {isDesktop ? 'sse' : 'sse (旧版 GET SSE，仅桌面端支持)'}
                    </option>
                    <option value="streamable-http">streamable-http</option>
                  </select>
                  {!isDesktop && editing.transport !== 'streamable-http' && (
                    <p className="mt-1 text-[10px] text-amber-600 dark:text-amber-400">
                      Android / Web 端仅支持 Streamable HTTP，不支持本地 stdio 或旧版 GET SSE。
                    </p>
                  )}
                </div>
              </div>

              <div>
                <label className="mb-1 block font-medium text-zinc-500">描述</label>
                <input
                  type="text"
                  value={editing.description || ''}
                  onChange={(e) => setEditing({ ...editing, description: e.target.value })}
                  placeholder="可选备注"
                  className="h-9 w-full rounded-lg border border-zinc-200 bg-zinc-50 px-3 text-sm outline-none focus:border-violet-500 dark:border-zinc-700 dark:bg-zinc-800"
                />
              </div>

              {editing.transport === 'stdio' ? (
                <>
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                    <div>
                      <label className="mb-1 block font-medium text-zinc-500">命令 (Command)</label>
                      <input
                        type="text"
                        value={editing.command || ''}
                        onChange={(e) => setEditing({ ...editing, command: e.target.value })}
                        placeholder="npx / uvx / node"
                        className="h-9 w-full rounded-lg border border-zinc-200 bg-zinc-50 px-3 font-mono outline-none dark:border-zinc-700 dark:bg-zinc-800"
                      />
                    </div>
                    <div className="sm:col-span-2">
                      <label className="mb-1 block font-medium text-zinc-500">
                        参数 (空格分隔，含空格路径请加双引号)
                      </label>
                      <input
                        type="text"
                        value={argsText}
                        onChange={(e) => setArgsText(e.target.value)}
                        placeholder='-y @modelcontextprotocol/server-filesystem "D:\My Folder"'
                        className="h-9 w-full rounded-lg border border-zinc-200 bg-zinc-50 px-3 font-mono outline-none dark:border-zinc-700 dark:bg-zinc-800"
                      />
                    </div>
                  </div>
                  <div>
                    <label className="mb-1 block font-medium text-zinc-500">
                      环境变量 (每行一个 KEY=VALUE)
                    </label>
                    <textarea
                      rows={3}
                      value={envText}
                      onChange={(e) => setEnvText(e.target.value)}
                      placeholder="API_TOKEN=your-token-here"
                      className="w-full rounded-xl border border-zinc-200 bg-zinc-50 px-3 py-2 font-mono outline-none dark:border-zinc-700 dark:bg-zinc-800"
                    />
                  </div>
                </>
              ) : (
                <>
                  <div>
                    <label className="mb-1 block font-medium text-zinc-500">服务器 URL</label>
                    <input
                      type="url"
                      value={editing.url || ''}
                      onChange={(e) => setEditing({ ...editing, url: e.target.value })}
                      placeholder="http://127.0.0.1:8080/mcp"
                      className="h-9 w-full rounded-lg border border-zinc-200 bg-zinc-50 px-3 font-mono outline-none dark:border-zinc-700 dark:bg-zinc-800"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block font-medium text-zinc-500">
                      自定义请求头 JSON (可选)
                    </label>
                    <textarea
                      rows={3}
                      value={headersText}
                      onChange={(e) => setHeadersText(e.target.value)}
                      placeholder='{"Authorization": "Bearer ..."}'
                      className="w-full rounded-xl border border-zinc-200 bg-zinc-50 px-3 py-2 font-mono outline-none dark:border-zinc-700 dark:bg-zinc-800"
                    />
                  </div>
                </>
              )}

              {formError && <div className="text-xs text-rose-600">{formError}</div>}
            </div>

            <div className="flex shrink-0 justify-end gap-2 border-t border-zinc-200 px-5 py-3 dark:border-zinc-800">
              <button
                type="button"
                onClick={() => setModalOpen(false)}
                className="rounded-lg border border-zinc-200 px-3.5 py-1.5 text-xs font-medium dark:border-zinc-700"
              >
                取消
              </button>
              <button
                type="button"
                onClick={() => void handleSaveServer()}
                className="shrink-0 whitespace-nowrap rounded-lg bg-violet-600 px-4 py-1.5 text-xs font-medium text-white hover:bg-violet-500"
              >
                保存服务器
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Tool Call Tester Modal */}
      {tester && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-xs"
          onClick={() => setTester(null)}
        >
          <div
            className="flex max-h-[90vh] w-full max-w-xl flex-col overflow-hidden rounded-2xl border border-zinc-200 bg-white shadow-2xl dark:border-zinc-800 dark:bg-zinc-900"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex shrink-0 items-center justify-between gap-2 border-b border-zinc-200 px-5 py-3.5 dark:border-zinc-800">
              <div className="min-w-0">
                <h3 className="truncate font-mono text-sm font-semibold text-violet-600 dark:text-violet-400">
                  {tester.tool.name}
                </h3>
                {tester.tool.description && (
                  <p className="truncate text-xs text-zinc-500">{tester.tool.description}</p>
                )}
              </div>
              <button
                type="button"
                onClick={() => setTester(null)}
                className="shrink-0 rounded-lg p-1 text-zinc-400 hover:bg-zinc-100 dark:hover:bg-zinc-800"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="flex-1 space-y-3 overflow-y-auto p-5 text-xs">
              <div>
                <label className="mb-1 block font-medium text-zinc-500">调用参数 (JSON)</label>
                <textarea
                  rows={6}
                  value={toolArgsJson}
                  onChange={(e) => setToolArgsJson(e.target.value)}
                  className="w-full rounded-xl border border-zinc-200 bg-zinc-50 p-3 font-mono text-xs outline-none focus:border-violet-500 dark:border-zinc-700 dark:bg-zinc-800"
                />
              </div>

              {toolError && (
                <div className="rounded-xl border border-rose-200 bg-rose-50 p-3 text-rose-700 dark:border-rose-900/60 dark:bg-rose-950/40 dark:text-rose-300">
                  {toolError}
                </div>
              )}

              {toolOutput !== null && (
                <div>
                  <div className="mb-1 font-medium text-emerald-600 dark:text-emerald-400">
                    返回结果
                  </div>
                  <pre className="max-h-60 overflow-auto rounded-xl border border-zinc-200 bg-zinc-50 p-3 font-mono text-[11px] whitespace-pre-wrap dark:border-zinc-800 dark:bg-zinc-950">
                    {toolOutput}
                  </pre>
                </div>
              )}
            </div>

            <div className="flex shrink-0 justify-end gap-2 border-t border-zinc-200 px-5 py-3 dark:border-zinc-800">
              <button
                type="button"
                onClick={() => setTester(null)}
                className="rounded-lg border border-zinc-200 px-3.5 py-1.5 text-xs font-medium dark:border-zinc-700"
              >
                关闭
              </button>
              <button
                type="button"
                disabled={toolRunning}
                onClick={() => void handleCallTool()}
                className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg bg-violet-600 px-4 py-1.5 text-xs font-medium text-white hover:bg-violet-500 disabled:opacity-50"
              >
                {toolRunning ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Play className="h-3.5 w-3.5" />
                )}
                执行工具
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
