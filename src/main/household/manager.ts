/**
 * « Appareils de la maison » — the household kept in step from this PC, the counterpart of
 * the Android app's `SyncManager.kt`.
 *
 * Nothing touches the network until the person asks: the server, the announcement and the
 * search run only while this PC is in a household, shows a code, or is joining one. So
 * someone who never opens this setting never gets a firewall question for it.
 *
 * Light by design, as on Android: a change here is sent half a second later, a device that
 * appears is synced with at once, and every five minutes a check with each device catches
 * what a missed message left behind.
 */

import type { HouseholdStatus } from '@shared/types/household'
import { householdTag } from './crypto'
import type { Discovery, Found } from './discovery'
import { SyncEngine, type SyncSource } from './engine'
import { DEFAULT_PORT, SyncNode } from './node'
import type { RecordStore } from './records'
import { newPairingCode, type HouseholdState } from './state'
import { PairError, SyncError, type DeviceInfo } from './wire'

const DEBOUNCE_MS = 500
const CHECK_MS = 5 * 60_000
const PAIRING_MS = 5 * 60_000
const SEARCH_MS = 6_000
const MAX_PAIRING_HOSTS = 8
const MAX_PAIR_TRIES = 3
const NO_KEYCHAIN = "Le chiffrement du système n'est pas disponible sur cet ordinateur."
const RESTART =
  "Le chiffrement du système n'était pas disponible à l'ouverture. Relancez l'application."
const ALREADY_MEMBER =
  "Cet ordinateur est déjà associé à d'autres appareils. Quittez d'abord « Appareils de la maison »."
const NOT_FOUND =
  "Aucun appareil trouvé. Sur l'autre appareil : Réglages › Appareils de la maison › Ajouter un appareil (même Wi-Fi)."

export interface ManagerOptions {
  state: HouseholdState
  /** The records held of the household (secrets apart: see `SplitRecordStore`). */
  records: RecordStore
  /** What this version syncs. */
  sources: readonly SyncSource[]
  /** Built with the callbacks the manager gives. */
  discovery: (events: { onFound: (f: Found) => void; onLost: (name: string) => void }) => Discovery
  onChange?: (status: HouseholdStatus) => void
  onMessage?: (message: string) => void
  now?: () => number
  /** Loopback addresses allowed (tests only). */
  allowLoopback?: boolean
  /** Port asked for first (tests: 0). */
  port?: number
  /** How long a device showing a code is waited for when joining (tests). */
  searchMs?: number
}

export class HouseholdManager {
  readonly engine: SyncEngine
  readonly node: SyncNode

  private readonly state: HouseholdState
  private readonly records: RecordStore
  private readonly discovery: Discovery
  private readonly now: () => number
  private pairing: { code: string; expiresAt: number } | null = null
  private pairingTimer: NodeJS.Timeout | null = null
  /** Devices showing a code, by service name (gone when the service is lost). */
  private readonly pairingHosts = new Map<string, Found>()
  /** Devices of the household that answered since the app opened. */
  private readonly online = new Set<string>()
  private lastSync: number | null = null
  private started = false
  private joining = false
  private scanTimer: NodeJS.Timeout | null = null
  private checkTimer: NodeJS.Timeout | null = null
  /** One sync at a time. */
  private syncTail: Promise<unknown> = Promise.resolve()
  /** Server and announcement changes, in the order asked. */
  private netTail: Promise<unknown> = Promise.resolve()

  constructor(private readonly options: ManagerOptions) {
    this.state = options.state
    this.records = options.records
    this.now = options.now ?? Date.now
    this.engine = new SyncEngine(
      options.records,
      options.sources,
      () => this.state.device.id,
      this.now
    )
    this.node = new SyncNode(this.state, this.engine, {
      now: this.now,
      allowLoopback: options.allowLoopback ?? false,
      onMerged: () => {
        // What came from one device goes on to the others.
        setTimeout(() => void this.syncAll(), DEBOUNCE_MS).unref()
      },
      onPaired: (dev) => {
        this.clearPairing()
        this.options.onMessage?.(`${dev.name} ajouté`)
        void this.announce()
        this.notify()
      },
      onPairingClosed: () => {
        this.cancelPairing()
        this.options.onMessage?.("Trop d'essais : demandez un nouveau code")
      }
    })
    this.discovery = options.discovery({
      onFound: (f) => this.found(f),
      onLost: (name) => this.pairingHosts.delete(name)
    })
    this.state.onChange(() => this.notify())
  }

  // ------------------------------------------------------------------ life

  /** The app is open: back in step with the household, if this PC is in one. */
  start(): void {
    if (this.started) return
    this.started = true
    if (!this.state.suspended) this.state.syncing(this.options.sources.map((s) => s.type))
    try {
      this.fresh()
    } catch {
      // Tried again, and then refused aloud, before a household is entered.
    }
    void this.announce()
    if (this.state.household()) void this.scanAndSend().then(() => this.syncAll())
    this.checkTimer = setInterval(() => void this.syncAll(), CHECK_MS)
    this.checkTimer.unref()
  }

  /** The app closes: what isn't sent yet goes now, then everything stops. */
  async stop(): Promise<void> {
    if (!this.started) return
    if (this.scanTimer) clearTimeout(this.scanTimer)
    if (this.checkTimer) clearInterval(this.checkTimer)
    this.scanTimer = null
    this.checkTimer = null
    this.clearPairing()
    if (this.state.household()) await this.scanAndSend().catch(() => undefined)
    this.started = false
    await this.announce()
    this.discovery.close()
  }

  status(): HouseholdStatus {
    return {
      available: this.state.available(),
      discovery: this.discovery.available !== false,
      member: this.state.household() !== null,
      deviceName: this.state.device.name,
      peers: this.state
        .peers()
        .map((p) => ({
          id: p.id,
          name: p.name,
          tv: p.tv,
          online: this.online.has(p.id),
          seenAt: p.seenAt
        }))
        .sort((a, b) => a.name.localeCompare(b.name)),
      pairing: this.pairing && { ...this.pairing },
      lastSync: this.lastSync
    }
  }

  /**
   * Out of a household, nothing held of a former one may remain (a key that could no longer
   * be opened, a clearing that failed, an exchange that ended after leaving). Records left
   * behind would be compared with this PC's data in the next household, and whatever went
   * from here meanwhile would be sent to it as removals nobody made there.
   * Throws when they can't be cleared: no household is entered then.
   */
  private fresh(): void {
    if (this.state.household() || this.state.suspended) return
    // Also a new epoch and no cursors: the order of arrival starts again.
    this.state.leave()
    this.records.clear()
  }

  private enter(): void {
    try {
      this.fresh()
    } catch {
      throw new SyncError('Impossible de préparer la synchronisation sur cet ordinateur.')
    }
  }

  private notify(): void {
    this.options.onChange?.(this.status())
  }

  // ------------------------------------------------------------------ network

  /** Server, announcement and search while there is a household or a code shown. */
  private announce(): Promise<void> {
    const run = this.netTail.then(async () => {
      const h = this.state.household()
      if (!this.started || (!h && !this.pairing && !this.joining)) {
        this.quiet()
        return
      }
      const port = await this.node.serve(this.options.port ?? DEFAULT_PORT)
      if (h || this.pairing) {
        this.discovery.advertise(
          this.state.device.id,
          port,
          h ? householdTag(h.id) : '',
          this.pairing !== null
        )
      } else {
        this.discovery.unadvertise()
      }
      if (h || this.joining) this.discovery.startSearch()
      else this.discovery.stopSearch()
    })
    this.netTail = run.catch(() => undefined)
    return run.catch(() => undefined)
  }

  private quiet(): void {
    this.discovery.unadvertise()
    this.discovery.stopSearch()
    this.node.stop()
    this.pairingHosts.clear()
    this.online.clear()
  }

  private found(f: Found): void {
    if (f.deviceId === this.state.device.id) return
    if (f.pairing) {
      // Bounded: a crowded (or hostile) network can't grow it without end.
      if (this.pairingHosts.size < MAX_PAIRING_HOSTS || this.pairingHosts.has(f.name))
        this.pairingHosts.set(f.name, f)
    } else {
      this.pairingHosts.delete(f.name)
    }
    const h = this.state.household()
    if (h && f.tag === householdTag(h.id)) void this.syncWithPeer(f.host, f.port)
  }

  // ------------------------------------------------------------------ sync

  private locked<T>(work: () => Promise<T>): Promise<T> {
    const run = this.syncTail.then(work, work)
    this.syncTail = run.catch(() => undefined)
    return run
  }

  /**
   * Something changed on this PC (a position saved, a favourite, a provider…): recorded
   * and sent half a second later, several changes at once going together.
   */
  requestScan(): void {
    if (!this.started || !this.state.household() || this.scanTimer) return
    this.scanTimer = setTimeout(() => {
      this.scanTimer = null
      void this.scanAndSend()
    }, DEBOUNCE_MS)
    this.scanTimer.unref()
  }

  private async scanAndSend(): Promise<void> {
    const changed = await this.engine.scan().catch(() => false)
    if (changed) await this.syncAll()
  }

  /** Both ways with every known device; true if at least one answered. */
  syncAll(): Promise<boolean> {
    return this.locked(async () => {
      if (!this.started || !this.state.household()) return false
      // All at once: a device that's off (connection timing out) doesn't hold up the others.
      const peers = this.state.peers().filter((p) => p.host.length > 0 && p.port > 0)
      const results = await Promise.all(peers.map((p) => this.syncWithPeerLocked(p.host, p.port)))
      return results.some((ok) => ok)
    })
  }

  private syncWithPeer(host: string, port: number): Promise<boolean> {
    return this.locked(() => this.syncWithPeerLocked(host, port))
  }

  private async syncWithPeerLocked(host: string, port: number): Promise<boolean> {
    if (!this.state.household()) return false
    try {
      const dev = await this.node.syncWith(host, port)
      this.online.add(dev.id)
      this.lastSync = this.now()
      this.notify()
      return true
    } catch {
      const peer = this.state.peers().find((p) => p.host === host && p.port === port)
      if (peer && this.online.delete(peer.id)) this.notify()
      return false
    }
  }

  /** « Synchroniser maintenant » : changes here first, then every device. */
  async syncNow(): Promise<boolean> {
    await this.engine.scan().catch(() => false)
    return this.syncAll()
  }

  // ------------------------------------------------------------------ pairing

  private requireKeychain(): void {
    if (!this.state.available()) throw new SyncError(NO_KEYCHAIN)
    // The keychain came back during this run: the household kept in the file was not read,
    // and a second one must not be written over it.
    if (this.state.suspended) throw new SyncError(RESTART)
  }

  /** Shows a code for 5 minutes: a device typing it joins this PC's household. */
  startPairing(): { code: string; expiresAt: number } {
    this.requireKeychain()
    this.clearPairing()
    this.enter()
    const code = newPairingCode()
    const host = this.node.startPairing(code, PAIRING_MS)
    const shown = { code, expiresAt: host.expiresAt }
    this.pairing = shown
    this.pairingTimer = setTimeout(() => {
      if (this.pairing === shown) this.cancelPairing()
    }, PAIRING_MS)
    this.pairingTimer.unref()
    void this.announce()
    this.notify()
    return { ...shown }
  }

  private clearPairing(): void {
    if (this.pairingTimer) clearTimeout(this.pairingTimer)
    this.pairingTimer = null
    this.node.pairing = null
    this.pairing = null
  }

  cancelPairing(): void {
    this.clearPairing()
    void this.announce()
    this.notify()
  }

  /**
   * Joins the household of the device showing `code`. Returns its name; throws a
   * [SyncError] with a message for the person.
   */
  async join(code: string): Promise<string> {
    this.requireKeychain()
    if (!this.started) throw new SyncError('Synchronisation arrêtée')
    // Joining another household from inside one would mix the two: left first, knowingly.
    if (this.state.household()) throw new SyncError(ALREADY_MEMBER)
    // A malformed code would cost the other device one of its tries.
    const digits = code.trim()
    if (!/^\d{6}$/.test(digits)) throw new PairError('Code incorrect', false)
    // A code on show here would let a device pull this PC into a second household.
    if (this.pairing) this.cancelPairing()
    this.enter()
    this.joining = true
    try {
      // Its own server first: the other device is told where to reach this one back.
      await this.announce()
      const waitUntil = Date.now() + (this.options.searchMs ?? SEARCH_MS)
      while (this.pairingHosts.size === 0 && Date.now() < waitUntil) {
        this.discovery.refresh()
        await new Promise((r) => setTimeout(r, 250))
      }
      // Each address once (a device announcing itself several times, or many fake ones,
      // gets one try), and a few at most.
      const hosts: Found[] = []
      for (const f of this.pairingHosts.values()) {
        if (f.pairing && !hosts.some((h) => h.host === f.host)) hosts.push(f)
      }
      if (hosts.length === 0) throw new SyncError(NOT_FOUND)
      let error: unknown = null
      for (const f of hosts.slice(0, MAX_PAIR_TRIES)) {
        try {
          const dev: DeviceInfo = await this.node.pair(f.host, f.port, digits)
          this.pairingHosts.clear()
          this.joining = false
          await this.announce()
          void this.scanAndSend().then(() => this.syncAll())
          this.notify()
          return dev.name
        } catch (e) {
          // The code was checked there: the answer stands (a wrong code isn't tried
          // elsewhere — a device lying on the network gets one guess, not one per host).
          if (e instanceof PairError && e.guessed) throw e
          error = e
        }
      }
      throw error instanceof SyncError ? error : new SyncError('Appareil injoignable')
    } finally {
      if (this.joining) {
        this.joining = false
        void this.announce()
      }
    }
  }

  /** Leaves the household; this PC keeps its data, the others forget nothing either. */
  async leave(): Promise<void> {
    this.clearPairing()
    // After the exchange under way, so that it writes nothing once the records are cleared.
    await this.locked(async () => {
      this.state.leave()
      try {
        this.records.clear()
      } catch {
        // Cleared again before any household is entered (see `fresh`).
      }
    })
    this.lastSync = null
    await this.announce()
    this.notify()
  }

  forget(peerId: string): void {
    this.online.delete(peerId)
    this.state.forget(peerId)
  }
}
