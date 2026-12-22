package io.tv2026.android.core.player

import io.tv2026.android.core.db.CatalogKind

/** A title's remembered languages: subtitles (a language, [TrackChoice.OFF], null: never chosen), audio (null: never picked). */
data class Remembered(val subtitle: String?, val audio: String?)

/** Where the player reads and writes what each title was watched with. */
interface TitleMemory {
    /** [req] starts: its copy becomes the title's version. */
    suspend fun played(req: PlayRequest)
    suspend fun choice(req: PlayRequest): Remembered?
    /** Picked by hand in the player (null: that one unchanged). */
    suspend fun chose(req: PlayRequest, subtitle: String? = null, audio: String? = null)
}

/** The copy a request plays, as a title: a film itself, an episode's series. */
fun PlayRequest.titleCopy(): Pair<CatalogKind, Long>? = when (kind) {
    PlayKind.MOVIE -> CatalogKind.VOD to id
    PlayKind.EPISODE -> parentId?.let { CatalogKind.SERIES to it }
    PlayKind.LIVE, PlayKind.REPLAY -> null
}

object TitleTracks {
    /** Track ids to select (null: leave the player's own choice). */
    data class Apply(val subtitle: Int?, val audio: Int?)

    fun apply(snapshot: EngineSnapshot, choice: Remembered?): Apply = Apply(
        subtitle = TrackChoice.pick(snapshot.subtitleTracks, choice?.subtitle),
        // Audio: a language the file lacks keeps the default (French preferred), never "none".
        audio = TrackChoice.pick(snapshot.audioTracks, choice?.audio)?.takeIf { it >= 0 },
    )
}
