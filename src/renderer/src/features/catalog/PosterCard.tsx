import { memo, type ReactElement } from 'react'
import { CardCaption } from '../../components/CardCaption'
import { titleOf, versionsBadge } from '@shared/displayName'
import { effectiveLanguages, filmProgress, resolutionLabel, type VodStream } from '@shared/index'
import { Poster, Badge, IconStar, IconCheck } from '../../components/ui'
import { SourceBadge } from '../../components/SourceScopeBar'
import { LanguageBadge } from '../../components/LanguageBadge'

const UHD_IN_NAME = /\b(4K|UHD|2160p)\b/i
import { formatRating } from '../../lib/format'
import { LowQualityTag, PosterFileLabel } from '../movie/quality'
import { useFileCheck } from '../../lib/fileChecks'
import { useProgress } from '../../lib/progress'
import { WatchProgressBar } from '../progress/ProgressBar'

function PosterCardImpl({
  stream,
  downloaded,
  onSelect,
  active = false,
  onPointerSelect
}: {
  stream: VodStream
  downloaded: boolean
  onSelect: (stream: VodStream) => void
  /** Selected by the remote control (the grid owns the selection). */
  active?: boolean
  /** Mouse press: the grid moves its selection here. */
  onPointerSelect?: () => void
}): ReactElement {
  // A check made on the movie page this session wins over the list's data.
  const known = useFileCheck(stream.streamId)
  const sizeBytes = known?.sizeBytes ?? stream.fileSizeBytes
  const durationSecs = known ? known.durationSecs : stream.fileDurationSecs
  const video = known?.video ?? stream.fileVideo
  const progress = useProgress()
  const watchProgress = filmProgress(stream, (id, source) => progress.get('movie', id, source))
  const is4k = (video != null && resolutionLabel(video) === '4K') || UHD_IN_NAME.test(stream.name)
  // Tracks read on the movie page this session win over the list's language.
  const langs = known?.tracks
    ? effectiveLanguages(
        { audio: stream.langAudio ?? null, subFr: Boolean(stream.subFr) },
        known.tracks
      )
    : { audio: stream.langAudio ?? null, subFr: Boolean(stream.subFr) }
  const langProbed = Boolean(known?.tracks) || Boolean(stream.langProbed)
  const title = titleOf(stream)
  const versions = versionsBadge(stream)
  return (
    <button
      type="button"
      onClick={() => onSelect(stream)}
      onMouseDown={onPointerSelect}
      data-remote-focus={active}
      data-remote=""
      className="remote-card group flex w-full min-w-0 flex-col rounded-xl text-left focus-visible:outline-none"
      title={title}
    >
      <div className="relative aspect-[2/3] w-full overflow-hidden rounded-xl shadow-poster ring-1 ring-white/5 transition-all duration-200 group-hover:-translate-y-1 group-hover:shadow-poster-hover group-hover:ring-accent/40 group-focus-visible:ring-2 group-focus-visible:ring-accent">
        <Poster src={stream.streamIcon} alt={title} className="h-full w-full" />
        {/* Top gradient + badges */}
        <div className="pointer-events-none absolute inset-x-0 top-0 flex items-start justify-between p-2">
          {stream.rating != null && stream.rating > 0 ? (
            <span className="flex items-center gap-1 rounded-md bg-gray-950/90 px-1.5 py-0.5 text-xs font-semibold text-amber-300">
              <IconStar size={11} /> {formatRating(stream.rating)}
            </span>
          ) : (
            <span />
          )}
          <div className="flex flex-col items-end gap-1">
            <SourceBadge sourceId={stream.sourceId} />
            {downloaded && (
              <span
                className="rounded-md bg-emerald-900 px-1.5 py-0.5 text-[11px] font-semibold text-emerald-300"
                title="Téléchargé (ou dans la file) : se regarde sans connexion"
              >
                Hors-ligne
              </span>
            )}
            {is4k && (
              <span className="rounded-md bg-emerald-900 px-1.5 py-0.5 text-[11px] font-semibold text-emerald-300">
                4K
              </span>
            )}
            <LanguageBadge audio={langs.audio} subFr={langs.subFr} probed={langProbed} />
            {watchProgress?.watched && (
              <Badge tone="neutral" className="backdrop-blur">
                <IconCheck size={11} /> Vu
              </Badge>
            )}
            <LowQualityTag name={stream.name} />
            {versions && (
              <span
                className="rounded-md bg-gray-950/90 px-1.5 py-0.5 text-[11px] font-semibold text-gray-200"
                title="Plusieurs copies de ce titre : le choix se fait sur sa fiche"
              >
                {versions}
              </span>
            )}
          </div>
        </div>
        {sizeBytes ? (
          <div className="pointer-events-none absolute bottom-1.5 left-1.5">
            <PosterFileLabel sizeBytes={sizeBytes} durationSecs={durationSecs} video={video} />
          </div>
        ) : null}
        <WatchProgressBar
          progress={watchProgress}
          className="pointer-events-none absolute inset-x-0 bottom-0 rounded-none bg-black/60"
        />
      </div>
      <CardCaption title={title} meta={stream.year ?? '—'} />
    </button>
  )
}

export const PosterCard = memo(PosterCardImpl)
