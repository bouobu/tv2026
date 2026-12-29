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
import { syncRecordsRepo } from '../store'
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
    // What is kept in step comes with the next changes; until then a PC can join, see the
    // household's devices and leave.
    sources: [],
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

export function stopHousehold(): void {
  const m = manager
  manager = null
  void m?.stop().catch(() => undefined)
}
