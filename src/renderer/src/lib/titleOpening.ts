/**
 * A card stands for a title: its page opens on the version last watched, the card's own copy
 * otherwise. Asked before opening, so that the provider is asked about one copy only. The
 * last card clicked wins, and a late answer opens nothing once `turn` was dropped (another
 * screen, page, search or video chosen meanwhile).
 */
import type { Result, TitleVersions } from '@shared/index'
import { copyToOpen } from '@shared/displayName'
import type { LatestOnly } from './latestOnly'

export function titleOpening<T extends { sourceId?: string; versionCount?: number }>(
  turn: LatestOnly,
  versionsOf: (copy: T) => Promise<Result<TitleVersions<T>>>,
  idOf: (copy: T) => number,
  show: (copy: T) => void
): (card: T) => Promise<void> {
  return async (card) => {
    const wanted = turn.ask()
    if (card.versionCount === 1) return show(card)
    let copy = card
    try {
      const r = await versionsOf(card)
      if (r.ok) copy = copyToOpen(card, r.data, idOf)
    } catch {
      // The versions can't be read: the card's own copy.
    }
    if (wanted()) show(copy)
  }
}
