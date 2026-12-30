/**
 * What the app hands the household manager when it starts: which things are kept in step
 * and in which order, and that a film being watched is told. Nothing else holds these
 * lines: with a source left out, a whole piece is silently off.
 */

import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it, vi } from 'vitest'
import { EventChannels } from '@shared/index'
import { SyncTypes } from '@main/household/records'

const dir = mkdtempSync(join(tmpdir(), 'tv2026-household-service-'))

interface Options {
  sources: { type: string; snapshot(): unknown }[]
  cleared: () => void
}
const made: { options: Options; requestScan: ReturnType<typeof vi.fn> }[] = []
/** The kinds the engine's last look said nothing of. */
const silent = new Set<string>()
/** What reading the films gave while the manager was being built. */
let early: 'read' | 'nothing concluded' | null = null
const reads = (source: { snapshot(): unknown }): 'read' | 'nothing concluded' => {
  try {
    source.snapshot()
    return 'read'
  } catch {
    return 'nothing concluded'
  }
}
let written: (() => void) | null = null
let account: ((sourceId: string) => string | null) | null = null

vi.mock('electron', () => ({
  app: { getPath: () => dir, getAppPath: () => dir, isPackaged: true },
  safeStorage: {
    isEncryptionAvailable: () => true,
    encryptString: (s: string) => Buffer.from(`ENC:${s}`, 'utf-8'),
    decryptString: (b: Buffer) => b.toString('utf-8').slice(4)
  }
}))
vi.mock('@main/household/manager', () => ({
  HouseholdManager: class {
    readonly requestScan = vi.fn()
    readonly engine = { withheld: (type: string) => silent.has(type) }
    constructor(readonly options: Options) {
      made.push({ options, requestScan: this.requestScan })
      early = reads(options.sources[2]!)
    }
    start(): void {}
    refresh(): void {}
    async stop(): Promise<void> {}
  }
}))
vi.mock('@main/household/discovery', () => ({ BonjourDiscovery: class {} }))
vi.mock('@main/store', async (original) => ({
  ...(await original<typeof import('@main/store')>()),
  progressRepo: {
    onProgressWritten: (fn: (() => void) | null) => {
      written = fn
    },
    onProgressAccount: (fn: ((sourceId: string) => string | null) | null) => {
      account = fn
    },
    householdMedia: {
      all: () => [],
      get: () => null,
      put: () => undefined,
      remove: () => undefined
    }
  },
  syncRecordsRepo: { store: {} }
}))

let dated: unknown = null
vi.mock('@main/secrets/householdRemovals', async (original) => ({
  ...(await original<typeof import('@main/secrets/householdRemovals')>()),
  onRemovalDated: (fn: unknown) => {
    dated = fn
  }
}))

const { startHousehold, stopHousehold, householdProgressChanged } =
  await import('@main/household/service')
const { sharedSourcesCleared } = await import('@main/household/sharedSources')

afterAll(() => {
  stopHousehold()
  rmSync(dir, { recursive: true, force: true })
})

describe('the household as the app starts it', () => {
  it('keeps in step the providers, the settings, then what was watched on them, and hears the player', () => {
    vi.useFakeTimers()
    try {
      const emitted: string[] = []
      startHousehold((channel) => void emitted.push(channel))
      expect(made).toHaveLength(1)
      const { options, requestScan } = made[0]!
      // In this order: a resume point or a « Vu » refers to a provider.
      expect(options.sources.map((s) => s.type)).toEqual([
        SyncTypes.PROVIDER,
        SyncTypes.SETTING,
        SyncTypes.PROGRESS,
        SyncTypes.WATCHED
      ])

      // Before the first look nothing is known of the providers: nothing is concluded
      // about what was watched on them. Nor later, whenever the providers are kept back.
      expect(early).toBe('nothing concluded')
      for (const media of [options.sources[2]!, options.sources[3]!]) {
        expect(reads(media)).toBe('read')
        silent.add(SyncTypes.PROVIDER)
        expect(reads(media), media.type).toBe('nothing concluded')
        silent.clear()
      }
      // On leaving or entering a household: the notes, the chosen main provider and the
      // damaged mark all go, not one of them.
      expect(options.cleared).toBe(sharedSourcesCleared)
      // A removal is dated after the record it removes.
      expect(dated).not.toBeNull()

      // The player saved a position: the household looks at it.
      expect(written).not.toBeNull()
      written!()
      vi.advanceTimersByTime(1)
      expect(requestScan).toHaveBeenCalledTimes(1)
      // A gesture on a screen leaves at once, even just after.
      householdProgressChanged()
      expect(requestScan).toHaveBeenCalledTimes(2)

      // What the household changes in a film is shown: the screens are told, once.
      const resume = options.sources[2] as unknown as { changed(): void }
      resume.changed()
      resume.changed()
      vi.advanceTimersByTime(1000)
      expect(emitted.filter((c) => c === EventChannels.PROGRESS_CHANGED)).toHaveLength(1)

      // A film saved by the player learns its provider account from the connections: none
      // for a connection that has no account.
      expect(account).not.toBeNull()
      expect(account!('default')).toBeNull()

      stopHousehold()
      expect(written).toBeNull()
      expect(account).toBeNull()
      expect(dated).toBeNull()
    } finally {
      vi.useRealTimers()
    }
  })
})
