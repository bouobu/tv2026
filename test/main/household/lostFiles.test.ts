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
const { wasRemoved } = await import('../../../src/main/secrets/householdRemovals')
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
  let clock = 1000
  const withheld = (type: string): boolean => engine.withheld(type)
  const accounts = sharedAccounts({ withheld })
  const engine: InstanceType<typeof SyncEngine> = new SyncEngine(
    records,
    [
      ...sharedSources({ changed: () => undefined, clearCatalogue: () => undefined, withheld }),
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
  return { engine, records, told, watched, rows }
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

  it('leaves the connections file alone when there is no choice to forget, or no file', () => {
    sharedSourcesCleared()
    expect(existsSync(file)).toBe(false)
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
