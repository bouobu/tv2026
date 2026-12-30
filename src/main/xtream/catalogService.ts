/**
 * Catalogue service — orchestrates the XtreamClient + SQLite cache.
 *
 * Reads (listCategories / listStreams / search) are served entirely from
 * SQLite via catalogRepo (paginated / LIKE in SQL — the 26k-row catalogue is
 * NEVER loaded into memory at once). Only `refresh` and a cache-miss `getInfo`
 * hit the provider.
 *
 * All functions return clean domain types or throw a typed XtreamError; the IPC
 * handlers convert that into a Result envelope.
 */

import type { FileCheckResult, RefreshCatalogResult, VodInfo } from '@shared/index'
import { catalogRepo, getDb, settingsRepo } from '../store'
import * as versionsRepo from '../store/versionsRepo'
import { probeFileSize } from '../quality/fileProbe'
import { probeMedia } from '../quality/mediaProbe'
import { resolveMpvBinary } from '../player/mpvBinary'
import { transferUserAgent } from '../downloads/DownloadManager'
import { appLog } from '../log/logger'
import { withRefreshLog } from './refreshLog'
import { getXtreamClient, XtreamError } from './index'
import { fetchTmdbMovie } from '../tmdb/TmdbClient'
import { getTmdbKey } from '../secrets/tmdbKey'
import { isM3uSource, refreshM3uAll, resolveStreamUrl } from '../m3u/m3uService'
import { getConnectionLogTag, getMasterConnectionId } from '../secrets/connectionsStore'
import { connectionLockPool } from '../lock/ConnectionLock'

function resolveSid(sourceId?: string): string {
  return sourceId || getMasterConnectionId()
}

/** A populated cache exists if it has at least one stream. */
export function isCatalogPopulated(sourceId?: string): boolean {
  const sid = resolveSid(sourceId)
  return catalogRepo.catalogCounts([sid]).streams > 0
}

/**
 * Refresh the catalogue cache from the provider: fetch all categories, then all
 * VOD streams (one bulk call), and upsert them into SQLite in a transaction.
 */
export async function refreshCatalog(
  force: boolean,
  sourceId?: string
): Promise<RefreshCatalogResult> {
  const sid = resolveSid(sourceId)
  if (!force && isCatalogPopulated(sid)) {
    const counts = catalogRepo.catalogCounts([sid])
    return { categories: counts.categories, streams: counts.streams, refreshedAt: Date.now() }
  }

  return withRefreshLog(
    'catalog',
    `Catalogue des films${getConnectionLogTag(sid)}`,
    async () => {
      if (isM3uSource(sid)) {
        await refreshM3uAll(force, sid)
        const counts = catalogRepo.catalogCounts([sid])
        return {
          categories: counts.categories,
          streams: counts.streams,
          refreshedAt: Date.now()
        }
      }
      const client = getXtreamClient(sid)
      try {
        // Sequential: categories first, then the full stream list.
        const categories = await client.getVodCategories()
        catalogRepo.upsertCategories(categories, sid)

        const streams = await client.getVodStreams()
        // Bulk upsert happens in a single DB transaction inside the repo.
        await versionsRepo.importThenGroup(getDb, () => catalogRepo.upsertStreams(streams, sid))

        const counts = catalogRepo.catalogCounts([sid])
        return {
          categories: counts.categories,
          streams: counts.streams,
          refreshedAt: Date.now()
        }
      } finally {
        await client.close()
      }
    },
    (r) => `${r.streams} films, ${r.categories} catégories`
  )
}

/** TTL for cached get_vod_info (30 days — movie detail is essentially static). */
const VOD_INFO_TTL_MS = 30 * 24 * 60 * 60 * 1000

/**
 * Return movie detail: serve from `vod_info_cache` when fresh, otherwise fetch
 * via the provider and cache it. Throws NOT_FOUND for unknown ids.
 */
export async function getVodInfo(streamId: number, sourceId?: string): Promise<VodInfo> {
  const sid = resolveSid(sourceId)
  const cached = catalogRepo.getCachedVodInfo(streamId, VOD_INFO_TTL_MS, sid)
  if (cached) return enrichFromTmdb(cached, sid)

  if (isM3uSource(sid)) {
    const stream = catalogRepo.getStream(streamId, sid)
    if (!stream) throw new XtreamError('NOT_FOUND', `Film introuvable (#${streamId}).`)
    const info: VodInfo = {
      sourceId: sid,
      streamId: stream.streamId,
      name: stream.name,
      title: stream.name,
      year: stream.year,
      plot: null,
      cast: null,
      director: null,
      genre: null,
      durationSecs: null,
      rating: stream.rating,
      posterUrl: stream.streamIcon,
      backdropUrls: [],
      trailer: null,
      containerExtension: stream.containerExtension,
      sizeBytes: null,
      bitrate: null,
      tmdbId: null,
      tmdbRating: null,
      tmdbVoteCount: null,
      imdbId: null
    }
    catalogRepo.cacheVodInfo(info, sid)
    return info
  }

  const client = getXtreamClient(sid)
  try {
    const info: VodInfo = { ...(await client.getVodInfo(streamId)), sourceId: sid }
    catalogRepo.cacheVodInfo(info, sid)
    return enrichFromTmdb(info, sid)
  } finally {
    await client.close()
  }
}

/**
 * Augment movie detail with the live TMDB rating + IMDb id when a TMDB API key
 * is configured and we have a TMDB id.
 */
async function enrichFromTmdb(info: VodInfo, sourceId: string): Promise<VodInfo> {
  if (info.tmdbId == null) return info
  if (info.tmdbRating != null && info.imdbId != null) return info
  const apiKey = getTmdbKey()
  if (!apiKey) return info

  const tmdb = await fetchTmdbMovie(apiKey, info.tmdbId)
  if (!tmdb) return info

  const enriched: VodInfo = {
    ...info,
    sourceId,
    tmdbRating: tmdb.rating ?? info.tmdbRating,
    tmdbVoteCount: tmdb.voteCount ?? info.tmdbVoteCount,
    imdbId: tmdb.imdbId ?? info.imdbId ?? null
  }
  catalogRepo.cacheVodInfo(enriched, sourceId)
  return enriched
}

/**
 * Real file size of a movie, for the quality verdict shown BEFORE downloading.
 */
export async function checkMovieFile(
  streamId: number,
  manual: boolean,
  sourceId?: string
): Promise<FileCheckResult> {
  const sid = resolveSid(sourceId)
  const known = catalogRepo.getFileCheck(streamId, sid)
  if (known) return { status: 'ok', ...known }
  if (!manual && !settingsRepo.getSettings().qualityCheck) return { status: 'disabled' }

  const info = await getVodInfo(streamId, sid)
  const url = resolveStreamUrl({
    sourceId: sid,
    kind: 'movie',
    streamId,
    containerExtension: info.containerExtension
  })
  const out = await probeFileSize(url, {
    userAgent: transferUserAgent(),
    lock: connectionLockPool.forSource(sid)
  })
  if (out.kind === 'busy') return { status: 'busy' }
  if (out.kind === 'error') {
    appLog.warn('catalog', `Vérification du fichier #${streamId} impossible : ${out.message}`)
    return { status: 'error', message: out.message }
  }
  const row = { sizeBytes: out.sizeBytes, durationSecs: info.durationSecs, checkedAt: Date.now() }
  catalogRepo.saveFileCheck(streamId, row, sid)
  return { status: 'ok', ...row, video: null, tracks: null }
}

/**
 * "Analyser": read the file's REAL resolution and codec (mpv decodes its first
 * frame — a few seconds, a few MB, under the single connection when free), and
 * its audio / subtitle tracks (languages win over the title tags afterwards).
 * Ensures the size is known first, then stores the result next to it. A file
 * analysed before the tracks were read is analysed again for them.
 */
export async function analyzeMovieFile(
  streamId: number,
  sourceId?: string
): Promise<FileCheckResult> {
  const sid = resolveSid(sourceId)
  const check = await checkMovieFile(streamId, true, sid)
  if (check.status !== 'ok' || (check.video && check.tracks)) return check

  const binary = resolveMpvBinary()
  if (!binary) return { status: 'error', message: 'lecteur mpv introuvable' }
  const info = await getVodInfo(streamId, sid)
  const url = resolveStreamUrl({
    sourceId: sid,
    kind: 'movie',
    streamId,
    containerExtension: info.containerExtension
  })
  const t0 = Date.now()
  const out = await probeMedia(url, {
    binary,
    userAgent: transferUserAgent(),
    lock: connectionLockPool.forSource(sid)
  })
  if (out.kind === 'busy') return { status: 'busy' }
  if (out.kind === 'error') {
    appLog.warn('catalog', `Analyse du fichier #${streamId} impossible : ${out.message}`)
    return { status: 'error', message: out.message }
  }
  if (out.video) catalogRepo.saveFileVideo(streamId, out.video, sid)
  if (out.tracks) catalogRepo.saveFileTracks(streamId, out.tracks, sid)
  const video = out.video ?? check.video
  appLog.info(
    'catalog',
    `Analyse du fichier #${streamId} : ${
      video ? `${video.width}×${video.height} ${video.codec}` : 'image inconnue'
    }, ${out.tracks ? `${out.tracks.audio.length} piste(s) audio, ${out.tracks.subtitles.length} sous-titre(s)` : 'pistes inconnues'} (${Date.now() - t0} ms)`
  )
  return { ...check, video, tracks: out.tracks ?? check.tracks }
}
