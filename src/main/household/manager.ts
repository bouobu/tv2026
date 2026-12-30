/**
 * « Appareils de la maison » — the household kept in step from this PC, the counterpart of
 * the Android app's `SyncManager.kt`.
 *
 * Nothing touches the network until the person asks: the server, the announcement and the
 * search run only while this PC shows a code, is joining a household, or is in one and on
 * its network (see `atHome`). So someone who never opens this setting never gets a firewall
 * question for it, and a PC taken to a network in another address range says nothing of
 * itself there. Only that: a café or an office in the same range as the home (192.168.1.x
 * and 192.168.0.x are everywhere) is taken for it, and the PC listens and announces its
 * device id and household tag there as at home. Nothing of the data is reachable either way
 * without the household key.
 *
 * Light by design, as on Android: a change here is sent half a second later, a device that
 * appears is synced with at once, and every five minutes a check with each device catches
 * what a missed message left behind.
 */

import type { HouseholdStatus } from '@shared/types/household'
import { householdTag } from './crypto'
import {
  lanNetworks,
  onSameNetwork,
  type Discovery,
  type Found,
  type LocalNetwork
} from './discovery'
import { SyncEngine, type SyncSource } from './engine'
import { DEFAULT_PORT, SyncNode } from './node'
import { SyncTypes, type RecordStore } from './records'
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
const BUSY = 'Une association est en cours sur cet ordinateur. Patientez un instant.'
const LEAVE_UNSAVED =
  "Cet ordinateur a quitté la maison, mais le disque a refusé de l'enregistrer. L'application réessaie ; fermée avant d'y arriver, elle y reviendrait."
/** How long « Synchroniser maintenant » looks for the household away from its known network. */
const LOOK_MS = 60_000
const MAX_NAME = 40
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
  /**
   * The providers set up here that can't be sent to the household, by name (shown to the
   * person): `local` never were, `blocked` are held by the household and keep this PC from
   * sending anything about the providers until corrected.
   */
  unshared?: () => { local: string[]; blocked: string[]; damaged?: boolean }
  /**
   * The household's records were just cleared here (on leaving, or before entering one):
   * the next household is told this PC's state from scratch, and a first meeting only adds.
   */
  cleared?: () => void
  /** The home-range networks this computer is on now (tests; default: read from the OS). */
  networks?: () => LocalNetwork[]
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
  private lookTimer: NodeJS.Timeout | null = null
  /** Until when the household is looked for on a network it isn't known on. */
  private lookUntil = 0
  /** In a household, and on a network where none of its devices was reached. */
  private away = false
  /** What is announced now (null: nothing), so that the same isn't announced again. */
  private announced: string | null = null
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
        // The other device chose its name: a short one only goes into this app's sentence.
        const name = dev.name.replace(/\s+/g, ' ').trim().slice(0, MAX_NAME)
        this.options.onMessage?.(`${name || 'Appareil'} ajouté`)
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
    if (this.state.household()) {
      void this.retryWaiting()
        .then(() => this.scanAndSend())
        .then(() => this.syncAll())
    }
    this.checkTimer = setInterval(() => this.check(), CHECK_MS)
    this.checkTimer.unref()
  }

  /** Every five minutes: what a failed write or a change of network left behind, then a sync. */
  private check(): void {
    this.state.flush()
    void this.announce()
    void this.retryWaiting().then(() => this.syncAll())
  }

  /**
   * What arrived and could not be applied then (a write that failed, a provider not here
   * yet) is tried again when the app opens and at each check: otherwise it would stay behind
   * on this PC with nothing said. Also once a provider's channels are in: its favourites
   * wait for them.
   */
  async retryWaiting(): Promise<void> {
    if (!this.state.household()) return
    await this.engine.retryPending().catch(() => undefined)
  }

  /** The app closes: what isn't sent yet goes now, then everything stops. */
  async stop(): Promise<void> {
    if (!this.started) return
    if (this.scanTimer) clearTimeout(this.scanTimer)
    if (this.checkTimer) clearInterval(this.checkTimer)
    if (this.lookTimer) clearTimeout(this.lookTimer)
    this.scanTimer = null
    this.checkTimer = null
    this.lookTimer = null
    this.clearPairing()
    if (this.state.household()) await this.scanAndSend().catch(() => undefined)
    this.started = false
    this.state.flush()
    await this.announce()
    this.discovery.close()
  }

  status(): HouseholdStatus {
    const unshared = this.unshared()
    return {
      available: this.state.available(),
      discovery: this.discovery.available !== false,
      member: this.state.household() !== null,
      away: this.away,
      unshared: unshared.local,
      blocked: unshared.blocked,
      providersDamaged: unshared.damaged === true,
      withheld: this.state.household() !== null && this.withheld(),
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
    this.cleared()
  }

  /** The records are gone: what stood in the way of sending this PC's own state can go too. */
  private cleared(): void {
    try {
      this.options.cleared?.()
    } catch {
      // It stays in the way: nothing is sent that might be wrong.
    }
  }

  private enter(): void {
    try {
      this.fresh()
    } catch {
      throw new SyncError('Impossible de préparer la synchronisation sur cet ordinateur.')
    }
  }

  private unshared(): { local: string[]; blocked: string[]; damaged?: boolean } {
    const none = { local: [], blocked: [] }
    if (!this.state.household()) return none
    try {
      return this.options.unshared?.() ?? none
    } catch {
      return none
    }
  }

  /** Something the screen shows changed outside the manager (a provider edited here). */
  refresh(): void {
    this.notify()
  }

  private notify(): void {
    this.options.onChange?.(this.status())
  }

  // ------------------------------------------------------------------ network

  private networks(): LocalNetwork[] {
    return this.options.networks?.() ?? lanNetworks(this.options.allowLoopback ?? false)
  }

  /**
   * This computer is on a network where a device of the household was last reached. A PC
   * that travels (a café, an office, a VPN) is in a home address range there too: without
   * this it would listen and tell its device id and household tag to every such network.
   */
  private atHome(networks: readonly LocalNetwork[]): boolean {
    return this.state.peers().some((p) => onSameNetwork(p.host, networks))
  }

  /**
   * Server, announcement and search: while the person is adding a device (a code shown, a
   * code typed), and in a household while on its network — or for a minute after
   * « Synchroniser maintenant », which is how a household that moved (new router, new
   * addresses) is found again.
   */
  private announce(): Promise<void> {
    const run = this.netTail.then(async () => {
      const h = this.state.household()
      const networks = this.networks()
      const member = h !== null && (this.atHome(networks) || this.now() < this.lookUntil)
      // Said on the screen: a PC that keeps quiet must not look like one that syncs.
      const away = this.started && h !== null && !member
      if (away !== this.away) {
        this.away = away
        this.notify()
      }
      if (!this.started || (!member && !this.pairing && !this.joining)) {
        this.quiet()
        return
      }
      const port = await this.node.serve(this.options.port ?? DEFAULT_PORT)
      if (member || this.pairing) {
        const tag = h ? householdTag(h.id) : ''
        const pairing = this.pairing !== null
        // Announced again only when something in it changed (its addresses included).
        const what = [port, tag, pairing, ...networks.map((n) => n.address)].join('|')
        if (what !== this.announced) {
          this.discovery.advertise(this.state.device.id, port, tag, pairing)
          this.announced = what
        }
      } else {
        this.discovery.unadvertise()
        this.announced = null
      }
      if (member || this.joining) this.discovery.startSearch()
      else this.discovery.stopSearch()
    })
    this.netTail = run.catch(() => undefined)
    return run.catch(() => undefined)
  }

  private quiet(): void {
    this.discovery.unadvertise()
    this.announced = null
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
    if (!this.state.household()) return
    const before = this.withheld()
    const changed = await this.engine.scan().catch(() => false)
    // The card says when this PC keeps its providers or shared settings to itself.
    if (this.withheld() !== before) this.notify()
    if (changed) await this.syncAll()
  }

  /**
   * True when the last look said nothing of the providers or of the shared settings: they
   * could not be read, or some the household has were missing here unexplained.
   */
  private withheld(): boolean {
    return this.engine.withheld(SyncTypes.PROVIDER) || this.engine.withheld(SyncTypes.SETTING)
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
    // Away from the household's network this PC calls no one either: a call tells its
    // household tag to whatever answers at a remembered address on a network that isn't home.
    // Same condition as for listening (see `announce`); changes made meanwhile are recorded
    // and go at the next sync at home.
    if (!this.atHome(this.networks()) && this.now() >= this.lookUntil) return false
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
    // Out of a household nothing is recorded as held: what the person removes before a first
    // device joins would otherwise be sent to it as a removal, at a meeting that is a union.
    if (!this.started || !this.state.household()) return false
    // The person asks: the household is looked for here too, for a moment.
    this.lookUntil = this.now() + LOOK_MS
    if (this.lookTimer) clearTimeout(this.lookTimer)
    this.lookTimer = setTimeout(() => {
      this.lookTimer = null
      void this.announce()
    }, LOOK_MS + 1_000)
    this.lookTimer.unref()
    await this.announce()
    this.discovery.refresh()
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
    // A code shown while this PC joins a household would give a device typing it another
    // one, and take this PC into both.
    if (this.joining) throw new SyncError(BUSY)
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
    // Off show, and of no use any more to an exchange already begun on it.
    if (this.node.pairing) {
      this.node.pairing.done = true
      this.node.pairing.withdrawn = true
    }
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
    if (this.joining) throw new SyncError(BUSY)
    this.joining = true
    try {
      // A code on show here would let a device pull this PC into a second household: taken
      // off, and what was begun on it ended, before anything else.
      if (this.pairing) this.cancelPairing()
      await this.node.cut()
      this.enter()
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
    if (this.joining) throw new SyncError(BUSY)
    this.clearPairing()
    let unsaved = false
    // After the exchange this PC started, so that it writes nothing once the records are
    // cleared; and with every connection a device holds open here cut first, so that none
    // goes on giving or taking under the household just left — or the next one.
    await this.locked(async () => {
      await this.node.cut()
      try {
        this.state.leave()
      } catch {
        // Out of the household all the same; the file is written again later (`check`).
        unsaved = true
      }
      try {
        this.records.clear()
        this.cleared()
      } catch {
        // Cleared again before any household is entered (see `fresh`).
      }
    })
    this.lastSync = null
    this.lookUntil = 0
    // Whatever the disk did: off the network, and the screen told.
    await this.announce()
    this.notify()
    if (unsaved) throw new SyncError(LEAVE_UNSAVED)
  }

  forget(peerId: string): void {
    this.online.delete(peerId)
    this.state.forget(peerId)
  }
}
