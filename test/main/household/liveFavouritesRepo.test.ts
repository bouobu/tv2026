/**
 * Favourite channels in SQLite as the household sync reads and writes them (migration 19).
 * Needs the real database.
 */
import { mkdtempSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { SyncEngine } from '@main/household/engine'
import { LiveFavSource, liveFavKey } from '@main/household/liveFavourites'
import { MemoryRecordStore, SyncTypes, type SyncRecord } from '@main/household/records'

const dir = mkdtempSync(join(tmpdir(), 'tv2026-livefavrepo-'))
vi.mock('electron', () => ({ app: { getPath: () => dir } }))

const { initDatabase, closeDatabase, getDb } = await import('../../../src/main/store/db')
const favorites = await import('../../../src/main/store/favoritesRepo')
const liveRepo = await import('../../../src/main/store/liveFavouritesRepo')
const store = liveRepo.householdLiveFavourites

const ACC = 'a1b2c3d4e5f6a1b2c3d4e5f6'
const OTHER = 'ffffffffffffffffffffffff'

function channel(streamId: number, name: string, sourceId = 'default'): void {
  getDb()
    .prepare(
      `INSERT INTO live_streams (source_id, stream_id, name, icon, number, epg_channel_id, category_id, has_archive, updated_at)
       VALUES (?, ?, ?, ?, NULL, NULL, NULL, 0, 1)`
    )
    .run(sourceId, streamId, name, `https://img.example/${streamId}.png`)
}

const star = (
  itemId: number,
  addedAt: number,
  kind: 'live' | 'movie' = 'live',
  sourceId = 'default'
): void => favorites.addFavorite({ kind, itemId, name: `Chaîne ${itemId}`, addedAt, sourceId })

const rec = (key: string, value: string | null, updatedAt = 50): SyncRecord => ({
  type: SyncTypes.LIVE_FAVORITE,
  key,
  value,
  updatedAt,
  origin: 'box'
})

function device(): { records: MemoryRecordStore; engine: SyncEngine; shown: { n: number } } {
  const records = new MemoryRecordStore()
  const shown = { n: 0 }
  let clock = 1000
  const engine = new SyncEngine(
    records,
    [new LiveFavSource(store, { identities: () => [['default', ACC]] }, () => void shown.n++)],
    () => 'pc',
    () => clock++
  )
  return { records, engine, shown }
}

describe('favourite channels, as the household sync sees them', () => {
  beforeAll(() => {
    initDatabase()
  })

  beforeEach(() => {
    getDb().exec('DELETE FROM favorites; DELETE FROM live_streams')
    favorites.onLiveFavouriteWritten(null)
    favorites.onLiveFavouriteAccount(null)
  })

  afterAll(() => {
    closeDatabase()
    rmSync(dir, { recursive: true, force: true })
  })

  it('reads every favourite channel and nothing else, with the household’s text', () => {
    star(1, 100)
    star(2, 200)
    star(9, 300, 'movie')
    expect(store.all().sort((a, b) => a.itemId - b.itemId)).toEqual([
      { sourceId: 'default', itemId: 1, addedAt: 100, hh: null, identity: null },
      { sourceId: 'default', itemId: 2, addedAt: 200, hh: null, identity: null }
    ])
    store.keep('default', 2, '{"pos":4,"at":200}', ACC)
    expect(store.all().find((r) => r.itemId === 2)).toMatchObject({
      hh: '{"pos":4,"at":200}',
      identity: ACC
    })
    // The film of the same id is another row, left alone.
    star(2, 300, 'movie')
    store.remove('default', 2)
    expect(store.all().map((r) => r.itemId)).toEqual([1])
    expect(favorites.isFavorite('movie', 2)).toBe(true)
  })

  it('adds a favourite received under the name this PC’s catalogue gives the channel', () => {
    expect(
      store.put({
        sourceId: 'default',
        itemId: 5,
        addedAt: 700,
        hh: '{"pos":0,"at":700}',
        identity: ACC
      }),
      'not in the catalogue yet: it waits'
    ).toBe(false)
    expect(store.all()).toEqual([])

    channel(5, 'Arte')
    expect(
      store.put({
        sourceId: 'default',
        itemId: 5,
        addedAt: 700,
        hh: '{"pos":0,"at":700}',
        identity: ACC
      })
    ).toBe(true)
    expect(favorites.listFavorites('live')).toMatchObject([
      {
        itemId: 5,
        name: 'Arte',
        image: 'https://img.example/5.png',
        categoryId: null,
        addedAt: 700,
        available: true
      }
    ])
    // Already here: only the household's text and the account change.
    expect(
      store.put({
        sourceId: 'default',
        itemId: 5,
        addedAt: 999,
        hh: '{"pos":3,"at":700}',
        identity: OTHER
      })
    ).toBe(true)
    expect(store.all()).toEqual([
      { sourceId: 'default', itemId: 5, addedAt: 700, hh: '{"pos":3,"at":700}', identity: OTHER }
    ])
  })

  it('keeps the household’s text when the screens star again a channel already starred', () => {
    star(1, 100)
    store.keep('default', 1, '{"pos":2,"at":100}', ACC)
    star(1, 500)
    expect(store.all()).toEqual([
      { sourceId: 'default', itemId: 1, addedAt: 100, hh: '{"pos":2,"at":100}', identity: ACC }
    ])
    // The same with the account known and unchanged.
    favorites.onLiveFavouriteAccount(() => ACC)
    star(1, 600)
    expect(store.all()).toEqual([
      { sourceId: 'default', itemId: 1, addedAt: 100, hh: '{"pos":2,"at":100}', identity: ACC }
    ])
  })

  it('notes the account a channel is starred on, and starts anew one another provider left there', () => {
    favorites.onLiveFavouriteAccount((sourceId) => (sourceId === 'default' ? ACC : null))
    star(1, 100)
    star(2, 100, 'live', 'playlist')
    star(3, 100, 'movie')
    expect(store.all().sort((a, b) => a.itemId - b.itemId)).toEqual([
      { sourceId: 'default', itemId: 1, addedAt: 100, hh: null, identity: ACC },
      { sourceId: 'playlist', itemId: 2, addedAt: 100, hh: null, identity: null }
    ])
    const film = getDb().prepare(`SELECT hh_identity FROM favorites WHERE kind = 'movie'`).get()
    expect(film, 'films say no account').toEqual({ hh_identity: null })
    // Told to the household; then the connection is given another provider, whose own
    // channel 1 is starred: not the old one's any more, and not yet told.
    store.keep('default', 1, '{"pos":2,"at":100}', ACC)
    favorites.onLiveFavouriteAccount(() => OTHER)
    star(1, 900)
    expect(store.all().find((r) => r.itemId === 1)).toEqual({
      sourceId: 'default',
      itemId: 1,
      addedAt: 900,
      hh: null,
      identity: OTHER
    })
    // An account that can't be read never gets in the way, and keeps what the row said.
    favorites.onLiveFavouriteAccount(() => {
      throw new Error('the connections file cannot be read')
    })
    star(1, 950)
    expect(store.all().find((r) => r.itemId === 1)).toMatchObject({ addedAt: 900, identity: OTHER })
  })

  it('notes, when the app starts, the account of the channels starred before rows said one', () => {
    star(1, 100)
    star(2, 100, 'live', 'second')
    star(3, 100, 'live', 'playlist')
    star(4, 100, 'movie')
    store.keep('default', 1, '{"pos":0,"at":100}', OTHER)
    star(5, 100)
    const asked: string[] = []
    const noted = liveRepo.noteMissingLiveAccounts((sourceId) => {
      asked.push(sourceId)
      return sourceId === 'playlist' ? null : ACC
    })
    expect(noted).toBe(2)
    expect(asked.sort()).toEqual(['default', 'playlist', 'second'])
    expect(
      store
        .all()
        .sort((a, b) => a.itemId - b.itemId)
        .map((r) => [r.itemId, r.identity])
    ).toEqual([
      [1, OTHER],
      [2, ACC],
      [3, null],
      [5, ACC]
    ])
    const film = getDb().prepare(`SELECT hh_identity FROM favorites WHERE kind = 'movie'`).get()
    expect(film).toEqual({ hh_identity: null })
  })

  it('moves to its new account the channels of a connection edited in place, and nothing else', () => {
    favorites.onLiveFavouriteAccount((sourceId) => (sourceId === 'default' ? ACC : OTHER))
    star(1, 100)
    star(2, 100, 'live', 'second')
    const NEW = '0123456789abcdef01234567'
    liveRepo.moveLiveAccount('default', ACC, NEW)
    expect(
      store
        .all()
        .sort((a, b) => a.itemId - b.itemId)
        .map((r) => [r.itemId, r.identity])
    ).toEqual([
      [1, NEW],
      [2, OTHER]
    ])
  })

  it('moves a favourite under the connection that has its account now', () => {
    favorites.onLiveFavouriteAccount(() => ACC)
    star(1, 100, 'live', 'c-old')
    star(2, 200, 'live', 'c-old')
    star(3, 300, 'live', 'c-old')
    store.keep('c-old', 2, '{"pos":4,"at":200}', ACC)
    // Channel 2 is already starred under the new connection, not told yet; channel 3's
    // place is taken by another provider's channel.
    star(2, 900, 'live', 'c-new')
    favorites.onLiveFavouriteAccount(() => OTHER)
    star(3, 950, 'live', 'c-new')
    store.rehome('c-old', 1, 'c-new')
    store.rehome('c-old', 2, 'c-new')
    store.rehome('c-old', 3, 'c-new')
    store.rehome('c-old', 99, 'c-new')
    const rows = store
      .all()
      .sort((a, b) => a.itemId - b.itemId || a.sourceId.localeCompare(b.sourceId))
    expect(rows).toEqual([
      { sourceId: 'c-new', itemId: 1, addedAt: 100, hh: null, identity: ACC },
      { sourceId: 'c-new', itemId: 2, addedAt: 900, hh: '{"pos":4,"at":200}', identity: ACC },
      { sourceId: 'c-new', itemId: 3, addedAt: 950, hh: null, identity: OTHER },
      { sourceId: 'c-old', itemId: 3, addedAt: 300, hh: null, identity: ACC }
    ])
    // The name and the picture went with the row.
    expect(favorites.listFavorites('live', ['c-new']).map((f) => f.name)).toContain('Chaîne 1')
  })

  it('tells of a channel starred or un-starred by the screens, and not of what the sync writes', () => {
    let told = 0
    favorites.onLiveFavouriteWritten(() => void told++)
    star(1, 100)
    expect(told).toBe(1)
    star(9, 100, 'movie')
    favorites.removeFavorite('movie', 9)
    expect(told, 'films are not the household’s favourite channels').toBe(1)
    favorites.removeFavorite('live', 1)
    expect(told).toBe(2)
    channel(5, 'Arte')
    store.put({
      sourceId: 'default',
      itemId: 5,
      addedAt: 700,
      hh: '{"pos":0,"at":700}',
      identity: ACC
    })
    store.keep('default', 5, '{"pos":1,"at":700}', ACC)
    store.remove('default', 5)
    expect(told).toBe(2)
    // A listener that throws never gets in the way of saving.
    favorites.onLiveFavouriteWritten(() => {
      throw new Error('no')
    })
    star(1, 100)
    expect(favorites.isFavorite('live', 1)).toBe(true)
  })

  it('goes through the engine: starred here, received, removed, and nothing sent back', async () => {
    const { records, engine, shown } = device()
    channel(1, 'Une')
    channel(2, 'Deux')
    star(1, 100)
    expect(await engine.scan()).toBe(true)
    expect(records.get(SyncTypes.LIVE_FAVORITE, liveFavKey(ACC, 1))?.value).toBe(
      '{"pos":1000000,"at":100}'
    )
    expect(await engine.scan(), 'the text written down is given back as it is').toBe(false)

    await engine.merge([rec(liveFavKey(ACC, 2), '{"pos":7,"at":900}', 9_000_000_000_000)])
    expect(favorites.isFavorite('live', 2)).toBe(true)
    expect(shown.n).toBe(1)
    expect(await engine.scan(), 'not sent back as a change').toBe(false)

    // Starred here after: one place further than the last one of the provider.
    channel(3, 'Trois')
    star(3, 1000)
    await engine.scan()
    expect(records.get(SyncTypes.LIVE_FAVORITE, liveFavKey(ACC, 3))?.value).toBe(
      '{"pos":1000001,"at":1000}'
    )

    await engine.merge([rec(liveFavKey(ACC, 2), null, 9_100_000_000_000)])
    expect(favorites.isFavorite('live', 2)).toBe(false)
    favorites.removeFavorite('live', 1)
    expect(await engine.scan()).toBe(true)
    expect(records.get(SyncTypes.LIVE_FAVORITE, liveFavKey(ACC, 1))?.value).toBeNull()
  })

  it('leaves waiting a favourite of a channel this PC does not have, and takes it once it does', async () => {
    const { records, engine } = device()
    await engine.merge([rec(liveFavKey(ACC, 4), '{"pos":0,"at":1}')])
    expect(records.get(SyncTypes.LIVE_FAVORITE, liveFavKey(ACC, 4))?.pending).toBe(true)
    expect(await engine.scan(), 'never sent back as removed').toBe(false)
    channel(4, 'Quatre')
    await engine.retryPending()
    expect(favorites.isFavorite('live', 4)).toBe(true)
    expect(records.get(SyncTypes.LIVE_FAVORITE, liveFavKey(ACC, 4))?.pending).toBeFalsy()
  })
})
