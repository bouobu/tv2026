/**
 * « Tout mettre à jour »: the films, series and channels of each connection, one after the
 * other. A part that fails does not stop the others. The copies of each title are grouped
 * once, at the end, whatever failed: after each part it would be the whole catalogue again.
 */
import type { CatalogApi, LiveApi, Result, SeriesApi } from '@shared/index'
import { GROUPING_TEXT } from './catalogueGrouping'
import { describeError, unwrap } from './ipc'

export interface UpdateApi {
  catalog: Pick<CatalogApi, 'refresh' | 'group'>
  series: Pick<SeriesApi, 'refresh'>
  live: Pick<LiveApi, 'refresh'>
}

export async function updateCatalogues(
  api: UpdateApi,
  targets: readonly { id: string | undefined; name: string }[],
  /** The app answers nothing for the few seconds the grouping takes: said on the screen. */
  say: (text: string | null) => void,
  /** Resolves once what was said is on the screen. */
  shown: () => Promise<void>
): Promise<{ done: string[]; failed: string[] }> {
  const done: string[] = []
  const failed: string[] = []
  const part = async <T>(
    label: string,
    refresh: () => Promise<Result<T>>,
    count: (r: T) => number,
    prefix: string
  ): Promise<void> => {
    try {
      done.push(`${prefix}${count(unwrap(await refresh()))} ${label}`)
    } catch (e) {
      failed.push(`${prefix}${label} (${describeError(e)})`)
    }
  }
  for (const target of targets) {
    const prefix = targets.length > 1 && target.name ? `${target.name} — ` : ''
    const req = { force: true, sourceId: target.id }
    const later = { ...req, groupLater: true }
    await part(
      'films',
      () => api.catalog.refresh(later),
      (r) => r.streams,
      prefix
    )
    await part(
      'séries',
      () => api.series.refresh(later),
      (r) => r.series,
      prefix
    )
    await part(
      'chaînes',
      () => api.live.refresh(req),
      (r) => r.channels,
      prefix
    )
  }
  say(GROUPING_TEXT)
  try {
    await shown()
    await api.catalog.group()
  } catch {
    // Listed one by one until the next update or start.
  } finally {
    say(null)
  }
  return { done, failed }
}
