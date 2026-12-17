package io.tv2026.android.core.sync

import io.tv2026.android.core.data.ProviderIds
import io.tv2026.android.core.player.PlayKind
import io.tv2026.android.core.player.PlayRequest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class RemotePlayTest {
    /** The phone has the account as provider 3, the TV as provider 1. */
    private val phone = object : Identities {
        override fun identity(provider: Int) = if (provider == 3) "acc" else null
        override fun idOf(identity: String) = if (identity == "acc") 3 else null
    }
    private val tv = object : Identities {
        override fun identity(provider: Int) = if (provider == 1) "acc" else null
        override fun idOf(identity: String) = if (identity == "acc") 1 else null
    }

    @Test fun episode_findsTheSameTitleUnderTheTvsOwnIds() {
        val req = PlayRequest(PlayKind.EPISODE, ProviderIds.global(3, 712), "mkv", "Série", "S2 É2", ProviderIds.global(3, 5), "img")
        val body = RemotePlay.encode(RemotePlay.of(req, phone)!!)
        assertEquals(
            PlayRequest(PlayKind.EPISODE, ProviderIds.global(1, 712), "mkv", "Série", "S2 É2", ProviderIds.global(1, 5), "img"),
            RemotePlay.request(body, tv),
        )
    }

    @Test fun providerMissingOnTheTv_refused() {
        val req = PlayRequest(PlayKind.MOVIE, ProviderIds.global(3, 1), "mp4", "Film")
        val body = RemotePlay.encode(RemotePlay.of(req, phone)!!)
        val none = object : Identities {
            override fun identity(provider: Int): String? = null
            override fun idOf(identity: String): Int? = null
        }
        assertNull(RemotePlay.request(body, none))
        assertNull(RemotePlay.request("not json", tv))
    }
}
