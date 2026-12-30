/**
 * Réponses JSON de l'API téléphone (`src/main/remoteServer`), telles que le
 * serveur les envoie. Un champ facultatif (`?`) peut être absent du JSON.
 * Un titre est toujours désigné par source + id : un id seul n'est pas une clé.
 */
import type { FavoriteKind } from './favorites'
import type { LibraryKind, LibrarySource } from './library'
import type { PlayerStatus } from './player'
import type { ProgressKind } from './progress'
import type { RecoKind } from './recommendations'

/** Ce qu'on lit : sert à relancer le même titre. */
export interface MediaPayload {
  type: 'library' | 'movie' | 'episode' | 'live'
  id: number
  seriesId?: number
  sourceId?: string
}

// --- État (GET /api/state, SSE `tizen` et `refresh`) ---

export interface TvPlayerState {
  active: boolean
  state: 'idle' | 'playing' | 'paused'
  title: string
  live: boolean
  local: boolean
  positionSecs: number
  durationSecs: number
  audioTrack: string | null
  subtitleTrack: string | null
  payload?: MediaPayload | null
}

export interface TvStatus {
  online: boolean
  lastSeenAt: number | null
  player: TvPlayerState
}

export type RefreshTarget = 'all' | 'movie' | 'series' | 'live' | 'guide'

export interface RefreshState {
  running: boolean
  target: RefreshTarget | null
  step: string | null
  summary: string | null
  error: string | null
  finishedAt: number | null
}

export interface PhoneConnection {
  id: string
  name: string
  isMaster: boolean
  includeInMix: boolean
  maxConnections: number
}

export interface PhoneState {
  player: PlayerStatus
  pcPayload: MediaPayload | null
  tizen: TvStatus
  refresh: RefreshState
  /** `process.platform` du PC. */
  platform: string
  canPowerOff: boolean
  hlsAvailable: boolean
  guideAvailable: boolean
  connections: PhoneConnection[]
  defaultSourceScope: 'master' | 'mix'
  counts: { movies: number; series: number; live: number; library: number }
}

// --- Reprises (GET /api/resume) ---

export interface ResumeItem {
  kind: ProgressKind
  /** Film, épisode ou chaîne. */
  id: number
  seriesId: number | null
  sourceId?: string
  /** Présent seulement pour une source secondaire. */
  sourceName?: string
  title: string
  image: string | null
  positionSecs: number
  durationSecs: number | null
  local: boolean
  /** Épisode « À suivre », pas encore commencé. */
  nextUp?: boolean
  /** Son fichier de la Bibliothèque, pour un épisode dont la série est inconnue. */
  libraryId?: number
}

export interface ResumeResponse {
  items: ResumeItem[]
}

// --- Bibliothèque (GET /api/library) ---

export interface LibraryMovie {
  /** Fichier d'un dossier supplémentaire (NAS), en lecture seule. */
  nas: boolean
  libraryId: number
  streamId: number | null
  source: LibrarySource
  addedAt: number
  title: string
  image: string | null
  sizeBytes: number | null
  progressPct: number
  resumeSecs: number
}

export interface LibraryEpisode {
  /** Fichier d'un dossier supplémentaire (NAS), en lecture seule. */
  nas: boolean
  libraryId: number
  streamId: number | null
  season: number | null
  episode: number | null
  title: string
  sizeBytes: number | null
  resumeSecs: number
  watched: boolean
}

export interface LibrarySeries {
  key: string
  seriesId: number | null
  title: string
  image: string | null
  totalSizeBytes: number
  episodes: LibraryEpisode[]
}

/** Enregistrement ou fichier divers. */
export interface LibraryOther {
  /** Fichier d'un dossier supplémentaire (NAS), en lecture seule. */
  nas: boolean
  libraryId: number
  kind: Extract<LibraryKind, 'recording' | 'file'>
  source: LibrarySource
  addedAt: number
  seriesName: string | null
  image: string | null
  title: string
  sizeBytes: number | null
}

export interface LibraryResponse {
  movies: LibraryMovie[]
  series: LibrarySeries[]
  others: LibraryOther[]
}

// --- Favoris (GET /api/favorites) ---

export interface FavoriteEntry {
  kind: FavoriteKind
  id: number
  sourceId?: string
  sourceName?: string
  title: string
  image: string | null
  available: boolean
}

export interface FavoritesResponse {
  movies: FavoriteEntry[]
  series: FavoriteEntry[]
  live: FavoriteEntry[]
}

// --- Catalogue et recherche (GET /api/browse, /api/search, /api/guide/search) ---

/** Film ou série d'une grille. */
export interface CatalogItem {
  id: number
  sourceId?: string
  sourceName?: string
  title: string
  /** Absent des résultats de recherche. */
  categoryId?: string
  categoryName?: string
  image: string | null
  rating: number | null
  year: number | null
  /** Films de `/api/browse` seulement. */
  ext?: string
  /** Séries de `/api/browse` seulement. */
  plot?: string | null
  local: boolean
  /** Séries seulement. */
  localEpisodes?: number
  lang: string | null
  /** Combien de copies a ce titre parmi les sources affichées. */
  versionCount?: number
}

export interface ChannelItem {
  id: number
  sourceId?: string
  sourceName?: string
  title: string
  /** `/api/browse` seulement. */
  categoryId?: string
  categoryName?: string
  image: string | null
  /** `/api/browse` seulement. */
  number?: number | null
}

export interface CategoryItem {
  id: string
  /** Deux sources peuvent employer le même id : une catégorie est source + id. */
  sourceId?: string
  name: string
  count: number | null
}

interface BrowsePage {
  sortBy: 'name' | 'addedAt' | 'lastModified' | 'rating' | 'year' | 'number'
  sortDir: 'asc' | 'desc'
  categories: CategoryItem[]
  total: number
  page: number
  pageSize: number
}

export type BrowseResponse =
  | (BrowsePage & { kind: 'movie' | 'series'; items: CatalogItem[] })
  | (BrowsePage & { kind: 'live'; items: ChannelItem[] })

/** Fichier de la Bibliothèque trouvé par la recherche. */
export interface SearchLibraryHit {
  libraryId: number
  kind: LibraryKind
  source: LibrarySource
  streamId: number | null
  seriesId: number | null
  seriesName: string | null
  season: number | null
  episode: number | null
  title: string
  image: string | null
  sizeBytes: number | null
}

export interface SearchResponse {
  movies: CatalogItem[]
  series: CatalogItem[]
  live: ChannelItem[]
  library: SearchLibraryHit[]
  totals: { movies: number; series: number; live: number; library: number }
  scope: 'all' | 'movie' | 'series' | 'live' | 'library'
  page: number
  pageSize: number
}

export interface GuideHit {
  title: string
  description: string | null
  startSecs: number
  endSecs: number
  onAir: boolean
  channels: ChannelItem[]
}

export interface GuideSearchResponse {
  hits: GuideHit[]
  truncated: boolean
  guideFetchedAt: number | null
  guideProgrammes: number
}

// --- Accueil et Direct (GET /api/for-you, /api/live/now) ---

export interface ForYouItem {
  kind: RecoKind
  id: number
  sourceId: string
  title: string
  image: string | null
  reason: string
}

export interface ForYouResponse {
  items: ForYouItem[]
}

/** Programme en cours d'une chaîne ; une chaîne sans programme est absente. */
export interface LiveNowItem {
  id: number
  sourceId: string
  title: string
  startSecs: number
  endSecs: number
}

export interface LiveNowResponse {
  items: LiveNowItem[]
}

// --- Fiches (GET /api/movie, /api/series) ---

/** Une copie du titre d'une fiche : ce que propose le choix de version. */
export interface TitleVersion {
  id: number
  sourceId: string
  /** « FR · 4K · MKV », avec la source quand les copies viennent de plusieurs. */
  label: string
  /** Celle que montre la fiche. */
  current: boolean
}

export interface MovieDetail {
  id: number
  sourceId?: string
  sourceName?: string
  title: string
  image: string | null
  rating: number | null
  tmdbRating: number | null
  tmdbVoteCount: number | null
  imdbId: string | null
  year: number | null
  genre: string | null
  plot: string | null
  director: string | null
  cast: string | null
  durationSecs: number | null
  local: boolean
  queued: boolean
  resumeSecs: number
  watched: boolean
  favorite: boolean
  /** Vide quand le titre n'a qu'une copie. */
  versions: TitleVersion[]
}

export interface EpisodeDetail {
  id: number
  season: number
  episodeNum: number
  title: string
  durationSecs: number | null
  resumeSecs: number
  watched: boolean
  local: boolean
  queued: boolean
}

export interface SeasonDetail {
  seasonNumber: number
  name: string | null
  episodes: EpisodeDetail[]
}

export interface SeriesDetail {
  id: number
  sourceId?: string
  sourceName?: string
  title: string
  image: string | null
  rating: number | null
  year: number | null
  genre: string | null
  plot: string | null
  favorite: boolean
  /** Vide quand le titre n'a qu'une copie. */
  versions: TitleVersion[]
  seasons: SeasonDetail[]
}

// --- Lecture (POST /api/hls/start, /api/media-link) ---

export interface PhoneAudioTrack {
  audioOrder: number
  language: string | null
  title: string | null
  codec: string | null
  channels: number | null
}

export type PhoneVideoMode = 'copy-ts' | 'copy-fmp4' | 'transcode-h264'

export interface HlsStartResponse {
  ok: true
  sessionId: string
  client: 'safari' | 'tizen'
  title: string
  local: boolean
  live: boolean
  startSecs: number
  durationSecs: number | null
  videoMode: PhoneVideoMode
  audioTracks: PhoneAudioTrack[]
  selectedAudio: number
  playlistPath: string
  playlistUrl: string
}

export interface MediaLinkResponse {
  ok: true
  streamUrl: string
  vlcIosUrl: string
  vlcAndroidUrl: string
  title: string
  local: boolean
  /** Les champs suivants ne sont envoyés qu'au client TV. */
  resumeSecs?: number
  needsAudioTranscode?: boolean
  durationSecs?: number | null
  videoCodec?: string | null
  audioTracks?: PhoneAudioTrack[]
}
