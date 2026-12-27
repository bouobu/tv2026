package io.tv2026.android.ui.search

import androidx.paging.LoadState
import androidx.paging.Pager
import androidx.paging.PagingConfig
import androidx.paging.PagingData
import androidx.paging.PagingDataEvent
import androidx.paging.PagingDataPresenter
import androidx.paging.PagingSource
import androidx.paging.PagingState
import androidx.paging.cachedIn
import io.tv2026.android.ui.common.SEARCH_DEBOUNCE_MS
import io.tv2026.android.ui.common.SEARCH_SETTLED_MS
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.FlowPreview
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.flow.debounce
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.flatMapLatest
import kotlinx.coroutines.flow.flowOf
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import org.junit.Assert.assertTrue
import org.junit.Test

/** Why "Aucun résultat" waits for SEARCH_SETTLED_MS: what Paging says just after the text changes. */
class SearchSettledTest {
    private class Titles(private val q: String) : PagingSource<Int, String>() {
        override fun getRefreshKey(state: PagingState<Int, String>): Int? = null
        override suspend fun load(params: LoadParams<Int>): LoadResult<Int, String> {
            if (q == "dune") delay(1_500) // a slow box
            return LoadResult.Page(if (q == "dune") listOf(q) else emptyList(), null, null)
        }
    }

    @OptIn(ExperimentalCoroutinesApi::class, FlowPreview::class)
    private fun afterSearching(before: String) = runBlocking {
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
        try {
            val query = MutableStateFlow("zzz")
            val data = query.debounce(SEARCH_DEBOUNCE_MS)
                .flatMapLatest { q -> if (q.isEmpty()) flowOf(PagingData.empty()) else Pager(PagingConfig(60)) { Titles(q) }.flow }
                .cachedIn(scope)
            val list = object : PagingDataPresenter<String>(Dispatchers.Default) {
                override suspend fun presentPagingDataEvent(event: PagingDataEvent<String>) = Unit
            }
            fun saysEmpty() = list.size == 0 && list.loadStateFlow.value?.refresh is LoadState.NotLoading
            scope.launch { data.collectLatest { list.collectFrom(it) } }
            withTimeout(5_000) { list.loadStateFlow.first { it?.refresh is LoadState.NotLoading } }
            query.value = before
            delay(SEARCH_SETTLED_MS)

            query.value = "dune"
            assertTrue("the previous answer is still there", saysEmpty())
            delay(SEARCH_SETTLED_MS)
            assertTrue("now about the new text", list.loadStateFlow.value?.refresh is LoadState.Loading)
            withTimeout(5_000) { list.loadStateFlow.first { it?.refresh is LoadState.NotLoading } }
            assertTrue(list.size == 1)
        } finally {
            scope.cancel()
        }
    }

    @Test fun `after a search without result`() = afterSearching("zzz")
    @Test fun `after the field was cleared`() = afterSearching("")
}
