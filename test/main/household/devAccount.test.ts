/**
 * The development account (a `.env` beside the app, used when no connection is set up) is
 * a developer's convenience on one machine: it plays here, and the household is told nothing
 * of it.
 */

import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it, vi } from 'vitest'

const tmpDir = mkdtempSync(join(tmpdir(), 'tv2026-household-dev-'))
const userData = join(tmpDir, 'data')

vi.mock('electron', () => ({
  // Not packaged: the `.env` of the app's folder is read.
  app: { getPath: () => userData, getAppPath: () => tmpDir, isPackaged: false },
  safeStorage: {
    isEncryptionAvailable: () => true,
    encryptString: (s: string) => Buffer.from(`ENC:${s}`, 'utf-8'),
    decryptString: (b: Buffer) => b.toString('utf-8').slice(4)
  }
}))

for (const name of ['XTREAM_URL', 'XTREAM_USER', 'XTREAM_PASS']) vi.stubEnv(name, undefined)
writeFileSync(
  join(tmpDir, '.env'),
  'XTREAM_URL=http://dev.example:8080\nXTREAM_USER=dev\nXTREAM_PASS=dev-pass\n'
)

const { connectionLockPool } = await import('../../../src/main/lock/ConnectionLock')
const store = await import('../../../src/main/secrets/connectionsStore')

afterAll(() => {
  vi.unstubAllEnvs()
  connectionLockPool.resetAll()
  rmSync(tmpDir, { recursive: true, force: true })
})

describe('the development account', () => {
  it('plays on this PC and is never told to the household', () => {
    expect(store.getXtreamCredentialsFor(null), 'used here').toEqual({
      baseUrl: 'http://dev.example:8080',
      username: 'dev',
      password: 'dev-pass'
    })
    expect(store.listHouseholdAccounts()).toEqual([])
    expect(store.householdIdentities()).toEqual([])
    expect(store.chosenMainIdentity()).toBeNull()
    expect(store.unsharedAccounts()).toEqual({ local: [], blocked: [] })
  })
})
