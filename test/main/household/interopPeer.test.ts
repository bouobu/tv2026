/**
 * The PC half of the live exchange with the real Android implementation. It does nothing in
 * an ordinary test run: the Kotlin test `PcInteropTest.kt` starts it, with a folder the two
 * sides leave small files in to take turns (see that test for how to run it).
 *
 *  1. PC → Android: the PC types the code shown by an Android node, then syncs with it.
 *  2. Android → PC: the Android node calls the PC's server to sync (a removal made on each
 *     side, the same keys changed on both, more than one page each way, awkward text), and
 *     sends it a command.
 *  3. A second PC node shows a code; an Android node types a wrong one, then the right one.
 *  4. A third PC node and an Android node exchange providers through each app's real
 *     provider source: one set up on each side, then a change and a removal made on the PC.
 *  5. A fourth PC node and an Android node exchange resume points and « Vu » marks through
 *     each app's real sources: read by the other, carried on there, finished, removed.
 */
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  ProviderSource,
  identityOf,
  type Account,
  type LocalAccount
} from '@main/household/accounts'
import { SyncEngine } from '@main/household/engine'
import {
  ResumeSource,
  WatchedSource,
  type MediaKind,
  type MediaRow,
  type MediaStore
} from '@main/household/media'
import { SyncNode } from '@main/household/node'
import { MemoryRecordStore } from '@main/household/records'
import { Device, MemStore, REVERSING_BOX } from './helpers'

const DIR = process.env['HOUSEHOLD_PEER_DIR']
const HOST = '127.0.0.1'
/** A date both sides give to the values they disagree on (the same in PcInteropTest.kt). */
const CONFLICT_AT = 2_000_000_000_000
const AWKWARD_KEY = 'A|"k\\\u2028\u{1F600}|'
const AWKWARD = '"guillemets" \\ barre \u2028 ligne \u{1F600} é€ '
/** The two providers of step 4 (the same in PcInteropTest.kt). No real name or address. */
const PC_ACCOUNT: Account = {
  name: 'Salon "PC"',
  baseUrl: 'http://panel.example:8080',
  username: 'user pc',
  password: ' p"\\ é€ \u{1F600} '
}
const TABLET_ACCOUNT: Account = {
  name: 'Tablette',
  // Typed `Http://…` on the tablet: sent with the scheme in lower case.
  baseUrl: 'http://Box.example/portail',
  username: 'user-tab',
  password: '\tmot de passe\u2028 '
}

/** The PC's one table of films and episodes, in memory. */
class Rows implements MediaStore {
  private readonly rows = new Map<string, MediaRow>()
  private at = (sourceId: string, kind: MediaKind, itemId: number): string =>
    `${sourceId}/${kind}/${itemId}`
  all = (): MediaRow[] => [...this.rows.values()].map((r) => ({ ...r }))
  get = (sourceId: string, kind: MediaKind, itemId: number): MediaRow | null => {
    const row = this.rows.get(this.at(sourceId, kind, itemId))
    return row ? { ...row } : null
  }
  put = (row: MediaRow): void =>
    void this.rows.set(this.at(row.sourceId, row.kind, row.itemId), { ...row })
  remove = (sourceId: string, kind: MediaKind, itemId: number): void =>
    void this.rows.delete(this.at(sourceId, kind, itemId))
}

async function waitFor<T>(name: string): Promise<T> {
  const file = join(DIR!, name)
  for (let i = 0; i < 600; i++) {
    if (existsSync(file)) return JSON.parse(readFileSync(file, 'utf8')) as T
    await new Promise((r) => setTimeout(r, 100))
  }
  throw new Error(`the Android side never wrote ${name}`)
}

function say(name: string, value: unknown): void {
  // Written whole under another name first: the other side never reads half a file.
  writeFileSync(join(DIR!, `${name}.tmp`), JSON.stringify(value))
  renameSync(join(DIR!, `${name}.tmp`), join(DIR!, name))
}

describe.skipIf(!DIR)('live exchange with the Android implementation', () => {
  it('pairs and syncs with a real Android node, both ways', async () => {
    const start = await waitFor<{ port: number; code: string }>('android-ready.json')

    // 1. The PC joins the Android node's household and syncs.
    const pc = new Device('pc')
    const commands: string[] = []
    const node = new SyncNode(pc.store, pc.engine, {
      allowLoopback: true,
      onCommand: (from, body) => {
        commands.push(`${from.id}:${body}`)
        return body === 'refuse' ? 'Refus du PC' : null
      }
    })
    const pcPort = await node.serve(0)
    pc.progress.data.set('M|acc|2', 'film du PC')
    await pc.engine.scan()
    const box = await node.pair(HOST, start.port, start.code)
    expect(box).toEqual({ id: 'box', name: 'Box du salon', tv: true })
    await node.syncWith(HOST, start.port)
    expect(pc.providers.data.get('acc')).toBe('mot de passe é€')
    expect(pc.progress.data.get('M|acc|1')).toBe('film de la box')
    // Sealed here with the PC's own box, never as received.
    expect(pc.records.get('provider', 'acc')?.value).not.toContain('mot de passe')

    pc.progress.data.set('M|acc|4', 'plus tard, sur le PC')
    // A removal made here, of a value the box took a moment ago.
    pc.progress.data.delete('M|acc|2')
    // The same keys changed on both sides before they meet (the box does its half before it
    // calls): the later one wins, whichever side it is on, and at the same millisecond the
    // greater device id ("pc" > "box").
    const times = new Map<string, number>()
    pc.progress.snapshot = () =>
      new Map(
        [...pc.progress.data].map(([k, value]) => {
          const updatedAt = times.get(k)
          return [k, updatedAt === undefined ? { value } : { value, updatedAt }]
        })
      )
    const both = (key: string, at: number): void => {
      pc.progress.data.set(key, 'du PC')
      times.set(key, at)
    }
    both('C|pc-later', CONFLICT_AT + 10)
    both('C|box-later', CONFLICT_AT + 5)
    both('C|tie', CONFLICT_AT + 7)
    // More than one page each way, and text that is awkward to carry.
    for (let i = 0; i < 1100; i++) pc.progress.data.set(`P|pc|${i}`, `pc ${i}`)
    pc.progress.data.set(`${AWKWARD_KEY}pc`, `${AWKWARD}pc`)
    await pc.engine.scan()
    say('pc-paired.json', { port: pcPort })

    // 2. The Android node called this server: its change and its removal are here.
    await waitFor('android-synced.json')
    expect(pc.progress.data.get('M|acc|3')).toBe('plus tard, sur la box')
    expect(pc.progress.data.has('M|acc|1'), 'removed on the box, so removed here').toBe(false)
    expect(pc.progress.data.has('M|acc|2'), 'its own removal stands').toBe(false)
    expect(pc.progress.data.get('C|pc-later')).toBe('du PC')
    expect(pc.progress.data.get('C|box-later')).toBe('de la box')
    expect(pc.progress.data.get('C|tie')).toBe('du PC')
    expect([...pc.progress.data.keys()].filter((k) => k.startsWith('P|box|')).length).toBe(600)
    expect(pc.progress.data.get('P|box|599')).toBe('box 599')
    expect(pc.progress.data.get(`${AWKWARD_KEY}box`)).toBe(`${AWKWARD}box`)
    expect(await pc.engine.scan(), "what came from the box isn't sent back as a change").toBe(false)
    expect(commands).toEqual(['box:lecture', 'box:refuse'])
    node.stop()

    // 3. A PC that starts a household: an Android device joins it.
    const first = new Device('pc2')
    let joined: unknown = null
    let closed = 0
    const host = new SyncNode(first.store, first.engine, {
      allowLoopback: true,
      onPaired: (dev) => (joined = dev),
      onPairingClosed: () => closed++
    })
    const hostPort = await host.serve(0)
    first.providers.data.set('acc2', 'secret du PC')
    first.progress.data.set('E|acc2|7', 'épisode du PC')
    host.startPairing('271828', 60_000)
    say('pc-hosting.json', { port: hostPort, code: '271828' })

    await waitFor('android-joined.json')
    expect(joined).toEqual({ id: 'phone', name: 'Téléphone' })
    expect(first.store.h).not.toBeNull()
    expect(first.progress.data.get('M|acc2|9')).toBe('film du téléphone')
    expect(closed).toBe(0)
    host.stop()

    // 4. Providers, through the real source of each app: one set up on each side, the
    //    password kept to the character, a change and a removal made on the PC.
    const saved = new Map<string, Account>()
    const gone = new Set<string>()
    const list = (): LocalAccount[] =>
      [...saved].map(([identity, a]) => ({ ...a, identity, held: true }))
    const records = new MemoryRecordStore()
    let clock = Date.now()
    const engine = new SyncEngine(
      records,
      [
        new ProviderSource(
          {
            list,
            save: (identity, a) => (saved.set(identity, a), true),
            remove: (identity) => void saved.delete(identity)
          },
          // What the person removes here by a gesture: only that leaves as removed.
          { removed: (key) => gone.has(key), present: () => undefined }
        )
      ],
      () => 'pc3',
      () => clock++,
      REVERSING_BOX
    )
    const store = new MemStore({ id: 'pc3', name: 'pc3' })
    const third = new SyncNode(store, engine, { allowLoopback: true })
    const thirdPort = await third.serve(0)
    const mine = identityOf(PC_ACCOUNT.baseUrl, PC_ACCOUNT.username)!
    saved.set(mine, PC_ACCOUNT)
    expect(await engine.scan()).toBe(true)
    third.startPairing('161803', 60_000)
    say('pc-providers.json', { port: thirdPort, code: '161803', identity: mine })

    // The tablet joined and synced: its provider is here, under the identity this PC would
    // give it, its scheme in lower case, its password untouched.
    const theirs = (await waitFor<{ identity: string }>('android-providers.json')).identity
    expect(theirs).toBe(identityOf(TABLET_ACCOUNT.baseUrl, TABLET_ACCOUNT.username))
    expect(saved.get(theirs)).toEqual(TABLET_ACCOUNT)
    expect(await engine.scan(), 'written back as the tablet wrote it').toBe(false)
    expect(records.get('provider', theirs)?.value, 'sealed, never as received').not.toContain(
      TABLET_ACCOUNT.username
    )
    // Renamed here, and this PC's own provider removed.
    saved.set(theirs, { ...TABLET_ACCOUNT, name: 'Renommé sur le PC' })
    saved.delete(mine)
    gone.add(mine)
    expect(await engine.scan()).toBe(true)
    say('pc-providers-changed.json', {})

    await waitFor('android-providers-done.json')
    expect([...saved.keys()]).toEqual([theirs])
    expect(await engine.scan()).toBe(false)
    third.stop()

    // 5. Resume points and « Vu » marks, through the real sources of each app.
    const rows = new Rows()
    const accounts = { identities: (): [string, string][] => [['c1', mine]] }
    const watching = new SyncEngine(
      new MemoryRecordStore(),
      [new ResumeSource(rows, accounts), new WatchedSource(rows, accounts)],
      () => 'pc4',
      () => Date.now(),
      REVERSING_BOX
    )
    // Two hours ago: what is removed later on is removed after it was watched.
    const at = Date.now() - 120 * 60_000
    const minutes = (n: number): number => at + n * 60_000
    const seen = (itemId: number, over: Partial<MediaRow>): void =>
      rows.put({
        sourceId: 'c1',
        kind: 'movie',
        itemId,
        positionSecs: 0,
        durationSecs: 5400,
        watched: false,
        updatedAt: at,
        name: `Film ${itemId}`,
        image: null,
        ext: 'mkv',
        seriesId: null,
        hhProgress: null,
        hhProgressFp: null,
        hhWatched: null,
        hhIdentity: null,
        ...over
      })
    const film = (itemId: number): MediaRow | null => rows.get('c1', 'movie', itemId)
    const episode = (itemId: number): MediaRow | null => rows.get('c1', 'series', itemId)
    seen(7, { positionSecs: 1200, name: 'Film "du PC"', image: 'http://img.example/7.jpg' })
    seen(31, {
      kind: 'series',
      seriesId: 4,
      name: 'Série du PC S01E03',
      positionSecs: 600.5,
      durationSecs: 2400
    })
    seen(8, { watched: true })
    seen(10, { watched: true })
    seen(32, { kind: 'series', seriesId: 4, name: 'Série du PC S01E04', watched: true })
    // Started on both sides before they meet: the last one watched stands.
    seen(11, { positionSecs: 3000, updatedAt: minutes(10) })
    seen(12, { positionSecs: 100 })
    expect(await watching.scan()).toBe(true)
    const fourth = new SyncNode(new MemStore({ id: 'pc4', name: 'pc4' }), watching, {
      allowLoopback: true
    })
    const fourthPort = await fourth.serve(0)
    fourth.startPairing('141421', 60_000)
    say('pc-watching.json', { port: fourthPort, code: '141421', identity: mine, at })

    await waitFor('android-watching.json')
    expect(film(9)).toMatchObject({
      name: 'Film de la TV',
      positionSecs: 90.5,
      durationSecs: 6000,
      ext: 'mp4',
      watched: false,
      updatedAt: at
    })
    expect(episode(41)).toMatchObject({
      name: 'Série é€ S02E05',
      image: 'http://img.example/41.jpg',
      seriesId: 5,
      positionSecs: 300,
      watched: false
    })
    expect(episode(42)).toMatchObject({ watched: true, seriesId: 5 })
    expect(film(11)).toMatchObject({ positionSecs: 3000 })
    expect(film(12)).toMatchObject({ positionSecs: 2000, updatedAt: minutes(10) })
    expect(film(8)).toMatchObject({ watched: true })
    expect(await watching.scan(), 'nothing is sent back as a change').toBe(false)

    // Carried on here, finished here, and a mark taken off here.
    rows.put({ ...episode(41)!, positionSecs: 420, updatedAt: minutes(20) })
    rows.put({ ...film(9)!, positionSecs: 0, watched: true, updatedAt: minutes(20) })
    rows.remove('c1', 'series', 42)
    expect(await watching.scan()).toBe(true)
    say('pc-watching-changed.json', {})

    await waitFor('android-watching-done.json')
    expect(film(7), 'removed on the TV').toBeNull()
    expect(episode(31), 'finished on the TV').toMatchObject({ watched: true })
    expect(film(11), 'carried on on the TV').toMatchObject({ positionSecs: 3300 })
    expect(film(9)).toMatchObject({ watched: true })
    expect(episode(41)).toMatchObject({ positionSecs: 420, name: 'Série é€ S02E05' })
    expect(episode(42)).toBeNull()
    expect(film(8)).toMatchObject({ watched: true })
    expect(await watching.scan()).toBe(false)
    expect(episode(31)!.hhProgress).toContain('"fin":true')

    // A resume point removed here, and one « Vu » started again: still « Vu » for the household.
    rows.remove('c1', 'movie', 11)
    rows.put({ ...film(12)!, positionSecs: 2700, updatedAt: minutes(60) })
    rows.put({ ...episode(31)!, positionSecs: 60, watched: false, updatedAt: minutes(70) })
    expect(await watching.scan()).toBe(true)
    say('pc-watching-again.json', {})

    await waitFor('android-watching-again.json')
    expect(film(8), 'started again on the TV, still « Vu »').toMatchObject({ watched: true })
    expect(film(8)!.hhProgress).toContain('500000')
    expect(film(9), 'un-marked on the TV').toBeNull()
    expect(film(10), 'its resume point removed on the TV, still « Vu »').toMatchObject({
      watched: true,
      hhProgress: null
    })
    expect(film(10)!.hhWatched).not.toBeNull()
    expect(episode(43), 'the next episode, offered by the TV').toMatchObject({
      positionSecs: 0,
      durationSecs: null,
      watched: false,
      name: 'Série é€ S02E07'
    })
    expect(film(12)).toMatchObject({ positionSecs: 2700 })
    expect(film(11)).toBeNull()
    expect(episode(31)).toMatchObject({ positionSecs: 60, watched: false })
    expect(await watching.scan()).toBe(false)
    fourth.stop()
    say('pc-done.json', { ok: true })
  }, 90_000)
})
