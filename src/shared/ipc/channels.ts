/**
 * Central registry of every IPC channel name. SOURCE OF TRUTH.
 *
 * Two kinds of channels:
 *  - "invoke" channels: request/response via ipcRenderer.invoke / ipcMain.handle.
 *  - "event"  channels: one-way main -> renderer streams via webContents.send.
 *
 * Channel names are namespaced "domain:verb" to avoid collisions.
 * Keep this file framework-free (no electron import) so it is usable everywhere.
 */

/** Request/response channels (renderer -> main, awaitable). */
export const InvokeChannels = {
  // --- app ---
  APP_INFO: 'app:info', // app metadata (version) for the renderer
  APP_CHECK_UPDATES: 'app:checkUpdates', // manual "check for updates" trigger
  APP_DOWNLOAD_UPDATE: 'app:downloadUpdate', // user accepted → download (progress events)
  APP_INSTALL_UPDATE: 'app:installUpdate', // quit + run the visible installer
  APP_GET_UPDATE_STATE: 'app:getUpdateState', // pull the last update status (mount-time sync)
  APP_TV_MODE_GET: 'app:tvMode:get', // effective TV mode (setting or --tv)
  APP_POWER: 'app:power', // TV mode « Éteindre » menu: quit / sleep / shutdown
  APP_LOGIN_ITEM_GET: 'app:loginItem:get', // start with Windows (in TV mode)?
  APP_LOGIN_ITEM_SET: 'app:loginItem:set',

  // --- connection / settings ---
  CONNECTION_TEST: 'connection:test',
  CONNECTIONS_LIST: 'connections:list',
  CONNECTIONS_SAVE: 'connections:save',
  CONNECTIONS_DELETE: 'connections:delete',
  CONNECTIONS_SET_MASTER: 'connections:setMaster',
  CONNECTIONS_TEST: 'connections:test',
  CREDENTIALS_GET: 'credentials:get', // returns status only, never the password
  CREDENTIALS_SET: 'credentials:set',
  CREDENTIALS_CLEAR: 'credentials:clear',
  M3U_SET: 'm3u:set',
  M3U_CLEAR: 'm3u:clear',
  M3U_PICK_FILE: 'm3u:pickFile',
  SETTINGS_GET: 'settings:get',
  SETTINGS_SET: 'settings:set',
  PICK_DOWNLOAD_DIR: 'settings:pickDownloadDir',

  // --- TMDB API key (encrypted secret) ---
  TMDB_GET_STATUS: 'tmdb:getStatus',
  TMDB_SET_KEY: 'tmdb:setKey',
  TMDB_CLEAR_KEY: 'tmdb:clearKey',

  // --- catalogue ---
  CATALOG_LIST_CATEGORIES: 'catalog:listCategories',
  CATALOG_LIST_STREAMS: 'catalog:listStreams',
  CATALOG_GET_INFO: 'catalog:getInfo',
  CATALOG_VERSIONS: 'catalog:versions', // the copies of a film's title, for its page
  CATALOG_CHECK_FILE: 'catalog:checkFile', // real file size via a 1-byte request (quality check)
  CATALOG_ANALYZE_FILE: 'catalog:analyzeFile', // real resolution + codec (mpv reads the first frame)
  CATALOG_SEARCH: 'catalog:search',
  CATALOG_REFRESH: 'catalog:refresh',
  CATALOG_GROUPING_NEEDED: 'catalog:groupingNeeded', // copies of titles not grouped yet?
  CATALOG_GROUP: 'catalog:group', // group them (films and series), a few seconds at worst

  // --- series ---
  SERIES_LIST_CATEGORIES: 'series:listCategories',
  SERIES_LIST: 'series:list',
  SERIES_GET_INFO: 'series:getInfo',
  SERIES_VERSIONS: 'series:versions', // the copies of a series' title, for its page
  SERIES_EPISODE_NEIGHBORS: 'series:episodeNeighbors', // previous / next episode

  SERIES_SEARCH: 'series:search',
  SERIES_REFRESH: 'series:refresh',

  // --- live ---
  LIVE_LIST_CATEGORIES: 'live:listCategories',
  LIVE_LIST: 'live:list',
  LIVE_SEARCH: 'live:search',
  LIVE_REFRESH: 'live:refresh',
  LIVE_NEIGHBORS: 'live:neighbors', // previous / next channel of the category (zapping)
  LIVE_EPG: 'live:epg',
  LIVE_FULL_EPG: 'live:fullEpg',
  LIVE_SEARCH_GUIDE: 'live:searchGuide', // search programme titles in all guides (xmltv)

  // --- favorites ---
  FAVORITES_LIST: 'favorites:list',
  FAVORITES_ADD: 'favorites:add',
  FAVORITES_REMOVE: 'favorites:remove',

  // --- watch progress (resume position, watched, recent channels) ---
  PROGRESS_LIST: 'progress:list',
  PROGRESS_CLEAR: 'progress:clear',
  PROGRESS_SET_WATCHED: 'progress:setWatched',

  // --- local recommendations (« Pour toi », « Si tu aimes… ») ---
  RECO_FOR_YOU: 'reco:forYou',
  RECO_SIMILAR: 'reco:similar',
  RECO_DISMISS: 'reco:dismiss',
  RECO_RESET_DISMISSED: 'reco:resetDismissed',

  // --- reminders / scheduled recordings ---
  REMINDERS_LIST: 'reminders:list',
  REMINDERS_ADD: 'reminders:add',
  REMINDERS_CANCEL: 'reminders:cancel',
  /** Renderer replies to a recording-vs-playback conflict prompt. */
  RECORDING_RESOLVE_CONFLICT: 'recording:resolveConflict',

  // --- journal (lightweight app logs) ---
  LOGS_GET: 'logs:get',
  LOGS_COPY: 'logs:copy', // copy formatted journal entries via Electron native clipboard
  LOGS_CLEAR: 'logs:clear',
  LOGS_OPEN_FOLDER: 'logs:openFolder', // reveal the on-disk log folder
  LOGS_WRITE: 'logs:write', // renderer append (global error handlers)
  FEEDBACK_SEND: 'feedback:send', // voluntary user feedback / bug report -> GitHub Issues relay

  // --- downloads ---
  DOWNLOAD_ADD: 'download:add',
  DOWNLOAD_LIST: 'download:list',
  DOWNLOAD_PAUSE: 'download:pause',
  DOWNLOAD_RESUME: 'download:resume',
  DOWNLOAD_CANCEL: 'download:cancel',
  DOWNLOAD_REORDER: 'download:reorder',
  DOWNLOAD_RETRY_ALL: 'download:retryAll', // relance tous les échoués d'un coup
  DOWNLOAD_CLEAR_COMPLETED: 'download:clearCompleted',
  DOWNLOAD_LOCAL_PATH: 'download:localPath',
  DOWNLOAD_COMPLETED_IDS: 'download:completedIds', // persistent "already downloaded" set
  DOWNLOAD_FIND_SOURCE: 'download:findSource', // movie / series page of a download

  // --- bibliothèque ---
  LIBRARY_LIST: 'library:list',
  LIBRARY_REFRESH: 'library:refresh', // scan the download folder
  LIBRARY_DELETE: 'library:delete', // to the Recycle Bin

  // --- player ---
  PLAYER_PLAY: 'player:play',
  PLAYER_PAUSE: 'player:pause',
  PLAYER_RESUME: 'player:resume',
  PLAYER_STOP: 'player:stop',
  PLAYER_SEEK: 'player:seek',
  PLAYER_VOLUME: 'player:volume',
  PLAYER_FULLSCREEN: 'player:fullscreen',
  PLAYER_STATUS: 'player:status',
  PLAYER_CYCLE_SUBTITLE: 'player:cycleSubtitle',
  PLAYER_CYCLE_AUDIO: 'player:cycleAudio',
  PLAYER_SET_SUBTITLE_VISIBLE: 'player:setSubtitleVisible',
  PLAYER_START_RECORDING: 'player:startRecording', // dump the playing stream to disk (live)
  PLAYER_STOP_RECORDING: 'player:stopRecording',
  /** TV mode: a remote key relayed to mpv while the app has the focus. */
  PLAYER_REMOTE_KEY: 'player:remoteKey',
  /** TV mode: the video goes back in front after an alert was answered. */
  PLAYER_VIDEO_FRONT: 'player:videoFront',

  // --- phone remote-control server (LAN) ---
  REMOTE_SERVER_STATUS: 'remoteServer:status',
  REMOTE_SERVER_REGENERATE_TOKEN: 'remoteServer:regenerateToken',
  REMOTE_SERVER_STOP_ACTIVITY: 'remoteServer:stopActivity',

  // --- « Appareils de la maison » (sync with the Android apps on the home network) ---
  HOUSEHOLD_STATUS: 'household:status',
  HOUSEHOLD_START_PAIRING: 'household:startPairing',
  HOUSEHOLD_CANCEL_PAIRING: 'household:cancelPairing',
  HOUSEHOLD_JOIN: 'household:join',
  HOUSEHOLD_LEAVE: 'household:leave',
  HOUSEHOLD_FORGET: 'household:forget',
  HOUSEHOLD_SYNC_NOW: 'household:syncNow'
} as const

/** One-way event channels (main -> renderer). */
export const EventChannels = {
  DOWNLOAD_PROGRESS: 'event:download:progress',
  DOWNLOAD_STATE: 'event:download:state',
  PLAYER_POSITION: 'event:player:position',
  PLAYER_STATE: 'event:player:state',
  /** TV mode: previous / next pressed in the video window (zapping, episodes). */
  PLAYER_REMOTE: 'event:player:remote',
  /** Windows « back » command (app-command browser-backward) → Back. */
  APP_BACK: 'event:app:back',
  /** Connection lock state changed (e.g. download paused for playback). */
  CONNECTION_BUSY: 'event:connection:busy',
  /** A reminder/recording row changed (status / filePath). */
  REMINDER_UPDATED: 'event:reminder:updated',
  /** A reminder notification was clicked → open/play the channel. */
  REMINDER_OPEN_CHANNEL: 'event:reminder:openChannel',
  /** TV mode: a reminder is due — ask in the app (no Windows notification). */
  REMINDER_PROMPT: 'event:reminder:prompt',
  /** A scheduled recording conflicts with current playback (ASK the user). */
  RECORDING_CONFLICT: 'event:recording:conflict',
  /** A conflict prompt was resolved/closed (user choice, timeout, or cancel). */
  RECORDING_CONFLICT_RESOLVED: 'event:recording:conflictResolved',
  /** A watch-progress row changed for good (playback stopped, channel started). */
  PROGRESS_CHANGED: 'event:progress:changed',
  /** Favorites were changed from another device (phone, TV). */
  FAVORITES_CHANGED: 'event:favorites:changed',
  /** App-update lifecycle: available / downloading (progress) / downloaded / error. */
  UPDATE_STATUS: 'event:update:status',
  /** The effective TV mode changed (setting toggled, or a launch with --tv). */
  APP_TV_MODE: 'event:app:tvMode',
  /** Phone remote server status changed (started, stopped, clients connected, QR rotated). */
  REMOTE_SERVER_STATUS: 'event:remoteServer:status',
  /** Phone D-pad navigation key forwarded to the renderer. */
  REMOTE_WEB_NAV: 'event:remoteWeb:nav',
  /** Phone sent a text query to open global search on the TV. */
  REMOTE_WEB_SEARCH: 'event:remoteWeb:search',
  /** Phone started a media item: renderer syncs playRequest, bar and neighbors. */
  REMOTE_WEB_PLAY: 'event:remoteWeb:play',
  /** Bibliothèque rows changed in the background (tracks read from the files). */
  LIBRARY_CHANGED: 'event:library:changed',
  /** Phone refreshed one or more catalogues: renderer reloads favorites and grids. */
  REMOTE_WEB_CATALOG_REFRESHED: 'event:remoteWeb:catalogRefreshed',
  /** « Appareils de la maison » : the household, its devices or the code shown changed. */
  HOUSEHOLD_STATUS: 'event:household:status',
  /** « Appareils de la maison » : a short message to show (device added, too many tries). */
  HOUSEHOLD_NOTICE: 'event:household:notice',
  /** The connections or the TMDB key were changed by another device of the household. */
  CONNECTIONS_CHANGED: 'event:connections:changed'
} as const

export type InvokeChannel = (typeof InvokeChannels)[keyof typeof InvokeChannels]
export type EventChannel = (typeof EventChannels)[keyof typeof EventChannels]

/** All event channel names as an array (used by preload allowlist). */
export const ALL_EVENT_CHANNELS: readonly EventChannel[] = Object.values(EventChannels)
