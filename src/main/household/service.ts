/**
 * « Appareils de la maison » — the manager as the app runs it: its file in the user data
 * folder, sealed with the OS keychain (`safeStorage`), its non-secret records in SQLite,
 * the home network search, and the events the settings screen listens to.
 */

import { hostname } from 'node:os'
import { join } from 'node:path'
import { app, safeStorage } from 'electron'
import { EventChannels, type EventContract } from '@shared/index'
import { appLog } from '../log/logger'
import { clearAllCatalogCaches } from '../m3u/m3uService'
import * as connectionsStore from '../secrets/connectionsStore'
import * as removals from '../secrets/householdRemovals'
import { progressRepo, syncRecordsRepo } from '../store'
import { ResumeSource, WatchedSource } from './media'
import { BonjourDiscovery } from './discovery'
import { HouseholdManager } from './manager'
import { gathered, paced, type Gathered } from './pace'
import { sharedAccounts, sharedSources, sharedSourcesCleared } from './sharedSources'
import { HouseholdState, SplitRecordStore, type Sealer } from './state'

type Emit = <C extends keyof EventContract>(channel: C, payload: EventContract[C]) => void

const keychain: Sealer = {
  available: () => safeStorage.isEncryptionAvailable(),
  seal: (plain) => safeStorage.encryptString(plain).toString('base64'),
  open: (sealed) => {
    try {
      return safeStorage.decryptString(Buffer.from(sealed, 'base64'))
    } catch {
      return null
    }
  }
}

let manager: HouseholdManager | null = null

/** Built on first use, after the app is ready and the database open. */
export function household(): HouseholdManager {
  if (!manager) throw new Error('Household sync not started')
  return manager
}

export function startHousehold(emit: Emit): void {
  if (manager) return
  const state = new HouseholdState(
    join(app.getPath('userData'), 'household.json'),
    keychain,
    hostname() || 'PC'
  )
  // Until the manager is there nothing was looked at: nothing leaves as removed.
  const withheld = (type: string): boolean => manager?.engine.withheld(type) !== false
  const accounts = sharedAccounts({ withheld })
  // A film or an episode changed by the household: the screens read their lists again.
  // Once per exchange, not once per record: each telling makes them read the whole list.
  shown = gathered(() => emit(EventChannels.PROGRESS_CHANGED, {}), SHOWN_MS)
  const progressShown = (): void => shown?.call()
  progressRepo.onProgressWritten(() => playback.call())
  // A film saved by the player says which provider account it was watched on, in a
  // household or not: a PC that joins later must not tell under its provider of that day
  // what it watched on another one before.
  progressRepo.onProgressAccount((sourceId) => connectionsStore.accountIdentity(sourceId))
  const records = new SplitRecordStore(state.secretRecords, syncRecordsRepo.store)
  // A removal the person makes is dated after the record it removes, even when that record
  // was dated by a device whose clock runs ahead.
  removals.onRemovalDated((type, key) => records.get(type, key)?.updatedAt ?? null)
  manager = new HouseholdManager({
    state,
    records,
    // Kept in step so far: the providers, the TMDB key, the main provider, the resume
    // points and the « Vu » marks of films and episodes.
    sources: [
      ...sharedSources({
        changed: () => emit(EventChannels.CONNECTIONS_CHANGED, {}),
        clearCatalogue: (id) => clearAllCatalogCaches(id),
        withheld
      }),
      // After the providers: a resume point or a « Vu » refers to one of them.
      new ResumeSource(progressRepo.householdMedia, accounts, progressShown),
      new WatchedSource(progressRepo.householdMedia, accounts, progressShown)
    ],
    unshared: () => ({
      ...connectionsStore.unsharedAccounts(),
      damaged: connectionsStore.connectionsDamaged()
    }),
    cleared: sharedSourcesCleared,
    discovery: (events) =>
      new BonjourDiscovery(events, (e) => {
        // The kind of error only: never an address or a name from the network.
        appLog.warn(
          'household',
          `Recherche sur le réseau : ${e instanceof Error ? e.name : 'erreur'}`
        )
      }),
    onChange: (status) => emit(EventChannels.HOUSEHOLD_STATUS, status),
    onMessage: (message) => emit(EventChannels.HOUSEHOLD_NOTICE, { message })
  })
  manager.start()
}

/**
 * Something the household shares was changed on this PC (a connection, the TMDB key): it
 * is sent shortly after. Does nothing before the start or out of a household.
 */
export function householdChanged(): void {
  manager?.requestScan()
  // The card says which providers are not shared: that may have changed too.
  manager?.refresh()
}

/** How often, at most, a film being watched is told to the household. */
const PLAYBACK_MS = 60_000
/** How long the screens wait for the rest of what a device is sending. */
const SHOWN_MS = 250
let shown: Gathered | null = null

/**
 * The player saves its position every few seconds: the household hears of it once a minute
 * at most, and once more after the last save (where the person stopped).
 */
const playback = paced(() => manager?.requestScan(), PLAYBACK_MS)

/** A film or an episode marked, un-marked or taken off the resume list by hand: told now. */
export function householdProgressChanged(): void {
  playback.now()
}

export function stopHousehold(): void {
  progressRepo.onProgressWritten(null)
  progressRepo.onProgressAccount(null)
  removals.onRemovalDated(null)
  playback.cancel()
  shown?.cancel()
  shown = null
  const m = manager
  manager = null
  void m?.stop().catch(() => undefined)
}
