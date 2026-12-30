/**
 * « Appareils de la maison » — what is being watched (resume points, the "en cours" cards)
 * and the « Vu » marks, as records. The counterpart of `ProgressSource` and `WatchedSource`
 * in the Android app's `SyncSources.kt`.
 *
 * The two apps don't keep these the same way. Android has two tables: a resume point and a
 * « Vu » mark live side by side, with fields this PC has no column for (an episode's
 * subtitle, "finished", times in milliseconds). The PC has one row per film or episode,
 * which is either being watched or « Vu ». So each row also remembers, as text, the record
 * the household has for it:
 *  - `hhProgress`, with `hhProgressFp`, the position and duration the row had when that
 *    text was taken. While the row still stands there, the text is given back as it is —
 *    nothing is lost of what the PC can't show, and nothing is sent back as a change.
 *    Once the person has watched further here, a new text is written from the row.
 *  - `hhWatched`: the « Vu » mark the household has. It stays when the film is started
 *    again here (the row then reads "being watched"): watching again is not un-marking.
 *    Only removing the row (« Marquer comme non vu ») takes the mark away everywhere.
 *
 * Rules that protect what can't be recovered:
 *  - a resume point received never clears a « Vu » mark, and a mark received never moves a
 *    resume point;
 *  - a resume point removed elsewhere keeps the row when it carries a « Vu » mark;
 *  - nothing is concluded when the accounts or the table can't be read (the source throws).
 */

import { UnreadableValue, type LocalValue, type SyncSource } from './engine'
import { SyncTypes } from './records'

/** `series` is one episode, as in the PC's `watch_progress` table. */
export type MediaKind = 'movie' | 'series'

export interface MediaRow {
  /** The connection id on this PC. */
  sourceId: string
  kind: MediaKind
  /** The provider's own id of the film or episode. */
  itemId: number
  positionSecs: number
  durationSecs: number | null
  watched: boolean
  /** Epoch ms. */
  updatedAt: number
  name: string
  image: string | null
  ext: string | null
  seriesId: number | null
  hhProgress: string | null
  hhProgressFp: string | null
  hhWatched: string | null
  /**
   * The provider account the row was watched on (its household identity), or null when
   * nothing said so yet. A connection can be given another provider: its older rows are
   * that other provider's films, and are not told under the new one.
   */
  hhIdentity: string | null
}

export interface MediaStore {
  /** Every film and episode row, of every connection. Throws when it can't be read. */
  all(): MediaRow[]
  get(sourceId: string, kind: MediaKind, itemId: number): MediaRow | null
  /** Inserts or replaces the row, every field as given. */
  put(row: MediaRow): void
  remove(sourceId: string, kind: MediaKind, itemId: number): void
  /**
   * Runs `work` as one write, all of it or nothing: the first look at a long history writes
   * a text on every row. Without it each write stands alone.
   */
  batch?<T>(work: () => T): T
}

function inOne<T>(store: MediaStore, work: () => T): T {
  return store.batch ? store.batch(work) : work()
}

export interface MediaAccounts {
  /**
   * Connection id and identity of every account the household may have, in the order of
   * the connections. Throws when they can't be read: rows left out for want of an account
   * would be told to the household as removed.
   */
  identities(): [connection: string, identity: string][]
}

/** The largest id a provider's film or episode can have in the Android app. */
export const MAX_REMOTE_ID = 2 ** 40 - 1

const IDENTITY = /^[0-9a-f]{24}$/
const WHOLE = /^(0|[1-9]\d{0,15})$/

/** A lone half of a surrogate pair is not written the same way by both apps. */
export function sound(s: string): string {
  return s.replace(
    /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g,
    '\uFFFD'
  )
}

function remoteId(text: string): number | null {
  if (!WHOLE.test(text)) return null
  const n = Number(text)
  return n <= MAX_REMOTE_ID ? n : null
}

/** "M|<identity>|<id>" for a film, "E|…" for an episode: Android's `MediaKeys`. */
export function mediaKey(kind: MediaKind, identity: string, itemId: number): string {
  return `${kind === 'movie' ? 'M' : 'E'}|${identity}|${itemId}`
}

/** Throws [UnreadableValue] for what can never be a film or an episode. */
export function parseMediaKey(key: string): { kind: MediaKind; identity: string; itemId: number } {
  const parts = key.split('|')
  const kind = parts[0] === 'M' ? 'movie' : parts[0] === 'E' ? 'series' : null
  const itemId = parts.length === 3 ? remoteId(parts[2]!) : null
  if (kind === null || itemId === null || !IDENTITY.test(parts[1]!)) {
    throw new UnreadableValue('media key')
  }
  return { kind, identity: parts[1]!, itemId }
}

/** A series, "<identity>|<id>". Throws [UnreadableValue] when it can never be one. */
function parseParent(text: string): { identity: string; seriesId: number } {
  const parts = text.split('|')
  const seriesId = parts.length === 2 ? remoteId(parts[1]!) : null
  if (seriesId === null || !IDENTITY.test(parts[0]!)) throw new UnreadableValue('parent')
  return { identity: parts[0]!, seriesId }
}

/** A resume point as it travels: Android's `ProgressSource.Value`, times in ms. */
export interface ProgressValue {
  pos: number
  dur: number
  title: string
  at: number
  ext: string
  sub: string | null
  parent: string | null
  image: string | null
  fin: boolean
}

/** Android's text: this order, and what is left at its default is left out. */
export function encodeProgress(v: ProgressValue): string {
  return JSON.stringify({
    pos: v.pos,
    dur: v.dur,
    title: v.title,
    at: v.at,
    ...(v.ext !== '' ? { ext: v.ext } : {}),
    ...(v.sub !== null ? { sub: v.sub } : {}),
    ...(v.parent !== null ? { parent: v.parent } : {}),
    ...(v.image !== null ? { image: v.image } : {}),
    ...(v.fin ? { fin: true } : {})
  })
}

export function object(value: string, what: string): Record<string, unknown> {
  let v: unknown
  try {
    v = JSON.parse(value)
  } catch {
    throw new UnreadableValue(what)
  }
  if (typeof v !== 'object' || v === null || Array.isArray(v)) throw new UnreadableValue(what)
  return v as Record<string, unknown>
}

export const whole = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v)
export const optional = (v: unknown): v is string | null | undefined =>
  v === undefined || v === null || typeof v === 'string'

/** Throws [UnreadableValue] for what the Android app would not read either. */
export function decodeProgress(value: string): ProgressValue {
  const o = object(value, 'progress')
  if (
    !whole(o['pos']) ||
    !whole(o['dur']) ||
    !whole(o['at']) ||
    typeof o['title'] !== 'string' ||
    !(o['ext'] === undefined || typeof o['ext'] === 'string') ||
    !optional(o['sub']) ||
    !optional(o['parent']) ||
    !optional(o['image']) ||
    !(o['fin'] === undefined || typeof o['fin'] === 'boolean')
  ) {
    throw new UnreadableValue('progress')
  }
  return {
    pos: o['pos'],
    dur: o['dur'],
    title: o['title'],
    at: o['at'],
    ext: o['ext'] ?? '',
    sub: o['sub'] ?? null,
    parent: o['parent'] ?? null,
    image: o['image'] ?? null,
    fin: o['fin'] ?? false
  }
}

/** A « Vu » mark as it travels: Android's `WatchedSource.Value`. */
export interface WatchedValue {
  at: number
  parent: string | null
}

export function encodeWatched(v: WatchedValue): string {
  return JSON.stringify({ at: v.at, ...(v.parent !== null ? { parent: v.parent } : {}) })
}

export function decodeWatched(value: string): WatchedValue {
  const o = object(value, 'watched')
  if (!whole(o['at']) || !optional(o['parent'])) throw new UnreadableValue('watched')
  return { at: o['at'], parent: o['parent'] ?? null }
}

/** Where the row stands: what `hhProgress` was taken at. */
export function standing(row: Pick<MediaRow, 'positionSecs' | 'durationSecs'>): string {
  return `${row.positionSecs}|${row.durationSecs ?? ''}`
}

const EPISODE_NAME = /^(.+) S(\d{1,4})E(\d{1,4})$/
const EPISODE_LABEL = /^S(\d{1,4}) É(\d{1,4})(?: · |$)/
const two = (n: string): string => String(Number(n)).padStart(2, '0')

/**
 * The record for a row the person watched here. What this PC has no column for is taken
 * from the record the row had (`before`), so that it isn't lost on the other devices.
 */
function progressOf(row: MediaRow, identity: string, before: ProgressValue | null): ProgressValue {
  // An episode is named "Série S01E03" here; Android shows the series, then "S1 É3 · Titre".
  const named = row.kind === 'series' ? EPISODE_NAME.exec(row.name) : null
  return {
    pos: Math.max(0, Math.round(row.positionSecs * 1000)),
    dur: Math.max(0, Math.round((row.durationSecs ?? 0) * 1000)),
    title: before?.title ?? sound(named ? named[1]! : row.name),
    at: Math.floor(row.updatedAt),
    ext: before?.ext || sound(row.ext ?? ''),
    sub: before?.sub ?? (named ? `S${Number(named[2])} É${Number(named[3])}` : null),
    parent: before?.parent ?? (row.seriesId !== null ? `${identity}|${row.seriesId}` : null),
    image: before?.image ?? (row.image !== null ? sound(row.image) : null),
    fin: false
  }
}

function readable<T>(text: string | null, decode: (t: string) => T): T | null {
  if (text === null) return null
  try {
    return decode(text)
  } catch {
    return null
  }
}

/** The rows of the accounts the household may have, each under its key. */
class Shared {
  private readonly ofConnection = new Map<string, string>()
  private readonly ofIdentity = new Map<string, string>()
  private readonly twins = new Map<string, string>()

  constructor(accounts: MediaAccounts) {
    for (const [connection, identity] of accounts.identities()) {
      if (!IDENTITY.test(identity)) continue
      // The same account set up twice here: the first connection stands for it.
      if (this.ofIdentity.has(identity)) {
        this.twins.set(connection, identity)
        continue
      }
      this.ofIdentity.set(identity, connection)
      this.ofConnection.set(connection, identity)
    }
  }

  /**
   * The account a row is told under: the one its connection has now, unless the row was
   * watched on another (the connection was given another provider since) — then it is left
   * out, as a row of no account is.
   */
  identity(row: MediaRow): string | null {
    if (!Number.isInteger(row.itemId) || row.itemId < 0 || row.itemId > MAX_REMOTE_ID) return null
    const now = this.ofConnection.get(row.sourceId) ?? null
    return row.hhIdentity === null || row.hhIdentity === now ? now : null
  }

  connection(identity: string): string | null {
    return this.ofIdentity.get(identity) ?? null
  }

  /** The account a connection has now, as the household knows it (a second one of it too). */
  account(connection: string): string | null {
    return this.ofConnection.get(connection) ?? this.twins.get(connection) ?? null
  }
}

/**
 * Every row, each under the connection that has its account now. A connection typed again
 * (after its file was lost, or deleted then set up anew) gets another id: the rows that say
 * they were watched on its account are moved under it, or the household would read them as
 * removed and the person would no longer find them. Where the place is already taken there
 * (the same film, received or watched since), that row stands and takes from the older one
 * only what it lacks of the household's: its « Vu » mark, and its resume point when the row
 * standing is « Vu » and has none.
 */
function rowsAtHome(store: MediaStore, shared: Shared): MediaRow[] {
  const at = (r: Pick<MediaRow, 'sourceId' | 'kind' | 'itemId'>): string =>
    `${r.sourceId}/${r.kind}/${r.itemId}`
  const rows = new Map(store.all().map((r) => [at(r), r]))
  // A row may find its place still held by a row that is itself about to move (two
  // accounts typed again in the other order): the pass is done again until nothing moves,
  // or that row would be left out of this look and told as removed until the next.
  let again = true
  while (again) {
    again = false
    for (const [was, row] of [...rows]) {
      const home = row.hhIdentity === null ? null : shared.connection(row.hhIdentity)
      if (home === null || home === row.sourceId) continue
      // Its own connection still has that account (the same one set up twice): it stays.
      if (shared.account(row.sourceId) === row.hhIdentity) continue
      const moved = { ...row, sourceId: home }
      const standing_ = rows.get(at(moved))
      let kept = moved
      if (standing_ !== undefined) {
        // Another provider's film left at that place is not this one: nothing is mixed.
        if (standing_.hhIdentity !== null && standing_.hhIdentity !== row.hhIdentity) continue
        kept = { ...standing_, hhWatched: standing_.hhWatched ?? row.hhWatched }
        if (standing_.watched && standing_.hhProgress === null && row.hhProgress !== null) {
          kept = {
            ...kept,
            positionSecs: row.positionSecs,
            durationSecs: row.durationSecs,
            hhProgress: row.hhProgress,
            hhProgressFp: row.hhProgressFp
          }
        }
      }
      store.remove(row.sourceId, row.kind, row.itemId)
      store.put(kept)
      rows.delete(was)
      rows.set(at(kept), kept)
      again = true
    }
  }
  return [...rows.values()]
}

/**
 * A row told for the first time says which account it is told under from then on. One that
 * said nothing (watched before this PC kept that, or while its account couldn't be read)
 * takes the account its connection has at this look.
 */
function under(store: MediaStore, row: MediaRow, identity: string): MediaRow {
  if (row.hhIdentity !== null) return row
  const stamped = { ...row, hhIdentity: identity }
  store.put(stamped)
  return stamped
}

/** The row a record of `identity` may change: one left there by another provider is none. */
function own(row: MediaRow | null, identity: string): MediaRow | null {
  return row !== null && row.hhIdentity !== null && row.hhIdentity !== identity ? null : row
}

/**
 * The series of a record, as this PC keeps it (an id under the same account). Undefined:
 * not one this PC can keep yet (its account isn't set up here).
 */
function seriesOf(
  parent: string | null,
  identity: string,
  shared: Shared
): number | null | undefined {
  if (parent === null) return null
  const p = parseParent(parent)
  if (shared.connection(p.identity) === null || p.identity !== identity) return undefined
  return p.seriesId
}

/**
 * Resume points and "en cours" cards. One removed on a device goes on all; a film finished
 * here leaves them (it is « Vu » instead).
 */
export class ResumeSource implements SyncSource {
  readonly type = SyncTypes.PROGRESS

  constructor(
    private readonly store: MediaStore,
    private readonly accounts: MediaAccounts,
    /** Something was changed here by the household: the screens are told. */
    private readonly changed: () => void = () => undefined,
    /**
     * True while the household's record for this key came from elsewhere and still waits
     * to be taken here. The engine records nothing over such a key at a look, so the row
     * must not be marked as told.
     */
    private readonly waiting: (key: string) => boolean = () => false
  ) {}

  snapshot(): Map<string, LocalValue> {
    return inOne(this.store, () => this.read())
  }

  private read(): Map<string, LocalValue> {
    const shared = new Shared(this.accounts)
    const out = new Map<string, LocalValue>()
    for (const stored of rowsAtHome(this.store, shared)) {
      const identity = shared.identity(stored)
      if (identity === null) continue
      const row = under(this.store, stored, identity)
      const key = mediaKey(row.kind, identity, row.itemId)
      if (row.hhProgress !== null && row.hhProgressFp === standing(row)) {
        out.set(key, { value: row.hhProgress, updatedAt: row.updatedAt })
        continue
      }
      if (row.watched) {
        // Finished here since: no resume point any more. The text is let go with it, or
        // it would come back should the row ever stand at that position again.
        if (row.hhProgress !== null) {
          this.store.put({ ...row, hhProgress: null, hhProgressFp: null })
        }
        continue
      }
      const value = encodeProgress(
        progressOf(row, identity, readable(row.hhProgress, decodeProgress))
      )
      // While a record from elsewhere waits for this key, the row is not marked as told:
      // marked, it would read as standing at the household's word when that record is
      // tried, and an older position would be taken over what was watched here since.
      if (!this.waiting(key)) {
        this.store.put({ ...row, hhProgress: value, hhProgressFp: standing(row) })
      }
      out.set(key, { value, updatedAt: row.updatedAt })
    }
    return out
  }

  apply(key: string, value: string | null): boolean {
    const k = parseMediaKey(key)
    const shared = new Shared(this.accounts)
    const sourceId = shared.connection(k.identity)
    if (sourceId === null) return false
    const row = own(this.store.get(sourceId, k.kind, k.itemId), k.identity)
    if (value === null) {
      if (row === null) return true
      if (row.watched || row.hhWatched !== null) {
        // « Vu » for the household: the mark stays, only the resume point goes.
        this.store.put({
          ...row,
          positionSecs: 0,
          watched: true,
          hhProgress: null,
          hhProgressFp: null
        })
      } else {
        this.store.remove(sourceId, k.kind, k.itemId)
      }
      this.changed()
      return true
    }
    const v = decodeProgress(value)
    const seriesId = seriesOf(v.parent, k.identity, shared)
    if (seriesId === undefined) return false
    if (
      row !== null &&
      !row.watched &&
      (row.hhProgress === null || row.hhProgressFp !== standing(row)) &&
      row.updatedAt > v.at
    ) {
      // Watched further here since this record was made, and not looked at yet (during a
      // film that is once a minute): the row stays, and the next look tells its position
      // after this record. Taken, the record would put every device back.
      return true
    }
    const label = k.kind === 'series' && v.sub !== null ? EPISODE_LABEL.exec(v.sub) : null
    const next: MediaRow = {
      sourceId,
      kind: k.kind,
      itemId: k.itemId,
      positionSecs: Math.max(0, v.pos) / 1000,
      durationSecs: v.dur > 0 ? v.dur / 1000 : null,
      // Never cleared from here: « Vu » has a record of its own. A finished one the
      // household has as « Vu » is shown so, whichever of the two records came first.
      watched: (row?.watched ?? false) || (v.fin && row?.hhWatched != null),
      updatedAt: v.at,
      name: row?.name || (label ? `${v.title} S${two(label[1]!)}E${two(label[2]!)}` : v.title),
      image: v.image ?? row?.image ?? null,
      ext: v.ext || (row?.ext ?? null),
      seriesId: seriesId ?? row?.seriesId ?? null,
      hhProgress: value,
      hhProgressFp: null,
      hhWatched: row?.hhWatched ?? null,
      hhIdentity: k.identity
    }
    next.hhProgressFp = standing(next)
    this.store.put(next)
    this.changed()
    return true
  }
}

/** « Vu » marks. Un-marking on a device un-marks on all. */
export class WatchedSource implements SyncSource {
  readonly type = SyncTypes.WATCHED

  constructor(
    private readonly store: MediaStore,
    private readonly accounts: MediaAccounts,
    private readonly changed: () => void = () => undefined
  ) {}

  snapshot(): Map<string, LocalValue> {
    return inOne(this.store, () => this.read())
  }

  private read(): Map<string, LocalValue> {
    const shared = new Shared(this.accounts)
    const out = new Map<string, LocalValue>()
    for (const stored of rowsAtHome(this.store, shared)) {
      const identity = shared.identity(stored)
      if (identity === null) continue
      const row = under(this.store, stored, identity)
      const key = mediaKey(row.kind, identity, row.itemId)
      if (row.hhWatched !== null) {
        out.set(key, { value: row.hhWatched, updatedAt: row.updatedAt })
        continue
      }
      if (!row.watched) continue
      // Written down at once: the mark must outlive the row being watched again.
      const value = encodeWatched({
        at: Math.floor(row.updatedAt),
        parent: row.seriesId !== null ? `${identity}|${row.seriesId}` : null
      })
      this.store.put({ ...row, hhWatched: value })
      out.set(key, { value, updatedAt: row.updatedAt })
    }
    return out
  }

  apply(key: string, value: string | null): boolean {
    const k = parseMediaKey(key)
    const shared = new Shared(this.accounts)
    const sourceId = shared.connection(k.identity)
    if (sourceId === null) return false
    const row = own(this.store.get(sourceId, k.kind, k.itemId), k.identity)
    if (value === null) {
      if (row === null) return true
      if (row.hhProgress !== null || (!row.watched && row.positionSecs > 0)) {
        // Still being watched: only the mark goes (and a film played to its end elsewhere
        // is not offered for resuming at its end).
        this.store.put(withoutMark(row) ?? { ...row, watched: false, hhWatched: null })
      } else {
        this.store.remove(sourceId, k.kind, k.itemId)
      }
      this.changed()
      return true
    }
    const v = decodeWatched(value)
    const seriesId = seriesOf(v.parent, k.identity, shared)
    if (seriesId === undefined) return false
    this.store.put(
      row === null
        ? {
            sourceId,
            kind: k.kind,
            itemId: k.itemId,
            positionSecs: 0,
            durationSecs: null,
            watched: true,
            updatedAt: v.at,
            name: '',
            image: null,
            ext: null,
            seriesId,
            hhProgress: null,
            hhProgressFp: null,
            hhWatched: value,
            hhIdentity: k.identity
          }
        : {
            ...row,
            hhIdentity: k.identity,
            // Shown as « Vu » unless it was started again here since. The position stays:
            // the resume point is another record, and moving it would send it as changed.
            watched:
              row.watched ||
              v.at >= row.updatedAt ||
              readable(row.hhProgress, decodeProgress)?.fin === true,
            seriesId: row.seriesId ?? seriesId,
            hhWatched: value
          }
    )
    this.changed()
    return true
  }
}

/**
 * « Retirer de la reprise » or « Reprendre du début », done by the person on this PC: the
 * row to keep instead of removing it, when it is « Vu » here or for the household (it had
 * only been started again). Removing the row would un-mark it on every device; only « Marquer
 * comme non vu » does that. null: nothing but a resume point, remove the row.
 */
export function withoutResume(row: MediaRow): MediaRow | null {
  if (!row.watched && row.hhWatched === null) return null
  return { ...row, positionSecs: 0, watched: true, hhProgress: null, hhProgressFp: null }
}

/**
 * « Marquer comme non vu », done by the person on this PC: the row to keep instead of
 * removing it, when it carries a resume point of the household. This PC shows « Vu » or a
 * resume point, not both: the person un-marking can't see that another device started the
 * film again, and removing the row would take that resume point off every device. What
 * `WatchedSource.apply` does when the un-mark comes from elsewhere. null: remove the row.
 */
export function withoutMark(row: MediaRow): MediaRow | null {
  if (row.hhProgress === null) return null
  const kept = { ...row, watched: false, hhWatched: null }
  if (readable(row.hhProgress, decodeProgress)?.fin !== true) return kept
  // The household's text is the card of a film played to its end (Android keeps one beside
  // the mark), not a film started again: nothing to resume. The text stays, given back as
  // it came, but the row stands at the start so that no screen offers to resume at the end
  // (opening it there would finish it at once, and mark it again for the whole household).
  const atStart = { ...kept, positionSecs: 0 }
  return { ...atStart, hhProgressFp: standing(atStart) }
}
