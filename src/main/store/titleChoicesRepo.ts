/**
 * What a film or series was last watched with (table `title_choices`, migration 21): one
 * row per copy played. The title's version is the copy played last among its copies; its
 * page opens on it. Kept as the Android app keeps it (TitleChoices.kt), languages
 * included, though this app only writes the copy for now.
 */
import { getDb } from './db'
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

/** The copy played last among `rows` (the first of them when two say the same moment). */
export function lastPlayed(rows: readonly TitleChoice[]): TitleChoice | null {
  let best: TitleChoice | null = null
  for (const r of rows) if (best === null || r.updatedAt > best.updatedAt) best = r
  return best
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

/** When each of these copies was last watched, by the history (0: never). */
function watchedAt(kind: TitleKind, copies: readonly CopyRef[]): number[] {
  const get = getDb().prepare(
    `SELECT MAX(updated_at) AS at FROM watch_progress
     WHERE source_id = ? AND kind = ? AND ${kind === 'movie' ? 'item_id' : 'series_id'} = ?`
  )
  return copies.map((c) => (get.get(c.sourceId, kind, c.id) as { at: number | null }).at ?? 0)
}

/**
 * The version last watched among `copies` (those a page can show), or null. A title no copy
 * of which was started since versions exist: the copy the history saw last, so that a film
 * begun earlier is still found where it was left.
 */
export function lastPlayedAmong(kind: TitleKind, copies: readonly CopyRef[]): CopyRef | null {
  const last = lastPlayed(rowsOf(kind, copies))
  if (last) return { sourceId: last.sourceId, id: last.itemId }
  const at = watchedAt(kind, copies)
  let best = -1
  at.forEach((t, i) => {
    if (t > 0 && (best < 0 || t > at[best]!)) best = i
  })
  return best < 0 ? null : copies[best]!
}

/** A copy starts playing: it becomes its title's version. */
export function played(kind: TitleKind, sourceId: string, itemId: number, now = Date.now()): void {
  const db = getDb()
  db.transaction(() => {
    const held = rowsOf(kind, copiesOf(db, TABLE[kind], sourceId, itemId))
    db.prepare(
      `INSERT INTO title_choices (kind, source_id, item_id, subtitle, audio, updated_at)
       VALUES (?, ?, ?, NULL, NULL, ?)
       ON CONFLICT(kind, source_id, item_id) DO UPDATE SET updated_at = excluded.updated_at`
    ).run(kind, sourceId, itemId, stampAfter(held, now))
  })()
}
