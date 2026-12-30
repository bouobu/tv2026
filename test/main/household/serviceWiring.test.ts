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
let member = false
let leaves = 1
/** The account of a connection, as the list is given it. */
let accountOf: ((sourceId: string) => string | null) | null = null
const takenOff: unknown[][] = []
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
    status(): { member: boolean } {
      return { member }
    }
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
    noteMissingAccounts: (lookup: (sourceId: string) => string | null) => {
      noted.push(lookup('default'))
      // Whatever goes wrong there, the household still starts.
      throw new Error('the connections cannot be read')
    },
    moveAccount: (...args: string[]) => {
      moves.push(args)
      // The history can't be moved: the favourite channels still follow their account.
      throw new Error('the table cannot be written')
    },
    householdMedia: {
      all: () => [],
      get: () => null,
      put: () => undefined,
      remove: () => undefined
    }
  },
  liveRepo: {
    onChannelsWritten: (fn: (() => void) | null) => {
      channelsWritten = fn
    }
  },
  favoritesRepo: {
    onFavouriteWritten: (fn: (() => void) | null) => {
      starred = fn
    },
    onFavouriteAccount: (fn: ((sourceId: string) => string | null) | null) => {
      channelAccount = fn
    }
  },
  householdFavouritesRepo: {
    householdLiveFavourites: { all: () => [] },
    householdMyList: { all: () => [] },
    takeWatchedOff: (...args: unknown[]) => {
      takenOff.push([...args.slice(0, 4), args[5]])
      accountOf = args[4] as typeof accountOf
      return leaves
    },
    noteMissingFavouriteAccounts: (lookup: (sourceId: string) => string | null) => {
      notedChannels.push(lookup('default'))
      throw new Error('the connections cannot be read')
    },
    moveFavouriteAccount: (...args: string[]) => {
      channelMoves.push(args)
      // Nor the favourites: the choices follow all the same.
      throw new Error('the table cannot be written')
    }
  },
  titleChoicesRepo: {
    onChoiceWritten: (fn: (() => void) | null) => {
      chosen = fn
    },
    onChoiceAccount: (fn: ((sourceId: string) => string | null) | null) => {
      choiceAccount = fn
    },
    householdTitleChoices: { all: () => [] },
    noteMissingChoiceAccounts: (lookup: (sourceId: string) => string | null) => {
      notedChoices.push(lookup('default'))
      throw new Error('the connections cannot be read')
    },
    moveChoiceAccount: (...args: string[]) => void choiceMoves.push(args)
  },
  syncRecordsRepo: {
    store: {
      get: (type: string, key: string) =>
        type === SyncTypes.PROGRESS && key === 'waits' ? { pending: true } : { pending: false }
    }
  }
}))
/** What the start noted of the rows that said no account: one lookup's answer per call. */
const noted: (string | null)[] = []
/** The histories moved to an account's new identity. */
const moves: string[][] = []
/** The same two, for the favourite channels. */
const notedChannels: (string | null)[] = []
const channelMoves: string[][] = []
/** And for the version of each title last watched. */
const notedChoices: (string | null)[] = []
const choiceMoves: string[][] = []
let chosen: (() => void) | null = null
let choiceAccount: ((sourceId: string) => string | null) | null = null
let starred: (() => void) | null = null
let channelsWritten: (() => void) | null = null
let channelAccount: ((sourceId: string) => string | null) | null = null

let dated: unknown = null
vi.mock('@main/secrets/householdRemovals', async (original) => ({
  ...(await original<typeof import('@main/secrets/householdRemovals')>()),
  onRemovalDated: (fn: unknown) => {
    dated = fn
  }
}))

const { householdTitleWatched, startHousehold, stopHousehold, householdProgressChanged } =
  await import('@main/household/service')
const { sharedSourcesCleared } = await import('@main/household/sharedSources')
const connections = await import('@main/secrets/connectionsStore')
const { identityOf } = await import('@main/household/accounts')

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
        SyncTypes.WATCHED,
        SyncTypes.LIVE_FAVORITE,
        SyncTypes.MY_LIST,
        SyncTypes.TITLE_CHOICE
      ])

      // Before the first look nothing is known of the providers: nothing is concluded
      // about what was watched on them. Nor later, whenever the providers are kept back.
      expect(early).toBe('nothing concluded')
      for (const media of options.sources.slice(2)) {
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

      // What was watched before rows said their account is noted at the start, from the
      // connections, in a household or not (no manager was asked anything).
      expect(noted).toEqual([null])

      // A row is not marked as told while a record from elsewhere waits for its key.
      const waiting = (options.sources[2] as unknown as { waiting(key: string): boolean }).waiting
      expect(waiting('waits')).toBe(true)
      expect(waiting('held')).toBe(false)

      // An account corrected in place out of a household: its history follows.
      const home = { baseUrl: 'http://one.example', username: 'alice', password: 'pw' }
      connections.syncMasterXtreamFromLegacy(home)
      expect(moves).toEqual([])
      connections.syncMasterXtreamFromLegacy({ ...home, baseUrl: 'http://two.example' })
      expect(moves).toEqual([
        [
          'default',
          identityOf('http://one.example', 'alice'),
          identityOf('http://two.example', 'alice')
        ]
      ])

      expect(channelMoves, 'and its favourite channels').toEqual(moves)
      expect(choiceMoves, 'and the versions last watched').toEqual(moves)

      // The favourite channels: one starred here is told at once, says its account, and
      // those starred before rows said one are noted at the start.
      expect(notedChannels).toEqual([null])
      expect(channelAccount!('no-such-connection')).toBeNull()
      const scans = requestScan.mock.calls.length
      starred!()
      expect(requestScan).toHaveBeenCalledTimes(scans + 1)
      // The same for a film started here.
      expect(notedChoices).toEqual([null])
      expect(choiceAccount!('no-such-connection')).toBeNull()
      chosen!()
      expect(requestScan).toHaveBeenCalledTimes(scans + 2)
      // What the household changes in them is shown: the screens are told, once.
      const channels = options.sources[4] as unknown as { changed(): void }
      const myList = options.sources[5] as unknown as { changed(): void }
      channels.changed()
      channels.changed()
      myList.changed()
      vi.advanceTimersByTime(1000)
      expect(emitted.filter((c) => c === EventChannels.FAVORITES_CHANGED)).toHaveLength(1)
      // And when only « Ma liste » changed.
      myList.changed()
      vi.advanceTimersByTime(1000)
      expect(emitted.filter((c) => c === EventChannels.FAVORITES_CHANGED)).toHaveLength(2)

      // A title watched here leaves « Ma liste », in a household only: told, and shown.
      const looks = requestScan.mock.calls.length
      householdTitleWatched('movie', 'default', 7, 5)
      expect(takenOff).toEqual([])
      member = true
      householdTitleWatched('movie', 'default', 7, 5, 12)
      expect(takenOff).toEqual([['movie', 'default', 7, 5, 12]])
      expect(accountOf!('default'), 'the account it has now').toBe(
        connections.accountIdentity('default')
      )
      expect(accountOf!('default')).not.toBeNull()
      expect(accountOf!('no-such-connection')).toBeNull()
      expect(requestScan).toHaveBeenCalledTimes(looks + 1)
      // Not in the list: nothing to tell.
      leaves = 0
      householdTitleWatched('movie', 'default', 8, 5)
      expect(requestScan).toHaveBeenCalledTimes(looks + 1)
      vi.advanceTimersByTime(1000)
      expect(emitted.filter((c) => c === EventChannels.FAVORITES_CHANGED)).toHaveLength(3)

      expect(channelsWritten).not.toBeNull()
      stopHousehold()
      expect(channelsWritten).toBeNull()
      expect(starred).toBeNull()
      expect(channelAccount).toBeNull()
      expect(chosen).toBeNull()
      expect(choiceAccount).toBeNull()
      connections.syncMasterXtreamFromLegacy(home)
      expect(moves, 'no longer once stopped').toHaveLength(1)
      expect(written).toBeNull()
      expect(account).toBeNull()
      expect(dated).toBeNull()
    } finally {
      vi.useRealTimers()
    }
  })
})
