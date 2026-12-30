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
