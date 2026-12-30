import { useEffect, useRef, useState } from 'react'
import {
  Check,
  Copy,
  Download,
  Image as ImageIcon,
  Loader2,
  Palette,
  RotateCcw,
  Sparkles,
  Trash2,
  Upload,
  Wand2
} from 'lucide-react'
import { useAppStore } from '@/store/useAppStore'
import { getBridge } from '@/lib/bridge'
import {
  CHATONE_H5_CARD_CONTRACT,
  CHATONE_STYLE_CONTRACT_PROMPT,
  parseThemePackage,
  serializeThemePackage,
  THEME_PACKS
} from '@/lib/beautifyPacks'
import { CustomCssEditor, RegexRulesEditor } from '@/components/presets/BeautifyRulesEditor'
import { cn } from '@/lib/utils'

const AI_STYLE_CHIPS = [
  '水墨竹林书房，宣纸底色与朱砂印章点缀',
  '雨夜赛博朋克，深蓝底色搭配青粉霓虹描边与微光',
  '温柔奶油手账风，大圆角气泡与半透明磨砂玻璃',
  '暗金黑曜西幻秘境，羊皮卷边框与古铜光泽'
]

const GRADIENT_WALLPAPERS = [
  {
    label: '晨雾青绿',
    value:
      'radial-gradient(circle at 20% 20%, rgba(20, 184, 166, 0.35), transparent 55%), radial-gradient(circle at 80% 80%, rgba(245, 158, 11, 0.22), transparent 55%), linear-gradient(135deg, #0f172a 0%, #134e4a 100%)'
  },
  {
    label: '星夜极光',
    value:
      'radial-gradient(circle at 75% 15%, rgba(56, 189, 248, 0.32), transparent 52%), radial-gradient(circle at 25% 80%, rgba(168, 85, 247, 0.28), transparent 56%), linear-gradient(160deg, #090d16 0%, #111827 100%)'
  },
  {
    label: '暮色暖茶',
    value:
      'radial-gradient(circle at 30% 20%, rgba(217, 119, 6, 0.25), transparent 58%), radial-gradient(circle at 80% 75%, rgba(180, 83, 9, 0.18), transparent 52%), linear-gradient(135deg, #f5efe4 0%, #eadbc8 100%)'
  }
]

function compressImageToDataUrl(file: File, maxDim = 1920): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onerror = () => reject(new Error('读取图片文件失败'))
    reader.onload = () => {
      const rawUrl = String(reader.result || '')
      if (file.size <= 1.2 * 1024 * 1024) {
        resolve(rawUrl)
        return
      }
      const img = new Image()
      img.onerror = () => resolve(rawUrl)
      img.onload = () => {
        const scale = Math.min(1, maxDim / Math.max(img.width, img.height))
        const w = Math.max(1, Math.round(img.width * scale))
        const h = Math.max(1, Math.round(img.height * scale))
        const canvas = document.createElement('canvas')
        canvas.width = w
        canvas.height = h
        const ctx = canvas.getContext('2d')
        if (!ctx) {
          resolve(rawUrl)
          return
        }
        ctx.drawImage(img, 0, 0, w, h)
        resolve(canvas.toDataURL('image/jpeg', 0.86))
      }
      img.src = rawUrl
    }
    reader.readAsDataURL(file)
  })
}

export function BeautifyStudio() {
  const settings = useAppStore((s) => s.settings)
  const updateSettings = useAppStore((s) => s.updateSettings)
  const generateAiBeautifyCss = useAppStore((s) => s.generateAiBeautifyCss)

  const [customCssDraft, setCustomCssDraft] = useState(settings.customCss || '')
  const [wallpaperDraft, setWallpaperDraft] = useState(settings.wallpaperUrl || '')
  const [aiPrompt, setAiPrompt] = useState('')
  const [aiBusy, setAiBusy] = useState(false)
  const [aiStatus, setAiStatus] = useState<{ ok: boolean; text: string } | null>(null)
  const [previousCss, setPreviousCss] = useState<string | null>(null)
  const [copiedContract, setCopiedContract] = useState<'idle' | 'copied' | 'error'>('idle')
  const [copiedH5Contract, setCopiedH5Contract] = useState<'idle' | 'copied' | 'error'>('idle')
  const [themeNotice, setThemeNotice] = useState<string | null>(null)
  const [editingWallpaperUrl, setEditingWallpaperUrl] = useState(false)
  const [advancedCssOpen, setAdvancedCssOpen] = useState(() => Boolean(settings.customCss?.trim()))

  const cssSaveTimerRef = useRef<number | null>(null)
  const cssDraftRef = useRef(customCssDraft)
  const persistedCssRef = useRef(settings.customCss || '')
  const updateSettingsRef = useRef(updateSettings)
  const contractTimerRef = useRef<number | null>(null)
  const h5ContractTimerRef = useRef<number | null>(null)
  const themeNoticeTimerRef = useRef<number | null>(null)
  const wallpaperInputRef = useRef<HTMLInputElement>(null)
  const themeImportRef = useRef<HTMLInputElement>(null)

  cssDraftRef.current = customCssDraft
  persistedCssRef.current = settings.customCss || ''
  updateSettingsRef.current = updateSettings

  const flushCssDraft = () => {
    if (cssSaveTimerRef.current) {
      clearTimeout(cssSaveTimerRef.current)
      cssSaveTimerRef.current = null
    }
    if (cssDraftRef.current !== persistedCssRef.current) {
      persistedCssRef.current = cssDraftRef.current
      void updateSettingsRef.current({ customCss: cssDraftRef.current }).catch(() => {})
    }
  }

  const showThemeNotice = (msg: string, ms = 2600) => {
    setThemeNotice(msg)
    if (themeNoticeTimerRef.current) clearTimeout(themeNoticeTimerRef.current)
    themeNoticeTimerRef.current = window.setTimeout(() => {
      themeNoticeTimerRef.current = null
      setThemeNotice(null)
    }, ms)
  }

  useEffect(() => {
    if (!cssSaveTimerRef.current) {
      setCustomCssDraft(settings.customCss || '')
    }
  }, [settings.customCss])

  useEffect(() => {
    setWallpaperDraft(settings.wallpaperUrl || '')
    if (!(settings.wallpaperUrl || '').startsWith('data:image/')) {
      setEditingWallpaperUrl(false)
    }
  }, [settings.wallpaperUrl])

  useEffect(() => {
    return () => {
      flushCssDraft()
      if (contractTimerRef.current) clearTimeout(contractTimerRef.current)
      if (h5ContractTimerRef.current) clearTimeout(h5ContractTimerRef.current)
      if (themeNoticeTimerRef.current) clearTimeout(themeNoticeTimerRef.current)
    }
  }, [])

  const activePackId = settings.themePackId || 'default'

  const handleSelectThemePack = (packId: string) => {
    void updateSettings({ themePackId: packId })
  }

  const handlePickWallpaper = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file) return
    try {
      const dataUrl = await compressImageToDataUrl(file)
      setWallpaperDraft(dataUrl)
      await updateSettings({ wallpaperUrl: dataUrl })
    } catch (err) {
      setAiStatus({ ok: false, text: err instanceof Error ? err.message : '图片加载失败' })
    }
  }

  const handleAiGenerate = async () => {
    if (!aiPrompt.trim() || aiBusy) return
    setAiBusy(true)
    setAiStatus(null)
    try {
      const { css, summary } = await generateAiBeautifyCss(aiPrompt)
      setPreviousCss(settings.customCss || '')
      setCustomCssDraft(css)
      setAdvancedCssOpen(true)
      await updateSettings({ customCss: css })
      setAiStatus({
        ok: true,
        text: summary ? `已生成并套用：${summary}` : '已生成全新视觉样式并实时套用！'
      })
    } catch (err) {
      setAiStatus({
        ok: false,
        text: err instanceof Error ? err.message : 'AI 美化生成失败'
      })
    } finally {
      setAiBusy(false)
    }
  }

  const handleUndoAiCss = async () => {
    if (previousCss === null) return
    const restore = previousCss
    setPreviousCss(null)
    setCustomCssDraft(restore)
    await updateSettings({ customCss: restore })
    setAiStatus({ ok: true, text: '已还原到上一版 CSS 样式' })
  }

  const handleCopyContract = () => {
    void navigator.clipboard
      .writeText(CHATONE_STYLE_CONTRACT_PROMPT)
      .then(() => {
        setCopiedContract('copied')
        if (contractTimerRef.current) clearTimeout(contractTimerRef.current)
        contractTimerRef.current = window.setTimeout(() => {
          contractTimerRef.current = null
          setCopiedContract('idle')
        }, 1800)
      })
      .catch(() => {
        setCopiedContract('error')
        if (contractTimerRef.current) clearTimeout(contractTimerRef.current)
        contractTimerRef.current = window.setTimeout(() => {
          contractTimerRef.current = null
          setCopiedContract('idle')
        }, 2000)
      })
  }

  const handleCopyH5Contract = () => {
    void navigator.clipboard
      .writeText(CHATONE_H5_CARD_CONTRACT)
      .then(() => {
        setCopiedH5Contract('copied')
        if (h5ContractTimerRef.current) clearTimeout(h5ContractTimerRef.current)
        h5ContractTimerRef.current = window.setTimeout(() => {
          h5ContractTimerRef.current = null
          setCopiedH5Contract('idle')
        }, 1800)
      })
      .catch(() => {
        setCopiedH5Contract('error')
        if (h5ContractTimerRef.current) clearTimeout(h5ContractTimerRef.current)
        h5ContractTimerRef.current = window.setTimeout(() => {
          h5ContractTimerRef.current = null
          setCopiedH5Contract('idle')
        }, 2000)
      })
  }

  const handleExportThemePackage = async () => {
    const activePack = THEME_PACKS.find((p) => p.id === activePackId)
    const json = serializeThemePackage({
      name: `${activePack?.name || '自定义'} 皮肤包`,
      themePackId: activePackId,
      wallpaperUrl: settings.wallpaperUrl || '',
      wallpaperOpacity: settings.wallpaperOpacity,
      wallpaperBlur: settings.wallpaperBlur,
      wallpaperScrim: settings.wallpaperScrim,
      wallpaperFit: settings.wallpaperFit,
      customCss: cssDraftRef.current,
      regexRules: settings.regexRules ?? []
    })
    try {
      const res = await getBridge().exportTextFile(
        `chatone-theme-${activePackId || 'custom'}.chatone-theme.json`,
        json,
        'application/json;charset=utf-8'
      )
      if (res.saved) {
        showThemeNotice('已导出完整皮肤包（含皮肤、壁纸、CSS 与正则卡片）', 2600)
      }
    } catch (err) {
      showThemeNotice(err instanceof Error ? err.message : '导出皮肤包失败', 3000)
    }
  }

  const handleImportThemePackage = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file) return
    try {
      const text = await file.text()
      const pkg = parseThemePackage(text)
      if (cssSaveTimerRef.current) {
        clearTimeout(cssSaveTimerRef.current)
        cssSaveTimerRef.current = null
      }
      await updateSettings({
        themePackId: pkg.themePackId ?? 'default',
        wallpaperUrl: pkg.wallpaperUrl ?? '',
        ...(pkg.wallpaperOpacity !== undefined ? { wallpaperOpacity: pkg.wallpaperOpacity } : {}),
        ...(pkg.wallpaperBlur !== undefined ? { wallpaperBlur: pkg.wallpaperBlur } : {}),
        ...(pkg.wallpaperScrim !== undefined ? { wallpaperScrim: pkg.wallpaperScrim } : {}),
        ...(pkg.wallpaperFit !== undefined ? { wallpaperFit: pkg.wallpaperFit } : {}),
        customCss: pkg.customCss ?? '',
        ...(pkg.regexRules ? { regexRules: pkg.regexRules } : {})
      })
      cssDraftRef.current = pkg.customCss ?? ''
      persistedCssRef.current = pkg.customCss ?? ''
      setCustomCssDraft(pkg.customCss ?? '')
      setWallpaperDraft(pkg.wallpaperUrl ?? '')
      setEditingWallpaperUrl(false)
      showThemeNotice(`已导入并应用皮肤包「${pkg.name || '导入皮肤'}」`, 2600)
    } catch (err) {
      showThemeNotice(err instanceof Error ? err.message : '导入皮肤包失败', 3000)
    }
  }

  return (
    <div className="h-full overflow-y-auto p-4 @lg:p-6">
      <div className="mx-auto max-w-3xl space-y-5">
        {/* 1. One-Click Atmosphere Theme Packs */}
        <section className="chatone-card rounded-2xl p-4 @lg:p-6 space-y-3.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="flex items-center gap-1.5 text-sm font-semibold">
                <Palette className="h-4 w-4" style={{ color: 'var(--accent)' }} />
                <span>一键切换氛围皮肤</span>
              </h2>
              <p className="mt-0.5 text-xs text-[var(--text-secondary)]">
                不用写一行代码，点击即可更换整套古风、科幻、西幻、毛玻璃或深夜沉浸皮肤，支持一键导出/导入整套皮肤包。
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              <input
                ref={themeImportRef}
                type="file"
                accept=".json"
                onChange={(e) => void handleImportThemePackage(e)}
                className="hidden"
              />
              <button
                type="button"
                onClick={() => themeImportRef.current?.click()}
                className="inline-flex items-center gap-1 whitespace-nowrap rounded-lg border border-[var(--border-subtle)] px-2.5 py-1 text-[11px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-muted)]"
              >
                <Upload className="h-3 w-3" />
                导入皮肤包
              </button>
              <button
                type="button"
                onClick={() => void handleExportThemePackage()}
                className="inline-flex items-center gap-1 whitespace-nowrap rounded-lg border border-[var(--border-subtle)] px-2.5 py-1 text-[11px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-muted)]"
              >
                <Download className="h-3 w-3" />
                导出皮肤包
              </button>
              {activePackId !== 'default' && (
                <button
                  type="button"
                  onClick={() => handleSelectThemePack('default')}
                  className="inline-flex items-center gap-1 whitespace-nowrap rounded-lg border border-[var(--border-subtle)] px-2.5 py-1 text-[11px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-muted)]"
                >
                  <RotateCcw className="h-3 w-3" />
                  恢复默认
                </button>
              )}
            </div>
          </div>

          {themeNotice && (
            <div className="chatone-accent-pill rounded-xl border px-3 py-2 text-xs">
              {themeNotice}
            </div>
          )}

          <div className="grid grid-cols-1 gap-2.5 @sm:grid-cols-2 @xl:grid-cols-3">
            {THEME_PACKS.map((pack) => {
              const selected = activePackId === pack.id
              return (
                <button
                  key={pack.id}
                  type="button"
                  onClick={() => handleSelectThemePack(pack.id)}
                  className={cn(
                    'flex flex-col items-start gap-2 rounded-xl border p-3 text-left transition-all',
                    selected
                      ? 'chatone-accent-pill shadow-xs'
                      : 'border-[var(--border-subtle)] bg-[var(--bg-muted)]/35 hover:border-[var(--accent)]/50'
                  )}
                >
                  <div className="flex w-full items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5">
                      {pack.swatches.map((color, idx) => (
                        <span
                          key={`${pack.id}-${idx}`}
                          className="h-3.5 w-3.5 rounded-full border border-black/15 dark:border-white/20"
                          style={{ backgroundColor: color }}
                        />
                      ))}
                    </div>
                    <span
                      className={cn(
                        'shrink-0 whitespace-nowrap rounded-full px-2 py-0.5 text-[10px] font-medium',
                        selected
                          ? 'chatone-btn-primary'
                          : 'bg-[var(--bg-surface)] text-[var(--text-muted)]'
                      )}
                    >
                      {selected ? '使用中' : pack.badge}
                    </span>
                  </div>
                  <div>
                    <div className="text-xs font-semibold text-[var(--text-primary)]">{pack.name}</div>
                    <div className="mt-0.5 text-[11px] leading-snug text-[var(--text-muted)]">
                      {pack.subtitle}
                    </div>
                  </div>
                </button>
              )
            })}
          </div>
        </section>

        {/* 2. Wallpaper & Backdrop */}
        <section className="chatone-card rounded-2xl p-4 @lg:p-6 space-y-3.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="flex items-center gap-1.5 text-sm font-semibold">
                <ImageIcon className="h-4 w-4" style={{ color: 'var(--accent)' }} />
                <span>聊天区背景壁纸与磨砂调节</span>
              </h2>
              <p className="mt-0.5 text-xs text-[var(--text-secondary)]">
                支持上传本地图片、粘贴图片链接或选择氛围渐变背景；搭配「现代毛玻璃」皮肤效果最佳。
              </p>
            </div>
            {settings.wallpaperUrl && (
              <button
                type="button"
                onClick={() => {
                  setWallpaperDraft('')
                  void updateSettings({ wallpaperUrl: '' })
                }}
                className="inline-flex items-center gap-1 whitespace-nowrap rounded-lg border border-rose-200 px-2.5 py-1 text-[11px] text-rose-600 hover:bg-rose-50 dark:border-rose-500/30 dark:text-rose-300 dark:hover:bg-rose-500/10"
              >
                <Trash2 className="h-3 w-3" />
                清除壁纸
              </button>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <input
              ref={wallpaperInputRef}
              type="file"
              accept="image/*"
              onChange={(e) => void handlePickWallpaper(e)}
              className="hidden"
            />
            <button
              type="button"
              onClick={() => wallpaperInputRef.current?.click()}
              className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-1.5 text-xs font-medium hover:border-teal-600/40"
            >
              <Upload className="h-3.5 w-3.5 text-teal-600 dark:text-teal-400" />
              上传本地壁纸图片
            </button>

            {GRADIENT_WALLPAPERS.map((g) => (
              <button
                key={g.label}
                type="button"
                onClick={() => {
                  setWallpaperDraft(g.value)
                  void updateSettings({ wallpaperUrl: g.value })
                }}
                className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-muted)]/55 px-2.5 py-1.5 text-[11px] text-[var(--text-secondary)] hover:border-teal-600/40"
              >
                <span
                  className="h-3 w-3 rounded-full border border-white/30"
                  style={{ background: g.value }}
                />
                {g.label}
              </button>
            ))}
          </div>

          <div className="flex flex-wrap gap-2">
            <input
              type="text"
              value={
                wallpaperDraft.startsWith('data:image/') && !editingWallpaperUrl
                  ? '[已选择本地图片 · 点击可替换为 URL]'
                  : wallpaperDraft
              }
              onFocus={() => {
                if (wallpaperDraft.startsWith('data:image/')) {
                  setEditingWallpaperUrl(true)
                  setWallpaperDraft('')
                }
              }}
              onChange={(e) => {
                const raw = e.target.value
                if (wallpaperDraft.startsWith('data:image/') && !editingWallpaperUrl) {
                  setEditingWallpaperUrl(true)
                  setWallpaperDraft(raw.replace('[已选择本地图片 · 点击可替换为 URL]', ''))
                  return
                }
                setWallpaperDraft(raw)
              }}
              onBlur={() => {
                if (editingWallpaperUrl && !wallpaperDraft.trim()) {
                  setEditingWallpaperUrl(false)
                  setWallpaperDraft(settings.wallpaperUrl || '')
                  return
                }
                if (
                  !wallpaperDraft.startsWith('data:image/') &&
                  wallpaperDraft.trim() !== (settings.wallpaperUrl || '')
                ) {
                  setEditingWallpaperUrl(false)
                  void updateSettings({ wallpaperUrl: wallpaperDraft.trim() }).catch(() => {})
                }
              }}
              placeholder={
                editingWallpaperUrl && (settings.wallpaperUrl || '').startsWith('data:image/')
                  ? '输入或粘贴新图片 URL（留空失焦将保留原本地图片）'
                  : '或粘贴图片 URL（https://...） / CSS 渐变...'
              }
              className="h-9 min-w-[200px] flex-1 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-muted)]/60 px-3 text-xs outline-none focus:border-teal-600"
            />
            {!wallpaperDraft.startsWith('data:image/') &&
              wallpaperDraft.trim() !== '' &&
              wallpaperDraft.trim() !== (settings.wallpaperUrl || '') && (
                <button
                  type="button"
                  onClick={() => {
                    setEditingWallpaperUrl(false)
                    void updateSettings({ wallpaperUrl: wallpaperDraft.trim() }).catch(() => {})
                  }}
                  className="chatone-btn-primary whitespace-nowrap rounded-xl px-3.5 text-xs font-medium"
                >
                  应用壁纸
                </button>
              )}
          </div>

          <div className="grid grid-cols-1 gap-4 pt-1 @sm:grid-cols-2 text-xs">
            <div className="space-y-1.5">
              <div className="flex justify-between text-[var(--text-secondary)]">
                <span>壁纸浓度 / 透明度</span>
                <span className="font-mono font-medium">
                  {Math.round((settings.wallpaperOpacity ?? 0.3) * 100)}%
                </span>
              </div>
              <input
                type="range"
                min={0.05}
                max={0.95}
                step={0.05}
                value={settings.wallpaperOpacity ?? 0.3}
                onChange={(e) =>
                  void updateSettings({ wallpaperOpacity: parseFloat(e.target.value) })
                }
                className="w-full"
                style={{ accentColor: 'var(--accent)' }}
              />
            </div>

            <div className="space-y-1.5">
              <div className="flex justify-between text-[var(--text-secondary)]">
                <span>背景模糊度 (Blur)</span>
                <span className="font-mono font-medium">{settings.wallpaperBlur ?? 0} px</span>
              </div>
              <input
                type="range"
                min={0}
                max={24}
                step={1}
                value={settings.wallpaperBlur ?? 0}
                onChange={(e) =>
                  void updateSettings({ wallpaperBlur: parseInt(e.target.value, 10) })
                }
                className="w-full"
                style={{ accentColor: 'var(--accent)' }}
              />
            </div>

            <div className="space-y-1.5">
              <div className="flex justify-between text-[var(--text-secondary)]">
                <span>护眼可读性遮罩 (Scrim)</span>
                <span className="font-mono font-medium">
                  {Math.round((settings.wallpaperScrim ?? 0.12) * 100)}%
                </span>
              </div>
              <input
                type="range"
                min={0}
                max={0.85}
                step={0.05}
                value={settings.wallpaperScrim ?? 0.12}
                onChange={(e) =>
                  void updateSettings({ wallpaperScrim: parseFloat(e.target.value) })
                }
                className="w-full"
                style={{ accentColor: 'var(--accent)' }}
              />
            </div>

            <div className="space-y-1.5">
              <div className="flex justify-between text-[var(--text-secondary)]">
                <span>画面填充模式</span>
              </div>
              <select
                value={settings.wallpaperFit ?? 'cover'}
                onChange={(e) =>
                  void updateSettings({ wallpaperFit: e.target.value as 'cover' | 'contain' })
                }
                className="h-8 w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-muted)]/60 px-2.5 text-xs outline-none"
              >
                <option value="cover">铺满画布 (Cover)</option>
                <option value="contain">完整显示 (Contain)</option>
              </select>
            </div>
          </div>
        </section>

        {/* 3. AI One-Sentence Beautify Designer */}
        <section className="chatone-card rounded-2xl p-4 @lg:p-6 space-y-3.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="flex items-center gap-1.5 text-sm font-semibold">
                <Wand2 className="h-4 w-4 text-teal-600 dark:text-teal-400" />
                <span>AI 一句话设计专属美化</span>
              </h2>
              <p className="mt-0.5 text-xs text-[var(--text-secondary)]">
                只需描述想要的画面氛围，AI 会按 ChatOne 公开元素规范自动写好 CSS 并实时生效；也可复制元素规范发给任意外部 AI。
              </p>
            </div>
            <button
              type="button"
              onClick={handleCopyContract}
              className="inline-flex min-h-7 items-center gap-1 whitespace-nowrap rounded-lg border border-[var(--border-subtle)] px-2.5 py-1 text-[11px] font-medium text-[var(--text-secondary)] hover:border-teal-600/40 hover:text-teal-700 dark:hover:text-teal-300"
            >
              {copiedContract === 'copied' ? (
                <Check className="h-3.5 w-3.5 text-emerald-500" />
              ) : (
                <Copy className="h-3.5 w-3.5" />
              )}
              <span>
                {copiedContract === 'copied'
                  ? '已复制元素规范'
                  : copiedContract === 'error'
                    ? '复制失败'
                    : '复制规范给外部 AI'}
              </span>
            </button>
          </div>

          <div className="flex flex-wrap gap-1.5">
            {AI_STYLE_CHIPS.map((chip) => (
              <button
                key={chip}
                type="button"
                onClick={() => setAiPrompt(chip)}
                className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-muted)]/55 px-2.5 py-1 text-[11px] text-[var(--text-secondary)] hover:border-teal-600/40 hover:text-teal-700 dark:hover:text-teal-300 text-left"
              >
                {chip}
              </button>
            ))}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <input
              type="text"
              value={aiPrompt}
              onChange={(e) => setAiPrompt(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.nativeEvent.isComposing && e.keyCode !== 229) {
                  e.preventDefault()
                  void handleAiGenerate()
                }
              }}
              placeholder="描述你想要的聊天界面风格，例如：古风江湖客栈，木质边框与暗红印章..."
              className="h-9 min-w-[220px] flex-1 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-muted)]/60 px-3 text-xs outline-none focus:border-teal-600"
            />
            <button
              type="button"
              disabled={!aiPrompt.trim() || aiBusy}
              onClick={() => void handleAiGenerate()}
              className="chatone-btn-primary inline-flex items-center gap-1.5 whitespace-nowrap rounded-xl px-4 py-2 text-xs font-medium disabled:opacity-45"
            >
              {aiBusy ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Sparkles className="h-3.5 w-3.5" />
              )}
              <span>{aiBusy ? '设计生成中...' : 'AI 生成并套用'}</span>
            </button>
            {previousCss !== null && (
              <button
                type="button"
                onClick={() => void handleUndoAiCss()}
                className="inline-flex items-center gap-1 whitespace-nowrap rounded-xl border border-[var(--border-subtle)] px-3 py-2 text-xs text-[var(--text-secondary)] hover:bg-[var(--bg-muted)]"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                撤回上一版
              </button>
            )}
          </div>

          {aiStatus && (
            <div
              className={cn(
                'rounded-xl px-3 py-2 text-xs',
                aiStatus.ok
                  ? 'border border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-500/30 dark:bg-emerald-500/10 dark:text-emerald-300'
                  : 'border border-rose-200 bg-rose-50 text-rose-700 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-300'
              )}
            >
              {aiStatus.text}
            </div>
          )}

          <div className="pt-1 border-t border-[var(--border-subtle)]">
            <button
              type="button"
              onClick={() => setAdvancedCssOpen((v) => !v)}
              className="text-xs font-medium text-teal-700 hover:underline dark:text-teal-400"
            >
              {advancedCssOpen ? '▾ 收起自定义 CSS 源码编辑框' : '▸ 展开自定义 CSS 源码编辑框（可粘贴外部 AI 生成的 CSS）'}
            </button>

            {advancedCssOpen && (
              <div className="mt-3">
                <CustomCssEditor
                  value={customCssDraft}
                  onChange={(css) => {
                    cssDraftRef.current = css
                    setCustomCssDraft(css)
                    if (cssSaveTimerRef.current) clearTimeout(cssSaveTimerRef.current)
                    cssSaveTimerRef.current = window.setTimeout(() => {
                      cssSaveTimerRef.current = null
                      persistedCssRef.current = css
                      void updateSettingsRef.current({ customCss: css }).catch(() => {})
                    }, 350)
                  }}
                  onBlur={flushCssDraft}
                />
              </div>
            )}
          </div>
        </section>

        {/* 4. Inline Sandboxed H5 Card Settings */}
        <section className="chatone-card rounded-2xl p-4 @lg:p-6 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-sm font-semibold">消息内联 H5 美化卡片与互动沙箱</h2>
              <p className="mt-0.5 text-xs text-[var(--text-secondary)]">
                自动识别角色卡/模型返回的 H5 代码（含整页 HTML、div+script 卡片及正则转换结果），支持主题色继承与点击按钮回传对话指令。
              </p>
            </div>
            <button
              type="button"
              onClick={handleCopyH5Contract}
              className="inline-flex min-h-7 items-center gap-1 whitespace-nowrap rounded-lg border border-[var(--border-subtle)] px-2.5 py-1 text-[11px] font-medium text-[var(--text-secondary)] hover:border-[var(--accent)]/50 hover:text-[var(--text-primary)]"
            >
              {copiedH5Contract === 'copied' ? (
                <Check className="h-3.5 w-3.5 text-emerald-500" />
              ) : (
                <Copy className="h-3.5 w-3.5" />
              )}
              <span>
                {copiedH5Contract === 'copied'
                  ? '已复制 H5 规范'
                  : copiedH5Contract === 'error'
                    ? '复制失败'
                    : '复制 H5 互动卡片规范'}
              </span>
            </button>
          </div>

          <div className="space-y-3 text-xs">
            <div>
              <label className="mb-1.5 block font-medium text-[var(--text-secondary)]">
                内联 HTML / CSS 渲染模式
              </label>
              <select
                value={settings.inlineHtmlMode ?? 'all-html'}
                onChange={(e) =>
                  void updateSettings({
                    inlineHtmlMode: e.target.value as 'off' | 'cards' | 'all-html'
                  })
                }
                className="h-9 w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-muted)]/60 px-3 outline-none focus:border-teal-600"
              >
                <option value="all-html">
                  全部 HTML/CSS 块与美化卡片自动内联渲染（推荐，支持一键切换查看源码）
                </option>
                <option value="cards">
                  仅渲染美化卡片（card/ui 代码块与正则替换结果；普通 ```html 保留代码高亮）
                </option>
                <option value="off">关闭内联渲染（仅保留标准 Markdown 与右侧预览抽屉）</option>
              </select>
            </div>

            <label className="flex cursor-pointer items-center justify-between gap-3 rounded-xl border border-[var(--border-subtle)] p-3">
              <div>
                <div className="font-medium">允许内联美化卡片运行交互脚本 (JS 沙箱)</div>
                <div className="mt-0.5 text-[11px] text-[var(--text-muted)]">
                  默认关闭（纯 HTML/CSS 安全静态渲染）。开启后将在独立无权限沙箱（sandbox="allow-scripts"）中运行交互按钮与动画脚本，无法访问本地文件或密钥。
                </div>
              </div>
              <input
                type="checkbox"
                checked={Boolean(settings.allowInlineScripts)}
                onChange={(e) => void updateSettings({ allowInlineScripts: e.target.checked })}
                className="h-4 w-4 shrink-0 rounded accent-teal-600"
              />
            </label>

            <div>
              <label className="mb-1.5 block font-medium text-[var(--text-secondary)]">
                仅最近 N 楼自动展开内联卡片（防长对话滚动卡顿）
              </label>
              <select
                value={settings.maxInlineCardDepth ?? 10}
                onChange={(e) =>
                  void updateSettings({ maxInlineCardDepth: Number(e.target.value) })
                }
                className="h-9 w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-muted)]/60 px-3 outline-none focus:border-teal-600"
              >
                <option value={5}>仅最近 5 条消息自动展开（超长对话最流畅）</option>
                <option value={10}>仅最近 10 条消息自动展开（推荐默认）</option>
                <option value={20}>仅最近 20 条消息自动展开</option>
                <option value={0}>全部展开（不自动折叠早期卡片）</option>
              </select>
            </div>
          </div>
        </section>

        {/* 5. Token-saving Regex Card Pipeline */}
        <section className="chatone-card rounded-2xl p-4 @lg:p-6 space-y-3">
          <div>
            <h2 className="text-sm font-semibold">全局展示层正则美化（省 Token 卡片引擎）</h2>
            <p className="mt-0.5 text-xs text-[var(--text-secondary)]">
              只在界面显示时把模型输出的简短标记自动替换为精美 HTML/CSS 卡片；发回给模型的历史上下文保持精简原文，省 Token 且不分散模型注意力。
            </p>
          </div>
          <RegexRulesEditor
            rules={settings.regexRules ?? []}
            onChange={(next) => void updateSettings({ regexRules: next })}
          />
        </section>
      </div>
    </div>
  )
}
