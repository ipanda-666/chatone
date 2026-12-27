import React, { useEffect, useMemo, useState } from 'react'
import {
  Check,
  KeyRound,
  Loader2,
  Plus,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  Wifi,
  X
} from 'lucide-react'
import type { ModelInfo, ProviderConfig, ProviderProtocol } from '@shared/types'
import { BUILTIN_PROVIDERS, providerNeedsApiKey } from '@shared/presets'
import { useAppStore } from '@/store/useAppStore'
import { getBridge } from '@/lib/bridge'
import { pushBackHandler } from '@/lib/backStack'
import { isWebRuntime } from '@/lib/runtime'
import { cn, uid } from '@/lib/utils'

const PROTOCOLS: Array<{ id: ProviderProtocol; label: string; placeholderUrl: string }> = [
  { id: 'openai', label: 'OpenAI 兼容', placeholderUrl: 'https://api.example.com/v1' },
  { id: 'openai-responses', label: 'OpenAI Responses', placeholderUrl: 'https://api.openai.com/v1' },
  { id: 'anthropic', label: 'Anthropic', placeholderUrl: 'https://api.anthropic.com/v1' },
  { id: 'gemini', label: 'Google Gemini', placeholderUrl: 'https://generativelanguage.googleapis.com/v1beta' },
  { id: 'ollama', label: 'Ollama 本地', placeholderUrl: 'http://127.0.0.1:11434' }
]

const MAINSTREAM_ORDER = ['deepseek', 'openai', 'anthropic', 'gemini', 'siliconflow', 'openrouter', 'ollama', 'lmstudio']

export const ApiSetupModal: React.FC = () => {
  const modal = useAppStore((s) => s.apiSetupModal)
  const closeApiSetupModal = useAppStore((s) => s.closeApiSetupModal)
  const providers = useAppStore((s) => s.providers)
  const conversations = useAppStore((s) => s.conversations)
  const settings = useAppStore((s) => s.settings)
  const upsertProvider = useAppStore((s) => s.upsertProvider)
  const updateSettings = useAppStore((s) => s.updateSettings)
  const setConversationModel = useAppStore((s) => s.setConversationModel)
  const testProvider = useAppStore((s) => s.testProvider)
  const fetchModels = useAppStore((s) => s.fetchModels)
  const sendMessage = useAppStore((s) => s.sendMessage)
  const setQuotedText = useAppStore((s) => s.setQuotedText)
  const setTurnNote = useAppStore((s) => s.setTurnNote)
  const requestComposerClear = useAppStore((s) => s.requestComposerClear)

  const [tab, setTab] = useState<'mainstream' | 'custom'>('mainstream')
  const [selectedId, setSelectedId] = useState<string>('deepseek')
  const [apiKeyDraft, setApiKeyDraft] = useState('')
  const [baseUrlDraft, setBaseUrlDraft] = useState('')
  const [selectedModelId, setSelectedModelId] = useState('')

  // Custom third-party provider state
  const [customName, setCustomName] = useState('')
  const [customProtocol, setCustomProtocol] = useState<ProviderProtocol>('openai')
  const [customBaseUrl, setCustomBaseUrl] = useState('')
  const [customApiKey, setCustomApiKey] = useState('')
  const [customModelId, setCustomModelId] = useState('')
  const [customModels, setCustomModels] = useState<ModelInfo[]>([])

  const [busy, setBusy] = useState(false)
  const [testing, setTesting] = useState(false)
  const [fetching, setFetching] = useState(false)
  const [feedback, setFeedback] = useState<{ ok: boolean; text: string } | null>(null)

  const mainstreamProviders = useMemo(() => {
    const byId = new Map<string, ProviderConfig>()
    for (const b of BUILTIN_PROVIDERS) byId.set(b.id, b)
    for (const p of providers) {
      if (byId.has(p.id) || p.isBuiltin) byId.set(p.id, p)
    }
    const ordered: ProviderConfig[] = []
    for (const id of MAINSTREAM_ORDER) {
      const p = byId.get(id)
      if (p) {
        ordered.push(p)
        byId.delete(id)
      }
    }
    for (const p of byId.values()) ordered.push(p)
    return ordered
  }, [providers])

  const selectedProvider =
    mainstreamProviders.find((p) => p.id === selectedId) ?? mainstreamProviders[0]

  useEffect(() => {
    if (!modal.open) return
    const conv = modal.conversationId
      ? conversations.find((c) => c.id === modal.conversationId)
      : undefined
    const preferredId = conv?.providerId || settings.defaultProviderId || 'deepseek'
    const matched = mainstreamProviders.find((p) => p.id === preferredId) ?? mainstreamProviders[0]
    if (matched) {
      setTab('mainstream')
      setSelectedId(matched.id)
      setApiKeyDraft(matched.apiKey || '')
      setBaseUrlDraft(matched.baseUrl || '')
      setSelectedModelId(
        (conv?.providerId === matched.id ? conv.modelId : undefined) ||
          matched.models[0]?.id ||
          ''
      )
    } else {
      setTab('custom')
    }
    setFeedback(null)
    setBusy(false)
  }, [modal.open, modal.conversationId])

  useEffect(() => {
    if (!modal.open) return
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') closeApiSetupModal()
    }
    const removeBack = pushBackHandler(() => {
      closeApiSetupModal()
      return true
    })
    window.addEventListener('keydown', onKeyDown)
    return () => {
      removeBack()
      window.removeEventListener('keydown', onKeyDown)
    }
  }, [modal.open, closeApiSetupModal])

  if (!modal.open) return null

  const handleSelectMainstream = (prov: ProviderConfig) => {
    setSelectedId(prov.id)
    setApiKeyDraft(prov.apiKey || '')
    setBaseUrlDraft(prov.baseUrl || '')
    setSelectedModelId(prov.models[0]?.id || '')
    setFeedback(null)
  }

  const buildMainstreamCandidate = (): ProviderConfig | null => {
    if (!selectedProvider) return null
    const baseUrl = baseUrlDraft.trim() || selectedProvider.baseUrl
    const apiKey = apiKeyDraft.trim()
    return {
      ...selectedProvider,
      enabled: true,
      baseUrl,
      apiKey
    }
  }

  const buildCustomCandidate = (): ProviderConfig => {
    const modelId = customModelId.trim()
    const mergedModels = [...customModels]
    if (modelId && !mergedModels.some((m) => m.id === modelId)) {
      mergedModels.unshift({
        id: modelId,
        name: modelId,
        capabilities: { tools: true }
      })
    }
    return {
      id: `custom-${uid()}`,
      name: customName.trim() || '第三方 API',
      protocol: customProtocol,
      baseUrl: customBaseUrl.trim().replace(/\/+$/, ''),
      apiKey: customApiKey.trim(),
      enabled: true,
      isBuiltin: false,
      models: mergedModels
    }
  }

  const handleTest = async () => {
    const candidate = tab === 'mainstream' ? buildMainstreamCandidate() : buildCustomCandidate()
    if (!candidate) return
    if (!candidate.baseUrl) {
      setFeedback({ ok: false, text: '请先填写 API 地址（Base URL）' })
      return
    }
    if (providerNeedsApiKey(candidate)) {
      setFeedback({ ok: false, text: '请先填写 API 令牌（Key）' })
      return
    }
    setTesting(true)
    setFeedback(null)
    try {
      const res = await testProvider(candidate)
      setFeedback({
        ok: res.ok,
        text: `${res.ok ? '连接成功' : '连接失败'}（${res.latencyMs}ms）：${res.message}`
      })
    } catch (err) {
      setFeedback({ ok: false, text: err instanceof Error ? err.message : String(err) })
    } finally {
      setTesting(false)
    }
  }

  const handleFetchCustomModels = async () => {
    const candidate = buildCustomCandidate()
    if (!candidate.baseUrl) {
      setFeedback({ ok: false, text: '请先填写第三方 API 地址（Base URL）' })
      return
    }
    if (providerNeedsApiKey(candidate)) {
      setFeedback({ ok: false, text: '请先填写 API 令牌（Key）' })
      return
    }
    setFetching(true)
    setFeedback(null)
    try {
      // Call bridge directly without saving an incomplete custom provider first
      const models = await getBridge().fetchProviderModels(candidate)
      setCustomModels(models)
      if (models.length > 0 && !customModelId.trim()) {
        setCustomModelId(models[0].id)
      }
      setFeedback({ ok: true, text: `已拉取 ${models.length} 个可用模型` })
    } catch (err) {
      setFeedback({ ok: false, text: err instanceof Error ? err.message : String(err) })
    } finally {
      setFetching(false)
    }
  }

  const handleFetchMainstreamModels = async () => {
    const candidate = buildMainstreamCandidate()
    if (!candidate) return
    if (providerNeedsApiKey(candidate)) {
      setFeedback({ ok: false, text: '请先填写 API 令牌（Key）' })
      return
    }
    setFetching(true)
    setFeedback(null)
    try {
      const models = await fetchModels(candidate)
      if (models.length > 0 && !models.some((m) => m.id === selectedModelId)) {
        setSelectedModelId(models[0].id)
      }
      setFeedback({ ok: true, text: `已拉取 ${models.length} 个最新模型` })
    } catch (err) {
      setFeedback({ ok: false, text: err instanceof Error ? err.message : String(err) })
    } finally {
      setFetching(false)
    }
  }

  const handleSaveAndSend = async () => {
    if (busy) return
    setFeedback(null)

    const candidate = tab === 'mainstream' ? buildMainstreamCandidate() : buildCustomCandidate()
    if (!candidate) return

    if (!candidate.baseUrl) {
      setFeedback({ ok: false, text: '请填写有效的 API 地址（Base URL）' })
      return
    }
    if (providerNeedsApiKey(candidate)) {
      setFeedback({ ok: false, text: '请先粘贴你的 API 令牌（Key）' })
      return
    }

    const finalModelId =
      tab === 'mainstream'
        ? selectedModelId || candidate.models[0]?.id || ''
        : customModelId.trim() || candidate.models[0]?.id || ''

    if (!finalModelId) {
      setFeedback({ ok: false, text: '请选择或填写一个模型 ID（可点「拉取模型列表」）' })
      return
    }

    if (!candidate.models.some((m) => m.id === finalModelId)) {
      candidate.models = [
        { id: finalModelId, name: finalModelId, capabilities: { tools: true } },
        ...candidate.models
      ]
    }

    setBusy(true)
    try {
      await upsertProvider(candidate)
      await updateSettings({
        defaultProviderId: candidate.id,
        defaultModelId: finalModelId
      })

      const targetConvId = modal.conversationId
      const pendingText = modal.pendingText
      const pendingAtts = modal.pendingAttachments
      const pendingTurnNote = modal.pendingTurnNote
      const shouldClearComposer = modal.clearComposerOnSuccess === true

      if (targetConvId) {
        await setConversationModel(targetConvId, candidate.id, finalModelId)
      }

      closeApiSetupModal()

      if (targetConvId && (pendingText.trim() || pendingAtts.length > 0)) {
        const res = await sendMessage(targetConvId, pendingText, pendingAtts, {
          turnNote: pendingTurnNote || undefined
        })
        if (res.ok) {
          if (pendingTurnNote) setTurnNote(targetConvId, '')
          if (shouldClearComposer) {
            setQuotedText(null, targetConvId)
            requestComposerClear(targetConvId)
          }
        }
      }
    } catch (err) {
      setFeedback({ ok: false, text: err instanceof Error ? err.message : String(err) })
    } finally {
      setBusy(false)
    }
  }

  const isWeb = isWebRuntime()
  const hasPending = Boolean(modal.pendingText.trim() || modal.pendingAttachments.length > 0)

  return (
    <div
      className="fixed inset-0 z-[70] flex items-center justify-center bg-black/55 p-3 sm:p-4 backdrop-blur-xs"
      onClick={closeApiSetupModal}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="flex max-h-[92dvh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] shadow-2xl"
      >
        {/* Header */}
        <div className="flex shrink-0 items-center justify-between gap-3 border-b border-[var(--border-subtle)] px-4 py-3.5 sm:px-5">
          <div className="flex min-w-0 items-center gap-2.5">
            <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-teal-500/15 text-teal-600 dark:text-teal-400">
              <KeyRound className="h-4 w-4" />
            </div>
            <div className="min-w-0">
              <h3 className="truncate text-sm font-semibold text-[var(--text-primary)]">
                先配置一个模型 API
              </h3>
              <p className="truncate text-[11px] text-[var(--text-muted)]">
                {hasPending ? '填好令牌后会自动继续发送你刚才的消息' : '支持主流官方服务商或任意第三方兼容接口'}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={closeApiSetupModal}
            aria-label="关闭"
            className="inline-flex min-h-8 min-w-8 shrink-0 items-center justify-center rounded-lg text-[var(--text-muted)] hover:bg-[var(--bg-muted)] hover:text-[var(--text-primary)]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Mode Switcher */}
        <div className="shrink-0 px-4 pt-3 sm:px-5">
          <div className="grid grid-cols-2 gap-1.5 rounded-xl bg-[var(--bg-muted)] p-1 text-xs">
            <button
              type="button"
              onClick={() => {
                setTab('mainstream')
                setFeedback(null)
              }}
              className={cn(
                'flex items-center justify-center gap-1.5 rounded-lg py-2 font-medium transition-all',
                tab === 'mainstream'
                  ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-sm'
                  : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
              )}
            >
              <Sparkles className="h-3.5 w-3.5" />
              <span>主流服务商填令牌</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setTab('custom')
                setFeedback(null)
              }}
              className={cn(
                'flex items-center justify-center gap-1.5 rounded-lg py-2 font-medium transition-all',
                tab === 'custom'
                  ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-sm'
                  : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
              )}
            >
              <Plus className="h-3.5 w-3.5" />
              <span>新建第三方 API</span>
            </button>
          </div>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto px-4 py-3.5 sm:px-5 space-y-3.5 text-xs">
          {tab === 'mainstream' ? (
            <>
              <div>
                <div className="mb-1.5 text-[11px] font-medium text-[var(--text-secondary)]">
                  选择服务商
                </div>
                <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-4">
                  {mainstreamProviders.map((prov) => {
                    const active = selectedProvider?.id === prov.id
                    const hasKey = !providerNeedsApiKey(prov)
                    return (
                      <button
                        key={prov.id}
                        type="button"
                        onClick={() => handleSelectMainstream(prov)}
                        className={cn(
                          'flex items-center justify-between gap-1 rounded-xl border px-2.5 py-2 text-left transition-all',
                          active
                            ? 'border-teal-600 bg-teal-500/10 text-teal-900 dark:border-teal-400 dark:bg-teal-500/15 dark:text-teal-100'
                            : 'border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:border-[var(--border-strong)]'
                        )}
                      >
                        <span className="truncate font-medium">{prov.name.replace(/\s*\(.+\)/, '')}</span>
                        {hasKey && <Check className="h-3 w-3 shrink-0 text-emerald-500" />}
                      </button>
                    )
                  })}
                </div>
              </div>

              {selectedProvider && (
                <div className="space-y-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-muted)]/30 p-3.5">
                  <div>
                    <label className="mb-1 block text-[11px] font-medium text-[var(--text-secondary)]">
                      {selectedProvider.protocol === 'ollama' ? 'API 令牌（本地 Ollama 可留空）' : 'API 令牌（Key）'}
                    </label>
                    <input
                      type="password"
                      value={apiKeyDraft}
                      onChange={(e) => setApiKeyDraft(e.target.value)}
                      placeholder={
                        selectedProvider.protocol === 'ollama'
                          ? '无需填写'
                          : '粘贴你的 API Key（如 sk-...）'
                      }
                      autoComplete="off"
                      className="h-10 w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 font-mono text-[var(--text-primary)] outline-none focus:border-teal-600"
                    />
                  </div>

                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <div>
                      <div className="mb-1 flex items-center justify-between">
                        <label className="text-[11px] font-medium text-[var(--text-secondary)]">
                          默认模型
                        </label>
                        <button
                          type="button"
                          disabled={fetching}
                          onClick={() => void handleFetchMainstreamModels()}
                          className="inline-flex items-center gap-1 text-[10px] font-medium text-teal-600 hover:underline disabled:opacity-50 dark:text-teal-400"
                        >
                          <RefreshCw className={cn('h-2.5 w-2.5', fetching && 'animate-spin')} />
                          拉取最新
                        </button>
                      </div>
                      {selectedProvider.models.length > 0 ? (
                        <select
                          value={selectedModelId}
                          onChange={(e) => setSelectedModelId(e.target.value)}
                          className="h-10 w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 text-[var(--text-primary)] outline-none focus:border-teal-600"
                        >
                          {selectedProvider.models.map((m) => (
                            <option key={m.id} value={m.id}>
                              {m.name} ({m.id})
                            </option>
                          ))}
                        </select>
                      ) : (
                        <input
                          type="text"
                          value={selectedModelId}
                          onChange={(e) => setSelectedModelId(e.target.value)}
                          placeholder="输入模型 ID 或点右上角拉取"
                          className="h-10 w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 font-mono text-[var(--text-primary)] outline-none focus:border-teal-600"
                        />
                      )}
                    </div>

                    <div>
                      <label className="mb-1 block text-[11px] font-medium text-[var(--text-secondary)]">
                        接口地址（可选修改为中转）
                      </label>
                      <input
                        type="url"
                        value={baseUrlDraft}
                        onChange={(e) => setBaseUrlDraft(e.target.value)}
                        placeholder={selectedProvider.baseUrl}
                        className="h-10 w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 font-mono text-[var(--text-primary)] outline-none focus:border-teal-600"
                      />
                    </div>
                  </div>
                </div>
              )}
            </>
          ) : (
            <div className="space-y-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-muted)]/30 p-3.5">
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block text-[11px] font-medium text-[var(--text-secondary)]">
                    服务商名称
                  </label>
                  <input
                    type="text"
                    value={customName}
                    onChange={(e) => setCustomName(e.target.value)}
                    placeholder="例如：我的中转 API"
                    className="h-10 w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 text-[var(--text-primary)] outline-none focus:border-teal-600"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-[11px] font-medium text-[var(--text-secondary)]">
                    接口协议
                  </label>
                  <select
                    value={customProtocol}
                    onChange={(e) => setCustomProtocol(e.target.value as ProviderProtocol)}
                    className="h-10 w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 text-[var(--text-primary)] outline-none focus:border-teal-600"
                  >
                    {PROTOCOLS.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.label}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div>
                <label className="mb-1 block text-[11px] font-medium text-[var(--text-secondary)]">
                  API 地址（Base URL）
                </label>
                <input
                  type="url"
                  value={customBaseUrl}
                  onChange={(e) => setCustomBaseUrl(e.target.value)}
                  placeholder={PROTOCOLS.find((p) => p.id === customProtocol)?.placeholderUrl}
                  className="h-10 w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 font-mono text-[var(--text-primary)] outline-none focus:border-teal-600"
                />
              </div>

              <div>
                <label className="mb-1 block text-[11px] font-medium text-[var(--text-secondary)]">
                  API 令牌（Key）
                </label>
                <input
                  type="password"
                  value={customApiKey}
                  onChange={(e) => setCustomApiKey(e.target.value)}
                  placeholder="粘贴你的令牌（如 sk-...）"
                  autoComplete="off"
                  className="h-10 w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 font-mono text-[var(--text-primary)] outline-none focus:border-teal-600"
                />
              </div>

              <div>
                <div className="mb-1 flex items-center justify-between">
                  <label className="text-[11px] font-medium text-[var(--text-secondary)]">
                    模型 ID
                  </label>
                  <button
                    type="button"
                    disabled={fetching}
                    onClick={() => void handleFetchCustomModels()}
                    className="inline-flex items-center gap-1 text-[10px] font-medium text-teal-600 hover:underline disabled:opacity-50 dark:text-teal-400"
                  >
                    <RefreshCw className={cn('h-2.5 w-2.5', fetching && 'animate-spin')} />
                    拉取模型列表
                  </button>
                </div>
                <input
                  type="text"
                  list="chatone-custom-api-models"
                  value={customModelId}
                  onChange={(e) => setCustomModelId(e.target.value)}
                  placeholder="如 gpt-6.3-astra / deepseek-flash / claude-sonnet-5-6"
                  className="h-10 w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 font-mono text-[var(--text-primary)] outline-none focus:border-teal-600"
                />
                {customModels.length > 0 && (
                  <datalist id="chatone-custom-api-models">
                    {customModels.map((m) => (
                      <option key={m.id} value={m.id} />
                    ))}
                  </datalist>
                )}
              </div>
            </div>
          )}

          {isWeb && (
            <div className="flex items-start gap-2 rounded-xl border border-sky-500/30 bg-sky-500/10 px-3 py-2 text-[11px] text-sky-800 dark:text-sky-200">
              <Wifi className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              <span>
                网页版受浏览器 CORS 限制，直连的服务商需支持跨域访问；若提示跨域拦截，请改用支持 CORS 的中转地址，或使用桌面端 / Android 客户端。
              </span>
            </div>
          )}

          <div className="flex items-center gap-1.5 text-[11px] text-[var(--text-muted)]">
            <ShieldCheck className="h-3.5 w-3.5 shrink-0 text-emerald-500" />
            <span>令牌仅保存在你当前设备本地，不会上传到任何第三方服务器。</span>
          </div>

          {feedback && (
            <div
              className={cn(
                'rounded-xl border px-3 py-2 text-[11px] break-words',
                feedback.ok
                  ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                  : 'border-rose-500/30 bg-rose-500/10 text-rose-700 dark:text-rose-300'
              )}
            >
              {feedback.text}
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-t border-[var(--border-subtle)] bg-[var(--bg-muted)]/20 px-4 py-3 sm:px-5">
          <button
            type="button"
            disabled={testing || busy}
            onClick={() => void handleTest()}
            className="inline-flex h-9 items-center gap-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3.5 text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] disabled:opacity-50"
          >
            {testing && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
            测试连接
          </button>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={closeApiSetupModal}
              className="h-9 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3.5 text-xs font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-muted)]"
            >
              稍后再说
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => void handleSaveAndSend()}
              className="chatone-btn-primary inline-flex h-9 items-center gap-1.5 rounded-xl px-4 text-xs font-medium disabled:opacity-50"
            >
              {busy && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              <span>{hasPending ? '保存并发送' : '保存配置'}</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}
