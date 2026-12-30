import type { ReactElement } from 'react'
import type { TitleVersion } from '@shared/types/phoneApi'
import { nav } from '../lib/nav'
import { Chips } from './Chips'

/** Les copies d'un titre, quand il en a plusieurs. En choisir une ouvre sa fiche ici même. */
export function VersionChips({
  kind,
  scope,
  versions
}: {
  kind: 'movie' | 'series'
  /** Celle de la fiche : les versions proposées restent les mêmes. */
  scope: string | undefined
  versions: TitleVersion[]
}): ReactElement | null {
  if (versions.length < 2) return null
  const current = versions.findIndex((v) => v.current)
  return (
    <div className="mt-3">
      <Chips
        label="Version"
        options={versions.map((v, i) => ({ value: String(i), label: v.label }))}
        value={String(current)}
        onChange={(i) => {
          const { id, sourceId } = versions[Number(i)]!
          if (Number(i) !== current)
            nav.replace({ page: kind, id, sourceId, ...(scope ? { scope } : {}) })
        }}
      />
    </div>
  )
}
