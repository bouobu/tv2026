/**
 * Local LAN HTTP + SSE server for controlling TV2026 from a phone on the same
 * Wi-Fi network.
 *
 * Security invariants:
 *  - Opt-in (off by default in AppSettings).
 *  - Mandatory QR-code pairing: every /api/* and /events request requires a valid
 *    HttpOnly SameSite=Strict session cookie derived from the active secret token.
 *  - Rotating the token immediately invalidates all cookies and drops active SSE
 *    streams.
 *  - Closed API surface: no settings, no credentials, no file deletion, and no
 *    raw filesystem paths accepted from clients (media is played strictly by ID).
 *  - Power actions require `confirm: true` in the request body.
 */
import { createCipheriv, createHmac, randomBytes } from 'crypto'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'http'
import type { AddressInfo } from 'net'
import { extname } from 'path'
import type { LockHolder, LockToken } from '../lock/ConnectionLock'
import { scrubSecrets } from '../log/scrub'
import { normalizeForSearch } from '../store/searchText'
import { titleOf, versionTexts } from '@shared/displayName'
import { filmOffline } from '@shared/titleMarks'
import type { TitleVersion } from '@shared/types/phoneApi'
import type { StreamTarget } from '../m3u/m3uService'
import {
  DEFAULT_SOURCE_ID,
  displayName,
  EventChannels,
  fileProgress,
  resumeRows,
  sourceProgress,
  isRelayState,
  languageBadgeLabel,
  MPV_KEY_FOR_ACTION,
  REMOTE_SERVER_DEFAULT_PORT,
  REMOTE_SERVER_MAX_PORT,
  REMOTE_SERVER_MIN_PORT,
  resumeStart,
  type DownloadItem,
  type EpgEntry,
  type EventEmitterFn,
  type FavoriteItem,
  type FavoriteKind,
  type GuideSearchResult,
  type LangFilter,
  type LibraryItem,
  type LiveCategory,
  type LiveStream,
  type BrowseResponse,
  type FavoriteEntry,
  type FavoritesResponse,
  type ForYouRequest,
  type ForYouResponse,
  type GuideSearchResponse,
  type HlsStartResponse,
  type LibraryEpisode,
  type LibraryMovie,
  type LibraryOther,
  type LibraryResponse,
  type LibrarySeries,
  type LiveNowResponse,
  type MediaLinkResponse,
  type MediaPayload,
  type MovieDetail,
  type Page,
  type PhoneConnection,
  type PhoneState,
  type RefreshState,
  type RefreshTarget,
  type ResumeItem,
  type ResumeResponse,
  type SearchLibraryHit,
  type SearchResponse,
  type SeriesDetail,
  type TvPlayerState,
  type TvStatus,
  type PlayerStatus,
  type PlayRequest,
  type ProgressKind,
  type RecoItem,
  type RemoteNavAction,
  type RemotePlaybackActivity,
  type RemoteServerStatus,
  type SendFeedbackRequest,
  type SendFeedbackResponse,
  type SeriesCategory,
  type SeriesInfo,
  type SeriesStream,
  type VodCategory,
  type VodInfo,
  type VodStream,
  type WatchProgress
} from '@shared/index'
import { isPowerAction, type PowerAction } from '../app/power'
import { setSystemKeepAwake } from '../player/keepAwake'
import { isReadOnlyLibraryPath } from '../library/libraryLogic'
import {
  buildSessionSetCookie,
  constantTimeEqual,
  derivePairingPin,
  derivePwaLaunchToken,
  deriveSessionValue,
  deriveTizenOtaKey,
  isAuthorizedBearer,
  isAuthorizedCookie,
  isTvClient,
  isValidLaunchToken,
  isValidPairingPin,
  PairingTokenStore,
  PinRateLimiter,
  signMediaToken,
  verifyMediaToken,
  type RemoteMediaType
} from './auth'
import { HlsTranscodeManager, needsTizenAudioTranscode, probeLocalMedia } from './hlsSession'
import { loadTvOtaBundle, signTizenOtaBundle } from './tizenBundle'
import {
  APPLE_TOUCH_ICON_180_PNG,
  APPLE_TOUCH_ICON_URL,
  PWA_ICON_512_PNG,
  PWA_ICON_512_URL,
  PWA_ICON_MASKABLE_512_PNG,
  PWA_ICON_MASKABLE_URL
} from './iconPng'
import { MISSING_PHONE_PAGE, PHONE_CSP, type PhoneBundle } from './phoneBundle'
import { createLiveNow, type ChannelRef } from './liveNow'
import { proxyUpstreamMedia, safeUrlMediaFilename, serveLocalMediaFile } from './mediaStream'
import { VodBufferManager } from './vodBuffer'
import { renderUnpairedHtml } from './unpairedHtml'
import { pickLanUrls } from './network'
import { renderQrSvg } from './qrSvg'
import { cleanRating, sanitizeRemoteImage } from './sanitize'
import { syncTvHistory, toTvProgress } from './tvSync'
import { StartedTitles, type TitleWatched } from '../household/startedTitles'

const MAX_BODY_BYTES = 32 * 1024
const SSE_HEARTBEAT_MS = 25_000
const MAX_SSE_CLIENTS = 16
const MAX_MEDIA_STREAMS = 8
const FOR_YOU_LIMIT = 24
const MAX_LIVE_NOW_CHANNELS = 20
const PROXY_LOCK_GRACE_MS = 15_000
const TIZEN_STOP_GRACE_MS = 4_000
const TIZEN_STOP_PENDING_MS = 5_000
const TIZEN_START_RESERVATION_MS = 15_000
const PROXY_LOCK_ACQUIRE_TIMEOUT_MS = 8_000
const MEDIA_ACTIVITY_VOD_GRACE_MS = 15_000
const MEDIA_ACTIVITY_LIVE_GRACE_MS = 2_000
const TV_BUSY_MSG =
  'La TV utilise déjà la connexion IPTV. Arrête la lecture sur la TV, ou télécharge la vidéo pour regarder à deux en même temps.'
const TIZEN_BUSY_MSG =
  'La TV utilise déjà cette connexion IPTV. Arrête la lecture sur la TV, télécharge la vidéo ou utilise ta deuxième source.'
const TIZEN_HLS_BUSY_MSG =
  'La TV utilise déjà la conversion vidéo du PC. Arrête la lecture sur la TV, ou utilise VLC pour un fichier de la bibliothèque.'
const TV_OFFLINE_MSG = 'La TV est hors ligne. Ouvre Zapp sur la TV, puis réessaie.'
const VALID_NAV_ACTIONS = new Set<RemoteNavAction>([
  'up',
  'down',
  'left',
  'right',
  'ok',
  'back',
  'home'
])

const TIZEN_OFFLINE_TTL_MS = 22_000
const TIZEN_MAX_WAIT_MS = 12_000
const TIZEN_CMD_TTL_MS = 20_000
/** Temps laissé à la TV pour recevoir l'ordre de lecture et demander sa vidéo. */
const TV_START_TTL_MS = 2 * TIZEN_CMD_TTL_MS
const TIZEN_MAX_COMMANDS = 16
const VALID_TIZEN_PLAYER_ACTIONS = new Set([
  'toggle',
  'pause',
  'resume',
  'stop',
  'seek',
  'seekDelta',
  'cycleAudio',
  'cycleSubtitle',
  'resync',
  'toggleLiveSync',
  'next'
] as const)

export type TizenPlayerAction =
  | 'toggle'
  | 'pause'
  | 'resume'
  | 'stop'
  | 'seek'
  | 'seekDelta'
  | 'cycleAudio'
  | 'cycleSubtitle'
  | 'resync'
  | 'toggleLiveSync'
  | 'next'

export type TizenMediaPayload = MediaPayload
export type TizenTvPlayerState = TvPlayerState
export type TizenTvStatus = TvStatus

export type TizenTvCommand =
  | {
      type: 'play'
      payload: TizenMediaPayload
      title: string
      fromStart?: boolean
      nextEp?: { payload: TizenMediaPayload; title: string; startSecs?: number }
    }
  | { type: 'player'; action: TizenPlayerAction; value?: number }
  | { type: 'nav'; action: RemoteNavAction }
  | { type: 'search'; query: string }

const IDLE_TIZEN_PLAYER: TizenTvPlayerState = {
  active: false,
  state: 'idle',
  title: '',
  live: false,
  local: false,
  positionSecs: 0,
  durationSecs: 0,
  audioTrack: null,
  subtitleTrack: null
}

export type RemoteRefreshTarget = RefreshTarget
export type RemoteRefreshState = RefreshState
export type RemoteConnectionInfo = PhoneConnection

/** Les copies d'un titre, la meilleure d'abord, et celle qu'ouvre sa carte (regardée en dernier, sinon téléchargée). */
export interface TitleCopies {
  versions: {
    id: number
    sourceId: string
    versionLabel?: string
    containerExtension?: string | null
  }[]
  toOpen: { id: number; sourceId: string } | null
}

export interface RemoteServerDeps {
  platform: NodeJS.Platform
  emit: EventEmitterFn
  /** Optional secrets (e.g. Xtream user/pass) that must never appear in image URLs. */
  getForbiddenUrlTokens: () => string[]
  /** Log helper (never passed raw secrets). */
  log: (level: 'info' | 'warn' | 'error', message: string) => void

  /** Optional multi-IPTV connection registry. */
  listConnections?: () => RemoteConnectionInfo[]
  getMasterConnectionId?: () => string
  resolveSourceIds?: (scope: string) => string[]
  getDefaultSourceScope?: () => 'master' | 'mix'

  // --- Data access (SQLite repos + on-demand series info) ---
  listLibrary: () => LibraryItem[]
  /** Pour dire quels fichiers viennent d'un dossier supplémentaire (NAS). */
  getLibraryDirs?: () => { downloadDir: string | null; extraLibraryDirs: readonly string[] }
  getLibraryItem: (id: number) => LibraryItem | null
  findLibraryByStream: (streamId: number, kind: 'movie' | 'episode') => LibraryItem | null
  resolveLibraryFile: (filePath: string) => Promise<string | null>
  getCompletedDownloadPath: (
    streamId: number,
    kind: 'movie' | 'series',
    sourceId?: string
  ) => string | null
  listCompletedMovieIds: () => number[]

  listVodCategories: (sourceIds?: readonly string[]) => VodCategory[]
  listVodStreams: (
    req: {
      categoryId?: string | null
      page: number
      pageSize: number
      sortBy?: 'name' | 'addedAt' | 'rating' | 'year'
      sortDir?: 'asc' | 'desc'
      lang?: LangFilter | null
    },
    sourceIds?: readonly string[]
  ) => Page<VodStream>
  searchVodStreams: (
    req: {
      query: string
      categoryId?: string | null
      page: number
      pageSize: number
      sortBy?: 'name' | 'addedAt' | 'rating' | 'year'
      sortDir?: 'asc' | 'desc'
      lang?: LangFilter | null
    },
    sourceIds?: readonly string[]
  ) => Page<VodStream>
  getVodStream: (streamId: number, sourceId?: string) => VodStream | null
  getVodInfo: (streamId: number, sourceId?: string) => Promise<VodInfo | null>
  catalogCounts: (sourceIds?: readonly string[]) => { categories: number; streams: number }

  listSeriesCategories: (sourceIds?: readonly string[]) => SeriesCategory[]
  listSeries: (
    req: {
      categoryId?: string | null
      page: number
      pageSize: number
      sortBy?: 'name' | 'lastModified' | 'rating' | 'year'
      sortDir?: 'asc' | 'desc'
      lang?: LangFilter | null
    },
    sourceIds?: readonly string[]
  ) => Page<SeriesStream>
  searchSeries: (
    req: {
      query: string
      categoryId?: string | null
      page: number
      pageSize: number
      sortBy?: 'name' | 'lastModified' | 'rating' | 'year'
      sortDir?: 'asc' | 'desc'
      lang?: LangFilter | null
    },
    sourceIds?: readonly string[]
  ) => Page<SeriesStream>
  getSeries: (seriesId: number, sourceId?: string) => SeriesStream | null
  getSeriesInfo: (seriesId: number, sourceId?: string) => Promise<SeriesInfo>
  getCachedSeriesInfo?: (seriesId: number, sourceId?: string) => SeriesInfo | null
  seriesCounts: (sourceIds?: readonly string[]) => { categories: number; series: number }

  listLiveCategories: (sourceIds?: readonly string[]) => LiveCategory[]
  listLiveChannels: (
    req: {
      categoryId?: string | null
      page: number
      pageSize: number
      sortBy?: 'name' | 'number'
      sortDir?: 'asc' | 'desc'
    },
    sourceIds?: readonly string[]
  ) => Page<LiveStream>
  searchLiveChannels: (
    req: {
      query: string
      categoryId?: string | null
      page: number
      pageSize: number
      sortBy?: 'name' | 'number'
      sortDir?: 'asc' | 'desc'
    },
    sourceIds?: readonly string[]
  ) => Page<LiveStream>
  getLiveChannel: (streamId: number, sourceId?: string) => LiveStream | null
  liveCounts: (sourceIds?: readonly string[]) => { categories: number; channels: number }

  refreshMovies: (sourceId?: string) => Promise<{ categories: number; streams: number }>
  refreshSeries: (sourceId?: string) => Promise<{ categories: number; series: number }>
  refreshLive: (sourceId?: string) => Promise<{ categories: number; channels: number }>
  searchGuide?: (
    query: string,
    limit?: number,
    sourceIds?: readonly string[]
  ) => Promise<GuideSearchResult>
  refreshGuide?: (sourceId?: string) => Promise<number>
  forYou?: (req: ForYouRequest, sourceIds: string[]) => RecoItem[]
  getShortEpg?: (streamId: number, limit: number, sourceId?: string) => Promise<EpgEntry[]>

  listFavorites: (kind: FavoriteKind) => FavoriteItem[]
  addFavorite: (req: {
    sourceId?: string
    kind: FavoriteKind
    itemId: number
    name: string
    image: string | null
    categoryId: string | null
    containerExtension: string | null
    addedAt?: number
  }) => void
  removeFavorite: (kind: FavoriteKind, itemId: number, sourceId?: string) => void

  listProgress: () => WatchProgress[]
  getProgress: (
    kind: 'movie' | 'series' | 'live',
    itemId: number,
    sourceId?: string
  ) => WatchProgress | null
  saveProgress?: (entry: Omit<WatchProgress, 'updatedAt'> & { updatedAt?: number }) => void
  /** A phone or a TV watched it through this PC (« Ma liste », `household/startedTitles.ts`). */
  titleWatched?: TitleWatched
  /** Les copies du titre parmi ces sources, et celle qu'ouvre sa carte. */
  titleVersions?: (
    kind: 'movie' | 'series',
    itemId: number,
    sourceId: string,
    sourceIds?: readonly string[]
  ) => TitleCopies
  /** Une TV ou un téléphone lance cette copie : elle devient la version de son titre. */
  titlePlayed?: (kind: 'movie' | 'series', sourceId: string, itemId: number) => void

  // --- Actions ---
  listActiveDownloads?: () => Array<{
    sourceId?: string
    kind: 'movie' | 'series'
    streamId: number
    status: string
  }>
  enqueueDownload: (req: {
    sourceId?: string
    kind: 'movie' | 'series'
    streamId: number
    seriesId?: number
  }) => Promise<{ ok: true; item: DownloadItem } | { ok: false; message: string }>

  player: {
    getStatus: () => PlayerStatus
    pause: () => Promise<PlayerStatus>
    resume: () => Promise<PlayerStatus>
    stopFromUser: () => Promise<PlayerStatus>
    seek: (positionSecs: number) => Promise<PlayerStatus>
    setVolume: (volume: number, muted?: boolean) => Promise<PlayerStatus>
    setFullscreen: (fullscreen: boolean) => Promise<PlayerStatus>
    cycleAudio: () => Promise<PlayerStatus>
    cycleSubtitle: () => Promise<PlayerStatus>
    relayKey: (key: (typeof MPV_KEY_FOR_ACTION)[keyof typeof MPV_KEY_FOR_ACTION]) => Promise<void>
  }

  /** Executes quit / sleep / shutdown. Returns error string when unsupported. */
  runPowerAction: (action: PowerAction) => { ok: true } | { ok: false; message: string }

  /** Resolve upstream provider stream URL + optional M3U headers for VLC phone proxy. */
  resolveMediaStream?: (req: {
    sourceId?: string
    kind: 'live' | 'movie' | 'series'
    streamId: number
    containerExtension?: string
  }) => StreamTarget

  /** Optional connection-lock hooks enforcing per-connection simultaneous stream limits. */
  streamLock?: {
    current: (sourceId?: string) => LockHolder | null
    acquire: (sourceId?: string) => Promise<LockToken>
    release: (token: LockToken, sourceId?: string) => void
    getCapacity?: (sourceId?: string) => number
    hasFreeSlot?: (sourceId?: string) => boolean
  }

  /** Optional Xtream credentials for AES-256-GCM auto-provisioning of Samsung TV Standalone Mode (Bearer-only). */
  getXtreamCredentials?: () => { baseUrl: string; username: string; password: string } | null

  /** Optional voluntary user feedback submission (used by iPhone Remote PWA & Samsung TV). */
  sendFeedback?: (req: SendFeedbackRequest) => Promise<SendFeedbackResponse>

  /** Page « Zapp » construite ; `null` si `out/phone` est absent. */
  phoneBundle?: PhoneBundle | null
}

interface ResolvedMediaDescriptor {
  title: string
  ext: string
  localPath: string | null
  sourceId?: string
  remote?: {
    sourceId?: string
    kind: 'live' | 'movie' | 'series'
    streamId: number
    containerExtension?: string
  }
}

interface ActiveMediaEntry {
  key: string
  client: 'phone' | 'tizen'
  title: string
  local: boolean
  live: boolean
  activeRequests: number
  graceTimer: ReturnType<typeof setTimeout> | null
}

interface ActiveProxyEntry {
  abort: AbortController
  client: 'phone' | 'tizen'
  sourceId: string
}

function isPrivateLanIpv4(host: string): boolean {
  const parts = host.split('.')
  if (parts.length !== 4) return false
  const nums = parts.map((p) => (/^\d{1,3}$/.test(p) ? Number(p) : -1))
  if (nums.some((n) => n < 0 || n > 255)) return false
  const a = nums[0] ?? -1
  const b = nums[1] ?? -1
  return a === 10 || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31) || a === 127
}

function isAllowedCorsOrigin(origin: string | undefined): boolean {
  if (!origin) return false
  if (origin === 'file://') return true
  const m = /^https?:\/\/([^:/]+)(?::\d{1,5})?$/i.exec(origin)
  const rawHost = m?.[1]
  if (!rawHost) return false
  const host = rawHost.toLowerCase()
  return host === 'localhost' || isPrivateLanIpv4(host)
}

function isAllowedHostHeader(rawHost: string | undefined, boundPort: number): boolean {
  if (!rawHost) return true
  const trimmed = rawHost.trim()
  let host: string
  let portStr: string | undefined
  if (trimmed.startsWith('[')) {
    const m = /^\[([0-9a-fA-F:]+)\](?::(\d{1,5}))?$/.exec(trimmed)
    if (!m?.[1]) return false
    host = m[1].toLowerCase()
    portStr = m[2]
  } else {
    const m = /^([^:/\s]+)(?::(\d{1,5}))?$/.exec(trimmed)
    if (!m?.[1]) return false
    host = m[1].toLowerCase()
    portStr = m[2]
  }
  if (portStr !== undefined && boundPort > 0 && Number(portStr) !== boundPort) {
    return false
  }
  return host === 'localhost' || host === '::1' || isPrivateLanIpv4(host)
}

function safeRequestOrigin(req: IncomingMessage, fallbackBaseUrl: string, boundPort: number): string {
  const rawHost = req.headers.host?.trim()
  if (rawHost && isAllowedHostHeader(rawHost, boundPort)) {
    return `http://${rawHost}`
  }
  return fallbackBaseUrl
}

interface HttpError {
  status: number
  message: string
}

function isHttpError(e: unknown): e is HttpError {
  return (
    typeof e === 'object' &&
    e !== null &&
    'status' in e &&
    typeof (e as HttpError).status === 'number' &&
    'message' in e &&
    typeof (e as HttpError).message === 'string'
  )
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  if (res.headersSent || res.destroyed || res.writableEnded) return
  const payload = JSON.stringify(body)
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY'
  })
  res.end(payload)
}

function buildHtmlCsp(nonce: string): string {
  return [
    "default-src 'self'",
    `script-src 'nonce-${nonce}'`,
    "style-src 'unsafe-inline'",
    "img-src 'self' http: https: data:",
    "media-src 'self'",
    "connect-src 'self'",
    "object-src 'none'",
    "base-uri 'none'",
    "frame-ancestors 'none'",
    "form-action 'self'"
  ].join('; ')
}

/** Les icônes publiques du téléphone, par chemin (la version `?v=` n'y compte pas). */
const PHONE_ICONS = new Map([
  ['/apple-touch-icon.png', APPLE_TOUCH_ICON_180_PNG],
  ['/icon-512.png', PWA_ICON_512_PNG],
  ['/icon-maskable-512.png', PWA_ICON_MASKABLE_512_PNG]
])

function sendHtml(
  res: ServerResponse,
  status: number,
  html: string | Buffer,
  extraHeaders?: Record<string, string>,
  cspNonce?: string
): void {
  if (res.headersSent || res.destroyed || res.writableEnded) return
  res.writeHead(status, {
    'Content-Type': 'text/html; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    ...(cspNonce ? { 'Content-Security-Policy': buildHtmlCsp(cspNonce) } : {}),
    ...extraHeaders
  })
  res.end(html)
}

async function readJsonBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = []
  let total = 0
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    total += buf.length
    if (total > MAX_BODY_BYTES) {
      throw { status: 413, message: 'Requête trop volumineuse.' } satisfies HttpError
    }
    chunks.push(buf)
  }
  const raw = Buffer.concat(chunks).toString('utf8').trim()
  if (!raw) return {}
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    throw { status: 400, message: 'JSON invalide.' } satisfies HttpError
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw { status: 400, message: 'Un objet JSON est attendu.' } satisfies HttpError
  }
  return parsed as Record<string, unknown>
}

/**
 * Position demandée à `/api/play`, pour poursuivre une lecture au même endroit :
 * elle remplace la position enregistrée. `undefined` si absente ou invalide, ou
 * si « depuis le début » l'emporte.
 */
function requestedStartSecs({ startSecs, fromStart }: Record<string, unknown>): number | undefined {
  if (fromStart === true) return undefined
  return typeof startSecs === 'number' && Number.isFinite(startSecs) && startSecs >= 0
    ? Math.floor(startSecs)
    : undefined
}

export class RemoteServer {
  private server: Server | null = null
  private deps: RemoteServerDeps | null = null
  /** Partagé par tous les téléphones : la limite vaut pour le fournisseur. */
  private liveNow: ReturnType<typeof createLiveNow> | null = null
  private tokenStore: PairingTokenStore
  private sseClients = new Set<ServerResponse>()
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null

  private enabled = false
  private desiredPort = REMOTE_SERVER_DEFAULT_PORT
  private boundPort = REMOTE_SERVER_DEFAULT_PORT
  private bindHost = '0.0.0.0'
  private lastError: string | null = null
  private cachedQrForUrl: { url: string; svg: string } | null = null
  private refreshState: RemoteRefreshState = {
    running: false,
    target: null,
    step: null,
    summary: null,
    error: null,
    finishedAt: null
  }
  /** Serializes configure()/stop() transitions so concurrent toggles never leave an orphan server. */
  private opChain: Promise<void> = Promise.resolve()

  /** Ref-counted ConnectionLock lease & abort handles for VLC remote stream proxying. */
  /** Unified ConnectionLock lease shared by remote /media/ proxy, remote HLS and active Samsung TV playback. */
  private remoteLockToken: LockToken | null = null
  private remoteLockSourceId: string | undefined = undefined
  private remoteLockAcquiring: Promise<LockToken | null> | null = null
  private remoteLockAcquiringSourceId: string | undefined = undefined
  private remoteLockCancel: (() => void) | null = null
  private remoteLockReleaseTimer: ReturnType<typeof setTimeout> | null = null
  private remoteLockGeneration = 0
  private tizenRemoteReserveUntil = 0
  private tizenRemoteReserveTimer: ReturnType<typeof setTimeout> | null = null
  private tizenStopPendingUntil = 0

  private readonly activeProxyStreams = new Set<symbol>()
  private activeProxyEntries = new Set<ActiveProxyEntry>()

  /** What phones and TVs watch through this PC, for « Ma liste ». */
  private readonly startedTitles = new StartedTitles()
  /** On-demand ffmpeg HLS session manager (built-in iPhone Safari / Tizen fallback player). */
  private hlsManager: HlsTranscodeManager
  /** Disk-backed read-ahead buffer for remote VOD streaming (Samsung TV). */
  private vodBuffer: VodBufferManager
  private vodBufferSourceId: string | null = null
  private hlsSourceId: string | null = null
  private hlsMediaKey: string | null = null
  private hlsPositionSecs: number | null = null
  private hlsDurationSecs: number | null = null
  private readonly activeMediaRequests = new Set<symbol>()
  private readonly activeMediaEntries = new Map<string, ActiveMediaEntry>()
  private lastEmittedStatusKey = ''
  private readonly pinLimiter = new PinRateLimiter(5, 5 * 60 * 1000)

  /** Connected Samsung Tizen TV state + instant long-poll command channel. */
  private tizenLastSeenAt: number | null = null
  private tizenPlayer: TizenTvPlayerState = { ...IDLE_TIZEN_PLAYER }
  private tizenCommands: Array<{ cmd: TizenTvCommand; at: number }> = []
  private tizenWaiter: {
    res: ServerResponse
    timer: ReturnType<typeof setTimeout>
    cleanup: () => void
  } | null = null
  private tizenOfflineTimer: ReturnType<typeof setTimeout> | null = null
  private lastTizenSnapshot = ''
  private lastTizenPayload: TizenMediaPayload | null = null
  private lastPcPayload: TizenMediaPayload | null = null
  /** Position demandée par `/api/play`, rendue à la TV quand elle ouvre ce titre-là. */
  private tvStart: { payload: TizenMediaPayload; secs: number; until: number } | null = null

  constructor(
    userDataDir: string | null = null,
    bindHost = '0.0.0.0',
    hlsManager?: HlsTranscodeManager
  ) {
    this.tokenStore = new PairingTokenStore(userDataDir)
    this.bindHost = bindHost
    this.hlsManager =
      hlsManager ??
      new HlsTranscodeManager({
        log: (level, message) => this.deps?.log(level, message),
        onActiveChange: (active) => {
          setSystemKeepAwake('remote-hls', active)
          if (!active) {
            this.hlsSourceId = null
            this.hlsMediaKey = null
            this.hlsPositionSecs = null
            this.hlsDurationSecs = null
            this.scheduleRemoteLockRelease(0)
          }
          this.emitStatusIfChanged()
        }
      })
    this.vodBuffer = new VodBufferManager({
      log: (level, message) => this.deps?.log(level, message),
      isClientStillActive: () => Boolean(this.isTizenOnline() && this.tizenPlayer.active),
      onActiveChange: (active) => {
        setSystemKeepAwake('vod-buffer', active)
        if (!active) this.vodBufferSourceId = null
      },
      onIdleReap: () => {
        this.vodBufferSourceId = null
        this.scheduleRemoteLockRelease(0)
      }
    })
  }

  private enqueueOp<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.opChain.then(fn, fn)
    this.opChain = next.then(
      () => undefined,
      () => undefined
    )
    return next
  }

  /** Re-point token persistence once Electron's app.getPath('userData') is ready. */
  setUserDataDir(dir: string): void {
    this.tokenStore = new PairingTokenStore(dir)
    this.cachedQrForUrl = null
  }

  attach(deps: RemoteServerDeps): void {
    this.deps = deps
    this.liveNow = deps.getShortEpg ? createLiveNow(deps.getShortEpg) : null
  }

  /** Apply `AppSettings` (start, stop, or restart on port change). */
  configure(opts: { enabled: boolean; port: number }): Promise<RemoteServerStatus> {
    return this.enqueueOp(async () => {
      const port =
        opts.port === 0
          ? 0
          : Math.max(REMOTE_SERVER_MIN_PORT, Math.min(REMOTE_SERVER_MAX_PORT, Math.trunc(opts.port)))
      const sameConfig =
        this.enabled === opts.enabled &&
        this.desiredPort === port &&
        (!opts.enabled || this.server !== null)
      this.enabled = opts.enabled
      this.desiredPort = port
      if (sameConfig) return this.getStatus()

      await this.stopInternal()
      if (!opts.enabled) {
        this.lastError = null
        this.emitStatus()
        return this.getStatus()
      }

      await this.startInternal(port)
      this.emitStatus()
      return this.getStatus()
    })
  }

  /** Stop an active/paused remote playback (Samsung TV, phone, or all) from the PC UI. */
  stopRemoteActivity(device: 'samsung' | 'phone' | 'all'): RemoteServerStatus {
    const stopSamsung = device === 'samsung' || device === 'all'
    const stopPhone = device === 'phone' || device === 'all'

    if (stopSamsung) {
      this.tizenStopPendingUntil = Date.now() + TIZEN_STOP_PENDING_MS
      if (this.isTizenOnline()) {
        this.enqueueTizenCommand({ type: 'player', action: 'stop' })
      }
      this.tizenPlayer = { ...IDLE_TIZEN_PLAYER }
      this.lastTizenPayload = null
      this.clearTizenReservation()
      this.vodBuffer.stopAll()
      this.vodBufferSourceId = null
      this.abortProxiesByClient('tizen')
      setSystemKeepAwake('tizen-playback', false)
      for (const [key, entry] of this.activeMediaEntries) {
        if (entry.client === 'tizen') {
          if (entry.graceTimer) clearTimeout(entry.graceTimer)
          this.activeMediaEntries.delete(key)
        }
      }
      const hls = this.hlsManager.getActiveSession()
      if (hls?.client === 'tizen') {
        this.stopAllHls(false)
      }
      this.broadcastTizenIfChanged()
      this.deps?.log('info', 'Lecture distante sur la TV Samsung arrêtée depuis le PC')
    }

    if (stopPhone) {
      const hls = this.hlsManager.getActiveSession()
      if (hls && hls.client !== 'tizen') {
        this.stopAllHls(false)
      }
      this.abortProxiesByClient('phone')
      for (const [key, entry] of this.activeMediaEntries) {
        if (entry.client === 'phone') {
          if (entry.graceTimer) clearTimeout(entry.graceTimer)
          this.activeMediaEntries.delete(key)
        }
      }
      this.deps?.log('info', 'Lecture distante sur le téléphone arrêtée depuis le PC')
    }

    // Abort proxied upstream sockets & release remote lock when no remote stream remains.
    if (device === 'all' || this.activeMediaEntries.size === 0) {
      this.abortAllProxies(false)
    }
    if (!this.needsRemoteLock()) {
      this.forceReleaseRemoteLock()
    }
    this.emitStatus()
    return this.getStatus()
  }

  /** Rotate pairing secret, immediately revoking all paired phones. */
  regenerateToken(): RemoteServerStatus {
    this.tokenStore.regenerate()
    this.pinLimiter.reset()
    this.cachedQrForUrl = null
    this.closeAllSse()
    this.resetTizenBridge()
    this.abortAllProxies(false)
    this.clearMediaEntries('all')
    this.stopAllHls(false)
    this.forceReleaseRemoteLock()
    this.deps?.log('info', 'Télécommande téléphone : QR code régénéré (appareils déconnectés)')
    this.emitStatus()
    return this.getStatus()
  }

  /** Stop the HTTP server cleanly on app shutdown. */
  stop(): Promise<void> {
    return this.enqueueOp(async () => {
      this.enabled = false
      await this.stopInternal()
    })
  }

  /** Push updated player state/position to all connected phones over SSE. */
  notifyPlayerChanged(): void {
    if (!this.deps) return
    const st = this.deps.player.getStatus()
    // TV playback takes priority over phone VLC proxy: immediately release the
    // single provider ConnectionLock (even if Safari is backgrounded / 0 SSE clients).
    if (
      st.source === 'stream' &&
      (st.state === 'loading' ||
        st.state === 'reconnecting' ||
        st.state === 'playing' ||
        st.state === 'paused')
    ) {
      if (
        this.activeProxyEntries.size > 0 ||
        this.activeProxyStreams.size > 0 ||
        this.vodBuffer.hasActiveSession() ||
        this.vodBuffer.isProbing()
      ) {
        this.abortAllProxies(false)
      }
      // Only stop remote HLS sessions on TV stream start — local Bibliothèque HLS uses 0 provider connection!
      if (this.hlsManager.hasActiveRemoteSession()) {
        this.stopAllHls(false)
      }
      if (
        this.remoteLockToken !== null ||
        this.remoteLockAcquiring !== null ||
        this.tizenRemoteReserveUntil > 0
      ) {
        this.forceReleaseRemoteLock()
      }
    }
    if (this.sseClients.size === 0) return
    this.broadcastSse('player', st)
  }

  private broadcastSse(event: string, data: unknown): void {
    if (this.sseClients.size === 0) return
    const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`
    for (const client of this.sseClients) {
      if (client.writableEnded || client.destroyed) {
        this.sseClients.delete(client)
        continue
      }
      try {
        client.write(payload)
      } catch {
        this.sseClients.delete(client)
      }
    }
  }

  /** Build deduplicated live playback list across Samsung TV, phone Safari HLS & phone VLC. */
  private getActiveRemotePlaybacks(now = Date.now()): RemotePlaybackActivity[] {
    const out: RemotePlaybackActivity[] = []
    let hasSamsungTelemetry = false
    let hasSamsungActivity = false

    const tizenOnline = this.isTizenOnline(now)
    if (tizenOnline && this.tizenPlayer.active) {
      hasSamsungTelemetry = true
      hasSamsungActivity = true
      const item: RemotePlaybackActivity = {
        id: 'samsung',
        device: 'samsung',
        player: 'tizen',
        title: this.tizenPlayer.title || 'Lecture en cours',
        state: this.tizenPlayer.state === 'paused' ? 'paused' : 'playing',
        live: this.tizenPlayer.live,
        local: this.tizenPlayer.local
      }
      if (!item.live) {
        if (this.tizenPlayer.positionSecs > 0) item.positionSecs = this.tizenPlayer.positionSecs
        if (this.tizenPlayer.durationSecs > 0) item.durationSecs = this.tizenPlayer.durationSecs
      }
      out.push(item)
    }

    const hls = this.hlsManager.getActiveSession()
    if (hls) {
      if (hls.client === 'tizen') {
        if (!hasSamsungTelemetry) {
          hasSamsungActivity = true
          const item: RemotePlaybackActivity = {
            id: 'samsung-hls',
            device: 'samsung',
            player: 'tizen',
            title: hls.title || 'Lecture en cours',
            state: 'playing',
            live: hls.live,
            local: hls.local
          }
          if (!hls.live && hls.durationSecs && hls.durationSecs > 0) {
            item.durationSecs = hls.durationSecs
          }
          out.push(item)
        }
      } else {
        const item: RemotePlaybackActivity = {
          id: 'phone-hls',
          device: 'phone',
          player: 'safari',
          title: hls.title || 'Lecture en cours',
          state: 'playing',
          live: hls.live,
          local: hls.local
        }
        if (!hls.live) {
          const dur = this.hlsDurationSecs ?? hls.durationSecs
          if (this.hlsPositionSecs != null && this.hlsPositionSecs > 0) {
            item.positionSecs = this.hlsPositionSecs
          }
          if (dur && dur > 0) item.durationSecs = dur
        }
        out.push(item)
      }
    }

    for (const entry of this.activeMediaEntries.values()) {
      if (entry.client === 'tizen') {
        if (hasSamsungTelemetry || hasSamsungActivity) continue
        hasSamsungActivity = true
        out.push({
          id: `samsung-media:${entry.key}`,
          device: 'samsung',
          player: 'tizen',
          title: entry.title || 'Lecture en cours',
          state: 'playing',
          live: entry.live,
          local: entry.local
        })
      } else {
        out.push({
          id: `phone-vlc:${entry.key}`,
          device: 'phone',
          player: 'vlc',
          title: entry.title || 'Lecture en cours',
          state: 'playing',
          live: entry.live,
          local: entry.local
        })
      }
    }

    return out
  }

  /** Current status snapshot (including offline QR SVG when running). */
  getStatus(): RemoteServerStatus {
    const running = this.server !== null
    if (!running) {
      return {
        enabled: this.enabled,
        running: false,
        port: this.desiredPort,
        baseUrl: null,
        pairUrl: null,
        pairingPin: null,
        altUrls: [],
        qrSvg: null,
        connectedClients: 0,
        tizenOnline: false,
        activities: [],
        error: this.lastError
      }
    }

    const token = this.tokenStore.getToken()
    const { primaryUrl, altUrls } =
      this.bindHost === '127.0.0.1'
        ? { primaryUrl: `http://127.0.0.1:${this.boundPort}`, altUrls: [] }
        : pickLanUrls(this.boundPort)
    const pairUrl = `${primaryUrl}/pair?t=${encodeURIComponent(token)}`
    if (!this.cachedQrForUrl || this.cachedQrForUrl.url !== pairUrl) {
      this.cachedQrForUrl = { url: pairUrl, svg: renderQrSvg(pairUrl) }
    }

    const now = Date.now()
    return {
      enabled: this.enabled,
      running: true,
      port: this.boundPort,
      baseUrl: primaryUrl,
      pairUrl,
      pairingPin: derivePairingPin(token),
      altUrls,
      qrSvg: this.cachedQrForUrl.svg,
      connectedClients: this.sseClients.size,
      tizenOnline: this.isTizenOnline(now),
      activities: this.getActiveRemotePlaybacks(now),
      error: null
    }
  }

  private buildStatusKey(st: RemoteServerStatus): string {
    return JSON.stringify({
      e: st.enabled,
      r: st.running,
      p: st.port,
      c: st.connectedClients,
      t: st.tizenOnline,
      err: st.error,
      a: st.activities.map((a) => ({
        id: a.id,
        d: a.device,
        pl: a.player,
        ti: a.title,
        s: a.state,
        lv: a.live,
        lo: a.local,
        // Bucket playback clock to 10s intervals to avoid IPC chatter on every 2s Tizen poll.
        pos: a.positionSecs != null ? Math.floor(a.positionSecs / 10) : null,
        dur: a.durationSecs ?? null
      }))
    })
  }

  private emitStatus(): void {
    const st = this.getStatus()
    this.lastEmittedStatusKey = this.buildStatusKey(st)
    this.deps?.emit(EventChannels.REMOTE_SERVER_STATUS, st)
  }

  private emitStatusIfChanged(): void {
    if (!this.deps) return
    const st = this.getStatus()
    const key = this.buildStatusKey(st)
    if (key === this.lastEmittedStatusKey) return
    this.lastEmittedStatusKey = key
    this.deps.emit(EventChannels.REMOTE_SERVER_STATUS, st)
  }

  private beginMediaActivity(
    client: 'phone' | 'tizen',
    type: RemoteMediaType,
    id: number,
    title: string,
    local: boolean
  ): string {
    const key = `${client}:${type}:${id}`
    const existing = this.activeMediaEntries.get(key)
    if (existing) {
      if (existing.graceTimer) {
        clearTimeout(existing.graceTimer)
        existing.graceTimer = null
      }
      existing.activeRequests++
      existing.title = title
      existing.local = local
      existing.live = type === 'live'
    } else {
      this.activeMediaEntries.set(key, {
        key,
        client,
        title,
        local,
        live: type === 'live',
        activeRequests: 1,
        graceTimer: null
      })
    }
    this.emitStatusIfChanged()
    return key
  }

  private endMediaActivity(key: string): void {
    const entry = this.activeMediaEntries.get(key)
    if (!entry) return
    entry.activeRequests = Math.max(0, entry.activeRequests - 1)
    if (entry.activeRequests > 0) return
    if (entry.graceTimer) clearTimeout(entry.graceTimer)
    const graceMs = entry.live ? MEDIA_ACTIVITY_LIVE_GRACE_MS : MEDIA_ACTIVITY_VOD_GRACE_MS
    entry.graceTimer = setTimeout(() => {
      entry.graceTimer = null
      const cur = this.activeMediaEntries.get(key)
      if (cur && cur.activeRequests === 0) {
        this.activeMediaEntries.delete(key)
        this.emitStatusIfChanged()
      }
    }, graceMs)
    entry.graceTimer.unref?.()
  }

  private clearMediaEntries(scope: 'all' | 'remote', silent = false): void {
    let removed = false
    for (const [key, entry] of this.activeMediaEntries) {
      if (scope === 'remote' && entry.local) continue
      if (entry.graceTimer) {
        clearTimeout(entry.graceTimer)
        entry.graceTimer = null
      }
      this.activeMediaEntries.delete(key)
      removed = true
    }
    if (removed && !silent) this.emitStatusIfChanged()
  }

  private async startInternal(port: number): Promise<void> {
    this.lastError = null
    // Ensure a token exists before accepting requests.
    this.tokenStore.getToken()

    const srv = createServer((req, res) => {
      void this.handleRequest(req, res)
    })

    try {
      await new Promise<void>((resolve, reject) => {
        const onError = (err: NodeJS.ErrnoException): void => {
          srv.off('listening', onListen)
          reject(err)
        }
        const onListen = (): void => {
          srv.off('error', onError)
          resolve()
        }
        srv.once('error', onError)
        srv.once('listening', onListen)
        srv.listen(port, this.bindHost)
      })
    } catch (e) {
      const err = e as NodeJS.ErrnoException
      this.lastError =
        err.code === 'EADDRINUSE'
          ? `Le port ${port} est déjà utilisé par un autre programme. Essayez un autre port.`
          : err.code === 'EACCES'
            ? `Accès refusé sur le port ${port}. Choisissez un port supérieur à 1024.`
            : `Impossible de démarrer le serveur : ${err.message}`
      this.deps?.log('error', `Télécommande téléphone : ${this.lastError}`)
      try {
        srv.close()
      } catch {
        // ignore
      }
      return
    }

    const addr = srv.address() as AddressInfo | null
    this.boundPort = addr?.port ?? port
    this.server = srv
    srv.headersTimeout = 15_000
    srv.on('error', (err) => {
      this.deps?.log('warn', `Télécommande téléphone (socket) : ${err.message}`)
    })
    this.heartbeatTimer = setInterval(() => {
      const before = this.sseClients.size
      for (const client of this.sseClients) {
        if (client.writableEnded || client.destroyed) {
          this.sseClients.delete(client)
        } else {
          try {
            client.write('event: ping\ndata: {}\n\n')
          } catch {
            this.sseClients.delete(client)
          }
        }
      }
      if (this.sseClients.size !== before) this.emitStatus()
    }, SSE_HEARTBEAT_MS)
    this.heartbeatTimer.unref?.()
    this.deps?.log('info', `Télécommande téléphone démarrée sur le port ${this.boundPort}`)
  }

  /** Synchronous shutdown hook for Electron `before-quit` (SIGKILL ffmpeg + close sockets). */
  disposeForShutdown(): void {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer)
      this.heartbeatTimer = null
    }
    this.closeAllSse()
    this.resetTizenBridge()
    this.abortAllProxies(false)
    this.hlsManager.disposeForShutdown()
    this.vodBuffer.disposeForShutdown()
    this.forceReleaseRemoteLock()
    this.activeMediaRequests.clear()
    this.clearMediaEntries('all', true)
    this.hlsMediaKey = null
    this.hlsPositionSecs = null
    this.hlsDurationSecs = null
    setSystemKeepAwake('remote-media', false)
    setSystemKeepAwake('remote-hls', false)
    setSystemKeepAwake('tizen-playback', false)
    const srv = this.server
    this.server = null
    if (srv) {
      try {
        srv.close()
        srv.closeAllConnections?.()
      } catch {
        // ignore
      }
    }
  }

  private async stopInternal(): Promise<void> {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer)
      this.heartbeatTimer = null
    }
    this.closeAllSse()
    this.resetTizenBridge()
    this.abortAllProxies(false)
    this.stopAllHls(false)
    this.forceReleaseRemoteLock()
    this.activeMediaRequests.clear()
    this.clearMediaEntries('all')
    this.hlsMediaKey = null
    this.hlsPositionSecs = null
    this.hlsDurationSecs = null
    setSystemKeepAwake('remote-media', false)
    setSystemKeepAwake('remote-hls', false)
    setSystemKeepAwake('tizen-playback', false)
    const srv = this.server
    this.server = null
    if (!srv) return
    await new Promise<void>((resolve) => {
      srv.close(() => resolve())
      // Ensure keep-alive sockets don't delay shutdown.
      srv.closeAllConnections?.()
    })
    this.deps?.log('info', 'Télécommande téléphone arrêtée')
  }

  private closeAllSse(): void {
    const hadClients = this.sseClients.size > 0
    for (const client of this.sseClients) {
      try {
        client.end()
      } catch {
        // ignore
      }
    }
    this.sseClients.clear()
    if (hadClients) this.emitStatus()
  }

  // ---------------------------------------------------------------- Samsung Tizen TV bridge

  private isTizenOnline(now = Date.now()): boolean {
    return this.tizenLastSeenAt !== null && now - this.tizenLastSeenAt <= TIZEN_OFFLINE_TTL_MS
  }

  private getTizenStatus(now = Date.now()): TizenTvStatus {
    const online = this.isTizenOnline(now)
    return {
      online,
      lastSeenAt: this.tizenLastSeenAt,
      player: online
        ? { ...this.tizenPlayer, ...(this.tizenPlayer.active && this.lastTizenPayload ? { payload: this.lastTizenPayload } : {}) }
        : { ...IDLE_TIZEN_PLAYER }
    }
  }

  private broadcastTizenIfChanged(): void {
    const st = this.getTizenStatus()
    const snap = JSON.stringify({ online: st.online, player: st.player })
    if (snap === this.lastTizenSnapshot) return
    this.lastTizenSnapshot = snap
    this.broadcastSse('tizen', st)
    this.emitStatusIfChanged()
  }

  private parseTizenPlayer(raw: unknown): TizenTvPlayerState {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      return { ...IDLE_TIZEN_PLAYER }
    }
    const r = raw as Record<string, unknown>
    const active = r.active === true
    if (!active) return { ...IDLE_TIZEN_PLAYER }
    const state = r.state === 'paused' ? 'paused' : 'playing'
    const title = typeof r.title === 'string' ? r.title.slice(0, 200) : ''
    const pos = Number(r.positionSecs)
    const dur = Number(r.durationSecs)
    return {
      active: true,
      state,
      title,
      live: r.live === true,
      local: r.local === true,
      positionSecs: Number.isFinite(pos) && pos >= 0 ? Math.floor(pos) : 0,
      durationSecs: Number.isFinite(dur) && dur >= 0 ? Math.floor(dur) : 0,
      audioTrack: typeof r.audioTrack === 'string' && r.audioTrack ? r.audioTrack.slice(0, 80) : null,
      subtitleTrack:
        typeof r.subtitleTrack === 'string' && r.subtitleTrack ? r.subtitleTrack.slice(0, 80) : null
    }
  }

  private touchTizenClient(rawPlayer: unknown): void {
    const now = Date.now()
    this.tizenLastSeenAt = now
    const stopPending =
      this.tizenStopPendingUntil > now ||
      this.tizenCommands.some((e) => e.cmd.type === 'player' && e.cmd.action === 'stop')
    if (rawPlayer !== undefined) {
      const parsed = this.parseTizenPlayer(rawPlayer)
      if (!parsed.active) {
        this.tizenStopPendingUntil = 0
        this.tizenPlayer = parsed
        this.lastTizenPayload = null
      } else if (!stopPending) {
        this.tizenPlayer = parsed
      }
    }
    setSystemKeepAwake('tizen-playback', Boolean(this.tizenPlayer.active))
    if (this.tizenOfflineTimer) clearTimeout(this.tizenOfflineTimer)
    this.tizenOfflineTimer = setTimeout(() => {
      this.tizenOfflineTimer = null
      if (!this.isTizenOnline()) {
        this.tizenPlayer = { ...IDLE_TIZEN_PLAYER }
        this.tizenCommands = []
        this.tizenStopPendingUntil = 0
        this.clearTizenReservation()
        this.vodBuffer.stopAll()
        setSystemKeepAwake('tizen-playback', false)
        this.scheduleRemoteLockRelease(0)
        this.broadcastTizenIfChanged()
      }
    }, TIZEN_OFFLINE_TTL_MS + 500)
    this.tizenOfflineTimer.unref?.()
    this.syncTizenRemoteLock()
    this.broadcastTizenIfChanged()
  }

  private markTizenOffline(): void {
    if (this.tizenOfflineTimer) {
      clearTimeout(this.tizenOfflineTimer)
      this.tizenOfflineTimer = null
    }
    this.tizenLastSeenAt = null
    this.tizenPlayer = { ...IDLE_TIZEN_PLAYER }
    this.lastTizenPayload = null
    this.tizenCommands = []
    this.tizenStopPendingUntil = 0
    this.clearTizenReservation()
    this.vodBuffer.stopAll()
    setSystemKeepAwake('tizen-playback', false)
    this.scheduleRemoteLockRelease(0)
    this.resolveTizenWaiter([])
    this.broadcastTizenIfChanged()
  }

  private resetTizenBridge(): void {
    if (this.tizenOfflineTimer) {
      clearTimeout(this.tizenOfflineTimer)
      this.tizenOfflineTimer = null
    }
    this.resolveTizenWaiter([])
    this.tizenLastSeenAt = null
    this.tizenPlayer = { ...IDLE_TIZEN_PLAYER }
    this.lastTizenPayload = null
    this.tizenCommands = []
    this.tizenStopPendingUntil = 0
    this.lastTizenSnapshot = ''
    this.vodBuffer.stopAll()
    setSystemKeepAwake('tizen-playback', false)
  }

  private drainTizenCommands(): TizenTvCommand[] {
    const cutoff = Date.now() - TIZEN_CMD_TTL_MS
    const valid = this.tizenCommands.filter((e) => e.at >= cutoff).map((e) => e.cmd)
    this.tizenCommands = []
    return valid
  }

  private resolveTizenWaiter(commands: TizenTvCommand[]): void {
    const w = this.tizenWaiter
    if (!w) return
    this.tizenWaiter = null
    clearTimeout(w.timer)
    w.cleanup()
    sendJson(w.res, 200, { ok: true, commands })
  }

  private parkTizenWaiter(req: IncomingMessage, res: ServerResponse, waitMs: number): void {
    // At most one open long-poll per TV: close any stale previous waiter immediately.
    if (this.tizenWaiter) {
      this.resolveTizenWaiter([])
    }
    const onAbort = (): void => {
      if (this.tizenWaiter?.res === res) {
        const w = this.tizenWaiter
        this.tizenWaiter = null
        clearTimeout(w.timer)
        w.cleanup()
      }
    }
    const cleanup = (): void => {
      req.off('close', onAbort)
      res.off('close', onAbort)
      res.off('error', onAbort)
    }
    req.on('close', onAbort)
    res.on('close', onAbort)
    res.on('error', onAbort)
    const timer = setTimeout(() => {
      if (this.tizenWaiter?.res === res) {
        this.resolveTizenWaiter([])
      }
    }, waitMs)
    timer.unref?.()
    this.tizenWaiter = { res, timer, cleanup }
  }

  private enqueueTizenCommand(cmd: TizenTvCommand): void {
    if (cmd.type === 'play') {
      this.tizenStopPendingUntil = 0
    }
    const now = Date.now()
    const cutoff = now - TIZEN_CMD_TTL_MS
    this.tizenCommands = this.tizenCommands.filter((e) => e.at >= cutoff)
    if (this.tizenCommands.length >= TIZEN_MAX_COMMANDS) {
      this.tizenCommands.shift()
    }
    this.tizenCommands.push({ cmd, at: now })
    if (this.tizenWaiter) {
      const batch = this.drainTizenCommands()
      this.resolveTizenWaiter(batch)
    }
  }

  // ---------------------------------------------------------------- HTTP router

  private async handleRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const deps = this.deps
    if (!deps) {
      sendJson(res, 503, { error: 'Serveur non initialisé.' })
      return
    }

    const method = req.method ?? 'GET'
    if (!isAllowedHostHeader(req.headers.host, this.boundPort)) {
      sendJson(res, 403, { error: 'Hôte non autorisé.' })
      return
    }
    const originHeader = req.headers.origin
    if (originHeader && isAllowedCorsOrigin(originHeader)) {
      // Never set Access-Control-Allow-Credentials and never allow `Origin: null`:
      // reflect only explicitly allowed local/LAN origins for Bearer-authenticated clients.
      res.setHeader('Vary', 'Origin')
      res.setHeader('Access-Control-Allow-Origin', originHeader)
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, HEAD, OPTIONS')
      res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type, Range')
      res.setHeader('Access-Control-Expose-Headers', 'Content-Length, Content-Range, Accept-Ranges')
      if (method === 'OPTIONS') {
        res.writeHead(204, { 'Cache-Control': 'no-store' })
        res.end()
        return
      }
    }
    let url: URL
    try {
      url = new URL(req.url ?? '/', 'http://localhost')
    } catch {
      sendJson(res, 400, { error: 'URL invalide.' })
      return
    }

    const path = url.pathname
    const token = this.tokenStore.getToken()

    // 1. Public PWA icons (opaque PNGs for iOS Home Screen & Web App Manifest)
    const icon = method === 'GET' ? PHONE_ICONS.get(path) : undefined
    if (icon) {
      res.writeHead(200, {
        'Content-Type': 'image/png',
        'Content-Length': String(icon.length),
        'Cache-Control': 'public, max-age=86400',
        'X-Content-Type-Options': 'nosniff'
      })
      res.end(icon)
      return
    }

    // Public Zapp files: looked up by name in memory, never resolved on disk.
    if (method === 'GET' && path.startsWith('/phone-assets/')) {
      const asset = deps.phoneBundle?.assets.get(path.slice('/phone-assets/'.length))
      if (!asset) {
        sendJson(res, 404, { error: 'Fichier introuvable.' })
        return
      }
      res.writeHead(200, {
        'Content-Type': asset.type,
        'Content-Length': String(asset.body.length),
        'Cache-Control': 'public, max-age=31536000, immutable',
        'X-Content-Type-Options': 'nosniff'
      })
      res.end(asset.body)
      return
    }

    // 1b. Public pairing route (validates QR token → sets 365-day HttpOnly cookie → redirects to /)
    if (method === 'GET' && path === '/pair') {
      const provided = url.searchParams.get('t') ?? ''
      if (!constantTimeEqual(provided, token)) {
        deps.log('warn', `Télécommande /pair : jeton QR invalide (${req.socket.remoteAddress ?? 'inconnu'})`)
        const nonce = randomBytes(16).toString('base64url')
        sendHtml(
          res,
          403,
          renderUnpairedHtml('QR code expiré ou invalide. Scanne le nouveau QR code dans TV2026.', nonce),
          undefined,
          nonce
        )
        return
      }
      res.writeHead(302, {
        Location: '/',
        'Set-Cookie': buildSessionSetCookie(token),
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
        'X-Frame-Options': 'DENY'
      })
      res.end()
      return
    }

    // 1c. Public 6-digit PIN pairing route (fallback for iOS standalone PWA & TV clients, rate-limited)
    if (method === 'POST' && path === '/pair-pin') {
      const clientKey = req.socket.remoteAddress || 'unknown'
      const rate = this.pinLimiter.check(clientKey)
      if (!rate.allowed) {
        sendJson(res, 429, {
          error: `Trop de tentatives. Réessaie dans ${rate.retryAfterSecs} s.`
        })
        return
      }
      let body: Record<string, unknown>
      try {
        body = await readJsonBody(req)
      } catch (e) {
        if (isHttpError(e)) sendJson(res, e.status, { error: e.message })
        else sendJson(res, 400, { error: 'Requête invalide.' })
        return
      }
      const pin = typeof body.pin === 'string' ? body.pin : String(body.pin ?? '')
      if (!isValidPairingPin(pin, token)) {
        this.pinLimiter.recordFailure(clientKey)
        deps.log('warn', `Télécommande /pair-pin : code PIN incorrect (${clientKey})`)
        sendJson(res, 403, { error: 'Code PIN incorrect. Vérifie le code à 6 chiffres dans TV2026.' })
        return
      }
      this.pinLimiter.reset(clientKey)
      const payload = JSON.stringify({
        ok: true,
        ...(body.bearer === true
          ? {
              sessionToken: deriveSessionValue(token),
              otaKey: deriveTizenOtaKey(token)
            }
          : {})
      })
      res.writeHead(200, {
        'Content-Type': 'application/json; charset=utf-8',
        'Set-Cookie': buildSessionSetCookie(token),
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
        'X-Frame-Options': 'DENY'
      })
      res.end(payload)
      return
    }

    const cookieAuthed = isAuthorizedCookie(req.headers.cookie, token)
    const authed = cookieAuthed || isAuthorizedBearer(req.headers.authorization, token)

    // 1d. Dynamic Web App Manifest: embeds a dedicated derived PWA launch token (NEVER the master
    //     pairingToken) ONLY for cookie-authenticated Safari sessions (never Bearer clients).
    if (method === 'GET' && path === '/manifest.webmanifest') {
      const manifest = {
        name: 'Zapp',
        short_name: 'Zapp',
        description: 'Zapp sur téléphone : télécommande et lecteur sur le réseau local',
        start_url: cookieAuthed ? `/?pair=${encodeURIComponent(derivePwaLaunchToken(token))}` : '/',
        scope: '/',
        display: 'standalone',
        background_color: '#100d18',
        theme_color: '#100d18',
        icons: [
          { src: APPLE_TOUCH_ICON_URL, sizes: '180x180', type: 'image/png', purpose: 'any' },
          { src: PWA_ICON_512_URL, sizes: '512x512', type: 'image/png', purpose: 'any' },
          { src: PWA_ICON_MASKABLE_URL, sizes: '512x512', type: 'image/png', purpose: 'maskable' }
        ]
      }
      res.writeHead(200, {
        'Content-Type': 'application/manifest+json; charset=utf-8',
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff'
      })
      res.end(JSON.stringify(manifest))
      return
    }

    // 2. The phone page.
    if (method === 'GET' && path === '/') {
      this.servePairedPage(res, url, token, authed, (headers) => {
        const bundle = deps.phoneBundle
        sendHtml(res, bundle ? 200 : 503, bundle?.indexHtml ?? MISSING_PHONE_PAGE, {
          ...headers,
          'Content-Security-Policy': PHONE_CSP
        })
      })
      return
    }
    // Its address while it was being built. `?pair=` may be the only proof of pairing: a valid one
    // is kept, as the launch token derived here. Nothing of the requested address is echoed.
    if (method === 'GET' && path === '/zapp') {
      const pair = url.searchParams.get('pair')
      let location = '/'
      if (pair !== null) {
        location = isValidLaunchToken(pair, token)
          ? `/?pair=${encodeURIComponent(derivePwaLaunchToken(token))}`
          : '/?pair=expired'
      }
      res.writeHead(302, {
        Location: location,
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
        'X-Frame-Options': 'DENY'
      })
      res.end()
      return
    }

    // 2b. Ephemeral HMAC-signed media route for external phone players (VLC)
    if ((method === 'GET' || method === 'HEAD') && path.startsWith('/media/')) {
      try {
        await this.handleMediaStream(method, path, token, req, res, deps)
      } catch (e) {
        deps.log('warn', `Télécommande /media : ${scrubSecrets((e as Error).message || 'erreur')}`)
        if (!res.headersSent && !res.destroyed) {
          sendJson(res, 500, { error: 'Erreur interne.' })
        } else if (!res.destroyed && !res.writableEnded) {
          res.destroy()
        }
      }
      return
    }

    // 2c. Active HLS manifest & segments for built-in Safari <video> (CoreMedia/AVFoundation
    //     may omit SameSite=Strict cookies on HLS fetches, so routes authenticate via the
    //     144-bit unguessable active sessionId, immediately invalidated on stop/rotation).
    if ((method === 'GET' || method === 'HEAD') && path.startsWith('/hls/')) {
      try {
        const m = /^\/hls\/([^/]+)\/([^/]+)$/.exec(path)
        if (!m?.[1] || !m[2]) {
          sendJson(res, 404, { error: 'Flux HLS introuvable.' })
          return
        }
        await this.hlsManager.serveAsset(m[1], m[2], req, res)
      } catch (e) {
        deps.log('warn', `Télécommande /hls : ${scrubSecrets((e as Error).message || 'erreur')}`)
        if (!res.headersSent && !res.destroyed) {
          sendJson(res, 500, { error: 'Erreur interne.' })
        } else if (!res.destroyed && !res.writableEnded) {
          res.destroy()
        }
      }
      return
    }

    // 3. Everything else requires a valid paired session cookie
    if (!authed) {
      sendJson(res, 401, { error: 'Appareil non appairé. Scanne le QR code dans TV2026.' })
      return
    }

    // 4. SSE stream for real-time player state
    if (method === 'GET' && path === '/events') {
      this.handleSse(req, res, deps)
      return
    }

    try {
      await this.handleApi(method, path, url, token, req, res, deps)
    } catch (e) {
      if (isHttpError(e)) {
        sendJson(res, e.status, { error: e.message })
      } else {
        deps.log('warn', `Télécommande API ${path} : ${(e as Error).message}`)
        sendJson(res, 500, { error: 'Erreur interne.' })
      }
    }
  }

  /**
   * Serves a phone page to paired devices only. Accepts direct 200 pairing via
   * `?pair=<launchToken>` (for iOS PWA start_url) and refreshes the 365-day
   * sliding cookie on every authenticated visit.
   */
  private servePairedPage(
    res: ServerResponse,
    url: URL,
    token: string,
    authed: boolean,
    sendPage: (headers: Record<string, string>) => void
  ): void {
    const pairParam = url.searchParams.get('pair')
    if (authed || (pairParam !== null && isValidLaunchToken(pairParam, token))) {
      sendPage({ 'Set-Cookie': buildSessionSetCookie(token) })
      return
    }
    const nonce = randomBytes(16).toString('base64url')
    const reason =
      pairParam === null
        ? undefined
        : 'Le QR code a changé dans TV2026. Saisis le nouveau code à 6 chiffres affiché dans Réglages → Application.'
    sendHtml(res, 200, renderUnpairedHtml(reason, nonce), undefined, nonce)
  }

  private handleSse(req: IncomingMessage, res: ServerResponse, deps: RemoteServerDeps): void {
    if (this.sseClients.size >= MAX_SSE_CLIENTS) {
      sendJson(res, 503, { error: 'Trop de télécommandes connectées simultanément.' })
      return
    }
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-store',
      Connection: 'keep-alive',
      'X-Content-Type-Options': 'nosniff'
    })
    res.write('retry: 2000\n\n')
    res.write(`event: player\ndata: ${JSON.stringify(deps.player.getStatus())}\n\n`)
    res.write(`event: refresh\ndata: ${JSON.stringify(this.refreshState)}\n\n`)
    res.write(`event: tizen\ndata: ${JSON.stringify(this.getTizenStatus())}\n\n`)
    this.sseClients.add(res)
    this.emitStatus()

    const cleanup = (): void => {
      if (this.sseClients.delete(res)) this.emitStatus()
    }
    req.on('close', cleanup)
    res.on('close', cleanup)
    res.on('error', cleanup)
  }

  private async handleApi(
    method: string,
    path: string,
    url: URL,
    pairingToken: string,
    req: IncomingMessage,
    res: ServerResponse,
    deps: RemoteServerDeps
  ): Promise<void> {
    const forbidden = deps.getForbiddenUrlTokens()
    const img = (u: string | null | undefined): string | null => sanitizeRemoteImage(u, forbidden)

    const connections = deps.listConnections?.() ?? []
    const masterId = deps.getMasterConnectionId?.() ?? 'default'
    const connNameById = new Map(connections.map((c) => [c.id, c.name]))
    const childSourceName = (sid?: string): string | undefined =>
      connections.length > 1 && sid && sid !== masterId ? connNameById.get(sid) : undefined
    const resolveScopeIds = (raw: string | null): string[] | undefined => {
      if (!deps.resolveSourceIds) return undefined
      const effective = raw?.trim() || deps.getDefaultSourceScope?.() || 'master'
      return deps.resolveSourceIds(effective)
    }
    const cleanSourceId = (raw: unknown): string | undefined => {
      if (typeof raw === 'string') {
        const t = raw.trim()
        if (t.length > 0 && t.length <= 64) return t
      }
      return deps.getMasterConnectionId?.()
    }

    /**
     * La copie que montre une fiche : celle demandée ou, avec `latest=1` (une carte de
     * grille), celle du titre regardée en dernier, sinon téléchargée. Et les versions à proposer.
     */
    const openTitle = (
      kind: 'movie' | 'series',
      id: number,
      sourceId: string | undefined
    ): { id: number; sourceId: string | undefined; versions: TitleVersion[] } => {
      const asked = sourceId ?? masterId
      let title: TitleCopies | undefined
      try {
        title = deps.titleVersions?.(kind, id, asked, resolveScopeIds(url.searchParams.get('source')))
      } catch (e) {
        deps.log('warn', `Versions du titre (télécommande) : ${scrubSecrets((e as Error).message)}`)
      }
      if (!title) return { id, sourceId, versions: [] }
      const toOpen = url.searchParams.get('latest') === '1' ? title.toOpen : null
      const shown = toOpen ?? { id, sourceId: asked }
      if (title.versions.length < 2) return { ...shown, versions: [] }
      const several = new Set(title.versions.map((v) => v.sourceId)).size > 1
      const labels = versionTexts(title.versions, (v) =>
        several ? (connNameById.get(v.sourceId) ?? null) : null
      )
      return {
        ...shown,
        versions: title.versions.map((v, i) => ({
          id: v.id,
          sourceId: v.sourceId,
          label: labels[i]!,
          current: v.id === shown.id && v.sourceId === shown.sourceId
        }))
      }
    }
    /** Une lecture commence sur la TV ou le téléphone. */
    const noteStarted = (
      { type, id, seriesId }: { type: unknown; id: number; seriesId?: number },
      sourceId: string | undefined
    ): void => {
      if (!deps.titlePlayed) return
      try {
        if (type === 'movie') deps.titlePlayed('movie', sourceId ?? masterId, id)
        else if (type === 'episode' && seriesId) {
          deps.titlePlayed('series', sourceId ?? masterId, seriesId)
        } else if (type === 'library') {
          // Un fichier dont la source n'est pas connue ne désigne aucune copie.
          const file = deps.getLibraryItem(id)
          if (!file?.sourceId) return
          if (file.kind === 'movie' && file.streamId != null) {
            deps.titlePlayed('movie', file.sourceId, file.streamId)
          } else if (file.kind === 'episode' && file.seriesId != null) {
            deps.titlePlayed('series', file.sourceId, file.seriesId)
          }
        }
      } catch (e) {
        // Ne pas savoir la noter n'empêche pas de regarder.
        deps.log('warn', `Version regardée non notée : ${scrubSecrets((e as Error).message)}`)
      }
    }

    // GET /api/state
    if (method === 'GET' && path === '/api/state') {
      const pcSt = deps.player.getStatus()
      if (pcSt.state === 'idle' || pcSt.state === 'ended' || pcSt.state === 'error') {
        this.lastPcPayload = null
      }
      const defaultScope = deps.getDefaultSourceScope?.() ?? 'master'
      const defaultIds = resolveScopeIds(defaultScope)
      sendJson(res, 200, {
        player: pcSt,
        pcPayload: this.lastPcPayload,
        tizen: this.getTizenStatus(),
        refresh: this.refreshState,
        platform: deps.platform,
        canPowerOff: deps.platform === 'win32',
        hlsAvailable: this.hlsManager.isAvailable(),
        guideAvailable: Boolean(deps.searchGuide),
        connections,
        defaultSourceScope: defaultScope,
        counts: {
          movies: deps.catalogCounts(defaultIds).streams,
          series: deps.seriesCounts(defaultIds).series,
          live: deps.liveCounts(defaultIds).channels,
          library: deps.listLibrary().length
        }
      } satisfies PhoneState)
      return
    }

    // POST /api/tizen/poll — Samsung Tizen TV heartbeat, player telemetry & instant command long-poll (Bearer-only)
    if (method === 'POST' && path === '/api/tizen/poll') {
      if (!isAuthorizedBearer(req.headers.authorization, pairingToken)) {
        sendJson(res, 403, { error: 'Accès réservé au client TV Samsung appairé.' })
        return
      }
      const body = await readJsonBody(req)
      if (body.offline === true) {
        this.markTizenOffline()
        sendJson(res, 200, { ok: true, commands: [] })
        return
      }
      this.touchTizenClient(body.player)
      if (body.telemetryOnly === true) {
        sendJson(res, 200, { ok: true, commands: [] })
        return
      }
      const pending = this.drainTizenCommands()
      if (pending.length > 0) {
        sendJson(res, 200, { ok: true, commands: pending })
        return
      }
      const rawWait = Number(body.waitMs ?? 0)
      const waitMs = Number.isFinite(rawWait)
        ? Math.max(0, Math.min(TIZEN_MAX_WAIT_MS, Math.trunc(rawWait)))
        : 0
      if (waitMs <= 0) {
        sendJson(res, 200, { ok: true, commands: [] })
        return
      }
      this.parkTizenWaiter(req, res, waitMs)
      return
    }

    // GET /api/guide/search?q=... — search upcoming & on-air TV guide programmes across user's live channels
    if (method === 'GET' && path === '/api/guide/search') {
      if (!deps.searchGuide) {
        sendJson(res, 503, { error: 'Recherche dans le guide TV indisponible.' })
        return
      }
      const q = (url.searchParams.get('q') ?? '').trim().slice(0, 120)
      if (q.length < 2) {
        sendJson(res, 200, {
          hits: [],
          truncated: false,
          guideFetchedAt: null,
          guideProgrammes: 0
        } satisfies GuideSearchResponse)
        return
      }
      const guideSourceIds = resolveScopeIds(url.searchParams.get('source'))
      const result = guideSourceIds
        ? await deps.searchGuide(q, 60, guideSourceIds)
        : await deps.searchGuide(q, 60)
      const nowSecs = Math.floor(Date.now() / 1000)
      const hits = result.hits.map((h) => ({
        title: h.title,
        description: h.description,
        startSecs: h.startSecs,
        endSecs: h.endSecs,
        onAir: h.startSecs <= nowSecs && h.endSecs > nowSecs,
        channels: h.channels.map((c) => ({
          id: c.streamId,
          sourceId: c.sourceId,
          sourceName: childSourceName(c.sourceId),
          title: displayName(c.name),
          image: img(c.icon)
        }))
      }))
      sendJson(res, 200, {
        hits,
        truncated: result.truncated,
        guideFetchedAt: result.guideFetchedAt,
        guideProgrammes: result.guideProgrammes
      } satisfies GuideSearchResponse)
      return
    }

    // POST /api/tizen/direct-config — AES-256-GCM encrypted Xtream credentials for Samsung TV Standalone Mode (Bearer-only)
    if (method === 'POST' && path === '/api/tizen/direct-config') {
      if (!isAuthorizedBearer(req.headers.authorization, pairingToken)) {
        sendJson(res, 403, { error: 'Accès réservé au client TV Samsung appairé.' })
        return
      }
      const creds = deps.getXtreamCredentials?.() ?? null
      if (!creds || !creds.baseUrl || !creds.username || !creds.password) {
        sendJson(res, 200, { ok: true, available: false })
        return
      }
      const key = createHmac('sha256', Buffer.from(deriveTizenOtaKey(pairingToken), 'utf8'))
        .update('tv2026-tizen-direct-config-v1')
        .digest()
      const iv = randomBytes(12)
      const cipher = createCipheriv('aes-256-gcm', key, iv)
      const plaintext = Buffer.from(
        JSON.stringify({
          baseUrl: creds.baseUrl,
          username: creds.username,
          password: creds.password
        }),
        'utf8'
      )
      const enc = Buffer.concat([cipher.update(plaintext), cipher.final()])
      const ctWithTag = Buffer.concat([enc, cipher.getAuthTag()])
      sendJson(res, 200, {
        ok: true,
        available: true,
        encrypted: {
          v: 1,
          iv: iv.toString('base64'),
          ct: ctWithTag.toString('base64')
        }
      })
      return
    }

    // POST /api/tizen/sync — watch history & favorites shared with the TV's standalone mode (Bearer-only)
    if (method === 'POST' && path === '/api/tizen/sync') {
      if (!isAuthorizedBearer(req.headers.authorization, pairingToken)) {
        sendJson(res, 403, { error: 'Accès réservé au client TV appairé.' })
        return
      }
      const body = await readJsonBody(req)
      // Without Xtream credentials the TV has no standalone mode, hence no copy to keep.
      if (!deps.saveProgress || !deps.getXtreamCredentials?.()) {
        sendJson(res, 200, { ok: true, available: false })
        return
      }
      const { progressChanged, favoritesChanged, ...result } = syncTvHistory(
        body,
        { ...deps, saveProgress: deps.saveProgress },
        { sourceId: masterId, image: img }
      )
      if (progressChanged) deps.emit(EventChannels.PROGRESS_CHANGED, {})
      if (favoritesChanged) deps.emit(EventChannels.FAVORITES_CHANGED, {})
      sendJson(res, 200, result)
      return
    }

    // GET /api/tizen/bundle | /api/webos/bundle — HMAC-authenticated atomic OTA update bundle for the TV client
    if (method === 'GET' && (path === '/api/tizen/bundle' || path === '/api/webos/bundle')) {
      const bundle = loadTvOtaBundle(path === '/api/webos/bundle' ? 'webos' : 'tizen')
      if (!bundle) {
        sendJson(res, 404, { error: 'Client TV indisponible sur ce serveur.' })
        return
      }
      const mac = signTizenOtaBundle(bundle, deriveTizenOtaKey(pairingToken))
      sendJson(res, 200, { ...bundle, mac })
      return
    }

    // GET /api/library
    if (method === 'GET' && path === '/api/library') {
      const items = deps.listLibrary()
      // Seul ce booléen sort du PC, jamais le chemin.
      const dirs = deps.getLibraryDirs?.()
      const onNas = (i: LibraryItem): boolean =>
        dirs !== undefined &&
        isReadOnlyLibraryPath(i.filePath, dirs.downloadDir, dirs.extraLibraryDirs, deps.platform)
      const progressMap = new Map<string, WatchProgress>()
      const bySource = new Map<string, WatchProgress>()
      for (const p of deps.listProgress()) {
        progressMap.set(`${p.kind}:${p.itemId}`, p)
        bySource.set(`${p.kind}:${p.itemId}:${p.sourceId ?? DEFAULT_SOURCE_ID}`, p)
      }
      const sourcedRow = (
        kind: ProgressKind,
        streamId: number,
        i: LibraryItem
      ): WatchProgress | undefined => {
        const read = (s = DEFAULT_SOURCE_ID): WatchProgress | undefined =>
          bySource.get(`${kind}:${streamId}:${s}`)
        // Sans ligne de sa source ni sans source : la dernière trouvée, comme avant.
        return i.sourceId && (read(i.sourceId) ?? read())
          ? fileProgress(read, i.sourceId, i)
          : progressMap.get(`${kind}:${streamId}`)
      }
      const fileRow = (kind: ProgressKind, i: LibraryItem): WatchProgress | undefined =>
        i.streamId == null
          ? undefined
          : sourcedRow(kind, i.streamId, i)

      const movies: LibraryMovie[] = items
        .filter((i) => i.kind === 'movie')
        .map((i) => {
          const p = fileRow('movie', i)
          return {
            libraryId: i.id,
            streamId: i.streamId,
            source: i.source,
            nas: onNas(i),
            addedAt: i.addedAt,
            title: displayName(i.title),
            image: img(i.image),
            sizeBytes: i.sizeBytes,
            progressPct:
              p && p.durationSecs && p.durationSecs > 0
                ? Math.min(100, Math.round((p.positionSecs / p.durationSecs) * 100))
                : p?.watched
                  ? 100
                  : 0,
            resumeSecs: resumeStart(p ?? null) ?? 0
          }
        })

      // Group episodes by seriesId or seriesName
      const seriesGroups = new Map<string, LibrarySeries>()
      for (const i of items.filter((x) => x.kind === 'episode')) {
        const key = i.seriesId != null ? `id:${i.seriesId}` : `name:${i.seriesName ?? i.title}`
        let g = seriesGroups.get(key)
        if (!g) {
          g = {
            key,
            seriesId: i.seriesId,
            title: displayName(i.seriesName ?? i.title),
            image: img(i.image),
            totalSizeBytes: 0,
            episodes: []
          }
          seriesGroups.set(key, g)
        }
        g.totalSizeBytes += i.sizeBytes ?? 0
        if (!g.image && i.image) g.image = img(i.image)
        const p = fileRow('series', i)
        const episode: LibraryEpisode = {
          libraryId: i.id,
          streamId: i.streamId,
          nas: onNas(i),
          season: i.season,
          episode: i.episode,
          title: displayName(i.title),
          sizeBytes: i.sizeBytes,
          resumeSecs: resumeStart(p ?? null) ?? 0,
          watched: Boolean(p?.watched)
        }
        g.episodes.push(episode)
      }
      for (const g of seriesGroups.values()) {
        g.episodes.sort(
          (a, b) => (a.season ?? 0) - (b.season ?? 0) || (a.episode ?? 0) - (b.episode ?? 0)
        )
      }

      const others: LibraryOther[] = items
        .filter(
          (i): i is LibraryItem & { kind: LibraryOther['kind'] } =>
            i.kind === 'recording' || i.kind === 'file'
        )
        .map((i) => ({
          libraryId: i.id,
          kind: i.kind,
          source: i.source,
          nas: onNas(i),
          addedAt: i.addedAt,
          seriesName: i.seriesName,
          image: img(i.image),
          title: displayName(i.title),
          sizeBytes: i.sizeBytes
        }))

      sendJson(res, 200, {
        movies,
        series: [...seriesGroups.values()],
        others
      } satisfies LibraryResponse)
      return
    }

    // GET /api/resume — in-progress movies/episodes + smart "À suivre" next episode for recently finished episodes
    if (method === 'GET' && path === '/api/resume') {
      // Une entrée par fichier, à sa position la plus récente.
      const allProgress = resumeRows(deps.listProgress())
      // Sans sourceId, une reprise est celle de la source principale.
      const sourceOf = (p: WatchProgress): string | undefined =>
        p.sourceId || deps.getMasterConnectionId?.()
      const keyOf = (p: WatchProgress, id: number): string => `${sourceOf(p) ?? masterId}:${id}`
      const watchedSeries = new Set<string>()
      const activeSeries = new Set<string>()
      const items: ResumeItem[] = []
      // Sans sa série, un épisode ne se relance que par son fichier : le plus récent qui
      // soit lisible parmi ceux de sa source. Un fichier dont aucun téléchargement ne
      // dit la source n'est proposé qu'à la principale.
      const libraryFileOf = async (episodeId: number, sid?: string): Promise<number | null> => {
        const master = !sid || sid === deps.getMasterConnectionId?.()
        const files = deps
          .listLibrary()
          .filter((e) => e.kind === 'episode' && e.streamId === episodeId)
        const own = files.filter((e) => e.sourceId === sid)
        const unknown = master ? files.filter((e) => !e.sourceId) : []
        for (const e of [...own, ...unknown]) {
          if (await deps.resolveLibraryFile(e.filePath)) return e.id
        }
        return null
      }

      for (const p of allProgress) {
        if (p.kind === 'live' || (!p.watched && p.positionSecs > 0)) {
          const sid = sourceOf(p)
          if (p.kind === 'series' && p.seriesId != null) activeSeries.add(keyOf(p, p.seriesId))
          const isLocal =
            p.kind === 'movie'
              ? deps.getCompletedDownloadPath(p.itemId, 'movie', sid) !== null
              : p.kind === 'series'
                ? deps.getCompletedDownloadPath(p.itemId, 'series', sid) !== null ||
                  deps.findLibraryByStream(p.itemId, 'episode') !== null
                : false
          const libraryId =
            p.kind === 'series' && p.seriesId == null ? await libraryFileOf(p.itemId, sid) : null
          items.push({
            kind: p.kind,
            id: p.itemId,
            seriesId: p.seriesId,
            sourceId: sid,
            sourceName: childSourceName(sid),
            title: displayName(p.name),
            image: img(p.image),
            positionSecs: p.positionSecs,
            durationSecs: p.durationSecs,
            local: isLocal,
            ...(libraryId === null ? {} : { libraryId })
          })
          if (items.length >= 40) break
        }
      }

      // Auto-suggest next episode ("À suivre") when the user finished the previous episode of a cached series.
      if (deps.getCachedSeriesInfo && items.length < 40) {
        const watchedEpisodes = new Set(
          allProgress
            .filter((p) => p.kind === 'series' && p.watched)
            .map((p) => keyOf(p, p.itemId))
        )
        for (const p of allProgress) {
          if (items.length >= 40) break
          if (p.kind !== 'series' || !p.watched || p.seriesId == null) continue
          const seriesKey = keyOf(p, p.seriesId)
          if (activeSeries.has(seriesKey) || watchedSeries.has(seriesKey)) continue
          watchedSeries.add(seriesKey)
          const sid = sourceOf(p)
          const info = deps.getCachedSeriesInfo(p.seriesId, sid)
          if (!info) continue
          const flat = info.seasons.flatMap((s) => s.episodes)
          const idx = flat.findIndex((e) => e.episodeId === p.itemId)
          if (idx < 0) continue
          const next = flat.slice(idx + 1).find((e) => !watchedEpisodes.has(keyOf(p, e.episodeId)))
          if (!next) continue
          const pad = (n: number): string => String(n).padStart(2, '0')
          const isLocal =
            deps.getCompletedDownloadPath(next.episodeId, 'series', sid) !== null ||
            deps.findLibraryByStream(next.episodeId, 'episode') !== null
          items.push({
            kind: 'series',
            id: next.episodeId,
            seriesId: p.seriesId,
            sourceId: sid,
            sourceName: childSourceName(sid),
            title: `${displayName(info.name)} S${pad(next.season)}E${pad(next.episodeNum)}`,
            image: img(next.image ?? info.cover ?? p.image),
            positionSecs: 0,
            durationSecs: next.durationSecs,
            local: isLocal,
            nextUp: true
          })
        }
      }
      sendJson(res, 200, { items } satisfies ResumeResponse)
      return
    }

    // GET /api/favorites
    if (method === 'GET' && path === '/api/favorites') {
      const mapFav = (kind: FavoriteKind): FavoriteEntry[] =>
        deps.listFavorites(kind).map((f) => ({
          kind,
          id: f.itemId,
          sourceId: f.sourceId,
          sourceName: childSourceName(f.sourceId),
          title: displayName(f.name),
          image: img(f.image),
          available: f.available
        }))
      sendJson(res, 200, {
        movies: mapFav('movie'),
        series: mapFav('series'),
        live: mapFav('live')
      } satisfies FavoritesResponse)
      return
    }

    // GET /api/browse?kind=movie|series|live&categoryId=&page=1&pageSize=30&sortBy=&sortDir=&source=
    if (method === 'GET' && path === '/api/browse') {
      const kind = url.searchParams.get('kind') ?? 'movie'
      const categoryId = url.searchParams.get('categoryId') || null
      const page = Math.max(1, Number(url.searchParams.get('page') ?? 1) || 1)
      const pageSize = Math.max(1, Math.min(60, Number(url.searchParams.get('pageSize') ?? 30) || 30))
      const rawSortBy = url.searchParams.get('sortBy') ?? ''
      const rawSortDir = url.searchParams.get('sortDir') ?? ''
      const browseSourceIds = resolveScopeIds(url.searchParams.get('source'))
      const lang = browseLangFilter(url.searchParams)
      // Deux sources peuvent donner le même id à deux catégories : `categorySource` dit laquelle.
      const categorySource = url.searchParams.get('categorySource')?.trim()
      const itemSourceIds =
        categoryId && categorySource ? resolveScopeIds(categorySource) : browseSourceIds
      const categoryKey = (sourceId: string | undefined, id: string): string =>
        `${sourceId ?? ''}:${id}`

      if (kind === 'movie') {
        const sortBy: 'name' | 'addedAt' | 'rating' | 'year' =
          rawSortBy === 'name' || rawSortBy === 'addedAt' || rawSortBy === 'rating' || rawSortBy === 'year'
            ? rawSortBy
            : 'addedAt'
        const sortDir: 'asc' | 'desc' =
          rawSortDir === 'asc' || rawSortDir === 'desc'
            ? rawSortDir
            : sortBy === 'name'
              ? 'asc'
              : 'desc'
        const categories = (
          browseSourceIds ? deps.listVodCategories(browseSourceIds) : deps.listVodCategories()
        ).map((c) => ({
          id: c.categoryId,
          sourceId: c.sourceId,
          name: displayName(c.categoryName),
          count: c.streamCount ?? null
        }))
        const catNames = new Map(
          categories.map((c) => [categoryKey(c.sourceId, c.id), c.name])
        )
        const completed = new Set(deps.listCompletedMovieIds())
        for (const libItem of deps.listLibrary()) {
          if (libItem.kind === 'movie' && libItem.streamId != null) completed.add(libItem.streamId)
        }
        const vodParams = {
          categoryId,
          page,
          pageSize,
          sortBy,
          sortDir,
          lang
        }
        const resPage = itemSourceIds
          ? deps.listVodStreams(vodParams, itemSourceIds)
          : deps.listVodStreams(vodParams)
        sendJson(res, 200, {
          kind: 'movie',
          sortBy,
          sortDir,
          categories,
          total: resPage.total,
          page: resPage.page,
          pageSize: resPage.pageSize,
          items: resPage.items.map((m) => ({
            id: m.streamId,
            sourceId: m.sourceId,
            sourceName: childSourceName(m.sourceId),
            title: titleOf(m),
            categoryId: m.categoryId,
            categoryName: catNames.get(categoryKey(m.sourceId, m.categoryId)) ?? '',
            image: img(m.streamIcon),
            rating: cleanRating(m.rating),
            year: m.year,
            ext: m.containerExtension,
            local: filmOffline(m, completed),
            lang: languageBadgeLabel({ audio: m.langAudio ?? null, subFr: Boolean(m.subFr) }),
            versionCount: m.versionCount
          }))
        } satisfies BrowseResponse)
        return
      }

      if (kind === 'series') {
        const sortBy: 'name' | 'lastModified' | 'rating' | 'year' =
          rawSortBy === 'name' ||
          rawSortBy === 'lastModified' ||
          rawSortBy === 'rating' ||
          rawSortBy === 'year'
            ? rawSortBy
            : 'lastModified'
        const sortDir: 'asc' | 'desc' =
          rawSortDir === 'asc' || rawSortDir === 'desc'
            ? rawSortDir
            : sortBy === 'name'
              ? 'asc'
              : 'desc'
        const categories = (
          browseSourceIds ? deps.listSeriesCategories(browseSourceIds) : deps.listSeriesCategories()
        ).map((c) => ({
          id: c.categoryId,
          sourceId: c.sourceId,
          name: displayName(c.categoryName),
          count: c.seriesCount ?? null
        }))
        const catNames = new Map(
          categories.map((c) => [categoryKey(c.sourceId, c.id), c.name])
        )
        const localSeriesEpCounts = new Map<number, number>()
        for (const libItem of deps.listLibrary()) {
          if (libItem.kind === 'episode' && libItem.seriesId != null) {
            localSeriesEpCounts.set(
              libItem.seriesId,
              (localSeriesEpCounts.get(libItem.seriesId) ?? 0) + 1
            )
          }
        }
        const seriesParams = {
          categoryId,
          page,
          pageSize,
          sortBy,
          sortDir,
          lang
        }
        const resPage = itemSourceIds
          ? deps.listSeries(seriesParams, itemSourceIds)
          : deps.listSeries(seriesParams)
        sendJson(res, 200, {
          kind: 'series',
          sortBy,
          sortDir,
          categories,
          total: resPage.total,
          page: resPage.page,
          pageSize: resPage.pageSize,
          items: resPage.items.map((s) => {
            const localEpisodes = localSeriesEpCounts.get(s.seriesId) ?? 0
            return {
              id: s.seriesId,
              sourceId: s.sourceId,
              sourceName: childSourceName(s.sourceId),
              title: titleOf(s),
              categoryId: s.categoryId,
              categoryName: catNames.get(categoryKey(s.sourceId, s.categoryId)) ?? '',
              image: img(s.cover),
              rating: cleanRating(s.rating),
              year: s.year,
              plot: s.plot,
              local: localEpisodes > 0,
              localEpisodes,
              lang: languageBadgeLabel({ audio: s.langAudio ?? null, subFr: Boolean(s.subFr) }),
              versionCount: s.versionCount
            }
          })
        } satisfies BrowseResponse)
        return
      }

      if (kind === 'live') {
        const sortBy: 'name' | 'number' =
          rawSortBy === 'name' || rawSortBy === 'number' ? rawSortBy : 'number'
        const sortDir: 'asc' | 'desc' =
          rawSortDir === 'asc' || rawSortDir === 'desc' ? rawSortDir : 'asc'
        const categories = (
          browseSourceIds ? deps.listLiveCategories(browseSourceIds) : deps.listLiveCategories()
        ).map((c) => ({
          id: c.categoryId,
          sourceId: c.sourceId,
          name: displayName(c.categoryName),
          count: c.channelCount ?? null
        }))
        const catNames = new Map(
          categories.map((c) => [categoryKey(c.sourceId, c.id), c.name])
        )
        const liveParams = {
          categoryId,
          page,
          pageSize,
          sortBy,
          sortDir
        }
        const resPage = itemSourceIds
          ? deps.listLiveChannels(liveParams, itemSourceIds)
          : deps.listLiveChannels(liveParams)
        sendJson(res, 200, {
          kind: 'live',
          sortBy,
          sortDir,
          categories,
          total: resPage.total,
          page: resPage.page,
          pageSize: resPage.pageSize,
          items: resPage.items.map((c) => ({
            id: c.streamId,
            sourceId: c.sourceId,
            sourceName: childSourceName(c.sourceId),
            title: displayName(c.name),
            categoryId: c.categoryId,
            categoryName: catNames.get(categoryKey(c.sourceId, c.categoryId)) ?? '',
            image: img(c.icon),
            number: c.number
          }))
        } satisfies BrowseResponse)
        return
      }

      throw { status: 400, message: 'Type invalide (movie, series ou live).' } satisfies HttpError
    }

    // GET /api/search?q=...&scope=all|movie|series|live|library&categoryId=&page=1&pageSize=24&sortBy=&sortDir=&source=
    if (method === 'GET' && path === '/api/search') {
      const q = (url.searchParams.get('q') ?? '').trim().slice(0, 120)
      const rawScope = url.searchParams.get('scope') ?? 'all'
      const scope: 'all' | 'movie' | 'series' | 'live' | 'library' =
        rawScope === 'movie' ||
        rawScope === 'series' ||
        rawScope === 'live' ||
        rawScope === 'library'
          ? rawScope
          : 'all'
      const categoryId = url.searchParams.get('categoryId') || null
      const page = Math.max(1, Number(url.searchParams.get('page') ?? 1) || 1)
      const defaultPageSize = scope === 'all' ? 20 : 30
      const pageSize = Math.max(
        1,
        Math.min(60, Number(url.searchParams.get('pageSize') ?? defaultPageSize) || defaultPageSize)
      )
      const rawSortBy = url.searchParams.get('sortBy') ?? ''
      const rawSortDir = url.searchParams.get('sortDir') ?? ''
      const searchSourceIds = resolveScopeIds(url.searchParams.get('source'))

      if (!q) {
        sendJson(res, 200, {
          movies: [],
          series: [],
          live: [],
          library: [],
          totals: { movies: 0, series: 0, live: 0, library: 0 },
          scope,
          page,
          pageSize
        } satisfies SearchResponse)
        return
      }

      const allLibrary = deps.listLibrary()
      const completed = new Set(deps.listCompletedMovieIds())
      const localSeriesEpCounts = new Map<number, number>()
      for (const libItem of allLibrary) {
        if (libItem.kind === 'movie' && libItem.streamId != null) {
          completed.add(libItem.streamId)
        } else if (libItem.kind === 'episode' && libItem.seriesId != null) {
          localSeriesEpCounts.set(
            libItem.seriesId,
            (localSeriesEpCounts.get(libItem.seriesId) ?? 0) + 1
          )
        }
      }
      const movieSortBy: 'name' | 'addedAt' | 'rating' | 'year' =
        rawSortBy === 'name' || rawSortBy === 'addedAt' || rawSortBy === 'rating' || rawSortBy === 'year'
          ? rawSortBy
          : 'addedAt'
      const movieSortDir: 'asc' | 'desc' =
        rawSortDir === 'asc' || rawSortDir === 'desc'
          ? rawSortDir
          : movieSortBy === 'name'
            ? 'asc'
            : 'desc'

      const seriesSortBy: 'name' | 'lastModified' | 'rating' | 'year' =
        rawSortBy === 'name' ||
        rawSortBy === 'lastModified' ||
        rawSortBy === 'rating' ||
        rawSortBy === 'year'
          ? rawSortBy
          : 'lastModified'
      const seriesSortDir: 'asc' | 'desc' =
        rawSortDir === 'asc' || rawSortDir === 'desc'
          ? rawSortDir
          : seriesSortBy === 'name'
            ? 'asc'
            : 'desc'

      const liveSortBy: 'name' | 'number' =
        rawSortBy === 'name' || rawSortBy === 'number' ? rawSortBy : 'number'
      const liveSortDir: 'asc' | 'desc' =
        rawSortDir === 'asc' || rawSortDir === 'desc' ? rawSortDir : 'asc'

      const lang = browseLangFilter(url.searchParams)
      const movieSearchParams = {
        query: q,
        categoryId: scope === 'movie' ? categoryId : null,
        page: scope === 'movie' ? page : 1,
        pageSize: scope === 'movie' || scope === 'all' ? pageSize : 1,
        sortBy: movieSortBy,
        sortDir: movieSortDir,
        lang
      }
      const seriesSearchParams = {
        query: q,
        categoryId: scope === 'series' ? categoryId : null,
        page: scope === 'series' ? page : 1,
        pageSize: scope === 'series' || scope === 'all' ? pageSize : 1,
        sortBy: seriesSortBy,
        sortDir: seriesSortDir,
        lang
      }
      const liveSearchParams = {
        query: q,
        categoryId: scope === 'live' ? categoryId : null,
        page: scope === 'live' ? page : 1,
        pageSize: scope === 'live' || scope === 'all' ? pageSize : 1,
        sortBy: liveSortBy,
        sortDir: liveSortDir
      }
      const moviePage = searchSourceIds
        ? deps.searchVodStreams(movieSearchParams, searchSourceIds)
        : deps.searchVodStreams(movieSearchParams)
      const seriesPage = searchSourceIds
        ? deps.searchSeries(seriesSearchParams, searchSourceIds)
        : deps.searchSeries(seriesSearchParams)
      const livePage = searchSourceIds
        ? deps.searchLiveChannels(liveSearchParams, searchSourceIds)
        : deps.searchLiveChannels(liveSearchParams)

      // Search local/NAS Bibliothèque items in memory (normalized accent-insensitive match).
      const words = normalizeForSearch(q).split(' ').filter(Boolean)
      const matchedLib =
        words.length > 0
          ? allLibrary.filter((it) => {
              const hay = normalizeForSearch(`${it.title} ${it.seriesName ?? ''}`)
              return words.every((w) => hay.includes(w))
            })
          : []
      const librarySlice =
        scope === 'library'
          ? matchedLib.slice((page - 1) * pageSize, page * pageSize)
          : scope === 'all'
            ? matchedLib.slice(0, pageSize)
            : []
      const library: SearchLibraryHit[] = librarySlice.map((i) => ({
        libraryId: i.id,
        kind: i.kind,
        source: i.source,
        streamId: i.streamId,
        seriesId: i.seriesId,
        seriesName: i.seriesName ? displayName(i.seriesName) : null,
        season: i.season,
        episode: i.episode,
        title: displayName(i.title),
        image: img(i.image),
        sizeBytes: i.sizeBytes
      }))

      const movies =
        scope === 'movie' || scope === 'all'
          ? moviePage.items.map((m) => ({
              id: m.streamId,
              sourceId: m.sourceId,
              sourceName: childSourceName(m.sourceId),
              title: titleOf(m),
              image: img(m.streamIcon),
              rating: cleanRating(m.rating),
              year: m.year,
              local: filmOffline(m, completed),
              lang: languageBadgeLabel({ audio: m.langAudio ?? null, subFr: Boolean(m.subFr) }),
              versionCount: m.versionCount
            }))
          : []
      const series =
        scope === 'series' || scope === 'all'
          ? seriesPage.items.map((s) => {
              const localEpisodes = localSeriesEpCounts.get(s.seriesId) ?? 0
              return {
                id: s.seriesId,
                sourceId: s.sourceId,
                sourceName: childSourceName(s.sourceId),
                title: titleOf(s),
                image: img(s.cover),
                rating: cleanRating(s.rating),
                year: s.year,
                local: localEpisodes > 0,
                localEpisodes,
                lang: languageBadgeLabel({ audio: s.langAudio ?? null, subFr: Boolean(s.subFr) }),
                versionCount: s.versionCount
              }
            })
          : []
      const live =
        scope === 'live' || scope === 'all'
          ? livePage.items.map((c) => ({
              id: c.streamId,
              sourceId: c.sourceId,
              sourceName: childSourceName(c.sourceId),
              title: displayName(c.name),
              image: img(c.icon)
            }))
          : []

      sendJson(res, 200, {
        movies,
        series,
        live,
        library,
        totals: {
          movies: moviePage.total,
          series: seriesPage.total,
          live: livePage.total,
          library: matchedLib.length
        },
        scope,
        page,
        pageSize
      } satisfies SearchResponse)
      return
    }

    // GET /api/for-you?source=&kind=movie|series — « Pour toi », calculé sur le PC
    if (method === 'GET' && path === '/api/for-you') {
      const kind = url.searchParams.get('kind')
      const request: ForYouRequest = { limit: FOR_YOU_LIMIT }
      if (kind === 'movie' || kind === 'series') request.kind = kind
      const sourceIds = resolveScopeIds(url.searchParams.get('source')) ?? [masterId]
      const items = deps.forYou?.(request, sourceIds) ?? []
      sendJson(res, 200, {
        items: items.map((r) => ({
          kind: r.kind,
          id: r.itemId,
          sourceId: r.sourceId,
          title: titleOf(r),
          image: img(r.image),
          reason: r.reason
        }))
      } satisfies ForYouResponse)
      return
    }

    // GET /api/live/now?ch=<source>:<id>&ch=… — programme en cours des chaînes affichées
    if (method === 'GET' && path === '/api/live/now') {
      const raw = url.searchParams.getAll('ch')
      if (raw.length > MAX_LIVE_NOW_CHANNELS) {
        throw { status: 400, message: 'Trop de chaînes demandées.' } satisfies HttpError
      }
      // Seule une source connue peut atteindre le fournisseur.
      const sources = new Set([masterId, ...connections.map((c) => c.id)])
      const refs = raw.map((ref): ChannelRef => {
        const cut = ref.lastIndexOf(':')
        const sourceId = ref.slice(0, Math.max(cut, 0))
        const digits = ref.slice(cut + 1)
        const id = Number(digits)
        if (!sources.has(sourceId) || !/^[1-9]\d*$/.test(digits) || !Number.isSafeInteger(id)) {
          throw { status: 400, message: 'Référence de chaîne invalide.' } satisfies HttpError
        }
        return { id, sourceId }
      })
      const items = (await this.liveNow?.(refs)) ?? []
      sendJson(res, 200, { items } satisfies LiveNowResponse)
      return
    }

    // GET /api/movie?id=...&sourceId=...
    if (method === 'GET' && path === '/api/movie') {
      const askedId = Number(url.searchParams.get('id'))
      if (!Number.isInteger(askedId) || askedId <= 0) {
        throw { status: 400, message: 'Identifiant de film invalide.' } satisfies HttpError
      }
      const { id, sourceId, versions } = openTitle(
        'movie',
        askedId,
        cleanSourceId(url.searchParams.get('sourceId'))
      )
      const stream = deps.getVodStream(id, sourceId)
      if (!stream) throw { status: 404, message: 'Film introuvable dans le catalogue.' } satisfies HttpError
      let info: VodInfo | null = null
      try {
        info = await deps.getVodInfo(id, sourceId)
      } catch (e) {
        deps.log('warn', `Fiche film #${id} (télécommande) : ${(e as Error).message}`)
      }
      const prog = deps.getProgress('movie', id, sourceId)
      const localPath = await this.resolveLocalForStream(deps, id, 'movie', sourceId)
      const isFav = deps
        .listFavorites('movie')
        .some((f) => f.itemId === id && (!sourceId || !f.sourceId || f.sourceId === sourceId))
      const isQueued = Boolean(
        deps
          .listActiveDownloads?.()
          .some(
            (d) =>
              d.kind === 'movie' &&
              d.streamId === id &&
              (!sourceId || !d.sourceId || d.sourceId === sourceId) &&
              (d.status === 'queued' ||
                d.status === 'downloading' ||
                d.status === 'retrying' ||
                d.status === 'paused')
          )
      )
      const imdbId = info?.imdbId && /^tt\d+$/.test(info.imdbId) ? info.imdbId : null
      sendJson(res, 200, {
        id: stream.streamId,
        sourceId: stream.sourceId ?? sourceId,
        sourceName: childSourceName(stream.sourceId ?? sourceId),
        title: displayName(info?.title ?? stream.name),
        image: img(info?.posterUrl ?? stream.streamIcon),
        rating: cleanRating(info?.rating ?? stream.rating),
        tmdbRating: cleanRating(info?.tmdbRating),
        tmdbVoteCount: info?.tmdbVoteCount ?? null,
        imdbId,
        year: info?.year ?? stream.year,
        genre: info?.genre ?? null,
        plot: info?.plot ?? null,
        director: info?.director ?? null,
        cast: info?.cast ?? null,
        durationSecs: info?.durationSecs ?? null,
        local: localPath !== null,
        queued: isQueued,
        resumeSecs: resumeStart(prog) ?? 0,
        watched: Boolean(prog?.watched),
        favorite: isFav,
        versions
      } satisfies MovieDetail)
      return
    }

    // GET /api/series?id=...&sourceId=...
    if (method === 'GET' && path === '/api/series') {
      const askedId = Number(url.searchParams.get('id'))
      if (!Number.isInteger(askedId) || askedId <= 0) {
        throw { status: 400, message: 'Identifiant de série invalide.' } satisfies HttpError
      }
      const { id, sourceId, versions } = openTitle(
        'series',
        askedId,
        cleanSourceId(url.searchParams.get('sourceId'))
      )
      const info = await deps.getSeriesInfo(id, sourceId)
      // Une seule lecture : les lignes des épisodes de cette série, par source et id.
      const episodeIds = new Set(info.seasons.flatMap((s) => s.episodes.map((ep) => ep.episodeId)))
      const rows = deps
        .listProgress()
        .filter((p) => p.kind === 'series' && episodeIds.has(p.itemId))
      const bySource = new Map(
        rows.map((p) => [`${p.sourceId ?? DEFAULT_SOURCE_ID}:${p.itemId}`, p])
      )
      const progressMap = new Map<number, WatchProgress>()
      for (const p of rows) {
        if (!sourceId || !p.sourceId || p.sourceId === sourceId) {
          // Un titre téléchargé de sa source se lit comme son fichier.
          const read = (s = DEFAULT_SOURCE_ID): WatchProgress | undefined =>
            bySource.get(`${s}:${p.itemId}`)
          progressMap.set(p.itemId, sourceProgress(read, p.sourceId) ?? p)
        }
      }
      const isFav = deps
        .listFavorites('series')
        .some((f) => f.itemId === id && (!sourceId || !f.sourceId || f.sourceId === sourceId))
      const queuedEpIds = new Set(
        (deps.listActiveDownloads?.() ?? [])
          .filter(
            (d) =>
              d.kind === 'series' &&
              (!sourceId || !d.sourceId || d.sourceId === sourceId) &&
              (d.status === 'queued' ||
                d.status === 'downloading' ||
                d.status === 'retrying' ||
                d.status === 'paused')
          )
          .map((d) => d.streamId)
      )
      sendJson(res, 200, {
        id: info.seriesId,
        sourceId: info.sourceId ?? sourceId,
        sourceName: childSourceName(info.sourceId ?? sourceId),
        title: displayName(info.name),
        image: img(info.cover),
        rating: cleanRating(info.rating),
        year: info.year,
        genre: info.genre,
        plot: info.plot,
        favorite: isFav,
        versions,
        seasons: info.seasons.map((s) => ({
          seasonNumber: s.seasonNumber,
          name: s.name,
          episodes: s.episodes.map((ep) => {
            const p = progressMap.get(ep.episodeId)
            const isLocal =
              deps.getCompletedDownloadPath(ep.episodeId, 'series', sourceId) !== null ||
              deps.findLibraryByStream(ep.episodeId, 'episode') !== null
            return {
              id: ep.episodeId,
              season: ep.season,
              episodeNum: ep.episodeNum,
              title: displayName(ep.title),
              durationSecs: ep.durationSecs,
              resumeSecs: resumeStart(p ?? null) ?? 0,
              watched: Boolean(p?.watched),
              local: isLocal,
              queued: !isLocal && queuedEpIds.has(ep.episodeId)
            }
          })
        }))
      } satisfies SeriesDetail)
      return
    }

    // POST /api/play
    if (method === 'POST' && path === '/api/play') {
      const body = await readJsonBody(req)
      const sourceId = cleanSourceId(body.sourceId)
      if (body.target === 'samsung') {
        if (!this.isTizenOnline()) {
          throw { status: 409, message: TV_OFFLINE_MSG } satisfies HttpError
        }
        const type = body.type
        const id = Number(body.id)
        const seriesId = body.seriesId != null ? Number(body.seriesId) : undefined
        const fromStart = body.fromStart === true
        if (
          (type !== 'library' && type !== 'movie' && type !== 'episode' && type !== 'live') ||
          !Number.isInteger(id) ||
          id <= 0
        ) {
          throw { status: 400, message: 'Identifiant média invalide.' } satisfies HttpError
        }
        const desc = await this.resolveMediaDescriptor(deps, { type, id, seriesId, sourceId })
        const playPayload: TizenMediaPayload = {
          type,
          id,
          ...(seriesId !== undefined ? { seriesId } : {}),
          ...(sourceId ? { sourceId } : {})
        }
        let nextEpCmd:
          | { payload: TizenMediaPayload; title: string; startSecs?: number }
          | undefined
        const rawNext = body.nextEp as Record<string, unknown> | undefined
        if (rawNext && typeof rawNext === 'object' && rawNext.payload && typeof rawNext.payload === 'object') {
          const np = rawNext.payload as Record<string, unknown>
          const nType = np.type
          const nId = Number(np.id)
          const nSeriesId = np.seriesId != null ? Number(np.seriesId) : undefined
          const nSourceId = cleanSourceId(np.sourceId) ?? sourceId
          if (
            (nType === 'library' || nType === 'movie' || nType === 'episode' || nType === 'live') &&
            Number.isInteger(nId) &&
            nId > 0
          ) {
            nextEpCmd = {
              payload: {
                type: nType,
                id: nId,
                ...(nSeriesId && Number.isInteger(nSeriesId) ? { seriesId: nSeriesId } : {}),
                ...(nSourceId ? { sourceId: nSourceId } : {})
              },
              title: typeof rawNext.title === 'string' ? rawNext.title.slice(0, 180) : 'Épisode suivant',
              ...(typeof rawNext.startSecs === 'number' && Number.isFinite(rawNext.startSecs) && rawNext.startSecs > 0
                ? { startSecs: Math.floor(rawNext.startSecs) }
                : {})
            }
          }
        }
        this.tizenStopPendingUntil = 0
        this.lastTizenPayload = playPayload
        const startSecs = type === 'live' ? undefined : requestedStartSecs(body)
        this.tvStart =
          startSecs === undefined
            ? null
            : { payload: playPayload, secs: startSecs, until: Date.now() + TV_START_TTL_MS }
        if (!desc.localPath) {
          // Immediately yield any active phone stream on the same 1-connection IPTV source
          // and reserve the lock before the TV even connects to /media/.
          this.preemptPhoneStreamsForTizen(deps, desc.sourceId)
          this.reserveForTizenStart(deps, desc.sourceId)
        } else {
          this.clearTizenReservation()
          this.vodBuffer.stopAll()
          this.vodBufferSourceId = null
        }
        this.enqueueTizenCommand({
          type: 'play',
          payload: playPayload,
          title: desc.title,
          ...(fromStart ? { fromStart: true } : {}),
          ...(nextEpCmd ? { nextEp: nextEpCmd } : {})
        })
        deps.log('info', `Télécommande téléphone : lancement sur TV Samsung (${desc.title})`)
        sendJson(res, 200, {
          ok: true,
          target: 'samsung',
          title: desc.title,
          kind: desc.localPath ? 'local' : 'stream'
        })
        return
      }
      const playReq = await this.buildPlayRequest(deps, body, sourceId)
      const pcType = body.type
      const pcId = Number(body.id)
      const pcSeriesId = body.seriesId != null ? Number(body.seriesId) : undefined
      if (
        (pcType === 'library' || pcType === 'movie' || pcType === 'episode' || pcType === 'live') &&
        Number.isInteger(pcId) &&
        pcId > 0
      ) {
        this.lastPcPayload = {
          type: pcType,
          id: pcId,
          ...(pcSeriesId && Number.isInteger(pcSeriesId) ? { seriesId: pcSeriesId } : {}),
          ...(sourceId ? { sourceId } : {})
        }
      }
      deps.emit(EventChannels.REMOTE_WEB_PLAY, playReq)
      deps.log('info', `Télécommande téléphone : lecture demandée (${playReq.title ?? playReq.mediaKind})`)
      sendJson(res, 200, { ok: true, target: 'pc', title: playReq.title ?? null, kind: playReq.kind })
      return
    }

    // POST /api/media-link — mint a signed VLC playback link (local file preferred, proxy fallback)
    if (method === 'POST' && path === '/api/media-link') {
      const body = await readJsonBody(req)
      const type = body.type
      const id = Number(body.id)
      const seriesId = body.seriesId != null ? Number(body.seriesId) : undefined
      const sourceId = cleanSourceId(body.sourceId)
      if (
        (type !== 'library' && type !== 'movie' && type !== 'episode' && type !== 'live') ||
        !Number.isInteger(id) ||
        id <= 0
      ) {
        throw { status: 400, message: 'Identifiant média invalide.' } satisfies HttpError
      }
      const desc = await this.resolveMediaDescriptor(deps, { type, id, seriesId, sourceId })
      const local = desc.localPath !== null
      const isTizen = isTvClient(body.client)
      if (!local) {
        if (!deps.resolveMediaStream) {
          throw { status: 503, message: 'Lecture sur téléphone non disponible.' } satisfies HttpError
        }
        if (this.isExternalPlaybackBusy(deps, desc.sourceId)) {
          throw { status: 409, message: TV_BUSY_MSG } satisfies HttpError
        }
        if (!isTizen && this.isTizenRemoteBusy(deps, desc.sourceId)) {
          deps.log(
            'warn',
            'Télécommande téléphone : lien média refusé (TV Samsung déjà active sur cette connexion IPTV)'
          )
          throw { status: 409, message: TIZEN_BUSY_MSG } satisfies HttpError
        }
      }
      if (isTizen) {
        noteStarted({ type, id, seriesId }, desc.sourceId ?? sourceId)
        this.tizenStopPendingUntil = 0
        this.lastTizenPayload = {
          type,
          id,
          ...(type === 'episode' && seriesId ? { seriesId } : {}),
          ...(desc.sourceId ? { sourceId: desc.sourceId } : {})
        }
      }
      if (isTizen && !local) {
        // Preempt any phone VLC/Safari stream on the same 1-connection source and reserve the
        // IPTV lock BEFORE Samsung AVPlay even opens /media/.
        this.preemptPhoneStreamsForTizen(deps, desc.sourceId)
        this.reserveForTizenStart(deps, desc.sourceId)
      }
      const mediaToken = signMediaToken(pairingToken, {
        type,
        id,
        client: isTizen ? 'tizen' : 'phone',
        ...(type === 'episode' && seriesId ? { seriesId } : {}),
        ...(desc.sourceId ? { sourceId: desc.sourceId } : {})
      })
      const filename = safeUrlMediaFilename(desc.title, desc.ext)
      const fallbackBase = this.getStatus().baseUrl ?? `http://127.0.0.1:${this.boundPort}`
      const origin = safeRequestOrigin(req, fallbackBase, this.boundPort)
      const streamUrl = `${origin}/media/${encodeURIComponent(mediaToken)}/${encodeURIComponent(filename)}`
      const standalone = body.standalone === true
      const vlcIosUrl = standalone
        ? `vlc-x-callback://x-callback-url/stream?url=${encodeURIComponent(streamUrl)}`
        : `vlc-x-callback://x-callback-url/stream?url=${encodeURIComponent(streamUrl)}&x-success=${encodeURIComponent(origin + '/')}`
      const vlcAndroidUrl = `intent://${streamUrl.replace(/^https?:\/\//i, '')}#Intent;scheme=http;type=video/*;package=org.videolan.vlc;end`

      let tizenMeta: Pick<
        MediaLinkResponse,
        'resumeSecs' | 'needsAudioTranscode' | 'durationSecs' | 'videoCodec' | 'audioTracks'
      > = {}
      if (isTizen) {
        let resumeSecs = 0
        if (type === 'movie') resumeSecs = resumeStart(deps.getProgress('movie', id, desc.sourceId)) ?? 0
        else if (type === 'episode')
          resumeSecs = resumeStart(deps.getProgress('series', id, desc.sourceId)) ?? 0
        else if (type === 'library') {
          const libEntry = deps.getLibraryItem(id)
          if (libEntry?.streamId != null) {
            const pk = libEntry.kind === 'episode' ? 'series' : libEntry.kind === 'movie' ? 'movie' : null
            const streamId = libEntry.streamId
            if (pk) {
              const saved = fileProgress(
                (s) => deps.getProgress(pk, streamId, s),
                libEntry.sourceId,
                libEntry
              )
              resumeSecs = resumeStart(saved) ?? 0
            }
          }
        }
        resumeSecs = this.takeTvStart(deps, { type, id, sourceId }) ?? resumeSecs
        const probe = local && desc.localPath ? await probeLocalMedia(desc.localPath) : null
        tizenMeta = {
          resumeSecs,
          needsAudioTranscode: probe ? needsTizenAudioTranscode(probe.audioTracks) : false,
          durationSecs: probe?.durationSecs ?? null,
          videoCodec: probe?.videoCodec ?? null,
          audioTracks: probe?.audioTracks ?? []
        }
      }

      deps.log(
        'info',
        `Télécommande ${isTizen ? 'Samsung Tizen' : 'téléphone'} : lien média généré (${local ? 'local' : 'proxy'} — ${desc.title})`
      )
      sendJson(res, 200, {
        ok: true,
        streamUrl,
        vlcIosUrl,
        vlcAndroidUrl,
        title: desc.title,
        local,
        ...tizenMeta
      } satisfies MediaLinkResponse)
      return
    }

    // POST /api/hls/start — start (or seek/switch audio on) built-in Safari HLS playback
    if (method === 'POST' && path === '/api/hls/start') {
      if (!this.hlsManager.isAvailable()) {
        throw {
          status: 503,
          message:
            'ffmpeg introuvable sur ce PC. Installe ffmpeg ou utilise « Ouvrir dans VLC ».'
        } satisfies HttpError
      }
      const body = await readJsonBody(req)
      const type = body.type
      const id = Number(body.id)
      const seriesId = body.seriesId != null ? Number(body.seriesId) : undefined
      const sourceId = cleanSourceId(body.sourceId)
      const startSecs =
        typeof body.startSecs === 'number' && Number.isFinite(body.startSecs) && body.startSecs >= 0
          ? Math.floor(body.startSecs)
          : 0
      const audioOrder =
        typeof body.audioOrder === 'number' &&
        Number.isInteger(body.audioOrder) &&
        body.audioOrder >= 0
          ? body.audioOrder
          : undefined

      if (
        (type !== 'library' && type !== 'movie' && type !== 'episode' && type !== 'live') ||
        !Number.isInteger(id) ||
        id <= 0
      ) {
        throw { status: 400, message: 'Identifiant média invalide.' } satisfies HttpError
      }

      const desc = await this.resolveMediaDescriptor(deps, { type, id, seriesId, sourceId })
      const local = desc.localPath !== null
      const live = type === 'live'
      const client = isTvClient(body.client) ? 'tizen' : 'safari'
      const normSid = this.normalizeLockSourceId(deps, desc.sourceId)

      const refuseIfServingTv = (): void => {
        if (client === 'tizen' || !this.hlsManager.isServingTv()) return
        deps.log(
          'warn',
          'Télécommande téléphone : lecture Safari refusée (conversion vidéo déjà utilisée par la TV Samsung)'
        )
        throw { status: 409, message: TIZEN_HLS_BUSY_MSG } satisfies HttpError
      }
      refuseIfServingTv()

      let source: string
      let userAgent: string | undefined
      let referrer: string | undefined
      let onReleaseLock: (() => void) | undefined

      if (local && desc.localPath) {
        source = desc.localPath
        // Local HLS uses 0 provider connection, so only stop any previous HLS session.
        this.stopAllHls(false)
        this.scheduleRemoteLockRelease(0)
      } else {
        if (!desc.remote || !deps.resolveMediaStream) {
          throw { status: 503, message: 'Lecture sur téléphone non disponible.' } satisfies HttpError
        }
        if (this.isExternalPlaybackBusy(deps, desc.sourceId)) {
          throw { status: 409, message: TV_BUSY_MSG } satisfies HttpError
        }
        if (client !== 'tizen' && this.isTizenRemoteBusy(deps, desc.sourceId)) {
          deps.log(
            'warn',
            'Télécommande téléphone : lecture Safari refusée (TV Samsung déjà active sur cette connexion IPTV)'
          )
          throw { status: 409, message: TIZEN_BUSY_MSG } satisfies HttpError
        }
        if (client === 'tizen') {
          this.tizenStopPendingUntil = 0
          this.preemptPhoneStreamsForTizen(deps, desc.sourceId)
          this.stopAllHls(false)
          this.vodBuffer.stopAll()
          this.vodBufferSourceId = null
        } else {
          // Phone Safari HLS: stop only phone streams (never kill an active TV vodBuffer on another source).
          this.stopAllHls(false)
          this.abortProxiesByClient('phone', this.getSourceCapacity(deps, normSid) <= 1 ? normSid : undefined)
          if (
            (this.vodBuffer.hasActiveSession() || this.vodBuffer.isProbing()) &&
            (!this.vodBufferSourceId ||
              (this.vodBufferSourceId === normSid && this.getSourceCapacity(deps, normSid) <= 1))
          ) {
            this.vodBuffer.stopAll()
            this.vodBufferSourceId = null
          }
        }

        await this.acquireRemoteLock(deps, desc.sourceId)
        onReleaseLock = () => {
          this.scheduleRemoteLockRelease(0)
        }
        try {
          const target = deps.resolveMediaStream(desc.remote)
          source = target.url
          userAgent = target.userAgent
          referrer = target.referrer
        } catch (e) {
          onReleaseLock?.()
          deps.log('warn', `Télécommande /api/hls/start : ${scrubSecrets((e as Error).message)}`)
          throw { status: 502, message: 'Flux indisponible auprès du fournisseur.' } satisfies HttpError
        }
      }

      // The TV may have asked while this phone was waiting for the connection.
      try {
        refuseIfServingTv()
      } catch (e) {
        onReleaseLock?.()
        throw e
      }

      try {
        if (client === 'tizen') this.tizenStopPendingUntil = 0
        const session = await this.hlsManager.start({
          source,
          local,
          live,
          title: desc.title,
          client,
          preferVideoCopy: body.preferVideoCopy === true,
          startSecs,
          audioOrder,
          userAgent,
          referrer,
          onReleaseLock: () => {
            onReleaseLock?.()
            if (!this.hlsManager.getActiveSession()) setSystemKeepAwake('remote-hls', false)
          }
        })
        this.hlsSourceId = local ? null : normSid
        const fallbackBase = this.getStatus().baseUrl ?? `http://127.0.0.1:${this.boundPort}`
        const origin = safeRequestOrigin(req, fallbackBase, this.boundPort)
        let durationSecs = session.durationSecs
        if (!durationSecs && !live) {
          if (type === 'movie') {
            const prog = deps.getProgress('movie', id, desc.sourceId)
            const vodInfo = prog?.durationSecs
              ? null
              : await deps.getVodInfo(id, desc.sourceId).catch(() => null)
            durationSecs = prog?.durationSecs ?? vodInfo?.durationSecs ?? null
          } else if (type === 'episode') {
            const prog = deps.getProgress('series', id, desc.sourceId)
            durationSecs = prog?.durationSecs ?? null
          }
        }
        // Une TV l'a déjà dit en demandant son lien.
        if (client !== 'tizen') noteStarted({ type, id, seriesId }, desc.sourceId ?? sourceId)
        this.hlsMediaKey = `${type}:${id}`
        this.hlsPositionSecs = startSecs > 0 ? startSecs : null
        this.hlsDurationSecs = durationSecs
        this.emitStatusIfChanged()
        sendJson(res, 200, {
          ok: true,
          ...session,
          durationSecs,
          playlistUrl: `${origin}${session.playlistPath}`
        } satisfies HlsStartResponse)
      } catch (e) {
        onReleaseLock?.()
        throw {
          status: 502,
          message: scrubSecrets((e as Error).message || 'Impossible de préparer la lecture sur ce téléphone.')
        } satisfies HttpError
      }
      return
    }

    // POST /api/hls/stop — stop active Safari HLS session and release ffmpeg/lock immediately.
    // Without a name (a phone leaving while it prepares), never a TV's: TV apps always name theirs.
    if (method === 'POST' && path === '/api/hls/stop') {
      const body = await readJsonBody(req)
      const sid = typeof body.sessionId === 'string' ? body.sessionId : undefined
      const stopped = sid ? this.hlsManager.stop(sid) : this.stopPhoneHls()
      if (stopped && !this.hlsManager.getActiveSession()) {
        this.hlsMediaKey = null
        this.hlsPositionSecs = null
        this.hlsDurationSecs = null
        setSystemKeepAwake('remote-hls', false)
      }
      if (stopped) {
        this.scheduleRemoteLockRelease(0)
        this.emitStatusIfChanged()
      }
      sendJson(res, 200, { ok: true, stopped })
      return
    }

    // POST /api/progress — sync phone HLS watch progress into TV2026's Resume/Watched DB
    if (method === 'POST' && path === '/api/progress') {
      const body = await readJsonBody(req)
      const type = body.type
      const id = Number(body.id)
      const positionSecs = Number(body.positionSecs)
      const durationSecs =
        body.durationSecs != null && Number.isFinite(Number(body.durationSecs)) && Number(body.durationSecs) > 0
          ? Number(body.durationSecs)
          : null
      if (
        (type !== 'library' && type !== 'movie' && type !== 'episode') ||
        !Number.isInteger(id) ||
        id <= 0 ||
        !Number.isFinite(positionSecs) ||
        positionSecs < 0
      ) {
        throw { status: 400, message: 'Progression invalide.' } satisfies HttpError
      }
      // What was stored, for the copy the TV keeps (a library file has no provider id there).
      let saved: WatchProgress | null = null
      const listed = (
        kind: 'movie' | 'series',
        playedId: number,
        titleId: number | null | undefined,
        source: string | undefined,
        libraryId?: number
      ): void => {
        if (!deps.titleWatched || titleId == null || !source) return
        const began = this.startedTitles.report(kind, source, playedId, positionSecs)
        if (began === null) return
        try {
          deps.titleWatched(kind, source, titleId, began, libraryId)
        } catch {
          // The list never gets in the way of what is being watched.
        }
      }
      if (deps.saveProgress) {
        const sourceId = cleanSourceId(body.sourceId)
        const watched = durationSecs !== null && durationSecs > 60 && positionSecs / durationSecs >= 0.92
        if (type === 'library') {
          const entry = deps.getLibraryItem(id)
          if (entry && entry.streamId != null && (entry.kind === 'movie' || entry.kind === 'episode')) {
            deps.saveProgress({
              sourceId: entry.sourceId,
              kind: entry.kind === 'episode' ? 'series' : 'movie',
              itemId: entry.streamId,
              seriesId: entry.seriesId,
              name: entry.title,
              image: entry.image,
              containerExtension: entry.containerExtension,
              positionSecs: Math.floor(positionSecs),
              durationSecs,
              watched
            })
            listed(
              entry.kind === 'episode' ? 'series' : 'movie',
              entry.streamId,
              entry.kind === 'episode' ? entry.seriesId : entry.streamId,
              entry.sourceId,
              entry.id
            )
            saved = deps.getProgress(
              entry.kind === 'episode' ? 'series' : 'movie',
              entry.streamId,
              entry.sourceId
            )
          }
        } else if (type === 'movie') {
          const m = deps.getVodStream(id, sourceId)
          if (m) {
            deps.saveProgress({
              sourceId: m.sourceId ?? sourceId,
              kind: 'movie',
              itemId: m.streamId,
              seriesId: null,
              name: m.name,
              image: m.streamIcon,
              containerExtension: m.containerExtension,
              positionSecs: Math.floor(positionSecs),
              durationSecs,
              watched
            })
            listed('movie', m.streamId, m.streamId, m.sourceId ?? sourceId)
            saved = deps.getProgress('movie', m.streamId, m.sourceId ?? sourceId)
          }
        } else {
          const seriesId = Number(body.seriesId)
          const series =
            Number.isInteger(seriesId) && seriesId > 0 ? deps.getSeries(seriesId, sourceId) : null
          if (series) {
            const title =
              typeof body.title === 'string' && body.title.trim()
                ? body.title.trim().slice(0, 180)
                : `Épisode ${id}`
            const existing = deps.getProgress('series', id, sourceId)
            deps.saveProgress({
              sourceId: series.sourceId ?? sourceId,
              kind: 'series',
              itemId: id,
              seriesId,
              name: title,
              image: existing?.image ?? series.cover ?? null,
              containerExtension: existing?.containerExtension ?? 'mkv',
              positionSecs: Math.floor(positionSecs),
              durationSecs,
              watched
            })
            listed('series', id, seriesId, series.sourceId ?? sourceId)
            saved = deps.getProgress('series', id, series.sourceId ?? sourceId)
          }
        }
      }
      if (this.hlsMediaKey === `${type}:${id}` && this.hlsManager.getActiveSession()) {
        this.hlsPositionSecs = Math.floor(positionSecs)
        if (durationSecs !== null) this.hlsDurationSecs = Math.floor(durationSecs)
        this.emitStatusIfChanged()
      }
      const shared = saved && (saved.sourceId ?? DEFAULT_SOURCE_ID) === masterId
      sendJson(res, 200, shared && saved ? { ok: true, entry: toTvProgress(saved, img) } : { ok: true })
      return
    }

    // POST /api/player
    if (method === 'POST' && path === '/api/player') {
      const body = await readJsonBody(req)
      const action = typeof body.action === 'string' ? body.action : ''
      if (body.target === 'samsung') {
        if (!this.isTizenOnline()) {
          throw { status: 409, message: TV_OFFLINE_MSG } satisfies HttpError
        }
        if (!VALID_TIZEN_PLAYER_ACTIONS.has(action as TizenPlayerAction)) {
          throw { status: 400, message: 'Cette action n’est pas disponible sur la TV.' } satisfies HttpError
        }
        let numVal: number | undefined
        if (action === 'seek' || action === 'seekDelta') {
          const v = Number(body.value)
          if (!Number.isFinite(v)) {
            throw { status: 400, message: 'Valeur numérique attendue.' } satisfies HttpError
          }
          numVal = action === 'seek' ? Math.max(0, Math.floor(v)) : Math.trunc(v)
        }
        this.enqueueTizenCommand({
          type: 'player',
          action: action as TizenPlayerAction,
          ...(numVal !== undefined ? { value: numVal } : {})
        })
        sendJson(res, 200, { ok: true, target: 'samsung', tizen: this.getTizenStatus() })
        return
      }
      const status = await this.handlePlayerAction(deps, action, body.value)
      sendJson(res, 200, { ok: true, target: 'pc', player: status })
      return
    }

    // POST /api/nav
    if (method === 'POST' && path === '/api/nav') {
      const body = await readJsonBody(req)
      const action = body.action as RemoteNavAction
      if (typeof action !== 'string' || !VALID_NAV_ACTIONS.has(action)) {
        throw { status: 400, message: 'Action de navigation invalide.' } satisfies HttpError
      }
      if (body.target === 'samsung') {
        if (!this.isTizenOnline()) {
          throw { status: 409, message: TV_OFFLINE_MSG } satisfies HttpError
        }
        this.enqueueTizenCommand({ type: 'nav', action })
        sendJson(res, 200, { ok: true, target: 'samsung' })
        return
      }
      const status = deps.player.getStatus()
      if (action !== 'home' && status.tvSession && isRelayState(status.state)) {
        if (action === 'back') await deps.player.stopFromUser()
        else await deps.player.relayKey(MPV_KEY_FOR_ACTION[action])
      } else {
        deps.emit(EventChannels.REMOTE_WEB_NAV, { action })
      }
      sendJson(res, 200, { ok: true, target: 'pc' })
      return
    }

    // POST /api/tv-search
    if (method === 'POST' && path === '/api/tv-search') {
      const body = await readJsonBody(req)
      const query = typeof body.query === 'string' ? body.query.trim().slice(0, 120) : ''
      if (!query) throw { status: 400, message: 'Requête vide.' } satisfies HttpError
      if (body.target === 'samsung') {
        if (!this.isTizenOnline()) {
          throw { status: 409, message: TV_OFFLINE_MSG } satisfies HttpError
        }
        this.enqueueTizenCommand({ type: 'search', query })
        sendJson(res, 200, { ok: true, target: 'samsung' })
        return
      }
      deps.emit(EventChannels.REMOTE_WEB_SEARCH, { query })
      sendJson(res, 200, { ok: true, target: 'pc' })
      return
    }

    // POST /api/favorite
    if (method === 'POST' && path === '/api/favorite') {
      const body = await readJsonBody(req)
      const kind = body.kind
      const id = Number(body.id)
      const favorite = body.favorite === true
      const sourceId = cleanSourceId(body.sourceId)
      if ((kind !== 'movie' && kind !== 'series' && kind !== 'live') || !Number.isInteger(id) || id <= 0) {
        throw { status: 400, message: 'Favori invalide.' } satisfies HttpError
      }
      // La TV ne garde chez elle que les favoris du fournisseur principal.
      const shared = (sourceId ?? masterId) === masterId
      if (!favorite) {
        deps.removeFavorite(kind, id, sourceId)
        deps.emit(EventChannels.FAVORITES_CHANGED, {})
        sendJson(res, 200, { ok: true, favorite: false, shared })
        return
      }
      if (kind === 'movie') {
        const m = deps.getVodStream(id, sourceId)
        if (!m) throw { status: 404, message: 'Film introuvable.' } satisfies HttpError
        deps.addFavorite({
          sourceId: m.sourceId ?? sourceId,
          kind: 'movie',
          itemId: m.streamId,
          name: m.name,
          image: m.streamIcon,
          categoryId: m.categoryId,
          containerExtension: m.containerExtension
        })
      } else if (kind === 'series') {
        const s = deps.getSeries(id, sourceId)
        if (!s) throw { status: 404, message: 'Série introuvable.' } satisfies HttpError
        deps.addFavorite({
          sourceId: s.sourceId ?? sourceId,
          kind: 'series',
          itemId: s.seriesId,
          name: s.name,
          image: s.cover,
          categoryId: s.categoryId,
          containerExtension: null
        })
      } else {
        const c = deps.getLiveChannel(id, sourceId)
        if (!c) throw { status: 404, message: 'Chaîne introuvable.' } satisfies HttpError
        deps.addFavorite({
          sourceId: c.sourceId ?? sourceId,
          kind: 'live',
          itemId: c.streamId,
          name: c.name,
          image: c.icon,
          categoryId: c.categoryId,
          containerExtension: 'ts'
        })
      }
      deps.emit(EventChannels.FAVORITES_CHANGED, {})
      sendJson(res, 200, { ok: true, favorite: true, shared })
      return
    }

    // POST /api/download
    if (method === 'POST' && path === '/api/download') {
      const body = await readJsonBody(req)
      const kind = body.kind
      const sourceId = cleanSourceId(body.sourceId)
      if (kind === 'season') {
        const seriesId = typeof body.seriesId === 'number' ? body.seriesId : NaN
        const seasonNumber = typeof body.seasonNumber === 'number' ? body.seasonNumber : NaN
        if (!Number.isInteger(seriesId) || seriesId <= 0 || !Number.isInteger(seasonNumber)) {
          throw { status: 400, message: 'Paramètres de saison invalides.' } satisfies HttpError
        }
        const info = await deps.getSeriesInfo(seriesId, sourceId)
        const season = info.seasons.find((s) => s.seasonNumber === seasonNumber)
        if (!season) throw { status: 404, message: 'Saison introuvable.' } satisfies HttpError
        const activeQueue = new Set(
          (deps.listActiveDownloads?.() ?? [])
            .filter(
              (d) =>
                d.kind === 'series' &&
                (!sourceId || !d.sourceId || d.sourceId === sourceId) &&
                (d.status === 'queued' ||
                  d.status === 'downloading' ||
                  d.status === 'retrying' ||
                  d.status === 'paused')
            )
            .map((d) => d.streamId)
        )
        let added = 0
        let skipped = 0
        for (const ep of season.episodes) {
          const alreadyLocal =
            deps.getCompletedDownloadPath(ep.episodeId, 'series', sourceId) !== null ||
            deps.findLibraryByStream(ep.episodeId, 'episode') !== null
          if (alreadyLocal || activeQueue.has(ep.episodeId)) {
            skipped++
            continue
          }
          const outcome = await deps.enqueueDownload({
            sourceId,
            kind: 'series',
            streamId: ep.episodeId,
            seriesId
          })
          if (!outcome.ok) throw { status: 400, message: outcome.message } satisfies HttpError
          added++
        }
        sendJson(res, 200, { ok: true, added, skipped })
        return
      }

      const id = Number(body.id)
      const seriesId = body.seriesId != null ? Number(body.seriesId) : undefined
      if ((kind !== 'movie' && kind !== 'series') || !Number.isInteger(id) || id <= 0) {
        throw { status: 400, message: 'Paramètres de téléchargement invalides.' } satisfies HttpError
      }
      const outcome = await deps.enqueueDownload({ sourceId, kind, streamId: id, seriesId })
      if (!outcome.ok) throw { status: 400, message: outcome.message } satisfies HttpError
      sendJson(res, 200, { ok: true, id: outcome.item.id })
      return
    }

    // POST /api/refresh — refresh provider catalogues sequentially (1-connection safe)
    if (method === 'POST' && path === '/api/refresh') {
      const body = await readJsonBody(req)
      const target = body.target
      if (
        target !== 'all' &&
        target !== 'movie' &&
        target !== 'series' &&
        target !== 'live' &&
        target !== 'guide'
      ) {
        throw {
          status: 400,
          message: 'Cible de mise à jour invalide (all, movie, series, live, guide).'
        } satisfies HttpError
      }
      if (target === 'guide' && !deps.refreshGuide) {
        throw { status: 503, message: 'Mise à jour du guide TV indisponible.' } satisfies HttpError
      }
      if (this.refreshState.running) {
        throw { status: 409, message: 'Une mise à jour des catalogues est déjà en cours.' } satisfies HttpError
      }
      this.startRefresh(deps, target)
      sendJson(res, 202, { ok: true, refresh: this.refreshState })
      return
    }

    // POST /api/feedback — voluntary bug report / feedback from paired phone PWA or Samsung TV
    if (method === 'POST' && path === '/api/feedback') {
      if (!deps.sendFeedback) {
        sendJson(res, 503, { error: 'Envoi de retour indisponible.' })
        return
      }
      const body = await readJsonBody(req)
      const message = typeof body.message === 'string' ? body.message.trim().slice(0, 4000) : ''
      if (message.length < 5) {
        throw { status: 400, message: 'Décris ton retour (5 caractères minimum).' } satisfies HttpError
      }
      const rawCat = typeof body.category === 'string' ? body.category : 'other'
      const category =
        rawCat === 'bug' || rawCat === 'sync' || rawCat === 'feature' || rawCat === 'other'
          ? rawCat
          : 'other'
      const title = typeof body.title === 'string' ? body.title.trim().slice(0, 120) : undefined
      const rawSrc = typeof body.source === 'string' ? body.source : 'iphone-remote'
      const source =
        rawSrc === 'iphone-remote' || rawSrc === 'tizen-tv' || rawSrc === 'app-pc'
          ? rawSrc
          : 'iphone-remote'
      const includeLogs = body.includeLogs !== false
      const outcome = await deps.sendFeedback({
        category,
        title,
        message,
        includeLogs,
        source
      })
      sendJson(res, 200, { ok: true, ...outcome })
      return
    }

    // POST /api/power
    if (method === 'POST' && path === '/api/power') {
      const body = await readJsonBody(req)
      if (!isPowerAction(body.action)) {
        throw { status: 400, message: 'Action d’alimentation invalide.' } satisfies HttpError
      }
      if (body.confirm !== true) {
        throw { status: 400, message: 'Confirmation explicite requise.' } satisfies HttpError
      }
      const outcome = deps.runPowerAction(body.action)
      if (!outcome.ok) throw { status: 400, message: outcome.message } satisfies HttpError
      sendJson(res, 200, { ok: true })
      return
    }

    sendJson(res, 404, { error: 'Route inconnue.' })
  }

  private startRefresh(deps: RemoteServerDeps, target: RemoteRefreshTarget): void {
    const tasks: { label: string; run: () => Promise<string> }[] = []
    if (target === 'all' || target === 'movie') {
      tasks.push({
        label: 'films',
        run: async () => `${(await deps.refreshMovies()).streams} films`
      })
    }
    if (target === 'all' || target === 'series') {
      tasks.push({
        label: 'séries',
        run: async () => `${(await deps.refreshSeries()).series} séries`
      })
    }
    if (target === 'all' || target === 'live') {
      tasks.push({
        label: 'chaînes',
        run: async () => `${(await deps.refreshLive()).channels} chaînes`
      })
    }
    if (target === 'guide' && deps.refreshGuide) {
      const runGuide = deps.refreshGuide
      tasks.push({
        label: 'guide TV',
        run: async () => `${await runGuide()} programmes`
      })
    }

    this.refreshState = {
      running: true,
      target,
      step: `Mise à jour : ${tasks[0]?.label ?? ''}…`,
      summary: null,
      error: null,
      finishedAt: null
    }
    this.broadcastSse('refresh', this.refreshState)
    deps.log('info', `Télécommande téléphone : mise à jour lancée (${target})`)

    void (async () => {
      const done: string[] = []
      const failed: string[] = []
      for (const task of tasks) {
        this.refreshState = {
          ...this.refreshState,
          step: `Mise à jour des ${task.label}…`
        }
        this.broadcastSse('refresh', this.refreshState)
        try {
          done.push(await task.run())
        } catch (e) {
          const msg = scrubSecrets((e as Error).message || 'erreur')
          failed.push(`${task.label} (${msg})`)
        }
      }
      if (done.length > 0) {
        deps.emit(EventChannels.REMOTE_WEB_CATALOG_REFRESHED, {})
      }
      this.refreshState = {
        running: false,
        target,
        step: null,
        summary: done.length > 0 ? `Catalogues à jour : ${done.join(', ')}.` : null,
        error: failed.length > 0 ? `Échec pour : ${failed.join(' ; ')}.` : null,
        finishedAt: Date.now()
      }
      this.broadcastSse('refresh', this.refreshState)
    })()
  }

  private async resolveLocalForStream(
    deps: RemoteServerDeps,
    streamId: number,
    kind: 'movie' | 'series',
    sourceId?: string
  ): Promise<string | null> {
    const completed = deps.getCompletedDownloadPath(streamId, kind, sourceId)
    if (completed) {
      const valid = await deps.resolveLibraryFile(completed)
      if (valid) return valid
    }
    const lib = deps.findLibraryByStream(streamId, kind === 'series' ? 'episode' : 'movie')
    return lib ? await deps.resolveLibraryFile(lib.filePath) : null
  }

  /** La position demandée pour ce titre, une seule fois : la TV n'a pas à la connaître. */
  private takeTvStart(
    deps: RemoteServerDeps,
    { type, id, sourceId }: TizenMediaPayload
  ): number | undefined {
    const start = this.tvStart
    if (!start || start.payload.type !== type || start.payload.id !== id) return undefined
    if (
      this.normalizeLockSourceId(deps, start.payload.sourceId) !==
      this.normalizeLockSourceId(deps, sourceId)
    ) {
      return undefined
    }
    this.tvStart = null
    return Date.now() < start.until ? start.secs : undefined
  }

  private async buildPlayRequest(
    deps: RemoteServerDeps,
    body: Record<string, unknown>,
    sourceId?: string
  ): Promise<PlayRequest> {
    const type = body.type
    const id = Number(body.id)
    const fromStart = body.fromStart === true
    const requested = requestedStartSecs(body)
    if (!Number.isInteger(id) || id <= 0) {
      throw { status: 400, message: 'Identifiant média invalide.' } satisfies HttpError
    }

    if (type === 'library') {
      const entry = deps.getLibraryItem(id)
      if (!entry) throw { status: 404, message: 'Entrée de bibliothèque introuvable.' } satisfies HttpError
      const validPath = await deps.resolveLibraryFile(entry.filePath)
      if (!validPath) {
        throw { status: 404, message: 'Fichier introuvable sur le disque.' } satisfies HttpError
      }
      const progressKind =
        entry.kind === 'movie' ? 'movie' : entry.kind === 'episode' ? 'series' : null
      const streamId = progressKind && entry.streamId != null ? entry.streamId : undefined
      const startSecs =
        requested ??
        (!fromStart && progressKind && streamId !== undefined
          ? (resumeStart(
              fileProgress(
                (s) => deps.getProgress(progressKind, streamId, s),
                entry.sourceId,
                entry
              )
            ) ?? undefined)
          : undefined)
      return {
        kind: 'local',
        sourceId: entry.sourceId,
        libraryId: entry.id,
        mediaKind: progressKind ?? 'movie',
        streamId,
        containerExtension: entry.containerExtension ?? undefined,
        title: displayName(entry.title),
        image: entry.image,
        seriesId: entry.seriesId ?? undefined,
        startSecs
      }
    }

    if (type === 'movie') {
      const movie = deps.getVodStream(id, sourceId)
      if (!movie) throw { status: 404, message: 'Film introuvable.' } satisfies HttpError
      const sid = movie.sourceId ?? sourceId
      const localPath = await this.resolveLocalForStream(deps, id, 'movie', sid)
      const startSecs = fromStart
        ? undefined
        : (requested ?? resumeStart(deps.getProgress('movie', id, sid)) ?? undefined)
      return {
        sourceId: sid,
        kind: localPath ? 'local' : 'stream',
        filePath: localPath ?? undefined,
        mediaKind: 'movie',
        streamId: movie.streamId,
        containerExtension: movie.containerExtension,
        title: displayName(movie.name),
        image: movie.streamIcon,
        startSecs
      }
    }

    if (type === 'episode') {
      const seriesId = Number(body.seriesId)
      if (!Number.isInteger(seriesId) || seriesId <= 0) {
        throw { status: 400, message: 'Identifiant de série requis.' } satisfies HttpError
      }
      const info = await deps.getSeriesInfo(seriesId, sourceId)
      const sid = info.sourceId ?? sourceId
      let ep: SeriesInfo['seasons'][number]['episodes'][number] | undefined
      for (const s of info.seasons) {
        const hit = s.episodes.find((e) => e.episodeId === id)
        if (hit) {
          ep = hit
          break
        }
      }
      if (!ep) throw { status: 404, message: 'Épisode introuvable.' } satisfies HttpError
      const localPath = await this.resolveLocalForStream(deps, id, 'series', sid)
      const startSecs = fromStart
        ? undefined
        : (requested ?? resumeStart(deps.getProgress('series', id, sid)) ?? undefined)
      const pad = (n: number): string => String(n).padStart(2, '0')
      return {
        sourceId: sid,
        kind: localPath ? 'local' : 'stream',
        filePath: localPath ?? undefined,
        mediaKind: 'series',
        streamId: ep.episodeId,
        seriesId,
        containerExtension: ep.containerExtension,
        title: `${displayName(info.name)} S${pad(ep.season)}E${pad(ep.episodeNum)}`,
        image: ep.image ?? info.cover,
        startSecs
      }
    }

    if (type === 'live') {
      const ch = deps.getLiveChannel(id, sourceId)
      if (!ch) throw { status: 404, message: 'Chaîne introuvable.' } satisfies HttpError
      return {
        sourceId: ch.sourceId ?? sourceId,
        kind: 'stream',
        mediaKind: 'live',
        streamId: ch.streamId,
        containerExtension: 'ts',
        title: displayName(ch.name),
        image: ch.icon
      }
    }

    throw { status: 400, message: 'Type de média invalide.' } satisfies HttpError
  }

  private needsRemoteLock(now = Date.now()): boolean {
    if (this.activeProxyStreams.size > 0) return true
    if (this.vodBuffer.hasActiveSession() || this.vodBuffer.isProbing()) return true
    if (this.hlsManager.hasActiveRemoteSession()) return true
    if (this.isTizenOnline(now) && this.tizenPlayer.active && !this.tizenPlayer.local) return true
    if (this.tizenRemoteReserveUntil > now) return true
    return false
  }

  private clearTizenReservation(): void {
    this.tizenRemoteReserveUntil = 0
    if (this.tizenRemoteReserveTimer) {
      clearTimeout(this.tizenRemoteReserveTimer)
      this.tizenRemoteReserveTimer = null
    }
  }

  private reserveForTizenStart(deps: RemoteServerDeps, sourceId?: string): void {
    this.tizenRemoteReserveUntil = Date.now() + TIZEN_START_RESERVATION_MS
    if (this.tizenRemoteReserveTimer) clearTimeout(this.tizenRemoteReserveTimer)
    this.tizenRemoteReserveTimer = setTimeout(() => {
      this.tizenRemoteReserveTimer = null
      this.tizenRemoteReserveUntil = 0
      this.scheduleRemoteLockRelease(0)
    }, TIZEN_START_RESERVATION_MS + 100)
    this.tizenRemoteReserveTimer.unref?.()
    if (
      deps.streamLock &&
      !this.remoteLockToken &&
      !this.remoteLockAcquiring &&
      !this.isExternalPlaybackBusy(deps, sourceId)
    ) {
      void this.acquireRemoteLock(deps, sourceId).catch(() => undefined)
    } else if (this.remoteLockReleaseTimer) {
      clearTimeout(this.remoteLockReleaseTimer)
      this.remoteLockReleaseTimer = null
    }
  }

  private syncTizenRemoteLock(): void {
    const deps = this.deps
    if (!deps?.streamLock) return
    if (this.isTizenOnline() && this.tizenPlayer.active && !this.tizenPlayer.local) {
      const sourceId = this.lastTizenPayload?.sourceId
      // Active remote Samsung TV playback: hold ConnectionLock continuously (even across
      // AVPlay buffer/Range gaps and pauses) so downloads never steal the IPTV connection!
      this.clearTizenReservation()
      if (this.remoteLockReleaseTimer) {
        clearTimeout(this.remoteLockReleaseTimer)
        this.remoteLockReleaseTimer = null
      }
      if (
        !this.remoteLockToken &&
        !this.remoteLockAcquiring &&
        !this.isExternalPlaybackBusy(deps, sourceId)
      ) {
        void this.acquireRemoteLock(deps, sourceId).catch(() => undefined)
      }
      return
    }
    if (this.tizenPlayer.active && this.tizenPlayer.local) {
      // Confirmed local file playback: release any startup reservation immediately.
      this.clearTizenReservation()
      this.vodBuffer.stopAll()
      this.scheduleRemoteLockRelease(0)
      return
    }
    // TV became idle (stopped or finished episode): stop background VOD read-ahead and release lock.
    if (this.vodBuffer.hasActiveSession() || this.vodBuffer.isProbing()) {
      this.vodBuffer.stopAll()
    }
    if (this.remoteLockToken && !this.needsRemoteLock()) {
      this.scheduleRemoteLockRelease(TIZEN_STOP_GRACE_MS)
    }
  }

  private abortProxiesByClient(client: 'phone' | 'tizen', sourceId?: string): number {
    let aborted = 0
    for (const entry of [...this.activeProxyEntries]) {
      if (entry.client !== client) continue
      if (sourceId && entry.sourceId !== sourceId) continue
      this.activeProxyEntries.delete(entry)
      aborted++
      try {
        entry.abort.abort()
      } catch {
        // ignore
      }
    }
    if (aborted > 0) {
      let removed = false
      for (const [key, entry] of this.activeMediaEntries) {
        if (entry.client !== client || entry.local) continue
        if (entry.graceTimer) {
          clearTimeout(entry.graceTimer)
          entry.graceTimer = null
        }
        this.activeMediaEntries.delete(key)
        removed = true
      }
      if (removed) this.emitStatusIfChanged()
    }
    return aborted
  }

  private getSourceCapacity(deps: RemoteServerDeps, normSid: string): number {
    const fromLock = deps.streamLock?.getCapacity?.(normSid)
    if (typeof fromLock === 'number' && Number.isFinite(fromLock) && fromLock >= 1) {
      return Math.floor(fromLock)
    }
    const fromList = deps.listConnections?.().find((c) => c.id === normSid)?.maxConnections
    if (typeof fromList === 'number' && Number.isFinite(fromList) && fromList >= 1) {
      return Math.floor(fromList)
    }
    return 1
  }

  private isTizenUsingRemoteStream(deps: RemoteServerDeps, normSid: string, now = Date.now()): boolean {
    const tizenSid = this.normalizeLockSourceId(deps, this.lastTizenPayload?.sourceId)
    if (this.isTizenOnline(now) && this.tizenPlayer.active && !this.tizenPlayer.local && tizenSid === normSid) {
      return true
    }
    if (this.tizenRemoteReserveUntil > now && tizenSid === normSid) {
      return true
    }
    if (
      (this.vodBuffer.hasActiveSession() || this.vodBuffer.isProbing()) &&
      this.vodBufferSourceId === normSid
    ) {
      return true
    }
    const hls = this.hlsManager.getActiveSession()
    if (hls && hls.client === 'tizen' && !hls.local && this.hlsSourceId === normSid) {
      return true
    }
    return false
  }

  private isTizenRemoteBusy(deps: RemoteServerDeps, sourceId?: string): boolean {
    const normSid = this.normalizeLockSourceId(deps, sourceId)
    if (!this.isTizenUsingRemoteStream(deps, normSid)) return false
    return this.getSourceCapacity(deps, normSid) <= 1
  }

  private preemptPhoneStreamsForTizen(deps: RemoteServerDeps, sourceId?: string): void {
    const normSid = this.normalizeLockSourceId(deps, sourceId)
    if (this.getSourceCapacity(deps, normSid) > 1) return
    const aborted = this.abortProxiesByClient('phone', normSid)
    if (aborted > 0) {
      deps.log(
        'info',
        `Télécommande TV Samsung : coupure de ${aborted} flux téléphone sur la même connexion IPTV`
      )
    }
    const hls = this.hlsManager.getActiveSession()
    if (
      hls &&
      hls.client !== 'tizen' &&
      !hls.local &&
      (!this.hlsSourceId || this.hlsSourceId === normSid)
    ) {
      this.stopAllHls(false)
      deps.log(
        'info',
        'Télécommande TV Samsung : lecture Safari téléphone arrêtée (priorité TV sur connexion 1 flux)'
      )
    }
  }

  private abortAllProxies(releaseLock = true): void {
    this.vodBuffer.stopAll()
    this.vodBufferSourceId = null
    for (const entry of this.activeProxyEntries) {
      try {
        entry.abort.abort()
      } catch {
        // ignore
      }
    }
    this.activeProxyEntries.clear()
    this.activeProxyStreams.clear()
    this.clearMediaEntries('remote')
    if (releaseLock) {
      this.forceReleaseRemoteLock()
    }
  }

  /** False when the conversion belongs to a TV, which keeps it. */
  private stopPhoneHls(): boolean {
    if (this.hlsManager.isServingTv()) return false
    this.stopAllHls(false)
    return true
  }

  private stopAllHls(releaseLock = true): void {
    this.hlsSourceId = null
    this.hlsMediaKey = null
    this.hlsPositionSecs = null
    this.hlsDurationSecs = null
    this.hlsManager.stopAll()
    setSystemKeepAwake('remote-hls', false)
    if (releaseLock) {
      this.scheduleRemoteLockRelease(0)
    }
    this.emitStatusIfChanged()
  }

  private forceReleaseRemoteLock(): void {
    this.remoteLockGeneration++
    this.clearTizenReservation()
    if (this.remoteLockReleaseTimer) {
      clearTimeout(this.remoteLockReleaseTimer)
      this.remoteLockReleaseTimer = null
    }
    this.remoteLockAcquiring = null
    this.remoteLockAcquiringSourceId = undefined
    this.remoteLockCancel?.()
    this.remoteLockCancel = null
    const tok = this.remoteLockToken
    const sid = this.remoteLockSourceId
    this.remoteLockToken = null
    this.remoteLockSourceId = undefined
    if (tok) {
      this.deps?.streamLock?.release(tok, sid)
    }
  }

  private scheduleRemoteLockRelease(graceMs: number): void {
    if (this.needsRemoteLock()) {
      if (this.remoteLockReleaseTimer) {
        clearTimeout(this.remoteLockReleaseTimer)
        this.remoteLockReleaseTimer = null
      }
      return
    }
    if (!this.remoteLockToken) return
    if (this.remoteLockReleaseTimer) {
      clearTimeout(this.remoteLockReleaseTimer)
      this.remoteLockReleaseTimer = null
    }
    if (graceMs <= 0) {
      const tok = this.remoteLockToken
      const sid = this.remoteLockSourceId
      this.remoteLockToken = null
      this.remoteLockSourceId = undefined
      if (tok) this.deps?.streamLock?.release(tok, sid)
      return
    }
    const gen = this.remoteLockGeneration
    this.remoteLockReleaseTimer = setTimeout(() => {
      this.remoteLockReleaseTimer = null
      if (gen !== this.remoteLockGeneration || this.needsRemoteLock()) return
      const tok = this.remoteLockToken
      const sid = this.remoteLockSourceId
      this.remoteLockToken = null
      this.remoteLockSourceId = undefined
      if (tok) this.deps?.streamLock?.release(tok, sid)
    }, graceMs)
    this.remoteLockReleaseTimer.unref?.()
  }

  private isExternalPlaybackBusy(deps: RemoteServerDeps, sourceId?: string): boolean {
    const normSid = this.normalizeLockSourceId(deps, sourceId)
    // If the target connection has a free simultaneous slot (e.g. 2-stream account or
    // playing on Child while TV plays on Master), remote playback is allowed!
    if (deps.streamLock?.hasFreeSlot?.(normSid)) {
      return false
    }
    const st = deps.player.getStatus()
    if (
      st.source === 'stream' &&
      (st.state === 'loading' ||
        st.state === 'reconnecting' ||
        st.state === 'playing' ||
        st.state === 'paused')
    ) {
      return true
    }
    if (
      deps.streamLock &&
      !this.remoteLockToken &&
      !this.remoteLockAcquiring &&
      deps.streamLock.current(normSid) === 'playback'
    ) {
      return true
    }
    return false
  }

  private normalizeLockSourceId(deps: RemoteServerDeps, sourceId?: string): string {
    return sourceId || deps.getMasterConnectionId?.() || 'default'
  }

  private async acquireRemoteLock(deps: RemoteServerDeps, sourceId?: string): Promise<number> {
    const normSid = this.normalizeLockSourceId(deps, sourceId)
    if (this.isExternalPlaybackBusy(deps, normSid)) {
      throw { status: 409, message: TV_BUSY_MSG } satisfies HttpError
    }
    if (this.remoteLockReleaseTimer) {
      clearTimeout(this.remoteLockReleaseTimer)
      this.remoteLockReleaseTimer = null
    }
    // Switching remote playback to a genuinely different IPTV connection: release old source's lock
    // or cancel an in-flight acquisition for a different source first.
    if (
      this.remoteLockAcquiring &&
      this.normalizeLockSourceId(deps, this.remoteLockAcquiringSourceId) !== normSid
    ) {
      this.remoteLockGeneration++
      this.remoteLockCancel?.()
      this.remoteLockCancel = null
      this.remoteLockAcquiring = null
      this.remoteLockAcquiringSourceId = undefined
    }
    if (
      this.remoteLockToken &&
      this.normalizeLockSourceId(deps, this.remoteLockSourceId) !== normSid
    ) {
      const oldTok = this.remoteLockToken
      const oldSid = this.remoteLockSourceId
      this.remoteLockToken = null
      this.remoteLockSourceId = undefined
      deps.streamLock?.release(oldTok, oldSid)
    }
    const gen = this.remoteLockGeneration
    if (!deps.streamLock || this.remoteLockToken) {
      return gen
    }

    if (!this.remoteLockAcquiring) {
      const lock = deps.streamLock
      let timedOut = false
      let timer: ReturnType<typeof setTimeout> | null = null
      let resolveWait: ((v: null) => void) | null = null
      this.remoteLockCancel = () => {
        timedOut = true
        if (timer) {
          clearTimeout(timer)
          timer = null
        }
        resolveWait?.(null)
      }
      const rawAcquire = lock
        .acquire(normSid)
        .then(
          (tok) => {
            if (timedOut || gen !== this.remoteLockGeneration) {
              lock.release(tok, normSid)
              return null
            }
            return tok
          },
          () => null
        )
        .finally(() => {
          if (timer) {
            clearTimeout(timer)
            timer = null
          }
        })
      const timeoutP = new Promise<null>((resolve) => {
        resolveWait = resolve
        timer = setTimeout(() => {
          timedOut = true
          resolve(null)
        }, PROXY_LOCK_ACQUIRE_TIMEOUT_MS)
        timer.unref?.()
      })
      const acquiring = Promise.race([rawAcquire, timeoutP])
        .then((tok) => {
          if (tok && gen === this.remoteLockGeneration) {
            this.remoteLockToken = tok
            this.remoteLockSourceId = normSid
            return tok
          }
          if (tok) lock.release(tok, normSid)
          return null
        })
        .finally(() => {
          if (this.remoteLockAcquiring === acquiring) {
            this.remoteLockAcquiring = null
            this.remoteLockAcquiringSourceId = undefined
            this.remoteLockCancel = null
          }
        })
      this.remoteLockAcquiring = acquiring
      this.remoteLockAcquiringSourceId = normSid
    }

    const tok = await this.remoteLockAcquiring
    if (!tok || gen !== this.remoteLockGeneration) {
      throw { status: 409, message: TV_BUSY_MSG } satisfies HttpError
    }
    if (this.remoteLockReleaseTimer) {
      clearTimeout(this.remoteLockReleaseTimer)
      this.remoteLockReleaseTimer = null
    }
    return gen
  }

  private async resolveMediaDescriptor(
    deps: RemoteServerDeps,
    input: { type: RemoteMediaType; id: number; seriesId?: number; sourceId?: string }
  ): Promise<ResolvedMediaDescriptor> {
    if (input.type === 'library') {
      const entry = deps.getLibraryItem(input.id)
      if (!entry) throw { status: 404, message: 'Entrée de bibliothèque introuvable.' } satisfies HttpError
      const validPath = await deps.resolveLibraryFile(entry.filePath)
      if (!validPath) {
        throw { status: 404, message: 'Fichier introuvable sur le disque.' } satisfies HttpError
      }
      const ext = extname(validPath).replace(/^\.+/, '') || entry.containerExtension || 'mkv'
      return { title: displayName(entry.title), ext, localPath: validPath }
    }

    if (input.type === 'movie') {
      const movie = deps.getVodStream(input.id, input.sourceId)
      if (!movie) throw { status: 404, message: 'Film introuvable.' } satisfies HttpError
      const sid = movie.sourceId ?? input.sourceId
      const localPath = await this.resolveLocalForStream(deps, input.id, 'movie', sid)
      const ext =
        (localPath ? extname(localPath).replace(/^\.+/, '') : '') ||
        movie.containerExtension ||
        'mkv'
      return {
        title: displayName(movie.name),
        ext,
        localPath,
        sourceId: sid,
        remote: {
          sourceId: sid,
          kind: 'movie',
          streamId: movie.streamId,
          containerExtension: movie.containerExtension
        }
      }
    }

    if (input.type === 'episode') {
      const seriesId = input.seriesId
      if (!seriesId || !Number.isInteger(seriesId) || seriesId <= 0) {
        throw { status: 400, message: 'Identifiant de série requis.' } satisfies HttpError
      }
      const info = await deps.getSeriesInfo(seriesId, input.sourceId)
      const sid = info.sourceId ?? input.sourceId
      let ep: SeriesInfo['seasons'][number]['episodes'][number] | undefined
      for (const s of info.seasons) {
        const hit = s.episodes.find((e) => e.episodeId === input.id)
        if (hit) {
          ep = hit
          break
        }
      }
      if (!ep) throw { status: 404, message: 'Épisode introuvable.' } satisfies HttpError
      const localPath = await this.resolveLocalForStream(deps, input.id, 'series', sid)
      const pad = (n: number): string => String(n).padStart(2, '0')
      const title = `${displayName(info.name)} S${pad(ep.season)}E${pad(ep.episodeNum)}`
      const ext =
        (localPath ? extname(localPath).replace(/^\.+/, '') : '') || ep.containerExtension || 'mkv'
      return {
        title,
        ext,
        localPath,
        sourceId: sid,
        remote: {
          sourceId: sid,
          kind: 'series',
          streamId: ep.episodeId,
          containerExtension: ep.containerExtension
        }
      }
    }

    const ch = deps.getLiveChannel(input.id, input.sourceId)
    if (!ch) throw { status: 404, message: 'Chaîne introuvable.' } satisfies HttpError
    const sid = ch.sourceId ?? input.sourceId
    return {
      title: displayName(ch.name),
      ext: 'ts',
      localPath: null,
      sourceId: sid,
      remote: { sourceId: sid, kind: 'live', streamId: ch.streamId, containerExtension: 'ts' }
    }
  }

  private async handleMediaStream(
    _method: string,
    path: string,
    pairingToken: string,
    req: IncomingMessage,
    res: ServerResponse,
    deps: RemoteServerDeps
  ): Promise<void> {
    const match = /^\/media\/([^/]+)(?:\/[^/]*)?$/.exec(path)
    const encodedToken = match?.[1]
    if (!encodedToken) {
      sendJson(res, 404, { error: 'Flux introuvable.' })
      return
    }
    let rawToken: string
    try {
      rawToken = decodeURIComponent(encodedToken)
    } catch {
      sendJson(res, 400, { error: 'Jeton média malformé.' })
      return
    }

    const payload = verifyMediaToken(pairingToken, rawToken)
    if (!payload) {
      sendJson(res, 401, { error: 'Lien de lecture expiré ou invalide.' })
      return
    }

    let desc: ResolvedMediaDescriptor
    try {
      desc = await this.resolveMediaDescriptor(deps, {
        type: payload.type,
        id: payload.id,
        seriesId: payload.seriesId,
        sourceId: payload.sourceId
      })
    } catch (e) {
      if (isHttpError(e)) sendJson(res, e.status, { error: e.message })
      else {
        deps.log('warn', `Télécommande /media : ${scrubSecrets((e as Error).message)}`)
        sendJson(res, 500, { error: 'Erreur interne.' })
      }
      return
    }

    if (this.activeMediaRequests.size >= MAX_MEDIA_STREAMS) {
      sendJson(res, 503, { error: 'Trop de flux média actifs simultanément.' })
      return
    }

    const mediaClient: 'phone' | 'tizen' = payload.client === 'tizen' ? 'tizen' : 'phone'
    const trackActivity = _method === 'GET'

    if (desc.localPath) {
      const reqTag = Symbol('local-media')
      this.activeMediaRequests.add(reqTag)
      setSystemKeepAwake('remote-media', true)
      const activityKey = trackActivity
        ? this.beginMediaActivity(mediaClient, payload.type, payload.id, desc.title, true)
        : null
      try {
        await serveLocalMediaFile(req, res, desc.localPath)
      } finally {
        if (activityKey) this.endMediaActivity(activityKey)
        this.activeMediaRequests.delete(reqTag)
        if (this.activeMediaRequests.size === 0) setSystemKeepAwake('remote-media', false)
      }
      return
    }

    if (!desc.remote || !deps.resolveMediaStream) {
      sendJson(res, 503, { error: 'Streaming vers le téléphone indisponible.' })
      return
    }

    const normSid = this.normalizeLockSourceId(deps, desc.sourceId)
    const singleSlot = this.getSourceCapacity(deps, normSid) <= 1

    // Priority TV Samsung on 1-connection IPTV sources: reject phone VLC/direct retries
    // BEFORE touching vodBuffer or upstream sockets (prevents background VLC retries
    // from silently killing the TV's VOD buffer or fighting over the single IPTV slot).
    if (mediaClient !== 'tizen' && this.isTizenRemoteBusy(deps, desc.sourceId)) {
      deps.log(
        'warn',
        `Télécommande téléphone : flux proxy refusé (${desc.title}) — TV Samsung active sur cette connexion IPTV`
      )
      sendJson(res, 409, { error: TIZEN_BUSY_MSG })
      return
    }

    if (mediaClient === 'tizen') {
      this.preemptPhoneStreamsForTizen(deps, desc.sourceId)
    }

    // Stop any older remote HLS session on the same 1-connection source (or same client)
    // WITHOUT releasing the unified remoteLockToken.
    if (this.hlsManager.hasActiveRemoteSession()) {
      const hls = this.hlsManager.getActiveSession()
      if (
        hls &&
        (hls.client === mediaClient ||
          (singleSlot && (!this.hlsSourceId || this.hlsSourceId === normSid)))
      ) {
        this.stopAllHls(false)
      }
    }
    // Strict 1-connection rule: stop any Tizen VOD read-ahead worker when TV switches to live,
    // or when a phone VLC stream starts on the same 1-slot source (only reachable when TV is idle).
    if (
      (this.vodBuffer.hasActiveSession() || this.vodBuffer.isProbing()) &&
      ((mediaClient === 'tizen' && desc.remote.kind === 'live') ||
        (mediaClient !== 'tizen' &&
          singleSlot &&
          (!this.vodBufferSourceId || this.vodBufferSourceId === normSid)))
    ) {
      this.vodBuffer.stopAll()
      this.vodBufferSourceId = null
    }

    let leaseGen: number
    try {
      leaseGen = await this.acquireRemoteLock(deps, desc.sourceId)
    } catch (e) {
      if (isHttpError(e)) sendJson(res, e.status, { error: e.message })
      else sendJson(res, 409, { error: TV_BUSY_MSG })
      return
    }

    const proxyStreamTag = Symbol('proxy-stream')
    this.activeProxyStreams.add(proxyStreamTag)
    const abortController = new AbortController()
    const proxyEntry: ActiveProxyEntry = {
      abort: abortController,
      client: mediaClient,
      sourceId: normSid
    }
    const reqTag = Symbol('proxy-media')
    this.activeProxyEntries.add(proxyEntry)
    this.activeMediaRequests.add(reqTag)
    setSystemKeepAwake('remote-media', true)
    const activityKey = trackActivity
      ? this.beginMediaActivity(mediaClient, payload.type, payload.id, desc.title, false)
      : null
    try {
      let target: StreamTarget
      try {
        target = deps.resolveMediaStream(desc.remote)
      } catch (e) {
        deps.log('warn', `Télécommande /media : ${scrubSecrets((e as Error).message)}`)
        sendJson(res, 502, { error: 'Flux indisponible auprès du fournisseur.' })
        return
      }
      if (mediaClient === 'tizen' && desc.remote.kind !== 'live') {
        this.vodBufferSourceId = normSid
      }
      const vodOutcome =
        mediaClient === 'tizen' && desc.remote.kind !== 'live'
          ? await this.vodBuffer.tryServe(
              {
                key: `${desc.sourceId ?? 'default'}:${desc.remote.kind}:${desc.remote.streamId}`,
                url: target.url,
                userAgent: target.userAgent,
                referrer: target.referrer,
                fallbackExt: desc.ext,
                title: desc.title
              },
              req,
              res
            )
          : 'unsupported'
      if (vodOutcome === 'aborted') {
        if (!res.destroyed && !res.writableEnded) {
          res.destroy()
        }
        return
      }
      if (vodOutcome === 'unsupported') {
        await proxyUpstreamMedia(req, res, {
          url: target.url,
          userAgent: target.userAgent,
          referrer: target.referrer,
          fallbackExt: desc.ext,
          allowRange: desc.remote.kind !== 'live',
          abortController,
          onErrorLog: (msg) => deps.log('warn', `Télécommande /media proxy : ${msg}`)
        })
      }
    } finally {
      if (activityKey) this.endMediaActivity(activityKey)
      this.activeProxyEntries.delete(proxyEntry)
      this.activeMediaRequests.delete(reqTag)
      this.activeProxyStreams.delete(proxyStreamTag)
      if (this.activeMediaRequests.size === 0) setSystemKeepAwake('remote-media', false)
      if (leaseGen === this.remoteLockGeneration) {
        this.scheduleRemoteLockRelease(PROXY_LOCK_GRACE_MS)
      }
    }
  }

  private async handlePlayerAction(
    deps: RemoteServerDeps,
    action: string,
    value: unknown
  ): Promise<PlayerStatus> {
    const current = deps.player.getStatus()
    switch (action) {
      case 'toggle':
        return current.state === 'playing' ? deps.player.pause() : deps.player.resume()
      case 'pause':
        return deps.player.pause()
      case 'resume':
        return deps.player.resume()
      case 'stop':
        return deps.player.stopFromUser()
      case 'seek': {
        const pos = Number(value)
        if (!Number.isFinite(pos) || pos < 0) {
          throw { status: 400, message: 'Position invalide.' } satisfies HttpError
        }
        return deps.player.seek(pos)
      }
      case 'seekDelta': {
        const delta = Number(value)
        if (!Number.isFinite(delta)) {
          throw { status: 400, message: 'Décalage invalide.' } satisfies HttpError
        }
        const target = Math.max(0, current.positionSecs + delta)
        return deps.player.seek(target)
      }
      case 'volume': {
        const vol = Number(value)
        if (!Number.isFinite(vol)) {
          throw { status: 400, message: 'Volume invalide.' } satisfies HttpError
        }
        return deps.player.setVolume(Math.max(0, Math.min(100, Math.round(vol))), false)
      }
      case 'volumeDelta': {
        const delta = Number(value)
        if (!Number.isFinite(delta)) {
          throw { status: 400, message: 'Décalage volume invalide.' } satisfies HttpError
        }
        const next = Math.max(0, Math.min(100, Math.round(current.volume + delta)))
        return deps.player.setVolume(next, false)
      }
      case 'mute':
        return deps.player.setVolume(current.volume, !current.muted)
      case 'fullscreen':
        return deps.player.setFullscreen(!current.fullscreen)
      case 'cycleAudio':
        return deps.player.cycleAudio()
      case 'cycleSubtitle':
        return deps.player.cycleSubtitle()
      case 'next':
        deps.emit(EventChannels.PLAYER_REMOTE, { action: 'next' })
        return current
      case 'previous':
        deps.emit(EventChannels.PLAYER_REMOTE, { action: 'previous' })
        return current
      default:
        throw { status: 400, message: 'Action lecteur inconnue.' } satisfies HttpError
    }
  }
}

export const remoteServer = new RemoteServer()

/** Langue / Sous-titres filter of GET /api/browse (`audio=fr|vo|multi`, `subFr=1`), as on the PC. */
export function browseLangFilter(params: URLSearchParams): LangFilter | null {
  const raw = params.get('audio')
  const audio = raw === 'fr' || raw === 'vo' || raw === 'multi' ? raw : null
  const subFr = params.get('subFr') === '1'
  return audio || subFr ? { audio, subFr } : null
}
