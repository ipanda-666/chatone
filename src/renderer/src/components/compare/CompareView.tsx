import { useEffect, useMemo, useRef, useState } from 'react'
import {
  AlertCircle,
  Check,
  ChevronDown,
  ChevronRight,
  Columns3,
  Copy,
  MessageSquarePlus,
  Plus,
  Send,
  Sparkles,
  Square,
  Trash2
} from 'lucide-react'
import { MarkdownRenderer } from '@/components/chat/MarkdownRenderer'
import { useAppStore } from '@/store/useAppStore'
import { cn, formatTime } from '@/lib/utils'

interface SelectedModel {
  key: string
  providerId: string
  modelId: string
  label: string
}

export function CompareView() {
  const providers = useAppStore((s) => s.providers)
  const compareSessions = useAppStore((s) => s.compareSessions)
  const runComparePrompt = useAppStore((s) => s.runComparePrompt)
  const stopCompareSession = useAppStore((s) => s.stopCompareSession)
  const continueCompareInChat = useAppStore((s) => s.continueCompareInChat)

  const modelOptions = useMemo<SelectedModel[]>(() => {
    const list: SelectedModel[] = []
    for (const p of providers) {
      if (!p.enabled) continue
      for (const m of p.models) {
        if (m.capabilities?.embedding) continue
        list.push({
          key: `${p.id}::${m.id}`,
          providerId: p.id,
          modelId: m.id,
          label: `${m.name || m.id} (${p.name})`
        })
      }
    }
    return list
  }, [providers])

  const [selectedKeys, setSelectedKeys] = useState<string[]>(() =>
    modelOptions.slice(0, Math.min(3, Math.max(2, modelOptions.length))).map((m) => m.key)
  )
  const [prompt, setPrompt] = useState('')
  const [activeSessionId, setActiveSessionId] = useState<string | null>(null)
  const [expandedReasoning, setExpandedReasoning] = useState<Record<string, boolean>>({})
  const [copiedId, setCopiedId] = useState<string | null>(null)
  const [runError, setRunError] = useState<string | null>(null)
  const copyTimerRef = useRef<number | null>(null)

  useEffect(() => {
    return () => {
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current)
    }
  }, [])

  const effectiveSelectedKeys = useMemo(() => {
    const valid = selectedKeys.filter((k) => modelOptions.some((o) => o.key === k))
    if (valid.length >= 2) return valid.slice(0, 4)
    return modelOptions.slice(0, Math.min(3, modelOptions.length)).map((m) => m.key)
  }, [selectedKeys, modelOptions])

  const currentSession = useMemo(() => {
    if (compareSessions.length === 0) return null
    if (activeSessionId) {
      return compareSessions.find((s) => s.id === activeSessionId) ?? compareSessions[0]
    }
    return compareSessions[0]
  }, [compareSessions, activeSessionId])

  const isStreaming = currentSession?.targets.some((t) => t.status === 'streaming') ?? false

  const handleChangeSlot = (index: number, newKey: string) => {
    const next = [...effectiveSelectedKeys]
    next[index] = newKey
    setSelectedKeys(next)
  }

  const handleAddSlot = () => {
    if (effectiveSelectedKeys.length >= 4) return
    const unused = modelOptions.find((o) => !effectiveSelectedKeys.includes(o.key)) ?? modelOptions[0]
    if (!unused) return
    setSelectedKeys([...effectiveSelectedKeys, unused.key])
  }

  const handleRemoveSlot = (index: number) => {
    if (effectiveSelectedKeys.length <= 2) return
    setSelectedKeys(effectiveSelectedKeys.filter((_, i) => i !== index))
  }

  const handleRun = async () => {
    const trimmed = prompt.trim()
    if (!trimmed || isStreaming) return
    const targets = effectiveSelectedKeys
      .map((key) => modelOptions.find((o) => o.key === key))
      .filter((o): o is SelectedModel => Boolean(o))
      .map(({ providerId, modelId, label }) => ({ providerId, modelId, label }))

    if (targets.length < 2) return
    setRunError(null)
    setActiveSessionId(null)
    try {
      await runComparePrompt(trimmed, targets)
    } catch (err) {
      setRunError(err instanceof Error ? err.message : String(err))
    }
  }

  const handleCopy = async (id: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text)
      setCopiedId(id)
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current)
      copyTimerRef.current = window.setTimeout(
        () => setCopiedId((prev) => (prev === id ? null : prev)),
        1600
      )
    } catch {
      // ignore clipboard errors
    }
  }

  const gridColsClass =
    (currentSession?.targets.length ?? effectiveSelectedKeys.length) === 2
      ? 'grid-cols-1 @2xl:grid-cols-2'
      : (currentSession?.targets.length ?? effectiveSelectedKeys.length) === 3
        ? 'grid-cols-1 @3xl:grid-cols-3'
        : 'grid-cols-1 @lg:grid-cols-2 @4xl:grid-cols-4'

  return (
    <div className="flex h-full min-w-0 flex-col bg-[var(--bg-app)] text-[var(--text-primary)]">
      {/* Header & Model Slots */}
      <header className="shrink-0 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)]/80 px-4 py-3 backdrop-blur-md @lg:px-5 @lg:py-3.5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex min-w-0 items-center gap-2.5">
            <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-teal-600/10 text-teal-700 dark:text-teal-400">
              <Columns3 className="h-4 w-4" />
            </div>
            <div className="min-w-0">
              <h1 className="truncate text-sm font-semibold">多模型 Arena 并行对比</h1>
              <p className="truncate text-xs text-[var(--text-secondary)]">
                选择 2~4 个模型同时作答，横向对比推理与输出质量
              </p>
            </div>
          </div>

          {compareSessions.length > 1 && (
            <div className="flex max-w-full items-center gap-1.5 overflow-x-auto">
              <span className="shrink-0 whitespace-nowrap text-xs text-zinc-500">历史对比:</span>
              {compareSessions.slice(0, 6).map((sess) => {
                const active = currentSession?.id === sess.id
                return (
                  <button
                    key={sess.id}
                    type="button"
                    onClick={() => setActiveSessionId(sess.id)}
                    className={cn(
                      'max-w-36 shrink-0 truncate rounded-md border px-2 py-1 text-xs transition',
                      active
                        ? 'border-teal-600/60 bg-teal-600/10 text-teal-800 dark:bg-teal-400/15 dark:text-teal-200'
                        : 'border-[var(--border-subtle)] bg-[var(--bg-muted)] text-[var(--text-secondary)] hover:bg-[var(--bg-surface)]'
                    )}
                    title={sess.prompt}
                  >
                    {sess.prompt}
                  </button>
                )
              })}
            </div>
          )}
        </div>

        {/* Model selectors */}
        <div className="mt-3 flex flex-wrap items-center gap-2">
          {effectiveSelectedKeys.map((key, idx) => (
            <div
              key={`${idx}-${key}`}
              className="flex min-w-0 max-w-full items-center gap-1.5 rounded-lg border border-zinc-200 bg-zinc-50 px-2.5 py-1.5 dark:border-zinc-700 dark:bg-zinc-800/80"
            >
              <span className="shrink-0 text-[11px] font-medium text-zinc-400">#{idx + 1}</span>
              <select
                value={key}
                onChange={(e) => handleChangeSlot(idx, e.target.value)}
                disabled={isStreaming}
                className="min-w-0 max-w-44 bg-transparent text-xs font-medium text-zinc-800 outline-none @lg:max-w-52 dark:text-zinc-100"
              >
                {modelOptions.map((opt) => (
                  <option
                    key={opt.key}
                    value={opt.key}
                    className="bg-white text-zinc-900 dark:bg-zinc-900 dark:text-zinc-100"
                  >
                    {opt.label}
                  </option>
                ))}
              </select>
              {effectiveSelectedKeys.length > 2 && (
                <button
                  type="button"
                  onClick={() => handleRemoveSlot(idx)}
                  disabled={isStreaming}
                  className="rounded p-0.5 text-zinc-400 hover:bg-zinc-200 hover:text-zinc-700 disabled:opacity-40 dark:hover:bg-zinc-700 dark:hover:text-zinc-200"
                  title="移除此模型"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              )}
            </div>
          ))}

          {effectiveSelectedKeys.length < 4 && modelOptions.length > 0 && (
            <button
              type="button"
              onClick={handleAddSlot}
              disabled={isStreaming}
              className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-lg border border-dashed border-[var(--border-strong)] px-2.5 py-1.5 text-xs font-medium text-[var(--text-secondary)] transition hover:border-teal-600 hover:text-teal-700 disabled:opacity-40 dark:hover:border-teal-400 dark:hover:text-teal-300"
            >
              <Plus className="h-3.5 w-3.5 shrink-0" />
              添加模型 ({effectiveSelectedKeys.length}/4)
            </button>
          )}
        </div>
      </header>

      {/* Main Comparison Columns */}
      <div className="min-h-0 flex-1 overflow-y-auto p-4">
        {runError && (
          <div className="mb-3 flex items-center gap-2 rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2 text-xs text-rose-700 dark:border-rose-900/60 dark:bg-rose-950/40 dark:text-rose-300">
            <AlertCircle className="h-4 w-4 shrink-0" />
            <span>{runError}</span>
          </div>
        )}

        {modelOptions.length < 2 ? (
          <div className="flex h-full flex-col items-center justify-center text-center text-zinc-500">
            <Sparkles className="mb-2 h-8 w-8 text-zinc-400" />
            <p className="text-sm font-medium text-zinc-700 dark:text-zinc-300">
              需要至少 2 个已启用服务商的模型
            </p>
            <p className="mt-1 text-xs">请先在「设置 → 模型服务商」中启用服务商并配置模型。</p>
          </div>
        ) : !currentSession ? (
          <div className="flex h-full flex-col items-center justify-center text-center">
            <div className="mb-3 flex h-12 w-12 items-center justify-center rounded-2xl bg-teal-600/10 text-teal-700 dark:text-teal-400">
              <Columns3 className="h-6 w-6" />
            </div>
            <h2 className="text-base font-semibold text-zinc-800 dark:text-zinc-100">
              准备好开启模型对比了
            </h2>
            <p className="mt-1 max-w-md text-xs text-zinc-500 dark:text-zinc-400">
              在下方输入同一个问题，{effectiveSelectedKeys.length}{' '}
              个模型将并行流式输出，你可以实时对比质量并选择最佳回答继续深入对话。
            </p>
          </div>
        ) : (
          <div className="flex h-full flex-col gap-3">
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-zinc-200 bg-white px-4 py-2.5 dark:border-zinc-800 dark:bg-zinc-900">
              <div className="min-w-0 flex-1">
                <span className="mr-2 rounded bg-zinc-100 px-1.5 py-0.5 text-[11px] font-medium text-zinc-600 dark:bg-zinc-800 dark:text-zinc-400">
                  Prompt
                </span>
                <span className="break-words text-sm font-medium text-zinc-800 dark:text-zinc-100">
                  {currentSession.prompt}
                </span>
              </div>
              <span className="shrink-0 whitespace-nowrap text-xs text-zinc-400">
                {formatTime(currentSession.createdAt)}
              </span>
            </div>

            <div className={cn('grid flex-1 gap-3', gridColsClass)}>
              {currentSession.targets.map((target) => {
                const reasoningOpen = expandedReasoning[target.id] ?? false
                const isDone = target.status === 'done'
                const isErr = target.status === 'error'
                const isTargetStreaming = target.status === 'streaming'
                return (
                  <div
                    key={target.id}
                    className="chatpp-card flex min-h-[260px] min-w-0 flex-col overflow-hidden rounded-xl @lg:min-h-[340px]"
                  >
                    {/* Card Header */}
                    <div className="flex items-center justify-between border-b border-zinc-100 px-3.5 py-2.5 dark:border-zinc-800">
                      <div className="min-w-0">
                        <div className="truncate text-xs font-semibold text-zinc-900 dark:text-zinc-100">
                          {target.modelId}
                        </div>
                        <div className="truncate text-[11px] text-zinc-500 dark:text-zinc-400">
                          {target.label}
                        </div>
                      </div>
                      <div className="ml-2 flex shrink-0 items-center gap-1.5">
                        {isTargetStreaming && (
                          <span className="inline-flex items-center gap-1 rounded-full bg-teal-600/10 px-2 py-0.5 text-[11px] font-medium text-teal-700 dark:bg-teal-400/15 dark:text-teal-300">
                            <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-teal-600 dark:bg-teal-400" />
                            生成中
                          </span>
                        )}
                        {isDone && (
                          <span className="rounded-full bg-emerald-50 px-2 py-0.5 text-[11px] font-medium text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300">
                            {target.durationMs ? `${(target.durationMs / 1000).toFixed(1)}s` : '完成'}
                          </span>
                        )}
                        {isErr && (
                          <span className="rounded-full bg-rose-50 px-2 py-0.5 text-[11px] font-medium text-rose-600 dark:bg-rose-500/15 dark:text-rose-300">
                            失败
                          </span>
                        )}
                      </div>
                    </div>

                    {/* Card Body */}
                    <div className="flex-1 overflow-y-auto px-3.5 py-3 text-sm">
                      {target.reasoning && (
                        <div className="mb-3 rounded-lg border border-zinc-200 bg-zinc-50/80 dark:border-zinc-800 dark:bg-zinc-950/60">
                          <button
                            type="button"
                            onClick={() =>
                              setExpandedReasoning((prev) => ({
                                ...prev,
                                [target.id]: !reasoningOpen
                              }))
                            }
                            className="flex w-full items-center gap-1.5 px-2.5 py-1.5 text-left text-xs font-medium text-zinc-600 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-200"
                          >
                            {reasoningOpen ? (
                              <ChevronDown className="h-3.5 w-3.5" />
                            ) : (
                              <ChevronRight className="h-3.5 w-3.5" />
                            )}
                            思考过程 ({target.reasoning.length} 字)
                          </button>
                          {reasoningOpen && (
                            <div className="border-t border-zinc-200 px-2.5 py-2 text-xs leading-relaxed whitespace-pre-wrap text-zinc-600 dark:border-zinc-800 dark:text-zinc-400">
                              {target.reasoning}
                            </div>
                          )}
                        </div>
                      )}

                      {target.error ? (
                        <div className="rounded-lg border border-rose-200 bg-rose-50 p-3 text-xs text-rose-700 dark:border-rose-900/60 dark:bg-rose-950/40 dark:text-rose-300">
                          {target.error}
                        </div>
                      ) : target.content ? (
                        <MarkdownRenderer content={target.content} streaming={isTargetStreaming} />
                      ) : isTargetStreaming ? (
                        <div className="flex items-center gap-2 text-xs text-zinc-400">
                          <span className="h-2 w-2 animate-bounce rounded-full bg-zinc-400" />
                          正在等待模型响应...
                        </div>
                      ) : (
                        <div className="text-xs text-zinc-400">暂无输出</div>
                      )}
                    </div>

                    {/* Card Footer Actions */}
                    <div className="flex flex-wrap items-center justify-between gap-2 border-t border-zinc-100 bg-zinc-50/60 px-3 py-2 dark:border-zinc-800 dark:bg-zinc-900/50">
                      <button
                        type="button"
                        disabled={!target.content}
                        onClick={() => void handleCopy(target.id, target.content)}
                        className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-md px-2 py-1 text-xs text-zinc-600 transition hover:bg-zinc-200/70 disabled:opacity-40 dark:text-zinc-400 dark:hover:bg-zinc-800"
                      >
                        {copiedId === target.id ? (
                          <>
                            <Check className="h-3.5 w-3.5 text-emerald-500" />
                            已复制
                          </>
                        ) : (
                          <>
                            <Copy className="h-3.5 w-3.5" />
                            复制
                          </>
                        )}
                      </button>

                      <button
                        type="button"
                        disabled={!target.content || isTargetStreaming}
                        onClick={() =>
                          void continueCompareInChat(
                            currentSession.prompt,
                            target.providerId,
                            target.modelId,
                            target.content
                          )
                        }
                        className="chatpp-btn-primary inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg px-2.5 py-1 text-xs font-medium disabled:opacity-40"
                      >
                        <MessageSquarePlus className="h-3.5 w-3.5 shrink-0" />
                        选此回答继续对话
                      </button>
                    </div>
                  </div>
                )
              })}
            </div>
          </div>
        )}
      </div>

      {/* Prompt Input Footer */}
      <footer className="shrink-0 border-t border-[var(--border-subtle)] bg-[var(--bg-surface)] px-4 py-3 @lg:px-5">
        <div className="mx-auto flex max-w-4xl items-end gap-2.5">
          <textarea
            rows={2}
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
            onKeyDown={(e) => {
              if (!e.nativeEvent.isComposing && (e.ctrlKey || e.metaKey) && e.key === 'Enter') {
                e.preventDefault()
                void handleRun()
              }
            }}
            placeholder="输入要同时测试的提示词... (Ctrl/Cmd + Enter 发送)"
            className="max-h-40 min-h-[44px] min-w-0 flex-1 resize-none rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-muted)]/60 px-3.5 py-2.5 text-sm text-[var(--text-primary)] outline-none focus:border-teal-600 focus:bg-[var(--bg-surface)]"
          />

          {isStreaming && currentSession ? (
            <button
              type="button"
              onClick={() => void stopCompareSession(currentSession.id)}
              className="inline-flex h-11 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-xl bg-rose-600 px-4 text-sm font-medium text-white transition hover:bg-rose-500"
            >
              <Square className="h-4 w-4 fill-current" />
              停止
            </button>
          ) : (
            <button
              type="button"
              onClick={() => void handleRun()}
              disabled={!prompt.trim() || modelOptions.length < 2}
              className="chatpp-btn-primary inline-flex h-11 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-xl px-4 text-sm font-medium disabled:opacity-40"
            >
              <Send className="h-4 w-4 shrink-0" />
              并行对比
            </button>
          )}
        </div>
      </footer>
    </div>
  )
}
