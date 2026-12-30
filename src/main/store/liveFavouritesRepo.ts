/**
 * The favourite channels of the `favorites` table, as the household sync sees them
 * (`src/main/household/liveFavourites.ts`): every one of them, with the text the household
 * has for it (`hh`) and the provider account it was starred on (`hh_identity`), both from
 * migration 19. The screens keep using `favoritesRepo.ts`, which never reads those columns.
 */

import type { LiveFavRow, LiveFavStore } from '../household/liveFavourites'
import { getDb } from './db'

interface Row {
  source_id: string
  item_id: number
  added_at: number
  hh: string | null
  hh_identity: string | null
}

export const householdLiveFavourites: LiveFavStore = {
  /** No limit: a favourite left out would be told to the household as removed. */
  all(): LiveFavRow[] {
    const rows = getDb()
      .prepare(
        `SELECT source_id, item_id, added_at, hh, hh_identity FROM favorites WHERE kind = 'live'`
      )
      .all() as Row[]
    return rows.map((r) => ({
      sourceId: r.source_id,
      itemId: r.item_id,
      addedAt: r.added_at,
      hh: r.hh,
      identity: r.hh_identity
    }))
  },

  keep(sourceId: string, itemId: number, hh: string, identity: string): void {
    getDb()
      .prepare(
        `UPDATE favorites SET hh = ?, hh_identity = ?
          WHERE source_id = ? AND kind = 'live' AND item_id = ?`
      )
      .run(hh, identity, sourceId, itemId)
  },

  put(row: LiveFavRow & { hh: string; identity: string }): boolean {
    const db = getDb()
    const here = db
      .prepare(
        `UPDATE favorites SET hh = ?, hh_identity = ?
          WHERE source_id = ? AND kind = 'live' AND item_id = ?`
      )
      .run(row.hh, row.identity, row.sourceId, row.itemId)
    if (here.changes > 0) return true
    // The record carries no name: the channel is shown as this PC's catalogue names it.
    const added = db
      .prepare(
        `INSERT INTO favorites
           (source_id, kind, item_id, name, image, container_extension, category_id, added_at, hh, hh_identity)
         SELECT l.source_id, 'live', l.stream_id, l.name, l.icon, NULL, l.category_id, ?, ?, ?
         FROM live_streams l WHERE l.source_id = ? AND l.stream_id = ?`
      )
      .run(row.addedAt, row.hh, row.identity, row.sourceId, row.itemId)
    return added.changes > 0
  },

  remove(sourceId: string, itemId: number): void {
    getDb()
      .prepare(`DELETE FROM favorites WHERE source_id = ? AND kind = 'live' AND item_id = ?`)
      .run(sourceId, itemId)
  },

  rehome(sourceId: string, itemId: number, to: string): void {
    const db = getDb()
    db.transaction(() => {
      const at = `source_id = ? AND kind = 'live' AND item_id = ?`
      const row = db
        .prepare(`SELECT hh, hh_identity FROM favorites WHERE ${at}`)
        .get(sourceId, itemId) as Pick<Row, 'hh' | 'hh_identity'> | undefined
      if (!row) return
      const standing = db
        .prepare(`SELECT hh, hh_identity FROM favorites WHERE ${at}`)
        .get(to, itemId) as Pick<Row, 'hh' | 'hh_identity'> | undefined
      if (!standing) {
        db.prepare(`UPDATE favorites SET source_id = ? WHERE ${at}`).run(to, sourceId, itemId)
        return
      }
      // Another provider's channel left at that place: nothing is mixed.
      if (standing.hh_identity !== null && standing.hh_identity !== row.hh_identity) return
      db.prepare(`UPDATE favorites SET hh = ?, hh_identity = ? WHERE ${at}`).run(
        standing.hh ?? row.hh,
        row.hh_identity,
        to,
        itemId
      )
      db.prepare(`DELETE FROM favorites WHERE ${at}`).run(sourceId, itemId)
    })()
  }
}

/**
 * Favourite channels that say no account (starred before the column existed) take the one
 * their connection has now. Done when the app starts, in a household or not: left for the
 * household's first look, a PC that changed provider before pairing would tell its old
 * favourites as channels of the new one. Returns how many were noted.
 */
export function noteMissingLiveAccounts(lookup: (sourceId: string) => string | null): number {
  const db = getDb()
  const mute = `hh_identity IS NULL AND kind = 'live'`
  const sources = db.prepare(`SELECT DISTINCT source_id FROM favorites WHERE ${mute}`).all() as {
    source_id: string
  }[]
  const note = db.prepare(`UPDATE favorites SET hh_identity = ? WHERE source_id = ? AND ${mute}`)
  let noted = 0
  for (const { source_id } of sources) {
    const identity = lookup(source_id)
    if (identity !== null) noted += note.run(identity, source_id).changes
  }
  return noted
}

/**
 * The account of a connection was edited in place and is known by another identity since
 * (see `connectionsStore.onAccountEdited`): its favourite channels follow.
 */
export function moveLiveAccount(sourceId: string, before: string, after: string): void {
  getDb()
    .prepare(
      `UPDATE favorites SET hh_identity = ?
        WHERE source_id = ? AND hh_identity = ? AND kind = 'live'`
    )
    .run(after, sourceId, before)
}
