package io.tv2026.android.core.sync

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.boolean
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.long
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File
import java.security.SecureRandom

/**
 * The Android side of the vectors shared with the PC app (`test/vectors/household-sync.json`
 * at the repository root; the PC side is `test/main/household/vectors.test.ts`). Each side
 * checks the same file against its own code. The file pins the pairing computation, the
 * household tag, which of two records is the newer and which addresses count as the home
 * network: a change here that breaks this test would stop the PC from pairing with Android.
 * It pins nothing of the encrypted channel nor of the messages; those are checked between
 * the two implementations only by the live exchange, [PcInteropTest].
 */
class SyncVectorsTest {
    /** Always the same 32 bytes: what the vectors were made with. */
    private class Fixed(private val bytes: ByteArray) : SecureRandom() {
        override fun nextBytes(b: ByteArray) { bytes.copyInto(b) }
    }

    private val vectors: JsonObject by lazy {
        // Unit tests run from android/app.
        val file = listOf("../../test/vectors/household-sync.json", "test/vectors/household-sync.json").map(::File).first { it.exists() }
        Json.parseToJsonElement(file.readText()).jsonObject
    }

    private fun JsonObject.text(name: String) = getValue(name).jsonPrimitive.content
    private fun hex(b: ByteArray) = b.joinToString("") { "%02x".format(it) }
    private fun unhex(s: String) = ByteArray(s.length / 2) { s.substring(it * 2, it * 2 + 2).toInt(16).toByte() }

    @Test fun pairing_computesTheSharedVectors() {
        val all = vectors.getValue("pake").jsonArray
        assertTrue(all.size >= 4)
        for (e in all) {
            val v = e.jsonObject
            val s = Pake.Session(v.text("serverCode"), client = false, random = Fixed(unhex(v.text("serverRandom"))))
            val c = Pake.Session(v.text("clientCode"), client = true, random = Fixed(unhex(v.text("clientRandom"))))
            assertEquals(v.text("serverMessage"), hex(s.message))
            assertEquals(v.text("clientMessage"), hex(c.message))
            val ks = s.keys(c.message)!!
            val kc = c.keys(s.message)!!
            assertEquals(v.text("serverEnc"), hex(ks.enc))
            assertEquals(v.text("clientEnc"), hex(kc.enc))
            assertEquals(v.text("serverSideClientConfirm"), hex(ks.clientConfirm()))
            assertEquals(v.text("clientSideClientConfirm"), hex(kc.clientConfirm()))
            assertEquals(v.text("serverSideServerConfirm"), hex(ks.serverConfirm()))
            assertEquals(v.text("clientSideServerConfirm"), hex(kc.serverConfirm()))
        }
    }

    @Test fun householdTags_matchTheSharedVectors() {
        for (e in vectors.getValue("tags").jsonArray) {
            val v = e.jsonObject
            assertEquals(v.text("tag"), Household.tagOf(v.text("id")))
        }
    }

    @Test fun latestChange_isJudgedAsInTheSharedVectors() {
        for (e in vectors.getValue("newer").jsonArray) {
            val v = e.jsonObject
            fun record(name: String) = v.getValue(name).jsonArray.let { SyncRecord("t", "k", null, it[0].jsonPrimitive.long, it[1].jsonPrimitive.content) }
            assertEquals(v.toString(), v.getValue("newer").jsonPrimitive.boolean, record("a").newerThan(record("b")))
        }
    }

    @Test fun lanAddresses_areJudgedAsInTheSharedVectors() {
        for (e in vectors.getValue("lan").jsonArray) {
            val v = e.jsonObject
            val address = java.net.InetAddress.getByName(v.text("address"))
            assertEquals(v.toString(), v.getValue("lan").jsonPrimitive.boolean, isLanAddress(address, v.getValue("loopback").jsonPrimitive.boolean))
        }
    }
}
