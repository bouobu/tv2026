/**
 * What a film or series was last watched with (table `title_choices`, migration 21): one
 * row per copy played. The title's version is the copy played last among its copies; its
 * page opens on it. Kept as the Android app keeps it (TitleChoices.kt), languages
 * included, though this app only writes the copy for now: the languages it holds came from
 * the household's other devices (`src/main/household/titleChoices.ts`).
 */
import { mergeChoice, type ChoiceRow, type ChoiceStore } from '../household/titleChoices'
import { getDb } from './db'
import { getCompletedPath } from './downloadsRepo'
import { copiesOf, type CopyRef, type VersionsTable } from './versionsRepo'

export type TitleKind = 'movie' | 'series'

export interface TitleChoice {
  kind: TitleKind
  sourceId: string
  itemId: number
  /** A language, or null: never chosen. */
  subtitle: string | null
  audio: string | null
  /** When the copy was last started (ms). */
  updatedAt: number
  subtitleAt: number
  audioAt: number
}

interface Row {
  kind: TitleKind
  source_id: string
  item_id: number
  subtitle: string | null
  audio: string | null
  updated_at: number
  subtitle_at: number
  audio_at: number
  hh_identity: string | null
}

const TABLE: Record<TitleKind, VersionsTable> = { movie: 'vod_streams', series: 'series' }

const map = (r: Row): TitleChoice => ({
  kind: r.kind,
  sourceId: r.source_id,
  itemId: r.item_id,
  subtitle: r.subtitle,
  audio: r.audio,
  updatedAt: r.updated_at,
  subtitleAt: r.subtitle_at,
  audioAt: r.audio_at
})

/**
 * Now, but after anything already held for the title: a choice made here is the newest
 * even when another device's clock runs ahead.
 */
export function stampAfter(rows: readonly TitleChoice[], now: number): number {
  let last = -1
  for (const r of rows) last = Math.max(last, r.updatedAt, r.subtitleAt, r.audioAt)
  return Math.max(now, last + 1)
}

/** What is held for these copies, in their order. */
export function rowsOf(kind: TitleKind, copies: readonly CopyRef[]): TitleChoice[] {
  const get = getDb().prepare(
    'SELECT * FROM title_choices WHERE kind = ? AND source_id = ? AND item_id = ?'
  )
  const out: TitleChoice[] = []
  for (const c of copies) {
    const row = get.get(kind, c.sourceId, c.id) as Row | undefined
    if (row) out.push(map(row))
  }
  return out
}

/**
 * When each of these copies was last watched, by the history (0: never).
 *
 * Only the rows of something once played. A viewing leaves the place it reached, or, once
 * this app's player got to the end, 0 and the duration. A « Vu » set by hand on something
 * never opened has neither; set on something already played, it can't be told from the end
 * of a viewing, and counts as one.
 */
function watchedAt(kind: TitleKind, copies: readonly CopyRef[]): number[] {
  const get = getDb().prepare(
    `SELECT MAX(updated_at) AS at FROM watch_progress
     WHERE source_id = ? AND kind = ? AND ${kind === 'movie' ? 'item_id' : 'series_id'} = ?
       AND (position_secs > 0 OR duration_secs IS NOT NULL)`
  )
  return copies.map((c) => (get.get(c.sourceId, kind, c.id) as { at: number | null }).at ?? 0)
}

/** The copy with the latest moment (the first of them when two say the same), or null. */
function latest(copies: readonly CopyRef[], at: readonly number[]): CopyRef | null {
  let best = -1
  at.forEach((t, i) => {
    if (t > 0 && (best < 0 || t > at[best]!)) best = i
  })
  return best < 0 ? null : copies[best]!
}

/**
 * The version last watched among `copies` (those a page can show), or null: the one whose
 * latest moment, noted choice or history, is the last. A choice another device made long ago
 * does not hide what was watched here since.
 */
export function lastPlayedAmong(kind: TitleKind, copies: readonly CopyRef[]): CopyRef | null {
  const chosen = rowsOf(kind, copies)
  const history = watchedAt(kind, copies)
  const at = copies.map((c, i) => {
    const choice = chosen.find((r) => r.sourceId === c.sourceId && r.itemId === c.id)
    return Math.max(choice?.updatedAt ?? 0, history[i]!)
  })
  return latest(copies, at)
}

/**
 * The version a title's card opens on: the one last watched, else, for a film, the first
 * already downloaded (its card says so: the page must not offer to fetch it again). null:
 * the card's own copy. The file is not looked for: a sleeping disk would hold the app.
 */
export function versionToOpen(kind: TitleKind, copies: readonly CopyRef[]): CopyRef | null {
  const watched = lastPlayedAmong(kind, copies)
  if (watched || kind !== 'movie') return watched
  return copies.find((c) => getCompletedPath(c.id, 'movie', c.sourceId) !== null) ?? null
}

let listener: (() => void) | null = null

/**
 * Called after a copy was started here: the household is told shortly after. One listener;
 * null removes it. What the household sync writes itself is not reported.
 */
export function onChoiceWritten(fn: (() => void) | null): void {
  listener = fn
}

let accounts: ((sourceId: string) => string | null) | null = null

/** How a choice made here learns its provider account: as `favoritesRepo.onFavouriteAccount`. */
export function onChoiceAccount(fn: ((sourceId: string) => string | null) | null): void {
  accounts = fn
}

function accountOf(sourceId: string): string | null {
  try {
    return accounts?.(sourceId) ?? null
  } catch {
    // Not knowing the account never gets in the way of playing.
    return null
  }
}

/** A copy starts playing: it becomes its title's version. */
export function played(kind: TitleKind, sourceId: string, itemId: number, now = Date.now()): void {
  const db = getDb()
  const identity = accountOf(sourceId)
  db.transaction(() => {
    const copies = copiesOf(db, TABLE[kind], sourceId, itemId)
    const held = rowsOf(kind, copies)
    // Nor does a viewing dated by a clock that ran ahead hide this one.
    const after = Math.max(now, 1 + Math.max(...watchedAt(kind, copies)))
    db.prepare(
      `DELETE FROM title_choices
       WHERE kind = ? AND source_id = ? AND item_id = ? AND hh_identity <> ?`
      // Made on the provider this connection had before: its languages are another title's.
      // (An account not known, null, deletes nothing.)
    ).run(kind, sourceId, itemId, identity)
    db.prepare(
      `INSERT INTO title_choices
         (kind, source_id, item_id, subtitle, audio, updated_at, hh_identity)
       VALUES (?, ?, ?, NULL, NULL, ?, ?)
       ON CONFLICT(kind, source_id, item_id) DO UPDATE SET
         updated_at = excluded.updated_at,
         hh_identity = COALESCE(excluded.hh_identity, title_choices.hh_identity)`
    ).run(kind, sourceId, itemId, stampAfter(held, after), identity)
  })()
  try {
    listener?.()
  } catch {
    // Telling the household never gets in the way of playing.
  }
}

// ---------------------------------------------------------------- the household

const AT = 'kind = ? AND source_id = ? AND item_id = ?'

const choice = (r: Row): ChoiceRow => ({ ...map(r), identity: r.hh_identity })

function read(kind: TitleKind, sourceId: string, itemId: number): ChoiceRow | null {
  const row = getDb()
    .prepare(`SELECT * FROM title_choices WHERE ${AT}`)
    .get(kind, sourceId, itemId) as Row | undefined
  return row ? choice(row) : null
}

function write(r: ChoiceRow): void {
  getDb()
    .prepare(
      `INSERT OR REPLACE INTO title_choices
         (kind, source_id, item_id, subtitle, audio, updated_at, subtitle_at, audio_at, hh_identity)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      r.kind,
      r.sourceId,
      r.itemId,
      r.subtitle,
      r.audio,
      r.updatedAt,
      r.subtitleAt,
      r.audioAt,
      r.identity
    )
}

export const householdTitleChoices: ChoiceStore = {
  /** No limit: a choice left out would be told to the household as removed. */
  all(): ChoiceRow[] {
    return (getDb().prepare('SELECT * FROM title_choices').all() as Row[]).map(choice)
  },

  keep(kind, sourceId, itemId, identity): void {
    getDb()
      .prepare(`UPDATE title_choices SET hh_identity = ? WHERE ${AT}`)
      .run(identity, kind, sourceId, itemId)
  },

  put(row): void {
    getDb().transaction(() => {
      const here = read(row.kind, row.sourceId, row.itemId)
      const same = here !== null && (here.identity === null || here.identity === row.identity)
      write(same ? { ...row, ...mergeChoice(here, row) } : row)
    })()
  },

  remove(kind, sourceId, itemId, identity): void {
    getDb()
      .prepare(`DELETE FROM title_choices WHERE ${AT} AND COALESCE(hh_identity, ?) = ?`)
      .run(kind, sourceId, itemId, identity, identity)
  },

  rehome(kind, sourceId, itemId, to): void {
    getDb().transaction(() => {
      const row = read(kind, sourceId, itemId)
      if (!row) return
      const standing = read(kind, to, itemId)
      // Another provider's choice at that place: nothing is mixed.
      if (standing && standing.identity !== null && standing.identity !== row.identity) return
      write({ ...row, sourceId: to, ...(standing ? mergeChoice(standing, row) : {}) })
      getDb().prepare(`DELETE FROM title_choices WHERE ${AT}`).run(kind, sourceId, itemId)
    })()
  }
}

/** As `householdFavouritesRepo.noteMissingFavouriteAccounts`, for the choices. */
export function noteMissingChoiceAccounts(lookup: (sourceId: string) => string | null): number {
  const db = getDb()
  const sources = db
    .prepare('SELECT DISTINCT source_id FROM title_choices WHERE hh_identity IS NULL')
    .all() as { source_id: string }[]
  const say = db.prepare(
    'UPDATE title_choices SET hh_identity = ? WHERE source_id = ? AND hh_identity IS NULL'
  )
  let noted = 0
  for (const { source_id } of sources) {
    const identity = lookup(source_id)
    if (identity !== null) noted += say.run(identity, source_id).changes
  }
  return noted
}

/** As `householdFavouritesRepo.moveFavouriteAccount`, for the choices. */
export function moveChoiceAccount(sourceId: string, before: string, after: string): void {
  getDb()
    .prepare('UPDATE title_choices SET hh_identity = ? WHERE source_id = ? AND hh_identity = ?')
    .run(after, sourceId, before)
}
