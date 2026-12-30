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
import { syncRecordsRepo } from '../store'
import { ProviderSource, SettingSource } from './accounts'
import { BonjourDiscovery } from './discovery'
import { HouseholdManager } from './manager'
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
  manager = new HouseholdManager({
    state,
    records: new SplitRecordStore(state.secretRecords, syncRecordsRepo.store),
    // Kept in step so far: the providers, the TMDB key and the main provider.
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
      })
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

export function stopHousehold(): void {
  const m = manager
  manager = null
  void m?.stop().catch(() => undefined)
}
