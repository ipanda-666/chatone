import { randomUUID } from 'node:crypto'
import { applyPromptVariables } from '@shared/presets'
import type {
  ChatMessage,
  ChatStreamEvent,
  ChatStreamRequest,
  KBCitation,
  ModelInfo,
  PromptPosition,
  PromptRole,
  ProviderConfig,
  SearchCitation,
  ToolCallRecord
} from '@shared/types'
import { executeWorkTool, WORK_TOOL_DEFINITIONS } from '../agent/workTools'
import type { MCPManager } from '../mcp/mcpManager'
import { searchKB } from '../rag/kbEngine'
import { executeWebSearch } from '../search/webSearch'
import type { LocalStore } from '../storage/store'

interface UnifiedToolDef {
  apiName: string
  displayName: string
  description: string
  parameters: Record<string, unknown>
  kind: 'mcp' | 'work'
  serverId?: string
  serverName?: string
  originalName: string
}

interface ParsedToolCall {
  id: string
  apiName: string
  args: Record<string, unknown>
  thoughtSignature?: string
}

interface RoundResult {
  text: string
  reasoning: string
  toolCalls: ParsedToolCall[]
  anthropicBlocks?: Array<Record<string, unknown>>
}

type LoopMsg =
  | { role: 'system'; content: string }
  | { role: 'user'; msg: ChatMessage }
  | {
      role: 'assistant'
      content: string
      reasoning?: string
      toolCalls?: ParsedToolCall[]
      anthropicBlocks?: Array<Record<string, unknown>>
    }
  | { role: 'tool'; toolCallId: string; apiName: string; content: string }

interface ActiveInjection {
  role: PromptRole
  position: PromptPosition
  depth: number
  content: string
}

function matchesTriggerKeyword(keyword: string, haystack: string): boolean {
  const kw = keyword.trim()
  if (!kw) return false
  const regexMatch = kw.match(/^\/(.+)\/([gimsuy]*)$/)
  if (regexMatch) {
    try {
      const flags = regexMatch[2].replace(/[gy]/g, '')
      return new RegExp(regexMatch[1], flags).test(haystack)
    } catch {
      return false
    }
  }
  return haystack.toLowerCase().includes(kw.toLowerCase())
}

function collectActiveInjections(
  settings: ChatStreamRequest['settings'],
  nonSystemMessages: ChatMessage[],
  osName: string,
  modelId: string
): ActiveInjection[] {
  const result: ActiveInjection[] = []
  const varExtra = { model: modelId, user: '用户' }

  for (const entry of settings.entries ?? []) {
    if (!entry.enabled || !entry.content?.trim()) continue
    const resolved = applyPromptVariables(entry.content.trim(), osName, varExtra)
    if (!resolved) continue
    result.push({
      role: entry.role || 'system',
      position: entry.position || 'top',
      depth: Math.max(0, Math.round(entry.depth ?? 0)),
      content: resolved
    })
  }

  for (const trig of settings.triggers ?? []) {
    if (!trig.enabled || !trig.content?.trim() || !trig.keywords?.length) continue
    const scanDepth = Math.max(1, Math.round(trig.scanDepth ?? 4))
    const recentText = nonSystemMessages
      .slice(-scanDepth)
      .map((m) => buildUserTextWithAttachments(m))
      .join('\n')
    if (!recentText) continue
    const hit = trig.keywords.some((kw) => matchesTriggerKeyword(kw, recentText))
    if (!hit) continue
    const resolved = applyPromptVariables(trig.content.trim(), osName, varExtra)
    if (!resolved) continue
    result.push({
      role: trig.role || 'system',
      position: trig.position || 'depth',
      depth: Math.max(0, Math.round(trig.depth ?? 1)),
      content: resolved
    })
  }

  return result
}

function injectionToLoopMsg(inj: ActiveInjection): LoopMsg {
  if (inj.role === 'user') {
    return {
      role: 'user',
      msg: {
        id: randomUUID(),
        role: 'user',
        content: inj.content,
        createdAt: Date.now()
      }
    }
  }
  if (inj.role === 'assistant') {
    return { role: 'assistant', content: inj.content }
  }
  return { role: 'system', content: inj.content }
}

function cleanBaseUrl(url: string): string {
  return url.trim().replace(/\/+$/, '')
}

function buildHeaders(provider: ProviderConfig, extra?: Record<string, string>): Record<string, string> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...(provider.customHeaders ?? {}),
    ...(extra ?? {})
  }
  if (provider.protocol === 'anthropic') {
    if (provider.apiKey) headers['x-api-key'] = provider.apiKey
    headers['anthropic-version'] = '2023-06-01'
  } else if (provider.protocol === 'gemini') {
    if (provider.apiKey) headers['x-goog-api-key'] = provider.apiKey
  } else {
    if (provider.apiKey) headers['Authorization'] = `Bearer ${provider.apiKey}`
  }
  return headers
}

function sanitizeToolName(raw: string): string {
  return raw.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 44)
}

function parseDataUrl(dataUrl: string): { mimeType: string; base64: string } | null {
  const m = dataUrl.match(/^data:([^;,]+)(?:;[^,]*)?;base64,([\s\S]+)$/)
  if (!m) return null
  return { mimeType: m[1].trim(), base64: m[2].replace(/\s+/g, '') }
}

function buildUserTextWithAttachments(msg: ChatMessage): string {
  const parts: string[] = []
  if (msg.content) parts.push(msg.content)
  for (const att of msg.attachments ?? []) {
    if (att.type === 'file' && att.extractedText) {
      parts.push(`\n\n[附件文件: ${att.name}]\n\`\`\`\n${att.extractedText}\n\`\`\``)
    }
  }
  return parts.join('\n')
}

function sanitizeGeminiSchema(schema: unknown): Record<string, unknown> | undefined {
  if (!schema || typeof schema !== 'object' || Array.isArray(schema)) return undefined
  const src = schema as Record<string, unknown>
  const out: Record<string, unknown> = {}
  const skipKeys = new Set([
    '$schema',
    '$id',
    '$ref',
    '$defs',
    'definitions',
    'additionalProperties',
    'default',
    'examples',
    'title'
  ])

  for (const [k, v] of Object.entries(src)) {
    if (skipKeys.has(k)) continue
    if (k === 'properties' && v && typeof v === 'object' && !Array.isArray(v)) {
      const cleanedProps: Record<string, unknown> = {}
      for (const [pk, pv] of Object.entries(v as Record<string, unknown>)) {
        const sub = sanitizeGeminiSchema(pv)
        if (sub) cleanedProps[pk] = sub
      }
      out.properties = cleanedProps
    } else if (k === 'items') {
      const sub = sanitizeGeminiSchema(v)
      if (sub) out.items = sub
    } else {
      out[k] = v
    }
  }

  if (
    out.type === 'object' &&
    out.properties &&
    typeof out.properties === 'object' &&
    Object.keys(out.properties as object).length === 0
  ) {
    return undefined
  }
  return out
}

function isOpenAIReasoningModel(modelId: string): boolean {
  const lower = modelId.toLowerCase()
  return /^o[1-9](?:$|[-_])/.test(lower) || lower.includes('/o1') || lower.includes('/o3') || lower.includes('/o4')
}

export async function fetchProviderModels(provider: ProviderConfig): Promise<ModelInfo[]> {
  const base = cleanBaseUrl(provider.baseUrl)
  if (!base) throw new Error('服务商 Base URL 不能为空')

  if (provider.protocol === 'ollama') {
    const res = await fetch(`${base}/api/tags`, {
      headers: buildHeaders(provider),
      signal: AbortSignal.timeout(10000)
    })
    if (!res.ok) throw new Error(`Ollama 连接失败: HTTP ${res.status}`)
    const data = (await res.json()) as { models?: Array<{ name: string; model?: string }> }
    return (data.models ?? []).map((m) => ({
      id: m.name || m.model || '',
      name: m.name || m.model || '',
      capabilities: { tools: true }
    }))
  }

  if (provider.protocol === 'gemini') {
    if (!provider.apiKey) throw new Error('Gemini 需要填写 API Key 才能拉取模型列表')
    const res = await fetch(`${base}/models`, {
      headers: buildHeaders(provider),
      signal: AbortSignal.timeout(12000)
    })
    if (!res.ok) throw new Error(`Gemini 拉取模型失败: HTTP ${res.status}`)
    const data = (await res.json()) as {
      models?: Array<{ name: string; displayName?: string; supportedGenerationMethods?: string[] }>
    }
    return (data.models ?? [])
      .filter((m) => (m.supportedGenerationMethods ?? []).includes('generateContent'))
      .map((m) => {
        const id = m.name.replace(/^models\//, '')
        return {
          id,
          name: m.displayName || id,
          capabilities: { vision: true, tools: true, reasoning: id.includes('2.5') || id.includes('thinking') }
        }
      })
  }

  if (provider.protocol === 'anthropic') {
    const res = await fetch(`${base}/models`, {
      headers: buildHeaders(provider),
      signal: AbortSignal.timeout(12000)
    })
    if (!res.ok) {
      const body = await res.text().catch(() => '')
      throw new Error(`Anthropic 拉取模型失败: HTTP ${res.status}${body ? ` - ${body.slice(0, 180)}` : ''}`)
    }
    const data = (await res.json()) as { data?: Array<{ id: string; display_name?: string }> }
    return (data.data ?? []).map((m) => ({
      id: m.id,
      name: m.display_name || m.id,
      capabilities: { vision: true, tools: true, reasoning: true }
    }))
  }

  const res = await fetch(`${base}/models`, {
    headers: buildHeaders(provider),
    signal: AbortSignal.timeout(12000)
  })
  if (!res.ok) {
    const body = await res.text().catch(() => '')
    throw new Error(`拉取模型失败: HTTP ${res.status}${body ? ` - ${body.slice(0, 180)}` : ''}`)
  }
  const data = (await res.json()) as { data?: Array<{ id: string }> }
  return (data.data ?? []).map((m) => {
    const lower = m.id.toLowerCase()
    return {
      id: m.id,
      name: m.id,
      capabilities: {
        vision: lower.includes('4o') || lower.includes('vision') || lower.includes('vl') || lower.includes('4.1') || lower.includes('gemini') || lower.includes('claude'),
        reasoning: lower.includes('r1') || lower.includes('o1') || lower.includes('o3') || lower.includes('o4') || lower.includes('reason') || lower.includes('think'),
        tools: !lower.includes('embedding') && !lower.includes('bge'),
        embedding: lower.includes('embed') || lower.includes('bge')
      }
    }
  })
}

export async function testProviderConnection(
  provider: ProviderConfig
): Promise<{ ok: boolean; latencyMs: number; message: string; models?: ModelInfo[] }> {
  const t0 = Date.now()
  try {
    const models = await fetchProviderModels(provider)
    const latencyMs = Date.now() - t0
    return {
      ok: true,
      latencyMs,
      message: `连接成功！探测到 ${models.length} 个可用模型（耗时 ${latencyMs}ms）`,
      models
    }
  } catch (err) {
    const latencyMs = Date.now() - t0
    const msg = err instanceof Error ? err.message : String(err)
    return {
      ok: false,
      latencyMs,
      message: msg
    }
  }
}

class ThinkTagSplitter {
  private inThink = false
  private buffer = ''

  push(chunk: string, onText: (t: string) => void, onReasoning: (r: string) => void): void {
    this.buffer += chunk
    while (this.buffer.length > 0) {
      if (!this.inThink) {
        const openIdx = this.buffer.indexOf('<think>')
        const strayCloseIdx = this.buffer.indexOf('</think>')
        if (strayCloseIdx !== -1 && (openIdx === -1 || strayCloseIdx < openIdx)) {
          // Strip stray closing tag
          if (strayCloseIdx > 0) onText(this.buffer.slice(0, strayCloseIdx))
          this.buffer = this.buffer.slice(strayCloseIdx + 8)
          continue
        }
        if (openIdx === -1) {
          const safeLen = Math.max(0, this.buffer.length - 8)
          if (safeLen > 0) {
            onText(this.buffer.slice(0, safeLen))
            this.buffer = this.buffer.slice(safeLen)
          }
          break
        } else {
          if (openIdx > 0) onText(this.buffer.slice(0, openIdx))
          this.buffer = this.buffer.slice(openIdx + 7)
          this.inThink = true
        }
      } else {
        const closeIdx = this.buffer.indexOf('</think>')
        if (closeIdx === -1) {
          const safeLen = Math.max(0, this.buffer.length - 8)
          if (safeLen > 0) {
            onReasoning(this.buffer.slice(0, safeLen))
            this.buffer = this.buffer.slice(safeLen)
          }
          break
        } else {
          if (closeIdx > 0) onReasoning(this.buffer.slice(0, closeIdx))
          this.buffer = this.buffer.slice(closeIdx + 8)
          this.inThink = false
        }
      }
    }
  }

  flush(onText: (t: string) => void, onReasoning: (r: string) => void): void {
    if (!this.buffer) return
    const cleaned = this.buffer.replace(/<\/?think>/g, '')
    if (cleaned) {
      if (this.inThink) onReasoning(cleaned)
      else onText(cleaned)
    }
    this.buffer = ''
  }
}

async function readSSEStream(
  response: Response,
  onEvent: (event: string, data: string) => void
): Promise<void> {
  if (!response.body) throw new Error('响应体为空')
  const reader = response.body.getReader()
  const decoder = new TextDecoder('utf-8')
  let buf = ''
  let currentEvent = 'message'
  let dataLines: string[] = []

  const flushEvent = () => {
    if (dataLines.length > 0) {
      onEvent(currentEvent, dataLines.join('\n'))
      dataLines = []
    }
    currentEvent = 'message'
  }

  const processLine = (line: string) => {
    if (line === '') {
      flushEvent()
    } else if (line.startsWith('event:')) {
      currentEvent = line.slice(6).trim()
    } else if (line.startsWith('data:')) {
      dataLines.push(line.slice(5).trimStart())
    }
  }

  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) {
        buf += decoder.decode()
        break
      }
      buf += decoder.decode(value, { stream: true })
      const lines = buf.split(/\r?\n/)
      buf = lines.pop() ?? ''
      for (const line of lines) {
        processLine(line)
      }
    }
    if (buf) {
      for (const line of buf.split(/\r?\n/)) {
        processLine(line)
      }
    }
    flushEvent()
  } finally {
    try {
      await reader.cancel().catch(() => {})
    } finally {
      reader.releaseLock()
    }
  }
}

function combineSignals(a: AbortSignal, timeoutMs: number): AbortSignal {
  return AbortSignal.any([a, AbortSignal.timeout(timeoutMs)])
}

export class StreamEngine {
  private controllers = new Map<string, AbortController>()

  abortRequest(requestId: string): void {
    const ctrl = this.controllers.get(requestId)
    if (ctrl) {
      ctrl.abort()
      this.controllers.delete(requestId)
    }
  }

  async startChatStream(
    req: ChatStreamRequest,
    emitEvent: (ev: ChatStreamEvent) => void,
    deps: {
      store: LocalStore
      mcpManager: MCPManager
      requestApproval: (info: {
        requestId: string
        toolName: string
        commandOrPath: string
        description: string
        signal: AbortSignal
      }) => Promise<boolean>
    }
  ): Promise<void> {
    const ctrl = new AbortController()
    this.controllers.set(req.requestId, ctrl)
    const startedAt = Date.now()
    let reasoningStart: number | null = null
    let reasoningEnd: number | null = null
    let firstTokenMs: number | undefined
    let emittedTextInPreviousRound = false
    let emittedTextInCurrentRound = false

    const recordFirstToken = () => {
      if (firstTokenMs === undefined) {
        firstTokenMs = Math.max(1, Date.now() - startedAt)
      }
    }

    const emitReasoning = (text: string) => {
      if (!text) return
      recordFirstToken()
      if (reasoningStart === null) reasoningStart = Date.now()
      reasoningEnd = Date.now()
      emitEvent({ requestId: req.requestId, type: 'reasoning', text })
    }

    const emitDelta = (text: string) => {
      if (!text) return
      recordFirstToken()
      if (emittedTextInPreviousRound && !emittedTextInCurrentRound) {
        emittedTextInCurrentRound = true
        emitEvent({ requestId: req.requestId, type: 'delta', text: `\n\n${text}` })
        return
      }
      emittedTextInCurrentRound = true
      emitEvent({ requestId: req.requestId, type: 'delta', text })
    }

    try {
      const osName = process.platform === 'darwin' ? 'macOS' : process.platform === 'win32' ? 'Windows' : 'Linux'
      const nonSystemMessages = req.messages.filter((m) => m.role !== 'system')
      const activeInjections = collectActiveInjections(
        req.settings,
        nonSystemMessages,
        osName,
        req.modelId
      )

      const systemParts: string[] = []
      if (req.globalSystemPrompt?.trim()) {
        systemParts.push(
          applyPromptVariables(req.globalSystemPrompt.trim(), osName, {
            model: req.modelId,
            user: '用户'
          })
        )
      }
      if (req.settings.systemPrompt?.trim()) {
        systemParts.push(
          applyPromptVariables(req.settings.systemPrompt.trim(), osName, {
            model: req.modelId,
            user: '用户'
          })
        )
      }
      for (const inj of activeInjections) {
        if (inj.position === 'top' && inj.role === 'system') {
          systemParts.push(inj.content)
        }
      }

      // Global Shared Memory injection across all conversations & sub-agents
      const appSettings = deps.store.getSettings()
      if (appSettings.enableGlobalMemory !== false && !req.settings.disableGlobalMemory) {
        const enabledMemories = deps.store
          .getMemories()
          .filter((m) => m.enabled && m.content.trim())
          .sort((a, b) => Number(Boolean(b.pinned)) - Number(Boolean(a.pinned)) || b.updatedAt - a.updatedAt)

        if (enabledMemories.length > 0) {
          const categoryNames: Record<string, string> = {
            project: '项目',
            preference: '偏好',
            fact: '事实',
            character: '设定',
            rule: '规则'
          }
          const lines: string[] = []
          let charBudget = 8000
          for (const mem of enabledMemories.slice(0, 40)) {
            const cat = categoryNames[mem.category] ?? '记忆'
            const pinTag = mem.pinned ? '·置顶' : ''
            const line = `- [${cat}${pinTag}] ${mem.title ? `${mem.title}：` : ''}${mem.content.trim()}`
            if (lines.length > 0 && charBudget - line.length < 0) break
            lines.push(line)
            charBudget -= line.length
          }
          if (lines.length > 0) {
            systemParts.push(
              `[全局共享记忆库（跨对话与子 Agent 自动共享）]\n以下是用户沉淀的持久化跨窗口上下文，请在回答时自然衔接，无需用户重复说明：\n${lines.join('\n')}`
            )
          }
        }
      }

      const lastUserMsg = [...req.messages].reverse().find((m) => m.role === 'user')
      const lastUserText = lastUserMsg?.content?.trim() ?? ''

      let searchCitations: SearchCitation[] | undefined
      let kbCitations: KBCitation[] | undefined

      if (req.settings.enableSearch && lastUserText && !ctrl.signal.aborted) {
        const tc: ToolCallRecord = {
          id: randomUUID(),
          name: 'web_search',
          source: 'search',
          args: { query: lastUserText, provider: req.webSearchConfig.provider },
          status: 'running'
        }
        emitEvent({ requestId: req.requestId, type: 'tool-call', toolCall: tc })
        const t0 = Date.now()
        try {
          const searchRes = await executeWebSearch(lastUserText, req.webSearchConfig, ctrl.signal)
          searchCitations = searchRes.citations
          emitEvent({
            requestId: req.requestId,
            type: 'tool-call',
            toolCall: {
              ...tc,
              status: 'success',
              durationMs: Date.now() - t0,
              result: `检索到 ${searchRes.citations.length} 条结果`
            }
          })
          emitEvent({ requestId: req.requestId, type: 'citations', searchCitations })
          if (searchRes.contextText) {
            systemParts.push(
              `[实时联网搜索参考资料]\n以下是与用户问题相关的最新网页检索结果，回答时可参考并标明来源：\n\n${searchRes.contextText}`
            )
          }
        } catch (err) {
          emitEvent({
            requestId: req.requestId,
            type: 'tool-call',
            toolCall: {
              ...tc,
              status: 'error',
              durationMs: Date.now() - t0,
              result: err instanceof Error ? err.message : String(err)
            }
          })
        }
      }

      if (req.settings.kbIds && req.settings.kbIds.length > 0 && lastUserText && !ctrl.signal.aborted) {
        const tc: ToolCallRecord = {
          id: randomUUID(),
          name: 'knowledge_search',
          source: 'kb',
          args: { query: lastUserText, kbIds: req.settings.kbIds },
          status: 'running'
        }
        emitEvent({ requestId: req.requestId, type: 'tool-call', toolCall: tc })
        const t0 = Date.now()
        try {
          const hits = await searchKB(deps.store, req.settings.kbIds, lastUserText, 6, ctrl.signal)
          kbCitations = hits.map((h) => ({
            kbId: h.kbId,
            kbName: h.kbName,
            docName: h.docName,
            content: h.content,
            score: h.score
          }))
          emitEvent({
            requestId: req.requestId,
            type: 'tool-call',
            toolCall: {
              ...tc,
              status: 'success',
              durationMs: Date.now() - t0,
              result: `命中 ${hits.length} 段本地知识切片`
            }
          })
          emitEvent({ requestId: req.requestId, type: 'citations', kbCitations })
          if (hits.length > 0) {
            const kbText = hits
              .map(
                (h, i) =>
                  `[知识库 ${i + 1}] (${h.kbName} / ${h.docName}, 相关度 ${h.score})\n${h.content}`
              )
              .join('\n\n---\n\n')
            systemParts.push(
              `[本地知识库检索参考资料]\n请优先结合以下本地知识库片段准确作答：\n\n${kbText}`
            )
          }
        } catch (err) {
          emitEvent({
            requestId: req.requestId,
            type: 'tool-call',
            toolCall: {
              ...tc,
              status: 'error',
              durationMs: Date.now() - t0,
              result: err instanceof Error ? err.message : String(err)
            }
          })
        }
      }

      const unifiedTools: UnifiedToolDef[] = []
      const mcpEnabledIds = req.settings.mcpServerIds ?? []
      if (mcpEnabledIds.length > 0) {
        const mcpTools = deps.mcpManager.getAllEnabledTools(mcpEnabledIds)
        mcpTools.forEach((item, idx) => {
          unifiedTools.push({
            apiName: `mcp_${idx}_${sanitizeToolName(item.tool.name)}`,
            displayName: item.tool.name,
            description: `[MCP:${item.serverName}] ${item.tool.description ?? item.tool.name}`,
            parameters: item.tool.inputSchema ?? { type: 'object', properties: {} },
            kind: 'mcp',
            serverId: item.serverId,
            serverName: item.serverName,
            originalName: item.tool.name
          })
        })
      }

      if (req.settings.workDir) {
        systemParts.push(
          `[Work 工作区模式已开启]\n授权工作目录：${req.settings.workDir}\n你可以使用 work_* 工具浏览、读取、搜索、修改文件或在工作区内执行命令。`
        )
        for (const def of WORK_TOOL_DEFINITIONS) {
          unifiedTools.push({
            apiName: `work_${def.name}`,
            displayName: def.name,
            description: def.description,
            parameters: def.parameters,
            kind: 'work',
            originalName: def.name
          })
        }
      }

      // Extract any system messages embedded in req.messages into systemParts
      for (const m of req.messages) {
        if (m.role === 'system' && m.content?.trim()) {
          systemParts.push(m.content.trim())
        }
      }

      const combinedSystemPrompt = systemParts.join('\n\n')
      const maxContext = req.settings.contextMessages ?? 20
      const trimmedMessages =
        maxContext > 0 && nonSystemMessages.length > maxContext
          ? nonSystemMessages.slice(-maxContext)
          : [...nonSystemMessages]

      const filteredMessages = trimmedMessages.filter(
        (m) =>
          m.role === 'user' ||
          (m.role === 'assistant' && Boolean(m.content?.trim()))
      )

      // Keep the latest 2 assistant messages verbatim so active H5 cards/templates stay intact;
      // in older assistant messages, trim bulky <style>/<script> boilerplate (>400 chars) to save tokens
      // while preserving all HTML data, structure, stats, and narrative.
      const compactOldHtmlBoilerplate = (raw: string): string => {
        if (!/<(?:style|script)[\s>]/i.test(raw)) return raw
        return raw
          .replace(/<style\b[^>]*>([\s\S]*?)<\/style>/gi, (m, inner: string) =>
            inner.length > 400 ? '<style>/* CSS样式已省略 */</style>' : m
          )
          .replace(/<script\b[^>]*>([\s\S]*?)<\/script>/gi, (m, inner: string) =>
            inner.length > 400 ? '<script>/* JS脚本已省略 */</script>' : m
          )
      }

      let assistantSeenFromEnd = 0
      const compactedFlags = new Array<boolean>(filteredMessages.length).fill(false)
      for (let i = filteredMessages.length - 1; i >= 0; i--) {
        if (filteredMessages[i].role === 'assistant') {
          assistantSeenFromEnd += 1
          if (assistantSeenFromEnd > 2) {
            compactedFlags[i] = true
          }
        }
      }

      const baseLoopMessages: LoopMsg[] = filteredMessages.map((m, i) =>
        m.role === 'user'
          ? { role: 'user', msg: m }
          : {
              role: 'assistant',
              content: compactedFlags[i] ? compactOldHtmlBoilerplate(m.content) : m.content
            }
      )

      const slotBuckets = new Map<number, LoopMsg[]>()
      const addAtSlot = (slotIdx: number, msg: LoopMsg) => {
        const arr = slotBuckets.get(slotIdx) ?? []
        arr.push(msg)
        slotBuckets.set(slotIdx, arr)
      }

      for (const inj of activeInjections) {
        if (inj.position === 'top' && inj.role === 'system') continue
        if (inj.position === 'top') {
          addAtSlot(0, injectionToLoopMsg(inj))
        } else if (inj.position === 'bottom') {
          addAtSlot(baseLoopMessages.length, injectionToLoopMsg(inj))
        } else {
          const slot = Math.max(0, baseLoopMessages.length - inj.depth)
          addAtSlot(slot, injectionToLoopMsg(inj))
        }
      }

      const loopMessages: LoopMsg[] = []
      for (let idx = 0; idx <= baseLoopMessages.length; idx++) {
        const injectedHere = slotBuckets.get(idx)
        if (injectedHere) loopMessages.push(...injectedHere)
        if (idx < baseLoopMessages.length) {
          loopMessages.push(baseLoopMessages[idx])
        }
      }

      const maxRounds = unifiedTools.length > 0 ? 8 : 1

      for (let round = 0; round < maxRounds; round++) {
        if (ctrl.signal.aborted) break

        emittedTextInCurrentRound = false
        // On the final round, omit tools so the model outputs a final text response
        const roundTools = round === maxRounds - 1 ? [] : unifiedTools

        const roundResult = await this.executeSingleRound({
          req,
          systemPrompt: combinedSystemPrompt,
          loopMessages,
          tools: roundTools,
          signal: ctrl.signal,
          onDelta: emitDelta,
          onReasoning: emitReasoning
        })
        if (emittedTextInCurrentRound) {
          emittedTextInPreviousRound = true
        }

        if (ctrl.signal.aborted) break
        if (roundResult.toolCalls.length === 0 || roundTools.length === 0) {
          break
        }

        loopMessages.push({
          role: 'assistant',
          content: roundResult.text,
          reasoning: roundResult.reasoning,
          toolCalls: roundResult.toolCalls,
          ...(roundResult.anthropicBlocks ? { anthropicBlocks: roundResult.anthropicBlocks } : {})
        })

        for (const call of roundResult.toolCalls) {
          if (ctrl.signal.aborted) break
          const toolDef = unifiedTools.find((t) => t.apiName === call.apiName)
          const tcRecord: ToolCallRecord = {
            id: call.id,
            name: toolDef?.displayName ?? call.apiName,
            source: toolDef?.kind === 'work' ? 'agent' : 'mcp',
            serverName: toolDef?.serverName,
            args: call.args,
            status: 'running'
          }
          emitEvent({ requestId: req.requestId, type: 'tool-call', toolCall: tcRecord })
          const t0 = Date.now()
          let resultStr = ''

          try {
            if (!toolDef) {
              throw new Error(`未找到工具定义: ${call.apiName}`)
            }
            if (toolDef.kind === 'mcp' && toolDef.serverId) {
              resultStr = await deps.mcpManager.callTool(
                toolDef.serverId,
                toolDef.originalName,
                call.args,
                ctrl.signal
              )
            } else if (toolDef.kind === 'work' && req.settings.workDir) {
              resultStr = await executeWorkTool(toolDef.originalName, call.args, {
                workDir: req.settings.workDir,
                autoApproveAgent: Boolean(req.settings.autoApproveAgent),
                signal: ctrl.signal,
                requestApproval: (info) =>
                  deps.requestApproval({
                    requestId: req.requestId,
                    signal: ctrl.signal,
                    ...info
                  })
              })
            }
            emitEvent({
              requestId: req.requestId,
              type: 'tool-call',
              toolCall: {
                ...tcRecord,
                status: 'success',
                durationMs: Date.now() - t0,
                result: resultStr.slice(0, 4000)
              }
            })
          } catch (err) {
            if (ctrl.signal.aborted) {
              resultStr = '已中止'
              emitEvent({
                requestId: req.requestId,
                type: 'tool-call',
                toolCall: {
                  ...tcRecord,
                  status: 'error',
                  durationMs: Date.now() - t0,
                  result: '操作已取消'
                }
              })
              break
            }
            resultStr = `错误: ${err instanceof Error ? err.message : String(err)}`
            emitEvent({
              requestId: req.requestId,
              type: 'tool-call',
              toolCall: {
                ...tcRecord,
                status: 'error',
                durationMs: Date.now() - t0,
                result: resultStr
              }
            })
          }

          loopMessages.push({
            role: 'tool',
            toolCallId: call.id,
            apiName: call.apiName,
            content: resultStr.slice(0, 32000)
          })
        }
      }

      emitEvent({
        requestId: req.requestId,
        type: 'done',
        durationMs: Date.now() - startedAt,
        firstTokenMs,
        reasoningDurationMs:
          reasoningStart !== null && reasoningEnd !== null
            ? Math.max(100, reasoningEnd - reasoningStart)
            : undefined
      })
    } catch (err) {
      if (ctrl.signal.aborted) {
        emitEvent({
          requestId: req.requestId,
          type: 'done',
          durationMs: Date.now() - startedAt,
          firstTokenMs
        })
      } else {
        emitEvent({
          requestId: req.requestId,
          type: 'error',
          error: err instanceof Error ? err.message : String(err)
        })
      }
    } finally {
      this.controllers.delete(req.requestId)
    }
  }

  private async executeSingleRound(params: {
    req: ChatStreamRequest
    systemPrompt: string
    loopMessages: LoopMsg[]
    tools: UnifiedToolDef[]
    signal: AbortSignal
    onDelta: (t: string) => void
    onReasoning: (r: string) => void
  }): Promise<RoundResult> {
    const { req, systemPrompt, loopMessages, tools, signal, onDelta, onReasoning } = params
    const { provider, modelId, settings } = req
    const base = cleanBaseUrl(provider.baseUrl)

    if (provider.protocol === 'anthropic') {
      return this.streamAnthropic({ base, provider, modelId, systemPrompt, loopMessages, tools, settings, signal, onDelta, onReasoning })
    }
    if (provider.protocol === 'gemini') {
      return this.streamGemini({ base, provider, modelId, systemPrompt, loopMessages, tools, settings, signal, onDelta, onReasoning })
    }
    if (provider.protocol === 'ollama') {
      return this.streamOllama({ base, provider, modelId, systemPrompt, loopMessages, tools, settings, signal, onDelta, onReasoning })
    }
    if (provider.protocol === 'openai-responses') {
      return this.streamOpenAIResponses({ base, provider, modelId, systemPrompt, loopMessages, tools, settings, signal, onDelta, onReasoning })
    }
    return this.streamOpenAIChat({ base, provider, modelId, systemPrompt, loopMessages, tools, settings, signal, onDelta, onReasoning })
  }

  private async streamOpenAIChat(params: {
    base: string
    provider: ProviderConfig
    modelId: string
    systemPrompt: string
    loopMessages: LoopMsg[]
    tools: UnifiedToolDef[]
    settings: ChatStreamRequest['settings']
    signal: AbortSignal
    onDelta: (t: string) => void
    onReasoning: (r: string) => void
  }): Promise<RoundResult> {
    const { base, provider, modelId, systemPrompt, loopMessages, tools, settings, signal, onDelta, onReasoning } = params
    const apiMessages: Array<Record<string, unknown>> = []
    if (systemPrompt) apiMessages.push({ role: 'system', content: systemPrompt })

    for (const item of loopMessages) {
      if (item.role === 'system') {
        apiMessages.push({ role: 'system', content: item.content })
      } else if (item.role === 'user') {
        const text = buildUserTextWithAttachments(item.msg)
        const images = (item.msg.attachments ?? []).filter((a) => a.type === 'image' && a.dataUrl)
        if (images.length > 0) {
          apiMessages.push({
            role: 'user',
            content: [
              { type: 'text', text: text || '请查看图片' },
              ...images.map((img) => ({ type: 'image_url', image_url: { url: img.dataUrl! } }))
            ]
          })
        } else {
          apiMessages.push({ role: 'user', content: text })
        }
      } else if (item.role === 'assistant') {
        if (item.toolCalls && item.toolCalls.length > 0) {
          apiMessages.push({
            role: 'assistant',
            content: item.content || null,
            ...(item.reasoning ? { reasoning_content: item.reasoning } : {}),
            tool_calls: item.toolCalls.map((tc) => ({
              id: tc.id,
              type: 'function',
              function: { name: tc.apiName, arguments: JSON.stringify(tc.args) }
            }))
          })
        } else {
          apiMessages.push({ role: 'assistant', content: item.content })
        }
      } else if (item.role === 'tool') {
        apiMessages.push({ role: 'tool', tool_call_id: item.toolCallId, content: item.content })
      }
    }

    const isReasoningModel = isOpenAIReasoningModel(modelId)
    const body: Record<string, unknown> = {
      model: modelId,
      messages: apiMessages,
      stream: true
    }
    if (!isReasoningModel) {
      if (settings.temperature !== undefined) body.temperature = settings.temperature
      if (settings.topP !== undefined) body.top_p = settings.topP
    }
    if (settings.maxTokens !== undefined && settings.maxTokens > 0) {
      if (isReasoningModel) body.max_completion_tokens = settings.maxTokens
      else body.max_tokens = settings.maxTokens
    }
    if (tools.length > 0) {
      body.tools = tools.map((t) => ({
        type: 'function',
        function: { name: t.apiName, description: t.description, parameters: t.parameters }
      }))
    }

    const res = await fetch(`${base}/chat/completions`, {
      method: 'POST',
      headers: buildHeaders(provider),
      body: JSON.stringify(body),
      signal: combineSignals(signal, 180000)
    })

    if (!res.ok) {
      const errText = await res.text().catch(() => '')
      throw new Error(`OpenAI 接口错误 HTTP ${res.status}: ${errText.slice(0, 400)}`)
    }

    let fullText = ''
    let fullReasoning = ''
    const splitter = new ThinkTagSplitter()
    const toolAcc = new Map<string, { order: number; id: string; name: string; argsText: string }>()
    let nextSlot = 0
    let lastAutoKey: string | null = null

    await readSSEStream(res, (_, data) => {
      if (data === '[DONE]') return
      let json: {
        error?: { message?: string } | string
        choices?: Array<{
          delta?: {
            content?: string | null
            reasoning_content?: string | null
            reasoning?: string | null
            tool_calls?: Array<{
              index?: number
              id?: string
              function?: { name?: string; arguments?: string }
            }>
          }
        }>
      }
      try {
        json = JSON.parse(data)
      } catch {
        return
      }
      if (json.error) {
        const msg = typeof json.error === 'string' ? json.error : json.error.message || JSON.stringify(json.error)
        throw new Error(`上游流式报错: ${msg}`)
      }
      const delta = json.choices?.[0]?.delta
      if (!delta) return

      const r = delta.reasoning_content || delta.reasoning
      if (r) {
        fullReasoning += r
        onReasoning(r)
      }
      if (delta.content) {
        splitter.push(
          delta.content,
          (t) => {
            fullText += t
            onDelta(t)
          },
          (thinkChunk) => {
            fullReasoning += thinkChunk
            onReasoning(thinkChunk)
          }
        )
      }
      if (delta.tool_calls) {
        for (const tc of delta.tool_calls) {
          let mapKey: string
          let order: number
          if (tc.index !== undefined) {
            mapKey = `idx_${tc.index}`
            order = tc.index
            lastAutoKey = mapKey
          } else if (tc.id) {
            mapKey = `id_${tc.id}`
            order = toolAcc.get(mapKey)?.order ?? nextSlot++
            lastAutoKey = mapKey
          } else if (lastAutoKey && !tc.function?.name) {
            mapKey = lastAutoKey
            order = toolAcc.get(mapKey)?.order ?? nextSlot
          } else {
            order = nextSlot++
            mapKey = `auto_${order}`
            lastAutoKey = mapKey
          }
          const prev = toolAcc.get(mapKey) ?? {
            order,
            id: tc.id || randomUUID(),
            name: '',
            argsText: ''
          }
          if (tc.id) prev.id = tc.id
          if (tc.function?.name) prev.name += tc.function.name
          if (tc.function?.arguments) prev.argsText += tc.function.arguments
          toolAcc.set(mapKey, prev)
        }
      }
    })

    splitter.flush(
      (t) => {
        fullText += t
        onDelta(t)
      },
      (r) => {
        fullReasoning += r
        onReasoning(r)
      }
    )

    const toolCalls: ParsedToolCall[] = Array.from(toolAcc.values())
      .sort((a, b) => a.order - b.order)
      .map((t) => {
        let args: Record<string, unknown> = {}
        if (t.argsText.trim()) {
          try {
            args = JSON.parse(t.argsText) as Record<string, unknown>
          } catch {
            throw new Error(`模型工具 "${t.name}" 返回的参数 JSON 解析失败`)
          }
        }
        return { id: t.id, apiName: t.name, args }
      })

    return { text: fullText, reasoning: fullReasoning, toolCalls }
  }

  private async streamOpenAIResponses(params: {
    base: string
    provider: ProviderConfig
    modelId: string
    systemPrompt: string
    loopMessages: LoopMsg[]
    tools: UnifiedToolDef[]
    settings: ChatStreamRequest['settings']
    signal: AbortSignal
    onDelta: (t: string) => void
    onReasoning: (r: string) => void
  }): Promise<RoundResult> {
    const { base, provider, modelId, systemPrompt, loopMessages, tools, settings, signal, onDelta, onReasoning } = params
    const input: Array<Record<string, unknown>> = []
    for (const item of loopMessages) {
      if (item.role === 'system') {
        input.push({ role: 'system', content: item.content })
      } else if (item.role === 'user') {
        const text = buildUserTextWithAttachments(item.msg)
        const images = (item.msg.attachments ?? []).filter((a) => a.type === 'image' && a.dataUrl)
        if (images.length > 0) {
          input.push({
            role: 'user',
            content: [
              { type: 'input_text', text: text || '请查看图片' },
              ...images.map((img) => ({ type: 'input_image', image_url: img.dataUrl! }))
            ]
          })
        } else {
          input.push({ role: 'user', content: text })
        }
      } else if (item.role === 'assistant') {
        if (item.content) input.push({ role: 'assistant', content: item.content })
        for (const tc of item.toolCalls ?? []) {
          input.push({
            type: 'function_call',
            call_id: tc.id,
            name: tc.apiName,
            arguments: JSON.stringify(tc.args)
          })
        }
      } else if (item.role === 'tool') {
        input.push({ type: 'function_call_output', call_id: item.toolCallId, output: item.content })
      }
    }

    const body: Record<string, unknown> = {
      model: modelId,
      input,
      stream: true,
      store: false
    }
    if (systemPrompt) body.instructions = systemPrompt
    if (!isOpenAIReasoningModel(modelId)) {
      if (settings.temperature !== undefined) body.temperature = settings.temperature
      if (settings.topP !== undefined) body.top_p = settings.topP
    }
    if (settings.maxTokens !== undefined && settings.maxTokens > 0) {
      body.max_output_tokens = settings.maxTokens
    }
    if (tools.length > 0) {
      body.tools = tools.map((t) => ({
        type: 'function',
        name: t.apiName,
        description: t.description,
        parameters: t.parameters
      }))
    }

    const res = await fetch(`${base}/responses`, {
      method: 'POST',
      headers: buildHeaders(provider),
      body: JSON.stringify(body),
      signal: combineSignals(signal, 180000)
    })
    if (!res.ok) {
      const errText = await res.text().catch(() => '')
      throw new Error(`Responses 接口错误 HTTP ${res.status}: ${errText.slice(0, 400)}`)
    }

    let fullText = ''
    let fullReasoning = ''
    const toolCalls: ParsedToolCall[] = []

    await readSSEStream(res, (evName, data) => {
      if (data === '[DONE]') return
      let json: Record<string, unknown>
      try {
        json = JSON.parse(data)
      } catch {
        return
      }
      const type = String(json.type || evName)
      if (type === 'error' || type === 'response.failed' || json.error) {
        const errObj = json.error as { message?: string } | string | undefined
        const respErr = (json.response as { error?: { message?: string } } | undefined)?.error
        const msg =
          (typeof errObj === 'string' ? errObj : errObj?.message) ||
          respErr?.message ||
          String(json.message || 'Responses 流式请求失败')
        throw new Error(msg)
      }
      if (type === 'response.output_text.delta' && typeof json.delta === 'string') {
        fullText += json.delta
        onDelta(json.delta)
      } else if (type === 'response.reasoning_summary_text.delta' && typeof json.delta === 'string') {
        fullReasoning += json.delta
        onReasoning(json.delta)
      } else if (type === 'response.output_item.done') {
        const item = json.item as { type?: string; call_id?: string; name?: string; arguments?: string } | undefined
        if (item?.type === 'function_call' && item.name) {
          let args: Record<string, unknown> = {}
          if (item.arguments?.trim()) {
            try {
              args = JSON.parse(item.arguments) as Record<string, unknown>
            } catch {
              throw new Error(`工具 "${item.name}" 参数 JSON 解析失败`)
            }
          }
          toolCalls.push({ id: item.call_id || randomUUID(), apiName: item.name, args })
        }
      }
    })

    return { text: fullText, reasoning: fullReasoning, toolCalls }
  }

  private async streamAnthropic(params: {
    base: string
    provider: ProviderConfig
    modelId: string
    systemPrompt: string
    loopMessages: LoopMsg[]
    tools: UnifiedToolDef[]
    settings: ChatStreamRequest['settings']
    signal: AbortSignal
    onDelta: (t: string) => void
    onReasoning: (r: string) => void
  }): Promise<RoundResult> {
    const { base, provider, modelId, systemPrompt, loopMessages, tools, settings, signal, onDelta, onReasoning } = params
    const messages: Array<{ role: 'user' | 'assistant'; content: unknown }> = []

    const pushAnthropicTurn = (role: 'user' | 'assistant', content: string | Array<Record<string, unknown>>) => {
      const prev = messages[messages.length - 1]
      if (prev && prev.role === role) {
        const prevBlocks: Array<Record<string, unknown>> =
          typeof prev.content === 'string'
            ? [{ type: 'text', text: prev.content }]
            : (prev.content as Array<Record<string, unknown>>)
        const nextBlocks: Array<Record<string, unknown>> =
          typeof content === 'string' ? [{ type: 'text', text: content }] : content
        prev.content = [...prevBlocks, ...nextBlocks]
        return
      }
      messages.push({ role, content })
    }

    for (let i = 0; i < loopMessages.length; i++) {
      const item = loopMessages[i]
      if (item.role === 'system') {
        pushAnthropicTurn('user', `[系统指令]\n${item.content}`)
      } else if (item.role === 'user') {
        const text = buildUserTextWithAttachments(item.msg) || ' '
        const images = (item.msg.attachments ?? []).filter((a) => a.type === 'image' && a.dataUrl)
        if (images.length > 0) {
          const blocks: Array<Record<string, unknown>> = images
            .map((img) => parseDataUrl(img.dataUrl!))
            .filter((x): x is { mimeType: string; base64: string } => Boolean(x))
            .map((parsed) => ({
              type: 'image',
              source: { type: 'base64', media_type: parsed.mimeType, data: parsed.base64 }
            }))
          blocks.push({ type: 'text', text: text.trim() || '请查看图片' })
          pushAnthropicTurn('user', blocks)
        } else {
          pushAnthropicTurn('user', text)
        }
      } else if (item.role === 'assistant') {
        if (item.anthropicBlocks && item.anthropicBlocks.length > 0) {
          pushAnthropicTurn('assistant', item.anthropicBlocks)
        } else if (item.toolCalls && item.toolCalls.length > 0) {
          const blocks: Array<Record<string, unknown>> = []
          if (item.content) blocks.push({ type: 'text', text: item.content })
          for (const tc of item.toolCalls) {
            blocks.push({ type: 'tool_use', id: tc.id, name: tc.apiName, input: tc.args })
          }
          pushAnthropicTurn('assistant', blocks)
        } else if (item.content) {
          pushAnthropicTurn('assistant', item.content)
        }
      } else if (item.role === 'tool') {
        const toolResultBlocks: Array<Record<string, unknown>> = []
        while (i < loopMessages.length && loopMessages[i].role === 'tool') {
          const tItem = loopMessages[i] as Extract<LoopMsg, { role: 'tool' }>
          toolResultBlocks.push({
            type: 'tool_result',
            tool_use_id: tItem.toolCallId,
            content: tItem.content || '(empty)'
          })
          i++
        }
        i-- // outer loop will increment
        pushAnthropicTurn('user', toolResultBlocks)
      }
    }

    if (messages.length > 0 && messages[0].role !== 'user') {
      messages.unshift({ role: 'user', content: ' ' })
    }

    const maxTokens = settings.maxTokens && settings.maxTokens > 0 ? settings.maxTokens : 8192
    const body: Record<string, unknown> = {
      model: modelId,
      max_tokens: maxTokens,
      messages,
      stream: true
    }
    if (systemPrompt) body.system = systemPrompt
    if (settings.enableThinking) {
      const budget = Math.max(1024, Math.min(maxTokens - 256, 4096))
      if (maxTokens > 1280) {
        body.thinking = { type: 'enabled', budget_tokens: budget }
      }
    } else {
      if (settings.temperature !== undefined) body.temperature = settings.temperature
      if (settings.topP !== undefined) body.top_p = settings.topP
    }
    if (tools.length > 0) {
      body.tools = tools.map((t) => ({
        name: t.apiName,
        description: t.description,
        input_schema: t.parameters
      }))
    }

    const res = await fetch(`${base}/messages`, {
      method: 'POST',
      headers: buildHeaders(provider),
      body: JSON.stringify(body),
      signal: combineSignals(signal, 180000)
    })

    if (!res.ok) {
      const errText = await res.text().catch(() => '')
      throw new Error(`Claude 接口错误 HTTP ${res.status}: ${errText.slice(0, 400)}`)
    }

    let fullText = ''
    let fullReasoning = ''
    const blockAcc = new Map<
      number,
      | { kind: 'text'; text: string }
      | { kind: 'thinking'; thinking: string; signature: string }
      | { kind: 'redacted_thinking'; data: string }
      | { kind: 'tool_use'; id: string; name: string; inputJson: string }
    >()

    await readSSEStream(res, (_, data) => {
      let json: {
        type?: string
        error?: { message?: string; type?: string }
        index?: number
        content_block?: { type?: string; id?: string; name?: string; text?: string; thinking?: string; signature?: string; data?: string }
        delta?: { type?: string; text?: string; thinking?: string; signature?: string; partial_json?: string }
      }
      try {
        json = JSON.parse(data)
      } catch {
        return
      }
      if (json.type === 'error' || json.error) {
        throw new Error(`Claude 流式报错: ${json.error?.message || json.error?.type || 'unknown error'}`)
      }
      const idx = json.index ?? 0
      if (json.type === 'content_block_start' && json.content_block) {
        const cb = json.content_block
        if (cb.type === 'tool_use') {
          blockAcc.set(idx, {
            kind: 'tool_use',
            id: cb.id || randomUUID(),
            name: cb.name || '',
            inputJson: ''
          })
        } else if (cb.type === 'thinking') {
          blockAcc.set(idx, {
            kind: 'thinking',
            thinking: cb.thinking || '',
            signature: cb.signature || ''
          })
          if (cb.thinking) {
            fullReasoning += cb.thinking
            onReasoning(cb.thinking)
          }
        } else if (cb.type === 'redacted_thinking') {
          blockAcc.set(idx, {
            kind: 'redacted_thinking',
            data: cb.data || ''
          })
        } else if (cb.type === 'text') {
          blockAcc.set(idx, {
            kind: 'text',
            text: cb.text || ''
          })
          if (cb.text) {
            fullText += cb.text
            onDelta(cb.text)
          }
        }
      } else if (json.type === 'content_block_delta' && json.delta) {
        const acc = blockAcc.get(idx)
        if (json.delta.type === 'text_delta' && json.delta.text) {
          fullText += json.delta.text
          onDelta(json.delta.text)
          if (acc?.kind === 'text') acc.text += json.delta.text
          else if (!acc) blockAcc.set(idx, { kind: 'text', text: json.delta.text })
        } else if (json.delta.type === 'thinking_delta' && json.delta.thinking) {
          fullReasoning += json.delta.thinking
          onReasoning(json.delta.thinking)
          if (acc?.kind === 'thinking') acc.thinking += json.delta.thinking
          else if (!acc) blockAcc.set(idx, { kind: 'thinking', thinking: json.delta.thinking, signature: '' })
        } else if (json.delta.type === 'signature_delta' && json.delta.signature) {
          if (acc?.kind === 'thinking') acc.signature += json.delta.signature
        } else if (json.delta.type === 'input_json_delta' && json.delta.partial_json) {
          if (acc?.kind === 'tool_use') acc.inputJson += json.delta.partial_json
        }
      }
    })

    const toolCalls: ParsedToolCall[] = []
    const anthropicBlocks: Array<Record<string, unknown>> = []

    for (const [, block] of Array.from(blockAcc.entries()).sort(([a], [b]) => a - b)) {
      if (block.kind === 'thinking') {
        if (block.thinking || block.signature) {
          anthropicBlocks.push({
            type: 'thinking',
            thinking: block.thinking,
            ...(block.signature ? { signature: block.signature } : {})
          })
        }
      } else if (block.kind === 'redacted_thinking') {
        if (block.data) {
          anthropicBlocks.push({ type: 'redacted_thinking', data: block.data })
        }
      } else if (block.kind === 'text') {
        if (block.text) {
          anthropicBlocks.push({ type: 'text', text: block.text })
        }
      } else if (block.kind === 'tool_use') {
        let args: Record<string, unknown> = {}
        if (block.inputJson.trim()) {
          try {
            args = JSON.parse(block.inputJson) as Record<string, unknown>
          } catch {
            throw new Error(`Claude 工具 "${block.name}" 参数 JSON 解析失败`)
          }
        }
        toolCalls.push({ id: block.id, apiName: block.name, args })
        anthropicBlocks.push({
          type: 'tool_use',
          id: block.id,
          name: block.name,
          input: args
        })
      }
    }

    return {
      text: fullText,
      reasoning: fullReasoning,
      toolCalls,
      ...(anthropicBlocks.length > 0 ? { anthropicBlocks } : {})
    }
  }

  private async streamGemini(params: {
    base: string
    provider: ProviderConfig
    modelId: string
    systemPrompt: string
    loopMessages: LoopMsg[]
    tools: UnifiedToolDef[]
    settings: ChatStreamRequest['settings']
    signal: AbortSignal
    onDelta: (t: string) => void
    onReasoning: (r: string) => void
  }): Promise<RoundResult> {
    const { base, provider, modelId, systemPrompt, loopMessages, tools, settings, signal, onDelta, onReasoning } = params
    const contents: Array<{ role: 'user' | 'model'; parts: Array<Record<string, unknown>> }> = []

    const pushGeminiTurn = (role: 'user' | 'model', parts: Array<Record<string, unknown>>) => {
      if (parts.length === 0) return
      const prev = contents[contents.length - 1]
      if (prev && prev.role === role) {
        prev.parts.push(...parts)
        return
      }
      contents.push({ role, parts })
    }

    for (let i = 0; i < loopMessages.length; i++) {
      const item = loopMessages[i]
      if (item.role === 'system') {
        pushGeminiTurn('user', [{ text: `[系统指令]\n${item.content}` }])
      } else if (item.role === 'user') {
        const text = buildUserTextWithAttachments(item.msg)
        const parts: Array<Record<string, unknown>> = [{ text: text || '请查看图片' }]
        for (const att of item.msg.attachments ?? []) {
          if (att.type === 'image' && att.dataUrl) {
            const parsed = parseDataUrl(att.dataUrl)
            if (parsed) {
              parts.push({ inlineData: { mimeType: parsed.mimeType, data: parsed.base64 } })
            }
          }
        }
        pushGeminiTurn('user', parts)
      } else if (item.role === 'assistant') {
        const parts: Array<Record<string, unknown>> = []
        if (item.content) parts.push({ text: item.content })
        for (const tc of item.toolCalls ?? []) {
          parts.push({
            functionCall: { name: tc.apiName, args: tc.args },
            ...(tc.thoughtSignature ? { thoughtSignature: tc.thoughtSignature } : {})
          })
        }
        pushGeminiTurn('model', parts)
      } else if (item.role === 'tool') {
        const fnParts: Array<Record<string, unknown>> = []
        while (i < loopMessages.length && loopMessages[i].role === 'tool') {
          const tItem = loopMessages[i] as Extract<LoopMsg, { role: 'tool' }>
          fnParts.push({
            functionResponse: {
              name: tItem.apiName,
              response: { result: tItem.content }
            }
          })
          i++
        }
        i--
        pushGeminiTurn('user', fnParts)
      }
    }

    if (contents.length > 0 && contents[0].role !== 'user') {
      contents.unshift({ role: 'user', parts: [{ text: ' ' }] })
    }

    const body: Record<string, unknown> = { contents }
    if (systemPrompt) {
      body.systemInstruction = { parts: [{ text: systemPrompt }] }
    }
    const generationConfig: Record<string, unknown> = {}
    if (settings.temperature !== undefined) generationConfig.temperature = settings.temperature
    if (settings.topP !== undefined) generationConfig.topP = settings.topP
    if (settings.maxTokens !== undefined && settings.maxTokens > 0) {
      generationConfig.maxOutputTokens = settings.maxTokens
    }
    if (Object.keys(generationConfig).length > 0) body.generationConfig = generationConfig
    if (tools.length > 0) {
      body.tools = [
        {
          functionDeclarations: tools.map((t) => {
            const cleanSchema = sanitizeGeminiSchema(t.parameters)
            return {
              name: t.apiName,
              description: t.description,
              ...(cleanSchema ? { parameters: cleanSchema } : {})
            }
          })
        }
      ]
    }

    const url = `${base}/models/${encodeURIComponent(modelId)}:streamGenerateContent?alt=sse`
    const res = await fetch(url, {
      method: 'POST',
      headers: buildHeaders(provider),
      body: JSON.stringify(body),
      signal: combineSignals(signal, 180000)
    })

    if (!res.ok) {
      const errText = await res.text().catch(() => '')
      throw new Error(`Gemini 接口错误 HTTP ${res.status}: ${errText.slice(0, 400)}`)
    }

    let fullText = ''
    let fullReasoning = ''
    const toolCalls: ParsedToolCall[] = []

    await readSSEStream(res, (_, data) => {
      let json: {
        error?: { message?: string }
        promptFeedback?: { blockReason?: string }
        candidates?: Array<{
          finishReason?: string
          content?: {
            parts?: Array<{
              text?: string
              thought?: boolean
              thoughtSignature?: string
              functionCall?: { name: string; args?: Record<string, unknown> }
            }>
          }
        }>
      }
      try {
        json = JSON.parse(data)
      } catch {
        return
      }
      if (json.error) {
        throw new Error(`Gemini 流式报错: ${json.error.message || 'unknown error'}`)
      }
      if (json.promptFeedback?.blockReason) {
        throw new Error(`Gemini 请求被安全策略拦截: ${json.promptFeedback.blockReason}`)
      }
      const cand = json.candidates?.[0]
      if (cand?.finishReason === 'SAFETY' || cand?.finishReason === 'RECITATION') {
        throw new Error(`Gemini 生成中止 (${cand.finishReason})`)
      }
      const parts = cand?.content?.parts ?? []
      for (const p of parts) {
        if (p.text) {
          if (p.thought) {
            fullReasoning += p.text
            onReasoning(p.text)
          } else {
            fullText += p.text
            onDelta(p.text)
          }
        }
        if (p.functionCall?.name) {
          toolCalls.push({
            id: randomUUID(),
            apiName: p.functionCall.name,
            args: p.functionCall.args ?? {},
            ...(p.thoughtSignature ? { thoughtSignature: p.thoughtSignature } : {})
          })
        }
      }
    })

    return { text: fullText, reasoning: fullReasoning, toolCalls }
  }

  private async streamOllama(params: {
    base: string
    provider: ProviderConfig
    modelId: string
    systemPrompt: string
    loopMessages: LoopMsg[]
    tools: UnifiedToolDef[]
    settings: ChatStreamRequest['settings']
    signal: AbortSignal
    onDelta: (t: string) => void
    onReasoning: (r: string) => void
  }): Promise<RoundResult> {
    const { base, provider, modelId, systemPrompt, loopMessages, tools, settings, signal, onDelta, onReasoning } = params
    const messages: Array<Record<string, unknown>> = []
    if (systemPrompt) messages.push({ role: 'system', content: systemPrompt })

    for (const item of loopMessages) {
      if (item.role === 'system') {
        messages.push({ role: 'system', content: item.content })
      } else if (item.role === 'user') {
        const images = (item.msg.attachments ?? [])
          .filter((a) => a.type === 'image' && a.dataUrl)
          .map((a) => parseDataUrl(a.dataUrl!)?.base64)
          .filter((b): b is string => Boolean(b))
        messages.push({
          role: 'user',
          content: buildUserTextWithAttachments(item.msg),
          ...(images.length > 0 ? { images } : {})
        })
      } else if (item.role === 'assistant') {
        if (item.toolCalls && item.toolCalls.length > 0) {
          messages.push({
            role: 'assistant',
            content: item.content || '',
            tool_calls: item.toolCalls.map((tc) => ({
              function: { name: tc.apiName, arguments: tc.args }
            }))
          })
        } else {
          messages.push({ role: 'assistant', content: item.content })
        }
      } else if (item.role === 'tool') {
        messages.push({
          role: 'tool',
          tool_name: item.apiName,
          content: item.content
        })
      }
    }

    const body: Record<string, unknown> = {
      model: modelId,
      messages,
      stream: true,
      options: {
        ...(settings.temperature !== undefined ? { temperature: settings.temperature } : {}),
        ...(settings.topP !== undefined ? { top_p: settings.topP } : {}),
        ...(settings.maxTokens !== undefined && settings.maxTokens > 0
          ? { num_predict: settings.maxTokens }
          : {})
      }
    }
    if (tools.length > 0) {
      body.tools = tools.map((t) => ({
        type: 'function',
        function: { name: t.apiName, description: t.description, parameters: t.parameters }
      }))
    }

    const res = await fetch(`${base}/api/chat`, {
      method: 'POST',
      headers: buildHeaders(provider),
      body: JSON.stringify(body),
      signal: combineSignals(signal, 180000)
    })
    if (!res.ok) {
      const errText = await res.text().catch(() => '')
      throw new Error(`Ollama 接口错误 HTTP ${res.status}: ${errText.slice(0, 400)}`)
    }
    if (!res.body) throw new Error('Ollama 响应体为空')

    let fullText = ''
    let fullReasoning = ''
    const toolCalls: ParsedToolCall[] = []
    const splitter = new ThinkTagSplitter()

    const reader = res.body.getReader()
    const decoder = new TextDecoder('utf-8')
    let buf = ''

    const handleLine = (line: string) => {
      if (!line.trim()) return
      let json: {
        error?: string
        message?: {
          content?: string
          thinking?: string
          tool_calls?: Array<{ function?: { name: string; arguments?: Record<string, unknown> } }>
        }
      }
      try {
        json = JSON.parse(line)
      } catch {
        return
      }
      if (json.error) {
        throw new Error(`Ollama 流式报错: ${json.error}`)
      }
      if (json.message?.thinking) {
        fullReasoning += json.message.thinking
        onReasoning(json.message.thinking)
      }
      if (json.message?.content) {
        splitter.push(
          json.message.content,
          (t) => {
            fullText += t
            onDelta(t)
          },
          (r) => {
            fullReasoning += r
            onReasoning(r)
          }
        )
      }
      for (const tc of json.message?.tool_calls ?? []) {
        if (tc.function?.name) {
          toolCalls.push({
            id: randomUUID(),
            apiName: tc.function.name,
            args: tc.function.arguments ?? {}
          })
        }
      }
    }

    try {
      while (true) {
        const { done, value } = await reader.read()
        if (done) {
          buf += decoder.decode()
          break
        }
        buf += decoder.decode(value, { stream: true })
        const lines = buf.split(/\r?\n/)
        buf = lines.pop() ?? ''
        for (const line of lines) handleLine(line)
      }
      if (buf) handleLine(buf)
    } finally {
      try {
        await reader.cancel().catch(() => {})
      } finally {
        reader.releaseLock()
      }
    }

    splitter.flush(
      (t) => {
        fullText += t
        onDelta(t)
      },
      (r) => {
        fullReasoning += r
        onReasoning(r)
      }
    )

    return { text: fullText, reasoning: fullReasoning, toolCalls }
  }
}
