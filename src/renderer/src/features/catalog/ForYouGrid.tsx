/**
 * « Pour toi » entry of the Films / Séries sidebars: local recommendations
 * (window.api.reco.forYou) shown as the grid, each poster with its reason.
 * Same remote-control model as the other grids: one focusable for the grid,
 * arrows move an index, OK opens.
 */
import { useCallback, useEffect, useState, type ReactElement } from 'react'
import { titleOf } from '@shared/displayName'
import type { RecoItem, RecoKind } from '@shared/index'
import { api, unwrap } from '../../lib/ipc'
import { useToast } from '../../lib/toast'
import { useConnections } from '../../lib/connections'
import { sameReco } from '../home/HomeScreen'
import { useGridNavigation } from '../../lib/remote/useGridNavigation'
import {
  EmptyState,
  ErrorState,
  FocusButton,
  IconStar,
  IconX,
  LoadingState,
  Poster
} from '../../components/ui'
import { formatRating } from '../../lib/format'

const MIN_CARD_WIDTH = 168
const GAP = 20

export function ForYouGrid({
  kind,
  focusKey,
  onOpen,
  onCount
}: {
  kind: RecoKind
  focusKey: string
  onOpen: (item: RecoItem) => void
  /** Number of suggestions, once known (for the header line). */
  onCount?: (n: number) => void
}): ReactElement {
  const toast = useToast()
  const { scope } = useConnections()
  const [items, setItems] = useState<RecoItem[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [width, setWidth] = useState(0)
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    let alive = true
    setError(null)
    api()
      .reco.forYou({ kind, limit: 60, sourceScope: scope })
      .then((r) => {
        if (alive) setItems(unwrap(r))
      })
      .catch((e: unknown) => {
        if (alive) setError(e instanceof Error ? e.message : String(e))
      })
    return () => {
      alive = false
    }
  }, [kind, attempt, scope])

  useEffect(() => {
    if (items) onCount?.(items.length)
  }, [items, onCount])

  const list = items ?? []
  const columns = Math.max(1, Math.floor((width + GAP) / (MIN_CARD_WIDTH + GAP)))
  const nav = useGridNavigation<HTMLDivElement>({
    count: list.length,
    columns,
    hasMore: false,
    onLoadMore: () => undefined,
    onActivate: (i) => {
      const item = list[i]
      if (item) onOpen(item)
    },
    focusKey
  })
  const scrollRef = nav.ref
  const { activeIndex, focused } = nav

  useEffect(() => {
    const el = scrollRef.current
    if (!el) return
    const ro = new ResizeObserver(() => setWidth(el.clientWidth))
    ro.observe(el)
    setWidth(el.clientWidth)
    return () => ro.disconnect()
  }, [scrollRef])

  useEffect(() => {
    // Remote / keyboard only: a mouse hover must not scroll the grid.
    if (!focused || document.documentElement.dataset.input !== 'keys') return
    scrollRef.current
      ?.querySelector(`[data-index="${activeIndex}"]`)
      ?.scrollIntoView({ block: 'nearest' })
  }, [activeIndex, focused, scrollRef])

  const dismiss = useCallback(
    (item: RecoItem) => {
      setItems((cur) => cur?.filter((i) => !sameReco(i, item)) ?? cur)
      void api()
        .reco.dismiss(item.kind, item.itemId, item.sourceId)
        .then(() => toast.show(`« ${titleOf(item)} » ne sera plus proposé.`))
        .catch(() => {})
    },
    [toast]
  )

  // Remote control: the grid is one focusable, so « Pas intéressé » for the
  // selected title sits above it (↑ from the grid), visible in keys mode.
  const activeItem = list[activeIndex]
  const keysMode = document.documentElement.dataset.input === 'keys'

  return (
    <div className="flex h-full flex-col">
      {keysMode && activeItem && (
        <div className="flex shrink-0 justify-end px-2 pt-1">
          <FocusButton
            focusKey={`${focusKey}-dismiss`}
            type="button"
            onClick={() => dismiss(activeItem)}
            className="inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-xs text-gray-300 hover:text-white data-[remote-focus=true]:bg-white/[0.08] data-[remote-focus=true]:text-white"
          >
            <IconX size={12} /> Pas intéressé par « {titleOf(activeItem)} »
          </FocusButton>
        </div>
      )}
      <div
        ref={scrollRef}
        tabIndex={-1}
        data-remote=""
        className="min-h-0 flex-1 overflow-y-auto p-2 outline-none"
      >
        {error ? (
          <ErrorState
            message={error}
            onRetry={() => setAttempt((n) => n + 1)}
            retryLabel="Réessayer"
          />
        ) : items == null ? (
          <LoadingState label="Calcul des suggestions…" />
        ) : list.length === 0 ? (
          <EmptyState
            icon={<IconStar size={36} />}
            title="Pas encore de suggestion"
            description="Regarde quelques titres ou mets le catalogue à jour : les suggestions s’affineront avec ce que tu regardes."
          />
        ) : (
          <div
            className="grid gap-5"
            style={{ gridTemplateColumns: `repeat(auto-fill, minmax(${MIN_CARD_WIDTH}px, 1fr))` }}
          >
            {list.map((item, i) => {
              const name = titleOf(item)
              return (
                <div
                  key={`${item.sourceId}:${item.itemId}`}
                  className="group relative flex min-w-0 flex-col"
                >
                  <button
                    type="button"
                    data-index={i}
                    data-remote-focus={focused && i === activeIndex}
                    data-remote=""
                    onClick={() => onOpen(item)}
                    onMouseDown={() => {
                      nav.setActiveIndex(i)
                      nav.focusSelf()
                    }}
                    title={name}
                    className="remote-card flex w-full min-w-0 flex-col gap-1.5 rounded-xl text-left focus-visible:outline-none"
                  >
                    <span className="relative block aspect-[2/3] w-full overflow-hidden rounded-xl shadow-poster ring-1 ring-white/5 transition-all duration-200 group-hover:-translate-y-1 group-hover:shadow-poster-hover">
                      <Poster src={item.image} alt={name} className="h-full w-full" />
                      {item.rating != null && item.rating > 0 && (
                        <span className="absolute left-2 top-2 inline-flex items-center gap-1 rounded-md bg-gray-950/90 px-1.5 py-0.5 text-xs font-semibold text-amber-300">
                          <IconStar size={12} /> {formatRating(item.rating)}
                        </span>
                      )}
                    </span>
                    <span className="mt-1 line-clamp-2 text-sm font-semibold text-gray-100">
                      {name}
                    </span>
                    {item.year != null && (
                      <span className="text-xs text-gray-400">{item.year}</span>
                    )}
                    <span className="text-xs leading-snug text-amber-300">{item.reason}</span>
                  </button>
                  <button
                    type="button"
                    tabIndex={-1}
                    onClick={() => dismiss(item)}
                    title="Pas intéressé"
                    aria-label={`Pas intéressé par ${name}`}
                    className="absolute right-2 top-2 hidden h-8 w-8 items-center justify-center rounded-full bg-gray-950/90 text-gray-300 hover:text-white group-hover:flex"
                  >
                    <IconX size={14} />
                  </button>
                </div>
              )
            })}
          </div>
        )}
      </div>
    </div>
  )
}
