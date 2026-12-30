/**
 * Series service — orchestrates the XtreamClient series endpoints + SQLite cache.
 * Mirrors catalogService: reads come from seriesRepo; only refresh and a
 * cache-miss getSeriesInfo hit the provider.
 */

import type { RefreshSeriesResult, SeriesInfo } from '@shared/index'
import { getDb, seriesRepo } from '../store'
import * as versionsRepo from '../store/versionsRepo'
import { getXtreamClient, XtreamError } from './index'
import { withRefreshLog } from './refreshLog'
import { isM3uSource, refreshM3uAll } from '../m3u/m3uService'
import { getConnectionLogTag, getMasterConnectionId } from '../secrets/connectionsStore'

function resolveSid(sourceId?: string): string {
  return sourceId || getMasterConnectionId()
}

/** A populated series cache exists if it has at least one series. */
export function isSeriesPopulated(sourceId?: string): boolean {
  const sid = resolveSid(sourceId)
  return seriesRepo.seriesCounts([sid]).series > 0
}

/**
 * Refresh the series cache from the provider: categories + the full series list.
 */
export async function refreshSeries(
  force: boolean,
  sourceId?: string
): Promise<RefreshSeriesResult> {
  const sid = resolveSid(sourceId)
  if (!force && isSeriesPopulated(sid)) {
    const counts = seriesRepo.seriesCounts([sid])
    return { categories: counts.categories, series: counts.series, refreshedAt: Date.now() }
  }

  return withRefreshLog(
    'series',
    `Catalogue des séries${getConnectionLogTag(sid)}`,
    async () => {
      if (isM3uSource(sid)) {
        await refreshM3uAll(force, sid)
        const counts = seriesRepo.seriesCounts([sid])
        return { categories: counts.categories, series: counts.series, refreshedAt: Date.now() }
      }
      const client = getXtreamClient(sid)
      try {
        const categories = await client.getSeriesCategories()
        seriesRepo.upsertCategories(categories, sid)

        const series = await client.getSeries()
        await versionsRepo.importThenGroup(getDb, () => seriesRepo.upsertSeries(series, sid))

        const counts = seriesRepo.seriesCounts([sid])
        return { categories: counts.categories, series: counts.series, refreshedAt: Date.now() }
      } finally {
        await client.close()
      }
    },
    (r) => `${r.series} séries, ${r.categories} catégories`
  )
}

/** TTL for cached get_series_info (7 days — episodes can change as a show airs). */
const SERIES_INFO_TTL_MS = 7 * 24 * 60 * 60 * 1000

/**
 * Return series detail (seasons + episodes): serve from cache when fresh,
 * otherwise fetch via the provider and cache it. Throws NOT_FOUND for unknown ids.
 */
export async function getSeriesInfo(seriesId: number, sourceId?: string): Promise<SeriesInfo> {
  const sid = resolveSid(sourceId)
  if (isM3uSource(sid)) {
    // In M3U mode all seasons/episodes are populated into series_info_cache during import.
    const cached = seriesRepo.getCachedSeriesInfo(seriesId, undefined, sid)
    if (cached) return cached
    throw new XtreamError('NOT_FOUND', `Série introuvable (#${seriesId}).`)
  }

  const cached = seriesRepo.getCachedSeriesInfo(seriesId, SERIES_INFO_TTL_MS, sid)
  if (cached) return cached

  const client = getXtreamClient(sid)
  try {
    const info: SeriesInfo = { ...(await client.getSeriesInfo(seriesId)), sourceId: sid }
    seriesRepo.cacheSeriesInfo(info, sid)
    return info
  } finally {
    await client.close()
  }
}
