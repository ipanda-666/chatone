import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { deflateSync } from 'node:zlib'
import { app, BrowserWindow, globalShortcut, Menu, nativeImage, nativeTheme, screen, session, shell, Tray } from 'electron'
import { electronApp, is, optimizer } from '@electron-toolkit/utils'
import { EnvHttpProxyAgent, ProxyAgent, setGlobalDispatcher } from 'undici'
import type { AppSettings } from '@shared/types'
import { isAllowedExternalUrl, registerIpcHandlers } from './ipc'
import { StreamEngine } from './llm/streamEngine'
import { MCPManager } from './mcp/mcpManager'
import { LocalStore } from './storage/store'

let mainWindow: BrowserWindow | null = null
let tray: Tray | null = null
let isQuitting = false
let mcpCleanedUp = false
let store: LocalStore | null = null
let mcpManager: MCPManager | null = null
let cancelApprovalsHook: (() => void) | null = null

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

function createBrandPngIcon(size = 32): Electron.NativeImage {
  // Pure-JS 32x32 RGBA PNG encoder (indigo rounded square with crisp white chat bubble)
  const raw = Buffer.alloc(size * (1 + size * 4))
  const rCorner = 7
  for (let y = 0; y < size; y++) {
    const rowStart = y * (1 + size * 4)
    raw[rowStart] = 0 // filter type 0
    for (let x = 0; x < size; x++) {
      const px = rowStart + 1 + x * 4
      // Rounded square SDF
      const dx = Math.max(0, Math.abs(x - (size - 1) / 2) - (size / 2 - rCorner))
      const dy = Math.max(0, Math.abs(y - (size - 1) / 2) - (size / 2 - rCorner))
      const insideSquare = dx * dx + dy * dy <= rCorner * rCorner

      if (!insideSquare) {
        raw[px] = 0
        raw[px + 1] = 0
        raw[px + 2] = 0
        raw[px + 3] = 0
        continue
      }

      // White chat bubble inside [7..24] x [8..20] + small tail + warm amber sparkle dot
      const inBubbleBody = x >= 8 && x <= 23 && y >= 9 && y <= 19
      const inTail = x >= 11 && x <= 14 && y >= 20 && y <= 23 && x - 11 <= 23 - y
      const inAmberDot = (x - 24) * (x - 24) + (y - 7) * (y - 7) <= 5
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
        // Diagonal teal -> emerald studio gradient (#0f766e -> #0d9488)
        const t = (x + y) / (2 * (size - 1))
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
  ihdr[8] = 8 // bit depth
  ihdr[9] = 6 // RGBA
  ihdr[10] = 0
  ihdr[11] = 0
  ihdr[12] = 0

  const idat = deflateSync(raw)
  const png = Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    makePngChunk('IHDR', ihdr),
    makePngChunk('IDAT', idat),
    makePngChunk('IEND', Buffer.alloc(0))
  ])
  return nativeImage.createFromBuffer(png)
}

const brandIcon = createBrandPngIcon(32)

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

function isAllowedRendererNavigation(targetUrl: string): boolean {
  if (is.dev && process.env['ELECTRON_RENDERER_URL']) {
    try {
      const target = new URL(targetUrl)
      const devOrigin = new URL(process.env['ELECTRON_RENDERER_URL'])
      return target.origin === devOrigin.origin
    } catch {
      return false
    }
  }
  return targetUrl.startsWith('file://') && targetUrl.includes('index.html')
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
  const defaults: WindowBoundsState = { width: 1360, height: 880 }
  try {
    const file = join(app.getPath('userData'), 'window-state.json')
    if (!existsSync(file)) return defaults
    const parsed = JSON.parse(readFileSync(file, 'utf8')) as Partial<WindowBoundsState>
    const width =
      typeof parsed.width === 'number' && parsed.width >= 960 && parsed.width <= 4000
        ? Math.round(parsed.width)
        : defaults.width
    const height =
      typeof parsed.height === 'number' && parsed.height >= 640 && parsed.height <= 3000
        ? Math.round(parsed.height)
        : defaults.height
    let x: number | undefined = typeof parsed.x === 'number' ? Math.round(parsed.x) : undefined
    let y: number | undefined = typeof parsed.y === 'number' ? Math.round(parsed.y) : undefined
    if (x !== undefined && y !== undefined) {
      const visible = screen.getAllDisplays().some((d) => {
        const b = d.workArea
        return x! + 120 > b.x && x! < b.x + b.width && y! + 60 > b.y && y! < b.y + b.height
      })
      if (!visible) {
        x = undefined
        y = undefined
      }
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
    icon: brandIcon.isEmpty() ? undefined : brandIcon,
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
    if (!isQuitting && minimizeToTray && tray !== null) {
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
        void shell.openExternal(navigationUrl)
      }
    }
  })

  mainWindow.webContents.setWindowOpenHandler((details) => {
    if (isAllowedExternalUrl(details.url)) {
      void shell.openExternal(details.url)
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
  if (brandIcon.isEmpty()) return
  try {
    tray = new Tray(brandIcon)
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
  } catch {
    tray = null
  }
}

function applyRuntimeSettings(settings: AppSettings): void {
  // 0. Sync window background & Windows titleBarOverlay symbol colors with effective theme
  if (mainWindow && !mainWindow.isDestroyed()) {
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

  // 1. Apply proxy settings to Electron session & Node undici fetch
  const rawProxy = settings.proxyUrl?.trim() || ''
  if (rawProxy) {
    try {
      const parsed = new URL(rawProxy)
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
        setGlobalDispatcher(new ProxyAgent(parsed.toString()))
        void session.defaultSession.setProxy({ proxyRules: parsed.toString() }).catch(() => {})
      } else {
        void session.defaultSession.setProxy({ proxyRules: rawProxy }).catch(() => {})
      }
    } catch {
      // Ignore malformed proxy while user edits
    }
  } else {
    setGlobalDispatcher(new EnvHttpProxyAgent())
    void session.defaultSession.setProxy({ mode: 'system' }).catch(() => {})
  }

  // 2. Re-register global shortcut
  globalShortcut.unregisterAll()
  const shortcut = settings.globalShortcut?.trim() || 'CommandOrControl+Shift+Space'
  try {
    globalShortcut.register(shortcut, () => {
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
  } catch {
    // Ignore invalid accelerator strings
  }
}

const gotSingleInstanceLock = app.requestSingleInstanceLock()
if (!gotSingleInstanceLock) {
  app.quit()
} else {
  app.on('second-instance', () => {
    showOrCreateMainWindow()
  })

  app.whenReady().then(() => {
    electronApp.setAppUserModelId('com.chatone.desktop')

    store = new LocalStore()
    mcpManager = new MCPManager()
    const streamEngine = new StreamEngine()

    app.on('browser-window-created', (_, window) => {
      optimizer.watchWindowShortcuts(window)
    })

    const ipcHooks = registerIpcHandlers({
      mainWindowGetter: () => mainWindow,
      store,
      mcpManager,
      streamEngine,
      onSettingsApplied: applyRuntimeSettings
    })
    cancelApprovalsHook = ipcHooks.cancelApprovalsForWindow

    createWindow()
    setupTray()
    applyRuntimeSettings(store.getSettings())

    const servers = store.getMCPServers()
    setTimeout(() => {
      for (const server of servers) {
        if (server.enabled) {
          void mcpManager?.connectServer(server)
        }
      }
    }, 300)

    app.on('activate', () => {
      showOrCreateMainWindow()
    })
  })

  app.on('before-quit', (e) => {
    isQuitting = true
    globalShortcut.unregisterAll()
    if (!mcpCleanedUp && mcpManager) {
      e.preventDefault()
      mcpCleanedUp = true
      void Promise.race([
        mcpManager.disconnectAll(),
        new Promise<void>((resolve) => setTimeout(resolve, 2000))
      ]).finally(() => {
        app.quit()
      })
    }
  })

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin' && !(store?.getSettings().minimizeToTray && tray !== null)) {
      app.quit()
    }
  })
}
