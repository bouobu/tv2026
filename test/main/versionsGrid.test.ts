/**
 * One card per title in the film and series grids (migration 20): the copies of a title
 * are grouped at import, and a list or a search shows the best copy among the rows it
 * lists. Needs the real database.
 */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SeriesStream, VodStream } from '@shared/index'

const dir = mkdtempSync(join(tmpdir(), 'tv2026-versions-'))
vi.mock('electron', () => ({ app: { getPath: () => dir } }))

const { initDatabase, closeDatabase, getDb } = await import('../../src/main/store/db')
const catalogRepo = await import('../../src/main/store/catalogRepo')
const seriesRepo = await import('../../src/main/store/seriesRepo')
const recoRepo = await import('../../src/main/store/recoRepo')
const favoritesRepo = await import('../../src/main/store/favoritesRepo')
const progressRepo = await import('../../src/main/store/progressRepo')
const versionsRepo = await import('../../src/main/store/versionsRepo')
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
    // At start, such a catalogue is grouped once; a catalogue already grouped is left alone.
    catalogRepo.regroupMovies(true)
    expect(versionsRepo.needsGrouping(getDb(), 'vod_streams')).toBe(false)
    expect(catalogRepo.listStreams(page, ['default', 'conn-b']).total).toBe(4)
  })

  it('counts again when a copy arrives or changes at a later import', () => {
    catalogRepo.upsertStreams([film(14, 'Dune (2021) HD'), film(12, 'Dune (2021) SD')], 'default')
    const dune = catalogRepo.searchStreams({ ...page, query: 'dune' }, ['default'])
    expect(dune.total).toBe(1)
    expect(dune.items[0]?.versionCount).toBe(4)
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
