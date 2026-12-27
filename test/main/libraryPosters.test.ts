import { describe, it, expect, beforeEach, vi } from 'vitest'
import {
  fillMissingLibraryPosters,
  resetLibraryPostersState
} from '../../src/main/library/libraryPosters'

beforeEach(() => {
  resetLibraryPostersState()
})

describe('fillMissingLibraryPosters', () => {
  it('does nothing when no TMDB key is configured', async () => {
    const fetchPoster = vi.fn()
    const n = await fillMissingLibraryPosters({
      getApiKey: () => null,
      listMissing: () => [{ id: 1, kind: 'movie', filePath: '/Films/A (2020) {imdb-tt0120623}.mkv' }],
      saveImage: vi.fn(),
      fetchPoster,
      sleep: async () => undefined,
      onChanged: vi.fn()
    })
    expect(n).toBe(0)
    expect(fetchPoster).not.toHaveBeenCalled()
  })

  it('deduplicates TMDB lookups for multi-part movies and series episodes and saves posters', async () => {
    const saved: Array<[number, string]> = []
    const onChanged = vi.fn()
    const fetchPoster = vi.fn(async (_key: string, imdbId: string, prefer: 'movie' | 'tv') => {
      if (imdbId === 'tt0970179' && prefer === 'movie') return 'https://image.tmdb.org/t/p/w342/hugo.jpg'
      if (imdbId === 'tt3006802' && prefer === 'tv') return 'https://image.tmdb.org/t/p/w342/outlander.jpg'
      return null
    })

    const n = await fillMissingLibraryPosters({
      getApiKey: () => 'KEY',
      listMissing: () => [
        { id: 1, kind: 'movie', filePath: '/Films/Hugo (2011)/Hugo (2011) - Partie 1 {imdb-tt0970179}.avi' },
        { id: 2, kind: 'movie', filePath: '/Films/Hugo (2011)/Hugo (2011) - Partie 2 {imdb-tt0970179}.avi' },
        { id: 3, kind: 'episode', filePath: '/Séries/Outlander (2014) {imdb-tt3006802}/Saison 02/Outlander - S02E01.mkv' },
        { id: 4, kind: 'episode', filePath: '/Séries/Outlander (2014) {imdb-tt3006802}/Saison 02/Outlander - S02E02.mkv' },
        { id: 5, kind: 'movie', filePath: '/Films/NoTag (2020)/NoTag (2020).mkv' }
      ],
      saveImage: (id, img) => void saved.push([id, img]),
      fetchPoster,
      sleep: async () => undefined,
      onChanged
    })

    expect(n).toBe(4)
    expect(fetchPoster).toHaveBeenCalledTimes(2)
    expect(saved).toEqual([
      [1, 'https://image.tmdb.org/t/p/w342/hugo.jpg'],
      [2, 'https://image.tmdb.org/t/p/w342/hugo.jpg'],
      [3, 'https://image.tmdb.org/t/p/w342/outlander.jpg'],
      [4, 'https://image.tmdb.org/t/p/w342/outlander.jpg']
    ])
    expect(onChanged).toHaveBeenCalledTimes(1)
  })
})
