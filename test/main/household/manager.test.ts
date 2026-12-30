/**
 * Two PCs' managers on one machine: real sockets on loopback, and a stand-in for the
 * network search (who announces what is passed along by hand).
 */
import { randomBytes } from 'crypto'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { connect, createServer, type Server, type Socket } from 'net'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { PakeSession, gcmSeal, householdTag, type PakeKeys } from '@main/household/crypto'
import type { Discovery, Found, LocalNetwork } from '@main/household/discovery'
import type { LocalValue, SyncSource } from '@main/household/engine'
import { HouseholdManager, type ManagerOptions } from '@main/household/manager'
import { createHousehold, type Household } from '@main/household/node'
import { MemoryRecordStore, SyncTypes, type SyncRecord } from '@main/household/records'
import { HouseholdState, type Sealer } from '@main/household/state'
import {
  FrameIo,
  NONCE_BYTES,
  PairError,
  SecureChannel,
  SyncError,
  b64,
  unb64,
  type Msg
} from '@main/household/wire'
import type { HouseholdStatus } from '@shared/types/household'
import { MapSource } from './helpers'

/** The real clock, for the tests that put the manager's timers under a false one. */
const realSetTimeout = setTimeout
const pause = (ms: number): Promise<void> => new Promise((r) => realSetTimeout(r, ms))

const sealer = (available = true): Sealer => ({
  available: () => available,
  seal: (plain) => Buffer.from(plain, 'utf8').toString('base64'),
  open: (sealed) => Buffer.from(sealed, 'base64').toString('utf8')
})

type Events = { onFound: (f: Found) => void; onLost: (name: string) => void }

/** The home network: what each device announces, given to those that search. */
class Network {
  readonly devices: FakeDiscovery[] = []

  tell(from: FakeDiscovery): void {
    for (const d of this.devices)
      if (d !== from && d.searching && from.ad) d.events.onFound(from.ad)
  }
}

class FakeDiscovery implements Discovery {
  ad: Found | null = null
  searching = false
  closed = false
  /** How many times an announcement was published. */
  advertised = 0

  constructor(
    private readonly net: Network,
    readonly events: Events
  ) {
    net.devices.push(this)
  }

  advertise(deviceId: string, port: number, tag: string, pairing: boolean): void {
    this.advertised++
    this.ad = { deviceId, port, tag, pairing, host: '127.0.0.1', name: `tv2026-${deviceId}` }
    this.net.tell(this)
  }
  unadvertise(): void {
    const name = this.ad?.name
    this.ad = null
    if (name) for (const d of this.net.devices) if (d !== this && d.searching) d.events.onLost(name)
  }
  startSearch(): void {
    if (this.searching) return
    this.searching = true
    this.refresh()
  }
  stopSearch(): void {
    this.searching = false
  }
  refresh(): void {
    if (!this.searching) return
    for (const d of this.net.devices) if (d !== this && d.ad) this.events.onFound(d.ad)
  }
  close(): void {
    this.closed = true
  }
}

class Pc {
  readonly state: HouseholdState
  readonly records = new MemoryRecordStore()
  readonly progress = new MapSource(SyncTypes.PROGRESS)
  readonly messages: string[] = []
  statuses: HouseholdStatus[] = []
  discovery!: FakeDiscovery
  readonly manager: HouseholdManager

  /** `extra`: the manager's options that a test sets itself (its state included). */
  constructor(net: Network, name: string, keychain = true, extra: Partial<ManagerOptions> = {}) {
    this.state = extra.state ?? new HouseholdState(null, sealer(keychain), name)
    this.manager = new HouseholdManager({
      records: this.records,
      sources: [this.progress],
      discovery: (events) => (this.discovery = new FakeDiscovery(net, events)),
      onChange: (s) => this.statuses.push(s),
      onMessage: (m) => this.messages.push(m),
      allowLoopback: true,
      port: 0,
      searchMs: 300,
      ...extra,
      state: this.state
    })
  }
}

const HOST = '127.0.0.1'
/** This machine's own network, where the PCs of these tests reach each other. */
const LOOPBACK: LocalNetwork[] = [{ address: HOST, netmask: '255.0.0.0' }]
/** A home network, and one that is not the household's. */
const HOME: LocalNetwork[] = [{ address: '192.168.1.7', netmask: '255.255.255.0' }]
const AWAY: LocalNetwork[] = [{ address: '10.0.0.5', netmask: '255.255.255.0' }]

const pcs: Pc[] = []
const sockets: Socket[] = []
const servers: Server[] = []
const dirs: string[] = []

function pc(net: Network, name: string, keychain = true, extra: Partial<ManagerOptions> = {}): Pc {
  const p = new Pc(net, name, keychain, extra)
  pcs.push(p)
  p.manager.start()
  return p
}

/**
 * A PC already in a household when the app opens, with one of its devices last heard from
 * at `peerHost` (null: none known). On this machine's own network unless `extra` says where.
 */
function memberPc(
  net: Network,
  name: string,
  extra: Partial<ManagerOptions> = {},
  peerHost: string | null = HOST
): Pc {
  const p = new Pc(net, name, true, { networks: () => LOOPBACK, ...extra })
  pcs.push(p)
  p.state.join(createHousehold())
  // Port unknown: nothing is called by these tests' managers on their own.
  if (peerHost !== null) p.state.seen({ id: 'phone', name: 'Téléphone' }, peerHost, 0)
  p.statuses = []
  p.manager.start()
  return p
}

afterEach(async () => {
  for (const p of pcs.splice(0)) await p.manager.stop()
  vi.useRealTimers()
  for (const s of sockets.splice(0)) s.destroy()
  for (const s of servers.splice(0)) s.close()
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})

async function until(what: () => boolean, label: string): Promise<void> {
  // Given up before the test's own five seconds, so that the failure says what was awaited.
  for (let i = 0; i < 160; i++) {
    if (what()) return
    await pause(25)
  }
  throw new Error(`never happened: ${label}`)
}

/** A source that counts what is asked of it, and can be held in the middle of it. */
class HeldSource implements SyncSource {
  readonly data = new Map<string, string>()
  snapshots = 0
  changes = 0
  /** While set, a reading or a change waits for it. */
  hold: Promise<void> | null = null

  constructor(readonly type: string) {}

  async snapshot(): Promise<Map<string, LocalValue>> {
    this.snapshots++
    await this.hold
    return new Map([...this.data].map(([k, value]) => [k, { value }]))
  }

  async apply(key: string, value: string | null): Promise<boolean> {
    this.changes++
    await this.hold
    if (value === null) this.data.delete(key)
    else this.data.set(key, value)
    return true
  }
}

/** Something to wait for, and what ends the wait. */
function gate(): { held: Promise<void>; release: () => void } {
  let release: () => void = () => undefined
  const held = new Promise<void>((r) => (release = r))
  return { held, release }
}

/** A device on the network that is not one of these PCs: only what it announces. */
function standIn(net: Network, ad: Found): FakeDiscovery {
  const d = new FakeDiscovery(net, { onFound: () => undefined, onLost: () => undefined })
  d.ad = ad
  return d
}

/** A device announcing a code at `host`. */
function showing(i: number, host: string): Found {
  return { deviceId: `d${i}`, tag: '', pairing: true, host, port: 47820 + i, name: `tv2026-d${i}` }
}

interface Call {
  socket: Socket
  io: FrameIo
  closed: Promise<void>
}

/** A caller that is not a manager: frames written and read by hand. */
async function dial(port: number): Promise<Call> {
  const socket = connect({ host: HOST, port })
  sockets.push(socket)
  const closed = new Promise<void>((r) => socket.once('close', () => r()))
  const io = new FrameIo(socket, 5_000)
  await new Promise<void>((r) => socket.once('connect', () => r()))
  return { socket, io, closed }
}

/** A device that typed `code`: its first message sent and answered, its proof not yet given. */
async function offer(port: number, code: string): Promise<Call & { keys: PakeKeys }> {
  const call = await dial(port)
  const session = new PakeSession(code, true)
  await call.io.writePlain({ t: 'pair', x: b64(session.message) })
  const reply = await call.io.readPlain()
  return { ...call, keys: session.keys(unb64(reply.x)!)! }
}

/** The proof of the code, with who joins. */
function proof(keys: PakeKeys, id: string, name: string): Msg {
  const me = Buffer.from(JSON.stringify({ dev: { id, name }, port: 0 }), 'utf8')
  return { t: 'confirm', c: b64(keys.clientConfirm()), box: b64(gcmSeal(keys.enc, me)) }
}

/**
 * A device of household `h` that is not a manager, its session open and kept: both sides
 * said who they are. `answered`: the bytes it had received by then.
 */
async function session(
  port: number,
  h: Household,
  id: string
): Promise<Call & { ch: SecureChannel; answered: number }> {
  const call = await dial(port)
  const nc = randomBytes(NONCE_BYTES)
  await call.io.writePlain({ t: 'hello', h: householdTag(h.id), n: b64(nc) })
  const hello = await call.io.readPlain()
  const ch = new SecureChannel(call.io, h.key, nc, unb64(hello.n)!, true)
  await ch.write({ t: 'who', dev: { id, name: id }, port: 0, epoch: `e-${id}` })
  expect((await ch.read()).t).toBe('who')
  return { ...call, ch, answered: call.socket.bytesRead }
}

/** True when the other end closes `call` within `ms`. */
function gone(call: Call, ms = 1_000): Promise<boolean> {
  return Promise.race([call.closed.then(() => true), pause(ms).then(() => false)])
}

/** True when nothing listens on `port` any more. */
function refusedAt(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const s = connect({ host: HOST, port })
    s.once('connect', () => {
      s.destroy()
      resolve(false)
    })
    s.once('error', () => resolve(true))
  })
}

/** A device that is not a manager: `answer` speaks to each caller, which is then let go. */
async function fakeHost(answer: (io: FrameIo) => Promise<void>): Promise<number> {
  const server = createServer((s) => {
    sockets.push(s)
    void answer(new FrameIo(s, 5_000))
      .catch(() => undefined)
      .finally(() => s.end())
  })
  servers.push(server)
  await new Promise<void>((r) => server.listen(0, HOST, () => r()))
  return (server.address() as { port: number }).port
}

/** A removal of `key` made on another device, later than anything held here. */
function removal(key: string): SyncRecord {
  return {
    type: SyncTypes.PROGRESS,
    key,
    value: null,
    updatedAt: Date.now() + 60_000,
    origin: 'phone'
  }
}

/** On the network as a household member: listening, announced, searching. */
function on(p: Pc): boolean {
  return p.manager.node.port > 0 && p.discovery.ad !== null && p.discovery.searching
}

async function refusal(p: Promise<unknown>): Promise<Error> {
  try {
    await p
  } catch (e) {
    return e as Error
  }
  throw new Error('expected a refusal')
}

/** Two PCs of one household. */
async function household(net: Network): Promise<[Pc, Pc]> {
  const a = pc(net, 'Bureau')
  const b = pc(net, 'Portable')
  const shown = a.manager.startPairing()
  await until(() => a.discovery.ad?.pairing === true, 'the code is announced')
  expect(await b.manager.join(shown.code)).toBe('Bureau')
  return [a, b]
}

describe('household manager', () => {
  it('stays off the network until the person asks', async () => {
    const net = new Network()
    const a = pc(net, 'Bureau')
    await new Promise((r) => setTimeout(r, 50))
    expect(a.manager.node.port, 'no server').toBe(0)
    expect(a.discovery.ad).toBeNull()
    expect(a.discovery.searching).toBe(false)
    expect(a.manager.status()).toEqual({
      available: true,
      discovery: true,
      member: false,
      away: false,
      unshared: [],
      blocked: [],
      providersDamaged: false,
      withheld: false,
      deviceName: 'Bureau',
      peers: [],
      pairing: null,
      lastSync: null
    })
  })

  it('shows a code, lets another PC join with it, and keeps the two in step', async () => {
    const net = new Network()
    const a = pc(net, 'Bureau')
    const b = pc(net, 'Portable')
    a.progress.data.set('M|acc|1', 'film du bureau')
    b.progress.data.set('M|acc|2', 'film du portable')

    const shown = a.manager.startPairing()
    expect(shown.code).toMatch(/^\d{6}$/)
    expect(a.manager.status().pairing).toEqual(shown)
    await until(() => a.discovery.ad?.pairing === true, 'the code is announced')
    expect(a.discovery.ad?.tag, 'no household yet').toBe('')
    expect(a.manager.status().member).toBe(false)

    expect(await b.manager.join(shown.code)).toBe('Bureau')
    expect(a.messages).toEqual(['Portable ajouté'])
    expect(a.manager.status().pairing, 'the code is used up').toBeNull()
    expect(a.manager.status().member).toBe(true)
    expect(b.manager.status().member).toBe(true)
    await until(() => a.discovery.ad?.pairing === false, 'announced without a code')
    expect(a.discovery.ad?.tag).toMatch(/^[0-9a-f]{16}$/)
    expect(b.discovery.ad?.tag).toBe(a.discovery.ad?.tag)

    // First meeting: each ends with what both had.
    await until(
      () => a.progress.data.size === 2 && b.progress.data.size === 2,
      'the union on both sides'
    )
    expect(a.progress.data.get('M|acc|2')).toBe('film du portable')
    expect(b.progress.data.get('M|acc|1')).toBe('film du bureau')
    await until(
      () => b.manager.status().peers.some((p) => p.online),
      'the other one is shown as answering'
    )
    expect(b.manager.status().peers.map((p) => p.name)).toEqual(['Bureau'])
    expect(a.manager.status().peers.map((p) => p.name)).toEqual(['Portable'])
    expect(b.manager.status().lastSync).not.toBeNull()
    expect(b.statuses.length, 'the screen was told').toBeGreaterThan(0)

    // A change, then a removal, on one PC reach the other without being asked for.
    b.progress.data.set('M|acc|3', 'plus tard')
    b.manager.requestScan()
    await until(() => a.progress.data.get('M|acc|3') === 'plus tard', 'the change arrives')
    a.progress.data.delete('M|acc|1')
    a.manager.requestScan()
    await until(() => !b.progress.data.has('M|acc|1'), 'the removal arrives')
    expect(b.progress.data.size).toBe(2)
  })

  it('refuses a wrong code, and goes quiet again', async () => {
    const net = new Network()
    const a = pc(net, 'Bureau')
    const b = pc(net, 'Portable')
    const shown = a.manager.startPairing()
    await until(() => a.discovery.ad?.pairing === true, 'the code is announced')
    const e = await refusal(b.manager.join(shown.code === '000000' ? '111111' : '000000'))
    expect(e).toBeInstanceOf(PairError)
    expect((e as PairError).guessed, 'checked by the other device').toBe(true)
    expect(e.message).toBe('Code incorrect')
    expect(b.manager.status().member).toBe(false)
    await until(() => !b.discovery.searching, 'the search stops')
    expect(b.discovery.ad).toBeNull()
    expect(a.manager.status().pairing, 'the code is still on show').not.toBeNull()
  })

  it('says so when no device shows a code', async () => {
    const net = new Network()
    const b = pc(net, 'Portable')
    const e = await refusal(b.manager.join('123456'))
    expect(e).toBeInstanceOf(SyncError)
    expect(e.message).toContain('Aucun appareil trouvé')
    expect(b.manager.status().member).toBe(false)
  })

  it('takes the code off show when asked, and when a wrong one is typed too often', async () => {
    const net = new Network()
    const a = pc(net, 'Bureau')
    a.manager.startPairing()
    await until(() => a.discovery.ad?.pairing === true, 'the code is announced')
    a.manager.cancelPairing()
    expect(a.manager.status().pairing).toBeNull()
    await until(() => a.discovery.ad === null, 'no longer announced')
    expect(a.manager.node.pairing).toBeNull()

    a.manager.startPairing()
    await until(() => a.discovery.ad?.pairing === true, 'announced again')
    const b = pc(net, 'Portable')
    let last: Error | null = null
    for (let i = 0; i < 5; i++) last = await refusal(b.manager.join(`99999${i}`))
    // The fifth answer still reaches the other device, though the server stops right after.
    expect(last?.message).toBe("Code incorrect. Trop d'essais : demandez un nouveau code.")
    expect(a.manager.status().pairing).toBeNull()
    expect(a.messages).toEqual(["Trop d'essais : demandez un nouveau code"])
  })

  it('leaves the household keeping its own data, and forgets a device when asked', async () => {
    const net = new Network()
    const [a, b] = await household(net)
    b.progress.data.set('M|acc|9', 'à moi')
    b.manager.requestScan()
    await until(() => a.progress.data.has('M|acc|9'), 'in step')
    await b.manager.leave()
    expect(b.manager.status().member).toBe(false)
    expect(b.manager.status().peers).toEqual([])
    expect(b.progress.data.get('M|acc|9'), 'its data stays').toBe('à moi')
    expect(b.records.since(0, 10), 'nothing held of the household').toEqual([])
    expect(b.discovery.ad).toBeNull()
    expect(a.progress.data.get('M|acc|9'), 'the others forget nothing').toBe('à moi')

    a.manager.forget(b.state.device.id)
    expect(a.manager.status().peers).toEqual([])
    expect(a.manager.status().member).toBe(true)
  })

  it('does not join a second household from inside one', async () => {
    const net = new Network()
    const [a, b] = await household(net)
    const c = pc(net, 'Salon')
    const shown = c.manager.startPairing()
    await until(() => c.discovery.ad?.pairing === true, 'the code is announced')
    const e = await refusal(b.manager.join(shown.code))
    expect(e.message).toContain('Quittez d')
    expect(b.manager.status().peers.map((p) => p.name)).toEqual(['Bureau'])
    expect(a.manager.status().member).toBe(true)
  })

  it('does not spend a try of the other device on a code that is not six digits', async () => {
    const net = new Network()
    const a = pc(net, 'Bureau')
    const b = pc(net, 'Portable')
    const shown = a.manager.startPairing()
    await until(() => a.discovery.ad?.pairing === true, 'the code is announced')
    for (const bad of ['12345', '1234567', '12a456', '']) {
      const e = await refusal(b.manager.join(bad))
      expect(e).toBeInstanceOf(PairError)
      expect((e as PairError).guessed, 'never sent').toBe(false)
    }
    // More refusals than the other device allows wrong codes, and its code still works.
    for (let i = 0; i < 4; i++) await refusal(b.manager.join('12345'))
    expect(await b.manager.join(` ${shown.code} `)).toBe('Bureau')
  })

  it('takes its own code off show when it joins another household', async () => {
    const net = new Network()
    const a = pc(net, 'Bureau')
    const b = pc(net, 'Portable')
    b.manager.startPairing()
    const shown = a.manager.startPairing()
    await until(() => a.discovery.ad?.pairing === true, 'the code is announced')
    expect(await b.manager.join(shown.code)).toBe('Bureau')
    expect(b.manager.status().pairing, 'no way into a second household').toBeNull()
    expect(b.manager.node.pairing).toBeNull()
    await until(() => b.discovery.ad?.pairing === false, 'no longer announced with a code')
  })

  it('holds nothing of a former household when it starts out of one', async () => {
    const net = new Network()
    const a = new Pc(net, 'Bureau')
    pcs.push(a)
    // Left by a run whose household key could no longer be opened.
    a.records.put(
      { type: SyncTypes.PROGRESS, key: 'M|acc|1', value: 'vu ailleurs', updatedAt: 1, origin: 'x' },
      false
    )
    a.state.setCursor('box', 'e1', 42)
    a.manager.start()
    expect(a.records.since(0, 10)).toEqual([])
    expect(a.state.cursor('box', 'e1')).toBe(0)
  })

  it('never turns what a former household left behind into removals in the next one', async () => {
    const net = new Network()
    const a = pc(net, 'Bureau')
    const b = pc(net, 'Portable')
    const stale = (key: string) =>
      ({ type: SyncTypes.PROGRESS, key, value: 'ancien', updatedAt: 1, origin: 'x' }) as const
    // Written after the start (an exchange that ended once the household was left): held,
    // and no longer on either PC.
    a.records.put(stale('M|acc|1'), false)
    b.records.put(stale('M|acc|2'), false)
    b.progress.data.set('M|acc|1', 'encore là sur le portable')
    a.progress.data.set('M|acc|2', 'encore là sur le bureau')

    const shown = a.manager.startPairing()
    expect(a.records.since(0, 10), 'cleared before a household is made').toEqual([])
    await until(() => a.discovery.ad?.pairing === true, 'the code is announced')
    await b.manager.join(shown.code)
    await until(
      () => a.progress.data.size === 2 && b.progress.data.size === 2,
      'the union on both sides'
    )
    await a.manager.syncNow()
    await b.manager.syncNow()
    expect(a.progress.data.get('M|acc|2')).toBe('encore là sur le bureau')
    expect(b.progress.data.get('M|acc|1')).toBe('encore là sur le portable')
    expect(
      [...a.records.since(0, 10), ...b.records.since(0, 10)].filter((r) => r.value === null),
      'no removal travelled'
    ).toEqual([])
  })

  it('enters no household while what it holds of a former one cannot be cleared', async () => {
    const net = new Network()
    const a = pc(net, 'Bureau')
    const b = pc(net, 'Portable')
    b.records.clear = () => {
      throw new Error('disk')
    }
    expect(() => b.manager.startPairing()).toThrow(SyncError)
    expect(b.manager.status().pairing).toBeNull()
    const shown = a.manager.startPairing()
    await until(() => a.discovery.ad?.pairing === true, 'the code is announced')
    const e = await refusal(b.manager.join(shown.code))
    expect(e.message).toContain('Impossible de préparer')
    expect(b.manager.status().member).toBe(false)
    expect(a.manager.status().pairing, 'the code was not spent').not.toBeNull()
  })

  it('leaves the household alone when the keychain is only unavailable at this run', async () => {
    const net = new Network()
    const dir = mkdtempSync(join(tmpdir(), 'household-manager-'))
    try {
      const path = join(dir, 'household.json')
      const before = new HouseholdState(path, sealer(), 'Bureau')
      before.join({ id: 'h1', key: Buffer.alloc(32, 7) })
      const written = readFileSync(path, 'utf8')

      const records = new MemoryRecordStore()
      records.put(
        { type: SyncTypes.PROGRESS, key: 'M|acc|1', value: 'tenu', updatedAt: 1, origin: 'x' },
        false
      )
      let discovery!: FakeDiscovery
      // A keychain that comes back during the run (unlocked after the app opened).
      let unlocked = false
      const late: Sealer = { ...sealer(), available: () => unlocked }
      const manager = new HouseholdManager({
        state: new HouseholdState(path, late, 'Bureau'),
        records,
        sources: [],
        discovery: (events) => (discovery = new FakeDiscovery(net, events)),
        allowLoopback: true,
        port: 0
      })
      manager.start()
      await new Promise((r) => setTimeout(r, 50))
      expect(manager.status()).toMatchObject({ available: false, member: false })
      expect(discovery.ad).toBeNull()
      expect(records.since(0, 10).length, 'what it holds stays').toBe(1)
      // Even then no second household is written over the one in the file.
      unlocked = true
      expect(() => manager.startPairing()).toThrow('Relancez')
      expect((await refusal(manager.join('123456'))).message).toContain('Relancez')
      expect(manager.status().pairing).toBeNull()
      expect(records.since(0, 10).length).toBe(1)
      await manager.stop()
      expect(readFileSync(path, 'utf8')).toBe(written)
      expect(new HouseholdState(path, sealer(), 'Bureau').household()?.id).toBe('h1')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('needs the system keychain to show a code or to join', async () => {
    const net = new Network()
    const a = pc(net, 'Bureau', false)
    expect(a.manager.status().available).toBe(false)
    expect(() => a.manager.startPairing()).toThrow('chiffrement du système')
    expect((await refusal(a.manager.join('123456'))).message).toContain('chiffrement du système')
    expect(a.discovery.ad).toBeNull()
  })

  // ------------------------------------------------------------------ leaving

  it('gives and takes nothing more on a connection opened before it left, in the next household either', async () => {
    const net = new Network()
    const a = memberPc(net, 'Bureau')
    a.progress.data.set('M|acc|1', 'film')
    await a.manager.syncNow()
    await until(() => on(a), 'on the network')
    const first = a.state.household()!
    const port = a.manager.node.port
    // A device of the household opens two sessions and keeps them.
    const pusher = await session(port, first, 'phone')
    const puller = await session(port, first, 'phone')
    await puller.ch.write({ t: 'pull', since: 0 })
    expect((await puller.ch.read()).records?.map((r) => r.key)).toEqual(['M|acc|1'])
    const given = puller.socket.bytesRead

    const push = async (): Promise<Error> => {
      await pusher.ch
        .write({ t: 'push', records: [removal('M|acc|1')], next: 9 })
        .catch(() => undefined)
      return refusal(pusher.ch.read())
    }
    const pull = async (): Promise<Error> => {
      await puller.ch.write({ t: 'pull', since: 0 }).catch(() => undefined)
      return refusal(puller.ch.read())
    }

    await a.manager.leave()
    expect(await gone(pusher), 'cut when it leaves').toBe(true)
    expect(await gone(puller), 'cut when it leaves').toBe(true)
    expect(await push(), 'no ok').toBeInstanceOf(Error)
    expect(await pull(), 'no records').toBeInstanceOf(Error)
    expect(pusher.socket.bytesRead).toBe(pusher.answered)
    expect(puller.socket.bytesRead).toBe(given)
    expect(a.progress.data.get('M|acc|1'), 'the removal is not applied').toBe('film')
    expect(a.records.since(0, 10)).toEqual([])

    // In another household: the old connections still get nothing.
    const b = pc(net, 'Portable')
    const shown = a.manager.startPairing()
    await until(() => a.discovery.ad?.pairing === true, 'the code is announced')
    await b.manager.join(shown.code)
    expect(a.state.household()).not.toBeNull()
    expect(a.state.household()?.id).not.toBe(first.id)
    expect(await push()).toBeInstanceOf(Error)
    expect(await pull()).toBeInstanceOf(Error)
    expect(pusher.socket.bytesRead).toBe(pusher.answered)
    expect(puller.socket.bytesRead).toBe(given)
    await until(() => b.progress.data.get('M|acc|1') === 'film', 'kept, and given to the new one')
    expect(a.progress.data.get('M|acc|1')).toBe('film')
    expect(
      [...a.records.since(0, 10), ...b.records.since(0, 10)].filter((r) => r.value === null),
      'no removal travelled'
    ).toEqual([])
  })

  it('leaves only once what a device was sending is ended, so that nothing is held afterwards', async () => {
    const net = new Network()
    const slow = new HeldSource(SyncTypes.PROGRESS)
    const a = memberPc(net, 'Bureau', { sources: [slow] })
    slow.data.set('M|acc|1', 'film')
    await a.manager.syncNow()
    await until(() => on(a), 'on the network')
    const call = await session(a.manager.node.port, a.state.household()!, 'phone')
    // A change from the device, held in the middle of being applied.
    const applying = gate()
    slow.hold = applying.held
    await call.ch.write({ t: 'push', records: [removal('M|acc|1')], next: 1 })
    await until(() => slow.changes > 0, 'the change is being applied')

    let left = false
    const leaving = a.manager.leave().then(() => (left = true))
    expect(await gone(call), 'cut at once').toBe(true)
    await pause(60)
    expect(left, 'waits for what was begun').toBe(false)
    expect(a.manager.status().member, 'still in the household meanwhile').toBe(true)
    applying.release()
    await leaving
    expect(a.manager.status().member).toBe(false)
    expect(a.records.since(0, 10), 'nothing written once the records are cleared').toEqual([])
  })

  it('goes off the network and says so when leaving cannot be written, then writes it at its next check', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    const net = new Network()
    const dir = mkdtempSync(join(tmpdir(), 'household-manager-'))
    dirs.push(dir)
    const path = join(dir, 'household.json')
    const stored = (): { householdEnc: string | null; cursors: Record<string, number> } =>
      JSON.parse(readFileSync(path, 'utf8')) as ReturnType<typeof stored>
    const a = memberPc(net, 'Bureau', { state: new HouseholdState(path, sealer(), 'Bureau') })
    await until(() => on(a), 'on the network')
    const port = a.manager.node.port

    // Nothing can be written where the file is first written whole.
    mkdirSync(`${path}.tmp`)
    a.statuses = []
    const e = await refusal(a.manager.leave())
    expect(e).toBeInstanceOf(SyncError)
    expect(e.message).toMatch(/^Cet ordinateur a quitté la maison/)
    expect(a.discovery.ad, 'announcement withdrawn').toBeNull()
    expect(a.discovery.searching, 'search stopped').toBe(false)
    expect(await refusedAt(port), 'server stopped').toBe(true)
    expect(a.statuses.length, 'the screen is told').toBeGreaterThan(0)
    expect(a.statuses[a.statuses.length - 1]).toMatchObject({ member: false, peers: [] })
    expect(a.manager.status().member).toBe(false)
    expect(stored().householdEnc, 'the file still says otherwise').not.toBeNull()

    // The disk takes it again: written at the five-minute check, without being asked.
    rmSync(`${path}.tmp`, { recursive: true })
    vi.advanceTimersByTime(5 * 60_000)
    expect(stored().householdEnc).toBeNull()
    expect(new HouseholdState(path, sealer(), 'Bureau').household()).toBeNull()

    // And what a failed write leaves when the app closes is written then.
    mkdirSync(`${path}.tmp`)
    expect(() => a.state.setCursor('box', 'e1', 42)).toThrow()
    rmSync(`${path}.tmp`, { recursive: true })
    expect(stored().cursors).toEqual({})
    await a.manager.stop()
    expect(stored().cursors).toEqual({ 'box/e1': 42 })
  })

  // ------------------------------------------------------------------ codes

  it('makes a code taken off show useless to an exchange already begun on it', async () => {
    const net = new Network()
    // In a household, so that it stays on the network once the code is withdrawn.
    const a = memberPc(net, 'Bureau')
    const shown = a.manager.startPairing()
    await until(() => a.discovery.ad?.pairing === true, 'the code is announced')
    const call = await offer(a.manager.node.port, shown.code)
    a.manager.cancelPairing()
    await call.io.writePlain(proof(call.keys, 'tablet', 'Tablette'))
    expect(await call.io.readPlain()).toEqual({ t: 'error', error: 'Code déjà utilisé' })
    expect(a.messages).toEqual([])
    expect(a.manager.status().peers.map((p) => p.id)).toEqual(['phone'])

    // The same for a code replaced by a new one, in no household: none is made of the old one.
    const c = pc(net, 'Salon')
    const old = c.manager.startPairing()
    await until(() => c.discovery.ad?.pairing === true, 'the code is announced')
    const early = await offer(c.manager.node.port, old.code)
    const next = c.manager.startPairing()
    await early.io.writePlain(proof(early.keys, 'tablet', 'Tablette'))
    expect(await early.io.readPlain()).toEqual({ t: 'error', error: 'Code déjà utilisé' })
    expect(c.manager.status().member).toBe(false)
    expect(c.manager.status().pairing).toEqual(next)
    expect(c.messages).toEqual([])
  })

  it('takes the code off show after five minutes, and is quiet again when in no household', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const net = new Network()
    const a = pc(net, 'Bureau')
    a.manager.startPairing()
    await until(() => a.discovery.ad?.pairing === true, 'the code is announced')
    const port = a.manager.node.port
    await vi.advanceTimersByTimeAsync(5 * 60_000 - 1_000)
    expect(a.manager.status().pairing, 'not before').not.toBeNull()
    expect(a.manager.node.pairing).not.toBeNull()
    a.statuses = []
    await vi.advanceTimersByTimeAsync(1_000)
    expect(a.manager.status().pairing).toBeNull()
    expect(a.manager.node.pairing).toBeNull()
    expect(a.statuses[a.statuses.length - 1]?.pairing, 'the screen is told').toBeNull()
    await until(() => a.discovery.ad === null, 'no longer announced')
    expect(a.discovery.searching).toBe(false)
    expect(await refusedAt(port), 'no longer listening').toBe(true)
  })

  it('takes the code off show when it leaves the household', async () => {
    const net = new Network()
    const a = memberPc(net, 'Bureau')
    a.manager.startPairing()
    const host = a.manager.node.pairing!
    await until(() => a.discovery.ad?.pairing === true, 'the code is announced')
    const port = a.manager.node.port
    await a.manager.leave()
    expect(a.manager.status().pairing).toBeNull()
    expect(a.manager.node.pairing).toBeNull()
    expect(host.done, 'of no use to an exchange begun on it').toBe(true)
    expect(a.discovery.ad).toBeNull()
    expect(a.discovery.searching).toBe(false)
    expect(await refusedAt(port)).toBe(true)
  })

  // ------------------------------------------------------------------ joining

  it('refuses to show a code, to join again or to leave while it is joining', async () => {
    const net = new Network()
    const b = pc(net, 'Portable', true, { searchMs: 500 })
    const joining = refusal(b.manager.join('123456'))
    const busy = /^Une association est en cours/
    expect(() => b.manager.startPairing()).toThrow(SyncError)
    expect(() => b.manager.startPairing()).toThrow(busy)
    const again = await refusal(b.manager.join('654321'))
    expect(again).toBeInstanceOf(SyncError)
    expect(again.message).toMatch(busy)
    const leaving = await refusal(b.manager.leave())
    expect(leaving).toBeInstanceOf(SyncError)
    expect(leaving.message).toMatch(busy)
    expect(b.manager.status().pairing).toBeNull()
    // While it joins it listens and searches, and announces nothing.
    await until(() => b.manager.node.port > 0 && b.discovery.searching, 'on the network to join')
    const port = b.manager.node.port
    expect(await refusedAt(port)).toBe(false)
    expect(b.discovery.advertised).toBe(0)

    expect((await joining).message).toContain('Aucun appareil trouvé')
    await until(() => !b.discovery.searching, 'quiet again')
    expect(await refusedAt(port)).toBe(true)
    // Free again once the join is over.
    expect(b.manager.startPairing().code).toMatch(/^\d{6}$/)
  })

  it('ends what was begun on its own code before joining, and takes in nobody on a code since withdrawn', async () => {
    const net = new Network()
    const slow = new HeldSource(SyncTypes.PROGRESS)
    const a = pc(net, 'Bureau', true, { sources: [slow] })
    const shown = a.manager.startPairing()
    await until(() => a.discovery.ad?.pairing === true, 'the code is announced')
    // A device proves the code; this PC's data is being read for it when the person joins.
    const call = await offer(a.manager.node.port, shown.code)
    const reading = gate()
    slow.hold = reading.held
    await call.io.writePlain(proof(call.keys, 'phone', 'Téléphone'))
    await until(() => slow.snapshots > 0, 'its data is being read for the new device')

    const pair = vi.spyOn(a.manager.node, 'pair')
    let ended = false
    let cut = false
    void call.closed.then(() => (cut = true))
    const joining = refusal(a.manager.join('123456')).finally(() => (ended = true))
    await pause(60)
    expect(a.manager.status().pairing, 'its own code is off show').toBeNull()
    expect(cut, 'the device mid-way is cut at once, not left to finish').toBe(true)
    expect(ended, 'waits for what was begun on the code').toBe(false)
    reading.release()
    const e = await joining
    // The device was mid-way on a code since withdrawn: it is not taken in, so this PC is in
    // no household of one with a device that never got the key. The join then goes its way.
    expect(e).toBeInstanceOf(SyncError)
    expect(e.message).toMatch(/^Aucun appareil trouvé/)
    expect(pair, 'no device was asked').not.toHaveBeenCalled()
    expect(a.manager.status().member).toBe(false)
    expect(a.manager.status().peers).toEqual([])
    const answer = await call.io.readPlain().catch(() => null)
    expect(answer?.box, 'and it was given no key').toBeUndefined()
  })

  it('cuts too a connection taken while it was waiting for another one to end', async () => {
    const net = new Network()
    const slow = new HeldSource(SyncTypes.PROGRESS)
    const a = pc(net, 'Bureau', true, { sources: [slow] })
    const shown = a.manager.startPairing()
    await until(() => a.discovery.ad?.pairing === true, 'the code is announced')
    const call = await offer(a.manager.node.port, shown.code)
    const reading = gate()
    slow.hold = reading.held
    await call.io.writePlain(proof(call.keys, 'phone', 'Téléphone'))
    await until(() => slow.snapshots > 0, 'the first connection is in the middle of its work')

    let done = false
    const cutting = a.manager.node.cut().then(() => (done = true))
    // Another device connects while the first one's work is still ending.
    const late = await dial(a.manager.node.port)
    let lateClosed = false
    void late.closed.then(() => (lateClosed = true))
    await pause(40)
    expect(done, 'waits for the first').toBe(false)
    expect(lateClosed).toBe(false)
    reading.release()
    await cutting
    await Promise.race([late.closed, pause(500)])
    expect(lateClosed, 'none is left open when it returns').toBe(true)
  })

  it('tries again what could not be applied, when the app opens and at each check', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    const net = new Network()
    const source = new HeldSource(SyncTypes.PROGRESS)
    let refuse = true
    const apply = source.apply.bind(source)
    source.apply = async (k, v) => (refuse ? false : apply(k, v))
    const waiting = (key: string): SyncRecord => ({
      type: SyncTypes.PROGRESS,
      key,
      value: '50 min',
      updatedAt: 9000,
      origin: 'phone'
    })
    // Something waits from an earlier run.
    const a = new Pc(net, 'Bureau', true, { networks: () => LOOPBACK, sources: [source] })
    pcs.push(a)
    a.state.join(createHousehold())
    await a.manager.engine.merge([waiting('before')])
    expect(source.data.has('before')).toBe(false)
    refuse = false
    a.manager.start()
    await until(() => source.data.get('before') === '50 min', 'applied when the app opens')

    refuse = true
    await a.manager.engine.merge([waiting('during')])
    refuse = false
    await pause(50)
    expect(source.data.has('during'), 'not before the check').toBe(false)
    vi.advanceTimersByTime(5 * 60_000)
    await until(() => source.data.get('during') === '50 min', 'applied at the check')
  })

  it('tries a code on three addresses at most, each once', async () => {
    const net = new Network()
    const b = pc(net, 'Portable')
    const tried: string[] = []
    vi.spyOn(b.manager.node, 'pair').mockImplementation((host) => {
      tried.push(host)
      return Promise.reject(new SyncError('Appareil injoignable'))
    })
    // One device announcing itself twice, then three others.
    const hosts = ['192.168.1.11', '192.168.1.11', '192.168.1.12', '192.168.1.13', '192.168.1.14']
    for (const [i, host] of hosts.entries()) standIn(net, showing(i, host))
    const e = await refusal(b.manager.join('123456'))
    expect(tried).toEqual(['192.168.1.11', '192.168.1.12', '192.168.1.13'])
    expect(e).toBeInstanceOf(SyncError)
    expect(e.message).toBe('Appareil injoignable')
    expect(b.manager.status().member).toBe(false)
  })

  it('does not try on another device a code that one device checked and refused', async () => {
    const net = new Network()
    const b = pc(net, 'Portable')
    const tried: string[] = []
    const wrong = new PairError('Code incorrect', true)
    vi.spyOn(b.manager.node, 'pair').mockImplementation((host) => {
      tried.push(host)
      return Promise.reject(wrong)
    })
    for (const [i, host] of ['192.168.1.11', '192.168.1.12', '192.168.1.13'].entries())
      standIn(net, showing(i, host))
    expect(await refusal(b.manager.join('123456'))).toBe(wrong)
    expect(tried).toEqual(['192.168.1.11'])
  })

  it('remembers eight devices showing a code at most', async () => {
    const net = new Network()
    const b = pc(net, 'Portable')
    // Once the quiet of its start is over (it forgets what it had seen).
    await pause(30)
    const tried: string[] = []
    vi.spyOn(b.manager.node, 'pair').mockImplementation((host) => {
      tried.push(host)
      return Promise.reject(new SyncError('Appareil injoignable'))
    })
    for (let i = 0; i < 10; i++) b.discovery.events.onFound(showing(i, `192.168.1.${20 + i}`))
    // The first seven go: of those remembered only the eighth is left.
    for (let i = 0; i < 7; i++) b.discovery.events.onLost(`tv2026-d${i}`)
    await refusal(b.manager.join('123456'))
    expect(tried, 'the ninth and tenth were never kept').toEqual(['192.168.1.27'])
  })

  // ------------------------------------------------------------------ what is shown

  it('shows the person no text chosen by a device on the network, and only a short name of it', async () => {
    const net = new Network()
    const foreign = 'Mise à jour requise : ouvrez http://example.invalid'
    // A device announcing a code, that answers with a text of its own.
    const port = await fakeHost(async (io) => {
      await io.readPlain()
      await io.writePlain({ t: 'error', error: foreign })
    })
    standIn(net, { ...showing(0, HOST), port })
    const b = pc(net, 'Portable')
    const e = await refusal(b.manager.join('123456'))
    expect(e.message).toBe("Refusé par l'autre appareil")
    expect(b.manager.status().member).toBe(false)

    // A device that joins with a long name on several lines.
    const a = pc(net, 'Bureau')
    const shown = a.manager.startPairing()
    await until(() => a.discovery.ad?.pairing === true, 'the code is announced')
    const call = await offer(a.manager.node.port, shown.code)
    await call.io.writePlain(proof(call.keys, 'tv', `  Télé\n\ndu   salon ${'x'.repeat(60)}`))
    expect((await call.io.readPlain()).t).toBe('pair')
    expect(a.messages).toEqual([`Télé du salon ${'x'.repeat(26)} ajouté`])
    expect(a.messages[0]!.length).toBe(40 + ' ajouté'.length)
  })

  // ------------------------------------------------------------------ out of a household

  it('records nothing as held while out of a household, whatever asks for it', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const net = new Network()
    const source = new HeldSource(SyncTypes.PROGRESS)
    const a = pc(net, 'Bureau', true, { sources: [source] })
    source.data.set('M|acc|1', 'film')
    const scanAndSend = (): Promise<void> =>
      (a.manager as unknown as { scanAndSend(): Promise<void> }).scanAndSend()
    const nothing = (when: string): void => {
      expect(source.snapshots, when).toBe(0)
      expect(a.records.since(0, 10), when).toEqual([])
    }

    expect(await a.manager.syncNow()).toBe(false)
    nothing('« Synchroniser maintenant »')
    await pause(30)
    expect(a.manager.node.port, 'and it stays off the network').toBe(0)
    expect(a.discovery.advertised).toBe(0)
    expect(a.discovery.searching).toBe(false)
    const planned = vi.getTimerCount()
    a.manager.requestScan()
    expect(vi.getTimerCount(), 'no scan is planned').toBe(planned)
    await vi.advanceTimersByTimeAsync(1_000)
    nothing('a change on this PC')
    await scanAndSend()
    nothing('a scan asked from inside')

    // With a code on show it is still in no household.
    a.manager.startPairing()
    expect(await a.manager.syncNow()).toBe(false)
    nothing('« Synchroniser maintenant », a code shown')
    const shown = vi.getTimerCount()
    a.manager.requestScan()
    expect(vi.getTimerCount()).toBe(shown)
    await vi.advanceTimersByTimeAsync(1_000)
    await scanAndSend()
    nothing('a change on this PC, a code shown')
    expect(a.manager.status().member).toBe(false)
  })

  it('keeps nothing of a former household in its file either when it starts out of one', () => {
    const net = new Network()
    const dir = mkdtempSync(join(tmpdir(), 'household-manager-'))
    dirs.push(dir)
    const path = join(dir, 'household.json')
    // As a run that ended in the middle of leaving wrote it: no key, the rest still there.
    const secret = {
      type: SyncTypes.PROVIDER,
      key: 'acc',
      value: 'secret',
      updatedAt: 1,
      origin: 'x',
      seq: 1,
      pending: false
    }
    writeFileSync(
      path,
      JSON.stringify({
        version: 1,
        deviceId: 'pc-1',
        epoch: 'e1',
        householdEnc: null,
        secretsEnc: sealer().seal(JSON.stringify([secret])),
        types: null,
        cursors: { 'box/e1': 42 },
        peers: [{ id: 'box', name: 'Box', tv: true, host: '192.168.1.20', port: 47820, seenAt: 1 }]
      })
    )
    const state = new HouseholdState(path, sealer(), 'Bureau')
    expect(state.household()).toBeNull()
    expect(state.peers().length, 'read from the file').toBe(1)
    expect(state.secretRecords.all(SyncTypes.PROVIDER).length).toBe(1)
    expect(state.cursor('box', 'e1')).toBe(42)

    const a = new Pc(net, 'Bureau', true, { state })
    pcs.push(a)
    a.manager.start()
    for (const s of [state, new HouseholdState(path, sealer(), 'Bureau')]) {
      expect(s.peers()).toEqual([])
      expect(s.secretRecords.all(SyncTypes.PROVIDER)).toEqual([])
      expect(s.cursor('box', 'e1')).toBe(0)
      expect(s.epoch(), 'a new order of arrival').not.toBe('e1')
      expect(s.device.id, 'still the same device').toBe('pc-1')
    }
    expect(a.manager.status()).toMatchObject({ member: false, peers: [] })
  })

  // ------------------------------------------------------------------ the home network

  it('is on the network only where a device of its household was last heard from', async () => {
    const net = new Network()
    const elsewhere = memberPc(net, 'Portable', { networks: () => AWAY }, '192.168.1.30')
    const alone = memberPc(net, 'Bureau', { networks: () => HOME }, null)
    const home = memberPc(net, 'Salon', { networks: () => HOME }, '192.168.1.30')
    await until(() => on(home), 'at home: listening, announced, searching')
    expect(await refusedAt(home.manager.node.port)).toBe(false)
    expect(home.discovery.ad).toMatchObject({
      deviceId: home.state.device.id,
      tag: householdTag(home.state.household()!.id),
      pairing: false,
      port: home.manager.node.port
    })
    expect(home.manager.status().away).toBe(false)
    await pause(50)
    for (const [p, why] of [
      [elsewhere, 'on a network that is not its household’s'],
      [alone, 'with no device known']
    ] as const) {
      expect(p.manager.status().member, why).toBe(true)
      // Said to the person: a PC that keeps quiet must not pass for one that syncs.
      expect(p.manager.status().away, why).toBe(true)
      expect(p.statuses.at(-1)?.away, `${why}: the screen is told`).toBe(true)
      expect(p.discovery.advertised, why).toBe(0)
      expect(p.discovery.searching, why).toBe(false)
      expect(p.manager.node.port, `${why}: no server`).toBe(0)
    }
  })

  it('calls no device of its household either while away from its network, until asked', async () => {
    const net = new Network()
    // Whatever answers, on a network that is not home, at the address a device was last at.
    let calls = 0
    const stranger = createServer((s) => {
      calls++
      s.destroy()
    })
    servers.push(stranger)
    await new Promise<void>((r) => stranger.listen(0, HOST, r))
    const { port } = stranger.address() as { port: number }
    const a = new Pc(net, 'Portable', true, { networks: () => AWAY })
    pcs.push(a)
    a.state.join(createHousehold())
    a.state.seen({ id: 'phone', name: 'Téléphone' }, HOST, port)
    a.manager.start()
    await pause(50)
    expect(a.manager.status().away).toBe(true)

    // A change made here, the sync the person did not ask for, a device heard on this network.
    a.progress.data.set('M|acc|1', 'film')
    a.manager.requestScan()
    await pause(700)
    expect(await a.manager.syncAll()).toBe(false)
    a.discovery.events.onFound({
      deviceId: 'phone',
      port,
      tag: householdTag(a.state.household()!.id),
      pairing: false,
      host: HOST,
      name: 'tv2026-phone'
    })
    await pause(100)
    expect(calls, 'nobody was called').toBe(0)
    expect(a.records.get(SyncTypes.PROGRESS, 'M|acc|1')?.value, 'kept for later').toBe('film')

    // « Synchroniser maintenant » : the person asks, so it does call.
    await a.manager.syncNow()
    expect(calls).toBeGreaterThan(0)
  })

  it('looks for its household for a minute after « Synchroniser maintenant », wherever it is', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const net = new Network()
    let clock = 1_000_000
    const a = memberPc(net, 'Portable', { networks: () => AWAY, now: () => clock }, '192.168.1.30')
    await pause(30)
    expect(a.discovery.advertised).toBe(0)
    expect(await a.manager.syncNow(), 'nobody answers').toBe(false)
    expect(a.discovery.ad?.tag).toBe(householdTag(a.state.household()!.id))
    expect(a.discovery.searching).toBe(true)
    expect(a.manager.status().away, 'looking: not away for now').toBe(false)
    const port = a.manager.node.port
    expect(port).toBeGreaterThan(0)
    expect(await refusedAt(port)).toBe(false)

    clock += 59_000
    await vi.advanceTimersByTimeAsync(59_000)
    await pause(30)
    expect(a.discovery.ad, 'still looking within the minute').not.toBeNull()
    expect(a.discovery.searching).toBe(true)
    clock += 2_000
    await vi.advanceTimersByTimeAsync(2_000)
    await until(() => a.discovery.ad === null, 'quiet again after the minute')
    expect(a.discovery.searching).toBe(false)
    expect(await refusedAt(port)).toBe(true)
    expect(a.manager.status().member).toBe(true)
    expect(a.manager.status().away).toBe(true)
  })

  it('is on the network while a code is shown, wherever it is, and quiet again after', async () => {
    const net = new Network()
    const a = memberPc(net, 'Portable', { networks: () => AWAY }, '192.168.1.30')
    await pause(30)
    expect(a.discovery.advertised).toBe(0)
    a.manager.startPairing()
    await until(() => a.discovery.ad?.pairing === true, 'the code is announced')
    expect(a.discovery.ad?.tag).toBe(householdTag(a.state.household()!.id))
    const port = a.manager.node.port
    expect(await refusedAt(port)).toBe(false)
    a.manager.cancelPairing()
    await until(() => a.discovery.ad === null, 'no longer announced')
    expect(a.discovery.searching).toBe(false)
    expect(await refusedAt(port)).toBe(true)
  })

  it('tells the screen which providers of this PC are not shared, in a household only', async () => {
    const net = new Network()
    let names = { local: ['Bizarre'], blocked: ['Salon'] }
    const alone = pc(net, 'Bureau', true, { unshared: () => names })
    expect(alone.manager.status().unshared, 'no household: nothing is shared anyway').toEqual([])
    expect(alone.manager.status().blocked).toEqual([])

    const a = memberPc(net, 'Portable', { unshared: () => names })
    expect(a.manager.status()).toMatchObject({ unshared: ['Bizarre'], blocked: ['Salon'] })
    names = { local: [], blocked: [] }
    a.manager.refresh()
    expect(a.statuses.at(-1), 'corrected here').toMatchObject({ unshared: [], blocked: [] })

    const broken = memberPc(net, 'Salon', {
      unshared: () => {
        throw new Error('unreadable')
      }
    })
    expect(broken.manager.status()).toMatchObject({ unshared: [], blocked: [] })
  })

  it('says when this PC’s connections file was found damaged, and lets go of it once the records are cleared', async () => {
    const net = new Network()
    let cleared = 0
    const a = memberPc(net, 'Portable', {
      unshared: () => ({ local: [], blocked: [], damaged: true }),
      cleared: () => void cleared++
    })
    expect(a.manager.status().providersDamaged).toBe(true)
    expect(cleared, 'not while the household’s records are held').toBe(0)
    await a.manager.leave()
    expect(cleared).toBe(1)
    expect(a.manager.status().providersDamaged, 'out of a household: nothing to say').toBe(false)

    // Records that could not be cleared stay in the way, and so does the damaged file.
    let kept = 0
    const b = memberPc(net, 'Salon', { cleared: () => void kept++ })
    b.records.clear = () => {
      throw new Error('disk')
    }
    await b.manager.leave()
    expect(kept).toBe(0)
  })

  it('lets go of what it chose on its own before its first look, when it joins a household', async () => {
    const net = new Network()
    const a = pc(net, 'Bureau')
    const order: string[] = []
    const b = pc(net, 'Portable', true, { cleared: () => void order.push('cleared') })
    const snapshot = b.progress.snapshot.bind(b.progress)
    b.progress.snapshot = () => {
      order.push('look')
      return snapshot()
    }
    // What the app's opening did is not the point here.
    order.length = 0
    await b.manager.join(a.manager.startPairing().code)
    expect(order[0], 'before anything is read to be told').toBe('cleared')
    expect(order).toContain('look')
  })

  it('tells the screen when it keeps its providers or shared settings to itself, and when it no longer does', async () => {
    const net = new Network()
    const providers = new MapSource(SyncTypes.PROVIDER)
    const gone = new Set<string>()
    const source: SyncSource = {
      type: providers.type,
      snapshot: () => providers.snapshot(),
      apply: (k, v) => providers.apply(k, v),
      removed: (key) => gone.has(key)
    }
    providers.data.set('acc', 'compte')
    const a = memberPc(net, 'Portable', { sources: [source] })
    await until(() => a.records.get(SyncTypes.PROVIDER, 'acc') !== null, 'told to the household')
    expect(a.manager.status().withheld).toBe(false)

    // Gone with no gesture: nothing is sent, and the card says so.
    providers.data.delete('acc')
    a.statuses = []
    a.manager.requestScan()
    await until(() => a.statuses.some((s) => s.withheld), 'the screen is told')
    expect(a.records.get(SyncTypes.PROVIDER, 'acc')?.value).toBe('compte')

    // Removed by the person after all: sent, and the notice goes.
    gone.add('acc')
    a.statuses = []
    a.manager.requestScan()
    await until(() => a.statuses.some((s) => !s.withheld), 'the screen is told again')
    expect(a.records.get(SyncTypes.PROVIDER, 'acc')?.value).toBeNull()
    expect(a.manager.status().withheld).toBe(false)
  })

  it('says nothing of providers kept to itself once out of a household: there is nobody to tell', async () => {
    const net = new Network()
    const providers = new MapSource(SyncTypes.PROVIDER)
    const source: SyncSource = {
      type: providers.type,
      snapshot: () => providers.snapshot(),
      apply: (k, v) => providers.apply(k, v),
      removed: () => false
    }
    providers.data.set('acc', 'compte')
    const a = memberPc(net, 'Portable', { sources: [source] })
    await until(() => a.records.get(SyncTypes.PROVIDER, 'acc') !== null, 'told to the household')
    providers.data.delete('acc')
    a.manager.requestScan()
    await until(() => a.manager.status().withheld, 'kept to itself')
    await a.manager.leave()
    expect(a.manager.engine.withheld(SyncTypes.PROVIDER), 'the last look still stands').toBe(true)
    expect(a.manager.status().withheld).toBe(false)
  })

  it('sees at its five-minute check that it is home or away, and announces again only what changed', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    const net = new Network()
    let networks = AWAY
    const a = memberPc(net, 'Portable', { networks: () => networks }, '192.168.1.30')
    await pause(30)
    expect(a.discovery.advertised).toBe(0)
    expect(a.manager.node.port).toBe(0)

    // Back home: on the network at the next check, the app not restarted.
    networks = HOME
    vi.advanceTimersByTime(5 * 60_000)
    await until(() => on(a), 'announced at the check')
    expect(a.discovery.advertised).toBe(1)
    const port = a.manager.node.port
    expect(await refusedAt(port)).toBe(false)

    // Nothing changed: the same announcement is not published again.
    for (let i = 0; i < 3; i++) {
      vi.advanceTimersByTime(5 * 60_000)
      await pause(30)
    }
    expect(a.discovery.advertised).toBe(1)

    // Another address on the same network: announced again.
    networks = [{ address: '192.168.1.8', netmask: '255.255.255.0' }]
    vi.advanceTimersByTime(5 * 60_000)
    await until(() => a.discovery.advertised === 2, 'announced again with its new address')
    expect(a.manager.node.port, 'the same server').toBe(port)

    // Away again: quiet at the next check.
    networks = AWAY
    vi.advanceTimersByTime(5 * 60_000)
    await until(() => a.discovery.ad === null, 'no longer announced')
    expect(a.discovery.searching).toBe(false)
    expect(await refusedAt(port)).toBe(true)
  })

  it('syncs with a device found on the network only when it announces this household', async () => {
    const net = new Network()
    const a = memberPc(net, 'Bureau')
    const called: string[] = []
    vi.spyOn(a.manager.node, 'syncWith').mockImplementation((host, port) => {
      called.push(`${host}:${port}`)
      return Promise.reject(new SyncError('Appareil injoignable'))
    })
    const tag = householdTag(a.state.household()!.id)
    const found = (deviceId: string, of: string, host: string): Found => ({
      deviceId,
      tag: of,
      pairing: false,
      host,
      port: 47820,
      name: `tv2026-${deviceId}`
    })
    a.discovery.events.onFound(found('other', householdTag(createHousehold().id), '192.168.1.40'))
    a.discovery.events.onFound(found('none', '', '192.168.1.41'))
    a.discovery.events.onFound(found(a.state.device.id, tag, '192.168.1.42'))
    // After whatever those started.
    await a.manager.syncAll()
    expect(called, 'another household, none, itself').toEqual([])
    a.discovery.events.onFound(found('box', tag, '192.168.1.43'))
    await a.manager.syncAll()
    expect(called).toEqual(['192.168.1.43:47820'])
  })

  it('is off the network once stopped: no server, no announcement, the search closed', async () => {
    const net = new Network()
    const a = memberPc(net, 'Bureau')
    await until(() => on(a), 'on the network')
    const port = a.manager.node.port
    await a.manager.stop()
    expect(a.discovery.ad).toBeNull()
    expect(a.discovery.searching).toBe(false)
    expect(a.discovery.closed).toBe(true)
    expect(await refusedAt(port)).toBe(true)
  })
})
