/**
 * « Appareils de la maison » — the favourite channels, as records. The counterpart of
 * `LiveFavSource` in the Android app's `SyncSources.kt`.
 *
 * Android keeps, for each favourite channel, its place in an order the person chose and
 * when it was added: `{"pos":0,"at":1700000000000}`, under "<provider identity>|<channel id>".
 * The PC has no such order (its list is sorted by date). So each favourite also remembers,
 * as text, the record the household has for it, and gives that text back as it is: the PC
 * never changes an order it does not show, and nothing is sent back as a change. A channel
 * starred on the PC goes after the last one of its provider, and is told dated by the day
 * it was starred: at a first meeting, what the household said of that channel since stands.
 * The texts stay on the favourites when the PC leaves a household; cleared, a PC pairing
 * again would write another text for the same star, of the same date and the same author,
 * and neither side would ever take the other's.
 *
 * A favourite received for a channel this PC's catalogue doesn't have yet waits (it has no
 * name to show); nothing is concluded when the accounts or the table can't be read.
 */

import { UnreadableValue, type LocalValue, type SyncSource } from './engine'
import { MAX_REMOTE_ID, type MediaAccounts } from './media'
import { SyncTypes } from './records'

export interface LiveFavRow {
  /** The connection id on this PC. */
  sourceId: string
  /** The provider's own id of the channel. */
  itemId: number
  /** Epoch ms. */
  addedAt: number
  /** The text of the household's record for it; null until it was first told. */
  hh: string | null
  /**
   * The provider account it was starred on, as the household knows it. A connection can be
   * given another provider, and its channel 5 is not the old one's channel 5. null: starred
   * before this was kept, or while the account couldn't be read.
   */
  identity: string | null
}

export interface LiveFavStore {
  /** Every favourite channel, of every connection. Throws when it can't be read. */
  all(): LiveFavRow[]
  /** Writes down the household's text and the account for a favourite that is here. */
  keep(sourceId: string, itemId: number, hh: string, identity: string): void
  /**
   * Adds the favourite, or writes the household's text and the account on the one already
   * at that place (another provider's channel left there gives way: it is this one now).
   * False when the channel isn't in this connection's catalogue yet (nothing to show it by).
   */
  put(row: LiveFavRow & { hh: string; identity: string }): boolean
  remove(sourceId: string, itemId: number): void
  /**
   * Moves a favourite under the connection that has its account now. Where that channel is
   * already starred there, that row stands (and takes the household's text if it has none
   * and says no other account) and this one goes; another provider's channel left at that
   * place is not touched, and this row stays where it is.
   */
  rehome(sourceId: string, itemId: number, to: string): void
}

/** Android's `LiveFavSource.Value`. */
export interface LiveFavValue {
  pos: number
  at: number
}

const IDENTITY = /^[0-9a-f]{24}$/
const WHOLE = /^(0|[1-9]\d{0,15})$/
/** `pos` is an Int on Android. */
const MAX_POS = 2 ** 31 - 1

export function liveFavKey(identity: string, itemId: number): string {
  return `${identity}|${itemId}`
}

/** Throws [UnreadableValue] for what can never be a channel. */
export function parseLiveFavKey(key: string): { identity: string; itemId: number } {
  const parts = key.split('|')
  if (parts.length !== 2 || !IDENTITY.test(parts[0]!) || !WHOLE.test(parts[1]!)) {
    throw new UnreadableValue('favourite channel key')
  }
  const itemId = Number(parts[1])
  if (itemId > MAX_REMOTE_ID) throw new UnreadableValue('favourite channel key')
  return { identity: parts[0]!, itemId }
}

/** Android's text: both fields, in this order. */
export function encodeLiveFav(v: LiveFavValue): string {
  return JSON.stringify({ pos: v.pos, at: v.at })
}

/** Throws [UnreadableValue] for what the Android app would refuse too. */
export function decodeLiveFav(text: string): LiveFavValue {
  let o: unknown
  try {
    o = JSON.parse(text)
  } catch {
    throw new UnreadableValue('favourite channel')
  }
  if (typeof o !== 'object' || o === null || Array.isArray(o)) {
    throw new UnreadableValue('favourite channel')
  }
  const { pos, at } = o as Record<string, unknown>
  if (
    typeof pos !== 'number' ||
    !Number.isInteger(pos) ||
    Math.abs(pos) > MAX_POS ||
    typeof at !== 'number' ||
    !Number.isSafeInteger(at)
  ) {
    throw new UnreadableValue('favourite channel')
  }
  return { pos, at }
}

/**
 * The place of the first channel starred on a PC that knows none of its provider's places
 * yet: after any list a person orders by hand on Android (which numbers from 0).
 */
export const FIRST_OWN_POS = 1_000_000

/**
 * The date a favourite is told with when the household doesn't hold this text: the day the
 * channel was starred, not the moment of the look. A PC that joins a household (or leaves
 * and pairs again, still carrying the texts it had) would otherwise date all its favourites
 * at that moment, and its places would replace, on every device, the ones chosen on Android
 * for the channels starred on both sides. undefined (the look's own time) for a text that
 * can't be read.
 */
function starredAt(hh: string): number | undefined {
  try {
    // Never later than now: a date written by a device whose clock runs ahead.
    return Math.min(decodeLiveFav(hh).at, Date.now())
  } catch {
    return undefined
  }
}

function posOf(hh: string | null): number | null {
  if (hh === null) return null
  try {
    return decodeLiveFav(hh).pos
  } catch {
    return null
  }
}

export class LiveFavSource implements SyncSource {
  readonly type = SyncTypes.LIVE_FAVORITE

  constructor(
    private readonly store: LiveFavStore,
    private readonly accounts: MediaAccounts,
    /** Something was changed here by the household: the screens are told. */
    private readonly changed: () => void = () => undefined
  ) {}

  /** Connection of each identity and back; the first connection stands for an account. */
  private shared(): {
    ofConnection: Map<string, string>
    ofIdentity: Map<string, string>
    /** The other connections of an account set up twice here. */
    twins: Map<string, string>
  } {
    const ofConnection = new Map<string, string>()
    const ofIdentity = new Map<string, string>()
    const twins = new Map<string, string>()
    for (const [connection, identity] of this.accounts.identities()) {
      if (!IDENTITY.test(identity)) continue
      if (ofIdentity.has(identity)) {
        twins.set(connection, identity)
        continue
      }
      ofIdentity.set(identity, connection)
      ofConnection.set(connection, identity)
    }
    return { ofConnection, ofIdentity, twins }
  }

  /**
   * Every favourite, each under the connection that has its account now. A connection typed
   * again (after its file was lost, or deleted then set up anew) gets another id: its
   * favourites follow their account, or the household would read them as removed.
   */
  private atHome(shared: ReturnType<LiveFavSource['shared']>): LiveFavRow[] {
    const away = (rows: LiveFavRow[]): [LiveFavRow, string][] => {
      const out: [LiveFavRow, string][] = []
      for (const r of rows) {
        const home = r.identity === null ? undefined : shared.ofIdentity.get(r.identity)
        if (home === undefined || home === r.sourceId) continue
        // Its own connection still has that account (the same one set up twice): it stays.
        const here = shared.ofConnection.get(r.sourceId) ?? shared.twins.get(r.sourceId)
        if (here === r.identity) continue
        out.push([r, home])
      }
      return out
    }
    let rows = this.store.all()
    let left = away(rows)
    // A favourite may find its place still held by one that is itself about to move (two
    // accounts typed again in the other order): the pass is done again while it moves
    // some, or that favourite would be left out of this look and told as removed.
    while (left.length > 0) {
      for (const [r, home] of left) this.store.rehome(r.sourceId, r.itemId, home)
      rows = this.store.all()
      const still = away(rows)
      if (still.length >= left.length) break
      left = still
    }
    return rows
  }

  snapshot(): Map<string, LocalValue> {
    const shared = this.shared()
    const { ofConnection } = shared
    const rows = this.atHome(shared).filter((r) => {
      const fits = Number.isInteger(r.itemId) && r.itemId >= 0 && r.itemId <= MAX_REMOTE_ID
      const now = ofConnection.get(r.sourceId)
      // Starred on the provider this connection had before: not this provider's channel.
      return fits && now !== undefined && (r.identity === null || r.identity === now)
    })
    // Where the next channel starred here goes: after the last one of its provider. While
    // this PC knows no place of that provider (before it has heard a household), far enough
    // to go after the ones it will receive, not among them.
    const last = new Map<string, number>()
    for (const r of rows) {
      const pos = posOf(r.hh)
      if (pos !== null) last.set(r.sourceId, Math.max(last.get(r.sourceId) ?? -1, pos))
    }
    const out = new Map<string, LocalValue>()
    // The ones starred here since, oldest first, each one place further.
    for (const r of [...rows].sort((a, b) => a.addedAt - b.addedAt)) {
      const identity = ofConnection.get(r.sourceId)!
      const key = liveFavKey(identity, r.itemId)
      if (r.hh !== null) {
        // One that said no account takes the one its connection has at this look.
        if (r.identity === null) this.store.keep(r.sourceId, r.itemId, r.hh, identity)
        out.set(key, { value: r.hh, updatedAt: starredAt(r.hh) })
        continue
      }
      const pos = Math.min((last.get(r.sourceId) ?? FIRST_OWN_POS - 1) + 1, MAX_POS)
      last.set(r.sourceId, pos)
      const value = encodeLiveFav({ pos, at: Math.max(0, Math.floor(r.addedAt)) })
      this.store.keep(r.sourceId, r.itemId, value, identity)
      out.set(key, { value, updatedAt: starredAt(value) })
    }
    return out
  }

  apply(key: string, value: string | null): boolean {
    const k = parseLiveFavKey(key)
    const sourceId = this.shared().ofIdentity.get(k.identity)
    if (sourceId === undefined) return false
    if (value === null) {
      const here = this.store.all().find((r) => r.sourceId === sourceId && r.itemId === k.itemId)
      // Another provider's channel left at that place is not the one removed.
      if (here === undefined || (here.identity !== null && here.identity !== k.identity)) {
        return true
      }
      this.store.remove(sourceId, k.itemId)
      this.changed()
      return true
    }
    const v = decodeLiveFav(value)
    const row = {
      sourceId,
      itemId: k.itemId,
      addedAt: Math.max(0, v.at),
      hh: value,
      identity: k.identity
    }
    if (!this.store.put(row)) {
      return false
    }
    this.changed()
    return true
  }
}
