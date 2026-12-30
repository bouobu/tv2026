import { describe, expect, it, vi } from 'vitest'
import type { HouseholdStatus } from '@shared/types/household'

vi.mock('../../src/renderer/src/lib/ipc', () => ({
  api: () => ({}),
  describeError: (e: unknown) => String(e),
  unwrap: <T>(r: { data: T }) => r.data
}))

const { notices, remaining, spacedCode } =
  await import('../../src/renderer/src/features/settings/HouseholdCard')

const status = (over: Partial<HouseholdStatus> = {}): HouseholdStatus => ({
  available: true,
  discovery: true,
  member: true,
  away: false,
  unshared: [],
  blocked: [],
  providersDamaged: false,
  withheld: false,
  deviceName: 'Bureau',
  peers: [{ id: 'box', name: 'Box', tv: true, online: false, seenAt: 1 }],
  pairing: null,
  lastSync: null,
  ...over
})

const { mustConfirmRemoval } = await import('../../src/renderer/src/lib/household')

describe('Réglages › Appareils de la maison', () => {
  it('asks before removing a provider only when the household would lose it too', () => {
    expect(mustConfirmRemoval(true, true, false)).toBe(true)
    expect(mustConfirmRemoval(true, true, true), 'the warning’s own button: done').toBe(false)
    expect(mustConfirmRemoval(false, true, false), 'not in a household').toBe(false)
    expect(mustConfirmRemoval(true, false, false), 'a playlist is not shared').toBe(false)
  })

  it('says nothing more when this PC shares everything', () => {
    expect(notices(status())).toEqual([])
  })

  it('tells the person when this PC keeps quiet, and what to do about it', () => {
    const away = notices(status({ away: true }))
    expect(away).toHaveLength(1)
    expect(away[0]?.text).toMatch(/ne reconnaît pas le réseau de la maison/)
    // « Synchroniser maintenant » only finds a device whose app is open.
    expect(away[0]?.text).toMatch(/ouvrez l’application sur un autre appareil/)
    expect(away[0]?.text).toMatch(/« Synchroniser maintenant »/)
    // No device known any more: the network is not the cause, and is not blamed.
    const alone = notices(status({ away: true, peers: [] }))
    expect(alone).toHaveLength(1)
    expect(alone[0]?.text).toMatch(/ne connaît plus aucun appareil/)
    expect(alone[0]?.text).not.toMatch(/réseau/)
  })

  it('tells which providers are not shared, which one blocks, and a damaged file', () => {
    expect(notices(status({ unshared: ['Secours'] }))).toEqual([
      { tone: 'warn', text: expect.stringMatching(/^Ce fournisseur reste .*: Secours\./) }
    ])
    expect(notices(status({ unshared: ['A', 'B'] }))[0]?.text).toMatch(
      /^Ces fournisseurs restent .*: A, B\./
    )
    expect(notices(status({ blocked: ['Salon'] }))).toEqual([
      { tone: 'danger', text: expect.stringMatching(/^L’adresse de Salon .*rien n’est supprimé/) }
    ])
    const damaged = notices(status({ providersDamaged: true }))
    expect(damaged).toEqual([{ tone: 'danger', text: expect.stringMatching(/abîmé/) }])
    expect(damaged[0]?.text).toMatch(/quittez la maison et associez de nouveau/)
    // Providers or settings missing here unexplained: said once, and not on top of the
    // notice that already explains why this PC keeps quiet.
    const withheld = notices(status({ withheld: true }))
    expect(withheld).toEqual([
      { tone: 'danger', text: expect.stringMatching(/ne se retrouvent plus sur cet ordinateur/) }
    ])
    expect(withheld[0]?.text).toMatch(/n’envoie plus aucun changement de fournisseur/)
    expect(withheld[0]?.text).toMatch(/quittez la maison, puis associez de nouveau/)
    // Leaving would not make a password readable: that case has its own way out.
    expect(withheld[0]?.text).toMatch(/retapez-le dans Connexions/)
    // Whatever the cause, what is watched waits with the providers: each notice says so.
    for (const s of [{ providersDamaged: true }, { blocked: ['Salon'] }, { withheld: true }]) {
      const text = notices(status(s))[0]?.text
      expect(text, JSON.stringify(s)).toMatch(/les reprises de lecture et les « Vu » attendent/)
      expect(text, JSON.stringify(s)).toMatch(/rien n’est perdu/)
    }
    expect(notices(status({ unshared: ['Secours'] }))[0]?.text).not.toMatch(/attendent aussi/)
    expect(notices(status({ withheld: true, providersDamaged: true }))).toHaveLength(1)
    expect(notices(status({ withheld: true, blocked: ['Salon'] }))).toHaveLength(1)
    expect(notices(status({ available: false, discovery: false })).map((n) => n.tone)).toEqual([
      'warn',
      'warn'
    ])
  })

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
