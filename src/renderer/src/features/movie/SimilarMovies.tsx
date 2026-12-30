/**
 * « Si tu aimes … » on a movie page: titles from the same category, best rated
 * first, computed locally (main/store/recoRepo). Hidden when there is nothing.
 */
import { useEffect, useState, type ReactElement } from 'react'
import { displayName, titleOf } from '@shared/displayName'
import type { RecoItem, VodStream } from '@shared/index'
import { api } from '../../lib/ipc'
import { useFocusItem } from '../../lib/remote/focus'
import { Poster, IconStar } from '../../components/ui'
import { recoToVod } from '../home/HomeScreen'

export function SimilarMovies({
  streamId,
  sourceId,
  title,
  onOpen
}: {
  streamId: number
  sourceId?: string
  title: string
  onOpen: (s: VodStream) => void
}): ReactElement | null {
  const [items, setItems] = useState<RecoItem[]>([])
  useEffect(() => {
    let alive = true
    api()
      .reco.similar({ kind: 'movie', itemId: streamId, sourceId, limit: 8 })
      .then((r) => alive && r.ok && setItems(r.data))
      .catch(() => {})
    return () => {
      alive = false
    }
  }, [streamId, sourceId])
  if (items.length === 0) return null
  return (
    <section className="mt-8 flex flex-col gap-3 border-t border-gray-800 pt-6">
      <div>
        <h2 className="text-lg font-extrabold">Si tu aimes {displayName(title)}</h2>
        <p className="text-xs text-gray-400">{items[0]!.reason}</p>
      </div>
      <div className="grid grid-cols-[repeat(auto-fill,minmax(110px,1fr))] gap-4">
        {items.map((i) => (
          <SimilarCard
            key={`${i.sourceId}:${i.itemId}`}
            item={i}
            onOpen={() => onOpen(recoToVod(i))}
          />
        ))}
      </div>
    </section>
  )
}

function SimilarCard({ item, onOpen }: { item: RecoItem; onOpen: () => void }): ReactElement {
  const { ref, itemProps } = useFocusItem<HTMLButtonElement>()
  const name = titleOf(item)
  return (
    <button
      ref={ref}
      {...itemProps}
      type="button"
      onClick={onOpen}
      title={name}
      className="remote-card flex flex-col gap-1.5 text-left"
    >
      <span className="relative block aspect-[2/3] overflow-hidden rounded-lg">
        <Poster src={item.image} alt={name} className="h-full w-full" />
        {item.rating != null && item.rating > 0 && (
          <span className="absolute left-1.5 top-1.5 inline-flex items-center gap-1 rounded bg-gray-950/90 px-1 py-0.5 text-[11px] font-semibold text-amber-300">
            <IconStar size={11} /> {item.rating.toFixed(1).replace('.', ',')}
          </span>
        )}
      </span>
      <span className="line-clamp-2 text-xs font-medium text-gray-200">{name}</span>
    </button>
  )
}
