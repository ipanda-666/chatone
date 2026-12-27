import React, { useEffect, useId, useMemo, useRef, useState } from 'react'
import { AlertTriangle, Check, Code2, Copy, Eye, Image as ImageIcon, Maximize2, Play, ShieldOff, Sparkles } from 'lucide-react'
import { useAppStore } from '@/store/useAppStore'
import { hasInteractiveHtmlFeatures } from '@/lib/displayPipeline'
import { cn } from '@/lib/utils'

interface InlineHtmlCardProps {
  html: string
  label?: string
  conversationId?: string
  defaultCollapsed?: boolean
  readOnlyPreview?: boolean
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

function escapeCssValue(value: string): string {
  return value
    .replace(/[\u0000-\u001f\u007f\u2028\u2029]+/g, ' ')
    .replace(/</g, '\\3c ')
    .replace(/}/g, '\\7d ')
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

const FORBIDDEN_STATIC_TAGS = new Set([
  'script',
  'noscript',
  'iframe',
  'frame',
  'frameset',
  'object',
  'embed',
  'applet',
  'form',
  'base',
  'link',
  'template',
  'portal',
  'foreignobject'
])

const URL_ATTRS = new Set([
  'href',
  'src',
  'xlink:href',
  'formaction',
  'action',
  'background',
  'poster',
  'data',
  'codebase'
])

function isDangerousUrlValue(rawValue: string): boolean {
  const normalized = rawValue.replace(/[\u0000-\u0020\u007f-\u009f]+/g, '').toLowerCase()
  return (
    normalized.startsWith('javascript:') ||
    normalized.startsWith('vbscript:') ||
    normalized.startsWith('data:text/html') ||
    normalized.startsWith('data:application/xhtml')
  )
}

function sanitizeDomNode(node: Node): void {
  const children = Array.from(node.childNodes)
  for (const child of children) {
    if (child.nodeType === Node.COMMENT_NODE) {
      child.parentNode?.removeChild(child)
      continue
    }
    if (child.nodeType !== Node.ELEMENT_NODE) continue
    const el = child as Element
    const tag = el.tagName.toLowerCase()

    if (
      FORBIDDEN_STATIC_TAGS.has(tag) ||
      (tag === 'meta' && el.hasAttribute('http-equiv'))
    ) {
      el.parentNode?.removeChild(el)
      continue
    }

    const attrs = Array.from(el.attributes)
    for (const attr of attrs) {
      const name = attr.name.toLowerCase()
      if (name.startsWith('on') || name === 'srcdoc') {
        el.removeAttribute(attr.name)
        continue
      }
      if (URL_ATTRS.has(name) && isDangerousUrlValue(attr.value)) {
        el.removeAttribute(attr.name)
        continue
      }
      if (name === 'srcset') {
        const candidates = attr.value.split(',')
        if (candidates.some((item) => isDangerousUrlValue(item))) {
          el.removeAttribute(attr.name)
          continue
        }
      }
      if (name === 'style' && /expression\s*\(|javascript:|vbscript:|behavior\s*:/i.test(attr.value)) {
        el.removeAttribute(attr.name)
      }
    }

    if (tag === 'style' && el.textContent) {
      el.textContent = el.textContent
        .replace(/<\/style/gi, '\\3c /style')
        .replace(/expression\s*\(/gi, 'invalid(')
        .replace(/(?:javascript|vbscript)\s*:/gi, 'invalid:')
      continue
    }

    sanitizeDomNode(el)
  }
}

function stripDangerousHtml(raw: string, hasFullDoc: boolean): string {
  if (typeof DOMParser === 'undefined') {
    return ''
  }
  const parser = new DOMParser()
  const doc = parser.parseFromString(raw, 'text/html')
  sanitizeDomNode(doc.head)
  sanitizeDomNode(doc.body)
  if (hasFullDoc) {
    const doctype = doc.doctype ? `<!doctype ${doc.doctype.name}>\n` : '<!doctype html>\n'
    return `${doctype}${doc.documentElement.outerHTML}`
  }
  return `${doc.head.innerHTML}${doc.body.innerHTML}`
}

function estimateStaticCardHeight(rawHtml: string): number {
  const heightMatch = /(?:min-height|height)\s*:\s*(\d{2,4})px/i.exec(rawHtml)
  if (heightMatch) {
    const hinted = Number(heightMatch[1])
    if (Number.isFinite(hinted) && hinted >= 80) {
      return Math.max(120, Math.min(560, hinted + 32))
    }
  }
  const textOnly = rawHtml
    .replace(/<style[\s\S]*?<\/style>/gi, '')
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<[^>]+>/g, '\n')
    .replace(/\n{2,}/g, '\n')
    .trim()
  const lines = textOnly ? textOnly.split('\n').length : 3
  const estimated = 64 + lines * 22 + Math.floor(textOnly.length / 65) * 18
  return Math.max(140, Math.min(480, estimated))
}

function buildInlineSrcDoc(
  rawHtml: string,
  tokens: HostThemeTokens,
  allowScripts: boolean,
  allowExternalImages: boolean,
  frameId: string
): string {
  const hasFullDoc = /<!doctype|<html[\s>]/i.test(rawHtml)
  const cleaned = allowScripts ? rawHtml : stripDangerousHtml(rawHtml, hasFullDoc)

  const imgSrc = allowExternalImages ? `'self' data: blob: https: http:` : `'self' data: blob:`
  const csp = allowScripts
    ? `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline' data:; script-src 'unsafe-inline'; img-src ${imgSrc}; font-src data:;">`
    : `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline' data:; script-src 'none'; img-src ${imgSrc}; font-src data:;">`

  const safeBgApp = escapeCssValue(tokens.bgApp)
  const safeSurface = escapeCssValue(tokens.surface)
  const safeMutedBg = escapeCssValue(tokens.mutedBg)
  const safeBorder = escapeCssValue(tokens.border)
  const safeText = escapeCssValue(tokens.text)
  const safeTextSecondary = escapeCssValue(tokens.textSecondary)
  const safeTextMuted = escapeCssValue(tokens.textMuted)
  const safeAccent = escapeCssValue(tokens.accent)
  const safeAccentHover = escapeCssValue(tokens.accentHover)
  const safeAccentSoft = escapeCssValue(tokens.accentSoft)

  const baseStyle = `
    <style data-chatone-base>
      :root {
        color-scheme: ${tokens.isDark ? 'dark' : 'light'};
        --bg-app: ${safeBgApp};
        --bg-surface: ${safeSurface};
        --bg-muted: ${safeMutedBg};
        --border-subtle: ${safeBorder};
        --text-primary: ${safeText};
        --text-secondary: ${safeTextSecondary};
        --text-muted: ${safeTextMuted};
        --accent: ${safeAccent};
        --accent-hover: ${safeAccentHover};
        --accent-soft: ${safeAccentSoft};
        --chatone-bg: ${safeBgApp};
        --chatone-text: ${safeText};
        --chatone-text-secondary: ${safeTextSecondary};
        --chatone-muted: ${safeMutedBg};
        --chatone-muted-text: ${safeTextMuted};
        --chatone-surface: ${safeSurface};
        --chatone-border: ${safeBorder};
        --chatone-accent: ${safeAccent};
        --chatone-accent-hover: ${safeAccentHover};
        --chatone-accent-soft: ${safeAccentSoft};
      }
      *, *::before, *::after { box-sizing: border-box; }
      html, body {
        margin: 0;
        padding: 0;
        height: auto !important;
        min-height: 0 !important;
        background: transparent;
        color: ${safeText};
        font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', 'PingFang SC', 'Microsoft YaHei', sans-serif;
        font-size: 14px;
        line-height: 1.6;
        overflow: auto;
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
    if (/<head\b[^>]*>/i.test(cleaned)) {
      const injected = cleaned.replace(
        /<head\b([^>]*)>/i,
        (_match, attrs: string) => `<head${attrs}>${csp}${baseStyle}`
      )
      return `${injected}${runtimeBridgeScript}`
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
  defaultCollapsed = false,
  readOnlyPreview = false
}) => {
  const theme = useAppStore((s) => s.settings.theme)
  const themePackId = useAppStore((s) => s.settings.themePackId)
  const globalCustomCss = useAppStore((s) => s.settings.customCss)
  const activeConvCustomCss = useAppStore((s) => {
    const id = conversationId || s.activeConversationId
    return id ? s.conversations.find((c) => c.id === id)?.settings.customCss : undefined
  })
  const allowInlineScripts = useAppStore((s) => s.settings.allowInlineScripts ?? false)
  const updateSettings = useAppStore((s) => s.updateSettings)
  const openArtifact = useAppStore((s) => s.openArtifact)
  const sendMessage = useAppStore((s) => s.sendMessage)
  const requestComposerInsert = useAppStore((s) => s.requestComposerInsert)

  const frameId = useId()
  const iframeRef = useRef<HTMLIFrameElement | null>(null)
  const copyTimerRef = useRef<number | null>(null)
  const toastTimerRef = useRef<number | null>(null)
  const dragCleanupRef = useRef<(() => void) | null>(null)

  const [manualExpanded, setManualExpanded] = useState(false)
  const [showSource, setShowSource] = useState(false)
  const [copied, setCopied] = useState(false)
  const [actionToast, setActionToast] = useState<string | null>(null)
  const [scriptAllowedThisCard, setScriptAllowedThisCard] = useState(false)
  const [scriptChoiceOpen, setScriptChoiceOpen] = useState(false)
  const [allowExternalImages, setAllowExternalImages] = useState(false)
  const [pendingSend, setPendingSend] = useState<{ text: string; targetConvId: string } | null>(null)
  const [manualStaticHeight, setManualStaticHeight] = useState<number | null>(null)
  const [scriptFrameHeight, setScriptFrameHeight] = useState<number>(120)
  const [systemIsDark, setSystemIsDark] = useState(() =>
    typeof window !== 'undefined' ? window.matchMedia('(prefers-color-scheme: dark)').matches : false
  )
  const [hostTokens, setHostTokens] = useState<HostThemeTokens>(() =>
    readHostTokens(
      typeof window !== 'undefined' ? window.matchMedia('(prefers-color-scheme: dark)').matches : false
    )
  )

  const scriptsEnabled = allowInlineScripts || scriptAllowedThisCard
  const isCollapsed = defaultCollapsed && !manualExpanded
  const hasScripts = useMemo(() => hasInteractiveHtmlFeatures(html), [html])
  const hasDeclarativeActions = useMemo(() => /data-chatone-(?:send|fill)\b/i.test(html), [html])
  const hasExternalImages = useMemo(
    () => /<(?:img|source)\b[^>]*\bsrc\s*=\s*["']?https?:|url\(\s*["']?https?:/i.test(html),
    [html]
  )
  const estimatedStaticHeight = useMemo(() => estimateStaticCardHeight(html), [html])
  const frameHeight = scriptsEnabled
    ? scriptFrameHeight
    : (manualStaticHeight ?? estimatedStaticHeight)

  useEffect(() => {
    const media = window.matchMedia('(prefers-color-scheme: dark)')
    const onChange = () => setSystemIsDark(media.matches)
    onChange()
    media.addEventListener('change', onChange)
    return () => {
      media.removeEventListener('change', onChange)
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current)
      if (toastTimerRef.current) clearTimeout(toastTimerRef.current)
      dragCleanupRef.current?.()
    }
  }, [])

  // Re-read computed CSS tokens after App.tsx updates theme/pack/custom styles
  useEffect(() => {
    const fallbackDark = theme === 'dark' || (theme === 'system' && systemIsDark)
    const raf = requestAnimationFrame(() => {
      setHostTokens(readHostTokens(fallbackDark))
    })
    return () => cancelAnimationFrame(raf)
  }, [theme, themePackId, globalCustomCss, activeConvCustomCss, systemIsDark])

  const srcDoc = useMemo(
    () =>
      isCollapsed
        ? ''
        : buildInlineSrcDoc(html, hostTokens, scriptsEnabled, allowExternalImages, frameId),
    [isCollapsed, html, hostTokens, scriptsEnabled, allowExternalImages, frameId]
  )

  const showToastMsg = (msg: string) => {
    setActionToast(msg)
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current)
    toastTimerRef.current = window.setTimeout(() => setActionToast(null), 2400)
  }

  const handleCardActionRef = useRef<(action: string, rawText: string) => void>(() => {})
  handleCardActionRef.current = (action: string, rawText: string) => {
    const text = rawText.trim().slice(0, 8000)
    if (!text) return
    if (action === 'send') {
      if (readOnlyPreview) {
        showToastMsg('沙盒预览模式下已拦截消息发送')
        return
      }
      const targetConvId = conversationId || useAppStore.getState().activeConversationId
      if (!targetConvId) {
        showToastMsg('当前没有可用对话')
        return
      }
      setPendingSend({ text, targetConvId })
      return
    }
    if (action === 'fill') {
      if (readOnlyPreview) {
        showToastMsg('沙盒预览模式下已拦截消息发送')
        return
      }
      requestComposerInsert(text)
      showToastMsg('已填入输入框')
      return
    }
    if (action === 'copy') {
      void navigator.clipboard
        .writeText(text)
        .then(() => showToastMsg('已复制'))
        .catch(() => showToastMsg('复制失败'))
    }
  }

  const confirmPendingSend = () => {
    if (!pendingSend) return
    const { text, targetConvId } = pendingSend
    setPendingSend(null)
    if (readOnlyPreview) {
      showToastMsg('沙盒预览模式下已拦截消息发送')
      return
    }
    void sendMessage(targetConvId, text)
      .then((res) => {
        if (res && !res.ok) {
          showToastMsg(res.error || '发送失败')
        } else {
          showToastMsg('已发送卡片指令')
        }
      })
      .catch((err) => {
        showToastMsg(err instanceof Error ? err.message : '发送失败')
      })
  }

  // Listen to height & action messages from sandboxed script iframe
  useEffect(() => {
    if (!scriptsEnabled || showSource) return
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
      if (
        data.type === 'chatone-frame-height' &&
        typeof data.height === 'number' &&
        Number.isFinite(data.height)
      ) {
        const clamped = Math.max(48, Math.min(2400, Math.ceil(data.height)))
        setScriptFrameHeight(clamped)
      } else if (
        data.type === 'chatone-action' &&
        typeof data.action === 'string' &&
        typeof data.text === 'string'
      ) {
        handleCardActionRef.current(data.action, data.text)
      }
    }
    window.addEventListener('message', onMsg)
    return () => window.removeEventListener('message', onMsg)
  }, [scriptsEnabled, frameId, showSource])

  const startStaticResize = (e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault()
    const startY = e.clientY
    const startHeight = frameHeight
    const onMove = (moveEv: PointerEvent) => {
      const next = Math.max(80, Math.min(2400, Math.round(startHeight + (moveEv.clientY - startY))))
      setManualStaticHeight(next)
    }
    const cleanup = () => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', cleanup)
      window.removeEventListener('pointercancel', cleanup)
      dragCleanupRef.current = null
    }
    dragCleanupRef.current?.()
    dragCleanupRef.current = cleanup
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', cleanup)
    window.addEventListener('pointercancel', cleanup)
  }

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(html)
      setCopied(true)
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current)
      copyTimerRef.current = window.setTimeout(() => setCopied(false), 1800)
    } catch {
      showToastMsg('复制失败')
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
            className="min-h-7 rounded-lg border border-[var(--border-subtle)] px-2.5 py-1 text-[11px] hover:bg-[var(--bg-surface)]"
          >
            侧栏查看
          </button>
          <button
            type="button"
            onClick={() => setManualExpanded(true)}
            className="chatone-btn-primary min-h-7 rounded-lg px-2.5 py-1 text-[11px] font-medium"
          >
            展开卡片
          </button>
        </div>
      </div>
    )
  }

  const needsInteractivePrompt = (hasScripts || hasDeclarativeActions) && !scriptsEnabled

  return (
    <div className="group/card relative my-2.5 overflow-hidden rounded-xl border border-[var(--border-subtle)]/80 bg-transparent">
      {/* Top-right floating minimal action pill (always visible on touch devices without hover) */}
      <div
        className={cn(
          'absolute right-2 top-2 z-10 flex max-w-[calc(100%-1rem)] flex-wrap items-center justify-end gap-0.5 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)]/92 px-1.5 py-0.5 text-[11px] text-[var(--text-muted)] shadow-sm backdrop-blur-md transition-opacity',
          showSource || actionToast || needsInteractivePrompt || scriptChoiceOpen || pendingSend || hasExternalImages
            ? 'opacity-100'
            : 'opacity-0 [@media(hover:none)]:opacity-95 group-hover/card:opacity-100 focus-within:opacity-100'
        )}
      >
        {actionToast && (
          <span className="inline-flex items-center gap-1 px-1.5 text-[10px] font-medium text-emerald-600 dark:text-emerald-400">
            <Check className="h-3 w-3 shrink-0" />
            <span>{actionToast}</span>
          </span>
        )}

        {hasExternalImages && (
          <button
            type="button"
            onClick={() => setAllowExternalImages((v) => !v)}
            title={
              allowExternalImages
                ? '已允许加载外部图片，点击重新拦截外链图片'
                : '默认拦截外部图片以防追踪像素，点击仅对此卡片放行外链图片'
            }
            className={cn(
              'inline-flex min-h-7 items-center gap-1 rounded-full px-2 text-[10px] font-medium transition-colors',
              allowExternalImages
                ? 'bg-emerald-500/15 text-emerald-700 hover:bg-emerald-500/25 dark:text-emerald-300'
                : 'bg-zinc-500/10 text-[var(--text-secondary)] hover:bg-zinc-500/20'
            )}
          >
            <ImageIcon className="h-3 w-3 shrink-0" />
            <span>{allowExternalImages ? '外链图已放行' : '允许外链图'}</span>
          </button>
        )}

        {needsInteractivePrompt && (
          <button
            type="button"
            onClick={() => setScriptChoiceOpen((v) => !v)}
            title="该卡片包含交互脚本或动作按钮，当前为静态隔离沙箱模式，点击选择授权范围"
            className="inline-flex min-h-7 items-center gap-1 rounded-full bg-amber-500/15 px-2 text-[10px] font-medium text-amber-700 hover:bg-amber-500/25 dark:text-amber-300"
          >
            <Play className="h-3 w-3 shrink-0" />
            <span>{hasScripts ? '含交互脚本 · 点击启用' : '含交互按钮 · 点击启用'}</span>
          </button>
        )}

        {scriptAllowedThisCard && !allowInlineScripts && (
          <button
            type="button"
            onClick={() => {
              setScriptAllowedThisCard(false)
              setPendingSend(null)
            }}
            title="已仅对当前卡片启用脚本沙箱，点击收回权限"
            className="inline-flex min-h-7 items-center gap-1 rounded-full bg-amber-500/12 px-2 text-[10px] font-medium text-amber-700 hover:bg-amber-500/20 dark:text-amber-300"
          >
            <ShieldOff className="h-3 w-3 shrink-0" />
            <span>收回本卡脚本</span>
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
          className="inline-flex min-w-7 min-h-7 items-center justify-center gap-1 rounded-full px-1.5 hover:bg-black/5 dark:hover:bg-white/10 hover:text-[var(--text-primary)]"
        >
          {showSource ? <Eye className="h-3.5 w-3.5" /> : <Code2 className="h-3.5 w-3.5" />}
          <span className="hidden sm:inline">{showSource ? '渲染' : '源码'}</span>
        </button>

        <button
          type="button"
          onClick={() => openArtifact(label, 'html', html)}
          className="inline-flex min-w-7 min-h-7 items-center justify-center rounded-full hover:bg-black/5 dark:hover:bg-white/10 hover:text-[var(--text-primary)]"
          title="在右侧预览抽屉中打开"
        >
          <Maximize2 className="h-3.5 w-3.5" />
        </button>

        <button
          type="button"
          onClick={() => void handleCopy()}
          className="inline-flex min-w-7 min-h-7 items-center justify-center rounded-full hover:bg-black/5 dark:hover:bg-white/10 hover:text-[var(--text-primary)]"
          title="复制 HTML/CSS"
        >
          {copied ? <Check className="h-3.5 w-3.5 text-emerald-500" /> : <Copy className="h-3.5 w-3.5" />}
        </button>
      </div>

      {/* Explicit per-card vs global script consent prompt */}
      {scriptChoiceOpen && !scriptsEnabled && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-amber-500/30 bg-amber-50/90 px-3 py-2 pt-11 text-[11px] text-amber-900 dark:bg-amber-950/50 dark:text-amber-200 sm:pt-2 sm:pr-4">
          <div className="flex min-w-0 items-center gap-1.5">
            <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-amber-600 dark:text-amber-400" />
            <span>请选择脚本授权范围（脚本仍在无同源权限沙箱内运行，推荐仅授权本卡）：</span>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={() => {
                setScriptAllowedThisCard(true)
                setScriptChoiceOpen(false)
              }}
              className="chatone-btn-primary min-h-7 rounded-lg px-2.5 text-[11px] font-medium"
            >
              仅本卡
            </button>
            <button
              type="button"
              onClick={() => {
                setScriptChoiceOpen(false)
                void updateSettings({ allowInlineScripts: true }).catch((err) => {
                  showToastMsg(err instanceof Error ? err.message : '更新设置失败')
                })
              }}
              className="min-h-7 rounded-lg border border-amber-500/40 bg-amber-500/15 px-2.5 text-[11px] font-medium text-amber-800 hover:bg-amber-500/25 dark:text-amber-200"
            >
              全局允许（不推荐）
            </button>
            <button
              type="button"
              onClick={() => setScriptChoiceOpen(false)}
              className="min-h-7 rounded-lg px-2 text-[11px] text-amber-800/80 hover:bg-amber-500/15 dark:text-amber-200/80"
            >
              取消
            </button>
          </div>
        </div>
      )}

      {/* Confirmation bubble guarding postMessage send actions against silent auto-send */}
      {pendingSend && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-teal-600/25 bg-teal-50/95 px-3 py-2 text-[11px] text-teal-950 dark:bg-teal-950/60 dark:text-teal-100">
          <div className="min-w-0 flex-1 break-words">
            <span className="font-semibold">卡片请求发送消息：</span>
            <span className="font-mono">
              {pendingSend.text.length > 120
                ? `${pendingSend.text.slice(0, 120)}...`
                : pendingSend.text}
            </span>
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            <button
              type="button"
              onClick={confirmPendingSend}
              className="chatone-btn-primary min-h-7 rounded-lg px-2.5 text-[11px] font-medium"
            >
              确认发送
            </button>
            <button
              type="button"
              onClick={() => setPendingSend(null)}
              className="min-h-7 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 text-[11px] text-[var(--text-secondary)] hover:bg-[var(--bg-muted)]"
            >
              取消
            </button>
          </div>
        </div>
      )}

      {showSource ? (
        <pre className="!m-0 max-h-96 overflow-auto bg-[#0d1117] p-3 pt-10 text-xs font-mono text-zinc-200">
          <code>{html}</code>
        </pre>
      ) : (
        <>
          <iframe
            ref={iframeRef}
            title={label}
            srcDoc={srcDoc}
            sandbox={scriptsEnabled ? 'allow-scripts' : ''}
            style={{ height: `${frameHeight}px` }}
            className="block w-full border-0 bg-transparent"
          />
          {!scriptsEnabled && (
            <div
              onPointerDown={startStaticResize}
              title="上下拖动以调整卡片高度"
              className="flex h-3 w-full cursor-ns-resize touch-none items-center justify-center border-t border-[var(--border-subtle)]/50 bg-[var(--bg-muted)]/30 hover:bg-[var(--bg-muted)]/60"
            >
              <span className="h-0.5 w-8 rounded-full bg-[var(--text-muted)]/40" />
            </div>
          )}
        </>
      )}
    </div>
  )
}
