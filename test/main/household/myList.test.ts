/**
 * « Ma liste » shared with the household: the favourite films and series of this PC. The
 * texts are those of the Android app's `MyListSource`.
 */

import { readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { SyncEngine, UnreadableValue } from '@main/household/engine'
import { MAX_REMOTE_ID } from '@main/household/media'
import {
  MyListSource,
  decodeMyList,
  encodeMyList,
  myListKey,
  parseMyListKey,
  type MyListKind,
  type MyListRow,
  type MyListStore
} from '@main/household/myList'
import { MemoryRecordStore, SyncTypes, type SyncRecord } from '@main/household/records'

const ACC = 'a1b2c3d4e5f6a1b2c3d4e5f6'
const ACC2 = '0123456789abcdef01234567'

class Rows implements MyListStore {
  rows: MyListRow[] = []
  unreadable = false

  all(): MyListRow[] {
    if (this.unreadable) throw new Error('the table cannot be read')
    return this.rows.map((r) => ({ ...r }))
  }
  find(kind: MyListKind, sourceId: string, itemId: number): MyListRow | undefined {
    return this.rows.find((r) => r.kind === kind && r.sourceId === sourceId && r.itemId === itemId)
  }
  keep(kind: MyListKind, sourceId: string, itemId: number, hh: string, identity: string): void {
    const row = this.find(kind, sourceId, itemId)
    if (row) Object.assign(row, { hh, identity })
  }
  put(row: MyListRow & { hh: string; identity: string }): void {
    const here = this.find(row.kind, row.sourceId, row.itemId)
    if (here && (here.identity === null || here.identity === row.identity)) {
      Object.assign(here, { hh: row.hh, identity: row.identity })
      return
    }
    this.remove(row.kind, row.sourceId, row.itemId)
    this.rows.push({ ...row })
  }
  remove(kind: MyListKind, sourceId: string, itemId: number): void {
    this.rows = this.rows.filter(
      (r) => !(r.kind === kind && r.sourceId === sourceId && r.itemId === itemId)
    )
  }
  rehome(kind: MyListKind, sourceId: string, itemId: number, to: string): void {
    const row = this.find(kind, sourceId, itemId)
    if (row && !this.find(kind, to, itemId)) row.sourceId = to
  }
  /** As the person stars a title on this PC. */
  star(kind: MyListKind, itemId: number, addedAt: number, over: Partial<MyListRow> = {}): void {
    this.rows.push({
      kind,
      sourceId: 'default',
      itemId,
      name: `FR - Titre ${itemId} (2021) 4K`,
      cleanTitle: `Titre ${itemId}`,
      image: null,
      addedAt,
      hh: null,
      identity: null,
      ...over
    })
  }
}

const rec = (key: string, value: string | null, updatedAt = 9000): SyncRecord => ({
  type: SyncTypes.MY_LIST,
  key,
  value,
  updatedAt,
  origin: 'box'
})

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
    [new MyListSource(rows, identities, () => void told.count++)],
    () => 'pc',
    () => clock++
  )
  return { rows, accounts, records, engine, told }
}

const held = (records: MemoryRecordStore, key: string): string | null | undefined =>
  records.get(SyncTypes.MY_LIST, key)?.value

const FILE = resolve(__dirname, '../../vectors/household-mylist.json')

interface Vector {
  kind: MyListKind
  identity: string
  id: number
  key: string
  title: string
  image: string | null
  at: number
  text: string
}

function build(): { titles: Vector[] } {
  const of = (
    kind: MyListKind,
    identity: string,
    id: number,
    title: string,
    image: string | null,
    at: number
  ): Vector => ({
    kind,
    identity,
    id,
    key: myListKey(kind, identity, id),
    title,
    image,
    at,
    text: encodeMyList({ title, image, at })
  })
  return {
    titles: [
      of('movie', ACC, 0, '', null, 0),
      of('movie', ACC, 4521, 'Big Buck Bunny', 'https://img.example/a.jpg?x=1&y=2', 1767000000000),
      of('series', ACC2, MAX_REMOTE_ID, '« L’Été » "deux" \\ / <é> 😀\u2028\t', null, 1767000000001)
    ]
  }
}

describe('« Ma liste » of the household', () => {
  it('computes the texts shared with the Android app', () => {
    const now = build()
    if (process.env['HOUSEHOLD_VECTORS'] === 'write') {
      writeFileSync(FILE, JSON.stringify(now, null, 2) + '\n')
    }
    expect(now).toEqual(JSON.parse(readFileSync(FILE, 'utf8')))
    for (const v of now.titles) {
      expect(parseMyListKey(v.key)).toEqual({ kind: v.kind, identity: v.identity, itemId: v.id })
      expect(decodeMyList(v.text)).toEqual({ title: v.title, image: v.image, at: v.at })
    }
  })

  it('refuses what can never be a key or a value', () => {
    for (const key of [
      `${ACC}|1`,
      `V|${ACC}`,
      `V|${ACC}|1|2`,
      `M|${ACC}|1`,
      `v|${ACC}|1`,
      `V|${ACC}|-1`,
      `V|${ACC}|01`,
      `V|${ACC}|1099511627776`,
      `V|${ACC.toUpperCase()}|1`
    ]) {
      expect(() => parseMyListKey(key), key).toThrow(UnreadableValue)
    }
    for (const value of [
      'x',
      'null',
      '[]',
      '{"title":"a"}',
      '{"at":1}',
      '{"title":1,"at":1}',
      '{"title":"a","image":3,"at":1}',
      '{"title":"a","at":1.5}'
    ]) {
      expect(() => decodeMyList(value), value).toThrow(UnreadableValue)
    }
  })

  it('tells a film and a series starred here, dated by the day of the star', async () => {
    const { rows, records, engine } = device()
    rows.star('movie', 5, 1000, { image: 'https://img.example/5.jpg' })
    rows.star('series', 5, 2000)
    expect(await engine.scan()).toBe(true)
    // Under a clean title, as Android writes it: it shows the text as it comes.
    expect(held(records, `V|${ACC}|5`)).toBe(
      '{"title":"Titre 5","image":"https://img.example/5.jpg","at":1000}'
    )
    expect(held(records, `S|${ACC}|5`)).toBe('{"title":"Titre 5","at":2000}')
    expect(records.get(SyncTypes.MY_LIST, `V|${ACC}|5`)?.updatedAt).toBe(1000)
    expect(rows.find('movie', 'default', 5)?.identity).toBe(ACC)
    expect(await engine.scan(), 'and says the same at the next look').toBe(false)
    // Not in the grouped catalogue: its own name, without the language tag.
    rows.star('movie', 6, 3000, { cleanTitle: null })
    await engine.scan()
    expect(held(records, `V|${ACC}|6`)).toBe('{"title":"Titre 6 (2021) 4K","at":3000}')
    // The catalogue renames it later: what was told stays, nothing goes back and forth.
    rows.find('movie', 'default', 5)!.cleanTitle = 'Autre titre'
    expect(await engine.scan()).toBe(false)
  })

  it('tells the title and the picture in a text every device can write', async () => {
    const { rows, records, engine } = device()
    // Half a character, as a provider's cut name can hold.
    rows.star('movie', 5, 1000, { cleanTitle: 'Dune\ud83d', image: 'https://img.example/\udc00' })
    await engine.scan()
    expect(decodeMyList(held(records, `V|${ACC}|5`)!)).toMatchObject({
      title: 'Dune\ufffd',
      image: 'https://img.example/\ufffd'
    })
  })

  it('keeps what it receives, gives the text back as it came, and sends nothing back', async () => {
    const { rows, records, engine, told } = device()
    const text = '{"at":1700000000000,"title":"Dune","image":null,"later":1}'
    await engine.merge([rec(`V|${ACC}|5`, text)])
    expect(rows.find('movie', 'default', 5)).toMatchObject({
      name: 'Dune',
      image: null,
      addedAt: 1_700_000_000_000,
      hh: text,
      identity: ACC
    })
    expect(rows.find('series', 'default', 5)).toBeUndefined()
    expect(told.count).toBe(1)
    expect(await engine.scan()).toBe(false)
    expect(held(records, `V|${ACC}|5`)).toBe(text)
  })

  it('makes one list of the two at a first meeting: nothing is lost on either side', async () => {
    const { rows, records, engine } = device()
    rows.star('movie', 1, 1000)
    rows.star('movie', 2, 5000)
    await engine.scan()
    // The household has films 2 (added there before) and 3, and never had film 1.
    await engine.merge([
      rec(`V|${ACC}|2`, '{"title":"Deux","at":2000}', 2000),
      rec(`V|${ACC}|3`, '{"title":"Trois","at":3000}', 3000)
    ])
    expect(rows.rows.map((r) => r.itemId).sort()).toEqual([1, 2, 3])
    expect(held(records, `V|${ACC}|2`), 'the later star stands').toContain('"at":5000')
    expect(await engine.scan()).toBe(false)
    expect(records.all(SyncTypes.MY_LIST).every((r) => r.value !== null)).toBe(true)
  })

  it('takes off here what was started or removed on Android after the star, not before it', async () => {
    const { rows, engine, told } = device()
    rows.star('movie', 1, 3000)
    rows.star('movie', 2, 3000)
    rows.star('series', 2, 3000)
    await engine.scan()
    await engine.merge([rec(`V|${ACC}|1`, null, 2000), rec(`V|${ACC}|2`, null, 4000)])
    expect(rows.find('movie', 'default', 1)).toBeDefined()
    expect(rows.find('movie', 'default', 2)).toBeUndefined()
    expect(rows.find('series', 'default', 2), 'the series of the same number').toBeDefined()
    expect(told.count).toBe(1)
    expect(await engine.scan()).toBe(false)
  })

  it('tells a star taken off here, and one put back after it was removed elsewhere', async () => {
    const { rows, records, engine } = device()
    rows.star('movie', 1, 1000)
    await engine.scan()
    rows.remove('movie', 'default', 1)
    expect(await engine.scan()).toBe(true)
    expect(held(records, `V|${ACC}|1`)).toBeNull()
    rows.star('movie', 1, 200_000)
    expect(await engine.scan()).toBe(true)
    expect(held(records, `V|${ACC}|1`)).toBe('{"title":"Titre 1","at":200000}')
  })

  it('leaves waiting what belongs to a provider not set up here', async () => {
    const { rows, accounts, engine } = device()
    await engine.merge([rec(`S|${ACC2}|5`, '{"title":"Dark","at":1000}')])
    expect(rows.rows).toHaveLength(0)
    expect(await engine.scan(), 'not told as removed').toBe(false)
    accounts.list.push(['other', ACC2])
    await engine.retryPending()
    expect(rows.find('series', 'other', 5)).toMatchObject({ name: 'Dark' })
    expect(await engine.scan()).toBe(false)
  })

  it('never tells, nor removes, a title of the provider its connection had before', async () => {
    const { rows, accounts, records, engine } = device()
    rows.star('movie', 5, 1000)
    rows.star('movie', 6, 2000)
    await engine.scan()
    accounts.list = [['default', ACC2]]
    await engine.scan()
    expect(records.all(SyncTypes.MY_LIST).filter((r) => r.key.includes(ACC2))).toEqual([])
    await engine.merge([
      rec(`V|${ACC2}|6`, null, 9_000_000),
      rec(`V|${ACC2}|5`, '{"title":"Autre film","at":8000}', 9_000_000)
    ])
    expect(rows.find('movie', 'default', 6)).toMatchObject({ identity: ACC })
    expect(rows.find('movie', 'default', 5), 'its own film 5 takes the place').toMatchObject({
      identity: ACC2,
      name: 'Autre film',
      addedAt: 8000
    })
  })

  it('dates a star at this moment at the latest, whatever a text from a clock ahead says', async () => {
    const before = device()
    const text = `{"title":"Dune","at":${Date.now() + 86_400_000}}`
    await before.engine.merge([rec(`V|${ACC}|5`, text)])
    // Left, then paired again: the records are gone, the favourite still has its text.
    const { records, engine } = device(before.rows)
    await engine.scan()
    const told = records.get(SyncTypes.MY_LIST, `V|${ACC}|5`)!
    expect(told.value).toBe(text)
    expect(told.updatedAt).toBeLessThanOrEqual(Date.now())
  })

  it('does not take the series of the same number for the film removed', async () => {
    const { rows, engine } = device()
    // This provider's series 5, and a film 5 left by the provider the connection had before.
    rows.star('series', 5, 1000, { identity: ACC })
    rows.star('movie', 5, 1000, { identity: ACC2 })
    await engine.merge([rec(`V|${ACC}|5`, null)])
    expect(rows.find('movie', 'default', 5)).toMatchObject({ identity: ACC2 })
    expect(rows.find('series', 'default', 5)).toBeDefined()
  })

  it('follows an account typed again under another connection: moved, not removed', async () => {
    const { rows, accounts, records, engine } = device()
    accounts.list = [['c-old', ACC]]
    rows.star('movie', 5, 1000, { sourceId: 'c-old' })
    rows.star('series', 5, 2000, { sourceId: 'c-old' })
    await engine.scan()
    accounts.list = [['c-new', ACC]]
    expect(await engine.scan()).toBe(false)
    expect(rows.rows.map((r) => [r.kind, r.sourceId])).toEqual([
      ['movie', 'c-new'],
      ['series', 'c-new']
    ])
    expect(records.all(SyncTypes.MY_LIST).every((r) => r.value !== null)).toBe(true)
  })

  it('tells nothing of a list without an account, nor of an id Android cannot hold', async () => {
    const { rows, records, engine } = device()
    rows.star('movie', 5, 1000, { sourceId: 'playlist' })
    rows.star('movie', 2 ** 40, 1000)
    expect(await engine.scan()).toBe(false)
    expect(records.all(SyncTypes.MY_LIST)).toEqual([])
    expect(rows.rows.every((r) => r.hh === null)).toBe(true)
  })

  it('concludes nothing when the accounts or the favourites cannot be read', async () => {
    const { rows, accounts, records, engine } = device()
    rows.star('movie', 5, 1000)
    await engine.scan()
    accounts.unreadable = true
    expect(await engine.scan()).toBe(false)
    accounts.unreadable = false
    rows.unreadable = true
    expect(await engine.scan()).toBe(false)
    expect(held(records, `V|${ACC}|5`)).toBe('{"title":"Titre 5","at":1000}')
  })

  it('drops what can never be read, without touching the favourite that is here', async () => {
    const { rows, records, engine } = device()
    rows.star('movie', 5, 1000)
    await engine.scan()
    await engine.merge([
      rec(`V|${ACC}|5`, '{"title":3,"at":1}', 9_000_000),
      rec(`X|${ACC}|6`, null, 9_000_000)
    ])
    expect(rows.find('movie', 'default', 5)).toBeDefined()
    expect(held(records, `V|${ACC}|5`)).toBe('{"title":"Titre 5","at":1000}')
    expect(records.all(SyncTypes.MY_LIST)).toHaveLength(1)
  })
})
