import React, { useCallback, useEffect, useState } from 'react'
import {
  Check,
  ChevronDown,
  ChevronRight,
  File,
  Folder,
  FolderOpen,
  FolderPlus,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Trash2,
  X
} from 'lucide-react'
import type { FileTreeEntry } from '@shared/types'
import { useAppStore } from '@/store/useAppStore'
import { getBridge } from '@/lib/bridge'
import { cn, formatBytes } from '@/lib/utils'

interface TreeNodeProps {
  entry: FileTreeEntry
  depth: number
}

const TreeNode: React.FC<TreeNodeProps> = ({ entry, depth }) => {
  const [expanded, setExpanded] = useState(depth < 1)

  if (entry.isDirectory) {
    return (
      <div>
        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          style={{ paddingLeft: `${depth * 14 + 8}px` }}
          className="flex w-full items-center gap-1.5 rounded-md py-1 pr-2 text-left text-xs text-zinc-700 hover:bg-zinc-100 dark:text-zinc-300 dark:hover:bg-white/[0.05]"
        >
          {expanded ? (
            <ChevronDown className="h-3.5 w-3.5 flex-shrink-0 text-zinc-400" />
          ) : (
            <ChevronRight className="h-3.5 w-3.5 flex-shrink-0 text-zinc-400" />
          )}
          {expanded ? (
            <FolderOpen className="h-3.5 w-3.5 flex-shrink-0 text-amber-500" />
          ) : (
            <Folder className="h-3.5 w-3.5 flex-shrink-0 text-amber-500" />
          )}
          <span className="truncate font-medium">{entry.name}</span>
        </button>

        {expanded && entry.children && entry.children.length > 0 && (
          <div>
            {entry.children.map((child) => (
              <TreeNode key={child.path} entry={child} depth={depth + 1} />
            ))}
          </div>
        )}
      </div>
    )
  }

  return (
    <div
      style={{ paddingLeft: `${depth * 14 + 26}px` }}
      className="flex items-center justify-between gap-2 rounded-md py-1 pr-2 text-xs text-zinc-600 hover:bg-zinc-100/80 dark:text-zinc-400 dark:hover:bg-white/[0.04]"
    >
      <div className="flex min-w-0 items-center gap-1.5">
        <File className="h-3.5 w-3.5 flex-shrink-0 text-zinc-400" />
        <span className="truncate">{entry.name}</span>
      </div>
      {typeof entry.size === 'number' && (
        <span className="flex-shrink-0 text-[10px] text-zinc-400 dark:text-zinc-500">
          {formatBytes(entry.size)}
        </span>
      )}
    </div>
  )
}

export const WorkPanel: React.FC = () => {
  const workPanelOpen = useAppStore((s) => s.workPanelOpen)
  const setWorkPanelOpen = useAppStore((s) => s.setWorkPanelOpen)
  const conversations = useAppStore((s) => s.conversations)
  const activeConversationId = useAppStore((s) => s.activeConversationId)
  const updateConversationSettings = useAppStore((s) => s.updateConversationSettings)
  const pendingApprovals = useAppStore((s) => s.pendingApprovals)
  const resolveApproval = useAppStore((s) => s.resolveApproval)

  const activeConv = conversations.find((c) => c.id === activeConversationId)
  const workDir = activeConv?.settings.workDir ?? ''
  const autoApproveAgent = Boolean(activeConv?.settings.autoApproveAgent)

  const [tree, setTree] = useState<FileTreeEntry[]>([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const loadTree = useCallback(async (dirPath: string) => {
    if (!dirPath) {
      setTree([])
      return
    }
    setLoading(true)
    setError(null)
    try {
      const entries = await getBridge().listWorkspaceTree(dirPath)
      setTree(entries)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
      setTree([])
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    if (workPanelOpen && workDir) {
      void loadTree(workDir)
    } else if (!workDir) {
      setTree([])
    }
  }, [workPanelOpen, workDir, loadTree])

  if (!workPanelOpen) return null

  const handlePickDirectory = async () => {
    if (!activeConv) return
    const selected = await getBridge().pickDirectory()
    if (selected) {
      await updateConversationSettings(activeConv.id, { workDir: selected })
    }
  }

  const handleClearDirectory = async () => {
    if (!activeConv) return
    await updateConversationSettings(activeConv.id, { workDir: undefined })
    setTree([])
  }

  const handleToggleAutoApprove = async () => {
    if (!activeConv) return
    await updateConversationSettings(activeConv.id, {
      autoApproveAgent: !autoApproveAgent
    })
  }

  return (
    <aside className="flex h-full w-80 flex-shrink-0 flex-col border-l border-zinc-200 dark:border-white/[0.08] bg-zinc-50/90 dark:bg-[#13161f] z-20">
      {/* Header */}
      <div className="flex items-center justify-between border-b border-zinc-200 dark:border-white/[0.08] px-4 py-3">
        <div className="flex items-center gap-2">
          <FolderOpen className="h-4 w-4 text-indigo-500" />
          <h3 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
            Work / Agent 工作区
          </h3>
        </div>
        <button
          type="button"
          onClick={() => setWorkPanelOpen(false)}
          className="rounded-lg p-1 text-zinc-500 hover:bg-zinc-200/70 hover:text-zinc-800 dark:text-zinc-400 dark:hover:bg-white/[0.06] dark:hover:text-zinc-100"
          title="关闭工作区面板"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      {/* Directory Controls */}
      <div className="space-y-3 border-b border-zinc-200/80 dark:border-white/[0.06] p-3">
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            disabled={!activeConv}
            onClick={() => void handlePickDirectory()}
            className="flex-1 flex items-center justify-center gap-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 px-3 py-1.5 text-xs font-medium text-white transition-colors"
          >
            <FolderPlus className="h-3.5 w-3.5" />
            <span>{workDir ? '切换工作目录' : '选择本地目录'}</span>
          </button>
          {workDir && (
            <>
              <button
                type="button"
                onClick={() => void loadTree(workDir)}
                title="刷新目录树"
                className="rounded-lg border border-zinc-200 dark:border-white/10 bg-white dark:bg-zinc-900/70 p-1.5 text-zinc-600 hover:bg-zinc-100 dark:text-zinc-300 dark:hover:bg-zinc-800"
              >
                <RefreshCw className={cn('h-3.5 w-3.5', loading && 'animate-spin')} />
              </button>
              <button
                type="button"
                onClick={() => void handleClearDirectory()}
                title="解绑工作目录"
                className="rounded-lg border border-zinc-200 dark:border-white/10 bg-white dark:bg-zinc-900/70 p-1.5 text-zinc-500 hover:text-red-600 hover:bg-red-50 dark:text-zinc-400 dark:hover:bg-red-500/15 dark:hover:text-red-400"
              >
                <Trash2 className="h-3.5 w-3.5" />
              </button>
            </>
          )}
        </div>

        {workDir && (
          <div className="rounded-lg border border-zinc-200/80 dark:border-white/[0.08] bg-white dark:bg-zinc-900/60 px-2.5 py-1.5 text-[11px] font-mono text-zinc-600 dark:text-zinc-300 break-all">
            {workDir}
          </div>
        )}

        {/* Auto Approve Toggle */}
        <label className="flex items-center justify-between gap-2 rounded-lg border border-zinc-200/80 dark:border-white/[0.08] bg-white dark:bg-zinc-900/50 px-3 py-2 cursor-pointer">
          <div className="flex items-center gap-2 min-w-0">
            {autoApproveAgent ? (
              <ShieldAlert className="h-4 w-4 flex-shrink-0 text-amber-500" />
            ) : (
              <ShieldCheck className="h-4 w-4 flex-shrink-0 text-emerald-500" />
            )}
            <div className="min-w-0">
              <div className="text-xs font-medium text-zinc-800 dark:text-zinc-200">
                自动批准 Agent 操作
              </div>
              <div className="text-[11px] text-zinc-500 dark:text-zinc-400">
                {autoApproveAgent ? '直接执行读写与命令' : '危险操作需人工确认'}
              </div>
            </div>
          </div>

          <button
            type="button"
            role="switch"
            aria-checked={autoApproveAgent}
            disabled={!activeConv}
            onClick={() => void handleToggleAutoApprove()}
            className={cn(
              'relative inline-flex h-5 w-9 flex-shrink-0 rounded-full transition-colors',
              autoApproveAgent ? 'bg-indigo-600' : 'bg-zinc-300 dark:bg-zinc-700'
            )}
          >
            <span
              className={cn(
                'inline-block h-4 w-4 transform rounded-full bg-white shadow transition-transform mt-0.5',
                autoApproveAgent ? 'translate-x-4.5' : 'translate-x-0.5'
              )}
            />
          </button>
        </label>
      </div>

      {/* Pending Approvals */}
      {pendingApprovals.length > 0 && (
        <div className="border-b border-amber-200 dark:border-amber-500/30 bg-amber-50/80 dark:bg-amber-500/10 p-3 space-y-2">
          <div className="text-xs font-semibold text-amber-800 dark:text-amber-300">
            待审批的 Agent 操作 ({pendingApprovals.length})
          </div>
          {pendingApprovals.map((req) => (
            <div
              key={req.approvalId}
              className="rounded-lg border border-amber-200 dark:border-amber-500/30 bg-white dark:bg-zinc-900 p-2.5 space-y-1.5 text-xs"
            >
              <div className="font-medium text-zinc-900 dark:text-zinc-100">{req.toolName}</div>
              <div className="font-mono text-[11px] text-zinc-600 dark:text-zinc-400 break-all">
                {req.commandOrPath}
              </div>
              <div className="text-[11px] text-zinc-500 dark:text-zinc-400">
                {req.description}
              </div>
              <div className="flex items-center gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => void resolveApproval(req.approvalId, true)}
                  className="flex-1 flex items-center justify-center gap-1 rounded-md bg-emerald-600 hover:bg-emerald-700 text-white py-1 text-[11px] font-medium"
                >
                  <Check className="h-3 w-3" />
                  <span>允许</span>
                </button>
                <button
                  type="button"
                  onClick={() => void resolveApproval(req.approvalId, false)}
                  className="flex-1 flex items-center justify-center gap-1 rounded-md bg-zinc-200 hover:bg-zinc-300 dark:bg-zinc-800 dark:hover:bg-zinc-700 text-zinc-800 dark:text-zinc-200 py-1 text-[11px] font-medium"
                >
                  <X className="h-3 w-3" />
                  <span>拒绝</span>
                </button>
              </div>
            </div>
          ))}
        </div>
      )}

      {/* File Tree */}
      <div className="flex-1 overflow-y-auto p-2">
        {!workDir ? (
          <div className="flex h-full flex-col items-center justify-center px-6 text-center text-xs text-zinc-400 dark:text-zinc-500 space-y-2">
            <Folder className="h-8 w-8 opacity-40" />
            <p>选择一个本地项目目录后，AI 可在授权下浏览文件树并协助编辑或排查代码。</p>
          </div>
        ) : error ? (
          <div className="p-3 text-xs text-red-600 dark:text-red-400">读取目录失败：{error}</div>
        ) : tree.length === 0 && !loading ? (
          <div className="p-4 text-center text-xs text-zinc-400 dark:text-zinc-500">目录为空</div>
        ) : (
          <div className="space-y-0.5">
            {tree.map((entry) => (
              <TreeNode key={entry.path} entry={entry} depth={0} />
            ))}
          </div>
        )}
      </div>
    </aside>
  )
}
