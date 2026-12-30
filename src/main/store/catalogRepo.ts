/**
 * Typed repository for the cached catalogue:
 * vod_categories, vod_streams, vod_info_cache.
 * xtream-api-specialist calls upsert* after fetching from the provider;
 * the renderer reads via list/search through the IPC handlers.
 */

import { DEFAULT_SOURCE_ID } from '@shared/index'
import type {
  LangFilter,
  ListStreamsRequest,
  MediaTracks,
  Page,
  SearchRequest,
  VodCategory,
  VideoInfo,
  VodInfo,
  VodStream
} from '@shared/index'
import { LANG_TAGS_VERSION, languageTagsFor, languagesFromTracks } from '@shared/languages'
import { getDb } from './db'
import { nameRelevanceOrder, nameSearch } from './searchText'
import { langClause } from './langFilter'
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
  stream_count?: number
}

interface StreamRow {
  source_id: string
  stream_id: number
  name: string
  stream_icon: string | null
  rating: number | null
  container_extension: string
  category_id: string | null
  year: number | null
  added_at: number | null
  downloaded?: number
  file_size?: number | null
  file_duration?: number | null
  file_width?: number | null
  file_height?: number | null
  file_codec?: string | null
  lang_audio?: string | null
  lang_subfr?: number | null
  lang_probed?: number | null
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

function mapCategory(r: CategoryRow): VodCategory {
  return {
    sourceId: r.source_id,
    categoryId: r.category_id,
    categoryName: r.category_name,
    parentId: r.parent_id,
    streamCount: r.stream_count
  }
}

function mapStream(r: StreamRow): VodStream {
  return {
    sourceId: r.source_id,
    streamId: r.stream_id,
    name: r.name,
    streamIcon: r.stream_icon,
    rating: r.rating,
    containerExtension: r.container_extension,
    categoryId: r.category_id ?? '',
    year: r.year,
    addedAt: r.added_at,
    downloaded: r.downloaded ? Boolean(r.downloaded) : false,
    fileSizeBytes: r.file_size ?? null,
    fileDurationSecs: r.file_duration ?? null,
    fileVideo:
      r.file_width && r.file_height && r.file_codec
        ? { width: r.file_width, height: r.file_height, codec: r.file_codec }
        : null,
    // lang_* already hold the tracks read by « Analyser » when there are some
    // (lang_probed = 1), else the provider tags.
    langAudio: (r.lang_audio ?? null) as VodStream['langAudio'],
    subFr: Boolean(r.lang_subfr),
    langProbed: r.lang_probed === 1,
    tmdbId: r.tmdb_id ?? null,
    groupKey: r.group_key ?? '',
    displayName: r.display_name ?? '',
    versionLabel: r.version_label ?? '',
    ...(r.copies === undefined ? {} : { versionCount: r.copies })
  }
}

/** Columns read with every listed movie (`s` = vod_streams, `fc` = vod_file_check). */
const streamSelect = (extra = '', from = 'FROM vod_streams s'): string => `SELECT s.*,${extra}
              EXISTS(SELECT 1 FROM download_history h
                     WHERE h.source_id = s.source_id AND h.stream_id = s.stream_id
                       AND h.kind = 'movie' AND h.status = 'completed') AS downloaded,
              fc.size_bytes AS file_size, fc.duration_secs AS file_duration,
              fc.width AS file_width, fc.height AS file_height, fc.video_codec AS file_codec
       ${from}
       LEFT JOIN vod_file_check fc ON fc.source_id = s.source_id AND fc.stream_id = s.stream_id`
const STREAM_SELECT = streamSelect()

/**
 * One card per title: the listed films are the best copy of each title among the rows
 * `where` keeps (see versionsRepo.bestCopiesSql), each with the number of copies its title
 * has in the sources listed, in the order `order` gives.
 */
function titlesPage(
  where: string,
  whereParams: readonly (string | number)[],
  ids: readonly string[],
  order: string,
  orderParams: readonly (string | number)[],
  offset: number,
  pageSize: number
): { items: VodStream[]; total: number } {
  const db = getDb()
  const main = currentSourceOrder()[0] ?? DEFAULT_SOURCE_ID
  const best = bestCopies(
    db,
    'vod_streams',
    bestCopiesSql('vod_streams', 'vod_streams s', 's.', where),
    [main, ...whereParams],
    's',
    order,
    orderParams
  )
  const rows = db
    .prepare(
      // The places of the page first (CROSS JOIN fixes that order), then the row of each.
      `${streamSelect(
        '',
        `FROM temp.${best.name} b
         CROSS JOIN vod_streams s ON s.source_id = b.source_id AND s.stream_id = b.id`
      )}
       WHERE b.place > ? AND b.place <= ?
       ORDER BY b.place`
    )
    .all(offset, offset + pageSize) as StreamRow[]
  const titles = rows.map((r) => r.group_key ?? '')
  const copies = copiesByTitle(db, 'vod_streams', titles, ids)
  const items = rows.map((r) => {
    const all = copies.get(r.group_key ?? '') ?? []
    const card = { ...mapStream(r), versionCount: Math.max(1, all.length) }
    return all.length > 1 ? { ...card, copies: all } : card
  })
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
): { items: VodStream[]; total: number } {
  const db = getDb()
  const { n } = db.prepare(`SELECT COUNT(*) AS n FROM vod_streams s ${where}`).get(...params) as {
    n: number
  }
  const rows = db
    .prepare(`${STREAM_SELECT} ${where} ORDER BY ${order} LIMIT ? OFFSET ?`)
    .all(...params, ...orderParams, pageSize, offset) as StreamRow[]
  return { items: rows.map(mapStream), total: n }
}

/**
 * Langue / Sous-titres filter on the bare indexed columns (idx_vod_streams_lang):
 * no COALESCE over vod_file_check, so 30k movies stay an index lookup.
 */
function langWhere(filter: LangFilter | null | undefined): { sql: string; params: string[] } {
  return langClause(filter, 's.lang_audio', 's.lang_subfr')
}

// --- categories ---

export function upsertCategories(
  categories: VodCategory[],
  sourceId = DEFAULT_SOURCE_ID
): void {
  const db = getDb()
  const now = Date.now()
  const stmt = db.prepare(
    `INSERT INTO vod_categories (source_id, category_id, category_name, parent_id, updated_at)
     VALUES (@sourceId, @categoryId, @categoryName, @parentId, @now)
     ON CONFLICT(source_id, category_id) DO UPDATE SET
       category_name = excluded.category_name,
       parent_id     = excluded.parent_id,
       updated_at    = excluded.updated_at`
  )
  const tx = db.transaction((items: VodCategory[]) => {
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

export function listCategories(sourceIds?: readonly string[]): VodCategory[] {
  const ids = normalizeSourceIds(sourceIds)
  if (ids.length === 0) return []
  const rows = getDb()
    .prepare(
      `SELECT c.source_id, c.category_id, c.category_name, c.parent_id,
              (SELECT COUNT(*) FROM vod_streams s
               WHERE s.source_id = c.source_id AND s.category_id = c.category_id) AS stream_count
       FROM vod_categories c
       WHERE ${sourceInClause('c.source_id', ids)}
       ORDER BY c.category_name COLLATE NOCASE`
    )
    .all(...ids) as CategoryRow[]
  return rows.map(mapCategory)
}

// --- streams ---

export function upsertStreams(streams: VodStream[], sourceId = DEFAULT_SOURCE_ID): void {
  const db = getDb()
  const now = Date.now()
  const stmt = db.prepare(
    `INSERT INTO vod_streams
       (source_id, stream_id, name, stream_icon, rating, container_extension, category_id, year, added_at, updated_at,
        lang_audio, lang_subfr, lang_v, tmdb_id)
     VALUES
       (@sourceId, @streamId, @name, @streamIcon, @rating, @containerExtension, @categoryId, @year, @addedAt, @now,
        @langAudio, @langSubFr, @langV, @tmdbId)
     ON CONFLICT(source_id, stream_id) DO UPDATE SET
       -- Languages read from the file (« Analyser ») win over the provider tags.
       lang_audio          = CASE WHEN vod_streams.lang_probed = 1
                                  THEN vod_streams.lang_audio ELSE excluded.lang_audio END,
       lang_subfr          = CASE WHEN vod_streams.lang_probed = 1
                                  THEN vod_streams.lang_subfr ELSE excluded.lang_subfr END,
       lang_v              = excluded.lang_v,
       tmdb_id             = excluded.tmdb_id,
       name                = excluded.name,
       stream_icon         = excluded.stream_icon,
       rating              = excluded.rating,
       container_extension = excluded.container_extension,
       category_id         = excluded.category_id,
       year                = excluded.year,
       added_at            = excluded.added_at,
       updated_at          = excluded.updated_at,
       ${regroupedSql('vod_streams')}`
  )
  const tx = db.transaction((items: VodStream[]) => {
    // Category names per source: FK check (unknown category → NULL) and the
    // language tags of the category ("FILMS VOSTFR").
    const catNamesBySource = new Map<string, Map<string, string>>()
    const getCatNames = (sid: string): Map<string, string> => {
      let names = catNamesBySource.get(sid)
      if (!names) {
        const rows = db
          .prepare('SELECT category_id, category_name FROM vod_categories WHERE source_id = ?')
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
        streamId: s.streamId,
        name: s.name,
        streamIcon: s.streamIcon,
        rating: s.rating,
        containerExtension: s.containerExtension,
        categoryId: catId,
        year: s.year,
        addedAt: s.addedAt,
        tmdbId: s.tmdbId ?? null,
        now
      })
    }
  })
  tx(streams)
  catalogueWritten('vod_streams')
  regroup(getDb, 'vod_streams')
}

const SORT_COLUMNS: Record<NonNullable<ListStreamsRequest['sortBy']>, string> = {
  name: titleOrderSql('s'),
  addedAt: 's.added_at',
  rating: 's.rating',
  year: 's.year'
}
const NAME_ORDER = 's.name COLLATE NOCASE'

/** `titles`: one card per title. `copies`: every copy, for screens without a version picker. */
export type Listing = 'titles' | 'copies'

function sortColumn(sortBy: ListStreamsRequest['sortBy'], listing: Listing): string {
  const key = sortBy ?? 'name'
  if (!Object.hasOwn(SORT_COLUMNS, key) || (key === 'name' && listing === 'copies')) {
    return NAME_ORDER
  }
  return SORT_COLUMNS[key]
}

/**
 * Between two titles the sort does not tell apart ("Dune" of 1984 and of 2021 by name): a
 * fixed order, so that two pages never show the same card.
 */
const SAME_PLACE = 's.name COLLATE NOCASE, s.source_id, s.stream_id'

export function listStreams(
  req: ListStreamsRequest,
  sourceIds?: readonly string[],
  listing: Listing = 'titles'
): Page<VodStream> {
  const page = Math.max(1, req.page)
  const pageSize = Math.min(200, Math.max(1, req.pageSize))
  const ids = normalizeSourceIds(sourceIds)
  if (ids.length === 0) return { items: [], page, pageSize, total: 0 }
  const offset = (page - 1) * pageSize
  const sortCol = sortColumn(req.sortBy, listing)
  const dir = req.sortDir === 'desc' ? 'DESC' : 'ASC'

  const clauses = [sourceInClause('s.source_id', ids)]
  const params: (string | number)[] = [...ids]
  if (req.categoryId) {
    clauses.push('s.category_id = ?')
    params.push(req.categoryId)
  }
  const lang = langWhere(req.lang)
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

/** One catalogue movie by id (with its file-check data), or null if not cached. */
export function getStream(streamId: number, sourceId = DEFAULT_SOURCE_ID): VodStream | null {
  const row = getDb()
    .prepare(
      `${STREAM_SELECT}
       WHERE s.source_id = ? AND s.stream_id = ?`
    )
    .get(sourceId, streamId) as StreamRow | undefined
  return row ? mapStream(row) : null
}

/**
 * The copies of a film's title among the sources shown, the best first: what its page
 * offers under « Version ». The film itself is always one of them.
 */
export function listVersions(
  streamId: number,
  sourceId = DEFAULT_SOURCE_ID,
  sourceIds?: readonly string[]
): VodStream[] {
  const shown = normalizeSourceIds(sourceIds)
  const ids = shown.length > 0 ? shown : [sourceId]
  const main = currentSourceOrder()[0] ?? DEFAULT_SOURCE_ID
  const rows = getDb()
    .prepare(
      `${streamSelect(` ${copiesSql('vod_streams', 's', ids.length)} AS copies,`)}
       ${versionsOfSql('vod_streams', 's', ids.length)}`
    )
    .all(...ids, sourceId, streamId, ...ids, sourceId, streamId, main) as StreamRow[]
  return rows.map(mapStream)
}

export function searchStreams(
  req: SearchRequest,
  sourceIds?: readonly string[],
  listing: Listing = 'titles'
): Page<VodStream> {
  const page = Math.max(1, req.page)
  const pageSize = Math.min(200, Math.max(1, req.pageSize))
  const ids = normalizeSourceIds(sourceIds)
  if (ids.length === 0) return { items: [], page, pageSize, total: 0 }
  const offset = (page - 1) * pageSize
  // Accent-insensitive, words in any order (see searchText.ts).
  const match = nameSearch('s.name', req.query)
  if (!match) return { items: [], page, pageSize, total: 0 }
  const sortCol = sortColumn(req.sortBy, listing)
  const dir = req.sortDir === 'desc' ? 'DESC' : 'ASC'

  const catClause = req.categoryId ? 'AND s.category_id = ?' : ''
  const srcClause = sourceInClause('s.source_id', ids)
  const baseParams: (string | number)[] = [...ids, ...match.params]
  if (req.categoryId) baseParams.push(req.categoryId)
  const lang = langWhere(req.lang)
  const langSql = lang.sql ? `AND ${lang.sql}` : ''
  baseParams.push(...lang.params)

  const rel = nameRelevanceOrder('s.name', req.query)
  const orderClause = rel ? `${rel.expr}, ${sortCol} ${dir}` : `${sortCol} ${dir}`
  const where = `WHERE ${srcClause} AND ${match.clause} ${catClause} ${langSql}`
  const relParams = rel?.params ?? []
  // A title is found by any of its copies ("Arrival" finds « Premier Contact »'s English
  // copy); the card is the best copy among those found.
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

// --- info cache ---

export function cacheVodInfo(info: VodInfo, sourceId = DEFAULT_SOURCE_ID): void {
  const sid = info.sourceId ?? sourceId
  getDb()
    .prepare(
      `INSERT INTO vod_info_cache (source_id, stream_id, info_json, fetched_at)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(source_id, stream_id) DO UPDATE SET
         info_json = excluded.info_json, fetched_at = excluded.fetched_at`
    )
    .run(sid, info.streamId, JSON.stringify({ ...info, sourceId: sid }), Date.now())
}

/** Returns cached VodInfo if present and fresher than maxAgeMs (if provided). */
export function getCachedVodInfo(
  streamId: number,
  maxAgeMs?: number,
  sourceId = DEFAULT_SOURCE_ID
): VodInfo | null {
  const row = getDb()
    .prepare('SELECT info_json, fetched_at FROM vod_info_cache WHERE source_id = ? AND stream_id = ?')
    .get(sourceId, streamId) as { info_json: string; fetched_at: number } | undefined
  if (!row) return null
  if (maxAgeMs !== undefined && Date.now() - row.fetched_at > maxAgeMs) return null
  try {
    const parsed = JSON.parse(row.info_json) as VodInfo
    return { ...parsed, sourceId }
  } catch {
    return null
  }
}

// --- file checks (quality) ---

export interface FileCheckRow {
  sizeBytes: number
  durationSecs: number | null
  checkedAt: number
  video: VideoInfo | null
  tracks: MediaTracks | null
}

function parseTracks(json: string | null): MediaTracks | null {
  if (!json) return null
  try {
    const t = JSON.parse(json) as MediaTracks
    return Array.isArray(t.audio) && Array.isArray(t.subtitles) ? t : null
  } catch {
    return null
  }
}

export function getFileCheck(streamId: number, sourceId = DEFAULT_SOURCE_ID): FileCheckRow | null {
  const r = getDb()
    .prepare(
      `SELECT size_bytes, duration_secs, checked_at, width, height, video_codec, tracks_json
       FROM vod_file_check WHERE source_id = ? AND stream_id = ?`
    )
    .get(sourceId, streamId) as
    | {
        size_bytes: number
        duration_secs: number | null
        checked_at: number
        width: number | null
        height: number | null
        video_codec: string | null
        tracks_json: string | null
      }
    | undefined
  if (!r) return null
  return {
    sizeBytes: r.size_bytes,
    durationSecs: r.duration_secs,
    checkedAt: r.checked_at,
    video:
      r.width && r.height && r.video_codec ? { width: r.width, height: r.height, codec: r.video_codec } : null,
    tracks: parseTracks(r.tracks_json)
  }
}

/**
 * Store the audio / subtitle tracks read from the file ("Analyser") and the
 * language they imply, which then wins over the tags (badge and filter): it is
 * copied onto the movie row (lang_probed = 1) so the filter stays indexed.
 */
export function saveFileTracks(
  streamId: number,
  tracks: MediaTracks,
  sourceId = DEFAULT_SOURCE_ID
): void {
  const langs = languagesFromTracks(tracks)
  const subFr = langs.subFr == null ? null : langs.subFr ? 1 : 0
  const db = getDb()
  db.transaction(() => {
    db.prepare(
      `UPDATE vod_file_check SET tracks_json = ?, probe_audio = ?, probe_subfr = ?
       WHERE source_id = ? AND stream_id = ?`
    ).run(JSON.stringify(tracks), langs.audio, subFr, sourceId, streamId)
    if (langs.audio == null && subFr == null) return
    db.prepare(
      `UPDATE vod_streams SET
         lang_audio  = COALESCE(?, lang_audio),
         lang_subfr  = COALESCE(?, lang_subfr),
         lang_probed = 1
       WHERE source_id = ? AND stream_id = ?`
    ).run(langs.audio, subFr, sourceId, streamId)
  })()
  // A list filtered by language may gain or lose this film.
  catalogueWritten('vod_streams')
}

/** Store the real resolution/codec read from the file ("Analyser"). */
export function saveFileVideo(
  streamId: number,
  video: VideoInfo,
  sourceId = DEFAULT_SOURCE_ID
): void {
  getDb()
    .prepare(
      'UPDATE vod_file_check SET width = ?, height = ?, video_codec = ? WHERE source_id = ? AND stream_id = ?'
    )
    .run(video.width, video.height, video.codec, sourceId, streamId)
}

export function saveFileCheck(
  streamId: number,
  row: Omit<FileCheckRow, 'video' | 'tracks'>,
  sourceId = DEFAULT_SOURCE_ID
): void {
  getDb()
    .prepare(
      `INSERT INTO vod_file_check (source_id, stream_id, size_bytes, duration_secs, checked_at)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(source_id, stream_id) DO UPDATE SET size_bytes = excluded.size_bytes,
         duration_secs = excluded.duration_secs, checked_at = excluded.checked_at`
    )
    .run(sourceId, streamId, row.sizeBytes, row.durationSecs, row.checkedAt)
}

/** Counts for refresh reporting. */
export function catalogCounts(sourceIds?: readonly string[]): { categories: number; streams: number } {
  const db = getDb()
  const ids = normalizeSourceIds(sourceIds)
  if (ids.length === 0) return { categories: 0, streams: 0 }
  const clause = sourceInClause('source_id', ids)
  return {
    categories: (
      db.prepare(`SELECT COUNT(*) AS n FROM vod_categories WHERE ${clause}`).get(...ids) as {
        n: number
      }
    ).n,
    streams: (
      db.prepare(`SELECT COUNT(*) AS n FROM vod_streams WHERE ${clause}`).get(...ids) as {
        n: number
      }
    ).n
  }
}

/** Every movie as a match candidate for the Bibliothèque scan (id, name, year, poster). */
export function listMovieCandidates(sourceIds?: readonly string[]): {
  streamId: number
  name: string
  year: number | null
  image: string | null
  sourceId?: string
}[] {
  const db = getDb()
  if (sourceIds && sourceIds.length > 0) {
    const ids = normalizeSourceIds(sourceIds)
    return db
      .prepare(
        `SELECT stream_id AS streamId, name, year, stream_icon AS image, source_id AS sourceId
         FROM vod_streams WHERE ${sourceInClause('source_id', ids)}`
      )
      .all(...ids) as ReturnType<typeof listMovieCandidates>
  }
  return db
    .prepare('SELECT stream_id AS streamId, name, year, stream_icon AS image, source_id AS sourceId FROM vod_streams')
    .all() as ReturnType<typeof listMovieCandidates>
}

/** Clear cached VOD categories, streams and detail cache for a single source (or all if omitted). */
export function clearAll(sourceId?: string): void {
  const db = getDb()
  db.transaction(() => {
    if (sourceId) {
      db.prepare('DELETE FROM vod_info_cache WHERE source_id = ?').run(sourceId)
      db.prepare('DELETE FROM vod_file_check WHERE source_id = ?').run(sourceId)
      db.prepare('DELETE FROM vod_streams WHERE source_id = ?').run(sourceId)
      db.prepare('DELETE FROM vod_categories WHERE source_id = ?').run(sourceId)
    } else {
      db.prepare('DELETE FROM vod_info_cache').run()
      db.prepare('DELETE FROM vod_file_check').run()
      db.prepare('DELETE FROM vod_streams').run()
      db.prepare('DELETE FROM vod_categories').run()
    }
  })()
  catalogueWritten('vod_streams')
}
