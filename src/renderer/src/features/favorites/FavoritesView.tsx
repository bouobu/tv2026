import { type ReactElement } from 'react'
import { CardCaption } from '../../components/CardCaption'
import { displayName } from '@shared/displayName'
import type { FavoriteItem, FavoriteKind } from '@shared/index'
import { useFavorites } from '../../lib/favorites'
import { requestOf } from '../../lib/favouriteRequest'
import {
  Badge,
  Button,
  FocusButton,
  Poster,
  EmptyState,
  IconStar,
  IconPlay,
  IconTv
} from '../../components/ui'
import { FavoriteButton } from './FavoriteButton'

function OfflineBadge(): ReactElement {
  return (
    <span title="Source indisponible depuis le dernier rafraîchissement">
      <Badge tone="danger">Hors ligne</Badge>
    </span>
  )
}

/**
 * Renders the favorites of one section. Movies/series use a poster grid; live
 * uses a channel list. Unavailable favorites are kept but flagged "Hors ligne".
 */
export function FavoritesView({
  kind,
  onActivate,
  onOpenGuide
}: {
  kind: FavoriteKind
  /** Open (movie/series) or play (live) the favorite. */
  onActivate: (item: FavoriteItem) => void
  /** Live only: open the programme guide for a favorite channel. */
  onOpenGuide?: (item: FavoriteItem) => void
}): ReactElement {
  const { lists } = useFavorites()
  const items = lists[kind]

  if (items.length === 0) {
    return (
      <EmptyState
        icon={<IconStar size={36} />}
        title="Aucun favori"
        description={
          kind === 'live'
            ? 'Ajoutez des chaînes en favori avec l’étoile pour les retrouver ici.'
            : 'Ajoutez des films ou séries en favori avec l’étoile pour les retrouver ici.'
        }
      />
    )
  }

  // Live → list of channel-style rows.
  if (kind === 'live') {
    return (
      <div className="h-full overflow-y-auto px-1 py-1">
        <div className="space-y-2">
          {items.map((f) => (
            <div
              key={`${f.sourceId ?? 'default'}:${f.itemId}`}
              className="flex items-center gap-3 rounded-lg border border-white/10 bg-surface-raised p-3"
            >
              {/* Logo + name: one click target that plays the channel. */}
              <FocusButton
                type="button"
                disabled={!f.available}
                onClick={() => onActivate(f)}
                title={f.available ? `Regarder ${displayName(f.name)}` : undefined}
                className="group flex min-w-0 flex-1 items-center gap-3 text-left"
              >
                <span className="block h-10 w-16 shrink-0 overflow-hidden rounded bg-surface-sunken">
                  <Poster src={f.image} alt={displayName(f.name)} className="h-full w-full object-contain" />
                </span>
                <span className="block min-w-0 flex-1">
                  <span className="block truncate text-sm font-medium text-gray-100 group-enabled:group-hover:text-white group-enabled:group-hover:underline">
                    {displayName(f.name)}
                  </span>
                  {!f.available && (
                    <span className="mt-1 block">
                      <OfflineBadge />
                    </span>
                  )}
                </span>
              </FocusButton>
              {onOpenGuide && (
                <Button
                  size="sm"
                  variant="ghost"
                  icon={<IconTv size={14} />}
                  title="Guide des programmes"
                  onClick={() => onOpenGuide(f)}
                >
                  Guide
                </Button>
              )}
              <Button
                size="sm"
                variant="secondary"
                icon={<IconPlay size={14} />}
                disabled={!f.available}
                onClick={() => onActivate(f)}
              >
                Regarder
              </Button>
              <FavoriteButton req={requestOf(f)} variant="icon" />
            </div>
          ))}
        </div>
      </div>
    )
  }

  // Movies / series → poster grid.
  return (
    <div className="h-full overflow-y-auto px-1 py-1">
      <div
        className="grid gap-4"
        style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(168px, 1fr))' }}
      >
        {items.map((f) => (
          <div
            key={`${f.sourceId ?? 'default'}:${f.itemId}`}
            className="group relative flex w-full min-w-0 flex-col"
          >
            <FocusButton
              type="button"
              onClick={() => onActivate(f)}
              className="remote-card flex w-full min-w-0 flex-col rounded-lg text-left focus-visible:outline-none"
              title={displayName(f.name)}
            >
              <div className="relative aspect-[2/3] w-full overflow-hidden rounded-lg shadow-poster ring-1 ring-white/5 transition-all duration-200 group-hover:-translate-y-1 group-hover:ring-accent/40">
                <Poster src={f.image} alt={displayName(f.name)} className="h-full w-full" />
                {!f.available && (
                  <div className="absolute inset-x-0 bottom-0 flex justify-center bg-black/60 py-1 backdrop-blur">
                    <OfflineBadge />
                  </div>
                )}
              </div>
              <CardCaption title={displayName(f.name)} />
            </FocusButton>
            {/* Unpin (top-right): on hover, or when the card is selected with the remote. */}
            <div className="absolute right-1 top-1 rounded-md bg-black/50 opacity-0 backdrop-blur transition-opacity group-hover:opacity-100 group-has-[[data-remote-focus=true]]:opacity-100">
              <FavoriteButton req={requestOf(f)} variant="icon" />
            </div>
          </div>
        ))}
      </div>
    </div>
  )
}
