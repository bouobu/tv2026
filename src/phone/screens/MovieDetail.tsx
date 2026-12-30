import type { ReactElement } from 'react'
import { IconDownload, IconExternal } from '@renderer/components/ui/icons'
import type { MovieDetail as Movie } from '@shared/types/phoneApi'
import { downloadKey, downloadMovie } from '../lib/actions'
import { fmtLength } from '../lib/mine'
import type { Route } from '../lib/nav'
import { useTitlePage } from '../lib/pageData'
import { isBusy, patch, useSending } from '../lib/resource'
import { Button } from '../ui/Button'
import { FavoriteButton } from '../ui/FavoriteButton'
import { Frame } from '../ui/Frame'
import { BackHeader } from '../ui/Header'
import { PageState } from '../ui/PageState'
import { PlayBar } from '../ui/PlayBar'
import { TitleHead } from '../ui/TitleHead'
import { VersionChips } from '../ui/VersionChips'

const score = (n: number): string => `★ ${String(n).replace('.', ',')}`

export function MovieDetail({ route }: { route: Extract<Route, { page: 'movie' }> }): ReactElement {
  const { page, data, error, retry } = useTitlePage<Movie>('movie', route)
  // La copie ouverte n'est pas toujours celle de la carte.
  const id = data?.id ?? route.id
  const source = data?.sourceId ?? route.sourceId
  return (
    <Frame
      top={<BackHeader />}
      bottom={
        data && (
          <PlayBar
            request={{
              title: data.title,
              startSecs: data.resumeSecs,
              payload: { type: 'movie', id, ...(source ? { sourceId: source } : {}) }
            }}
          >
            <FavoriteButton
              page={page}
              title={{ kind: 'movie', id, sourceId: source }}
              favorite={data.favorite}
            />
            <Download page={page} movie={data} sourceId={source} />
          </PlayBar>
        )
      }
    >
      {data ? (
        <MovieBody movie={data} scope={route.scope} />
      ) : (
        <PageState error={error} onRetry={retry} />
      )}
    </Frame>
  )
}

/** Le bouton tant que le film n'est pas sur le PC ; ensuite, où il en est. */
function Download({
  page,
  movie: { id, local, queued },
  sourceId
}: {
  page: string
  movie: Movie
  sourceId?: string
}): ReactElement {
  useSending()
  if (local || queued) {
    return (
      <p className="flex min-h-12 items-center justify-center rounded-xl border border-gray-700 text-sm font-semibold text-emerald-400">
        {local ? 'Sur le PC' : 'En file'}
      </p>
    )
  }
  const sending = isBusy(downloadKey('movie', id, sourceId))
  return (
    <Button
      tone="secondary"
      disabled={sending}
      onClick={() =>
        void downloadMovie(page, id, sourceId, () =>
          patch<Movie>(page, (m) => ({ ...m, queued: true }))
        )
      }
    >
      <IconDownload size={19} className="flex-none" />
      {sending ? 'Envoi…' : 'Télécharger'}
    </Button>
  )
}

function MovieBody({ movie, scope }: { movie: Movie; scope?: string }): ReactElement {
  const { tmdbRating, tmdbVoteCount, rating, director, cast, imdbId } = movie
  const facts = [movie.year, fmtLength(movie.durationSecs)].filter(Boolean).join(', ')
  const credits = [director && `De ${director}`, cast && `avec ${cast}`].filter(Boolean).join(', ')
  return (
    <>
      <TitleHead title={movie.title} image={movie.image}>
        {facts && <p>{facts}</p>}
        {movie.genre && <p className="wrap-anywhere">{movie.genre}</p>}
        {(tmdbRating ?? rating) !== null && (
          <p className="font-semibold text-amber-300">
            {score((tmdbRating ?? rating)!)}
            {tmdbRating !== null &&
              ` sur TMDB${tmdbVoteCount ? ` (${tmdbVoteCount.toLocaleString('fr-FR')} avis)` : ''}`}
          </p>
        )}
      </TitleHead>
      <VersionChips kind="movie" scope={scope} versions={movie.versions} />
      <div className="flex flex-col gap-3 px-4 text-sm text-gray-300">
        {movie.local && (
          <p>
            <span className="font-semibold text-emerald-400">Dans ta bibliothèque</span>, lisible
            sans connexion
          </p>
        )}
        {movie.sourceName && <p className="wrap-anywhere">Source : {movie.sourceName}</p>}
        {movie.plot && <p className="text-[15px] wrap-anywhere">{movie.plot}</p>}
        {credits && <p className="wrap-anywhere">{credits.replace(/^a/, 'A')}</p>}
        {imdbId && (
          <a
            href={`https://www.imdb.com/title/${encodeURIComponent(imdbId)}/`}
            target="_blank"
            rel="noopener noreferrer"
            className="flex min-h-11 w-fit items-center gap-2 font-semibold text-accent-hover"
          >
            Voir sur IMDb
            <IconExternal size={17} />
          </a>
        )}
      </div>
    </>
  )
}
