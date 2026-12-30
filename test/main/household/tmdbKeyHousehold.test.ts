import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'

const tmpDir = mkdtempSync(join(tmpdir(), 'tv2026-household-tmdb-'))
const keychain = { opens: true }

vi.mock('electron', () => ({
  app: { getPath: () => tmpDir },
  safeStorage: {
    isEncryptionAvailable: () => true,
    encryptString: (s: string) => Buffer.from(`ENC:${s}`, 'utf-8'),
    decryptString: (b: Buffer) => {
      const s = b.toString('utf-8')
      if (!keychain.opens || !s.startsWith('ENC:')) throw new Error('locked')
      return s.slice(4)
    }
  }
}))

const tmdbKey = await import('../../../src/main/secrets/tmdbKey')
const file = join(tmpDir, 'tmdb.json')

beforeEach(() => {
  rmSync(file, { force: true })
  keychain.opens = true
})

afterAll(() => rmSync(tmpDir, { recursive: true, force: true }))

describe('the TMDB key, as the household is told it', () => {
  it('is the key stored, and none where none was typed', () => {
    expect(tmdbKey.getTmdbKeyForHousehold()).toBeNull()
    tmdbKey.setTmdbKey('  abc123  ')
    expect(tmdbKey.getTmdbKeyForHousehold()).toBe('abc123')
    tmdbKey.clearTmdbKey()
    expect(tmdbKey.getTmdbKeyForHousehold()).toBeNull()
  })

  it('is never "none" for a file that is there and cannot be read or opened', () => {
    tmdbKey.setTmdbKey('abc123')
    keychain.opens = false
    expect(() => tmdbKey.getTmdbKeyForHousehold(), 'the keychain refuses').toThrow()
    // The screens go on as before: no key for them.
    expect(tmdbKey.getTmdbKey()).toBeNull()
    keychain.opens = true
    for (const broken of ['', '{"keyEnc":', 'null', '{}', '{"keyEnc":"bm90IHNlYWxlZA=="}']) {
      writeFileSync(file, broken)
      expect(() => tmdbKey.getTmdbKeyForHousehold(), broken).toThrow()
    }
  })
})
