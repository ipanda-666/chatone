import React, { useEffect, useId, useMemo, useRef, useState } from 'react'
import { Check, Code2, Copy, Eye, Maximize2, Play, Sparkles } from 'lucide-react'
import { useAppStore } from '@/store/useAppStore'
import { hasInteractiveHtmlFeatures } from '@/lib/displayPipeline'
import { cn } from '@/lib/utils'

interface InlineHtmlCardProps {
  html: string
  label?: string
  conversationId?: string
  defaultCollapsed?: boolean
}

interface HostThemeTokens {
  isDark: boolean
  bgApp: string
  surface: string
  mutedBg: string
  border: string
  text: string
  textSecondary: string
  textMuted: string
  accent: string
  accentHover: string
  accentSoft: string
}

function readHostTokens(fallbackDark: boolean): HostThemeTokens {
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    return {
      isDark: fallbackDark,
      bgApp: fallbackDark ? '#0b0d11' : '#f6f4ef',
      surface: fallbackDark ? '#171b24' : '#ffffff',
      mutedBg: fallbackDark ? '#1e232f' : '#eae6dd',
      border: fallbackDark ? 'rgba(255,255,255,0.1)' : 'rgba(28,25,23,0.1)',
      text: fallbackDark ? '#f3f4f6' : '#1c1917',
      textSecondary: fallbackDark ? '#a8a29e' : '#57534e',
      textMuted: fallbackDark ? '#8b93a1' : '#78716c',
      accent: fallbackDark ? '#14b8a6' : '#0f766e',
      accentHover: fallbackDark ? '#2dd4bf' : '#0d665f',
      accentSoft: fallbackDark ? 'rgba(20,184,166,0.15)' : 'rgba(15,118,110,0.1)'
    }
  }
  const root = document.documentElement
  const cs = getComputedStyle(root)
  const pick = (name: string, fb: string) => cs.getPropertyValue(name).trim() || fb
  const isDark = root.classList.contains('dark')
  return {
    isDark,
    bgApp: pick('--bg-app', isDark ? '#0b0d11' : '#f6f4ef'),
    surface: pick('--bg-surface', isDark ? '#171b24' : '#ffffff'),
    mutedBg: pick('--bg-muted', isDark ? '#1e232f' : '#eae6dd'),
    border: pick('--border-subtle', isDark ? 'rgba(255,255,255,0.1)' : 'rgba(28,25,23,0.1)'),
    text: pick('--text-primary', isDark ? '#f3f4f6' : '#1c1917'),
    textSecondary: pick('--text-secondary', isDark ? '#a8a29e' : '#57534e'),
    textMuted: pick('--text-muted', isDark ? '#8b93a1' : '#78716c'),
    accent: pick('--accent', isDark ? '#14b8a6' : '#0f766e'),
    accentHover: pick('--accent-hover', isDark ? '#2dd4bf' : '#0d665f'),
    accentSoft: pick('--accent-soft', isDark ? 'rgba(20,184,166,0.15)' : 'rgba(15,118,110,0.1)')
  }
}

function stripDangerousHtml(raw: string): string {
  return raw
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<(?:iframe|object|embed|base|meta\s+http-equiv=["']refresh["'])[\s\S]*?>/gi, '')
    .replace(/<\/(?:iframe|object|embed)>/gi, '')
    .replace(/\son[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    .replace(/javascript:/gi, '')
}

function buildInlineSrcDoc(
  rawHtml: string,
  tokens: HostThemeTokens,
  allowScripts: boolean,
  frameId: string
): string {
  const cleaned = allowScripts ? rawHtml : stripDangerousHtml(rawHtml)
  const hasFullDoc = /<!doctype|<html[\s>]/i.test(cleaned)

  const csp = allowScripts
    ? `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline' data:; script-src 'unsafe-inline'; img-src data: blob: https: http:; font-src data:;">`
    : `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline' data:; img-src data: blob: https: http:; font-src data:;">`

  const baseStyle = `
    <style data-chatone-base>
      :root {
        color-scheme: ${tokens.isDark ? 'dark' : 'light'};
        --bg-app: ${tokens.bgApp};
        --bg-surface: ${tokens.surface};
        --bg-muted: ${tokens.mutedBg};
        --border-subtle: ${tokens.border};
        --text-primary: ${tokens.text};
        --text-secondary: ${tokens.textSecondary};
        --text-muted: ${tokens.textMuted};
        --accent: ${tokens.accent};
        --accent-hover: ${tokens.accentHover};
        --accent-soft: ${tokens.accentSoft};
        --chatone-bg: ${tokens.bgApp};
        --chatone-text: ${tokens.text};
        --chatone-text-secondary: ${tokens.textSecondary};
        --chatone-muted: ${tokens.mutedBg};
        --chatone-muted-text: ${tokens.textMuted};
        --chatone-surface: ${tokens.surface};
        --chatone-border: ${tokens.border};
        --chatone-accent: ${tokens.accent};
        --chatone-accent-hover: ${tokens.accentHover};
        --chatone-accent-soft: ${tokens.accentSoft};
      }
      *, *::before, *::after { box-sizing: border-box; }
      html, body {
        margin: 0;
        padding: 0;
        height: auto !important;
        min-height: 0 !important;
        background: transparent;
        color: ${tokens.text};
        font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', 'PingFang SC', 'Microsoft YaHei', sans-serif;
        font-size: 14px;
        line-height: 1.6;
        overflow: hidden;
      }
      #chatone-card-root {
        width: 100%;
        overflow-x: auto;
      }
      img { max-width: 100%; height: auto; }
      button[data-chatone-send], button[data-chatone-fill] { cursor: pointer; }
    </style>
  `

  const runtimeBridgeScript = allowScripts
    ? `<script>
        (function(){
          var id = ${JSON.stringify(frameId)};
          function sendHeight() {
            var root = document.getElementById('chatone-card-root') || document.body;
            var h = Math.max(
              root ? root.scrollHeight : 0,
              document.body ? document.body.scrollHeight : 0,
              document.documentElement ? document.documentElement.scrollHeight : 0
            );
            parent.postMessage({ type: 'chatone-frame-height', id: id, height: h }, '*');
          }
          function dispatchCardAction(action, text) {
            if (typeof text !== 'string' || !text.trim()) return;
            parent.postMessage({ type: 'chatone-action', id: id, action: action, text: text }, '*');
          }
          window.chatone = {
            send: function(text) { dispatchCardAction('send', String(text || '')); },
            fill: function(text) { dispatchCardAction('fill', String(text || '')); },
            copy: function(text) { dispatchCardAction('copy', String(text || '')); },
            resize: sendHeight
          };
          document.addEventListener('click', function(ev) {
            var el = ev.target && ev.target.closest ? ev.target.closest('[data-chatone-send],[data-chatone-fill]') : null;
            if (!el) return;
            var sendVal = el.getAttribute('data-chatone-send');
            if (sendVal !== null) {
              ev.preventDefault();
              dispatchCardAction('send', sendVal || el.textContent || '');
              return;
            }
            var fillVal = el.getAttribute('data-chatone-fill');
            if (fillVal !== null) {
              ev.preventDefault();
              dispatchCardAction('fill', fillVal || el.textContent || '');
            }
          });
          if (typeof ResizeObserver !== 'undefined') {
            var ro = new ResizeObserver(sendHeight);
            ro.observe(document.documentElement);
            if (document.body) ro.observe(document.body);
          }
          if (typeof MutationObserver !== 'undefined') {
            var mo = new MutationObserver(sendHeight);
            mo.observe(document.documentElement, { childList: true, subtree: true, attributes: true });
          }
          window.addEventListener('transitionend', sendHeight);
          window.addEventListener('load', sendHeight);
          setTimeout(sendHeight, 30);
          setTimeout(sendHeight, 160);
          setTimeout(sendHeight, 450);
        })();
      </script>`
    : ''

  if (hasFullDoc) {
    if (/<head[\s>]/i.test(cleaned)) {
      return cleaned.replace(/<head([^>]*)>/i, `<head$1>${csp}${baseStyle}`) + runtimeBridgeScript
    }
    return `${csp}${baseStyle}${cleaned}${runtimeBridgeScript}`
  }

  return `<!doctype html>
<html>
<head>
<meta charset="utf-8" />
${csp}
${baseStyle}
</head>
<body>
<div id="chatone-card-root">${cleaned}</div>
${runtimeBridgeScript}
</body>
</html>`
}

export const InlineHtmlCard: React.FC<InlineHtmlCardProps> = ({
  html,
  label = '美化卡片',
  conversationId,
  defaultCollapsed = false
}) => {
  const theme = useAppStore((s) => s.settings.theme)
  const themePackId = useAppStore((s) => s.settings.themePackId)
  const globalCustomCss = useAppStore((s) => s.settings.customCss)
  const allowInlineScripts = useAppStore((s) => s.settings.allowInlineScripts ?? false)
  const updateSettings = useAppStore((s) => s.updateSettings)
  const openArtifact = useAppStore((s) => s.openArtifact)
  const sendMessage = useAppStore((s) => s.sendMessage)
  const requestComposerInsert = useAppStore((s) => s.requestComposerInsert)

  const frameId = useId()
  const iframeRef = useRef<HTMLIFrameElement | null>(null)
  const resizeObsRef = useRef<ResizeObserver | null>(null)
  const mutObsRef = useRef<MutationObserver | null>(null)
  const copyTimerRef = useRef<number | null>(null)
  const toastTimerRef = useRef<number | null>(null)

  const [manualExpanded, setManualExpanded] = useState(false)
  const [showSource, setShowSource] = useState(false)
  const [copied, setCopied] = useState(false)
  const [actionToast, setActionToast] = useState<string | null>(null)
  const [frameHeight, setFrameHeight] = useState<number>(64)
  const [systemIsDark, setSystemIsDark] = useState(() =>
    typeof window !== 'undefined' ? window.matchMedia('(prefers-color-scheme: dark)').matches : false
  )
  const [hostTokens, setHostTokens] = useState<HostThemeTokens>(() =>
    readHostTokens(
      typeof window !== 'undefined' ? window.matchMedia('(prefers-color-scheme: dark)').matches : false
    )
  )

  const isCollapsed = defaultCollapsed && !manualExpanded
  const hasScripts = useMemo(() => hasInteractiveHtmlFeatures(html), [html])

  useEffect(() => {
    const media = window.matchMedia('(prefers-color-scheme: dark)')
    const onChange = () => setSystemIsDark(media.matches)
    onChange()
    media.addEventListener('change', onChange)
    return () => {
      media.removeEventListener('change', onChange)
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current)
      if (toastTimerRef.current) clearTimeout(toastTimerRef.current)
      resizeObsRef.current?.disconnect()
      mutObsRef.current?.disconnect()
    }
  }, [])

  // Re-read computed CSS tokens after App.tsx updates theme/pack/custom styles
  useEffect(() => {
    const fallbackDark = theme === 'dark' || (theme === 'system' && systemIsDark)
    const raf = requestAnimationFrame(() => {
      setHostTokens(readHostTokens(fallbackDark))
    })
    return () => cancelAnimationFrame(raf)
  }, [theme, themePackId, globalCustomCss, systemIsDark])

  const srcDoc = useMemo(
    () => (isCollapsed ? '' : buildInlineSrcDoc(html, hostTokens, allowInlineScripts, frameId)),
    [isCollapsed, html, hostTokens, allowInlineScripts, frameId]
  )

  const showToastMsg = (msg: string) => {
    setActionToast(msg)
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current)
    toastTimerRef.current = window.setTimeout(() => setActionToast(null), 2000)
  }

  const handleCardAction = (action: string, rawText: string) => {
    const text = rawText.trim().slice(0, 8000)
    if (!text) return
    const targetConvId = conversationId || useAppStore.getState().activeConversationId
    if (action === 'send' && targetConvId) {
      showToastMsg('已发送卡片指令')
      void sendMessage(targetConvId, text).catch((err) => {
        showToastMsg(err instanceof Error ? err.message : '发送失败')
      })
    } else if (action === 'fill') {
      requestComposerInsert(text)
      showToastMsg('已填入输入框')
    } else if (action === 'copy') {
      void navigator.clipboard.writeText(text).then(() => showToastMsg('已复制')).catch(() => {})
    }
  }

  // Listen to height & action messages from sandboxed script iframe
  useEffect(() => {
    if (!allowInlineScripts || showSource) return
    const onMsg = (ev: MessageEvent) => {
      if (ev.source !== iframeRef.current?.contentWindow) return
      const data = ev.data as {
        type?: string
        id?: string
        height?: number
        action?: string
        text?: string
      } | null
      if (!data || data.id !== frameId) return
      if (data.type === 'chatone-frame-height' && typeof data.height === 'number') {
        const clamped = Math.max(24, Math.min(2400, Math.ceil(data.height)))
        setFrameHeight(clamped)
      } else if (data.type === 'chatone-action' && typeof data.action === 'string' && typeof data.text === 'string') {
        handleCardAction(data.action, data.text)
      }
    }
    window.addEventListener('message', onMsg)
    return () => window.removeEventListener('message', onMsg)
  }, [allowInlineScripts, frameId, showSource, conversationId])

  // Static mode measurement & declarative [data-chatone-send]/[data-chatone-fill] support
  const measureStaticHeight = () => {
    if (allowInlineScripts) return
    const doc = iframeRef.current?.contentDocument
    if (!doc) return
    const root = doc.getElementById('chatone-card-root') ?? doc.body
    const h = Math.max(
      root?.scrollHeight ?? 0,
      doc.body?.scrollHeight ?? 0,
      doc.documentElement?.scrollHeight ?? 0
    )
    if (h > 0) {
      setFrameHeight(Math.max(24, Math.min(2400, Math.ceil(h))))
    }
  }

  useEffect(() => {
    if (allowInlineScripts || showSource) return
    const timer = window.setTimeout(measureStaticHeight, 60)
    return () => clearTimeout(timer)
  }, [srcDoc, allowInlineScripts, showSource])

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(html)
      setCopied(true)
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current)
      copyTimerRef.current = window.setTimeout(() => setCopied(false), 1800)
    } catch {
      // ignore
    }
  }

  if (isCollapsed) {
    return (
      <div className="my-2 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-dashed border-[var(--border-subtle)] bg-[var(--bg-muted)]/35 px-3 py-2 text-xs text-[var(--text-secondary)]">
        <div className="flex min-w-0 items-center gap-1.5">
          <Sparkles className="h-3.5 w-3.5 shrink-0" style={{ color: 'var(--accent)' }} />
          <span className="truncate font-medium">{label}</span>
          <span className="shrink-0 text-[10px] text-[var(--text-muted)]">（早期消息已自动折叠）</span>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          <button
            type="button"
            onClick={() => openArtifact(label, 'html', html)}
            className="rounded-lg border border-[var(--border-subtle)] px-2 py-0.5 text-[11px] hover:bg-[var(--bg-surface)]"
          >
            侧栏查看
          </button>
          <button
            type="button"
            onClick={() => setManualExpanded(true)}
            className="chatone-btn-primary rounded-lg px-2.5 py-0.5 text-[11px] font-medium"
          >
            展开卡片
          </button>
        </div>
      </div>
    )
  }

  return (
    <div className="group/card relative my-2.5 overflow-hidden rounded-xl border border-[var(--border-subtle)]/80 bg-transparent">
      {/* Top-right floating minimal action pill (always visible on touch devices without hover) */}
      <div
        className={cn(
          'absolute right-2 top-2 z-10 flex items-center gap-1 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)]/92 px-1.5 py-0.5 text-[11px] text-[var(--text-muted)] shadow-sm backdrop-blur-md transition-opacity',
          showSource || actionToast || (hasScripts && !allowInlineScripts)
            ? 'opacity-100'
            : 'opacity-0 [@media(hover:none)]:opacity-90 group-hover/card:opacity-100 focus-within:opacity-100'
        )}
      >
        {actionToast && (
          <span className="inline-flex items-center gap-1 px-1.5 text-[10px] font-medium text-emerald-600 dark:text-emerald-400">
            <Check className="h-3 w-3" />
            {actionToast}
          </span>
        )}

        {hasScripts && !allowInlineScripts && (
          <button
            type="button"
            onClick={() => void updateSettings({ allowInlineScripts: true })}
            title="该卡片包含 JS 交互脚本，当前为静态安全模式，点击即可开启沙箱交互"
            className="inline-flex items-center gap-1 rounded-full bg-amber-500/15 px-2 py-0.5 text-[10px] font-medium text-amber-700 hover:bg-amber-500/25 dark:text-amber-300"
          >
            <Play className="h-2.5 w-2.5" />
            <span>含交互脚本 · 点击启用</span>
          </button>
        )}

        <span className="hidden sm:inline-flex items-center gap-1 px-1 text-[10px] font-medium text-[var(--text-secondary)]">
          <Sparkles className="h-2.5 w-2.5" style={{ color: 'var(--accent)' }} />
          {label}
        </span>

        <button
          type="button"
          onClick={() => setShowSource((v) => !v)}
          title={showSource ? '查看渲染效果' : '查看 H5 源码'}
          className="inline-flex items-center gap-1 rounded-full px-1.5 py-0.5 hover:bg-black/5 dark:hover:bg-white/10 hover:text-[var(--text-primary)]"
        >
          {showSource ? <Eye className="h-3 w-3" /> : <Code2 className="h-3 w-3" />}
          <span className="hidden sm:inline">{showSource ? '渲染' : '源码'}</span>
        </button>

        <button
          type="button"
          onClick={() => openArtifact(label, 'html', html)}
          className="inline-flex items-center rounded-full p-1 hover:bg-black/5 dark:hover:bg-white/10 hover:text-[var(--text-primary)]"
          title="在右侧预览抽屉中打开"
        >
          <Maximize2 className="h-3 w-3" />
        </button>

        <button
          type="button"
          onClick={() => void handleCopy()}
          className="inline-flex items-center rounded-full p-1 hover:bg-black/5 dark:hover:bg-white/10 hover:text-[var(--text-primary)]"
          title="复制 HTML/CSS"
        >
          {copied ? <Check className="h-3 w-3 text-emerald-500" /> : <Copy className="h-3 w-3" />}
        </button>
      </div>

      {showSource ? (
        <pre className="!m-0 max-h-96 overflow-auto bg-[#0d1117] p-3 pt-9 text-xs font-mono text-zinc-200">
          <code>{html}</code>
        </pre>
      ) : (
        <iframe
          ref={iframeRef}
          title={label}
          srcDoc={srcDoc}
          sandbox={allowInlineScripts ? 'allow-scripts' : 'allow-same-origin'}
          onLoad={() => {
            measureStaticHeight()
            if (!allowInlineScripts) {
              resizeObsRef.current?.disconnect()
              mutObsRef.current?.disconnect()
              const doc = iframeRef.current?.contentDocument
              if (doc) {
                if (typeof ResizeObserver !== 'undefined') {
                  const ro = new ResizeObserver(measureStaticHeight)
                  ro.observe(doc.documentElement)
                  if (doc.body) ro.observe(doc.body)
                  resizeObsRef.current = ro
                }
                if (typeof MutationObserver !== 'undefined') {
                  const mo = new MutationObserver(measureStaticHeight)
                  mo.observe(doc.documentElement, {
                    childList: true,
                    subtree: true,
                    attributes: true
                  })
                  mutObsRef.current = mo
                }
                // Declarative zero-JS interactive choice buttons
                doc.addEventListener('click', (ev) => {
                  const target = ev.target as HTMLElement | null
                  const el = target?.closest?.('[data-chatone-send],[data-chatone-fill]') as HTMLElement | null
                  if (!el) return
                  const sendVal = el.getAttribute('data-chatone-send')
                  if (sendVal !== null) {
                    ev.preventDefault()
                    handleCardAction('send', sendVal || el.textContent || '')
                    return
                  }
                  const fillVal = el.getAttribute('data-chatone-fill')
                  if (fillVal !== null) {
                    ev.preventDefault()
                    handleCardAction('fill', fillVal || el.textContent || '')
                  }
                })
              }
            }
          }}
          style={{ height: `${frameHeight}px` }}
          className="block w-full border-0 bg-transparent"
        />
      )}
    </div>
  )
}
