package io.tv2026.android.core.sync

import io.tv2026.android.core.security.ProviderStore
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.boolean
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

/**
 * The Android side of the provider values shared with the PC app
 * (`test/vectors/household-accounts.json` at the repository root; the PC side is
 * `test/main/household/accounts.test.ts`). The PC computes a provider's identity and
 * writes its record with code of its own: this checks that code against the app's.
 *  - `identities`: the same account has the same identity on both, or it would show twice.
 *  - `addresses`: every address the PC sends is one this app keeps. (Those the PC doesn't
 *    send are not checked here: it is stricter than this app, on purpose.)
 *  - `accounts`: a provider is written with the same text on both, or a record would be
 *    sent back and forth as a change that never settles.
 */
class AccountVectorsTest {
    private val vectors: JsonObject by lazy {
        // Unit tests run from android/app.
        val name = "test/vectors/household-accounts.json"
        val file = listOf("../../$name", name).map(::File).first { it.exists() }
        Json.parseToJsonElement(file.readText()).jsonObject
    }

    private fun JsonObject.text(name: String) = getValue(name).jsonPrimitive.content

    @Test fun identity_isTheOneThePcComputes() {
        val all = vectors.getValue("identities").jsonArray
        assertTrue(all.size >= 10)
        for (e in all) {
            val v = e.jsonObject
            assertEquals(v.text("baseUrl"), v.text("identity"), ProviderStore.identityOf(v.text("baseUrl"), v.text("username")))
        }
    }

    @Test fun everyAddressThePcSends_isKeptHere() {
        val sent = vectors.getValue("addresses").jsonArray.map { it.jsonObject }.filter { it.getValue("sent").jsonPrimitive.boolean }
        assertTrue(sent.size >= 5)
        for (v in sent) assertTrue(v.text("url"), ProviderSource.validUrl(v.text("url")))
    }

    @Test fun provider_isWrittenAsThePcWritesIt_andReadBack() {
        val all = vectors.getValue("accounts").jsonArray
        assertTrue(all.size >= 2)
        for (e in all) {
            val v = e.jsonObject
            val account = ProviderSource.Account(v.text("name"), v.text("baseUrl"), v.text("username"), v.text("password"))
            assertEquals(v.text("text"), SyncJson.encodeToString(ProviderSource.Account.serializer(), account))
            assertEquals(account, SyncJson.decodeFromString(ProviderSource.Account.serializer(), v.text("text")))
        }
    }
}
