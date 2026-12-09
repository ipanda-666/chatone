import { useEffect, useState } from 'react'
import { Loader2 } from 'lucide-react'
import { useAppStore } from '@/store/useAppStore'
import { Sidebar } from '@/components/layout/Sidebar'
import { ChatView } from '@/components/chat/ChatView'
import { CompareView } from '@/components/compare/CompareView'
import { PresetsView } from '@/components/presets/PresetsView'
import { KnowledgeView } from '@/components/knowledge/KnowledgeView'
import { MCPView } from '@/components/mcp/MCPView'
import { SettingsView } from '@/components/settings/SettingsView'
import { QuickSwitcher } from '@/components/modals/QuickSwitcher'
import { ApprovalModal } from '@/components/modals/ApprovalModal'

export default function App() {
  const initialized = useAppStore((s) => s.initialized)
  const activeTab = useAppStore((s) => s.activeTab)
  const theme = useAppStore((s) => s.settings.theme)
  const fontSize = useAppStore((s) => s.settings.fontSize)
  const bootstrap = useAppStore((s) => s.bootstrap)
  const setQuickSwitcherOpen = useAppStore((s) => s.setQuickSwitcherOpen)

  const [bootError, setBootError] = useState<string | null>(null)

  useEffect(() => {
    bootstrap().catch((err) => {
      setBootError(err instanceof Error ? err.message : String(err))
    })
  }, [bootstrap])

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
    document.documentElement.dataset.fontSize = fontSize
  }, [fontSize])

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        const currentlyOpen = useAppStore.getState().quickSwitcherOpen
        setQuickSwitcherOpen(!currentlyOpen)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [setQuickSwitcherOpen])

  if (bootError) {
    return (
      <div className="flex h-screen w-screen flex-col items-center justify-center bg-zinc-50 p-6 text-center text-zinc-900 dark:bg-zinc-950 dark:text-zinc-100">
        <div className="max-w-md rounded-2xl border border-rose-200 bg-white p-6 shadow-sm dark:border-rose-900/60 dark:bg-zinc-900">
          <h1 className="text-base font-semibold text-rose-600 dark:text-rose-400">
            ChatPP 初始化失败
          </h1>
          <p className="mt-2 text-xs text-zinc-500 dark:text-zinc-400">{bootError}</p>
        </div>
      </div>
    )
  }

  if (!initialized) {
    return (
      <div className="flex h-screen w-screen flex-col items-center justify-center gap-3 bg-zinc-50 text-zinc-700 dark:bg-zinc-950 dark:text-zinc-300">
        <Loader2 className="h-6 w-6 animate-spin text-indigo-500" />
        <span className="text-xs font-medium">正在加载 ChatPP 工作区...</span>
      </div>
    )
  }

  return (
    <div className="flex h-screen w-screen overflow-hidden bg-zinc-50 text-zinc-900 dark:bg-zinc-950 dark:text-zinc-100">
      <Sidebar />
      <main className="min-w-0 flex-1 overflow-hidden">
        {activeTab === 'chat' && <ChatView />}
        {activeTab === 'compare' && <CompareView />}
        {activeTab === 'presets' && <PresetsView />}
        {activeTab === 'knowledge' && <KnowledgeView />}
        {activeTab === 'mcp' && <MCPView />}
        {activeTab === 'settings' && <SettingsView />}
      </main>
      <QuickSwitcher />
      <ApprovalModal />
    </div>
  )
}
