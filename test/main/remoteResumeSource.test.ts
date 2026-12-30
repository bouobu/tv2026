import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  fileProgress,
  InvokeChannels,
  type PlayerStatus,
  type ResumeItem,
  type SeriesInfo,
  type WatchProgress
} from '@shared/index'
import { deriveSessionValue } from '@main/remoteServer/auth'
import { RemoteServer, type RemoteServerDeps } from '@main/remoteServer/RemoteServer'
import { pairPhone } from './pairPhone'

const dir = mkdtempSync(join(tmpdir(), 'tv2026-resume-'))
vi.mock('electron', () => ({ app: { getPath: () => dir } }))

const { initDatabase, closeDatabase, getDb } = await import('@main/store/db')
const downloadsRepo = await import('@main/store/downloadsRepo')
const libraryRepo = await import('@main/store/libraryRepo')
const connectionsStore = await import('@main/secrets/connectionsStore')
const progressRepo = await import('@main/store/progressRepo')
const settingsRepo = await import('@main/store/settingsRepo')
const { catalogRepo, favoritesRepo, householdFavouritesRepo, seriesRepo } =
  await import('@main/store')
const { createProgressSink } = await import('@main/player/progressTracker')
const { handlers } = await import('@main/ipc/handlers')
const { playerController } = await import('@main/player/PlayerController')

const IDLE_PLAYER: PlayerStatus = {
  state: 'idle',
  positionSecs: 0,
  durationSecs: null,
  volume: 80,
  muted: false,
  fullscreen: false,
  source: null,
  title: null,
  recording: false
}

const servers: RemoteServer[] = []

function progress(over: Partial<WatchProgress>): WatchProgress {
  return {
    kind: 'movie',
    itemId: 1,
    positionSecs: 120,
    durationSecs: 3600,
    watched: false,
    updatedAt: 1,
    name: 'Titre',
    image: null,
    containerExtension: 'mkv',
    seriesId: null,
    ...over
  }
}

/** Série 3 : les épisodes de la source « a » sont 10x, ceux de la source « b » 30x. */
function seriesInfo(sourceId: string): SeriesInfo {
  const base = sourceId === 'b' ? 300 : 100
  return {
    sourceId,
    seriesId: 3,
    name: `Série ${sourceId}`,
    plot: null,
    cast: null,
    director: null,
    genre: null,
    year: null,
    rating: null,
    cover: null,
    backdropUrls: [],
    trailer: null,
    seasons: [
      {
        seasonNumber: 1,
        name: null,
        episodes: [1, 2].map((n) => ({
          episodeId: base + n,
          title: `E${n}`,
          season: 1,
          episodeNum: n,
          containerExtension: 'mkv',
          durationSecs: 1500,
          plot: null,
          rating: null,
          image: null
        }))
      }
    ]
  }
}

function makeDeps(overrides: Partial<RemoteServerDeps> = {}): RemoteServerDeps {
  return {
    platform: 'win32',
    emit: vi.fn() as unknown as RemoteServerDeps['emit'],
    getForbiddenUrlTokens: () => [],
    log: vi.fn(),
    listConnections: () => [
      { id: 'a', name: 'Principale', isMaster: true, includeInMix: true, maxConnections: 1 },
      { id: 'b', name: 'Seconde', isMaster: false, includeInMix: true, maxConnections: 1 }
    ],
    getMasterConnectionId: () => 'a',
    listLibrary: () => [],
    getLibraryItem: () => null,
    findLibraryByStream: () => null,
    resolveLibraryFile: async () => null,
    getCompletedDownloadPath: () => null,
    listCompletedMovieIds: () => [],
    listVodCategories: () => [],
    listVodStreams: () => ({ total: 0, page: 1, pageSize: 30, items: [] }),
    searchVodStreams: () => ({ total: 0, page: 1, pageSize: 20, items: [] }),
    getVodStream: () => null,
    getVodInfo: async () => null,
    catalogCounts: () => ({ categories: 0, streams: 0 }),
    listSeriesCategories: () => [],
    listSeries: () => ({ total: 0, page: 1, pageSize: 30, items: [] }),
    searchSeries: () => ({ total: 0, page: 1, pageSize: 20, items: [] }),
    getSeries: () => null,
    getSeriesInfo: async (_id, sourceId) => seriesInfo(sourceId ?? 'a'),
    getCachedSeriesInfo: (_id, sourceId) => seriesInfo(sourceId ?? 'a'),
    seriesCounts: () => ({ categories: 0, series: 0 }),
    listLiveCategories: () => [],
    listLiveChannels: () => ({ total: 0, page: 1, pageSize: 30, items: [] }),
    searchLiveChannels: () => ({ total: 0, page: 1, pageSize: 20, items: [] }),
    getLiveChannel: () => null,
    liveCounts: () => ({ categories: 0, channels: 0 }),
    refreshMovies: async () => ({ categories: 0, streams: 0 }),
    refreshSeries: async () => ({ categories: 0, series: 0 }),
    refreshLive: async () => ({ categories: 0, channels: 0 }),
    listFavorites: () => [],
    addFavorite: vi.fn(),
    removeFavorite: vi.fn(),
    listProgress: () => [],
    getProgress: () => null,
    enqueueDownload: vi.fn(async () => ({ ok: false as const, message: 'unused' })),
    player: {
      getStatus: () => IDLE_PLAYER,
      pause: async () => IDLE_PLAYER,
      resume: async () => IDLE_PLAYER,
      stopFromUser: async () => IDLE_PLAYER,
      seek: async () => IDLE_PLAYER,
      setVolume: async () => IDLE_PLAYER,
      setFullscreen: async () => IDLE_PLAYER,
      cycleAudio: async () => IDLE_PLAYER,
      cycleSubtitle: async () => IDLE_PLAYER,
      relayKey: async () => undefined
    },
    runPowerAction: () => ({ ok: true }),
    ...overrides
  }
}

async function start(overrides?: Partial<RemoteServerDeps>): Promise<{
  resume: () => Promise<ResumeItem[]>
  get: (path: string) => Promise<unknown>
  post: (path: string, body: unknown) => Promise<Response>
  tvOnline: () => Promise<void>
  tvPost: (path: string, body: unknown) => Promise<unknown>
}> {
  const srv = new RemoteServer(null, '127.0.0.1')
  servers.push(srv)
  srv.attach(makeDeps(overrides))
  const st = await srv.configure({ enabled: true, port: 0 })
  const Cookie = await pairPhone(st)
  const token = new URL(st.pairUrl!).searchParams.get('t')!
  const tvPost = async (path: string, body: unknown): Promise<unknown> => {
    const r = await fetch(`${st.baseUrl}${path}`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${deriveSessionValue(token)}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify(body)
    })
    expect(r.status).toBe(200)
    return r.json()
  }
  return {
    tvPost,
    tvOnline: async () => void (await tvPost('/api/tizen/poll', { waitMs: 0 })),
    get: async (path) => (await fetch(`${st.baseUrl}${path}`, { headers: { Cookie } })).json(),
    resume: async () => {
      const r = await fetch(`${st.baseUrl}/api/resume`, { headers: { Cookie } })
      expect(r.status).toBe(200)
      return ((await r.json()) as { items: ResumeItem[] }).items
    },
    post: (path, body) =>
      fetch(`${st.baseUrl}${path}`, {
        method: 'POST',
        headers: { Cookie, 'Content-Type': 'application/json' },
        body: JSON.stringify(body)
      })
  }
}

afterAll(() => {
  closeDatabase()
  rmSync(dir, { recursive: true, force: true })
})

afterEach(async () => {
  for (const s of servers.splice(0)) await s.stop()
})

describe('/api/resume : source des reprises', () => {
  it('indique la source de chaque reprise', async () => {
    const api = await start({
      listProgress: () => [
        progress({ itemId: 7, sourceId: 'a' }),
        progress({ itemId: 7, sourceId: 'b' })
      ]
    })
    const items = await api.resume()
    expect(items.map((i) => [i.id, i.sourceId, i.sourceName])).toEqual([
      [7, 'a', undefined],
      [7, 'b', 'Seconde']
    ])
  })

  it('donne la source principale à une reprise qui n’en a pas', async () => {
    const api = await start({ listProgress: () => [progress({ itemId: 7 })] })
    expect((await api.resume())[0]?.sourceId).toBe('a')
  })

  it('cherche le fichier téléchargé dans la source du titre', async () => {
    const getCompletedDownloadPath = vi.fn((_id: number, _kind: string, sourceId?: string) =>
      sourceId === 'b' ? '/dl/b.mkv' : null
    )
    const api = await start({
      getCompletedDownloadPath,
      // Les deux sources ont un film 7 : seul celui de « b » est téléchargé.
      listCompletedMovieIds: () => [7],
      listProgress: () => [
        progress({ itemId: 7, sourceId: 'a' }),
        progress({ itemId: 7, sourceId: 'b' }),
        progress({ kind: 'series', itemId: 301, seriesId: 3, sourceId: 'b' })
      ]
    })
    expect((await api.resume()).map((i) => i.local)).toEqual([false, true, true])
    expect(getCompletedDownloadPath).toHaveBeenCalledWith(301, 'series', 'b')
  })

  it('cherche l’épisode suivant dans la source de l’épisode vu', async () => {
    const getCachedSeriesInfo = vi.fn((_id: number, sourceId?: string) =>
      seriesInfo(sourceId ?? 'a')
    )
    const getCompletedDownloadPath = vi.fn(() => null)
    const api = await start({
      getCachedSeriesInfo,
      getCompletedDownloadPath,
      listProgress: () => [
        progress({ kind: 'series', itemId: 301, seriesId: 3, sourceId: 'b', watched: true })
      ]
    })
    const items = await api.resume()
    expect(getCachedSeriesInfo).toHaveBeenCalledWith(3, 'b')
    expect(getCompletedDownloadPath).toHaveBeenCalledWith(302, 'series', 'b')
    expect(items[0]).toMatchObject({
      id: 302,
      seriesId: 3,
      sourceId: 'b',
      sourceName: 'Seconde',
      nextUp: true
    })
  })

  it('garde deux « à suivre » quand deux sources ont la même série 3', async () => {
    const api = await start({
      listProgress: () => [
        progress({ kind: 'series', itemId: 101, seriesId: 3, sourceId: 'a', watched: true }),
        progress({ kind: 'series', itemId: 301, seriesId: 3, sourceId: 'b', watched: true })
      ]
    })
    expect((await api.resume()).map((i) => [i.id, i.sourceId])).toEqual([
      [102, 'a'],
      [302, 'b']
    ])
  })

  it('ne masque pas un « à suivre » à cause d’une autre source', async () => {
    const api = await start({
      getCachedSeriesInfo: () => seriesInfo('a'),
      listProgress: () => [
        // « b » : série 3 en cours, et épisode 102 vu dans « b ».
        progress({ kind: 'series', itemId: 101, seriesId: 3, sourceId: 'b' }),
        progress({ kind: 'series', itemId: 102, seriesId: 3, sourceId: 'b', watched: true }),
        progress({ kind: 'series', itemId: 101, seriesId: 3, sourceId: 'a', watched: true })
      ]
    })
    expect((await api.resume()).map((i) => [i.id, i.sourceId, i.nextUp])).toEqual([
      [101, 'b', undefined],
      [102, 'a', true]
    ])
  })
})

describe('/api/favorite : le fournisseur du titre', () => {
  it('dit à la TV si le favori est du fournisseur principal, le sien', async () => {
    const removeFavorite = vi.fn()
    const api = await start({ removeFavorite })
    const star = (over: object): Promise<unknown> =>
      api.tvPost('/api/favorite', { kind: 'movie', id: 7, favorite: false, ...over })
    expect(await star({ sourceId: 'b' })).toEqual({ ok: true, favorite: false, shared: false })
    expect(await star({ sourceId: 'a' })).toMatchObject({ shared: true })
    // Une app TV d'avant ne dit pas la source : c'est la principale.
    expect(await star({})).toMatchObject({ shared: true })
    expect(removeFavorite.mock.calls.map((c) => c[2])).toEqual(['b', 'a', 'a'])
  })

  it('le dit aussi quand le favori est ajouté : film, série ou chaîne', async () => {
    const addFavorite = vi.fn()
    const title = (sourceId?: string): object => ({ sourceId, streamId: 7, seriesId: 7, name: 'x' })
    const api = await start({
      addFavorite,
      getVodStream: ((_id, s) => title(s)) as RemoteServerDeps['getVodStream'],
      getSeries: ((_id, s) => title(s)) as RemoteServerDeps['getSeries'],
      getLiveChannel: ((_id, s) => title(s)) as RemoteServerDeps['getLiveChannel']
    })
    for (const kind of ['movie', 'series', 'live']) {
      const star = (sourceId: string): Promise<unknown> =>
        api.tvPost('/api/favorite', { kind, id: 7, favorite: true, sourceId })
      expect(await star('b')).toEqual({ ok: true, favorite: true, shared: false })
      expect(await star('a')).toEqual({ ok: true, favorite: true, shared: true })
    }
    expect(addFavorite.mock.calls.map(([f]) => f.sourceId)).toEqual(['b', 'a', 'b', 'a', 'b', 'a'])
  })
})

describe('/api/progress : un fichier de la Bibliothèque', () => {
  it.each([
    ['movie', 'movie'],
    ['episode', 'series']
  ] as const)(
    'rend à la TV la ligne du fichier, pas celle du même numéro ailleurs : %s',
    async (type, kind) => {
      const rows = new Map<string, WatchProgress>()
      const key = (k: string, id: number, sourceId = 'default'): string => `${k}/${id}/${sourceId}`
      // Le titre 7 du fournisseur principal est commencé ; le fichier est le titre 7 du second.
      rows.set(key(kind, 7), progress({ kind, itemId: 7, sourceId: 'default', positionSecs: 1800 }))
      const file = (sourceId: string): object => ({
        id: 1,
        kind: type,
        streamId: 7,
        seriesId: kind === 'series' ? 3 : null,
        sourceId,
        title: 'x',
        image: null,
        containerExtension: 'mkv'
      })
      const api = await start({
        getMasterConnectionId: () => 'default',
        getLibraryItem: ((id: number) =>
          file(id === 1 ? 'b' : 'default')) as RemoteServerDeps['getLibraryItem'],
        saveProgress: ((p) =>
          void rows.set(
            key(p.kind, p.itemId, p.sourceId),
            progress(p)
          )) as RemoteServerDeps['saveProgress'],
        getProgress: ((k, id, s) =>
          rows.get(key(k, id, s)) ?? null) as RemoteServerDeps['getProgress']
      })
      const save = (id: number): Promise<unknown> =>
        api.tvPost('/api/progress', { type: 'library', id, positionSecs: 60, durationSecs: 6000 })
      expect(await save(1)).toEqual({ ok: true })
      expect(rows.get(key(kind, 7, 'b'))?.positionSecs).toBe(60)
      expect(rows.get(key(kind, 7))?.positionSecs).toBe(1800)
      // Un fichier du fournisseur principal, celui de la TV : elle garde sa ligne.
      expect(await save(2)).toMatchObject({ entry: { kind, id: 7, positionSecs: 60 } })
    }
  )
})

describe('/api/progress : « Ma liste »', () => {
  it('dit le titre regardé sur un téléphone ou une TV, avec son fournisseur, passé trente secondes', async () => {
    const watched: unknown[][] = []
    const api = await start({
      getVodStream: ((id: number, sourceId?: string) =>
        id === 7
          ? { streamId: 7, name: 'x', streamIcon: null, containerExtension: 'mkv', sourceId }
          : null) as RemoteServerDeps['getVodStream'],
      getSeries: ((id: number, sourceId?: string) =>
        id === 3
          ? { seriesId: 3, name: 'x', cover: null, sourceId }
          : null) as RemoteServerDeps['getSeries'],
      getLibraryItem: ((id: number) => ({
        id,
        kind: id === 3 ? 'episode' : 'movie',
        streamId: id === 3 ? 70 : 7,
        seriesId: id === 3 ? 4 : null,
        sourceId: id === 2 ? undefined : 'c',
        title: 'x',
        image: null,
        containerExtension: 'mkv'
      })) as unknown as RemoteServerDeps['getLibraryItem'],
      getProgress: (() => null) as RemoteServerDeps['getProgress'],
      saveProgress: () => undefined,
      titleWatched: (...args) => {
        watched.push(args)
        throw new Error('the table cannot be written')
      }
    })
    const say = async (body: object, positionSecs: number): Promise<number> =>
      (await api.post('/api/progress', { ...body, positionSecs, durationSecs: 6000 })).status
    const movie = { type: 'movie', id: 7, sourceId: 'b' }
    const before = Date.now()
    expect(await say(movie, 29)).toBe(200)
    expect(watched).toEqual([])
    expect(await say(movie, 30), 'the list never fails the report').toBe(200)
    expect(await say(movie, 40)).toBe(200)
    expect(watched.map((w) => w.slice(0, 3))).toEqual([
      ['movie', 'b', 7],
      ['movie', 'b', 7]
    ])
    expect(watched[0]![3]).toBeGreaterThanOrEqual(before)
    expect(watched[1]![3], 'one playback, one start').toBe(watched[0]![3])
    // Each at its resume point first, where nothing was watched yet.
    const watch = async (body: object): Promise<void> => {
      const known = watched.length
      await say(body, 600)
      expect(watched).toHaveLength(known)
      await say(body, 615)
    }
    await watch({ type: 'episode', id: 70, seriesId: 3, sourceId: 'b' })
    // Another episode of that series, opened at its own resume point: another playback.
    await say({ type: 'episode', id: 71, seriesId: 3, sourceId: 'b' }, 900)
    await watch({ type: 'library', id: 1 })
    await watch({ type: 'library', id: 3 })
    // A file whose provider is not known, a film the catalogue no longer has.
    await watch({ type: 'library', id: 2 })
    await watch({ type: 'movie', id: 8, sourceId: 'b' })
    expect(watched.slice(2).map((w) => [...w.slice(0, 3), w[4]])).toEqual([
      ['series', 'b', 3, undefined],
      ['movie', 'c', 7, 1],
      ['series', 'c', 4, 3]
    ])
  })
})

describe('/api/resume : épisode dont la série est inconnue', () => {
  const orphan = (over: Partial<WatchProgress> = {}) =>
    progress({ kind: 'series', itemId: 901, seriesId: null, ...over })
  const file = (id: number, filePath: string, sourceId?: string) =>
    ({ id, kind: 'episode', streamId: 901, filePath, sourceId }) as never

  it('donne le fichier de la Bibliothèque, sans rien changer au reste', async () => {
    const api = await start({
      listProgress: () => [orphan()],
      listLibrary: () => [file(31, '/nas/e.mkv')],
      findLibraryByStream: () => file(31, '/nas/e.mkv'),
      resolveLibraryFile: async (path) => path
    })
    expect(await api.resume()).toEqual([
      {
        kind: 'series',
        id: 901,
        seriesId: null,
        sourceId: 'a',
        title: 'Titre',
        image: null,
        positionSecs: 120,
        durationSecs: 3600,
        local: true,
        libraryId: 31
      }
    ])
  })

  it('n’en donne pas quand le fichier manque', async () => {
    const api = await start({
      listProgress: () => [orphan()],
      listLibrary: () => [file(31, '/nas/e.mkv')]
    })
    expect((await api.resume())[0]).not.toHaveProperty('libraryId')
  })

  it('prend le fichier téléchargé depuis la source de la reprise', async () => {
    const api = await start({
      listProgress: () => [orphan({ sourceId: 'b' })],
      listLibrary: () => [file(31, '/dl/a.mkv', 'a'), file(32, '/dl/b.mkv', 'b')],
      resolveLibraryFile: async (path) => path
    })
    expect((await api.resume())[0]).toMatchObject({ sourceId: 'b', libraryId: 32 })
  })

  it('ne donne pas le fichier d’une autre source', async () => {
    const api = await start({
      listProgress: () => [orphan({ sourceId: 'a' })],
      listLibrary: () => [file(32, '/dl/b.mkv', 'b')],
      resolveLibraryFile: async (path) => path
    })
    expect((await api.resume())[0]).not.toHaveProperty('libraryId')
  })

  it('une source secondaire ne prend pas un fichier dont la source est inconnue', async () => {
    const api = await start({
      listProgress: () => [orphan({ sourceId: 'b' })],
      listLibrary: () => [file(31, '/nas/e.mkv')],
      resolveLibraryFile: async (path) => path
    })
    expect((await api.resume())[0]).not.toHaveProperty('libraryId')
  })
})

/** Un fichier de la Bibliothèque ; `from` : la source de son téléchargement. */
function addFile(name: string, streamId: number, from?: string, addedAt = 1): number {
  const filePath = join(dir, name)
  writeFileSync(filePath, 'x')
  if (from) {
    const download = downloadsRepo.addDownload({
      sourceId: from,
      streamId,
      kind: 'series',
      name,
      fileName: name,
      destPath: filePath,
      containerExtension: 'mkv'
    })
    downloadsRepo.archiveToHistory(download.id, 'completed')
  }
  return libraryRepo.upsertLibraryItem({
    kind: 'episode',
    source: from ? 'download' : 'scan',
    streamId,
    title: name,
    filePath,
    containerExtension: 'mkv',
    addedAt
  }).id
}

/** Le serveur sur la vraie base. */
const storeDeps: Partial<RemoteServerDeps> = {
  listLibrary: () => libraryRepo.listLibraryItems(),
  getLibraryItem: (id) => libraryRepo.getLibraryItem(id),
  findLibraryByStream: (id, kind) => libraryRepo.findLibraryItemByStream(id, kind),
  resolveLibraryFile: async (path) => (existsSync(path) ? path : null),
  getCompletedDownloadPath: (id, kind, sourceId) =>
    downloadsRepo.getCompletedPath(id, kind, sourceId),
  listProgress: () => progressRepo.listProgress(),
  getProgress: (kind, id, sourceId) => progressRepo.getProgress(kind, id, sourceId),
  saveProgress: (entry) => progressRepo.saveProgress(entry)
}

const orphanRow = (sourceId: string, positionSecs = 120): void =>
  progressRepo.saveProgress({
    sourceId,
    kind: 'series',
    itemId: 901,
    positionSecs,
    durationSecs: 1500,
    watched: false,
    name: 'E1',
    image: null,
    containerExtension: 'mkv',
    seriesId: null
  })

describe('fichier de la Bibliothèque : la progression suit sa source', () => {
  beforeAll(() => void initDatabase())
  beforeEach(() => {
    for (const table of ['watch_progress', 'library_items', 'download_queue', 'download_history']) {
      getDb().prepare(`DELETE FROM ${table}`).run()
    }
  })

  it('reprend, avance puis sort de la liste', async () => {
    const libraryId = addFile('b.mkv', 901, 'b')
    orphanRow('b')
    const api = await start(storeDeps)
    expect(await api.resume()).toMatchObject([{ sourceId: 'b', positionSecs: 120, libraryId }])

    const play = { type: 'library', id: libraryId }
    expect((await api.post('/api/play', { ...play, target: 'pc' })).status).toBe(200)
    await api.post('/api/progress', { ...play, positionSecs: 600, durationSecs: 1500 })
    expect(await api.resume()).toMatchObject([{ sourceId: 'b', positionSecs: 600, libraryId }])

    await api.post('/api/progress', { ...play, positionSecs: 1450, durationSecs: 1500 })
    expect(await api.resume()).toEqual([])
  })

  it('lance sur le PC et sur la TV à la position de cette source', async () => {
    const libraryId = addFile('b.mkv', 901, 'b')
    orphanRow('b', 600)
    const emit = vi.fn()
    const api = await start({ ...storeDeps, emit: emit as unknown as RemoteServerDeps['emit'] })
    await api.post('/api/play', { type: 'library', id: libraryId, target: 'pc' })
    expect(emit.mock.calls.at(-1)![1]).toMatchObject({ sourceId: 'b', startSecs: 595 })
    await api.tvOnline()
    const link = (await api.tvPost('/api/media-link', {
      type: 'library',
      id: libraryId,
      client: 'tizen'
    })) as {
      resumeSecs: number
    }
    expect(link.resumeSecs).toBe(595)
  })

  it('montre cette position dans la Bibliothèque du téléphone', async () => {
    addFile('b.mkv', 901, 'b')
    orphanRow('b', 600)
    progressRepo.saveProgress({
      ...progressRepo.listProgress()[0]!,
      sourceId: 'a',
      positionSecs: 90
    })
    const api = await start(storeDeps)
    const library = JSON.stringify(await api.get('/api/library'))
    expect(library).toContain('"resumeSecs":595')
  })

  it('choisit le plus récent des fichiers lisibles de la source', async () => {
    const older = addFile('older.mkv', 901, 'b', 1)
    addFile('gone.mkv', 901, 'b', 2)
    addFile('other.mkv', 901, 'a', 3)
    rmSync(join(dir, 'gone.mkv'))
    orphanRow('b')
    const api = await start(storeDeps)
    expect((await api.resume())[0]).toMatchObject({ libraryId: older })
  })

  it('sans source connue, enregistre comme avant', async () => {
    const libraryId = addFile('scan.mkv', 901)
    const api = await start(storeDeps)
    await api.post('/api/progress', {
      type: 'library',
      id: libraryId,
      positionSecs: 600,
      durationSecs: 1500
    })
    expect(progressRepo.listProgress().map((p) => p.sourceId)).toEqual(['default'])
    expect(libraryRepo.getLibraryItem(libraryId)).not.toHaveProperty('sourceId')
  })

  it('le bureau lance un fichier sous sa source, pas sous la principale', async () => {
    const play = vi.spyOn(playerController, 'play').mockResolvedValue(IDLE_PLAYER)
    const libraryId = addFile('b.mkv', 901, 'b')
    await handlers[InvokeChannels.PLAYER_PLAY]({ kind: 'local', libraryId })
    const filePath = join(dir, 'b.mkv')
    expect(play.mock.calls[0]![0]).toMatchObject({ sourceId: 'b', filePath, libraryId })
    play.mockRestore()
  })

  it('le bureau ne range pas sous la principale un fichier de source inconnue', async () => {
    const master = vi.spyOn(connectionsStore, 'getMasterConnectionId').mockReturnValue('a')
    const play = vi.spyOn(playerController, 'play').mockResolvedValue(IDLE_PLAYER)
    const file = libraryRepo.getLibraryItem(addFile('scan.mkv', 901))!
    await handlers[InvokeChannels.PLAYER_PLAY]({ kind: 'local', libraryId: file.id, streamId: 901 })
    const played = play.mock.calls[0]![0]
    play.mockRestore()
    master.mockRestore()
    createProgressSink(vi.fn(), null).position({ ...played, mediaKind: 'series' }, 700, 1500, {
      ended: false,
      final: true
    })
    // Relu comme le fait l'app : sans source.
    expect(
      fileProgress((s) => progressRepo.getProgress('series', 901, s), file.sourceId, file)
        ?.positionSecs
    ).toBe(700)
  })

  describe('« Ma liste », quand le bureau lit un fichier téléchargé', () => {
    beforeEach(() => {
      getDb().exec('DELETE FROM favorites; DELETE FROM vod_streams; DELETE FROM series')
      const row = { rating: null, categoryId: '', year: null }
      const film = { ...row, streamIcon: null, containerExtension: 'mkv', addedAt: null }
      const show = { ...row, cover: null, lastModified: null, plot: null, genre: null }
      catalogRepo.upsertStreams([{ ...film, streamId: 7, name: 'FR - Dune (2021)' }], 'b')
      seriesRepo.upsertSeries([{ ...show, seriesId: 3, name: 'FR - Dark (2017)' }], 'b')
      favoritesRepo.addFavorite({ kind: 'movie', itemId: 7, name: 'x', sourceId: 'b', addedAt: 1 })
      favoritesRepo.addFavorite({ kind: 'series', itemId: 3, name: 'x', sourceId: 'b', addedAt: 1 })
    })

    /** Lit le fichier comme l'écran le demande, une minute, et rend ce qui reste. */
    const watch = async (
      kind: 'movie' | 'series',
      title: string,
      from: 'library' | 'page'
    ): Promise<string[]> => {
      const file = libraryRepo.getLibraryItem(addFile(`${kind}.mkv`, 901, 'b'))!
      const known = kind === 'movie' ? { streamId: 7 } : { streamId: 901, seriesId: 3 }
      libraryRepo.upsertLibraryItem({
        ...file,
        ...known,
        kind: kind === 'movie' ? 'movie' : 'episode',
        title,
        seriesName: kind === 'series' ? title : null
      })
      const settings = settingsRepo.getSettings()
      const inDir = vi
        .spyOn(settingsRepo, 'getSettings')
        .mockReturnValue({ ...settings, downloadDir: dir })
      const play = vi.spyOn(playerController, 'play').mockResolvedValue(IDLE_PLAYER)
      const answer = await handlers[InvokeChannels.PLAYER_PLAY]({
        kind: 'local',
        mediaKind: kind,
        sourceId: 'b',
        ...known,
        ...(from === 'library' ? { libraryId: file.id } : { filePath: file.filePath })
      })
      expect(answer).toMatchObject({ ok: true })
      const played = play.mock.calls[0]![0]
      play.mockRestore()
      inDir.mockRestore()
      const sink = createProgressSink(vi.fn(), null, (k, source, id, began, libraryId) => {
        householdFavouritesRepo.takeWatchedOff(k, source, id, began, () => 'compte', libraryId)
      })
      sink.started(played)
      sink.position(played, 60, 5400, { ended: false, final: false })
      return (['movie', 'series'] as const).flatMap((k) =>
        favoritesRepo.listFavorites(k).map((f) => `${f.kind} ${f.itemId}`)
      )
    }

    it('retire le film ou la série lancé de la Bibliothèque', async () => {
      expect(await watch('movie', 'Dune (2021)', 'library')).toEqual(['series 3'])
      expect(await watch('series', 'Dark (2017)', 'library')).toEqual([])
    })

    it('de même depuis une fiche ou « Reprendre », qui ne donnent que le chemin', async () => {
      expect(await watch('movie', 'Dune (2021)', 'page')).toEqual(['series 3'])
      expect(await watch('series', 'Dark (2017)', 'page')).toEqual([])
    })

    it('garde l’étoile quand ce numéro est un autre titre aujourd’hui', async () => {
      for (const from of ['library', 'page'] as const) {
        expect(await watch('movie', 'Heat (1995)', from)).toEqual(['movie 7', 'series 3'])
        expect(await watch('series', 'Lupin (2021)', from)).toEqual(['movie 7', 'series 3'])
      }
    })

    it('garde l’étoile pour un fichier que la Bibliothèque ne connaît pas', () => {
      const seen = vi.fn()
      const req = { kind: 'local' as const, sourceId: 'b', streamId: 7 }
      createProgressSink(vi.fn(), null, seen).position(
        { ...req, filePath: join(dir, 'inconnu.mkv') },
        60,
        5400,
        { ended: false, final: false }
      )
      expect(seen).not.toHaveBeenCalled()
    })
  })

  it('le bureau enregistre et reprend sous la source du fichier', () => {
    const file = libraryRepo.getLibraryItem(addFile('b.mkv', 901, 'b'))!
    expect(file.sourceId).toBe('b')
    expect(libraryRepo.listLibraryItems()[0]!.sourceId).toBe('b')
    const read = (): number | undefined =>
      fileProgress((s) => progressRepo.getProgress('series', 901, s), file.sourceId, file)
        ?.positionSecs
    // Une position d'avant (sans source) reste reprise tant que rien de plus récent n'existe.
    orphanRow('default', 300)
    expect(read()).toBe(300)
    createProgressSink(vi.fn(), null).position(
      {
        kind: 'local',
        mediaKind: 'series',
        streamId: 901,
        sourceId: file.sourceId,
        libraryId: file.id
      },
      700,
      1500,
      { ended: false, final: true }
    )
    expect(read()).toBe(700)
    expect(progressRepo.getProgress('series', 901)!.positionSecs).toBe(300)
  })
})

describe('lignes laissées par le défaut : la source du fichier et « default »', () => {
  beforeAll(() => void initDatabase())
  beforeEach(() => {
    for (const table of ['watch_progress', 'library_items', 'download_queue', 'download_history']) {
      getDb().prepare(`DELETE FROM ${table}`).run()
    }
  })

  const save = (
    sourceId: string,
    positionSecs: number,
    updatedAt: number,
    over: Partial<WatchProgress> = {}
  ): void => {
    progressRepo.saveProgress({
      ...progress({ kind: 'series', itemId: 901, name: 'E1', durationSecs: 1500 }),
      sourceId,
      positionSecs,
      ...over
    })
    getDb()
      .prepare('UPDATE watch_progress SET updated_at = ? WHERE source_id = ? AND item_id = 901')
      .run(updatedAt, sourceId)
  }
  const sources = (): (string | undefined)[] =>
    progressRepo
      .listProgress()
      .map((p) => p.sourceId)
      .sort()

  it('montre une entrée, à la position la plus récente, et la relance là', async () => {
    const libraryId = addFile('b.mkv', 901, 'b')
    save('b', 120, 1)
    save('default', 600, 2)
    const emit = vi.fn()
    const api = await start({ ...storeDeps, emit: emit as unknown as RemoteServerDeps['emit'] })
    expect(await api.resume()).toMatchObject([{ sourceId: 'b', positionSecs: 600, libraryId }])
    await api.post('/api/play', { type: 'library', id: libraryId, target: 'pc' })
    expect(emit.mock.calls.at(-1)![1]).toMatchObject({ sourceId: 'b', startSecs: 595 })
    expect(progressRepo.getProgress('series', 901, 'b')!.positionSecs).toBe(600)
    expect(sources()).toEqual(['b', 'default'])
  })

  it('la fiche de la série et la Bibliothèque lisent la même position', async () => {
    addFile('b.mkv', 301, 'b')
    for (const [sourceId, positionSecs, updatedAt] of [
      ['b', 120, 1],
      ['default', 600, 2]
    ] as const) {
      progressRepo.saveProgress({
        ...progress({ kind: 'series', itemId: 301, seriesId: 3, name: 'E1' }),
        sourceId,
        positionSecs
      })
      getDb()
        .prepare('UPDATE watch_progress SET updated_at = ? WHERE source_id = ?')
        .run(updatedAt, sourceId)
    }
    const api = await start(storeDeps)
    const series = JSON.stringify(await api.get('/api/series?id=3&sourceId=b'))
    expect(series).toContain('"resumeSecs":595')
    expect(JSON.stringify(await api.get('/api/library'))).toContain('"resumeSecs":595')
  })

  it('une ligne sans source d’une autre série ne sert pas au fichier', async () => {
    const libraryId = addFile('b.mkv', 901, 'b')
    getDb().prepare('UPDATE library_items SET series_id = 3 WHERE id = ?').run(libraryId)
    save('default', 600, 1, { seriesId: 4 })
    const emit = vi.fn()
    const api = await start({ ...storeDeps, emit: emit as unknown as RemoteServerDeps['emit'] })
    await api.post('/api/play', { type: 'library', id: libraryId, target: 'pc' })
    expect(emit.mock.calls.at(-1)![1].startSecs).toBeUndefined()
    await api.tvOnline()
    const link = (await api.tvPost('/api/media-link', {
      type: 'library',
      id: libraryId,
      client: 'tizen'
    })) as { resumeSecs: number }
    expect(link.resumeSecs).toBe(0)
    expect(JSON.stringify(await api.get('/api/library'))).not.toContain('"resumeSecs":595')
  })

  it('la fiche de la série lit la progression en une fois', async () => {
    addFile('b.mkv', 301, 'b')
    progressRepo.saveProgress({
      ...progress({ kind: 'series', itemId: 301, seriesId: 3, name: 'E1' }),
      sourceId: 'b',
      positionSecs: 600
    })
    const getProgress = vi.fn(storeDeps.getProgress!)
    const listProgress = vi.fn(storeDeps.listProgress!)
    const api = await start({ ...storeDeps, getProgress, listProgress })
    expect(JSON.stringify(await api.get('/api/series?id=3&sourceId=b'))).toContain(
      '"resumeSecs":595'
    )
    expect(getProgress).not.toHaveBeenCalled()
    expect(listProgress).toHaveBeenCalledTimes(1)
  })

  it('un épisode fini depuis ne revient pas', async () => {
    addFile('b.mkv', 901, 'b')
    save('b', 120, 1)
    save('default', 0, 2, { watched: true })
    const api = await start(storeDeps)
    expect(await api.resume()).toEqual([])
    expect(progressRepo.getProgress('series', 901, 'b')!.watched).toBe(true)
  })

  it('retirer l’entrée ne fait pas reparaître l’ancienne', async () => {
    addFile('b.mkv', 901, 'b')
    save('b', 120, 1)
    save('default', 600, 2)
    await handlers[InvokeChannels.PROGRESS_CLEAR]({ kind: 'series', itemId: 901, sourceId: 'b' })
    expect(sources()).toEqual([])
  })

  it('retirer l’entrée laisse un autre titre de même id', async () => {
    addFile('b.mkv', 901, 'b')
    save('b', 120, 1)
    save('default', 600, 2, { name: 'Autre' })
    const api = await start(storeDeps)
    expect(await api.resume()).toHaveLength(2)
    progressRepo.removeProgress('series', 901, 'b')
    expect(sources()).toEqual(['default'])
  })

  it('sans fichier de cette source, ne touche à rien d’autre', () => {
    save('b', 120, 1)
    save('default', 600, 2)
    expect(progressRepo.getProgress('series', 901, 'b')!.positionSecs).toBe(120)
    progressRepo.removeProgress('series', 901, 'b')
    expect(sources()).toEqual(['default'])
  })
})

describe('/api/play : position demandée', () => {
  const FILM = { type: 'movie', id: 7, sourceId: 'b' }
  const EPISODE = { type: 'episode', id: 301, seriesId: 3, sourceId: 'b' }
  /** Vu à 97 % : sans position demandée, la lecture repart du début. */
  const WATCHED = { positionSecs: 3500, watched: true }

  /** Lance par `/api/play` ; rend la position où chaque écran commence. */
  async function setup(saved: Partial<WatchProgress> = {}) {
    const emit = vi.fn()
    const api = await start({
      emit: emit as unknown as RemoteServerDeps['emit'],
      getProgress: (kind, itemId) => progress({ kind, itemId, sourceId: 'b', ...saved }),
      getVodStream: (streamId, sourceId) =>
        ({
          streamId,
          sourceId,
          name: 'Film',
          containerExtension: 'mkv',
          streamIcon: null
        }) as never,
      getLiveChannel: (streamId) => ({ streamId, name: 'Chaîne', icon: null }) as never,
      resolveMediaStream: () => ({ url: 'http://iptv.test/7.mkv' })
    })
    await api.tvOnline()
    const play = async (body: object): Promise<void> =>
      expect((await api.post('/api/play', body)).status).toBe(200)
    /** Ce que la TV demande en ouvrant un titre, avec toutes les versions de son app. */
    const tvOpens = async (payload: object): Promise<unknown> =>
      (
        (await api.tvPost('/api/media-link', { ...payload, client: 'tizen' })) as object & {
          resumeSecs: number
        }
      ).resumeSecs
    return {
      play,
      tvOpens,
      onTv: async (body: object, payload: object = FILM) => {
        await play({ ...payload, ...body, target: 'samsung' })
        return tvOpens(payload)
      },
      onPc: async (body: object, payload: object = FILM) => {
        await play({ ...payload, ...body, target: 'pc' })
        return (emit.mock.lastCall![1] as { startSecs?: number }).startSecs
      }
    }
  }

  it('sans position, reprend comme avant : 5 s avant la position enregistrée', async () => {
    const at = await setup()
    expect(await at.onTv({})).toBe(115)
    expect(await at.onPc({})).toBe(115)
    expect(await at.onTv({ fromStart: true })).toBe(115) // la TV l'ignore d'elle-même
    expect(await at.onPc({ fromStart: true })).toBeUndefined()
  })

  it.each([
    ['sous 60 s', 42.8, 42],
    ['au-delà de 92 %', 3500, 3500]
  ])('%s, commence à la position demandée', async (_, startSecs, expected) => {
    const at = await setup(startSecs > 60 ? WATCHED : { positionSecs: 42 })
    for (const payload of [FILM, EPISODE]) {
      expect(await at.onTv({}, payload)).toBe(0)
      expect(await at.onTv({ startSecs }, payload)).toBe(expected)
      expect(await at.onPc({}, payload)).toBeUndefined()
      expect(await at.onPc({ startSecs }, payload)).toBe(expected)
    }
  })

  it('zéro est une position ; « depuis le début » l’emporte', async () => {
    const at = await setup()
    expect(await at.onTv({ startSecs: 0 })).toBe(0)
    expect(await at.onPc({ startSecs: 0 })).toBe(0)
    expect(await at.onPc({ startSecs: 900, fromStart: true })).toBeUndefined()
    expect(await at.onTv({ startSecs: 900, fromStart: true })).toBe(115)
  })

  it.each([-1, '900', null])('ignore une position invalide : %j', async (startSecs) => {
    const at = await setup()
    expect(await at.onTv({ startSecs })).toBe(115)
    expect(await at.onPc({ startSecs })).toBe(115)
  })

  it('le direct n’a pas de position', async () => {
    const at = await setup()
    const live = { type: 'live', id: 201 }
    expect(await at.onTv({ startSecs: 900 }, live)).toBe(0)
    expect(await at.onPc({ startSecs: 900 }, live)).toBeUndefined()
  })

  it('ne sert qu’une fois, et qu’au titre lancé, dans sa source', async () => {
    const at = await setup()
    await at.play({ ...FILM, startSecs: 900, target: 'samsung' })
    expect(await at.tvOpens({ ...FILM, sourceId: 'a' })).toBe(115)
    expect(await at.tvOpens({ ...FILM, id: 8 })).toBe(115)
    expect(await at.tvOpens(FILM)).toBe(900)
    expect(await at.tvOpens(FILM)).toBe(115)
    // Un autre lancement l'oublie.
    await at.play({ ...FILM, startSecs: 900, target: 'samsung' })
    expect(await at.onTv({})).toBe(115)
  })
})

describe('messages au téléphone', () => {
  const bodies: Record<string, unknown> = {
    '/api/play': { target: 'samsung', type: 'movie', id: 1 },
    '/api/player': { target: 'samsung', action: 'toggle' },
    '/api/nav': { target: 'samsung', action: 'ok' },
    '/api/tv-search': { target: 'samsung', query: 'dune' }
  }

  it.each(Object.keys(bodies))('%s : TV hors ligne', async (path) => {
    const api = await start()
    const r = await api.post(path, bodies[path])
    expect(r.status).toBe(409)
    expect(((await r.json()) as { error: string }).error).toBe(
      'La TV est hors ligne. Ouvre Zapp sur la TV, puis réessaie.'
    )
  })

  it('refuse une action que la TV ne sait pas faire', async () => {
    const api = await start()
    await api.tvOnline()
    const r = await api.post('/api/player', { target: 'samsung', action: 'volume' })
    expect(r.status).toBe(400)
    expect(((await r.json()) as { error: string }).error).toBe(
      'Cette action n’est pas disponible sur la TV.'
    )
  })

  it('tutoie quand la connexion IPTV est déjà prise', async () => {
    const api = await start({
      getLiveChannel: () => ({
        streamId: 1,
        name: 'Chaîne',
        icon: null,
        number: 1,
        epgChannelId: null,
        categoryId: '1',
        hasArchive: false
      }),
      resolveMediaStream: () => ({ url: 'http://iptv.test/1.ts' }),
      player: {
        ...makeDeps().player,
        getStatus: () => ({ ...IDLE_PLAYER, state: 'playing', source: 'stream' })
      }
    })
    const r = await api.post('/api/media-link', { type: 'live', id: 1 })
    expect(r.status).toBe(409)
    expect(((await r.json()) as { error: string }).error).toBe(
      'La TV utilise déjà la connexion IPTV. Arrête la lecture sur la TV, ou télécharge la vidéo pour regarder à deux en même temps.'
    )
  })
})
