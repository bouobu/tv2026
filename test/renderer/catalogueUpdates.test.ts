/** « Tout mettre à jour », and the one-time grouping of a catalogue of before the versions. */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { err, ok } from '@shared/index'
import {
  groupCatalogueOnce,
  GROUPING_TEXT,
  painted,
  UPDATING_TEXT
} from '../../src/renderer/src/lib/catalogueGrouping'
import { updateCatalogues, type UpdateApi } from '../../src/renderer/src/lib/updateCatalogues'

function api(over: { films?: () => never } = {}): { api: UpdateApi; asked: string[] } {
  const asked: string[] = []
  const note =
    <T>(what: string, answer: T) =>
    async (req?: { sourceId?: string; groupLater?: boolean }) => {
      asked.push([what, req?.sourceId, req?.groupLater ? 'later' : ''].filter(Boolean).join(' '))
      return ok(answer)
    }
  return {
    asked,
    api: {
      catalog: {
        refresh: over.films ?? (note('films', { categories: 1, streams: 3 }) as never),
        group: note('group', { ok: true as const }) as never
      },
      series: { refresh: note('series', { categories: 1, series: 2 }) as never },
      live: { refresh: note('live', { categories: 1, channels: 4 }) as never }
    }
  }
}

describe('« Tout mettre à jour »', () => {
  const nothing = (): void => undefined
  const now = async (): Promise<void> => undefined

  it('groups the copies once, after the last connection', async () => {
    const { api: a, asked } = api()
    const targets = [
      { id: 'a', name: 'Un' },
      { id: 'b', name: 'Deux' }
    ]
    expect(await updateCatalogues(a, targets, nothing, now)).toEqual({
      done: [
        'Un — 3 films',
        'Un — 2 séries',
        'Un — 4 chaînes',
        'Deux — 3 films',
        'Deux — 2 séries',
        'Deux — 4 chaînes'
      ],
      failed: []
    })
    expect(asked).toEqual([
      'films a later',
      'series a later',
      'live a',
      'films b later',
      'series b later',
      'live b',
      'group'
    ])
  })

  it('goes on after a part that fails, and still groups', async () => {
    const { api: a, asked } = api({
      films: () => {
        throw new Error('coupure')
      }
    })
    const r = await updateCatalogues(a, [{ id: undefined, name: '' }], nothing, now)
    expect(r.done).toEqual(['2 séries', '4 chaînes'])
    expect(r.failed).toHaveLength(1)
    expect(r.failed[0]).toContain('films (')
    expect(asked).toEqual(['series later', 'live', 'group'])
  })

  it('says on the screen that it groups, only while it does, even when that fails', async () => {
    for (const fails of [false, true]) {
      const { api: a, asked } = api()
      if (fails) {
        a.catalog.group = async () => {
          asked.push('group')
          throw new Error('x')
        }
      }
      await updateCatalogues(
        a,
        [{ id: 'a', name: 'Un' }],
        (text) => asked.push(text === GROUPING_TEXT ? 'say' : (text ?? 'clear')),
        async () => void asked.push('shown')
      )
      expect(asked.slice(3)).toEqual(['say', 'shown', 'group', 'clear'])
    }
  })
})

describe('what is said is on the screen before the app stops answering', () => {
  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })
  const run = (frame: (next: () => void) => void): (() => boolean) => {
    vi.useFakeTimers()
    vi.stubGlobal('requestAnimationFrame', frame)
    let done = false
    void painted().then(() => (done = true))
    return () => done
  }

  it('waits for two frames, then for the window to be there', async () => {
    const done = run((next) => setTimeout(next, 16))
    await vi.advanceTimersByTimeAsync(32 + 249)
    expect(done()).toBe(false)
    await vi.advanceTimersByTimeAsync(1)
    expect(done()).toBe(true)
  })

  it('does not wait for ever for a hidden window, which paints nothing', async () => {
    const done = run(() => undefined)
    await vi.advanceTimersByTimeAsync(1999)
    expect(done()).toBe(false)
    await vi.advanceTimersByTimeAsync(1)
    expect(done()).toBe(true)
  })
})

describe('a catalogue of before the versions', () => {
  const run = async (
    needed: boolean,
    group: () => Promise<unknown> = async () => ok({ ok: true }),
    updating = false
  ): Promise<{ steps: string[]; grouped: boolean }> => {
    const steps: string[] = []
    const grouped = await groupCatalogueOnce(
      {
        groupingNeeded: vi.fn(async () => ok({ needed, updating })),
        group: (async () => {
          steps.push('group')
          return group()
        }) as never
      },
      (text) => steps.push(text === GROUPING_TEXT ? 'say' : (text ?? 'clear')),
      async () => void steps.push('shown')
    )
    return { steps, grouped }
  }

  it('is looked at when the app opens', () => {
    // No test renders the app: this reads that it asks, once.
    const app = readFileSync(join(__dirname, '../../src/renderer/src/App.tsx'), 'utf8')
    expect(app).toMatch(
      /useEffect\(\(\) => \{\s+void groupCatalogueOnce\(api\(\)\.catalog, setGrouping, painted\)[^[]+\}, \[\]\)/
    )
    // The lists are read again, both screens say it, and the end of an update does too.
    expect(app).toContain('if (grouped) setCatalogEpoch((n) => n + 1)')
    expect(app).toContain("<LoadingState label={grouping ?? 'Initialisation…'} />")
    expect(app).toMatch(
      /\{\(grouping \?\? groupingNow\(connections\)\) && \(\s+<p role="status"[^>]*>\s+\{grouping \?\?/
    )
    expect(app).toContain('updateCatalogues(api(), targets, setGrouping, painted)')
    // What was said of a provider whose catalogue is there now goes.
    expect(app).toMatch(/setCatalogEpoch\(\(e\) => e \+ 1\)\s+void reloadConnections\(\)/)
  })

  it('is grouped once the screen says so, then the lists are read again', async () => {
    expect(await run(true)).toEqual({ steps: ['say', 'shown', 'group', 'clear'], grouped: true })
  })

  it('says an update is under way when the window was reloaded during it', async () => {
    const { steps } = await run(true, undefined, true)
    expect(steps).toEqual([UPDATING_TEXT, 'shown', 'group', 'clear'])
    expect(UPDATING_TEXT).not.toContain('secondes')
  })

  it('says and does nothing when everything is grouped', async () => {
    expect(await run(false)).toEqual({ steps: ['clear'], grouped: false })
  })

  it('never leaves the message on the screen', async () => {
    const failed = await run(true, async () => err('UNKNOWN', 'x'))
    expect(failed).toEqual({ steps: ['say', 'shown', 'group', 'clear'], grouped: false })
    const broken = await run(true, async () => Promise.reject(new Error('x')))
    expect(broken).toEqual({ steps: ['say', 'shown', 'group', 'clear'], grouped: false })
  })
})

/** No test renders these: only that each reads the marks of every copy, and the log is wired. */
describe('the marks of a title with several copies', () => {
  const src = (f: string): string => readFileSync(join(__dirname, '../../src', f), 'utf8')

  it('are read from all its copies', () => {
    const progress = "(id, source) => progress.get('movie', id, source))"
    expect(src('renderer/src/features/catalog/PosterCard.tsx')).toContain(
      `const watchProgress = filmProgress(stream, ${progress}`
    )
    expect(src('renderer/src/features/search/SearchScreen.tsx')).toContain(
      `const p = filmProgress(m, ${progress}`
    )
    expect(src('renderer/src/features/catalog/PosterGrid.tsx')).toContain(
      'downloaded={filmOffline(stream, downloadedStreamIds)}'
    )
  })

  it('are told version by version on the page of a series', () => {
    expect(src('renderer/src/features/series/SeriesDetail.tsx')).toMatch(
      /markOf=\{\(v\) =>\s+progressStore\.startedSeries\(v\.seriesId, v\.sourceId \?\? masterId\)\s+\? 'commencée'\s+: null/
    )
  })

  it('has a grouping that fails written to the log', () => {
    expect(src('main/index.ts')).toContain(
      "versionsRepo.onGroupingFailed((message) => appLog.warn('catalogue', message))"
    )
  })
})
