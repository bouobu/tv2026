/**
 * « Appareils de la maison » — one device on the home network, a port of the Android app's
 * `SyncNode.kt`: answers other devices (`serve`) and calls them (`syncWith`, `pair`, `send`).
 * Everything after pairing goes through a channel only household members can open.
 *
 * The messages shown to the person are the Android app's own, word for word.
 */

import { randomBytes } from 'node:crypto'
import { connect as netConnect, createServer, isIP, type Server, type Socket } from 'node:net'
import { PakeSession, constantEquals, gcmOpen, gcmSeal, householdTag } from './crypto'
import type { SyncEngine } from './engine'
import { isLanAddress } from './lan'
import {
  FrameIo,
  MAX_PLAIN,
  NONCE_BYTES,
  PairError,
  SecureChannel,
  SyncError,
  b64,
  parseDevice,
  parseJson,
  unb64,
  type DeviceInfo,
  type Msg
} from './wire'

export const DEFAULT_PORT = 47820
const MAX_CONNECTIONS = 4
const MAX_FAILURES = 5
const TOO_MANY = "Code incorrect. Trop d'essais : demandez un nouveau code."
const INVALID = 'Échange invalide'
const TIMEOUT_MS = 15_000
const CONNECT_MS = 4_000
const LINGER_MS = 2_000
const REFUSED = "Refusé par l'autre appareil"
const OTHER_HOUSEHOLD = "Déjà associé à d'autres appareils"
/**
 * What a device may be quoted saying before it has proven anything (the code, or the
 * household key): the app's own refusals, as both apps word them. Anything else it sends
 * is not shown — the person would read it as this app speaking.
 */
const KNOWN_REFUSALS: ReadonlySet<string> = new Set([
  "Aucun ajout d'appareil en cours sur cet appareil",
  TOO_MANY,
  'Code incorrect',
  'Code déjà utilisé',
  INVALID,
  'Pas de la même maison',
  OTHER_HOUSEHOLD
])

export function knownRefusal(error: string): string {
  return KNOWN_REFUSALS.has(error) ? error : REFUSED
}

/** The devices sharing one key (32 random bytes, made by the first device, given when pairing). */
export interface Household {
  id: string
  key: Buffer
}

export function createHousehold(): Household {
  return { id: randomBytes(16).toString('hex'), key: randomBytes(32) }
}

/** What the node keeps on the device. */
export interface NodeStore {
  readonly device: DeviceInfo
  household(): Household | null
  join(h: Household): void
  /** Random id of this device's records; new when they are cleared (peers then start over). */
  epoch(): string
  /** Last of `peer`'s records (`epoch`) taken in. */
  cursor(peer: string, epoch: string): number
  setCursor(peer: string, epoch: string, seq: number): void
  /** `peer` answered; `host`/`port` where it can be reached (port 0: unknown). */
  seen(peer: DeviceInfo, host: string, port: number): void
}

/** A device showing a code for another to join with. */
export class PairingHost {
  /** Attempts taken, counted when they start (parallel connections can't exceed the limit). */
  attempts = 0
  done = false
  /** Taken off show by the person or by time: nobody joins on it any more, even mid-way. */
  withdrawn = false

  constructor(
    readonly code: string,
    readonly household: Household,
    readonly expiresAt: number
  ) {}
}

export interface NodeOptions {
  now?: () => number
  /** Records from another device changed something here. */
  onMerged?: () => void
  /** A device just joined through this one. */
  onPaired?: (dev: DeviceInfo) => void
  /** A command from a household device (Sur la TV); returns an error to show there, or null. */
  onCommand?: (from: DeviceInfo, body: string) => Promise<string | null> | string | null
  /** The code shown stopped working (too many wrong codes). */
  onPairingClosed?: () => void
  /** Loopback addresses allowed (tests only). */
  allowLoopback?: boolean
}

/**
 * Where the other end is, as an address to call back. The server listens on IPv4 and IPv6
 * at once, so an IPv4 device shows up as `::ffff:a.b.c.d`: given back as plain IPv4, which
 * is what the Android app records.
 */
export function hostOf(socket: { remoteAddress?: string | undefined }): string {
  const address = socket.remoteAddress ?? ''
  const mapped = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i.exec(address)
  return mapped ? mapped[1]! : address
}

export class SyncNode {
  /** The code on show, if any. */
  pairing: PairingHost | null = null
  /** Port this device listens on, told to the others. */
  port = 0

  private serving: Promise<Server> | null = null
  private connections = 0
  /** The connections being answered, each with the end of its handling. */
  private readonly answering = new Map<Socket, Promise<void>>()
  private readonly now: () => number
  private readonly allowLoopback: boolean

  constructor(
    private readonly store: NodeStore,
    private readonly engine: SyncEngine,
    private readonly options: NodeOptions = {}
  ) {
    this.now = options.now ?? Date.now
    this.allowLoopback = options.allowLoopback ?? false
  }

  // ------------------------------------------------------------------ server

  /** Starts the server (once: already serving → its port). `preferredPort` taken: any free one. */
  serve(preferredPort: number): Promise<number> {
    // One server even when asked twice at the same moment.
    const serving = (this.serving ??= this.listen(preferredPort))
    return serving.then(
      (server) => {
        const address = server.address()
        const port = typeof address === 'object' && address ? address.port : 0
        if (this.serving === serving) this.port = port
        return port
      },
      (e: unknown) => {
        if (this.serving === serving) this.serving = null
        throw e
      }
    )
  }

  private async listen(preferredPort: number): Promise<Server> {
    const server = createServer((socket) => this.accept(socket))
    server.on('error', () => undefined)
    const listen = (port: number): Promise<void> =>
      new Promise((resolve, reject) => {
        const failed = (e: Error): void => reject(e)
        server.once('error', failed)
        server.listen(port, () => {
          server.off('error', failed)
          resolve()
        })
      })
    try {
      await listen(preferredPort)
    } catch {
      await listen(0)
    }
    return server
  }

  /** No more connections taken, and those open are cut. */
  stop(): void {
    const serving = this.serving
    this.serving = null
    // Asked to stop while still starting: closed as soon as it is up.
    void serving?.then(
      (server) => server.close(),
      () => undefined
    )
    for (const socket of this.answering.keys()) socket.destroy()
  }

  /**
   * Cuts every connection being answered and waits until none is handled any more: what a
   * device holds open stops there, whatever household it was opened for. The caller changes
   * household right after (in the same turn), so nothing is taken in or given in between.
   */
  async cut(): Promise<void> {
    while (this.answering.size > 0) {
      const open = [...this.answering]
      for (const [socket] of open) socket.destroy()
      await Promise.allSettled(open.map(([, done]) => done))
    }
  }

  private accept(socket: Socket): void {
    // The server listens on every interface: anything not from the home network is dropped
    // before a byte is read.
    if (!isLanAddress(hostOf(socket), this.allowLoopback) || this.connections >= MAX_CONNECTIONS) {
      socket.destroy()
      return
    }
    // Its place is kept until the connection is really closed, not just answered.
    this.connections++
    socket.once('close', () => this.connections--)
    const io = new FrameIo(socket, TIMEOUT_MS)
    const done = this.handle(socket, io)
      .catch(() => undefined)
      .finally(() => {
        this.answering.delete(socket)
        // Ended, not cut: the last answer (a refusal, often) must reach the other device.
        // Nothing it still sends is kept, and it is cut shortly after whatever it does.
        io.discard()
        socket.end()
        setTimeout(() => socket.destroy(), LINGER_MS).unref()
      })
    this.answering.set(socket, done)
  }

  private async handle(socket: Socket, io: FrameIo): Promise<void> {
    const first = await io.readPlain()
    if (first.t === 'pair') return this.hostPairing(io, first.x, hostOf(socket))
    if (first.t !== 'hello') return
    const h = this.store.household()
    if (!h || first.h !== householdTag(h.id))
      return io.writePlain({ t: 'error', error: 'Pas de la même maison' })
    const nc = unb64(first.n)
    if (!nc || nc.length !== NONCE_BYTES) return
    const ns = randomBytes(NONCE_BYTES)
    await io.writePlain({ t: 'hello', n: b64(ns) })
    const ch = new SecureChannel(io, h.key, nc, ns, false)
    // Not proven yet to hold the key: a small message only.
    const who = await ch.read(MAX_PLAIN)
    const peer = who.dev
    const peerEpoch = who.epoch
    if (!peer || peerEpoch === undefined) return
    this.store.seen(peer, hostOf(socket), who.port ?? 0)
    await ch.write({
      t: 'who',
      dev: this.store.device,
      port: this.port,
      epoch: this.store.epoch(),
      cursor: this.store.cursor(peer.id, peerEpoch)
    })
    for (;;) {
      const m = await ch.read()
      // The household is the one this connection was opened for, at every message: left or
      // changed since, nothing more is taken in or given on it.
      if (this.store.household()?.id !== h.id) return
      if (m.t === 'pull') {
        const page = this.engine.since(m.since ?? 0)
        await ch.write({ t: 'records', records: page.records, next: page.next, more: page.full })
      } else if (m.t === 'push') {
        if (await this.engine.merge(m.records ?? [])) this.options.onMerged?.()
        if (m.next !== undefined) this.store.setCursor(peer.id, peerEpoch, m.next)
        await ch.write({ t: 'ok' })
      } else if (m.t === 'command') {
        const handler = this.options.onCommand
        const error = handler ? await handler(peer, m.body ?? '') : 'Non pris en charge'
        await ch.write(error === null ? { t: 'ok' } : { t: 'ok', error })
      } else if (m.t === 'bye') {
        return
      } else {
        await ch.write({ t: 'error', error: '?' })
      }
    }
  }

  private async hostPairing(io: FrameIo, x: string | undefined, host: string): Promise<void> {
    const p = this.pairing
    if (!p || p.done || this.now() >= p.expiresAt) {
      return io.writePlain({
        t: 'error',
        error: "Aucun ajout d'appareil en cours sur cet appareil"
      })
    }
    // Counted before the exchange: parallel connections can't get more than MAX_FAILURES tries.
    if (++p.attempts > MAX_FAILURES) {
      this.closePairing(p)
      return io.writePlain({ t: 'error', error: TOO_MANY })
    }
    const session = new PakeSession(p.code, false)
    const other = unb64(x)
    const keys = other && session.keys(other)
    if (!keys) return io.writePlain({ t: 'error', error: INVALID })
    await io.writePlain({ t: 'pair', x: b64(session.message) })
    const confirm = await io.readPlain()
    if (!constantEquals(unb64(confirm.c) ?? Buffer.alloc(0), keys.clientConfirm())) {
      const last = p.attempts >= MAX_FAILURES
      if (last) this.closePairing(p)
      return io.writePlain({ t: 'error', error: last ? TOO_MANY : 'Code incorrect' })
    }
    // Who joins, as it said under the pairing key (not the unauthenticated first message).
    let joiner: { dev: DeviceInfo; port: number } | null = null
    try {
      const box = unb64(confirm.box)
      const v =
        box &&
        (parseJson(gcmOpen(keys.enc, box).toString('utf8')) as {
          dev?: unknown
          port?: unknown
        } | null)
      if (
        v &&
        typeof v === 'object' &&
        typeof v.port === 'number' &&
        Number.isSafeInteger(v.port)
      ) {
        joiner = { dev: parseDevice(v.dev), port: v.port }
      }
    } catch {
      joiner = null
    }
    if (!joiner) return io.writePlain({ t: 'error', error: INVALID })
    // One device per code, even if two prove it at the same moment.
    if (p.done) return io.writePlain({ t: 'error', error: 'Code déjà utilisé' })
    // A code gives the household it was shown for. If this device is in another one by now,
    // nobody is taken into either.
    const mine = (): boolean => {
      const now = this.store.household()
      return !now || now.id === p.household.id
    }
    if (!mine()) return io.writePlain({ t: 'error', error: OTHER_HOUSEHOLD })
    p.done = true
    // Its data recorded before the other device asks for it (right after this answer). The
    // code stays this node's meanwhile, so that taking it off show is seen here.
    await this.engine.scan().catch(() => false)
    if (p.withdrawn) return io.writePlain({ t: 'error', error: 'Code déjà utilisé' })
    if (!mine()) return io.writePlain({ t: 'error', error: OTHER_HOUSEHOLD })
    if (this.pairing === p) this.pairing = null
    const invitation = { h: p.household.id, key: b64(p.household.key), dev: this.store.device }
    const box = gcmSeal(keys.enc, Buffer.from(JSON.stringify(invitation), 'utf8'))
    // In the household, with the new device known, before it gets the answer: it syncs at once.
    if (this.store.household()?.id !== p.household.id) this.store.join(p.household)
    this.store.seen(joiner.dev, host, joiner.port)
    this.options.onPaired?.(joiner.dev)
    await io.writePlain({ t: 'pair', c: b64(keys.serverConfirm()), box: b64(box) })
  }

  /**
   * Takes `p` off show and says so, once: the connections that arrive together after the
   * last try each get here, and only the one that takes it off signals it. A code shown
   * since (another [PairingHost]) is left alone.
   */
  private closePairing(p: PairingHost): void {
    if (this.pairing !== p) return
    this.pairing = null
    this.options.onPairingClosed?.()
  }

  /** Shows `code` for `ms`: a device typing it joins this one's household (made now if none). */
  startPairing(code: string, ms: number): PairingHost {
    const host = new PairingHost(code, this.store.household() ?? createHousehold(), this.now() + ms)
    this.pairing = host
    return host
  }

  // ------------------------------------------------------------------ client

  /** Joins the household of the device at `host` showing `code`. Returns that device. */
  async pair(host: string, port: number, code: string): Promise<DeviceInfo> {
    const socket = await this.connect(host, port)
    try {
      const io = new FrameIo(socket, TIMEOUT_MS)
      const session = new PakeSession(code, true)
      await io.writePlain({ t: 'pair', x: b64(session.message) })
      const reply = await io.readPlain()
      if (reply.error !== undefined) throw new PairError(knownRefusal(reply.error), false)
      const other = unb64(reply.x)
      const keys = other && session.keys(other)
      if (!keys) throw new PairError(INVALID, false)
      const me = gcmSeal(
        keys.enc,
        Buffer.from(JSON.stringify({ dev: this.store.device, port: this.port }), 'utf8')
      )
      await io.writePlain({ t: 'confirm', c: b64(keys.clientConfirm()), box: b64(me) })
      // From here the code was tried.
      // An answer that never comes counts as tried too (stricter than Android, which would
      // go on to another device announcing a code).
      let done: Msg
      try {
        done = await io.readPlain()
      } catch (e) {
        throw e instanceof PairError
          ? e
          : new PairError(e instanceof SyncError ? e.message : INVALID, true)
      }
      if (done.error !== undefined) throw new PairError(knownRefusal(done.error), true)
      if (!constantEquals(unb64(done.c) ?? Buffer.alloc(0), keys.serverConfirm()))
        throw new PairError('Code incorrect', true)
      let household: Household
      let dev: DeviceInfo
      try {
        const box = unb64(done.box) ?? Buffer.alloc(0)
        const inv = parseJson(gcmOpen(keys.enc, box).toString('utf8')) as {
          h?: unknown
          key?: unknown
          dev?: unknown
        }
        const key = typeof inv.key === 'string' ? unb64(inv.key) : null
        if (typeof inv.h !== 'string' || !key || key.length !== 32) throw new SyncError(INVALID)
        household = { id: inv.h, key }
        dev = parseDevice(inv.dev)
      } catch {
        throw new PairError(INVALID, true)
      }
      // What this device has is recorded before it is in the household: from then on a device
      // of the household may call, and what it sends is weighed against those records (the
      // later of two resume points wins; nothing is removed for being absent from them yet).
      await this.engine.scan().catch(() => false)
      // Never from one household into another: left first, knowingly.
      const now = this.store.household()
      if (now && now.id !== household.id) throw new PairError(OTHER_HOUSEHOLD, true)
      this.store.join(household)
      this.store.seen(dev, host, port)
      return dev
    } finally {
      socket.destroy()
    }
  }

  /** Both ways with the device at `host`: its new records here, then this device's there. */
  syncWith(host: string, port: number): Promise<DeviceInfo> {
    return this.session(host, port, async (ch, peer, peerEpoch, theirCursor) => {
      let since = this.store.cursor(peer.id, peerEpoch)
      let changed = false
      let more = true
      while (more) {
        await ch.write({ t: 'pull', since })
        const page = await ch.read()
        if (await this.engine.merge(page.records ?? [])) changed = true
        since = page.next ?? since
        this.store.setCursor(peer.id, peerEpoch, since)
        more = page.more === true
      }
      let mine = theirCursor
      for (;;) {
        const page = this.engine.since(mine)
        if (page.records.length === 0 && page.next === mine) break
        await ch.write({ t: 'push', records: page.records, next: page.next })
        if ((await ch.read()).t !== 'ok') throw new SyncError('Refusé')
        mine = page.next
        if (!page.full) break
      }
      if (changed) this.options.onMerged?.()
      return peer
    })
  }

  /** Sends a command (Sur la TV); throws with the other device's message if it refuses. */
  async send(host: string, port: number, body: string): Promise<void> {
    await this.session(host, port, async (ch) => {
      await ch.write({ t: 'command', body })
      const error = (await ch.read()).error
      if (error !== undefined) throw new SyncError(error)
    })
  }

  private async session<T>(
    host: string,
    port: number,
    block: (
      ch: SecureChannel,
      peer: DeviceInfo,
      peerEpoch: string,
      theirCursor: number
    ) => Promise<T>
  ): Promise<T> {
    const h = this.store.household()
    if (!h) throw new SyncError('Aucun appareil associé')
    const socket = await this.connect(host, port)
    try {
      const io = new FrameIo(socket, TIMEOUT_MS)
      const nc = randomBytes(NONCE_BYTES)
      await io.writePlain({ t: 'hello', h: householdTag(h.id), n: b64(nc) })
      const hello = await io.readPlain()
      if (hello.error !== undefined) throw new SyncError(knownRefusal(hello.error))
      const ns = unb64(hello.n)
      if (!ns || ns.length !== NONCE_BYTES) throw new SyncError(INVALID)
      const ch = new SecureChannel(io, h.key, nc, ns, true)
      await ch.write({
        t: 'who',
        dev: this.store.device,
        port: this.port,
        epoch: this.store.epoch()
      })
      const who = await ch.read(MAX_PLAIN)
      const peer = who.dev
      if (!peer) throw new SyncError(INVALID)
      this.store.seen(peer, host, port)
      const result = await block(ch, peer, who.epoch ?? '', who.cursor ?? 0)
      await ch.write({ t: 'bye' }).catch(() => undefined)
      return result
    } finally {
      socket.destroy()
    }
  }

  private connect(host: string, port: number): Promise<Socket> {
    if (isIP(host) === 0 || !isLanAddress(host, this.allowLoopback)) {
      return Promise.reject(new SyncError('Adresse hors du réseau local'))
    }
    return new Promise((resolve, reject) => {
      const socket = netConnect({ host, port })
      const timer = setTimeout(
        () => socket.destroy(new SyncError('Appareil injoignable')),
        CONNECT_MS
      )
      socket.once('connect', () => {
        clearTimeout(timer)
        socket.off('error', reject)
        resolve(socket)
      })
      socket.once('error', (e) => {
        clearTimeout(timer)
        reject(e)
      })
    })
  }
}
