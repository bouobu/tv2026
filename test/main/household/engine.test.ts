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
