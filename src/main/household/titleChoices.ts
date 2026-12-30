/**
 * « Appareils de la maison » — the version of each film and series last watched, with the
 * languages chosen, as records. The counterpart of `TitleChoiceSource` in the Android app's
 * `SyncSources.kt` and of `TitleChoices.synced`.
 *
 * One record per copy played, "V|<provider identity>|<film id>" or "S|…" for a series (the
 * keys of « Ma liste »), `{"sub":"fr","audio":"en","at":…,"subAt":…,"audioAt":…}`: `at` is
 * when the copy was last started, and the title's version is the copy with the latest one.
 * A record received is merged, not copied: each of the three goes to the later side.
 *
 * As the favourites, each choice says the account it was made on (see `favouriteHome.ts`).
 */

import { UnreadableValue, type LocalValue, type SyncSource } from './engine'
import { atHome, sharedConnections, toldUnder, type FavouriteRow } from './favouriteHome'
import { object, optional, sound, whole, type MediaAccounts } from './media'
import { myListKey, parseMyListKey, type MyListKind } from './myList'
import { SyncTypes } from './records'

export interface ChoiceValue {
  /** A language, or null: never chosen. */
  subtitle: string | null
  audio: string | null
  /** When the copy was last started, and each language chosen (epoch ms; 0: never). */
  updatedAt: number
  subtitleAt: number
  audioAt: number
}

export interface ChoiceRow extends FavouriteRow, ChoiceValue {
  kind: MyListKind
}

export interface ChoiceStore {
  /** Every choice, of every connection. Throws when it can't be read. */
  all(): ChoiceRow[]
  /** Writes down the account of a choice that is here. */
  keep(kind: MyListKind, sourceId: string, itemId: number, identity: string): void
  /**
   * Merges the choice with the one at that place ([mergeChoice]); one made on another
   * provider's title gives way.
   */
  put(row: ChoiceRow & { identity: string }): void
  /** Removes the choice, unless it was made on another provider's title. */
  remove(kind: MyListKind, sourceId: string, itemId: number, identity: string): void
  /** Moves it under the connection `to`, merged with one of the same account there. */
  rehome(kind: MyListKind, sourceId: string, itemId: number, to: string): void
}

/** Each language as last chosen, the copy as last started; `remote` when at the same moment. */
export function mergeChoice(here: ChoiceValue, remote: ChoiceValue): ChoiceValue {
  return {
    subtitle: here.subtitleAt > remote.subtitleAt ? here.subtitle : remote.subtitle,
    subtitleAt: Math.max(here.subtitleAt, remote.subtitleAt),
    audio: here.audioAt > remote.audioAt ? here.audio : remote.audio,
    audioAt: Math.max(here.audioAt, remote.audioAt),
    updatedAt: Math.max(here.updatedAt, remote.updatedAt)
  }
}

/** Android's text: this order, and what is left at its default is left out. */
export function encodeChoice(v: ChoiceValue): string {
  return JSON.stringify({
    ...(v.subtitle !== null ? { sub: v.subtitle } : {}),
    ...(v.audio !== null ? { audio: v.audio } : {}),
    at: v.updatedAt,
    ...(v.subtitleAt !== 0 ? { subAt: v.subtitleAt } : {}),
    ...(v.audioAt !== 0 ? { audioAt: v.audioAt } : {})
  })
}

/** Throws [UnreadableValue] for what the Android app would not read either. */
export function decodeChoice(text: string): ChoiceValue {
  const o = object(text, 'title choice')
  const subAt = o['subAt'] === undefined ? 0 : o['subAt']
  const audioAt = o['audioAt'] === undefined ? 0 : o['audioAt']
  if (
    !optional(o['sub']) ||
    !optional(o['audio']) ||
    !whole(o['at']) ||
    !whole(subAt) ||
    !whole(audioAt)
  ) {
    throw new UnreadableValue('title choice')
  }
  return {
    subtitle: o['sub'] ?? null,
    audio: o['audio'] ?? null,
    updatedAt: o['at'],
    subtitleAt: subAt,
    audioAt
  }
}

export class TitleChoiceSource implements SyncSource {
  readonly type = SyncTypes.TITLE_CHOICE

  constructor(
    private readonly store: ChoiceStore,
    private readonly accounts: MediaAccounts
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
      if (r.identity === null) this.store.keep(r.kind, r.sourceId, r.itemId, identity)
      out.set(myListKey(r.kind, identity, r.itemId), {
        value: encodeChoice({
          ...r,
          subtitle: r.subtitle !== null ? sound(r.subtitle) : null,
          audio: r.audio !== null ? sound(r.audio) : null
        }),
        // The day of the choice, never later than now: see `addedOn` in `myList.ts`.
        updatedAt: Math.min(Math.max(r.updatedAt, r.subtitleAt, r.audioAt), Date.now())
      })
    }
    return out
  }

  apply(key: string, value: string | null): boolean {
    const k = parseMyListKey(key)
    const v = value === null ? null : decodeChoice(value)
    const sourceId = sharedConnections(this.accounts).ofIdentity.get(k.identity)
    if (sourceId === undefined) return false
    if (v === null) this.store.remove(k.kind, sourceId, k.itemId, k.identity)
    else this.store.put({ ...v, kind: k.kind, sourceId, itemId: k.itemId, identity: k.identity })
    return true
  }
}
