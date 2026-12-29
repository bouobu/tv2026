/**
 * « Appareils de la maison » — the cryptography of the protocol the Android app speaks
 * (`android/…/core/sync/SyncCrypto.kt`, the reference: every constant and byte layout here
 * is that file's, and `test/vectors/household-sync.json` holds both sides to it).
 *
 * Pairing with a 6-digit code is SPAKE2 in the RFC 3526 2048-bit group: someone watching the
 * network learns nothing, and someone taking part can try one code per attempt.
 */

import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  randomBytes,
  timingSafeEqual
} from 'node:crypto'

const P = BigInt(
  '0x' +
    'FFFFFFFFFFFFFFFFC90FDAA22168C234C4C6628B80DC1CD129024E088A67CC74020BBEA63B139B22514A08798E3404DD' +
    'EF9519B3CD3A431B302B0A6DF25F14374FE1356D6D51C245E485B576625E7EC6F44C42E9A637ED6B0BFF5CB6F406B7ED' +
    'EE386BFB5A899FA5AE9F24117C4B1FE649286651ECE45B3DC2007CB8A163BF0598DA48361C55D39A69163FA8FD24CF5F' +
    '83655D23DCA3AD961C62F356208552BB9ED529077096966D670C354E4ABC9804F1746C08CA18217C32905E462E36CE3B' +
    'E39E772C180E86039B2783A2EC07A28FB5C55DF06F4C52C9DE2BCBF6955817183995497CEA956AE515D2261898FA0510' +
    '15728E5A8AACAA68FFFFFFFFFFFFFFFF'
)
const Q = P >> 1n
const G = 4n
/** Bytes of a group element on the wire. */
export const PAKE_MESSAGE_BYTES = 256

export function sha256(data: Uint8Array): Buffer {
  return createHash('sha256').update(data).digest()
}

export function hmac(key: Uint8Array, data: Uint8Array | string): Buffer {
  return createHmac('sha256', key).update(data).digest()
}

export function constantEquals(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && timingSafeEqual(a, b)
}

function toBig(bytes: Uint8Array): bigint {
  return bytes.length === 0 ? 0n : BigInt('0x' + Buffer.from(bytes).toString('hex'))
}

/** Big-endian, exactly [PAKE_MESSAGE_BYTES] long (values here are below P, so they fit). */
function encode(v: bigint): Buffer {
  return Buffer.from(v.toString(16).padStart(PAKE_MESSAGE_BYTES * 2, '0'), 'hex')
}

function modPow(base: bigint, exponent: bigint, modulus: bigint): bigint {
  let result = 1n
  let b = base % modulus
  let e = exponent
  while (e > 0n) {
    if (e & 1n) result = (result * b) % modulus
    b = (b * b) % modulus
    e >>= 1n
  }
  return result
}

/** Generators nobody knows the logarithm of: hashes, squared into the prime-order group. */
function hashToGroup(label: string): bigint {
  const out = Buffer.alloc(PAKE_MESSAGE_BYTES + 32)
  for (let i = 0; i < out.length / 32; i++)
    sha256(Buffer.from(`${label}|${i}`, 'utf8')).copy(out, i * 32)
  return modPow(toBig(out) % P, 2n, P)
}

const M = hashToGroup('tv2026 SPAKE2 M')
const N = hashToGroup('tv2026 SPAKE2 N')

function secret(code: string): bigint {
  return toBig(sha256(Buffer.from(`tv2026-pair-v1|${code}`, 'utf8'))) % Q
}

/** Two-byte length, then the bytes. */
function lp(b: Uint8Array): Buffer {
  return Buffer.concat([Buffer.from([(b.length >>> 8) & 0xff, b.length & 0xff]), b])
}

/** What both sides hold after a pairing exchange. */
export class PakeKeys {
  constructor(
    private readonly clientKey: Buffer,
    private readonly serverKey: Buffer,
    /** Key of the pairing's sealed messages (who joins, the invitation). */
    readonly enc: Buffer,
    /** Both messages: what the confirmations are made over. */
    private readonly transcript: Buffer
  ) {}

  clientConfirm(): Buffer {
    return hmac(this.clientKey, this.transcript)
  }

  serverConfirm(): Buffer {
    return hmac(this.serverKey, this.transcript)
  }
}

/** One side of a pairing. `client`: the device typing the code. */
export class PakeSession {
  private readonly w: bigint
  private readonly x: bigint
  /** This side's message. */
  readonly message: Buffer

  /** `random`: 32 bytes, for the tests' fixed vectors only. */
  constructor(
    code: string,
    private readonly client: boolean,
    random: Uint8Array = randomBytes(32)
  ) {
    if (random.length !== 32) throw new Error('32 random bytes expected')
    this.w = secret(code)
    this.x = toBig(random) + 1n
    this.message = encode((modPow(G, this.x, P) * modPow(client ? M : N, this.w, P)) % P)
  }

  /** Keys from the other side's message; null if it isn't a valid group element. */
  keys(other: Uint8Array): PakeKeys | null {
    if (other.length !== PAKE_MESSAGE_BYTES) return null
    const o = toBig(other)
    if (o <= 1n || o >= P - 1n || modPow(o, Q, P) !== 1n) return null
    // P is prime: the inverse is the (P − 2)th power.
    const blind = modPow(modPow(this.client ? N : M, this.w, P), P - 2n, P)
    const k = modPow((o * blind) % P, this.x, P)
    const cm = this.client ? this.message : Buffer.from(other)
    const sm = this.client ? Buffer.from(other) : this.message
    const t = sha256(
      Buffer.concat([
        lp(Buffer.from('tv2026-pake-v1', 'utf8')),
        lp(cm),
        lp(sm),
        lp(encode(k)),
        lp(encode(this.w))
      ])
    )
    return new PakeKeys(
      hmac(t, 'client'),
      hmac(t, 'server'),
      hmac(t, 'enc'),
      Buffer.concat([cm, sm])
    )
  }
}

const IV_BYTES = 12
const TAG_BYTES = 16

/** AES-256-GCM, random nonce in front: the pairing's sealed messages. */
export function gcmSeal(key: Uint8Array, plain: Uint8Array): Buffer {
  const iv = randomBytes(IV_BYTES)
  const c = createCipheriv('aes-256-gcm', key, iv)
  return Buffer.concat([iv, c.update(plain), c.final(), c.getAuthTag()])
}

/** Throws when the box was not sealed with `key`, or was altered. */
export function gcmOpen(key: Uint8Array, box: Uint8Array): Buffer {
  if (box.length < IV_BYTES + TAG_BYTES) throw new Error('box too short')
  return gcmOpenWith(key, box.subarray(0, IV_BYTES), box.subarray(IV_BYTES))
}

/** AES-256-GCM with a given nonce; the tag follows the ciphertext (as on Android). */
export function gcmSealWith(key: Uint8Array, iv: Uint8Array, plain: Uint8Array): Buffer {
  const c = createCipheriv('aes-256-gcm', key, iv)
  return Buffer.concat([c.update(plain), c.final(), c.getAuthTag()])
}

export function gcmOpenWith(key: Uint8Array, iv: Uint8Array, sealed: Uint8Array): Buffer {
  if (sealed.length < TAG_BYTES) throw new Error('box too short')
  const d = createDecipheriv('aes-256-gcm', key, iv, { authTagLength: TAG_BYTES })
  d.setAuthTag(sealed.subarray(sealed.length - TAG_BYTES))
  return Buffer.concat([d.update(sealed.subarray(0, sealed.length - TAG_BYTES)), d.final()])
}

/** Shown on the network to find a household's devices; says nothing about its key. */
export function householdTag(id: string): string {
  return sha256(Buffer.from(`tv2026-household|${id}`, 'utf8'))
    .subarray(0, 8)
    .toString('hex')
}
