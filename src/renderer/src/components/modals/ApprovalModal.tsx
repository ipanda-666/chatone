import { useEffect, useState } from 'react'
import { Check, ShieldAlert, Terminal, X } from 'lucide-react'
import { useAppStore } from '@/store/useAppStore'

export function ApprovalModal() {
  const pendingApprovals = useAppStore((s) => s.pendingApprovals)
  const resolveApproval = useAppStore((s) => s.resolveApproval)
  const [submitting, setSubmitting] = useState(false)

  const current = pendingApprovals[0]

  useEffect(() => {
    setSubmitting(false)
  }, [current?.approvalId])

  if (!current) return null

  const handleDecision = async (approved: boolean) => {
    if (submitting) return
    setSubmitting(true)
    try {
      await resolveApproval(current.approvalId, approved)
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <div
      data-chatone-approval
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-4 backdrop-blur-xs"
    >
      <div className="w-full max-w-lg overflow-hidden rounded-2xl border border-amber-300/60 bg-[var(--bg-surface)] shadow-2xl dark:border-amber-500/40">
        <div className="flex items-center justify-between border-b border-zinc-200 bg-amber-50/70 px-5 py-3.5 dark:border-zinc-800 dark:bg-amber-500/10">
          <div className="flex items-center gap-2.5">
            <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-amber-500/15 text-amber-600 dark:text-amber-400">
              <ShieldAlert className="h-4.5 w-4.5" />
            </div>
            <div>
              <h3 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                Agent 操作安全确认
              </h3>
              <p className="text-[11px] text-zinc-500 dark:text-zinc-400">
                工作区 Agent 请求执行高权限命令或文件修改
              </p>
            </div>
          </div>

          {pendingApprovals.length > 1 && (
            <span className="rounded-full bg-amber-500/20 px-2.5 py-0.5 text-[11px] font-medium text-amber-700 dark:text-amber-300">
              队列 1 / {pendingApprovals.length}
            </span>
          )}
        </div>

        <div className="space-y-3.5 p-5 text-xs">
          <div>
            <div className="mb-1 font-medium text-zinc-500">请求工具</div>
            <div className="inline-flex items-center gap-1.5 rounded-lg bg-zinc-100 px-2.5 py-1 font-mono font-semibold text-zinc-800 dark:bg-zinc-800 dark:text-zinc-100">
              <Terminal className="h-3.5 w-3.5 text-amber-500" />
              {current.toolName}
            </div>
          </div>

          <div>
            <div className="mb-1 font-medium text-zinc-500">目标路径 / 执行命令</div>
            <pre className="max-h-40 overflow-auto rounded-xl border border-zinc-200 bg-zinc-950 p-3 font-mono text-[11px] whitespace-pre-wrap text-zinc-100 dark:border-zinc-800">
              {current.commandOrPath}
            </pre>
          </div>

          {current.description && (
            <div>
              <div className="mb-1 font-medium text-zinc-500">操作说明</div>
              <p className="rounded-xl border border-zinc-200 bg-zinc-50 p-3 leading-relaxed text-zinc-700 dark:border-zinc-800 dark:bg-zinc-950/60 dark:text-zinc-300">
                {current.description}
              </p>
            </div>
          )}
        </div>

        <div className="flex items-center justify-end gap-2.5 border-t border-zinc-200 bg-zinc-50/70 px-5 py-3.5 dark:border-zinc-800 dark:bg-zinc-900/60">
          <button
            type="button"
            disabled={submitting}
            onClick={() => void handleDecision(false)}
            className="inline-flex items-center gap-1.5 rounded-xl border border-zinc-300 bg-white px-4 py-2 text-xs font-medium text-zinc-700 transition hover:bg-zinc-100 disabled:opacity-50 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-200 dark:hover:bg-zinc-700"
          >
            <X className="h-3.5 w-3.5 text-rose-500" />
            拒绝执行
          </button>
          <button
            type="button"
            disabled={submitting}
            onClick={() => void handleDecision(true)}
            className="inline-flex items-center gap-1.5 rounded-xl bg-amber-600 px-4 py-2 text-xs font-medium text-white transition hover:bg-amber-500 disabled:opacity-50"
          >
            <Check className="h-3.5 w-3.5" />
            允许执行
          </button>
        </div>
      </div>
    </div>
  )
}
