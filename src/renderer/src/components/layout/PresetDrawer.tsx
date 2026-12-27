import React, { useEffect, useMemo, useRef, useState } from 'react'
import {
  BookmarkPlus,
  Check,
  Eye,
  FileJson,
  MessageSquarePlus,
  Palette,
  Save,
  Search,
  Sparkles,
  Star,
  Upload,
  X
} from 'lucide-react'
import { evaluateTriggerMatch, type TriggerHitResult } from '@shared/promptAssembly'
import type {
  AssistantPreset,
  Conversation,
  KeywordTrigger,
  PromptEntry,
  RegexRule
} from '@shared/types'
import { useAppStore } from '@/store/useAppStore'
import { parsePresetImportFile, parsePresetPasteText } from '@/lib/presetUtils'
import { cn } from '@/lib/utils'
import {
  KeywordTriggersEditor,
  PromptEntriesEditor
} from '@/components/presets/PromptBlocksEditor'
import { CustomCssEditor, RegexRulesEditor } from '@/components/presets/BeautifyRulesEditor'

const QUICK_VARS: Array<{ token: string; label: string }> = [
  { token: '{{date}}', label: '当前日期' },
  { token: '{{time}}', label: '当前时间' },
  { token: '{{datetime}}', label: '日期时间' },
  { token: '{{weekday}}', label: '星期' },
  { token: '{{os}}', label: '系统平台' },
  { token: '{{model}}', label: '当前模型' },
  { token: '{{user}}', label: '用户称呼' },
  { token: '{{assistant}}', label: '助手名称' }
]

type DrawerTab = 'current' | 'beautify' | 'library'

function parseQuickReplies(raw: string): string[] | undefined {
  const arr = raw
    .split('\n')
    .map((s) => s.trim())
    .filter(Boolean)
  return arr.length > 0 ? arr : undefined
}

function serializeQuickReplies(raw: string): string {
  return (parseQuickReplies(raw) ?? []).join('\n')
}

export const PresetDrawer: React.FC = () => {
  const presetDrawerOpen = useAppStore((s) => s.presetDrawerOpen)
  const activeConversationId = useAppStore((s) => s.activeConversationId)
  const activeConv = useAppStore((s) =>
    activeConversationId ? (s.conversations.find((c) => c.id === activeConversationId) ?? null) : null
  )
  const [drawerTab, setDrawerTab] = useState<DrawerTab>('current')

  if (!presetDrawerOpen || !activeConv) return null

  return (
    <PresetDrawerContent
      key={activeConv.id}
      activeConv={activeConv}
      drawerTab={drawerTab}
      setDrawerTab={setDrawerTab}
    />
  )
}

interface PresetDrawerContentProps {
  activeConv: Conversation
  drawerTab: DrawerTab
  setDrawerTab: (tab: DrawerTab) => void
}

const PresetDrawerContent: React.FC<PresetDrawerContentProps> = ({
  activeConv,
  drawerTab,
  setDrawerTab
}) => {
  const setPresetDrawerOpen = useAppStore((s) => s.setPresetDrawerOpen)
  const presets = useAppStore((s) => s.presets)
  const setActiveTab = useAppStore((s) => s.setActiveTab)
  const setSettingsTab = useAppStore((s) => s.setSettingsTab)
  const setPromptPreviewOpen = useAppStore((s) => s.setPromptPreviewOpen)
  const updateConversationSettings = useAppStore((s) => s.updateConversationSettings)
  const applyPresetToConversation = useAppStore((s) => s.applyPresetToConversation)
  const saveConversationAsPreset = useAppStore((s) => s.saveConversationAsPreset)
  const updatePresetFromConversation = useAppStore((s) => s.updatePresetFromConversation)
  const upsertPreset = useAppStore((s) => s.upsertPreset)
  const togglePinPreset = useAppStore((s) => s.togglePinPreset)
  const createConversation = useAppStore((s) => s.createConversation)

  const convId = activeConv.id
  const convPresetId = activeConv.settings.presetId
  const convSystemPrompt = activeConv.settings.systemPrompt ?? ''
  const convQuickRepliesText = (activeConv.settings.quickReplies ?? []).join('\n')
  const convCustomCss = activeConv.settings.customCss ?? ''

  const [promptDraft, setPromptDraft] = useState(convSystemPrompt)
  const [quickRepliesDraft, setQuickRepliesDraft] = useState(convQuickRepliesText)
  const [cssDraft, setCssDraft] = useState(convCustomCss)
  const [searchQuery, setSearchQuery] = useState('')
  const [saveFormOpen, setSaveFormOpen] = useState(false)
  const [saveName, setSaveName] = useState('')
  const [saveIcon, setSaveIcon] = useState('✨')
  const [pasteBoxOpen, setPasteBoxOpen] = useState(false)
  const [pasteJson, setPasteJson] = useState('')
  const [isDragging, setIsDragging] = useState(false)
  const [notice, setNotice] = useState<string | null>(null)

  const promptTimerRef = useRef<number | null>(null)
  const quickRepliesTimerRef = useRef<number | null>(null)
  const cssTimerRef = useRef<number | null>(null)
  const noticeTimerRef = useRef<number | null>(null)
  const fileInputRef = useRef<HTMLInputElement | null>(null)
  const promptTextareaRef = useRef<HTMLTextAreaElement | null>(null)
  const quickRepliesFocusedRef = useRef(false)
  const promptFocusedRef = useRef(false)
  const prevPresetIdRef = useRef(convPresetId)

  const convIdRef = useRef(convId)
  const promptDraftRef = useRef(promptDraft)
  const quickRepliesDraftRef = useRef(quickRepliesDraft)
  const cssDraftRef = useRef(cssDraft)
  const persistedPromptRef = useRef(convSystemPrompt)
  const persistedQuickRepliesRef = useRef(convQuickRepliesText)
  const persistedCssRef = useRef(convCustomCss)
  const updateSettingsRef = useRef(updateConversationSettings)

  convIdRef.current = convId
  promptDraftRef.current = promptDraft
  quickRepliesDraftRef.current = quickRepliesDraft
  cssDraftRef.current = cssDraft
  persistedPromptRef.current = convSystemPrompt
  persistedQuickRepliesRef.current = convQuickRepliesText
  persistedCssRef.current = convCustomCss
  updateSettingsRef.current = updateConversationSettings

  const flushPromptSave = () => {
    if (promptTimerRef.current) {
      clearTimeout(promptTimerRef.current)
      promptTimerRef.current = null
    }
    if (promptDraftRef.current !== persistedPromptRef.current) {
      persistedPromptRef.current = promptDraftRef.current
      void updateSettingsRef
        .current(convIdRef.current, { systemPrompt: promptDraftRef.current })
        .catch(() => {})
    }
  }

  const flushQuickRepliesSave = () => {
    if (quickRepliesTimerRef.current) {
      clearTimeout(quickRepliesTimerRef.current)
      quickRepliesTimerRef.current = null
    }
    const serialized = serializeQuickReplies(quickRepliesDraftRef.current)
    if (serialized !== persistedQuickRepliesRef.current) {
      persistedQuickRepliesRef.current = serialized
      void updateSettingsRef
        .current(convIdRef.current, { quickReplies: parseQuickReplies(quickRepliesDraftRef.current) })
        .catch(() => {})
    }
  }

  const flushCssSave = () => {
    if (cssTimerRef.current) {
      clearTimeout(cssTimerRef.current)
      cssTimerRef.current = null
    }
    if (cssDraftRef.current !== persistedCssRef.current) {
      persistedCssRef.current = cssDraftRef.current
      void updateSettingsRef
        .current(convIdRef.current, { customCss: cssDraftRef.current })
        .catch(() => {})
    }
  }

  const flushAllDrafts = () => {
    flushPromptSave()
    flushQuickRepliesSave()
    flushCssSave()
  }

  const flushAllDraftsRef = useRef(flushAllDrafts)
  flushAllDraftsRef.current = flushAllDrafts

  // Reset drafts only when the bound preset changes externally (flush pending edits first)
  useEffect(() => {
    if (prevPresetIdRef.current === convPresetId) return
    prevPresetIdRef.current = convPresetId
    if (promptTimerRef.current) {
      clearTimeout(promptTimerRef.current)
      promptTimerRef.current = null
    }
    if (quickRepliesTimerRef.current) {
      clearTimeout(quickRepliesTimerRef.current)
      quickRepliesTimerRef.current = null
    }
    if (cssTimerRef.current) {
      clearTimeout(cssTimerRef.current)
      cssTimerRef.current = null
    }
    promptDraftRef.current = convSystemPrompt
    quickRepliesDraftRef.current = convQuickRepliesText
    cssDraftRef.current = convCustomCss
    setPromptDraft(convSystemPrompt)
    setQuickRepliesDraft(convQuickRepliesText)
    setCssDraft(convCustomCss)
    setSaveFormOpen(false)
  }, [convPresetId, convSystemPrompt, convQuickRepliesText, convCustomCss])

  // Sync external edits (e.g. editing in PresetsView) when not actively editing/debouncing
  useEffect(() => {
    if (!promptTimerRef.current && !promptFocusedRef.current) {
      setPromptDraft((prev) => (prev === convSystemPrompt ? prev : convSystemPrompt))
    }
  }, [convSystemPrompt])

  useEffect(() => {
    if (!quickRepliesTimerRef.current && !quickRepliesFocusedRef.current) {
      setQuickRepliesDraft((prev) =>
        serializeQuickReplies(prev) === convQuickRepliesText ? prev : convQuickRepliesText
      )
    }
  }, [convQuickRepliesText])

  useEffect(() => {
    if (!cssTimerRef.current) {
      setCssDraft((prev) => (prev === convCustomCss ? prev : convCustomCss))
    }
  }, [convCustomCss])

  useEffect(() => {
    return () => {
      flushAllDraftsRef.current()
      if (noticeTimerRef.current) clearTimeout(noticeTimerRef.current)
    }
  }, [])

  const showNotice = (msg: string) => {
    setNotice(msg)
    if (noticeTimerRef.current) clearTimeout(noticeTimerRef.current)
    noticeTimerRef.current = window.setTimeout(() => {
      noticeTimerRef.current = null
      setNotice(null)
    }, 2400)
  }

  const schedulePromptSave = (nextVal: string) => {
    promptDraftRef.current = nextVal
    setPromptDraft(nextVal)
    if (promptTimerRef.current) clearTimeout(promptTimerRef.current)
    const targetConvId = convIdRef.current
    promptTimerRef.current = window.setTimeout(() => {
      promptTimerRef.current = null
      persistedPromptRef.current = nextVal
      void updateSettingsRef.current(targetConvId, { systemPrompt: nextVal }).catch(() => {})
    }, 300)
  }

  const scheduleQuickRepliesSave = (nextVal: string) => {
    quickRepliesDraftRef.current = nextVal
    setQuickRepliesDraft(nextVal)
    if (quickRepliesTimerRef.current) clearTimeout(quickRepliesTimerRef.current)
    const targetConvId = convIdRef.current
    quickRepliesTimerRef.current = window.setTimeout(() => {
      quickRepliesTimerRef.current = null
      const serialized = serializeQuickReplies(nextVal)
      persistedQuickRepliesRef.current = serialized
      void updateSettingsRef
        .current(targetConvId, { quickReplies: parseQuickReplies(nextVal) })
        .catch(() => {})
    }, 300)
  }

  const triggerHitMap = useMemo<Record<string, TriggerHitResult>>(() => {
    const map: Record<string, TriggerHitResult> = {}
    const nonSys = activeConv.messages.filter((m) => m.role !== 'system')
    for (const trig of activeConv.settings.triggers ?? []) {
      map[trig.id] = evaluateTriggerMatch(trig, nonSys)
    }
    return map
  }, [activeConv.messages, activeConv.settings.triggers])

  const insertVar = (token: string) => {
    const el = promptTextareaRef.current
    const cur = promptDraftRef.current
    if (!el) {
      schedulePromptSave(`${cur}${token}`)
      return
    }
    const start = el.selectionStart ?? cur.length
    const end = el.selectionEnd ?? cur.length
    const next = cur.slice(0, start) + token + cur.slice(end)
    schedulePromptSave(next)
    requestAnimationFrame(() => {
      el.focus()
      el.setSelectionRange(start + token.length, start + token.length)
    })
  }

  const sortedPresets = useMemo(() => {
    const q = searchQuery.trim().toLowerCase()
    return [...presets]
      .filter((p) => {
        if (!q) return true
        return (
          p.name.toLowerCase().includes(q) ||
          p.category.toLowerCase().includes(q) ||
          p.description.toLowerCase().includes(q)
        )
      })
      .sort((a, b) => Number(Boolean(b.pinned)) - Number(Boolean(a.pinned)))
  }, [presets, searchQuery])

  const importJsonString = async (raw: string, applyImmediately = false) => {
    try {
      const { presets: parsed, mode } = parsePresetPasteText(raw)
      if (parsed.length === 0) {
        showNotice('未检测到有效预设字段')
        return
      }
      for (const p of parsed) {
        await upsertPreset(p)
      }
      if (applyImmediately) {
        await applyPresetToConversation(activeConv.id, parsed[0], 'all')
        setDrawerTab('current')
      }
      showNotice(
        mode === 'text'
          ? `已创建「${parsed[0].name}」${applyImmediately ? '并套用' : ''}`
          : `已导入 ${parsed.length} 个预设${applyImmediately ? '并套用' : ''}`
      )
      setPasteBoxOpen(false)
      setPasteJson('')
    } catch {
      showNotice('导入失败：JSON 格式无效（纯文本请勿以 { 或 [ 开头）')
    }
  }

  const importPresetFile = async (file: File) => {
    try {
      const parsed = await parsePresetImportFile(file)
      if (parsed.length === 0) {
        showNotice('未检测到有效预设字段')
        return
      }
      for (const p of parsed) {
        await upsertPreset(p)
      }
      showNotice(`已导入 ${parsed.length} 个预设`)
    } catch (err) {
      showNotice(err instanceof Error ? err.message : '导入失败：预设文件格式无效')
    }
  }

  const handleSaveAsPreset = async () => {
    if (!saveName.trim()) return
    flushAllDrafts()
    try {
      const created = await saveConversationAsPreset(activeConv.id, {
        name: saveName.trim(),
        icon: saveIcon.trim() || '✨'
      })
      if (created) {
        setSaveFormOpen(false)
        setSaveName('')
        showNotice(`已保存预设「${created.name}」`)
      }
    } catch (err) {
      showNotice(err instanceof Error ? err.message : '保存预设失败')
    }
  }

  const handleUpdateOriginalPreset = async () => {
    if (!activeConv.settings.presetId) return
    flushAllDrafts()
    try {
      const updated = await updatePresetFromConversation(activeConv.id, activeConv.settings.presetId)
      if (updated) {
        showNotice(`已更新原预设「${updated.name}」`)
      }
    } catch (err) {
      showNotice(err instanceof Error ? err.message : '更新预设失败')
    }
  }

  const activePreset = presets.find((p) => p.id === activeConv.settings.presetId)
  const entries: PromptEntry[] = activeConv.settings.entries ?? []
  const triggers: KeywordTrigger[] = activeConv.settings.triggers ?? []
  const regexRules: RegexRule[] = activeConv.settings.regexRules ?? []

  return (
    <>
      <div
        className="fixed inset-0 z-[41] bg-black/40 backdrop-blur-[1px] 2xl:hidden"
        onClick={() => {
          flushAllDrafts()
          setPresetDrawerOpen(false)
        }}
        aria-hidden="true"
      />
      <aside
        className={cn(
          'flex h-full w-full max-w-[92vw] md:max-w-[420px] 2xl:w-[380px] shrink-0 flex-col border-l border-[var(--border-subtle)] bg-[var(--bg-surface)] chatone-safe-top chatone-safe-bottom',
          'max-2xl:fixed max-2xl:top-0 max-2xl:right-0 max-2xl:bottom-0 max-2xl:z-[42] max-2xl:shadow-2xl'
        )}
      >
      {/* Header */}
      <div className="flex items-center justify-between gap-2 border-b border-[var(--border-subtle)] px-4 py-3">
        <div className="flex items-center gap-2 min-w-0">
          <Sparkles className="h-4 w-4 shrink-0 text-teal-600 dark:text-teal-400" />
          <span className="truncate text-xs font-semibold text-[var(--text-primary)]">
            提示词与预设工作台
          </span>
        </div>
        <div className="flex items-center gap-1 shrink-0">
          <button
            type="button"
            onClick={() => {
              flushAllDrafts()
              setPromptPreviewOpen(true)
            }}
            className="inline-flex items-center gap-1 whitespace-nowrap rounded-lg px-2 py-1 text-[11px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-muted)] hover:text-[var(--text-primary)]"
            title="预览本轮即将发送给模型的完整提示词与触发命中情况"
          >
            <Eye className="h-3.5 w-3.5" />
            预览
          </button>
          <button
            type="button"
            onClick={() => {
              flushAllDrafts()
              setActiveTab('presets')
            }}
            className="whitespace-nowrap rounded-lg px-2 py-1 text-[11px] font-medium text-teal-700 hover:bg-teal-600/10 dark:text-teal-400 dark:hover:bg-teal-400/15"
            title="跳转到完整的预设中心页面"
          >
            预设中心
          </button>
          <button
            type="button"
            onClick={() => {
              flushAllDrafts()
              setPresetDrawerOpen(false)
            }}
            className="rounded-lg p-1 text-zinc-400 hover:bg-zinc-100 hover:text-zinc-700 dark:hover:bg-white/[0.08] dark:hover:text-zinc-200"
            title="关闭面板"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      </div>

      {/* Sub Tabs */}
      <div className="flex items-center gap-1 border-b border-[var(--border-subtle)] px-3 py-2">
        <button
          type="button"
          onClick={() => setDrawerTab('current')}
          className={cn(
            'flex-1 whitespace-nowrap rounded-lg py-1.5 text-xs font-medium transition-colors',
            drawerTab === 'current'
              ? 'bg-teal-600/12 text-teal-800 dark:bg-teal-400/15 dark:text-teal-200'
              : 'text-[var(--text-secondary)] hover:bg-[var(--bg-muted)]'
          )}
        >
          当前配置
        </button>
        <button
          type="button"
          onClick={() => setDrawerTab('beautify')}
          className={cn(
            'flex-1 whitespace-nowrap rounded-lg py-1.5 text-xs font-medium transition-colors',
            drawerTab === 'beautify'
              ? 'bg-teal-600/12 text-teal-800 dark:bg-teal-400/15 dark:text-teal-200'
              : 'text-[var(--text-secondary)] hover:bg-[var(--bg-muted)]'
          )}
        >
          美化正则
        </button>
        <button
          type="button"
          onClick={() => setDrawerTab('library')}
          className={cn(
            'flex-1 whitespace-nowrap rounded-lg py-1.5 text-xs font-medium transition-colors',
            drawerTab === 'library'
              ? 'bg-teal-600/12 text-teal-800 dark:bg-teal-400/15 dark:text-teal-200'
              : 'text-[var(--text-secondary)] hover:bg-[var(--bg-muted)]'
          )}
        >
          预设库 ({presets.length})
        </button>
      </div>

      {notice && (
        <div className="mx-3 mt-2.5 flex items-center gap-1.5 rounded-lg bg-teal-600/10 px-3 py-1.5 text-[11px] font-medium text-teal-800 dark:bg-teal-400/15 dark:text-teal-200">
          <Check className="h-3.5 w-3.5 shrink-0" />
          <span>{notice}</span>
        </div>
      )}

      {/* Content */}
      <div className="flex-1 overflow-y-auto p-3.5">
        {drawerTab === 'current' ? (
          <div className="space-y-4">
            {/* Active Preset Bar + Save As Preset */}
            <div className="rounded-xl border border-zinc-200 bg-zinc-50/70 p-2.5 dark:border-zinc-800 dark:bg-white/[0.02]">
              <div className="flex items-center justify-between gap-2">
                <div className="min-w-0">
                  <div className="text-[10px] text-zinc-400">当前关联预设</div>
                  <div className="truncate text-xs font-medium text-zinc-800 dark:text-zinc-200">
                    {activePreset ? `${activePreset.icon} ${activePreset.name}` : '自由配置（未绑定预设）'}
                  </div>
                </div>
                <div className="flex flex-wrap items-center justify-end gap-1.5 shrink-0">
                  <button
                    type="button"
                    onClick={() => setDrawerTab('library')}
                    className="whitespace-nowrap rounded-lg border border-zinc-200 bg-white px-2 py-1 text-[11px] font-medium text-zinc-700 hover:bg-zinc-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300"
                  >
                    切换
                  </button>
                  {activePreset && (
                    <button
                      type="button"
                      onClick={() => void handleUpdateOriginalPreset()}
                      className="inline-flex items-center gap-1 whitespace-nowrap rounded-lg border border-teal-600/35 bg-teal-600/10 px-2 py-1 text-[11px] font-medium text-teal-800 hover:bg-teal-600/20 dark:border-teal-400/35 dark:bg-teal-400/15 dark:text-teal-200"
                      title={`把当前修改直接写回「${activePreset.name}」`}
                    >
                      <Save className="h-3 w-3" />
                      更新原预设
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => {
                      setSaveName(activePreset ? `${activePreset.name} 改` : '')
                      setSaveFormOpen((v) => !v)
                    }}
                    className="chatone-btn-primary inline-flex items-center gap-1 whitespace-nowrap rounded-lg px-2 py-1 text-[11px] font-medium"
                    title="把当前提示词、条目与参数存为新预设"
                  >
                    <BookmarkPlus className="h-3 w-3" />
                    另存
                  </button>
                </div>
              </div>

              {saveFormOpen && (
                <div className="mt-2.5 flex items-center gap-1.5 border-t border-[var(--border-subtle)] pt-2.5">
                  <input
                    type="text"
                    value={saveIcon}
                    onChange={(e) => setSaveIcon(e.target.value)}
                    className="h-7 w-9 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-center text-xs outline-none"
                    title="图标"
                  />
                  <input
                    type="text"
                    value={saveName}
                    onChange={(e) => setSaveName(e.target.value)}
                    placeholder="输入新预设名称..."
                    className="h-7 min-w-0 flex-1 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 text-xs outline-none focus:border-teal-600"
                  />
                  <button
                    type="button"
                    disabled={!saveName.trim()}
                    onClick={() => void handleSaveAsPreset()}
                    className="chatone-btn-primary h-7 rounded-md px-2.5 text-[11px] font-medium disabled:opacity-40"
                  >
                    保存
                  </button>
                </div>
              )}
            </div>

            {/* Base System Prompt */}
            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <label className="text-xs font-medium text-[var(--text-secondary)]">
                  基础系统提示词
                </label>
                <div className="flex flex-wrap items-center justify-end gap-1">
                  {QUICK_VARS.map((v) => (
                    <button
                      key={v.token}
                      type="button"
                      onClick={() => insertVar(v.token)}
                      title={v.label}
                      className="rounded border border-[var(--border-subtle)] px-1 py-0.5 font-mono text-[10px] text-[var(--text-secondary)] hover:border-teal-600 hover:text-teal-700 dark:hover:text-teal-300"
                    >
                      {v.token}
                    </button>
                  ))}
                </div>
              </div>
              <textarea
                ref={promptTextareaRef}
                rows={4}
                value={promptDraft}
                onFocus={() => {
                  promptFocusedRef.current = true
                }}
                onChange={(e) => schedulePromptSave(e.target.value)}
                onBlur={() => {
                  promptFocusedRef.current = false
                  flushPromptSave()
                }}
                placeholder="输入核心角色设定、基础规则..."
                className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-muted)]/60 px-3 py-2 text-xs leading-relaxed outline-none focus:border-teal-600 focus:bg-[var(--bg-surface)]"
              />
            </div>

            {/* Modular Prompt Entries */}
            <PromptEntriesEditor
              compact
              entries={entries}
              onChange={(next) =>
                void updateConversationSettings(activeConv.id, { entries: next })
              }
            />

            {/* Keyword Triggers */}
            <KeywordTriggersEditor
              compact
              triggers={triggers}
              hitResults={triggerHitMap}
              onChange={(next) =>
                void updateConversationSettings(activeConv.id, { triggers: next })
              }
            />

            {/* Quick Replies */}
            <div className="space-y-1.5">
              <label className="text-xs font-medium text-zinc-600 dark:text-zinc-300">
                快捷操作胶囊（每行一个，自动保存，显示在输入框上方）
              </label>
              <textarea
                rows={2}
                value={quickRepliesDraft}
                onFocus={() => {
                  quickRepliesFocusedRef.current = true
                }}
                onChange={(e) => scheduleQuickRepliesSave(e.target.value)}
                onBlur={() => {
                  quickRepliesFocusedRef.current = false
                  flushQuickRepliesSave()
                }}
                placeholder="例如：继续推进剧情&#10;换个角度总结"
                className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-muted)]/60 px-3 py-2 text-xs outline-none focus:border-teal-600 focus:bg-[var(--bg-surface)]"
              />
            </div>
          </div>
        ) : drawerTab === 'beautify' ? (
          <div className="space-y-5">
            <div className="flex items-center justify-between gap-2 rounded-xl border border-teal-600/25 bg-teal-600/[0.06] px-3 py-2.5 dark:border-teal-400/25 dark:bg-teal-400/[0.08]">
              <div className="min-w-0">
                <div className="text-xs font-semibold text-teal-900 dark:text-teal-100">
                  全局皮肤 · 壁纸 · AI 一句话美化
                </div>
                <div className="text-[11px] text-teal-700/80 dark:text-teal-300/80">
                  一键切换古风/科幻/西幻/毛玻璃或让 AI 自动生成界面主题
                </div>
              </div>
              <button
                type="button"
                onClick={() => {
                  flushAllDrafts()
                  setPresetDrawerOpen(false)
                  setSettingsTab('beautify')
                  setActiveTab('settings')
                }}
                className="chatone-btn-primary inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-lg px-2.5 py-1.5 text-[11px] font-medium"
              >
                <Palette className="h-3.5 w-3.5" />
                去美化工坊
              </button>
            </div>

            <RegexRulesEditor
              compact
              rules={regexRules}
              onChange={(next) =>
                void updateConversationSettings(activeConv.id, { regexRules: next }).catch(() => {})
              }
              onInsertCardHint={(hintText) => {
                if (promptTimerRef.current) {
                  clearTimeout(promptTimerRef.current)
                  promptTimerRef.current = null
                }
                const current = promptDraftRef.current ?? activeConv.settings.systemPrompt ?? ''
                if (current.includes(hintText.trim())) {
                  if (current !== persistedPromptRef.current) {
                    persistedPromptRef.current = current
                    void updateConversationSettings(activeConv.id, { systemPrompt: current }).catch(() => {})
                  }
                  showNotice('当前系统提示词中已包含该卡片指令')
                  return 'exists'
                }
                const nextPrompt = current.trim()
                  ? `${current.trimEnd()}\n\n${hintText.trim()}`
                  : hintText.trim()
                promptDraftRef.current = nextPrompt
                persistedPromptRef.current = nextPrompt
                setPromptDraft(nextPrompt)
                void updateConversationSettings(activeConv.id, { systemPrompt: nextPrompt }).catch(() => {})
                showNotice('已将省 Token 卡片指令写入当前预设系统提示词')
                return 'inserted'
              }}
            />
            <div className="border-t border-[var(--border-subtle)] pt-4">
              <CustomCssEditor
                title="本对话自定义 CSS（可随预设保存）"
                value={cssDraft}
                onChange={(css) => {
                  cssDraftRef.current = css
                  setCssDraft(css)
                  if (cssTimerRef.current) clearTimeout(cssTimerRef.current)
                  const targetConvId = convIdRef.current
                  cssTimerRef.current = window.setTimeout(() => {
                    cssTimerRef.current = null
                    persistedCssRef.current = css
                    void updateSettingsRef.current(targetConvId, { customCss: css }).catch(() => {})
                  }, 350)
                }}
                onBlur={flushCssSave}
              />
            </div>
          </div>
        ) : (
          <div
            className="space-y-3"
            onDragOver={(e) => {
              e.preventDefault()
              setIsDragging(true)
            }}
            onDragLeave={(e) => {
              if (e.currentTarget.contains(e.relatedTarget as Node)) return
              setIsDragging(false)
            }}
            onDrop={(e) => {
              e.preventDefault()
              setIsDragging(false)
              const file = e.dataTransfer.files?.[0]
              if (file) {
                void importPresetFile(file)
              }
            }}
          >
            {/* Search & Quick Import */}
            <div className="flex items-center gap-1.5">
              <div className="relative flex-1">
                <Search className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-zinc-400" />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="搜索预设名称、分类..."
                  className="h-8 w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-muted)]/60 pr-2.5 pl-8 text-xs outline-none focus:border-teal-600"
                />
              </div>

              <input
                ref={fileInputRef}
                type="file"
                accept=".json,.png,image/png,application/json"
                className="hidden"
                onChange={(e) => {
                  const file = e.target.files?.[0]
                  if (file) void importPresetFile(file)
                  e.target.value = ''
                }}
              />
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="inline-flex h-8 items-center gap-1 rounded-lg border border-zinc-200 px-2 text-[11px] font-medium text-zinc-600 hover:bg-zinc-100 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-800"
                title="选择或拖拽 .json / .png 预设卡片文件导入"
              >
                <Upload className="h-3.5 w-3.5" />
                文件
              </button>
              <button
                type="button"
                onClick={() => setPasteBoxOpen((v) => !v)}
                className="inline-flex h-8 items-center gap-1 rounded-lg border border-zinc-200 px-2 text-[11px] font-medium text-zinc-600 hover:bg-zinc-100 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-800"
                title="直接粘贴 JSON 导入"
              >
                <FileJson className="h-3.5 w-3.5" />
                粘贴
              </button>
            </div>

            {isDragging ? (
              <div className="rounded-xl border-2 border-dashed border-teal-500 bg-teal-50/70 py-4 text-center text-xs font-medium text-teal-800 dark:bg-teal-950/50 dark:text-teal-200">
                松开即可导入 JSON / PNG 预设卡片
              </div>
            ) : (
              <div className="rounded-xl border border-dashed border-[var(--border-subtle)] bg-[var(--bg-muted)]/50 px-3 py-2 text-center text-[11px] text-[var(--text-secondary)]">
                支持将 <code className="font-mono">.json</code> 或嵌入式 <code className="font-mono">.png</code> 预设卡片直接拖放到这里导入
              </div>
            )}

            {pasteBoxOpen && (
              <div className="space-y-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-muted)]/50 p-2.5">
                <textarea
                  rows={4}
                  value={pasteJson}
                  onChange={(e) => setPasteJson(e.target.value)}
                  placeholder="自动识别：粘贴预设 JSON，或直接粘贴任意纯文本提示词（首行自动作为标题）..."
                  className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2 font-mono text-[11px] outline-none"
                />
                <div className="flex flex-wrap justify-end gap-1.5">
                  <button
                    type="button"
                    onClick={() => setPasteBoxOpen(false)}
                    className="rounded-md px-2 py-1 text-[11px] text-zinc-500 hover:bg-zinc-200/70 dark:hover:bg-zinc-800"
                  >
                    取消
                  </button>
                  <button
                    type="button"
                    disabled={!pasteJson.trim()}
                    onClick={() => void importJsonString(pasteJson, false)}
                    className="rounded-md border border-[var(--border-subtle)] px-2 py-1 text-[11px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-muted)] disabled:opacity-40"
                  >
                    仅导入
                  </button>
                  <button
                    type="button"
                    disabled={!pasteJson.trim()}
                    onClick={() => void importJsonString(pasteJson, true)}
                    className="chatone-btn-primary rounded-md px-2.5 py-1 text-[11px] font-medium disabled:opacity-40"
                  >
                    导入并套用
                  </button>
                </div>
              </div>
            )}

            {/* Preset List */}
            <div className="space-y-2">
              {sortedPresets.map((preset: AssistantPreset) => {
                const isSelected = activeConv.settings.presetId === preset.id
                const entryCount = preset.entries?.length ?? 0
                const triggerCount = preset.triggers?.length ?? 0
                return (
                  <div
                    key={preset.id}
                    className={cn(
                      'rounded-xl border p-3 transition-colors',
                      isSelected
                        ? 'border-teal-600/50 bg-teal-50/60 dark:border-teal-400/50 dark:bg-teal-500/10'
                        : 'border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:border-teal-600/35'
                    )}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex min-w-0 items-center gap-2">
                        <span className="text-base leading-none">{preset.icon || '✨'}</span>
                        <div className="min-w-0">
                          <div className="truncate text-xs font-semibold text-zinc-900 dark:text-zinc-100">
                            {preset.name}
                          </div>
                          <div className="flex flex-wrap items-center gap-1 text-[10px] text-zinc-400">
                            <span>{preset.category}</span>
                            {entryCount > 0 && <span>· {entryCount} 条目</span>}
                            {triggerCount > 0 && <span>· {triggerCount} 触发</span>}
                            {preset.firstMessage && <span>· 含开场白</span>}
                          </div>
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => void togglePinPreset(preset.id).catch(() => {})}
                        className={cn(
                          'rounded p-1 transition-colors',
                          preset.pinned
                            ? 'text-amber-500'
                            : 'text-zinc-300 hover:text-amber-500 dark:text-zinc-600'
                        )}
                        title={preset.pinned ? '取消置顶' : '星标置顶'}
                      >
                        <Star className={cn('h-3.5 w-3.5', preset.pinned && 'fill-current')} />
                      </button>
                    </div>

                    {preset.description && (
                      <p className="mt-1.5 line-clamp-2 text-[11px] text-zinc-500 dark:text-zinc-400">
                        {preset.description}
                      </p>
                    )}

                    <div className="mt-2.5 flex flex-wrap items-center justify-end gap-1.5">
                      <button
                        type="button"
                        onClick={async () => {
                          try {
                            await applyPresetToConversation(activeConv.id, preset, 'prompt-only')
                            showNotice(`已套用提示词：${preset.name}`)
                            setDrawerTab('current')
                          } catch (err) {
                            showNotice(err instanceof Error ? err.message : '套用预设失败')
                          }
                        }}
                        className="whitespace-nowrap rounded-lg border border-zinc-200 px-2 py-1 text-[11px] font-medium text-zinc-600 hover:bg-zinc-100 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-800"
                      >
                        仅套用提示词
                      </button>
                      <button
                        type="button"
                        onClick={async () => {
                          try {
                            await applyPresetToConversation(activeConv.id, preset, 'all')
                            showNotice(`已切换至：${preset.name}`)
                            setDrawerTab('current')
                          } catch (err) {
                            showNotice(err instanceof Error ? err.message : '切换预设失败')
                          }
                        }}
                        className="chatone-btn-primary whitespace-nowrap rounded-lg px-2.5 py-1 text-[11px] font-medium"
                      >
                        套用到当前
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          flushAllDrafts()
                          void createConversation({ preset }).catch(() => {})
                        }}
                        className="rounded-lg bg-zinc-100 p-1 text-zinc-600 hover:bg-zinc-200 dark:bg-zinc-800 dark:text-zinc-300 dark:hover:bg-zinc-700"
                        title="用此预设新建对话"
                      >
                        <MessageSquarePlus className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>
                )
              })}
            </div>
          </div>
        )}
      </div>
    </aside>
    </>
  )
}
