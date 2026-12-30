/**
 * Local recommendations ("Recommandé pour toi", "Si tu aimes…").
 *
 * Computed in the main process from SQLite only — watch progress, favorites and
 * the cached catalogue. Nothing leaves the machine.
 */

export type RecoKind = 'movie' | 'series'

/** Why an item is suggested — shown to the user, in French, under the poster. */
export type RecoReasonKind =
  /** Category the user watches / pins the most. */
  | 'taste'
  /** Recently added in one of the user's categories. */
  | 'recent'
  /** Same category as the item the user is looking at. */
  | 'similar'
  /** Cold start: well rated and recent, no history yet. */
  | 'popular'

export interface RecoItem {
  /** IPTV connection the title belongs to (#106 multi-connexions). */
  sourceId: string
  kind: RecoKind
  /** Movie stream id or series id. */
  itemId: number
  name: string
  image: string | null
  rating: number | null
  year: number | null
  categoryId: string
  categoryName: string | null
  /** Movie only: container extension (to play / download). */
  containerExtension: string | null
  /** Movie only: provider add date (epoch seconds). */
  addedAt: number | null
  reasonKind: RecoReasonKind
  /** Ready-to-display reason, e.g. « Parce que tu regardes souvent Films FR ». */
  reason: string
  /** The title its copies share once the catalogue is grouped ('' = not grouped yet). */
  displayName?: string
  /** Same for every copy of this title: a row suggests a title once. */
  groupKey?: string
  /** How good this copy is among those of its title (the higher, the better). */
  versionRank?: number
}

export interface ForYouRequest {
  /** Restrict to one kind; both when omitted. */
  kind?: RecoKind
  /** Max items (default 18, capped at 60). */
  limit?: number
  /** Active browse scope ('master' | 'mix' | connection id); default setting when omitted. */
  sourceScope?: string
}

export interface SimilarRequest {
  kind: RecoKind
  itemId: number
  /** Connection of the title (Master when omitted). */
  sourceId?: string
  /** Max items (default 12, capped at 40). */
  limit?: number
}

export interface DismissRecoRequest {
  kind: RecoKind
  itemId: number
  sourceId?: string
}
