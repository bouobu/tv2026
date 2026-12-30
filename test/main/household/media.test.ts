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
    [new ResumeSource(rows, identities, changed), new WatchedSource(rows, identities, changed)],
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
      hhWatched: '{"at":1}'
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
