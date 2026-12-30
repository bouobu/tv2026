/**
 * « Appareils de la maison » — what this PC keeps between runs, in one file of the user
 * data folder (`household.json`, mode 0600), the counterpart of the Android app's
 * `SyncPrefs.kt`.
 *
 * Two parts of it are secrets and are sealed with the OS keychain (Electron `safeStorage`),
 * like the provider passwords and the TMDB key elsewhere in the app:
 *  - the household key (whoever holds it can read and write the household's data);
 *  - the synced records that carry secrets — providers with their password, and settings
 *    (the TMDB key). They are kept here and never in SQLite, by the project's rule.
 *
 * A secret that can't be opened any more (keychain reset, file copied to another account)
 * is dropped, never guessed: without the household key this PC is simply no longer in a
 * household; without the secret records it takes a new epoch, so the other devices send
 * theirs again and none of them reads a missing record as a removal.
 */

import { randomBytes, randomUUID } from 'node:crypto'
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import type { Household, NodeStore } from './node'
import { SENSITIVE_TYPES, type HeldRecord, type RecordStore, type SyncRecord } from './records'
import type { DeviceInfo } from './wire'

const NO_KEYCHAIN = "Le chiffrement du système n'est pas disponible sur cet ordinateur."

/** The OS keychain, as far as this file needs it (Electron `safeStorage` in the app). */
export interface Sealer {
  available(): boolean
  /** base64 of the encrypted text. */
  seal(plain: string): string
  /** null when it can't be opened. */
  open(sealed: string): string | null
}

/** A device of the household, as last heard from. */
export interface Peer {
  id: string
  name: string
  tv: boolean
  host: string
  port: number
  seenAt: number
}

interface StoredFile {
  version: 1
  deviceId: string
  epoch: string | null
  householdEnc: string | null
  secretsEnc: string | null
  /** The kinds synced when the cursors were last valid (see [HouseholdState.syncing]). */
  types: string | null
  cursors: Record<string, number>
  peers: Peer[]
}

function emptyFile(): StoredFile {
  return {
    version: 1,
    deviceId: randomUUID(),
    epoch: null,
    householdEnc: null,
    secretsEnc: null,
    types: null,
    cursors: {},
    peers: []
  }
}

function isPeer(v: unknown): v is Peer {
  const p = v as Peer | null
  return (
    typeof p === 'object' &&
    p !== null &&
    typeof p.id === 'string' &&
    typeof p.name === 'string' &&
    typeof p.tv === 'boolean' &&
    typeof p.host === 'string' &&
    Number.isSafeInteger(p.port) &&
    Number.isSafeInteger(p.seenAt)
  )
}

function isHeld(v: unknown): v is HeldRecord {
  const r = v as HeldRecord | null
  return (
    typeof r === 'object' &&
    r !== null &&
    typeof r.type === 'string' &&
    typeof r.key === 'string' &&
    (r.value === null || typeof r.value === 'string') &&
    Number.isSafeInteger(r.updatedAt) &&
    typeof r.origin === 'string' &&
    Number.isSafeInteger(r.seq) &&
    typeof r.pending === 'boolean'
  )
}

/** Reads what a previous run wrote; anything unreadable gives a fresh start for that part. */
function readFile(path: string): StoredFile {
  const fresh = emptyFile()
  if (!existsSync(path)) return fresh
  let raw: Partial<StoredFile>
  try {
    raw = JSON.parse(readFileSync(path, 'utf8')) as Partial<StoredFile>
  } catch {
    return fresh
  }
  if (typeof raw !== 'object' || raw === null) return fresh
  const text = (v: unknown): string | null => (typeof v === 'string' && v.length > 0 ? v : null)
  const cursors: Record<string, number> = {}
  if (typeof raw.cursors === 'object' && raw.cursors !== null) {
    for (const [k, v] of Object.entries(raw.cursors)) if (Number.isSafeInteger(v)) cursors[k] = v
  }
  return {
    version: 1,
    deviceId: text(raw.deviceId) ?? fresh.deviceId,
    epoch: text(raw.epoch),
    householdEnc: text(raw.householdEnc),
    secretsEnc: text(raw.secretsEnc),
    types: text(raw.types),
    cursors,
    peers: Array.isArray(raw.peers) ? raw.peers.filter(isPeer) : []
  }
}

export class HouseholdState implements NodeStore {
  private file: StoredFile
  private current: Household | null = null
  private secrets: HeldRecord[] = []
  private readonly listeners = new Set<() => void>()
  /**
   * A household is kept in the file but the keychain isn't available at this run: nothing
   * of it may be erased (see the constructor).
   */
  readonly suspended: boolean = false

  /** `path` null: nothing is written (tests, or no user data folder). */
  constructor(
    private readonly path: string | null,
    private readonly sealer: Sealer,
    private readonly deviceName: string,
    private readonly now: () => number = Date.now
  ) {
    this.file = path ? readFile(path) : emptyFile()
    if ((this.file.householdEnc || this.file.secretsEnc) && !sealer.available()) {
      // The keychain can't be used at this run, which says nothing of the next one: out of
      // the household for now, and the file is left as it is.
      this.suspended = true
      return
    }
    this.current = this.openHousehold()
    if (!this.current && this.file.householdEnc) {
      // The key can't be opened: out of the household, with nothing left of it here.
      this.forgetHousehold()
    }
    const opened = this.openSecrets()
    if (opened === null) {
      // The secret records can't be opened: the others send theirs again.
      this.file.secretsEnc = null
      this.file.epoch = null
      this.file.cursors = {}
    } else {
      this.secrets = opened
    }
    this.save()
  }

  private openHousehold(): Household | null {
    if (!this.file.householdEnc) return null
    const plain = this.sealer.open(this.file.householdEnc)
    if (plain === null) return null
    try {
      const v = JSON.parse(plain) as { id?: unknown; key?: unknown }
      const key = typeof v.key === 'string' ? Buffer.from(v.key, 'base64') : null
      return typeof v.id === 'string' && key && key.length === 32 ? { id: v.id, key } : null
    } catch {
      return null
    }
  }

  /** null: there were secret records and they can't be read any more. */
  private openSecrets(): HeldRecord[] | null {
    if (!this.file.secretsEnc) return []
    const plain = this.sealer.open(this.file.secretsEnc)
    if (plain === null) return null
    try {
      const v = JSON.parse(plain) as unknown
      return Array.isArray(v) && v.every(isHeld) ? v : null
    } catch {
      return null
    }
  }

  /** The last write failed: the file on disk is older than what is held here. */
  private unsaved = false

  private save(): void {
    if (!this.path) return
    this.unsaved = true
    // Whole under another name, then moved into place: never half a file.
    const tmp = `${this.path}.tmp`
    writeFileSync(tmp, JSON.stringify(this.file), { encoding: 'utf8', mode: 0o600 })
    renameSync(tmp, this.path)
    this.unsaved = false
  }

  /** Writes again what a failed write left unsaved. False while it still can't be written. */
  flush(): boolean {
    if (!this.unsaved) return true
    try {
      this.save()
      return true
    } catch {
      return false
    }
  }

  private changed(): void {
    this.save()
    for (const l of this.listeners) l()
  }

  /** Called after the household or its devices change (for the settings screen). */
  onChange(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  /** The OS keychain can be used: without it this PC keeps no household key. */
  available(): boolean {
    return this.sealer.available()
  }

  // ------------------------------------------------------------------ NodeStore

  get device(): DeviceInfo {
    return { id: this.file.deviceId, name: this.deviceName }
  }

  household(): Household | null {
    return this.current
  }

  /** Throws when the OS keychain isn't available: the key is never written unprotected. */
  join(h: Household): void {
    this.requireSealer()
    this.file.householdEnc = this.sealer.seal(
      JSON.stringify({ id: h.id, key: h.key.toString('base64') })
    )
    this.current = h
    this.changed()
  }

  epoch(): string {
    if (!this.file.epoch) {
      this.file.epoch = randomUUID()
      this.save()
    }
    return this.file.epoch
  }

  cursor(peer: string, epoch: string): number {
    return this.file.cursors[`${peer}/${epoch}`] ?? 0
  }

  setCursor(peer: string, epoch: string, seq: number): void {
    this.file.cursors[`${peer}/${epoch}`] = seq
    this.save()
  }

  seen(peer: DeviceInfo, host: string, port: number): void {
    if (peer.id === this.file.deviceId || !this.current) return
    const old = this.file.peers.find((p) => p.id === peer.id)
    const next: Peer = {
      id: peer.id,
      name: peer.name,
      tv: peer.tv ?? false,
      host,
      port: port > 0 ? port : (old?.port ?? 0),
      seenAt: this.now()
    }
    this.file.peers = [...this.file.peers.filter((p) => p.id !== peer.id), next]
    this.changed()
  }

  // ------------------------------------------------------------------ the rest

  peers(): Peer[] {
    return this.file.peers.map((p) => ({ ...p }))
  }

  forget(peerId: string): void {
    this.file.peers = this.file.peers.filter((p) => p.id !== peerId)
    this.changed()
  }

  private forgetHousehold(): void {
    this.file.householdEnc = null
    this.file.peers = []
    this.file.epoch = null
    this.file.cursors = {}
    this.file.secretsEnc = null
    this.secrets = []
    this.current = null
  }

  /** Leaves the household: forgets its key, its devices and the records held of it. */
  /**
   * Out of the household here even when the file can't be written (it throws then, after
   * telling the listeners): see [flush].
   */
  leave(): void {
    this.forgetHousehold()
    try {
      this.save()
    } finally {
      for (const l of this.listeners) l()
    }
  }

  /**
   * The kinds this version syncs. One synced now that wasn't before: what the others sent
   * earlier was skipped here (unknown then), so they are asked for everything again —
   * merging a record twice changes nothing.
   */
  syncing(types: readonly string[]): void {
    const kept = new Set((this.file.types ?? '').split(',').filter((t) => t.length > 0))
    if (types.some((t) => !kept.has(t))) this.file.cursors = {}
    this.file.types = [...types].sort().join(',')
    this.save()
  }

  /** The records that carry secrets, kept sealed in the file. */
  readonly secretRecords: SeqRecordStore = {
    all: (type) => this.secrets.filter((r) => r.type === type).map((r) => ({ ...r })),
    get: (type, key) => {
      const r = this.secrets.find((x) => x.type === type && x.key === key)
      return r ? { ...r } : null
    },
    since: (seq, limit) =>
      this.secrets
        .filter((r) => r.seq > seq)
        .sort((a, b) => a.seq - b.seq)
        .slice(0, limit)
        .map((r) => ({ ...r })),
    pending: () => this.secrets.filter((r) => r.pending).map((r) => ({ ...r })),
    maxSeq: () => this.secrets.reduce((m, r) => Math.max(m, r.seq), 0),
    putAt: (r, pending, seq) => {
      this.requireSealer()
      this.secrets = [
        ...this.secrets.filter((x) => !(x.type === r.type && x.key === r.key)),
        { ...r, seq, pending }
      ]
      this.saveSecrets()
    },
    put: (r, pending) => this.secretRecords.putAt(r, pending, this.secretRecords.maxSeq() + 1),
    applied: (type, key) => {
      const r = this.secrets.find((x) => x.type === type && x.key === key)
      if (!r || !r.pending) return
      r.pending = false
      this.saveSecrets()
    },
    clear: () => {
      this.secrets = []
      this.saveSecrets()
    },
    clearTypes: (types) => {
      this.secrets = this.secrets.filter((r) => !types.includes(r.type))
      this.saveSecrets()
    }
  }

  private requireSealer(): void {
    if (!this.sealer.available()) throw new Error(NO_KEYCHAIN)
  }

  private saveSecrets(): void {
    if (this.secrets.length === 0) {
      this.file.secretsEnc = null
    } else {
      this.requireSealer()
      this.file.secretsEnc = this.sealer.seal(JSON.stringify(this.secrets))
    }
    this.save()
  }
}

/** A store that can be told which place in the order of arrival a record takes. */
export interface SeqRecordStore extends RecordStore {
  maxSeq(): number
  putAt(r: SyncRecord, pending: boolean, seq: number): void
}

/**
 * The records of the household on this PC: those that carry secrets in the sealed file,
 * the others in SQLite, seen by the engine as one list in one order of arrival.
 */
export class SplitRecordStore implements RecordStore {
  constructor(
    private readonly secret: SeqRecordStore,
    private readonly plain: SeqRecordStore
  ) {}

  private of(type: string): SeqRecordStore {
    return SENSITIVE_TYPES.has(type) ? this.secret : this.plain
  }

  all(type: string): HeldRecord[] {
    return this.of(type).all(type)
  }

  get(type: string, key: string): HeldRecord | null {
    return this.of(type).get(type, key)
  }

  since(seq: number, limit: number): HeldRecord[] {
    return [...this.secret.since(seq, limit), ...this.plain.since(seq, limit)]
      .sort((a, b) => a.seq - b.seq)
      .slice(0, limit)
  }

  pending(): HeldRecord[] {
    return [...this.secret.pending(), ...this.plain.pending()]
  }

  put(r: SyncRecord, pending: boolean): void {
    this.of(r.type).putAt(r, pending, Math.max(this.secret.maxSeq(), this.plain.maxSeq()) + 1)
  }

  applied(type: string, key: string): void {
    this.of(type).applied(type, key)
  }

  clear(): void {
    this.secret.clear()
    this.plain.clear()
  }

  clearTypes(types: readonly string[]): void {
    this.secret.clearTypes(types.filter((t) => SENSITIVE_TYPES.has(t)))
    this.plain.clearTypes(types.filter((t) => !SENSITIVE_TYPES.has(t)))
  }
}

/** A code of six digits, each as likely as the others. */
export function newPairingCode(): string {
  let n: number
  // Above the last whole multiple of a million the low digits would be favoured: drawn again.
  do n = randomBytes(4).readUInt32BE(0)
  while (n >= 4_294_000_000)
  return String(n % 1_000_000).padStart(6, '0')
}
