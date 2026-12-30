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

  it('saves nothing when a film opened at its resume position is closed at once', () => {
    const req = film({ startSecs: 1200 })
    sink.started(req)
    // mpv lands on the key frame before.
    sink.position(req, 1198.6, 5400, closing)
    expect(saved).toEqual([])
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
