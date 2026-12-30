/**
 * « Appareils de la maison » — the providers and the household settings, as records.
 * The counterpart of `ProviderSource` and `SettingSource` in the Android app's
 * `SyncSources.kt`, and of `identityOf` in its `ProviderStore.kt`.
 *
 * What this PC sends is held to what every published Android version keeps. An Android
 * device that is given a provider address it refuses, or a setting it has no name for,
 * notes it as applied without keeping it, and at its next scan sends it back as removed —
 * for the whole household. So:
 *  - a provider is sent only when [sendable] says Android will keep it, in the very text
 *    Android writes back (same fields, same order, already trimmed);
 *  - of the settings, only `tmdbKey` and `main` are sent, never another key.
 * The same holds the other way: what this PC can't keep it leaves waiting (false), it
 * never answers "applied" for it.
 */

import { createHash } from 'node:crypto'
import { UnreadableValue, type LocalValue, type SyncSource } from './engine'
import { SyncTypes } from './records'

/** A provider as it travels; the record's key is its identity. */
export interface Account {
  name: string
  baseUrl: string
  username: string
  password: string
}

/** A provider set up on this PC, with the identity the household knows it by. */
export interface LocalAccount extends Account {
  identity: string
  /** It was already found fit to send, under this identity: the household may have it. */
  held: boolean
}

/** No half of a surrogate pair on its own: such text isn't written the same way by both apps. */
function wellFormed(s: string): boolean {
  return !/[\uD800-\uDFFF]/.test(s.replace(/[\uD800-\uDBFF][\uDC00-\uDFFF]/g, ''))
}

const LABEL = '[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?'
// The last label starts with a letter (as `java.net.URI` wants of a host name).
const HOSTNAME = new RegExp(`^(?:${LABEL}\\.)*[A-Za-z](?:[A-Za-z0-9-]*[A-Za-z0-9])?\\.?$`)
const IPV4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/
const ADDRESS =
  /^(https?):\/\/(?:[A-Za-z0-9._~!$&'()*+,;=:-]*@)?([^/?#:@]+)(?::(\d{0,5}))?([/?][A-Za-z0-9._~!$&'()*+,;=:@/?%-]*)?$/

/**
 * The parts of a provider address the Android app reads the same way (its check is
 * `ProviderSource.validUrl`: http or https in lower case, and a host `java.net.URI` can
 * read). Stricter than Android on purpose — plain ASCII, a host name or an IPv4 address —
 * so that nothing passes here that Android would refuse. null: not sent.
 */
export function parseAddress(
  baseUrl: string
): { scheme: string; host: string; port: number | null } | null {
  const m = ADDRESS.exec(baseUrl)
  if (!m) return null
  const [, scheme, host, port, rest] = m
  if (rest && /%(?![0-9A-Fa-f]{2})/.test(rest)) return null
  const ip = IPV4.exec(host!)
  if (ip ? ip.slice(1).some((n) => Number(n) > 255) : !HOSTNAME.test(host!)) return null
  return { scheme: scheme!, host: host!, port: port ? Number(port) : null }
}

/**
 * The identity of a provider, the same on every device: the first 12 bytes, in hex, of
 * sha256("scheme://host[:port]|username") — host in lower case, the scheme's own port left
 * out, the user name trimmed. null when the address isn't one this PC sends.
 */
export function identityOf(baseUrl: string, username: string): string | null {
  const a = parseAddress(baseUrl.trim())
  if (!a) return null
  const usual = a.scheme === 'http' ? 80 : 443
  const port = a.port !== null && a.port > 0 && a.port !== usual ? `:${a.port}` : ''
  const key = `${a.scheme}://${a.host.toLowerCase()}${port}|${username.trim()}`
  return createHash('sha256').update(key, 'utf8').digest().subarray(0, 12).toString('hex')
}

/**
 * Kotlin's `trim` also takes off the four separators U+001C to U+001F, which JavaScript's
 * leaves: a name or a user name starting or ending with one would come back shorter from
 * Android (and a user name gives the identity).
 */
function kotlinTrims(s: string): boolean {
  const separator = (code: number): boolean => code >= 0x1c && code <= 0x1f
  return separator(s.charCodeAt(0)) || separator(s.charCodeAt(s.length - 1))
}

/** The address as both apps store it: trimmed, no slash at the end. */
export function normalizeBaseUrl(url: string): string {
  return url.trim().replace(/\/+$/, '')
}

/**
 * True when every published Android version keeps this account exactly as written: each
 * field already in the form Android stores (so it writes the same text back), nothing
 * empty, and an address it accepts.
 */
export function sendable(a: Account): boolean {
  return (
    a.name.length > 0 &&
    a.name === a.name.trim() &&
    !kotlinTrims(a.name) &&
    a.username.length > 0 &&
    a.username === a.username.trim() &&
    !kotlinTrims(a.username) &&
    a.password.length > 0 &&
    a.baseUrl === normalizeBaseUrl(a.baseUrl) &&
    parseAddress(a.baseUrl) !== null &&
    // A lone surrogate is not written the same way by both.
    [a.name, a.baseUrl, a.username, a.password].every(wellFormed)
  )
}

/** The value of a provider record: Android's field order, nothing else. */
export function encodeAccount(a: Account): string {
  return JSON.stringify({
    name: a.name,
    baseUrl: a.baseUrl,
    username: a.username,
    password: a.password
  })
}

/** Throws [UnreadableValue] for what can never be a provider. */
export function decodeAccount(value: string): Account {
  let v: unknown
  try {
    v = JSON.parse(value)
  } catch {
    throw new UnreadableValue('provider')
  }
  const o = v as Partial<Record<keyof Account, unknown>> | null
  if (
    typeof o !== 'object' ||
    o === null ||
    typeof o.name !== 'string' ||
    typeof o.baseUrl !== 'string' ||
    typeof o.username !== 'string' ||
    typeof o.password !== 'string'
  )
    throw new UnreadableValue('provider')
  return { name: o.name, baseUrl: o.baseUrl, username: o.username, password: o.password }
}

const IDENTITY = /^[0-9a-f]{24}$/

export interface ProviderStore {
  /**
   * The providers set up here. Throws when one can't be read just now (its password won't
   * open): a provider left out would be taken for one the person removed.
   */
  list(): LocalAccount[]
  /** False when it can't be kept here (no keychain). */
  save(identity: string, account: Account): boolean
  remove(identity: string): void
}

/**
 * What the person removed here by a gesture of the app (deleting a connection, clearing an
 * account or the TMDB key). Only that leaves as removed: see `SyncSource.removed`.
 */
export interface RemovalNotes {
  /** True when a gesture removed `key` here after `since` (the date of the record held). */
  removed(key: string, since: number): boolean
  /** These are here (again): a note about one of them has done its work. */
  present(keys: Iterable<string>): void
}

const NO_NOTES: RemovalNotes = { removed: () => false, present: () => undefined }

/**
 * The providers, password included (the link between devices is encrypted; each device
 * seals it with its own keychain). Removing one on a device removes it on all.
 */
export class ProviderSource implements SyncSource {
  readonly type = SyncTypes.PROVIDER

  constructor(
    private readonly store: ProviderStore,
    /** Without notes nothing ever leaves as removed. */
    private readonly notes: RemovalNotes = NO_NOTES
  ) {}

  /** A provider no longer found here is removed for the household only if a gesture said so. */
  removed(key: string, since: number): boolean {
    return this.notes.removed(key, since)
  }

  snapshot(): Map<string, LocalValue> {
    const out = this.read()
    this.notes.present(out.keys())
    return out
  }

  private read(): Map<string, LocalValue> {
    const out = new Map<string, LocalValue>()
    for (const a of this.store.list()) {
      if (!IDENTITY.test(a.identity)) continue
      if (!sendable(a)) {
        // Changed here into a form that can't be sent: leaving it out would tell every
        // device the person removed it, and Android removes with a provider what was being
        // watched on it, « Ma liste », the favourite channels and the reminders. Nothing is
        // said until it is corrected; the settings screen tells the person.
        if (a.held) throw new Error('A provider the household has can no longer be sent')
        continue
      }
      if (!out.has(a.identity)) out.set(a.identity, { value: encodeAccount(a) })
    }
    return out
  }

  apply(key: string, value: string | null): boolean {
    if (!IDENTITY.test(key)) throw new UnreadableValue('provider')
    if (value === null) {
      this.store.remove(key)
      return true
    }
    const received = decodeAccount(value)
    const account: Account = {
      name: received.name.trim(),
      // `Http://` from an older Android: the scheme in lower case, as Android now stores it.
      baseUrl: normalizeBaseUrl(received.baseUrl).replace(/^https?:\/\//i, (s) => s.toLowerCase()),
      username: received.username.trim(),
      password: received.password
    }
    // Kept only if this PC would send it back as it is; otherwise it waits (see the head
    // of this file), and so does what refers to it.
    if (!sendable(account)) return false
    return this.store.save(key, account)
  }
}

export interface SettingStore {
  tmdbKey(): string | null
  /** null: cleared. False when it can't be kept here (no keychain). */
  setTmdbKey(key: string | null): boolean
  /** The identity of the provider the person chose as the main one; null: none chosen. */
  main(): string | null
  /** False when that provider isn't set up here. */
  setMain(identity: string | null): boolean
}

/**
 * Household settings, absent when left at their default: `tmdbKey`, and `main` (the
 * identity of the main provider, when the person chose one). Android's `frenchOnly` has no
 * counterpart on the PC: it is left waiting, and never sent from here.
 */
export class SettingSource implements SyncSource {
  readonly type = SyncTypes.SETTING

  constructor(
    private readonly store: SettingStore,
    /** Without notes nothing ever leaves as removed. */
    private readonly notes: RemovalNotes = NO_NOTES
  ) {}

  /** A setting no longer found here is removed for the household only if a gesture said so. */
  removed(key: string, since: number): boolean {
    return this.notes.removed(key, since)
  }

  snapshot(): Map<string, LocalValue> {
    const out = this.read()
    this.notes.present(out.keys())
    return out
  }

  private read(): Map<string, LocalValue> {
    const out = new Map<string, LocalValue>()
    const key = this.store.tmdbKey()
    if (key && key === key.trim() && wellFormed(key)) out.set('tmdbKey', { value: key })
    const main = this.store.main()
    if (main && IDENTITY.test(main)) out.set('main', { value: main })
    return out
  }

  apply(key: string, value: string | null): boolean {
    switch (key) {
      case 'tmdbKey': {
        if (value === null) return this.store.setTmdbKey(null)
        const k = value.trim()
        return k.length > 0 && wellFormed(k) && this.store.setTmdbKey(k)
      }
      case 'main':
        if (value !== null && !IDENTITY.test(value)) throw new UnreadableValue('setting')
        return this.store.setMain(value)
      default:
        // Not a setting of this app (or not yet): never "applied".
        return false
    }
  }
}
