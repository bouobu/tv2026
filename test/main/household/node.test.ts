/**
 * Two PC-side nodes talking over real sockets (loopback), case for case with the Android
 * app's `SyncTest.kt`. This proves the port agrees with itself; that it agrees with Android
 * is `vectors.test.ts` and the live exchange run from Gradle (`PcInteropTest.kt`).
 */
import { randomBytes } from 'node:crypto'
import { connect, createServer, type Server, type Socket } from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'
import { PakeSession, gcmOpen, gcmSeal, householdTag, type PakeKeys } from '@main/household/crypto'
import { SyncEngine } from '@main/household/engine'
import { isLanAddress } from '@main/household/lan'
import {
  SyncNode,
  createHousehold,
  hostOf,
  knownRefusal,
  type Household
} from '@main/household/node'
import { MemoryRecordStore, SyncTypes } from '@main/household/records'
import {
  FrameIo,
  MAX_PLAIN,
  NONCE_BYTES,
  PairError,
  SecureChannel,
  SyncError,
  b64,
  parseMsg,
  unb64,
  type Msg
} from '@main/household/wire'
import { Device, MapSource, MemStore } from './helpers'

const HOST = '127.0.0.1'
const nodes: SyncNode[] = []
const servers: Server[] = []
const sockets: Socket[] = []

function node(d: Device, options: ConstructorParameters<typeof SyncNode>[2] = {}): SyncNode {
  const n = new SyncNode(d.store, d.engine, { allowLoopback: true, ...options })
  nodes.push(n)
  return n
}

afterEach(() => {
  for (const n of nodes.splice(0)) n.stop()
  for (const s of sockets.splice(0)) s.destroy()
  for (const s of servers.splice(0)) s.close()
})

async function refusal(p: Promise<unknown>): Promise<Error> {
  try {
    await p
  } catch (e) {
    return e as Error
  }
  throw new Error('expected a refusal')
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

interface Call {
  socket: Socket
  io: FrameIo
  closed: Promise<void>
}

/** A caller that is not a node: frames written and read by hand. */
async function dial(port: number, allowHalfOpen = false): Promise<Call> {
  const socket = connect({ host: HOST, port, allowHalfOpen })
  sockets.push(socket)
  const closed = new Promise<void>((r) => socket.once('close', () => r()))
  const io = new FrameIo(socket, 5_000)
  await new Promise<void>((r) => socket.once('connect', () => r()))
  return { socket, io, closed }
}

/** A device that is not a node: `answer` speaks to each caller, which is then let go. */
async function fakeHost(
  answer: (io: FrameIo) => Promise<void>,
  timeoutMs = 5_000
): Promise<number> {
  const server = createServer((s) => {
    sockets.push(s)
    void answer(new FrameIo(s, timeoutMs))
      .catch(() => undefined)
      .finally(() => s.end())
  })
  servers.push(server)
  await new Promise<void>((r) => server.listen(0, HOST, () => r()))
  return (server.address() as { port: number }).port
}

/** A caller that sent its pairing message and holds the keys, its proof not yet given. */
async function offer(port: number, code: string): Promise<Call & { keys: PakeKeys }> {
  const call = await dial(port)
  const session = new PakeSession(code, true)
  await call.io.writePlain({ t: 'pair', x: b64(session.message) })
  const reply = await call.io.readPlain()
  return { ...call, keys: session.keys(unb64(reply.x)!)! }
}

/** Who joins, sealed as a joining device does. */
function describing(enc: Uint8Array, id: string): string {
  return b64(gcmSeal(enc, Buffer.from(JSON.stringify({ dev: { id, name: id }, port: 0 }), 'utf8')))
}

/** A household member that is not a node: the hello done, the channel open, nothing said yet. */
async function member(port: number, h: Household): Promise<Call & { ch: SecureChannel }> {
  const call = await dial(port)
  const nc = randomBytes(NONCE_BYTES)
  await call.io.writePlain({ t: 'hello', h: householdTag(h.id), n: b64(nc) })
  const hello = await call.io.readPlain()
  return { ...call, ch: new SecureChannel(call.io, h.key, nc, unb64(hello.n)!, true) }
}

/**
 * A household device that is not a node, its session open: both sides said who they are.
 * `answered`: the bytes it had received by then.
 */
async function session(
  port: number,
  h: Household,
  id: string
): Promise<Call & { ch: SecureChannel; answered: number }> {
  const call = await member(port, h)
  await call.ch.write({ t: 'who', dev: { id, name: id }, port: 0, epoch: `e-${id}` })
  expect((await call.ch.read()).t).toBe('who')
  return { ...call, answered: call.socket.bytesRead }
}

/** True when the other end closes `call` within `ms`. */
function gone(call: Call, ms = 1_000): Promise<boolean> {
  return Promise.race([call.closed.then(() => true), sleep(ms).then(() => false)])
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

  it('records what the joining device has before it is in the household', async () => {
    const a = new Device('box')
    const b = new Device('pc')
    const nodeA = node(a)
    const nodeB = node(b)
    const port = await nodeA.serve(0)
    nodeA.startPairing('111111', 60_000)
    // Watched on the PC before it ever met the household, and never looked at by the sync.
    b.progress.data.set('M|acc|1', 'watched here')
    let recordedAtJoin: string[] | null = null
    const join = b.store.join.bind(b.store)
    b.store.join = (h) => {
      recordedAtJoin = b.engine.since(0).records.map((r) => r.key)
      join(h)
    }
    await nodeB.pair(HOST, port, '111111')
    // From the moment it is in, a device of the household may send: an old removal or an
    // older value must find the PC's own record to be weighed against.
    expect(recordedAtJoin).toEqual(['M|acc|1'])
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

  it('counts a try when it starts, even if the caller leaves before its proof', async () => {
    const a = new Device('box')
    const b = new Device('phone')
    let closed = 0
    const nodeA = node(a, { onPairingClosed: () => closed++ })
    const port = await nodeA.serve(0)
    const shown = nodeA.startPairing('111111', 60_000)
    const replies: Msg[] = []
    for (let i = 0; i < 6; i++) {
      const call = await dial(port)
      await call.io.writePlain({ t: 'pair', x: b64(new PakeSession('111111', true).message) })
      replies.push(await call.io.readPlain())
      // Gone without a proof.
      call.socket.destroy()
      await call.closed
    }
    expect(replies.slice(0, 5).map((m) => m.t)).toEqual(['pair', 'pair', 'pair', 'pair', 'pair'])
    expect(replies[5]!.error).toBe("Code incorrect. Trop d'essais : demandez un nouveau code.")
    expect(shown.attempts).toBe(6)
    expect(nodeA.pairing).toBeNull()
    expect(closed).toBe(1)
    // The right code comes too late.
    const e = await refusal(node(b).pair(HOST, port, '111111'))
    expect(e.message).toBe("Aucun ajout d'appareil en cours sur cet appareil")
    expect(b.store.h).toBeNull()
    expect(a.store.h).toBeNull()
  })

  it('closes the code on the fifth wrong proof itself', async () => {
    const a = new Device('box')
    let closed = 0
    const nodeA = node(a, { onPairingClosed: () => closed++ })
    const nodeB = node(new Device('phone'))
    const port = await nodeA.serve(0)
    nodeA.startPairing('111111', 60_000)
    for (let i = 0; i < 4; i++) {
      expect((await refusal(nodeB.pair(HOST, port, `22222${i}`))).message).toBe('Code incorrect')
    }
    expect(nodeA.pairing, 'four wrong codes: still on show').not.toBeNull()
    expect(closed).toBe(0)
    const fifth = await refusal(nodeB.pair(HOST, port, '222224'))
    expect(fifth.message).toBe("Code incorrect. Trop d'essais : demandez un nouveau code.")
    expect((fifth as PairError).guessed).toBe(true)
    // No sixth caller needed to take it off show.
    expect(nodeA.pairing).toBeNull()
    expect(closed).toBe(1)
  })

  it('drops a caller from outside the home network before reading anything', async () => {
    const a = new Device('box')
    // Loopback not allowed: a loopback caller is outside the home network.
    const nodeA = node(a, { allowLoopback: false })
    const port = await nodeA.serve(0)
    const shown = nodeA.startPairing('111111', 60_000)
    const call = await dial(port)
    await call.io
      .writePlain({ t: 'pair', x: b64(new PakeSession('111111', true).message) })
      .catch(() => undefined)
    expect(await refusal(call.io.readPlain())).toBeInstanceOf(Error)
    await call.closed
    expect(call.socket.bytesRead, 'nothing answered').toBe(0)
    expect(shown.attempts, 'nothing read: no try counted').toBe(0)
    expect(nodeA.pairing).toBe(shown)
  })

  it('cuts a caller that stays connected, about two seconds after its answer', async () => {
    const port = await node(new Device('box')).serve(0)
    // Its end is never closed, and it keeps sending.
    const call = await dial(port, true)
    await call.io.writePlain({ t: 'pair', x: 'AAAA' })
    expect((await call.io.readPlain()).error, 'answered first').toBe(
      "Aucun ajout d'appareil en cours sur cet appareil"
    )
    const answered = Date.now()
    const chatter = setInterval(() => call.socket.write(Buffer.alloc(64)), 100)
    const cut = await Promise.race([call.closed.then(() => Date.now()), sleep(3_500).then(() => 0)])
    clearInterval(chatter)
    expect(cut, 'cut by the device, not left open').toBeGreaterThan(0)
    expect(cut - answered, 'not at once: the answer had time to arrive').toBeGreaterThan(1_000)
  })

  it('joins nothing when the device showing the code fails its own proof', async () => {
    const invitation = (key: Buffer): Buffer =>
      Buffer.from(
        JSON.stringify({ h: 'home', key: b64(key), dev: { id: 'box', name: 'box' } }),
        'utf8'
      )
    // A device that knows the code and answers the joiner's proof with `answer`.
    const host = (answer: (keys: PakeKeys) => Msg): Promise<number> =>
      fakeHost(async (io) => {
        const first = await io.readPlain()
        const session = new PakeSession('111111', false)
        const keys = session.keys(unb64(first.x)!)!
        await io.writePlain({ t: 'pair', x: b64(session.message) })
        await io.readPlain()
        await io.writePlain(answer(keys))
      })
    const cases: { name: string; message: string; answer: (keys: PakeKeys) => Msg }[] = [
      {
        name: 'a wrong proof',
        message: 'Code incorrect',
        answer: (keys) => ({
          t: 'pair',
          c: b64(Buffer.alloc(32, 1)),
          box: b64(gcmSeal(keys.enc, invitation(Buffer.alloc(32, 5))))
        })
      },
      {
        name: 'an invitation sealed with another key',
        message: 'Échange invalide',
        answer: (keys) => ({
          t: 'pair',
          c: b64(keys.serverConfirm()),
          box: b64(gcmSeal(Buffer.alloc(32, 9), invitation(Buffer.alloc(32, 5))))
        })
      },
      {
        name: 'a household key that is not 32 bytes',
        message: 'Échange invalide',
        answer: (keys) => ({
          t: 'pair',
          c: b64(keys.serverConfirm()),
          box: b64(gcmSeal(keys.enc, invitation(Buffer.alloc(16, 5))))
        })
      }
    ]
    for (const c of cases) {
      const b = new Device('phone')
      const e = await refusal(node(b).pair(HOST, await host(c.answer), '111111'))
      expect(e.message, c.name).toBe(c.message)
      expect((e as PairError).guessed, c.name).toBe(true)
      expect(b.store.h, c.name).toBeNull()
      expect(b.store.seenPeers.size, c.name).toBe(0)
    }
    // The same stand-in answering properly is joined: the refusals above are for those faults.
    const b = new Device('phone')
    const port = await host((keys) => ({
      t: 'pair',
      c: b64(keys.serverConfirm()),
      box: b64(gcmSeal(keys.enc, invitation(Buffer.alloc(32, 5))))
    }))
    expect((await node(b).pair(HOST, port, '111111')).id).toBe('box')
    expect(b.store.h).toEqual({ id: 'home', key: Buffer.alloc(32, 5) })
  })

  it('holds the first sealed message to 16 KiB, and takes longer ones once the key is proven', async () => {
    const a = new Device('box')
    const h = createHousehold()
    a.store.h = h
    const bodies: number[] = []
    const port = await node(a, {
      onCommand: (_from, body) => {
        bodies.push(body.length)
        return null
      }
    }).serve(0)
    // Too long before anything is proven: not read, not answered.
    const big = await member(port, h)
    await big.ch
      .write({ t: 'who', dev: { id: 'phone', name: 'x'.repeat(MAX_PLAIN) }, port: 0, epoch: 'e' })
      .catch(() => undefined)
    expect(await refusal(big.ch.read())).toBeInstanceOf(Error)
    expect(a.store.seenPeers.size, 'not taken as a household device').toBe(0)
    // The same length after a first message that proves the key: taken.
    const ok = await member(port, h)
    await ok.ch.write({ t: 'who', dev: { id: 'phone', name: 'phone' }, port: 0, epoch: 'e' })
    expect((await ok.ch.read()).t).toBe('who')
    await ok.ch.write({ t: 'command', body: 'x'.repeat(4 * MAX_PLAIN) })
    expect(await ok.ch.read()).toEqual({ t: 'ok' })
    expect(bodies).toEqual([4 * MAX_PLAIN])
  })

  it('saves its cursor after each page, so a cut connection does not start over', async () => {
    const b = new Device('phone')
    const h = createHousehold()
    b.store.h = h
    // A device that gives one page, says there is more, and is cut at the next request.
    const port = await fakeHost(async (io) => {
      const hello = await io.readPlain()
      const ns = randomBytes(NONCE_BYTES)
      await io.writePlain({ t: 'hello', n: b64(ns) })
      const ch = new SecureChannel(io, h.key, unb64(hello.n)!, ns, false)
      await ch.read()
      await ch.write({ t: 'who', dev: { id: 'box', name: 'box' }, port: 0, epoch: 'e1', cursor: 0 })
      await ch.read()
      await ch.write({
        t: 'records',
        records: [
          { type: SyncTypes.PROGRESS, key: 'k', value: 'v', updatedAt: 5000, origin: 'box' }
        ],
        next: 7,
        more: true
      })
      await ch.read()
    })
    expect(await refusal(node(b).syncWith(HOST, port))).toBeInstanceOf(Error)
    expect(b.progress.data.get('k'), 'the first page was taken in').toBe('v')
    expect(b.store.cursors.get('box/e1'), 'and is not asked for again').toBe(7)
  })

  it('says so when another device pushes records that change something', async () => {
    const a = new Device('box')
    const b = new Device('phone')
    const h = createHousehold()
    a.store.h = h
    b.store.h = h
    let merged = 0
    const port = await node(a, { onMerged: () => merged++ }).serve(0)
    const nodeB = node(b)
    // Nothing to take in: nothing said.
    await nodeB.syncWith(HOST, port)
    expect(merged).toBe(0)
    b.progress.data.set('k', 'from the phone')
    await b.engine.scan()
    await nodeB.syncWith(HOST, port)
    expect(a.progress.data.get('k')).toBe('from the phone')
    expect(merged).toBe(1)
    await nodeB.syncWith(HOST, port)
    expect(merged, 'nothing new the third time').toBe(1)
  })

  it('refuses a joiner whose description is missing or unreadable, and keeps the code', async () => {
    const a = new Device('box')
    const joined: string[] = []
    const nodeA = node(a, { onPaired: (dev) => joined.push(dev.id) })
    const port = await nodeA.serve(0)
    const shown = nodeA.startPairing('111111', 60_000)
    const boxes: ((enc: Buffer) => string | undefined)[] = [
      // Missing.
      () => undefined,
      // Sealed with another key.
      () => describing(Buffer.alloc(32, 9), 'phone'),
      // Readable, but no device in it.
      (enc) => b64(gcmSeal(enc, Buffer.from(JSON.stringify({ port: 0 }), 'utf8')))
    ]
    for (const [i, make] of boxes.entries()) {
      const call = await offer(port, '111111')
      const box = make(call.keys.enc)
      const confirm: Msg = { t: 'confirm', c: b64(call.keys.clientConfirm()) }
      if (box !== undefined) confirm.box = box
      await call.io.writePlain(confirm)
      expect(await call.io.readPlain(), `case ${i}`).toEqual({
        t: 'error',
        error: 'Échange invalide'
      })
      call.socket.destroy()
      await call.closed
    }
    expect(joined).toEqual([])
    expect(a.store.h).toBeNull()
    expect(a.store.seenPeers.size).toBe(0)
    expect(nodeA.pairing, 'still on show').toBe(shown)
    expect(shown.done).toBe(false)
    // The code still works for a device that says who it is.
    const b = new Device('phone')
    expect((await node(b).pair(HOST, port, '111111')).id).toBe('box')
    expect(joined).toEqual(['phone'])
  })

  it('lets one device in when two prove the same code at once', async () => {
    const a = new Device('box')
    const joined: string[] = []
    const nodeA = node(a, { onPaired: (dev) => joined.push(dev.id) })
    const port = await nodeA.serve(0)
    nodeA.startPairing('111111', 60_000)
    // Both are past the first message before either gives its proof.
    const first = await offer(port, '111111')
    const second = await offer(port, '111111')
    await first.io.writePlain({
      t: 'confirm',
      c: b64(first.keys.clientConfirm()),
      box: describing(first.keys.enc, 'phone')
    })
    expect((await first.io.readPlain()).t).toBe('pair')
    await second.io.writePlain({
      t: 'confirm',
      c: b64(second.keys.clientConfirm()),
      box: describing(second.keys.enc, 'tablet')
    })
    expect(await second.io.readPlain()).toEqual({ t: 'error', error: 'Code déjà utilisé' })
    expect(joined).toEqual(['phone'])
    expect(a.store.seenPeers.has('tablet')).toBe(false)
  })

  it('gives up on a caller that goes silent in the middle of a message', async () => {
    let seen: (e: Error) => void = () => undefined
    const failure = new Promise<Error>((r) => (seen = r))
    // The node reads with a 15 s limit; the same reader is given 200 ms here.
    const port = await fakeHost(async (io) => seen(await refusal(io.readFrame(MAX_PLAIN))), 200)
    const call = await dial(port)
    const head = Buffer.alloc(4)
    head.writeInt32BE(10, 0)
    // Ten bytes announced, four sent, then nothing.
    call.socket.write(Buffer.concat([head, Buffer.from('half')]))
    expect((await failure).message).toBe('Délai dépassé')
  })

  it('refuses a random number of the wrong length, from a caller and from the device called', async () => {
    const a = new Device('box')
    const h = createHousehold()
    a.store.h = h
    const port = await node(a).serve(0)
    // As the device called: no answer, the connection ended.
    const short = await dial(port)
    await short.io.writePlain({ t: 'hello', h: householdTag(h.id), n: b64(Buffer.alloc(8, 1)) })
    expect((await refusal(short.io.readPlain())).message).toBe('Connexion fermée')
    expect(short.socket.bytesRead).toBe(0)
    // The right length is answered.
    const right = await dial(port)
    await right.io.writePlain({
      t: 'hello',
      h: householdTag(h.id),
      n: b64(Buffer.alloc(NONCE_BYTES, 1))
    })
    expect(unb64((await right.io.readPlain()).n)?.length).toBe(NONCE_BYTES)
    // As the caller: a device answering with a short one is left before anything is sent sealed.
    let sealed = 0
    const fake = await fakeHost(async (io) => {
      await io.readPlain()
      await io.writePlain({ t: 'hello', n: b64(Buffer.alloc(8, 1)) })
      await io.readFrame(MAX_PLAIN)
      sealed++
    })
    const b = new Device('phone')
    b.store.h = h
    expect((await refusal(node(b).syncWith(HOST, fake))).message).toBe('Échange invalide')
    expect(sealed).toBe(0)
  })

  it('refuses a sealed message that was altered, or sent a second time', async () => {
    const key = Buffer.alloc(32, 3)
    const nc = Buffer.alloc(NONCE_BYTES, 1)
    const ns = Buffer.alloc(NONCE_BYTES, 2)
    // What a household device seals, kept instead of sent.
    const frames: Buffer[] = []
    const out = {
      writeFrame: (b: Uint8Array) => Promise.resolve(void frames.push(Buffer.from(b)))
    } as unknown as FrameIo
    const sender = new SecureChannel(out, key, nc, ns, true)
    await sender.write({ t: 'pull', since: 1 })
    await sender.write({ t: 'pull', since: 2 })
    // A reader at the other end of a new connection, given `given` frame by frame.
    const reader = (given: Buffer[]): SecureChannel => {
      const queue = [...given]
      const io = { readFrame: () => Promise.resolve(queue.shift()!) } as unknown as FrameIo
      return new SecureChannel(io, key, nc, ns, false)
    }
    const intact = reader([frames[0]!, frames[1]!])
    expect(await intact.read()).toEqual({ t: 'pull', since: 1 })
    expect(await intact.read()).toEqual({ t: 'pull', since: 2 })
    // One bit changed, in the content or in its tag.
    for (const at of [0, frames[0]!.length - 1]) {
      const altered = Buffer.from(frames[0]!)
      altered[at]! ^= 1
      expect((await refusal(reader([altered]).read())).message, `byte ${at}`).toBe(
        'Pas de la même maison'
      )
    }
    // The same message twice.
    const replayed = reader([frames[0]!, frames[0]!])
    expect(await replayed.read()).toEqual({ t: 'pull', since: 1 })
    expect((await refusal(replayed.read())).message).toBe('Pas de la même maison')
  })

  it('cuts what devices hold open, once what is being handled is done, and answers the next caller', async () => {
    const a = new Device('box')
    const h = createHousehold()
    a.store.h = h
    const nodeA = node(a)
    const port = await nodeA.serve(0)
    const idle = await session(port, h, 'phone')
    const busy = await session(port, h, 'tablet')
    // A push whose merge is held in the middle.
    let release: () => void = () => undefined
    const hold = new Promise<void>((r) => (release = r))
    let merging = false
    const merge = a.engine.merge.bind(a.engine)
    a.engine.merge = async (records) => {
      merging = true
      await hold
      return merge(records)
    }
    await busy.ch.write({
      t: 'push',
      records: [
        { type: SyncTypes.PROGRESS, key: 'k', value: 'v', updatedAt: 5000, origin: 'tablet' }
      ],
      next: 1
    })
    while (!merging) await sleep(5)

    let cut = false
    const cutting = nodeA.cut().then(() => (cut = true))
    expect(await gone(idle), 'the one that was only waiting is cut at once').toBe(true)
    await sleep(50)
    expect(cut, 'not done while a connection is still handled').toBe(false)
    release()
    await cutting
    expect(a.progress.data.get('k'), 'what was begun ended before the cut returned').toBe('v')
    expect(await gone(busy)).toBe(true)

    // The server itself goes on: a later caller is served as usual.
    const b = new Device('pc')
    b.store.h = h
    expect((await node(b).syncWith(HOST, port)).id).toBe('box')
    expect(b.progress.data.get('k')).toBe('v')
  })

  it('cuts the connections it is answering when it stops, and takes no more', async () => {
    const a = new Device('box')
    const h = createHousehold()
    a.store.h = h
    const nodeA = node(a)
    const port = await nodeA.serve(0)
    const held = await session(port, h, 'phone')
    const silent = await dial(port)
    nodeA.stop()
    expect(await gone(held), 'a session of the household').toBe(true)
    expect(await gone(silent), 'a caller that had said nothing yet').toBe(true)
    expect(await refusedAt(port), 'no longer listening').toBe(true)
  })

  it('ends a session when the household was left or changed under it', async () => {
    const a = new Device('box')
    const h = createHousehold()
    a.store.h = h
    a.progress.data.set('M|acc|1', 'film')
    await a.engine.scan()
    let merged = 0
    const port = await node(a, { onMerged: () => merged++ }).serve(0)
    const pusher = await session(port, h, 'phone')
    const puller = await session(port, h, 'phone')
    // While in the household the session gives what it holds.
    await puller.ch.write({ t: 'pull', since: 0 })
    expect((await puller.ch.read()).records?.map((r) => r.key)).toEqual(['M|acc|1'])
    const held = a.records.since(0, 10)

    // Left, the connection not cut: a removal pushed on it is not taken, and not answered.
    a.store.h = null
    await pusher.ch.write({
      t: 'push',
      records: [
        { type: SyncTypes.PROGRESS, key: 'M|acc|1', value: null, updatedAt: 9000, origin: 'phone' }
      ],
      next: 7
    })
    expect((await refusal(pusher.ch.read())).message, 'no ok').toBe('Connexion fermée')
    await pusher.closed
    expect(pusher.socket.bytesRead, 'nothing answered after the who').toBe(pusher.answered)
    expect(a.progress.data.get('M|acc|1')).toBe('film')
    expect(a.records.since(0, 10)).toEqual(held)
    expect(a.store.cursors.size, 'its cursor is not moved either').toBe(0)
    expect(merged).toBe(0)

    // In another household by now: nothing is given on the old connection.
    a.store.h = createHousehold()
    const before = puller.socket.bytesRead
    await puller.ch.write({ t: 'pull', since: 0 })
    expect((await refusal(puller.ch.read())).message, 'no records').toBe('Connexion fermée')
    await puller.closed
    expect(puller.socket.bytesRead).toBe(before)
  })

  it('gives the household of a code to nobody once it is in another household', async () => {
    // In another household before the proof arrives: refused before anything is prepared.
    const a = new Device('box')
    const joined: string[] = []
    const nodeA = node(a, { onPaired: (dev) => joined.push(dev.id) })
    const port = await nodeA.serve(0)
    const shown = nodeA.startPairing('111111', 60_000)
    const other = createHousehold()
    a.store.h = other
    let scans = 0
    const snapshot = a.progress.snapshot.bind(a.progress)
    a.progress.snapshot = () => {
      scans++
      return snapshot()
    }
    const b = new Device('phone')
    const e = await refusal(node(b).pair(HOST, port, '111111'))
    expect(e.message).toBe("Déjà associé à d'autres appareils")
    expect((e as PairError).guessed).toBe(true)
    expect(b.store.h, 'nobody joins').toBeNull()
    expect(a.store.h, 'its household is the one it had').toBe(other)
    expect(a.store.seenPeers.size).toBe(0)
    expect(joined).toEqual([])
    expect(scans, 'refused before its data is read').toBe(0)
    expect(nodeA.pairing, 'the code is not spent').toBe(shown)
    expect(shown.done).toBe(false)

    // In another household while its data is being read, after the proof was accepted.
    const c = new Device('tv')
    const nodeC = node(c, { onPaired: (dev) => joined.push(dev.id) })
    const portC = await nodeC.serve(0)
    nodeC.startPairing('222222', 60_000)
    const late = createHousehold()
    c.progress.snapshot = () => {
      c.store.h = late
      return new Map()
    }
    const d = new Device('tablet')
    const e2 = await refusal(node(d).pair(HOST, portC, '222222'))
    expect(e2.message).toBe("Déjà associé à d'autres appareils")
    expect(d.store.h).toBeNull()
    expect(c.store.h).toBe(late)
    expect(c.store.seenPeers.size).toBe(0)
    expect(joined).toEqual([])
  })

  it('does not join a household from inside another one', async () => {
    const a = new Device('box')
    const nodeA = node(a)
    const port = await nodeA.serve(0)
    nodeA.startPairing('111111', 60_000)
    const b = new Device('phone')
    const mine = createHousehold()
    b.store.h = mine
    const e = await refusal(node(b).pair(HOST, port, '111111'))
    expect(e).toBeInstanceOf(PairError)
    expect(e.message).toBe("Déjà associé à d'autres appareils")
    expect((e as PairError).guessed, 'the code was spent').toBe(true)
    expect(b.store.h, 'still in its own household').toBe(mine)
    expect(b.store.seenPeers.size, 'the other device is not one of its own').toBe(0)
  })

  it('shows only the app’s own refusals, never a text chosen by a device that proved nothing', async () => {
    const refused = "Refusé par l'autre appareil"
    const foreign = 'Mise à jour requise : ouvrez http://example.invalid'
    for (const own of [
      "Aucun ajout d'appareil en cours sur cet appareil",
      "Code incorrect. Trop d'essais : demandez un nouveau code.",
      'Code incorrect',
      'Code déjà utilisé',
      'Échange invalide',
      'Pas de la même maison',
      "Déjà associé à d'autres appareils"
    ]) {
      expect(knownRefusal(own)).toBe(own)
    }
    for (const other of [
      foreign,
      '',
      'code incorrect',
      'Code incorrect ',
      'Code incorrect\n' + foreign
    ])
      expect(knownRefusal(other), other).toBe(refused)

    // Pairing, refused at the first message.
    const b = new Device('phone')
    const first = await fakeHost(async (io) => {
      await io.readPlain()
      await io.writePlain({ t: 'error', error: foreign })
    })
    const e1 = await refusal(node(b).pair(HOST, first, '111111'))
    expect(e1).toBeInstanceOf(PairError)
    expect(e1.message).toBe(refused)
    expect((e1 as PairError).guessed).toBe(false)

    // Pairing, refused after the proof (a device that doesn't know the code can do this too).
    const answering = (error: string): Promise<number> =>
      fakeHost(async (io) => {
        await io.readPlain()
        await io.writePlain({ t: 'pair', x: b64(new PakeSession('999999', false).message) })
        await io.readPlain()
        await io.writePlain({ t: 'error', error })
      })
    const e2 = await refusal(node(b).pair(HOST, await answering(foreign), '111111'))
    expect(e2.message).toBe(refused)
    expect((e2 as PairError).guessed).toBe(true)
    // One of the app's own is shown as it is.
    const e3 = await refusal(node(b).pair(HOST, await answering('Code déjà utilisé'), '111111'))
    expect(e3.message).toBe('Code déjà utilisé')
    expect(b.store.h).toBeNull()

    // A sync, refused at the hello.
    const hello = await fakeHost(async (io) => {
      await io.readPlain()
      await io.writePlain({ t: 'error', error: foreign })
    })
    b.store.h = createHousehold()
    const e4 = await refusal(node(b).syncWith(HOST, hello))
    expect(e4).toBeInstanceOf(SyncError)
    expect(e4.message).toBe(refused)
  })
})
