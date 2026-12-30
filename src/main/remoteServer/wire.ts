/**
 * Production wiring of `remoteServer` to TV2026's real SQLite repositories,
 * player, download manager, credentials filter and Windows power helpers.
 */
import { execFile } from 'child_process'
import { join } from 'path'
import { app } from 'electron'
import type { EventEmitterFn } from '@shared/index'
import { requestAppQuit } from '../app/lifecycle'
import { powerCommand } from '../app/power'
import { downloadManager } from '../downloads/DownloadManager'
import { downloadSubfolder, sanitizeFileName } from '../downloads/helpers'
import { submitFeedback } from '../feedback/feedbackService'
import { assertPathWithin } from '../ipc/validate'
import { resolveLibraryFile } from '../library/scanLibrary'
import { connectionLockPool } from '../lock/ConnectionLock'
import { appLog } from '../log/logger'
import { resolveStreamTarget } from '../m3u/m3uService'
import { playerController } from '../player/PlayerController'
import * as credentials from '../secrets/credentials'
import * as connectionsStore from '../secrets/connectionsStore'
import {
  catalogRepo,
  downloadsRepo,
  favoritesRepo,
  libraryRepo,
  liveRepo,
  progressRepo,
  recoRepo,
  seriesRepo,
  settingsRepo,
  titleChoicesRepo
} from '../store'
import { titleCopies } from './titleCopies'
import { householdTitleWatched } from '../household/service'
import { getVodInfo, refreshCatalog } from '../xtream/catalogService'
import { getShortEpg, refreshGuide, refreshLive, searchGuide } from '../xtream/liveService'
import { getSeriesInfo, refreshSeries } from '../xtream/seriesService'
import { loadPhoneBundle } from './phoneBundle'
import { remoteServer } from './RemoteServer'

export function wireRemoteServer(emit: EventEmitterFn): void {
  const phoneBundle = loadPhoneBundle()
  if (!phoneBundle) appLog.warn('remote', 'Page Zapp du téléphone absente (out/phone).')
  remoteServer.setUserDataDir(app.getPath('userData'))
  remoteServer.attach({
    platform: process.platform,
    emit,
    phoneBundle,
    getForbiddenUrlTokens: () => connectionsStore.getAllForbiddenTokens(),
    log: (level, message) => appLog[level]('remote', message),

    listConnections: () =>
      connectionsStore.listConnectionProfiles().map((c) => ({
        id: c.id,
        name: c.name,
        isMaster: c.isMaster,
        includeInMix: c.includeInMix,
        maxConnections: c.maxConnectionsOverride ?? c.maxConnections
      })),
    getMasterConnectionId: () => connectionsStore.getMasterConnectionId(),
    resolveSourceIds: (scope) => connectionsStore.resolveSourceIds(scope),
    getDefaultSourceScope: () => settingsRepo.getSettings().defaultSourceScope,

    listLibrary: libraryRepo.listLibraryItems,
    getLibraryDirs: () => settingsRepo.getSettings(),
    getLibraryItem: libraryRepo.getLibraryItem,
    findLibraryByStream: libraryRepo.findLibraryItemByStream,
    resolveLibraryFile,
    getCompletedDownloadPath: (id, kind, sourceId) =>
      downloadsRepo.getCompletedPath(id, kind, sourceId),
    listCompletedMovieIds: downloadsRepo.listCompletedStreamIds,

    listVodCategories: (sourceIds) => catalogRepo.listCategories(sourceIds),
    listVodStreams: (req, sourceIds) => catalogRepo.listStreams(req, sourceIds),
    searchVodStreams: (req, sourceIds) => catalogRepo.searchStreams(req, sourceIds),
    getVodStream: (id, sourceId) => catalogRepo.getStream(id, sourceId),
    getVodInfo: (id, sourceId) =>
      getVodInfo(id, sourceId).catch(() => catalogRepo.getCachedVodInfo(id, undefined, sourceId)),
    catalogCounts: (sourceIds) => catalogRepo.catalogCounts(sourceIds),

    listSeriesCategories: (sourceIds) => seriesRepo.listCategories(sourceIds),
    listSeries: (req, sourceIds) => seriesRepo.listSeries(req, sourceIds),
    searchSeries: (req, sourceIds) => seriesRepo.searchSeries(req, sourceIds),
    getSeries: (id, sourceId) => seriesRepo.getSeries(id, sourceId),
    getSeriesInfo: (id, sourceId) => getSeriesInfo(id, sourceId),
    getCachedSeriesInfo: (id, sourceId) =>
      seriesRepo.getCachedSeriesInfo(id, undefined, sourceId),
    seriesCounts: (sourceIds) => seriesRepo.seriesCounts(sourceIds),

    listLiveCategories: (sourceIds) => liveRepo.listCategories(sourceIds),
    listLiveChannels: (req, sourceIds) => liveRepo.listChannels(req, sourceIds),
    searchLiveChannels: (req, sourceIds) => liveRepo.searchChannels(req, sourceIds),
    getLiveChannel: (id, sourceId) => liveRepo.getChannel(id, sourceId),
    liveCounts: (sourceIds) => liveRepo.liveCounts(sourceIds),

    refreshMovies: (sourceId) => refreshCatalog(true, sourceId),
    refreshSeries: (sourceId) => refreshSeries(true, sourceId),
    refreshLive: (sourceId) => refreshLive(true, sourceId),
    searchGuide: (query, limit, sourceIds) => searchGuide(query, limit, sourceIds),
    refreshGuide: (sourceId) => refreshGuide(sourceId),
    forYou: (req, sourceIds) => recoRepo.forYou(req, sourceIds, Date.now()),
    getShortEpg,

    listFavorites: favoritesRepo.listFavorites,
    addFavorite: favoritesRepo.addFavorite,
    removeFavorite: (kind, itemId, sourceId) => favoritesRepo.removeFavorite(kind, itemId, sourceId),

    listProgress: progressRepo.listProgress,
    getProgress: (kind, itemId, sourceId) => progressRepo.getProgress(kind, itemId, sourceId),
    saveProgress: progressRepo.saveProgress,
    titleWatched: householdTitleWatched,
    titleVersions: titleCopies,
    titlePlayed: (kind, sourceId, itemId) => titleChoicesRepo.played(kind, sourceId, itemId),

    listActiveDownloads: () =>
      downloadManager.list().map((d) => ({
        sourceId: d.sourceId,
        kind: d.kind,
        streamId: d.streamId,
        status: d.status
      })),
    enqueueDownload: async ({ kind, streamId, seriesId, sourceId }) => {
      const settings = settingsRepo.getSettings()
      if (!settings.downloadDir) {
        return {
          ok: false,
          message: 'Aucun dossier de téléchargement configuré dans TV2026 (Réglages → Téléchargements).'
        }
      }
      const sid = sourceId || connectionsStore.getMasterConnectionId()
      const hasCreds =
        connectionsStore.getXtreamCredentialsFor(sid) !== null ||
        connectionsStore.getM3uConfigFor(sid) !== null ||
        credentials.getCredentialsStatus().hasCredentials
      if (!hasCreds) {
        return { ok: false, message: 'Aucun identifiant IPTV configuré.' }
      }
      if (kind === 'movie') {
        const movie = catalogRepo.getStream(streamId, sid)
        if (!movie) return { ok: false, message: 'Film introuvable dans le catalogue.' }
        const rawExt = movie.containerExtension.replace(/[^a-z0-9]/gi, '').toLowerCase()
        const ext = /^(?:mkv|mp4|avi|ts|m4v|mov|webm|flv|mpg|mpeg|wmv)$/.test(rawExt) ? rawExt : 'mkv'
        const safeName = sanitizeFileName(`${movie.name}.${ext}`)
        const destDir = join(settings.downloadDir, downloadSubfolder('movie'))
        const destPath = assertPathWithin(join(destDir, safeName), settings.downloadDir)
        const item = downloadManager.add({
          sourceId: sid,
          streamId: movie.streamId,
          kind: 'movie',
          name: movie.name,
          containerExtension: ext,
          fileName: safeName,
          destPath,
          image: movie.streamIcon
        })
        return { ok: true, item }
      }

      if (!seriesId) return { ok: false, message: 'Identifiant de série requis.' }
      const info = await getSeriesInfo(seriesId, sid)
      const ep = info.seasons.flatMap((s) => s.episodes).find((e) => e.episodeId === streamId)
      if (!ep) return { ok: false, message: 'Épisode introuvable.' }
      const rawExt = ep.containerExtension.replace(/[^a-z0-9]/gi, '').toLowerCase()
      const ext = /^(?:mkv|mp4|avi|ts|m4v|mov|webm|flv|mpg|mpeg|wmv)$/.test(rawExt) ? rawExt : 'mkv'
      const pad = (n: number): string => String(n).padStart(2, '0')
      const name = `${info.name} S${pad(ep.season)}E${pad(ep.episodeNum)}`
      const safeName = sanitizeFileName(`${name}.${ext}`)
      const destDir = join(settings.downloadDir, downloadSubfolder('series'))
      const destPath = assertPathWithin(join(destDir, safeName), settings.downloadDir)
      const item = downloadManager.add({
        sourceId: sid,
        streamId: ep.episodeId,
        kind: 'series',
        name,
        containerExtension: ext,
        fileName: safeName,
        destPath,
        image: ep.image ?? info.cover,
        seriesId: info.seriesId,
        seriesName: info.name,
        season: ep.season,
        episodeNum: ep.episodeNum
      })
      return { ok: true, item }
    },

    player: {
      getStatus: () => playerController.getStatus(),
      pause: () => playerController.pause(),
      resume: () => playerController.resume(),
      stopFromUser: () => playerController.stopFromUser(),
      seek: (positionSecs) => playerController.seek({ positionSecs }),
      setVolume: (volume, muted) => playerController.setVolume({ volume, muted }),
      setFullscreen: (fullscreen) => playerController.setFullscreen({ fullscreen }),
      cycleAudio: () => playerController.cycleAudio(),
      cycleSubtitle: () => playerController.cycleSubtitle(),
      relayKey: (key) => playerController.relayKey(key)
    },

    runPowerAction: (action) => {
      if (action === 'quit') {
        appLog.info('app', 'Alimentation (télécommande téléphone) : quit')
        setTimeout(() => requestAppQuit(), 150)
        return { ok: true }
      }
      const cmd = powerCommand(action, process.platform)
      if (!cmd) {
        return {
          ok: false,
          message: 'La veille et l’extinction du PC ne sont disponibles que sous Windows.'
        }
      }
      appLog.info('app', `Alimentation (télécommande téléphone) : ${action}`)
      setTimeout(() => {
        execFile(cmd.file, cmd.args, (err) => {
          if (err) appLog.error('app', `Commande d’alimentation en échec : ${err.message}`)
        })
      }, 150)
      return { ok: true }
    },

    resolveMediaStream: (req) => resolveStreamTarget(req),

    streamLock: {
      current: (sourceId) => connectionLockPool.forSource(sourceId).current(),
      acquire: (sourceId) => connectionLockPool.forSource(sourceId).acquire('playback'),
      release: (token, sourceId) => connectionLockPool.forSource(sourceId).release(token),
      getCapacity: (sourceId) => connectionLockPool.forSource(sourceId).getCapacity(),
      hasFreeSlot: (sourceId) => {
        const lock = connectionLockPool.forSource(sourceId)
        return lock.activeCount < lock.getCapacity()
      }
    },

    getXtreamCredentials: () => {
      const masterId = connectionsStore.getMasterConnectionId()
      return connectionsStore.getSourceTypeFor(masterId) === 'xtream'
        ? connectionsStore.getXtreamCredentialsFor(masterId)
        : null
    },

    sendFeedback: async (req) => {
      const st = playerController.getStatus()
      const remoteActs = remoteServer.getStatus().activities
      const ctxParts: string[] = []
      if (st.state !== 'idle') {
        ctxParts.push(`PC (${st.state}, ${st.source ?? 'inconnu'})`)
      }
      for (const act of remoteActs) {
        ctxParts.push(
          `${act.device === 'samsung' ? 'TV Samsung' : 'Téléphone'} (${act.state}, ${act.live ? 'direct' : act.local ? 'local' : 'streaming'})`
        )
      }
      const outcome = await submitFeedback(req, {
        appVersion: app.getVersion(),
        playbackContext: ctxParts.length > 0 ? ctxParts.join(' ; ') : 'aucune lecture',
        logs: req.includeLogs !== false ? appLog.list({ limit: 30, level: 'all' }) : undefined
      })
      appLog.info(
        'remote',
        outcome.mode === 'relay'
          ? `Retour télécommande envoyé (GitHub Issue #${outcome.issueNumber ?? '?'})`
          : 'Retour télécommande préparé (mode secours GitHub)'
      )
      return outcome
    }
  })
}
