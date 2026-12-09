import { join } from 'node:path'
import { app, BrowserWindow, globalShortcut, Menu, nativeImage, shell, Tray } from 'electron'
import { electronApp, is, optimizer } from '@electron-toolkit/utils'
import { registerIpcHandlers } from './ipc'
import { StreamEngine } from './llm/streamEngine'
import { MCPManager } from './mcp/mcpManager'
import { LocalStore } from './storage/store'

let mainWindow: BrowserWindow | null = null
let tray: Tray | null = null
let isQuitting = false

const store = new LocalStore()
const mcpManager = new MCPManager()
const streamEngine = new StreamEngine()

function createFallbackIcon() {
  // Minimal 16x16 indigo rounded square PNG data URL for tray fallback
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64" viewBox="0 0 64 64">
    <rect width="64" height="64" rx="16" fill="#4f46e5"/>
    <path d="M18 22h28v16H30l-8 8v-8h-4z" fill="#ffffff"/>
  </svg>`
  return nativeImage.createFromDataURL(
    `data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`
  )
}

function createWindow(): void {
  mainWindow = new BrowserWindow({
    width: 1360,
    height: 880,
    minWidth: 960,
    minHeight: 640,
    show: false,
    autoHideMenuBar: true,
    titleBarStyle: process.platform === 'darwin' ? 'hiddenInset' : 'default',
    title: 'ChatPP',
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      sandbox: false,
      contextIsolation: true,
      nodeIntegration: false
    }
  })

  mainWindow.on('ready-to-show', () => {
    mainWindow?.show()
  })

  mainWindow.on('close', (e) => {
    if (!isQuitting && store.getSettings().minimizeToTray) {
      e.preventDefault()
      mainWindow?.hide()
    }
  })

  mainWindow.webContents.setWindowOpenHandler((details) => {
    void shell.openExternal(details.url)
    return { action: 'deny' }
  })

  if (is.dev && process.env['ELECTRON_RENDERER_URL']) {
    void mainWindow.loadURL(process.env['ELECTRON_RENDERER_URL'])
  } else {
    void mainWindow.loadFile(join(__dirname, '../renderer/index.html'))
  }
}

function setupTray(): void {
  try {
    tray = new Tray(createFallbackIcon())
    tray.setToolTip('ChatPP AI Workspace')
    const menu = Menu.buildFromTemplate([
      {
        label: '显示 ChatPP',
        click: () => {
          mainWindow?.show()
          mainWindow?.focus()
        }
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
    tray.on('double-click', () => {
      mainWindow?.show()
      mainWindow?.focus()
    })
  } catch {
    // Tray optional if OS environment disallows it
  }
}

function registerShortcut(): void {
  const shortcut = store.getSettings().globalShortcut || 'Alt+Space'
  try {
    globalShortcut.register(shortcut, () => {
      if (!mainWindow) return
      if (mainWindow.isVisible() && mainWindow.isFocused()) {
        mainWindow.hide()
      } else {
        mainWindow.show()
        mainWindow.focus()
      }
    })
  } catch {
    // Ignore shortcut registration conflict with another app
  }
}

app.whenReady().then(() => {
  electronApp.setAppUserModelId('com.chatpp.desktop')

  app.on('browser-window-created', (_, window) => {
    optimizer.watchWindowShortcuts(window)
  })

  registerIpcHandlers({
    mainWindowGetter: () => mainWindow,
    store,
    mcpManager,
    streamEngine
  })

  createWindow()
  setupTray()
  registerShortcut()

  // Auto-connect enabled MCP servers in background
  setTimeout(() => {
    for (const server of store.getMCPServers()) {
      if (server.enabled) {
        void mcpManager.connectServer(server)
      }
    }
  }, 600)

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
    else mainWindow?.show()
  })
})

app.on('before-quit', () => {
  isQuitting = true
  globalShortcut.unregisterAll()
  void mcpManager.disconnectAll()
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin' && !store.getSettings().minimizeToTray) {
    app.quit()
  }
})
