/**
 * The `favorites` table as the household sync sees it: the favourite channels
 * (`src/main/household/liveFavourites.ts`), and the favourite films and series, which are
 * Android's « Ma liste » (`src/main/household/myList.ts`). Every one of them, with the text
 * the household has for it (`hh`) and the provider account it was starred on
 * (`hh_identity`), both from migration 19, made for the channels and used for the three
 * kinds. The screens keep using `favoritesRepo.ts`, which never reads those columns.
 */

import type { FavoriteKind } from '@shared/index'
import { displayName } from '@shared/displayName'
import type { LiveFavRow, LiveFavStore } from '../household/liveFavourites'
import type { MyListKind, MyListRow, MyListStore } from '../household/myList'
import { getDb } from './db'
import { copiesOf } from './versionsRepo'

interface Row {
  source_id: string
  kind: FavoriteKind
  item_id: number
  name: string
  image: string | null
  added_at: number
  hh: string | null
  hh_identity: string | null
}

const COLUMNS = 'source_id, kind, item_id, name, image, added_at, hh, hh_identity'
const AT = 'source_id = ? AND kind = ? AND item_id = ?'

/** Writes the household's text and the account on a favourite; false when it isn't there. */
function note(
  kind: FavoriteKind,
  sourceId: string,
  itemId: number,
  hh: string,
  identity: string
): boolean {
  const done = getDb()
    .prepare(`UPDATE favorites SET hh = ?, hh_identity = ? WHERE ${AT}`)
    .run(hh, identity, sourceId, kind, itemId)
  return done.changes > 0
}

function drop(kind: FavoriteKind, sourceId: string, itemId: number): void {
  getDb().prepare(`DELETE FROM favorites WHERE ${AT}`).run(sourceId, kind, itemId)
}

function move(kind: FavoriteKind, sourceId: string, itemId: number, to: string): void {
  const db = getDb()
  db.transaction(() => {
    const read = db.prepare(`SELECT hh, hh_identity FROM favorites WHERE ${AT}`)
    const row = read.get(sourceId, kind, itemId) as Pick<Row, 'hh' | 'hh_identity'> | undefined
    if (!row) return
    const standing = read.get(to, kind, itemId) as Pick<Row, 'hh' | 'hh_identity'> | undefined
    if (!standing) {
      db.prepare(`UPDATE favorites SET source_id = ? WHERE ${AT}`).run(to, sourceId, kind, itemId)
      return
    }
    // Another provider's left at that place: nothing is mixed.
    if (standing.hh_identity !== null && standing.hh_identity !== row.hh_identity) return
    db.prepare(`UPDATE favorites SET hh = ?, hh_identity = ? WHERE ${AT}`).run(
      standing.hh ?? row.hh,
      row.hh_identity,
      to,
      kind,
      itemId
    )
    drop(kind, sourceId, itemId)
  })()
}

export const householdLiveFavourites: LiveFavStore = {
  /** No limit: a favourite left out would be told to the household as removed. */
  all(): LiveFavRow[] {
    const rows = getDb()
      .prepare(`SELECT ${COLUMNS} FROM favorites WHERE kind = 'live'`)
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
    note('live', sourceId, itemId, hh, identity)
  },

  put(row: LiveFavRow & { hh: string; identity: string }): boolean {
    if (note('live', row.sourceId, row.itemId, row.hh, row.identity)) return true
    // The record carries no name: the channel is shown as this PC's catalogue names it.
    const added = getDb()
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
    drop('live', sourceId, itemId)
  },

  rehome(sourceId: string, itemId: number, to: string): void {
    move('live', sourceId, itemId, to)
  }
}

export const householdMyList: MyListStore = {
  /** No limit, as above. */
  all(): MyListRow[] {
    const rows = getDb()
      .prepare(
        `SELECT ${COLUMNS},
                CASE kind
                  WHEN 'movie' THEN (SELECT v.display_name FROM vod_streams v
                                     WHERE v.source_id = f.source_id AND v.stream_id = f.item_id)
                  ELSE (SELECT s.display_name FROM series s
                        WHERE s.source_id = f.source_id AND s.series_id = f.item_id)
                END AS clean_title
         FROM favorites f WHERE kind IN ('movie', 'series')`
      )
      .all() as (Row & { clean_title: string | null })[]
    return rows.map((r) => ({
      kind: r.kind as MyListKind,
      sourceId: r.source_id,
      itemId: r.item_id,
      name: r.name,
      cleanTitle: r.clean_title?.trim() ? r.clean_title : null,
      image: r.image,
      addedAt: r.added_at,
      hh: r.hh,
      identity: r.hh_identity
    }))
  },

  keep(kind, sourceId, itemId, hh, identity): void {
    note(kind, sourceId, itemId, hh, identity)
  },

  put(row): void {
    const db = getDb()
    db.transaction(() => {
      const here = db
        .prepare(`SELECT hh_identity FROM favorites WHERE ${AT}`)
        .get(row.sourceId, row.kind, row.itemId) as Pick<Row, 'hh_identity'> | undefined
      if (here && (here.hh_identity === null || here.hh_identity === row.identity)) {
        note(row.kind, row.sourceId, row.itemId, row.hh, row.identity)
        // Starred again elsewhere, perhaps since it was watched here: its date decides whether
        // a viewing takes it off (`takeWatchedOff`). Never back: one put here since stays.
        db.prepare(`UPDATE favorites SET added_at = MAX(added_at, ?) WHERE ${AT}`).run(
          row.addedAt,
          row.sourceId,
          row.kind,
          row.itemId
        )
        return
      }
      if (here) drop(row.kind, row.sourceId, row.itemId)
      // Named as this PC's catalogue does when it has the title (its tags are read from the
      // name), else as the record says.
      const known = db
        .prepare(
          row.kind === 'movie'
            ? `SELECT name, stream_icon AS image, container_extension AS ext, category_id AS category
                 FROM vod_streams WHERE source_id = ? AND stream_id = ?`
            : `SELECT name, cover AS image, NULL AS ext, category_id AS category
                 FROM series WHERE source_id = ? AND series_id = ?`
        )
        .get(row.sourceId, row.itemId) as
        | { name: string; image: string | null; ext: string | null; category: string | null }
        | undefined
      db.prepare(
        `INSERT INTO favorites
           (source_id, kind, item_id, name, image, container_extension, category_id, added_at, hh, hh_identity)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        row.sourceId,
        row.kind,
        row.itemId,
        known?.name ?? row.name,
        row.image ?? known?.image ?? null,
        known?.ext ?? null,
        known?.category ?? null,
        row.addedAt,
        row.hh,
        row.identity
      )
    })()
  },

  remove(kind, sourceId, itemId): void {
    drop(kind, sourceId, itemId)
  },

  rehome(kind, sourceId, itemId, to): void {
    move(kind, sourceId, itemId, to)
  }
}

/**
 * Favourites that say no account (starred before the column existed) take the one their
 * connection has now. Done when the app starts, in a household or not: left for the
 * household's first look, a PC that changed provider before pairing would tell its old
 * favourites as those of the new one. Returns how many were noted.
 */
export function noteMissingFavouriteAccounts(lookup: (sourceId: string) => string | null): number {
  const db = getDb()
  const sources = db
    .prepare('SELECT DISTINCT source_id FROM favorites WHERE hh_identity IS NULL')
    .all() as { source_id: string }[]
  const say = db.prepare(
    'UPDATE favorites SET hh_identity = ? WHERE source_id = ? AND hh_identity IS NULL'
  )
  let noted = 0
  for (const { source_id } of sources) {
    const identity = lookup(source_id)
    if (identity !== null) noted += say.run(identity, source_id).changes
  }
  return noted
}

/**
 * That file of the Bibliothèque is the title this connection has under its number. A file
 * does not say on which account it was downloaded, and another one may have taken its place
 * on the connection since: told by the name, and unknown means no.
 */
function fileIs(libraryId: number, kind: MyListKind, sourceId: string, itemId: number): boolean {
  const db = getDb()
  const file = db
    .prepare('SELECT title, series_name FROM library_items WHERE id = ?')
    .get(libraryId) as { title: string; series_name: string | null } | undefined
  const here = db
    .prepare(
      kind === 'movie'
        ? 'SELECT name, display_name FROM vod_streams WHERE source_id = ? AND stream_id = ?'
        : 'SELECT name, display_name FROM series WHERE source_id = ? AND series_id = ?'
    )
    .get(sourceId, itemId) as { name: string; display_name: string | null } | undefined
  const plain = (name: string | null | undefined): string =>
    displayName(name ?? '')
      .trim()
      .toLowerCase()
  const name = plain(kind === 'movie' ? file?.title : file?.series_name)
  return name !== '' && (name === plain(here?.name) || name === plain(here?.display_name))
}

/**
 * A title was watched here: it leaves the favourites, with its other copies on every
 * connection. Three are kept: one starred after `began`; one starred on an account its
 * connection no longer has (`lookup`: the account it has now) — the same number is another
 * title there; and one of a connection without a known account (an M3U list), which the
 * household does not share. Watched from a file (`libraryId`) that is not known to be this
 * title, all stay. Returns how many left.
 */
export function takeWatchedOff(
  kind: MyListKind,
  sourceId: string,
  itemId: number,
  began: number,
  lookup: (sourceId: string) => string | null,
  libraryId?: number
): number {
  if (libraryId !== undefined && !fileIs(libraryId, kind, sourceId, itemId)) return 0
  const db = getDb()
  const leave = db.prepare(
    `DELETE FROM favorites
     WHERE ${AT} AND added_at <= ? AND (hh_identity IS NULL OR hh_identity = ?)`
  )
  return db.transaction(() => {
    let left = 0
    for (const c of copiesOf(db, kind === 'movie' ? 'vod_streams' : 'series', sourceId, itemId)) {
      const account = lookup(c.sourceId)
      if (account !== null) left += leave.run(c.sourceId, kind, c.id, began, account).changes
    }
    return left
  })()
}

/**
 * The account of a connection was edited in place and is known by another identity since
 * (see `connectionsStore.onAccountEdited`): its favourites follow.
 */
export function moveFavouriteAccount(sourceId: string, before: string, after: string): void {
  getDb()
    .prepare('UPDATE favorites SET hh_identity = ? WHERE source_id = ? AND hh_identity = ?')
    .run(after, sourceId, before)
}
