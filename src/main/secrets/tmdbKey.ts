/**
 * Encrypted TMDB API key storage via Electron safeStorage.
 *
 * Mirrors secrets/credentials.ts: the key is encrypted with the OS keychain and
 * written as an opaque blob to a file in userData. It NEVER touches SQLite or
 * logs, and getTmdbKey() (decrypted) is for MAIN-PROCESS use only — the renderer
 * only ever sees TmdbKeyStatus (a boolean), never the key itself.
 */

import { join } from 'path'
import { readFileSync, writeFileSync, existsSync, rmSync } from 'fs'
import { app, safeStorage } from 'electron'
import type { TmdbKeyStatus } from '@shared/index'
import { SyncTypes } from '../household/records'
import { noteRemoved } from './householdRemovals'

interface StoredTmdbFile {
  /** base64 of the safeStorage-encrypted API key buffer. */
  keyEnc: string
}

function keyPath(): string {
  return join(app.getPath('userData'), 'tmdb.json')
}

function readFile(): StoredTmdbFile | null {
  const p = keyPath()
  if (!existsSync(p)) return null
  try {
    return JSON.parse(readFileSync(p, 'utf-8')) as StoredTmdbFile
  } catch {
    return null
  }
}

export function isEncryptionAvailable(): boolean {
  return safeStorage.isEncryptionAvailable()
}

/**
 * Persist the TMDB key, encrypted with safeStorage. An empty/whitespace key
 * clears it. Throws if encryption is unavailable (caller maps to an AppError).
 */
export function setTmdbKey(key: string): void {
  const trimmed = key.trim()
  if (!trimmed) {
    clearTmdbKey()
    return
  }
  if (!safeStorage.isEncryptionAvailable()) {
    throw new Error('OS encryption (safeStorage) is not available on this system.')
  }
  const enc = safeStorage.encryptString(trimmed)
  const file: StoredTmdbFile = { keyEnc: enc.toString('base64') }
  writeFileSync(keyPath(), JSON.stringify(file), { encoding: 'utf-8', mode: 0o600 })
}

/**
 * Decrypt and return the TMDB key for MAIN-PROCESS use only.
 * Returns null if none stored or decryption fails. NEVER send over IPC.
 */
export function getTmdbKey(): string | null {
  const file = readFile()
  if (!file) return null
  try {
    const buf = Buffer.from(file.keyEnc, 'base64')
    const key = safeStorage.decryptString(buf)
    return key.trim() || null
  } catch {
    return null
  }
}

/**
 * The key as the household is told it (« Appareils de la maison »), MAIN-PROCESS only:
 * null only when none is stored. Throws when the file is there and can't be read or
 * opened: "no key" would be told to every device as the key removed by the person.
 */
export function getTmdbKeyForHousehold(): string | null {
  const p = keyPath()
  if (!existsSync(p)) return null
  const file = JSON.parse(readFileSync(p, 'utf-8')) as Partial<StoredTmdbFile> | null
  if (typeof file?.keyEnc !== 'string') throw new Error('The TMDB key file cannot be read')
  return safeStorage.decryptString(Buffer.from(file.keyEnc, 'base64')).trim() || null
}

/** Remove the stored TMDB key. */
export function clearTmdbKey(): void {
  // Noted: a key file that is merely gone is never told to the household as the key removed.
  noteRemoved(SyncTypes.SETTING, 'tmdbKey')
  const p = keyPath()
  if (existsSync(p)) rmSync(p)
}

/** Non-secret status safe to expose to the renderer. */
export function getTmdbKeyStatus(): TmdbKeyStatus {
  return {
    hasKey: readFile() !== null,
    encryptionAvailable: isEncryptionAvailable()
  }
}
