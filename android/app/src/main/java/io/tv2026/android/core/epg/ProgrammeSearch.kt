package io.tv2026.android.core.epg

/** Searching the guide by programme title (an FTS index over the titles). */
object ProgrammeSearch {
    private val WORD = Regex("""[\p{L}\p{N}]+""")
    private val OPERATORS = setOf("or", "and", "not", "near")

    /**
     * The FTS query for what was typed or said: every word (2 letters or more) as a prefix,
     * all required. Punctuation, quotes and FTS operators are dropped, so no input can make
     * the query malformed. Null when nothing is left to search.
     */
    fun ftsQuery(text: String): String? = WORD.findAll(text.lowercase())
        .map { it.value }
        .filter { it.length >= 2 && it !in OPERATORS }
        // Two letters ("le", "la"): the word itself, as a prefix it would match nearly everything.
        .joinToString(" ") { if (it.length >= 3) "$it*" else it }
        .ifEmpty { null }

    /** On air first, then what's coming (soonest first), then ended ones that can be replayed (latest first). */
    fun order(found: List<EpgProgrammeEntity>, now: Long, replay: (EpgProgrammeEntity) -> Boolean): List<EpgProgrammeEntity> {
        val onAir = found.filter { it.start <= now && now < it.stop }.sortedBy { it.start }
        val coming = found.filter { it.start > now }.sortedBy { it.start }
        val again = found.filter { it.stop <= now && replay(it) }.sortedByDescending { it.start }
        return onAir + coming + again
    }
}
