/**
 * What this PC keeps of the household between runs (`household.json`): the secrets are
 * sealed, nothing unreadable is guessed, and the two record stores behave as one.
 */
import fs, {
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync
} from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { SyncEngine } from '@main/household/engine'
import {
  MemoryRecordStore,
  SyncTypes,
  type HeldRecord,
  type SyncRecord
} from '@main/household/records'
import {
  HouseholdState,
  SplitRecordStore,
  newPairingCode,
  type Sealer,
  type SeqRecordStore
} from '@main/household/state'
import { MapSource } from './helpers'

const dirs: string[] = []
function file(): string {
  const dir = mkdtempSync(join(tmpdir(), 'household-state-'))
  dirs.push(dir)
  return join(dir, 'household.json')
}
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})

/** A keychain: what it sealed can only be opened with the same `secret`. */
function sealer(secret = 'k1', available = true): Sealer {
  return {
    available: () => available,
    seal: (plain) => Buffer.from(`${secret}:${plain}`, 'utf8').toString('base64'),
    open: (sealed) => {
      const text = Buffer.from(sealed, 'base64').toString('utf8')
      return text.startsWith(`${secret}:`) ? text.slice(secret.length + 1) : null
    }
  }
}

const KEY = Buffer.alloc(32, 9)
const record = (type: string, key: string, value: string | null = 'v'): SyncRecord => ({
  type,
  key,
  value,
  updatedAt: 1,
  origin: 'o'
})

/** A memory store that can be given the place of a record, like the SQLite one. */
function seqStore(): SeqRecordStore & { rows: Map<string, HeldRecord> } {
  const rows = new Map<string, HeldRecord>()
  const m = new MemoryRecordStore()
  return {
    rows,
    all: (type) => [...rows.values()].filter((r) => r.type === type),
    get: (type, key) => rows.get(`${type}|${key}`) ?? null,
    since: (seq, limit) =>
      [...rows.values()]
        .filter((r) => r.seq > seq)
        .sort((a, b) => a.seq - b.seq)
        .slice(0, limit),
    pending: () => [...rows.values()].filter((r) => r.pending),
    maxSeq: () => [...rows.values()].reduce((x, r) => Math.max(x, r.seq), 0),
    putAt: (r, pending, seq) => void rows.set(`${r.type}|${r.key}`, { ...r, seq, pending }),
    put: (r, pending) => m.put(r, pending),
    applied: (type, key) => {
      const r = rows.get(`${type}|${key}`)
      if (r) r.pending = false
    },
    clear: () => rows.clear(),
    clearTypes: (types) => {
      for (const [k, r] of rows) if (types.includes(r.type)) rows.delete(k)
    }
  }
}

describe('household state on this PC', () => {
  it('keeps the same device id, household, devices and cursors from one run to the next', () => {
    const path = file()
    const a = new HouseholdState(path, sealer(), 'PC du bureau', () => 5000)
    const id = a.device.id
    expect(a.household()).toBeNull()
    a.join({ id: 'h1', key: KEY })
    a.seen({ id: 'box', name: 'Box', tv: true }, '192.168.1.20', 47820)
    a.setCursor('box', 'e1', 42)
    const epoch = a.epoch()

    const b = new HouseholdState(path, sealer(), 'PC du bureau')
    expect(b.device).toEqual({ id, name: 'PC du bureau' })
    expect(b.household()?.id).toBe('h1')
    expect(b.household()?.key.equals(KEY)).toBe(true)
    expect(b.peers()).toEqual([
      { id: 'box', name: 'Box', tv: true, host: '192.168.1.20', port: 47820, seenAt: 5000 }
    ])
    expect(b.cursor('box', 'e1')).toBe(42)
    expect(b.cursor('box', 'another epoch')).toBe(0)
    expect(b.epoch()).toBe(epoch)
  })

  it('writes the household key and the secret records sealed, in a file only the user can read', () => {
    const path = file()
    const s = new HouseholdState(path, sealer(), 'PC')
    s.join({ id: 'h1', key: KEY })
    s.secretRecords.put(record(SyncTypes.PROVIDER, 'acc', '{"password":"s3cr3t-value"}'), false)
    const text = readFileSync(path, 'utf8')
    expect(text).not.toContain(KEY.toString('base64'))
    expect(text).not.toContain('s3cr3t-value')
    expect(text).not.toContain('password')
    if (process.platform !== 'win32') expect(statSync(path).mode & 0o777).toBe(0o600)
    expect(
      new HouseholdState(path, sealer(), 'PC').secretRecords.get(SyncTypes.PROVIDER, 'acc')?.value
    ).toBe('{"password":"s3cr3t-value"}')
  })

  it('never writes a secret when the keychain is unavailable', () => {
    const path = file()
    const s = new HouseholdState(path, sealer('k1', false), 'PC')
    expect(() => s.join({ id: 'h1', key: KEY })).toThrow()
    expect(s.household()).toBeNull()
    expect(() =>
      s.secretRecords.put(record(SyncTypes.PROVIDER, 'acc', 'p4ssw0rd'), false)
    ).toThrow()
    expect(s.secretRecords.all(SyncTypes.PROVIDER), 'not held in memory either').toEqual([])
    expect(readFileSync(path, 'utf8')).not.toContain('p4ssw0rd')
  })

  it('is out of the household, with nothing kept of it, when its key can no longer be opened', () => {
    const path = file()
    const a = new HouseholdState(path, sealer('k1'), 'PC')
    a.join({ id: 'h1', key: KEY })
    a.seen({ id: 'box', name: 'Box' }, '192.168.1.20', 47820)
    a.secretRecords.put(record(SyncTypes.PROVIDER, 'acc', 'secret'), false)
    const id = a.device.id

    const b = new HouseholdState(path, sealer('another keychain'), 'PC')
    expect(b.household()).toBeNull()
    expect(b.peers()).toEqual([])
    expect(b.secretRecords.all(SyncTypes.PROVIDER)).toEqual([])
    expect(b.device.id, 'still the same device').toBe(id)
  })

  it('erases nothing when the keychain is only unavailable at this run', () => {
    const path = file()
    const a = new HouseholdState(path, sealer(), 'PC')
    a.join({ id: 'h1', key: KEY })
    a.seen({ id: 'box', name: 'Box' }, '192.168.1.20', 47820)
    a.setCursor('box', 'e1', 42)
    a.secretRecords.put(record(SyncTypes.PROVIDER, 'acc', 'p4ssw0rd'), false)
    const epoch = a.epoch()
    const written = readFileSync(path, 'utf8')

    // A run without the keychain: out of the household, and the file is not touched.
    const b = new HouseholdState(path, sealer('k1', false), 'PC')
    expect(b.suspended).toBe(true)
    expect(b.household()).toBeNull()
    expect(b.secretRecords.all(SyncTypes.PROVIDER)).toEqual([])
    expect(readFileSync(path, 'utf8')).toBe(written)

    // The next run, with it: everything is back.
    const c = new HouseholdState(path, sealer(), 'PC')
    expect(c.suspended).toBe(false)
    expect(c.household()?.id).toBe('h1')
    expect(c.peers().map((p) => p.id)).toEqual(['box'])
    expect(c.cursor('box', 'e1')).toBe(42)
    expect(c.epoch()).toBe(epoch)
    expect(c.secretRecords.get(SyncTypes.PROVIDER, 'acc')?.value).toBe('p4ssw0rd')
  })

  it('takes a new epoch and forgets its cursors when only the secret records are lost', () => {
    const path = file()
    const a = new HouseholdState(path, sealer(), 'PC')
    a.join({ id: 'h1', key: KEY })
    a.secretRecords.put(record(SyncTypes.SETTING, 'tmdbKey', 'secret'), false)
    a.setCursor('box', 'e1', 42)
    const epoch = a.epoch()
    const stored = JSON.parse(readFileSync(path, 'utf8')) as { secretsEnc: string }
    stored.secretsEnc = Buffer.from('k1:not json', 'utf8').toString('base64')
    writeFileSync(path, JSON.stringify(stored))

    const b = new HouseholdState(path, sealer(), 'PC')
    expect(b.household()?.id, 'still in the household').toBe('h1')
    expect(b.secretRecords.all(SyncTypes.SETTING)).toEqual([])
    expect(b.cursor('box', 'e1'), 'the others are asked for everything again').toBe(0)
    expect(b.epoch(), 'and take everything from this PC again').not.toBe(epoch)
  })

  it('starts afresh from a file that is not what it wrote', () => {
    const path = file()
    writeFileSync(path, '{"deviceId":5,"peers":[{"id":1}],"cursors":{"a":"b"},"householdEnc":"zz"')
    const s = new HouseholdState(path, sealer(), 'PC')
    expect(s.household()).toBeNull()
    expect(s.peers()).toEqual([])
    expect(s.device.id.length).toBeGreaterThan(8)
  })

  it('does not list itself or anyone while out of a household, and keeps a known port', () => {
    const s = new HouseholdState(null, sealer(), 'PC', () => 1)
    s.seen({ id: 'box', name: 'Box' }, '192.168.1.20', 47820)
    expect(s.peers()).toEqual([])
    s.join({ id: 'h1', key: KEY })
    s.seen({ id: s.device.id, name: 'PC' }, '192.168.1.2', 47820)
    s.seen({ id: 'box', name: 'Box' }, '192.168.1.20', 47820)
    s.seen({ id: 'box', name: 'Box renommée' }, '192.168.1.21', 0)
    expect(s.peers()).toEqual([
      { id: 'box', name: 'Box renommée', tv: false, host: '192.168.1.21', port: 47820, seenAt: 1 }
    ])
    s.forget('box')
    expect(s.peers()).toEqual([])
  })

  it('forgets the key, the devices and the secret records on leaving, and tells who listens', () => {
    const path = file()
    const s = new HouseholdState(path, sealer(), 'PC')
    let told = 0
    const stop = s.onChange(() => told++)
    s.join({ id: 'h1', key: KEY })
    s.seen({ id: 'box', name: 'Box' }, '192.168.1.20', 47820)
    s.secretRecords.put(record(SyncTypes.PROVIDER, 'acc', 'secret'), false)
    s.setCursor('box', 'e1', 3)
    const epoch = s.epoch()
    s.leave()
    expect(told).toBe(3)
    expect(s.household()).toBeNull()
    expect(s.peers()).toEqual([])
    expect(s.secretRecords.all(SyncTypes.PROVIDER)).toEqual([])
    expect(s.cursor('box', 'e1')).toBe(0)
    expect(s.epoch()).not.toBe(epoch)
    expect(new HouseholdState(path, sealer(), 'PC').household()).toBeNull()
    stop()
    s.join({ id: 'h2', key: KEY })
    expect(told).toBe(3)
  })

  it('asks the others for everything again when this version syncs a kind it did not before', () => {
    const path = file()
    const s = new HouseholdState(path, sealer(), 'PC')
    s.join({ id: 'h1', key: KEY })
    s.syncing(['provider', 'setting'])
    s.setCursor('box', 'e1', 42)
    s.syncing(['setting', 'provider'])
    expect(s.cursor('box', 'e1'), 'same kinds: nothing to ask again').toBe(42)
    s.syncing(['provider', 'setting', 'progress'])
    expect(s.cursor('box', 'e1')).toBe(0)
    s.setCursor('box', 'e1', 50)
    s.syncing(['provider', 'progress'])
    expect(s.cursor('box', 'e1'), 'a kind dropped: nothing to ask again').toBe(50)
    expect(new HouseholdState(path, sealer(), 'PC').cursor('box', 'e1')).toBe(50)
  })

  it('keeps secret records out of the plain store, and serves both as one ordered list', async () => {
    const state = new HouseholdState(null, sealer(), 'PC')
    const plain = seqStore()
    const split = new SplitRecordStore(state.secretRecords, plain)
    const providers = new MapSource(SyncTypes.PROVIDER)
    const settings = new MapSource(SyncTypes.SETTING)
    const progress = new MapSource(SyncTypes.PROGRESS)
    const engine = new SyncEngine(split, [providers, settings, progress], () => 'pc')

    progress.data.set('M|acc|1', 'p1')
    await engine.scan()
    providers.data.set('acc', 'password')
    await engine.scan()
    progress.data.set('M|acc|2', 'p2')
    settings.data.set('tmdbKey', 'key')
    await engine.scan()

    expect([...plain.rows.values()].map((r) => r.type)).toEqual(['progress', 'progress'])
    expect(JSON.stringify([...plain.rows.values()])).not.toContain('password')
    expect(engine.since(0).records.map((r) => `${r.type}:${r.key}`)).toEqual([
      'progress:M|acc|1',
      'provider:acc',
      'setting:tmdbKey',
      'progress:M|acc|2'
    ])
    // Paged across the two stores without losing or repeating a record.
    const first = engine.since(0, 3)
    expect(first.full).toBe(true)
    expect(engine.since(first.next, 3).records.map((r) => r.key)).toEqual(['M|acc|2'])

    split.put(record(SyncTypes.WATCHED, 'M|acc|1'), true)
    split.put(record(SyncTypes.SETTING, 'main', 'acc'), true)
    expect(
      split
        .pending()
        .map((r) => r.type)
        .sort()
    ).toEqual(['setting', 'watched'])
    split.applied(SyncTypes.SETTING, 'main')
    expect(split.pending().map((r) => r.type)).toEqual(['watched'])
    split.clearTypes([SyncTypes.PROVIDER, SyncTypes.PROGRESS])
    expect(split.all(SyncTypes.PROVIDER)).toEqual([])
    expect(split.all(SyncTypes.PROGRESS)).toEqual([])
    expect(split.get(SyncTypes.SETTING, 'tmdbKey')?.value).toBe('key')
    split.clear()
    expect(engine.since(0).records).toEqual([])
  })

  it('is out of the household even when leaving cannot be written, and writes it once it can', () => {
    const path = file()
    const s = new HouseholdState(path, sealer(), 'PC')
    s.join({ id: 'h1', key: KEY })
    s.seen({ id: 'box', name: 'Box' }, '192.168.1.20', 47820)
    s.secretRecords.put(record(SyncTypes.PROVIDER, 'acc', 'secret'), false)
    const id = s.device.id
    let told = 0
    s.onChange(() => told++)
    const stored = (): { householdEnc: string | null } =>
      JSON.parse(readFileSync(path, 'utf8')) as { householdEnc: string | null }

    // A folder where the file is first written whole: nothing can be written there.
    mkdirSync(`${path}.tmp`)
    expect(() => s.leave()).toThrow()
    expect(s.household(), 'out of it here all the same').toBeNull()
    expect(s.peers()).toEqual([])
    expect(s.secretRecords.all(SyncTypes.PROVIDER)).toEqual([])
    expect(told, 'who listens is told').toBe(1)
    expect(stored().householdEnc, 'the file is the older one').not.toBeNull()
    expect(s.flush(), 'still not written').toBe(false)
    expect(stored().householdEnc).not.toBeNull()

    rmSync(`${path}.tmp`, { recursive: true })
    expect(s.flush(), 'written now').toBe(true)
    expect(stored().householdEnc).toBeNull()
    const again = new HouseholdState(path, sealer(), 'PC')
    expect(again.household()).toBeNull()
    expect(again.peers()).toEqual([])
    expect(again.device.id, 'still the same device').toBe(id)
    expect(s.flush(), 'nothing left to write').toBe(true)
  })

  it('writes the file whole beside itself and moves it into place, never over the one there', () => {
    const path = file()
    const s = new HouseholdState(path, sealer(), 'PC')
    s.join({ id: 'h1', key: KEY })
    s.setCursor('box', 'e1', 1)
    const before = readFileSync(path, 'utf8')
    // A second name for the file as it is now: written in place, it would change with it.
    const kept = `${path}.kept`
    linkSync(path, kept)
    s.setCursor('box', 'e1', 2)
    expect(readFileSync(kept, 'utf8'), 'the file that was there is not written to').toBe(before)
    expect(readFileSync(path, 'utf8')).not.toBe(before)
    expect(existsSync(`${path}.tmp`), 'moved, not copied').toBe(false)
    expect(new HouseholdState(path, sealer(), 'PC').cursor('box', 'e1')).toBe(2)

    // The new file can't be written: the one in place is left as it was.
    const second = readFileSync(path, 'utf8')
    mkdirSync(`${path}.tmp`)
    expect(() => s.setCursor('box', 'e1', 3)).toThrow()
    expect(readFileSync(path, 'utf8')).toBe(second)
    rmSync(`${path}.tmp`, { recursive: true })

    // It is written but can't be moved: the same.
    const rename = vi.spyOn(fs, 'renameSync').mockImplementation(() => {
      throw new Error('disk')
    })
    syncBuiltinESMExports()
    try {
      expect(() => s.setCursor('box', 'e1', 4)).toThrow('disk')
      expect(rename).toHaveBeenCalledWith(`${path}.tmp`, path)
      expect(readFileSync(path, 'utf8')).toBe(second)
      expect(s.flush()).toBe(false)
    } finally {
      rename.mockRestore()
      syncBuiltinESMExports()
    }
    expect(s.flush()).toBe(true)
    expect(new HouseholdState(path, sealer(), 'PC').cursor('box', 'e1')).toBe(4)
  })

  it('draws codes of six digits', () => {
    const codes = Array.from({ length: 200 }, newPairingCode)
    for (const c of codes) expect(c).toMatch(/^\d{6}$/)
    expect(new Set(codes).size).toBeGreaterThan(190)
  })
})
