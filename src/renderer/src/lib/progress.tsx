/**
 * Watch-progress store: where each movie / episode was stopped, what was
 * watched, and the recently watched live channels. Loaded once at the app root
 * and refreshed when the main process says a row changed (playback stopped, a
 * channel was started), so posters, detail pages and "Reprendre" stay in sync.
 */

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactElement,
  type ReactNode
} from 'react'
import {
  DEFAULT_SOURCE_ID,
  fileProgress,
  resumeRows,
  resumeStart,
  seriesStarted,
  sourceProgress
} from '@shared/index'
import type { KnownItem, ProgressKind, SetWatchedRequest, WatchProgress } from '@shared/index'
import { api, describeError, unwrap } from './ipc'

/** Synthetic category ids of the sidebar entries fed by this store. */
export const CONTINUE_CATEGORY_ID = '__continue__'
export const RECENT_CATEGORY_ID = '__recent__'

interface ProgressContextValue {
  /** Progress of one item, if it was ever played. */
  get: (kind: ProgressKind, itemId: number, sourceId?: string) => WatchProgress | undefined
  /**
   * Progress of a library file (by its stream id and the source it comes from),
   * or of a `neighbor` of one (see `fileProgress`).
   */
  ofFile: (
    kind: ProgressKind,
    file: KnownItem & { streamId: number | null; sourceId?: string },
    match?: 'file' | 'neighbor'
  ) => WatchProgress | undefined
  /** True when an episode of this copy of a series was started or seen. */
  startedSeries: (seriesId: number, sourceId: string) => boolean
  /** Started but not finished, most recent first ("Reprendre"). */
  inProgress: (kind: 'movie' | 'series') => WatchProgress[]
  /** Recently watched live channels, most recent first. */
  recentChannels: WatchProgress[]
  /** Forget an item's progress. */
  clear: (kind: ProgressKind, itemId: number, sourceId?: string) => Promise<void>
  /** Mark an item watched / not watched by hand. */
  setWatched: (req: SetWatchedRequest) => Promise<void>
}

const ProgressContext = createContext<ProgressContextValue | null>(null)
const keyOf = (kind: ProgressKind, itemId: number, sourceId?: string): string =>
  `${sourceId ?? DEFAULT_SOURCE_ID}:${kind}:${itemId}`

export function ProgressProvider({ children }: { children: ReactNode }): ReactElement {
  const [rows, setRows] = useState<WatchProgress[]>([])

  const reload = useCallback(async () => {
    try {
      setRows(unwrap(await api().progress.list()))
    } catch (e) {
      console.warn('progress.list a échoué :', describeError(e))
    }
  }, [])

  useEffect(() => {
    void reload()
    return api().progress.onChanged(() => void reload())
  }, [reload])

  const byKey = useMemo(
    () => new Map(rows.map((r) => [keyOf(r.kind, r.itemId, r.sourceId), r])),
    [rows]
  )

  const value = useMemo<ProgressContextValue>(
    () => ({
      get: (kind, itemId, sourceId) =>
        sourceProgress((s) => byKey.get(keyOf(kind, itemId, s)), sourceId),
      ofFile: (kind, file, match) => {
        const { streamId, sourceId } = file
        if (streamId == null) return undefined
        return fileProgress((s) => byKey.get(keyOf(kind, streamId, s)), sourceId, file, match)
      },
      startedSeries: (seriesId, sourceId) => seriesStarted(rows, { seriesId, sourceId }),
      inProgress: (kind) =>
        resumeRows(rows).filter((r) => r.kind === kind && resumeStart(r) != null),
      recentChannels: rows.filter((r) => r.kind === 'live'),
      clear: async (kind, itemId, sourceId) => {
        try {
          unwrap(await api().progress.clear(kind, itemId, sourceId))
        } catch (e) {
          console.warn('progress.clear a échoué :', describeError(e))
        }
        await reload()
      },
      setWatched: async (req) => {
        try {
          unwrap(await api().progress.setWatched(req))
        } catch (e) {
          console.warn('progress.setWatched a échoué :', describeError(e))
        }
        await reload()
      }
    }),
    [byKey, rows, reload]
  )

  return <ProgressContext.Provider value={value}>{children}</ProgressContext.Provider>
}

export function useProgress(): ProgressContextValue {
  const ctx = useContext(ProgressContext)
  if (!ctx) throw new Error('useProgress must be used within a ProgressProvider')
  return ctx
}
