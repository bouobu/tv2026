/**
 * Two PC-side nodes talking over real sockets (loopback), case for case with the Android
 * app's `SyncTest.kt`. This proves the port agrees with itself; that it agrees with Android
 * is `vectors.test.ts` and the live exchange run from Gradle (`PcInteropTest.kt`).
 */
import { connect, createServer, type Socket } from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'
import { PakeSession, gcmOpen, gcmSeal } from '@main/household/crypto'
import { SyncEngine } from '@main/household/engine'
import { isLanAddress } from '@main/household/lan'
import { SyncNode, createHousehold, hostOf } from '@main/household/node'
import { MemoryRecordStore, SyncTypes } from '@main/household/records'
import {
  FrameIo,
  MAX_PLAIN,
  PairError,
  SyncError,
  b64,
  parseMsg,
  unb64
} from '@main/household/wire'
import { Device, MapSource, MemStore } from './helpers'

const HOST = '127.0.0.1'
const nodes: SyncNode[] = []

function node(d: Device, options: ConstructorParameters<typeof SyncNode>[2] = {}): SyncNode {
  const n = new SyncNode(d.store, d.engine, { allowLoopback: true, ...options })
  nodes.push(n)
  return n
}

afterEach(() => {
  for (const n of nodes.splice(0)) n.stop()
})

async function refusal(p: Promise<unknown>): Promise<Error> {
  try {
    await p
  } catch (e) {
    return e as Error
  }
  throw new Error('expected a refusal')
}

describe('household sync node', () => {
  it('pairs with a code, then syncs both ways', async () => {
    const a = new Device('box')
    const b = new Device('phone')
    let paired: string | null = null
    const nodeA = node(a, { onPaired: (dev) => (paired = dev.id) })
    const nodeB = node(b)
    const port = await nodeA.serve(0)
    nodeA.startPairing('111111', 60_000)

    const wrong = await refusal(nodeB.pair(HOST, port, '222222'))
    expect(wrong.message).toBe('Code incorrect')
    expect(b.store.h).toBeNull()

    expect((await nodeB.pair(HOST, port, '111111')).id).toBe('box')
    expect(paired).toBe('phone')
    expect(a.store.h).not.toBeNull()
    expect(a.store.h!.key.equals(b.store.h!.key)).toBe(true)
    expect(a.store.h!.id).toBe(b.store.h!.id)
    expect(nodeA.pairing, 'the code is used up').toBeNull()

    a.providers.data.set('acc', 'password')
    a.progress.data.set('M|acc|1', "a's film")
    await a.engine.scan()
    b.progress.data.set('M|acc|2', "b's film")
    await b.engine.scan()
    await nodeB.syncWith(HOST, port)
    expect(b.providers.data.get('acc')).toBe('password')
    expect(b.progress.data.get('M|acc|1')).toBe("a's film")
    expect(a.progress.data.get('M|acc|2')).toBe("b's film")

    // Again: nothing to move.
    expect(await b.engine.scan()).toBe(false)
    const seqA = a.engine.since(0).next
    await nodeB.syncWith(HOST, port)
    expect(a.engine.since(0).next, 'nothing came back to the first device').toBe(seqA)

    // A device of another household is refused.
    const c = new Device('other')
    c.store.h = createHousehold()
    expect((await refusal(node(c).syncWith(HOST, port))).message).toBe('Pas de la même maison')
    // Same household id, another key: refused once the channel is tried.
    const d = new Device('liar')
    d.store.h = { id: a.store.h!.id, key: Buffer.alloc(32, 7) }
    expect(await refusal(node(d).syncWith(HOST, port))).toBeInstanceOf(Error)
    expect(a.progress.data.size).toBe(2)
    // Loopback is for tests: outside them it is refused both ways.
    const outside = new SyncNode(b.store, b.engine)
    expect((await refusal(outside.syncWith(HOST, port))).message).toBe(
      'Adresse hors du réseau local'
    )
    expect((await refusal(nodeB.syncWith('localhost', port))).message).toBe(
      'Adresse hors du réseau local'
    )
  })

  it('moves more than one page, both ways', async () => {
    const a = new Device('box')
    const b = new Device('phone')
    const h = createHousehold()
    a.store.h = h
    b.store.h = h
    for (let i = 0; i < 1203; i++) a.progress.data.set(`a${i}`, 'v')
    for (let i = 0; i < 1001; i++) b.progress.data.set(`b${i}`, 'v')
    await a.engine.scan()
    await b.engine.scan()
    const port = await node(a).serve(0)
    await node(b).syncWith(HOST, port)
    expect(a.progress.data.size).toBe(2204)
    expect(b.progress.data.size).toBe(2204)
  })

  it('passes a change along from device to device', async () => {
    const a = new Device('box')
    const b = new Device('phone')
    const c = new Device('pc')
    const h = createHousehold()
    for (const d of [a, b, c]) d.store.h = h
    const portA = await node(a).serve(0)
    const portC = await node(c).serve(0)
    const nodeB = node(b)
    a.progress.data.set('k', 'from the box')
    await a.engine.scan()
    await nodeB.syncWith(HOST, portA)
    await nodeB.syncWith(HOST, portC)
    expect(c.progress.data.get('k')).toBe('from the box')
    expect(c.records.get('progress', 'k')?.origin, 'still known as the box’s change').toBe('box')
  })

  it('locks the code after five wrong ones, even in parallel, and says so once', async () => {
    const a = new Device('box')
    const b = new Device('phone')
    let closed = 0
    const nodeA = node(a, { onPairingClosed: () => closed++ })
    const nodeB = node(b)
    const port = await nodeA.serve(0)
    // A second serve() keeps the same server.
    expect(await nodeA.serve(0)).toBe(port)
    nodeA.startPairing('111111', 60_000)
    // Two waves of 4 at once (the server takes 4 connections at a time).
    for (let wave = 0; wave < 2; wave++) {
      const errors = await Promise.all(
        [0, 1, 2, 3].map((i) => refusal(nodeB.pair(HOST, port, `2222${wave}${i}`)))
      )
      for (const e of errors) expect(e).toBeInstanceOf(Error)
    }
    expect(closed).toBe(1)
    // Even the right code is refused now.
    const e = await refusal(nodeB.pair(HOST, port, '111111'))
    expect(e).toBeInstanceOf(PairError)
    expect((e as PairError).guessed).toBe(false)
    expect(b.store.h).toBeNull()
  })

  it('leaves a newer code alone when an older one is closed', async () => {
    const a = new Device('box')
    let closed = 0
    const nodeA = node(a, { onPairingClosed: () => closed++ })
    const port = await nodeA.serve(0)
    nodeA.startPairing('111111', 60_000).attempts = 5
    const fresh = new Device('phone')
    await refusal(node(fresh).pair(HOST, port, '222222'))
    expect(closed).toBe(1)
    const second = nodeA.startPairing('333333', 60_000)
    expect((await node(fresh).pair(HOST, port, '333333')).id).toBe('box')
    expect(second.done).toBe(true)
    expect(closed).toBe(1)
  })

  it('refuses a code that has run out, and one already used', async () => {
    const a = new Device('box')
    let now = 1000
    const nodeA = node(a, { now: () => now })
    const port = await nodeA.serve(0)
    nodeA.startPairing('111111', 60_000)
    now += 60_000
    const late = await refusal(node(new Device('phone')).pair(HOST, port, '111111'))
    expect(late.message).toBe("Aucun ajout d'appareil en cours sur cet appareil")
    now = 1000
    nodeA.startPairing('444444', 60_000)
    await node(new Device('phone')).pair(HOST, port, '444444')
    const again = await refusal(node(new Device('tablet')).pair(HOST, port, '444444'))
    expect(again.message).toBe("Aucun ajout d'appareil en cours sur cet appareil")
  })

  it('lets a device join a household that already exists, without changing its key', async () => {
    const a = new Device('box')
    a.store.h = createHousehold()
    const key = Buffer.from(a.store.h.key)
    const nodeA = node(a)
    const port = await nodeA.serve(0)
    nodeA.startPairing('111111', 60_000)
    const b = new Device('pc')
    await node(b).pair(HOST, port, '111111')
    expect(b.store.h!.key.equals(key)).toBe(true)
    expect(a.store.h.key.equals(key)).toBe(true)
  })

  it('carries a command and the answer to it', async () => {
    const a = new Device('tv')
    const b = new Device('phone')
    const h = createHousehold()
    a.store.h = h
    b.store.h = h
    const got: string[] = []
    const port = await node(a, {
      onCommand: (from, body) => {
        got.push(`${from.id}:${body}`)
        return body === 'refuse' ? 'Fournisseur introuvable' : null
      }
    }).serve(0)
    const nodeB = node(b)
    await nodeB.send(HOST, port, 'play')
    expect((await refusal(nodeB.send(HOST, port, 'refuse'))).message).toBe(
      'Fournisseur introuvable'
    )
    expect(got).toEqual(['phone:play', 'phone:refuse'])
    // No handler: refused, as the Android app does.
    const portB = await nodeB.serve(0)
    expect((await refusal(node(a).send(HOST, portB, 'play'))).message).toBe('Non pris en charge')
  })

  it('answers four connections at a time and drops the rest', async () => {
    const a = new Device('box')
    a.store.h = createHousehold()
    const port = await node(a).serve(0)
    const open = (): Promise<{ closed: Promise<void>; end: () => void }> =>
      new Promise((resolve) => {
        const s = connect({ host: HOST, port })
        const closed = new Promise<void>((r) => s.once('close', () => r()))
        s.once('connect', () => resolve({ closed, end: () => s.destroy() }))
        s.on('error', () => undefined)
      })
    const held = await Promise.all([open(), open(), open(), open()])
    const fifth = await open()
    await fifth.closed
    for (const s of held) s.end()
  })

  it('keeps a place taken until the connection is really closed', async () => {
    const a = new Device('box')
    const port = await node(a).serve(0)
    const pairFrame = (): Buffer => {
      const body = Buffer.from(JSON.stringify({ t: 'pair', x: 'AAAA' }))
      const head = Buffer.alloc(4)
      head.writeInt32BE(body.length, 0)
      return Buffer.concat([head, body])
    }
    // Answered at once (no code on show), but the caller never closes its end.
    const call = (): Promise<{ got: number; destroy: () => void; closed: Promise<void> }> =>
      new Promise((resolve) => {
        const s = connect({ host: HOST, port, allowHalfOpen: true })
        let got = 0
        const closed = new Promise<void>((r) => s.once('close', () => r()))
        const done = (): void => resolve({ got, destroy: () => s.destroy(), closed })
        s.on('data', (c: Buffer) => (got += c.length))
        s.once('end', done)
        s.once('close', done)
        s.on('error', () => undefined)
        s.once('connect', () => s.write(pairFrame()))
      })
    const lingering = await Promise.all([call(), call(), call(), call()])
    for (const c of lingering) expect(c.got, 'answered').toBeGreaterThan(0)
    const fifth = await call()
    expect(fifth.got, 'dropped unanswered: the four places are still taken').toBe(0)
    for (const c of lingering) c.destroy()
    await Promise.all(lingering.map((c) => c.closed))
    // The server sees the four closings a moment later.
    let next = await call()
    for (let i = 0; i < 80 && next.got === 0; i++) {
      await new Promise((r) => setTimeout(r, 25))
      next = await call()
    }
    expect(next.got, 'a place is free again').toBeGreaterThan(0)
    next.destroy()
  })

  it('holds a peer that has proven nothing to a small buffer, and keeps nothing once done', async () => {
    const ios: FrameIo[] = []
    const sockets: Socket[] = []
    const server = createServer((s) => {
      sockets.push(s)
      ios.push(new FrameIo(s, 15_000))
    })
    await new Promise<void>((r) => server.listen(0, HOST, () => r()))
    const port = (server.address() as { port: number }).port
    const client = connect({ host: HOST, port })
    client.on('error', () => undefined)
    await new Promise<void>((r) => client.once('connect', () => r()))
    client.write(Buffer.alloc(4 * 1024 * 1024))
    await new Promise((r) => setTimeout(r, 300))
    expect(sockets[0]!.bytesRead, 'paused long before the 4 MiB').toBeLessThan(512 * 1024)
    ios[0]!.discard()
    expect((await refusal(ios[0]!.readFrame(MAX_PLAIN))).message).toBe('Connexion fermée')
    await new Promise((r) => setTimeout(r, 300))
    expect(sockets[0]!.bytesRead, 'drained, not kept').toBeGreaterThan(512 * 1024)
    client.destroy()
    sockets[0]!.destroy()
    server.close()
  })

  it('records an IPv4 caller under its IPv4 address', async () => {
    expect(hostOf({ remoteAddress: '::ffff:192.168.1.20' })).toBe('192.168.1.20')
    expect(hostOf({ remoteAddress: '::FFFF:10.0.0.7' })).toBe('10.0.0.7')
    expect(hostOf({ remoteAddress: '192.168.1.20' })).toBe('192.168.1.20')
    expect(hostOf({ remoteAddress: 'fe80::1' })).toBe('fe80::1')
    expect(hostOf({ remoteAddress: '::ffff:c0a8:114' })).toBe('::ffff:c0a8:114')
    expect(hostOf({})).toBe('')
    const a = new Device('box')
    const b = new Device('phone')
    const h = createHousehold()
    a.store.h = h
    b.store.h = h
    const port = await node(a).serve(0)
    const nodeB = node(b)
    const portB = await nodeB.serve(0)
    await nodeB.syncWith(HOST, port)
    expect(a.store.seenPeers.get('phone'), 'as the server saw it').toEqual({
      host: HOST,
      port: portB
    })
    expect(b.store.seenPeers.get('box')).toEqual({ host: HOST, port })
  })

  it('starts one server when asked twice at once, and falls back when the port is taken', async () => {
    const n = node(new Device('box'))
    const [p1, p2] = await Promise.all([n.serve(0), n.serve(0)])
    expect(p1).toBe(p2)
    expect(n.port).toBe(p1)
    const other = node(new Device('pc'))
    const fallback = await other.serve(p1)
    expect(fallback).not.toBe(p1)
    expect(fallback).toBeGreaterThan(0)
  })

  it('counts the code as tried when the answer to its proof never comes', async () => {
    // A device that takes the proof and goes silent: it counted the try on its side.
    const server = createServer((s) => {
      const io = new FrameIo(s, 15_000)
      void (async () => {
        await io.readPlain()
        await io.writePlain({ t: 'pair', x: b64(new PakeSession('111111', false).message) })
        await io.readPlain()
        s.destroy()
      })().catch(() => undefined)
    })
    await new Promise<void>((r) => server.listen(0, HOST, () => r()))
    const port = (server.address() as { port: number }).port
    const b = new Device('phone')
    const e = await refusal(node(b).pair(HOST, port, '111111'))
    expect(e).toBeInstanceOf(PairError)
    expect((e as PairError).guessed).toBe(true)
    expect(b.store.h).toBeNull()
    // Cut before the proof was sent: not tried, another device may be.
    const early = createServer((s) => s.destroy())
    await new Promise<void>((r) => early.listen(0, HOST, () => r()))
    const e2 = await refusal(
      node(b).pair(HOST, (early.address() as { port: number }).port, '111111')
    )
    expect(e2 instanceof PairError && e2.guessed).toBe(false)
    server.close()
    early.close()
  })

  it('moves its cursor past records it can no longer read, without sending them as removals', async () => {
    const a = new Device('box')
    const h = createHousehold()
    a.store.h = h
    a.providers.data.set('acc', 'password')
    await a.engine.scan()
    // A device whose keychain was lost: its sealed records can't be opened.
    let lost = false
    const records = new MemoryRecordStore()
    const providers = new MapSource(SyncTypes.PROVIDER)
    const engine = new SyncEngine(
      records,
      [providers],
      () => 'pc',
      () => 5000,
      { seal: (p) => `sealed:${p}`, open: (s) => (lost ? null : s.replace(/^sealed:/, '')) }
    )
    const store = new MemStore({ id: 'pc', name: 'pc' })
    store.h = h
    providers.data.set('acc', 'newer password')
    providers.data.set('other', 'x')
    await engine.scan()
    lost = true
    const page = engine.since(0)
    expect(page.records, 'unreadable: not sent at all').toEqual([])
    expect(page.next).toBe(2)
    expect(page.full).toBe(false)
    // A page filled by unreadable rows is still a full page: there is more to ask for.
    expect(engine.since(0, 2)).toEqual({ records: [], next: 2, full: true })
    expect(engine.since(0, 1)).toEqual({ records: [], next: 1, full: true })
    const port = await node(a).serve(0)
    const pc = new SyncNode(store, engine, { allowLoopback: true })
    await pc.syncWith(HOST, port)
    expect(a.providers.data.get('acc'), 'neither changed nor removed').toBe('password')
    expect(a.providers.data.has('other')).toBe(false)
    expect(a.store.cursors.get('pc/e-pc'), 'the box knows it has seen up to there').toBe(2)
  })

  it('ends the connection on a frame longer than allowed, before reading it', async () => {
    const a = new Device('box')
    a.store.h = createHousehold()
    const port = await node(a).serve(0)
    const closed = await new Promise<boolean>((resolve) => {
      const s = connect({ host: HOST, port })
      s.once('connect', () => {
        const head = Buffer.alloc(4)
        head.writeInt32BE(MAX_PLAIN + 1, 0)
        s.write(head)
      })
      s.once('close', () => resolve(true))
      s.on('error', () => undefined)
      s.resume()
    })
    expect(closed).toBe(true)
  })

  it('refuses messages whose fields are of the wrong kind, as Android’s strict reader does', () => {
    expect(parseMsg('{"t":"pull","since":3}')).toEqual({ t: 'pull', since: 3 })
    expect(parseMsg('{"t":"pull","since":null,"unknown":1}')).toEqual({ t: 'pull' })
    expect(
      parseMsg('{"t":"push","records":[{"type":"a","key":"k","updatedAt":1,"origin":"o"}]}').records
    ).toEqual([{ type: 'a', key: 'k', value: null, updatedAt: 1, origin: 'o' }])
    for (const bad of [
      'not json',
      '[]',
      '{}',
      '{"t":1}',
      '{"t":"pull","since":"3"}',
      '{"t":"pull","since":1.5}',
      '{"t":"pull","since":1e300}',
      '{"t":"who","dev":{"id":"a"}}',
      '{"t":"who","dev":{"id":"a","name":"n","tv":"yes"}}',
      '{"t":"push","records":{}}',
      '{"t":"push","records":[{"type":"a","key":"k","value":1,"updatedAt":1,"origin":"o"}]}',
      '{"t":"push","records":[{"type":"a","key":"k","origin":"o"}]}'
    ]) {
      expect(() => parseMsg(bad), bad).toThrow(SyncError)
    }
  })

  it('reads standard base64 only', () => {
    expect(unb64('AAEC')?.equals(Buffer.from([0, 1, 2]))).toBe(true)
    expect(unb64('AAE=')?.equals(Buffer.from([0, 1]))).toBe(true)
    expect(unb64('AAE')?.equals(Buffer.from([0, 1]))).toBe(true)
    expect(unb64('AA_C')).toBeNull()
    expect(unb64('AA EC')).toBeNull()
    expect(unb64(undefined)).toBeNull()
  })

  it('agrees on the keys with the same code, and not with another', () => {
    const s = new PakeSession('123456', false)
    const c = new PakeSession('123456', true)
    const ks = s.keys(c.message)!
    const kc = c.keys(s.message)!
    expect(ks.clientConfirm().equals(kc.clientConfirm())).toBe(true)
    expect(ks.serverConfirm().equals(kc.serverConfirm())).toBe(true)
    expect(ks.enc.equals(kc.enc)).toBe(true)
    expect(ks.clientConfirm().equals(ks.serverConfirm())).toBe(false)
    const wrong = new PakeSession('654321', true)
    expect(
      s.keys(wrong.message)!.clientConfirm().equals(wrong.keys(s.message)!.clientConfirm())
    ).toBe(false)
    expect(s.keys(Buffer.alloc(256)), 'not a group element').toBeNull()
    expect(s.keys(Buffer.alloc(255, 1)), 'wrong length').toBeNull()
    const one = Buffer.alloc(256)
    one[255] = 1
    expect(s.keys(one), 'the identity').toBeNull()
    // Half the numbers are outside the prime-order group: squares (4, 9, 16) are in it,
    // and some small number is not.
    const small = (n: number): Buffer => {
      const b = Buffer.alloc(256)
      b[255] = n
      return b
    }
    for (const square of [4, 9, 16]) expect(s.keys(small(square)), `${square}`).not.toBeNull()
    const refused = [2, 3, 5, 6, 7, 10, 11, 13].filter((n) => s.keys(small(n)) === null)
    expect(refused.length, 'outside the prime-order group').toBeGreaterThan(0)
  })

  it('opens what it sealed, an empty message included, and nothing altered', () => {
    const key = Buffer.from(Array.from({ length: 32 }, (_, i) => i))
    expect(gcmOpen(key, gcmSeal(key, Buffer.alloc(0))).length).toBe(0)
    const box = gcmSeal(key, Buffer.from('hello'))
    expect(gcmOpen(key, box).toString()).toBe('hello')
    box[box.length - 1]! ^= 1
    expect(() => gcmOpen(key, box)).toThrow()
    expect(() => gcmOpen(key, Buffer.alloc(27))).toThrow()
  })

  it('takes home network addresses only', () => {
    for (const lan of [
      '192.168.1.20',
      '10.0.2.2',
      '172.20.0.5',
      '169.254.3.4',
      'fe80::1',
      'fe80::1%eth0',
      'fd12:3456::1',
      '::ffff:192.168.1.20',
      'fec0::1'
    ]) {
      expect(isLanAddress(lan), lan).toBe(true)
    }
    for (const out of [
      '8.8.8.8',
      '100.64.0.1',
      '2a01:cb00::1',
      '::ffff:8.8.8.8',
      '172.32.0.1',
      '172.15.0.1',
      '127.0.0.1',
      '::1',
      '::ffff:127.0.0.1',
      'example.org',
      '',
      '192.168.1',
      '0.0.0.0',
      '::'
    ]) {
      expect(isLanAddress(out), out).toBe(false)
    }
    expect(isLanAddress('127.0.0.1', true)).toBe(true)
    expect(isLanAddress('::1', true)).toBe(true)
    expect(isLanAddress('::ffff:127.0.0.1', true)).toBe(true)
  })
})
