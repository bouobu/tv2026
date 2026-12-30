/**
 * The providers and settings of the household on the PC: what is sent, what is kept, and
 * the values shared with the Android app (`test/vectors/household-accounts.json`, checked
 * against the Kotlin code by `AccountVectorsTest.kt`): a provider's identity, its text as
 * a record, and the addresses the PC sends — each of which Android must accept.
 *
 * To write the file again from this side (then run the Kotlin test, which must still pass):
 * HOUSEHOLD_VECTORS=write npx vitest run test/main/household/accounts.test.ts
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  ProviderSource,
  SettingSource,
  decodeAccount,
  encodeAccount,
  identityOf,
  parseAddress,
  sendable,
  type Account,
  type LocalAccount,
  type ProviderStore,
  type RemovalNotes,
  type SettingStore
} from '@main/household/accounts'
import { SyncEngine, UnreadableValue } from '@main/household/engine'
import { MemoryRecordStore, SyncTypes, type SyncRecord } from '@main/household/records'

const FILE = resolve(__dirname, '../../vectors/household-accounts.json')

interface Vectors {
  identities: { baseUrl: string; username: string; identity: string }[]
  addresses: { url: string; sent: boolean }[]
  accounts: (Account & { text: string })[]
}

/** Inputs only; the expected values are computed here and checked on the Android side. */
const IDENTITY_INPUTS: [string, string][] = [
  ['http://panel.example:8080', 'user'],
  ['http://panel.example:8080/', 'user'],
  ['http://PANEL.Example:8080', 'user'],
  ['http://panel.example:8080', ' user '],
  ['http://panel.example:8080', 'User'],
  ['http://panel.example', 'user'],
  ['http://panel.example:80', 'user'],
  ['http://panel.example:080', 'user'],
  ['https://panel.example', 'user'],
  ['https://panel.example:443', 'user'],
  ['https://panel.example:8443/sub/path?x=1', 'user'],
  ['http://panel.example:443', 'user'],
  ['http://192.168.1.20:8000', 'user'],
  ['http://a-b.c-d.example.', 'user'],
  ['http://someone@panel.example:8080', 'user'],
  ['http://panel.example:', 'user'],
  // Port 0 is no port, as on Android.
  ['http://panel.example:0', 'user'],
  ['http://panel.example:8080', 'é€ 😀']
]

const ADDRESSES: [string, boolean][] = [
  ['http://panel.example:8080', true],
  ['https://panel.example', true],
  ['http://192.168.1.20:8000', true],
  ['http://panel.example/get.php?a=%20b', true],
  ['http://sub.panel-2.example.', true],
  ['http://panel.example:', true],
  ['http://panel.example:0', true],
  ['http://panel.example:65535', true],
  ['http://panel.example:123456', false],
  // Not sent: Android refuses them, or the PC can't be sure it reads them the same way.
  ['HTTP://panel.example', false],
  ['Https://panel.example', false],
  ['ftp://panel.example', false],
  ['panel.example:8080', false],
  ['http://my_panel.example', false],
  ['http://-panel.example', false],
  ['http://panel.example-', false],
  ['http://panel.123', false],
  ['http://999.1.1.1', false],
  ['http://[::1]:8080', false],
  ['http://pänel.example', false],
  ['http://panel.example/a b', false],
  ['http://panel.example/%zz', false],
  ['http://panel.example/a#b', false],
  ['http://panel.example#a#b', false],
  ['http://user%20name@panel.example', false],
  ['http://panel.example:99999999', false],
  ['http://', false],
  ['http:///path', false],
  ['', false]
]

const ACCOUNTS: Account[] = [
  { name: 'Maison', baseUrl: 'http://panel.example:8080', username: 'user', password: 'p4ss' },
  {
    name: 'Secours "bis" \\ é€ 😀',
    baseUrl: 'https://panel.example/sub',
    username: 'u/s"e\\r',
    password: ' p "q" \\ \u2028 </script> é€ 😀 '
  },
  // Control characters: where two JSON writers are most likely to differ.
  {
    name: 'Ta\tb',
    baseUrl: 'http://panel.example',
    username: 'u\u0001s',
    password: 'p\nw\r\b\f\u001f\u007f'
  }
]

function build(): Vectors {
  return {
    identities: IDENTITY_INPUTS.map(([baseUrl, username]) => ({
      baseUrl,
      username,
      identity: identityOf(baseUrl, username)!
    })),
    addresses: ADDRESSES.map(([url, sent]) => ({ url, sent })),
    accounts: ACCOUNTS.map((a) => ({ ...a, text: encodeAccount(a) }))
  }
}

class Providers implements ProviderStore {
  readonly accounts = new Map<string, Account>()
  unreadable = false
  keychain = true
  /** As the real store: an account is noted "held" once it was listed fit to send. */
  readonly held = new Set<string>()

  list(): LocalAccount[] {
    if (this.unreadable) throw new Error('a password cannot be read')
    return [...this.accounts].map(([identity, a]) => {
      const held = this.held.has(identity)
      if (sendable(a)) this.held.add(identity)
      return { identity, ...a, held }
    })
  }
  save(identity: string, account: Account): boolean {
    if (!this.keychain) return false
    this.accounts.set(identity, account)
    return true
  }
  remove(identity: string): void {
    this.accounts.delete(identity)
  }
}

class Settings implements SettingStore {
  key: string | null = null
  chosen: string | null = null
  known = new Set<string>()
  keychain = true

  tmdbKey(): string | null {
    return this.key
  }
  setTmdbKey(key: string | null): boolean {
    if (key !== null && !this.keychain) return false
    this.key = key
    return true
  }
  main(): string | null {
    return this.chosen
  }
  setMain(identity: string | null): boolean {
    if (identity !== null && !this.known.has(identity)) return false
    this.chosen = identity
    return true
  }
}

const ID = 'a1b2c3d4e5f6a1b2c3d4e5f6'
const ID2 = '0123456789abcdef01234567'
const home: Account = ACCOUNTS[0]!
const rec = (type: string, key: string, value: string | null, updatedAt = 50): SyncRecord => ({
  type,
  key,
  value,
  updatedAt,
  origin: 'box'
})

function device(): {
  providers: Providers
  settings: Settings
  records: MemoryRecordStore
  engine: SyncEngine
  /** What a gesture of the app noted as removed by the person: provider identities, setting names. */
  gone: Set<string>
} {
  const providers = new Providers()
  const settings = new Settings()
  const records = new MemoryRecordStore()
  const gone = new Set<string>()
  const notes: RemovalNotes = {
    removed: (key) => gone.has(key),
    present: (keys) => {
      for (const k of keys) gone.delete(k)
    }
  }
  let clock = 1000
  const engine = new SyncEngine(
    records,
    [new ProviderSource(providers, notes), new SettingSource(settings, notes)],
    () => 'pc',
    () => clock++
  )
  return { providers, settings, records, engine, gone }
}

describe('household providers and settings', () => {
  it('computes the values shared with the Android app', () => {
    const now = build()
    if (process.env['HOUSEHOLD_VECTORS'] === 'write') {
      writeFileSync(FILE, JSON.stringify(now, null, 2) + '\n')
    }
    expect(now).toEqual(JSON.parse(readFileSync(FILE, 'utf8')) as Vectors)
  })

  it('gives one provider one identity, whatever the way its address is written', () => {
    const base = identityOf('http://panel.example:8080', 'user')
    expect(base).toMatch(/^[0-9a-f]{24}$/)
    expect(identityOf('http://PANEL.Example:8080/', ' user ')).toBe(base)
    expect(identityOf(' http://panel.example:8080/some/path ', 'user')).toBe(base)
    expect(
      identityOf('http://panel.example:8080', 'User'),
      'the user name keeps its case'
    ).not.toBe(base)
    expect(identityOf('https://panel.example:8080', 'user')).not.toBe(base)
    expect(identityOf('http://panel.example:80', 'user')).toBe(
      identityOf('http://panel.example', 'user')
    )
    expect(identityOf('https://panel.example:443', 'user')).toBe(
      identityOf('https://panel.example', 'user')
    )
    expect(identityOf('http://my_panel.example', 'user'), 'not an address the PC sends').toBeNull()
    expect(identityOf('http://panel.example:0', 'user'), 'port 0 is no port').toBe(
      identityOf('http://panel.example', 'user')
    )
    expect(identityOf('http://panel.example:123456', 'user'), 'no such port').toBeNull()
  })

  it('sends one of two connections holding the same account: the first', () => {
    const twice: LocalAccount[] = [
      { identity: ID, ...home, name: 'Salon', held: true },
      { identity: ID, ...home, name: 'Chambre', held: true }
    ]
    const source = new ProviderSource({
      list: () => twice,
      save: () => true,
      remove: () => undefined
    })
    expect(source.snapshot().size).toBe(1)
    expect(decodeAccount(source.snapshot().get(ID)!.value).name).toBe('Salon')
  })

  it('reads the parts of an address, or refuses it', () => {
    expect(parseAddress('https://Panel.example:8443/x')).toEqual({
      scheme: 'https',
      host: 'Panel.example',
      port: 8443
    })
    for (const [url, sent] of ADDRESSES) expect(parseAddress(url) !== null, url).toBe(sent)
  })

  it('writes a provider as Android does, and reads it back', () => {
    expect(encodeAccount(home)).toBe(
      '{"name":"Maison","baseUrl":"http://panel.example:8080","username":"user","password":"p4ss"}'
    )
    // Whatever the order the fields were given in.
    const shuffled = { password: 'p4ss', username: 'user', baseUrl: home.baseUrl, name: 'Maison' }
    expect(encodeAccount(shuffled)).toBe(encodeAccount(home))
    for (const a of ACCOUNTS) expect(decodeAccount(encodeAccount(a))).toEqual(a)
    // Android may add fields one day: read, and not kept.
    expect(decodeAccount('{"name":"n","baseUrl":"b","username":"u","password":"p","x":1}')).toEqual(
      { name: 'n', baseUrl: 'b', username: 'u', password: 'p' }
    )
    for (const bad of ['', '{"name":', 'null', '[]', '"x"', '{"name":"n"}', '{"name":1}'])
      expect(() => decodeAccount(bad), bad).toThrow(UnreadableValue)
  })

  it('sends only the accounts every Android version keeps as they are', () => {
    expect(sendable(home)).toBe(true)
    const not: Partial<Account>[] = [
      { name: '' },
      { name: ' Maison' },
      // Kotlin's `trim` takes these off, JavaScript's doesn't.
      { name: 'Maison\u001f' },
      { name: '\u001cMaison' },
      { username: '' },
      { username: 'user ' },
      { username: 'user\u001d' },
      { username: '\u001euser' },
      { password: '' },
      { baseUrl: 'http://panel.example:8080/' },
      { baseUrl: ' http://panel.example:8080' },
      { baseUrl: 'HTTP://panel.example:8080' },
      { baseUrl: 'http://my_panel.example' },
      { password: 'half \uD83D pair' }
    ]
    for (const change of not)
      expect(sendable({ ...home, ...change }), JSON.stringify(change)).toBe(false)

    const { providers, records, engine } = device()
    providers.accounts.set(ID, home)
    providers.accounts.set(ID2, { ...home, baseUrl: 'http://my_panel.example' })
    providers.accounts.set('not-an-identity', home)
    return engine.scan().then(() => {
      expect(records.all(SyncTypes.PROVIDER).map((r) => r.key)).toEqual([ID])
      expect(records.get(SyncTypes.PROVIDER, ID)?.value).toBe(encodeAccount(home))
    })
  })

  it('keeps a provider received, sends nothing back about it, and removes it when told', async () => {
    const { providers, records, engine } = device()
    await engine.merge([rec(SyncTypes.PROVIDER, ID, encodeAccount(home))])
    expect(providers.accounts.get(ID)).toEqual(home)
    expect(await engine.scan(), 'applied: not a change of its own').toBe(false)
    // Changed elsewhere, then removed elsewhere.
    await engine.merge([
      rec(SyncTypes.PROVIDER, ID, encodeAccount({ ...home, password: 'new' }), 60)
    ])
    expect(providers.accounts.get(ID)?.password).toBe('new')
    await engine.merge([rec(SyncTypes.PROVIDER, ID, null, 70)])
    expect(providers.accounts.size).toBe(0)
    expect(await engine.scan()).toBe(false)
    expect(records.get(SyncTypes.PROVIDER, ID)).toMatchObject({ value: null, origin: 'box' })
  })

  it('never answers "applied" for a provider it would not send back: it waits', async () => {
    const { providers, records, engine } = device()
    const cases: [string, Account][] = [
      [ID, { ...home, baseUrl: 'http://my_panel.example' }],
      [ID2, { ...home, password: '' }]
    ]
    await engine.merge(cases.map(([id, a]) => rec(SyncTypes.PROVIDER, id, encodeAccount(a))))
    expect(providers.accounts.size).toBe(0)
    for (const [id] of cases) expect(records.get(SyncTypes.PROVIDER, id)?.pending).toBe(true)
    expect(await engine.scan(), 'and is never sent back as removed').toBe(false)
    expect(engine.since(0).records.every((r) => r.value !== null && r.origin === 'box')).toBe(true)

    // No keychain: the same.
    const other = device()
    other.providers.keychain = false
    await other.engine.merge([rec(SyncTypes.PROVIDER, ID, encodeAccount(home))])
    expect(other.records.get(SyncTypes.PROVIDER, ID)?.pending).toBe(true)
    expect(await other.engine.scan()).toBe(false)
  })

  it('stores a provider in the form it sends, so the text never goes back and forth', async () => {
    const { providers, records, engine } = device()
    const loose = {
      name: ' Maison ',
      baseUrl: ' http://panel.example:8080// ',
      username: ' user ',
      password: ' p '
    }
    await engine.merge([rec(SyncTypes.PROVIDER, ID, encodeAccount(loose))])
    expect(providers.accounts.get(ID)).toEqual({
      name: 'Maison',
      baseUrl: 'http://panel.example:8080',
      username: 'user',
      password: ' p '
    })
    // Its own, tidier text is one change, sent once.
    expect(await engine.scan()).toBe(true)
    expect(await engine.scan()).toBe(false)
    expect(records.get(SyncTypes.PROVIDER, ID)?.origin).toBe('pc')

    // `Http://` as an older Android sent it: taken in, the scheme in lower case.
    const capital = device()
    await capital.engine.merge([
      rec(SyncTypes.PROVIDER, ID, encodeAccount({ ...home, baseUrl: 'HTTPS://Panel.example' }))
    ])
    expect(capital.providers.accounts.get(ID)?.baseUrl).toBe('https://Panel.example')
    expect(capital.records.get(SyncTypes.PROVIDER, ID)?.pending).toBeFalsy()
  })

  it('drops a provider record that can never be read, and one under a key that is no identity', async () => {
    const { providers, records, engine } = device()
    await engine.merge([
      rec(SyncTypes.PROVIDER, ID, '{"name":'),
      rec(SyncTypes.PROVIDER, 'some key', encodeAccount(home)),
      rec(SyncTypes.PROVIDER, 'another key', null)
    ])
    expect(providers.accounts.size).toBe(0)
    expect(records.all(SyncTypes.PROVIDER)).toEqual([])
  })

  it('sends no removal while a password cannot be read', async () => {
    const { providers, records, engine } = device()
    providers.accounts.set(ID, home)
    await engine.scan()
    providers.unreadable = true
    expect(await engine.scan()).toBe(false)
    expect(records.get(SyncTypes.PROVIDER, ID)?.value).toBe(encodeAccount(home))
    providers.unreadable = false
    expect(await engine.scan()).toBe(false)
  })

  it('still looks at the other kinds while one cannot be read', async () => {
    const { providers, settings, records, engine } = device()
    providers.accounts.set(ID, home)
    await engine.scan()
    providers.unreadable = true
    settings.key = 'abc123'
    expect(await engine.scan()).toBe(true)
    expect(records.get(SyncTypes.SETTING, 'tmdbKey')?.value).toBe('abc123')
    expect(records.get(SyncTypes.PROVIDER, ID)?.value).toBe(encodeAccount(home))
  })

  it('never turns a change of address into a removal: it says nothing until corrected', async () => {
    const { providers, records, engine } = device()
    providers.accounts.set(ID, home)
    providers.accounts.set(ID2, {
      ...home,
      name: 'Jamais partagé',
      baseUrl: 'http://my_panel.example'
    })
    await engine.scan()
    expect(records.get(SyncTypes.PROVIDER, ID2), 'never fit to send: left out').toBeNull()

    // The household has it; its address is then changed here to one Android refuses.
    providers.accounts.set(ID, { ...home, baseUrl: 'http://my_panel.example' })
    expect(await engine.scan()).toBe(false)
    expect(records.get(SyncTypes.PROVIDER, ID)?.value, 'no removal').toBe(encodeAccount(home))

    // Nothing else about the providers leaves meanwhile (it would be a partial picture).
    const other = '9'.repeat(24)
    providers.accounts.set(other, { ...home, name: 'Autre', username: 'bob' })
    expect(await engine.scan()).toBe(false)

    const fixed = { ...home, baseUrl: 'http://panel2.example' }
    providers.accounts.set(ID, fixed)
    expect(await engine.scan()).toBe(true)
    expect(records.get(SyncTypes.PROVIDER, ID)?.value).toBe(encodeAccount(fixed))
    expect(records.get(SyncTypes.PROVIDER, other)?.value).toContain('"Autre"')
  })

  it('still sends as removed the provider the person really removed', async () => {
    const { providers, records, engine, gone } = device()
    providers.accounts.set(ID, home)
    await engine.scan()
    providers.accounts.delete(ID)
    gone.add(ID)
    expect(await engine.scan()).toBe(true)
    expect(records.get(SyncTypes.PROVIDER, ID)?.value).toBeNull()
    expect(engine.withheld(SyncTypes.PROVIDER)).toBe(false)
  })

  it('sends no removal for a provider that is merely no longer found, and nothing else of the kind', async () => {
    const { providers, records, engine, gone } = device()
    providers.accounts.set(ID, home)
    providers.accounts.set(ID2, { ...home, name: 'Autre', username: 'bob' })
    await engine.scan()
    // The file was deleted, emptied or restored in part: no gesture of the app did this.
    providers.accounts.clear()
    const other = 'ffffffffffffffffffffffff'
    providers.accounts.set(other, { ...home, name: 'Ancien', username: 'old' })
    expect(await engine.scan()).toBe(false)
    expect(engine.withheld(SyncTypes.PROVIDER)).toBe(true)
    expect(records.get(SyncTypes.PROVIDER, ID)?.value).toBe(encodeAccount(home))
    expect(records.get(SyncTypes.PROVIDER, ID2)?.value).not.toBeNull()
    expect(records.get(SyncTypes.PROVIDER, other), 'nothing announced either').toBeNull()
    // One of the two was removed by the person, the other is still unexplained: still nothing.
    gone.add(ID)
    expect(await engine.scan()).toBe(false)
    expect(records.get(SyncTypes.PROVIDER, ID)?.value).not.toBeNull()
    // Back as it was: everything is told again, the removal included.
    providers.accounts.set(ID2, { ...home, name: 'Autre', username: 'bob' })
    expect(await engine.scan()).toBe(true)
    expect(engine.withheld(SyncTypes.PROVIDER)).toBe(false)
    expect(records.get(SyncTypes.PROVIDER, ID)?.value).toBeNull()
    expect(records.get(SyncTypes.PROVIDER, other)?.value).not.toBeNull()
  })

  it('says, of a kind it could not read, that nothing was said of it', async () => {
    const { providers, engine } = device()
    providers.accounts.set(ID, home)
    await engine.scan()
    expect(engine.withheld(SyncTypes.PROVIDER)).toBe(false)
    providers.unreadable = true
    expect(await engine.scan()).toBe(false)
    expect(engine.withheld(SyncTypes.PROVIDER), 'the card and the films go by it').toBe(true)
    expect(engine.withheld(SyncTypes.SETTING)).toBe(false)
    providers.unreadable = false
    await engine.scan()
    expect(engine.withheld(SyncTypes.PROVIDER)).toBe(false)
  })

  it('is not kept silent by a record that waits, nor by a removal it already holds', async () => {
    const { providers, records, engine, gone } = device()
    providers.accounts.set(ID, home)
    await engine.scan()
    // Received, in a form this PC can't keep: it waits, and was never here to be missed.
    const waiting = 'c'.repeat(24)
    await engine.merge([
      rec(
        SyncTypes.PROVIDER,
        waiting,
        encodeAccount({ ...home, name: 'Ailleurs', baseUrl: 'http://my_panel.example' })
      )
    ])
    expect(records.get(SyncTypes.PROVIDER, waiting)?.pending).toBe(true)
    // Removed here by the person, told; then the note is gone (its file was deleted).
    providers.accounts.set(ID2, { ...home, name: 'Autre', username: 'bob' })
    await engine.scan()
    providers.accounts.delete(ID2)
    gone.add(ID2)
    await engine.scan()
    expect(records.get(SyncTypes.PROVIDER, ID2)?.value).toBeNull()
    gone.clear()
    // Neither is something missing: the PC still tells what changes.
    const renamed = { ...home, name: 'Salon bis' }
    providers.accounts.set(ID, renamed)
    expect(await engine.scan()).toBe(true)
    expect(engine.withheld(SyncTypes.PROVIDER)).toBe(false)
    expect(records.get(SyncTypes.PROVIDER, ID)?.value).toBe(encodeAccount(renamed))
  })

  it('forgets that a provider was removed once it is here again', async () => {
    const { providers, records, engine, gone } = device()
    providers.accounts.set(ID, home)
    await engine.scan()
    providers.accounts.delete(ID)
    gone.add(ID)
    await engine.scan()
    // Set up again, told again; then lost with no gesture: the old note must not count.
    providers.accounts.set(ID, home)
    await engine.scan()
    expect(gone.has(ID)).toBe(false)
    providers.accounts.delete(ID)
    expect(await engine.scan()).toBe(false)
    expect(records.get(SyncTypes.PROVIDER, ID)?.value).toBe(encodeAccount(home))
  })

  it('still takes what the household sends while it says nothing of its own providers', async () => {
    const { providers, records, engine } = device()
    providers.accounts.set(ID, home)
    await engine.scan()
    providers.accounts.clear()
    await engine.scan()
    const changed = { ...home, password: 'new' }
    await engine.merge([rec(SyncTypes.PROVIDER, ID, encodeAccount(changed), 9_000_000_000_000)])
    expect(providers.accounts.get(ID)).toEqual(changed)
    expect(await engine.scan()).toBe(false)
    expect(engine.withheld(SyncTypes.PROVIDER)).toBe(false)
    expect(records.get(SyncTypes.PROVIDER, ID)?.value).toBe(encodeAccount(changed))
  })

  it('sends no removal of the TMDB key or of the main provider that no gesture made', async () => {
    const { settings, records, engine, gone } = device()
    settings.key = 'k3y'
    settings.chosen = ID
    await engine.scan()
    // The key file was deleted by hand.
    settings.key = null
    expect(await engine.scan()).toBe(false)
    expect(engine.withheld(SyncTypes.SETTING)).toBe(true)
    expect(records.get(SyncTypes.SETTING, 'tmdbKey')?.value).toBe('k3y')
    // Nothing else of the settings is said meanwhile.
    settings.chosen = ID2
    expect(await engine.scan()).toBe(false)
    expect(records.get(SyncTypes.SETTING, 'main')?.value).toBe(ID)
    // The person clears the key in the app: the removal and the new choice both go.
    gone.add('tmdbKey')
    expect(await engine.scan()).toBe(true)
    expect(records.get(SyncTypes.SETTING, 'tmdbKey')?.value).toBeNull()
    expect(records.get(SyncTypes.SETTING, 'main')?.value).toBe(ID2)
  })

  it('shares the TMDB key and the main provider, and nothing else of the settings', async () => {
    const { settings, records, engine } = device()
    expect(await engine.scan(), 'nothing set: nothing sent').toBe(false)
    settings.key = 'k3y'
    settings.chosen = ID
    await engine.scan()
    expect(
      records
        .all(SyncTypes.SETTING)
        .map((r) => `${r.key}=${r.value}`)
        .sort()
    ).toEqual([`main=${ID}`, 'tmdbKey=k3y'])
    // A key that would not come back as written isn't sent, and is no removal either.
    settings.key = ' k3y '
    settings.chosen = 'not an identity'
    expect(await engine.scan()).toBe(false)
    expect(
      records
        .all(SyncTypes.SETTING)
        .map((r) => r.value)
        .sort()
    ).toEqual([ID, 'k3y'].sort())
  })

  it('takes the TMDB key and the main provider from the household', async () => {
    const { settings, records, engine } = device()
    settings.known.add(ID)
    await engine.merge([
      rec(SyncTypes.SETTING, 'tmdbKey', ' k3y '),
      rec(SyncTypes.SETTING, 'main', ID)
    ])
    expect(settings.key).toBe('k3y')
    expect(settings.chosen).toBe(ID)
    await engine.merge([
      rec(SyncTypes.SETTING, 'tmdbKey', null, 60),
      rec(SyncTypes.SETTING, 'main', null, 60)
    ])
    expect(settings.key).toBeNull()
    expect(settings.chosen).toBeNull()
    expect(records.all(SyncTypes.SETTING).every((r) => !r.pending)).toBe(true)
  })

  it('leaves waiting, and never sends back as removed, the settings it cannot keep', async () => {
    const { settings, records, engine } = device()
    settings.keychain = false
    await engine.merge([
      rec(SyncTypes.SETTING, 'frenchOnly', '1'),
      rec(SyncTypes.SETTING, 'someFutureSetting', 'on'),
      rec(SyncTypes.SETTING, 'main', ID),
      rec(SyncTypes.SETTING, 'tmdbKey', 'k3y'),
      rec(SyncTypes.SETTING, 'tmdbKey2', '')
    ])
    expect(settings.key).toBeNull()
    expect(settings.chosen).toBeNull()
    expect(records.all(SyncTypes.SETTING).map((r) => r.pending)).toEqual([
      true,
      true,
      true,
      true,
      true
    ])
    expect(await engine.scan()).toBe(false)
    expect(engine.since(0).records.every((r) => r.value !== null && r.origin === 'box')).toBe(true)

    // The main provider arrives: what waited for it is applied.
    settings.known.add(ID)
    await engine.retryPending()
    expect(settings.chosen).toBe(ID)
    expect(await engine.scan()).toBe(false)
  })

  it('refuses an empty TMDB key and a main provider that is no identity', async () => {
    const { settings, records, engine } = device()
    settings.key = 'mine'
    await engine.scan()
    await engine.merge([
      rec(SyncTypes.SETTING, 'tmdbKey', '   ', 9_000_000_000_000),
      rec(SyncTypes.SETTING, 'main', 'DROP', 9_000_000_000_000)
    ])
    expect(settings.key, 'kept').toBe('mine')
    expect(records.get(SyncTypes.SETTING, 'main'), 'unreadable: not held').toBeNull()
  })
})
