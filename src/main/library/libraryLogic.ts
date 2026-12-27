/**
 * Pure rules of the Bibliothèque (no disk, no database): which files count as
 * videos, how a file name maps to an episode or to a catalogue title, how paths
 * compare, when a missing entry may be removed. Unit-tested; the scanner, the
 * feeds and the IPC handlers build on these.
 */
import path from 'path'
import { displayName } from '@shared/displayName'
import { normalizeForSearch } from '../store/searchText'

export const VIDEO_EXTENSIONS: ReadonlySet<string> = new Set([
  '.mkv',
  '.mp4',
  '.avi',
  '.divx',
  '.m4v',
  '.mov',
  '.ts',
  '.webm',
  '.wmv',
  '.mpg',
  '.mpeg'
])

/** Smaller files are samples or broken leftovers, not something to watch. */
export const MIN_VIDEO_BYTES = 1_000_000

/**
 * Words dropped from the end of a title (release tags), case-insensitive. The
 * language tags are the unambiguous ones of @shared/languages (STRONG list);
 * "vo" / "fr" / "en" stay out: they can end a real title.
 */
export const RELEASE_TAGS: ReadonlySet<string> = new Set(
  (
    'cam ts hdcam vost vostfr vostfra vostf stfr subfr vf vff vfq vfi vf2 truefrench french ' +
    'multi multivf subfrench 4k 4kl uhd fhd sd hdr hdr10 dv ' +
    '2160p 1080p 720p 480p x264 x265 h264 h265 hevc web webrip webdl bluray brrip dvdrip hdtv remux'
  ).split(' ')
)

export function isLibraryVideo(fileName: string, sizeBytes: number): boolean {
  // extname looks at the LAST extension only: "film.mkv.part" / "film.mkv.exe" fail.
  return VIDEO_EXTENSIONS.has(path.extname(fileName).toLowerCase()) && sizeBytes >= MIN_VIDEO_BYTES
}

function withoutVideoExtension(name: string): string {
  const ext = path.extname(name)
  return VIDEO_EXTENSIONS.has(ext.toLowerCase()) ? name.slice(0, -ext.length) : name
}

const EPISODE = /^(.+?)[\s._-]+s(\d{1,2})e(\d{1,3})\b/i

/** "Breaking Bad S01E02.mkv" → { series: 'Breaking Bad', season: 1, episode: 2 }. */
export function parseEpisodeName(
  name: string
): { series: string; season: number; episode: number } | null {
  const m = EPISODE.exec(withoutVideoExtension(name))
  if (!m || !m[1] || !m[2] || !m[3]) return null
  const series = m[1].replace(/[._]+/g, ' ').trim()
  if (!series) return null
  return { series, season: Number(m[2]), episode: Number(m[3]) }
}

const YEAR = /\(?\b((?:19|20)\d{2})\b\)?/g
/** Provider country/language prefixes on catalogue movie names ("CA - ", "FR -4KL ", etc.). */
const CATALOG_PREFIX = /^\s*[|[]?\s*(?:FR|CA|BE|CH|US|UK|EN|VF|VO)\.?\s*[-|:\]]\s*/i
/** Leading quality markers added by some providers ("4KL ", "UHD ", "FHD "). */
const LEADING_QUALITY = /^\s*(?:4KL|4K|UHD|FHD|HD|SD)\b[\s:|-]*/i
/** Trailing Unicode superscript quality tags ("ᵁᴴᴰ", "ˢᴰ", "ᴴᴰ", "ᶠᴴᴰ", "⁴ᴷ") or "(V)". */
const SUPERSCRIPT_QUALITY: Readonly<Record<string, string>> = {
  'ᵁ': 'u',
  'ᴴ': 'h',
  'ᴰ': 'd',
  'ˢ': 's',
  'ᶠ': 'f',
  'ᴷ': 'k',
  '⁴': '4'
}
const SUPERSCRIPT_RE = /[ᵁᴴᴰˢᶠᴷ⁴]/g
const TRAILING_V_TAG = /\s*\(\s*V\s*\)\s*$/i
/** Media-manager external ID tags ("{imdb-tt0120623}", "{tmdb-9487}"). */
const IMDB_TAG_RE = /\{imdb-(tt\d{6,10})\}/i
const EXTERNAL_ID_TAG_RE = /\s*\{(?:imdb|tmdb)-[a-z0-9_-]+\}/gi

/**
 * Extract an IMDb id from `{imdb-ttNNN}` in the file name, or (for series
 * episodes) from its parent folder names up to two levels up.
 */
export function extractImdbId(filePath: string): string | null {
  const normalized = filePath.replace(/\\/g, '/')
  let cur = normalized
  for (let depth = 0; depth < 3; depth++) {
    const base = path.posix.basename(cur)
    const m = IMDB_TAG_RE.exec(base)
    if (m?.[1]) return m[1].toLowerCase()
    const parent = path.posix.dirname(cur)
    if (!parent || parent === cur) break
    cur = parent
  }
  return null
}

/**
 * Clean display title for a scanned library file: drops the video extension and
 * media-manager external ID tags (`{imdb-tt...}`, `{tmdb-...}`), keeping year,
 * part suffixes ("- Partie 1") and language markers intact.
 */
export function cleanLibraryTitle(filePath: string): string {
  const base = path.basename(filePath)
  const stem = withoutVideoExtension(base)
  const cleaned = stem.replace(EXTERNAL_ID_TAG_RE, '').replace(/\s{2,}/g, ' ').trim()
  return cleaned || stem || base
}

/**
 * Comparable key of a movie title, for a file name as well as a catalogue name:
 * no video extension, no provider country/quality prefix, `&` aligned with `et`,
 * dots/underscores as spaces, the year taken apart (the last one; what follows
 * it is release noise), trailing release/superscript tags dropped, then search
 * normalisation.
 */
export function movieTitleKey(fileName: string): { key: string; year: number | null } {
  let title = displayName(withoutVideoExtension(fileName))
  const withoutCountry = title.replace(CATALOG_PREFIX, '')
  if (normalizeForSearch(withoutCountry) !== '') title = withoutCountry
  const withoutQuality = title.replace(LEADING_QUALITY, '')
  if (normalizeForSearch(withoutQuality) !== '') title = withoutQuality
  title = title
    .replace(SUPERSCRIPT_RE, (ch) => SUPERSCRIPT_QUALITY[ch] ?? '')
    .replace(TRAILING_V_TAG, '')
    .replace(/&/g, ' et ')
    .replace(/[._]+/g, ' ')
  let year: number | null = null
  const years = [...title.matchAll(YEAR)]
  const last = years[years.length - 1]
  if (last?.[1] && last.index !== undefined) {
    const before = title.slice(0, last.index)
    // A title that IS a year ("2012", "1917") keeps it.
    if (normalizeForSearch(before) !== '') {
      year = Number(last[1])
      title = before
    }
  }
  const words = normalizeForSearch(title).split(' ').filter(Boolean)
  while (words.length > 1 && RELEASE_TAGS.has(words[words.length - 1] ?? '')) words.pop()
  return { key: words.join(' '), year }
}

/** Entry whose file is gone: remove it only if its folder is reachable. */
export function shouldPrune(fileExists: boolean, folderExists: boolean): boolean {
  return !fileExists && folderExists
}

/** Path identity for comparisons: resolved, and case-insensitive on Windows. */
export function pathKey(p: string, platform: NodeJS.Platform = process.platform): string {
  if (platform === 'win32') return path.win32.resolve(p).toLowerCase()
  return path.posix.resolve(p)
}

/** The most recent row per file (download history may hold a file twice). */
export function pickBackfillRows<T extends { destPath: string; completedAt: number }>(
  rows: T[]
): T[] {
  const latest = new Map<string, T>()
  for (const row of rows) {
    const key = pathKey(row.destPath)
    const seen = latest.get(key)
    if (!seen || row.completedAt > seen.completedAt) latest.set(key, row)
  }
  return [...latest.values()]
}

/** True iff `child` sits strictly inside `parent` (case-insensitive on Windows, UNC-safe). */
export function isPathInside(
  child: string,
  parent: string,
  platform: NodeJS.Platform = process.platform
): boolean {
  const p = platform === 'win32' ? path.win32 : path.posix
  const resolvedChild = p.resolve(child)
  const resolvedParent = p.resolve(parent)
  const rel =
    platform === 'win32'
      ? p.relative(resolvedParent.toLowerCase(), resolvedChild.toLowerCase())
      : p.relative(resolvedParent, resolvedChild)
  return rel !== '' && !rel.startsWith('..') && !p.isAbsolute(rel)
}

/**
 * True iff `filePath` belongs to one of the read-only extra library directories
 * and NOT to the primary writable `downloadDir`.
 */
export function isReadOnlyLibraryPath(
  filePath: string,
  downloadDir: string | null,
  extraDirs: readonly string[],
  platform: NodeJS.Platform = process.platform
): boolean {
  if (extraDirs.length === 0) return false
  if (downloadDir && isPathInside(filePath, downloadDir, platform)) return false
  return extraDirs.some((dir) => isPathInside(filePath, dir, platform))
}

function isPrivateLanIpv4Host(host: string): boolean {
  const parts = host.split('.')
  if (parts.length !== 4) return false
  const nums = parts.map((s) => (/^\d{1,3}$/.test(s) ? Number(s) : -1))
  if (nums.some((n) => n < 0 || n > 255)) return false
  const a = nums[0] ?? -1
  const b = nums[1] ?? -1
  return a === 10 || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31)
}

function isLocalLanHostname(host: string): boolean {
  if (isPrivateLanIpv4Host(host)) return true
  // Single-label NetBIOS/SMB name (e.g. NAS, FREEBOX-SERVER) or mDNS *.local — never external domains.
  const label = /^[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?$/
  if (label.test(host)) return true
  if (host.toLowerCase().endsWith('.local')) {
    const base = host.slice(0, -'.local'.length)
    return label.test(base)
  }
  return false
}

/**
 * Validate and normalize a Windows LAN UNC share path entered by the user
 * (e.g. `\\192.168.1.6\video` or `\\192.168.1.6\téléchargement`).
 * Rejects public hosts/IPs (prevents outbound SMB/NTLM leaks), admin `$` shares,
 * traversal segments (`..`) and control/illegal Windows path characters.
 */
export function normalizeLanUncPath(raw: string): string | null {
  const trimmed = raw.trim()
  if (!trimmed.startsWith('\\\\') || trimmed.length > 1024) return null
  // eslint-disable-next-line no-control-regex
  if (/[\x00-\x1f<>:"/|?*]/.test(trimmed)) return null
  const withoutPrefix = trimmed.slice(2).replace(/\\+$/, '')
  const segments = withoutPrefix.split('\\')
  if (segments.length < 2) return null
  const [host, share, ...rest] = segments
  if (!host || !isLocalLanHostname(host)) return null
  if (!share || share === '.' || share === '..' || share.endsWith('$')) return null
  for (const seg of rest) {
    if (!seg || seg === '.' || seg === '..') return null
  }
  return `\\\\${host}\\${[share, ...rest].join('\\')}`
}

/**
 * The folder whose presence decides whether a missing entry may be removed:
 * the configured library root containing it (downloadDir or one of extraDirs,
 * so a deleted subfolder like "Films/Dune (2021)" does not leave a ghost while
 * an offline NAS share keeps its entries intact), else the drive/share root.
 */
export function pruneAnchor(
  filePath: string,
  downloadDir: string | null,
  platform: NodeJS.Platform = process.platform,
  extraDirs: readonly string[] = []
): string {
  const p = platform === 'win32' ? path.win32 : path.posix
  const file = p.resolve(filePath)
  const roots = [downloadDir, ...extraDirs].filter((d): d is string => Boolean(d))
  for (const root of roots) {
    if (isPathInside(file, root, platform)) return p.resolve(root)
  }
  return p.parse(file).root
}
