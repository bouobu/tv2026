/**
 * The merge rules of « Appareils de la maison », case for case with the Android app's
 * `SyncTest.kt`: what holds there must hold here, or the two would disagree on whose
 * change wins.
 */
import { describe, expect, it } from 'vitest'
import { SyncEngine, UnreadableValue, type SyncSource, type ValueBox } from '@main/household/engine'
import {
  MemoryRecordStore,
  PAGE,
  SyncTypes,
  newerThan,
  type SyncRecord
} from '@main/household/records'
import { Device, MapSource } from './helpers'

/** What a node does on the wire, without it: `b` pulls `a`'s records. */
async function exchange(a: Device, b: Device): Promise<void> {
  await b.engine.merge(a.engine.since(0).records)
}

describe('household sync engine', () => {
  it('copies a new value, then its removal', async () => {
    const a = new Device('a')
    const b = new Device('b')
    a.progress.data.set('M|p|1', '10')
    expect(await a.engine.scan()).toBe(true)
    expect(await a.engine.scan(), 'nothing new').toBe(false)
    await exchange(a, b)
    expect(b.progress.data.get('M|p|1')).toBe('10')
    expect(await b.engine.scan(), "applied values aren't sent back as changes").toBe(false)

    a.progress.data.delete('M|p|1')
    expect(await a.engine.scan()).toBe(true)
    await exchange(a, b)
    expect(b.progress.data.has('M|p|1')).toBe(false)
  })

  it('lets the latest change win, both ways', async () => {
    const a = new Device('a', 1000)
    const b = new Device('b', 5000)
    a.progress.data.set('k', 'from a')
    await a.engine.scan()
    b.progress.data.set('k', 'from b')
    await b.engine.scan()
    await exchange(a, b)
    await exchange(b, a)
    expect(a.progress.data.get('k')).toBe('from b')
    expect(b.progress.data.get('k')).toBe('from b')
  })

  it('breaks a tie on the time by the device id, the same on both sides', () => {
    const r = (updatedAt: number, origin: string): SyncRecord => ({
      type: 't',
      key: 'k',
      value: 'v',
      updatedAt,
      origin
    })
    expect(newerThan(r(2, 'a'), r(1, 'z'))).toBe(true)
    expect(newerThan(r(1, 'b'), r(1, 'a'))).toBe(true)
    expect(newerThan(r(1, 'a'), r(1, 'b'))).toBe(false)
    expect(newerThan(r(1, 'a'), r(1, 'a'))).toBe(false)
  })

  it('ends a first meeting with the union: what one side never had is added, not removed', async () => {
    const pc = new Device('pc', 1000)
    const box = new Device('box', 9000)
    pc.progress.data.set('M|p|1', 'only on the PC')
    pc.progress.data.set('M|p|3', 'older, on the PC')
    box.progress.data.set('M|p|2', 'only on the box')
    box.progress.data.set('M|p|3', 'newer, on the box')
    await pc.engine.scan()
    await box.engine.scan()
    await exchange(pc, box)
    await exchange(box, pc)
    for (const d of [pc, box]) {
      expect([...d.progress.data].sort()).toEqual([
        ['M|p|1', 'only on the PC'],
        ['M|p|2', 'only on the box'],
        ['M|p|3', 'newer, on the box']
      ])
      expect(await d.engine.scan(), 'and nothing is sent back as a change').toBe(false)
    }
  })

  it('keeps a record whose provider is missing, applies it later, and never takes it as removed', async () => {
    const a = new Device('a')
    const b = new Device('b')
    a.progress.data.set('M|p|1', '10')
    await a.engine.scan()
    b.progress.blocked.add('M|p|1')
    await exchange(a, b)
    expect(b.progress.data.has('M|p|1')).toBe(false)
    expect(await b.engine.scan(), "a waiting record isn't taken as removed here").toBe(false)
    b.progress.blocked.clear()
    await b.engine.retryPending()
    expect(b.progress.data.get('M|p|1')).toBe('10')
  })

  it('applies what was waiting as soon as its provider arrives in a later exchange', async () => {
    const a = new Device('a')
    const b = new Device('b')
    a.progress.data.set('M|acc|1', '10')
    await a.engine.scan()
    b.progress.blocked.add('M|acc|1')
    await exchange(a, b)
    b.progress.blocked.clear()
    a.providers.data.set('acc', 'password')
    await a.engine.scan()
    await exchange(a, b)
    expect(b.progress.data.get('M|acc|1')).toBe('10')
  })

  it('applies providers before the progress that refers to them, whatever the order received', async () => {
    const order: string[] = []
    const spy = (type: string): SyncSource => ({
      type,
      snapshot: () => new Map(),
      apply: (key) => {
        order.push(`${type}:${key}`)
        return true
      }
    })
    const engine = new SyncEngine(
      new MemoryRecordStore(),
      [spy(SyncTypes.PROGRESS), spy(SyncTypes.PROVIDER), spy(SyncTypes.LIVE_FAVORITE)],
      () => 'me'
    )
    const r = (type: string, key: string): SyncRecord => ({
      type,
      key,
      value: 'v',
      updatedAt: 1,
      origin: 'o'
    })
    await engine.merge([
      r(SyncTypes.LIVE_FAVORITE, '1'),
      r(SyncTypes.PROGRESS, '1'),
      r(SyncTypes.PROGRESS, '2'),
      r(SyncTypes.PROVIDER, '1')
    ])
    expect(order).toEqual(['provider:1', 'progress:1', 'progress:2', 'livefav:1'])
  })

  it('stores passwords sealed, and sends them readable', async () => {
    const a = new Device('a')
    a.providers.data.set('id1', 'secret')
    await a.engine.scan()
    expect(a.records.get(SyncTypes.PROVIDER, 'id1')?.value).toBe('sealed:terces')
    expect(a.engine.since(0).records.map((r) => r.value)).toEqual(['secret'])
    expect(await a.engine.scan()).toBe(false)
  })

  it('never sends a sealed value it can no longer open as a removal', async () => {
    const a = new Device('a')
    a.providers.data.set('acc', 'password')
    await a.engine.scan()
    // The key of the sealed values is lost: the row can't be opened any more.
    const broken: ValueBox = {
      seal: (plain) => `new:${plain}`,
      open: (sealed) => (sealed.startsWith('new:') ? sealed.slice(4) : null)
    }
    const engine = new SyncEngine(
      a.records,
      [a.providers, a.progress],
      () => 'a',
      () => a.clock++,
      broken
    )
    expect(engine.since(0).records.filter((r) => r.type === SyncTypes.PROVIDER)).toEqual([])
    // The next scan records the local value again, readable.
    expect(await engine.scan()).toBe(true)
    expect(
      engine
        .since(0)
        .records.filter((r) => r.type === SyncTypes.PROVIDER)
        .map((r) => r.value)
    ).toEqual(['password'])
  })

  it('drops a value that can never be read instead of keeping it waiting', async () => {
    const got = new Map<string, string>()
    const source: SyncSource = {
      type: SyncTypes.TITLE_CHOICE,
      snapshot: () => new Map([...got].map(([k, value]) => [k, { value }])),
      apply: (key, value) => {
        if (value !== null && !value.endsWith('}')) throw new UnreadableValue('cut')
        if (value === null) got.delete(key)
        else got.set(key, value)
        return true
      }
    }
    const records = new MemoryRecordStore()
    const tv = new SyncEngine(records, [source], () => 'tv')
    await tv.merge([
      {
        type: SyncTypes.TITLE_CHOICE,
        key: 'S|acc|712',
        value: '{"sub":',
        updatedAt: 50,
        origin: 'phone'
      }
    ])
    expect(got.size).toBe(0)
    expect(records.rows.size, 'nothing kept to retry for ever').toBe(0)
    // A readable one for the same key still goes in afterwards.
    await tv.merge([
      {
        type: SyncTypes.TITLE_CHOICE,
        key: 'S|acc|712',
        value: '{"sub":"fr"}',
        updatedAt: 60,
        origin: 'phone'
      }
    ])
    expect([...got.values()]).toEqual(['{"sub":"fr"}'])
  })

  it('keeps as waiting a record its source fails on for another reason', async () => {
    const source: SyncSource = {
      type: SyncTypes.PROGRESS,
      snapshot: () => new Map(),
      apply: () => {
        throw new Error('database busy')
      }
    }
    const records = new MemoryRecordStore()
    const engine = new SyncEngine(records, [source], () => 'me')
    await engine.merge([
      { type: SyncTypes.PROGRESS, key: 'k', value: 'v', updatedAt: 1, origin: 'o' }
    ])
    expect(records.get(SyncTypes.PROGRESS, 'k')?.pending).toBe(true)
  })

  it('does not record its older value over a newer change that still waits here', async () => {
    const a = new Device('a', 1000)
    const b = new Device('b', 1000)
    a.progress.data.set('k', '10 min')
    await a.engine.scan()
    await exchange(a, b)
    // A moves on; B can't apply it for now.
    a.progress.data.set('k', '50 min')
    await a.engine.scan()
    b.progress.blocked.add('k')
    await exchange(a, b)
    expect(b.progress.data.get('k')).toBe('10 min')
    expect(b.records.get(SyncTypes.PROGRESS, 'k')).toMatchObject({ value: '50 min', pending: true })

    // B's scans leave the waiting record alone, and A keeps its change.
    expect(await b.engine.scan()).toBe(false)
    expect(await b.engine.scan()).toBe(false)
    await exchange(b, a)
    expect(a.progress.data.get('k')).toBe('50 min')
    expect(b.records.get(SyncTypes.PROGRESS, 'k')).toMatchObject({ value: '50 min', origin: 'a' })

    // Once B can apply it, it does.
    b.progress.blocked.delete('k')
    await b.engine.retryPending()
    expect(b.progress.data.get('k')).toBe('50 min')
    expect(await b.engine.scan()).toBe(false)
  })

  it('does not bring back a value whose removal still waits here', async () => {
    const a = new Device('a', 1000)
    const b = new Device('b', 1000)
    a.progress.data.set('k', '10 min')
    await a.engine.scan()
    await exchange(a, b)
    a.progress.data.delete('k')
    await a.engine.scan()
    b.progress.blocked.add('k')
    await exchange(a, b)
    expect(b.progress.data.get('k'), 'not removed yet').toBe('10 min')

    expect(await b.engine.scan()).toBe(false)
    await exchange(b, a)
    expect(a.progress.data.has('k'), 'stays removed').toBe(false)
    expect(b.records.get(SyncTypes.PROGRESS, 'k')).toMatchObject({ value: null, pending: true })
  })

  it('still records what the person changes or removes here while a record waits', async () => {
    const a = new Device('a', 1000)
    const b = new Device('b', 1000)
    for (const k of ['changed', 'removed', 'new']) a.progress.data.set(k, '10 min')
    a.progress.data.delete('new')
    await a.engine.scan()
    await exchange(a, b)
    for (const k of ['changed', 'removed']) a.progress.data.set(k, '50 min')
    a.progress.data.set('new', '50 min')
    await a.engine.scan()
    for (const k of ['changed', 'removed', 'new']) b.progress.blocked.add(k)
    await exchange(a, b)
    expect(await b.engine.scan(), 'nothing of its own yet').toBe(false)

    // The person goes on using B.
    b.progress.data.set('changed', '70 min')
    b.progress.data.delete('removed')
    b.progress.data.set('new', '5 min')
    expect(await b.engine.scan()).toBe(true)
    expect(b.records.get(SyncTypes.PROGRESS, 'changed')).toMatchObject({
      value: '70 min',
      origin: 'b',
      pending: false
    })
    expect(b.records.get(SyncTypes.PROGRESS, 'removed')).toMatchObject({
      value: null,
      origin: 'b',
      pending: false
    })
    expect(b.records.get(SyncTypes.PROGRESS, 'new')).toMatchObject({ value: '5 min', origin: 'b' })
    // Later than what waited, so they win on A too.
    await exchange(b, a)
    expect(a.progress.data.get('changed')).toBe('70 min')
    expect(a.progress.data.has('removed')).toBe(false)
    expect(a.progress.data.get('new')).toBe('5 min')
    expect(await b.engine.scan()).toBe(false)
  })

  it('takes its starting point when the record arrives, not at the next look', async () => {
    const a = new Device('a', 1000)
    const b = new Device('b', 1000)
    for (const k of ['changed', 'removed']) a.progress.data.set(k, '10 min')
    await a.engine.scan()
    await exchange(a, b)
    for (const k of ['changed', 'removed']) a.progress.data.set(k, '50 min')
    a.progress.data.set('new', '50 min')
    await a.engine.scan()
    for (const k of ['changed', 'removed', 'new']) b.progress.blocked.add(k)
    await exchange(a, b)

    // The person changes B right away, before B has looked at its own data again.
    b.progress.data.set('changed', '70 min')
    b.progress.data.delete('removed')
    b.progress.data.set('new', '5 min')
    expect(await b.engine.scan()).toBe(true)
    expect(b.records.get(SyncTypes.PROGRESS, 'changed')).toMatchObject({
      value: '70 min',
      origin: 'b',
      pending: false
    })
    expect(b.records.get(SyncTypes.PROGRESS, 'removed')).toMatchObject({ value: null, origin: 'b' })
    expect(b.records.get(SyncTypes.PROGRESS, 'new')).toMatchObject({ value: '5 min', origin: 'b' })
    await exchange(b, a)
    expect(a.progress.data.get('changed')).toBe('70 min')
    expect(a.progress.data.has('removed')).toBe(false)
    expect(a.progress.data.get('new')).toBe('5 min')
  })

  it('takes what it has as the starting point again after a restart, for a record that waits', async () => {
    const records = new MemoryRecordStore()
    const progress = new MapSource(SyncTypes.PROGRESS)
    progress.data.set('k', '10 min')
    progress.blocked.add('k')
    const before = new SyncEngine(records, [progress], () => 'b')
    await before.merge([
      { type: SyncTypes.PROGRESS, key: 'k', value: '50 min', updatedAt: 9000, origin: 'a' }
    ])
    // The app closes and opens again: same records, a new engine.
    const after = new SyncEngine(
      records,
      [progress],
      () => 'b',
      () => 1000
    )
    expect(await after.scan()).toBe(false)
    expect(records.get(SyncTypes.PROGRESS, 'k')).toMatchObject({ value: '50 min', pending: true })
    progress.data.set('k', '70 min')
    expect(await after.scan()).toBe(true)
    expect(records.get(SyncTypes.PROGRESS, 'k')).toMatchObject({
      value: '70 min',
      updatedAt: 9001,
      origin: 'b'
    })
  })

  it('keeps a record waiting even when what this device has cannot be read just then', async () => {
    for (const failing of [
      (): never => {
        throw new Error('database busy')
      },
      () => Promise.reject(new Error('database busy'))
    ]) {
      let broken = true
      const data = new Map([['k', '10 min']])
      const source: SyncSource = {
        type: SyncTypes.PROGRESS,
        snapshot: () =>
          broken ? failing() : new Map([...data].map(([k, value]) => [k, { value }])),
        apply: () => false
      }
      const records = new MemoryRecordStore()
      const engine = new SyncEngine(
        records,
        [source],
        () => 'b',
        () => 1000
      )
      expect(
        await engine.merge([
          { type: SyncTypes.PROGRESS, key: 'k', value: '50 min', updatedAt: 9000, origin: 'a' }
        ])
      ).toBe(true)
      expect(records.get(SyncTypes.PROGRESS, 'k')).toMatchObject({ value: '50 min', pending: true })
      // Readable again: the next scan takes its starting point, and leaves the record alone.
      broken = false
      expect(await engine.scan()).toBe(false)
      data.set('k', '70 min')
      expect(await engine.scan()).toBe(true)
      expect(records.get(SyncTypes.PROGRESS, 'k')).toMatchObject({ value: '70 min', origin: 'b' })
    }
  })

  it('does not take as its starting point what a record of the same batch changed', async () => {
    const b = new Device('b', 1000)
    b.progress.data.set('k', '10 min')
    b.progress.data.set('other', 'x')
    b.progress.blocked.add('other')
    const rec = (key: string, value: string, updatedAt: number): SyncRecord => ({
      type: SyncTypes.PROGRESS,
      key,
      value,
      updatedAt,
      origin: 'a'
    })
    // 'other' waits (what this device has is read), 'k' is applied, then 'k' again waits.
    const second = rec('k', '50 min', 9001)
    const engine = b.engine
    const apply = b.progress.apply.bind(b.progress)
    let calls = 0
    b.progress.apply = (key, value) => (key === 'k' && ++calls === 2 ? false : apply(key, value))
    await engine.merge([rec('other', 'y', 9000), rec('k', '30 min', 9000), second])
    expect(b.progress.data.get('k')).toBe('30 min')
    expect(b.records.get(SyncTypes.PROGRESS, 'k')).toMatchObject({ value: '50 min', pending: true })
    expect(await engine.scan(), 'the waiting record is left alone').toBe(false)
    expect(b.records.get(SyncTypes.PROGRESS, 'k')).toMatchObject({ value: '50 min', origin: 'a' })
  })

  it('only ever dates a record with a whole number of milliseconds', async () => {
    const times = new Map<string, number | undefined>([
      ['half', 9000.5],
      ['nan', Number.NaN],
      ['endless', Number.POSITIVE_INFINITY],
      ['negative', -5],
      ['huge', 2 ** 60],
      ['whole', 9000],
      ['unknown', undefined]
    ])
    const source: SyncSource = {
      type: SyncTypes.PROGRESS,
      snapshot: () => new Map([...times].map(([k, updatedAt]) => [k, { value: 'v', updatedAt }])),
      apply: () => true
    }
    const records = new MemoryRecordStore()
    const engine = new SyncEngine(
      records,
      [source],
      () => 'me',
      () => 5000
    )
    await engine.scan()
    const at = (k: string): number | undefined => records.get(SyncTypes.PROGRESS, k)?.updatedAt
    expect(at('half')).toBe(9000)
    expect(at('whole')).toBe(9000)
    for (const k of ['nan', 'endless', 'negative', 'huge', 'unknown'])
      expect(at(k), `${k}: the clock instead`).toBe(5000)
    for (const r of engine.since(0).records) expect(Number.isSafeInteger(r.updatedAt)).toBe(true)
  })

  it('reads a record its source says it applied, and does not keep, as removed here', async () => {
    // The promise a source makes by answering true (see `SyncSource.apply`): a source that
    // breaks it has the value removed on every device.
    const forgetful: SyncSource = {
      type: SyncTypes.PROGRESS,
      snapshot: () => new Map(),
      apply: () => true
    }
    const records = new MemoryRecordStore()
    const engine = new SyncEngine(
      records,
      [forgetful],
      () => 'me',
      () => 5000
    )
    await engine.merge([
      { type: SyncTypes.PROGRESS, key: 'k', value: 'v', updatedAt: 1, origin: 'o' }
    ])
    expect(await engine.scan()).toBe(true)
    expect(records.get(SyncTypes.PROGRESS, 'k')).toMatchObject({ value: null, origin: 'me' })

    // Refusing instead keeps it: nothing is sent back.
    const honest: SyncSource = { ...forgetful, apply: () => false }
    const records2 = new MemoryRecordStore()
    const engine2 = new SyncEngine(
      records2,
      [honest],
      () => 'me',
      () => 5000
    )
    await engine2.merge([
      { type: SyncTypes.PROGRESS, key: 'k', value: 'v', updatedAt: 1, origin: 'o' }
    ])
    expect(await engine2.scan()).toBe(false)
    expect(records2.get(SyncTypes.PROGRESS, 'k')).toMatchObject({ value: 'v', pending: true })
  })

  it('ignores a kind it does not sync, without storing it', async () => {
    const a = new Device('a')
    await a.engine.merge([
      { type: 'some-future-kind', key: 'k', value: 'v', updatedAt: 1, origin: 'o' }
    ])
    expect(a.records.rows.size).toBe(0)
  })

  it('dates a local change after the record it replaces, even when the clock is behind', async () => {
    const a = new Device('a', 1000)
    await a.engine.merge([
      {
        type: SyncTypes.PROGRESS,
        key: 'k',
        value: 'from elsewhere',
        updatedAt: 99_000,
        origin: 'z'
      }
    ])
    a.progress.data.set('k', 'changed here')
    await a.engine.scan()
    expect(a.records.get(SyncTypes.PROGRESS, 'k')).toMatchObject({
      value: 'changed here',
      updatedAt: 99_001,
      origin: 'a'
    })
    a.progress.data.delete('k')
    await a.engine.scan()
    expect(a.records.get(SyncTypes.PROGRESS, 'k')).toMatchObject({
      value: null,
      updatedAt: 99_002,
      origin: 'a'
    })
  })

  it('runs scans and merges one at a time', async () => {
    let inside = 0
    let overlapped = false
    const slow = new MapSource(SyncTypes.PROGRESS)
    const source: SyncSource = {
      type: slow.type,
      snapshot: async () => {
        inside++
        if (inside > 1) overlapped = true
        await new Promise((r) => setTimeout(r, 5))
        inside--
        return slow.snapshot()
      },
      apply: (k, v) => slow.apply(k, v)
    }
    const engine = new SyncEngine(new MemoryRecordStore(), [source], () => 'me')
    await Promise.all([engine.scan(), engine.scan(), engine.scan()])
    expect(overlapped).toBe(false)
  })

  it('pages what it sends and says when there is more', async () => {
    const a = new Device('a')
    for (let i = 0; i < PAGE + 3; i++) a.progress.data.set(`k${i}`, 'v')
    await a.engine.scan()
    const first = a.engine.since(0)
    expect(first.records.length).toBe(PAGE)
    expect(first.full).toBe(true)
    const second = a.engine.since(first.next)
    expect(second.records.length).toBe(3)
    expect(second.full).toBe(false)
    expect(a.engine.since(second.next)).toEqual({ records: [], next: second.next, full: false })
  })
})
