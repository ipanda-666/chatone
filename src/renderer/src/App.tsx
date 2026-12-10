import { useEffect, useState } from 'react'
import { Loader2, RefreshCw } from 'lucide-react'
import { useAppStore, type NavTab } from '@/store/useAppStore'
import { Sidebar } from '@/components/layout/Sidebar'
import { ArtifactDrawer } from '@/components/layout/ArtifactDrawer'
import { WorkPanel } from '@/components/layout/WorkPanel'
import { PresetDrawer } from '@/components/layout/PresetDrawer'
import { MemoryDrawer } from '@/components/layout/MemoryDrawer'
import { ChatView } from '@/components/chat/ChatView'
import { CompareView } from '@/components/compare/CompareView'
import { PresetsView } from '@/components/presets/PresetsView'
import { KnowledgeView } from '@/components/knowledge/KnowledgeView'
import { MCPView } from '@/components/mcp/MCPView'
import { SettingsView } from '@/components/settings/SettingsView'
import { QuickSwitcher } from '@/components/modals/QuickSwitcher'
import { ApprovalModal } from '@/components/modals/ApprovalModal'
import { SubagentModal } from '@/components/modals/SubagentModal'
import { THEME_PACKS } from '@/lib/beautifyPacks'
import { cn } from '@/lib/utils'

export default function App() {
  const initialized = useAppStore((s) => s.initialized)
  const activeTab = useAppStore((s) => s.activeTab)
  const theme = useAppStore((s) => s.settings.theme)
  const fontSize = useAppStore((s) => s.settings.fontSize)
  const themePackId = useAppStore((s) => s.settings.themePackId)
  const globalCustomCss = useAppStore((s) => s.settings.customCss)
  const activeConversationId = useAppStore((s) => s.activeConversationId)
  const conversations = useAppStore((s) => s.conversations)
  const bootstrap = useAppStore((s) => s.bootstrap)
  const setQuickSwitcherOpen = useAppStore((s) => s.setQuickSwitcherOpen)

  const [bootError, setBootError] = useState<string | null>(null)
  const [visitedTabs, setVisitedTabs] = useState<Set<NavTab>>(() => new Set(['chat']))

  const runBootstrap = () => {
    setBootError(null)
    bootstrap().catch((err) => {
      setBootError(err instanceof Error ? err.message : String(err))
    })
  }

  useEffect(() => {
    runBootstrap()
  }, [])

  useEffect(() => {
    setVisitedTabs((prev) => {
      if (prev.has(activeTab)) return prev
      const next = new Set(prev)
      next.add(activeTab)
      return next
    })
  }, [activeTab])

  useEffect(() => {
    const root = document.documentElement
    const media = window.matchMedia('(prefers-color-scheme: dark)')

    const applyTheme = () => {
      const isDark = theme === 'dark' || (theme === 'system' && media.matches)
      root.classList.toggle('dark', isDark)
      root.dataset.theme = isDark ? 'dark' : 'light'
      root.style.colorScheme = isDark ? 'dark' : 'light'
    }

    applyTheme()
    media.addEventListener('change', applyTheme)
    return () => media.removeEventListener('change', applyTheme)
  }, [theme])

  useEffect(() => {
    document.documentElement.dataset.fontSize = fontSize || 'md'
  }, [fontSize])

  const activeConvCustomCss =
    activeTab === 'chat'
      ? conversations.find((c) => c.id === activeConversationId)?.settings.customCss
      : undefined

  useEffect(() => {
    const packId = 'chatpp-theme-pack-css'
    let packEl = document.getElementById(packId) as HTMLStyleElement | null
    const packCss = THEME_PACKS.find((p) => p.id === themePackId)?.css ?? ''
    if (!packCss) {
      if (packEl) packEl.textContent = ''
    } else {
      if (!packEl) {
        packEl = document.createElement('style')
        packEl.id = packId
        const userEl = document.getElementById('chatpp-user-custom-css')
        if (userEl && userEl.parentNode) {
          userEl.parentNode.insertBefore(packEl, userEl)
        } else {
          document.head.appendChild(packEl)
        }
      }
      packEl.textContent = packCss
    }
  }, [themePackId])

  useEffect(() => {
    const id = 'chatpp-user-custom-css'
    let styleEl = document.getElementById(id) as HTMLStyleElement | null
    const combined = [globalCustomCss, activeConvCustomCss]
      .filter((s): s is string => typeof s === 'string' && Boolean(s.trim()))
      .join('\n\n')
    if (!combined) {
      if (styleEl) styleEl.textContent = ''
      return
    }
    if (!styleEl) {
      styleEl = document.createElement('style')
      styleEl.id = id
      document.head.appendChild(styleEl)
    }
    styleEl.textContent = combined
  }, [globalCustomCss, activeConvCustomCss])

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        if (useAppStore.getState().pendingApprovals.length > 0) return
        e.preventDefault()
        const currentlyOpen = useAppStore.getState().quickSwitcherOpen
        setQuickSwitcherOpen(!currentlyOpen)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [setQuickSwitcherOpen])

  // Auto-collapse conversation sidebar when transitioning down to narrow non-fullscreen windows
  useEffect(() => {
    let wasNarrow = window.innerWidth < 1100
    let autoCollapsed = false
    if (wasNarrow) {
      useAppStore.getState().setSidebarCollapsed(true)
      autoCollapsed = true
    }
    const onResize = () => {
      const isNarrow = window.innerWidth < 1100
      if (isNarrow && !wasNarrow) {
        const store = useAppStore.getState()
        if (!store.sidebarCollapsed) {
          store.setSidebarCollapsed(true)
          autoCollapsed = true
        }
      } else if (!isNarrow && wasNarrow && autoCollapsed) {
        useAppStore.getState().setSidebarCollapsed(false)
        autoCollapsed = false
      }
      wasNarrow = isNarrow
    }
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [])

  if (bootError) {
    return (
      <div className="flex h-screen w-screen flex-col items-center justify-center bg-[var(--bg-app)] p-6 text-center text-[var(--text-primary)]">
        <div className="chatpp-card max-w-md rounded-2xl border-rose-300/60 p-6 dark:border-rose-900/60">
          <h1 className="text-base font-semibold text-rose-600 dark:text-rose-400">
            ChatPP 初始化失败
          </h1>
          <p className="mt-2 text-xs text-stone-500 dark:text-zinc-400">{bootError}</p>
          <button
            type="button"
            onClick={runBootstrap}
            className="chatpp-btn-primary mt-4 inline-flex items-center gap-1.5 rounded-xl px-4 py-1.5 text-xs font-medium"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            <span>重试加载</span>
          </button>
        </div>
      </div>
    )
  }

  if (!initialized) {
    return (
      <div className="flex h-screen w-screen flex-col items-center justify-center gap-3 bg-[var(--bg-app)] text-[var(--text-secondary)]">
        <Loader2 className="h-6 w-6 animate-spin text-teal-600 dark:text-teal-400" />
        <span className="text-xs font-medium tracking-wide">正在加载 ChatPP 工作区...</span>
      </div>
    )
  }

  return (
    <div className="chatpp-shell flex h-screen w-screen overflow-hidden bg-[var(--bg-app)] text-[var(--text-primary)]">
      <Sidebar />
      <main className="chatpp-main relative flex min-w-0 flex-1 overflow-hidden">
        <div
          className={cn(
            'relative flex min-w-0 flex-1 overflow-hidden',
            activeTab !== 'chat' && 'hidden'
          )}
        >
          <div className="@container flex h-full min-w-0 flex-1 flex-col overflow-hidden">
            <ChatView />
          </div>
          <PresetDrawer />
          <MemoryDrawer />
          <WorkPanel />
          <ArtifactDrawer />
        </div>

        {visitedTabs.has('compare') && (
          <div className={cn('@container min-w-0 flex-1 overflow-hidden', activeTab !== 'compare' && 'hidden')}>
            <CompareView />
          </div>
        )}
        {visitedTabs.has('presets') && (
          <div className={cn('@container min-w-0 flex-1 overflow-hidden', activeTab !== 'presets' && 'hidden')}>
            <PresetsView />
          </div>
        )}
        {visitedTabs.has('knowledge') && (
          <div
            className={cn('@container min-w-0 flex-1 overflow-hidden', activeTab !== 'knowledge' && 'hidden')}
          >
            <KnowledgeView />
          </div>
        )}
        {visitedTabs.has('mcp') && (
          <div className={cn('@container min-w-0 flex-1 overflow-hidden', activeTab !== 'mcp' && 'hidden')}>
            <MCPView />
          </div>
        )}
        {visitedTabs.has('settings') && (
          <div
            className={cn('@container min-w-0 flex-1 overflow-hidden', activeTab !== 'settings' && 'hidden')}
          >
            <SettingsView />
          </div>
        )}
      </main>
      <QuickSwitcher />
      <ApprovalModal />
      <SubagentModal />
    </div>
  )
}
