/**
 * The player reports where a movie / episode was stopped (watch progress), so
 * it can be resumed. These are the cases that would save a wrong position.
 */
import { EventEmitter } from 'events'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

type FakeProc = EventEmitter & {
  pid: number
  exitCode: number | null
  killed: boolean
  kill: ReturnType<typeof vi.fn>
  stderr: EventEmitter & { setEncoding: () => void }
}
type FakeIpcT = EventEmitter & { commands: unknown[][] }
const h = vi.hoisted(() => ({
  procs: [] as FakeProc[],
  ipcs: [] as FakeIpcT[],
  /** When set, IPC connect waits for this promise (mpv socket not up yet). */
  connectGate: null as Promise<void> | null
}))

vi.mock('electron', () => ({ app: { getAppPath: () => '/app' } }))
vi.mock('../../src/main/player/mpvBinary', () => ({ resolveMpvBinary: () => 'mpv' }))
vi.mock('../../src/main/log/logger', () => ({
  appLog: { info: vi.fn(), warn: vi.fn(), error: vi.fn() }
}))
vi.mock('../../src/main/xtream', () => ({
  getXtreamClient: () => ({
    buildLiveUrl: (id: number) => `http://panel/live/u/p/${id}.ts`,
    buildMovieUrl: (id: number) => `http://panel/movie/u/p/${id}.mkv`,
    buildEpisodeUrl: (id: number) => `http://panel/series/u/p/${id}.mkv`,
    buildTimeshiftUrl: () => 'http://panel/timeshift/1.ts',
    close: async () => undefined
  })
}))
vi.mock('child_process', () => ({
  spawn: vi.fn(() => {
    const p = new EventEmitter() as FakeProc
    p.pid = 1000 + h.procs.length
    p.exitCode = null
    p.killed = false
    p.kill = vi.fn(() => {
      p.killed = true
      return true
    })
    p.stderr = Object.assign(new EventEmitter(), { setEncoding: () => undefined })
    h.procs.push(p)
    return p
  })
}))
vi.mock('../../src/main/player/mpvIpc', async () => {
  const { EventEmitter: EE } = await import('events')
  class FakeIpc extends EE {
    commands: unknown[][] = []
    constructor() {
      super()
      h.ipcs.push(this)
    }
    connect = async (): Promise<void> => {
      if (h.connectGate) await h.connectGate
    }
    command = async (args: unknown[]): Promise<unknown> => {
      this.commands.push(args)
      return null
    }
    setProperty = async (name: string, value: unknown): Promise<unknown> => {
      this.commands.push(['set_property', name, value])
      return null
    }
    getProperty = async (): Promise<unknown> => null
    observeProperty = async (): Promise<unknown> => null
    isConnected = (): boolean => true
    dispose = vi.fn()
  }
  return { MpvIpc: FakeIpc }
})

import { PlayerController } from '../../src/main/player/PlayerController'
import { connectionLock } from '../../src/main/lock/ConnectionLock'

import type { PlaybackProgressSink } from '../../src/main/player/progressTracker'
import type { PlayRequest } from '../../src/shared'

const MOVIE: PlayRequest = { kind: 'stream', mediaKind: 'movie', streamId: 7, containerExtension: 'mkv', title: 'Film A' }
const OTHER: PlayRequest = { kind: 'stream', mediaKind: 'movie', streamId: 8, containerExtension: 'mkv', title: 'Film B' }

describe('PlayerController — watch progress', () => {
  let player: PlayerController
  let reports: { id: number | undefined; pos: number; dur: number | null; ended: boolean; final: boolean }[]
  let started: (number | undefined)[]

  const playing = (ipc: FakeIpcT, pos: number, dur = 6000): void => {
    ipc.emit('property-change', { name: 'pause', data: false })
    ipc.emit('property-change', { name: 'duration', data: dur })
    ipc.emit('property-change', { name: 'time-pos', data: pos - 1 })
    ipc.emit('property-change', { name: 'time-pos', data: pos })
  }

  beforeEach(() => {
    vi.useFakeTimers()
    h.procs.length = 0
    h.ipcs.length = 0
    connectionLock.reset()
    reports = []
    started = []
    const sink: PlaybackProgressSink = {
      started: (req) => started.push(req.streamId),
      position: (req, pos, dur, opts) => reports.push({ id: req.streamId, pos, dur, ...opts })
    }
    player = new PlayerController()
    player.attachProgress(sink)
  })
  afterEach(async () => {
    player.disposeForShutdown()
    vi.useRealTimers()
  })

  it('reports the position when the user stops', async () => {
    await player.play(MOVIE)
    playing(h.ipcs[0], 2592)
    reports.length = 0
    await player.stop()
    expect(reports).toEqual([{ id: 7, pos: 2592, dur: 6000, ended: false, final: true }])
  })

  it('reports periodically while playing (not on every tick)', async () => {
    await player.play(MOVIE)
    const ipc = h.ipcs[0]
    playing(ipc, 100)
    const first = reports.length
    ipc.emit('property-change', { name: 'time-pos', data: 101 })
    expect(reports).toHaveLength(first)
    await vi.advanceTimersByTimeAsync(10_000)
    ipc.emit('property-change', { name: 'time-pos', data: 111 })
    expect(reports.at(-1)).toMatchObject({ id: 7, pos: 111, final: false })
  })

  it('reports the end of the file once, as ended', async () => {
    await player.play(MOVIE)
    const ipc = h.ipcs[0]
    playing(ipc, 5990)
    reports.length = 0
    ipc.emit('property-change', { name: 'eof-reached', data: true })
    await player.stop() // the bar closing afterwards must not report again
    expect(reports).toEqual([{ id: 7, pos: 5990, dur: 6000, ended: true, final: true }])
  })

  it('no longer holds a local file once it has ended (the Bibliothèque may delete it)', async () => {
    await player.play({ kind: 'local', filePath: '/dl/Films/a.mkv', mediaKind: 'movie', streamId: 7, title: 'A' })
    const ipc = h.ipcs[0]
    playing(ipc, 100)
    expect(player.currentLocalFile()).toBe('/dl/Films/a.mkv')
    ipc.emit('property-change', { name: 'eof-reached', data: true })
    expect(player.currentLocalFile()).toBeNull()
  })

  it('never saves the previous film’s position under the next one', async () => {
    await player.play(MOVIE)
    playing(h.ipcs[0], 2592)
    await player.play(OTHER) // stops A (reported), starts B
    expect(player.getStatus().positionSecs).toBe(0)
    reports.length = 0
    await player.stop() // B stopped before mpv reported any position
    expect(reports).toEqual([])
  })

  it('starts mpv at the resume position', async () => {
    const { spawn } = await import('child_process')
    await player.play({ ...MOVIE, startSecs: 2587.6 })
    const args = vi.mocked(spawn).mock.calls.at(-1)?.[1] as string[]
    expect(args).toContain('--start=2587')
  })

  it('keeps a playback error on screen when the failed mpv then exits', async () => {
    await player.play(MOVIE)
    h.ipcs[0].emit('end-file', { reason: 'error' })
    h.procs[0].emit('exit', 0)
    await vi.advanceTimersByTimeAsync(0)
    expect(player.getStatus()).toMatchObject({ state: 'error', error: 'Erreur de lecture mpv (codec ou réseau).' })
  })

  it('announces every playback request (recent channels)', async () => {
    await player.play(MOVIE)
    expect(started).toEqual([7])
  })

  // What mpv really reports when the provider serves the start of the file and nothing at
  // the resume point (recorded): the asked position, then, with no picture to keep on
  // screen, a jump to the end of the film.
  const nothingAt = (ipc: FakeIpcT, at: number, dur = 6000): void => {
    ipc.emit('property-change', { name: 'pause', data: false })
    ipc.emit('event', { event: 'file-loaded' })
    ipc.emit('property-change', { name: 'time-pos', data: at })
    ipc.emit('property-change', { name: 'duration', data: dur })
    ipc.emit('property-change', { name: 'eof-reached', data: false })
    ipc.emit('event', { event: 'playback-restart' })
    ipc.emit('property-change', { name: 'time-pos', data: dur })
    ipc.emit('property-change', { name: 'pause', data: true })
    ipc.emit('event', { event: 'playback-restart' })
    ipc.emit('property-change', { name: 'eof-reached', data: true })
  }
  /** Nothing comes, nor when the player tries once more by itself. */
  const nothingTwice = async (ipc: FakeIpcT, at: number): Promise<void> => {
    nothingAt(ipc, at)
    expect(player.getStatus().state).toBe('reconnecting')
    await vi.advanceTimersByTimeAsync(5000)
    nothingAt(ipc, at - 2)
  }
  const tick = (ipc: FakeIpcT, ...at: number[]): void =>
    at.forEach((pos) => ipc.emit('property-change', { name: 'time-pos', data: pos }))
  /** mpv's order: it pauses by itself, then says the file is over. */
  const eof = (ipc: FakeIpcT): void => {
    ipc.emit('property-change', { name: 'pause', data: true })
    ipc.emit('property-change', { name: 'eof-reached', data: true })
  }
  const LOCAL: PlayRequest = { ...MOVIE, kind: 'local', filePath: '/dl/a.mkv' }
  const EPISODE: PlayRequest = { ...MOVIE, mediaKind: 'series', streamId: 9, seriesId: 3 }

  it.each([
    ['a film', MOVIE],
    ['an episode', EPISODE]
  ])('reports nothing for %s resumed when nothing comes', async (_what, req) => {
    await player.play({ ...req, startSecs: 3000 })
    await nothingTwice(h.ipcs[0], 3000)
    expect(player.getStatus().state).toBe('error')
    await player.stop()
    expect(reports).toEqual([])
  })

  it('does the same for a downloaded file, and does not blame the provider', async () => {
    await player.play({ ...LOCAL, startSecs: 3000 })
    nothingAt(h.ipcs[0], 3000)
    expect(player.getStatus()).toMatchObject({ state: 'error', error: expect.stringMatching(/fichier/) })
    await player.stop()
    expect(reports).toEqual([])
  })

  it('does not take a few seconds, then nothing, for the end of the film', async () => {
    await player.play({ ...EPISODE, startSecs: 3000 })
    const ipc = h.ipcs[0]
    ipc.emit('property-change', { name: 'pause', data: false })
    ipc.emit('property-change', { name: 'duration', data: 6000 })
    tick(ipc, 3000, 3001, 3002, 3003)
    eof(ipc)
    expect(player.getStatus().state).toBe('reconnecting')
    await vi.advanceTimersByTimeAsync(5000)
    ipc.emit('event', { event: 'playback-restart' })
    tick(ipc, 3001, 3002, 3003, 3004)
    eof(ipc)
    expect(player.getStatus().state).toBe('error')
    expect(reports.some((r) => r.ended)).toBe(false)
    expect(reports.at(-1)).toMatchObject({ pos: 3004 })
  })

  it('counts what was played for each title, not since the player opened', async () => {
    await player.play(EPISODE)
    playing(h.ipcs[0], 100)
    for (let p = 101; p <= 200; p++) tick(h.ipcs[0], p)
    await player.play({ ...EPISODE, streamId: 10, startSecs: 3000 })
    const ipc = h.ipcs.at(-1)!
    ipc.emit('property-change', { name: 'pause', data: false })
    ipc.emit('property-change', { name: 'duration', data: 6000 })
    tick(ipc, 3000, 3001, 3002, 3003)
    eof(ipc)
    await vi.advanceTimersByTimeAsync(5000)
    ipc.emit('event', { event: 'playback-restart' })
    tick(ipc, 3001, 3002, 3003)
    eof(ipc)
    expect(player.getStatus().state).toBe('error')
  })

  it('plays a cut channel again: the pause was mpv’s, not the person’s', async () => {
    await player.play({ ...MOVIE, mediaKind: 'live' })
    const ipc = h.ipcs[0]
    ipc.emit('property-change', { name: 'pause', data: false })
    eof(ipc)
    expect(player.getStatus().state).toBe('reconnecting')
    await vi.advanceTimersByTimeAsync(5000)
    ipc.commands.length = 0
    ipc.emit('event', { event: 'file-loaded' })
    await vi.advanceTimersByTimeAsync(0)
    expect(ipc.commands).toContainEqual(['set_property', 'pause', false])
  })

  it('gives the connection back when nothing came', async () => {
    await player.play({ ...MOVIE, startSecs: 3000 })
    expect(connectionLock.isBusy()).toBe(true)
    await nothingTwice(h.ipcs[0], 3000)
    await vi.advanceTimersByTimeAsync(0)
    expect(connectionLock.isBusy()).toBe(false)
  })

  it('is not fooled by a jump landing just short of the end', async () => {
    await player.play({ ...LOCAL, startSecs: 3000 })
    const ipc = h.ipcs[0]
    ipc.emit('property-change', { name: 'duration', data: 6000 })
    tick(ipc, 3000, 5999.9)
    expect(player.getStatus().positionSecs).toBe(3000)
  })

  it('does not end an episode opened in its credits when nothing comes', async () => {
    await player.play({ ...EPISODE, startSecs: 5600 })
    nothingAt(h.ipcs[0], 5600)
    expect(player.getStatus().state).toBe('error')
    expect(reports).toEqual([])
  })

  it('does not end a cut film whose reload gives one position and no length', async () => {
    await player.play(MOVIE)
    const ipc = h.ipcs[0]
    playing(ipc, 2900)
    for (let p = 2901; p <= 3000; p++) tick(ipc, p)
    eof(ipc)
    await vi.advanceTimersByTimeAsync(5000)
    ipc.emit('property-change', { name: 'duration', data: null })
    tick(ipc, 2998)
    eof(ipc)
    expect(player.getStatus().state).toBe('error')
    expect(reports.some((r) => r.ended)).toBe(false)
  })

  it('does not resume by itself a film the person had paused', async () => {
    await player.play(MOVIE)
    const ipc = h.ipcs[0]
    playing(ipc, 1200)
    ipc.emit('property-change', { name: 'pause', data: true })
    await vi.advanceTimersByTimeAsync(60_000)
    ipc.emit('property-change', { name: 'eof-reached', data: true })
    expect(player.getStatus().state).not.toBe('reconnecting')
  })

  it('does not count the skips of a keyboard as something played', async () => {
    await player.play({ ...MOVIE, startSecs: 3000 })
    tick(h.ipcs[0], 3000, 3005, 3015)
    await player.stop()
    expect(reports).toEqual([])
  })

  it('ends a film the person takes to its last seconds in several jumps', async () => {
    await player.play(MOVIE)
    const ipc = h.ipcs[0]
    playing(ipc, 1200)
    tick(ipc, 3000, 5998.6, 5998.7, 5998.8, 5999.9)
    eof(ipc)
    expect(player.getStatus().state).toBe('ended')
    expect(reports.at(-1)).toMatchObject({ ended: true })
  })

  it('keeps where the person jumped, near the end too, and in a file that stops there', async () => {
    await player.play(MOVIE)
    playing(h.ipcs[0], 1200)
    tick(h.ipcs[0], 3000, 5950)
    await player.stop()
    expect(reports.at(-1)).toMatchObject({ pos: 5950 })

    await player.play(LOCAL)
    const ipc = h.ipcs.at(-1)!
    playing(ipc, 1200)
    nothingAt(ipc, 4000)
    expect(player.getStatus().state).toBe('error')
    expect(reports.at(-1)).toMatchObject({ pos: 4000, ended: false })
  })

  it('leaves the end of a catch-up as it was', async () => {
    await player.play({
      ...MOVIE,
      mediaKind: 'archive',
      archive: { start: '2026-01-01 20:00:00', durationMin: 60 }
    })
    const ipc = h.ipcs[0]
    ipc.emit('property-change', { name: 'pause', data: false })
    ipc.emit('property-change', { name: 'duration', data: 3600 })
    tick(ipc, 1, 2, 3)
    eof(ipc)
    expect(player.getStatus().state).toBe('ended')
  })

  it('reports nothing for an end with no position at all', async () => {
    await player.play({ ...MOVIE, startSecs: 3000 })
    const ipc = h.ipcs[0]
    ipc.emit('property-change', { name: 'pause', data: false })
    ipc.emit('property-change', { name: 'eof-reached', data: true })
    expect(player.getStatus().state).toBe('error')
    await player.stop()
    expect(reports).toEqual([])
  })

  it('reports nothing when closed before the first picture', async () => {
    await player.play({ ...MOVIE, startSecs: 3000 })
    const ipc = h.ipcs[0]
    ipc.emit('property-change', { name: 'pause', data: false })
    ipc.emit('property-change', { name: 'duration', data: 6000 })
    ipc.emit('property-change', { name: 'time-pos', data: 3000 })
    await player.stop()
    expect(reports).toEqual([])
  })

  it('never says "ended" for it: the next episode must not start', async () => {
    const states: unknown[] = []
    player.attach(((_c: unknown, e: { state?: string }) => states.push(e.state)) as never)
    await player.play({ ...EPISODE, startSecs: 3000 })
    await nothingTwice(h.ipcs[0], 3000)
    await vi.advanceTimersByTimeAsync(0)
    expect(states).not.toContain('ended')
    expect(player.getStatus().error).toMatch(/fournisseur/)
  })

  it('keeps the place of a film cut half-way when the reload brings nothing', async () => {
    await player.play(MOVIE)
    const ipc = h.ipcs[0]
    playing(ipc, 2900)
    for (let p = 2901; p <= 3000; p++) tick(ipc, p)
    ipc.emit('property-change', { name: 'eof-reached', data: true })
    expect(player.getStatus().state).toBe('reconnecting')
    await vi.advanceTimersByTimeAsync(60_000)
    nothingAt(ipc, 2998)
    expect(player.getStatus().state).toBe('error')
    await player.stop()
    expect(reports.some((r) => r.ended || r.pos > 3001)).toBe(false)
    expect(reports.at(-1)!.pos).toBeGreaterThanOrEqual(2998)
  })

  it('keeps it too when the reload ends without a single position', async () => {
    await player.play(MOVIE)
    const ipc = h.ipcs[0]
    playing(ipc, 2900)
    for (let p = 2901; p <= 3000; p++) tick(ipc, p)
    ipc.emit('property-change', { name: 'eof-reached', data: true })
    await vi.advanceTimersByTimeAsync(60_000)
    ipc.emit('property-change', { name: 'eof-reached', data: true })
    expect(player.getStatus().state).toBe('error')
    expect(reports.at(-1)).toMatchObject({ pos: 3000, ended: false })
  })

  it('keeps the place when nothing comes where the person jumped to', async () => {
    await player.play(MOVIE)
    const ipc = h.ipcs[0]
    playing(ipc, 1200)
    await nothingTwice(ipc, 2000)
    expect(player.getStatus().state).toBe('error')
    await player.stop()
    expect(reports.some((r) => r.ended || r.pos > 2000)).toBe(false)
  })

  it('still ends a film resumed and watched to its end', async () => {
    await player.play({ ...MOVIE, startSecs: 5300 })
    const ipc = h.ipcs[0]
    playing(ipc, 5300)
    for (let p = 5301; p <= 6000; p++) ipc.emit('property-change', { name: 'time-pos', data: p })
    ipc.emit('property-change', { name: 'pause', data: true })
    ipc.emit('property-change', { name: 'eof-reached', data: true })
    expect(player.getStatus().state).toBe('ended')
    expect(reports.at(-1)).toMatchObject({ ended: true, pos: 6000 })
  })

  it('still ends a film whose person jumps to the last seconds', async () => {
    await player.play(MOVIE)
    const ipc = h.ipcs[0]
    playing(ipc, 1200)
    ipc.emit('property-change', { name: 'time-pos', data: 6000 })
    ipc.emit('property-change', { name: 'eof-reached', data: true })
    expect(reports.at(-1)).toMatchObject({ ended: true })
  })

  it('still ends a film of unknown length; one shorter than announced ends and keeps its place', async () => {
    await player.play(MOVIE)
    playing(h.ipcs[0], 3000, 0)
    h.ipcs[0].emit('property-change', { name: 'time-pos', data: 3002 })
    h.ipcs[0].emit('property-change', { name: 'eof-reached', data: true })
    expect(reports.at(-1)).toMatchObject({ ended: true })

    await player.play(OTHER)
    const ipc = h.ipcs.at(-1)!
    playing(ipc, 4700)
    for (let p = 4701; p <= 4800; p++) tick(ipc, p)
    ipc.emit('property-change', { name: 'eof-reached', data: true })
    await vi.advanceTimersByTimeAsync(60_000)
    playing(ipc, 4798) // reloaded a little before: it plays, and ends at the same place
    ipc.emit('property-change', { name: 'time-pos', data: 4800 })
    ipc.emit('property-change', { name: 'eof-reached', data: true })
    // It is over (the next episode may start), but a provider cutting twice looks the same:
    // the place is kept.
    expect(player.getStatus().state).toBe('ended')
    expect(reports.at(-1)).toMatchObject({ id: 8, pos: 4800, ended: false })
  })
})
