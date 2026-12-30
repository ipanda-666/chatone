import { existsSync } from 'node:fs'
import { delimiter, join } from 'node:path'
import { homedir } from 'node:os'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import {
  SSEClientTransport,
  type SSEClientTransportOptions
} from '@modelcontextprotocol/sdk/client/sse.js'
import {
  StdioClientTransport,
  getDefaultEnvironment
} from '@modelcontextprotocol/sdk/client/stdio.js'
import {
  StreamableHTTPClientTransport,
  type StreamableHTTPClientTransportOptions
} from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js'
import type { MCPServerConfig, MCPServerStatus, MCPToolInfo } from '@shared/types'

interface ConnectedEntry {
  config: MCPServerConfig
  client: Client
  transport: Transport
  tools: MCPToolInfo[]
}

export interface EnabledMCPTool {
  serverId: string
  serverName: string
  tool: MCPToolInfo
}

const MCP_CONNECT_TIMEOUT_MS = 25_000
const MCP_CLOSE_TIMEOUT_MS = 5_000

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}

function sanitizeStringRecord(raw: unknown): Record<string, string> | undefined {
  if (!isPlainObject(raw)) return undefined
  const out: Record<string, string> = {}
  for (const [k, v] of Object.entries(raw)) {
    if (typeof v === 'string') {
      out[k] = v
    }
  }
  return out
}

export function sanitizeMCPServerConfig(raw: unknown): MCPServerConfig | null {
  if (!isPlainObject(raw) || typeof raw.id !== 'string' || !raw.id.trim()) return null
  const transport = raw.transport
  if (transport !== 'stdio' && transport !== 'sse' && transport !== 'streamable-http') {
    return null
  }
  const out: MCPServerConfig = {
    id: raw.id,
    name: typeof raw.name === 'string' ? raw.name : raw.id,
    transport,
    enabled: raw.enabled === true
  }
  if (typeof raw.description === 'string') out.description = raw.description
  if (typeof raw.command === 'string') out.command = raw.command
  if (raw.args !== undefined) {
    out.args = Array.isArray(raw.args)
      ? raw.args.filter((a): a is string => typeof a === 'string')
      : undefined
  }
  if (raw.env !== undefined) {
    out.env = sanitizeStringRecord(raw.env)
  }
  if (typeof raw.url === 'string') out.url = raw.url
  if (raw.headers !== undefined) {
    out.headers = sanitizeStringRecord(raw.headers)
  }
  return out
}

async function withTimeout<T>(promise: Promise<T>, timeoutMs: number, message: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(message)), timeoutMs)
      })
    ])
  } finally {
    if (timer) clearTimeout(timer)
  }
}

async function safeCloseClientAndTransport(
  client: Client | null | undefined,
  transport: Transport | null | undefined
): Promise<void> {
  const tasks: Array<Promise<unknown>> = []
  if (client) tasks.push(client.close())
  if (transport) tasks.push(transport.close())
  if (tasks.length === 0) return
  await withTimeout(
    Promise.allSettled(tasks),
    MCP_CLOSE_TIMEOUT_MS,
    'MCP close timeout'
  ).catch(() => {})
}

function buildAugmentedEnv(extraEnv?: Record<string, string>): Record<string, string> {
  const base: Record<string, string> = { ...getDefaultEnvironment() }
  if (process.platform === 'win32') {
    if (process.env.PATHEXT && !base.PATHEXT) base.PATHEXT = process.env.PATHEXT
    if (process.env.ComSpec && !base.ComSpec) base.ComSpec = process.env.ComSpec
    if (process.env.COMSPEC && !base.ComSpec) base.ComSpec = process.env.COMSPEC
  }

  const home = homedir()
  const extraPaths: string[] =
    process.platform === 'win32'
      ? [
          join(home, '.local', 'bin'),
          join(home, 'AppData', 'Roaming', 'npm'),
          join(home, 'AppData', 'Local', 'pnpm')
        ]
      : [
          '/opt/homebrew/bin',
          '/usr/local/bin',
          join(home, '.local', 'bin'),
          join(home, '.nvm', 'current', 'bin'),
          join(home, '.volta', 'bin'),
          join(home, '.fnm', 'aliases', 'default', 'bin')
        ]

  const pathKey = Object.keys(base).find((k) => k.toUpperCase() === 'PATH') ?? 'PATH'
  const currentPath = base[pathKey] || process.env.PATH || process.env.Path || ''
  const pathSet = new Set(currentPath.split(delimiter).filter(Boolean))
  for (const p of extraPaths) {
    if (existsSync(p)) pathSet.add(p)
  }
  base[pathKey] = Array.from(pathSet).join(delimiter)

  return {
    ...base,
    ...(extraEnv ?? {})
  }
}

function createTransport(config: MCPServerConfig): Transport {
  if (config.transport === 'stdio') {
    const command = config.command?.trim()
    if (!command) {
      throw new Error(`MCP 服务器 "${config.name}" 缺少启动命令 (command)`)
    }
    return new StdioClientTransport({
      command,
      args: config.args ?? [],
      env: buildAugmentedEnv(config.env),
      stderr: 'pipe'
    })
  }

  if (!config.url?.trim()) {
    throw new Error(`MCP 服务器 "${config.name}" 缺少服务地址 (url)`)
  }
  const url = new URL(config.url.trim())
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error(`MCP 服务地址必须使用 http 或 https 协议`)
  }
  const headers =
    config.headers && Object.keys(config.headers).length > 0 ? config.headers : undefined

  if (config.transport === 'sse') {
    const opts: SSEClientTransportOptions | undefined = headers
      ? {
          requestInit: { headers },
          fetch: (input, init) => {
            const merged = new Headers(init?.headers)
            for (const [k, v] of Object.entries(headers)) {
              if (!merged.has(k)) merged.set(k, v)
            }
            return fetch(input, { ...init, headers: merged })
          }
        }
      : undefined
    return new SSEClientTransport(url, opts)
  }

  if (config.transport === 'streamable-http') {
    const opts: StreamableHTTPClientTransportOptions | undefined = headers
      ? { requestInit: { headers } }
      : undefined
    return new StreamableHTTPClientTransport(url, opts)
  }

  throw new Error(`不支持的 MCP 传输类型: ${String(config.transport)}`)
}

function mcpConnectionConfigSignature(cfg: MCPServerConfig): string {
  return JSON.stringify({
    transport: cfg.transport,
    command: cfg.command ?? '',
    args: cfg.args ?? [],
    env: cfg.env ?? {},
    url: cfg.url ?? '',
    headers: cfg.headers ?? {}
  })
}

function formatCallToolResult(res: Awaited<ReturnType<Client['callTool']>>): string {
  if ('toolResult' in res && res.toolResult !== undefined) {
    return typeof res.toolResult === 'string'
      ? res.toolResult
      : JSON.stringify(res.toolResult, null, 2)
  }

  const parts: string[] = []
  if ('content' in res && Array.isArray(res.content)) {
    for (const item of res.content) {
      if (item.type === 'text') {
        parts.push(item.text)
      } else if (item.type === 'resource') {
        if ('text' in item.resource) {
          parts.push(`[Resource ${item.resource.uri}]\n${item.resource.text}`)
        } else {
          parts.push(`[Resource ${item.resource.uri} (${item.resource.mimeType ?? 'binary'})]`)
        }
      } else if (item.type === 'resource_link') {
        parts.push(`[Resource Link] ${item.name}: ${item.uri}`)
      } else if (item.type === 'image') {
        parts.push(`[Image: ${item.mimeType}]`)
      } else if (item.type === 'audio') {
        parts.push(`[Audio: ${item.mimeType}]`)
      }
    }
  }

  if (parts.length === 0 && 'structuredContent' in res && res.structuredContent) {
    return JSON.stringify(res.structuredContent, null, 2)
  }

  return parts.join('\n\n')
}

export class MCPManager {
  private entries = new Map<string, ConnectedEntry>()
  private statuses = new Map<string, MCPServerStatus>()
  private generations = new Map<string, number>()
  private serverLocks = new Map<string, Promise<unknown>>()
  private statusListener?: (statuses: MCPServerStatus[]) => void

  setStatusListener(listener: (statuses: MCPServerStatus[]) => void): void {
    this.statusListener = listener
  }

  private emitStatuses(): void {
    this.statusListener?.(this.getStatuses())
  }

  private withServerLock<T>(serverId: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.serverLocks.get(serverId) ?? Promise.resolve()
    const run = prev.catch(() => {}).then(fn)
    this.serverLocks.set(serverId, run)
    void run.finally(() => {
      if (this.serverLocks.get(serverId) === run) {
        this.serverLocks.delete(serverId)
      }
    })
    return run
  }

  async connectServer(config: MCPServerConfig): Promise<MCPServerStatus> {
    const gen = (this.generations.get(config.id) ?? 0) + 1
    this.generations.set(config.id, gen)

    return this.withServerLock(config.id, async () => {
      if (this.generations.get(config.id) !== gen) {
        return (
          this.statuses.get(config.id) ?? {
            id: config.id,
            connected: false,
            tools: []
          }
        )
      }

      await this.disconnectInternal(config.id)

      let client: Client | null = null
      let transport: Transport | null = null
      let stderrTail = ''
      let lastTransportError: string | undefined

      try {
        transport = createTransport(config)
        if (transport instanceof StdioClientTransport && transport.stderr) {
          transport.stderr.on('data', (chunk: Buffer | string) => {
            const text = typeof chunk === 'string' ? chunk : chunk.toString('utf8')
            stderrTail = (stderrTail + text).slice(-6000)
          })
        }

        client = new Client({ name: 'ChatOne', version: '1.0.0' }, { capabilities: {} })

        transport.onclose = () => {
          const current = this.entries.get(config.id)
          if (
            current?.transport === transport ||
            (this.generations.get(config.id) === gen && Boolean(lastTransportError))
          ) {
            if (current?.transport === transport) {
              this.entries.delete(config.id)
            }
            this.statuses.set(config.id, {
              id: config.id,
              connected: false,
              ...(lastTransportError ? { error: lastTransportError } : {}),
              tools: []
            })
            this.emitStatuses()
          }
        }

        transport.onerror = (err) => {
          const current = this.entries.get(config.id)
          if (current?.transport === transport) {
            lastTransportError = err.message
            this.entries.delete(config.id)
            this.statuses.set(config.id, {
              id: config.id,
              connected: false,
              error: err.message,
              tools: []
            })
            this.emitStatuses()
          }
        }

        await withTimeout(
          client.connect(transport),
          MCP_CONNECT_TIMEOUT_MS,
          `MCP 服务器 "${config.name}" 连接超时 (${Math.round(MCP_CONNECT_TIMEOUT_MS / 1000)}s)`
        )
        if (this.generations.get(config.id) !== gen) {
          await safeCloseClientAndTransport(client, transport)
          return (
            this.statuses.get(config.id) ?? {
              id: config.id,
              connected: false,
              tools: []
            }
          )
        }

        const listed = await withTimeout(
          client.listTools(),
          MCP_CONNECT_TIMEOUT_MS,
          `MCP 服务器 "${config.name}" 获取工具列表超时 (${Math.round(MCP_CONNECT_TIMEOUT_MS / 1000)}s)`
        )
        if (this.generations.get(config.id) !== gen) {
          await safeCloseClientAndTransport(client, transport)
          return (
            this.statuses.get(config.id) ?? {
              id: config.id,
              connected: false,
              tools: []
            }
          )
        }

        const tools: MCPToolInfo[] = (listed.tools ?? []).map((t) => ({
          name: t.name,
          description: t.description,
          inputSchema: t.inputSchema as Record<string, unknown>
        }))

        this.entries.set(config.id, { config, client, transport, tools })
        const status: MCPServerStatus = {
          id: config.id,
          connected: true,
          tools
        }
        this.statuses.set(config.id, status)
        this.emitStatuses()
        return status
      } catch (err) {
        await safeCloseClientAndTransport(client, transport)
        const baseMsg = err instanceof Error ? err.message : String(err)
        const tail = stderrTail.trim()
        const errorMsg = tail ? `${baseMsg}\n[stderr]\n${tail.slice(-600)}` : baseMsg
        const status: MCPServerStatus = {
          id: config.id,
          connected: false,
          error: errorMsg,
          tools: []
        }
        if (this.generations.get(config.id) === gen) {
          this.statuses.set(config.id, status)
          this.emitStatuses()
        }
        return status
      }
    })
  }

  private async disconnectInternal(serverId: string): Promise<void> {
    const entry = this.entries.get(serverId)
    this.entries.delete(serverId)
    if (entry) {
      await safeCloseClientAndTransport(entry.client, entry.transport)
    }
    this.statuses.set(serverId, {
      id: serverId,
      connected: false,
      tools: []
    })
  }

  async disconnectServer(serverId: string): Promise<void> {
    this.generations.set(serverId, (this.generations.get(serverId) ?? 0) + 1)
    await this.withServerLock(serverId, async () => {
      await this.disconnectInternal(serverId)
      this.emitStatuses()
    })
  }

  async syncServerConfigs(servers: MCPServerConfig[]): Promise<void> {
    const map = new Map(servers.map((s) => [s.id, s]))
    const tasks: Array<Promise<unknown>> = []
    for (const [id, entry] of Array.from(this.entries.entries())) {
      const next = map.get(id)
      if (!next || !next.enabled) {
        tasks.push(this.disconnectServer(id))
      } else if (mcpConnectionConfigSignature(entry.config) !== mcpConnectionConfigSignature(next)) {
        tasks.push(this.connectServer(next))
      } else {
        entry.config = next
      }
    }
    if (tasks.length > 0) {
      await Promise.allSettled(tasks)
    }
  }

  async disconnectAll(): Promise<void> {
    const ids = Array.from(new Set([...this.entries.keys(), ...this.generations.keys()]))
    await Promise.allSettled(ids.map((id) => this.disconnectServer(id)))
  }

  getStatuses(): MCPServerStatus[] {
    return Array.from(this.statuses.values())
  }

  async callTool(
    serverId: string,
    toolName: string,
    args: Record<string, unknown>,
    signal?: AbortSignal
  ): Promise<string> {
    if (signal?.aborted) throw new Error('已取消 MCP 工具调用')
    const entry = this.entries.get(serverId)
    if (!entry) {
      throw new Error(`MCP 服务器未连接: ${serverId}`)
    }

    const res = await entry.client.callTool(
      {
        name: toolName,
        arguments: args
      },
      undefined,
      signal ? { signal } : undefined
    )

    const output = formatCallToolResult(res)
    if ('isError' in res && res.isError) {
      throw new Error(output || `MCP 工具 ${toolName} 执行返回错误`)
    }
    return output
  }

  getAllEnabledTools(serverIds?: string[]): EnabledMCPTool[] {
    const filterSet = serverIds ? new Set(serverIds) : null
    const result: EnabledMCPTool[] = []

    for (const [serverId, entry] of this.entries.entries()) {
      if (!entry.config.enabled) continue
      if (filterSet && !filterSet.has(serverId)) continue
      for (const tool of entry.tools) {
        result.push({
          serverId,
          serverName: entry.config.name,
          tool
        })
      }
    }

    return result
  }
}
