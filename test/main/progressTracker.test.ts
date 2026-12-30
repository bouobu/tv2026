/**
 * What the player's reports become in the watch-progress table. A report that carries no
 * new viewing must not be saved: a save dates the row now, and the household would take a
 * player left paused, closed hours later, for the latest word on that film.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { PlayRequest } from '@shared/index'

const saved: { itemId: number; positionSecs: number; watched: boolean }[] = []
vi.mock('../../src/main/store/progressRepo', () => ({
  saveProgress: (p: { itemId: number; positionSecs: number; watched: boolean }) => {
    saved.push({ itemId: p.itemId, positionSecs: p.positionSecs, watched: p.watched })
  }
}))

const { createProgressSink } = await import('../../src/main/player/progressTracker')

const film = (over: Partial<PlayRequest> = {}): PlayRequest =>
  ({ kind: 'stream', mediaKind: 'movie', streamId: 7, title: 'Le Film', ...over }) as PlayRequest

const playing = { ended: false, final: false }
const closing = { ended: false, final: true }

describe('the player’s reports', () => {
  let told = 0
  let sink: ReturnType<typeof createProgressSink>
  beforeEach(() => {
    saved.length = 0
    told = 0
    sink = createProgressSink(() => {
      told++
    })
  })

  it('names the copy that starts as its title’s version: a film, or the series of an episode', () => {
    const versions: string[] = []
    const s = createProgressSink(
      () => undefined,
      (kind, sourceId, itemId) => versions.push(`${kind}/${sourceId}/${itemId}`)
    )
    s.started(film({ sourceId: 'conn-b' }))
    s.started(film({ sourceId: 'conn-b', mediaKind: 'series', streamId: 70, seriesId: 3 }))
    expect(versions).toEqual(['movie/conn-b/7', 'series/conn-b/3'])
    // Nothing to name: an episode without its series, a file from an unknown source, a channel.
    s.started(film({ sourceId: 'conn-b', mediaKind: 'series', streamId: 70 }))
    s.started(film())
    s.started(film({ sourceId: 'conn-b', mediaKind: 'archive' }))
    expect(versions).toHaveLength(2)
  })

  describe('says a title was watched, for « Ma liste »', () => {
    let watched: string[] = []
    let s: ReturnType<typeof createProgressSink>
    beforeEach(() => {
      vi.useFakeTimers({ now: 5000 })
      watched = []
      s = createProgressSink(
        () => undefined,
        null,
        (kind, sourceId, itemId, began) => {
          watched.push(`${kind}/${sourceId}/${itemId}/${began}`)
          throw new Error('the table cannot be written')
        }
      )
      return () => void vi.useRealTimers()
    })

    it('thirty seconds in, not when it is asked for, nor when it never starts', () => {
      const req = film({ sourceId: 'b' })
      s.started(req)
      s.position(req, 0, null, closing)
      s.started(req)
      s.position(req, 29, 5400, playing)
      expect(watched).toEqual([])
      vi.setSystemTime(35_000)
      s.position(req, 30, 5400, playing)
      expect(watched, 'dated by the start').toEqual(['movie/b/7/5000'])
      s.position(req, 90, 5400, playing)
      expect(saved, 'the place is saved whatever happens to the list').toHaveLength(1)
    })

    it('not when a film resumed is closed where it opened, but once it moves', () => {
      const req = film({ sourceId: 'b', startSecs: 1200 })
      s.started(req)
      s.position(req, 1196, 5400, playing)
      s.position(req, 1196, 5400, closing)
      expect(watched).toEqual([])
      s.started(req)
      s.position(req, 1196, 5400, playing)
      s.position(req, 1210, 5400, playing)
      expect(watched).toHaveLength(1)
    })

    it('names the series of an episode, and a short one played to its end', () => {
      const req = film({ sourceId: 'b', mediaKind: 'series', streamId: 70, seriesId: 3 })
      s.started(req)
      s.position(req, 20, 20, { ended: true, final: true })
      expect(watched).toEqual(['series/b/3/5000'])
    })

    it('not when it ends without having played: the provider answered with nothing', () => {
      const req = film({ sourceId: 'b' })
      s.started(req)
      s.position(req, 0, null, { ended: true, final: true })
      const resumed = film({ sourceId: 'b', startSecs: 1200 })
      s.started(resumed)
      s.position(resumed, 0, null, { ended: true, final: true })
      expect(watched).toEqual([])
    })

    it('says which file it was, and nothing of one the Bibliothèque does not have', () => {
      const files: unknown[] = []
      const told = createProgressSink(
        () => undefined,
        null,
        (...args) => void files.push(args[4])
      )
      for (const libraryId of [12, undefined]) {
        const req = film({ kind: 'local', sourceId: 'b', libraryId })
        told.started(req)
        told.position(req, 90, 5400, playing)
      }
      expect(files).toEqual([12])
    })

    it('says nothing of a channel, a file of unknown source, an episode without its series', () => {
      for (const over of [
        { sourceId: 'b', mediaKind: 'live' as const },
        { sourceId: 'b', mediaKind: 'archive' as const },
        {},
        { sourceId: 'b', mediaKind: 'series' as const }
      ]) {
        const req = film(over)
        if (over.mediaKind !== 'live') s.started(req)
        s.position(req, 300, 5400, playing)
      }
      expect(watched).toEqual([])
    })
  })

  it('saves nothing when a player left paused is closed: no new viewing', () => {
    const req = film()
    sink.started(req)
    sink.position(req, 1200, 5400, playing)
    expect(saved).toEqual([{ itemId: 7, positionSecs: 1200, watched: false }])
    // Paused there; hours later the player is closed.
    sink.position(req, 1200, 5400, closing)
    expect(saved).toHaveLength(1)
    // The screens are told all the same.
    expect(told).toBe(1)
  })

  it('saves the pause seven seconds past the last save, then nothing at the closing', () => {
    const req = film()
    sink.started(req)
    sink.position(req, 1200, 5400, playing)
    // Paused at 1207: the player says so at once; closed there hours later.
    sink.position(req, 1207, 5400, playing)
    sink.position(req, 1207, 5400, closing)
    expect(saved.map((s) => s.positionSecs)).toEqual([1200, 1207])
  })

  it('saves nothing when a film opened at its resume position is closed at once', () => {
    const req = film({ startSecs: 1200 })
    sink.started(req)
    // mpv lands on the key frame before.
    sink.position(req, 1198.6, 5400, closing)
    expect(saved).toEqual([])
  })

  it('takes the key frame the player landed on, some seconds before the resume point, as where it stood', () => {
    const req = film({ startSecs: 1200 })
    sink.started(req)
    // Six seconds before: the first report. Paused and closed there: nothing watched.
    sink.position(req, 1194, 5400, playing)
    sink.position(req, 1194.5, 5400, closing)
    expect(saved).toEqual([])
    // Up to thirty seconds before is a landing.
    sink.started(req)
    sink.position(req, 1170, 5400, closing)
    expect(saved).toEqual([])
    // Further back is not: the person went back, and that is saved.
    sink.started(req)
    sink.position(req, 1169, 5400, closing)
    expect(saved.map((s) => s.positionSecs)).toEqual([1169])
    saved.length = 0
    // Only the first report is a landing: going back later is the person's doing.
    sink.started(req)
    sink.position(req, 1201, 5400, playing)
    sink.position(req, 1190, 5400, closing)
    expect(saved.map((s) => s.positionSecs)).toEqual([1190])
  })

  it('waits for the landing when the player first says the start of the file', () => {
    const req = film({ startSecs: 1200 })
    sink.started(req)
    // Before its start seek has landed the player reports 0, twice; then the key frame.
    sink.position(req, 0, 5400, playing)
    sink.position(req, 0.4, 5400, playing)
    sink.position(req, 1194, 5400, playing)
    // Closed there at once: nothing was watched, nothing is dated now.
    sink.position(req, 1194.2, 5400, closing)
    expect(saved).toEqual([])
    // Once something watched is saved, a place a little before it is no landing.
    sink.started(req)
    sink.position(req, 600, 5400, playing)
    sink.position(req, 598, 5400, closing)
    expect(saved.map((s) => s.positionSecs)).toEqual([600, 598])
  })

  it('does not take a film for another that stood at the same second', () => {
    const one = film({ startSecs: 1200 })
    // A report for another film than the one opened last (same second) is saved, whether
    // it differs by its number, its source or its kind. The film is opened anew each time:
    // what was just saved would otherwise be the one compared with.
    sink.started(one)
    sink.position(film({ streamId: 8 }), 1200, 5400, closing)
    expect(saved).toHaveLength(1)
    sink.started(one)
    sink.position(film({ sourceId: 'other' }), 1200, 5400, closing)
    expect(saved).toHaveLength(2)
    sink.started(one)
    sink.position(film({ mediaKind: 'series' }), 1200, 5400, closing)
    expect(saved).toHaveLength(3)
  })

  it('counts as the same place only what is closer than two seconds', () => {
    const req = film({ startSecs: 1200 })
    sink.started(req)
    sink.position(req, 1201.9, 5400, playing)
    expect(saved).toEqual([])
    sink.position(req, 1202, 5400, playing)
    expect(saved.map((s) => s.positionSecs)).toEqual([1202])
    // Ten seconds would swallow every ordinary report of a film being watched.
    sink.position(req, 1211, 5400, playing)
    expect(saved.map((s) => s.positionSecs)).toEqual([1202, 1211])
  })

  it('saves what was watched, forwards or after a jump back', () => {
    const req = film({ startSecs: 1200 })
    sink.started(req)
    sink.position(req, 1210, 5400, playing)
    sink.position(req, 1220, 5400, playing)
    sink.position(req, 600, 5400, closing)
    expect(saved.map((s) => s.positionSecs)).toEqual([1210, 1220, 600])
  })

  it('saves the end of the file wherever the player stood', () => {
    const req = film({ startSecs: 5399 })
    sink.started(req)
    sink.position(req, 5399, 5400, { ended: true, final: true })
    expect(saved).toEqual([{ itemId: 7, positionSecs: 0, watched: true }])
  })

  it('does not take another film for the one that stood there', () => {
    sink.started(film())
    sink.position(film(), 1200, 5400, playing)
    const other = film({ streamId: 8 })
    sink.started(other)
    sink.position(other, 1200, 5400, closing)
    expect(saved.map((s) => s.itemId)).toEqual([7, 8])
  })
})
