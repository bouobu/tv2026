/**
 * Encrypted multi-connection IPTV profile storage (`1 Master + 0..N Children`).
 *
 * Security rules (identical to credentials.ts & m3uConfig.ts):
 *  - Xtream passwords, remote M3U URLs, and XMLTV EPG URLs are encrypted via
 *    Electron `safeStorage` and stored as opaque base64 blobs in
 *    `userData/connections.json` (mode 0o600). They NEVER touch SQLite or logs.
 *  - Only non-secret `IptvConnectionProfile` views ever cross IPC or HTTP.
 *  - Transparent migration: if `connections.json` does not yet exist, existing
 *    `credentials.json` + `m3u.json` + `settings.sourceType` are imported once
 *    as the Master connection (`id: 'default'`).
 */

import { randomBytes } from 'node:crypto'
import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { app, safeStorage } from 'electron'
import type {
  IptvConnectionProfile,
  M3uConfigInput,
  M3uInputKind,
  M3uStatus,
  SaveConnectionInput,
  SourceScope,
  SourceType,
  XtreamCredentials
} from '@shared/index'
import { DEFAULT_SOURCE_ID } from '@shared/index'
import { identityOf, sendable, type Account, type LocalAccount } from '../household/accounts'
import { SyncTypes } from '../household/records'
import { connectionLockPool } from '../lock/ConnectionLock'
import { maskUrlForDisplay } from '../m3u/maskUrl'
import { settingsRepo } from '../store'
import { noteRemoved } from './householdRemovals'
import type { M3uConfig } from './m3uConfig'

interface StoredXtream {
  baseUrl: string
  username: string
  /** base64 safeStorage-encrypted password buffer. */
  passwordEnc: string
}

interface StoredM3u {
  inputKind: M3uInputKind
  locationEnc?: string
  locationPlain?: string
  displayLocation: string
  epgUrlEnc?: string | null
  displayEpgUrl?: string | null
}

interface StoredConnection {
  id: string
  name: string
  isMaster: boolean
  sourceType: SourceType
  xtream: StoredXtream | null
  m3u: StoredM3u | null
  /** Auto-detected from Xtream `user_info.max_connections` (clamped >= 1). */
  maxConnections: number
  /** Optional manual override (null = follow auto-detected). */
  maxConnectionsOverride: number | null
  /** Whether this Child participates in Mix mode (Master is always included). */
  includeInMix: boolean
  /**
   * « Appareils de la maison »: what the household knows this Xtream account by. Set the
   * first time it is listed for sync (or received), then kept when the account is edited,
   * so a provider that moves to another address stays the same provider on every device.
   */
  identity?: string
  /** On the Master: the person chose it (a first or inherited Master isn't a choice). */
  mainChosen?: boolean
  /** « Appareils de la maison »: received, and its catalogue not fetched whole yet. */
  catalogueOwed?: boolean
}

interface StoredConnectionsFile {
  version: 1
  connections: StoredConnection[]
}

const EMPTY_M3U_STATUS: M3uStatus = {
  hasConfig: false,
  inputKind: null,
  displayLocation: null,
  displayEpgUrl: null
}

function userDataDirOrNull(): string | null {
  try {
    if (typeof app?.getPath !== 'function') return null
    return app.getPath('userData')
  } catch {
    return null
  }
}

function connectionsPath(): string {
  return join(app.getPath('userData'), 'connections.json')
}

function legacyCredsPath(): string {
  return join(app.getPath('userData'), 'credentials.json')
}

function legacyM3uPath(): string {
  return join(app.getPath('userData'), 'm3u.json')
}

/** Trimmed, no slash at the end, the scheme in lower case (as the Android app stores it). */
function normalizeBaseUrl(url: string): string {
  return url
    .trim()
    .replace(/\/+$/, '')
    .replace(/^https?:\/\//i, (scheme) => scheme.toLowerCase())
}

/**
 * A connection's name, 48 characters at most: cut between two characters (never through an
 * emoji) and trimmed after the cut. A name ending in a space or in half a character is one
 * the other devices of the household don't write back the same, so it could not be sent.
 */
export function shortName(name: string): string {
  return [...name.trim()].slice(0, 48).join('').trim()
}

function clampConnections(n: number | null | undefined): number {
  if (typeof n !== 'number' || !Number.isFinite(n) || n < 1) return 1
  return Math.min(16, Math.floor(n))
}

function safeReadJson<T>(filePath: string): T | null {
  if (!existsSync(filePath)) return null
  try {
    return JSON.parse(readFileSync(filePath, 'utf-8')) as T
  } catch {
    return null
  }
}

function writeConnectionsFile(connections: StoredConnection[]): void {
  const payload: StoredConnectionsFile = { version: 1, connections }
  // Written beside, then moved: a stop in the middle leaves the old file whole. A file cut
  // short would read as "no connection", and the household would be told they were removed.
  const path = connectionsPath()
  // A file that is there and can't be read is never written over: it is kept aside, and
  // as long as it is there nothing is told to the household about the providers (see
  // `loadConnectionsForHousehold`). What is written now may hold fewer accounts than the
  // household knows of this PC, and the missing ones would be taken for removed.
  if (unreadableFile(path)) renameSync(path, damagedPath())
  const beside = `${path}.tmp`
  writeFileSync(beside, JSON.stringify(payload), { encoding: 'utf-8', mode: 0o600 })
  renameSync(beside, path)
  syncAllLockCapacities(connections)
}

function damagedPath(): string {
  return join(app.getPath('userData'), 'connections.damaged.json')
}

/** True when the file is there and doesn't hold a list of connections. */
function unreadableFile(path: string): boolean {
  if (!existsSync(path)) return false
  const file = safeReadJson<StoredConnectionsFile>(path)
  return !file || !Array.isArray(file.connections) || file.connections.length === 0
}

/**
 * True when the connections file was found damaged, now or earlier: this PC then says
 * nothing of its providers to the household, until it leaves it (`forgetDamagedConnections`).
 */
export function connectionsDamaged(): boolean {
  try {
    return existsSync(damagedPath()) || unreadableFile(connectionsPath())
  } catch {
    return false
  }
}

/**
 * On leaving the household: what the next one is told starts from what is set up here
 * now, and a first meeting only adds. The damaged file kept aside has done its work.
 */
export function forgetDamagedConnections(): void {
  rmSync(damagedPath(), { force: true })
}

/**
 * The connections, for what is told to the household: throws when the file is there and
 * can't be read. `loadConnections` starts afresh from such a file, which is right for the
 * screens and would here be read as every provider removed by the person.
 */
function loadConnectionsForHousehold(): StoredConnection[] {
  if (unreadableFile(connectionsPath())) throw new Error('The connections file cannot be read')
  // Found damaged earlier and written anew since, perhaps with fewer accounts.
  if (existsSync(damagedPath())) throw new Error('The connections file was damaged')
  return loadConnections()
}

function effectiveMax(c: StoredConnection): number {
  return clampConnections(c.maxConnectionsOverride ?? c.maxConnections)
}

function syncAllLockCapacities(connections: readonly StoredConnection[]): void {
  for (const c of connections) {
    connectionLockPool.setCapacity(c.id, effectiveMax(c))
  }
}

/**
 * DEV ONLY fallback: `.env` XTREAM_URL/USER/PASS when no stored connection is configured.
 * Mirrors `credentials.ts` so Playwright / local dev flows continue working unchanged.
 */
let devEnvCache: XtreamCredentials | null | undefined
function devEnvCredentials(): XtreamCredentials | null {
  if (devEnvCache !== undefined) return devEnvCache
  devEnvCache = null
  if (app.isPackaged || typeof app?.getAppPath !== 'function') return null
  const env: Record<string, string | undefined> = { ...process.env }
  const appPath = app.getAppPath()
  const file = [appPath, join(appPath, '..'), join(appPath, '..', '..')]
    .map((d) => join(d, '.env'))
    .find((f) => existsSync(f))
  if (file) {
    for (const line of readFileSync(file, 'utf-8').split(/\r?\n/)) {
      const m = /^\s*([A-Z_][A-Z0-9_]*)\s*=\s*(.*?)\s*$/.exec(line)
      if (m && env[m[1]!] === undefined) env[m[1]!] = m[2]!.replace(/^(['"])(.*)\1$/, '$2')
    }
  }
  const baseUrl = env['XTREAM_URL'],
    username = env['XTREAM_USER'],
    password = env['XTREAM_PASS']
  if (baseUrl && username && password) {
    devEnvCache = { baseUrl: normalizeBaseUrl(baseUrl), username: username.trim(), password }
  }
  return devEnvCache
}

/**
 * Load all stored connections, transparently migrating legacy `credentials.json`
 * and `m3u.json` into the initial `'default'` Master connection if needed.
 */
function loadConnections(): StoredConnection[] {
  const dir = userDataDirOrNull()
  if (!dir) {
    return [
      {
        id: DEFAULT_SOURCE_ID,
        name: 'Principal',
        isMaster: true,
        sourceType: 'xtream',
        xtream: null,
        m3u: null,
        maxConnections: 1,
        maxConnectionsOverride: null,
        includeInMix: true
      }
    ]
  }
  const file = safeReadJson<StoredConnectionsFile>(connectionsPath())
  if (file && Array.isArray(file.connections) && file.connections.length > 0) {
    // Ensure exactly one Master exists.
    if (!file.connections.some((c) => c.isMaster)) {
      file.connections[0]!.isMaster = true
    }
    return file.connections
  }

  // First boot after upgrade: synthesize the default Master profile from legacy files.
  const legacyXtream = safeReadJson<StoredXtream>(legacyCredsPath())
  const legacyM3u = safeReadJson<StoredM3u>(legacyM3uPath())
  let sourceType: SourceType = 'xtream'
  try {
    sourceType = settingsRepo.getSettings().sourceType
  } catch {
    // DB may not be initialized yet in early bootstrap / unit tests.
    sourceType = legacyM3u && !legacyXtream ? 'm3u' : 'xtream'
  }

  const initial: StoredConnection = {
    id: DEFAULT_SOURCE_ID,
    name: 'Principal',
    isMaster: true,
    sourceType,
    xtream: legacyXtream,
    m3u: legacyM3u,
    maxConnections: 1,
    maxConnectionsOverride: null,
    includeInMix: true
  }
  if (legacyXtream || legacyM3u) {
    try {
      writeConnectionsFile([initial])
    } catch {
      // Ignore write failure in read-only test dirs.
    }
  }
  return [initial]
}

function toM3uStatus(m: StoredM3u | null): M3uStatus {
  if (!m) return { ...EMPTY_M3U_STATUS }
  return {
    hasConfig: true,
    inputKind: m.inputKind,
    displayLocation: m.displayLocation,
    displayEpgUrl: m.displayEpgUrl ?? null
  }
}

function toPublicProfile(c: StoredConnection): IptvConnectionProfile {
  const dev = c.id === DEFAULT_SOURCE_ID && !c.xtream ? devEnvCredentials() : null
  const hasXtream = c.xtream !== null || dev !== null
  const hasM3u = c.m3u !== null
  return {
    id: c.id,
    name: c.name,
    isMaster: c.isMaster,
    sourceType: c.sourceType,
    configured: c.sourceType === 'm3u' ? hasM3u : hasXtream,
    baseUrl: c.xtream?.baseUrl ?? dev?.baseUrl ?? null,
    username: c.xtream?.username ?? dev?.username ?? null,
    m3u: toM3uStatus(c.m3u),
    maxConnections: clampConnections(c.maxConnections),
    maxConnectionsOverride: c.maxConnectionsOverride,
    includeInMix: c.isMaster ? true : c.includeInMix
  }
}

function encryptM3u(input: M3uConfigInput): StoredM3u {
  const loc = input.location.trim()
  const epg = input.epgUrl?.trim() ? input.epgUrl.trim() : null
  const needsEncryption = input.inputKind === 'url' || epg !== null
  if (needsEncryption && !safeStorage.isEncryptionAvailable()) {
    throw new Error('OS encryption (safeStorage) is not available on this system.')
  }
  const out: StoredM3u = {
    inputKind: input.inputKind,
    displayLocation: input.inputKind === 'url' ? maskUrlForDisplay(loc) : loc,
    displayEpgUrl: epg ? maskUrlForDisplay(epg) : null
  }
  if (input.inputKind === 'url') {
    out.locationEnc = safeStorage.encryptString(loc).toString('base64')
  } else {
    out.locationPlain = loc
  }
  if (epg) {
    out.epgUrlEnc = safeStorage.encryptString(epg).toString('base64')
  }
  return out
}

function decryptXtream(x: StoredXtream | null, fallbackDev: boolean): XtreamCredentials | null {
  if (!x) return fallbackDev ? devEnvCredentials() : null
  try {
    const password = safeStorage.decryptString(Buffer.from(x.passwordEnc, 'base64'))
    return { baseUrl: x.baseUrl, username: x.username, password }
  } catch {
    return null
  }
}

function decryptM3u(m: StoredM3u | null): M3uConfig | null {
  if (!m) return null
  try {
    let location: string
    if (m.inputKind === 'url') {
      if (!m.locationEnc) return null
      location = safeStorage.decryptString(Buffer.from(m.locationEnc, 'base64'))
    } else {
      if (!m.locationPlain) return null
      location = m.locationPlain
    }
    const epgUrl = m.epgUrlEnc
      ? safeStorage.decryptString(Buffer.from(m.epgUrlEnc, 'base64'))
      : null
    return { inputKind: m.inputKind, location, epgUrl }
  } catch {
    return null
  }
}

function findConnection(
  connections: StoredConnection[],
  sourceId?: string | null
): StoredConnection {
  if (sourceId && sourceId.trim()) {
    const hit = connections.find((c) => c.id === sourceId.trim())
    if (hit) return hit
  }
  return connections.find((c) => c.isMaster) ?? connections[0]!
}

/** Sync all lock pool capacities from stored profiles (called once on app startup). */
export function initConnectionLocks(): void {
  syncAllLockCapacities(loadConnections())
}

/** List all non-secret connection profiles (Master first, then Children). */
export function listConnectionProfiles(): IptvConnectionProfile[] {
  const list = loadConnections()
  const sorted = [...list].sort((a, b) => (a.isMaster === b.isMaster ? 0 : a.isMaster ? -1 : 1))
  return sorted.map(toPublicProfile)
}

/** ID of the current Master connection (always defined; defaults to `'default'`). */
export function getMasterConnectionId(): string {
  const list = loadConnections()
  return (list.find((c) => c.isMaster) ?? list[0])?.id ?? DEFAULT_SOURCE_ID
}

/** Human-readable log suffix (` [Name]`) when multiple connections exist, else empty string. */
export function getConnectionLogTag(sourceId?: string | null): string {
  const list = loadConnections()
  if (list.length <= 1) return ''
  const hit = findConnection(list, sourceId)
  return ` [${hit.name}]`
}

/**
 * Resolve a `SourceScope` (`'master' | 'mix' | specific id`) into concrete SQL `source_id`s.
 * Always returns at least 1 id (falls back to Master).
 */
export function resolveSourceIds(scope?: SourceScope | null): string[] {
  const list = loadConnections()
  const master = list.find((c) => c.isMaster) ?? list[0]
  const masterId = master?.id ?? DEFAULT_SOURCE_ID
  if (!scope || scope === 'master') return [masterId]
  if (scope === 'mix') {
    const ids = list
      .filter((c) => c.isMaster || (c.includeInMix && toPublicProfile(c).configured))
      .map((c) => c.id)
    return ids.length > 0 ? ids : [masterId]
  }
  const exact = list.find((c) => c.id === scope)
  return exact ? [exact.id] : [masterId]
}

/** Effective max simultaneous connections for `sourceId` (override ?? auto-detected, >= 1). */
export function getEffectiveMaxConnections(sourceId?: string | null): number {
  const list = loadConnections()
  const conn = findConnection(list, sourceId)
  return effectiveMax(conn)
}

/** Source protocol ('xtream' | 'm3u') for `sourceId` (defaults to Master). */
export function getSourceTypeFor(sourceId?: string | null): SourceType {
  const list = loadConnections()
  return findConnection(list, sourceId).sourceType
}

/** Decrypted Xtream credentials for `sourceId` (main-process only; NEVER send over IPC). */
export function getXtreamCredentialsFor(sourceId?: string | null): XtreamCredentials | null {
  const list = loadConnections()
  const conn = findConnection(list, sourceId)
  return decryptXtream(conn.xtream, conn.id === DEFAULT_SOURCE_ID)
}

/** Decrypted M3U config for `sourceId` (main-process only; NEVER send over IPC). */
export function getM3uConfigFor(sourceId?: string | null): M3uConfig | null {
  const list = loadConnections()
  const conn = findConnection(list, sourceId)
  return decryptM3u(conn.m3u)
}

/**
 * Create a new Child connection or update an existing Master/Child connection.
 * Returns the updated non-secret profile.
 */
export function saveConnectionProfile(input: SaveConnectionInput): IptvConnectionProfile {
  const list = loadConnections()
  const cleanName = shortName(input.name) || 'Connexion'
  const existingIdx = input.id ? list.findIndex((c) => c.id === input.id) : -1

  let target: StoredConnection
  if (existingIdx >= 0) {
    target = { ...list[existingIdx]! }
    target.name = cleanName
    target.sourceType = input.sourceType
    if (typeof input.includeInMix === 'boolean' && !target.isMaster) {
      target.includeInMix = input.includeInMix
    }
    if (input.maxConnectionsOverride !== undefined) {
      target.maxConnectionsOverride =
        input.maxConnectionsOverride === null
          ? null
          : clampConnections(input.maxConnectionsOverride)
    }
  } else {
    const id = `conn-${randomBytes(4).toString('hex')}`
    target = {
      id,
      name: cleanName,
      isMaster: false,
      sourceType: input.sourceType,
      xtream: null,
      m3u: null,
      maxConnections: 1,
      maxConnectionsOverride:
        input.maxConnectionsOverride != null
          ? clampConnections(input.maxConnectionsOverride)
          : null,
      includeInMix: input.includeInMix ?? true
    }
  }

  if (input.xtream) {
    const baseUrl = normalizeBaseUrl(input.xtream.baseUrl)
    const username = input.xtream.username.trim()
    const rawPassword = input.xtream.password
    if (rawPassword && rawPassword.length > 0) {
      if (!safeStorage.isEncryptionAvailable()) {
        throw new Error('OS encryption (safeStorage) is not available on this system.')
      }
      target.xtream = {
        baseUrl,
        username,
        passwordEnc: safeStorage.encryptString(rawPassword).toString('base64')
      }
    } else if (target.xtream) {
      target.xtream = { ...target.xtream, baseUrl, username }
    } else {
      throw new Error('Mot de passe requis pour enregistrer une connexion Xtream.')
    }
  }

  if (input.m3u) {
    target.m3u = encryptM3u(input.m3u)
  }

  const was = existingIdx >= 0 ? list[existingIdx]! : null
  if (existingIdx >= 0) {
    list[existingIdx] = target
  } else {
    list.push(target)
  }
  writeConnectionsFile(list)
  accountEdited(was, target)
  return toPublicProfile(target)
}

let edited: ((connectionId: string, before: string, after: string) => void) | null = null

/**
 * Called when the account of a connection was edited in place and is known by another
 * identity since. That only happens while its identity is not written down (the PC is in no
 * household, or the account was never fit to send): the identity is then computed from the
 * address and the user name, and correcting either gives another one. What was watched on
 * that connection is still that provider's: it follows. One listener; null removes it.
 *
 * Only when the address or the user name stayed as it was: a provider that moved, an
 * address or a name corrected. Both changed at once is another provider typed over the old
 * one, and what was watched on the old one must not be told under the new. Nor is it called
 * when an account is cleared and another typed.
 */
export function onAccountEdited(
  fn: ((connectionId: string, before: string, after: string) => void) | null
): void {
  edited = fn
}

function accountEdited(was: StoredConnection | null, now: StoredConnection): void {
  if (!was?.xtream || !now.xtream) return
  const before = identityFor(was)
  const after = identityFor(now)
  if (before === null || after === null || before === after) return
  const sameProvider =
    was.xtream.baseUrl === now.xtream.baseUrl || was.xtream.username === now.xtream.username
  if (!sameProvider) return
  try {
    edited?.(now.id, before, after)
  } catch {
    // The edit is saved all the same; what was watched before stays under the old account.
  }
}

/** Promote `id` to be the single Master connection. */
export function setMasterConnection(id: string): IptvConnectionProfile[] {
  const list = loadConnections()
  const hit = list.find((c) => c.id === id)
  if (!hit) throw new Error('Connexion introuvable.')
  makeMaster(list, hit)
  writeConnectionsFile(list)
  try {
    settingsRepo.setSettings({ sourceType: hit.sourceType })
  } catch {
    // ignore if settings DB not initialized
  }
  return listConnectionProfiles()
}

/** `hit` becomes the Master, as the person's (or the household's) choice. */
function makeMaster(list: StoredConnection[], hit: StoredConnection): void {
  for (const c of list) {
    c.isMaster = c === hit
    if (c.isMaster) {
      c.includeInMix = true
      c.mainChosen = true
    } else {
      delete c.mainChosen
    }
  }
}

/** Delete a connection profile (refuses deleting the last remaining connection). */
export function deleteConnectionProfile(id: string): {
  deletedId: string
  profiles: IptvConnectionProfile[]
} {
  const list = loadConnections()
  if (list.length <= 1) {
    throw new Error('Impossible de supprimer la dernière connexion configurée.')
  }
  const idx = list.findIndex((c) => c.id === id)
  if (idx < 0) throw new Error('Connexion introuvable.')
  const wasMaster = list[idx]!.isMaster
  // The person removes this provider: noted, so that the household is told (see
  // `householdRemovals.ts`; an account merely missing from the file never is).
  const gone = list[idx]!.identity
  if (gone !== undefined) noteRemoved(SyncTypes.PROVIDER, gone)
  list.splice(idx, 1)
  if (wasMaster && list.length > 0) {
    list[0]!.isMaster = true
    list[0]!.includeInMix = true
  }
  writeConnectionsFile(list)
  return { deletedId: id, profiles: listConnectionProfiles() }
}

/**
 * Record the provider-reported `max_connections` (e.g. from Xtream auth/test)
 * and immediately resize that connection's lock in `connectionLockPool`.
 */
export function recordDetectedMaxConnections(sourceId: string, maxConns: number | null): void {
  if (typeof maxConns !== 'number' || !Number.isFinite(maxConns) || maxConns < 1) return
  const list = loadConnections()
  const hit = findConnection(list, sourceId)
  const clamped = clampConnections(maxConns)
  if (hit.maxConnections !== clamped) {
    hit.maxConnections = clamped
    writeConnectionsFile(list)
  } else {
    connectionLockPool.setCapacity(hit.id, effectiveMax(hit))
  }
}

/** Keep Master profile synchronized when legacy `credentials.setCredentials()` is called. */
export function syncMasterXtreamFromLegacy(creds: XtreamCredentials | null): void {
  const list = loadConnections()
  const master = findConnection(list, null)
  const was = { ...master }
  if (!creds) {
    master.xtream = null
    // The person disconnects this provider: noted, so that the household is told.
    if (master.identity !== undefined) noteRemoved(SyncTypes.PROVIDER, master.identity)
    // The next account typed here is another provider, not this one edited.
    delete master.identity
  } else {
    if (!safeStorage.isEncryptionAvailable()) {
      throw new Error('OS encryption (safeStorage) is not available on this system.')
    }
    master.xtream = {
      baseUrl: normalizeBaseUrl(creds.baseUrl),
      username: creds.username.trim(),
      passwordEnc: safeStorage.encryptString(creds.password).toString('base64')
    }
  }
  writeConnectionsFile(list)
  accountEdited(was, master)
}

/** Keep Master profile synchronized when legacy `m3uConfig.setM3uConfig()` is called. */
export function syncMasterM3uFromLegacy(input: M3uConfigInput | null): void {
  const list = loadConnections()
  const master = findConnection(list, null)
  master.m3u = input ? encryptM3u(input) : null
  writeConnectionsFile(list)
}

/** Keep Master profile's sourceType in sync when legacy `settings.set({ sourceType })` is called. */
export function syncMasterSourceType(sourceType: SourceType): void {
  const list = loadConnections()
  const master = findConnection(list, null)
  if (master.sourceType !== sourceType) {
    master.sourceType = sourceType
    writeConnectionsFile(list)
  }
}

/** Secret tokens across ALL connections (for log scrubbing / forbidden URL token guard). */
export function getAllForbiddenTokens(): string[] {
  const tokens: string[] = []
  for (const c of loadConnections()) {
    const x = decryptXtream(c.xtream, c.id === DEFAULT_SOURCE_ID)
    if (x) {
      if (x.username) tokens.push(x.username)
      if (x.password) tokens.push(x.password)
    }
    const m = decryptM3u(c.m3u)
    if (m && m.inputKind === 'url' && m.location) {
      try {
        const u = new URL(m.location)
        for (const v of u.searchParams.values()) {
          if (v.length >= 4) tokens.push(v)
        }
      } catch {
        // ignore invalid URL
      }
    }
  }
  return tokens
}

// ------------------------------------------------------------------------------------------
// « Appareils de la maison »: the Xtream accounts as the household's providers. Main process
// only, like the getters above: these carry passwords and never cross IPC.

/** An Xtream account set up here, with the identity the household knows it by. */
export interface HouseholdAccount extends LocalAccount {
  /** The connection id on this PC. */
  id: string
}

function identityFor(c: StoredConnection): string | null {
  if (c.identity) return c.identity
  return c.xtream ? identityOf(c.xtream.baseUrl, c.xtream.username) : null
}

function byIdentity(list: StoredConnection[], identity: string): StoredConnection | undefined {
  return list.find((c) => c.xtream !== null && identityFor(c) === identity)
}

/**
 * The stored Xtream accounts (never the `.env` development ones, never M3U sources), each
 * with its identity. The identity is written down the first time the account is found fit
 * to send, and kept from then on (`held`). Throws when the file or a password can't be
 * read: a provider left out of this list is read by the sync as one the person removed.
 */
export function listHouseholdAccounts(): HouseholdAccount[] {
  const list = loadConnectionsForHousehold()
  const out: HouseholdAccount[] = []
  let named = false
  for (const c of list) {
    if (!c.xtream) continue
    const identity = identityFor(c)
    if (!identity) continue
    let password: string
    try {
      password = safeStorage.decryptString(Buffer.from(c.xtream.passwordEnc, 'base64'))
    } catch {
      throw new Error('A provider password cannot be read')
    }
    const account: HouseholdAccount = {
      id: c.id,
      identity,
      name: c.name,
      baseUrl: c.xtream.baseUrl,
      username: c.xtream.username,
      password,
      held: c.identity !== undefined
    }
    if (!account.held && sendable(account)) {
      c.identity = identity
      named = true
    }
    out.push(account)
  }
  if (named) writeConnectionsFile(list)
  return out
}

/**
 * Connection id and identity of the accounts the household may have (their identity was
 * written down), in the order of the connections. No password is opened. Throws when the
 * file can't be read: the films and episodes of an account left out would be read by the
 * sync as removed by the person.
 */
export function householdIdentities(): [connection: string, identity: string][] {
  const out: [string, string][] = []
  for (const c of loadConnectionsForHousehold()) {
    if (c.xtream && c.identity !== undefined) out.push([c.id, c.identity])
  }
  return out
}

/**
 * The identity of the account a connection has now, written down or not: what the household
 * would know it by. A PC that is in no household yet has none written, and what it watches
 * must still say on which provider it was watched. null: no Xtream account there, or one
 * whose address gives no identity. Throws when the file can't be read.
 */
export function accountIdentity(connectionId: string): string | null {
  const c = loadConnectionsForHousehold().find((x) => x.id === connectionId)
  return c ? identityFor(c) : null
}

/**
 * Saves a provider received from the household: over the account that has this identity,
 * else in a connection that is still empty, else as a new Child. null when it can't be kept
 * (no OS encryption).
 */
export function saveHouseholdAccount(
  identity: string,
  account: Account
): { id: string; created: boolean } | null {
  if (!safeStorage.isEncryptionAvailable()) return null
  const list = loadConnectionsForHousehold()
  const xtream: StoredXtream = {
    baseUrl: normalizeBaseUrl(account.baseUrl),
    username: account.username.trim(),
    passwordEnc: safeStorage.encryptString(account.password).toString('base64')
  }
  // The name as the household has it, whole: a shortened one would be sent back as a change.
  const name = account.name.trim() || 'Connexion'
  const known = byIdentity(list, identity)
  let target = known ?? list.find((c) => c.xtream === null && c.m3u === null)
  if (target) {
    target.name = name
    target.xtream = xtream
    target.identity = identity
    if (!known) {
      target.sourceType = 'xtream'
      target.catalogueOwed = true
    }
  } else {
    target = {
      id: `conn-${randomBytes(4).toString('hex')}`,
      name,
      isMaster: false,
      sourceType: 'xtream',
      xtream,
      m3u: null,
      maxConnections: 1,
      maxConnectionsOverride: null,
      includeInMix: true,
      identity,
      catalogueOwed: true
    }
    list.push(target)
  }
  writeConnectionsFile(list)
  if (!known && target.isMaster) {
    try {
      settingsRepo.setSettings({ sourceType: 'xtream' })
    } catch {
      // ignore if settings DB not initialized
    }
  }
  return { id: target.id, created: !known }
}

/**
 * The household's accounts here whose catalogue is still to be fetched, Master first: those
 * received and not fetched whole, and those with nothing at all (`empty`) — received by a
 * version that did not fetch it. The latter are written down as owed, so that one fetched
 * in part when the app closes is finished later. Throws when the file can't be read.
 */
export function connectionsOwedCatalogue(
  empty: (connectionId: string) => boolean
): { id: string; identity: string }[] {
  const list = loadConnectionsForHousehold()
  const owed = list.filter(
    (c) =>
      c.xtream !== null &&
      c.sourceType === 'xtream' &&
      c.identity !== undefined &&
      (c.catalogueOwed || empty(c.id))
  )
  if (owed.some((c) => !c.catalogueOwed)) {
    for (const c of owed) c.catalogueOwed = true
    writeConnectionsFile(list)
  }
  return owed
    .sort((a, b) => Number(b.isMaster) - Number(a.isMaster))
    .map((c) => ({ id: c.id, identity: c.identity! }))
}

/** The catalogue of this connection was fetched whole. */
export function catalogueFetched(connectionId: string): void {
  const list = loadConnectionsForHousehold()
  const c = list.find((x) => x.id === connectionId)
  if (!c?.catalogueOwed) return
  delete c.catalogueOwed
  writeConnectionsFile(list)
}

/**
 * Removes the provider the household removed. Its connection goes, unless it is the last
 * one or also holds an M3U source: then only the Xtream account is taken out of it.
 * Returns the connection ids (their catalogue is the caller's to clear); none: not set up here.
 */
export function removeHouseholdAccount(identity: string): string[] {
  const list = loadConnectionsForHousehold()
  const removed: string[] = []
  // The same account set up twice here has one identity: both go, or the one left would be
  // sent back at the next look as a provider just added, and return on every device.
  for (let hit = byIdentity(list, identity); hit; hit = byIdentity(list, identity)) {
    removed.push(hit.id)
    if (list.length <= 1 || hit.m3u !== null) {
      hit.xtream = null
      delete hit.identity
      delete hit.catalogueOwed
      if (hit.m3u !== null) hit.sourceType = 'm3u'
    } else {
      list.splice(list.indexOf(hit), 1)
      if (hit.isMaster) {
        // As when the person deletes the Master: the first one left takes over, unchosen.
        list[0]!.isMaster = true
        list[0]!.includeInMix = true
      }
    }
  }
  if (removed.length > 0) {
    writeConnectionsFile(list)
    // As when the person deletes a connection: the Master may be another one now, or may
    // have an M3U list only, and the stored source type follows it.
    const master = list.find((c) => c.isMaster)
    try {
      if (master && master.sourceType !== settingsRepo.getSettings().sourceType) {
        settingsRepo.setSettings({ sourceType: master.sourceType })
      }
    } catch {
      // ignore if settings DB not initialized
    }
  }
  return removed
}

/**
 * On leaving a household and before entering one: a main provider chosen outside a
 * household is this PC's own business. Carried in, it would be dated "now" and replace the
 * household's choice on every device; a PC that joins takes the household's instead. The
 * Master stays the Master here.
 */
export function forgetChosenMain(): void {
  if (unreadableFile(connectionsPath()) || !existsSync(connectionsPath())) return
  const list = loadConnections()
  if (!list.some((c) => c.mainChosen)) return
  for (const c of list) delete c.mainChosen
  writeConnectionsFile(list)
}

/** True when this account is one the household is sent (the password plays no part). */
function shared(c: StoredConnection): boolean {
  return (
    c.xtream !== null &&
    identityFor(c) !== null &&
    sendable({
      name: c.name,
      baseUrl: c.xtream.baseUrl,
      username: c.xtream.username,
      // Not opened for this; an empty one can't be stored.
      password: '-'
    })
  )
}

/**
 * The names of the Xtream accounts set up here that the household is not sent, because
 * their address is one the other devices would refuse (see `sendable`). Shown to the
 * person, so that nothing is left out in silence.
 *  - `local`: never sent; the account stays on this PC only.
 *  - `blocked`: the household has it, and it was since changed here into a form that can't
 *    be sent. Nothing is said about it (a change must never travel as a removal), and
 *    nothing else about the providers leaves this PC until it is corrected.
 */
export function unsharedAccounts(): { local: string[]; blocked: string[] } {
  const out = { local: [] as string[], blocked: [] as string[] }
  for (const c of loadConnections()) {
    if (c.xtream === null || shared(c)) continue
    ;(c.identity ? out.blocked : out.local).push(c.name)
  }
  return out
}

/**
 * The identity of the Master when the person chose it and it is an Xtream account the
 * household is sent: a main provider no other device has would be a choice of nothing.
 * Throws when the file can't be read, or when that account is one the household has and
 * can't be sent as it now is: "no choice" would be told to every device.
 */
export function chosenMainIdentity(): string | null {
  const master = loadConnectionsForHousehold().find((c) => c.isMaster)
  if (!master?.mainChosen || !master.xtream) return null
  if (shared(master)) return identityFor(master)
  if (master.identity) throw new Error('The main provider can no longer be sent')
  return null
}

/**
 * The household's main provider becomes the Master here (null: none chosen any more — the
 * Master stays, as a default). False when that provider isn't set up on this PC.
 */
export function setChosenMain(identity: string | null): boolean {
  const list = loadConnectionsForHousehold()
  if (identity === null) {
    if (list.some((c) => c.mainChosen)) {
      for (const c of list) delete c.mainChosen
      writeConnectionsFile(list)
    }
    return true
  }
  const hit = byIdentity(list, identity)
  if (!hit) return false
  if (hit.isMaster && hit.mainChosen) return true
  makeMaster(list, hit)
  writeConnectionsFile(list)
  try {
    settingsRepo.setSettings({ sourceType: hit.sourceType })
  } catch {
    // ignore if settings DB not initialized
  }
  return true
}
