package io.tv2026.android.core.db

import androidx.room.ColumnInfo
import androidx.room.Dao
import androidx.room.Entity
import androidx.room.Index
import androidx.room.Insert
import androidx.room.OnConflictStrategy
import androidx.room.Query
import androidx.room.Transaction
import androidx.room.migration.Migration
import androidx.sqlite.db.SupportSQLiteDatabase
import kotlinx.coroutines.flow.Flow

/*
 * Genres from TMDB (Action, Comédie…), whatever the provider's categories say.
 *
 * Stored per title group (`group_key`, see core/data/Versions.kt): every copy of a title
 * (FR, MULTI, 4K…) shares it, and it survives catalogue refreshes, which rewrite the
 * film/series tables. So each title is looked up once, then only new titles.
 */

/** TMDB's genre names, in French. [kind] = VOD (film genres) or SERIES (TV genres). */
@Entity(tableName = "genres", primaryKeys = ["kind", "genre_id"])
data class GenreEntity(
    val kind: CatalogKind,
    @ColumnInfo(name = "genre_id") val genreId: Int,
    val name: String,
)

/** One genre of one title group. */
@Entity(
    tableName = "title_genres",
    primaryKeys = ["kind", "group_key", "genre_id"],
    indices = [Index("kind", "genre_id")],
)
data class TitleGenreEntity(
    val kind: CatalogKind,
    @ColumnInfo(name = "group_key") val groupKey: String,
    @ColumnInfo(name = "genre_id") val genreId: Int,
)

/** A title group already looked up on TMDB, found or not ([tmdbId] null = not found). */
@Entity(
    tableName = "genre_lookups", primaryKeys = ["kind", "group_key"],
    // Actor pages and related rows look titles up by TMDB id.
    indices = [Index(value = ["kind", "tmdb_id"])],
)
data class GenreLookupEntity(
    val kind: CatalogKind,
    @ColumnInfo(name = "group_key") val groupKey: String,
    @ColumnInfo(name = "tmdb_id") val tmdbId: Long?,
    @ColumnInfo(name = "checked_at") val checkedAt: Long,
)

/** A title group still to look up: its key, clean title and year. */
data class GenreTodo(
    @ColumnInfo(name = "group_key") val groupKey: String,
    val title: String,
    val year: Int?,
)

/** A genre with how many titles have it (for the filter list). */
data class GenreCount(
    @ColumnInfo(name = "genre_id") val genreId: Int,
    val name: String,
    val titles: Int,
)

@Dao
abstract class GenreDao {
    @Query("DELETE FROM genres WHERE kind = :kind")
    protected abstract suspend fun deleteNames(kind: CatalogKind)

    @Insert(onConflict = OnConflictStrategy.REPLACE)
    protected abstract suspend fun insertNames(rows: List<GenreEntity>)

    @Transaction
    open suspend fun replaceNames(kind: CatalogKind, names: Map<Int, String>) {
        if (names.isEmpty()) return
        deleteNames(kind)
        insertNames(names.map { (id, n) -> GenreEntity(kind, id, n) })
    }

    /** Genres that at least one title has (unsorted: sorted with French rules by the caller). */
    @Query(
        """SELECT g.genre_id, g.name, COUNT(*) AS titles FROM genres g
           JOIN title_genres t ON t.kind = g.kind AND t.genre_id = g.genre_id
           WHERE g.kind = :kind GROUP BY g.genre_id""",
    )
    abstract fun counts(kind: CatalogKind): Flow<List<GenreCount>>

    /** Films not looked up yet (one row per title group, its preferred copy), newest first. */
    @Query(
        """SELECT group_key, CASE WHEN display_name = '' THEN name ELSE display_name END AS title, year
           FROM vod_streams v WHERE is_primary = 1 AND group_key != ''
           AND NOT EXISTS (SELECT 1 FROM genre_lookups l WHERE l.kind = 'VOD' AND l.group_key = v.group_key)
           ORDER BY added_at DESC""",
    )
    abstract suspend fun vodTodo(): List<GenreTodo>

    @Query(
        """SELECT group_key, CASE WHEN display_name = '' THEN name ELSE display_name END AS title, year
           FROM series s WHERE is_primary = 1 AND group_key != ''
           AND NOT EXISTS (SELECT 1 FROM genre_lookups l WHERE l.kind = 'SERIES' AND l.group_key = s.group_key)
           ORDER BY last_modified DESC""",
    )
    abstract suspend fun seriesTodo(): List<GenreTodo>

    @Insert(onConflict = OnConflictStrategy.REPLACE)
    protected abstract suspend fun insertLookups(rows: List<GenreLookupEntity>)

    @Insert(onConflict = OnConflictStrategy.REPLACE)
    protected abstract suspend fun insertTitleGenres(rows: List<TitleGenreEntity>)

    @Query("DELETE FROM title_genres WHERE kind = :kind AND group_key IN (:keys)")
    protected abstract suspend fun deleteTitleGenres(kind: CatalogKind, keys: List<String>)

    /** Saves a batch of results: the lookups and the genres they found. */
    @Transaction
    open suspend fun save(kind: CatalogKind, lookups: List<GenreLookupEntity>, genres: List<TitleGenreEntity>) {
        deleteTitleGenres(kind, lookups.map { it.groupKey })
        insertLookups(lookups)
        insertTitleGenres(genres)
    }

    @Query("SELECT COUNT(*) FROM genre_lookups WHERE kind = :kind")
    abstract suspend fun lookedUp(kind: CatalogKind): Int

    /** "Not found" answers older than [before] get another try (TMDB grows, titles get fixed). */
    @Query("DELETE FROM genre_lookups WHERE tmdb_id IS NULL AND checked_at < :before")
    abstract suspend fun forgetNotFound(before: Long)

    /** Titles gone from the catalogue (changed provider, removed titles). */
    @Query(
        """DELETE FROM genre_lookups WHERE (kind = 'VOD' AND group_key NOT IN (SELECT group_key FROM vod_streams))
           OR (kind = 'SERIES' AND group_key NOT IN (SELECT group_key FROM series))""",
    )
    protected abstract suspend fun pruneLookups()

    @Query(
        """DELETE FROM title_genres WHERE NOT EXISTS
           (SELECT 1 FROM genre_lookups l WHERE l.kind = title_genres.kind AND l.group_key = title_genres.group_key)""",
    )
    protected abstract suspend fun pruneTitleGenres()

    @Transaction
    open suspend fun prune() {
        pruneLookups()
        pruneTitleGenres()
    }
}

/** v9: TMDB genres per title (see [GenreDao]). */
val MIGRATION_8_9 = object : Migration(8, 9) {
    override fun migrate(db: SupportSQLiteDatabase) {
        db.execSQL(
            "CREATE TABLE IF NOT EXISTS `genres` (`kind` TEXT NOT NULL, `genre_id` INTEGER NOT NULL, " +
                "`name` TEXT NOT NULL, PRIMARY KEY(`kind`, `genre_id`))",
        )
        db.execSQL(
            "CREATE TABLE IF NOT EXISTS `title_genres` (`kind` TEXT NOT NULL, `group_key` TEXT NOT NULL, " +
                "`genre_id` INTEGER NOT NULL, PRIMARY KEY(`kind`, `group_key`, `genre_id`))",
        )
        db.execSQL("CREATE INDEX IF NOT EXISTS `index_title_genres_kind_genre_id` ON `title_genres` (`kind`, `genre_id`)")
        db.execSQL(
            "CREATE TABLE IF NOT EXISTS `genre_lookups` (`kind` TEXT NOT NULL, `group_key` TEXT NOT NULL, " +
                "`tmdb_id` INTEGER, `checked_at` INTEGER NOT NULL, PRIMARY KEY(`kind`, `group_key`))",
        )
    }
}
