/** Which copy of a title a card opens, and when an answer comes too late. */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { err, ok, type Result, type TitleVersions } from '@shared/index'
import { latestOnly } from '../../src/renderer/src/lib/latestOnly'
import { titleOpening } from '../../src/renderer/src/lib/titleOpening'

interface Copy {
  sourceId: string
  id: number
  versionCount?: number
}
type Answer = Result<TitleVersions<Copy>>
const card: Copy = { sourceId: 'a', id: 1, versionCount: 2 }
const other: Copy = { sourceId: 'b', id: 2 }
const watched = ok({ versions: [card, other], watched: { sourceId: 'b', id: 2 } })

function page(answers: (Answer | Promise<Answer>)[]) {
  const shown: Copy[] = []
  let asked = 0
  const turn = latestOnly()
  const open = titleOpening<Copy>(
    turn,
    async () => answers[asked++]!,
    (c) => c.id,
    (c) => shown.push(c)
  )
  return { shown, turn, open, asked: () => asked }
}

describe('opening a title from its card', () => {
  it('opens the version watched last', async () => {
    const p = page([watched])
    await p.open(card)
    expect(p.shown).toEqual([other])
  })

  it('opens the card’s copy at once when the title has one', async () => {
    const p = page([])
    const one = { ...card, versionCount: 1 }
    await p.open(one)
    expect(p.shown).toEqual([one])
    expect(p.asked()).toBe(0)
  })

  it('opens the card’s copy when none was watched, or when the versions can’t be read', async () => {
    const p = page([
      ok({ versions: [card, other], watched: null }),
      err('UNKNOWN', 'x') as Answer,
      Promise.reject(new Error('gone'))
    ])
    for (let i = 0; i < 3; i++) await p.open(card)
    expect(p.shown).toEqual([card, card, card])
  })

  it('opens nothing once the person has gone elsewhere, and only the last card clicked', async () => {
    let answer: (a: Answer) => void = () => undefined
    const late = new Promise<Answer>((resolve) => (answer = resolve))
    const p = page([late, watched])
    const first = p.open(card)
    p.turn.drop()
    answer(watched)
    await first
    expect(p.shown).toEqual([])
    let slow: (a: Answer) => void = () => undefined
    const q = page([new Promise<Answer>((resolve) => (slow = resolve)), watched])
    const one = q.open(card)
    await q.open({ ...card, id: 9 })
    slow(ok({ versions: [card], watched: null }))
    await one
    expect(q.shown).toEqual([other])
  })
})

/** The screens are not rendered by any test here: this reads which handler each one gets. */
describe('opening a favourite', () => {
  const src = (f: string): string =>
    readFileSync(join(__dirname, '../../src/renderer/src', f), 'utf8')

  it('opens the copy that was starred, not the version watched last', () => {
    expect(src('features/catalog/CatalogScreen.tsx')).toContain(
      'onActivate={(f) => onSelectFavorite(favToVodStream(f))}'
    )
    expect(src('features/series/SeriesScreen.tsx')).toContain(
      'onActivate={(f) => onSelectFavorite(favToSeries(f))}'
    )
    const app = src('App.tsx')
    expect(app).toMatch(/onSelectMovie=\{openMovie\}\s+onSelectFavorite=\{setSelected\}/)
    expect(app).toMatch(/onSelectSeries=\{openSeries\}\s+onSelectFavorite=\{setSelectedSeries\}/)
  })

  it('drops an opening under way when the screen, the page, the search or the video changes', () => {
    expect(src('App.tsx')).toMatch(
      /opening\.drop\(\),\s+\[opening, route, selected, selectedSeries, globalQuery, playRequest\]/
    )
  })
})
