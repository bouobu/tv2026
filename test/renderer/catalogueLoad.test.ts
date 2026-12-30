/** What the screens say of the first catalogue of a provider received from the household. */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { CatalogueLoad, IptvConnectionProfile } from '@shared/index'
import {
  catalogueLine,
  catalogueNews,
  emptyCatalogue,
  groupingNow
} from '../../src/renderer/src/lib/catalogueLoad'
import { GROUPING_TEXT } from '../../src/renderer/src/lib/catalogueGrouping'

const connection = (
  id: string,
  catalogueLoad?: CatalogueLoad,
  over: Partial<IptvConnectionProfile> = {}
): IptvConnectionProfile =>
  ({
    id,
    name: id.toUpperCase(),
    isMaster: id === 'a',
    configured: true,
    includeInMix: true,
    ...(catalogueLoad ? { catalogueLoad } : {}),
    ...over
  }) as IptvConnectionProfile

const loading: CatalogueLoad = { state: 'loading' }
const grouping: CatalogueLoad = { state: 'grouping' }
const waiting: CatalogueLoad = { state: 'waiting' }
const failed: CatalogueLoad = {
  state: 'failed',
  error: { code: 'NETWORK_ERROR', message: 'Could not reach' }
}

describe('the first catalogue of a provider, on the screens', () => {
  it('says in an empty list what happens to the connections it stands for', () => {
    const list = [connection('a'), connection('b', loading)]
    expect(emptyCatalogue(list, 'master')).toBeNull()
    expect(emptyCatalogue(list, 'b')?.title).toBe('Chargement du catalogue…')
    expect(emptyCatalogue(list, 'mix')?.title).toBe('Chargement du catalogue…')
    expect(
      emptyCatalogue([connection('a'), connection('b', loading, { includeInMix: false })], 'mix')
    ).toBeNull()
    expect(emptyCatalogue([connection('a', waiting)], 'master')?.title).toBe('Catalogue en attente')
    expect(emptyCatalogue([connection('a', failed)], 'master')).toEqual({
      title: 'Catalogue non chargé',
      description:
        'Impossible de joindre le serveur. Vérifiez votre connexion réseau. Réessayez avec « Actualiser », dans les Réglages.'
    })
  })

  it('says it groups the titles, on every screen, with the words of an update', () => {
    expect(groupingNow([connection('a'), connection('b', grouping)])).toBe(GROUPING_TEXT)
    expect(groupingNow([connection('a', loading), connection('b')])).toBeNull()
    expect(catalogueLine(grouping)).toBe(GROUPING_TEXT)
    // The channels come next.
    expect(emptyCatalogue([connection('a', grouping)], 'master')?.title).toBe(
      'Chargement du catalogue…'
    )
    expect(catalogueNews([connection('a', grouping)], [connection('a')])).toHaveLength(1)
  })

  it('says the reason in French under the connection', () => {
    expect(catalogueLine(failed)).toContain('Impossible de joindre le serveur')
    expect(catalogueLine(failed)).toContain('« Actualiser »')
    expect(catalogueLine(failed)).not.toContain('Could not')
    expect(catalogueLine(loading)).not.toBe(catalogueLine(waiting))
  })

  it('is said by the screens themselves', () => {
    // They can't be opened by these tests: only that each one asks for its words.
    const source = (f: string): string =>
      readFileSync(join(process.cwd(), 'src/renderer/src', f), 'utf8')
    expect(source('App.tsx')).toMatch(
      /of catalogueNews\(knownConnections\.current, connections\)\) \{\s+showToast\(n\.message, n\.tone/
    )
    expect(source('App.tsx')).toMatch(/\{grouping \?\? groupingNow\(connections\)\}\s+<\/p>/)
    for (const f of ['catalog/CatalogScreen', 'series/SeriesScreen', 'live/LiveScreen']) {
      expect(source(`features/${f}.tsx`), f).toMatch(/title=\{loading\?\.title/)
    }
    expect(source('features/settings/MultiConnectionsCard.tsx')).toContain(
      '{catalogueLine(c.catalogueLoad)}'
    )
  })

  it('tells once a catalogue that came, and once one that did not', () => {
    const none = [connection('a')]
    const busy = [connection('a', loading)]
    const bad = [connection('a', failed)]
    expect(catalogueNews([], none)).toEqual([])
    expect(catalogueNews(none, busy)).toEqual([])
    expect(catalogueNews(busy, none)).toEqual([
      { message: 'Catalogue de « A » chargé.', tone: 'success' }
    ])
    expect(catalogueNews(busy, bad)).toEqual([
      {
        message:
          'Le catalogue de « A » n’a pas pu être chargé. Impossible de joindre le serveur. Vérifiez votre connexion réseau.',
        tone: 'error'
      }
    ])
    // Failed before the window was open: said all the same. Then not again.
    expect(catalogueNews([], bad)).toHaveLength(1)
    expect(catalogueNews(bad, bad)).toEqual([])
    expect(catalogueNews(bad, none), 'fetched by the person, who was told').toEqual([])
    // Removed while it was being fetched: nothing came.
    expect(catalogueNews(busy, [])).toEqual([])
    expect(catalogueNews(busy, [connection('a', undefined, { configured: false })])).toEqual([])
  })
})
