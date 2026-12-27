import { useEffect, useMemo, useRef, useState } from 'react'
import {
  BookMarked,
  Copy,
  Download,
  Edit3,
  FileJson,
  MessageSquarePlus,
  Plus,
  Search,
  Slash,
  Sparkles,
  Star,
  Trash2,
  Upload,
  X
} from 'lucide-react'
import type { AssistantPreset, SlashSnippet } from '@shared/types'
import { applyPromptVariables } from '@shared/presets'
import { useAppStore } from '@/store/useAppStore'
import { getBridge } from '@/lib/bridge'
import { pushBackHandler } from '@/lib/backStack'
import {
  cloneEntries,
  cloneRegexRules,
  cloneTriggers,
  parsePresetImportFile,
  parsePresetPasteText
} from '@/lib/presetUtils'
import {
  KeywordTriggersEditor,
  PromptEntriesEditor
} from '@/components/presets/PromptBlocksEditor'
import { CustomCssEditor, RegexRulesEditor } from '@/components/presets/BeautifyRulesEditor'
import { cn, uid } from '@/lib/utils'

const PROMPT_VARIABLES = [
  { token: '{{date}}', label: '当前日期' },
  { token: '{{time}}', label: '当前时间' },
  { token: '{{datetime}}', label: '日期时间' },
  { token: '{{weekday}}', label: '星期' },
  { token: '{{os}}', label: '系统平台' },
  { token: '{{model}}', label: '当前模型' },
  { token: '{{user}}', label: '用户称呼' },
  { token: '{{assistant}}', label: '助手名称' }
]

const EMOJI_SUGGESTIONS = ['✨', '💻', '🌐', '🎓', '🧭', '📊', '🧠', '🪄', '📝', '🔬', '🎨', '⚡']

function serializePresetSnapshot(preset: AssistantPreset, quickReplies: string): string {
  return JSON.stringify({
    name: preset.name,
    icon: preset.icon,
    category: preset.category,
    description: preset.description,
    systemPrompt: preset.systemPrompt,
    firstMessage: preset.firstMessage ?? '',
    quickReplies,
    defaultProviderId: preset.defaultProviderId ?? '',
    defaultModelId: preset.defaultModelId ?? '',
    temperature: preset.temperature ?? 0.7,
    topP: preset.topP ?? null,
    contextMessages: preset.contextMessages ?? 16,
    maxTokens: preset.maxTokens ?? null,
    enableThinking: preset.enableThinking ?? true,
    enableSearch: preset.enableSearch ?? false,
    pinned: preset.pinned ?? false,
    entries: preset.entries ?? [],
    triggers: preset.triggers ?? [],
    regexRules: preset.regexRules ?? [],
    customCss: preset.customCss ?? ''
  })
}

export function PresetsView() {
  const settings = useAppStore((s) => s.settings)
  const updateSettings = useAppStore((s) => s.updateSettings)
  const presets = useAppStore((s) => s.presets)
  const upsertPreset = useAppStore((s) => s.upsertPreset)
  const deletePreset = useAppStore((s) => s.deletePreset)
  const togglePinPreset = useAppStore((s) => s.togglePinPreset)
  const snippets = useAppStore((s) => s.snippets)
  const upsertSnippet = useAppStore((s) => s.upsertSnippet)
  const deleteSnippet = useAppStore((s) => s.deleteSnippet)
  const providers = useAppStore((s) => s.providers)
  const createConversation = useAppStore((s) => s.createConversation)

  const [subTab, setSubTab] = useState<'presets' | 'snippets'>('presets')
  const [search, setSearch] = useState('')
  const [selectedCategory, setSelectedCategory] = useState('全部')
  const [showGlobalPreview, setShowGlobalPreview] = useState(false)
  const [globalPromptDraft, setGlobalPromptDraft] = useState(settings.globalSystemPrompt)
  const [notice, setNotice] = useState<string | null>(null)

  // Preset modal state
  const [editingPreset, setEditingPreset] = useState<AssistantPreset | null>(null)
  const [presetModalOpen, setPresetModalOpen] = useState(false)
  const [presetModalTab, setPresetModalTab] = useState<'basic' | 'entries' | 'triggers' | 'beautify'>('basic')
  const [quickRepliesText, setQuickRepliesText] = useState('')
  const [topPDraft, setTopPDraft] = useState('')
  const [contextMessagesDraft, setContextMessagesDraft] = useState('16')
  const [maxTokensDraft, setMaxTokensDraft] = useState('')
  const [initialPresetSnapshot, setInitialPresetSnapshot] = useState('')
  const [pasteModalOpen, setPasteModalOpen] = useState(false)
  const [pasteJsonDraft, setPasteJsonDraft] = useState('')
  const [isDraggingPresets, setIsDraggingPresets] = useState(false)
  const [confirmDeletePresetId, setConfirmDeletePresetId] = useState<string | null>(null)

  // Snippet modal state
  const [editingSnippet, setEditingSnippet] = useState<SlashSnippet | null>(null)
  const [snippetModalOpen, setSnippetModalOpen] = useState(false)
  const [initialSnippetSnapshot, setInitialSnippetSnapshot] = useState('')

  const globalTextareaRef = useRef<HTMLTextAreaElement | null>(null)
  const presetTextareaRef = useRef<HTMLTextAreaElement | null>(null)
  const fileInputRef = useRef<HTMLInputElement | null>(null)
  const saveTimerRef = useRef<number | null>(null)
  const noticeTimerRef = useRef<number | null>(null)
  const globalPromptDraftRef = useRef(globalPromptDraft)
  const persistedGlobalPromptRef = useRef(settings.globalSystemPrompt)
  const updateSettingsRef = useRef(updateSettings)

  globalPromptDraftRef.current = globalPromptDraft
  persistedGlobalPromptRef.current = settings.globalSystemPrompt
  updateSettingsRef.current = updateSettings

  const flushGlobalPromptSave = () => {
    if (saveTimerRef.current) {
      clearTimeout(saveTimerRef.current)
      saveTimerRef.current = null
    }
    if (globalPromptDraftRef.current !== persistedGlobalPromptRef.current) {
      persistedGlobalPromptRef.current = globalPromptDraftRef.current
      void updateSettingsRef
        .current({ globalSystemPrompt: globalPromptDraftRef.current })
        .catch(() => {})
    }
  }

  const flushGlobalPromptRef = useRef(flushGlobalPromptSave)
  flushGlobalPromptRef.current = flushGlobalPromptSave

  const isPresetDirty = useMemo(() => {
    if (!presetModalOpen || !editingPreset) return false
    return serializePresetSnapshot(editingPreset, quickRepliesText) !== initialPresetSnapshot
  }, [presetModalOpen, editingPreset, quickRepliesText, initialPresetSnapshot])

  const isSnippetDirty = useMemo(() => {
    if (!snippetModalOpen || !editingSnippet) return false
    return JSON.stringify(editingSnippet) !== initialSnippetSnapshot
  }, [snippetModalOpen, editingSnippet, initialSnippetSnapshot])

  const requestClosePresetModal = () => {
    if (isPresetDirty && typeof window !== 'undefined' && !window.confirm('当前预设存在未保存的修改，确定关闭吗？')) {
      return
    }
    setPresetModalOpen(false)
  }

  const requestCloseSnippetModal = () => {
    if (isSnippetDirty && typeof window !== 'undefined' && !window.confirm('当前斜杠指令存在未保存的修改，确定关闭吗？')) {
      return
    }
    setSnippetModalOpen(false)
  }

  const requestClosePresetModalRef = useRef(requestClosePresetModal)
  requestClosePresetModalRef.current = requestClosePresetModal
  const requestCloseSnippetModalRef = useRef(requestCloseSnippetModal)
  requestCloseSnippetModalRef.current = requestCloseSnippetModal

  useEffect(() => {
    if (!saveTimerRef.current) {
      setGlobalPromptDraft(settings.globalSystemPrompt)
    }
  }, [settings.globalSystemPrompt])

  useEffect(() => {
    return () => {
      flushGlobalPromptRef.current()
      if (noticeTimerRef.current) clearTimeout(noticeTimerRef.current)
    }
  }, [])

  useEffect(() => {
    if (!presetModalOpen && !snippetModalOpen && !pasteModalOpen) return
    const closeTop = () => {
      if (presetModalOpen) {
        requestClosePresetModalRef.current()
        return true
      }
      if (snippetModalOpen) {
        requestCloseSnippetModalRef.current()
        return true
      }
      if (pasteModalOpen) {
        setPasteModalOpen(false)
        return true
      }
      return false
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        closeTop()
      }
    }
    const removeBack = pushBackHandler(closeTop)
    window.addEventListener('keydown', onKeyDown)
    return () => {
      removeBack()
      window.removeEventListener('keydown', onKeyDown)
    }
  }, [presetModalOpen, snippetModalOpen, pasteModalOpen])

  const showNotice = (msg: string) => {
    setNotice(msg)
    if (noticeTimerRef.current) clearTimeout(noticeTimerRef.current)
    noticeTimerRef.current = window.setTimeout(() => {
      noticeTimerRef.current = null
      setNotice(null)
    }, 2600)
  }

  const scheduleGlobalPromptSave = (nextPrompt: string) => {
    globalPromptDraftRef.current = nextPrompt
    setGlobalPromptDraft(nextPrompt)
    if (saveTimerRef.current) clearTimeout(saveTimerRef.current)
    saveTimerRef.current = window.setTimeout(() => {
      saveTimerRef.current = null
      persistedGlobalPromptRef.current = nextPrompt
      void updateSettingsRef.current({ globalSystemPrompt: nextPrompt }).catch(() => {})
    }, 350)
  }

  const categories = useMemo(() => {
    const set = new Set<string>(['全部'])
    for (const p of presets) {
      if (p.category) set.add(p.category)
    }
    return Array.from(set)
  }, [presets])

  const filteredPresets = useMemo(() => {
    const q = search.trim().toLowerCase()
    return presets
      .filter((p) => {
        if (selectedCategory !== '全部' && p.category !== selectedCategory) return false
        if (!q) return true
        return (
          p.name.toLowerCase().includes(q) ||
          p.description.toLowerCase().includes(q) ||
          p.category.toLowerCase().includes(q) ||
          p.systemPrompt.toLowerCase().includes(q)
        )
      })
      .sort((a, b) => Number(Boolean(b.pinned)) - Number(Boolean(a.pinned)))
  }, [presets, selectedCategory, search])

  const filteredSnippets = useMemo(() => {
    const q = search.trim().toLowerCase()
    if (!q) return snippets
    return snippets.filter(
      (s) =>
        s.command.toLowerCase().includes(q) ||
        s.title.toLowerCase().includes(q) ||
        s.content.toLowerCase().includes(q)
    )
  }, [snippets, search])

  const insertVariableIntoGlobal = (token: string) => {
    const el = globalTextareaRef.current
    const current = globalPromptDraft || ''
    if (!el) {
      scheduleGlobalPromptSave(`${current}${token}`)
      return
    }
    const start = el.selectionStart ?? current.length
    const end = el.selectionEnd ?? current.length
    const next = current.slice(0, start) + token + current.slice(end)
    scheduleGlobalPromptSave(next)
    requestAnimationFrame(() => {
      el.focus()
      el.setSelectionRange(start + token.length, start + token.length)
    })
  }

  const insertVariableIntoPreset = (token: string) => {
    if (!editingPreset) return
    const el = presetTextareaRef.current
    const current = editingPreset.systemPrompt || ''
    if (!el) {
      setEditingPreset({ ...editingPreset, systemPrompt: `${current}${token}` })
      return
    }
    const start = el.selectionStart ?? current.length
    const end = el.selectionEnd ?? current.length
    const next = current.slice(0, start) + token + current.slice(end)
    setEditingPreset({ ...editingPreset, systemPrompt: next })
    requestAnimationFrame(() => {
      el.focus()
      el.setSelectionRange(start + token.length, start + token.length)
    })
  }

  const openNewPreset = () => {
    const draft: AssistantPreset = {
      id: uid(),
      name: '',
      icon: '✨',
      category: '自定义',
      description: '',
      systemPrompt: '',
      entries: [],
      triggers: [],
      temperature: 0.7,
      contextMessages: 16,
      enableThinking: true,
      enableSearch: false,
      isBuiltin: false,
      createdAt: Date.now()
    }
    setEditingPreset(draft)
    setQuickRepliesText('')
    setTopPDraft('')
    setContextMessagesDraft('16')
    setMaxTokensDraft('')
    setInitialPresetSnapshot(serializePresetSnapshot(draft, ''))
    setPresetModalTab('basic')
    setPresetModalOpen(true)
  }

  const openEditPreset = (preset: AssistantPreset) => {
    const draft: AssistantPreset = {
      ...preset,
      entries: cloneEntries(preset.entries) ?? [],
      triggers: cloneTriggers(preset.triggers) ?? [],
      regexRules: cloneRegexRules(preset.regexRules) ?? []
    }
    const replies = (preset.quickReplies ?? []).join('\n')
    setEditingPreset(draft)
    setQuickRepliesText(replies)
    setTopPDraft(preset.topP !== undefined ? String(preset.topP) : '')
    setContextMessagesDraft(String(preset.contextMessages ?? 16))
    setMaxTokensDraft(preset.maxTokens !== undefined ? String(preset.maxTokens) : '')
    setInitialPresetSnapshot(serializePresetSnapshot(draft, replies))
    setPresetModalTab('basic')
    setPresetModalOpen(true)
  }

  const handleDuplicatePreset = async (preset: AssistantPreset) => {
    try {
      await upsertPreset({
        ...preset,
        id: uid(),
        name: `${preset.name} (副本)`,
        entries: cloneEntries(preset.entries),
        triggers: cloneTriggers(preset.triggers),
        regexRules: cloneRegexRules(preset.regexRules),
        quickReplies: preset.quickReplies ? [...preset.quickReplies] : undefined,
        pinned: false,
        isBuiltin: false,
        createdAt: Date.now()
      })
      showNotice(`已复制预设「${preset.name}」`)
    } catch (err) {
      showNotice(err instanceof Error ? err.message : '复制预设失败')
    }
  }

  const handleSavePreset = async () => {
    if (!editingPreset || !editingPreset.name.trim()) return
    const temp = Number.isFinite(editingPreset.temperature)
      ? Math.max(0, Math.min(2, editingPreset.temperature ?? 0.7))
      : 0.7
    const parsedTopP = topPDraft.trim() === '' ? NaN : Number(topPDraft)
    const topP = Number.isFinite(parsedTopP)
      ? Math.max(0.05, Math.min(1, parsedTopP))
      : undefined
    const parsedCtx = contextMessagesDraft.trim() === '' ? NaN : Number(contextMessagesDraft)
    const ctxMsgs = Number.isFinite(parsedCtx)
      ? Math.max(2, Math.min(60, Math.round(parsedCtx)))
      : 16
    const parsedMaxTok = maxTokensDraft.trim() === '' ? NaN : Number(maxTokensDraft)
    const maxTok =
      Number.isFinite(parsedMaxTok) && parsedMaxTok > 0
        ? Math.max(128, Math.min(128000, Math.round(parsedMaxTok)))
        : undefined

    const replies = quickRepliesText
      .split('\n')
      .map((s) => s.trim())
      .filter(Boolean)

    try {
      await upsertPreset({
        ...editingPreset,
        name: editingPreset.name.trim(),
        category: editingPreset.category.trim() || '自定义',
        firstMessage: editingPreset.firstMessage?.trim() || undefined,
        quickReplies: replies.length > 0 ? replies : undefined,
        entries: editingPreset.entries && editingPreset.entries.length > 0 ? editingPreset.entries : undefined,
        triggers:
          editingPreset.triggers && editingPreset.triggers.length > 0
            ? editingPreset.triggers
            : undefined,
        customCss: editingPreset.customCss?.trim() || undefined,
        regexRules:
          editingPreset.regexRules && editingPreset.regexRules.length > 0
            ? editingPreset.regexRules
            : undefined,
        temperature: temp,
        topP,
        contextMessages: ctxMsgs,
        maxTokens: maxTok
      })
      setPresetModalOpen(false)
      setEditingPreset(null)
    } catch (err) {
      showNotice(err instanceof Error ? err.message : '保存预设失败')
    }
  }

  const handleExportPresets = async () => {
    try {
      const filename = `chatone-presets-${new Date().toISOString().slice(0, 10)}.json`
      const res = await getBridge().exportTextFile(
        filename,
        JSON.stringify(presets, null, 2),
        'application/json'
      )
      if (res.saved) {
        showNotice(`已导出 ${presets.length} 个预设`)
      }
    } catch {
      showNotice('导出预设失败')
    }
  }

  const handleExportSinglePreset = async (preset: AssistantPreset) => {
    try {
      const safeName = preset.name.replace(/[\\/:*?"<>|]/g, '_').slice(0, 40) || 'preset'
      const filename = `chatone-preset-${safeName}.json`
      const res = await getBridge().exportTextFile(
        filename,
        JSON.stringify(preset, null, 2),
        'application/json'
      )
      if (res.saved) {
        showNotice(`已导出预设「${preset.name}」`)
      }
    } catch {
      showNotice('导出预设失败')
    }
  }

  const importPresetsFromRaw = async (text: string, applyImmediately = false) => {
    try {
      const { presets: parsed, mode } = parsePresetPasteText(text)
      if (parsed.length === 0) {
        showNotice('未找到有效的预设条目')
        return false
      }
      for (const p of parsed) {
        await upsertPreset(p)
      }
      if (applyImmediately) {
        await createConversation({ preset: parsed[0] })
      }
      showNotice(
        mode === 'text'
          ? `已从纯文本创建预设「${parsed[0].name}」${applyImmediately ? '并开启对话' : ''}`
          : `成功导入 ${parsed.length} 个预设${applyImmediately ? '并开启对话' : ''}`
      )
      return true
    } catch {
      showNotice('导入失败：JSON 格式无效（纯文本请勿以 { 或 [ 开头）')
      return false
    }
  }

  const handleImportPresets = async (file: File) => {
    try {
      const parsed = await parsePresetImportFile(file)
      for (const p of parsed) {
        await upsertPreset(p)
      }
      showNotice(parsed.length > 0 ? `成功导入 ${parsed.length} 个预设` : '未找到有效的预设条目')
    } catch (err) {
      showNotice(err instanceof Error ? err.message : '导入失败：预设文件格式无效')
    }
  }

  const openNewSnippet = () => {
    const draft: SlashSnippet = {
      id: uid(),
      command: '/',
      title: '',
      content: ''
    }
    setEditingSnippet(draft)
    setInitialSnippetSnapshot(JSON.stringify(draft))
    setSnippetModalOpen(true)
  }

  const handleSaveSnippet = async () => {
    if (!editingSnippet || !editingSnippet.title.trim()) return
    const cmdRaw = editingSnippet.command.trim().replace(/\s+/g, '')
    const normalizedCmd = cmdRaw.startsWith('/') ? cmdRaw : `/${cmdRaw}`
    if (normalizedCmd.length < 2) {
      showNotice('触发命令需在 / 后至少包含 1 个字符')
      return
    }
    try {
      await upsertSnippet({
        ...editingSnippet,
        command: normalizedCmd,
        title: editingSnippet.title.trim()
      })
      setSnippetModalOpen(false)
      setEditingSnippet(null)
    } catch (err) {
      showNotice(err instanceof Error ? err.message : '保存斜杠指令失败')
    }
  }

  const selectedProviderForModal = providers.find(
    (p) => p.id === editingPreset?.defaultProviderId
  )

  return (
    <div className="flex h-full min-w-0 flex-col bg-[var(--bg-app)] text-[var(--text-primary)]">
      {/* Header */}
      <header className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)]/80 px-4 py-3 backdrop-blur-md @lg:px-6 @lg:py-4">
        <div className="flex min-w-0 items-center gap-2.5">
          <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-amber-500/12 text-amber-600 dark:text-amber-400">
            <BookMarked className="h-4.5 w-4.5" />
          </div>
          <div className="min-w-0">
            <h1 className="truncate text-base font-semibold">系统提示词与助手预设中心</h1>
            <p className="truncate text-xs text-[var(--text-secondary)]">
              配置全局 System Prompt、管理场景化智能体与斜杠 (`/`) 快捷指令
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {notice && (
            <span className="whitespace-nowrap rounded-lg bg-teal-600/10 px-2.5 py-1 text-xs font-medium text-teal-800 dark:bg-teal-400/15 dark:text-teal-200">
              {notice}
            </span>
          )}
          <div className="inline-flex flex-wrap rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-muted)] p-0.5">
            <button
              type="button"
              onClick={() => setSubTab('presets')}
              className={cn(
                'inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg px-3 py-1.5 text-xs font-medium transition',
                subTab === 'presets'
                  ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-xs'
                  : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
              )}
            >
              <Sparkles className="h-3.5 w-3.5 shrink-0" />
              全局提示词与预设 ({presets.length})
            </button>
            <button
              type="button"
              onClick={() => setSubTab('snippets')}
              className={cn(
                'inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg px-3 py-1.5 text-xs font-medium transition',
                subTab === 'snippets'
                  ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-xs'
                  : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
              )}
            >
              <Slash className="h-3.5 w-3.5 shrink-0" />
              斜杠指令 ({snippets.length})
            </button>
          </div>
        </div>
      </header>

      <div
        className="flex-1 overflow-y-auto p-4 @lg:p-6"
        onDragOver={(e) => {
          if (subTab !== 'presets') return
          e.preventDefault()
          setIsDraggingPresets(true)
        }}
        onDragLeave={(e) => {
          if (e.currentTarget.contains(e.relatedTarget as Node)) return
          setIsDraggingPresets(false)
        }}
        onDrop={(e) => {
          if (subTab !== 'presets') return
          e.preventDefault()
          setIsDraggingPresets(false)
          const file = e.dataTransfer.files?.[0]
          if (file) void handleImportPresets(file)
        }}
      >
        <div className="mx-auto max-w-6xl space-y-6">
          {subTab === 'presets' ? (
            <>
              {/* Global System Prompt Card */}
              <section className="chatone-card rounded-2xl p-5">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <h2 className="text-sm font-semibold">全局系统提示词 (Global System Prompt)</h2>
                    <p className="text-xs text-[var(--text-secondary)]">
                      开启后会自动注入到所有对话的上下文顶部，支持动态模板变量。
                    </p>
                  </div>

                  <div className="flex items-center gap-3">
                    <button
                      type="button"
                      onClick={() => setShowGlobalPreview((v) => !v)}
                      className="text-xs font-medium text-teal-700 hover:underline dark:text-teal-400"
                    >
                      {showGlobalPreview ? '隐藏变量预览' : '预览替换效果'}
                    </button>
                    <label className="inline-flex cursor-pointer items-center gap-2 text-xs font-medium">
                      <input
                        type="checkbox"
                        checked={settings.useGlobalSystemPrompt}
                        onChange={(e) =>
                          void updateSettings({ useGlobalSystemPrompt: e.target.checked }).catch(() => {})
                        }
                        className="h-4 w-4 rounded accent-teal-600"
                      />
                      启用全局提示词
                    </label>
                  </div>
                </div>

                <textarea
                  ref={globalTextareaRef}
                  rows={3}
                  value={globalPromptDraft}
                  onChange={(e) => scheduleGlobalPromptSave(e.target.value)}
                  onBlur={flushGlobalPromptSave}
                  placeholder="输入全局系统提示词，例如：你是运行在 ChatOne 中的助手，当前日期：{{date}}..."
                  className="mt-3 w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-muted)]/60 px-3.5 py-2.5 text-sm outline-none focus:border-teal-600 focus:bg-[var(--bg-surface)]"
                />

                <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
                  <span className="text-xs text-zinc-400">点击插入变量:</span>
                  {PROMPT_VARIABLES.map((v) => (
                    <button
                      key={v.token}
                      type="button"
                      onClick={() => insertVariableIntoGlobal(v.token)}
                      className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-muted)] px-2 py-0.5 font-mono text-[11px] text-[var(--text-secondary)] transition hover:border-teal-600/50 hover:bg-teal-600/10 hover:text-teal-800 dark:hover:text-teal-200"
                      title={v.label}
                    >
                      {v.token} · {v.label}
                    </button>
                  ))}
                </div>

                {showGlobalPreview && (
                  <div className="mt-3 rounded-xl border border-dashed border-teal-500/40 bg-teal-600/8 p-3 text-xs text-[var(--text-primary)]">
                    <div className="mb-1 font-medium text-teal-700 dark:text-teal-400">
                      实时渲染结果：
                    </div>
                    <div className="whitespace-pre-wrap">
                      {applyPromptVariables(globalPromptDraft)}
                    </div>
                  </div>
                )}
              </section>

              {/* Toolbar for Presets */}
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex flex-wrap items-center gap-1.5">
                  {categories.map((cat) => (
                    <button
                      key={cat}
                      type="button"
                      onClick={() => setSelectedCategory(cat)}
                      className={cn(
                        'shrink-0 whitespace-nowrap rounded-full px-3 py-1 text-xs font-medium transition',
                        selectedCategory === cat
                          ? 'chatone-btn-primary'
                          : 'border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-muted)]'
                      )}
                    >
                      {cat}
                    </button>
                  ))}
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <div className="relative w-full @sm:w-48">
                    <Search className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-zinc-400" />
                    <input
                      type="text"
                      value={search}
                      onChange={(e) => setSearch(e.target.value)}
                      placeholder="搜索预设..."
                      className="h-8 w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] pr-3 pl-8 text-xs outline-none focus:border-teal-600"
                    />
                  </div>

                  <input
                    ref={fileInputRef}
                    type="file"
                    accept=".json,.png,image/png,application/json"
                    className="hidden"
                    onChange={(e) => {
                      const file = e.target.files?.[0]
                      if (file) void handleImportPresets(file)
                      e.target.value = ''
                    }}
                  />

                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    className="inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border border-zinc-200 bg-white px-2.5 text-xs font-medium text-zinc-700 transition hover:bg-zinc-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:bg-zinc-800"
                    title="支持直接拖拽 .json 或嵌入预设数据的 .png 卡片文件到当前页面"
                  >
                    <Upload className="h-3.5 w-3.5 shrink-0" />
                    导入 JSON / PNG
                  </button>

                  <button
                    type="button"
                    onClick={() => setPasteModalOpen((v) => !v)}
                    className="inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border border-zinc-200 bg-white px-2.5 text-xs font-medium text-zinc-700 transition hover:bg-zinc-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:bg-zinc-800"
                  >
                    <FileJson className="h-3.5 w-3.5 shrink-0" />
                    粘贴导入
                  </button>

                  <button
                    type="button"
                    onClick={() => void handleExportPresets()}
                    className="inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border border-zinc-200 bg-white px-2.5 text-xs font-medium text-zinc-700 transition hover:bg-zinc-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:bg-zinc-800"
                  >
                    <Download className="h-3.5 w-3.5 shrink-0" />
                    导出 JSON
                  </button>

                  <button
                    type="button"
                    onClick={openNewPreset}
                    className="chatone-btn-primary inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg px-3 text-xs font-medium"
                  >
                    <Plus className="h-3.5 w-3.5 shrink-0" />
                    新建预设
                  </button>
                </div>
              </div>

              {isDraggingPresets ? (
                <div className="rounded-2xl border-2 border-dashed border-teal-500 bg-teal-50/70 py-5 text-center text-xs font-medium text-teal-800 dark:bg-teal-950/50 dark:text-teal-200">
                  松开鼠标即可导入 JSON / PNG 预设卡片
                </div>
              ) : (
                <div className="rounded-xl border border-dashed border-[var(--border-subtle)] bg-[var(--bg-surface)]/70 px-4 py-2 text-center text-xs text-[var(--text-secondary)]">
                  提示：可直接把本地 <code className="font-mono">.json</code> 或嵌入式 <code className="font-mono">.png</code> 预设卡片拖放到本页面导入，或点击右上角「导入 JSON / PNG」
                </div>
              )}

              {pasteModalOpen && (
                <div className="chatone-card rounded-2xl p-4">
                  <div className="mb-2 flex items-center justify-between">
                    <span className="text-xs font-semibold">粘贴预设 JSON 或纯文本提示词</span>
                    <button
                      type="button"
                      onClick={() => setPasteModalOpen(false)}
                      className="rounded p-1 text-zinc-400 hover:bg-zinc-100 dark:hover:bg-zinc-800"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  </div>
                  <textarea
                    rows={4}
                    value={pasteJsonDraft}
                    onChange={(e) => setPasteJsonDraft(e.target.value)}
                    placeholder="自动识别：粘贴预设 JSON 对象/数组，或直接粘贴任意一段纯文本提示词（首行自动作为标题）..."
                    className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-muted)]/60 p-3 font-mono text-xs outline-none focus:border-teal-600"
                  />
                  <div className="mt-2.5 flex flex-wrap justify-end gap-2">
                    <button
                      type="button"
                      onClick={() => setPasteModalOpen(false)}
                      className="rounded-lg px-3 py-1.5 text-xs text-zinc-500 hover:bg-zinc-100 dark:hover:bg-zinc-800"
                    >
                      取消
                    </button>
                    <button
                      type="button"
                      disabled={!pasteJsonDraft.trim()}
                      onClick={async () => {
                        const ok = await importPresetsFromRaw(pasteJsonDraft, false)
                        if (ok) {
                          setPasteJsonDraft('')
                          setPasteModalOpen(false)
                        }
                      }}
                      className="rounded-lg border border-[var(--border-subtle)] px-3 py-1.5 text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--bg-muted)] disabled:opacity-40"
                    >
                      仅导入到库
                    </button>
                    <button
                      type="button"
                      disabled={!pasteJsonDraft.trim()}
                      onClick={async () => {
                        const ok = await importPresetsFromRaw(pasteJsonDraft, true)
                        if (ok) {
                          setPasteJsonDraft('')
                          setPasteModalOpen(false)
                        }
                      }}
                      className="chatone-btn-primary rounded-lg px-3.5 py-1.5 text-xs font-medium disabled:opacity-40"
                    >
                      导入并立即使用
                    </button>
                  </div>
                </div>
              )}

              {/* Presets Grid */}
              <div className="grid grid-cols-1 gap-4 @md:grid-cols-2 @2xl:grid-cols-3">
                {filteredPresets.map((preset) => (
                  <div
                    key={preset.id}
                    className="chatone-card group flex min-w-0 flex-col justify-between rounded-2xl p-4 transition hover:-translate-y-0.5 hover:border-teal-600/40 hover:shadow-md"
                  >
                    <div>
                      <div className="flex items-start justify-between gap-2">
                        <div className="flex min-w-0 items-center gap-2.5">
                          <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[var(--bg-muted)] text-xl">
                            {preset.icon || '✨'}
                          </span>
                          <div className="min-w-0">
                            <div className="flex items-center gap-1.5">
                              <h3 className="truncate text-sm font-semibold">{preset.name}</h3>
                              {preset.isBuiltin && (
                                <span className="shrink-0 whitespace-nowrap rounded bg-[var(--bg-muted)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--text-secondary)]">
                                  内置
                                </span>
                              )}
                            </div>
                            <span className="block truncate text-[11px] font-medium text-teal-700 dark:text-teal-400">
                              {preset.category}
                            </span>
                          </div>
                        </div>

                        <div className="flex shrink-0 items-center gap-1">
                          <button
                            type="button"
                            onClick={() => void togglePinPreset(preset.id).catch(() => {})}
                            className={cn(
                              'inline-flex min-w-7 min-h-7 items-center justify-center rounded-md p-1 transition-colors',
                              preset.pinned
                                ? 'text-amber-500'
                                : 'text-zinc-400 hover:bg-zinc-100 hover:text-amber-500 dark:hover:bg-zinc-800'
                            )}
                            title={preset.pinned ? '取消置顶' : '置顶预设'}
                          >
                            <Star className={cn('h-3.5 w-3.5', preset.pinned && 'fill-current')} />
                          </button>
                          <button
                            type="button"
                            onClick={() => openEditPreset(preset)}
                            className="inline-flex min-w-7 min-h-7 items-center justify-center rounded-md p-1 text-zinc-400 hover:bg-zinc-100 hover:text-zinc-700 dark:hover:bg-zinc-800 dark:hover:text-zinc-200"
                            title="编辑"
                          >
                            <Edit3 className="h-3.5 w-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleExportSinglePreset(preset)}
                            className="inline-flex min-w-7 min-h-7 items-center justify-center rounded-md p-1 text-zinc-400 hover:bg-zinc-100 hover:text-zinc-700 dark:hover:bg-zinc-800 dark:hover:text-zinc-200"
                            title="导出此预设为 JSON"
                          >
                            <Download className="h-3.5 w-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleDuplicatePreset(preset)}
                            className="inline-flex min-w-7 min-h-7 items-center justify-center rounded-md p-1 text-zinc-400 hover:bg-zinc-100 hover:text-zinc-700 dark:hover:bg-zinc-800 dark:hover:text-zinc-200"
                            title="复制为新预设"
                          >
                            <Copy className="h-3.5 w-3.5" />
                          </button>
                          {confirmDeletePresetId === preset.id ? (
                            <div className="inline-flex items-center gap-1 rounded-md border border-rose-300/70 bg-rose-50 px-1.5 py-0.5 dark:border-rose-500/40 dark:bg-rose-950/60">
                              <button
                                type="button"
                                onClick={() => {
                                  setConfirmDeletePresetId(null)
                                  void deletePreset(preset.id)
                                    .then(() => showNotice(`已删除预设「${preset.name}」`))
                                    .catch((err) =>
                                      showNotice(err instanceof Error ? err.message : '删除预设失败')
                                    )
                                }}
                                className="whitespace-nowrap text-[10px] font-medium text-rose-600 hover:underline dark:text-rose-300"
                              >
                                确认删除
                              </button>
                              <button
                                type="button"
                                onClick={() => setConfirmDeletePresetId(null)}
                                className="whitespace-nowrap text-[10px] text-zinc-500 hover:text-zinc-800 dark:text-zinc-400"
                              >
                                取消
                              </button>
                            </div>
                          ) : (
                            <button
                              type="button"
                              onClick={() => setConfirmDeletePresetId(preset.id)}
                              className="inline-flex min-w-7 min-h-7 items-center justify-center rounded-md p-1 text-zinc-400 hover:bg-rose-50 hover:text-rose-600 dark:hover:bg-rose-500/15 dark:hover:text-rose-400"
                              title="删除"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          )}
                        </div>
                      </div>

                      <p className="mt-2.5 line-clamp-2 text-xs leading-relaxed text-zinc-600 dark:text-zinc-400">
                        {preset.description || preset.systemPrompt}
                      </p>

                      <div className="mt-3 rounded-lg bg-zinc-50 p-2 font-mono text-[11px] text-zinc-500 line-clamp-2 dark:bg-zinc-950/60 dark:text-zinc-400">
                        {preset.systemPrompt || '（仅通过模块化条目构成）'}
                      </div>
                    </div>

                    <div className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-zinc-100 pt-3 dark:border-zinc-800">
                      <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-zinc-400">
                        <span className="whitespace-nowrap">T: {preset.temperature ?? 0.7}</span>
                        <span>·</span>
                        <span className="whitespace-nowrap">上下文: {preset.contextMessages ?? 16}</span>
                        {(preset.entries?.length ?? 0) > 0 && (
                          <span className="whitespace-nowrap rounded bg-teal-600/10 px-1.5 py-0.5 text-[10px] text-teal-800 dark:bg-teal-400/15 dark:text-teal-300">
                            {preset.entries!.length} 条目
                          </span>
                        )}
                        {(preset.triggers?.length ?? 0) > 0 && (
                          <span className="whitespace-nowrap rounded bg-amber-50 px-1.5 py-0.5 text-[10px] text-amber-600 dark:bg-amber-500/15 dark:text-amber-300">
                            {preset.triggers!.length} 触发
                          </span>
                        )}
                        {(preset.regexRules?.length ?? 0) > 0 && (
                          <span className="whitespace-nowrap rounded bg-emerald-50 px-1.5 py-0.5 text-[10px] text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300">
                            {preset.regexRules!.length} 美化
                          </span>
                        )}
                      </div>
                      <button
                        type="button"
                        onClick={() =>
                          void createConversation({ preset }).catch((err) =>
                            showNotice(err instanceof Error ? err.message : '创建对话失败')
                          )
                        }
                        className="chatone-btn-primary inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg px-3 py-1.5 text-xs font-medium"
                      >
                        <MessageSquarePlus className="h-3.5 w-3.5 shrink-0" />
                        立即开启对话
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </>
          ) : (
            /* Slash Snippets Tab */
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="relative w-full @sm:w-64">
                  <Search className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-zinc-400" />
                  <input
                    type="text"
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    placeholder="搜索斜杠指令..."
                    className="h-8 w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] pr-3 pl-8 text-xs outline-none focus:border-teal-600"
                  />
                </div>
                <button
                  type="button"
                  onClick={openNewSnippet}
                  className="chatone-btn-primary inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg px-3 text-xs font-medium"
                >
                  <Plus className="h-3.5 w-3.5 shrink-0" />
                  新建斜杠指令
                </button>
              </div>

              <div className="grid grid-cols-1 gap-3 @md:grid-cols-2">
                {filteredSnippets.map((snip) => (
                  <div
                    key={snip.id}
                    className="chatone-card flex flex-col justify-between rounded-xl p-4"
                  >
                    <div>
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2">
                          <span className="rounded-md bg-teal-600/10 px-2 py-0.5 font-mono text-xs font-semibold text-teal-800 dark:bg-teal-400/15 dark:text-teal-300">
                            {snip.command}
                          </span>
                          <span className="text-sm font-medium">{snip.title}</span>
                        </div>
                        <div className="flex items-center gap-1">
                          <button
                            type="button"
                            onClick={() => {
                              const copy = { ...snip }
                              setEditingSnippet(copy)
                              setInitialSnippetSnapshot(JSON.stringify(copy))
                              setSnippetModalOpen(true)
                            }}
                            className="inline-flex min-w-7 min-h-7 items-center justify-center rounded-md p-1 text-zinc-400 hover:bg-zinc-100 hover:text-zinc-700 dark:hover:bg-zinc-800 dark:hover:text-zinc-200"
                          >
                            <Edit3 className="h-3.5 w-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              void deleteSnippet(snip.id).catch((err) =>
                                showNotice(err instanceof Error ? err.message : '删除指令失败')
                              )
                            }
                            className="inline-flex min-w-7 min-h-7 items-center justify-center rounded-md p-1 text-zinc-400 hover:bg-rose-50 hover:text-rose-600 dark:hover:bg-rose-500/15 dark:hover:text-rose-400"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      </div>
                      <p className="mt-2 whitespace-pre-wrap rounded-lg bg-zinc-50 p-2.5 text-xs text-zinc-600 dark:bg-zinc-950/60 dark:text-zinc-400">
                        {snip.content}
                      </p>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Preset Modal */}
      {presetModalOpen && editingPreset && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-xs"
          onClick={requestClosePresetModal}
        >
          <div
            className="flex max-h-[90vh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl border border-zinc-200 bg-white shadow-2xl dark:border-zinc-800 dark:bg-zinc-900"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex shrink-0 items-center justify-between gap-2 border-b border-zinc-200 px-4 py-3 sm:px-5 sm:py-3.5 dark:border-zinc-800">
              <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2 sm:gap-3">
                <h3 className="shrink-0 whitespace-nowrap text-sm font-semibold">编辑助手预设</h3>
                <div className="inline-flex max-w-full overflow-x-auto rounded-lg border border-zinc-200 bg-zinc-100 p-0.5 dark:border-zinc-700 dark:bg-zinc-800">
                  <button
                    type="button"
                    onClick={() => setPresetModalTab('basic')}
                    className={cn(
                      'shrink-0 whitespace-nowrap rounded-md px-2.5 py-1 text-xs font-medium transition',
                      presetModalTab === 'basic'
                        ? 'bg-white text-zinc-900 shadow-xs dark:bg-zinc-900 dark:text-zinc-100'
                        : 'text-zinc-500 hover:text-zinc-900 dark:text-zinc-400'
                    )}
                  >
                    基础与开场白
                  </button>
                  <button
                    type="button"
                    onClick={() => setPresetModalTab('entries')}
                    className={cn(
                      'shrink-0 whitespace-nowrap rounded-md px-2.5 py-1 text-xs font-medium transition',
                      presetModalTab === 'entries'
                        ? 'bg-white text-zinc-900 shadow-xs dark:bg-zinc-900 dark:text-zinc-100'
                        : 'text-zinc-500 hover:text-zinc-900 dark:text-zinc-400'
                    )}
                  >
                    模块化条目 ({editingPreset.entries?.length ?? 0})
                  </button>
                  <button
                    type="button"
                    onClick={() => setPresetModalTab('triggers')}
                    className={cn(
                      'shrink-0 whitespace-nowrap rounded-md px-2.5 py-1 text-xs font-medium transition',
                      presetModalTab === 'triggers'
                        ? 'bg-white text-zinc-900 shadow-xs dark:bg-zinc-900 dark:text-zinc-100'
                        : 'text-zinc-500 hover:text-zinc-900 dark:text-zinc-400'
                    )}
                  >
                    关键词触发 ({editingPreset.triggers?.length ?? 0})
                  </button>
                  <button
                    type="button"
                    onClick={() => setPresetModalTab('beautify')}
                    className={cn(
                      'shrink-0 whitespace-nowrap rounded-md px-2.5 py-1 text-xs font-medium transition',
                      presetModalTab === 'beautify'
                        ? 'bg-white text-zinc-900 shadow-xs dark:bg-zinc-900 dark:text-zinc-100'
                        : 'text-zinc-500 hover:text-zinc-900 dark:text-zinc-400'
                    )}
                  >
                    美化与正则 ({editingPreset.regexRules?.length ?? 0})
                  </button>
                </div>
              </div>
              <button
                type="button"
                onClick={requestClosePresetModal}
                className="shrink-0 rounded-lg p-1 text-zinc-400 hover:bg-zinc-100 dark:hover:bg-zinc-800"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="flex-1 space-y-4 overflow-y-auto p-5 text-sm">
              {presetModalTab === 'basic' ? (
                <>
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-4">
                    <div>
                      <label className="mb-1 block text-xs font-medium text-zinc-500">图标</label>
                      <input
                        type="text"
                        value={editingPreset.icon}
                        onChange={(e) =>
                          setEditingPreset({ ...editingPreset, icon: e.target.value })
                        }
                        className="h-9 w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-muted)]/60 px-3 text-center text-base outline-none focus:border-teal-600"
                      />
                      <div className="mt-1 flex flex-wrap gap-1">
                        {EMOJI_SUGGESTIONS.slice(0, 6).map((em) => (
                          <button
                            key={em}
                            type="button"
                            onClick={() => setEditingPreset({ ...editingPreset, icon: em })}
                            className="rounded px-1 text-xs hover:bg-zinc-100 dark:hover:bg-zinc-800"
                          >
                            {em}
                          </button>
                        ))}
                      </div>
                    </div>

                    <div className="sm:col-span-2">
                      <label className="mb-1 block text-xs font-medium text-zinc-500">名称 *</label>
                      <input
                        type="text"
                        value={editingPreset.name}
                        onChange={(e) =>
                          setEditingPreset({ ...editingPreset, name: e.target.value })
                        }
                        placeholder="例如：代码审查专家"
                        className="h-9 w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-muted)]/60 px-3 text-sm outline-none focus:border-teal-600"
                      />
                    </div>

                    <div>
                      <label className="mb-1 block text-xs font-medium text-zinc-500">分类</label>
                      <input
                        type="text"
                        value={editingPreset.category}
                        onChange={(e) =>
                          setEditingPreset({ ...editingPreset, category: e.target.value })
                        }
                        placeholder="编程开发"
                        className="h-9 w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-muted)]/60 px-3 text-sm outline-none focus:border-teal-600"
                      />
                    </div>
                  </div>

                  <div>
                    <label className="mb-1 block text-xs font-medium text-zinc-500">简介</label>
                    <input
                      type="text"
                      value={editingPreset.description}
                      onChange={(e) =>
                        setEditingPreset({ ...editingPreset, description: e.target.value })
                      }
                      placeholder="一句话描述该助手的专长"
                      className="h-9 w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-muted)]/60 px-3 text-sm outline-none focus:border-teal-600"
                    />
                  </div>

                  <div>
                    <div className="mb-1 flex flex-wrap items-center justify-between gap-1.5">
                      <label className="text-xs font-medium text-zinc-500">System Prompt</label>
                      <div className="flex flex-wrap gap-1">
                        {PROMPT_VARIABLES.map((v) => (
                          <button
                            key={v.token}
                            type="button"
                            onClick={() => insertVariableIntoPreset(v.token)}
                            title={v.label}
                            className="rounded border border-[var(--border-subtle)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--text-secondary)] hover:border-teal-600"
                          >
                            {v.token}
                          </button>
                        ))}
                      </div>
                    </div>
                    <textarea
                      ref={presetTextareaRef}
                      rows={4}
                      value={editingPreset.systemPrompt}
                      onChange={(e) =>
                        setEditingPreset({ ...editingPreset, systemPrompt: e.target.value })
                      }
                      placeholder="定义角色定位、输出规范、约束条件..."
                      className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-muted)]/60 px-3 py-2.5 text-sm outline-none focus:border-teal-600"
                    />
                  </div>

                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <div>
                      <label className="mb-1 block text-xs font-medium text-zinc-500">
                        开场白（新建对话时自动作为首条助手消息，可选）
                      </label>
                      <textarea
                        rows={3}
                        value={editingPreset.firstMessage ?? ''}
                        onChange={(e) =>
                          setEditingPreset({ ...editingPreset, firstMessage: e.target.value })
                        }
                        placeholder="例如：你好，我是你的专属助手，今天想聊什么？"
                        className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-muted)]/60 px-3 py-2 text-xs outline-none focus:border-teal-600"
                      />
                    </div>
                    <div>
                      <label className="mb-1 block text-xs font-medium text-zinc-500">
                        快捷操作胶囊（每行一个，显示在输入框上方）
                      </label>
                      <textarea
                        rows={3}
                        value={quickRepliesText}
                        onChange={(e) => setQuickRepliesText(e.target.value)}
                        placeholder="继续推进&#10;输出结构化摘要"
                        className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-muted)]/60 px-3 py-2 text-xs outline-none focus:border-teal-600"
                      />
                    </div>
                  </div>

                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <div>
                      <label className="mb-1 block text-xs font-medium text-zinc-500">
                        默认服务商 (可选)
                      </label>
                      <select
                        value={editingPreset.defaultProviderId || ''}
                        onChange={(e) =>
                          setEditingPreset({
                            ...editingPreset,
                            defaultProviderId: e.target.value || undefined,
                            defaultModelId: undefined
                          })
                        }
                        className="h-9 w-full rounded-lg border border-zinc-200 bg-zinc-50 px-3 text-xs outline-none dark:border-zinc-700 dark:bg-zinc-800"
                      >
                        <option value="">跟随全局默认</option>
                        {providers
                          .filter((p) => p.enabled)
                          .map((p) => (
                            <option key={p.id} value={p.id}>
                              {p.name}
                            </option>
                          ))}
                      </select>
                    </div>

                    <div>
                      <label className="mb-1 block text-xs font-medium text-zinc-500">
                        默认模型 (可选)
                      </label>
                      <select
                        value={editingPreset.defaultModelId || ''}
                        onChange={(e) =>
                          setEditingPreset({
                            ...editingPreset,
                            defaultModelId: e.target.value || undefined
                          })
                        }
                        disabled={!selectedProviderForModal}
                        className="h-9 w-full rounded-lg border border-zinc-200 bg-zinc-50 px-3 text-xs outline-none disabled:opacity-50 dark:border-zinc-700 dark:bg-zinc-800"
                      >
                        <option value="">跟随服务商默认</option>
                        {selectedProviderForModal?.models.map((m) => (
                          <option key={m.id} value={m.id}>
                            {m.name || m.id}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>

                  <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                    <div>
                      <label className="mb-1 block text-xs font-medium text-zinc-500">
                        Temperature ({editingPreset.temperature ?? 0.7})
                      </label>
                      <input
                        type="range"
                        min={0}
                        max={2}
                        step={0.05}
                        value={editingPreset.temperature ?? 0.7}
                        onChange={(e) =>
                          setEditingPreset({
                            ...editingPreset,
                            temperature: Number(e.target.value)
                          })
                        }
                        className="w-full accent-teal-600"
                      />
                    </div>
                    <div>
                      <label className="mb-1 block text-xs font-medium text-zinc-500">
                        Top P (0.05-1, 可选)
                      </label>
                      <input
                        type="number"
                        min={0.05}
                        max={1}
                        step={0.05}
                        value={topPDraft}
                        onChange={(e) => {
                          const raw = e.target.value
                          setTopPDraft(raw)
                          if (raw.trim() === '') {
                            setEditingPreset({ ...editingPreset, topP: undefined })
                            return
                          }
                          const parsed = Number(raw)
                          if (Number.isFinite(parsed)) {
                            setEditingPreset({ ...editingPreset, topP: parsed })
                          }
                        }}
                        onBlur={() => {
                          if (topPDraft.trim() === '') return
                          const parsed = Number(topPDraft)
                          if (!Number.isFinite(parsed)) {
                            setTopPDraft('')
                            setEditingPreset({ ...editingPreset, topP: undefined })
                            return
                          }
                          const clamped = Math.max(0.05, Math.min(1, parsed))
                          setTopPDraft(String(clamped))
                          setEditingPreset({ ...editingPreset, topP: clamped })
                        }}
                        placeholder="默认"
                        className="h-9 w-full rounded-lg border border-zinc-200 bg-zinc-50 px-3 text-xs outline-none dark:border-zinc-700 dark:bg-zinc-800"
                      />
                    </div>
                    <div>
                      <label className="mb-1 block text-xs font-medium text-zinc-500">
                        上下文消息数 (2-60)
                      </label>
                      <input
                        type="number"
                        min={2}
                        max={60}
                        step={2}
                        value={contextMessagesDraft}
                        onChange={(e) => {
                          const raw = e.target.value
                          setContextMessagesDraft(raw)
                          if (raw.trim() === '') return
                          const parsed = Number(raw)
                          if (Number.isFinite(parsed)) {
                            setEditingPreset({ ...editingPreset, contextMessages: parsed })
                          }
                        }}
                        onBlur={() => {
                          const parsed = Number(contextMessagesDraft)
                          const clamped =
                            contextMessagesDraft.trim() !== '' && Number.isFinite(parsed)
                              ? Math.max(2, Math.min(60, Math.round(parsed)))
                              : 16
                          setContextMessagesDraft(String(clamped))
                          setEditingPreset({ ...editingPreset, contextMessages: clamped })
                        }}
                        className="h-9 w-full rounded-lg border border-zinc-200 bg-zinc-50 px-3 text-xs outline-none dark:border-zinc-700 dark:bg-zinc-800"
                      />
                    </div>
                    <div>
                      <label className="mb-1 block text-xs font-medium text-zinc-500">
                        Max Tokens (128-128000)
                      </label>
                      <input
                        type="number"
                        min={128}
                        max={128000}
                        step={256}
                        value={maxTokensDraft}
                        onChange={(e) => {
                          const raw = e.target.value
                          setMaxTokensDraft(raw)
                          if (raw.trim() === '') {
                            setEditingPreset({ ...editingPreset, maxTokens: undefined })
                            return
                          }
                          const parsed = Number(raw)
                          if (Number.isFinite(parsed)) {
                            setEditingPreset({ ...editingPreset, maxTokens: parsed })
                          }
                        }}
                        onBlur={() => {
                          if (maxTokensDraft.trim() === '') return
                          const parsed = Number(maxTokensDraft)
                          if (!Number.isFinite(parsed) || parsed <= 0) {
                            setMaxTokensDraft('')
                            setEditingPreset({ ...editingPreset, maxTokens: undefined })
                            return
                          }
                          const clamped = Math.max(128, Math.min(128000, Math.round(parsed)))
                          setMaxTokensDraft(String(clamped))
                          setEditingPreset({ ...editingPreset, maxTokens: clamped })
                        }}
                        placeholder="默认不限制"
                        className="h-9 w-full rounded-lg border border-zinc-200 bg-zinc-50 px-3 text-xs outline-none dark:border-zinc-700 dark:bg-zinc-800"
                      />
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-5 pt-1">
                    <label className="inline-flex items-center gap-2 text-xs">
                      <input
                        type="checkbox"
                        checked={editingPreset.enableThinking ?? true}
                        onChange={(e) =>
                          setEditingPreset({ ...editingPreset, enableThinking: e.target.checked })
                        }
                        className="h-4 w-4 rounded accent-teal-600"
                      />
                      默认开启深度思考
                    </label>
                    <label className="inline-flex items-center gap-2 text-xs">
                      <input
                        type="checkbox"
                        checked={editingPreset.enableSearch ?? false}
                        onChange={(e) =>
                          setEditingPreset({ ...editingPreset, enableSearch: e.target.checked })
                        }
                        className="h-4 w-4 rounded accent-teal-600"
                      />
                      默认开启联网搜索
                    </label>
                    <label className="inline-flex items-center gap-2 text-xs">
                      <input
                        type="checkbox"
                        checked={editingPreset.pinned ?? false}
                        onChange={(e) =>
                          setEditingPreset({ ...editingPreset, pinned: e.target.checked })
                        }
                        className="h-4 w-4 rounded accent-teal-600"
                      />
                      星标置顶预设
                    </label>
                  </div>
                </>
              ) : presetModalTab === 'entries' ? (
                <PromptEntriesEditor
                  entries={editingPreset.entries ?? []}
                  onChange={(entries) => setEditingPreset({ ...editingPreset, entries })}
                />
              ) : presetModalTab === 'triggers' ? (
                <KeywordTriggersEditor
                  triggers={editingPreset.triggers ?? []}
                  onChange={(triggers) => setEditingPreset({ ...editingPreset, triggers })}
                />
              ) : (
                <div className="space-y-5">
                  <RegexRulesEditor
                    rules={editingPreset.regexRules ?? []}
                    onChange={(regexRules) => setEditingPreset({ ...editingPreset, regexRules })}
                    onInsertCardHint={(hintText) => {
                      const current = editingPreset.systemPrompt ?? ''
                      if (current.includes(hintText.trim())) return 'exists'
                      const nextPrompt = current.trim()
                        ? `${current.trimEnd()}\n\n${hintText.trim()}`
                        : hintText.trim()
                      setEditingPreset({ ...editingPreset, systemPrompt: nextPrompt })
                      return 'inserted'
                    }}
                  />
                  <div className="border-t border-[var(--border-subtle)] pt-4">
                    <CustomCssEditor
                      title="预设专属 CSS 样式（应用此预设时自动注入）"
                      value={editingPreset.customCss ?? ''}
                      onChange={(customCss) => setEditingPreset({ ...editingPreset, customCss })}
                    />
                  </div>
                </div>
              )}
            </div>

            <div className="flex shrink-0 items-center justify-end gap-2 border-t border-[var(--border-subtle)] px-5 py-3">
              <button
                type="button"
                onClick={requestClosePresetModal}
                className="rounded-lg border border-[var(--border-subtle)] px-3.5 py-1.5 text-xs font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-muted)]"
              >
                取消
              </button>
              <button
                type="button"
                disabled={!editingPreset.name.trim()}
                onClick={() => void handleSavePreset()}
                className="chatone-btn-primary rounded-lg px-4 py-1.5 text-xs font-medium disabled:opacity-40"
              >
                保存预设
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Snippet Modal */}
      {snippetModalOpen && editingSnippet && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-xs"
          onClick={requestCloseSnippetModal}
        >
          <div
            className="flex max-h-[90vh] w-full max-w-lg flex-col overflow-hidden rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex shrink-0 items-center justify-between border-b border-[var(--border-subtle)] px-5 py-3.5">
              <h3 className="text-sm font-semibold">编辑斜杠指令</h3>
              <button
                type="button"
                onClick={requestCloseSnippetModal}
                className="rounded-lg p-1 text-zinc-400 hover:bg-zinc-100 dark:hover:bg-zinc-800"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="flex-1 space-y-3 overflow-y-auto p-5">
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block text-xs font-medium text-zinc-500">触发命令</label>
                  <input
                    type="text"
                    value={editingSnippet.command}
                    onChange={(e) =>
                      setEditingSnippet({ ...editingSnippet, command: e.target.value })
                    }
                    placeholder="/summary"
                    className="h-9 w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-muted)]/60 px-3 font-mono text-xs outline-none focus:border-teal-600"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-medium text-zinc-500">标题 *</label>
                  <input
                    type="text"
                    value={editingSnippet.title}
                    onChange={(e) =>
                      setEditingSnippet({ ...editingSnippet, title: e.target.value })
                    }
                    placeholder="提炼核心要点"
                    className="h-9 w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-muted)]/60 px-3 text-xs outline-none focus:border-teal-600"
                  />
                </div>
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-zinc-500">模板正文</label>
                <textarea
                  rows={4}
                  value={editingSnippet.content}
                  onChange={(e) =>
                    setEditingSnippet({ ...editingSnippet, content: e.target.value })
                  }
                  placeholder="输入插入到聊天框的指令文本..."
                  className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-muted)]/60 px-3 py-2 text-xs outline-none focus:border-teal-600"
                />
              </div>
            </div>
            <div className="flex justify-end gap-2 border-t border-[var(--border-subtle)] px-5 py-3">
              <button
                type="button"
                onClick={requestCloseSnippetModal}
                className="rounded-lg border border-[var(--border-subtle)] px-3.5 py-1.5 text-xs font-medium"
              >
                取消
              </button>
              <button
                type="button"
                disabled={!editingSnippet.title.trim()}
                onClick={() => void handleSaveSnippet()}
                className="chatone-btn-primary rounded-lg px-4 py-1.5 text-xs font-medium disabled:opacity-40"
              >
                保存
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
