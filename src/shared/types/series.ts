/**
 * Series (TV) domain types — the VOD-series counterpart of catalog.ts.
 * Normalized to camelCase from the Xtream `get_series*` endpoints.
 *
 * Episode playback/download uses the per-episode id in the URL
 * `/series/USER/PASS/{episodeId}.{containerExtension}` (NOT the series id).
 */

import type { SourceScope } from './settings'

import type { AudioLang, LangFilter } from '../languages'

/** A series category (same shape as a VOD category). */
export interface SeriesCategory {
  sourceId?: string
  categoryId: string
  categoryName: string
  parentId: number
  /** Number of series in this category, if known (from cache aggregation). */
  seriesCount?: number
}

/** A series as listed in a category grid (lightweight). */
export interface SeriesStream {
  sourceId?: string
  seriesId: number
  name: string
  /** Poster / cover image URL. */
  cover: string | null
  /** Provider rating (0-10), if present. */
  rating: number | null
  categoryId: string
  /** Release year if parseable. */
  year: number | null
  /** Unix epoch seconds of the provider's last modification, if known. */
  lastModified: number | null
  plot: string | null
  genre: string | null
  /** Audio language from the provider tags (name / category), null = unknown. */
  langAudio?: AudioLang | null
  /** French subtitles according to the provider tags. */
  subFr?: boolean
  /** The provider's own TMDB id for this series, when it gives one: copies of one series share it. */
  tmdbId?: number | null
  /** Same for every copy of this title (see @shared/versions); '' = not grouped yet. */
  groupKey?: string
  /** The title without the provider's tags ("Dune"), shared by the copies; '' = not grouped yet. */
  displayName?: string
  /** What tells this copy apart from the others ("FR · 4K · HDR"); may be ''. */
  versionLabel?: string
  /** In a grid: copies of this title among the sources the grid shows (1 = only this one). */
  versionCount?: number
}

/** A single episode within a season. */
export interface Episode {
  /** Stream id used in `/series/USER/PASS/{episodeId}.{ext}`. */
  episodeId: number
  title: string
  /** Season number this episode belongs to. */
  season: number
  /** Episode number within its season. */
  episodeNum: number
  /** Container extension, e.g. "mkv", "mp4", "ts". */
  containerExtension: string
  /** Runtime in seconds, if known. */
  durationSecs: number | null
  plot: string | null
  rating: number | null
  /** Still / thumbnail image, if any. */
  image: string | null
}

/** A season with its ordered episodes. */
export interface Season {
  seasonNumber: number
  name: string | null
  episodes: Episode[]
}

/** Full detail for a series (from get_series_info). */
export interface SeriesInfo {
  sourceId?: string
  seriesId: number
  name: string
  plot: string | null
  cast: string | null
  director: string | null
  genre: string | null
  year: number | null
  rating: number | null
  cover: string | null
  backdropUrls: string[]
  /** YouTube trailer URL or id. */
  trailer: string | null
  /** Seasons in ascending order, each with its episodes. */
  seasons: Season[]
}

/** The episodes before / after one episode, to chain playback. */
export interface EpisodeNeighbors {
  seriesName: string
  cover: string | null
  previous: Episode | null
  next: Episode | null
}

/** Catalogue listing request for series, with optional category filter. */
export interface ListSeriesRequest {
  categoryId?: string | null
  sourceScope?: SourceScope
  page: number
  pageSize: number
  sortBy?: 'name' | 'lastModified' | 'rating' | 'year'
  sortDir?: 'asc' | 'desc'
  /** Langue / Sous-titres filter (null = all). */
  lang?: LangFilter | null
}

/** Free-text search across cached series titles. */
export interface SearchSeriesRequest {
  query: string
  categoryId?: string | null
  sourceScope?: SourceScope
  page: number
  pageSize: number
  /** Sort field (default: name). */
  sortBy?: ListSeriesRequest['sortBy']
  sortDir?: 'asc' | 'desc'
  lang?: LangFilter | null
}

/** Result of refreshing the series cache from the provider. */
export interface RefreshSeriesResult {
  categories: number
  series: number
  /** Unix epoch ms of this refresh. */
  refreshedAt: number
}
