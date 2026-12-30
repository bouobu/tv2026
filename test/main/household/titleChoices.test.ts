/**
 * The version of each title last watched, shared with the household. The texts and the
 * merge are those of the Android app (`TitleChoiceSource`, `TitleChoices.synced`).
 */

import { readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { SyncEngine, UnreadableValue } from '@main/household/engine'
import { MAX_REMOTE_ID } from '@main/household/media'
import { myListKey, type MyListKind } from '@main/household/myList'
import { MemoryRecordStore, SyncTypes, type SyncRecord } from '@main/household/records'
import {
  TitleChoiceSource,
  decodeChoice,
  encodeChoice,
  mergeChoice,
  type ChoiceRow,
  type ChoiceStore,
  type ChoiceValue
} from '@main/household/titleChoices'

const ACC = 'a1b2c3d4e5f6a1b2c3d4e5f6'
const ACC2 = '0123456789abcdef01234567'

const value = (over: Partial<ChoiceValue> = {}): ChoiceValue => ({
  subtitle: null,
  audio: null,
  updatedAt: 0,
  subtitleAt: 0,
  audioAt: 0,
  ...over
})

class Rows implements ChoiceStore {
  rows: ChoiceRow[] = []
  all(): ChoiceRow[] {
    return this.rows.map((r) => ({ ...r }))
  }
  find(kind: MyListKind, sourceId: string, itemId: number): ChoiceRow | undefined {
    return this.rows.find((r) => r.kind === kind && r.sourceId === sourceId && r.itemId === itemId)
  }
  keep(kind: MyListKind, sourceId: string, itemId: number, identity: string): void {
    this.find(kind, sourceId, itemId)!.identity = identity
  }
  put(row: ChoiceRow & { identity: string }): void {
    const here = this.find(row.kind, row.sourceId, row.itemId)
    if (here) Object.assign(here, row, mergeChoice(here, row))
    else this.rows.push({ ...row })
  }
  remove(kind: MyListKind, sourceId: string, itemId: number): void {
    this.rows = this.rows.filter((r) => r !== this.find(kind, sourceId, itemId))
  }
  rehome(kind: MyListKind, sourceId: string, itemId: number, to: string): void {
    this.find(kind, sourceId, itemId)!.sourceId = to
  }
  play(itemId: number, updatedAt: number, over: Partial<ChoiceRow> = {}): void {
    this.rows.push({
      kind: 'movie',
      sourceId: 'default',
      itemId,
      identity: null,
      ...value({ updatedAt }),
      ...over
    })
  }
}

const rec = (key: string, text: string | null, updatedAt = 9000): SyncRecord => ({
  type: SyncTypes.TITLE_CHOICE,
  key,
  value: text,
  updatedAt,
  origin: 'box'
})

function device(): {
  rows: Rows
  accounts: { list: [string, string][] }
  records: MemoryRecordStore
  engine: SyncEngine
} {
  const rows = new Rows()
  const accounts = { list: [['default', ACC]] as [string, string][] }
  const records = new MemoryRecordStore()
  let clock = 100_000
  const engine = new SyncEngine(
    records,
    [new TitleChoiceSource(rows, { identities: () => accounts.list })],
    () => 'pc',
    () => clock++
  )
  return { rows, accounts, records, engine }
}

const held = (records: MemoryRecordStore, key: string): string | null | undefined =>
  records.get(SyncTypes.TITLE_CHOICE, key)?.value

const FILE = resolve(__dirname, '../../vectors/household-titlechoice.json')

function build(): { choices: unknown[]; merges: unknown[] } {
  const of = (
    kind: MyListKind,
    identity: string,
    id: number,
    v: ChoiceValue
  ): Record<string, unknown> => ({
    kind,
    identity,
    id,
    key: myListKey(kind, identity, id),
    ...v,
    text: encodeChoice(v)
  })
  const merge = (here: ChoiceValue, remote: ChoiceValue): Record<string, unknown> => ({
    here: encodeChoice(here),
    remote: encodeChoice(remote),
    merged: encodeChoice(mergeChoice(here, remote))
  })
  const t = 1767000000000
  return {
    choices: [
      of('movie', ACC, 0, value()),
      of('movie', ACC, 4521, value({ updatedAt: t })),
      of(
        'series',
        ACC2,
        MAX_REMOTE_ID,
        value({ subtitle: 'off', updatedAt: t, subtitleAt: t + 1 })
      ),
      of(
        'series',
        ACC,
        7,
        value({ subtitle: 'fr', audio: 'en', updatedAt: t, subtitleAt: 5, audioAt: 6 })
      )
    ],
    merges: [
      // Each language from the side that chose it last, the start from the later one.
      merge(
        value({ subtitle: 'fr', audio: 'en', updatedAt: 10, subtitleAt: 30, audioAt: 5 }),
        value({ subtitle: 'off', audio: 'fr', updatedAt: 20, subtitleAt: 25, audioAt: 6 })
      ),
      // At the same moment: the one received.
      merge(
        value({ subtitle: 'fr', audio: 'en', updatedAt: 9, subtitleAt: 7, audioAt: 7 }),
        value({ subtitle: 'de', audio: 'it', updatedAt: 9, subtitleAt: 7, audioAt: 7 })
      ),
      // Never chosen elsewhere: what was chosen here stays.
      merge(value({ audio: 'fr', updatedAt: 9, audioAt: 9 }), value({ updatedAt: 12 })),
      // Started here since: that start stays.
      merge(value({ updatedAt: 15 }), value({ audio: 'en', updatedAt: 12, audioAt: 12 }))
    ]
  }
}

describe('the version last watched, in the household', () => {
  it('computes the texts and the merges shared with the Android app', () => {
    const now = build()
    if (process.env['HOUSEHOLD_VECTORS'] === 'write') {
      writeFileSync(FILE, JSON.stringify(now, null, 2) + '\n')
    }
    expect(now).toEqual(JSON.parse(readFileSync(FILE, 'utf8')))
  })

  it('reads what Android writes, and refuses what it would not read', () => {
    expect(decodeChoice('{"at":5}')).toEqual(value({ updatedAt: 5 }))
    expect(
      decodeChoice('{"audioAt":3,"subAt":2,"at":1,"audio":"en","sub":"fr","later":true}')
    ).toEqual({ subtitle: 'fr', audio: 'en', updatedAt: 1, subtitleAt: 2, audioAt: 3 })
    for (const text of [
      'x',
      '[]',
      '{}',
      '{"at":"1"}',
      '{"at":1,"sub":2}',
      '{"at":1,"audio":2}',
      '{"at":1,"subAt":1.5}',
      '{"at":1,"audioAt":null}'
    ]) {
      expect(() => decodeChoice(text), text).toThrow(UnreadableValue)
    }
  })

  it('tells each language in a text every device can write', async () => {
    const { rows, records, engine } = device()
    // Half a character, as a damaged track name can hold.
    rows.play(5, 1000, { subtitle: 'fr\ud83d', subtitleAt: 1, audio: '\udc00en', audioAt: 1 })
    await engine.scan()
    const told = decodeChoice(held(records, `V|${ACC}|5`)!)
    expect(told).toMatchObject({ subtitle: 'fr\ufffd', audio: '\ufffden' })
  })

  it('tells the copy started here, dated by its latest choice, and nothing twice', async () => {
    const { rows, records, engine } = device()
    rows.play(5, 1000)
    rows.play(6, 1000, { kind: 'series', subtitle: 'fr', subtitleAt: 3000, audioAt: 2000 })
    expect(await engine.scan()).toBe(true)
    expect(held(records, `V|${ACC}|5`)).toBe('{"at":1000}')
    expect(records.get(SyncTypes.TITLE_CHOICE, `S|${ACC}|6`)).toMatchObject({
      value: '{"sub":"fr","at":1000,"subAt":3000,"audioAt":2000}',
      updatedAt: 3000
    })
    expect(rows.find('movie', 'default', 5)?.identity).toBe(ACC)
    expect(await engine.scan()).toBe(false)
  })

  it('dates a choice at this moment at the latest', async () => {
    const { rows, records, engine } = device()
    rows.play(5, Date.now() + 86_400_000)
    await engine.scan()
    expect(records.get(SyncTypes.TITLE_CHOICE, `V|${ACC}|5`)?.updatedAt).toBeLessThanOrEqual(
      Date.now()
    )
  })

  it('knows the copy watched later on another device', async () => {
    const { rows, records, engine } = device()
    // Begun in 4K here, gone on in HD on the TV.
    rows.play(10, 1000)
    await engine.scan()
    await engine.merge([rec(`V|${ACC}|11`, '{"sub":"fr","at":5000,"subAt":4000}', 5000)])
    expect(rows.find('movie', 'default', 11)).toMatchObject({ updatedAt: 5000, subtitle: 'fr' })
    expect(await engine.scan(), 'nothing sent back').toBe(false)
    expect(held(records, `V|${ACC}|10`)).toBe('{"at":1000}')
  })

  it('keeps a language chosen here later than the record received, and tells the two together', async () => {
    const { rows, records, engine } = device()
    rows.play(5, 1000, { audio: 'en', audioAt: 8000 })
    await engine.merge([rec(`V|${ACC}|5`, '{"audio":"fr","at":9000,"audioAt":7000}', 9000)])
    expect(rows.find('movie', 'default', 5)).toMatchObject({ audio: 'en', updatedAt: 9000 })
    expect(await engine.scan()).toBe(true)
    expect(held(records, `V|${ACC}|5`)).toBe('{"audio":"en","at":9000,"audioAt":8000}')
    expect(await engine.scan()).toBe(false)
  })

  it('waits for a provider not set up here, and tells nothing of the one before', async () => {
    const { rows, accounts, records, engine } = device()
    rows.play(5, 1000)
    await engine.scan()
    await engine.merge([rec(`V|${ACC2}|7`, '{"at":2000}')])
    expect(rows.find('movie', 'other', 7)).toBeUndefined()
    expect(await engine.scan(), 'not told as removed').toBe(false)
    accounts.list = [
      ['default', ACC2],
      ['old', ACC]
    ]
    await engine.retryPending()
    expect(await engine.scan(), 'the choice followed its account').toBe(false)
    expect(rows.find('movie', 'old', 5)?.identity).toBe(ACC)
    expect(rows.find('movie', 'default', 7)?.identity).toBe(ACC2)
    accounts.list = [['default', ACC2]]
    rows.play(8, 1000, { identity: ACC })
    await engine.scan()
    expect(held(records, `V|${ACC2}|8`)).toBeUndefined()
  })

  it('removes what another device removed', async () => {
    const { rows, engine } = device()
    rows.play(5, 1000)
    rows.play(5, 1000, { kind: 'series' })
    await engine.scan()
    await engine.merge([rec(`V|${ACC}|5`, null)])
    expect(rows.rows.map((r) => r.kind)).toEqual(['series'])
    expect(await engine.scan()).toBe(false)
  })
})
