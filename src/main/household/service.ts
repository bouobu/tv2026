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
import * as tmdbKey from '../secrets/tmdbKey'
import { progressRepo, syncRecordsRepo } from '../store'
import { ProviderSource, SettingSource } from './accounts'
import { ResumeSource, WatchedSource } from './media'
import { BonjourDiscovery } from './discovery'
import { HouseholdManager } from './manager'
import { gathered, paced, type Gathered } from './pace'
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
  const accounts = { identities: () => connectionsStore.householdIdentities() }
  // A film or an episode changed by the household: the screens read their lists again.
  // Once per exchange, not once per record: each telling makes them read the whole list.
  shown = gathered(() => emit(EventChannels.PROGRESS_CHANGED, {}), SHOWN_MS)
  const progressShown = (): void => shown?.call()
  progressRepo.onProgressWritten(() => playback.call())
  manager = new HouseholdManager({
    state,
    records: new SplitRecordStore(state.secretRecords, syncRecordsRepo.store),
    // Kept in step so far: the providers, the TMDB key, the main provider, the resume
    // points and the « Vu » marks of films and episodes.
    sources: [
      new ProviderSource({
        list: () => connectionsStore.listHouseholdAccounts(),
        save: (identity, account) => {
          const saved = connectionsStore.saveHouseholdAccount(identity, account)
          if (saved) emit(EventChannels.CONNECTIONS_CHANGED, {})
          return saved !== null
        },
        remove: (identity) => {
          const ids = connectionsStore.removeHouseholdAccount(identity)
          // As when the person deletes a connection: its catalogue goes with it.
          for (const id of ids) {
            try {
              clearAllCatalogCaches(id)
            } catch {
              // The account is gone all the same; a stale catalogue is cleared at the next import.
            }
          }
          if (ids.length > 0) emit(EventChannels.CONNECTIONS_CHANGED, {})
        }
      }),
      new SettingSource({
        tmdbKey: () => tmdbKey.getTmdbKeyForHousehold(),
        setTmdbKey: (key) => {
          if (key === null) tmdbKey.clearTmdbKey()
          else if (!tmdbKey.isEncryptionAvailable()) return false
          else if (tmdbKey.getTmdbKey() !== key) tmdbKey.setTmdbKey(key)
          emit(EventChannels.CONNECTIONS_CHANGED, {})
          return true
        },
        main: () => connectionsStore.chosenMainIdentity(),
        setMain: (identity) => {
          const done = connectionsStore.setChosenMain(identity)
          if (done) emit(EventChannels.CONNECTIONS_CHANGED, {})
          return done
        }
      }),
      // After the providers: a resume point or a « Vu » refers to one of them.
      new ResumeSource(progressRepo.householdMedia, accounts, progressShown),
      new WatchedSource(progressRepo.householdMedia, accounts, progressShown)
    ],
    unshared: () => ({
      ...connectionsStore.unsharedAccounts(),
      damaged: connectionsStore.connectionsDamaged()
    }),
    cleared: () => connectionsStore.forgetDamagedConnections(),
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
  playback.cancel()
  shown?.cancel()
  shown = null
  const m = manager
  manager = null
  void m?.stop().catch(() => undefined)
}
