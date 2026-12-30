/**
 * Typed repository for the cached series catalogue:
 * series_categories, series, series_info_cache. Mirrors catalogRepo.
 */

import { DEFAULT_SOURCE_ID } from '@shared/index'
import type {
  ListSeriesRequest,
  Page,
  SearchSeriesRequest,
  SeriesCategory,
  SeriesInfo,
  SeriesStream
} from '@shared/index'
import { LANG_TAGS_VERSION, languageTagsFor } from '@shared/languages'
import { getDb } from './db'
import { nameRelevanceOrder, nameSearch } from './searchText'
import { langClause } from './langFilter'
import type { Listing } from './catalogRepo'
import {
  bestCopiesSql,
  copiesByTitle,
  copiesSql,
  currentSourceOrder,
  regroup,
  regroupedSql,
  bestCopies,
  catalogueWritten,
  versionsOfSql,
  titleOrderSql
} from './versionsRepo'

interface CategoryRow {
  source_id: string
  category_id: string
  category_name: string
  parent_id: number
  series_count?: number
}

interface SeriesRow {
  source_id: string
  series_id: number
  name: string
  cover: string | null
  rating: number | null
  category_id: string | null
  year: number | null
  last_modified: number | null
  plot: string | null
  genre: string | null
  lang_audio?: string | null
  lang_subfr?: number | null
  tmdb_id?: number | null
  group_key?: string
  display_name?: string
  version_label?: string
  /** Copies of the title among the sources listed (list queries only). */
  copies?: number
}

function normalizeSourceIds(sourceIds?: readonly string[]): string[] {
  if (!sourceIds) return [DEFAULT_SOURCE_ID]
  return [...new Set(sourceIds.filter(Boolean))]
}

function sourceInClause(col: string, sourceIds: readonly string[]): string {
  return `${col} IN (${sourceIds.map(() => '?').join(', ')})`
}

function mapCategory(r: CategoryRow): SeriesCategory {
  return {
    sourceId: r.source_id,
    categoryId: r.category_id,
    categoryName: r.category_name,
    parentId: r.parent_id,
    seriesCount: r.series_count
  }
}

function mapSeries(r: SeriesRow): SeriesStream {
  return {
    sourceId: r.source_id,
    seriesId: r.series_id,
    name: r.name,
    cover: r.cover,
    rating: r.rating,
    categoryId: r.category_id ?? '',
    year: r.year,
    lastModified: r.last_modified,
    plot: r.plot,
    genre: r.genre,
    langAudio: (r.lang_audio ?? null) as SeriesStream['langAudio'],
    subFr: Boolean(r.lang_subfr),
    tmdbId: r.tmdb_id ?? null,
    groupKey: r.group_key ?? '',
    displayName: r.display_name ?? '',
    versionLabel: r.version_label ?? '',
    ...(r.copies === undefined ? {} : { versionCount: r.copies })
  }
}

/**
 * One card per title: the listed series are the best copy of each title among the rows
 * `where` keeps (see versionsRepo.bestCopiesSql), each with the number of copies its title
 * has in the sources listed, in the order `order` gives. `where` names the columns of
 * `series` bare.
 */
function titlesPage(
  where: string,
  whereParams: readonly (string | number)[],
  ids: readonly string[],
  order: string,
  orderParams: readonly (string | number)[],
  offset: number,
  pageSize: number
): { items: SeriesStream[]; total: number } {
  const db = getDb()
  const main = currentSourceOrder()[0] ?? DEFAULT_SOURCE_ID
  const best = bestCopies(
    db,
    'series',
    bestCopiesSql('series', 'series', '', where),
    [main, ...whereParams],
    'series',
    order,
    orderParams
  )
  const rows = db
    .prepare(
      `SELECT series.*
       FROM temp.${best.name} b
       CROSS JOIN series ON series.source_id = b.source_id AND series.series_id = b.id
       WHERE b.place > ? AND b.place <= ?
       ORDER BY b.place`
    )
    .all(offset, offset + pageSize) as SeriesRow[]
  const titles = rows.map((r) => r.group_key ?? '')
  const copies = copiesByTitle(db, 'series', titles, ids)
  const items = rows.map((r) => ({
    ...mapSeries(r),
    versionCount: Math.max(1, copies.get(r.group_key ?? '')?.length ?? 1)
  }))
  return { items, total: best.total }
}

/** Every copy, one by one, as the provider names them: what the phone and the TVs list. */
function copiesPage(
  where: string,
  params: readonly (string | number)[],
  order: string,
  orderParams: readonly (string | number)[],
  offset: number,
  pageSize: number
): { items: SeriesStream[]; total: number } {
  const db = getDb()
  const { n } = db.prepare(`SELECT COUNT(*) AS n FROM series ${where}`).get(...params) as {
    n: number
  }
  const rows = db
    .prepare(`SELECT * FROM series ${where} ORDER BY ${order} LIMIT ? OFFSET ?`)
    .all(...params, ...orderParams, pageSize, offset) as SeriesRow[]
  return { items: rows.map(mapSeries), total: n }
}

// --- categories ---

export function upsertCategories(
  categories: SeriesCategory[],
  sourceId = DEFAULT_SOURCE_ID
): void {
  const db = getDb()
  const now = Date.now()
  const stmt = db.prepare(
    `INSERT INTO series_categories (source_id, category_id, category_name, parent_id, updated_at)
     VALUES (@sourceId, @categoryId, @categoryName, @parentId, @now)
     ON CONFLICT(source_id, category_id) DO UPDATE SET
       category_name = excluded.category_name,
       parent_id     = excluded.parent_id,
       updated_at    = excluded.updated_at`
  )
  const tx = db.transaction((items: SeriesCategory[]) => {
    for (const c of items) {
      stmt.run({
        sourceId: c.sourceId ?? sourceId,
        categoryId: c.categoryId,
        categoryName: c.categoryName,
        parentId: c.parentId,
        now
      })
    }
  })
  tx(categories)
}

export function listCategories(sourceIds?: readonly string[]): SeriesCategory[] {
  const ids = normalizeSourceIds(sourceIds)
  if (ids.length === 0) return []
  const rows = getDb()
    .prepare(
      `SELECT c.source_id, c.category_id, c.category_name, c.parent_id,
              (SELECT COUNT(*) FROM series s
               WHERE s.source_id = c.source_id AND s.category_id = c.category_id) AS series_count
       FROM series_categories c
       WHERE ${sourceInClause('c.source_id', ids)}
       ORDER BY c.category_name COLLATE NOCASE`
    )
    .all(...ids) as CategoryRow[]
  return rows.map(mapCategory)
}

// --- series ---

export function upsertSeries(series: SeriesStream[], sourceId = DEFAULT_SOURCE_ID): void {
  const db = getDb()
  const now = Date.now()
  const stmt = db.prepare(
    `INSERT INTO series
       (source_id, series_id, name, cover, rating, category_id, year, last_modified, plot, genre, updated_at,
        lang_audio, lang_subfr, lang_v, tmdb_id)
     VALUES
       (@sourceId, @seriesId, @name, @cover, @rating, @categoryId, @year, @lastModified, @plot, @genre, @now,
        @langAudio, @langSubFr, @langV, @tmdbId)
     ON CONFLICT(source_id, series_id) DO UPDATE SET
       lang_audio    = excluded.lang_audio,
       lang_subfr    = excluded.lang_subfr,
       lang_v        = excluded.lang_v,
       tmdb_id       = excluded.tmdb_id,
       name          = excluded.name,
       cover         = excluded.cover,
       rating        = excluded.rating,
       category_id   = excluded.category_id,
       year          = excluded.year,
       last_modified = excluded.last_modified,
       plot          = excluded.plot,
       genre         = excluded.genre,
       updated_at    = excluded.updated_at,
       ${regroupedSql('series')}`
  )
  const tx = db.transaction((items: SeriesStream[]) => {
    // Category names per source: FK check (unknown category → NULL) and the
    // language tags of the category ("SÉRIES VOSTFR").
    const catNamesBySource = new Map<string, Map<string, string>>()
    const getCatNames = (sid: string): Map<string, string> => {
      let names = catNamesBySource.get(sid)
      if (!names) {
        const rows = db
          .prepare('SELECT category_id, category_name FROM series_categories WHERE source_id = ?')
          .all(sid) as { category_id: string; category_name: string }[]
        names = new Map(rows.map((r) => [r.category_id, r.category_name]))
        catNamesBySource.set(sid, names)
      }
      return names
    }
    for (const s of items) {
      const sid = s.sourceId ?? sourceId
      const names = getCatNames(sid)
      const catId = s.categoryId && names.has(s.categoryId) ? s.categoryId : null
      const tags = languageTagsFor(s.name, catId ? (names.get(catId) ?? null) : null)
      stmt.run({
        sourceId: sid,
        langAudio: tags.audio,
        langSubFr: tags.subFr ? 1 : 0,
        langV: LANG_TAGS_VERSION,
        seriesId: s.seriesId,
        name: s.name,
        cover: s.cover,
        rating: s.rating,
        categoryId: catId,
        year: s.year,
        lastModified: s.lastModified,
        plot: s.plot,
        genre: s.genre,
        tmdbId: s.tmdbId ?? null,
        now
      })
    }
  })
  tx(series)
  catalogueWritten('series')
  regroup(getDb, 'series')
}

const SORT_COLUMNS: Record<NonNullable<ListSeriesRequest['sortBy']>, string> = {
  name: titleOrderSql('series'),
  lastModified: 'series.last_modified',
  rating: 'series.rating',
  year: 'series.year'
}
const NAME_ORDER = 'series.name COLLATE NOCASE'

function sortColumn(sortBy: ListSeriesRequest['sortBy'], listing: Listing): string {
  const key = sortBy ?? 'name'
  if (!Object.hasOwn(SORT_COLUMNS, key) || (key === 'name' && listing === 'copies')) {
    return NAME_ORDER
  }
  return SORT_COLUMNS[key]
}

/**
 * Between two titles the sort does not tell apart: a fixed order, so that two pages never
 * show the same card.
 */
const SAME_PLACE = 'series.name COLLATE NOCASE, series.source_id, series.series_id'

export function listSeries(
  req: ListSeriesRequest,
  sourceIds?: readonly string[],
  listing: Listing = 'titles'
): Page<SeriesStream> {
  const page = Math.max(1, req.page)
  const pageSize = Math.min(200, Math.max(1, req.pageSize))
  const ids = normalizeSourceIds(sourceIds)
  if (ids.length === 0) return { items: [], page, pageSize, total: 0 }
  const offset = (page - 1) * pageSize
  const sortCol = sortColumn(req.sortBy, listing)
  const dir = req.sortDir === 'desc' ? 'DESC' : 'ASC'

  const clauses = [sourceInClause('source_id', ids)]
  const params: (string | number)[] = [...ids]
  if (req.categoryId) {
    clauses.push('category_id = ?')
    params.push(req.categoryId)
  }
  const lang = langClause(req.lang, 'lang_audio', 'lang_subfr')
  if (lang.sql) {
    clauses.push(lang.sql)
    params.push(...lang.params)
  }
  const where = `WHERE ${clauses.join(' AND ')}`

  const order = `${sortCol} ${dir}`
  const { items, total } =
    listing === 'copies'
      ? copiesPage(where, params, order, [], offset, pageSize)
      : titlesPage(where, params, ids, `${order}, ${SAME_PLACE}`, [], offset, pageSize)

  return { items, page, pageSize, total }
}

export function searchSeries(
  req: SearchSeriesRequest,
  sourceIds?: readonly string[],
  listing: Listing = 'titles'
): Page<SeriesStream> {
  const page = Math.max(1, req.page)
  const pageSize = Math.min(200, Math.max(1, req.pageSize))
  const ids = normalizeSourceIds(sourceIds)
  if (ids.length === 0) return { items: [], page, pageSize, total: 0 }
  const offset = (page - 1) * pageSize
  // Accent-insensitive, words in any order (see searchText.ts).
  const match = nameSearch('name', req.query)
  if (!match) return { items: [], page, pageSize, total: 0 }
  const sortCol = sortColumn(req.sortBy, listing)
  const dir = req.sortDir === 'desc' ? 'DESC' : 'ASC'

  const lang = langClause(req.lang, 'lang_audio', 'lang_subfr')
  const catClause =
    (req.categoryId ? 'AND category_id = ? ' : '') + (lang.sql ? `AND ${lang.sql}` : '')
  const srcClause = sourceInClause('source_id', ids)
  const baseParams: (string | number)[] = [...ids, ...match.params]
  if (req.categoryId) baseParams.push(req.categoryId)
  baseParams.push(...lang.params)

  const rel = nameRelevanceOrder('series.name', req.query)
  const orderClause = rel ? `${rel.expr}, ${sortCol} ${dir}` : `${sortCol} ${dir}`
  const where = `WHERE ${srcClause} AND ${match.clause} ${catClause}`
  const relParams = rel?.params ?? []
  // A title is found by any of its copies; the card is the best copy among those found.
  const { items, total } =
    listing === 'copies'
      ? copiesPage(where, baseParams, orderClause, relParams, offset, pageSize)
      : titlesPage(
          where,
          baseParams,
          ids,
          `${orderClause}, ${SAME_PLACE}`,
          relParams,
          offset,
          pageSize
        )

  return { items, page, pageSize, total }
}

export function getSeries(seriesId: number, sourceId = DEFAULT_SOURCE_ID): SeriesStream | null {
  const row = getDb()
    .prepare('SELECT * FROM series WHERE source_id = ? AND series_id = ?')
    .get(sourceId, seriesId) as SeriesRow | undefined
  return row ? mapSeries(row) : null
}

/**
 * The copies of a series' title among the sources shown, the best first: what its page
 * offers under « Version ». The series itself is always one of them.
 */
export function listVersions(
  seriesId: number,
  sourceId = DEFAULT_SOURCE_ID,
  sourceIds?: readonly string[]
): SeriesStream[] {
  const shown = normalizeSourceIds(sourceIds)
  const ids = shown.length > 0 ? shown : [sourceId]
  const main = currentSourceOrder()[0] ?? DEFAULT_SOURCE_ID
  const rows = getDb()
    .prepare(
      `SELECT series.*, ${copiesSql('series', 'series', ids.length)} AS copies
       FROM series
       ${versionsOfSql('series', 'series', ids.length)}`
    )
    .all(...ids, sourceId, seriesId, ...ids, sourceId, seriesId, main) as SeriesRow[]
  return rows.map(mapSeries)
}

// --- info cache ---

export function cacheSeriesInfo(info: SeriesInfo, sourceId = DEFAULT_SOURCE_ID): void {
  const sid = info.sourceId ?? sourceId
  getDb()
    .prepare(
      `INSERT INTO series_info_cache (source_id, series_id, info_json, fetched_at)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(source_id, series_id) DO UPDATE SET
         info_json = excluded.info_json, fetched_at = excluded.fetched_at`
    )
    .run(sid, info.seriesId, JSON.stringify({ ...info, sourceId: sid }), Date.now())
}

export function getCachedSeriesInfo(
  seriesId: number,
  maxAgeMs?: number,
  sourceId = DEFAULT_SOURCE_ID
): SeriesInfo | null {
  const row = getDb()
    .prepare(
      'SELECT info_json, fetched_at FROM series_info_cache WHERE source_id = ? AND series_id = ?'
    )
    .get(sourceId, seriesId) as { info_json: string; fetched_at: number } | undefined
  if (!row) return null
  if (maxAgeMs !== undefined && Date.now() - row.fetched_at > maxAgeMs) return null
  try {
    const parsed = JSON.parse(row.info_json) as SeriesInfo
    return { ...parsed, sourceId }
  } catch {
    return null
  }
}

/**
 * The series an episode belongs to, found through the cached series info (the
 * provider has no episode → series lookup). Null when that series page was never
 * opened on this machine, or the series left the catalogue.
 */
export function findSeriesByEpisode(
  episodeId: number,
  sourceId = DEFAULT_SOURCE_ID
): SeriesStream | null {
  const rows = getDb()
    .prepare(
      `SELECT c.series_id, c.info_json FROM series_info_cache c
       JOIN series s ON s.source_id = c.source_id AND s.series_id = c.series_id
       WHERE c.source_id = ? AND c.info_json LIKE ?`
    )
    .all(sourceId, `%"episodeId":${Math.trunc(episodeId)}%`) as {
    series_id: number
    info_json: string
  }[]
  for (const row of rows) {
    try {
      const info = JSON.parse(row.info_json) as SeriesInfo
      if (info.seasons.some((season) => season.episodes.some((e) => e.episodeId === episodeId))) {
        return getSeries(row.series_id, sourceId)
      }
    } catch {
      // Corrupt cache row: ignore it.
    }
  }
  return null
}

export function seriesCounts(sourceIds?: readonly string[]): { categories: number; series: number } {
  const db = getDb()
  const ids = normalizeSourceIds(sourceIds)
  if (ids.length === 0) return { categories: 0, series: 0 }
  const clause = sourceInClause('source_id', ids)
  return {
    categories: (
      db.prepare(`SELECT COUNT(*) AS n FROM series_categories WHERE ${clause}`).get(...ids) as {
        n: number
      }
    ).n,
    series: (
      db.prepare(`SELECT COUNT(*) AS n FROM series WHERE ${clause}`).get(...ids) as { n: number }
    ).n
  }
}

/** Every series (id, name, cover), to recognise a series name read in a file name. */
export function listSeriesNames(sourceIds?: readonly string[]): {
  seriesId: number
  name: string
  cover: string | null
  sourceId?: string
}[] {
  const db = getDb()
  if (sourceIds && sourceIds.length > 0) {
    const ids = normalizeSourceIds(sourceIds)
    return db
      .prepare(
        `SELECT series_id AS seriesId, name, cover, source_id AS sourceId
         FROM series WHERE ${sourceInClause('source_id', ids)}`
      )
      .all(...ids) as ReturnType<typeof listSeriesNames>
  }
  return db
    .prepare('SELECT series_id AS seriesId, name, cover, source_id AS sourceId FROM series')
    .all() as ReturnType<typeof listSeriesNames>
}

/** Clear cached series categories, series and detail cache for a single source (or all if omitted). */
export function clearAll(sourceId?: string): void {
  const db = getDb()
  db.transaction(() => {
    if (sourceId) {
      db.prepare('DELETE FROM series_info_cache WHERE source_id = ?').run(sourceId)
      db.prepare('DELETE FROM series WHERE source_id = ?').run(sourceId)
      db.prepare('DELETE FROM series_categories WHERE source_id = ?').run(sourceId)
    } else {
      db.prepare('DELETE FROM series_info_cache').run()
      db.prepare('DELETE FROM series').run()
      db.prepare('DELETE FROM series_categories').run()
    }
  })()
  catalogueWritten('series')
}
