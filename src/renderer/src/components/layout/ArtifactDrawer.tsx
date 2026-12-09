import React, { useEffect, useMemo, useState } from 'react'
import mermaid from 'mermaid'
import { Check, Code2, Copy, Download, Eye, RefreshCw, X } from 'lucide-react'
import { useAppStore } from '@/store/useAppStore'
import { cn, uid } from '@/lib/utils'

function buildHtmlSrcDoc(code: string): string {
  const trimmed = code.trim()
  if (/<!doctype|<html/i.test(trimmed)) {
    return trimmed
  }
  return `<!doctype html>
<html>
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <style>
    body {
      margin: 16px;
      font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
      color: #18181b;
      background: #ffffff;
    }
  </style>
</head>
<body>
${trimmed}
</body>
</html>`
}

function buildSvgSrcDoc(svgMarkup: string): string {
  return `<!doctype html>
<html>
<head>
  <meta charset="utf-8" />
  <style>
    html, body {
      margin: 0;
      padding: 16px;
      min-height: 100%;
      box-sizing: border-box;
      display: flex;
      align-items: center;
      justify-content: center;
      background: #ffffff;
    }
    svg {
      max-width: 100%;
      height: auto;
    }
  </style>
</head>
<body>
${svgMarkup}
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

  const lang = artifact.language.toLowerCase()
  const isMermaid = lang === 'mermaid'
  const isSvg = lang === 'svg'

  useEffect(() => {
    if (artifact.open) {
      setTab('preview')
    }
  }, [artifact.open, artifact.code, artifact.language])

  useEffect(() => {
    if (!artifact.open || !isMermaid) return
    let cancelled = false
    const renderDiagram = async () => {
      try {
        setMermaidError(null)
        const isDark =
          theme === 'dark' ||
          (theme === 'system' &&
            typeof window !== 'undefined' &&
            window.matchMedia('(prefers-color-scheme: dark)').matches)
        mermaid.initialize({
          startOnLoad: false,
          theme: isDark ? 'dark' : 'default',
          securityLevel: 'strict'
        })
        const { svg } = await mermaid.render(`artifact-mermaid-${uid()}`, artifact.code)
        if (!cancelled) {
          setMermaidSvg(svg)
        }
      } catch (err) {
        if (!cancelled) {
          setMermaidError(err instanceof Error ? err.message : String(err))
          setMermaidSvg('')
        }
      }
    }
    void renderDiagram()
    return () => {
      cancelled = true
    }
  }, [artifact.open, artifact.code, isMermaid, theme, renderKey])

  const srcDoc = useMemo(() => {
    if (isMermaid) {
      return mermaidSvg ? buildSvgSrcDoc(mermaidSvg) : ''
    }
    if (isSvg) {
      return buildSvgSrcDoc(artifact.code)
    }
    return buildHtmlSrcDoc(artifact.code)
  }, [artifact.code, isMermaid, isSvg, mermaidSvg])

  if (!artifact.open) return null

  const handleCopy = async () => {
    await navigator.clipboard.writeText(artifact.code)
    setCopied(true)
    setTimeout(() => setCopied(false), 1800)
  }

  const handleDownload = () => {
    const isSvgExport = isSvg || isMermaid
    const content = isMermaid ? mermaidSvg || artifact.code : artifact.code
    const ext = isSvgExport ? 'svg' : 'html'
    const mime = isSvgExport ? 'image/svg+xml;charset=utf-8' : 'text/html;charset=utf-8'
    const blob = new Blob([content], { type: mime })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `${(artifact.title || 'artifact').replace(/[^\w\u4e00-\u9fa5-]+/g, '_')}.${ext}`
    document.body.appendChild(a)
    a.click()
    document.body.removeChild(a)
    URL.revokeObjectURL(url)
  }

  return (
    <aside className="flex h-full w-[460px] max-w-[48vw] flex-shrink-0 flex-col border-l border-zinc-200 dark:border-white/[0.08] bg-white dark:bg-[#13161f] shadow-xl z-20">
      {/* Header */}
      <div className="flex items-center justify-between gap-2 border-b border-zinc-200 dark:border-white/[0.08] px-4 py-3">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <span className="truncate text-sm font-semibold text-zinc-900 dark:text-zinc-100">
              {artifact.title || '实时预览'}
            </span>
            <span className="rounded-md bg-indigo-50 dark:bg-indigo-500/15 px-1.5 py-0.5 text-[10px] font-medium uppercase text-indigo-600 dark:text-indigo-300">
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
            onClick={handleDownload}
            title={isSvg || isMermaid ? '下载 SVG' : '下载 HTML'}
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
              key={`${renderKey}-${lang}`}
              title={artifact.title || 'Artifact Preview'}
              sandbox="allow-scripts"
              srcDoc={srcDoc}
              className="h-full w-full border-0 bg-white"
            />
          )
        ) : (
          <pre className="h-full w-full overflow-auto p-4 text-xs leading-relaxed font-mono text-zinc-800 dark:text-zinc-200 bg-zinc-50 dark:bg-[#0d1117]">
            <code>{artifact.code}</code>
          </pre>
        )}
      </div>
    </aside>
  )
}
