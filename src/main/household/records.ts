/**
 * « Appareils de la maison » — the synced facts, as the Android app defines them
 * (`SyncRecords.kt`, `SyncEngine.kt`). One record is one fact (a provider, a resume point,
 * a « Vu », a setting) as the household knows it.
 */

export interface SyncRecord {
  type: string
  key: string
  /** null: removed. */
  value: string | null
  /** Epoch ms of the change. */
  updatedAt: number
  /** Device the change was made on. */
  origin: string
}

/** The latest change wins: `updatedAt`, then `origin` on a tie. */
export function newerThan(a: SyncRecord, b: SyncRecord): boolean {
  return a.updatedAt > b.updatedAt || (a.updatedAt === b.updatedAt && a.origin > b.origin)
}

/**
 * A record as this device holds it. `seq`: local order of arrival — a peer asks for what
 * came after the last one it saw, so changes pass along from device to device. `pending`:
 * could not be applied here yet (its provider isn't set up): tried again later, never taken
 * as removed by the next scan.
 */
export interface HeldRecord extends SyncRecord {
  seq: number
  pending: boolean
}

/** Where the records are kept. Sensitive values reach it already sealed. */
export interface RecordStore {
  all(type: string): HeldRecord[]
  get(type: string, key: string): HeldRecord | null
  /** Records that arrived after `seq`, in order, `limit` at most. */
  since(seq: number, limit: number): HeldRecord[]
  pending(): HeldRecord[]
  /** Stores `r` as the latest arrival (next seq). */
  put(r: SyncRecord, pending: boolean): void
  /** `pending` no more. */
  applied(type: string, key: string): void
  clear(): void
  clearTypes(types: readonly string[]): void
}

export const SyncTypes = {
  PROVIDER: 'provider',
  SETTING: 'setting',
  PROGRESS: 'progress',
  WATCHED: 'watched',
  MY_LIST: 'mylist',
  LIVE_FAVORITE: 'livefav',
  REMINDER: 'reminder',
  TITLE_CHOICE: 'titlechoice'
} as const

/** Types whose values hold secrets (passwords, the TMDB key): kept sealed. */
export const SENSITIVE_TYPES: ReadonlySet<string> = new Set([SyncTypes.PROVIDER, SyncTypes.SETTING])

/** Providers first: progress refers to them. Other types after, in the order received. */
export const MERGE_ORDER: readonly string[] = [
  SyncTypes.PROVIDER,
  SyncTypes.SETTING,
  SyncTypes.PROGRESS,
  SyncTypes.WATCHED,
  SyncTypes.MY_LIST
]

/** Records per page of an exchange. */
export const PAGE = 500

/** Records kept in memory (tests, and a device that keeps nothing between runs). */
export class MemoryRecordStore implements RecordStore {
  readonly rows = new Map<string, HeldRecord>()
  private seq = 0

  private static id(type: string, key: string): string {
    return `${type}\u0000${key}`
  }

  all(type: string): HeldRecord[] {
    return [...this.rows.values()].filter((r) => r.type === type)
  }

  get(type: string, key: string): HeldRecord | null {
    return this.rows.get(MemoryRecordStore.id(type, key)) ?? null
  }

  since(seq: number, limit: number): HeldRecord[] {
    return [...this.rows.values()]
      .filter((r) => r.seq > seq)
      .sort((a, b) => a.seq - b.seq)
      .slice(0, limit)
  }

  pending(): HeldRecord[] {
    return [...this.rows.values()].filter((r) => r.pending)
  }

  put(r: SyncRecord, pending: boolean): void {
    this.rows.set(MemoryRecordStore.id(r.type, r.key), { ...r, seq: ++this.seq, pending })
  }

  applied(type: string, key: string): void {
    const row = this.get(type, key)
    if (row) row.pending = false
  }

  clear(): void {
    this.rows.clear()
  }

  clearTypes(types: readonly string[]): void {
    for (const [id, r] of this.rows) if (types.includes(r.type)) this.rows.delete(id)
  }
}
