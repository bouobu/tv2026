/**
 * Accueil « Pour toi » — answers « je regarde quoi ? » in one click:
 *   1. the last thing started (big « Reprendre » panel),
 *   2. « Continuer » (other titles in progress),
 *   3. « Recommandé pour toi » (local recommendations, each with its reason and
 *      a « Pas intéressé » button),
 *   4. « En direct maintenant » (recently watched channels, with what is on air).
 */
import { useCallback, useEffect, useMemo, useState, type ReactElement, type ReactNode } from 'react'
import { displayName, titleOf } from '@shared/displayName'
import type {
  EpgEntry,
  LiveStream,
  RecoItem,
  SeriesStream,
  VodStream,
  WatchProgress
} from '@shared/index'
import { api, unwrap } from '../../lib/ipc'
import { useProgress } from '../../lib/progress'
import { useConnections } from '../../lib/connections'
import { useToast } from '../../lib/toast'
import { useFocusItem, FocusZone, useFocusWhenReady } from '../../lib/remote/focus'
import { FocusButton, Poster, cn, IconPlay, IconStar, IconX } from '../../components/ui'

type Filter = 'all' | 'movie' | 'series'

export function HomeScreen({
  onResume,
  onOpenMovie,
  onOpenSeries,
  onPlayChannel,
  onSeeLive
}: {
  onResume: (p: WatchProgress) => void
  onOpenMovie: (s: VodStream) => void
  onOpenSeries: (s: SeriesStream) => void
  onPlayChannel: (c: LiveStream) => void
  onSeeLive: () => void
}): ReactElement {
  const progress = useProgress()
  const toast = useToast()
  const { scope } = useConnections()
  const [reco, setReco] = useState<RecoItem[] | null>(null)
  const [filter, setFilter] = useState<Filter>('all')

  const continueItems = useMemo(
    () =>
      [...progress.inProgress('movie'), ...progress.inProgress('series')].sort(
        (a, b) => b.updatedAt - a.updatedAt
      ),
    [progress]
  )
  const hero = continueItems[0] ?? null
  const others = continueItems.slice(1, 9)
  const channels = progress.recentChannels.slice(0, 6)

  // Recompute when history changes (a title watched no longer gets suggested).
  const historyStamp = continueItems.length + ':' + (hero?.updatedAt ?? 0)
  useEffect(() => {
    let alive = true
    api()
      .reco.forYou({
        limit: 24,
        sourceScope: scope,
        // « Films » / « Séries »: ask for that kind, not a slice of a mixed list.
        ...(filter === 'all' ? {} : { kind: filter })
      })
      .then((r) => {
        if (alive) setReco(unwrap(r))
      })
      .catch(() => {
        if (alive) setReco([])
      })
    return () => {
      alive = false
    }
  }, [historyStamp, scope, filter])

  const dismiss = useCallback(
    (item: RecoItem) => {
      setReco((cur) => cur?.filter((i) => !sameReco(i, item)) ?? cur)
      void api()
        .reco.dismiss(item.kind, item.itemId, item.sourceId)
        .then(() => toast.show(`« ${titleOf(item)} » ne sera plus proposé.`))
        .catch(() => {})
    },
    [toast]
  )

  const shown = (reco ?? []).filter((i) => filter === 'all' || i.kind === filter).slice(0, 12)
  useFocusWhenReady(hero ? 'home-hero-play' : 'home-reco-0', reco != null, 'home')

  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto flex max-w-[1600px] flex-col gap-10 px-8 py-7">
        {hero ? (
          <HeroResume item={hero} onResume={onResume} />
        ) : (
          <section className="rounded-2xl border border-gray-800 bg-surface-raised p-8">
            <h1 className="text-3xl font-extrabold">
              {new Date().getHours() >= 18 || new Date().getHours() < 5 ? 'Bonsoir.' : 'Bonjour.'}
            </h1>
            <p className="mt-2 max-w-xl text-gray-300">
              Lance un film ou une série : il apparaîtra ici pour que tu le reprennes en un clic, et
              les recommandations s’affineront avec ce que tu regardes.
            </p>
          </section>
        )}

        {others.length > 0 && (
          <Row title="Continuer">
            <div className="grid grid-cols-[repeat(auto-fill,minmax(220px,1fr))] gap-4">
              {others.map((p) => (
                <ContinueCard
                  key={`${p.sourceId}:${p.kind}:${p.itemId}`}
                  item={p}
                  onResume={onResume}
                />
              ))}
            </div>
          </Row>
        )}

        <Row
          title="Recommandé pour toi"
          subtitle="D’après ton historique, tes favoris et les catégories que tu regardes — calculé sur ce PC."
          aside={
            <div
              className="flex flex-wrap gap-2"
              role="group"
              aria-label="Filtrer les recommandations"
            >
              {(
                [
                  ['all', 'Tout'],
                  ['movie', 'Films'],
                  ['series', 'Séries']
                ] as const
              ).map(([v, label]) => (
                <Chip key={v} active={filter === v} onClick={() => setFilter(v)}>
                  {label}
                </Chip>
              ))}
            </div>
          }
        >
          {reco == null ? (
            <div className="grid grid-cols-[repeat(auto-fill,minmax(150px,1fr))] gap-5">
              {Array.from({ length: 6 }, (_, i) => (
                <div key={i} className="shimmer aspect-[2/3] rounded-xl" />
              ))}
            </div>
          ) : shown.length === 0 ? (
            <p className="text-sm text-gray-400">
              Pas encore de suggestion : mets à jour le catalogue, ou regarde quelques titres.
            </p>
          ) : (
            <div className="grid grid-cols-[repeat(auto-fill,minmax(150px,1fr))] gap-5">
              {shown.map((item, i) => (
                <RecoCard
                  key={`${item.sourceId}:${item.kind}:${item.itemId}`}
                  item={item}
                  focusKey={`home-reco-${i}`}
                  onOpen={() =>
                    item.kind === 'movie'
                      ? onOpenMovie(recoToVod(item))
                      : onOpenSeries(recoToSeries(item))
                  }
                  onDismiss={() => dismiss(item)}
                />
              ))}
            </div>
          )}
        </Row>

        {channels.length > 0 && (
          <Row
            title="En direct maintenant"
            aside={
              <FocusButton
                focusKey="home-guide"
                type="button"
                onClick={onSeeLive}
                className="rounded-md px-1 text-sm text-accent-hover hover:underline data-[remote-focus=true]:underline"
              >
                Guide TV complet
              </FocusButton>
            }
          >
            <div className="grid grid-cols-[repeat(auto-fill,minmax(260px,1fr))] gap-4">
              {channels.map((c) => (
                <LiveCard key={c.itemId} channel={c} onPlay={onPlayChannel} />
              ))}
            </div>
          </Row>
        )}
      </div>
    </div>
  )
}

// ---------------------------------------------------------------------------

function Row({
  title,
  subtitle,
  aside,
  children
}: {
  title: string
  subtitle?: string
  aside?: ReactNode
  children: ReactNode
}): ReactElement {
  return (
    <section className="flex flex-col gap-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 className="text-2xl font-extrabold">{title}</h2>
          {subtitle && <p className="mt-1 text-sm text-gray-400">{subtitle}</p>}
        </div>
        {aside}
      </div>
      {children}
    </section>
  )
}

function Chip({
  active,
  onClick,
  children
}: {
  active: boolean
  onClick: () => void
  children: ReactNode
}): ReactElement {
  const { ref, itemProps } = useFocusItem<HTMLButtonElement>()
  return (
    <button
      ref={ref}
      {...itemProps}
      type="button"
      aria-pressed={active}
      onClick={onClick}
      className={cn(
        'h-9 rounded-full px-4 text-sm font-medium transition-colors',
        active
          ? 'bg-gray-100 text-gray-950'
          : 'border border-gray-700 text-gray-300 hover:border-gray-500 hover:text-gray-100'
      )}
    >
      {children}
    </button>
  )
}

function remainingLabel(p: WatchProgress): string | null {
  if (p.durationSecs == null || p.durationSecs <= p.positionSecs) return null
  const min = Math.max(1, Math.round((p.durationSecs - p.positionSecs) / 60))
  return min >= 60
    ? `il reste ${Math.floor(min / 60)} h ${String(min % 60).padStart(2, '0')}`
    : `il reste ${min} min`
}

function ratio(p: WatchProgress): number {
  return p.durationSecs ? Math.min(1, p.positionSecs / p.durationSecs) : 0
}

function HeroResume({
  item,
  onResume
}: {
  item: WatchProgress
  onResume: (p: WatchProgress) => void
}): ReactElement {
  const { ref, itemProps } = useFocusItem<HTMLButtonElement>({ focusKey: 'home-hero-play' })
  const left = remainingLabel(item)
  return (
    <FocusZone focusKey="home-hero">
      <section className="flex flex-wrap items-stretch gap-8 rounded-2xl border border-gray-800 bg-surface-raised p-8">
        <div className="flex min-w-[320px] flex-1 flex-col justify-center gap-4">
          <span className="text-xs font-semibold uppercase tracking-[0.1em] text-accent-hover">
            Reprendre où tu t’es arrêté
          </span>
          <h1 className="text-4xl font-extrabold leading-tight">{titleOf(item)}</h1>
          {left && <p className="text-gray-300">{left}</p>}
          <div className="h-1.5 max-w-md overflow-hidden rounded-full bg-gray-800">
            <div
              className="h-full rounded-full bg-accent"
              style={{ width: `${Math.round(ratio(item) * 100)}%` }}
            />
          </div>
          <div className="mt-2">
            <button
              ref={ref}
              {...itemProps}
              type="button"
              onClick={() => onResume(item)}
              className="inline-flex h-12 items-center gap-2 rounded-xl bg-accent px-6 font-semibold text-accent-fg transition-colors hover:bg-accent-hover"
            >
              <IconPlay size={18} /> Reprendre
            </button>
          </div>
        </div>
        <div className="hidden aspect-[2/3] w-44 shrink-0 overflow-hidden rounded-xl md:block">
          <Poster src={item.image} alt={titleOf(item)} className="h-full w-full" />
        </div>
      </section>
    </FocusZone>
  )
}

function ContinueCard({
  item,
  onResume
}: {
  item: WatchProgress
  onResume: (p: WatchProgress) => void
}): ReactElement {
  const { ref, itemProps } = useFocusItem<HTMLButtonElement>()
  const left = remainingLabel(item)
  return (
    <button
      ref={ref}
      {...itemProps}
      type="button"
      onClick={() => onResume(item)}
      title={`Reprendre ${titleOf(item)}`}
      className="remote-card group flex items-center gap-3 rounded-xl border border-gray-800 bg-surface-raised p-3 text-left transition-colors hover:border-gray-600"
    >
      <span className="block h-20 w-14 shrink-0 overflow-hidden rounded-lg">
        <Poster src={item.image} alt="" className="h-full w-full" />
      </span>
      <span className="flex min-w-0 flex-1 flex-col gap-2">
        <span className="truncate text-sm font-semibold text-gray-100">{titleOf(item)}</span>
        <span className="h-1 overflow-hidden rounded-full bg-gray-800">
          <span
            className="block h-full bg-accent"
            style={{ width: `${Math.round(ratio(item) * 100)}%` }}
          />
        </span>
        {left && <span className="text-xs text-gray-400">{left}</span>}
      </span>
    </button>
  )
}

function RecoCard({
  item,
  focusKey,
  onOpen,
  onDismiss
}: {
  item: RecoItem
  focusKey: string
  onOpen: () => void
  onDismiss: () => void
}): ReactElement {
  const { ref, itemProps } = useFocusItem<HTMLButtonElement>({ focusKey })
  const name = titleOf(item)
  const meta = [item.kind === 'movie' ? 'Film' : 'Série', item.year].filter(Boolean).join(' · ')
  return (
    <article className="group relative flex flex-col gap-2">
      <button
        ref={ref}
        {...itemProps}
        type="button"
        onClick={onOpen}
        title={name}
        className="remote-card flex flex-col gap-2 text-left"
      >
        <span className="relative block aspect-[2/3] overflow-hidden rounded-xl shadow-poster transition-shadow group-hover:shadow-poster-hover">
          <Poster src={item.image} alt={name} className="h-full w-full" />
          {item.rating != null && item.rating > 0 && (
            <span className="absolute left-2 top-2 inline-flex items-center gap-1 rounded-md bg-gray-950/90 px-1.5 py-0.5 text-xs font-semibold text-amber-300">
              <IconStar size={12} /> {item.rating.toFixed(1).replace('.', ',')}
            </span>
          )}
        </span>
        <span className="line-clamp-2 text-sm font-semibold text-gray-100">{name}</span>
        <span className="text-xs text-gray-400">{meta}</span>
        <span className="text-xs leading-snug text-amber-300">{item.reason}</span>
      </button>
      <FocusButton
        focusKey={`${focusKey}-dismiss`}
        type="button"
        onClick={onDismiss}
        title="Pas intéressé"
        aria-label={`Pas intéressé par ${name}`}
        // Shown on hover, and to the remote when the card or the button is selected.
        className="absolute right-2 top-2 hidden h-8 w-8 items-center justify-center rounded-full bg-gray-950/90 text-gray-300 hover:text-white group-hover:flex group-has-[[data-remote-focus=true]]:flex data-[remote-focus=true]:ring-2 data-[remote-focus=true]:ring-accent"
      >
        <IconX size={14} />
      </FocusButton>
    </article>
  )
}

function LiveCard({
  channel,
  onPlay
}: {
  channel: WatchProgress
  onPlay: (c: LiveStream) => void
}): ReactElement {
  const { ref, itemProps } = useFocusItem<HTMLButtonElement>()
  const [now, setNow] = useState<{ entry: EpgEntry | null; next: EpgEntry | null } | null>(null)
  useEffect(() => {
    let alive = true
    api()
      .live.epg(channel.itemId, 2)
      .then((r) => {
        if (!alive) return
        const list = r.ok ? r.data : []
        const entry = list.find((e) => e.nowPlaying) ?? list[0] ?? null
        const next = list.find((e) => e !== entry && !e.nowPlaying) ?? null
        setNow({ entry, next })
      })
      .catch(() => alive && setNow({ entry: null, next: null }))
    return () => {
      alive = false
    }
  }, [channel.itemId])
  const pct =
    now?.entry?.startSecs != null && now.entry.endSecs != null
      ? Math.min(
          100,
          Math.max(
            0,
            ((Date.now() / 1000 - now.entry.startSecs) /
              (now.entry.endSecs - now.entry.startSecs)) *
              100
          )
        )
      : null
  const stream: LiveStream = {
    streamId: channel.itemId,
    name: channel.name,
    icon: channel.image,
    number: null,
    epgChannelId: null,
    categoryId: '',
    hasArchive: false
  }
  return (
    <button
      ref={ref}
      {...itemProps}
      type="button"
      onClick={() => onPlay(stream)}
      className="remote-card flex flex-col gap-2.5 rounded-xl border border-gray-800 bg-surface-raised p-4 text-left transition-colors hover:border-gray-600"
    >
      <span className="flex items-center gap-3">
        <span className="block h-10 w-10 shrink-0 overflow-hidden rounded-lg bg-gray-800">
          {channel.image && (
            <img src={channel.image} alt="" className="h-full w-full object-contain" />
          )}
        </span>
        <span className="min-w-0 flex-1 truncate text-sm text-gray-300">
          {displayName(channel.name)}
        </span>
        <span className="text-[11px] font-bold text-red-300">● DIRECT</span>
      </span>
      <span className="truncate font-semibold text-gray-100">
        {now == null ? '…' : (now.entry?.title ?? 'Programme non communiqué')}
      </span>
      {pct != null && (
        <span className="h-1 overflow-hidden rounded-full bg-gray-800">
          <span className="block h-full bg-red-500" style={{ width: `${pct}%` }} />
        </span>
      )}
      {now?.next && (
        <span className="truncate text-xs text-gray-400">Ensuite : {now.next.title}</span>
      )}
    </button>
  )
}

export function sameReco(a: RecoItem, b: RecoItem): boolean {
  return a.sourceId === b.sourceId && a.kind === b.kind && a.itemId === b.itemId
}

/** Open a movie page from a suggestion (the page reloads details by id). */
export function recoToVod(i: RecoItem): VodStream {
  return {
    sourceId: i.sourceId,
    streamId: i.itemId,
    name: i.name,
    streamIcon: i.image,
    rating: i.rating,
    containerExtension: i.containerExtension ?? 'mkv',
    categoryId: i.categoryId,
    year: i.year,
    addedAt: i.addedAt
  }
}

export function recoToSeries(i: RecoItem): SeriesStream {
  return {
    sourceId: i.sourceId,
    seriesId: i.itemId,
    name: i.name,
    cover: i.image,
    rating: i.rating,
    categoryId: i.categoryId,
    year: i.year,
    lastModified: i.addedAt,
    plot: null,
    genre: null
  }
}
