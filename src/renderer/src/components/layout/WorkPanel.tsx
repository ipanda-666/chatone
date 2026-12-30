import React, { useCallback, useEffect, useRef, useState } from 'react'
import {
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
import { getBridge, isDesktopRuntime } from '@/lib/bridge'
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
  const setConversationAutoApprove = useAppStore((s) => s.setConversationAutoApprove)
  const pendingApprovals = useAppStore((s) => s.pendingApprovals)
  const isDesktop = isDesktopRuntime()

  const activeConv = conversations.find((c) => c.id === activeConversationId)
  const workDir = activeConv?.settings.workDir ?? ''
  const autoApproveAgent = Boolean(activeConv?.settings.autoApproveAgent)

  const [tree, setTree] = useState<FileTreeEntry[]>([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [toggling, setToggling] = useState(false)
  const treeSeqRef = useRef(0)

  const loadTree = useCallback(async (dirPath: string) => {
    const seq = ++treeSeqRef.current
    if (!dirPath) {
      setTree([])
      setError(null)
      setLoading(false)
      return
    }
    setLoading(true)
    setError(null)
    try {
      const entries = await getBridge().listWorkspaceTree(dirPath)
      if (treeSeqRef.current === seq) {
        setTree(entries)
      }
    } catch (err) {
      if (treeSeqRef.current === seq) {
        setError(err instanceof Error ? err.message : String(err))
        setTree([])
      }
    } finally {
      if (treeSeqRef.current === seq) {
        setLoading(false)
      }
    }
  }, [])

  useEffect(() => {
    if (isDesktop && workPanelOpen && workDir) {
      void loadTree(workDir)
    } else if (!workDir || !isDesktop) {
      treeSeqRef.current++
      setTree([])
      setError(null)
      setLoading(false)
    }
  }, [isDesktop, workPanelOpen, workDir, loadTree])

  if (!workPanelOpen) return null

  const handlePickDirectory = async () => {
    if (!activeConv) return
    try {
      const selected = await getBridge().pickDirectory()
      if (selected) {
        await updateConversationSettings(activeConv.id, { workDir: selected })
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }

  const handleClearDirectory = async () => {
    if (!activeConv) return
    try {
      treeSeqRef.current++
      await updateConversationSettings(activeConv.id, { workDir: undefined })
      setTree([])
      setError(null)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }

  const handleToggleAutoApprove = async () => {
    if (!activeConv || toggling || !isDesktop) return
    setToggling(true)
    setError(null)
    try {
      await setConversationAutoApprove(activeConv.id, !autoApproveAgent)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setToggling(false)
    }
  }

  return (
    <>
      <div
        aria-hidden="true"
        onClick={() => setWorkPanelOpen(false)}
        className="fixed inset-0 z-[41] bg-black/35 backdrop-blur-[1px] 2xl:hidden"
      />
      <aside className="max-2xl:absolute max-2xl:right-0 max-2xl:top-0 max-2xl:bottom-0 max-2xl:z-[42] max-2xl:shadow-2xl flex h-full w-full max-w-[92vw] md:max-w-[320px] flex-shrink-0 flex-col border-l border-[var(--border-subtle)] bg-[var(--bg-surface)] shadow-lg 2xl:shadow-none z-20">
      {/* Header */}
      <div className="flex items-center justify-between gap-2 border-b border-[var(--border-subtle)] px-4 py-3">
        <div className="flex min-w-0 items-center gap-2">
          <FolderOpen className="h-4 w-4 shrink-0" style={{ color: 'var(--accent)' }} />
          <h3 className="truncate text-sm font-semibold text-[var(--text-primary)]">
            Work / Agent 工作区
          </h3>
        </div>
        <button
          type="button"
          onClick={() => setWorkPanelOpen(false)}
          className="shrink-0 rounded-lg p-1 text-zinc-500 hover:bg-zinc-200/70 hover:text-zinc-800 dark:text-zinc-400 dark:hover:bg-white/[0.06] dark:hover:text-zinc-100"
          title="关闭工作区面板"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      {/* Directory Controls */}
      {!isDesktop ? (
        <div className="flex flex-1 flex-col items-center justify-center px-6 text-center text-xs text-zinc-500 dark:text-zinc-400 space-y-2.5">
          <FolderOpen className="h-9 w-9 opacity-40" />
          <div className="font-semibold text-[var(--text-primary)]">
            本地工作区仅支持桌面端
          </div>
          <p className="leading-relaxed">
            移动端 / 网页版受沙箱限制，无法访问本地文件夹、浏览代码树或执行 Agent 命令。请使用桌面客户端体验完整工作区能力。
          </p>
        </div>
      ) : (
      <>
      <div className="space-y-3 border-b border-[var(--border-subtle)] p-3">
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            disabled={!activeConv}
            onClick={() => void handlePickDirectory()}
            className="chatone-btn-primary flex-1 flex items-center justify-center gap-1.5 whitespace-nowrap rounded-lg disabled:opacity-50 px-3 py-1.5 text-xs font-medium"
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
          <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-muted)]/60 px-2.5 py-1.5 text-[11px] font-mono text-[var(--text-secondary)] break-all">
            {workDir}
          </div>
        )}

        {/* Auto Approve Toggle */}
        <div
          className={cn(
            'flex items-center justify-between gap-2 rounded-lg border border-zinc-200/80 dark:border-white/[0.08] bg-white dark:bg-zinc-900/50 px-3 py-2',
            !activeConv && 'opacity-60'
          )}
        >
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
            disabled={!activeConv || toggling}
            onClick={() => void handleToggleAutoApprove()}
            className={cn(
              'relative inline-flex h-5 w-9 flex-shrink-0 rounded-full transition-colors disabled:cursor-not-allowed',
              autoApproveAgent ? 'bg-teal-600 dark:bg-teal-500' : 'bg-zinc-300 dark:bg-zinc-700'
            )}
          >
            <span
              className={cn(
                'inline-block h-4 w-4 transform rounded-full bg-white shadow transition-transform mt-0.5',
                autoApproveAgent ? 'translate-x-4.5' : 'translate-x-0.5'
              )}
            />
          </button>
        </div>
      </div>

      {/* Pending Approvals Indicator */}
      {pendingApprovals.length > 0 && (
        <div className="border-b border-amber-200 dark:border-amber-500/30 bg-amber-50/80 dark:bg-amber-500/10 px-3 py-2 text-xs text-amber-800 dark:text-amber-300">
          当前有 {pendingApprovals.length} 项 Agent 操作等待弹窗审批...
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
      </>
      )}
    </aside>
    </>
  )
}
