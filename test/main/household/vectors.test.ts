/**
 * The PC side of the shared vectors (`test/vectors/household-sync.json`). The Android side
 * is `SyncVectorsTest.kt`, which checks the very same file against the Kotlin code.
 *
 * What the file pins, and so what both passing proves the two sides agree on: the pairing
 * computation (`pake`), the household tag (`tags`), which of two records is the newer
 * (`newer`) and which addresses count as the home network (`lan`). It pins nothing of the
 * encrypted channel (session keys, nonces, sealed frames) nor of the messages: those are
 * checked between the two implementations only by the live exchange, `PcInteropTest.kt`
 * with `interopPeer.test.ts`.
 *
 * To write the file again from this side (then run the Kotlin test, which must still pass):
 * HOUSEHOLD_VECTORS=write npx vitest run test/main/household/vectors.test.ts
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { PakeSession, householdTag, sha256 } from '@main/household/crypto'
import { isLanAddress } from '@main/household/lan'
import { newerThan } from '@main/household/records'

const FILE = resolve('test/vectors/household-sync.json')

interface Vectors {
  about: string
  pake: {
    serverCode: string
    clientCode: string
    serverRandom: string
    clientRandom: string
    serverMessage: string
    clientMessage: string
    serverEnc: string
    clientEnc: string
    serverSideClientConfirm: string
    clientSideClientConfirm: string
    serverSideServerConfirm: string
    clientSideServerConfirm: string
  }[]
  tags: { id: string; tag: string }[]
  newer: { a: [number, string]; b: [number, string]; newer: boolean }[]
  lan: { address: string; loopback: boolean; lan: boolean }[]
}

const hex = (b: Uint8Array): string => Buffer.from(b).toString('hex')
/** 32 bytes anyone can make again from a label. */
const fixed = (label: string): Buffer => sha256(Buffer.from(label, 'utf8'))

function pake(serverCode: string, clientCode: string, n: number): Vectors['pake'][number] {
  const serverRandom = fixed(`server ${n}`)
  const clientRandom = fixed(`client ${n}`)
  const s = new PakeSession(serverCode, false, serverRandom)
  const c = new PakeSession(clientCode, true, clientRandom)
  const ks = s.keys(c.message)!
  const kc = c.keys(s.message)!
  return {
    serverCode,
    clientCode,
    serverRandom: hex(serverRandom),
    clientRandom: hex(clientRandom),
    serverMessage: hex(s.message),
    clientMessage: hex(c.message),
    serverEnc: hex(ks.enc),
    clientEnc: hex(kc.enc),
    serverSideClientConfirm: hex(ks.clientConfirm()),
    clientSideClientConfirm: hex(kc.clientConfirm()),
    serverSideServerConfirm: hex(ks.serverConfirm()),
    clientSideServerConfirm: hex(kc.serverConfirm())
  }
}

function compute(): Vectors {
  const record = (a: [number, string], b: [number, string]): Vectors['newer'][number] => ({
    a,
    b,
    newer: newerThan(
      { type: 't', key: 'k', value: null, updatedAt: a[0], origin: a[1] },
      { type: 't', key: 'k', value: null, updatedAt: b[0], origin: b[1] }
    )
  })
  const lan = (address: string, loopback = false): Vectors['lan'][number] => ({
    address,
    loopback,
    lan: isLanAddress(address, loopback)
  })
  return {
    about:
      'Shared by the PC (test/main/household/vectors.test.ts) and Android (SyncVectorsTest.kt) tests of « Appareils de la maison ». Each side checks this file against its own code. Random values are SHA-256 of "server <n>" / "client <n>".',
    pake: [
      pake('123456', '123456', 0),
      pake('000000', '000000', 1),
      pake('987654', '987654', 2),
      pake('111111', '222222', 3)
    ],
    tags: ['', '0123456789abcdef0123456789abcdef', 'maison'].map((id) => ({
      id,
      tag: householdTag(id)
    })),
    newer: [
      record([2, 'a'], [1, 'z']),
      record([1, 'z'], [2, 'a']),
      record([5, 'b'], [5, 'a']),
      record([5, 'a'], [5, 'b']),
      record([5, 'a'], [5, 'a']),
      record([5, 'B'], [5, 'a']),
      record([5, 'ab'], [5, 'a']),
      record([5, 'é'], [5, 'z']),
      record([1_767_000_000_000, '10'], [1_767_000_000_000, '9'])
    ],
    lan: [
      lan('192.168.1.20'),
      lan('10.0.2.2'),
      lan('172.16.0.1'),
      lan('172.31.255.254'),
      lan('172.32.0.1'),
      lan('172.15.0.1'),
      lan('169.254.3.4'),
      lan('100.64.0.1'),
      lan('8.8.8.8'),
      lan('0.0.0.0'),
      lan('127.0.0.1'),
      lan('127.0.0.1', true),
      lan('fe80::1'),
      lan('fec0::1'),
      lan('fd12:3456::1'),
      lan('fc00::1'),
      lan('2a01:cb00::1'),
      lan('::1'),
      lan('::1', true),
      lan('::'),
      lan('::ffff:192.168.1.20'),
      lan('::ffff:8.8.8.8')
    ]
  }
}

describe('household sync vectors shared with Android', () => {
  it('computes exactly what the shared file holds', () => {
    const computed = compute()
    if (process.env['HOUSEHOLD_VECTORS'] === 'write') {
      writeFileSync(FILE, JSON.stringify(computed, null, 2) + '\n')
    }
    expect(computed).toEqual(JSON.parse(readFileSync(FILE, 'utf8')) as Vectors)
  })

  it('holds vectors that mean something: both sides agree with one code, not with two', () => {
    const { pake: vectors } = JSON.parse(readFileSync(FILE, 'utf8')) as Vectors
    for (const v of vectors) {
      const same = v.serverCode === v.clientCode
      expect(v.serverEnc === v.clientEnc, 'enc').toBe(same)
      expect(v.serverSideClientConfirm === v.clientSideClientConfirm, 'client confirm').toBe(same)
      expect(v.serverSideServerConfirm === v.clientSideServerConfirm, 'server confirm').toBe(same)
    }
    expect(vectors.some((v) => v.serverCode !== v.clientCode)).toBe(true)
  })
})
