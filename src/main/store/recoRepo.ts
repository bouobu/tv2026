/**
 * Local recommendations, computed from SQLite only (no network):
 *
 * 1. A taste profile: how much the user watches / pins each category. Sources are
 *    watch_progress (a watched title weighs more than a started one, a recent one
 *    more than an old one) and favorites.
 * 2. Candidates: well-rated, recent titles from those categories that the user has
 *    not started, pinned or dismissed (« Pas intéressé »).
 * 3. A diversified mix (a few per category), each with a French reason.
 *
 * Without any history, it falls back to well-rated recent additions (or, when the
 * provider gives no rating — typical of M3U playlists — to the latest additions).
 *
 * Multi-IPTV (#106): every title is keyed by `(source_id, id)`. Suggestions only
 * come from the sources of the active scope; a category id is only meaningful
 * inside its own source.
 */

import type {
  ForYouRequest,
  RecoItem,
  RecoKind,
  RecoReasonKind,
  SimilarRequest
} from '@shared/index'
import { getDb } from './db'
import { currentSourceOrder } from './versionsRepo'

const DAY_MS = 86_400_000
/** A title added within this window counts as "recent" (epoch seconds math). */
const RECENT_SECS = 21 * 86_400
/** Categories of the profile used to pick candidates. */
const TOP_CATEGORIES = 5
/** Max suggestions from one category in the « Pour toi » mix. */
const PER_CATEGORY = 4

export interface CategoryWeight {
  sourceId: string
  kind: RecoKind
  categoryId: string
  weight: number
}

export interface TasteSignal {
  sourceId: string
  kind: RecoKind
  categoryId: string | null
  /** 'watched' | 'started' | 'favorite' */
  source: 'watched' | 'started' | 'favorite'
  /** Epoch ms of the signal. */
  at: number
}

/**
 * Pure: turn raw signals into per-category weights (exported for tests).
 * Watched 3, started 2, favorite 2; a signal older than 90 days counts half.
 */
export function weighCategories(signals: TasteSignal[], now: number): CategoryWeight[] {
  const byKey = new Map<string, CategoryWeight>()
  for (const s of signals) {
    if (!s.categoryId) continue
    const base = s.source === 'watched' ? 3 : 2
    const age = now - s.at
    const w = age > 90 * DAY_MS ? base / 2 : base
    const key = `${s.sourceId}\u0000${s.kind}\u0000${s.categoryId}`
    const cur = byKey.get(key)
    if (cur) cur.weight += w
    else byKey.set(key, { sourceId: s.sourceId, kind: s.kind, categoryId: s.categoryId, weight: w })
  }
  return [...byKey.values()].sort((a, b) => b.weight - a.weight)
}

/** Pure: the reason shown under a suggestion (exported for tests). */
export function reasonText(kind: RecoReasonKind, categoryName: string | null): string {
  const cat = categoryName ?? 'une catégorie que tu aimes'
  switch (kind) {
    case 'taste':
      return `Parce que tu regardes souvent ${cat}`
    case 'recent':
      return `Ajouté récemment dans ${cat}`
    case 'similar':
      return `Dans la même catégorie : ${cat}`
    case 'popular':
      return 'Bien noté et ajouté récemment'
  }
}

/**
 * Pure: score a candidate. Rating (0-10, unknown = 5) drives it; the category
 * weight and a recent add date lift it.
 */
export function scoreCandidate(
  rating: number | null,
  addedAtSecs: number | null,
  categoryWeight: number,
  nowSecs: number
): number {
  const r = rating != null && rating > 0 ? Math.min(rating, 10) : 5
  const recent = addedAtSecs != null && nowSecs - addedAtSecs < RECENT_SECS ? 1.5 : 0
  return r + recent + Math.log2(1 + categoryWeight)
}

// ---------------------------------------------------------------------------

function placeholders(n: number): string {
  return new Array(n).fill('?').join(', ')
}

function tasteSignals(sourceIds: string[]): TasteSignal[] {
  const db = getDb()
  const inList = placeholders(sourceIds.length)
  const movies = db
    .prepare(
      `SELECT p.source_id AS sourceId, 'movie' AS kind, v.category_id AS categoryId,
              CASE WHEN p.watched = 1 THEN 'watched' ELSE 'started' END AS source,
              p.updated_at AS at
         FROM watch_progress p
         JOIN vod_streams v ON v.source_id = p.source_id AND v.stream_id = p.item_id
        WHERE p.kind = 'movie' AND p.source_id IN (${inList})`
    )
    .all(...sourceIds) as TasteSignal[]
  // One signal per series (its most recent episode), not one per episode.
  const series = db
    .prepare(
      `SELECT p.source_id AS sourceId, 'series' AS kind, s.category_id AS categoryId,
              CASE WHEN MAX(p.watched) = 1 THEN 'watched' ELSE 'started' END AS source,
              MAX(p.updated_at) AS at
         FROM watch_progress p
         JOIN series s ON s.source_id = p.source_id AND s.series_id = p.series_id
        WHERE p.kind = 'series' AND p.series_id IS NOT NULL AND p.source_id IN (${inList})
        GROUP BY p.source_id, p.series_id`
    )
    .all(...sourceIds) as TasteSignal[]
  const favorites = db
    .prepare(
      `SELECT source_id AS sourceId, kind, category_id AS categoryId, 'favorite' AS source,
              added_at AS at
         FROM favorites WHERE kind IN ('movie', 'series') AND source_id IN (${inList})`
    )
    .all(...sourceIds) as TasteSignal[]
  return [...movies, ...series, ...favorites]
}

export interface CandidateRow {
  sourceId: string
  itemId: number
  name: string
  image: string | null
  rating: number | null
  year: number | null
  categoryId: string
  categoryName: string | null
  containerExtension: string | null
  addedAt: number | null
  groupKey: string
  displayName: string
  versionRank: number
}

interface Ranked {
  kind?: RecoKind
  groupKey?: string
  versionRank?: number
  sourceId?: string
  itemId?: number
}

/**
 * True when copy `a` is shown rather than `b`, as a grid decides (versionsRepo.bestCopiesSql):
 * the better one, then the main source's, then a fixed order (source, id).
 */
function shownOver(a: Ranked, b: Ranked, main: string | undefined): boolean {
  const rank = (a.versionRank ?? 0) - (b.versionRank ?? 0)
  if (rank !== 0) return rank > 0
  const aMain = a.sourceId !== undefined && a.sourceId === main
  const bMain = b.sourceId !== undefined && b.sourceId === main
  if (aMain !== bMain) return aMain
  const as = a.sourceId ?? ''
  const bs = b.sourceId ?? ''
  if (as !== bs) return as < bs
  return a.itemId !== undefined && b.itemId !== undefined && a.itemId < b.itemId
}

/**
 * Pure: one row per title. Among the copies of a title (same group key) the one a grid
 * would show stays (see shownOver; `main` is the main source), at the place of the first
 * copy met. A row not grouped yet ('') is a title of its own. A film and a series are two
 * titles even with the same key: TMDB numbers them separately.
 */
export function onePerTitle<T extends Ranked>(rows: T[], main?: string): T[] {
  const at = new Map<string, number>()
  const out: T[] = []
  for (const r of rows) {
    const key = r.groupKey ? `${r.kind ?? ''}|${r.groupKey}` : ''
    const i = key === '' ? undefined : at.get(key)
    if (i === undefined) {
      if (key !== '') at.set(key, out.length)
      out.push(r)
    } else if (shownOver(r, out[i]!, main)) {
      out[i] = r
    }
  }
  return out
}

/**
 * The titles (group keys) of what was started, pinned or dismissed, whichever copy it was
 * done on: « Pas intéressé » on the 4K copy is said of the film, not of that file. Read from
 * the three small tables towards the catalogue (CROSS JOIN keeps that order), once a query.
 */
function touchedTitles(kind: RecoKind): string {
  const [table, id, played] =
    kind === 'movie'
      ? ['vod_streams', 'stream_id', 'item_id']
      : ['series', 'series_id', 'series_id']
  return `
    SELECT o.group_key
      FROM (SELECT source_id, ${played} AS id FROM watch_progress WHERE kind = '${kind}'
            UNION SELECT source_id, item_id FROM favorites WHERE kind = '${kind}'
            UNION SELECT source_id, item_id FROM reco_dismissed WHERE kind = '${kind}') t
     CROSS JOIN ${table} o
     WHERE o.source_id = t.source_id AND o.${id} = t.id`
}

/**
 * Titles to leave out: started, pinned or dismissed, on this copy or on another one. The
 * copy itself is asked apart: a row not grouped yet ('') has no title to be known by.
 */
const EXCLUDE_MOVIES = `
  NOT EXISTS (SELECT 1 FROM watch_progress p
               WHERE p.source_id = v.source_id AND p.kind = 'movie' AND p.item_id = v.stream_id)
  AND NOT EXISTS (SELECT 1 FROM favorites f
               WHERE f.source_id = v.source_id AND f.kind = 'movie' AND f.item_id = v.stream_id)
  AND NOT EXISTS (SELECT 1 FROM reco_dismissed d
               WHERE d.source_id = v.source_id AND d.kind = 'movie' AND d.item_id = v.stream_id)
  AND (v.group_key = '' OR v.group_key NOT IN (${touchedTitles('movie')}))`
const EXCLUDE_SERIES = `
  NOT EXISTS (SELECT 1 FROM watch_progress p
               WHERE p.source_id = s.source_id AND p.kind = 'series' AND p.series_id = s.series_id)
  AND NOT EXISTS (SELECT 1 FROM favorites f
               WHERE f.source_id = s.source_id AND f.kind = 'series' AND f.item_id = s.series_id)
  AND NOT EXISTS (SELECT 1 FROM reco_dismissed d
               WHERE d.source_id = s.source_id AND d.kind = 'series' AND d.item_id = s.series_id)
  AND (s.group_key = '' OR s.group_key NOT IN (${touchedTitles('series')}))`

/*
 * ORDER BY uses the bare columns (no COALESCE) so SQLite can walk
 * idx_vod_streams_reco / idx_series_reco instead of sorting the whole table.
 * NULL ratings sort last; the JS scoring below re-ranks the small pool.
 */
function movieCandidates(where: string, params: unknown[], limit: number): CandidateRow[] {
  return getDb()
    .prepare(
      `SELECT v.source_id AS sourceId, v.stream_id AS itemId, v.name, v.stream_icon AS image,
              v.rating, v.year, v.category_id AS categoryId, c.category_name AS categoryName,
              v.container_extension AS containerExtension, v.added_at AS addedAt,
              v.group_key AS groupKey, v.display_name AS displayName, v.version_rank AS versionRank
         FROM vod_streams v
         LEFT JOIN vod_categories c
           ON c.source_id = v.source_id AND c.category_id = v.category_id
        WHERE ${where} AND ${EXCLUDE_MOVIES}
        ORDER BY v.rating DESC, v.added_at DESC
        LIMIT ?`
    )
    .all(...params, limit) as CandidateRow[]
}

function seriesCandidates(where: string, params: unknown[], limit: number): CandidateRow[] {
  return getDb()
    .prepare(
      `SELECT s.source_id AS sourceId, s.series_id AS itemId, s.name, s.cover AS image,
              s.rating, s.year, s.category_id AS categoryId, c.category_name AS categoryName,
              NULL AS containerExtension, s.last_modified AS addedAt,
              s.group_key AS groupKey, s.display_name AS displayName, s.version_rank AS versionRank
         FROM series s
         LEFT JOIN series_categories c
           ON c.source_id = s.source_id AND c.category_id = s.category_id
        WHERE ${where} AND ${EXCLUDE_SERIES}
        ORDER BY s.rating DESC, s.last_modified DESC
        LIMIT ?`
    )
    .all(...params, limit) as CandidateRow[]
}

/** Cold start pool for one source: best rated first, then latest additions. */
function coldMovies(sourceId: string, limit: number): CandidateRow[] {
  const rated = movieCandidates('v.source_id = ? AND v.rating IS NOT NULL', [sourceId], limit)
  if (rated.length >= limit) return rated
  // Unrated catalogue (M3U playlists): fall back to the latest additions.
  const latest = getDb()
    .prepare(
      `SELECT v.source_id AS sourceId, v.stream_id AS itemId, v.name, v.stream_icon AS image,
              v.rating, v.year, v.category_id AS categoryId, c.category_name AS categoryName,
              v.container_extension AS containerExtension, v.added_at AS addedAt,
              v.group_key AS groupKey, v.display_name AS displayName, v.version_rank AS versionRank
         FROM vod_streams v
         LEFT JOIN vod_categories c
           ON c.source_id = v.source_id AND c.category_id = v.category_id
        WHERE v.source_id = ? AND v.rating IS NULL AND ${EXCLUDE_MOVIES}
        ORDER BY v.added_at DESC
        LIMIT ?`
    )
    .all(sourceId, limit - rated.length) as CandidateRow[]
  return [...rated, ...latest]
}

function coldSeries(sourceId: string, limit: number): CandidateRow[] {
  const rated = seriesCandidates('s.source_id = ? AND s.rating IS NOT NULL', [sourceId], limit)
  if (rated.length >= limit) return rated
  const latest = getDb()
    .prepare(
      `SELECT s.source_id AS sourceId, s.series_id AS itemId, s.name, s.cover AS image,
              s.rating, s.year, s.category_id AS categoryId, c.category_name AS categoryName,
              NULL AS containerExtension, s.last_modified AS addedAt,
              s.group_key AS groupKey, s.display_name AS displayName, s.version_rank AS versionRank
         FROM series s
         LEFT JOIN series_categories c
           ON c.source_id = s.source_id AND c.category_id = s.category_id
        WHERE s.source_id = ? AND s.rating IS NULL AND ${EXCLUDE_SERIES}
        ORDER BY s.last_modified DESC
        LIMIT ?`
    )
    .all(sourceId, limit - rated.length) as CandidateRow[]
  return [...rated, ...latest]
}

export function toItem(kind: RecoKind, row: CandidateRow, reasonKind: RecoReasonKind): RecoItem {
  return {
    sourceId: row.sourceId,
    kind,
    itemId: row.itemId,
    name: row.name,
    image: row.image,
    rating: row.rating,
    year: row.year,
    categoryId: row.categoryId,
    categoryName: row.categoryName,
    containerExtension: row.containerExtension,
    addedAt: row.addedAt,
    displayName: row.displayName,
    groupKey: row.groupKey,
    versionRank: row.versionRank,
    reasonKind,
    reason: reasonText(reasonKind, row.categoryName)
  }
}

/** Pure: interleave per-category lists so one category does not fill the row. */
export function interleave<T>(lists: T[][], limit: number): T[] {
  const out: T[] = []
  for (let i = 0; out.length < limit; i++) {
    let any = false
    for (const l of lists) {
      if (i < l.length) {
        any = true
        out.push(l[i]!)
        if (out.length >= limit) break
      }
    }
    if (!any) break
  }
  return out
}

/** « Recommandé pour toi », limited to the given sources (the active scope). */
export function forYou(
  req: ForYouRequest = {},
  sourceIds: string[] = ['default'],
  now = Date.now()
): RecoItem[] {
  if (sourceIds.length === 0) return []
  const limit = Math.min(Math.max(req.limit ?? 18, 1), 60)
  const nowSecs = Math.floor(now / 1000)
  const kinds: RecoKind[] = req.kind ? [req.kind] : ['movie', 'series']
  const profile = weighCategories(tasteSignals(sourceIds), now).filter((c) =>
    kinds.includes(c.kind)
  )

  if (profile.length === 0) {
    const lists: RecoItem[][] = []
    for (const k of kinds) {
      for (const sid of sourceIds) {
        lists.push(
          (k === 'movie' ? coldMovies(sid, limit) : coldSeries(sid, limit))
            .sort(
              (a, b) =>
                scoreCandidate(b.rating, b.addedAt, 0, nowSecs) -
                scoreCandidate(a.rating, a.addedAt, 0, nowSecs)
            )
            .map((r) => toItem(k, r, r.rating != null && r.rating > 0 ? 'popular' : 'recent'))
        )
      }
    }
    return suggested(lists, limit)
  }

  const lists: RecoItem[][] = []
  for (const cat of profile.slice(0, TOP_CATEGORIES)) {
    const rows =
      cat.kind === 'movie'
        ? movieCandidates(
            'v.source_id = ? AND v.category_id = ?',
            [cat.sourceId, cat.categoryId],
            PER_CATEGORY * 3
          )
        : seriesCandidates(
            's.source_id = ? AND s.category_id = ?',
            [cat.sourceId, cat.categoryId],
            PER_CATEGORY * 3
          )
    lists.push(
      rows
        .map((r) => ({ r, score: scoreCandidate(r.rating, r.addedAt, cat.weight, nowSecs) }))
        .sort((a, b) => b.score - a.score)
        .slice(0, PER_CATEGORY)
        .map(({ r }) =>
          toItem(
            cat.kind,
            r,
            r.addedAt != null && nowSecs - r.addedAt < RECENT_SECS ? 'recent' : 'taste'
          )
        )
    )
  }
  return suggested(lists, limit)
}

/**
 * The row shown: the lists taken in turn, each title once. A film listed in two categories
 * or at two providers would otherwise be suggested twice.
 */
export function suggested(lists: RecoItem[][], limit: number): RecoItem[] {
  const all = lists.reduce((n, l) => n + l.length, 0)
  return onePerTitle(interleave(lists, all), currentSourceOrder()[0]).slice(0, limit)
}

interface Self {
  categoryId: string | null
  groupKey: string
}

/** Another copy of the title whose page is open is not a suggestion. */
export function notTheSame(r: { groupKey: string }, groupKey: string): boolean {
  return groupKey === '' || r.groupKey !== groupKey
}

/** « Si tu aimes… » on a movie or series page: same source and category, best first. */
export function similar(req: SimilarRequest, sourceId = 'default'): RecoItem[] {
  const limit = Math.min(Math.max(req.limit ?? 12, 1), 40)
  const db = getDb()
  if (req.kind === 'movie') {
    const self = db
      .prepare(
        'SELECT category_id AS categoryId, group_key AS groupKey FROM vod_streams WHERE source_id = ? AND stream_id = ?'
      )
      .get(sourceId, req.itemId) as Self | undefined
    if (!self?.categoryId) return []
    return onePerTitle(
      movieCandidates(
        'v.source_id = ? AND v.category_id = ? AND v.stream_id <> ?',
        [sourceId, self.categoryId, req.itemId],
        limit
      ).filter((r) => notTheSame(r, self.groupKey))
    ).map((r) => toItem('movie', r, 'similar'))
  }
  const self = db
    .prepare(
      'SELECT category_id AS categoryId, group_key AS groupKey FROM series WHERE source_id = ? AND series_id = ?'
    )
    .get(sourceId, req.itemId) as Self | undefined
  if (!self?.categoryId) return []
  return onePerTitle(
    seriesCandidates(
      's.source_id = ? AND s.category_id = ? AND s.series_id <> ?',
      [sourceId, self.categoryId, req.itemId],
      limit
    ).filter((r) => notTheSame(r, self.groupKey))
  ).map((r) => toItem('series', r, 'similar'))
}

/** « Pas intéressé »: never suggest this title again (until reset). */
export function dismiss(
  kind: RecoKind,
  itemId: number,
  sourceId = 'default',
  now = Date.now()
): void {
  getDb()
    .prepare(
      `INSERT INTO reco_dismissed (source_id, kind, item_id, dismissed_at) VALUES (?, ?, ?, ?)
       ON CONFLICT(source_id, kind, item_id) DO UPDATE SET dismissed_at = excluded.dismissed_at`
    )
    .run(sourceId, kind, itemId, now)
}

/** Forget every « Pas intéressé ». Returns how many were cleared. */
export function resetDismissed(): number {
  return getDb().prepare('DELETE FROM reco_dismissed').run().changes
}

export function countDismissed(): number {
  return (getDb().prepare('SELECT COUNT(*) AS n FROM reco_dismissed').get() as { n: number }).n
}
