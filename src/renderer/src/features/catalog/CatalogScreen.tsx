import { useEffect, useState, type ReactElement } from 'react'
import type { RecoItem } from '@shared/index'
import { displayName } from '@shared/displayName'
import type { FavoriteItem, LangFilter, VodCategory, VodStream, WatchProgress } from '@shared/index'
import { api, unwrap } from '../../lib/ipc'
import { useAsync, useDebounced } from '../../lib/hooks'
import { useDownloads } from '../../lib/downloads'
import { emptyCatalogue } from '../../lib/catalogueLoad'
import { useConnections } from '../../lib/connections'
import { useFavorites, FAVORITES_CATEGORY_ID } from '../../lib/favorites'
import { FavoritesView } from '../favorites/FavoritesView'
import { useProgress, CONTINUE_CATEGORY_ID } from '../../lib/progress'
import { ContinueView } from '../progress/ContinueView'
import {
  Button,
  TextInput,
  IconSearch,
  IconRefresh,
  IconFilm,
  LoadingState,
  EmptyState,
  ErrorState
} from '../../components/ui'
import { FocusZone, useFocusWhenReady } from '../../lib/remote/focus'
import { CategorySidebar } from './CategorySidebar'
import { PosterGrid } from './PosterGrid'
import { useStreamFeed } from './useStreamFeed'
import { ForYouGrid } from './ForYouGrid'
import { BrowseTitle, Chip, FOR_YOU_CATEGORY_ID, LangFilterChips } from './BrowseHeader'
import { recoToVod } from '../home/HomeScreen'

type SortBy = 'name' | 'addedAt' | 'rating' | 'year'

const SORT_OPTIONS: { value: `${SortBy}:${'asc' | 'desc'}`; label: string }[] = [
  { value: 'addedAt:desc', label: 'Ajouts récents' },
  { value: 'name:asc', label: 'Titre (A→Z)' },
  { value: 'rating:desc', label: 'Mieux notés' },
  { value: 'year:desc', label: 'Plus récents' }
]

/** Build a minimal VodStream from a favorite snapshot (to open the detail). */
function favToVodStream(f: FavoriteItem): VodStream {
  return {
    sourceId: f.sourceId,
    streamId: f.itemId,
    name: f.name,
    streamIcon: f.image,
    rating: null,
    containerExtension: f.containerExtension ?? 'mkv',
    categoryId: f.categoryId ?? '',
    year: null,
    addedAt: null
  }
}

export function CatalogScreen({
  onSelectMovie,
  onSelectFavorite,
  onResume,
  onGoToSettings,
  initialQuery = ''
}: {
  onSelectMovie: (stream: VodStream) => void
  /** A favourite is one copy, starred as such: its own page opens, not the title's. */
  onSelectFavorite: (stream: VodStream) => void
  /** Resume a movie started earlier ("Reprendre"). */
  onResume: (item: WatchProgress) => void
  onGoToSettings: () => void
  /** Query to start with ("Tout voir" from the global search). */
  initialQuery?: string
}): ReactElement {
  const [categoryId, setCategoryId] = useState<string | null>(null)
  const [rawQuery, setRawQuery] = useState(initialQuery)
  const query = useDebounced(rawQuery, 300)
  const [sort, setSort] = useState<`${SortBy}:${'asc' | 'desc'}`>('addedAt:desc')
  const [sortBy, sortDir] = sort.split(':') as [SortBy, 'asc' | 'desc']
  const [lang, setLang] = useState<LangFilter>({ audio: null, subFr: false })
  const langActive = Boolean(lang.audio) || Boolean(lang.subFr)

  const { downloadedStreamIds } = useDownloads()
  const { scope, connections } = useConnections()
  const loading = emptyCatalogue(connections, scope)
  const favorites = useFavorites()
  const isFavorites = categoryId === FAVORITES_CATEGORY_ID
  // "Reprendre": started but not finished. Like Favoris, it is a list of its
  // own (no catalogue query, no search / sort).
  const inProgressCount = useProgress().inProgress('movie').length
  const isContinue = categoryId === CONTINUE_CATEGORY_ID
  const isForYou = categoryId === FOR_YOU_CATEGORY_ID
  const isPinned = isFavorites || isContinue || isForYou
  const [forYouCount, setForYouCount] = useState<number | null>(null)

  useEffect(() => {
    setCategoryId((prev) =>
      prev === FAVORITES_CATEGORY_ID || prev === CONTINUE_CATEGORY_ID ? prev : null
    )
  }, [scope])

  const categoriesState = useAsync<VodCategory[]>(
    () => api().catalog.listCategories(scope).then(unwrap),
    [scope]
  )

  const feed = useStreamFeed({
    categoryId: isPinned ? null : categoryId,
    query: isPinned ? '' : query,
    sortBy,
    sortDir,
    sourceScope: scope,
    langAudio: isPinned ? null : (lang.audio ?? null),
    subFr: isPinned ? false : Boolean(lang.subFr)
  })

  // Remote control: once the first page is there, the grid takes the selection
  // (unless the user is already somewhere else on the screen).
  useFocusWhenReady('catalog-grid', !isPinned && feed.items.length > 0, 'screen-catalog')

  const isSearching = query.trim().length > 0
  const categories = categoriesState.data ?? []
  const catalogueTotal = categories.reduce((n, c) => n + (c.streamCount ?? 0), 0)
  const selectedCategoryName =
    categoryId == null
      ? 'Tous les films'
      : (categoriesState.data?.find((c) => c.categoryId === categoryId)?.categoryName ??
        'Catégorie')

  return (
    <div className="flex h-full">
      <CategorySidebar
        focusKey="catalog-categories"
        contentFocusKey="catalog-grid"
        categories={categoriesState.data ?? []}
        loading={categoriesState.loading}
        error={categoriesState.error}
        selectedId={categoryId}
        onSelect={(id) => {
          // Picking a category starts a new browse: drop the search text.
          setCategoryId(id)
          setRawQuery('')
        }}
        leading={[{ id: FOR_YOU_CATEGORY_ID, label: 'Pour toi' }]}
        favoritesCount={favorites.count('movie')}
        pinned={
          inProgressCount > 0 || isContinue
            ? [{ id: CONTINUE_CATEGORY_ID, label: '▶ Reprendre', count: inProgressCount }]
            : []
        }
      />

      <div className="flex min-w-0 flex-1 flex-col">
        {/* Title + search + sort chips */}
        <FocusZone
          focusKey="catalog-toolbar"
          className="flex flex-col gap-4 border-b border-gray-800 px-8 pb-4 pt-6"
        >
          <BrowseTitle
            title="Films"
            subtitle={
              categories.length > 0
                ? `${catalogueTotal.toLocaleString('fr-FR')} films · ${categories.length} catégories`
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
                  downFocusKey="catalog-grid"
                  placeholder="Rechercher un film…"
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
                focusKey={o.value === SORT_OPTIONS[0]!.value ? 'catalog-sort' : undefined}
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
            focusKeyPrefix="catalog"
          />
        </FocusZone>

        {/* Header line */}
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
                <span> · {favorites.count('movie')} films</span>
              </>
            ) : isContinue ? (
              <>
                <span className="font-medium text-gray-100">Reprendre</span>
                <span> · {inProgressCount} films</span>
              </>
            ) : isSearching ? (
              <>
                Résultats pour « <span className="text-gray-100">{query.trim()}</span> »
              </>
            ) : (
              <span className="font-medium text-gray-100">{displayName(selectedCategoryName)}</span>
            )}
            {!isPinned && !feed.loading && !feed.error && (
              <span> · {feed.total.toLocaleString('fr-FR')} résultats</span>
            )}
          </span>
        </div>

        {/* Grid / states */}
        <div className="min-h-0 flex-1 px-6 pb-2 pt-2">
          {isForYou ? (
            <ForYouGrid
              kind="movie"
              focusKey="catalog-grid"
              onCount={setForYouCount}
              onOpen={(item: RecoItem) => onSelectMovie(recoToVod(item))}
            />
          ) : isFavorites ? (
            <FavoritesView kind="movie" onActivate={(f) => onSelectFavorite(favToVodStream(f))} />
          ) : isContinue ? (
            <ContinueView kind="movie" onResume={onResume} />
          ) : feed.loading ? (
            <LoadingState label="Chargement du catalogue…" />
          ) : feed.error ? (
            <ErrorState message={feed.error} onRetry={feed.reload} retryLabel="Réessayer" />
          ) : feed.items.length === 0 ? (
            langActive ? (
              <EmptyState
                icon={<IconFilm size={36} />}
                title="Aucun film pour ces filtres"
                description="Aucun film n’est indiqué dans cette langue ici. Les titres sans indication de langue n’apparaissent que dans « Toutes »."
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
                description={`Aucun film ne correspond à « ${query.trim()} ». Essayez d’autres mots-clés.`}
              />
            ) : (
              <EmptyState
                icon={<IconFilm size={36} />}
                title={loading?.title ?? 'Catalogue vide'}
                description={
                  loading?.description ??
                  'Le cache local est vide. Lancez un rafraîchissement du catalogue depuis les Réglages.'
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
            <PosterGrid
              items={feed.items}
              total={feed.total}
              loadingMore={feed.loadingMore}
              hasMore={feed.hasMore}
              onLoadMore={feed.loadMore}
              onSelect={onSelectMovie}
              downloadedStreamIds={downloadedStreamIds}
              focusKey="catalog-grid"
            />
          )}
        </div>
      </div>
    </div>
  )
}
