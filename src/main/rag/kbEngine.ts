import { randomUUID } from 'node:crypto'
import { readFile, stat } from 'node:fs/promises'
import { basename, extname } from 'node:path'
import type { KBChunk, KBDocument, KBSearchHit, KnowledgeBase, ProviderConfig } from '@shared/types'
import { extractTextFromBuffer, fetchReadableWebpage } from '../parsers/documentParser'
import type { LocalStore } from '../storage/store'

const MAX_KB_FILE_BYTES = 25 * 1024 * 1024 // 25 MB

// Per-KB async mutex to avoid stale-snapshot read-modify-write races
const kbQueues = new Map<string, Promise<unknown>>()

function withKBMutex<T>(kbId: string, task: () => Promise<T>): Promise<T> {
  const prev = kbQueues.get(kbId) ?? Promise.resolve()
  const run = prev.catch(() => {}).then(task)
  kbQueues.set(kbId, run)
  void run.finally(() => {
    if (kbQueues.get(kbId) === run) kbQueues.delete(kbId)
  })
  return run
}

function guessMimeFromName(fileName: string): string {
  switch (extname(fileName).toLowerCase()) {
    case '.pdf':
      return 'application/pdf'
    case '.docx':
      return 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
    case '.xlsx':
      return 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
    case '.csv':
      return 'text/csv'
    case '.md':
      return 'text/markdown'
    case '.json':
      return 'application/json'
    default:
      return 'text/plain'
  }
}

export function chunkText(text: string, chunkSize = 600, chunkOverlap = 100): string[] {
  const normalized = text.replace(/\r\n/g, '\n').trim()
  if (!normalized) return []

  const rawSize = Number.isFinite(chunkSize) ? chunkSize : 600
  const size = Math.max(100, Math.min(8000, Math.floor(rawSize)))
  const rawOverlap = Number.isFinite(chunkOverlap) ? chunkOverlap : 100
  const overlap = Math.max(0, Math.min(size - 20, Math.floor(rawOverlap)))

  if (normalized.length <= size) {
    return [normalized]
  }

  const chunks: string[] = []
  let start = 0

  while (start < normalized.length) {
    let end = Math.min(normalized.length, start + size)
    if (end < normalized.length) {
      const searchStart = Math.max(start + Math.floor(size * 0.6), start + overlap + 1, start + 1)
      if (searchStart < end) {
        const slice = normalized.slice(searchStart, end)
        const breakOffset = Math.max(
          slice.lastIndexOf('\n\n'),
          slice.lastIndexOf('\n'),
          slice.lastIndexOf('。'),
          slice.lastIndexOf('. '),
          slice.lastIndexOf(' ')
        )
        if (breakOffset > 0) {
          end = searchStart + breakOffset + 1
        }
      }
    }

    const chunk = normalized.slice(start, end).trim()
    if (chunk) {
      chunks.push(chunk)
    }

    if (end >= normalized.length) break
    const nextStart = end - overlap
    start = nextStart > start ? nextStart : end
  }

  return chunks
}

function tokenize(text: string): string[] {
  const lower = text.toLowerCase()
  const tokens: string[] = []

  // Unicode word tokens (excluding CJK ranges handled below)
  const wordMatches = lower.match(/[\p{L}\p{N}_]+/gu)
  if (wordMatches) {
    for (const w of wordMatches) {
      if (!/[\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]/.test(w)) {
        tokens.push(w)
      }
    }
  }

  // CJK characters (unigrams + bigrams)
  const cjkSegments = lower.match(/[\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]+/g)
  if (cjkSegments) {
    for (const seg of cjkSegments) {
      for (let i = 0; i < seg.length; i++) {
        tokens.push(seg[i])
        if (i + 1 < seg.length) {
          tokens.push(seg.slice(i, i + 2))
        }
      }
    }
  }

  return tokens
}

export function computeBM25Scores(query: string, docs: string[]): number[] {
  if (docs.length === 0) return []
  const queryTokens = Array.from(new Set(tokenize(query)))
  if (queryTokens.length === 0) return docs.map(() => 0)

  const k1 = 1.5
  const b = 0.75

  const docTokenCounts: Array<{ tf: Map<string, number>; len: number }> = []
  const df = new Map<string, number>()
  let totalLen = 0

  for (const doc of docs) {
    const tokens = tokenize(doc)
    totalLen += tokens.length
    const tf = new Map<string, number>()
    for (const tok of tokens) {
      tf.set(tok, (tf.get(tok) ?? 0) + 1)
    }
    for (const qt of queryTokens) {
      if (tf.has(qt)) {
        df.set(qt, (df.get(qt) ?? 0) + 1)
      }
    }
    docTokenCounts.push({ tf, len: tokens.length })
  }

  const N = docs.length
  const avgdl = totalLen / Math.max(1, N)

  return docTokenCounts.map(({ tf, len }) => {
    let score = 0
    for (const qt of queryTokens) {
      const freq = tf.get(qt) ?? 0
      if (freq === 0) continue
      const docFreq = df.get(qt) ?? 0
      const idf = Math.log(1 + (N - docFreq + 0.5) / (docFreq + 0.5))
      const denom = freq + k1 * (1 - b + b * (len / Math.max(1, avgdl)))
      score += idf * ((freq * (k1 + 1)) / denom)
    }
    return score
  })
}

export function cosineSimilarity(a: number[], b: number[]): number {
  if (!Array.isArray(a) || !Array.isArray(b) || a.length === 0 || a.length !== b.length) return 0
  let dot = 0
  let normA = 0
  let normB = 0
  for (let i = 0; i < a.length; i++) {
    const av = a[i]
    const bv = b[i]
    if (!Number.isFinite(av) || !Number.isFinite(bv)) return 0
    dot += av * bv
    normA += av * av
    normB += bv * bv
  }
  if (!Number.isFinite(dot) || !Number.isFinite(normA) || !Number.isFinite(normB)) return 0
  const denom = Math.sqrt(normA) * Math.sqrt(normB)
  const sim = denom > 0 ? dot / denom : 0
  return Number.isFinite(sim) ? sim : 0
}

function buildOpenAIEmbeddingsUrl(baseUrl: string): string {
  const clean = baseUrl.trim().replace(/\/+$/, '')
  if (clean.endsWith('/embeddings')) return clean
  try {
    const parsed = new URL(clean)
    if (parsed.pathname === '' || parsed.pathname === '/') {
      return `${clean}/v1/embeddings`
    }
  } catch {
    // ignore URL parse error
  }
  return `${clean}/embeddings`
}

function combineSignal(signal: AbortSignal | undefined, timeoutMs: number): AbortSignal {
  return signal ? AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]) : AbortSignal.timeout(timeoutMs)
}

async function embedWithOpenAI(
  texts: string[],
  provider: ProviderConfig,
  modelId: string,
  signal?: AbortSignal
): Promise<number[][]> {
  const url = buildOpenAIEmbeddingsUrl(provider.baseUrl)
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...(provider.apiKey ? { Authorization: `Bearer ${provider.apiKey}` } : {}),
    ...(provider.customHeaders ?? {})
  }

  const results: number[][] = []
  const batchSize = 32

  for (let i = 0; i < texts.length; i += batchSize) {
    if (signal?.aborted) throw new Error('已取消 Embedding 请求')
    const batch = texts.slice(i, i + batchSize)
    const res = await fetch(url, {
      method: 'POST',
      headers,
      body: JSON.stringify({ model: modelId, input: batch }),
      signal: combineSignal(signal, 30000)
    })
    if (!res.ok) {
      const errText = await res.text().catch(() => '')
      throw new Error(`Embedding 请求失败 HTTP ${res.status}: ${errText.slice(0, 200)}`)
    }
    const json = (await res.json()) as {
      data?: Array<{ index: number; embedding: number[] }>
    }
    const items = [...(json.data ?? [])].sort((a, b) => a.index - b.index)
    if (items.length !== batch.length) {
      throw new Error('Embedding 响应数量不匹配')
    }
    for (const item of items) {
      results.push(item.embedding)
    }
  }

  return results
}

async function embedWithGemini(
  texts: string[],
  provider: ProviderConfig,
  modelId: string,
  signal?: AbortSignal
): Promise<number[][]> {
  const base = provider.baseUrl.trim().replace(/\/+$/, '')
  const modelPath = modelId.startsWith('models/') ? modelId : `models/${modelId}`
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...(provider.apiKey ? { 'x-goog-api-key': provider.apiKey } : {}),
    ...(provider.customHeaders ?? {})
  }
  const results: number[][] = []
  const batchSize = 32

  for (let i = 0; i < texts.length; i += batchSize) {
    if (signal?.aborted) throw new Error('已取消 Gemini Embedding 请求')
    const batch = texts.slice(i, i + batchSize)
    const res = await fetch(`${base}/${modelPath}:batchEmbedContents`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        requests: batch.map((text) => ({
          model: modelPath,
          content: { parts: [{ text }] }
        }))
      }),
      signal: combineSignal(signal, 30000)
    })
    if (!res.ok) {
      const errText = await res.text().catch(() => '')
      throw new Error(`Gemini Embedding 失败 HTTP ${res.status}: ${errText.slice(0, 200)}`)
    }
    const json = (await res.json()) as { embeddings?: Array<{ values?: number[] }> }
    const items = json.embeddings ?? []
    if (items.length !== batch.length) {
      throw new Error('Gemini Embedding 响应数量不匹配')
    }
    for (const item of items) {
      results.push(item.values ?? [])
    }
  }

  return results
}

async function embedWithOllama(
  texts: string[],
  provider: ProviderConfig,
  modelId: string,
  signal?: AbortSignal
): Promise<number[][]> {
  const base = provider.baseUrl.trim().replace(/\/+$/, '')
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...(provider.apiKey ? { Authorization: `Bearer ${provider.apiKey}` } : {}),
    ...(provider.customHeaders ?? {})
  }

  const embedRes = await fetch(`${base}/api/embed`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ model: modelId, input: texts }),
    signal: combineSignal(signal, 30000)
  })

  if (embedRes.ok) {
    const json = (await embedRes.json()) as { embeddings?: number[][] }
    if (Array.isArray(json.embeddings) && json.embeddings.length === texts.length) {
      return json.embeddings
    }
  } else if (embedRes.status !== 404 && embedRes.status !== 400) {
    const errText = await embedRes.text().catch(() => '')
    throw new Error(`Ollama Embedding 失败 HTTP ${embedRes.status}: ${errText.slice(0, 200)}`)
  }

  const vectors: number[][] = []
  for (const text of texts) {
    if (signal?.aborted) throw new Error('已取消 Ollama Embedding 请求')
    const res = await fetch(`${base}/api/embeddings`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ model: modelId, prompt: text }),
      signal: combineSignal(signal, 30000)
    })
    if (!res.ok) {
      const errText = await res.text().catch(() => '')
      throw new Error(`Ollama Embedding 失败 HTTP ${res.status}: ${errText.slice(0, 200)}`)
    }
    const json = (await res.json()) as { embedding?: number[] }
    if (!Array.isArray(json.embedding)) {
      throw new Error('Ollama Embedding 返回格式无效')
    }
    vectors.push(json.embedding)
  }
  return vectors
}

export async function embedTexts(
  texts: string[],
  provider: ProviderConfig,
  modelId: string,
  signal?: AbortSignal
): Promise<number[][] | null> {
  if (texts.length === 0 || !modelId) return null
  try {
    if (provider.protocol === 'ollama') {
      return await embedWithOllama(texts, provider, modelId, signal)
    }
    if (provider.protocol === 'gemini') {
      return await embedWithGemini(texts, provider, modelId, signal)
    }
    if (provider.protocol === 'openai' || provider.protocol === 'openai-responses') {
      return await embedWithOpenAI(texts, provider, modelId, signal)
    }
    return null
  } catch (err) {
    console.warn('[KB] Embedding failed, falling back to BM25:', err instanceof Error ? err.message : err)
    return null
  }
}

async function ingestTextIntoKB(
  store: LocalStore,
  kbId: string,
  meta: { name: string; sourceType: 'file' | 'url' | 'note'; mimeType?: string },
  text: string
): Promise<KnowledgeBase> {
  const cleanText = text.trim()
  if (!cleanText) {
    throw new Error('文档内容为空，无法加入知识库')
  }

  // Read KB config first to compute chunks & embeddings without holding stale snapshot across await
  const initialKb = store.getKnowledgeBases().find((k) => k.id === kbId)
  if (!initialKb) {
    throw new Error(`知识库不存在: ${kbId}`)
  }

  const chunkStrings = chunkText(cleanText, initialKb.chunkSize, initialKb.chunkOverlap)
  let embeddings: number[][] | null = null
  if (initialKb.embeddingProviderId && initialKb.embeddingModelId) {
    const provider = store
      .getProviders()
      .find((p) => p.id === initialKb.embeddingProviderId && p.enabled)
    if (!provider) {
      console.warn(
        `[KB] Embedding provider "${initialKb.embeddingProviderId}" not found or disabled for KB "${initialKb.name}"; ingesting "${meta.name}" with BM25 fallback.`
      )
    } else {
      const vecs = await embedTexts(chunkStrings, provider, initialKb.embeddingModelId)
      const valid =
        Array.isArray(vecs) &&
        vecs.length === chunkStrings.length &&
        vecs.every(
          (v) => Array.isArray(v) && v.length > 0 && v.every((n) => typeof n === 'number' && Number.isFinite(n))
        )
      if (valid) {
        embeddings = vecs
      } else {
        console.warn(
          `[KB] Embedding generation failed or returned invalid vectors for "${meta.name}" in KB "${initialKb.name}"; continuing with BM25 fallback.`
        )
      }
    }
  }

  return withKBMutex(kbId, async () => {
    const kbs = store.getKnowledgeBases()
    const kb = kbs.find((k) => k.id === kbId)
    if (!kb) {
      throw new Error(`知识库不存在: ${kbId}`)
    }

    const docId = randomUUID()
    const newChunks: KBChunk[] = chunkStrings.map((content, index) => ({
      id: randomUUID(),
      docId,
      docName: meta.name,
      index,
      content,
      ...(embeddings?.[index] ? { embedding: embeddings[index] } : {})
    }))

    const newDoc: KBDocument = {
      id: docId,
      name: meta.name,
      sourceType: meta.sourceType,
      mimeType: meta.mimeType,
      charCount: cleanText.length,
      chunkCount: newChunks.length,
      createdAt: Date.now()
    }

    const updatedKb: KnowledgeBase = {
      ...kb,
      documents: [...kb.documents, newDoc],
      chunks: [...kb.chunks, ...newChunks],
      updatedAt: Date.now()
    }

    const nextKbs = kbs.map((item) => (item.id === kbId ? updatedKb : item))
    store.saveKnowledgeBases(nextKbs)
    return updatedKb
  })
}

export async function addFileToKB(
  store: LocalStore,
  kbId: string,
  filePath: string
): Promise<KnowledgeBase> {
  const st = await stat(filePath)
  if (!st.isFile()) {
    throw new Error('仅支持导入普通文件')
  }
  if (st.size > MAX_KB_FILE_BYTES) {
    throw new Error(`文件超过 25MB 上限`)
  }
  const buf = await readFile(filePath)
  const name = basename(filePath)
  const text = await extractTextFromBuffer(buf, name)
  return ingestTextIntoKB(
    store,
    kbId,
    { name, sourceType: 'file', mimeType: guessMimeFromName(name) },
    text
  )
}

export async function addUrlToKB(
  store: LocalStore,
  kbId: string,
  url: string
): Promise<KnowledgeBase> {
  const page = await fetchReadableWebpage(url)
  const title = page.title || url
  return ingestTextIntoKB(
    store,
    kbId,
    { name: title, sourceType: 'url', mimeType: 'text/html' },
    page.text
  )
}

export async function addTextToKB(
  store: LocalStore,
  kbId: string,
  title: string,
  content: string
): Promise<KnowledgeBase> {
  return ingestTextIntoKB(
    store,
    kbId,
    { name: title.trim() || '文本笔记', sourceType: 'note', mimeType: 'text/plain' },
    content
  )
}

export async function removeDocFromKB(
  store: LocalStore,
  kbId: string,
  docId: string
): Promise<KnowledgeBase> {
  return withKBMutex(kbId, async () => {
    const kbs = store.getKnowledgeBases()
    const kb = kbs.find((k) => k.id === kbId)
    if (!kb) {
      throw new Error(`知识库不存在: ${kbId}`)
    }

    const updatedKb: KnowledgeBase = {
      ...kb,
      documents: kb.documents.filter((d) => d.id !== docId),
      chunks: kb.chunks.filter((c) => c.docId !== docId),
      updatedAt: Date.now()
    }

    store.saveKnowledgeBases(kbs.map((item) => (item.id === kbId ? updatedKb : item)))
    return updatedKb
  })
}

export async function searchKB(
  store: LocalStore,
  kbIds: string[],
  query: string,
  topK = 5,
  signal?: AbortSignal
): Promise<KBSearchHit[]> {
  if (signal?.aborted) return []
  if (!kbIds.length || !query.trim()) return []
  const limit = Number.isFinite(topK) ? Math.max(1, Math.min(30, Math.floor(topK))) : 5
  const targetIds = new Set(kbIds)
  const kbs = store.getKnowledgeBases().filter((k) => targetIds.has(k.id))
  if (kbs.length === 0) return []

  const providers = store.getProviders()
  const queryEmbeddingCache = new Map<string, number[] | null>()

  const getQueryEmbedding = async (
    providerId?: string,
    modelId?: string
  ): Promise<number[] | null> => {
    if (!providerId || !modelId) return null
    const key = `${providerId}::${modelId}`
    if (queryEmbeddingCache.has(key)) {
      return queryEmbeddingCache.get(key) ?? null
    }
    const provider = providers.find((p) => p.id === providerId && p.enabled)
    if (!provider) {
      queryEmbeddingCache.set(key, null)
      return null
    }
    const vecs = await embedTexts([query], provider, modelId, signal)
    const vec = vecs?.[0] ?? null
    queryEmbeddingCache.set(key, vec)
    return vec
  }

  interface CandidateChunk {
    kb: KnowledgeBase
    chunk: KBChunk
    bm25Score: number
    queryVec: number[] | null
  }

  const candidates: CandidateChunk[] = []
  let globalMaxBm25 = 0

  for (const kb of kbs) {
    if (signal?.aborted) return []
    const validChunks = (Array.isArray(kb.chunks) ? kb.chunks : []).filter(
      (c) => Boolean(c) && typeof c.content === 'string'
    )
    if (validChunks.length === 0) continue

    const bm25Raw = computeBM25Scores(
      query,
      validChunks.map((c) => c.content)
    )
    for (const s of bm25Raw) {
      if (Number.isFinite(s) && s > globalMaxBm25) globalMaxBm25 = s
    }

    const hasChunkEmbeddings = validChunks.some(
      (c) => Array.isArray(c.embedding) && c.embedding.length > 0
    )
    const queryVec = hasChunkEmbeddings
      ? await getQueryEmbedding(kb.embeddingProviderId, kb.embeddingModelId)
      : null

    for (let i = 0; i < validChunks.length; i++) {
      candidates.push({
        kb,
        chunk: validChunks[i],
        bm25Score: Number.isFinite(bm25Raw[i]) ? bm25Raw[i] : 0,
        queryVec
      })
    }
  }

  const allHits: KBSearchHit[] = []

  for (const { kb, chunk, bm25Score, queryVec } of candidates) {
    const normBm25 = globalMaxBm25 > 0 ? bm25Score / globalMaxBm25 : 0

    let vectorScore = 0
    let hasVec = false
    if (queryVec && Array.isArray(chunk.embedding) && chunk.embedding.length === queryVec.length) {
      vectorScore = Math.max(0, cosineSimilarity(queryVec, chunk.embedding))
      hasVec = true
    }

    const hybridScore = hasVec ? 0.35 * normBm25 + 0.65 * vectorScore : 0.8 * normBm25

    if (Number.isFinite(hybridScore) && hybridScore > 0) {
      allHits.push({
        kbId: kb.id,
        kbName: kb.name,
        chunkId: chunk.id,
        docId: chunk.docId,
        docName: chunk.docName,
        content: chunk.content,
        score: Number(hybridScore.toFixed(4)),
        bm25Score: Number(bm25Score.toFixed(4)),
        vectorScore: Number(vectorScore.toFixed(4))
      })
    }
  }

  allHits.sort((a, b) => b.score - a.score)
  return allHits.slice(0, limit)
}
