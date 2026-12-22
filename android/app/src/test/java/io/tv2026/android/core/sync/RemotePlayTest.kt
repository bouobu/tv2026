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
        val req = PlayRequest(PlayKind.EPISODE, ProviderIds.global(3, 712), "mkv", "Série", "S2 É2", ProviderIds.global(3, 5), "https://img.example/p.jpg")
        val body = RemotePlay.encode(RemotePlay.of(req, phone)!!)
        assertEquals(
            PlayRequest(PlayKind.EPISODE, ProviderIds.global(1, 712), "mkv", "Série", "S2 É2", ProviderIds.global(1, 5), "https://img.example/p.jpg"),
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

    @Test fun oddExtensionOrImage_fromAnotherDevice() {
        val req = PlayRequest(PlayKind.MOVIE, ProviderIds.global(3, 1), "mp4", "Film", image = "https://img.example/p.jpg")
        val ok = RemotePlay.of(req, phone)!!
        // The extension goes into the stream URL: anything but letters and digits is refused.
        assertNull(RemotePlay.request(RemotePlay.encode(ok.copy(ext = "mp4/../../x")), tv))
        // An image that isn't a web address is dropped, the title still plays.
        assertNull(RemotePlay.request(RemotePlay.encode(ok.copy(image = "file:///data/x")), tv)!!.image)
    }

    @Test fun providerUrl_httpOnly() {
        assertEquals(true, ProviderSource.validUrl("http://panel.example:8080"))
        assertEquals(true, ProviderSource.validUrl("https://panel.example"))
        assertEquals(false, ProviderSource.validUrl("file:///sdcard/x"))
        assertEquals(false, ProviderSource.validUrl("javascript:alert(1)"))
        assertEquals(false, ProviderSource.validUrl("http://"))
    }

    @Test fun replay_playsTheSameProgrammeOnTheTv() {
        val req = PlayRequest(PlayKind.REPLAY, ProviderIds.global(3, 9), "ts", "Journal", "Solo TV", image = "https://img.example/c.png",
            replayStart = 1_797_883_200L, startText = "2026-12-21:21-00", durationMin = 30)
        val body = RemotePlay.encode(RemotePlay.of(req, phone)!!)
        assertEquals(req.copy(id = ProviderIds.global(1, 9)), RemotePlay.request(body, tv))
    }

    @Test fun replay_withoutItsTimesOrWithOddOnes_refused() {
        // The start text goes into the catch-up URL: digits and separators only.
        assertNull(RemotePlay.request("""{"kind":"REPLAY","provider":"acc","remote":9,"ext":"ts","title":"Journal"}""", tv))
        assertNull(RemotePlay.request("""{"kind":"REPLAY","provider":"acc","remote":9,"ext":"ts","title":"J","start":1797883200,"startText":"../x?a=1","minutes":30}""", tv))
        assertNull(RemotePlay.request("""{"kind":"REPLAY","provider":"acc","remote":9,"ext":"ts","title":"J","start":1797883200,"startText":"2026-12-21:21-00","minutes":0}""", tv))
        assertNull(RemotePlay.of(PlayRequest(PlayKind.REPLAY, ProviderIds.global(3, 9), "ts", "Journal"), phone))
    }
}
