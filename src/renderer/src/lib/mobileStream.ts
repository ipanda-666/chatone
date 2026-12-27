import { applyPromptVariables } from '@shared/presets'
import {
  applySafeRegexRulesOutsideCode,
  buildUserTextWithAttachments,
  collectActiveInjections,
  compactOldHtmlBoilerplate,
  formatTurnNoteBlock,
  sanitizeUserMessageForPrompt,
  selectMemoriesAndTablesForInjection
} from '@shared/promptAssembly'
import type {
  ChatMessage,
  ChatStreamEvent,
  ChatStreamRequest,
  KBCitation,
  ModelInfo,
  ProviderConfig,
  SearchCitation,
  ToolCallRecord
} from '@shared/types'
import { executeWebSearchMobile, searchKBMobile, type MobileMCPManager } from './mobileExtras'
import { corsSafeHttp, isNativeMobile, streamFetchWithCorsFallback } from './mobileHttp'
import type { MobileStore } from './mobileStore'

interface UnifiedToolDef {
  apiName: string
  displayName: string
  description: string
  parameters: Record<string, unknown>
  serverId: string
  serverName: string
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

const STREAM_REQUEST_TIMEOUT_MS = 180_000

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function createTimedSignal(
  parent: AbortSignal,
  timeoutMs: number
): { signal: AbortSignal; didTimeout: () => boolean; dispose: () => void } {
  const ctrl = new AbortController()
  let timedOut = false
  const onParentAbort = () => {
    ctrl.abort(parent.reason ?? new DOMException('Aborted', 'AbortError'))
  }
  if (parent.aborted) {
    ctrl.abort(parent.reason ?? new DOMException('Aborted', 'AbortError'))
  } else {
    parent.addEventListener('abort', onParentAbort, { once: true })
  }
  const timer = setTimeout(() => {
    if (!ctrl.signal.aborted) {
      timedOut = true
      ctrl.abort(new DOMException(`请求超时 (${Math.round(timeoutMs / 1000)}s)`, 'TimeoutError'))
    }
  }, timeoutMs)
  return {
    signal: ctrl.signal,
    didTimeout: () => timedOut,
    dispose: () => {
      clearTimeout(timer)
      parent.removeEventListener('abort', onParentAbort)
    }
  }
}

function raceWithAbort<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) {
    return Promise.reject(new DOMException('Aborted', 'AbortError'))
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => {
      reject(new DOMException('Aborted', 'AbortError'))
    }
    signal.addEventListener('abort', onAbort, { once: true })
    promise.then(
      (val) => {
        signal.removeEventListener('abort', onAbort)
        resolve(val)
      },
      (err) => {
        signal.removeEventListener('abort', onAbort)
        reject(err)
      }
    )
  })
}

function parseToolArgs(raw: string, toolName: string): Record<string, unknown> {
  const trimmed = raw.trim()
  if (!trimmed) return {}
  try {
    const parsed = JSON.parse(trimmed) as unknown
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>
    }
    throw new Error('工具参数必须是 JSON 对象')
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err)
    throw new Error(`工具 ${toolName || 'unknown'} 参数解析失败: ${reason}`)
  }
}

function uid(): string {
  return typeof crypto !== 'undefined' && crypto.randomUUID
    ? crypto.randomUUID()
    : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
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
  } else if (provider.apiKey) {
    headers['Authorization'] = `Bearer ${provider.apiKey}`
  }
  return headers
}

function parseDataUrl(dataUrl: string): { mimeType: string; base64: string } | null {
  const m = dataUrl.match(/^data:([^;,]+)(?:;[^,]*)?;base64,([\s\S]+)$/)
  if (!m) return null
  return { mimeType: m[1].trim(), base64: m[2].replace(/\s+/g, '') }
}

function sanitizeToolName(raw: string): string {
  return raw.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 44)
}

function isOpenAIReasoningModel(modelId: string): boolean {
  const lower = modelId.toLowerCase()
  return /^o[1-9](?:$|[-_])/.test(lower) || lower.includes('/o1') || lower.includes('/o3') || lower.includes('/o4')
}

function sanitizeGeminiSchema(schema: unknown): Record<string, unknown> | undefined {
  if (!schema || typeof schema !== 'object' || Array.isArray(schema)) return undefined
  const out: Record<string, unknown> = {}
  const skip = new Set(['$schema', '$id', '$ref', '$defs', 'definitions', 'additionalProperties', 'default', 'examples', 'title'])
  for (const [k, v] of Object.entries(schema as Record<string, unknown>)) {
    if (skip.has(k)) continue
    if (k === 'properties' && v && typeof v === 'object' && !Array.isArray(v)) {
      const props: Record<string, unknown> = {}
      for (const [pk, pv] of Object.entries(v as Record<string, unknown>)) {
        const sub = sanitizeGeminiSchema(pv)
        if (sub) props[pk] = sub
      }
      out.properties = props
    } else if (k === 'items') {
      const sub = sanitizeGeminiSchema(v)
      if (sub) out.items = sub
    } else {
      out[k] = v
    }
  }
  if (out.type === 'object' && out.properties && Object.keys(out.properties as object).length === 0) {
    return undefined
  }
  return out
}

class ThinkTagSplitter {
  private inThink = false
  private buffer = ''
  push(chunk: string, onText: (t: string) => void, onReasoning: (r: string) => void): void {
    this.buffer += chunk
    while (this.buffer.length > 0) {
      if (!this.inThink) {
        const openIdx = this.buffer.indexOf('<think>')
        const closeIdx = this.buffer.indexOf('</think>')
        if (closeIdx !== -1 && (openIdx === -1 || closeIdx < openIdx)) {
          if (closeIdx > 0) onText(this.buffer.slice(0, closeIdx))
          this.buffer = this.buffer.slice(closeIdx + 8)
          continue
        }
        if (openIdx === -1) {
          const safe = Math.max(0, this.buffer.length - 8)
          if (safe > 0) {
            onText(this.buffer.slice(0, safe))
            this.buffer = this.buffer.slice(safe)
          }
          break
        }
        if (openIdx > 0) onText(this.buffer.slice(0, openIdx))
        this.buffer = this.buffer.slice(openIdx + 7)
        this.inThink = true
      } else {
        const closeIdx = this.buffer.indexOf('</think>')
        if (closeIdx === -1) {
          const safe = Math.max(0, this.buffer.length - 8)
          if (safe > 0) {
            onReasoning(this.buffer.slice(0, safe))
            this.buffer = this.buffer.slice(safe)
          }
          break
        }
        if (closeIdx > 0) onReasoning(this.buffer.slice(0, closeIdx))
        this.buffer = this.buffer.slice(closeIdx + 8)
        this.inThink = false
      }
    }
  }
  flush(onText: (t: string) => void, onReasoning: (r: string) => void): void {
    const cleaned = this.buffer.replace(/<\/?think>/g, '')
    if (cleaned) {
      if (this.inThink) onReasoning(cleaned)
      else onText(cleaned)
    }
    this.buffer = ''
  }
}

async function readSSEStream(response: Response, onEvent: (event: string, data: string) => void): Promise<void> {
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
    if (line === '') flushEvent()
    else if (line.startsWith('event:')) currentEvent = line.slice(6).trim()
    else if (line.startsWith('data:')) dataLines.push(line.slice(5).trimStart())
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
      for (const l of lines) processLine(l)
    }
    if (buf) for (const l of buf.split(/\r?\n/)) processLine(l)
    flushEvent()
  } finally {
    await reader.cancel().catch(() => {})
    reader.releaseLock()
  }
}

export async function fetchProviderModelsMobile(provider: ProviderConfig): Promise<ModelInfo[]> {
  const base = cleanBaseUrl(provider.baseUrl)
  if (!base) throw new Error('服务商 Base URL 不能为空')

  if (provider.protocol === 'ollama') {
    const res = await corsSafeHttp(`${base}/api/tags`, { headers: buildHeaders(provider), timeoutMs: 10000 })
    if (!res.ok) throw new Error(`Ollama 连接失败: HTTP ${res.status}`)
    const data = JSON.parse(res.text) as { models?: Array<{ name: string; model?: string }> }
    return (data.models ?? []).map((m) => ({
      id: m.name || m.model || '',
      name: m.name || m.model || '',
      capabilities: { tools: true }
    }))
  }

  if (provider.protocol === 'gemini') {
    if (!provider.apiKey) throw new Error('Gemini 需要填写 API Key 才能拉取模型列表')
    const res = await corsSafeHttp(`${base}/models`, { headers: buildHeaders(provider), timeoutMs: 12000 })
    if (!res.ok) throw new Error(`Gemini 拉取模型失败: HTTP ${res.status}`)
    const data = JSON.parse(res.text) as {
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

  const res = await corsSafeHttp(`${base}/models`, { headers: buildHeaders(provider), timeoutMs: 12000 })
  if (!res.ok) throw new Error(`拉取模型失败: HTTP ${res.status}${res.text ? ` - ${res.text.slice(0, 160)}` : ''}`)
  const data = JSON.parse(res.text) as { data?: Array<{ id: string; display_name?: string }> }
  return (data.data ?? []).map((m) => {
    const lower = m.id.toLowerCase()
    return {
      id: m.id,
      name: m.display_name || m.id,
      capabilities: {
        vision: lower.includes('4o') || lower.includes('vision') || lower.includes('vl') || lower.includes('4.1') || lower.includes('gemini') || lower.includes('claude'),
        reasoning: lower.includes('r1') || lower.includes('o1') || lower.includes('o3') || lower.includes('o4') || lower.includes('reason') || lower.includes('think'),
        tools: !lower.includes('embedding') && !lower.includes('bge'),
        embedding: lower.includes('embed') || lower.includes('bge')
      }
    }
  })
}

export async function testProviderConnectionMobile(
  provider: ProviderConfig
): Promise<{ ok: boolean; latencyMs: number; message: string; models?: ModelInfo[] }> {
  const t0 = Date.now()
  try {
    const models = await fetchProviderModelsMobile(provider)
    const latencyMs = Date.now() - t0
    return { ok: true, latencyMs, message: `连接成功！探测到 ${models.length} 个可用模型（耗时 ${latencyMs}ms）`, models }
  } catch (err) {
    return { ok: false, latencyMs: Date.now() - t0, message: err instanceof Error ? err.message : String(err) }
  }
}

export class MobileStreamEngine {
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
    deps: { store: MobileStore; mcpManager: MobileMCPManager }
  ): Promise<void> {
    const ctrl = new AbortController()
    this.controllers.set(req.requestId, ctrl)
    const startedAt = Date.now()
    let reasoningStart: number | null = null
    let reasoningEnd: number | null = null
    let firstTokenMs: number | undefined
    let emittedTextInPrevRound = false
    let emittedTextInCurrRound = false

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
      if (emittedTextInPrevRound && !emittedTextInCurrRound) {
        emittedTextInCurrRound = true
        emitEvent({ requestId: req.requestId, type: 'delta', text: `\n\n${text}` })
        return
      }
      emittedTextInCurrRound = true
      emitEvent({ requestId: req.requestId, type: 'delta', text })
    }

    try {
      const osName = isNativeMobile() ? 'Android' : 'Mobile Web'
      const nonSystemMessages = req.messages.filter((m) => m.role !== 'system')
      const { injections: activeInjections } = collectActiveInjections(
        req.settings,
        nonSystemMessages,
        osName,
        req.modelId
      )
      const systemParts: string[] = []

      if (req.globalSystemPrompt?.trim()) {
        systemParts.push(applyPromptVariables(req.globalSystemPrompt.trim(), osName, { model: req.modelId, user: '用户' }))
      }
      if (req.settings.systemPrompt?.trim()) {
        systemParts.push(applyPromptVariables(req.settings.systemPrompt.trim(), osName, { model: req.modelId, user: '用户' }))
      }
      for (const inj of activeInjections) {
        if (inj.position === 'top' && inj.role === 'system') systemParts.push(inj.content)
      }

      const snap = await deps.store.ensureLoaded()
      const { memoryStats: memSelection, tableStats } = selectMemoriesAndTablesForInjection(
        snap.memories ?? [],
        req.memoryTables,
        req.conversationId,
        snap.settings.enableGlobalMemory !== false,
        Boolean(req.settings.disableGlobalMemory),
        {
          maxCount: snap.settings.memoryMaxCount,
          charBudget: snap.settings.memoryCharBudget
        }
      )
      if (memSelection.local.promptText) systemParts.push(memSelection.local.promptText)
      if (tableStats.promptText) systemParts.push(tableStats.promptText)
      if (memSelection.global.promptText) systemParts.push(memSelection.global.promptText)

      const lastUserText = [...req.messages].reverse().find((m) => m.role === 'user')?.content?.trim() ?? ''
      let searchCitations: SearchCitation[] | undefined
      let kbCitations: KBCitation[] | undefined

      if (req.settings.enableSearch && lastUserText && !ctrl.signal.aborted) {
        const tc: ToolCallRecord = { id: uid(), name: 'web_search', source: 'search', args: { query: lastUserText }, status: 'running' }
        emitEvent({ requestId: req.requestId, type: 'tool-call', toolCall: tc })
        const t0 = Date.now()
        try {
          const res = await executeWebSearchMobile(lastUserText, req.webSearchConfig)
          searchCitations = res.citations
          emitEvent({ requestId: req.requestId, type: 'tool-call', toolCall: { ...tc, status: 'success', durationMs: Date.now() - t0, result: `检索到 ${res.citations.length} 条结果` } })
          emitEvent({ requestId: req.requestId, type: 'citations', searchCitations })
          if (res.contextText) systemParts.push(`[实时联网搜索参考资料]\n${res.contextText}`)
        } catch (err) {
          emitEvent({ requestId: req.requestId, type: 'tool-call', toolCall: { ...tc, status: 'error', durationMs: Date.now() - t0, result: err instanceof Error ? err.message : String(err) } })
        }
      }

      if (req.settings.kbIds?.length && lastUserText && !ctrl.signal.aborted) {
        const tc: ToolCallRecord = { id: uid(), name: 'knowledge_search', source: 'kb', args: { query: lastUserText }, status: 'running' }
        emitEvent({ requestId: req.requestId, type: 'tool-call', toolCall: tc })
        const t0 = Date.now()
        try {
          const hits = await searchKBMobile(deps.store, req.settings.kbIds, lastUserText, 6)
          kbCitations = hits.map((h) => ({ kbId: h.kbId, kbName: h.kbName, docName: h.docName, content: h.content, score: h.score }))
          emitEvent({ requestId: req.requestId, type: 'tool-call', toolCall: { ...tc, status: 'success', durationMs: Date.now() - t0, result: `命中 ${hits.length} 段本地知识切片` } })
          emitEvent({ requestId: req.requestId, type: 'citations', kbCitations })
          if (hits.length > 0) {
            systemParts.push(`[本地知识库检索参考资料]\n${hits.map((h, i) => `[知识库 ${i + 1}] (${h.kbName}/${h.docName})\n${h.content}`).join('\n\n')}`)
          }
        } catch (err) {
          emitEvent({ requestId: req.requestId, type: 'tool-call', toolCall: { ...tc, status: 'error', durationMs: Date.now() - t0, result: err instanceof Error ? err.message : String(err) } })
        }
      }

      const unifiedTools: UnifiedToolDef[] = []
      if (req.settings.mcpServerIds?.length) {
        deps.mcpManager.getEnabledTools(req.settings.mcpServerIds).forEach((item, idx) => {
          unifiedTools.push({
            apiName: `mcp_${idx}_${sanitizeToolName(item.tool.name)}`,
            displayName: item.tool.name,
            description: `[MCP:${item.serverName}] ${item.tool.description ?? item.tool.name}`,
            parameters: item.tool.inputSchema ?? { type: 'object', properties: {} },
            serverId: item.serverId,
            serverName: item.serverName,
            originalName: item.tool.name
          })
        })
      }

      for (const m of req.messages) {
        if (m.role === 'system' && m.content?.trim()) systemParts.push(m.content.trim())
      }

      const turnNoteBlock = formatTurnNoteBlock(req.turnNote)
      if (turnNoteBlock) systemParts.push(turnNoteBlock)

      const combinedRegexRules = [
        ...(snap.settings.regexRules ?? []),
        ...(req.settings.regexRules ?? [])
      ]

      const maxCtx = req.settings.contextMessages ?? 20
      const trimmed = maxCtx > 0 && nonSystemMessages.length > maxCtx ? nonSystemMessages.slice(-maxCtx) : [...nonSystemMessages]
      const filtered = trimmed.filter((m) => m.role === 'user' || (m.role === 'assistant' && Boolean(m.content?.trim())))

      let assistantSeen = 0
      const compactFlags = new Array<boolean>(filtered.length).fill(false)
      for (let i = filtered.length - 1; i >= 0; i--) {
        if (filtered[i].role === 'assistant' && ++assistantSeen > 2) compactFlags[i] = true
      }

      const baseLoop: LoopMsg[] = filtered.map((m, i) => {
        if (m.role === 'user') {
          return {
            role: 'user',
            msg: sanitizeUserMessageForPrompt(m, combinedRegexRules).msg
          }
        }
        const raw = compactFlags[i] ? compactOldHtmlBoilerplate(m.content) : m.content
        const transformed = applySafeRegexRulesOutsideCode(raw, combinedRegexRules, 'prompt').output
        return { role: 'assistant', content: transformed }
      })

      const slots = new Map<number, LoopMsg[]>()
      const addSlot = (idx: number, msg: LoopMsg) => {
        const arr = slots.get(idx) ?? []
        arr.push(msg)
        slots.set(idx, arr)
      }
      for (const inj of activeInjections) {
        if (inj.position === 'top' && inj.role === 'system') continue
        const msg: LoopMsg =
          inj.role === 'user'
            ? { role: 'user', msg: { id: uid(), role: 'user', content: inj.content, createdAt: Date.now() } }
            : inj.role === 'assistant'
              ? { role: 'assistant', content: inj.content }
              : { role: 'system', content: inj.content }
        if (inj.position === 'top') addSlot(0, msg)
        else if (inj.position === 'bottom') addSlot(baseLoop.length, msg)
        else addSlot(Math.max(0, baseLoop.length - inj.depth), msg)
      }

      const loopMessages: LoopMsg[] = []
      for (let i = 0; i <= baseLoop.length; i++) {
        if (slots.has(i)) loopMessages.push(...slots.get(i)!)
        if (i < baseLoop.length) loopMessages.push(baseLoop[i])
      }

      const combinedSystem = systemParts.join('\n\n')
      const maxRounds = unifiedTools.length > 0 ? 8 : 1

      for (let round = 0; round < maxRounds; round++) {
        if (ctrl.signal.aborted) break
        emittedTextInCurrRound = false
        const roundTools = round === maxRounds - 1 ? [] : unifiedTools
        const roundResult = await this.executeRound({
          req,
          systemPrompt: combinedSystem,
          loopMessages,
          tools: roundTools,
          signal: ctrl.signal,
          onDelta: emitDelta,
          onReasoning: emitReasoning
        })
        if (emittedTextInCurrRound) emittedTextInPrevRound = true
        if (ctrl.signal.aborted || roundResult.toolCalls.length === 0 || roundTools.length === 0) break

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
          const tcRec: ToolCallRecord = {
            id: call.id,
            name: toolDef?.displayName ?? call.apiName,
            source: 'mcp',
            serverName: toolDef?.serverName,
            args: call.args,
            status: 'running'
          }
          emitEvent({ requestId: req.requestId, type: 'tool-call', toolCall: tcRec })
          const t0 = Date.now()
          let resultStr = ''
          try {
            if (!toolDef) throw new Error(`未找到工具: ${call.apiName}`)
            resultStr = await raceWithAbort(
              deps.mcpManager.callTool(toolDef.serverId, toolDef.originalName, call.args, ctrl.signal),
              ctrl.signal
            )
            if (ctrl.signal.aborted) break
            emitEvent({ requestId: req.requestId, type: 'tool-call', toolCall: { ...tcRec, status: 'success', durationMs: Date.now() - t0, result: resultStr.slice(0, 4000) } })
          } catch (err) {
            if (ctrl.signal.aborted) break
            resultStr = `错误: ${err instanceof Error ? err.message : String(err)}`
            emitEvent({ requestId: req.requestId, type: 'tool-call', toolCall: { ...tcRec, status: 'error', durationMs: Date.now() - t0, result: resultStr } })
          }
          if (ctrl.signal.aborted) break
          loopMessages.push({ role: 'tool', toolCallId: call.id, apiName: call.apiName, content: resultStr.slice(0, 32000) })
        }
      }

      emitEvent({
        requestId: req.requestId,
        type: 'done',
        durationMs: Date.now() - startedAt,
        firstTokenMs,
        reasoningDurationMs: reasoningStart && reasoningEnd ? Math.max(100, reasoningEnd - reasoningStart) : undefined
      })
    } catch (err) {
      if (ctrl.signal.aborted) {
        emitEvent({ requestId: req.requestId, type: 'done', durationMs: Date.now() - startedAt, firstTokenMs })
      } else {
        emitEvent({ requestId: req.requestId, type: 'error', error: err instanceof Error ? err.message : String(err) })
      }
    } finally {
      this.controllers.delete(req.requestId)
    }
  }

  private async executeRound(params: {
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

    if (provider.protocol === 'anthropic') return this.streamAnthropic({ base, provider, modelId, systemPrompt, loopMessages, tools, settings, signal, onDelta, onReasoning })
    if (provider.protocol === 'gemini') return this.streamGemini({ base, provider, modelId, systemPrompt, loopMessages, tools, settings, signal, onDelta, onReasoning })
    if (provider.protocol === 'ollama') return this.streamOllama({ base, provider, modelId, systemPrompt, loopMessages, tools, settings, signal, onDelta, onReasoning })
    if (provider.protocol === 'openai-responses') return this.streamOpenAIResponses({ base, provider, modelId, systemPrompt, loopMessages, tools, settings, signal, onDelta, onReasoning })
    return this.streamOpenAIChat({ base, provider, modelId, systemPrompt, loopMessages, tools, settings, signal, onDelta, onReasoning })
  }

  private async streamOpenAIChat(p: {
    base: string; provider: ProviderConfig; modelId: string; systemPrompt: string; loopMessages: LoopMsg[]; tools: UnifiedToolDef[]; settings: ChatStreamRequest['settings']; signal: AbortSignal; onDelta: (t: string) => void; onReasoning: (r: string) => void
  }): Promise<RoundResult> {
    const apiMessages: Array<Record<string, unknown>> = []
    if (p.systemPrompt) apiMessages.push({ role: 'system', content: p.systemPrompt })
    for (const item of p.loopMessages) {
      if (item.role === 'system') apiMessages.push({ role: 'system', content: item.content })
      else if (item.role === 'user') {
        const text = buildUserTextWithAttachments(item.msg)
        const images = (item.msg.attachments ?? []).filter((a) => a.type === 'image' && a.dataUrl)
        apiMessages.push(images.length > 0 ? { role: 'user', content: [{ type: 'text', text: text || '请查看图片' }, ...images.map((i) => ({ type: 'image_url', image_url: { url: i.dataUrl! } }))] } : { role: 'user', content: text })
      } else if (item.role === 'assistant') {
        apiMessages.push(item.toolCalls?.length ? { role: 'assistant', content: item.content || null, ...(item.reasoning ? { reasoning_content: item.reasoning } : {}), tool_calls: item.toolCalls.map((tc) => ({ id: tc.id, type: 'function', function: { name: tc.apiName, arguments: JSON.stringify(tc.args) } })) } : { role: 'assistant', content: item.content })
      } else apiMessages.push({ role: 'tool', tool_call_id: item.toolCallId, content: item.content })
    }
    const isR = isOpenAIReasoningModel(p.modelId)
    const body: Record<string, unknown> = { model: p.modelId, messages: apiMessages, stream: true }
    if (!isR) {
      if (p.settings.temperature !== undefined) body.temperature = p.settings.temperature
      if (p.settings.topP !== undefined) body.top_p = p.settings.topP
    }
    if (p.settings.maxTokens && p.settings.maxTokens > 0) {
      body[isR ? 'max_completion_tokens' : 'max_tokens'] = p.settings.maxTokens
    }
    if (p.tools.length) body.tools = p.tools.map((t) => ({ type: 'function', function: { name: t.apiName, description: t.description, parameters: t.parameters } }))

    const timed = createTimedSignal(p.signal, STREAM_REQUEST_TIMEOUT_MS)
    try {
      const res = await streamFetchWithCorsFallback(`${p.base}/chat/completions`, {
        method: 'POST',
        headers: buildHeaders(p.provider),
        body: JSON.stringify(body),
        signal: timed.signal,
        timeoutMs: STREAM_REQUEST_TIMEOUT_MS
      })
      if (!res.ok) throw new Error(`OpenAI 接口错误 HTTP ${res.status}: ${(await res.text().catch(() => '')).slice(0, 300)}`)

      let fullText = '', fullReasoning = ''
      const splitter = new ThinkTagSplitter()
      const toolAcc = new Map<string, { order: number; id: string; name: string; argsText: string }>()
      let nextSlot = 0
      let lastAutoKey: string | null = null
      await readSSEStream(res, (_, data) => {
        if (data === '[DONE]') return
        let json: { error?: { message?: string } | string; choices?: Array<{ delta?: { content?: string | null; reasoning_content?: string | null; reasoning?: string | null; tool_calls?: Array<{ index?: number; id?: string; function?: { name?: string; arguments?: string } }> } }> }
        try { json = JSON.parse(data) } catch { return }
        if (json.error) throw new Error(typeof json.error === 'string' ? json.error : json.error.message || '流式错误')
        const delta = json.choices?.[0]?.delta
        if (!delta) return
        const r = delta.reasoning_content || delta.reasoning
        if (r) { fullReasoning += r; p.onReasoning(r) }
        if (delta.content) splitter.push(delta.content, (t) => { fullText += t; p.onDelta(t) }, (th) => { fullReasoning += th; p.onReasoning(th) })
        for (const tc of delta.tool_calls ?? []) {
          let key: string
          let order: number
          if (tc.index !== undefined) {
            key = `i_${tc.index}`
            order = tc.index
            lastAutoKey = key
          } else if (tc.id) {
            key = `id_${tc.id}`
            order = toolAcc.get(key)?.order ?? nextSlot++
            lastAutoKey = key
          } else if (lastAutoKey && !tc.function?.name) {
            key = lastAutoKey
            order = toolAcc.get(key)?.order ?? nextSlot
          } else {
            order = nextSlot++
            key = `a_${order}`
            lastAutoKey = key
          }
          const prev = toolAcc.get(key) ?? { order, id: tc.id || uid(), name: '', argsText: '' }
          if (tc.id) prev.id = tc.id
          if (tc.function?.name) prev.name += tc.function.name
          if (tc.function?.arguments) prev.argsText += tc.function.arguments
          toolAcc.set(key, prev)
        }
      })
      splitter.flush((t) => { fullText += t; p.onDelta(t) }, (th) => { fullReasoning += th; p.onReasoning(th) })
      const toolCalls: ParsedToolCall[] = Array.from(toolAcc.values())
        .sort((a, b) => a.order - b.order)
        .map((t) => ({ id: t.id, apiName: t.name, args: parseToolArgs(t.argsText, t.name) }))
      return { text: fullText, reasoning: fullReasoning, toolCalls }
    } catch (err) {
      if (timed.didTimeout() && !p.signal.aborted) {
        throw new Error(`OpenAI 请求超时 (${STREAM_REQUEST_TIMEOUT_MS / 1000}s)`)
      }
      throw err
    } finally {
      timed.dispose()
    }
  }

  private async streamOpenAIResponses(p: {
    base: string; provider: ProviderConfig; modelId: string; systemPrompt: string; loopMessages: LoopMsg[]; tools: UnifiedToolDef[]; settings: ChatStreamRequest['settings']; signal: AbortSignal; onDelta: (t: string) => void; onReasoning: (r: string) => void
  }): Promise<RoundResult> {
    const input: Array<Record<string, unknown>> = []
    for (const item of p.loopMessages) {
      if (item.role === 'system') input.push({ role: 'system', content: item.content })
      else if (item.role === 'user') {
        const text = buildUserTextWithAttachments(item.msg)
        const images = (item.msg.attachments ?? []).filter((a) => a.type === 'image' && a.dataUrl)
        input.push(images.length ? { role: 'user', content: [{ type: 'input_text', text: text || '请查看图片' }, ...images.map((i) => ({ type: 'input_image', image_url: i.dataUrl! }))] } : { role: 'user', content: text })
      } else if (item.role === 'assistant') {
        if (item.content) input.push({ role: 'assistant', content: item.content })
        for (const tc of item.toolCalls ?? []) input.push({ type: 'function_call', call_id: tc.id, name: tc.apiName, arguments: JSON.stringify(tc.args) })
      } else input.push({ type: 'function_call_output', call_id: item.toolCallId, output: item.content })
    }
    const body: Record<string, unknown> = { model: p.modelId, input, stream: true, store: false }
    if (p.systemPrompt) body.instructions = p.systemPrompt
    if (!isOpenAIReasoningModel(p.modelId)) {
      if (p.settings.temperature !== undefined) body.temperature = p.settings.temperature
      if (p.settings.topP !== undefined) body.top_p = p.settings.topP
    }
    if (p.settings.maxTokens && p.settings.maxTokens > 0) body.max_output_tokens = p.settings.maxTokens
    if (p.tools.length) body.tools = p.tools.map((t) => ({ type: 'function', name: t.apiName, description: t.description, parameters: t.parameters }))
    const timed = createTimedSignal(p.signal, STREAM_REQUEST_TIMEOUT_MS)
    try {
      const res = await streamFetchWithCorsFallback(`${p.base}/responses`, {
        method: 'POST',
        headers: buildHeaders(p.provider),
        body: JSON.stringify(body),
        signal: timed.signal,
        timeoutMs: STREAM_REQUEST_TIMEOUT_MS
      })
      if (!res.ok) throw new Error(`Responses 接口错误 HTTP ${res.status}: ${(await res.text().catch(() => '')).slice(0, 300)}`)
      let fullText = '', fullReasoning = ''
      const toolCalls: ParsedToolCall[] = []
      await readSSEStream(res, (ev, data) => {
        if (data === '[DONE]') return
        let json: Record<string, unknown>
        try { json = JSON.parse(data) } catch { return }
        const type = String(json.type || ev)
        if (type === 'error' || type === 'response.failed' || json.error) {
          const errObj = json.error as { message?: string } | string | undefined
          const respErr = (json.response as { error?: { message?: string } } | undefined)?.error
          const msg =
            (typeof errObj === 'string' ? errObj : errObj?.message) ||
            respErr?.message ||
            (typeof json.message === 'string' && json.message) ||
            'Responses 请求失败'
          throw new Error(msg)
        }
        if (type === 'response.output_text.delta' && typeof json.delta === 'string') { fullText += json.delta; p.onDelta(json.delta) }
        else if (type === 'response.reasoning_summary_text.delta' && typeof json.delta === 'string') { fullReasoning += json.delta; p.onReasoning(json.delta) }
        else if (type === 'response.output_item.done') {
          const item = json.item as { type?: string; call_id?: string; name?: string; arguments?: string } | undefined
          if (item?.type === 'function_call' && item.name) {
            toolCalls.push({ id: item.call_id || uid(), apiName: item.name, args: parseToolArgs(item.arguments ?? '', item.name) })
          }
        }
      })
      return { text: fullText, reasoning: fullReasoning, toolCalls }
    } catch (err) {
      if (timed.didTimeout() && !p.signal.aborted) {
        throw new Error(`Responses 请求超时 (${STREAM_REQUEST_TIMEOUT_MS / 1000}s)`)
      }
      throw err
    } finally {
      timed.dispose()
    }
  }

  private async streamAnthropic(p: {
    base: string; provider: ProviderConfig; modelId: string; systemPrompt: string; loopMessages: LoopMsg[]; tools: UnifiedToolDef[]; settings: ChatStreamRequest['settings']; signal: AbortSignal; onDelta: (t: string) => void; onReasoning: (r: string) => void
  }): Promise<RoundResult> {
    const messages: Array<{ role: 'user' | 'assistant'; content: unknown }> = []
    const pushTurn = (role: 'user' | 'assistant', content: string | Array<Record<string, unknown>>) => {
      const prev = messages[messages.length - 1]
      if (prev && prev.role === role) {
        const a = typeof prev.content === 'string' ? [{ type: 'text', text: prev.content }] : (prev.content as Array<Record<string, unknown>>)
        const b = typeof content === 'string' ? [{ type: 'text', text: content }] : content
        prev.content = [...a, ...b]
      } else messages.push({ role, content })
    }
    for (let i = 0; i < p.loopMessages.length; i++) {
      const item = p.loopMessages[i]
      if (item.role === 'system') pushTurn('user', `[系统指令]\n${item.content}`)
      else if (item.role === 'user') {
        const text = buildUserTextWithAttachments(item.msg) || ' '
        const imgs = (item.msg.attachments ?? []).filter((a) => a.type === 'image' && a.dataUrl).map((a) => parseDataUrl(a.dataUrl!)).filter((x): x is { mimeType: string; base64: string } => Boolean(x))
        pushTurn('user', imgs.length ? [...imgs.map((x) => ({ type: 'image', source: { type: 'base64', media_type: x.mimeType, data: x.base64 } })), { type: 'text', text: text.trim() || '请查看图片' }] : text)
      } else if (item.role === 'assistant') {
        if (item.anthropicBlocks?.length) {
          pushTurn('assistant', item.anthropicBlocks)
        } else if (item.toolCalls?.length) {
          const blocks: Array<Record<string, unknown>> = item.content ? [{ type: 'text', text: item.content }] : []
          for (const tc of item.toolCalls) blocks.push({ type: 'tool_use', id: tc.id, name: tc.apiName, input: tc.args })
          pushTurn('assistant', blocks)
        } else if (item.content) pushTurn('assistant', item.content)
      } else {
        const blocks: Array<Record<string, unknown>> = []
        while (i < p.loopMessages.length && p.loopMessages[i].role === 'tool') {
          const ti = p.loopMessages[i] as Extract<LoopMsg, { role: 'tool' }>
          blocks.push({ type: 'tool_result', tool_use_id: ti.toolCallId, content: ti.content || '(empty)' })
          i++
        }
        i--
        pushTurn('user', blocks)
      }
    }
    if (messages[0]?.role !== 'user') messages.unshift({ role: 'user', content: ' ' })
    const maxTokens = p.settings.maxTokens && p.settings.maxTokens > 0 ? p.settings.maxTokens : 8192
    const body: Record<string, unknown> = { model: p.modelId, max_tokens: maxTokens, messages, stream: true }
    if (p.systemPrompt) body.system = p.systemPrompt
    if (p.settings.enableThinking && maxTokens > 1280) body.thinking = { type: 'enabled', budget_tokens: Math.max(1024, Math.min(maxTokens - 256, 4096)) }
    else {
      if (p.settings.temperature !== undefined) body.temperature = p.settings.temperature
      if (p.settings.topP !== undefined) body.top_p = p.settings.topP
    }
    if (p.tools.length) body.tools = p.tools.map((t) => ({ name: t.apiName, description: t.description, input_schema: t.parameters }))
    const timed = createTimedSignal(p.signal, STREAM_REQUEST_TIMEOUT_MS)
    try {
      const res = await streamFetchWithCorsFallback(`${p.base}/messages`, {
        method: 'POST',
        headers: buildHeaders(p.provider),
        body: JSON.stringify(body),
        signal: timed.signal,
        timeoutMs: STREAM_REQUEST_TIMEOUT_MS
      })
      if (!res.ok) throw new Error(`Claude 接口错误 HTTP ${res.status}: ${(await res.text().catch(() => '')).slice(0, 300)}`)

      let fullText = '', fullReasoning = ''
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
          error?: { message?: string }
          index?: number
          content_block?: { type?: string; id?: string; name?: string; text?: string; thinking?: string; signature?: string; data?: string }
          delta?: { type?: string; text?: string; thinking?: string; signature?: string; partial_json?: string }
        }
        try { json = JSON.parse(data) } catch { return }
        if (json.type === 'error' || json.error) throw new Error(json.error?.message || 'Claude 流式报错')
        const idx = json.index ?? 0
        if (json.type === 'content_block_start' && json.content_block) {
          const cb = json.content_block
          if (cb.type === 'tool_use') {
            blockAcc.set(idx, { kind: 'tool_use', id: cb.id || uid(), name: cb.name || '', inputJson: '' })
          } else if (cb.type === 'thinking') {
            blockAcc.set(idx, { kind: 'thinking', thinking: cb.thinking || '', signature: cb.signature || '' })
            if (cb.thinking) { fullReasoning += cb.thinking; p.onReasoning(cb.thinking) }
          } else if (cb.type === 'redacted_thinking') {
            blockAcc.set(idx, { kind: 'redacted_thinking', data: cb.data || '' })
          } else if (cb.type === 'text') {
            blockAcc.set(idx, { kind: 'text', text: cb.text || '' })
            if (cb.text) { fullText += cb.text; p.onDelta(cb.text) }
          }
        } else if (json.type === 'content_block_delta' && json.delta) {
          const acc = blockAcc.get(idx)
          if (json.delta.type === 'text_delta' && json.delta.text) {
            fullText += json.delta.text
            p.onDelta(json.delta.text)
            if (acc?.kind === 'text') acc.text += json.delta.text
            else if (!acc) blockAcc.set(idx, { kind: 'text', text: json.delta.text })
          } else if (json.delta.type === 'thinking_delta' && json.delta.thinking) {
            fullReasoning += json.delta.thinking
            p.onReasoning(json.delta.thinking)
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
            anthropicBlocks.push({ type: 'thinking', thinking: block.thinking, ...(block.signature ? { signature: block.signature } : {}) })
          }
        } else if (block.kind === 'redacted_thinking') {
          if (block.data) anthropicBlocks.push({ type: 'redacted_thinking', data: block.data })
        } else if (block.kind === 'text') {
          if (block.text) anthropicBlocks.push({ type: 'text', text: block.text })
        } else if (block.kind === 'tool_use') {
          const args = parseToolArgs(block.inputJson, block.name)
          toolCalls.push({ id: block.id, apiName: block.name, args })
          anthropicBlocks.push({ type: 'tool_use', id: block.id, name: block.name, input: args })
        }
      }
      return {
        text: fullText,
        reasoning: fullReasoning,
        toolCalls,
        ...(anthropicBlocks.length > 0 ? { anthropicBlocks } : {})
      }
    } catch (err) {
      if (timed.didTimeout() && !p.signal.aborted) {
        throw new Error(`Claude 请求超时 (${STREAM_REQUEST_TIMEOUT_MS / 1000}s)`)
      }
      throw err
    } finally {
      timed.dispose()
    }
  }

  private async streamGemini(p: {
    base: string; provider: ProviderConfig; modelId: string; systemPrompt: string; loopMessages: LoopMsg[]; tools: UnifiedToolDef[]; settings: ChatStreamRequest['settings']; signal: AbortSignal; onDelta: (t: string) => void; onReasoning: (r: string) => void
  }): Promise<RoundResult> {
    const contents: Array<{ role: 'user' | 'model'; parts: Array<Record<string, unknown>> }> = []
    const pushTurn = (role: 'user' | 'model', parts: Array<Record<string, unknown>>) => {
      if (!parts.length) return
      const prev = contents[contents.length - 1]
      if (prev && prev.role === role) prev.parts.push(...parts)
      else contents.push({ role, parts })
    }
    for (let i = 0; i < p.loopMessages.length; i++) {
      const item = p.loopMessages[i]
      if (item.role === 'system') pushTurn('user', [{ text: `[系统指令]\n${item.content}` }])
      else if (item.role === 'user') {
        const parts: Array<Record<string, unknown>> = [{ text: buildUserTextWithAttachments(item.msg) || '请查看图片' }]
        for (const att of item.msg.attachments ?? []) {
          if (att.type === 'image' && att.dataUrl) { const x = parseDataUrl(att.dataUrl); if (x) parts.push({ inlineData: { mimeType: x.mimeType, data: x.base64 } }) }
        }
        pushTurn('user', parts)
      } else if (item.role === 'assistant') {
        const parts: Array<Record<string, unknown>> = []
        if (item.content) parts.push({ text: item.content })
        for (const tc of item.toolCalls ?? []) parts.push({ functionCall: { name: tc.apiName, args: tc.args }, ...(tc.thoughtSignature ? { thoughtSignature: tc.thoughtSignature } : {}) })
        pushTurn('model', parts)
      } else {
        const fnParts: Array<Record<string, unknown>> = []
        while (i < p.loopMessages.length && p.loopMessages[i].role === 'tool') {
          const ti = p.loopMessages[i] as Extract<LoopMsg, { role: 'tool' }>
          fnParts.push({ functionResponse: { name: ti.apiName, response: { result: ti.content } } })
          i++
        }
        i--
        pushTurn('user', fnParts)
      }
    }
    if (contents[0]?.role !== 'user') contents.unshift({ role: 'user', parts: [{ text: ' ' }] })
    const body: Record<string, unknown> = { contents }
    if (p.systemPrompt) body.systemInstruction = { parts: [{ text: p.systemPrompt }] }
    const genCfg: Record<string, unknown> = {}
    if (p.settings.temperature !== undefined) genCfg.temperature = p.settings.temperature
    if (p.settings.topP !== undefined) genCfg.topP = p.settings.topP
    if (p.settings.maxTokens && p.settings.maxTokens > 0) genCfg.maxOutputTokens = p.settings.maxTokens
    if (Object.keys(genCfg).length) body.generationConfig = genCfg
    if (p.tools.length) body.tools = [{ functionDeclarations: p.tools.map((t) => ({ name: t.apiName, description: t.description, ...(sanitizeGeminiSchema(t.parameters) ? { parameters: sanitizeGeminiSchema(t.parameters) } : {}) })) }]

    const timed = createTimedSignal(p.signal, STREAM_REQUEST_TIMEOUT_MS)
    try {
      const res = await streamFetchWithCorsFallback(`${p.base}/models/${encodeURIComponent(p.modelId)}:streamGenerateContent?alt=sse`, {
        method: 'POST',
        headers: buildHeaders(p.provider),
        body: JSON.stringify(body),
        signal: timed.signal,
        timeoutMs: STREAM_REQUEST_TIMEOUT_MS
      })
      if (!res.ok) throw new Error(`Gemini 接口错误 HTTP ${res.status}: ${(await res.text().catch(() => '')).slice(0, 300)}`)
      let fullText = '', fullReasoning = ''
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
        try { json = JSON.parse(data) } catch { return }
        if (json.error) throw new Error(json.error.message || 'Gemini 流式报错')
        if (json.promptFeedback?.blockReason) {
          throw new Error(`Gemini 请求被安全策略拦截: ${json.promptFeedback.blockReason}`)
        }
        const cand = json.candidates?.[0]
        if (cand?.finishReason === 'SAFETY' || cand?.finishReason === 'RECITATION') {
          throw new Error(`Gemini 生成中止 (${cand.finishReason})`)
        }
        for (const part of cand?.content?.parts ?? []) {
          if (part.text) { if (part.thought) { fullReasoning += part.text; p.onReasoning(part.text) } else { fullText += part.text; p.onDelta(part.text) } }
          if (part.functionCall?.name) {
            toolCalls.push({
              id: uid(),
              apiName: part.functionCall.name,
              args: isPlainObject(part.functionCall.args) ? part.functionCall.args : {},
              ...(part.thoughtSignature ? { thoughtSignature: part.thoughtSignature } : {})
            })
          }
        }
      })
      return { text: fullText, reasoning: fullReasoning, toolCalls }
    } catch (err) {
      if (timed.didTimeout() && !p.signal.aborted) {
        throw new Error(`Gemini 请求超时 (${STREAM_REQUEST_TIMEOUT_MS / 1000}s)`)
      }
      throw err
    } finally {
      timed.dispose()
    }
  }

  private async streamOllama(p: {
    base: string; provider: ProviderConfig; modelId: string; systemPrompt: string; loopMessages: LoopMsg[]; tools: UnifiedToolDef[]; settings: ChatStreamRequest['settings']; signal: AbortSignal; onDelta: (t: string) => void; onReasoning: (r: string) => void
  }): Promise<RoundResult> {
    const messages: Array<Record<string, unknown>> = []
    if (p.systemPrompt) messages.push({ role: 'system', content: p.systemPrompt })
    for (const item of p.loopMessages) {
      if (item.role === 'system') messages.push({ role: 'system', content: item.content })
      else if (item.role === 'user') {
        const imgs = (item.msg.attachments ?? []).filter((a) => a.type === 'image' && a.dataUrl).map((a) => parseDataUrl(a.dataUrl!)?.base64).filter((b): b is string => Boolean(b))
        messages.push({ role: 'user', content: buildUserTextWithAttachments(item.msg), ...(imgs.length ? { images: imgs } : {}) })
      } else if (item.role === 'assistant') {
        messages.push(item.toolCalls?.length ? { role: 'assistant', content: item.content || '', tool_calls: item.toolCalls.map((tc) => ({ function: { name: tc.apiName, arguments: tc.args } })) } : { role: 'assistant', content: item.content })
      } else messages.push({ role: 'tool', tool_name: item.apiName, content: item.content })
    }
    const body: Record<string, unknown> = {
      model: p.modelId,
      messages,
      stream: true,
      options: {
        ...(p.settings.temperature !== undefined ? { temperature: p.settings.temperature } : {}),
        ...(p.settings.topP !== undefined ? { top_p: p.settings.topP } : {}),
        ...(p.settings.maxTokens && p.settings.maxTokens > 0 ? { num_predict: p.settings.maxTokens } : {})
      }
    }
    if (p.tools.length) body.tools = p.tools.map((t) => ({ type: 'function', function: { name: t.apiName, description: t.description, parameters: t.parameters } }))
    const timed = createTimedSignal(p.signal, STREAM_REQUEST_TIMEOUT_MS)
    try {
      const res = await streamFetchWithCorsFallback(`${p.base}/api/chat`, {
        method: 'POST',
        headers: buildHeaders(p.provider),
        body: JSON.stringify(body),
        signal: timed.signal,
        timeoutMs: STREAM_REQUEST_TIMEOUT_MS
      })
      if (!res.ok || !res.body) throw new Error(`Ollama 接口错误 HTTP ${res.status}`)
      let fullText = '', fullReasoning = ''
      const toolCalls: ParsedToolCall[] = []
      const splitter = new ThinkTagSplitter()
      const reader = res.body.getReader()
      const decoder = new TextDecoder('utf-8')
      let buf = ''
      const handleLine = (line: string) => {
        if (!line.trim()) return
        let json: { error?: string; message?: { content?: string; thinking?: string; tool_calls?: Array<{ function?: { name: string; arguments?: Record<string, unknown> } }> } }
        try { json = JSON.parse(line) } catch { return }
        if (json.error) throw new Error(json.error)
        if (json.message?.thinking) { fullReasoning += json.message.thinking; p.onReasoning(json.message.thinking) }
        if (json.message?.content) splitter.push(json.message.content, (t) => { fullText += t; p.onDelta(t) }, (th) => { fullReasoning += th; p.onReasoning(th) })
        for (const tc of json.message?.tool_calls ?? []) {
          if (tc.function?.name) {
            toolCalls.push({
              id: uid(),
              apiName: tc.function.name,
              args: isPlainObject(tc.function.arguments) ? tc.function.arguments : {}
            })
          }
        }
      }
      try {
        while (true) {
          const { done, value } = await reader.read()
          if (done) { buf += decoder.decode(); break }
          buf += decoder.decode(value, { stream: true })
          const lines = buf.split(/\r?\n/)
          buf = lines.pop() ?? ''
          for (const l of lines) handleLine(l)
        }
        if (buf) handleLine(buf)
      } finally {
        await reader.cancel().catch(() => {})
        reader.releaseLock()
      }
      splitter.flush((t) => { fullText += t; p.onDelta(t) }, (th) => { fullReasoning += th; p.onReasoning(th) })
      return { text: fullText, reasoning: fullReasoning, toolCalls }
    } catch (err) {
      if (timed.didTimeout() && !p.signal.aborted) {
        throw new Error(`Ollama 请求超时 (${STREAM_REQUEST_TIMEOUT_MS / 1000}s)`)
      }
      throw err
    } finally {
      timed.dispose()
    }
  }
}
