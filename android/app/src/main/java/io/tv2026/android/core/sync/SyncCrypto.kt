package io.tv2026.android.core.sync

import java.math.BigInteger
import java.security.MessageDigest
import java.security.SecureRandom
import javax.crypto.Cipher
import javax.crypto.Mac
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.SecretKeySpec

/**
 * Pairing with a 6-digit code: SPAKE2 (Abdalla–Pointcheval) in the RFC 3526 2048-bit group.
 * Someone on the network learns nothing from watching a pairing, and one who takes part can
 * only try one code per attempt (no offline guessing); the device showing the code allows a
 * few failed attempts, then picks another.
 */
object Pake {
    private val P = BigInteger(
        "FFFFFFFFFFFFFFFFC90FDAA22168C234C4C6628B80DC1CD129024E088A67CC74020BBEA63B139B22514A08798E3404DD" +
            "EF9519B3CD3A431B302B0A6DF25F14374FE1356D6D51C245E485B576625E7EC6F44C42E9A637ED6B0BFF5CB6F406B7ED" +
            "EE386BFB5A899FA5AE9F24117C4B1FE649286651ECE45B3DC2007CB8A163BF0598DA48361C55D39A69163FA8FD24CF5F" +
            "83655D23DCA3AD961C62F356208552BB9ED529077096966D670C354E4ABC9804F1746C08CA18217C32905E462E36CE3B" +
            "E39E772C180E86039B2783A2EC07A28FB5C55DF06F4C52C9DE2BCBF6955817183995497CEA956AE515D2261898FA0510" +
            "15728E5A8AACAA68FFFFFFFFFFFFFFFF",
        16,
    )
    private val Q = P.shiftRight(1)
    private val G = BigInteger.valueOf(4)
    private const val LEN = 256

    /** Generators nobody knows the logarithm of: hashes, squared into the prime-order group. */
    private val M = hashToGroup("tv2026 SPAKE2 M")
    private val N = hashToGroup("tv2026 SPAKE2 N")

    private fun hashToGroup(label: String): BigInteger {
        val out = ByteArray(LEN + 32)
        for (i in 0 until out.size / 32) {
            sha256("$label|$i".toByteArray()).copyInto(out, i * 32)
        }
        return BigInteger(1, out).mod(P).modPow(BigInteger.valueOf(2), P)
    }

    private fun secret(code: String) = BigInteger(1, sha256("tv2026-pair-v1|$code".toByteArray())).mod(Q)

    /** One side of a pairing. [client]: the device typing the code. */
    class Session(code: String, private val client: Boolean, random: SecureRandom = SecureRandom()) {
        private val w = secret(code)
        private val x = BigInteger(256, random).add(BigInteger.ONE)
        /** This side's message. */
        val message: ByteArray = encode(G.modPow(x, P).multiply((if (client) M else N).modPow(w, P)).mod(P))

        /** Keys from the other side's message; null if it isn't a valid group element. */
        fun keys(other: ByteArray): Keys? {
            if (other.size != LEN) return null
            val o = BigInteger(1, other)
            if (o <= BigInteger.ONE || o >= P.subtract(BigInteger.ONE) || o.modPow(Q, P) != BigInteger.ONE) return null
            val blind = (if (client) N else M).modPow(w, P).modInverse(P)
            val k = o.multiply(blind).mod(P).modPow(x, P)
            val (cm, sm) = if (client) message to other else other to message
            val t = sha256(lp("tv2026-pake-v1".toByteArray()) + lp(cm) + lp(sm) + lp(encode(k)) + lp(encode(w)))
            return Keys(hmac(t, "client"), hmac(t, "server"), hmac(t, "enc"), cm + sm)
        }
    }

    /** [transcript]: both messages, what the confirmations are made over. */
    class Keys(private val clientKey: ByteArray, private val serverKey: ByteArray, val enc: ByteArray, private val transcript: ByteArray) {
        fun clientConfirm() = hmac(clientKey, transcript)
        fun serverConfirm() = hmac(serverKey, transcript)
    }

    private fun encode(v: BigInteger): ByteArray {
        val b = v.toByteArray()
        return when {
            b.size == LEN -> b
            b.size > LEN -> b.copyOfRange(b.size - LEN, b.size)
            else -> ByteArray(LEN - b.size) + b
        }
    }

    private fun lp(b: ByteArray) = byteArrayOf((b.size ushr 8).toByte(), b.size.toByte()) + b
}

internal fun sha256(b: ByteArray): ByteArray = MessageDigest.getInstance("SHA-256").digest(b)

internal fun hmac(key: ByteArray, data: ByteArray): ByteArray =
    Mac.getInstance("HmacSHA256").apply { init(SecretKeySpec(key, "HmacSHA256")) }.doFinal(data)

internal fun hmac(key: ByteArray, label: String) = hmac(key, label.toByteArray())

internal fun constantEquals(a: ByteArray, b: ByteArray) = MessageDigest.isEqual(a, b)

/** AES-256-GCM, random nonce in front: for the pairing's one secret message and data at rest. */
internal object Gcm {
    private val random = SecureRandom()

    fun seal(key: ByteArray, plain: ByteArray): ByteArray {
        val iv = ByteArray(12).also(random::nextBytes)
        val c = Cipher.getInstance("AES/GCM/NoPadding")
        c.init(Cipher.ENCRYPT_MODE, SecretKeySpec(key, "AES"), GCMParameterSpec(128, iv))
        return iv + c.doFinal(plain)
    }

    fun open(key: ByteArray, box: ByteArray): ByteArray {
        // IV (12) + tag (16): an empty message is exactly 28 bytes.
        require(box.size >= 28)
        val c = Cipher.getInstance("AES/GCM/NoPadding")
        c.init(Cipher.DECRYPT_MODE, SecretKeySpec(key, "AES"), GCMParameterSpec(128, box, 0, 12))
        return c.doFinal(box, 12, box.size - 12)
    }
}
