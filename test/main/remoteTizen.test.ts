import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import vm from 'node:vm'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { EventChannels, type PlayerStatus, type WatchProgress } from '@shared/index'
import { ConnectionLock } from '@main/lock/ConnectionLock'
import { isTvClient, signMediaToken, verifyMediaToken } from '@main/remoteServer/auth'
import {
  buildFfmpegHlsArgs,
  chooseHlsVideoMode,
  isSamsungUnsupportedAudioCodec,
  needsTizenAudioTranscode,
  type HlsSessionInfo,
  type HlsStartInput,
  type HlsTranscodeManager
} from '@main/remoteServer/hlsSession'
import { RemoteServer, type RemoteServerDeps } from '@main/remoteServer/RemoteServer'
import {
  canonicalTizenBundlePayload,
  computeTizenBundleHash,
  loadTizenOtaBundle,
  loadWebosOtaBundle,
  signTizenOtaBundle
} from '@main/remoteServer/tizenBundle'
// @ts-expect-error ESM build script without .d.ts
import { buildWgt, validateTizenApp } from '../../tizen-app/build-wgt.mjs'
// @ts-expect-error ESM build script without .d.ts
import { stageWebosApp } from '../../webos-app/build-ipk.mjs'

const IDLE_PLAYER: PlayerStatus = {
  state: 'idle',
  positionSecs: 0,
  durationSecs: null,
  volume: 80,
  muted: false,
  fullscreen: false,
  source: null,
  title: null,
  recording: false
}

const servers: RemoteServer[] = []
const tmpDirs: string[] = []

function makeDeps(overrides?: Partial<RemoteServerDeps>): RemoteServerDeps {
  const savedProgress: Array<Omit<WatchProgress, 'updatedAt'>> = []
  return {
    platform: 'win32',
    emit: vi.fn() as unknown as RemoteServerDeps['emit'],
    getForbiddenUrlTokens: () => [],
    log: vi.fn(),
    listLibrary: () => [],
    getLibraryItem: (id) =>
      id === 10
        ? {
            id: 10,
            kind: 'movie',
            source: 'download',
            streamId: 42,
            seriesId: null,
            seriesName: null,
            season: null,
            episode: null,
            title: 'Blade Runner 2049',
            image: null,
            filePath: '/dl/br2049.mkv',
            sizeBytes: 1000,
            addedAt: 1,
            containerExtension: 'mkv'
          }
        : null,
    findLibraryByStream: () => null,
    resolveLibraryFile: async (p) => (p === '/dl/br2049.mkv' ? p : null),
    getCompletedDownloadPath: () => null,
    listCompletedMovieIds: () => [],
    listVodCategories: () => [],
    listVodStreams: () => ({ total: 0, page: 1, pageSize: 30, items: [] }),
    searchVodStreams: () => ({ total: 0, page: 1, pageSize: 20, items: [] }),
    getVodStream: () => null,
    getVodInfo: async () => null,
    catalogCounts: () => ({ categories: 0, streams: 0 }),
    listSeriesCategories: () => [],
    listSeries: () => ({ total: 0, page: 1, pageSize: 30, items: [] }),
    searchSeries: () => ({ total: 0, page: 1, pageSize: 20, items: [] }),
    getSeries: (seriesId) =>
      seriesId === 99
        ? {
            seriesId: 99,
            name: 'Andor',
            cover: 'https://img.example/andor.jpg',
            categoryId: '1',
            rating: 8.5,
            year: '2022',
            plot: null,
            genre: null,
            lastModified: 0
          }
        : null,
    getSeriesInfo: async () => ({
      seriesId: 99,
      name: 'Andor',
      cover: 'https://img.example/andor.jpg',
      plot: null,
      rating: 8.5,
      year: '2022',
      genre: null,
      seasons: []
    }),
    seriesCounts: () => ({ categories: 0, series: 0 }),
    listLiveCategories: () => [],
    listLiveChannels: () => ({ total: 0, page: 1, pageSize: 30, items: [] }),
    searchLiveChannels: () => ({ total: 0, page: 1, pageSize: 20, items: [] }),
    getLiveChannel: () => null,
    liveCounts: () => ({ categories: 0, channels: 0 }),
    refreshMovies: async () => ({ categories: 0, streams: 0 }),
    refreshSeries: async () => ({ categories: 0, series: 0 }),
    refreshLive: async () => ({ categories: 0, channels: 0 }),
    listFavorites: () => [],
    addFavorite: vi.fn(),
    removeFavorite: vi.fn(),
    listProgress: () => [],
    getProgress: (kind, itemId) =>
      kind === 'movie' && itemId === 42
        ? {
            kind: 'movie',
            itemId: 42,
            seriesId: null,
            title: 'Blade Runner 2049',
            image: null,
            positionSecs: 1420,
            durationSecs: 9800,
            updatedAt: 100
          }
        : null,
    saveProgress: vi.fn((entry) => {
      savedProgress.push(entry)
    }),
    enqueueDownload: vi.fn(async () => ({ ok: false as const, message: 'unused' })),
    player: {
      getStatus: () => IDLE_PLAYER,
      pause: async () => IDLE_PLAYER,
      resume: async () => IDLE_PLAYER,
      stopFromUser: async () => IDLE_PLAYER,
      seek: async () => IDLE_PLAYER,
      setVolume: async () => IDLE_PLAYER,
      setFullscreen: async () => IDLE_PLAYER,
      cycleAudio: async () => IDLE_PLAYER,
      cycleSubtitle: async () => IDLE_PLAYER,
      relayKey: async () => undefined
    },
    runPowerAction: () => ({ ok: true }),
    ...overrides
  }
}

afterEach(async () => {
  for (const s of servers.splice(0)) await s.stop()
  for (const d of tmpDirs.splice(0)) {
    fs.rmSync(d, { recursive: true, force: true })
  }
})

describe('Samsung Tizen 5.5 audio & HLS compatibility', () => {
  it('flags DTS, DTS-HD and TrueHD as unsupported on Samsung 2020 TVs', () => {
    expect(isSamsungUnsupportedAudioCodec('dts')).toBe(true)
    expect(isSamsungUnsupportedAudioCodec('dca')).toBe(true)
    expect(isSamsungUnsupportedAudioCodec('dts_hd')).toBe(true)
    expect(isSamsungUnsupportedAudioCodec('truehd')).toBe(true)
    expect(isSamsungUnsupportedAudioCodec('mlp')).toBe(true)
    expect(isSamsungUnsupportedAudioCodec('ac3')).toBe(false)
    expect(isSamsungUnsupportedAudioCodec('eac3')).toBe(false)
    expect(isSamsungUnsupportedAudioCodec('aac')).toBe(false)
    expect(isSamsungUnsupportedAudioCodec(null)).toBe(false)
  })

  it('detects when the default/French audio track requires Tizen audio transcoding', () => {
    // French DTS + English AC3 -> preferred French track is DTS => needs transcode
    expect(
      needsTizenAudioTranscode([
        { audioOrder: 0, codec: 'ac3', language: 'eng', title: null, channels: 6 },
        { audioOrder: 1, codec: 'dts', language: 'fre', title: 'VFF', channels: 6 }
      ])
    ).toBe(true)

    // French EAC3 + English DTS -> preferred French track is EAC3 => Direct Play OK!
    expect(
      needsTizenAudioTranscode([
        { audioOrder: 0, codec: 'dts', language: 'eng', title: null, channels: 6 },
        { audioOrder: 1, codec: 'eac3', language: 'fra', title: 'VF', channels: 6 }
      ])
    ).toBe(false)

    // Single TrueHD track -> needs transcode
    expect(
      needsTizenAudioTranscode([
        { audioOrder: 0, codec: 'truehd', language: 'eng', title: null, channels: 8 }
      ])
    ).toBe(true)

    // Empty track list -> do not force transcode
    expect(needsTizenAudioTranscode([])).toBe(false)
  })

  it('uses MPEG-TS video copy for HEVC on Tizen and preserves 5.1 AC3 audio when requested', () => {
    expect(chooseHlsVideoMode('hevc', true, 'tizen')).toBe('copy-ts')
    expect(chooseHlsVideoMode('h264', true, 'tizen')).toBe('copy-ts')
    expect(chooseHlsVideoMode('hevc', true, 'safari')).toBe('copy-fmp4')
    expect(chooseHlsVideoMode('vp9', true, 'tizen')).toBe('transcode-h264')

    const args = buildFfmpegHlsArgs({
      source: '/dl/br2049.mkv',
      local: true,
      live: false,
      outDir: '/tmp/hls-tizen',
      videoMode: 'copy-ts',
      audioOrder: 1,
      audioCodec: 'ac3',
      startSecs: 120
    })
    expect(args).toContain('-c:v')
    expect(args).toContain('copy')
    expect(args).toContain('-c:a')
    expect(args).toContain('ac3')
    expect(args).toContain('384k')
    expect(args.some((a) => a.endsWith('seg_%05d.ts'))).toBe(true)
  })
})

describe('RemoteServer Samsung Tizen LAN CORS & endpoints', () => {
  it('emits Bearer-safe LAN CORS headers for Tizen/private origins and rejects untrusted web origins', async () => {
    const srv = new RemoteServer(null, '127.0.0.1')
    servers.push(srv)
    srv.attach(makeDeps())
    const st = await srv.configure({ enabled: true, port: 0 })

    // Allowed origins: Tizen file:// + RFC1918 LAN (reflected origin, NEVER wildcard or null)
    for (const origin of [
      'file://',
      'http://192.168.1.42',
      'http://10.0.0.12:8080',
      'http://172.16.4.8',
      'http://localhost:3000'
    ]) {
      const opt = await fetch(`${st.baseUrl}/api/library`, {
        method: 'OPTIONS',
        headers: { Origin: origin }
      })
      expect(opt.status).toBe(204)
      expect(opt.headers.get('access-control-allow-origin')).toBe(origin)
      expect(opt.headers.get('access-control-allow-credentials')).toBeNull()
      expect(opt.headers.get('vary')).toContain('Origin')
    }

    // Untrusted, sandboxed-iframe (`null`) or malformed origins must NOT get CORS headers
    for (const badOrigin of [
      'null',
      'https://evil.example',
      'http://192.168.999.1',
      'http://172.32.0.1',
      'http://192.168.1.5.evil.com'
    ]) {
      const res = await fetch(`${st.baseUrl}/api/library`, {
        method: 'OPTIONS',
        headers: { Origin: badOrigin }
      })
      expect(res.headers.get('access-control-allow-origin')).toBeNull()
    }
  })

  it('pairs via PIN with Bearer token, returns Tizen metadata on /api/media-link, and resolves episode cover on /api/progress', async () => {
    const saveProgress = vi.fn()
    const srv = new RemoteServer(null, '127.0.0.1')
    servers.push(srv)
    srv.attach(makeDeps({ saveProgress }))
    const st = await srv.configure({ enabled: true, port: 0 })

    // Pair with PIN (like the Samsung TV app does)
    const pairRes = await fetch(`${st.baseUrl}/pair-pin`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: 'file://' },
      body: JSON.stringify({ pin: st.pairingPin, bearer: true })
    })
    expect(pairRes.status).toBe(200)
    expect(pairRes.headers.get('access-control-allow-origin')).toBe('file://')
    const pairData = (await pairRes.json()) as { sessionToken: string; otaKey: string }
    expect(pairData.sessionToken).toBeTruthy()
    expect(pairData.otaKey).toMatch(/^[0-9a-f]{64}$/)

    // Request media-link with client: 'tizen'
    const linkRes = await fetch(`${st.baseUrl}/api/media-link`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${pairData.sessionToken}`,
        Origin: 'file://'
      },
      body: JSON.stringify({ type: 'library', id: 10, client: 'tizen' })
    })
    expect(linkRes.status).toBe(200)
    const link = (await linkRes.json()) as {
      title: string
      local: boolean
      streamUrl: string
      resumeSecs: number
      needsAudioTranscode: boolean
    }
    expect(link.title).toBe('Blade Runner 2049')
    expect(link.local).toBe(true)
    expect(link.streamUrl).toContain('/media/')
    // computeResumePosition rewinds 5s (1420 - 5 = 1415) so the viewer never misses a line
    expect(link.resumeSecs).toBe(1415)
    expect(typeof link.needsAudioTranscode).toBe('boolean')

    // Report episode progress and verify fallback to series cover
    const progRes = await fetch(`${st.baseUrl}/api/progress`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${pairData.sessionToken}`,
        Origin: 'file://'
      },
      body: JSON.stringify({
        type: 'episode',
        id: 501,
        seriesId: 99,
        title: 'Andor S01E01',
        positionSecs: 300,
        durationSecs: 2400
      })
    })
    expect(progRes.status).toBe(200)
    expect(saveProgress).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: 'series',
        itemId: 501,
        seriesId: 99,
        image: 'https://img.example/andor.jpg',
        positionSecs: 300
      })
    )
  })
})

describe('tizen-app/ widget integrity & ES2017 packaging', () => {
  const tizenDir = path.resolve(__dirname, '../../tizen-app')

  it('validates all Tizen 5.5 files and builds a valid .wgt ZIP archive', () => {
    const entries = validateTizenApp(tizenDir) as Array<{ name: string; data: Buffer }>
    expect(entries.map((e) => e.name)).toEqual([
      'config.xml',
      'icon.png',
      'index.html',
      'css/app.css',
      'js/loader.js',
      'js/xtream.js',
      'js/api.js',
      'js/avplay.js',
      'js/app.js'
    ])

    // Embedded hash stamped in js/loader.js must match PC's loadTizenOtaBundle().hash
    const otaBundle = loadTizenOtaBundle(tizenDir)
    expect(otaBundle).not.toBeNull()
    const loaderEntry = entries.find((e) => e.name === 'js/loader.js')
    expect(loaderEntry?.data.toString('utf8')).toContain(`'${otaBundle!.hash}'`)

    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tv2026-wgt-'))
    tmpDirs.push(tmp)
    const outPath = path.join(tmp, 'TV2026.wgt')
    const built = buildWgt(tizenDir, outPath) as {
      outFile: string
      sizeBytes: number
      fileCount: number
    }
    expect(built.fileCount).toBe(9)
    expect(built.sizeBytes).toBeGreaterThan(20_000)

    const buf = fs.readFileSync(outPath)
    // ZIP Local File Header magic: PK\x03\x04
    expect(buf.readUInt32LE(0)).toBe(0x04034b50)
    // End of Central Directory magic near tail: PK\x05\x06
    expect(buf.readUInt32LE(buf.length - 22)).toBe(0x06054b50)
  })

  it('rejects post-ES2017 syntax incompatible with Samsung Tizen 5.5 Chromium 69', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tv2026-bad-es-'))
    tmpDirs.push(tmp)
    fs.cpSync(tizenDir, tmp, {
      recursive: true,
      filter: (src) => !src.includes(`${path.sep}dist`)
    })
    fs.appendFileSync(path.join(tmp, 'js/api.js'), '\nvar bad = window?.location;\n')
    expect(() => validateTizenApp(tmp)).toThrow(/Tizen 5\.5/)
  })

  it('rejects CSS flex gap incompatible with Samsung Tizen 5.5 Chromium 69', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tv2026-bad-css-'))
    tmpDirs.push(tmp)
    fs.cpSync(tizenDir, tmp, {
      recursive: true,
      filter: (src) => !src.includes(`${path.sep}dist`)
    })
    fs.appendFileSync(path.join(tmp, 'css/app.css'), '\n.broken { display: flex; gap: 12px; }\n')
    expect(() => validateTizenApp(tmp)).toThrow(/Chromium 69/)
  })

  it('rejects CSS outlines, drawn square around rounded buttons before Chromium 94', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tv2026-bad-outline-'))
    tmpDirs.push(tmp)
    fs.cpSync(tizenDir, tmp, {
      recursive: true,
      filter: (src) => !src.includes(`${path.sep}dist`)
    })
    expect(() => validateTizenApp(tmp)).not.toThrow()
    fs.appendFileSync(path.join(tmp, 'css/app.css'), '\n.broken:focus { outline: 4px solid red; }\n')
    expect(() => validateTizenApp(tmp)).toThrow(/Chromium 94/)
  })

  it('keeps long titles from overlapping their own lines, the badges or the player', () => {
    const css = fs.readFileSync(path.join(tizenDir, 'css/app.css'), 'utf8')
    const declared = (selector: string): string =>
      [...css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]+)\{([^{}]*)\}/g)]
        .filter((m) => m[1].split(',').some((s) => s.trim() === selector))
        .map((m) => m[2])
        .join(';')

    // Under 1.2, accents of the title font touch the descenders of the line above.
    for (const sel of ['.hero-title', '.detail-title', '.osd-title', '.guide-title', '.poster-fb']) {
      const lineHeight = /line-height:\s*([\d.]+)/.exec(declared(sel))?.[1]
      expect(Number(lineHeight), sel).toBeGreaterThanOrEqual(1.2)
    }
    // File names have no spaces to wrap at.
    for (const sel of ['.hero-title', '.detail-title', '.osd-title', '.guide-title', '.poster-title', '.poster-fb-title']) {
      expect(declared(sel), sel).toContain('overflow-wrap: break-word')
    }
    for (const sel of ['.hero-title', '.osd-title', '.poster-title', '.poster-fb-title']) {
      expect(declared(sel), sel).toMatch(/-webkit-line-clamp:\s*\d/)
    }
    // The page behind must not show through while the video opens.
    expect(declared('body.player-active #appShell')).toContain('visibility: hidden')
    expect(declared('body.player-active #detailOverlay')).toContain('visibility: hidden')
  })

  it('supports standalone Xtream mode and automatic PC-offline fallback in tizen-app/js', async () => {
    const store = new Map<string, string>()
    const localStorage = {
      getItem: (k: string) => (store.has(k) ? store.get(k)! : null),
      setItem: (k: string, v: string) => void store.set(k, String(v)),
      removeItem: (k: string) => void store.delete(k)
    }

    let pcOnline = false
    const mockFetch = async (url: string) => {
      if (url.startsWith('http://192.168.1.54:8765/')) {
        if (!pcOnline) throw new Error('ECONNREFUSED')
        return { ok: true, status: 200, json: async () => ({ ok: true }) }
      }
      if (url.includes('player_api.php')) {
        if (url.includes('password=bad')) {
          return { ok: true, status: 200, json: async () => ({ user_info: { auth: 0 } }) }
        }
        if (url.includes('action=get_vod_categories')) {
          return {
            ok: true,
            status: 200,
            json: async () => [{ category_id: '10', category_name: 'Sci-Fi' }]
          }
        }
        if (url.includes('action=get_vod_streams')) {
          return {
            ok: true,
            status: 200,
            json: async () => [
              {
                stream_id: 777,
                name: 'Dune 2021',
                stream_icon: 'https://img.example/dune.jpg',
                category_id: '10',
                rating_5based: 4.5,
                container_extension: 'mkv'
              }
            ]
          }
        }
        if (url.includes('action=get_live_categories')) {
          return {
            ok: true,
            status: 200,
            json: async () => [{ category_id: '1', category_name: 'FR' }]
          }
        }
        if (url.includes('action=get_live_streams')) {
          return {
            ok: true,
            status: 200,
            json: async () => [{ stream_id: 101, name: 'Arte HD', category_id: '1' }]
          }
        }
        if (url.includes('action=get_series_info')) {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              info: { name: 'Andor', cover: 'https://img.example/andor.jpg' },
              episodes: {
                '1': [
                  {
                    id: '9001',
                    episode_num: 1,
                    title: 'Kassa',
                    container_extension: 'mkv'
                  }
                ]
              }
            })
          }
        }
        if (url.includes('action=get_series_categories') || url.includes('action=get_series')) {
          return { ok: true, status: 200, json: async () => [] }
        }
        return {
          ok: true,
          status: 200,
          json: async () => ({ user_info: { auth: 1, status: 'Active' } })
        }
      }
      throw new Error(`Unexpected URL: ${url}`)
    }

    const win: Record<string, unknown> = {
      localStorage,
      fetch: mockFetch,
      crypto: crypto.webcrypto
    }
    const ctx = vm.createContext({
      window: win,
      localStorage,
      fetch: mockFetch,
      TextEncoder,
      TextDecoder,
      Uint8Array,
      btoa,
      atob,
      setTimeout,
      clearTimeout,
      encodeURIComponent,
      decodeURIComponent,
      URL,
      Object,
      Array,
      Number,
      String,
      Boolean,
      Math,
      Date,
      JSON,
      Error,
      Promise,
      isFinite
    })

    vm.runInContext(fs.readFileSync(path.join(tizenDir, 'js/xtream.js'), 'utf8'), ctx)
    vm.runInContext(fs.readFileSync(path.join(tizenDir, 'js/api.js'), 'utf8'), ctx)

    const xtream = win.TV2026Xtream as {
      testAndSave: (u: string, user: string, pass: string) => Promise<{ status: string }>
      clearCache: () => void
    }
    const api = win.TV2026Api as {
      saveConfig: (url: string, tok: string) => void
      detectBestMode: () => Promise<{ mode: string; fallbackFromPc?: boolean }>
      get: (p: string) => Promise<Record<string, unknown>>
      post: (p: string, b: unknown) => Promise<Record<string, unknown>>
      isDirectMode: () => boolean
    }

    // 1. Rejects invalid Xtream credentials
    await expect(xtream.testAndSave('http://iptv.test:8080', 'alice', 'bad')).rejects.toThrow(
      /refusés/
    )

    // 2. Saves valid Xtream credentials
    const saved = await xtream.testAndSave('http://iptv.test:8080/', 'alice', 's3cr3t')
    expect(saved.status).toBe('Active')

    // 3. Configure PC + simulate PC powered off -> automatic fallback to direct standalone mode
    api.saveConfig('http://192.168.1.54:8765', 'tok123')
    pcOnline = false
    const bestOffline = await api.detectBestMode()
    expect(bestOffline).toEqual({ mode: 'direct', fallbackFromPc: true })
    expect(api.isDirectMode()).toBe(true)

    // 4. Browse movies, search, save favorite/progress, and resolve direct stream URLs
    const lib = await api.get('/api/library')
    expect(lib.standaloneOffline).toBe(true)

    const movies = (await api.get('/api/browse?kind=movie&page=1&pageSize=36')) as {
      total: number
      items: Array<{ id: number; title: string }>
    }
    expect(movies.total).toBe(1)
    expect(movies.items[0]?.title).toBe('Dune 2021')

    const movieLink = await api.post('/api/media-link', { type: 'movie', id: 777 })
    expect(movieLink.directXtream).toBe(true)
    expect(movieLink.streamUrl).toBe('http://iptv.test:8080/movie/alice/s3cr3t/777.mkv')

    const liveLink = await api.post('/api/media-link', { type: 'live', id: 101 })
    expect(liveLink.streamUrl).toBe('http://iptv.test:8080/live/alice/s3cr3t/101.ts')
    expect(liveLink.fallbackStreamUrl).toBe('http://iptv.test:8080/live/alice/s3cr3t/101.m3u8')

    await api.post('/api/progress', {
      type: 'movie',
      id: 777,
      title: 'Dune 2021',
      positionSecs: 600,
      durationSecs: 9000
    })
    const resume = (await api.get('/api/resume')) as {
      items: Array<{ id: number; image: string | null }>
    }
    expect(resume.items[0]?.id).toBe(777)
    expect(resume.items[0]?.image).toBe('https://img.example/dune.jpg')

    // 4b. Cold-restart episode resume: load series, save progress, wipe memory cache, then resume
    await api.get('/api/series?id=99')
    await api.post('/api/progress', {
      type: 'episode',
      id: 9001,
      seriesId: 99,
      title: 'Andor S01E01',
      positionSecs: 420,
      durationSecs: 2400
    })
    xtream.clearCache()
    // Re-saving progress on cold cache must preserve stored cover
    await api.post('/api/progress', {
      type: 'episode',
      id: 9001,
      seriesId: 99,
      title: 'Andor S01E01',
      positionSecs: 450,
      durationSecs: 2400
    })
    const coldResume = (await api.get('/api/resume')) as {
      items: Array<{ id: number; image: string | null }>
    }
    expect(coldResume.items[0]?.id).toBe(9001)
    expect(coldResume.items[0]?.image).toBe('https://img.example/andor.jpg')

    const coldEpLink = await api.post('/api/media-link', {
      type: 'episode',
      id: 9001,
      seriesId: 99
    })
    expect(coldEpLink.streamUrl).toBe('http://iptv.test:8080/series/alice/s3cr3t/9001.mkv')
    expect(coldEpLink.title).toBe('Kassa')
    expect(coldEpLink.resumeSecs).toBe(445)

    // 5. When PC comes back online -> detectBestMode prefers PC automatically
    pcOnline = true
    const bestOnline = await api.detectBestMode()
    expect(bestOnline).toEqual({ mode: 'pc' })
    expect(api.isDirectMode()).toBe(false)
  })

  it('serves authenticated /api/tizen/bundle and self-heals OTA loader on crash', async () => {
    const srv = new RemoteServer(null, '127.0.0.1')
    servers.push(srv)
    srv.attach(makeDeps())
    const st = await srv.configure({ enabled: true, port: 0 })

    // 1. Unauthenticated request rejected with 401
    const unauth = await fetch(`${st.baseUrl}/api/tizen/bundle`, { headers: { Origin: 'file://' } })
    expect(unauth.status).toBe(401)

    // 2. Pair via PIN -> Bearer token fetches full atomic OTA bundle
    const pairRes = await fetch(`${st.baseUrl}/pair-pin`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: 'file://' },
      body: JSON.stringify({ pin: st.pairingPin, bearer: true })
    })
    const { sessionToken, otaKey } = (await pairRes.json()) as {
      sessionToken: string
      otaKey: string
    }
    expect(otaKey).toMatch(/^[0-9a-f]{64}$/)

    const bundleRes = await fetch(`${st.baseUrl}/api/tizen/bundle`, {
      headers: { Authorization: `Bearer ${sessionToken}`, Origin: 'file://' }
    })
    expect(bundleRes.status).toBe(200)
    expect(bundleRes.headers.get('access-control-allow-origin')).toBe('file://')
    const bundle = (await bundleRes.json()) as {
      hash: string
      mac: string
      css: string
      bodyHtml: string
      scripts: { xtream: string; api: string; avplay: string; app: string }
    }
    expect(bundle.hash).toMatch(/^[0-9a-f]{16}$/)
    expect(bundle.mac).toMatch(/^[0-9a-f]{64}$/)
    expect(bundle.css.length).toBeGreaterThan(500)
    expect(bundle.bodyHtml).toContain('id="appShell"')
    expect(bundle.scripts.xtream).toContain('TV2026Xtream')
    expect(bundle.scripts.app).toContain('__TV2026_APP_BOOTED__')

    // Ensure Chromium 69 CORS-incompatible `keepalive` is NEVER present in api.js / avplay.js
    expect(bundle.scripts.api).not.toContain('fetchOpts.keepalive')

    // 3. Simulate loader.js against (a) tampered MAC bundle -> rejected, then (b) validly signed broken bundle -> 3-boot anti-loop
    const store = new Map<string, string>()
    store.set(
      'tv2026_tizen_conn_v1',
      JSON.stringify({ serverUrl: 'http://192.168.1.54:8765', sessionToken: 'tok123', otaKey })
    )
    const localStorage = {
      getItem: (k: string) => (store.has(k) ? store.get(k)! : null),
      setItem: (k: string, v: string) => void store.set(k, String(v)),
      removeItem: (k: string) => void store.delete(k)
    }
    const brokenParts = {
      css: 'body{}',
      bodyHtml: '<div>broken</div>',
      scripts: { xtream: '', api: '', avplay: '', app: '/* fails to set __TV2026_APP_BOOTED__ */' }
    }
    const brokenHash = computeTizenBundleHash(brokenParts)
    const brokenBundleSigned = {
      ...brokenParts,
      hash: brokenHash,
      mac: signTizenOtaBundle(brokenParts, otaKey)
    }
    const tamperedBundle = {
      ...brokenBundleSigned,
      mac: '0'.repeat(64)
    }
    const loaderSource = fs.readFileSync(path.join(tizenDir, 'js/loader.js'), 'utf8')

    const runLoaderBoot = async (remotePayload: unknown) => {
      const loadedSrcs: string[] = []
      const reload = vi.fn()
      const rootEl = { innerHTML: '' }
      const baseCssEl = { disabled: false }
      const documentMock = {
        getElementById: (id: string) =>
          id === 'tv2026Root' ? rootEl : id === 'tv2026BaseCss' ? baseCssEl : null,
        head: { appendChild: vi.fn() },
        createElement: () => ({
          id: '',
          src: '',
          textContent: '',
          onload: null as (() => void) | null,
          onerror: null
        }),
        body: {
          appendChild: (el: { src: string; onload: (() => void) | null }) => {
            if (el.src) {
              loadedSrcs.push(el.src)
              if (el.onload) el.onload()
            }
          }
        }
      }
      const win: Record<string, unknown> = {
        localStorage,
        location: { reload },
        crypto: crypto.webcrypto
      }
      const ctx = vm.createContext({
        window: win,
        document: documentMock,
        localStorage,
        fetch: async () => ({ ok: true, status: 200, json: async () => remotePayload }),
        TextEncoder,
        Uint8Array,
        setTimeout,
        clearTimeout,
        Promise,
        JSON,
        Boolean,
        Error
      })
      vm.runInContext(loaderSource, ctx)
      await new Promise((r) => setTimeout(r, 40))
      return { loadedSrcs, reload, rootEl }
    }

    // Boot 0 (tampered MAC): rejected immediately, never cached, boots embedded copy
    const b0 = await runLoaderBoot(tamperedBundle)
    expect(b0.reload).not.toHaveBeenCalled()
    expect(store.has('tv2026_tizen_ota_v1')).toBe(false)
    expect(b0.loadedSrcs).toEqual(['js/xtream.js', 'js/api.js', 'js/avplay.js', 'js/app.js'])

    // Boot 1 (validly signed broken bundle): detects __TV2026_APP_BOOTED__=false -> marks FAILED+BOOTING & reloads once
    const b1 = await runLoaderBoot(brokenBundleSigned)
    expect(b1.reload).toHaveBeenCalledTimes(1)
    expect(store.get('tv2026_tizen_ota_failed_v1')).toBe(brokenHash)
    expect(store.get('tv2026_tizen_ota_booting')).toBe(brokenHash)

    // Boot 2 (immediate reload): sees BOOTING_KEY -> clears BOOTING_KEY, boots embedded directly, 0 reloads
    const b2 = await runLoaderBoot(brokenBundleSigned)
    expect(b2.reload).not.toHaveBeenCalled()
    expect(store.has('tv2026_tizen_ota_booting')).toBe(false)
    expect(b2.loadedSrcs).toEqual(['js/xtream.js', 'js/api.js', 'js/avplay.js', 'js/app.js'])

    // Boot 3 (later TV relaunch with same broken PC): skips blacklisted hash cleanly, boots embedded, 0 reloads
    const b3 = await runLoaderBoot(brokenBundleSigned)
    expect(b3.reload).not.toHaveBeenCalled()
    expect(b3.loadedSrcs).toEqual(['js/xtream.js', 'js/api.js', 'js/avplay.js', 'js/app.js'])
  })
})

describe('Phone -> Samsung TV cast bridge & Guide TV search', () => {
  async function startAuthedServer(overrides?: Partial<RemoteServerDeps>) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tv2026-tizen-cast-'))
    tmpDirs.push(dir)
    const server = new RemoteServer(dir, '127.0.0.1')
    servers.push(server)
    server.attach(makeDeps(overrides))
    const status = await server.configure({ enabled: true, port: 0 })
    const pairRes = await fetch(`${status.baseUrl}/pair-pin`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pin: status.pairingPin, bearer: true })
    })
    const pairBody = (await pairRes.json()) as { sessionToken: string }
    const cookie = (pairRes.headers.get('set-cookie') ?? '').split(';')[0] ?? ''
    return {
      baseUrl: status.baseUrl!,
      bearer: `Bearer ${pairBody.sessionToken}`,
      cookie
    }
  }

  it('rejects Samsung TV commands with 409 when the TV is offline', async () => {
    const { baseUrl, cookie } = await startAuthedServer()
    for (const [route, body] of [
      ['/api/play', { target: 'samsung', type: 'library', id: 10 }],
      ['/api/player', { target: 'samsung', action: 'toggle' }],
      ['/api/nav', { target: 'samsung', action: 'ok' }],
      ['/api/tv-search', { target: 'samsung', query: 'Andor' }]
    ] as const) {
      const res = await fetch(`${baseUrl}${route}`, {
        method: 'POST',
        headers: { Cookie: cookie, 'Content-Type': 'application/json' },
        body: JSON.stringify(body)
      })
      expect(res.status).toBe(409)
    }
  })

  it('wakes Samsung TV long-poll instantly on phone play/player/nav/search and tracks offline cleanly', async () => {
    const { baseUrl, bearer, cookie } = await startAuthedServer()

    // 1. TV registers online & reports active playback state
    const p0 = await fetch(`${baseUrl}/api/tizen/poll`, {
      method: 'POST',
      headers: { Authorization: bearer, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        waitMs: 0,
        player: {
          active: true,
          state: 'playing',
          title: 'Blade Runner 2049',
          live: false,
          local: true,
          positionSecs: 320,
          durationSecs: 9800,
          audioTrack: 'fre',
          subtitleTrack: null
        }
      })
    })
    expect(p0.status).toBe(200)

    const stRes = await fetch(`${baseUrl}/api/state`, { headers: { Cookie: cookie } })
    const st = (await stRes.json()) as {
      tizen: {
        online: boolean
        player: { active: boolean; title: string; positionSecs: number; audioTrack: string | null }
      }
    }
    expect(st.tizen.online).toBe(true)
    expect(st.tizen.player.active).toBe(true)
    expect(st.tizen.player.title).toBe('Blade Runner 2049')
    expect(st.tizen.player.positionSecs).toBe(320)
    expect(st.tizen.player.audioTrack).toBe('fre')

    // 2. TV opens long-poll (waitMs=5000); phone sends play -> wakes immediately (<1s)
    const started = Date.now()
    const pollPromise = fetch(`${baseUrl}/api/tizen/poll`, {
      method: 'POST',
      headers: { Authorization: bearer, 'Content-Type': 'application/json' },
      body: JSON.stringify({ waitMs: 5000 })
    })
    await new Promise((r) => setTimeout(r, 30))

    const playRes = await fetch(`${baseUrl}/api/play`, {
      method: 'POST',
      headers: { Cookie: cookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({ target: 'samsung', type: 'library', id: 10, fromStart: true })
    })
    expect(playRes.status).toBe(200)
    const playJson = (await playRes.json()) as { target: string; title: string }
    expect(playJson.target).toBe('samsung')
    expect(playJson.title).toBe('Blade Runner 2049')

    const pollRes = await pollPromise
    expect(Date.now() - started).toBeLessThan(2000)
    const pollJson = (await pollRes.json()) as {
      commands: Array<{ type: string; payload?: { type: string; id: number }; fromStart?: boolean }>
    }
    expect(pollJson.commands).toHaveLength(1)
    expect(pollJson.commands[0]?.type).toBe('play')
    expect(pollJson.commands[0]?.payload).toEqual({ type: 'library', id: 10 })
    expect(pollJson.commands[0]?.fromStart).toBe(true)

    // 3. Player actions (valid + invalid) + nav + search
    const badAct = await fetch(`${baseUrl}/api/player`, {
      method: 'POST',
      headers: { Cookie: cookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({ target: 'samsung', action: 'fullscreen' })
    })
    expect(badAct.status).toBe(400)

    expect(
      (
        await fetch(`${baseUrl}/api/player`, {
          method: 'POST',
          headers: { Cookie: cookie, 'Content-Type': 'application/json' },
          body: JSON.stringify({ target: 'samsung', action: 'seek', value: 120.9 })
        })
      ).status
    ).toBe(200)
    expect(
      (
        await fetch(`${baseUrl}/api/nav`, {
          method: 'POST',
          headers: { Cookie: cookie, 'Content-Type': 'application/json' },
          body: JSON.stringify({ target: 'samsung', action: 'down' })
        })
      ).status
    ).toBe(200)
    expect(
      (
        await fetch(`${baseUrl}/api/tv-search`, {
          method: 'POST',
          headers: { Cookie: cookie, 'Content-Type': 'application/json' },
          body: JSON.stringify({ target: 'samsung', query: 'Andor' })
        })
      ).status
    ).toBe(200)

    const drainRes = await fetch(`${baseUrl}/api/tizen/poll`, {
      method: 'POST',
      headers: { Authorization: bearer, 'Content-Type': 'application/json' },
      body: JSON.stringify({ waitMs: 0 })
    })
    const drained = (await drainRes.json()) as { commands: Array<Record<string, unknown>> }
    expect(drained.commands).toEqual([
      { type: 'player', action: 'seek', value: 120 },
      { type: 'nav', action: 'down' },
      { type: 'search', query: 'Andor' }
    ])

    // 4. TV signals offline -> immediately reflected in /api/state
    await fetch(`${baseUrl}/api/tizen/poll`, {
      method: 'POST',
      headers: { Authorization: bearer, 'Content-Type': 'application/json' },
      body: JSON.stringify({ offline: true, waitMs: 0 })
    })
    const stOff = (await (
      await fetch(`${baseUrl}/api/state`, { headers: { Cookie: cookie } })
    ).json()) as {
      tizen: { online: boolean }
    }
    expect(stOff.tizen.online).toBe(false)
  })

  it('searches the TV Guide via GET /api/guide/search and scrubs forbidden URL tokens', async () => {
    const nowSecs = Math.floor(Date.now() / 1000)
    const searchGuideMock = vi.fn(async () => ({
      hits: [
        {
          title: 'Club Brugge – Anderlecht',
          description: 'Jupiler Pro League en direct',
          startSecs: nowSecs - 600,
          endSecs: nowSecs + 3000,
          channels: [
            {
              streamId: 501,
              name: 'DAZN Pro League 1 HD',
              categoryId: '10',
              icon: 'https://cdn.example/secret-pass/logo.png',
              epgChannelId: 'dazn1.be',
              number: 1,
              archive: false
            }
          ]
        }
      ],
      truncated: false,
      guideFetchedAt: Date.now(),
      guideProgrammes: 12345
    }))
    const refreshGuideMock = vi.fn(async () => 4321)

    const { baseUrl, cookie } = await startAuthedServer({
      getForbiddenUrlTokens: () => ['secret-pass'],
      searchGuide: searchGuideMock,
      refreshGuide: refreshGuideMock
    })

    // Query < 2 chars returns empty without calling backend
    const shortRes = await fetch(`${baseUrl}/api/guide/search?q=a`, { headers: { Cookie: cookie } })
    expect(shortRes.status).toBe(200)
    expect(((await shortRes.json()) as { hits: unknown[] }).hits).toEqual([])
    expect(searchGuideMock).not.toHaveBeenCalled()

    // Full query returns onAir + scrubbed channel icon
    const res = await fetch(`${baseUrl}/api/guide/search?q=Brugge`, { headers: { Cookie: cookie } })
    expect(res.status).toBe(200)
    const data = (await res.json()) as {
      hits: Array<{
        title: string
        onAir: boolean
        channels: Array<{ id: number; title: string; image: string | null }>
      }>
      guideProgrammes: number
    }
    expect(searchGuideMock).toHaveBeenCalledWith('Brugge', 60)
    expect(data.guideProgrammes).toBe(12345)
    expect(data.hits).toHaveLength(1)
    expect(data.hits[0]?.title).toBe('Club Brugge – Anderlecht')
    expect(data.hits[0]?.onAir).toBe(true)
    expect(data.hits[0]?.channels[0]).toEqual({
      id: 501,
      title: 'DAZN Pro League 1 HD',
      image: null
    })

    // POST /api/refresh target=guide runs refreshGuide
    const refRes = await fetch(`${baseUrl}/api/refresh`, {
      method: 'POST',
      headers: { Cookie: cookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({ target: 'guide' })
    })
    expect(refRes.status).toBe(202)
    await new Promise((r) => setTimeout(r, 30))
    expect(refreshGuideMock).toHaveBeenCalledTimes(1)
  })

  it('auto-provisions encrypted Xtream credentials on POST /api/tizen/direct-config for Bearer TV clients only', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tv2026-tizen-direct-'))
    tmpDirs.push(dir)
    const server = new RemoteServer(dir, '127.0.0.1')
    servers.push(server)
    server.attach(
      makeDeps({
        getXtreamCredentials: () => ({
          baseUrl: 'http://iptv.example.com:8080',
          username: 'charles',
          password: 'super-secret-password'
        })
      })
    )
    const status = await server.configure({ enabled: true, port: 0 })
    const pairRes = await fetch(`${status.baseUrl}/pair-pin`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pin: status.pairingPin, bearer: true })
    })
    const pairBody = (await pairRes.json()) as { sessionToken: string; otaKey: string }
    const cookie = (pairRes.headers.get('set-cookie') ?? '').split(';')[0] ?? ''

    // Cookie-only phone session MUST be rejected with 403
    const cookieRes = await fetch(`${status.baseUrl}/api/tizen/direct-config`, {
      method: 'POST',
      headers: { Cookie: cookie, 'Content-Type': 'application/json' },
      body: '{}'
    })
    expect(cookieRes.status).toBe(403)

    // Bearer TV client receives AES-256-GCM ciphertext (never plaintext password)
    const tvRes = await fetch(`${status.baseUrl}/api/tizen/direct-config`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${pairBody.sessionToken}`,
        'Content-Type': 'application/json'
      },
      body: '{}'
    })
    expect(tvRes.status).toBe(200)
    const rawText = await tvRes.text()
    expect(rawText).not.toContain('super-secret-password')
    const data = JSON.parse(rawText) as {
      ok: boolean
      available: boolean
      encrypted: { v: number; iv: string; ct: string }
    }
    expect(data.available).toBe(true)
    expect(data.encrypted.v).toBe(1)

    // Decrypt using WebCrypto subtle with domain-separated HMAC-SHA256 key (exact same path as tizen-app/js/xtream.js)
    const hmacKey = await crypto.webcrypto.subtle.importKey(
      'raw',
      new TextEncoder().encode(pairBody.otaKey),
      { name: 'HMAC', hash: { name: 'SHA-256' } },
      false,
      ['sign']
    )
    const keyBytes = await crypto.webcrypto.subtle.sign(
      'HMAC',
      hmacKey,
      new TextEncoder().encode('tv2026-tizen-direct-config-v1')
    )
    const aesKey = await crypto.webcrypto.subtle.importKey(
      'raw',
      keyBytes,
      { name: 'AES-GCM' },
      false,
      ['decrypt']
    )
    const plainBuf = await crypto.webcrypto.subtle.decrypt(
      { name: 'AES-GCM', iv: Buffer.from(data.encrypted.iv, 'base64') },
      aesKey,
      Buffer.from(data.encrypted.ct, 'base64')
    )
    expect(JSON.parse(new TextDecoder().decode(plainBuf))).toEqual({
      baseUrl: 'http://iptv.example.com:8080',
      username: 'charles',
      password: 'super-secret-password'
    })
  })

  it('enforces Bearer-only on /api/tizen/poll, preserves queued commands on telemetryOnly, and hides direct-config when unavailable', async () => {
    const { baseUrl, bearer, cookie } = await startAuthedServer({
      getXtreamCredentials: () => null
    })

    // Cookie-only phone session MUST be rejected on /api/tizen/poll
    const cookiePoll = await fetch(`${baseUrl}/api/tizen/poll`, {
      method: 'POST',
      headers: { Cookie: cookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({ waitMs: 0 })
    })
    expect(cookiePoll.status).toBe(403)

    // TV comes online
    expect(
      (
        await fetch(`${baseUrl}/api/tizen/poll`, {
          method: 'POST',
          headers: { Authorization: bearer, 'Content-Type': 'application/json' },
          body: JSON.stringify({ waitMs: 0 })
        })
      ).status
    ).toBe(200)

    // direct-config returns available: false when PC has no Xtream credentials (e.g. M3U mode)
    const noDirectRes = await fetch(`${baseUrl}/api/tizen/direct-config`, {
      method: 'POST',
      headers: { Authorization: bearer, 'Content-Type': 'application/json' },
      body: '{}'
    })
    expect(noDirectRes.status).toBe(200)
    expect(await noDirectRes.json()).toEqual({ ok: true, available: false })

    // Phone enqueues a command, then TV pushes telemetryOnly=true -> command MUST NOT be drained
    expect(
      (
        await fetch(`${baseUrl}/api/nav`, {
          method: 'POST',
          headers: { Cookie: cookie, 'Content-Type': 'application/json' },
          body: JSON.stringify({ target: 'samsung', action: 'ok' })
        })
      ).status
    ).toBe(200)

    const teleRes = await fetch(`${baseUrl}/api/tizen/poll`, {
      method: 'POST',
      headers: { Authorization: bearer, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        telemetryOnly: true,
        waitMs: 0,
        player: {
          active: true,
          state: 'paused',
          title: 'Test',
          positionSecs: 42,
          durationSecs: 100
        }
      })
    })
    expect(teleRes.status).toBe(200)
    expect(((await teleRes.json()) as { commands: unknown[] }).commands).toEqual([])

    // Regular poll still receives the queued command!
    const drainRes = await fetch(`${baseUrl}/api/tizen/poll`, {
      method: 'POST',
      headers: { Authorization: bearer, 'Content-Type': 'application/json' },
      body: JSON.stringify({ waitMs: 0 })
    })
    expect(((await drainRes.json()) as { commands: unknown[] }).commands).toEqual([
      { type: 'nav', action: 'ok' }
    ])
  })

  it('produces identical Tizen OTA bundle hashes across CRLF and LF line endings', () => {
    const lfBundle = loadTizenOtaBundle()
    expect(lfBundle).not.toBeNull()

    const crlfDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tv2026-tizen-crlf-'))
    tmpDirs.push(crlfDir)
    fs.mkdirSync(path.join(crlfDir, 'css'), { recursive: true })
    fs.mkdirSync(path.join(crlfDir, 'js'), { recursive: true })
    const srcDir = path.resolve(process.cwd(), 'tizen-app')
    for (const rel of [
      'index.html',
      'css/app.css',
      'js/xtream.js',
      'js/api.js',
      'js/avplay.js',
      'js/app.js'
    ]) {
      const content = fs.readFileSync(path.join(srcDir, rel), 'utf8').replace(/\r?\n/g, '\r\n')
      fs.writeFileSync(path.join(crlfDir, rel), content, 'utf8')
    }
    const crlfBundle = loadTizenOtaBundle(crlfDir)
    expect(crlfBundle?.hash).toBe(lfBundle?.hash)
  })
})

describe('Remote playback activity tracking (PC "Qui regarde quoi")', () => {
  it('round-trips optional client tag in media tokens while staying backwards-compatible', () => {
    const secret = 'test-secret-token-123456'
    const tizenTok = signMediaToken(secret, { type: 'movie', id: 7, client: 'tizen' })
    const phoneTok = signMediaToken(secret, { type: 'library', id: 10, client: 'phone' })
    const legacyTok = signMediaToken(secret, { type: 'live', id: 3 })

    expect(verifyMediaToken(secret, tizenTok)?.client).toBe('tizen')
    expect(verifyMediaToken(secret, phoneTok)?.client).toBe('phone')
    expect(verifyMediaToken(secret, legacyTok)?.client).toBeUndefined()
  })

  it('tracks Samsung TV online/playback, Phone Safari HLS + progress, Phone VLC /media/, and deduplicates Tizen', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tv2026-activity-'))
    tmpDirs.push(tmpDir)
    const sampleFile = path.join(tmpDir, 'movie.mp4')
    fs.writeFileSync(sampleFile, Buffer.alloc(4096, 0x41))

    // Fake HlsTranscodeManager so we test Safari & Tizen HLS activity without spawning ffmpeg.
    let activeHls: HlsSessionInfo | null = null
    const fakeHls = {
      isAvailable: () => true,
      hasActiveRemoteSession: () => activeHls !== null && !activeHls.local,
      getActiveSession: () => activeHls,
      isServingTv: () => activeHls?.client === 'tizen',
      start: async (input: HlsStartInput): Promise<HlsSessionInfo> => {
        activeHls = {
          sessionId: 'hls-test-1',
          client: input.client === 'tizen' ? 'tizen' : 'safari',
          title: input.title,
          local: input.local,
          live: input.live,
          startSecs: input.startSecs ?? 0,
          durationSecs: 3600,
          videoMode: 'copy-ts',
          audioTracks: [],
          selectedAudio: 0,
          playlistPath: '/hls/hls-test-1/index.m3u8'
        }
        return activeHls
      },
      stop: (sid?: string) => {
        if (!activeHls || (sid && sid !== activeHls.sessionId)) return false
        activeHls = null
        return true
      },
      stopAll: () => {
        activeHls = null
      },
      disposeForShutdown: () => {
        activeHls = null
      },
      serveAsset: async () => undefined
    } as unknown as HlsTranscodeManager

    const emit = vi.fn()
    const server = new RemoteServer(tmpDir, '127.0.0.1', fakeHls)
    servers.push(server)
    server.attach(
      makeDeps({
        emit: emit as unknown as RemoteServerDeps['emit'],
        getLibraryItem: (id) =>
          id === 10
            ? {
                id: 10,
                kind: 'movie',
                source: 'download',
                streamId: 42,
                seriesId: null,
                seriesName: null,
                season: null,
                episode: null,
                title: 'Blade Runner 2049',
                image: null,
                filePath: sampleFile,
                sizeBytes: 4096,
                addedAt: 1,
                containerExtension: 'mp4'
              }
            : null,
        resolveLibraryFile: async (p) => (p === sampleFile ? p : null)
      })
    )

    const initial = await server.configure({ enabled: true, port: 0 })
    expect(initial.tizenOnline).toBe(false)
    expect(initial.activities).toEqual([])

    const pairRes = await fetch(`${initial.baseUrl}/pair-pin`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pin: initial.pairingPin, bearer: true })
    })
    const pairBody = (await pairRes.json()) as { sessionToken: string }
    const bearer = `Bearer ${pairBody.sessionToken}`
    const cookie = (pairRes.headers.get('set-cookie') ?? '').split(';')[0] ?? ''

    // 1. Samsung TV comes online & plays a streaming episode
    emit.mockClear()
    await fetch(`${initial.baseUrl}/api/tizen/poll`, {
      method: 'POST',
      headers: { Authorization: bearer, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        waitMs: 0,
        player: {
          active: true,
          state: 'playing',
          title: 'Andor S01E01',
          live: false,
          local: false,
          positionSecs: 125,
          durationSecs: 2400
        }
      })
    })
    let st = server.getStatus()
    expect(st.tizenOnline).toBe(true)
    expect(st.activities).toEqual([
      {
        id: 'samsung',
        device: 'samsung',
        player: 'tizen',
        title: 'Andor S01E01',
        state: 'playing',
        live: false,
        local: false,
        positionSecs: 125,
        durationSecs: 2400
      }
    ])
    expect(emit).toHaveBeenCalledWith(
      EventChannels.REMOTE_SERVER_STATUS,
      expect.objectContaining({ tizenOnline: true })
    )

    // 2. Samsung TV pauses -> state updates immediately
    await fetch(`${initial.baseUrl}/api/tizen/poll`, {
      method: 'POST',
      headers: { Authorization: bearer, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        waitMs: 0,
        player: {
          active: true,
          state: 'paused',
          title: 'Andor S01E01',
          live: false,
          local: false,
          positionSecs: 130,
          durationSecs: 2400
        }
      })
    })
    expect(server.getStatus().activities[0]?.state).toBe('paused')

    // 3. Phone starts local Safari HLS simultaneously -> BOTH TV & Phone appear!
    const hlsRes = await fetch(`${initial.baseUrl}/api/hls/start`, {
      method: 'POST',
      headers: { Cookie: cookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({ type: 'library', id: 10, startSecs: 60 })
    })
    expect(hlsRes.status).toBe(200)
    st = server.getStatus()
    expect(st.activities).toHaveLength(2)
    expect(st.activities.find((a) => a.device === 'phone')).toEqual({
      id: 'phone-hls',
      device: 'phone',
      player: 'safari',
      title: 'Blade Runner 2049',
      state: 'playing',
      live: false,
      local: true,
      positionSecs: 60,
      durationSecs: 3600
    })

    // Phone reports progress -> updates Safari activity positionSecs
    await fetch(`${initial.baseUrl}/api/progress`, {
      method: 'POST',
      headers: { Cookie: cookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({ type: 'library', id: 10, positionSecs: 315, durationSecs: 3600 })
    })
    expect(server.getStatus().activities.find((a) => a.device === 'phone')?.positionSecs).toBe(315)

    // Phone stops Safari HLS -> disappears
    await fetch(`${initial.baseUrl}/api/hls/stop`, {
      method: 'POST',
      headers: { Cookie: cookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId: 'hls-test-1' })
    })
    expect(server.getStatus().activities.map((a) => a.device)).toEqual(['samsung'])

    // 4. Samsung TV requests /media/ link (client: 'tizen') while telemetry is active -> deduplicated!
    const tizenLinkRes = await fetch(`${initial.baseUrl}/api/media-link`, {
      method: 'POST',
      headers: { Authorization: bearer, 'Content-Type': 'application/json' },
      body: JSON.stringify({ type: 'library', id: 10, client: 'tizen' })
    })
    const tizenLink = (await tizenLinkRes.json()) as { streamUrl: string }
    const tizenMediaGet = await fetch(tizenLink.streamUrl)
    expect(tizenMediaGet.status).toBe(200)
    await tizenMediaGet.arrayBuffer()
    expect(server.getStatus().activities.filter((a) => a.device === 'samsung')).toHaveLength(1)

    // 5. Phone VLC requests /media/ link: HEAD does not trigger, GET registers phone VLC activity
    const phoneLinkRes = await fetch(`${initial.baseUrl}/api/media-link`, {
      method: 'POST',
      headers: { Cookie: cookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({ type: 'library', id: 10 })
    })
    const phoneLink = (await phoneLinkRes.json()) as { streamUrl: string }
    const headRes = await fetch(phoneLink.streamUrl, { method: 'HEAD' })
    expect(headRes.status).toBe(200)
    expect(server.getStatus().activities.some((a) => a.player === 'vlc')).toBe(false)

    const vlcGet = await fetch(phoneLink.streamUrl)
    expect(vlcGet.status).toBe(200)
    await vlcGet.arrayBuffer()
    expect(server.getStatus().activities.find((a) => a.player === 'vlc')).toEqual({
      id: 'phone-vlc:phone:library:10',
      device: 'phone',
      player: 'vlc',
      title: 'Blade Runner 2049',
      state: 'playing',
      live: false,
      local: true
    })

    // 6. Samsung TV goes offline -> tizenOnline becomes false and Samsung telemetry disappears
    await fetch(`${initial.baseUrl}/api/tizen/poll`, {
      method: 'POST',
      headers: { Authorization: bearer, 'Content-Type': 'application/json' },
      body: JSON.stringify({ offline: true })
    })
    expect(server.getStatus().tizenOnline).toBe(false)
    expect(server.getStatus().activities.some((a) => a.id === 'samsung')).toBe(false)
  })

  it('holds ConnectionLock continuously during Samsung TV remote playback, pauses and proxy->HLS fallback without releasing to downloads', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tv2026-tizen-lock-'))
    tmpDirs.push(tmpDir)

    let activeHls: HlsSessionInfo | null = null
    const fakeHls = {
      isAvailable: () => true,
      hasActiveRemoteSession: () => activeHls !== null && !activeHls.local,
      getActiveSession: () => activeHls,
      isServingTv: () => activeHls?.client === 'tizen',
      start: async (input: HlsStartInput): Promise<HlsSessionInfo> => {
        activeHls = {
          sessionId: 'hls-fallback-1',
          client: input.client === 'tizen' ? 'tizen' : 'safari',
          title: input.title,
          local: input.local,
          live: input.live,
          startSecs: input.startSecs ?? 0,
          durationSecs: 2400,
          videoMode: 'transcode-h264',
          audioTracks: [],
          selectedAudio: 0,
          playlistPath: '/hls/hls-fallback-1/index.m3u8'
        }
        return activeHls
      },
      stop: () => {
        activeHls = null
        return true
      },
      stopAll: () => {
        activeHls = null
      },
      disposeForShutdown: () => {
        activeHls = null
      },
      serveAsset: async () => undefined
    } as unknown as HlsTranscodeManager

    const lock = new ConnectionLock()
    const server = new RemoteServer(tmpDir, '127.0.0.1', fakeHls)
    servers.push(server)
    server.attach(
      makeDeps({
        getVodStream: (id) =>
          id === 500
            ? {
                streamId: 500,
                name: 'And Just Like That S03E06',
                streamIcon: null,
                rating: 7.5,
                containerExtension: 'mkv',
                categoryId: '1',
                year: 2025,
                addedAt: 100
              }
            : null,
        resolveMediaStream: () => ({ url: 'http://198.51.100.10/stream.mkv' }),
        streamLock: {
          current: () => lock.current(),
          acquire: () => lock.acquire('playback'),
          release: (tok) => lock.release(tok)
        }
      })
    )

    const initial = await server.configure({ enabled: true, port: 0 })
    const pairRes = await fetch(`${initial.baseUrl}/pair-pin`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pin: initial.pairingPin, bearer: true })
    })
    const { sessionToken } = (await pairRes.json()) as { sessionToken: string }
    const bearer = `Bearer ${sessionToken}`

    // Simulate active download holding ConnectionLock
    const dlTok = await lock.acquire('download')
    const preempted = vi.fn(() => lock.release(dlTok))
    lock.onPreemptRequested((holder) => {
      if (holder === 'download') preempted()
    })

    // 1. Samsung TV requests non-local /api/media-link -> immediately preempts download!
    const linkRes = await fetch(`${initial.baseUrl}/api/media-link`, {
      method: 'POST',
      headers: { Authorization: bearer, 'Content-Type': 'application/json' },
      body: JSON.stringify({ type: 'movie', id: 500, client: 'tizen' })
    })
    expect(linkRes.status).toBe(200)
    await new Promise((r) => setTimeout(r, 20))
    expect(preempted).toHaveBeenCalledTimes(1)
    expect(lock.current()).toBe('playback')

    // 2. Samsung TV reports active remote playback (playing & paused) -> lock stays held!
    await fetch(`${initial.baseUrl}/api/tizen/poll`, {
      method: 'POST',
      headers: { Authorization: bearer, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        waitMs: 0,
        player: {
          active: true,
          state: 'paused',
          title: 'And Just Like That S03E06',
          live: false,
          local: false,
          positionSecs: 400,
          durationSecs: 2400
        }
      })
    })
    expect(lock.current()).toBe('playback')

    // 3. Track lock releases during proxy -> HLS fallback: MUST NEVER drop to busy:false!
    const busyDrops: boolean[] = []
    const offBusy = lock.onBusyChange((s) => {
      if (!s.busy) busyDrops.push(true)
    })

    const hlsStart = await fetch(`${initial.baseUrl}/api/hls/start`, {
      method: 'POST',
      headers: { Authorization: bearer, 'Content-Type': 'application/json' },
      body: JSON.stringify({ type: 'movie', id: 500, client: 'tizen', startSecs: 400 })
    })
    expect(hlsStart.status).toBe(200)
    expect(busyDrops).toEqual([])
    expect(lock.current()).toBe('playback')

    // Even if HLS stops while Tizen telemetry still reports active remote playback, lock stays held!
    await fetch(`${initial.baseUrl}/api/hls/stop`, {
      method: 'POST',
      headers: { Authorization: bearer, 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId: 'hls-fallback-1' })
    })
    expect(busyDrops).toEqual([])
    expect(lock.current()).toBe('playback')
    offBusy()

    // 4. Switching to a LOCAL file releases ConnectionLock immediately so downloads can run!
    await fetch(`${initial.baseUrl}/api/tizen/poll`, {
      method: 'POST',
      headers: { Authorization: bearer, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        waitMs: 0,
        player: {
          active: true,
          state: 'playing',
          title: 'Blade Runner 2049',
          live: false,
          local: true,
          positionSecs: 10,
          durationSecs: 7200
        }
      })
    })
    expect(lock.isBusy()).toBe(false)

    // 5. Going back to remote playback re-acquires lock, and offline:true releases it immediately!
    await fetch(`${initial.baseUrl}/api/tizen/poll`, {
      method: 'POST',
      headers: { Authorization: bearer, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        waitMs: 0,
        player: {
          active: true,
          state: 'playing',
          title: 'And Just Like That S03E06',
          live: false,
          local: false,
          positionSecs: 410,
          durationSecs: 2400
        }
      })
    })
    await new Promise((r) => setTimeout(r, 20))
    expect(lock.current()).toBe('playback')

    await fetch(`${initial.baseUrl}/api/tizen/poll`, {
      method: 'POST',
      headers: { Authorization: bearer, 'Content-Type': 'application/json' },
      body: JSON.stringify({ offline: true })
    })
    expect(lock.isBusy()).toBe(false)
  })

  it('supports scoped search with totals & library hits, next-up resume, persistent download queue state, and nextEp/handoff payloads', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tv2026-ux-api-'))
    tmpDirs.push(dir)
    const server = new RemoteServer(dir, '127.0.0.1')
    servers.push(server)

    const enqueueDownload = vi.fn(async () => ({ ok: true as const, item: { id: 'dl-1' } }))
    const searchSeriesSpy = vi.fn(() => ({
      total: 42,
      page: 1,
      pageSize: 10,
      items: [
        {
          seriesId: 99,
          name: 'Fallout',
          cover: null,
          categoryId: '1',
          rating: 8.6,
          year: '2024',
          plot: null,
          genre: null,
          lastModified: 0
        }
      ]
    }))
    const searchVodSpy = vi.fn(() => ({
      total: 3,
      page: 1,
      pageSize: 1,
      items: [
        {
          streamId: 500,
          name: 'Mission: Impossible - Fallout',
          streamIcon: null,
          categoryId: '1',
          rating: 7.7,
          year: '2018',
          addedAt: 0,
          containerExtension: 'mp4'
        }
      ]
    }))

    const cachedSeries = {
      seriesId: 99,
      name: 'Fallout',
      cover: 'https://img.example/fallout.jpg',
      plot: 'Post-apocalyptic series',
      rating: 8.6,
      year: '2024',
      genre: 'Sci-Fi',
      seasons: [
        {
          seasonNumber: 1,
          name: 'Saison 1',
          episodes: [
            {
              episodeId: 9901,
              season: 1,
              episodeNum: 1,
              title: 'The End',
              containerExtension: 'mkv',
              durationSecs: 3600,
              image: null
            },
            {
              episodeId: 9902,
              season: 1,
              episodeNum: 2,
              title: 'The Target',
              containerExtension: 'mkv',
              durationSecs: 3500,
              image: null
            },
            {
              episodeId: 9903,
              season: 1,
              episodeNum: 3,
              title: 'The Head',
              containerExtension: 'mkv',
              durationSecs: 3400,
              image: null
            }
          ]
        }
      ]
    }

    server.attach(
      makeDeps({
        searchSeries: searchSeriesSpy,
        searchVodStreams: searchVodSpy,
        listLibrary: () => [
          {
            id: 10,
            kind: 'movie',
            source: 'extra',
            streamId: null,
            seriesId: null,
            seriesName: null,
            season: null,
            episode: null,
            title: 'Fallout (NAS 4K)',
            image: null,
            filePath: '/nas/fallout.mkv',
            sizeBytes: 4_000_000_000,
            addedAt: 1,
            containerExtension: 'mkv'
          }
        ],
        listProgress: () => [
          {
            kind: 'series',
            itemId: 9901,
            seriesId: 99,
            name: 'Fallout S01E01',
            image: null,
            positionSecs: 3550,
            durationSecs: 3600,
            watched: true,
            updatedAt: 200
          }
        ],
        getCachedSeriesInfo: (seriesId) => (seriesId === 99 ? cachedSeries : null),
        getSeriesInfo: async (seriesId) => (seriesId === 99 ? cachedSeries : cachedSeries),
        getVodStream: (id) =>
          id === 500
            ? {
                streamId: 500,
                name: 'Mission: Impossible - Fallout',
                streamIcon: null,
                categoryId: '1',
                rating: 7.7,
                year: '2018',
                addedAt: 0,
                containerExtension: 'mp4'
              }
            : null,
        listActiveDownloads: () => [
          { kind: 'movie', streamId: 500, status: 'downloading' },
          { kind: 'series', streamId: 9902, status: 'queued' }
        ],
        enqueueDownload
      })
    )

    const initial = await server.configure({ enabled: true, port: 0 })
    const pairRes = await fetch(`${initial.baseUrl}/pair-pin`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pin: initial.pairingPin, bearer: true })
    })
    const cookie = (pairRes.headers.get('set-cookie') ?? '').split(';')[0] ?? ''
    const { sessionToken } = (await pairRes.json()) as { sessionToken: string }
    const bearer = `Bearer ${sessionToken}`

    // 1. Scoped search: scope=series returns series + live totals across all scopes (including library!)
    const sRes = await fetch(`${initial.baseUrl}/api/search?q=fallout&scope=series&page=1&pageSize=10`, {
      headers: { Cookie: cookie }
    })
    expect(sRes.status).toBe(200)
    const sJson = (await sRes.json()) as {
      movies: unknown[]
      series: Array<{ id: number; title: string }>
      live: unknown[]
      library: unknown[]
      totals: { movies: number; series: number; live: number; library: number }
      scope: string
    }
    expect(sJson.scope).toBe('series')
    expect(sJson.series).toHaveLength(1)
    expect(sJson.series[0]?.title).toBe('Fallout')
    expect(sJson.movies).toHaveLength(0)
    expect(sJson.library).toHaveLength(0)
    expect(sJson.totals).toEqual({ movies: 3, series: 42, live: 0, library: 1 })
    expect(searchSeriesSpy).toHaveBeenCalledWith(expect.objectContaining({ query: 'fallout', page: 1, pageSize: 10 }))

    // Scope=library returns the local NAS match
    const lRes = await fetch(`${initial.baseUrl}/api/search?q=fallout&scope=library`, {
      headers: { Cookie: cookie }
    })
    const lJson = (await lRes.json()) as { library: Array<{ libraryId: number; title: string }> }
    expect(lJson.library).toHaveLength(1)
    expect(lJson.library[0]?.title).toBe('Fallout (NAS 4K)')

    // 2. /api/resume auto-suggests S01E02 (nextUp: true) after S01E01 is watched
    const rRes = await fetch(`${initial.baseUrl}/api/resume`, { headers: { Cookie: cookie } })
    expect(rRes.status).toBe(200)
    const rJson = (await rRes.json()) as {
      items: Array<{ id: number; seriesId: number | null; title: string; nextUp?: boolean }>
    }
    expect(rJson.items).toHaveLength(1)
    expect(rJson.items[0]).toMatchObject({ id: 9902, seriesId: 99, title: 'Fallout S01E02', nextUp: true })

    // 3. /api/movie & /api/series expose persistent queued state; season download skips already-queued episodes
    const mRes = await fetch(`${initial.baseUrl}/api/movie?id=500`, { headers: { Cookie: cookie } })
    expect(((await mRes.json()) as { queued: boolean }).queued).toBe(true)

    const serRes = await fetch(`${initial.baseUrl}/api/series?id=99`, { headers: { Cookie: cookie } })
    const serJson = (await serRes.json()) as {
      seasons: Array<{ episodes: Array<{ id: number; queued: boolean }> }>
    }
    expect(serJson.seasons[0]?.episodes.map((e) => ({ id: e.id, queued: e.queued }))).toEqual([
      { id: 9901, queued: false },
      { id: 9902, queued: true },
      { id: 9903, queued: false }
    ])

    const dlSeasonRes = await fetch(`${initial.baseUrl}/api/download`, {
      method: 'POST',
      headers: { Cookie: cookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({ kind: 'season', seriesId: 99, seasonNumber: 1 })
    })
    expect(dlSeasonRes.status).toBe(200)
    // Episode 9902 is already queued, so only 9901 and 9903 are added!
    expect(((await dlSeasonRes.json()) as { added: number; skipped: number })).toMatchObject({
      added: 2,
      skipped: 1
    })
    expect(enqueueDownload).toHaveBeenCalledTimes(2)

    // 4. POST /api/play (target: samsung) forwards nextEp & exposes payload on /api/state for handoff
    await fetch(`${initial.baseUrl}/api/tizen/poll`, {
      method: 'POST',
      headers: { Authorization: bearer, 'Content-Type': 'application/json' },
      body: JSON.stringify({ waitMs: 0 })
    })
    const playRes = await fetch(`${initial.baseUrl}/api/play`, {
      method: 'POST',
      headers: { Cookie: cookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        type: 'episode',
        id: 9901,
        seriesId: 99,
        target: 'samsung',
        nextEp: { payload: { type: 'episode', id: 9902, seriesId: 99 }, title: 'Fallout S01E02', startSecs: 0 }
      })
    })
    expect(playRes.status).toBe(200)

    const pollCmdRes = await fetch(`${initial.baseUrl}/api/tizen/poll`, {
      method: 'POST',
      headers: { Authorization: bearer, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        waitMs: 0,
        player: {
          active: true,
          state: 'playing',
          title: 'Fallout S01E01',
          live: false,
          local: false,
          positionSecs: 120,
          durationSecs: 3600
        }
      })
    })
    const pollJson = (await pollCmdRes.json()) as {
      commands: Array<{ type: string; nextEp?: { payload: { id: number }; title: string } }>
    }
    expect(pollJson.commands[0]?.type).toBe('play')
    expect(pollJson.commands[0]?.nextEp).toMatchObject({
      payload: { type: 'episode', id: 9902, seriesId: 99 },
      title: 'Fallout S01E02'
    })

    const stateRes = await fetch(`${initial.baseUrl}/api/state`, { headers: { Cookie: cookie } })
    const stateJson = (await stateRes.json()) as {
      tizen: { player: { payload: { type: string; id: number; seriesId?: number } | null } }
    }
    expect(stateJson.tizen.player.payload).toEqual({ type: 'episode', id: 9901, seriesId: 99 })
  })

  it('auto-hides Tizen OSD action bars after pausing and resuming playback', async () => {
    vi.useFakeTimers()
    try {
      const makeClassList = () => {
        const set = new Set<string>()
        return {
          add: (...cls: string[]) => cls.forEach((c) => set.add(c)),
          remove: (...cls: string[]) => cls.forEach((c) => set.delete(c)),
          toggle: (c: string, force?: boolean) => {
            if (force === undefined) {
              if (set.has(c)) set.delete(c)
              else set.add(c)
            } else if (force) set.add(c)
            else set.delete(c)
          },
          contains: (c: string) => set.has(c)
        }
      }
      const elements = new Map<string, Record<string, unknown>>()
      const getEl = (id: string) => {
        let el = elements.get(id)
        if (!el) {
          el = {
            id,
            textContent: '',
            style: {},
            classList: makeClassList(),
            focus: vi.fn(),
            pause: vi.fn(),
            play: vi.fn().mockResolvedValue(undefined),
            removeAttribute: vi.fn(),
            setAttribute: vi.fn(),
            load: vi.fn(),
            paused: false
          }
          elements.set(id, el)
        }
        return el
      }

      let avState = 'IDLE'
      const mockAvplay = {
        open: vi.fn(() => {
          avState = 'IDLE'
        }),
        setDisplayRect: vi.fn(),
        setDisplayMethod: vi.fn(),
        setListener: vi.fn(),
        prepareAsync: vi.fn((ok: () => void) => {
          avState = 'READY'
          ok()
        }),
        getDuration: vi.fn(() => 7200_000),
        getTotalTrackInfo: vi.fn(() => []),
        play: vi.fn(() => {
          avState = 'PLAYING'
        }),
        pause: vi.fn(() => {
          avState = 'PAUSED'
        }),
        stop: vi.fn(() => {
          avState = 'IDLE'
        }),
        close: vi.fn(() => {
          avState = 'NONE'
        }),
        getState: vi.fn(() => avState)
      }

      const sandboxWindow: Record<string, unknown> = {
        addEventListener: vi.fn(),
        webapis: { avplay: mockAvplay },
        TV2026Api: {
          post: vi.fn(async (url: string) => {
            if (url === '/api/media-link') {
              return { streamUrl: 'http://192.168.1.50:8765/media/tok', title: 'Test Film', durationSecs: 7200 }
            }
            return { ok: true }
          })
        }
      }
      const sandboxDocument = {
        hidden: false,
        body: { classList: makeClassList() },
        getElementById: getEl,
        addEventListener: vi.fn()
      }

      const code = fs.readFileSync(path.resolve('tizen-app/js/avplay.js'), 'utf8')
      const ctx = vm.createContext({
        window: sandboxWindow,
        document: sandboxDocument,
        URL,
        setTimeout,
        clearTimeout,
        Date,
        Math,
        Number,
        String,
        Boolean,
        Array,
        Object,
        JSON,
        isFinite
      })
      vm.runInContext(code, ctx)

      const player = sandboxWindow.TV2026Player as {
        play: (payload: { type: string; id: number }, opts?: { title?: string }) => Promise<void>
        togglePause: () => void
        pause: () => void
        resume: () => void
        isOsdVisible: () => boolean
        getState: () => { state: string }
      }

      // 1. Start playback -> OSD visible, then auto-hides after 4.5s
      await player.play({ type: 'movie', id: 42 }, { title: 'Test Film' })
      expect(player.getState().state).toBe('playing')
      expect(player.isOsdVisible()).toBe(true)
      vi.advanceTimersByTime(4600)
      expect(player.isOsdVisible()).toBe(false)

      // 2. Pause -> OSD appears and stays visible indefinitely while paused
      player.togglePause()
      expect(player.getState().state).toBe('paused')
      expect(player.isOsdVisible()).toBe(true)
      vi.advanceTimersByTime(15000)
      expect(player.isOsdVisible()).toBe(true)

      // 3. Resume -> OSD MUST auto-hide cleanly (~2.5s) instead of staying stuck!
      player.togglePause()
      expect(player.getState().state).toBe('playing')
      expect(player.isOsdVisible()).toBe(true)
      vi.advanceTimersByTime(2600)
      expect(player.isOsdVisible()).toBe(false)

      // 4. Mid-playback network error while PAUSED must NOT auto-resume playback in empty room
      const listener = mockAvplay.setListener.mock.calls[0]?.[0] as {
        oncurrentplaytime: (ms: number) => void
        onerror: (errType: string) => void
      }
      listener.oncurrentplaytime(2000)
      player.pause()
      expect(player.getState().state).toBe('paused')
      const playCallsBeforeDrop = mockAvplay.play.mock.calls.length
      listener.onerror('PLAYER_ERROR_CONNECTION_FAILED')
      expect(player.getState().state).toBe('paused')
      expect(mockAvplay.play.mock.calls.length).toBe(playCallsBeforeDrop)

      // Pressing resume after a drop while paused reconnects cleanly
      player.resume()
      expect(player.getState().state).toBe('playing')
    } finally {
      vi.useRealTimers()
    }
  })

  it('stops a paused Samsung TV playback from PC via stopRemoteActivity, ignores stale active polls, and releases the IPTV lock', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tv2026-tizen-stop-'))
    const lock = new ConnectionLock()
    const acquireSpy = vi.fn(() => lock.acquire('playback'))
    const releaseSpy = vi.fn((tok: Parameters<ConnectionLock['release']>[0]) => lock.release(tok))
    const srv = new RemoteServer(dir, '127.0.0.1')
    try {
      srv.attach(
        makeDeps({
          getMasterConnectionId: () => 'default',
          streamLock: {
            current: () => lock.current(),
            acquire: acquireSpy,
            release: releaseSpy,
            hasFreeSlot: () => !lock.isBusy()
          }
        })
      )
      await srv.configure({ enabled: true, port: 0 })
      const initial = srv.getStatus()
      const pinRes = await fetch(`${initial.baseUrl}/pair-pin`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ pin: initial.pairingPin, bearer: true })
      })
      const { sessionToken } = (await pinRes.json()) as { sessionToken: string }
      const bearer = `Bearer ${sessionToken}`

      // 1. Samsung TV reports paused remote playback (sourceId=undefined via telemetry)
      const poll1 = await fetch(`${initial.baseUrl}/api/tizen/poll`, {
        method: 'POST',
        headers: { Authorization: bearer, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          waitMs: 0,
          player: {
            active: true,
            state: 'paused',
            title: 'Ray Gunn (2026)',
            live: false,
            local: false,
            positionSecs: 5146,
            durationSecs: 7327
          }
        })
      })
      expect(poll1.status).toBe(200)
      expect(srv.getStatus().activities).toHaveLength(1)
      expect(srv.getStatus().activities[0]).toMatchObject({
        device: 'samsung',
        title: 'Ray Gunn (2026)',
        state: 'paused'
      })
      expect(lock.isBusy()).toBe(true)
      expect(releaseSpy).not.toHaveBeenCalled()

      // 2. User clicks "⏹ Arrêter" on the PC RemoteActivityBar
      const afterStop = srv.stopRemoteActivity('samsung')
      expect(afterStop.activities).toHaveLength(0)
      expect(lock.isBusy()).toBe(false)
      expect(releaseSpy).toHaveBeenCalledTimes(1)

      // 3. Stale in-flight telemetryOnly poll carrying active:true MUST NOT resurrect banner/lock
      //    and MUST NOT consume the queued stop command!
      const staleTelemetry = await fetch(`${initial.baseUrl}/api/tizen/poll`, {
        method: 'POST',
        headers: { Authorization: bearer, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          telemetryOnly: true,
          player: {
            active: true,
            state: 'paused',
            title: 'Ray Gunn (2026)',
            live: false,
            local: false,
            positionSecs: 5146,
            durationSecs: 7327
          }
        })
      })
      expect(staleTelemetry.status).toBe(200)
      expect(srv.getStatus().activities).toHaveLength(0)
      expect(lock.isBusy()).toBe(false)

      // 4. Next real TV poll (even still carrying active:true before handling stop) receives stop
      //    and still does NOT resurrect the banner or re-acquire the lock!
      const poll2 = await fetch(`${initial.baseUrl}/api/tizen/poll`, {
        method: 'POST',
        headers: { Authorization: bearer, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          waitMs: 0,
          player: {
            active: true,
            state: 'paused',
            title: 'Ray Gunn (2026)',
            live: false,
            local: false,
            positionSecs: 5146,
            durationSecs: 7327
          }
        })
      })
      const p2 = (await poll2.json()) as { commands: Array<{ type: string; action?: string }> }
      expect(p2.commands).toEqual([{ type: 'player', action: 'stop' }])
      expect(srv.getStatus().activities).toHaveLength(0)
      expect(lock.isBusy()).toBe(false)
    } finally {
      await srv.stop()
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it('queues resync / toggleLiveSync commands to Samsung TV and serves POST /api/feedback from paired remote', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tv2026-tizen-sync-fb-'))
    const sendFeedback = vi.fn(async () => ({
      mode: 'relay' as const,
      issueNumber: 77,
      issueUrl: 'https://github.com/charles331/zapp/issues/77',
      fallbackUrl: 'https://github.com/charles331/zapp/issues/new',
      markdown: 'ok'
    }))
    const srv = new RemoteServer(dir, '127.0.0.1')
    try {
      srv.attach(makeDeps({ sendFeedback }))
      await srv.configure({ enabled: true, port: 0 })
      const initial = srv.getStatus()
      const pinRes = await fetch(`${initial.baseUrl}/pair-pin`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ pin: initial.pairingPin, bearer: true })
      })
      const { sessionToken } = (await pinRes.json()) as { sessionToken: string }
      const bearer = `Bearer ${sessionToken}`

      // Bring Samsung TV online
      await fetch(`${initial.baseUrl}/api/tizen/poll`, {
        method: 'POST',
        headers: { Authorization: bearer, 'Content-Type': 'application/json' },
        body: JSON.stringify({ waitMs: 0 })
      })

      // Phone sends resync & toggleLiveSync to Samsung TV
      const rSync = await fetch(`${initial.baseUrl}/api/player`, {
        method: 'POST',
        headers: { Authorization: bearer, 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'resync', target: 'samsung' })
      })
      expect(rSync.status).toBe(200)
      const rMode = await fetch(`${initial.baseUrl}/api/player`, {
        method: 'POST',
        headers: { Authorization: bearer, 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'toggleLiveSync', target: 'samsung' })
      })
      expect(rMode.status).toBe(200)

      const poll = await fetch(`${initial.baseUrl}/api/tizen/poll`, {
        method: 'POST',
        headers: { Authorization: bearer, 'Content-Type': 'application/json' },
        body: JSON.stringify({ waitMs: 0 })
      })
      const pJson = (await poll.json()) as { commands: Array<{ type: string; action?: string }> }
      expect(pJson.commands).toEqual([
        { type: 'player', action: 'resync' },
        { type: 'player', action: 'toggleLiveSync' }
      ])

      // Phone sends voluntary feedback through POST /api/feedback
      const fbRes = await fetch(`${initial.baseUrl}/api/feedback`, {
        method: 'POST',
        headers: { Authorization: bearer, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          category: 'sync',
          title: 'Son décalé sur France 2',
          message: 'Décalage son après 20 min en direct',
          includeLogs: true,
          source: 'iphone-remote'
        })
      })
      expect(fbRes.status).toBe(200)
      const fbJson = (await fbRes.json()) as { ok: boolean; mode: string; issueNumber: number }
      expect(fbJson).toMatchObject({ ok: true, mode: 'relay', issueNumber: 77 })
      expect(sendFeedback).toHaveBeenCalledWith({
        category: 'sync',
        title: 'Son décalé sur France 2',
        message: 'Décalage son après 20 min en direct',
        includeLogs: true,
        source: 'iphone-remote'
      })
    } finally {
      await srv.stop()
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('LG webOS OTA bundle & client kind', () => {
  const webosPlayer = fs
    .readFileSync(path.resolve(__dirname, '../../webos-app/js/player-webos.js'), 'utf8')
    .replace(/\r\n/g, '\n')
  const samsungPlayer = fs
    .readFileSync(path.resolve(__dirname, '../../tizen-app/js/avplay.js'), 'utf8')
    .replace(/\r\n/g, '\n')

  /** Same check as tizen-app/js/loader.js verifyBundleAuthenticity (SHA-256 prefix + HMAC-SHA256). */
  const verifiesLikeLoader = (
    bundle: { hash: string; mac?: string } & Parameters<typeof canonicalTizenBundlePayload>[0],
    otaKey: string
  ): boolean => {
    const canonical = canonicalTizenBundlePayload(bundle)
    const hash = crypto.createHash('sha256').update(canonical).digest('hex').slice(0, 16)
    const mac = crypto
      .createHmac('sha256', Buffer.from(otaKey, 'utf8'))
      .update(canonical)
      .digest('hex')
    return hash === bundle.hash && mac === bundle.mac
  }

  it('accepts tizen and webos as TV client kinds only', () => {
    expect(isTvClient('tizen')).toBe(true)
    expect(isTvClient('webos')).toBe(true)
    for (const v of ['phone', 'safari', 'WEBOS', '', null, undefined, 1])
      expect(isTvClient(v)).toBe(false)
  })

  it('assembles the webOS bundle with the LG player, without AVPlay, matching the staged .ipk hash', () => {
    const tizen = loadTizenOtaBundle()
    const webos = loadWebosOtaBundle()
    expect(tizen).not.toBeNull()
    expect(webos).not.toBeNull()
    if (!tizen || !webos) return
    expect(webos.scripts.avplay).toBe(webosPlayer)
    expect(webos.scripts.avplay).not.toBe(samsungPlayer)
    expect(webos.scripts.avplay).not.toContain('webapis.avplay')
    expect(webos.bodyHtml).not.toContain('application/avplayer')
    expect(tizen.bodyHtml).toContain('application/avplayer')
    expect(webos.scripts.app).toBe(tizen.scripts.app)
    expect(webos.css).toBe(tizen.css)
    expect(webos.hash).not.toBe(tizen.hash)
    expect(webos.hash).toBe(computeTizenBundleHash(webos))

    const otaKey = 'k'.repeat(64)
    const signed = { ...webos, mac: signTizenOtaBundle(webos, otaKey) }
    expect(verifiesLikeLoader(signed, otaKey)).toBe(true)
    expect(
      verifiesLikeLoader(
        { ...signed, scripts: { ...signed.scripts, avplay: samsungPlayer } },
        otaKey
      )
    ).toBe(false)

    // build-ipk.mjs stamps the same hash and points the loader at the webOS endpoint
    const stageDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tv2026-webos-stage-'))
    tmpDirs.push(stageDir)
    stageWebosApp(stageDir)
    const loader = fs.readFileSync(path.join(stageDir, 'js/loader.js'), 'utf8')
    expect(loader).toContain(`var EMBEDDED_HASH = '${webos.hash}';`)
    expect(loader).toContain("'/api/webos/bundle'")
    expect(loader).not.toContain("'/api/tizen/bundle'")
    expect(loader).toContain("'js/player-webos.js'")
    expect(fs.existsSync(path.join(stageDir, 'js/avplay.js'))).toBe(false)
    expect(
      fs.readFileSync(path.join(stageDir, 'js/player-webos.js'), 'utf8').replace(/\r\n/g, '\n')
    ).toBe(webosPlayer)
  })

  it('serves a signed /api/webos/bundle and applies the TV codec profile to client webos', async () => {
    const srv = new RemoteServer(null, '127.0.0.1')
    servers.push(srv)
    srv.attach(makeDeps())
    const st = await srv.configure({ enabled: true, port: 0 })

    const unauth = await fetch(`${st.baseUrl}/api/webos/bundle`, { headers: { Origin: 'file://' } })
    expect(unauth.status).toBe(401)

    const pairRes = await fetch(`${st.baseUrl}/pair-pin`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: 'file://' },
      body: JSON.stringify({ pin: st.pairingPin, bearer: true })
    })
    const { sessionToken, otaKey } = (await pairRes.json()) as {
      sessionToken: string
      otaKey: string
    }
    const auth = { Authorization: `Bearer ${sessionToken}`, Origin: 'file://' }

    const bundleRes = await fetch(`${st.baseUrl}/api/webos/bundle`, { headers: auth })
    expect(bundleRes.status).toBe(200)
    const bundle = (await bundleRes.json()) as Parameters<typeof verifiesLikeLoader>[0]
    expect(bundle.scripts.avplay).toBe(webosPlayer)
    expect(verifiesLikeLoader(bundle, otaKey)).toBe(true)

    const tizenRes = await fetch(`${st.baseUrl}/api/tizen/bundle`, { headers: auth })
    const tizenBundle = (await tizenRes.json()) as Parameters<typeof verifiesLikeLoader>[0]
    expect(tizenBundle.scripts.avplay).toBe(samsungPlayer)
    expect(tizenBundle.hash).not.toBe(bundle.hash)

    const linkRes = await fetch(`${st.baseUrl}/api/media-link`, {
      method: 'POST',
      headers: { ...auth, 'Content-Type': 'application/json' },
      body: JSON.stringify({ type: 'library', id: 10, client: 'webos' })
    })
    expect(linkRes.status).toBe(200)
    const link = (await linkRes.json()) as {
      streamUrl: string
      resumeSecs: number
      needsAudioTranscode: boolean
    }
    expect(link.resumeSecs).toBe(1415)
    expect(typeof link.needsAudioTranscode).toBe('boolean')

    // Non-TV clients do not get the TV profile metadata
    const phoneRes = await fetch(`${st.baseUrl}/api/media-link`, {
      method: 'POST',
      headers: { ...auth, 'Content-Type': 'application/json' },
      body: JSON.stringify({ type: 'library', id: 10, client: 'lg' })
    })
    expect(((await phoneRes.json()) as { resumeSecs?: number }).resumeSecs).toBeUndefined()
  })
})

describe('Samsung TV priority over phone VLC/Safari proxy on 1-connection IPTV', () => {
  function makeStubHlsManager(): {
    manager: HlsTranscodeManager
    stopAllSpy: ReturnType<typeof vi.fn>
    getActive: () => HlsSessionInfo | null
  } {
    let active: HlsSessionInfo | null = null
    const stopAllSpy = vi.fn(() => {
      active = null
    })
    const manager = {
      isAvailable: () => true,
      hasActiveRemoteSession: () => Boolean(active && !active.local),
      getActiveSession: () => active,
      isServingTv: () => active?.client === 'tizen',
      start: vi.fn(async (input: HlsStartInput) => {
        active = {
          sessionId: 'hls-test-1',
          client: input.client ?? 'safari',
          title: input.title,
          local: input.local,
          live: input.live,
          startSecs: input.startSecs ?? 0,
          durationSecs: 3600,
          videoMode: 'transcode-h264',
          audioTracks: [],
          selectedAudio: 0,
          playlistPath: '/hls/hls-test-1/index.m3u8'
        }
        return active
      }),
      stop: vi.fn(() => {
        active = null
        return true
      }),
      stopAll: stopAllSpy,
      disposeForShutdown: vi.fn()
    } as unknown as HlsTranscodeManager
    return { manager, stopAllSpy, getActive: () => active }
  }

  it('blocks phone VLC/Safari proxy & stale VLC /media/ retries while Samsung TV streams on a 1-slot source, while allowing local library & 2nd source', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tv2026-tizen-prio-'))
    tmpDirs.push(dir)
    const lockMaster = new ConnectionLock(1)
    const lockChild = new ConnectionLock(1)
    const resolveStreamSpy = vi.fn(() => ({ url: 'https://cdn.example/movie.mkv' }))
    const { manager: hlsMgr, stopAllSpy, getActive } = makeStubHlsManager()
    const srv = new RemoteServer(dir, '127.0.0.1', hlsMgr)
    servers.push(srv)

    srv.attach(
      makeDeps({
        getMasterConnectionId: () => 'master',
        listConnections: () => [
          { id: 'master', name: 'Principal', isMaster: true, includeInMix: true, maxConnections: 1 },
          { id: 'child', name: 'Backup', isMaster: false, includeInMix: false, maxConnections: 1 }
        ],
        getVodStream: (id, sid) => ({
          sourceId: sid ?? 'master',
          streamId: id,
          name: id === 42 ? '4KL Les Aventuriers' : 'Autre film',
          streamIcon: null,
          rating: 8,
          addedAt: 1,
          categoryId: '1',
          containerExtension: 'mkv',
          year: 1981
        }),
        resolveMediaStream: resolveStreamSpy,
        streamLock: {
          current: (sid) => (sid === 'child' ? lockChild : lockMaster).current(),
          acquire: (sid) => (sid === 'child' ? lockChild : lockMaster).acquire('playback'),
          release: (tok, sid) => (sid === 'child' ? lockChild : lockMaster).release(tok),
          getCapacity: (sid) => (sid === 'child' ? lockChild : lockMaster).getCapacity(),
          hasFreeSlot: (sid) => {
            const l = sid === 'child' ? lockChild : lockMaster
            return l.activeCount < l.getCapacity()
          }
        }
      })
    )

    const st = await srv.configure({ enabled: true, port: 0 })
    const pairRes = await fetch(`${st.baseUrl}/pair-pin`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pin: st.pairingPin, bearer: true })
    })
    const { sessionToken } = (await pairRes.json()) as { sessionToken: string }
    const cookie = (pairRes.headers.get('set-cookie') ?? '').split(';')[0] ?? ''
    const bearer = `Bearer ${sessionToken}`

    // 0. Before TV starts: phone mints a VLC /media/<token> link AND starts Safari HLS on 'master'
    const prePhoneLinkRes = await fetch(`${st.baseUrl}/api/media-link`, {
      method: 'POST',
      headers: { Cookie: cookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({ type: 'movie', id: 99, sourceId: 'master' })
    })
    expect(prePhoneLinkRes.status).toBe(200)
    const prePhoneLink = (await prePhoneLinkRes.json()) as { streamUrl: string }

    const prePhoneHls = await fetch(`${st.baseUrl}/api/hls/start`, {
      method: 'POST',
      headers: { Cookie: cookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({ type: 'movie', id: 99, sourceId: 'master' })
    })
    expect(prePhoneHls.status).toBe(200)
    expect(getActive()?.client).toBe('safari')

    // 1. Samsung TV registers online, then phone launches movie 42 on Samsung TV
    await fetch(`${st.baseUrl}/api/tizen/poll`, {
      method: 'POST',
      headers: { Authorization: bearer, 'Content-Type': 'application/json' },
      body: JSON.stringify({ waitMs: 0, player: { active: false } })
    })
    const tvPlayRes = await fetch(`${st.baseUrl}/api/play`, {
      method: 'POST',
      headers: { Cookie: cookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({ target: 'samsung', type: 'movie', id: 42, sourceId: 'master' })
    })
    expect(tvPlayRes.status).toBe(200)
    // Phone Safari HLS on the same 1-slot source MUST be preempted immediately!
    expect(stopAllSpy).toHaveBeenCalled()
    expect(getActive()).toBeNull()

    // Samsung TV confirms active remote playback on 'master'
    await fetch(`${st.baseUrl}/api/tizen/poll`, {
      method: 'POST',
      headers: { Authorization: bearer, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        waitMs: 0,
        player: {
          active: true,
          state: 'playing',
          title: '4KL Les Aventuriers',
          live: false,
          local: false,
          positionSecs: 120,
          durationSecs: 6900
        }
      })
    })
    resolveStreamSpy.mockClear()

    // 2. While Samsung TV streams on 'master':
    //    - Phone /api/media-link (VLC) on 'master' -> 409
    const blockedVlc = await fetch(`${st.baseUrl}/api/media-link`, {
      method: 'POST',
      headers: { Cookie: cookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({ type: 'movie', id: 99, sourceId: 'master' })
    })
    expect(blockedVlc.status).toBe(409)
    expect(((await blockedVlc.json()) as { error: string }).error).toContain('La TV utilise déjà')

    //    - Phone /api/hls/start (Safari) on 'master' -> 409
    const blockedHls = await fetch(`${st.baseUrl}/api/hls/start`, {
      method: 'POST',
      headers: { Cookie: cookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({ type: 'movie', id: 99, sourceId: 'master' })
    })
    expect(blockedHls.status).toBe(409)

    //    - Stale/background iPhone VLC retry on the pre-minted /media/<token> -> 409 without touching upstream!
    const staleVlcRetry = await fetch(prePhoneLink.streamUrl)
    expect(staleVlcRetry.status).toBe(409)
    expect(resolveStreamSpy).not.toHaveBeenCalled()

    //    - Local Bibliothèque file on phone -> 200 OK (uses 0 IPTV connection)
    const localPhoneRes = await fetch(`${st.baseUrl}/api/media-link`, {
      method: 'POST',
      headers: { Cookie: cookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({ type: 'library', id: 10 })
    })
    expect(localPhoneRes.status).toBe(200)

    //    - Second IPTV source ('child') on phone -> 200 OK
    const childPhoneRes = await fetch(`${st.baseUrl}/api/media-link`, {
      method: 'POST',
      headers: { Cookie: cookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({ type: 'movie', id: 99, sourceId: 'child' })
    })
    expect(childPhoneRes.status).toBe(200)

    // 3. Once Samsung TV stops, phone /api/media-link on 'master' succeeds immediately
    await fetch(`${st.baseUrl}/api/tizen/poll`, {
      method: 'POST',
      headers: { Authorization: bearer, 'Content-Type': 'application/json' },
      body: JSON.stringify({ waitMs: 0, player: { active: false } })
    })
    const unblockedPhoneRes = await fetch(`${st.baseUrl}/api/media-link`, {
      method: 'POST',
      headers: { Cookie: cookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({ type: 'movie', id: 99, sourceId: 'master' })
    })
    expect(unblockedPhoneRes.status).toBe(200)
  })

  it('allows concurrent Samsung TV + phone streaming when the IPTV source has capacity >= 2', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tv2026-tizen-2slot-'))
    tmpDirs.push(dir)
    const lock = new ConnectionLock(2)
    const srv = new RemoteServer(dir, '127.0.0.1')
    servers.push(srv)

    srv.attach(
      makeDeps({
        getMasterConnectionId: () => 'master',
        listConnections: () => [
          { id: 'master', name: 'Principal', isMaster: true, includeInMix: true, maxConnections: 2 }
        ],
        getVodStream: (id) => ({
          sourceId: 'master',
          streamId: id,
          name: 'Film 2-slots',
          streamIcon: null,
          rating: 8,
          addedAt: 1,
          categoryId: '1',
          containerExtension: 'mkv',
          year: 2024
        }),
        resolveMediaStream: () => ({ url: 'https://cdn.example/movie.mkv' }),
        streamLock: {
          current: () => lock.current(),
          acquire: () => lock.acquire('playback'),
          release: (tok) => lock.release(tok),
          getCapacity: () => lock.getCapacity(),
          hasFreeSlot: () => lock.activeCount < lock.getCapacity()
        }
      })
    )

    const st = await srv.configure({ enabled: true, port: 0 })
    const pairRes = await fetch(`${st.baseUrl}/pair-pin`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pin: st.pairingPin, bearer: true })
    })
    const { sessionToken } = (await pairRes.json()) as { sessionToken: string }
    const cookie = (pairRes.headers.get('set-cookie') ?? '').split(';')[0] ?? ''

    // Samsung TV streaming on 2-slot 'master'
    await fetch(`${st.baseUrl}/api/tizen/poll`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${sessionToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        waitMs: 0,
        player: { active: true, state: 'playing', title: 'Film TV', live: false, local: false }
      })
    })

    // Phone /api/media-link on same 2-slot 'master' MUST be allowed
    const phoneRes = await fetch(`${st.baseUrl}/api/media-link`, {
      method: 'POST',
      headers: { Cookie: cookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({ type: 'movie', id: 99, sourceId: 'master' })
    })
    expect(phoneRes.status).toBe(200)
  })
})
