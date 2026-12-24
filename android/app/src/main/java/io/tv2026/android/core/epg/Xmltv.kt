package io.tv2026.android.core.epg

import java.io.BufferedInputStream
import java.io.InputStream
import java.io.InputStreamReader
import java.util.zip.GZIPInputStream

/** One `<programme>` of an XMLTV guide: times in epoch seconds. */
data class XmltvProgramme(val channel: String, val start: Long, val stop: Long, val title: String, val description: String?)

/**
 * Streaming XMLTV reader (the provider's `xmltv.php`, often 50–200 MB): only `<programme>`
 * elements are read, one at a time as the text arrives, so the file is never held in memory
 * (the TV box is 32-bit). Port of the desktop `src/main/xtream/xmltv.ts`. A gzipped file
 * (some panels send one without saying so) is unpacked on the fly.
 */
object Xmltv {
    private val TIME = Regex("""^\s*(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})\s*(?:([+-])(\d{2})(\d{2}))?""")
    private val ENTITY = Regex("""&(#[xX][0-9a-fA-F]+|#\d+|[a-zA-Z]+);""")
    private val CDATA = Regex("""^\s*<!\[CDATA\[([\s\S]*?)]]>\s*$""")
    private val NAMED = mapOf("amp" to "&", "lt" to "<", "gt" to ">", "quot" to "\"", "apos" to "'")
    private const val OPEN = "<programme"
    private const val CLOSE = "</programme>"

    /** "YYYYMMDDhhmmss ±hhmm" (no offset: UTC) → epoch seconds. */
    fun parseTime(value: String?): Long? {
        val m = TIME.find(value ?: return null) ?: return null
        val g = m.groupValues
        // An impossible date (30 February, hour 25: panels send some) is no date, not a failure.
        val utc = runCatching {
            java.time.LocalDateTime.of(g[1].toInt(), g[2].toInt(), g[3].toInt(), g[4].toInt(), g[5].toInt(), g[6].toInt())
                .toEpochSecond(java.time.ZoneOffset.UTC)
        }.getOrNull() ?: return null
        val offset = if (g[7].isEmpty()) 0 else (if (g[7] == "-") -1 else 1) * (g[8].toInt() * 3600 + g[9].toInt() * 60)
        return utc - offset
    }

    /** XML text: CDATA, named and numeric entities; trimmed. */
    fun decode(raw: String): String {
        if (raw.indexOf('&') < 0 && raw.indexOf("<![") < 0) return raw.trim()
        CDATA.find(raw)?.let { return it.groupValues[1].trim() }
        return ENTITY.replace(raw) { m ->
            val e = m.groupValues[1]
            if (e.startsWith("#")) {
                val code = if (e[1] == 'x' || e[1] == 'X') e.substring(2).toIntOrNull(16) else e.substring(1).toIntOrNull()
                code?.takeIf { Character.isValidCodePoint(it) }?.let { String(Character.toChars(it)) } ?: m.value
            } else NAMED[e] ?: m.value
        }.trim()
    }

    /** The programmes of [input], lazily; ones without a channel, title or valid times are skipped. */
    fun parse(input: InputStream, maxBytes: Long = MAX_BYTES, maxElementChars: Int = MAX_ELEMENT): Sequence<XmltvProgramme> = sequence {
        val buffered = BufferedInputStream(input, 64 * 1024)
        buffered.mark(2)
        val gzip = buffered.read() == 0x1f && buffered.read() == 0x8b
        buffered.reset()
        // Capped once unpacked: a small gzip can unpack to anything.
        val plain = Capped(if (gzip) GZIPInputStream(buffered, 64 * 1024) else buffered, maxBytes)
        val reader = InputStreamReader(plain, Charsets.UTF_8)
        val chunk = CharArray(64 * 1024)
        val buf = StringBuilder()
        while (true) {
            val n = reader.read(chunk)
            if (n < 0) break
            buf.append(chunk, 0, n)
            var pos = 0
            while (true) {
                val open = findOpen(buf, pos)
                if (open < 0) {
                    // Keep a tail long enough to hold a split "<programme".
                    pos = maxOf(pos, buf.length - OPEN.length)
                    break
                }
                val tagEnd = buf.indexOf(">", open)
                if (tagEnd < 0) { pos = if (buf.length - open > maxElementChars) buf.length - OPEN.length else open; break }
                val tag = buf.substring(open, tagEnd + 1)
                if (tag.endsWith("/>")) {
                    element(tag, "")?.let { yield(it) }
                    pos = tagEnd + 1
                    continue
                }
                val close = buf.indexOf(CLOSE, tagEnd)
                // Another programme opening first: this one was never closed, skip it (and
                // don't hold the rest of the file waiting for its end).
                val next = findOpen(buf, tagEnd + 1)
                if (next >= 0 && (close < 0 || next < close)) { pos = next; continue }
                // Its end is too far (never closed, at the end of the file): dropped, not held.
                if (close < 0) { pos = if (buf.length - open > maxElementChars) buf.length - OPEN.length else open; break }
                if (close - open > maxElementChars) { pos = close + CLOSE.length; continue }
                element(tag, buf.substring(tagEnd + 1, close))?.let { yield(it) }
                pos = close + CLOSE.length
            }
            buf.delete(0, pos)
        }
    }

    /** The real guides are 50–200 MB unpacked; one programme a few kB. */
    private const val MAX_BYTES = 2L * 1024 * 1024 * 1024
    private const val MAX_ELEMENT = 1_000_000

    /** Fails once more than [max] bytes were read. */
    private class Capped(input: InputStream, private val max: Long) : java.io.FilterInputStream(input) {
        private var read = 0L
        private fun count(n: Int): Int {
            if (n > 0) { read += n; if (read > max) throw java.io.IOException("Guide trop volumineux") }
            return n
        }
        override fun read(): Int = super.read().also { if (it >= 0) count(1) }
        override fun read(b: ByteArray, off: Int, len: Int): Int = count(super.read(b, off, len))
    }

    /** "<programme" followed by a space, '>' or '/' (not "<programmes"). */
    private fun findOpen(buf: StringBuilder, from: Int): Int {
        var i = buf.indexOf(OPEN, from)
        while (i >= 0) {
            val next = buf.getOrNull(i + OPEN.length) ?: return i
            if (next.isWhitespace() || next == '>' || next == '/') return i
            i = buf.indexOf(OPEN, i + 1)
        }
        return -1
    }

    private fun element(tag: String, body: String): XmltvProgramme? {
        val channel = attr(tag, "channel")?.trim()?.takeIf { it.isNotEmpty() } ?: return null
        val start = parseTime(attr(tag, "start")) ?: return null
        val stop = parseTime(attr(tag, "stop")) ?: return null
        if (stop <= start) return null
        val title = child(body, "title") ?: return null
        return XmltvProgramme(channel, start, stop, title, child(body, "desc"))
    }

    /** The value of attribute [name] in an opening [tag] ("…" or '…'), decoded. */
    private fun attr(tag: String, name: String): String? {
        var i = tag.indexOf(name)
        while (i > 0) {
            val end = i + name.length
            if (tag[i - 1].isWhitespace()) {
                var j = end
                while (j < tag.length && tag[j].isWhitespace()) j++
                if (j < tag.length && tag[j] == '=') {
                    j++
                    while (j < tag.length && tag[j].isWhitespace()) j++
                    val q = tag.getOrNull(j)
                    if (q == '"' || q == '\'') {
                        val close = tag.indexOf(q, j + 1)
                        if (close < 0) return null
                        return decode(tag.substring(j + 1, close))
                    }
                }
            }
            i = tag.indexOf(name, end)
        }
        return null
    }

    /** The text of the first `<name …>…</name>` in [body], decoded; null if absent or empty. */
    private fun child(body: String, name: String): String? {
        val open = "<$name"
        var i = body.indexOf(open)
        while (i >= 0) {
            val after = body.getOrNull(i + open.length)
            if (after == '>' || (after != null && after.isWhitespace())) {
                val gt = body.indexOf('>', i)
                if (gt < 0) return null
                val close = body.indexOf("</$name>", gt)
                if (close < 0) return null
                return decode(body.substring(gt + 1, close)).takeIf { it.isNotEmpty() }
            }
            i = body.indexOf(open, i + 1)
        }
        return null
    }
}
