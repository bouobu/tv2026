/** What the positions a phone or a TV reports say of a playback, for « Ma liste ». */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { StartedTitles } from '@main/household/startedTitles'

const minute = 60_000

describe('a playback only its positions tell', () => {
  it('is watched thirty seconds in, and began at its first report', () => {
    const t = new StartedTitles()
    expect(t.report('movie', 'a', 7, 6, 1000)).toBeNull()
    expect(t.report('movie', 'a', 7, 29, 2000)).toBeNull()
    expect(t.report('movie', 'a', 7, 30, 3000)).toBe(1000)
    expect(t.report('movie', 'a', 7, 45, 9 * minute)).toBe(1000)
    // The same number of another provider, or an episode, is another title.
    expect(t.report('movie', 'b', 7, 45, 9 * minute)).toBeNull()
    expect(t.report('series', 'a', 7, 45, 9 * minute)).toBeNull()
  })

  it('is not watched when it is opened at its resume point and closed', () => {
    const t = new StartedTitles()
    expect(t.report('movie', 'a', 7, 1200, 1000)).toBeNull()
    expect(t.report('movie', 'a', 7, 1203, 4000)).toBeNull()
    expect(t.report('movie', 'a', 7, 1210, 11_000)).toBe(1000)
  })

  it('is watched when it is put back to the beginning and played', () => {
    const t = new StartedTitles()
    expect(t.report('movie', 'a', 7, 1200, 1000)).toBeNull()
    expect(t.report('movie', 'a', 7, 6, 4000)).toBeNull()
    expect(t.report('movie', 'a', 7, 31, 29_000)).toBe(1000)
  })

  it('is the same one after a pause, for hours, when it goes on from where it was', () => {
    const t = new StartedTitles()
    t.report('movie', 'a', 7, 1200, 0)
    expect(t.report('movie', 'a', 7, 1260, minute)).toBe(0)
    // Paused an hour; a player may take it up a little before.
    expect(t.report('movie', 'a', 7, 1250, 61 * minute)).toBe(0)
    expect(t.report('movie', 'a', 7, 1265, 62 * minute)).toBe(0)
    // The pause is measured from where it was left, not from where it began.
    t.report('movie', 'b', 7, 0, 0)
    t.report('movie', 'b', 7, 3600, 9 * minute)
    expect(t.report('movie', 'b', 7, 3600, 60 * minute)).toBe(0)
    // The next day.
    expect(t.report('movie', 'a', 7, 1265, 24 * 60 * minute)).toBeNull()
  })

  it('is another one after ten minutes, from another place', () => {
    const t = new StartedTitles()
    t.report('movie', 'a', 7, 1200, 0)
    expect(t.report('movie', 'a', 7, 1260, minute)).toBe(0)
    expect(t.report('movie', 'a', 7, 6, 12 * minute)).toBeNull()
    expect(t.report('movie', 'a', 7, 40, 13 * minute)).toBe(12 * minute)
  })

  it('is one playback from its first report to its last, however long', () => {
    const t = new StartedTitles()
    for (let i = 0; i <= 100; i++) t.report('movie', 'a', 7, i * 300, i * 5 * minute)
    expect(t.report('movie', 'a', 7, 30_010, 501 * minute)).toBe(0)
  })
})

describe('the app', () => {
  it('has the PC’s player, the phones and the TVs say what they watched', () => {
    // These two files can't be run by the tests: only that the rule is given to each.
    const source = (f: string): string => readFileSync(join(process.cwd(), 'src/main', f), 'utf8')
    expect(source('index.ts')).toContain(
      'createProgressSink(rawEmit, undefined, householdTitleWatched)'
    )
    expect(source('remoteServer/wire.ts')).toContain('titleWatched: householdTitleWatched')
  })
})
