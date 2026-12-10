import React, { useEffect, useId, useMemo, useRef, useState } from 'react'
import { Check, Code2, Copy, Eye, Maximize2 } from 'lucide-react'
import { useAppStore } from '@/store/useAppStore'

interface InlineHtmlCardProps {
  html: string
  label?: string
}

function stripDangerousHtml(raw: string): string {
  return raw
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<(?:iframe|object|embed|base|meta\s+http-equiv=["']refresh["'])[\s\S]*?>/gi, '')
    .replace(/<\/(?:iframe|object|embed)>/gi, '')
    .replace(/\son[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    .replace(/javascript:/gi, '')
}

function buildInlineSrcDoc(rawHtml: string, isDark: boolean, allowScripts: boolean, frameId: string): string {
  const cleaned = allowScripts ? rawHtml : stripDangerousHtml(rawHtml)
  const hasFullDoc = /<!doctype|<html[\s>]/i.test(cleaned)
  const textColor = isDark ? '#f3f4f6' : '#1c1917'
  const mutedColor = isDark ? '#a8a29e' : '#57534e'
  const surfaceBg = isDark ? '#171b24' : '#ffffff'
  const borderColor = isDark ? 'rgba(255,255,255,0.1)' : 'rgba(28,25,23,0.1)'
  const accent = isDark ? '#14b8a6' : '#0f766e'

  const csp = allowScripts
    ? `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline' data:; script-src 'unsafe-inline'; img-src data: blob: https: http:; font-src data:;">`
    : `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline' data:; img-src data: blob: https: http:; font-src data:;">`

  const baseStyle = `
    <style data-chatpp-base>
      :root {
        color-scheme: ${isDark ? 'dark' : 'light'};
        --chatpp-text: ${textColor};
        --chatpp-muted: ${mutedColor};
        --chatpp-surface: ${surfaceBg};
        --chatpp-border: ${borderColor};
        --chatpp-accent: ${accent};
      }
      *, *::before, *::after { box-sizing: border-box; }
      html, body {
        margin: 0;
        padding: 0;
        background: transparent;
        color: ${textColor};
        font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', 'PingFang SC', 'Microsoft YaHei', sans-serif;
        font-size: 14px;
        line-height: 1.6;
        overflow: hidden;
      }
      #chatpp-card-root {
        width: 100%;
        overflow-x: auto;
      }
      img { max-width: 100%; height: auto; }
    </style>
  `

  const heightReporterScript = allowScripts
    ? `<script>
        (function(){
          var id = ${JSON.stringify(frameId)};
          function send() {
            var root = document.getElementById('chatpp-card-root') || document.body;
            var h = Math.max(root ? root.scrollHeight : 0, document.documentElement ? document.documentElement.scrollHeight : 0);
            parent.postMessage({ type: 'chatpp-frame-height', id: id, height: h }, '*');
          }
          if (typeof ResizeObserver !== 'undefined') {
            var ro = new ResizeObserver(send);
            ro.observe(document.documentElement);
            if (document.body) ro.observe(document.body);
          }
          window.addEventListener('load', send);
          setTimeout(send, 40);
          setTimeout(send, 200);
        })();
      </script>`
    : ''

  if (hasFullDoc) {
    if (/<head[\s>]/i.test(cleaned)) {
      return cleaned.replace(/<head([^>]*)>/i, `<head$1>${csp}${baseStyle}`) + heightReporterScript
    }
    return `${csp}${baseStyle}${cleaned}${heightReporterScript}`
  }

  return `<!doctype html>
<html>
<head>
<meta charset="utf-8" />
${csp}
${baseStyle}
</head>
<body>
<div id="chatpp-card-root">${cleaned}</div>
${heightReporterScript}
</body>
</html>`
}

export const InlineHtmlCard: React.FC<InlineHtmlCardProps> = ({ html, label = '美化卡片' }) => {
  const theme = useAppStore((s) => s.settings.theme)
  const allowInlineScripts = useAppStore((s) => s.settings.allowInlineScripts ?? false)
  const openArtifact = useAppStore((s) => s.openArtifact)

  const frameId = useId()
  const iframeRef = useRef<HTMLIFrameElement | null>(null)
  const observerRef = useRef<ResizeObserver | null>(null)
  const copyTimerRef = useRef<number | null>(null)

  const [showSource, setShowSource] = useState(false)
  const [copied, setCopied] = useState(false)
  const [frameHeight, setFrameHeight] = useState<number>(80)
  const [systemIsDark, setSystemIsDark] = useState(() =>
    typeof window !== 'undefined' ? window.matchMedia('(prefers-color-scheme: dark)').matches : false
  )

  useEffect(() => {
    const media = window.matchMedia('(prefers-color-scheme: dark)')
    const onChange = () => setSystemIsDark(media.matches)
    onChange()
    media.addEventListener('change', onChange)
    return () => {
      media.removeEventListener('change', onChange)
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current)
      observerRef.current?.disconnect()
    }
  }, [])

  const isDark = theme === 'dark' || (theme === 'system' && systemIsDark)
  const srcDoc = useMemo(
    () => buildInlineSrcDoc(html, isDark, allowInlineScripts, frameId),
    [html, isDark, allowInlineScripts, frameId]
  )

  // Mode 1: allowScripts === true -> listen to verified postMessage height updates
  useEffect(() => {
    if (!allowInlineScripts || showSource) return
    const onMsg = (ev: MessageEvent) => {
      if (ev.source !== iframeRef.current?.contentWindow) return
      const data = ev.data as { type?: string; id?: string; height?: number } | null
      if (data?.type === 'chatpp-frame-height' && data.id === frameId && typeof data.height === 'number') {
        const clamped = Math.max(24, Math.min(2400, Math.ceil(data.height)))
        setFrameHeight(clamped)
      }
    }
    window.addEventListener('message', onMsg)
    return () => window.removeEventListener('message', onMsg)
  }, [allowInlineScripts, frameId, showSource])

  // Mode 2: allowScripts === false -> sandbox="allow-same-origin" (zero script execution) + ResizeObserver
  const measureStaticHeight = () => {
    if (allowInlineScripts) return
    const doc = iframeRef.current?.contentDocument
    if (!doc) return
    const root = doc.getElementById('chatpp-card-root') ?? doc.body
    const h = Math.max(root?.scrollHeight ?? 0, doc.documentElement?.scrollHeight ?? 0)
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

  return (
    <div className="group/card relative my-2.5 overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-transparent">
      {/* Subtle floating toolbar */}
      <div className="flex items-center justify-between border-b border-[var(--border-subtle)] bg-[var(--bg-muted)]/60 px-2.5 py-1 text-[11px] text-[var(--text-muted)]">
        <span className="font-medium text-[var(--text-secondary)]">{label}</span>
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => setShowSource((v) => !v)}
            className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 hover:bg-black/5 dark:hover:bg-white/10 hover:text-[var(--text-primary)]"
          >
            {showSource ? <Eye className="h-3 w-3" /> : <Code2 className="h-3 w-3" />}
            <span>{showSource ? '查看渲染' : '查看源码'}</span>
          </button>
          <button
            type="button"
            onClick={() => openArtifact(label, 'html', html)}
            className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 hover:bg-black/5 dark:hover:bg-white/10 hover:text-[var(--text-primary)]"
            title="在右侧预览抽屉中打开"
          >
            <Maximize2 className="h-3 w-3" />
          </button>
          <button
            type="button"
            onClick={() => void handleCopy()}
            className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 hover:bg-black/5 dark:hover:bg-white/10 hover:text-[var(--text-primary)]"
            title="复制 HTML/CSS"
          >
            {copied ? <Check className="h-3 w-3 text-emerald-500" /> : <Copy className="h-3 w-3" />}
          </button>
        </div>
      </div>

      {showSource ? (
        <pre className="!m-0 max-h-96 overflow-auto bg-[#0d1117] p-3 text-xs font-mono text-zinc-200">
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
              observerRef.current?.disconnect()
              const doc = iframeRef.current?.contentDocument
              if (doc && typeof ResizeObserver !== 'undefined') {
                const ro = new ResizeObserver(measureStaticHeight)
                ro.observe(doc.documentElement)
                if (doc.body) ro.observe(doc.body)
                observerRef.current = ro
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
