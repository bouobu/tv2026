package io.tv2026.android.core.db

import androidx.sqlite.db.SupportSQLiteDatabase
import androidx.sqlite.db.SupportSQLiteStatement

/** Binds one row's values in column order. */
class RowBinder(private val st: SupportSQLiteStatement) {
    private var i = 1
    fun reset() { i = 1; st.clearBindings() }
    fun long(v: Long?) { if (v == null) st.bindNull(i) else st.bindLong(i, v); i++ }
    fun double(v: Double?) { if (v == null) st.bindNull(i) else st.bindDouble(i, v); i++ }
    fun text(v: String?) { if (v == null) st.bindNull(i) else st.bindString(i, v); i++ }
    fun bool(v: Boolean) = long(if (v) 1L else 0L)
}

/**
 * INSERT OR REPLACE many rows per statement (as many as fit in 999 parameters). Same rows,
 * same order, same conflict rule as Room's @Insert, but the Android framework's per-
 * statement work (connection, statement cache, …) happens once per ~50 rows instead of
 * once per row — that work, not SQLite, was most of a 200k-row insert on a TV box.
 * [columns] must be the table's columns as Room declares them (see BulkInsertColumnsTest).
 */
fun <T> SupportSQLiteDatabase.insertMany(table: String, columns: List<String>, rows: List<T>, bind: RowBinder.(T) -> Unit) {
    val per = (999 / columns.size).coerceAtLeast(1)
    val one = columns.joinToString(",", "(", ")") { "?" }
    fun compile(k: Int) = compileStatement(
        "INSERT OR REPLACE INTO `$table` (${columns.joinToString(",") { "`$it`" }}) VALUES " + List(k) { one }.joinToString(","),
    )
    var full: SupportSQLiteStatement? = null
    try {
        var start = 0
        while (start < rows.size) {
            val k = minOf(per, rows.size - start)
            val st = if (k == per) full ?: compile(per).also { full = it } else compile(k)
            val b = RowBinder(st).apply { reset() }
            for (r in start until start + k) b.bind(rows[r])
            st.executeInsert()
            if (st !== full) st.close()
            start += k
        }
    } finally {
        full?.close()
    }
}
