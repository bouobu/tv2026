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
   *
   * True is a promise: from now on `snapshot` gives this value for this key (or leaves the
   * key out, for a removal). A source that answers true and keeps nothing has the record
   * read as removed by the person at the next scan, and removed on every device. What a
   * source can't keep it must refuse (false, or [UnreadableValue]).
   */
  apply(key: string, value: string | null): Promise<boolean> | boolean
  /**
   * For a kind whose removal can't be undone on the other devices: true when the person
   * removed `key` here by a gesture of the app. A key the household has that is merely no
   * longer found (a file deleted by hand, restored in part, emptied) is then no removal:
   * nothing at all is concluded about this kind until it is back or removed for good.
   * Without this, whatever is missing from `snapshot` is a removal.
   *
   * `since` is the date of the record held for `key`: a gesture older than it removed what
   * was there before, not what the household has now (the notes can be older than the
   * records, after a restore).
   */
  removed?(key: string, since: number): boolean
}

/** How sensitive values are kept: sealed with a key only this device has. */
export interface ValueBox {
  seal(plain: string): string
  /** null: the key was lost, the value can't be read any more. */
  open(sealed: string): string | null
}

export const PLAIN_BOX: ValueBox = { seal: (p) => p, open: (s) => s }

/**
 * A time as it travels: a whole number of milliseconds (the other devices read nothing
 * else, and one record they can't read stops every exchange). Anything else a source gives
 * counts as not known.
 */
function wholeTime(t: number | undefined): number | undefined {
  if (t === undefined || !Number.isFinite(t)) return undefined
  const whole = Math.floor(t)
  return whole >= 0 && Number.isSafeInteger(whole) ? whole : undefined
}

const baseKey = (type: string, key: string): string => `${type}\u0000${key}`

export class SyncEngine {
  private tail: Promise<unknown> = Promise.resolve()
  /**
   * For each record that waits (it came from another device and couldn't be applied yet):
   * what this device had for that key when it arrived, null for nothing. A scan tells by it
   * the value that simply hasn't caught up — left alone — from one the person changed since,
   * which is a change like any other. Kept in memory: after a restart it is taken again at
   * the first scan, so a change made across a restart waits with the record.
   */
  private readonly bases = new Map<string, string | null>()
  /**
   * The kinds the last scan left alone: they could not be read, or something of theirs the
   * household has was missing with no gesture to account for it.
   */
  private readonly lost = new Set<string>()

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
        let local: Map<string, LocalValue>
        try {
          local = await s.snapshot()
        } catch {
          // Not readable now (a file, the keychain, the database): nothing is concluded
          // about this kind, least of all that things were removed. The others are still
          // looked at; this one is taken at a later scan.
          this.lost.add(s.type)
          continue
        }
        // An unreadable row counts as not held: the local value is recorded again, sealed anew.
        const held = new Map<
          string,
          { value: string | null; updatedAt: number; pending: boolean }
        >()
        for (const row of this.store.all(s.type)) {
          const r = this.plain(row)
          if (r) held.set(row.key, { value: r.value, updatedAt: r.updatedAt, pending: row.pending })
        }
        // Held, applied here, and gone with no gesture to account for it: not a removal.
        // The kind is left as it is, whole — what else it shows may be as wrong.
        const removed = s.removed?.bind(s)
        const lost =
          removed !== undefined &&
          [...held].some(
            ([key, h]) =>
              h.value !== null && !h.pending && !local.has(key) && !removed(key, h.updatedAt)
          )
        if (lost) this.lost.add(s.type)
        else this.lost.delete(s.type)
        if (lost) continue
        // Only what still waits has a base.
        for (const k of [...this.bases.keys()]) {
          if (!k.startsWith(`${s.type}\u0000`)) continue
          if (!held.get(k.slice(s.type.length + 1))?.pending) this.bases.delete(k)
        }
        /** True when the local state of a waiting key is the one it arrived on. */
        const untouched = (key: string, now: string | null): boolean => {
          const k = baseKey(s.type, key)
          if (!this.bases.has(k)) this.bases.set(k, now)
          return this.bases.get(k) === now
        }
        for (const [key, l] of local) {
          const h = held.get(key)
          if (h && h.value === l.value) continue
          // A record that waits is newer than what this device still shows: recording the
          // old local value over it would undo that change here and on every device.
          if (h?.pending && untouched(key, l.value)) continue
          // After what is held, even if the clock says otherwise: this change is newer.
          const at = Math.max(wholeTime(l.updatedAt) ?? this.now(), (h?.updatedAt ?? 0) + 1)
          this.put({ type: s.type, key, value: l.value, updatedAt: at, origin: this.deviceId() })
          this.bases.delete(baseKey(s.type, key))
          changed = true
        }
        for (const [key, h] of held) {
          if (h.value === null || local.has(key)) continue
          // Waiting and absent here: nothing to remove, unless the person removed since
          // what was here when the record arrived.
          if (h.pending && untouched(key, null)) continue
          this.bases.delete(baseKey(s.type, key))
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

  /**
   * True when the last scan said nothing of this kind: it could not be read, or something
   * the household has was missing here with no gesture to account for it (see
   * `SyncSource.removed`).
   */
  withheld(type: string): boolean {
    return this.lost.has(type)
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
      // What this device has now, read once per kind and only if a record has to wait.
      const locals = new Map<string, Map<string, LocalValue> | null>()
      const localNow = async (s: SyncSource, key: string): Promise<string | null | undefined> => {
        if (!locals.has(s.type)) {
          let read: Map<string, LocalValue> | null = null
          try {
            read = await s.snapshot()
          } catch {
            // A source may throw at once (SQLite) or reject: either way, not readable now.
          }
          locals.set(s.type, read)
        }
        const all = locals.get(s.type)
        // Not readable now: taken at the next scan instead.
        return all ? (all.get(key)?.value ?? null) : undefined
      }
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
        const k = baseKey(r.type, r.key)
        this.bases.delete(k)
        if (applied) {
          // What was read of this kind is out of date now.
          locals.delete(r.type)
        } else {
          const base = await localNow(source, r.key)
          if (base !== undefined) this.bases.set(k, base)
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
