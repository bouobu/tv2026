/**
 * Two PCs' managers on one machine: real sockets on loopback, and a stand-in for the
 * network search (who announces what is passed along by hand).
 */
import { mkdtempSync, readFileSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterEach, describe, expect, it } from 'vitest'
import type { Discovery, Found } from '@main/household/discovery'
import { HouseholdManager } from '@main/household/manager'
import { MemoryRecordStore, SyncTypes } from '@main/household/records'
import { HouseholdState, type Sealer } from '@main/household/state'
import { PairError, SyncError } from '@main/household/wire'
import type { HouseholdStatus } from '@shared/types/household'
import { MapSource } from './helpers'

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

  constructor(
    private readonly net: Network,
    readonly events: Events
  ) {
    net.devices.push(this)
  }

  advertise(deviceId: string, port: number, tag: string, pairing: boolean): void {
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

  constructor(net: Network, name: string, keychain = true) {
    this.state = new HouseholdState(null, sealer(keychain), name)
    this.manager = new HouseholdManager({
      state: this.state,
      records: this.records,
      sources: [this.progress],
      discovery: (events) => (this.discovery = new FakeDiscovery(net, events)),
      onChange: (s) => this.statuses.push(s),
      onMessage: (m) => this.messages.push(m),
      allowLoopback: true,
      port: 0,
      searchMs: 300
    })
  }
}

const pcs: Pc[] = []
function pc(net: Network, name: string, keychain = true): Pc {
  const p = new Pc(net, name, keychain)
  pcs.push(p)
  p.manager.start()
  return p
}

afterEach(async () => {
  for (const p of pcs.splice(0)) await p.manager.stop()
})

async function until(what: () => boolean, label: string): Promise<void> {
  for (let i = 0; i < 200; i++) {
    if (what()) return
    await new Promise((r) => setTimeout(r, 25))
  }
  throw new Error(`never happened: ${label}`)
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
    for (let i = 0; i < 5; i++) await refusal(b.manager.join(`99999${i}`))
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
})
