import * as cheerio from 'cheerio'
import type { SearchCitation, WebSearchConfig } from '@shared/types'
import { fetchReadableWebpage } from '../parsers/documentParser'

async function searchDuckDuckGo(query: string, maxResults: number): Promise<SearchCitation[]> {
  const url = `https://html.duckduckgo.com/html/?q=${encodeURIComponent(query)}`
  const res = await fetch(url, {
    headers: {
      'User-Agent':
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36'
    },
    signal: AbortSignal.timeout(12000)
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
      if (m) href = decodeURIComponent(m[1])
    }
    const title = titleEl.text().trim()
    const snippet = snippetEl.text().trim()
    if (title && href.startsWith('http')) {
      items.push({ title, url: href, snippet })
    }
  })
  return items
}

async function searchBing(query: string, maxResults: number): Promise<SearchCitation[]> {
  const url = `https://www.bing.com/search?q=${encodeURIComponent(query)}`
  const res = await fetch(url, {
    headers: {
      'User-Agent':
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
      'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8'
    },
    signal: AbortSignal.timeout(12000)
  })
  if (!res.ok) throw new Error(`Bing 请求失败: HTTP ${res.status}`)
  const html = await res.text()
  const $ = cheerio.load(html)
  const items: SearchCitation[] = []
  $('li.b_algo').each((_, el) => {
    if (items.length >= maxResults) return
    const a = $(el).find('h2 a').first()
    const title = a.text().trim()
    const href = a.attr('href') || ''
    const snippet = $(el).find('.b_caption p').first().text().trim()
    if (title && href.startsWith('http')) {
      items.push({ title, url: href, snippet })
    }
  })
  return items
}

async function searchTavily(
  query: string,
  apiKey: string,
  maxResults: number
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
    signal: AbortSignal.timeout(15000)
  })
  if (!res.ok) throw new Error(`Tavily 请求失败: HTTP ${res.status}`)
  const json = (await res.json()) as {
    results?: Array<{ title: string; url: string; content: string }>
  }
  return (json.results ?? []).map((r) => ({
    title: r.title,
    url: r.url,
    snippet: r.content
  }))
}

async function searchSearXNG(
  query: string,
  baseUrl: string,
  maxResults: number
): Promise<SearchCitation[]> {
  if (!baseUrl) throw new Error('未配置 SearXNG 地址')
  const cleanUrl = baseUrl.replace(/\/$/, '')
  const res = await fetch(`${cleanUrl}/search?q=${encodeURIComponent(query)}&format=json`, {
    signal: AbortSignal.timeout(15000)
  })
  if (!res.ok) throw new Error(`SearXNG 请求失败: HTTP ${res.status}`)
  const json = (await res.json()) as {
    results?: Array<{ title: string; url: string; content?: string }>
  }
  return (json.results ?? []).slice(0, maxResults).map((r) => ({
    title: r.title,
    url: r.url,
    snippet: r.content ?? ''
  }))
}

export async function executeWebSearch(
  query: string,
  config: WebSearchConfig
): Promise<{ citations: SearchCitation[]; contextText: string }> {
  const maxResults = Math.max(1, Math.min(10, config.maxResults || 5))
  let citations: SearchCitation[] = []

  if (config.provider === 'tavily') {
    citations = await searchTavily(query, config.tavilyApiKey ?? '', maxResults)
  } else if (config.provider === 'searxng') {
    citations = await searchSearXNG(query, config.searxngUrl ?? '', maxResults)
  } else if (config.provider === 'bing') {
    citations = await searchBing(query, maxResults)
  } else {
    try {
      citations = await searchDuckDuckGo(query, maxResults)
    } catch {
      citations = await searchBing(query, maxResults)
    }
  }

  const enriched = await Promise.all(
    citations.map(async (item, idx) => {
      let detail = item.snippet
      if (config.fetchPageContent && idx < 3) {
        try {
          const page = await fetchReadableWebpage(item.url)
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
