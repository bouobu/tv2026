/**
 * What the phone and TV pages of a title need of the store: its copies among the sources
 * shown, and the one watched last. The same rule as the PC's own page.
 */
import * as catalogRepo from '../store/catalogRepo'
import * as seriesRepo from '../store/seriesRepo'
import { lastPlayedAmong } from '../store/titleChoicesRepo'
import type { TitleCopies } from './RemoteServer'

export function titleCopies(
  kind: 'movie' | 'series',
  itemId: number,
  sourceId: string,
  sourceIds?: readonly string[]
): TitleCopies {
  const versions =
    kind === 'movie'
      ? catalogRepo.listVersions(itemId, sourceId, sourceIds).map((v) => ({
          id: v.streamId,
          sourceId: v.sourceId ?? sourceId,
          versionLabel: v.versionLabel,
          containerExtension: v.containerExtension
        }))
      : seriesRepo.listVersions(itemId, sourceId, sourceIds).map((v) => ({
          id: v.seriesId,
          sourceId: v.sourceId ?? sourceId,
          versionLabel: v.versionLabel
        }))
  return { versions, watched: lastPlayedAmong(kind, versions) }
}
