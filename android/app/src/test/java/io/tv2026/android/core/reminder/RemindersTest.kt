package io.tv2026.android.core.reminder

import kotlinx.coroutines.async
import io.tv2026.android.core.data.ProviderIds
import io.tv2026.android.core.sync.Identities
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class FakeReminderDao : ReminderDao {
    val rows = MutableStateFlow<List<ReminderEntity>>(emptyList())
    override fun observe(): Flow<List<ReminderEntity>> = rows
    override suspend fun all() = rows.value.sortedBy { it.start }
    override suspend fun upsert(r: ReminderEntity) { rows.value = rows.value.filterNot { it.streamId == r.streamId && it.start == r.start } + r }
    override suspend fun delete(streamId: Long, start: Long) { rows.value = rows.value.filterNot { it.streamId == streamId && it.start == start } }
    override suspend fun deleteBefore(t: Long) { rows.value = rows.value.filterNot { it.start < t } }
}

class FakeAlarms(override var canExact: Boolean = true) : AlarmPort {
    val armed = HashMap<String, Pair<Long, Boolean>>()
    override fun arm(key: String, at: Long, exact: Boolean) { armed[key] = at to exact }
    override fun cancel(key: String) { armed.remove(key) }
}

class RemindersTest {
    private val t = 1_797_883_200L
    private val h = 3_600L
    private var now = t
    private val dao = FakeReminderDao()
    private val alarms = FakeAlarms()
    private val fired = HashSet<String>()
    private val reminders = Reminders(dao, alarms, now = { now }, fired = fired)

    @Test fun aReminderThatFired_isNotArmedAgain_evenByANewProcess() = runBlocking {
        // The alarm starts the process, whose first reconcile used to re-arm the alarm that had
        // just fired (its time is past, so it went off again at once).
        reminders.toggle(5, "Solo TV", "Journal", t + h, t + 2 * h)
        reminders.reconcile()
        now = t + h - 120
        assertTrue(reminders.fire(Reminders.key(5, t + h)))
        assertFalse("only once", reminders.fire(Reminders.key(5, t + h)))
        val afresh = FakeAlarms()
        Reminders(dao, afresh, now = { now }, fired = fired).reconcile()
        assertEquals(emptyMap<String, Pair<Long, Boolean>>(), afresh.armed)
    }

    @Test fun setAgainAfterRemoving_alertsAgain() = runBlocking {
        reminders.toggle(5, "Solo TV", "Journal", t + h, t + 2 * h)
        reminders.reconcile()
        assertTrue(reminders.fire(Reminders.key(5, t + h)))
        reminders.toggle(5, "Solo TV", "Journal", t + h, t + 2 * h)
        reminders.reconcile()
        reminders.toggle(5, "Solo TV", "Journal", t + h, t + 2 * h)
        reminders.reconcile()
        assertTrue(Reminders.key(5, t + h) in alarms.armed)
    }

    @Test fun toggle_addsThenRemoves() = runBlocking {
        assertTrue(reminders.toggle(5, "Solo TV", "Journal", t + h, t + 2 * h))
        assertEquals(listOf("Journal"), dao.all().map { it.title })
        assertFalse(reminders.toggle(5, "Solo TV", "Journal", t + h, t + 2 * h))
        assertEquals(emptyList<ReminderEntity>(), dao.all())
    }

    @Test fun reconcile_armsFutureOnes_exactTwoMinutesBefore_cancelsRemoved_prunesOld() = runBlocking {
        reminders.toggle(5, "Solo TV", "Journal", t + h, t + 2 * h)
        reminders.toggle(6, "Info", "Débat", t - 2 * h, t - h)
        reminders.reconcile()
        assertEquals(mapOf(Reminders.key(5, t + h) to ((t + h - 120) to true)), alarms.armed)
        assertEquals("ended over an hour ago: gone", listOf(5L), dao.all().map { it.streamId })

        reminders.toggle(5, "Solo TV", "Journal", t + h, t + 2 * h)
        reminders.reconcile()
        assertEquals(emptyMap<String, Pair<Long, Boolean>>(), alarms.armed)
    }

    @Test fun withoutExactAlarms_aTenMinuteWindowEndingTwoMinutesBefore() = runBlocking {
        // Android 14 stretches shorter windows to 10 minutes: the window opens 12 minutes before.
        alarms.canExact = false
        reminders.toggle(5, "Solo TV", "Journal", t + h, t + 2 * h)
        reminders.reconcile()
        assertEquals((t + h - 720) to false, alarms.armed[Reminders.key(5, t + h)])
        assertEquals(600L, Reminders.WINDOW - Reminders.LEAD)
    }

    @Test fun startingNow_notArmedAgain_butKept() = runBlocking {
        reminders.toggle(5, "Solo TV", "Journal", t - 60, t + h)
        reminders.reconcile()
        assertTrue(alarms.armed.isEmpty())
        assertEquals(1, dao.all().size)
    }

    @Test fun text_sayWhenItStarts() {
        val r = ReminderEntity(5, t + 120, t + h, "Solo TV", "Journal", 0)
        assertEquals("Dans 2 min sur Solo TV : Journal", Reminders.text(r, now = t, time = { "21:02" }))
        assertEquals("À 21:02 sur Solo TV : Journal", Reminders.text(r, now = t - 500, time = { "21:02" }))
        assertEquals("Maintenant sur Solo TV : Journal", Reminders.text(r, now = t + 120, time = { "21:02" }))
    }

    private fun ids(local: Int) = object : Identities {
        override fun identity(provider: Int) = if (provider == local) "acc" else null
        override fun idOf(identity: String) = if (identity == "acc") local else null
    }

    @Test fun sync_phoneToTv_underTheTvsIds() = runBlocking {
        val phoneDao = FakeReminderDao()
        phoneDao.upsert(ReminderEntity(ProviderIds.global(2, 9), t, t + h, "Solo TV", "Journal", 50))
        val snap = ReminderSource(phoneDao, ids(2)).snapshot()
        assertEquals(setOf("acc|9|$t"), snap.keys)

        val tvDao = FakeReminderDao()
        val tv = ReminderSource(tvDao, ids(0))
        assertTrue(tv.apply("acc|9|$t", snap.values.single().value))
        assertEquals(listOf(ReminderEntity(9, t, t + h, "Solo TV", "Journal", 50)), tvDao.all())
        assertTrue(tv.apply("acc|9|$t", null))
        assertEquals(emptyList<ReminderEntity>(), tvDao.all())
        assertFalse("provider not here", tv.apply("other|9|$t", snap.values.single().value))
        assertFalse("bad key", tv.apply("acc|9", snap.values.single().value))
    }

    @Test fun doubleTap_setsThenRemoves() = runBlocking {
        // A slow database: both taps used to read "not set" and set it.
        val slow = object : ReminderDao by dao { override suspend fun all() = dao.all().also { kotlinx.coroutines.yield() } }
        val r = Reminders(slow, alarms, now = { now }, fired = fired)
        listOf(async { r.toggle(5, "Solo TV", "Journal", t + h, t + 2 * h) }, async { r.toggle(5, "Solo TV", "Journal", t + h, t + 2 * h) }).forEach { it.await() }
        assertEquals(emptyList<ReminderEntity>(), dao.all())
    }

    @Test fun sync_impossibleTimes_refused_longTextsCut() = runBlocking {
        val tvDao = FakeReminderDao()
        val tv = ReminderSource(tvDao, ids(0))
        fun value(stop: Long, ch: String = "Solo TV") = """{"stop":$stop,"ch":"$ch","title":"Journal","at":50}"""
        // A start that overflows once in milliseconds; an end before the start; a week-long programme.
        assertTrue(runCatching { tv.apply("acc|9|${Long.MAX_VALUE / 2}", value(Long.MAX_VALUE)) }.exceptionOrNull() is IllegalArgumentException)
        assertTrue(runCatching { tv.apply("acc|9|$t", value(t - 1)) }.exceptionOrNull() is IllegalArgumentException)
        assertTrue(runCatching { tv.apply("acc|9|$t", value(t + 8 * 86_400)) }.exceptionOrNull() is IllegalArgumentException)
        assertEquals(emptyList<ReminderEntity>(), tvDao.all())
        assertTrue(tv.apply("acc|9|$t", value(t + h, "x".repeat(5_000))))
        assertEquals(200, tvDao.all().single().channelName.length)
    }
}
