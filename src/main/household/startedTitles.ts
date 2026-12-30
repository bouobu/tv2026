/**
 * « Ma liste », when a title is watched on this PC: as on an Android device (`MyList.started`
 * there), a film, or the series of an episode, leaves the list with its other copies. Only
 * in a household; elsewhere a favourite stays until the person removes it.
 *
 * The moment is Android's too, 30 seconds in or the end, but where the two differ the star is
 * kept here: a title half watched and closed at once, or that fails to start, stays, and so
 * does what was put in the list after the playback began (here the star can be pressed while
 * the player is open). What a TV watched on its own, this PC being off, takes nothing off: it
 * does not say when that playback began, and a star put since would be lost for good.
 */

/** Android's `PlaybackController.MIN_RESUME_MS`. */
export const STARTED_SECS = 30

/**
 * A film or a series was watched; `began` (epoch ms): see [StartedTitles]. `libraryId`: from
 * that file of the Bibliothèque, whose number may be another account's.
 */
export type TitleWatched = (
  kind: 'movie' | 'series',
  sourceId: string,
  itemId: number,
  began: number,
  libraryId?: number
) => void

/**
 * A position this close to the one before says nothing was watched: a film opened at its
 * resume point and closed. (Android saves, and lets the title go, every ten seconds.)
 */
const MOVED_SECS = 10

/** Without a report for this long, one from another place is another playback. */
const PAUSE_MS = 10 * 60_000
/** Taken up this close to where it was left: the same playback, after a pause. */
const SAME_PLACE_SECS = 60
/** Then it is another one, wherever it is. */
const FORGOTTEN_MS = 6 * 60 * 60_000

/**
 * The playbacks of the phones and the TVs, which only say where they are, from the first
 * second worth saving on. Each has the time and the place of its first report.
 */
export class StartedTitles {
  private readonly plays = new Map<
    string,
    { began: number; from: number; at: number; last: number }
  >()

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
      if (now - p.last > FORGOTTEN_MS) this.plays.delete(key)
    }
    const key = `${kind}/${sourceId}/${itemId}`
    let play = this.plays.get(key)
    if (
      !play ||
      (now - play.last > PAUSE_MS && Math.abs(positionSecs - play.at) > SAME_PLACE_SECS)
    ) {
      play = { began: now, from: positionSecs, at: positionSecs, last: now }
    }
    play.at = positionSecs
    play.last = now
    this.plays.set(key, play)
    if (positionSecs < STARTED_SECS) return null
    const moved = play.from < STARTED_SECS || Math.abs(positionSecs - play.from) >= MOVED_SECS
    return moved ? play.began : null
  }
}
