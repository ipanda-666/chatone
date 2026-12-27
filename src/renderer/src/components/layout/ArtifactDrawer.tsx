import React, { useEffect, useMemo, useRef, useState } from 'react'
import { Check, Code2, Copy, Download, Eye, RefreshCw, X } from 'lucide-react'
import { useAppStore } from '@/store/useAppStore'
import { getBridge } from '@/lib/bridge'
import { cn, uid } from '@/lib/utils'

type MermaidApi = typeof import('mermaid').default

let mermaidPromise: Promise<MermaidApi> | null = null

function loadMermaid(): Promise<MermaidApi> {
  if (!mermaidPromise) {
    mermaidPromise = import('mermaid')
      .then((mod) => mod.default)
      .catch((err) => {
        mermaidPromise = null
        throw err
      })
  }
  return mermaidPromise
}

const FORBIDDEN_SVG_TAGS = new Set([
  'script',
  'foreignobject',
  'iframe',
  'object',
  'embed',
  'applet',
  'meta',
  'link',
  'base'
])

function sanitizeSvgNode(node: Node): void {
  for (const child of Array.from(node.childNodes)) {
    if (child.nodeType === Node.COMMENT_NODE) {
      child.parentNode?.removeChild(child)
      continue
    }
    if (child.nodeType !== Node.ELEMENT_NODE) continue
    const el = child as Element
    const localTag = (el.localName || el.tagName).toLowerCase()
    if (FORBIDDEN_SVG_TAGS.has(localTag)) {
      el.parentNode?.removeChild(el)
      continue
    }
    for (const attr of Array.from(el.attributes)) {
      const name = attr.name.toLowerCase()
      const localName = (attr.localName || attr.name).toLowerCase()
      if (name.startsWith('on')) {
        el.removeAttribute(attr.name)
        continue
      }
      if (localName === 'href') {
        const cleaned = attr.value.replace(/[\u0000-\u0020\u007f-\u009f]+/g, '')
        if (!cleaned.startsWith('#')) {
          el.removeAttribute(attr.name)
        }
        continue
      }
      if (name === 'style' && /url\s*\(|@import|expression\s*\(|javascript:|vbscript:/i.test(attr.value)) {
        el.removeAttribute(attr.name)
      }
    }
    if (localTag === 'style' && el.textContent) {
      el.textContent = el.textContent
        .replace(/@import[^;]*;?/gi, '')
        .replace(/url\s*\(\s*["']?(?!#)[^)]*\)/gi, 'none')
        .replace(/(?:javascript|vbscript)\s*:/gi, 'invalid:')
      continue
    }
    sanitizeSvgNode(el)
  }
}

function sanitizeSvgMarkup(svg: string): string {
  if (!svg || typeof DOMParser === 'undefined') return ''
  const doc = new DOMParser().parseFromString(svg, 'image/svg+xml')
  if (doc.querySelector('parsererror')) return ''
  const root = doc.documentElement
  if (!root || (root.localName || root.tagName).toLowerCase() !== 'svg') return ''
  sanitizeSvgNode(root)
  return new XMLSerializer().serializeToString(root)
}

function buildHtmlSrcDoc(code: string, isDark: boolean): string {
  const cspMeta = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:;" />`
  const trimmed = code.trim()
  if (/<!doctype|<html\b/i.test(trimmed)) {
    if (/<head\b[^>]*>/i.test(trimmed)) {
      return trimmed.replace(
        /<head\b([^>]*)>/i,
        (_match, attrs: string) => `<head${attrs}>\n${cspMeta}`
      )
    }
    if (/<html\b[^>]*>/i.test(trimmed)) {
      return trimmed.replace(
        /<html\b([^>]*)>/i,
        (_match, attrs: string) => `<html${attrs}>\n<head>${cspMeta}</head>`
      )
    }
    return `${cspMeta}\n${trimmed}`
  }
  return `<!doctype html>
<html>
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  ${cspMeta}
  <style>
    body {
      margin: 16px;
      font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
      color: ${isDark ? '#e4e4e7' : '#18181b'};
      background: ${isDark ? '#0d1117' : '#ffffff'};
    }
  </style>
</head>
<body>
${trimmed}
</body>
</html>`
}

function buildSvgSrcDoc(svgMarkup: string, isDark: boolean): string {
  const safeSvg = sanitizeSvgMarkup(svgMarkup)
  return `<!doctype html>
<html>
<head>
  <meta charset="utf-8" />
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:;" />
  <style>
    html, body {
      margin: 0;
      padding: 16px;
      min-height: 100%;
      box-sizing: border-box;
      display: flex;
      align-items: center;
      justify-content: center;
      background: ${isDark ? '#0d1117' : '#ffffff'};
      color: ${isDark ? '#e4e4e7' : '#18181b'};
    }
    svg {
      max-width: 100%;
      height: auto;
    }
  </style>
</head>
<body>
${safeSvg}
</body>
</html>`
}

export const ArtifactDrawer: React.FC = () => {
  const artifact = useAppStore((s) => s.artifact)
  const closeArtifact = useAppStore((s) => s.closeArtifact)
  const theme = useAppStore((s) => s.settings.theme)

  const [tab, setTab] = useState<'preview' | 'code'>('preview')
  const [copied, setCopied] = useState(false)
  const [mermaidSvg, setMermaidSvg] = useState<string>('')
  const [mermaidError, setMermaidError] = useState<string | null>(null)
  const [renderKey, setRenderKey] = useState(0)
  const [systemIsDark, setSystemIsDark] = useState(() =>
    typeof window !== 'undefined' ? window.matchMedia('(prefers-color-scheme: dark)').matches : false
  )

  const prevOpenRef = useRef(false)
  const copyTimerRef = useRef<number | null>(null)

  const lang = artifact.language.toLowerCase()
  const isMermaid = lang === 'mermaid'
  const isSvg = lang === 'svg'
  const isDark = theme === 'dark' || (theme === 'system' && systemIsDark)

  useEffect(() => {
    const media = window.matchMedia('(prefers-color-scheme: dark)')
    const onChange = () => setSystemIsDark(media.matches)
    onChange()
    media.addEventListener('change', onChange)
    return () => media.removeEventListener('change', onChange)
  }, [])

  useEffect(() => {
    if (artifact.open && !prevOpenRef.current) {
      setTab('preview')
    }
    prevOpenRef.current = artifact.open
  }, [artifact.open])

  useEffect(() => {
    return () => {
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current)
    }
  }, [])

  useEffect(() => {
    if (!artifact.open || !isMermaid) return
    let cancelled = false
    const tempId = `artifact-mermaid-${uid()}`
    const renderDiagram = async () => {
      try {
        setMermaidError(null)
        const mermaid = await loadMermaid()
        if (cancelled) return
        mermaid.initialize({
          startOnLoad: false,
          theme: isDark ? 'dark' : 'default',
          securityLevel: 'strict',
          suppressErrorRendering: true,
          htmlLabels: false
        })
        const { svg } = await mermaid.render(tempId, artifact.code)
        if (!cancelled) {
          setMermaidSvg(svg)
        }
      } catch (err) {
        document.getElementById(`d${tempId}`)?.remove()
        if (!cancelled) {
          setMermaidError(err instanceof Error ? err.message : String(err))
          setMermaidSvg('')
        }
      }
    }
    void renderDiagram()
    return () => {
      cancelled = true
      document.getElementById(`d${tempId}`)?.remove()
    }
  }, [artifact.open, artifact.code, isMermaid, isDark, renderKey])

  const srcDoc = useMemo(() => {
    if (isMermaid) {
      return mermaidSvg ? buildSvgSrcDoc(mermaidSvg, isDark) : ''
    }
    if (isSvg) {
      return buildSvgSrcDoc(artifact.code, isDark)
    }
    return buildHtmlSrcDoc(artifact.code, isDark)
  }, [artifact.code, isMermaid, isSvg, mermaidSvg, isDark])

  if (!artifact.open) return null

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(artifact.code)
      setCopied(true)
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current)
      copyTimerRef.current = window.setTimeout(() => setCopied(false), 1800)
    } catch {
      // ignore clipboard errors
    }
  }

  const handleDownload = async () => {
    const canExportSvg = isSvg || (isMermaid && Boolean(mermaidSvg))
    const content = isMermaid ? mermaidSvg || artifact.code : artifact.code
    const ext = canExportSvg ? 'svg' : isMermaid ? 'mmd' : 'html'
    const mime = canExportSvg
      ? 'image/svg+xml;charset=utf-8'
      : isMermaid
        ? 'text/plain;charset=utf-8'
        : 'text/html;charset=utf-8'
    const filename = `${(artifact.title || 'artifact').replace(/[^\w\u4e00-\u9fa5-]+/g, '_')}.${ext}`
    await getBridge().exportTextFile(filename, content, mime).catch(() => {})
  }

  return (
    <>
      <div
        className="fixed inset-0 z-[41] bg-black/40 backdrop-blur-[1px] 2xl:hidden"
        onClick={closeArtifact}
        aria-hidden="true"
      />
      <aside className="max-2xl:fixed max-2xl:right-0 max-2xl:top-0 max-2xl:bottom-0 flex h-full w-full max-w-[95vw] md:max-w-[540px] 2xl:w-[420px] 2xl:max-w-[42vw] flex-shrink-0 flex-col border-l border-[var(--border-subtle)] bg-[var(--bg-surface)] shadow-2xl 2xl:shadow-none z-[42] chatone-safe-top chatone-safe-bottom">
      {/* Header */}
      <div className="flex items-center justify-between gap-2 border-b border-[var(--border-subtle)] px-4 py-3">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <span className="truncate text-sm font-semibold text-[var(--text-primary)]">
              {artifact.title || '实时预览'}
            </span>
            <span className="rounded-md bg-teal-600/10 dark:bg-teal-400/15 px-1.5 py-0.5 text-[10px] font-medium uppercase text-teal-700 dark:text-teal-300">
              {artifact.language || 'html'}
            </span>
          </div>
        </div>

        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => setRenderKey((k) => k + 1)}
            title="刷新预览"
            className="rounded-lg p-1.5 text-zinc-500 hover:bg-zinc-100 hover:text-zinc-800 dark:text-zinc-400 dark:hover:bg-white/[0.06] dark:hover:text-zinc-100"
          >
            <RefreshCw className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={() => void handleCopy()}
            title="复制源码"
            className="rounded-lg p-1.5 text-zinc-500 hover:bg-zinc-100 hover:text-zinc-800 dark:text-zinc-400 dark:hover:bg-white/[0.06] dark:hover:text-zinc-100"
          >
            {copied ? (
              <Check className="h-4 w-4 text-emerald-500" />
            ) : (
              <Copy className="h-4 w-4" />
            )}
          </button>
          <button
            type="button"
            onClick={() => void handleDownload()}
            title={isSvg || (isMermaid && mermaidSvg) ? '下载 SVG' : isMermaid ? '下载 Mermaid' : '下载 HTML'}
            className="rounded-lg p-1.5 text-zinc-500 hover:bg-zinc-100 hover:text-zinc-800 dark:text-zinc-400 dark:hover:bg-white/[0.06] dark:hover:text-zinc-100"
          >
            <Download className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={closeArtifact}
            title="关闭预览"
            className="rounded-lg p-1.5 text-zinc-500 hover:bg-zinc-100 hover:text-zinc-800 dark:text-zinc-400 dark:hover:bg-white/[0.06] dark:hover:text-zinc-100"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      </div>

      {/* Mode Switcher */}
      <div className="flex items-center justify-between border-b border-zinc-200/80 dark:border-white/[0.06] bg-zinc-50/70 dark:bg-white/[0.02] px-4 py-2">
        <div className="inline-flex rounded-lg bg-zinc-200/70 dark:bg-white/[0.06] p-0.5">
          <button
            type="button"
            onClick={() => setTab('preview')}
            className={cn(
              'flex items-center gap-1.5 rounded-md px-3 py-1 text-xs font-medium transition-colors',
              tab === 'preview'
                ? 'bg-white dark:bg-zinc-800 text-zinc-900 dark:text-zinc-100 shadow-xs'
                : 'text-zinc-600 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-200'
            )}
          >
            <Eye className="h-3.5 w-3.5" />
            <span>预览</span>
          </button>
          <button
            type="button"
            onClick={() => setTab('code')}
            className={cn(
              'flex items-center gap-1.5 rounded-md px-3 py-1 text-xs font-medium transition-colors',
              tab === 'code'
                ? 'bg-white dark:bg-zinc-800 text-zinc-900 dark:text-zinc-100 shadow-xs'
                : 'text-zinc-600 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-200'
            )}
          >
            <Code2 className="h-3.5 w-3.5" />
            <span>源码</span>
          </button>
        </div>

        <span className="text-[11px] text-zinc-400 dark:text-zinc-500">
          {artifact.code.length} 字符
        </span>
      </div>

      {/* Content */}
      <div className="flex-1 overflow-hidden bg-white dark:bg-[#0d1117]">
        {tab === 'preview' ? (
          isMermaid && mermaidError ? (
            <div className="p-4 text-xs text-red-600 dark:text-red-400 whitespace-pre-wrap">
              Mermaid 渲染失败：{mermaidError}
            </div>
          ) : (
            <iframe
              key={`${renderKey}-${lang}-${isDark ? 'dark' : 'light'}`}
              title={artifact.title || 'Artifact Preview'}
              sandbox={isSvg || isMermaid ? '' : 'allow-scripts'}
              srcDoc={srcDoc}
              className="h-full w-full border-0 bg-transparent"
            />
          )
        ) : (
          <pre className="h-full w-full overflow-auto p-4 text-xs leading-relaxed font-mono text-zinc-800 dark:text-zinc-200 bg-zinc-50 dark:bg-[#0d1117]">
            <code>{artifact.code}</code>
          </pre>
        )}
      </div>
    </aside>
    </>
  )
}
