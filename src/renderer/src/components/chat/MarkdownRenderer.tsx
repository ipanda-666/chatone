import React, { useEffect, useId, useMemo, useRef, useState } from 'react'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import remarkMath from 'remark-math'
import rehypeKatex from 'rehype-katex'
import rehypeHighlight from 'rehype-highlight'
import { Check, Copy, Play } from 'lucide-react'
import { useAppStore } from '@/store/useAppStore'
import { getBridge } from '@/lib/bridge'
import { splitContentSegments } from '@/lib/displayPipeline'
import { cn } from '@/lib/utils'
import { InlineHtmlCard } from './InlineHtmlCard'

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

interface MarkdownRendererProps {
  content: string
  className?: string
  streaming?: boolean
  disableInlineHtml?: boolean
  conversationId?: string
  collapseInlineCards?: boolean
  readOnlyPreview?: boolean
}

function extractText(node: React.ReactNode): string {
  if (node == null || typeof node === 'boolean') return ''
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(extractText).join('')
  if (React.isValidElement(node)) {
    const props = node.props as { children?: React.ReactNode }
    return extractText(props.children)
  }
  return ''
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

function isSafeSvgHref(rawValue: string): boolean {
  const trimmed = rawValue.replace(/[\u0000-\u0020\u007f-\u009f]+/g, '')
  return trimmed.startsWith('#')
}

function sanitizeSvgNode(node: Node): void {
  const children = Array.from(node.childNodes)
  for (const child of children) {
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
    const attrs = Array.from(el.attributes)
    for (const attr of attrs) {
      const name = attr.name.toLowerCase()
      const localName = (attr.localName || attr.name).toLowerCase()
      if (name.startsWith('on')) {
        el.removeAttribute(attr.name)
        continue
      }
      if (localName === 'href' && !isSafeSvgHref(attr.value)) {
        el.removeAttribute(attr.name)
        continue
      }
      if (name === 'style' && /url\s*\(|@import|expression\s*\(|javascript:|vbscript:/i.test(attr.value)) {
        el.removeAttribute(attr.name)
        continue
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

function sanitizeMermaidSvg(svg: string): string {
  if (!svg || typeof DOMParser === 'undefined') return ''
  const parser = new DOMParser()
  const doc = parser.parseFromString(svg, 'image/svg+xml')
  if (doc.querySelector('parsererror')) return ''
  const root = doc.documentElement
  if (!root || (root.localName || root.tagName).toLowerCase() !== 'svg') return ''
  sanitizeSvgNode(root)
  return new XMLSerializer().serializeToString(root)
}

const PREVIEWABLE_LANGS = new Set(['html', 'htm', 'svg', 'mermaid'])

interface MermaidBlockProps {
  code: string
  streaming?: boolean
}

const MermaidBlock: React.FC<MermaidBlockProps> = ({ code, streaming }) => {
  const openArtifact = useAppStore((s) => s.openArtifact)
  const theme = useAppStore((s) => s.settings.theme)
  const rawId = useId().replace(/[^a-zA-Z0-9_-]/g, '')
  const [svg, setSvg] = useState<string>('')
  const [error, setError] = useState<string | null>(null)
  const [copied, setCopied] = useState(false)
  const [showCode, setShowCode] = useState(false)
  const [systemIsDark, setSystemIsDark] = useState(() =>
    typeof window !== 'undefined' ? window.matchMedia('(prefers-color-scheme: dark)').matches : false
  )
  const copyTimerRef = useRef<number | null>(null)

  useEffect(() => {
    const media = window.matchMedia('(prefers-color-scheme: dark)')
    const onChange = () => setSystemIsDark(media.matches)
    onChange()
    media.addEventListener('change', onChange)
    return () => {
      media.removeEventListener('change', onChange)
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current)
    }
  }, [])

  const isDark = theme === 'dark' || (theme === 'system' && systemIsDark)

  useEffect(() => {
    let cancelled = false
    const renderId = `mmd-${rawId}-${Date.now()}`
    const timer = setTimeout(
      async () => {
        try {
          const mermaid = await loadMermaid()
          if (cancelled) return
          mermaid.initialize({
            startOnLoad: false,
            theme: isDark ? 'dark' : 'default',
            securityLevel: 'strict',
            suppressErrorRendering: true,
            htmlLabels: false
          })
          const { svg: rendered } = await mermaid.render(renderId, code)
          if (!cancelled) {
            const cleaned = sanitizeMermaidSvg(rendered)
            if (cleaned) {
              setSvg(cleaned)
              setError(null)
            } else {
              setSvg('')
              setError('SVG 输出解析失败或被安全策略拦截')
            }
          }
        } catch (err) {
          document.getElementById(`d${renderId}`)?.remove()
          if (!cancelled) {
            setError(err instanceof Error ? err.message : String(err))
          }
        }
      },
      streaming ? 250 : 0
    )

    return () => {
      cancelled = true
      clearTimeout(timer)
      document.getElementById(`d${renderId}`)?.remove()
    }
  }, [code, isDark, rawId, streaming])

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(code)
      setCopied(true)
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current)
      copyTimerRef.current = window.setTimeout(() => setCopied(false), 1800)
    } catch {
      // ignore clipboard errors
    }
  }

  return (
    <div className="my-3 overflow-hidden rounded-xl border border-zinc-200 dark:border-white/[0.1] bg-zinc-50 dark:bg-[#0d1117]">
      <div className="flex items-center justify-between border-b border-zinc-200 dark:border-white/[0.08] bg-zinc-100/80 dark:bg-white/[0.04] px-3 py-1.5 text-xs">
        <div className="flex items-center gap-2">
          <span className="chatone-accent-pill rounded border px-1.5 py-0.5 text-[11px] font-medium uppercase">
            mermaid
          </span>
          <button
            type="button"
            onClick={() => setShowCode((v) => !v)}
            className="text-[11px] text-zinc-500 hover:text-zinc-800 dark:text-zinc-400 dark:hover:text-zinc-200"
          >
            {showCode ? '查看图表' : '查看源码'}
          </button>
        </div>

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => openArtifact('Mermaid 图表预览', 'mermaid', code)}
            className="chatone-btn-primary flex items-center gap-1 rounded-md px-2 py-0.5 text-[11px] font-medium"
          >
            <Play className="h-3 w-3" />
            <span>实时预览</span>
          </button>
          <button
            type="button"
            onClick={() => void handleCopy()}
            className="flex items-center gap-1 rounded-md px-2 py-0.5 text-[11px] text-zinc-600 hover:bg-zinc-200/70 dark:text-zinc-300 dark:hover:bg-white/10"
          >
            {copied ? <Check className="h-3 w-3 text-emerald-500" /> : <Copy className="h-3 w-3" />}
            <span>{copied ? '已复制' : '复制'}</span>
          </button>
        </div>
      </div>

      {showCode || (!svg && error) ? (
        <pre className="overflow-x-auto p-3 text-xs font-mono text-zinc-800 dark:text-zinc-200 bg-transparent">
          <code>{code}</code>
          {!showCode && error && !streaming && (
            <div className="mt-2 text-[11px] text-amber-600 dark:text-amber-400">
              Mermaid 语法暂无法渲染：{error}
            </div>
          )}
        </pre>
      ) : svg ? (
        <div
          className="flex justify-center overflow-x-auto bg-white dark:bg-[#0d1117] p-4 [&_svg]:max-w-full [&_svg]:h-auto"
          dangerouslySetInnerHTML={{ __html: svg }}
        />
      ) : (
        <div className="p-4 text-xs text-zinc-400">正在渲染 Mermaid 图表...</div>
      )}
    </div>
  )
}

interface CodeBlockWrapperProps {
  language: string
  rawCode: string
  children: React.ReactNode
}

const CodeBlockWrapper: React.FC<CodeBlockWrapperProps> = ({ language, rawCode, children }) => {
  const openArtifact = useAppStore((s) => s.openArtifact)
  const [copied, setCopied] = useState(false)
  const copyTimerRef = useRef<number | null>(null)
  const normalizedLang = language.toLowerCase()
  const canPreview = PREVIEWABLE_LANGS.has(normalizedLang)

  useEffect(() => {
    return () => {
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current)
    }
  }, [])

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(rawCode)
      setCopied(true)
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current)
      copyTimerRef.current = window.setTimeout(() => setCopied(false), 1800)
    } catch {
      // ignore clipboard errors
    }
  }

  return (
    <div className="my-3 overflow-hidden rounded-xl border border-zinc-200/90 dark:border-white/[0.1] bg-[#0d1117] shadow-xs">
      <div className="flex items-center justify-between border-b border-white/[0.08] bg-[#161b22] px-3 py-1.5 text-xs">
        <span className="rounded bg-white/[0.08] px-1.5 py-0.5 font-mono text-[11px] text-zinc-300">
          {language || 'text'}
        </span>

        <div className="flex items-center gap-1.5">
          {canPreview && (
            <button
              type="button"
              onClick={() =>
                openArtifact(`${normalizedLang.toUpperCase()} 预览`, normalizedLang, rawCode)
              }
              className="chatone-btn-primary flex items-center gap-1 rounded-md px-2 py-0.5 text-[11px] font-medium"
            >
              <Play className="h-3 w-3" />
              <span>实时预览</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => void handleCopy()}
            className="flex items-center gap-1 rounded-md px-2 py-0.5 text-[11px] text-zinc-300 hover:bg-white/10 transition-colors"
          >
            {copied ? <Check className="h-3 w-3 text-emerald-400" /> : <Copy className="h-3 w-3" />}
            <span>{copied ? '已复制' : '复制'}</span>
          </button>
        </div>
      </div>

      <pre className="!m-0 overflow-x-auto p-3.5 text-[13px] leading-relaxed">{children}</pre>
    </div>
  )
}

export const MarkdownRenderer: React.FC<MarkdownRendererProps> = React.memo(
  ({
    content,
    className,
    streaming,
    disableInlineHtml,
    conversationId,
    collapseInlineCards,
    readOnlyPreview
  }) => {
    const inlineHtmlMode = useAppStore((s) => s.settings.inlineHtmlMode ?? 'all-html')
    const segments = useMemo(
      () =>
        splitContentSegments(
          content,
          disableInlineHtml ? 'off' : inlineHtmlMode,
          streaming
        ),
      [content, disableInlineHtml, inlineHtmlMode, streaming]
    )

    const components = useMemo(
      () => ({
        pre({ children }: { children?: React.ReactNode }) {
          const childArray = React.Children.toArray(children)
          const firstChild = childArray[0]
          let language = ''
          let rawCode = ''

          if (React.isValidElement(firstChild)) {
            const props = firstChild.props as {
              className?: string
              children?: React.ReactNode
            }
            const match = /language-([\w-]+)/.exec(props.className || '')
            language = match?.[1] || ''
            rawCode = extractText(props.children).replace(/\n$/, '')
          } else {
            rawCode = extractText(children).replace(/\n$/, '')
          }

          if (language.toLowerCase() === 'mermaid') {
            return <MermaidBlock code={rawCode} streaming={streaming} />
          }

          return (
            <CodeBlockWrapper language={language} rawCode={rawCode}>
              {children}
            </CodeBlockWrapper>
          )
        },
        a({ href, children, ...props }: React.AnchorHTMLAttributes<HTMLAnchorElement>) {
          return (
            <a
              {...props}
              href={href}
              onClick={(e) => {
                e.preventDefault()
                if (href && /^https?:\/\//i.test(href)) {
                  void getBridge().openExternal(href).catch(() => {})
                }
              }}
            >
              {children}
            </a>
          )
        }
      }),
      [streaming]
    )

    return (
      <div className={cn('chatone-prose text-[14px]', className)}>
        {segments.map((seg, idx) =>
          seg.type === 'html-card' ? (
            <InlineHtmlCard
              key={`card-${idx}`}
              html={seg.html}
              label={seg.label}
              conversationId={conversationId}
              defaultCollapsed={collapseInlineCards}
              readOnlyPreview={readOnlyPreview}
            />
          ) : (
            <ReactMarkdown
              key={`md-${idx}`}
              remarkPlugins={[remarkGfm, remarkMath]}
              rehypePlugins={[rehypeKatex, rehypeHighlight]}
              components={components}
            >
              {seg.content}
            </ReactMarkdown>
          )
        )}
      </div>
    )
  }
)

MarkdownRenderer.displayName = 'MarkdownRenderer'
