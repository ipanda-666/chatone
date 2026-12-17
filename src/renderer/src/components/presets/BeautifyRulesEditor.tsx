import { useState } from 'react'
import { Check, ChevronDown, ChevronRight, Copy, Palette, Plus, Sparkles, Trash2, Wand2 } from 'lucide-react'
import type { RegexRule } from '@shared/types'
import { applyDisplayRegexRules } from '@/lib/displayPipeline'
import {
  CARD_OUTPUT_SYSTEM_HINT,
  CHATONE_STYLE_CONTRACT_PROMPT,
  STARTER_REGEX_CARDS
} from '@/lib/beautifyPacks'
import { cn, uid } from '@/lib/utils'
import { MarkdownRenderer } from '@/components/chat/MarkdownRenderer'

interface RegexRulesEditorProps {
  rules: RegexRule[]
  onChange: (next: RegexRule[]) => void
  compact?: boolean
}

export function RegexRulesEditor({ rules, onChange, compact }: RegexRulesEditorProps) {
  const [expandedIds, setExpandedIds] = useState<Record<string, boolean>>({})
  const [testOpen, setTestOpen] = useState(false)
  const [copiedCardHint, setCopiedCardHint] = useState(false)
  const [sampleInput, setSampleInput] = useState(
    '[状态|体力 95/100|当前位置：晨雾酒馆 · 心情平稳]\n\n<think_box>他嘴上说着无所谓，袖口却悄悄攥紧了那枚旧铜钱。</think_box>'
  )

  const toggleExpand = (id: string) => {
    setExpandedIds((prev) => ({ ...prev, [id]: !prev[id] }))
  }

  const addRule = (preset?: Omit<RegexRule, 'id'>) => {
    const newRule: RegexRule = preset
      ? { ...preset, id: uid() }
      : {
          id: uid(),
          name: `美化规则 ${rules.length + 1}`,
          pattern: '',
          flags: 'gs',
          replacement: '',
          enabled: true
        }
    onChange([...rules, newRule])
    setExpandedIds((prev) => ({ ...prev, [newRule.id]: true }))
  }

  const updateRule = (id: string, patch: Partial<RegexRule>) => {
    onChange(rules.map((r) => (r.id === id ? { ...r, ...patch } : r)))
  }

  const removeRule = (id: string) => {
    onChange(rules.filter((r) => r.id !== id))
  }

  const testResult = testOpen ? applyDisplayRegexRules(sampleInput, rules) : null

  const handleCopyCardHint = () => {
    void navigator.clipboard.writeText(CARD_OUTPUT_SYSTEM_HINT)
    setCopiedCardHint(true)
    window.setTimeout(() => setCopiedCardHint(false), 1800)
  }

  return (
    <div className="space-y-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 text-xs font-medium text-[var(--text-secondary)]">
          <Wand2 className="h-3.5 w-3.5 text-teal-600 dark:text-teal-400" />
          <span>展示层正则美化 ({rules.length})</span>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={handleCopyCardHint}
            title="复制后可贴进预设系统提示词，让模型只输出超短标签即可渲染成 H5 卡片"
            className="inline-flex items-center gap-1 rounded-lg border border-[var(--border-subtle)] px-2 py-1 text-[11px] text-[var(--text-secondary)] hover:bg-[var(--bg-muted)] whitespace-nowrap"
          >
            {copiedCardHint ? (
              <Check className="h-3 w-3 text-emerald-500" />
            ) : (
              <Copy className="h-3 w-3" />
            )}
            <span>{copiedCardHint ? '已复制输出指令' : '复制省Token卡片指令'}</span>
          </button>
          <button
            type="button"
            onClick={() => setTestOpen((v) => !v)}
            className="rounded-lg border border-[var(--border-subtle)] px-2 py-1 text-[11px] text-[var(--text-secondary)] hover:bg-[var(--bg-muted)] whitespace-nowrap"
          >
            {testOpen ? '收起沙盒测试' : '测试效果'}
          </button>
          <button
            type="button"
            onClick={() => addRule()}
            className="inline-flex items-center gap-1 rounded-lg bg-teal-600/12 px-2.5 py-1 text-[11px] font-medium text-teal-700 hover:bg-teal-600/20 dark:bg-teal-400/15 dark:text-teal-300 whitespace-nowrap"
          >
            <Plus className="h-3 w-3" />
            添加规则
          </button>
        </div>
      </div>

      {/* Starter templates */}
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="text-[11px] text-[var(--text-muted)]">开箱即用卡片:</span>
        {STARTER_REGEX_CARDS.map((tpl) => {
          const exists = rules.some((r) => r.pattern === tpl.rule.pattern)
          return (
            <button
              key={tpl.label}
              type="button"
              title={tpl.desc}
              onClick={() => {
                if (!exists) addRule(tpl.rule)
              }}
              className={cn(
                'rounded-md border px-2 py-0.5 text-[10px] transition-colors',
                exists
                  ? 'border-teal-600/40 bg-teal-600/10 text-teal-700 dark:border-teal-400/40 dark:text-teal-300'
                  : 'border-[var(--border-subtle)] bg-[var(--bg-muted)]/60 text-[var(--text-secondary)] hover:border-teal-500/50 hover:text-teal-700 dark:hover:text-teal-300'
              )}
            >
              {exists ? '✓ ' : '+ '}
              {tpl.label}
            </button>
          )
        })}
      </div>

      {rules.length === 0 ? (
        <div className="rounded-xl border border-dashed border-[var(--border-subtle)] px-3 py-4 text-center text-[11px] text-[var(--text-muted)]">
          仅在界面展示时按正则把模型输出的简短标记替换为 HTML/CSS 卡片，发给模型的历史记录仍保持精简原样（省 Token）。
        </div>
      ) : (
        <div className="space-y-2">
          {rules.map((rule) => {
            const expanded = expandedIds[rule.id] ?? false
            let regexError: string | null = null
            if (rule.pattern) {
              try {
                new RegExp(rule.pattern, rule.flags || 'gs')
              } catch (err) {
                regexError = err instanceof Error ? err.message : '正则语法错误'
              }
            }

            return (
              <div
                key={rule.id}
                className={cn(
                  'rounded-xl border transition-colors',
                  rule.enabled
                    ? 'border-[var(--border-subtle)] bg-[var(--bg-surface)]'
                    : 'border-[var(--border-subtle)] bg-[var(--bg-muted)]/40 opacity-75'
                )}
              >
                <div className="flex items-center gap-2 px-2.5 py-2">
                  <button
                    type="button"
                    role="switch"
                    aria-checked={rule.enabled}
                    onClick={() => updateRule(rule.id, { enabled: !rule.enabled })}
                    className={cn(
                      'relative inline-flex h-4.5 w-8 shrink-0 items-center rounded-full transition-colors',
                      rule.enabled ? 'bg-teal-600 dark:bg-teal-500' : 'bg-zinc-300 dark:bg-zinc-700'
                    )}
                  >
                    <span
                      className={cn(
                        'inline-block h-3.5 w-3.5 transform rounded-full bg-white shadow-xs transition-transform',
                        rule.enabled ? 'translate-x-4' : 'translate-x-0.5'
                      )}
                    />
                  </button>

                  <button
                    type="button"
                    onClick={() => toggleExpand(rule.id)}
                    className="flex min-w-0 flex-1 items-center gap-1.5 text-left"
                  >
                    {expanded ? (
                      <ChevronDown className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
                    ) : (
                      <ChevronRight className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
                    )}
                    <span className="truncate text-xs font-medium text-[var(--text-primary)]">
                      {rule.name || '未命名规则'}
                    </span>
                    {regexError && (
                      <span className="shrink-0 whitespace-nowrap rounded bg-rose-500/15 px-1.5 py-0.5 text-[10px] text-rose-600 dark:text-rose-400">
                        语法有误
                      </span>
                    )}
                  </button>

                  <button
                    type="button"
                    onClick={() => removeRule(rule.id)}
                    className="shrink-0 rounded p-0.5 text-[var(--text-muted)] hover:bg-rose-50 hover:text-rose-600 dark:hover:bg-rose-500/15"
                    title="删除规则"
                  >
                    <Trash2 className="h-3 w-3" />
                  </button>
                </div>

                {expanded && (
                  <div className="space-y-2.5 border-t border-[var(--border-subtle)] p-3 text-xs">
                    <div className={cn('grid gap-2', compact ? 'grid-cols-1' : 'grid-cols-1 sm:grid-cols-3')}>
                      <div>
                        <label className="mb-1 block text-[11px] text-[var(--text-muted)]">规则名称</label>
                        <input
                          type="text"
                          value={rule.name}
                          onChange={(e) => updateRule(rule.id, { name: e.target.value })}
                          className="h-8 w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-muted)]/50 px-2.5 text-xs outline-none focus:border-teal-600"
                        />
                      </div>

                      <div className={compact ? '' : 'sm:col-span-2'}>
                        <div className="flex gap-1.5">
                          <div className="min-w-0 flex-1">
                            <label className="mb-1 block text-[11px] text-[var(--text-muted)]">
                              匹配正则 Pattern
                            </label>
                            <input
                              type="text"
                              value={rule.pattern}
                              onChange={(e) => updateRule(rule.id, { pattern: e.target.value })}
                              placeholder="例如：\\[状态\\|([^\\]]+)\\]"
                              className="h-8 w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-muted)]/50 px-2.5 font-mono text-xs outline-none focus:border-teal-600"
                            />
                          </div>
                          <div className="w-16 shrink-0">
                            <label className="mb-1 block text-[11px] text-[var(--text-muted)]">Flags</label>
                            <input
                              type="text"
                              value={rule.flags ?? 'gs'}
                              onChange={(e) => updateRule(rule.id, { flags: e.target.value })}
                              placeholder="gs"
                              className="h-8 w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-muted)]/50 px-2 font-mono text-xs outline-none focus:border-teal-600"
                            />
                          </div>
                        </div>
                      </div>
                    </div>

                    {regexError && (
                      <div className="rounded-lg bg-rose-500/10 px-2.5 py-1 text-[11px] text-rose-600 dark:text-rose-400">
                        {regexError}
                      </div>
                    )}

                    <div>
                      <label className="mb-1 block text-[11px] text-[var(--text-muted)]">
                        替换模板（支持 $1, $2 捕获组、HTML/CSS 卡片代码或 Markdown）
                      </label>
                      <textarea
                        rows={4}
                        value={rule.replacement}
                        onChange={(e) => updateRule(rule.id, { replacement: e.target.value })}
                        placeholder="<style>...</style><div>$1</div>"
                        className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-muted)]/50 px-2.5 py-2 font-mono text-[11px] leading-relaxed outline-none focus:border-teal-600"
                      />
                    </div>
                  </div>
                )}
              </div>
            )
          })}
        </div>
      )}

      {testOpen && (
        <div className="space-y-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-muted)]/35 p-3">
          <label className="block text-[11px] font-medium text-[var(--text-secondary)]">
            输入测试文本（验证展示层正则替换与内联渲染结果）
          </label>
          <textarea
            rows={2}
            value={sampleInput}
            onChange={(e) => setSampleInput(e.target.value)}
            className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-1.5 font-mono text-xs outline-none"
          />
          <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2.5">
            <div className="mb-1 flex items-center justify-between text-[10px] text-[var(--text-muted)]">
              <span>渲染预览</span>
              <span>{testResult?.matched ? '已命中规则 ✓' : '未命中任何启用规则'}</span>
            </div>
            <MarkdownRenderer content={testResult?.output ?? sampleInput} />
          </div>
        </div>
      )}
    </div>
  )
}

interface CustomCssEditorProps {
  value: string
  onChange: (css: string) => void
  onBlur?: () => void
  title?: string
  placeholder?: string
}

const CSS_SNIPPETS: Array<{ label: string; css: string }> = [
  {
    label: '毛玻璃气泡与柔光',
    css: `/* 毛玻璃与柔和圆角示例 */\n.chatone-composer-dock {\n  backdrop-filter: blur(16px);\n  border-radius: 20px;\n}\n.chatone-prose {\n  letter-spacing: 0.01em;\n}`
  },
  {
    label: '自定义暖色调主题',
    css: `/* 覆盖强调色与画布底色 */\n:root {\n  --accent: #b45309;\n  --accent-hover: #92400e;\n  --bg-app: #faf6ee;\n}`
  },
  {
    label: '背景图透明层模板',
    css: `/* 将 URL 替换为本地 file:// 或 https:// 图片地址 */\n/* body { background: url('https://...') center/cover fixed; } */\nmain { background-color: transparent; }`
  }
]

export function CustomCssEditor({
  value,
  onChange,
  onBlur,
  title = '自定义 CSS 样式注入',
  placeholder = '输入任意合法 CSS 规则，实时生效（如覆盖 --accent、调整 .chatone-prose 字体间距或气泡样式）...'
}: CustomCssEditorProps) {
  const [copiedContract, setCopiedContract] = useState(false)

  const handleCopyContract = () => {
    void navigator.clipboard.writeText(CHATONE_STYLE_CONTRACT_PROMPT)
    setCopiedContract(true)
    window.setTimeout(() => setCopiedContract(false), 1800)
  }

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 text-xs font-medium text-[var(--text-secondary)]">
          <Palette className="h-3.5 w-3.5 text-teal-600 dark:text-teal-400" />
          <span>{title}</span>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={handleCopyContract}
            title="复制包含 ChatOne 界面元素类名与变量的提示词，可直接发给豆包/网页版 AI 生成精准 CSS"
            className="inline-flex items-center gap-1 rounded-md border border-[var(--border-subtle)] px-2 py-0.5 text-[11px] text-[var(--text-secondary)] hover:border-teal-500/50 hover:text-teal-700 dark:hover:text-teal-300 whitespace-nowrap"
          >
            {copiedContract ? (
              <Check className="h-3 w-3 text-emerald-500" />
            ) : (
              <Copy className="h-3 w-3" />
            )}
            <span>{copiedContract ? '已复制元素规范' : '复制规范给外部 AI'}</span>
          </button>
          {value.trim() && (
            <button
              type="button"
              onClick={() => {
                onChange('')
                onBlur?.()
              }}
              className="text-[11px] text-[var(--text-muted)] hover:text-rose-500 whitespace-nowrap"
            >
              清空 CSS
            </button>
          )}
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-1.5">
        <span className="inline-flex items-center gap-1 text-[11px] text-[var(--text-muted)]">
          <Sparkles className="h-3 w-3" />
          预设片段:
        </span>
        {CSS_SNIPPETS.map((snip) => (
          <button
            key={snip.label}
            type="button"
            onClick={() => {
              const next = value.trim() ? `${value.trimEnd()}\n\n${snip.css}` : snip.css
              onChange(next)
            }}
            className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-muted)]/60 px-2 py-0.5 text-[10px] text-[var(--text-secondary)] hover:border-teal-500/50 hover:text-teal-700 dark:hover:text-teal-300"
          >
            + {snip.label}
          </button>
        ))}
      </div>

      <textarea
        rows={5}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onBlur={onBlur}
        placeholder={placeholder}
        className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-muted)]/50 px-3 py-2.5 font-mono text-xs leading-relaxed outline-none focus:border-teal-600"
      />
    </div>
  )
}
