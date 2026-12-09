import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { basename, extname } from 'node:path'
import type { KBChunk, KBDocument, KBSearchHit, KnowledgeBase, ProviderConfig } from '@shared/types'
import { extractTextFromBuffer, fetchReadableWebpage } from '../parsers/documentParser'
import type { LocalStore } from '../storage/store'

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

  const size = Math.max(100, Math.floor(chunkSize || 600))
  const overlap = Math.max(0, Math.min(size - 20, Math.floor(chunkOverlap ?? 100)))

  if (normalized.length <= size) {
    return [normalized]
  }

  const chunks: string[] = []
  let start = 0

  while (start < normalized.length) {
    let end = Math.min(normalized.length, start + size)
    if (end < normalized.length) {
      const searchStart = Math.max(start + Math.floor(size * 0.6), start + 1)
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

  // Alphanumeric / word tokens
  const wordMatches = lower.match(/[a-z0-9_]+/g)
  if (wordMatches) {
    for (const w of wordMatches) {
      tokens.push(w)
    }
  }

  // CJK characters (unigrams + bigrams for better phrase matching)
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
  if (a.length === 0 || a.length !== b.length) return 0
  let dot = 0
  let normA = 0
  let normB = 0
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i]
    normA += a[i] * a[i]
    normB += b[i] * b[i]
  }
  const denom = Math.sqrt(normA) * Math.sqrt(normB)
  return denom > 0 ? dot / denom : 0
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

async function embedWithOpenAI(
  texts: string[],
  provider: ProviderConfig,
  modelId: string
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
    const batch = texts.slice(i, i + batchSize)
    const res = await fetch(url, {
      method: 'POST',
      headers,
      body: JSON.stringify({ model: modelId, input: batch }),
      signal: AbortSignal.timeout(30000)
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

async function embedWithOllama(
  texts: string[],
  provider: ProviderConfig,
  modelId: string
): Promise<number[][]> {
  const base = provider.baseUrl.trim().replace(/\/+$/, '')
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...(provider.customHeaders ?? {})
  }

  // Try modern /api/embed first
  const embedRes = await fetch(`${base}/api/embed`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ model: modelId, input: texts }),
    signal: AbortSignal.timeout(30000)
  })

  if (embedRes.ok) {
    const json = (await embedRes.json()) as { embeddings?: number[][] }
    if (Array.isArray(json.embeddings) && json.embeddings.length === texts.length) {
      return json.embeddings
    }
  }

  // Fallback to legacy /api/embeddings per text
  const vectors: number[][] = []
  for (const text of texts) {
    const res = await fetch(`${base}/api/embeddings`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ model: modelId, prompt: text }),
      signal: AbortSignal.timeout(30000)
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
  modelId: string
): Promise<number[][] | null> {
  if (texts.length === 0 || !modelId) return null
  try {
    if (provider.protocol === 'ollama') {
      return await embedWithOllama(texts, provider, modelId)
    }
    if (provider.protocol === 'openai' || provider.protocol === 'openai-responses') {
      return await embedWithOpenAI(texts, provider, modelId)
    }
    return null
  } catch {
    return null
  }
}

async function ingestTextIntoKB(
  store: LocalStore,
  kbId: string,
  meta: { name: string; sourceType: 'file' | 'url' | 'note'; mimeType?: string },
  text: string
): Promise<KnowledgeBase> {
  const kbs = store.getKnowledgeBases()
  const idx = kbs.findIndex((k) => k.id === kbId)
  if (idx < 0) {
    throw new Error(`知识库不存在: ${kbId}`)
  }
  const kb = kbs[idx]
  const cleanText = text.trim()
  if (!cleanText) {
    throw new Error('文档内容为空，无法加入知识库')
  }

  const chunkStrings = chunkText(cleanText, kb.chunkSize, kb.chunkOverlap)
  const docId = randomUUID()

  let embeddings: number[][] | null = null
  if (kb.embeddingProviderId && kb.embeddingModelId) {
    const provider = store.getProviders().find((p) => p.id === kb.embeddingProviderId)
    if (provider) {
      embeddings = await embedTexts(chunkStrings, provider, kb.embeddingModelId)
    }
  }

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
}

export async function addFileToKB(
  store: LocalStore,
  kbId: string,
  filePath: string
): Promise<KnowledgeBase> {
  const buf = readFileSync(filePath)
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

export function removeDocFromKB(
  store: LocalStore,
  kbId: string,
  docId: string
): KnowledgeBase {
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
}

export async function searchKB(
  store: LocalStore,
  kbIds: string[],
  query: string,
  topK = 5
): Promise<KBSearchHit[]> {
  if (!kbIds.length || !query.trim()) return []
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
    const provider = providers.find((p) => p.id === providerId)
    if (!provider) {
      queryEmbeddingCache.set(key, null)
      return null
    }
    const vecs = await embedTexts([query], provider, modelId)
    const vec = vecs?.[0] ?? null
    queryEmbeddingCache.set(key, vec)
    return vec
  }

  const allHits: KBSearchHit[] = []

  for (const kb of kbs) {
    if (kb.chunks.length === 0) continue

    const bm25Raw = computeBM25Scores(
      query,
      kb.chunks.map((c) => c.content)
    )
    const maxBm25 = Math.max(0, ...bm25Raw)

    const hasChunkEmbeddings = kb.chunks.some((c) => Array.isArray(c.embedding) && c.embedding.length > 0)
    const queryVec = hasChunkEmbeddings
      ? await getQueryEmbedding(kb.embeddingProviderId, kb.embeddingModelId)
      : null

    for (let i = 0; i < kb.chunks.length; i++) {
      const chunk = kb.chunks[i]
      const bm25Score = bm25Raw[i] ?? 0
      const normBm25 = maxBm25 > 0 ? bm25Score / maxBm25 : 0

      let vectorScore = 0
      let hasVec = false
      if (queryVec && Array.isArray(chunk.embedding) && chunk.embedding.length === queryVec.length) {
        vectorScore = Math.max(0, cosineSimilarity(queryVec, chunk.embedding))
        hasVec = true
      }

      const hybridScore = hasVec ? 0.35 * normBm25 + 0.65 * vectorScore : normBm25

      if (hybridScore > 0) {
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
  }

  allHits.sort((a, b) => b.score - a.score)
  return allHits.slice(0, Math.max(1, topK))
}
