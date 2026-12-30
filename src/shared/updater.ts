export const GITHUB_OWNER = 'ipanda-666'
export const GITHUB_REPO = 'chatone'
export const GITHUB_LATEST_API = `https://api.github.com/repos/${GITHUB_OWNER}/${GITHUB_REPO}/releases/latest`
export const GITHUB_RELEASES_PAGE = `https://github.com/${GITHUB_OWNER}/${GITHUB_REPO}/releases`
export const UPDATE_CHECK_INTERVAL_MS = 24 * 60 * 60 * 1000
export const UPDATE_CHECK_POLL_MS = 60 * 60 * 1000
export const TRUSTED_GITHUB_RELEASE_HOSTS: ReadonlySet<string> = new Set([
  'github.com',
  'objects.githubusercontent.com',
  'release-assets.githubusercontent.com'
])
export const MAX_UPDATE_MIRROR_URLS = 10

function isDisallowedMirrorHost(rawHost: string): boolean {
  const host = rawHost.startsWith('[') && rawHost.endsWith(']') ? rawHost.slice(1, -1) : rawHost
  if (!host) return true
  if (
    host === 'localhost' ||
    host === '::1' ||
    host === '::' ||
    host === '0.0.0.0' ||
    host.startsWith('127.') ||
    host.startsWith('10.') ||
    host.startsWith('192.168.') ||
    host.startsWith('169.254.') ||
    /^172\.(1[6-9]|2\d|3[0-1])\./.test(host) ||
    ((host.startsWith('fc') || host.startsWith('fd')) && host.includes(':')) ||
    host.startsWith('fe80:')
  ) {
    return true
  }
  const mappedHex = host.match(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/)
  if (mappedHex) {
    const hi = parseInt(mappedHex[1], 16)
    const lo = parseInt(mappedHex[2], 16)
    const ipv4 = `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`
    return isDisallowedMirrorHost(ipv4)
  }
  const mappedDotted = host.match(/^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/)
  if (mappedDotted) {
    return isDisallowedMirrorHost(mappedDotted[1])
  }
  return false
}

export function normalizeMirrorPrefix(raw: string): string | null {
  if (!raw || typeof raw !== 'string') return null
  let trimmed = raw.trim()
  if (!trimmed) return null
  if (!/^https:\/\//i.test(trimmed)) return null
  try {
    const parsed = new URL(trimmed)
    if (parsed.protocol !== 'https:') return null
    if (!parsed.hostname) return null
    if (parsed.username || parsed.password) return null
    if (parsed.search || parsed.hash) return null
    const host = parsed.hostname.toLowerCase()
    if (isDisallowedMirrorHost(host)) {
      return null
    }
    const cleanPath = parsed.pathname.replace(/\/+$/, '')
    return `${parsed.origin}${cleanPath}/`
  } catch {
    return null
  }
}

export function normalizeMirrorList(rawList: unknown): string[] {
  if (!Array.isArray(rawList)) return []
  const seen = new Set<string>()
  const out: string[] = []
  for (const item of rawList) {
    if (typeof item !== 'string') continue
    const norm = normalizeMirrorPrefix(item)
    if (!norm || seen.has(norm)) continue
    seen.add(norm)
    out.push(norm)
    if (out.length >= MAX_UPDATE_MIRROR_URLS) break
  }
  return out
}

export function parseMirrorUrlsInput(rawText: string): string[] {
  if (!rawText || typeof rawText !== 'string') return []
  const parts = rawText.split(/[\r\n,;]+/)
  return normalizeMirrorList(parts)
}

export function getMirrorHostnames(mirrorPrefixes: string[]): string[] {
  const seen = new Set<string>()
  for (const raw of mirrorPrefixes) {
    const norm = normalizeMirrorPrefix(raw)
    if (!norm) continue
    try {
      const host = new URL(norm).hostname.toLowerCase()
      if (host && !TRUSTED_GITHUB_RELEASE_HOSTS.has(host)) {
        seen.add(host)
      }
    } catch {
      // ignore invalid
    }
  }
  return Array.from(seen)
}

export function isTrustedReleaseOrMirrorUrl(
  rawUrl: string,
  mirrorPrefixes: string[] = []
): boolean {
  if (!rawUrl || typeof rawUrl !== 'string') return false
  if (isTrustedReleaseDownloadUrl(rawUrl)) return true
  const extraHosts = new Set(getMirrorHostnames(mirrorPrefixes))
  if (extraHosts.size === 0) return false
  try {
    const parsed = new URL(rawUrl.trim())
    if (parsed.protocol !== 'https:') return false
    if (parsed.username || parsed.password) return false
    return extraHosts.has(parsed.hostname.toLowerCase())
  } catch {
    return false
  }
}

export function buildMirroredUrl(targetUrl: string, mirrorPrefix: string): string | null {
  const norm = normalizeMirrorPrefix(mirrorPrefix)
  if (!norm) return null
  const cleanTarget = targetUrl.trim()
  if (!cleanTarget.startsWith('https://')) return null
  return `${norm}${cleanTarget}`
}

export function buildLatestApiCandidates(
  mirrorPrefixes: string[],
  enabled: boolean
): Array<{ url: string; source: string; isMirror: boolean }> {
  const out: Array<{ url: string; source: string; isMirror: boolean }> = []
  if (enabled) {
    for (const prefix of normalizeMirrorList(mirrorPrefixes)) {
      const mirrored = buildMirroredUrl(GITHUB_LATEST_API, prefix)
      if (mirrored) {
        const host = new URL(prefix).hostname.toLowerCase()
        out.push({ url: mirrored, source: `镜像 (${host})`, isMirror: true })
      }
    }
  }
  out.push({ url: GITHUB_LATEST_API, source: 'GitHub 原站', isMirror: false })
  return out
}

export function buildAssetDownloadCandidates(
  githubUrl: string,
  mirrorPrefixes: string[],
  enabled: boolean,
  preferOfficialFirst = false
): Array<{ url: string; source: string; isMirror: boolean }> {
  const clean = githubUrl.trim()
  const official = { url: clean, source: 'GitHub 原站', isMirror: false }
  if (!enabled) return [official]
  const mirrors: Array<{ url: string; source: string; isMirror: boolean }> = []
  for (const prefix of normalizeMirrorList(mirrorPrefixes)) {
    const mirrored = buildMirroredUrl(clean, prefix)
    if (mirrored) {
      const host = new URL(prefix).hostname.toLowerCase()
      mirrors.push({ url: mirrored, source: `镜像 (${host})`, isMirror: true })
    }
  }
  return preferOfficialFirst ? [official, ...mirrors] : [...mirrors, official]
}

export function isTrustedReleaseDownloadUrl(rawUrl: string): boolean {
  if (!rawUrl || typeof rawUrl !== 'string') return false
  try {
    const parsed = new URL(rawUrl.trim())
    if (parsed.protocol !== 'https:') return false
    if (parsed.username || parsed.password) return false
    return TRUSTED_GITHUB_RELEASE_HOSTS.has(parsed.hostname.toLowerCase())
  } catch {
    return false
  }
}

export function parseSha256Sums(text: string): Map<string, string> {
  const map = new Map<string, string>()
  if (!text || typeof text !== 'string') return map
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim()
    if (!trimmed || trimmed.startsWith('#')) continue
    const m = trimmed.match(/^([0-9a-fA-F]{64})\s+\*?(.+)$/)
    if (!m) continue
    const hash = m[1].toLowerCase()
    const rawName = m[2].trim().replace(/\\/g, '/')
    const fileName = rawName.split('/').pop()?.trim().toLowerCase()
    if (fileName) {
      map.set(fileName, hash)
    }
  }
  return map
}

export function pickMatchingAssetHash(
  sums: Map<string, string>,
  fileName: string
): string | undefined {
  if (!fileName || typeof fileName !== 'string') return undefined
  const key = fileName.trim().replace(/\\/g, '/').split('/').pop()?.trim().toLowerCase()
  if (!key) return undefined
  return sums.get(key)
}

export function isDebugApkAsset(name: string): boolean {
  if (!name || typeof name !== 'string') return false
  const lower = name.trim().toLowerCase()
  if (!lower.endsWith('.apk')) return false
  return /(?:^|[-_.\s])debug(?:[-_.\s]|$)|debug\.apk$/i.test(lower)
}

export interface GitHubAsset {
  name: string
  browser_download_url: string
  size?: number
}

export interface GitHubReleaseResponse {
  tag_name?: string
  name?: string
  body?: string
  html_url?: string
  draft?: boolean
  prerelease?: boolean
  assets?: GitHubAsset[]
}

interface ParsedSemver {
  major: number
  minor: number
  patch: number
  prerelease: Array<number | string>
}

function parseSemver(raw: string): ParsedSemver | null {
  const cleaned = raw.trim().replace(/^v/i, '')
  const m = cleaned.match(/^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/)
  if (!m) return null
  const prerelease = m[4]
    ? m[4].split('.').map((p) => (/^\d+$/.test(p) ? Number(p) : p))
    : []
  return {
    major: Number(m[1]),
    minor: Number(m[2]),
    patch: Number(m[3]),
    prerelease
  }
}

export function compareSemver(aRaw: string, bRaw: string): number {
  const a = parseSemver(aRaw)
  const b = parseSemver(bRaw)
  if (!a || !b) {
    return aRaw.localeCompare(bRaw, undefined, { numeric: true })
  }
  if (a.major !== b.major) return a.major - b.major
  if (a.minor !== b.minor) return a.minor - b.minor
  if (a.patch !== b.patch) return a.patch - b.patch

  const ap = a.prerelease
  const bp = b.prerelease
  if (ap.length === 0 && bp.length === 0) return 0
  if (ap.length === 0) return 1
  if (bp.length === 0) return -1

  const len = Math.max(ap.length, bp.length)
  for (let i = 0; i < len; i++) {
    const av = ap[i]
    const bv = bp[i]
    if (av === undefined) return -1
    if (bv === undefined) return 1
    if (typeof av === 'number' && typeof bv === 'number') {
      if (av !== bv) return av - bv
    } else if (typeof av === 'number') {
      return -1
    } else if (typeof bv === 'number') {
      return 1
    } else if (av !== bv) {
      return av < bv ? -1 : 1
    }
  }
  return 0
}

export function stripReleaseNotes(raw: unknown): string | undefined {
  if (typeof raw === 'string') {
    const clean = raw.replace(/<[^>]+>/g, '').trim()
    return clean ? clean.slice(0, 4000) : undefined
  }
  if (Array.isArray(raw)) {
    const joined = raw
      .map((item) => {
        if (item && typeof item === 'object' && 'note' in item) {
          const ver = 'version' in item ? `## ${String((item as { version?: string }).version ?? '')}\n` : ''
          return `${ver}${String((item as { note?: string }).note ?? '')}`
        }
        return ''
      })
      .filter(Boolean)
      .join('\n\n')
      .replace(/<[^>]+>/g, '')
      .trim()
    return joined ? joined.slice(0, 4000) : undefined
  }
  return undefined
}
