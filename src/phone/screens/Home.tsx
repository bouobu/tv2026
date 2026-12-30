/** L'accueil : reprendre, « Pour toi » et le direct. Chaque bloc charge et échoue seul. */
import type { ReactElement } from 'react'
import type {
  FavoritesResponse,
  ForYouResponse,
  ResumeItem,
  ResumeResponse
} from '@shared/types/phoneApi'
import { IconPlay } from '@renderer/components/ui/icons'
import { Poster } from '@renderer/components/ui/Poster'
import { ProgressBar } from '@renderer/components/ui/ProgressBar'
import { titleKey } from '../lib/format'
import { homeLive, isLiked, splitEpisode } from '../lib/home'
import { launch } from '../lib/launch'
import { resumeCaption } from '../lib/mine'
import { useNav } from '../lib/nav'
import { usePageData } from '../lib/pageData'
import { isPlayableResume, resumeRequest, resumeRoute } from '../lib/series'
import { loadState, usePhone } from '../lib/store'
import { channelKey, useLiveNow, useVisibleChannels } from '../lib/useLiveNow'
import { Button } from '../ui/Button'
import { LiveRow } from '../ui/LiveRow'
import { PageState } from '../ui/PageState'
import { Block, Rail } from '../ui/Rail'
import { Empty, ErrorState } from '../ui/States'
import { TitleCard } from '../ui/TitleCard'

export function Home(): ReactElement {
  // Avant `/api/state`, la source n'est que supposée.
  const source = usePhone((s) => (s.server ? s.sourceScope : null))
  const stateError = usePhone((s) => (s.server ? null : s.stateError))
  const resume = usePageData<ResumeResponse>('resume', '/api/resume')
  const forYou = usePageData<ForYouResponse>(
    `for-you:${source}`,
    '/api/for-you',
    source === null ? null : { source }
  )
  const favorites = usePageData<FavoritesResponse>('favorites', '/api/favorites')
  const { push } = useNav()
  const [channels, visible] = useVisibleChannels()
  const programmes = useLiveNow(visible)

  const current = resume.data?.items.find((item) => item.kind !== 'live' && isPlayableResume(item))
  const suggestions = forYou.data?.items ?? []
  const liked = favorites.data?.live ?? null
  const resumeSettled = Boolean(resume.data || resume.error)
  const live = resumeSettled ? homeLive(resume.data?.items ?? null, liked) : null
  const liveError = resumeSettled && !live ? favorites.error : undefined

  const forYouError = stateError ?? (forYou.data ? undefined : forYou.error)
  const pending = !resumeSettled || !(forYou.data || forYouError) || !(live || liveError)
  const nothing =
    resume.data && forYou.data && !current && !suggestions.length && live?.length === 0

  if (nothing) {
    return <Empty>Rien à reprendre pour l’instant. Choisis un film ou une série.</Empty>
  }
  return (
    <div>
      {current && <Resume item={current} />}
      {!resume.data && resume.error && (
        <Block title="Reprendre">
          <ErrorState message={resume.error} onRetry={resume.retry} />
        </Block>
      )}
      {suggestions.length > 0 && (
        <Block title="Pour toi">
          <Rail>
            {suggestions.map(({ kind, id, sourceId, title, image, reason }) => (
              <TitleCard
                key={titleKey({ kind, sourceId, id })}
                title={title}
                image={image}
                caption={reason}
                onOpen={() => push({ page: kind, id, sourceId, latest: true })}
              />
            ))}
          </Rail>
        </Block>
      )}
      {forYouError && (
        <Block title="Pour toi">
          <ErrorState
            message={forYouError}
            onRetry={stateError ? () => void loadState() : forYou.retry}
          />
        </Block>
      )}
      {live && live.length > 0 && (
        <Block title="En direct">
          <div ref={channels}>
            {live.map((entry) => (
              <LiveRow
                key={titleKey(entry)}
                entry={entry}
                favorite={isLiked(entry, liked)}
                now={programmes.get(channelKey(entry))}
                even
              />
            ))}
          </div>
        </Block>
      )}
      {liveError && (
        <Block title="En direct">
          <ErrorState message={liveError} onRetry={favorites.retry} />
        </Block>
      )}
      {pending && <PageState onRetry={resume.retry} />}
    </div>
  )
}

/** Le dernier titre commencé : le bouton le lance, l'affiche ouvre sa fiche. */
function Resume({ item }: { item: ResumeItem }): ReactElement {
  const { push } = useNav()
  const { title, episode } = splitEpisode(item.title)
  /** `null` : un épisode sans série, qui n'a pas de fiche. */
  const route = resumeRoute(item)
  const play = (): void => void launch({ ...resumeRequest(item), startSecs: item.positionSecs })
  const progress = item.durationSecs ? item.positionSecs / item.durationSecs : 0

  return (
    <section className="mx-4 flex gap-3.5 rounded-[18px] bg-surface-raised p-3.5 min-[640px]:max-w-[560px]">
      <h2 className="sr-only">Reprendre</h2>
      <button
        type="button"
        aria-label={route ? `Ouvrir la fiche : ${title}` : `Lire : ${title}`}
        onClick={() => (route ? push(route) : play())}
        className="w-[104px] flex-none self-start rounded-[10px]"
      >
        <Poster src={item.image} alt="" className="aspect-[2/3] w-full rounded-[10px]" />
      </button>
      <div className="flex min-w-0 flex-1 flex-col justify-between gap-3">
        <div>
          <h3 className="mb-1 line-clamp-3 text-[22px] leading-[1.1] font-extrabold hyphens-auto wrap-anywhere">
            {title}
          </h3>
          <p className="text-[13px] text-gray-400">
            {episode && <span className="block">{episode}</span>}
            <span className="block">{resumeCaption(item).replace(/^Reste/, 'Il reste')}</span>
            {item.sourceName && <span className="block truncate">{item.sourceName}</span>}
          </p>
          {progress > 0 && <ProgressBar value={progress} className="mt-2.5 h-1! bg-gray-800!" />}
        </div>
        <Button onClick={play}>
          <IconPlay size={18} className="flex-none" />
          {item.nextUp ? 'Regarder' : 'Reprendre'}
        </Button>
      </div>
    </section>
  )
}
