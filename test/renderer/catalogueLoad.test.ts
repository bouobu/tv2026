/** What the screens say of the first catalogue of a provider received from the household. */
import { describe, expect, it } from 'vitest'
import type { CatalogueLoad, IptvConnectionProfile } from '@shared/index'
import {
  catalogueLine,
  catalogueNews,
  emptyCatalogue
} from '../../src/renderer/src/lib/catalogueLoad'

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

  it('says the reason in French under the connection', () => {
    expect(catalogueLine(failed)).toContain('Impossible de joindre le serveur')
    expect(catalogueLine(failed)).toContain('« Actualiser »')
    expect(catalogueLine(failed)).not.toContain('Could not')
    expect(catalogueLine(loading)).not.toBe(catalogueLine(waiting))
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
