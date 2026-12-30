/**
 * Copies of one title grouped across the sources: what is written on each catalogue row
 * (no database needed: the grouping itself is checked against the Android app's vectors in
 * test/shared/versions.test.ts).
 */
import type Database from 'better-sqlite3'
import { describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({ app: { getPath: () => '' } }))

import { titleOf, versionsBadge } from '@shared/displayName'
import { notTheSame, onePerTitle, suggested, toItem, type CandidateRow } from '@main/store/recoRepo'
import {
  bestCopies,
  bestCopiesSql,
  catalogueWritten,
  copiesSql,
  currentSourceOrder,
  onSourceOrder,
  planVersions,
  providerNumbers,
  type VersionRow,
  type VersionWrite
} from '@main/store/versionsRepo'

function row(
  sourceId: string,
  id: number,
  name: string,
  more: Partial<VersionRow> = {}
): VersionRow {
  return {
    sourceId,
    id,
    name,
    year: null,
    categoryName: null,
    tmdbId: null,
    groupKey: '',
    displayName: '',
    label: '',
    rank: 0,
    count: 1,
    primary: 1,
    ...more
  }
}

/** The rows as they stand once the writes are done. */
function written(rows: VersionRow[], writes: VersionWrite[]): VersionRow[] {
  return rows.map((r) => {
    const w = writes.find((x) => x.sourceId === r.sourceId && x.id === r.id)
    return w ? { ...r, ...w } : r
  })
}

const of = (writes: VersionWrite[], sourceId: string, id: number): VersionWrite => {
  const w = writes.find((x) => x.sourceId === sourceId && x.id === id)
  if (!w) throw new Error(`no write for ${sourceId}/${id}`)
  return w
}

describe('the sources as the grouping numbers them', () => {
  it('follows the order the app gives, then the sources it does not list, by name', () => {
    const rows = [{ sourceId: 'zz-old' }, { sourceId: 'conn-b' }, { sourceId: 'aa-old' }]
    const n = providerNumbers(rows, ['conn-b', 'default', 'conn-b'])
    expect([...n]).toEqual([
      ['conn-b', 0],
      ['default', 1],
      ['aa-old', 2],
      ['zz-old', 3]
    ])
  })

  it('falls back on the default source when the order cannot be read', () => {
    onSourceOrder(() => {
      throw new Error('the connections cannot be read')
    })
    expect(currentSourceOrder()).toEqual(['default'])
    onSourceOrder(() => ['conn-b', 'default'])
    expect(currentSourceOrder()).toEqual(['conn-b', 'default'])
    onSourceOrder(null)
    expect(currentSourceOrder()).toEqual(['default'])
  })
})

describe('what the grouping writes on the catalogue rows', () => {
  it('gives the copies of one film, at one provider or two, one key, one title and a count', () => {
    const rows = [
      row('default', 10, 'FR - Dune (2021) 4K'),
      row('default', 11, 'MULTI - Dune (2021) FHD'),
      row('conn-b', 10, 'Dune (2021) VOSTFR'),
      row('default', 12, 'Dune (1984)'),
      row('default', 13, 'Blade Runner (1982)')
    ]
    const writes = planVersions(rows, ['default', 'conn-b'])
    expect(writes).toHaveLength(5)
    const fr = of(writes, 'default', 10)
    const multi = of(writes, 'default', 11)
    // Same stream id at another provider: told apart by its source.
    const vost = of(writes, 'conn-b', 10)
    expect(multi.groupKey).toBe(fr.groupKey)
    expect(vost.groupKey).toBe(fr.groupKey)
    expect([fr.count, multi.count, vost.count]).toEqual([3, 3, 3])
    expect([fr.displayName, multi.displayName, vost.displayName]).toEqual(['Dune', 'Dune', 'Dune'])
    // French first, then the picture: the 4K French copy is the one preferred.
    expect([fr.primary, multi.primary, vost.primary]).toEqual([1, 0, 0])
    expect(fr.rank).toBeGreaterThan(multi.rank)
    expect(multi.rank).toBeGreaterThan(vost.rank)
    expect(fr.label).not.toBe(multi.label)
    // The 1984 film is another title; so is a film listed once.
    const old = of(writes, 'default', 12)
    expect(old.groupKey).not.toBe(fr.groupKey)
    expect(old.count).toBe(1)
    expect(of(writes, 'default', 13)).toMatchObject({ count: 1, primary: 1 })
  })

  it('groups by the TMDB id the provider gives, whatever the language of the title', () => {
    const rows = [
      row('default', 1, 'Arrival (2016)', { tmdbId: 329865 }),
      row('conn-b', 2, 'FR - Premier Contact', { tmdbId: 329865 }),
      row('conn-b', 3, 'Premier Contact (2016)', { tmdbId: 111 })
    ]
    const writes = planVersions(rows, ['default', 'conn-b'])
    expect(of(writes, 'default', 1).groupKey).toBe('tmdb:329865')
    expect(of(writes, 'conn-b', 2).groupKey).toBe('tmdb:329865')
    // Another TMDB id is another film, even under the same title.
    expect(of(writes, 'conn-b', 3).groupKey).toBe('tmdb:111')
  })

  it('prefers, between two equally good copies, the one of the first source in the order', () => {
    const rows = [row('conn-b', 5, 'FR - Heat (1995)'), row('default', 9, 'FR - Heat (1995)')]
    const main = planVersions(rows, ['default', 'conn-b'])
    expect([of(main, 'default', 9).primary, of(main, 'conn-b', 5).primary]).toEqual([1, 0])
    const other = planVersions(rows, ['conn-b', 'default'])
    expect([of(other, 'default', 9).primary, of(other, 'conn-b', 5).primary]).toEqual([0, 1])
  })

  it('uses the category to read a language the name does not say', () => {
    const rows = [
      row('default', 1, 'Heat (1995)', { categoryName: 'FILMS VOSTFR' }),
      row('default', 2, 'Heat (1995)', { categoryName: 'FILMS FR' })
    ]
    const writes = planVersions(rows, ['default'])
    expect(of(writes, 'default', 2).rank).toBeGreaterThan(of(writes, 'default', 1).rank)
    expect(of(writes, 'default', 2).primary).toBe(1)
  })

  it('writes nothing on a catalogue that has not changed, and only the rows a new copy changes', () => {
    const rows = [
      row('default', 10, 'FR - Dune (2021) 4K'),
      row('default', 13, 'Blade Runner (1982)')
    ]
    const first = planVersions(rows, ['default'])
    expect(first).toHaveLength(2)
    const after = written(rows, first)
    expect(planVersions(after, ['default'])).toEqual([])
    // A second copy of Dune arrives: its own row, and the first copy's count.
    const more = [...after, row('default', 11, 'MULTI - Dune (2021) FHD')]
    const second = planVersions(more, ['default'])
    expect(second.map((w) => w.id).sort()).toEqual([10, 11])
    expect(of(second, 'default', 10).count).toBe(2)
  })

  it('writes a row whose count alone, or whose preferred mark alone, is out of date', () => {
    const rows = [
      row('default', 10, 'FR - Dune (2021) 4K'),
      row('conn-b', 11, 'FR - Dune (2021) 4K')
    ]
    const right = written(rows, planVersions(rows, ['default', 'conn-b']))
    expect(planVersions(right, ['default', 'conn-b'])).toEqual([])
    // A copy went away since: the count written on the one that stays is one too many.
    const stale = [{ ...right[0]!, count: 3 }, right[1]!]
    expect(planVersions(stale, ['default', 'conn-b']).map((w) => [w.id, w.count])).toEqual([
      [10, 2]
    ])
    // The main source changed: only the preferred marks move.
    const other = planVersions(right, ['conn-b', 'default'])
    expect(other.map((w) => [w.id, w.primary]).sort()).toEqual([
      [10, 0],
      [11, 1]
    ])
  })
})

describe('what a card says of a grouped title', () => {
  it('shows the title the copies share, and the cleaned name of a row not grouped', () => {
    expect(titleOf({ name: 'FR - Dune (2021) 4K', displayName: 'Dune' })).toBe('Dune')
    expect(titleOf({ name: 'Dune', displayName: '' })).toBe('Dune')
    expect(titleOf({ name: 'Dune' })).toBe('Dune')
  })

  it('says how many versions only when there are several', () => {
    expect(versionsBadge({ versionCount: 3 })).toBe('3 versions')
    expect(versionsBadge({ versionCount: 2 })).toBe('2 versions')
    expect(versionsBadge({ versionCount: 1 })).toBeNull()
    expect(versionsBadge({})).toBeNull()
  })
})

describe('suggestions, one per title', () => {
  const copy = (
    id: number,
    groupKey: string,
    versionRank: number
  ): { id: number; groupKey: string; versionRank: number } => ({ id, groupKey, versionRank })

  it('keeps the best copy of each title, at the place of the first one met', () => {
    const rows = [
      copy(1, 'dune|2021', 10),
      copy(2, 'heat|1995', 5),
      copy(3, 'dune|2021', 40),
      copy(4, 'dune|2021', 20)
    ]
    expect(onePerTitle(rows).map((r) => r.id)).toEqual([3, 2])
  })

  it('keeps every row that is not grouped, and the first of two equally good copies', () => {
    const rows = [copy(1, '', 0), copy(2, '', 0), copy(3, 'heat|1995', 5), copy(4, 'heat|1995', 5)]
    expect(onePerTitle(rows).map((r) => r.id)).toEqual([1, 2, 3])
  })

  it('decides between two equally good copies as a grid does: main source, then source, then id', () => {
    const of = (
      sourceId: string,
      itemId: number,
      versionRank = 5
    ): { sourceId: string; itemId: number; groupKey: string; versionRank: number } => ({
      sourceId,
      itemId,
      groupKey: 'heat|1995',
      versionRank
    })
    const shown = (rows: ReturnType<typeof of>[], main?: string): string =>
      onePerTitle(rows, main).map((r) => `${r.sourceId}/${r.itemId}`)[0]!
    // Whatever the order they come in.
    expect(shown([of('a', 11), of('a', 10)], 'a')).toBe('a/10')
    expect(shown([of('a', 10), of('a', 11)], 'a')).toBe('a/10')
    expect(shown([of('a', 1), of('b', 2)], 'b')).toBe('b/2')
    expect(shown([of('b', 2), of('a', 1)], 'b')).toBe('b/2')
    expect(shown([of('c', 1), of('b', 2)], 'a')).toBe('b/2')
    // A better copy wins over the main source's.
    expect(shown([of('a', 1), of('b', 2, 6)], 'a')).toBe('b/2')
  })

  it('compares the copies of « Pour vous » by how good they are, not by their number', () => {
    const film = (itemId: number, versionRank: number): CandidateRow => ({
      sourceId: 'default',
      itemId,
      name: 'Dune',
      image: null,
      rating: 8,
      year: 2021,
      categoryId: 'films',
      categoryName: 'FILMS',
      containerExtension: 'mkv',
      addedAt: 1,
      groupKey: 'dune|2021',
      displayName: 'Dune',
      versionRank
    })
    const lists = [
      [toItem('movie', film(5, 10), 'taste')],
      [toItem('movie', film(10, 40), 'taste')]
    ]
    expect(suggested(lists, 18).map((i) => i.itemId)).toEqual([10])
    // Equally good: the main source's copy, as in a grid.
    const tie = [
      [toItem('movie', { ...film(1, 40), sourceId: 'a' }, 'taste')],
      [toItem('movie', { ...film(2, 40), sourceId: 'b' }, 'taste')]
    ]
    onSourceOrder(() => ['b', 'a'])
    expect(suggested(tie, 18).map((i) => i.sourceId)).toEqual(['b'])
    onSourceOrder(null)
    expect(suggested(tie, 18).map((i) => i.sourceId)).toEqual(['a'])
    // A film and a series with the same TMDB number are two titles.
    const two = [[toItem('movie', film(1, 40), 'taste'), toItem('series', film(2, 50), 'taste')]]
    expect(suggested(two, 18).map((i) => i.kind)).toEqual(['movie', 'series'])
    // The limit counts titles, not copies.
    const next = toItem('movie', { ...film(3, 1), groupKey: 'heat|1995' }, 'taste')
    expect(suggested([[...lists[0]!, ...lists[1]!, next]], 2).map((i) => i.itemId)).toEqual([10, 3])
  })

  it('does not suggest another copy of the title whose page is open', () => {
    expect(notTheSame({ groupKey: 'dune|2021' }, 'dune|2021')).toBe(false)
    expect(notTheSame({ groupKey: 'heat|1995' }, 'dune|2021')).toBe(true)
    // Not grouped yet: nothing says two rows are the same title.
    expect(notTheSame({ groupKey: '' }, '')).toBe(true)
  })
})

describe('the query that keeps one card per title', () => {
  it('names the columns as the list around it does, and asks for the main source first', () => {
    const films = bestCopiesSql('vod_streams', 'vod_streams s', 's.', 'WHERE s.source_id IN (?)')
    expect(films).toContain('s.stream_id AS id')
    expect(films).toContain('FROM vod_streams s WHERE s.source_id IN (?)')
    // One parameter before those of the filter: the main source.
    expect(films.indexOf('(s.source_id = ?)')).toBeLessThan(films.indexOf('IN (?)'))
    const series = bestCopiesSql('series', 'series', '', 'WHERE source_id IN (?)')
    expect(series).toContain('series_id AS id')
    expect(series).not.toContain('s.')
  })

  it('counts the copies among as many sources as the list shows', () => {
    expect(copiesSql('series', 'series', 3)).toContain('v.source_id IN (?, ?, ?)')
    expect(copiesSql('vod_streams', 's', 1)).toContain("s.group_key = '' THEN 1")
  })
})

/** A connection that only notes what it is asked; every write says `total` rows. */
function connection(total = 7): { conn: Database.Database; asked: string[] } {
  const asked: string[] = []
  const conn = {
    prepare: (sql: string) => ({
      run: (...params: unknown[]) => {
        asked.push(`${sql} <- ${JSON.stringify(params)}`)
        return { changes: total }
      }
    }),
    exec: (sql: string) => void asked.push(sql)
  }
  return { conn: conn as unknown as Database.Database, asked }
}

describe('the copies a grid shows, worked out once for a view', () => {
  const made = (asked: string[]): string[] => asked.filter((s) => s.startsWith('CREATE TEMP TABLE'))
  const dropped = (asked: string[]): string[] => asked.filter((s) => s.startsWith('DROP TABLE'))

  it('ranks the copies once, then answers every page of that view from what it kept', () => {
    const { conn, asked } = connection()
    const first = bestCopies(conn, 'vod_streams', 'SELECT films', ['default', 'a'], 's', 's.name')
    expect(first.total).toBe(7)
    expect(made(asked)).toHaveLength(1)
    const filled = asked.find((s) => s.startsWith('INSERT INTO temp.'))!
    expect(filled).toContain('FROM (SELECT films) b')
    expect(filled).toMatch(/WHERE b\.rn = 1\s+ORDER BY s\.name <- \["default","a"\]$/)
    expect(bestCopies(conn, 'vod_streams', 'SELECT films', ['default', 'a'], 's', 's.name')).toEqual(first)
    expect(made(asked)).toHaveLength(1)
  })

  it('works a view out apart for another filter, another main source, the other table', () => {
    const { conn, asked } = connection()
    const names = [
      bestCopies(conn, 'vod_streams', 'SELECT films', ['default', 'a'], 's', 's.name').name,
      bestCopies(conn, 'vod_streams', 'SELECT films', ['default', 'b'], 's', 's.name').name,
      bestCopies(conn, 'vod_streams', 'SELECT films', ['conn-b', 'a'], 's', 's.name').name,
      bestCopies(conn, 'series', 'SELECT films', ['default', 'a'], 'series', 's.name').name
    ]
    expect(new Set(names).size).toBe(4)
    expect(made(asked)).toHaveLength(4)
  })

  it('works a view out apart for another order, or another text looked for', () => {
    const { conn, asked } = connection()
    const films = (order: string, text: string[] = []): string =>
      bestCopies(conn, 'vod_streams', 'SELECT films', ['default'], 's', order, text).name
    const names = [films('s.name'), films('s.year DESC'), films('s.year DESC', ['dune'])]
    expect(new Set(names).size).toBe(3)
    expect(films('s.year DESC', ['dune'])).toBe(names[2])
    expect(asked.filter((s) => s.startsWith('INSERT')).at(-1)).toContain('<- ["default","dune"]')
  })

  it('works it out again once that table was written, and not for a write of the other', () => {
    const { conn, asked } = connection()
    const before = bestCopies(conn, 'vod_streams', 'SELECT films', ['default'], 's', 's.name')
    catalogueWritten('series')
    expect(bestCopies(conn, 'vod_streams', 'SELECT films', ['default'], 's', 's.name').name).toBe(before.name)
    catalogueWritten('vod_streams')
    const after = bestCopies(conn, 'vod_streams', 'SELECT films', ['default'], 's', 's.name')
    expect(after.name).not.toBe(before.name)
    expect(dropped(asked)).toEqual([`DROP TABLE IF EXISTS temp.${before.name}`])
    expect(made(asked)).toHaveLength(2)
  })

  it('keeps the last few views only, the one just used among them', () => {
    const { conn, asked } = connection()
    const first = bestCopies(conn, 'vod_streams', 'SELECT films', ['v0'], 's', 's.name')
    for (const v of ['v1', 'v2', 'v3']) bestCopies(conn, 'vod_streams', 'SELECT films', [v], 's', 's.name')
    // Used again: it is the latest now, and 'v1' the oldest.
    expect(bestCopies(conn, 'vod_streams', 'SELECT films', ['v0'], 's', 's.name').name).toBe(first.name)
    const second = bestCopies(conn, 'vod_streams', 'SELECT films', ['v4'], 's', 's.name')
    expect(dropped(asked)).toHaveLength(1)
    expect(dropped(asked)[0]).not.toContain(first.name)
    expect(dropped(asked)[0]).not.toContain(second.name)
    expect(bestCopies(conn, 'vod_streams', 'SELECT films', ['v0'], 's', 's.name').name).toBe(first.name)
    expect(made(asked)).toHaveLength(5)
  })

  it('keeps nothing from one connection to the next', () => {
    const one = connection()
    const two = connection(3)
    bestCopies(one.conn, 'vod_streams', 'SELECT films', ['default'], 's', 's.name')
    expect(bestCopies(two.conn, 'vod_streams', 'SELECT films', ['default'], 's', 's.name').total).toBe(3)
    expect(made(two.asked)).toHaveLength(1)
  })
})
