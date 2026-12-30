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
  blockerStarted: false,
  blockerStarts: 0,
  blockerStops: 0,
  streamHeaders: {} as Record<number, { userAgent?: string; referrer?: string }>
}))

vi.mock('electron', () => ({
  app: { getAppPath: () => '/app' },
  powerSaveBlocker: {
    start: vi.fn(() => {
      h.blockerStarted = true
      h.blockerStarts++
      return 99
    }),
    isStarted: vi.fn(() => h.blockerStarted),
    stop: vi.fn(() => {
      h.blockerStarted = false
      h.blockerStops++
    })
  }
}))
vi.mock('../../src/main/player/mpvBinary', () => ({ resolveMpvBinary: () => 'mpv' }))
vi.mock('../../src/main/log/logger', () => ({
  appLog: { info: vi.fn(), warn: vi.fn(), error: vi.fn() }
}))
vi.mock('../../src/main/m3u/m3uService', () => ({
  resolveStreamTarget: (req: { kind: string; streamId: number; containerExtension?: string }) => {
    const extra = h.streamHeaders[req.streamId] ?? {}
    const ext = req.containerExtension ?? (req.kind === 'live' ? 'ts' : 'mkv')
    return {
      url: `http://panel/${req.kind}/u/p/${req.streamId}.${ext}`,
      ...extra
    }
  }
}))
vi.mock('child_process', () => ({
  spawn: vi.fn(() => {
    const p = new EventEmitter() as FakeProc
    p.pid = 2000 + h.procs.length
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
    connect = async (): Promise<void> => undefined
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

import { spawn } from 'child_process'
import { PlayerController } from '../../src/main/player/PlayerController'
import { connectionLock } from '../../src/main/lock/ConnectionLock'
import { isPrematureVodEof, vodResumeStartSecs } from '../../src/main/player/vodReconnect'
import type { PlayRequest } from '../../src/shared'

const LIVE_A: PlayRequest = {
  kind: 'stream',
  mediaKind: 'live',
  streamId: 10,
  containerExtension: 'ts',
  title: 'TF1'
}
const LIVE_B: PlayRequest = {
  kind: 'stream',
  mediaKind: 'live',
  streamId: 11,
  containerExtension: 'ts',
  title: 'France 2'
}
const MOVIE_A: PlayRequest = {
  kind: 'stream',
  mediaKind: 'movie',
  streamId: 20,
  containerExtension: 'mkv',
  title: 'Film A'
}

describe('vodReconnect pure policy', () => {
  it('flags premature VOD EOF well before duration, ignores natural end and non-progress loops', () => {
    expect(
      isPrematureVodEof({
        isVodStream: true,
        hadPlayed: true,
        lastPaused: false,
        positionSecs: 1200,
        durationSecs: 6000,
        resumedAtSecs: null,
        attempts: 0
      })
    ).toBe(true)

    // Within final 1% (5950 / 6000 → 50s remaining <= 60s margin): natural end
    expect(
      isPrematureVodEof({
        isVodStream: true,
        hadPlayed: true,
        lastPaused: false,
        positionSecs: 5950,
        durationSecs: 6000,
        resumedAtSecs: null,
        attempts: 0
      })
    ).toBe(false)

    // Ended again right where a previous reconnect resumed: file really ends here
    expect(
      isPrematureVodEof({
        isVodStream: true,
        hadPlayed: true,
        lastPaused: false,
        positionSecs: 1201,
        durationSecs: 6000,
        resumedAtSecs: 1198,
        attempts: 1
      })
    ).toBe(false)

    expect(vodResumeStartSecs(1200.7)).toBe(1198)
    expect(vodResumeStartSecs(1)).toBe(0)
  })
})

describe('PlayerController — screen targeting, reuse on zap, VOD reconnect, keep-awake & M3U headers', () => {
  let player: PlayerController

  beforeEach(() => {
    vi.useFakeTimers()
    h.procs.length = 0
    h.ipcs.length = 0
    h.blockerStarted = false
    h.blockerStarts = 0
    h.blockerStops = 0
    h.streamHeaders = {}
    vi.mocked(spawn).mockClear()
    connectionLock.reset()
    player = new PlayerController()
  })

  afterEach(() => {
    player.disposeForShutdown()
    vi.useRealTimers()
  })

  it('pins mpv to the monitor hosting the app window and forwards M3U HTTP headers', async () => {
    player.attachDisplayProvider(() => 1)
    h.streamHeaders[10] = {
      userAgent: 'CustomAgent/2.0',
      referrer: 'https://broadcaster.example/live'
    }

    await player.play(LIVE_A)
    const args = vi.mocked(spawn).mock.calls[0]?.[1] as string[]
    expect(args).toContain('--screen=1')
    expect(args).toContain('--fs-screen=1')
    expect(args).toContain('--user-agent=CustomAgent/2.0')
    expect(args).toContain('--referrer=https://broadcaster.example/live')
  })

  it('reuses the same mpv window when zapping live channels and respawns when switching live → VOD', async () => {
    h.streamHeaders[11] = {
      userAgent: 'ChanB-Agent',
      referrer: 'https://chanb.example/'
    }
    await player.play(LIVE_A)
    expect(h.procs).toHaveLength(1)
    const ipc = h.ipcs[0]!

    // Zap Live A → Live B: reuses the SAME mpv process via stop + loadfile
    await player.play(LIVE_B)
    expect(h.procs).toHaveLength(1)
    expect(h.procs[0]!.kill).not.toHaveBeenCalled()
    expect(ipc.commands).toContainEqual(['stop'])
    expect(ipc.commands).toContainEqual(['set_property', 'user-agent', 'ChanB-Agent'])
    expect(ipc.commands).toContainEqual(['set_property', 'referrer', 'https://chanb.example/'])
    expect(ipc.commands).toContainEqual(['loadfile', 'http://panel/live/u/p/11.ts', 'replace'])
    expect(connectionLock.current()).toBe('playback')

    // Playback restart transitions reused window from loading → playing
    ipc.emit('event', { event: 'playback-restart' })
    expect(player.getStatus().state).toBe('playing')

    // Switch Live → Movie: respawns a fresh mpv process (different live/VOD profile)
    await player.play(MOVIE_A)
    expect(h.procs).toHaveLength(2)
  })

  it('auto-reconnects a VOD stream on premature EOF at position - 2s and avoids infinite loops', async () => {
    await player.play(MOVIE_A)
    const ipc = h.ipcs[0]!
    ipc.emit('property-change', { name: 'pause', data: false })
    ipc.emit('property-change', { name: 'duration', data: 6000 })
    for (let p = 1100; p <= 1200; p++) ipc.emit('property-change', { name: 'time-pos', data: p })

    // Server drops socket mid-movie → mpv (--keep-open=yes) emits pause=true then eof-reached
    ipc.emit('property-change', { name: 'pause', data: true })
    ipc.emit('property-change', { name: 'eof-reached', data: true })
    await vi.advanceTimersByTimeAsync(0)
    expect(player.getStatus().state).toBe('reconnecting')
    expect(ipc.commands).toContainEqual(['stop'])

    // Backoff elapses → reloads in place starting at 1198s and unpauses cleanly
    await vi.advanceTimersByTimeAsync(2500)
    expect(ipc.commands).toContainEqual(['set_property', 'start', '1198'])
    expect(ipc.commands).toContainEqual(['set_property', 'pause', false])
    expect(ipc.commands).toContainEqual(['loadfile', 'http://panel/movie/u/p/20.mkv', 'replace'])
    expect(h.procs).toHaveLength(1)

    ipc.emit('event', { event: 'file-loaded' })
    ipc.emit('event', { event: 'playback-restart' })
    expect(player.getStatus().state).toBe('playing')

    // If it immediately hits EOF again right at 1200s (no progress past 1198+5), treat as real end
    ipc.emit('property-change', { name: 'time-pos', data: 1198 })
    ipc.emit('property-change', { name: 'time-pos', data: 1200 })
    ipc.emit('end-file', { reason: 'eof' })
    expect(player.getStatus().state).toBe('ended')
  })

  it('fails immediately on a broken VOD opened via window reuse (no premature playing/retry loop)', async () => {
    const MOVIE_BROKEN: PlayRequest = {
      kind: 'stream',
      mediaKind: 'movie',
      streamId: 21,
      containerExtension: 'mkv',
      title: 'Film Cassé'
    }
    await player.play(MOVIE_A)
    const ipc = h.ipcs[0]!
    ipc.emit('property-change', { name: 'pause', data: false })
    await player.pause()
    expect(player.getStatus().state).toBe('paused')

    // Switch to broken Movie B reusing the same mpv window
    await player.play(MOVIE_BROKEN)
    expect(player.getStatus().state).toBe('loading')
    // Stale pause=false before load must not flip to playing/hadPlayed
    ipc.emit('property-change', { name: 'pause', data: false })
    expect(player.getStatus().state).toBe('loading')

    // Broken URL fails → immediate error, zero VOD retries
    ipc.emit('end-file', { reason: 'error' })
    await vi.advanceTimersByTimeAsync(10_000)
    expect(player.getStatus().state).toBe('error')
    expect(h.procs).toHaveLength(1)
  })

  it('cancels pending VOD reconnect timer if mpv crashes mid-backoff (no ghost respawn)', async () => {
    await player.play(MOVIE_A)
    const ipc = h.ipcs[0]!
    ipc.emit('property-change', { name: 'pause', data: false })
    ipc.emit('property-change', { name: 'duration', data: 6000 })
    ipc.emit('property-change', { name: 'time-pos', data: 1200 })

    // Trigger VOD reconnect backoff
    ipc.emit('end-file', { reason: 'eof' })
    expect(player.getStatus().state).toBe('reconnecting')

    // mpv crashes before the backoff timer fires
    h.procs[0]!.exitCode = 1
    h.procs[0]!.emit('exit', 1)
    await vi.advanceTimersByTimeAsync(20_000)
    expect(player.getStatus().state).toBe('error')
    expect(h.procs).toHaveLength(1) // no ghost respawn
  })

  it('holds display-sleep blocker while playing and releases it on pause / stop', async () => {
    await player.play(MOVIE_A)
    expect(h.blockerStarted).toBe(true)

    h.ipcs[0]!.emit('property-change', { name: 'pause', data: false })
    expect(h.blockerStarted).toBe(true)

    await player.pause()
    expect(h.blockerStarted).toBe(false)

    await player.resume()
    expect(h.blockerStarted).toBe(true)

    await player.stop()
    expect(h.blockerStarted).toBe(false)
    expect(h.blockerStarts).toBeGreaterThanOrEqual(2)
    expect(h.blockerStops).toBeGreaterThanOrEqual(2)
  })
})
