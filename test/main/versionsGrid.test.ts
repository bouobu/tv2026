/**
 * One card per title in the film and series grids (migration 20): the copies of a title
 * are grouped at import, and a list or a search shows the best copy among the rows it
 * lists. Needs the real database.
 */
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { InvokeChannels, type SeriesStream, type VodStream } from '@shared/index'

const dir = mkdtempSync(join(tmpdir(), 'tv2026-versions-'))
vi.mock('electron', () => ({ app: { getPath: () => dir } }))

const { initDatabase, closeDatabase, getDb } = await import('../../src/main/store/db')
const catalogRepo = await import('../../src/main/store/catalogRepo')
const seriesRepo = await import('../../src/main/store/seriesRepo')
const recoRepo = await import('../../src/main/store/recoRepo')
const favoritesRepo = await import('../../src/main/store/favoritesRepo')
const progressRepo = await import('../../src/main/store/progressRepo')
const versionsRepo = await import('../../src/main/store/versionsRepo')
const { handlers } = await import('../../src/main/ipc/handlers')
const { backfillLanguageTags } = await import('../../src/main/store/langBackfill')

const film = (streamId: number, name: string, more: Partial<VodStream> = {}): VodStream => ({
  streamId,
  name,
  streamIcon: null,
  rating: null,
  containerExtension: 'mkv',
  categoryId: 'films',
  year: null,
  addedAt: streamId,
  ...more
})

const show = (seriesId: number, name: string, more: Partial<SeriesStream> = {}): SeriesStream => ({
  seriesId,
  name,
  cover: null,
  rating: null,
  categoryId: 'series',
  year: null,
  lastModified: seriesId,
  plot: null,
  genre: null,
  ...more
})

const page = { page: 1, pageSize: 50 }
const cards = (items: { sourceId?: string; name: string; versionCount?: number }[]): string[] =>
  items.map((i) => `${i.sourceId}/${i.name}/${i.versionCount}`)

describe('one card per title', () => {
  beforeAll(() => {
    initDatabase()
  })

  afterAll(() => {
    versionsRepo.onSourceOrder(null)
    closeDatabase()
    rmSync(dir, { recursive: true, force: true })
  })

  beforeEach(() => {
    const db = getDb()
    for (const t of [
      'vod_streams',
      'vod_categories',
      'series',
      'series_categories',
      'watch_progress',
      'favorites',
      'reco_dismissed'
    ]) {
      db.prepare(`DELETE FROM ${t}`).run()
    }
    // Written behind the repositories' back: the lists kept are no longer right.
    versionsRepo.catalogueWritten('vod_streams')
    versionsRepo.catalogueWritten('series')
    versionsRepo.onSourceOrder(() => ['default', 'conn-b'])
    for (const sid of ['default', 'conn-b']) {
      catalogRepo.upsertCategories(
        [
          { categoryId: 'films', categoryName: 'FILMS', parentId: 0 },
          { categoryId: 'vost', categoryName: 'FILMS VOSTFR', parentId: 0 }
        ],
        sid
      )
      seriesRepo.upsertCategories(
        [{ categoryId: 'series', categoryName: 'SERIES', parentId: 0 }],
        sid
      )
    }
    catalogRepo.upsertStreams(
      [
        film(10, 'FR - Dune (2021) 4K'),
        film(11, 'MULTI - Dune (2021) FHD'),
        film(12, 'Dune (1984)'),
        film(13, 'Blade Runner (1982)', { tmdbId: 78 })
      ],
      'default'
    )
    catalogRepo.upsertStreams(
      [film(10, 'Dune (2021)', { categoryId: 'vost' }), film(20, 'FR - Heat (1995)')],
      'conn-b'
    )
  })

  it('stores what the grouping finds, and the TMDB id the provider gave', () => {
    const fr = catalogRepo.getStream(10, 'default')
    const vost = catalogRepo.getStream(10, 'conn-b')
    expect(fr?.groupKey).not.toBe('')
    expect(vost?.groupKey).toBe(fr?.groupKey)
    expect(fr?.displayName).toBe('Dune')
    expect(fr?.versionLabel).not.toBe('')
    expect(catalogRepo.getStream(13, 'default')).toMatchObject({ tmdbId: 78, groupKey: 'tmdb:78' })
    expect(catalogRepo.getStream(12, 'default')?.groupKey).not.toBe(fr?.groupKey)
    // The whole table was looked at: nothing left to group, and a second pass writes nothing.
    expect(versionsRepo.needsGrouping(getDb(), 'vod_streams')).toBe(false)
    expect(versionsRepo.regroupTable(getDb(), 'vod_streams', ['default', 'conn-b'])).toBe(0)
  })

  it('lists one card per title in the sources shown, with the copies those sources have', () => {
    const main = catalogRepo.listStreams(page, ['default'])
    expect(main.total).toBe(3)
    expect(cards(main.items)).toEqual([
      'default/Blade Runner (1982)/1',
      'default/Dune (1984)/1',
      'default/FR - Dune (2021) 4K/2'
    ])
    // Sorted by the clean title, not by "FR - …".
    expect(main.items.map((i) => i.displayName)).toEqual(['Blade Runner', 'Dune', 'Dune'])

    const mix = catalogRepo.listStreams(page, ['default', 'conn-b'])
    expect(mix.total).toBe(4)
    expect(cards(mix.items)).toContain('default/FR - Dune (2021) 4K/3')
    expect(cards(mix.items)).toContain('conn-b/FR - Heat (1995)/1')

    // The other provider alone: its own copy is the card, though a better one exists elsewhere.
    const other = catalogRepo.listStreams(page, ['conn-b'])
    expect(cards(other.items)).toEqual(['conn-b/Dune (2021)/1', 'conn-b/FR - Heat (1995)/1'])
    expect(other.total).toBe(2)
  })

  it('shows, under a filter, the best copy among those the filter keeps', () => {
    const vost = catalogRepo.listStreams({ ...page, categoryId: 'vost' }, ['default', 'conn-b'])
    expect(vost.total).toBe(1)
    // The count stays that of the title in the sources shown: what its page will list.
    expect(cards(vost.items)).toEqual(['conn-b/Dune (2021)/3'])
  })

  it('pages over titles, not over copies', () => {
    const first = catalogRepo.listStreams({ page: 1, pageSize: 2 }, ['default', 'conn-b'])
    const second = catalogRepo.listStreams({ page: 2, pageSize: 2 }, ['default', 'conn-b'])
    expect(first.total).toBe(4)
    expect([...first.items, ...second.items].map((i) => i.displayName)).toEqual([
      'Blade Runner',
      'Dune',
      'Dune',
      'Heat'
    ])
  })

  it('finds a title by any of its copies and shows it once', () => {
    const found = catalogRepo.searchStreams({ ...page, query: 'dune' }, ['default', 'conn-b'])
    expect(found.total).toBe(2)
    expect(cards(found.items).sort()).toEqual([
      'default/Dune (1984)/1',
      'default/FR - Dune (2021) 4K/3'
    ])
    // Only the FHD copy says "multi": it is the card, and the title still has three copies.
    const multi = catalogRepo.searchStreams({ ...page, query: 'multi dune' }, ['default', 'conn-b'])
    expect(cards(multi.items)).toEqual(['default/MULTI - Dune (2021) FHD/3'])
  })

  it('prefers the main source between two equally good copies', () => {
    catalogRepo.upsertStreams([film(30, 'FR - Heat (1995)')], 'default')
    expect(
      cards(catalogRepo.searchStreams({ ...page, query: 'heat' }, ['default', 'conn-b']).items)
    ).toEqual(['default/FR - Heat (1995)/2'])
    versionsRepo.onSourceOrder(() => ['conn-b', 'default'])
    expect(
      cards(catalogRepo.searchStreams({ ...page, query: 'heat' }, ['default', 'conn-b']).items)
    ).toEqual(['conn-b/FR - Heat (1995)/2'])
  })

  it('lists a film the grouping has not seen yet as a title of its own', () => {
    getDb()
      .prepare(
        `UPDATE vod_streams SET group_key = '', display_name = '' WHERE stream_id IN (10, 11)`
      )
      .run()
    expect(versionsRepo.needsGrouping(getDb(), 'vod_streams')).toBe(true)
    const all = catalogRepo.listStreams(page, ['default', 'conn-b'])
    expect(all.total).toBe(6)
    expect(cards(all.items)).toContain('default/MULTI - Dune (2021) FHD/1')
    // Such a catalogue is grouped once, when the window asks for it.
    versionsRepo.groupPending(getDb)
    expect(versionsRepo.needsGrouping(getDb(), 'vod_streams')).toBe(false)
    expect(catalogRepo.listStreams(page, ['default', 'conn-b']).total).toBe(4)
  })

  it('counts again when a copy arrives or changes at a later import', () => {
    catalogRepo.upsertStreams([film(14, 'Dune (2021) HD'), film(12, 'Dune (2021) SD')], 'default')
    const dune = catalogRepo.searchStreams({ ...page, query: 'dune' }, ['default'])
    expect(dune.total).toBe(1)
    expect(dune.items[0]?.versionCount).toBe(4)
  })

  describe('when the grouping runs', () => {
    const both = ['default', 'conn-b']
    const count = (): number => catalogRepo.listStreams(page, both).total
    const ungroup = (): void => {
      getDb().prepare(`UPDATE vod_streams SET group_key = '', display_name = ''`).run()
      versionsRepo.catalogueWritten('vod_streams')
    }

    it('groups at a later import the copies the provider then gives the same TMDB id', () => {
      const names = ['Arrival (2016)', 'FR - Premier Contact (2016)']
      const both = (tmdbId: number | null): void =>
        catalogRepo.upsertStreams(
          names.map((name, i) => film(60 + i, name, { tmdbId })),
          'default'
        )
      both(null)
      const found = (): number =>
        catalogRepo.listStreams({ ...page, pageSize: 200 }, ['default']).total
      const before = found()
      both(329865)
      expect(found()).toBe(before - 1)
      expect(catalogRepo.getStream(61, 'default')?.groupKey).toBe('tmdb:329865')
      // And apart again when it takes them back.
      both(null)
      expect(found()).toBe(before)
    })

    it('does the same for series', () => {
      const both = (tmdbId: number | null): number => {
        seriesRepo.upsertSeries(
          ['Money Heist (2017)', 'FR - La Casa de Papel (2017)'].map((name, i) =>
            show(60 + i, name, { tmdbId })
          ),
          'default'
        )
        return seriesRepo.listSeries(page, ['default']).total
      }
      expect([both(null), both(71446), both(null)]).toEqual([2, 1, 2])
    })

    it('keeps an import whose grouping fails, and says so', () => {
      const said: string[] = []
      versionsRepo.onGroupingFailed((m) => said.push(m))
      getDb().exec(`CREATE TRIGGER no_group BEFORE UPDATE OF group_key ON vod_streams
                    BEGIN SELECT RAISE(ABORT, 'refused'); END`)
      try {
        catalogRepo.upsertStreams([film(70, 'Alien (1979)')], 'default')
      } finally {
        getDb().exec('DROP TRIGGER no_group')
        versionsRepo.onGroupingFailed(null)
      }
      expect(said).toEqual(['Copies des films non regroupées : refused'])
      expect(catalogRepo.getStream(70, 'default')).toMatchObject({ name: 'Alien (1979)' })
      expect(cards(catalogRepo.listStreams(page, both).items)).toContain(
        'default/Alien (1979)/1'
      )
      versionsRepo.groupPending(getDb)
      expect(versionsRepo.ungrouped(getDb())).toEqual([])
    })

    it('waits for the end of a longer update, then looks once at what was imported', async () => {
      await versionsRepo.groupingLater(async () => {
        catalogRepo.upsertStreams([film(14, 'Dune (2021) HD')], 'default')
      })
      // Another part of the update fails: what it imported before is still to be grouped.
      await expect(
        versionsRepo.groupingLater(async () => {
          seriesRepo.upsertSeries([show(1, 'Dark (2017)'), show(2, 'FR - Dark (2017)')], 'default')
          throw new Error('provider gone')
        })
      ).rejects.toThrow('provider gone')
      expect(count()).toBe(5)
      expect(seriesRepo.listSeries(page, both).total).toBe(2)
      versionsRepo.groupPending(getDb)
      expect(count()).toBe(4)
      expect(seriesRepo.listSeries(page, both).total).toBe(1)
      // The next import groups by itself again.
      catalogRepo.upsertStreams([film(15, 'Dune (2021) SD')], 'default')
      expect(count()).toBe(4)
    })

    it('answers what waits between the import and its grouping', async () => {
      const seen: string[] = []
      const done = versionsRepo
        .importThenGroup(getDb, () =>
          catalogRepo.upsertStreams([film(14, 'Dune (2021) HD')], 'default')
        )
        .then(() => seen.push('grouped'))
      // The import is written, and the app is free: a request gets its answer.
      setTimeout(() => seen.push(`request ${count()}`), 10)
      expect(versionsRepo.ungrouped(getDb())).toEqual(['vod_streams'])
      await done
      expect(seen).toEqual(['request 5', 'grouped'])
      expect(count()).toBe(4)
      expect(versionsRepo.ungrouped(getDb())).toEqual([])
    })

    it('has the films and the series of a provider imported that way, and the playlists', async () => {
      const xtream = await import('../../src/main/xtream/index')
      const { refreshCatalog } = await import('../../src/main/xtream/catalogService')
      const { refreshSeries } = await import('../../src/main/xtream/seriesService')
      const client = vi.spyOn(xtream, 'getXtreamClient').mockReturnValue({
        getVodCategories: async () => [],
        getVodStreams: async () => [film(14, 'Dune (2021) HD')],
        getSeriesCategories: async () => [],
        getSeries: async () => [show(1, 'Dark (2017)'), show(2, 'FR - Dark (2017)')],
        close: async () => undefined
      } as never)
      try {
        for (const [refresh, table] of [
          [refreshCatalog, 'vod_streams'],
          [refreshSeries, 'series']
        ] as const) {
          let between: string[] = []
          const watch = setInterval(() => {
            if (between.length === 0) between = versionsRepo.ungrouped(getDb())
          }, 5)
          await refresh(true, 'default')
          clearInterval(watch)
          expect(between).toEqual([table])
          expect(versionsRepo.ungrouped(getDb())).toEqual([])
        }
      } finally {
        client.mockRestore()
      }
      const m3u = readFileSync(join(process.cwd(), 'src/main/m3u/m3uService.ts'), 'utf8')
      expect(m3u).toContain('await versionsRepo.importThenGroup(getDb, write)')
    })

    /** Requests one after the other, each keeping the app busy for a while. */
    const requests = (n: number, eachMs: number, answered: () => void): void => {
      if (n === 0) return
      setImmediate(() => {
        for (const until = performance.now() + eachMs; performance.now() < until;);
        answered()
        requests(n - 1, eachMs, answered)
      })
    }

    it('does not wait when nobody asks for anything', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'performance'] })
      try {
        const done = versionsRepo.importThenGroup(getDb, () =>
          catalogRepo.upsertStreams([film(14, 'Dune (2021) HD')], 'default')
        )
        await vi.advanceTimersByTimeAsync(99)
        expect(versionsRepo.ungrouped(getDb())).toEqual(['vod_streams'])
        await vi.advanceTimersByTimeAsync(1)
        expect(versionsRepo.ungrouped(getDb())).toEqual([])
        await done
      } finally {
        vi.useRealTimers()
      }
    })

    it('waits for requests that take time, but not for ever', async () => {
      let answered = 0
      requests(6, 80, () => answered++)
      const write = (): void => catalogRepo.upsertStreams([film(14, 'Dune (2021) HD')], 'default')
      await versionsRepo.importThenGroup(getDb, write)
      expect(answered).toBe(6)
      let over = false
      let left = 125
      // Ten seconds of them: without the limit of three, they would all be waited for.
      const endless = (): void => requests(1, 80, () => over || --left === 0 || endless())
      endless()
      await versionsRepo.importThenGroup(getDb, write)
      over = true
      expect(left).toBeGreaterThan(0)
    })

    it('groups at the end of a part when a window reloaded meanwhile asked for it', async () => {
      const seen: string[] = []
      let told: Promise<unknown> = Promise.resolve()
      await versionsRepo.groupingLater(async () => {
        catalogRepo.upsertStreams([film(14, 'Dune (2021) HD')], 'default')
        told = Promise.resolve(handlers[InvokeChannels.CATALOG_GROUP](undefined as never)).then(
          () => seen.push(`told ${count()}`)
        )
        await new Promise((resolve) => setTimeout(resolve, 20))
        expect(seen, 'the window still says it groups').toEqual([])
        expect(count(), 'not in the middle of the part').toBe(5)
        // Asked while the import held the app: answered before the grouping.
        setTimeout(() => seen.push(`request ${count()}`), 10)
      })
      await told
      expect(seen).toEqual(['request 5', 'told 4'])
      // Asked once: the next part leaves its grouping for the end again.
      await versionsRepo.groupingLater(async () => {
        catalogRepo.upsertStreams([film(15, 'Dune (2021) SD')], 'default')
      })
      expect(count()).toBe(5)
      await versionsRepo.groupPending(getDb)
      expect(count()).toBe(4)
    })

    it('groups for a window reloaded before the part has written anything', async () => {
      const ask = handlers[InvokeChannels.CATALOG_GROUPING_NEEDED]
      const windows: Promise<unknown>[] = []
      await versionsRepo.groupingLater(async () => {
        expect(ask(undefined as never)).toEqual({
          ok: true,
          data: { needed: true, updating: true }
        })
        // Reloaded twice: both are told.
        windows.push(versionsRepo.groupPending(getDb), versionsRepo.groupPending(getDb))
        catalogRepo.upsertStreams([film(14, 'Dune (2021) HD')], 'default')
      })
      await Promise.all(windows)
      expect(count()).toBe(4)
    })

    it('tells the window only once grouped, though other imports and parts come between', async () => {
      const alone = versionsRepo.importThenGroup(getDb, () =>
        catalogRepo.upsertStreams([film(14, 'Dune (2021) HD')], 'default')
      )
      let told: number | null = null
      let window: Promise<void> = Promise.resolve()
      const first = versionsRepo.groupingLater(async () => {
        window = versionsRepo.groupPending(getDb).then(() => void (told = count()))
        // Its pause ends during this part: the window's request must not be lost.
        await alone
      })
      await alone
      await new Promise((resolve) => setImmediate(resolve))
      // Another part begins during the pause at the end of the first one.
      const second = versionsRepo.groupingLater(async () => {
        await first
        expect(told).toBeNull()
        expect(count()).toBe(5)
      })
      await second
      await window
      expect(told).toBe(4)
    })

    it('leaves the grouping of a part for the end of the whole update', async () => {
      await versionsRepo.groupingLater(() =>
        versionsRepo.importThenGroup(getDb, () =>
          catalogRepo.upsertStreams([film(14, 'Dune (2021) HD')], 'default')
        )
      )
      expect(count()).toBe(5)
      expect(versionsRepo.ungrouped(getDb())).toEqual(['vod_streams'])
    })

    it('goes on grouping after an import that could not be written', async () => {
      await expect(
        versionsRepo.importThenGroup(getDb, () => {
          throw new Error('disk full')
        })
      ).rejects.toThrow('disk full')
      catalogRepo.upsertStreams([film(14, 'Dune (2021) HD')], 'default')
      expect(count()).toBe(4)
    })

    it('keeps the result of an update whose grouping cannot be done, and says so', async () => {
      const said: string[] = []
      versionsRepo.onGroupingFailed((message) => said.push(message))
      const broken = (): never => {
        throw new Error('base fermée')
      }
      try {
        let told: Promise<void> = Promise.resolve()
        const update = versionsRepo.groupingLater(async () => {
          told = versionsRepo.groupPending(broken)
          return 'imported'
        })
        expect(await update).toBe('imported')
        await told
        const failing = versionsRepo.groupingLater(async () => {
          void versionsRepo.groupPending(broken)
          throw new Error('provider gone')
        })
        await expect(failing).rejects.toThrow('provider gone')
      } finally {
        versionsRepo.onGroupingFailed(null)
      }
      expect(said).toEqual(Array(2).fill('Copies non regroupées : base fermée'))
    })

    it('groups an import whose pause saw a longer update begin', async () => {
      const alone = versionsRepo.importThenGroup(getDb, () =>
        catalogRepo.upsertStreams([film(14, 'Dune (2021) HD')], 'default')
      )
      await versionsRepo.groupingLater(async () => {
        await alone
        expect(count()).toBe(5)
      })
      expect(count()).toBe(4)
    })

    it('groups an update that only changed films already grouped', async () => {
      await versionsRepo.groupingLater(async () => {
        catalogRepo.upsertStreams([film(12, 'Dune (2021) SD')], 'default')
      })
      expect(count()).toBe(4)
      versionsRepo.groupPending(getDb)
      expect(count()).toBe(3)
    })

    it('never hides a title the provider renamed, even if the app stops before the grouping', async () => {
      seriesRepo.upsertSeries([show(1, 'Dark (2017)'), show(2, 'FR - Dark (2017) 4K')], 'default')
      await versionsRepo.groupingLater(async () => {
        catalogRepo.upsertStreams([film(11, 'Alien (1979)')], 'default')
        seriesRepo.upsertSeries([show(1, 'Lupin (2021)')], 'default')
      })
      expect(cards(catalogRepo.listStreams(page, ['default']).items)).toEqual([
        'default/Alien (1979)/1',
        'default/Blade Runner (1982)/1',
        'default/Dune (1984)/1',
        'default/FR - Dune (2021) 4K/1'
      ])
      expect(cards(seriesRepo.listSeries(page, ['default']).items)).toEqual([
        'default/FR - Dark (2017) 4K/1',
        'default/Lupin (2021)/1'
      ])
      // The rows themselves say so: a new start, which knows nothing of the update, groups them.
      expect(versionsRepo.needsGrouping(getDb(), 'vod_streams')).toBe(true)
      expect(versionsRepo.needsGrouping(getDb(), 'series')).toBe(true)
      versionsRepo.groupPending(getDb)
      expect(versionsRepo.ungrouped(getDb())).toEqual([])
      expect(catalogRepo.getStream(11, 'default')?.displayName).toBe('Alien')
    })

    it('sees each change the grouping reads, and none when the provider changes nothing', async () => {
      const change = async (row: VodStream): Promise<boolean> => {
        await versionsRepo.groupingLater(async () => catalogRepo.upsertStreams([row], 'default'))
        const needed = versionsRepo.needsGrouping(getDb(), 'vod_streams')
        versionsRepo.groupPending(getDb)
        return needed
      }
      const same = film(12, 'Dune (1984)')
      expect(await change({ ...same, rating: 9, streamIcon: 'x', addedAt: 99 })).toBe(false)
      expect(await change({ ...same, name: 'Dune (1984) HD' })).toBe(true)
      expect(await change(same)).toBe(true)
      expect(await change({ ...same, year: 1984 })).toBe(true)
      expect(await change({ ...same, year: 1984, categoryId: 'vost' })).toBe(true)
      expect(await change({ ...same, year: 1984, categoryId: 'vost', tmdbId: 841 })).toBe(true)
      expect(await change({ ...same, year: 1984, categoryId: 'vost', tmdbId: 841 })).toBe(false)
    })

    it('tries again a grouping that failed on rows already grouped', () => {
      getDb().exec(`CREATE TRIGGER no_group BEFORE UPDATE OF version_count ON vod_streams
                    BEGIN SELECT RAISE(ABORT, 'refused'); END`)
      try {
        // Its copies are counted again; the row itself changes nothing the grouping reads.
        getDb().prepare('DELETE FROM vod_streams WHERE stream_id = 11').run()
        catalogRepo.upsertStreams([film(12, 'Dune (1984)')], 'default')
      } finally {
        getDb().exec('DROP TRIGGER no_group')
      }
      expect(versionsRepo.needsGrouping(getDb(), 'vod_streams')).toBe(false)
      expect(versionsRepo.ungrouped(getDb())).toEqual(['vod_streams'])
      versionsRepo.groupPending(getDb)
      expect(versionsRepo.ungrouped(getDb())).toEqual([])
    })

    it('groups at the end of a plain update, and only leaves it when asked to', async () => {
      const service = await import('../../src/main/xtream/catalogService')
      const seriesService = await import('../../src/main/xtream/seriesService')
      const films = vi.spyOn(service, 'refreshCatalog').mockImplementation(async () => {
        catalogRepo.upsertStreams([film(14, 'Dune (2021) HD'), film(16, 'Up')], 'default')
        return { categories: 0, streams: 2, refreshedAt: 1 }
      })
      const series = vi.spyOn(seriesService, 'refreshSeries').mockImplementation(async () => {
        seriesRepo.upsertSeries([show(1, 'Dark (2017)')], 'default')
        return { categories: 0, series: 1, refreshedAt: 1 }
      })
      try {
        for (const [channel, table] of [
          ['CATALOG_REFRESH', 'vod_streams'],
          ['SERIES_REFRESH', 'series']
        ] as const) {
          for (const [groupLater, left] of [
            [true, [table]],
            [undefined, []]
          ] as const) {
            getDb().prepare(`DELETE FROM ${table} WHERE source_id = 'default'`).run()
            versionsRepo.groupPending(getDb)
            const r = await handlers[InvokeChannels[channel]]({ force: true, groupLater } as never)
            expect(r).toMatchObject({ ok: true })
            expect(versionsRepo.ungrouped(getDb()), `${channel} ${groupLater}`).toEqual(left)
          }
        }
      } finally {
        films.mockRestore()
        series.mockRestore()
      }
    })

    it('answers the window: is there something to group, then group it', async () => {
      const ask = async (channel: 'CATALOG_GROUPING_NEEDED' | 'CATALOG_GROUP'): Promise<unknown> =>
        (await handlers[InvokeChannels[channel]](undefined as never)) as unknown
      expect(await ask('CATALOG_GROUPING_NEEDED')).toEqual({
        ok: true,
        data: { needed: false, updating: false }
      })
      ungroup()
      expect(count()).toBe(6)
      expect(await ask('CATALOG_GROUPING_NEEDED')).toEqual({
        ok: true,
        data: { needed: true, updating: false }
      })
      expect(await ask('CATALOG_GROUP')).toEqual({ ok: true, data: { ok: true } })
      expect(count()).toBe(4)
      expect(await ask('CATALOG_GROUPING_NEEDED')).toEqual({
        ok: true,
        data: { needed: false, updating: false }
      })
    })
  })

  it('lists every copy, under the provider’s names, for the phone and the TVs', () => {
    const both = ['default', 'conn-b']
    const films = catalogRepo.listStreams(page, both, 'copies')
    expect(films.total).toBe(6)
    expect(films.items.map((i) => `${i.sourceId}/${i.name}`)).toEqual([
      'default/Blade Runner (1982)',
      'default/Dune (1984)',
      'conn-b/Dune (2021)',
      'default/FR - Dune (2021) 4K',
      'conn-b/FR - Heat (1995)',
      'default/MULTI - Dune (2021) FHD'
    ])
    // No version count, no copies: nothing there says a card stands for several.
    expect(films.items.every((i) => !('versionCount' in i) && !('copies' in i))).toBe(true)
    const second = catalogRepo.listStreams({ page: 2, pageSize: 4 }, both, 'copies')
    expect(second.items.map((i) => i.name)).toEqual(films.items.slice(4).map((i) => i.name))
    const dune = catalogRepo.searchStreams({ ...page, query: 'dune' }, both, 'copies')
    expect(dune.total).toBe(4)
    seriesRepo.upsertSeries([show(1, 'FR - Dark (2017)'), show(2, 'Dark (2017) VOSTFR')], 'default')
    expect(seriesRepo.listSeries(page, both).total).toBe(1)
    const series = seriesRepo.listSeries(page, both, 'copies')
    expect(series.items.map((i) => i.name)).toEqual(['Dark (2017) VOSTFR', 'FR - Dark (2017)'])
    expect(series.total).toBe(2)
    expect(seriesRepo.searchSeries({ ...page, query: 'dark' }, both, 'copies').total).toBe(2)
  })

  it('gives the phone and the TVs that list', async () => {
    const { remoteServer } = await import('../../src/main/remoteServer/RemoteServer')
    const { wireRemoteServer } = await import('../../src/main/remoteServer/wire')
    const attach = vi.spyOn(remoteServer, 'attach').mockImplementation(() => undefined)
    try {
      wireRemoteServer(() => undefined)
      const deps = attach.mock.calls[0]![0]
      const both = ['default', 'conn-b']
      seriesRepo.upsertSeries([show(1, 'FR - Dark (2017)'), show(2, 'Dark (2017)')], 'default')
      expect(deps.listVodStreams(page, both).total).toBe(6)
      expect(deps.searchVodStreams({ ...page, query: 'dune' }, both).total).toBe(4)
      expect(deps.listSeries(page, both).total).toBe(2)
      expect(deps.searchSeries({ ...page, query: 'dark' }, both).total).toBe(2)
    } finally {
      attach.mockRestore()
    }
  })

  it('gives each card the copies its marks are read from, among the sources shown', () => {
    const copies = (ids: string[], id: number): string[] | undefined =>
      catalogRepo
        .listStreams(page, ids)
        .items.find((i) => i.streamId === id)
        ?.copies?.map((c) => `${c.sourceId}/${c.id}`)
        .sort()
    expect(copies(['default', 'conn-b'], 10)).toEqual(['conn-b/10', 'default/10', 'default/11'])
    expect(copies(['default'], 10)).toEqual(['default/10', 'default/11'])
    // One copy: the card itself.
    expect(copies(['default'], 13)).toBeUndefined()
    const found = catalogRepo.searchStreams({ ...page, query: 'multi dune' }, ['default'])
    expect(found.items[0]?.copies).toHaveLength(2)
  })

  it('keeps one order from page to page between series the sort does not tell apart', () => {
    const same = [7, 3, 9, 1, 5].map((id) => show(id, 'Dark', { tmdbId: id, year: 2017 }))
    seriesRepo.upsertSeries(same, 'default')
    for (const sortDir of ['asc', 'desc'] as const) {
      const seen = [1, 2, 3].flatMap((n) =>
        seriesRepo
          .listSeries({ page: n, pageSize: 2, sortBy: 'year', sortDir }, ['default'])
          .items.map((i) => i.seriesId)
      )
      expect(seen).toEqual([1, 3, 5, 7, 9])
    }
    // By name first, whatever order the table holds them in.
    seriesRepo.upsertSeries(
      same.map((s) => ({ ...s, name: `Dark ${10 - s.seriesId}` })),
      'default'
    )
    for (const sortDir of ['asc', 'desc'] as const) {
      const req = { ...page, sortBy: 'year', sortDir } as const
      const ids = [
        seriesRepo.listSeries(req, ['default']),
        seriesRepo.searchSeries({ ...req, query: 'dark' }, ['default'])
      ].map((l) => l.items.map((i) => i.seriesId))
      expect(ids).toEqual([
        [9, 7, 5, 3, 1],
        [9, 7, 5, 3, 1]
      ])
    }
  })

  it('does the same for the films found by a search', () => {
    catalogRepo.upsertStreams(
      [7, 3, 9, 1, 5].map((id) => film(100 + id, `Dark ${10 - id}`, { tmdbId: id, year: 2017 })),
      'default'
    )
    for (const sortDir of ['asc', 'desc'] as const) {
      const req = { ...page, query: 'dark', sortBy: 'year', sortDir } as const
      const ids = catalogRepo.searchStreams(req, ['default']).items.map((i) => i.streamId)
      expect(ids).toEqual([109, 107, 105, 103, 101])
    }
  })

  describe('a list already shown, after the catalogue is written', () => {
    const both = ['default', 'conn-b']
    const names = (ids = both, more: object = {}): string[] =>
      catalogRepo.listStreams({ ...page, ...more }, ids).items.map((i) => i.name)

    it('shows the films of a later import', () => {
      expect(names()).toHaveLength(4)
      catalogRepo.upsertStreams([film(50, 'Alien (1979)')], 'default')
      expect(names()).toContain('Alien (1979)')
      expect(catalogRepo.listStreams(page, both).total).toBe(5)
    })

    it('follows a film an import moves to another category, the grouping having nothing to write', () => {
      catalogRepo.upsertCategories(
        [{ categoryId: 'old', categoryName: 'CLASSIQUES', parentId: 0 }],
        'default'
      )
      const old = { categoryId: 'old' }
      expect(names(both, old)).toEqual([])
      // Same name, a category that says nothing of language or quality: the same group.
      catalogRepo.upsertStreams([film(12, 'Dune (1984)', old)], 'default')
      expect(names(both, old)).toEqual(['Dune (1984)'])
      expect(names(both, { categoryId: 'films' })).not.toContain('Dune (1984)')
    })

    it('drops the films of a catalogue cleared, and gives their titles back to the copies left', () => {
      expect(names()).toContain('FR - Dune (2021) 4K')
      catalogRepo.clearAll('default')
      // Dune of 2021 is now the other provider's copy; Blade Runner and Dune of 1984 are gone.
      expect(names()).toEqual(['Dune (2021)', 'FR - Heat (1995)'])
      expect(catalogRepo.listStreams(page, both).total).toBe(2)
      catalogRepo.clearAll()
      expect(names()).toEqual([])
    })

    it('follows the languages read from a file, under a language filter', () => {
      const multi = { lang: { audio: 'multi' as const } }
      expect(names(both, multi)).toEqual(['MULTI - Dune (2021) FHD'])
      catalogRepo.saveFileCheck(20, { sizeBytes: 1e9, durationSecs: 6000, checkedAt: 1 }, 'conn-b')
      const track = (
        lang: string
      ): { lang: string; codec: string; title: null; forced: boolean; default: boolean } => ({
        lang,
        codec: 'aac',
        title: null,
        forced: false,
        default: false
      })
      catalogRepo.saveFileTracks(20, { audio: [track('fr'), track('en')], subtitles: [] }, 'conn-b')
      expect(names(both, multi).sort()).toEqual(['FR - Heat (1995)', 'MULTI - Dune (2021) FHD'])
    })

    it('follows the languages read again from the names', () => {
      const multi = { lang: { audio: 'multi' as const } }
      getDb()
        .prepare(`UPDATE vod_streams SET lang_audio = NULL, lang_v = 0 WHERE stream_id = 11`)
        .run()
      versionsRepo.catalogueWritten('vod_streams')
      expect(names(both, multi)).toEqual([])
      backfillLanguageTags(getDb())
      expect(names(both, multi)).toEqual(['MULTI - Dune (2021) FHD'])
    })

    it('shows the copies grouped since (a catalogue grouped at start)', () => {
      getDb()
        .prepare(
          `UPDATE vod_streams SET group_key = '', display_name = '' WHERE stream_id IN (10, 11)`
        )
        .run()
      versionsRepo.catalogueWritten('vod_streams')
      expect(names()).toHaveLength(6)
      // The grouping writes rows and no import follows: it says so itself.
      versionsRepo.regroupTable(getDb(), 'vod_streams', both)
      expect(names()).toHaveLength(4)
    })

    it('does the same for the series: an import, a catalogue cleared', () => {
      seriesRepo.upsertSeries([show(1, 'FR - Severance (2022)'), show(3, 'Dark (2017)')], 'default')
      const shows = (): string[] => seriesRepo.listSeries(page, both).items.map((i) => i.name)
      expect(shows()).toEqual(['Dark (2017)', 'FR - Severance (2022)'])
      seriesRepo.upsertSeries([show(4, 'Andor (2022)')], 'conn-b')
      expect(shows()).toEqual(['Andor (2022)', 'Dark (2017)', 'FR - Severance (2022)'])
      // An import that moves a series and leaves the grouping nothing to write.
      seriesRepo.upsertCategories(
        [{ categoryId: 'old', categoryName: 'CLASSIQUES', parentId: 0 }],
        'default'
      )
      const inOld = (): string[] =>
        seriesRepo.listSeries({ ...page, categoryId: 'old' }, both).items.map((i) => i.name)
      expect(inOld()).toEqual([])
      seriesRepo.upsertSeries([show(3, 'Dark (2017)', { categoryId: 'old' })], 'default')
      expect(inOld()).toEqual(['Dark (2017)'])
      seriesRepo.clearAll('default')
      expect(shows()).toEqual(['Andor (2022)'])
    })
  })

  it('does the same for series', () => {
    seriesRepo.upsertSeries(
      [
        show(1, 'FR - Severance (2022)'),
        show(2, 'Severance (2022) VOSTFR'),
        show(3, 'Dark (2017)')
      ],
      'default'
    )
    seriesRepo.upsertSeries([show(1, 'Severance (2022)', { tmdbId: 95396 })], 'conn-b')
    const main = seriesRepo.listSeries(page, ['default'])
    expect(main.total).toBe(2)
    expect(cards(main.items)).toEqual(['default/Dark (2017)/1', 'default/FR - Severance (2022)/2'])
    const mix = seriesRepo.searchSeries({ ...page, query: 'severance' }, ['default', 'conn-b'])
    expect(mix.total).toBe(1)
    expect(cards(mix.items)).toEqual(['default/FR - Severance (2022)/3'])
    expect(seriesRepo.getSeries(1, 'conn-b')).toMatchObject({
      tmdbId: 95396,
      displayName: 'Severance'
    })
    expect(versionsRepo.needsGrouping(getDb(), 'series')).toBe(false)
  })

  it('suggests a title once, and not another copy of the film whose page is open', () => {
    catalogRepo.upsertStreams(
      [
        // The worst copy has the smallest number: it is not the one suggested.
        film(5, 'FR - Dune (2021) SD', { rating: 8 }),
        film(10, 'FR - Dune (2021) 4K', { rating: 8 }),
        film(11, 'MULTI - Dune (2021) FHD', { rating: 8 }),
        film(13, 'Blade Runner (1982)', { rating: 9, tmdbId: 78 })
      ],
      'default'
    )
    const forYou = recoRepo.forYou({ kind: 'movie' }, ['default'])
    // Dune of 2021 once (its best copy), Dune of 1984, Blade Runner.
    expect(forYou.map((i) => i.itemId).sort()).toEqual([10, 12, 13])
    expect(forYou.find((i) => i.itemId === 10)?.displayName).toBe('Dune')
    expect(recoRepo.similar({ kind: 'movie', itemId: 10 }, 'default').map((i) => i.itemId)).toEqual(
      [13, 12]
    )
  })

  describe('a title dismissed, started or pinned on one copy', () => {
    const both = ['default', 'conn-b']
    // Dune of 2021 has two copies on the main source and one on the other.
    const ids = (kind: 'movie' | 'series'): string[] =>
      recoRepo.forYou({ kind }, both).map((i) => `${i.sourceId}/${i.itemId}`)
    // What was started or pinned also says which categories « Pour toi » picks from: whether
    // a title is left out is asked of « Si tu aimes… », whose category is the open page's.
    const nextTo = (kind: 'movie' | 'series', itemId: number): number[] =>
      recoRepo.similar({ kind, itemId }, 'default').map((i) => i.itemId)
    const saw = (kind: 'movie' | 'series', itemId: number, seriesId: number | null): void =>
      progressRepo.saveProgress({
        sourceId: 'conn-b',
        kind,
        itemId,
        positionSecs: 600,
        durationSecs: 6000,
        watched: false,
        name: 'x',
        image: null,
        containerExtension: null,
        seriesId
      })

    it('suggests every title before that', () => {
      expect(ids('movie').sort()).toEqual(['conn-b/20', 'default/10', 'default/12', 'default/13'])
      expect(nextTo('movie', 13).sort()).toEqual([10, 12])
    })

    it('« Pas intéressé » on a lesser copy: no copy of the film is suggested', () => {
      recoRepo.dismiss('movie', 11, 'default')
      expect(ids('movie').sort()).toEqual(['conn-b/20', 'default/12', 'default/13'])
      // Until it is reset.
      recoRepo.resetDismissed()
      expect(ids('movie')).toContain('default/10')
    })

    it('started, or pinned, at the other provider', () => {
      saw('movie', 10, null)
      expect(nextTo('movie', 13)).toEqual([12])
      getDb().prepare('DELETE FROM watch_progress').run()
      expect(nextTo('movie', 13).sort()).toEqual([10, 12])
      favoritesRepo.addFavorite({
        sourceId: 'conn-b',
        kind: 'movie',
        itemId: 10,
        name: 'Dune (2021)',
        image: null,
        containerExtension: null,
        categoryId: 'vost'
      })
      expect(nextTo('movie', 13)).toEqual([12])
    })

    it('leaves alone the film another provider has under the same number', () => {
      // Number 20 is « Heat » on the other source only; here it is another film.
      catalogRepo.upsertStreams([film(20, 'Alien (1979)')], 'default')
      expect(nextTo('movie', 13).sort()).toEqual([10, 12, 20])
      recoRepo.dismiss('movie', 20, 'conn-b')
      expect(nextTo('movie', 13).sort()).toEqual([10, 12, 20])
    })

    it('leaves alone the series that has the number of a pinned or dismissed film', () => {
      seriesRepo.upsertSeries([show(1, 'FR - Severance (2022)'), show(3, 'Dark (2017)')], 'default')
      favoritesRepo.addFavorite({
        sourceId: 'default',
        kind: 'movie',
        itemId: 1,
        name: 'x',
        image: null,
        containerExtension: null,
        categoryId: null
      })
      recoRepo.dismiss('movie', 1, 'default')
      expect(nextTo('series', 3)).toEqual([1])
    })

    it('a film not grouped yet is left out for itself only', () => {
      getDb().prepare(`UPDATE vod_streams SET group_key = ''`).run()
      recoRepo.dismiss('movie', 11, 'default')
      expect(ids('movie')).not.toContain('default/11')
      expect(ids('movie')).toContain('default/10')
    })

    it('does the same for a series, by the series of the episode watched', () => {
      seriesRepo.upsertSeries([show(1, 'FR - Severance (2022)'), show(3, 'Dark (2017)')], 'default')
      seriesRepo.upsertSeries([show(7, 'Severance (2022) VOSTFR')], 'conn-b')
      expect(nextTo('series', 3)).toEqual([1])
      saw('series', 9001, 7)
      expect(nextTo('series', 3)).toEqual([])
      getDb().prepare('DELETE FROM watch_progress').run()
      expect(nextTo('series', 3)).toEqual([1])
      recoRepo.dismiss('series', 7, 'conn-b')
      expect(nextTo('series', 3)).toEqual([])
    })
  })
})
