/**
 * Typed repository for the cached live catalogue: live_categories, live_streams.
 * Mirrors catalogRepo/seriesRepo. The EPG is volatile and never persisted here.
 */

import { DEFAULT_SOURCE_ID, wrapNeighbors } from '@shared/index'
import type {
  ChannelNeighbors,
  ListLiveRequest,
  LiveCategory,
  LiveStream,
  Page,
  SearchLiveRequest
} from '@shared/index'
import { getDb } from './db'
import { nameRelevanceOrder, nameSearch } from './searchText'

interface CategoryRow {
  source_id: string
  category_id: string
  category_name: string
  parent_id: number
  channel_count?: number
}

export interface ChannelRow {
  source_id: string
  stream_id: number
  name: string
  icon: string | null
  number: number | null
  epg_channel_id: string | null
  category_id: string | null
  has_archive: number
}

function normalizeSourceIds(sourceIds?: readonly string[]): string[] {
  if (!sourceIds) return [DEFAULT_SOURCE_ID]
  return [...new Set(sourceIds.filter(Boolean))]
}

function sourceInClause(col: string, sourceIds: readonly string[]): string {
  return `${col} IN (${sourceIds.map(() => '?').join(', ')})`
}

function mapCategory(r: CategoryRow): LiveCategory {
  return {
    sourceId: r.source_id,
    categoryId: r.category_id,
    categoryName: r.category_name,
    parentId: r.parent_id,
    channelCount: r.channel_count
  }
}

export function mapChannel(r: ChannelRow): LiveStream {
  return {
    sourceId: r.source_id,
    streamId: r.stream_id,
    name: r.name,
    icon: r.icon,
    number: r.number,
    epgChannelId: r.epg_channel_id,
    categoryId: r.category_id ?? '',
    hasArchive: Boolean(r.has_archive)
  }
}

// --- categories ---

export function upsertCategories(categories: LiveCategory[], sourceId = DEFAULT_SOURCE_ID): void {
  const db = getDb()
  const now = Date.now()
  const stmt = db.prepare(
    `INSERT INTO live_categories (source_id, category_id, category_name, parent_id, updated_at)
     VALUES (@sourceId, @categoryId, @categoryName, @parentId, @now)
     ON CONFLICT(source_id, category_id) DO UPDATE SET
       category_name = excluded.category_name,
       parent_id     = excluded.parent_id,
       updated_at    = excluded.updated_at`
  )
  const tx = db.transaction((items: LiveCategory[]) => {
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

export function listCategories(sourceIds?: readonly string[]): LiveCategory[] {
  const ids = normalizeSourceIds(sourceIds)
  if (ids.length === 0) return []
  const rows = getDb()
    .prepare(
      `SELECT c.source_id, c.category_id, c.category_name, c.parent_id,
              (SELECT COUNT(*) FROM live_streams s
               WHERE s.source_id = c.source_id AND s.category_id = c.category_id) AS channel_count
       FROM live_categories c
       WHERE ${sourceInClause('c.source_id', ids)}
       ORDER BY c.category_name COLLATE NOCASE`
    )
    .all(...ids) as CategoryRow[]
  return rows.map(mapCategory)
}

// --- channels ---

let channelsListener: (() => void) | null = null

/**
 * Called after a provider's channels were written, whoever asked for them: the favourite
 * channels received from the household before them can go in. One listener; null removes it.
 */
export function onChannelsWritten(fn: (() => void) | null): void {
  channelsListener = fn
}

export function upsertChannels(channels: LiveStream[], sourceId = DEFAULT_SOURCE_ID): void {
  const db = getDb()
  const now = Date.now()
  const stmt = db.prepare(
    `INSERT INTO live_streams
       (source_id, stream_id, name, icon, number, epg_channel_id, category_id, has_archive, updated_at)
     VALUES
       (@sourceId, @streamId, @name, @icon, @number, @epgChannelId, @categoryId, @hasArchive, @now)
     ON CONFLICT(source_id, stream_id) DO UPDATE SET
       name           = excluded.name,
       icon           = excluded.icon,
       number         = excluded.number,
       epg_channel_id = excluded.epg_channel_id,
       category_id    = excluded.category_id,
       has_archive    = excluded.has_archive,
       updated_at     = excluded.updated_at`
  )
  const tx = db.transaction((items: LiveStream[]) => {
    const knownCatsBySource = new Map<string, Set<string>>()
    const getKnownCats = (sid: string): Set<string> => {
      let set = knownCatsBySource.get(sid)
      if (!set) {
        const rows = db
          .prepare('SELECT category_id FROM live_categories WHERE source_id = ?')
          .all(sid) as { category_id: string }[]
        set = new Set(rows.map((r) => r.category_id))
        knownCatsBySource.set(sid, set)
      }
      return set
    }
    for (const s of items) {
      const sid = s.sourceId ?? sourceId
      const catId = s.categoryId && getKnownCats(sid).has(s.categoryId) ? s.categoryId : null
      stmt.run({
        sourceId: sid,
        streamId: s.streamId,
        name: s.name,
        icon: s.icon,
        number: s.number,
        epgChannelId: s.epgChannelId,
        categoryId: catId,
        hasArchive: s.hasArchive ? 1 : 0,
        now
      })
    }
  })
  tx(channels)
  channelsListener?.()
}

const SORT_COLUMNS: Record<NonNullable<ListLiveRequest['sortBy']>, string> = {
  // Channels without a number sort last when ordering by number.
  number: 'number IS NULL, number',
  name: 'name COLLATE NOCASE'
}

export function listChannels(
  req: ListLiveRequest,
  sourceIds?: readonly string[]
): Page<LiveStream> {
  const db = getDb()
  const page = Math.max(1, req.page)
  const pageSize = Math.min(500, Math.max(1, req.pageSize))
  const ids = normalizeSourceIds(sourceIds)
  if (ids.length === 0) return { items: [], page, pageSize, total: 0 }
  const offset = (page - 1) * pageSize
  const sortKey = req.sortBy ?? 'number'
  const sortCol = Object.hasOwn(SORT_COLUMNS, sortKey) ? SORT_COLUMNS[sortKey] : SORT_COLUMNS.number
  const dir = req.sortDir === 'desc' ? 'DESC' : 'ASC'

  const clauses = [sourceInClause('source_id', ids)]
  const params: (string | number)[] = [...ids]
  if (req.categoryId) {
    clauses.push('category_id = ?')
    params.push(req.categoryId)
  }
  const where = `WHERE ${clauses.join(' AND ')}`

  const total = (
    db.prepare(`SELECT COUNT(*) AS n FROM live_streams ${where}`).get(...params) as { n: number }
  ).n

  const rows = db
    .prepare(`SELECT * FROM live_streams ${where} ORDER BY ${sortCol} ${dir} LIMIT ? OFFSET ?`)
    .all(...params, pageSize, offset) as ChannelRow[]

  return { items: rows.map(mapChannel), page, pageSize, total }
}

export function searchChannels(
  req: SearchLiveRequest,
  sourceIds?: readonly string[]
): Page<LiveStream> {
  const db = getDb()
  const page = Math.max(1, req.page)
  const pageSize = Math.min(500, Math.max(1, req.pageSize))
  const ids = normalizeSourceIds(sourceIds)
  if (ids.length === 0) return { items: [], page, pageSize, total: 0 }
  const offset = (page - 1) * pageSize
  // Accent-insensitive, words in any order (see searchText.ts).
  const match = nameSearch('name', req.query)
  if (!match) return { items: [], page, pageSize, total: 0 }
  const sortKey = req.sortBy ?? 'name'
  const sortCol = Object.hasOwn(SORT_COLUMNS, sortKey) ? SORT_COLUMNS[sortKey] : SORT_COLUMNS.name
  const dir = req.sortDir === 'desc' ? 'DESC' : 'ASC'

  const catClause = req.categoryId ? 'AND category_id = ?' : ''
  const srcClause = sourceInClause('source_id', ids)
  const baseParams: (string | number)[] = [...ids, ...match.params]
  if (req.categoryId) baseParams.push(req.categoryId)

  const total = (
    db
      .prepare(
        `SELECT COUNT(*) AS n FROM live_streams WHERE ${srcClause} AND ${match.clause} ${catClause}`
      )
      .get(...baseParams) as { n: number }
  ).n

  const rel = nameRelevanceOrder('name', req.query)
  const orderClause = rel ? `${rel.expr}, ${sortCol} ${dir}` : `${sortCol} ${dir}`
  const rows = db
    .prepare(
      `SELECT * FROM live_streams
       WHERE ${srcClause} AND ${match.clause} ${catClause}
       ORDER BY ${orderClause}
       LIMIT ? OFFSET ?`
    )
    .all(...baseParams, ...(rel?.params ?? []), pageSize, offset) as ChannelRow[]

  return { items: rows.map(mapChannel), page, pageSize, total }
}

/**
 * The channels before / after `streamId` in its category (by channel number,
 * unnumbered last), wrapping around — what a remote's P+ / P− would do.
 */
export function channelNeighbors(
  streamId: number,
  sourceId = DEFAULT_SOURCE_ID
): ChannelNeighbors {
  const current = getChannel(streamId, sourceId)
  if (!current) return { previous: null, next: null }
  const rows = getDb()
    .prepare(
      `SELECT * FROM live_streams WHERE source_id = ? AND category_id = ?
       ORDER BY number IS NULL, number, name COLLATE NOCASE`
    )
    .all(sourceId, current.categoryId) as ChannelRow[]
  return wrapNeighbors(rows.map(mapChannel), (c) => c.streamId, streamId)
}

export function getChannel(streamId: number, sourceId = DEFAULT_SOURCE_ID): LiveStream | null {
  const row = getDb()
    .prepare('SELECT * FROM live_streams WHERE source_id = ? AND stream_id = ?')
    .get(sourceId, streamId) as ChannelRow | undefined
  return row ? mapChannel(row) : null
}

export function liveCounts(sourceIds?: readonly string[]): { categories: number; channels: number } {
  const db = getDb()
  const ids = normalizeSourceIds(sourceIds)
  if (ids.length === 0) return { categories: 0, channels: 0 }
  const clause = sourceInClause('source_id', ids)
  return {
    categories: (
      db.prepare(`SELECT COUNT(*) AS n FROM live_categories WHERE ${clause}`).get(...ids) as {
        n: number
      }
    ).n,
    channels: (
      db.prepare(`SELECT COUNT(*) AS n FROM live_streams WHERE ${clause}`).get(...ids) as {
        n: number
      }
    ).n
  }
}

/** Clear cached live categories and channels for a single source (or all if omitted). */
export function clearAll(sourceId?: string): void {
  const db = getDb()
  db.transaction(() => {
    if (sourceId) {
      db.prepare('DELETE FROM live_streams WHERE source_id = ?').run(sourceId)
      db.prepare('DELETE FROM live_categories WHERE source_id = ?').run(sourceId)
    } else {
      db.prepare('DELETE FROM live_streams').run()
      db.prepare('DELETE FROM live_categories').run()
    }
  })()
}
