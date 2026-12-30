import { useEffect, useMemo, useRef, useState } from 'react'
import {
  AlertCircle,
  ArrowUpCircle,
  Check,
  Cloud,
  Copy,
  Cpu,
  Download,
  ExternalLink,
  Eye,
  EyeOff,
  Globe,
  HardDrive,
  HardDriveDownload,
  HardDriveUpload,
  Loader2,
  Palette,
  Plus,
  RefreshCw,
  Settings,
  ShieldCheck,
  Sliders,
  Smartphone,
  Trash2,
  Upload,
  Wifi,
  X
} from 'lucide-react'
import type {
  ModelCapabilities,
  ModelInfo,
  ProviderConfig,
  ProviderProtocol,
  WebDAVConfig,
  WebSearchConfig
} from '@shared/types'
import {
  GITHUB_RELEASES_PAGE,
  MAX_UPDATE_MIRROR_URLS,
  normalizeMirrorList,
  normalizeMirrorPrefix,
  parseMirrorUrlsInput
} from '@shared/updater'
import { useAppStore } from '@/store/useAppStore'
import { getBridge, isDesktopRuntime } from '@/lib/bridge'
import { getRuntimeKind, isStandalonePwa, isWebRuntime } from '@/lib/runtime'
import { BeautifyStudio } from '@/components/settings/BeautifyStudio'
import { cn, formatTime, uid } from '@/lib/utils'

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B'
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  let idx = 0
  let val = bytes
  while (val >= 1024 && idx < units.length - 1) {
    val /= 1024
    idx++
  }
  return `${val >= 10 || idx === 0 ? Math.round(val) : val.toFixed(1)} ${units[idx]}`
}

function formatUpdateModeLabel(mode?: string): string {
  switch (mode) {
    case 'electron-updater':
      return '应用内自动更新'
    case 'github-release':
      return 'GitHub 直链下载'
    case 'android-apk':
      return 'Android 应用内更新'
    default:
      return mode || ''
  }
}

function findRejectedMirrorLines(rawText: string): string[] {
  if (!rawText) return []
  const parts = rawText.split(/[\r\n,;]+/)
  const rejected: string[] = []
  const seen = new Set<string>()
  for (const part of parts) {
    const trimmed = part.trim()
    if (!trimmed) continue
    if (!normalizeMirrorPrefix(trimmed) && !seen.has(trimmed)) {
      seen.add(trimmed)
      rejected.push(trimmed)
    }
  }
  return rejected
}

function getProviderFingerprint(p: ProviderConfig | null): string {
  if (!p) return ''
  return JSON.stringify({
    id: p.id,
    name: p.name,
    protocol: p.protocol,
    baseUrl: p.baseUrl,
    apiKey: p.apiKey,
    enabled: p.enabled,
    models: p.models,
    customHeaders: p.customHeaders ?? null
  })
}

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
  const applySnapshot = useAppStore((s) => s.applySnapshot)
  const appUpdate = useAppStore((s) => s.appUpdate)
  const checkForUpdates = useAppStore((s) => s.checkForUpdates)
  const downloadUpdate = useAppStore((s) => s.downloadUpdate)
  const installUpdate = useAppStore((s) => s.installUpdate)
  const cancelUpdateDownload = useAppStore((s) => s.cancelUpdateDownload)

  const runtimeKind = getRuntimeKind()
  const isDesktop = isDesktopRuntime()
  const isWeb = isWebRuntime()
  const isPwa = isStandalonePwa()

  const tab = useAppStore((s) => s.settingsTab)
  const setTab = useAppStore((s) => s.setSettingsTab)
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
  const [confirmDeleteProviderId, setConfirmDeleteProviderId] = useState<string | null>(null)
  const [confirmDeleteModelId, setConfirmDeleteModelId] = useState<string | null>(null)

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
  const [mirrorUrlsDraft, setMirrorUrlsDraft] = useState(() =>
    (settings.updateMirrorUrls ?? []).join('\n')
  )

  // Backup & Sync states
  const [includeSecrets, setIncludeSecrets] = useState(false)
  const [backupMsg, setBackupMsg] = useState<string | null>(null)
  const [backupBusy, setBackupBusy] = useState(false)
  const [pairingJson, setPairingJson] = useState<string | null>(null)
  const [pairingCopied, setPairingCopied] = useState(false)
  const [updateInstallErr, setUpdateInstallErr] = useState<string | null>(null)
  const [storageInfo, setStorageInfo] = useState<{
    supported: boolean
    persisted: boolean | null
    usage?: number
    quota?: number
    busy?: boolean
    message?: string
  }>({ supported: typeof navigator !== 'undefined' && Boolean(navigator.storage), persisted: null })
  const [platformInfo, setPlatformInfo] = useState<{
    platform: string
    arch: string
    version: string
    shortcutError?: string
    secretsEncrypted?: boolean
  } | null>(null)

  const mountedRef = useRef(true)
  const settingsRef = useRef(settings)
  settingsRef.current = settings
  const providerSaveTimerRef = useRef<number | null>(null)
  const settingsSaveTimerRef = useRef<number | null>(null)
  const copyTimerRef = useRef<number | null>(null)
  const providerFocusedRef = useRef(false)
  const shortcutFocusedRef = useRef(false)
  const proxyFocusedRef = useRef(false)
  const tavilyFocusedRef = useRef(false)
  const searxngFocusedRef = useRef(false)
  const webdavFocusedRef = useRef(false)
  const mirrorUrlsFocusedRef = useRef(false)
  const shortcutDraftRef = useRef(shortcutDraft)
  shortcutDraftRef.current = shortcutDraft
  const proxyDraftRef = useRef(proxyDraft)
  proxyDraftRef.current = proxyDraft
  const tavilyKeyDraftRef = useRef(tavilyKeyDraft)
  tavilyKeyDraftRef.current = tavilyKeyDraft
  const searxngUrlDraftRef = useRef(searxngUrlDraft)
  searxngUrlDraftRef.current = searxngUrlDraft
  const mirrorUrlsDraftRef = useRef(mirrorUrlsDraft)
  mirrorUrlsDraftRef.current = mirrorUrlsDraft
  const mirrorHasRejectedRef = useRef(false)
  const shortcutDirtyRef = useRef(false)
  const proxyDirtyRef = useRef(false)
  const tavilyDirtyRef = useRef(false)
  const searxngDirtyRef = useRef(false)
  const webdavDirtyRef = useRef(false)
  const mirrorDirtyRef = useRef(false)
  const lastSavedMirrorKeyRef = useRef<string | null>(null)
  const mirrorSavePromiseRef = useRef<Promise<void> | null>(null)
  const providerDraftRef = useRef<ProviderConfig | null>(null)
  const webdavDraftRef = useRef<WebDAVConfig>({
    url: 'https://dav.jianguoyun.com/dav/',
    username: '',
    password: '',
    remotePath: '/ChatOne/chatone-backup.zip'
  })
  const upsertProviderRef = useRef(upsertProvider)
  const updateSettingsRef = useRef(updateSettings)
  const prevSelectedProviderIdRef = useRef<string>('')
  const prevProviderFingerprintRef = useRef<string>('')

  upsertProviderRef.current = upsertProvider
  updateSettingsRef.current = updateSettings

  const selectedProvider = useMemo(
    () => providers.find((p) => p.id === selectedProviderId) ?? providers[0] ?? null,
    [providers, selectedProviderId]
  )
  const selectedProviderFingerprint = useMemo(
    () => getProviderFingerprint(selectedProvider),
    [selectedProvider]
  )

  useEffect(() => {
    if (selectedProvider && selectedProvider.id !== selectedProviderId) {
      setSelectedProviderId(selectedProvider.id)
    }
  }, [selectedProvider, selectedProviderId])

  useEffect(() => {
    const idChanged = prevSelectedProviderIdRef.current !== (selectedProvider?.id ?? '')
    const fingerprintChanged = prevProviderFingerprintRef.current !== selectedProviderFingerprint
    if (idChanged) {
      prevSelectedProviderIdRef.current = selectedProvider?.id ?? ''
      prevProviderFingerprintRef.current = selectedProviderFingerprint
      const nextDraft = selectedProvider ? { ...selectedProvider, models: [...selectedProvider.models] } : null
      providerDraftRef.current = nextDraft
      setProviderDraft(nextDraft)
      setConfirmDeleteProviderId(null)
      setConfirmDeleteModelId(null)
      return
    }
    if (fingerprintChanged && !providerSaveTimerRef.current && !providerFocusedRef.current) {
      prevProviderFingerprintRef.current = selectedProviderFingerprint
      const nextDraft = selectedProvider ? { ...selectedProvider, models: [...selectedProvider.models] } : null
      providerDraftRef.current = nextDraft
      setProviderDraft(nextDraft)
    }
  }, [selectedProvider, selectedProviderFingerprint])

  useEffect(() => {
    if (!shortcutFocusedRef.current) {
      shortcutDirtyRef.current = false
      setShortcutDraft(settings.globalShortcut)
    }
  }, [settings.globalShortcut])

  useEffect(() => {
    if (!proxyFocusedRef.current) {
      proxyDirtyRef.current = false
      setProxyDraft(settings.proxyUrl || '')
    }
  }, [settings.proxyUrl])

  useEffect(() => {
    if (!tavilyFocusedRef.current) {
      tavilyDirtyRef.current = false
      setTavilyKeyDraft(settings.webSearch.tavilyApiKey || '')
    }
  }, [settings.webSearch.tavilyApiKey])

  useEffect(() => {
    if (!searxngFocusedRef.current) {
      searxngDirtyRef.current = false
      setSearxngUrlDraft(settings.webSearch.searxngUrl || '')
    }
  }, [settings.webSearch.searxngUrl])

  const normalizedMirrorKey = normalizeMirrorList(settings.updateMirrorUrls ?? []).join('\n')
  const rejectedMirrorLines = useMemo(
    () => findRejectedMirrorLines(mirrorUrlsDraft),
    [mirrorUrlsDraft]
  )
  mirrorHasRejectedRef.current = rejectedMirrorLines.length > 0
  useEffect(() => {
    if (lastSavedMirrorKeyRef.current === normalizedMirrorKey) {
      lastSavedMirrorKeyRef.current = null
    }
    if (!mirrorUrlsFocusedRef.current && !mirrorHasRejectedRef.current) {
      mirrorDirtyRef.current = false
      setMirrorUrlsDraft(normalizedMirrorKey)
    }
  }, [normalizedMirrorKey])

  const webdavConfig: WebDAVConfig = settings.webdav ?? {
    url: 'https://dav.jianguoyun.com/dav/',
    username: '',
    password: '',
    remotePath: '/ChatOne/chatone-backup.zip'
  }
  const [webdavDraft, setWebdavDraft] = useState<WebDAVConfig>(webdavConfig)
  webdavDraftRef.current = webdavDraft

  useEffect(() => {
    if (!settingsSaveTimerRef.current && !webdavFocusedRef.current) {
      webdavDirtyRef.current = false
      setWebdavDraft(webdavConfig)
    }
  }, [
    webdavConfig.url,
    webdavConfig.username,
    webdavConfig.password,
    webdavConfig.remotePath,
    webdavConfig.lastBackupAt
  ])

  const resetAllFocusRefs = () => {
    providerFocusedRef.current = false
    shortcutFocusedRef.current = false
    proxyFocusedRef.current = false
    tavilyFocusedRef.current = false
    searxngFocusedRef.current = false
    webdavFocusedRef.current = false
    mirrorUrlsFocusedRef.current = false
  }

  const flushMirrorUrlsDraft = async (resetFocus = true) => {
    if (resetFocus) {
      mirrorUrlsFocusedRef.current = false
    }
    const raw = mirrorUrlsDraftRef.current
    const parsed = parseMirrorUrlsInput(raw)
    const nextKey = parsed.join('\n')
    const persistedKey = normalizeMirrorList(settingsRef.current.updateMirrorUrls ?? []).join('\n')
    const rejected = findRejectedMirrorLines(raw)
    mirrorHasRejectedRef.current = rejected.length > 0
    if (resetFocus && rejected.length === 0 && raw !== nextKey && mountedRef.current) {
      setMirrorUrlsDraft(nextKey)
    }
    const wasDirty = mirrorDirtyRef.current
    mirrorDirtyRef.current = false
    if (!wasDirty && nextKey === persistedKey) return
    if (nextKey === persistedKey) return
    if (lastSavedMirrorKeyRef.current === nextKey) {
      if (mirrorSavePromiseRef.current) {
        await mirrorSavePromiseRef.current
      }
      return
    }
    lastSavedMirrorKeyRef.current = nextKey
    let savePromise: Promise<void> | null = null
    savePromise = (async () => {
      try {
        await updateSettingsRef.current({ updateMirrorUrls: parsed })
      } catch {
        lastSavedMirrorKeyRef.current = null
      } finally {
        if (savePromise && mirrorSavePromiseRef.current === savePromise) {
          mirrorSavePromiseRef.current = null
        }
      }
    })()
    mirrorSavePromiseRef.current = savePromise
    await savePromise
  }

  const flushShortcutDraft = async () => {
    shortcutFocusedRef.current = false
    if (!shortcutDirtyRef.current) return
    shortcutDirtyRef.current = false
    const normalized = shortcutDraftRef.current.trim() || 'CommandOrControl+Shift+Space'
    if (normalized !== settingsRef.current.globalShortcut) {
      try {
        await updateSettingsRef.current({ globalShortcut: normalized })
        if (mountedRef.current) {
          const info = await getBridge().getPlatformInfo().catch(() => null)
          if (info && mountedRef.current) setPlatformInfo(info)
        }
      } catch {
        // ignore save errors during flush
      }
    }
  }

  const flushProxyDraft = async () => {
    proxyFocusedRef.current = false
    if (!proxyDirtyRef.current) return
    proxyDirtyRef.current = false
    const normalized = proxyDraftRef.current.trim()
    if (normalized !== (settingsRef.current.proxyUrl || '')) {
      await updateSettingsRef.current({ proxyUrl: normalized }).catch(() => {})
    }
  }

  const flushSearchDrafts = async () => {
    tavilyFocusedRef.current = false
    searxngFocusedRef.current = false
    const patch: Partial<WebSearchConfig> = {}
    if (tavilyDirtyRef.current) {
      tavilyDirtyRef.current = false
      if (tavilyKeyDraftRef.current !== (settingsRef.current.webSearch.tavilyApiKey || '')) {
        patch.tavilyApiKey = tavilyKeyDraftRef.current
      }
    }
    if (searxngDirtyRef.current) {
      searxngDirtyRef.current = false
      if (searxngUrlDraftRef.current !== (settingsRef.current.webSearch.searxngUrl || '')) {
        patch.searxngUrl = searxngUrlDraftRef.current
      }
    }
    if (Object.keys(patch).length > 0) {
      await updateSettingsRef.current({
        webSearch: { ...settingsRef.current.webSearch, ...patch }
      }).catch(() => {})
    }
  }

  const flushWebdavDraft = async () => {
    webdavFocusedRef.current = false
    const hadTimer = Boolean(settingsSaveTimerRef.current)
    if (settingsSaveTimerRef.current) {
      clearTimeout(settingsSaveTimerRef.current)
      settingsSaveTimerRef.current = null
    }
    if (!hadTimer && !webdavDirtyRef.current) return
    webdavDirtyRef.current = false
    await updateSettingsRef.current({ webdav: webdavDraftRef.current }).catch(() => {})
  }

  const flushAllPendingDrafts = async () => {
    resetAllFocusRefs()
    const hasPendingProvider = Boolean(
      providerSaveTimerRef.current ||
        (providerDraftRef.current &&
          getProviderFingerprint(providerDraftRef.current) !== prevProviderFingerprintRef.current)
    )
    const tasks: Array<Promise<unknown>> = [
      ...(hasPendingProvider ? [flushProviderDraft().catch(() => {})] : []),
      flushShortcutDraft().catch(() => {}),
      flushProxyDraft().catch(() => {}),
      flushSearchDrafts().catch(() => {}),
      flushWebdavDraft().catch(() => {}),
      flushMirrorUrlsDraft(true).catch(() => {})
    ]
    await Promise.all(tasks)
  }

  const flushPendingSavesOnLeave = () => {
    void flushAllPendingDrafts()
  }

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      flushPendingSavesOnLeave()
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current)
    }
  }, [])

  useEffect(() => {
    return () => {
      void flushAllPendingDrafts()
    }
  }, [tab])

  useEffect(() => {
    getBridge()
      .getPlatformInfo()
      .then((info) => {
        if (mountedRef.current) setPlatformInfo(info)
      })
      .catch(() => undefined)
    if (isWeb && typeof navigator !== 'undefined' && navigator.storage) {
      void Promise.all([
        navigator.storage.persisted?.().catch(() => null) ?? Promise.resolve(null),
        navigator.storage.estimate?.().catch(() => null) ?? Promise.resolve(null)
      ]).then(([persisted, est]) => {
        if (!mountedRef.current) return
        setStorageInfo((prev) => ({
          ...prev,
          supported: true,
          persisted: typeof persisted === 'boolean' ? persisted : null,
          usage: est?.usage,
          quota: est?.quota
        }))
      })
    }
  }, [])

  const currentProvider = providerDraft ?? selectedProvider

  const flushProviderDraft = async (override?: ProviderConfig) => {
    if (providerSaveTimerRef.current) {
      clearTimeout(providerSaveTimerRef.current)
      providerSaveTimerRef.current = null
    }
    const target = override ?? providerDraftRef.current
    if (target) {
      prevProviderFingerprintRef.current = getProviderFingerprint(target)
      await upsertProviderRef.current(target)
    }
  }

  const handleProviderChange = (patch: Partial<ProviderConfig>, immediate = false) => {
    if (!currentProvider) return
    const next = { ...currentProvider, ...patch }
    providerDraftRef.current = next
    setProviderDraft(next)
    if (providerSaveTimerRef.current) {
      clearTimeout(providerSaveTimerRef.current)
      providerSaveTimerRef.current = null
    }
    if (immediate) {
      prevProviderFingerprintRef.current = getProviderFingerprint(next)
      void upsertProviderRef.current(next).catch(() => {})
    } else {
      providerSaveTimerRef.current = window.setTimeout(() => {
        providerSaveTimerRef.current = null
        prevProviderFingerprintRef.current = getProviderFingerprint(next)
        void upsertProviderRef.current(next).catch(() => {})
      }, 300)
    }
  }

  const scheduleWebdavSave = (patch: Partial<WebDAVConfig>, immediate = false) => {
    const next = { ...webdavDraftRef.current, ...patch }
    webdavDraftRef.current = next
    setWebdavDraft(next)
    if (Object.keys(patch).length > 0) {
      webdavDirtyRef.current = true
    }
    if (settingsSaveTimerRef.current) {
      clearTimeout(settingsSaveTimerRef.current)
      settingsSaveTimerRef.current = null
    }
    if (immediate) {
      if (!webdavDirtyRef.current) return
      webdavDirtyRef.current = false
      void updateSettingsRef.current({ webdav: next }).catch(() => {})
    } else {
      settingsSaveTimerRef.current = window.setTimeout(() => {
        settingsSaveTimerRef.current = null
        if (!webdavDirtyRef.current) return
        webdavDirtyRef.current = false
        void updateSettingsRef.current({ webdav: next }).catch(() => {})
      }, 350)
    }
  }

  const handleRequestPersistStorage = async () => {
    if (typeof navigator === 'undefined' || !navigator.storage?.persist) {
      setStorageInfo((prev) => ({
        ...prev,
        message: '当前浏览器不支持持久化存储 API，建议定期导出 ZIP 备份。'
      }))
      return
    }
    setStorageInfo((prev) => ({ ...prev, busy: true, message: undefined }))
    try {
      const granted = await navigator.storage.persist()
      const est = await navigator.storage.estimate?.().catch(() => null)
      setStorageInfo({
        supported: true,
        persisted: granted,
        usage: est?.usage,
        quota: est?.quota,
        busy: false,
        message: granted
          ? '已获得浏览器持久化存储授权，本地对话不易被自动清理。'
          : '浏览器暂未授予持久化权限（可将本站加入主屏幕/书签并定期使用后再试，或定期导出 ZIP 备份）。'
      })
    } catch (err) {
      setStorageInfo((prev) => ({
        ...prev,
        busy: false,
        message: err instanceof Error ? err.message : '申请持久化存储失败'
      }))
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
    const targetId = currentProvider.id
    const snapshot = { ...currentProvider, models: [...currentProvider.models] }
    setFetchingModels(true)
    setTestResult(null)
    try {
      await flushProviderDraft(snapshot)
      const models = await getBridge().fetchProviderModels(snapshot)
      const latestStoreProvider = useAppStore.getState().providers.find((p) => p.id === targetId)
      const activeDraft = providerDraftRef.current
      const base =
        activeDraft && activeDraft.id === targetId
          ? activeDraft
          : (latestStoreProvider ?? snapshot)
      const merged: ProviderConfig = { ...base, models }
      if (activeDraft && activeDraft.id === targetId) {
        providerDraftRef.current = merged
        setProviderDraft(merged)
      }
      prevProviderFingerprintRef.current = getProviderFingerprint(merged)
      await upsertProviderRef.current(merged)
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

  const handleDownloadPairing = async () => {
    if (!pairingJson) return
    try {
      const filename = `chatone-mobile-pairing-${new Date().toISOString().slice(0, 10)}.json`
      const res = await getBridge().exportTextFile(filename, pairingJson, 'application/json')
      if (res.saved) {
        setBackupMsg(`配对配置已导出: ${res.path ?? filename}`)
      }
    } catch (err) {
      setBackupMsg(`导出配对文件失败: ${err instanceof Error ? err.message : String(err)}`)
    }
  }

  const defaultProvider = providers.find((p) => p.id === settings.defaultProviderId)

  return (
    <div className="flex h-full min-w-0 flex-col bg-[var(--bg-app)] text-[var(--text-primary)]">
      {/* Header & Tabs */}
      <header className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)]/80 px-4 py-3 backdrop-blur-md @lg:px-6 @lg:py-3.5">
        <div className="flex shrink-0 items-center gap-2.5">
          <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg chatone-accent-pill border">
            <Settings className="h-4 w-4" />
          </div>
          <h1 className="whitespace-nowrap text-base font-semibold">应用设置</h1>
        </div>

        <nav className="chatone-mobile-scroll-x flex w-full flex-nowrap items-center gap-1 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-muted)] p-1 @lg:w-auto @lg:max-w-full @lg:flex-wrap">
          {[
            { id: 'providers' as const, label: '模型服务商', icon: Cpu },
            { id: 'search' as const, label: '联网搜索', icon: Globe },
            { id: 'beautify' as const, label: '美化与渲染', icon: Palette },
            { id: 'general' as const, label: isDesktop ? '通用与快捷键' : '通用与关于', icon: Sliders },
            { id: 'backup' as const, label: '备份与同步', icon: Cloud }
          ].map((item) => {
            const Icon = item.icon
            const active = tab === item.id
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => {
                  void flushAllPendingDrafts().catch(() => {})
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
            {/* Providers Sidebar (compact grid/dropdown strip on narrow screens) */}
            <aside className="flex shrink-0 flex-col border-b border-[var(--border-subtle)] bg-[var(--bg-sidebar)] @2xl:w-60 @2xl:border-r @2xl:border-b-0 @3xl:w-64">
              <div className="flex shrink-0 items-center justify-between gap-2 border-b border-[var(--border-subtle)] px-3.5 py-2.5">
                <span className="whitespace-nowrap text-xs font-semibold text-[var(--text-secondary)]">服务商列表</span>
                <div className="flex items-center gap-2">
                  <select
                    aria-label="快速切换服务商"
                    value={currentProvider?.id ?? ''}
                    onChange={(e) => {
                      void flushProviderDraft().catch(() => {})
                      setSelectedProviderId(e.target.value)
                      setTestResult(null)
                    }}
                    className="h-7 max-w-[160px] rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 text-[11px] outline-none @2xl:hidden"
                  >
                    {providers.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name} ({p.models.length})
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    onClick={() => void handleAddCustomProvider().catch(() => {})}
                    className="chatone-btn-primary inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-md px-2 py-1 text-[11px] font-medium"
                  >
                    <Plus className="h-3 w-3 shrink-0" />
                    自定义
                  </button>
                </div>
              </div>
              <div className="hidden min-h-0 flex-1 space-y-1 overflow-y-auto p-2.5 @2xl:block">
                {providers.map((p) => {
                  const active = currentProvider?.id === p.id
                  return (
                    <button
                      key={p.id}
                      type="button"
                      onClick={() => {
                        void flushProviderDraft().catch(() => {})
                        setSelectedProviderId(p.id)
                        setTestResult(null)
                      }}
                      className={cn(
                        'flex w-full items-center justify-between rounded-xl px-3 py-2 text-left text-xs transition',
                        active
                          ? 'chatone-accent-pill border font-semibold'
                          : 'text-[var(--text-primary)] hover:bg-[var(--bg-muted)]'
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

              {/* Compact horizontal chip strip on narrow screens */}
              <div className="chatone-mobile-scroll-x flex gap-1.5 px-3 py-2 @2xl:hidden">
                {providers.map((p) => {
                  const active = currentProvider?.id === p.id
                  return (
                    <button
                      key={p.id}
                      type="button"
                      onClick={() => {
                        void flushProviderDraft().catch(() => {})
                        setSelectedProviderId(p.id)
                        setTestResult(null)
                      }}
                      className={cn(
                        'inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border px-2.5 py-1.5 text-[11px] transition',
                        active
                          ? 'chatone-accent-pill font-semibold'
                          : 'border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-primary)]'
                      )}
                    >
                      <span
                        className={cn(
                          'h-1.5 w-1.5 shrink-0 rounded-full',
                          p.enabled ? 'bg-emerald-500' : 'bg-zinc-300 dark:bg-zinc-700'
                        )}
                      />
                      <span>{p.name}</span>
                    </button>
                  )
                })}
              </div>

              {/* Global Default Model Picker */}
              <div className="shrink-0 space-y-1.5 border-t border-[var(--border-subtle)] p-2.5 @2xl:space-y-2 @2xl:p-3">
                <div className="text-[11px] font-semibold text-[var(--text-muted)]">全局默认模型</div>
                <div className="grid grid-cols-2 gap-2 @2xl:grid-cols-1">
                  <select
                    value={settings.defaultProviderId || ''}
                    onChange={(e) => {
                      const pid = e.target.value
                      const p = providers.find((item) => item.id === pid)
                      void updateSettings({
                        defaultProviderId: pid,
                        defaultModelId: p?.models[0]?.id ?? ''
                      }).catch(() => {})
                    }}
                    className="h-8 w-full min-w-0 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-muted)] px-2 text-xs outline-none"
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
                    onChange={(e) => void updateSettings({ defaultModelId: e.target.value }).catch(() => {})}
                    className="h-8 w-full min-w-0 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-muted)] px-2 text-xs outline-none"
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
                  {isWeb && (
                    <details className="rounded-xl border border-amber-400/35 bg-amber-50/70 px-3.5 py-2.5 text-xs text-amber-900 dark:border-amber-500/30 dark:bg-amber-950/35 dark:text-amber-200">
                      <summary className="cursor-pointer font-medium">
                        网页版直连说明（浏览器 CORS 跨域限制）
                      </summary>
                      <p className="mt-1.5 leading-relaxed text-[11px] opacity-90">
                        在浏览器网页版中直接请求模型 API 或 WebDAV 会受到目标服务器 CORS 策略约束。若出现连接或跨域报错，请使用已开启 CORS 的中转接口地址，或前往「通用与关于」下载桌面端 / Android 客户端获得完整直连能力。
                      </p>
                    </details>
                  )}

                  <section className="chatone-card rounded-2xl p-4 @lg:p-5">
                    <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--border-subtle)] pb-4">
                      <div className="flex min-w-0 flex-1 items-center gap-2">
                        <input
                          type="text"
                          value={currentProvider.name}
                          onFocus={() => {
                            providerFocusedRef.current = true
                          }}
                          onChange={(e) => handleProviderChange({ name: e.target.value })}
                          onBlur={() => {
                            providerFocusedRef.current = false
                            void flushProviderDraft().catch(() => {})
                          }}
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
                        {!currentProvider.isBuiltin &&
                          (confirmDeleteProviderId === currentProvider.id ? (
                            <div className="inline-flex items-center gap-1.5 rounded-lg border border-rose-300/70 bg-rose-50 px-2 py-1 dark:border-rose-500/40 dark:bg-rose-950/60">
                              <button
                                type="button"
                                onClick={() => {
                                  const idToDelete = currentProvider.id
                                  setConfirmDeleteProviderId(null)
                                  void deleteProvider(idToDelete).catch((err) =>
                                    setTestResult({
                                      ok: false,
                                      message: err instanceof Error ? err.message : '删除服务商失败'
                                    })
                                  )
                                }}
                                className="whitespace-nowrap text-[11px] font-medium text-rose-600 hover:underline dark:text-rose-300"
                              >
                                确认删除
                              </button>
                              <button
                                type="button"
                                onClick={() => setConfirmDeleteProviderId(null)}
                                className="whitespace-nowrap text-[11px] text-zinc-500 hover:text-zinc-800 dark:text-zinc-400"
                              >
                                取消
                              </button>
                            </div>
                          ) : (
                            <button
                              type="button"
                              onClick={() => setConfirmDeleteProviderId(currentProvider.id)}
                              className="inline-flex min-w-7 min-h-7 items-center justify-center rounded-lg p-1.5 text-zinc-400 hover:bg-rose-50 hover:text-rose-600 dark:hover:bg-rose-500/15"
                              title="删除自定义服务商"
                            >
                              <Trash2 className="h-4 w-4" />
                            </button>
                          ))}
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
                          onFocus={() => {
                            providerFocusedRef.current = true
                          }}
                          onChange={(e) => handleProviderChange({ baseUrl: e.target.value })}
                          onBlur={() => {
                            providerFocusedRef.current = false
                            void flushProviderDraft().catch(() => {})
                          }}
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
                            onFocus={() => {
                              providerFocusedRef.current = true
                            }}
                            onChange={(e) => handleProviderChange({ apiKey: e.target.value })}
                            onBlur={() => {
                              providerFocusedRef.current = false
                              void flushProviderDraft().catch(() => {})
                            }}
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
                        className="chatone-btn-primary inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg px-3 text-xs font-medium disabled:opacity-50"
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
                  <section className="chatone-card rounded-2xl p-5">
                    <h3 className="mb-3 text-sm font-semibold">
                      模型列表 ({currentProvider.models.length})
                    </h3>

                    {/* Add Model Form */}
                    <div className="mb-4 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-muted)]/55 p-3.5">
                      <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
                        <input
                          type="text"
                          value={newModelId}
                          onChange={(e) => setNewModelId(e.target.value)}
                          placeholder="模型 ID (如 gpt-6.3-astra)"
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
                          className="chatone-btn-primary inline-flex h-7 shrink-0 items-center gap-1 whitespace-nowrap rounded-lg px-3 text-xs font-medium disabled:opacity-40"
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
                            {confirmDeleteModelId === m.id ? (
                              <div className="inline-flex shrink-0 items-center gap-1.5 rounded-md border border-rose-300/70 bg-rose-50 px-2 py-0.5 dark:border-rose-500/40 dark:bg-rose-950/60">
                                <button
                                  type="button"
                                  onClick={() => {
                                    setConfirmDeleteModelId(null)
                                    void handleRemoveModel(m.id).catch(() => {})
                                  }}
                                  className="whitespace-nowrap text-[11px] font-medium text-rose-600 hover:underline dark:text-rose-300"
                                >
                                  确认移除
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setConfirmDeleteModelId(null)}
                                  className="whitespace-nowrap text-[11px] text-zinc-500 hover:text-zinc-800 dark:text-zinc-400"
                                >
                                  取消
                                </button>
                              </div>
                            ) : (
                              <button
                                type="button"
                                onClick={() => setConfirmDeleteModelId(m.id)}
                                className="inline-flex min-w-7 min-h-7 shrink-0 items-center justify-center rounded-md p-1 text-zinc-400 hover:bg-rose-50 hover:text-rose-600 dark:hover:bg-rose-500/15"
                                title="移除模型"
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                              </button>
                            )}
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
            <div className="chatone-card mx-auto max-w-2xl rounded-2xl p-4 @lg:p-6">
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
                      onFocus={() => {
                        tavilyFocusedRef.current = true
                      }}
                      onChange={(e) => {
                        tavilyDirtyRef.current = true
                        setTavilyKeyDraft(e.target.value)
                      }}
                      onBlur={() => {
                        void flushSearchDrafts()
                      }}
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
                      onFocus={() => {
                        searxngFocusedRef.current = true
                      }}
                      onChange={(e) => {
                        searxngDirtyRef.current = true
                        setSearxngUrlDraft(e.target.value)
                      }}
                      onBlur={() => {
                        void flushSearchDrafts()
                      }}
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

        {tab === 'beautify' && <BeautifyStudio />}

        {tab === 'general' && (
          <div className="h-full overflow-y-auto p-4 @lg:p-6">
            <div className="mx-auto max-w-2xl space-y-5">
              <section className="chatone-card rounded-2xl p-4 @lg:p-6">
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
                      <div className="font-medium">对话首轮完成后自动生成标题</div>
                      <div className="text-[11px] text-zinc-500">
                        首轮问答结束后调用当前模型提炼简短标题（仅在未手动改名时生效）
                      </div>
                    </div>
                    <input
                      type="checkbox"
                      checked={settings.autoGenerateTitle !== false}
                      onChange={(e) =>
                        void updateSettings({ autoGenerateTitle: e.target.checked })
                      }
                      className="h-4 w-4 rounded accent-teal-600"
                    />
                  </label>

                  {isDesktop && (
                    <>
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
                          onChange={(e) =>
                            void updateSettings({ minimizeToTray: e.target.checked }).catch(() => {})
                          }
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
                            onFocus={() => {
                              shortcutFocusedRef.current = true
                            }}
                            onChange={(e) => {
                              shortcutDirtyRef.current = true
                              setShortcutDraft(e.target.value)
                            }}
                            onBlur={() => {
                              void flushShortcutDraft()
                            }}
                            placeholder="CommandOrControl+Shift+Space"
                            className="h-9 w-full rounded-lg border border-zinc-200 bg-zinc-50 px-3 font-mono outline-none dark:border-zinc-700 dark:bg-zinc-800"
                          />
                          {platformInfo?.shortcutError && (
                            <div className="mt-1.5 flex items-start gap-1 text-[11px] text-amber-600 dark:text-amber-400">
                              <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                              <span>{platformInfo.shortcutError}</span>
                            </div>
                          )}
                        </div>

                        <div>
                          <label className="mb-1.5 block font-medium text-zinc-500">
                            HTTP/SOCKS 代理地址（失焦保存）
                          </label>
                          <input
                            type="text"
                            value={proxyDraft}
                            onFocus={() => {
                              proxyFocusedRef.current = true
                            }}
                            onChange={(e) => {
                              proxyDirtyRef.current = true
                              setProxyDraft(e.target.value)
                            }}
                            onBlur={() => {
                              void flushProxyDraft()
                            }}
                            placeholder="http://127.0.0.1:7890"
                            className="h-9 w-full rounded-lg border border-zinc-200 bg-zinc-50 px-3 font-mono outline-none dark:border-zinc-700 dark:bg-zinc-800"
                          />
                        </div>
                      </div>
                    </>
                  )}
                </div>
              </section>

              {/* App Updates / Web PWA Status Card */}
              {isWeb ? (
                <section className="chatone-card rounded-2xl p-4 @lg:p-6 space-y-4">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div>
                      <div className="flex flex-wrap items-center gap-2">
                        <Globe className="h-4 w-4 text-teal-600 dark:text-teal-400" />
                        <h2 className="text-sm font-semibold">
                          网页版（{isPwa ? 'PWA 独立应用' : 'Web / PWA'}）
                        </h2>
                        <span className="rounded-md bg-[var(--bg-muted)] px-2 py-0.5 font-mono text-[11px] text-[var(--text-secondary)]">
                          v{appUpdate.currentVersion || platformInfo?.version || '1.0.0'}
                        </span>
                      </div>
                      <p className="mt-1 text-xs leading-relaxed text-zinc-500">
                        刷新页面或通过 PWA 自动获取最新网页版；本地对话与设置保存在当前浏览器存储中，建议开启持久化存储并定期导出 ZIP 备份。
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() =>
                        void getBridge()
                          .openExternal(GITHUB_RELEASES_PAGE)
                          .catch(() => {})
                      }
                      className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg border border-zinc-200 px-3 text-xs font-medium text-zinc-700 hover:bg-zinc-50 dark:border-zinc-700 dark:text-zinc-200 dark:hover:bg-zinc-800"
                    >
                      <ExternalLink className="h-3.5 w-3.5" />
                      下载桌面版 / Android 客户端
                    </button>
                  </div>

                  <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-muted)]/40 p-3.5 text-xs space-y-2.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        {storageInfo.persisted ? (
                          <ShieldCheck className="h-4 w-4 shrink-0 text-emerald-600 dark:text-emerald-400" />
                        ) : (
                          <HardDrive className="h-4 w-4 shrink-0 text-zinc-500" />
                        )}
                        <div>
                          <div className="font-medium text-[var(--text-primary)]">
                            浏览器本地持久化存储：
                            <span
                              className={cn(
                                'ml-1',
                                storageInfo.persisted === true
                                  ? 'text-emerald-600 dark:text-emerald-400'
                                  : 'text-amber-600 dark:text-amber-400'
                              )}
                            >
                              {storageInfo.persisted === true
                                ? '已授权'
                                : storageInfo.persisted === false
                                  ? '未授权'
                                  : '未知'}
                            </span>
                          </div>
                          {storageInfo.usage !== undefined && storageInfo.quota !== undefined && (
                            <div className="text-[11px] text-zinc-500">
                              估算已用空间：{formatBytes(storageInfo.usage)} /{' '}
                              {formatBytes(storageInfo.quota)}
                            </div>
                          )}
                        </div>
                      </div>
                      <button
                        type="button"
                        disabled={storageInfo.busy || storageInfo.persisted === true}
                        onClick={() => void handleRequestPersistStorage()}
                        className="chatone-btn-primary inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg px-3 text-xs font-medium disabled:opacity-50"
                      >
                        {storageInfo.busy && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                        {storageInfo.persisted === true
                          ? '已保护本地数据'
                          : '申请浏览器持久化存储'}
                      </button>
                    </div>
                    {storageInfo.message && (
                      <p className="text-[11px] leading-relaxed text-[var(--text-secondary)]">
                        {storageInfo.message}
                      </p>
                    )}
                  </div>
                </section>
              ) : (
                <section className="chatone-card rounded-2xl p-4 @lg:p-6">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div>
                      <div className="flex items-center gap-2">
                        <ArrowUpCircle className="h-4 w-4 text-teal-600 dark:text-teal-400" />
                        <h2 className="text-sm font-semibold">应用版本与自动更新</h2>
                        <span className="rounded-md bg-[var(--bg-muted)] px-2 py-0.5 font-mono text-[11px] text-[var(--text-secondary)]">
                          v{appUpdate.currentVersion || platformInfo?.version || '1.0.0'}
                        </span>
                      </div>
                      <p className="mt-1 text-xs text-zinc-500">
                        通过 GitHub Releases 检测新版本，支持 Windows/macOS/Linux 与 Android APK 应用内下载更新。
                      </p>
                    </div>

                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        disabled={
                          appUpdate.stage === 'checking' ||
                          appUpdate.stage === 'downloading' ||
                          appUpdate.stage === 'installing'
                        }
                        onClick={async () => {
                          setUpdateInstallErr(null)
                          await flushMirrorUrlsDraft(true)
                          try {
                            await checkForUpdates(true)
                          } catch (err) {
                            setUpdateInstallErr(
                              err instanceof Error ? err.message : '检查更新失败'
                            )
                          }
                        }}
                        className="chatone-btn-primary inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg px-3 text-xs font-medium disabled:opacity-50"
                      >
                        {appUpdate.stage === 'checking' ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <RefreshCw className="h-3.5 w-3.5" />
                        )}
                        {appUpdate.stage === 'checking' ? '正在检查...' : '检查更新'}
                      </button>

                      <button
                        type="button"
                        onClick={() =>
                          void getBridge()
                            .openExternal(appUpdate.releaseUrl || GITHUB_RELEASES_PAGE)
                            .catch(() => {})
                        }
                        className="inline-flex h-8 shrink-0 items-center gap-1 rounded-lg border border-zinc-200 px-2.5 text-xs font-medium text-zinc-700 hover:bg-zinc-50 dark:border-zinc-700 dark:text-zinc-200 dark:hover:bg-zinc-800"
                      >
                        <ExternalLink className="h-3.5 w-3.5" />
                        发布页
                      </button>
                    </div>
                  </div>

                  <label className="mt-4 flex cursor-pointer items-center justify-between rounded-xl border border-zinc-200 p-3 text-xs dark:border-zinc-800">
                    <div>
                      <div className="font-medium">自动检查新版本（启动及每 24 小时）</div>
                      <div className="text-[11px] text-zinc-500">
                        启动后及每 24 小时静默检测 GitHub Releases 是否有新版可用，不自动下载大体积安装包
                      </div>
                    </div>
                    <input
                      type="checkbox"
                      checked={settings.autoCheckUpdates !== false}
                      onChange={(e) =>
                        void updateSettings({ autoCheckUpdates: e.target.checked }).catch(() => {})
                      }
                      className="h-4 w-4 rounded accent-teal-600"
                    />
                  </label>

                  <div className="mt-3 space-y-2.5 rounded-xl border border-zinc-200 p-3 text-xs dark:border-zinc-800">
                    <label className="flex cursor-pointer items-center justify-between gap-3">
                      <div>
                        <div className="font-medium">优先使用镜像加速更新（失败自动回退 GitHub 原站）</div>
                        <div className="text-[11px] text-zinc-500">
                          开启后先尝试下方自填的 HTTPS 镜像前缀，失败或校验不通过时自动回退至 GitHub 官方地址
                        </div>
                      </div>
                      <input
                        type="checkbox"
                        checked={settings.updateMirrorEnabled !== false}
                        onChange={async (e) => {
                          const enabled = e.target.checked
                          await flushMirrorUrlsDraft(true)
                          await updateSettings({ updateMirrorEnabled: enabled }).catch(() => {})
                        }}
                        className="h-4 w-4 shrink-0 rounded accent-teal-600"
                      />
                    </label>

                    <div className={cn(settings.updateMirrorEnabled === false && 'opacity-60')}>
                      <label className="mb-1 block text-[11px] font-medium text-zinc-500">
                        HTTPS 镜像前缀（每行一个，最多 {MAX_UPDATE_MIRROR_URLS} 个）
                      </label>
                      <textarea
                        rows={3}
                        value={mirrorUrlsDraft}
                        autoCapitalize="none"
                        autoCorrect="off"
                        spellCheck={false}
                        onFocus={() => {
                          mirrorUrlsFocusedRef.current = true
                        }}
                        onChange={(e) => {
                          mirrorDirtyRef.current = true
                          setMirrorUrlsDraft(e.target.value)
                        }}
                        onBlur={() => {
                          void flushMirrorUrlsDraft(true)
                        }}
                        placeholder={'https://你的域名/\nhttps://mirror.example.com/'}
                        className="w-full rounded-lg border border-zinc-200 bg-zinc-50 px-3 py-2 font-mono text-base leading-relaxed outline-none focus:border-teal-500 sm:text-[11px] dark:border-zinc-700 dark:bg-zinc-800"
                      />
                      {rejectedMirrorLines.length > 0 && (
                        <div className="mt-1.5 flex items-start gap-1.5 rounded-lg border border-amber-300/60 bg-amber-50/80 px-2.5 py-1.5 text-[11px] text-amber-800 dark:border-amber-500/30 dark:bg-amber-950/40 dark:text-amber-200">
                          <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                          <span className="break-all">
                            以下 {rejectedMirrorLines.length} 行未生效（仅支持不含查询参数/认证信息的公网 HTTPS 前缀）：
                            {rejectedMirrorLines.slice(0, 3).join('、')}
                            {rejectedMirrorLines.length > 3 ? ' 等' : ''}
                          </span>
                        </div>
                      )}
                      <div className="mt-1 flex flex-wrap items-center justify-between gap-2 text-[11px] text-zinc-500">
                        <span>
                          已生效：{normalizeMirrorList(settings.updateMirrorUrls ?? []).length} 个有效 HTTPS 镜像前缀
                        </span>
                        <span className="font-mono text-[10px] text-zinc-400">
                          自建模板：scripts/cf-update-mirror-worker.js
                        </span>
                      </div>
                      <p className="mt-1 text-[11px] leading-relaxed text-zinc-400">
                        安全说明：仅允许公网 HTTPS 前缀（自动过滤 HTTP / 内网地址 / 认证信息）。桌面端校验文件 SHA256SUMS.txt 仅从 GitHub 原站获取（绝不回退至镜像），安装包均强校验 SHA-256；Android 端优先从 GitHub 原站获取校验文件并额外校验包名与固定签名证书，防止镜像调包。
                      </p>
                    </div>
                  </div>

                  <div className="mt-3 space-y-3 text-xs">
                    {appUpdate.checkedAt && (
                      <div className="text-[11px] text-zinc-400">
                        上次检查：{formatTime(appUpdate.checkedAt)}
                        {appUpdate.mode ? ` · 方式：${formatUpdateModeLabel(appUpdate.mode)}` : ''}
                        {appUpdate.source ? ` · 来源：${appUpdate.source}` : ''}
                      </div>
                    )}

                    {appUpdate.stage === 'up-to-date' && (
                      <div className="flex items-center gap-2 rounded-xl border border-emerald-200 bg-emerald-50/70 px-3.5 py-2.5 text-emerald-800 dark:border-emerald-500/30 dark:bg-emerald-500/10 dark:text-emerald-300">
                        <Check className="h-4 w-4 shrink-0" />
                        <span>
                          当前已是最新版本 (v{appUpdate.latestVersion || appUpdate.currentVersion})
                          {appUpdate.source ? ` · ${appUpdate.source}` : ''}
                        </span>
                      </div>
                    )}

                    {(appUpdate.stage === 'available' ||
                      appUpdate.stage === 'downloading' ||
                      appUpdate.stage === 'downloaded' ||
                      appUpdate.stage === 'installing') && (
                      <div className="space-y-3 rounded-xl border border-amber-300/70 bg-amber-50/60 p-3.5 dark:border-amber-500/30 dark:bg-amber-500/10">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="font-semibold text-amber-900 dark:text-amber-200">
                            发现新版本 v{appUpdate.latestVersion}
                          </div>
                          <span className="text-[11px] text-amber-700 dark:text-amber-300">
                            {appUpdate.source ? `${appUpdate.source} · ` : ''}
                            {appUpdate.stage === 'downloaded'
                              ? '安装包已就绪'
                              : appUpdate.stage === 'downloading'
                                ? `下载中 ${appUpdate.progressPercent ?? 0}%`
                                : appUpdate.stage === 'installing'
                                  ? '正在拉起安装程序...'
                                  : '可立即下载更新'}
                          </span>
                        </div>

                        {appUpdate.releaseNotes && (
                          <div className="max-h-36 overflow-y-auto whitespace-pre-wrap rounded-lg border border-amber-200/70 bg-white/75 p-2.5 text-[11px] leading-relaxed text-zinc-700 dark:border-amber-500/20 dark:bg-zinc-900/70 dark:text-zinc-300">
                            {appUpdate.releaseNotes}
                          </div>
                        )}

                        {appUpdate.stage === 'downloading' && (
                          <div className="space-y-1.5">
                            <div className="h-2 w-full overflow-hidden rounded-full bg-amber-200/80 dark:bg-amber-950/60">
                              <div
                                className="h-full rounded-full bg-teal-600 transition-all duration-200"
                                style={{ width: `${appUpdate.progressPercent ?? 0}%` }}
                              />
                            </div>
                            <div className="flex justify-end">
                              <button
                                type="button"
                                onClick={() => void cancelUpdateDownload().catch(() => {})}
                                className="inline-flex items-center gap-1 rounded-lg border border-zinc-300 bg-white px-2.5 py-1 text-[11px] font-medium text-zinc-700 hover:bg-zinc-50 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-200"
                              >
                                <X className="h-3 w-3" />
                                取消下载
                              </button>
                            </div>
                          </div>
                        )}

                        {appUpdate.stage === 'available' && (
                          <div className="flex flex-wrap items-center gap-2">
                            {appUpdate.canInstallInApp === false ? (
                              <button
                                type="button"
                                onClick={() =>
                                  void getBridge()
                                    .openExternal(appUpdate.releaseUrl || GITHUB_RELEASES_PAGE)
                                    .catch(() => {})
                                }
                                className="inline-flex items-center gap-1.5 rounded-lg border border-amber-400/70 bg-white px-3.5 py-1.5 text-xs font-medium text-amber-800 hover:bg-amber-50 dark:border-amber-500/40 dark:bg-zinc-900 dark:text-amber-200 dark:hover:bg-zinc-800"
                              >
                                <ExternalLink className="h-3.5 w-3.5" />
                                请前往发布页手动下载（未获取到官方校验文件）
                              </button>
                            ) : (
                              <button
                                type="button"
                                onClick={async () => {
                                  setUpdateInstallErr(null)
                                  await flushMirrorUrlsDraft(true)
                                  try {
                                    await downloadUpdate()
                                  } catch (err) {
                                    setUpdateInstallErr(
                                      err instanceof Error ? err.message : '下载更新失败'
                                    )
                                  }
                                }}
                                className="chatone-btn-primary inline-flex items-center gap-1.5 rounded-lg px-3.5 py-1.5 text-xs font-medium"
                              >
                                <Download className="h-3.5 w-3.5" />
                                下载更新包
                              </button>
                            )}
                          </div>
                        )}

                        {appUpdate.stage === 'downloaded' && (
                          <div className="flex flex-wrap items-center gap-2">
                            <button
                              type="button"
                              onClick={async () => {
                                setUpdateInstallErr(null)
                                try {
                                  const res = await installUpdate()
                                  if (!res.ok && res.error) {
                                    setUpdateInstallErr(res.error)
                                  }
                                } catch (err) {
                                  setUpdateInstallErr(
                                    err instanceof Error ? err.message : '安装更新失败'
                                  )
                                }
                              }}
                              className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-emerald-500"
                            >
                              <ArrowUpCircle className="h-3.5 w-3.5" />
                              立即安装更新
                            </button>
                          </div>
                        )}
                      </div>
                    )}

                    {(appUpdate.stage === 'error' || updateInstallErr) && (
                      <div className="flex items-start gap-2 rounded-xl border border-rose-200 bg-rose-50/75 px-3.5 py-2.5 text-rose-700 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-300">
                        <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                        <div className="min-w-0 flex-1 break-words">
                          {updateInstallErr || appUpdate.error || '更新检查失败'}
                        </div>
                      </div>
                    )}
                  </div>
                </section>
              )}

              {isDesktop && platformInfo?.secretsEncrypted === false && (
                <div className="flex items-start gap-2 rounded-xl border border-amber-400/40 bg-amber-50/80 px-4 py-3 text-xs text-amber-900 dark:border-amber-500/30 dark:bg-amber-950/35 dark:text-amber-200">
                  <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400" />
                  <span>
                    当前系统密钥环不可用，API Key 与凭据将以明文形式保存在本地配置目录中。建议确保系统钥匙串/密钥环服务已启用，并妥善保护本机账户与备份文件。
                  </span>
                </div>
              )}

              {platformInfo && (
                <div className="chatone-card rounded-xl px-4 py-3 text-xs text-[var(--text-muted)]">
                  运行环境：{runtimeKind} ({platformInfo.platform} / {platformInfo.arch}) · v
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

              {isDesktop && platformInfo?.secretsEncrypted === false && (
                <div className="flex items-start gap-2 rounded-xl border border-amber-400/40 bg-amber-50/80 px-4 py-3 text-xs text-amber-900 dark:border-amber-500/30 dark:bg-amber-950/35 dark:text-amber-200">
                  <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400" />
                  <span>
                    当前系统密钥环不可用，API Key 与凭据将以明文形式保存在本地配置目录中。建议确保系统钥匙串/密钥环服务已启用，并妥善保护本机账户与备份文件。
                  </span>
                </div>
              )}

              <label className="chatone-card flex cursor-pointer items-center gap-2 rounded-xl px-4 py-3 text-xs font-medium">
                <input
                  type="checkbox"
                  checked={includeSecrets}
                  onChange={(e) => setIncludeSecrets(e.target.checked)}
                  className="h-4 w-4 rounded accent-teal-600"
                />
                备份与配对导出中包含 API Key 及凭据（默认脱敏；开启后请妥善保管导出文件）
              </label>

              {/* Local ZIP Backup */}
              <section className="chatone-card rounded-2xl p-5">
                <h2 className="text-sm font-semibold">本地备份与恢复（ZIP / 配对 JSON）</h2>
                <p className="mt-1 text-xs text-zinc-500">
                  将设置、服务商、预设、对话记录、知识库与 MCP 配置打包为 ZIP 归档；导入时自动识别完整 ZIP 备份或桌面端配对 JSON。
                </p>
                <div className="mt-4 flex flex-wrap gap-2.5">
                  <button
                    type="button"
                    disabled={backupBusy}
                    onClick={() => void handleExportZip()}
                    className="chatone-btn-primary inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-medium disabled:opacity-50"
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
                    导入 ZIP / 配对 JSON
                  </button>
                </div>
              </section>

              {/* WebDAV / 坚果云 */}
              <section className="chatone-card rounded-2xl p-5">
                <div className="flex flex-wrap items-center justify-between gap-2">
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

                {isWeb && (
                  <details className="mt-3 rounded-xl border border-amber-400/35 bg-amber-50/70 px-3 py-2 text-xs text-amber-900 dark:border-amber-500/30 dark:bg-amber-950/35 dark:text-amber-200">
                    <summary className="cursor-pointer font-medium">
                      网页版 WebDAV 跨域提示
                    </summary>
                    <p className="mt-1 text-[11px] leading-relaxed opacity-90">
                      多数网盘 WebDAV 服务（如坚果云）未对浏览器开放 CORS。网页版请改用支持 CORS 的反代地址，或下载桌面端 / Android 客户端进行云同步。
                    </p>
                  </details>
                )}

                <div className="mt-4 grid grid-cols-1 gap-3 text-xs sm:grid-cols-2">
                  <div>
                    <label className="mb-1 block font-medium text-zinc-500">WebDAV 地址</label>
                    <input
                      type="url"
                      value={webdavDraft.url}
                      onFocus={() => {
                        webdavFocusedRef.current = true
                      }}
                      onChange={(e) => scheduleWebdavSave({ url: e.target.value })}
                      onBlur={() => {
                        webdavFocusedRef.current = false
                        scheduleWebdavSave({}, true)
                      }}
                      className="h-9 w-full rounded-lg border border-zinc-200 bg-zinc-50 px-3 font-mono outline-none dark:border-zinc-700 dark:bg-zinc-800"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block font-medium text-zinc-500">远端路径</label>
                    <input
                      type="text"
                      value={webdavDraft.remotePath}
                      onFocus={() => {
                        webdavFocusedRef.current = true
                      }}
                      onChange={(e) => scheduleWebdavSave({ remotePath: e.target.value })}
                      onBlur={() => {
                        webdavFocusedRef.current = false
                        scheduleWebdavSave({}, true)
                      }}
                      className="h-9 w-full rounded-lg border border-zinc-200 bg-zinc-50 px-3 font-mono outline-none dark:border-zinc-700 dark:bg-zinc-800"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block font-medium text-zinc-500">账号 / 邮箱</label>
                    <input
                      type="text"
                      value={webdavDraft.username}
                      onFocus={() => {
                        webdavFocusedRef.current = true
                      }}
                      onChange={(e) => scheduleWebdavSave({ username: e.target.value })}
                      onBlur={() => {
                        webdavFocusedRef.current = false
                        scheduleWebdavSave({}, true)
                      }}
                      className="h-9 w-full rounded-lg border border-zinc-200 bg-zinc-50 px-3 outline-none dark:border-zinc-700 dark:bg-zinc-800"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block font-medium text-zinc-500">应用密码</label>
                    <input
                      type="password"
                      value={webdavDraft.password}
                      onFocus={() => {
                        webdavFocusedRef.current = true
                      }}
                      onChange={(e) => scheduleWebdavSave({ password: e.target.value })}
                      onBlur={() => {
                        webdavFocusedRef.current = false
                        scheduleWebdavSave({}, true)
                      }}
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
              <section className="chatone-card rounded-2xl p-5">
                <div className="flex items-center gap-2">
                  <Smartphone className="h-4 w-4 text-teal-600 dark:text-teal-400" />
                  <h2 className="text-sm font-semibold">桌面 / 移动端配对导出 (Mobile Pairing)</h2>
                </div>
                <p className="mt-1 text-xs text-zinc-500">
                  生成仅含服务商接口与预设配置的轻量 JSON 配对文件，便于迁移到另一台设备；如需导入配对文件，请直接使用上方「导入 ZIP / 配对 JSON」。
                </p>

                <div className="mt-4 flex flex-wrap gap-2.5">
                  <button
                    type="button"
                    disabled={backupBusy}
                    onClick={() => void handleGeneratePairing()}
                    className="inline-flex items-center gap-1.5 rounded-xl border border-zinc-200 px-4 py-2 text-xs font-medium text-zinc-700 hover:bg-zinc-50 dark:border-zinc-700 dark:text-zinc-200 dark:hover:bg-zinc-800"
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
                        onClick={() => void handleDownloadPairing()}
                        className="inline-flex items-center gap-1.5 rounded-xl border border-zinc-200 px-3 py-2 text-xs font-medium dark:border-zinc-700"
                      >
                        <Download className="h-3.5 w-3.5" />
                        导出 .json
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
