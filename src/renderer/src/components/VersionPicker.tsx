import { useEffect, useState, type ReactElement } from 'react'
import type { Result, TitleVersions } from '@shared/index'
import { versionTexts } from '@shared/displayName'
import { useConnections } from '../lib/connections'
import { FocusButton } from './ui'

type Copy = {
  sourceId?: string
  name: string
  versionLabel?: string
  containerExtension?: string | null
}

/**
 * The copies of the title whose page is open, asked once per copy shown. Empty until the
 * answer comes, and when it fails: the page then simply offers no choice.
 */
export function useTitleVersions<T>(
  ask: () => Promise<Result<TitleVersions<T>>>,
  key: string
): T[] {
  const [versions, setVersions] = useState<T[]>([])
  useEffect(() => {
    let current = true
    ask()
      .then((r) => {
        if (current && r.ok) setVersions(r.data.versions)
      })
      .catch(() => undefined)
    return () => {
      current = false
    }
    // `ask` is rebuilt at every render; `key` says when the question changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key])
  return versions
}

/**
 * « Version : FR · 4K | VOSTFR · HD » — shown only when the title has several copies among
 * the sources shown. Each entry carries the provider's own name for the copy (its tooltip),
 * so nothing is hidden by the grouping.
 */
export function VersionPicker<T extends Copy>({
  versions,
  isCurrent,
  onPick,
  markOf
}: {
  versions: readonly T[]
  isCurrent: (copy: T) => boolean
  onPick: (copy: T) => void
  /** What was done with this copy (« vu », « en cours »): each copy has its own history. */
  markOf?: (copy: T) => string | null
}): ReactElement | null {
  const { nameOf } = useConnections()
  if (versions.length < 2) return null
  const severalSources = new Set(versions.map((v) => v.sourceId ?? '')).size > 1
  const texts = versionTexts(versions, (v) => (severalSources ? nameOf(v.sourceId) : null))
  return (
    <div className="mt-3 flex flex-wrap items-center gap-1.5" role="group" aria-label="Version">
      <span className="text-sm text-gray-400">Version :</span>
      {versions.map((v, i) => {
        const current = isCurrent(v)
        const mark = markOf?.(v)
        return (
          <FocusButton
            key={`${v.sourceId ?? ''}:${i}`}
            type="button"
            aria-pressed={current}
            title={v.name}
            onClick={() => {
              if (!current) onPick(v)
            }}
            className={
              'rounded-full px-2.5 py-0.5 text-xs transition-colors ' +
              (current
                ? 'bg-white/15 font-semibold text-white ring-1 ring-white/30'
                : 'bg-white/[0.04] text-gray-300 hover:bg-white/[0.1] hover:text-white')
            }
          >
            {texts[i]}
            {mark && <span className="ml-1 text-emerald-300">({mark})</span>}
          </FocusButton>
        )
      })}
    </div>
  )
}
