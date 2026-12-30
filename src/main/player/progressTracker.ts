/**
 * Bridges the player to the watch-progress store: the PlayerController reports
 * what is playing and where; this decides what to keep (see shared/progress.ts)
 * and tells the renderer when a row changed for good.
 *
 * Kept out of PlayerController so the controller stays free of the database
 * (its unit tests run without the native SQLite module).
 */

import { EventChannels, progressUpdate } from '@shared/index'
import type { EventEmitterFn, PlayRequest, ProgressKind } from '@shared/index'
import { STARTED_SECS, type TitleWatched } from '../household/startedTitles'
import { findLibraryItemByPath } from '../store/libraryRepo'
import * as progressRepo from '../store/progressRepo'
import * as titleChoicesRepo from '../store/titleChoicesRepo'

export interface PlaybackProgressSink {
  /** A playback was requested (used to remember recently watched channels). */
  started(req: PlayRequest): void
  /**
   * Position report for a movie / episode. `final` = playback is stopping (the
   * renderer is told); `ended` = the file was played to its end.
   */
  position(
    req: PlayRequest,
    positionSecs: number,
    durationSecs: number | null,
    opts: { ended: boolean; final: boolean }
  ): void
}

/** Closer than this to where it stood, the player has not been watched (a start lands on a key frame). */
const SAME_PLACE_SECS = 2
/** A start lands on the key frame before the resume point: no further back than this. */
const LANDING_BACK_SECS = 30

/**
 * The entry of the Bibliothèque a local file is: what plays one from a title's page, « Reprendre »
 * or a phone gives only its path.
 */
function fileOf(req: PlayRequest): number | undefined {
  return req.libraryId ?? (req.filePath ? findLibraryItemByPath(req.filePath)?.id : undefined)
}

/** A film or a series starts playing on one of its copies (see store/titleChoicesRepo.ts). */
export type TitlePlayed = (kind: 'movie' | 'series', sourceId: string, itemId: number) => void

export function createProgressSink(
  emit: EventEmitterFn,
  titlePlayed: TitlePlayed | null = titleChoicesRepo.played,
  /** A film, or the series of an episode, was watched: it leaves « Ma liste ». */
  titleWatched: TitleWatched | null = null
): PlaybackProgressSink {
  const changed = (): void => emit(EventChannels.PROGRESS_CHANGED, {})
  const snapshot = (
    req: PlayRequest,
    kind: ProgressKind
  ): {
    sourceId?: string
    kind: ProgressKind
    itemId: number
    name: string
    image: string | null
    containerExtension: string | null
    seriesId: number | null
  } => ({
    sourceId: req.sourceId,
    kind,
    itemId: req.streamId as number,
    name: req.title ?? '',
    image: req.image ?? null,
    containerExtension: req.containerExtension ?? null,
    seriesId: req.seriesId ?? null
  })

  // Where the film being played stood when it opened, then at its last save. A report that
  // has not moved from there carries no new viewing: saving it would date the row now, and
  // a player left paused, closed hours later, would put its old position over what another
  // device of the household watched since.
  let stood: { of: string; at: number } | null = null
  // True until the player's first report: where it landed is not yet known.
  let landing = false
  /** When the playback was asked for. */
  let began = 0
  const of = (req: PlayRequest): string =>
    `${req.sourceId ?? ''}/${req.mediaKind ?? 'movie'}/${req.streamId}`

  return {
    started(req) {
      stood = {
        of: of(req),
        at: typeof req.startSecs === 'number' && req.startSecs > 0 ? req.startSecs : 0
      }
      landing = true
      began = Date.now()
      // The copy that starts is its title's version from now on: its page opens on it. An
      // episode names its series; a file whose source is not known names nothing.
      const kind = req.mediaKind ?? 'movie'
      const copy = kind === 'movie' ? req.streamId : kind === 'series' ? req.seriesId : null
      if (titlePlayed && copy != null && req.sourceId && (kind === 'movie' || kind === 'series')) {
        titlePlayed(kind, req.sourceId, copy)
      }
      if (req.mediaKind !== 'live' || req.streamId == null) return
      progressRepo.saveProgress({
        ...snapshot(req, 'live'),
        positionSecs: 0,
        durationSecs: null,
        watched: false
      })
      changed()
    },

    position(req, positionSecs, durationSecs, { ended, final }) {
      const kind = req.mediaKind ?? 'movie'
      if (req.streamId == null || (kind !== 'movie' && kind !== 'series')) return
      const update = progressUpdate(positionSecs, durationSecs, ended)
      // A film opened at its resume point starts on the key frame before it: the first
      // report a little before that point is where the player landed, not something
      // watched. Only a little before: a report from much further back is not a landing
      // (a player that says 0 before its start seek has landed, or a jump back by the
      // person), and the landing is still to come.
      if (landing && stood?.of === of(req)) {
        const back = stood.at - positionSecs
        if (back >= 0 && back <= LANDING_BACK_SECS) stood = { of: stood.of, at: positionSecs }
        if (back <= LANDING_BACK_SECS) landing = false
      } else {
        landing = false
      }
      const still =
        !ended && stood?.of === of(req) && Math.abs(positionSecs - stood.at) < SAME_PLACE_SECS
      if (update && !still) {
        // Something watched is saved: whatever comes next is no longer the landing.
        landing = false
        stood = { of: of(req), at: positionSecs }
        progressRepo.saveProgress({
          ...snapshot(req, kind),
          positionSecs: update.positionSecs,
          durationSecs,
          watched: update.watched
        })
      }
      const title = kind === 'movie' ? req.streamId : req.seriesId
      if (
        titleWatched &&
        req.sourceId &&
        title != null &&
        !still &&
        // An end at 0: the provider answered with nothing, not a film played.
        ((ended && positionSecs >= 1) || positionSecs >= STARTED_SECS)
      ) {
        try {
          const file = req.kind === 'local' ? fileOf(req) : undefined
          // A file the Bibliothèque does not have may be any film: nothing leaves.
          if (req.kind !== 'local' || file !== undefined) {
            titleWatched(kind, req.sourceId, title, began, file)
          }
        } catch {
          // The list never gets in the way of what is being watched.
        }
      }
      if (final) changed()
    }
  }
}
