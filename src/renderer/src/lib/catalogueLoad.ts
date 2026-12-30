/**
 * What the screens say of the first catalogue of a provider received from the household:
 * being fetched, waiting for what plays, or not fetched and why.
 */
import type { CatalogueLoad, ErrorCode, IptvConnectionProfile, SourceScope } from '@shared/index'
import { GROUPING_TEXT } from './catalogueGrouping'
import { IpcError, describeError } from './ipc'

const reason = (error: { code: string; message: string }): string =>
  describeError(new IpcError({ code: error.code as ErrorCode, message: error.message }))

/** One line under a connection, in the settings. */
export function catalogueLine(load: CatalogueLoad): string {
  switch (load.state) {
    case 'loading':
      return 'Chargement de son catalogue…'
    case 'grouping':
      return GROUPING_TEXT
    case 'waiting':
      return 'Son catalogue se chargera après la lecture ou le téléchargement en cours.'
    case 'failed':
      return `Son catalogue n’a pas pu être chargé en entier. ${reason(load.error)} Utilisez « Actualiser » pour réessayer.`
  }
}

/** The connections an empty list stands for. */
function shown(
  connections: readonly IptvConnectionProfile[],
  scope: SourceScope
): IptvConnectionProfile[] {
  if (scope === 'mix') return connections.filter((c) => c.isMaster || c.includeInMix)
  if (scope === 'master') return connections.filter((c) => c.isMaster)
  return connections.filter((c) => c.id === scope)
}

/** What an empty list says instead of « lancez un rafraîchissement »; null: nothing special. */
export function emptyCatalogue(
  connections: readonly IptvConnectionProfile[],
  scope: SourceScope
): { title: string; description: string } | null {
  const loads = shown(connections, scope).flatMap((c) => (c.catalogueLoad ? [c.catalogueLoad] : []))
  if (loads.some((l) => l.state === 'loading' || l.state === 'grouping'))
    return {
      title: 'Chargement du catalogue…',
      description:
        'Ce fournisseur vient d’être reçu d’un appareil de la maison. Ses titres vont apparaître ici.'
    }
  if (loads.some((l) => l.state === 'waiting'))
    return {
      title: 'Catalogue en attente',
      description: 'Il se chargera après la lecture ou le téléchargement en cours.'
    }
  const failed = loads.find((l) => l.state === 'failed')
  if (failed?.state === 'failed')
    return {
      title: 'Catalogue non chargé',
      description: `${reason(failed.error)} Réessayez avec « Actualiser », dans les Réglages.`
    }
  return null
}

/** The titles of a provider are being grouped: the app answers nothing for some seconds. */
export function groupingNow(connections: readonly IptvConnectionProfile[]): string | null {
  return connections.some((c) => c.catalogueLoad?.state === 'grouping') ? GROUPING_TEXT : null
}

/** What changed since the last look, to say in passing; at most one line per connection. */
export function catalogueNews(
  before: readonly IptvConnectionProfile[],
  now: readonly IptvConnectionProfile[]
): { message: string; tone: 'success' | 'error' }[] {
  const news: { message: string; tone: 'success' | 'error' }[] = []
  for (const c of now) {
    const was = before.find((b) => b.id === c.id)?.catalogueLoad
    if (c.catalogueLoad?.state === 'failed') {
      if (was?.state !== 'failed')
        news.push({
          message: `Le catalogue de « ${c.name} » n’a pas pu être chargé. ${reason(c.catalogueLoad.error)}`,
          tone: 'error'
        })
    } else if (!c.catalogueLoad && c.configured && was && was.state !== 'failed')
      news.push({ message: `Catalogue de « ${c.name} » chargé.`, tone: 'success' })
  }
  return news
}
