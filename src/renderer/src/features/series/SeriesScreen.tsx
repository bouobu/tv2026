import { useEffect, useState, type ReactElement } from 'react'
import { displayName } from '@shared/displayName'
import type {
  FavoriteItem,
  LangFilter,
  SeriesCategory,
  SeriesStream,
  VodCategory,
  WatchProgress
} from '@shared/index'
import { api, unwrap } from '../../lib/ipc'
import { useAsync, useDebounced } from '../../lib/hooks'
import { useFavorites, FAVORITES_CATEGORY_ID } from '../../lib/favorites'
import { emptyCatalogue } from '../../lib/catalogueLoad'
import { useConnections } from '../../lib/connections'
import { FavoritesView } from '../favorites/FavoritesView'
import { useProgress, CONTINUE_CATEGORY_ID } from '../../lib/progress'
import { ContinueView } from '../progress/ContinueView'
import {
  Button,
  TextInput,
  IconSearch,
  IconRefresh,
  IconTv,
  LoadingState,
  EmptyState,
  ErrorState
} from '../../components/ui'
import { FocusZone, useFocusWhenReady } from '../../lib/remote/focus'
import { CategorySidebar } from '../catalog/CategorySidebar'
import { SeriesGrid } from './SeriesGrid'
import { useSeriesFeed } from './useSeriesFeed'
import { ForYouGrid } from '../catalog/ForYouGrid'
import { BrowseTitle, Chip, FOR_YOU_CATEGORY_ID, LangFilterChips } from '../catalog/BrowseHeader'
import { recoToSeries } from '../home/HomeScreen'

type SortBy = 'name' | 'lastModified' | 'rating' | 'year'

const SORT_OPTIONS: { value: `${SortBy}:${'asc' | 'desc'}`; label: string }[] = [
  { value: 'lastModified:desc', label: 'Récemment mises à jour' },
  { value: 'name:asc', label: 'Titre (A→Z)' },
  { value: 'rating:desc', label: 'Mieux notées' },
  { value: 'year:desc', label: 'Plus récentes' }
]

/** Adapt SeriesCategory[] to the (structurally compatible) sidebar shape. */
function toSidebarCategories(cats: SeriesCategory[]): VodCategory[] {
  return cats.map((c) => ({
    categoryId: c.categoryId,
    categoryName: c.categoryName,
    parentId: c.parentId,
    streamCount: c.seriesCount
  }))
}

/** Build a minimal SeriesStream from a favorite snapshot (to open the detail). */
function favToSeries(f: FavoriteItem): SeriesStream {
  return {
    sourceId: f.sourceId,
    seriesId: f.itemId,
    name: f.name,
    cover: f.image,
    rating: null,
    categoryId: f.categoryId ?? '',
    year: null,
    lastModified: null,
    plot: null,
    genre: null
  }
}

export function SeriesScreen({
  onSelectSeries,
  onSelectFavorite,
  onResume,
  onGoToSettings,
  initialQuery = ''
}: {
  onSelectSeries: (series: SeriesStream) => void
  /** A favourite is one copy, starred as such: its own page opens, not the title's. */
  onSelectFavorite: (series: SeriesStream) => void
  /** Resume an episode started earlier ("Reprendre"). */
  onResume: (item: WatchProgress) => void
  onGoToSettings: () => void
  /** Query to start with ("Tout voir" from the global search). */
  initialQuery?: string
}): ReactElement {
  const [categoryId, setCategoryId] = useState<string | null>(null)
  const [rawQuery, setRawQuery] = useState(initialQuery)
  const query = useDebounced(rawQuery, 300)
  const [sort, setSort] = useState<`${SortBy}:${'asc' | 'desc'}`>('lastModified:desc')
  const [sortBy, sortDir] = sort.split(':') as [SortBy, 'asc' | 'desc']
  const [lang, setLang] = useState<LangFilter>({ audio: null, subFr: false })
  const langActive = Boolean(lang.audio) || Boolean(lang.subFr)

  const favorites = useFavorites()
  const { scope, connections } = useConnections()
  const loading = emptyCatalogue(connections, scope)
  const isFavorites = categoryId === FAVORITES_CATEGORY_ID
  // "Reprendre": started but not finished. Like Favoris, it is a list of its
  // own (no catalogue query, no search / sort).
  const inProgressCount = useProgress().inProgress('series').length
  const isContinue = categoryId === CONTINUE_CATEGORY_ID
  const isForYou = categoryId === FOR_YOU_CATEGORY_ID
  const isPinned = isFavorites || isContinue || isForYou
  const [forYouCount, setForYouCount] = useState<number | null>(null)

  useEffect(() => {
    setCategoryId((prev) =>
      prev === FAVORITES_CATEGORY_ID || prev === CONTINUE_CATEGORY_ID ? prev : null
    )
  }, [scope])

  const categoriesState = useAsync<SeriesCategory[]>(
    () => api().series.listCategories(scope).then(unwrap),
    [scope]
  )

  const feed = useSeriesFeed({
    categoryId: isPinned ? null : categoryId,
    query: isPinned ? '' : query,
    sortBy,
    sortDir,
    sourceScope: scope,
    langAudio: isPinned ? null : (lang.audio ?? null),
    subFr: isPinned ? false : Boolean(lang.subFr)
  })

  // Remote control: once the first page is there, the grid takes the selection.
  useFocusWhenReady('series-grid', !isPinned && feed.items.length > 0, 'screen-series')

  const isSearching = query.trim().length > 0
  const categories = categoriesState.data ?? []
  const catalogueTotal = categories.reduce((n, c) => n + (c.seriesCount ?? 0), 0)
  const selectedCategoryName =
    categoryId == null
      ? 'Toutes les séries'
      : (categoriesState.data?.find((c) => c.categoryId === categoryId)?.categoryName ??
        'Catégorie')

  return (
    <div className="flex h-full">
      <CategorySidebar
        focusKey="series-categories"
        contentFocusKey="series-grid"
        categories={toSidebarCategories(categoriesState.data ?? [])}
        loading={categoriesState.loading}
        error={categoriesState.error}
        selectedId={categoryId}
        onSelect={(id) => {
          // Picking a category starts a new browse: drop the search text.
          setCategoryId(id)
          setRawQuery('')
        }}
        allLabel="Toutes les séries"
        leading={[{ id: FOR_YOU_CATEGORY_ID, label: 'Pour toi' }]}
        favoritesCount={favorites.count('series')}
        pinned={
          inProgressCount > 0 || isContinue
            ? [{ id: CONTINUE_CATEGORY_ID, label: '▶ Reprendre', count: inProgressCount }]
            : []
        }
      />

      <div className="flex min-w-0 flex-1 flex-col">
        <FocusZone
          focusKey="series-toolbar"
          className="flex flex-col gap-4 border-b border-gray-800 px-8 pb-4 pt-6"
        >
          <BrowseTitle
            title="Séries"
            subtitle={
              categories.length > 0
                ? `${catalogueTotal.toLocaleString('fr-FR')} séries · ${categories.length} catégories`
                : undefined
            }
            aside={
              <div className="relative w-full max-w-sm flex-1">
                <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-gray-500">
                  <IconSearch size={16} />
                </span>
                <TextInput
                  className="pl-9"
                  clearOnBack
                  downFocusKey="series-grid"
                  placeholder="Rechercher une série…"
                  value={rawQuery}
                  onChange={(e) => setRawQuery(e.target.value)}
                  disabled={isPinned}
                />
              </div>
            }
          />
          <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Trier par">
            <span className="mr-1 text-[13px] text-gray-400">Trier par</span>
            {SORT_OPTIONS.map((o) => (
              <Chip
                key={o.value}
                focusKey={o.value === SORT_OPTIONS[0]!.value ? 'series-sort' : undefined}
                active={sort === o.value}
                disabled={isPinned}
                onClick={() => setSort(o.value)}
              >
                {o.label}
              </Chip>
            ))}
          </div>
          <LangFilterChips
            value={lang}
            onChange={setLang}
            disabled={isPinned}
            focusKeyPrefix="series"
          />
        </FocusZone>

        <div className="flex items-center justify-between px-8 pt-4 text-[13px] text-gray-400">
          <span>
            {isForYou ? (
              <>
                <span className="font-medium text-gray-100">Pour toi</span>
                {forYouCount != null && <span> · {forYouCount} suggestions</span>}
                <span> · calculé sur ce PC, d’après ce que tu regardes</span>
              </>
            ) : isFavorites ? (
              <>
                <span className="font-medium text-gray-100">Favoris</span>
                <span> · {favorites.count('series')} séries</span>
              </>
            ) : isContinue ? (
              <>
                <span className="font-medium text-gray-100">Reprendre</span>
                <span> · {inProgressCount} épisodes</span>
              </>
            ) : isSearching ? (
              <>
                Résultats pour « <span className="text-gray-100">{query.trim()}</span> »
              </>
            ) : (
              <span className="font-medium text-gray-100">{displayName(selectedCategoryName)}</span>
            )}
            {!isPinned && !feed.loading && !feed.error && (
              <span> · {feed.total.toLocaleString('fr-FR')} séries</span>
            )}
          </span>
        </div>

        <div className="min-h-0 flex-1 px-6 pb-2 pt-2">
          {isForYou ? (
            <ForYouGrid
              kind="series"
              focusKey="series-grid"
              onCount={setForYouCount}
              onOpen={(item) => onSelectSeries(recoToSeries(item))}
            />
          ) : isFavorites ? (
            <FavoritesView kind="series" onActivate={(f) => onSelectFavorite(favToSeries(f))} />
          ) : isContinue ? (
            <ContinueView kind="series" onResume={onResume} />
          ) : feed.loading ? (
            <LoadingState label="Chargement des séries…" />
          ) : feed.error ? (
            <ErrorState message={feed.error} onRetry={feed.reload} retryLabel="Réessayer" />
          ) : feed.items.length === 0 ? (
            langActive ? (
              <EmptyState
                icon={<IconTv size={36} />}
                title="Aucune série pour ces filtres"
                description="Aucune série n’est indiquée dans cette langue ici. Les titres sans indication de langue n’apparaissent que dans « Toutes »."
                action={
                  <Button onClick={() => setLang({ audio: null, subFr: false })}>
                    Toutes les langues
                  </Button>
                }
              />
            ) : isSearching ? (
              <EmptyState
                icon={<IconSearch size={36} />}
                title="Aucun résultat"
                description={`Aucune série ne correspond à « ${query.trim()} ».`}
              />
            ) : (
              <EmptyState
                icon={<IconTv size={36} />}
                title={loading?.title ?? 'Aucune série'}
                description={
                  loading?.description ??
                  'Le cache local est vide. Lancez un rafraîchissement des séries depuis les Réglages.'
                }
                action={
                  <Button
                    variant="primary"
                    icon={<IconRefresh size={16} />}
                    onClick={onGoToSettings}
                  >
                    Aller aux Réglages
                  </Button>
                }
              />
            )
          ) : (
            <SeriesGrid
              items={feed.items}
              total={feed.total}
              loadingMore={feed.loadingMore}
              hasMore={feed.hasMore}
              onLoadMore={feed.loadMore}
              onSelect={onSelectSeries}
              focusKey="series-grid"
            />
          )}
        </div>
      </div>
    </div>
  )
}
