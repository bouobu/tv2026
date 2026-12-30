/**
 * Watch history and favorites shared with the TV client, so its standalone mode
 * (PC off) shows the same ones as the PC.
 *
 * The TV sends the changes made while the PC was off, each with its time; a
 * change older than what the PC holds is ignored. The answer is the PC's full
 * list, which replaces the TV's copy — so a removal on the PC needs no trace.
 */

import {
  DEFAULT_SOURCE_ID,
  displayName,
  type FavoriteItem,
  type FavoriteKind,
  type WatchProgress
} from '@shared/index'
import { MOVED_SECS, STARTED_SECS, type TitleWatched } from '../household/startedTitles'

/** Rows sent to the TV: enough for "Reprendre" and the « vu » marks, small enough for its storage. */
const MAX_PROGRESS_ROWS = 400
const MAX_FAVORITES_PER_KIND = 500
/** Same share as POST /api/progress and the TV client. */
const WATCHED_RATIO = 0.92

export interface TvSyncStore {
  listProgress: () => WatchProgress[]
  getProgress: (kind: 'movie' | 'series', itemId: number, sourceId?: string) => WatchProgress | null
  saveProgress: (entry: Omit<WatchProgress, 'updatedAt'> & { updatedAt?: number }) => void
  titleWatched?: TitleWatched
  listFavorites: (kind: FavoriteKind) => FavoriteItem[]
  addFavorite: (req: {
    sourceId?: string
    kind: FavoriteKind
    itemId: number
    name: string
    image: string | null
    categoryId: string | null
    containerExtension: string | null
    addedAt?: number
  }) => void
  removeFavorite: (kind: FavoriteKind, itemId: number, sourceId?: string) => void
}

export interface TvSyncContext {
  /** The connection the TV uses in standalone mode: the only one its ids belong to. */
  sourceId: string
  /** Drops an image URL that is not safe to send or store. */
  image: (url: string | null | undefined) => string | null
  now?: number
}

export interface TvProgressEntry {
  kind: WatchProgress['kind']
  id: number
  seriesId: number | null
  title: string
  image: string | null
  containerExtension: string | null
  positionSecs: number
  durationSecs: number | null
  watched: boolean
  updatedAt: number
}

export interface TvSyncResult {
  ok: true
  applied: number
  progressChanged: boolean
  favoritesChanged: boolean
  progress: TvProgressEntry[]
  favorites: Record<FavoriteKind, Array<{ id: number; title: string; image: string | null }>>
}

function records(raw: unknown): Record<string, unknown>[] {
  return Array.isArray(raw)
    ? raw.filter((x): x is Record<string, unknown> => Boolean(x) && typeof x === 'object')
    : []
}

function positiveInt(raw: unknown): number | null {
  const n = Number(raw)
  return Number.isSafeInteger(n) && n > 0 ? n : null
}

function text(raw: unknown, fallback: string): string {
  return (typeof raw === 'string' && raw.trim().slice(0, 180)) || fallback
}

/** One progress row in the shape the TV stores. */
export function toTvProgress(p: WatchProgress, image: TvSyncContext['image']): TvProgressEntry {
  return {
    kind: p.kind,
    id: p.itemId,
    seriesId: p.seriesId,
    title: displayName(p.name),
    image: image(p.image),
    containerExtension: p.containerExtension,
    positionSecs: p.positionSecs,
    durationSecs: p.durationSecs,
    watched: p.watched,
    updatedAt: p.updatedAt
  }
}

export function syncTvHistory(
  body: Record<string, unknown>,
  store: TvSyncStore,
  ctx: TvSyncContext
): TvSyncResult {
  const { sourceId, image } = ctx
  const now = ctx.now ?? Date.now()
  // A TV clock is often wrong: its times are read relative to its own "now".
  const offset = Number.isFinite(Number(body.now)) && Number(body.now) > 0 ? now - Number(body.now) : 0
  const pcTime = (raw: unknown): number | null => {
    const t = Number(raw)
    return Number.isFinite(t) && t > 0 ? Math.max(1, Math.min(now, Math.floor(t + offset))) : null
  }
  const sameSource = (sid: string | undefined): boolean => (sid ?? DEFAULT_SOURCE_ID) === sourceId

  const watched: ['movie' | 'series', number, number][] = []
  let progressCount = 0
  for (const p of records(body.progress)) {
    const kind = p.kind === 'movie' || p.kind === 'series' ? p.kind : null
    const id = positiveInt(p.id)
    const at = pcTime(p.updatedAt)
    const position = Number(p.positionSecs)
    if (!kind || !id || !at || !Number.isFinite(position) || position < 0) continue
    const existing = store.getProgress(kind, id, sourceId)
    if (existing && existing.updatedAt >= at) continue
    const duration = Number(p.durationSecs) > 0 ? Number(p.durationSecs) : null
    const ext = String(p.containerExtension ?? '').toLowerCase()
    store.saveProgress({
      sourceId,
      kind,
      itemId: id,
      positionSecs: Math.floor(position),
      durationSecs: duration,
      watched: duration !== null && duration > 60 && position / duration >= WATCHED_RATIO,
      name: existing?.name ?? text(p.title, kind === 'movie' ? `Film ${id}` : `Épisode ${id}`),
      image: existing?.image ?? image(typeof p.image === 'string' ? p.image : null),
      containerExtension: existing?.containerExtension ?? (/^[a-z0-9]{1,5}$/.test(ext) ? ext : null),
      seriesId: existing?.seriesId ?? (kind === 'series' ? positiveInt(p.seriesId) : null),
      updatedAt: at
    })
    // Watched on the TV while the PC was off: what was starred since stays.
    const title = kind === 'movie' ? id : (existing?.seriesId ?? positiveInt(p.seriesId))
    // Opened there and closed where this PC knows it to be: nothing new was watched.
    const moved = !existing || Math.abs(position - existing.positionSecs) >= MOVED_SECS
    if (title != null && position >= STARTED_SECS && moved) watched.push([kind, title, at])
    progressCount++
  }

  let favoriteCount = 0
  for (const f of records(body.favorites)) {
    const kind = f.kind === 'movie' || f.kind === 'series' || f.kind === 'live' ? f.kind : null
    const id = positiveInt(f.id)
    const at = pcTime(f.at)
    if (!kind || !id || !at || typeof f.favorite !== 'boolean') continue
    const existing = store.listFavorites(kind).find((x) => x.itemId === id && sameSource(x.sourceId))
    if (f.favorite === Boolean(existing)) continue
    if (existing) {
      if (existing.addedAt > at) continue // starred again on the PC since then
      store.removeFavorite(kind, id, sourceId)
    } else {
      store.addFavorite({
        sourceId,
        kind,
        itemId: id,
        name: text(f.title, `#${id}`),
        image: image(typeof f.image === 'string' ? f.image : null),
        categoryId: null,
        containerExtension: null,
        addedAt: at
      })
    }
    favoriteCount++
  }
  // After the stars the TV brings: one put before the title was watched goes too.
  for (const [kind, title, at] of watched) {
    try {
      store.titleWatched?.(kind, sourceId, title, at)
    } catch {
      // The list never gets in the way of the history.
    }
  }

  const favoritesOf = (kind: FavoriteKind): TvSyncResult['favorites'][FavoriteKind] =>
    store
      .listFavorites(kind)
      .filter((f) => sameSource(f.sourceId))
      .slice(0, MAX_FAVORITES_PER_KIND)
      .map((f) => ({ id: f.itemId, title: displayName(f.name), image: image(f.image) }))

  return {
    ok: true,
    applied: progressCount + favoriteCount,
    progressChanged: progressCount > 0,
    favoritesChanged: favoriteCount > 0,
    progress: store
      .listProgress()
      .filter((p) => sameSource(p.sourceId))
      .slice(0, MAX_PROGRESS_ROWS)
      // Back to the TV's clock, which orders its own later entries. It may be in 1970.
      .map((p) => ({ ...toTvProgress(p, image), updatedAt: Math.max(1, p.updatedAt - offset) })),
    favorites: {
      movie: favoritesOf('movie'),
      series: favoritesOf('series'),
      live: favoritesOf('live')
    }
  }
}
