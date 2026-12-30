/** Quelle copie d'un titre ouvre chaque écran du téléphone, et ce que la fiche demande. */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { openedParams } from '@phone/lib/pageData'

describe('la fiche d’un titre', () => {
  it('demande la copie regardée en dernier depuis une carte, puis reste sur celle ouverte', () => {
    const card = { id: 7, sourceId: 'a', latest: true }
    expect(openedParams(card, null, 'all')).toEqual({
      id: '7',
      sourceId: 'a',
      latest: '1',
      source: 'all'
    })
    expect(openedParams(card, { id: 8, sourceId: 'b' }, 'all')).toEqual({
      id: '8',
      sourceId: 'b',
      source: 'all'
    })
  })

  it('demande la copie exacte depuis une reprise, un favori ou le choix de version', () => {
    expect(openedParams({ id: 7, sourceId: 'a' }, null, 'master')).toEqual({
      id: '7',
      sourceId: 'a',
      source: 'master'
    })
  })

  it('garde les sources de la recherche, même quand la page n’en montre qu’une', () => {
    const found = { id: 7, sourceId: 'a', latest: true, scope: 'mix' }
    expect(openedParams(found, null, 'master')).toMatchObject({ source: 'mix' })
    expect(openedParams(found, { id: 8, sourceId: 'b' }, 'master')).toMatchObject({ source: 'mix' })
  })

  it('agit sur la copie affichée, et propose les autres sur place', () => {
    const src = (f: string): string => readFileSync(join(process.cwd(), 'src/phone', f), 'utf8')
    const movie = src('screens/MovieDetail.tsx')
    expect(movie).toContain('const id = data?.id ?? route.id')
    expect(movie).toContain("payload: { type: 'movie', id, ")
    expect(movie).toContain("title={{ kind: 'movie', id, sourceId: source }}")
    expect(movie).toContain('<VersionChips kind="movie" scope={scope} versions={movie.versions} />')
    expect(movie).toContain('<MovieBody movie={data} scope={route.scope} />')
    const series = src('screens/SeriesDetail.tsx')
    expect(series).toContain("title={{ kind: 'series', id: series.id, sourceId: series.sourceId }}")
    expect(series).toContain(
      '<VersionChips kind="series" scope={route.scope} versions={series.versions} />'
    )
    const chips = src('ui/VersionChips.tsx')
    expect(chips).toContain(
      'nav.replace({ page: kind, id, sourceId, ...(scope ? { scope } : {}) })'
    )
    expect(chips).not.toContain('nav.push')
    // Toucher la version affichée ne recharge pas la fiche.
    expect(chips).toMatch(/if \(Number\(i\) !== current\)\s+nav\.replace/)
    // Celle d'une carte n'est pas celle d'un favori ; relue au retour, elle suit la dernière lecture.
    expect(src('lib/pageData.ts')).toContain("(route.latest ? ':latest' : '')")
    expect(src('lib/pageData.ts')).toContain('if (data && read !== arrivedWith && !opened)')
    // La fiche gardée d'une recherche n'est pas celle d'une autre portée.
    expect(src('lib/pageData.ts')).toContain('(route.scope ? `:${route.scope}` : ')
    // Une fois lue, la fiche reste sur la copie ouverte.
    expect(src('lib/pageData.ts')).toContain('setOpened({ id: data.id, sourceId: data.sourceId })')
  })

  // Aucun test n'affiche ces écrans : on lit seulement ce que chacun ouvre.
  it('est ouverte par les cartes, pas par les favoris, sur la version regardée en dernier', () => {
    const src = (f: string): string =>
      readFileSync(join(process.cwd(), 'src/phone/screens', f), 'utf8')
    const latest = 'push({ page: kind, id, sourceId, latest: true })'
    expect(src('Catalogue.tsx')).toContain(latest)
    expect(src('Home.tsx')).toContain(latest)
    expect(src('Mine.tsx')).not.toContain('latest')
    const search = src('Search.tsx')
    expect(search.split('push({ page: kind, id, sourceId, latest: true, scope })')).toHaveLength(2)
    expect(search.split('scope={view.source} remember={remember} />')).toHaveLength(3)
    const favourites = search.slice(search.indexOf('<Block title="Favoris">'))
    expect(favourites.slice(0, favourites.indexOf('</Block>'))).toContain(
      'push({ page: kind, id, sourceId })'
    )
  })
})
