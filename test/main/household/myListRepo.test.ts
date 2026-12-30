/**
 * « Ma liste » in SQLite: the favourite films and series as the household sync reads and
 * writes them. Needs the real database.
 */
import { mkdtempSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { SyncEngine } from '@main/household/engine'
import { LiveFavSource } from '@main/household/liveFavourites'
import { encodeMyList, MyListSource } from '@main/household/myList'
import { MemoryRecordStore, SyncTypes, type SyncRecord } from '@main/household/records'

const dir = mkdtempSync(join(tmpdir(), 'tv2026-mylistrepo-'))
vi.mock('electron', () => ({ app: { getPath: () => dir } }))

const { initDatabase, closeDatabase, getDb } = await import('../../../src/main/store/db')
const catalogRepo = await import('../../../src/main/store/catalogRepo')
const favorites = await import('../../../src/main/store/favoritesRepo')
const libraryRepo = await import('../../../src/main/store/libraryRepo')
const seriesRepo = await import('../../../src/main/store/seriesRepo')
const {
  householdMyList: store,
  householdLiveFavourites,
  moveFavouriteAccount,
  takeWatchedOff
} =
  await import('../../../src/main/store/householdFavouritesRepo')

const ACC = 'a1b2c3d4e5f6a1b2c3d4e5f6'
const OTHER = 'ffffffffffffffffffffffff'

const star = (
  kind: 'movie' | 'series' | 'live',
  itemId: number,
  addedAt: number,
  sourceId = 'default'
): void => favorites.addFavorite({ kind, itemId, name: `FR - Titre ${itemId}`, addedAt, sourceId })

const rec = (key: string, value: string | null, updatedAt = 9e12): SyncRecord => ({
  type: SyncTypes.MY_LIST,
  key,
  value,
  updatedAt,
  origin: 'box'
})

const listed = (kind: 'movie' | 'series'): unknown[] =>
  favorites.listFavorites(kind).map((f) => [f.sourceId, f.itemId, f.name, f.available])

describe('favourite films and series, as the household sync sees them', () => {
  beforeAll(() => {
    initDatabase()
  })
  beforeEach(() => {
    getDb().exec(
      'DELETE FROM favorites; DELETE FROM vod_streams; DELETE FROM series; DELETE FROM library_items'
    )
    favorites.onFavouriteWritten(null)
    favorites.onFavouriteAccount(() => ACC)
  })
  afterAll(() => {
    favorites.onFavouriteAccount(null)
    closeDatabase()
    rmSync(dir, { recursive: true, force: true })
  })

  it('reads the films and the series, never the channels, and changes only the one named', () => {
    star('movie', 1, 100)
    star('series', 1, 200)
    star('live', 1, 300)
    expect(store.all().map((r) => [r.kind, r.itemId, r.addedAt, r.hh, r.identity])).toEqual([
      ['movie', 1, 100, null, ACC],
      ['series', 1, 200, null, ACC]
    ])
    store.keep('series', 'default', 1, 'texte', OTHER)
    expect(store.all().map((r) => [r.kind, r.hh, r.identity])).toEqual([
      ['movie', null, ACC],
      ['series', 'texte', OTHER]
    ])
    expect(householdLiveFavourites.all()).toMatchObject([{ hh: null, identity: ACC }])
    store.remove('movie', 'default', 1)
    expect(favorites.isFavorite('movie', 1)).toBe(false)
    expect(favorites.isFavorite('series', 1)).toBe(true)
    expect(favorites.isFavorite('live', 1)).toBe(true)
  })

  it('shows a title received, named by the catalogue when it has it, and leaves one starred here', () => {
    catalogRepo.upsertStreams(
      [
        {
          streamId: 5,
          name: 'FR - Dune (2021) 4K',
          streamIcon: 'https://img.example/5.jpg',
          rating: null,
          containerExtension: 'mp4',
          categoryId: null,
          year: 2021,
          addedAt: 1
        }
      ],
      'default'
    )
    const row = {
      sourceId: 'default',
      itemId: 5,
      name: 'Dune',
      cleanTitle: null,
      image: null,
      addedAt: 700,
      hh: 'a',
      identity: ACC
    }
    store.put({ ...row, kind: 'movie' })
    store.put({ ...row, kind: 'movie', itemId: 6, name: 'Pas encore là' })
    store.put({ ...row, kind: 'series', name: 'Une série' })
    expect(favorites.listFavorites('movie').find((f) => f.itemId === 5)).toMatchObject({
      name: 'FR - Dune (2021) 4K',
      image: 'https://img.example/5.jpg',
      containerExtension: 'mp4',
      addedAt: 700,
      available: true
    })
    expect(listed('movie')).toContainEqual(['default', 6, 'Pas encore là', false])
    // The clean title of the grouped catalogue, for the film it has.
    expect(
      store
        .all()
        .map((r) => [r.kind, r.itemId, r.cleanTitle])
        .sort()
    ).toEqual([
      ['movie', 5, 'Dune'],
      ['movie', 6, null],
      ['series', 5, null]
    ])
    expect(listed('series')).toEqual([['default', 5, 'Une série', false]])
    // Already here: the household's text and its date, not the name.
    store.put({ ...row, kind: 'movie', name: 'Autre', addedAt: 999, hh: 'b' })
    expect(store.all().find((r) => r.kind === 'movie' && r.itemId === 5)).toMatchObject({
      name: 'FR - Dune (2021) 4K',
      addedAt: 999,
      hh: 'b'
    })
    // Another provider's film left at that place gives way, name and picture included.
    store.put({ ...row, kind: 'movie', itemId: 6, name: 'Le sien', hh: 'c', identity: OTHER })
    expect(store.all().find((r) => r.itemId === 6)).toMatchObject({ name: 'Le sien', hh: 'c' })
  })

  it('keeps the picture received, and takes the category from the catalogue', () => {
    catalogRepo.upsertCategories(
      [{ categoryId: '12', categoryName: 'Films', parentId: 0 }],
      'default'
    )
    catalogRepo.upsertStreams(
      [
        {
          streamId: 8,
          name: 'FR - Dune (2021) 4K',
          streamIcon: 'https://img.example/catalogue.jpg',
          rating: null,
          containerExtension: 'mp4',
          categoryId: '12',
          year: 2021,
          addedAt: 1
        }
      ],
      'default'
    )
    store.put({
      kind: 'movie',
      sourceId: 'default',
      itemId: 8,
      name: 'Dune',
      cleanTitle: null,
      image: 'https://img.example/recue.jpg',
      addedAt: 700,
      hh: 'a',
      identity: ACC
    })
    expect(favorites.listFavorites('movie')).toMatchObject([
      { itemId: 8, image: 'https://img.example/recue.jpg', categoryId: '12' }
    ])
  })

  it('moves a favourite to the connection that has its account, without mixing two providers', () => {
    star('movie', 1, 100, 'c-old')
    star('movie', 2, 200, 'c-old')
    star('series', 1, 300, 'c-new')
    favorites.onFavouriteAccount(() => OTHER)
    star('movie', 2, 900, 'c-new')
    store.rehome('movie', 'c-old', 1, 'c-new')
    store.rehome('movie', 'c-old', 2, 'c-new')
    expect(
      store
        .all()
        .map((r) => `${r.kind} ${r.itemId} ${r.sourceId} ${r.addedAt}`)
        .sort()
    ).toEqual(['movie 1 c-new 100', 'movie 2 c-new 900', 'movie 2 c-old 200', 'series 1 c-new 300'])
  })

  it('an account edited in place takes its own favourites along, not those of a former provider', () => {
    star('movie', 1, 100)
    star('series', 1, 100)
    star('movie', 1, 100, 'conn-b')
    favorites.onFavouriteAccount(() => OTHER)
    star('movie', 2, 100)
    const NEW = '0123456789abcdef01234567'
    moveFavouriteAccount('default', ACC, NEW)
    expect(
      store
        .all()
        .map((r) => [r.sourceId, r.kind, r.itemId, r.identity])
        .sort()
    ).toEqual([
      ['conn-b', 'movie', 1, ACC],
      ['default', 'movie', 1, NEW],
      ['default', 'movie', 2, OTHER],
      ['default', 'series', 1, NEW]
    ])
  })

  it('keeps every favourite, and tells none as removed, when the catalogue is emptied or refreshed without it', async () => {
    const film = (streamId: number): Parameters<typeof catalogRepo.upsertStreams>[0][number] => ({
      streamId,
      name: `FR - Film ${streamId}`,
      streamIcon: null,
      rating: null,
      containerExtension: 'mkv',
      categoryId: '',
      year: 2020,
      addedAt: 1
    })
    const accounts = { identities: (): [string, string][] => [['default', ACC]] }
    const records = new MemoryRecordStore()
    const engine = new SyncEngine(records, [new MyListSource(store, accounts)], () => 'pc')
    const kept = (): unknown[] => [
      listed('movie').length,
      records
        .all(SyncTypes.MY_LIST)
        .map((r) => [r.key, r.value !== null])
        .sort()
    ]
    // Received while the catalogue is still empty, and one starred here meanwhile.
    await engine.merge([rec(`V|${ACC}|1`, '{"title":"Film 1","at":5}', 6)])
    star('movie', 2, 100)
    await engine.scan()
    const all = [
      2,
      [
        [`V|${ACC}|1`, true],
        [`V|${ACC}|2`, true]
      ]
    ]
    expect(kept()).toEqual(all)
    for (const step of [
      () => catalogRepo.upsertStreams([film(1), film(2)], 'default'),
      () => {
        // A refresh without them: what the import no longer lists is gone from the table.
        catalogRepo.clearAll('default')
        catalogRepo.upsertStreams([film(3)], 'default')
      },
      () => catalogRepo.clearAll()
    ]) {
      step()
      await engine.scan()
      expect(kept()).toEqual(all)
    }
  })

  it('goes through the engine beside the channels, each kind left to its own source', async () => {
    const accounts = { identities: (): [string, string][] => [['default', ACC]] }
    const records = new MemoryRecordStore()
    const engine = new SyncEngine(
      records,
      [new LiveFavSource(householdLiveFavourites, accounts), new MyListSource(store, accounts)],
      () => 'pc'
    )
    star('movie', 1, 100)
    star('live', 1, 100)
    expect(await engine.scan()).toBe(true)
    expect(await engine.scan()).toBe(false)
    expect(records.all(SyncTypes.MY_LIST).map((r) => [r.key, r.value])).toEqual([
      [`V|${ACC}|1`, '{"title":"Titre 1","at":100}']
    ])
    expect(records.all(SyncTypes.LIVE_FAVORITE)).toHaveLength(1)
    await engine.merge([rec(`V|${ACC}|1`, null), rec(`S|${ACC}|4`, '{"title":"Dark","at":5}')])
    expect(listed('movie')).toEqual([])
    expect(listed('series')).toEqual([['default', 4, 'Dark', false]])
    expect(favorites.isFavorite('live', 1)).toBe(true)
    expect(await engine.scan()).toBe(false)
  })

  describe('when a title is watched on this PC', () => {
    const film = (
      streamId: number,
      name: string,
      year: number
    ): Parameters<typeof catalogRepo.upsertStreams>[0][number] => ({
      streamId,
      name,
      streamIcon: null,
      rating: null,
      containerExtension: 'mkv',
      categoryId: '',
      year,
      addedAt: 1
    })
    const left = (): string[] =>
      store
        .all()
        .map((r) => `${r.kind} ${r.sourceId} ${r.itemId}`)
        .sort()
    const watched = (
      kind: 'movie' | 'series',
      sourceId: string,
      itemId: number,
      began = 1000
    ): number => takeWatchedOff(kind, sourceId, itemId, began, (s) => (s === 'b' ? OTHER : ACC))
    beforeEach(() => favorites.onFavouriteAccount((s) => (s === 'b' ? OTHER : ACC)))

    it('takes off the film of that provider, not what has its number elsewhere', () => {
      star('movie', 7, 100)
      star('movie', 7, 100, 'b')
      star('series', 7, 100)
      star('live', 7, 100)
      expect(watched('movie', 'default', 7)).toBe(1)
      expect(left()).toEqual(['movie b 7', 'series default 7'])
      expect(favorites.isFavorite('live', 7)).toBe(true)
      expect(watched('series', 'default', 7)).toBe(1)
      expect(left()).toEqual(['movie b 7'])
      expect(watched('movie', 'default', 7), 'nothing more').toBe(0)
    })

    it('takes its other copies off, on every provider, and never a film that only looks like it', () => {
      catalogRepo.upsertStreams(
        [
          film(1, 'FR - Blade Runner (1982)', 1982),
          film(2, 'VOSTFR - Blade Runner (1982)', 1982),
          film(3, 'FR - Blade Runner 2049 (2017)', 2017)
        ],
        'default'
      )
      catalogRepo.upsertStreams([film(9, 'EN - Blade Runner (1982)', 1982)], 'b')
      for (const id of [1, 2, 3]) star('movie', id, 100)
      star('movie', 9, 100, 'b')
      expect(watched('movie', 'default', 1)).toBe(3)
      expect(left()).toEqual(['movie default 3'])
    })

    it('looks for the copies of a series among the series', () => {
      const show = (
        seriesId: number,
        name: string
      ): Parameters<typeof seriesRepo.upsertSeries>[0][number] => ({
        seriesId,
        name,
        cover: null,
        rating: null,
        categoryId: '',
        year: null,
        lastModified: 1,
        plot: null,
        genre: null
      })
      seriesRepo.upsertSeries(
        [show(1, 'FR - Dark (2017)'), show(2, 'VOSTFR - Dark (2017)')],
        'default'
      )
      seriesRepo.upsertSeries([show(3, 'FR - Lupin (2021)')], 'default')
      // Films of the same numbers, copies of each other: nothing to do with the series.
      catalogRepo.upsertStreams(
        [film(1, 'FR - Heat (1995)', 1995), film(3, 'EN - Heat (1995)', 1995)],
        'default'
      )
      for (const id of [1, 2, 3]) star('series', id, 100)
      expect(watched('series', 'default', 1)).toBe(2)
      expect(left()).toEqual(['series default 3'])
    })

    it('keeps the star when the file watched is not known to be that title', () => {
      const file = (over: object): number =>
        libraryRepo.upsertLibraryItem({
          kind: 'movie',
          source: 'download',
          streamId: 7,
          seriesId: null,
          seriesName: null,
          season: null,
          episode: null,
          title: 'Heat (1995)',
          image: null,
          filePath: `/films/${JSON.stringify(over)}.mkv`,
          sizeBytes: 1,
          containerExtension: 'mkv',
          ...over
        }).id
      const from = (id: number, kind: 'movie' | 'series' = 'movie'): number =>
        takeWatchedOff(kind, 'default', 7, 1000, () => ACC, id)
      star('movie', 7, 100)
      star('series', 7, 100)
      expect(from(file({})), 'the catalogue has no film 7').toBe(0)
      expect(from(file({ title: '' })), 'neither has a name').toBe(0)
      catalogRepo.upsertStreams([film(7, 'FR - Dune (2021)', 2021)], 'default')
      expect(from(file({})), 'the film of the account before').toBe(0)
      expect(from(999), 'no such file').toBe(0)
      expect(from(file({ title: 'dune (2021)' }))).toBe(1)
      // By the clean title of the grouped catalogue too.
      getDb().exec("UPDATE vod_streams SET display_name = 'Dune' WHERE stream_id = 7")
      star('movie', 7, 100)
      expect(from(file({ title: 'Dune' }))).toBe(1)
      seriesRepo.upsertSeries(
        [
          {
            seriesId: 7,
            name: 'FR - Dark (2017)',
            cover: null,
            rating: null,
            categoryId: '',
            year: null,
            lastModified: 1,
            plot: null,
            genre: null
          }
        ],
        'default'
      )
      const episode = { kind: 'episode', streamId: 70, seriesId: 7, title: 'Dark (2017)' }
      expect(from(file({ ...episode, seriesName: null }), 'series')).toBe(0)
      expect(from(file({ ...episode, seriesName: 'Lupin' }), 'series')).toBe(0)
      expect(from(file({ ...episode, seriesName: 'FR - Dark (2017)' }), 'series')).toBe(1)
    })

    it('keeps one starred again on another device since the playback began', () => {
      star('movie', 7, 100)
      const accounts = { identities: (): [string, string][] => [['default', ACC]] }
      new MyListSource(store, accounts).apply(
        `V|${ACC}|7`,
        encodeMyList({ title: 'Titre 7', image: null, at: 5000 })
      )
      expect(watched('movie', 'default', 7, 4000)).toBe(0)
      expect(watched('movie', 'default', 7, 6000)).toBe(1)
    })

    it('keeps one starred here during the playback, when an older star is received', () => {
      star('movie', 7, 5000)
      const accounts = { identities: (): [string, string][] => [['default', ACC]] }
      new MyListSource(store, accounts).apply(
        `V|${ACC}|7`,
        encodeMyList({ title: 'Titre 7', image: null, at: 100 })
      )
      expect(watched('movie', 'default', 7, 4000)).toBe(0)
    })

    it('keeps one starred after the playback began', () => {
      star('series', 4, 2000)
      expect(watched('series', 'default', 4, 1999)).toBe(0)
      expect(watched('series', 'default', 4, 2000)).toBe(1)
    })

    it('keeps one starred on the provider this connection had before, or that can’t be told', () => {
      favorites.onFavouriteAccount(() => OTHER)
      star('movie', 7, 100)
      expect(watched('movie', 'default', 7), 'another title').toBe(0)
      expect(takeWatchedOff('movie', 'default', 7, 1000, () => null)).toBe(0)
      expect(() =>
        takeWatchedOff('movie', 'default', 7, 1000, () => {
          throw new Error('unreadable')
        })
      ).toThrow()
      expect(left()).toEqual(['movie default 7'])
    })

    it('keeps one of a connection without an account, takes one that never said its own', () => {
      favorites.onFavouriteAccount(() => null)
      star('movie', 7, 100)
      expect(takeWatchedOff('movie', 'default', 7, 1000, () => null)).toBe(0)
      expect(left()).toEqual(['movie default 7'])
      expect(watched('movie', 'default', 7)).toBe(1)
    })

    it('tells the household, as the box does', async () => {
      const accounts = { identities: (): [string, string][] => [['default', ACC]] }
      const records = new MemoryRecordStore()
      const engine = new SyncEngine(records, [new MyListSource(store, accounts)], () => 'pc')
      star('movie', 7, 100)
      star('movie', 8, 100)
      await engine.scan()
      watched('movie', 'default', 7)
      expect(await engine.scan()).toBe(true)
      expect(
        records
          .all(SyncTypes.MY_LIST)
          .map((r) => [r.key, r.value === null])
          .sort()
      ).toEqual([
        [`V|${ACC}|7`, true],
        [`V|${ACC}|8`, false]
      ])
    })
  })
})
