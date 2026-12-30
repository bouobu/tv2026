/**
 * Tells what was really played from what mpv only announces.
 *
 * When a provider serves the start of a file and nothing at the resume point, mpv first
 * reports the position it was asked for, then — `--keep-open` with no picture to keep —
 * jumps to the end of the file and reports its end (measured). Taken at its word, a film
 * nobody saw is « Vu » and its place is lost.
 */

import { WATCHED_RATIO } from '@shared/index'

/** Between two reports of a playback going on; a seek or a jump is further. */
const STEP_MAX_SECS = 2
/** The jump lands on the very end of the file. */
const AT_END_SECS = 2
/** Played at least this long where it stands, an end short of the length is believed. */
const PLAYED_SECS = 1

export class PlayedTrack {
  /** Something of this film was played since it was asked for. */
  any = false
  /** Last position mpv reported for the file it has open. */
  private last: number | null = null
  /** Played without a break up to `last`. */
  private stretch = 0

  /** Another film is asked for. */
  reset(): void {
    this.any = false
    this.reload()
  }

  /** The same film is opened again (after a cut). */
  reload(): void {
    this.last = null
    this.stretch = 0
  }

  /** A position from mpv: false when it is its jump to the end, not a place in the film. */
  accept(pos: number, durationSecs: number | null): boolean {
    const from = this.last
    if (
      from !== null &&
      this.stretch === 0 &&
      pos - from > STEP_MAX_SECS &&
      durationSecs !== null &&
      pos >= durationSecs - AT_END_SECS &&
      from / durationSecs < WATCHED_RATIO
    ) {
      return false
    }
    const step = from === null ? 0 : pos - from
    if (step > 0 && step <= STEP_MAX_SECS) {
      this.stretch += step
      this.any = true
    } else if (step !== 0) {
      this.stretch = 0
    }
    this.last = pos
    return true
  }

  /** mpv says the file is over: is it the end of the film, or did nothing come? */
  isRealEnd(durationSecs: number | null): boolean {
    if (!this.any || this.last === null) return false
    if (this.stretch >= PLAYED_SECS) return true
    return durationSecs !== null && this.last / durationSecs >= WATCHED_RATIO
  }
}
