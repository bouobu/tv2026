/**
 * « Appareils de la maison » — what goes on the wire, as the Android app writes and reads
 * it (`SyncNode.kt`): frames of a 4-byte big-endian length then that many bytes; a frame is
 * one JSON message, in clear during pairing and the first hello, then AES-256-GCM under
 * session keys only household members can derive.
 *
 * Android reads these messages with a strict parser: a field of the wrong kind ends the
 * connection. The same is done here, by hand.
 */

import type { Socket } from 'node:net'
import { gcmOpenWith, gcmSealWith, hmac } from './crypto'
import type { SyncRecord } from './records'

/** Clear messages and the first sealed one (the peer hasn't proven anything yet). */
export const MAX_PLAIN = 16 * 1024
export const MAX_FRAME = 16 * 1024 * 1024
export const NONCE_BYTES = 16

/** A refusal with a message for the person (the Android app's own wording). */
export class SyncError extends Error {}

/**
 * Pairing refused. `guessed`: the code was tried (this device sent its proof) — so no other
 * device is tried with the same code.
 */
export class PairError extends SyncError {
  constructor(
    message: string,
    readonly guessed: boolean
  ) {
    super(message)
  }
}

export interface DeviceInfo {
  id: string
  name: string
  tv?: boolean
}

export interface Msg {
  t: string
  h?: string
  n?: string
  x?: string
  c?: string
  box?: string
  dev?: DeviceInfo
  port?: number
  epoch?: string
  since?: number
  cursor?: number
  records?: SyncRecord[]
  next?: number
  more?: boolean
  /** A command's content (Sur la TV), JSON. */
  body?: string
  error?: string
}

const INVALID = 'Échange invalide'

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}

function optional<T>(v: unknown, check: (x: unknown) => x is T): T | undefined {
  if (v === undefined || v === null) return undefined
  if (!check(v)) throw new SyncError(INVALID)
  return v
}

const isString = (x: unknown): x is string => typeof x === 'string'
const isBoolean = (x: unknown): x is boolean => typeof x === 'boolean'
/** A whole number JavaScript holds exactly (Android's are 64-bit; none here comes near). */
const isWhole = (x: unknown): x is number => typeof x === 'number' && Number.isSafeInteger(x)
const isPort = (x: unknown): x is number => isWhole(x) && x >= -2147483648 && x <= 2147483647

export function parseDevice(v: unknown): DeviceInfo {
  if (!isObject(v) || !isString(v.id) || !isString(v.name)) throw new SyncError(INVALID)
  const tv = optional(v.tv, isBoolean)
  return tv === undefined ? { id: v.id, name: v.name } : { id: v.id, name: v.name, tv }
}

function parseRecord(v: unknown): SyncRecord {
  if (
    !isObject(v) ||
    !isString(v.type) ||
    !isString(v.key) ||
    !isWhole(v.updatedAt) ||
    !isString(v.origin)
  ) {
    throw new SyncError(INVALID)
  }
  return {
    type: v.type,
    key: v.key,
    value: optional(v.value, isString) ?? null,
    updatedAt: v.updatedAt,
    origin: v.origin
  }
}

/** Reads one JSON value; a text that isn't JSON is refused like any other bad message. */
export function parseJson(text: string): unknown {
  try {
    return JSON.parse(text) as unknown
  } catch {
    throw new SyncError(INVALID)
  }
}

export function parseMsg(text: string): Msg {
  const v = parseJson(text)
  if (!isObject(v) || !isString(v.t)) throw new SyncError(INVALID)
  const m: Msg = { t: v.t }
  const set = <K extends keyof Msg>(k: K, value: Msg[K] | undefined): void => {
    if (value !== undefined) m[k] = value
  }
  set('h', optional(v.h, isString))
  set('n', optional(v.n, isString))
  set('x', optional(v.x, isString))
  set('c', optional(v.c, isString))
  set('box', optional(v.box, isString))
  if (v.dev !== undefined && v.dev !== null) m.dev = parseDevice(v.dev)
  set('port', optional(v.port, isPort))
  set('epoch', optional(v.epoch, isString))
  set('since', optional(v.since, isWhole))
  set('cursor', optional(v.cursor, isWhole))
  if (v.records !== undefined && v.records !== null) {
    if (!Array.isArray(v.records)) throw new SyncError(INVALID)
    m.records = v.records.map(parseRecord)
  }
  set('next', optional(v.next, isWhole))
  set('more', optional(v.more, isBoolean))
  set('body', optional(v.body, isString))
  set('error', optional(v.error, isString))
  return m
}

/** Absent rather than null, as Android writes it (and reads either). */
export function encodeMsg(m: Msg): Buffer {
  const records = m.records?.map((r) => {
    const { value, ...rest } = r
    return value === null ? rest : { ...rest, value }
  })
  return Buffer.from(JSON.stringify(records ? { ...m, records } : m), 'utf8')
}

export function b64(b: Uint8Array): string {
  return Buffer.from(b).toString('base64')
}

/** Standard base64 only; null for anything else. */
export function unb64(s: string | undefined): Buffer | null {
  if (s === undefined || !/^[A-Za-z0-9+/]*={0,2}$/.test(s)) return null
  const out = Buffer.from(s, 'base64')
  return out.toString('base64').replace(/=+$/, '') === s.replace(/=+$/, '') ? out : null
}

/**
 * Frames in and out of one connection. Reading is bounded: a frame longer than the caller
 * allows ends the connection before its bytes are taken in, and a peer sending more than the
 * frame being read allows is paused (16 KiB until it has proven the household key).
 */
export class FrameIo {
  private chunks: Buffer[] = []
  private buffered = 0
  private failure: Error | null = null
  private waiting: (() => void) | null = null
  /** Bytes kept before the peer is paused: the largest frame the reader last asked for. */
  private allowed = MAX_PLAIN + 4
  private discarding = false

  constructor(
    private readonly socket: Socket,
    timeoutMs: number
  ) {
    socket.setTimeout(timeoutMs, () => socket.destroy(new SyncError('Délai dépassé')))
    socket.on('data', (chunk: Buffer) => {
      if (this.discarding) return
      this.chunks.push(chunk)
      this.buffered += chunk.length
      if (this.buffered > this.allowed) socket.pause()
      this.wake()
    })
    socket.on('error', (e) => this.fail(e))
    socket.on('close', () => this.fail(new SyncError('Connexion fermée')))
  }

  /** Nothing more is read: what is held is dropped, and what still arrives is not kept. */
  discard(): void {
    this.discarding = true
    this.chunks = []
    this.buffered = 0
    this.fail(new SyncError('Connexion fermée'))
    this.socket.resume()
  }

  private fail(e: Error): void {
    this.failure ??= e
    this.wake()
  }

  private wake(): void {
    const w = this.waiting
    this.waiting = null
    w?.()
  }

  private async take(n: number): Promise<Buffer> {
    while (this.buffered < n) {
      if (this.failure) throw this.failure
      await new Promise<void>((resolve) => {
        this.waiting = resolve
      })
    }
    const all = this.chunks.length === 1 ? this.chunks[0]! : Buffer.concat(this.chunks)
    const rest = all.subarray(n)
    this.chunks = rest.length > 0 ? [rest] : []
    this.buffered = rest.length
    if (this.buffered <= this.allowed) this.socket.resume()
    return all.subarray(0, n)
  }

  async readFrame(max: number): Promise<Buffer> {
    // A peer that hasn't proven the key is read `MAX_PLAIN` at a time, and held to it.
    this.allowed = max + 4
    if (this.buffered <= this.allowed) this.socket.resume()
    const n = (await this.take(4)).readInt32BE(0)
    if (n < 0 || n > max) throw new SyncError('Message trop long')
    return this.take(n)
  }

  writeFrame(b: Uint8Array): Promise<void> {
    const head = Buffer.alloc(4)
    head.writeInt32BE(b.length, 0)
    return new Promise((resolve, reject) => {
      if (this.failure || this.socket.destroyed)
        return reject(this.failure ?? new SyncError('Connexion fermée'))
      this.socket.write(Buffer.concat([head, b]), (e) => (e ? reject(e) : resolve()))
    })
  }

  writePlain(m: Msg): Promise<void> {
    return this.writeFrame(encodeMsg(m))
  }

  async readPlain(): Promise<Msg> {
    return parseMsg((await this.readFrame(MAX_PLAIN)).toString('utf8'))
  }
}

/** Session keys from the household key and both sides' random numbers; a counter per direction. */
export class SecureChannel {
  private readonly sendKey: Buffer
  private readonly recvKey: Buffer
  private sent = 0n
  private received = 0n

  constructor(
    private readonly io: FrameIo,
    householdKey: Uint8Array,
    nc: Uint8Array,
    ns: Uint8Array,
    client: boolean
  ) {
    const base = hmac(
      householdKey,
      Buffer.concat([Buffer.from('tv2026-session-v1', 'utf8'), nc, ns])
    )
    this.sendKey = hmac(base, client ? 'c2s' : 's2c')
    this.recvKey = hmac(base, client ? 's2c' : 'c2s')
  }

  /** Never reused: the counter only goes up, and the keys are new for each connection. */
  private static nonce(counter: bigint): Buffer {
    const b = Buffer.alloc(12)
    b.writeBigUInt64BE(counter, 4)
    return b
  }

  write(m: Msg): Promise<void> {
    return this.io.writeFrame(
      gcmSealWith(this.sendKey, SecureChannel.nonce(this.sent++), encodeMsg(m))
    )
  }

  async read(max = MAX_FRAME): Promise<Msg> {
    const frame = await this.io.readFrame(max)
    let plain: Buffer
    try {
      plain = gcmOpenWith(this.recvKey, SecureChannel.nonce(this.received++), frame)
    } catch {
      throw new SyncError('Pas de la même maison')
    }
    return parseMsg(plain.toString('utf8'))
  }
}
