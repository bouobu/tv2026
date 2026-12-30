/**
 * Resume points and « Vu » marks in SQLite as the household sync reads and writes them
 * (migration 17). Needs the real database.
 */
import { mkdtempSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { SyncEngine } from '@main/household/engine'
import {
  ResumeSource,
  WatchedSource,
  encodeProgress,
  mediaKey,
  type MediaRow
} from '@main/household/media'
import { MemoryRecordStore, SyncTypes, type SyncRecord } from '@main/household/records'

const dir = mkdtempSync(join(tmpdir(), 'tv2026-mediarepo-'))
vi.mock('electron', () => ({ app: { getPath: () => dir } }))

const { initDatabase, closeDatabase, getDb } = await import('../../../src/main/store/db')
const repo = await import('../../../src/main/store/progressRepo')

const ACC = 'a1b2c3d4e5f6a1b2c3d4e5f6'
const FILM = mediaKey('movie', ACC, 7)

const film = (over: Partial<MediaRow> = {}): MediaRow => ({
  sourceId: 'default',
  kind: 'movie',
  itemId: 7,
  positionSecs: 754.5,
  durationSecs: 5400.123,
  watched: false,
  updatedAt: 1767000000000,
  name: 'Le Film',
  image: 'https://img.example/p.jpg',
  ext: 'mkv',
  seriesId: null,
  hhProgress: '{"pos":754500}',
  hhProgressFp: '754.5|5400.123',
  hhWatched: null,
  hhIdentity: ACC,
  ...over
})

const watch = (itemId: number, positionSecs: number, watched = false): void =>
  repo.saveProgress({
    sourceId: 'default',
    kind: 'movie',
    itemId,
    positionSecs,
    durationSecs: null,
    watched,
    name: 'Le Film',
    image: null,
    containerExtension: null,
    seriesId: null
  })

describe('watch_progress, as the household sync sees it', () => {
  beforeAll(() => {
    initDatabase()
  })

  beforeEach(() => {
    getDb().exec('DELETE FROM watch_progress')
    repo.onProgressWritten(null)
    repo.onProgressAccount(null)
  })

  afterAll(() => {
    closeDatabase()
    rmSync(dir, { recursive: true, force: true })
  })

  it('writes a row exactly as given, and reads it back', () => {
    repo.householdMedia.put(film())
    expect(repo.householdMedia.get('default', 'movie', 7)).toEqual(film())
    // Unlike the player's save, an empty field does empty the column.
    const bare = film({
      durationSecs: null,
      image: null,
      ext: null,
      hhProgress: null,
      hhProgressFp: null
    })
    repo.householdMedia.put(bare)
    expect(repo.householdMedia.get('default', 'movie', 7)).toEqual(bare)
    expect(repo.householdMedia.get('default', 'series', 7)).toBeNull()
    repo.householdMedia.remove('default', 'movie', 7)
    expect(repo.householdMedia.all()).toEqual([])
  })

  it('writes several rows as one: all of them, or none when one fails', () => {
    const batch = repo.householdMedia.batch!
    expect(
      batch(() => {
        repo.householdMedia.put(film())
        repo.householdMedia.put(film({ itemId: 8 }))
        return 'done'
      })
    ).toBe('done')
    expect(repo.householdMedia.all()).toHaveLength(2)
    expect(() =>
      batch(() => {
        repo.householdMedia.put(film({ itemId: 9 }))
        throw new Error('the accounts cannot be read')
      })
    ).toThrow('the accounts cannot be read')
    expect(repo.householdMedia.get('default', 'movie', 9)).toBeNull()
    expect(repo.householdMedia.all()).toHaveLength(2)
  })

  it('lists every film and episode, however many, and no live channel', () => {
    const insert = getDb().prepare(
      `INSERT INTO watch_progress (source_id, kind, item_id, position_secs, watched, updated_at, name)
       VALUES ('default', ?, ?, 120, 0, ?, 'x')`
    )
    getDb().transaction(() => {
      for (let i = 1; i <= 2500; i++) insert.run(i % 2 ? 'movie' : 'series', i, i)
      insert.run('live', 9001, 1)
    })()
    const all = repo.householdMedia.all()
    expect(all).toHaveLength(2500)
    expect(all.some((r) => (r.kind as string) === 'live')).toBe(false)
    expect(all[0]).toMatchObject({ hhProgress: null, hhProgressFp: null, hhWatched: null })
    // The screens' own list stays short.
    expect(repo.listProgress()).toHaveLength(2000)
  })

  it('keeps the household’s texts when the player saves over the row', () => {
    repo.householdMedia.put(film({ hhWatched: '{"at":1}' }))
    watch(7, 900)
    expect(repo.householdMedia.get('default', 'movie', 7)).toMatchObject({
      positionSecs: 900,
      durationSecs: 5400.123,
      hhProgress: '{"pos":754500}',
      hhProgressFp: '754.5|5400.123',
      hhWatched: '{"at":1}'
    })
  })

  it('tells when the player or a screen changed a film, not when the household did', () => {
    let told = 0
    repo.onProgressWritten(() => void told++)
    watch(7, 900)
    expect(told).toBe(1)
    repo.removeProgress('movie', 7, 'default')
    expect(told).toBe(2)
    repo.householdMedia.put(film())
    repo.householdMedia.remove('default', 'movie', 7)
    expect(told).toBe(2)
    repo.saveProgress({
      sourceId: 'default',
      kind: 'live',
      itemId: 5,
      positionSecs: 0,
      durationSecs: null,
      watched: false,
      name: 'Chaîne',
      image: null,
      containerExtension: null,
      seriesId: null
    })
    expect(told, 'a live channel is not shared').toBe(2)
    // A listener that fails never keeps the player from saving.
    repo.onProgressWritten(() => {
      throw new Error('household')
    })
    watch(8, 300)
    expect(repo.householdMedia.get('default', 'movie', 8)?.positionSecs).toBe(300)
  })

  it('takes a film off the resume list without un-marking what the household has seen', () => {
    // « Vu » for the household, started again here.
    repo.householdMedia.put(film({ hhWatched: '{"at":1}' }))
    repo.removeProgress('movie', 7, 'default', { resumeOnly: true })
    expect(repo.householdMedia.get('default', 'movie', 7)).toMatchObject({
      watched: true,
      positionSecs: 0,
      hhProgress: null,
      hhProgressFp: null,
      hhWatched: '{"at":1}'
    })
    // No mark: the row goes. And removing with no condition always removes it.
    repo.householdMedia.put(film({ itemId: 8 }))
    repo.removeProgress('movie', 8, 'default', { resumeOnly: true })
    expect(repo.householdMedia.get('default', 'movie', 8)).toBeNull()
    repo.removeProgress('movie', 7, 'default')
    expect(repo.householdMedia.all()).toEqual([])
  })

  it('says which account a film was watched on, and starts anew a row another provider left', () => {
    const OTHER = 'ffffffffffffffffffffffff'
    let account: string | null = ACC
    repo.onProgressAccount((sourceId) => (sourceId === 'default' ? account : null))
    watch(7, 300)
    expect(repo.householdMedia.get('default', 'movie', 7)?.hhIdentity).toBe(ACC)
    // The household's texts of that film, then more of it watched: they stay.
    repo.householdMedia.put(film({ hhWatched: '{"at":1}' }))
    watch(7, 400)
    expect(repo.householdMedia.get('default', 'movie', 7)).toMatchObject({
      hhIdentity: ACC,
      hhProgress: '{"pos":754500}',
      hhWatched: '{"at":1}',
      image: 'https://img.example/p.jpg'
    })
    // The account can't be read for a moment: the row keeps what it said.
    account = null
    watch(7, 450)
    expect(repo.householdMedia.get('default', 'movie', 7)).toMatchObject({
      hhIdentity: ACC,
      hhWatched: '{"at":1}'
    })
    // The connection was given another provider; its film 7 is another film.
    account = OTHER
    watch(7, 90)
    expect(repo.householdMedia.get('default', 'movie', 7)).toMatchObject({
      positionSecs: 90,
      hhIdentity: OTHER,
      hhProgress: null,
      hhProgressFp: null,
      hhWatched: null,
      image: null,
      ext: null,
      durationSecs: null
    })
    // A live channel says no account.
    repo.saveProgress({
      sourceId: 'default',
      kind: 'live',
      itemId: 3,
      positionSecs: 0,
      durationSecs: null,
      watched: false,
      name: 'Chaîne',
      image: null,
      containerExtension: null,
      seriesId: null
    })
    expect(
      getDb().prepare(`SELECT hh_identity FROM watch_progress WHERE kind = 'live'`).get()
    ).toEqual({ hh_identity: null })
    // A lookup that throws never gets in the way of saving.
    repo.onProgressAccount(() => {
      throw new Error('the connections file cannot be read')
    })
    watch(9, 120)
    expect(repo.householdMedia.get('default', 'movie', 9)).toMatchObject({
      positionSecs: 120,
      hhIdentity: null
    })
  })

  it('notes, when the app starts, the account of what was watched before rows said one', () => {
    const OTHER = 'ffffffffffffffffffffffff'
    repo.householdMedia.put(film({ itemId: 1, hhIdentity: null }))
    repo.householdMedia.put(film({ itemId: 2, hhIdentity: null, kind: 'series' }))
    repo.householdMedia.put(film({ itemId: 3, hhIdentity: OTHER }))
    repo.householdMedia.put(film({ itemId: 4, hhIdentity: null, sourceId: 'second' }))
    repo.householdMedia.put(film({ itemId: 5, hhIdentity: null, sourceId: 'playlist' }))
    // A live channel says no account, and none is noted on it.
    repo.saveProgress({
      sourceId: 'default',
      kind: 'live',
      itemId: 55,
      positionSecs: 0,
      durationSecs: null,
      watched: false,
      name: 'Chaîne',
      image: null,
      containerExtension: null,
      seriesId: null
    })
    const asked: string[] = []
    const noted = repo.noteMissingAccounts((sourceId) => {
      asked.push(sourceId)
      return sourceId === 'default' ? ACC : sourceId === 'second' ? OTHER : null
    })
    expect(noted).toBe(3)
    expect(asked.sort(), 'each connection asked once').toEqual(['default', 'playlist', 'second'])
    const account = (sourceId: string, kind: 'movie' | 'series', itemId: number): unknown =>
      repo.householdMedia.get(sourceId, kind, itemId)?.hhIdentity
    expect(account('default', 'movie', 1)).toBe(ACC)
    expect(account('default', 'series', 2)).toBe(ACC)
    expect(account('default', 'movie', 3), 'a row that says its account keeps it').toBe(OTHER)
    expect(account('second', 'movie', 4)).toBe(OTHER)
    expect(account('playlist', 'movie', 5), 'no account there: left as it is').toBeNull()
    const live = getDb().prepare(`SELECT hh_identity FROM watch_progress WHERE kind = 'live'`).get()
    expect(live).toEqual({ hh_identity: null })
    // The next start asks only for the connection that still has rows saying none.
    asked.length = 0
    const again = repo.noteMissingAccounts((sourceId) => {
      asked.push(sourceId)
      return null
    })
    expect(again).toBe(0)
    expect(asked).toEqual(['playlist'])
  })

  it('moves to its new account what was watched on a connection edited in place, and nothing else', () => {
    const NEW = 'ffffffffffffffffffffffff'
    const THIRD = '0123456789abcdef01234567'
    repo.householdMedia.put(film({ itemId: 1 }))
    repo.householdMedia.put(film({ itemId: 2, hhIdentity: THIRD }))
    repo.householdMedia.put(film({ itemId: 3, sourceId: 'second' }))
    repo.householdMedia.put(film({ itemId: 4, hhIdentity: null }))
    repo.moveAccount('default', ACC, NEW)
    const account = (sourceId: string, itemId: number): unknown =>
      repo.householdMedia.get(sourceId, 'movie', itemId)?.hhIdentity
    expect(account('default', 1)).toBe(NEW)
    expect(account('default', 2), 'another provider’s row left there').toBe(THIRD)
    expect(account('second', 3), 'another connection').toBe(ACC)
    expect(account('default', 4)).toBeNull()
    // The rest of the row is untouched.
    expect(repo.householdMedia.get('default', 'movie', 1)).toEqual(
      film({ itemId: 1, hhIdentity: NEW })
    )
  })

  it('un-marks a film without removing the resume point the household has for it', () => {
    // « Vu » here, started again on another device.
    repo.householdMedia.put(
      film({
        watched: true,
        positionSecs: 300,
        hhWatched: '{"at":1}',
        hhProgress: 'x',
        hhProgressFp: '300|5400'
      })
    )
    repo.removeProgress('movie', 7, 'default', { markOnly: true })
    expect(repo.householdMedia.get('default', 'movie', 7)).toMatchObject({
      watched: false,
      positionSecs: 300,
      hhWatched: null,
      hhProgress: 'x',
      hhProgressFp: '300|5400'
    })
    // No resume point of the household: the row goes.
    repo.householdMedia.put(
      film({ itemId: 8, watched: true, hhWatched: '{"at":1}', hhProgress: null, hhProgressFp: null })
    )
    repo.removeProgress('movie', 8, 'default', { markOnly: true })
    expect(repo.householdMedia.get('default', 'movie', 8)).toBeNull()
  })

  it('carries a resume point from the household to the table and back, unchanged', async () => {
    const accounts = { identities: (): [string, string][] => [['default', ACC]] }
    const records = new MemoryRecordStore()
    let clock = 100_000
    const engine = new SyncEngine(
      records,
      [
        new ResumeSource(repo.householdMedia, accounts),
        new WatchedSource(repo.householdMedia, accounts)
      ],
      () => 'pc',
      () => clock++
    )
    const text = encodeProgress({
      pos: 1200500,
      dur: 2700123,
      title: 'Le Film',
      at: 1767000000001,
      ext: 'mkv',
      sub: null,
      parent: null,
      image: null,
      fin: false
    })
    const record: SyncRecord = {
      type: SyncTypes.PROGRESS,
      key: FILM,
      value: text,
      updatedAt: 9000,
      origin: 'box'
    }
    expect(await engine.merge([record])).toBe(true)
    expect(repo.getProgress('movie', 7, 'default')).toMatchObject({
      positionSecs: 1200.5,
      durationSecs: 2700.123,
      watched: false
    })
    expect(await engine.scan(), 'fractions of a second survive the table').toBe(false)
    expect(records.get(SyncTypes.PROGRESS, FILM)?.value).toBe(text)

    // Watched to the end here: « Vu » is sent, the resume point removed.
    watch(7, 0, true)
    expect(await engine.scan()).toBe(true)
    expect(records.get(SyncTypes.PROGRESS, FILM)?.value).toBeNull()
    expect(records.get(SyncTypes.WATCHED, FILM)?.value).toMatch(/^\{"at":\d+\}$/)
    expect(await engine.scan()).toBe(false)
  })
})
