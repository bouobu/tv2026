/**
 * The favourite channels shared with the household: the texts are those of the Android
 * app's `LiveFavSource`, and the PC never changes an order it does not show.
 */

import { readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { SyncEngine, UnreadableValue } from '@main/household/engine'
import { MAX_REMOTE_ID } from '@main/household/media'
import {
  LiveFavSource,
  decodeLiveFav,
  encodeLiveFav,
  FIRST_OWN_POS,
  liveFavKey,
  parseLiveFavKey,
  type LiveFavRow,
  type LiveFavStore
} from '@main/household/liveFavourites'
import { MemoryRecordStore, SyncTypes, type SyncRecord } from '@main/household/records'

const ACC = 'a1b2c3d4e5f6a1b2c3d4e5f6'
const ACC2 = '0123456789abcdef01234567'

class Rows implements LiveFavStore {
  rows: LiveFavRow[] = []
  /** The channels each connection's catalogue has. */
  catalogue = new Set<string>(['default|5', 'default|6', 'default|7', 'default|8'])
  unreadable = false

  all(): LiveFavRow[] {
    if (this.unreadable) throw new Error('the table cannot be read')
    return this.rows.map((r) => ({ ...r }))
  }
  find(sourceId: string, itemId: number): LiveFavRow | undefined {
    return this.rows.find((r) => r.sourceId === sourceId && r.itemId === itemId)
  }
  keep(sourceId: string, itemId: number, hh: string, identity: string): void {
    const row = this.find(sourceId, itemId)
    if (row) Object.assign(row, { hh, identity })
  }
  put(row: LiveFavRow & { hh: string; identity: string }): boolean {
    const here = this.find(row.sourceId, row.itemId)
    if (here) {
      here.hh = row.hh
      here.identity = row.identity
      return true
    }
    if (!this.catalogue.has(`${row.sourceId}|${row.itemId}`)) return false
    this.rows.push({ ...row })
    return true
  }
  remove(sourceId: string, itemId: number): void {
    this.rows = this.rows.filter((r) => !(r.sourceId === sourceId && r.itemId === itemId))
  }
  rehome(sourceId: string, itemId: number, to: string): void {
    const row = this.find(sourceId, itemId)
    if (!row) return
    const standing = this.find(to, itemId)
    if (!standing) {
      row.sourceId = to
      return
    }
    if (standing.identity !== null && standing.identity !== row.identity) return
    standing.hh = standing.hh ?? row.hh
    standing.identity = row.identity
    this.remove(sourceId, itemId)
  }
  /** As the person stars a channel on this PC (`identity`: the account noted, if any). */
  star(
    itemId: number,
    addedAt: number,
    sourceId = 'default',
    identity: string | null = null
  ): void {
    this.rows.push({ sourceId, itemId, addedAt, hh: null, identity })
  }
}

const rec = (key: string, value: string | null, updatedAt = 9000): SyncRecord => ({
  type: SyncTypes.LIVE_FAVORITE,
  key,
  value,
  updatedAt,
  origin: 'box'
})

/** `rows`: the table of a PC that was in a household before (its records are new). */
function device(rows = new Rows()): {
  rows: Rows
  accounts: { list: [string, string][]; unreadable: boolean }
  records: MemoryRecordStore
  engine: SyncEngine
  told: { count: number }
} {
  const accounts = { list: [['default', ACC]] as [string, string][], unreadable: false }
  const told = { count: 0 }
  const identities = {
    identities: (): [string, string][] => {
      if (accounts.unreadable) throw new Error('the connections file cannot be read')
      return accounts.list
    }
  }
  const records = new MemoryRecordStore()
  let clock = 100_000
  const engine = new SyncEngine(
    records,
    [new LiveFavSource(rows, identities, () => void told.count++)],
    () => 'pc',
    () => clock++
  )
  return { rows, accounts, records, engine, told }
}

const held = (records: MemoryRecordStore, key: string): string | null | undefined =>
  records.get(SyncTypes.LIVE_FAVORITE, key)?.value

const FILE = resolve(__dirname, '../../vectors/household-livefav.json')

interface Vectors {
  favourites: { identity: string; id: number; key: string; pos: number; at: number; text: string }[]
}

function build(): Vectors {
  const of = (identity: string, id: number, pos: number, at: number): Vectors['favourites'][0] => ({
    identity,
    id,
    key: liveFavKey(identity, id),
    pos,
    at,
    text: encodeLiveFav({ pos, at })
  })
  return {
    favourites: [
      of(ACC, 0, 0, 0),
      of(ACC, 4521, 12, 1767000000000),
      of(ACC2, MAX_REMOTE_ID, 2147483647, 1767000000001)
    ]
  }
}

describe('household favourite channels', () => {
  it('computes the texts shared with the Android app', () => {
    const now = build()
    if (process.env['HOUSEHOLD_VECTORS'] === 'write') {
      writeFileSync(FILE, JSON.stringify(now, null, 2) + '\n')
    }
    expect(now).toEqual(JSON.parse(readFileSync(FILE, 'utf8')) as Vectors)
  })

  it('writes and reads the text of the Android app', () => {
    expect(encodeLiveFav({ pos: 0, at: 1_700_000_000_000 })).toBe('{"pos":0,"at":1700000000000}')
    expect(decodeLiveFav('{"at":5,"pos":3,"later":true}')).toEqual({ pos: 3, at: 5 })
    expect(liveFavKey(ACC, 42)).toBe(`${ACC}|42`)
    expect(parseLiveFavKey(`${ACC}|42`)).toEqual({ identity: ACC, itemId: 42 })
  })

  it('refuses what can never be a key or a value', () => {
    for (const key of [
      `${ACC}`,
      `${ACC}|1|2`,
      `${ACC}|-1`,
      `${ACC}|1.5`,
      `${ACC}|01`,
      `${ACC}|1099511627776`,
      `${ACC.toUpperCase()}|1`,
      `M|${ACC}|1`
    ]) {
      expect(() => parseLiveFavKey(key), key).toThrow(UnreadableValue)
    }
    for (const value of [
      'x',
      'null',
      '[]',
      '{"pos":1}',
      '{"at":1}',
      '{"pos":"1","at":1}',
      '{"pos":1.5,"at":1}',
      '{"pos":2147483648,"at":1}',
      '{"pos":1,"at":1e30}'
    ]) {
      expect(() => decodeLiveFav(value), value).toThrow(UnreadableValue)
    }
  })

  it('sends a channel starred here after the last one the household has for that provider', async () => {
    const { rows, records, engine } = device()
    await engine.merge([rec(liveFavKey(ACC, 5), '{"pos":4,"at":1000}')])
    rows.star(7, 3000)
    rows.star(6, 2000)
    expect(await engine.scan()).toBe(true)
    expect(held(records, liveFavKey(ACC, 6))).toBe('{"pos":5,"at":2000}')
    expect(held(records, liveFavKey(ACC, 7))).toBe('{"pos":6,"at":3000}')
    // Written down: a later scan says the same, whatever came in between.
    await engine.merge([rec(liveFavKey(ACC, 8), '{"pos":40,"at":4000}')])
    expect(await engine.scan()).toBe(false)
    expect(held(records, liveFavKey(ACC, 6))).toBe('{"pos":5,"at":2000}')
  })

  it('starts far after any place chosen by hand when it knows none of its provider yet', async () => {
    const { rows, records, engine } = device()
    rows.star(5, 1000)
    await engine.scan()
    expect(held(records, liveFavKey(ACC, 5))).toBe(`{"pos":${FIRST_OWN_POS},"at":1000}`)
  })

  it('keeps the order chosen on Android when a PC with stars of its own joins the household', async () => {
    const { rows, records, engine } = device()
    rows.catalogue.add('default|9').add('default|12')
    // Starred on this PC before it was in any household.
    rows.star(5, 3000)
    rows.star(9, 4000)
    rows.star(12, 5000)
    // The look made at joining: dated by the day of each star, not by the joining.
    await engine.scan()
    expect(records.get(SyncTypes.LIVE_FAVORITE, liveFavKey(ACC, 5))?.updatedAt).toBe(3000)
    // The household's own, in the order chosen there (9, 5, 7), each last changed after
    // this PC's stars and before the joining.
    const theirs: [number, string][] = [
      [9, '{"pos":0,"at":2000}'],
      [5, '{"pos":1,"at":2500}'],
      [7, '{"pos":2,"at":2600}']
    ]
    await engine.merge(theirs.map(([id, text]) => rec(liveFavKey(ACC, id), text, 50_000)))
    for (const [id, text] of theirs) {
      expect(held(records, liveFavKey(ACC, id)), `channel ${id}`).toBe(text)
      expect(rows.find('default', id)?.hh, `channel ${id}`).toBe(text)
    }
    // This PC's own star goes after the last one received, not among them.
    const own = decodeLiveFav(held(records, liveFavKey(ACC, 12))!)
    expect(own.pos).toBeGreaterThan(2)
    expect(own).toEqual({ pos: FIRST_OWN_POS + 2, at: 5000 })
    expect(await engine.scan(), 'and nothing is sent back about the others').toBe(false)
    expect(records.get(SyncTypes.LIVE_FAVORITE, liveFavKey(ACC, 9))?.origin).toBe('box')
  })

  it('does not undo what was reordered on Android when the PC leaves and pairs again', async () => {
    const before = device()
    const first = '{"pos":1,"at":1000}'
    await before.engine.merge([rec(liveFavKey(ACC, 5), first)])
    before.rows.star(6, 2000)
    await before.engine.scan()
    const mine = held(before.records, liveFavKey(ACC, 6))!
    // Left: the records are gone, the favourites still carry the texts they had. Paired
    // again: the look at joining tells them dated by their star, not by this moment.
    const { rows, records, engine } = device(before.rows)
    await engine.scan()
    expect(held(records, liveFavKey(ACC, 5))).toBe(first)
    expect(records.get(SyncTypes.LIVE_FAVORITE, liveFavKey(ACC, 5))?.updatedAt).toBe(1000)
    expect(records.get(SyncTypes.LIVE_FAVORITE, liveFavKey(ACC, 6))?.updatedAt).toBe(2000)
    // Meanwhile both were moved on Android: those places stand.
    const moved5 = '{"pos":0,"at":1000}'
    const moved6 = '{"pos":7,"at":2000}'
    await engine.merge([
      rec(liveFavKey(ACC, 5), moved5, 60_000),
      rec(liveFavKey(ACC, 6), moved6, 60_001)
    ])
    expect(rows.find('default', 5)?.hh).toBe(moved5)
    expect(rows.find('default', 6)?.hh).toBe(moved6)
    expect(mine).not.toBe(moved6)
    expect(await engine.scan()).toBe(false)
    expect(held(records, liveFavKey(ACC, 6))).toBe(moved6)
  })

  it('weighs a star of before the household against a removal there by their dates', async () => {
    const { rows, records, engine } = device()
    rows.star(5, 3000)
    rows.star(6, 3000)
    await engine.scan()
    await engine.merge([
      // Un-starred in the household before it was starred here: the star stands.
      rec(liveFavKey(ACC, 5), null, 2000),
      // Un-starred there after: it is the later gesture.
      rec(liveFavKey(ACC, 6), null, 4000)
    ])
    expect(rows.find('default', 5)).toBeDefined()
    expect(held(records, liveFavKey(ACC, 5))).not.toBeNull()
    expect(rows.find('default', 6)).toBeUndefined()
    expect(held(records, liveFavKey(ACC, 6))).toBeNull()
  })

  it('dates a star at this moment at the latest, whatever a text from a clock ahead says', async () => {
    const before = device()
    const ahead = Date.now() + 86_400_000
    const text = `{"pos":1,"at":${ahead}}`
    await before.engine.merge([rec(liveFavKey(ACC, 5), text)])
    const { records, engine } = device(before.rows)
    await engine.scan()
    const told = records.get(SyncTypes.LIVE_FAVORITE, liveFavKey(ACC, 5))!
    expect(told.value).toBe(text)
    expect(told.updatedAt).toBeLessThanOrEqual(Date.now())
  })

  it('dates at the look a favourite whose kept text cannot be read', async () => {
    const { rows, records, engine } = device()
    rows.rows.push({ sourceId: 'default', itemId: 5, addedAt: 1000, hh: 'x', identity: ACC })
    await engine.scan()
    // The engine's clock, not 1970: told that old it would lose against anything.
    expect(records.get(SyncTypes.LIVE_FAVORITE, liveFavKey(ACC, 5))).toMatchObject({
      value: 'x',
      updatedAt: 100_000
    })
  })

  it('keeps the text received as it came, with what a later version may add to it', async () => {
    const { rows, records, engine } = device()
    const text = '{"at":1000,"pos":3,"group":"sport"}'
    await engine.merge([rec(liveFavKey(ACC, 5), text)])
    expect(rows.find('default', 5)?.hh).toBe(text)
    expect(await engine.scan()).toBe(false)
    expect(held(records, liveFavKey(ACC, 5))).toBe(text)
    expect(engine.since(0).records.map((r) => r.value)).toEqual([text])
  })

  it('keeps a favourite received exactly, order included, and sends nothing back about it', async () => {
    const { rows, records, engine, told } = device()
    const text = '{"pos":3,"at":1700000000000}'
    expect(await engine.merge([rec(liveFavKey(ACC, 5), text)])).toBe(true)
    expect(told.count).toBe(1)
    expect(rows.find('default', 5)).toMatchObject({ addedAt: 1_700_000_000_000, hh: text })
    expect(await engine.scan()).toBe(false)
    expect(held(records, liveFavKey(ACC, 5))).toBe(text)
  })

  it('takes a new order for a channel already starred here, without sending it back', async () => {
    const { rows, records, engine } = device()
    rows.star(5, 1000)
    await engine.scan()
    const moved = '{"pos":9,"at":1000}'
    await engine.merge([rec(liveFavKey(ACC, 5), moved, 500_000)])
    expect(rows.find('default', 5)).toMatchObject({ addedAt: 1000, hh: moved })
    expect(await engine.scan()).toBe(false)
    expect(held(records, liveFavKey(ACC, 5))).toBe(moved)
  })

  it('removes here what was removed elsewhere, and everywhere what is removed here', async () => {
    const { rows, records, engine } = device()
    rows.star(5, 1000)
    rows.star(6, 2000)
    await engine.scan()
    await engine.merge([rec(liveFavKey(ACC, 5), null, 500_000)])
    expect(rows.find('default', 5)).toBeUndefined()
    expect(await engine.scan()).toBe(false)
    rows.remove('default', 6)
    expect(await engine.scan()).toBe(true)
    expect(held(records, liveFavKey(ACC, 6))).toBeNull()
  })

  it('leaves waiting a channel this catalogue does not have yet, and takes it once it does', async () => {
    const { rows, records, engine } = device()
    const text = '{"pos":2,"at":1000}'
    await engine.merge([rec(liveFavKey(ACC, 99), text)])
    expect(rows.find('default', 99)).toBeUndefined()
    expect(await engine.scan(), 'not sent as removed').toBe(false)
    expect(held(records, liveFavKey(ACC, 99))).toBe(text)
    rows.catalogue.add('default|99')
    await engine.retryPending()
    expect(rows.find('default', 99)).toMatchObject({ hh: text })
    expect(await engine.scan()).toBe(false)
  })

  it('takes the six favourites received before the channels once they are tried again', async () => {
    const { rows, engine } = device()
    rows.catalogue.clear()
    const ids = [5, 6, 7, 8, 9, 10]
    await engine.merge(ids.map((id, pos) => rec(liveFavKey(ACC, id), `{"pos":${pos},"at":1000}`)))
    expect(rows.rows).toHaveLength(0)
    for (const id of ids) rows.catalogue.add(`default|${id}`)
    await engine.retryPending()
    expect(rows.rows.map((r) => r.itemId).sort((a, b) => a - b)).toEqual(ids)
  })

  it('leaves waiting what belongs to a provider not set up here', async () => {
    const { rows, accounts, engine } = device()
    const text = '{"pos":0,"at":1000}'
    await engine.merge([rec(liveFavKey(ACC2, 5), text)])
    expect(rows.rows).toHaveLength(0)
    expect(await engine.scan()).toBe(false)
    accounts.list.push(['other', ACC2])
    rows.catalogue.add('other|5')
    await engine.retryPending()
    expect(rows.find('other', 5)).toMatchObject({ hh: text })
  })

  it('sends nothing of a list without an account, nor of an id Android cannot hold', async () => {
    const { rows, accounts, records, engine } = device()
    accounts.list.push(['twin', ACC])
    rows.star(5, 1000)
    rows.star(6, 2000, 'playlist')
    rows.star(7, 3000, 'twin')
    rows.star(2 ** 40, 4000)
    await engine.scan()
    expect(records.all(SyncTypes.LIVE_FAVORITE).map((r) => r.key)).toEqual([liveFavKey(ACC, 5)])
    expect(rows.find('playlist', 6)?.hh, 'nothing written on what is not shared').toBeNull()
  })

  it('notes on each favourite the account it is told under, and on one received the account it is for', async () => {
    const { rows, engine } = device()
    rows.star(5, 1000)
    await engine.scan()
    expect(rows.find('default', 5)?.identity).toBe(ACC)
    await engine.merge([rec(liveFavKey(ACC, 6), '{"pos":3,"at":2000}')])
    expect(rows.find('default', 6)?.identity).toBe(ACC)
    // One that had the household's text but said no account takes it at the next look.
    rows.find('default', 6)!.identity = null
    expect(await engine.scan()).toBe(false)
    expect(rows.find('default', 6)).toMatchObject({ identity: ACC, hh: '{"pos":3,"at":2000}' })
  })

  it('does not tell as the new provider’s channels those starred on the one its connection had before', async () => {
    const { rows, accounts, records, engine } = device()
    rows.star(5, 1000)
    rows.star(6, 2000)
    await engine.scan()
    // « Effacer », then another provider typed in the same connection.
    accounts.list = [['default', ACC2]]
    await engine.scan()
    const keys = records.all(SyncTypes.LIVE_FAVORITE).map((r) => r.key)
    expect(
      keys.filter((k) => k.startsWith(ACC2)),
      'nothing under the new provider'
    ).toEqual([])
    expect(rows.rows.map((r) => r.identity)).toEqual([ACC, ACC])
    // The new provider's own channel 5, starred on another device: it takes the place.
    const text = '{"pos":0,"at":8000}'
    await engine.merge([rec(liveFavKey(ACC2, 5), text)])
    expect(rows.find('default', 5)).toMatchObject({ identity: ACC2, hh: text })
    // Its channel 6 un-starred elsewhere is not the old provider's channel 6: that one stays.
    await engine.merge([rec(liveFavKey(ACC2, 6), null)])
    expect(rows.find('default', 6)).toMatchObject({ identity: ACC })
    await engine.scan()
    expect(held(records, liveFavKey(ACC2, 5))).toBe(text)
  })

  it('keeps the favourites of an account typed again under another connection: moved, not removed', async () => {
    const { rows, accounts, records, engine } = device()
    accounts.list = [
      ['default', ACC],
      ['c-old', ACC2]
    ]
    rows.star(5, 1000, 'c-old')
    rows.star(6, 2000, 'c-old')
    rows.star(5, 3000)
    await engine.scan()
    const before = records.all(SyncTypes.LIVE_FAVORITE).map((r) => [r.key, r.value])
    expect(before).toHaveLength(3)
    // The connections file was lost; the accounts are typed again, the second under a new
    // id. Before this PC looks, the household sends its channel 6 again, moved in the order.
    accounts.list = [
      ['default', ACC],
      ['c-new', ACC2]
    ]
    rows.catalogue.add('c-new|6')
    const moved = '{"pos":9,"at":2000}'
    await engine.merge([rec(liveFavKey(ACC2, 6), moved, 9_000_000)])
    await engine.scan()
    const after = records.all(SyncTypes.LIVE_FAVORITE)
    expect(
      after.filter((r) => r.value === null),
      'nothing told as removed'
    ).toEqual([])
    expect(held(records, liveFavKey(ACC2, 5))).toBe('{"pos":1000000,"at":1000}')
    expect(held(records, liveFavKey(ACC2, 6))).toBe(moved)
    expect(held(records, liveFavKey(ACC, 5))).toBe('{"pos":1000000,"at":3000}')
    expect(rows.rows.filter((r) => r.sourceId === 'c-old')).toEqual([])
    expect(rows.find('c-new', 5)).toMatchObject({ identity: ACC2, addedAt: 1000 })
    expect(rows.find('c-new', 6)).toMatchObject({ identity: ACC2, hh: moved })
    expect(rows.find('default', 5)).toMatchObject({ identity: ACC })
    expect(await engine.scan()).toBe(false)
  })

  it('moves every favourite at once when two accounts are typed again in the other order, whichever row comes first', async () => {
    for (const first of ['default', 'conn-a']) {
      const { rows, accounts, records, engine } = device()
      accounts.list = [
        ['default', ACC],
        ['conn-a', ACC2]
      ]
      // Both providers have a channel 5 starred; the table lists one or the other first.
      if (first === 'default') rows.star(5, 1000)
      rows.star(5, 2000, 'conn-a')
      if (first !== 'default') rows.star(5, 1000)
      await engine.scan()
      const before = records.all(SyncTypes.LIVE_FAVORITE).map((r) => [r.key, r.value])
      expect(before).toHaveLength(2)
      // The file is lost; the second account is typed first and becomes the main connection.
      accounts.list = [
        ['default', ACC2],
        ['c-new', ACC]
      ]
      // One look: the favourite that waits for the main connection's place gets it then.
      expect(await engine.scan(), `${first} first: nothing to tell`).toBe(false)
      const after = records.all(SyncTypes.LIVE_FAVORITE)
      expect(
        after.filter((r) => r.value === null),
        `${first} first`
      ).toEqual([])
      expect(after.map((r) => [r.key, r.value])).toEqual(before)
      expect(rows.find('default', 5)).toMatchObject({ identity: ACC2, addedAt: 2000 })
      expect(rows.find('c-new', 5)).toMatchObject({ identity: ACC, addedAt: 1000 })
      expect(rows.find('conn-a', 5)).toBeUndefined()
    }
  })

  it('stops looking when a favourite cannot go home: the place is another provider’s for good', async () => {
    const THIRD = 'ffffffffffffffffffffffff'
    const { rows, accounts, engine } = device()
    accounts.list = [
      ['default', ACC],
      ['c-new', ACC2]
    ]
    // Starred on an account now under 'c-new', where a third provider's channel 5 was left.
    rows.star(5, 1000, 'c-old', ACC2)
    rows.star(5, 2000, 'c-new', THIRD)
    await engine.scan()
    expect(rows.find('c-old', 5)).toMatchObject({ identity: ACC2 })
    expect(rows.find('c-new', 5)).toMatchObject({ identity: THIRD })
  })

  it('does not mix a favourite with another provider’s channel left at the place it would take, nor move those of an account set up twice', async () => {
    const THIRD = 'ffffffffffffffffffffffff'
    const { rows, accounts, engine } = device()
    accounts.list = [
      ['default', ACC],
      ['c-new', ACC2],
      ['twin', ACC]
    ]
    rows.star(5, 1000, 'c-old', ACC2)
    rows.star(5, 500, 'c-new', THIRD)
    rows.star(7, 2000, 'twin', ACC)
    await engine.scan()
    expect(rows.find('c-new', 5)).toMatchObject({ identity: THIRD, hh: null, addedAt: 500 })
    expect(rows.find('c-old', 5)).toMatchObject({ identity: ACC2 })
    expect(rows.find('twin', 7)).toBeDefined()
    expect(rows.find('default', 7)).toBeUndefined()
  })

  it('counts the place of a channel starred here within its own provider', async () => {
    const { rows, accounts, records, engine } = device()
    accounts.list = [
      ['default', ACC],
      ['other', ACC2]
    ]
    await engine.merge([rec(liveFavKey(ACC, 5), '{"pos":4,"at":1000}')])
    rows.star(6, 2000, 'other')
    rows.star(7, 3000)
    await engine.scan()
    expect(held(records, liveFavKey(ACC2, 6)), 'the first of its provider').toBe(
      '{"pos":1000000,"at":2000}'
    )
    expect(held(records, liveFavKey(ACC, 7))).toBe('{"pos":5,"at":3000}')
  })

  it('shows a removal received, and takes with it a favourite that said no account', async () => {
    const { rows, engine, told } = device()
    // Starred before rows said their account, never looked at; the household removes it.
    rows.star(5, 1000)
    expect(rows.find('default', 5)?.identity).toBeNull()
    await engine.merge([rec(liveFavKey(ACC, 5), null)])
    expect(rows.find('default', 5)).toBeUndefined()
    expect(told.count).toBe(1)
    // Nothing there: nothing to show.
    await engine.merge([rec(liveFavKey(ACC, 6), null)])
    expect(told.count).toBe(1)
  })

  it('concludes nothing when the accounts or the favourites cannot be read', async () => {
    const { rows, accounts, records, engine } = device()
    rows.star(5, 1000)
    await engine.scan()
    accounts.unreadable = true
    expect(await engine.scan()).toBe(false)
    accounts.unreadable = false
    rows.unreadable = true
    expect(await engine.scan()).toBe(false)
    expect(held(records, liveFavKey(ACC, 5))).toBe('{"pos":1000000,"at":1000}')
  })

  it('drops what can never be read', async () => {
    const { rows, records, engine } = device()
    await engine.merge([
      rec(`${ACC}|x`, '{"pos":0,"at":1}'),
      rec(liveFavKey(ACC, 5), '{"pos":"a"}')
    ])
    expect(rows.rows).toHaveLength(0)
    expect(records.all(SyncTypes.LIVE_FAVORITE)).toHaveLength(0)
  })
})
