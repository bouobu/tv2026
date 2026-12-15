package io.tv2026.android.core.data

/**
 * Several providers in one catalogue: each title's id carries its provider in the high bits,
 * `provider << 40 | provider's own id`. Provider 0 (the one set up before there were several)
 * keeps its ids unchanged, so progress, "Vu" marks and downloads stay attached to its titles.
 * Xtream ids are well under 2^40; category ids get a "p<N>:" prefix for providers 1 and up.
 */
object ProviderIds {
    private const val SHIFT = 40
    private const val MASK = (1L shl SHIFT) - 1

    /** App-wide id of [remote] (the provider's own id) on provider [provider]. */
    fun global(provider: Int, remote: Long): Long = (provider.toLong() shl SHIFT) or remote

    fun provider(id: Long): Int = (id ushr SHIFT).toInt()

    /** The provider's own id, to send to it. */
    fun remote(id: Long): Long = id and MASK

    /** Whether a provider's id fits (else the row is skipped: it would collide). */
    fun fits(remote: Long): Boolean = remote in 0..MASK

    /** Lowest and highest app-wide id of a provider. */
    fun first(provider: Int): Long = global(provider, 0)
    fun last(provider: Int): Long = global(provider, MASK)

    fun category(provider: Int, raw: String): String = if (provider == 0) raw else "p$provider:$raw"

    /** Provider of a category, from its id (no prefix: provider 0). */
    fun categoryProvider(categoryId: String): Int =
        if (categoryId.startsWith("p")) categoryId.substring(1).substringBefore(':', "").toIntOrNull() ?: 0 else 0

    /** GLOB pattern of a provider's category ids (providers 1 and up). */
    fun categoryGlob(provider: Int): String = "p$provider:*"
}
