/**
 * Une réponse du PC pour une page, relue quand une lecture commence ou finit, et
 * quand une mise à jour du catalogue se termine.
 */
import { useEffect, useState } from 'react'
import { api, type Params } from './api'
import { titleKey } from './format'
import { phonePlayer } from './launch'
import { peek, useResource } from './resource'
import { usePhone } from './store'
import { activeScreens } from './target'

/** La désignation d'un titre dans l'adresse d'une fiche. */
export const titleParams = (id: number, sourceId?: string): Params => ({
  id: String(id),
  ...(sourceId ? { sourceId } : {})
})

/** `params` à `null` : ils ne sont pas encore connus, rien n'est demandé. */
export function usePageData<T>(
  key: string,
  path: string,
  params?: Params | null,
  timeoutMs?: number
): ReturnType<typeof useResource<T>> {
  // `null` pendant qu'elle tourne, ignoré : on garde la fin d'avant.
  const finishedAt = usePhone((s) => s.refresh?.finishedAt ?? null)
  const [updatedAt, setUpdatedAt] = useState(finishedAt)
  if (finishedAt !== null && finishedAt !== updatedAt) setUpdatedAt(finishedAt)
  const playing = usePhone((s) =>
    [s.connected, activeScreens(s), s.tv?.player.title, s.player?.title].join()
  )
  const stamp = `${playing},${updatedAt}`
  return useResource<T>(
    key,
    params === null
      ? null
      : async (signal) => {
          // La position d'une lecture d'ici part encore : la relire après, pas avant.
          await phonePlayer.settled()
          return api.get<T>(path, params, { signal, timeoutMs })
        },
    stamp
  )
}

/** Ce qu'on demande pour la fiche : la copie déjà ouverte, sinon celle de l'adresse. */
export function openedParams(
  route: { id: number; sourceId?: string; latest?: boolean; scope?: string },
  opened: { id: number; sourceId?: string } | null,
  source: string
): Params {
  const { id, sourceId } = opened ?? route
  return {
    ...titleParams(id, sourceId),
    ...(route.latest && !opened ? { latest: '1' } : {}),
    source: route.scope ?? source
  }
}

/**
 * La fiche d'un titre. Une carte ouvre la copie regardée en dernier : une fois lue,
 * c'est celle-là qu'on relit, et elle ne change plus sous le doigt.
 */
export function useTitlePage<T extends { id: number; sourceId?: string }>(
  kind: 'movie' | 'series',
  route: { id: number; sourceId?: string; latest?: boolean; scope?: string }
): ReturnType<typeof useResource<T>> & { page: string } {
  const page =
    titleKey({ kind, ...route }) +
    (route.latest ? ':latest' : '') +
    (route.scope ? `:${route.scope}` : '')
  const source = usePhone((s) => (s.server ? s.sourceScope : null))
  const [arrivedWith] = useState(() => peek(page).read)
  const [opened, setOpened] = useState<{ id: number; sourceId?: string } | null>(null)
  const result = usePageData<T>(
    page,
    `/api/${kind}`,
    source === null ? null : openedParams(route, opened, source)
  )
  const { data, read } = result
  useEffect(() => {
    if (data && read !== arrivedWith && !opened) setOpened({ id: data.id, sourceId: data.sourceId })
  }, [data, read, arrivedWith, opened])
  return { ...result, page }
}
