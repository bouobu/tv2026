/**
 * Background TMDB poster lookup for Bibliothèque movies and episodes that carry
 * an `{imdb-ttNNN}` tag in their filename or parent folder and have no poster
 * from the IPTV provider catalogue.
 *
 * Only runs when the user has configured a TMDB API key. Deduplicates lookups
 * per IMDb id (so a 2-part movie or a 73-episode series only hits TMDB once)
 * and caches failures for the current session so an offline network never loops.
 */
import { libraryRepo } from '../store'
import { getTmdbKey } from '../secrets/tmdbKey'
import { fetchTmdbPosterByImdb } from '../tmdb/TmdbClient'
import { extractImdbId } from './libraryLogic'
import { appLog } from '../log/logger'

const PAUSE_BETWEEN_MS = 250
const EMIT_EVERY = 5

let stopped = false
/** Session cache: imdbId → poster URL (or null when already tried without result). */
const sessionCache = new Map<string, string | null>()

export interface LibraryPostersDeps {
  getApiKey: () => string | null
  listMissing: typeof libraryRepo.listItemsMissingImage
  saveImage: typeof libraryRepo.updateLibraryItemImage
  fetchPoster: (apiKey: string, imdbId: string, prefer: 'movie' | 'tv') => Promise<string | null>
  sleep: (ms: number) => Promise<void>
  onChanged: () => void
}

const defaultDeps = (): LibraryPostersDeps => ({
  getApiKey: getTmdbKey,
  listMissing: libraryRepo.listItemsMissingImage,
  saveImage: libraryRepo.updateLibraryItemImage,
  fetchPoster: fetchTmdbPosterByImdb,
  sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
  onChanged: () => undefined
})

/** Reset session cache (tests only). */
export function resetLibraryPostersState(): void {
  stopped = false
  sessionCache.clear()
}

/**
 * Fill missing posters for library items that carry `{imdb-tt...}`.
 * Returns how many rows were updated. Exported for tests.
 */
export async function fillMissingLibraryPosters(deps: LibraryPostersDeps): Promise<number> {
  const apiKey = deps.getApiKey()
  if (!apiKey) return 0
  const missing = deps.listMissing()
  if (missing.length === 0) return 0

  let updated = 0
  let sinceEmit = 0
  for (const item of missing) {
    if (stopped) break
    const imdbId = extractImdbId(item.filePath)
    if (!imdbId) continue
    const prefer: 'movie' | 'tv' = item.kind === 'episode' ? 'tv' : 'movie'
    const cacheKey = `${prefer}:${imdbId}`

    let poster: string | null
    if (sessionCache.has(cacheKey)) {
      poster = sessionCache.get(cacheKey) ?? null
    } else {
      poster = await deps.fetchPoster(apiKey, imdbId, prefer)
      sessionCache.set(cacheKey, poster)
      if (!stopped) await deps.sleep(PAUSE_BETWEEN_MS)
    }

    if (poster) {
      deps.saveImage(item.id, poster)
      updated++
      sinceEmit++
      if (sinceEmit >= EMIT_EVERY) {
        sinceEmit = 0
        deps.onChanged()
      }
    }
  }
  if (sinceEmit > 0) deps.onChanged()
  return updated
}

let deps: LibraryPostersDeps = defaultDeps()
let running: Promise<void> | null = null
let again = false

export function attachLibraryPosters(onChanged: () => void): void {
  deps = { ...defaultDeps(), onChanged }
  stopped = false
}

/** Start a background poster lookup pass (or schedule one more). Never throws. */
export function kickLibraryPosters(): void {
  if (stopped) return
  if (running) {
    again = true
    return
  }
  running = (async () => {
    do {
      again = false
      try {
        const n = await fillMissingLibraryPosters(deps)
        if (n > 0) appLog.info('library', `Affiches TMDB récupérées : ${n} élément(s)`)
      } catch (e) {
        appLog.warn('library', `Récupération affiches TMDB impossible : ${(e as Error).message}`)
      }
    } while (again && !stopped)
  })().finally(() => {
    running = null
  })
}

export function stopLibraryPosters(): void {
  stopped = true
}
