/**
 * « Appareils de la maison » — the providers and the shared settings of this PC, joined to
 * where they are kept (the connections file, the TMDB key file) and to the notes of what
 * the person removed (`secrets/householdRemovals.ts`).
 *
 * Apart from `service.ts` so that it runs in the tests on the real files.
 */

import * as connectionsStore from '../secrets/connectionsStore'
import * as removals from '../secrets/householdRemovals'
import * as tmdbKey from '../secrets/tmdbKey'
import { ProviderSource, SettingSource, type RemovalNotes } from './accounts'
import type { MediaAccounts } from './media'
import { SyncTypes } from './records'

export interface SharedSourcesHost {
  /** A connection or a shared setting was changed by the household: the screens are told. */
  changed(): void
  /** The account of a connection was received, or received again. */
  received(connectionId: string): void
  /** The catalogue of a connection the household removed goes with it. */
  clearCatalogue(connectionId: string): void
  /** True when the last look said nothing of this kind (`SyncEngine.withheld`). */
  withheld(type: string): boolean
}

/** Only what a gesture of the app noted as removed leaves as removed. */
function noted(type: string): RemovalNotes {
  return {
    removed: (key, since) => removals.wasRemoved(type, key, since),
    present: (keys) => removals.forgetRemoved(type, keys)
  }
}

/** The providers first: the main provider is one of them. */
export function sharedSources(host: SharedSourcesHost): [ProviderSource, SettingSource] {
  const settingNotes = noted(SyncTypes.SETTING)
  return [
    new ProviderSource(
      {
        list: () => connectionsStore.listHouseholdAccounts(),
        save: (identity, account) => {
          const saved = connectionsStore.saveHouseholdAccount(identity, account)
          if (saved) {
            // Here again, by the household: a removal noted earlier has done its work, now
            // and not at the next look (it could be lost again before that).
            removals.forgetRemoved(SyncTypes.PROVIDER, [identity])
            host.received(saved.id)
            host.changed()
          }
          return saved !== null
        },
        remove: (identity) => {
          const ids = connectionsStore.removeHouseholdAccount(identity)
          // As when the person deletes a connection: its catalogue goes with it.
          for (const id of ids) {
            try {
              host.clearCatalogue(id)
            } catch {
              // The account is gone all the same; a stale catalogue is cleared at the next import.
            }
          }
          if (ids.length > 0) host.changed()
        }
      },
      noted(SyncTypes.PROVIDER)
    ),
    new SettingSource(
      {
        tmdbKey: () => tmdbKey.getTmdbKeyForHousehold(),
        setTmdbKey: (key) => {
          if (key === null) tmdbKey.clearTmdbKey()
          else if (!tmdbKey.isEncryptionAvailable()) return false
          else if (tmdbKey.getTmdbKey() !== key) tmdbKey.setTmdbKey(key)
          // Whatever the household decided, no note of a removal is owed for it: a removal
          // received is already the household's, and a key received is here again.
          removals.forgetRemoved(SyncTypes.SETTING, ['tmdbKey'])
          host.changed()
          return true
        },
        main: () => connectionsStore.chosenMainIdentity(),
        setMain: (identity) => {
          const done = connectionsStore.setChosenMain(identity)
          if (done) host.changed()
          return done
        }
      },
      {
        ...settingNotes,
        // The main provider is read from the connections: its choice is gone for good when
        // they are all accounted for (the providers were just looked at), and not when
        // some of them are missing unexplained.
        removed: (key, since) =>
          key === 'main' ? !host.withheld(SyncTypes.PROVIDER) : settingNotes.removed(key, since)
      }
    )
  ]
}

/**
 * The accounts, for what refers to a provider (resume points, « Vu », favourite channels).
 * While nothing is said of the providers (they can't be read, or some are missing here
 * unexplained), nothing is concluded about what refers to them either: rows left out for
 * want of their account would be told to every device as removed. What is received
 * meanwhile waits.
 */
export function sharedAccounts(host: Pick<SharedSourcesHost, 'withheld'>): MediaAccounts {
  return {
    identities: () => {
      if (host.withheld(SyncTypes.PROVIDER)) {
        throw new Error('The providers are not accounted for')
      }
      return connectionsStore.householdIdentities()
    }
  }
}

/**
 * The household's records were just cleared here (on leaving, or before entering one): the
 * next household is told this PC's state from scratch.
 */
export function sharedSourcesCleared(): void {
  removals.forgetAllRemoved()
  try {
    // Not carried into the next household: a PC that joins takes its main provider.
    connectionsStore.forgetChosenMain()
  } finally {
    connectionsStore.forgetDamagedConnections()
  }
}
