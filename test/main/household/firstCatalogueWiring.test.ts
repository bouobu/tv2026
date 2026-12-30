/**
 * The first catalogue as the app wires it: the real connections file, the real database and
 * the real import; only the household and the provider's answers are stood in for.
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { EventChannels, type LiveStream, type SeriesStream, type VodStream } from '@shared/index'
import type { SyncSource } from '@main/household/engine'
import { encodeAccount, identityOf } from '@main/household/accounts'
import { liveFavKey } from '@main/household/liveFavourites'
import { SyncTypes } from '@main/household/records'
import { XtreamError } from '@main/xtream/errors'

const dir = mkdtempSync(join(tmpdir(), 'tv2026-first-catalogue-'))
const household = { member: true }
let sources: SyncSource[] = []
/** What is asked of the providers, by address, in order. */
const asked: string[] = []
let refuses: string | null = null
/** That provider cannot be reached at all, rather than answering with an error. */
let unreachable = false
/** What waits for the channels, as the manager tries it again. */
let waiting: () => void = () => undefined
let during: (what: string) => void = () => undefined

vi.mock('electron', () => ({
  app: { getPath: () => dir, getAppPath: () => dir, isPackaged: true },
  safeStorage: {
    isEncryptionAvailable: () => true,
    encryptString: (s: string) => Buffer.from(`ENC:${s}`, 'utf-8'),
    decryptString: (b: Buffer) => b.toString('utf-8').slice(4)
  }
}))
vi.mock('@main/household/discovery', () => ({ BonjourDiscovery: class {} }))
vi.mock('@main/household/manager', () => ({
  HouseholdManager: class {
    readonly engine = { withheld: () => false }
    constructor(options: { sources: SyncSource[] }) {
      sources = options.sources
    }
    start(): void {}
    refresh(): void {}
    async retryWaiting(): Promise<void> {
      waiting()
    }
    requestScan(): void {}
    status(): { member: boolean } {
      return household
    }
    async stop(): Promise<void> {}
  }
}))
vi.mock('@main/xtream/index', async (original) => ({
  ...(await original<typeof import('@main/xtream/index')>()),
  getXtreamClient: (sourceId: string) => {
    const host = connections.getXtreamCredentialsFor(sourceId)!.baseUrl
    const answer = async <T>(what: string, rows: T[]): Promise<T[]> => {
      asked.push(`${host} ${what}`)
      during(`${host} ${what}`)
      if (refuses === host) {
        throw new XtreamError('NETWORK_ERROR', 'no answer', undefined, unreachable)
      }
      return rows
    }
    return {
      getVodCategories: async () => [],
      getSeriesCategories: async () => [],
      getLiveCategories: async () => [],
      getVodStreams: () => answer('films', [film]),
      getSeries: () => answer('series', shows),
      getLiveStreams: () => answer('channels', channels),
      buildXmltvUrl: () => {
        throw new Error('no guide')
      },
      close: async () => undefined
    }
  }
}))

const film: VodStream = {
  streamId: 7,
  name: 'Le Film',
  streamIcon: null,
  rating: null,
  containerExtension: 'mkv',
  categoryId: '1',
  year: null,
  addedAt: null
}
const show: SeriesStream = {
  seriesId: 7,
  name: 'La Série',
  cover: null,
  rating: null,
  categoryId: '1',
  year: null,
  lastModified: null,
  plot: null,
  genre: null
}
const channel: LiveStream = {
  streamId: 7,
  name: 'La Chaîne',
  icon: null,
  number: null,
  epgChannelId: null,
  categoryId: '1',
  hasArchive: false
}

let shows = [show]
let channels = [channel]

const connections = await import('@main/secrets/connectionsStore')
const { connectionLockPool } = await import('@main/lock/ConnectionLock')
const { initDatabase, closeDatabase, getDb } = await import('@main/store/db')
const { catalogRepo, householdFavouritesRepo, liveRepo, seriesRepo, versionsRepo } =
  await import('@main/store')
const { clearAllCatalogCaches } = await import('@main/m3u/m3uService')
const { startHousehold, stopHousehold, firstCatalogueState } =
  await import('@main/household/service')

const ONE = { name: 'Un', baseUrl: 'http://one.example', username: 'u', password: 'p' }
const TWO = { name: 'Deux', baseUrl: 'http://two.example', username: 'u', password: 'p' }
const id = (a: typeof ONE): string => identityOf(a.baseUrl, a.username)!
const connection = (a: typeof ONE): string =>
  connections.householdIdentities().find(([, i]) => i === id(a))![0]
const rows = (c: string): number[] => [
  catalogRepo.catalogCounts([c]).streams,
  seriesRepo.seriesCounts([c]).series,
  liveRepo.liveCounts([c]).channels
]
const receive = (a: typeof ONE): unknown => sources[0]!.apply(id(a), encodeAccount(a))
const settle = (): Promise<unknown> => vi.advanceTimersByTimeAsync(60_000)
const all = (a: typeof ONE): string[] =>
  ['films', 'series', 'channels'].map((w) => `${a.baseUrl} ${w}`)
let emitted: string[] = []
const start = (): void => {
  emitted = []
  startHousehold((c) => void emitted.push(c))
}

beforeAll(() => void initDatabase())
beforeEach(() => {
  vi.useFakeTimers()
  rmSync(join(dir, 'connections.json'), { force: true })
  clearAllCatalogCaches()
  household.member = true
  asked.length = 0
  refuses = null
  unreachable = false
  waiting = () => undefined
  shows = [show]
  channels = [channel]
  during = () => undefined
})
afterEach(() => {
  stopHousehold()
  vi.useRealTimers()
})
afterAll(() => {
  connectionLockPool.resetAll()
  closeDatabase()
  rmSync(dir, { recursive: true, force: true })
})

describe('the first catalogue, as the app wires it', () => {
  it('fetches two providers received together, and has the screens read them', async () => {
    start()
    await settle() // the app has been running for a while
    receive(ONE)
    receive(TWO)
    await settle()
    expect(asked).toEqual([...all(ONE), ...all(TWO)])
    expect(rows(connection(ONE))).toEqual([1, 1, 1])
    expect(rows(connection(TWO))).toEqual([1, 1, 1])
    expect(emitted.filter((c) => c === EventChannels.REMOTE_WEB_CATALOG_REFRESHED)).toHaveLength(8)
    // Nothing is fetched again at the next start.
    stopHousehold()
    start()
    await settle()
    expect(asked).toHaveLength(6)
  })

  it('shows one card for the film two received providers have', async () => {
    const cards = (): string[] =>
      catalogRepo
        .listStreams({ page: 0, pageSize: 10, categoryId: null, sortBy: 'name', sortDir: 'asc' }, [
          connection(ONE),
          connection(TWO)
        ])
        .items.map((f) => f.name)
    start()
    receive(ONE)
    receive(TWO)
    await settle()
    expect(rows(connection(TWO))).toEqual([1, 1, 1])
    expect(cards()).toHaveLength(1)
    expect(versionsRepo.ungrouped(getDb())).toEqual([])
  })

  it('groups the titles once per provider, and says so', async () => {
    const regrouped = vi.spyOn(versionsRepo, 'groupPending')
    start()
    receive(ONE)
    receive(TWO)
    let left: string[] | null = null
    for (let i = 0; i < 600; i++) {
      await vi.advanceTimersByTimeAsync(100)
      if (firstCatalogueState(connection(ONE))?.state === 'grouping') {
        left ??= versionsRepo.ungrouped(getDb())
      }
    }
    expect(regrouped).toHaveBeenCalledTimes(2)
    expect(left, 'both left for that moment').toEqual(['vod_streams', 'series'])
    regrouped.mockRestore()
  })

  it('leaves nothing ungrouped of a provider refreshed while the first catalogue of another fails', async () => {
    start()
    receive(ONE)
    await settle()
    refuses = TWO.baseUrl
    let refreshed: Promise<unknown> | null = null
    during = (what) => {
      if (!what.startsWith(TWO.baseUrl) || refreshed) return
      // « Actualiser » on the first provider, which has a new film.
      refreshed = versionsRepo.importThenGroup(getDb, () =>
        catalogRepo.upsertStreams([film, { ...film, streamId: 8 }], connection(ONE))
      )
    }
    receive(TWO)
    await settle()
    await refreshed
    expect(refreshed).not.toBeNull()
    expect(firstCatalogueState(connection(TWO))?.state).toBe('failed')
    expect(versionsRepo.ungrouped(getDb())).toEqual([])
  })

  it('does not wait for the end of « Tout mettre à jour » to go on', async () => {
    let end = (): void => undefined
    const update = versionsRepo.groupingLater(() => new Promise<void>((r) => (end = r)))
    const ask = vi.spyOn(versionsRepo, 'groupPending')
    start()
    receive(ONE)
    await settle()
    expect(rows(connection(ONE))).toEqual([1, 1, 1])
    expect(versionsRepo.ungrouped(getDb())).not.toEqual([])
    expect(ask, 'asked once').toHaveBeenCalledTimes(1)
    ask.mockRestore()
    end()
    await settle()
    await update
    expect(versionsRepo.ungrouped(getDb())).toEqual([])
  })

  it('catches up a PC linked by an earlier version, whose two catalogues are empty', async () => {
    for (const a of [ONE, TWO]) {
      connections.catalogueFetched(connections.saveHouseholdAccount(id(a), a)!.id)
    }
    start()
    await settle()
    expect(asked).toEqual([...all(ONE), ...all(TWO)])
    expect(rows(connection(TWO))).toEqual([1, 1, 1])
  })

  it('does not ask again at each start a provider that has no series', async () => {
    shows = []
    start()
    receive(ONE)
    await settle()
    expect(rows(connection(ONE))).toEqual([1, 0, 1])
    expect(asked).toHaveLength(3)
    stopHousehold()
    start()
    await settle()
    expect(asked).toHaveLength(3)
  })

  it('shows the favourite channels received before the channels as soon as these are in', async () => {
    channels = [1, 2, 3, 4, 5, 6].map((streamId) => ({ ...channel, streamId }))
    start()
    receive(ONE)
    const source = sources.find((s) => s.type === SyncTypes.LIVE_FAVORITE)!
    const received = (): unknown[] =>
      channels.map((c, pos) =>
        source.apply(liveFavKey(id(ONE), c.streamId), `{"pos":${pos},"at":1000}`)
      )
    expect(received(), 'they wait').toEqual([false, false, false, false, false, false])
    waiting = () => void received()
    const favourites = (): number[] =>
      householdFavouritesRepo.householdLiveFavourites.all().map((f) => f.itemId)
    expect(favourites()).toEqual([])
    await settle()
    expect(favourites().sort()).toEqual([1, 2, 3, 4, 5, 6])
    expect(emitted).toContain(EventChannels.FAVORITES_CHANGED)
  })

  it('tries again after five minutes a provider not reached, not one that answered an error', async () => {
    for (const reached of [false, true]) {
      unreachable = !reached
      refuses = ONE.baseUrl
      start()
      receive(ONE)
      await settle()
      const before = asked.length
      refuses = null
      await vi.advanceTimersByTimeAsync(6 * 60_000)
      expect(asked.length - before, reached ? 'an error' : 'not reached').toBe(reached ? 0 : 3)
      stopHousehold()
      clearAllCatalogCaches()
    }
  })

  it('asks nothing by itself out of a household', async () => {
    connections.saveHouseholdAccount(id(ONE), ONE)
    household.member = false
    start()
    await settle()
    expect(asked).toEqual([])
  })

  it('waits for the end of a playback, saying so', async () => {
    const token = await connectionLockPool.forSource('elsewhere').acquire('playback')
    start()
    receive(ONE)
    await settle()
    expect(asked).toEqual([])
    expect(firstCatalogueState(connection(ONE))).toEqual({ state: 'waiting' })
    connectionLockPool.forSource('elsewhere').release(token)
    await settle()
    expect(asked).toEqual(all(ONE))
    expect(firstCatalogueState(connection(ONE))).toBeUndefined()
  })

  it('lets five seconds pass after a playback, and stops with the app', async () => {
    const lock = connectionLockPool.forSource('elsewhere')
    start()
    receive(ONE)
    const token = await lock.acquire('playback')
    await settle()
    lock.release(token)
    await vi.advanceTimersByTimeAsync(4_900)
    expect(asked).toEqual([])
    await vi.advanceTimersByTimeAsync(200)
    expect(asked).toEqual([`${ONE.baseUrl} films`])
    stopHousehold()
    await settle()
    expect(asked).toHaveLength(1)
  })

  it('takes a connections file it cannot read for no removal', async () => {
    const file = join(dir, 'connections.json')
    let kept = ''
    start()
    receive(ONE)
    const c = connection(ONE)
    during = () => {
      if (kept) return
      kept = readFileSync(file, 'utf8')
      writeFileSync(file, 'x')
    }
    await vi.advanceTimersByTimeAsync(8_000)
    expect(asked).toEqual([`${ONE.baseUrl} films`])
    expect(rows(c), 'what came is kept').toEqual([1, 0, 0])
    writeFileSync(file, kept)
    await settle()
    expect(rows(c)).toEqual([1, 1, 1])
  })

  it('fetches everything of a provider removed and received again during its import', async () => {
    start()
    receive(ONE)
    let once = true
    during = (what) => {
      if (!once || !what.endsWith('channels')) return
      once = false
      sources[0]!.apply(id(ONE), null)
      receive(ONE)
    }
    await settle()
    expect(rows(connection(ONE))).toEqual([1, 1, 1])
    expect(readFileSync(join(dir, 'connections.json'), 'utf8')).not.toContain('catalogueOwed')
  })

  it('says a provider that does not answer, and tries it again at the next start', async () => {
    refuses = ONE.baseUrl
    start()
    receive(ONE)
    receive(TWO)
    await settle()
    expect(firstCatalogueState(connection(ONE))).toEqual({
      state: 'failed',
      error: { code: 'NETWORK_ERROR', message: 'no answer' }
    })
    expect(emitted).toContain(EventChannels.CONNECTIONS_CHANGED)
    expect(rows(connection(TWO))).toEqual([1, 1, 1])
    refuses = null
    stopHousehold()
    start()
    await settle()
    expect(rows(connection(ONE))).toEqual([1, 1, 1])
    expect(firstCatalogueState(connection(ONE))).toBeUndefined()
  })

  it('leaves no title of a provider the household removes during its import', async () => {
    start()
    receive(ONE)
    receive(TWO)
    const second = connection(TWO)
    during = (what) => {
      if (what === `${TWO.baseUrl} films`) sources[0]!.apply(id(TWO), null)
    }
    await settle()
    expect(asked).toEqual([...all(ONE), `${TWO.baseUrl} films`])
    expect(rows(second)).toEqual([0, 0, 0])
    expect(rows(connection(ONE))).toEqual([1, 1, 1])
  })
})
