/**
 * The typed API surface exposed on the renderer's `window.api` via contextBridge.
 * SOURCE OF TRUTH for what the renderer can call.
 *
 * The shape here is hand-written (rather than fully generated) so the renderer
 * gets ergonomic, discoverable method names with full type inference. The
 * preload implements exactly this interface by forwarding to ipcRenderer.invoke
 * over the channels in channels.ts.
 */

import type { MpvRemoteKey } from '../mpvRemoteKey'
import type { Result } from '../types/common'
import type { LibraryListing, LibraryRefreshResult } from '../types/library'
import type { SendFeedbackRequest, SendFeedbackResponse } from '../types/feedback'
import type { RemoteNavEvent, RemoteSearchEvent, RemoteServerStatus } from '../types/remoteServer'
import type { HouseholdNotice, HouseholdStatus } from '../types/household'
import type { Page } from '../types/common'
import type {
  AppInfo,
  AppSettings,
  ConnectionTestResult,
  CredentialsStatus,
  IptvConnectionProfile,
  M3uConfigInput,
  SaveConnectionInput,
  SourceScope,
  TmdbKeyStatus,
  UpdateCheckOutcome,
  UpdateStatusEvent,
  XtreamCredentials
} from '../types/settings'
import type {
  ListStreamsRequest,
  RefreshCatalogRequest,
  RefreshCatalogResult,
  SearchRequest,
  VodCategory,
  TitleVersions,
  VodInfo,
  FileCheckResult,
  VodStream
} from '../types/catalog'
import type {
  EpisodeNeighbors,
  ListSeriesRequest,
  RefreshSeriesResult,
  SearchSeriesRequest,
  SeriesCategory,
  SeriesInfo,
  SeriesStream
} from '../types/series'
import type {
  ChannelNeighbors,
  EpgEntry,
  GuideSearchResult,
  ListLiveRequest,
  LiveCategory,
  LiveStream,
  RefreshLiveResult,
  SearchLiveRequest
} from '../types/live'
import type { AddFavoriteRequest, FavoriteItem, FavoriteKind } from '../types/favorites'
import type { ProgressKind, SetWatchedRequest, WatchProgress } from '../types/progress'
import type { ForYouRequest, RecoItem, RecoKind, SimilarRequest } from '../types/recommendations'
import type { LogEntry, LogLevel } from '../types/logs'
import type {
  AddReminderRequest,
  RecordingConflictEvent,
  RecordingConflictResolvedEvent,
  Reminder,
  ReminderOpenChannelEvent,
  ReminderUpdatedEvent,
  ResolveConflictRequest
} from '../types/reminders'
import type {
  AddDownloadRequest,
  DownloadItem,
  DownloadKind,
  DownloadSource,
  DownloadProgressEvent,
  DownloadStateEvent,
  LocalPathResult,
  ReorderQueueRequest
} from '../types/downloads'
import type {
  FullscreenRequest,
  PlayerPositionEvent,
  PlayerStateEvent,
  PlayerStatus,
  PlayRequest,
  SeekRequest,
  StartRecordingRequest,
  SubtitleVisibleRequest,
  VolumeRequest
} from '../types/player'

/** Unsubscribe function returned by event subscriptions. */
export type Unsubscribe = () => void

export interface AppApi {
  /** App metadata (version) for the renderer. */
  info(): Promise<Result<AppInfo>>
  /** Check for an app update (reports availability; downloads nothing). */
  checkForUpdates(): Promise<Result<UpdateCheckOutcome>>
  /** User accepted the update → start downloading (progress via onUpdateStatus). */
  downloadUpdate(): Promise<Result<{ ok: true }>>
  /** Quit and run the VISIBLE (non-silent) installer of the downloaded update. */
  installUpdate(): Promise<Result<{ ok: true }>>
  /** Last known update status (mount-time sync; events may predate subscription). */
  getUpdateState(): Promise<Result<UpdateStatusEvent | null>>
  /** Subscribe to the app-update lifecycle (available/downloading/downloaded/error). */
  onUpdateStatus(cb: (e: UpdateStatusEvent) => void): Unsubscribe
  /** Effective TV mode (setting, or launched with --tv). */
  getTvMode(): Promise<Result<{ tvMode: boolean }>>
  /** TV mode « Éteindre » menu (sleep / shutdown: Windows only). */
  power(req: { action: 'quit' | 'sleep' | 'shutdown' }): Promise<Result<{ ok: true }>>
  /** Start TV2026 (in TV mode) with Windows. */
  getLoginItem(): Promise<Result<{ enabled: boolean }>>
  setLoginItem(req: { enabled: boolean }): Promise<Result<{ enabled: boolean }>>
  onTvMode(cb: (e: { tvMode: boolean }) => void): Unsubscribe
  /** Windows « back » command (remote / mouse back button) → Back. */
  onBack(cb: () => void): Unsubscribe
}

export interface ConnectionApi {
  test(): Promise<Result<ConnectionTestResult>>
  /** Multi-IPTV profiles (Master + 0..N Children). */
  list(): Promise<Result<IptvConnectionProfile[]>>
  save(input: SaveConnectionInput): Promise<Result<IptvConnectionProfile>>
  remove(id: string): Promise<Result<IptvConnectionProfile[]>>
  setMaster(id: string): Promise<Result<IptvConnectionProfile[]>>
  /** Another device of the household changed the connections or the TMDB key. */
  onChanged(cb: () => void): Unsubscribe
  testById(id: string): Promise<Result<ConnectionTestResult>>
  /** Stored-credentials / source status (never exposes passwords or raw M3U URLs). */
  getCredentialsStatus(): Promise<Result<CredentialsStatus>>
  setCredentials(creds: XtreamCredentials): Promise<Result<CredentialsStatus>>
  clearCredentials(): Promise<Result<CredentialsStatus>>
  setM3uConfig(cfg: M3uConfigInput): Promise<Result<CredentialsStatus>>
  clearM3uConfig(): Promise<Result<CredentialsStatus>>
  pickM3uFile(): Promise<Result<{ path: string | null }>>
}

export interface SettingsApi {
  get(): Promise<Result<AppSettings>>
  set(patch: Partial<AppSettings>): Promise<Result<AppSettings>>
  pickDownloadDir(): Promise<Result<{ path: string | null }>>
}

export interface TmdbApi {
  /** Whether a TMDB key is stored (never reveals the key itself). */
  getStatus(): Promise<Result<TmdbKeyStatus>>
  /** Store/replace the TMDB key (encrypted). Empty string clears it. */
  setKey(key: string): Promise<Result<TmdbKeyStatus>>
  clearKey(): Promise<Result<TmdbKeyStatus>>
}

export interface CatalogApi {
  listCategories(sourceScope?: SourceScope): Promise<Result<VodCategory[]>>
  listStreams(req: ListStreamsRequest): Promise<Result<Page<VodStream>>>
  getInfo(streamId: number, sourceId?: string): Promise<Result<VodInfo>>
  /** The copies of this film's title among the sources shown, and the one last watched. */
  versions(
    streamId: number,
    sourceId?: string,
    sourceScope?: SourceScope
  ): Promise<Result<TitleVersions<VodStream>>>
  /**
   * Real file size + quality inputs. Served from the local cache when already
   * known; otherwise probes the provider unless the setting is off and
   * `manual` is false.
   */
  checkFile(streamId: number, manual?: boolean, sourceId?: string): Promise<Result<FileCheckResult>>
  /** "Analyser": real resolution + codec read from the first frame (a few seconds). */
  analyzeFile(streamId: number, sourceId?: string): Promise<Result<FileCheckResult>>
  search(req: SearchRequest): Promise<Result<Page<VodStream>>>
  refresh(req: RefreshCatalogRequest): Promise<Result<RefreshCatalogResult>>
  /**
   * Whether films or series wait to be grouped under their title (a catalogue of before), or
   * will: `updating`, an update is under way, and the grouping comes after it.
   */
  groupingNeeded(): Promise<Result<{ needed: boolean; updating: boolean }>>
  /** Groups the films and series that wait for it; the app answers nothing meanwhile. */
  group(): Promise<Result<{ ok: true }>>
}

export interface SeriesApi {
  listCategories(sourceScope?: SourceScope): Promise<Result<SeriesCategory[]>>
  list(req: ListSeriesRequest): Promise<Result<Page<SeriesStream>>>
  getInfo(seriesId: number, sourceId?: string): Promise<Result<SeriesInfo>>
  /** The copies of this series' title among the sources shown, and the one last watched. */
  versions(
    seriesId: number,
    sourceId?: string,
    sourceScope?: SourceScope
  ): Promise<Result<TitleVersions<SeriesStream>>>
  /** Episodes before / after one episode (from the series info). */
  episodeNeighbors(
    seriesId: number,
    episodeId: number,
    sourceId?: string
  ): Promise<Result<EpisodeNeighbors>>
  search(req: SearchSeriesRequest): Promise<Result<Page<SeriesStream>>>
  refresh(req: RefreshCatalogRequest): Promise<Result<RefreshSeriesResult>>
}

export interface LiveApi {
  listCategories(sourceScope?: SourceScope): Promise<Result<LiveCategory[]>>
  list(req: ListLiveRequest): Promise<Result<Page<LiveStream>>>
  search(req: SearchLiveRequest): Promise<Result<Page<LiveStream>>>
  refresh(req: RefreshCatalogRequest): Promise<Result<RefreshLiveResult>>
  /** Channels before / after one channel in its category, wrapping around. */
  neighbors(streamId: number, sourceId?: string): Promise<Result<ChannelNeighbors>>
  /** Now/next programmes for a channel (empty when no EPG). */
  epg(streamId: number, limit?: number, sourceId?: string): Promise<Result<EpgEntry[]>>
  /** Full programme guide for a channel, sorted by start (empty when no EPG). */
  fullEpg(streamId: number, sourceId?: string): Promise<Result<EpgEntry[]>>
  /**
   * Search programme titles/descriptions across all guides (on air + upcoming).
   * Downloads the full guide first when it is missing or older than 6 h.
   */
  searchGuide(query: string, sourceScope?: SourceScope): Promise<Result<GuideSearchResult>>
}

export interface FavoritesApi {
  /** List favorites of a kind (newest first), each with its `available` flag. */
  list(kind: FavoriteKind): Promise<Result<FavoriteItem[]>>
  /** Pin a favorite (idempotent; refreshes the snapshot). */
  add(req: AddFavoriteRequest): Promise<Result<{ ok: true }>>
  /** Unpin a favorite. */
  remove(kind: FavoriteKind, itemId: number, sourceId?: string): Promise<Result<{ ok: true }>>
  /** Favorites were changed from another device (phone, TV). */
  onChanged(cb: () => void): Unsubscribe
}

export interface ProgressApi {
  /** Every watch-progress row, most recent first. */
  list(): Promise<Result<WatchProgress[]>>
  /** Forget an item's progress (start over / remove from "Reprendre"). */
  clear(kind: ProgressKind, itemId: number, sourceId?: string): Promise<Result<{ ok: true }>>
  /** Mark an item watched / not watched by hand. */
  setWatched(req: SetWatchedRequest): Promise<Result<{ ok: true }>>
  /** A row changed (playback stopped, a channel was started). */
  onChanged(cb: () => void): Unsubscribe
}

export interface RecoApi {
  /** « Recommandé pour toi » — computed locally from history, favorites and catalogue. */
  forYou(req?: ForYouRequest): Promise<Result<RecoItem[]>>
  /** « Si tu aimes… » for a movie or a series. */
  similar(req: SimilarRequest): Promise<Result<RecoItem[]>>
  /** « Pas intéressé »: never suggest this title again. */
  dismiss(kind: RecoKind, itemId: number, sourceId?: string): Promise<Result<{ ok: true }>>
  /** Forget every « Pas intéressé ». */
  resetDismissed(): Promise<Result<{ cleared: number }>>
}

export interface RemindersApi {
  /** All reminders/recordings, newest start first. */
  list(): Promise<Result<Reminder[]>>
  /** Create a reminder/recording (dedup by stream/start/title). */
  add(req: AddReminderRequest): Promise<Result<Reminder>>
  /** Cancel a reminder/recording (stops an in-progress recording). */
  cancel(id: number): Promise<Result<Reminder>>
  /** Reply to a recording-vs-playback conflict prompt. */
  resolveConflict(req: ResolveConflictRequest): Promise<Result<{ ok: true }>>
  /** Subscribe to reminder row changes (status / filePath). */
  onUpdated(cb: (e: ReminderUpdatedEvent) => void): Unsubscribe
  /** Subscribe to "open this channel" requests from a clicked notification. */
  onOpenChannel(cb: (e: ReminderOpenChannelEvent) => void): Unsubscribe
  /** TV mode: a reminder is due, to show inside the app. */
  onPrompt(cb: (e: { reminder: Reminder }) => void): Unsubscribe
  /** Subscribe to recording-vs-playback conflicts that need a user decision. */
  onConflict(cb: (e: RecordingConflictEvent) => void): Unsubscribe
  /** Subscribe to "conflict prompt resolved/closed" (dismiss the dialog). */
  onConflictResolved(cb: (e: RecordingConflictResolvedEvent) => void): Unsubscribe
}

export interface LogsApi {
  /** Recent journal entries (newest kept when limit trims), optional level filter. */
  list(limit?: number, level?: LogLevel | 'all'): Promise<Result<LogEntry[]>>
  /** Copy formatted journal entries to the OS clipboard via Electron's native clipboard. */
  copy(limit?: number, level?: LogLevel | 'all'): Promise<Result<{ count: number }>>
  /** Clear the in-memory buffer + the on-disk file. */
  clear(): Promise<Result<{ ok: true }>>
  /** Reveal the on-disk log folder in the OS file manager. */
  openFolder(): Promise<Result<{ ok: true }>>
  /** Append a renderer-side entry (used by the global error handlers). */
  write(level: LogLevel, scope: string, message: string): Promise<Result<{ ok: true }>>
  /** Submit voluntary user feedback / bug report (creates GitHub Issue via relay or fallback URL). */
  sendFeedback(req: SendFeedbackRequest): Promise<Result<SendFeedbackResponse>>
}

export interface DownloadsApi {
  add(req: AddDownloadRequest): Promise<Result<DownloadItem>>
  list(): Promise<Result<DownloadItem[]>>
  pause(id: number): Promise<Result<DownloadItem>>
  resume(id: number): Promise<Result<DownloadItem>>
  cancel(id: number): Promise<Result<DownloadItem>>
  reorder(req: ReorderQueueRequest): Promise<Result<DownloadItem[]>>
  /**
   * Re-queue EVERY failed download at once, resetting their retry budgets.
   * Returns how many were restarted. Items resume from their `.part`, so
   * nothing already transferred is downloaded again.
   */
  retryAllFailed(): Promise<Result<{ restarted: number }>>
  clearCompleted(): Promise<Result<{ removed: number }>>
  /**
   * Resolve the on-disk path of an already-downloaded movie for local playback.
   * Returns `{ path: null }` if not downloaded or the file no longer exists.
   */
  localPath(
    streamId: number,
    kind?: DownloadKind,
    sourceId?: string
  ): Promise<Result<LocalPathResult>>
  /**
   * All stream ids with a completed download on record (queue + history). Used to
   * persistently flag "already downloaded" items, even after a restart.
   */
  completedIds(): Promise<Result<{ ids: number[] }>>
  /** The movie / series a download comes from, to open its page (null if unknown). */
  findSource(
    streamId: number,
    kind: DownloadKind,
    sourceId?: string
  ): Promise<Result<DownloadSource>>
  /** Subscribe to per-item byte/speed/ETA progress ticks. */
  onProgress(cb: (e: DownloadProgressEvent) => void): Unsubscribe
  /** Subscribe to status transitions (completed/failed/etc.). */
  onState(cb: (e: DownloadStateEvent) => void): Unsubscribe
}

export interface LibraryApi {
  /** Files on disk (entries whose file is gone are dropped first, unless the folder is missing). */
  list(): Promise<Result<LibraryListing>>
  /** Scan the download folder for video files added by hand. */
  refresh(): Promise<Result<LibraryRefreshResult>>
  /** Send one entry's file to the Recycle Bin (never deleted for good). */
  remove(id: number): Promise<Result<void>>
  /** Rows changed in the background (audio / subtitle tracks read from the files). */
  onChanged(cb: () => void): Unsubscribe
}

export interface PlayerApi {
  play(req: PlayRequest): Promise<Result<PlayerStatus>>
  pause(): Promise<Result<PlayerStatus>>
  resume(): Promise<Result<PlayerStatus>>
  stop(): Promise<Result<PlayerStatus>>
  seek(req: SeekRequest): Promise<Result<PlayerStatus>>
  setVolume(req: VolumeRequest): Promise<Result<PlayerStatus>>
  setFullscreen(req: FullscreenRequest): Promise<Result<PlayerStatus>>
  status(): Promise<Result<PlayerStatus>>
  /** Cycle to the next embedded subtitle track. */
  cycleSubtitle(): Promise<Result<PlayerStatus>>
  /** Cycle to the next audio track. */
  cycleAudio(): Promise<Result<PlayerStatus>>
  /** Show/hide subtitles. */
  setSubtitleVisible(req: SubtitleVisibleRequest): Promise<Result<PlayerStatus>>
  /** Start recording the playing stream to disk (Live subfolder). */
  startRecording(req: StartRecordingRequest): Promise<Result<PlayerStatus>>
  /** Stop the current recording. */
  stopRecording(): Promise<Result<PlayerStatus>>
  /** TV mode: relay a remote key to the video (closed list, see mpvRemoteKey). */
  remoteKey(req: { key: MpvRemoteKey }): Promise<Result<{ ok: true }>>
  /** TV mode: put the video back in front once an alert was answered. */
  videoFront(): Promise<Result<{ ok: true }>>
  onPosition(cb: (e: PlayerPositionEvent) => void): Unsubscribe
  onState(cb: (e: PlayerStateEvent) => void): Unsubscribe
  /** TV mode: previous / next pressed in the video window. */
  onRemote(cb: (e: { action: 'next' | 'previous' }) => void): Unsubscribe
}

export interface ConnectionLockApi {
  /** Subscribe to "connection busy" changes (download vs playback contention). */
  onBusyChange(
    cb: (e: { busy: boolean; reason: 'download' | 'playback' | null }) => void
  ): Unsubscribe
}

export interface RemoteServerApi {
  /** Current status of the LAN phone remote server (URL, QR SVG, clients). */
  status(): Promise<Result<RemoteServerStatus>>
  /** Rotate the pairing secret, revoking every previously paired phone. */
  regenerateToken(): Promise<Result<RemoteServerStatus>>
  /** Stop an active/paused remote playback (Samsung TV or phone) and release its IPTV lock. */
  stopActivity(device: 'samsung' | 'phone' | 'all'): Promise<Result<RemoteServerStatus>>
  /** Live updates when the server starts/stops, clients connect, or token rotates. */
  onStatus(cb: (status: RemoteServerStatus) => void): Unsubscribe
  /** Navigation action sent from a paired phone's D-pad. */
  onNav(cb: (e: RemoteNavEvent) => void): Unsubscribe
  /** Search text sent from a paired phone to open global search on the TV. */
  onSearch(cb: (e: RemoteSearchEvent) => void): Unsubscribe
  /** Playback request triggered from a paired phone (keeps TV bar & neighbors in sync). */
  onPlay(cb: (req: PlayRequest) => void): Unsubscribe
  /** One or more catalogues were refreshed from a paired phone. */
  onCatalogRefreshed(cb: () => void): Unsubscribe
}

/** « Appareils de la maison » : this PC kept in step with the Android apps of the home. */
export interface HouseholdApi {
  status(): Promise<Result<HouseholdStatus>>
  /** Shows a code for 5 minutes: a device typing it joins this PC's household. */
  startPairing(): Promise<Result<HouseholdStatus>>
  cancelPairing(): Promise<Result<HouseholdStatus>>
  /** Joins the household of the device showing `code`. */
  join(code: string): Promise<Result<HouseholdStatus>>
  /** Leaves the household: this PC keeps its data, the others forget nothing. */
  leave(): Promise<Result<HouseholdStatus>>
  /** Takes a device off the list (it comes back if it answers again). */
  forget(peerId: string): Promise<Result<HouseholdStatus>>
  syncNow(): Promise<Result<HouseholdStatus>>
  onStatus(cb: (status: HouseholdStatus) => void): Unsubscribe
  onNotice(cb: (notice: HouseholdNotice) => void): Unsubscribe
}

/** The complete API exposed at `window.api`. */
export interface RendererApi {
  app: AppApi
  connection: ConnectionApi
  settings: SettingsApi
  tmdb: TmdbApi
  catalog: CatalogApi
  series: SeriesApi
  live: LiveApi
  favorites: FavoritesApi
  progress: ProgressApi
  reco: RecoApi
  reminders: RemindersApi
  logs: LogsApi
  downloads: DownloadsApi
  library: LibraryApi
  player: PlayerApi
  connectionLock: ConnectionLockApi
  remoteServer: RemoteServerApi
  household: HouseholdApi
}
