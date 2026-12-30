import { useEffect, useRef, useState, type ReactElement } from 'react'
import { IconDownload } from '@renderer/components/ui/icons'
import { Spinner } from '@renderer/components/ui/Spinner'
import type { EpisodeDetail, SeasonDetail, SeriesDetail as Series } from '@shared/types/phoneApi'
import { downloadEpisode, downloadKey, downloadSeason } from '../lib/actions'
import { launch } from '../lib/launch'
import { fmtLength } from '../lib/mine'
import { nav, useNav, type Route } from '../lib/nav'
import { useTitlePage } from '../lib/pageData'
import { isBusy, patch, peek, useSending } from '../lib/resource'
import {
  episodeName,
  episodeRequest,
  openSeries,
  pickSeason,
  proposeEpisode,
  settleVisit,
  type SeriesVisit
} from '../lib/series'
import { usePhone } from '../lib/store'
import { onScreen } from '../lib/target'
import { Button, IconButton } from '../ui/Button'
import { Chips } from '../ui/Chips'
import { EpisodeRow } from '../ui/EpisodeRow'
import { FavoriteButton } from '../ui/FavoriteButton'
import { Frame } from '../ui/Frame'
import { BackHeader, TargetButton } from '../ui/Header'
import { PageState } from '../ui/PageState'
import { PlayBar } from '../ui/PlayBar'
import { VersionChips } from '../ui/VersionChips'

export function SeriesDetail({
  route
}: {
  route: Extract<Route, { page: 'series' }>
}): ReactElement {
  const { episodeId } = route
  const { page, data, error, retry, read } = useTitlePage<Series>('series', route)
  const screen = usePhone((s) => s.target.screen)

  // Ce qui était déjà lu en arrivant peut dater d'avant la dernière lecture.
  const [arrivedWith] = useState(() => peek(page).read)
  /** Gardé avec l'entrée d'historique : une nouvelle visite repart de zéro. */
  const kept = useNav().kept as SeriesVisit | undefined
  const [carried] = useState(kept?.tap)
  // La saison proposée, tenue dès la première réponse depuis qu'on est là : une
  // relecture ne la change pas sous le doigt.
  const [held, setHeld] = useState<number>()
  useEffect(() => {
    if (!data || read === arrivedWith || held !== undefined) return
    const visit = settleVisit(kept ?? {}, carried, data)
    nav.keep(visit)
    setHeld(proposeEpisode(data, episodeId, visit).season)
  }, [data, read, arrivedWith, held, carried, kept, episodeId])
  const { season: shown, episode: current } = data
    ? openSeries(data, episodeId, kept ?? {}, held)
    : { season: undefined, episode: null }
  const series = data && { ...data, sourceId: data.sourceId ?? route.sourceId }

  return (
    <Frame
      top={
        <BackHeader>
          {series && (
            <FavoriteButton
              page={page}
              title={{ kind: 'series', id: series.id, sourceId: series.sourceId }}
              favorite={series.favorite}
              iconOnly
            />
          )}
          <TargetButton />
        </BackHeader>
      }
      bottom={
        series &&
        shown &&
        current && (
          <PlayBar
            request={episodeRequest(series, shown, shown.episodes.indexOf(current))}
            label={`${current.resumeSecs > 0 ? 'Reprendre' : 'Regarder'} l’épisode ${current.episodeNum} ${onScreen(screen)}`}
          />
        )
      }
    >
      {series ? (
        <>
          <About series={series} />
          <VersionChips kind="series" scope={route.scope} versions={series.versions} />
          {series.seasons.length > 1 && shown && (
            <SeasonChips
              seasons={series.seasons}
              value={shown.seasonNumber}
              onChange={(n) => {
                nav.keep({ ...kept, tap: { season: n, auto: pickSeason(series) } })
              }}
            />
          )}
          {shown ? (
            <Season
              key={shown.seasonNumber}
              page={page}
              series={series}
              season={shown}
              current={current}
              reload={retry}
            />
          ) : (
            <p className="px-4 py-6 text-center text-gray-300">Aucun épisode pour le moment.</p>
          )}
        </>
      ) : (
        <PageState error={error} onRetry={retry} />
      )}
    </Frame>
  )
}

function About({ series }: { series: Series }): ReactElement {
  const [open, setOpen] = useState(false)
  const { seasons, genre, rating, year, plot } = series
  const facts = [
    year,
    `${seasons.length} ${seasons.length > 1 ? 'saisons' : 'saison'}`,
    genre?.toLowerCase()
  ]
  return (
    <div className="px-4">
      <h1 className="mb-2 text-[28px] leading-[1.08] font-extrabold hyphens-auto wrap-anywhere">
        {series.title}
      </h1>
      <p className="text-sm wrap-anywhere text-gray-300">
        {facts.filter(Boolean).join(', ')}
        {rating !== null && (
          <>
            {', '}
            <span className="font-semibold text-amber-300">
              ★ {String(rating).replace('.', ',')}
            </span>
          </>
        )}
      </p>
      {series.sourceName && (
        <p className="text-sm wrap-anywhere text-gray-400">Source : {series.sourceName}</p>
      )}
      {plot && (
        <p className={`mt-3 text-[15px] wrap-anywhere text-gray-300 ${open ? '' : 'line-clamp-3'}`}>
          {plot}
        </p>
      )}
      {plot && plot.length > 140 && (
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
          className="min-h-11 text-sm font-semibold text-accent-hover"
        >
          {open ? 'Réduire' : 'Lire la suite'}
        </button>
      )}
    </div>
  )
}

function SeasonChips({
  seasons,
  value,
  onChange
}: {
  seasons: SeasonDetail[]
  value: number
  onChange: (season: number) => void
}): ReactElement {
  const row = useRef<HTMLDivElement>(null)
  // Une saison loin dans la liste est amenée à l'écran, sans toucher à la hauteur.
  useEffect(() => {
    const scroller = row.current!.firstElementChild!
    const chosen = scroller.querySelector<HTMLElement>('[aria-pressed="true"]')!
    const past = chosen.getBoundingClientRect().right - scroller.getBoundingClientRect().right
    if (past > 0) scroller.scrollLeft += past + 16
  }, [value])
  return (
    <div ref={row} className="mt-3.5">
      <Chips
        label="Saison"
        options={seasons.map((s) => ({
          value: String(s.seasonNumber),
          label: `Saison ${s.seasonNumber}`,
          done: s.episodes.length > 0 && s.episodes.every((e) => e.watched) && 'vue'
        }))}
        value={String(value)}
        onChange={(n) => onChange(Number(n))}
      />
    </div>
  )
}

/** Au-delà, télécharger toute la saison se confirme. */
const CONFIRM_ABOVE = 3

function Season({
  page,
  series,
  season,
  current,
  reload
}: {
  page: string
  series: Series
  season: SeasonDetail
  current: EpisodeDetail | null
  reload: () => void
}): ReactElement {
  const { id, sourceId, title } = series
  const { seasonNumber, episodes } = season
  const [confirming, setConfirming] = useState(false)
  useSending()

  const markQueued = (wanted: (e: EpisodeDetail) => boolean): void =>
    patch<Series>(page, (data) => ({
      ...data,
      seasons: data.seasons.map((s) =>
        s.seasonNumber === seasonNumber
          ? {
              ...s,
              episodes: s.episodes.map((e) => (wanted(e) && !e.local ? { ...e, queued: true } : e))
            }
          : s
      )
    }))

  return (
    <div className="mt-2">
      <SeasonDownload
        season={season}
        sending={isBusy(downloadKey('season', `${id}:${seasonNumber}`, sourceId))}
        confirming={confirming}
        onAsk={setConfirming}
        onDownload={() => {
          setConfirming(false)
          void downloadSeason(page, id, seasonNumber, sourceId, () => markQueued(() => true)).then(
            // Un refus en cours de route a pu en mettre une partie en file.
            reload
          )
        }}
      />
      {episodes.map((e, i) => (
        <EpisodeRow
          key={e.id}
          number={e.episodeNum}
          name={episodeName(e.title, title, e.episodeNum)}
          detail={episodeDetail(e)}
          seen={e.watched}
          current={e === current}
          onPlay={() => void launch(episodeRequest(series, season, i))}
          onOtherScreen={() => nav.openSheet('target', { play: episodeRequest(series, season, i) })}
          trailing={
            <EpisodeDownload
              episode={e}
              name={episodeName(e.title, title, e.episodeNum)}
              sending={isBusy(downloadKey('episode', e.id, sourceId))}
              onDownload={() =>
                void downloadEpisode(page, id, e.id, sourceId, () =>
                  markQueued((x) => x.id === e.id)
                )
              }
            />
          }
        />
      ))}
    </div>
  )
}

function episodeDetail({ watched, resumeSecs, durationSecs }: EpisodeDetail): string {
  const length = fmtLength(durationSecs)
  if (resumeSecs > 0) {
    const left = durationSecs ? fmtLength(durationSecs - resumeSecs) : ''
    return left ? `Il reste ${left}` : 'Commencé'
  }
  return [watched && 'Vu', length].filter(Boolean).join(', ')
}

function EpisodeDownload({
  episode: { episodeNum, local, queued },
  name,
  sending,
  onDownload
}: {
  episode: EpisodeDetail
  name: string
  sending: boolean
  onDownload: () => void
}): ReactElement {
  const which = `l’épisode ${episodeNum}, ${name}`
  if (local || queued) {
    return (
      <p
        className={`w-14 flex-none text-center text-xs leading-tight font-semibold ${local ? 'text-emerald-400' : 'text-amber-300'}`}
      >
        {local ? 'Sur le PC' : 'En file'}
        <span className="sr-only"> : {which}</span>
      </p>
    )
  }
  return (
    <span className="flex w-14 flex-none justify-center">
      <IconButton
        label={sending ? `Envoi de ${which}` : `Télécharger ${which}`}
        disabled={sending}
        onClick={onDownload}
        className="bg-surface-overlay"
      >
        {sending ? <Spinner size={20} /> : <IconDownload size={22} strokeWidth={2} />}
      </IconButton>
    </span>
  )
}

function SeasonDownload({
  season: { seasonNumber, episodes },
  sending,
  confirming,
  onAsk,
  onDownload
}: {
  season: SeasonDetail
  sending: boolean
  confirming: boolean
  onAsk: (confirming: boolean) => void
  onDownload: () => void
}): ReactElement {
  const remaining = episodes.filter((e) => !e.local && !e.queued).length
  if (remaining === 0) {
    return (
      <p className="px-4 py-2 text-[13px] text-gray-400">
        Saison {seasonNumber} : tout est sur le PC ou en file.
      </p>
    )
  }
  if (confirming) {
    return (
      <Confirmation remaining={remaining} onConfirm={onDownload} onCancel={() => onAsk(false)} />
    )
  }
  return (
    <button
      type="button"
      disabled={sending}
      onClick={() => (remaining > CONFIRM_ABOVE ? onAsk(true) : onDownload())}
      className="mx-4 flex min-h-11 items-center gap-2 text-left text-sm font-semibold text-gray-300 disabled:opacity-60"
    >
      <IconDownload size={18} className="flex-none" />
      {sending
        ? 'Envoi…'
        : `Télécharger la saison ${seasonNumber} (${remaining} ${remaining > 1 ? 'épisodes' : 'épisode'})`}
    </button>
  )
}

function Confirmation({
  remaining,
  onConfirm,
  onCancel
}: {
  remaining: number
  onConfirm: () => void
  onCancel: () => void
}): ReactElement {
  const box = useRef<HTMLDivElement>(null)
  // Sous le grand bouton d'un téléphone couché, elle resterait cachée. Une seule
  // fois : ensuite, la page reste là où on la fait défiler.
  useEffect(() => {
    // Sans rien rendre : Chromium rend une promesse, que React prendrait pour un nettoyage.
    box.current!.scrollIntoView({ block: 'nearest' })
  }, [])
  return (
    <div
      ref={box}
      role="group"
      aria-label="Confirmation"
      className="flex flex-wrap items-center gap-2 px-4 py-1"
    >
      <p className="min-w-0 basis-full text-sm font-semibold">Télécharger {remaining} épisodes ?</p>
      <Button onClick={onConfirm}>Télécharger</Button>
      <Button tone="secondary" onClick={onCancel}>
        Annuler
      </Button>
    </div>
  )
}
