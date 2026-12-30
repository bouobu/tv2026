/**
 * « Appareils de la maison » — « Ma liste », as records: the favourite films and series of
 * this PC. The counterpart of `MyListSource` in the Android app's `SyncSources.kt`.
 *
 * Android writes `{"title":"Dune","image":"https://…","at":1700000000000}` under
 * "V|<provider identity>|<film id>" or "S|…" for a series, dated by the day it was added.
 * The same rules as the favourite channels (`liveFavourites.ts`): each favourite says the
 * account it was starred on, remembers the household's text and gives it back as it is
 * (Android's cleaned-up title is not this PC's name for it, and must not come back as a
 * change), and nothing is concluded when the accounts or the table can't be read.
 *
 * Unlike a channel, a title carries its name and picture: one this PC's catalogue doesn't
 * have (yet) is kept and shown « Hors ligne », it does not wait.
 *
 * On Android a title leaves the list when it is started; that removal travels, and takes
 * the star off here. Starting it on this PC takes nothing off: here a favourite is kept
 * until the person removes it.
 */

import { titleOf } from '@shared/displayName'
import { UnreadableValue, type LocalValue, type SyncSource } from './engine'
import { IDENTITY, atHome, sharedConnections, toldUnder, type FavouriteRow } from './favouriteHome'
import { MAX_REMOTE_ID, object, optional, sound, whole, type MediaAccounts } from './media'
import { SyncTypes } from './records'

export type MyListKind = 'movie' | 'series'

export interface MyListRow extends FavouriteRow {
  kind: MyListKind
  /** As this PC names it (the provider's own name). */
  name: string
  /** The clean title the grouped catalogue gives it ("Dune"); null when it has none. */
  cleanTitle: string | null
  image: string | null
  /** Epoch ms. */
  addedAt: number
  /** The text of the household's record for it; null until it was first told. */
  hh: string | null
}

export interface MyListStore {
  /** Every favourite film and series, of every connection. Throws when it can't be read. */
  all(): MyListRow[]
  /** Writes down the household's text and the account for a favourite that is here. */
  keep(kind: MyListKind, sourceId: string, itemId: number, hh: string, identity: string): void
  /**
   * Adds the favourite, or writes the household's text and the account on the one already at
   * that place. Another provider's title left there gives way, name and picture included.
   */
  put(row: MyListRow & { hh: string; identity: string }): void
  remove(kind: MyListKind, sourceId: string, itemId: number): void
  /** As `LiveFavStore.rehome`. */
  rehome(kind: MyListKind, sourceId: string, itemId: number, to: string): void
}

/** Android's `MyListSource.Value`. */
export interface MyListValue {
  title: string
  image: string | null
  at: number
}

export function myListKey(kind: MyListKind, identity: string, itemId: number): string {
  return `${kind === 'movie' ? 'V' : 'S'}|${identity}|${itemId}`
}

/** Throws [UnreadableValue] for what can never be a film or a series. */
export function parseMyListKey(key: string): {
  kind: MyListKind
  identity: string
  itemId: number
} {
  const parts = key.split('|')
  const kind = parts[0] === 'V' ? 'movie' : parts[0] === 'S' ? 'series' : null
  const itemId = /^(0|[1-9]\d{0,15})$/.test(parts[2] ?? '') ? Number(parts[2]) : -1
  if (
    parts.length !== 3 ||
    kind === null ||
    !IDENTITY.test(parts[1]!) ||
    itemId < 0 ||
    itemId > MAX_REMOTE_ID
  ) {
    throw new UnreadableValue('my list key')
  }
  return { kind, identity: parts[1]!, itemId }
}

/** Android's text: this order, and no picture when there is none. */
export function encodeMyList(v: MyListValue): string {
  return JSON.stringify({
    title: v.title,
    ...(v.image !== null ? { image: v.image } : {}),
    at: v.at
  })
}

/** Throws [UnreadableValue] for what the Android app would not read either. */
export function decodeMyList(text: string): MyListValue {
  const o = object(text, 'my list')
  if (typeof o['title'] !== 'string' || !optional(o['image']) || !whole(o['at'])) {
    throw new UnreadableValue('my list')
  }
  return { title: o['title'], image: o['image'] ?? null, at: o['at'] }
}

/**
 * The date a favourite is told with: the day it was added, not the moment of the look (see
 * `liveFavourites.ts`), and never later than now. undefined for a text that can't be read.
 */
function addedOn(hh: string): number | undefined {
  try {
    return Math.min(decodeMyList(hh).at, Date.now())
  } catch {
    return undefined
  }
}

export class MyListSource implements SyncSource {
  readonly type = SyncTypes.MY_LIST

  constructor(
    private readonly store: MyListStore,
    private readonly accounts: MediaAccounts,
    /** Something was changed here by the household: the screens are told. */
    private readonly changed: () => void = () => undefined
  ) {}

  snapshot(): Map<string, LocalValue> {
    const shared = sharedConnections(this.accounts)
    const rows = atHome(
      shared,
      () => this.store.all(),
      (r, to) => this.store.rehome(r.kind, r.sourceId, r.itemId, to)
    )
    const out = new Map<string, LocalValue>()
    for (const r of rows) {
      const identity = toldUnder(shared, r)
      if (identity === null) continue
      const value =
        r.hh ??
        encodeMyList({
          title: sound(titleOf({ name: r.name, displayName: r.cleanTitle ?? undefined })),
          image: r.image !== null ? sound(r.image) : null,
          at: Math.max(0, Math.floor(r.addedAt))
        })
      if (r.hh === null || r.identity === null) {
        this.store.keep(r.kind, r.sourceId, r.itemId, value, identity)
      }
      out.set(myListKey(r.kind, identity, r.itemId), { value, updatedAt: addedOn(value) })
    }
    return out
  }

  apply(key: string, value: string | null): boolean {
    const k = parseMyListKey(key)
    const v = value === null ? null : decodeMyList(value)
    const sourceId = sharedConnections(this.accounts).ofIdentity.get(k.identity)
    if (sourceId === undefined) return false
    if (value === null || v === null) {
      const here = this.store
        .all()
        .find((r) => r.kind === k.kind && r.sourceId === sourceId && r.itemId === k.itemId)
      // Another provider's title left at that place is not the one removed.
      if (here === undefined || (here.identity !== null && here.identity !== k.identity)) {
        return true
      }
      this.store.remove(k.kind, sourceId, k.itemId)
      this.changed()
      return true
    }
    this.store.put({
      kind: k.kind,
      sourceId,
      itemId: k.itemId,
      name: v.title,
      cleanTitle: null,
      image: v.image,
      addedAt: Math.max(0, v.at),
      hh: value,
      identity: k.identity
    })
    this.changed()
    return true
  }
}
