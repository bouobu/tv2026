/**
 * Global search: one field, results from the three catalogues at once (films,
 * séries, chaînes). Each section shows its first results and a "Tout voir"
 * button that opens the matching tab with the same query.
 */
import { useState, type ReactElement, type ReactNode } from 'react'
import { titleOf } from '@shared/displayName'
import { filmOffline, filmProgress } from '@shared/index'
import type { EpgEntry, LiveStream, SeriesStream, VodStream } from '@shared/index'
import { api, unwrap } from '../../lib/ipc'
import { useAsync, useDebounced } from '../../lib/hooks'
import { useDownloads } from '../../lib/downloads'
import {
  Button,
  TextInput,
  IconSearch,
  IconStar,
  LoadingState,
  EmptyState,
  ErrorState,
  Poster,
  cn
} from '../../components/ui'
import { useProgress } from '../../lib/progress'
import { useConnections } from '../../lib/connections'
import { FocusZone, useFocusItem } from '../../lib/remote/focus'
import { formatRating } from '../../lib/format'
import { Chip } from '../catalog/BrowseHeader'
import { LiveChannelRow } from '../live/LiveChannelRow'
import { ChannelGuide } from '../live/ChannelGuide'

/** Where "Tout voir" can lead. */
export type SearchTarget = 'catalog' | 'series' | 'live'

const POSTERS_SHOWN = 8
const CHANNELS_SHOWN = 6
const MIN_QUERY = 2

interface Results {
  movies: { items: VodStream[]; total: number }
  series: { items: SeriesStream[]; total: number }
  channels: { items: LiveStream[]; total: number }
}

type Filter = 'all' | 'movies' | 'series' | 'channels'

function Section({
  title,
  total,
  shown,
  onSeeAll,
  children
}: {
  title: string
  total: number
  shown: number
  onSeeAll?: () => void
  children: ReactNode
}): ReactElement | null {
  if (total === 0) return null
  return (
    <section className="flex flex-col">
      <div className="flex items-center justify-between px-3 pb-1.5 pt-3.5">
        <h2 className="text-xs font-semibold uppercase tracking-[0.1em] text-gray-400">
          {title} {total > 1 && <span className="font-normal normal-case">· {total}</span>}
        </h2>
        {onSeeAll && total > shown && (
          <Button size="sm" variant="ghost" onClick={onSeeAll}>
            Tout voir ({total})
          </Button>
        )}
      </div>
      {children}
    </section>
  )
}

/** One result: tile + title + sub line + coloured tag. */
function ResultRow({
  image,
  title,
  sub,
  tag,
  highlight = false,
  onOpen
}: {
  image: string | null
  title: string
  sub: string
  tag?: { label: ReactNode; cls: string } | null
  highlight?: boolean
  onOpen: () => void
}): ReactElement {
  const { ref, itemProps } = useFocusItem<HTMLButtonElement>()
  return (
    <button
      ref={ref}
      {...itemProps}
      type="button"
      onClick={onOpen}
      title={title}
      className={cn(
        'remote-card flex min-h-14 w-full items-center gap-3.5 rounded-xl px-3 py-1.5 text-left transition-colors hover:bg-surface-overlay',
        highlight && 'bg-surface-overlay'
      )}
    >
      <span className="block h-12 w-[34px] shrink-0 overflow-hidden rounded-lg bg-gray-800">
        <Poster src={image} alt="" className="h-full w-full" />
      </span>
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="truncate text-[15px] font-semibold text-gray-100">{title}</span>
        <span className="truncate text-xs text-gray-400">{sub}</span>
      </span>
      {tag && <span className={cn('shrink-0 text-xs font-semibold', tag.cls)}>{tag.label}</span>}
    </button>
  )
}

export function SearchScreen({
  query: rawQuery,
  onQueryChange,
  onSelectMovie,
  onSelectSeries,
  onPlayChannel,
  onPlayArchive,
  onSeeAll
}: {
  /** Kept by the app so the search survives a detour to another tab. */
  query: string
  onQueryChange: (query: string) => void
  onSelectMovie: (stream: VodStream) => void
  onSelectSeries: (series: SeriesStream) => void
  onPlayChannel: (channel: LiveStream) => void
  /** Catch-up: replay an archived programme of a channel. */
  onPlayArchive: (channel: LiveStream, programme: EpgEntry) => void
  onSeeAll: (target: SearchTarget, query: string) => void
}): ReactElement {
  const query = useDebounced(rawQuery, 300).trim()
  const [guideChannel, setGuideChannel] = useState<LiveStream | null>(null)
  const { downloadedStreamIds } = useDownloads()
  const progress = useProgress()
  const { scope, setScope, hasMultiple } = useConnections()
  const [filter, setFilter] = useState<Filter>('all')
  const active = query.length >= MIN_QUERY

  const results = useAsync<Results | null>(async () => {
    if (!active) return null
    const page = { query, categoryId: null, page: 1, sourceScope: scope }
    const [movies, series, channels] = await Promise.all([
      api().catalog.search({
        ...page,
        pageSize: POSTERS_SHOWN,
        sortBy: 'addedAt',
        sortDir: 'desc'
      }),
      api().series.search({
        ...page,
        pageSize: POSTERS_SHOWN,
        sortBy: 'lastModified',
        sortDir: 'desc'
      }),
      api().live.search({ ...page, pageSize: CHANNELS_SHOWN, sortBy: 'number', sortDir: 'asc' })
    ])
    return { movies: unwrap(movies), series: unwrap(series), channels: unwrap(channels) }
  }, [query, active, scope])

  const data = active ? results.data : null
  const nothing = data != null && data.movies.total + data.series.total + data.channels.total === 0

  return (
    <div className="flex h-full flex-col">
      <div className="flex flex-col gap-4 border-b border-gray-800 px-8 pb-4 pt-6">
        <h1 className="text-4xl font-extrabold leading-none">Recherche</h1>
        <div className="relative max-w-2xl">
          <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-accent">
            <IconSearch size={16} />
          </span>
          <TextInput
            focusKey="search-field"
            className="pl-9"
            clearOnBack
            placeholder="Rechercher partout : films, séries, chaînes…"
            value={rawQuery}
            onChange={(e) => onQueryChange(e.target.value)}
          />
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto px-6 py-3">
        {!active ? (
          <EmptyState
            icon={<IconSearch size={36} />}
            title="Recherche globale"
            description="Tapez au moins deux lettres : les films, les séries et les chaînes sont cherchés en même temps. Les accents et l’ordre des mots n’ont pas d’importance."
          />
        ) : results.error ? (
          <ErrorState message={results.error} onRetry={results.reload} retryLabel="Réessayer" />
        ) : data == null ? (
          <LoadingState label="Recherche…" />
        ) : nothing ? (
          <EmptyState
            icon={<IconSearch size={36} />}
            title="Aucun résultat"
            description={`Rien ne correspond à « ${query} » dans les films, les séries ou les chaînes.`}
            action={
              hasMultiple && scope !== 'mix' ? (
                <Button variant="secondary" onClick={() => setScope('mix')}>
                  Chercher dans toutes les connexions (Mix)
                </Button>
              ) : undefined
            }
          />
        ) : (
          <FocusZone
            focusKey="search-grid"
            className={cn('flex max-w-4xl flex-col', results.loading && 'opacity-60')}
          >
            <div className="flex flex-wrap gap-2 px-3 pb-1 pt-2" role="group" aria-label="Filtrer">
              {(
                [
                  ['all', 'Tout', data.movies.total + data.series.total + data.channels.total],
                  ['movies', 'Films', data.movies.total],
                  ['series', 'Séries', data.series.total],
                  ['channels', 'Chaînes', data.channels.total]
                ] as const
              )
                .filter(([, , n]) => n > 0)
                .map(([v, label, n]) => (
                  <Chip key={v} active={filter === v} onClick={() => setFilter(v)}>
                    {label} · {n.toLocaleString('fr-FR')}
                  </Chip>
                ))}
            </div>
            {(filter === 'all' || filter === 'movies') && (
              <Section
                title="Films"
                total={data.movies.total}
                shown={data.movies.items.length}
                onSeeAll={() => onSeeAll('catalog', query)}
              >
                {data.movies.items.map((m, i) => {
                  const p = filmProgress(m, (id, source) => progress.get('movie', id, source))
                  const started = p != null && !p.watched && p.positionSecs > 0
                  return (
                    <ResultRow
                      key={`${m.sourceId ?? 'default'}:${m.streamId}`}
                      image={m.streamIcon}
                      title={titleOf(m)}
                      sub={['Film', m.year].filter(Boolean).join(' · ')}
                      highlight={filter === 'all' && i === 0}
                      tag={
                        started
                          ? { label: 'En cours', cls: 'text-accent-hover' }
                          : filmOffline(m, downloadedStreamIds)
                            ? { label: 'Hors-ligne', cls: 'text-emerald-300' }
                            : m.rating != null && m.rating > 0
                              ? {
                                  label: (
                                    <span className="inline-flex items-center gap-1">
                                      <IconStar size={12} /> {formatRating(m.rating)}
                                    </span>
                                  ),
                                  cls: 'text-amber-300'
                                }
                              : null
                      }
                      onOpen={() => onSelectMovie(m)}
                    />
                  )
                })}
              </Section>
            )}
            {(filter === 'all' || filter === 'series') && (
              <Section
                title="Séries"
                total={data.series.total}
                shown={data.series.items.length}
                onSeeAll={() => onSeeAll('series', query)}
              >
                {data.series.items.map((sr) => (
                  <ResultRow
                    key={`${sr.sourceId ?? 'default'}:${sr.seriesId}`}
                    image={sr.cover}
                    title={titleOf(sr)}
                    sub={['Série', sr.year, sr.genre].filter(Boolean).join(' · ')}
                    tag={
                      sr.rating != null && sr.rating > 0
                        ? {
                            label: (
                              <span className="inline-flex items-center gap-1">
                                <IconStar size={12} /> {formatRating(sr.rating)}
                              </span>
                            ),
                            cls: 'text-amber-300'
                          }
                        : null
                    }
                    onOpen={() => onSelectSeries(sr)}
                  />
                ))}
              </Section>
            )}
            {(filter === 'all' || filter === 'channels') && (
              <Section
                title="Chaînes"
                total={data.channels.total}
                shown={data.channels.items.length}
                onSeeAll={() => onSeeAll('live', query)}
              >
                <div className="flex flex-col gap-2 px-1 pt-1">
                  {data.channels.items.map((c) => (
                    <LiveChannelRow
                      key={`${c.sourceId ?? 'default'}:${c.streamId}`}
                      channel={c}
                      onPlay={onPlayChannel}
                      onOpenGuide={setGuideChannel}
                    />
                  ))}
                </div>
              </Section>
            )}
          </FocusZone>
        )}
      </div>

      {guideChannel && (
        <ChannelGuide
          channel={guideChannel}
          onClose={() => setGuideChannel(null)}
          onPlay={(c) => {
            setGuideChannel(null)
            onPlayChannel(c)
          }}
          onPlayArchive={(c, programme) => {
            setGuideChannel(null)
            onPlayArchive(c, programme)
          }}
        />
      )}
    </div>
  )
}
