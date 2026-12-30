/**
 * What this PC tells the household when its own files are gone, cut or emptied by anything
 * but a gesture of the app: nothing. On the other devices a provider told as removed takes
 * with it what was being watched, the lists and the reminders, and that can't be got back.
 *
 * The real files, the real stores and the sources as the app wires them; only the keychain
 * and the settings database are stood in for.
 */

import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { MediaRow, MediaStore } from '@main/household/media'

const tmpDir = mkdtempSync(join(tmpdir(), 'tv2026-household-lost-'))
const settings = { sourceType: 'xtream' as 'xtream' | 'm3u' }

vi.mock('electron', () => ({
  app: { getPath: () => tmpDir, getAppPath: () => tmpDir, isPackaged: true },
  safeStorage: {
    isEncryptionAvailable: () => true,
    encryptString: (s: string) => Buffer.from(`ENC:${s}`, 'utf-8'),
    decryptString: (b: Buffer) => b.toString('utf-8').slice(4)
  }
}))
vi.mock('../../../src/main/store', () => ({
  settingsRepo: {
    getSettings: () => ({ ...settings }),
    setSettings: (patch: Partial<typeof settings>) => Object.assign(settings, patch)
  }
}))

const { connectionLockPool } = await import('../../../src/main/lock/ConnectionLock')
const store = await import('../../../src/main/secrets/connectionsStore')
const tmdb = await import('../../../src/main/secrets/tmdbKey')
const { identityOf } = await import('../../../src/main/household/accounts')
const { SyncEngine } = await import('../../../src/main/household/engine')
const { MemoryRecordStore, SyncTypes } = await import('../../../src/main/household/records')
const { onRemovalDated, wasRemoved: notedAfter } =
  await import('../../../src/main/secrets/householdRemovals')
/** A note exists, whatever its date. */
const wasRemoved = (type: string, key: string): boolean => notedAfter(type, key, -1)
const { ResumeSource, WatchedSource, mediaKey } = await import('../../../src/main/household/media')
const { sharedAccounts, sharedSources, sharedSourcesCleared } =
  await import('../../../src/main/household/sharedSources')

const file = join(tmpDir, 'connections.json')
const damaged = join(tmpDir, 'connections.damaged.json')
const legacy = join(tmpDir, 'credentials.json')
const keyFile = join(tmpDir, 'tmdb.json')
const notes = join(tmpDir, 'household-removed.json')

const HOME = { baseUrl: 'http://panel.example:8080', username: 'alice', password: 'pw-one' }
const OTHER = { baseUrl: 'https://tv.example', username: 'bob', password: 'pw-two' }
const OLD = { baseUrl: 'http://old.example', username: 'carol', password: 'pw-old' }
const idHome = identityOf(HOME.baseUrl, HOME.username)!
const idOther = identityOf(OTHER.baseUrl, OTHER.username)!
const idOld = identityOf(OLD.baseUrl, OLD.username)!

function add(name: string, xtream: typeof HOME, id?: string): string {
  return store.saveConnectionProfile({ id, name, sourceType: 'xtream', xtream }).id
}

beforeEach(() => {
  for (const f of [file, damaged, legacy, keyFile, notes]) rmSync(f, { force: true })
  settings.sourceType = 'xtream'
})

afterAll(() => {
  connectionLockPool.resetAll()
  rmSync(tmpDir, { recursive: true, force: true })
})

interface Home {
  engine: InstanceType<typeof SyncEngine>
  records: InstanceType<typeof MemoryRecordStore>
  /** What the household holds of the providers and settings, `type key=value`, sorted. */
  told(): string[]
  /** The same for what was watched on them. */
  watched(): string[]
  rows: Rows
  /** The connections whose catalogue was cleared. */
  catalogues: string[]
  second: string
}

/** The films of this PC, in memory (the table itself is `mediaRepo.test.ts`'s business). */
class Rows implements MediaStore {
  readonly rows = new Map<string, MediaRow>()
  private id = (s: string, k: string, i: number): string => `${s}/${k}/${i}`
  all(): MediaRow[] {
    return [...this.rows.values()].map((r) => ({ ...r }))
  }
  get(sourceId: string, kind: MediaRow['kind'], itemId: number): MediaRow | null {
    const r = this.rows.get(this.id(sourceId, kind, itemId))
    return r ? { ...r } : null
  }
  put(row: MediaRow): void {
    this.rows.set(this.id(row.sourceId, row.kind, row.itemId), { ...row })
  }
  remove(sourceId: string, kind: MediaRow['kind'], itemId: number): void {
    this.rows.delete(this.id(sourceId, kind, itemId))
  }
  film(sourceId: string, itemId: number, watched: boolean): void {
    this.put({
      sourceId,
      kind: 'movie',
      itemId,
      positionSecs: watched ? 0 : 600,
      durationSecs: 5400,
      watched,
      updatedAt: 1767000000000,
      name: 'Le Film',
      image: null,
      ext: null,
      seriesId: null,
      hhProgress: null,
      hhProgressFp: null,
      hhWatched: null,
      hhIdentity: null
    })
  }
}

const state = (r: { type: string; key: string; value: string | null }): string =>
  `${r.type} ${r.key}=${r.value === null ? 'REMOVED' : 'held'}`

/** The sources as `service.ts` wires them, on an engine of their own. */
function wired(): Omit<Home, 'second'> {
  const records = new MemoryRecordStore()
  const rows = new Rows()
  const catalogues: string[] = []
  let clock = 1000
  const withheld = (type: string): boolean => engine.withheld(type)
  const accounts = sharedAccounts({ withheld })
  // As `service.ts` does: a removal is dated after the record it removes.
  onRemovalDated((type, key) => records.get(type, key)?.updatedAt ?? null)
  const engine: InstanceType<typeof SyncEngine> = new SyncEngine(
    records,
    [
      ...sharedSources({
        changed: () => undefined,
        received: () => undefined,
        clearCatalogue: (id) => void catalogues.push(id),
        withheld
      }),
      new ResumeSource(rows, accounts),
      new WatchedSource(rows, accounts)
    ],
    () => 'pc',
    () => clock++
  )
  const told = (): string[] =>
    [...records.all(SyncTypes.PROVIDER), ...records.all(SyncTypes.SETTING)].map(state).sort()
  const watched = (): string[] =>
    [...records.all(SyncTypes.PROGRESS), ...records.all(SyncTypes.WATCHED)].map(state).sort()
  return { engine, records, told, watched, rows, catalogues }
}

/**
 * Two providers shared with the household, the second one chosen as the main one, and a
 * TMDB key: all four told, and so held by every other device.
 */
async function home(): Promise<Home> {
  add('Salon', HOME, 'default')
  const second = add('Secours', OTHER)
  store.setMasterConnection(second)
  tmdb.setTmdbKey('k3y')
  const w = wired()
  // A film being watched on the first, a film seen on the second.
  w.rows.film('default', 7, false)
  w.rows.film(second, 8, true)
  expect(await w.engine.scan()).toBe(true)
  expect(w.told()).toEqual(ALL)
  expect(w.watched()).toEqual(WATCHED)
  return { ...w, second }
}

const WATCHED = [
  `${SyncTypes.PROGRESS} ${mediaKey('movie', idHome, 7)}=held`,
  `${SyncTypes.WATCHED} ${mediaKey('movie', idOther, 8)}=held`
].sort()

const ALL = [
  `provider ${idHome}=held`,
  `provider ${idOther}=held`,
  'setting main=held',
  'setting tmdbKey=held'
].sort()

/** Nothing is sent, at this look or at the next, and the household's four are as they were. */
async function saysNothing(h: Home, why: string): Promise<void> {
  for (const look of ['first look', 'second look']) {
    expect(await h.engine.scan(), `${why}, ${look}`).toBe(false)
    expect(h.told(), `${why}, ${look}`).toEqual(ALL)
    // Nor of what was watched on them: without its account a row reads as removed.
    expect(h.watched(), `${why}, ${look}`).toEqual(WATCHED)
  }
}

describe('files of this PC gone with no gesture of the app', () => {
  it('sends nothing as removed when the connections file was deleted', async () => {
    const h = await home()
    rmSync(file)
    await saysNothing(h, 'file deleted')
    expect(h.engine.withheld(SyncTypes.PROVIDER)).toBe(true)
    // The screens were opened meanwhile: they start from an empty connection.
    expect(store.listConnectionProfiles()).toHaveLength(1)
    await saysNothing(h, 'screens opened')
  })

  it('sends nothing, and announces no old account, when the file is made again from an older version’s', async () => {
    const h = await home()
    rmSync(file)
    writeFileSync(
      legacy,
      JSON.stringify({
        baseUrl: OLD.baseUrl,
        username: OLD.username,
        passwordEnc: Buffer.from(`ENC:${OLD.password}`).toString('base64')
      })
    )
    // Unasked: reading the connections writes the file anew from the old one.
    expect(store.listConnectionProfiles()).toHaveLength(1)
    expect(existsSync(file)).toBe(true)
    expect(store.listHouseholdAccounts().map((a) => a.identity)).toEqual([idOld])
    await saysNothing(h, 'file made again')
    expect(h.records.get(SyncTypes.PROVIDER, idOld), 'the old account is not announced').toBeNull()
  })

  it('sends nothing once a damaged file was written anew and the copy set aside deleted', async () => {
    const h = await home()
    writeFileSync(file, readFileSync(file, 'utf-8').slice(0, 40))
    await saysNothing(h, 'file cut short')
    // One of the two is typed again; the damaged file is set aside, then deleted by hand.
    add('Salon', HOME)
    expect(existsSync(damaged)).toBe(true)
    await saysNothing(h, 'written anew')
    rmSync(damaged)
    expect(store.connectionsDamaged()).toBe(false)
    expect(store.listHouseholdAccounts().map((a) => a.identity)).toEqual([idHome])
    await saysNothing(h, 'set-aside copy deleted')
    expect(h.engine.withheld(SyncTypes.PROVIDER)).toBe(true)
  })

  it('sends nothing when the file is whole and its accounts were emptied', async () => {
    const h = await home()
    const whole = JSON.parse(readFileSync(file, 'utf-8')) as {
      connections: { xtream: unknown; identity?: string }[]
    }
    for (const c of whole.connections) c.xtream = null
    writeFileSync(file, JSON.stringify(whole))
    expect(store.listHouseholdAccounts()).toEqual([])
    await saysNothing(h, 'accounts emptied')
    // The same with the identities gone too, and with one connection left of two.
    for (const c of whole.connections) delete c.identity
    writeFileSync(file, JSON.stringify(whole))
    await saysNothing(h, 'identities gone')
    whole.connections.length = 1
    writeFileSync(file, JSON.stringify(whole))
    await saysNothing(h, 'one connection left')
  })

  it('sends nothing when the TMDB key file was deleted', async () => {
    const h = await home()
    rmSync(keyFile)
    expect(tmdb.getTmdbKeyForHousehold()).toBeNull()
    await saysNothing(h, 'key file deleted')
    expect(h.engine.withheld(SyncTypes.SETTING)).toBe(true)
    expect(h.engine.withheld(SyncTypes.PROVIDER)).toBe(false)
  })

  it('keeps the history of every connection when the accounts are typed again after the file was lost', async () => {
    const h = await home()
    rmSync(file)
    await saysNothing(h, 'file deleted')
    // The card's own advice: the accounts are typed again. The second gets a new id.
    add('Salon', HOME, 'default')
    const again = add('Secours', OTHER)
    expect(again).not.toBe(h.second)
    await h.engine.scan()
    expect(h.engine.withheld(SyncTypes.PROVIDER)).toBe(false)
    expect(h.watched(), 'nothing watched leaves as removed').toEqual(WATCHED)
    // And the person finds it under the connection that has the account now.
    expect(h.rows.get(again, 'movie', 8)).toMatchObject({ watched: true })
    expect(h.rows.get(h.second, 'movie', 8)).toBeNull()
    expect(await h.engine.scan(), 'settled').toBe(false)
  })

  it('removes nothing on the word of a notes file older than what the household holds', async () => {
    const h = await home()
    // Removed, then set up again: the household holds them anew, at a later date.
    store.deleteConnectionProfile(h.second)
    tmdb.clearTmdbKey()
    await h.engine.scan()
    const second = add('Secours', OTHER)
    store.setMasterConnection(second)
    tmdb.setTmdbKey('k3y')
    h.rows.film(second, 8, true)
    await h.engine.scan()
    expect(h.told()).toEqual(ALL)
    expect(h.watched()).toEqual(WATCHED)
    // The user folder is restored in part: notes from before those dates are back (of
    // every item, the worst case), the connections and the key are gone.
    const before = (type: string, key: string): number => h.records.get(type, key)!.updatedAt - 1
    writeFileSync(
      notes,
      JSON.stringify({
        provider: {
          [idHome]: before(SyncTypes.PROVIDER, idHome),
          [idOther]: before(SyncTypes.PROVIDER, idOther)
        },
        setting: { tmdbKey: before(SyncTypes.SETTING, 'tmdbKey') }
      })
    )
    rmSync(file)
    rmSync(keyFile)
    await saysNothing(h, 'old notes, files gone')
    expect(h.engine.withheld(SyncTypes.PROVIDER)).toBe(true)
    expect(h.engine.withheld(SyncTypes.SETTING)).toBe(true)
  })

  it('does not remove the TMDB key on the word of an older note, the providers being all there', async () => {
    const h = await home()
    // Cleared, then typed again: the household holds the key anew, at a later date.
    tmdb.clearTmdbKey()
    await h.engine.scan()
    tmdb.setTmdbKey('k3y')
    await h.engine.scan()
    expect(h.told()).toEqual(ALL)
    // The note from before that date is back with a restored folder, and the key file is
    // gone; the connections are whole, so nothing else holds the settings back.
    const held = h.records.get(SyncTypes.SETTING, 'tmdbKey')!.updatedAt
    writeFileSync(notes, JSON.stringify({ setting: { tmdbKey: held - 1 } }))
    rmSync(keyFile)
    await saysNothing(h, 'old note for the key, key file gone')
    expect(h.engine.withheld(SyncTypes.SETTING)).toBe(true)
    expect(h.engine.withheld(SyncTypes.PROVIDER)).toBe(false)
    // A note from after that date is a gesture: the key leaves as removed.
    writeFileSync(notes, JSON.stringify({ setting: { tmdbKey: held + 1 } }))
    expect(await h.engine.scan()).toBe(true)
    expect(h.told()).toContain('setting tmdbKey=REMOVED')
  })

  it('reads notes without a date, or damaged, as no note', async () => {
    const h = await home()
    for (const text of [
      JSON.stringify({ provider: [idHome, idOther], setting: ['tmdbKey'] }),
      JSON.stringify({ provider: { [idOther]: 'yesterday' }, setting: null }),
      '{"provider": {',
      '[]'
    ]) {
      writeFileSync(notes, text)
      expect(wasRemoved(SyncTypes.PROVIDER, idOther), text).toBe(false)
      expect(wasRemoved(SyncTypes.SETTING, 'tmdbKey'), text).toBe(false)
    }
    rmSync(file)
    await saysNothing(h, 'damaged notes')
  })

  it('tells everything again once what was missing is back', async () => {
    const h = await home()
    const whole = readFileSync(file, 'utf-8')
    rmSync(file)
    await saysNothing(h, 'file deleted')
    writeFileSync(file, whole)
    expect(await h.engine.scan()).toBe(false)
    expect(h.engine.withheld(SyncTypes.PROVIDER)).toBe(false)
    store.saveConnectionProfile({
      id: 'default',
      name: 'Salon renommé',
      sourceType: 'xtream',
      xtream: HOME
    })
    expect(await h.engine.scan(), 'a change is sent again').toBe(true)
    expect(h.told()).toEqual(ALL)
  })
})

describe('what the person removes in the app', () => {
  it('leaves as removed when a connection is deleted', async () => {
    const h = await home()
    store.deleteConnectionProfile(h.second)
    expect(await h.engine.scan()).toBe(true)
    expect(h.told()).toEqual(
      [
        `provider ${idHome}=held`,
        `provider ${idOther}=REMOVED`,
        'setting main=REMOVED',
        'setting tmdbKey=held'
      ].sort()
    )
    expect(h.engine.withheld(SyncTypes.PROVIDER)).toBe(false)
  })

  it('leaves as removed when the account is disconnected', async () => {
    const h = await home()
    store.setMasterConnection('default')
    await h.engine.scan()
    store.syncMasterXtreamFromLegacy(null)
    expect(await h.engine.scan()).toBe(true)
    expect(h.records.get(SyncTypes.PROVIDER, idHome)?.value).toBeNull()
    expect(h.records.get(SyncTypes.PROVIDER, idOther)?.value).not.toBeNull()
  })

  it('leaves as removed when the TMDB key is cleared', async () => {
    const h = await home()
    tmdb.clearTmdbKey()
    expect(await h.engine.scan()).toBe(true)
    expect(h.records.get(SyncTypes.SETTING, 'tmdbKey')?.value).toBeNull()
    // Set again, then its file deleted by hand: the old note no longer counts.
    tmdb.setTmdbKey('k3y')
    await h.engine.scan()
    rmSync(keyFile)
    expect(await h.engine.scan()).toBe(false)
    expect(h.records.get(SyncTypes.SETTING, 'tmdbKey')?.value).toBe('k3y')
  })

  it('tells the TMDB key without the spaces around it, however it was stored', () => {
    writeFileSync(
      keyFile,
      JSON.stringify({ keyEnc: Buffer.from('ENC:  k3y \n').toString('base64') })
    )
    expect(tmdb.getTmdbKeyForHousehold()).toBe('k3y')
    writeFileSync(keyFile, JSON.stringify({ keyEnc: Buffer.from('ENC:   ').toString('base64') }))
    expect(tmdb.getTmdbKeyForHousehold(), 'spaces only: no key').toBeNull()
  })

  it('does not let a removal noted earlier cover an account that came back and was then lost', async () => {
    const h = await home()
    store.deleteConnectionProfile(h.second)
    await h.engine.scan()
    add('Secours', OTHER)
    expect(await h.engine.scan()).toBe(true)
    expect(h.records.get(SyncTypes.PROVIDER, idOther)?.value).not.toBeNull()
    // That one alone goes from the file, by hand: the old note must not pass it for removed.
    const whole = JSON.parse(readFileSync(file, 'utf-8')) as {
      connections: { identity?: string }[]
    }
    whole.connections = whole.connections.filter((c) => c.identity !== idOther)
    expect(whole.connections).toHaveLength(1)
    writeFileSync(file, JSON.stringify(whole))
    expect(await h.engine.scan()).toBe(false)
    expect(h.records.get(SyncTypes.PROVIDER, idOther)?.value).not.toBeNull()
    expect(h.records.get(SyncTypes.PROVIDER, idHome)?.value).not.toBeNull()
  })

  it('forgets the note when the household brings the provider back, before any look', async () => {
    const h = await home()
    store.deleteConnectionProfile(h.second)
    await h.engine.scan()
    expect(wasRemoved(SyncTypes.PROVIDER, idOther)).toBe(true)
    // Another device sets it up again; it arrives here.
    await h.engine.merge([
      {
        type: SyncTypes.PROVIDER,
        key: idOther,
        value: JSON.stringify({ name: 'Secours', ...OTHER }),
        updatedAt: 9_000_000_000_000,
        origin: 'box'
      }
    ])
    expect(store.listConnectionProfiles()).toHaveLength(2)
    expect(wasRemoved(SyncTypes.PROVIDER, idOther), 'forgotten on arrival').toBe(false)
    // Lost from the file by hand before this PC looked again: no removal.
    const whole = JSON.parse(readFileSync(file, 'utf-8')) as {
      connections: { id: string }[]
    }
    whole.connections = whole.connections.filter((c) => c.id === 'default')
    writeFileSync(file, JSON.stringify(whole))
    expect(await h.engine.scan()).toBe(false)
    expect(h.records.get(SyncTypes.PROVIDER, idOther)?.value).not.toBeNull()
    expect(h.engine.withheld(SyncTypes.PROVIDER)).toBe(true)
  })

  it('notes nothing for a TMDB key the household removed, and forgets the note when it sends one', async () => {
    const h = await home()
    const key = (value: string | null, updatedAt: number): Promise<boolean> =>
      h.engine.merge([{ type: SyncTypes.SETTING, key: 'tmdbKey', value, updatedAt, origin: 'box' }])
    // Removed by the household: not this PC's gesture.
    await key(null, 9_000_000_000_000)
    expect(existsSync(keyFile)).toBe(false)
    expect(wasRemoved(SyncTypes.SETTING, 'tmdbKey')).toBe(false)
    // Cleared here by the person (noted), then sent again by the household.
    await key('k3y-2', 9_100_000_000_000)
    tmdb.clearTmdbKey()
    await h.engine.scan()
    expect(wasRemoved(SyncTypes.SETTING, 'tmdbKey')).toBe(true)
    await key('k3y-3', 9_200_000_000_000)
    expect(wasRemoved(SyncTypes.SETTING, 'tmdbKey'), 'forgotten on arrival').toBe(false)
    // Its file deleted by hand before any look: no removal.
    rmSync(keyFile)
    expect(await h.engine.scan()).toBe(false)
    expect(h.records.get(SyncTypes.SETTING, 'tmdbKey')?.value).toBe('k3y-3')
  })

  it('removes what a device with a clock ahead last dated: the gesture made now comes after', async () => {
    const h = await home()
    // The box, whose clock runs years ahead, renamed the second provider.
    await h.engine.merge([
      {
        type: SyncTypes.PROVIDER,
        key: idOther,
        value: JSON.stringify({ name: 'Renommé', ...OTHER }),
        updatedAt: 9_000_000_000_000,
        origin: 'box'
      }
    ])
    store.deleteConnectionProfile(h.second)
    expect(await h.engine.scan()).toBe(true)
    expect(h.records.get(SyncTypes.PROVIDER, idOther)?.value).toBeNull()
    expect(h.engine.withheld(SyncTypes.PROVIDER)).toBe(false)
  })

  it('notes nothing when the household itself removes a provider, and keeps the notes of the others', async () => {
    const h = await home()
    tmdb.clearTmdbKey()
    await h.engine.merge([
      {
        type: SyncTypes.PROVIDER,
        key: idOther,
        value: null,
        updatedAt: 9_000_000_000_000,
        origin: 'box'
      }
    ])
    expect(store.listHouseholdAccounts().map((a) => a.identity)).toEqual([idHome])
    expect(wasRemoved(SyncTypes.PROVIDER, idOther), 'not this PC’s gesture').toBe(false)
    expect(h.catalogues, 'its catalogue goes with it').toEqual([h.second])
    expect(wasRemoved(SyncTypes.SETTING, 'tmdbKey'), 'the other note stays').toBe(true)
    // Two notes of a kind; one item comes back: only its note goes.
    store.syncMasterXtreamFromLegacy(null)
    expect(wasRemoved(SyncTypes.PROVIDER, idHome)).toBe(true)
    writeFileSync(
      notes,
      JSON.stringify({
        ...JSON.parse(readFileSync(notes, 'utf-8')),
        provider: { [idHome]: 5, [idOld]: 5 }
      })
    )
    add('Salon', HOME, 'default')
    await h.engine.scan()
    expect(wasRemoved(SyncTypes.PROVIDER, idHome), 'back: forgotten').toBe(false)
    expect(wasRemoved(SyncTypes.PROVIDER, idOld), 'still noted').toBe(true)
  })

  it('keeps no note of a removal from one household to the next', async () => {
    const h = await home()
    store.deleteConnectionProfile(h.second)
    tmdb.clearTmdbKey()
    expect(existsSync(notes)).toBe(true)
    sharedSourcesCleared()
    expect(existsSync(notes)).toBe(false)
  })
})

describe('a PC that enters a household', () => {
  it('does not bring the main provider it chose on its own, and takes the household’s', async () => {
    add('Salon', HOME, 'default')
    const second = add('Secours', OTHER)
    store.setMasterConnection(second)
    expect(store.chosenMainIdentity()).toBe(idOther)

    // What the manager does before a household is entered.
    sharedSourcesCleared()
    expect(store.chosenMainIdentity(), 'no longer a choice to tell').toBeNull()
    expect(store.listConnectionProfiles().find((c) => c.isMaster)?.id, 'still the Master').toBe(
      second
    )

    const w = wired()
    await w.engine.scan()
    expect(w.records.get(SyncTypes.SETTING, 'main'), 'nothing said of the main provider').toBeNull()
    // The household's choice, made long before, is taken.
    await w.engine.merge([
      { type: SyncTypes.SETTING, key: 'main', value: idHome, updatedAt: 5, origin: 'box' }
    ])
    expect(store.listConnectionProfiles().find((c) => c.isMaster)?.id).toBe('default')
    expect(store.chosenMainIdentity()).toBe(idHome)
    expect(await w.engine.scan()).toBe(false)
    expect(w.records.get(SyncTypes.SETTING, 'main')).toMatchObject({ value: idHome, origin: 'box' })
  })

  it('no longer counts its connections file as damaged: that was about the household it left', () => {
    add('Salon', HOME, 'default')
    writeFileSync(file, readFileSync(file, 'utf-8').slice(0, 40))
    add('Salon', HOME)
    expect(store.connectionsDamaged()).toBe(true)
    sharedSourcesCleared()
    expect(store.connectionsDamaged()).toBe(false)
  })

  it('makes no connections file when there is none', () => {
    sharedSourcesCleared()
    expect(existsSync(file)).toBe(false)
  })

  it('leaves the connections file alone when there is no choice to forget', () => {
    add('Salon', HOME, 'default')
    const before = readFileSync(file, 'utf-8')
    sharedSourcesCleared()
    expect(readFileSync(file, 'utf-8')).toBe(before)
    writeFileSync(file, before.slice(0, 30))
    sharedSourcesCleared()
    expect(readFileSync(file, 'utf-8'), 'a damaged file is not written over').toBe(
      before.slice(0, 30)
    )
  })
})

describe('a provider the household removed', () => {
  it('leaves the stored source type following the Master that is left', async () => {
    add('Salon', HOME, 'default')
    store.saveConnectionProfile({
      name: 'Liste',
      sourceType: 'm3u',
      m3u: { inputKind: 'file', location: '/lists/tv.m3u' }
    })
    const w = wired()
    await w.engine.scan()
    expect(settings.sourceType).toBe('xtream')
    await w.engine.merge([
      {
        type: SyncTypes.PROVIDER,
        key: idHome,
        value: null,
        updatedAt: 9_000_000_000_000,
        origin: 'box'
      }
    ])
    expect(store.listHouseholdAccounts()).toEqual([])
    const master = store.listConnectionProfiles().find((c) => c.isMaster)
    expect(settings.sourceType).toBe(master?.sourceType)
    expect(await w.engine.scan(), 'a received removal is not sent back').toBe(false)
  })
})
