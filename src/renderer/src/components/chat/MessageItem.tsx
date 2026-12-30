import React, { useEffect, useMemo, useRef, useState } from 'react'
import {
  AlertCircle,
  BookOpen,
  BookmarkPlus,
  Bot,
  Brain,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Code2,
  Copy,
  CornerUpLeft,
  ExternalLink,
  Eye,
  FileText,
  GitBranch,
  Globe,
  Loader2,
  Pencil,
  Quote,
  RefreshCw,
  Sparkles,
  Trash2,
  User,
  Wrench,
  X
} from 'lucide-react'
import type { ChatMessage, RegexRule, ToolCallRecord } from '@shared/types'
import { useAppStore } from '@/store/useAppStore'
import { getBridge } from '@/lib/bridge'
import { pushBackHandler } from '@/lib/backStack'
import { applyDisplayRegexRules } from '@/lib/displayPipeline'
import { cn, formatBytes, formatTime } from '@/lib/utils'
import { MarkdownRenderer } from './MarkdownRenderer'

interface MessageItemProps {
  conversationId: string
  message: ChatMessage
  isStreaming?: boolean
  searchMatch?: 'active' | 'match' | null
  messagesFromEnd?: number
  convRegexRules?: RegexRule[]
  parentConversationId?: string | null
}

const ToolCallPill: React.FC<{ tool: ToolCallRecord }> = ({ tool }) => {
  const [expanded, setExpanded] = useState(false)

  const sourceLabel =
    tool.source === 'mcp'
      ? tool.serverName || 'MCP'
      : tool.source === 'search'
        ? '联网搜索'
        : tool.source === 'kb'
          ? '知识库'
          : 'Agent'

  return (
    <div className="rounded-lg border border-zinc-200 dark:border-white/[0.08] bg-zinc-50/90 dark:bg-white/[0.03] text-xs overflow-hidden">
      <button
        type="button"
        onClick={() => setExpanded((v) => !v)}
        className="flex w-full items-center justify-between gap-2 px-2.5 py-1.5 text-left hover:bg-zinc-100/80 dark:hover:bg-white/[0.04] transition-colors"
      >
        <div className="flex items-center gap-2 min-w-0">
          {tool.status === 'running' ? (
            <Loader2 className="h-3.5 w-3.5 flex-shrink-0 animate-spin text-teal-600 dark:text-teal-400" />
          ) : tool.status === 'success' ? (
            <Check className="h-3.5 w-3.5 flex-shrink-0 text-emerald-500" />
          ) : (
            <AlertCircle className="h-3.5 w-3.5 flex-shrink-0 text-red-500" />
          )}
          <Wrench className="h-3 w-3 flex-shrink-0 text-zinc-400" />
          <span className="font-mono font-medium text-zinc-800 dark:text-zinc-200 truncate">
            {tool.name}
          </span>
          <span className="rounded bg-zinc-200/70 dark:bg-white/10 px-1.5 py-0.5 text-[10px] text-zinc-600 dark:text-zinc-300">
            {sourceLabel}
          </span>
        </div>

        <div className="flex items-center gap-1.5 flex-shrink-0 text-[11px] text-zinc-400">
          {typeof tool.durationMs === 'number' && <span>{tool.durationMs}ms</span>}
          <ChevronDown
            className={cn('h-3.5 w-3.5 transition-transform', expanded && 'rotate-180')}
          />
        </div>
      </button>

      {expanded && (
        <div className="border-t border-zinc-200/80 dark:border-white/[0.06] p-2.5 space-y-2 bg-white/70 dark:bg-black/20">
          <div>
            <div className="text-[10px] font-medium uppercase tracking-wider text-zinc-400 mb-1">
              参数 Args
            </div>
            <pre className="overflow-x-auto rounded bg-zinc-100 dark:bg-zinc-900/90 p-2 font-mono text-[11px] text-zinc-700 dark:text-zinc-300">
              {JSON.stringify(tool.args ?? {}, null, 2)}
            </pre>
          </div>
          {tool.result !== undefined && (
            <div>
              <div className="text-[10px] font-medium uppercase tracking-wider text-zinc-400 mb-1">
                结果 Result
              </div>
              <pre className="max-h-52 overflow-auto rounded bg-zinc-100 dark:bg-zinc-900/90 p-2 font-mono text-[11px] text-zinc-700 dark:text-zinc-300 whitespace-pre-wrap">
                {tool.result}
              </pre>
            </div>
          )}
        </div>
      )}
    </div>
  )
}

const MessageItemInner: React.FC<MessageItemProps> = ({
  conversationId,
  message,
  isStreaming = false,
  searchMatch = null,
  messagesFromEnd = 0,
  convRegexRules: convRegexRulesProp,
  parentConversationId: parentConversationIdProp
}) => {
  const providers = useAppStore((s) => s.providers)
  const globalRegexRules = useAppStore((s) => s.settings.regexRules)
  const maxInlineCardDepth = useAppStore((s) => s.settings.maxInlineCardDepth ?? 10)
  const storeConvRegexRules = useAppStore((s) =>
    convRegexRulesProp !== undefined
      ? undefined
      : s.conversations.find((c) => c.id === conversationId)?.settings.regexRules
  )
  const storeParentConversationId = useAppStore((s) =>
    parentConversationIdProp !== undefined
      ? undefined
      : s.conversations.find((c) => c.id === conversationId)?.parentConversationId
  )
  const convRegexRules = convRegexRulesProp !== undefined ? convRegexRulesProp : storeConvRegexRules
  const parentConversationId =
    parentConversationIdProp !== undefined
      ? (parentConversationIdProp ?? undefined)
      : storeParentConversationId
  const setQuotedText = useAppStore((s) => s.setQuotedText)
  const regenerateMessage = useAppStore((s) => s.regenerateMessage)
  const editAndResendMessage = useAppStore((s) => s.editAndResendMessage)
  const switchMessageVariant = useAppStore((s) => s.switchMessageVariant)
  const deleteMessage = useAppStore((s) => s.deleteMessage)
  const upsertMemory = useAppStore((s) => s.upsertMemory)
  const openSubagentModal = useAppStore((s) => s.openSubagentModal)
  const handoffSubagentToParent = useAppStore((s) => s.handoffSubagentToParent)

  const [copied, setCopied] = useState(false)
  const [savedMemory, setSavedMemory] = useState(false)
  const [reasoningOpen, setReasoningOpen] = useState(true)
  const [showRawView, setShowRawView] = useState(false)
  const [editing, setEditing] = useState(false)
  const [editValue, setEditValue] = useState(message.content)
  const [modelPickerOpen, setModelPickerOpen] = useState(false)
  const [previewImage, setPreviewImage] = useState<string | null>(null)
  const [expandedKBKey, setExpandedKBKey] = useState<string | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)

  const modelMenuRef = useRef<HTMLDivElement>(null)
  const copyTimerRef = useRef<number | null>(null)
  const savedMemTimerRef = useRef<number | null>(null)

  useEffect(() => {
    setEditValue(message.content)
  }, [message.content])

  useEffect(() => {
    const onDocClick = (e: MouseEvent) => {
      if (modelMenuRef.current && !modelMenuRef.current.contains(e.target as Node)) {
        setModelPickerOpen(false)
      }
    }
    document.addEventListener('mousedown', onDocClick)
    return () => {
      document.removeEventListener('mousedown', onDocClick)
      if (copyTimerRef.current !== null) clearTimeout(copyTimerRef.current)
      if (savedMemTimerRef.current !== null) clearTimeout(savedMemTimerRef.current)
    }
  }, [])

  useEffect(() => {
    if (!previewImage) return
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setPreviewImage(null)
    }
    const removeBack = pushBackHandler(() => {
      setPreviewImage(null)
      return true
    })
    window.addEventListener('keydown', onKeyDown)
    return () => {
      removeBack()
      window.removeEventListener('keydown', onKeyDown)
    }
  }, [previewImage])

  const isUser = message.role === 'user'
  const variantsCount = message.variants?.length ?? 0
  const activeVariantIdx = message.activeVariantIndex ?? Math.max(0, variantsCount - 1)

  const displayTransformed = useMemo(() => {
    if (isUser || !message.content) return { output: message.content, matched: false }
    const combined = [...(globalRegexRules ?? []), ...(convRegexRules ?? [])]
    return applyDisplayRegexRules(message.content, combined)
  }, [isUser, message.content, globalRegexRules, convRegexRules])

  const renderedContent = showRawView ? message.content : displayTransformed.output

  const providerName = useMemo(
    () => providers.find((p) => p.id === message.providerId)?.name,
    [providers, message.providerId]
  )
  const modelLabel = message.modelId || ''

  const enabledModels = useMemo(
    () =>
      providers
        .filter((p) => p.enabled && p.models.length > 0)
        .flatMap((p) => p.models.map((m) => ({ provider: p, model: m }))),
    [providers]
  )

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(message.content)
      setCopied(true)
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current)
      copyTimerRef.current = window.setTimeout(() => setCopied(false), 1800)
    } catch {
      // ignore clipboard error
    }
  }

  const handleSaveToMemory = async () => {
    const clean = message.content.trim()
    if (!clean) return
    const now = Date.now()
    const firstLine = clean.split(/\r?\n/)[0].replace(/[#>*`]/g, '').trim()
    setActionError(null)
    try {
      await upsertMemory({
        id: `${now}-${Math.random().toString(36).slice(2, 8)}`,
        title: (firstLine || (isUser ? '用户记忆' : '助手结论')).slice(0, 32),
        content: clean.slice(0, 1500),
        category: 'fact',
        enabled: true,
        pinned: false,
        sourceConversationId: conversationId,
        createdAt: now,
        updatedAt: now
      })
      setSavedMemory(true)
      if (savedMemTimerRef.current !== null) clearTimeout(savedMemTimerRef.current)
      savedMemTimerRef.current = window.setTimeout(() => setSavedMemory(false), 1800)
    } catch (err) {
      setActionError(err instanceof Error ? err.message : '存入记忆失败')
    }
  }

  const handleOpenUrl = (url: string) => {
    if (/^https?:\/\//i.test(url)) {
      void getBridge().openExternal(url).catch(() => {})
    }
  }

  const handleSaveEdit = async () => {
    const trimmed = editValue.trim()
    if (!trimmed) return
    if (
      messagesFromEnd > 0 &&
      !window.confirm(`保存并重发将会截断此消息之后的 ${messagesFromEnd} 条回复记录，确定继续吗？`)
    ) {
      return
    }
    setActionError(null)
    try {
      await editAndResendMessage(conversationId, message.id, trimmed)
      setEditing(false)
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err))
    }
  }

  const handleDelete = () => {
    if (!window.confirm('确定删除这条消息吗？删除后无法恢复。')) return
    setActionError(null)
    void deleteMessage(conversationId, message.id).catch((err) => {
      setActionError(err instanceof Error ? err.message : '删除消息失败')
    })
  }

  const handleRegenerate = async (overrideModel?: { providerId: string; modelId: string }) => {
    setActionError(null)
    try {
      await regenerateMessage(conversationId, message.id, overrideModel)
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err))
    }
  }

  const expandedKB = useMemo(() => {
    if (!expandedKBKey || !message.kbCitations) return null
    return (
      message.kbCitations.find((kb, idx) => `${kb.kbId}-${kb.docName}-${idx}` === expandedKBKey) ??
      null
    )
  }, [expandedKBKey, message.kbCitations])

  if (isUser) {
    return (
      <div
        data-msg-id={message.id}
        className={cn(
          'chatone-msg-in group flex flex-col items-end gap-1.5 rounded-2xl transition-shadow',
          searchMatch === 'active' && 'ring-2 ring-amber-400/90 ring-offset-2 ring-offset-[var(--bg-app)] p-1',
          searchMatch === 'match' && 'ring-1 ring-amber-400/45 p-1'
        )}
      >
        <div className="flex max-w-[85%] items-start gap-2.5 flex-row-reverse">
          <div className="mt-0.5 flex h-7 w-7 flex-shrink-0 items-center justify-center rounded-full bg-[var(--bg-muted)] border border-[var(--border-subtle)] text-[var(--text-secondary)]">
            <User className="h-3.5 w-3.5" />
          </div>

          <div className="flex flex-col items-end gap-2 min-w-0">
            {/* Attachments */}
            {message.attachments && message.attachments.length > 0 && (
              <div className="flex flex-wrap justify-end gap-2">
                {message.attachments.map((att) =>
                  att.type === 'image' && att.dataUrl ? (
                    <button
                      key={att.id}
                      type="button"
                      onClick={() => setPreviewImage(att.dataUrl!)}
                      className="overflow-hidden rounded-xl border border-zinc-200 dark:border-white/10 shadow-xs hover:opacity-90 transition-opacity"
                    >
                      <img
                        src={att.dataUrl}
                        alt={att.name}
                        className="max-h-44 max-w-[240px] object-cover"
                      />
                    </button>
                  ) : (
                    <div
                      key={att.id}
                      className="flex items-center gap-1.5 rounded-lg border border-zinc-200 dark:border-white/10 bg-zinc-100 dark:bg-zinc-800 px-2.5 py-1.5 text-xs text-zinc-700 dark:text-zinc-200"
                    >
                      <FileText className="h-3.5 w-3.5 text-teal-600 dark:text-teal-400 flex-shrink-0" />
                      <span className="max-w-[180px] truncate font-medium">{att.name}</span>
                      <span className="text-[10px] text-zinc-400">{formatBytes(att.size)}</span>
                    </div>
                  )
                )}
              </div>
            )}

            {/* User Bubble or Inline Editor */}
            {editing ? (
              <div className="w-[min(440px,100%)] min-w-0 rounded-2xl border border-teal-600/60 bg-[var(--bg-surface)] p-3 shadow-sm space-y-2">
                <textarea
                  autoFocus
                  rows={4}
                  value={editValue}
                  onChange={(e) => setEditValue(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.nativeEvent.isComposing || e.keyCode === 229) return
                    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
                      e.preventDefault()
                      void handleSaveEdit()
                    }
                    if (e.key === 'Escape') {
                      e.preventDefault()
                      setEditing(false)
                      setActionError(null)
                      setEditValue(message.content)
                    }
                  }}
                  className="w-full resize-y bg-transparent text-sm text-[var(--text-primary)] outline-none"
                />
                {actionError && (
                  <div className="rounded-lg bg-red-50 dark:bg-red-500/10 px-2.5 py-1.5 text-xs text-red-600 dark:text-red-300">
                    {actionError}
                  </div>
                )}
                <div className="flex items-center justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      setEditing(false)
                      setActionError(null)
                      setEditValue(message.content)
                    }}
                    className="rounded-lg px-2.5 py-1 text-xs text-stone-600 hover:bg-stone-100 dark:text-zinc-300 dark:hover:bg-zinc-800"
                  >
                    取消
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleSaveEdit()}
                    className="chatone-btn-primary rounded-lg px-3 py-1 text-xs font-medium"
                  >
                    保存并重发
                  </button>
                </div>
              </div>
            ) : (
              <div className="chatone-msg-user chatone-msg-user-default rounded-2xl rounded-tr-sm px-4 py-2.5 text-[14px] leading-relaxed whitespace-pre-wrap break-words">
                {message.content}
              </div>
            )}
          </div>
        </div>

        {/* User Hover Actions */}
        {!editing && (
          <div className="chatone-msg-actions mr-9 flex flex-wrap items-center justify-end gap-1 opacity-40 group-hover:opacity-100 focus-within:opacity-100 transition-opacity">
            <span className="mr-1 text-[11px] text-zinc-400">{formatTime(message.createdAt)}</span>
            <button
              type="button"
              onClick={() => void handleCopy()}
              title="复制"
              className="rounded-md p-1 text-zinc-400 hover:bg-zinc-100 hover:text-zinc-700 dark:hover:bg-white/[0.06] dark:hover:text-zinc-200"
            >
              {copied ? (
                <Check className="h-3.5 w-3.5 text-emerald-500" />
              ) : (
                <Copy className="h-3.5 w-3.5" />
              )}
            </button>
            <button
              type="button"
              onClick={() => setQuotedText(message.content, conversationId)}
              title="引用到输入框"
              className="rounded-md p-1 text-zinc-400 hover:bg-zinc-100 hover:text-zinc-700 dark:hover:bg-white/[0.06] dark:hover:text-zinc-200"
            >
              <Quote className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onClick={() => {
                setActionError(null)
                setEditing(true)
              }}
              title="编辑并重发"
              className="rounded-md p-1 text-zinc-400 hover:bg-zinc-100 hover:text-zinc-700 dark:hover:bg-white/[0.06] dark:hover:text-zinc-200"
            >
              <Pencil className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onClick={() => void handleSaveToMemory()}
              title="存入全局共享记忆"
              className="rounded-md p-1 text-zinc-400 hover:bg-zinc-100 hover:text-teal-700 dark:hover:bg-white/[0.06] dark:hover:text-teal-300"
            >
              {savedMemory ? (
                <Check className="h-3.5 w-3.5 text-emerald-500" />
              ) : (
                <BookmarkPlus className="h-3.5 w-3.5" />
              )}
            </button>
            <button
              type="button"
              onClick={() =>
                openSubagentModal(
                  parentConversationId || conversationId,
                  message.id
                )
              }
              title="从此处分叉隔离支线 / 子 Agent"
              className="rounded-md p-1 text-zinc-400 hover:bg-zinc-100 hover:text-teal-700 dark:hover:bg-white/[0.06] dark:hover:text-teal-300"
            >
              <GitBranch className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onClick={handleDelete}
              title="删除消息"
              className="rounded-md p-1 text-zinc-400 hover:bg-red-50 hover:text-red-600 dark:hover:bg-red-500/15 dark:hover:text-red-400"
            >
              <Trash2 className="h-3.5 w-3.5" />
            </button>
          </div>
        )}

        {previewImage && (
          <div
            className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-6"
            onClick={() => setPreviewImage(null)}
          >
            <button
              type="button"
              onClick={() => setPreviewImage(null)}
              className="absolute right-5 top-5 rounded-full bg-white/10 p-2 text-white hover:bg-white/20"
            >
              <X className="h-5 w-5" />
            </button>
            <img
              src={previewImage}
              alt="preview"
              onClick={(e) => e.stopPropagation()}
              className="max-h-full max-w-full rounded-xl object-contain"
            />
          </div>
        )}
      </div>
    )
  }

  return (
    <div
      data-msg-id={message.id}
      className={cn(
        'chatone-msg-in group flex items-start gap-3 rounded-2xl transition-shadow',
        searchMatch === 'active' && 'ring-2 ring-amber-400/90 ring-offset-2 ring-offset-[var(--bg-app)] p-1.5',
        searchMatch === 'match' && 'ring-1 ring-amber-400/45 p-1.5'
      )}
    >
      <div className="chatone-accent-pill mt-0.5 flex h-7 w-7 flex-shrink-0 items-center justify-center rounded-xl border">
        <Bot className="h-4 w-4" />
      </div>

      <div className="chatone-msg-assistant min-w-0 flex-1 space-y-2.5">
        {/* Assistant Header Meta */}
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-[var(--text-secondary)]">
          <span className="min-w-0 truncate font-semibold text-[var(--text-primary)]">
            {modelLabel || 'Assistant'}
          </span>
          {providerName && (
            <span className="shrink-0 whitespace-nowrap rounded-full bg-[var(--bg-muted)] px-2 py-0.5 text-[10px] font-medium">
              {providerName}
            </span>
          )}
          <span className="shrink-0 whitespace-nowrap text-[11px] text-[var(--text-muted)]">{formatTime(message.createdAt)}</span>
          {!isStreaming && (message.firstTokenMs !== undefined || message.durationMs !== undefined) && (
            <span
              className="shrink-0 whitespace-nowrap rounded-full bg-[var(--bg-muted)]/75 px-1.5 py-0.5 font-mono text-[10px] text-[var(--text-muted)]"
              title="首字延迟 (TTFT) / 总生成耗时"
            >
              {message.firstTokenMs !== undefined
                ? `TTFT ${message.firstTokenMs >= 1000 ? `${(message.firstTokenMs / 1000).toFixed(1)}s` : `${Math.round(message.firstTokenMs)}ms`}`
                : ''}
              {message.firstTokenMs !== undefined && message.durationMs !== undefined ? ' · ' : ''}
              {message.durationMs !== undefined ? `${(message.durationMs / 1000).toFixed(1)}s` : ''}
            </span>
          )}
          {isStreaming && (
            <span className="inline-flex shrink-0 whitespace-nowrap items-center gap-1 text-[11px] text-teal-600 dark:text-teal-400">
              <Loader2 className="h-3 w-3 animate-spin" />
              <span>生成中...</span>
            </span>
          )}
        </div>

        {/* Collapsible Thinking / Reasoning Card */}
        {message.reasoning && (
          <div className="rounded-xl border border-[var(--border-subtle)] border-l-2 border-l-teal-600/70 dark:border-l-teal-400/70 bg-[var(--bg-surface)]/80 overflow-hidden">
            <button
              type="button"
              onClick={() => setReasoningOpen((v) => !v)}
              className="flex w-full items-center justify-between px-3 py-2 text-xs text-[var(--text-secondary)] hover:bg-stone-900/[0.03] dark:hover:bg-white/[0.03] transition-colors"
            >
              <div className="flex items-center gap-2">
                <Brain className="h-3.5 w-3.5 text-teal-600 dark:text-teal-400" />
                <span className="font-medium">
                  {isStreaming && !message.content
                    ? '深度思考中...'
                    : message.reasoningDurationMs
                      ? `已深度思考 (${(message.reasoningDurationMs / 1000).toFixed(1)}s)`
                      : '思考过程'}
                </span>
              </div>
              <ChevronDown
                className={cn('h-3.5 w-3.5 transition-transform', reasoningOpen && 'rotate-180')}
              />
            </button>
            {reasoningOpen && (
              <div className="border-t border-[var(--border-subtle)] px-3 py-2.5 text-xs leading-relaxed text-[var(--text-secondary)] whitespace-pre-wrap font-mono bg-[var(--bg-muted)]/40">
                {message.reasoning}
              </div>
            )}
          </div>
        )}

        {/* Tool Calls */}
        {message.toolCalls && message.toolCalls.length > 0 && (
          <div className="space-y-1.5">
            {message.toolCalls.map((tool) => (
              <ToolCallPill key={tool.id} tool={tool} />
            ))}
          </div>
        )}

        {/* Main Content */}
        {message.content ? (
          <MarkdownRenderer
            content={renderedContent}
            streaming={isStreaming}
            disableInlineHtml={showRawView}
            conversationId={conversationId}
            collapseInlineCards={
              !isStreaming && maxInlineCardDepth > 0 && messagesFromEnd >= maxInlineCardDepth
            }
          />
        ) : isStreaming && !message.reasoning ? (
          <div className="flex items-center gap-1.5 py-2 text-xs text-zinc-400">
            <span className="h-1.5 w-1.5 rounded-full animate-bounce [animation-delay:-0.3s]" style={{ backgroundColor: 'var(--accent)' }} />
            <span className="h-1.5 w-1.5 rounded-full animate-bounce [animation-delay:-0.15s]" style={{ backgroundColor: 'var(--accent)' }} />
            <span className="h-1.5 w-1.5 rounded-full animate-bounce" style={{ backgroundColor: 'var(--accent)' }} />
          </div>
        ) : null}

        {/* Search Citations */}
        {message.searchCitations && message.searchCitations.length > 0 && (
          <div className="pt-1 space-y-1.5">
            <div className="flex items-center gap-1.5 text-[11px] font-medium text-zinc-500 dark:text-zinc-400">
              <Globe className="h-3 w-3 text-sky-500" />
              <span>联网参考来源 ({message.searchCitations.length})</span>
            </div>
            <div className="flex flex-wrap gap-1.5">
              {message.searchCitations.map((cite, idx) => (
                <button
                  key={`${cite.url}-${idx}`}
                  type="button"
                  onClick={() => handleOpenUrl(cite.url)}
                  title={cite.snippet || cite.url}
                  className="inline-flex max-w-[260px] items-center gap-1.5 rounded-full border border-zinc-200 dark:border-white/10 bg-zinc-50 hover:bg-zinc-100 dark:bg-white/[0.04] dark:hover:bg-white/[0.08] px-2.5 py-1 text-[11px] text-zinc-700 dark:text-zinc-300 transition-colors"
                >
                  <span className="flex h-4 w-4 flex-shrink-0 items-center justify-center rounded-full bg-sky-500/15 text-[10px] font-semibold text-sky-600 dark:text-sky-300">
                    {idx + 1}
                  </span>
                  <span className="truncate">{cite.title || cite.url}</span>
                  <ExternalLink className="h-2.5 w-2.5 flex-shrink-0 opacity-60" />
                </button>
              ))}
            </div>
          </div>
        )}

        {/* KB Citations */}
        {message.kbCitations && message.kbCitations.length > 0 && (
          <div className="pt-1 space-y-1.5">
            <div className="flex items-center gap-1.5 text-[11px] font-medium text-zinc-500 dark:text-zinc-400">
              <BookOpen className="h-3 w-3 text-emerald-500" />
              <span>知识库命中片段 ({message.kbCitations.length})</span>
            </div>
            <div className="flex flex-wrap gap-1.5">
              {message.kbCitations.map((kb, idx) => {
                const kbKey = `${kb.kbId}-${kb.docName}-${idx}`
                const isSelected = expandedKBKey === kbKey
                return (
                  <button
                    key={kbKey}
                    type="button"
                    onClick={() => setExpandedKBKey(isSelected ? null : kbKey)}
                    className={cn(
                      'inline-flex max-w-[280px] items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] transition-colors',
                      isSelected
                        ? 'border-emerald-400 bg-emerald-50 text-emerald-800 dark:border-emerald-500/50 dark:bg-emerald-500/15 dark:text-emerald-200'
                        : 'border-zinc-200 dark:border-white/10 bg-zinc-50 hover:bg-zinc-100 dark:bg-white/[0.04] dark:hover:bg-white/[0.08] text-zinc-700 dark:text-zinc-300'
                    )}
                  >
                    <span className="truncate font-medium">{kb.kbName}</span>
                    <span className="text-zinc-400">/</span>
                    <span className="truncate">{kb.docName}</span>
                    <span className="text-[10px] text-emerald-600 dark:text-emerald-400">
                      {(kb.score * 100).toFixed(0)}%
                    </span>
                  </button>
                )
              })}
            </div>
            {expandedKB && (
              <div className="rounded-lg border border-emerald-200 dark:border-emerald-500/30 bg-emerald-50/50 dark:bg-emerald-500/10 p-2.5 text-xs text-zinc-700 dark:text-zinc-300 whitespace-pre-wrap">
                <div className="mb-1 flex items-center justify-between text-[11px] font-medium text-emerald-700 dark:text-emerald-300">
                  <span>
                    {expandedKB.kbName} · {expandedKB.docName}
                  </span>
                  <button
                    type="button"
                    onClick={() => setExpandedKBKey(null)}
                    className="hover:opacity-75"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                </div>
                {expandedKB.content}
              </div>
            )}
          </div>
        )}

        {/* Error Banner */}
        {(message.error || actionError) && (
          <div className="flex items-start gap-2 rounded-xl border border-red-200 dark:border-red-500/30 bg-red-50/90 dark:bg-red-500/10 px-3 py-2 text-xs text-red-700 dark:text-red-300">
            <AlertCircle className="h-4 w-4 flex-shrink-0 mt-0.5" />
            <span className="break-all">{actionError || message.error}</span>
          </div>
        )}

        {/* Bottom Footer: Variant Switcher + Hover Actions */}
        {!isStreaming && (
          <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
            <div className="chatone-msg-actions flex flex-wrap items-center gap-1 opacity-45 group-hover:opacity-100 focus-within:opacity-100 transition-opacity">
              <button
                type="button"
                onClick={() => void handleCopy()}
                title="复制回复"
                className="flex shrink-0 whitespace-nowrap items-center gap-1 rounded-md px-1.5 py-1 text-xs text-zinc-500 hover:bg-zinc-100 hover:text-zinc-800 dark:text-zinc-400 dark:hover:bg-white/[0.06] dark:hover:text-zinc-200"
              >
                {copied ? (
                  <Check className="h-3.5 w-3.5 shrink-0 text-emerald-500" />
                ) : (
                  <Copy className="h-3.5 w-3.5 shrink-0" />
                )}
                <span className="text-[11px]">{copied ? '已复制' : '复制'}</span>
              </button>

              <button
                type="button"
                onClick={() => setQuotedText(message.content, conversationId)}
                title="引用到输入框"
                className="flex shrink-0 whitespace-nowrap items-center gap-1 rounded-md px-1.5 py-1 text-xs text-zinc-500 hover:bg-zinc-100 hover:text-zinc-800 dark:text-zinc-400 dark:hover:bg-white/[0.06] dark:hover:text-zinc-200"
              >
                <Quote className="h-3.5 w-3.5 shrink-0" />
                <span className="text-[11px]">引用</span>
              </button>

              <button
                type="button"
                onClick={() => void handleRegenerate()}
                title="重新生成"
                className="flex shrink-0 whitespace-nowrap items-center gap-1 rounded-md px-1.5 py-1 text-xs text-zinc-500 hover:bg-zinc-100 hover:text-zinc-800 dark:text-zinc-400 dark:hover:bg-white/[0.06] dark:hover:text-zinc-200"
              >
                <RefreshCw className="h-3.5 w-3.5 shrink-0" />
                <span className="text-[11px]">重试</span>
              </button>

              {/* Switch Model & Regenerate */}
              <div className="relative" ref={modelMenuRef}>
                <button
                  type="button"
                  onClick={() => setModelPickerOpen((v) => !v)}
                  title="切换模型重新生成"
                  className="flex shrink-0 whitespace-nowrap items-center gap-1 rounded-md px-1.5 py-1 text-xs text-zinc-500 hover:bg-zinc-100 hover:text-zinc-800 dark:text-zinc-400 dark:hover:bg-white/[0.06] dark:hover:text-zinc-200"
                >
                  <Sparkles className="h-3.5 w-3.5 shrink-0" />
                  <span className="text-[11px]">换模型重试</span>
                </button>

                {modelPickerOpen && (
                  <div className="absolute left-0 bottom-8 z-40 w-64 max-h-64 overflow-y-auto rounded-xl border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 shadow-xl p-1">
                    <div className="px-2.5 py-1 text-[10px] font-medium text-zinc-400">
                      选择模型重新生成
                    </div>
                    {enabledModels.length === 0 ? (
                      <div className="px-3 py-2 text-xs text-zinc-400">暂无可用模型</div>
                    ) : (
                      enabledModels.map(({ provider, model }) => (
                        <button
                          key={`${provider.id}:${model.id}`}
                          type="button"
                          onClick={() => {
                            setModelPickerOpen(false)
                            void handleRegenerate({
                              providerId: provider.id,
                              modelId: model.id
                            })
                          }}
                          className="flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs hover:bg-zinc-100 dark:hover:bg-zinc-800"
                        >
                          <span className="truncate font-medium text-zinc-800 dark:text-zinc-100">
                            {model.name}
                          </span>
                          <span className="flex-shrink-0 text-[10px] text-zinc-400">
                            {provider.name}
                          </span>
                        </button>
                      ))
                    )}
                  </div>
                )}
              </div>

              <button
                type="button"
                onClick={handleDelete}
                title="删除消息"
                className="shrink-0 rounded-md p-1 text-zinc-400 hover:bg-red-50 hover:text-red-600 dark:hover:bg-red-500/15 dark:hover:text-red-400"
              >
                <Trash2 className="h-3.5 w-3.5" />
              </button>

              <button
                type="button"
                onClick={() => void handleSaveToMemory()}
                title="存入全局共享记忆"
                className="flex shrink-0 whitespace-nowrap items-center gap-1 rounded-md px-1.5 py-1 text-xs text-zinc-500 hover:bg-zinc-100 hover:text-teal-700 dark:text-zinc-400 dark:hover:bg-white/[0.06] dark:hover:text-teal-300"
              >
                {savedMemory ? (
                  <Check className="h-3.5 w-3.5 shrink-0 text-emerald-500" />
                ) : (
                  <BookmarkPlus className="h-3.5 w-3.5 shrink-0" />
                )}
                <span className="text-[11px]">{savedMemory ? '已存记忆' : '存记忆'}</span>
              </button>

              <button
                type="button"
                onClick={() =>
                  openSubagentModal(
                    parentConversationId || conversationId,
                    message.id
                  )
                }
                title="从此处分叉隔离支线 / 子 Agent"
                className="flex shrink-0 whitespace-nowrap items-center gap-1 rounded-md px-1.5 py-1 text-xs text-zinc-500 hover:bg-zinc-100 hover:text-teal-700 dark:text-zinc-400 dark:hover:bg-white/[0.06] dark:hover:text-teal-300"
              >
                <GitBranch className="h-3.5 w-3.5 shrink-0" />
                <span className="text-[11px]">分叉子Agent</span>
              </button>

              {parentConversationId && (
                <button
                  type="button"
                  onClick={() =>
                    void handoffSubagentToParent({
                      subagentId: conversationId,
                      mode: 'raw',
                      customContent: message.content,
                      alsoSaveMemory: false
                    }).catch((err) => {
                      setActionError(err instanceof Error ? err.message : '回传主对话失败')
                    })
                  }
                  title="将此条回答直接回传给主对话"
                  className="flex shrink-0 whitespace-nowrap items-center gap-1 rounded-md px-1.5 py-1 text-xs text-teal-700 hover:bg-teal-50 dark:text-teal-300 dark:hover:bg-teal-500/15"
                >
                  <CornerUpLeft className="h-3.5 w-3.5 shrink-0" />
                  <span className="text-[11px]">回传主对话</span>
                </button>
              )}

              {displayTransformed.matched && (
                <button
                  type="button"
                  onClick={() => setShowRawView((v) => !v)}
                  title={showRawView ? '切换为正则美化视图' : '查看模型原始输出文本'}
                  className={cn(
                    'flex shrink-0 whitespace-nowrap items-center gap-1 rounded-md px-1.5 py-1 text-[11px] transition-colors',
                    showRawView
                      ? 'bg-teal-50 text-teal-700 dark:bg-teal-500/15 dark:text-teal-300'
                      : 'text-zinc-500 hover:bg-zinc-100 hover:text-zinc-800 dark:text-zinc-400 dark:hover:bg-white/[0.06]'
                  )}
                >
                  {showRawView ? <Eye className="h-3 w-3 shrink-0" /> : <Code2 className="h-3 w-3 shrink-0" />}
                  <span>{showRawView ? '美化视图' : '原文'}</span>
                </button>
              )}
            </div>

            {/* Branch Variant Switcher */}
            {variantsCount > 1 && (
              <div className="inline-flex items-center gap-1 rounded-lg border border-zinc-200 dark:border-white/10 bg-zinc-50 dark:bg-white/[0.04] px-1.5 py-0.5 text-[11px] text-zinc-600 dark:text-zinc-300">
                <button
                  type="button"
                  disabled={activeVariantIdx <= 0}
                  onClick={() =>
                    void switchMessageVariant(conversationId, message.id, activeVariantIdx - 1).catch(
                      (err) => setActionError(err instanceof Error ? err.message : '切换版本失败')
                    )
                  }
                  className="p-0.5 hover:text-zinc-900 dark:hover:text-white disabled:opacity-30"
                  title="上一版本"
                >
                  <ChevronLeft className="h-3.5 w-3.5" />
                </button>
                <span className="tabular-nums font-medium px-0.5">
                  {activeVariantIdx + 1} / {variantsCount}
                </span>
                <button
                  type="button"
                  disabled={activeVariantIdx >= variantsCount - 1}
                  onClick={() =>
                    void switchMessageVariant(conversationId, message.id, activeVariantIdx + 1).catch(
                      (err) => setActionError(err instanceof Error ? err.message : '切换版本失败')
                    )
                  }
                  className="p-0.5 hover:text-zinc-900 dark:hover:text-white disabled:opacity-30"
                  title="下一版本"
                >
                  <ChevronRight className="h-3.5 w-3.5" />
                </button>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  )
}

export const MessageItem = React.memo(MessageItemInner)
