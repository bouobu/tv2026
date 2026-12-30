/**
 * Groups the copies a provider lists of the same film or series
 * ("FR - Dune (2021)", "|EN| Dune (2021) 4K", "Dune [MULTI]"…) and ranks them.
 *
 * A port of the Android app's `Versions.kt` and `SearchText.normalize`
 * (android/app/src/main/java/io/tv2026/android/core/data/), kept line for line: both apps
 * must give the same title, label, rank and group to the same catalogue. The values in
 * `test/vectors/versions.json` are computed here and checked against the Kotlin code.
 *
 * A title is split into a clean base title, a year and its tags (language, quality,
 * source). The group key is the normalised base title plus the year; a copy without a year
 * joins the group of the same title when there is exactly one year for it, so remakes
 * ("Dune (1984)" / "Dune (2021)") stay apart.
 *
 * A number at the end of a title may be its year ("Dune 2021") or belong to it ("Blade
 * Runner 2049"), and so may "3D" ("Avatar 3D", "Step Up 3D"): nothing in the name says which.
 * Such a copy groups with those of the same year, but a copy without a year never joins it.
 */

export interface Parsed {
  /** Display title without tags, e.g. "Dune". */
  base: string
  year: number | null
  /** Language tags in canonical form: FR, VOSTFR, MULTI, VO, EN, DE… */
  langs: string[]
  /** 4K, FHD, HD, SD or null. */
  quality: string | null
  /** Other kept tags: HDR, DV, HEVC, 3D, IMAX. */
  extras: string[]
  /** What was taken off the end but may belong to the title: "2049", "3D". Null: nothing. */
  loose: string | null
}

// ------------------------------------------------------------------ vocabulary

const LANG = new Map<string, string>()
const lang = (to: string, ...from: string[]): void => from.forEach((f) => LANG.set(f, to))
lang('FR', 'FR', 'FRA', 'FRE', 'FRENCH', 'VF', 'VFF', 'VFI', 'VFQ', 'TRUEFRENCH', 'QC', 'QUEBEC', 'FRANCE')
lang('VOSTFR', 'VOSTFR', 'VOST', 'STFR', 'SUBFR', 'VOSTF')
lang('MULTI', 'MULTI', 'MULTILANG', 'MULTI-LANG', 'MULTIAUDIO')
lang('VO', 'VO')
lang('EN', 'EN', 'ENG', 'ENGLISH')
lang('DE', 'DE', 'GER', 'GERMAN')
lang('ES', 'ES', 'ESP', 'SPA', 'SPANISH', 'LAT', 'LATINO')
lang('IT', 'IT', 'ITA', 'ITALIAN')
lang('PT', 'PT', 'POR', 'BR')
lang('NL', 'NL', 'DUTCH', 'BE')
lang('AR', 'AR', 'ARA', 'ARABIC')
lang('TR', 'TR', 'TUR', 'TURKISH')
lang('PL', 'PL', 'POL')
lang('RU', 'RU', 'RUS')

const AUDIO_KINDS = new Set(['MULTI', 'VOSTFR', 'VO'])
const QUALITY = new Map([
  ['4K', '4K'],
  ['UHD', '4K'],
  ['2160P', '4K'],
  ['FHD', 'FHD'],
  ['1080P', 'FHD'],
  ['FULLHD', 'FHD'],
  ['HD', 'HD'],
  ['720P', 'HD'],
  ['SD', 'SD'],
  ['480P', 'SD']
])
const EXTRA = new Map([
  ['HDR', 'HDR'],
  ['HDR10', 'HDR'],
  ['HDR10+', 'HDR'],
  ['DV', 'DV'],
  ['DOVI', 'DV'],
  ['HEVC', 'HEVC'],
  ['H265', 'HEVC'],
  ['X265', 'HEVC'],
  ['3D', '3D'],
  ['IMAX', 'IMAX']
])
/** Streaming-source tags some panels prefix: removed, not shown. */
const SOURCE = new Set([
  'NF',
  'NETFLIX',
  'AMZN',
  'PRIME',
  'DSNP',
  'DISNEY',
  'APPLE',
  'ATVP',
  'HBO',
  'MAX',
  'VOD',
  'VIP'
])

function isTag(token: string, allowSource: boolean): boolean {
  const t = token.toUpperCase()
  return LANG.has(t) || QUALITY.has(t) || EXTRA.has(t) || (allowSource && SOURCE.has(t))
}

/** Kotlin's `Char.isWhitespace()`: not quite JavaScript's `\s`. */
function isWs(c: string): boolean {
  const n = c.charCodeAt(0)
  return (
    (n >= 0x09 && n <= 0x0d) ||
    (n >= 0x1c && n <= 0x20) ||
    n === 0xa0 ||
    n === 0x1680 ||
    (n >= 0x2000 && n <= 0x200a) ||
    n === 0x2028 ||
    n === 0x2029 ||
    n === 0x202f ||
    n === 0x205f ||
    n === 0x3000
  )
}

function isTokenChar(c: string): boolean {
  return (c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z') || (c >= '0' && c <= '9') || c === '+'
}

/** Kotlin's `String.trim()`. */
function trim(s: string): string {
  let a = 0
  let b = s.length
  while (a < b && isWs(s[a]!)) a++
  while (b > a && isWs(s[b - 1]!)) b--
  return s.substring(a, b)
}

function trimEnd(s: string): string {
  return s.substring(0, skipWsBack(s, s.length))
}

/** Split on runs of whitespace and - + / , . |, dropping empty parts. */
function splitTags(s: string): string[] {
  const out: string[] = []
  let start = -1
  for (let i = 0; i < s.length; i++) {
    const c = s[i]!
    const sep = isWs(c) || c === '-' || c === '+' || c === '/' || c === ',' || c === '.' || c === '|'
    if (sep) {
      if (start >= 0) {
        out.push(s.substring(start, i))
        start = -1
      }
    } else if (start < 0) start = i
  }
  if (start >= 0) out.push(s.substring(start))
  return out
}

/** Tokens of a tag group, or null if any token is not a known tag. */
function tagTokens(group: string, allowSource: boolean): string[] | null {
  const toks = splitTags(group)
  if (toks.length === 0) return null
  return toks.every((t) => isTag(t, allowSource)) ? toks : null
}

// --------------------------------------------------------------------- parsing

// `\s` as the JVM reads it in the Kotlin patterns: ASCII white space only.
const S = '[ \\t\\n\\x0B\\f\\r]'
const PREFIX = new RegExp(
  `^${S}*(?:[\\[(|]${S}*([^\\])|]{1,24}?)${S}*[\\])|]|([A-Za-z0-9+]{1,10}(?:[ \\t\\n\\x0B\\f\\r\\-+/][A-Za-z0-9+]{1,10}){0,2}))${S}*[-:|•►»]+${S}*`
)
const BRACKETED_PREFIX = new RegExp(`^${S}*[\\[(|]${S}*([^\\])|]{1,24}?)${S}*[\\])|]${S}*`)
const PREFIX_SEPS = '-:|•►»'

/** Every "[…]" or "(…)" of 1 to 40 characters without brackets inside, replaced by `f`. */
function replaceGroups(s: string, f: (whole: string, inner: string) => string): string {
  let b = ''
  let i = 0
  let copied = 0
  while (i < s.length) {
    const c = s[i]!
    if (c === '[' || c === '(') {
      let j = i + 1
      while (j < s.length && j - i - 1 < 40 && !'[]()'.includes(s[j]!)) j++
      if (j < s.length && j > i + 1 && (s[j] === ']' || s[j] === ')')) {
        b += s.substring(copied, i) + f(s.substring(i, j + 1), s.substring(i + 1, j))
        i = j + 1
        copied = i
        continue
      }
    }
    i++
  }
  if (copied === 0) return s
  return b + s.substring(copied)
}

/** "19xx" / "20xx" exactly. */
function isYear(s: string, from = 0, to = s.length): boolean {
  const digit = (c: string | undefined): boolean => c !== undefined && c >= '0' && c <= '9'
  return (
    to - from === 4 &&
    ((s[from] === '1' && s[from + 1] === '9') || (s[from] === '2' && s[from + 1] === '0')) &&
    digit(s[from + 2]) &&
    digit(s[from + 3])
  )
}

function skipWsBack(s: string, end: number): number {
  let i = end
  while (i > 0 && isWs(s[i - 1]!)) i--
  return i
}

/** The last token (1 to 12 letters, digits or +) and where its separator run starts, or null. */
function trailingToken(s: string): [token: string, at: number] | null {
  const end = skipWsBack(s, s.length)
  let i = end
  while (i > 0 && isTokenChar(s[i - 1]!)) i--
  if (i === end || end - i > 12 || i === 0) return null
  let j = i
  while (j > 0 && (isWs(s[j - 1]!) || s[j - 1] === '-' || s[j - 1] === '|' || s[j - 1] === ':')) j--
  if (j === i) return null
  return [s.substring(i, end), j]
}

/** The last token of `s` is set off by a mark ("Avatar - 3D"), not by a mere space. */
function endsWithMark(s: string, token: string): boolean {
  const at = skipWsBack(s, skipWsBack(s, s.length) - token.length)
  return at > 0 && '-|:'.includes(s[at - 1]!)
}

/** A year at the end, after "-", "–" or "(": the year and where that starts, or null. */
function trailingYear(s: string): [year: number, at: number] | null {
  let end = skipWsBack(s, s.length)
  if (end > 0 && s[end - 1] === ')') end = skipWsBack(s, end - 1)
  if (end < 4 || !isYear(s, end - 4, end)) return null
  const k = skipWsBack(s, end - 4)
  if (k === 0 || !'-–('.includes(s[k - 1]!)) return null
  return [Number(s.substring(end - 4, end)), skipWsBack(s, k - 1)]
}

function collapseSpaces(s: string): string {
  let needed = s.includes('  ')
  for (let i = 0; !needed && i < s.length; i++) needed = s[i] !== ' ' && isWs(s[i]!)
  if (!needed) return s
  let b = ''
  let ws = false
  for (const c of s.split('')) {
    if (isWs(c)) {
      if (!ws) b += ' '
      ws = true
    } else {
      b += c
      ws = false
    }
  }
  return b
}

/** Kotlin's `trim('-', ':', '|', '•')`. */
function trimMarks(s: string): string {
  const marks = '-:|•'
  let a = 0
  let b = s.length
  while (a < b && marks.includes(s[a]!)) a++
  while (b > a && marks.includes(s[b - 1]!)) b--
  return s.substring(a, b)
}

/** The first of the best ones, as Kotlin's `maxByOrNull`. */
function bestQuality(tokens: readonly string[]): string | null {
  let best: string | null = null
  for (const t of tokens) {
    const q = QUALITY.get(t.toUpperCase())
    if (q === undefined) continue
    if (best === null || (QUALITY_SCORE.get(q) ?? 0) > (QUALITY_SCORE.get(best) ?? 0)) best = q
  }
  return best
}

export function parse(
  name: string,
  providerYear: number | null = null,
  categoryName: string | null = null
): Parsed {
  let s = trim(name)
  const tags: string[] = []
  let year: number | null = null
  let threeD = false
  let bareYear: string | null = null

  // 1. Leading tag groups: "FR - ", "|FR| ", "[4K] ", "4K-FR : ", "NF - FR - "…
  for (;;) {
    let first: string | null = null
    for (const c of s.split('')) {
      if (!isWs(c)) {
        first = c
        break
      }
    }
    const withSep = s.split('').some((c) => PREFIX_SEPS.includes(c))
    const m =
      (withSep ? PREFIX.exec(s) : null) ??
      (first === '[' || first === '(' || first === '|' ? BRACKETED_PREFIX.exec(s) : null)
    if (!m) break
    const group = m[1] || m[2] || ''
    const toks = tagTokens(group, true)
    if (!toks) break
    if (s.length - m[0].length < 1) break
    tags.push(...toks)
    s = s.substring(m[0].length)
  }
  const prefixLangs = tags.flatMap((t) => LANG.get(t.toUpperCase()) ?? [])
  // 2. Bracketed groups anywhere: years and tag lists go, the rest stays ("(Director's Cut)").
  if (s.includes('[') || s.includes('(')) {
    s = replaceGroups(s, (whole, inner0) => {
      const inner = trim(inner0)
      if (isYear(inner)) {
        if (year === null) year = Number(inner)
        return ' '
      }
      const toks = tagTokens(inner, false)
      if (!toks) return whole
      tags.push(...toks)
      return ' '
    })
  }
  // 3. Trailing tags: "Dune 4K", "Dune - MULTI", "Dune VOSTFR HDR".
  for (;;) {
    const t = trailingToken(s)
    if (!t) break
    if (!isTag(t[0], false)) break
    if (t[1] < 1) break
    tags.push(t[0])
    if (t[0].toUpperCase() === '3D' && !endsWithMark(s, t[0])) threeD = true
    s = s.substring(0, t[1])
  }
  // 4. "Dune - 2021" / "Dune 2021" when it is the known year. That one may have been read in
  // this very name ("Blade Runner 2049"): see `loose`.
  const ty = trailingYear(s)
  if (ty && year === null) {
    year = ty[0]
    s = s.substring(0, ty[1])
  }
  if (year === null && providerYear !== null) {
    const suffix = ` ${providerYear}`
    const t = trimEnd(s)
    if (t.endsWith(suffix) && t.length > suffix.length) {
      s = t.substring(0, t.length - suffix.length)
      bareYear = String(providerYear)
    }
  }
  const base = trim(trimMarks(trim(collapseSpaces(s)))) || trim(name)

  // Category language when the title carries none ("FILMS | FRENCH", "VOD EN").
  // A leading language is the audio; a later "(FR)" then is the country of origin
  // ("IT - Lupin (2021) (FR)" is Italian). MULTI/VOSTFR/VO always count.
  const langTags = tags
    .flatMap((t) => LANG.get(t.toUpperCase()) ?? [])
    .filter((l) => prefixLangs.length === 0 || prefixLangs.includes(l) || AUDIO_KINDS.has(l))
  if (langTags.length === 0 && categoryName !== null) {
    for (const t of splitTags(categoryName)) {
      const l = LANG.get(t.toUpperCase())
      if (l !== undefined && t.length >= 2) {
        langTags.push(l)
        break
      }
    }
  }
  // Category quality likewise ("|FR| FILMS UHD", "|DE| FILME 4K").
  const quality =
    bestQuality(tags) ?? (categoryName !== null ? bestQuality(splitTags(categoryName)) : null)
  const extras = [...new Set(tags.flatMap((t) => EXTRA.get(t.toUpperCase()) ?? []))]
  const loose = [bareYear, threeD ? '3D' : null].filter((x) => x !== null).join(' ') || null
  return { base, year: year ?? providerYear, langs: [...new Set(langTags)], quality, extras, loose }
}

// --------------------------------------------------------------------- ranking

const QUALITY_SCORE = new Map([
  ['4K', 4],
  ['FHD', 3],
  ['HD', 2],
  ['SD', 0]
])
const LANG_SCORE = new Map([
  ['FR', 3],
  ['MULTI', 2],
  ['VOSTFR', 1]
])

/**
 * Lowest [rank] of a copy in French (FR audio; MULTI and VOSTFR don't count). A group's
 * preferred copy is its best ranked: the group has a French copy if that one is at least this.
 */
export const FRENCH_RANK = 30

/** "French first", then quality: FR > MULTI > VOSTFR > others; 4K > FHD > HD > unknown > SD. */
export function rank(p: Parsed): number {
  const l = p.langs.reduce((best, x) => Math.max(best, LANG_SCORE.get(x) ?? 0), 0)
  const q = p.quality !== null ? (QUALITY_SCORE.get(p.quality) ?? 1) : 1
  return l * 10 + q
}

/** Short label for the version picker: "FR · 4K · HDR". Empty when nothing is known. */
export function label(p: Parsed): string {
  return [...p.langs, ...(p.quality !== null ? [p.quality] : []), ...p.extras].join(' · ')
}

/** The languages a copy's [label] names ("FR · 4K" → FR); empty when it names none. */
export function langsOf(text: string): Set<string> {
  const known = new Set(LANG.values())
  return new Set(text.split(' · ').filter((t) => known.has(t)))
}

// ------------------------------------------------------------------- normalise

const LETTER_OR_NUMBER = /[\p{L}\p{N}]/u
const ACCENT = /\p{Mn}/u

/**
 * Lower-case, accents removed, œ/æ/ß spelled out, every run of characters that are neither
 * letters nor numbers turned into one space, trimmed. Android's `SearchText.normalize`.
 */
export function normalizeTitle(value: string | null): string {
  if (value === null) return ''
  const lower = value.toLowerCase()
  let ascii = true
  for (let i = 0; ascii && i < lower.length; i++) ascii = lower.charCodeAt(i) < 0x80
  const s = ascii ? lower : lower.normalize('NFD')
  let out = ''
  let gap = false
  for (const ch of s) {
    const keep = ch === 'œ' ? 'oe' : ch === 'æ' ? 'ae' : ch === 'ß' ? 'ss' : null
    if (keep !== null) {
      if (gap && out.length > 0) out += ' '
      gap = false
      out += keep
    } else if (ACCENT.test(ch)) {
      // accent: dropped
    } else if (LETTER_OR_NUMBER.test(ch)) {
      if (gap && out.length > 0) out += ' '
      gap = false
      out += ch
    } else gap = true
  }
  return out
}

// -------------------------------------------------------------------- grouping

/** Ids are a provider's own; `provider` tells the providers apart (0, 1, 2…). */
export interface VersionInput {
  provider: number
  id: number
  name: string
  year: number | null
  categoryName: string | null
  tmdbId: number | null
}

export interface VersionOutput {
  provider: number
  id: number
  groupKey: string
  displayName: string
  label: string
  rank: number
  count: number
  /** The one copy listed when nothing filters the catalogue: highest rank, ties → lowest id. */
  primary: boolean
}

/** The Android app's id of a title: the provider in the high bits (`ProviderIds.global`). */
function globalId(provider: number, id: number): number {
  return provider * 2 ** 40 + id
}

/** Equally good copies: the main provider's, then the lowest id (the oldest listing). */
function preferredTie(a: VersionInput, b: VersionInput, mainProvider: number): boolean {
  const am = a.provider === mainProvider
  const bm = b.provider === mainProvider
  return am !== bm ? am : globalId(a.provider, a.id) < globalId(b.provider, b.id)
}

/**
 * 1. Same provider TMDB id → same title, whatever the language ("Arrival" / "Premier Contact").
 * 2. Same clean title + year → same title, unless that would merge two different TMDB ids.
 *    Year-less copies join the single year known for that title, when a copy says it is one
 *    (not the "2049" of "Blade Runner 2049") — except when the same exact name appears twice in
 *    one category of one provider: those are episodes or parts listed as films, so they stay
 *    apart.
 *
 * Returns one output per input, in input order. Several providers: copies from all of them
 * group together. The preferred copy is the best one whatever its provider; between equally
 * good copies, `mainProvider`'s.
 */
export function group(items: readonly VersionInput[], mainProvider = 0): VersionOutput[] {
  const n = items.length
  const base: string[] = new Array<string>(n)
  const title: string[] = new Array<string>(n)
  const year = new Int32Array(n)
  const rankOf = new Int32Array(n)
  const labelOf: string[] = new Array<string>(n)
  const loose: (string | null)[] = new Array<string | null>(n)
  for (let i = 0; i < n; i++) {
    const it = items[i]!
    const p = parse(it.name, it.year, it.categoryName)
    base[i] = p.base
    title[i] = normalizeTitle(p.base)
    year[i] = p.year ?? 0
    rankOf[i] = rank(p)
    labelOf[i] = label(p)
    loose[i] = p.loose
  }
  const in3D = (i: number): boolean => loose[i]?.endsWith('3D') === true
  const parent = new Int32Array(n)
  for (let i = 0; i < n; i++) parent[i] = i
  // Per root; 0 = none.
  const tmdb = new Float64Array(n)
  for (let i = 0; i < n; i++) tmdb[i] = items[i]!.tmdbId ?? 0
  const find = (x: number): number => {
    let r = x
    while (parent[r] !== r) {
      parent[r] = parent[parent[r]!]!
      r = parent[r]!
    }
    return r
  }
  const union = (a: number, b: number): void => {
    const ra = find(a)
    const rb = find(b)
    if (ra === rb) return
    const ta = tmdb[ra]!
    const tb = tmdb[rb]!
    if (ta !== 0 && tb !== 0 && ta !== tb) return // two different films
    parent[rb] = ra
    if (ta === 0) tmdb[ra] = tb
  }
  // 1. TMDB ids.
  const firstOfTmdb = new Map<number, number>()
  for (let i = 0; i < n; i++) {
    const t = items[i]!.tmdbId
    if (t === null) continue
    const f = firstOfTmdb.get(t)
    if (f === undefined) firstOfTmdb.set(t, i)
    else union(f, i)
  }
  // 2. Titles (+ year), one run of equal titles at a time.
  const order: number[] = []
  for (let i = 0; i < n; i++) if (title[i]!.length > 0) order.push(i)
  order.sort((a, b) => (title[a]! < title[b]! ? -1 : title[a]! > title[b]! ? 1 : 0))
  let start = 0
  while (start < order.length) {
    let end = start + 1
    while (end < order.length && title[order[end]!] === title[order[start]!]) end++
    if (end - start > 1) {
      const run = order.slice(start, end)
      const years = new Set<number>()
      let sure = false
      for (const i of run) {
        if (year[i] === 0) continue
        years.add(year[i]!)
        if (loose[i] === null) sure = true
      }
      // Within one provider: two providers listing the same film the same way are copies.
      const seen = new Set<string>()
      let episodes = false
      for (const i of run) {
        if (year[i] !== 0) continue
        const it = items[i]!
        const k = `${trim(it.name)}\u0000${String(it.categoryName)}\u0000${it.provider}`
        if (seen.has(k)) {
          episodes = true
          break
        }
        seen.add(k)
      }
      const single = years.size === 1 && sure ? [...years][0]! : 0
      const firstOfYear = new Map<number, number>()
      for (const i of run) {
        let y: number
        if (year[i] !== 0) y = year[i]!
        else if (episodes) continue
        else y = in3D(i) ? -1 : single
        const f = firstOfYear.get(y)
        if (f === undefined) firstOfYear.set(y, i)
        else union(f, i)
      }
    }
    start = end
  }
  // Titles two groups or more share: their names must then tell them apart.
  const shared = new Uint8Array(n)
  for (let from = 0, to = 0; from < order.length; from = to) {
    let several = false
    for (to = from; to < order.length && title[order[to]!] === title[order[from]!]; to++) {
      if (find(order[to]!) !== find(order[from]!)) several = true
    }
    if (several) for (let k = from; k < to; k++) shared[order[k]!] = 1
  }
  // Per group: size, preferred copy (highest rank), first known year.
  const size = new Int32Array(n)
  const best = new Int32Array(n).fill(-1)
  const firstYear = new Int32Array(n)
  const prim = new Int32Array(n).fill(-1)
  const plain = new Uint8Array(n)
  for (let i = 0; i < n; i++) {
    const r = find(i)
    size[r]!++
    if (loose[i] === null) plain[r] = 1
    if (best[r]! < 0 || rankOf[i]! > rankOf[best[r]!]!) best[r] = i
    const p = prim[r]!
    if (
      p < 0 ||
      rankOf[i]! > rankOf[p]! ||
      (rankOf[i] === rankOf[p] && preferredTie(items[i]!, items[p]!, mainProvider))
    ) {
      prim[r] = i
    }
    if (firstYear[r] === 0) firstYear[r] = year[i]!
  }
  const keyOf = new Map<number, string>()
  const out: VersionOutput[] = []
  for (let i = 0; i < n; i++) {
    const r = find(i)
    const b = best[r]!
    const it = items[i]!
    let key = keyOf.get(r)
    if (key === undefined) {
      key =
        tmdb[r] !== 0
          ? `tmdb:${tmdb[r]}`
          : size[r]! > 1 && title[b]!.length > 0
            ? `${title[b]}${firstYear[r] !== 0 ? `|${firstYear[r]}` : in3D(b) ? ' 3d|' : '|'}`
            : `id:${globalId(it.provider, it.id)}`
      keyOf.set(r, key)
    }
    // Display name: the preferred copy's clean title (French first → the French title), whole
    // when no copy tells what its end is and "Blade Runner" is there beside "Blade Runner 2049".
    out.push({
      provider: it.provider,
      id: it.id,
      groupKey: key,
      displayName: plain[r] === 0 && shared[b] === 1 ? `${base[b]} ${loose[b]}` : base[b]!,
      label: labelOf[i]!,
      rank: rankOf[i]!,
      count: size[r]!,
      primary: prim[r] === i
    })
  }
  return out
}
