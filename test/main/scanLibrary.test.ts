import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { mkdtemp, mkdir, writeFile, symlink, rm } from 'fs/promises'
import { tmpdir } from 'os'
import { join, basename } from 'path'
import {
  listVideoFiles,
  resolveLibraryFile,
  buildMovieIndex,
  matchMovie,
  scanLibrary
} from '../../src/main/library/scanLibrary'
import { movieTitleKey } from '../../src/main/library/libraryLogic'

const MB2 = Buffer.alloc(2_000_000)
let root: string
let outside: string

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'tv2026-lib-'))
  outside = await mkdtemp(join(tmpdir(), 'tv2026-out-'))
  await mkdir(join(root, 'Films'), { recursive: true })
  await mkdir(join(root, 'Séries', 'S'), { recursive: true })
  await writeFile(join(root, 'Films', 'a.mkv'), MB2)
  await writeFile(join(root, 'Films', 'a.mkv.part'), MB2)
  await writeFile(join(root, 'Films', 'b.txt'), MB2)
  await writeFile(join(root, 'Films', 'petit.mkv'), Buffer.alloc(10))
  await writeFile(join(outside, 'x.mkv'), MB2)
  await symlink(join(outside, 'x.mkv'), join(root, 'Films', 'lien.mkv'))
  await symlink(outside, join(root, 'Films', 'dossier-lien'))
  await writeFile(join(root, 'Séries', 'S', 'x S01E01.mkv'), MB2)
})

afterAll(async () => {
  await rm(root, { recursive: true, force: true })
  await rm(outside, { recursive: true, force: true })
})

describe('listVideoFiles', () => {
  it('keeps real video files and never follows links out of the folder', async () => {
    const files = await listVideoFiles(root)
    expect(files.map((f) => basename(f.path)).sort()).toEqual(['a.mkv', 'x S01E01.mkv'])
    expect(files.find((f) => basename(f.path) === 'x S01E01.mkv')?.top).toBe('Séries')
    expect(files.find((f) => basename(f.path) === 'a.mkv')?.top).toBe('Films')
  })
})

describe('resolveLibraryFile', () => {
  it('returns a real file, refuses a link or a missing file', async () => {
    expect(await resolveLibraryFile(join(root, 'Films', 'a.mkv'))).toBe(join(root, 'Films', 'a.mkv'))
    expect(await resolveLibraryFile(join(root, 'Films', 'lien.mkv'))).toBeNull()
    expect(await resolveLibraryFile(join(root, 'Films', 'absent.mkv'))).toBeNull()
    expect(await resolveLibraryFile(join(root, 'Films', 'dossier-lien', 'x.mkv'))).toBeNull()
  })
})

describe('matchMovie', () => {
  const idx = buildMovieIndex([
    { streamId: 1, name: 'FR - Dune (2021)', year: 2021, image: 'i1' },
    { streamId: 2, name: 'FR - Dune (1984)', year: 1984, image: 'i2' }
  ])
  it('finds the one catalogue movie a file name points to', () => {
    expect(matchMovie(movieTitleKey('Dune (2021).mkv'), idx)).toEqual({ streamId: 1, image: 'i1' })
    expect(matchMovie(movieTitleKey('Dune.2021.1080p.mkv'), idx)).toEqual({ streamId: 1, image: 'i1' })
  })
  it('gives up when the name fits several movies of different years', () => {
    expect(matchMovie(movieTitleKey('Dune.mkv'), idx)).toBeNull()
  })
  it('picks the best candidate when several versions or sources match the same movie', () => {
    const multi = buildMovieIndex([
      { streamId: 10, name: 'Aladdin (1992)', year: 1992, image: null, sourceId: 'child' },
      { streamId: 20, name: 'FR - Aladdin', year: null, image: 'poster-no-year', sourceId: 'master' },
      { streamId: 30, name: 'Aladdin (1992)', year: 1992, image: 'poster-child', sourceId: 'child' },
      { streamId: 40, name: 'FR - Aladdin (1992)', year: 1992, image: 'poster-master', sourceId: 'master' }
    ])
    expect(matchMovie(movieTitleKey('Aladdin (1992) {imdb-tt0103639}.avi'), multi, 'master')).toEqual({
      streamId: 40,
      image: 'poster-master'
    })
  })
  it('resolves a yearless file when all matching candidates refer to a single release year', () => {
    const singleYear = buildMovieIndex([
      { streamId: 50, name: 'FR - Arnaud Tsamère - Chose Promise', year: null, image: null },
      { streamId: 51, name: 'FR - Arnaud Tsamère - Chose Promise - 2013', year: 2013, image: 'poster-2013' }
    ])
    expect(matchMovie(movieTitleKey('Arnaud Tsamere - Chose promise.avi'), singleYear)).toEqual({
      streamId: 51,
      image: 'poster-2013'
    })
  })
})

describe('scanLibrary pruning', () => {
  it('removes an entry whose own subfolder was deleted while the download folder is there', async () => {
    const removed: number[][] = []
    const ghost = { id: 9, filePath: join(root, 'Films', 'Supprimé (2021)', 'x.mkv'), sizeBytes: 1 }
    const repo = {
      list: () => [ghost] as never,
      upsert: () => undefined,
      updateSize: () => undefined,
      remove: (ids: number[]) => void removed.push(ids)
    }
    const r = await scanLibrary({ downloadDir: root, busyKeys: new Set(), movieIndex: new Map(), findSeries: () => null, repo })
    expect(r.removed).toBe(1)
    expect(removed).toEqual([[9]])
  })
})

describe('scanLibrary', () => {
  it('touches nothing when the download folder is missing', async () => {
    let touched = false
    const repo = {
      list: () => ((touched = true), []),
      upsert: () => ((touched = true), undefined),
      updateSize: () => void (touched = true),
      remove: () => void (touched = true)
    }
    expect(
      await scanLibrary({
        downloadDir: join(root, 'n-existe-pas'),
        busyKeys: new Set(),
        movieIndex: new Map(),
        findSeries: () => null,
        repo
      })
    ).toEqual({ added: 0, removed: 0, folderMissing: true })
    expect(touched).toBe(false)
  })

  it('scans extra read-only folders, ignores NAS trash/metadata dirs, detects episodes anywhere, and reports offline shares without pruning them', async () => {
    const serverDir = await mkdtemp(join(tmpdir(), 'tv2026-nas-'))
    const offlineDir = join(root, 'nas-offline-share')
    try {
      await mkdir(join(serverDir, '@eaDir'), { recursive: true })
      await mkdir(join(serverDir, '#recycle'), { recursive: true })
      await writeFile(join(serverDir, '@eaDir', 'thumb.mkv'), MB2)
      await writeFile(join(serverDir, '#recycle', 'deleted.mkv'), MB2)
      await writeFile(join(serverDir, 'Andor.S01E02.1080p.mkv'), MB2)
      await writeFile(join(serverDir, 'Dune (2021).mkv'), MB2)

      const added: Array<{ kind: string; filePath: string; seriesName: string | null }> = []
      const removed: number[][] = []
      const existing = [
        // File in currently offline share -> MUST NOT be pruned!
        { id: 101, source: 'scan', filePath: join(offlineDir, 'KeepMe.mkv'), sizeBytes: 2_000_000 },
        // Scanned file in a removed extra folder -> MUST be pruned!
        { id: 102, source: 'scan', filePath: join(outside, 'x.mkv'), sizeBytes: 2_000_000 }
      ]
      const repo = {
        list: () => existing as never,
        upsert: (item: { kind: string; filePath: string; seriesName: string | null }) =>
          void added.push(item),
        updateSize: () => undefined,
        remove: (ids: number[]) => void removed.push(ids)
      }

      const res = await scanLibrary({
        downloadDir: null,
        extraDirs: [serverDir, offlineDir],
        busyKeys: new Set(),
        movieIndex: buildMovieIndex([{ streamId: 7, name: 'FR - Dune (2021)', year: 2021, image: 'p' }]),
        findSeries: (n) => (n.toLowerCase() === 'andor' ? { seriesId: 99, image: 'c' } : null),
        repo
      })

      expect(res.added).toBe(2)
      expect(res.removed).toBe(1)
      expect(res.folderMissing).toBe(false)
      expect(res.missingExtraDirs).toEqual([offlineDir])
      // @eaDir and #recycle must be ignored
      expect(added.map((a) => basename(a.filePath)).sort()).toEqual([
        'Andor.S01E02.1080p.mkv',
        'Dune (2021).mkv'
      ])
      // Episode detected even outside a top-level "Séries/" folder
      expect(added.find((a) => basename(a.filePath) === 'Andor.S01E02.1080p.mkv')).toMatchObject({
        kind: 'episode',
        seriesName: 'Andor'
      })
      // Movie matched to catalogue
      expect(added.find((a) => basename(a.filePath) === 'Dune (2021).mkv')).toMatchObject({
        kind: 'movie'
      })
      // Offline share kept (101), removed folder pruned (102)
      expect(removed).toEqual([[102]])
    } finally {
      await rm(serverDir, { recursive: true, force: true })
    }
  })

  it('batches all DB mutations inside a single runInTransaction call', async () => {
    let txCalls = 0
    let insideTx = false
    const upsertsInTx: boolean[] = []
    const repo = {
      list: () => [],
      upsert: () => {
        upsertsInTx.push(insideTx)
      },
      updateSize: () => undefined,
      remove: () => undefined,
      runInTransaction: <T,>(fn: () => T): T => {
        txCalls++
        insideTx = true
        try {
          return fn()
        } finally {
          insideTx = false
        }
      }
    }
    const res = await scanLibrary({
      downloadDir: root,
      busyKeys: new Set(),
      movieIndex: new Map(),
      findSeries: () => null,
      repo
    })
    expect(res.added).toBe(2)
    expect(txCalls).toBe(1)
    expect(upsertsInTx).toEqual([true, true])
  })

  it('classifies unmatched videos (including .divx) under Films/ as movies with clean titles, and upgrades previously scanned file entries', async () => {
    const diskDir = await mkdtemp(join(tmpdir(), 'tv2026-films-'))
    try {
      await mkdir(join(diskDir, 'Films', 'Absent (2020)'), { recursive: true })
      await mkdir(join(diskDir, 'Films', 'Atlantide (2001)'), { recursive: true })
      await mkdir(join(diskDir, 'Films', 'Aladdin (1992)'), { recursive: true })
      const absentPath = join(diskDir, 'Films', 'Absent (2020)', 'Absent (2020) {imdb-tt1234567}.mkv')
      const divxPath = join(diskDir, 'Films', 'Atlantide (2001)', 'Atlantide (2001) {imdb-tt0230011}.divx')
      const aladdinPath = join(diskDir, 'Films', 'Aladdin (1992)', 'Aladdin (1992) {imdb-tt0103639}.avi')
      const rootFilePath = join(diskDir, 'Vacances.mp4')
      await writeFile(absentPath, MB2)
      await writeFile(divxPath, MB2)
      await writeFile(aladdinPath, MB2)
      await writeFile(rootFilePath, MB2)

      const upserted: Array<{
        kind: string
        title: string
        streamId: number | null
        image: string | null
        filePath: string
      }> = []
      const existing = [
        // Previously misclassified as 'file' under Films/ -> must be upgraded to 'movie'
        {
          id: 1,
          kind: 'file',
          source: 'scan',
          streamId: null,
          seriesId: null,
          seriesName: null,
          season: null,
          episode: null,
          title: 'Aladdin (1992) {imdb-tt0103639}',
          image: null,
          filePath: aladdinPath,
          sizeBytes: MB2.length,
          addedAt: 1,
          containerExtension: 'avi'
        },
        // Previously scanned movie already carrying a TMDB poster -> must keep its poster when re-checked
        {
          id: 2,
          kind: 'movie',
          source: 'scan',
          streamId: null,
          seriesId: null,
          seriesName: null,
          season: null,
          episode: null,
          title: 'Absent (2020) {imdb-tt1234567}',
          image: 'https://image.tmdb.org/t/p/w342/kept.jpg',
          filePath: absentPath,
          sizeBytes: MB2.length,
          addedAt: 1,
          containerExtension: 'mkv'
        }
      ]
      const repo = {
        list: () => existing as never,
        upsert: (item: (typeof upserted)[number]) => void upserted.push(item),
        updateSize: () => undefined,
        remove: () => undefined
      }

      const res = await scanLibrary({
        downloadDir: null,
        extraDirs: [diskDir],
        busyKeys: new Set(),
        movieIndex: buildMovieIndex([
          { streamId: 11, name: 'Aladdin (1992)', year: 1992, image: 'p-child', sourceId: 'child' },
          { streamId: 12, name: 'FR - Aladdin (1992)', year: 1992, image: 'p-master', sourceId: 'master' }
        ]),
        masterSourceId: 'master',
        findSeries: () => null,
        repo
      })

      // Only the 2 brand-new files (divx + Vacances) count as `added`
      expect(res.added).toBe(2)
      expect(upserted.find((u) => u.filePath === divxPath)).toMatchObject({
        kind: 'movie',
        title: 'Atlantide (2001)',
        streamId: null
      })
      expect(upserted.find((u) => u.filePath === rootFilePath)).toMatchObject({
        kind: 'file',
        title: 'Vacances'
      })
      expect(upserted.find((u) => u.filePath === aladdinPath)).toMatchObject({
        kind: 'movie',
        title: 'Aladdin (1992)',
        streamId: 12,
        image: 'p-master'
      })
      expect(upserted.find((u) => u.filePath === absentPath)).toMatchObject({
        kind: 'movie',
        title: 'Absent (2020)',
        image: 'https://image.tmdb.org/t/p/w342/kept.jpg'
      })
    } finally {
      await rm(diskDir, { recursive: true, force: true })
    }
  })

  it('infers top folder when the configured root itself is Films or Séries', async () => {
    const baseDir = await mkdtemp(join(tmpdir(), 'tv2026-toproot-'))
    try {
      const filmsRoot = join(baseDir, 'Films')
      const seriesRoot = join(baseDir, 'Séries')
      await mkdir(join(filmsRoot, 'Film Absent (2020)'), { recursive: true })
      await mkdir(join(seriesRoot, 'Ma Serie'), { recursive: true })
      const filmPath = join(filmsRoot, 'Film Absent (2020)', 'Film Absent (2020) {imdb-tt1234567}.mkv')
      const extraInSeriesPath = join(seriesRoot, 'Ma Serie', 'Dune (2021).mkv')
      await writeFile(filmPath, MB2)
      await writeFile(extraInSeriesPath, MB2)

      const files = await listVideoFiles(filmsRoot)
      expect(files.map((f) => ({ name: basename(f.path), top: f.top }))).toEqual([
        { name: 'Film Absent (2020) {imdb-tt1234567}.mkv', top: 'Films' }
      ])

      const upserted: Array<{ kind: string; title: string; filePath: string }> = []
      const existing = [
        {
          id: 42,
          kind: 'file',
          source: 'scan',
          streamId: null,
          seriesId: null,
          seriesName: null,
          season: null,
          episode: null,
          title: 'Film Absent (2020) {imdb-tt1234567}',
          image: null,
          filePath: filmPath,
          sizeBytes: MB2.length,
          addedAt: 1,
          containerExtension: 'mkv'
        }
      ]
      const repo = {
        list: () => existing as never,
        upsert: (item: (typeof upserted)[number]) => void upserted.push(item),
        updateSize: () => undefined,
        remove: () => undefined
      }

      const res = await scanLibrary({
        downloadDir: null,
        extraDirs: [filmsRoot, seriesRoot],
        busyKeys: new Set(),
        movieIndex: buildMovieIndex([{ streamId: 1, name: 'FR - Dune (2021)', year: 2021, image: 'p' }]),
        findSeries: () => null,
        repo
      })

      expect(res.added).toBe(1)
      expect(upserted.find((u) => u.filePath === filmPath)).toMatchObject({
        kind: 'movie',
        title: 'Film Absent (2020)'
      })
      // A non-episode file inside a configured Séries root stays 'file', not 'movie'.
      expect(upserted.find((u) => u.filePath === extraInSeriesPath)).toMatchObject({
        kind: 'file'
      })
    } finally {
      await rm(baseDir, { recursive: true, force: true })
    }
  })
})
