/**
 * Typed repository for library_items: the video files on disk shown in the
 * Bibliothèque. Filled by finished downloads / recordings, the one-time
 * backfill from download_history and the folder scan ("Actualiser").
 */

import path from 'path'
import type { LibraryItem, LibraryKind, LibrarySource, MediaTracks } from '@shared/index'
import { languageTagsFor, languagesFromTracks } from '@shared/languages'
import { pathKey } from '../library/libraryLogic'
import { getDb } from './db'
import { listCompletedSources } from './downloadsRepo'

interface LibraryRow {
  id: number
  kind: LibraryKind
  source: LibrarySource
  stream_id: number | null
  series_id: number | null
  series_name: string | null
  season: number | null
  episode: number | null
  title: string
  image: string | null
  file_path: string
  size_bytes: number | null
  container_extension: string | null
  added_at: number
  tracks_json?: string | null
  probe_audio?: string | null
  probe_subfr?: number | null
}

function parseTracks(json: string | null | undefined): MediaTracks | null {
  if (!json) return null
  try {
    const t = JSON.parse(json) as MediaTracks
    return Array.isArray(t.audio) && Array.isArray(t.subtitles) ? t : null
  } catch {
    return null
  }
}

function mapRow(r: LibraryRow): LibraryItem {
  // Tags of the title, then of the file name ("Dune.2021.MULTi.1080p.mkv");
  // the tracks read from the file win when they tell.
  const tags = languageTagsFor(r.title, path.basename(r.file_path))
  return {
    id: r.id,
    kind: r.kind,
    source: r.source,
    streamId: r.stream_id,
    seriesId: r.series_id,
    seriesName: r.series_name,
    season: r.season,
    episode: r.episode,
    title: r.title,
    image: r.image,
    filePath: r.file_path,
    sizeBytes: r.size_bytes,
    addedAt: r.added_at,
    containerExtension: r.container_extension,
    tracks: parseTracks(r.tracks_json),
    langAudio: (r.probe_audio ?? tags.audio) as LibraryItem['langAudio'],
    subFr: r.probe_subfr != null ? r.probe_subfr === 1 : tags.subFr
  }
}

export type NewLibraryItem = Omit<LibraryItem, 'id' | 'addedAt'> & { addedAt?: number }

/** Insert, or update the entry of the same file (idempotent). */
export function upsertLibraryItem(item: NewLibraryItem): LibraryItem {
  const db = getDb()
  const existing = findLibraryItemByPath(item.filePath)
  if (existing) {
    db.prepare(
      `UPDATE library_items SET kind = ?, source = ?, stream_id = ?, series_id = ?, series_name = ?,
         season = ?, episode = ?, title = ?, image = ?, size_bytes = ?, container_extension = ?,
         -- Another file under the same name (re-download): read its tracks again.
         probed_at = CASE WHEN size_bytes IS ? THEN probed_at ELSE NULL END,
         probe_attempts = CASE WHEN size_bytes IS ? THEN probe_attempts ELSE 0 END
       WHERE id = ?`
    ).run(
      item.kind,
      item.source,
      item.streamId,
      item.seriesId,
      item.seriesName,
      item.season,
      item.episode,
      item.title,
      item.image,
      item.sizeBytes,
      item.containerExtension,
      item.sizeBytes,
      item.sizeBytes,
      existing.id
    )
    return getLibraryItem(existing.id)!
  }
  const info = db
    .prepare(
      `INSERT INTO library_items
         (kind, source, stream_id, series_id, series_name, season, episode, title, image,
          file_path, size_bytes, container_extension, added_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      item.kind,
      item.source,
      item.streamId,
      item.seriesId,
      item.seriesName,
      item.season,
      item.episode,
      item.title,
      item.image,
      item.filePath,
      item.sizeBytes,
      item.containerExtension,
      item.addedAt ?? Date.now()
    )
  return getLibraryItem(Number(info.lastInsertRowid))!
}

/** Adds to each entry the source its file was downloaded from, when recorded. */
function withSources(items: LibraryItem[], paths?: string[]): LibraryItem[] {
  const sources = new Map(listCompletedSources(paths).map((r) => [pathKey(r.path), r.sourceId]))
  return items.map((item) => {
    const sourceId = sources.get(pathKey(item.filePath))
    return sourceId ? { ...item, sourceId } : item
  })
}

/** Most recently added first. */
export function listLibraryItems(): LibraryItem[] {
  const rows = getDb()
    .prepare('SELECT * FROM library_items ORDER BY added_at DESC, id DESC')
    .all() as LibraryRow[]
  return withSources(rows.map(mapRow))
}

export function getLibraryItem(id: number): LibraryItem | null {
  const row = getDb().prepare('SELECT * FROM library_items WHERE id = ?').get(id) as
    LibraryRow | undefined
  return row ? withSources([mapRow(row)], [row.file_path])[0]! : null
}

/** Most recent entry of a catalogue movie or episode (by its stream id). */
export function findLibraryItemByStream(
  streamId: number,
  kind: 'movie' | 'episode'
): LibraryItem | null {
  const row = getDb()
    .prepare(
      'SELECT * FROM library_items WHERE stream_id = ? AND kind = ? ORDER BY added_at DESC, id DESC LIMIT 1'
    )
    .get(streamId, kind) as LibraryRow | undefined
  return row ? mapRow(row) : null
}

/** Entry of a file, compared directly in SQL (case-insensitive on Windows, O(1) lookup). */
export function findLibraryItemByPath(filePath: string): LibraryItem | null {
  const db = getDb()
  const resolved = path.resolve(filePath)
  const exact = db
    .prepare('SELECT * FROM library_items WHERE file_path = ? OR file_path = ? LIMIT 1')
    .get(filePath, resolved) as LibraryRow | undefined
  if (exact) return mapRow(exact)
  if (process.platform === 'win32') {
    const ci = db
      .prepare(
        'SELECT * FROM library_items WHERE lower(file_path) = lower(?) OR lower(file_path) = lower(?) LIMIT 1'
      )
      .get(filePath, resolved) as LibraryRow | undefined
    if (ci) return mapRow(ci)
  }
  return null
}

/** Run multiple library repository mutations in a single atomic SQLite transaction. */
export function runLibraryTransaction<T>(fn: () => T): T {
  return getDb().transaction(fn)()
}

export function removeLibraryItems(ids: number[]): void {
  if (ids.length === 0) return
  const db = getDb()
  const del = db.prepare('DELETE FROM library_items WHERE id = ?')
  db.transaction((list: number[]) => {
    for (const id of list) del.run(id)
  })(ids)
}

export function updateLibraryItemSize(id: number, sizeBytes: number): void {
  getDb().prepare('UPDATE library_items SET size_bytes = ? WHERE id = ?').run(sizeBytes, id)
}

/** Library movies and episodes that still lack a poster image. */
export function listItemsMissingImage(): {
  id: number
  kind: 'movie' | 'episode'
  filePath: string
}[] {
  return getDb()
    .prepare(
      `SELECT id, kind, file_path AS filePath FROM library_items
       WHERE kind IN ('movie', 'episode') AND (image IS NULL OR image = '')
       ORDER BY added_at DESC, id DESC`
    )
    .all() as { id: number; kind: 'movie' | 'episode'; filePath: string }[]
}

/** Persist a poster URL resolved in the background (e.g. via IMDb/TMDB). */
export function updateLibraryItemImage(id: number, image: string): void {
  getDb().prepare('UPDATE library_items SET image = ? WHERE id = ?').run(image, id)
}

/** Small flags of the Bibliothèque (e.g. the one-time backfill is done). */
export function getLibraryFlag(key: string): string | null {
  const row = getDb().prepare('SELECT value FROM library_meta WHERE key = ?').get(key) as
    { value: string } | undefined
  return row?.value ?? null
}

export function setLibraryFlag(key: string, value: string): void {
  getDb()
    .prepare(
      `INSERT INTO library_meta (key, value) VALUES (?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value`
    )
    .run(key, value)
}

// --- tracks read from the files (background probe, see library/libraryProbe) ---

/** Files whose tracks are still unknown (newest first), skipping repeated failures. */
export function listItemsToProbe(maxAttempts: number): { id: number; filePath: string }[] {
  return getDb()
    .prepare(
      `SELECT id, file_path AS filePath FROM library_items
       WHERE probed_at IS NULL AND probe_attempts < ?
       ORDER BY added_at DESC, id DESC`
    )
    .all(maxAttempts) as { id: number; filePath: string }[]
}

/** Store the tracks of a file and the language they imply (wins over the title tags). */
export function saveLibraryTracks(id: number, tracks: MediaTracks): void {
  const langs = languagesFromTracks(tracks)
  getDb()
    .prepare(
      `UPDATE library_items SET tracks_json = ?, probe_audio = ?, probe_subfr = ?, probed_at = ?
       WHERE id = ?`
    )
    .run(
      JSON.stringify(tracks),
      langs.audio,
      langs.subFr == null ? null : langs.subFr ? 1 : 0,
      Date.now(),
      id
    )
}

/** The file could not be read (missing, offline NAS, not a video): try again later, a few times. */
export function markLibraryProbeFailed(id: number): void {
  getDb()
    .prepare('UPDATE library_items SET probe_attempts = probe_attempts + 1 WHERE id = ?')
    .run(id)
}
