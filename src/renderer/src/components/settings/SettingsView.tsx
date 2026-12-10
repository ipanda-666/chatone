import { useEffect, useMemo, useRef, useState } from 'react'
import {
  Check,
  Cloud,
  Copy,
  Cpu,
  Download,
  Eye,
  EyeOff,
  Globe,
  HardDriveDownload,
  HardDriveUpload,
  Loader2,
  Palette,
  Plus,
  RefreshCw,
  Settings,
  Sliders,
  Smartphone,
  Trash2,
  Upload,
  Wifi
} from 'lucide-react'
import type {
  ModelCapabilities,
  ModelInfo,
  ProviderConfig,
  ProviderProtocol,
  WebDAVConfig,
  WebSearchConfig
} from '@shared/types'
import { useAppStore } from '@/store/useAppStore'
import { getBridge } from '@/lib/bridge'
import { CustomCssEditor, RegexRulesEditor } from '@/components/presets/BeautifyRulesEditor'
import { cn, formatTime, uid } from '@/lib/utils'

type SettingsTab = 'providers' | 'search' | 'beautify' | 'general' | 'backup'

const CAPABILITY_LABELS: Array<{ key: keyof ModelCapabilities; label: string }> = [
  { key: 'vision', label: '视觉' },
  { key: 'reasoning', label: '深度思考' },
  { key: 'tools', label: '工具调用' },
  { key: 'embedding', label: 'Embedding' },
  { key: 'imageGen', label: '生图' }
]

const PROTOCOLS: Array<{ value: ProviderProtocol; label: string }> = [
  { value: 'openai', label: 'OpenAI Chat Completions' },
  { value: 'openai-responses', label: 'OpenAI Responses' },
  { value: 'anthropic', label: 'Anthropic Messages' },
  { value: 'gemini', label: 'Google Gemini' },
  { value: 'ollama', label: 'Ollama Native' }
]

export function SettingsView() {
  const settings = useAppStore((s) => s.settings)
  const providers = useAppStore((s) => s.providers)
  const updateSettings = useAppStore((s) => s.updateSettings)
  const upsertProvider = useAppStore((s) => s.upsertProvider)
  const deleteProvider = useAppStore((s) => s.deleteProvider)
  const testProvider = useAppStore((s) => s.testProvider)
  const fetchModels = useAppStore((s) => s.fetchModels)
  const applySnapshot = useAppStore((s) => s.applySnapshot)

  const [tab, setTab] = useState<SettingsTab>('providers')
  const [selectedProviderId, setSelectedProviderId] = useState<string>(
    () => providers[0]?.id ?? ''
  )
  const [providerDraft, setProviderDraft] = useState<ProviderConfig | null>(null)
  const [showApiKey, setShowApiKey] = useState(false)
  const [testing, setTesting] = useState(false)
  const [testResult, setTestResult] = useState<{
    ok: boolean
    message: string
    latencyMs?: number
  } | null>(null)
  const [fetchingModels, setFetchingModels] = useState(false)

  // Add custom model inline form
  const [newModelId, setNewModelId] = useState('')
  const [newModelName, setNewModelName] = useState('')
  const [newModelContext, setNewModelContext] = useState('')
  const [newModelCaps, setNewModelCaps] = useState<ModelCapabilities>({ tools: true })

  // Debounced general/search/webdav drafts
  const [shortcutDraft, setShortcutDraft] = useState(settings.globalShortcut)
  const [proxyDraft, setProxyDraft] = useState(settings.proxyUrl || '')
  const [tavilyKeyDraft, setTavilyKeyDraft] = useState(settings.webSearch.tavilyApiKey || '')
  const [searxngUrlDraft, setSearxngUrlDraft] = useState(settings.webSearch.searxngUrl || '')
  const [customCssDraft, setCustomCssDraft] = useState(settings.customCss || '')

  // Backup & Sync states
  const [includeSecrets, setIncludeSecrets] = useState(false)
  const [backupMsg, setBackupMsg] = useState<string | null>(null)
  const [backupBusy, setBackupBusy] = useState(false)
  const [pairingJson, setPairingJson] = useState<string | null>(null)
  const [pairingCopied, setPairingCopied] = useState(false)
  const [platformInfo, setPlatformInfo] = useState<{
    platform: string
    arch: string
    version: string
  } | null>(null)

  const providerSaveTimerRef = useRef<number | null>(null)
  const settingsSaveTimerRef = useRef<number | null>(null)
  const cssSaveTimerRef = useRef<number | null>(null)
  const copyTimerRef = useRef<number | null>(null)

  const selectedProvider = useMemo(
    () => providers.find((p) => p.id === selectedProviderId) ?? providers[0] ?? null,
    [providers, selectedProviderId]
  )

  useEffect(() => {
    if (selectedProvider && selectedProvider.id !== selectedProviderId) {
      setSelectedProviderId(selectedProvider.id)
    }
  }, [selectedProvider, selectedProviderId])

  useEffect(() => {
    setProviderDraft(selectedProvider ? { ...selectedProvider } : null)
  }, [selectedProvider?.id, selectedProvider?.models.length])

  useEffect(() => {
    setShortcutDraft(settings.globalShortcut)
    setProxyDraft(settings.proxyUrl || '')
    setTavilyKeyDraft(settings.webSearch.tavilyApiKey || '')
    setSearxngUrlDraft(settings.webSearch.searxngUrl || '')
    setCustomCssDraft(settings.customCss || '')
  }, [
    settings.globalShortcut,
    settings.proxyUrl,
    settings.webSearch.tavilyApiKey,
    settings.webSearch.searxngUrl,
    settings.customCss
  ])

  const webdavConfig: WebDAVConfig = settings.webdav ?? {
    url: 'https://dav.jianguoyun.com/dav/',
    username: '',
    password: '',
    remotePath: '/ChatPP/chatpp-backup.zip'
  }
  const [webdavDraft, setWebdavDraft] = useState<WebDAVConfig>(webdavConfig)

  useEffect(() => {
    setWebdavDraft(webdavConfig)
  }, [
    webdavConfig.url,
    webdavConfig.username,
    webdavConfig.password,
    webdavConfig.remotePath,
    webdavConfig.lastBackupAt
  ])

  useEffect(() => {
    getBridge()
      .getPlatformInfo()
      .then(setPlatformInfo)
      .catch(() => undefined)
    return () => {
      if (providerSaveTimerRef.current) clearTimeout(providerSaveTimerRef.current)
      if (settingsSaveTimerRef.current) clearTimeout(settingsSaveTimerRef.current)
      if (cssSaveTimerRef.current) clearTimeout(cssSaveTimerRef.current)
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current)
    }
  }, [])

  const currentProvider = providerDraft ?? selectedProvider

  const flushProviderDraft = async (override?: ProviderConfig) => {
    if (providerSaveTimerRef.current) {
      clearTimeout(providerSaveTimerRef.current)
      providerSaveTimerRef.current = null
    }
    const target = override ?? providerDraft
    if (target) {
      await upsertProvider(target)
    }
  }

  const handleProviderChange = (patch: Partial<ProviderConfig>, immediate = false) => {
    if (!currentProvider) return
    const next = { ...currentProvider, ...patch }
    setProviderDraft(next)
    if (providerSaveTimerRef.current) clearTimeout(providerSaveTimerRef.current)
    if (immediate) {
      void upsertProvider(next)
    } else {
      providerSaveTimerRef.current = window.setTimeout(() => {
        void upsertProvider(next)
      }, 300)
    }
  }

  const scheduleWebdavSave = (patch: Partial<WebDAVConfig>, immediate = false) => {
    const next = { ...webdavDraft, ...patch }
    setWebdavDraft(next)
    if (settingsSaveTimerRef.current) clearTimeout(settingsSaveTimerRef.current)
    if (immediate) {
      void updateSettings({ webdav: next })
    } else {
      settingsSaveTimerRef.current = window.setTimeout(() => {
        void updateSettings({ webdav: next })
      }, 350)
    }
  }

  const handleAddCustomProvider = async () => {
    await flushProviderDraft()
    const custom: ProviderConfig = {
      id: `custom-${uid().slice(0, 8)}`,
      name: '自定义服务商',
      protocol: 'openai',
      baseUrl: 'https://api.openai.com/v1',
      apiKey: '',
      enabled: true,
      models: [],
      isBuiltin: false
    }
    await upsertProvider(custom)
    setSelectedProviderId(custom.id)
    setTestResult(null)
  }

  const handleTestConnection = async () => {
    if (!currentProvider) return
    setTesting(true)
    setTestResult(null)
    try {
      await flushProviderDraft(currentProvider)
      const res = await testProvider(currentProvider)
      setTestResult(res)
    } catch (err) {
      setTestResult({
        ok: false,
        message: err instanceof Error ? err.message : String(err)
      })
    } finally {
      setTesting(false)
    }
  }

  const handleFetchModels = async () => {
    if (!currentProvider) return
    setFetchingModels(true)
    setTestResult(null)
    try {
      await flushProviderDraft(currentProvider)
      const models = await fetchModels(currentProvider)
      setProviderDraft((prev) => (prev && prev.id === currentProvider.id ? { ...prev, models } : prev))
      setTestResult({ ok: true, message: `已拉取 ${models.length} 个可用模型` })
    } catch (err) {
      setTestResult({
        ok: false,
        message: err instanceof Error ? err.message : String(err)
      })
    } finally {
      setFetchingModels(false)
    }
  }

  const handleAddModel = async () => {
    if (!currentProvider || !newModelId.trim()) return
    const id = newModelId.trim()
    const ctxNum = Number(newModelContext)
    const nextModel: ModelInfo = {
      id,
      name: newModelName.trim() || id,
      contextLength:
        newModelContext.trim() && Number.isFinite(ctxNum) && ctxNum > 0
          ? Math.round(ctxNum)
          : undefined,
      capabilities: { ...newModelCaps }
    }
    const existing = currentProvider.models.filter((m) => m.id !== id)
    const updated: ProviderConfig = {
      ...currentProvider,
      models: [...existing, nextModel]
    }
    setProviderDraft(updated)
    await flushProviderDraft(updated)
    setNewModelId('')
    setNewModelName('')
    setNewModelContext('')
    setNewModelCaps({ tools: true })
  }

  const handleRemoveModel = async (modelId: string) => {
    if (!currentProvider) return
    const updated: ProviderConfig = {
      ...currentProvider,
      models: currentProvider.models.filter((m) => m.id !== modelId)
    }
    setProviderDraft(updated)
    await flushProviderDraft(updated)
  }

  const handleExportZip = async () => {
    setBackupBusy(true)
    setBackupMsg(null)
    try {
      const res = await getBridge().exportFullBackup(includeSecrets)
      setBackupMsg(res.saved ? `备份已导出至: ${res.path ?? '本地文件'}` : '已取消导出')
    } catch (err) {
      setBackupMsg(`导出失败: ${err instanceof Error ? err.message : String(err)}`)
    } finally {
      setBackupBusy(false)
    }
  }

  const handleImportZip = async () => {
    setBackupBusy(true)
    setBackupMsg(null)
    try {
      const snap = await getBridge().importFullBackup()
      if (snap) {
        await applySnapshot(snap)
        setBackupMsg('备份恢复成功，已同步全部配置与对话记录。')
      } else {
        setBackupMsg('已取消导入')
      }
    } catch (err) {
      setBackupMsg(`恢复失败: ${err instanceof Error ? err.message : String(err)}`)
    } finally {
      setBackupBusy(false)
    }
  }

  const handleWebDAVBackup = async () => {
    setBackupBusy(true)
    setBackupMsg(null)
    try {
      await updateSettings({ webdav: webdavDraft })
      const res = await getBridge().backupWebDAV(webdavDraft, includeSecrets)
      await updateSettings({ webdav: { ...webdavDraft, lastBackupAt: Date.now() } })
      setBackupMsg(`WebDAV 备份成功: ${res.path}`)
    } catch (err) {
      setBackupMsg(`WebDAV 备份失败: ${err instanceof Error ? err.message : String(err)}`)
    } finally {
      setBackupBusy(false)
    }
  }

  const handleWebDAVRestore = async () => {
    setBackupBusy(true)
    setBackupMsg(null)
    try {
      const snap = await getBridge().restoreWebDAV(webdavDraft)
      await applySnapshot(snap)
      setBackupMsg('已从 WebDAV 成功恢复全部数据。')
    } catch (err) {
      setBackupMsg(`WebDAV 恢复失败: ${err instanceof Error ? err.message : String(err)}`)
    } finally {
      setBackupBusy(false)
    }
  }

  const handleGeneratePairing = async () => {
    setBackupBusy(true)
    setBackupMsg(null)
    try {
      const json = await getBridge().exportMobilePairingJson(includeSecrets)
      setPairingJson(json)
    } catch (err) {
      setBackupMsg(`生成配对配置失败: ${err instanceof Error ? err.message : String(err)}`)
    } finally {
      setBackupBusy(false)
    }
  }

  const handleCopyPairing = async () => {
    if (!pairingJson) return
    try {
      await navigator.clipboard.writeText(pairingJson)
      setPairingCopied(true)
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current)
      copyTimerRef.current = window.setTimeout(() => setPairingCopied(false), 1600)
    } catch {
      // ignore clipboard errors
    }
  }

  const handleDownloadPairing = () => {
    if (!pairingJson) return
    const blob = new Blob([pairingJson], { type: 'application/json' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `chatpp-mobile-pairing-${new Date().toISOString().slice(0, 10)}.json`
    document.body.appendChild(a)
    a.click()
    document.body.removeChild(a)
    window.setTimeout(() => URL.revokeObjectURL(url), 1000)
  }

  const defaultProvider = providers.find((p) => p.id === settings.defaultProviderId)

  return (
    <div className="flex h-full min-w-0 flex-col bg-[var(--bg-app)] text-[var(--text-primary)]">
      {/* Header & Tabs */}
      <header className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)]/80 px-4 py-3 backdrop-blur-md @lg:px-6 @lg:py-3.5">
        <div className="flex shrink-0 items-center gap-2.5">
          <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-teal-600/10 text-teal-700 dark:text-teal-400">
            <Settings className="h-4 w-4" />
          </div>
          <h1 className="whitespace-nowrap text-base font-semibold">应用设置</h1>
        </div>

        <nav className="flex max-w-full flex-wrap items-center gap-1 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-muted)] p-1">
          {[
            { id: 'providers' as const, label: '模型服务商', icon: Cpu },
            { id: 'search' as const, label: '联网搜索', icon: Globe },
            { id: 'beautify' as const, label: '美化与渲染', icon: Palette },
            { id: 'general' as const, label: '通用与快捷键', icon: Sliders },
            { id: 'backup' as const, label: '备份与同步', icon: Cloud }
          ].map((item) => {
            const Icon = item.icon
            const active = tab === item.id
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => {
                  void flushProviderDraft()
                  setTab(item.id)
                }}
                className={cn(
                  'inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg px-3 py-1.5 text-xs font-medium transition',
                  active
                    ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-xs'
                    : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                )}
              >
                <Icon className="h-3.5 w-3.5 shrink-0" />
                {item.label}
              </button>
            )
          })}
        </nav>
      </header>

      {/* Body */}
      <div className="min-h-0 flex-1 overflow-hidden">
        {tab === 'providers' && (
          <div className="flex h-full flex-col overflow-hidden @2xl:flex-row">
            {/* Providers Sidebar */}
            <aside className="flex max-h-[230px] shrink-0 flex-col border-b border-[var(--border-subtle)] bg-[var(--bg-sidebar)] @2xl:max-h-none @2xl:w-60 @2xl:border-r @2xl:border-b-0 @3xl:w-64">
              <div className="flex shrink-0 items-center justify-between border-b border-[var(--border-subtle)] px-3.5 py-2.5">
                <span className="whitespace-nowrap text-xs font-semibold text-[var(--text-secondary)]">服务商列表</span>
                <button
                  type="button"
                  onClick={() => void handleAddCustomProvider()}
                  className="chatpp-btn-primary inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-md px-2 py-1 text-[11px] font-medium"
                >
                  <Plus className="h-3 w-3 shrink-0" />
                  自定义
                </button>
              </div>
              <div className="min-h-0 flex-1 space-y-1 overflow-y-auto p-2.5">
                {providers.map((p) => {
                  const active = currentProvider?.id === p.id
                  return (
                    <button
                      key={p.id}
                      type="button"
                      onClick={() => {
                        void flushProviderDraft()
                        setSelectedProviderId(p.id)
                        setTestResult(null)
                      }}
                      className={cn(
                        'flex w-full items-center justify-between rounded-xl px-3 py-2 text-left text-xs transition',
                        active
                          ? 'bg-teal-600/12 font-semibold text-teal-800 dark:bg-teal-400/15 dark:text-teal-200'
                          : 'text-[var(--text-primary)] hover:bg-stone-900/[0.04] dark:hover:bg-white/[0.05]'
                      )}
                    >
                      <div className="min-w-0">
                        <div className="truncate">{p.name}</div>
                        <div className="text-[10px] font-normal text-zinc-400">
                          {p.models.length} 个模型
                        </div>
                      </div>
                      <span
                        className={cn(
                          'h-2 w-2 shrink-0 rounded-full',
                          p.enabled ? 'bg-emerald-500' : 'bg-zinc-300 dark:bg-zinc-700'
                        )}
                      />
                    </button>
                  )
                })}
              </div>

              {/* Global Default Model Picker */}
              <div className="shrink-0 space-y-2 border-t border-zinc-200 p-2.5 @2xl:p-3 dark:border-zinc-800">
                <div className="text-[11px] font-semibold text-zinc-500">全局默认模型</div>
                <div className="grid grid-cols-2 gap-2 @2xl:grid-cols-1">
                  <select
                    value={settings.defaultProviderId || ''}
                    onChange={(e) => {
                      const pid = e.target.value
                      const p = providers.find((item) => item.id === pid)
                      void updateSettings({
                        defaultProviderId: pid,
                        defaultModelId: p?.models[0]?.id ?? ''
                      })
                    }}
                    className="h-8 w-full min-w-0 rounded-lg border border-zinc-200 bg-zinc-50 px-2 text-xs outline-none dark:border-zinc-700 dark:bg-zinc-800"
                  >
                    {providers
                      .filter((p) => p.enabled)
                      .map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.name}
                        </option>
                      ))}
                  </select>
                  <select
                    value={settings.defaultModelId || ''}
                    onChange={(e) => void updateSettings({ defaultModelId: e.target.value })}
                    className="h-8 w-full min-w-0 rounded-lg border border-zinc-200 bg-zinc-50 px-2 text-xs outline-none dark:border-zinc-700 dark:bg-zinc-800"
                  >
                    {(defaultProvider?.models ?? []).map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.name || m.id}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
            </aside>

            {/* Provider Editor */}
            <div className="min-h-0 flex-1 overflow-y-auto p-4 @lg:p-6">
              {currentProvider && (
                <div className="mx-auto max-w-3xl space-y-6">
                  <section className="rounded-2xl border border-zinc-200 bg-white p-4 @lg:p-5 shadow-xs dark:border-zinc-800 dark:bg-zinc-900">
                    <div className="flex flex-wrap items-center justify-between gap-3 border-b border-zinc-100 pb-4 dark:border-zinc-800">
                      <div className="flex min-w-0 flex-1 items-center gap-2">
                        <input
                          type="text"
                          value={currentProvider.name}
                          onChange={(e) => handleProviderChange({ name: e.target.value })}
                          onBlur={() => void flushProviderDraft()}
                          className="min-w-0 flex-1 rounded-lg border border-transparent bg-transparent px-1.5 py-0.5 text-base font-semibold outline-none hover:border-[var(--border-subtle)] focus:border-teal-600"
                        />
                        {currentProvider.isBuiltin && (
                          <span className="shrink-0 whitespace-nowrap rounded bg-[var(--bg-muted)] px-1.5 py-0.5 text-[10px] text-[var(--text-secondary)]">
                            内置
                          </span>
                        )}
                      </div>

                      <div className="flex shrink-0 items-center gap-3">
                        <label className="inline-flex cursor-pointer items-center gap-2 whitespace-nowrap text-xs font-medium">
                          <input
                            type="checkbox"
                            checked={currentProvider.enabled}
                            onChange={(e) =>
                              handleProviderChange({ enabled: e.target.checked }, true)
                            }
                            className="h-4 w-4 rounded accent-teal-600"
                          />
                          启用服务商
                        </label>
                        {!currentProvider.isBuiltin && (
                          <button
                            type="button"
                            onClick={() => void deleteProvider(currentProvider.id)}
                            className="rounded-lg p-1.5 text-zinc-400 hover:bg-rose-50 hover:text-rose-600 dark:hover:bg-rose-500/15"
                            title="删除自定义服务商"
                          >
                            <Trash2 className="h-4 w-4" />
                          </button>
                        )}
                      </div>
                    </div>

                    <div className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-2">
                      <div>
                        <label className="mb-1 block text-xs font-medium text-zinc-500">
                          接口协议
                        </label>
                        <select
                          value={currentProvider.protocol}
                          onChange={(e) =>
                            handleProviderChange(
                              { protocol: e.target.value as ProviderProtocol },
                              true
                            )
                          }
                          className="h-9 w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-muted)]/60 px-3 text-xs outline-none focus:border-teal-600"
                        >
                          {PROTOCOLS.map((p) => (
                            <option key={p.value} value={p.value}>
                              {p.label}
                            </option>
                          ))}
                        </select>
                      </div>

                      <div>
                        <label className="mb-1 block text-xs font-medium text-zinc-500">
                          API Base URL
                        </label>
                        <input
                          type="url"
                          value={currentProvider.baseUrl}
                          onChange={(e) => handleProviderChange({ baseUrl: e.target.value })}
                          onBlur={() => void flushProviderDraft()}
                          placeholder="https://api.openai.com/v1"
                          className="h-9 w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-muted)]/60 px-3 font-mono text-xs outline-none focus:border-teal-600"
                        />
                      </div>

                      <div className="sm:col-span-2">
                        <label className="mb-1 block text-xs font-medium text-zinc-500">
                          API Key
                        </label>
                        <div className="relative">
                          <input
                            type={showApiKey ? 'text' : 'password'}
                            value={currentProvider.apiKey}
                            onChange={(e) => handleProviderChange({ apiKey: e.target.value })}
                            onBlur={() => void flushProviderDraft()}
                            placeholder={
                              currentProvider.protocol === 'ollama'
                                ? 'Ollama 本地模型可留空'
                                : 'sk-...'
                            }
                            className="h-9 w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-muted)]/60 pr-10 pl-3 font-mono text-xs outline-none focus:border-teal-600"
                          />
                          <button
                            type="button"
                            onClick={() => setShowApiKey((v) => !v)}
                            className="absolute top-1/2 right-2.5 -translate-y-1/2 text-zinc-400 hover:text-zinc-700 dark:hover:text-zinc-200"
                          >
                            {showApiKey ? (
                              <EyeOff className="h-4 w-4" />
                            ) : (
                              <Eye className="h-4 w-4" />
                            )}
                          </button>
                        </div>
                      </div>
                    </div>

                    <div className="mt-4 flex flex-wrap items-center gap-2.5">
                      <button
                        type="button"
                        disabled={testing}
                        onClick={() => void handleTestConnection()}
                        className="inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border border-zinc-200 bg-white px-3 text-xs font-medium text-zinc-700 hover:bg-zinc-50 disabled:opacity-50 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-200"
                      >
                        {testing ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <Wifi className="h-3.5 w-3.5" />
                        )}
                        测试连接
                      </button>

                      <button
                        type="button"
                        disabled={fetchingModels}
                        onClick={() => void handleFetchModels()}
                        className="chatpp-btn-primary inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg px-3 text-xs font-medium disabled:opacity-50"
                      >
                        {fetchingModels ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <RefreshCw className="h-3.5 w-3.5" />
                        )}
                        拉取模型列表
                      </button>

                      {testResult && (
                        <span
                          className={cn(
                            'text-xs font-medium',
                            testResult.ok
                              ? 'text-emerald-600 dark:text-emerald-400'
                              : 'text-rose-600 dark:text-rose-400'
                          )}
                        >
                          {testResult.message}
                          {testResult.latencyMs !== undefined ? ` (${testResult.latencyMs} ms)` : ''}
                        </span>
                      )}
                    </div>
                  </section>

                  {/* Models Management */}
                  <section className="rounded-2xl border border-zinc-200 bg-white p-5 shadow-xs dark:border-zinc-800 dark:bg-zinc-900">
                    <h3 className="mb-3 text-sm font-semibold">
                      模型列表 ({currentProvider.models.length})
                    </h3>

                    {/* Add Model Form */}
                    <div className="mb-4 rounded-xl border border-zinc-200 bg-zinc-50/70 p-3.5 dark:border-zinc-800 dark:bg-zinc-950/50">
                      <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
                        <input
                          type="text"
                          value={newModelId}
                          onChange={(e) => setNewModelId(e.target.value)}
                          placeholder="模型 ID (如 gpt-4.1)"
                          className="h-8 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 font-mono text-xs outline-none focus:border-teal-600"
                        />
                        <input
                          type="text"
                          value={newModelName}
                          onChange={(e) => setNewModelName(e.target.value)}
                          placeholder="显示名称 (可选)"
                          className="h-8 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 text-xs outline-none focus:border-teal-600"
                        />
                        <input
                          type="number"
                          min={1}
                          value={newModelContext}
                          onChange={(e) => setNewModelContext(e.target.value)}
                          placeholder="上下文长度 (如 128000)"
                          className="h-8 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 text-xs outline-none focus:border-teal-600"
                        />
                      </div>

                      <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-3">
                          {CAPABILITY_LABELS.map((cap) => (
                            <label
                              key={cap.key}
                              className="inline-flex cursor-pointer items-center gap-1.5 text-xs text-[var(--text-secondary)]"
                            >
                              <input
                                type="checkbox"
                                checked={Boolean(newModelCaps[cap.key])}
                                onChange={(e) =>
                                  setNewModelCaps((prev) => ({
                                    ...prev,
                                    [cap.key]: e.target.checked
                                  }))
                                }
                                className="h-3.5 w-3.5 rounded accent-teal-600"
                              />
                              {cap.label}
                            </label>
                          ))}
                        </div>

                        <button
                          type="button"
                          disabled={!newModelId.trim()}
                          onClick={() => void handleAddModel()}
                          className="chatpp-btn-primary inline-flex h-7 shrink-0 items-center gap-1 whitespace-nowrap rounded-lg px-3 text-xs font-medium disabled:opacity-40"
                        >
                          <Plus className="h-3.5 w-3.5" />
                          添加模型
                        </button>
                      </div>
                    </div>

                    {currentProvider.models.length === 0 ? (
                      <div className="py-6 text-center text-xs text-zinc-400">
                        暂无模型，可点击「拉取模型列表」或手动添加。
                      </div>
                    ) : (
                      <div className="divide-y divide-zinc-100 dark:divide-zinc-800">
                        {currentProvider.models.map((m) => (
                          <div
                            key={m.id}
                            className="flex items-center justify-between gap-3 py-2.5 text-xs"
                          >
                            <div className="min-w-0">
                              <div className="flex flex-wrap items-center gap-2">
                                <span className="font-medium text-zinc-900 dark:text-zinc-100">
                                  {m.name || m.id}
                                </span>
                                <span className="font-mono text-[11px] text-zinc-400">{m.id}</span>
                                {m.contextLength && (
                                  <span className="rounded bg-zinc-100 px-1.5 py-0.5 text-[10px] text-zinc-500 dark:bg-zinc-800">
                                    {Math.round(m.contextLength / 1000)}K
                                  </span>
                                )}
                              </div>
                              <div className="mt-1 flex flex-wrap gap-1">
                                {CAPABILITY_LABELS.filter((c) => m.capabilities?.[c.key]).map(
                                  (c) => (
                                    <span
                                      key={c.key}
                                      className="rounded bg-teal-600/10 px-1.5 py-0.5 text-[10px] font-medium text-teal-800 dark:bg-teal-400/15 dark:text-teal-300"
                                    >
                                      {c.label}
                                    </span>
                                  )
                                )}
                              </div>
                            </div>
                            <button
                              type="button"
                              onClick={() => void handleRemoveModel(m.id)}
                              className="rounded-md p-1 text-zinc-400 hover:bg-rose-50 hover:text-rose-600 dark:hover:bg-rose-500/15"
                              title="移除模型"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        ))}
                      </div>
                    )}
                  </section>
                </div>
              )}
            </div>
          </div>
        )}

        {tab === 'search' && (
          <div className="h-full overflow-y-auto p-4 @lg:p-6">
            <div className="mx-auto max-w-2xl rounded-2xl border border-zinc-200 bg-white p-4 @lg:p-6 shadow-xs dark:border-zinc-800 dark:bg-zinc-900">
              <h2 className="text-sm font-semibold">联网搜索引擎配置</h2>
              <p className="mt-1 text-xs text-zinc-500">
                在对话中开启联网检索时，使用以下搜索引擎获取实时网页摘要与正文引用。
              </p>

              <div className="mt-5 space-y-4 text-xs">
                <div>
                  <label className="mb-1.5 block font-medium text-zinc-500">搜索引擎提供商</label>
                  <select
                    value={settings.webSearch.provider}
                    onChange={(e) =>
                      void updateSettings({
                        webSearch: {
                          ...settings.webSearch,
                          provider: e.target.value as WebSearchConfig['provider']
                        }
                      })
                    }
                    className="h-9 w-full rounded-lg border border-zinc-200 bg-zinc-50 px-3 text-sm outline-none dark:border-zinc-700 dark:bg-zinc-800"
                  >
                    <option value="duckduckgo">DuckDuckGo (免 Key)</option>
                    <option value="bing">Bing 网页搜索 (免 Key)</option>
                    <option value="tavily">Tavily AI Search (需要 API Key)</option>
                    <option value="searxng">SearXNG (自建实例)</option>
                  </select>
                </div>

                {settings.webSearch.provider === 'tavily' && (
                  <div>
                    <label className="mb-1.5 block font-medium text-zinc-500">
                      Tavily API Key
                    </label>
                    <input
                      type="password"
                      value={tavilyKeyDraft}
                      onChange={(e) => setTavilyKeyDraft(e.target.value)}
                      onBlur={() =>
                        void updateSettings({
                          webSearch: { ...settings.webSearch, tavilyApiKey: tavilyKeyDraft }
                        })
                      }
                      placeholder="tvly-..."
                      className="h-9 w-full rounded-lg border border-zinc-200 bg-zinc-50 px-3 font-mono outline-none dark:border-zinc-700 dark:bg-zinc-800"
                    />
                  </div>
                )}

                {settings.webSearch.provider === 'searxng' && (
                  <div>
                    <label className="mb-1.5 block font-medium text-zinc-500">
                      SearXNG 实例地址
                    </label>
                    <input
                      type="url"
                      value={searxngUrlDraft}
                      onChange={(e) => setSearxngUrlDraft(e.target.value)}
                      onBlur={() =>
                        void updateSettings({
                          webSearch: { ...settings.webSearch, searxngUrl: searxngUrlDraft }
                        })
                      }
                      placeholder="https://searx.example.com"
                      className="h-9 w-full rounded-lg border border-zinc-200 bg-zinc-50 px-3 font-mono outline-none dark:border-zinc-700 dark:bg-zinc-800"
                    />
                  </div>
                )}

                <div>
                  <label className="mb-1.5 block font-medium text-zinc-500">
                    最大返回结果数 ({settings.webSearch.maxResults})
                  </label>
                  <input
                    type="range"
                    min={1}
                    max={15}
                    value={settings.webSearch.maxResults}
                    onChange={(e) =>
                      void updateSettings({
                        webSearch: {
                          ...settings.webSearch,
                          maxResults: Number(e.target.value)
                        }
                      })
                    }
                    className="w-full accent-teal-600"
                  />
                </div>

                <label className="flex cursor-pointer items-center justify-between rounded-xl border border-zinc-200 p-3 dark:border-zinc-800">
                  <div>
                    <div className="font-medium">抓取网页正文内容</div>
                    <div className="text-[11px] text-zinc-500">
                      开启后将进一步解析命中页面的正文，提高回答准确度
                    </div>
                  </div>
                  <input
                    type="checkbox"
                    checked={settings.webSearch.fetchPageContent}
                    onChange={(e) =>
                      void updateSettings({
                        webSearch: {
                          ...settings.webSearch,
                          fetchPageContent: e.target.checked
                        }
                      })
                    }
                    className="h-4 w-4 rounded accent-teal-600"
                  />
                </label>
              </div>
            </div>
          </div>
        )}

        {tab === 'beautify' && (
          <div className="h-full overflow-y-auto p-4 @lg:p-6">
            <div className="mx-auto max-w-3xl space-y-5">
              <section className="chatpp-card rounded-2xl p-4 @lg:p-6 space-y-4">
                <div>
                  <h2 className="text-sm font-semibold">消息内联前端美化渲染</h2>
                  <p className="mt-0.5 text-xs text-[var(--text-secondary)]">
                    直接在聊天气泡内部以隔离沙箱渲染 HTML / CSS 美化卡片与状态栏，无需跳出或报错。
                  </p>
                </div>

                <div className="space-y-3 text-xs">
                  <div>
                    <label className="mb-1.5 block font-medium text-[var(--text-secondary)]">
                      内联 HTML / CSS 渲染模式
                    </label>
                    <select
                      value={settings.inlineHtmlMode ?? 'all-html'}
                      onChange={(e) =>
                        void updateSettings({
                          inlineHtmlMode: e.target.value as 'off' | 'cards' | 'all-html'
                        })
                      }
                      className="h-9 w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-muted)]/60 px-3 outline-none focus:border-teal-600"
                    >
                      <option value="all-html">
                        全部 HTML/CSS 块与美化卡片自动内联渲染（推荐，支持一键切换查看源码）
                      </option>
                      <option value="cards">
                        仅渲染美化卡片（card/ui 代码块与正则替换结果；普通 ```html 保留代码高亮）
                      </option>
                      <option value="off">关闭内联渲染（仅保留标准 Markdown 与右侧预览抽屉）</option>
                    </select>
                  </div>

                  <label className="flex cursor-pointer items-center justify-between rounded-xl border border-[var(--border-subtle)] p-3">
                    <div>
                      <div className="font-medium">允许内联美化卡片运行交互脚本 (JS 沙箱)</div>
                      <div className="mt-0.5 text-[11px] text-[var(--text-muted)]">
                        默认关闭（纯 HTML/CSS 安全静态渲染）。开启后将在独立无权限沙箱（sandbox="allow-scripts"）中运行交互按钮与动画脚本，无法访问本地文件或密钥。
                      </div>
                    </div>
                    <input
                      type="checkbox"
                      checked={Boolean(settings.allowInlineScripts)}
                      onChange={(e) =>
                        void updateSettings({ allowInlineScripts: e.target.checked })
                      }
                      className="h-4 w-4 rounded accent-teal-600"
                    />
                  </label>
                </div>
              </section>

              <section className="chatpp-card rounded-2xl p-6 space-y-3">
                <div>
                  <h2 className="text-sm font-semibold">全局自定义 CSS 主题注入</h2>
                  <p className="mt-0.5 text-xs text-[var(--text-secondary)]">
                    自由覆盖界面变量、字体、背景壁纸、气泡样式或毛玻璃效果（失焦后自动保存并立即生效）。
                  </p>
                </div>
                <CustomCssEditor
                  value={customCssDraft}
                  onChange={(css) => {
                    setCustomCssDraft(css)
                    if (cssSaveTimerRef.current) clearTimeout(cssSaveTimerRef.current)
                    cssSaveTimerRef.current = window.setTimeout(() => {
                      void updateSettings({ customCss: css })
                    }, 350)
                  }}
                  onBlur={() => {
                    if (cssSaveTimerRef.current) {
                      clearTimeout(cssSaveTimerRef.current)
                      cssSaveTimerRef.current = null
                    }
                    if (customCssDraft !== (settings.customCss || '')) {
                      void updateSettings({ customCss: customCssDraft })
                    }
                  }}
                />
              </section>

              <section className="chatpp-card rounded-2xl p-6 space-y-3">
                <div>
                  <h2 className="text-sm font-semibold">全局展示层正则美化管线（省 Token）</h2>
                  <p className="mt-0.5 text-xs text-[var(--text-secondary)]">
                    只在界面显示时把模型输出的简短标记自动替换为精美 HTML/CSS 卡片；发回给模型的历史上下文保持精简原文，省 Token 且不分散模型注意力。
                  </p>
                </div>
                <RegexRulesEditor
                  rules={settings.regexRules ?? []}
                  onChange={(next) => void updateSettings({ regexRules: next })}
                />
              </section>
            </div>
          </div>
        )}

        {tab === 'general' && (
          <div className="h-full overflow-y-auto p-4 @lg:p-6">
            <div className="mx-auto max-w-2xl space-y-5">
              <section className="rounded-2xl border border-zinc-200 bg-white p-4 @lg:p-6 shadow-xs dark:border-zinc-800 dark:bg-zinc-900">
                <h2 className="text-sm font-semibold">外观与交互偏好</h2>
                <div className="mt-4 space-y-4 text-xs">
                  <div className="grid grid-cols-1 gap-4 @sm:grid-cols-2">
                    <div>
                      <label className="mb-1.5 block font-medium text-zinc-500">界面主题</label>
                      <select
                        value={settings.theme}
                        onChange={(e) =>
                          void updateSettings({
                            theme: e.target.value as 'light' | 'dark' | 'system'
                          })
                        }
                        className="h-9 w-full rounded-lg border border-zinc-200 bg-zinc-50 px-3 outline-none dark:border-zinc-700 dark:bg-zinc-800"
                      >
                        <option value="system">跟随系统</option>
                        <option value="light">浅色模式</option>
                        <option value="dark">深色模式</option>
                      </select>
                    </div>

                    <div>
                      <label className="mb-1.5 block font-medium text-zinc-500">字体大小</label>
                      <select
                        value={settings.fontSize}
                        onChange={(e) =>
                          void updateSettings({
                            fontSize: e.target.value as 'sm' | 'md' | 'lg'
                          })
                        }
                        className="h-9 w-full rounded-lg border border-zinc-200 bg-zinc-50 px-3 outline-none dark:border-zinc-700 dark:bg-zinc-800"
                      >
                        <option value="sm">紧凑 (Small)</option>
                        <option value="md">标准 (Medium)</option>
                        <option value="lg">舒适 (Large)</option>
                      </select>
                    </div>
                  </div>

                  <label className="flex cursor-pointer items-center justify-between rounded-xl border border-zinc-200 p-3 dark:border-zinc-800">
                    <div>
                      <div className="font-medium">Enter 键直接发送消息</div>
                      <div className="text-[11px] text-zinc-500">
                        关闭后需使用 Ctrl/Cmd + Enter 发送，Enter 用于换行
                      </div>
                    </div>
                    <input
                      type="checkbox"
                      checked={settings.sendWithEnter}
                      onChange={(e) => void updateSettings({ sendWithEnter: e.target.checked })}
                      className="h-4 w-4 rounded accent-teal-600"
                    />
                  </label>

                  <label className="flex cursor-pointer items-center justify-between rounded-xl border border-zinc-200 p-3 dark:border-zinc-800">
                    <div>
                      <div className="font-medium">关闭窗口时最小化到系统托盘</div>
                      <div className="text-[11px] text-zinc-500">
                        保持后台连接与全局快捷键随时唤醒
                      </div>
                    </div>
                    <input
                      type="checkbox"
                      checked={settings.minimizeToTray}
                      onChange={(e) => void updateSettings({ minimizeToTray: e.target.checked })}
                      className="h-4 w-4 rounded accent-teal-600"
                    />
                  </label>

                  <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                    <div>
                      <label className="mb-1.5 block font-medium text-zinc-500">
                        全局唤起快捷键（失焦保存）
                      </label>
                      <input
                        type="text"
                        value={shortcutDraft}
                        onChange={(e) => setShortcutDraft(e.target.value)}
                        onBlur={() => {
                          if (shortcutDraft.trim() !== settings.globalShortcut) {
                            void updateSettings({ globalShortcut: shortcutDraft.trim() || 'Alt+Space' })
                          }
                        }}
                        placeholder="Alt+Space"
                        className="h-9 w-full rounded-lg border border-zinc-200 bg-zinc-50 px-3 font-mono outline-none dark:border-zinc-700 dark:bg-zinc-800"
                      />
                    </div>

                    <div>
                      <label className="mb-1.5 block font-medium text-zinc-500">
                        HTTP/SOCKS 代理地址（失焦保存）
                      </label>
                      <input
                        type="text"
                        value={proxyDraft}
                        onChange={(e) => setProxyDraft(e.target.value)}
                        onBlur={() => {
                          if (proxyDraft.trim() !== (settings.proxyUrl || '')) {
                            void updateSettings({ proxyUrl: proxyDraft.trim() })
                          }
                        }}
                        placeholder="http://127.0.0.1:7890"
                        className="h-9 w-full rounded-lg border border-zinc-200 bg-zinc-50 px-3 font-mono outline-none dark:border-zinc-700 dark:bg-zinc-800"
                      />
                    </div>
                  </div>
                </div>
              </section>

              {platformInfo && (
                <div className="rounded-xl border border-zinc-200 bg-white px-4 py-3 text-xs text-zinc-500 dark:border-zinc-800 dark:bg-zinc-900">
                  运行环境：{platformInfo.platform} ({platformInfo.arch}) · Electron/App v
                  {platformInfo.version}
                </div>
              )}
            </div>
          </div>
        )}

        {tab === 'backup' && (
          <div className="h-full overflow-y-auto p-4 @lg:p-6">
            <div className="mx-auto max-w-3xl space-y-5">
              {backupMsg && (
                <div className="rounded-xl border border-teal-500/30 bg-teal-600/10 px-4 py-2.5 text-xs text-teal-800 dark:text-teal-200">
                  {backupMsg}
                </div>
              )}

              <label className="chatpp-card flex cursor-pointer items-center gap-2 rounded-xl px-4 py-3 text-xs font-medium">
                <input
                  type="checkbox"
                  checked={includeSecrets}
                  onChange={(e) => setIncludeSecrets(e.target.checked)}
                  className="h-4 w-4 rounded accent-teal-600"
                />
                备份与配对导出中包含 API Key 及凭据（默认脱敏；开启后请妥善保管导出文件）
              </label>

              {/* Local ZIP Backup */}
              <section className="chatpp-card rounded-2xl p-5">
                <h2 className="text-sm font-semibold">本地 ZIP 全量备份与恢复</h2>
                <p className="mt-1 text-xs text-zinc-500">
                  将设置、服务商、预设、对话记录、知识库与 MCP 配置打包为 ZIP 归档。
                </p>
                <div className="mt-4 flex flex-wrap gap-2.5">
                  <button
                    type="button"
                    disabled={backupBusy}
                    onClick={() => void handleExportZip()}
                    className="chatpp-btn-primary inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-medium disabled:opacity-50"
                  >
                    <HardDriveDownload className="h-3.5 w-3.5" />
                    导出 ZIP 备份
                  </button>
                  <button
                    type="button"
                    disabled={backupBusy}
                    onClick={() => void handleImportZip()}
                    className="inline-flex items-center gap-1.5 rounded-xl border border-zinc-200 px-4 py-2 text-xs font-medium text-zinc-700 hover:bg-zinc-50 disabled:opacity-50 dark:border-zinc-700 dark:text-zinc-200 dark:hover:bg-zinc-800"
                  >
                    <HardDriveUpload className="h-3.5 w-3.5" />
                    从 ZIP 恢复
                  </button>
                </div>
              </section>

              {/* WebDAV / 坚果云 */}
              <section className="rounded-2xl border border-zinc-200 bg-white p-5 shadow-xs dark:border-zinc-800 dark:bg-zinc-900">
                <div className="flex items-center justify-between">
                  <div>
                    <h2 className="text-sm font-semibold">WebDAV 云同步 (支持坚果云)</h2>
                    <p className="mt-0.5 text-xs text-zinc-500">
                      坚果云默认服务器地址为 https://dav.jianguoyun.com/dav/，密码请使用应用专用密码。
                    </p>
                  </div>
                  {webdavConfig.lastBackupAt && (
                    <span className="text-[11px] text-zinc-400">
                      上次备份: {formatTime(webdavConfig.lastBackupAt)}
                    </span>
                  )}
                </div>

                <div className="mt-4 grid grid-cols-1 gap-3 text-xs sm:grid-cols-2">
                  <div>
                    <label className="mb-1 block font-medium text-zinc-500">WebDAV 地址</label>
                    <input
                      type="url"
                      value={webdavDraft.url}
                      onChange={(e) => scheduleWebdavSave({ url: e.target.value })}
                      onBlur={() => scheduleWebdavSave({}, true)}
                      className="h-9 w-full rounded-lg border border-zinc-200 bg-zinc-50 px-3 font-mono outline-none dark:border-zinc-700 dark:bg-zinc-800"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block font-medium text-zinc-500">远端路径</label>
                    <input
                      type="text"
                      value={webdavDraft.remotePath}
                      onChange={(e) => scheduleWebdavSave({ remotePath: e.target.value })}
                      onBlur={() => scheduleWebdavSave({}, true)}
                      className="h-9 w-full rounded-lg border border-zinc-200 bg-zinc-50 px-3 font-mono outline-none dark:border-zinc-700 dark:bg-zinc-800"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block font-medium text-zinc-500">账号 / 邮箱</label>
                    <input
                      type="text"
                      value={webdavDraft.username}
                      onChange={(e) => scheduleWebdavSave({ username: e.target.value })}
                      onBlur={() => scheduleWebdavSave({}, true)}
                      className="h-9 w-full rounded-lg border border-zinc-200 bg-zinc-50 px-3 outline-none dark:border-zinc-700 dark:bg-zinc-800"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block font-medium text-zinc-500">应用密码</label>
                    <input
                      type="password"
                      value={webdavDraft.password}
                      onChange={(e) => scheduleWebdavSave({ password: e.target.value })}
                      onBlur={() => scheduleWebdavSave({}, true)}
                      className="h-9 w-full rounded-lg border border-zinc-200 bg-zinc-50 px-3 outline-none dark:border-zinc-700 dark:bg-zinc-800"
                    />
                  </div>
                </div>

                <div className="mt-4 flex flex-wrap gap-2.5">
                  <button
                    type="button"
                    disabled={backupBusy || !webdavDraft.url || !webdavDraft.username}
                    onClick={() => void handleWebDAVBackup()}
                    className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 px-4 py-2 text-xs font-medium text-white hover:bg-emerald-500 disabled:opacity-40"
                  >
                    <Upload className="h-3.5 w-3.5" />
                    上传备份到 WebDAV
                  </button>
                  <button
                    type="button"
                    disabled={backupBusy || !webdavDraft.url || !webdavDraft.username}
                    onClick={() => void handleWebDAVRestore()}
                    className="inline-flex items-center gap-1.5 rounded-xl border border-zinc-200 px-4 py-2 text-xs font-medium text-zinc-700 hover:bg-zinc-50 disabled:opacity-40 dark:border-zinc-700 dark:text-zinc-200 dark:hover:bg-zinc-800"
                  >
                    <Download className="h-3.5 w-3.5" />
                    从 WebDAV 恢复
                  </button>
                </div>
              </section>

              {/* Mobile Pairing JSON */}
              <section className="chatpp-card rounded-2xl p-5">
                <div className="flex items-center gap-2">
                  <Smartphone className="h-4 w-4 text-teal-600 dark:text-teal-400" />
                  <h2 className="text-sm font-semibold">移动端配对配置导出 (Mobile Pairing JSON)</h2>
                </div>
                <p className="mt-1 text-xs text-zinc-500">
                  生成包含服务商接口与预设配置的 JSON 文件，方便快速同步到移动端客户端。
                </p>

                <div className="mt-4 flex flex-wrap gap-2.5">
                  <button
                    type="button"
                    disabled={backupBusy}
                    onClick={() => void handleGeneratePairing()}
                    className="inline-flex items-center gap-1.5 rounded-xl bg-zinc-900 px-4 py-2 text-xs font-medium text-white hover:bg-zinc-800 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-zinc-200"
                  >
                    生成配对 JSON
                  </button>
                  {pairingJson && (
                    <>
                      <button
                        type="button"
                        onClick={() => void handleCopyPairing()}
                        className="inline-flex items-center gap-1.5 rounded-xl border border-zinc-200 px-3 py-2 text-xs font-medium dark:border-zinc-700"
                      >
                        {pairingCopied ? (
                          <Check className="h-3.5 w-3.5 text-emerald-500" />
                        ) : (
                          <Copy className="h-3.5 w-3.5" />
                        )}
                        {pairingCopied ? '已复制' : '复制 JSON'}
                      </button>
                      <button
                        type="button"
                        onClick={handleDownloadPairing}
                        className="inline-flex items-center gap-1.5 rounded-xl border border-zinc-200 px-3 py-2 text-xs font-medium dark:border-zinc-700"
                      >
                        <Download className="h-3.5 w-3.5" />
                        下载 .json
                      </button>
                    </>
                  )}
                </div>

                {pairingJson && (
                  <pre className="mt-3 max-h-48 overflow-auto rounded-xl border border-zinc-200 bg-zinc-50 p-3 font-mono text-[11px] dark:border-zinc-800 dark:bg-zinc-950">
                    {pairingJson}
                  </pre>
                )}
              </section>
            </div>
          </div>
        )}
      </div>
    </div>
  )
}
