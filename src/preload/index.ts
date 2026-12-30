/**
 * Preload — the ONLY bridge between renderer and main.
 *
 * Exposes a typed `window.api` (RendererApi) via contextBridge. The renderer has
 * no Node integration; everything goes through these whitelisted methods which
 * forward to ipcRenderer.invoke / subscribe to a fixed set of event channels.
 *
 * Event subscriptions are guarded: only channels in ALL_EVENT_CHANNELS are
 * allowed, and listeners receive only the payload (never the raw IpcEvent).
 */

import { contextBridge, ipcRenderer } from 'electron'
import type {
  RendererApi,
  Unsubscribe,
  IpcResponse,
  Result,
  EventChannel,
  EventPayload
} from '@shared/index'
import { InvokeChannels, EventChannels, ALL_EVENT_CHANNELS } from '@shared/index'

/** Untyped invoke wrapper; call sites cast to the contract response type. */
function invoke(channel: string, request?: unknown): Promise<unknown> {
  return ipcRenderer.invoke(channel, request)
}

/** Typed event subscription with channel allowlist + auto-cleanup. */
function subscribe<C extends EventChannel>(
  channel: C,
  cb: (payload: EventPayload<C>) => void
): Unsubscribe {
  if (!ALL_EVENT_CHANNELS.includes(channel)) {
    throw new Error(`Refusing to subscribe to non-whitelisted channel: ${channel}`)
  }
  const listener = (_event: unknown, payload: EventPayload<C>): void => cb(payload)
  ipcRenderer.on(channel, listener as never)
  return () => ipcRenderer.removeListener(channel, listener as never)
}

const api: RendererApi = {
  app: {
    info: () =>
      invoke(InvokeChannels.APP_INFO) as Promise<
        Result<IpcResponse<typeof InvokeChannels.APP_INFO>>
      >,
    checkForUpdates: () =>
      invoke(InvokeChannels.APP_CHECK_UPDATES) as Promise<
        Result<IpcResponse<typeof InvokeChannels.APP_CHECK_UPDATES>>
      >,
    downloadUpdate: () =>
      invoke(InvokeChannels.APP_DOWNLOAD_UPDATE) as Promise<
        Result<IpcResponse<typeof InvokeChannels.APP_DOWNLOAD_UPDATE>>
      >,
    installUpdate: () =>
      invoke(InvokeChannels.APP_INSTALL_UPDATE) as Promise<
        Result<IpcResponse<typeof InvokeChannels.APP_INSTALL_UPDATE>>
      >,
    getUpdateState: () =>
      invoke(InvokeChannels.APP_GET_UPDATE_STATE) as Promise<
        Result<IpcResponse<typeof InvokeChannels.APP_GET_UPDATE_STATE>>
      >,
    onUpdateStatus: (cb) => subscribe(EventChannels.UPDATE_STATUS, cb),
    power: (req) =>
      invoke(InvokeChannels.APP_POWER, req) as Promise<
        Result<IpcResponse<typeof InvokeChannels.APP_POWER>>
      >,
    getLoginItem: () =>
      invoke(InvokeChannels.APP_LOGIN_ITEM_GET) as Promise<
        Result<IpcResponse<typeof InvokeChannels.APP_LOGIN_ITEM_GET>>
      >,
    setLoginItem: (req) =>
      invoke(InvokeChannels.APP_LOGIN_ITEM_SET, req) as Promise<
        Result<IpcResponse<typeof InvokeChannels.APP_LOGIN_ITEM_SET>>
      >,
    getTvMode: () =>
      invoke(InvokeChannels.APP_TV_MODE_GET) as Promise<
        Result<IpcResponse<typeof InvokeChannels.APP_TV_MODE_GET>>
      >,
    onTvMode: (cb) => subscribe(EventChannels.APP_TV_MODE, cb),
    onBack: (cb) => subscribe(EventChannels.APP_BACK, () => cb())
  },

  connection: {
    test: () =>
      invoke(InvokeChannels.CONNECTION_TEST) as Promise<
        Result<IpcResponse<typeof InvokeChannels.CONNECTION_TEST>>
      >,
    list: () =>
      invoke(InvokeChannels.CONNECTIONS_LIST) as Promise<
        Result<IpcResponse<typeof InvokeChannels.CONNECTIONS_LIST>>
      >,
    save: (input) =>
      invoke(InvokeChannels.CONNECTIONS_SAVE, input) as Promise<
        Result<IpcResponse<typeof InvokeChannels.CONNECTIONS_SAVE>>
      >,
    remove: (id) =>
      invoke(InvokeChannels.CONNECTIONS_DELETE, { id }) as Promise<
        Result<IpcResponse<typeof InvokeChannels.CONNECTIONS_DELETE>>
      >,
    setMaster: (id) =>
      invoke(InvokeChannels.CONNECTIONS_SET_MASTER, { id }) as Promise<
        Result<IpcResponse<typeof InvokeChannels.CONNECTIONS_SET_MASTER>>
      >,
    onChanged: (cb) => subscribe(EventChannels.CONNECTIONS_CHANGED, () => cb()),
    testById: (id) =>
      invoke(InvokeChannels.CONNECTIONS_TEST, { id }) as Promise<
        Result<IpcResponse<typeof InvokeChannels.CONNECTIONS_TEST>>
      >,
    getCredentialsStatus: () =>
      invoke(InvokeChannels.CREDENTIALS_GET) as Promise<
        Result<IpcResponse<typeof InvokeChannels.CREDENTIALS_GET>>
      >,
    setCredentials: (creds) =>
      invoke(InvokeChannels.CREDENTIALS_SET, creds) as Promise<
        Result<IpcResponse<typeof InvokeChannels.CREDENTIALS_SET>>
      >,
    clearCredentials: () =>
      invoke(InvokeChannels.CREDENTIALS_CLEAR) as Promise<
        Result<IpcResponse<typeof InvokeChannels.CREDENTIALS_CLEAR>>
      >,
    setM3uConfig: (cfg) =>
      invoke(InvokeChannels.M3U_SET, cfg) as Promise<
        Result<IpcResponse<typeof InvokeChannels.M3U_SET>>
      >,
    clearM3uConfig: () =>
      invoke(InvokeChannels.M3U_CLEAR) as Promise<
        Result<IpcResponse<typeof InvokeChannels.M3U_CLEAR>>
      >,
    pickM3uFile: () =>
      invoke(InvokeChannels.M3U_PICK_FILE) as Promise<
        Result<IpcResponse<typeof InvokeChannels.M3U_PICK_FILE>>
      >
  },

  settings: {
    get: () =>
      invoke(InvokeChannels.SETTINGS_GET) as Promise<
        Result<IpcResponse<typeof InvokeChannels.SETTINGS_GET>>
      >,
    set: (patch) =>
      invoke(InvokeChannels.SETTINGS_SET, patch) as Promise<
        Result<IpcResponse<typeof InvokeChannels.SETTINGS_SET>>
      >,
    pickDownloadDir: () =>
      invoke(InvokeChannels.PICK_DOWNLOAD_DIR) as Promise<
        Result<IpcResponse<typeof InvokeChannels.PICK_DOWNLOAD_DIR>>
      >
  },

  tmdb: {
    getStatus: () =>
      invoke(InvokeChannels.TMDB_GET_STATUS) as Promise<
        Result<IpcResponse<typeof InvokeChannels.TMDB_GET_STATUS>>
      >,
    setKey: (key) =>
      invoke(InvokeChannels.TMDB_SET_KEY, { key }) as Promise<
        Result<IpcResponse<typeof InvokeChannels.TMDB_SET_KEY>>
      >,
    clearKey: () =>
      invoke(InvokeChannels.TMDB_CLEAR_KEY) as Promise<
        Result<IpcResponse<typeof InvokeChannels.TMDB_CLEAR_KEY>>
      >
  },

  catalog: {
    listCategories: (sourceScope) =>
      invoke(
        InvokeChannels.CATALOG_LIST_CATEGORIES,
        sourceScope ? { sourceScope } : undefined
      ) as Promise<Result<IpcResponse<typeof InvokeChannels.CATALOG_LIST_CATEGORIES>>>,
    listStreams: (req) =>
      invoke(InvokeChannels.CATALOG_LIST_STREAMS, req) as Promise<
        Result<IpcResponse<typeof InvokeChannels.CATALOG_LIST_STREAMS>>
      >,
    getInfo: (streamId, sourceId) =>
      invoke(InvokeChannels.CATALOG_GET_INFO, { streamId, sourceId }) as Promise<
        Result<IpcResponse<typeof InvokeChannels.CATALOG_GET_INFO>>
      >,
    versions: (streamId, sourceId, sourceScope) =>
      invoke(InvokeChannels.CATALOG_VERSIONS, { streamId, sourceId, sourceScope }) as Promise<
        Result<IpcResponse<typeof InvokeChannels.CATALOG_VERSIONS>>
      >,
    analyzeFile: (streamId, sourceId) =>
      invoke(InvokeChannels.CATALOG_ANALYZE_FILE, { streamId, sourceId }) as Promise<
        Result<IpcResponse<typeof InvokeChannels.CATALOG_ANALYZE_FILE>>
      >,
    checkFile: (streamId, manual, sourceId) =>
      invoke(InvokeChannels.CATALOG_CHECK_FILE, {
        streamId,
        manual: manual === true,
        sourceId
      }) as Promise<Result<IpcResponse<typeof InvokeChannels.CATALOG_CHECK_FILE>>>,
    search: (req) =>
      invoke(InvokeChannels.CATALOG_SEARCH, req) as Promise<
        Result<IpcResponse<typeof InvokeChannels.CATALOG_SEARCH>>
      >,
    refresh: (req) =>
      invoke(InvokeChannels.CATALOG_REFRESH, req) as Promise<
        Result<IpcResponse<typeof InvokeChannels.CATALOG_REFRESH>>
      >,
    groupingNeeded: () =>
      invoke(InvokeChannels.CATALOG_GROUPING_NEEDED) as Promise<
        Result<IpcResponse<typeof InvokeChannels.CATALOG_GROUPING_NEEDED>>
      >,
    group: () =>
      invoke(InvokeChannels.CATALOG_GROUP) as Promise<
        Result<IpcResponse<typeof InvokeChannels.CATALOG_GROUP>>
      >
  },

  series: {
    listCategories: (sourceScope) =>
      invoke(
        InvokeChannels.SERIES_LIST_CATEGORIES,
        sourceScope ? { sourceScope } : undefined
      ) as Promise<Result<IpcResponse<typeof InvokeChannels.SERIES_LIST_CATEGORIES>>>,
    list: (req) =>
      invoke(InvokeChannels.SERIES_LIST, req) as Promise<
        Result<IpcResponse<typeof InvokeChannels.SERIES_LIST>>
      >,
    getInfo: (seriesId, sourceId) =>
      invoke(InvokeChannels.SERIES_GET_INFO, { seriesId, sourceId }) as Promise<
        Result<IpcResponse<typeof InvokeChannels.SERIES_GET_INFO>>
      >,
    versions: (seriesId, sourceId, sourceScope) =>
      invoke(InvokeChannels.SERIES_VERSIONS, { seriesId, sourceId, sourceScope }) as Promise<
        Result<IpcResponse<typeof InvokeChannels.SERIES_VERSIONS>>
      >,
    episodeNeighbors: (seriesId, episodeId, sourceId) =>
      invoke(InvokeChannels.SERIES_EPISODE_NEIGHBORS, { seriesId, episodeId, sourceId }) as Promise<
        Result<IpcResponse<typeof InvokeChannels.SERIES_EPISODE_NEIGHBORS>>
      >,
    search: (req) =>
      invoke(InvokeChannels.SERIES_SEARCH, req) as Promise<
        Result<IpcResponse<typeof InvokeChannels.SERIES_SEARCH>>
      >,
    refresh: (req) =>
      invoke(InvokeChannels.SERIES_REFRESH, req) as Promise<
        Result<IpcResponse<typeof InvokeChannels.SERIES_REFRESH>>
      >
  },

  live: {
    listCategories: (sourceScope) =>
      invoke(
        InvokeChannels.LIVE_LIST_CATEGORIES,
        sourceScope ? { sourceScope } : undefined
      ) as Promise<Result<IpcResponse<typeof InvokeChannels.LIVE_LIST_CATEGORIES>>>,
    list: (req) =>
      invoke(InvokeChannels.LIVE_LIST, req) as Promise<
        Result<IpcResponse<typeof InvokeChannels.LIVE_LIST>>
      >,
    neighbors: (streamId, sourceId) =>
      invoke(InvokeChannels.LIVE_NEIGHBORS, { streamId, sourceId }) as Promise<
        Result<IpcResponse<typeof InvokeChannels.LIVE_NEIGHBORS>>
      >,
    search: (req) =>
      invoke(InvokeChannels.LIVE_SEARCH, req) as Promise<
        Result<IpcResponse<typeof InvokeChannels.LIVE_SEARCH>>
      >,
    refresh: (req) =>
      invoke(InvokeChannels.LIVE_REFRESH, req) as Promise<
        Result<IpcResponse<typeof InvokeChannels.LIVE_REFRESH>>
      >,
    epg: (streamId, limit, sourceId) =>
      invoke(InvokeChannels.LIVE_EPG, { streamId, limit, sourceId }) as Promise<
        Result<IpcResponse<typeof InvokeChannels.LIVE_EPG>>
      >,
    fullEpg: (streamId, sourceId) =>
      invoke(InvokeChannels.LIVE_FULL_EPG, { streamId, sourceId }) as Promise<
        Result<IpcResponse<typeof InvokeChannels.LIVE_FULL_EPG>>
      >,
    searchGuide: (query, sourceScope) =>
      invoke(InvokeChannels.LIVE_SEARCH_GUIDE, { query, sourceScope }) as Promise<
        Result<IpcResponse<typeof InvokeChannels.LIVE_SEARCH_GUIDE>>
      >
  },

  favorites: {
    list: (kind) =>
      invoke(InvokeChannels.FAVORITES_LIST, { kind }) as Promise<
        Result<IpcResponse<typeof InvokeChannels.FAVORITES_LIST>>
      >,
    add: (req) =>
      invoke(InvokeChannels.FAVORITES_ADD, req) as Promise<
        Result<IpcResponse<typeof InvokeChannels.FAVORITES_ADD>>
      >,
    remove: (kind, itemId, sourceId) =>
      invoke(InvokeChannels.FAVORITES_REMOVE, { kind, itemId, sourceId }) as Promise<
        Result<IpcResponse<typeof InvokeChannels.FAVORITES_REMOVE>>
      >,
    onChanged: (cb) => subscribe(EventChannels.FAVORITES_CHANGED, () => cb())
  },

  reco: {
    forYou: (req) =>
      invoke(InvokeChannels.RECO_FOR_YOU, req ?? {}) as Promise<
        Result<IpcResponse<typeof InvokeChannels.RECO_FOR_YOU>>
      >,
    similar: (req) =>
      invoke(InvokeChannels.RECO_SIMILAR, req) as Promise<
        Result<IpcResponse<typeof InvokeChannels.RECO_SIMILAR>>
      >,
    dismiss: (kind, itemId, sourceId) =>
      invoke(InvokeChannels.RECO_DISMISS, { kind, itemId, sourceId }) as Promise<
        Result<IpcResponse<typeof InvokeChannels.RECO_DISMISS>>
      >,
    resetDismissed: () =>
      invoke(InvokeChannels.RECO_RESET_DISMISSED) as Promise<
        Result<IpcResponse<typeof InvokeChannels.RECO_RESET_DISMISSED>>
      >
  },

  progress: {
    list: () =>
      invoke(InvokeChannels.PROGRESS_LIST) as Promise<
        Result<IpcResponse<typeof InvokeChannels.PROGRESS_LIST>>
      >,
    clear: (kind, itemId, sourceId) =>
      invoke(InvokeChannels.PROGRESS_CLEAR, { kind, itemId, sourceId }) as Promise<
        Result<IpcResponse<typeof InvokeChannels.PROGRESS_CLEAR>>
      >,
    setWatched: (req) =>
      invoke(InvokeChannels.PROGRESS_SET_WATCHED, req) as Promise<
        Result<IpcResponse<typeof InvokeChannels.PROGRESS_SET_WATCHED>>
      >,
    onChanged: (cb) => subscribe(EventChannels.PROGRESS_CHANGED, () => cb())
  },

  reminders: {
    list: () =>
      invoke(InvokeChannels.REMINDERS_LIST) as Promise<
        Result<IpcResponse<typeof InvokeChannels.REMINDERS_LIST>>
      >,
    add: (req) =>
      invoke(InvokeChannels.REMINDERS_ADD, req) as Promise<
        Result<IpcResponse<typeof InvokeChannels.REMINDERS_ADD>>
      >,
    cancel: (id) =>
      invoke(InvokeChannels.REMINDERS_CANCEL, { id }) as Promise<
        Result<IpcResponse<typeof InvokeChannels.REMINDERS_CANCEL>>
      >,
    resolveConflict: (req) =>
      invoke(InvokeChannels.RECORDING_RESOLVE_CONFLICT, req) as Promise<
        Result<IpcResponse<typeof InvokeChannels.RECORDING_RESOLVE_CONFLICT>>
      >,
    onUpdated: (cb) => subscribe(EventChannels.REMINDER_UPDATED, cb),
    onOpenChannel: (cb) => subscribe(EventChannels.REMINDER_OPEN_CHANNEL, cb),
    onPrompt: (cb) => subscribe(EventChannels.REMINDER_PROMPT, cb),
    onConflict: (cb) => subscribe(EventChannels.RECORDING_CONFLICT, cb),
    onConflictResolved: (cb) => subscribe(EventChannels.RECORDING_CONFLICT_RESOLVED, cb)
  },

  logs: {
    list: (limit, level) =>
      invoke(InvokeChannels.LOGS_GET, { limit, level }) as Promise<
        Result<IpcResponse<typeof InvokeChannels.LOGS_GET>>
      >,
    copy: (limit, level) =>
      invoke(InvokeChannels.LOGS_COPY, { limit, level }) as Promise<
        Result<IpcResponse<typeof InvokeChannels.LOGS_COPY>>
      >,
    clear: () =>
      invoke(InvokeChannels.LOGS_CLEAR) as Promise<
        Result<IpcResponse<typeof InvokeChannels.LOGS_CLEAR>>
      >,
    openFolder: () =>
      invoke(InvokeChannels.LOGS_OPEN_FOLDER) as Promise<
        Result<IpcResponse<typeof InvokeChannels.LOGS_OPEN_FOLDER>>
      >,
    write: (level, scope, message) =>
      invoke(InvokeChannels.LOGS_WRITE, { level, scope, message }) as Promise<
        Result<IpcResponse<typeof InvokeChannels.LOGS_WRITE>>
      >,
    sendFeedback: (req) =>
      invoke(InvokeChannels.FEEDBACK_SEND, req) as Promise<
        Result<IpcResponse<typeof InvokeChannels.FEEDBACK_SEND>>
      >
  },

  downloads: {
    add: (req) =>
      invoke(InvokeChannels.DOWNLOAD_ADD, req) as Promise<
        Result<IpcResponse<typeof InvokeChannels.DOWNLOAD_ADD>>
      >,
    list: () =>
      invoke(InvokeChannels.DOWNLOAD_LIST) as Promise<
        Result<IpcResponse<typeof InvokeChannels.DOWNLOAD_LIST>>
      >,
    pause: (id) =>
      invoke(InvokeChannels.DOWNLOAD_PAUSE, { id }) as Promise<
        Result<IpcResponse<typeof InvokeChannels.DOWNLOAD_PAUSE>>
      >,
    resume: (id) =>
      invoke(InvokeChannels.DOWNLOAD_RESUME, { id }) as Promise<
        Result<IpcResponse<typeof InvokeChannels.DOWNLOAD_RESUME>>
      >,
    cancel: (id) =>
      invoke(InvokeChannels.DOWNLOAD_CANCEL, { id }) as Promise<
        Result<IpcResponse<typeof InvokeChannels.DOWNLOAD_CANCEL>>
      >,
    reorder: (req) =>
      invoke(InvokeChannels.DOWNLOAD_REORDER, req) as Promise<
        Result<IpcResponse<typeof InvokeChannels.DOWNLOAD_REORDER>>
      >,
    retryAllFailed: () =>
      invoke(InvokeChannels.DOWNLOAD_RETRY_ALL) as Promise<
        Result<IpcResponse<typeof InvokeChannels.DOWNLOAD_RETRY_ALL>>
      >,
    clearCompleted: () =>
      invoke(InvokeChannels.DOWNLOAD_CLEAR_COMPLETED) as Promise<
        Result<IpcResponse<typeof InvokeChannels.DOWNLOAD_CLEAR_COMPLETED>>
      >,
    localPath: (streamId, kind, sourceId) =>
      invoke(InvokeChannels.DOWNLOAD_LOCAL_PATH, { streamId, kind, sourceId }) as Promise<
        Result<IpcResponse<typeof InvokeChannels.DOWNLOAD_LOCAL_PATH>>
      >,
    completedIds: () =>
      invoke(InvokeChannels.DOWNLOAD_COMPLETED_IDS) as Promise<
        Result<IpcResponse<typeof InvokeChannels.DOWNLOAD_COMPLETED_IDS>>
      >,
    findSource: (streamId, kind, sourceId) =>
      invoke(InvokeChannels.DOWNLOAD_FIND_SOURCE, { streamId, kind, sourceId }) as Promise<
        Result<IpcResponse<typeof InvokeChannels.DOWNLOAD_FIND_SOURCE>>
      >,
    onProgress: (cb) => subscribe(EventChannels.DOWNLOAD_PROGRESS, cb),
    onState: (cb) => subscribe(EventChannels.DOWNLOAD_STATE, cb)
  },

  library: {
    list: () =>
      invoke(InvokeChannels.LIBRARY_LIST) as Promise<
        Result<IpcResponse<typeof InvokeChannels.LIBRARY_LIST>>
      >,
    refresh: () =>
      invoke(InvokeChannels.LIBRARY_REFRESH) as Promise<
        Result<IpcResponse<typeof InvokeChannels.LIBRARY_REFRESH>>
      >,
    remove: (id) =>
      invoke(InvokeChannels.LIBRARY_DELETE, { id }) as Promise<
        Result<IpcResponse<typeof InvokeChannels.LIBRARY_DELETE>>
      >,
    onChanged: (cb) => subscribe(EventChannels.LIBRARY_CHANGED, () => cb())
  },
  player: {
    play: (req) =>
      invoke(InvokeChannels.PLAYER_PLAY, req) as Promise<
        Result<IpcResponse<typeof InvokeChannels.PLAYER_PLAY>>
      >,
    pause: () =>
      invoke(InvokeChannels.PLAYER_PAUSE) as Promise<
        Result<IpcResponse<typeof InvokeChannels.PLAYER_PAUSE>>
      >,
    resume: () =>
      invoke(InvokeChannels.PLAYER_RESUME) as Promise<
        Result<IpcResponse<typeof InvokeChannels.PLAYER_RESUME>>
      >,
    stop: () =>
      invoke(InvokeChannels.PLAYER_STOP) as Promise<
        Result<IpcResponse<typeof InvokeChannels.PLAYER_STOP>>
      >,
    seek: (req) =>
      invoke(InvokeChannels.PLAYER_SEEK, req) as Promise<
        Result<IpcResponse<typeof InvokeChannels.PLAYER_SEEK>>
      >,
    setVolume: (req) =>
      invoke(InvokeChannels.PLAYER_VOLUME, req) as Promise<
        Result<IpcResponse<typeof InvokeChannels.PLAYER_VOLUME>>
      >,
    setFullscreen: (req) =>
      invoke(InvokeChannels.PLAYER_FULLSCREEN, req) as Promise<
        Result<IpcResponse<typeof InvokeChannels.PLAYER_FULLSCREEN>>
      >,
    status: () =>
      invoke(InvokeChannels.PLAYER_STATUS) as Promise<
        Result<IpcResponse<typeof InvokeChannels.PLAYER_STATUS>>
      >,
    cycleSubtitle: () =>
      invoke(InvokeChannels.PLAYER_CYCLE_SUBTITLE) as Promise<
        Result<IpcResponse<typeof InvokeChannels.PLAYER_CYCLE_SUBTITLE>>
      >,
    cycleAudio: () =>
      invoke(InvokeChannels.PLAYER_CYCLE_AUDIO) as Promise<
        Result<IpcResponse<typeof InvokeChannels.PLAYER_CYCLE_AUDIO>>
      >,
    setSubtitleVisible: (req) =>
      invoke(InvokeChannels.PLAYER_SET_SUBTITLE_VISIBLE, req) as Promise<
        Result<IpcResponse<typeof InvokeChannels.PLAYER_SET_SUBTITLE_VISIBLE>>
      >,
    startRecording: (req) =>
      invoke(InvokeChannels.PLAYER_START_RECORDING, req) as Promise<
        Result<IpcResponse<typeof InvokeChannels.PLAYER_START_RECORDING>>
      >,
    stopRecording: () =>
      invoke(InvokeChannels.PLAYER_STOP_RECORDING) as Promise<
        Result<IpcResponse<typeof InvokeChannels.PLAYER_STOP_RECORDING>>
      >,
    videoFront: () =>
      invoke(InvokeChannels.PLAYER_VIDEO_FRONT) as Promise<
        Result<IpcResponse<typeof InvokeChannels.PLAYER_VIDEO_FRONT>>
      >,
    remoteKey: (req) =>
      invoke(InvokeChannels.PLAYER_REMOTE_KEY, req) as Promise<
        Result<IpcResponse<typeof InvokeChannels.PLAYER_REMOTE_KEY>>
      >,
    onPosition: (cb) => subscribe(EventChannels.PLAYER_POSITION, cb),
    onState: (cb) => subscribe(EventChannels.PLAYER_STATE, cb),
    onRemote: (cb) => subscribe(EventChannels.PLAYER_REMOTE, cb)
  },

  connectionLock: {
    onBusyChange: (cb) => subscribe(EventChannels.CONNECTION_BUSY, cb)
  },

  remoteServer: {
    status: () =>
      invoke(InvokeChannels.REMOTE_SERVER_STATUS) as Promise<
        Result<IpcResponse<typeof InvokeChannels.REMOTE_SERVER_STATUS>>
      >,
    regenerateToken: () =>
      invoke(InvokeChannels.REMOTE_SERVER_REGENERATE_TOKEN) as Promise<
        Result<IpcResponse<typeof InvokeChannels.REMOTE_SERVER_REGENERATE_TOKEN>>
      >,
    stopActivity: (device) =>
      invoke(InvokeChannels.REMOTE_SERVER_STOP_ACTIVITY, { device }) as Promise<
        Result<IpcResponse<typeof InvokeChannels.REMOTE_SERVER_STOP_ACTIVITY>>
      >,
    onStatus: (cb) => subscribe(EventChannels.REMOTE_SERVER_STATUS, cb),
    onNav: (cb) => subscribe(EventChannels.REMOTE_WEB_NAV, cb),
    onSearch: (cb) => subscribe(EventChannels.REMOTE_WEB_SEARCH, cb),
    onPlay: (cb) => subscribe(EventChannels.REMOTE_WEB_PLAY, cb),
    onCatalogRefreshed: (cb) => subscribe(EventChannels.REMOTE_WEB_CATALOG_REFRESHED, () => cb())
  },

  household: {
    status: () =>
      invoke(InvokeChannels.HOUSEHOLD_STATUS) as Promise<
        Result<IpcResponse<typeof InvokeChannels.HOUSEHOLD_STATUS>>
      >,
    startPairing: () =>
      invoke(InvokeChannels.HOUSEHOLD_START_PAIRING) as Promise<
        Result<IpcResponse<typeof InvokeChannels.HOUSEHOLD_START_PAIRING>>
      >,
    cancelPairing: () =>
      invoke(InvokeChannels.HOUSEHOLD_CANCEL_PAIRING) as Promise<
        Result<IpcResponse<typeof InvokeChannels.HOUSEHOLD_CANCEL_PAIRING>>
      >,
    join: (code) =>
      invoke(InvokeChannels.HOUSEHOLD_JOIN, { code }) as Promise<
        Result<IpcResponse<typeof InvokeChannels.HOUSEHOLD_JOIN>>
      >,
    leave: () =>
      invoke(InvokeChannels.HOUSEHOLD_LEAVE) as Promise<
        Result<IpcResponse<typeof InvokeChannels.HOUSEHOLD_LEAVE>>
      >,
    forget: (peerId) =>
      invoke(InvokeChannels.HOUSEHOLD_FORGET, { peerId }) as Promise<
        Result<IpcResponse<typeof InvokeChannels.HOUSEHOLD_FORGET>>
      >,
    syncNow: () =>
      invoke(InvokeChannels.HOUSEHOLD_SYNC_NOW) as Promise<
        Result<IpcResponse<typeof InvokeChannels.HOUSEHOLD_SYNC_NOW>>
      >,
    onStatus: (cb) => subscribe(EventChannels.HOUSEHOLD_STATUS, cb),
    onNotice: (cb) => subscribe(EventChannels.HOUSEHOLD_NOTICE, cb)
  }
}

// Expose under contextIsolation. If isolation is somehow off, fail loudly
// rather than leaking onto window unguarded.
if (process.contextIsolated) {
  try {
    contextBridge.exposeInMainWorld('api', api)
  } catch (error) {
    console.error('[preload] exposeInMainWorld failed', error)
  }
} else {
  throw new Error('contextIsolation must be enabled')
}
