import { describe, expect, it } from 'vitest'
import { copyToOpen, versionText, versionTexts } from '@shared/displayName'

describe('what the « Version » picker says of a copy', () => {
  it('gives its label and file type, and its source when the copies come from several', () => {
    const copy = { versionLabel: 'FR · 4K', containerExtension: 'mkv' }
    expect(versionText(0, copy)).toBe('FR · 4K · MKV')
    expect(versionText(0, copy, 'Salon')).toBe('FR · 4K · MKV — Salon')
  })

  it('numbers a copy nothing tells apart', () => {
    expect(versionText(1, { versionLabel: '', containerExtension: ' ' })).toBe('Version 2')
    expect(versionText(2, {})).toBe('Version 3')
  })

  it('never gives two copies the same text', () => {
    const copy = (sourceId: string, containerExtension = 'mkv') => ({
      sourceId,
      versionLabel: 'FR · 4K',
      containerExtension
    })
    const copies = [copy('a'), copy('a'), copy('a', 'mp4'), copy('b'), copy('a')]
    expect(versionTexts(copies, (c) => c.sourceId)).toEqual([
      'FR · 4K · MKV — a',
      'FR · 4K · MKV — a (2)',
      'FR · 4K · MP4 — a',
      'FR · 4K · MKV — b',
      'FR · 4K · MKV — a (3)'
    ])
  })
})

describe('the copy a card opens on', () => {
  const card = { sourceId: 'a', id: 1 }
  const other = { sourceId: 'b', id: 1 }
  const id = (c: { id: number }): number => c.id

  it('opens on the one watched last, told apart by its source too', () => {
    const watched = { sourceId: 'b', id: 1 }
    expect(copyToOpen(card, { versions: [card, other], toOpen: watched }, id)).toBe(other)
  })

  it('opens on the card’s own when none was watched, is offered, or can be known', () => {
    expect(copyToOpen(card, { versions: [card, other], toOpen: null }, id)).toBe(card)
    const gone = { sourceId: 'c', id: 1 }
    expect(copyToOpen(card, { versions: [card, other], toOpen: gone }, id)).toBe(card)
    expect(copyToOpen(card, null, id)).toBe(card)
  })
})
