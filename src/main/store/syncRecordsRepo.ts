/**
 * Repository for `sync_records`: the household's records this PC holds, except those that
 * carry secrets (providers, settings), which never reach SQLite — the store refuses them.
 */

import { SENSITIVE_TYPES, type HeldRecord, type SyncRecord } from '../household/records'
import type { SeqRecordStore } from '../household/state'
import { getDb } from './db'

interface Row {
  type: string
  key: string
  value: string | null
  updated_at: number
  origin: string
  seq: number
  pending: number
}

function mapRow(r: Row): HeldRecord {
  return {
    type: r.type,
    key: r.key,
    value: r.value,
    updatedAt: r.updated_at,
    origin: r.origin,
    seq: r.seq,
    pending: r.pending === 1
  }
}

export function all(type: string): HeldRecord[] {
  const rows = getDb().prepare('SELECT * FROM sync_records WHERE type = ?').all(type) as Row[]
  return rows.map(mapRow)
}

export function get(type: string, key: string): HeldRecord | null {
  const row = getDb()
    .prepare('SELECT * FROM sync_records WHERE type = ? AND key = ?')
    .get(type, key) as Row | undefined
  return row ? mapRow(row) : null
}

export function since(seq: number, limit: number): HeldRecord[] {
  const rows = getDb()
    .prepare('SELECT * FROM sync_records WHERE seq > ? ORDER BY seq LIMIT ?')
    .all(seq, limit) as Row[]
  return rows.map(mapRow)
}

export function pending(): HeldRecord[] {
  const rows = getDb()
    .prepare('SELECT * FROM sync_records WHERE pending = 1 ORDER BY seq')
    .all() as Row[]
  return rows.map(mapRow)
}

export function maxSeq(): number {
  const row = getDb().prepare('SELECT COALESCE(MAX(seq), 0) AS m FROM sync_records').get() as {
    m: number
  }
  return row.m
}

export function putAt(r: SyncRecord, isPending: boolean, seq: number): void {
  if (SENSITIVE_TYPES.has(r.type)) throw new Error(`sync_records never holds « ${r.type} » records`)
  getDb()
    .prepare(
      `INSERT INTO sync_records (type, key, value, updated_at, origin, seq, pending)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(type, key) DO UPDATE SET
         value = excluded.value, updated_at = excluded.updated_at, origin = excluded.origin,
         seq = excluded.seq, pending = excluded.pending`
    )
    .run(r.type, r.key, r.value, r.updatedAt, r.origin, seq, isPending ? 1 : 0)
}

export function put(r: SyncRecord, isPending: boolean): void {
  getDb().transaction(() => putAt(r, isPending, maxSeq() + 1))()
}

export function applied(type: string, key: string): void {
  getDb().prepare('UPDATE sync_records SET pending = 0 WHERE type = ? AND key = ?').run(type, key)
}

export function clear(): void {
  getDb().prepare('DELETE FROM sync_records').run()
}

export function clearTypes(types: readonly string[]): void {
  const remove = getDb().prepare('DELETE FROM sync_records WHERE type = ?')
  getDb().transaction(() => {
    for (const t of types) remove.run(t)
  })()
}

/** The table as the household code sees it. */
export const store: SeqRecordStore = {
  all,
  get,
  since,
  pending,
  maxSeq,
  putAt,
  put,
  applied,
  clear,
  clearTypes
}
