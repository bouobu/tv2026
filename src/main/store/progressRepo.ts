/**
 * Typed repository for the `watch_progress` table: resume positions and
 * "watched" flags of movies and episodes, plus the recently watched live
 * channels. A row carries a snapshot (name/image/…), like favorites.
 */

import { DEFAULT_SOURCE_ID, sameTitle, sourceProgress } from '@shared/index'
import type { ProgressKind, WatchProgress } from '@shared/index'
import {
  withoutMark,
  withoutResume,
  type MediaKind,
  type MediaRow,
  type MediaStore
} from '../household/media'
import { getDb } from './db'

interface ProgressRow {
  source_id: string
  kind: ProgressKind
  item_id: number
  position_secs: number
  duration_secs: number | null
  watched: number
  updated_at: number
  name: string
  image: string | null
  container_extension: string | null
  series_id: number | null
  from_file: number
}

/** Each row, told whether a download from its own source exists for the item. */
const SELECT_ROWS = `SELECT p.*, (p.source_id <> '${DEFAULT_SOURCE_ID}' AND (
    EXISTS (SELECT 1 FROM download_history d WHERE d.source_id = p.source_id
      AND d.stream_id = p.item_id AND d.kind = p.kind AND d.status = 'completed')
    OR EXISTS (SELECT 1 FROM download_queue q WHERE q.source_id = p.source_id
      AND q.stream_id = p.item_id AND q.kind = p.kind AND q.status = 'completed')
  )) AS from_file FROM watch_progress p`

/** Live channels kept in the "recently watched" list. */
const RECENT_CHANNELS_KEPT = 30

function mapRow(r: ProgressRow): WatchProgress {
  return {
    sourceId: r.source_id,
    kind: r.kind,
    itemId: r.item_id,
    positionSecs: r.position_secs,
    durationSecs: r.duration_secs,
    watched: r.watched === 1,
    updatedAt: r.updated_at,
    name: r.name,
    image: r.image,
    containerExtension: r.container_extension,
    seriesId: r.series_id,
    ...(r.from_file ? { fromFile: true } : {})
  }
}

/** Insert or replace the progress of one item (stamped now unless it happened earlier, on the TV). */
export function saveProgress(p: Omit<WatchProgress, 'updatedAt'> & { updatedAt?: number }): void {
  const db = getDb()
  const sourceId = p.sourceId ?? DEFAULT_SOURCE_ID
  // The row was left by another provider that this connection had before (same number,
  // another film): what the household knew of it is not this film's.
  const other = `(excluded.hh_identity IS NOT NULL AND watch_progress.hh_identity IS NOT NULL
       AND excluded.hh_identity <> watch_progress.hh_identity)`
  db.prepare(
    `INSERT INTO watch_progress
       (source_id, kind, item_id, position_secs, duration_secs, watched, updated_at,
        name, image, container_extension, series_id, hh_identity)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(source_id, kind, item_id) DO UPDATE SET
       position_secs = excluded.position_secs,
       duration_secs = CASE WHEN ${other} THEN excluded.duration_secs
         ELSE COALESCE(excluded.duration_secs, watch_progress.duration_secs) END,
       watched = excluded.watched,
       updated_at = excluded.updated_at,
       name = excluded.name,
       image = CASE WHEN ${other} THEN excluded.image
         ELSE COALESCE(excluded.image, watch_progress.image) END,
       container_extension = CASE WHEN ${other} THEN excluded.container_extension
         ELSE COALESCE(excluded.container_extension, watch_progress.container_extension) END,
       series_id = CASE WHEN ${other} THEN excluded.series_id
         ELSE COALESCE(excluded.series_id, watch_progress.series_id) END,
       hh_progress = CASE WHEN ${other} THEN NULL ELSE watch_progress.hh_progress END,
       hh_progress_fp = CASE WHEN ${other} THEN NULL ELSE watch_progress.hh_progress_fp END,
       hh_watched = CASE WHEN ${other} THEN NULL ELSE watch_progress.hh_watched END,
       hh_identity = COALESCE(excluded.hh_identity, watch_progress.hh_identity)`
  ).run(
    sourceId,
    p.kind,
    p.itemId,
    p.positionSecs,
    p.durationSecs,
    p.watched ? 1 : 0,
    p.updatedAt ?? Date.now(),
    p.name,
    p.image,
    p.containerExtension,
    p.seriesId,
    p.kind === 'live' ? null : accountOf(sourceId)
  )
  if (p.kind === 'live') {
    // Keep only the most recent channels across all sources.
    db.prepare(
      `DELETE FROM watch_progress WHERE kind = 'live' AND rowid NOT IN (
         SELECT rowid FROM watch_progress WHERE kind = 'live'
         ORDER BY updated_at DESC LIMIT ?)`
    ).run(RECENT_CHANNELS_KEPT)
  } else {
    written()
  }
}

/** Every progress row, most recent first (a small table: only what was played). */
export function listProgress(): WatchProgress[] {
  const rows = getDb()
    .prepare(`${SELECT_ROWS} ORDER BY p.updated_at DESC LIMIT 2000`)
    .all() as ProgressRow[]
  return rows.map(mapRow)
}

/** The row of one source, as stored. */
function storedRow(kind: ProgressKind, itemId: number, sourceId: string): WatchProgress | null {
  const row = getDb()
    .prepare(`${SELECT_ROWS} WHERE p.source_id = ? AND p.kind = ? AND p.item_id = ?`)
    .get(sourceId, kind, itemId) as ProgressRow | undefined
  return row ? mapRow(row) : null
}

/** Progress under a source, read by the shared rule (`sourceProgress`). */
export function getProgress(
  kind: ProgressKind,
  itemId: number,
  sourceId = DEFAULT_SOURCE_ID
): WatchProgress | null {
  const read = (s = DEFAULT_SOURCE_ID): WatchProgress | null => storedRow(kind, itemId, s)
  return sourceProgress(read, sourceId) ?? null
}

/**
 * Forget an item under a source. A title downloaded from it also forgets the
 * older unsourced row standing for the same file, which would else come back.
 */
export function removeProgress(
  kind: ProgressKind,
  itemId: number,
  sourceId = DEFAULT_SOURCE_ID,
  /**
   * « Retirer de la reprise »: only the resume point is meant. A row the household has as
   * « Vu », started again here, goes back to « Vu » instead of being removed — removing it
   * would un-mark it on every device (see `withoutResume`).
   */
  {
    resumeOnly = false,
    /**
     * « Marquer comme non vu »: only the mark is meant. A row that carries a resume point of
     * the household (the film was started again on another device, which this PC doesn't
     * show beside « Vu ») keeps it — removing the row would take it off every device (see
     * `withoutMark`).
     */
    markOnly = false
  }: { resumeOnly?: boolean; markOnly?: boolean } = {}
): void {
  const remove = (s: string): void => {
    getDb()
      .prepare('DELETE FROM watch_progress WHERE source_id = ? AND kind = ? AND item_id = ?')
      .run(s, kind, itemId)
  }
  const own = storedRow(kind, itemId, sourceId)
  const twin = own?.fromFile ? storedRow(kind, itemId, DEFAULT_SOURCE_ID) : null
  getDb().transaction(() => {
    const row =
      (resumeOnly || markOnly) && kind !== 'live'
        ? householdMedia.get(sourceId, kind, itemId)
        : null
    const kept = row ? (resumeOnly ? withoutResume(row) : withoutMark(row)) : null
    if (kept) householdMedia.put(kept)
    else remove(sourceId)
    if (own && twin && sameTitle(own, twin)) remove(DEFAULT_SOURCE_ID)
  })()
  written()
}

// ------------------------------------------------------------------------------------------
// « Appareils de la maison »

let listener: (() => void) | null = null

/**
 * Called after the player or a screen changed a film or an episode (not a live channel):
 * the household is told shortly after. One listener; null removes it.
 */
export function onProgressWritten(fn: (() => void) | null): void {
  listener = fn
}

let accounts: ((sourceId: string) => string | null) | null = null

/**
 * How a film or an episode saved here learns which provider account it was watched on: the
 * household identity of the account its connection has now, or null (no account the
 * household can have, or it can't be read). One lookup; null removes it.
 */
export function onProgressAccount(fn: ((sourceId: string) => string | null) | null): void {
  accounts = fn
}

/**
 * Films and episodes that say no account (watched before the column existed) take the one
 * their connection has now. Done when the app starts, in a household or not: left for the
 * household's first look, a PC that changed provider before pairing would tell its whole
 * old history under the new one. Rows whose connection has no account are left as they
 * are. Returns how many rows were noted.
 */
export function noteMissingAccounts(lookup: (sourceId: string) => string | null): number {
  const db = getDb()
  const mute = `hh_identity IS NULL AND kind IN ('movie', 'series')`
  const sources = db
    .prepare(`SELECT DISTINCT source_id FROM watch_progress WHERE ${mute}`)
    .all() as { source_id: string }[]
  const note = db.prepare(
    `UPDATE watch_progress SET hh_identity = ? WHERE source_id = ? AND ${mute}`
  )
  let noted = 0
  for (const { source_id } of sources) {
    const identity = lookup(source_id)
    if (identity !== null) noted += note.run(identity, source_id).changes
  }
  return noted
}

/**
 * The account of a connection was edited in place and is known by another identity since
 * (see `connectionsStore.onAccountEdited`): what was watched on it follows, as it does in a
 * household, where an edit keeps the identity. Rows of any other account stay as they are.
 */
export function moveAccount(sourceId: string, before: string, after: string): void {
  getDb()
    .prepare(
      `UPDATE watch_progress SET hh_identity = ?
        WHERE source_id = ? AND hh_identity = ? AND kind IN ('movie', 'series')`
    )
    .run(after, sourceId, before)
}

function accountOf(sourceId: string): string | null {
  try {
    return accounts?.(sourceId) ?? null
  } catch {
    // Not knowing the account never gets in the way of saving: the row says none, and
    // takes the connection's at the household's next look.
    return null
  }
}

function written(): void {
  try {
    listener?.()
  } catch {
    // Telling the household never gets in the way of saving.
  }
}

interface MediaDbRow extends Omit<ProgressRow, 'from_file' | 'kind'> {
  kind: MediaKind
  hh_progress: string | null
  hh_progress_fp: string | null
  hh_watched: string | null
  hh_identity: string | null
}

function mapMedia(r: MediaDbRow): MediaRow {
  return {
    sourceId: r.source_id,
    kind: r.kind,
    itemId: r.item_id,
    positionSecs: r.position_secs,
    durationSecs: r.duration_secs,
    watched: r.watched === 1,
    updatedAt: r.updated_at,
    name: r.name,
    image: r.image,
    ext: r.container_extension,
    seriesId: r.series_id,
    hhProgress: r.hh_progress,
    hhProgressFp: r.hh_progress_fp,
    hhWatched: r.hh_watched,
    hhIdentity: r.hh_identity
  }
}

/**
 * The films and episodes as the household sync reads and writes them: every row (no limit:
 * a row left out would be told to every device as removed), each field exactly as given.
 * What it writes is not reported to `onProgressWritten`.
 */
export const householdMedia: MediaStore = {
  batch<T>(work: () => T): T {
    return getDb().transaction(work)()
  },

  all() {
    const rows = getDb()
      .prepare(`SELECT * FROM watch_progress WHERE kind IN ('movie', 'series')`)
      .all() as MediaDbRow[]
    return rows.map(mapMedia)
  },

  get(sourceId, kind, itemId) {
    const row = getDb()
      .prepare('SELECT * FROM watch_progress WHERE source_id = ? AND kind = ? AND item_id = ?')
      .get(sourceId, kind, itemId) as MediaDbRow | undefined
    return row ? mapMedia(row) : null
  },

  put(row) {
    getDb()
      .prepare(
        `INSERT INTO watch_progress
           (source_id, kind, item_id, position_secs, duration_secs, watched, updated_at,
            name, image, container_extension, series_id, hh_progress, hh_progress_fp, hh_watched,
            hh_identity)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(source_id, kind, item_id) DO UPDATE SET
           position_secs = excluded.position_secs,
           duration_secs = excluded.duration_secs,
           watched = excluded.watched,
           updated_at = excluded.updated_at,
           name = excluded.name,
           image = excluded.image,
           container_extension = excluded.container_extension,
           series_id = excluded.series_id,
           hh_progress = excluded.hh_progress,
           hh_progress_fp = excluded.hh_progress_fp,
           hh_watched = excluded.hh_watched,
           hh_identity = excluded.hh_identity`
      )
      .run(
        row.sourceId,
        row.kind,
        row.itemId,
        row.positionSecs,
        row.durationSecs,
        row.watched ? 1 : 0,
        row.updatedAt,
        row.name,
        row.image,
        row.ext,
        row.seriesId,
        row.hhProgress,
        row.hhProgressFp,
        row.hhWatched,
        row.hhIdentity
      )
  },

  remove(sourceId, kind, itemId) {
    getDb()
      .prepare('DELETE FROM watch_progress WHERE source_id = ? AND kind = ? AND item_id = ?')
      .run(sourceId, kind, itemId)
  }
}
