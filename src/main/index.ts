import { app, shell, BrowserWindow, Tray, Menu, nativeImage } from 'electron'
import { join } from 'path'
import { electronApp, optimizer, is } from '@electron-toolkit/utils'
import { IPC } from '../shared/ipc'
import type { LiveStatus, Settings } from '../shared/types'
import { initDatabase } from './db/database'
import { getSettings } from './db/repositories'
import { browserBridge } from './browser/wsServer'
import { tracker } from './tracking/tracker'
import { sessionManager } from './sessions'
import { registerIpcHandlers } from './ipc/handlers'
import { notify } from './notifications'

let mainWindow: BrowserWindow | null = null
let tray: Tray | null = null
let isQuitting = false
let lastStatusSent = 0
let pendingStatus: LiveStatus | null = null
let statusTimer: NodeJS.Timeout | null = null
const STATUS_MIN_INTERVAL_MS = 1000

function resourcePath(file: string): string {
  return is.dev
    ? join(__dirname, '../../resources', file)
    : join(process.resourcesPath, 'resources', file)
}

function createWindow(): void {
  mainWindow = new BrowserWindow({
    width: 1280,
    height: 860,
    minWidth: 1024,
    minHeight: 700,
    show: false,
    autoHideMenuBar: true,
    backgroundColor: '#0f131c',
    icon: resourcePath('icon.png'),
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      sandbox: false
    }
  })

  mainWindow.on('ready-to-show', () => {
    // Launched at login with --hidden: stay in the tray instead of popping the window.
    if (!process.argv.includes('--hidden')) {
      mainWindow?.show()
    }
  })

  mainWindow.on('close', (e) => {
    if (!isQuitting) {
      e.preventDefault()
      mainWindow?.hide()
    }
  })

  mainWindow.webContents.setWindowOpenHandler((details) => {
    shell.openExternal(details.url)
    return { action: 'deny' }
  })

  if (is.dev && process.env['ELECTRON_RENDERER_URL']) {
    mainWindow.loadURL(process.env['ELECTRON_RENDERER_URL'])
  } else {
    mainWindow.loadFile(join(__dirname, '../renderer/index.html'))
  }
}

function createTray(): void {
  const icon = nativeImage.createFromPath(resourcePath('tray.png'))
  tray = new Tray(icon)
  tray.setToolTip('Flowline')

  const menu = Menu.buildFromTemplate([
    {
      label: 'Open Flowline',
      click: () => {
        mainWindow?.show()
        mainWindow?.focus()
      }
    },
    { type: 'separator' },
    {
      label: 'Start 25-min focus block',
      click: () => sessionManager.start(25, 'focus')
    },
    { type: 'separator' },
    {
      label: 'Quit',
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
}

function pushStatus(status: LiveStatus): void {
  const now = Date.now()
  const elapsed = now - lastStatusSent

  if (elapsed >= STATUS_MIN_INTERVAL_MS) {
    if (statusTimer) {
      clearTimeout(statusTimer)
      statusTimer = null
    }

    lastStatusSent = now
    pendingStatus = null
    mainWindow?.webContents.send(IPC.statusUpdate, status)
    return
  }

  // Throttled: keep the newest status and flush it on the trailing edge so no transition is lost.
  pendingStatus = status
  if (!statusTimer) {
    statusTimer = setTimeout(() => {
      statusTimer = null
      if (pendingStatus) {
        const next = pendingStatus
        pendingStatus = null
        lastStatusSent = Date.now()
        mainWindow?.webContents.send(IPC.statusUpdate, next)
      }
    }, STATUS_MIN_INTERVAL_MS - elapsed)
  }
}

function applyAutostart(enabled: boolean): void {
  // The portable build runs from a temp folder that is deleted on exit, so register the
  // launcher .exe instead. Electron writes the path to the registry unquoted.
  const exe = process.env.PORTABLE_EXECUTABLE_FILE || process.execPath
  app.setLoginItemSettings({
    openAtLogin: enabled,
    path: `"${exe}"`,
    args: ['--hidden']
  })
}

function bootstrap(): void {
  initDatabase()
  const settings: Settings = getSettings()

  sessionManager.setNotify(settings.notificationsEnabled)
  applyAutostart(settings.autostart)

  browserBridge.start(settings.wsPort, () => {
    pushStatus(tracker.getStatus())
  })

  tracker.start(
    {
      idleThresholdSec: settings.idleThresholdSec,
      heartbeatSec: settings.heartbeatSec,
      distractionThresholdSec: settings.distractionThresholdSec
    },
    {
      onStatus: pushStatus,
      onDistraction: ({ label, seconds }) => {
        if (getSettings().notificationsEnabled) {
          const mins = Math.round(seconds / 60)
          notify('Distraction alert', `${mins} min on ${label}. Time to refocus?`)
        }
      }
    }
  )

  registerIpcHandlers({
    onSettingsChanged: (next) => {
      applyAutostart(next.autostart)
    }
  })
}

const gotLock = app.requestSingleInstanceLock()
if (!gotLock) {
  app.quit()
} else {
  app.on('second-instance', () => {
    mainWindow?.show()
    mainWindow?.focus()
  })

  app.whenReady().then(() => {
    electronApp.setAppUserModelId('com.flowline.app')

    app.on('browser-window-created', (_, window) => {
      optimizer.watchWindowShortcuts(window)
    })

    bootstrap()
    createWindow()
    createTray()

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) {
        createWindow()
      }
    })
  })

  // Keep running in the tray; do not quit when the window closes.
  app.on('window-all-closed', () => {
    if (process.platform !== 'win32' && !isQuitting) {
      // no-op: tray keeps the app alive
    }
  })

  app.on('before-quit', () => {
    isQuitting = true
    sessionManager.cancel(false)
    tracker.stop()
    browserBridge.stop()
  })
}
