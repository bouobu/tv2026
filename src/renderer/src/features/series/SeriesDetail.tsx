import { useCallback, useEffect, useMemo, useRef, useState, type ReactElement } from 'react'
import { displayName } from '@shared/displayName'
import { setFocus } from '@noriginmedia/norigin-spatial-navigation'
import type { Episode, SeriesInfo, SeriesStream } from '@shared/index'
import { api, describeError, unwrap } from '../../lib/ipc'
import { FocusZone, useBackHandler, useReturnFocus } from '../../lib/remote/focus'
import { useDownloads } from '../../lib/downloads'
import { useToast } from '../../lib/toast'
import { useProgress } from '../../lib/progress'
import { resumeStart } from '@shared/index'
import { WatchProgressBar } from '../progress/ProgressBar'
import {
  Button,
  Poster,
  Spinner,
  ErrorState,
  IconDownload,
  IconPlay,
  IconStar,
  IconX,
  IconCheck,
  FocusButton,
  cn
} from '../../components/ui'
import { formatClock, formatDuration, formatRating } from '../../lib/format'
import { FavoriteButton } from '../favorites/FavoriteButton'
import { SourceBadge } from '../../components/SourceScopeBar'
import { VersionPicker, useTitleVersions } from '../../components/VersionPicker'
import { useConnections } from '../../lib/connections'

type DlState = 'done' | 'queued' | null

const QUEUED: ReadonlySet<string> = new Set(['queued', 'downloading', 'paused', 'retrying'])

/** Minutes left of a started episode, e.g. « 23 min restantes ». */
function remainingLabel(positionSecs: number, durationSecs: number | null | undefined): string {
  if (!durationSecs || durationSecs <= positionSecs) return 'En cours'
  const min = Math.max(1, Math.round((durationSecs - positionSecs) / 60))
  return `En cours · ${min} min restante${min > 1 ? 's' : ''}`
}

/** "S01E04" tag from a season/episode pair. */
function tag(season: number, episodeNum: number): string {
  const p = (n: number): string => n.toString().padStart(2, '0')
  return `S${p(season)}E${p(episodeNum)}`
}

export function SeriesDetail({
  series,
  onClose,
  onPlayEpisode,
  onPickVersion
}: {
  series: SeriesStream
  onClose: () => void
  /** `fromStart` ignores the saved position (default: resume). */
  onPlayEpisode: (episode: Episode, seriesName: string, fromStart?: boolean) => void
  /** Open this page on another copy of the title. */
  onPickVersion: (series: SeriesStream) => void
}): ReactElement {
  const { add, downloadedStreamIds, items: downloadItems } = useDownloads()
  const progressStore = useProgress()
  const toast = useToast()
  const { scope, masterId } = useConnections()
  const versions = useTitleVersions(
    () => api().series.versions(series.seriesId, series.sourceId, scope),
    `${scope}|${series.sourceId ?? ''}|${series.seriesId}`
  )
  const [info, setInfo] = useState<SeriesInfo | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [selectedSeason, setSelectedSeason] = useState<number | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  const [busyEpisodeId, setBusyEpisodeId] = useState<number | null>(null)
  /** Scope of an in-flight bulk enqueue ('season' | 'all'), or null when idle. */
  const [bulkBusy, setBulkBusy] = useState<'season' | 'all' | null>(null)

  const load = useCallback(() => {
    setLoading(true)
    setError(null)
    api()
      .series.getInfo(series.seriesId, series.sourceId)
      .then((r) => {
        const data = unwrap(r)
        setInfo(data)
        setSelectedSeason(data.seasons[0]?.seasonNumber ?? null)
      })
      .catch((e) => setError(describeError(e)))
      .finally(() => setLoading(false))
  }, [series.seriesId, series.sourceId])

  useEffect(() => {
    load()
  }, [load])

  // Back (Escape, remote) closes: the remote-control runtime handles the key.
  useBackHandler(onClose)

  const title = info?.name || series.name
  const rating = info?.rating ?? series.rating
  const poster = info?.cover ?? series.cover
  // Poster, series and numbers kept with a queued episode, for the Bibliothèque.
  const episodeLibraryInfo = useCallback(
    (ep: Episode) => ({
      image: poster ?? null,
      seriesId: series.seriesId,
      seriesName: title,
      season: ep.season,
      episodeNum: ep.episodeNum
    }),
    [poster, series.seriesId, title]
  )
  const backdrop = info?.backdropUrls?.[0] ?? null
  const season = useMemo(
    () => info?.seasons.find((s) => s.seasonNumber === selectedSeason) ?? null,
    [info, selectedSeason]
  )

  // Remote control: the selection stays in the page and starts on the episode
  // to resume (else the first one); it goes back to the series card on close.
  useReturnFocus()
  useEffect(() => {
    setFocus('series-detail')
  }, [])
  const placedSelection = useRef(false)
  useEffect(() => {
    if (placedSelection.current || !season || season.episodes.length === 0) return
    placedSelection.current = true
    const resume = season.episodes.find(
      (ep) => resumeStart(progressStore.get('series', ep.episodeId, series.sourceId)) != null
    )
    const target = resume ?? season.episodes[0]
    if (target) setFocus(`series-ep-${target.episodeId}`)
  }, [season, progressStore, series.sourceId])

  const handleDownloadEpisode = useCallback(
    async (ep: Episode) => {
      setBusyEpisodeId(ep.episodeId)
      setActionError(null)
      try {
        await add({
          sourceId: series.sourceId,
          streamId: ep.episodeId,
          kind: 'series',
          name: `${title} ${tag(ep.season, ep.episodeNum)}`,
          containerExtension: ep.containerExtension,
          ...episodeLibraryInfo(ep)
        })
      } catch (e) {
        setActionError(describeError(e))
      } finally {
        setBusyEpisodeId(null)
      }
    },
    [add, title, series.sourceId, episodeLibraryInfo]
  )

  // Enqueue every episode in `episodes` that isn't already downloaded or queued.
  // The download engine processes them sequentially (single connection). `scope`
  // drives which button shows a spinner.
  const enqueueEpisodes = useCallback(
    async (episodes: Episode[], scope: 'season' | 'all', scopeLabel: string) => {
      const pending = episodes.filter((ep) => !downloadedStreamIds.has(ep.episodeId))
      if (pending.length === 0) {
        toast.show(`${scopeLabel} : déjà téléchargé ou dans la file.`, 'info')
        return
      }
      setBulkBusy(scope)
      setActionError(null)
      let added = 0
      try {
        for (const ep of pending) {
          await add({
            sourceId: series.sourceId,
            streamId: ep.episodeId,
            kind: 'series',
            name: `${title} ${tag(ep.season, ep.episodeNum)}`,
            containerExtension: ep.containerExtension,
            ...episodeLibraryInfo(ep)
          })
          added++
        }
        const s = added > 1 ? 's' : ''
        toast.show(`${added} épisode${s} ajouté${s} à la file (${scopeLabel}).`, 'success')
      } catch (e) {
        setActionError(describeError(e))
        if (added > 0) toast.show(`${added} épisode(s) ajouté(s) avant l’erreur.`, 'info')
      } finally {
        setBulkBusy(null)
      }
    },
    [add, downloadedStreamIds, title, series.sourceId, toast, episodeLibraryInfo]
  )

  /** Count of not-yet-downloaded/queued episodes in a list (for button labels). */
  const pendingCount = useCallback(
    (episodes: Episode[]): number =>
      episodes.filter((ep) => !downloadedStreamIds.has(ep.episodeId)).length,
    [downloadedStreamIds]
  )

  const allEpisodes = useMemo(() => (info?.seasons ?? []).flatMap((s) => s.episodes), [info])

  // Completed vs still in the queue (downloadedStreamIds mixes both).
  const dlStateOf = useMemo(() => {
    const byId = new Map<number, string>()
    for (const it of downloadItems) if (it.kind === 'series') byId.set(it.streamId, it.status)
    return (id: number): DlState => {
      const st = byId.get(id)
      if (st === 'completed') return 'done'
      if (st && QUEUED.has(st)) return 'queued'
      return downloadedStreamIds.has(id) ? 'done' : null
    }
  }, [downloadItems, downloadedStreamIds])

  // Episode to resume (any season), else the first one not watched yet.
  const current = useMemo(() => {
    const started = allEpisodes.find(
      (ep) => resumeStart(progressStore.get('series', ep.episodeId, series.sourceId)) != null
    )
    return (
      started ??
      allEpisodes.find(
        (ep) => progressStore.get('series', ep.episodeId, series.sourceId)?.watched !== true
      ) ??
      null
    )
  }, [allEpisodes, progressStore, series.sourceId])
  const currentResumes =
    current != null &&
    resumeStart(progressStore.get('series', current.episodeId, series.sourceId)) != null

  const year = info?.year ?? series.year
  const meta = [
    'Série',
    info ? `${info.seasons.length} saison${info.seasons.length > 1 ? 's' : ''}` : null,
    info?.genre,
    year
  ]
    .filter(Boolean)
    .join(' · ')

  return (
    <div
      className="fixed inset-0 z-40 flex justify-center bg-black/70 p-0 backdrop-blur-sm sm:p-6"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label={displayName(title)}
    >
      <FocusZone
        focusKey="series-detail"
        boundary
        className="fade-in relative h-full w-full max-w-5xl overflow-y-auto rounded-none border-gray-800 bg-surface shadow-2xl sm:h-auto sm:max-h-[92vh] sm:rounded-2xl sm:border"
        onClick={(e) => e.stopPropagation()}
      >
        <FocusButton
          type="button"
          onClick={onClose}
          className="absolute right-4 top-4 z-10 rounded-full bg-gray-950/80 p-2 text-gray-200 transition-colors hover:bg-gray-950 hover:text-white"
          aria-label="Fermer"
        >
          <IconX size={18} />
        </FocusButton>

        <div className="flex flex-col gap-8 p-5 sm:p-8">
          {/* Hero */}
          <section className="relative flex flex-wrap gap-8 overflow-hidden rounded-2xl border border-gray-800 bg-surface-raised p-6 sm:p-8">
            {backdrop && (
              <img
                src={backdrop}
                alt=""
                className="pointer-events-none absolute inset-0 h-full w-full object-cover opacity-15"
                loading="lazy"
              />
            )}
            <div className="relative hidden aspect-[2/3] w-[200px] shrink-0 overflow-hidden rounded-xl shadow-poster sm:block">
              <Poster src={poster} alt={displayName(title)} className="h-full w-full" />
            </div>
            <div className="relative flex min-w-0 flex-1 basis-[420px] flex-col gap-3.5">
              {rating != null && rating > 0 && (
                <div className="flex flex-wrap gap-2">
                  <span
                    className="inline-flex items-center gap-1 rounded-md bg-amber-900 px-2 py-1 text-xs font-semibold text-amber-300"
                    title="Note du fournisseur"
                  >
                    <IconStar size={12} /> {formatRating(rating)}
                  </span>
                </div>
              )}
              <div className="flex flex-wrap items-center gap-3">
                <h2 className="text-4xl font-extrabold leading-tight text-white sm:text-[44px]">
                  {displayName(title)}
                </h2>
                <SourceBadge sourceId={series.sourceId} />
              </div>
              <p className="text-sm text-gray-300">{meta}</p>
              <VersionPicker
                versions={versions}
                isCurrent={(v) =>
                  v.seriesId === series.seriesId && v.sourceId === (series.sourceId ?? masterId)
                }
                onPick={onPickVersion}
                markOf={(v) =>
                  progressStore.startedSeries(v.seriesId, v.sourceId ?? masterId)
                    ? 'commencée'
                    : null
                }
              />
              {info?.plot && (
                <p className="max-w-2xl text-[15px] leading-relaxed text-gray-300">{info.plot}</p>
              )}
              <div className="mt-1 flex flex-wrap items-center gap-3">
                {current && (
                  <Button
                    focusKey="series-hero-play"
                    variant="primary"
                    icon={<IconPlay size={18} />}
                    onClick={() => onPlayEpisode(current, title)}
                    className="h-12 rounded-xl px-6"
                  >
                    {currentResumes ? 'Reprendre' : 'Lire'} S{current.season} · É
                    {current.episodeNum}
                  </Button>
                )}
                {info && season && (
                  <Button
                    variant="secondary"
                    icon={<IconDownload size={16} />}
                    loading={bulkBusy === 'season'}
                    disabled={bulkBusy !== null || pendingCount(season.episodes) === 0}
                    onClick={() =>
                      void enqueueEpisodes(
                        season.episodes,
                        'season',
                        `Saison ${season.seasonNumber}`
                      )
                    }
                    className="h-12 rounded-xl"
                  >
                    {pendingCount(season.episodes) === 0
                      ? 'Saison déjà dans la file'
                      : `Télécharger la saison (${pendingCount(season.episodes)})`}
                  </Button>
                )}
                {info && info.seasons.length > 1 && (
                  <Button
                    variant="ghost"
                    icon={<IconDownload size={16} />}
                    loading={bulkBusy === 'all'}
                    disabled={bulkBusy !== null || pendingCount(allEpisodes) === 0}
                    onClick={() => void enqueueEpisodes(allEpisodes, 'all', 'Toutes les saisons')}
                    className="h-12 rounded-xl"
                  >
                    {pendingCount(allEpisodes) === 0
                      ? 'Tout est dans la file'
                      : `Toutes les saisons (${pendingCount(allEpisodes)})`}
                  </Button>
                )}
                <FavoriteButton
                  size="md"
                  req={{
                    sourceId: series.sourceId,
                    kind: 'series',
                    itemId: series.seriesId,
                    name: title,
                    image: poster,
                    containerExtension: null,
                    categoryId: series.categoryId
                  }}
                />
              </div>
            </div>
          </section>

          {loading ? (
            <div className="flex items-center gap-2 py-6 text-gray-400">
              <Spinner size={16} /> Chargement des épisodes…
            </div>
          ) : error ? (
            <ErrorState message={error} onRetry={load} retryLabel="Réessayer" />
          ) : (
            <section className="flex flex-col gap-4" aria-label="Épisodes">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <h3 className="font-display text-2xl font-extrabold">Épisodes</h3>
                {info && info.seasons.length > 0 && (
                  <div
                    role="tablist"
                    aria-label="Saisons"
                    className="flex flex-wrap gap-1.5 rounded-2xl border border-gray-800 bg-surface-raised p-1"
                  >
                    {info.seasons.map((s) => {
                      const selected = s.seasonNumber === selectedSeason
                      return (
                        <FocusButton
                          key={s.seasonNumber}
                          type="button"
                          role="tab"
                          aria-selected={selected}
                          onClick={() => setSelectedSeason(s.seasonNumber)}
                          className={cn(
                            'min-h-[38px] rounded-xl px-4 text-sm transition-colors',
                            selected
                              ? 'bg-gray-100 font-semibold text-gray-950'
                              : 'text-gray-300 hover:bg-white/[0.06] hover:text-white'
                          )}
                        >
                          Saison {s.seasonNumber}
                        </FocusButton>
                      )
                    })}
                  </div>
                )}
              </div>

              {actionError && <p className="text-sm text-red-300">{actionError}</p>}

              <ul className="flex flex-col gap-2.5">
                {(season?.episodes ?? []).map((ep) => {
                  const dl = dlStateOf(ep.episodeId)
                  const watchProgress = progressStore.get('series', ep.episodeId, series.sourceId)
                  const resumeAt = resumeStart(watchProgress)
                  const watched = watchProgress?.watched === true
                  const isCurrent = current?.episodeId === ep.episodeId
                  const state =
                    resumeAt != null
                      ? {
                          label: remainingLabel(
                            watchProgress?.positionSecs ?? 0,
                            watchProgress?.durationSecs ?? ep.durationSecs
                          ),
                          cls: 'text-accent-hover'
                        }
                      : watched
                        ? { label: 'Vu', cls: 'text-gray-400' }
                        : dl === 'done'
                          ? { label: 'Téléchargé · hors-ligne', cls: 'text-emerald-300' }
                          : dl === 'queued'
                            ? { label: 'Dans la file de téléchargement', cls: 'text-gray-300' }
                            : {
                                label:
                                  ep.durationSecs != null && ep.durationSecs > 0
                                    ? formatDuration(ep.durationSecs)
                                    : tag(ep.season, ep.episodeNum),
                                cls: 'text-gray-300'
                              }
                  return (
                    <li
                      key={ep.episodeId}
                      aria-current={isCurrent ? 'true' : undefined}
                      className={cn(
                        'flex flex-wrap items-center gap-5 rounded-2xl border p-3.5',
                        isCurrent
                          ? 'border-accent/40 bg-surface-overlay'
                          : 'border-gray-800 bg-surface-raised'
                      )}
                    >
                      <div className="relative hidden aspect-video w-40 shrink-0 overflow-hidden rounded-xl bg-gray-800 sm:block">
                        {ep.image && (
                          <img
                            src={ep.image}
                            alt=""
                            className="h-full w-full object-cover"
                            loading="lazy"
                          />
                        )}
                        <WatchProgressBar
                          progress={watchProgress}
                          className="absolute inset-x-2 bottom-2 bg-gray-950"
                        />
                      </div>
                      <div className="flex min-w-0 flex-1 basis-64 flex-col gap-1">
                        <span className={cn('text-xs font-semibold', state.cls)}>
                          {state.label}
                          {resumeAt != null && (
                            <span className="font-normal text-gray-400">
                              {' '}
                              · arrêté à {formatClock(watchProgress?.positionSecs)}
                            </span>
                          )}
                        </span>
                        <span className="truncate text-base font-semibold text-gray-100">
                          {ep.episodeNum}. {ep.title}
                        </span>
                        {ep.plot && (
                          <span className="line-clamp-2 text-[13px] leading-normal text-gray-400">
                            {ep.plot}
                          </span>
                        )}
                      </div>
                      <div className="flex shrink-0 items-center gap-2">
                        <FocusButton
                          type="button"
                          onClick={() =>
                            void progressStore.setWatched({
                              sourceId: series.sourceId,
                              kind: 'series',
                              itemId: ep.episodeId,
                              watched: !watched,
                              name: `${title} ${tag(ep.season, ep.episodeNum)}`,
                              image: ep.image ?? series.cover,
                              containerExtension: ep.containerExtension,
                              seriesId: series.seriesId
                            })
                          }
                          title={watched ? 'Marquer comme non vu' : 'Marquer comme vu'}
                          aria-label={watched ? 'Marquer comme non vu' : 'Marquer comme vu'}
                          aria-pressed={watched}
                          className={cn(
                            'flex h-11 items-center gap-1 rounded-xl px-3 text-xs transition-colors',
                            watched
                              ? 'bg-emerald-900 text-emerald-300 hover:bg-emerald-800'
                              : 'border border-gray-700 text-gray-400 hover:text-gray-100'
                          )}
                        >
                          <IconCheck size={14} /> {watched ? 'Vu' : ''}
                        </FocusButton>
                        {resumeAt != null && (
                          <Button
                            size="sm"
                            variant="ghost"
                            title="Relire depuis le début"
                            onClick={() => onPlayEpisode(ep, title, true)}
                          >
                            Début
                          </Button>
                        )}
                        <FocusButton
                          focusKey={`series-ep-${ep.episodeId}`}
                          type="button"
                          onClick={() => onPlayEpisode(ep, title)}
                          title={resumeAt != null ? 'Reprendre l’épisode' : 'Lire l’épisode'}
                          aria-label={`${resumeAt != null ? 'Reprendre' : 'Lire'} l’épisode ${ep.episodeNum}`}
                          className="flex h-11 w-11 items-center justify-center rounded-xl bg-accent text-accent-fg transition-colors hover:bg-accent-hover"
                        >
                          <IconPlay size={16} />
                        </FocusButton>
                        {dl ? (
                          <span
                            className={cn(
                              'flex h-11 w-11 items-center justify-center rounded-xl border border-gray-700',
                              dl === 'done' ? 'text-emerald-300' : 'text-gray-400'
                            )}
                            title={dl === 'done' ? 'Téléchargé' : 'Dans la file'}
                            aria-label={dl === 'done' ? 'Téléchargé' : 'Dans la file'}
                            role="img"
                          >
                            <IconCheck size={16} />
                          </span>
                        ) : (
                          <FocusButton
                            type="button"
                            disabled={bulkBusy !== null || busyEpisodeId === ep.episodeId}
                            onClick={() => void handleDownloadEpisode(ep)}
                            title="Télécharger l’épisode"
                            aria-label={`Télécharger l’épisode ${ep.episodeNum}`}
                            className="flex h-11 w-11 items-center justify-center rounded-xl border border-gray-700 text-gray-100 transition-colors hover:border-gray-500 disabled:opacity-40"
                          >
                            {busyEpisodeId === ep.episodeId ? (
                              <Spinner size={14} />
                            ) : (
                              <IconDownload size={16} />
                            )}
                          </FocusButton>
                        )}
                      </div>
                    </li>
                  )
                })}
                {season && season.episodes.length === 0 && (
                  <li className="py-6 text-center text-sm text-gray-400">
                    Aucun épisode dans cette saison.
                  </li>
                )}
              </ul>
            </section>
          )}
        </div>
      </FocusZone>
    </div>
  )
}
