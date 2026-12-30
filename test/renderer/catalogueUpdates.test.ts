/** « Tout mettre à jour », and the one-time grouping of a catalogue of before the versions. */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { err, ok } from '@shared/index'
import { groupCatalogueOnce } from '../../src/renderer/src/lib/catalogueGrouping'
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
  it('groups the copies once, after the last connection', async () => {
    const { api: a, asked } = api()
    const targets = [
      { id: 'a', name: 'Un' },
      { id: 'b', name: 'Deux' }
    ]
    expect(await updateCatalogues(a, targets)).toEqual({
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
    const r = await updateCatalogues(a, [{ id: undefined, name: '' }])
    expect(r.done).toEqual(['2 séries', '4 chaînes'])
    expect(r.failed).toHaveLength(1)
    expect(r.failed[0]).toContain('films (')
    expect(asked).toEqual(['series later', 'live', 'group'])
  })
})

describe('a catalogue of before the versions', () => {
  const run = async (
    needed: boolean,
    group: () => Promise<unknown> = async () => ok({ ok: true })
  ): Promise<{ steps: string[]; grouped: boolean }> => {
    const steps: string[] = []
    const grouped = await groupCatalogueOnce(
      {
        groupingNeeded: vi.fn(async () => ok({ needed })),
        group: (async () => {
          steps.push('group')
          return group()
        }) as never
      },
      (on) => steps.push(on ? 'say' : 'clear'),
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
  })

  it('is grouped once the screen says so, then the lists are read again', async () => {
    expect(await run(true)).toEqual({ steps: ['say', 'shown', 'group', 'clear'], grouped: true })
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
