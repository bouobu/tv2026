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

/**
 * A position this close to the one before says nothing was watched: a film opened at its
 * resume point and closed. (Android saves, and lets the title go, every ten seconds.)
 */
export const MOVED_SECS = 10

/** Without a report for this long, the next one is another playback. */
const SAME_PLAYBACK_MS = 10 * 60_000

/**
 * The playbacks of the phones and the TVs, which only say where they are, from the first
 * second worth saving on. Each has the time and the place of its first report.
 */
export class StartedTitles {
  private readonly plays = new Map<string, { began: number; from: number; last: number }>()

  /**
   * A film or an episode (`itemId`) is at `positionSecs`. Returns when its playback began
   * once it was watched, else null: hardly started, or still where it was opened.
   */
  report(
    kind: 'movie' | 'series',
    sourceId: string,
    itemId: number,
    positionSecs: number,
    now = Date.now()
  ): number | null {
    for (const [key, p] of this.plays) {
      if (now - p.last > SAME_PLAYBACK_MS) this.plays.delete(key)
    }
    const key = `${kind}/${sourceId}/${itemId}`
    const play = this.plays.get(key) ?? { began: now, from: positionSecs, last: now }
    play.last = now
    this.plays.set(key, play)
    if (positionSecs < STARTED_SECS) return null
    const moved = play.from < STARTED_SECS || Math.abs(positionSecs - play.from) >= MOVED_SECS
    return moved ? play.began : null
  }
}
