/**
 * « Appareils de la maison » — resume points and « Vu » marks on the PC, against a store
 * kept in memory (the SQLite one is tested where SQLite runs). The texts shared with the
 * Android app are in `test/vectors/household-media.json`, read by both sides.
 */

import { readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { SyncEngine, UnreadableValue } from '@main/household/engine'
import {
  MAX_REMOTE_ID,
  ResumeSource,
  WatchedSource,
  decodeProgress,
  decodeWatched,
  encodeProgress,
  encodeWatched,
  mediaKey,
  parseMediaKey,
  withoutMark,
  withoutResume,
  type MediaKind,
  type MediaRow,
  type MediaStore,
  type ProgressValue,
  type WatchedValue
} from '@main/household/media'
import { MemoryRecordStore, SyncTypes, type SyncRecord } from '@main/household/records'

const FILE = resolve(__dirname, '../../vectors/household-media.json')

const ACC = 'a1b2c3d4e5f6a1b2c3d4e5f6'
const ACC2 = '0123456789abcdef01234567'

const PROGRESS: ProgressValue[] = [
  // A film, as the PC writes it: nothing optional.
  {
    pos: 754000,
    dur: 5400000,
    title: 'Le Film',
    at: 1767000000000,
    ext: '',
    sub: null,
    parent: null,
    image: null,
    fin: false
  },
  // An episode, as Android writes it: everything.
  {
    pos: 1200500,
    dur: 2700123,
    title: 'La Série "bis" \\ é€ 😀',
    at: 1767000000001,
    ext: 'mkv',
    sub: 'S1 É3 · Le titre\td’un épisode',
    parent: `${ACC}|4521`,
    image: 'https://img.example/p.jpg?a=1&b=</script>',
    fin: false
  },
  // Finished, and the card of the next episode (nothing watched yet).
  {
    pos: 5400000,
    dur: 5400000,
    title: 'Fini',
    at: 1767000000002,
    ext: 'mp4',
    sub: null,
    parent: null,
    image: null,
    fin: true
  },
  {
    pos: 0,
    dur: 0,
    title: 'La Série',
    at: 1767000000003,
    ext: 'mkv',
    sub: 'S1 É4 · Suite',
    parent: `${ACC}|4521`,
    image: null,
    fin: false
  }
]

const WATCHED: WatchedValue[] = [
  { at: 1767000000000, parent: null },
  { at: 1767000000001, parent: `${ACC}|4521` }
]

interface Vectors {
  keys: { kind: 'M' | 'E'; identity: string; id: number; key: string }[]
  progress: (ProgressValue & { text: string })[]
  watched: (WatchedValue & { text: string })[]
}

function build(): Vectors {
  return {
    keys: [
      { kind: 'M', identity: ACC, id: 0, key: mediaKey('movie', ACC, 0) },
      { kind: 'M', identity: ACC, id: 98765, key: mediaKey('movie', ACC, 98765) },
      { kind: 'E', identity: ACC2, id: MAX_REMOTE_ID, key: mediaKey('series', ACC2, MAX_REMOTE_ID) }
    ],
    progress: PROGRESS.map((v) => ({ ...v, text: encodeProgress(v) })),
    watched: WATCHED.map((v) => ({ ...v, text: encodeWatched(v) }))
  }
}

class Rows implements MediaStore {
  readonly rows = new Map<string, MediaRow>()
  unreadable = false
  private id = (s: string, k: MediaKind, i: number): string => `${s}/${k}/${i}`

  all(): MediaRow[] {
    if (this.unreadable) throw new Error('database is locked')
    return [...this.rows.values()].map((r) => ({ ...r }))
  }
  get(sourceId: string, kind: MediaKind, itemId: number): MediaRow | null {
    const r = this.rows.get(this.id(sourceId, kind, itemId))
    return r ? { ...r } : null
  }
  put(row: MediaRow): void {
    this.rows.set(this.id(row.sourceId, row.kind, row.itemId), { ...row })
  }
  remove(sourceId: string, kind: MediaKind, itemId: number): void {
    this.rows.delete(this.id(sourceId, kind, itemId))
  }

  /** A film being watched, not saved. */
  film(sourceId: string, itemId: number): MediaRow {
    return {
      sourceId,
      kind: 'movie',
      itemId,
      positionSecs: 300,
      durationSecs: null,
      watched: false,
      updatedAt: 5000,
      name: 'Le Film',
      image: null,
      ext: null,
      seriesId: null,
      hhProgress: null,
      hhProgressFp: null,
      hhWatched: null,
      hhIdentity: null
    }
  }

  /** What the player and the screens do (`progressRepo.saveProgress`): the household's texts stay. */
  save(
    p: Partial<MediaRow> & Pick<MediaRow, 'kind' | 'itemId' | 'positionSecs' | 'watched'>,
    sourceId = 'default'
  ): void {
    const old = this.get(sourceId, p.kind, p.itemId)
    this.put({
      sourceId,
      durationSecs: old?.durationSecs ?? null,
      updatedAt: 5000,
      name: old?.name ?? 'Le Film',
      image: old?.image ?? null,
      ext: old?.ext ?? null,
      seriesId: old?.seriesId ?? null,
      hhProgress: old?.hhProgress ?? null,
      hhProgressFp: old?.hhProgressFp ?? null,
      hhWatched: old?.hhWatched ?? null,
      hhIdentity: old?.hhIdentity ?? null,
      ...p
    })
  }
}

const rec = (type: string, key: string, value: string | null, updatedAt = 9000): SyncRecord => ({
  type,
  key,
  value,
  updatedAt,
  origin: 'box'
})

function device(): {
  rows: Rows
  accounts: { list: [string, string][]; unreadable: boolean }
  records: MemoryRecordStore
  engine: SyncEngine
  told: { count: number }
} {
  const rows = new Rows()
  const accounts = { list: [['default', ACC]] as [string, string][], unreadable: false }
  const told = { count: 0 }
  const identities = {
    identities: (): [string, string][] => {
      if (accounts.unreadable) throw new Error('the connections file cannot be read')
      return accounts.list
    }
  }
  const changed = (): void => void told.count++
  const records = new MemoryRecordStore()
  let clock = 100_000
  const engine = new SyncEngine(
    records,
    [
      new ResumeSource(
        rows,
        identities,
        changed,
        // As the app wires it: the record held for this key still waits to be taken here.
        (key) => records.get(SyncTypes.PROGRESS, key)?.pending === true
      ),
      new WatchedSource(rows, identities, changed)
    ],
    () => 'pc',
    () => clock++
  )
  return { rows, accounts, records, engine, told }
}

const FILM = mediaKey('movie', ACC, 7)
const EP = mediaKey('series', ACC, 31)
const held = (records: MemoryRecordStore, type: string, key: string): string | null | undefined =>
  records.get(type, key)?.value

describe('household resume points and « Vu » marks', () => {
  it('computes the texts shared with the Android app', () => {
    const now = build()
    if (process.env['HOUSEHOLD_VECTORS'] === 'write') {
      writeFileSync(FILE, JSON.stringify(now, null, 2) + '\n')
    }
    expect(now).toEqual(JSON.parse(readFileSync(FILE, 'utf8')) as Vectors)
  })

  it('reads back what it writes, and what Android leaves out', () => {
    for (const v of PROGRESS) expect(decodeProgress(encodeProgress(v))).toEqual(v)
    for (const v of WATCHED) expect(decodeWatched(encodeWatched(v))).toEqual(v)
    expect(encodeProgress(PROGRESS[0]!)).toBe(
      '{"pos":754000,"dur":5400000,"title":"Le Film","at":1767000000000}'
    )
    expect(encodeWatched(WATCHED[0]!)).toBe('{"at":1767000000000}')
    // A field of a later version is no obstacle.
    expect(decodeProgress('{"pos":1,"dur":2,"title":"t","at":3,"later":[1]}').pos).toBe(1)
  })

  it('refuses what can never be a key or a value', () => {
    expect(parseMediaKey(FILM)).toEqual({ kind: 'movie', identity: ACC, itemId: 7 })
    for (const key of [
      `S|${ACC}|7`,
      `M|${ACC}`,
      `M|${ACC}|7|8`,
      `M|${ACC}|-1`,
      `M|${ACC}|07`,
      `M|${ACC}|1.5`,
      `M|${ACC}|${MAX_REMOTE_ID + 1}`,
      `M|ABCDEF|7`,
      ''
    ]) {
      expect(() => parseMediaKey(key), key).toThrow(UnreadableValue)
    }
    for (const text of [
      'not json',
      'null',
      '[]',
      '{"pos":1,"dur":2,"title":"t"}',
      '{"pos":1.5,"dur":2,"title":"t","at":3}',
      '{"pos":"1","dur":2,"title":"t","at":3}',
      '{"pos":1,"dur":2,"title":7,"at":3}',
      '{"pos":1,"dur":2,"title":"t","at":3,"fin":"yes"}',
      '{"pos":1,"dur":2,"title":"t","at":3,"parent":5}'
    ]) {
      expect(() => decodeProgress(text), text).toThrow(UnreadableValue)
    }
    for (const text of ['{}', '{"at":"1"}', '{"at":1,"parent":2}', '7']) {
      expect(() => decodeWatched(text), text).toThrow(UnreadableValue)
    }
  })

  it('sends what is being watched here, written as Android writes it', async () => {
    const { rows, records, engine } = device()
    rows.save({ kind: 'movie', itemId: 7, positionSecs: 754, durationSecs: 5400, watched: false })
    rows.save({
      kind: 'series',
      itemId: 31,
      positionSecs: 1200,
      durationSecs: 2700.5,
      watched: false,
      name: 'La Série S01E03',
      ext: 'mkv',
      seriesId: 4521,
      image: 'https://img.example/p.jpg',
      updatedAt: 6000.7
    })
    expect(await engine.scan()).toBe(true)
    expect(held(records, SyncTypes.PROGRESS, FILM)).toBe(
      '{"pos":754000,"dur":5400000,"title":"Le Film","at":5000}'
    )
    expect(held(records, SyncTypes.PROGRESS, EP)).toBe(
      `{"pos":1200000,"dur":2700500,"title":"La Série","at":6000,"ext":"mkv","sub":"S1 É3","parent":"${ACC}|4521","image":"https://img.example/p.jpg"}`
    )
    expect(records.get(SyncTypes.PROGRESS, FILM)?.updatedAt).toBe(5000)
    expect(records.all(SyncTypes.WATCHED)).toEqual([])
    expect(await engine.scan(), 'nothing moved: nothing new').toBe(false)
  })

  it('leaves out what belongs to no account of the household, and never sends half a picture', async () => {
    const { rows, accounts, records, engine } = device()
    accounts.list = [
      ['default', ACC],
      ['conn-twin', ACC],
      ['conn-b', ACC2]
    ]
    rows.save({ kind: 'movie', itemId: 7, positionSecs: 100, watched: false })
    rows.save({ kind: 'movie', itemId: 7, positionSecs: 200, watched: false }, 'conn-twin')
    rows.save({ kind: 'movie', itemId: 8, positionSecs: 300, watched: true }, 'conn-b')
    rows.save({ kind: 'movie', itemId: 9, positionSecs: 400, watched: false }, 'conn-unknown')
    rows.save({ kind: 'movie', itemId: MAX_REMOTE_ID + 1, positionSecs: 500, watched: false })
    rows.save({ kind: 'movie', itemId: 1.5, positionSecs: 500, watched: false })
    await engine.scan()
    // The same account set up twice: the first connection stands for it.
    expect(records.all(SyncTypes.PROGRESS).map((r) => r.key)).toEqual([FILM])
    expect(held(records, SyncTypes.PROGRESS, FILM)).toContain('"pos":100000')
    expect(records.all(SyncTypes.WATCHED).map((r) => r.key)).toEqual([mediaKey('movie', ACC2, 8)])

    // Unreadable accounts or table: nothing is concluded, least of all removals.
    accounts.unreadable = true
    expect(await engine.scan()).toBe(false)
    accounts.unreadable = false
    rows.unreadable = true
    expect(await engine.scan()).toBe(false)
    rows.unreadable = false
    expect(held(records, SyncTypes.PROGRESS, FILM)).toContain('"pos":100000')
    expect(held(records, SyncTypes.WATCHED, mediaKey('movie', ACC2, 8))).not.toBeNull()
    expect(await engine.scan()).toBe(false)
  })

  it('keeps a resume point received exactly, and sends nothing back about it', async () => {
    const { rows, records, engine, told } = device()
    const text = encodeProgress(PROGRESS[1]!)
    expect(await engine.merge([rec(SyncTypes.PROGRESS, EP, text)])).toBe(true)
    expect(told.count).toBe(1)
    expect(rows.get('default', 'series', 31)).toMatchObject({
      positionSecs: 1200.5,
      durationSecs: 2700.123,
      watched: false,
      updatedAt: 1767000000001,
      name: 'La Série "bis" \\ é€ 😀 S01E03',
      ext: 'mkv',
      seriesId: 4521,
      image: 'https://img.example/p.jpg?a=1&b=</script>'
    })
    expect(await engine.scan(), 'given back as received').toBe(false)
    expect(held(records, SyncTypes.PROGRESS, EP)).toBe(text)
    expect(records.get(SyncTypes.PROGRESS, EP)?.origin).toBe('box')
  })

  it('keeps what it has no column for when the person watches further here', async () => {
    const { rows, records, engine } = device()
    await engine.merge([rec(SyncTypes.PROGRESS, EP, encodeProgress(PROGRESS[1]!))])
    rows.save({ kind: 'series', itemId: 31, positionSecs: 1500, watched: false, updatedAt: 20_000 })
    expect(await engine.scan()).toBe(true)
    const sent = records.get(SyncTypes.PROGRESS, EP)!
    expect(decodeProgress(sent.value!)).toEqual({
      ...PROGRESS[1]!,
      pos: 1500000,
      at: 20_000
    })
    expect(sent.origin).toBe('pc')
    expect(sent.updatedAt, 'after the record it replaces').toBeGreaterThan(9000)
    expect(await engine.scan()).toBe(false)
  })

  it('does not put a position watched here since, and not yet looked at, back to an older record', async () => {
    const { rows, records, engine } = device()
    const box = (pos: number, at: number): string => encodeProgress({ ...PROGRESS[0]!, pos, at })
    // The box pauses at 300 s; twenty seconds later this PC, further on, is at 640 s. The
    // box's record arrives before this PC looked at its own row.
    rows.save({ kind: 'movie', itemId: 7, positionSecs: 640, watched: false, updatedAt: 320_000 })
    await engine.merge([rec(SyncTypes.PROGRESS, FILM, box(300_000, 300_000), 300_000)])
    expect(rows.get('default', 'movie', 7)?.positionSecs).toBe(640)
    expect(await engine.scan()).toBe(true)
    const sent = records.get(SyncTypes.PROGRESS, FILM)!
    expect(decodeProgress(sent.value!).pos).toBe(640_000)
    expect(sent.origin).toBe('pc')
    expect(sent.updatedAt, 'after the record it stands over').toBeGreaterThan(300_000)
    // The same once the row carries a text of the household and was watched further.
    rows.save({ kind: 'movie', itemId: 7, positionSecs: 700, watched: false, updatedAt: 400_000 })
    await engine.merge([rec(SyncTypes.PROGRESS, FILM, box(350_000, 350_000), 9_000_000)])
    expect(rows.get('default', 'movie', 7)?.positionSecs).toBe(700)
    await engine.scan()
    expect(decodeProgress(records.get(SyncTypes.PROGRESS, FILM)!.value!).pos).toBe(700_000)
    // A record made after what was watched here is taken.
    rows.save({ kind: 'movie', itemId: 7, positionSecs: 800, watched: false, updatedAt: 500_000 })
    await engine.merge([rec(SyncTypes.PROGRESS, FILM, box(900_000, 600_000), 99_000_000)])
    expect(rows.get('default', 'movie', 7)?.positionSecs).toBe(900)
  })

  it('keeps what was watched here while a record waited, whether the look or the record comes first', async () => {
    const box = encodeProgress({ ...PROGRESS[0]!, pos: 900_000, at: 300_000 })
    for (const first of ['the look', 'the waiting record']) {
      const { rows, accounts, records, engine } = device()
      // The providers can't be read: the box's 900 s waits.
      accounts.unreadable = true
      await engine.merge([rec(SyncTypes.PROGRESS, FILM, box, 300_000)])
      expect(records.get(SyncTypes.PROGRESS, FILM)?.pending, first).toBe(true)
      // Meanwhile this PC plays on to 2,500 s. Then the providers are back.
      rows.save({
        kind: 'movie',
        itemId: 7,
        positionSecs: 2500,
        watched: false,
        updatedAt: 400_000
      })
      accounts.unreadable = false
      if (first === 'the look') await engine.scan()
      await engine.retryPending()
      expect(rows.get('default', 'movie', 7)?.positionSecs, first).toBe(2500)
      await engine.scan()
      const sent = records.get(SyncTypes.PROGRESS, FILM)!
      expect(decodeProgress(sent.value!).pos, first).toBe(2_500_000)
      expect(sent.origin, first).toBe('pc')
      expect(sent.pending, first).toBe(false)
      expect(sent.updatedAt, first).toBeGreaterThan(300_000)
      expect(rows.get('default', 'movie', 7)?.positionSecs, first).toBe(2500)
      expect(await engine.scan(), first).toBe(false)
    }
  })

  it('takes, after a look, a waiting record made later than what was watched here', async () => {
    const { rows, accounts, records, engine } = device()
    rows.save({ kind: 'movie', itemId: 7, positionSecs: 100, watched: false, updatedAt: 200_000 })
    accounts.unreadable = true
    const box = encodeProgress({ ...PROGRESS[0]!, pos: 900_000, at: 300_000 })
    await engine.merge([rec(SyncTypes.PROGRESS, FILM, box, 300_000)])
    accounts.unreadable = false
    await engine.scan()
    await engine.retryPending()
    expect(rows.get('default', 'movie', 7)?.positionSecs).toBe(900)
    expect(await engine.scan()).toBe(false)
    expect(held(records, SyncTypes.PROGRESS, FILM)).toBe(box)
  })

  it('goes on taking records after one dated by a device whose clock runs ahead', async () => {
    const { rows, records, engine } = device()
    // The box's clock is months ahead: the row it leaves here is dated in the future.
    const ahead = encodeProgress({ ...PROGRESS[0]!, pos: 300_000, at: 9_000_000_000_000 })
    await engine.merge([rec(SyncTypes.PROGRESS, FILM, ahead, 1000)])
    expect(rows.get('default', 'movie', 7)).toMatchObject({ positionSecs: 300 })
    // The phone, on time, goes further: its record is newer for the household, and the
    // row here still stands at the household's word, so it is taken.
    const later = encodeProgress({ ...PROGRESS[0]!, pos: 600_000, at: 5000 })
    await engine.merge([rec(SyncTypes.PROGRESS, FILM, later, 2000)])
    expect(rows.get('default', 'movie', 7)).toMatchObject({ positionSecs: 600 })
    expect(await engine.scan()).toBe(false)
    expect(held(records, SyncTypes.PROGRESS, FILM)).toBe(later)
  })

  it('notes on a « Vu » received the account it is for, on a new row and on one that said none', async () => {
    const { rows, engine } = device()
    const vu = encodeWatched({ at: 9000, parent: null })
    await engine.merge([rec(SyncTypes.WATCHED, FILM, vu)])
    expect(rows.get('default', 'movie', 7)).toMatchObject({ watched: true, hhIdentity: ACC })
    // A film watched here before rows said their account, not looked at yet.
    rows.save({ kind: 'movie', itemId: 8, positionSecs: 40, watched: false })
    expect(rows.get('default', 'movie', 8)?.hhIdentity).toBeNull()
    await engine.merge([rec(SyncTypes.WATCHED, mediaKey('movie', ACC, 8), vu)])
    expect(rows.get('default', 'movie', 8)).toMatchObject({ watched: true, hhIdentity: ACC })
  })

  it('still takes an older resume point for a film that is « Vu » here', async () => {
    const { rows, records, engine } = device()
    rows.save({ kind: 'movie', itemId: 7, positionSecs: 0, watched: true, updatedAt: 320_000 })
    await engine.scan()
    const text = encodeProgress({ ...PROGRESS[0]!, pos: 300_000, at: 300_000 })
    await engine.merge([rec(SyncTypes.PROGRESS, FILM, text, 9_000_000)])
    // Left aside, the next look would tell it removed: a « Vu » row tells no resume point.
    expect(await engine.scan()).toBe(false)
    expect(held(records, SyncTypes.PROGRESS, FILM)).toBe(text)
    expect(rows.get('default', 'movie', 7)?.watched).toBe(true)
  })

  it('keeps the card of a next episode nobody started, and a finished film, as they came', async () => {
    const { rows, records, engine } = device()
    const next = encodeProgress(PROGRESS[3]!)
    const done = encodeProgress(PROGRESS[2]!)
    await engine.merge([rec(SyncTypes.PROGRESS, EP, next), rec(SyncTypes.PROGRESS, FILM, done)])
    expect(rows.get('default', 'series', 31)).toMatchObject({ positionSecs: 0, durationSecs: null })
    expect(rows.get('default', 'movie', 7)).toMatchObject({ positionSecs: 5400, watched: false })
    expect(await engine.scan()).toBe(false)
    expect(held(records, SyncTypes.PROGRESS, EP)).toBe(next)
    expect(held(records, SyncTypes.PROGRESS, FILM)).toBe(done)
  })

  it('never clears a « Vu » mark with a resume point, nor moves a resume point with a mark', async () => {
    const { rows, records, engine } = device()
    rows.save({ kind: 'movie', itemId: 7, positionSecs: 0, watched: true })
    await engine.scan()
    const mark = held(records, SyncTypes.WATCHED, FILM)
    expect(mark).toBe('{"at":5000}')
    expect(records.get(SyncTypes.PROGRESS, FILM)).toBeNull()

    // Started again on another device: both exist there. Here the film stays « Vu ».
    const again = encodeProgress({ ...PROGRESS[0]!, at: 30_000 })
    await engine.merge([rec(SyncTypes.PROGRESS, FILM, again, 30_000)])
    expect(rows.get('default', 'movie', 7)).toMatchObject({ watched: true, positionSecs: 754 })
    expect(await engine.scan()).toBe(false)
    expect(held(records, SyncTypes.PROGRESS, FILM)).toBe(again)
    expect(held(records, SyncTypes.WATCHED, FILM)).toBe(mark)

    // A mark arriving on a film being watched here, later than the last time it was watched.
    const ep = encodeProgress({ ...PROGRESS[1]!, at: 40_000 })
    await engine.merge([rec(SyncTypes.PROGRESS, EP, ep, 40_000)])
    const vu = encodeWatched({ at: 50_000, parent: `${ACC}|4521` })
    await engine.merge([rec(SyncTypes.WATCHED, EP, vu, 50_000)])
    expect(rows.get('default', 'series', 31)).toMatchObject({ watched: true, positionSecs: 1200.5 })
    expect(await engine.scan()).toBe(false)
    expect(held(records, SyncTypes.PROGRESS, EP)).toBe(ep)
    expect(held(records, SyncTypes.WATCHED, EP)).toBe(vu)
  })

  it('shows as being watched what was started again here after an older mark', async () => {
    const { rows, records, engine } = device()
    rows.save({ kind: 'movie', itemId: 7, positionSecs: 600, watched: false, updatedAt: 80_000 })
    await engine.scan()
    const old = encodeWatched({ at: 70_000, parent: null })
    await engine.merge([rec(SyncTypes.WATCHED, FILM, old, 70_000)])
    expect(rows.get('default', 'movie', 7)).toMatchObject({ watched: false, positionSecs: 600 })
    expect(await engine.scan()).toBe(false)
    expect(held(records, SyncTypes.WATCHED, FILM), 'still « Vu » for the household').toBe(old)
    expect(held(records, SyncTypes.PROGRESS, FILM)).toContain('"pos":600000')
  })

  it('shows a finished film as « Vu » whichever of its two records comes first', async () => {
    const done = encodeProgress(PROGRESS[2]!)
    // Android writes the mark a moment before the finished row.
    const vu = encodeWatched({ at: PROGRESS[2]!.at - 5, parent: null })
    for (const order of [
      [rec(SyncTypes.PROGRESS, FILM, done), rec(SyncTypes.WATCHED, FILM, vu)],
      [rec(SyncTypes.WATCHED, FILM, vu), rec(SyncTypes.PROGRESS, FILM, done)]
    ]) {
      const { rows, records, engine } = device()
      for (const r of order) await engine.merge([r])
      expect(rows.get('default', 'movie', 7)?.watched).toBe(true)
      expect(await engine.scan()).toBe(false)
      expect(held(records, SyncTypes.PROGRESS, FILM)).toBe(done)
      expect(held(records, SyncTypes.WATCHED, FILM)).toBe(vu)
    }
  })

  it('sends a film finished here as « Vu », and no longer as being watched', async () => {
    const { rows, records, engine } = device()
    rows.save({ kind: 'movie', itemId: 7, positionSecs: 754, durationSecs: 5400, watched: false })
    await engine.scan()
    // What the player stores at the end: position 0, watched.
    rows.save({ kind: 'movie', itemId: 7, positionSecs: 0, watched: true, updatedAt: 60_000 })
    expect(await engine.scan()).toBe(true)
    expect(held(records, SyncTypes.PROGRESS, FILM)).toBeNull()
    expect(held(records, SyncTypes.WATCHED, FILM)).toBe('{"at":60000}')
    expect(rows.get('default', 'movie', 7)?.hhProgress).toBeNull()
    expect(await engine.scan()).toBe(false)
  })

  it('does not un-mark on every device a film that is only watched again here', async () => {
    const { rows, records, engine } = device()
    rows.save({ kind: 'movie', itemId: 7, positionSecs: 0, durationSecs: 5400, watched: true })
    await engine.scan()
    const mark = held(records, SyncTypes.WATCHED, FILM)
    // The player, past the first minute of a film already seen: the row reads "being watched".
    rows.save({ kind: 'movie', itemId: 7, positionSecs: 90, watched: false, updatedAt: 70_000 })
    expect(await engine.scan()).toBe(true)
    expect(held(records, SyncTypes.WATCHED, FILM), 'the mark stays').toBe(mark)
    expect(held(records, SyncTypes.PROGRESS, FILM)).toContain('"pos":90000')
    // Finished again: still the same mark, the resume point goes.
    rows.save({ kind: 'movie', itemId: 7, positionSecs: 0, watched: true, updatedAt: 80_000 })
    await engine.scan()
    expect(held(records, SyncTypes.WATCHED, FILM)).toBe(mark)
    expect(held(records, SyncTypes.PROGRESS, FILM)).toBeNull()
  })

  it('un-marks everywhere what the person un-marks here, and removes what they take off the list', async () => {
    const { rows, records, engine } = device()
    rows.save({ kind: 'movie', itemId: 7, positionSecs: 0, watched: true })
    rows.save({ kind: 'series', itemId: 31, positionSecs: 300, watched: false, seriesId: 4521 })
    await engine.scan()
    // « Marquer comme non vu » and « Retirer » both remove the row.
    rows.remove('default', 'movie', 7)
    rows.remove('default', 'series', 31)
    expect(await engine.scan()).toBe(true)
    expect(held(records, SyncTypes.WATCHED, FILM)).toBeNull()
    expect(held(records, SyncTypes.PROGRESS, EP)).toBeNull()
    expect(records.get(SyncTypes.WATCHED, FILM)?.origin).toBe('pc')
  })

  it('does not tell under a new provider what was watched on the one its connection had before', async () => {
    const NEW = 'ffffffffffffffffffffffff'
    const { rows, accounts, records, engine } = device()
    rows.save({ kind: 'movie', itemId: 7, positionSecs: 300, watched: false })
    rows.save({ kind: 'movie', itemId: 8, positionSecs: 0, watched: true })
    await engine.scan()
    // Told once, each row says which account it was watched on.
    expect(rows.all().map((r) => r.hhIdentity)).toEqual([ACC, ACC])
    // « Effacer », then another provider typed in the same connection.
    accounts.list = [['default', NEW]]
    await engine.scan()
    const keys = [...records.all(SyncTypes.PROGRESS), ...records.all(SyncTypes.WATCHED)]
    expect(keys.filter((r) => r.key.includes(NEW)), 'nothing under the new provider').toEqual([])
    expect(rows.all().map((r) => r.hhIdentity), 'the rows stay the old provider’s').toEqual([
      ACC,
      ACC
    ])
    // The new provider's own film 7, started on another device: it takes the place.
    const text = encodeProgress({ ...PROGRESS[0]!, pos: 60_000, at: 8000 })
    await engine.merge([rec(SyncTypes.PROGRESS, mediaKey('movie', NEW, 7), text)])
    expect(rows.get('default', 'movie', 7)).toMatchObject({
      positionSecs: 60,
      hhIdentity: NEW,
      hhProgress: text
    })
    // Its film 8 un-marked elsewhere is not the old provider's film 8: that row stays.
    await engine.merge([rec(SyncTypes.WATCHED, mediaKey('movie', NEW, 8), null)])
    expect(rows.get('default', 'movie', 8)).toMatchObject({ watched: true, hhIdentity: ACC })
    await engine.scan()
    expect(held(records, SyncTypes.PROGRESS, mediaKey('movie', NEW, 7))).toBe(text)
    expect(records.get(SyncTypes.WATCHED, mediaKey('movie', NEW, 8))?.value ?? null).toBeNull()
  })

  it('keeps the history of an account typed again under another connection: moved, not removed', async () => {
    const OTHER = 'ffffffffffffffffffffffff'
    const { rows, accounts, records, engine } = device()
    accounts.list = [
      ['default', ACC],
      ['c-old', OTHER]
    ]
    rows.save({ kind: 'movie', itemId: 7, positionSecs: 300, watched: false }, 'c-old')
    rows.save({ kind: 'movie', itemId: 8, positionSecs: 0, watched: true }, 'c-old')
    rows.save({ kind: 'movie', itemId: 9, positionSecs: 0, watched: true }, 'c-old')
    rows.save({ kind: 'movie', itemId: 7, positionSecs: 120, watched: false })
    await engine.scan()
    const before = [...records.all(SyncTypes.PROGRESS), ...records.all(SyncTypes.WATCHED)].map(
      (r) => [r.type, r.key, r.value]
    )
    // The connections file was lost; the accounts are typed again. The second one gets a
    // new id; and the household sends, before this PC looks, a resume point for its film 9.
    accounts.list = [
      ['default', ACC],
      ['c-new', OTHER]
    ]
    const resume = encodeProgress({ ...PROGRESS[0]!, pos: 60_000, at: 9000 })
    await engine.merge([rec(SyncTypes.PROGRESS, mediaKey('movie', OTHER, 9), resume, 9_000_000)])
    await engine.scan()
    const after = [...records.all(SyncTypes.PROGRESS), ...records.all(SyncTypes.WATCHED)]
    const removed = after.filter((r) => r.value === null)
    expect(removed, 'nothing told as removed').toEqual([])
    for (const [type, key, value] of before) {
      const now = after.find((r) => r.type === type && r.key === key)
      expect(now?.value, `${type} ${key}`).toBe(value)
    }
    // The person finds the history under the connection that has the account now.
    expect(rows.all().filter((r) => r.sourceId === 'c-old')).toEqual([])
    expect(rows.get('c-new', 'movie', 7)).toMatchObject({ positionSecs: 300, hhIdentity: OTHER })
    expect(rows.get('c-new', 'movie', 8)).toMatchObject({ watched: true })
    // Film 9: the row received stands, and keeps the « Vu » mark the older one had.
    expect(rows.get('c-new', 'movie', 9)).toMatchObject({ positionSecs: 60 })
    expect(rows.get('c-new', 'movie', 9)?.hhWatched).not.toBeNull()
    // The other account's film of the same number is untouched.
    expect(rows.get('default', 'movie', 7)).toMatchObject({ positionSecs: 120, hhIdentity: ACC })
    expect(await engine.scan()).toBe(false)
  })

  it('does not mix an account’s film with another provider’s film left at the place it would take', async () => {
    const OTHER = 'ffffffffffffffffffffffff'
    const THIRD = '0123456789abcdef01234567'
    const { rows, accounts, engine } = device()
    accounts.list = [
      ['default', ACC],
      ['c-old', OTHER]
    ]
    rows.save({ kind: 'movie', itemId: 7, positionSecs: 0, watched: true }, 'c-old')
    await engine.scan()
    const old = rows.get('c-old', 'movie', 7)!
    expect(old.hhWatched).not.toBeNull()
    // The account is typed again in a connection where another provider left its own film 7.
    const left = { ...rows.film('c-new', 7), positionSecs: 50, hhIdentity: THIRD }
    rows.put(left)
    accounts.list = [
      ['default', ACC],
      ['c-new', OTHER]
    ]
    await engine.scan()
    expect(rows.get('c-new', 'movie', 7), 'the other provider’s film is not marked').toEqual(left)
    expect(rows.get('c-old', 'movie', 7), 'and the account’s own row is not thrown away').toEqual(
      old
    )
  })

  it('gives back its resume point to a film that stands as « Vu » without one where its row moves', async () => {
    const OTHER = 'ffffffffffffffffffffffff'
    const { rows, accounts, records, engine } = device()
    accounts.list = [
      ['default', ACC],
      ['c-old', OTHER]
    ]
    rows.save(
      { kind: 'movie', itemId: 9, positionSecs: 300, durationSecs: 5400, watched: false },
      'c-old'
    )
    await engine.scan()
    const KEY = mediaKey('movie', OTHER, 9)
    const text = held(records, SyncTypes.PROGRESS, KEY)
    expect(text).toContain('"pos":300000')
    // Typed again elsewhere; a « Vu » mark for that film arrived there, and no resume point.
    accounts.list = [
      ['default', ACC],
      ['c-new', OTHER]
    ]
    await engine.merge([
      rec(SyncTypes.WATCHED, KEY, encodeWatched({ at: 9000, parent: null }), 9_000_000)
    ])
    expect(rows.get('c-new', 'movie', 9)).toMatchObject({ watched: true, hhProgress: null })
    await engine.scan()
    expect(rows.get('c-old', 'movie', 9)).toBeNull()
    expect(rows.get('c-new', 'movie', 9)).toMatchObject({
      watched: true,
      positionSecs: 300,
      durationSecs: 5400,
      hhProgress: text
    })
    expect(held(records, SyncTypes.PROGRESS, KEY), 'still told as it was').toBe(text)
    expect(await engine.scan()).toBe(false)
  })

  it('moves every row at once when two accounts are typed again in the other order, whichever row comes first', async () => {
    const OTHER = 'ffffffffffffffffffffffff'
    for (const first of ['default', 'conn-a']) {
      const { rows, accounts, records, engine } = device()
      accounts.list = [
        ['default', ACC],
        ['conn-a', OTHER]
      ]
      // Both providers have a film 7; the table lists one or the other first.
      const mine = (): void =>
        rows.save({ kind: 'movie', itemId: 7, positionSecs: 120, watched: false })
      if (first === 'default') mine()
      rows.save({ kind: 'movie', itemId: 7, positionSecs: 300, watched: false }, 'conn-a')
      if (first !== 'default') mine()
      await engine.scan()
      const before = records.all(SyncTypes.PROGRESS).map((r) => [r.key, r.value])
      expect(before).toHaveLength(2)
      // The file is lost; the second account is typed first and becomes the main connection.
      accounts.list = [
        ['default', OTHER],
        ['c-new', ACC]
      ]
      // One look: the row that waits for the main connection's place gets it in that look.
      expect(await engine.scan(), `${first} first: nothing to tell`).toBe(false)
      const after = records.all(SyncTypes.PROGRESS)
      expect(
        after.filter((r) => r.value === null),
        `${first} first`
      ).toEqual([])
      expect(after.map((r) => [r.key, r.value])).toEqual(before)
      expect(rows.get('default', 'movie', 7)).toMatchObject({
        positionSecs: 300,
        hhIdentity: OTHER
      })
      expect(rows.get('c-new', 'movie', 7)).toMatchObject({ positionSecs: 120, hhIdentity: ACC })
      expect(rows.get('conn-a', 'movie', 7)).toBeNull()
    }
  })

  it('keeps what was watched since under the new connection over the older row that joins it', async () => {
    const OTHER = 'ffffffffffffffffffffffff'
    const { rows, accounts, records, engine } = device()
    accounts.list = [
      ['default', ACC],
      ['c-old', OTHER]
    ]
    rows.save({ kind: 'movie', itemId: 9, positionSecs: 300, watched: false }, 'c-old')
    await engine.scan()
    // Typed again elsewhere, and the film watched further there before any look: that row
    // is not « Vu » and has nothing of the household's yet.
    accounts.list = [
      ['default', ACC],
      ['c-new', OTHER]
    ]
    rows.save(
      {
        kind: 'movie',
        itemId: 9,
        positionSecs: 900,
        watched: false,
        updatedAt: 200_000,
        hhIdentity: OTHER
      },
      'c-new'
    )
    await engine.scan()
    expect(rows.get('c-old', 'movie', 9)).toBeNull()
    expect(rows.get('c-new', 'movie', 9)).toMatchObject({ positionSecs: 900, watched: false })
    expect(held(records, SyncTypes.PROGRESS, mediaKey('movie', OTHER, 9))).toContain('"pos":900000')
  })

  it('leaves where they are the films of an account set up twice here', async () => {
    const { rows, accounts, engine } = device()
    accounts.list = [
      ['default', ACC],
      ['twin', ACC]
    ]
    rows.put({ ...rows.film('twin', 7), hhIdentity: ACC })
    await engine.scan()
    expect(rows.get('twin', 'movie', 7)).not.toBeNull()
    expect(rows.get('default', 'movie', 7)).toBeNull()
  })

  it('adds up two histories the first time they meet: nothing removed, the later position kept', async () => {
    const pc = device()
    const other = device()
    pc.rows.save({ kind: 'movie', itemId: 7, positionSecs: 300, watched: false, updatedAt: 5000 })
    pc.rows.save({ kind: 'movie', itemId: 8, positionSecs: 0, watched: true, updatedAt: 5000 })
    other.rows.save({ kind: 'movie', itemId: 7, positionSecs: 900, watched: false, updatedAt: 7000 })
    other.rows.save({ kind: 'movie', itemId: 9, positionSecs: 60, watched: false, updatedAt: 4000 })
    other.rows.save({ kind: 'movie', itemId: 10, positionSecs: 0, watched: true, updatedAt: 4000 })
    // Each looks at its own before entering, then they exchange everything.
    await pc.engine.scan()
    await other.engine.scan()
    const all = (d: typeof pc): SyncRecord[] => [
      ...d.records.all(SyncTypes.PROGRESS),
      ...d.records.all(SyncTypes.WATCHED)
    ]
    const fromPc = all(pc)
    await pc.engine.merge(all(other))
    await other.engine.merge(fromPc)
    await pc.engine.scan()
    await other.engine.scan()
    for (const d of [pc, other]) {
      expect(all(d).filter((r) => r.value === null)).toEqual([])
      const rows = d.rows.all().sort((a, b) => a.itemId - b.itemId)
      expect(rows.map((r) => [r.itemId, r.positionSecs, r.watched])).toEqual([
        [7, 900, false],
        [8, 0, true],
        [9, 60, false],
        [10, 0, true]
      ])
    }
  })

  it('un-marks here without taking off the resume point another device made since', async () => {
    const { rows, records, engine } = device()
    rows.save({ kind: 'movie', itemId: 7, positionSecs: 0, watched: true })
    await engine.scan()
    // Watched again on the box to 300 s: this PC still shows « Vu ».
    const text = encodeProgress({ ...PROGRESS[0]!, pos: 300_000, at: 8000 })
    await engine.merge([rec(SyncTypes.PROGRESS, FILM, text)])
    const row = rows.get('default', 'movie', 7)!
    expect(row.watched).toBe(true)
    // « Marquer comme non vu » here.
    const kept = withoutMark(row)
    expect(kept).not.toBeNull()
    rows.put(kept!)
    expect(await engine.scan()).toBe(true)
    expect(held(records, SyncTypes.WATCHED, FILM), 'the mark goes everywhere').toBeNull()
    expect(held(records, SyncTypes.PROGRESS, FILM), 'the resume point stays').toBe(text)
    expect(rows.get('default', 'movie', 7)).toMatchObject({ watched: false, positionSecs: 300 })
    // With no resume point of the household, the row goes as before.
    expect(withoutMark({ ...row, hhProgress: null, hhProgressFp: null })).toBeNull()
  })

  it('offers nothing to resume when a film played to its end elsewhere is un-marked, here or there', async () => {
    const fin = encodeProgress({ ...PROGRESS[0]!, pos: 6_000_000, dur: 6_000_000, fin: true, at: 8000 })
    const mark = encodeWatched({ at: 8000, parent: null })
    for (const from of ['here', 'elsewhere']) {
      const { rows, records, engine } = device()
      // Finished on the box: its card at the end, and its mark.
      await engine.merge([rec(SyncTypes.PROGRESS, FILM, fin), rec(SyncTypes.WATCHED, FILM, mark)])
      expect(rows.get('default', 'movie', 7)).toMatchObject({ watched: true, positionSecs: 6000 })
      if (from === 'here') {
        rows.put(withoutMark(rows.get('default', 'movie', 7)!)!)
        expect(await engine.scan(), from).toBe(true)
      } else {
        await engine.merge([rec(SyncTypes.WATCHED, FILM, null, 9500)])
        expect(await engine.scan(), from).toBe(false)
      }
      // Not « Vu », and not a card at 100 %: opening it there would mark it again.
      expect(rows.get('default', 'movie', 7), from).toMatchObject({
        watched: false,
        positionSecs: 0,
        hhWatched: null
      })
      expect(held(records, SyncTypes.WATCHED, FILM), from).toBeNull()
      // The box's card is given back as it came: nothing is sent about it.
      expect(held(records, SyncTypes.PROGRESS, FILM), from).toBe(fin)
      expect(records.get(SyncTypes.PROGRESS, FILM)?.origin, from).toBe('box')
    }
  })

  it('keeps the « Vu » mark when the resume point is removed elsewhere', async () => {
    const { rows, records, engine, told } = device()
    // Plain resume point: the row goes.
    rows.save({ kind: 'series', itemId: 31, positionSecs: 300, watched: false })
    // « Vu » here, started again on another device.
    rows.save({ kind: 'movie', itemId: 7, positionSecs: 0, watched: true })
    // « Vu » for the household, being watched again here.
    rows.save({ kind: 'movie', itemId: 8, positionSecs: 0, watched: true })
    await engine.scan()
    rows.save({ kind: 'movie', itemId: 8, positionSecs: 120, watched: false, updatedAt: 6000 })
    await engine.scan()
    const FILM8 = mediaKey('movie', ACC, 8)
    await engine.merge([rec(SyncTypes.PROGRESS, FILM, encodeProgress(PROGRESS[0]!), 200_000)])
    told.count = 0

    await engine.merge([
      rec(SyncTypes.PROGRESS, EP, null, 300_000),
      rec(SyncTypes.PROGRESS, FILM, null, 300_000),
      rec(SyncTypes.PROGRESS, FILM8, null, 300_000),
      rec(SyncTypes.PROGRESS, mediaKey('movie', ACC, 999), null, 300_000)
    ])
    expect(told.count).toBe(3)
    expect(rows.get('default', 'series', 31)).toBeNull()
    expect(rows.get('default', 'movie', 7)).toMatchObject({ watched: true, positionSecs: 0 })
    expect(rows.get('default', 'movie', 8)).toMatchObject({ watched: true, positionSecs: 0 })
    expect(await engine.scan(), 'no mark lost, nothing sent back').toBe(false)
    expect(held(records, SyncTypes.WATCHED, FILM)).toBe('{"at":5000}')
    expect(held(records, SyncTypes.WATCHED, FILM8)).toBe('{"at":5000}')
    expect(held(records, SyncTypes.PROGRESS, FILM)).toBeNull()
  })

  it('takes a « Vu » mark for a film never opened here, and gives it back as it came', async () => {
    const { rows, records, engine } = device()
    const vu = encodeWatched(WATCHED[1]!)
    await engine.merge([rec(SyncTypes.WATCHED, EP, vu)])
    expect(rows.get('default', 'series', 31)).toMatchObject({
      watched: true,
      positionSecs: 0,
      seriesId: 4521,
      updatedAt: WATCHED[1]!.at
    })
    expect(await engine.scan()).toBe(false)
    expect(held(records, SyncTypes.WATCHED, EP)).toBe(vu)
    expect(records.get(SyncTypes.PROGRESS, EP)).toBeNull()
  })

  it('un-marks what was un-marked elsewhere, keeping what is still being watched', async () => {
    const { rows, records, engine } = device()
    // Only « Vu »: the row goes.
    rows.save({ kind: 'movie', itemId: 7, positionSecs: 0, watched: true })
    // « Vu » for the household and being watched (both records): the resume point stays.
    await engine.merge([
      rec(SyncTypes.PROGRESS, EP, encodeProgress({ ...PROGRESS[1]!, at: 4000 }), 4000),
      rec(SyncTypes.WATCHED, EP, encodeWatched({ at: 4500, parent: `${ACC}|4521` }), 4500)
    ])
    await engine.scan()
    await engine.merge([
      rec(SyncTypes.WATCHED, FILM, null, 300_000),
      rec(SyncTypes.WATCHED, EP, null, 300_000),
      rec(SyncTypes.WATCHED, mediaKey('movie', ACC, 999), null, 300_000)
    ])
    expect(rows.get('default', 'movie', 7)).toBeNull()
    expect(rows.get('default', 'series', 31)).toMatchObject({
      watched: false,
      positionSecs: 1200.5
    })
    expect(await engine.scan()).toBe(false)
    expect(held(records, SyncTypes.WATCHED, EP)).toBeNull()
    expect(held(records, SyncTypes.PROGRESS, EP)).toContain('"pos":1200500')
  })

  it('follows an episode finished on Android: « Vu », its card gone, the next one ready', async () => {
    const { rows, records, engine } = device()
    rows.save({
      kind: 'series',
      itemId: 31,
      positionSecs: 2000,
      durationSecs: 2700,
      watched: false,
      name: 'La Série S01E03',
      seriesId: 4521
    })
    await engine.scan()
    const NEXT = mediaKey('series', ACC, 32)
    const next = encodeProgress(PROGRESS[3]!)
    const vu = encodeWatched(WATCHED[1]!)
    await engine.merge([
      rec(SyncTypes.WATCHED, EP, vu, 400_000),
      rec(SyncTypes.PROGRESS, NEXT, next, 400_000),
      rec(SyncTypes.PROGRESS, EP, null, 400_000)
    ])
    expect(rows.get('default', 'series', 31)).toMatchObject({ watched: true, seriesId: 4521 })
    expect(rows.get('default', 'series', 32)).toMatchObject({
      watched: false,
      positionSecs: 0,
      name: 'La Série S01E04'
    })
    expect(await engine.scan()).toBe(false)
    expect(held(records, SyncTypes.WATCHED, EP)).toBe(vu)
    expect(held(records, SyncTypes.PROGRESS, EP)).toBeNull()
    expect(held(records, SyncTypes.PROGRESS, NEXT)).toBe(next)
  })

  it('leaves waiting what belongs to a provider not set up here, and takes it once it is', async () => {
    const { rows, accounts, records, engine } = device()
    const other = mediaKey('movie', ACC2, 7)
    const text = encodeProgress(PROGRESS[0]!)
    const vu = encodeWatched(WATCHED[0]!)
    const foreign = encodeProgress({ ...PROGRESS[1]!, parent: `${ACC2}|4521` })
    await engine.merge([
      rec(SyncTypes.PROGRESS, other, text),
      rec(SyncTypes.WATCHED, other, vu),
      rec(SyncTypes.PROGRESS, EP, foreign)
    ])
    expect(rows.rows.size).toBe(0)
    expect(await engine.scan(), 'not read as removed').toBe(false)
    expect(held(records, SyncTypes.PROGRESS, other)).toBe(text)
    expect(held(records, SyncTypes.WATCHED, other)).toBe(vu)
    expect(held(records, SyncTypes.PROGRESS, EP)).toBe(foreign)

    accounts.list = [...accounts.list, ['conn-b', ACC2]]
    await engine.retryPending()
    expect(rows.get('conn-b', 'movie', 7)).toMatchObject({ positionSecs: 754, watched: true })
    // An episode of one account under a series of another is nothing this PC can keep.
    expect(rows.get('default', 'series', 31)).toBeNull()
    expect(await engine.scan()).toBe(false)
  })

  it('drops what can never be read', async () => {
    const { rows, records, engine } = device()
    await engine.merge([
      rec(SyncTypes.PROGRESS, FILM, 'not json'),
      rec(SyncTypes.PROGRESS, 'no key', encodeProgress(PROGRESS[0]!)),
      rec(SyncTypes.WATCHED, FILM, '{"at":"soon"}'),
      rec(SyncTypes.PROGRESS, EP, encodeProgress({ ...PROGRESS[1]!, parent: 'nothing' }))
    ])
    expect(rows.rows.size).toBe(0)
    expect(records.all(SyncTypes.PROGRESS)).toEqual([])
    expect(records.all(SyncTypes.WATCHED)).toEqual([])
  })

  it('keeps a row as « Vu » when the person takes off the list what the household has seen', () => {
    const row: MediaRow = {
      sourceId: 'default',
      kind: 'movie',
      itemId: 7,
      positionSecs: 90,
      durationSecs: 5400,
      watched: false,
      updatedAt: 1,
      name: 'Le Film',
      image: null,
      ext: null,
      seriesId: null,
      hhProgress: 'x',
      hhProgressFp: '90|5400',
      hhWatched: '{"at":1}',
      hhIdentity: null
    }
    expect(withoutResume(row)).toEqual({
      ...row,
      positionSecs: 0,
      watched: true,
      hhProgress: null,
      hhProgressFp: null
    })
    expect(withoutResume({ ...row, hhWatched: null }), 'no mark: the row goes').toBeNull()
    // « Vu » here, not yet told to the household: started over from the beginning, it stays
    // « Vu » — only « Marquer comme non vu » un-marks.
    expect(withoutResume({ ...row, watched: true, hhWatched: null })).toMatchObject({
      watched: true,
      positionSecs: 0,
      hhProgress: null
    })
  })
})
