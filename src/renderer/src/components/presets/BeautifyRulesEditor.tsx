import { useEffect, useRef, useState } from 'react'
import {
  ArrowDown,
  ArrowUp,
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  Palette,
  Plus,
  Sparkles,
  Trash2,
  Wand2
} from 'lucide-react'
import {
  applySafeRegexRulesOutsideCode,
  isSuspiciousRegexPattern,
  sanitizeRegexFlags
} from '@shared/promptAssembly'
import type { RegexRule, RegexRuleScope } from '@shared/types'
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
  onInsertCardHint?: (hintText: string) => 'inserted' | 'exists'
}

const SCOPE_OPTIONS: Array<{ value: RegexRuleScope; label: string; short: string }> = [
  { value: 'display', label: '仅界面显示（省 Token）', short: '仅显示' },
  { value: 'prompt', label: '仅发送给模型（清洗历史）', short: '仅发模型' },
  { value: 'both', label: '显示 + 发送都生效', short: '双向' }
]

function scopeBadge(scope?: RegexRuleScope): string {
  return SCOPE_OPTIONS.find((o) => o.value === (scope ?? 'display'))?.short ?? '仅显示'
}

export function RegexRulesEditor({
  rules,
  onChange,
  compact,
  onInsertCardHint
}: RegexRulesEditorProps) {
  const [expandedIds, setExpandedIds] = useState<Record<string, boolean>>({})
  const [testOpen, setTestOpen] = useState(false)
  const [hintStatus, setHintStatus] = useState<'copied' | 'inserted' | 'exists' | 'error' | null>(null)
  const [sampleInput, setSampleInput] = useState(
    '[状态|体力 95/100|当前位置：晨雾客栈 · 心情平稳]\n\n<think_box>他嘴上说着无所谓，袖口却悄悄攥紧了那枚旧铜钱。</think_box>'
  )
  const hintTimerRef = useRef<number | null>(null)

  useEffect(() => {
    return () => {
      if (hintTimerRef.current) clearTimeout(hintTimerRef.current)
    }
  }, [])

  const scheduleHintClear = (ms: number) => {
    if (hintTimerRef.current) clearTimeout(hintTimerRef.current)
    hintTimerRef.current = window.setTimeout(() => {
      hintTimerRef.current = null
      setHintStatus(null)
    }, ms)
  }

  const toggleExpand = (id: string) => {
    setExpandedIds((prev) => ({ ...prev, [id]: !prev[id] }))
  }

  const addRule = (preset?: Omit<RegexRule, 'id'>) => {
    const newRule: RegexRule = preset
      ? { ...preset, id: uid(), scope: preset.scope ?? 'display' }
      : {
          id: uid(),
          name: `美化规则 ${rules.length + 1}`,
          pattern: '',
          flags: 'gs',
          replacement: '',
          enabled: true,
          scope: 'display'
        }
    onChange([...rules, newRule])
    setExpandedIds((prev) => ({ ...prev, [newRule.id]: true }))
  }

  const updateRule = (id: string, patch: Partial<RegexRule>) => {
    onChange(rules.map((r) => (r.id === id ? { ...r, ...patch } : r)))
  }

  const moveRule = (idx: number, delta: -1 | 1) => {
    const target = idx + delta
    if (target < 0 || target >= rules.length) return
    const next = [...rules]
    const [item] = next.splice(idx, 1)
    next.splice(target, 0, item)
    onChange(next)
  }

  const removeRule = (id: string) => {
    onChange(rules.filter((r) => r.id !== id))
  }

  const testDisplay = testOpen ? applySafeRegexRulesOutsideCode(sampleInput, rules, 'display') : null
  const testPrompt = testOpen ? applySafeRegexRulesOutsideCode(sampleInput, rules, 'prompt') : null

  const handleCardHintAction = () => {
    if (onInsertCardHint) {
      const status = onInsertCardHint(CARD_OUTPUT_SYSTEM_HINT)
      setHintStatus(status)
      scheduleHintClear(2000)
      return
    }
    void navigator.clipboard
      .writeText(CARD_OUTPUT_SYSTEM_HINT)
      .then(() => {
        setHintStatus('copied')
        scheduleHintClear(1800)
      })
      .catch(() => {
        setHintStatus('error')
        scheduleHintClear(2000)
      })
  }

  const hintLabel =
    hintStatus === 'inserted'
      ? '已写入预设'
      : hintStatus === 'exists'
        ? '预设中已存在'
        : hintStatus === 'copied'
          ? '已复制输出指令'
          : hintStatus === 'error'
            ? '复制失败'
            : onInsertCardHint
              ? '一键写入当前预设'
              : '复制省Token卡片指令'

  return (
    <div className="space-y-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 text-xs font-medium text-[var(--text-secondary)]">
          <Wand2 className="h-3.5 w-3.5 text-teal-600 dark:text-teal-400" />
          <span>正则美化 / 清洗 ({rules.length})</span>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={handleCardHintAction}
            title={
              onInsertCardHint
                ? '自动把省 Token 卡片输出指令写入当前预设系统提示词（自动防重复）'
                : '复制后可贴进预设系统提示词，让模型只输出超短标签即可渲染成 H5 卡片'
            }
            className="inline-flex items-center gap-1 rounded-lg border border-[var(--border-subtle)] px-2 py-1 text-[11px] text-[var(--text-secondary)] hover:bg-[var(--bg-muted)] whitespace-nowrap"
          >
            {hintStatus ? (
              <Check className="h-3 w-3 text-emerald-500" />
            ) : onInsertCardHint ? (
              <Sparkles className="h-3 w-3 text-teal-600 dark:text-teal-400" />
            ) : (
              <Copy className="h-3 w-3" />
            )}
            <span>{hintLabel}</span>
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
          支持按作用范围配置：仅在界面渲染精美 H5 卡片（省 Token），或在发回模型前自动清洗历史冗余标签。
        </div>
      ) : (
        <div className="space-y-2">
          {rules.map((rule, idx) => {
            const expanded = expandedIds[rule.id] ?? false
            let regexError: string | null = null
            if (rule.pattern) {
              if (isSuspiciousRegexPattern(rule.pattern)) {
                regexError = '检测到可能导致卡顿的嵌套量词，运行时将自动跳过'
              } else {
                try {
                  new RegExp(rule.pattern, sanitizeRegexFlags(rule.flags, true))
                } catch (err) {
                  regexError = err instanceof Error ? err.message : '正则语法错误'
                }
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
                <div className="flex items-center gap-1.5 px-2.5 py-2">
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
                        需检查
                      </span>
                    )}
                  </button>

                  <div className="flex shrink-0 items-center gap-0.5">
                    <span
                      className={cn(
                        'whitespace-nowrap rounded px-1.5 py-0.5 text-[10px]',
                        rule.scope === 'prompt'
                          ? 'bg-sky-500/12 text-sky-700 dark:text-sky-300'
                          : rule.scope === 'both'
                            ? 'bg-purple-500/12 text-purple-700 dark:text-purple-300'
                            : 'bg-[var(--bg-muted)] text-[var(--text-muted)]'
                      )}
                    >
                      {scopeBadge(rule.scope)}
                    </span>
                    <button
                      type="button"
                      disabled={idx === 0}
                      onClick={() => moveRule(idx, -1)}
                      className="inline-flex min-w-7 min-h-7 items-center justify-center rounded p-1 text-[var(--text-muted)] hover:bg-[var(--bg-muted)] disabled:opacity-30"
                      title="上移（按顺序执行）"
                    >
                      <ArrowUp className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      disabled={idx === rules.length - 1}
                      onClick={() => moveRule(idx, 1)}
                      className="inline-flex min-w-7 min-h-7 items-center justify-center rounded p-1 text-[var(--text-muted)] hover:bg-[var(--bg-muted)] disabled:opacity-30"
                      title="下移（按顺序执行）"
                    >
                      <ArrowDown className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => removeRule(rule.id)}
                      className="inline-flex min-w-7 min-h-7 items-center justify-center rounded p-1 text-[var(--text-muted)] hover:bg-rose-50 hover:text-rose-600 dark:hover:bg-rose-500/15"
                      title="删除规则"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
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
                        <label className="mb-1 block text-[11px] text-[var(--text-muted)]">作用范围</label>
                        <select
                          value={rule.scope ?? 'display'}
                          onChange={(e) =>
                            updateRule(rule.id, { scope: e.target.value as RegexRuleScope })
                          }
                          className="h-8 w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-muted)]/50 px-2.5 text-xs outline-none focus:border-teal-600"
                        >
                          {SCOPE_OPTIONS.map((opt) => (
                            <option key={opt.value} value={opt.value}>
                              {opt.label}
                            </option>
                          ))}
                        </select>
                      </div>
                    </div>

                    <div className="flex gap-1.5">
                      <div className="min-w-0 flex-1">
                        <label className="mb-1 block text-[11px] text-[var(--text-muted)]">
                          匹配正则 Pattern
                        </label>
                        <input
                          type="text"
                          value={rule.pattern}
                          onChange={(e) => updateRule(rule.id, { pattern: e.target.value })}
                          placeholder="例如：\[状态\|([^\]]+)\]"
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

                    {regexError && (
                      <div className="rounded-lg bg-rose-500/10 px-2.5 py-1 text-[11px] text-rose-600 dark:text-rose-400">
                        {regexError}
                      </div>
                    )}

                    <div>
                      <label className="mb-1 block text-[11px] text-[var(--text-muted)]">
                        替换模板（支持 $1, $2 捕获组、HTML/CSS 卡片代码或留空删除）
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
            输入测试文本（同时预览显示层渲染与发送给模型的清洗结果）
          </label>
          <textarea
            rows={2}
            value={sampleInput}
            onChange={(e) => setSampleInput(e.target.value)}
            className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-1.5 font-mono text-xs outline-none"
          />
          <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2.5">
            <div className="mb-1 flex flex-wrap items-center justify-between gap-1 text-[10px] text-[var(--text-muted)]">
              <span>界面渲染预览（display / both，代码块外生效）</span>
              <span>
                {testDisplay?.truncated
                  ? '输入或输出超长，已截断跳过部分规则'
                  : testDisplay?.matched
                    ? `已命中：${testDisplay.matchedRuleNames.join('、')}`
                    : testDisplay?.skippedRuleNames.length
                      ? `已跳过：${testDisplay.skippedRuleNames.join('、')}`
                      : '未命中显示规则'}
              </span>
            </div>
            <MarkdownRenderer content={testDisplay?.output ?? sampleInput} readOnlyPreview={true} />
          </div>
          {testPrompt &&
            (testPrompt.matched || testPrompt.truncated || testPrompt.skippedRuleNames.length > 0) && (
              <div className="rounded-lg border border-sky-500/25 bg-sky-500/[0.05] p-2.5">
                <div className="mb-1 flex flex-wrap items-center justify-between gap-1 text-[10px] text-sky-700 dark:text-sky-300">
                  <span>发送给模型的文本（prompt / both，代码块外生效）</span>
                  <span>
                    {testPrompt.truncated
                      ? '输入或输出超长，已截断跳过部分规则'
                      : testPrompt.matched
                        ? `已清洗：${testPrompt.matchedRuleNames.join('、')}`
                        : `已跳过：${testPrompt.skippedRuleNames.join('、')}`}
                  </span>
                </div>
                <pre className="whitespace-pre-wrap break-words font-mono text-[11px] text-[var(--text-secondary)]">
                  {testPrompt.output || '（已清空）'}
                </pre>
              </div>
            )}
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
  const [copiedContract, setCopiedContract] = useState<'idle' | 'copied' | 'error'>('idle')
  const copyTimerRef = useRef<number | null>(null)

  useEffect(() => {
    return () => {
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current)
    }
  }, [])

  const handleCopyContract = () => {
    void navigator.clipboard
      .writeText(CHATONE_STYLE_CONTRACT_PROMPT)
      .then(() => {
        setCopiedContract('copied')
        if (copyTimerRef.current) clearTimeout(copyTimerRef.current)
        copyTimerRef.current = window.setTimeout(() => {
          copyTimerRef.current = null
          setCopiedContract('idle')
        }, 1800)
      })
      .catch(() => {
        setCopiedContract('error')
        if (copyTimerRef.current) clearTimeout(copyTimerRef.current)
        copyTimerRef.current = window.setTimeout(() => {
          copyTimerRef.current = null
          setCopiedContract('idle')
        }, 2000)
      })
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
            title="复制包含 ChatOne 界面元素类名与变量的提示词，可直接发给网页版 AI 生成精准 CSS"
            className="inline-flex min-h-7 items-center gap-1 rounded-md border border-[var(--border-subtle)] px-2 py-0.5 text-[11px] text-[var(--text-secondary)] hover:border-teal-500/50 hover:text-teal-700 dark:hover:text-teal-300 whitespace-nowrap"
          >
            {copiedContract === 'copied' ? (
              <Check className="h-3 w-3 text-emerald-500" />
            ) : (
              <Copy className="h-3 w-3" />
            )}
            <span>
              {copiedContract === 'copied'
                ? '已复制元素规范'
                : copiedContract === 'error'
                  ? '复制失败'
                  : '复制规范给外部 AI'}
            </span>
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
