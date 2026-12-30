/**
 * The marks of a title whose copies share one card: each copy keeps its own history and its
 * own downloads, and the card tells what was done with any of them.
 */
import type { TitleCopy } from './types/catalog'
import type { WatchProgress } from './types/progress'

interface Card {
  sourceId?: string
  streamId: number
  copies?: readonly TitleCopy[]
}

/** The film's progress: that of the copy watched last. */
export function filmProgress(
  card: Card,
  get: (streamId: number, sourceId?: string) => WatchProgress | null | undefined
): WatchProgress | undefined {
  if (!card.copies?.length) return get(card.streamId, card.sourceId) ?? undefined
  let last: WatchProgress | undefined
  for (const c of card.copies) {
    const p = get(c.id, c.sourceId)
    if (p && (!last || p.updatedAt > last.updatedAt)) last = p
  }
  return last
}

/** True when a copy of the film is downloaded, or in the queue. */
export function filmOffline(card: Card, downloaded: ReadonlySet<number>): boolean {
  return card.copies?.length
    ? card.copies.some((c) => downloaded.has(c.id))
    : downloaded.has(card.streamId)
}

/**
 * True when an episode of this copy of a series was started or seen. How many episodes the
 * copy has is only known once its page is open, so it is never said to be all seen.
 */
export function seriesStarted(
  rows: readonly Pick<WatchProgress, 'kind' | 'seriesId' | 'sourceId'>[],
  copy: { seriesId: number; sourceId: string }
): boolean {
  return rows.some(
    (r) => r.kind === 'series' && r.seriesId === copy.seriesId && r.sourceId === copy.sourceId
  )
}
