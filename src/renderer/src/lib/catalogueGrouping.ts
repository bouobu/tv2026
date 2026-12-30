/**
 * A catalogue imported by a version of the app that did not group the copies of a title: it
 * is grouped once, the window already there and saying so, since the app answers nothing
 * for the few seconds it takes. Returns whether the lists have to be read again.
 */
import type { CatalogApi } from '@shared/index'

export const GROUPING_TEXT = 'Regroupement des versions de chaque titre : quelques secondes…'
/** The window was reloaded during « Tout mettre à jour »: the download may take minutes. */
export const UPDATING_TEXT =
  'Mise à jour du catalogue en cours, puis regroupement des versions de chaque titre…'

export async function groupCatalogueOnce(
  catalog: Pick<CatalogApi, 'groupingNeeded' | 'group'>,
  /** What to show, or null: nothing any more. */
  say: (text: string | null) => void,
  /** Resolves once what was said is on the screen. */
  shown: () => Promise<void>
): Promise<boolean> {
  try {
    const r = await catalog.groupingNeeded()
    if (!r.ok || !r.data.needed) return false
    say(r.data.updating ? UPDATING_TEXT : GROUPING_TEXT)
    await shown()
    return (await catalog.group()).ok
  } catch {
    // The copies stay listed one by one; the next start tries again.
    return false
  } finally {
    say(null)
  }
}

/** The window has painted; or it is hidden (started in the tray) and will not. */
export function painted(): Promise<void> {
  return new Promise((resolve) => {
    // Two frames, and the time for the window to be shown after its first one.
    requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(resolve, 250)))
    setTimeout(resolve, 2000)
  })
}
