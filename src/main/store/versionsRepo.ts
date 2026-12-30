/**
 * Copies of one film or series, grouped under one title (see @shared/versions, the port of
 * the Android app's `Versions.kt`): fills group_key, display_name, version_label,
 * version_rank, version_count and is_primary of `vod_streams` and `series`.
 *
 * The grouping looks at the whole table, every source together: the same film at two
 * providers is one title. It runs after each import (catalogRepo.upsertStreams,
 * seriesRepo.upsertSeries) and, for a catalogue imported before the columns existed, once
 * the window is shown (see [groupPending]). Only the rows whose columns change are written: a second pass over an unchanged
 * catalogue writes nothing.
 */
import type Database from 'better-sqlite3'
import { group, type VersionInput } from '@shared/versions'
import { DEFAULT_SOURCE_ID, type TitleCopy } from '@shared/index'

export type VersionsTable = 'vod_streams' | 'series'

/** A catalogue row as the grouping reads it, with the columns it last wrote. */
export interface VersionRow {
  sourceId: string
  id: number
  name: string
  year: number | null
  categoryName: string | null
  tmdbId: number | null
  groupKey: string
  displayName: string
  label: string
  rank: number
  count: number
  primary: number
}

/** What to write on one row. */
export interface VersionWrite {
  sourceId: string
  id: number
  groupKey: string
  displayName: string
  label: string
  rank: number
  count: number
  primary: number
}

/**
 * The sources in the order the grouping numbers them: `order` first (the main provider,
 * then the others as the app lists them), then any source the table still has rows for,
 * by name. Between two equally good copies the first source's wins.
 */
export function providerNumbers(
  rows: readonly { sourceId: string }[],
  order: readonly string[]
): Map<string, number> {
  const numbers = new Map<string, number>()
  for (const id of order) if (!numbers.has(id)) numbers.set(id, numbers.size)
  const others = new Set<string>()
  for (const r of rows) if (!numbers.has(r.sourceId)) others.add(r.sourceId)
  for (const id of [...others].sort()) numbers.set(id, numbers.size)
  return numbers
}

/** The rows whose version columns are not what the grouping gives now. */
export function planVersions(
  rows: readonly VersionRow[],
  order: readonly string[]
): VersionWrite[] {
  const numbers = providerNumbers(rows, order)
  const inputs: VersionInput[] = rows.map((r) => ({
    provider: numbers.get(r.sourceId)!,
    id: r.id,
    name: r.name,
    year: r.year,
    categoryName: r.categoryName,
    tmdbId: r.tmdbId
  }))
  const out = group(inputs, 0)
  const writes: VersionWrite[] = []
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i]!
    const o = out[i]!
    const primary = o.primary ? 1 : 0
    if (
      r.groupKey === o.groupKey &&
      r.displayName === o.displayName &&
      r.label === o.label &&
      r.rank === o.rank &&
      r.count === o.count &&
      r.primary === primary
    ) {
      continue
    }
    writes.push({
      sourceId: r.sourceId,
      id: r.id,
      groupKey: o.groupKey,
      displayName: o.displayName,
      label: o.label,
      rank: o.rank,
      count: o.count,
      primary
    })
  }
  return writes
}

const SHAPE = {
  vod_streams: { id: 'stream_id', categories: 'vod_categories' },
  series: { id: 'series_id', categories: 'series_categories' }
} as const

/** Group one table again. Returns the rows written. */
export function regroupTable(
  conn: Database.Database,
  table: VersionsTable,
  order: readonly string[]
): number {
  const { id, categories } = SHAPE[table]
  const rows = conn
    .prepare(
      `SELECT t.source_id AS sourceId, t.${id} AS id, t.name, t.year, c.category_name AS categoryName,
              t.tmdb_id AS tmdbId, t.group_key AS groupKey, t.display_name AS displayName,
              t.version_label AS label, t.version_rank AS rank, t.version_count AS count,
              t.is_primary AS "primary"
       FROM ${table} t
       LEFT JOIN ${categories} c ON c.source_id = t.source_id AND c.category_id = t.category_id
       ORDER BY t.source_id, t.${id}`
    )
    .all() as VersionRow[]
  const writes = planVersions(rows, order)
  if (writes.length === 0) return 0
  const update = conn.prepare(
    `UPDATE ${table}
     SET group_key = @groupKey, display_name = @displayName, version_label = @label,
         version_rank = @rank, version_count = @count, is_primary = @primary
     WHERE source_id = @sourceId AND ${id} = @id`
  )
  conn.transaction(() => {
    for (const w of writes) update.run(w)
  })()
  catalogueWritten(table)
  return writes.length
}

const NAMES: Record<VersionsTable, string> = { vod_streams: 'films', series: 'séries' }

let failed: ((message: string) => void) | null = null

/** Told in words when a grouping fails (the app's log, wired at start). null removes it. */
export function onGroupingFailed(fn: ((message: string) => void) | null): void {
  failed = fn
}

/** How many updates under way want their grouping left for the end, and what it then owes. */
let held = 0
const owed = new Set<VersionsTable>()
/**
 * The grouping was asked for during such an update: done as soon as none is under way, and
 * those who wait for it are told.
 */
let asked: { connection: () => Database.Database; done: (() => void)[] } | null = null

const messageOf = (e: unknown): string => (e instanceof Error ? e.message : 'erreur inconnue')

/**
 * Groups the table after an import. Best effort: if it fails, the import stands, the new rows
 * are listed one by one, and the next import or start tries again. During
 * [groupingLater], only noted.
 */
export function regroup(connection: () => Database.Database, table: VersionsTable): void {
  if (held > 0) {
    owed.add(table)
    return
  }
  try {
    regroupTable(connection(), table, currentSourceOrder())
    owed.delete(table)
  } catch (e) {
    owed.add(table)
    failed?.(`Copies des ${NAMES[table]} non regroupées : ${messageOf(e)}`)
  }
}

/**
 * Runs one part of a longer update without grouping at its end: every connection's films,
 * then its series, would each have the whole catalogue looked at again. [groupPending] ends it.
 */
export async function groupingLater<T>(work: () => Promise<T>): Promise<T> {
  held++
  try {
    return await work()
  } finally {
    held--
    await groupAsked()
  }
}

/** Ends the longer updates: groups if it was asked for meanwhile. Never fails. */
async function groupAsked(): Promise<void> {
  if (held > 0 || !asked) return
  await breathe()
  // Another update may have begun during the pause: its end does it.
  if (held > 0 || !asked) return
  const { connection, done } = asked
  asked = null
  groupNow(connection)
  for (const tell of done) tell()
}

const PAUSE_MS = 100
/** A pause that lasted longer than this was spent answering: there may be more to answer. */
const IDLE_PAUSE_MS = 130
const MAX_PAUSES_MS = 3_000

/** Lets the requests that arrived meanwhile be read and answered, for three seconds at most. */
async function breathe(): Promise<void> {
  const from = performance.now()
  for (;;) {
    const at = performance.now()
    await new Promise((resolve) => setTimeout(resolve, PAUSE_MS))
    const now = performance.now()
    if (now - at <= IDLE_PAUSE_MS || now - from >= MAX_PAUSES_MS) return
  }
}

/**
 * Writes an import, then groups what it wrote. Each holds the app for seconds with a large
 * catalogue: what the phones and the TVs asked for meanwhile is answered in between, or a TV
 * would take the PC for switched off (it waits 12 s).
 */
export async function importThenGroup(
  connection: () => Database.Database,
  write: () => void
): Promise<void> {
  held++
  try {
    write()
  } finally {
    held--
  }
  if (held > 0) return
  await breathe()
  // An update that leaves its grouping for later may have begun during the pause.
  if (held > 0) asked ??= { connection, done: [] }
  else for (const table of [...owed]) regroup(connection, table)
}

/**
 * Groups, once each, the tables imported under [groupingLater] and not grouped since, and
 * those with rows the grouping never saw. Asked for during such an update (its window was
 * reloaded, and will not ask at the end), it is done when that part ends: the promise is
 * kept then, so the part itself must not wait for it.
 */
export function groupPending(connection: () => Database.Database): Promise<void> {
  if (held > 0) {
    const ask = (asked ??= { connection, done: [] })
    return new Promise((resolve) => ask.done.push(resolve))
  }
  groupNow(connection)
  return Promise.resolve()
}

function groupNow(connection: () => Database.Database): void {
  let tables: VersionsTable[]
  try {
    tables = ungrouped(connection())
  } catch (e) {
    failed?.(`Copies non regroupées : ${messageOf(e)}`)
    return
  }
  for (const table of tables) regroup(connection, table)
}

/** An update that leaves its grouping for the end is under way: it may have nothing written yet. */
export const updateUnderWay = (): boolean => held > 0

/** The grouping was asked for during such an update: its end does it, whatever comes meanwhile. */
export const groupingAsked = (): boolean => asked !== null

/** The tables an update left to group, and those with a row to group (see [regroupedSql]). */
export function ungrouped(conn: Database.Database): VersionsTable[] {
  return (['vod_streams', 'series'] as const).filter(
    (table) => owed.has(table) || needsGrouping(conn, table)
  )
}

/**
 * For the import's « ON CONFLICT … DO UPDATE SET »: a row whose title may no longer be the one
 * it was grouped under goes back to being a title of its own, until the grouping sees it.
 * Otherwise a film the provider renamed stays hidden behind its former title's card, for good
 * if the app stops before the grouping.
 */
export function regroupedSql(table: VersionsTable): string {
  const changed = ['name', 'year', 'category_id', 'tmdb_id']
    .map((c) => `${table}.${c} IS NOT excluded.${c}`)
    .join(' OR ')
  return ['group_key', 'display_name']
    .map((c) => `${c} = CASE WHEN ${changed} THEN '' ELSE ${table}.${c} END`)
    .join(', ')
}

/** True when the table has a row to group: never seen, or changed since. */
export function needsGrouping(conn: Database.Database, table: VersionsTable): boolean {
  const row = conn
    .prepare(`SELECT EXISTS(SELECT 1 FROM ${table} WHERE group_key = '') AS n`)
    .get() as { n: number }
  return row.n === 1
}

// ------------------------------------------------------------------ one card per title

/**
 * SQL giving, for the rows `where` keeps, each row's place among the copies of its title
 * that `where` keeps too: `rn = 1` is the copy a grid shows. The best copy first
 * (version_rank), then the main source's, then a fixed order. A row not grouped yet is a
 * title of its own.
 *
 * A grid shows some sources only (the main one, all of them, one connection) and filters
 * by category or language: the copy shown is chosen among the rows it lists, so a title is
 * never hidden because its preferred copy is elsewhere.
 *
 * `prefix` is how `where` names the table's columns ('s.' or ''); `from` the table with
 * that alias. Parameters, in order: the main source's id, then those of `where`.
 */
export function bestCopiesSql(
  table: VersionsTable,
  from: string,
  prefix: string,
  where: string
): string {
  const id = SHAPE[table].id
  const p = prefix
  return `SELECT ${p}source_id AS source_id, ${p}${id} AS id,
            ROW_NUMBER() OVER (
              PARTITION BY CASE WHEN ${p}group_key = ''
                                THEN 'row:' || ${p}source_id || ':' || ${p}${id}
                                ELSE ${p}group_key END
              ORDER BY ${p}version_rank DESC, (${p}source_id = ?) DESC, ${p}source_id, ${p}${id}
            ) AS rn
          FROM ${from} ${where}`
}

const generations: Record<VersionsTable, number> = { vod_streams: 0, series: 0 }

/**
 * Rows of the table were written (an import, a grouping, a catalogue cleared, languages
 * read): what was worked out from them is worked out again. Every write of `vod_streams`
 * or `series` says so.
 */
export function catalogueWritten(table: VersionsTable): void {
  generations[table]++
}

interface Kept {
  key: string
  table: VersionsTable
  generation: number
  name: string
  total: number
}

/** The lists a person goes back and forth between: the grid, a category, a search. */
const KEEP = 4
const kept = new WeakMap<Database.Database, Kept[]>()
let serial = 0

/**
 * The copies a grid shows (`rn = 1` of [bestCopiesSql]), worked out once for a view and
 * kept in a temporary table, in the order the grid lists them, until the catalogue is
 * written: ranking and sorting every title again for each page asked while scrolling takes
 * most of a second on a catalogue of a few hundred thousand titles, on the thread the whole
 * app waits on. Returns the table's name (columns `place`, from 1, `source_id` and `id`)
 * and how many titles it holds: a page is a range of places.
 *
 * `sql` and `params` are those of [bestCopiesSql]; `order` sorts the rows of the table,
 * joined under the name `alias`. The kept table belongs to the connection: it goes with it.
 */
export function bestCopies(
  conn: Database.Database,
  table: VersionsTable,
  sql: string,
  params: readonly (string | number)[],
  alias: string,
  order: string,
  orderParams: readonly (string | number)[] = []
): { name: string; total: number } {
  let list = kept.get(conn)
  if (!list) {
    list = []
    kept.set(conn, list)
  }
  const key = `${table}\u0000${sql}\u0000${order}\u0000${JSON.stringify([params, orderParams])}`
  const at = list.findIndex((k) => k.key === key)
  if (at >= 0) {
    const [found] = list.splice(at, 1)
    if (found!.generation === generations[table]) {
      list.unshift(found!)
      return { name: found!.name, total: found!.total }
    }
    conn.exec(`DROP TABLE IF EXISTS temp.${found!.name}`)
  }
  const name = `best_copies_${++serial}`
  conn.exec(
    `CREATE TEMP TABLE ${name} (place INTEGER PRIMARY KEY, source_id TEXT NOT NULL, id INTEGER NOT NULL)`
  )
  // Rows inserted in order take the next place each. CROSS JOIN: the titles kept first,
  // then the row of each.
  const total = conn
    .prepare(
      `INSERT INTO temp.${name} (source_id, id)
       SELECT b.source_id, b.id FROM (${sql}) b
       CROSS JOIN ${table} ${alias}
         ON ${alias}.source_id = b.source_id AND ${alias}.${SHAPE[table].id} = b.id
       WHERE b.rn = 1
       ORDER BY ${order}`
    )
    .run(...params, ...orderParams).changes
  list.unshift({ key, table, generation: generations[table], name, total })
  for (const old of list.splice(KEEP)) conn.exec(`DROP TABLE IF EXISTS temp.${old.name}`)
  return { name, total }
}

/**
 * SQL counting the copies of row `alias`'s title among `count` sources (one `?` each):
 * what a card's « N versions » says, and what the title's page lists.
 */
export function copiesSql(table: VersionsTable, alias: string, count: number): string {
  const marks = Array.from({ length: count }, () => '?').join(', ')
  return `CASE WHEN ${alias}.group_key = '' THEN 1 ELSE
            (SELECT COUNT(*) FROM ${table} v
             WHERE v.group_key = ${alias}.group_key AND v.source_id IN (${marks})) END`
}

/**
 * WHERE and ORDER BY listing, for the row (`source`, `id`) of `table` named `alias`, the
 * copies of its title among `count` sources: what the title's page offers. In the order a
 * grid chooses in (see bestCopiesSql), so the first is the grid's card. The row itself is
 * always listed, even from a source not shown or not grouped yet: a page opened from the
 * downloads or the history names a copy.
 * Parameters: source, id, the sources, source, id, the main source.
 */
export function versionsOfSql(table: VersionsTable, alias: string, count: number): string {
  const id = SHAPE[table].id
  const a = alias
  const marks = Array.from({ length: count }, () => '?').join(', ')
  return `WHERE ((${a}.group_key != ''
                  AND ${a}.group_key = (SELECT o.group_key FROM ${table} o
                                        WHERE o.source_id = ? AND o.${id} = ?)
                  AND ${a}.source_id IN (${marks}))
                 OR (${a}.source_id = ? AND ${a}.${id} = ?))
          ORDER BY ${a}.version_rank DESC, (${a}.source_id = ?) DESC, ${a}.source_id, ${a}.${id}`
}

/** One copy of a title: its source and its id there. */
export type CopyRef = TitleCopy

/**
 * The copies of these titles among `sources`, by title: what the marks of a page of cards
 * are read from. A title not grouped has none here.
 */
export function copiesByTitle(
  conn: Database.Database,
  table: VersionsTable,
  groupKeys: readonly string[],
  sources: readonly string[]
): Map<string, CopyRef[]> {
  const out = new Map<string, CopyRef[]>()
  const keys = [...new Set(groupKeys)].filter((k) => k !== '')
  if (keys.length === 0) return out
  const marks = (n: number): string => Array.from({ length: n }, () => '?').join(', ')
  const rows = conn
    .prepare(
      `SELECT group_key AS k, source_id AS sourceId, ${SHAPE[table].id} AS id FROM ${table}
       -- +: found by the title (its index), never by going through a whole source.
       WHERE group_key IN (${marks(keys.length)}) AND +source_id IN (${marks(sources.length)})`
    )
    .all(...keys, ...sources) as { k: string; sourceId: string; id: number }[]
  for (const { k, sourceId, id } of rows) {
    const copies = out.get(k)
    if (copies) copies.push({ sourceId, id })
    else out.set(k, [{ sourceId, id }])
  }
  return out
}

/**
 * Every copy of the title of (`sourceId`, `id`), over all the sources, itself included (even
 * when the catalogue no longer has it, or has not grouped it).
 */
export function copiesOf(
  conn: Database.Database,
  table: VersionsTable,
  sourceId: string,
  id: number
): CopyRef[] {
  const col = SHAPE[table].id
  const rows = conn
    .prepare(
      `SELECT t.source_id AS sourceId, t.${col} AS id FROM ${table} t
       WHERE t.group_key != ''
         AND t.group_key = (SELECT o.group_key FROM ${table} o
                            WHERE o.source_id = ? AND o.${col} = ?)`
    )
    .all(sourceId, id) as CopyRef[]
  return rows.some((r) => r.sourceId === sourceId && r.id === id)
    ? rows
    : [...rows, { sourceId, id }]
}

/** Sort by title: the clean title the copies share, not "FR - …" as the provider lists it. */
export function titleOrderSql(alias: string): string {
  const a = alias ? `${alias}.` : ''
  return `CASE WHEN ${a}display_name = '' THEN ${a}name ELSE ${a}display_name END COLLATE NOCASE`
}

// ------------------------------------------------------------------ the app's order

let sourceOrder: () => readonly string[] = () => [DEFAULT_SOURCE_ID]

/**
 * How the app orders its sources, main provider first (wired at start; the store layer does
 * not read the connections itself). Until it is set, and when it cannot be read: the
 * default source first.
 */
export function onSourceOrder(fn: (() => readonly string[]) | null): void {
  sourceOrder = fn ?? (() => [DEFAULT_SOURCE_ID])
}

export function currentSourceOrder(): readonly string[] {
  try {
    return sourceOrder()
  } catch {
    return [DEFAULT_SOURCE_ID]
  }
}
