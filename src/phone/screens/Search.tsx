/**
 * La recherche : le champ reste au-dessus du clavier, les résultats sont rangés
 * par type. Le texte, la portée et les résultats restent en revenant d'une fiche.
 */
import { versionsBadge } from '@shared/displayName'
import { useEffect, useState, useSyncExternalStore, type ReactElement, type ReactNode } from 'react'
import type {
  CatalogItem,
  ChannelItem,
  FavoriteEntry,
  FavoritesResponse,
  ResumeResponse,
  SearchLibraryHit
} from '@shared/types/phoneApi'
import { IconSearch, IconX } from '@renderer/components/ui/icons'
import { fmtSize, titleKey } from '../lib/format'
import { isLiked } from '../lib/home'
import { useNav } from '../lib/nav'
import { usePageData } from '../lib/pageData'
import { launch } from '../lib/launch'
import { resumeCaption } from '../lib/mine'
import {
  hasLanguage,
  localMatches,
  recentSearches,
  scopeFor,
  searchVisit,
  splitTotals,
  type Scope,
  type Search as SearchStore,
  type SearchView,
  type Visit
} from '../lib/search'
import { episodeCode, isPlayableResume, resumeRequest, resumeRoute } from '../lib/series'
import { loadState, phoneStore, usePhone } from '../lib/store'
import { browserStorage } from '../lib/target'
import { Button, IconButton } from '../ui/Button'
import { Chips } from '../ui/Chips'
import { Frame } from '../ui/Frame'
import { IconChevronLeft } from '../ui/icons'
import { LanguageChips } from '../ui/LanguageChips'
import { LiveRow } from '../ui/LiveRow'
import { PageState } from '../ui/PageState'
import { Block, Rail } from '../ui/Rail'
import { Empty, ErrorState } from '../ui/States'
import { TitleCard, TitleGrid } from '../ui/TitleCard'
import { TitleRow } from '../ui/TitleRow'
import { useAboveKeyboard } from '../ui/useAboveKeyboard'
import { chooseLiveTab } from './Live'
import { setGuideQuery } from './Guide'

const SCOPES: readonly { value: Scope; label: string }[] = [
  { value: 'all', label: 'Tout' },
  { value: 'movie', label: 'Films' },
  { value: 'series', label: 'Séries' },
  { value: 'live', label: 'Chaînes' },
  { value: 'library', label: 'Bibliothèque' }
]
/** Dans « Tout », les listes restent courtes. */
const ROWS = 5

const recent = recentSearches({
  ...browserStorage,
  removeItem: (key) => localStorage.removeItem(key)
})

type Change = (patch: Partial<Omit<Visit, 'search'>>) => void

export function Search(): ReactElement {
  const { pageId, section, back } = useNav()
  const visit = searchVisit(pageId, scopeFor(section))
  const [{ search, text, scope, allSources, audio, subFr }, setState] = useState({ ...visit })
  const change: Change = (patch) => {
    Object.assign(visit, patch)
    setState({ ...visit })
  }
  const chosen = usePhone((s) => (s.server ? s.sourceScope : null))
  const source = chosen !== null && allSources ? 'mix' : chosen
  useEffect(() => {
    if (source !== null) search.set(text, scope, source, { audio, subFr })
  }, [search, text, scope, source, audio, subFr])
  const style = useAboveKeyboard()

  return (
    <Frame
      style={style}
      top={
        <div className="pt-2">
          <Chips
            label="Chercher dans"
            options={SCOPES}
            value={scope}
            onChange={(next) => change({ scope: next })}
          />
        </div>
      }
      bottom={
        <form
          role="search"
          className="mx-auto flex max-w-[860px] items-center gap-1.5 px-3 pt-2 pb-safe-12 short:pt-1 short:pb-safe-6"
          onSubmit={(e) => {
            e.preventDefault()
            recent.add(text)
            ;(document.activeElement as HTMLElement).blur()
          }}
        >
          <IconButton label="Retour" onClick={back}>
            <IconChevronLeft />
          </IconButton>
          <div className="flex min-h-[52px] min-w-0 flex-1 items-center gap-2.5 rounded-full bg-surface-overlay pr-1.5 pl-[18px] focus-within:ring-2 focus-within:ring-accent">
            <IconSearch size={22} strokeWidth={2} className="flex-none text-gray-300" />
            <input
              type="search"
              enterKeyHint="search"
              aria-label="Rechercher"
              placeholder="Film, série, chaîne…"
              // Le clavier ne doit pas cacher les résultats qu'on retrouve.
              autoFocus={!text}
              value={text}
              onChange={(e) => {
                document.querySelector('main')!.scrollTop = 0
                change({ text: e.target.value })
              }}
              className="h-11 min-w-0 flex-1 bg-transparent text-base focus-visible:outline-none [&::-webkit-search-cancel-button]:hidden"
            />
            {text && (
              <IconButton label="Effacer" onClick={() => change({ text: '' })}>
                <IconX size={20} />
              </IconButton>
            )}
          </div>
        </form>
      }
    >
      {text.trim() ? (
        <>
          {hasLanguage(scope) && <LanguageChips audio={audio} subFr={subFr} onChange={change} />}
          <Results search={search} change={change} />
        </>
      ) : (
        <Recent onChoose={(q) => change({ text: q })} />
      )}
    </Frame>
  )
}

function Recent({ onChoose }: { onChoose: (q: string) => void }): ReactElement {
  const [list, setList] = useState(recent.list)
  if (list.length === 0) return <Empty>Tape le nom d’un film, d’une série ou d’une chaîne.</Empty>
  return (
    <Block
      title="Recherches récentes"
      action={{
        label: 'Effacer tout',
        onClick: () => {
          recent.clear()
          setList([])
        }
      }}
    >
      {list.map((q) => (
        <button
          key={q}
          type="button"
          onClick={() => onChoose(q)}
          className="flex min-h-12 w-full items-center gap-3 px-4 text-left"
        >
          <IconSearch size={18} className="flex-none text-gray-400" />
          <span className="truncate">{q}</span>
        </button>
      ))}
    </Block>
  )
}

const count = (n: number): string => `${n} ${n > 1 ? 'résultats' : 'résultat'}`

/** Ce qu'on ne trouve pas, par portée. */
const NOWHERE: Record<Exclude<Scope, 'all'>, string> = {
  movie: 'les films',
  series: 'les séries',
  live: 'les chaînes',
  library: 'la bibliothèque'
}

function Results({ search, change }: { search: SearchStore; change: Change }): ReactElement {
  const view = useSyncExternalStore(search.subscribe, search.get, search.get)
  const { data, loading, error, q, scope } = view
  const stateError = usePhone((s) => (s.server ? null : s.stateError))

  if (stateError) return <ErrorState message={stateError} onRetry={() => void loadState()} />
  if (!data) return <PageState error={error ?? undefined} onRetry={search.retry} />
  const { here } = splitTotals(data.totals, scope)
  const remember = (): void => recent.add(q)
  const nothing = !loading && !error && here === 0 && <Nothing view={view} change={change} />
  return (
    <div>
      {/* « Mes titres » : ses reprises et ses favoris aussi, comme avant. */}
      {scope === 'library' ? <Mine q={q} empty={nothing} remember={remember} /> : nothing}
      <Found view={view} search={search} change={change} remember={remember} />
      {error && <ErrorState message={error} onRetry={search.retry} />}
      {loading && <PageState onRetry={search.retry} />}
      {scope === 'live' && here > 0 && <ToGuide q={q} />}
    </div>
  )
}

function Nothing({ view, change }: { view: SearchView; change: Change }): ReactElement {
  const { q, scope, source, audio, subFr, data } = view
  const several = usePhone((s) => (s.server?.connections.length ?? 0) > 1)
  const { elsewhere } = splitTotals(data!.totals, scope)
  const filtered = Boolean(audio || subFr)
  return (
    <>
      <Empty>
        {filtered
          ? 'Aucun titre avec ces filtres.'
          : scope !== 'all' && elsewhere > 0
            ? `Rien dans ${NOWHERE[scope]} pour « ${q} ».`
            : `Rien trouvé pour « ${q} ».`}
      </Empty>
      <div className="flex flex-col items-center gap-2 px-4">
        {elsewhere > 0 && (
          <>
            <p className="text-sm text-gray-400">{count(elsewhere)} ailleurs.</p>
            <Button tone="secondary" onClick={() => change({ scope: 'all' })}>
              Chercher partout
            </Button>
          </>
        )}
        {filtered && (
          <Button tone="secondary" onClick={() => change({ audio: '', subFr: false })}>
            Retirer les filtres
          </Button>
        )}
        {several && source !== 'mix' && (
          <Button tone="secondary" onClick={() => change({ allSources: true })}>
            Chercher dans toutes les sources
          </Button>
        )}
        {(scope === 'all' || scope === 'live') && <ToGuide q={q} />}
      </div>
    </>
  )
}

/** Les reprises et favoris trouvés ; `empty` : à montrer si eux aussi manquent. */
function Mine({
  q,
  empty,
  remember
}: {
  q: string
  empty: ReactNode
  remember: () => void
}): ReactElement {
  const favorites = usePageData<FavoritesResponse>('favorites', '/api/favorites')
  const resume = usePageData<ResumeResponse>('resume', '/api/resume')
  const { push } = useNav()
  const found = localMatches(
    q,
    favorites.data ?? null,
    resume.data?.items.filter(isPlayableResume) ?? null
  )
  const liked = favorites.data?.live ?? null
  const pending = !(favorites.data || favorites.error) || !(resume.data || resume.error)
  const failed = !favorites.data && favorites.error ? favorites : !resume.data ? resume : null

  return (
    <>
      {found.started.length === 0 && found.favorites.length === 0 && !pending && !failed && empty}
      {found.started.length > 0 && (
        <Block title="En cours">
          {found.started.map((item) => {
            const { kind, id, sourceId, sourceName, title, image } = item
            if (kind === 'live') {
              const entry: FavoriteEntry = {
                kind,
                id,
                sourceId,
                sourceName,
                title,
                image,
                available: true
              }
              return (
                <LiveRow
                  key={titleKey(item)}
                  entry={entry}
                  favorite={isLiked(entry, liked)}
                  onLaunch={remember}
                />
              )
            }
            return (
              <TitleRow
                key={titleKey(item)}
                title={title}
                image={image}
                caption={resumeCaption(item)}
                onOpen={() => {
                  remember()
                  const route = resumeRoute(item)
                  if (route) push(route)
                  else void launch(resumeRequest(item))
                }}
              />
            )
          })}
        </Block>
      )}
      {found.favorites.length > 0 && (
        <Block title="Favoris">
          {found.favorites.map((entry) => {
            const { kind, id, sourceId, title, image, available } = entry
            if (kind === 'live') {
              return <LiveRow key={titleKey(entry)} entry={entry} favorite onLaunch={remember} />
            }
            return (
              <TitleRow
                key={titleKey(entry)}
                title={title}
                image={image}
                caption={available ? (kind === 'movie' ? 'Film' : 'Série') : 'Indisponible'}
                onOpen={() => {
                  if (!available) {
                    return phoneStore.set({ toast: 'Ce titre n’est plus dans le catalogue.' })
                  }
                  remember()
                  push({ page: kind, id, sourceId })
                }}
              />
            )
          })}
        </Block>
      )}
      {failed?.error && <ErrorState message={failed.error} onRetry={failed.retry} />}
      {pending && <PageState onRetry={resume.retry} />}
    </>
  )
}

/** Les chaînes se cherchent par leur nom ; les programmes, dans le guide. */
function ToGuide({ q }: { q: string }): ReactElement | null {
  const guide = usePhone((s) => s.server?.guideAvailable !== false)
  const { push } = useNav()
  if (!guide || q.length < 2) return null
  return (
    <div className="flex justify-center px-4 pt-2">
      <Button
        tone="secondary"
        onClick={() => {
          setGuideQuery(q)
          chooseLiveTab('guide')
          push({ page: 'section', section: 'live' })
        }}
      >
        Chercher dans le Guide TV
      </Button>
    </div>
  )
}

/** Les résultats par type, avec leur total. */
function Found({
  view,
  search,
  change,
  remember
}: {
  view: SearchView
  search: SearchStore
  change: Change
  remember: () => void
}): ReactElement {
  // La portée est celle de la question : les résultats sont les siens.
  const { movies, series, live, library, totals, scope } = view.data!
  const favorites = usePageData<FavoritesResponse>('favorites', '/api/favorites')
  const all = scope === 'all'

  const section = (
    type: Scope,
    title: string,
    total: number,
    shown: number,
    children: ReactElement
  ): ReactElement | false => {
    if (shown === 0) return false
    const more = total > shown
    return (
      <Block
        title={title}
        action={
          all && more ? { label: count(total), onClick: () => change({ scope: type }) } : undefined
        }
      >
        {!(all && more) && (
          <p className="-mt-2 px-4 pb-2 text-[13px] text-gray-400">{count(total)}</p>
        )}
        {children}
        {more && !all && !view.done && (
          <div className="flex justify-center px-4 pt-3">
            <Button tone="secondary" onClick={search.more}>
              Voir plus
            </Button>
          </div>
        )}
      </Block>
    )
  }

  return (
    <>
      {section(
        'movie',
        'Films',
        totals.movies,
        movies.length,
        <Posters kind="movie" items={movies} grid={!all} scope={view.source} remember={remember} />
      )}
      {section(
        'series',
        'Séries',
        totals.series,
        series.length,
        <Posters kind="series" items={series} grid={!all} scope={view.source} remember={remember} />
      )}
      {section(
        'live',
        'Chaînes',
        totals.live,
        all ? Math.min(live.length, ROWS) : live.length,
        <Channels
          items={all ? live.slice(0, ROWS) : live}
          favorites={favorites.data?.live ?? null}
          remember={remember}
        />
      )}
      {section(
        'library',
        'Bibliothèque',
        totals.library,
        all ? Math.min(library.length, ROWS) : library.length,
        <Files items={all ? library.slice(0, ROWS) : library} remember={remember} />
      )}
    </>
  )
}

function Posters({
  kind,
  items,
  grid,
  scope,
  remember
}: {
  kind: 'movie' | 'series'
  items: CatalogItem[]
  grid: boolean
  /** Les sources cherchées : toutes, peut-être, quand la page n'en montre qu'une. */
  scope: string
  remember: () => void
}): ReactElement {
  const { push } = useNav()
  const Layout = grid ? TitleGrid : Rail
  return (
    <Layout>
      {items.map(
        ({
          id,
          sourceId,
          sourceName,
          title,
          image,
          local,
          localEpisodes,
          lang,
          rating,
          versionCount
        }) => (
          <TitleCard
            key={titleKey({ kind, sourceId, id })}
            title={title}
            image={image}
            badge={local ? 'Sur le PC' : (versionsBadge({ versionCount }) ?? sourceName)}
            episodes={localEpisodes}
            lang={lang}
            rating={rating}
            onOpen={() => {
              remember()
              push({ page: kind, id, sourceId, latest: true, scope })
            }}
          />
        )
      )}
    </Layout>
  )
}

function Channels({
  items,
  favorites,
  remember
}: {
  items: ChannelItem[]
  favorites: FavoriteEntry[] | null
  remember: () => void
}): ReactElement {
  return (
    <>
      {items.map(({ id, sourceId, sourceName, title, image }) => {
        const entry: FavoriteEntry = {
          kind: 'live',
          id,
          sourceId,
          sourceName,
          title,
          image,
          available: true
        }
        return (
          <LiveRow
            key={titleKey(entry)}
            entry={entry}
            favorite={isLiked(entry, favorites)}
            onLaunch={remember}
          />
        )
      })}
    </>
  )
}

/** Un film a sa fiche ; un autre fichier demande l'écran puis part. */
function Files({
  items,
  remember
}: {
  items: SearchLibraryHit[]
  remember: () => void
}): ReactElement {
  const { push, openSheet } = useNav()
  return (
    <>
      {items.map((hit) => {
        const code =
          hit.season !== null && hit.episode !== null ? episodeCode(hit.season, hit.episode) : null
        const title = code ? [hit.seriesName, code].filter(Boolean).join(' ') : hit.title
        return (
          <TitleRow
            key={hit.libraryId}
            title={title}
            image={hit.image}
            caption={[
              hit.kind === 'recording' ? 'Enregistrement' : code && hit.title,
              fmtSize(hit.sizeBytes)
            ]
              .filter(Boolean)
              .join(', ')}
            onOpen={() => {
              remember()
              if (hit.kind === 'movie') {
                return push({ page: 'libraryMovie', libraryId: hit.libraryId })
              }
              openSheet('target', {
                play: { title, payload: { type: 'library', id: hit.libraryId } }
              })
            }}
          />
        )
      })}
    </>
  )
}
