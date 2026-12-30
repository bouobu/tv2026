/**
 * The typed IPC contract. SOURCE OF TRUTH for request/response payloads.
 *
 * `IpcContract` maps each invoke channel to its { request, response } shape.
 * `EventContract` maps each event channel to its payload type.
 *
 * - Main process: implement a handler per channel typed by these shapes
 *   (see src/main/ipc/handlers.ts and the `IpcHandlers` helper type).
 * - Preload: exposes a typed `window.api` derived from this contract.
 *
 * Every invoke response is wrapped in Result<T> so failures are type-safe and
 * never thrown across the boundary.
 */

import type { MpvRemoteKey } from '../mpvRemoteKey'
import type { Result } from '../types/common'
import type { SendFeedbackRequest, SendFeedbackResponse } from '../types/feedback'
import type { LibraryListing, LibraryRefreshResult } from '../types/library'
import type { RemoteNavEvent, RemoteSearchEvent, RemoteServerStatus } from '../types/remoteServer'
import type { HouseholdNotice, HouseholdStatus } from '../types/household'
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
  FullEpgRequest,
  GuideSearchResult,
  ListLiveRequest,
  LiveCategory,
  LiveStream,
  RefreshLiveResult,
  SearchLiveRequest,
  ShortEpgRequest
} from '../types/live'
import type {
  AddFavoriteRequest,
  FavoriteItem,
  FavoriteKind,
  FavoriteRef
} from '../types/favorites'
import type { ProgressRef, SetWatchedRequest, WatchProgress } from '../types/progress'
import type { ListLogsRequest, LogEntry, WriteLogRequest } from '../types/logs'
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
  DownloadProgressEvent,
  DownloadStateEvent,
  DownloadSource,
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
import type { Page } from '../types/common'
import type {
  DismissRecoRequest,
  ForYouRequest,
  RecoItem,
  SimilarRequest
} from '../types/recommendations'
import type { InvokeChannels, EventChannels } from './channels'

/**
 * Map of invoke channel -> { request; response }.
 * `response` is the *unwrapped* success type; the wire type is Result<response>.
 */
export interface IpcContract {
  // app
  [InvokeChannels.APP_INFO]: { request: void; response: AppInfo }
  [InvokeChannels.APP_CHECK_UPDATES]: { request: void; response: UpdateCheckOutcome }
  [InvokeChannels.APP_DOWNLOAD_UPDATE]: { request: void; response: { ok: true } }
  [InvokeChannels.APP_INSTALL_UPDATE]: { request: void; response: { ok: true } }
  [InvokeChannels.APP_GET_UPDATE_STATE]: { request: void; response: UpdateStatusEvent | null }
  [InvokeChannels.APP_TV_MODE_GET]: { request: void; response: { tvMode: boolean } }
  [InvokeChannels.APP_POWER]: {
    request: { action: 'quit' | 'sleep' | 'shutdown' }
    response: { ok: true }
  }
  [InvokeChannels.APP_LOGIN_ITEM_GET]: { request: void; response: { enabled: boolean } }
  [InvokeChannels.APP_LOGIN_ITEM_SET]: {
    request: { enabled: boolean }
    response: { enabled: boolean }
  }

  // connection / settings
  [InvokeChannels.CONNECTION_TEST]: { request: void; response: ConnectionTestResult }
  [InvokeChannels.CONNECTIONS_LIST]: { request: void; response: IptvConnectionProfile[] }
  [InvokeChannels.CONNECTIONS_SAVE]: { request: SaveConnectionInput; response: IptvConnectionProfile }
  [InvokeChannels.CONNECTIONS_DELETE]: { request: { id: string }; response: IptvConnectionProfile[] }
  [InvokeChannels.CONNECTIONS_SET_MASTER]: { request: { id: string }; response: IptvConnectionProfile[] }
  [InvokeChannels.CONNECTIONS_TEST]: { request: { id: string }; response: ConnectionTestResult }
  [InvokeChannels.CREDENTIALS_GET]: { request: void; response: CredentialsStatus }
  [InvokeChannels.CREDENTIALS_SET]: { request: XtreamCredentials; response: CredentialsStatus }
  [InvokeChannels.CREDENTIALS_CLEAR]: { request: void; response: CredentialsStatus }
  [InvokeChannels.M3U_SET]: { request: M3uConfigInput; response: CredentialsStatus }
  [InvokeChannels.M3U_CLEAR]: { request: void; response: CredentialsStatus }
  [InvokeChannels.M3U_PICK_FILE]: { request: void; response: { path: string | null } }
  [InvokeChannels.SETTINGS_GET]: { request: void; response: AppSettings }
  [InvokeChannels.SETTINGS_SET]: { request: Partial<AppSettings>; response: AppSettings }
  [InvokeChannels.PICK_DOWNLOAD_DIR]: { request: void; response: { path: string | null } }

  // TMDB API key (encrypted; renderer only ever sees a status)
  [InvokeChannels.TMDB_GET_STATUS]: { request: void; response: TmdbKeyStatus }
  [InvokeChannels.TMDB_SET_KEY]: { request: { key: string }; response: TmdbKeyStatus }
  [InvokeChannels.TMDB_CLEAR_KEY]: { request: void; response: TmdbKeyStatus }

  // catalogue
  [InvokeChannels.CATALOG_LIST_CATEGORIES]: { request: { sourceScope?: SourceScope } | void; response: VodCategory[] }
  [InvokeChannels.CATALOG_LIST_STREAMS]: { request: ListStreamsRequest; response: Page<VodStream> }
  [InvokeChannels.CATALOG_GET_INFO]: { request: { streamId: number; sourceId?: string }; response: VodInfo }
  [InvokeChannels.CATALOG_VERSIONS]: {
    request: { streamId: number; sourceId?: string; sourceScope?: SourceScope }
    response: TitleVersions<VodStream>
  }
  [InvokeChannels.CATALOG_CHECK_FILE]: {
    request: { streamId: number; manual?: boolean; sourceId?: string }
    response: FileCheckResult
  }
  [InvokeChannels.CATALOG_ANALYZE_FILE]: { request: { streamId: number; sourceId?: string }; response: FileCheckResult }
  [InvokeChannels.CATALOG_SEARCH]: { request: SearchRequest; response: Page<VodStream> }
  [InvokeChannels.CATALOG_REFRESH]: {
    request: RefreshCatalogRequest
    response: RefreshCatalogResult
  }
  [InvokeChannels.CATALOG_GROUPING_NEEDED]: {
    request: void
    response: { needed: boolean; updating: boolean }
  }
  [InvokeChannels.CATALOG_GROUP]: { request: void; response: { ok: true } }

  // series
  [InvokeChannels.SERIES_LIST_CATEGORIES]: { request: { sourceScope?: SourceScope } | void; response: SeriesCategory[] }
  [InvokeChannels.SERIES_LIST]: { request: ListSeriesRequest; response: Page<SeriesStream> }
  [InvokeChannels.SERIES_GET_INFO]: { request: { seriesId: number; sourceId?: string }; response: SeriesInfo }
  [InvokeChannels.SERIES_VERSIONS]: {
    request: { seriesId: number; sourceId?: string; sourceScope?: SourceScope }
    response: TitleVersions<SeriesStream>
  }
  [InvokeChannels.SERIES_EPISODE_NEIGHBORS]: {
    request: { seriesId: number; episodeId: number; sourceId?: string }
    response: EpisodeNeighbors
  }
  [InvokeChannels.SERIES_SEARCH]: { request: SearchSeriesRequest; response: Page<SeriesStream> }
  [InvokeChannels.SERIES_REFRESH]: { request: RefreshCatalogRequest; response: RefreshSeriesResult }

  // live
  [InvokeChannels.LIVE_LIST_CATEGORIES]: { request: { sourceScope?: SourceScope } | void; response: LiveCategory[] }
  [InvokeChannels.LIVE_LIST]: { request: ListLiveRequest; response: Page<LiveStream> }
  [InvokeChannels.LIVE_SEARCH]: { request: SearchLiveRequest; response: Page<LiveStream> }
  [InvokeChannels.LIVE_REFRESH]: { request: RefreshCatalogRequest; response: RefreshLiveResult }
  [InvokeChannels.LIVE_NEIGHBORS]: { request: { streamId: number; sourceId?: string }; response: ChannelNeighbors }
  [InvokeChannels.LIVE_EPG]: { request: ShortEpgRequest; response: EpgEntry[] }
  [InvokeChannels.LIVE_FULL_EPG]: { request: FullEpgRequest; response: EpgEntry[] }
  [InvokeChannels.LIVE_SEARCH_GUIDE]: { request: { query: string; sourceScope?: SourceScope }; response: GuideSearchResult }

  // favorites
  [InvokeChannels.FAVORITES_LIST]: { request: { kind: FavoriteKind }; response: FavoriteItem[] }
  [InvokeChannels.FAVORITES_ADD]: { request: AddFavoriteRequest; response: { ok: true } }
  [InvokeChannels.FAVORITES_REMOVE]: { request: FavoriteRef; response: { ok: true } }

  // watch progress
  [InvokeChannels.PROGRESS_LIST]: { request: void; response: WatchProgress[] }
  [InvokeChannels.PROGRESS_CLEAR]: { request: ProgressRef; response: { ok: true } }
  [InvokeChannels.PROGRESS_SET_WATCHED]: { request: SetWatchedRequest; response: { ok: true } }

  // local recommendations
  [InvokeChannels.RECO_FOR_YOU]: { request: ForYouRequest; response: RecoItem[] }
  [InvokeChannels.RECO_SIMILAR]: { request: SimilarRequest; response: RecoItem[] }
  [InvokeChannels.RECO_DISMISS]: { request: DismissRecoRequest; response: { ok: true } }
  [InvokeChannels.RECO_RESET_DISMISSED]: { request: void; response: { cleared: number } }

  // reminders / scheduled recordings
  [InvokeChannels.REMINDERS_LIST]: { request: void; response: Reminder[] }
  [InvokeChannels.REMINDERS_ADD]: { request: AddReminderRequest; response: Reminder }
  [InvokeChannels.REMINDERS_CANCEL]: { request: { id: number }; response: Reminder }
  [InvokeChannels.RECORDING_RESOLVE_CONFLICT]: {
    request: ResolveConflictRequest
    response: { ok: true }
  }

  // journal (lightweight app logs)
  [InvokeChannels.LOGS_GET]: { request: ListLogsRequest; response: LogEntry[] }
  [InvokeChannels.LOGS_COPY]: { request: ListLogsRequest; response: { count: number } }
  [InvokeChannels.LOGS_CLEAR]: { request: void; response: { ok: true } }
  [InvokeChannels.LOGS_OPEN_FOLDER]: { request: void; response: { ok: true } }
  [InvokeChannels.LOGS_WRITE]: { request: WriteLogRequest; response: { ok: true } }
  [InvokeChannels.FEEDBACK_SEND]: { request: SendFeedbackRequest; response: SendFeedbackResponse }

  // downloads
  [InvokeChannels.DOWNLOAD_ADD]: { request: AddDownloadRequest; response: DownloadItem }
  [InvokeChannels.DOWNLOAD_LIST]: { request: void; response: DownloadItem[] }
  [InvokeChannels.DOWNLOAD_PAUSE]: { request: { id: number }; response: DownloadItem }
  [InvokeChannels.DOWNLOAD_RESUME]: { request: { id: number }; response: DownloadItem }
  [InvokeChannels.DOWNLOAD_CANCEL]: { request: { id: number }; response: DownloadItem }
  [InvokeChannels.DOWNLOAD_REORDER]: { request: ReorderQueueRequest; response: DownloadItem[] }
  [InvokeChannels.DOWNLOAD_RETRY_ALL]: { request: void; response: { restarted: number } }
  [InvokeChannels.DOWNLOAD_CLEAR_COMPLETED]: { request: void; response: { removed: number } }
  [InvokeChannels.DOWNLOAD_LOCAL_PATH]: {
    request: { streamId: number; kind?: DownloadKind; sourceId?: string }
    response: LocalPathResult
  }
  [InvokeChannels.DOWNLOAD_COMPLETED_IDS]: { request: void; response: { ids: number[] } }
  [InvokeChannels.DOWNLOAD_FIND_SOURCE]: {
    request: { streamId: number; kind: DownloadKind; sourceId?: string }
    response: DownloadSource
  }

  // bibliothèque
  [InvokeChannels.LIBRARY_LIST]: { request: void; response: LibraryListing }
  [InvokeChannels.LIBRARY_REFRESH]: { request: void; response: LibraryRefreshResult }
  [InvokeChannels.LIBRARY_DELETE]: { request: { id: number }; response: void }

  // player
  [InvokeChannels.PLAYER_PLAY]: { request: PlayRequest; response: PlayerStatus }
  [InvokeChannels.PLAYER_PAUSE]: { request: void; response: PlayerStatus }
  [InvokeChannels.PLAYER_RESUME]: { request: void; response: PlayerStatus }
  [InvokeChannels.PLAYER_STOP]: { request: void; response: PlayerStatus }
  [InvokeChannels.PLAYER_SEEK]: { request: SeekRequest; response: PlayerStatus }
  [InvokeChannels.PLAYER_VOLUME]: { request: VolumeRequest; response: PlayerStatus }
  [InvokeChannels.PLAYER_FULLSCREEN]: { request: FullscreenRequest; response: PlayerStatus }
  [InvokeChannels.PLAYER_STATUS]: { request: void; response: PlayerStatus }
  [InvokeChannels.PLAYER_CYCLE_SUBTITLE]: { request: void; response: PlayerStatus }
  [InvokeChannels.PLAYER_CYCLE_AUDIO]: { request: void; response: PlayerStatus }
  [InvokeChannels.PLAYER_SET_SUBTITLE_VISIBLE]: {
    request: SubtitleVisibleRequest
    response: PlayerStatus
  }
  [InvokeChannels.PLAYER_START_RECORDING]: {
    request: StartRecordingRequest
    response: PlayerStatus
  }
  [InvokeChannels.PLAYER_STOP_RECORDING]: { request: void; response: PlayerStatus }
  [InvokeChannels.PLAYER_REMOTE_KEY]: { request: { key: MpvRemoteKey }; response: { ok: true } }
  [InvokeChannels.PLAYER_VIDEO_FRONT]: { request: void; response: { ok: true } }

  // phone remote-control server
  [InvokeChannels.REMOTE_SERVER_STATUS]: { request: void; response: RemoteServerStatus }
  [InvokeChannels.REMOTE_SERVER_REGENERATE_TOKEN]: { request: void; response: RemoteServerStatus }
  [InvokeChannels.REMOTE_SERVER_STOP_ACTIVITY]: {
    request: { device: 'samsung' | 'phone' | 'all' }
    response: RemoteServerStatus
  }

  // « Appareils de la maison »
  [InvokeChannels.HOUSEHOLD_STATUS]: { request: void; response: HouseholdStatus }
  [InvokeChannels.HOUSEHOLD_START_PAIRING]: { request: void; response: HouseholdStatus }
  [InvokeChannels.HOUSEHOLD_CANCEL_PAIRING]: { request: void; response: HouseholdStatus }
  [InvokeChannels.HOUSEHOLD_JOIN]: { request: { code: string }; response: HouseholdStatus }
  [InvokeChannels.HOUSEHOLD_LEAVE]: { request: void; response: HouseholdStatus }
  [InvokeChannels.HOUSEHOLD_FORGET]: { request: { peerId: string }; response: HouseholdStatus }
  [InvokeChannels.HOUSEHOLD_SYNC_NOW]: { request: void; response: HouseholdStatus }
}

/** Map of event channel -> payload pushed from main to renderer. */
export interface EventContract {
  [EventChannels.DOWNLOAD_PROGRESS]: DownloadProgressEvent
  [EventChannels.DOWNLOAD_STATE]: DownloadStateEvent
  [EventChannels.PLAYER_POSITION]: PlayerPositionEvent
  [EventChannels.PLAYER_STATE]: PlayerStateEvent
  [EventChannels.PLAYER_REMOTE]: { action: 'next' | 'previous' }
  [EventChannels.APP_BACK]: Record<string, never>
  [EventChannels.CONNECTION_BUSY]: { busy: boolean; reason: 'download' | 'playback' | null }
  [EventChannels.REMINDER_UPDATED]: ReminderUpdatedEvent
  [EventChannels.REMINDER_OPEN_CHANNEL]: ReminderOpenChannelEvent
  [EventChannels.REMINDER_PROMPT]: { reminder: Reminder }
  [EventChannels.RECORDING_CONFLICT]: RecordingConflictEvent
  [EventChannels.RECORDING_CONFLICT_RESOLVED]: RecordingConflictResolvedEvent
  [EventChannels.PROGRESS_CHANGED]: Record<string, never>
  [EventChannels.FAVORITES_CHANGED]: Record<string, never>
  [EventChannels.LIBRARY_CHANGED]: Record<string, never>
  [EventChannels.APP_TV_MODE]: { tvMode: boolean }
  [EventChannels.UPDATE_STATUS]: UpdateStatusEvent
  [EventChannels.REMOTE_SERVER_STATUS]: RemoteServerStatus
  [EventChannels.REMOTE_WEB_NAV]: RemoteNavEvent
  [EventChannels.REMOTE_WEB_SEARCH]: RemoteSearchEvent
  [EventChannels.REMOTE_WEB_PLAY]: PlayRequest
  [EventChannels.REMOTE_WEB_CATALOG_REFRESHED]: Record<string, never>
  [EventChannels.HOUSEHOLD_STATUS]: HouseholdStatus
  [EventChannels.HOUSEHOLD_NOTICE]: HouseholdNotice
  [EventChannels.CONNECTIONS_CHANGED]: Record<string, never>
}

/**
 * Typed main→renderer event emitter (the shape `makeEmitter()` returns).
 * Domain modules (downloads, player, reminders, updater) accept this instead of
 * re-declaring the signature.
 */
export type EventEmitterFn = <C extends keyof EventContract>(
  channel: C,
  payload: EventContract[C]
) => void

/** Convenience aliases. */
export type IpcRequest<C extends keyof IpcContract> = IpcContract[C]['request']
export type IpcResponse<C extends keyof IpcContract> = IpcContract[C]['response']
/** Wire type actually transmitted (Result-wrapped). */
export type IpcWireResponse<C extends keyof IpcContract> = Result<IpcResponse<C>>
export type EventPayload<C extends keyof EventContract> = EventContract[C]

/**
 * Helper type for the main process: the shape of the handler object that must
 * implement every channel. A handler receives the (validated) request and
 * returns a Result of the response (or a Promise thereof).
 */
export type IpcHandlers = {
  [C in keyof IpcContract]: (
    request: IpcRequest<C>
  ) => IpcWireResponse<C> | Promise<IpcWireResponse<C>>
}
