/**
 * « Appareils de la maison » — the first catalogue of a provider received from another
 * device: fetched without being asked for, as the Android app does. Without it the provider
 * is there and every list is empty.
 *
 * One provider after the other and one request at a time: films, then series, then
 * channels. Each part waits while something plays or records, or while the provider has no
 * connection free. Which connections are owed a catalogue is written down with them
 * (`connectionsStore.connectionsOwedCatalogue`): the app closed in the middle goes on at
 * its next start, with the parts still missing.
 *
 * The copies of each title are grouped once per provider, after its films and its series and
 * before its channels: the app answers nothing for the few seconds it takes, and says so.
 *
 * A part that fails is said, and tried again at the next start, when the account is
 * received again, or by « Actualiser ». Only a provider that could not be reached at all (the
 * app starting before the Wi-Fi) is tried again by itself, later and later, a few times. Not
 * one that refuses this PC or answers with an error: it must not be asked again and again.
 */

import type { CatalogueLoad } from '@shared/index'
import type { ConnectionLockPool } from '../lock/ConnectionLock'

export type CataloguePart = 'films' | 'series' | 'live'

/** An account waiting for its first catalogue. */
export interface OwedCatalogue {
  /** The connection on this PC. */
  id: string
  identity: string
}

export interface FirstCatalogueHost {
  /** The connections owed a catalogue, main provider first. May throw (file unreadable). */
  owed(): OwedCatalogue[]
  /** Nothing is owed to this connection any more. */
  loaded(id: string): void
  /** The parts this connection has nothing of. */
  missing(id: string): CataloguePart[]
  load(part: CataloguePart, id: string): Promise<unknown>
  /**
   * Titles are left to group, whoever fetched them: a refresh of another provider that ends
   * during a request made here leaves its grouping to this.
   */
  ungrouped(): boolean
  /** Groups the copies of each title fetched since the last time. Never fails. */
  group(): Promise<void>
  /** What the screens show of an error. */
  problem(e: unknown): { code: string; message: string }
  /** The provider could not be reached: neither a refusal nor an error it answered with. */
  noAnswer(e: unknown): boolean
  /** That connection still holds that account. */
  holds(owed: OwedCatalogue): boolean
  /** Removes what was fetched for an account that left meanwhile. */
  clear(id: string): void
  /** Resolves once a request disturbs nothing; `waiting` is called if that is not now. */
  free(id: string, waiting: () => void, signal: AbortSignal): Promise<void>
  /** New titles are there: the lists are read again. */
  refreshed(): void
  /** [FirstCatalogues.state] changed for a connection. */
  changed(): void
}

/** How long after the last provider received: the rest of the exchange goes first. */
const SETTLE_MS = 2_000

/** For the window to show that the titles are being grouped, before the app stops answering. */
const SHOWN_MS = 500

/** A provider that could not be reached: after 5 minutes, then 10, 20, 40, 80 and 160. */
const RETRY_MS = 5 * 60_000
const MAX_RETRIES = 6

export class FirstCatalogues {
  private readonly states = new Map<string, CatalogueLoad>()
  /** What could not be fetched, of the connections that failed. */
  private readonly lacking = new Map<string, CataloguePart[]>()
  /** Tried since the app started or the account was last received. */
  private readonly tried = new Set<string>()
  /** Of the providers that could not be reached: how many times, and when again. */
  private readonly retries = new Map<string, { count: number; timer: NodeJS.Timeout }>()
  private readonly stop = new AbortController()
  private timer: NodeJS.Timeout | null = null
  private running = false
  private again = false

  constructor(
    private readonly host: FirstCatalogueHost,
    private readonly settleMs = SETTLE_MS
  ) {}

  /** The account of this connection was just received (or received again, corrected). */
  received(id: string): void {
    this.noRetry(id)
    this.tried.delete(id)
    this.look()
  }

  /** Looks shortly for what is owed (also once at the start of the app). */
  look(): void {
    if (this.stop.signal.aborted) return
    if (this.timer) clearTimeout(this.timer)
    this.timer = setTimeout(() => {
      this.timer = null
      void this.run()
    }, this.settleMs)
    this.timer.unref?.()
  }

  /** What to show of this connection's first catalogue; undefined: nothing to say. */
  state(id: string): CatalogueLoad | undefined {
    const s = this.states.get(id)
    if (s?.state !== 'failed') return s
    // Fetched since by the person. A part the provider has nothing of is not lacking.
    const missing = this.host.missing(id)
    if (this.lacking.get(id)?.some((part) => missing.includes(part))) return s
    this.states.delete(id)
    this.lacking.delete(id)
    return undefined
  }

  close(): void {
    this.stop.abort()
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
    for (const id of [...this.retries.keys()]) this.noRetry(id)
  }

  private async run(): Promise<void> {
    if (this.running) {
      this.again = true
      return
    }
    this.running = true
    try {
      do {
        this.again = false
        let owed: OwedCatalogue[]
        try {
          owed = this.host.owed()
        } catch {
          // The connections can't be read now: looked at again at the next start.
          return
        }
        for (const o of owed) {
          if (this.stop.signal.aborted) return
          if (this.tried.has(o.id)) continue
          this.tried.add(o.id)
          try {
            await this.fetch(o)
          } catch (e) {
            // This one can't go on; the next ones still get theirs.
            if (!this.stop.signal.aborted) this.failed(o.id, e, this.host.missing(o.id))
          }
          // Its account gone, or stopped by an error: what others left to it is still grouped.
          if (this.stop.signal.aborted) return
          if (this.host.ungrouped()) {
            await this.host.free(o.id, () => undefined, this.stop.signal)
            if (this.stop.signal.aborted) return
            await this.host.group()
            this.host.refreshed()
          }
        }
      } while (this.again && !this.stop.signal.aborted)
    } finally {
      this.running = false
    }
  }

  private async fetch(o: OwedCatalogue): Promise<void> {
    const signal = this.stop.signal
    let failure: { e: unknown } | null = null
    const parts = this.host.missing(o.id)
    const lacking: CataloguePart[] = []
    let unreachable = true
    const group = async (): Promise<void> => {
      this.show(o.id, { state: 'grouping' })
      await new Promise((resolve) => setTimeout(resolve, SHOWN_MS))
      // Closed meanwhile: the next start groups them.
      if (signal.aborted) return
      await this.host.group()
      this.host.refreshed()
    }
    for (const part of parts) {
      this.show(o.id, { state: 'loading' })
      await this.host.free(o.id, () => this.show(o.id, { state: 'waiting' }), signal)
      if (signal.aborted) return
      // Removed, or replaced by another account, during the wait: nothing is asked for it.
      if (!this.host.holds(o)) return this.gone(o)
      // The guide that comes with the channels can take minutes.
      if (part === 'live' && this.host.ungrouped()) {
        await group()
        if (signal.aborted) return
        // What was asked for while the app did not answer is done now: looked at again.
        this.show(o.id, { state: 'loading' })
        await this.host.free(o.id, () => this.show(o.id, { state: 'waiting' }), signal)
        if (signal.aborted) return
        if (!this.host.holds(o)) return this.gone(o)
      }
      // Fetched by the person meanwhile.
      if (!this.host.missing(o.id).includes(part)) continue
      this.show(o.id, { state: 'loading' })
      let loaded = false
      try {
        await this.host.load(part, o.id)
        loaded = true
      } catch (e) {
        // Said first: it is what the person must correct.
        if (this.refused(e)) failure = { e }
        failure ??= { e }
        unreachable &&= this.host.noAnswer(e)
        lacking.push(part)
      }
      if (signal.aborted) return
      if (!this.host.holds(o)) {
        // Its titles came after it was removed, and its catalogue cleared with it.
        this.host.clear(o.id)
        return this.gone(o)
      }
      if (loaded) this.host.refreshed()
      // The same account refused three times in a row can get it blocked.
      if (failure && this.refused(failure.e)) {
        lacking.push(...parts.slice(parts.indexOf(part) + 1))
        break
      }
    }
    // Its channels were there already, or are not asked for after a refusal.
    if (this.host.ungrouped()) {
      await this.host.free(o.id, () => this.show(o.id, { state: 'waiting' }), signal)
      await group()
      if (signal.aborted) return
      if (!this.host.holds(o)) return this.gone(o)
    }
    if (failure) {
      this.failed(o.id, failure.e, lacking)
      if (unreachable) this.retryLater(o.id)
      return
    }
    // Received again meanwhile, perhaps after a removal that cleared what was fetched before
    // it: still owed, and looked at again for what is missing.
    if (!this.tried.has(o.id)) {
      this.again = true
      return
    }
    this.host.loaded(o.id)
    this.show(o.id, null)
  }

  private refused(e: unknown): boolean {
    return this.host.problem(e).code === 'AUTH_FAILED'
  }

  private retryLater(id: string): void {
    // Received again meanwhile: about to be tried anyway.
    if (!this.tried.has(id)) return
    const count = this.retries.get(id)?.count ?? 0
    if (count >= MAX_RETRIES) return
    const timer = setTimeout(
      () => {
        this.tried.delete(id)
        this.look()
      },
      RETRY_MS * 2 ** count
    )
    timer.unref?.()
    this.retries.set(id, { count: count + 1, timer })
  }

  private noRetry(id: string): void {
    clearTimeout(this.retries.get(id)?.timer)
    this.retries.delete(id)
  }

  private gone(o: OwedCatalogue): void {
    this.show(o.id, null)
    // The connection may have been given another account since: that one is owed its own.
    this.tried.delete(o.id)
    this.again = true
  }

  private failed(id: string, e: unknown, lacking: CataloguePart[]): void {
    this.lacking.set(id, lacking)
    this.show(id, { state: 'failed', error: this.host.problem(e) })
  }

  private show(id: string, next: CatalogueLoad | null): void {
    const was = this.states.get(id)
    if (was?.state === next?.state && next?.state !== 'failed') return
    if (next) this.states.set(id, next)
    else this.states.delete(id)
    this.host.changed()
  }
}

/** How long nothing must have played: changing channel is a stop, then a start. */
const QUIET_MS = 5_000

/**
 * Resolves once nothing has played or recorded on any connection for `quietMs`, and
 * connection `id` has a slot free (a download may hold them all). Another connection's playback counts: writing a
 * large catalogue takes the app a moment, and what a phone or a TV watches goes through it.
 */
export async function whenNothingPlays(
  pool: ConnectionLockPool,
  id: string,
  waiting: () => void,
  signal: AbortSignal,
  quietMs = QUIET_MS
): Promise<void> {
  const busy = (): boolean =>
    pool.aggregateState().reason === 'playback' || pool.forSource(id).isBusy()
  await new Promise<void>((resolve) => {
    let quiet: NodeJS.Timeout | null = null
    const end = (): void => {
      if (quiet) clearTimeout(quiet)
      off()
      signal.removeEventListener('abort', end)
      resolve()
    }
    const look = (): void => {
      if (quiet) clearTimeout(quiet)
      quiet = null
      // Said each time: a playback may begin during the quiet, and last a whole film.
      if (busy()) waiting()
      else quiet = setTimeout(end, quietMs)
    }
    const off = pool.onBusyChange(look)
    signal.addEventListener('abort', end)
    if (signal.aborted) end()
    else look()
  })
}
