import { memo, type ReactElement } from 'react'
import { CardCaption } from '../../components/CardCaption'
import { titleOf, versionsBadge } from '@shared/displayName'
import type { SeriesStream } from '@shared/index'
import { Poster, IconStar } from '../../components/ui'
import { SourceBadge } from '../../components/SourceScopeBar'
import { LanguageBadge } from '../../components/LanguageBadge'
import { formatRating } from '../../lib/format'

function SeriesCardImpl({
  series,
  onSelect,
  index,
  active = false,
  onPointerSelect
}: {
  series: SeriesStream
  onSelect: (series: SeriesStream) => void
  /** Position in a remote-navigable grid (to scroll the active card into view). */
  index?: number
  /** Selected by the remote control (the grid owns the selection). */
  active?: boolean
  /** Mouse press: the grid moves its selection here. */
  onPointerSelect?: () => void
}): ReactElement {
  const title = titleOf(series)
  const versions = versionsBadge(series)
  return (
    <button
      type="button"
      onClick={() => onSelect(series)}
      onMouseDown={onPointerSelect}
      data-index={index}
      data-remote-focus={active}
      data-remote=""
      className="remote-card group flex rounded-xl w-full min-w-0 flex-col text-left focus-visible:outline-none"
      title={title}
    >
      <div className="relative aspect-[2/3] w-full overflow-hidden rounded-xl shadow-poster ring-1 ring-white/5 transition-all duration-200 group-hover:-translate-y-1 group-hover:shadow-poster-hover group-hover:ring-accent/40 group-focus-visible:ring-2 group-focus-visible:ring-accent">
        <Poster src={series.cover} alt={title} className="h-full w-full" />
        <div className="pointer-events-none absolute inset-x-0 top-0 flex items-start justify-between p-2">
          {series.rating != null && series.rating > 0 ? (
            <span className="flex items-center gap-1 rounded-md bg-gray-950/90 px-1.5 py-0.5 text-xs font-semibold text-amber-300">
              <IconStar size={11} /> {formatRating(series.rating)}
            </span>
          ) : (
            <span />
          )}
          <div className="flex flex-col items-end gap-1">
            <SourceBadge sourceId={series.sourceId} />
            <LanguageBadge audio={series.langAudio} subFr={series.subFr} />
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
      </div>
      <CardCaption title={title} meta={series.year ?? '—'} />
    </button>
  )
}

export const SeriesCard = memo(SeriesCardImpl)
