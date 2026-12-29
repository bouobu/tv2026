/**
 * « Appareils de la maison » — the merge rules, a port of the Android app's `SyncEngine.kt`.
 *
 * Turns local changes into records (`scan`) and records from other devices into local
 * changes (`merge`). The app's own tables stay the truth: a scan compares them with the
 * records held, so no write anywhere in the app has to know about sync.
 *
 * The rule between two devices: per record, the latest change wins. A record one side has
 * and the other never had is added there; only a removal made while the record was held
 * travels as a removal. So two devices meeting for the first time end with the union of
 * what they had, and for a fact both had, the more recent one.
 */

import {
  MERGE_ORDER,
  PAGE,
  SENSITIVE_TYPES,
  SyncTypes,
  newerThan,
  type HeldRecord,
  type RecordStore,
  type SyncRecord
} from './records'

/** A value that can never be applied (cut JSON, impossible fields): dropped, not kept waiting. */
export class UnreadableValue extends Error {}

export interface LocalValue {
  /** Stable text: the same value always gives the same text. */
  value: string
  /** When it last changed, if the app knows. */
  updatedAt?: number
}

/** What one kind of synced fact looks like on this device. */
export interface SyncSource {
  readonly type: string
  /** Everything there is, by key. */
  snapshot(): Promise<Map<string, LocalValue>> | Map<string, LocalValue>
  /**
   * Makes the device match a record from elsewhere (null: remove). False when it can't yet
   * (its provider isn't set up); throws [UnreadableValue] when it never can.
   */
  apply(key: string, value: string | null): Promise<boolean> | boolean
}

/** How sensitive values are kept: sealed with a key only this device has. */
export interface ValueBox {
  seal(plain: string): string
  /** null: the key was lost, the value can't be read any more. */
  open(sealed: string): string | null
}

export const PLAIN_BOX: ValueBox = { seal: (p) => p, open: (s) => s }

export class SyncEngine {
  private tail: Promise<unknown> = Promise.resolve()

  constructor(
    private readonly store: RecordStore,
    private readonly sources: readonly SyncSource[],
    private readonly deviceId: () => string,
    private readonly now: () => number = Date.now,
    private readonly box: ValueBox = PLAIN_BOX
  ) {}

  /** One scan or merge at a time. */
  private locked<T>(work: () => Promise<T>): Promise<T> {
    const run = this.tail.then(work, work)
    this.tail = run.catch(() => undefined)
    return run
  }

  private put(r: SyncRecord, pending = false): void {
    const sealed =
      SENSITIVE_TYPES.has(r.type) && r.value !== null ? { ...r, value: this.box.seal(r.value) } : r
    this.store.put(sealed, pending)
  }

  /**
   * The record as sent and compared; null when its sealed value can't be opened (key lost):
   * such a row is skipped, never read as a removal — that would remove the provider or
   * setting on every device of the household.
   */
  private plain(row: HeldRecord): SyncRecord | null {
    const r: SyncRecord = {
      type: row.type,
      key: row.key,
      value: row.value,
      updatedAt: row.updatedAt,
      origin: row.origin
    }
    if (!SENSITIVE_TYPES.has(row.type) || row.value === null) return r
    const opened = this.box.open(row.value)
    return opened === null ? null : { ...r, value: opened }
  }

  /** Records for what changed here since the last scan. True if there were any. */
  scan(): Promise<boolean> {
    return this.locked(async () => {
      let changed = false
      for (const s of this.sources) {
        const local = await s.snapshot()
        // An unreadable row counts as not held: the local value is recorded again, sealed anew.
        const held = new Map<
          string,
          { value: string | null; updatedAt: number; pending: boolean }
        >()
        for (const row of this.store.all(s.type)) {
          const r = this.plain(row)
          if (r) held.set(row.key, { value: r.value, updatedAt: r.updatedAt, pending: row.pending })
        }
        for (const [key, l] of local) {
          const h = held.get(key)
          if (h && h.value === l.value) continue
          // After what is held, even if the clock says otherwise: this change is newer.
          const at = Math.max(l.updatedAt ?? this.now(), (h?.updatedAt ?? 0) + 1)
          this.put({ type: s.type, key, value: l.value, updatedAt: at, origin: this.deviceId() })
          changed = true
        }
        for (const [key, h] of held) {
          if (h.value === null || h.pending || local.has(key)) continue
          this.put({
            type: s.type,
            key,
            value: null,
            updatedAt: Math.max(this.now(), h.updatedAt + 1),
            origin: this.deviceId()
          })
          changed = true
        }
      }
      return changed
    })
  }

  /** Takes records from another device: the newer ones are applied here. True if any was. */
  merge(records: readonly SyncRecord[]): Promise<boolean> {
    return this.locked(async () => {
      const byType = new Map(this.sources.map((s) => [s.type, s]))
      const rank = (type: string): number => {
        const i = MERGE_ORDER.indexOf(type)
        return i < 0 ? MERGE_ORDER.length : i
      }
      let changed = false
      let providers = false
      // A stable sort: records of one type stay in the order received.
      const ordered = records
        .map((r, i) => ({ r, i }))
        .sort((a, b) => rank(a.r.type) - rank(b.r.type) || a.i - b.i)
      for (const { r } of ordered) {
        const source = byType.get(r.type)
        if (!source) continue
        const held = this.store.get(r.type, r.key)
        if (held && !newerThan(r, held)) continue
        let applied = false
        try {
          applied = await source.apply(r.key, r.value)
        } catch (e) {
          if (e instanceof UnreadableValue) continue
        }
        this.put(r, !applied)
        changed = true
        if (r.type === SyncTypes.PROVIDER) providers = true
      }
      // A provider set up: what was waiting for it can go in now.
      if (providers) await this.retry()
      return changed
    })
  }

  /** Tries again the records that couldn't be applied (a provider was added since). */
  retryPending(): Promise<void> {
    return this.locked(() => this.retry())
  }

  private async retry(): Promise<void> {
    const byType = new Map(this.sources.map((s) => [s.type, s]))
    for (const row of this.store.pending()) {
      const p = this.plain(row)
      const source = p && byType.get(p.type)
      if (!p || !source) continue
      let applied = false
      try {
        applied = await source.apply(p.key, p.value)
      } catch {
        applied = false
      }
      if (applied) this.store.applied(p.type, p.key)
    }
  }

  /** The records that arrived after `seq`, and the seq to ask from next time. */
  since(seq: number, limit = PAGE): { records: SyncRecord[]; next: number; full: boolean } {
    const rows = this.store.since(seq, limit)
    const records = rows.map((row) => this.plain(row)).filter((r): r is SyncRecord => r !== null)
    return {
      records,
      next: rows.length > 0 ? rows[rows.length - 1]!.seq : seq,
      full: rows.length >= limit
    }
  }
}
