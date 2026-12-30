/**
 * Which favourite a star stands for. Two connections can give the same number to two titles:
 * a favourite is always named with the source it was starred on. Without it the main process
 * takes the main connection, and the star of one title would add or remove another, on
 * every device of the household.
 */
import { DEFAULT_SOURCE_ID } from '@shared/index'
import type { AddFavoriteRequest, FavoriteItem, FavoriteKind } from '@shared/index'

type Named = Pick<FavoriteItem, 'itemId' | 'sourceId'>

/** What the star of a favourite already listed adds or removes: that very one. */
export function requestOf(f: FavoriteItem): AddFavoriteRequest {
  return {
    sourceId: f.sourceId ?? DEFAULT_SOURCE_ID,
    kind: f.kind,
    itemId: f.itemId,
    name: f.name,
    image: f.image,
    containerExtension: f.containerExtension,
    categoryId: f.categoryId
  }
}

/**
 * Whether the star of this title is lit. Always give the source: without it this reads the
 * default one, where the main process would act on the main connection, which can be another.
 */
export function isStarred(list: readonly Named[], itemId: number, sourceId?: string): boolean {
  return list.some(
    (f) =>
      f.itemId === itemId && (f.sourceId ?? DEFAULT_SOURCE_ID) === (sourceId ?? DEFAULT_SOURCE_ID)
  )
}

/** What pressing the star does: always the opposite of what it shows. */
export function starChange(
  list: readonly Named[],
  req: Pick<AddFavoriteRequest, 'itemId' | 'sourceId'>
): 'add' | 'remove' {
  return isStarred(list, req.itemId, req.sourceId) ? 'remove' : 'add'
}

/** Presses the star of `req`: adds or removes that title, on its own source. */
export function pressStar<T>(
  list: readonly Named[],
  req: AddFavoriteRequest,
  to: {
    add: (req: AddFavoriteRequest) => T
    remove: (kind: FavoriteKind, itemId: number, sourceId?: string) => T
  }
): T {
  return starChange(list, req) === 'remove'
    ? to.remove(req.kind, req.itemId, req.sourceId)
    : to.add(req)
}
