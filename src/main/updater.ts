import { createWriteStream, existsSync, mkdirSync } from 'node:fs'
import { unlink } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { app, autoUpdater as electronNativeAutoUpdater, session, shell } from 'electron'
import { autoUpdater, CancellationToken } from 'electron-updater'
import type { AppUpdateState } from '@shared/types'
import {
  compareSemver,
  GITHUB_LATEST_API,
  GITHUB_RELEASES_PAGE,
  stripReleaseNotes,
  type GitHubAsset,
  type GitHubReleaseResponse
} from '@shared/updater'

function isPortableWindows(): boolean {
  return (
    process.platform === 'win32' &&
    Boolean(process.env.PORTABLE_EXECUTABLE_FILE || process.env.PORTABLE_EXECUTABLE_DIR)
  )
}

function pickGithubAssetForPlatform(assets: GitHubAsset[]): GitHubAsset | undefined {
  const lowerMatch = (pred: (name: string) => boolean) =>
    assets.find((a) => pred(a.name.toLowerCase()))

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
    if (pkgType === 'deb') {
      return (
        lowerMatch((n) => n.endsWith('.deb')) ??
        lowerMatch((n) => n.endsWith('.appimage'))
      )
    }
    return (
      lowerMatch((n) => n.endsWith('.appimage')) ??
      lowerMatch((n) => n.endsWith('.deb'))
    )
  }

  return undefined
}

export class AppUpdaterManager {
  private state: AppUpdateState
  private listener?: (state: AppUpdateState) => void
  private onBeforeQuitForInstall?: () => void
  private nativeCancellationToken: CancellationToken | null = null
  private fallbackAbortCtrl: AbortController | null = null
  private fallbackDownloadedPath: string | null = null
  private checkingPromise: Promise<AppUpdateState> | null = null
  private downloadingPromise: Promise<AppUpdateState> | null = null

  constructor(opts?: {
    onStateChange?: (state: AppUpdateState) => void
    onBeforeQuitForInstall?: () => void
  }) {
    this.listener = opts?.onStateChange
    this.onBeforeQuitForInstall = opts?.onBeforeQuitForInstall
    this.state = {
      stage: 'idle',
      currentVersion: app.getVersion(),
      mode: this.canUseNativeUpdater() ? 'electron-updater' : 'github-release',
      canInstallInApp: this.canUseNativeUpdater()
    }
    this.configureNativeUpdater()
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

    autoUpdater.on('checking-for-update', () => {
      this.updateState({
        stage: 'checking',
        error: undefined,
        progressPercent: undefined,
        mode: 'electron-updater',
        canInstallInApp: true
      })
    })

    autoUpdater.on('update-available', (info) => {
      this.updateState({
        stage: 'available',
        latestVersion: info.version,
        releaseNotes: stripReleaseNotes(info.releaseNotes),
        releaseUrl: `${GITHUB_RELEASES_PAGE}/tag/v${info.version.replace(/^v/i, '')}`,
        mode: 'electron-updater',
        canInstallInApp: true,
        error: undefined,
        checkedAt: Date.now()
      })
    })

    autoUpdater.on('update-not-available', (info) => {
      this.updateState({
        stage: 'up-to-date',
        latestVersion: info.version,
        releaseNotes: stripReleaseNotes(info.releaseNotes),
        releaseUrl: GITHUB_RELEASES_PAGE,
        mode: 'electron-updater',
        canInstallInApp: true,
        error: undefined,
        checkedAt: Date.now()
      })
    })

    autoUpdater.on('download-progress', (prog) => {
      this.updateState({
        stage: 'downloading',
        progressPercent: Math.max(0, Math.min(100, Math.round(prog.percent ?? 0))),
        error: undefined
      })
    })

    autoUpdater.on('update-downloaded', (ev) => {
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
      this.updateState({
        stage: this.state.latestVersion ? 'available' : 'idle',
        progressPercent: undefined,
        error: undefined
      })
    })

    autoUpdater.on('error', (err) => {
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

  private async checkViaGitHubApi(): Promise<AppUpdateState> {
    const res = await fetch(GITHUB_LATEST_API, {
      headers: {
        Accept: 'application/vnd.github+json',
        'User-Agent': `ChatOne/${app.getVersion()}`
      },
      signal: AbortSignal.timeout(15000)
    })

    if (res.status === 404) {
      return this.updateState({
        stage: 'up-to-date',
        latestVersion: app.getVersion(),
        releaseUrl: GITHUB_RELEASES_PAGE,
        mode: 'github-release',
        canInstallInApp: false,
        error: undefined,
        checkedAt: Date.now()
      })
    }

    if (!res.ok) {
      throw new Error(`检查更新失败: GitHub API HTTP ${res.status}`)
    }

    const release = (await res.json()) as GitHubReleaseResponse
    const rawTag = (release.tag_name || release.name || '').trim()
    const latestVersion = rawTag.replace(/^v/i, '')
    if (!latestVersion) {
      return this.updateState({
        stage: 'up-to-date',
        latestVersion: app.getVersion(),
        releaseUrl: release.html_url || GITHUB_RELEASES_PAGE,
        mode: 'github-release',
        canInstallInApp: false,
        error: undefined,
        checkedAt: Date.now()
      })
    }

    const asset = pickGithubAssetForPlatform(release.assets ?? [])
    const hasNewer = compareSemver(latestVersion, app.getVersion()) > 0
    return this.updateState({
      stage: hasNewer ? 'available' : 'up-to-date',
      latestVersion,
      releaseNotes: stripReleaseNotes(release.body),
      releaseUrl: release.html_url || GITHUB_RELEASES_PAGE,
      downloadUrl: asset?.browser_download_url,
      mode: 'github-release',
      canInstallInApp: false,
      progressPercent: undefined,
      error: undefined,
      checkedAt: Date.now()
    })
  }

  async checkForUpdates(manual = true): Promise<AppUpdateState> {
    if (this.checkingPromise) return this.checkingPromise

    this.checkingPromise = (async () => {
      this.updateState({
        stage: 'checking',
        error: undefined,
        progressPercent: undefined
      })

      try {
        if (this.canUseNativeUpdater()) {
          try {
            const res = await autoUpdater.checkForUpdates()
            if (res) {
              return this.getState()
            }
          } catch (nativeErr) {
            if (!manual) {
              this.updateState({
                stage: 'error',
                error: nativeErr instanceof Error ? nativeErr.message : String(nativeErr)
              })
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
        const message = err instanceof Error ? err.message : String(err)
        return this.updateState({
          stage: 'error',
          error: message,
          checkedAt: Date.now()
        })
      } finally {
        this.checkingPromise = null
      }
    })()

    return this.checkingPromise
  }

  async downloadUpdate(): Promise<AppUpdateState> {
    if (this.downloadingPromise) return this.downloadingPromise

    this.downloadingPromise = (async () => {
      if (this.state.mode === 'electron-updater' && this.canUseNativeUpdater()) {
        this.nativeCancellationToken = new CancellationToken()
        this.updateState({
          stage: 'downloading',
          progressPercent: 0,
          error: undefined
        })
        try {
          await autoUpdater.downloadUpdate(this.nativeCancellationToken)
          return this.getState()
        } catch (err) {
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
            try {
              const ghState = await this.checkViaGitHubApi()
              if (ghState.downloadUrl) {
                return await this.downloadViaFallbackUrl(ghState.downloadUrl)
              }
            } catch {
              // ignore fallback check failure and surface original error
            }
          }
          return this.updateState({
            stage: 'error',
            error: msg,
            progressPercent: undefined
          })
        } finally {
          this.nativeCancellationToken = null
        }
      }

      if (this.state.downloadUrl) {
        return await this.downloadViaFallbackUrl(this.state.downloadUrl)
      }

      if (this.state.releaseUrl) {
        await shell.openExternal(this.state.releaseUrl)
        return this.getState()
      }

      return this.updateState({
        stage: 'error',
        error: '没有可用的更新下载地址，请先检查更新'
      })
    })().finally(() => {
      this.downloadingPromise = null
    })

    return this.downloadingPromise
  }

  private async downloadViaFallbackUrl(downloadUrl: string): Promise<AppUpdateState> {
    let parsed: URL
    try {
      parsed = new URL(downloadUrl)
    } catch {
      return this.updateState({ stage: 'error', error: '更新下载地址无效' })
    }
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      return this.updateState({ stage: 'error', error: '不支持的更新下载协议' })
    }

    const ctrl = new AbortController()
    this.fallbackAbortCtrl = ctrl
    this.fallbackDownloadedPath = null

    const downloadsDir = app.getPath('downloads')
    if (!existsSync(downloadsDir)) {
      mkdirSync(downloadsDir, { recursive: true })
    }
    const rawName = decodeURIComponent(basename(parsed.pathname) || `ChatOne-${this.state.latestVersion || 'update'}`)
    const safeName = rawName.replace(/[\\/:*?"<>|]/g, '_') || 'ChatOne-update'
    const destPath = join(downloadsDir, safeName)
    const tmpPath = `${destPath}.download`

    this.updateState({
      stage: 'downloading',
      progressPercent: 0,
      error: undefined
    })

    try {
      const res = await fetch(parsed.toString(), {
        headers: { 'User-Agent': `ChatOne/${app.getVersion()}` },
        signal: ctrl.signal
      })
      if (!res.ok || !res.body) {
        throw new Error(`下载更新失败: HTTP ${res.status}`)
      }
      const totalBytes = Number(res.headers.get('content-length') || 0)
      let receivedBytes = 0
      let lastPct = -1

      const nodeStream = Readable.fromWeb(res.body as unknown as import('node:stream/web').ReadableStream)
      nodeStream.on('data', (chunk: Buffer) => {
        receivedBytes += chunk.byteLength
        if (totalBytes > 0) {
          const pct = Math.max(0, Math.min(99, Math.round((receivedBytes / totalBytes) * 100)))
          if (pct !== lastPct) {
            lastPct = pct
            this.updateState({ stage: 'downloading', progressPercent: pct })
          }
        }
      })

      await pipeline(nodeStream, createWriteStream(tmpPath), { signal: ctrl.signal })
      const { renameSync } = await import('node:fs')
      renameSync(tmpPath, destPath)
      this.fallbackDownloadedPath = destPath

      return this.updateState({
        stage: 'downloaded',
        progressPercent: 100,
        error: undefined
      })
    } catch (err) {
      await unlink(tmpPath).catch(() => {})
      if (ctrl.signal.aborted) {
        return this.updateState({
          stage: this.state.latestVersion ? 'available' : 'idle',
          progressPercent: undefined,
          error: undefined
        })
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
    if (this.nativeCancellationToken) {
      this.nativeCancellationToken.cancel()
      this.nativeCancellationToken = null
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
      this.onBeforeQuitForInstall?.()
      this.updateState({ stage: 'installing', error: undefined })
      setImmediate(() => {
        autoUpdater.quitAndInstall(false, true)
      })
      return { ok: true }
    }

    if (this.fallbackDownloadedPath && existsSync(this.fallbackDownloadedPath)) {
      this.updateState({ stage: 'installing', error: undefined })
      const openErr = await shell.openPath(this.fallbackDownloadedPath)
      if (openErr) {
        shell.showItemInFolder(this.fallbackDownloadedPath)
        this.updateState({ stage: 'downloaded', error: openErr })
        return { ok: false, error: openErr }
      }
      return { ok: true }
    }

    if (this.state.downloadUrl || this.state.releaseUrl) {
      await shell.openExternal(this.state.downloadUrl || this.state.releaseUrl!)
      return { ok: true }
    }

    return { ok: false, error: '未找到已下载的安装包' }
  }
}
