import fs from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { FavoriteItem, WatchProgress } from '@shared/index'
import { syncTvHistory, type TvSyncStore } from '@main/remoteServer/tvSync'

const read = (f: string): string => fs.readFileSync(path.join(process.cwd(), 'tizen-app/js', f), 'utf8')
const XTREAM = read('xtream.js')
const API = read('api.js')

type Body = Record<string, unknown>
interface Item {
  id: number
  title: string
  positionSecs: number
}

/** The PC's two tables, in memory. */
class Pc implements TvSyncStore {
  progress: WatchProgress[] = []
  favorites: FavoriteItem[] = []
  clock = 0
  now = (): number => Date.now() + this.clock

  listProgress = (): WatchProgress[] => [...this.progress].sort((a, b) => b.updatedAt - a.updatedAt)
  getProgress: TvSyncStore['getProgress'] = (kind, id, src) =>
    this.progress.find((p) => p.kind === kind && p.itemId === id && p.sourceId === src) ?? null
  saveProgress: TvSyncStore['saveProgress'] = (p) => {
    this.progress = this.progress.filter((x) => !(x.kind === p.kind && x.itemId === p.itemId && x.sourceId === p.sourceId))
    this.progress.push({ ...p, updatedAt: p.updatedAt ?? this.now() })
  }
  listFavorites: TvSyncStore['listFavorites'] = (kind) => this.favorites.filter((f) => f.kind === kind)
  addFavorite: TvSyncStore['addFavorite'] = (f) => {
    this.favorites.push({ ...f, categoryId: null, available: true, addedAt: f.addedAt ?? this.now() } as FavoriteItem)
  }
  removeFavorite: TvSyncStore['removeFavorite'] = (kind, id, src) => {
    this.favorites = this.favorites.filter((f) => !(f.kind === kind && f.itemId === id && f.sourceId === src))
  }

  film(itemId: number, positionSecs: number, extra: Partial<WatchProgress> = {}): void {
    this.saveProgress({
      sourceId: 'default', kind: 'movie', itemId, positionSecs, durationSecs: 6000, watched: false,
      name: `Film ${itemId}`, image: null, containerExtension: 'mkv', seriesId: null, ...extra
    })
  }
  favorite(itemId: number, addedAt = this.now()): void {
    this.addFavorite({ sourceId: 'default', kind: 'movie', itemId, name: `Film ${itemId}`, image: null, containerExtension: null, addedAt })
  }
  sync(body: Body): unknown {
    return syncTvHistory(body, this, { sourceId: 'default', image: (u) => u ?? null, now: this.now() })
  }
}

/** The TV client (real xtream.js + api.js), talking to `pc` when it is on. */
class Tv {
  store = new Map<string, string>()
  on = true
  sizes: number[] = []
  /** Runs while the PC is answering a sync. */
  during: (() => void) | null = null
  /** Answer of POST /api/progress. */
  entry: unknown = null
  /** In the answer of POST /api/favorite: a title of the PC's main provider, the TV's own. */
  shared: boolean | undefined
  api!: {
    setMode(m: string): void
    get(p: string): Promise<{ items: Item[]; movies: Item[] }>
    post(p: string, b: unknown): Promise<unknown>
    syncHistory(): Promise<{ applied: number }>
  }

  constructor(readonly pc: Pc) {
    this.store.set('tv2026_tizen_conn_v1', JSON.stringify({ serverUrl: 'http://pc:8765', sessionToken: 't' }))
  }

  xtream!: {
    saveConfig(url: string, user: string, pass: string): Promise<unknown>
    clearConfig(): void
  }

  async start(): Promise<this> {
    const win: Record<string, unknown> = { dispatchEvent() {} }
    vm.runInNewContext(`${XTREAM}\n${API}`, {
      window: win,
      localStorage: {
        getItem: (k: string) => this.store.get(k) ?? null,
        setItem: (k: string, v: string) => void this.store.set(k, v),
        removeItem: (k: string) => void this.store.delete(k)
      },
      fetch: async (url: string, opts: { body?: string }) => {
        if (!url.startsWith('http://pc:8765')) return { ok: true, status: 200, json: async () => [] }
        if (!this.on) throw new Error('ECONNREFUSED')
        const body = JSON.parse(opts.body ?? '{}') as Body
        let data: unknown = { ok: true }
        if (url.endsWith('/api/tizen/sync')) {
          this.sizes.push(Buffer.byteLength(opts.body ?? ''))
          data = this.pc.sync(body)
          const hook = this.during
          this.during = null
          hook?.()
        } else if (url.endsWith('/api/progress')) data = { ok: true, entry: this.entry }
        else if (url.endsWith('/api/favorite')) data = { ok: true, shared: this.shared }
        return { ok: true, status: 200, json: async () => structuredClone(data) }
      },
      setTimeout, clearTimeout, Date, TextEncoder, TextDecoder, Uint8Array, btoa, atob
    })
    this.api = win.TV2026Api as Tv['api']
    this.xtream = win.TV2026Xtream as Tv['xtream']
    await this.xtream.saveConfig('http://iptv', 'u', 'pw')
    return this
  }
  async standalone(): Promise<void> {
    this.api.setMode('direct')
  }
  async watch(id: number, positionSecs: number, durationSecs = 6000): Promise<void> {
    await this.api.post('/api/progress', { type: 'movie', id, title: `TV ${id}`, positionSecs, durationSecs })
  }
  async star(id: number, favorite: boolean): Promise<void> {
    await this.api.post('/api/favorite', { kind: 'movie', id, favorite, title: `TV ${id}` })
  }
  async resume(): Promise<Array<[number, number]>> {
    return (await this.api.get('/api/resume')).items.map((i) => [i.id, i.positionSecs])
  }
  async stars(): Promise<number[]> {
    return (await this.api.get('/api/favorites')).movies.map((m) => m.id)
  }
}

const tick = (): Promise<void> => new Promise((r) => setTimeout(r, 3))

describe('TV history sync (PC mode <-> standalone mode)', () => {
  it('shows the PC history and favorites once the PC is off, even after a restart', async () => {
    const pc = new Pc()
    pc.film(1, 1200)
    pc.film(2, 0, { watched: true })
    pc.film(3, 900, { sourceId: 'other' })
    pc.favorite(7)
    const tv = await new Tv(pc).start()
    await tv.api.syncHistory()
    const restarted = await Object.assign(new Tv(pc), { store: tv.store }).start()
    await restarted.standalone()
    expect(await restarted.resume()).toEqual([[1, 1200]])
    expect(await restarted.stars()).toEqual([7])
  })

  it('sends to the PC what was watched and starred while it was off', async () => {
    const pc = new Pc()
    pc.favorite(7)
    const tv = await new Tv(pc).start()
    await tv.api.syncHistory()
    await tick()
    await tv.standalone()
    await tv.watch(5, 700)
    await tv.star(8, true)
    await tv.star(7, false)
    tv.api.setMode('pc')
    expect((await tv.api.syncHistory()).applied).toBe(3)
    expect(pc.getProgress('movie', 5, 'default')).toMatchObject({ positionSecs: 700, name: 'TV 5', watched: false })
    expect(pc.favorites.map((f) => f.itemId)).toEqual([8])
    expect((await tv.api.syncHistory()).applied).toBe(0)
  })

  it('keeps the most recent position, whatever the TV clock says', async () => {
    const pc = new Pc()
    pc.clock = 3 * 3600_000 // the TV is 3 h late
    const tv = await new Tv(pc).start()
    await tv.standalone()
    await tv.watch(1, 500)
    await tv.watch(2, 500)
    await tick()
    pc.film(1, 2000) // later than the TV
    pc.film(2, 100, { updatedAt: pc.now() - 3600_000 }) // an hour before the TV
    await tv.api.syncHistory()
    expect(pc.getProgress('movie', 1, 'default')?.positionSecs).toBe(2000)
    expect(pc.getProgress('movie', 2, 'default')?.positionSecs).toBe(500)
    expect(await tv.resume()).toEqual([[1, 2000], [2, 500]])
  })

  it('removes from the TV what was removed on the PC', async () => {
    const pc = new Pc()
    pc.film(1, 1200)
    pc.favorite(7)
    const tv = await new Tv(pc).start()
    await tv.api.syncHistory()
    pc.progress = []
    pc.favorites = []
    await tv.api.syncHistory()
    await tv.standalone()
    expect(await tv.resume()).toEqual([])
    expect(await tv.stars()).toEqual([])
    expect(pc.progress).toEqual([])
  })

  it('adopts the history kept on the TV before this version, in requests the PC accepts', async () => {
    const pc = new Pc()
    const tv = new Tv(pc)
    const long = 'é'.repeat(200)
    const old = Array.from({ length: 40 }, (_, i) => ({
      kind: 'movie', id: i + 1, title: long, image: `https://img.example/${'x'.repeat(280)}`, positionSecs: 600, durationSecs: 6000, updatedAt: 1000 + i
    }))
    tv.store.set('tv2026_tizen_local_prog_v1', JSON.stringify(old))
    tv.store.set('tv2026_tizen_local_favs_v1', JSON.stringify({ movie: [{ id: 9, title: 'Ancien' }], series: [], live: [] }))
    await tv.start()
    await tv.api.syncHistory()
    expect(pc.progress).toHaveLength(40)
    expect(pc.favorites.map((f) => f.itemId)).toEqual([9])
    expect(Math.max(...tv.sizes)).toBeLessThan(32 * 1024)
  })

  it('mirrors a playback in PC mode and goes on when the PC is switched off during it', async () => {
    const pc = new Pc()
    const tv = await new Tv(pc).start()
    await tv.api.syncHistory()
    // Library file 10 is film 42 at the provider.
    tv.entry = { kind: 'movie', id: 42, seriesId: null, title: 'Blade', image: null, containerExtension: 'mkv', positionSecs: 300, durationSecs: 6000, watched: false }
    await tv.api.post('/api/progress', { type: 'library', id: 10, title: 'Blade', positionSecs: 300, durationSecs: 6000 })
    tv.on = false
    await expect(
      tv.api.post('/api/progress', { type: 'library', id: 10, title: 'Blade', positionSecs: 420, durationSecs: 6000 })
    ).rejects.toThrow()
    await tv.standalone()
    expect(await tv.resume()).toEqual([[42, 420]])
    // An unknown library file has no provider id: never stored as film 11.
    await tv.api.post('/api/progress', { type: 'library', id: 11, positionSecs: 420, durationSecs: 6000 })
    expect(await tv.resume()).toEqual([[42, 420]])
    tv.on = true
    await tv.api.syncHistory()
    expect(pc.getProgress('movie', 42, 'default')?.positionSecs).toBe(420)
  })

  it('never keeps a title of another provider of the PC as one of its own', async () => {
    const tv = await new Tv(new Pc()).start()
    const save = (sourceId: string, positionSecs: number): Promise<unknown> =>
      tv.api.post('/api/progress', { type: 'movie', id: 42, sourceId, title: 'x', positionSecs, durationSecs: 6000 })
    tv.entry = { kind: 'movie', id: 42, seriesId: null, title: 'Blade', image: null, containerExtension: 'mkv', positionSecs: 300, durationSecs: 6000, watched: false }
    await save('default', 300)
    // Film 42 of the second provider is another film: the PC gives no entry for it.
    tv.entry = undefined
    await save('other', 1000)
    tv.shared = false
    await tv.api.post('/api/favorite', { kind: 'movie', id: 42, sourceId: 'other', favorite: true, title: 'x' })
    tv.shared = true
    await tv.api.post('/api/favorite', { kind: 'movie', id: 43, sourceId: 'default', favorite: true, title: 'y' })
    // An older PC says nothing of it: kept, as before.
    tv.shared = undefined
    await tv.api.post('/api/favorite', { kind: 'movie', id: 44, favorite: true, title: 'z' })
    tv.on = false
    await expect(save('other', 2000)).rejects.toThrow()
    await tv.standalone()
    await save('other', 3000)
    expect(await tv.resume()).toEqual([[42, 300]])
    expect((await tv.stars()).sort()).toEqual([43, 44])
    // Its own goes on.
    await save('default', 400)
    expect(await tv.resume()).toEqual([[42, 400]])
  })

  it('keeps a favorite changed in PC mode, and one changed during a sync', async () => {
    const pc = new Pc()
    const tv = await new Tv(pc).start()
    await tv.star(3, true) // the PC route stores it itself
    pc.favorite(3)
    tv.during = () => {
      tv.api.setMode('direct')
      void tv.star(4, true)
    }
    await tv.api.syncHistory()
    await tv.standalone()
    expect((await tv.stars()).sort()).toEqual([3, 4])
    expect(pc.favorites.map((f) => f.itemId).sort()).toEqual([3, 4])
  })

  it('keeps the recent channels of standalone mode, which the PC does not hold', async () => {
    const pc = new Pc()
    pc.film(1, 1200, { updatedAt: Date.now() - 60_000 })
    const tv = await new Tv(pc).start()
    await tv.standalone()
    await tv.api.post('/api/progress', { type: 'live', id: 50, title: 'Chaîne', positionSecs: 0 })
    await tick()
    pc.film(2, 900)
    await tv.api.syncHistory()
    await tv.api.syncHistory()
    expect(await tv.resume()).toEqual([[2, 900], [50, 0], [1, 1200]])
    expect(pc.progress.map((p) => p.itemId).sort()).toEqual([1, 2])
  })

  it('drops the local history when another provider is typed on the TV, not when the login is renewed', async () => {
    for (const cleared of [false, true]) {
      const tv = await new Tv(new Pc()).start()
      await tv.standalone()
      await tv.watch(1, 500)
      await tv.star(7, true)
      if (cleared) tv.xtream.clearConfig()
      await tv.xtream.saveConfig('http://iptv', 'u', 'new-password')
      await tv.xtream.saveConfig('http://new-address', 'u', 'new-password')
      expect(await tv.resume()).toEqual([[1, 500]])
      expect(await tv.stars()).toEqual([7])
      if (cleared) tv.xtream.clearConfig()
      await tv.xtream.saveConfig('http://elsewhere', 'someone', 'pw')
      expect(await tv.resume()).toEqual([])
      expect(await tv.stars()).toEqual([])
    }
  })

  it('never answers a negative time to a TV whose clock is back in 1970', () => {
    const pc = new Pc()
    pc.film(1, 1200)
    pc.film(2, 900, { updatedAt: pc.now() - 3600_000 })
    const res = pc.sync({ now: 5000 }) as { progress: Array<{ id: number; updatedAt: number }> }
    expect(res.progress.map((p) => p.id)).toEqual([1, 2])
    expect(res.progress[1]?.updatedAt).toBe(1)
  })

  it('ignores malformed entries', () => {
    const pc = new Pc()
    pc.sync({
      now: 'x',
      progress: [null, 3, { kind: 'live', id: 1, positionSecs: 9, updatedAt: 1 }, { kind: 'movie', id: -1, positionSecs: 9, updatedAt: 1 }, { kind: 'movie', id: 2, positionSecs: 'z', updatedAt: 1 }],
      favorites: [{ kind: 'zzz', id: 1, favorite: true, at: 1 }, { kind: 'movie', id: 1.5, favorite: true, at: 1 }]
    })
    expect(pc.progress).toEqual([])
    expect(pc.favorites).toEqual([])
  })
})

describe('« Ma liste » after a TV was used while the PC was off', () => {
  // The clock stands still: the TV's hour is compared with the PC's.
  beforeEach(() => void vi.spyOn(Date, 'now').mockReturnValue(Date.now()))
  afterEach(() => void vi.restoreAllMocks())

  it('says what was watched, when, once the stars of the TV are in', () => {
    const pc = new Pc()
    const said: unknown[][] = []
    const store = Object.assign(pc, {
      titleWatched: (...args: unknown[]) => {
        said.push([...args, pc.favorites.length])
        throw new Error('the table cannot be written')
      }
    })
    const now = pc.now()
    const row = (kind: string, id: number, positionSecs: number, more: object = {}): object => ({
      kind, id, positionSecs, durationSecs: 6000, title: 'x', updatedAt: now - 1000, ...more
    })
    pc.film(5, 900, { updatedAt: now })
    pc.film(6, 900, { updatedAt: now - 9000 })
    pc.film(8, 900, { updatedAt: now - 9000 })
    // The PC knows its series, the TV does not say it.
    pc.film(80, 900, { kind: 'series', seriesId: 4, updatedAt: now - 9000 })
    store.sync({
      now,
      progress: [row('movie', 1, 600), row('movie', 2, 10), row('series', 70, 600, { seriesId: 3 }), row('movie', 5, 600),
        row('movie', 6, 903), row('movie', 8, 910), row('series', 80, 1200)],
      favorites: [{ kind: 'movie', id: 1, favorite: true, title: 'x', at: now - 5000 }]
    })
    // Not the one hardly begun, nor the one the PC knows better, nor the one not moved.
    expect(said).toEqual([
      ['movie', 'default', 1, now - 1000, 1],
      ['series', 'default', 3, now - 1000, 1],
      ['movie', 'default', 8, now - 1000, 1],
      ['series', 'default', 4, now - 1000, 1]
    ])
    expect(pc.progress).toHaveLength(7)
  })
})
