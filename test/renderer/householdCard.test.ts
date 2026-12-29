import { describe, expect, it, vi } from 'vitest'

vi.mock('../../src/renderer/src/lib/ipc', () => ({
  api: () => ({}),
  describeError: (e: unknown) => String(e),
  unwrap: <T>(r: { data: T }) => r.data
}))

const { remaining, spacedCode } =
  await import('../../src/renderer/src/features/settings/HouseholdCard')

describe('Réglages › Appareils de la maison', () => {
  it('shows the code in two groups of three', () => {
    expect(spacedCode('012345')).toBe('012 345')
    expect(spacedCode('12')).toBe('12')
  })

  it('counts down what is left of the code', () => {
    expect(remaining(300_000, 0)).toBe('5 min 00 s')
    expect(remaining(300_000, 239_100)).toBe('1 min 01 s')
    expect(remaining(300_000, 299_999)).toBe('0 min 01 s')
    expect(remaining(300_000, 400_000)).toBe('0 min 00 s')
  })
})
