/**
 * The copies of a title on the phone and the TVs: one card per title, the page on the copy
 * watched last, the versions to pick from. The real server on the real store.
 */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PlayerStatus, SeriesStream, VodStream } from '@shared/index'
import type {
  BrowseResponse,
  MovieDetail,
  SearchResponse,
  SeriesDetail
} from '@shared/types/phoneApi'
import { deriveSessionValue } from '@main/remoteServer/auth'
import { RemoteServer, type RemoteServerDeps } from '@main/remoteServer/RemoteServer'
import { pairPhone } from './pairPhone'

const dir = mkdtempSync(join(tmpdir(), 'tv2026-remote-versions-'))
vi.mock('electron', () => ({ app: { getPath: () => dir } }))

const { initDatabase, closeDatabase, getDb } = await import('@main/store/db')
const catalogRepo = await import('@main/store/catalogRepo')
const seriesRepo = await import('@main/store/seriesRepo')
const versionsRepo = await import('@main/store/versionsRepo')
const choices = await import('@main/store/titleChoicesRepo')
const { titleCopies } = await import('@main/remoteServer/titleCopies')

const film = (streamId: number, name: string): VodStream => ({
  streamId,
  name,
  streamIcon: null,
  rating: null,
  containerExtension: 'mkv',
  categoryId: null,
  year: null,
  addedAt: streamId
})
const show = (seriesId: number, name: string): SeriesStream => ({
  seriesId,
  name,
  cover: null,
  rating: null,
  categoryId: null,
  year: null,
  lastModified: seriesId,
  plot: null,
  genre: null
})
const idle = {
  state: 'idle',
  positionSecs: 0,
  durationSecs: null,
  volume: 80,
  muted: false,
  fullscreen: false,
  source: null,
  title: null,
  recording: false
} as PlayerStatus

const servers: RemoteServer[] = []

async function start(over: Partial<RemoteServerDeps> = {}): Promise<{
  get: <T>(path: string) => Promise<T>
  tvPost: (path: string, body: unknown) => Promise<number>
}> {
  const none = { total: 0, page: 1, pageSize: 20, items: [] }
  const deps = {
    platform: 'win32',
    emit: vi.fn(),
    getForbiddenUrlTokens: () => [],
    log: vi.fn(),
    listConnections: () => [
      { id: 'a', name: 'Principale', isMaster: true, includeInMix: true, maxConnections: 1 },
      { id: 'b', name: 'Seconde', isMaster: false, includeInMix: true, maxConnections: 1 }
    ],
    getMasterConnectionId: () => 'a',
    resolveSourceIds: (scope: string) => (scope === 'all' ? ['a', 'b'] : ['a']),
    listLibrary: () => [],
    getLibraryItem: () => null,
    findLibraryByStream: () => null,
    resolveLibraryFile: async () => null,
    getCompletedDownloadPath: () => null,
    listCompletedMovieIds: () => [],
    listVodCategories: () => [],
    listVodStreams: (req, ids) => catalogRepo.listStreams(req, ids),
    searchVodStreams: (req, ids) => catalogRepo.searchStreams(req, ids),
    getVodStream: catalogRepo.getStream,
    getVodInfo: async () => null,
    listSeriesCategories: () => [],
    listSeries: (req, ids) => seriesRepo.listSeries(req, ids),
    searchSeries: (req, ids) => seriesRepo.searchSeries(req, ids),
    getSeries: seriesRepo.getSeries,
    getSeriesInfo: async (seriesId: number, sourceId?: string) => ({
      ...show(seriesId, `Série ${seriesId}`),
      sourceId,
      cast: null,
      director: null,
      backdropUrls: [],
      trailer: null,
      seasons: []
    }),
    searchLiveChannels: () => none,
    listFavorites: () => [],
    listProgress: () => [],
    getProgress: () => null,
    resolveMediaStream: () => ({ url: 'http://127.0.0.1:9/x.mkv' }),
    player: { getStatus: () => idle },
    titleVersions: titleCopies,
    titlePlayed: choices.played,
    ...over
  } as unknown as RemoteServerDeps
  const srv = new RemoteServer(null, '127.0.0.1')
  servers.push(srv)
  srv.attach(deps)
  const st = await srv.configure({ enabled: true, port: 0 })
  const Cookie = await pairPhone(st)
  const token = new URL(st.pairUrl!).searchParams.get('t')!
  return {
    get: async <T>(path: string) => {
      const r = await fetch(`${st.baseUrl}${path}`, { headers: { Cookie } })
      expect(r.status).toBe(200)
      return (await r.json()) as T
    },
    tvPost: async (path, body) =>
      (
        await fetch(`${st.baseUrl}${path}`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${deriveSessionValue(token)}`,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify(body)
        })
      ).status
  }
}

beforeAll(() => void initDatabase())
afterAll(() => {
  closeDatabase()
  rmSync(dir, { recursive: true, force: true })
})
beforeEach(() => {
  versionsRepo.onSourceOrder(() => ['a', 'b'])
  for (const t of ['vod_streams', 'series', 'title_choices'])
    getDb().prepare(`DELETE FROM ${t}`).run()
  catalogRepo.upsertStreams([film(10, 'FR - Dune (2021) 4K'), film(11, 'Dune (2021) HD')], 'a')
  catalogRepo.upsertStreams([film(10, 'VOSTFR - Dune (2021) HD'), film(20, 'Heat (1995)')], 'b')
  seriesRepo.upsertSeries([show(3, 'FR - Dark (2017) 4K')], 'a')
  seriesRepo.upsertSeries([show(3, 'Lupin (2021)'), show(4, 'Dark (2017)')], 'b')
})
afterEach(async () => {
  for (const s of servers.splice(0)) await s.configure({ enabled: false, port: 0 })
})

const refs = (items: { id: number; sourceId?: string }[]): string[] =>
  items.map((i) => `${i.sourceId}/${i.id}`)

describe('the lists of the phone and the TVs', () => {
  it('show one card per title, with its name and how many versions it has', async () => {
    const { get } = await start()
    const films = await get<BrowseResponse>('/api/browse?kind=movie&source=all&sortBy=name')
    expect(films.items.map((i) => [i.title, i.versionCount])).toEqual([
      ['Dune', 3],
      ['Heat', 1]
    ])
    expect(films.total).toBe(2)
    const own = await get<BrowseResponse>('/api/browse?kind=movie&source=master')
    expect(
      own.items.map((i) => [i.title, i.versionCount]),
      'the sources shown only'
    ).toEqual([['Dune', 2]])
    const series = await get<BrowseResponse>('/api/browse?kind=series&source=all&sortBy=name')
    expect(series.items.map((i) => [i.title, i.versionCount])).toEqual([
      ['Dark', 2],
      ['Lupin', 1]
    ])
    const found = await get<SearchResponse>('/api/search?q=dune&source=all')
    expect(found.movies!.map((i) => [i.title, i.versionCount])).toEqual([['Dune', 3]])
  })

  it('say a film is on the PC when another of its copies is', async () => {
    const { get } = await start({ listCompletedMovieIds: () => [11] })
    const { items } = await get<BrowseResponse>('/api/browse?kind=movie&source=all&sortBy=name')
    expect(items.map((i) => [i.id, i.local])).toEqual([
      [10, true],
      [20, false]
    ])
    const found = await get<SearchResponse>('/api/search?q=dune&source=all')
    expect(found.movies!.map((i) => i.local)).toEqual([true])
  })
})

describe('the page of a title on the phone and the TVs', () => {
  it('opens from a card on the copy watched last, and on the exact one otherwise', async () => {
    const { get } = await start()
    const card = '/api/movie?id=10&sourceId=a&source=all'
    expect(refs([await get<MovieDetail>(`${card}&latest=1`)]), 'never watched').toEqual(['a/10'])
    choices.played('movie', 'b', 10)
    expect(refs([await get<MovieDetail>(`${card}&latest=1`)])).toEqual(['b/10'])
    expect(refs([await get<MovieDetail>(card)])).toEqual(['a/10'])
    // Out of the sources shown: not opened from there.
    expect(
      refs([await get<MovieDetail>('/api/movie?id=10&sourceId=a&source=master&latest=1')])
    ).toEqual(['a/10'])
    choices.played('series', 'b', 4)
    expect(
      refs([await get<SeriesDetail>('/api/series?id=3&sourceId=a&source=all&latest=1')])
    ).toEqual(['b/4'])
  })

  it('offers the versions, the one shown marked, and names the source when it matters', async () => {
    const { get } = await start()
    const { versions } = await get<MovieDetail>('/api/movie?id=11&sourceId=a&source=all')
    expect(refs(versions).sort()).toEqual(['a/10', 'a/11', 'b/10'])
    expect(refs(versions.filter((v) => v.current))).toEqual(['a/11'])
    expect(new Set(versions.map((v) => v.label)).size, 'told apart').toBe(3)
    // Two providers may give two copies the same number.
    const same = await get<MovieDetail>('/api/movie?id=10&sourceId=b&source=all')
    expect(refs(same.versions.filter((v) => v.current))).toEqual(['b/10'])
    expect(versions.find((v) => v.sourceId === 'b')!.label).toContain('Seconde')
    const own = await get<MovieDetail>('/api/movie?id=11&sourceId=a&source=master')
    expect(own.versions.map((v) => v.label).join()).not.toContain('Principale')
    const series = await get<SeriesDetail>('/api/series?id=3&sourceId=a&source=all')
    expect(refs(series.versions).sort()).toEqual(['a/3', 'b/4'])
    expect((await get<MovieDetail>('/api/movie?id=20&sourceId=b&source=all')).versions).toEqual([])
  })

  it('still opens when the versions cannot be read', async () => {
    const { get } = await start({
      titleVersions: () => {
        throw new Error('illisible')
      }
    })
    const page = await get<MovieDetail>('/api/movie?id=10&sourceId=b&source=all&latest=1')
    expect([refs([page]), page.versions]).toEqual([['b/10'], []])
  })

  it('opens next on the copy a TV started, and playing never waits for that', async () => {
    const { get, tvPost } = await start()
    const link = (body: object): Promise<number> =>
      tvPost('/api/media-link', { client: 'tizen', ...body })
    expect(await link({ type: 'movie', id: 10, sourceId: 'b' })).toBe(200)
    const page = '/api/movie?id=10&sourceId=a&source=all&latest=1'
    expect(refs([await get<MovieDetail>(page)])).toEqual(['b/10'])
    const { tvPost: broken } = await start({
      titlePlayed: () => {
        throw new Error('la table ne s’écrit pas')
      }
    })
    expect(
      await broken('/api/media-link', { client: 'tizen', type: 'movie', id: 10, sourceId: 'b' })
    ).toBe(200)
  })
})
