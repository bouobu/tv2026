/**
 * The household's records in SQLite (migration 16), and the two stores seen as one by the
 * sync engine. Needs the real database.
 */
import { mkdtempSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { SyncEngine } from '@main/household/engine'
import { SyncTypes, type SyncRecord } from '@main/household/records'
import { HouseholdState, SplitRecordStore, type Sealer } from '@main/household/state'
import { MapSource } from './helpers'

const dir = mkdtempSync(join(tmpdir(), 'tv2026-syncrecords-'))
vi.mock('electron', () => ({ app: { getPath: () => dir } }))

const { initDatabase, closeDatabase, getDb } = await import('../../../src/main/store/db')
const repo = await import('../../../src/main/store/syncRecordsRepo')

const sealer: Sealer = {
  available: () => true,
  seal: (plain) => Buffer.from(`sealed:${plain}`, 'utf8').toString('base64'),
  open: (sealed) =>
    Buffer.from(sealed, 'base64')
      .toString('utf8')
      .replace(/^sealed:/, '')
}

const record = (type: string, key: string, value: string | null, updatedAt = 1): SyncRecord => ({
  type,
  key,
  value,
  updatedAt,
  origin: 'pc'
})

describe('sync_records', () => {
  beforeAll(() => {
    initDatabase()
  })

  beforeEach(() => {
    repo.clear()
  })

  afterAll(() => {
    closeDatabase()
    rmSync(dir, { recursive: true, force: true })
  })

  it('keeps records in their order of arrival, one per type and key', () => {
    repo.put(record(SyncTypes.PROGRESS, 'a', '1'), false)
    repo.put(record(SyncTypes.PROGRESS, 'b', '2'), true)
    repo.put(record(SyncTypes.WATCHED, 'a', '3'), false)
    expect(repo.since(0, 10).map((r) => `${r.type}/${r.key}/${r.seq}`)).toEqual([
      'progress/a/1',
      'progress/b/2',
      'watched/a/3'
    ])
    // Changed: it moves to the end, and takes no second row.
    repo.put(record(SyncTypes.PROGRESS, 'a', null, 5), false)
    expect(repo.since(0, 10).map((r) => `${r.type}/${r.key}/${r.seq}`)).toEqual([
      'progress/b/2',
      'watched/a/3',
      'progress/a/4'
    ])
    expect(repo.get(SyncTypes.PROGRESS, 'a')).toEqual({
      type: 'progress',
      key: 'a',
      value: null,
      updatedAt: 5,
      origin: 'pc',
      seq: 4,
      pending: false
    })
    expect(repo.get(SyncTypes.PROGRESS, 'zz')).toBeNull()
    expect(repo.since(2, 1).map((r) => r.seq)).toEqual([3])
    expect(repo.all(SyncTypes.PROGRESS).length).toBe(2)
    expect(repo.maxSeq()).toBe(4)
  })

  it('remembers what waits for its provider', () => {
    repo.put(record(SyncTypes.PROGRESS, 'b', '2'), true)
    expect(repo.pending().map((r) => r.key)).toEqual(['b'])
    repo.applied(SyncTypes.PROGRESS, 'b')
    expect(repo.pending()).toEqual([])
    expect(repo.get(SyncTypes.PROGRESS, 'b')?.pending).toBe(false)
  })

  it('never takes a record that carries a secret', () => {
    expect(() => repo.put(record(SyncTypes.PROVIDER, 'acc', 'p4ssw0rd'), false)).toThrow()
    expect(() => repo.put(record(SyncTypes.SETTING, 'tmdbKey', 'k3y'), false)).toThrow()
    const rows = getDb().prepare('SELECT * FROM sync_records').all()
    expect(rows).toEqual([])
  })

  it('clears everything, or some kinds only', () => {
    repo.put(record(SyncTypes.PROGRESS, 'a', '1'), false)
    repo.put(record(SyncTypes.WATCHED, 'a', '1'), false)
    repo.clearTypes([SyncTypes.WATCHED])
    expect(repo.since(0, 10).map((r) => r.type)).toEqual(['progress'])
    repo.clear()
    expect(repo.since(0, 10)).toEqual([])
    expect(repo.maxSeq()).toBe(0)
  })

  it('gives the engine one list in one order, secrets in the sealed file and the rest in SQLite', async () => {
    const path = join(dir, 'household.json')
    const state = new HouseholdState(path, sealer, 'PC')
    const store = new SplitRecordStore(state.secretRecords, repo.store)
    const providers = new MapSource(SyncTypes.PROVIDER)
    const progress = new MapSource(SyncTypes.PROGRESS)
    const engine = new SyncEngine(
      store,
      [providers, progress],
      () => 'pc',
      () => 1000
    )
    progress.data.set('M|acc|1', 'film')
    await engine.scan()
    providers.data.set('acc', 'p4ssw0rd')
    await engine.scan()
    progress.data.set('M|acc|2', 'autre film')
    await engine.scan()

    expect(engine.since(0).records.map((r) => `${r.type}/${r.key}`)).toEqual([
      'progress/M|acc|1',
      'provider/acc',
      'progress/M|acc|2'
    ])
    expect(engine.since(0).next).toBe(3)
    expect(engine.since(1, 1)).toMatchObject({ next: 2, full: true })
    // Where each one is kept.
    const inDb = getDb().prepare('SELECT type, value FROM sync_records ORDER BY seq').all()
    expect(JSON.stringify(inDb)).not.toContain('p4ssw0rd')
    expect(inDb.map((r) => (r as { type: string }).type)).toEqual(['progress', 'progress'])
    expect(state.secretRecords.all(SyncTypes.PROVIDER).map((r) => r.seq)).toEqual([2])

    // After a restart the two halves still read as one list.
    const again = new HouseholdState(path, sealer, 'PC')
    const engine2 = new SyncEngine(
      new SplitRecordStore(again.secretRecords, repo.store),
      [providers, progress],
      () => 'pc',
      () => 2000
    )
    expect(await engine2.scan(), 'nothing changed meanwhile').toBe(false)
    expect(engine2.since(0).records.find((r) => r.type === 'provider')?.value).toBe('p4ssw0rd')
  })
})
