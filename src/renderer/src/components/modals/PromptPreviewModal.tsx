import React, { useEffect, useMemo, useRef, useState } from 'react'
import { AlertTriangle, Check, Copy, Eye, Sparkles, X, Zap } from 'lucide-react'
import {
  assemblePromptPreview,
  detectRuntimeOsName
} from '@shared/promptAssembly'
import type { Conversation } from '@shared/types'
import { useAppStore } from '@/store/useAppStore'
import { cn } from '@/lib/utils'

interface PromptPreviewModalProps {
  conversation: Conversation
  modelId: string
  onClose: () => void
}

function formatTok(n: number): string {
  if (n >= 1000) return `${(n / 1000).toFixed(1)}k`
  return String(n)
}

export const PromptPreviewModal: React.FC<PromptPreviewModalProps> = ({
  conversation,
  modelId,
  onClose
}) => {
  const settings = useAppStore((s) => s.settings)
  const memories = useAppStore((s) => s.memories)
  const presets = useAppStore((s) => s.presets)
  const turnNote = useAppStore((s) => s.turnNoteByConv[conversation.id] ?? '')
  const [tab, setTab] = useState<'overview' | 'messages' | 'raw'>('overview')
  const [copied, setCopied] = useState(false)
  const copyTimerRef = useRef<number | null>(null)

  const assistantName = useMemo(
    () => presets.find((p) => p.id === conversation.settings.presetId)?.name,
    [presets, conversation.settings.presetId]
  )

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => {
      window.removeEventListener('keydown', onKeyDown)
      if (copyTimerRef.current !== null) clearTimeout(copyTimerRef.current)
    }
  }, [onClose])

  const preview = useMemo(
    () =>
      assemblePromptPreview({
        conversationId: conversation.id,
        messages: conversation.messages,
        settings: conversation.settings,
        globalSystemPrompt: settings.useGlobalSystemPrompt
          ? settings.globalSystemPrompt
          : '',
        enableGlobalMemory: settings.enableGlobalMemory !== false,
        memoryMaxCount: settings.memoryMaxCount,
        memoryCharBudget: settings.memoryCharBudget,
        memories,
        memoryTables: conversation.memoryTables,
        globalRegexRules: settings.regexRules,
        turnNote,
        osName: detectRuntimeOsName(),
        modelId,
        assistantName
      }),
    [
      conversation.id,
      conversation.messages,
      conversation.settings,
      conversation.memoryTables,
      settings.useGlobalSystemPrompt,
      settings.globalSystemPrompt,
      settings.enableGlobalMemory,
      settings.memoryMaxCount,
      settings.memoryCharBudget,
      settings.regexRules,
      memories,
      turnNote,
      modelId,
      assistantName
    ]
  )

  const rawPayloadText = useMemo(() => {
    const sections: string[] = []
    if (preview.combinedSystemPrompt) {
      sections.push(`=== SYSTEM ===\n${preview.combinedSystemPrompt}`)
    }
    for (const m of preview.messages) {
      const tag =
        m.source === 'trigger'
          ? `TRIGGER:${m.label || ''}`
          : m.source === 'entry'
            ? `ENTRY:${m.label || ''}`
            : m.role.toUpperCase()
      sections.push(`=== ${tag} (${m.role}) ===\n${m.content}`)
    }
    return sections.join('\n\n')
  }, [preview])

  const handleCopyAll = async () => {
    try {
      await navigator.clipboard.writeText(rawPayloadText)
      setCopied(true)
      if (copyTimerRef.current !== null) clearTimeout(copyTimerRef.current)
      copyTimerRef.current = window.setTimeout(() => setCopied(false), 1800)
    } catch {
      // ignore clipboard errors
    }
  }

  const { tokenBreakdown, memoryStats, tableStats } = preview
  const matchedTriggers = preview.triggers.filter((t) => t.matched)

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-2 sm:p-4 backdrop-blur-xs"
      onClick={onClose}
    >
      <div
        className="flex max-h-[90vh] w-full max-w-3xl flex-col overflow-hidden rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)] px-4 sm:px-5 py-3">
          <div className="flex items-center gap-2 min-w-0">
            <Eye className="h-4 w-4 shrink-0 text-teal-600 dark:text-teal-400" />
            <div className="min-w-0">
              <div className="truncate text-sm font-semibold text-[var(--text-primary)]">
                预览本轮提示词 &amp; 触发命中
              </div>
              <div className="truncate text-[11px] text-[var(--text-muted)]">
                零开销本地预览 · 估算总计 ~{formatTok(tokenBreakdown.total)} tokens
                {modelId ? ` · 模型 ${modelId}` : ''}
              </div>
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-1.5">
            <button
              type="button"
              onClick={() => void handleCopyAll()}
              className="inline-flex items-center gap-1 rounded-lg border border-[var(--border-subtle)] px-2.5 py-1 text-[11px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-muted)]"
            >
              {copied ? (
                <Check className="h-3.5 w-3.5 text-emerald-500" />
              ) : (
                <Copy className="h-3.5 w-3.5" />
              )}
              <span>{copied ? '已复制' : '复制全文'}</span>
            </button>
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg p-1.5 text-zinc-400 hover:bg-zinc-100 hover:text-zinc-700 dark:hover:bg-white/[0.08] dark:hover:text-zinc-200"
              title="关闭"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Token Summary Strip */}
        <div className="flex flex-wrap items-center gap-2 border-b border-[var(--border-subtle)] bg-[var(--bg-muted)]/35 px-5 py-2.5 text-[11px]">
          <span className="rounded-full bg-[var(--bg-surface)] px-2.5 py-0.5 border border-[var(--border-subtle)]">
            系统/条目 <strong className="font-mono">{formatTok(tokenBreakdown.sysTokens)}</strong>
          </span>
          <span className="rounded-full bg-[var(--bg-surface)] px-2.5 py-0.5 border border-[var(--border-subtle)]">
            记忆 <strong className="font-mono">{formatTok(tokenBreakdown.memTokens)}</strong>
            <span className="ml-1 text-[var(--text-muted)]">
              ({memoryStats.totalInjected}/{memoryStats.totalEnabled})
            </span>
          </span>
          {(tokenBreakdown.tableTokens > 0 || tableStats.totalRows > 0) && (
            <span className="rounded-full bg-[var(--bg-surface)] px-2.5 py-0.5 border border-[var(--border-subtle)]">
              表格 <strong className="font-mono">{formatTok(tokenBreakdown.tableTokens)}</strong>
              <span className="ml-1 text-[var(--text-muted)]">
                ({tableStats.injectedRowCount}/{tableStats.totalRows})
              </span>
            </span>
          )}
          <span className="rounded-full bg-[var(--bg-surface)] px-2.5 py-0.5 border border-[var(--border-subtle)]">
            触发 <strong className="font-mono">{formatTok(tokenBreakdown.triggerTokens)}</strong>
            <span className="ml-1 text-[var(--text-muted)]">({matchedTriggers.length})</span>
          </span>
          <span className="rounded-full bg-[var(--bg-surface)] px-2.5 py-0.5 border border-[var(--border-subtle)]">
            历史 <strong className="font-mono">{formatTok(tokenBreakdown.histTokens)}</strong>
          </span>
          {tokenBreakdown.attachmentTokens > 0 && (
            <span className="rounded-full bg-[var(--bg-surface)] px-2.5 py-0.5 border border-[var(--border-subtle)]">
              附件 <strong className="font-mono">{formatTok(tokenBreakdown.attachmentTokens)}</strong>
            </span>
          )}
          {tokenBreakdown.turnNoteTokens > 0 && (
            <span className="rounded-full bg-amber-500/15 px-2.5 py-0.5 text-amber-800 dark:text-amber-300 border border-amber-500/30">
              临时叮嘱 <strong className="font-mono">{formatTok(tokenBreakdown.turnNoteTokens)}</strong>
            </span>
          )}
        </div>

        {/* Tabs */}
        <div className="flex items-center gap-1 border-b border-[var(--border-subtle)] px-5 py-2">
          {[
            { id: 'overview', label: `构成与命中 (${preview.systemSections.length})` },
            { id: 'messages', label: `消息队列 (${preview.messages.length})` },
            { id: 'raw', label: '完整纯文本' }
          ].map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => setTab(item.id as 'overview' | 'messages' | 'raw')}
              className={cn(
                'rounded-lg px-3 py-1.5 text-xs font-medium transition-colors',
                tab === item.id
                  ? 'bg-teal-600/12 text-teal-800 dark:bg-teal-400/15 dark:text-teal-200'
                  : 'text-[var(--text-secondary)] hover:bg-[var(--bg-muted)]'
              )}
            >
              {item.label}
            </button>
          ))}
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-3.5 sm:p-5 space-y-4 text-xs">
          {(memoryStats.truncatedCount > 0 || tableStats.truncatedRowCount > 0) && (
            <div className="flex items-center gap-2 rounded-xl border border-amber-400/40 bg-amber-500/10 px-3 py-2 text-[11px] text-amber-800 dark:text-amber-300">
              <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
              <span>
                记忆与表格共享注入上限（{memoryStats.maxCount > 0 ? `${memoryStats.maxCount} 条记忆` : '条数不限'} / {memoryStats.charBudget > 0 ? `${memoryStats.charBudget} 字` : '字数不限'}，优先顺序：本对话 &gt; 记忆表 &gt; 全局）
                {memoryStats.truncatedCount > 0 ? `；已截断记忆 ${memoryStats.truncatedCount} 条` : ''}
                {tableStats.truncatedRowCount > 0 ? `；已截断表格 ${tableStats.truncatedRowCount} 行` : ''}
                。
              </span>
            </div>
          )}

          {preview.promptRegexSkippedRules.length > 0 && (
            <div className="flex items-center gap-2 rounded-xl border border-amber-400/40 bg-amber-500/10 px-3 py-2 text-[11px] text-amber-800 dark:text-amber-300">
              <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
              <span>
                以下发送层正则因耗时或安全风险已跳过：{preview.promptRegexSkippedRules.join('、')}
              </span>
            </div>
          )}

          {tab === 'overview' && (
            <>
              {/* Trigger Hit Status */}
              {preview.triggers.length > 0 && (
                <section className="space-y-2">
                  <div className="flex items-center gap-1.5 font-semibold text-[var(--text-primary)]">
                    <Zap className="h-3.5 w-3.5 text-amber-500" />
                    <span>关键词触发状态（命中 {matchedTriggers.length}/{preview.triggers.length}）</span>
                  </div>
                  <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
                    {preview.triggers.map((t) => (
                      <div
                        key={t.triggerId}
                        className={cn(
                          'flex items-center justify-between gap-2 rounded-xl border px-3 py-2',
                          t.matched
                            ? 'border-emerald-500/35 bg-emerald-500/[0.06]'
                            : 'border-[var(--border-subtle)] bg-[var(--bg-muted)]/35'
                        )}
                      >
                        <div className="flex min-w-0 items-center gap-1.5">
                          <span
                            className={cn(
                              'h-2 w-2 shrink-0 rounded-full',
                              t.matched
                                ? 'bg-emerald-500'
                                : t.excludedBy
                                  ? 'bg-amber-500'
                                  : 'bg-zinc-300 dark:bg-zinc-600'
                            )}
                          />
                          <span className="truncate font-medium text-[var(--text-primary)]">
                            {t.name}
                          </span>
                        </div>
                        <span className="shrink-0 truncate max-w-[160px] text-[10px] text-[var(--text-secondary)]">
                          {t.reason}
                        </span>
                      </div>
                    ))}
                  </div>
                </section>
              )}

              {/* System Sections */}
              <section className="space-y-2">
                <div className="flex items-center gap-1.5 font-semibold text-[var(--text-primary)]">
                  <Sparkles className="h-3.5 w-3.5 text-teal-600 dark:text-teal-400" />
                  <span>顶部 System 拼接内容</span>
                </div>
                {preview.systemSections.length === 0 ? (
                  <div className="rounded-xl border border-dashed border-[var(--border-subtle)] px-4 py-6 text-center text-[var(--text-muted)]">
                    当前没有配置系统提示词、常驻记忆或本轮临时叮嘱。
                  </div>
                ) : (
                  preview.systemSections.map((sec) => (
                    <div
                      key={sec.id}
                      className="overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-muted)]/25"
                    >
                      <div className="flex items-center justify-between border-b border-[var(--border-subtle)] bg-[var(--bg-muted)]/45 px-3 py-1.5">
                        <span className="font-medium text-[var(--text-primary)]">{sec.label}</span>
                        <span className="font-mono text-[10px] text-[var(--text-muted)]">
                          ~{formatTok(sec.tokens)} tok
                        </span>
                      </div>
                      <pre className="max-h-48 overflow-auto whitespace-pre-wrap break-words p-3 font-mono text-[11px] leading-relaxed text-[var(--text-secondary)]">
                        {sec.content}
                      </pre>
                    </div>
                  ))
                )}
              </section>
            </>
          )}

          {tab === 'messages' && (
            <div className="space-y-2">
              {preview.promptRegexAppliedCount > 0 && (
                <div className="rounded-lg bg-sky-500/10 px-3 py-1.5 text-[11px] text-sky-700 dark:text-sky-300">
                  已有 {preview.promptRegexAppliedCount} 条消息应用了发送层正则清洗（prompt / both）。
                </div>
              )}
              {preview.messages.length === 0 ? (
                <div className="rounded-xl border border-dashed border-[var(--border-subtle)] px-4 py-6 text-center text-[var(--text-muted)]">
                  暂无历史消息或深度注入条目。
                </div>
              ) : (
                preview.messages.map((m, idx) => (
                  <div
                    key={`${m.source}-${idx}`}
                    className={cn(
                      'overflow-hidden rounded-xl border',
                      m.source === 'trigger'
                        ? 'border-amber-400/40 bg-amber-500/[0.04]'
                        : m.source === 'entry'
                          ? 'border-teal-500/35 bg-teal-500/[0.04]'
                          : 'border-[var(--border-subtle)] bg-[var(--bg-muted)]/20'
                    )}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)] px-3 py-1.5 text-[11px]">
                      <div className="flex items-center gap-1.5">
                        <span className="rounded bg-[var(--bg-surface)] px-1.5 py-0.5 font-mono text-[10px] font-medium uppercase border border-[var(--border-subtle)]">
                          {m.role}
                        </span>
                        {m.source === 'trigger' && (
                          <span className="rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-medium text-amber-700 dark:text-amber-300">
                            触发注入 · {m.label}
                          </span>
                        )}
                        {m.source === 'entry' && (
                          <span className="rounded bg-teal-600/15 px-1.5 py-0.5 text-[10px] font-medium text-teal-800 dark:text-teal-300">
                            条目 · {m.label}
                          </span>
                        )}
                        {m.compacted && (
                          <span className="rounded bg-zinc-500/15 px-1.5 py-0.5 text-[10px] text-[var(--text-secondary)]">
                            旧 HTML 样式/脚本已省略
                          </span>
                        )}
                        {m.promptRegexApplied && (
                          <span className="rounded bg-sky-500/15 px-1.5 py-0.5 text-[10px] text-sky-700 dark:text-sky-300">
                            已正则清洗
                          </span>
                        )}
                      </div>
                      <span className="font-mono text-[10px] text-[var(--text-muted)]">
                        ~{formatTok(m.tokens)} tok
                      </span>
                    </div>
                    <pre className="max-h-40 overflow-auto whitespace-pre-wrap break-words p-3 font-mono text-[11px] leading-relaxed text-[var(--text-secondary)]">
                      {m.content || '（空）'}
                    </pre>
                  </div>
                ))
              )}
            </div>
          )}

          {tab === 'raw' && (
            <pre className="whitespace-pre-wrap break-words rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-muted)]/35 p-3.5 font-mono text-[11px] leading-relaxed text-[var(--text-secondary)]">
              {rawPayloadText || '（当前为空）'}
            </pre>
          )}
        </div>
      </div>
    </div>
  )
}
