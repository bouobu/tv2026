import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { gathered, paced } from '@main/household/pace'

describe('how often the household sync tells things', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(1_000_000)
  })
  afterEach(() => vi.useRealTimers())

  it('tells the screens once for the hundreds of records of one exchange', () => {
    let told = 0
    const g = gathered(() => told++, 250)
    for (let i = 0; i < 300; i++) g.call()
    expect(told).toBe(0)
    vi.advanceTimersByTime(250)
    expect(told).toBe(1)
    vi.advanceTimersByTime(10_000)
    expect(told, 'nothing more without a change').toBe(1)
    // A later exchange is told too.
    g.call()
    vi.advanceTimersByTime(250)
    expect(told).toBe(2)
  })

  it('tells nothing once cancelled', () => {
    let told = 0
    const g = gathered(() => told++, 250)
    g.call()
    g.cancel()
    vi.advanceTimersByTime(1_000)
    expect(told).toBe(0)
  })

  it('tells the household of a film being watched at once, then once a minute, then where it stopped', () => {
    let told = 0
    const p = paced(() => told++, 60_000)
    // The player saves every five seconds for three minutes.
    for (let s = 0; s <= 180; s += 5) {
      p.call()
      vi.advanceTimersByTime(5_000)
    }
    // At 0 s, 60 s, 120 s and 180 s.
    expect(told).toBe(4)
    // The last save, at 185 s, came after the last telling (180 s): told at 240 s.
    p.call()
    vi.advanceTimersByTime(54_999)
    expect(told).toBe(4)
    vi.advanceTimersByTime(1)
    expect(told).toBe(5)
    vi.advanceTimersByTime(600_000)
    expect(told, 'nothing more once the player is silent').toBe(5)
  })

  it('tells a gesture at once, and does not tell it a second time', () => {
    let told = 0
    const p = paced(() => told++, 60_000)
    p.call()
    vi.advanceTimersByTime(0)
    expect(told).toBe(1)
    p.call()
    p.now()
    expect(told).toBe(2)
    vi.advanceTimersByTime(120_000)
    expect(told, 'what was waiting went with the gesture').toBe(2)
    p.call()
    p.cancel()
    vi.advanceTimersByTime(120_000)
    expect(told).toBe(2)
  })

  it('never waits longer than its pace when the clock is set back', () => {
    let told = 0
    let clock = 10_000_000
    const p = paced(() => told++, 60_000, () => clock)
    p.now()
    // The PC's clock goes back two hours.
    clock -= 7_200_000
    p.call()
    vi.advanceTimersByTime(60_000)
    expect(told).toBe(2)
  })
})
