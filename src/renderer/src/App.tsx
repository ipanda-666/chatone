import { useEffect, useRef, useState } from 'react'
import { Capacitor, SystemBars, SystemBarsStyle } from '@capacitor/core'
import { App as CapApp } from '@capacitor/app'
import { BookOpen, Loader2, MessageSquare, Plug, RefreshCw, Search, Settings, Sparkles, X } from 'lucide-react'
import { useAppStore, type NavTab } from '@/store/useAppStore'
import { Sidebar } from '@/components/layout/Sidebar'
import { ArtifactDrawer } from '@/components/layout/ArtifactDrawer'
import { WorkPanel } from '@/components/layout/WorkPanel'
import { PresetDrawer } from '@/components/layout/PresetDrawer'
import { MemoryDrawer } from '@/components/layout/MemoryDrawer'
import { ChatView } from '@/components/chat/ChatView'
import { PresetsView } from '@/components/presets/PresetsView'
import { KnowledgeView } from '@/components/knowledge/KnowledgeView'
import { MCPView } from '@/components/mcp/MCPView'
import { SettingsView } from '@/components/settings/SettingsView'
import { QuickSwitcher } from '@/components/modals/QuickSwitcher'
import { ApiSetupModal } from '@/components/modals/ApiSetupModal'
import { ApprovalModal } from '@/components/modals/ApprovalModal'
import { SubagentModal } from '@/components/modals/SubagentModal'
import { THEME_PACKS } from '@/lib/beautifyPacks'
import { dispatchBackHandlers } from '@/lib/backStack'
import { isDesktopRuntime } from '@/lib/bridge'
import { registerPwaServiceWorker } from '@/lib/pwa'
import { isWebRuntime } from '@/lib/runtime'
import { cn } from '@/lib/utils'
import { UPDATE_CHECK_INTERVAL_MS, UPDATE_CHECK_POLL_MS } from '@shared/updater'

const MOBILE_TABS: Array<{ id: NavTab; label: string; icon: typeof MessageSquare }> = [
  { id: 'chat', label: '对话', icon: MessageSquare },
  { id: 'presets', label: '预设', icon: Sparkles },
  { id: 'knowledge', label: '知识库', icon: BookOpen },
  { id: 'mcp', label: 'MCP', icon: Plug },
  { id: 'settings', label: '设置', icon: Settings }
]

export default function App() {
  const initialized = useAppStore((s) => s.initialized)
  const activeTab = useAppStore((s) => s.activeTab)
  const theme = useAppStore((s) => s.settings.theme)
  const fontSize = useAppStore((s) => s.settings.fontSize)
  const themePackId = useAppStore((s) => s.settings.themePackId)
  const globalCustomCss = useAppStore((s) => s.settings.customCss)
  const activeConvCustomCss = useAppStore((s) =>
    s.activeTab === 'chat'
      ? s.conversations.find((c) => c.id === s.activeConversationId)?.settings.customCss
      : undefined
  )
  const activeConvTitleMeta = useAppStore((s) =>
    s.activeTab === 'chat'
      ? s.conversations.find((c) => c.id === s.activeConversationId)?.title || '对话工作台'
      : ''
  )
  const autoCheckUpdates = useAppStore((s) => s.settings.autoCheckUpdates)
  const hasAppUpdateBadge = useAppStore(
    (s) => s.appUpdate.stage === 'available' || s.appUpdate.stage === 'downloaded'
  )
  const bootstrap = useAppStore((s) => s.bootstrap)
  const setActiveTab = useAppStore((s) => s.setActiveTab)
  const setQuickSwitcherOpen = useAppStore((s) => s.setQuickSwitcherOpen)

  const [bootError, setBootError] = useState<string | null>(null)
  const [visitedTabs, setVisitedTabs] = useState<Set<NavTab>>(() => new Set(['chat']))
  const [pwaUpdateAction, setPwaUpdateAction] = useState<(() => void) | null>(null)
  const [pwaOfflineReady, setPwaOfflineReady] = useState(false)
  const lastMobileUpdateCheckRef = useRef(0)
  const lastMobileCheckAttemptRef = useRef(0)
  const mobileCheckInFlightRef = useRef(false)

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

  const activePack = THEME_PACKS.find((p) => p.id === themePackId)

  useEffect(() => {
    const root = document.documentElement
    const media = window.matchMedia('(prefers-color-scheme: dark)')

    const applyTheme = () => {
      const packScheme = activePack?.colorScheme ?? 'auto'
      const isDark =
        packScheme === 'dark'
          ? true
          : packScheme === 'light'
            ? false
            : theme === 'dark' || (theme === 'system' && media.matches)
      root.classList.toggle('dark', isDark)
      root.dataset.theme = isDark ? 'dark' : 'light'
      root.style.colorScheme = isDark ? 'dark' : 'light'
      if (Capacitor.isNativePlatform()) {
        void SystemBars.setStyle({
          style: isDark ? SystemBarsStyle.Dark : SystemBarsStyle.Light
        }).catch(() => {})
      }
      // Keep browser/PWA address bar theme-color synced with effective theme
      const syncThemeColor = () => {
        let meta = document.querySelector('meta[name="theme-color"]') as HTMLMetaElement | null
        if (!meta) {
          meta = document.createElement('meta')
          meta.name = 'theme-color'
          document.head.appendChild(meta)
        }
        const cssBg = getComputedStyle(root).getPropertyValue('--bg-rail').trim()
        meta.content = cssBg || (isDark ? '#07090c' : '#eae6dc')
      }
      syncThemeColor()
      window.requestAnimationFrame(syncThemeColor)
    }

    applyTheme()
    media.addEventListener('change', applyTheme)
    return () => media.removeEventListener('change', applyTheme)
  }, [theme, activePack?.colorScheme, themePackId])

  useEffect(() => {
    document.documentElement.dataset.fontSize = fontSize || 'md'
  }, [fontSize])

  useEffect(() => {
    const packId = 'chatone-theme-pack-css'
    let packEl = document.getElementById(packId) as HTMLStyleElement | null
    const packCss = THEME_PACKS.find((p) => p.id === themePackId)?.css ?? ''
    if (!packCss) {
      if (packEl) packEl.textContent = ''
    } else {
      if (!packEl) {
        packEl = document.createElement('style')
        packEl.id = packId
        const userEl = document.getElementById('chatone-user-custom-css')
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
    const id = 'chatone-user-custom-css'
    let styleEl = document.getElementById(id) as HTMLStyleElement | null
    const combined = [globalCustomCss, activeConvCustomCss]
      .filter((s): s is string => typeof s === 'string' && Boolean(s.trim()))
      .join('\n\n')
    const guardId = 'chatone-approval-guard-css'
    let guardEl = document.getElementById(guardId) as HTMLStyleElement | null
    if (!guardEl) {
      guardEl = document.createElement('style')
      guardEl.id = guardId
      document.head.appendChild(guardEl)
    }
    guardEl.textContent =
      '[data-chatone-approval]{display:flex!important;visibility:visible!important;opacity:1!important;pointer-events:auto!important;z-index:2147483647!important;}'
    if (!combined) {
      if (styleEl) styleEl.textContent = ''
      return
    }
    if (!styleEl) {
      styleEl = document.createElement('style')
      styleEl.id = id
      document.head.insertBefore(styleEl, guardEl)
    } else if (styleEl.nextSibling !== guardEl) {
      document.head.insertBefore(styleEl, guardEl)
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

  useEffect(() => {
    if (!isWebRuntime()) return
    const ctrl = registerPwaServiceWorker({
      onUpdateReady: (applyUpdate) => {
        setPwaUpdateAction(() => applyUpdate)
      },
      onOfflineReady: () => {
        setPwaOfflineReady(true)
        window.setTimeout(() => setPwaOfflineReady(false), 4500)
      }
    })
    return () => ctrl.dispose()
  }, [])

  useEffect(() => {
    if (!initialized || isDesktopRuntime() || isWebRuntime() || autoCheckUpdates === false) return

    const MOBILE_RESUME_THROTTLE_MS = 60 * 1000
    const maybeCheck = () => {
      if (mobileCheckInFlightRef.current) return
      const st = useAppStore.getState()
      if (st.settings.autoCheckUpdates === false) return
      if (
        st.appUpdate.stage === 'checking' ||
        st.appUpdate.stage === 'downloading' ||
        st.appUpdate.stage === 'downloaded' ||
        st.appUpdate.stage === 'installing'
      ) {
        return
      }
      const now = Date.now()
      // Short resume throttle avoids hammering while letting mobileBridge's persisted nextAllowedAutoCheckAt govern failure backoff
      if (lastMobileCheckAttemptRef.current > 0 && now - lastMobileCheckAttemptRef.current < MOBILE_RESUME_THROTTLE_MS) {
        return
      }
      const lastSuccessAt = Math.max(
        lastMobileUpdateCheckRef.current,
        st.appUpdate.stage === 'up-to-date' || st.appUpdate.stage === 'available'
          ? (st.appUpdate.checkedAt ?? 0)
          : 0
      )
      if (lastSuccessAt > 0 && now - lastSuccessAt < UPDATE_CHECK_INTERVAL_MS) return
      lastMobileCheckAttemptRef.current = now
      mobileCheckInFlightRef.current = true
      void st
        .checkForUpdates(false)
        .then((res) => {
          if (res.stage === 'up-to-date' || res.stage === 'available' || res.stage === 'downloaded') {
            lastMobileUpdateCheckRef.current = Date.now()
          }
        })
        .catch(() => {})
        .finally(() => {
          mobileCheckInFlightRef.current = false
        })
    }

    const startupTimer = window.setTimeout(maybeCheck, 4500)
    const pollTimer = window.setInterval(maybeCheck, UPDATE_CHECK_POLL_MS)

    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        maybeCheck()
      }
    }
    const onOnline = () => {
      maybeCheck()
    }
    document.addEventListener('visibilitychange', onVisibilityChange)
    window.addEventListener('online', onOnline)

    const appStateListener = Capacitor.isNativePlatform()
      ? CapApp.addListener('appStateChange', ({ isActive }) => {
          if (isActive) maybeCheck()
        })
      : null

    return () => {
      window.clearTimeout(startupTimer)
      window.clearInterval(pollTimer)
      document.removeEventListener('visibilitychange', onVisibilityChange)
      window.removeEventListener('online', onOnline)
      if (appStateListener) {
        void appStateListener.then((l) => l.remove())
      }
    }
  }, [initialized, autoCheckUpdates])

  useEffect(() => {
    if (!Capacitor.isNativePlatform()) return
    const handle = CapApp.addListener('backButton', ({ canGoBack }) => {
      const store = useAppStore.getState()
      // Never minimize away from an active high-privilege approval prompt
      if (store.pendingApprovals.length > 0) {
        return
      }
      // Allow top-most registered modals/popovers/lightboxes to consume back first
      if (dispatchBackHandlers()) {
        return
      }
      if (store.closeTopOverlay()) {
        return
      }
      if (store.activeTab !== 'chat') {
        store.setActiveTab('chat')
        return
      }
      if (canGoBack) {
        window.history.back()
      } else {
        void CapApp.minimizeApp()
      }
    })
    return () => {
      void handle.then((l) => l.remove())
    }
  }, [])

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
        <div className="chatone-card max-w-md rounded-2xl border-rose-300/60 p-6 dark:border-rose-900/60">
          <h1 className="text-base font-semibold text-rose-600 dark:text-rose-400">
            ChatOne 初始化失败
          </h1>
          <p className="mt-2 text-xs text-stone-500 dark:text-zinc-400">{bootError}</p>
          <button
            type="button"
            onClick={runBootstrap}
            className="chatone-btn-primary mt-4 inline-flex items-center gap-1.5 rounded-xl px-4 py-1.5 text-xs font-medium"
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
        <Loader2 className="h-6 w-6 animate-spin" style={{ color: 'var(--accent)' }} />
        <span className="text-xs font-medium tracking-wide">正在加载 ChatOne 工作区...</span>
      </div>
    )
  }

  const ua = typeof navigator !== 'undefined' ? navigator.userAgent : ''
  const isWin = /Windows/i.test(ua)
  const isMac = /Macintosh|Mac OS/i.test(ua)
  const desktop = isDesktopRuntime()
  const showCustomTitleBar = desktop && (isWin || isMac)
  const activeConvTitle =
    activeTab === 'chat'
      ? activeConvTitleMeta || '对话工作台'
      : activeTab === 'presets'
        ? '提示词与助手预设中心'
        : activeTab === 'knowledge'
          ? '本地知识库 (RAG)'
          : activeTab === 'mcp'
            ? 'MCP 工具服务器'
            : '应用设置'

  return (
    <div
      className={cn(
        'chatone-shell flex h-[100dvh] w-screen flex-col overflow-hidden bg-[var(--bg-app)] text-[var(--text-primary)]',
        !desktop && 'chatone-safe-top'
      )}
    >
      {showCustomTitleBar && (
        <div
          className={cn(
            'chatone-titlebar drag-region flex h-8 shrink-0 items-center justify-between border-b border-[var(--border-subtle)] bg-[var(--bg-rail)]/90 px-3 text-[11px] select-none backdrop-blur-md',
            isMac && 'pl-20',
            isWin && 'pr-[140px]'
          )}
        >
          <div className="flex items-center gap-2 min-w-0">
            <span className="chatone-brand-badge inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-md">
              <Sparkles className="h-2.5 w-2.5" />
            </span>
            <span className="font-semibold tracking-tight text-[var(--text-primary)]">ChatOne</span>
            <span className="text-[var(--text-muted)]">/</span>
            <span className="truncate text-[var(--text-secondary)]">{activeConvTitle}</span>
            {activePack && activePack.id !== 'default' && (
              <span className="chatone-accent-pill hidden sm:inline-flex items-center rounded-full border px-1.5 py-0.2 text-[10px]">
                {activePack.name}
              </span>
            )}
          </div>

          <button
            type="button"
            onClick={() => setQuickSwitcherOpen(true)}
            title="快速切换对话、页面或预设 (Ctrl+K)"
            className="no-drag flex items-center gap-1.5 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)]/80 px-2.5 py-0.5 text-[11px] text-[var(--text-muted)] hover:border-[var(--accent)]/40 hover:text-[var(--text-primary)] transition-colors"
          >
            <Search className="h-3 w-3" />
            <span className="hidden sm:inline">快速跳转</span>
            <kbd className="rounded bg-[var(--bg-muted)] px-1 text-[10px] font-mono">Ctrl+K</kbd>
          </button>
        </div>
      )}

      <div className="flex min-h-0 flex-1 overflow-hidden">
        <Sidebar />
        <main className="chatone-main relative flex min-w-0 flex-1 overflow-hidden">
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
      </div>
      {/* Mobile Bottom Navigation Bar (<768px) */}
      <nav className="chatone-safe-bottom md:hidden flex shrink-0 items-center justify-around border-t border-[var(--border-subtle)] bg-[var(--bg-rail)]/95 px-2 py-1 backdrop-blur-md z-30">
        {MOBILE_TABS.map((item) => {
          const Icon = item.icon
          const active = activeTab === item.id
          const hasUpdateBadge = item.id === 'settings' && hasAppUpdateBadge && !isWebRuntime()
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => setActiveTab(item.id)}
              className={cn(
                'relative flex flex-1 flex-col items-center justify-center gap-0.5 rounded-xl py-1.5 text-[10px] font-medium transition-colors',
                active ? 'chatone-nav-active' : 'text-[var(--text-muted)]'
              )}
            >
              <span className="relative">
                <Icon className="h-4 w-4" />
                {hasUpdateBadge && (
                  <span className="absolute -right-1 -top-0.5 h-2 w-2 rounded-full bg-amber-500 ring-2 ring-[var(--bg-rail)]" />
                )}
              </span>
              <span>{item.label}</span>
            </button>
          )
        })}
      </nav>
      <QuickSwitcher />
      <ApiSetupModal />
      <ApprovalModal />
      <SubagentModal />
      {pwaUpdateAction && (
        <div className="fixed bottom-16 left-1/2 z-[60] flex max-w-[92vw] -translate-x-1/2 items-center gap-3 rounded-2xl border border-teal-500/40 bg-[var(--bg-elevated)] px-4 py-2.5 text-xs shadow-xl backdrop-blur-md md:bottom-5">
          <RefreshCw className="h-4 w-4 shrink-0 text-teal-600 dark:text-teal-400" />
          <span className="text-[var(--text-primary)]">发现新网页版本，刷新后生效</span>
          <button
            type="button"
            onClick={() => pwaUpdateAction()}
            className="chatone-btn-primary shrink-0 rounded-lg px-3 py-1 text-xs font-medium"
          >
            立即刷新
          </button>
          <button
            type="button"
            onClick={() => setPwaUpdateAction(null)}
            aria-label="稍后提醒"
            className="rounded-md p-1 text-[var(--text-muted)] hover:bg-[var(--bg-muted)] hover:text-[var(--text-primary)]"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}
      {!pwaUpdateAction && pwaOfflineReady && (
        <div className="fixed bottom-16 left-1/2 z-[60] flex max-w-[92vw] -translate-x-1/2 items-center gap-2 rounded-2xl border border-emerald-500/35 bg-[var(--bg-elevated)] px-4 py-2 text-xs text-emerald-700 shadow-lg backdrop-blur-md dark:text-emerald-300 md:bottom-5">
          <span>网页应用已缓存，支持离线打开外壳</span>
        </div>
      )}
    </div>
  )
}
