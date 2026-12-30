/** The version of a title last watched (table title_choices): the rules without a database. */
import { describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({ app: { getPath: () => '' } }))

import { stampAfter, type TitleChoice } from '@main/store/titleChoicesRepo'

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
  it('is dated now, or just after what is held when another clock runs ahead', () => {
    expect(stampAfter([], 100)).toBe(100)
    expect(stampAfter([row(1, 50)], 100)).toBe(100)
    expect(stampAfter([row(1, 100)], 100)).toBe(101)
    expect(stampAfter([row(1, 5, { subtitleAt: 300 })], 100)).toBe(301)
    expect(stampAfter([row(1, 5, { audioAt: 400 })], 100)).toBe(401)
  })
})
