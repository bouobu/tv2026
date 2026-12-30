/**
 * The copies a title's page offers, and the one it opens on (migration 21). Needs the real
 * database.
 */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { InvokeChannels, type SeriesStream, type VodStream } from '@shared/index'

const dir = mkdtempSync(join(tmpdir(), 'tv2026-title-versions-'))
vi.mock('electron', () => ({ app: { getPath: () => dir } }))

const { initDatabase, closeDatabase, getDb } = await import('../../src/main/store/db')
const downloadsRepo = await import('@main/store/downloadsRepo')
const catalogRepo = await import('../../src/main/store/catalogRepo')
const seriesRepo = await import('../../src/main/store/seriesRepo')
const versionsRepo = await import('../../src/main/store/versionsRepo')
const progressRepo = await import('../../src/main/store/progressRepo')
const choices = await import('../../src/main/store/titleChoicesRepo')
const connectionsStore = await import('../../src/main/secrets/connectionsStore')
const { handlers } = await import('../../src/main/ipc/handlers')

const film = (streamId: number, name: string): VodStream => ({
  streamId,
  name,
  streamIcon: null,
  rating: null,
  containerExtension: 'mkv',
  categoryId: 'films',
  year: null,
  addedAt: streamId
})
const show = (seriesId: number, name: string): SeriesStream => ({
  seriesId,
  name,
  cover: null,
  rating: null,
  categoryId: 'series',
  year: null,
  lastModified: seriesId,
  plot: null,
  genre: null
})
const both = ['default', 'conn-b']
const refs = (items: { sourceId?: string; streamId?: number; seriesId?: number }[]): string[] =>
  items.map((i) => `${i.sourceId}/${i.streamId ?? i.seriesId}`)
const watched = (kind: 'movie' | 'series', list: [string, number][]): string | null => {
  const w = choices.lastPlayedAmong(
    kind,
    list.map(([sourceId, id]) => ({ sourceId, id }))
  )
  return w && `${w.sourceId}/${w.id}`
}

describe('the page of a title', () => {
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
      'series',
      'title_choices',
      'watch_progress',
      'download_queue',
      'download_history'
    ]) {
      db.prepare(`DELETE FROM ${t}`).run()
    }
    versionsRepo.catalogueWritten('vod_streams')
    versionsRepo.catalogueWritten('series')
    versionsRepo.onSourceOrder(() => both)
    catalogRepo.upsertStreams(
      [film(5, 'FR - Dune (2021) SD'), film(10, 'FR - Dune (2021) 4K'), film(12, 'Dune (1984)')],
      'default'
    )
    catalogRepo.upsertStreams([film(10, 'FR - Dune (2021) 4K')], 'conn-b')
    seriesRepo.upsertSeries([show(1, 'FR - Dark (2017)'), show(2, 'Dark (2017) VOSTFR')], 'default')
    seriesRepo.upsertSeries([show(1, 'Heat (1995)')], 'conn-b')
  })

  it('offers the copies of the sources shown, the grid’s card first', () => {
    const all = catalogRepo.listVersions(5, 'default', both)
    expect(refs(all)).toEqual(['default/10', 'conn-b/10', 'default/5'])
    expect(all.map((v) => v.versionCount)).toEqual([3, 3, 3])
    expect(refs(catalogRepo.listVersions(5, 'default', ['default']))).toEqual([
      'default/10',
      'default/5'
    ])
    versionsRepo.onSourceOrder(() => ['conn-b', 'default'])
    expect(refs(catalogRepo.listVersions(5, 'default', both))[0]).toBe('conn-b/10')
    expect(refs(seriesRepo.listVersions(2, 'default', both))).toEqual(['default/1', 'default/2'])
  })

  it('offers a series’ copies among the sources shown only', () => {
    seriesRepo.upsertSeries([show(9, 'Dark (2017) 4K')], 'conn-b')
    expect(refs(seriesRepo.listVersions(1, 'default', both)).sort()).toEqual([
      'conn-b/9',
      'default/1',
      'default/2'
    ])
    expect(refs(seriesRepo.listVersions(1, 'default', ['default']))).toEqual([
      'default/1',
      'default/2'
    ])
  })

  it('answers the page with the sources shown, and the memory of films or of series', async () => {
    seriesRepo.upsertSeries([show(10, 'Dark (2017) 4K')], 'conn-b')
    // Number 10 of this provider is a film and a series: each has its own memory.
    choices.played('movie', 'default', 5, 1_000)
    choices.played('series', 'conn-b', 10, 2_000)
    const shown = vi.spyOn(connectionsStore, 'resolveSourceIds').mockReturnValue(both)
    const movie = async (): Promise<unknown> =>
      handlers[InvokeChannels.CATALOG_VERSIONS]({ streamId: 10, sourceId: 'default' })
    const series = async (): Promise<unknown> =>
      handlers[InvokeChannels.SERIES_VERSIONS]({ seriesId: 1, sourceId: 'default' })
    const read = (r: unknown): { copies: string[]; toOpen: unknown } => {
      const { data } = r as { data: { versions: SeriesStream[]; toOpen: unknown } }
      return { copies: refs(data.versions).sort(), toOpen: data.toOpen }
    }
    try {
      expect(read(await movie())).toEqual({
        copies: ['conn-b/10', 'default/10', 'default/5'],
        toOpen: { sourceId: 'default', id: 5 }
      })
      expect(read(await series())).toEqual({
        copies: ['conn-b/10', 'default/1', 'default/2'],
        toOpen: { sourceId: 'conn-b', id: 10 }
      })
      shown.mockReturnValue(['default'])
      expect(read(await movie()).copies).toEqual(['default/10', 'default/5'])
      expect(read(await series())).toEqual({ copies: ['default/1', 'default/2'], toOpen: null })
    } finally {
      shown.mockRestore()
    }
  })

  it('opens a film never watched on the copy already downloaded', async () => {
    const copies = [
      { sourceId: 'default', id: 10 },
      { sourceId: 'conn-b', id: 10 },
      { sourceId: 'default', id: 5 }
    ]
    const download = (sourceId: string, streamId: number, status: string): void => {
      downloadsRepo.archiveToHistory(
        downloadsRepo.addDownload({
          sourceId,
          streamId,
          kind: 'movie',
          name: 'Dune',
          fileName: 'dune.mkv',
          destPath: '/films/dune.mkv',
          containerExtension: 'mkv'
        }).id,
        status as 'completed'
      )
    }
    expect(choices.versionToOpen('movie', copies)).toBeNull()
    download('default', 5, 'canceled')
    expect(choices.versionToOpen('movie', copies), 'not finished').toBeNull()
    // The same number at the other provider is not the one downloaded.
    download('conn-b', 10, 'completed')
    expect(choices.versionToOpen('movie', copies)).toEqual({ sourceId: 'conn-b', id: 10 })
    expect(choices.versionToOpen('series', copies), 'a series of that number').toBeNull()
    const shown = vi.spyOn(connectionsStore, 'resolveSourceIds').mockReturnValue(both)
    const page = await handlers[InvokeChannels.CATALOG_VERSIONS]({
      streamId: 10,
      sourceId: 'default'
    })
    shown.mockRestore()
    expect(page, 'what the page is told').toMatchObject({
      data: { toOpen: { sourceId: 'conn-b', id: 10 } }
    })
    // Two of them: the better one, whichever came last.
    download('default', 5, 'completed')
    expect(choices.versionToOpen('movie', copies)).toEqual({ sourceId: 'conn-b', id: 10 })
    choices.played('movie', 'default', 5, 1_000)
    expect(choices.versionToOpen('movie', copies), 'watched first').toEqual({
      sourceId: 'default',
      id: 5
    })
  })

  it('always lists the copy whose page is open: from a source not shown, or not grouped yet', () => {
    expect(refs(catalogRepo.listVersions(10, 'conn-b', ['default']))).toEqual([
      'default/10',
      'conn-b/10',
      'default/5'
    ])
    getDb().prepare(`UPDATE vod_streams SET group_key = ''`).run()
    expect(refs(catalogRepo.listVersions(5, 'default', both))).toEqual(['default/5'])
    expect(catalogRepo.listVersions(999, 'default', both)).toEqual([])
  })

  it('remembers the copy played last, even against a clock that ran ahead', () => {
    const copies: [string, number][] = [
      ['default', 10],
      ['conn-b', 10],
      ['default', 5]
    ]
    expect(watched('movie', copies)).toBeNull()
    choices.played('movie', 'default', 5, 9_000)
    expect(watched('movie', copies)).toBe('default/5')
    // This clock is behind the date held for another copy of the same title.
    choices.played('movie', 'conn-b', 10, 1_000)
    expect(watched('movie', copies)).toBe('conn-b/10')
    choices.played('movie', 'default', 5, 2_000)
    expect(watched('movie', copies)).toBe('default/5')
    // A series with the same number is another title.
    expect(watched('series', copies)).toBeNull()
  })

  it('keeps the languages held for a copy when it is played again', () => {
    getDb()
      .prepare(
        `INSERT INTO title_choices (kind, source_id, item_id, subtitle, audio, updated_at, subtitle_at, audio_at)
         VALUES ('movie', 'default', 5, 'fr', 'en', 10, 10, 9)`
      )
      .run()
    choices.played('movie', 'default', 5, 500)
    expect(choices.rowsOf('movie', [{ sourceId: 'default', id: 5 }])).toEqual([
      {
        kind: 'movie',
        sourceId: 'default',
        itemId: 5,
        subtitle: 'fr',
        audio: 'en',
        updatedAt: 500,
        subtitleAt: 10,
        audioAt: 9
      }
    ])
  })

  describe('between the choices noted and the history', () => {
    const films: [string, number][] = [
      ['default', 10],
      ['default', 5]
    ]
    const series: [string, number][] = [
      ['default', 1],
      ['default', 2]
    ]
    const seen = (
      kind: 'movie' | 'series',
      itemId: number,
      at: number,
      more: Partial<Parameters<typeof progressRepo.saveProgress>[0]> = {}
    ): void =>
      progressRepo.saveProgress({
        sourceId: 'default',
        kind,
        itemId,
        name: 'x',
        image: null,
        containerExtension: null,
        seriesId: null,
        positionSecs: 600,
        durationSecs: 6000,
        watched: false,
        updatedAt: at,
        ...more
      })
    /** « Marquer comme vu », as the app's own button writes it, now. */
    const markSeen = async (
      kind: 'movie' | 'series',
      itemId: number,
      seriesId?: number
    ): Promise<void> => {
      await handlers[InvokeChannels.PROGRESS_SET_WATCHED]({
        kind,
        itemId,
        sourceId: 'default',
        watched: true,
        name: 'x',
        ...(seriesId ? { seriesId } : {})
      } as never)
    }

    it('follows the history for what was watched before versions existed', () => {
      seen('movie', 10, 100)
      seen('movie', 5, 200)
      expect(watched('movie', films)).toBe('default/5')
      seen('series', 71, 300, { seriesId: 2 })
      seen('series', 72, 200, { seriesId: 1 })
      expect(watched('series', series)).toBe('default/2')
    })

    it('opens the copy watched here since an older choice came from another device', () => {
      choices.played('movie', 'default', 10, 50)
      seen('movie', 5, 200)
      expect(watched('movie', films)).toBe('default/5')
      choices.played('series', 'default', 1, 50)
      seen('series', 71, 200, { seriesId: 2 })
      expect(watched('series', series)).toBe('default/2')
    })

    it('takes the later of the two for a copy that has both', () => {
      choices.played('movie', 'default', 10, 50)
      choices.played('movie', 'default', 5, 200)
      seen('movie', 10, 300)
      expect(watched('movie', films)).toBe('default/10')
      choices.played('movie', 'default', 5, 400)
      expect(watched('movie', films)).toBe('default/5')
    })

    it('opens the copy chosen since the last viewing', () => {
      seen('movie', 5, 200)
      seen('series', 71, 200, { seriesId: 2 })
      choices.played('movie', 'default', 10, 300)
      choices.played('series', 'default', 1, 300)
      expect(watched('movie', films)).toBe('default/10')
      expect(watched('series', series)).toBe('default/1')
    })

    it('a copy started now is the one, though a viewing is dated by a clock ahead', () => {
      seen('movie', 5, 9_000)
      choices.played('movie', 'default', 10, 1_000)
      expect(watched('movie', films)).toBe('default/10')
    })

    it('counts what the phone or a TV watched to the end, at the place it says', () => {
      choices.played('movie', 'default', 10, 50)
      seen('movie', 5, 200, { positionSecs: 5900, watched: true })
      expect(watched('movie', films)).toBe('default/5')
      // A place without the length of the film is a viewing too.
      seen('movie', 10, 300, { durationSecs: null })
      expect(watched('movie', films)).toBe('default/10')
    })

    /** A copy played to `endedAt` seconds by the player itself, in the version published before. */
    const playedBefore = async (
      kind: 'movie' | 'series',
      copy: number,
      at: number,
      ended: boolean
    ): Promise<void> => {
      const { createProgressSink } = await import('../../src/main/player/progressTracker')
      // That version noted no choice.
      const sink = createProgressSink(() => undefined, null)
      const req = {
        kind: 'stream',
        title: 'x',
        sourceId: 'default',
        mediaKind: kind,
        streamId: kind === 'movie' ? copy : 70 + copy,
        ...(kind === 'series' ? { seriesId: copy } : {})
      } as never
      const clock = vi.spyOn(Date, 'now').mockReturnValue(at)
      try {
        sink.started(req)
        sink.position(req, ended ? 6000 : 3000, 6000, { ended, final: true })
      } finally {
        clock.mockRestore()
      }
    }

    it('opens the copy finished here before versions existed, not one begun long ago', async () => {
      await playedBefore('movie', 10, 100, false)
      await playedBefore('movie', 5, 200, true)
      expect(progressRepo.getProgress('movie', 5, 'default')).toMatchObject({
        positionSecs: 0,
        watched: true
      })
      expect(watched('movie', films)).toBe('default/5')
      await playedBefore('series', 1, 100, false)
      await playedBefore('series', 2, 200, true)
      expect(watched('series', series)).toBe('default/2')
    })

    it.each([
      ['finished', true],
      ['half watched', false]
    ])('opens the copy %s here since an old choice of another device', async (_, ended) => {
      choices.played('movie', 'default', 10, 50)
      await playedBefore('movie', 5, 200, ended)
      expect(watched('movie', films)).toBe('default/5')
    })

    it('does not take a « Vu » set by hand on something never played for a viewing', async () => {
      choices.played('movie', 'default', 10, 50)
      await markSeen('movie', 5)
      expect(watched('movie', films)).toBe('default/10')
      choices.played('series', 'default', 1, 50)
      await markSeen('series', 71, 2)
      expect(watched('series', series)).toBe('default/1')
    })

    it('takes it for one on something already played, which reads the same as its end', async () => {
      seen('movie', 5, 20)
      choices.played('movie', 'default', 10, 50)
      await markSeen('movie', 5)
      expect(watched('movie', films)).toBe('default/5')
    })

    it('does not take it for one either when nothing else is known', async () => {
      await markSeen('movie', 5)
      expect(watched('movie', films)).toBeNull()
      // Played to its end before versions existed: known to have been played.
      seen('movie', 10, 100, { positionSecs: 0, watched: true })
      expect(watched('movie', films)).toBe('default/10')
    })
  })

  it('notes the copy the player starts, wired as the app wires it', async () => {
    const { createProgressSink } = await import('../../src/main/player/progressTracker')
    const sink = createProgressSink(() => undefined)
    const play = { kind: 'stream', title: 'x', sourceId: 'default' } as const
    sink.started({ ...play, mediaKind: 'movie', streamId: 5 } as never)
    sink.started({ ...play, mediaKind: 'series', streamId: 71, seriesId: 2 } as never)
    expect(
      getDb().prepare('SELECT kind, source_id, item_id FROM title_choices ORDER BY kind').all()
    ).toEqual([
      { kind: 'movie', source_id: 'default', item_id: 5 },
      { kind: 'series', source_id: 'default', item_id: 2 }
    ])
  })
})
