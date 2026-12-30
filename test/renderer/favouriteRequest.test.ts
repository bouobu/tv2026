/**
 * The star of a favourite acts on that favourite only, whichever connection it comes from:
 * two connections can give the same number to two titles.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { FavoriteItem } from '@shared/index'
import {
  isStarred,
  pressStar,
  requestOf,
  starChange
} from '../../src/renderer/src/lib/favouriteRequest'

const favourite = (sourceId: string | undefined, over: Partial<FavoriteItem> = {}): FavoriteItem =>
  ({
    sourceId,
    kind: 'live',
    itemId: 7,
    name: 'Chaîne',
    image: null,
    containerExtension: 'ts',
    categoryId: null,
    addedAt: 1,
    available: true,
    ...over
  }) as FavoriteItem

describe('the star on the Favourites screen', () => {
  for (const kind of ['movie', 'series', 'live'] as const) {
    it(`removes the favourite it is on, not the main connection's of that number (${kind})`, () => {
      const second = favourite('conn-b', { kind, name: 'Le sien' })
      const main = favourite('default', { kind, name: 'Un autre' })
      const req = requestOf(second)
      expect(req).toMatchObject({ sourceId: 'conn-b', kind, itemId: 7, name: 'Le sien' })
      expect(starChange([second], req)).toBe('remove')
      expect(starChange([main, second], req)).toBe('remove')
      // Once removed, pressing again puts back that one, whatever the main connection has.
      expect(starChange([main], req)).toBe('add')
    })
  }

  it('does what it shows: lit removes, unlit adds', () => {
    const list = [favourite('conn-b')]
    for (const sourceId of ['conn-b', 'default', undefined]) {
      const lit = isStarred(list, 7, sourceId)
      expect(starChange(list, { itemId: 7, sourceId })).toBe(lit ? 'remove' : 'add')
    }
    expect(isStarred(list, 7, 'conn-b')).toBe(true)
    expect(isStarred(list, 7)).toBe(false)
    expect(isStarred([favourite(undefined)], 7, 'default')).toBe(true)
    expect(isStarred(list, 8, 'conn-b')).toBe(false)
  })

  it('asks to remove or add that very title, with its source', () => {
    const calls: unknown[][] = []
    const to = {
      add: (...a: unknown[]) => void calls.push(['add', ...a]),
      remove: (...a: unknown[]) => void calls.push(['remove', ...a])
    }
    const second = favourite('conn-b')
    const req = requestOf(second)
    pressStar([favourite('default'), second], req, to)
    pressStar([favourite('default')], req, to)
    expect(calls).toEqual([
      ['remove', 'live', 7, 'conn-b'],
      ['add', req]
    ])
  })

  it('is lit and pressed by these rules, not by others', () => {
    const lib = readFileSync(join(__dirname, '../../src/renderer/src/lib/favorites.tsx'), 'utf8')
    expect(lib).toContain('isStarred(lists[kind], itemId, sourceId)')
    expect(lib).toContain('pressStar(lists[req.kind], req, api().favorites)')
    const button = readFileSync(
      join(__dirname, '../../src/renderer/src/features/favorites/FavoriteButton.tsx'),
      'utf8'
    )
    expect(button).toContain('isFavorite(req.kind, req.itemId, req.sourceId)')
  })

  it('is given the favourite with its source, in both layouts', () => {
    // The screens are not rendered by any test here: this reads what they pass.
    const view = readFileSync(
      join(__dirname, '../../src/renderer/src/features/favorites/FavoritesView.tsx'),
      'utf8'
    )
    const given = [...view.matchAll(/<FavoriteButton req=\{([^}]+)\}/g)].map((m) => m[1])
    expect(given).toEqual(['requestOf(f)', 'requestOf(f)'])
    // Two favourites of the same number are two cards.
    const keys = [...view.matchAll(/key=\{(.+)\}$/gm)].map((m) => m[1])
    const own = "`${f.sourceId ?? 'default'}:${f.itemId}`"
    expect(keys).toEqual([own, own])
  })
})
