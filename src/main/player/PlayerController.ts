/**
 * PlayerController — Étape 4. Drives the real mpv binary to play either a
 * locally downloaded file or a live provider stream, exposing the typed player
 * IPC contract and pushing position/state events to the renderer.
 *
 * KEY DESIGN DECISIONS
 *
 * 1. Driving mpv: we talk to mpv over its JSON IPC channel directly (see
 *    MpvIpc) rather than via `node-mpv`. Direct socket control is the same code
 *    on Windows (named pipe) and POSIX (unix socket), needs no extra dependency,
 *    and gives precise control over the process lifecycle and property
 *    observation — which is what makes orphan-free, robust playback reliable.
 *
 * 2. Video surface: mpv renders in its OWN dedicated video window (NOT embedded
 *    via `--wid`). Embedding into the Electron HWND is unreliable on
 *    Electron/Windows — Chromium's GPU compositor repaints the whole window over
 *    mpv's child window, giving sound but a black rectangle, and an embedded mpv
 *    window cannot go fullscreen. A standalone mpv window with its native OSC +
 *    default key bindings enabled fixes the black video, fullscreen, and
 *    subtitle/audio track switching. The app's chrome still drives mpv over IPC
 *    (play/pause/seek/volume/fullscreen + cycle sub/audio); the renderer shows a
 *    "playing in the video window" state instead of a fake in-app surface.
 *
 * 3. Connection lock:
 *    - 'stream': acquires connectionLock.acquire('playback') BEFORE opening the
 *      provider URL, so download-engineer pauses its transfer (playback has
 *      priority). The lock is released on stop/error/end-of-file.
 *    - 'local': plays an on-disk file; it does NOT touch the connection lock
 *      (offline playback consumes no provider connection), so downloads may
 *      continue in parallel.
 *
 * 4. Lifecycle: exactly one mpv process at a time. Any new play() stops the
 *    previous session first. disposeForShutdown() is called on app quit /
 *    window close so no mpv process is ever orphaned.
 *
 * All handlers return PlayerStatus; errors are surfaced as PlayerState 'error'
 * (never thrown across IPC — the IPC layer wraps anything that does throw).
 */

import { spawn, type ChildProcess } from 'child_process'
import { displayName } from '@shared/displayName'
import { mkdir } from 'fs/promises'
import { writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { dirname, join } from 'path'

import type {
  EventEmitterFn,
  FullscreenRequest,
  PlayerState,
  PlayerStatus,
  PlayRequest,
  PlaySourceKind,
  SeekRequest,
  VolumeRequest
} from '@shared/index'
import { DEFAULT_SOURCE_ID, EventChannels, type MpvRemoteKey } from '@shared/index'

import { connectionLockPool, type LockToken } from '../lock/ConnectionLock'
import { resolveStreamTarget, type StreamTarget } from '../m3u/m3uService'
import { appLog } from '../log/logger'
import { setPlaybackKeepAwake } from './keepAwake'
import { resolveMpvBinary } from './mpvBinary'
import { mpvPlatformArgs } from './mpvPlatform'
import { remoteBindings } from './remoteBindings'
import { PlayedTrack } from './playedTrack'
import { MpvIpc, type MpvEndFile, type MpvPropertyChange } from './mpvIpc'
import type { PlaybackProgressSink } from './progressTracker'
import {
  canRetryVodError,
  isPrematureVodEof,
  VOD_EARLY_EOF_PROGRESS_SECS,
  VOD_RECONNECT_MAX_ATTEMPTS,
  vodResumeStartSecs
} from './vodReconnect'

/** Typed emitter (shared shape from the IPC contract). */
export type PlayerEventEmitter = EventEmitterFn

/** Property observation ids (arbitrary, just need to be unique). */
const OBS = {
  timePos: 1,
  duration: 2,
  pause: 3,
  volume: 4,
  mute: 5,
  fullscreen: 6,
  eofReached: 7,
  aid: 8,
  sid: 9,
  cacheTime: 10,
  audioTrack: 11
} as const

/** ms between throttled position events to the renderer. */
const POSITION_THROTTLE_MS = 500
/** How often the position of a movie / episode is saved while it plays. */
const PROGRESS_REPORT_MS = 10_000
/** mpv (`--keep-open`) pauses by itself just before it reports the end of the file. */
const END_PAUSE_MS = 500
const STREAM_EMPTY =
  'Le fournisseur n’envoie plus rien à cet endroit. Votre position est gardée : réessayez plus tard.'
const FILE_EMPTY = 'Rien n’a pu être lu à cet endroit du fichier. Votre position est gardée.'
const ARCHIVE_UNAVAILABLE =
  'Rattrapage indisponible : le fournisseur n’a pas renvoyé l’archive de ce programme.'

/** A typed error that maps to a clear PLAYER_ERROR for the renderer. */
export class PlayerError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'PlayerError'
  }
}

export class PlayerController {
  private emit: PlayerEventEmitter = () => {}

  private proc: ChildProcess | null = null
  private ipc: MpvIpc | null = null
  private lockToken: LockToken | null = null
  private lockSourceId: string | null = null
  /** Monotonic playback sequence id; cancels superseded async play/reconnect calls. */
  private sessionId = 0
  /** Monotonic mpv process id; guards against late events from a killed mpv process. */
  private procSessionId = 0

  private status: PlayerStatus = idleStatus()
  private lastPositionEmit = 0
  /** Absolute path of the file currently being recorded (mpv stream-record). */
  private recordingPath: string | null = null
  /**
   * The request currently being played, kept so a LIVE stream can be re-opened
   * automatically after an unexpected drop. Cleared by stop()/shutdown (a user
   * stop must never trigger a reconnect).
   */
  private currentReq: PlayRequest | null = null
  /** Where watch progress is reported (wired from main/index.ts; null in tests). */
  private progress: PlaybackProgressSink | null = null
  /** Where finished manual recordings are reported (Bibliothèque). */
  private recordingSink: ((filePath: string, title: string) => void) | null = null
  /** The manual recording in progress, kept apart from recordingPath/currentReq,
   *  which are cleared before mpv has finished (teardown, reconnect, stop). */
  private manualRecording: { path: string; title: string } | null = null
  private lastProgressReport = 0
  /** Consecutive live-reconnect attempts (drives the backoff; reset on success). */
  private retryAttempt = 0
  /** Pending live-reconnect timer, if any. */
  private retryTimer: ReturnType<typeof setTimeout> | null = null
  /**
   * Per-file selections to carry across a live reconnect (a reload/respawn
   * re-runs track selection and resets pause). Only a user-chosen track id
   * (a number) is remembered; auto/none is left to mpv's defaults.
   */
  private currentAid: number | null = null
  private currentSid: number | null = null
  private lastPaused = false
  /** When the pause going on began. */
  private pausedAt = 0
  /** True once the active playback reached `playing` (gates VOD auto-reconnect). */
  private hadPlayed = false
  /** What was really played of the current film (see playedTrack.ts). */
  private readonly played = new PlayedTrack()
  /** Where the last VOD reconnect resumed (prevents looping if the file truly ends there). */
  private vodResumedAtSecs: number | null = null
  /** True while switching media in place on a reused mpv (suppresses stale pause events before load). */
  private loadingInPlace = false
  /** Tail of the current mpv process's stderr (diagnosis of unexpected stops). */
  private lastStderrTail: string[] = []
  /**
   * mpv reported end-file "quit": the user closed the video window (or pressed
   * q). Its IPC socket then closes and the process exits — that is a stop, NOT
   * a drop to reconnect (a crash never sends "quit").
   */
  private userClosedWindow = false

  /**
   * Wire the typed event emitter (called once from main/index.ts). mpv renders
   * in its own window now, so the controller no longer needs the BrowserWindow.
   */
  attach(emit: PlayerEventEmitter): void {
    this.emit = emit
  }

  // ------------------------------------------------------------- TV mode

  private tvMode = false
  /** TV mode of the current video (decided when it was launched). */
  private sessionTv = false
  private tvConfDir: string | null = null
  private focusApp: () => void = () => {}
  /** Returns the 0-based display index currently hosting the Electron window, or null. */
  private getScreenIndex: () => number | null = () => null

  /**
   * TV mode support: where to write mpv's remote-key file (the app's private
   * folder, never the shared temp folder) and how to bring the app back.
   */
  attachTvSupport(opts: {
    confDir: string
    focusApp: () => void
    getScreenIndex?: () => number | null
  }): void {
    this.tvConfDir = opts.confDir
    this.focusApp = opts.focusApp
    if (opts.getScreenIndex) this.getScreenIndex = opts.getScreenIndex
  }

  /** Optional multi-monitor helper: pin mpv to the monitor showing the app window. */
  attachDisplayProvider(fn: () => number | null): void {
    this.getScreenIndex = fn
  }

  /** Applies to the next mpv launch (the current video keeps its window). */
  setTvMode(on: boolean): void {
    this.tvMode = on
  }

  /** A key of the video window the app acts on (`script-message tv2026 <action>`). */
  async handleRemote(action: string): Promise<void> {
    appLog.info('player', `Télécommande : ${action}`)
    if (action === 'back') await this.stopFromUser()
    else if (action === 'next' || action === 'previous') {
      this.emit(EventChannels.PLAYER_REMOTE, { action })
    }
  }

  /** TV mode: an alert needs the user — the app goes in front of the video. */
  async bringAppToFront(): Promise<void> {
    if (!this.sessionTv) return
    await this.ipc?.setProperty('ontop', false).catch(() => undefined)
    this.focusApp()
  }

  /**
   * TV mode: the alert was answered and the video goes on — back in front.
   * (Windows does not let the app give mpv the keyboard: the app relays the
   * remote's keys, see relayKey.)
   */
  async restoreVideoToFront(): Promise<void> {
    if (!this.sessionTv) return
    await this.ipc?.setProperty('ontop', true).catch(() => undefined)
  }

  /** TV mode: a remote key pressed while the app had the focus, replayed in mpv. */
  async relayKey(key: MpvRemoteKey): Promise<void> {
    await this.ipc?.command(['keypress', key]).catch(() => undefined)
  }

  /** The user left the video: stop, and in TV mode give the screen back to the app. */
  async stopFromUser(): Promise<PlayerStatus> {
    const tv = this.sessionTv
    const status = await this.stop()
    if (tv) this.focusApp()
    return status
  }

  private writeRemoteConf(live: boolean): string | null {
    if (!this.tvConfDir) return null
    const path = join(this.tvConfDir, `mpv-remote-${live ? 'live' : 'vod'}.conf`)
    try {
      writeFileSync(path, remoteBindings(live).join('\n') + '\n', 'utf8')
      return path
    } catch (e) {
      appLog.warn('player', `Touches de la télécommande non écrites : ${String(e)}`)
      return null
    }
  }

  /** Wire the watch-progress store (resume positions, recent channels). */
  /** Local file being played, or null (the Bibliothèque must not delete it). */
  currentLocalFile(): string | null {
    // Only while mpv holds it: an ended or failed file may be deleted.
    const holding = ['loading', 'reconnecting', 'playing', 'paused'].includes(this.status.state)
    return holding && this.currentReq?.kind === 'local' ? (this.currentReq.filePath ?? null) : null
  }

  /** Reports each finished manual recording (wired to the Bibliothèque). */
  attachRecordingSink(sink: (filePath: string, title: string) => void): void {
    this.recordingSink = sink
  }

  /** A manual recording ended (any path): report it once. */
  private endManualRecording(): void {
    const rec = this.manualRecording
    this.manualRecording = null
    if (rec) this.recordingSink?.(rec.path, rec.title)
  }

  attachProgress(sink: PlaybackProgressSink): void {
    this.progress = sink
  }

  /**
   * Report the current position of a movie / episode to the progress store.
   * Throttled while playing; `final` forces it (stop, end, crash). Must run
   * BEFORE `currentReq` is cleared. Never throws: progress is a nicety.
   */
  private trackProgress(final: boolean, ended = false): void {
    const req = this.currentReq
    // Nothing played: neither its place nor « Vu » may change.
    if (!this.progress || !req || !this.played.any) return
    const now = Date.now()
    if (!final && now - this.lastProgressReport < PROGRESS_REPORT_MS) return
    this.lastProgressReport = now
    try {
      this.progress.position(req, this.status.positionSecs, this.status.durationSecs, { ended, final })
    } catch (e) {
      appLog.warn('player', `Progression non enregistrée : ${describeError(e)}`)
    }
  }

  /** Current snapshot of the player state. */
  getStatus(): PlayerStatus {
    return { ...this.status }
  }

  // ---------------------------------------------------------------- play()

  /**
   * True when the currently running mpv window can be reused directly via
   * `loadfile` (same TV/desktop window mode and same live-vs-VOD profile, so
   * zapping channels or switching episodes stays instant on the same monitor).
   */
  private canReuseFor(req: PlayRequest): boolean {
    if (!this.canReloadInPlace()) return false
    if (this.tvMode !== this.sessionTv) return false
    const prevIsLive = this.currentReq?.mediaKind === 'live'
    const nextIsLive = req.mediaKind === 'live'
    return this.currentReq !== null && prevIsLive === nextIsLive
  }

  /**
   * Start playback of a local file or a provider stream. When a compatible mpv
   * window is already open (e.g. channel zapping or next episode), reloads in
   * place via `loadfile` to keep the window/monitor and avoid flicker;
   * otherwise stops the previous session and spawns a fresh mpv.
   */
  async play(req: PlayRequest): Promise<PlayerStatus> {
    // Resolve the binary up-front so "mpv introuvable" is a clean error.
    const binary = resolveMpvBinary()
    if (!binary) {
      return this.toError(
        process.platform === 'win32'
          ? 'Lecteur mpv introuvable. Le binaire mpv (resources/bin/win/mpv.exe) est ' +
              'absent et mpv n’est pas dans le PATH.'
          : 'Lecteur mpv introuvable. Installe-le avec ton gestionnaire de paquets ' +
              '(Ubuntu/Debian : sudo apt install mpv), puis relance la lecture.'
      )
    }

    // Claim the session sequence BEFORE any `await` so a rapid subsequent play()
    // or stop() always supersedes this call cleanly.
    const session = ++this.sessionId
    const reuseWindow = this.canReuseFor(req)

    // Cancel any pending reconnect, save previous progress, and clear currentReq
    // BEFORE awaiting IPC/teardown so no late eof/error from the previous media
    // can re-arm retryTimer mid-switch.
    this.clearRetryTimer()
    if (this.status.state !== 'ended' && this.status.state !== 'idle') this.trackProgress(true)
    this.currentReq = null
    this.retryAttempt = 0
    this.hadPlayed = false
    this.vodResumedAtSecs = null

    if (reuseWindow) {
      this.loadingInPlace = true
      if (this.recordingPath || this.status.recording) {
        await this.ipc?.setProperty('stream-record', '').catch(() => undefined)
        this.recordingPath = null
        this.endManualRecording()
        this.status.recording = false
        this.status.recordingPath = null
      }
      // Ask mpv to close its current provider socket BEFORE opening the next stream
      // (critical for single-connection panels).
      await this.ipc?.command(['stop']).catch(() => undefined)
      if (session !== this.sessionId) return this.getStatus()
    } else {
      this.loadingInPlace = false
      // Stop any previous session (releases its lock, kills its process) without
      // bumping `sessionId` past the one we just claimed.
      if (this.proc || this.ipc || this.lockToken) {
        await this.teardown()
      }
      if (session !== this.sessionId) return this.getStatus()
    }

    this.userClosedWindow = false
    // TV mode is fixed for this video: switching the mode while it plays does
    // not turn a desktop mpv window into a TV one (keys, on top, focus).
    this.sessionTv = this.tvMode
    appLog.info(
      'player',
      `Lecture demandée : ${req.mediaKind ?? 'movie'} « ${req.title ?? '?'} » (${req.kind})${
        reuseWindow ? ' [fenêtre réutilisée]' : ''
      }`
    )
    // Remember the request so a drop can auto-reconnect; reset carried-over
    // track/pause selections for this fresh playback.
    this.currentReq = req
    this.played.reset()
    this.currentAid = null
    this.currentSid = null
    this.lastPaused = false
    try {
      this.progress?.started(req)
    } catch (e) {
      appLog.warn('player', `Chaîne récente non enregistrée : ${describeError(e)}`)
    }
    this.setState('loading', {
      source: req.kind,
      title: req.title ?? null,
      // New media: never carry the previous one's position (it would be saved
      // as this one's watch progress if playback stopped before the first tick).
      positionSecs: 0,
      durationSecs: null,
      // New media: forget the previous one's buffer and audio track.
      bufferedSecs: null,
      audioTrack: null
    })

    let target: StreamTarget
    let token: LockToken | null
    let tokenSourceId: string | null
    try {
      ;({ target, token, sourceId: tokenSourceId } = await this.resolveSource(req, reuseWindow))
    } catch (e) {
      if (session !== this.sessionId) return this.getStatus()
      this.loadingInPlace = false
      if (reuseWindow) await this.teardown()
      return this.toError(describeError(e))
    }
    // A newer play() or a stop may have superseded us while waiting for the
    // connection: give it back (else the download queue stays paused).
    if (session !== this.sessionId) {
      if (token && token !== this.lockToken) {
        connectionLockPool.forSource(tokenSourceId).release(token)
      }
      return this.getStatus()
    }
    if (req.kind === 'local' && this.lockToken) {
      this.releaseLock()
    } else if (token) {
      if (this.lockToken && this.lockToken !== token) {
        this.releaseLock()
      }
      this.lockToken = token
      this.lockSourceId = tokenSourceId
    }

    if (reuseWindow && this.canReloadInPlace()) {
      try {
        await this.loadInPlace(this.ipc!, target, req)
        return this.getStatus()
      } catch (e) {
        if (session !== this.sessionId) return this.getStatus()
        this.loadingInPlace = false
        appLog.warn(
          'player',
          `Réutilisation de la fenêtre mpv échouée (${describeError(e)}), relance d’une nouvelle fenêtre`
        )
        this.killMpv()
      }
    }

    this.loadingInPlace = false
    try {
      await this.spawnMpv(binary, target, req, session)
      return this.getStatus()
    } catch (e) {
      if (session !== this.sessionId) return this.getStatus()
      await this.teardown()
      return this.toError(describeError(e))
    }
  }

  private releaseLock(): void {
    if (this.lockToken) {
      connectionLockPool.forSource(this.lockSourceId ?? DEFAULT_SOURCE_ID).release(this.lockToken)
      this.lockToken = null
      this.lockSourceId = null
    }
  }

  /**
   * Resolve the media target (URL/path + optional M3U HTTP headers). For
   * 'stream' this acquires the connection lock (or reuses the already-held lock
   * when zapping in place on the same connection) BEFORE opening the provider URL.
   */
  private async resolveSource(
    req: PlayRequest,
    reuseExistingLock = false
  ): Promise<{ target: StreamTarget; token: LockToken | null; sourceId: string | null }> {
    if (req.kind === 'local') {
      if (!req.filePath || req.filePath.trim() === '') {
        throw new PlayerError('Aucun fichier local fourni pour la lecture.')
      }
      // Local playback consumes no provider connection — do NOT take the lock.
      return { target: { url: req.filePath }, token: null, sourceId: null }
    }

    const sourceId = req.sourceId ?? DEFAULT_SOURCE_ID
    // stream: acquire the connection lock BEFORE opening the provider URL.
    const target = this.streamTarget(req)
    if (reuseExistingLock && this.lockToken && this.lockSourceId === sourceId) {
      return { target, token: this.lockToken, sourceId }
    }
    // Playback priority: acquiring 'playback' makes download-engineer pause its
    // active transfer on that same connection if no free slot remains.
    const token = await connectionLockPool.forSource(sourceId).acquire('playback')
    return { target, token, sourceId }
  }

  /**
   * Build/resolve the canonical (unsigned) provider URL + optional M3U HTTP
   * headers. mpv follows 302s itself (we never cache signed URLs). Pure lookup
   * only — does NOT touch the connection lock.
   */
  private streamTarget(req: PlayRequest): StreamTarget {
    if (typeof req.streamId !== 'number') {
      throw new PlayerError('streamId manquant pour la lecture en streaming.')
    }
    const kind =
      req.mediaKind === 'live'
        ? 'live'
        : req.mediaKind === 'archive'
          ? 'archive'
          : req.mediaKind === 'series'
            ? 'series'
            : 'movie'
    if (kind === 'archive' && !req.archive) {
      throw new PlayerError('Programme à revoir manquant.')
    }
    return resolveStreamTarget({
      sourceId: req.sourceId,
      kind,
      streamId: req.streamId,
      containerExtension: req.containerExtension,
      archive: req.archive
    })
  }

  /** Apply per-file runtime options and load the next media into the running mpv. */
  private async loadInPlace(ipc: MpvIpc, target: StreamTarget, req: PlayRequest): Promise<void> {
    const winTitle = req.title ? `TV2026 — ${displayName(req.title)}` : 'TV2026'
    const startProp =
      typeof req.startSecs === 'number' && req.startSecs > 0
        ? String(Math.floor(req.startSecs))
        : 'none'
    await ipc.setProperty('title', winTitle).catch(() => undefined)
    await ipc.setProperty('user-agent', target.userAgent ?? 'tv2026').catch(() => undefined)
    await ipc.setProperty('referrer', target.referrer ?? '').catch(() => undefined)
    // Reset track overrides from the previous media so zapping starts clean.
    await ipc.setProperty('aid', 'auto').catch(() => undefined)
    await ipc.setProperty('sid', 'auto').catch(() => undefined)
    await ipc.setProperty('start', startProp).catch(() => undefined)
    // Do NOT unpause before loadfile: pause is synced once `file-loaded` fires
    // in restorePrefs(), avoiding a premature `loading → playing` transition on
    // a broken URL.
    await ipc.command(['loadfile', target.url, 'replace'])
  }

  // ---------------------------------------------------------------- spawn

  private async spawnMpv(
    binary: string,
    target: StreamTarget,
    req: PlayRequest,
    session: number
  ): Promise<void> {
    const procSession = ++this.procSessionId
    const ipcPath = makeIpcPath()
    const args = this.buildMpvArgs(ipcPath, target, req)
    this.userClosedWindow = false

    const child = spawn(binary, args, {
      stdio: ['ignore', 'ignore', 'pipe'],
      windowsHide: false
    })
    this.proc = child
    appLog.info('player', `mpv lancé (pid ${child.pid ?? '?'}) pour « ${req.title ?? '?'} »`)

    // Keep the tail of mpv's stderr: when playback stops unexpectedly, these
    // lines are usually the only clue WHY (codec abort, HTTP error, EOF cause).
    const stderrTail: string[] = []
    this.lastStderrTail = stderrTail
    child.stderr?.setEncoding('utf8')
    child.stderr?.on('data', (chunk: string) => {
      for (const raw of chunk.split('\n')) {
        const line = raw.trim()
        if (!line) continue
        stderrTail.push(line.slice(0, 300))
        if (stderrTail.length > 12) stderrTail.shift()
      }
    })

    child.on('error', (err) => {
      // Spawn-level failure (e.g. binary vanished) — only act on live mpv process.
      if (procSession !== this.procSessionId) return
      appLog.error('player', `Échec du lancement de mpv : ${err.message}`)
      void this.teardown()
      this.toError(`Échec du lancement de mpv: ${err.message}`)
    })
    child.on('exit', (code) => {
      if (procSession !== this.procSessionId) return
      // mpv exited on its own (user closed window, crash, codec abort).
      if (code !== null && code !== 0) {
        appLog.error(
          'player',
          `mpv s’est arrêté seul (code ${code})${stderrTail.length ? ` — stderr : ${stderrTail.join(' | ')}` : ''}`
        )
      } else {
        appLog.info('player', `mpv terminé (code ${code ?? '?'})`)
      }
      void this.handleExit(code)
    })

    // Connect to mpv's IPC endpoint (created shortly after spawn).
    const ipc = new MpvIpc(ipcPath)
    this.ipc = ipc
    try {
      await ipc.connect(8000)
    } catch (e) {
      // Superseded meanwhile (stop()/new play() killed this mpv before its IPC
      // socket existed): not an error of the CURRENT playback — stay silent.
      if (session !== this.sessionId || procSession !== this.procSessionId) return
      throw new PlayerError(
        `Connexion au moteur mpv impossible: ${e instanceof Error ? e.message : String(e)}`
      )
    }
    if (session !== this.sessionId || procSession !== this.procSessionId) return

    this.wireIpc(ipc, req.kind, procSession)
    await this.observeProperties(ipc)

    // We don't flip to 'playing' here; the pause property observer drives the
    // authoritative playing/paused state once mpv starts decoding.
  }

  /**
   * Compose mpv CLI args for a STANDALONE video window (no `--wid` embedding).
   * The window carries mpv's native OSC + default key bindings so the user can
   * fullscreen (f), cycle subtitles (j/J), cycle audio (#), right-click menu,
   * etc., directly — while the app chrome drives the same actions over IPC.
   */
  private buildMpvArgs(ipcPath: string, target: StreamTarget, req: PlayRequest): string[] {
    const winTitle = req.title ? `TV2026 — ${displayName(req.title)}` : 'TV2026'
    const args = [
      `--input-ipc-server=${ipcPath}`,
      '--idle=yes', // stay alive between files / after end-file
      '--force-window=yes', // open the video window immediately
      '--keep-open=yes', // don't quit at end-of-file; we control teardown
      '--no-terminal',
      // Native UX inside mpv's own window:
      '--osc=yes', // on-screen controller
      '--input-default-bindings=yes', // f=fullscreen, j/J=subs, #=audio, etc.
      // Comfortable standalone window.
      `--title=${winTitle}`,
      '--autofit=70%',
      '--keepaspect=yes',
      // Smooth playback.
      '--hwdec=auto-safe',
      // Network resilience for streaming sources.
      '--network-timeout=30',
      `--user-agent=${target.userAgent ?? 'tv2026'}`,
      // Subtitles: prefer embedded tracks, auto-select.
      '--sub-auto=fuzzy',
      // e.g. X11 under WSL so the video window can be resized (see mpvPlatform).
      ...mpvPlatformArgs()
    ]

    if (target.referrer) {
      args.push(`--referrer=${target.referrer}`)
    }

    // Multi-monitor: pin mpv to the monitor currently showing the app window.
    const screenIdx = this.getScreenIndex()
    if (typeof screenIdx === 'number' && Number.isInteger(screenIdx) && screenIdx >= 0) {
      args.push(`--screen=${screenIdx}`, `--fs-screen=${screenIdx}`)
    }

    // Live: keep a generous demuxer cache + back-buffer (also lets a recording
    // capture some pre-roll), and ask FFmpeg's HTTP reader to auto-reconnect on
    // transient drops so a network blip doesn't end the stream. The controller
    // still reconnects at a higher level if mpv exits anyway (see reconnectLive).
    if (req.mediaKind === 'live') {
      args.push(
        '--cache=yes',
        '--demuxer-max-bytes=256MiB',
        '--demuxer-max-back-bytes=256MiB',
        '--stream-lavf-o=reconnect=1,reconnect_streamed=1,reconnect_on_network_error=1,reconnect_delay_max=5'
      )
    }

    // Carry the user's audio/window prefs across a respawn (e.g. a live
    // reconnect after mpv crashed): restore volume/mute/fullscreen as launch
    // args so there's no audible jump-to-100% or fullscreen-exit. Defaults are
    // omitted so a first play doesn't override the user's mpv.conf.
    if (this.status.volume !== 100) args.push(`--volume=${this.status.volume}`)
    if (this.status.muted) args.push('--mute=yes')
    if (this.status.fullscreen) args.push('--fullscreen=yes')
    // Resume: a launch option, so it applies as soon as the file opens (a seek
    // sent over IPC right after connecting raced with the file still loading).
    if (typeof req.startSecs === 'number' && req.startSecs > 0) {
      args.push(`--start=${Math.floor(req.startSecs)}`)
    }

    // TV mode: full screen in front, remote-control keys (see remoteBindings).
    if (this.sessionTv) {
      args.push('--fullscreen=yes', '--ontop=yes')
      const conf = this.writeRemoteConf(req.mediaKind === 'live')
      if (conf) args.push(`--input-conf=${conf}`)
    }

    args.push(target.url)
    return args
  }

  // ---------------------------------------------------------------- IPC wiring

  private wireIpc(ipc: MpvIpc, source: PlaySourceKind, procSession: number): void {
    ipc.on('property-change', (change: MpvPropertyChange) => {
      if (procSession !== this.procSessionId) return
      this.onPropertyChange(change)
    })
    ipc.on('end-file', (e: MpvEndFile) => {
      if (procSession !== this.procSessionId) return
      this.onEndFile(e)
    })
    ipc.on('close', () => {
      // IPC dropped without an exit handler firing first — treat as ended.
      if (procSession !== this.procSessionId) return
      void this.handleExit(null)
    })
    ipc.on('event', (msg: Record<string, unknown>) => {
      if (procSession !== this.procSessionId) return
      if (msg.event === 'client-message' && Array.isArray(msg.args) && msg.args[0] === 'tv2026') {
        void this.handleRemote(String(msg.args[1]))
        return
      }
      // Once a file is loaded (first play, soft reload, or respawn), re-apply the
      // per-file selections a (re)load resets: chosen audio/subtitle track + pause.
      if (msg.event === 'file-loaded') {
        this.loadingInPlace = false
        void this.restorePrefs(ipc)
      }
      // Once the first frames are up, the window has its initial size (--autofit):
      // from then on keep whatever size the user gives it. Measured: without
      // this, a live cut resets the window (unloading the video resizes the idle
      // window — an "error" cut does it before the app can react), then the
      // reload resizes it to the video again. Set at runtime, not as a launch
      // arg, so an mpv build without this option still starts.
      if (msg.event === 'playback-restart') {
        this.loadingInPlace = false
        void ipc.setProperty('auto-window-resize', false).catch(() => undefined)
      }
      // A stream loaded/reloaded IN PLACE (reused mpv) produces no fresh `pause`
      // observation, so `playback-restart` is the signal that decoding really started.
      if (
        msg.event === 'playback-restart' &&
        (this.status.state === 'reconnecting' || this.status.state === 'loading')
      ) {
        if (this.isLiveSession() || this.vodResumedAtSecs === null) this.retryAttempt = 0
        if (!this.lastPaused) this.hadPlayed = true
        this.setState(this.lastPaused ? 'paused' : 'playing')
      }
    })
    ipc.on('error', () => {
      // Logged at the socket level; non-fatal. Genuine drops surface as 'close'.
    })
    void source
  }

  /**
   * Re-apply per-file selections lost on a (re)load: the user-chosen audio and
   * subtitle track, and pause. Always syncs `pause` explicitly so a reused mpv
   * (or `--keep-open=yes` auto-pause after a VOD EOF) unpauses cleanly when
   * `!this.lastPaused`.
   */
  private async restorePrefs(ipc: MpvIpc): Promise<void> {
    if (this.currentAid !== null) await ipc.setProperty('aid', this.currentAid).catch(() => undefined)
    if (this.currentSid !== null) await ipc.setProperty('sid', this.currentSid).catch(() => undefined)
    await ipc.setProperty('pause', this.lastPaused).catch(() => undefined)
  }

  private async observeProperties(ipc: MpvIpc): Promise<void> {
    await Promise.all([
      ipc.observeProperty(OBS.timePos, 'time-pos'),
      ipc.observeProperty(OBS.duration, 'duration'),
      ipc.observeProperty(OBS.pause, 'pause'),
      ipc.observeProperty(OBS.volume, 'volume'),
      ipc.observeProperty(OBS.mute, 'mute'),
      ipc.observeProperty(OBS.fullscreen, 'fullscreen'),
      ipc.observeProperty(OBS.eofReached, 'eof-reached'),
      ipc.observeProperty(OBS.aid, 'aid'),
      ipc.observeProperty(OBS.sid, 'sid'),
      ipc.observeProperty(OBS.cacheTime, 'demuxer-cache-time'),
      ipc.observeProperty(OBS.audioTrack, 'current-tracks/audio')
    ]).catch(() => undefined)
  }

  private onPropertyChange(change: MpvPropertyChange): void {
    switch (change.name) {
      case 'time-pos': {
        const pos = asNumber(change.data)
        if (pos !== null && this.played.accept(pos, this.status.durationSecs)) {
          this.status.positionSecs = pos
          // Once a resumed VOD reconnect makes real progress, clear the guard
          // and reset the retry budget for any later drop.
          if (
            this.vodResumedAtSecs !== null &&
            pos >= this.vodResumedAtSecs + VOD_EARLY_EOF_PROGRESS_SECS
          ) {
            this.vodResumedAtSecs = null
            this.retryAttempt = 0
          }
          this.maybeEmitPosition()
          if (this.status.state === 'playing') this.trackProgress(false)
        }
        break
      }
      case 'duration': {
        const dur = asNumber(change.data)
        this.status.durationSecs = dur !== null && dur > 0 ? dur : null
        break
      }
      case 'aid': {
        // Remember a user-selected audio track (a numeric id) to restore on a
        // reconnect; auto/none (non-number) falls back to mpv's default.
        this.currentAid = typeof change.data === 'number' ? change.data : null
        break
      }
      case 'sid': {
        this.currentSid = typeof change.data === 'number' ? change.data : null
        break
      }
      case 'pause': {
        // Ignore mpv's synthetic pause transitions during reconnect (`--keep-open=yes`
        // auto-pauses on EOF right after triggering reconnectVod) and during in-place
        // media switches before the new file is loaded.
        if (this.status.state === 'reconnecting' || this.loadingInPlace) break
        const paused = change.data === true
        if (paused && !this.lastPaused) this.pausedAt = Date.now()
        this.lastPaused = paused
        // Becomes authoritative once mpv starts decoding. A successful start
        // clears the reconnect backoff (for live, or VOD once progress resumes).
        if (
          this.status.state === 'loading' ||
          this.status.state === 'playing' ||
          this.status.state === 'paused'
        ) {
          if (!paused) {
            this.hadPlayed = true
            if (this.isLiveSession() || this.vodResumedAtSecs === null) this.retryAttempt = 0
          }
          this.setState(paused ? 'paused' : 'playing')
        }
        break
      }
      case 'volume': {
        const v = asNumber(change.data)
        if (v !== null) this.status.volume = clampVolume(v)
        break
      }
      case 'mute': {
        this.status.muted = change.data === true
        break
      }
      case 'fullscreen': {
        this.status.fullscreen = change.data === true
        break
      }
      case 'demuxer-cache-time': {
        this.status.bufferedSecs = asNumber(change.data)
        break
      }
      case 'current-tracks/audio': {
        this.status.audioTrack = audioTrackLabel(change.data)
        break
      }
      case 'eof-reached': {
        if (change.data === true) {
          // Not a pause of the person's: it must not stop a cut film from resuming.
          if (Date.now() - this.pausedAt < END_PAUSE_MS) this.lastPaused = false
          this.onEndFile({ reason: 'eof' })
        }
        break
      }
    }
  }

  private onEndFile(e: MpvEndFile): void {
    if (e.reason === 'quit') {
      // Window closed by the user: the exit/close that follows is a stop.
      this.userClosedWindow = true
      return
    }
    // LIVE: an eof/error is almost always a provider/network drop, not a real
    // end. Reconnect instead of closing (the user stopping is handled by the
    // session guard, so we never get here for a user-initiated stop).
    if (this.isLiveSession() && (e.reason === 'eof' || e.reason === 'error')) {
      appLog.warn('player', `Flux live interrompu (end-file: ${e.reason ?? '?'})`)
      this.reconnectLive()
      return
    }
    // 'eof' = natural end; 'error' = decode/network failure; others = stop/quit.
    if (e.reason === 'error') {
      if (
        canRetryVodError({
          isVodStream: this.isVodStreamSession(),
          hadPlayed: this.hadPlayed,
          lastPaused: this.lastPaused,
          attempts: this.retryAttempt
        })
      ) {
        appLog.warn('player', 'Flux VOD interrompu (end-file: error) — tentative de reprise')
        this.reconnectVod()
        return
      }
      appLog.error(
        'player',
        `Lecture interrompue par mpv (end-file: error)${
          this.lastStderrTail.length ? ` — stderr : ${this.lastStderrTail.join(' | ')}` : ''
        }`
      )
      this.trackProgress(true)
      void this.teardown()
      this.toError(
        this.currentReq?.mediaKind === 'archive'
          ? ARCHIVE_UNAVAILABLE
          : 'Erreur de lecture mpv (codec ou réseau).'
      )
      return
    }
    if (e.reason === 'eof') {
      // A catch-up that "ends" before playing anything: the provider answered
      // with an empty body (measured: some channels announce an archive they
      // do not serve). Say so instead of silently closing.
      if (this.currentReq?.mediaKind === 'archive' && this.status.positionSecs < 1) {
        appLog.warn('player', 'Rattrapage vide : le fournisseur n’a pas renvoyé l’archive')
        void this.teardown()
        this.toError(ARCHIVE_UNAVAILABLE)
        return
      }
      // VOD streaming: an EOF well before the known duration is usually a dropped
      // provider socket, not the end of the movie/episode. Resume where we left off.
      if (
        isPrematureVodEof({
          isVodStream: this.isVodStreamSession(),
          hadPlayed: this.hadPlayed,
          lastPaused: this.lastPaused,
          positionSecs: this.status.positionSecs,
          durationSecs: this.status.durationSecs,
          resumedAtSecs: this.vodResumedAtSecs,
          attempts: this.retryAttempt
        })
      ) {
        appLog.warn(
          'player',
          `Coupure VOD prématurée à ${Math.floor(this.status.positionSecs)} s / ${Math.floor(this.status.durationSecs ?? 0)} s — reprise automatique`
        )
        this.reconnectVod()
        return
      }
      // Neither the end of the film nor a drop to resume: nothing came. The place is
      // kept, and no 'ended' is sent (it would start the next episode).
      if (this.currentReq?.mediaKind !== 'archive' && !this.played.isRealEnd(this.status.durationSecs)) {
        appLog.warn('player', 'Fin de fichier sans rien de lu : position et « Vu » inchangés')
        this.trackProgress(true)
        const local = this.currentReq?.kind === 'local'
        void this.teardown()
        this.toError(local ? FILE_EMPTY : STREAM_EMPTY)
        return
      }
      appLog.info('player', 'Fin de lecture (eof)')
      this.trackProgress(true, !this.played.isShortEnd(this.status.durationSecs))
      // Recording (if any) stops with the stream — clear the flag BEFORE emitting
      // 'ended' so the renderer never briefly shows "ended" while still REC.
      this.recordingPath = null
      this.endManualRecording()
      this.status.recording = false
      this.status.recordingPath = null
      this.setState('ended')
      // Free the connection; the file is done.
      void this.teardown()
    }
    // 'stop'/'quit'/'redirect' are handled by stop()/exit paths.
  }

  private async handleExit(code: number | null): Promise<void> {
    if (this.userClosedWindow) {
      this.userClosedWindow = false
      appLog.info('player', 'Fenêtre vidéo fermée par l’utilisateur : lecture arrêtée')
      await this.stop()
      return
    }
    // LIVE: an unexpected mpv exit (crash, window closed by the OS, stream gone)
    // is a drop, not a user stop — reconnect rather than tear the bar down.
    if (this.isLiveSession()) {
      this.reconnectLive()
      return
    }
    // mpv process gone. If it ended cleanly we keep 'ended'; otherwise error
    // unless we're already idle (a stop() we initiated). Cancel any pending VOD
    // reconnect timer and forget currentReq so no ghost mpv can respawn later.
    this.clearRetryTimer()
    const wasError = code !== null && code !== 0
    // Already reported when the file ended; otherwise keep where it crashed.
    if (this.status.state !== 'ended' && this.status.state !== 'idle') this.trackProgress(true)
    this.currentReq = null
    this.loadingInPlace = false
    await this.teardown()
    // An error already shown must stay on screen: this exit is only the mpv of
    // the failed playback going away (it used to reset the state to idle, which
    // wiped the message and closed the bar).
    if (this.status.state === 'error') return
    if (this.status.state === 'ended' || this.status.state === 'idle') {
      this.setState('idle')
    } else if (wasError) {
      this.toError(`mpv s’est arrêté (code ${code}).`)
    } else {
      this.setState('idle')
    }
  }

  // ------------------------------------------------------------- live reconnect

  /** True while a LIVE stream is the active source (drives auto-reconnect). */
  private isLiveSession(): boolean {
    return this.currentReq?.mediaKind === 'live'
  }

  /** True while a VOD movie/series stream (not local, not archive) is active. */
  private isVodStreamSession(): boolean {
    const req = this.currentReq
    return (
      req !== null &&
      req.kind === 'stream' &&
      (req.mediaKind === 'movie' || req.mediaKind === 'series' || req.mediaKind === undefined)
    )
  }

  private clearRetryTimer(): void {
    if (this.retryTimer) {
      clearTimeout(this.retryTimer)
      this.retryTimer = null
    }
  }

  /** True while the current mpv process is alive and reachable over IPC. */
  private canReloadInPlace(): boolean {
    const proc = this.proc
    return !!(this.ipc?.isConnected() && proc && proc.exitCode === null && !proc.killed)
  }

  /**
   * A live stream dropped unexpectedly: free the panel's single connection
   * during the backoff, then re-open. Attempts are unlimited until the user
   * stops (stop() clears currentReq + the timer and bumps the session).
   *
   * Two paths:
   *  - mpv still running (the usual case: the provider ends the stream, mpv
   *    reports end-file eof/error) → `stop` the stream IN PLACE, then
   *    `loadfile` it again after the backoff. `stop` closes the demuxer and its
   *    provider socket; `--idle` + `--force-window` keep the video window open,
   *    so it stays where the user put it (size, screen, fullscreen).
   *    NOTE: a bare `loadfile replace` WITHOUT the prior `stop` + backoff kept
   *    the old provider connection alive, so a single-connection panel refused
   *    the new one ("Reconnexion…" forever) — hence the stop first.
   *  - mpv process gone (crash, window closed) → respawn a fresh mpv.
   * The internal connection lock is kept either way so downloads aren't thrashed.
   */
  private reconnectLive(): void {
    const req = this.currentReq
    if (!req || req.mediaKind !== 'live') return
    if (this.retryTimer) return // dedupes the eof + exit + close events of one drop
    // A reconnect always interrupts an in-progress recording (the process is
    // killed). Clear the flag so the UI stops showing REC and can warn the user.
    if (this.recordingPath || this.status.recording) {
      this.recordingPath = null
      this.endManualRecording()
      this.status.recording = false
      this.status.recordingPath = null
    }
    if (this.canReloadInPlace()) {
      void this.ipc!.command(['stop']).catch(() => undefined)
    } else {
      this.killMpv()
      this.sessionId++ // ignore the dead mpv's trailing exit/close events
    }
    this.retryAttempt++
    this.setState('reconnecting', { source: 'stream', title: req.title ?? null })
    if (this.sessionTv) void this.ipc?.command(['show-text', 'Reconnexion…', '5000']).catch(() => undefined)
    const delay = liveReconnectDelay(this.retryAttempt)
    appLog.warn(
      'player',
      `Reconnexion live « ${req.title ?? '?'} » — tentative ${this.retryAttempt} dans ${Math.round(delay / 1000)} s`
    )
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null
      void this.attemptReconnect(req)
    }, delay)
  }

  /**
   * A VOD movie/series stream dropped mid-playback (premature EOF or network
   * error): close the old provider socket, wait through a capped backoff, and
   * resume at `positionSecs - 2 s` in the same mpv window (up to
   * `VOD_RECONNECT_MAX_ATTEMPTS` attempts).
   */
  private reconnectVod(): void {
    const req = this.currentReq
    if (!req || !this.isVodStreamSession()) return
    if (this.retryTimer) return
    if (this.retryAttempt >= VOD_RECONNECT_MAX_ATTEMPTS) return

    const resumeSecs = vodResumeStartSecs(this.status.positionSecs)
    this.vodResumedAtSecs = resumeSecs
    this.trackProgress(true)

    if (this.canReloadInPlace()) {
      void this.ipc!.command(['stop']).catch(() => undefined)
    } else {
      this.killMpv()
    }
    this.retryAttempt++
    this.setState('reconnecting', { source: 'stream', title: req.title ?? null })
    if (this.sessionTv) {
      void this.ipc?.command(['show-text', 'Reprise de la lecture…', '5000']).catch(() => undefined)
    }
    const delay = liveReconnectDelay(this.retryAttempt)
    appLog.warn(
      'player',
      `Reprise VOD « ${req.title ?? '?'} » à ${resumeSecs} s — tentative ${this.retryAttempt}/${VOD_RECONNECT_MAX_ATTEMPTS} dans ${Math.round(delay / 1000)} s`
    )
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null
      void this.attemptReconnect(req, resumeSecs)
    }, delay)
  }

  /**
   * Re-open the live or VOD stream: in the running mpv when it is still alive
   * (keeps the window), otherwise in a FRESH mpv. Reuses the still-held
   * connection lock (no download thrash).
   */
  private async attemptReconnect(req: PlayRequest, startSecs?: number): Promise<void> {
    if (this.currentReq !== req) return // superseded by stop()/new play()
    this.played.reload()
    const effectiveReq: PlayRequest =
      typeof startSecs === 'number' && startSecs > 0 ? { ...req, startSecs } : req
    const retryOnFailure = (): void => {
      if (req.mediaKind === 'live') this.reconnectLive()
      else if (this.retryAttempt < VOD_RECONNECT_MAX_ATTEMPTS) this.reconnectVod()
      else {
        void this.teardown()
        this.toError('Erreur de lecture mpv (codec ou réseau).')
      }
    }

    if (this.canReloadInPlace()) {
      const session = this.sessionId
      try {
        const sid = req.sourceId ?? DEFAULT_SOURCE_ID
        if (!this.lockToken) {
          this.lockToken = await connectionLockPool.forSource(sid).acquire('playback')
          this.lockSourceId = sid
        }
        if (session !== this.sessionId || this.currentReq !== req) return
        const target = this.streamTarget(effectiveReq)
        // Success shows up as `playback-restart`; a failed open as end-file
        // error, which loops back into reconnectLive/reconnectVod.
        if (typeof startSecs === 'number') {
          await this.ipc!
            .setProperty('start', startSecs > 0 ? String(Math.floor(startSecs)) : 'none')
            .catch(() => undefined)
        }
        if (target.userAgent) {
          await this.ipc!.setProperty('user-agent', target.userAgent).catch(() => undefined)
        }
        if (target.referrer) {
          await this.ipc!.setProperty('referrer', target.referrer).catch(() => undefined)
        }
        if (!this.lastPaused) {
          await this.ipc!.setProperty('pause', false).catch(() => undefined)
        }
        await this.ipc!.command(['loadfile', target.url, 'replace'])
      } catch {
        if (this.currentReq === req && session === this.sessionId) retryOnFailure()
      }
      return
    }
    const binary = resolveMpvBinary()
    if (!binary) {
      this.toError('Lecteur mpv introuvable.')
      return
    }
    const session = ++this.sessionId
    try {
      const sid = req.sourceId ?? DEFAULT_SOURCE_ID
      const acquiredToken = this.lockToken
        ? null
        : await connectionLockPool.forSource(sid).acquire('playback')
      if (session !== this.sessionId || this.currentReq !== req) {
        if (acquiredToken) connectionLockPool.forSource(sid).release(acquiredToken)
        return
      }
      if (acquiredToken) {
        this.lockToken = acquiredToken
        this.lockSourceId = sid
      }
      await this.spawnMpv(binary, this.streamTarget(effectiveReq), effectiveReq, session)
    } catch {
      if (this.currentReq === req && session === this.sessionId) retryOnFailure()
    }
  }

  /**
   * Kill the mpv process + dispose its IPC, KEEPING the connection lock. Used by
   * the live/VOD reconnect, which must free the provider socket (process death
   * closes it) without releasing the internal download lock.
   */
  private killMpv(): void {
    this.procSessionId++
    const ipc = this.ipc
    const proc = this.proc
    this.ipc = null
    this.proc = null
    ipc?.dispose()
    if (proc && proc.exitCode === null && !proc.killed) {
      proc.kill()
      setTimeout(() => {
        if (proc.exitCode === null && !proc.killed) proc.kill('SIGKILL')
      }, 1500)
    }
  }

  // ---------------------------------------------------------------- controls

  async pause(): Promise<PlayerStatus> {
    await this.ipc?.setProperty('pause', true).catch(() => undefined)
    if (this.status.state === 'playing') this.setState('paused')
    return this.getStatus()
  }

  async resume(): Promise<PlayerStatus> {
    await this.ipc?.setProperty('pause', false).catch(() => undefined)
    if (this.status.state === 'paused') this.setState('playing')
    return this.getStatus()
  }

  async seek(req: SeekRequest): Promise<PlayerStatus> {
    if (!this.ipc?.isConnected()) return this.getStatus()
    const pos = Math.max(0, req.positionSecs)
    this.vodResumedAtSecs = null
    await this.ipc.command(['seek', pos, 'absolute']).catch(() => undefined)
    this.status.positionSecs = pos
    return this.getStatus()
  }

  async setVolume(req: VolumeRequest): Promise<PlayerStatus> {
    if (this.ipc?.isConnected()) {
      await this.ipc.setProperty('volume', clampVolume(req.volume)).catch(() => undefined)
      if (typeof req.muted === 'boolean') {
        await this.ipc.setProperty('mute', req.muted).catch(() => undefined)
      }
    }
    this.status.volume = clampVolume(req.volume)
    if (typeof req.muted === 'boolean') this.status.muted = req.muted
    return this.getStatus()
  }

  async setFullscreen(req: FullscreenRequest): Promise<PlayerStatus> {
    // mpv owns its window now, so toggling its `fullscreen` property fullscreens
    // the actual video window (the observer syncs status.fullscreen back).
    await this.ipc?.setProperty('fullscreen', req.fullscreen).catch(() => undefined)
    this.status.fullscreen = req.fullscreen
    return this.getStatus()
  }

  /** Cycle to the next subtitle track (mpv `cycle sub`). */
  async cycleSubtitle(): Promise<PlayerStatus> {
    await this.ipc?.command(['cycle', 'sub']).catch(() => undefined)
    return this.getStatus()
  }

  /** Cycle to the next audio track (mpv `cycle audio`). */
  async cycleAudio(): Promise<PlayerStatus> {
    await this.ipc?.command(['cycle', 'audio']).catch(() => undefined)
    return this.getStatus()
  }

  /** Toggle / set subtitle visibility (mpv `sub-visibility`). */
  async setSubtitleVisible(visible: boolean): Promise<PlayerStatus> {
    await this.ipc?.setProperty('sub-visibility', visible).catch(() => undefined)
    return this.getStatus()
  }

  /** True when a stream is loaded and can be recorded (mpv IPC is live). */
  canRecord(): boolean {
    return this.ipc?.isConnected() === true && this.status.source === 'stream'
  }

  /**
   * Start dumping the currently playing stream to `filePath` via mpv's
   * `stream-record` property. mpv writes the live demuxer cache first (so some
   * pre-roll from before "record" is captured) then continues until stopped.
   * Recording stops automatically when playback ends or is stopped (teardown).
   */
  async startRecording(filePath: string): Promise<PlayerStatus> {
    if (!this.ipc?.isConnected()) {
      throw new PlayerError('Aucune lecture en cours à enregistrer.')
    }
    // Idempotent: a second start while already recording is a no-op (the UI
    // toggle already guards this; this hardens the raw IPC boundary so we never
    // silently switch mpv to a new file mid-recording).
    if (this.recordingPath) return this.getStatus()
    await mkdir(dirname(filePath), { recursive: true })
    // Setting stream-record to a path starts recording. The caller passes a .ts
    // filename so mpv copies the live MPEG-TS stream as-is; a non-TS source could
    // produce a malformed file (acceptable for the Xtream MPEG-TS live streams).
    await this.ipc.setProperty('stream-record', filePath)
    this.recordingPath = filePath
    this.manualRecording = { path: filePath, title: this.currentReq?.title ?? 'Enregistrement' }
    this.status.recording = true
    this.status.recordingPath = filePath
    // Re-emit state so the renderer reflects the recording flag immediately.
    this.emit(EventChannels.PLAYER_STATE, {
      state: this.status.state,
      recording: true
    })
    return this.getStatus()
  }

  /** Stop the current recording (clears mpv's `stream-record`). */
  async stopRecording(): Promise<PlayerStatus> {
    if (this.ipc?.isConnected() && this.recordingPath) {
      await this.ipc.setProperty('stream-record', '').catch(() => undefined)
    }
    this.recordingPath = null
    this.endManualRecording()
    this.status.recording = false
    this.status.recordingPath = null
    this.emit(EventChannels.PLAYER_STATE, {
      state: this.status.state,
      recording: false
    })
    return this.getStatus()
  }

  /**
   * Stop playback: kill mpv, release the connection lock, reset to idle.
   * Safe to call when nothing is playing.
   */
  async stop(): Promise<PlayerStatus> {
    // Cancel any pending/in-flight live reconnect and forget the source FIRST,
    // so a user stop can never trigger a reconnect (even mid-backoff, when no
    // proc/ipc/lock is held). Bumping the session abandons an in-flight attempt.
    this.clearRetryTimer()
    // Keep where the user stopped (unless the file already ended: reported then).
    if (this.status.state !== 'ended' && this.status.state !== 'idle') this.trackProgress(true)
    this.currentReq = null
    this.retryAttempt = 0
    this.hadPlayed = false
    this.vodResumedAtSecs = null
    this.loadingInPlace = false
    this.sessionId++
    this.procSessionId++
    if (!this.proc && !this.ipc && !this.lockToken) {
      // Nothing active; ensure idle.
      if (this.status.state !== 'idle') this.setState('idle', { source: null, title: null })
      return this.getStatus()
    }
    appLog.info('player', 'Arrêt de la lecture (action utilisateur)')
    await this.teardown()
    this.setState('idle', { source: null, title: null })
    return this.getStatus()
  }

  /** Kill mpv + release lock without changing the public state (internal). */
  private async teardown(): Promise<void> {
    this.procSessionId++
    this.clearRetryTimer()
    this.loadingInPlace = false
    setPlaybackKeepAwake(false)
    const ipc = this.ipc
    const proc = this.proc
    this.ipc = null
    this.proc = null
    // A killed mpv stops recording on its own; just clear our flag.
    this.recordingPath = null
    this.endManualRecording()
    this.status.recording = false
    this.status.recordingPath = null

    if (ipc) {
      // Ask mpv to quit gracefully, then dispose the socket.
      await ipc.command(['quit']).catch(() => undefined)
      ipc.dispose()
    }
    if (proc && proc.exitCode === null && !proc.killed) {
      proc.kill()
      // Hard-kill fallback if it lingers.
      setTimeout(() => {
        if (proc.exitCode === null && !proc.killed) proc.kill('SIGKILL')
      }, 1500)
    }
    this.releaseLock()
  }

  /**
   * Tear everything down on app shutdown / window close. Never leaves an orphan
   * mpv process. Called from main/index.ts before-quit + window close.
   */
  disposeForShutdown(): void {
    this.sessionId++
    this.procSessionId++
    this.clearRetryTimer()
    this.loadingInPlace = false
    setPlaybackKeepAwake(false)
    this.currentReq = null
    this.hadPlayed = false
    this.vodResumedAtSecs = null
    const proc = this.proc
    this.ipc?.dispose()
    this.ipc = null
    this.proc = null
    this.recordingPath = null
    this.endManualRecording()
    if (proc && proc.exitCode === null && !proc.killed) {
      proc.kill()
      // Synchronous best-effort hard kill on quit.
      try {
        proc.kill('SIGKILL')
      } catch {
        // already gone
      }
    }
    this.releaseLock()
    this.status = idleStatus()
  }

  // ---------------------------------------------------------------- state/events

  private setState(state: PlayerState, patch?: Partial<PlayerStatus>): void {
    this.status = { ...this.status, state, ...patch, tvSession: this.sessionTv }
    if (state !== 'error') this.status.error = undefined
    setPlaybackKeepAwake(state === 'loading' || state === 'playing' || state === 'reconnecting')
    this.emit(EventChannels.PLAYER_STATE, {
      state,
      error: state === 'error' ? this.status.error : undefined,
      recording: this.status.recording,
      // Surfaced only while reconnecting, so the bar can show "(tentative N)".
      reconnectAttempt: state === 'reconnecting' ? this.retryAttempt : undefined,
      tvSession: this.sessionTv
    })
    // Always push a position tick alongside a state change so the UI syncs.
    this.emitPosition(true)
  }

  private toError(message: string): PlayerStatus {
    appLog.error('player', message)
    setPlaybackKeepAwake(false)
    // TV mode: the message is in the app, which mpv's window covers.
    if (this.sessionTv) {
      void this.ipc?.setProperty('ontop', false).catch(() => undefined)
      this.focusApp()
    }
    this.status = { ...this.status, state: 'error', error: message }
    this.emit(EventChannels.PLAYER_STATE, {
      state: 'error',
      error: message,
      recording: this.status.recording
    })
    this.emitPosition(true)
    return this.getStatus()
  }

  private maybeEmitPosition(): void {
    const now = Date.now()
    if (now - this.lastPositionEmit < POSITION_THROTTLE_MS) return
    this.emitPosition(false)
  }

  private emitPosition(force: boolean): void {
    const now = Date.now()
    if (!force && now - this.lastPositionEmit < POSITION_THROTTLE_MS) return
    this.lastPositionEmit = now
    this.emit(EventChannels.PLAYER_POSITION, {
      positionSecs: this.status.positionSecs,
      durationSecs: this.status.durationSecs,
      state: this.status.state,
      bufferedSecs: this.status.bufferedSecs ?? null,
      audioTrack: this.status.audioTrack ?? null
    })
  }
}

/** Singleton shared across the main process. */
export const playerController = new PlayerController()

// ----------------------------------------------------------------- helpers

function idleStatus(): PlayerStatus {
  return {
    state: 'idle',
    positionSecs: 0,
    durationSecs: null,
    volume: 100,
    muted: false,
    fullscreen: false,
    source: null,
    title: null,
    recording: false,
    recordingPath: null,
    bufferedSecs: null,
    audioTrack: null
  }
}

/** Per-session mpv IPC endpoint: named pipe on Windows, unix socket elsewhere. */
function makeIpcPath(): string {
  const name = `tv2026-mpv-${process.pid}-${Date.now()}`
  if (process.platform === 'win32') {
    return `\\\\.\\pipe\\${name}`
  }
  return join(tmpdir(), `${name}.sock`)
}

/** "Français 5.1 (fre)" / "fre" / "Piste 2" from mpv's current-tracks/audio. */
function audioTrackLabel(v: unknown): string | null {
  if (!v || typeof v !== 'object') return null
  const t = v as { id?: unknown; lang?: unknown; title?: unknown }
  const title = typeof t.title === 'string' && t.title.trim() ? t.title.trim() : null
  const lang = typeof t.lang === 'string' && t.lang.trim() ? t.lang.trim() : null
  if (title && lang) return `${title} (${lang})`
  return title ?? lang ?? (typeof t.id === 'number' ? `Piste ${t.id}` : null)
}

function asNumber(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? v : null
}

function clampVolume(v: number): number {
  return Math.max(0, Math.min(100, Math.round(v)))
}

/**
 * Backoff (ms) before the Nth consecutive live-reconnect attempt. Capped so we
 * never tight-loop; attempts themselves are unlimited (until the user stops).
 */
const LIVE_RECONNECT_DELAYS_MS = [2000, 4000, 8000, 15000]
function liveReconnectDelay(attempt: number): number {
  const i = Math.min(Math.max(attempt - 1, 0), LIVE_RECONNECT_DELAYS_MS.length - 1)
  return LIVE_RECONNECT_DELAYS_MS[i]!
}

function describeError(e: unknown): string {
  if (e instanceof PlayerError) return e.message
  if (e instanceof Error) return e.message
  return String(e)
}
