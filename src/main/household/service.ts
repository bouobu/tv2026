/**
 * « Appareils de la maison » — the manager as the app runs it: its file in the user data
 * folder, sealed with the OS keychain (`safeStorage`), its non-secret records in SQLite,
 * the home network search, and the events the settings screen listens to.
 */

import { hostname } from 'node:os'
import { join } from 'node:path'
import { app, safeStorage } from 'electron'
import { EventChannels, type CatalogueLoad, type EventContract } from '@shared/index'
import { appLog } from '../log/logger'
import { connectionLockPool } from '../lock/ConnectionLock'
import { clearAllCatalogCaches } from '../m3u/m3uService'
import * as connectionsStore from '../secrets/connectionsStore'
import * as removals from '../secrets/householdRemovals'
import {
  catalogRepo,
  favoritesRepo,
  householdFavouritesRepo,
  liveRepo,
  progressRepo,
  seriesRepo,
  syncRecordsRepo,
  titleChoicesRepo,
  versionsRepo
} from '../store'
import { getDb } from '../store/db'
import { refreshCatalog } from '../xtream/catalogService'
import { toErrorCode, XtreamError } from '../xtream/errors'
import { refreshLive } from '../xtream/liveService'
import { refreshSeries } from '../xtream/seriesService'
import { LiveFavSource } from './liveFavourites'
import { MyListSource } from './myList'
import { TitleChoiceSource } from './titleChoices'
import { ResumeSource, WatchedSource } from './media'
import { BonjourDiscovery } from './discovery'
import { FirstCatalogues, whenNothingPlays, type CataloguePart } from './firstCatalogue'
import { HouseholdManager } from './manager'
import { gathered, paced, type Gathered } from './pace'
import { SyncTypes } from './records'
import type { TitleWatched } from './startedTitles'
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
let catalogues: FirstCatalogues | null = null

/** What there is to say of the first catalogue of a connection received from the household. */
export function firstCatalogueState(connectionId: string): CatalogueLoad | undefined {
  return catalogues?.state(connectionId)
}

function missingParts(id: string): CataloguePart[] {
  const parts: CataloguePart[] = []
  if (catalogRepo.catalogCounts([id]).streams === 0) parts.push('films')
  if (seriesRepo.seriesCounts([id]).series === 0) parts.push('series')
  if (liveRepo.liveCounts([id]).channels === 0) parts.push('live')
  return parts
}

function firstCatalogues(emit: Emit): FirstCatalogues {
  return new FirstCatalogues({
    // Out of a household nothing is fetched without being asked for.
    owed: () =>
      manager?.status().member
        ? connectionsStore.connectionsOwedCatalogue((id) => missingParts(id).length === 3)
        : [],
    loaded: (id) => connectionsStore.catalogueFetched(id),
    missing: missingParts,
    load: (part, id) =>
      part === 'films'
        ? versionsRepo.groupingLater(() => refreshCatalog(true, id))
        : part === 'series'
          ? versionsRepo.groupingLater(() => refreshSeries(true, id))
          : refreshLive(true, id),
    ungrouped: () => {
      try {
        // Asked for already, « Tout mettre à jour » under way: nothing more to say or to do.
        return !versionsRepo.groupingAsked() && versionsRepo.ungrouped(getDb()).length > 0
      } catch {
        return false
      }
    },
    group: async () => {
      // « Tout mettre à jour » under way groups everything at its end, minutes from now.
      const later = versionsRepo.updateUnderWay()
      const done = versionsRepo.groupPending(getDb)
      if (!later) await done
    },
    problem: (e) => ({
      code: e instanceof XtreamError ? toErrorCode(e.kind) : 'UNKNOWN',
      message: e instanceof XtreamError ? e.message : ''
    }),
    noAnswer: (e) => e instanceof XtreamError && e.noAnswer,
    holds: ({ id, identity }) => {
      try {
        return connectionsStore.householdIdentities().some(([c, i]) => c === id && i === identity)
      } catch {
        // Can't be read just now: not a removal.
        return true
      }
    },
    clear: (id) => clearAllCatalogCaches(id),
    free: (id, waiting, signal) => whenNothingPlays(connectionLockPool, id, waiting, signal),
    refreshed: () => emit(EventChannels.REMOTE_WEB_CATALOG_REFRESHED, {}),
    changed: () => emit(EventChannels.CONNECTIONS_CHANGED, {})
  })
}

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
  // What was watched before rows said their account takes the one its connection has
  // now, at once and in a household or not: left for the household's first look, a PC that
  // changes provider before pairing would tell its whole old history under the new one.
  try {
    progressRepo.noteMissingAccounts((sourceId) => connectionsStore.accountIdentity(sourceId))
  } catch {
    // The connections can't be read now: tried again the next time the app starts.
  }
  // The same for the favourites: each says which provider it is of.
  favoritesRepo.onFavouriteAccount((sourceId) => connectionsStore.accountIdentity(sourceId))
  try {
    householdFavouritesRepo.noteMissingFavouriteAccounts((sourceId) =>
      connectionsStore.accountIdentity(sourceId)
    )
  } catch {
    // As above.
  }
  // The same for the version of each title last watched.
  titleChoicesRepo.onChoiceAccount((sourceId) => connectionsStore.accountIdentity(sourceId))
  try {
    titleChoicesRepo.noteMissingChoiceAccounts((sourceId) =>
      connectionsStore.accountIdentity(sourceId)
    )
  } catch {
    // As above.
  }
  titleChoicesRepo.onChoiceWritten(() => manager?.requestScan())
  // A favourite starred or un-starred here (on this PC, from the phone or a TV): told at once.
  favoritesRepo.onFavouriteWritten(() => manager?.requestScan())
  // Its favourites may have come before a provider's channels: they go in with them.
  liveRepo.onChannelsWritten(() => void manager?.retryWaiting())
  favouritesShown = gathered(() => emit(EventChannels.FAVORITES_CHANGED, {}), SHOWN_MS)
  // Out of a household an account corrected in place (its address, its user name) is known
  // by another identity: what was watched on it follows, as an edit in a household keeps it.
  connectionsStore.onAccountEdited((id, before, after) => {
    try {
      progressRepo.moveAccount(id, before, after)
    } finally {
      try {
        householdFavouritesRepo.moveFavouriteAccount(id, before, after)
      } finally {
        titleChoicesRepo.moveChoiceAccount(id, before, after)
      }
    }
  })
  const records = new SplitRecordStore(state.secretRecords, syncRecordsRepo.store)
  // A removal the person makes is dated after the record it removes, even when that record
  // was dated by a device whose clock runs ahead.
  removals.onRemovalDated((type, key) => records.get(type, key)?.updatedAt ?? null)
  manager = new HouseholdManager({
    state,
    records,
    // Kept in step so far: the providers, the TMDB key, the main provider, the resume
    // points and the « Vu » marks of films and episodes, the favourite channels, « Ma liste »,
    // the version of each title last watched.
    sources: [
      ...sharedSources({
        changed: () => emit(EventChannels.CONNECTIONS_CHANGED, {}),
        received: (id) => catalogues?.received(id),
        clearCatalogue: (id) => clearAllCatalogCaches(id),
        withheld
      }),
      // After the providers: a resume point or a « Vu » refers to one of them.
      new ResumeSource(
        progressRepo.householdMedia,
        accounts,
        progressShown,
        (key) => records.get(SyncTypes.PROGRESS, key)?.pending === true
      ),
      new WatchedSource(progressRepo.householdMedia, accounts, progressShown),
      new LiveFavSource(householdFavouritesRepo.householdLiveFavourites, accounts, () =>
        favouritesShown?.call()
      ),
      new MyListSource(householdFavouritesRepo.householdMyList, accounts, () =>
        favouritesShown?.call()
      ),
      // Read when a title's page opens: nothing on screen has to be told.
      new TitleChoiceSource(titleChoicesRepo.householdTitleChoices, accounts)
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
  catalogues = firstCatalogues(emit)
  // Received before the app was last closed, or by a version that did not fetch it.
  catalogues.look()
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
let favouritesShown: Gathered | null = null

/**
 * The player saves its position every few seconds: the household hears of it once a minute
 * at most, and once more after the last save (where the person stopped).
 */
const playback = paced(() => manager?.requestScan(), PLAYBACK_MS)

/** A film or an episode marked, un-marked or taken off the resume list by hand: told now. */
export function householdProgressChanged(): void {
  playback.now()
}

/** A film or a series was watched on this PC, or through it (see `startedTitles.ts`). */
export const householdTitleWatched: TitleWatched = (kind, sourceId, itemId, began, libraryId) => {
  if (!manager?.status().member) return
  const left = householdFavouritesRepo.takeWatchedOff(
    kind,
    sourceId,
    itemId,
    began,
    (id) => connectionsStore.accountIdentity(id),
    libraryId
  )
  if (left === 0) return
  favouritesShown?.call()
  manager.requestScan()
}

export function stopHousehold(): void {
  progressRepo.onProgressWritten(null)
  progressRepo.onProgressAccount(null)
  connectionsStore.onAccountEdited(null)
  favoritesRepo.onFavouriteWritten(null)
  favoritesRepo.onFavouriteAccount(null)
  titleChoicesRepo.onChoiceWritten(null)
  titleChoicesRepo.onChoiceAccount(null)
  liveRepo.onChannelsWritten(null)
  favouritesShown?.cancel()
  favouritesShown = null
  removals.onRemovalDated(null)
  playback.cancel()
  catalogues?.close()
  catalogues = null
  shown?.cancel()
  shown = null
  const m = manager
  manager = null
  void m?.stop().catch(() => undefined)
}
