/**
 * The database every user has today, that of the published version 0.39.3, opened by this
 * version. Its schema is read from `fixtures/schema-v0.39.3.sql`, written from that tag:
 * this branch's own list of migrations has no say in what the old database looks like.
 * Nothing that can't be recovered may be lost or altered: what was watched, the « Vu »
 * marks, the favourites, « Pas intéressé », the reminders, the downloads, the library.
 * Needs the real database.
 */
import { mkdtempSync, readFileSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import Database from 'better-sqlite3'
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const root = mkdtempSync(join(tmpdir(), 'tv2026-migrate-released-'))
let dir = root
vi.mock('electron', () => ({ app: { getPath: () => dir } }))

const { initDatabase, closeDatabase, getDb } = await import('../../../src/main/store/db')
const { LATEST_VERSION } = await import('../../../src/main/store/schema')
const progress = await import('../../../src/main/store/progressRepo')
const favourites = await import('../../../src/main/store/favoritesRepo')
const householdFavourites = await import('../../../src/main/store/householdFavouritesRepo')

const RELEASED = readFileSync(join(__dirname, '../fixtures/schema-v0.39.3.sql'), 'utf8')
const ACC = 'a1b2c3d4e5f6a1b2c3d4e5f6'
const T = 1767000000000

type Row = Record<string, string | number | null>

/** What the published version left: every table with something of the user's in it. */
const LEFT: Record<string, Row[]> = {
  settings: [{ key: 'theme', value: '"dark"' }],
  vod_categories: [
    { source_id: 'default', category_id: '1', category_name: 'Films', parent_id: 0, updated_at: T }
  ],
  vod_streams: [
    film('default', 7, 'FR - Le Film (2020)'),
    film('default', 8, 'Vu (2019)'),
    film('second', 7, 'Un autre film (2001)')
  ],
  series_categories: [
    { source_id: 'second', category_id: '2', category_name: 'Séries', parent_id: 0, updated_at: T }
  ],
  series: [
    {
      source_id: 'second',
      series_id: 30,
      name: 'La Série (2018)',
      cover: 's.jpg',
      rating: 7.5,
      category_id: '2',
      year: 2018,
      last_modified: T,
      plot: 'Résumé',
      genre: 'Drame',
      updated_at: T
    }
  ],
  live_categories: [
    { source_id: 'default', category_id: '3', category_name: 'TV', parent_id: 0, updated_at: T }
  ],
  live_streams: [
    {
      source_id: 'default',
      stream_id: 55,
      name: 'Chaîne',
      icon: 'c.png',
      number: 1,
      epg_channel_id: 'chaine.fr',
      category_id: '3',
      has_archive: 1,
      updated_at: T
    }
  ],
  watch_progress: [
    seen('default', 'movie', 7, 754.5, 5400.123, 0, T, 'Le Film', null),
    seen('default', 'movie', 8, 0, 6000, 1, T + 1000, 'Vu', null),
    // The same number under another provider: another film.
    seen('second', 'movie', 7, 60, null, 0, T + 2000, 'Un autre film', null),
    seen('second', 'series', 301, 120, 2700, 0, T + 3000, 'S01E01', 30),
    seen('second', 'series', 302, 0, 2700, 1, T + 4000, 'S01E02', 30),
    seen('default', 'live', 55, 0, null, 0, T + 5000, 'Chaîne', null)
  ],
  favorites: [
    star('default', 'movie', 7, 'Le Film', 'mkv', '1', T + 1),
    star('second', 'series', 30, 'La Série', null, '2', T + 2),
    star('default', 'live', 55, 'Chaîne', null, '3', T + 3),
    // No longer in the catalogue: kept all the same.
    star('second', 'live', 99, 'Chaîne partie', null, null, T + 4)
  ],
  reco_dismissed: [{ source_id: 'default', kind: 'movie', item_id: 8, dismissed_at: T }],
  programme_reminders: [
    {
      id: 4,
      stream_id: 55,
      channel_name: 'Chaîne',
      channel_icon: null,
      epg_id: null,
      title: 'Le Journal',
      description: null,
      start_secs: 1767100000,
      end_secs: 1767103600,
      lead_secs: 300,
      mode: 'record',
      status: 'scheduled',
      file_path: null,
      created_at: T,
      updated_at: T,
      source_id: 'default'
    }
  ],
  download_queue: [
    {
      id: 2,
      stream_id: 7,
      name: 'Le Film',
      file_name: 'Le Film.mkv',
      dest_path: 'films/Le Film.mkv',
      container_extension: 'mkv',
      status: 'paused',
      total_bytes: 1000,
      received_bytes: 400,
      queue_position: 1,
      error: null,
      created_at: T,
      updated_at: T,
      kind: 'movie',
      image: 'p.jpg',
      series_id: null,
      series_name: null,
      season: null,
      episode_num: null,
      source_id: 'default'
    }
  ],
  download_history: [
    {
      id: 3,
      stream_id: 8,
      name: 'Vu',
      file_name: 'Vu.mkv',
      dest_path: 'films/Vu.mkv',
      total_bytes: 2000,
      status: 'completed',
      completed_at: T,
      kind: 'movie',
      source_id: 'default'
    }
  ],
  library_items: [
    {
      id: 5,
      kind: 'movie',
      source: 'download',
      stream_id: 8,
      title: 'Vu',
      file_path: 'films/Vu.mkv',
      size_bytes: 2000,
      container_extension: 'mkv',
      added_at: T,
      source_id: 'default',
      probe_audio: 'fr',
      probed_at: T,
      probe_attempts: 1
    }
  ]
}

function film(source: string, id: number, name: string): Row {
  return {
    source_id: source,
    stream_id: id,
    name,
    stream_icon: 'p.jpg',
    rating: 8,
    container_extension: 'mkv',
    category_id: source === 'default' ? '1' : null,
    year: 2020,
    added_at: T,
    updated_at: T
  }
}

function seen(
  source: string,
  kind: string,
  id: number,
  position: number,
  duration: number | null,
  watched: number,
  at: number,
  name: string,
  series: number | null
): Row {
  return {
    source_id: source,
    kind,
    item_id: id,
    position_secs: position,
    duration_secs: duration,
    watched,
    updated_at: at,
    name,
    image: 'p.jpg',
    container_extension: 'mkv',
    series_id: series
  }
}

function star(
  source: string,
  kind: string,
  id: number,
  name: string,
  ext: string | null,
  category: string | null,
  at: number
): Row {
  return {
    source_id: source,
    kind,
    item_id: id,
    name,
    image: 'p.jpg',
    container_extension: ext,
    category_id: category,
    added_at: at
  }
}

/** The rows of a table, read by the columns the published version wrote. */
function rowsOf(conn: Database.Database, table: string): unknown[] {
  const columns = Object.keys(LEFT[table]![0]!).join(', ')
  return conn.prepare(`SELECT ${columns} FROM ${table} ORDER BY rowid`).all()
}

describe('the database of the published version, opened by this one', () => {
  beforeEach(() => {
    dir = mkdtempSync(join(root, 'db-'))
    const conn = new Database(join(dir, 'tv2026.db'))
    conn.pragma('journal_mode = WAL') // as the app leaves it
    conn.exec(RELEASED)
    for (const [table, rows] of Object.entries(LEFT)) {
      for (const row of rows) {
        const columns = Object.keys(row)
        conn
          .prepare(
            `INSERT INTO ${table} (${columns.join(', ')}) VALUES (${columns.map((c) => `@${c}`).join(', ')})`
          )
          .run(row)
      }
    }
    // The starting point is the published schema, holding all of it.
    expect(conn.pragma('user_version', { simple: true })).toBe(15)
    for (const table of Object.keys(LEFT)) expect(rowsOf(conn, table)).toEqual(LEFT[table])
    conn.close()
  })

  afterEach(() => {
    closeDatabase()
    progress.onProgressAccount(null)
  })

  afterAll(() => {
    rmSync(root, { recursive: true, force: true })
  })

  it('brings it to the current schema with every row of the user as it was', () => {
    initDatabase()
    expect(getDb().pragma('user_version', { simple: true })).toBe(LATEST_VERSION)
    for (const table of Object.keys(LEFT)) {
      expect(rowsOf(getDb(), table), table).toEqual(LEFT[table])
    }
    expect(getDb().pragma('integrity_check', { simple: true })).toBe('ok')
    expect(getDb().pragma('foreign_key_check')).toEqual([])
  })

  it('shows the resume points, the « Vu » marks and the favourites', () => {
    initDatabase()
    expect(progress.listProgress()).toHaveLength(6)
    expect(progress.getProgress('movie', 7)).toMatchObject({ positionSecs: 754.5, watched: false })
    expect(progress.getProgress('movie', 8)).toMatchObject({ watched: true })
    expect(progress.getProgress('series', 301, 'second')).toMatchObject({
      positionSecs: 120,
      seriesId: 30
    })
    expect(progress.getProgress('series', 302, 'second')).toMatchObject({ watched: true })
    const starred = (kind: 'movie' | 'series' | 'live'): unknown[] =>
      favourites.listFavorites(kind).map((f) => [f.sourceId, f.itemId, f.available])
    expect(starred('movie')).toEqual([['default', 7, true]])
    expect(starred('series')).toEqual([['second', 30, true]])
    expect(starred('live')).toEqual([
      ['second', 99, false],
      ['default', 55, true]
    ])
  })

  it('has nothing told to a household, and takes the accounts without touching the rest', () => {
    initDatabase()
    const media = progress.householdMedia.all()
    expect(media).toHaveLength(5)
    for (const row of media) {
      expect(row).toMatchObject({ hhProgress: null, hhWatched: null, hhIdentity: null })
    }
    // As the app does when it starts: only the connection it can read is noted.
    const lookup = (sourceId: string): string | null => (sourceId === 'default' ? ACC : null)
    expect(progress.noteMissingAccounts(lookup)).toBe(2)
    expect(householdFavourites.noteMissingFavouriteAccounts(lookup)).toBe(2)
    expect(rowsOf(getDb(), 'watch_progress')).toEqual(LEFT.watch_progress)
    expect(rowsOf(getDb(), 'favorites')).toEqual(LEFT.favorites)
  })

  it('is saved on top of by the player, and opens the same a second time', () => {
    initDatabase()
    progress.onProgressAccount(() => ACC)
    progress.saveProgress({
      sourceId: 'default',
      kind: 'movie',
      itemId: 7,
      positionSecs: 900,
      durationSecs: 5400.123,
      watched: false,
      name: 'Le Film',
      image: null,
      containerExtension: null,
      seriesId: null
    })
    closeDatabase()
    initDatabase()
    expect(progress.getProgress('movie', 7)).toMatchObject({ positionSecs: 900, image: 'p.jpg' })
    expect(progress.listProgress()).toHaveLength(6)
    expect(rowsOf(getDb(), 'favorites')).toEqual(LEFT.favorites)
  })
})
