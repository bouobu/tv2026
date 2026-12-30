/**
 * Main process entry point.
 *
 * Responsibilities:
 *  - Single-instance lock (provider allows 1 connection; 1 app instance too).
 *  - Create the BrowserWindow with hardened security settings.
 *  - Initialize the SQLite store + run migrations + reconcile interrupted state.
 *  - Register the typed IPC handlers and event wiring.
 *  - Graceful shutdown (release the connection lock, close the DB).
 */

import { join } from 'path'
import { app, BrowserWindow, Menu, nativeImage, screen, session, shell, Tray } from 'electron'
import { electronApp, optimizer, is } from '@electron-toolkit/utils'
import {
  initDatabase,
  closeDatabase,
  downloadsRepo,
  settingsRepo,
  versionsRepo
} from './store'
import {
  registerIpcHandlers,
  unregisterIpcHandlers,
  wireConnectionLockEvents,
  makeEmitter
} from './ipc/register'
import { connectionLockPool } from './lock/ConnectionLock'
import { initConnectionLocks, listConnectionProfiles } from './secrets/connectionsStore'
import { downloadManager } from './downloads/DownloadManager'
import { playerController } from './player/PlayerController'
import { createProgressSink } from './player/progressTracker'
import { addRecording, backfillLibraryOnce } from './library/libraryFeed'
import { refreshLibraryCatalog } from './ipc/handlers'
import { attachLibraryProbe, kickLibraryProbe, stopLibraryProbe } from './library/libraryProbe'
import { attachLibraryPosters, stopLibraryPosters } from './library/libraryPosters'
import { reminderScheduler } from './reminders/ReminderScheduler'
import { remoteServer } from './remoteServer/RemoteServer'
import { wireRemoteServer } from './remoteServer/wire'
import { householdTitleWatched, startHousehold, stopHousehold } from './household/service'
import { DESKTOP_TRAY_ICON_PNG } from './remoteServer/iconPng'
import { initAutoUpdates } from './updater'
import { appLog } from './log/logger'
import { EventChannels } from '@shared/index'
import { parseLaunchFlags } from './app/launchFlags'
import {
  isAppQuitting,
  markAppQuitting,
  registerTraySync,
  requestAppQuit
} from './app/lifecycle'
import { releaseAllKeepAwake, setSystemKeepAwake } from './player/keepAwake'
import {
  initTvMode,
  forceTvModeForSession,
  isTvMode,
  onTvModeChange,
  refreshTvMode
} from './app/tvMode'
import { cleanupOrphanHlsDirs } from './remoteServer/hlsSession'
import { cleanupOrphanVodBufferDirs } from './remoteServer/vodBuffer'

let mainWindow: BrowserWindow | null = null
let tray: Tray | null = null
let unwireLock: (() => void) | null = null
let startedInBackground = false
let windowShownOnce = false

function showMainWindow(): void {
  windowShownOnce = true
  if (!mainWindow || mainWindow.isDestroyed()) {
    createWindow(true)
    return
  }
  if (mainWindow.isMinimized()) mainWindow.restore()
  if (isTvMode()) mainWindow.setFullScreen(true)
  mainWindow.show()
  mainWindow.focus()
  syncTray()
}

function syncTray(): void {
  if (isAppQuitting()) return
  const settings = settingsRepo.getSettings()
  const shouldShowTray = settings.minimizeToTray || (startedInBackground && !windowShownOnce)
  if (!shouldShowTray) {
    if (tray) {
      tray.destroy()
      tray = null
    }
    return
  }
  const status = remoteServer.getStatus()
  if (!tray) {
    try {
      const icon = nativeImage.createFromBuffer(DESKTOP_TRAY_ICON_PNG).resize({
        width: 32,
        height: 32
      })
      tray = new Tray(icon)
      tray.setToolTip('TV2026')
      tray.on('click', () => showMainWindow())
      tray.on('double-click', () => showMainWindow())
    } catch (e) {
      appLog.warn('app', `Icône de la barre des tâches indisponible : ${(e as Error).message}`)
      return
    }
  }
  const remoteLabel =
    status.running && status.baseUrl
      ? `Télécommande active : ${status.baseUrl}`
      : 'Télécommande téléphone désactivée'
  tray.setToolTip(
    status.running && status.baseUrl ? `TV2026 — ${status.baseUrl}` : 'TV2026'
  )
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: 'Ouvrir TV2026', click: () => showMainWindow() },
      { label: remoteLabel, enabled: false },
      { type: 'separator' },
      { label: 'Quitter TV2026', click: () => requestAppQuit() }
    ])
  )
}

/** Restrictive CSP applied to every renderer response. */
function installCsp(): void {
  session.defaultSession.webRequest.onHeadersReceived((details, callback) => {
    // No remote code; allow self + inline styles (Tailwind injects a <style>).
    // 'unsafe-inline' for styles only; scripts are strictly self — except on the
    // `pnpm dev` server, where React Fast Refresh needs its inline preamble
    // (otherwise React never mounts: empty dark window). The packaged app never
    // has ELECTRON_RENDERER_URL, so it keeps the strict policy.
    const devServer = is.dev && Boolean(process.env['ELECTRON_RENDERER_URL'])
    const csp = [
      "default-src 'self'",
      devServer ? "script-src 'self' 'unsafe-inline'" : "script-src 'self'",
      "style-src 'self' 'unsafe-inline'",
      // Posters come from the provider over http(s); allow remote images + data URIs.
      "img-src 'self' data: http: https:",
      "media-src 'self'",
      "font-src 'self' data:",
      "connect-src 'self'",
      "object-src 'none'",
      "frame-src 'none'",
      "base-uri 'self'",
      "form-action 'none'"
    ].join('; ')
    callback({
      responseHeaders: {
        ...details.responseHeaders,
        'Content-Security-Policy': [csp]
      }
    })
  })
}

function createWindow(forceShow = false): void {
  mainWindow = new BrowserWindow({
    width: 1280,
    height: 800,
    minWidth: 940,
    minHeight: 600,
    show: false,
    backgroundColor: '#0f1115',
    autoHideMenuBar: true,
    title: 'TV2026',
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      // --- security hardening ---
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      allowRunningInsecureContent: false,
      experimentalFeatures: false
    }
  })

  mainWindow.on('ready-to-show', () => {
    if (forceShow || !startedInBackground) {
      windowShownOnce = true
      if (isTvMode()) mainWindow?.setFullScreen(true)
      mainWindow?.show()
    }
  })

  mainWindow.on('close', (event) => {
    if (isAppQuitting()) return
    let minimizeToTray = false
    try {
      minimizeToTray = settingsRepo.getSettings().minimizeToTray
    } catch {
      // DB already closed during updater quitAndInstall
      return
    }
    const minimize = minimizeToTray || (startedInBackground && !windowShownOnce)
    if (minimize) {
      event.preventDefault()
      mainWindow?.hide()
      syncTray()
    }
  })

  // Remotes / mouse « back » button on Windows arrive as an app command.
  mainWindow.on('app-command', (_e, command) => {
    if (command === 'browser-backward') {
      makeEmitter(getWindows)(EventChannels.APP_BACK, {})
    }
  })

  // Never leave an orphan mpv process when the window goes away.
  mainWindow.on('closed', () => {
    playerController.disposeForShutdown()
    mainWindow = null
  })

  // Block <webview> attachment and in-app navigation to remote origins; open external links in OS browser.
  mainWindow.webContents.on('will-attach-webview', (event) => {
    event.preventDefault()
  })
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    try {
      const parsed = new URL(url)
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
        void shell.openExternal(parsed.toString())
      }
    } catch {
      // ignore invalid URL
    }
    return { action: 'deny' }
  })
  mainWindow.webContents.on('will-navigate', (event, url) => {
    const devUrl = is.dev ? process.env['ELECTRON_RENDERER_URL'] : undefined
    let allowed = false
    if (devUrl) {
      try {
        allowed = new URL(url).origin === new URL(devUrl).origin
      } catch {
        allowed = false
      }
    }
    if (!allowed) event.preventDefault()
  })

  // Load renderer: dev server URL in dev, built file in prod.
  if (is.dev && process.env['ELECTRON_RENDERER_URL']) {
    void mainWindow.loadURL(process.env['ELECTRON_RENDERER_URL'])
  } else {
    void mainWindow.loadFile(join(__dirname, '../renderer/index.html'))
  }
}

function getWindows(): BrowserWindow[] {
  return mainWindow ? [mainWindow] : []
}

// --- single-instance lock ---
const gotLock = app.requestSingleInstanceLock()
if (!gotLock) {
  app.quit()
} else {
  app.on('second-instance', (_event, argv) => {
    // The mini PC's shortcut (--tv) launched while the app already runs.
    const flags = parseLaunchFlags(argv)
    if (flags.tv) forceTvModeForSession()
    if (!flags.background) showMainWindow()
  })

  app.whenReady().then(() => {
    // Must match `appId` in electron-builder.yml (Windows taskbar grouping,
    // notifications). Neutral id — no employer domain leaked.
    // Deny all web permissions by default (camera, mic, geolocation, notifications via web API, etc.).
    session.defaultSession.setPermissionRequestHandler((_wc, _perm, callback) => callback(false))
    session.defaultSession.setPermissionCheckHandler(() => false)
    // Remove any orphaned HLS / VOD buffer temp directories left behind by an unclean previous exit.
    cleanupOrphanHlsDirs()
    cleanupOrphanVodBufferDirs()

    electronApp.setAppUserModelId('io.github.charles331.tv2026')

    appLog.info('app', `TV2026 ${app.getVersion()} démarré (Electron ${process.versions.electron})`)

    // Crash traps: journal them so the Réglages viewer explains "why it died".
    // uncaughtException is logged then continues (desktop-app pragmatism: a
    // background hiccup shouldn't kill playback); the journal keeps the trace.
    process.on('uncaughtException', (e) => {
      appLog.error('app', `uncaughtException : ${e?.stack ?? e?.message ?? String(e)}`)
    })
    process.on('unhandledRejection', (reason) => {
      appLog.warn('app', `unhandledRejection : ${String(reason).slice(0, 500)}`)
    })
    app.on('render-process-gone', (_e, _wc, details) => {
      appLog.error('app', `Renderer terminé : ${details.reason} (code ${details.exitCode ?? '?'})`)
    })
    app.on('child-process-gone', (_e, details) => {
      // GPU/utility process losses often explain video glitches.
      if (details.reason === 'clean-exit') return
      appLog.error('app', `Processus ${details.type} terminé : ${details.reason}`)
    })

    // Initialize store + multi-connection lock capacities + reconcile any download left mid-flight.
    initDatabase()
    initConnectionLocks()
    // Copies of one film or series are grouped under one title: between two equally good
    // copies the main provider's is preferred, so the grouping asks for the sources' order.
    // A catalogue imported before the grouping existed is grouped once the window is shown,
    // which asks for it (CATALOG_GROUP): it takes seconds.
    versionsRepo.onSourceOrder(() => listConnectionProfiles().map((p) => p.id))
    versionsRepo.onGroupingFailed((message) => appLog.warn('catalogue', message))
    downloadsRepo.reconcileOnStartup()
    // Bibliothèque: once per install, list the downloads already on disk.
    void backfillLibraryOnce()
    // Then, in the background and a while after launch, read the audio /
    // subtitle tracks of the files not read yet (local files, no connection).
    const emitLibrary = makeEmitter(getWindows)
    attachLibraryProbe(() => emitLibrary(EventChannels.LIBRARY_CHANGED, {}))
    attachLibraryPosters(() => emitLibrary(EventChannels.LIBRARY_CHANGED, {}))
    setTimeout(kickLibraryProbe, 20_000)

    installCsp()
    registerIpcHandlers()
    unwireLock = wireConnectionLockEvents(getWindows)

    // Wire the download engine: typed event emitter + start the sequential queue.
    // Items left 'paused' by reconcileOnStartup are resumable on demand; queued
    // items (e.g. enqueued just before quit) resume automatically.
    downloadManager.attachEmitter(makeEmitter(getWindows))
    downloadManager.start()

    // Wire the mpv player: typed event emitter. mpv renders in its own video
    // window. Playback acquires the connection lock; the download queue pauses
    // while the player holds it (handled in DownloadManager via the lock).
    // Mirror player state/position ticks to connected phone remotes over SSE.
    const rawEmit = makeEmitter(getWindows)
    const playerEmit: typeof rawEmit = (channel, payload) => {
      rawEmit(channel, payload)
      if (channel === EventChannels.PLAYER_STATE || channel === EventChannels.PLAYER_POSITION) {
        remoteServer.notifyPlayerChanged()
      }
    }
    playerController.attach(playerEmit)
    playerController.attachProgress(createProgressSink(rawEmit, undefined, householdTitleWatched))
    playerController.attachRecordingSink(addRecording)

    const launchFlags = parseLaunchFlags(process.argv)
    startedInBackground = launchFlags.background

    // Wire the optional LAN phone remote server (opt-in via Réglages).
    const remoteEmit: typeof rawEmit = (channel, payload) => {
      // If the user pilots TV UI (D-pad / TV search) while minimized to tray, reveal the window.
      if (
        (channel === EventChannels.REMOTE_WEB_NAV || channel === EventChannels.REMOTE_WEB_SEARCH) &&
        mainWindow &&
        !mainWindow.isDestroyed() &&
        !mainWindow.isVisible()
      ) {
        showMainWindow()
      }
      if (channel === EventChannels.REMOTE_SERVER_STATUS) {
        syncTray()
      }
      rawEmit(channel, payload)
    }
    wireRemoteServer(remoteEmit)
    const initialSettings = settingsRepo.getSettings()
    void remoteServer.configure({
      enabled: initialSettings.remoteServerEnabled,
      port: initialSettings.remoteServerPort
    })
    setSystemKeepAwake(
      'remote-server',
      initialSettings.remoteServerEnabled && initialSettings.remoteServerKeepAwake
    )
    registerTraySync(syncTray)
    syncTray()

    // « Appareils de la maison » : nothing on the network unless this PC is in a household
    // or the person asks for a code (Réglages).
    try {
      startHousehold(makeEmitter(getWindows))
    } catch (e) {
      appLog.warn('household', `Démarrage ignoré : ${e instanceof Error ? e.name : 'erreur'}`)
    }

    // Wire + start the reminder/recording scheduler: native notifications at
    // start−lead, scheduled headless recordings (padding + ConnectionLock +
    // conflict ASK flow), and "missed" detection for shows that elapsed while
    // the app was closed. Runs only while the app is open (background = later).
    reminderScheduler.attach(makeEmitter(getWindows), getWindows)
    reminderScheduler.start()

    app.on('browser-window-created', (_, window) => {
      optimizer.watchWindowShortcuts(window)
    })

    createWindow()

    // TV mode (setting or --tv): full screen + renderer notified on every change.
    initTvMode(launchFlags)
    const emitTv = makeEmitter(getWindows)
    playerController.attachTvSupport({
      confDir: app.getPath('userData'),
      // Pin mpv to the same monitor as the TV2026 window on multi-monitor setups.
      getScreenIndex: () => {
        if (!mainWindow || mainWindow.isDestroyed()) return null
        const displays = screen.getAllDisplays()
        if (displays.length <= 1) return null
        const winDisplay = screen.getDisplayMatching(mainWindow.getBounds())
        const idx = displays.findIndex((d) => d.id === winDisplay.id)
        return idx >= 0 ? idx : null
      },
      // Leaving the video (Back, end, error): the app comes back in front.
      focusApp: () => {
        if (!mainWindow) return
        if (mainWindow.isMinimized()) mainWindow.restore()
        mainWindow.show()
        // Windows may refuse focus() to a background window (it only flashes
        // the taskbar): a moment always-on-top lifts it above mpv first.
        mainWindow.setAlwaysOnTop(true)
        mainWindow.focus()
        mainWindow.moveTop()
        mainWindow.setAlwaysOnTop(false)
      }
    })
    onTvModeChange((on) => {
      playerController.setTvMode(on)
      if (mainWindow && (!startedInBackground || mainWindow.isVisible())) {
        mainWindow.setFullScreen(on)
      }
      emitTv(EventChannels.APP_TV_MODE, { tvMode: on })
    })
    refreshTvMode()

    // Check GitHub Releases for a newer version (packaged builds only). The
    // check only DETECTS: download + visible install are user-driven, and the
    // lifecycle streams to the renderer via UPDATE_STATUS events.
    initAutoUpdates(makeEmitter(getWindows))

    // Run one quiet background library scan shortly after startup so SQLite stays
    // fresh (including Synology NAS folders) without blocking launch or UI navigation.
    const startupScanTimer = setTimeout(() => {
      if (isAppQuitting()) return
      void refreshLibraryCatalog('démarrage')
        .then(() => {
          emitLibrary(EventChannels.LIBRARY_CHANGED, {})
        })
        .catch((e) => {
          appLog.warn('library', `Scan au démarrage ignoré : ${(e as Error).message}`)
        })
    }, 2500)
    startupScanTimer.unref?.()

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow()
    })
  })
}

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin' && (!tray || isAppQuitting())) app.quit()
})

// Graceful shutdown: release the shared connection, tear down IPC + DB + Tray.
app.on('before-quit', () => {
  markAppQuitting()
  if (tray) {
    tray.destroy()
    tray = null
  }
  releaseAllKeepAwake()
  stopLibraryProbe()
  stopLibraryPosters()
  remoteServer.disposeForShutdown()
  stopHousehold()
  reminderScheduler.stop()
  playerController.disposeForShutdown()
  downloadManager.stop()
  unwireLock?.()
  connectionLockPool.resetAll()
  unregisterIpcHandlers()
  closeDatabase()
})
