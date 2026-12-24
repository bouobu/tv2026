package io.tv2026.android.core.player

import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.launch

/** The channels of the list a channel was opened from, in its order, end joined to start. */
class ChannelRing(private val ids: List<Long>) {
    /** The channel [delta] (+1/-1) away from [current]; null when there is no other channel. */
    fun step(current: Long, delta: Int): Long? {
        if (ids.isEmpty() || (ids.size == 1 && ids[0] == current)) return null
        val i = ids.indexOf(current)
        if (i < 0) return if (delta >= 0) ids.first() else ids.last()
        return ids[Math.floorMod(i + delta, ids.size)]
    }
}

/**
 * Channel up/down in the live player. [target] follows each press at once (the banner shows
 * it); the channel only opens once the presses stop for [settleMs], so zapping through five
 * channels opens one stream, not five (each opening takes a provider connection).
 */
class Zapper(private val scope: CoroutineScope, private val open: (Long) -> Unit, private val settleMs: Long = 300) {
    private val _target = MutableStateFlow<Long?>(null)
    val target: StateFlow<Long?> = _target
    private val _hasPrevious = MutableStateFlow(false)
    val hasPrevious: StateFlow<Boolean> = _hasPrevious
    private var ring = ChannelRing(emptyList())
    private var opened: Long? = null
    private var before: Long? = null
    private var pending: Job? = null

    /** [current] was opened from outside (a list, a reminder): zapping starts afresh around it. */
    fun start(ring: ChannelRing, current: Long) {
        stop()
        this.ring = ring
        opened = current
        _target.value = current
    }

    /**
     * Something else is opening (another channel, a film sent from the phone): a zap still
     * waiting must not open over it, and the previous channel belonged to what is left.
     */
    fun stop() {
        pending?.cancel()
        pending = null
        ring = ChannelRing(emptyList())
        opened = null
        before = null
        _hasPrevious.value = false
        _target.value = null
    }

    fun step(delta: Int) {
        val from = _target.value ?: return
        go(ring.step(from, delta) ?: return)
    }

    /** "Chaîne précédente": the channel watched before this one. */
    fun previous() {
        go(before ?: return)
    }

    private fun go(id: Long) {
        _target.value = id
        pending?.cancel()
        pending = scope.launch {
            delay(settleMs)
            if (id == opened) return@launch
            before = opened
            opened = id
            _hasPrevious.value = before != null
            open(id)
        }
    }
}

/** Back in the live player with the controls hidden (the plan: once = banner off, again = exit). */
enum class LiveBack {
    HIDE_BANNER, LEAVE;

    companion object {
        fun of(bannerShown: Boolean): LiveBack = if (bannerShown) HIDE_BANNER else LEAVE
    }
}
