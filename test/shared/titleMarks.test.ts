import { describe, expect, it } from 'vitest'
import { filmOffline, filmProgress, seriesStarted, type WatchProgress } from '@shared/index'

const copies = [
  { sourceId: 'a', id: 10 },
  { sourceId: 'b', id: 10 },
  { sourceId: 'a', id: 11 }
]
const card = { sourceId: 'a', streamId: 10, copies }
const reader =
  (rows: Record<string, Partial<WatchProgress>>) =>
  (id: number, source?: string): WatchProgress | undefined =>
    rows[`${source}/${id}`] as WatchProgress | undefined

describe('the marks of a title several copies share', () => {
  it('shows the progress of the copy watched last, whichever the card is', () => {
    const rows = {
      'b/10': { updatedAt: 5, watched: true },
      'a/11': { updatedAt: 9, watched: false }
    }
    expect(filmProgress(card, reader(rows))).toBe(rows['a/11'])
    expect(filmProgress(card, reader({ 'b/10': rows['b/10'] }))).toBe(rows['b/10'])
    expect(filmProgress(card, reader({}))).toBeUndefined()
  })

  it('reads the card itself when it has one copy', () => {
    const own = { updatedAt: 1 }
    const read = reader({ 'a/10': own, 'b/10': { updatedAt: 2 } })
    expect(filmProgress({ sourceId: 'a', streamId: 10 }, read)).toBe(own)
  })

  it('is offline as soon as one copy is downloaded', () => {
    expect(filmOffline(card, new Set([11]))).toBe(true)
    expect(filmOffline(card, new Set([12]))).toBe(false)
    expect(filmOffline({ streamId: 10 }, new Set([10]))).toBe(true)
    expect(filmOffline({ streamId: 10 }, new Set([11]))).toBe(false)
  })

  it('says a copy of a series was started, by its own episodes only', () => {
    const rows = [
      { kind: 'series', seriesId: 7, sourceId: 'a' },
      { kind: 'movie', seriesId: 8, sourceId: 'a' }
    ] as const
    expect(seriesStarted(rows, { seriesId: 7, sourceId: 'a' })).toBe(true)
    expect(seriesStarted(rows, { seriesId: 7, sourceId: 'b' })).toBe(false)
    expect(seriesStarted(rows, { seriesId: 8, sourceId: 'a' })).toBe(false)
  })
})
