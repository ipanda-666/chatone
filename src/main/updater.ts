import { createHash } from 'node:crypto'
import {
  createReadStream,
  createWriteStream,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync
} from 'node:fs'
import { unlink } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { app, autoUpdater as electronNativeAutoUpdater, session, shell } from 'electron'
import { autoUpdater, CancellationToken } from 'electron-updater'
import type { AppUpdateState } from '@shared/types'
import {
  buildAssetDownloadCandidates,
  buildLatestApiCandidates,
  compareSemver,
  getMirrorHostnames,
  GITHUB_RELEASES_PAGE,
  isTrustedReleaseDownloadUrl,
  isTrustedReleaseOrMirrorUrl,
  isValidReleaseAsset,
  isValidReleaseResponse,
  isValidSemver,
  normalizeMirrorList,
  parseSha256Sums,
  pickMatchingAssetHash,
  preferVersionedAsset,
  stripReleaseNotes,
  UPDATE_CHECK_INTERVAL_MS,
  type GitHubAsset,
  type GitHubReleaseResponse
} from '@shared/updater'

const MAX_FALLBACK_REDIRECTS = 5
const MAX_METADATA_BYTES = 2 * 1024 * 1024 // 2 MB cap for releases/latest JSON and SHA256SUMS.txt
const MAX_INSTALLER_DOWNLOAD_BYTES = 500 * 1024 * 1024 // 500 MB cap for installer downloads
const SHA256_FETCH_TIMEOUT_MS = 15_000
const DOWNLOAD_IDLE_TIMEOUT_MS = 30_000
const MIRROR_CONNECT_TIMEOUT_MS = 10_000
const OFFICIAL_CONNECT_TIMEOUT_MS = 20_000
const FAILURE_BACKOFF_MS = [15 * 60 * 1000, 60 * 60 * 1000, 6 * 60 * 60 * 1000] as const

export interface ProxyAuthConfig {
  host: string
  port: number
  username: string
  password: string
}

interface UpdateMeta {
  lastSuccessfulCheckAt?: number
  lastKnownVersion?: string
}

export function matchesProxyAuthTarget(
  authHost: string | undefined,
  authPort: number | undefined,
  target: ProxyAuthConfig
): boolean {
  if (!authHost) return false
  const normAuthHost = authHost.trim().replace(/^\[|\]$/g, '').toLowerCase()
  const normTargetHost = target.host.trim().replace(/^\[|\]$/g, '').toLowerCase()
  if (!normAuthHost || normAuthHost !== normTargetHost) return false
  if (target.port > 0 && Number.isFinite(authPort) && Number(authPort) > 0) {
    return Number(authPort) === target.port
  }
  return true
}

function safeDecodeFileName(parsed: URL, fallbackName: string): string {
  try {
    const rawBase = basename(parsed.pathname) || fallbackName
    const decoded = decodeURIComponent(rawBase)
    const cleaned = decoded.replace(/[\\/:*?"<>|]/g, '_').trim()
    if (!cleaned || cleaned === '.' || cleaned === '..') return fallbackName
    return cleaned
  } catch {
    const rawBase = basename(parsed.pathname).replace(/[\\/:*?"<>|]/g, '_').trim()
    if (!rawBase || rawBase === '.' || rawBase === '..') return fallbackName
    return rawBase
  }
}

async function readResponseTextCapped(res: Response, maxBytes: number, label: string): Promise<string> {
  const cl = Number(res.headers.get('content-length') || 0)
  if (Number.isFinite(cl) && cl > maxBytes) {
    await res.body?.cancel().catch(() => {})
    throw new Error(`${label} 响应过大（超过 ${Math.round(maxBytes / 1024 / 1024)}MB 限制）`)
  }
  if (!res.body) return ''
  const reader = res.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      if (value) {
        total += value.byteLength
        if (total > maxBytes) {
          await reader.cancel().catch(() => {})
          throw new Error(`${label} 响应过大（超过 ${Math.round(maxBytes / 1024 / 1024)}MB 限制）`)
        }
        chunks.push(value)
      }
    }
  } finally {
    reader.releaseLock()
  }
  return Buffer.concat(chunks).toString('utf8')
}

function combineAbortSignals(primary: AbortSignal | undefined, timeoutMs: number): AbortSignal {
  const timeoutSignal = AbortSignal.timeout(timeoutMs)
  if (!primary) return timeoutSignal
  return AbortSignal.any([primary, timeoutSignal])
}

async function computeFileSha256(filePath: string): Promise<string> {
  return new Promise<string>((resolvePromise, rejectPromise) => {
    const hash = createHash('sha256')
    const stream = createReadStream(filePath)
    stream.on('data', (chunk) => hash.update(chunk))
    stream.on('error', rejectPromise)
    stream.on('end', () => resolvePromise(hash.digest('hex').toLowerCase()))
  })
}

async function renameWithWindowsRetry(srcPath: string, destPath: string): Promise<void> {
  const delays = [100, 200, 250, 300, 400]
  let lastErr: unknown
  for (let attempt = 0; attempt <= delays.length; attempt++) {
    try {
      renameSync(srcPath, destPath)
      return
    } catch (err) {
      lastErr = err
      const code = (err as NodeJS.ErrnoException)?.code
      if ((code !== 'EPERM' && code !== 'EBUSY') || attempt === delays.length) {
        throw err
      }
      await new Promise<void>((resolve) => setTimeout(resolve, delays[attempt]))
    }
  }
  throw lastErr
}

async function fetchTrustedWithRedirects(
  initialUrl: string,
  opts: {
    signal?: AbortSignal
    userAgent: string
    mirrorPrefixes?: string[]
    officialOnly?: boolean
    accept?: string
  }
): Promise<{ response: Response; finalUrl: URL }> {
  const mirrors = opts.mirrorPrefixes ?? []
  const isAllowed = (u: string) =>
    opts.officialOnly
      ? isTrustedReleaseDownloadUrl(u)
      : isTrustedReleaseOrMirrorUrl(u, mirrors)
  let currentUrl = initialUrl.trim()
  for (let hop = 0; hop <= MAX_FALLBACK_REDIRECTS; hop++) {
    let parsed: URL
    try {
      parsed = new URL(currentUrl)
    } catch {
      throw new Error('更新下载地址无效')
    }
    if (!isAllowed(parsed.toString())) {
      throw new Error('出于安全限制，已阻止访问非受信的更新下载源')
    }

    const headers: Record<string, string> = { 'User-Agent': opts.userAgent }
    if (opts.accept) headers.Accept = opts.accept

    const res = await fetch(parsed.toString(), {
      headers,
      redirect: 'manual',
      signal: opts.signal
    })

    if (res.status >= 300 && res.status < 400) {
      const location = res.headers.get('location')
      await res.body?.cancel().catch(() => {})
      if (!location) {
        throw new Error(`更新下载重定向缺少 Location 头 (HTTP ${res.status})`)
      }
      if (hop === MAX_FALLBACK_REDIRECTS) {
        throw new Error(`更新下载重定向次数过多（超过 ${MAX_FALLBACK_REDIRECTS} 次）`)
      }
      let nextUrl: URL
      try {
        nextUrl = new URL(location, parsed)
      } catch {
        throw new Error('更新下载重定向地址无效')
      }
      if (!isAllowed(nextUrl.toString())) {
        throw new Error('出于安全限制，已阻止重定向到非受信的更新下载源')
      }
      currentUrl = nextUrl.toString()
      continue
    }

    return { response: res, finalUrl: parsed }
  }
  throw new Error('更新下载重定向次数过多')
}

function isPortableWindows(): boolean {
  return (
    process.platform === 'win32' &&
    Boolean(process.env.PORTABLE_EXECUTABLE_FILE || process.env.PORTABLE_EXECUTABLE_DIR)
  )
}

function pickGithubAssetForPlatform(assets: GitHubAsset[]): GitHubAsset | undefined {
  const lowerMatch = (pred: (name: string) => boolean): GitHubAsset | undefined => {
    const matches = assets.filter((a) => pred(a.name.toLowerCase()))
    if (matches.length === 0) return undefined
    return preferVersionedAsset(matches)
  }

  if (process.platform === 'win32') {
    if (isPortableWindows()) {
      return (
        lowerMatch((n) => n.endsWith('.exe') && n.includes('portable')) ??
        lowerMatch((n) => n.endsWith('.exe') && !n.includes('blockmap'))
      )
    }
    return (
      lowerMatch((n) => n.endsWith('.exe') && n.includes('setup')) ??
      lowerMatch((n) => n.endsWith('.exe') && !n.includes('portable') && !n.includes('blockmap')) ??
      lowerMatch((n) => n.endsWith('.exe'))
    )
  }

  if (process.platform === 'darwin') {
    const archToken = process.arch === 'arm64' ? 'arm64' : 'x64'
    return (
      lowerMatch((n) => n.endsWith('.dmg') && n.includes(archToken)) ??
      lowerMatch((n) => n.endsWith('.dmg')) ??
      lowerMatch((n) => n.endsWith('.zip') && n.includes(archToken)) ??
      lowerMatch((n) => n.endsWith('.zip'))
    )
  }

  if (process.platform === 'linux') {
    const pkgTypePath = join(process.resourcesPath ?? '', 'package-type')
    const pkgType = existsSync(pkgTypePath) ? 'deb' : process.env.APPIMAGE ? 'appimage' : ''
    const archTokens =
      process.arch === 'arm64'
        ? ['arm64', 'aarch64']
        : process.arch === 'x64'
          ? ['x64', 'x86_64', 'amd64']
          : [process.arch.toLowerCase()]
    const hasArch = (n: string) => archTokens.some((tok) => n.includes(tok))
    if (pkgType === 'deb') {
      return (
        lowerMatch((n) => n.endsWith('.deb') && hasArch(n)) ??
        lowerMatch((n) => n.endsWith('.deb')) ??
        lowerMatch((n) => n.endsWith('.appimage') && hasArch(n)) ??
        lowerMatch((n) => n.endsWith('.appimage'))
      )
    }
    return (
      lowerMatch((n) => n.endsWith('.appimage') && hasArch(n)) ??
      lowerMatch((n) => n.endsWith('.appimage')) ??
      lowerMatch((n) => n.endsWith('.deb') && hasArch(n)) ??
      lowerMatch((n) => n.endsWith('.deb'))
    )
  }

  return undefined
}

export class AppUpdaterManager {
  private state: AppUpdateState
  private listener?: (state: AppUpdateState) => void
  private onBeforeQuitForInstall?: () => void
  private onPrepareQuitForInstall?: () => Promise<void>
  private onResetQuitForFailedInstall?: () => void
  private nativeCancellationToken: CancellationToken | null = null
  private nativeDownloadGeneration = -1
  private fallbackAbortCtrl: AbortController | null = null
  private fallbackDownloadedPath: string | null = null
  private checkingPromise: Promise<AppUpdateState> | null = null
  private downloadingPromise: Promise<AppUpdateState> | null = null
  private downloadGeneration = 0
  private activeCheckIsSilent = false
  private sha256SumsUrl: string | null = null
  private expectedAssetName: string | null = null
  private expectedSha256: string | null = null
  private mirrorEnabled = true
  private mirrorUrls: string[] = []
  private proxyAuth: ProxyAuthConfig | null = null
  private lastSuccessfulCheckAt = 0
  private lastKnownVersion: string | undefined
  private consecutiveFailures = 0
  private lastFailedAt = 0

  constructor(opts?: {
    onStateChange?: (state: AppUpdateState) => void
    onBeforeQuitForInstall?: () => void
    onPrepareQuitForInstall?: () => Promise<void>
    onResetQuitForFailedInstall?: () => void
  }) {
    this.listener = opts?.onStateChange
    this.onBeforeQuitForInstall = opts?.onBeforeQuitForInstall
    this.onPrepareQuitForInstall = opts?.onPrepareQuitForInstall
    this.onResetQuitForFailedInstall = opts?.onResetQuitForFailedInstall
    this.loadMeta()
    this.state = {
      stage: 'idle',
      currentVersion: app.getVersion(),
      mode: this.canUseNativeUpdater() ? 'electron-updater' : 'github-release',
      canInstallInApp: this.canUseNativeUpdater(),
      ...(this.lastSuccessfulCheckAt > 0 ? { checkedAt: this.lastSuccessfulCheckAt } : {})
    }
    this.configureNativeUpdater()
  }

  private getMetaPath(): string | null {
    try {
      return join(app.getPath('userData'), 'update-meta.json')
    } catch {
      return null
    }
  }

  private loadMeta(): void {
    const file = this.getMetaPath()
    if (!file || !existsSync(file)) return
    try {
      const parsed = JSON.parse(readFileSync(file, 'utf8')) as UpdateMeta
      if (
        typeof parsed.lastSuccessfulCheckAt === 'number' &&
        Number.isFinite(parsed.lastSuccessfulCheckAt) &&
        parsed.lastSuccessfulCheckAt > 0
      ) {
        this.lastSuccessfulCheckAt = parsed.lastSuccessfulCheckAt
      }
      if (typeof parsed.lastKnownVersion === 'string' && parsed.lastKnownVersion.trim()) {
        this.lastKnownVersion = parsed.lastKnownVersion.trim()
      }
    } catch {
      // ignore corrupted update-meta.json
    }
  }

  private saveMeta(): void {
    const file = this.getMetaPath()
    if (!file) return
    const payload: UpdateMeta = {
      ...(this.lastSuccessfulCheckAt > 0
        ? { lastSuccessfulCheckAt: this.lastSuccessfulCheckAt }
        : {}),
      ...(this.lastKnownVersion ? { lastKnownVersion: this.lastKnownVersion } : {})
    }
    try {
      writeFileSync(file, JSON.stringify(payload, null, 2), 'utf8')
    } catch {
      // ignore update meta write errors
    }
  }

  private recordCheckSuccess(latestVersion?: string): void {
    this.consecutiveFailures = 0
    this.lastFailedAt = 0
    this.lastSuccessfulCheckAt = Date.now()
    if (latestVersion?.trim()) {
      this.lastKnownVersion = latestVersion.trim()
    }
    this.saveMeta()
  }

  getLastSuccessfulCheckAt(): number {
    return this.lastSuccessfulCheckAt
  }

  recordCheckFailure(): void {
    this.consecutiveFailures = Math.min(this.consecutiveFailures + 1, FAILURE_BACKOFF_MS.length)
    this.lastFailedAt = Date.now()
  }

  getNextAllowedAutoCheckAt(): number {
    if (this.lastFailedAt > 0 && this.consecutiveFailures > 0) {
      const delay =
        FAILURE_BACKOFF_MS[Math.min(this.consecutiveFailures - 1, FAILURE_BACKOFF_MS.length - 1)]
      return this.lastFailedAt + delay
    }
    if (this.lastSuccessfulCheckAt > 0) {
      return this.lastSuccessfulCheckAt + UPDATE_CHECK_INTERVAL_MS
    }
    return 0
  }

  setProxyAuth(auth: ProxyAuthConfig | null): void {
    this.proxyAuth = auth
  }

  setMirrorConfig(cfg: { enabled?: boolean; urls?: string[] }): void {
    this.mirrorEnabled = cfg.enabled !== false
    this.mirrorUrls = normalizeMirrorList(cfg.urls ?? [])
  }

  private hasActiveMirrors(): boolean {
    return this.mirrorEnabled && getMirrorHostnames(this.mirrorUrls).length > 0
  }

  private canUseNativeUpdater(): boolean {
    if (!app.isPackaged) return false
    if (isPortableWindows()) return false
    const updateCfgPath = join(process.resourcesPath ?? '', 'app-update.yml')
    if (!existsSync(updateCfgPath)) return false
    return autoUpdater.isUpdaterActive()
  }

  private configureNativeUpdater(): void {
    autoUpdater.autoDownload = false
    autoUpdater.autoInstallOnAppQuit = false
    autoUpdater.allowPrerelease = false
    autoUpdater.allowDowngrade = false

    electronNativeAutoUpdater.on('before-quit-for-update', () => {
      this.onBeforeQuitForInstall?.()
    })

    autoUpdater.on('login', (authInfo, callback) => {
      if (
        authInfo.isProxy &&
        this.proxyAuth &&
        matchesProxyAuthTarget(authInfo.host, authInfo.port, this.proxyAuth)
      ) {
        callback(this.proxyAuth.username, this.proxyAuth.password)
      }
    })

    autoUpdater.on('checking-for-update', () => {
      if (this.activeCheckIsSilent) return
      this.updateState({
        stage: 'checking',
        error: undefined,
        progressPercent: undefined,
        mode: 'electron-updater',
        canInstallInApp: true
      })
    })

    autoUpdater.on('update-available', (info) => {
      if (this.state.stage === 'downloaded' && this.state.latestVersion) {
        if (compareSemver(info.version, this.state.latestVersion) <= 0) {
          this.recordCheckSuccess(this.state.latestVersion)
          this.updateState({ checkedAt: this.lastSuccessfulCheckAt })
          return
        }
        this.fallbackDownloadedPath = null
        this.expectedSha256 = null
      }
      this.recordCheckSuccess(info.version)
      this.updateState({
        stage: 'available',
        latestVersion: info.version,
        releaseNotes: stripReleaseNotes(info.releaseNotes),
        releaseUrl: `${GITHUB_RELEASES_PAGE}/tag/v${info.version.replace(/^v/i, '')}`,
        downloadUrl: undefined,
        source: 'GitHub 原站',
        mode: 'electron-updater',
        canInstallInApp: true,
        error: undefined,
        checkedAt: this.lastSuccessfulCheckAt
      })
    })

    autoUpdater.on('update-not-available', (info) => {
      if (this.state.stage === 'downloaded' && this.state.latestVersion) {
        this.recordCheckSuccess(this.state.latestVersion)
        this.updateState({ checkedAt: this.lastSuccessfulCheckAt })
        return
      }
      this.recordCheckSuccess(info.version)
      this.updateState({
        stage: 'up-to-date',
        latestVersion: info.version,
        releaseNotes: stripReleaseNotes(info.releaseNotes),
        releaseUrl: GITHUB_RELEASES_PAGE,
        downloadUrl: undefined,
        source: 'GitHub 原站',
        mode: 'electron-updater',
        canInstallInApp: true,
        error: undefined,
        checkedAt: this.lastSuccessfulCheckAt
      })
    })

    autoUpdater.on('download-progress', (prog) => {
      if (
        this.nativeCancellationToken === null ||
        this.nativeDownloadGeneration !== this.downloadGeneration
      ) {
        return
      }
      this.updateState({
        stage: 'downloading',
        progressPercent: Math.max(0, Math.min(100, Math.round(prog.percent ?? 0))),
        error: undefined
      })
    })

    autoUpdater.on('update-downloaded', (ev) => {
      if (
        this.nativeCancellationToken === null ||
        this.nativeDownloadGeneration !== this.downloadGeneration
      ) {
        return
      }
      this.updateState({
        stage: 'downloaded',
        latestVersion: ev.version,
        releaseNotes: stripReleaseNotes(ev.releaseNotes) ?? this.state.releaseNotes,
        progressPercent: 100,
        mode: 'electron-updater',
        canInstallInApp: true,
        error: undefined
      })
    })

    autoUpdater.on('update-cancelled', () => {
      if (
        this.nativeCancellationToken === null ||
        this.nativeDownloadGeneration !== this.downloadGeneration
      ) {
        return
      }
      this.updateState({
        stage: this.state.latestVersion ? 'available' : 'idle',
        progressPercent: undefined,
        error: undefined
      })
    })

    autoUpdater.on('error', (err) => {
      if (this.activeCheckIsSilent) return
      if (this.checkingPromise && this.state.stage === 'downloaded') return
      if (
        this.downloadingPromise !== null &&
        (this.nativeCancellationToken === null ||
          this.nativeDownloadGeneration !== this.downloadGeneration)
      ) {
        return
      }
      const msg = err instanceof Error ? err.message : String(err)
      this.updateState({
        stage: 'error',
        error: msg,
        progressPercent: undefined
      })
    })
  }

  private updateState(patch: Partial<AppUpdateState>): AppUpdateState {
    this.state = {
      ...this.state,
      ...patch,
      currentVersion: app.getVersion()
    }
    this.listener?.(this.getState())
    return this.getState()
  }

  getState(): AppUpdateState {
    return { ...this.state }
  }

  async syncProxySettings(proxyConfig: Parameters<Electron.Session['setProxy']>[0]): Promise<void> {
    try {
      const updaterSession = session.fromPartition('electron-updater', { cache: false })
      await updaterSession.setProxy(proxyConfig)
    } catch {
      // ignore proxy sync errors
    }
  }

  private async checkViaGitHubApi(options?: { mutateState?: boolean }): Promise<
    AppUpdateState & {
      _meta?: {
        sha256SumsUrl: string | null
        expectedAssetName: string | null
      }
    }
  > {
    const mutateState = options?.mutateState !== false
    const candidates = buildLatestApiCandidates(this.mirrorUrls, this.mirrorEnabled)
    const activeMirrors = this.mirrorEnabled ? this.mirrorUrls : []
    let release: GitHubReleaseResponse | null = null
    let usedSource = 'GitHub 原站'
    let lastErr: unknown = null

    for (const candidate of candidates) {
      try {
        const timeoutMs = candidate.isMirror ? MIRROR_CONNECT_TIMEOUT_MS : OFFICIAL_CONNECT_TIMEOUT_MS
        const { response: res } = await fetchTrustedWithRedirects(candidate.url, {
          accept: 'application/vnd.github+json',
          userAgent: `ChatOne/${app.getVersion()}`,
          mirrorPrefixes: activeMirrors,
          signal: AbortSignal.timeout(timeoutMs)
        })

        if (res.status === 404) {
          await res.body?.cancel().catch(() => {})
          if (candidate.isMirror) {
            throw new Error(`${candidate.source} 返回 HTTP 404`)
          }
          if (!mutateState) {
            return {
              ...this.getState(),
              stage: 'up-to-date',
              latestVersion: app.getVersion(),
              releaseUrl: GITHUB_RELEASES_PAGE,
              downloadUrl: undefined,
              source: candidate.source,
              _meta: { sha256SumsUrl: null, expectedAssetName: null }
            }
          }
          this.sha256SumsUrl = null
          this.expectedAssetName = null
          this.expectedSha256 = null
          this.fallbackDownloadedPath = null
          this.recordCheckSuccess(app.getVersion())
          return this.updateState({
            stage: 'up-to-date',
            latestVersion: app.getVersion(),
            releaseUrl: GITHUB_RELEASES_PAGE,
            downloadUrl: undefined,
            mode: 'github-release',
            source: candidate.source,
            canInstallInApp: false,
            error: undefined,
            checkedAt: this.lastSuccessfulCheckAt
          })
        }

        if (!res.ok) {
          await res.body?.cancel().catch(() => {})
          throw new Error(`检查更新失败: ${candidate.source} HTTP ${res.status}`)
        }

        const rawJson = await readResponseTextCapped(res, MAX_METADATA_BYTES, '发布信息')
        const parsed = JSON.parse(rawJson) as unknown
        if (!isValidReleaseResponse(parsed)) {
          throw new Error(`${candidate.source} 返回了无效的发布信息`)
        }
        const tag = (parsed.tag_name ?? '').trim()
        if (!isValidSemver(tag)) {
          throw new Error(`${candidate.source} 返回了无效的版本号: ${tag || '(空)'}`)
        }
        if (!Array.isArray(parsed.assets) || !parsed.assets.every((a) => isValidReleaseAsset(a))) {
          throw new Error(`${candidate.source} 返回了无效的发布资产列表`)
        }
        release = parsed
        usedSource = candidate.source
        break
      } catch (err) {
        lastErr = err
      }
    }

    if (!release) {
      throw lastErr instanceof Error ? lastErr : new Error('检查更新失败: 无法连接更新源或 GitHub API')
    }

    const rawTag = (release.tag_name || release.name || '').trim()
    const latestVersion = rawTag.replace(/^v/i, '')
    const trustedReleaseUrl =
      release.html_url && isTrustedReleaseDownloadUrl(release.html_url)
        ? release.html_url
        : GITHUB_RELEASES_PAGE

    const assets = (release.assets ?? []).filter((a) => isValidReleaseAsset(a))
    const asset = pickGithubAssetForPlatform(assets)
    const trustedDownloadUrl =
      asset?.browser_download_url && isTrustedReleaseDownloadUrl(asset.browser_download_url)
        ? asset.browser_download_url
        : undefined
    const sumsAsset = assets.find((a) => a.name.toLowerCase() === 'sha256sums.txt')
    const trustedSumsUrl =
      sumsAsset?.browser_download_url && isTrustedReleaseDownloadUrl(sumsAsset.browser_download_url)
        ? sumsAsset.browser_download_url
        : null

    const hasNewer = compareSemver(latestVersion, app.getVersion()) > 0
    if (!mutateState) {
      return {
        ...this.getState(),
        stage: hasNewer ? 'available' : 'up-to-date',
        latestVersion,
        releaseNotes: stripReleaseNotes(release.body),
        releaseUrl: trustedReleaseUrl,
        downloadUrl: trustedDownloadUrl,
        source: usedSource,
        _meta: {
          sha256SumsUrl: trustedSumsUrl,
          expectedAssetName: trustedDownloadUrl ? asset?.name ?? null : null
        }
      }
    }

    // Preserve already-downloaded installer when manual check sees the same or older version
    if (this.state.stage === 'downloaded' && this.state.latestVersion) {
      if (compareSemver(latestVersion, this.state.latestVersion) <= 0) {
        this.recordCheckSuccess(this.state.latestVersion)
        return this.updateState({ checkedAt: this.lastSuccessfulCheckAt })
      }
      this.fallbackDownloadedPath = null
      this.expectedSha256 = null
    }

    this.sha256SumsUrl = trustedSumsUrl
    this.expectedAssetName = trustedDownloadUrl ? asset?.name ?? null : null
    this.expectedSha256 = null

    this.recordCheckSuccess(latestVersion)
    return this.updateState({
      stage: hasNewer ? 'available' : 'up-to-date',
      latestVersion,
      releaseNotes: stripReleaseNotes(release.body),
      releaseUrl: trustedReleaseUrl,
      downloadUrl: trustedDownloadUrl,
      mode: 'github-release',
      source: usedSource,
      canInstallInApp: false,
      progressPercent: undefined,
      error: undefined,
      checkedAt: this.lastSuccessfulCheckAt
    })
  }

  async checkForUpdates(manual = true): Promise<AppUpdateState> {
    if (!manual) {
      if (
        this.state.stage === 'available' ||
        this.state.stage === 'downloaded' ||
        this.state.stage === 'downloading' ||
        this.state.stage === 'installing'
      ) {
        return this.getState()
      }
    } else if (
      this.state.stage === 'downloading' ||
      this.state.stage === 'installing'
    ) {
      return this.getState()
    }

    if (this.checkingPromise) return this.checkingPromise

    const isSilent = !manual
    const wasDownloaded = this.state.stage === 'downloaded'
    this.activeCheckIsSilent = isSilent

    this.checkingPromise = (async () => {
      if (!isSilent && !wasDownloaded) {
        this.updateState({
          stage: 'checking',
          error: undefined,
          progressPercent: undefined
        })
      }

      try {
        if (this.hasActiveMirrors()) {
          // Prefer configured mirrors first, then fall back to native updater or GitHub API
          try {
            return await this.checkViaGitHubApi()
          } catch (mirrorErr) {
            if (this.canUseNativeUpdater()) {
              try {
                const res = await autoUpdater.checkForUpdates()
                if (res) {
                  this.updateState({ source: 'GitHub 原站' })
                  return this.getState()
                }
              } catch {
                throw mirrorErr
              }
            }
            throw mirrorErr
          }
        }

        if (this.canUseNativeUpdater()) {
          try {
            const res = await autoUpdater.checkForUpdates()
            if (res) {
              this.updateState({ source: 'GitHub 原站' })
              return this.getState()
            }
          } catch (nativeErr) {
            if (isSilent || wasDownloaded) {
              this.recordCheckFailure()
              return this.getState()
            }
            // Fall through to GitHub Release API if latest.yml/updater config failed
            try {
              return await this.checkViaGitHubApi()
            } catch {
              throw nativeErr
            }
          }
        }

        return await this.checkViaGitHubApi()
      } catch (err) {
        this.recordCheckFailure()
        if (isSilent || wasDownloaded) {
          return this.getState()
        }
        const message = err instanceof Error ? err.message : String(err)
        return this.updateState({
          stage: 'error',
          error: message
        })
      } finally {
        this.activeCheckIsSilent = false
        this.checkingPromise = null
      }
    })()

    return this.checkingPromise
  }

  async downloadUpdate(): Promise<AppUpdateState> {
    if (this.downloadingPromise) return this.downloadingPromise

    const gen = ++this.downloadGeneration
    const promise = (async () => {
      if (this.state.mode === 'electron-updater' && this.canUseNativeUpdater()) {
        // If user enabled mirrors after an earlier electron-updater check, probe non-mutatingly first
        if (this.hasActiveMirrors()) {
          try {
            const ghState = await this.checkViaGitHubApi({ mutateState: false })
            if (gen !== this.downloadGeneration) {
              return this.getState()
            }
            const knownTarget = this.state.latestVersion
            const ghVersion = ghState.latestVersion
            const matchesOrNewer =
              Boolean(ghVersion && isValidSemver(ghVersion)) &&
              compareSemver(ghVersion!, app.getVersion()) > 0 &&
              (!knownTarget || compareSemver(ghVersion!, knownTarget) >= 0)
            if (matchesOrNewer && ghState.downloadUrl) {
              this.sha256SumsUrl = ghState._meta?.sha256SumsUrl ?? null
              this.expectedAssetName = ghState._meta?.expectedAssetName ?? null
              this.expectedSha256 = null
              this.updateState({
                latestVersion: ghState.latestVersion,
                releaseNotes: ghState.releaseNotes ?? this.state.releaseNotes,
                releaseUrl: ghState.releaseUrl ?? this.state.releaseUrl,
                downloadUrl: ghState.downloadUrl,
                mode: 'github-release',
                source: ghState.source,
                canInstallInApp: false
              })
              return await this.downloadViaFallbackUrl(ghState.downloadUrl, gen)
            }
          } catch {
            // Fall through to native electron-updater if mirror-first lookup fails
          }
        }
        const token = new CancellationToken()
        this.nativeCancellationToken = token
        this.nativeDownloadGeneration = gen
        this.updateState({
          stage: 'downloading',
          source: 'GitHub 原站',
          progressPercent: 0,
          error: undefined
        })
        try {
          await autoUpdater.downloadUpdate(token)
          return this.getState()
        } catch (err) {
          if (gen !== this.downloadGeneration || token.cancelled) {
            return this.getState()
          }
          const msg = err instanceof Error ? err.message : String(err)
          if (msg.toLowerCase().includes('cancelled') || msg.toLowerCase().includes('canceled')) {
            return this.updateState({
              stage: this.state.latestVersion ? 'available' : 'idle',
              progressPercent: undefined,
              error: undefined
            })
          }
          // Unsigned macOS Squirrel.Mac often rejects at download/verification time;
          // fall back seamlessly to direct GitHub asset download.
          if (process.platform === 'darwin') {
            if (this.nativeCancellationToken === token) {
              this.nativeCancellationToken = null
              this.nativeDownloadGeneration = -1
            }
            try {
              const ghState = await this.checkViaGitHubApi({ mutateState: false })
              if (gen !== this.downloadGeneration) {
                return this.getState()
              }
              const ghVersion = ghState.latestVersion
              if (
                ghVersion &&
                isValidSemver(ghVersion) &&
                compareSemver(ghVersion, app.getVersion()) > 0 &&
                ghState.downloadUrl
              ) {
                this.sha256SumsUrl = ghState._meta?.sha256SumsUrl ?? null
                this.expectedAssetName = ghState._meta?.expectedAssetName ?? null
                this.expectedSha256 = null
                this.updateState({
                  latestVersion: ghState.latestVersion,
                  releaseNotes: ghState.releaseNotes ?? this.state.releaseNotes,
                  releaseUrl: ghState.releaseUrl ?? this.state.releaseUrl,
                  downloadUrl: ghState.downloadUrl,
                  mode: 'github-release',
                  source: ghState.source,
                  canInstallInApp: false
                })
                return await this.downloadViaFallbackUrl(ghState.downloadUrl, gen)
              }
            } catch {
              // ignore fallback check failure and surface original error
            }
          }
          if (gen !== this.downloadGeneration) {
            return this.getState()
          }
          return this.updateState({
            stage: 'error',
            error: msg,
            progressPercent: undefined
          })
        } finally {
          if (this.nativeCancellationToken === token) {
            this.nativeCancellationToken = null
            this.nativeDownloadGeneration = -1
          }
        }
      }

      if (this.state.downloadUrl) {
        return await this.downloadViaFallbackUrl(this.state.downloadUrl, gen)
      }

      if (this.state.releaseUrl && isTrustedReleaseDownloadUrl(this.state.releaseUrl)) {
        await shell.openExternal(this.state.releaseUrl)
        return this.getState()
      }

      return this.updateState({
        stage: 'error',
        error: '没有可用的更新下载地址，请先检查更新'
      })
    })().finally(() => {
      if (this.downloadGeneration === gen && this.downloadingPromise === promise) {
        this.downloadingPromise = null
      }
    })

    this.downloadingPromise = promise
    return promise
  }

  private async resolveExpectedSha256(
    assetFileName: string,
    signal: AbortSignal
  ): Promise<string> {
    if (this.expectedSha256) return this.expectedSha256
    if (!this.sha256SumsUrl || !isTrustedReleaseDownloadUrl(this.sha256SumsUrl)) {
      throw new Error('未找到发布版本的 SHA256SUMS.txt 校验文件，出于安全考虑已中止下载，请前往 GitHub 发布页手动核验')
    }
    // Always fetch SHA256SUMS.txt strictly from trusted GitHub official origin (never via mirrors)
    const { response } = await fetchTrustedWithRedirects(this.sha256SumsUrl, {
      signal: combineAbortSignals(signal, SHA256_FETCH_TIMEOUT_MS),
      officialOnly: true,
      accept: 'text/plain',
      userAgent: `ChatOne/${app.getVersion()}`
    })
    if (!response.ok) {
      await response.body?.cancel().catch(() => {})
      throw new Error(`从 GitHub 原站下载 SHA256SUMS.txt 校验文件失败: HTTP ${response.status}`)
    }
    const sumsText = await readResponseTextCapped(response, MAX_METADATA_BYTES, 'SHA256SUMS.txt')
    const sums = parseSha256Sums(sumsText)
    const matched = pickMatchingAssetHash(sums, assetFileName)
    if (!matched) {
      throw new Error(`SHA256SUMS.txt 中未找到 ${assetFileName} 的校验哈希，已中止下载，请前往 GitHub 发布页手动核验`)
    }
    this.expectedSha256 = matched
    return matched
  }

  private async downloadViaFallbackUrl(
    downloadUrl: string,
    gen: number
  ): Promise<AppUpdateState> {
    let parsed: URL
    try {
      parsed = new URL(downloadUrl.trim())
    } catch {
      return this.updateState({ stage: 'error', error: '更新下载地址无效' })
    }
    if (!isTrustedReleaseDownloadUrl(parsed.toString())) {
      return this.updateState({ stage: 'error', error: '出于安全限制，仅允许从受信 GitHub HTTPS 域名下载更新' })
    }

    const ctrl = new AbortController()
    this.fallbackAbortCtrl = ctrl
    this.fallbackDownloadedPath = null

    const downloadsDir = app.getPath('downloads')
    if (!existsSync(downloadsDir)) {
      mkdirSync(downloadsDir, { recursive: true })
    }
    const fallbackName = `ChatOne-${this.state.latestVersion || 'update'}`
    const safeName = safeDecodeFileName(parsed, fallbackName)
    const expectedLookupName = this.expectedAssetName || safeName
    const destPath = join(downloadsDir, safeName)
    const tmpPath = `${destPath}.${gen}.download`

    const activeMirrors = this.mirrorEnabled ? this.mirrorUrls : []
    const downloadCandidates = buildAssetDownloadCandidates(
      parsed.toString(),
      activeMirrors,
      this.mirrorEnabled,
      false
    )

    this.updateState({
      stage: 'downloading',
      progressPercent: 0,
      error: undefined
    })

    try {
      const expectedHash = await this.resolveExpectedSha256(expectedLookupName, ctrl.signal)
      if (gen !== this.downloadGeneration || ctrl.signal.aborted) {
        return this.getState()
      }

      let lastErr: unknown = null
      for (const candidate of downloadCandidates) {
        if (gen !== this.downloadGeneration || ctrl.signal.aborted) {
          return this.getState()
        }
        await unlink(tmpPath).catch(() => {})
        this.updateState({
          stage: 'downloading',
          source: candidate.source,
          progressPercent: 0,
          error: undefined
        })
        const candidateCtrl = new AbortController()
        const onParentAbort = () => candidateCtrl.abort(ctrl.signal.reason)
        ctrl.signal.addEventListener('abort', onParentAbort, { once: true })
        let timeoutTimer: NodeJS.Timeout | undefined
        const resetTimer = (ms: number, reason: string) => {
          if (timeoutTimer) clearTimeout(timeoutTimer)
          timeoutTimer = setTimeout(() => {
            candidateCtrl.abort(new Error(reason))
          }, ms)
        }
        try {
          const connectMs = candidate.isMirror
            ? MIRROR_CONNECT_TIMEOUT_MS
            : OFFICIAL_CONNECT_TIMEOUT_MS
          resetTimer(connectMs, `连接下载源超时 (${candidate.source})`)
          const { response: res } = await fetchTrustedWithRedirects(candidate.url, {
            signal: candidateCtrl.signal,
            mirrorPrefixes: activeMirrors,
            userAgent: `ChatOne/${app.getVersion()}`
          })
          if (!res.ok || !res.body) {
            await res.body?.cancel().catch(() => {})
            throw new Error(`下载更新失败 (${candidate.source}): HTTP ${res.status}`)
          }
          const totalBytes = Number(res.headers.get('content-length') || 0)
          if (Number.isFinite(totalBytes) && totalBytes > MAX_INSTALLER_DOWNLOAD_BYTES) {
            await res.body.cancel().catch(() => {})
            throw new Error(`安装包体积超过安全上限 (500MB): ${candidate.source}`)
          }

          let receivedBytes = 0
          let lastPct = -1
          const hasher = createHash('sha256')
          resetTimer(DOWNLOAD_IDLE_TIMEOUT_MS, `下载空闲超时 (${candidate.source})`)

          const nodeStream = Readable.fromWeb(res.body as unknown as import('node:stream/web').ReadableStream)
          nodeStream.on('data', (chunk: Buffer) => {
            if (gen !== this.downloadGeneration) return
            resetTimer(DOWNLOAD_IDLE_TIMEOUT_MS, `下载空闲超时 (${candidate.source})`)
            receivedBytes += chunk.byteLength
            if (receivedBytes > MAX_INSTALLER_DOWNLOAD_BYTES) {
              candidateCtrl.abort(new Error(`安装包体积超过安全上限 (500MB): ${candidate.source}`))
              nodeStream.destroy(new Error(`安装包体积超过安全上限 (500MB): ${candidate.source}`))
              return
            }
            hasher.update(chunk)
            if (totalBytes > 0) {
              const pct = Math.max(0, Math.min(99, Math.round((receivedBytes / totalBytes) * 100)))
              if (pct !== lastPct) {
                lastPct = pct
                this.updateState({ stage: 'downloading', progressPercent: pct })
              }
            }
          })

          await pipeline(nodeStream, createWriteStream(tmpPath), { signal: candidateCtrl.signal })
          if (timeoutTimer) clearTimeout(timeoutTimer)
          if (gen !== this.downloadGeneration || ctrl.signal.aborted) {
            await unlink(tmpPath).catch(() => {})
            return this.getState()
          }

          const actualHash = hasher.digest('hex').toLowerCase()
          if (actualHash !== expectedHash.toLowerCase()) {
            throw new Error(`更新包 SHA-256 校验失败 (${candidate.source})`)
          }

          await renameWithWindowsRetry(tmpPath, destPath)
          this.fallbackDownloadedPath = destPath

          return this.updateState({
            stage: 'downloaded',
            source: candidate.source,
            progressPercent: 100,
            error: undefined
          })
        } catch (candidateErr) {
          await unlink(tmpPath).catch(() => {})
          if (gen !== this.downloadGeneration || ctrl.signal.aborted) {
            return this.getState()
          }
          lastErr = candidateErr
        } finally {
          if (timeoutTimer) clearTimeout(timeoutTimer)
          ctrl.signal.removeEventListener('abort', onParentAbort)
        }
      }

      throw lastErr instanceof Error
        ? lastErr
        : new Error('所有更新下载源均失败，请检查网络或前往 GitHub 发布页手动下载')
    } catch (err) {
      await unlink(tmpPath).catch(() => {})
      if (gen !== this.downloadGeneration || ctrl.signal.aborted) {
        return this.getState()
      }
      return this.updateState({
        stage: 'error',
        error: err instanceof Error ? err.message : String(err),
        progressPercent: undefined
      })
    } finally {
      if (this.fallbackAbortCtrl === ctrl) {
        this.fallbackAbortCtrl = null
      }
    }
  }

  async cancelDownload(): Promise<void> {
    this.downloadGeneration++
    this.downloadingPromise = null
    if (this.nativeCancellationToken) {
      this.nativeCancellationToken.cancel()
      this.nativeCancellationToken = null
      this.nativeDownloadGeneration = -1
    }
    if (this.fallbackAbortCtrl) {
      this.fallbackAbortCtrl.abort()
      this.fallbackAbortCtrl = null
    }
    this.updateState({
      stage: this.state.latestVersion ? 'available' : 'idle',
      progressPercent: undefined,
      error: undefined
    })
  }

  async installUpdate(): Promise<{ ok: boolean; error?: string }> {
    if (this.state.stage !== 'downloaded') {
      return { ok: false, error: '尚未完成更新包下载' }
    }

    if (this.state.mode === 'electron-updater' && this.canUseNativeUpdater()) {
      this.updateState({ stage: 'installing', error: undefined })
      if (this.onPrepareQuitForInstall) {
        try {
          await this.onPrepareQuitForInstall()
        } catch {
          // ignore cleanup failure before quitAndInstall
        }
      }
      setImmediate(() => {
        try {
          autoUpdater.quitAndInstall(false, true)
        } catch (err) {
          this.onResetQuitForFailedInstall?.()
          this.updateState({
            stage: 'downloaded',
            error: err instanceof Error ? err.message : String(err)
          })
        }
      })
      return { ok: true }
    }

    if (this.fallbackDownloadedPath && existsSync(this.fallbackDownloadedPath)) {
      const targetPath = this.fallbackDownloadedPath
      if (!this.expectedSha256) {
        this.fallbackDownloadedPath = null
        this.updateState({
          stage: 'error',
          error: '缺少预期的 SHA-256 校验值，已拒绝执行安装包，请重新下载'
        })
        return { ok: false, error: '缺少预期的 SHA-256 校验值，已拒绝执行安装包' }
      }
      let actualHash: string
      try {
        actualHash = await computeFileSha256(targetPath)
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        this.updateState({ stage: 'error', error: `校验安装包失败: ${msg}` })
        return { ok: false, error: `校验安装包失败: ${msg}` }
      }
      if (actualHash !== this.expectedSha256.toLowerCase()) {
        await unlink(targetPath).catch(() => {})
        this.fallbackDownloadedPath = null
        const msg = '安装包 SHA-256 复核失败（文件可能已被修改或损坏），已拒绝运行'
        this.updateState({ stage: 'error', error: msg })
        return { ok: false, error: msg }
      }

      const isWinNsis = process.platform === 'win32' && !isPortableWindows()
      this.updateState({ stage: 'installing', error: undefined })
      if (isWinNsis) {
        this.onBeforeQuitForInstall?.()
        if (this.onPrepareQuitForInstall) {
          try {
            await this.onPrepareQuitForInstall()
          } catch {
            // ignore cleanup failure before launching NSIS installer
          }
        }
      }
      const openErr = await shell.openPath(targetPath)
      if (openErr) {
        if (isWinNsis) {
          this.onResetQuitForFailedInstall?.()
        }
        shell.showItemInFolder(targetPath)
        this.updateState({ stage: 'downloaded', error: openErr })
        return { ok: false, error: openErr }
      }
      if (isWinNsis) {
        setTimeout(() => {
          app.quit()
        }, 400)
        return { ok: true }
      }
      if (isPortableWindows()) {
        shell.showItemInFolder(targetPath)
      }
      this.updateState({ stage: 'downloaded', error: undefined })
      return { ok: true }
    }

    if (this.state.downloadUrl && isTrustedReleaseDownloadUrl(this.state.downloadUrl)) {
      await shell.openExternal(this.state.downloadUrl)
      return { ok: true }
    }
    if (this.state.releaseUrl && isTrustedReleaseDownloadUrl(this.state.releaseUrl)) {
      await shell.openExternal(this.state.releaseUrl)
      return { ok: true }
    }

    return { ok: false, error: '未找到已下载的安装包' }
  }
}
