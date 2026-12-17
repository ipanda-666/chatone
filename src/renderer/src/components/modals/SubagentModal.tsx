import React, { useEffect, useMemo, useState } from 'react'
import { GitBranch, Loader2, Sparkles, X } from 'lucide-react'
import type { SubagentContextMode } from '@shared/types'
import { useAppStore } from '@/store/useAppStore'
import { cn } from '@/lib/utils'

const CONTEXT_MODES: Array<{
  id: SubagentContextMode
  title: string
  desc: string
}> = [
  {
    id: 'isolated',
    title: '完全隔离 + 全局共享记忆',
    desc: '不携带主对话历史消息，最省 Token；仅共享全局记忆与支线目标。'
  },
  {
    id: 'summary',
    title: '前情精简摘要 + 全局记忆',
    desc: '自动将主对话近期内容浓缩为要点摘要带入支线，兼顾连贯与省 Token。'
  },
  {
    id: 'fork',
    title: '完整上下文分叉克隆',
    desc: '复制截止当前节点的完整消息列表，独立继续推演，不污染主线。'
  }
]

export const SubagentModal: React.FC = () => {
  const subagentModal = useAppStore((s) => s.subagentModal)
  const closeSubagentModal = useAppStore((s) => s.closeSubagentModal)
  const conversations = useAppStore((s) => s.conversations)
  const providers = useAppStore((s) => s.providers)
  const settings = useAppStore((s) => s.settings)
  const spawnSubagent = useAppStore((s) => s.spawnSubagent)

  const parent = useMemo(
    () => conversations.find((c) => c.id === subagentModal.parentConversationId) ?? null,
    [conversations, subagentModal.parentConversationId]
  )

  const enabledModelOptions = useMemo(() => {
    const out: Array<{ providerId: string; modelId: string; label: string }> = []
    for (const p of providers) {
      if (!p.enabled) continue
      for (const m of p.models) {
        out.push({
          providerId: p.id,
          modelId: m.id,
          label: `${m.name} (${p.name})`
        })
      }
    }
    return out
  }, [providers])

  const [title, setTitle] = useState('')
  const [goal, setGoal] = useState('')
  const [mode, setMode] = useState<SubagentContextMode>('isolated')
  const [selectedModelKey, setSelectedModelKey] = useState('')
  const [initialPrompt, setInitialPrompt] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!subagentModal.open || !parent) return
    setTitle(subagentModal.forkedFromMessageId ? '节点分叉探索' : '独立支线调研')
    setGoal('')
    setMode(subagentModal.forkedFromMessageId ? 'fork' : 'isolated')
    const pid = parent.providerId || settings.defaultProviderId || ''
    const mid = parent.modelId || settings.defaultModelId || ''
    setSelectedModelKey(pid && mid ? `${pid}::${mid}` : '')
    setInitialPrompt('')
    setError(null)
  }, [subagentModal.open, subagentModal.forkedFromMessageId, parent?.id])

  if (!subagentModal.open || !parent) return null

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (busy) return
    setBusy(true)
    setError(null)
    try {
      const [providerId, modelId] = selectedModelKey.includes('::')
        ? selectedModelKey.split('::')
        : [undefined, undefined]
      await spawnSubagent({
        parentConversationId: parent.id,
        title: title.trim() || '子 Agent 支线',
        goal: goal.trim() || undefined,
        mode,
        forkedFromMessageId: subagentModal.forkedFromMessageId,
        providerId,
        modelId,
        initialPrompt: initialPrompt.trim() || undefined
      })
      closeSubagentModal()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-xs"
      onClick={closeSubagentModal}
    >
      <form
        onSubmit={(e) => void handleSubmit(e)}
        onClick={(e) => e.stopPropagation()}
        className="flex max-h-[90vh] w-full max-w-lg flex-col overflow-hidden rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] shadow-2xl"
      >
        <div className="flex shrink-0 items-center justify-between border-b border-[var(--border-subtle)] px-5 py-3.5">
          <div className="flex min-w-0 items-center gap-2">
            <GitBranch className="h-4 w-4 shrink-0 text-teal-600 dark:text-teal-400" />
            <h3 className="truncate text-sm font-semibold text-[var(--text-primary)]">
              创建隔离支线 / 子 Agent
            </h3>
          </div>
          <button
            type="button"
            onClick={closeSubagentModal}
            className="shrink-0 rounded-lg p-1 text-zinc-400 hover:bg-[var(--bg-muted)]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="flex-1 space-y-3.5 overflow-y-auto p-4 sm:p-5 text-xs">
          <div className="rounded-xl bg-[var(--bg-muted)]/60 px-3 py-2 text-[11px] text-[var(--text-secondary)]">
            隶属主对话：<strong className="text-[var(--text-primary)]">{parent.title}</strong>
            {subagentModal.forkedFromMessageId ? '（从指定消息节点分叉）' : ''}
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label className="mb-1 block font-medium text-[var(--text-secondary)]">
                支线名称
              </label>
              <input
                type="text"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="例如：架构方案对比"
                className="h-9 w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-muted)]/60 px-3 outline-none focus:border-teal-600"
              />
            </div>

            <div>
              <label className="mb-1 block font-medium text-[var(--text-secondary)]">
                支线执行模型（可独立切换）
              </label>
              <select
                value={selectedModelKey}
                onChange={(e) => setSelectedModelKey(e.target.value)}
                className="h-9 w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-muted)]/60 px-2.5 outline-none focus:border-teal-600"
              >
                <option value="">沿用主对话模型</option>
                {enabledModelOptions.map((opt) => (
                  <option
                    key={`${opt.providerId}::${opt.modelId}`}
                    value={`${opt.providerId}::${opt.modelId}`}
                  >
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div>
            <label className="mb-1.5 block font-medium text-[var(--text-secondary)]">
              上下文隔离模式
            </label>
            <div className="space-y-2">
              {CONTEXT_MODES.map((m) => (
                <label
                  key={m.id}
                  className={cn(
                    'flex cursor-pointer items-start gap-2.5 rounded-xl border p-2.5 transition',
                    mode === m.id
                      ? 'border-teal-600/50 bg-teal-600/8 dark:border-teal-400/50 dark:bg-teal-400/10'
                      : 'border-[var(--border-subtle)] hover:bg-[var(--bg-muted)]/40'
                  )}
                >
                  <input
                    type="radio"
                    name="subagent-mode"
                    checked={mode === m.id}
                    onChange={() => setMode(m.id)}
                    className="mt-0.5 accent-teal-600"
                  />
                  <div>
                    <div className="font-semibold text-[var(--text-primary)]">{m.title}</div>
                    <div className="mt-0.5 text-[11px] text-[var(--text-muted)]">{m.desc}</div>
                  </div>
                </label>
              ))}
            </div>
          </div>

          <div>
            <label className="mb-1 block font-medium text-[var(--text-secondary)]">
              支线任务目标（可选，将作为子 Agent 专注指令）
            </label>
            <input
              type="text"
              value={goal}
              onChange={(e) => setGoal(e.target.value)}
              placeholder="例如：独立验证 Token 刷新并发竞争问题，给出可执行方案"
              className="h-9 w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-muted)]/60 px-3 outline-none focus:border-teal-600"
            />
          </div>

          <div>
            <label className="mb-1 block font-medium text-[var(--text-secondary)]">
              首条派发指令（可选，填写后创建即自动发送给子 Agent）
            </label>
            <textarea
              rows={2}
              value={initialPrompt}
              onChange={(e) => setInitialPrompt(e.target.value)}
              placeholder="例如：请分析上述问题并列出 3 个可行方案及优缺点..."
              className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-muted)]/60 px-3 py-2 outline-none focus:border-teal-600"
            />
          </div>

          {error && (
            <div className="rounded-lg border border-rose-300/60 bg-rose-50 px-3 py-2 text-[11px] text-rose-700 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-300">
              {error}
            </div>
          )}
        </div>

        <div className="flex shrink-0 items-center justify-end gap-2 border-t border-[var(--border-subtle)] px-5 py-3">
          <button
            type="button"
            onClick={closeSubagentModal}
            className="rounded-lg border border-[var(--border-subtle)] px-3.5 py-1.5 text-xs font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-muted)]"
          >
            取消
          </button>
          <button
            type="submit"
            disabled={busy}
            className="chatone-btn-primary inline-flex items-center gap-1.5 rounded-lg px-4 py-1.5 text-xs font-medium disabled:opacity-50"
          >
            {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Sparkles className="h-3.5 w-3.5" />}
            <span>{busy ? '正在启动支线...' : '开启子 Agent 支线'}</span>
          </button>
        </div>
      </form>
    </div>
  )
}
