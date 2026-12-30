import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { deflateSync } from 'node:zlib'
import {
  app,
  BrowserWindow,
  globalShortcut,
  Menu,
  nativeImage,
  nativeTheme,
  powerMonitor,
  screen,
  session,
  shell,
  Tray
} from 'electron'
import { electronApp, is, optimizer } from '@electron-toolkit/utils'
import { EnvHttpProxyAgent, ProxyAgent, setGlobalDispatcher } from 'undici'
import { getPatcher as getWebdavPatcher } from 'webdav'
import { IPC_CHANNELS } from '@shared/ipc-contract'
import type { AppSettings } from '@shared/types'
import { UPDATE_CHECK_POLL_MS } from '@shared/updater'
import {
  isAllowedExternalUrl,
  isAllowedRendererNavigation,
  registerIpcHandlers
} from './ipc'
import { StreamEngine } from './llm/streamEngine'
import { MCPManager } from './mcp/mcpManager'
import { LocalStore } from './storage/store'
import { AppUpdaterManager, matchesProxyAuthTarget, type ProxyAuthConfig } from './updater'

const ALLOWED_PROXY_PROTOCOLS = new Set(['http:', 'https:', 'socks:', 'socks5:', 'socks5h:'])
const ALLOWED_PERMISSIONS = new Set(['clipboard-read', 'clipboard-sanitized-write', 'notifications'])

let mainWindow: BrowserWindow | null = null
let tray: Tray | null = null
let isQuitting = false
let quitCleanupStarted = false
let store: LocalStore | null = null
let mcpManager: MCPManager | null = null
let updaterManager: AppUpdaterManager | null = null
let cancelApprovalsHook: (() => void) | null = null
let autoUpdateStartupTimer: NodeJS.Timeout | null = null
let autoUpdatePollTimer: NodeJS.Timeout | null = null
let lastAutoUpdateAttemptAt = 0
let lastShortcutError: string | undefined
let lastProxySignature: string | null = null
let lastRegisteredShortcut: string | null = null
let lastProxyError: string | undefined
let proxyAuthCredentials: ProxyAuthConfig | null = null
let activeProxyAgent: ProxyAgent | null = null
let webdavFetchPatched = false

function patchWebdavFetch(): void {
  if (webdavFetchPatched) return
  try {
    getWebdavPatcher().patch('fetch', (...args: unknown[]) => {
      const url = String(args[0] ?? '')
      const init = args[1] as Record<string, unknown> | undefined
      const nextInit = init ? { ...init } : {}
      delete nextInit.agent
      return globalThis.fetch(url, nextInit as RequestInit)
    })
    webdavFetchPatched = true
  } catch {
    // ignore patch failure
  }
}

function crc32(buf: Buffer): number {
  let c = 0xffffffff
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i]
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    }
  }
  return (c ^ 0xffffffff) >>> 0
}

function makePngChunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4)
  len.writeUInt32BE(data.length, 0)
  const typeBuf = Buffer.from(type, 'ascii')
  const crcInput = Buffer.concat([typeBuf, data])
  const crcBuf = Buffer.alloc(4)
  crcBuf.writeUInt32BE(crc32(crcInput), 0)
  return Buffer.concat([len, typeBuf, data, crcBuf])
}

function createFallbackPngIcon(size = 64): Electron.NativeImage {
  const raw = Buffer.alloc(size * (1 + size * 4))
  const rCorner = Math.round(size * 0.22)
  for (let y = 0; y < size; y++) {
    const rowStart = y * (1 + size * 4)
    raw[rowStart] = 0
    for (let x = 0; x < size; x++) {
      const px = rowStart + 1 + x * 4
      const dx = Math.max(0, Math.abs(x - (size - 1) / 2) - (size / 2 - rCorner))
      const dy = Math.max(0, Math.abs(y - (size - 1) / 2) - (size / 2 - rCorner))
      if (dx * dx + dy * dy > rCorner * rCorner) continue

      const nx = x / size
      const ny = y / size
      const inBubbleBody = nx >= 0.25 && nx <= 0.74 && ny >= 0.28 && ny <= 0.61
      const inTail = nx >= 0.34 && nx <= 0.46 && ny >= 0.61 && ny <= 0.74 && nx - 0.34 <= 0.74 - ny
      const inAmberDot = (nx - 0.75) ** 2 + (ny - 0.22) ** 2 <= 0.008
      if (inAmberDot) {
        raw[px] = 245
        raw[px + 1] = 158
        raw[px + 2] = 11
        raw[px + 3] = 255
      } else if (inBubbleBody || inTail) {
        raw[px] = 255
        raw[px + 1] = 255
        raw[px + 2] = 255
        raw[px + 3] = 255
      } else {
        const t = (nx + ny) / 2
        raw[px] = Math.round(15 - t * 2)
        raw[px + 1] = Math.round(118 + t * 30)
        raw[px + 2] = Math.round(110 + t * 26)
        raw[px + 3] = 255
      }
    }
  }

  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(size, 0)
  ihdr.writeUInt32BE(size, 4)
  ihdr[8] = 8
  ihdr[9] = 6
  const png = Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    makePngChunk('IHDR', ihdr),
    makePngChunk('IDAT', deflateSync(raw)),
    makePngChunk('IEND', Buffer.alloc(0))
  ])
  return nativeImage.createFromBuffer(png)
}

function loadBrandWindowIcon(): Electron.NativeImage {
  const candidates = [
    join(process.resourcesPath ?? '', 'app.asar.unpacked', 'resources', 'icon.png'),
    join(app.getAppPath(), 'resources', 'icon.png'),
    join(__dirname, '../../resources/icon.png'),
    join(process.resourcesPath ?? '', 'resources', 'icon.png')
  ]
  for (const p of candidates) {
    if (!p || !existsSync(p)) continue
    try {
      const img = nativeImage.createFromPath(p)
      if (!img.isEmpty()) return img
    } catch {
      // try next candidate
    }
  }
  return createFallbackPngIcon(64)
}

let cachedWindowIcon: Electron.NativeImage | null = null
function getWindowIcon(): Electron.NativeImage {
  if (!cachedWindowIcon) {
    cachedWindowIcon = loadBrandWindowIcon()
  }
  return cachedWindowIcon
}

function showOrCreateMainWindow(): void {
  if (!mainWindow || mainWindow.isDestroyed()) {
    createWindow()
    return
  }
  if (mainWindow.isMinimized()) {
    mainWindow.restore()
  }
  mainWindow.show()
  mainWindow.focus()
}

const DARK_THEME_PACKS = new Set(['cyber', 'fantasy', 'noir'])
const LIGHT_THEME_PACKS = new Set(['gufeng'])

interface WindowBoundsState {
  width: number
  height: number
  x?: number
  y?: number
  maximized?: boolean
}

function getEffectiveDark(settings?: AppSettings | null): boolean {
  const packId = settings?.themePackId
  if (packId && DARK_THEME_PACKS.has(packId)) return true
  if (packId && LIGHT_THEME_PACKS.has(packId)) return false
  const userTheme = settings?.theme ?? 'system'
  return userTheme === 'dark' || (userTheme === 'system' && nativeTheme.shouldUseDarkColors)
}

function getThemeBgColor(settings?: AppSettings | null): string {
  const packId = settings?.themePackId
  if (packId === 'gufeng') return '#f4ede0'
  if (packId === 'cyber') return '#070b14'
  if (packId === 'fantasy') return '#191410'
  if (packId === 'noir') return '#09090b'
  return getEffectiveDark(settings) ? '#0b0d11' : '#f6f4ef'
}

function loadWindowBounds(): WindowBoundsState {
  const primaryWorkArea = screen.getPrimaryDisplay().workArea
  const defaultWidth = Math.min(1360, Math.max(960, primaryWorkArea.width - 60))
  const defaultHeight = Math.min(880, Math.max(640, primaryWorkArea.height - 60))
  const defaults: WindowBoundsState = { width: defaultWidth, height: defaultHeight }

  try {
    const file = join(app.getPath('userData'), 'window-state.json')
    if (!existsSync(file)) return defaults
    const parsed = JSON.parse(readFileSync(file, 'utf8')) as Partial<WindowBoundsState>
    let width =
      typeof parsed.width === 'number' && parsed.width >= 960 && parsed.width <= 4000
        ? Math.round(parsed.width)
        : defaults.width
    let height =
      typeof parsed.height === 'number' && parsed.height >= 640 && parsed.height <= 3000
        ? Math.round(parsed.height)
        : defaults.height
    let x: number | undefined = typeof parsed.x === 'number' ? Math.round(parsed.x) : undefined
    let y: number | undefined = typeof parsed.y === 'number' ? Math.round(parsed.y) : undefined

    if (x !== undefined && y !== undefined) {
      const matched = screen.getAllDisplays().find((d) => {
        const b = d.workArea
        return x! + 120 > b.x && x! < b.x + b.width && y! + 60 > b.y && y! < b.y + b.height
      })
      if (!matched) {
        x = undefined
        y = undefined
      } else {
        const area = matched.workArea
        width = Math.min(width, Math.max(960, area.width))
        height = Math.min(height, Math.max(640, area.height))
        x = Math.max(area.x, Math.min(x, area.x + Math.max(0, area.width - 200)))
        y = Math.max(area.y, Math.min(y, area.y + Math.max(0, area.height - 80)))
      }
    } else {
      width = Math.min(width, Math.max(960, primaryWorkArea.width))
      height = Math.min(height, Math.max(640, primaryWorkArea.height))
    }

    return {
      width,
      height,
      x,
      y,
      maximized: Boolean(parsed.maximized)
    }
  } catch {
    return defaults
  }
}

let boundsSaveTimer: NodeJS.Timeout | null = null
function saveWindowBounds(win: BrowserWindow | null): void {
  if (boundsSaveTimer) {
    clearTimeout(boundsSaveTimer)
    boundsSaveTimer = null
  }
  if (!win || win.isDestroyed()) return
  try {
    const maximized = win.isMaximized()
    const bounds = maximized ? win.getNormalBounds() : win.getBounds()
    const file = join(app.getPath('userData'), 'window-state.json')
    writeFileSync(
      file,
      JSON.stringify({
        width: bounds.width,
        height: bounds.height,
        x: bounds.x,
        y: bounds.y,
        maximized
      }),
      'utf8'
    )
  } catch {
    // ignore window state write errors
  }
}

function scheduleSaveWindowBounds(win: BrowserWindow | null): void {
  if (boundsSaveTimer) clearTimeout(boundsSaveTimer)
  boundsSaveTimer = setTimeout(() => saveWindowBounds(win), 250)
}

function createWindow(): void {
  const settings = store?.getSettings()
  const isDark = getEffectiveDark(settings)
  const bgColor = getThemeBgColor(settings)
  const savedBounds = loadWindowBounds()
  const winIcon = getWindowIcon()

  mainWindow = new BrowserWindow({
    width: savedBounds.width,
    height: savedBounds.height,
    ...(savedBounds.x !== undefined && savedBounds.y !== undefined
      ? { x: savedBounds.x, y: savedBounds.y }
      : {}),
    minWidth: 960,
    minHeight: 640,
    show: false,
    autoHideMenuBar: true,
    backgroundColor: bgColor,
    icon: winIcon.isEmpty() ? undefined : winIcon,
    titleBarStyle:
      process.platform === 'darwin'
        ? 'hiddenInset'
        : process.platform === 'win32'
          ? 'hidden'
          : 'default',
    ...(process.platform === 'win32'
      ? {
          titleBarOverlay: {
            color: '#00000000',
            symbolColor: isDark ? '#e4e4e7' : '#27272a',
            height: 32
          }
        }
      : {}),
    title: 'ChatOne',
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false
    }
  })

  mainWindow.on('ready-to-show', () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      if (savedBounds.maximized) {
        mainWindow.maximize()
      }
      mainWindow.show()
    }
  })

  mainWindow.on('resize', () => scheduleSaveWindowBounds(mainWindow))
  mainWindow.on('move', () => scheduleSaveWindowBounds(mainWindow))
  mainWindow.on('maximize', () => scheduleSaveWindowBounds(mainWindow))
  mainWindow.on('unmaximize', () => scheduleSaveWindowBounds(mainWindow))

  mainWindow.on('close', (e) => {
    saveWindowBounds(mainWindow)
    const minimizeToTray = Boolean(store?.getSettings().minimizeToTray)
    if (!isQuitting && minimizeToTray && tray !== null && !tray.isDestroyed()) {
      e.preventDefault()
      mainWindow?.hide()
    }
  })

  mainWindow.on('closed', () => {
    cancelApprovalsHook?.()
    mainWindow = null
  })

  mainWindow.webContents.on('will-navigate', (event, navigationUrl) => {
    if (!isAllowedRendererNavigation(navigationUrl)) {
      event.preventDefault()
      if (isAllowedExternalUrl(navigationUrl)) {
        void shell.openExternal(navigationUrl.trim())
      }
    }
  })

  mainWindow.webContents.on('will-redirect', (event, redirectUrl) => {
    if (!isAllowedRendererNavigation(redirectUrl)) {
      event.preventDefault()
      if (isAllowedExternalUrl(redirectUrl)) {
        void shell.openExternal(redirectUrl.trim())
      }
    }
  })

  mainWindow.webContents.on('will-attach-webview', (event) => {
    event.preventDefault()
  })

  mainWindow.webContents.setWindowOpenHandler((details) => {
    if (isAllowedExternalUrl(details.url)) {
      void shell.openExternal(details.url.trim())
    }
    return { action: 'deny' }
  })

  if (is.dev && process.env['ELECTRON_RENDERER_URL']) {
    void mainWindow.loadURL(process.env['ELECTRON_RENDERER_URL'])
  } else {
    void mainWindow.loadFile(join(__dirname, '../renderer/index.html'))
  }
}

function setupTray(): void {
  const baseIcon = getWindowIcon()
  if (baseIcon.isEmpty()) return
  const trayIcon = baseIcon.resize({ width: 32, height: 32 })
  try {
    tray = new Tray(trayIcon)
    tray.setToolTip('ChatOne AI Workspace')
    const menu = Menu.buildFromTemplate([
      {
        label: '显示 ChatOne',
        click: () => showOrCreateMainWindow()
      },
      { type: 'separator' },
      {
        label: '退出',
        click: () => {
          isQuitting = true
          app.quit()
        }
      }
    ])
    tray.setContextMenu(menu)
    tray.on('double-click', () => showOrCreateMainWindow())
    if (process.platform === 'win32') {
      tray.on('click', () => showOrCreateMainWindow())
    }
  } catch {
    tray = null
  }
}

function syncWindowThemeAppearance(settings?: AppSettings | null): void {
  if (!mainWindow || mainWindow.isDestroyed()) return
  const isDark = getEffectiveDark(settings)
  const bgColor = getThemeBgColor(settings)
  try {
    mainWindow.setBackgroundColor(bgColor)
    if (process.platform === 'win32' && typeof mainWindow.setTitleBarOverlay === 'function') {
      mainWindow.setTitleBarOverlay({
        color: '#00000000',
        symbolColor: isDark ? '#e4e4e7' : '#27272a',
        height: 32
      })
    }
  } catch {
    // ignore overlay errors on unsupported environments
  }
}

function getDefaultProxyPort(protocol: string): number {
  if (protocol === 'https:') return 443
  if (protocol === 'socks:' || protocol === 'socks5:') return 1080
  return 80
}

function replaceGlobalDispatcher(next: ProxyAgent | EnvHttpProxyAgent): void {
  const prev = activeProxyAgent
  activeProxyAgent = next instanceof ProxyAgent ? next : null
  setGlobalDispatcher(next)
  if (prev) {
    void prev.close().catch(() => {})
  }
}

function normalizeProxyInput(rawInput: string): {
  undiciUri: string
  chromiumRule: string
  auth: ProxyAuthConfig | null
} {
  const trimmed = rawInput.trim()
  const withScheme = /^[a-zA-Z][a-zA-Z\d+.-]*:\/\//.test(trimmed) ? trimmed : `http://${trimmed}`
  const parsed = new URL(withScheme)
  if (!ALLOWED_PROXY_PROTOCOLS.has(parsed.protocol)) {
    throw new Error(`不支持的代理协议: ${parsed.protocol}`)
  }
  if (parsed.protocol === 'socks5h:') {
    parsed.protocol = 'socks5:'
  }
  if (!parsed.hostname) {
    throw new Error('代理地址缺少主机名')
  }
  const port = parsed.port ? Number(parsed.port) : getDefaultProxyPort(parsed.protocol)
  const auth: ProxyAuthConfig | null =
    parsed.username || parsed.password
      ? {
          host: parsed.hostname,
          port: Number.isFinite(port) && port > 0 ? port : 0,
          username: decodeURIComponent(parsed.username),
          password: decodeURIComponent(parsed.password)
        }
      : null
  const undiciUri = parsed.toString()

  const chromiumScheme = parsed.protocol === 'socks:' ? 'socks5:' : parsed.protocol
  const chromiumRule = `${chromiumScheme}//${parsed.host}`
  return { undiciUri, chromiumRule, auth }
}

function clearAutoUpdateTimers(): void {
  if (autoUpdateStartupTimer) {
    clearTimeout(autoUpdateStartupTimer)
    autoUpdateStartupTimer = null
  }
  if (autoUpdatePollTimer) {
    clearInterval(autoUpdatePollTimer)
    autoUpdatePollTimer = null
  }
}

function maybeAutoCheckUpdates(): void {
  if (!store || !updaterManager) return
  if (store.getSettings().autoCheckUpdates === false) return
  const st = updaterManager.getState()
  if (
    st.stage === 'checking' ||
    st.stage === 'available' ||
    st.stage === 'downloading' ||
    st.stage === 'downloaded' ||
    st.stage === 'installing'
  ) {
    return
  }
  const now = Date.now()
  const nextAllowed = updaterManager.getNextAllowedAutoCheckAt()
  if (nextAllowed > 0 && now < nextAllowed) return
  if (lastAutoUpdateAttemptAt > 0 && now - lastAutoUpdateAttemptAt < 10_000) return
  lastAutoUpdateAttemptAt = now
  void updaterManager.checkForUpdates(false)
}

function syncAutoUpdateScheduler(settings: AppSettings): void {
  if (settings.autoCheckUpdates === false) {
    clearAutoUpdateTimers()
    return
  }
  if (!autoUpdatePollTimer) {
    autoUpdatePollTimer = setInterval(() => {
      maybeAutoCheckUpdates()
    }, UPDATE_CHECK_POLL_MS)
  }
  const st = updaterManager?.getState()
  const busyOrFound =
    st?.stage === 'checking' ||
    st?.stage === 'available' ||
    st?.stage === 'downloading' ||
    st?.stage === 'downloaded' ||
    st?.stage === 'installing'
  const nextAllowed = updaterManager?.getNextAllowedAutoCheckAt() ?? 0
  if (!busyOrFound && !autoUpdateStartupTimer && Date.now() >= nextAllowed) {
    autoUpdateStartupTimer = setTimeout(() => {
      autoUpdateStartupTimer = null
      maybeAutoCheckUpdates()
    }, 6000)
  }
}

function applyRuntimeSettings(settings: AppSettings): void {
  // 0. Sync window background & Windows titleBarOverlay symbol colors with effective theme
  syncWindowThemeAppearance(settings)

  // 1. Apply proxy settings only when changed (avoid tearing down in-flight ProxyAgent on unrelated saves)
  const rawProxy = settings.proxyUrl?.trim() || ''
  if (rawProxy !== lastProxySignature) {
    lastProxySignature = rawProxy
    if (rawProxy) {
      try {
        const { undiciUri, chromiumRule, auth } = normalizeProxyInput(rawProxy)
        lastProxyError = undefined
        proxyAuthCredentials = auth
        updaterManager?.setProxyAuth(auth)
        replaceGlobalDispatcher(new ProxyAgent(undiciUri))
        const proxyCfg = { proxyRules: chromiumRule }
        void session.defaultSession.setProxy(proxyCfg).catch(() => {})
        void updaterManager?.syncProxySettings(proxyCfg)
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        lastProxyError = `代理配置无效，已回退系统直连: ${msg}`
        console.warn('[ChatOne] Invalid proxyUrl, falling back to system proxy:', msg)
        proxyAuthCredentials = null
        updaterManager?.setProxyAuth(null)
        replaceGlobalDispatcher(new EnvHttpProxyAgent())
        const sysCfg = { mode: 'system' as const }
        void session.defaultSession.setProxy(sysCfg).catch(() => {})
        void updaterManager?.syncProxySettings(sysCfg)
      }
    } else {
      lastProxyError = undefined
      proxyAuthCredentials = null
      updaterManager?.setProxyAuth(null)
      replaceGlobalDispatcher(new EnvHttpProxyAgent())
      const sysCfg = { mode: 'system' as const }
      void session.defaultSession.setProxy(sysCfg).catch(() => {})
      void updaterManager?.syncProxySettings(sysCfg)
    }
  }

  // 2. Re-register global shortcut only when changed and track conflicts cleanly
  const shortcut = settings.globalShortcut?.trim() || 'CommandOrControl+Shift+Space'
  if (shortcut !== lastRegisteredShortcut) {
    globalShortcut.unregisterAll()
    lastRegisteredShortcut = shortcut
    try {
      const ok = globalShortcut.register(shortcut, () => {
        if (!mainWindow || mainWindow.isDestroyed()) {
          createWindow()
          return
        }
        if (mainWindow.isVisible() && mainWindow.isFocused()) {
          mainWindow.hide()
        } else {
          showOrCreateMainWindow()
        }
      })
      lastShortcutError = ok ? undefined : `快捷键 "${shortcut}" 注册失败（可能已被其他程序占用）`
    } catch (err) {
      lastShortcutError = err instanceof Error ? `快捷键无效: ${err.message}` : '快捷键格式无效'
    }
  }
  void lastProxyError

  // 3. Keep daily auto-update scheduler & mirror preferences synced
  updaterManager?.setMirrorConfig({
    enabled: settings.updateMirrorEnabled !== false,
    urls: settings.updateMirrorUrls ?? []
  })
  syncAutoUpdateScheduler(settings)
}

const gotSingleInstanceLock = app.requestSingleInstanceLock()
if (!gotSingleInstanceLock) {
  app.quit()
} else {
  app.on('second-instance', () => {
    showOrCreateMainWindow()
  })

  app.on('login', (event, _webContents, _request, authInfo, callback) => {
    if (
      authInfo.isProxy &&
      proxyAuthCredentials &&
      matchesProxyAuthTarget(authInfo.host, authInfo.port, proxyAuthCredentials)
    ) {
      event.preventDefault()
      callback(proxyAuthCredentials.username, proxyAuthCredentials.password)
    }
  })

  async function runQuitCleanup(timeoutMs = 2500): Promise<void> {
    if (quitCleanupStarted) return
    quitCleanupStarted = true
    isQuitting = true
    clearAutoUpdateTimers()
    saveWindowBounds(mainWindow)
    globalShortcut.unregisterAll()
    const cleanupTasks: Array<Promise<unknown>> = []
    if (store) cleanupTasks.push(store.flushPendingWrites())
    if (mcpManager) cleanupTasks.push(mcpManager.disconnectAll())
    await Promise.race([
      Promise.allSettled(cleanupTasks),
      new Promise<void>((resolve) => setTimeout(resolve, timeoutMs))
    ])
  }

  function resetQuitCleanupForFailedUpdate(): void {
    quitCleanupStarted = false
    isQuitting = false
    lastRegisteredShortcut = null
    const currentSettings = store?.getSettings()
    if (currentSettings) {
      applyRuntimeSettings(currentSettings)
    }
  }

  app.whenReady().then(() => {
    electronApp.setAppUserModelId('com.chatone.desktop')
    patchWebdavFetch()

    session.defaultSession.setPermissionRequestHandler((webContents, permission, callback, details) => {
      const reqUrl = details?.requestingUrl || webContents?.getURL() || ''
      const trustedOrigin = isAllowedRendererNavigation(reqUrl)
      callback(trustedOrigin && ALLOWED_PERMISSIONS.has(permission))
    })

    store = new LocalStore()
    mcpManager = new MCPManager()
    const streamEngine = new StreamEngine()
    updaterManager = new AppUpdaterManager({
      onBeforeQuitForInstall: () => {
        isQuitting = true
      },
      onPrepareQuitForInstall: () => runQuitCleanup(1800),
      onResetQuitForFailedInstall: resetQuitCleanupForFailedUpdate,
      onStateChange: (updateState) => {
        if (mainWindow && !mainWindow.isDestroyed() && !mainWindow.webContents.isDestroyed()) {
          mainWindow.webContents.send(IPC_CHANNELS.UPDATE_EVENT, updateState)
        }
      }
    })

    app.on('browser-window-created', (_, window) => {
      optimizer.watchWindowShortcuts(window)
    })

    nativeTheme.on('updated', () => {
      const current = store?.getSettings()
      if ((current?.theme ?? 'system') === 'system') {
        syncWindowThemeAppearance(current)
      }
    })

    const ipcHooks = registerIpcHandlers({
      mainWindowGetter: () => mainWindow,
      store,
      mcpManager,
      streamEngine,
      updaterManager,
      shortcutErrorGetter: () => lastShortcutError,
      onSettingsApplied: applyRuntimeSettings
    })
    cancelApprovalsHook = ipcHooks.cancelApprovalsForWindow

    createWindow()
    setupTray()
    const initialSettings = store.getSettings()
    applyRuntimeSettings(initialSettings)

    const servers = store.getMCPServers()
    setTimeout(() => {
      for (const server of servers) {
        if (server.enabled) {
          try {
            void mcpManager?.connectServer(server).catch((err) => {
              console.warn(
                `[MCP] Auto-connect failed for "${server.name}":`,
                err instanceof Error ? err.message : err
              )
            })
          } catch (err) {
            console.warn(
              `[MCP] Auto-connect threw for "${server.name}":`,
              err instanceof Error ? err.message : err
            )
          }
        }
      }
    }, 300)

    powerMonitor.on('resume', () => {
      maybeAutoCheckUpdates()
    })

    app.on('activate', () => {
      showOrCreateMainWindow()
      maybeAutoCheckUpdates()
    })
  })

  app.on('before-quit', (e) => {
    isQuitting = true
    clearAutoUpdateTimers()
    saveWindowBounds(mainWindow)
    globalShortcut.unregisterAll()
    if (!quitCleanupStarted) {
      e.preventDefault()
      void runQuitCleanup(2500).finally(() => {
        app.quit()
      })
    }
  })

  app.on('window-all-closed', () => {
    if (
      process.platform !== 'darwin' &&
      !(store?.getSettings().minimizeToTray && tray !== null && !tray.isDestroyed())
    ) {
      app.quit()
    }
  })
}
