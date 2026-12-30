/** The version of a title last watched (table title_choices): the rules without a database. */
import { describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({ app: { getPath: () => '' } }))

import { lastPlayed, stampAfter, type TitleChoice } from '@main/store/titleChoicesRepo'

const row = (itemId: number, updatedAt: number, more: Partial<TitleChoice> = {}): TitleChoice => ({
  kind: 'movie',
  sourceId: 'default',
  itemId,
  subtitle: null,
  audio: null,
  updatedAt,
  subtitleAt: 0,
  audioAt: 0,
  ...more
})

describe('the version last watched', () => {
  it('is the copy with the latest date, the first of two at the same moment', () => {
    expect(lastPlayed([row(1, 10), row(2, 30), row(3, 20)])?.itemId).toBe(2)
    expect(lastPlayed([row(1, 30), row(2, 30)])?.itemId).toBe(1)
    expect(lastPlayed([])).toBeNull()
  })

  it('is dated now, or just after what is held when another clock runs ahead', () => {
    expect(stampAfter([], 100)).toBe(100)
    expect(stampAfter([row(1, 50)], 100)).toBe(100)
    expect(stampAfter([row(1, 100)], 100)).toBe(101)
    expect(stampAfter([row(1, 5, { subtitleAt: 300 })], 100)).toBe(301)
    expect(stampAfter([row(1, 5, { audioAt: 400 })], 100)).toBe(401)
  })
})
