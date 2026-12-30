/**
 * Catalogue domain types (VOD categories / streams / info).
 * Field names mirror the Xtream Codes player_api.php responses where practical,
 * normalized to camelCase. xtream-api-specialist maps raw API -> these types.
 */

import type { VideoInfo } from '../quality'
import type { SourceScope } from './settings'
import type { AudioLang, LangFilter, MediaTracks } from '../languages'

export interface VodCategory {
  /** Connection profile id this category belongs to (omitted = default/master). */
  sourceId?: string
  categoryId: string
  categoryName: string
  parentId: number
  /** Number of streams in this category, if known (from cache aggregation). */
  streamCount?: number
}

/** A movie entry as listed in a category grid (lightweight). */
export interface VodStream {
  /** Connection profile id this movie belongs to (omitted = default/master). */
  sourceId?: string
  streamId: number
  name: string
  /** Poster / cover image URL. */
  streamIcon: string | null
  /** TMDB / provider rating (0-10), if present. */
  rating: number | null
  /** Container extension, e.g. "mkv", "mp4", "ts". */
  containerExtension: string
  categoryId: string
  /** Release year if parseable. */
  year: number | null
  /** Unix epoch seconds when added to provider catalog. */
  addedAt: number | null
  /** True if a completed local download exists for this stream. */
  downloaded?: boolean
  /** Real file size from a previous file check (see FileCheckResult), if any. */
  fileSizeBytes?: number | null
  /** Runtime recorded with that file check, to derive the quality verdict. */
  fileDurationSecs?: number | null
  /** Real resolution/codec if the file was analysed ("Analyser"). */
  fileVideo?: VideoInfo | null
  /**
   * Effective audio language: the tracks read by « Analyser » when they tell,
   * else the provider tags (name / category). null = unknown (no badge).
   */
  langAudio?: AudioLang | null
  /** Effective French subtitles (same precedence). */
  subFr?: boolean
  /** True when the language comes from the file's tracks, not from the tags. */
  langProbed?: boolean
  /** The provider's own TMDB id for this film, when it gives one: copies of one film share it. */
  tmdbId?: number | null
  /** Same for every copy of this title (see @shared/versions); '' = not grouped yet. */
  groupKey?: string
  /** The title without the provider's tags ("Dune"), shared by the copies; '' = not grouped yet. */
  displayName?: string
  /** What tells this copy apart from the others ("FR · 4K · HDR"); may be ''. */
  versionLabel?: string
  /** In a grid: copies of this title among the sources the grid shows (1 = only this one). */
  versionCount?: number
  /**
   * In a grid, when the title has several copies: those copies, this one included. What was
   * watched or downloaded on any of them is a mark of the title's card.
   */
  copies?: TitleCopy[]
}

/** One copy of a title: its source and its id there. */
export interface TitleCopy {
  sourceId: string
  id: number
}

/**
 * The copies of a title its page offers under « Version », the best first, and the one its
 * card opens on: last watched, else downloaded (null: none, the card's own copy).
 */
export interface TitleVersions<T> {
  versions: T[]
  toOpen: { sourceId: string; id: number } | null
}

/**
 * Outcome of checking a movie file's real size before downloading
 * (1-byte Range request on the media endpoint, see main/quality/fileProbe).
 */
export type FileCheckResult =
  | {
      status: 'ok'
      sizeBytes: number
      durationSecs: number | null
      checkedAt: number
      /** Real resolution/codec, once the file was analysed ("Analyser"). */
      video: VideoInfo | null
      /** Audio / subtitle tracks, once the file was analysed ("Analyser"). */
      tracks: MediaTracks | null
    }
  /** The single provider connection is used by a download/playback right now. */
  | { status: 'busy' }
  /** Automatic check switched off in Réglages (a manual check is still possible). */
  | { status: 'disabled' }
  | { status: 'error'; message: string }

/** Full detail for a movie (from get_vod_info). */
export interface VodInfo {
  sourceId?: string
  streamId: number
  name: string
  /** Original/clean title. */
  title: string | null
  year: number | null
  plot: string | null
  cast: string | null
  director: string | null
  genre: string | null
  /** Runtime in seconds, if known. */
  durationSecs: number | null
  rating: number | null
  posterUrl: string | null
  backdropUrls: string[]
  /** YouTube trailer URL or id. */
  trailer: string | null
  containerExtension: string
  /** Size in bytes if reported. */
  sizeBytes: number | null
  /** Provider-reported bitrate. */
  bitrate: number | null
  /** TMDB id from the provider, if known — used to fetch the live TMDB rating. */
  tmdbId: number | null
  /** Live TMDB rating (0-10), fetched on demand when a TMDB API key is set. */
  tmdbRating: number | null
  /** Number of TMDB votes backing `tmdbRating`. */
  tmdbVoteCount: number | null
  /** IMDb id (e.g. "tt26749549") from TMDB, for an external link. */
  imdbId: string | null
}

/** Catalogue listing request, with optional category filter. */
export interface ListStreamsRequest {
  /** Filter by category; null/undefined = all categories. */
  categoryId?: string | null
  /** Connection scope ('master' | 'mix' | specific connection id). Defaults to 'master'. */
  sourceScope?: SourceScope
  page: number
  pageSize: number
  /** Sort field. */
  sortBy?: 'name' | 'addedAt' | 'rating' | 'year'
  sortDir?: 'asc' | 'desc'
  /** Langue / Sous-titres filter (null = all). */
  lang?: LangFilter | null
}

/** Free-text search request across cached titles (26k+ rows). */
export interface SearchRequest {
  query: string
  /** Optional category constraint. */
  categoryId?: string | null
  /** Connection scope ('master' | 'mix' | specific connection id). Defaults to 'master'. */
  sourceScope?: SourceScope
  page: number
  pageSize: number
  /** Sort field (default: name). */
  sortBy?: ListStreamsRequest['sortBy']
  sortDir?: 'asc' | 'desc'
  lang?: LangFilter | null
}

/** Force-refresh control for the catalogue cache. */
export interface RefreshCatalogRequest {
  /** If true, refetch categories + streams from the provider into the cache. */
  force: boolean
  /** Optional connection id to refresh (defaults to Master). */
  sourceId?: string
  /**
   * One part of a longer update: the copies of each title are not grouped at the end of this
   * one. Whoever asks calls `catalog.group()` once everything is done, whatever failed.
   */
  groupLater?: boolean
}

export interface RefreshCatalogResult {
  categories: number
  streams: number
  /** Unix epoch ms of this refresh. */
  refreshedAt: number
}
