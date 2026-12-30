package io.tv2026.android.core.data

/**
 * Groups the copies a provider lists of the same film or series
 * ("FR - Dune (2021)", "|EN| Dune (2021) 4K", "Dune [MULTI]"…) and ranks them.
 *
 * Android-only: the desktop app lists every copy separately.
 *
 * A title is split into a clean base title, a year and its tags (language,
 * quality, source). The group key is the normalised base title plus the year;
 * a copy without a year joins the group of the same title when there is
 * exactly one year for it, so remakes ("Dune (1984)" / "Dune (2021)") stay apart.
 *
 * A number at the end of a title may be its year ("Dune 2021") or belong to it ("Blade
 * Runner 2049"), and so may "3D" ("Avatar 3D", "Step Up 3D"): nothing in the name says which.
 * Such a copy groups with those of the same year, but a copy without a year never joins it.
 */
object Versions {

    data class Parsed(
        /** Display title without tags, e.g. "Dune". */
        val base: String,
        val year: Int?,
        /** Language tags in canonical form: FR, VOSTFR, MULTI, VO, EN, DE… */
        val langs: List<String>,
        /** 4K, FHD, HD, SD or null. */
        val quality: String?,
        /** Other kept tags: HDR, DV, HEVC, 3D, IMAX. */
        val extras: List<String>,
        /** What was taken off the end but may belong to the title: "2049", "3D". Null: nothing. */
        val loose: String? = null,
    )

    // ------------------------------------------------------------ vocabulary

    private val LANG = buildMap {
        listOf("FR", "FRA", "FRE", "FRENCH", "VF", "VFF", "VFI", "VFQ", "TRUEFRENCH", "QC", "QUEBEC", "FRANCE").forEach { put(it, "FR") }
        listOf("VOSTFR", "VOST", "STFR", "SUBFR", "VOSTF").forEach { put(it, "VOSTFR") }
        listOf("MULTI", "MULTILANG", "MULTI-LANG", "MULTIAUDIO").forEach { put(it, "MULTI") }
        put("VO", "VO")
        listOf("EN", "ENG", "ENGLISH").forEach { put(it, "EN") }
        listOf("DE", "GER", "GERMAN").forEach { put(it, "DE") }
        listOf("ES", "ESP", "SPA", "SPANISH", "LAT", "LATINO").forEach { put(it, "ES") }
        listOf("IT", "ITA", "ITALIAN").forEach { put(it, "IT") }
        listOf("PT", "POR", "BR").forEach { put(it, "PT") }
        listOf("NL", "DUTCH", "BE").forEach { put(it, "NL") }
        listOf("AR", "ARA", "ARABIC").forEach { put(it, "AR") }
        listOf("TR", "TUR", "TURKISH").forEach { put(it, "TR") }
        listOf("PL", "POL").forEach { put(it, "PL") }
        listOf("RU", "RUS").forEach { put(it, "RU") }
    }
    private val AUDIO_KINDS = setOf("MULTI", "VOSTFR", "VO")
    private val QUALITY = mapOf(
        "4K" to "4K", "UHD" to "4K", "2160P" to "4K",
        "FHD" to "FHD", "1080P" to "FHD", "FULLHD" to "FHD",
        "HD" to "HD", "720P" to "HD",
        "SD" to "SD", "480P" to "SD",
    )
    private val EXTRA = mapOf(
        "HDR" to "HDR", "HDR10" to "HDR", "HDR10+" to "HDR", "DV" to "DV", "DOVI" to "DV",
        "HEVC" to "HEVC", "H265" to "HEVC", "X265" to "HEVC", "3D" to "3D", "IMAX" to "IMAX",
    )
    /** Streaming-source tags some panels prefix: removed, not shown. */
    private val SOURCE = setOf("NF", "NETFLIX", "AMZN", "PRIME", "DSNP", "DISNEY", "APPLE", "ATVP", "HBO", "MAX", "VOD", "VIP")

    private enum class Tag { LANG, QUALITY, EXTRA, SOURCE }

    private fun tagOf(token: String, allowSource: Boolean): Tag? {
        val t = token.uppercase()
        return when {
            t in LANG -> Tag.LANG
            t in QUALITY -> Tag.QUALITY
            t in EXTRA -> Tag.EXTRA
            allowSource && t in SOURCE -> Tag.SOURCE
            else -> null
        }
    }

    // Hand-written scanners instead of regexes: parse() runs for every one of 200k+ titles,
    // and on Android each regex call goes through native ICU — about 10 calls per title
    // took a minute on a TV box. Same results, checked on a real 250k-title catalogue.

    private fun isWs(c: Char) = c.isWhitespace()
    private fun isTokenChar(c: Char) = c in 'A'..'Z' || c in 'a'..'z' || c in '0'..'9' || c == '+'

    /** Split on runs of [\s-+/,.|], dropping empty parts (was `split(Regex(...)).filter { isNotBlank }`). */
    private fun splitTags(s: String): List<String> {
        val out = ArrayList<String>(4)
        var start = -1
        for (i in s.indices) {
            val c = s[i]
            val sep = isWs(c) || c == '-' || c == '+' || c == '/' || c == ',' || c == '.' || c == '|'
            if (sep) { if (start >= 0) { out += s.substring(start, i); start = -1 } }
            else if (start < 0) start = i
        }
        if (start >= 0) out += s.substring(start)
        return out
    }

    /** Tokens of a tag group, or null if any token is not a known tag. */
    private fun tagTokens(group: String, allowSource: Boolean): List<String>? {
        val toks = splitTags(group)
        if (toks.isEmpty()) return null
        return toks.takeIf { all -> all.all { tagOf(it, allowSource) != null } }
    }

    // ---------------------------------------------------------------- parsing

    private val PREFIX = Regex("""^\s*(?:[\[(|]\s*([^\])|]{1,24}?)\s*[\])|]|([A-Za-z0-9+]{1,10}(?:[\s\-+/][A-Za-z0-9+]{1,10}){0,2}))\s*[-:|•►»]+\s*""")
    private val BRACKETED_PREFIX = Regex("""^\s*[\[(|]\s*([^\])|]{1,24}?)\s*[\])|]\s*""")
    private const val PREFIX_SEPS = "-:|•►»"

    /** `Regex("""[\[(]([^\[\]()]{1,40})[\])]""").replace(s) { … }`, without the regex. */
    private inline fun replaceGroups(s: String, f: (whole: String, inner: String) -> String): String {
        val b = StringBuilder(s.length)
        var i = 0
        var copied = 0
        while (i < s.length) {
            val c = s[i]
            if (c == '[' || c == '(') {
                var j = i + 1
                while (j < s.length && j - i - 1 < 40 && s[j] !in "[]()") j++
                if (j < s.length && j > i + 1 && (s[j] == ']' || s[j] == ')')) {
                    b.append(s, copied, i).append(f(s.substring(i, j + 1), s.substring(i + 1, j)))
                    i = j + 1; copied = i
                    continue
                }
            }
            i++
        }
        if (copied == 0) return s
        return b.append(s, copied, s.length).toString()
    }

    /** "19xx" / "20xx" exactly. */
    private fun isYear(s: String, from: Int = 0, to: Int = s.length): Boolean =
        to - from == 4 && ((s[from] == '1' && s[from + 1] == '9') || (s[from] == '2' && s[from + 1] == '0')) &&
            s[from + 2] in '0'..'9' && s[from + 3] in '0'..'9'

    private fun skipWsBack(s: String, end: Int): Int { var i = end; while (i > 0 && isWs(s[i - 1])) i--; return i }

    /**
     * `[\s\-|:]+([A-Za-z0-9+]{1,12})\s*$`: the last token and where its separator run starts,
     * or null.
     */
    private fun trailingToken(s: String): Pair<String, Int>? {
        val end = skipWsBack(s, s.length)
        var i = end
        while (i > 0 && isTokenChar(s[i - 1])) i--
        if (i == end || end - i > 12 || i == 0) return null
        var j = i
        while (j > 0 && s[j - 1].let { isWs(it) || it == '-' || it == '|' || it == ':' }) j--
        if (j == i) return null
        return s.substring(i, end) to j
    }

    /** The last token of [s] is set off by a mark ("Avatar - 3D"), not by a mere space. */
    private fun endsWithMark(s: String, token: String): Boolean {
        val at = skipWsBack(s, skipWsBack(s, s.length) - token.length)
        return at > 0 && s[at - 1] in "-|:"
    }

    /** `\s*[-–(]\s*(19\d{2}|20\d{2})\s*\)?\s*$`: the year and where the match starts, or null. */
    private fun trailingYear(s: String): Pair<Int, Int>? {
        var end = skipWsBack(s, s.length)
        if (end > 0 && s[end - 1] == ')') end = skipWsBack(s, end - 1)
        if (end < 4 || !isYear(s, end - 4, end)) return null
        val k = skipWsBack(s, end - 4)
        if (k == 0 || s[k - 1] !in "-–(") return null
        return s.substring(end - 4, end).toInt() to skipWsBack(s, k - 1)
    }

    /** `replace(Regex("\\s+"), " ")`. */
    private fun collapseSpaces(s: String): String {
        if (s.none { isWs(it) && it != ' ' } && !s.contains("  ")) return s
        val b = StringBuilder(s.length)
        var ws = false
        for (c in s) { if (isWs(c)) { if (!ws) b.append(' '); ws = true } else { b.append(c); ws = false } }
        return b.toString()
    }

    fun parse(name: String, providerYear: Int? = null, categoryName: String? = null): Parsed {
        var s = name.trim()
        val tags = mutableListOf<String>()
        var year: Int? = null
        var threeD = false
        var bareYear: String? = null

        // 1. Leading tag groups: "FR - ", "|FR| ", "[4K] ", "4K-FR : ", "NF - FR - "…
        while (true) {
            // Cheap pre-checks: PREFIX needs one of its separators somewhere, BRACKETED_PREFIX
            // a bracket first. Usually the second round has neither and no regex runs.
            val first = s.firstOrNull { !isWs(it) }
            val m = (if (s.any { it in PREFIX_SEPS }) PREFIX.find(s) else null)
                ?: (if (first == '[' || first == '(' || first == '|') BRACKETED_PREFIX.find(s) else null)
                ?: break
            val group = m.groupValues[1].ifEmpty { m.groupValues.getOrElse(2) { "" } }
            val toks = tagTokens(group, allowSource = true) ?: break
            if (s.length - m.value.length < 1) break
            tags += toks
            s = s.substring(m.value.length)
        }
        val prefixLangs = tags.mapNotNull { LANG[it.uppercase()] }
        // 2. Bracketed groups anywhere: years and tag lists go, the rest stays ("(Director's Cut)").
        if (s.indexOf('[') >= 0 || s.indexOf('(') >= 0) s = replaceGroups(s) { whole, inner0 ->
            val inner = inner0.trim()
            when {
                isYear(inner) -> { if (year == null) year = inner.toInt(); " " }
                else -> tagTokens(inner, allowSource = false)?.let { tags += it; " " } ?: whole
            }
        }
        // 3. Trailing tags: "Dune 4K", "Dune - MULTI", "Dune VOSTFR HDR".
        while (true) {
            val (tok, at) = trailingToken(s) ?: break
            if (tagOf(tok, allowSource = false) == null) break
            if (at < 1) break
            tags += tok
            if (tok.uppercase() == "3D" && !endsWithMark(s, tok)) threeD = true
            s = s.substring(0, at)
        }
        // 4. "Dune - 2021" / "Dune 2021" when it is the known year. That one may have been read in
        // this very name ("Blade Runner 2049"): see [Parsed.loose].
        trailingYear(s)?.let { (y, at) -> if (year == null) { year = y; s = s.substring(0, at) } }
        if (year == null && providerYear != null) {
            val suffix = " $providerYear"
            if (s.trimEnd().endsWith(suffix) && s.trimEnd().length > suffix.length) {
                s = s.trimEnd().removeSuffix(suffix)
                bareYear = "$providerYear"
            }
        }
        val base = collapseSpaces(s).trim().trim('-', ':', '|', '•').trim().ifEmpty { name.trim() }

        // Category language when the title carries none ("FILMS | FRENCH", "VOD EN").
        // A leading language is the audio; a later "(FR)" then is the country of origin
        // ("IT - Lupin (2021) (FR)" is Italian). MULTI/VOSTFR/VO always count.
        val langTags = tags.mapNotNull { LANG[it.uppercase()] }
            .filter { prefixLangs.isEmpty() || it in prefixLangs || it in AUDIO_KINDS }.toMutableList()
        if (langTags.isEmpty() && categoryName != null) {
            splitTags(categoryName).firstNotNullOfOrNull { LANG[it.uppercase()]?.takeIf { _ -> it.length >= 2 } }
                ?.let { langTags += it }
        }
        // Category quality likewise ("|FR| FILMS UHD", "|DE| FILME 4K").
        val quality = tags.mapNotNull { QUALITY[it.uppercase()] }.maxByOrNull { QUALITY_SCORE[it] ?: 0 }
            ?: categoryName?.let(::splitTags)?.mapNotNull { QUALITY[it.uppercase()] }?.maxByOrNull { QUALITY_SCORE[it] ?: 0 }
        val extras = tags.mapNotNull { EXTRA[it.uppercase()] }.distinct()
        val loose = listOfNotNull(bareYear, "3D".takeIf { threeD }).joinToString(" ").ifEmpty { null }
        return Parsed(base, year ?: providerYear, langTags.distinct(), quality, extras, loose)
    }

    // ---------------------------------------------------------------- ranking

    private val QUALITY_SCORE = mapOf("4K" to 4, "FHD" to 3, "HD" to 2, "SD" to 0)
    private val LANG_SCORE = mapOf("FR" to 3, "MULTI" to 2, "VOSTFR" to 1)

    /**
     * Lowest [rank] of a copy in French (FR audio; MULTI and VOSTFR don't count). A group's
     * preferred copy is its best ranked: the group has a French copy if that one is at least this.
     */
    const val FRENCH_RANK = 30

    /** "French first", then quality: FR > MULTI > VOSTFR > others; 4K > FHD > HD > unknown > SD. */
    fun rank(p: Parsed): Int {
        val lang = p.langs.maxOfOrNull { LANG_SCORE[it] ?: 0 } ?: 0
        val q = p.quality?.let { QUALITY_SCORE[it] } ?: 1
        return lang * 10 + q
    }

    /** Short label for the version picker: "FR · 4K · HDR". Empty when nothing is known. */
    fun label(p: Parsed): String = (p.langs + listOfNotNull(p.quality) + p.extras).joinToString(" · ")

    /** The languages a copy's [label] names ("FR · 4K" → FR); empty when it names none. */
    fun langsOf(label: String): Set<String> {
        val known = LANG.values.toSet()
        return label.split(" · ").filter { it in known }.toSet()
    }

    // --------------------------------------------------------------- grouping

    data class Input(val id: Long, val name: String, val year: Int?, val categoryName: String?, val tmdbId: Long? = null)

    data class Output(
        val id: Long,
        val groupKey: String,
        val displayName: String,
        val label: String,
        val rank: Int,
        val count: Int,
        /** The one copy listed when nothing filters the catalogue: highest rank, ties → lowest id. */
        val primary: Boolean = true,
    )

    /**
     * 1. Same provider TMDB id → same title, whatever the language ("Arrival" / "Premier Contact").
     * 2. Same clean title + year → same title, unless that would merge two different TMDB ids.
     *    Year-less copies join the single year known for that title, when a copy says it is one
     *    (not the "2049" of "Blade Runner 2049") — except when the same exact name appears twice in
     *    one category of one provider: those are episodes or parts listed as films
     *    ("TR - Stiller Konussun" ×44), so they stay apart.
     *
     * Returns one Output per input, in input order. Kept compact (arrays, shared strings):
     * real catalogues hold 200k+ films and this runs on phones.
     *
     * Several providers: copies from all of them group together (their ids carry the provider,
     * see ProviderIds). The preferred copy is the best one whatever its provider; between equally
     * good copies, [mainProvider]'s.
     */
    fun group(items: List<Input>, mainProvider: Int = 0): List<Output> {
        val n = items.size
        val base = arrayOfNulls<String>(n)
        val title = arrayOfNulls<String>(n)
        val year = IntArray(n)
        val rankOf = IntArray(n)
        val labelOf = arrayOfNulls<String>(n)
        val loose = arrayOfNulls<String>(n)
        // Each title is parsed on its own: spread over all cores (each index writes only its own
        // slots). parse/normalize keep no shared mutable state.
        java.util.stream.IntStream.range(0, n).parallel().forEach { i ->
            val it = items[i]
            val p = parse(it.name, it.year, it.categoryName)
            base[i] = p.base
            title[i] = SearchText.normalize(p.base)
            year[i] = p.year ?: 0
            rankOf[i] = rank(p)
            labelOf[i] = label(p)
            loose[i] = p.loose
        }
        fun in3D(i: Int) = loose[i]?.endsWith("3D") == true
        // One shared String per distinct label (a few hundred), as before: HashMap isn't thread-safe.
        val labels = HashMap<String, String>()
        for (i in 0 until n) { val l = labelOf[i]!!; labelOf[i] = labels.getOrPut(l) { l } }
        val parent = IntArray(n) { it }
        val tmdb = LongArray(n) { items[it].tmdbId ?: 0L } // per root; 0 = none
        fun find(x: Int): Int { var r = x; while (parent[r] != r) { parent[r] = parent[parent[r]]; r = parent[r] }; return r }
        fun union(a: Int, b: Int) {
            val ra = find(a); val rb = find(b)
            if (ra == rb) return
            val ta = tmdb[ra]; val tb = tmdb[rb]
            if (ta != 0L && tb != 0L && ta != tb) return // two different films
            parent[rb] = ra
            if (ta == 0L) tmdb[ra] = tb
        }
        // 1. TMDB ids.
        val firstOfTmdb = HashMap<Long, Int>()
        for (i in 0 until n) { val t = items[i].tmdbId ?: continue; val f = firstOfTmdb.getOrPut(t) { i }; if (f != i) union(f, i) }
        // 2. Titles (+ year), one run of equal titles at a time.
        val order = (0 until n).filter { title[it]!!.isNotEmpty() }.sortedBy { title[it] }
        var start = 0
        while (start < order.size) {
            var end = start + 1
            while (end < order.size && title[order[end]] == title[order[start]]) end++
            if (end - start > 1) {
                val run = order.subList(start, end)
                val years = run.mapNotNullTo(HashSet()) { year[it].takeIf { y -> y != 0 } }
                val sure = run.any { year[it] != 0 && loose[it] == null }
                val seen = HashSet<String>()
                // Within one provider: two providers listing the same film the same way are copies.
                val episodes = run.any { year[it] == 0 && !seen.add(items[it].name.trim() + "\u0000" + items[it].categoryName + "\u0000" + ProviderIds.provider(items[it].id)) }
                val firstOfYear = HashMap<Int, Int>()
                for (i in run) {
                    val y = if (year[i] != 0) year[i] else if (episodes) continue else if (in3D(i)) -1 else years.singleOrNull()?.takeIf { sure } ?: 0
                    val f = firstOfYear.getOrPut(y) { i }
                    if (f != i) union(f, i)
                }
            }
            start = end
        }
        // Titles two groups or more share: their names must then tell them apart.
        val shared = BooleanArray(n)
        var from = 0
        while (from < order.size) {
            var to = from
            var several = false
            while (to < order.size && title[order[to]] == title[order[from]]) { if (find(order[to]) != find(order[from])) several = true; to++ }
            if (several) for (k in from until to) shared[order[k]] = true
            from = to
        }
        // Per group: size, preferred copy (highest rank), first known year.
        val size = IntArray(n); val best = IntArray(n) { -1 }; val firstYear = IntArray(n)
        val prim = IntArray(n) { -1 }
        val plain = BooleanArray(n)
        for (i in 0 until n) {
            val r = find(i)
            size[r]++
            if (loose[i] == null) plain[r] = true
            if (best[r] < 0 || rankOf[i] > rankOf[best[r]]) best[r] = i
            val p = prim[r]
            if (p < 0 || rankOf[i] > rankOf[p] || (rankOf[i] == rankOf[p] && preferredTie(items[i].id, items[p].id, mainProvider))) prim[r] = i
            if (firstYear[r] == 0) firstYear[r] = year[i]
        }
        val keyOf = arrayOfNulls<String>(n)
        val out = ArrayList<Output>(n)
        for (i in 0 until n) {
            val r = find(i)
            val b = best[r]
            val key = keyOf[r] ?: (
                if (tmdb[r] != 0L) "tmdb:${tmdb[r]}"
                else if (size[r] > 1 && title[b]!!.isNotEmpty()) title[b] + (if (firstYear[r] != 0) "|${firstYear[r]}" else if (in3D(b)) " 3d|" else "|")
                else "id:${items[i].id}"
            ).also { keyOf[r] = it }
            // Display name: the preferred copy's clean title (French first → the French title), whole
            // when no copy tells what its end is and "Blade Runner" is there beside "Blade Runner 2049".
            val shown = if (!plain[r] && shared[b]) "${base[b]} ${loose[b]}" else base[b]!!
            out += Output(items[i].id, key, shown, labelOf[i]!!, rankOf[i], size[r], primary = prim[r] == i)
        }
        return out
    }

    /** Equally good copies: the main provider's, then the lowest id (the oldest listing). */
    internal fun preferredTie(a: Long, b: Long, mainProvider: Int): Boolean {
        val am = ProviderIds.provider(a) == mainProvider
        val bm = ProviderIds.provider(b) == mainProvider
        return if (am != bm) am else a < b
    }
}
