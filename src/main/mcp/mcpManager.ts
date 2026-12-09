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

function createTransport(config: MCPServerConfig): Transport {
  if (config.transport === 'stdio') {
    if (!config.command?.trim()) {
      throw new Error(`MCP 服务器 "${config.name}" 缺少启动命令 (command)`)
    }
    const env =
      config.env && Object.keys(config.env).length > 0
        ? { ...getDefaultEnvironment(), ...config.env }
        : undefined
    return new StdioClientTransport({
      command: config.command.trim(),
      args: config.args ?? [],
      env,
      stderr: 'pipe'
    })
  }

  if (!config.url?.trim()) {
    throw new Error(`MCP 服务器 "${config.name}" 缺少服务地址 (url)`)
  }
  const url = new URL(config.url.trim())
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

  async connectServer(config: MCPServerConfig): Promise<MCPServerStatus> {
    await this.disconnectServer(config.id)

    let client: Client | null = null
    let transport: Transport | null = null

    try {
      transport = createTransport(config)
      client = new Client({ name: 'ChatPP', version: '1.0.0' }, { capabilities: {} })

      transport.onclose = () => {
        if (this.entries.get(config.id)?.transport === transport) {
          this.entries.delete(config.id)
          this.statuses.set(config.id, {
            id: config.id,
            connected: false,
            tools: []
          })
        }
      }

      await client.connect(transport)
      const listed = await client.listTools()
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
      return status
    } catch (err) {
      await Promise.allSettled([client?.close(), transport?.close()])
      const errorMsg = err instanceof Error ? err.message : String(err)
      const status: MCPServerStatus = {
        id: config.id,
        connected: false,
        error: errorMsg,
        tools: []
      }
      this.statuses.set(config.id, status)
      return status
    }
  }

  async disconnectServer(serverId: string): Promise<void> {
    const entry = this.entries.get(serverId)
    this.entries.delete(serverId)
    if (entry) {
      await Promise.allSettled([entry.client.close(), entry.transport.close()])
    }
    this.statuses.set(serverId, {
      id: serverId,
      connected: false,
      tools: []
    })
  }

  async disconnectAll(): Promise<void> {
    const ids = Array.from(this.entries.keys())
    await Promise.allSettled(ids.map((id) => this.disconnectServer(id)))
  }

  getStatuses(): MCPServerStatus[] {
    return Array.from(this.statuses.values())
  }

  async callTool(
    serverId: string,
    toolName: string,
    args: Record<string, unknown>
  ): Promise<string> {
    const entry = this.entries.get(serverId)
    if (!entry) {
      throw new Error(`MCP 服务器未连接: ${serverId}`)
    }

    const res = await entry.client.callTool({
      name: toolName,
      arguments: args
    })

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
