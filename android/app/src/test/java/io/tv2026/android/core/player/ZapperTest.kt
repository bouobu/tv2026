package io.tv2026.android.core.player

import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Test

@OptIn(ExperimentalCoroutinesApi::class)
class ZapperTest {
    private val opened = mutableListOf<Long>()
    private fun TestScope.zapper() = Zapper(backgroundScope, open = { opened += it }, settleMs = 400).apply {
        start(ChannelRing(listOf(1L, 2L, 3L, 4L)), current = 1)
    }

    @Test fun quickPresses_openOnlyTheLastChannel() = runTest {
        val z = zapper()
        z.step(+1); advanceTimeBy(100)
        z.step(+1); advanceTimeBy(100)
        z.step(+1)
        assertEquals("the banner follows each press", 4L, z.target.value)
        assertEquals(emptyList<Long>(), opened)
        advanceTimeBy(401); runCurrent()
        assertEquals(listOf(4L), opened)
    }

    @Test fun previousChannel_goesBackToTheOneWatchedBefore() = runTest {
        val z = zapper()
        z.step(+1); advanceTimeBy(401); runCurrent()
        z.step(+1); advanceTimeBy(401); runCurrent()
        z.previous(); advanceTimeBy(401); runCurrent()
        assertEquals(listOf(2L, 3L, 2L), opened)
        z.previous(); advanceTimeBy(401); runCurrent()
        assertEquals(3L, opened.last())
    }

    @Test fun hasPrevious_onceAChannelWasLeft() = runTest {
        val z = zapper()
        assertEquals(false, z.hasPrevious.value)
        z.step(+1); advanceTimeBy(401); runCurrent()
        assertEquals(true, z.hasPrevious.value)
    }

    @Test fun noPreviousYet_doesNothing() = runTest {
        val z = zapper()
        z.previous(); advanceTimeBy(1000); runCurrent()
        assertEquals(emptyList<Long>(), opened)
        assertEquals(1L, z.target.value)
    }

    @Test fun back_hidesTheBannerFirst_thenLeaves() {
        assertEquals(LiveBack.HIDE_BANNER, LiveBack.of(bannerShown = true))
        assertEquals(LiveBack.LEAVE, LiveBack.of(bannerShown = false))
    }

    @Test fun byDefault_opensAfterAPauseOf300ms() = runTest {
        val z = Zapper(backgroundScope, open = { opened += it }).apply { start(ChannelRing(listOf(1L, 2L)), current = 1) }
        z.step(+1); advanceTimeBy(301); runCurrent()
        assertEquals(listOf(2L), opened)
    }

    @Test fun somethingElseOpened_aZapStillWaitingIsDropped() = runTest {
        // A film sent from the phone ("Sur la TV") just after a press: the channel zapped to
        // must not open over it 300 ms later.
        val z = zapper()
        z.step(+1); advanceTimeBy(100)
        z.stop()
        advanceTimeBy(1_000); runCurrent()
        assertEquals(emptyList<Long>(), opened)
        assertEquals(null, z.target.value)

        z.step(+1); advanceTimeBy(1_000); runCurrent()
        assertEquals("no ring any more: nothing to zap to", emptyList<Long>(), opened)
    }

    @Test fun anotherChannelOpenedFromOutside_startsAfresh() = runTest {
        val z = zapper()
        z.step(+1); advanceTimeBy(401); runCurrent()
        assertEquals(true, z.hasPrevious.value)
        z.step(+1); advanceTimeBy(100)
        z.start(ChannelRing(listOf(7L, 8L)), current = 7)
        advanceTimeBy(1_000); runCurrent()
        assertEquals("the zap under way is dropped", listOf(2L), opened)
        assertEquals("the previous channel belonged to the other list", false, z.hasPrevious.value)
        z.previous(); advanceTimeBy(1_000); runCurrent()
        assertEquals(listOf(2L), opened)
    }
}
