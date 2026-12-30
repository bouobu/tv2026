/**
 * « Ma liste », when a title is watched on this PC: as on an Android device (`MyList.started`
 * there), a film, or the series of an episode, leaves the list with its other copies. Only
 * in a household; elsewhere a favourite stays until the person removes it.
 *
 * The moment is Android's too: 30 seconds in, or the end; a playback that never starts takes
 * nothing off. One thing is kept that Android would take: what was put in the list after the
 * playback began. Here the star can be pressed while the player is open.
 */

/** Android's `PlaybackController.MIN_RESUME_MS`. */
export const STARTED_SECS = 30

/** A film or a series was watched; `began` (epoch ms): see [StartedTitles]. */
export type TitleWatched = (
  kind: 'movie' | 'series',
  sourceId: string,
  itemId: number,
  began: number
) => void

/** Without a report for this long, the next one is another playback. */
const SAME_PLAYBACK_MS = 10 * 60_000

/** When the playbacks a phone or a TV reports began: they only say where they are. */
export class StartedTitles {
  private readonly plays = new Map<string, { began: number; last: number }>()

  /** A report for this title; returns when its playback was first heard of. */
  began(kind: 'movie' | 'series', sourceId: string, itemId: number, now = Date.now()): number {
    for (const [key, p] of this.plays) {
      if (now - p.last > SAME_PLAYBACK_MS) this.plays.delete(key)
    }
    const key = `${kind}/${sourceId}/${itemId}`
    const began = this.plays.get(key)?.began ?? now
    this.plays.set(key, { began, last: now })
    return began
  }
}
