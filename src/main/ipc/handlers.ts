/**
 * IPC handlers — STUB implementations.
 *
 * These satisfy the typed IpcContract so the app compiles and runs end-to-end.
 * Real logic is filled in by the domain agents:
 *   - connection/settings: electron-architect (settings + credentials done here;
 *     connection:test is a stub until xtream-api-specialist wires the client)
 *   - catalogue:           xtream-api-specialist  (reads via catalogRepo)
 *   - downloads:           download-engineer       (drives downloadsRepo + lock)
 *   - player:              mpv-player-integrator    (drives mpv + lock)
 *
 * Each handler returns a Result<T>; never throws across the boundary.
 * registerIpcHandlers() applies validation + Result wrapping uniformly.
 */

import { execFile } from 'child_process'
import { requestAppQuit, syncAppTray } from '../app/lifecycle'
import { isPowerAction, powerCommand } from '../app/power'
import { setSystemKeepAwake } from '../player/keepAwake'
import { isMpvRemoteKey } from '@shared/mpvRemoteKey'
import { isFeedbackCategory, isFeedbackSource, submitFeedback } from '../feedback/feedbackService'
import { isTvMode, refreshTvMode } from '../app/tvMode'
import { isAbsolute, join as pathJoin } from 'path'
import { app, clipboard, dialog, shell } from 'electron'
import type { IpcHandlers } from '@shared/index'
import {
  InvokeChannels,
  ok,
  err,
  episodeNeighbors,
  REMOTE_SERVER_MAX_PORT,
  REMOTE_SERVER_MIN_PORT
} from '@shared/index'
import { remoteServer } from '../remoteServer/RemoteServer'
import {
  firstCatalogueState,
  household,
  householdChanged,
  householdProgressChanged
} from '../household/service'
import { SyncError } from '../household/wire'
import type {
  AppSettings,
  ConnectionTestResult,
  HouseholdStatus,
  Result,
  LibraryRefreshResult,
  M3uConfigInput,
  PlayMediaKind,
  PlayRequest,
  PlaySourceKind,
  XtreamCredentials
} from '@shared/index'
import { existsSync } from 'fs'
import { access, statfs } from 'fs/promises'
import { normalizeForSearch } from '../store/searchText'
import {
  isPathInside,
  isReadOnlyLibraryPath,
  normalizeLanUncPath,
  pathKey
} from '../library/libraryLogic'
import { buildMovieIndex, resolveLibraryFile, scanLibrary } from '../library/scanLibrary'
import { kickLibraryPosters } from '../library/libraryPosters'
import { kickLibraryProbe } from '../library/libraryProbe'
import { assertAllowedM3uFile, rememberPickedM3uFile } from './m3uFileGuard'
import { removeLibraryFile } from '../library/removeLibraryFile'
import {
  settingsRepo,
  catalogRepo,
  seriesRepo,
  liveRepo,
  favoritesRepo,
  progressRepo,
  recoRepo,
  downloadsRepo,
  remindersRepo,
  libraryRepo,
  titleChoicesRepo,
  versionsRepo,
  getDb
} from '../store'
import { reminderScheduler } from '../reminders/ReminderScheduler'
import { recordingController } from '../player/RecordingController'
import { downloadManager } from '../downloads/DownloadManager'
import {
  BLOCK_SIZE_MAX_BYTES,
  BLOCK_SIZE_MIN_BYTES,
  buildLiveRecordingPath,
  downloadSubfolder,
  sanitizeFileName
} from '../downloads/helpers'
import { playerController } from '../player/PlayerController'
import * as credentials from '../secrets/credentials'
import * as m3uConfig from '../secrets/m3uConfig'
import * as connectionsStore from '../secrets/connectionsStore'
import * as tmdbKey from '../secrets/tmdbKey'
import {
  clearAllCatalogCaches,
  invalidateM3uImportCache,
  isM3uSource,
  testM3uConnection
} from '../m3u/m3uService'
import { getXtreamClient, XtreamError, toErrorCode } from '../xtream'
import {
  refreshCatalog,
  getVodInfo,
  checkMovieFile,
  analyzeMovieFile
} from '../xtream/catalogService'
import { refreshSeries, getSeriesInfo } from '../xtream/seriesService'
import { refreshLive, getShortEpg, getFullEpg, searchGuide } from '../xtream/liveService'
import type { AddReminderRequest, ReminderMode } from '@shared/index'
import { checkForUpdatesNow, downloadUpdateNow, getUpdateState, installUpdateNow } from '../updater'
import { appLog } from '../log/logger'
import {
  assert,
  assertPathWithin,
  isObject,
  optionalBoolean,
  optionalLangFilter,
  optionalNumber,
  optionalString,
  requireBaseUrl,
  requireInt,
  requireNumber,
  requireString
} from './validate'

/**
 * Convert a thrown XtreamError into the shared Result error envelope. Anything
 * that is not an XtreamError is re-thrown so register.ts maps it to UNKNOWN.
 * Credentials never appear in these messages (the client masks them).
 */
function fromXtreamError(e: unknown): ReturnType<typeof err> {
  if (e instanceof XtreamError) {
    return err(toErrorCode(e.kind), e.message, e.details)
  }
  throw e
}

/** Validate the `kind` of a recommendation request. */
function requireRecoKind(req: Record<string, unknown>): 'movie' | 'series' {
  const kind = requireString(req, 'kind', 16)
  assert(kind === 'movie' || kind === 'series', 'invalid kind')
  return kind
}

/** Validate the `kind` of a watch-progress request. */
function requireProgressKind(req: Record<string, unknown>): 'movie' | 'series' | 'live' {
  const kind = requireString(req, 'kind', 16)
  assert(kind === 'movie' || kind === 'series' || kind === 'live', 'invalid kind')
  return kind
}

/**
 * Join a download directory and filename. The directory is a Windows path at
 * runtime; path.join handles the separators for the host platform.
 */
function joinPath(dir: string, fileName: string): string {
  return pathJoin(dir, fileName)
}

function assertValidHttpUrl(raw: string, field: string): string {
  let parsed: URL
  try {
    parsed = new URL(raw)
  } catch {
    assert(false, `"${field}" must be a valid http(s) URL`)
  }
  assert(
    (parsed.protocol === 'http:' || parsed.protocol === 'https:') && parsed.hostname.length > 0,
    `"${field}" must be a valid http(s) URL`
  )
  return raw
}

/** Resolve active source ids from a request's optional `sourceScope` (defaults to setting). */
function resolveRequestSourceIds(req: unknown): string[] {
  const scope = isObject(req) ? optionalString(req, 'sourceScope', 64) : undefined
  const effective = scope || settingsRepo.getSettings().defaultSourceScope || 'master'
  return connectionsStore.resolveSourceIds(effective)
}

/** Resolve a single connection id from a request's optional `sourceId` (defaults to Master). */
function resolveRequestSourceId(req: unknown): string {
  const sid = isObject(req) ? optionalString(req, 'sourceId', 64) : undefined
  return sid || connectionsStore.getMasterConnectionId()
}

/** Test one connection (Xtream or M3U) and persist auto-detected maxConnections. */
async function testConnectionForSource(sourceId: string): Promise<ConnectionTestResult> {
  if (isM3uSource(sourceId)) {
    return testM3uConnection(sourceId)
  }
  const client = getXtreamClient(sourceId)
  try {
    const account = await client.getAccountInfo()
    connectionsStore.recordDetectedMaxConnections(sourceId, account.maxConnections)
    return {
      status: account.status,
      expiresAt: account.expiresAt,
      maxConnections: account.maxConnections,
      activeConnections: account.activeConnections,
      isTrial: account.isTrial
    }
  } finally {
    await client.close()
  }
}

function hasSourceCredentials(sourceId: string): boolean {
  return (
    connectionsStore.getXtreamCredentialsFor(sourceId) !== null ||
    connectionsStore.getM3uConfigFor(sourceId) !== null
  )
}

/**
 * The complete handler map. Implemented domains return real data; not-yet-built
 * domains return a NOT_IMPLEMENTED Result so the renderer can show a clear state.
 */
const ALLOWED_VIDEO_EXT_RE = /^(?:mkv|mp4|avi|ts|m4v|mov|webm|flv|mpg|mpeg|wmv)$/i
const pickedDownloadDirs = new Set<string>()

export const handlers: IpcHandlers = {
  // ---------------- app (real) ----------------
  [InvokeChannels.APP_INFO]: () => ok({ version: app.getVersion(), platform: process.platform }),

  [InvokeChannels.APP_TV_MODE_GET]: () => ok({ tvMode: isTvMode() }),

  [InvokeChannels.APP_POWER]: (req) => {
    assert(isObject(req) && isPowerAction(req.action), 'invalid power action')
    if (req.action === 'quit') {
      requestAppQuit()
      return ok({ ok: true as const })
    }
    const cmd = powerCommand(req.action, process.platform)
    assert(cmd !== null, 'not available on this system')
    appLog.info('app', `Alimentation : ${req.action}`)
    execFile(cmd.file, cmd.args, (err) => {
      if (err) appLog.error('app', `Commande d’alimentation en échec : ${err.message}`)
    })
    return ok({ ok: true as const })
  },

  [InvokeChannels.APP_LOGIN_ITEM_GET]: () => {
    const enabled =
      app.getLoginItemSettings({ args: ['--tv'] }).openAtLogin ||
      app.getLoginItemSettings({ args: ['--background'] }).openAtLogin
    return ok({ enabled })
  },

  [InvokeChannels.APP_LOGIN_ITEM_SET]: (req) => {
    assert(isObject(req) && typeof req.enabled === 'boolean', 'enabled must be a boolean')
    assert(process.platform === 'win32', 'only on Windows')
    const bg = settingsRepo.getSettings().startInBackground
    const activeArgs = [bg ? '--background' : '--tv']
    const otherArgs = [bg ? '--tv' : '--background']
    app.setLoginItemSettings({ openAtLogin: false, args: otherArgs })
    app.setLoginItemSettings({ openAtLogin: req.enabled, args: activeArgs })
    return ok({ enabled: app.getLoginItemSettings({ args: activeArgs }).openAtLogin })
  },

  [InvokeChannels.APP_CHECK_UPDATES]: async () => ok(await checkForUpdatesNow()),

  [InvokeChannels.APP_DOWNLOAD_UPDATE]: async () => {
    try {
      await downloadUpdateNow()
      return ok({ ok: true as const })
    } catch (e) {
      return err('UNKNOWN', (e as Error).message)
    }
  },

  [InvokeChannels.APP_INSTALL_UPDATE]: () => {
    try {
      installUpdateNow()
      return ok({ ok: true as const })
    } catch (e) {
      return err('UNKNOWN', (e as Error).message)
    }
  },

  [InvokeChannels.APP_GET_UPDATE_STATE]: () => ok(getUpdateState()),

  // ---------------- connection / settings (real) ----------------
  [InvokeChannels.CONNECTION_TEST]: async () => {
    try {
      return ok(await testConnectionForSource(connectionsStore.getMasterConnectionId()))
    } catch (e) {
      return fromXtreamError(e)
    }
  },

  [InvokeChannels.CONNECTIONS_LIST]: () =>
    ok(
      connectionsStore.listConnectionProfiles().map((c) => {
        const catalogueLoad = firstCatalogueState(c.id)
        return catalogueLoad ? { ...c, catalogueLoad } : c
      })
    ),

  [InvokeChannels.CONNECTIONS_SAVE]: (req) => {
    assert(isObject(req), 'request must be an object')
    const id = optionalString(req, 'id', 64)
    const name = requireString(req, 'name', 80).trim()
    assert(name.length > 0, 'name must not be empty')
    const sourceType = requireString(req, 'sourceType', 16)
    assert(sourceType === 'xtream' || sourceType === 'm3u', 'invalid sourceType')
    const includeInMix = optionalBoolean(req, 'includeInMix')
    const rawOverride = 'maxConnectionsOverride' in req ? req.maxConnectionsOverride : undefined
    let maxConnectionsOverride: number | null | undefined = undefined
    if (rawOverride === null) {
      maxConnectionsOverride = null
    } else if (typeof rawOverride === 'number') {
      assert(
        Number.isInteger(rawOverride) && rawOverride >= 1 && rawOverride <= 16,
        'maxConnectionsOverride must be an integer between 1 and 16'
      )
      maxConnectionsOverride = rawOverride
    }

    let xtream: { baseUrl: string; username: string; password?: string } | undefined
    let m3u: { inputKind: 'url' | 'file'; location: string; epgUrl?: string | null } | undefined

    if (sourceType === 'xtream' && isObject(req.xtream)) {
      const baseUrl = requireBaseUrl(req.xtream, 'baseUrl')
      const username = requireString(req.xtream, 'username', 256)
      const password = optionalString(req.xtream, 'password', 256)
      if (!credentials.isEncryptionAvailable()) {
        return err('UNKNOWN', 'OS encryption (safeStorage) is unavailable; cannot store credentials securely.')
      }
      xtream = { baseUrl, username, ...(password !== undefined ? { password } : {}) }
    } else if (sourceType === 'm3u' && isObject(req.m3u)) {
      const inputKind = requireString(req.m3u, 'inputKind', 16)
      assert(inputKind === 'url' || inputKind === 'file', 'invalid inputKind')
      let location: string
      if (inputKind === 'url') {
        location = assertValidHttpUrl(requireBaseUrl(req.m3u, 'location').trim(), 'location')
      } else {
        location = requireString(req.m3u, 'location', 4096).trim()
        const current = id ? connectionsStore.getM3uConfigFor(id) : null
        assertAllowedM3uFile(location, current?.inputKind === 'file' ? current.location : null)
      }
      const rawEpg = optionalString(req.m3u, 'epgUrl', 4096)?.trim()
      const epgUrl = rawEpg ? assertValidHttpUrl(rawEpg, 'epgUrl') : null
      if ((inputKind === 'url' || epgUrl !== null) && !credentials.isEncryptionAvailable()) {
        return err(
          'UNKNOWN',
          'OS encryption (safeStorage) is unavailable; cannot store M3U URLs securely.'
        )
      }
      m3u = { inputKind, location, epgUrl }
    }

    const prevSourceType = id ? connectionsStore.getSourceTypeFor(id) : null
    const saved = connectionsStore.saveConnectionProfile({
      id,
      name,
      sourceType,
      includeInMix,
      maxConnectionsOverride,
      xtream,
      m3u
    })
    if (prevSourceType && prevSourceType !== saved.sourceType) {
      clearAllCatalogCaches(saved.id)
    } else if (m3u) {
      invalidateM3uImportCache(saved.id)
    }
    if (saved.isMaster && saved.sourceType !== settingsRepo.getSettings().sourceType) {
      settingsRepo.setSettings({ sourceType: saved.sourceType })
    }
    householdChanged()
    return ok(saved)
  },

  [InvokeChannels.CONNECTIONS_DELETE]: (req) => {
    assert(isObject(req), 'request must be an object')
    const id = requireString(req, 'id', 64)
    const { profiles } = connectionsStore.deleteConnectionProfile(id)
    clearAllCatalogCaches(id)
    const master = profiles.find((c) => c.isMaster)
    if (master && master.sourceType !== settingsRepo.getSettings().sourceType) {
      settingsRepo.setSettings({ sourceType: master.sourceType })
    }
    householdChanged()
    return ok(profiles)
  },

  [InvokeChannels.CONNECTIONS_SET_MASTER]: (req) => {
    assert(isObject(req), 'request must be an object')
    const id = requireString(req, 'id', 64)
    const updated = connectionsStore.setMasterConnection(id)
    const master = updated.find((c) => c.isMaster)
    if (master && master.sourceType !== settingsRepo.getSettings().sourceType) {
      settingsRepo.setSettings({ sourceType: master.sourceType })
    }
    householdChanged()
    return ok(updated)
  },

  [InvokeChannels.CONNECTIONS_TEST]: async (req) => {
    assert(isObject(req), 'request must be an object')
    const id = requireString(req, 'id', 64)
    try {
      return ok(await testConnectionForSource(id))
    } catch (e) {
      return fromXtreamError(e)
    }
  },

  [InvokeChannels.CREDENTIALS_GET]: () => ok(credentials.getCredentialsStatus()),

  [InvokeChannels.CREDENTIALS_SET]: (req) => {
    assert(isObject(req), 'request must be an object')
    const creds: XtreamCredentials = {
      baseUrl: requireBaseUrl(req, 'baseUrl'),
      username: requireString(req, 'username', 256),
      password: requireString(req, 'password', 256)
    }
    if (!credentials.isEncryptionAvailable()) {
      return err(
        'UNKNOWN',
        'OS encryption (safeStorage) is unavailable; cannot store credentials securely.'
      )
    }
    credentials.setCredentials(creds)
    householdChanged()
    return ok(credentials.getCredentialsStatus())
  },

  [InvokeChannels.CREDENTIALS_CLEAR]: () => {
    credentials.clearCredentials()
    householdChanged()
    return ok(credentials.getCredentialsStatus())
  },

  [InvokeChannels.M3U_SET]: (req) => {
    assert(isObject(req), 'request must be an object')
    const inputKind = requireString(req, 'inputKind', 16)
    assert(inputKind === 'url' || inputKind === 'file', 'invalid inputKind')
    const assertValidHttpUrl = (raw: string, field: string): string => {
      let parsed: URL
      try {
        parsed = new URL(raw)
      } catch {
        assert(false, `"${field}" must be a valid http(s) URL`)
      }
      assert(
        (parsed.protocol === 'http:' || parsed.protocol === 'https:') && parsed.hostname.length > 0,
        `"${field}" must be a valid http(s) URL`
      )
      return raw
    }
    let location: string
    if (inputKind === 'url') {
      location = assertValidHttpUrl(requireBaseUrl(req, 'location').trim(), 'location')
    } else {
      location = requireString(req, 'location', 4096).trim()
      const current = m3uConfig.getM3uConfig()
      assertAllowedM3uFile(location, current?.inputKind === 'file' ? current.location : null)
    }
    const rawEpg = optionalString(req, 'epgUrl', 4096)?.trim()
    let epgUrl: string | null = null
    if (rawEpg) {
      epgUrl = assertValidHttpUrl(rawEpg, 'epgUrl')
    }
    const needsEncryption = inputKind === 'url' || epgUrl !== null
    if (needsEncryption && !credentials.isEncryptionAvailable()) {
      return err(
        'UNKNOWN',
        'OS encryption (safeStorage) is unavailable; cannot store M3U URLs securely.'
      )
    }
    const input: M3uConfigInput = { inputKind, location, epgUrl }
    m3uConfig.setM3uConfig(input)
    invalidateM3uImportCache()
    return ok(credentials.getCredentialsStatus())
  },

  [InvokeChannels.M3U_CLEAR]: () => {
    m3uConfig.clearM3uConfig()
    if (isM3uSource()) clearAllCatalogCaches()
    else invalidateM3uImportCache()
    return ok(credentials.getCredentialsStatus())
  },

  [InvokeChannels.M3U_PICK_FILE]: async () => {
    const res = await dialog.showOpenDialog({
      properties: ['openFile'],
      filters: [
        { name: 'Playlists M3U', extensions: ['m3u', 'm3u8'] },
        { name: 'Tous les fichiers', extensions: ['*'] }
      ]
    })
    if (res.canceled || res.filePaths.length === 0) return ok({ path: null })
    const chosen = res.filePaths[0]!
    rememberPickedM3uFile(chosen)
    return ok({ path: chosen })
  },

  [InvokeChannels.SETTINGS_GET]: () => ok(settingsRepo.getSettings()),

  [InvokeChannels.SETTINGS_SET]: (req) => {
    assert(isObject(req), 'request must be an object')
    // Whitelist patchable keys; ignore unknown / constraint-locked fields.
    const patch: Partial<AppSettings> = {}
    if ('downloadDir' in req) {
      const nextDir = optionalString(req, 'downloadDir') ?? null
      if (nextDir !== null) {
        const curDir = settingsRepo.getSettings().downloadDir
        assert(
          isAbsolute(nextDir) && !nextDir.includes('\0'),
          'downloadDir must be a valid absolute path'
        )
        assert(
          nextDir === curDir || pickedDownloadDirs.has(nextDir),
          'downloadDir must be selected via the system folder picker'
        )
      }
      patch.downloadDir = nextDir
    }
    if ('extraLibraryDirs' in req) {
      const rawList = req.extraLibraryDirs
      assert(Array.isArray(rawList), 'extraLibraryDirs must be an array')
      assert(rawList.length <= 16, 'Vous pouvez ajouter au maximum 16 dossiers supplémentaires.')
      const curSet = new Set(settingsRepo.getSettings().extraLibraryDirs.map((d) => pathKey(d)))
      const seen = new Set<string>()
      const cleaned: string[] = []
      for (const rawItem of rawList) {
        assert(typeof rawItem === 'string', 'extraLibraryDirs entries must be strings')
        const trimmed = rawItem.trim()
        assert(trimmed.length > 0 && trimmed.length <= 1024, 'Chemin de dossier invalide.')
        assert(!trimmed.includes('\0'), 'Chemin de dossier invalide.')
        let accepted: string | null = null
        if (
          (pickedDownloadDirs.has(trimmed) || curSet.has(pathKey(trimmed))) &&
          isAbsolute(trimmed)
        ) {
          accepted = trimmed
        } else {
          accepted = normalizeLanUncPath(trimmed)
        }
        assert(
          accepted !== null,
          'Dossier non autorisé : utilisez « Choisir un dossier » ou un chemin réseau local (ex. \\\\192.168.1.6\\video).'
        )
        const key = pathKey(accepted)
        if (!seen.has(key)) {
          seen.add(key)
          cleaned.push(accepted)
        }
      }
      patch.extraLibraryDirs = cleaned
    }
    if ('filenameTemplate' in req)
      patch.filenameTemplate = requireString(req, 'filenameTemplate', 256)
    if ('theme' in req) {
      const t = requireString(req, 'theme', 16)
      assert(['dark', 'light', 'system'].includes(t), 'invalid theme')
      patch.theme = t as AppSettings['theme']
    }
    if ('diskSpaceWarningBytes' in req) {
      const v = requireInt(req, 'diskSpaceWarningBytes')
      assert(v >= 0, 'diskSpaceWarningBytes must be >= 0')
      patch.diskSpaceWarningBytes = v
    }
    if ('lastSeenVersion' in req)
      patch.lastSeenVersion = optionalString(req, 'lastSeenVersion', 32) ?? null
    // Reminder lead / recording padding (seconds). Clamp to sane bounds so a
    // bad value can't schedule a notification in the past or an absurd window.
    if ('reminderLeadSecs' in req) {
      const v = requireInt(req, 'reminderLeadSecs')
      assert(v >= 0 && v <= 3600, 'reminderLeadSecs out of range (0..3600)')
      patch.reminderLeadSecs = v
    }
    if ('recordPadBeforeSecs' in req) {
      const v = requireInt(req, 'recordPadBeforeSecs')
      assert(v >= 0 && v <= 3600, 'recordPadBeforeSecs out of range (0..3600)')
      patch.recordPadBeforeSecs = v
    }
    if ('recordPadAfterSecs' in req) {
      const v = requireInt(req, 'recordPadAfterSecs')
      assert(v >= 0 && v <= 3600, 'recordPadAfterSecs out of range (0..3600)')
      patch.recordPadAfterSecs = v
    }
    if ('qualityCheck' in req) {
      const v = optionalBoolean(req, 'qualityCheck')
      assert(v !== undefined, 'qualityCheck must be a boolean')
      patch.qualityCheck = v
    }
    if ('chunkedDownloads' in req) {
      const v = optionalBoolean(req, 'chunkedDownloads')
      assert(v !== undefined, 'chunkedDownloads must be a boolean')
      patch.chunkedDownloads = v
    }
    if ('downloadConnections' in req) {
      const v = requireInt(req, 'downloadConnections')
      // Hard ceiling: more would hammer the provider and risk the account.
      assert(v >= 1 && v <= 8, 'downloadConnections out of range (1..8)')
      patch.downloadConnections = v
    }
    if ('downloadBlockBytes' in req) {
      const v = requireInt(req, 'downloadBlockBytes')
      assert(
        v >= BLOCK_SIZE_MIN_BYTES && v <= BLOCK_SIZE_MAX_BYTES,
        'downloadBlockBytes out of range'
      )
      patch.downloadBlockBytes = v
    }
    if ('downloadUserAgent' in req) {
      const v = requireString(req, 'downloadUserAgent', 16)
      assert(v === 'browser' || v === 'player', 'invalid downloadUserAgent')
      patch.downloadUserAgent = v
    }
    if ('tvMode' in req) {
      const v = optionalBoolean(req, 'tvMode')
      assert(v !== undefined, 'tvMode must be a boolean')
      patch.tvMode = v
    }
    if ('remoteServerEnabled' in req) {
      const v = optionalBoolean(req, 'remoteServerEnabled')
      assert(v !== undefined, 'remoteServerEnabled must be a boolean')
      patch.remoteServerEnabled = v
    }
    if ('remoteServerPort' in req) {
      const v = requireInt(req, 'remoteServerPort')
      assert(
        v >= REMOTE_SERVER_MIN_PORT && v <= REMOTE_SERVER_MAX_PORT,
        `remoteServerPort out of range (${REMOTE_SERVER_MIN_PORT}..${REMOTE_SERVER_MAX_PORT})`
      )
      patch.remoteServerPort = v
    }
    if ('minimizeToTray' in req) {
      const v = optionalBoolean(req, 'minimizeToTray')
      assert(v !== undefined, 'minimizeToTray must be a boolean')
      patch.minimizeToTray = v
    }
    if ('remoteServerKeepAwake' in req) {
      const v = optionalBoolean(req, 'remoteServerKeepAwake')
      assert(v !== undefined, 'remoteServerKeepAwake must be a boolean')
      patch.remoteServerKeepAwake = v
    }
    if ('startInBackground' in req) {
      const v = optionalBoolean(req, 'startInBackground')
      assert(v !== undefined, 'startInBackground must be a boolean')
      patch.startInBackground = v
    }
    const prevSourceType = settingsRepo.getSettings().sourceType
    if ('sourceType' in req) {
      const v = requireString(req, 'sourceType', 16)
      assert(v === 'xtream' || v === 'm3u', 'invalid sourceType')
      patch.sourceType = v
    }
    if ('defaultSourceScope' in req) {
      const v = requireString(req, 'defaultSourceScope', 16)
      assert(v === 'master' || v === 'mix', 'invalid defaultSourceScope')
      patch.defaultSourceScope = v
    }
    const saved = settingsRepo.setSettings(patch)
    if (patch.extraLibraryDirs !== undefined) {
      // Immediately clean up scanned entries that belonged to a removed extra folder (never touches disk).
      const roots = [saved.downloadDir, ...saved.extraLibraryDirs].filter((d): d is string =>
        Boolean(d)
      )
      const busy = libraryBusyKeys()
      const staleIds = libraryRepo
        .listLibraryItems()
        .filter(
          (it) =>
            it.source === 'scan' &&
            !busy.has(pathKey(it.filePath)) &&
            !roots.some((r) => isPathInside(it.filePath, r))
        )
        .map((it) => it.id)
      libraryRepo.removeLibraryItems(staleIds)
    }
    if (patch.sourceType && patch.sourceType !== prevSourceType) {
      connectionsStore.syncMasterSourceType(patch.sourceType)
      clearAllCatalogCaches(connectionsStore.getMasterConnectionId())
    }
    refreshTvMode()
    if ('remoteServerEnabled' in patch || 'remoteServerPort' in patch) {
      void remoteServer.configure({
        enabled: saved.remoteServerEnabled,
        port: saved.remoteServerPort
      })
    }
    if ('remoteServerEnabled' in patch || 'remoteServerKeepAwake' in patch) {
      setSystemKeepAwake('remote-server', saved.remoteServerEnabled && saved.remoteServerKeepAwake)
    }
    if ('minimizeToTray' in patch || 'remoteServerEnabled' in patch) {
      syncAppTray()
    }
    if ('startInBackground' in patch && process.platform === 'win32') {
      const wasEnabled =
        app.getLoginItemSettings({ args: ['--tv'] }).openAtLogin ||
        app.getLoginItemSettings({ args: ['--background'] }).openAtLogin
      if (wasEnabled) {
        const activeArgs = [saved.startInBackground ? '--background' : '--tv']
        const otherArgs = [saved.startInBackground ? '--tv' : '--background']
        app.setLoginItemSettings({ openAtLogin: false, args: otherArgs })
        app.setLoginItemSettings({ openAtLogin: true, args: activeArgs })
      }
    }
    return ok(saved)
  },

  [InvokeChannels.PICK_DOWNLOAD_DIR]: async () => {
    const res = await dialog.showOpenDialog({ properties: ['openDirectory', 'createDirectory'] })
    if (res.canceled || res.filePaths.length === 0) return ok({ path: null })
    const chosen = res.filePaths[0]!
    pickedDownloadDirs.add(chosen)
    return ok({ path: chosen })
  },

  // ---------------- TMDB API key (encrypted secret) ----------------
  [InvokeChannels.TMDB_GET_STATUS]: () => ok(tmdbKey.getTmdbKeyStatus()),

  [InvokeChannels.TMDB_SET_KEY]: (req) => {
    assert(isObject(req), 'request must be an object')
    const key = requireString(req, 'key', 128)
    if (key.trim() && !tmdbKey.isEncryptionAvailable()) {
      return err(
        'UNKNOWN',
        'OS encryption (safeStorage) is unavailable; cannot store the key securely.'
      )
    }
    tmdbKey.setTmdbKey(key)
    householdChanged()
    return ok(tmdbKey.getTmdbKeyStatus())
  },

  [InvokeChannels.TMDB_CLEAR_KEY]: () => {
    tmdbKey.clearTmdbKey()
    householdChanged()
    return ok(tmdbKey.getTmdbKeyStatus())
  },

  // ---------------- catalogue (real: cache reads + provider refresh/getInfo) ----------------
  [InvokeChannels.CATALOG_LIST_CATEGORIES]: (req) =>
    ok(catalogRepo.listCategories(resolveRequestSourceIds(req))),

  [InvokeChannels.CATALOG_LIST_STREAMS]: (req) => {
    assert(isObject(req), 'request must be an object')
    const page = requireInt(req, 'page')
    const pageSize = requireInt(req, 'pageSize')
    const categoryId = optionalString(req, 'categoryId') ?? null
    return ok(
      catalogRepo.listStreams(
        {
          page,
          pageSize,
          categoryId,
          sortBy: (optionalString(req, 'sortBy') as never) ?? 'name',
          sortDir: (optionalString(req, 'sortDir') as never) ?? 'asc',
          lang: optionalLangFilter(req)
        },
        resolveRequestSourceIds(req)
      )
    )
  },

  [InvokeChannels.CATALOG_GET_INFO]: async (req) => {
    assert(isObject(req), 'request must be an object')
    const streamId = requireInt(req, 'streamId')
    const sourceId = resolveRequestSourceId(req)
    try {
      return ok(await getVodInfo(streamId, sourceId))
    } catch (e) {
      return fromXtreamError(e)
    }
  },

  [InvokeChannels.CATALOG_VERSIONS]: (req) => {
    assert(isObject(req), 'request must be an object')
    const sourceId = resolveRequestSourceId(req)
    const versions = catalogRepo.listVersions(
      requireInt(req, 'streamId'),
      sourceId,
      resolveRequestSourceIds(req)
    )
    const copies = versions.map((v) => ({ sourceId: v.sourceId ?? sourceId, id: v.streamId }))
    return ok({ versions, watched: titleChoicesRepo.lastPlayedAmong('movie', copies) })
  },

  [InvokeChannels.CATALOG_ANALYZE_FILE]: async (req) => {
    assert(isObject(req), 'request must be an object')
    const streamId = requireInt(req, 'streamId')
    const sourceId = resolveRequestSourceId(req)
    try {
      return ok(await analyzeMovieFile(streamId, sourceId))
    } catch (e) {
      return fromXtreamError(e)
    }
  },

  [InvokeChannels.CATALOG_CHECK_FILE]: async (req) => {
    assert(isObject(req), 'request must be an object')
    const streamId = requireInt(req, 'streamId')
    const manual = req.manual === true
    const sourceId = resolveRequestSourceId(req)
    try {
      return ok(await checkMovieFile(streamId, manual, sourceId))
    } catch (e) {
      return fromXtreamError(e)
    }
  },

  [InvokeChannels.CATALOG_SEARCH]: (req) => {
    assert(isObject(req), 'request must be an object')
    return ok(
      catalogRepo.searchStreams(
        {
          query: requireString(req, 'query', 256),
          categoryId: optionalString(req, 'categoryId') ?? null,
          page: requireInt(req, 'page'),
          pageSize: requireInt(req, 'pageSize'),
          sortBy: (optionalString(req, 'sortBy') as never) ?? 'name',
          sortDir: (optionalString(req, 'sortDir') as never) ?? 'asc',
          lang: optionalLangFilter(req)
        },
        resolveRequestSourceIds(req)
      )
    )
  },

  [InvokeChannels.CATALOG_REFRESH]: async (req) => {
    assert(isObject(req), 'request must be an object')
    const force = Boolean((req as { force?: unknown }).force)
    const sourceId = resolveRequestSourceId(req)
    try {
      const refresh = (): ReturnType<typeof refreshCatalog> => refreshCatalog(force, sourceId)
      return ok(
        await (optionalBoolean(req, 'groupLater') ? versionsRepo.groupingLater(refresh) : refresh())
      )
    } catch (e) {
      return fromXtreamError(e)
    }
  },

  [InvokeChannels.CATALOG_GROUPING_NEEDED]: () => {
    const updating = versionsRepo.updateUnderWay()
    return ok({ needed: updating || versionsRepo.ungrouped(getDb()).length > 0, updating })
  },

  [InvokeChannels.CATALOG_GROUP]: async () => {
    await versionsRepo.groupPending(getDb)
    return ok({ ok: true as const })
  },

  // ---------------- series (cache reads + provider refresh/getInfo) ----------------
  [InvokeChannels.SERIES_LIST_CATEGORIES]: (req) =>
    ok(seriesRepo.listCategories(resolveRequestSourceIds(req))),

  [InvokeChannels.SERIES_LIST]: (req) => {
    assert(isObject(req), 'request must be an object')
    return ok(
      seriesRepo.listSeries(
        {
          page: requireInt(req, 'page'),
          pageSize: requireInt(req, 'pageSize'),
          categoryId: optionalString(req, 'categoryId') ?? null,
          sortBy: (optionalString(req, 'sortBy') as never) ?? 'name',
          sortDir: (optionalString(req, 'sortDir') as never) ?? 'asc',
          lang: optionalLangFilter(req)
        },
        resolveRequestSourceIds(req)
      )
    )
  },

  [InvokeChannels.SERIES_VERSIONS]: (req) => {
    assert(isObject(req), 'request must be an object')
    const sourceId = resolveRequestSourceId(req)
    const versions = seriesRepo.listVersions(
      requireInt(req, 'seriesId'),
      sourceId,
      resolveRequestSourceIds(req)
    )
    const copies = versions.map((v) => ({ sourceId: v.sourceId ?? sourceId, id: v.seriesId }))
    return ok({ versions, watched: titleChoicesRepo.lastPlayedAmong('series', copies) })
  },

  [InvokeChannels.SERIES_GET_INFO]: async (req) => {
    assert(isObject(req), 'request must be an object')
    const seriesId = requireInt(req, 'seriesId')
    const sourceId = resolveRequestSourceId(req)
    try {
      return ok(await getSeriesInfo(seriesId, sourceId))
    } catch (e) {
      return fromXtreamError(e)
    }
  },

  [InvokeChannels.SERIES_EPISODE_NEIGHBORS]: async (req) => {
    assert(isObject(req), 'request must be an object')
    const seriesId = requireInt(req, 'seriesId')
    const sourceId = resolveRequestSourceId(req)
    try {
      const info = await getSeriesInfo(seriesId, sourceId)
      return ok({
        seriesName: info.name,
        cover: info.cover,
        ...episodeNeighbors(info, requireInt(req, 'episodeId'))
      })
    } catch (e) {
      return fromXtreamError(e)
    }
  },

  [InvokeChannels.SERIES_SEARCH]: (req) => {
    assert(isObject(req), 'request must be an object')
    return ok(
      seriesRepo.searchSeries(
        {
          query: requireString(req, 'query', 256),
          categoryId: optionalString(req, 'categoryId') ?? null,
          page: requireInt(req, 'page'),
          pageSize: requireInt(req, 'pageSize'),
          sortBy: (optionalString(req, 'sortBy') as never) ?? 'name',
          sortDir: (optionalString(req, 'sortDir') as never) ?? 'asc',
          lang: optionalLangFilter(req)
        },
        resolveRequestSourceIds(req)
      )
    )
  },

  [InvokeChannels.SERIES_REFRESH]: async (req) => {
    assert(isObject(req), 'request must be an object')
    const force = Boolean((req as { force?: unknown }).force)
    const sourceId = resolveRequestSourceId(req)
    try {
      const refresh = (): ReturnType<typeof refreshSeries> => refreshSeries(force, sourceId)
      return ok(
        await (optionalBoolean(req, 'groupLater') ? versionsRepo.groupingLater(refresh) : refresh())
      )
    } catch (e) {
      return fromXtreamError(e)
    }
  },

  // ---------------- live (cache reads + provider refresh + on-demand EPG) ----------------
  [InvokeChannels.LIVE_LIST_CATEGORIES]: (req) =>
    ok(liveRepo.listCategories(resolveRequestSourceIds(req))),

  [InvokeChannels.LIVE_LIST]: (req) => {
    assert(isObject(req), 'request must be an object')
    return ok(
      liveRepo.listChannels(
        {
          page: requireInt(req, 'page'),
          pageSize: requireInt(req, 'pageSize'),
          categoryId: optionalString(req, 'categoryId') ?? null,
          sortBy: (optionalString(req, 'sortBy') as never) ?? 'number',
          sortDir: (optionalString(req, 'sortDir') as never) ?? 'asc'
        },
        resolveRequestSourceIds(req)
      )
    )
  },

  [InvokeChannels.LIVE_NEIGHBORS]: (req) => {
    assert(isObject(req), 'request must be an object')
    return ok(liveRepo.channelNeighbors(requireInt(req, 'streamId'), resolveRequestSourceId(req)))
  },

  [InvokeChannels.LIVE_SEARCH]: (req) => {
    assert(isObject(req), 'request must be an object')
    return ok(
      liveRepo.searchChannels(
        {
          query: requireString(req, 'query', 256),
          categoryId: optionalString(req, 'categoryId') ?? null,
          page: requireInt(req, 'page'),
          pageSize: requireInt(req, 'pageSize'),
          sortBy: (optionalString(req, 'sortBy') as never) ?? 'name',
          sortDir: (optionalString(req, 'sortDir') as never) ?? 'asc'
        },
        resolveRequestSourceIds(req)
      )
    )
  },

  [InvokeChannels.LIVE_REFRESH]: async (req) => {
    assert(isObject(req), 'request must be an object')
    const force = Boolean((req as { force?: unknown }).force)
    const sourceId = resolveRequestSourceId(req)
    try {
      return ok(await refreshLive(force, sourceId))
    } catch (e) {
      return fromXtreamError(e)
    }
  },

  [InvokeChannels.LIVE_EPG]: async (req) => {
    assert(isObject(req), 'request must be an object')
    const streamId = requireInt(req, 'streamId')
    const limit = optionalNumber(req, 'limit')
    const sourceId = resolveRequestSourceId(req)
    try {
      return ok(await getShortEpg(streamId, limit && limit > 0 ? Math.trunc(limit) : 2, sourceId))
    } catch (e) {
      return fromXtreamError(e)
    }
  },

  [InvokeChannels.LIVE_SEARCH_GUIDE]: async (req) => {
    assert(isObject(req), 'request must be an object')
    const query = requireString(req, 'query', 200)
    const sourceIds = resolveRequestSourceIds(req)
    try {
      return ok(await searchGuide(query, 150, sourceIds))
    } catch (e) {
      return fromXtreamError(e)
    }
  },

  [InvokeChannels.LIVE_FULL_EPG]: async (req) => {
    assert(isObject(req), 'request must be an object')
    const streamId = requireInt(req, 'streamId')
    const sourceId = resolveRequestSourceId(req)
    try {
      return ok(await getFullEpg(streamId, sourceId))
    } catch (e) {
      return fromXtreamError(e)
    }
  },

  // ---------------- favorites (local, SQLite) ----------------
  [InvokeChannels.FAVORITES_LIST]: (req) => {
    assert(isObject(req), 'request must be an object')
    const kind = requireString(req, 'kind', 16)
    assert(kind === 'movie' || kind === 'series' || kind === 'live', 'invalid kind')
    return ok(favoritesRepo.listFavorites(kind))
  },

  [InvokeChannels.FAVORITES_ADD]: (req) => {
    assert(isObject(req), 'request must be an object')
    const kind = requireString(req, 'kind', 16)
    assert(kind === 'movie' || kind === 'series' || kind === 'live', 'invalid kind')
    favoritesRepo.addFavorite({
      sourceId: resolveRequestSourceId(req),
      kind,
      itemId: requireInt(req, 'itemId'),
      name: requireString(req, 'name', 512),
      image: optionalString(req, 'image', 2048) ?? null,
      containerExtension: optionalString(req, 'containerExtension', 16) ?? null,
      categoryId: optionalString(req, 'categoryId', 128) ?? null
    })
    return ok({ ok: true as const })
  },

  [InvokeChannels.FAVORITES_REMOVE]: (req) => {
    assert(isObject(req), 'request must be an object')
    const kind = requireString(req, 'kind', 16)
    assert(kind === 'movie' || kind === 'series' || kind === 'live', 'invalid kind')
    favoritesRepo.removeFavorite(kind, requireInt(req, 'itemId'), resolveRequestSourceId(req))
    return ok({ ok: true as const })
  },

  // ---------------- local recommendations (SQLite only) ----------------
  [InvokeChannels.RECO_FOR_YOU]: (req) => {
    const r = isObject(req) ? req : {}
    const kind = r.kind === 'movie' || r.kind === 'series' ? r.kind : undefined
    const limit = typeof r.limit === 'number' && Number.isInteger(r.limit) ? r.limit : undefined
    return ok(recoRepo.forYou({ kind, limit }, resolveRequestSourceIds(req)))
  },

  [InvokeChannels.RECO_SIMILAR]: (req) => {
    assert(isObject(req), 'request must be an object')
    const kind = requireRecoKind(req)
    const limit =
      typeof req.limit === 'number' && Number.isInteger(req.limit) ? req.limit : undefined
    return ok(
      recoRepo.similar(
        { kind, itemId: requireInt(req, 'itemId'), limit },
        resolveRequestSourceId(req)
      )
    )
  },

  [InvokeChannels.RECO_DISMISS]: (req) => {
    assert(isObject(req), 'request must be an object')
    recoRepo.dismiss(
      requireRecoKind(req),
      requireInt(req, 'itemId'),
      resolveRequestSourceId(req)
    )
    return ok({ ok: true as const })
  },

  [InvokeChannels.RECO_RESET_DISMISSED]: () => ok({ cleared: recoRepo.resetDismissed() }),

  // ---------------- watch progress (local, SQLite) ----------------
  [InvokeChannels.PROGRESS_LIST]: () => ok(progressRepo.listProgress()),

  [InvokeChannels.PROGRESS_CLEAR]: (req) => {
    assert(isObject(req), 'request must be an object')
    // « Retirer de la reprise » : what is « Vu » stays « Vu ».
    progressRepo.removeProgress(
      requireProgressKind(req),
      requireInt(req, 'itemId'),
      resolveRequestSourceId(req),
      { resumeOnly: true }
    )
    householdProgressChanged()
    return ok({ ok: true as const })
  },

  [InvokeChannels.PROGRESS_SET_WATCHED]: (req) => {
    assert(isObject(req), 'request must be an object')
    const kind = requireProgressKind(req)
    const itemId = requireInt(req, 'itemId')
    const sourceId = resolveRequestSourceId(req)
    if (optionalBoolean(req, 'watched') === false) {
      // A resume point another device of the household made since stays.
      progressRepo.removeProgress(kind, itemId, sourceId, { markOnly: true })
    } else {
      progressRepo.saveProgress({
        sourceId,
        kind,
        itemId,
        positionSecs: 0,
        durationSecs: null,
        watched: true,
        name: requireString(req, 'name', 512),
        image: optionalString(req, 'image', 2048) ?? null,
        containerExtension: optionalString(req, 'containerExtension', 16) ?? null,
        seriesId: optionalNumber(req, 'seriesId') ?? null
      })
    }
    householdProgressChanged()
    return ok({ ok: true as const })
  },

  // ---------------- reminders / scheduled recordings (local, SQLite) ----------------
  [InvokeChannels.REMINDERS_LIST]: () => ok(remindersRepo.listReminders()),

  [InvokeChannels.REMINDERS_ADD]: (req) => {
    assert(isObject(req), 'request must be an object')
    const mode = requireString(req, 'mode', 16)
    assert(
      mode === 'notify' || mode === 'record' || mode === 'notify_record',
      'invalid reminder mode'
    )
    const startSecs = requireInt(req, 'startSecs')
    const endSecs = requireInt(req, 'endSecs')
    assert(startSecs > 0 && endSecs > 0, 'start/end must be positive epoch seconds')
    assert(endSecs > startSecs, 'end must be after start')
    // Resolve lead from the request or the user's default; clamp to sane bounds.
    const settings = settingsRepo.getSettings()
    const rawLead = optionalNumber(req, 'leadSecs')
    const leadSecs =
      rawLead === undefined
        ? settings.reminderLeadSecs
        : Math.max(0, Math.min(3600, Math.trunc(rawLead)))
    const addReq: AddReminderRequest & { leadSecs: number } = {
      streamId: requireInt(req, 'streamId'),
      channelName: requireString(req, 'channelName', 512),
      channelIcon: optionalString(req, 'channelIcon', 2048) ?? null,
      epgId: optionalString(req, 'epgId', 128) ?? null,
      title: requireString(req, 'title', 512),
      description: optionalString(req, 'description', 4096) ?? null,
      startSecs,
      endSecs,
      mode: mode as ReminderMode,
      leadSecs
    }
    const reminder = remindersRepo.addReminder(addReq)
    // Run a tick soon so a reminder added for an imminent programme fires.
    reminderScheduler.kick()
    return ok(reminder)
  },

  [InvokeChannels.REMINDERS_CANCEL]: (req) => {
    assert(isObject(req), 'request must be an object')
    const id = requireInt(req, 'id')
    // Drop any pending conflict prompt for this reminder (so its 30 s timeout
    // can't later resurrect a canceled row to `conflict`), and stop an
    // in-progress recording, before marking it canceled.
    reminderScheduler.cancelConflict(id)
    recordingController.stop(id)
    const reminder = remindersRepo.cancelReminder(id)
    if (!reminder) return err('NOT_FOUND', `Rappel ${id} introuvable`)
    return ok(reminder)
  },

  [InvokeChannels.RECORDING_RESOLVE_CONFLICT]: (req) => {
    assert(isObject(req), 'request must be an object')
    const reminderId = requireInt(req, 'reminderId')
    const resolution = requireString(req, 'resolution', 32)
    assert(
      resolution === 'keepPlayback' || resolution === 'switchToRecording',
      'invalid conflict resolution'
    )
    reminderScheduler.resolveConflict(reminderId, resolution)
    return ok({ ok: true as const })
  },

  // ---------------- journal (lightweight app logs) ----------------
  [InvokeChannels.LOGS_GET]: (req) => {
    assert(isObject(req), 'request must be an object')
    const limit = optionalNumber(req, 'limit')
    const level = optionalString(req, 'level', 8)
    assert(
      level === undefined ||
        level === 'all' ||
        level === 'info' ||
        level === 'warn' ||
        level === 'error',
      'invalid log level'
    )
    return ok(appLog.list({ limit, level: level as 'all' | 'info' | 'warn' | 'error' | undefined }))
  },

  [InvokeChannels.LOGS_COPY]: (req) => {
    assert(req === undefined || isObject(req), 'request must be an object')
    const limit = optionalNumber(req, 'limit')
    const level = optionalString(req, 'level', 8)
    assert(
      level === undefined || level === 'all' || level === 'info' || level === 'warn' || level === 'error',
      'invalid log level'
    )
    const entries = appLog.list({
      limit,
      level: level as 'all' | 'info' | 'warn' | 'error' | undefined
    })
    if (entries.length === 0) {
      return err('INVALID_INPUT', 'Aucune entrée de journal à copier.')
    }
    const text = entries
      .map(
        (e) =>
          `${new Date(e.tsMs).toISOString()} ${e.level.toUpperCase()} [${e.scope}] ${e.message}`
      )
      .join('\n')
    clipboard.writeText(text)
    return ok({ count: entries.length })
  },

  [InvokeChannels.LOGS_CLEAR]: () => {
    appLog.clear()
    return ok({ ok: true as const })
  },

  [InvokeChannels.LOGS_OPEN_FOLDER]: async () => {
    const dir = appLog.logDir()
    if (!dir) return err('UNKNOWN', 'Dossier des journaux indisponible.')
    await shell.openPath(dir)
    return ok({ ok: true as const })
  },

  [InvokeChannels.LOGS_WRITE]: (req) => {
    assert(isObject(req), 'request must be an object')
    const level = requireString(req, 'level', 8)
    assert(level === 'info' || level === 'warn' || level === 'error', 'invalid log level')
    const scope = requireString(req, 'scope', 32)
    const message = requireString(req, 'message', 2000)
    // Prefix renderer scopes so main-side scopes can't be spoofed in the viewer.
    appLog[level as 'info' | 'warn' | 'error'](`ui:${scope}`, message)
    return ok({ ok: true as const })
  },

  [InvokeChannels.FEEDBACK_SEND]: async (req) => {
    assert(isObject(req), 'request must be an object')
    const rawCat = optionalString(req, 'category', 16)
    const category = isFeedbackCategory(rawCat) ? rawCat : 'other'
    const title = optionalString(req, 'title', 120)
    const message = requireString(req, 'message', 4000)
    const includeLogs = req.includeLogs !== false
    const rawSource = optionalString(req, 'source', 32)
    const source = isFeedbackSource(rawSource) ? rawSource : 'app-pc'
    const st = playerController.getStatus()
    const remoteActs = remoteServer.getStatus().activities
    const ctxParts: string[] = []
    if (st.state !== 'idle') {
      ctxParts.push(`PC (${st.state}, ${st.source ?? 'inconnu'})`)
    }
    for (const act of remoteActs) {
      ctxParts.push(
        `${act.device === 'samsung' ? 'TV Samsung' : 'Téléphone'} (${act.state}, ${act.live ? 'direct' : act.local ? 'local' : 'streaming'})`
      )
    }
    try {
      const outcome = await submitFeedback(
        { category, title, message, includeLogs, source },
        {
          appVersion: app.getVersion(),
          playbackContext: ctxParts.length > 0 ? ctxParts.join(' ; ') : 'aucune lecture',
          logs: includeLogs ? appLog.list({ limit: 30, level: 'all' }) : undefined
        }
      )
      appLog.info(
        'app',
        outcome.mode === 'relay'
          ? `Retour utilisateur envoyé (GitHub Issue #${outcome.issueNumber ?? '?'})`
          : 'Retour utilisateur préparé (mode secours GitHub)'
      )
      return ok(outcome)
    } catch (e) {
      return err('INVALID_INPUT', e instanceof Error ? e.message : String(e))
    }
  },

  // ---------------- downloads (real engine via DownloadManager) ----------------
  [InvokeChannels.DOWNLOAD_ADD]: (req) => {
    assert(isObject(req), 'request must be an object')
    const settings = settingsRepo.getSettings()
    if (!settings.downloadDir) {
      return err('INVALID_INPUT', 'No download directory configured. Set one in settings first.')
    }
    const sourceId = resolveRequestSourceId(req)
    if (!hasSourceCredentials(sourceId) && !credentials.getCredentialsStatus().hasCredentials) {
      return err('NOT_CONNECTED', 'No IPTV credentials configured. Add them in settings first.')
    }
    const streamId = requireInt(req, 'streamId')
    const name = requireString(req, 'name', 512)
    const ext = requireString(req, 'containerExtension', 16)
    const kind: 'movie' | 'series' = optionalString(req, 'kind') === 'series' ? 'series' : 'movie'
    const rawExt = ext.replace(/[^a-z0-9]/gi, '').toLowerCase()
    const cleanExt = ALLOWED_VIDEO_EXT_RE.test(rawExt) ? rawExt : 'mkv'
    const rawFileName = optionalString(req, 'fileName')
    const fileName =
      rawFileName && new RegExp(`\\.${cleanExt}$`, 'i').test(rawFileName)
        ? rawFileName
        : `${name}.${cleanExt}`
    const safeName = sanitizeFileName(fileName)
    const destDir = joinPath(settings.downloadDir, downloadSubfolder(kind))
    const destPath = assertPathWithin(joinPath(destDir, safeName), settings.downloadDir)
    const item = downloadManager.add({
      sourceId,
      streamId,
      kind,
      name,
      containerExtension: cleanExt,
      fileName: safeName,
      destPath,
      // Kept for the Bibliothèque (poster, series grouping); all optional.
      image: optionalString(req, 'image', 2048) ?? null,
      seriesId: optionalNumber(req, 'seriesId'),
      seriesName: optionalString(req, 'seriesName', 512),
      season: optionalNumber(req, 'season'),
      episodeNum: optionalNumber(req, 'episodeNum')
    })
    return ok(item)
  },

  [InvokeChannels.DOWNLOAD_LIST]: () => ok(downloadManager.list()),

  [InvokeChannels.LIBRARY_LIST]: async () => {
    const { downloadDir, extraLibraryDirs } = settingsRepo.getSettings()
    const checkDir = async (dir: string): Promise<boolean> => {
      try {
        await access(dir)
        return true
      } catch {
        return false
      }
    }
    // Check only the configured root folders asynchronously (NEVER per-file existsSync over SMB).
    const [dlReachable, extraReachable] = await Promise.all([
      downloadDir ? checkDir(downloadDir) : Promise.resolve(true),
      Promise.all(extraLibraryDirs.map(async (d) => ({ dir: d, ok: await checkDir(d) })))
    ])
    const folderMissing = !!downloadDir && !dlReachable
    const missingExtraDirs = extraReachable.filter((x) => !x.ok).map((x) => x.dir)

    const items = libraryRepo.listLibraryItems().map((it) =>
      isReadOnlyLibraryPath(it.filePath, downloadDir, extraLibraryDirs)
        ? { ...it, readOnly: true }
        : it
    )
    let freeBytes: number | null = null
    if (downloadDir && !folderMissing) {
      try {
        const fsStat = await statfs(downloadDir)
        freeBytes = fsStat.bavail * fsStat.bsize
      } catch {
        freeBytes = null
      }
    }
    const usedBytes = items.reduce((sum, it) => sum + (it.sizeBytes ?? 0), 0)
    // Files whose tracks are unknown (new, found by « Actualiser »): read them in the background.
    kickLibraryProbe()
    return ok({
      items,
      freeBytes,
      usedBytes,
      folderMissing,
      ...(missingExtraDirs.length > 0 ? { missingExtraDirs } : {})
    })
  },

  [InvokeChannels.LIBRARY_REFRESH]: async () => {
    const { downloadDir, extraLibraryDirs } = settingsRepo.getSettings()
    if (!downloadDir && extraLibraryDirs.length === 0) {
      return err('INVALID_INPUT', 'Aucun dossier configuré (Réglages → Téléchargements).')
    }
    const result = await refreshLibraryCatalog('manuel')
    return ok(result)
  },

  [InvokeChannels.LIBRARY_DELETE]: async (req) => {
    assert(isObject(req), 'request must be an object')
    const id = requireInt(req, 'id')
    const { downloadDir, extraLibraryDirs } = settingsRepo.getSettings()
    const targetItem = libraryRepo.getLibraryItem(id)
    if (targetItem && isReadOnlyLibraryPath(targetItem.filePath, downloadDir, extraLibraryDirs)) {
      return err(
        'INVALID_INPUT',
        'Ce fichier provient d’un dossier en lecture seule (serveur) et ne peut pas être supprimé depuis TV2026.'
      )
    }
    const busy = libraryBusyKeys()
    const outcome = await removeLibraryFile(id, {
      getItem: libraryRepo.getLibraryItem,
      resolveFile: resolveLibraryFile,
      isBusy: (key) => busy.has(key) || libraryBusyKeys().has(key),
      trash: (p) => shell.trashItem(p),
      removeRow: (rowId) => libraryRepo.removeLibraryItems([rowId])
    })
    if (outcome.code) return err(outcome.code, outcome.message ?? 'Suppression impossible.')
    appLog.info('library', 'Fichier mis à la Corbeille depuis la bibliothèque')
    return ok(undefined)
  },

  [InvokeChannels.DOWNLOAD_PAUSE]: (req) => {
    assert(isObject(req), 'request must be an object')
    const id = requireInt(req, 'id')
    const item = downloadManager.pause(id)
    if (!item) return err('NOT_FOUND', `Download ${id} not found`)
    return ok(item)
  },

  [InvokeChannels.DOWNLOAD_RESUME]: (req) => {
    assert(isObject(req), 'request must be an object')
    const id = requireInt(req, 'id')
    const item = downloadManager.resume(id)
    if (!item) return err('NOT_FOUND', `Download ${id} not found`)
    return ok(item)
  },

  [InvokeChannels.DOWNLOAD_CANCEL]: (req) => {
    assert(isObject(req), 'request must be an object')
    const id = requireInt(req, 'id')
    const item = downloadManager.cancel(id)
    if (!item) return err('NOT_FOUND', `Download ${id} not found`)
    return ok(item)
  },

  [InvokeChannels.DOWNLOAD_REORDER]: (req) => {
    assert(isObject(req), 'request must be an object')
    const ids = (req as { orderedIds?: unknown }).orderedIds
    assert(Array.isArray(ids) && ids.every((n) => Number.isInteger(n)), 'orderedIds must be int[]')
    return ok(downloadManager.reorder(ids as number[]))
  },

  [InvokeChannels.DOWNLOAD_RETRY_ALL]: () => ok({ restarted: downloadManager.retryAllFailed() }),

  [InvokeChannels.DOWNLOAD_CLEAR_COMPLETED]: () =>
    ok({ removed: downloadManager.clearCompleted() }),

  [InvokeChannels.DOWNLOAD_LOCAL_PATH]: async (req) => {
    assert(isObject(req), 'request must be an object')
    const streamId = requireInt(req, 'streamId')
    const kind: 'movie' | 'series' = optionalString(req, 'kind') === 'series' ? 'series' : 'movie'
    const sourceId = resolveRequestSourceId(req)
    const recorded = downloadsRepo.getCompletedPath(streamId, kind, sourceId)
    const entry = libraryRepo.findLibraryItemByStream(
      streamId,
      kind === 'series' ? 'episode' : 'movie'
    )
    // Tracks read from the file in the background (Bibliothèque), if known.
    const tracks = entry?.tracks ?? null
    // Only report a path if a completed download is recorded AND the file is
    // still present on disk; otherwise the caller falls back to streaming.
    if (recorded && existsSync(recorded)) return ok({ path: recorded, tracks })
    // A file of the Bibliothèque found by « Actualiser » (copied by hand): same
    // checks as playing it from the Bibliothèque.
    const file = entry ? await resolveLibraryFile(entry.filePath) : null
    return ok({ path: file, tracks: file ? tracks : null })
  },

  [InvokeChannels.DOWNLOAD_COMPLETED_IDS]: () =>
    ok({ ids: downloadsRepo.listCompletedStreamIds() }),

  [InvokeChannels.DOWNLOAD_FIND_SOURCE]: (req) => {
    assert(isObject(req), 'request must be an object')
    const streamId = requireInt(req, 'streamId')
    const sourceId = resolveRequestSourceId(req)
    if (optionalString(req, 'kind') === 'series') {
      const series = seriesRepo.findSeriesByEpisode(streamId, sourceId)
      return ok(series ? { kind: 'series' as const, series } : null)
    }
    const stream = catalogRepo.getStream(streamId, sourceId)
    return ok(stream ? { kind: 'movie' as const, stream } : null)
  },

  // ---------------- player (real: drives mpv via PlayerController) ----------------
  [InvokeChannels.PLAYER_PLAY]: async (req) => {
    assert(isObject(req), 'request must be an object')
    const kind = requireString(req, 'kind', 16)
    assert(kind === 'local' || kind === 'stream', 'kind must be "local" or "stream"')
    const sourceId = resolveRequestSourceId(req)
    const playReq: PlayRequest = {
      sourceId,
      kind: kind as PlaySourceKind,
      mediaKind: ((): PlayMediaKind => {
        const m = optionalString(req, 'mediaKind')
        return m === 'series' || m === 'live' || m === 'archive' ? m : 'movie'
      })(),
      filePath: optionalString(req, 'filePath'),
      streamId: optionalNumber(req, 'streamId'),
      containerExtension: optionalString(req, 'containerExtension', 16),
      title: optionalString(req, 'title', 512),
      startSecs: optionalNumber(req, 'startSecs'),
      image: optionalString(req, 'image', 2048) ?? null,
      seriesId: optionalNumber(req, 'seriesId')
    }
    if (playReq.mediaKind === 'archive') {
      assert(kind === 'stream', 'a catch-up is always streamed')
      assert(isObject(req.archive), 'archive is required for a catch-up')
      playReq.archive = {
        start: requireString(req.archive, 'start', 32),
        durationMin: requireNumber(req.archive, 'durationMin')
      }
    }
    const libraryId = optionalNumber(req, 'libraryId')
    if (kind === 'local' && libraryId !== undefined) {
      // Bibliothèque: the path comes from the database, checked on disk now
      // (exists, not a link) — the renderer sends no path.
      const entry = libraryRepo.getLibraryItem(Math.trunc(libraryId))
      const filePath = entry ? await resolveLibraryFile(entry.filePath) : null
      if (!filePath) {
        return err('NOT_FOUND', 'Fichier introuvable : il a peut-être été déplacé ou supprimé.')
      }
      playReq.filePath = filePath
      playReq.libraryId = entry!.id
      // Its progress is saved under the source the file comes from; an unknown one stays
      // unknown (never the Master), as `fileProgress` reads it back.
      playReq.sourceId = entry!.sourceId
      return ok(await playerController.play(playReq))
    }
    if (kind === 'local') {
      assert(playReq.filePath !== undefined, 'filePath is required for local playback')
      // Security: the renderer may only play files inside the configured download
      // directory or read-only extra library directories.
      const { downloadDir, extraLibraryDirs } = settingsRepo.getSettings()
      const allowedRoots = [downloadDir, ...extraLibraryDirs].filter((d): d is string => Boolean(d))
      if (allowedRoots.length === 0) {
        return err(
          'INVALID_INPUT',
          'Aucun dossier de téléchargement n’est configuré : impossible de lire le fichier local (Réglages → Téléchargements).'
        )
      }
      let confined: string | null = null
      for (const root of allowedRoots) {
        try {
          confined = assertPathWithin(playReq.filePath, root)
          break
        } catch {
          // try next configured root
        }
      }
      if (!confined) {
        return err(
          'INVALID_INPUT',
          'Ce fichier n’est pas dans un dossier configuré : lecture refusée. Vérifiez les dossiers dans Réglages → Téléchargements.'
        )
      }
      playReq.filePath = confined
    } else {
      assert(playReq.streamId !== undefined, 'streamId is required for stream playback')
      if (!hasSourceCredentials(sourceId) && !credentials.getCredentialsStatus().hasCredentials) {
        return err('NOT_CONNECTED', 'No IPTV credentials configured. Add them in settings first.')
      }
    }
    return ok(await playerController.play(playReq))
  },

  [InvokeChannels.PLAYER_PAUSE]: async () => ok(await playerController.pause()),
  [InvokeChannels.PLAYER_RESUME]: async () => ok(await playerController.resume()),
  [InvokeChannels.PLAYER_STOP]: async () => ok(await playerController.stopFromUser()),

  [InvokeChannels.PLAYER_SEEK]: async (req) => {
    assert(isObject(req), 'request must be an object')
    return ok(await playerController.seek({ positionSecs: requireNumber(req, 'positionSecs') }))
  },

  [InvokeChannels.PLAYER_VOLUME]: async (req) => {
    assert(isObject(req), 'request must be an object')
    return ok(
      await playerController.setVolume({
        volume: requireNumber(req, 'volume'),
        muted: optionalBoolean(req, 'muted')
      })
    )
  },

  [InvokeChannels.PLAYER_FULLSCREEN]: async (req) => {
    assert(isObject(req), 'request must be an object')
    return ok(
      await playerController.setFullscreen({
        fullscreen: optionalBoolean(req, 'fullscreen') ?? false
      })
    )
  },

  [InvokeChannels.PLAYER_STATUS]: () => ok(playerController.getStatus()),

  [InvokeChannels.PLAYER_CYCLE_SUBTITLE]: async () => ok(await playerController.cycleSubtitle()),
  [InvokeChannels.PLAYER_CYCLE_AUDIO]: async () => ok(await playerController.cycleAudio()),

  [InvokeChannels.PLAYER_VIDEO_FRONT]: async () => {
    await playerController.restoreVideoToFront()
    return ok({ ok: true as const })
  },

  [InvokeChannels.PLAYER_REMOTE_KEY]: async (req) => {
    assert(isObject(req), 'request must be an object')
    assert(isMpvRemoteKey(req.key), 'invalid remote key')
    await playerController.relayKey(req.key)
    return ok({ ok: true as const })
  },

  [InvokeChannels.PLAYER_SET_SUBTITLE_VISIBLE]: async (req) => {
    assert(isObject(req), 'request must be an object')
    const visible = optionalBoolean(req, 'visible')
    assert(visible !== undefined, 'visible is required')
    return ok(await playerController.setSubtitleVisible(visible))
  },

  [InvokeChannels.PLAYER_START_RECORDING]: async (req) => {
    assert(isObject(req), 'request must be an object')
    const settings = settingsRepo.getSettings()
    if (!settings.downloadDir) {
      return err(
        'INVALID_INPUT',
        'Aucun dossier de téléchargement configuré pour l’enregistrement.'
      )
    }
    if (!playerController.canRecord()) {
      return err('INVALID_INPUT', 'Aucune lecture en direct en cours à enregistrer.')
    }
    // Sanitized, timestamped .ts path inside the Live subfolder, confined to the
    // download dir (shared with the scheduled recorder — see buildLiveRecordingPath).
    const filePath = buildLiveRecordingPath(
      settings.downloadDir,
      optionalString(req, 'name', 512) ?? 'Enregistrement'
    )
    return ok(await playerController.startRecording(filePath))
  },

  [InvokeChannels.PLAYER_STOP_RECORDING]: async () => ok(await playerController.stopRecording()),

  // ---------------- phone remote-control server (LAN) ----------------
  [InvokeChannels.REMOTE_SERVER_STATUS]: () => ok(remoteServer.getStatus()),
  [InvokeChannels.REMOTE_SERVER_REGENERATE_TOKEN]: () => ok(remoteServer.regenerateToken()),
  [InvokeChannels.REMOTE_SERVER_STOP_ACTIVITY]: (req) => {
    assert(
      isObject(req) &&
        (req.device === 'samsung' || req.device === 'phone' || req.device === 'all'),
      'invalid remote device'
    )
    return ok(remoteServer.stopRemoteActivity(req.device))
  },

  // ---------------- « Appareils de la maison » ----------------
  [InvokeChannels.HOUSEHOLD_STATUS]: () => ok(household().status()),
  [InvokeChannels.HOUSEHOLD_START_PAIRING]: () =>
    householdCall(() => {
      household().startPairing()
    }),
  [InvokeChannels.HOUSEHOLD_CANCEL_PAIRING]: () => householdCall(() => household().cancelPairing()),
  [InvokeChannels.HOUSEHOLD_JOIN]: (req) => {
    assert(isObject(req), 'invalid request')
    const code = requireString(req, 'code', 16)
    return householdCall(async () => {
      await household().join(code)
    })
  },
  [InvokeChannels.HOUSEHOLD_LEAVE]: () => householdCall(() => household().leave()),
  [InvokeChannels.HOUSEHOLD_FORGET]: (req) => {
    assert(isObject(req), 'invalid request')
    const peerId = requireString(req, 'peerId', 128)
    return householdCall(() => household().forget(peerId))
  },
  [InvokeChannels.HOUSEHOLD_SYNC_NOW]: () =>
    householdCall(async () => {
      await household().syncNow()
    })
}

/**
 * Runs one « Appareils de la maison » action and answers with the new status. A refusal
 * meant for the person (wrong code, no device found…) keeps its own wording.
 */
async function householdCall(action: () => void | Promise<void>): Promise<Result<HouseholdStatus>> {
  try {
    await action()
    return ok(household().status())
  } catch (e) {
    if (e instanceof SyncError) return err('INVALID_INPUT', e.message)
    throw e
  }
}

let inFlightLibraryScan: Promise<LibraryRefreshResult> | null = null

/**
 * Scan all configured library roots (downloadDir + read-only NAS extra folders)
 * into SQLite. Deduplicated: concurrent callers (startup scan + manual Actualiser)
 * share the same in-flight scan instead of walking SMB twice.
 */
export function refreshLibraryCatalog(trigger: 'démarrage' | 'manuel' = 'manuel'): Promise<LibraryRefreshResult> {
  if (inFlightLibraryScan) return inFlightLibraryScan
  const run = (async (): Promise<LibraryRefreshResult> => {
    const t0 = Date.now()
    const { downloadDir, extraLibraryDirs } = settingsRepo.getSettings()
    if (!downloadDir && extraLibraryDirs.length === 0) {
      return { added: 0, removed: 0, folderMissing: false }
    }
    const masterSourceId = connectionsStore.getMasterConnectionId()
    const seriesByName = new Map<
      string,
      { seriesId: number; image: string | null; sourceId?: string }[]
    >()
    for (const s of seriesRepo.listSeriesNames()) {
      const key = normalizeForSearch(s.name)
      const list = seriesByName.get(key) ?? []
      list.push({ seriesId: s.seriesId, image: s.cover, sourceId: s.sourceId })
      seriesByName.set(key, list)
    }
    const result = await scanLibrary({
      downloadDir,
      extraDirs: extraLibraryDirs,
      busyKeys: libraryBusyKeys(),
      movieIndex: buildMovieIndex(catalogRepo.listMovieCandidates()),
      masterSourceId,
      findSeries: (name) => {
        const found = seriesByName.get(normalizeForSearch(name)) ?? []
        if (found.length === 0) return null
        if (found.length === 1) return found[0]!
        const best = [...found].sort((a, b) => {
          const aImg = a.image ? 1 : 0
          const bImg = b.image ? 1 : 0
          if (aImg !== bImg) return bImg - aImg
          const aMaster = a.sourceId === masterSourceId ? 1 : 0
          const bMaster = b.sourceId === masterSourceId ? 1 : 0
          if (aMaster !== bMaster) return bMaster - aMaster
          return a.seriesId - b.seriesId
        })[0]!
        return { seriesId: best.seriesId, image: best.image }
      },
      repo: {
        list: libraryRepo.listLibraryItems,
        upsert: libraryRepo.upsertLibraryItem,
        updateSize: libraryRepo.updateLibraryItemSize,
        remove: libraryRepo.removeLibraryItems,
        runInTransaction: libraryRepo.runLibraryTransaction
      }
    })
    kickLibraryPosters()
    const elapsedMs = Date.now() - t0
    appLog.info(
      'library',
      `Actualiser (${trigger}) : ${result.added} ajouté(s), ${result.removed} retiré(s) en ${elapsedMs} ms`
    )
    return result
  })()
  inFlightLibraryScan = run
  void run.finally(() => {
    if (inFlightLibraryScan === run) inFlightLibraryScan = null
  })
  return run
}

/** Files being played, recorded or downloaded right now (pathKey). */
function libraryBusyKeys(): Set<string> {
  const paths: (string | null | undefined)[] = [
    playerController.currentLocalFile(),
    playerController.getStatus().recordingPath,
    recordingController.activePath(),
    ...downloadManager
      .list()
      .filter(
        (d) =>
          d.status === 'downloading' ||
          d.status === 'retrying' ||
          d.status === 'queued' ||
          d.status === 'paused'
      )
      .map((d) => d.destPath)
  ]
  return new Set(paths.filter((p): p is string => !!p).map((p) => pathKey(p)))
}
