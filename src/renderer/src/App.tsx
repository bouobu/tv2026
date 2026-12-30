import { useCallback, useEffect, useMemo, useRef, useState, type ReactElement } from 'react'
import type {
  EpgEntry,
  LibraryItem,
  Episode,
  CredentialsStatus,
  LiveStream,
  PlayRequest,
  SeriesStream,
  VodInfo,
  VodStream,
  WatchProgress
} from '@shared/index'
import { isActiveReminderStatus, resumeStart, relayCommand, isRelayState } from '@shared/index'
import { api, describeError, unwrap } from './lib/ipc'
import { DownloadsProvider, useDownloads } from './lib/downloads'
import { useConnectionBusy } from './lib/connectionLock'
import { latestOnly } from './lib/latestOnly'
import { useChangelogStatus } from './lib/changelog'
import { ToastProvider, useToast } from './lib/toast'
import { ConnectionsProvider, useConnections } from './lib/connections'
import { FavoritesProvider, useFavorites } from './lib/favorites'
import { RemindersProvider, useReminders } from './lib/reminders'
import { ProgressProvider, useProgress } from './lib/progress'
import { TvModeProvider, useTvMode } from './lib/tvMode'
import { AppNav, type Route } from './components/AppNav'
import { FeedbackModal } from './components/FeedbackModal'
import { RemoteActivityBar } from './components/RemoteActivityBar'
import { doesFocusableExist, setFocus } from '@noriginmedia/norigin-spatial-navigation'
import {
  dispatchBack,
  dispatchRemoteNav,
  setTypeToSearchHandler,
  setVideoRelay
} from './lib/remote/RemoteRuntime'
import { backStack } from './lib/remote/backStack'
import {
  FocusZone,
  ScreenActiveContext,
  noteScreenFallbackFocus,
  useBackHandler,
  useReturnFocus
} from './lib/remote/focus'
import { Button, LoadingState } from './components/ui'
import { SearchScreen, type SearchTarget } from './features/search/SearchScreen'
import { CatalogScreen } from './features/catalog/CatalogScreen'
import { HomeScreen } from './features/home/HomeScreen'
import { SeriesScreen } from './features/series/SeriesScreen'
import { SeriesDetail } from './features/series/SeriesDetail'
import { LiveScreen } from './features/live/LiveScreen'
import { DownloadsScreen } from './features/downloads/DownloadsScreen'
import { LibraryScreen } from './features/library/LibraryScreen'
import { copyToOpen, displayName } from '@shared/displayName'
import { SettingsScreen } from './features/settings/SettingsScreen'
import { ScheduledScreen } from './features/reminders/ScheduledScreen'
import { ConflictDialog } from './features/reminders/ConflictDialog'
import { ReminderPrompt } from './features/reminders/ReminderPrompt'
import { MovieDetail } from './features/movie/MovieDetail'
import { PlayerView, type PlayerNeighbor } from './features/player/PlayerView'

/** Screens whose main list takes the selection once loaded (useFocusWhenReady). */
const GRID_ROUTES: ReadonlySet<Route> = new Set<Route>(['catalog', 'series', 'live', 'library'])

/** Minutes added to a catch-up, after the programme's announced end. */
const ARCHIVE_PAD_MIN = 5

export function App(): ReactElement {
  return (
    <ToastProvider>
      <TvModeProvider>
        <ConnectionsProvider>
          <FavoritesProvider>
            <RemindersProvider>
              <DownloadsProvider>
                <ProgressProvider>
                  <AppShell />
                </ProgressProvider>
              </DownloadsProvider>
            </RemindersProvider>
          </FavoritesProvider>
        </ConnectionsProvider>
      </TvModeProvider>
    </ToastProvider>
  )
}

function AppShell(): ReactElement {
  const [route, setRoute] = useState<Route>('home')
  const [creds, setCreds] = useState<CredentialsStatus | null>(null)
  const [credsLoaded, setCredsLoaded] = useState(false)
  const [selected, setSelected] = useState<VodStream | null>(null)
  const [selectedSeries, setSelectedSeries] = useState<SeriesStream | null>(null)
  const [playRequest, setPlayRequest] = useState<PlayRequest | null>(null)
  const [confirmUpdateAll, setConfirmUpdateAll] = useState(false)
  const [updatingAll, setUpdatingAll] = useState(false)
  const [feedbackOpen, setFeedbackOpen] = useState(false)
  // Bumped when "Tout mettre à jour" finishes: used as the key of the catalogue
  // screens so the one currently displayed remounts and refetches fresh data.
  const [catalogEpoch, setCatalogEpoch] = useState(0)
  // Global search: its query survives a detour to another tab; "Tout voir"
  // opens a catalogue tab seeded with that query (dropped on the next navigation).
  const [globalQuery, setGlobalQuery] = useState('')
  const [seed, setSeed] = useState<{ route: SearchTarget; query: string } | null>(null)
  const navigate = useCallback((next: Route) => {
    setSeed(null)
    setRoute(next)
  }, [])
  const seeAll = useCallback((target: SearchTarget, query: string) => {
    setSeed({ route: target, query })
    setRoute(target)
  }, [])
  const seedFor = (target: SearchTarget): string => (seed?.route === target ? seed.query : '')

  // Browsing screens stay mounted (hidden) once visited, so category, scroll
  // and selection are still there when coming back (remote-control memory).
  const [visited, setVisited] = useState<ReadonlySet<Route>>(() => new Set<Route>(['home']))
  const visitedRef = useRef(visited)
  visitedRef.current = visited
  useEffect(() => {
    setVisited((v) => (v.has(route) ? v : new Set(v).add(route)))
    // The newly shown screen takes the selection (its zone restores its last
    // child) — unless it has nothing selectable yet (empty, or still loading):
    // the selection then stays on the menu, → enters the screen later.
    const pendingTarget = pendingFocus.current
    const target = pendingTarget ?? `screen-${route}`
    pendingFocus.current = null
    // First visit of a list screen: its grid is still loading. Leave the
    // selection on the menu (landing on the first focusable — the categories
    // filter — would also make that column remember it); the grid takes the
    // selection when ready, unless the user moved meanwhile.
    if (pendingTarget === null && GRID_ROUTES.has(route) && !visitedRef.current.has(route)) {
      noteScreenFallbackFocus(`screen-${route}`)
      return
    }
    const zone = document.querySelector(`[data-focus-zone="screen-${route}"]`)
    if (zone?.querySelector('[data-remote]')) setFocus(target)
  }, [route])

  // Typing a letter outside a text field (keyboard of the remote) starts a
  // global search with it — not while a page or dialog is open (stack > 1:
  // the shell's own Back handler is the only permanent one).
  const pendingFocus = useRef<string | null>(null)
  const routeRef = useRef(route)
  routeRef.current = route
  useEffect(() => {
    setTypeToSearchHandler((char) => {
      if (backStack.size() > 1) return
      setGlobalQuery(char)
      if (routeRef.current === 'search') setFocus('search-field')
      else {
        pendingFocus.current = 'search-field'
        navigate('search')
      }
    })
    return () => setTypeToSearchHandler(null)
  }, [navigate])

  // Back at screen level: content → its categories → the main menu → nothing.
  useBackHandler(() => {
    const el = document.activeElement
    if (el?.closest('[data-focus-zone="nav"]')) return
    const categories = `${route}-categories`
    if (!el?.closest(`[data-focus-zone="${categories}"]`) && doesFocusableExist(categories)) {
      setFocus(categories)
    } else {
      setFocus(`nav-${route}`)
    }
  })

  // Ctrl+K (Cmd+K) opens the global search from anywhere.
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        navigate('search')
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [navigate])

  const tvMode = useTvMode()
  const { items } = useDownloads()
  const busy = useConnectionBusy()
  const toast = useToast()
  const { connections, scope, reload: reloadConnections } = useConnections()
  const { reload: reloadFavorites } = useFavorites()
  const { reminders } = useReminders()
  const progress = useProgress()
  const { hasUnseen: changelogHasUnseen, markSeen: markChangelogSeen } = useChangelogStatus()

  const scheduledCount = useMemo(
    () => reminders.filter((r) => isActiveReminderStatus(r.status)).length,
    [reminders]
  )

  const activeDownloads = useMemo(
    () =>
      items.filter(
        (it) => it.status === 'downloading' || it.status === 'queued' || it.status === 'paused'
      ).length,
    [items]
  )

  const refreshCreds = useCallback(() => {
    void api()
      .connection.getCredentialsStatus()
      .then((r) => {
        if (r.ok) setCreds(r.data)
        setCredsLoaded(true)
      })
  }, [])

  useEffect(() => {
    refreshCreds()
  }, [refreshCreds])

  // No credentials yet -> force the Settings screen so the user configures the
  // connection before browsing.
  useEffect(() => {
    if (credsLoaded && creds && !creds.hasCredentials) setRoute('settings')
  }, [credsLoaded, creds])

  // The changelog lives in Settings; opening it acknowledges the current version
  // and clears the "what's new" badge.
  useEffect(() => {
    if (route === 'settings') markChangelogSeen()
  }, [route, markChangelogSeen])

  /**
   * Play a movie or an episode, resuming where the user stopped unless
   * `fromStart`. Prefers a completed local download: it doesn't take the
   * single-connection lock, so it never pauses ongoing downloads. Any failure
   * to find it falls back to streaming from the provider.
   */
  const playItem = useCallback(
    async (
      item: {
        sourceId?: string
        mediaKind: 'movie' | 'series'
        id: number
        title: string
        containerExtension: string
        image: string | null
        seriesId?: number
        /** Reached from a library file: its progress is read as the file's is. */
        fromFile?: boolean
      },
      fromStart = false
    ) => {
      let localFilePath: string | null = null
      try {
        const r = await api().downloads.localPath(
          item.id,
          item.mediaKind === 'series' ? 'series' : undefined,
          item.sourceId
        )
        if (r.ok) localFilePath = r.data.path
        else console.warn('localPath a échoué, lecture en streaming :', r.error.message)
      } catch (e) {
        console.warn('localPath a levé une exception, lecture en streaming :', e)
      }

      if (fromStart) await progress.clear(item.mediaKind, item.id, item.sourceId)
      const startSecs = fromStart
        ? undefined
        : (resumeStart(
            item.fromFile
              ? progress.ofFile(
                  item.mediaKind,
                  {
                    streamId: item.id,
                    sourceId: item.sourceId,
                    seriesId: item.seriesId,
                    title: item.title
                  },
                  'neighbor'
                )
              : progress.get(item.mediaKind, item.id, item.sourceId)
          ) ?? undefined)

      setPlayRequest({
        sourceId: item.sourceId,
        kind: localFilePath ? 'local' : 'stream',
        filePath: localFilePath ?? undefined,
        mediaKind: item.mediaKind,
        streamId: item.id,
        containerExtension: item.containerExtension,
        title: item.title,
        image: item.image,
        seriesId: item.seriesId,
        startSecs
      })
    },
    [progress]
  )

  // A card stands for a title: its page opens on the version last watched, the card's own
  // copy otherwise. Asked before opening, so that the provider is asked about one copy only.
  // The last card clicked wins, and a late answer opens nothing over another screen, page,
  // search or video chosen meanwhile.
  const [opening] = useState(latestOnly)
  useEffect(
    () => opening.drop(),
    [opening, route, selected, selectedSeries, globalQuery, playRequest]
  )
  const openMovie = useCallback(
    (stream: VodStream) => {
      const wanted = opening.ask()
      const open = (s: VodStream): void => {
        if (wanted()) setSelected(s)
      }
      if (stream.versionCount === 1) return open(stream)
      api()
        .catalog.versions(stream.streamId, stream.sourceId, scope)
        .then((r) => open(copyToOpen(stream, r.ok ? r.data : null, (v) => v.streamId)))
        .catch(() => open(stream))
    },
    [opening, scope]
  )
  const openSeries = useCallback(
    (series: SeriesStream) => {
      const wanted = opening.ask()
      const open = (s: SeriesStream): void => {
        if (wanted()) setSelectedSeries(s)
      }
      if (series.versionCount === 1) return open(series)
      api()
        .series.versions(series.seriesId, series.sourceId, scope)
        .then((r) => open(copyToOpen(series, r.ok ? r.data : null, (v) => v.seriesId)))
        .catch(() => open(series))
    },
    [opening, scope]
  )

  const handlePlay = useCallback(
    (stream: VodStream, info: VodInfo | null, fromStart = false) => {
      setSelected(null)
      void playItem(
        {
          sourceId: stream.sourceId ?? info?.sourceId,
          mediaKind: 'movie',
          id: stream.streamId,
          title: info?.title ?? info?.name ?? stream.name,
          containerExtension: info?.containerExtension ?? stream.containerExtension,
          image: stream.streamIcon
        },
        fromStart
      )
    },
    [playItem]
  )

  /**
   * Bibliothèque: always the file on disk (never the provider). The main
   * process finds the path from the entry id. Movies and episodes resume.
   */
  const playLibraryItem = useCallback(
    (item: LibraryItem) => {
      const progressKind =
        item.kind === 'movie' ? 'movie' : item.kind === 'episode' ? 'series' : null
      const streamId = progressKind && item.streamId != null ? item.streamId : undefined
      const startSecs =
        progressKind && streamId !== undefined
          ? (resumeStart(progress.ofFile(progressKind, item)) ?? undefined)
          : undefined
      setPlayRequest({
        kind: 'local',
        sourceId: item.sourceId,
        libraryId: item.id,
        mediaKind: progressKind ?? 'movie',
        streamId,
        containerExtension: item.containerExtension ?? undefined,
        title: displayName(item.title),
        image: item.image,
        seriesId: item.seriesId ?? undefined,
        startSecs
      })
    },
    [progress]
  )

  /** "Reprendre": replay an item from its stored snapshot. */
  const handleResume = useCallback(
    (p: WatchProgress) => {
      if (p.kind === 'live') return
      void playItem({
        sourceId: p.sourceId,
        mediaKind: p.kind,
        id: p.itemId,
        title: p.name,
        containerExtension: p.containerExtension ?? 'mkv',
        image: p.image,
        seriesId: p.seriesId ?? undefined
      })
    },
    [playItem]
  )

  const handlePlayChannel = useCallback((channel: LiveStream) => {
    // Live is stream-only (it acquires the connection lock → downloads pause).
    setPlayRequest({
      sourceId: channel.sourceId,
      kind: 'stream',
      mediaKind: 'live',
      streamId: channel.streamId,
      containerExtension: 'ts',
      title: channel.name,
      image: channel.icon
    })
  }, [])

  /** Catch-up: replay a programme the provider archived (a finite stream). */
  const handlePlayArchive = useCallback((channel: LiveStream, programme: EpgEntry) => {
    if (!programme.startText || programme.startSecs == null || programme.endSecs == null) return
    setPlayRequest({
      sourceId: channel.sourceId,
      kind: 'stream',
      mediaKind: 'archive',
      streamId: channel.streamId,
      containerExtension: 'ts',
      title: `${programme.title} — ${channel.name}`,
      image: channel.icon,
      archive: {
        start: programme.startText,
        // A few minutes more: programmes rarely start and end on the dot.
        durationMin: Math.ceil((programme.endSecs - programme.startSecs) / 60) + ARCHIVE_PAD_MIN
      }
    })
  }, [])

  // App-update lifecycle: announce key transitions ONCE each (per version) —
  // available (background check), downloaded (user may have left Réglages
  // mid-download), and download failures. The initial pull covers events that
  // fired before this subscription existed (startup check vs React boot).
  const announcedUpdateRef = useRef<Set<string>>(new Set())
  useEffect(() => {
    const announce = (e: { phase: string; latestVersion?: string; message?: string }): void => {
      const key = `${e.phase}:${e.latestVersion ?? ''}`
      if (announcedUpdateRef.current.has(key)) return
      announcedUpdateRef.current.add(key)
      if (e.phase === 'available' && e.latestVersion) {
        toast.show(
          `Mise à jour ${e.latestVersion} disponible — ouvrez les Réglages pour la télécharger.`,
          'info',
          10000
        )
      } else if (e.phase === 'downloaded') {
        toast.show(
          `Mise à jour ${e.latestVersion ?? ''} prête — ouvrez les Réglages pour l’installer.`,
          'success',
          10000
        )
      } else if (e.phase === 'error') {
        toast.show(
          `Échec du téléchargement de la mise à jour : ${e.message ?? 'erreur inconnue'}.`,
          'error'
        )
      }
    }
    void api()
      .app.getUpdateState()
      .then((r) => {
        if (r.ok && r.data) announce(r.data)
      })
    return api().app.onUpdateStatus(announce)
  }, [toast])

  // A clicked reminder notification (or "Regarder" in TV mode) plays the channel.
  const openReminderChannel = useCallback((streamId: number, channelName: string) => {
    setRoute('live')
    setPlayRequest({
      kind: 'stream',
      mediaKind: 'live',
      streamId,
      containerExtension: 'ts',
      title: channelName
    })
  }, [])
  useEffect(
    () => api().reminders.onOpenChannel((e) => openReminderChannel(e.streamId, e.channelName)),
    [openReminderChannel]
  )

  const handlePlayEpisode = useCallback(
    (series: SeriesStream, episode: Episode, seriesName: string, fromStart = false) => {
      setSelectedSeries(null)
      const title = `${seriesName} S${String(episode.season).padStart(2, '0')}E${String(
        episode.episodeNum
      ).padStart(2, '0')}`
      void playItem(
        {
          sourceId: series.sourceId,
          mediaKind: 'series',
          id: episode.episodeId,
          title,
          containerExtension: episode.containerExtension,
          image: episode.image ?? series.cover,
          seriesId: series.seriesId
        },
        fromStart
      )
    },
    [playItem]
  )

  // Previous / next of what is playing: episodes of the series (in viewing
  // order) or channels of the category (zapping). Looked up on each new source.
  const [neighbors, setNeighbors] = useState<{
    previous: PlayerNeighbor | null
    next: PlayerNeighbor | null
  }>({ previous: null, next: null })
  // The lookups below outlive a render: always call the latest playItem (it
  // reads the current watch progress to resume the neighbour at the right place).
  const playItemRef = useRef(playItem)
  playItemRef.current = playItem
  const playingKind = playRequest?.mediaKind
  const playingId = playRequest?.streamId
  const playingSeriesId = playRequest?.seriesId
  const playingSourceId = playRequest?.sourceId
  const playingFile = playRequest?.libraryId != null
  useEffect(() => {
    let cancelled = false
    const none = { previous: null, next: null }
    setNeighbors(none)
    if (playingId == null) return
    const pad = (n: number): string => String(n).padStart(2, '0')
    const load = async (): Promise<typeof neighbors> => {
      if (playingKind === 'live') {
        const n = unwrap(await api().live.neighbors(playingId, playingSourceId))
        const of = (c: LiveStream | null): PlayerNeighbor | null =>
          c ? { label: c.name, play: () => handlePlayChannel(c) } : null
        return { previous: of(n.previous), next: of(n.next) }
      }
      if (playingKind === 'series' && playingSeriesId != null) {
        const n = unwrap(
          await api().series.episodeNeighbors(playingSeriesId, playingId, playingSourceId)
        )
        const of = (e: Episode | null): PlayerNeighbor | null =>
          e
            ? {
                label: `S${pad(e.season)}E${pad(e.episodeNum)} — ${e.title}`,
                play: () =>
                  void playItemRef.current({
                    sourceId: playingSourceId,
                    mediaKind: 'series',
                    id: e.episodeId,
                    title: `${n.seriesName} S${pad(e.season)}E${pad(e.episodeNum)}`,
                    containerExtension: e.containerExtension,
                    image: e.image ?? n.cover,
                    seriesId: playingSeriesId,
                    fromFile: playingFile
                  })
              }
            : null
        return { previous: of(n.previous), next: of(n.next) }
      }
      return none
    }
    load()
      .then((n) => {
        if (!cancelled) setNeighbors(n)
      })
      .catch((e) => console.warn('voisins de lecture indisponibles :', describeError(e)))
    return () => {
      cancelled = true
    }
  }, [playingKind, playingId, playingSeriesId, playingSourceId, playingFile, handlePlayChannel])
  // Read by the "file ended" callback, which must see the latest lookup.
  const nextRef = useRef(neighbors.next)
  nextRef.current = neighbors.next
  const previousRef = useRef(neighbors.previous)
  previousRef.current = neighbors.previous
  // Windows « back » command (some remotes, mouse back button) = Back.
  useEffect(() => api().app.onBack(() => dispatchBack('command')), [])
  // Phone LAN remote: D-pad navigation, TV search text, and media playback launch.
  useEffect(
    () =>
      api().remoteServer.onNav(({ action }) => {
        if (action === 'home') {
          setSelected(null)
          setSelectedSeries(null)
          navigate('catalog')
          return
        }
        dispatchRemoteNav(action)
      }),
    [navigate]
  )
  useEffect(
    () =>
      api().remoteServer.onSearch(({ query }) => {
        setSelected(null)
        setSelectedSeries(null)
        setGlobalQuery(query)
        navigate('search')
      }),
    [navigate]
  )
  useEffect(
    () =>
      api().remoteServer.onPlay((req) => {
        setSelected(null)
        setSelectedSeries(null)
        setPlayRequest(req)
      }),
    []
  )
  useEffect(
    () =>
      api().remoteServer.onCatalogRefreshed(() => {
        void reloadFavorites()
        setCatalogEpoch((n) => n + 1)
      }),
    [reloadFavorites]
  )
  // A video launched in TV mode, on screen or coming, while the app has the
  // keyboard (an alert came up, or mpv is still starting): the remote keeps
  // driving the video. Back leaves it (a stop, which works before mpv is up).
  // Not after an error or the end: the remote is the app's again.
  useEffect(() => {
    const relay = (action: Parameters<typeof relayCommand>[0]): void => {
      const cmd = relayCommand(action)
      if ('stop' in cmd) void api().player.stop()
      else void api().player.remoteKey(cmd)
    }
    const off = api().player.onState((e) => {
      setVideoRelay(e.tvSession && isRelayState(e.state) ? relay : null)
    })
    return () => {
      off()
      setVideoRelay(null)
    }
  }, [])
  // TV mode: previous / next pressed in the video window (zapping, episodes).
  useEffect(
    () =>
      api().player.onRemote(({ action }) => {
        const target = action === 'next' ? nextRef.current : previousRef.current
        target?.play()
      }),
    []
  )

  // Refresh movies + series + live across configured connections sequentially.
  const runUpdateAll = useCallback(async () => {
    setConfirmUpdateAll(false)
    setUpdatingAll(true)
    try {
      const configured = connections.filter((c) => c.configured)
      const targets =
        configured.length > 0 ? configured : [{ id: undefined as string | undefined, name: '' }]
      const done: string[] = []
      const failed: string[] = []
      for (const target of targets) {
        const prefix = targets.length > 1 && target.name ? `${target.name} — ` : ''
        const parts: { label: string; run: () => Promise<string> }[] = [
          {
            label: `${prefix}films`,
            run: async () =>
              `${prefix}${unwrap(await api().catalog.refresh({ force: true, sourceId: target.id })).streams} films`
          },
          {
            label: `${prefix}séries`,
            run: async () =>
              `${prefix}${unwrap(await api().series.refresh({ force: true, sourceId: target.id })).series} séries`
          },
          {
            label: `${prefix}chaînes`,
            run: async () =>
              `${prefix}${unwrap(await api().live.refresh({ force: true, sourceId: target.id })).channels} chaînes`
          }
        ]
        for (const part of parts) {
          try {
            done.push(await part.run())
          } catch (e) {
            failed.push(`${part.label} (${describeError(e)})`)
          }
        }
      }
      if (done.length > 0) {
        await reloadFavorites()
        setCatalogEpoch((e) => e + 1)
      }
      if (failed.length === 0) {
        toast.show(`Catalogues à jour : ${done.join(', ')}.`, 'success')
      } else {
        toast.show(
          (done.length > 0 ? `Mis à jour : ${done.join(', ')}. ` : '') +
            `Échec pour : ${failed.join(' ; ')}. Détails dans Réglages → Journal.`,
          'error',
          12000
        )
      }
    } finally {
      setUpdatingAll(false)
    }
  }, [connections, toast, reloadFavorites])

  if (!credsLoaded) {
    return (
      <div className="flex h-full items-center justify-center bg-surface">
        <LoadingState label="Initialisation…" />
      </div>
    )
  }

  return (
    <div className="flex h-full flex-col overflow-hidden bg-surface text-gray-100">
      {/* Main row: nav + active screen. Shrinks when the player bar is shown. */}
      <div className="flex min-h-0 flex-1">
        <AppNav
          route={route}
          onNavigate={navigate}
          activeDownloads={activeDownloads}
          scheduledCount={scheduledCount}
          busyReason={busy.busy ? busy.reason : null}
          settingsHasUnseen={changelogHasUnseen}
          onUpdateAll={() => setConfirmUpdateAll(true)}
          updatingAll={updatingAll}
          onOpenFeedback={() => setFeedbackOpen(true)}
        />

        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          <RemoteActivityBar />
          <main className="relative min-h-0 min-w-0 flex-1 overflow-hidden">
            {(route === 'home' || visited.has('home')) && (
              <ScreenSlot id="home" active={route === 'home'}>
                <HomeScreen
                  // A catalogue refresh remounts it, like the other kept-alive screens.
                  key={catalogEpoch}
                  onResume={handleResume}
                  onOpenMovie={openMovie}
                  onOpenSeries={openSeries}
                  onPlayChannel={handlePlayChannel}
                  onSeeLive={() => navigate('live')}
                />
              </ScreenSlot>
            )}
            {(route === 'search' || visited.has('search')) && (
              <ScreenSlot id="search" active={route === 'search'}>
                <SearchScreen
                  query={globalQuery}
                  onQueryChange={setGlobalQuery}
                  onSelectMovie={openMovie}
                  onSelectSeries={openSeries}
                  onPlayChannel={handlePlayChannel}
                  onPlayArchive={handlePlayArchive}
                  onSeeAll={seeAll}
                />
              </ScreenSlot>
            )}
            {(route === 'catalog' || visited.has('catalog')) && (
              <ScreenSlot id="catalog" active={route === 'catalog'}>
                <CatalogScreen
                  key={`${catalogEpoch}:${seedFor('catalog')}`}
                  initialQuery={seedFor('catalog')}
                  onSelectMovie={openMovie}
                  onResume={handleResume}
                  onGoToSettings={() => setRoute('settings')}
                />
              </ScreenSlot>
            )}
            {(route === 'series' || visited.has('series')) && (
              <ScreenSlot id="series" active={route === 'series'}>
                <SeriesScreen
                  key={`${catalogEpoch}:${seedFor('series')}`}
                  initialQuery={seedFor('series')}
                  onSelectSeries={openSeries}
                  onResume={handleResume}
                  onGoToSettings={() => setRoute('settings')}
                />
              </ScreenSlot>
            )}
            {(route === 'live' || visited.has('live')) && (
              <ScreenSlot id="live" active={route === 'live'}>
                <LiveScreen
                  key={`${catalogEpoch}:${seedFor('live')}`}
                  initialQuery={seedFor('live')}
                  onPlayChannel={handlePlayChannel}
                  onPlayArchive={handlePlayArchive}
                  onGoToSettings={() => setRoute('settings')}
                />
              </ScreenSlot>
            )}
            {route === 'library' && (
              <ScreenSlot id="library" active>
                <LibraryScreen
                  onPlay={playLibraryItem}
                  onOpenMovie={setSelected}
                  onGoToCatalog={() => navigate('catalog')}
                />
              </ScreenSlot>
            )}
            {route === 'scheduled' && (
              <ScreenSlot id="scheduled" active>
                <ScheduledScreen />
              </ScreenSlot>
            )}
            {route === 'downloads' && (
              <ScreenSlot id="downloads" active>
                <DownloadsScreen onOpenMovie={setSelected} onOpenSeries={setSelectedSeries} />
              </ScreenSlot>
            )}
            {route === 'settings' && (
              <ScreenSlot id="settings" active>
                <SettingsScreen
                  onCatalogRefreshed={() => {
                    refreshCreds()
                    // Kept-alive screens hold the old data: remount them.
                    setCatalogEpoch((n) => n + 1)
                  }}
                  onSourceChanged={(catalogCleared) => {
                    refreshCreds()
                    void reloadConnections()
                    if (catalogCleared) setCatalogEpoch((n) => n + 1)
                  }}
                />
              </ScreenSlot>
            )}
          </main>
        </div>
      </div>

      {/* Non-blocking player bar (mpv plays in its own window; navigation stays free). */}
      {playRequest && (
        <PlayerView
          request={playRequest}
          onClose={() => setPlayRequest(null)}
          previous={neighbors.previous}
          next={neighbors.next}
          onEnded={() => {
            // An episode ended: chain the next one (live never "ends").
            const following = playRequest.mediaKind === 'series' ? nextRef.current : null
            if (!following) {
              // TV mode: leave the finished video's black window, back to the app.
              if (tvMode) void api().player.stop()
              return false
            }
            toast.show(`Épisode suivant : ${following.label}`, 'info')
            following.play()
            return true
          }}
        />
      )}

      {/* Recording-vs-playback conflict prompt (driven by the main scheduler). */}
      <ConflictDialog />
      {/* TV mode: due reminders asked inside the app. */}
      <ReminderPrompt onWatch={(r) => openReminderChannel(r.streamId, r.channelName)} />

      {selected && (
        <MovieDetail
          // A movie opened from « Si tu aimes… » is a new page: fresh state,
          // scrolled to the top, no answer of the previous movie applied.
          key={`${selected.sourceId ?? 'default'}:${selected.streamId}`}
          stream={selected}
          onClose={() => setSelected(null)}
          onPlay={handlePlay}
          onOpenMovie={openMovie}
          onPickVersion={setSelected}
        />
      )}

      {selectedSeries && (
        <SeriesDetail
          // Another version is a new page, as for a movie.
          key={`${selectedSeries.sourceId ?? 'default'}:${selectedSeries.seriesId}`}
          series={selectedSeries}
          onPickVersion={setSelectedSeries}
          onClose={() => setSelectedSeries(null)}
          onPlayEpisode={(episode, seriesName, fromStart) =>
            handlePlayEpisode(selectedSeries, episode, seriesName, fromStart)
          }
        />
      )}

      {confirmUpdateAll && (
        <ConfirmUpdateAll
          onCancel={() => setConfirmUpdateAll(false)}
          onConfirm={() => void runUpdateAll()}
        />
      )}

      {feedbackOpen && <FeedbackModal onClose={() => setFeedbackOpen(false)} />}
    </div>
  )
}

/** One screen's slot in <main>: hidden (but kept) when inactive. */
function ScreenSlot({
  id,
  active,
  children
}: {
  id: Route
  active: boolean
  children: ReactElement
}): ReactElement {
  return (
    <div className={active ? 'absolute inset-0' : 'invisible absolute inset-0'} inert={!active}>
      <ScreenActiveContext.Provider value={active}>
        <FocusZone
          focusKey={`screen-${id}`}
          focusable={active}
          preferredChildFocusKey={`${id}-grid`}
          className="h-full"
        >
          {children}
        </FocusZone>
      </ScreenActiveContext.Provider>
    </div>
  )
}

/** "Tout mettre à jour ?" — selection starts on Annuler; Back cancels. */
function ConfirmUpdateAll({
  onCancel,
  onConfirm
}: {
  onCancel: () => void
  onConfirm: () => void
}): ReactElement {
  useReturnFocus()
  useBackHandler(onCancel)
  useEffect(() => {
    setFocus('confirm-update-all-cancel')
  }, [])
  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-6 backdrop-blur-sm"
      onClick={onCancel}
      role="dialog"
      aria-modal="true"
    >
      <FocusZone
        focusKey="confirm-update-all"
        boundary
        className="fade-in w-full max-w-md rounded-2xl border border-white/10 bg-surface-raised p-6 shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <h2 className="text-lg font-semibold text-white">Tout mettre à jour ?</h2>
        <p className="mt-2 text-sm text-gray-400">
          Les catalogues <strong>films</strong>, <strong>séries</strong> et <strong>direct</strong>{' '}
          seront re-téléchargés depuis le fournisseur vers le cache local. L’opération peut durer
          plusieurs minutes.
        </p>
        <div className="mt-5 flex justify-end gap-3">
          <Button focusKey="confirm-update-all-cancel" variant="ghost" onClick={onCancel}>
            Annuler
          </Button>
          <Button variant="primary" onClick={onConfirm}>
            Tout mettre à jour
          </Button>
        </div>
      </FocusZone>
    </div>
  )
}
