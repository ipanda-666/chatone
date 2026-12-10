import { join } from 'node:path'
import { deflateSync } from 'node:zlib'
import { app, BrowserWindow, globalShortcut, Menu, nativeImage, nativeTheme, session, shell, Tray } from 'electron'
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

function createWindow(): void {
  const userTheme = store?.getSettings().theme ?? 'system'
  const isDark =
    userTheme === 'dark' || (userTheme === 'system' && nativeTheme.shouldUseDarkColors)

  mainWindow = new BrowserWindow({
    width: 1360,
    height: 880,
    minWidth: 960,
    minHeight: 640,
    show: false,
    autoHideMenuBar: true,
    backgroundColor: isDark ? '#0b0d11' : '#f6f4ef',
    icon: brandIcon.isEmpty() ? undefined : brandIcon,
    titleBarStyle: process.platform === 'darwin' ? 'hiddenInset' : 'default',
    title: 'ChatPP',
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false
    }
  })

  mainWindow.on('ready-to-show', () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.show()
    }
  })

  mainWindow.on('close', (e) => {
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
    tray.setToolTip('ChatPP AI Workspace')
    const menu = Menu.buildFromTemplate([
      {
        label: '显示 ChatPP',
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
    electronApp.setAppUserModelId('com.chatpp.desktop')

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
