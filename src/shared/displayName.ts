/**
 * Name as shown on screen. The provider prefixes nearly every French title
 * with its language ("FR - Dune", "|FR| TF1 UHD", "[FR] Cheval TV", "FR | M6"): on a TV that
 * tag eats most of a card's width for no information, so it is hidden.
 * Other language tags (|US|, |BE|, AF -…) stay: they tell what is NOT French.
 * Display only: search, sort, file names and stored data keep the raw name.
 */
const FR_PREFIX = /^\s*[|[]?\s*FR\.?\s*[-|:\]]\s*/i

export function displayName(name: string): string {
  const stripped = name.replace(FR_PREFIX, '')
  return stripped.trim() === '' ? name : stripped
}

/**
 * The title of a film or series on a card: the clean title its copies share once the
 * catalogue is grouped ("Dune" for "FR - Dune (2021) 4K" and "MULTI - Dune (2021) FHD"),
 * else its name as above.
 */
export function titleOf(item: { name: string; displayName?: string }): string {
  return item.displayName ? item.displayName : displayName(item.name)
}

/** « 3 versions » on a card whose title has several copies; null when it has one. */
export function versionsBadge(item: { versionCount?: number }): string | null {
  const n = item.versionCount ?? 1
  return n > 1 ? `${n} versions` : null
}

/**
 * What the « Version » picker says of the copy at place `index`: what tells it apart (or
 * « Version n » when the grouping found nothing to say), its file type, and the source it
 * comes from when the copies come from several.
 */
export function versionText(
  index: number,
  copy: { versionLabel?: string; containerExtension?: string | null },
  source?: string | null
): string {
  const ext = copy.containerExtension?.trim()
  const parts = [copy.versionLabel || `Version ${index + 1}`]
  if (ext) parts.push(ext.toUpperCase())
  return parts.join(' · ') + (source ? ` — ${source}` : '')
}

/**
 * The text of every copy the picker offers, in order. Copies nothing tells apart (the same
 * label, file type and source) are numbered from the second: « FR · 4K · MKV (2) ».
 */
export function versionTexts<
  T extends { versionLabel?: string; containerExtension?: string | null }
>(copies: readonly T[], sourceOf: (copy: T) => string | null = () => null): string[] {
  const seen = new Map<string, number>()
  return copies.map((copy, i) => {
    const text = versionText(i, copy, sourceOf(copy))
    const n = (seen.get(text) ?? 0) + 1
    seen.set(text, n)
    return n > 1 ? `${text} (${n})` : text
  })
}

/**
 * The copy a title's card opens on: the one watched last, or downloaded, among those its page
 * offers, else `opened` (the card's own). `idOf` reads a copy's id in its source.
 */
export function copyToOpen<T extends { sourceId?: string }>(
  opened: T,
  title: {
    versions: readonly T[]
    toOpen: { sourceId: string; id: number } | null
  } | null,
  idOf: (copy: T) => number
): T {
  const w = title?.toOpen
  if (!title || !w) return opened
  return title.versions.find((v) => idOf(v) === w.id && v.sourceId === w.sourceId) ?? opened
}
