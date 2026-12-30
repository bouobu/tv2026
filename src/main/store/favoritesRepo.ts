/**
 * Typed repository for the `favorites` table (movies / series / live).
 *
 * A favorite stores a snapshot so it survives a catalogue purge. `available` is
 * derived live by checking whether the item still exists in the matching cache
 * table (vod_streams / series / live_streams) — that's the "offline" status.
 */

import { DEFAULT_SOURCE_ID } from '@shared/index'
import type { AddFavoriteRequest, FavoriteItem, FavoriteKind } from '@shared/index'
import { getDb } from './db'

interface FavRow {
  source_id: string
  kind: FavoriteKind
  item_id: number
  name: string
  image: string | null
  container_extension: string | null
  category_id: string | null
  added_at: number
  available: number
}

/** SQL expression telling whether a favorite row still exists in its cache. */
const AVAILABLE_EXPR = `
  CASE f.kind
    WHEN 'movie'  THEN EXISTS(SELECT 1 FROM vod_streams  v WHERE v.source_id = f.source_id AND v.stream_id = f.item_id)
    WHEN 'series' THEN EXISTS(SELECT 1 FROM series       s WHERE s.source_id = f.source_id AND s.series_id = f.item_id)
    WHEN 'live'   THEN EXISTS(SELECT 1 FROM live_streams l WHERE l.source_id = f.source_id AND l.stream_id = f.item_id)
    ELSE 0
  END`

function mapRow(r: FavRow): FavoriteItem {
  return {
    sourceId: r.source_id,
    kind: r.kind,
    itemId: r.item_id,
    name: r.name,
    image: r.image,
    containerExtension: r.container_extension,
    categoryId: r.category_id,
    addedAt: r.added_at,
    available: Boolean(r.available)
  }
}

let liveListener: (() => void) | null = null

/**
 * Called after a favourite channel was starred or un-starred here (on this PC, from the
 * phone or from a TV): the household is told shortly after. One listener; null removes it.
 * What the household sync writes itself (`liveFavouritesRepo.ts`) is not reported.
 */
export function onLiveFavouriteWritten(fn: (() => void) | null): void {
  liveListener = fn
}

let accounts: ((sourceId: string) => string | null) | null = null

/**
 * How a channel starred here learns which provider account it is of: the household
 * identity of the account its connection has now, or null (none, or it can't be read).
 * One lookup; null removes it.
 */
export function onLiveFavouriteAccount(fn: ((sourceId: string) => string | null) | null): void {
  accounts = fn
}

function accountOf(sourceId: string): string | null {
  try {
    return accounts?.(sourceId) ?? null
  } catch {
    // Not knowing the account never gets in the way of starring a channel.
    return null
  }
}

function written(kind: FavoriteKind): void {
  if (kind !== 'live') return
  try {
    liveListener?.()
  } catch {
    // Telling the household never gets in the way of saving.
  }
}

/** `addedAt`: when it was starred, if not now (on the TV, while the PC was off). */
export function addFavorite(f: AddFavoriteRequest & { addedAt?: number }): void {
  const sourceId = f.sourceId ?? DEFAULT_SOURCE_ID
  getDb()
    .prepare(
      `INSERT INTO favorites (source_id, kind, item_id, name, image, container_extension, category_id, added_at, hh_identity)
       VALUES (@sourceId, @kind, @itemId, @name, @image, @containerExtension, @categoryId, @addedAt, @identity)
       ON CONFLICT(source_id, kind, item_id) DO UPDATE SET
         name = excluded.name,
         image = excluded.image,
         container_extension = excluded.container_extension,
         category_id = excluded.category_id,
         -- Starred again on the provider this connection has now, over a channel of the one
         -- it had before: it is this provider's from here on, and not yet told as such.
         hh = CASE
           WHEN excluded.hh_identity IS NOT NULL AND favorites.hh_identity IS NOT NULL
                AND favorites.hh_identity <> excluded.hh_identity THEN NULL
           ELSE favorites.hh END,
         added_at = CASE
           WHEN excluded.hh_identity IS NOT NULL AND favorites.hh_identity IS NOT NULL
                AND favorites.hh_identity <> excluded.hh_identity THEN excluded.added_at
           ELSE favorites.added_at END,
         hh_identity = COALESCE(excluded.hh_identity, favorites.hh_identity)`
    )
    .run({
      identity: f.kind === 'live' ? accountOf(sourceId) : null,
      sourceId,
      kind: f.kind,
      itemId: f.itemId,
      name: f.name,
      image: f.image ?? null,
      containerExtension: f.containerExtension ?? null,
      categoryId: f.categoryId ?? null,
      addedAt: f.addedAt ?? Date.now()
    })
  written(f.kind)
}

export function removeFavorite(
  kind: FavoriteKind,
  itemId: number,
  sourceId = DEFAULT_SOURCE_ID
): void {
  getDb()
    .prepare('DELETE FROM favorites WHERE source_id = ? AND kind = ? AND item_id = ?')
    .run(sourceId, kind, itemId)
  written(kind)
}

export function isFavorite(
  kind: FavoriteKind,
  itemId: number,
  sourceId = DEFAULT_SOURCE_ID
): boolean {
  return Boolean(
    getDb()
      .prepare('SELECT 1 FROM favorites WHERE source_id = ? AND kind = ? AND item_id = ? LIMIT 1')
      .get(sourceId, kind, itemId)
  )
}

/** List favorites of a kind (newest first), each with its live `available` flag. */
export function listFavorites(kind: FavoriteKind, sourceIds?: readonly string[]): FavoriteItem[] {
  const db = getDb()
  if (sourceIds && sourceIds.length > 0) {
    const ids = [...new Set(sourceIds.filter(Boolean))]
    const clause = `f.source_id IN (${ids.map(() => '?').join(', ')})`
    const rows = db
      .prepare(
        `SELECT f.source_id, f.kind, f.item_id, f.name, f.image, f.container_extension, f.category_id, f.added_at,
                ${AVAILABLE_EXPR} AS available
         FROM favorites f
         WHERE f.kind = ? AND ${clause}
         ORDER BY f.added_at DESC`
      )
      .all(kind, ...ids) as FavRow[]
    return rows.map(mapRow)
  }
  const rows = db
    .prepare(
      `SELECT f.source_id, f.kind, f.item_id, f.name, f.image, f.container_extension, f.category_id, f.added_at,
              ${AVAILABLE_EXPR} AS available
       FROM favorites f
       WHERE f.kind = ?
       ORDER BY f.added_at DESC`
    )
    .all(kind) as FavRow[]
  return rows.map(mapRow)
}

/** Per-kind counts (for the sidebar "Favoris" badge). */
export function favoriteCount(kind: FavoriteKind): number {
  return (
    getDb().prepare('SELECT COUNT(*) AS n FROM favorites WHERE kind = ?').get(kind) as { n: number }
  ).n
}
