/**
 * M3U source service + unified stream-URL resolver (Xtream OR M3U).
 *
 * Responsibilities:
 *  - Fetch/read & parse the configured M3U playlist (remote HTTP(S) URL or local
 *    file) with size & timeout guards.
 *  - Persist movies, series (+ pre-built series_info_cache), live channels and
 *    encrypted stream URLs into SQLite atomically.
 *  - Deduplicate closely spaced refreshes ("Tout mettre à jour" calls catalog +
 *    series + live in sequence; we fetch & parse the M3U only ONCE).
 *  - Resolve canonical playback/download URLs transparently for both Xtream and
 *    M3U sources (`resolveStreamUrl`).
 */

import { readFile, stat } from 'node:fs/promises'
import type { ConnectionTestResult, SourceType } from '@shared/index'
import { catalogRepo, epgRepo, getDb, liveRepo, m3uRepo, seriesRepo, settingsRepo } from '../store'
import * as versionsRepo from '../store/versionsRepo'
import { getM3uConfig } from '../secrets/m3uConfig'
import { getMasterConnectionId, getSourceTypeFor } from '../secrets/connectionsStore'
import { streamUrlTransform } from '../secrets/urlCipher'
import { getXtreamClient, XtreamError } from '../xtream'
import { clearEpgMemoryCache } from '../xtream/liveService'
import { appLog } from '../log/logger'
import { scrubSecrets } from '../log/scrub'
import { fetchUpstreamSafe } from '../remoteServer/mediaStream'
import { parseM3u, type ParsedM3uPlaylist } from './parser'

const FETCH_TIMEOUT_MS = 60_000
/** Guard against accidentally loading a multi-gigabyte video file as a playlist. */
const MAX_PLAYLIST_BYTES = 150 * 1024 * 1024
/** Reuse a freshly imported M3U snapshot across back-to-back catalog/series/live calls. */
const IMPORT_DEDUP_MS = 15_000

const lastImportAtBySource = new Map<string, number>()
const importInFlightBySource = new Map<string, Promise<ParsedM3uPlaylist>>()

function resolveSid(sourceId?: string): string {
  return sourceId || getMasterConnectionId()
}

/** Active source mode for a connection (defaults to Master / legacy settings). */
export function getActiveSourceType(sourceId?: string): SourceType {
  if (sourceId) {
    return getSourceTypeFor(sourceId)
  }
  try {
    return getSourceTypeFor(getMasterConnectionId())
  } catch {
    try {
      return settingsRepo.getSettings().sourceType
    } catch {
      return 'xtream'
    }
  }
}

/** True when the given connection (or Master) is M3U. */
export function isM3uSource(sourceId?: string): boolean {
  return getActiveSourceType(sourceId) === 'm3u'
}

/** Clear cached catalogues + EPG + M3U URLs for one connection (or all if omitted). */
export function clearAllCatalogCaches(sourceId?: string): void {
  getDb().transaction(() => {
    catalogRepo.clearAll(sourceId)
    seriesRepo.clearAll(sourceId)
    liveRepo.clearAll(sourceId)
    epgRepo.clearGuide(sourceId)
    m3uRepo.clearAll(sourceId)
  })()
  clearEpgMemoryCache(sourceId)
  if (sourceId) {
    lastImportAtBySource.delete(sourceId)
  } else {
    lastImportAtBySource.clear()
  }
}

/** Reset the M3U import dedup window (e.g. after the user edits their M3U config). */
export function invalidateM3uImportCache(sourceId?: string): void {
  if (sourceId) {
    lastImportAtBySource.delete(sourceId)
  } else {
    lastImportAtBySource.clear()
  }
}

async function readM3uText(sourceId?: string): Promise<string> {
  const cfg = getM3uConfig(sourceId)
  if (!cfg) {
    throw new XtreamError(
      'NO_CREDENTIALS',
      'Aucune playlist M3U configurée. Ajoute une URL ou un fichier dans Réglages → Connexion.'
    )
  }

  if (cfg.inputKind === 'file') {
    let st
    try {
      st = await stat(cfg.location)
    } catch {
      throw new XtreamError('NOT_FOUND', `Fichier M3U introuvable : ${cfg.location}`)
    }
    if (!st.isFile()) {
      throw new XtreamError('MALFORMED', 'Le chemin M3U sélectionné n’est pas un fichier.')
    }
    if (st.size > MAX_PLAYLIST_BYTES) {
      throw new XtreamError('MALFORMED', 'Fichier M3U trop volumineux (> 150 Mo).')
    }
    return readFile(cfg.location, 'utf-8')
  }

  // Remote HTTP(S) playlist.
  // Same guard as the media proxy: no redirect from a public host to a LAN /
  // loopback address (SSRF), bounded number of hops.
  let res: Response
  let cleanup: () => void = () => undefined
  try {
    ;({ res, cleanup } = await fetchUpstreamSafe(
      cfg.location,
      'GET',
      { 'user-agent': 'tv2026', accept: '*/*' },
      AbortSignal.timeout(FETCH_TIMEOUT_MS)
    ))
  } catch (e) {
    const msg = scrubSecrets(e instanceof Error ? e.message : String(e))
    throw new XtreamError('NETWORK_ERROR', `Impossible de télécharger la playlist M3U : ${msg}`)
  }
  try {
    if (!res.ok) {
      throw new XtreamError(
        res.status === 401 || res.status === 403 ? 'AUTH_FAILED' : 'NETWORK_ERROR',
        `Playlist M3U inaccessible (HTTP ${res.status}).`
      )
    }
    const cl = Number(res.headers.get('content-length') ?? '')
    if (Number.isFinite(cl) && cl > MAX_PLAYLIST_BYTES) {
      throw new XtreamError('MALFORMED', 'Playlist M3U trop volumineuse (> 150 Mo).')
    }
    if (!res.body) {
      return await res.text()
    }
    // Stream-read with a hard byte ceiling so pasting a live video URL cannot exhaust RAM.
    const reader = res.body.getReader()
    const chunks: Buffer[] = []
    let received = 0
    try {
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        if (!value || value.length === 0) continue
        received += value.length
        if (received > MAX_PLAYLIST_BYTES) {
          await reader.cancel().catch(() => undefined)
          throw new XtreamError('MALFORMED', 'Playlist M3U trop volumineuse (> 150 Mo).')
        }
        chunks.push(Buffer.from(value))
      }
    } finally {
      reader.releaseLock()
    }
    return Buffer.concat(chunks, received).toString('utf-8')
  } finally {
    cleanup()
  }
}

/** Fetch/read & parse the configured M3U playlist without mutating SQLite. */
export async function loadM3uPlaylist(sourceId?: string): Promise<ParsedM3uPlaylist> {
  const text = await readM3uText(sourceId)
  const parsed = parseM3u(text)
  if (parsed.streamUrls.length === 0) {
    throw new XtreamError(
      'MALFORMED',
      'La playlist M3U ne contient aucun flux HTTP/HTTPS exploitable.'
    )
  }
  return parsed
}

/**
 * Test the configured M3U playlist: reads & parses it and returns counts of
 * detected live channels, movies, series and whether an XMLTV EPG URL is known.
 */
export async function testM3uConnection(sourceId?: string): Promise<ConnectionTestResult> {
  const cfg = getM3uConfig(sourceId)
  const parsed = await loadM3uPlaylist(sourceId)
  return {
    status: 'active',
    expiresAt: null,
    maxConnections: null,
    activeConnections: null,
    isTrial: null,
    m3uSummary: {
      total: parsed.streamUrls.length,
      live: parsed.liveChannels.length,
      movies: parsed.movies.length,
      series: parsed.series.length,
      hasEpgUrl: Boolean(cfg?.epgUrl || parsed.epgUrl)
    }
  }
}

/**
 * Import the configured M3U playlist into SQLite (all 3 catalogues + encrypted
 * stream URLs) for `sourceId`. If an import just succeeded within
 * `IMPORT_DEDUP_MS`, this is a fast no-op so "Tout mettre à jour" only downloads
 * & parses the file once.
 */
export async function refreshM3uAll(force: boolean, sourceId?: string): Promise<void> {
  const sid = resolveSid(sourceId)
  const lastAt = lastImportAtBySource.get(sid) ?? 0
  if (!force && lastAt > 0) return
  if (lastAt > 0 && Date.now() - lastAt < IMPORT_DEDUP_MS) return

  let inFlight = importInFlightBySource.get(sid)
  if (!inFlight) {
    inFlight = doImport(sid).finally(() => {
      importInFlightBySource.delete(sid)
    })
    importInFlightBySource.set(sid, inFlight)
  }
  await inFlight
}

async function doImport(sourceId: string): Promise<ParsedM3uPlaylist> {
  const t0 = Date.now()
  const parsed = await loadM3uPlaylist(sourceId)

  // Replace all 3 catalogue sections + encrypted stream URLs for this source in ONE atomic
  // SQLite transaction (nested repo transactions become savepoints).
  const write = getDb().transaction(() => {
    catalogRepo.clearAll(sourceId)
    catalogRepo.upsertCategories(parsed.movieCategories, sourceId)
    catalogRepo.upsertStreams(parsed.movies, sourceId)

    seriesRepo.clearAll(sourceId)
    seriesRepo.upsertCategories(parsed.seriesCategories, sourceId)
    seriesRepo.upsertSeries(parsed.series, sourceId)
    for (const info of parsed.seriesInfos) {
      seriesRepo.cacheSeriesInfo(info, sourceId)
    }

    liveRepo.clearAll(sourceId)
    liveRepo.upsertCategories(parsed.liveCategories, sourceId)
    liveRepo.upsertChannels(parsed.liveChannels, sourceId)

    m3uRepo.replaceStreamUrls(
      parsed.streamUrls,
      { playlistEpgUrl: parsed.epgUrl, refreshedAt: Date.now() },
      streamUrlTransform,
      sourceId
    )
  })
  await versionsRepo.importThenGroup(getDb, write)

  lastImportAtBySource.set(sourceId, Date.now())
  appLog.info(
    'm3u',
    `Playlist M3U [${sourceId}] importée : ${parsed.liveChannels.length} chaînes, ${parsed.movies.length} films, ${parsed.series.length} séries (${parsed.streamUrls.length} flux) en ${Math.round((Date.now() - t0) / 100) / 10} s`
  )
  return parsed
}

/** Resolve the XMLTV guide URL in M3U mode (explicit setting > playlist url-tvg > null). */
export function resolveM3uEpgUrl(sourceId?: string): string | null {
  const sid = resolveSid(sourceId)
  const cfg = getM3uConfig(sid)
  if (cfg?.epgUrl) return cfg.epgUrl
  return m3uRepo.getPlaylistEpgUrl(streamUrlTransform, sid)
}

export interface StreamTarget {
  url: string
  userAgent?: string
  referrer?: string
}

/**
 * Unified stream target resolver (URL + optional per-stream HTTP headers from
 * M3U `#EXTVLCOPT`) for PlayerController, RecordingController, DownloadManager
 * and movie quality checks.
 *
 * - In M3U mode: decrypts and returns the direct stream URL & headers from `m3u_stream_urls`.
 * - In Xtream mode: builds the canonical unsigned URL via `XtreamClient`.
 */
export function resolveStreamTarget(req: {
  sourceId?: string
  kind: 'live' | 'movie' | 'series' | 'archive'
  streamId: number
  containerExtension?: string
  archive?: { start: string; durationMin: number }
}): StreamTarget {
  const sid = resolveSid(req.sourceId)
  if (isM3uSource(sid)) {
    if (req.kind === 'archive') {
      throw new XtreamError(
        'MALFORMED',
        'Le rattrapage (timeshift) n’est pas pris en charge avec une playlist M3U.'
      )
    }
    const target = m3uRepo.getStreamTarget(req.kind, req.streamId, streamUrlTransform, sid)
    if (!target || !/^https?:\/\//i.test(target.url)) {
      throw new XtreamError(
        'NOT_FOUND',
        'Flux introuvable dans la playlist M3U — rafraîchis le catalogue dans Réglages.'
      )
    }
    return {
      url: target.url,
      ...(target.userAgent ? { userAgent: target.userAgent } : {}),
      ...(target.referrer ? { referrer: target.referrer } : {})
    }
  }

  const client = getXtreamClient(sid)
  try {
    if (req.kind === 'live') {
      return { url: client.buildLiveUrl(req.streamId, req.containerExtension ?? 'ts') }
    }
    if (req.kind === 'archive') {
      if (!req.archive) {
        throw new XtreamError('MALFORMED', 'Programme à revoir manquant.')
      }
      return {
        url: client.buildTimeshiftUrl(req.streamId, req.archive.start, req.archive.durationMin)
      }
    }
    if (req.kind === 'series') {
      return { url: client.buildEpisodeUrl(req.streamId, req.containerExtension ?? 'mkv') }
    }
    return { url: client.buildMovieUrl(req.streamId, req.containerExtension ?? 'mkv') }
  } finally {
    void client.close().catch(() => undefined)
  }
}

/** Convenience wrapper returning only the canonical stream URL. */
export function resolveStreamUrl(req: {
  sourceId?: string
  kind: 'live' | 'movie' | 'series' | 'archive'
  streamId: number
  containerExtension?: string
  archive?: { start: string; durationMin: number }
}): string {
  return resolveStreamTarget(req).url
}
