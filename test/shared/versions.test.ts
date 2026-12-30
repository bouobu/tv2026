/**
 * The grouping of a provider's copies of one film or series, ported from the Android app.
 * `test/vectors/versions.json` holds what this code computes for a list of titles; the
 * Android side (`VersionsVectorsTest.kt`) checks the Kotlin code gives the same.
 */

import { readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  group,
  label,
  langsOf,
  normalizeTitle,
  parse,
  rank,
  type Parsed,
  type VersionInput,
  type VersionOutput
} from '@shared/versions'

const FILE = resolve(__dirname, '../vectors/versions.json')

type Title = [name: string, year?: number | null, category?: string | null]

const TITLES: Title[] = [
  ['FR - Dune'],
  ['|FR| Dune'],
  ['[FR] Dune'],
  ['FR: Dune'],
  ['FR | Dune'],
  ['(FR) Dune'],
  ['NF - FR - Dune'],
  ['4K-FR - Dune'],
  ['Dune (2021) [MULTI] 4K HDR'],
  ['Mission: Impossible - VF'],
  ["Blade Runner (Director's Cut) (1982)"],
  ['Blade Runner 2049'],
  ['Spider-Man - No Way Home'],
  ['Us (2019)'],
  ['Dune - 2021'],
  ['Dune – 2021'],
  ['Dune 2021', 2021],
  ['2021', 2021],
  ['Dune', null, 'FILMS | FRENCH'],
  ['Dune', null, 'VOD EN 4K'],
  ['Dune VOSTFR', null, 'FILMS FR'],
  ['FR - Dune HD'],
  ['FR - Dune 4K'],
  ['Dune MULTI 4K'],
  ['Dune VOSTFR 4K'],
  ['EN - Dune 4K'],
  ['|FR| Dune 4K HDR'],
  ['IT-[4K] - Lupin (2021) (FR)'],
  ['4K - Lupin (2021) (FR)'],
  ['FR - Dune [MULTI]'],
  ['FR - Anniversary (2025)', 2025, '|FR| FILMS UHD'],
  ['  FR  -  Amélie   Poulain  (2001)  '],
  ['Amélie\tPoulain\u00a0(2001)'],
  ['L’Œuvre au noir - TRUEFRENCH 1080p'],
  ['Straße der Träume [GER] [720P]'],
  ['VOSTFR - 進撃の巨人 (2013) FHD'],
  ['AMZN | EN | The Boys'],
  ['[4K] [HDR10+] Avatar (2009) DV'],
  ['Avatar 3D IMAX HEVC'],
  ['x265 - Avatar'],
  ['FR'],
  ['FR - '],
  ['4K'],
  ['(2021)'],
  ['- Dune -'],
  ['Dune:'],
  ['Dune (Extended Edition) [FR/EN]'],
  ['Dune (a very long parenthesis that goes over the forty characters allowed here) FR'],
  ['Dune [not a tag] (1984) SD'],
  ['Dune (1984) (2021)'],
  ['Dune.2021.MULTI.1080p'],
  ['Dune + HD'],
  ['VO - Dune | SD', null, 'CINEMA 4K MULTI'],
  ['Be - Kind Rewind'],
  ['BR - Cidade de Deus (2002)'],
  ['Max - Mad Max'],
  ['Mad Max', null, 'B'],
  ['Mad Max', null, null],
  ['Le Roi Lion 1994', 1994, 'ENFANTS | VF | FHD'],
  ['1917 (2019)'],
  ['2001 : A Space Odyssey - 1968'],
  ['Fast & Furious 9 4K UHD 2160P'],
  ['QUEBEC - Bon Cop, Bad Cop'],
  ['►► FR ► Dune'],
  ['FR ►» Dune'],
  ['EN-FR-DE - Dune'],
  ['EN FR DE IT - Dune'],
  ['Émile & İstanbul ß ǅ'],
  ['FR - Blade Runner 2049 4K', 2049],
  ['Blade Runner 2049 (2017)', 2049],
  ['Step Up 3D'],
  ['Step Up 3D 4K FR'],
  ['Avatar - 3D'],
  ['Avatar | 3D | HD'],
  ['Avatar: 3D'],
  ['Avatar [3D]'],
  ['Shark 2012 3D', 2012],
  ['']
]

const item = (
  id: number,
  name: string,
  year: number | null = null,
  categoryName: string | null = null,
  tmdbId: number | null = null,
  provider = 0
): VersionInput => ({ provider, id, name, year, categoryName, tmdbId })

const GROUPS: { main: number; items: VersionInput[] }[] = [
  {
    main: 0,
    items: [
      item(1, 'EN - Dune (2021) 4K', 2021),
      item(2, 'FR - Dune (2021)', 2021),
      item(3, 'Dune [MULTI]'),
      item(4, 'Dune (1984)', 1984),
      item(5, 'Arrival', 2016, 'FILMS EN'),
      item(6, 'Premier Contact', 2016, 'FILMS FR')
    ]
  },
  {
    main: 0,
    items: [
      item(1, 'FR - Oppenheimer (2023)', 2023),
      item(2, 'Oppenheimer 4K'),
      item(3, 'oppenheimer - vostfr')
    ]
  },
  {
    main: 0,
    items: [
      item(1, 'EN - Arrival (2016)', 2016, null, 329865),
      item(2, 'FR - Premier Contact (2016)', 2016, null, 329865),
      item(3, 'Arrival 4K')
    ]
  },
  {
    main: 0,
    items: [
      item(1, 'FR - The Thing', 1982, null, 1091),
      item(2, 'EN - The Thing', 1982, null, 60935),
      item(3, 'The Thing MULTI', 1982)
    ]
  },
  {
    main: 0,
    items: [
      item(1, 'TR - Stiller Konussun', null, '|TR| DIZI/SERIE'),
      item(2, 'TR - Stiller Konussun', null, '|TR| DIZI/SERIE'),
      item(3, 'TR - Stiller Konussun', null, '|TR| EXXEN'),
      item(4, 'FR - Dune', null, '|FR| FILMS'),
      item(5, 'EN - Dune', null, '|EN| MOVIES')
    ]
  },
  {
    main: 0,
    items: [
      item(9, 'FR - Anniversary (2025)', 2025, '|FR| FILMS UHD'),
      item(3, 'EN - Anniversary (2025)', 2025, '|EN| MOVIES'),
      item(5, 'Solo')
    ]
  },
  {
    main: 0,
    items: [
      item(30, 'FR - Lupin (2021)', 2021, null, 7),
      item(10, 'FR - Lupin (2021)', 2021, null, 7),
      item(20, 'EN - Lupin (2021)', 2021, null, 7),
      item(40, 'Solo', 2020)
    ]
  },
  {
    main: 1,
    items: [
      item(10, 'FR - Dune (2021)', 2021, null, 438631, 0),
      item(5, 'FR - Dune (2021)', 2021, null, 438631, 1)
    ]
  },
  {
    main: 0,
    items: [
      item(10, 'FR - Dune (2021)', 2021, null, 438631, 0),
      item(5, 'FR - Dune (2021) 4K', 2021, null, 438631, 1)
    ]
  },
  {
    main: 0,
    items: [item(3, 'Film 3', null, 'Films FR', null, 0), item(3, 'Film 3', null, 'Films FR', null, 1)]
  },
  { main: 0, items: [item(1, 'Film 3', null, 'Films FR'), item(2, 'Film 3', null, 'Films FR')] },
  {
    // Titles that normalise to nothing never group; accents and case do not keep copies apart.
    main: 2,
    items: [
      item(1, '???', 2020),
      item(2, '???', 2020),
      item(3, 'AMÉLIE (2001)', null, 'FILMS FR', null, 2),
      item(4, 'amelie', null, null, null, 1),
      item(5, 'Amélie - 2001 - 4K', null, null, null, 1),
      item(6, 'Zoé', 2019, null, 55, 1),
      item(7, 'Zoe', 2020, null, 55, 2),
      item(8, 'Zoe', 2020, null, 56, 2),
      item(9, 'Zoe (2020) FHD', null, null, null, 0)
    ]
  },
  {
    // The number belongs to the title: the film without a year is another one.
    main: 0,
    items: [
      item(1, 'FR - Blade Runner'),
      item(2, 'EN - Blade Runner'),
      item(3, 'FR - Blade Runner 2049', 2049),
      item(4, 'Blade Runner 2049 4K', 2049),
      item(5, 'Wonder Woman'),
      item(6, 'Wonder Woman 1984', 1984)
    ]
  },
  {
    // The number is the year, as another copy says: one film, whose name ends before it.
    main: 0,
    items: [
      item(1, 'FR - Dune 2021', 2021),
      item(2, 'EN - Dune (2021)', 2021),
      item(3, 'Dune')
    ]
  },
  {
    main: 0,
    items: [
      item(1, 'Step Up'),
      item(2, 'Step Up VOSTFR'),
      item(3, 'FR - Step Up 3D'),
      item(4, 'EN - Step Up 3D'),
      item(5, 'Avatar (2009)', 2009),
      item(6, 'Avatar 3D (2009)', 2009),
      item(7, 'Avatar 3D'),
      item(8, 'Avatar [3D]'),
      item(9, 'Shark 3D (2012)', 2012),
      item(10, 'Shark')
    ]
  },
  {
    // A copy says the year: the name stays short, though the best copy does not say it.
    main: 0,
    items: [
      item(1, 'FR - Dune 2021 4K', 2021),
      item(2, 'EN - Dune (2021)', 2021),
      item(3, 'Dune (1984)', 1984)
    ]
  },
  {
    // Nothing else of that name: shown, and looked up, under the title without its end.
    main: 0,
    items: [item(1, 'FR - Dune 2021', 2021), item(2, 'EN - Dune 2021', 2021), item(3, 'Avatar 3D')]
  }
]

interface Vectors {
  titles: {
    name: string
    year: number | null
    category: string | null
    parsed: Parsed
    rank: number
    label: string
    title: string
  }[]
  groups: { main: number; items: VersionInput[]; out: VersionOutput[] }[]
}

function build(): Vectors {
  return {
    titles: TITLES.map(([name, year = null, category = null]) => {
      const parsed = parse(name, year, category)
      return {
        name,
        year,
        category,
        parsed,
        rank: rank(parsed),
        label: label(parsed),
        title: normalizeTitle(parsed.base)
      }
    }),
    groups: GROUPS.map((g) => ({ ...g, out: group(g.items, g.main) }))
  }
}

const p = (name: string, year: number | null = null, cat: string | null = null): Parsed =>
  parse(name, year, cat)

describe('copies of one film or series, grouped as the Android app groups them', () => {
  it('computes what is shared with the Android app', () => {
    const now = build()
    if (process.env['HOUSEHOLD_VECTORS'] === 'write') {
      writeFileSync(FILE, JSON.stringify(now, null, 2) + '\n')
    }
    expect(now).toEqual(JSON.parse(readFileSync(FILE, 'utf8')) as Vectors)
  })

  it('keeps apart titles whose end may be part of the name', () => {
    const shown = (items: VersionInput[]): string[] => {
      const out = group(items)
      const keys = [...new Set(out.map((o) => o.groupKey))]
      return out.map((o) => `${keys.indexOf(o.groupKey)} ${o.displayName}`)
    }
    const [numbers, year, threeD] = GROUPS.slice(-5, -2).map((g) => shown(g.items))
    expect(numbers).toEqual([
      '0 Blade Runner',
      '0 Blade Runner',
      '1 Blade Runner 2049',
      '1 Blade Runner 2049',
      '2 Wonder Woman',
      '3 Wonder Woman 1984'
    ])
    expect(year).toEqual(['0 Dune', '0 Dune', '0 Dune'])
    expect(threeD).toEqual([
      '0 Step Up',
      '0 Step Up',
      '1 Step Up 3D',
      '1 Step Up 3D',
      '2 Avatar',
      '2 Avatar',
      '3 Avatar 3D',
      '2 Avatar',
      '4 Shark 3D',
      '5 Shark'
    ])
    expect(shown(GROUPS.at(-2)!.items)).toEqual(['0 Dune', '0 Dune', '1 Dune'])
    expect(shown(GROUPS.at(-1)!.items)).toEqual(['0 Dune', '0 Dune', '1 Avatar'])
  })

  it('leaves the group of a copy its key when others leave it, as an older Android keeps it', () => {
    const keys = group(GROUPS.at(-5)!.items).map((o) => o.groupKey)
    expect(keys.slice(2, 4)).toEqual(['blade runner|2049', 'blade runner|2049'])
  })

  // The cases of the Android app's own VersionsTest, on this code.

  it('strips the usual prefixes', () => {
    for (const n of [
      'FR - Dune',
      '|FR| Dune',
      '[FR] Dune',
      'FR: Dune',
      'FR | Dune',
      '(FR) Dune',
      'NF - FR - Dune',
      '4K-FR - Dune'
    ]) {
      expect(p(n).base, n).toBe('Dune')
      expect(p(n).langs, n).toEqual(['FR'])
    }
    expect(p('4K-FR - Dune').quality).toBe('4K')
  })

  it('strips bracketed and trailing tags, keeps real title words', () => {
    expect(p('Dune (2021) [MULTI] 4K HDR')).toEqual({
      base: 'Dune',
      year: 2021,
      langs: ['MULTI'],
      quality: '4K',
      extras: ['HDR'],
      loose: null
    })
    expect(p('Mission: Impossible - VF').base).toBe('Mission: Impossible')
    expect(p("Blade Runner (Director's Cut) (1982)").base).toBe("Blade Runner (Director's Cut)")
    expect(p('Blade Runner 2049').base).toBe('Blade Runner 2049')
    expect(p('Spider-Man - No Way Home').base).toBe('Spider-Man - No Way Home')
    expect(p('Us (2019)').base).toBe('Us')
    expect(p('Dune - 2021').base).toBe('Dune')
    expect(p('Dune 2021', 2021).base).toBe('Dune')
  })

  it('takes the language from the category when the title has none', () => {
    expect(p('Dune', null, 'FILMS | FRENCH').langs).toEqual(['FR'])
    expect(p('Dune', null, 'VOD EN 4K').langs).toEqual(['EN'])
    expect(p('Dune VOSTFR', null, 'FILMS FR').langs).toEqual(['VOSTFR'])
  })

  it('ranks French first, then quality', () => {
    const fr = rank(p('FR - Dune HD'))
    const fr4k = rank(p('FR - Dune 4K'))
    const multi = rank(p('Dune MULTI 4K'))
    const vost = rank(p('Dune VOSTFR 4K'))
    const en4k = rank(p('EN - Dune 4K'))
    expect(fr4k > fr && fr > multi && multi > vost && vost > en4k).toBe(true)
    expect(label(p('|FR| Dune 4K HDR'))).toBe('FR · 4K · HDR')
    expect([...langsOf('FR · 4K · HDR')]).toEqual(['FR'])
  })

  it('does not let a trailing country override the leading language', () => {
    expect(label(p('IT-[4K] - Lupin (2021) (FR)'))).toBe('IT · 4K')
    expect(label(p('4K - Lupin (2021) (FR)'))).toBe('FR · 4K')
    expect(p('FR - Dune [MULTI]').langs).toEqual(['FR', 'MULTI'])
  })

  it('groups copies and keeps remakes apart', () => {
    const out = new Map(group(GROUPS[0]!.items).map((o) => [o.id, o]))
    expect(out.get(1)!.groupKey).toBe(out.get(2)!.groupKey)
    expect(out.get(1)!.groupKey).not.toBe(out.get(4)!.groupKey)
    expect(out.get(1)!.groupKey, 'ambiguous year stays alone').not.toBe(out.get(3)!.groupKey)
    expect(out.get(1)!.count).toBe(2)
    expect(out.get(1)!.displayName).toBe('Dune')
    expect(out.get(5)!.groupKey).not.toBe(out.get(6)!.groupKey)
  })

  it('lets a copy without a year join the single matching year', () => {
    const out = group(GROUPS[1]!.items)
    expect(new Set(out.map((o) => o.groupKey)).size).toBe(1)
    expect(out.every((o) => o.count === 3)).toBe(true)
  })

  it('groups translated titles by their TMDB id, and never merges two ids by title', () => {
    const same = group(GROUPS[2]!.items)
    expect(same.map((o) => o.groupKey)).toEqual(['tmdb:329865', 'tmdb:329865', 'tmdb:329865'])
    expect(same[0]!.displayName, 'French first gives the French title').toBe('Premier Contact')
    const two = group(GROUPS[3]!.items)
    expect(two[0]!.groupKey).not.toBe(two[1]!.groupKey)
    expect([two[0]!.groupKey, two[1]!.groupKey]).toContain(two[2]!.groupKey)
  })

  it('keeps apart the same name twice in one category without a year', () => {
    const out = group(GROUPS[4]!.items)
    expect(new Set(out.slice(0, 3).map((o) => o.groupKey)).size).toBe(3)
    expect(out.slice(0, 3).every((o) => o.count === 1)).toBe(true)
    expect(out[3]!.groupKey, 'different categories still group').toBe(out[4]!.groupKey)
  })

  it('follows the input order, with one preferred copy per group', () => {
    const out = group(GROUPS[5]!.items)
    expect(out.map((o) => o.id)).toEqual([9, 3, 5])
    expect(out[0]!.label).toBe('FR · 4K')
    expect(out.map((o) => o.count)).toEqual([2, 2, 1])
    const lupin = new Map(group(GROUPS[6]!.items).map((o) => [o.id, o]))
    expect([10, 20, 30].filter((id) => lupin.get(id)!.primary), 'a tie goes to the lowest id').toEqual([10])
    expect(lupin.get(40)!.primary).toBe(true)
  })

  it('prefers the best copy of several providers, and the main one on a tie', () => {
    const tie = group(GROUPS[7]!.items, 1)
    expect(tie[0]!.groupKey).toBe(tie[1]!.groupKey)
    expect(tie.map((o) => o.primary)).toEqual([false, true])
    const better = group(GROUPS[8]!.items, 0)
    expect(better.map((o) => o.primary)).toEqual([false, true])
    expect(better[0]!.count).toBe(2)
    // The same name in the same category: copies on two providers, episodes on one.
    expect(new Set(group(GROUPS[9]!.items).map((o) => o.groupKey)).size).toBe(1)
    expect(new Set(group(GROUPS[10]!.items).map((o) => o.groupKey)).size).toBe(2)
  })
})
