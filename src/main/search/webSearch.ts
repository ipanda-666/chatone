import * as cheerio from 'cheerio'
import type { SearchCitation, WebSearchConfig } from '@shared/types'
import { fetchReadableWebpage } from '../parsers/documentParser'

function safeDecodeURIComponent(str: string): string {
  try {
    return decodeURIComponent(str)
  } catch {
    return str
  }
}

function combineSignal(signal: AbortSignal | undefined, timeoutMs: number): AbortSignal {
  return signal ? AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]) : AbortSignal.timeout(timeoutMs)
}

function decodeBingTrackingUrl(href: string): string {
  try {
    const u = new URL(href)
    if (u.hostname.endsWith('bing.com') && u.pathname === '/ck/a') {
      const encoded = u.searchParams.get('u')
      if (encoded && encoded.startsWith('a1')) {
        const b64 = encoded.slice(2).replace(/-/g, '+').replace(/_/g, '/')
        const decoded = Buffer.from(b64, 'base64').toString('utf8')
        if (decoded.startsWith('http://') || decoded.startsWith('https://')) {
          return decoded
        }
      }
    }
  } catch {
    // ignore
  }
  return href
}

async function searchDuckDuckGo(
  query: string,
  maxResults: number,
  signal?: AbortSignal
): Promise<SearchCitation[]> {
  const url = `https://html.duckduckgo.com/html/?q=${encodeURIComponent(query)}`
  const res = await fetch(url, {
    headers: {
      'User-Agent':
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36'
    },
    signal: combineSignal(signal, 12000)
  })
  if (!res.ok) throw new Error(`DuckDuckGo 请求失败: HTTP ${res.status}`)
  const html = await res.text()
  const $ = cheerio.load(html)
  const items: SearchCitation[] = []

  $('.result').each((_, el) => {
    if (items.length >= maxResults) return
    const titleEl = $(el).find('.result__a').first()
    const snippetEl = $(el).find('.result__snippet').first()
    let href = titleEl.attr('href') || ''
    if (href.includes('uddg=')) {
      const m = href.match(/uddg=([^&]+)/)
      if (m) href = safeDecodeURIComponent(m[1])
    }
    const title = titleEl.text().trim()
    const snippet = snippetEl.text().trim()
    if (title && (href.startsWith('http://') || href.startsWith('https://'))) {
      items.push({ title, url: href, snippet })
    }
  })
  return items
}

async function searchBing(
  query: string,
  maxResults: number,
  signal?: AbortSignal
): Promise<SearchCitation[]> {
  const url = `https://www.bing.com/search?q=${encodeURIComponent(query)}`
  const res = await fetch(url, {
    headers: {
      'User-Agent':
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
      'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8'
    },
    signal: combineSignal(signal, 12000)
  })
  if (!res.ok) throw new Error(`Bing 请求失败: HTTP ${res.status}`)
  const html = await res.text()
  const $ = cheerio.load(html)
  const items: SearchCitation[] = []
  $('li.b_algo').each((_, el) => {
    if (items.length >= maxResults) return
    const a = $(el).find('h2 a').first()
    const title = a.text().trim()
    const rawHref = a.attr('href') || ''
    const href = decodeBingTrackingUrl(rawHref)
    const snippet = $(el).find('.b_caption p').first().text().trim()
    if (title && (href.startsWith('http://') || href.startsWith('https://'))) {
      items.push({ title, url: href, snippet })
    }
  })
  return items
}

async function searchTavily(
  query: string,
  apiKey: string,
  maxResults: number,
  signal?: AbortSignal
): Promise<SearchCitation[]> {
  if (!apiKey) throw new Error('未配置 Tavily API Key')
  const res = await fetch('https://api.tavily.com/search', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      api_key: apiKey,
      query,
      max_results: maxResults,
      include_answer: false
    }),
    signal: combineSignal(signal, 15000)
  })
  if (!res.ok) {
    const text = await res.text().catch(() => '')
    throw new Error(`Tavily 请求失败: HTTP ${res.status}${text ? ` - ${text.slice(0, 160)}` : ''}`)
  }
  const json = (await res.json()) as {
    results?: Array<{ title?: string; url?: string; content?: string }>
  }
  return (json.results ?? [])
    .filter((r) => Boolean(r.url && (r.url.startsWith('http://') || r.url.startsWith('https://'))))
    .map((r) => ({
      title: r.title || r.url || 'Search Result',
      url: r.url!,
      snippet: r.content ?? ''
    }))
}

async function searchSearXNG(
  query: string,
  baseUrl: string,
  maxResults: number,
  signal?: AbortSignal
): Promise<SearchCitation[]> {
  if (!baseUrl) throw new Error('未配置 SearXNG 地址')
  let parsed: URL
  try {
    parsed = new URL(baseUrl.trim())
  } catch {
    throw new Error('SearXNG 地址格式无效')
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('SearXNG 地址必须使用 http 或 https')
  }
  const cleanUrl = parsed.toString().replace(/\/+$/, '')
  const res = await fetch(`${cleanUrl}/search?q=${encodeURIComponent(query)}&format=json`, {
    signal: combineSignal(signal, 15000)
  })
  if (!res.ok) throw new Error(`SearXNG 请求失败: HTTP ${res.status}`)
  const json = (await res.json()) as {
    results?: Array<{ title?: string; url?: string; content?: string }>
  }
  return (json.results ?? [])
    .filter((r) => Boolean(r.url && (r.url.startsWith('http://') || r.url.startsWith('https://'))))
    .slice(0, maxResults)
    .map((r) => ({
      title: r.title || r.url || 'Search Result',
      url: r.url!,
      snippet: r.content ?? ''
    }))
}

export async function executeWebSearch(
  query: string,
  config: WebSearchConfig,
  signal?: AbortSignal
): Promise<{ citations: SearchCitation[]; contextText: string }> {
  if (signal?.aborted) throw new Error('已取消联网搜索')
  const maxResults = Math.max(1, Math.min(10, Number(config.maxResults) || 5))
  let citations: SearchCitation[] = []

  if (config.provider === 'tavily') {
    citations = await searchTavily(query, config.tavilyApiKey ?? '', maxResults, signal)
  } else if (config.provider === 'searxng') {
    citations = await searchSearXNG(query, config.searxngUrl ?? '', maxResults, signal)
  } else if (config.provider === 'bing') {
    citations = await searchBing(query, maxResults, signal)
  } else {
    try {
      citations = await searchDuckDuckGo(query, maxResults, signal)
      if (citations.length === 0 && !signal?.aborted) {
        citations = await searchBing(query, maxResults, signal)
      }
    } catch (err) {
      if (signal?.aborted) throw err
      citations = await searchBing(query, maxResults, signal)
    }
  }

  const enriched = await Promise.all(
    citations.map(async (item, idx) => {
      let detail = item.snippet || ''
      if (config.fetchPageContent && idx < 3 && !signal?.aborted) {
        try {
          const page = await fetchReadableWebpage(item.url, signal)
          if (page.text.length > detail.length) {
            detail = page.text.slice(0, 2500)
          }
        } catch {
          // keep snippet
        }
      }
      return `[${idx + 1}] 标题: ${item.title}\n来源: ${item.url}\n内容摘要: ${detail}`
    })
  )

  return {
    citations,
    contextText: enriched.join('\n\n---\n\n')
  }
}
