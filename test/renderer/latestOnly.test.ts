import { describe, expect, it } from 'vitest'
import { latestOnly } from '../../src/renderer/src/lib/latestOnly'

describe('the page a card opens when the answer comes', () => {
  it('is that of the last card clicked, whichever answer comes first', () => {
    const opening = latestOnly()
    const first = opening.ask()
    const second = opening.ask()
    expect(first()).toBe(false)
    expect(second()).toBe(true)
  })

  it('does not open once the person has gone elsewhere, and the next one does', () => {
    const opening = latestOnly()
    const asked = opening.ask()
    expect(asked()).toBe(true)
    opening.drop()
    expect(asked()).toBe(false)
    expect(opening.ask()()).toBe(true)
  })
})
