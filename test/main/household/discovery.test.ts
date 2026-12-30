import { EventEmitter } from 'node:events'
import { createRequire } from 'node:module'
import os from 'node:os'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  BonjourDiscovery,
  type Found,
  foundFrom,
  keepLanRecords,
  lanAddresses,
  lanNetworks,
  onSameNetwork,
  serviceName
} from '@main/household/discovery'

/** Set by a test to stand for a later version of the library, with its internals elsewhere. */
const moved = vi.hoisted(() => ({ mdns: false, announce: false, publish: false }))

vi.mock('bonjour-service', async (importOriginal) => {
  const real = await importOriginal<typeof import('bonjour-service')>()
  interface Inside {
    server: {
      mdns?: { destroy(callback?: () => void): void }
      dns?: { destroy(callback?: () => void): void }
    }
    registry: { announce?: unknown; destroy(): void }
  }
  // The real library, untouched unless a test says its internals have moved.
  class Library extends real.Bonjour {
    constructor(...args: ConstructorParameters<typeof real.Bonjour>) {
      super(...args)
      const inside = this as unknown as Inside
      if (moved.mdns) {
        inside.server.dns = inside.server.mdns
        delete inside.server.mdns
      }
      if (moved.announce) inside.registry.announce = undefined
    }

    // A version that announces by a way of its own, not the one this app filters.
    publish(...args: Parameters<InstanceType<typeof real.Bonjour>['publish']>) {
      if (moved.publish) delete (this as unknown as Inside).registry.announce
      return super.publish(...args)
    }

    // What it offers to everyone still works, wherever its internals are.
    destroy(callback?: () => void): void {
      const inside = this as unknown as Inside
      if (!inside.server.dns) return super.destroy(callback)
      inside.registry.destroy()
      inside.server.dns.destroy(callback)
    }
  }
  return { ...real, Bonjour: Library }
})

interface Rr {
  name: string
  type: string
  ttl?: number
  data: unknown
}

interface Packet {
  type: 'query' | 'response'
  questions?: { name: string; type: string }[]
  answers?: Rr[]
  additionals?: Rr[]
}

// The packet reader the library itself uses, reached the way the library reaches it.
const here = createRequire(import.meta.url)
const library = createRequire(here.resolve('bonjour-service'))
const dns = createRequire(library.resolve('multicast-dns'))('dns-packet') as {
  encode(packet: Packet): Buffer
  decode(message: Buffer): Packet
}

/** Stands for the network socket: keeps what is sent, and nothing leaves the computer. */
class StandInSocket extends EventEmitter {
  sent: Packet[] = []
  sentTo: string[] = []
  closed = 0

  bind(_port: number, _address: unknown, callback?: () => void): void {
    callback?.()
  }

  send(
    message: Buffer,
    offset: number,
    length: number,
    port: number,
    address: string,
    callback?: (e: Error | null) => void
  ): void {
    this.sent.push(dns.decode(message.subarray(offset, offset + length)))
    this.sentTo.push(`${address}:${port}`)
    callback?.(null)
  }

  close(callback?: () => void): void {
    this.closed++
    callback?.()
  }

  address(): { address: string; family: string; port: number } {
    return { address: '0.0.0.0', family: 'IPv4', port: 5353 }
  }

  addMembership(): void {}
  dropMembership(): void {}
  setMulticastTTL(): void {}
  setMulticastLoopback(): void {}
  setMulticastInterface(): void {}

  /** A packet arriving from the network. */
  receive(packet: Packet, from = '192.168.1.31'): void {
    const message = dns.encode(packet)
    this.emit('message', message, {
      address: from,
      family: 'IPv4',
      port: 5353,
      size: message.length
    })
  }
}

function v4(address: string, netmask: string, internal = false): os.NetworkInterfaceInfo {
  return {
    address,
    netmask,
    family: 'IPv4',
    mac: internal ? '00:00:00:00:00:00' : '02:00:00:00:00:01',
    internal,
    cidr: null
  }
}

function v6(address: string): os.NetworkInterfaceInfo {
  return {
    address,
    netmask: 'ffff:ffff:ffff:ffff::',
    family: 'IPv6',
    mac: '02:00:00:00:00:01',
    internal: false,
    cidr: null,
    scopeid: 0
  }
}

/** A computer on a home network, with a VPN, a public address and IPv6 as well. */
const CARDS: NodeJS.Dict<os.NetworkInterfaceInfo[]> = {
  lo: [v4('127.0.0.1', '255.0.0.0', true)],
  eth0: [v4('192.168.1.20', '255.255.255.0'), v6('fe80::1'), v6('2001:db8::20')],
  vpn: [v4('100.64.3.7', '255.192.0.0')],
  wan: [v4('8.8.4.4', '255.255.255.0')]
}

describe('household discovery', () => {
  it('names the service as the Android app does', () => {
    expect(serviceName('0123456789abcdef')).toBe('tv2026-01234567')
    expect(serviceName('abc')).toBe('tv2026-abc')
  })

  it('reads a device from what it announces', () => {
    expect(
      foundFrom({
        name: 'tv2026-0a1b2c3d',
        port: 47820,
        txt: { d: '0a1b2c3d4e5f', h: 'aabbccdd00112233', p: '1' },
        addresses: ['192.168.1.20'],
        referer: { address: '192.168.1.20' }
      })
    ).toEqual({
      deviceId: '0a1b2c3d4e5f',
      tag: 'aabbccdd00112233',
      pairing: true,
      host: '192.168.1.20',
      port: 47820,
      name: 'tv2026-0a1b2c3d'
    })
    // No household yet, no code on show.
    const alone = foundFrom({
      name: 'n',
      port: 1,
      txt: { d: 'x', h: '', p: '0' },
      addresses: ['10.0.0.2']
    })
    expect(alone?.tag).toBe('')
    expect(alone?.pairing).toBe(false)
  })

  it('prefers the address the announcement came from to the ones it lists', () => {
    const f = foundFrom({
      name: 'n',
      port: 47820,
      txt: { d: 'x' },
      // A computer with a virtual network card lists it too.
      addresses: ['172.28.0.1', '192.168.1.30'],
      referer: { address: '192.168.1.30' }
    })
    expect(f?.host).toBe('192.168.1.30')
  })

  it('takes IPv4 before IPv6, and a home network address only', () => {
    const txt = { d: 'x' }
    expect(
      foundFrom({
        port: 1,
        txt,
        addresses: ['fe80::1', '192.168.1.5'],
        referer: { address: 'fe80::1' }
      })?.host
    ).toBe('192.168.1.5')
    expect(foundFrom({ port: 1, txt, addresses: ['fe80::1'] })?.host).toBe('fe80::1')
    expect(
      foundFrom({ port: 1, txt, addresses: ['8.8.8.8'], referer: { address: '8.8.8.8' } })
    ).toBeNull()
    expect(foundFrom({ port: 1, txt, addresses: ['127.0.0.1'] })).toBeNull()
    expect(foundFrom({ port: 1, txt, addresses: ['127.0.0.1'] }, true)?.host).toBe('127.0.0.1')
    expect(foundFrom({ port: 1, txt, addresses: [] })).toBeNull()
  })

  it('ignores what is not one of the app’s devices', () => {
    const addresses = ['192.168.1.5']
    expect(foundFrom({ port: 47820, addresses })).toBeNull()
    expect(foundFrom({ port: 47820, txt: {}, addresses })).toBeNull()
    expect(foundFrom({ port: 47820, txt: { d: '' }, addresses })).toBeNull()
    expect(foundFrom({ port: 47820, txt: { d: 7 }, addresses })).toBeNull()
    expect(foundFrom({ port: 47820, txt: 'd=x', addresses })).toBeNull()
    expect(foundFrom({ txt: { d: 'x' }, addresses })).toBeNull()
    expect(foundFrom({ port: 0, txt: { d: 'x' }, addresses })).toBeNull()
    expect(foundFrom({ port: 70000, txt: { d: 'x' }, addresses })).toBeNull()
    expect(foundFrom({ port: 1.5, txt: { d: 'x' }, addresses })).toBeNull()
  })

  it('announces home network IPv4 addresses only', () => {
    expect(
      lanAddresses({
        lo: [
          {
            address: '127.0.0.1',
            family: 'IPv4',
            internal: true,
            netmask: '255.0.0.0',
            mac: '00:00:00:00:00:00',
            cidr: '127.0.0.1/8'
          }
        ],
        eth0: [
          {
            address: '192.168.1.40',
            family: 'IPv4',
            internal: false,
            netmask: '255.255.255.0',
            mac: '02:00:00:00:00:01',
            cidr: '192.168.1.40/24'
          },
          {
            address: 'fe80::1',
            family: 'IPv6',
            internal: false,
            netmask: 'ffff:ffff:ffff:ffff::',
            mac: '02:00:00:00:00:01',
            cidr: 'fe80::1/64',
            scopeid: 2
          }
        ],
        vpn: [
          {
            address: '100.64.0.9',
            family: 'IPv4',
            internal: false,
            netmask: '255.192.0.0',
            mac: '02:00:00:00:00:02',
            cidr: '100.64.0.9/10'
          }
        ],
        gone: undefined
      })
    ).toEqual(['192.168.1.40'])
    const records = [
      { type: 'PTR', data: 'x' },
      { type: 'SRV', data: { port: 1, target: 't' } },
      { type: 'TXT', data: [] },
      { type: 'A', data: '192.168.1.40' },
      { type: 'A', data: '100.64.0.9' },
      { type: 'A', data: '8.8.8.8' },
      { type: 'AAAA', data: 'fe80::1' }
    ]
    expect(keepLanRecords(records).map((r) => `${r.type}:${String(r.data)}`)).toEqual([
      'PTR:x',
      'SRV:[object Object]',
      'TXT:',
      'A:192.168.1.40'
    ])
  })

  it('lists the home networks this computer is on, with their masks', () => {
    expect(lanNetworks(false, CARDS)).toEqual([
      { address: '192.168.1.20', netmask: '255.255.255.0' }
    ])
    // Its own address too, when a test asks for it.
    expect(lanNetworks(true, CARDS)).toEqual([
      { address: '127.0.0.1', netmask: '255.0.0.0' },
      { address: '192.168.1.20', netmask: '255.255.255.0' }
    ])
    expect(lanNetworks(false, { gone: undefined, vpn: CARDS.vpn })).toEqual([])
  })

  it('tells whether an address is on one of this computer’s networks', () => {
    const home = [{ address: '192.168.1.20', netmask: '255.255.255.0' }]
    expect(onSameNetwork('192.168.1.31', home)).toBe(true)
    expect(onSameNetwork('192.168.1.20', home)).toBe(true)
    expect(onSameNetwork('192.168.1.255', home)).toBe(true)
    // Just outside, on either side.
    expect(onSameNetwork('192.168.2.0', home)).toBe(false)
    expect(onSameNetwork('192.168.0.255', home)).toBe(false)
    expect(onSameNetwork('10.168.1.31', home)).toBe(false)

    const wide = [{ address: '172.16.0.5', netmask: '255.255.0.0' }]
    expect(onSameNetwork('172.16.200.9', wide)).toBe(true)
    expect(onSameNetwork('172.17.0.5', wide)).toBe(false)

    const widest = [{ address: '10.0.0.2', netmask: '255.0.0.0' }]
    expect(onSameNetwork('10.200.3.4', widest)).toBe(true)
    expect(onSameNetwork('11.0.0.2', widest)).toBe(false)

    const half = [{ address: '192.168.1.1', netmask: '255.255.255.128' }]
    expect(onSameNetwork('192.168.1.127', half)).toBe(true)
    expect(onSameNetwork('192.168.1.128', half)).toBe(false)

    // The second network counts as much as the first.
    expect(onSameNetwork('10.200.3.4', [...home, ...widest])).toBe(true)
    expect(onSameNetwork('192.168.1.31', [])).toBe(false)
  })

  it('compares addresses above 128.0.0.0 without a sign getting in the way', () => {
    const high = [{ address: '192.168.255.1', netmask: '255.255.255.0' }]
    expect(onSameNetwork('192.168.255.254', high)).toBe(true)
    expect(onSameNetwork('192.168.254.254', high)).toBe(false)
    // Only the very first bit differs.
    expect(onSameNetwork('64.168.255.254', high)).toBe(false)
    const one = [{ address: '192.168.1.20', netmask: '255.255.255.255' }]
    expect(onSameNetwork('192.168.1.20', one)).toBe(true)
    expect(onSameNetwork('192.168.1.21', one)).toBe(false)
    expect(onSameNetwork('64.168.1.20', one)).toBe(false)
    const top = [{ address: '192.168.1.20', netmask: '128.0.0.0' }]
    expect(onSameNetwork('172.16.0.1', top)).toBe(true)
    expect(onSameNetwork('10.0.0.1', top)).toBe(false)
  })

  it('takes nothing but an IPv4 address and a real mask for a neighbour', () => {
    const home = [{ address: '192.168.1.20', netmask: '255.255.255.0' }]
    expect(onSameNetwork('fe80::1', home)).toBe(false)
    expect(onSameNetwork('::ffff:192.168.1.31', home)).toBe(false)
    expect(onSameNetwork('router.local', home)).toBe(false)
    expect(onSameNetwork('192.168.1', home)).toBe(false)
    expect(onSameNetwork('', home)).toBe(false)
    // A mask of nothing would make every address a neighbour.
    expect(onSameNetwork('8.8.4.4', [{ address: '192.168.1.20', netmask: '0.0.0.0' }])).toBe(false)
    expect(onSameNetwork('192.168.1.31', [{ address: '192.168.1.20', netmask: '0.0.0.0' }])).toBe(
      false
    )
    expect(onSameNetwork('192.168.1.31', [{ address: 'fe80::1', netmask: 'ffff::' }])).toBe(false)
    expect(onSameNetwork('192.168.1.31', [{ address: '192.168.1.20', netmask: '' }])).toBe(false)
  })
})

describe('household discovery on the network', () => {
  const DEVICE = '0123456789abcdef'
  const NAME = 'tv2026-01234567'
  const TAG = 'aabbccdd00112233'
  const OTHER = '0a1b2c3d4e5f6a7b'
  const OTHER_NAME = 'tv2026-0a1b2c3d'
  const TYPE = '_tv2026._tcp.local'

  type Registry = Record<string, Rr[] | undefined>
  const opened: BonjourDiscovery[] = []

  function start() {
    const socket = new StandInSocket()
    const errors: unknown[] = []
    const found: Found[] = []
    const lost: string[] = []
    const discovery = new BonjourDiscovery(
      { onFound: (f) => found.push(f), onLost: (name) => lost.push(name) },
      (e) => errors.push(e),
      { socket }
    )
    opened.push(discovery)
    /** What the library keeps to answer questions with. */
    const registered = (type: string): Rr[] => {
      const inside = discovery as unknown as {
        bonjour: { server: { registry: Registry } } | null
      }
      if (!inside.bonjour) throw new Error('the library is not open')
      return inside.bonjour.server.registry[type] ?? []
    }
    return { discovery, socket, errors, found, lost, registered }
  }

  /** The library sends on a later tick, never at once. */
  async function settle(): Promise<void> {
    for (let i = 0; i < 5; i++) await new Promise<void>((done) => process.nextTick(done))
  }

  const records = (p: Packet | undefined): Rr[] => [
    ...(p?.answers ?? []),
    ...(p?.additionals ?? [])
  ]
  const addresses = (rrs: Rr[]): string[] =>
    rrs.filter((r) => r.type === 'A' || r.type === 'AAAA').map((r) => `${r.type}:${String(r.data)}`)
  const one = (p: Packet | undefined, type: string, name: string): Rr | undefined =>
    records(p).find((r) => r.type === type && r.name === name)
  const txt = (p: Packet | undefined, name: string): string[] =>
    ((one(p, 'TXT', name)?.data ?? []) as Buffer[]).map((b) => b.toString()).sort()
  const isGoodbye = (p: Packet | undefined): boolean =>
    records(p).length > 0 && records(p).every((r) => r.ttl === 0)
  const isQuery = (p: Packet): boolean =>
    p.type === 'query' && (p.questions ?? []).some((q) => q.name === TYPE && q.type === 'PTR')

  /** What a device of the app announces (`ttl` 0: its goodbye). */
  function announcement(
    deviceId: string,
    { tag = TAG, pairing = false, port = 47820, address = '192.168.1.31', ttl = 120 } = {}
  ): Packet {
    const name = serviceName(deviceId)
    const fqdn = `${name}.${TYPE}`
    return {
      type: 'response',
      answers: [
        { name: TYPE, type: 'PTR', ttl, data: fqdn },
        { name: fqdn, type: 'SRV', ttl, data: { port, target: `${name}.local` } },
        {
          name: fqdn,
          type: 'TXT',
          ttl,
          data: [`d=${deviceId}`, `h=${tag}`, `p=${pairing ? 1 : 0}`]
        },
        { name: `${name}.local`, type: 'A', ttl, data: address }
      ]
    }
  }

  beforeEach(() => {
    vi.spyOn(os, 'networkInterfaces').mockReturnValue(CARDS)
  })

  afterEach(() => {
    for (const d of opened.splice(0)) d.close()
    moved.mdns = false
    moved.announce = false
    moved.publish = false
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('announces the service the Android app looks for', async () => {
    const { discovery, socket, errors } = start()
    discovery.advertise(DEVICE, 47820, TAG, true)
    await settle()

    expect(errors).toEqual([])
    expect(socket.sent).toHaveLength(1)
    const packet = socket.sent[0]
    expect(packet?.type).toBe('response')
    // To every device of the network, on the multicast DNS group.
    expect(socket.sentTo).toEqual(['224.0.0.251:5353'])
    expect(one(packet, 'PTR', TYPE)?.data).toBe(`${NAME}.${TYPE}`)
    expect(one(packet, 'SRV', `${NAME}.${TYPE}`)?.data).toMatchObject({
      port: 47820,
      target: `${NAME}.local`
    })
    expect(txt(packet, `${NAME}.${TYPE}`)).toEqual([`d=${DEVICE}`, `h=${TAG}`, 'p=1'])
    expect(one(packet, 'A', `${NAME}.local`)?.data).toBe('192.168.1.20')

    // No household yet, no code on show.
    discovery.advertise(DEVICE, 47821, '', false)
    await settle()
    const again = socket.sent.at(-1)
    expect(isGoodbye(again)).toBe(false)
    expect(one(again, 'SRV', `${NAME}.${TYPE}`)?.data).toMatchObject({ port: 47821 })
    expect(txt(again, `${NAME}.${TYPE}`)).toEqual([`d=${DEVICE}`, 'h=', 'p=0'])
  })

  it('gives home network IPv4 addresses only, announcing and answering', async () => {
    const { discovery, socket, registered } = start()
    discovery.advertise(DEVICE, 47820, TAG, false)
    await settle()

    // On the wire: not the VPN's address, not the public one, no IPv6.
    expect(socket.sent).toHaveLength(1)
    expect(addresses(records(socket.sent[0]))).toEqual(['A:192.168.1.20'])
    // Kept for the answers.
    expect(registered('A').map((r) => r.data)).toEqual(['192.168.1.20'])
    expect(registered('AAAA')).toEqual([])
    expect(registered('SRV')).toHaveLength(1)

    // A device looking for the app's devices, then for this one's address.
    socket.receive({ type: 'query', questions: [{ name: TYPE, type: 'PTR' }] })
    socket.receive({ type: 'query', questions: [{ name: `${NAME}.local`, type: 'A' }] })
    socket.receive({ type: 'query', questions: [{ name: `${NAME}.local`, type: 'AAAA' }] })
    socket.receive({ type: 'query', questions: [{ name: `${NAME}.local`, type: 'ANY' }] })
    await settle()
    // Nothing to say about IPv6: three answers for four questions.
    expect(socket.sent).toHaveLength(4)
    for (const answer of socket.sent.slice(1)) {
      expect(addresses(records(answer))).toEqual(['A:192.168.1.20'])
    }

    discovery.unadvertise()
    await settle()
    const goodbye = socket.sent.at(-1)
    expect(socket.sent).toHaveLength(5)
    expect(isGoodbye(goodbye)).toBe(true)
    expect(addresses(records(goodbye))).toEqual(['A:192.168.1.20'])
    expect(registered('A')).toEqual([])
    expect(registered('AAAA')).toEqual([])
    expect(registered('SRV')).toEqual([])
  })

  it('withdraws at once an announcement that did not go through its address filter', async () => {
    const { discovery, socket, errors, registered } = start()
    moved.publish = true
    discovery.advertise(DEVICE, 47820, TAG, false)
    await settle()

    expect(errors.map(String)).toEqual(['Error: bonjour-service: announcement not filtered'])
    // Nothing is left to answer with, and what may have gone out is taken back.
    expect(registered('A')).toEqual([])
    expect(registered('AAAA')).toEqual([])
    expect(registered('SRV')).toEqual([])
    expect(socket.sent.length === 0 || isGoodbye(socket.sent.at(-1))).toBe(true)
    socket.receive({ type: 'query', questions: [{ name: `${NAME}.local`, type: 'ANY' }] })
    await settle()
    expect(socket.sent.filter((p) => !isGoodbye(p)).length, 'at most the one taken back').toBe(
      socket.sent.length === 0 ? 0 : socket.sent.length - 1
    )
  })

  it('withdraws the first announcement before publishing a second one', async () => {
    const { discovery, socket, registered } = start()
    discovery.advertise(DEVICE, 47820, TAG, false)
    await settle()
    discovery.advertise(DEVICE, 47820, TAG, true)
    await settle()

    expect(socket.sent).toHaveLength(3)
    expect(isGoodbye(socket.sent[0])).toBe(false)
    expect(isGoodbye(socket.sent[1])).toBe(true)
    expect(txt(socket.sent[1], `${NAME}.${TYPE}`)).toContain('p=0')
    expect(isGoodbye(socket.sent[2])).toBe(false)
    expect(txt(socket.sent[2], `${NAME}.${TYPE}`)).toContain('p=1')
    // One answer about this device, the new one.
    expect(registered('TXT')).toHaveLength(1)
    expect(registered('SRV')).toHaveLength(1)
    expect(registered('A')).toHaveLength(1)
    expect((registered('TXT')[0]?.data as Buffer[]).map((b) => b.toString())).toContain('p=1')
  })

  it('reports the devices found, not this one, and the ones gone', async () => {
    const { discovery, socket, found, lost, errors } = start()
    discovery.advertise(DEVICE, 47820, TAG, false)
    discovery.startSearch()
    await settle()
    expect(socket.sent.filter(isQuery)).toHaveLength(1)

    socket.receive(announcement(OTHER, { pairing: true, port: 47821 }))
    expect(found).toEqual([
      {
        deviceId: OTHER,
        tag: TAG,
        pairing: true,
        host: '192.168.1.31',
        port: 47821,
        name: OTHER_NAME
      }
    ])

    // Its own announcement comes back like anyone's.
    socket.receive(announcement(DEVICE, { address: '192.168.1.20' }), '192.168.1.20')
    expect(found).toHaveLength(1)

    // The code is no longer on show.
    socket.receive(announcement(OTHER, { pairing: false, port: 47821 }))
    expect(found).toHaveLength(2)
    expect(found[1]?.pairing).toBe(false)

    expect(lost).toEqual([])
    socket.receive(announcement(DEVICE, { address: '192.168.1.20', ttl: 0 }), '192.168.1.20')
    expect(lost).toEqual([])
    socket.receive(announcement(OTHER, { ttl: 0 }))
    expect(lost).toEqual([OTHER_NAME])
    expect(errors).toEqual([])
  })

  it('searches once, asks again on refresh and stops when told', async () => {
    const { discovery, socket, found } = start()
    discovery.refresh()
    discovery.startSearch()
    discovery.startSearch()
    await settle()
    expect(socket.sent.filter(isQuery)).toHaveLength(1)

    discovery.refresh()
    await settle()
    expect(socket.sent.filter(isQuery)).toHaveLength(2)

    discovery.stopSearch()
    discovery.refresh()
    await settle()
    expect(socket.sent).toHaveLength(2)
    socket.receive(announcement(OTHER))
    expect(found).toEqual([])
  })

  it('closes on a socket error instead of ending the app', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const { discovery, socket, errors, found } = start()
    discovery.advertise(DEVICE, 47820, TAG, false)
    discovery.startSearch()
    await settle()
    expect(discovery.available).toBe(true)

    const refused = Object.assign(new Error('bind EADDRINUSE'), { code: 'EADDRINUSE' })
    expect(() => socket.emit('error', refused)).not.toThrow()
    expect(errors).toEqual([refused])
    expect(discovery.available).toBe(false)
    await settle()
    vi.advanceTimersByTime(250)
    expect(socket.closed).toBe(1)

    const sent = socket.sent.length
    expect(() => {
      discovery.advertise(DEVICE, 47820, TAG, true)
      discovery.startSearch()
      discovery.refresh()
      discovery.unadvertise()
      discovery.stopSearch()
      discovery.close()
    }).not.toThrow()
    await settle()
    vi.advanceTimersByTime(5000)
    expect(socket.sent).toHaveLength(sent)
    socket.receive(announcement(OTHER))
    expect(found).toEqual([])
    expect(errors).toEqual([refused])
    expect(socket.closed).toBe(1)
  })

  it.each(['mdns', 'announce'] as const)(
    'announces and searches nothing with a library whose %s has moved',
    async (part) => {
      moved[part] = true
      const { discovery, socket, errors, found } = start()

      expect(() => discovery.advertise(DEVICE, 47820, TAG, false)).not.toThrow()
      expect(discovery.available).toBe(false)
      expect(errors).toHaveLength(1)
      expect(String(errors[0])).toContain('unexpected version')
      // Not left behind with its socket open.
      expect(socket.closed).toBe(1)

      expect(() => {
        discovery.startSearch()
        discovery.advertise(DEVICE, 47820, TAG, true)
        discovery.refresh()
        discovery.close()
      }).not.toThrow()
      await settle()
      expect(socket.sent).toEqual([])
      socket.receive(announcement(OTHER))
      expect(found).toEqual([])
      expect(errors).toHaveLength(1)
      expect(socket.closed).toBe(1)
    }
  )

  it('stops everything on close: the search, the announcement, then the socket', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const { discovery, socket, found, errors } = start()
    discovery.advertise(DEVICE, 47820, TAG, false)
    discovery.startSearch()
    await settle()
    expect(socket.sent).toHaveLength(2)

    discovery.close()
    await settle()
    // The goodbye has left before the socket closes.
    expect(socket.sent).toHaveLength(3)
    expect(isGoodbye(socket.sent[2])).toBe(true)
    expect(one(socket.sent[2], 'PTR', TYPE)?.data).toBe(`${NAME}.${TYPE}`)
    expect(socket.closed).toBe(0)
    vi.advanceTimersByTime(249)
    expect(socket.closed).toBe(0)
    vi.advanceTimersByTime(1)
    expect(socket.closed).toBe(1)

    socket.receive(announcement(OTHER))
    expect(found).toEqual([])
    // Closing twice is nothing.
    discovery.close()
    vi.advanceTimersByTime(250)
    expect(socket.closed).toBe(1)
    expect(errors).toEqual([])
  })
})
