import { useEffect, useMemo, useState } from 'react'
import {
  Database,
  FileText,
  FlaskConical,
  Globe,
  Loader2,
  Plus,
  Search,
  StickyNote,
  Trash2,
  Upload,
  X
} from 'lucide-react'
import type { KBSearchHit } from '@shared/types'
import { useAppStore } from '@/store/useAppStore'
import { getBridge } from '@/lib/bridge'
import { cn, formatTime } from '@/lib/utils'

export function KnowledgeView() {
  const knowledgeBases = useAppStore((s) => s.knowledgeBases)
  const providers = useAppStore((s) => s.providers)
  const createKnowledgeBase = useAppStore((s) => s.createKnowledgeBase)
  const deleteKnowledgeBase = useAppStore((s) => s.deleteKnowledgeBase)
  const addFileToKB = useAppStore((s) => s.addFileToKB)
  const addUrlToKB = useAppStore((s) => s.addUrlToKB)
  const addTextToKB = useAppStore((s) => s.addTextToKB)
  const removeDocFromKB = useAppStore((s) => s.removeDocFromKB)

  const [selectedKbId, setSelectedKbId] = useState<string | null>(
    () => knowledgeBases[0]?.id ?? null
  )
  const [createOpen, setCreateOpen] = useState(false)
  const [urlModalOpen, setUrlModalOpen] = useState(false)
  const [noteModalOpen, setNoteModalOpen] = useState(false)

  // Create KB form
  const [kbName, setKbName] = useState('')
  const [kbDesc, setKbDesc] = useState('')
  const [chunkSize, setChunkSize] = useState(600)
  const [chunkOverlap, setChunkOverlap] = useState(100)
  const [embProviderId, setEmbProviderId] = useState('')
  const [embModelId, setEmbModelId] = useState('')

  // Ingestion state
  const [ingesting, setIngesting] = useState(false)
  const [ingestError, setIngestError] = useState<string | null>(null)
  const [urlInput, setUrlInput] = useState('')
  const [noteTitle, setNoteTitle] = useState('')
  const [noteContent, setNoteContent] = useState('')

  // Recall test state
  const [recallQuery, setRecallQuery] = useState('')
  const [recallTopK, setRecallTopK] = useState(5)
  const [recallLoading, setRecallLoading] = useState(false)
  const [recallHits, setRecallHits] = useState<KBSearchHit[]>([])
  const [recallError, setRecallError] = useState<string | null>(null)

  const selectedKb = useMemo(
    () => knowledgeBases.find((k) => k.id === selectedKbId) ?? knowledgeBases[0] ?? null,
    [knowledgeBases, selectedKbId]
  )

  useEffect(() => {
    if (selectedKbId && !knowledgeBases.some((k) => k.id === selectedKbId)) {
      setSelectedKbId(knowledgeBases[0]?.id ?? null)
    }
  }, [knowledgeBases, selectedKbId])

  useEffect(() => {
    if (!createOpen && !urlModalOpen && !noteModalOpen) return
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setCreateOpen(false)
        setUrlModalOpen(false)
        setNoteModalOpen(false)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [createOpen, urlModalOpen, noteModalOpen])

  const embeddingProviders = useMemo(
    () => providers.filter((p) => p.enabled && p.models.length > 0),
    [providers]
  )

  const selectedEmbProvider = useMemo(
    () => embeddingProviders.find((p) => p.id === embProviderId),
    [embeddingProviders, embProviderId]
  )

  const handleCreateKB = async () => {
    if (!kbName.trim()) return
    const safeChunkSize = Math.max(100, Math.min(4000, Math.round(Number(chunkSize) || 600)))
    const safeChunkOverlap = Math.max(
      0,
      Math.min(safeChunkSize - 20, Math.round(Number(chunkOverlap) || 0))
    )
    const created = await createKnowledgeBase({
      name: kbName.trim(),
      description: kbDesc.trim(),
      chunkSize: safeChunkSize,
      chunkOverlap: safeChunkOverlap,
      embeddingProviderId: embProviderId || undefined,
      embeddingModelId: embModelId || undefined
    })
    setSelectedKbId(created.id)
    setKbName('')
    setKbDesc('')
    setChunkSize(600)
    setChunkOverlap(100)
    setEmbProviderId('')
    setEmbModelId('')
    setCreateOpen(false)
  }

  const handleAddFile = async () => {
    if (!selectedKb) return
    setIngesting(true)
    setIngestError(null)
    try {
      await addFileToKB(selectedKb.id)
    } catch (err) {
      setIngestError(err instanceof Error ? err.message : String(err))
    } finally {
      setIngesting(false)
    }
  }

  const handleAddUrl = async () => {
    const trimmedUrl = urlInput.trim()
    if (!selectedKb || !trimmedUrl) return
    if (!/^https?:\/\//i.test(trimmedUrl)) {
      setIngestError('网页 URL 必须以 http:// 或 https:// 开头')
      return
    }
    setIngesting(true)
    setIngestError(null)
    try {
      await addUrlToKB(selectedKb.id, trimmedUrl)
      setUrlInput('')
      setUrlModalOpen(false)
    } catch (err) {
      setIngestError(err instanceof Error ? err.message : String(err))
    } finally {
      setIngesting(false)
    }
  }

  const handleAddNote = async () => {
    if (!selectedKb || !noteTitle.trim() || !noteContent.trim()) return
    setIngesting(true)
    setIngestError(null)
    try {
      await addTextToKB(selectedKb.id, noteTitle.trim(), noteContent.trim())
      setNoteTitle('')
      setNoteContent('')
      setNoteModalOpen(false)
    } catch (err) {
      setIngestError(err instanceof Error ? err.message : String(err))
    } finally {
      setIngesting(false)
    }
  }

  const handleRecallTest = async () => {
    if (!selectedKb || !recallQuery.trim()) return
    setRecallLoading(true)
    setRecallError(null)
    try {
      const hits = await getBridge().searchKB([selectedKb.id], recallQuery.trim(), recallTopK)
      setRecallHits(hits)
    } catch (err) {
      setRecallError(err instanceof Error ? err.message : String(err))
    } finally {
      setRecallLoading(false)
    }
  }

  return (
    <div className="flex h-full min-w-0 flex-col overflow-hidden bg-[var(--bg-app)] text-[var(--text-primary)] @2xl:flex-row">
      {/* Left KB List */}
      <aside className="flex max-h-[220px] shrink-0 flex-col border-b border-[var(--border-subtle)] bg-[var(--bg-sidebar)] @2xl:max-h-none @2xl:w-64 @2xl:border-r @2xl:border-b-0 @4xl:w-72">
        <div className="flex shrink-0 items-center justify-between gap-2 border-b border-[var(--border-subtle)] px-4 py-3">
          <div className="flex min-w-0 items-center gap-2">
            <Database className="h-4 w-4 shrink-0 text-emerald-600 dark:text-emerald-400" />
            <h1 className="truncate text-sm font-semibold">本地知识库 (RAG)</h1>
          </div>
          <button
            type="button"
            onClick={() => setCreateOpen(true)}
            className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-lg bg-emerald-600 px-2.5 py-1 text-xs font-medium text-white transition hover:bg-emerald-500"
          >
            <Plus className="h-3.5 w-3.5 shrink-0" />
            新建
          </button>
        </div>

        <div className="min-h-0 flex-1 space-y-1.5 overflow-y-auto p-3">
          {knowledgeBases.length === 0 ? (
            <div className="rounded-xl border border-dashed border-zinc-200 p-6 text-center text-xs text-zinc-500 dark:border-zinc-800">
              暂无知识库，点击右上角「新建」开始导入文档。
            </div>
          ) : (
            knowledgeBases.map((kb) => {
              const active = selectedKb?.id === kb.id
              return (
                <button
                  key={kb.id}
                  type="button"
                  onClick={() => {
                    setSelectedKbId(kb.id)
                    setRecallHits([])
                    setRecallError(null)
                    setIngestError(null)
                  }}
                  className={cn(
                    'flex w-full flex-col rounded-xl border p-3 text-left transition',
                    active
                      ? 'border-emerald-500/60 bg-emerald-50/70 dark:border-emerald-500/40 dark:bg-emerald-500/10'
                      : 'border-zinc-200 bg-white hover:bg-zinc-50 dark:border-zinc-800 dark:bg-zinc-900 dark:hover:bg-zinc-800/70'
                  )}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="truncate text-sm font-medium">{kb.name}</span>
                    <span className="shrink-0 rounded bg-zinc-100 px-1.5 py-0.5 text-[10px] text-zinc-500 dark:bg-zinc-800 dark:text-zinc-400">
                      {kb.documents.length} 篇
                    </span>
                  </div>
                  {kb.description && (
                    <p className="mt-1 line-clamp-1 text-xs text-zinc-500 dark:text-zinc-400">
                      {kb.description}
                    </p>
                  )}
                  <div className="mt-2 flex items-center gap-2 text-[11px] text-zinc-400">
                    <span>{kb.chunks.length} 切片</span>
                    <span>·</span>
                    <span>Chunk {kb.chunkSize}</span>
                  </div>
                </button>
              )
            })
          )}
        </div>
      </aside>

      {/* Right KB Workspace */}
      <main className="min-h-0 flex-1 overflow-y-auto p-4 @lg:p-6">
        {!selectedKb ? (
          <div className="flex h-full flex-col items-center justify-center text-center">
            <div className="mb-3 flex h-12 w-12 items-center justify-center rounded-2xl bg-emerald-500/10 text-emerald-600 dark:text-emerald-400">
              <Database className="h-6 w-6" />
            </div>
            <h2 className="text-base font-semibold">构建你的本地 RAG 知识库</h2>
            <p className="mt-1 max-w-md text-xs text-zinc-500 dark:text-zinc-400">
              支持导入本地文件 (PDF/Word/Excel/Markdown/代码)、网页 URL 与纯文本笔记，结合 BM25
              关键词与向量混合检索。
            </p>
            <button
              type="button"
              onClick={() => setCreateOpen(true)}
              className="mt-4 inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 px-4 py-2 text-xs font-medium text-white hover:bg-emerald-500"
            >
              <Plus className="h-4 w-4" />
              创建第一个知识库
            </button>
          </div>
        ) : (
          <div className="mx-auto max-w-5xl space-y-6">
            {/* KB Header Card */}
            <section className="rounded-2xl border border-zinc-200 bg-white p-5 shadow-xs dark:border-zinc-800 dark:bg-zinc-900">
              <div className="flex flex-wrap items-start justify-between gap-4">
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2.5">
                    <h2 className="truncate text-lg font-semibold">{selectedKb.name}</h2>
                    {selectedKb.embeddingModelId && (
                      <span className="max-w-full truncate rounded-full bg-teal-600/10 px-2.5 py-0.5 text-[11px] font-medium text-teal-800 dark:bg-teal-400/15 dark:text-teal-300">
                        Embedding: {selectedKb.embeddingModelId}
                      </span>
                    )}
                  </div>
                  <p className="mt-1 text-xs text-zinc-500 dark:text-zinc-400">
                    {selectedKb.description || '未设置描述'} · 分块大小 {selectedKb.chunkSize} /
                    重叠 {selectedKb.chunkOverlap} · 共 {selectedKb.documents.length} 篇文档，
                    {selectedKb.chunks.length} 个切片
                  </p>
                </div>

                <button
                  type="button"
                  onClick={() => void deleteKnowledgeBase(selectedKb.id)}
                  className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border border-rose-200 px-3 py-1.5 text-xs font-medium text-rose-600 transition hover:bg-rose-50 dark:border-rose-900/60 dark:text-rose-400 dark:hover:bg-rose-950/40"
                >
                  <Trash2 className="h-3.5 w-3.5 shrink-0" />
                  删除知识库
                </button>
              </div>

              {/* Ingestion Buttons */}
              <div className="mt-4 flex flex-wrap items-center gap-2.5 border-t border-zinc-100 pt-4 dark:border-zinc-800">
                <button
                  type="button"
                  disabled={ingesting}
                  onClick={() => void handleAddFile()}
                  className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-xl bg-emerald-600 px-3.5 py-2 text-xs font-medium text-white transition hover:bg-emerald-500 disabled:opacity-50"
                >
                  {ingesting ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Upload className="h-3.5 w-3.5" />
                  )}
                  上传文件 (PDF/Doc/MD/TXT)
                </button>

                <button
                  type="button"
                  disabled={ingesting}
                  onClick={() => setUrlModalOpen(true)}
                  className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-xl border border-zinc-200 bg-white px-3.5 py-2 text-xs font-medium text-zinc-700 transition hover:bg-zinc-50 disabled:opacity-50 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-200 dark:hover:bg-zinc-700"
                >
                  <Globe className="h-3.5 w-3.5 shrink-0" />
                  添加网页 URL
                </button>

                <button
                  type="button"
                  disabled={ingesting}
                  onClick={() => setNoteModalOpen(true)}
                  className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-xl border border-zinc-200 bg-white px-3.5 py-2 text-xs font-medium text-zinc-700 transition hover:bg-zinc-50 disabled:opacity-50 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-200 dark:hover:bg-zinc-700"
                >
                  <StickyNote className="h-3.5 w-3.5 shrink-0" />
                  添加文本笔记
                </button>
              </div>

              {ingestError && (
                <div className="mt-3 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700 dark:border-rose-900/60 dark:bg-rose-950/40 dark:text-rose-300">
                  导入失败：{ingestError}
                </div>
              )}
            </section>

            {/* Documents List */}
            <section className="rounded-2xl border border-zinc-200 bg-white p-5 shadow-xs dark:border-zinc-800 dark:bg-zinc-900">
              <h3 className="mb-3 text-sm font-semibold">
                已索引文档 ({selectedKb.documents.length})
              </h3>
              {selectedKb.documents.length === 0 ? (
                <div className="rounded-xl border border-dashed border-zinc-200 py-8 text-center text-xs text-zinc-400 dark:border-zinc-800">
                  当前知识库还没有文档，请使用上方按钮上传文件、网页或笔记。
                </div>
              ) : (
                <div className="divide-y divide-zinc-100 dark:divide-zinc-800">
                  {selectedKb.documents.map((doc) => (
                    <div
                      key={doc.id}
                      className="flex items-center justify-between gap-3 py-2.5 text-xs"
                    >
                      <div className="flex min-w-0 items-center gap-2.5">
                        <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-zinc-100 text-zinc-500 dark:bg-zinc-800 dark:text-zinc-400">
                          {doc.sourceType === 'url' ? (
                            <Globe className="h-4 w-4" />
                          ) : doc.sourceType === 'note' ? (
                            <StickyNote className="h-4 w-4" />
                          ) : (
                            <FileText className="h-4 w-4" />
                          )}
                        </div>
                        <div className="min-w-0">
                          <div className="truncate font-medium text-zinc-800 dark:text-zinc-100">
                            {doc.name}
                          </div>
                          <div className="text-[11px] text-zinc-400">
                            {doc.sourceType.toUpperCase()} · {doc.charCount.toLocaleString()} 字符 ·{' '}
                            {doc.chunkCount} 个切片 · {formatTime(doc.createdAt)}
                          </div>
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => void removeDocFromKB(selectedKb.id, doc.id)}
                        className="rounded-lg p-1.5 text-zinc-400 hover:bg-rose-50 hover:text-rose-600 dark:hover:bg-rose-500/15 dark:hover:text-rose-400"
                        title="删除文档"
                      >
                        <Trash2 className="h-4 w-4" />
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </section>

            {/* Recall Test */}
            <section className="chatpp-card rounded-2xl p-5">
              <div className="mb-3 flex items-center gap-2">
                <FlaskConical className="h-4 w-4 text-teal-600 dark:text-teal-400" />
                <h3 className="text-sm font-semibold">召回测试 (Recall Test)</h3>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <div className="relative min-w-0 flex-1 basis-52">
                  <Search className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-zinc-400" />
                  <input
                    type="text"
                    value={recallQuery}
                    onChange={(e) => setRecallQuery(e.target.value)}
                    onKeyDown={(e) => {
                      if (!e.nativeEvent.isComposing && e.key === 'Enter') void handleRecallTest()
                    }}
                    placeholder="输入测试查询语句，检验 BM25 + 向量混合召回效果..."
                    className="h-9 w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-muted)]/60 pr-3 pl-9 text-xs outline-none focus:border-teal-600 focus:bg-[var(--bg-surface)]"
                  />
                </div>
                <select
                  value={recallTopK}
                  onChange={(e) => setRecallTopK(Number(e.target.value))}
                  className="h-9 shrink-0 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-muted)]/60 px-3 text-xs outline-none"
                >
                  <option value={3}>Top 3</option>
                  <option value={5}>Top 5</option>
                  <option value={8}>Top 8</option>
                  <option value={10}>Top 10</option>
                </select>
                <button
                  type="button"
                  disabled={recallLoading || !recallQuery.trim() || selectedKb.chunks.length === 0}
                  onClick={() => void handleRecallTest()}
                  className="chatpp-btn-primary inline-flex h-9 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-xl px-4 text-xs font-medium disabled:opacity-40"
                >
                  {recallLoading && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                  测试召回
                </button>
              </div>

              {recallError && (
                <div className="mt-3 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700 dark:border-rose-900/60 dark:bg-rose-950/40 dark:text-rose-300">
                  {recallError}
                </div>
              )}

              {recallHits.length > 0 && (
                <div className="mt-4 space-y-3">
                  {recallHits.map((hit, idx) => (
                    <div
                      key={hit.chunkId}
                      className="rounded-xl border border-zinc-200 bg-zinc-50/70 p-3.5 dark:border-zinc-800 dark:bg-zinc-950/50"
                    >
                      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-2">
                          <span className="rounded bg-teal-700 px-1.5 py-0.5 text-[10px] font-semibold text-white">
                            #{idx + 1}
                          </span>
                          <span className="text-xs font-medium text-zinc-800 dark:text-zinc-200">
                            {hit.docName}
                          </span>
                        </div>
                        <div className="flex flex-wrap items-center gap-2 font-mono text-[11px]">
                          <span className="rounded-md bg-emerald-50 px-2 py-0.5 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300">
                            综合: {hit.score.toFixed(4)}
                          </span>
                          <span className="rounded-md bg-amber-50 px-2 py-0.5 text-amber-700 dark:bg-amber-500/15 dark:text-amber-300">
                            BM25: {hit.bm25Score.toFixed(4)}
                          </span>
                          <span className="rounded-md bg-sky-50 px-2 py-0.5 text-sky-700 dark:bg-sky-500/15 dark:text-sky-300">
                            Vector: {hit.vectorScore.toFixed(4)}
                          </span>
                        </div>
                      </div>
                      <p className="whitespace-pre-wrap text-xs leading-relaxed text-zinc-600 dark:text-zinc-300">
                        {hit.content}
                      </p>
                    </div>
                  ))}
                </div>
              )}
            </section>
          </div>
        )}
      </main>

      {/* Create KB Modal */}
      {createOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-xs"
          onClick={() => setCreateOpen(false)}
        >
          <div
            className="flex max-h-[90vh] w-full max-w-lg flex-col overflow-hidden rounded-2xl border border-zinc-200 bg-white shadow-2xl dark:border-zinc-800 dark:bg-zinc-900"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex shrink-0 items-center justify-between border-b border-zinc-200 px-5 py-3.5 dark:border-zinc-800">
              <h3 className="text-sm font-semibold">新建知识库</h3>
              <button
                type="button"
                onClick={() => setCreateOpen(false)}
                className="rounded-lg p-1 text-zinc-400 hover:bg-zinc-100 dark:hover:bg-zinc-800"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="flex-1 space-y-3.5 overflow-y-auto p-5 text-xs">
              <div>
                <label className="mb-1 block font-medium text-zinc-500">名称 *</label>
                <input
                  type="text"
                  value={kbName}
                  onChange={(e) => setKbName(e.target.value)}
                  placeholder="例如：项目技术文档"
                  className="h-9 w-full rounded-lg border border-zinc-200 bg-zinc-50 px-3 text-sm outline-none focus:border-emerald-500 dark:border-zinc-700 dark:bg-zinc-800"
                />
              </div>
              <div>
                <label className="mb-1 block font-medium text-zinc-500">描述</label>
                <input
                  type="text"
                  value={kbDesc}
                  onChange={(e) => setKbDesc(e.target.value)}
                  placeholder="可选说明"
                  className="h-9 w-full rounded-lg border border-zinc-200 bg-zinc-50 px-3 text-sm outline-none focus:border-emerald-500 dark:border-zinc-700 dark:bg-zinc-800"
                />
              </div>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block font-medium text-zinc-500">分块大小 (Chunk Size)</label>
                  <input
                    type="number"
                    min={100}
                    max={4000}
                    value={chunkSize}
                    onChange={(e) => setChunkSize(Number(e.target.value))}
                    className="h-9 w-full rounded-lg border border-zinc-200 bg-zinc-50 px-3 outline-none dark:border-zinc-700 dark:bg-zinc-800"
                  />
                </div>
                <div>
                  <label className="mb-1 block font-medium text-zinc-500">分块重叠 (Overlap)</label>
                  <input
                    type="number"
                    min={0}
                    max={1000}
                    value={chunkOverlap}
                    onChange={(e) => setChunkOverlap(Number(e.target.value))}
                    className="h-9 w-full rounded-lg border border-zinc-200 bg-zinc-50 px-3 outline-none dark:border-zinc-700 dark:bg-zinc-800"
                  />
                </div>
              </div>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block font-medium text-zinc-500">
                    Embedding 服务商 (可选)
                  </label>
                  <select
                    value={embProviderId}
                    onChange={(e) => {
                      setEmbProviderId(e.target.value)
                      setEmbModelId('')
                    }}
                    className="h-9 w-full rounded-lg border border-zinc-200 bg-zinc-50 px-3 outline-none dark:border-zinc-700 dark:bg-zinc-800"
                  >
                    <option value="">仅使用本地 BM25</option>
                    {embeddingProviders.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="mb-1 block font-medium text-zinc-500">
                    Embedding 模型 (可选)
                  </label>
                  <select
                    value={embModelId}
                    onChange={(e) => setEmbModelId(e.target.value)}
                    disabled={!selectedEmbProvider}
                    className="h-9 w-full rounded-lg border border-zinc-200 bg-zinc-50 px-3 outline-none disabled:opacity-50 dark:border-zinc-700 dark:bg-zinc-800"
                  >
                    <option value="">选择模型</option>
                    {selectedEmbProvider?.models.map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.name || m.id}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
            </div>
            <div className="flex justify-end gap-2 border-t border-zinc-200 px-5 py-3 dark:border-zinc-800">
              <button
                type="button"
                onClick={() => setCreateOpen(false)}
                className="rounded-lg border border-zinc-200 px-3.5 py-1.5 text-xs font-medium dark:border-zinc-700"
              >
                取消
              </button>
              <button
                type="button"
                disabled={!kbName.trim()}
                onClick={() => void handleCreateKB()}
                className="rounded-lg bg-emerald-600 px-4 py-1.5 text-xs font-medium text-white hover:bg-emerald-500 disabled:opacity-40"
              >
                创建
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Add URL Modal */}
      {urlModalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-xs"
          onClick={() => setUrlModalOpen(false)}
        >
          <div
            className="w-full max-w-md overflow-hidden rounded-2xl border border-zinc-200 bg-white shadow-2xl dark:border-zinc-800 dark:bg-zinc-900"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between border-b border-zinc-200 px-5 py-3.5 dark:border-zinc-800">
              <h3 className="text-sm font-semibold">抓取网页导入知识库</h3>
              <button
                type="button"
                onClick={() => setUrlModalOpen(false)}
                className="rounded-lg p-1 text-zinc-400 hover:bg-zinc-100 dark:hover:bg-zinc-800"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="p-5">
              <label className="mb-1.5 block text-xs font-medium text-zinc-500">网页 URL</label>
              <input
                type="url"
                value={urlInput}
                onChange={(e) => setUrlInput(e.target.value)}
                placeholder="https://example.com/docs"
                className="h-9 w-full rounded-lg border border-zinc-200 bg-zinc-50 px-3 text-sm outline-none focus:border-emerald-500 dark:border-zinc-700 dark:bg-zinc-800"
              />
            </div>
            <div className="flex justify-end gap-2 border-t border-zinc-200 px-5 py-3 dark:border-zinc-800">
              <button
                type="button"
                onClick={() => setUrlModalOpen(false)}
                className="rounded-lg border border-zinc-200 px-3.5 py-1.5 text-xs font-medium dark:border-zinc-700"
              >
                取消
              </button>
              <button
                type="button"
                disabled={ingesting || !urlInput.trim()}
                onClick={() => void handleAddUrl()}
                className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-4 py-1.5 text-xs font-medium text-white hover:bg-emerald-500 disabled:opacity-40"
              >
                {ingesting && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                抓取并索引
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Add Text Note Modal */}
      {noteModalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-xs"
          onClick={() => setNoteModalOpen(false)}
        >
          <div
            className="flex max-h-[90vh] w-full max-w-lg flex-col overflow-hidden rounded-2xl border border-zinc-200 bg-white shadow-2xl dark:border-zinc-800 dark:bg-zinc-900"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex shrink-0 items-center justify-between border-b border-zinc-200 px-5 py-3.5 dark:border-zinc-800">
              <h3 className="text-sm font-semibold">添加文本笔记</h3>
              <button
                type="button"
                onClick={() => setNoteModalOpen(false)}
                className="rounded-lg p-1 text-zinc-400 hover:bg-zinc-100 dark:hover:bg-zinc-800"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="flex-1 space-y-3 overflow-y-auto p-5">
              <div>
                <label className="mb-1 block text-xs font-medium text-zinc-500">笔记标题</label>
                <input
                  type="text"
                  value={noteTitle}
                  onChange={(e) => setNoteTitle(e.target.value)}
                  placeholder="例如：接口规范备忘"
                  className="h-9 w-full rounded-lg border border-zinc-200 bg-zinc-50 px-3 text-sm outline-none focus:border-emerald-500 dark:border-zinc-700 dark:bg-zinc-800"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-zinc-500">正文内容</label>
                <textarea
                  rows={6}
                  value={noteContent}
                  onChange={(e) => setNoteContent(e.target.value)}
                  placeholder="粘贴或输入文本内容..."
                  className="w-full rounded-xl border border-zinc-200 bg-zinc-50 px-3 py-2 text-xs outline-none focus:border-emerald-500 dark:border-zinc-700 dark:bg-zinc-800"
                />
              </div>
            </div>
            <div className="flex justify-end gap-2 border-t border-zinc-200 px-5 py-3 dark:border-zinc-800">
              <button
                type="button"
                onClick={() => setNoteModalOpen(false)}
                className="rounded-lg border border-zinc-200 px-3.5 py-1.5 text-xs font-medium dark:border-zinc-700"
              >
                取消
              </button>
              <button
                type="button"
                disabled={ingesting || !noteTitle.trim() || !noteContent.trim()}
                onClick={() => void handleAddNote()}
                className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-4 py-1.5 text-xs font-medium text-white hover:bg-emerald-500 disabled:opacity-40"
              >
                {ingesting && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                写入知识库
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
