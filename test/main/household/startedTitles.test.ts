/** When a playback reported by a phone or a TV began, for « Ma liste ». */
import { describe, expect, it } from 'vitest'
import { StartedTitles } from '@main/household/startedTitles'

describe('the start of a playback only its positions tell', () => {
  it('is its first report, for that title, until ten minutes without one', () => {
    const t = new StartedTitles()
    const minute = 60_000
    expect(t.began('movie', 'a', 7, 0)).toBe(0)
    expect(t.began('movie', 'a', 7, 9 * minute)).toBe(0)
    expect(t.began('movie', 'a', 7, 18 * minute)).toBe(0)
    // The same number of another provider, or a series, is another title.
    expect(t.began('movie', 'b', 7, 18 * minute)).toBe(18 * minute)
    expect(t.began('series', 'a', 7, 18 * minute)).toBe(18 * minute)
    expect(t.began('movie', 'a', 7, 29 * minute)).toBe(29 * minute)
  })
})
