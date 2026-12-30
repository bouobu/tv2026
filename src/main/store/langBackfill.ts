/**
 * Level-1 language tags (see @shared/languages) for catalogue rows imported
 * before the tags existed, or parsed by an older version of the rules
 * (`lang_v`). Runs right after the migrations of a source database: one pass
 * over the rows to update, in one transaction (26k movies ≈ a fraction of a
 * second), and a no-op once every row is current — no re-import needed.
 */
import type Database from 'better-sqlite3'
import { LANG_TAGS_VERSION, languageTagsFor } from '@shared/languages'
import { catalogueWritten } from './versionsRepo'

interface Pending {
  sourceId: string
  id: number
  name: string
  category_name: string | null
}

function backfillTable(
  conn: Database.Database,
  table: 'vod_streams' | 'series',
  idCol: 'stream_id' | 'series_id',
  categoryTable: 'vod_categories' | 'series_categories'
): number {
  // Movies whose languages were read from the file (« Analyser ») keep them.
  const probed = table === 'vod_streams' ? 'AND t.lang_probed = 0' : ''
  const rows = conn
    .prepare(
      `SELECT t.source_id AS sourceId, t.${idCol} AS id, t.name, c.category_name
       FROM ${table} t
       LEFT JOIN ${categoryTable} c ON c.source_id = t.source_id AND c.category_id = t.category_id
       WHERE t.lang_v <> ? ${probed}`
    )
    .all(LANG_TAGS_VERSION) as Pending[]
  if (rows.length === 0) return 0
  const update = conn.prepare(
    `UPDATE ${table} SET lang_audio = ?, lang_subfr = ?, lang_v = ?
     WHERE source_id = ? AND ${idCol} = ?`
  )
  conn.transaction(() => {
    for (const r of rows) {
      const tags = languageTagsFor(r.name, r.category_name)
      update.run(tags.audio, tags.subFr ? 1 : 0, LANG_TAGS_VERSION, r.sourceId, r.id)
    }
  })()
  catalogueWritten(table)
  return rows.length
}

/** Fill the tags of rows not parsed by the current rules. Returns the rows updated. */
export function backfillLanguageTags(conn: Database.Database): { movies: number; series: number } {
  return {
    movies: backfillTable(conn, 'vod_streams', 'stream_id', 'vod_categories'),
    series: backfillTable(conn, 'series', 'series_id', 'series_categories')
  }
}
