import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'

const tmpDir = mkdtempSync(join(tmpdir(), 'tv2026-household-providers-'))
const keychain = { available: true, opens: true }

vi.mock('electron', () => ({
  app: { getPath: () => tmpDir, getAppPath: () => tmpDir, isPackaged: true },
  safeStorage: {
    isEncryptionAvailable: () => keychain.available,
    encryptString: (s: string) => Buffer.from(`ENC:${s}`, 'utf-8'),
    decryptString: (b: Buffer) => {
      if (!keychain.opens) throw new Error('locked')
      return b.toString('utf-8').slice(4)
    }
  }
}))

const { connectionLockPool } = await import('../../../src/main/lock/ConnectionLock')
const store = await import('../../../src/main/secrets/connectionsStore')
const { identityOf, sendable } = await import('../../../src/main/household/accounts')

const file = join(tmpDir, 'connections.json')
const onDisk = (): string => readFileSync(file, 'utf-8')

const HOME = { baseUrl: 'http://panel.example:8080', username: 'alice', password: 'pw-one' }
const OTHER = { baseUrl: 'https://tv.example', username: 'bob', password: 'pw-two' }
const idHome = identityOf(HOME.baseUrl, HOME.username)!
const idOther = identityOf(OTHER.baseUrl, OTHER.username)!

function add(name: string, xtream: typeof HOME, id?: string): string {
  return store.saveConnectionProfile({ id, name, sourceType: 'xtream', xtream }).id
}

const damaged = join(tmpDir, 'connections.damaged.json')
const legacy = join(tmpDir, 'credentials.json')

beforeEach(() => {
  rmSync(file, { force: true })
  rmSync(damaged, { force: true })
  rmSync(legacy, { force: true })
  keychain.available = true
  keychain.opens = true
})

afterAll(() => {
  connectionLockPool.resetAll()
  rmSync(tmpDir, { recursive: true, force: true })
})

describe('the providers of this PC, as the household sees them', () => {
  it('lists the Xtream accounts set up here, each under the identity Android gives it', () => {
    add('Salon', HOME, 'default')
    add('Secours', OTHER)
    store.saveConnectionProfile({
      name: 'Liste',
      sourceType: 'm3u',
      m3u: { inputKind: 'file', location: '/lists/tv.m3u' }
    })
    const list = store.listHouseholdAccounts()
    expect(list.map(({ id: _id, ...rest }) => rest)).toEqual([
      { identity: idHome, name: 'Salon', ...HOME, held: false },
      { identity: idOther, name: 'Secours', ...OTHER, held: false }
    ])
    expect(onDisk()).not.toContain('pw-one')
  })

  it('cuts a long name between two characters, and leaves no space at the cut', () => {
    // The 48th character is a space: cut there, the name would end with it.
    const spaced = `${'a'.repeat(47)} suite`
    expect(store.shortName(spaced)).toBe('a'.repeat(47))
    // The 48th character is an emoji, two units long: never half of it.
    const emoji = `${'a'.repeat(47)}😀😀`
    expect(store.shortName(emoji)).toBe(`${'a'.repeat(47)}😀`)
    expect(store.shortName('  Salon  ')).toBe('Salon')
    expect(store.shortName('   ')).toBe('')

    // Such a name is one the household can be sent: it blocks nothing.
    for (const name of [spaced, emoji]) {
      rmSync(file, { force: true })
      const id = add(name, HOME, 'default')
      expect(store.listConnectionProfiles().find((c) => c.id === id)?.name).toBe(
        store.shortName(name)
      )
      const [account] = store.listHouseholdAccounts()
      expect(sendable(account!), name).toBe(true)
    }
  })

  it('notes an account as held only once it was fit to send', () => {
    // Never fit to send: listed any number of times, it is never "held", and blocks nothing.
    // (A name ending with a space, as an older version could store it.)
    add('Salon', HOME, 'default')
    writeFileSync(file, onDisk().replace('"name":"Salon"', '"name":"Salon "'))
    expect(store.listHouseholdAccounts().map((a) => a.held)).toEqual([false])
    expect(store.listHouseholdAccounts().map((a) => a.held)).toEqual([false])
    expect(onDisk(), 'no identity written').not.toContain('"identity"')
    expect(store.unsharedAccounts()).toEqual({ local: ['Salon '], blocked: [] })
    // Fit to send: noted at the first listing, held from the next.
    add('Salon', HOME, 'default')
    expect(store.listHouseholdAccounts().map((a) => a.held)).toEqual([false])
    expect(onDisk()).toContain(`"identity":"${idHome}"`)
    expect(store.listHouseholdAccounts().map((a) => a.held)).toEqual([true])
  })

  it('lists nothing where no account was typed', () => {
    expect(store.listHouseholdAccounts()).toEqual([])
    expect(store.unsharedAccounts()).toEqual({ local: [], blocked: [] })
    expect(store.chosenMainIdentity()).toBeNull()
  })

  it('keeps the identity when the account is edited: it stays the same provider everywhere', () => {
    const id = add('Salon', HOME)
    expect(store.listHouseholdAccounts()[0]!.identity).toBe(idHome)
    add('Salon', { ...HOME, baseUrl: 'http://new.example', password: '' }, id)
    const [moved] = store.listHouseholdAccounts()
    expect(moved).toMatchObject({ identity: idHome, baseUrl: 'http://new.example' })
    expect(moved!.password).toBe('pw-one')
  })

  it('gives a new identity to the account typed after the old one was disconnected', () => {
    store.syncMasterXtreamFromLegacy(HOME)
    expect(store.listHouseholdAccounts()[0]!.identity).toBe(idHome)
    store.syncMasterXtreamFromLegacy(null)
    expect(store.listHouseholdAccounts()).toEqual([])
    store.syncMasterXtreamFromLegacy(OTHER)
    expect(store.listHouseholdAccounts()[0]!.identity).toBe(idOther)
  })

  it('knows the account of a connection before any household looked at it: what is watched says its provider', () => {
    // A PC on its own: nothing was ever listed for a household, no identity is written.
    store.syncMasterXtreamFromLegacy(HOME)
    expect(store.householdIdentities()).toEqual([])
    expect(store.accountIdentity('default')).toBe(idHome)
    // Disconnected, then another provider typed in the same connection.
    store.syncMasterXtreamFromLegacy(null)
    expect(store.accountIdentity('default')).toBeNull()
    store.syncMasterXtreamFromLegacy(OTHER)
    expect(store.accountIdentity('default')).toBe(idOther)
    // Once written down, the identity stays whatever the address becomes.
    store.listHouseholdAccounts()
    add('Salon', { ...OTHER, baseUrl: 'http://new.example', password: '' }, 'default')
    expect(store.accountIdentity('default')).toBe(idOther)
    expect(store.accountIdentity('no-such-connection')).toBeNull()
    // An unreadable file is said, not taken for « no account ».
    writeFileSync(file, '{ not json')
    expect(() => store.accountIdentity('default')).toThrow()
  })

  it('says when an account edited in place is known by another identity, and only then', () => {
    const said: [string, string, string][] = []
    store.onAccountEdited((id, before, after) => void said.push([id, before, after]))
    try {
      // A PC on its own: the identity follows the address and the user name.
      store.syncMasterXtreamFromLegacy(HOME)
      expect(said, 'a first account: nothing before it').toEqual([])
      const moved = { ...HOME, baseUrl: 'http://moved.example:8080' }
      const idMoved = identityOf(moved.baseUrl, moved.username)!
      store.syncMasterXtreamFromLegacy(moved)
      expect(said).toEqual([['default', idHome, idMoved]])
      // By the connections card too; a new password alone changes nothing.
      said.length = 0
      add('Salon', { ...moved, password: 'another' }, 'default')
      expect(said).toEqual([])
      add('Salon', { ...HOME, password: '' }, 'default')
      expect(said).toEqual([['default', idMoved, idHome]])
      // The user name alone corrected: the same provider still.
      said.length = 0
      add('Salon', { ...HOME, username: 'alicia', password: '' }, 'default')
      expect(said).toEqual([['default', idHome, identityOf(HOME.baseUrl, 'alicia')]])
      add('Salon', { ...HOME, password: '' }, 'default')
      // Another provider typed over this one, address and user name both: what was
      // watched on the old one does not follow, by the main form or by the card.
      said.length = 0
      store.syncMasterXtreamFromLegacy(OTHER)
      expect(store.accountIdentity('default')).toBe(idOther)
      add('Salon', HOME, 'default')
      expect(store.accountIdentity('default')).toBe(idHome)
      expect(said, 'another provider: nothing follows').toEqual([])
      // Cleared, then another provider typed: not an edit, nothing follows.
      store.syncMasterXtreamFromLegacy(null)
      store.syncMasterXtreamFromLegacy(OTHER)
      expect(said).toEqual([])
      // A new connection has nothing before it either.
      add('Secours', HOME)
      expect(said).toEqual([])
      // Once the identity is written down (a household looked), an edit keeps it.
      store.listHouseholdAccounts()
      add('Salon', { ...OTHER, baseUrl: 'http://new.example', password: '' }, 'default')
      expect(said).toEqual([])
      // A listener that fails does not stop the edit from being saved.
      store.onAccountEdited(() => {
        throw new Error('the table is closed')
      })
      const third = add('Troisième', { ...HOME, username: 'carol' })
      add('Troisième', { ...HOME, username: 'dave', password: '' }, third)
      expect(store.accountIdentity(third)).toBe(identityOf(HOME.baseUrl, 'dave'))
    } finally {
      store.onAccountEdited(null)
    }
  })

  it('tells which connection stands for which provider, without opening a password', () => {
    const salon = add('Salon', HOME, 'default')
    const odd = add('Bizarre', { ...HOME, baseUrl: 'http://my_panel.example' })
    store.saveConnectionProfile({
      name: 'Liste',
      sourceType: 'm3u',
      m3u: { inputKind: 'file', location: '/lists/tv.m3u' }
    })
    // Before the providers were first looked at for the household: none is known to it.
    expect(store.householdIdentities()).toEqual([])
    store.listHouseholdAccounts()
    // The one that is never sent has no films or episodes to share either.
    expect(store.householdIdentities()).toEqual([[salon, idHome]])
    expect(odd).not.toBe(salon)
    // A password that won't open keeps the providers quiet, not what was watched on them.
    keychain.opens = false
    expect(() => store.listHouseholdAccounts()).toThrow()
    expect(store.householdIdentities()).toEqual([[salon, idHome]])
    // A file that can't be read: nothing is concluded.
    writeFileSync(file, '{"connections":[{"id":"defa')
    expect(() => store.householdIdentities()).toThrow()
  })

  it('refuses to list while a password cannot be opened, rather than leave a provider out', () => {
    add('Salon', HOME)
    keychain.opens = false
    expect(() => store.listHouseholdAccounts()).toThrow()
  })

  it('says which accounts are not sent, and never names one of them as the main provider', () => {
    const odd = add('Bizarre', { ...HOME, baseUrl: 'http://my_panel.example' })
    add('Salon', HOME)
    expect(store.unsharedAccounts()).toEqual({ local: ['Bizarre'], blocked: [] })
    expect(store.listHouseholdAccounts().map((a) => [a.name, a.held])).toEqual([['Salon', false]])
    // Listed once fit to send: from then on the household may have it.
    expect(store.listHouseholdAccounts().map((a) => [a.name, a.held])).toEqual([['Salon', true]])
    store.setMasterConnection(odd)
    expect(store.chosenMainIdentity()).toBeNull()
  })

  it('writes the scheme in lower case, as Android does: capitals alone never keep an account apart', () => {
    add('Majuscule', { ...OTHER, baseUrl: 'HTTPS://tv.example/' })
    store.syncMasterXtreamFromLegacy({ ...HOME, baseUrl: 'Http://panel.example:8080' })
    expect(store.unsharedAccounts()).toEqual({ local: [], blocked: [] })
    expect(
      store
        .listHouseholdAccounts()
        .map((a) => a.baseUrl)
        .sort()
    ).toEqual(['http://panel.example:8080', 'https://tv.example'])
  })

  it('names as blocked the account the household has, once changed to an address it cannot be sent under', () => {
    const id = add('Salon', HOME)
    store.setMasterConnection(id)
    store.listHouseholdAccounts()
    expect(store.chosenMainIdentity()).toBe(idHome)

    add('Salon', { ...HOME, baseUrl: 'http://my_panel.example', password: '' }, id)
    expect(store.unsharedAccounts()).toEqual({ local: [], blocked: ['Salon'] })
    expect(store.listHouseholdAccounts()).toMatchObject([{ identity: idHome, held: true }])
    // "No main provider" would be told to every device: nothing is said instead.
    expect(() => store.chosenMainIdentity()).toThrow()
  })

  it('refuses to speak for a connections file it cannot read, and leaves that file alone', () => {
    add('Salon', HOME)
    store.listHouseholdAccounts()
    const whole = onDisk()
    for (const broken of [whole.slice(0, whole.length / 2), '', '{"version":1,"connections":[]}']) {
      writeFileSync(file, broken)
      expect(() => store.listHouseholdAccounts(), broken).toThrow()
      expect(() => store.chosenMainIdentity(), broken).toThrow()
      expect(() => store.saveHouseholdAccount(idOther, { name: 'Secours', ...OTHER })).toThrow()
      expect(() => store.removeHouseholdAccount(idHome), broken).toThrow()
      expect(() => store.setChosenMain(idHome), broken).toThrow()
      expect(onDisk(), 'not written over').toBe(broken)
    }
  })

  it('goes on saying nothing after a damaged file was written anew, until the household is left', () => {
    const cut = (): string => {
      add('Salon', HOME)
      add('Secours', OTHER)
      store.listHouseholdAccounts()
      const half = onDisk().slice(0, 40)
      writeFileSync(file, half)
      return half
    }
    const silent = (why: string): void => {
      expect(store.connectionsDamaged(), why).toBe(true)
      expect(() => store.listHouseholdAccounts(), why).toThrow()
      expect(() => store.chosenMainIdentity(), why).toThrow()
      expect(() => store.removeHouseholdAccount(idOther), why).toThrow()
    }

    // The screens alone write it anew where the file of an older version is still there.
    let half = cut()
    writeFileSync(
      legacy,
      JSON.stringify({
        baseUrl: HOME.baseUrl,
        username: HOME.username,
        passwordEnc: Buffer.from(`ENC:${HOME.password}`).toString('base64')
      })
    )
    expect(store.listConnectionProfiles()).toHaveLength(1)
    expect(JSON.parse(onDisk()), 'readable again, with one account of two').toMatchObject({
      connections: [{ id: 'default' }]
    })
    expect(readFileSync(damaged, 'utf-8'), 'kept aside').toBe(half)
    silent('written anew by the screens')

    // Left: the next household is told what is here now, and a first meeting only adds.
    store.forgetDamagedConnections()
    expect(store.connectionsDamaged()).toBe(false)
    expect(store.listHouseholdAccounts().map((a) => a.identity)).toEqual([idHome])

    // The person, seeing an empty screen, types one of the two accounts again.
    rmSync(legacy)
    rmSync(file)
    half = cut()
    silent('damaged, not written yet')
    add('Salon', HOME, 'default')
    expect(readFileSync(damaged, 'utf-8')).toBe(half)
    silent('typed again by the person')
    store.forgetDamagedConnections()
    expect(store.listHouseholdAccounts().map((a) => a.identity)).toEqual([idHome])
  })

  it('writes the file beside and moves it, so a stop in the middle leaves the old one whole', () => {
    add('Salon', HOME)
    expect(readdirSync(tmpDir).filter((f) => f.startsWith('connections'))).toEqual([
      'connections.json'
    ])
    // A leftover from a stop in the middle is no obstacle, and is never read.
    writeFileSync(`${file}.tmp`, 'half a fi')
    add('Secours', OTHER)
    expect(store.listHouseholdAccounts()).toHaveLength(2)
    expect(readdirSync(tmpDir).filter((f) => f.startsWith('connections'))).toEqual([
      'connections.json'
    ])
  })
})

describe('a provider received from the household', () => {
  it('goes into the connection still empty, then into new ones, sealed', () => {
    expect(store.saveHouseholdAccount(idHome, { name: 'Salon', ...HOME })).toEqual({
      id: 'default',
      created: true
    })
    const second = store.saveHouseholdAccount(idOther, { name: 'Secours', ...OTHER })
    expect(second?.created).toBe(true)
    expect(second?.id).not.toBe('default')
    expect(store.listConnectionProfiles().map((c) => [c.name, c.isMaster, c.configured])).toEqual([
      ['Salon', true, true],
      ['Secours', false, true]
    ])
    expect(onDisk()).not.toContain('pw-one')
    expect(onDisk()).not.toContain('pw-two')
  })

  it('is kept exactly: a password with spaces around, a long name', () => {
    const name = 'N'.repeat(60)
    store.saveHouseholdAccount(idHome, { name, ...HOME, password: '  pw with spaces  ' })
    expect(store.listHouseholdAccounts()).toEqual([
      { id: 'default', identity: idHome, name, ...HOME, password: '  pw with spaces  ', held: true }
    ])
  })

  it('replaces the account that has its identity, wherever its address now points', () => {
    const id = add('Salon', HOME)
    add('Secours', OTHER)
    const saved = store.saveHouseholdAccount(idHome, {
      name: 'Salon (nouveau)',
      baseUrl: 'http://moved.example',
      username: 'alice',
      password: 'pw-three'
    })
    expect(saved).toEqual({ id, created: false })
    expect(store.listHouseholdAccounts().map((a) => [a.identity, a.name, a.baseUrl])).toEqual([
      [idHome, 'Salon (nouveau)', 'http://moved.example'],
      [idOther, 'Secours', OTHER.baseUrl]
    ])
  })

  it('is not kept without the OS keychain, and nothing is written', () => {
    keychain.available = false
    expect(store.saveHouseholdAccount(idHome, { name: 'Salon', ...HOME })).toBeNull()
    expect(store.listHouseholdAccounts()).toEqual([])
  })

  it('leaves an M3U source alone', () => {
    store.saveConnectionProfile({
      id: 'default',
      name: 'Liste',
      sourceType: 'm3u',
      m3u: { inputKind: 'file', location: '/lists/tv.m3u' }
    })
    const saved = store.saveHouseholdAccount(idHome, { name: 'Salon', ...HOME })
    expect(saved?.id).not.toBe('default')
    const profiles = store.listConnectionProfiles()
    expect(profiles[0]).toMatchObject({ name: 'Liste', sourceType: 'm3u', isMaster: true })
    expect(profiles[0]!.m3u.hasConfig).toBe(true)
  })
})

describe('a provider the household removed', () => {
  it('goes with its connection, and the others stay', () => {
    add('Salon', HOME, 'default')
    const other = add('Secours', OTHER)
    expect(store.removeHouseholdAccount(idOther)).toEqual([other])
    expect(store.listHouseholdAccounts().map((a) => a.identity)).toEqual([idHome])
    expect(store.removeHouseholdAccount(idOther)).toEqual([])
  })

  it('leaves the last connection in place, empty', () => {
    add('Salon', HOME, 'default')
    expect(store.removeHouseholdAccount(idHome)).toEqual(['default'])
    expect(store.listHouseholdAccounts()).toEqual([])
    expect(store.listConnectionProfiles()).toHaveLength(1)
    expect(store.listConnectionProfiles()[0]!.configured).toBe(false)
  })

  it('forgets the identity of the connection it empties: the next account typed there is another provider', () => {
    add('Salon', HOME, 'default')
    store.listHouseholdAccounts()
    expect(onDisk()).toContain(`"identity":"${idHome}"`)
    store.removeHouseholdAccount(idHome)
    expect(onDisk()).not.toContain('"identity"')
    // Kept, the removed provider would be told again as come back, under its old identity.
    add('Salon', OTHER, 'default')
    expect(store.listHouseholdAccounts().map((a) => a.identity)).toEqual([idOther])
  })

  it('takes only the account out of a connection that also holds an M3U source', () => {
    const id = add('Salon', HOME)
    store.saveConnectionProfile({
      id,
      name: 'Salon',
      sourceType: 'xtream',
      m3u: { inputKind: 'file', location: '/lists/tv.m3u' }
    })
    add('Secours', OTHER)
    expect(store.removeHouseholdAccount(idHome)).toEqual([id])
    const kept = store.listConnectionProfiles().find((c) => c.id === id)
    expect(kept).toMatchObject({ sourceType: 'm3u', configured: true })
    expect(kept!.m3u.hasConfig).toBe(true)
  })

  it('goes everywhere it was set up here: one left would bring it back on every device', () => {
    const a = add('Salon', HOME)
    const b = add('Salon bis', HOME)
    add('Secours', OTHER)
    expect(store.listHouseholdAccounts().map((x) => x.identity)).toEqual([idHome, idHome, idOther])
    expect(store.removeHouseholdAccount(idHome).sort()).toEqual([a, b].sort())
    expect(store.listHouseholdAccounts().map((x) => x.identity)).toEqual([idOther])
  })

  it('hands the main place to the first one left, as a default and not as a choice', () => {
    const a = add('Salon', HOME)
    const b = add('Secours', OTHER)
    store.setMasterConnection(b)
    expect(store.chosenMainIdentity()).toBe(idOther)
    store.removeHouseholdAccount(idOther)
    expect(store.listConnectionProfiles().find((c) => c.isMaster)?.id).not.toBe(b)
    expect(store.listConnectionProfiles().some((c) => c.id === a)).toBe(true)
    expect(store.chosenMainIdentity()).toBeNull()
  })
})

describe('the main provider', () => {
  it('is nobody’s choice until the person picks one here', () => {
    add('Salon', HOME, 'default')
    const b = add('Secours', OTHER)
    expect(store.chosenMainIdentity()).toBeNull()
    store.setMasterConnection(b)
    expect(store.chosenMainIdentity()).toBe(idOther)
  })

  it('follows the household’s choice, and only for a provider set up here', () => {
    add('Salon', HOME, 'default')
    const b = add('Secours', OTHER)
    expect(store.setChosenMain('0'.repeat(24))).toBe(false)
    expect(store.listConnectionProfiles().find((c) => c.isMaster)?.id).toBe('default')
    expect(store.setChosenMain(idOther)).toBe(true)
    expect(store.listConnectionProfiles().find((c) => c.isMaster)?.id).toBe(b)
    expect(store.chosenMainIdentity()).toBe(idOther)
  })

  it('stays where it is when the household no longer has a choice, as a default', () => {
    add('Salon', HOME, 'default')
    const b = add('Secours', OTHER)
    store.setMasterConnection(b)
    expect(store.setChosenMain(null)).toBe(true)
    expect(store.listConnectionProfiles().find((c) => c.isMaster)?.id).toBe(b)
    expect(store.chosenMainIdentity()).toBeNull()
  })
})

describe('the catalogue owed to a provider received', () => {
  const none = (): boolean => false
  const received = { name: 'Reçu', ...HOME }

  it('is written down on receiving it, kept over a restart, until fetched whole', () => {
    const { id } = store.saveHouseholdAccount(idHome, received)!
    expect(store.connectionsOwedCatalogue(none)).toEqual([{ id, identity: idHome }])
    const child = store.saveHouseholdAccount(idOther, { name: 'Autre', ...OTHER })!
    // The main provider first, whatever their order.
    store.setMasterConnection(child.id)
    expect(store.connectionsOwedCatalogue(none).map((o) => o.id)).toEqual([child.id, id])
    store.catalogueFetched(id)
    store.catalogueFetched(child.id)
    expect(store.connectionsOwedCatalogue(none)).toEqual([])
    // Received again with another password: its catalogue is there already.
    store.saveHouseholdAccount(idHome, { ...received, password: 'pw-new' })
    expect(store.connectionsOwedCatalogue(none)).toEqual([])
    store.catalogueFetched('no-such-connection')
  })

  it('is found owed when an earlier version received it and fetched nothing', () => {
    const { id } = store.saveHouseholdAccount(idHome, received)!
    store.catalogueFetched(id)
    store.saveConnectionProfile({
      name: 'Liste',
      sourceType: 'm3u',
      m3u: { inputKind: 'file', location: '/lists/tv.m3u' }
    })
    // Typed here and not known to a household: the person asks for it as before.
    add('À moi', OTHER)
    expect(store.connectionsOwedCatalogue(() => true)).toEqual([{ id, identity: idHome }])
    // Written down: fetched in part before the app closes, it is not empty any more.
    expect(store.connectionsOwedCatalogue(none)).toEqual([{ id, identity: idHome }])
  })

  it('is not owed to a connection switched to an M3U list', () => {
    const { id } = store.saveHouseholdAccount(idHome, received)!
    store.saveConnectionProfile({
      id,
      name: 'Liste',
      sourceType: 'm3u',
      m3u: { inputKind: 'file', location: '/lists/tv.m3u' }
    })
    expect(store.connectionsOwedCatalogue(() => true)).toEqual([])
  })

  it('is no longer owed once the household removed the provider', () => {
    store.saveHouseholdAccount(idHome, received)
    store.removeHouseholdAccount(idHome)
    expect(store.connectionsOwedCatalogue(() => true)).toEqual([])
    expect(onDisk()).not.toContain('catalogueOwed')
  })
})
