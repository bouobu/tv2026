/**
 * The first catalogue of a provider received from the household is fetched without being
 * asked for: one provider after the other, never over what plays, finished after a stop in
 * the middle, and a failure said rather than repeated.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  FirstCatalogues,
  whenNothingPlays,
  type CataloguePart,
  type OwedCatalogue
} from '@main/household/firstCatalogue'
import { ConnectionLockPool } from '@main/lock/ConnectionLock'

const PARTS: CataloguePart[] = ['films', 'series', 'live']

/** The app's side: what is set up, what each connection has, and what was asked in order. */
class Home {
  accounts = new Map<string, string>()
  owedIds = new Set<string>()
  has = new Map<string, Set<CataloguePart>>()
  asked: string[] = []
  atOnce = 0
  most = 0
  screens = 0
  cleared: string[] = []
  /** How many requests had been made when the titles were grouped. */
  grouped: number[] = []
  grouping: () => void = () => undefined
  left = false
  states: string[] = []
  fail: (key: string) => Error | null = () => null
  during: (key: string) => void = () => undefined
  free: (id: string, waiting: () => void) => Promise<void> = async () => undefined

  receive(id: string, identity = `acc-${id}`): void {
    this.accounts.set(id, identity)
    this.owedIds.add(id)
  }

  parts(id: string): Set<CataloguePart> {
    if (!this.has.has(id)) this.has.set(id, new Set())
    return this.has.get(id)!
  }

  start(): FirstCatalogues {
    const it: FirstCatalogues = new FirstCatalogues(
      {
        owed: () =>
          [...this.accounts]
            .filter(([id]) => this.owedIds.has(id))
            .map(([id, identity]): OwedCatalogue => ({ id, identity })),
        loaded: (id) => void this.owedIds.delete(id),
        missing: (id) => PARTS.filter((p) => !this.parts(id).has(p)),
        load: async (part, id) => {
          const key = `${id} ${part}`
          this.asked.push(key)
          this.most = Math.max(this.most, ++this.atOnce)
          await new Promise((r) => setTimeout(r, 100))
          this.atOnce--
          this.during(key)
          const e = this.fail(key)
          if (e) throw e
          this.parts(id).add(part)
          if (part !== 'live') this.left = true
        },
        ungrouped: () => this.left,
        group: async () => {
          this.left = false
          this.grouped.push(this.asked.length)
          this.grouping()
        },
        problem: (e) => ({ code: (e as Error).name, message: (e as Error).message }),
        noAnswer: (e) => (e as Error).message === 'unreachable',
        holds: (o) => this.accounts.get(o.id) === o.identity,
        clear: (id) => {
          this.cleared.push(id)
          this.has.delete(id)
        },
        free: (id, waiting) => this.free(id, waiting),
        refreshed: () => void this.screens++,
        changed: () => {
          for (const id of this.accounts.keys()) {
            const s = it.state(id)?.state ?? 'none'
            const line = `${id} ${s}`
            if (this.states.findLast((l) => l.startsWith(`${id} `)) !== line) this.states.push(line)
          }
        }
      },
      10
    )
    return it
  }
}

const named = (name: string): Error => Object.assign(new Error('non'), { name })
const unreachable = (): Error => Object.assign(new Error('unreachable'), { name: 'NETWORK_ERROR' })
const MINUTE = 60_000
const settle = (): Promise<unknown> => vi.advanceTimersByTimeAsync(5_000)

beforeEach(() => void vi.useFakeTimers())
afterEach(() => void vi.useRealTimers())

describe('the first catalogue of a provider received', () => {
  it('fetches two received together one after the other, one request at a time', async () => {
    const home = new Home()
    const it = home.start()
    home.receive('a')
    it.received('a')
    home.receive('b')
    it.received('b')
    await settle()
    expect(home.asked).toEqual(['a films', 'a series', 'a live', 'b films', 'b series', 'b live'])
    expect(home.most).toBe(1)
    expect(home.screens, 'the lists are read again after each part and grouping').toBe(8)
    expect(home.grouped, 'once each, after the films and the series').toEqual([2, 5])
    expect(home.owedIds.size).toBe(0)
    expect(home.states).toEqual([
      'a loading',
      'b none',
      'a grouping',
      'a loading',
      'a none',
      'b loading',
      'b grouping',
      'b loading',
      'b none'
    ])
    // Nothing more, whatever is looked at again.
    it.look()
    it.received('a')
    await settle()
    expect(home.asked).toHaveLength(6)
  })

  it('says it groups the titles half a second before it does', async () => {
    const home = new Home()
    const it = home.start()
    home.receive('a')
    it.received('a')
    let said = 0
    home.grouping = () => (said = Date.now() - said)
    while (it.state('a')?.state !== 'grouping') await vi.advanceTimersByTimeAsync(10)
    said = Date.now()
    await settle()
    expect(home.grouped).toEqual([2])
    expect(said).toBeGreaterThanOrEqual(480)
  })

  it('groups what came when the channels are not asked for, after what plays', async () => {
    const home = new Home()
    const it = home.start()
    // The channels were there already.
    home.receive('a')
    home.parts('a').add('live')
    // The second request is refused: the channels are not asked for.
    home.receive('b')
    home.fail = (key) => (key === 'b series' ? named('AUTH_FAILED') : null)
    const free: string[] = []
    home.free = async (id) => void free.push(`${id} ${home.grouped.length}`)
    it.received('a')
    await settle()
    expect(home.asked).toEqual(['a films', 'a series', 'b films', 'b series'])
    expect(home.grouped).toEqual([2, 4])
    expect(free).toEqual(['a 0', 'a 0', 'a 0', 'b 1', 'b 1', 'b 1'])
    expect(it.state('a')).toBeUndefined()
    expect(it.state('b')?.state).toBe('failed')
  })

  it('asks no channels of an account removed or replaced while its titles were grouped', async () => {
    for (const next of [null, 'another']) {
      const home = new Home()
      home.receive('a')
      home.grouping = () => {
        home.grouping = () => undefined
        if (next) home.accounts.set('a', next)
        else home.accounts.delete('a')
        home.has.delete('a')
      }
      home.start().received('a')
      await settle()
      expect(home.asked.slice(2)).toEqual(next ? ['a films', 'a series', 'a live'] : [])
    }
  })

  it('asks no channels over a playback begun while the titles were grouped', async () => {
    const home = new Home()
    home.receive('a')
    let plays = false
    home.grouping = () => {
      plays = true
      setTimeout(() => (plays = false), 2_000)
    }
    home.free = async (_, waiting) => {
      while (plays) {
        waiting()
        await new Promise((r) => setTimeout(r, 50))
      }
    }
    const over: string[] = []
    home.during = (key) => void (plays && over.push(key))
    home.start().received('a')
    await settle()
    expect(home.asked).toEqual(['a films', 'a series', 'a live'])
    expect(over).toEqual([])
    expect(home.states.slice(-4)).toEqual(['a loading', 'a waiting', 'a loading', 'a none'])
  })

  it('owes nothing to an account removed during the last grouping, its channels already there', async () => {
    const home = new Home()
    home.receive('a')
    home.parts('a').add('live')
    home.grouping = () => {
      home.grouping = () => undefined
      home.accounts.set('a', 'another')
      home.has.delete('a')
    }
    home.start().received('a')
    await settle()
    // The one that took its place gets its own catalogue.
    expect(home.asked.slice(2)).toEqual(['a films', 'a series', 'a live'])
  })

  it('groups what a refresh of another provider left to it, however it ends', async () => {
    const ends: [string, (home: Home) => void][] = [
      ['fails', () => undefined],
      ['removed', (home) => void home.accounts.delete('a')],
      [
        'breaks',
        (home) => {
          home.free = async () => {
            home.free = async () => undefined
            throw new Error('unexpected')
          }
        }
      ]
    ]
    for (const [name, end] of ends) {
      const home = new Home()
      home.receive('a')
      home.parts('a').add('live')
      home.fail = () => named('NETWORK_ERROR')
      home.during = (key) => {
        if (key !== 'a films') return
        home.left = true
        end(home)
      }
      home.start().received('a')
      await settle()
      expect(home.grouped, name).toHaveLength(1)
      expect(home.left, name).toBe(false)
    }
  })

  it('groups what is left after what plays, not once the app closes, and has it shown', async () => {
    for (const closes of [false, true]) {
      const home = new Home()
      home.receive('a')
      let plays = false
      home.free = async () => {
        while (plays) await new Promise((r) => setTimeout(r, 50))
      }
      home.during = () => {
        home.left = true
        home.accounts.delete('a')
        plays = true
      }
      const it = home.start()
      it.received('a')
      await settle()
      expect(home.asked).toEqual(['a films'])
      expect(home.grouped, 'over what plays').toEqual([])
      expect(home.screens).toBe(0)
      if (closes) it.close()
      // The wait ends with the app too.
      plays = false
      await settle()
      expect(home.grouped).toHaveLength(closes ? 0 : 1)
      expect(home.screens, 'the lists are read again').toBe(closes ? 0 : 1)
    }
  })

  it('groups nothing when no title came, nor once the app closes', async () => {
    const home = new Home()
    home.receive('a')
    home.fail = (key) => (key === 'a live' ? null : named('NETWORK_ERROR'))
    home.start().received('a')
    await settle()
    expect(home.grouped).toEqual([])
    home.fail = () => null
    const it = home.start()
    it.received('a')
    while (it.state('a')?.state !== 'grouping') await vi.advanceTimersByTimeAsync(10)
    it.close()
    await settle()
    expect(home.grouped).toEqual([])
  })

  it('fetches one received while another is being fetched', async () => {
    const home = new Home()
    const it = home.start()
    home.receive('a')
    home.during = (key) => {
      if (key !== 'a films') return
      home.receive('b')
      it.received('b')
    }
    it.received('a')
    await settle()
    expect(home.asked.slice(3)).toEqual(['b films', 'b series', 'b live'])
    expect(home.most).toBe(1)
  })

  it('finishes at the next start what a stop left in the middle, and only that', async () => {
    const home = new Home()
    const first = home.start()
    home.receive('a')
    home.during = (key) => {
      if (key === 'a series') first.close()
    }
    first.look()
    await settle()
    expect(home.asked).toEqual(['a films', 'a series'])
    expect(home.owedIds.has('a')).toBe(true)
    // Its answer never came: the app was gone.
    home.has.set('a', new Set(['films']))
    home.during = () => undefined
    home.start().look()
    await settle()
    expect(home.asked.slice(2)).toEqual(['a series', 'a live'])
    expect(home.owedIds.size).toBe(0)
  })

  it('says a failure, keeps the rest, and tries again only when there is a reason to', async () => {
    const home = new Home()
    const it = home.start()
    home.receive('a')
    home.receive('b')
    home.fail = (key) => (key === 'a series' ? named('NETWORK_ERROR') : null)
    it.look()
    await settle()
    expect(it.state('a')).toEqual({
      state: 'failed',
      error: { code: 'NETWORK_ERROR', message: 'non' }
    })
    expect([...home.parts('a')]).toEqual(['films', 'live'])
    expect(it.state('b'), 'the other one has its own').toBeUndefined()
    expect(home.parts('b').size).toBe(3)
    const asked = home.asked.length
    // Another look (a third provider received) does not ask the refused one again.
    it.look()
    await settle()
    expect(home.asked).toHaveLength(asked)
    // The account received again, corrected: tried again, for what is missing.
    home.fail = () => null
    it.received('a')
    await settle()
    expect(home.asked.slice(asked)).toEqual(['a series'])
    expect(it.state('a')).toBeUndefined()
    expect(home.owedIds.size).toBe(0)
  })

  it('tries again by itself a provider that could not be reached, later and later, six times', async () => {
    const home = new Home()
    const it = home.start()
    home.receive('a')
    home.fail = unreachable
    it.look()
    await settle()
    const tries = (): number => home.asked.filter((k) => k === 'a films').length
    expect(tries()).toBe(1)
    let n = 1
    for (const minutes of [5, 10, 20, 40, 80, 160]) {
      await vi.advanceTimersByTimeAsync(minutes * MINUTE - 10_000)
      expect(tries(), `not before ${minutes} minutes`).toBe(n)
      await vi.advanceTimersByTimeAsync(10_000)
      expect(tries(), `after ${minutes} minutes`).toBe(++n)
    }
    await vi.advanceTimersByTimeAsync(24 * 60 * MINUTE)
    expect(tries(), 'then no more').toBe(7)
    expect(it.state('a')?.state).toBe('failed')
  })

  it('fetches what is missing once the network is back, and stops there', async () => {
    const home = new Home()
    const it = home.start()
    home.receive('a')
    home.fail = (key) => (key === 'a films' ? null : unreachable())
    it.look()
    await settle()
    home.fail = () => null
    await vi.advanceTimersByTimeAsync(5 * MINUTE)
    expect(home.asked.slice(3)).toEqual(['a series', 'a live'])
    expect(it.state('a')).toBeUndefined()
    expect(home.owedIds.size).toBe(0)
    // A later failure of the same provider starts from the beginning again.
    home.receive('a')
    home.has.delete('a')
    home.fail = unreachable
    it.received('a')
    await settle()
    const asked = home.asked.length
    await vi.advanceTimersByTimeAsync(5 * MINUTE)
    expect(home.asked.length).toBeGreaterThan(asked)
  })

  it('does not try again by itself after a refusal or an error answered, even once', async () => {
    for (const answers of [
      { 'a films': named('AUTH_FAILED') },
      { 'a films': unreachable(), 'a series': named('AUTH_FAILED') },
      { 'a films': unreachable(), 'a series': named('NETWORK_ERROR') },
      { 'a films': named('UNKNOWN'), 'a live': unreachable() }
    ] as Record<string, Error>[]) {
      const home = new Home()
      const it = home.start()
      home.receive('a')
      home.fail = (key) => answers[key] ?? null
      it.look()
      await settle()
      const asked = home.asked.length
      const refused = Object.values(answers).some((e) => e.name === 'AUTH_FAILED')
      if (refused) {
        expect(it.state('a')).toMatchObject({ error: { code: 'AUTH_FAILED' } })
        expect(home.asked, 'nothing asked after the refusal').not.toContain('a live')
      }
      await vi.advanceTimersByTimeAsync(24 * 60 * MINUTE)
      expect(home.asked, Object.keys(answers).join()).toHaveLength(asked)
      it.close()
    }
  })

  it('leaves no try behind for a provider received again, nor once the app closes', async () => {
    const home = new Home()
    const it = home.start()
    home.receive('a')
    home.fail = unreachable
    it.look()
    await settle()
    await vi.advanceTimersByTimeAsync(4 * MINUTE)
    it.received('a')
    await settle()
    const asked = home.asked.length
    // The first one's five minutes are over: only those of the second count.
    await vi.advanceTimersByTimeAsync(2 * MINUTE)
    expect(home.asked).toHaveLength(asked)
    it.close()
    expect(vi.getTimerCount(), 'nothing left to come').toBe(0)
  })

  it('does not insist with a provider that refuses the account', async () => {
    const home = new Home()
    const it = home.start()
    home.receive('a')
    home.fail = () => named('AUTH_FAILED')
    it.look()
    await settle()
    expect(home.asked).toEqual(['a films'])
    expect(it.state('a')?.state).toBe('failed')
    expect(home.screens, 'nothing new to show').toBe(0)
    // Fetched by the person since: there is nothing left to say.
    home.has.set('a', new Set(PARTS))
    expect(it.state('a')).toBeUndefined()
  })

  it('has nothing left to say once what failed is there, though the provider has no series', async () => {
    const home = new Home()
    const it = home.start()
    home.receive('a')
    home.fail = (key) => (key === 'a films' ? named('NETWORK_ERROR') : null)
    it.look()
    await settle()
    home.parts('a').delete('series')
    expect(it.state('a')?.state).toBe('failed')
    home.parts('a').add('films')
    expect(it.state('a')).toBeUndefined()
  })

  it('fetches again what a removal cleared when the account comes back meanwhile', async () => {
    const home = new Home()
    const it = home.start()
    home.receive('a')
    home.during = (key) => {
      if (key !== 'a live' || home.asked.length > 3) return
      home.has.delete('a')
      home.receive('a')
      it.received('a')
    }
    it.look()
    await settle()
    expect(home.asked).toEqual(['a films', 'a series', 'a live', 'a films', 'a series'])
    expect(home.parts('a').size).toBe(3)
    expect(home.owedIds.size).toBe(0)
    expect(it.state('a')).toBeUndefined()
  })

  it('leaves nothing of a provider removed while it was being fetched', async () => {
    const home = new Home()
    const it = home.start()
    home.receive('a')
    home.receive('b')
    home.during = (key) => {
      if (key === 'a films') home.accounts.delete('a')
    }
    it.look()
    await settle()
    expect(home.cleared).toEqual(['a'])
    expect(home.has.has('a')).toBe(false)
    expect(it.state('a')).toBeUndefined()
    expect(home.asked).toEqual(['a films', 'b films', 'b series', 'b live'])
  })

  it('fetches the account that took the place of the one being fetched', async () => {
    const home = new Home()
    const it = home.start()
    home.receive('a', 'old')
    home.during = (key) => {
      if (key === 'a films' && home.accounts.get('a') === 'old') home.receive('a', 'new')
    }
    it.look()
    await settle()
    expect(home.cleared, 'the titles of the former one are not kept').toEqual(['a'])
    expect(home.asked).toEqual(['a films', 'a films', 'a series', 'a live'])
    expect(home.owedIds.size).toBe(0)
  })

  it('waits before each part, asks nothing for one removed meanwhile, and says it waits', async () => {
    const home = new Home()
    const it = home.start()
    home.receive('a')
    let go: () => void = () => undefined
    home.free = (_id, waiting) => {
      waiting()
      return new Promise((r) => (go = r))
    }
    it.look()
    await settle()
    expect(home.asked).toEqual([])
    expect(it.state('a')).toEqual({ state: 'waiting' })
    go()
    await settle()
    expect(home.asked).toEqual(['a films'])
    expect(it.state('a')).toEqual({ state: 'waiting' })
    // The person fetched the series during the wait.
    home.parts('a').add('series')
    go()
    await settle()
    expect(home.asked).toEqual(['a films'])
    home.accounts.delete('a')
    go()
    await settle()
    expect(home.asked).toEqual(['a films'])
  })

  it('goes on with the next provider when one breaks in an unexpected way', async () => {
    const home = new Home()
    const it = home.start()
    home.receive('a')
    home.receive('b')
    home.free = async (id) => {
      if (id === 'a') throw new Error('x')
    }
    it.look()
    await settle()
    expect(it.state('a')?.state).toBe('failed')
    expect(home.parts('b').size).toBe(3)
  })
})

describe('not over what plays', () => {
  const run = (
    pool: ConnectionLockPool,
    id = 'a'
  ): { done: () => boolean; waited: () => boolean; stop: AbortController } => {
    let done = false
    let waited = false
    const stop = new AbortController()
    void whenNothingPlays(pool, id, () => (waited = true), stop.signal, 1_000).then(
      () => (done = true)
    )
    return { done: () => done, waited: () => waited, stop }
  }

  it('starts after a short quiet when nothing plays, without saying it waits', async () => {
    const r = run(new ConnectionLockPool())
    await vi.advanceTimersByTimeAsync(999)
    expect(r.done(), 'a channel may just have been left for another').toBe(false)
    await vi.advanceTimersByTimeAsync(1)
    expect([r.done(), r.waited()]).toEqual([true, false])
  })

  it('waits for the end of what plays, on any connection, and not between two channels', async () => {
    const pool = new ConnectionLockPool()
    pool.setCapacity('other', 3)
    const lock = pool.forSource('other')
    const first = await lock.acquire('playback')
    const r = run(pool)
    await vi.advanceTimersByTimeAsync(60_000)
    expect([r.done(), r.waited()]).toEqual([false, true])
    lock.release(first)
    await vi.advanceTimersByTimeAsync(500)
    const second = await lock.acquire('playback')
    await vi.advanceTimersByTimeAsync(5_000)
    expect(r.done()).toBe(false)
    lock.release(second)
    await vi.advanceTimersByTimeAsync(1_000)
    expect(r.done()).toBe(true)
  })

  it('says it waits for a playback that begins during the quiet', async () => {
    const pool = new ConnectionLockPool()
    const r = run(pool)
    await vi.advanceTimersByTimeAsync(500)
    expect(r.waited()).toBe(false)
    await pool.forSource('other').acquire('playback')
    await vi.advanceTimersByTimeAsync(60_000)
    expect([r.done(), r.waited()]).toEqual([false, true])
  })

  it('waits for a download only when it holds the provider’s last connection', async () => {
    const pool = new ConnectionLockPool()
    const token = await pool.forSource('a').acquire('download')
    const held = run(pool)
    const other = run(pool, 'b')
    await vi.advanceTimersByTimeAsync(5_000)
    expect([held.done(), other.done()]).toEqual([false, true])
    pool.setCapacity('a', 2)
    const room = run(pool)
    await vi.advanceTimersByTimeAsync(1_000)
    expect([room.done(), room.waited()]).toEqual([true, false])
    pool.forSource('a').release(token)
    await vi.advanceTimersByTimeAsync(1_000)
    expect(held.done()).toBe(true)
  })

  it('stops waiting when the app closes', async () => {
    const pool = new ConnectionLockPool()
    await pool.forSource('a').acquire('playback')
    const r = run(pool)
    r.stop.abort()
    await vi.advanceTimersByTimeAsync(0)
    expect(r.done()).toBe(true)
  })
})
