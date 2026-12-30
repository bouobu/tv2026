/**
 * A database that already has history, opened by this version: what was watched, the
 * « Vu » marks and the favourites must come through the app's own migration code, and
 * the player must be able to save on top of them. From the first two schemas of the household
 * sync (16 and 17), which test databases already have; `migrateReleased.test.ts` starts from
 * the published version's (15).
 * Needs the real database.
 */
import { mkdtempSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import Database from 'better-sqlite3'
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest'

const root = mkdtempSync(join(tmpdir(), 'tv2026-migrate-history-'))
let dir = root
vi.mock('electron', () => ({ app: { getPath: () => dir } }))

const { initDatabase, closeDatabase, getDb } = await import('../../../src/main/store/db')
const { MIGRATIONS, LATEST_VERSION } = await import('../../../src/main/store/schema')
const repo = await import('../../../src/main/store/progressRepo')
const liveFavourites = await import('../../../src/main/store/householdFavouritesRepo')

const ACC = 'a1b2c3d4e5f6a1b2c3d4e5f6'
const HELD = '{"pos":754500,"dur":5400123,"title":"Le Film","at":1767000000000}'

/** A database as a version at schema `version` left it, with history and favourites. */
function seed(version: 16 | 17): void {
  dir = mkdtempSync(join(root, `v${version}-`))
  const conn = new Database(join(dir, 'tv2026.db'))
  conn.pragma('foreign_keys = OFF') // as migrate() does while it rebuilds tables
  for (const m of MIGRATIONS.filter((x) => x.version <= version)) conn.exec(m.up)
  conn.pragma(`user_version = ${version}`)
  const row = conn.prepare(
    `INSERT INTO watch_progress
       (source_id, kind, item_id, position_secs, duration_secs, watched, updated_at, name, image, container_extension, series_id)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  )
  row.run('default', 'movie', 7, 754.5, 5400.123, 0, 1767000000000, 'Le Film', 'p.jpg', 'mkv', null)
  row.run('default', 'movie', 8, 0, 6000, 1, 1767000001000, 'Vu', null, 'mp4', null)
  row.run('second', 'series', 301, 120, 2700, 0, 1767000002000, 'S01E01', null, 'mkv', 30)
  row.run('default', 'live', 55, 0, null, 0, 1767000003000, 'Chaîne', 'c.png', null, null)
  if (version === 17) {
    // What a household already wrote on the film being watched.
    conn
      .prepare(
        `UPDATE watch_progress SET hh_progress = ?, hh_progress_fp = ? WHERE kind = 'movie' AND item_id = 7`
      )
      .run(HELD, '754.5|5400.123')
  }
  conn
    .prepare(
      `INSERT INTO favorites (source_id, kind, item_id, name, added_at) VALUES ('default', 'live', 55, 'Chaîne', 1767000000000)`
    )
    .run()
  conn
    .prepare(
      `INSERT INTO favorites (source_id, kind, item_id, name, added_at) VALUES ('default', 'movie', 7, 'Le Film', 1767000000500)`
    )
    .run()
  conn.close()
}

interface Row {
  source_id: string
  kind: string
  item_id: number
  position_secs: number
  duration_secs: number | null
  watched: number
  updated_at: number
  name: string
  hh_progress: string | null
  hh_progress_fp: string | null
  hh_watched: string | null
  hh_identity: string | null
}

const history = (): Row[] =>
  getDb()
    .prepare(
      `SELECT source_id, kind, item_id, position_secs, duration_secs, watched, updated_at, name,
              hh_progress, hh_progress_fp, hh_watched, hh_identity
         FROM watch_progress ORDER BY updated_at`
    )
    .all() as Row[]

describe('a database that already has history, opened by this version', () => {
  afterEach(() => {
    closeDatabase()
    repo.onProgressAccount(null)
  })

  afterAll(() => {
    rmSync(root, { recursive: true, force: true })
  })

  for (const version of [16, 17] as const) {
    it(`keeps every row from schema ${version}, and the player saves on top of them`, () => {
      seed(version)
      initDatabase()
      expect(getDb().pragma('user_version', { simple: true })).toBe(LATEST_VERSION)

      const held = version === 17
      expect(history()).toEqual([
        {
          source_id: 'default',
          kind: 'movie',
          item_id: 7,
          position_secs: 754.5,
          duration_secs: 5400.123,
          watched: 0,
          updated_at: 1767000000000,
          name: 'Le Film',
          hh_progress: held ? HELD : null,
          hh_progress_fp: held ? '754.5|5400.123' : null,
          hh_watched: null,
          hh_identity: null
        },
        {
          source_id: 'default',
          kind: 'movie',
          item_id: 8,
          position_secs: 0,
          duration_secs: 6000,
          watched: 1,
          updated_at: 1767000001000,
          name: 'Vu',
          hh_progress: null,
          hh_progress_fp: null,
          hh_watched: null,
          hh_identity: null
        },
        {
          source_id: 'second',
          kind: 'series',
          item_id: 301,
          position_secs: 120,
          duration_secs: 2700,
          watched: 0,
          updated_at: 1767000002000,
          name: 'S01E01',
          hh_progress: null,
          hh_progress_fp: null,
          hh_watched: null,
          hh_identity: null
        },
        {
          source_id: 'default',
          kind: 'live',
          item_id: 55,
          position_secs: 0,
          duration_secs: null,
          watched: 0,
          updated_at: 1767000003000,
          name: 'Chaîne',
          hh_progress: null,
          hh_progress_fp: null,
          hh_watched: null,
          hh_identity: null
        }
      ])
      // The favourites, with the two columns of the household (schema 19) empty on each.
      const favourites = getDb()
        .prepare(
          'SELECT kind, item_id, name, added_at, hh, hh_identity FROM favorites ORDER BY kind'
        )
        .all()
      expect(favourites).toEqual([
        {
          kind: 'live',
          item_id: 55,
          name: 'Chaîne',
          added_at: 1767000000000,
          hh: null,
          hh_identity: null
        },
        {
          kind: 'movie',
          item_id: 7,
          name: 'Le Film',
          added_at: 1767000000500,
          hh: null,
          hh_identity: null
        }
      ])
      // The household sync reads the channel, and only it, as it found it.
      expect(liveFavourites.householdLiveFavourites.all()).toEqual([
        { sourceId: 'default', itemId: 55, addedAt: 1767000000000, hh: null, identity: null }
      ])
      // Its first telling is written on the old row, and stays.
      liveFavourites.householdLiveFavourites.keep(
        'default',
        55,
        '{"pos":0,"at":1767000000000}',
        ACC
      )
      expect(
        getDb().prepare(`SELECT hh, hh_identity FROM favorites WHERE kind = 'live'`).get()
      ).toEqual({ hh: '{"pos":0,"at":1767000000000}', hh_identity: ACC })

      // The household sync reads them (films and episodes), as it found them.
      const media = repo.householdMedia.all()
      expect(media.map((r) => [r.sourceId, r.kind, r.itemId]).sort()).toEqual([
        ['default', 'movie', 7],
        ['default', 'movie', 8],
        ['second', 'series', 301]
      ])
      expect(media.find((r) => r.itemId === 7)).toMatchObject({
        positionSecs: 754.5,
        hhProgress: held ? HELD : null,
        hhIdentity: null
      })

      // The player goes on with the film: the save lands on the old row and notes the account.
      repo.onProgressAccount(() => ACC)
      repo.saveProgress({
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
      const film = history().find((r) => r.kind === 'movie' && r.item_id === 7)
      expect(film).toMatchObject({
        position_secs: 900,
        hh_progress: held ? HELD : null,
        hh_identity: ACC
      })
      expect(history()).toHaveLength(4)
    })
  }
})
