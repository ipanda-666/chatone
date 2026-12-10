import React, { useEffect, useMemo, useRef, useState } from 'react'
import {
  BookmarkPlus,
  Check,
  FileJson,
  MessageSquarePlus,
  Search,
  Sparkles,
  Star,
  Upload,
  X
} from 'lucide-react'
import type { AssistantPreset, KeywordTrigger, PromptEntry } from '@shared/types'
import { useAppStore } from '@/store/useAppStore'
import { parsePresetsJsonText } from '@/lib/presetUtils'
import { cn } from '@/lib/utils'
import {
  KeywordTriggersEditor,
  PromptEntriesEditor
} from '@/components/presets/PromptBlocksEditor'

const QUICK_VARS = ['{{date}}', '{{time}}', '{{model}}', '{{user}}']

export const PresetDrawer: React.FC = () => {
  const presetDrawerOpen = useAppStore((s) => s.presetDrawerOpen)
  const setPresetDrawerOpen = useAppStore((s) => s.setPresetDrawerOpen)
  const conversations = useAppStore((s) => s.conversations)
  const activeConversationId = useAppStore((s) => s.activeConversationId)
  const presets = useAppStore((s) => s.presets)
  const setActiveTab = useAppStore((s) => s.setActiveTab)
  const updateConversationSettings = useAppStore((s) => s.updateConversationSettings)
  const applyPresetToConversation = useAppStore((s) => s.applyPresetToConversation)
  const saveConversationAsPreset = useAppStore((s) => s.saveConversationAsPreset)
  const upsertPreset = useAppStore((s) => s.upsertPreset)
  const togglePinPreset = useAppStore((s) => s.togglePinPreset)
  const createConversation = useAppStore((s) => s.createConversation)

  const activeConv = useMemo(
    () => conversations.find((c) => c.id === activeConversationId) ?? null,
    [conversations, activeConversationId]
  )

  const [drawerTab, setDrawerTab] = useState<'current' | 'library'>('current')
  const [promptDraft, setPromptDraft] = useState('')
  const [quickRepliesDraft, setQuickRepliesDraft] = useState('')
  const [searchQuery, setSearchQuery] = useState('')
  const [saveFormOpen, setSaveFormOpen] = useState(false)
  const [saveName, setSaveName] = useState('')
  const [saveIcon, setSaveIcon] = useState('✨')
  const [pasteBoxOpen, setPasteBoxOpen] = useState(false)
  const [pasteJson, setPasteJson] = useState('')
  const [isDragging, setIsDragging] = useState(false)
  const [notice, setNotice] = useState<string | null>(null)

  const promptTimerRef = useRef<number | null>(null)
  const noticeTimerRef = useRef<number | null>(null)
  const fileInputRef = useRef<HTMLInputElement | null>(null)
  const promptTextareaRef = useRef<HTMLTextAreaElement | null>(null)

  useEffect(() => {
    setPromptDraft(activeConv?.settings.systemPrompt ?? '')
    setQuickRepliesDraft((activeConv?.settings.quickReplies ?? []).join('\n'))
    setSaveFormOpen(false)
  }, [activeConv?.id, activeConv?.settings.presetId])

  useEffect(() => {
    return () => {
      if (promptTimerRef.current) clearTimeout(promptTimerRef.current)
      if (noticeTimerRef.current) clearTimeout(noticeTimerRef.current)
    }
  }, [])

  const showNotice = (msg: string) => {
    setNotice(msg)
    if (noticeTimerRef.current) clearTimeout(noticeTimerRef.current)
    noticeTimerRef.current = window.setTimeout(() => setNotice(null), 2400)
  }

  const schedulePromptSave = (nextVal: string) => {
    setPromptDraft(nextVal)
    if (!activeConv) return
    if (promptTimerRef.current) clearTimeout(promptTimerRef.current)
    const convId = activeConv.id
    promptTimerRef.current = window.setTimeout(() => {
      void updateConversationSettings(convId, { systemPrompt: nextVal })
    }, 300)
  }

  const flushPromptSave = () => {
    if (promptTimerRef.current) {
      clearTimeout(promptTimerRef.current)
      promptTimerRef.current = null
    }
    if (activeConv && promptDraft !== (activeConv.settings.systemPrompt ?? '')) {
      void updateConversationSettings(activeConv.id, { systemPrompt: promptDraft })
    }
  }

  const insertVar = (token: string) => {
    const el = promptTextareaRef.current
    if (!el) {
      schedulePromptSave(`${promptDraft}${token}`)
      return
    }
    const start = el.selectionStart ?? promptDraft.length
    const end = el.selectionEnd ?? promptDraft.length
    const next = promptDraft.slice(0, start) + token + promptDraft.slice(end)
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

  const importJsonString = async (raw: string) => {
    try {
      const parsed = parsePresetsJsonText(raw)
      if (parsed.length === 0) {
        showNotice('未检测到有效预设字段')
        return
      }
      for (const p of parsed) {
        await upsertPreset(p)
      }
      showNotice(`已导入 ${parsed.length} 个预设`)
      setPasteBoxOpen(false)
      setPasteJson('')
    } catch {
      showNotice('导入失败：JSON 格式无效')
    }
  }

  const handleSaveAsPreset = async () => {
    if (!activeConv || !saveName.trim()) return
    flushPromptSave()
    const created = await saveConversationAsPreset(activeConv.id, {
      name: saveName.trim(),
      icon: saveIcon.trim() || '✨'
    })
    if (created) {
      setSaveFormOpen(false)
      setSaveName('')
      showNotice(`已保存预设「${created.name}」`)
    }
  }

  if (!presetDrawerOpen || !activeConv) return null

  const activePreset = presets.find((p) => p.id === activeConv.settings.presetId)
  const entries: PromptEntry[] = activeConv.settings.entries ?? []
  const triggers: KeywordTrigger[] = activeConv.settings.triggers ?? []

  return (
    <aside
      className={cn(
        'flex h-full w-[380px] max-w-full shrink-0 flex-col border-l border-zinc-200 bg-white dark:border-white/[0.08] dark:bg-[#13151e]',
        'max-lg:absolute max-lg:top-0 max-lg:right-0 max-lg:bottom-0 max-lg:z-30 max-lg:shadow-2xl'
      )}
    >
      {/* Header */}
      <div className="flex items-center justify-between border-b border-zinc-200/80 px-4 py-3 dark:border-white/[0.08]">
        <div className="flex items-center gap-2 min-w-0">
          <Sparkles className="h-4 w-4 shrink-0 text-indigo-500" />
          <span className="truncate text-xs font-semibold text-zinc-900 dark:text-zinc-100">
            提示词与预设工作台
          </span>
        </div>
        <div className="flex items-center gap-1 shrink-0">
          <button
            type="button"
            onClick={() => setActiveTab('presets')}
            className="rounded-lg px-2 py-1 text-[11px] font-medium text-indigo-600 hover:bg-indigo-50 dark:text-indigo-400 dark:hover:bg-indigo-500/15"
            title="跳转到完整的预设中心页面"
          >
            预设中心
          </button>
          <button
            type="button"
            onClick={() => setPresetDrawerOpen(false)}
            className="rounded-lg p-1 text-zinc-400 hover:bg-zinc-100 hover:text-zinc-700 dark:hover:bg-white/[0.08] dark:hover:text-zinc-200"
            title="关闭面板"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      </div>

      {/* Sub Tabs */}
      <div className="flex items-center gap-1 border-b border-zinc-200/80 px-3 py-2 dark:border-white/[0.08]">
        <button
          type="button"
          onClick={() => setDrawerTab('current')}
          className={cn(
            'flex-1 rounded-lg py-1.5 text-xs font-medium transition-colors',
            drawerTab === 'current'
              ? 'bg-indigo-50 text-indigo-700 dark:bg-indigo-500/20 dark:text-indigo-200'
              : 'text-zinc-500 hover:bg-zinc-100 dark:text-zinc-400 dark:hover:bg-white/[0.05]'
          )}
        >
          当前对话配置
        </button>
        <button
          type="button"
          onClick={() => setDrawerTab('library')}
          className={cn(
            'flex-1 rounded-lg py-1.5 text-xs font-medium transition-colors',
            drawerTab === 'library'
              ? 'bg-indigo-50 text-indigo-700 dark:bg-indigo-500/20 dark:text-indigo-200'
              : 'text-zinc-500 hover:bg-zinc-100 dark:text-zinc-400 dark:hover:bg-white/[0.05]'
          )}
        >
          预设库 ({presets.length})
        </button>
      </div>

      {notice && (
        <div className="mx-3 mt-2.5 flex items-center gap-1.5 rounded-lg bg-indigo-50 px-3 py-1.5 text-[11px] font-medium text-indigo-700 dark:bg-indigo-500/15 dark:text-indigo-200">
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
                <div className="flex items-center gap-1.5 shrink-0">
                  <button
                    type="button"
                    onClick={() => setDrawerTab('library')}
                    className="rounded-lg border border-zinc-200 bg-white px-2 py-1 text-[11px] font-medium text-zinc-700 hover:bg-zinc-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300"
                  >
                    切换
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setSaveName(activePreset ? `${activePreset.name} 改` : '')
                      setSaveFormOpen((v) => !v)
                    }}
                    className="inline-flex items-center gap-1 rounded-lg bg-indigo-600 px-2 py-1 text-[11px] font-medium text-white hover:bg-indigo-500"
                    title="把当前提示词、条目与参数存为新预设"
                  >
                    <BookmarkPlus className="h-3 w-3" />
                    另存
                  </button>
                </div>
              </div>

              {saveFormOpen && (
                <div className="mt-2.5 flex items-center gap-1.5 border-t border-zinc-200 pt-2.5 dark:border-zinc-800">
                  <input
                    type="text"
                    value={saveIcon}
                    onChange={(e) => setSaveIcon(e.target.value)}
                    className="h-7 w-9 rounded-md border border-zinc-200 bg-white text-center text-xs outline-none dark:border-zinc-700 dark:bg-zinc-900"
                    title="图标"
                  />
                  <input
                    type="text"
                    value={saveName}
                    onChange={(e) => setSaveName(e.target.value)}
                    placeholder="输入新预设名称..."
                    className="h-7 min-w-0 flex-1 rounded-md border border-zinc-200 bg-white px-2 text-xs outline-none focus:border-indigo-500 dark:border-zinc-700 dark:bg-zinc-900"
                  />
                  <button
                    type="button"
                    disabled={!saveName.trim()}
                    onClick={() => void handleSaveAsPreset()}
                    className="h-7 rounded-md bg-indigo-600 px-2.5 text-[11px] font-medium text-white hover:bg-indigo-500 disabled:opacity-40"
                  >
                    保存
                  </button>
                </div>
              )}
            </div>

            {/* Base System Prompt */}
            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <label className="text-xs font-medium text-zinc-600 dark:text-zinc-300">
                  基础系统提示词
                </label>
                <div className="flex items-center gap-1">
                  {QUICK_VARS.map((v) => (
                    <button
                      key={v}
                      type="button"
                      onClick={() => insertVar(v)}
                      className="rounded border border-zinc-200 px-1 py-0.5 font-mono text-[10px] text-zinc-500 hover:border-indigo-400 hover:text-indigo-600 dark:border-zinc-700 dark:text-zinc-400"
                    >
                      {v}
                    </button>
                  ))}
                </div>
              </div>
              <textarea
                ref={promptTextareaRef}
                rows={4}
                value={promptDraft}
                onChange={(e) => schedulePromptSave(e.target.value)}
                onBlur={flushPromptSave}
                placeholder="输入核心角色设定、基础规则..."
                className="w-full rounded-xl border border-zinc-200 bg-zinc-50 px-3 py-2 text-xs leading-relaxed outline-none focus:border-indigo-500 focus:bg-white dark:border-zinc-700 dark:bg-zinc-900"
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
              onChange={(next) =>
                void updateConversationSettings(activeConv.id, { triggers: next })
              }
            />

            {/* Quick Replies */}
            <div className="space-y-1.5">
              <label className="text-xs font-medium text-zinc-600 dark:text-zinc-300">
                快捷操作胶囊（每行一个，显示在输入框上方）
              </label>
              <textarea
                rows={2}
                value={quickRepliesDraft}
                onChange={(e) => setQuickRepliesDraft(e.target.value)}
                onBlur={() => {
                  const arr = quickRepliesDraft
                    .split('\n')
                    .map((s) => s.trim())
                    .filter(Boolean)
                  void updateConversationSettings(activeConv.id, {
                    quickReplies: arr.length > 0 ? arr : undefined
                  })
                }}
                placeholder="例如：继续推进剧情&#10;换个角度总结"
                className="w-full rounded-xl border border-zinc-200 bg-zinc-50 px-3 py-2 text-xs outline-none focus:border-indigo-500 focus:bg-white dark:border-zinc-700 dark:bg-zinc-900"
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
                void file.text().then((txt) => importJsonString(txt))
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
                  className="h-8 w-full rounded-lg border border-zinc-200 bg-zinc-50 pr-2.5 pl-8 text-xs outline-none focus:border-indigo-500 dark:border-zinc-700 dark:bg-zinc-900"
                />
              </div>

              <input
                ref={fileInputRef}
                type="file"
                accept=".json"
                className="hidden"
                onChange={(e) => {
                  const file = e.target.files?.[0]
                  if (file) void file.text().then((txt) => importJsonString(txt))
                  e.target.value = ''
                }}
              />
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="inline-flex h-8 items-center gap-1 rounded-lg border border-zinc-200 px-2 text-[11px] font-medium text-zinc-600 hover:bg-zinc-100 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-800"
                title="选择或拖拽 .json 文件导入"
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
              <div className="rounded-xl border-2 border-dashed border-indigo-400 bg-indigo-50/70 py-4 text-center text-xs font-medium text-indigo-700 dark:bg-indigo-950/50 dark:text-indigo-200">
                松开即可导入 JSON 预设
              </div>
            ) : (
              <div className="rounded-xl border border-dashed border-zinc-200 bg-zinc-50/60 px-3 py-2 text-center text-[11px] text-zinc-500 dark:border-zinc-800 dark:bg-white/[0.02] dark:text-zinc-400">
                支持将 <code className="font-mono">.json</code> 预设文件直接拖放到这里导入
              </div>
            )}

            {pasteBoxOpen && (
              <div className="space-y-2 rounded-xl border border-zinc-200 bg-zinc-50 p-2.5 dark:border-zinc-700 dark:bg-zinc-900">
                <textarea
                  rows={4}
                  value={pasteJson}
                  onChange={(e) => setPasteJson(e.target.value)}
                  placeholder="粘贴单个或数组形式的预设 JSON 内容..."
                  className="w-full rounded-lg border border-zinc-200 bg-white p-2 font-mono text-[11px] outline-none dark:border-zinc-700 dark:bg-zinc-950"
                />
                <div className="flex justify-end gap-1.5">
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
                    onClick={() => void importJsonString(pasteJson)}
                    className="rounded-md bg-indigo-600 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-indigo-500 disabled:opacity-40"
                  >
                    导入预设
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
                        ? 'border-indigo-400 bg-indigo-50/60 dark:border-indigo-500/50 dark:bg-indigo-500/10'
                        : 'border-zinc-200 bg-white hover:border-zinc-300 dark:border-zinc-800 dark:bg-zinc-900'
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
                        onClick={() => void togglePinPreset(preset.id)}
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

                    <div className="mt-2.5 flex items-center justify-end gap-1.5">
                      <button
                        type="button"
                        onClick={async () => {
                          await applyPresetToConversation(activeConv.id, preset, 'prompt-only')
                          showNotice(`已套用提示词：${preset.name}`)
                          setDrawerTab('current')
                        }}
                        className="rounded-lg border border-zinc-200 px-2 py-1 text-[11px] font-medium text-zinc-600 hover:bg-zinc-100 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-800"
                      >
                        仅套用提示词
                      </button>
                      <button
                        type="button"
                        onClick={async () => {
                          await applyPresetToConversation(activeConv.id, preset, 'all')
                          showNotice(`已切换至：${preset.name}`)
                          setDrawerTab('current')
                        }}
                        className="rounded-lg bg-indigo-600 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-indigo-500"
                      >
                        套用到当前
                      </button>
                      <button
                        type="button"
                        onClick={() => void createConversation({ preset })}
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
  )
}
