package io.tv2026.android

import android.content.Context
import android.os.Environment
import android.util.Log
import io.tv2026.android.core.download.BlockDownloader
import io.tv2026.android.core.download.DownloadManager
import io.tv2026.android.core.download.NetworkMonitor
import io.tv2026.android.core.settings.AppSettings
import okhttp3.OkHttpClient
import java.io.File
import java.util.concurrent.TimeUnit
import io.tv2026.android.core.connection.ConnectionLocks
import io.tv2026.android.core.data.CatalogRepository
import io.tv2026.android.core.data.CatalogUpdater
import io.tv2026.android.core.data.CastRepository
import io.tv2026.android.core.data.GenreIndexer
import io.tv2026.android.core.data.HomeRepository
import io.tv2026.android.core.data.RoomProgressStore
import io.tv2026.android.core.data.episodeAfter
import io.tv2026.android.core.data.playRequest
import io.tv2026.android.core.security.TmdbKeyStore
import io.tv2026.android.core.net.TmdbClient
import io.tv2026.android.core.db.AppDatabase
import io.tv2026.android.core.security.ProviderStore
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch
import kotlinx.coroutines.flow.map

/**
 * Manual dependency container (kept deliberately small; can move to Hilt once
 * the module graph grows). One instance per process, owned by [Tv2026App].
 */
class AppContainer(context: Context) {
    /** Process-wide scope for work that must outlive a screen (e.g. final progress save). */
    val appScope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
    val database: AppDatabase = AppDatabase.build(context)
    val providerStore = ProviderStore(context)
    /** THE single-connection lock: shared by the player and (phase 4) the download engine. */
    /** One per provider: each limits its own connections. */
    val connectionLocks = ConnectionLocks()
    val catalog = CatalogRepository(database.catalogDao(), providerStore)
    /** "Ma liste": films and series put aside, first in Accueil. */
    val myList = io.tv2026.android.core.data.MyList(database.myListDao(), database.catalogDao())
    val titleChoices = io.tv2026.android.core.data.TitleChoices(database.titleChoiceDao())
    /** Direct: favourite channels and channels watched lately. */
    val liveChannels = io.tv2026.android.core.data.LiveChannels(database.liveDao())
    val progress = RoomProgressStore(
        database.progressDao(),
        nextEpisode = { req ->
            req.parentId?.let { id -> catalog.seriesInfoCached(id).let { info -> info.episodeAfter(req.id)?.let(info::playRequest) } }
        },
        onStarted = myList::started,
    )
    /** The player's resume points: replays kept per programme on this device, the rest as above. */
    val playbackProgress = context.getSharedPreferences("replay_resume", Context.MODE_PRIVATE).let { prefs ->
        io.tv2026.android.core.epg.ReplayAwareProgress(
            progress,
            get = { k -> prefs.getLong(k, -1).takeIf { it >= 0 } },
            put = { k, v -> prefs.edit().putLong(k, v).apply() },
            remove = { k -> prefs.edit().remove(k).apply() },
            keys = { prefs.all.keys },
        )
    }
    val tmdbKey = TmdbKeyStore(context)
    /**
     * Debuggable builds only: a local fake TMDB for emulator tests (shared pref "dev" →
     * "tmdbBase"). Release builds always use the real TMDB.
     */
    private val tmdbBase: String? =
        if (context.applicationInfo.flags and android.content.pm.ApplicationInfo.FLAG_DEBUGGABLE != 0)
            context.getSharedPreferences("dev", Context.MODE_PRIVATE).getString("tmdbBase", null)
        else null
    private val tmdbClient: (String) -> TmdbClient = { key -> tmdbBase?.let { TmdbClient(key, it) } ?: TmdbClient(key) }
    val home = HomeRepository(
        database.progressDao(), database.catalogDao(), database.trendingDao(), tmdbKey,
        context.getSharedPreferences("tmdb_cache", Context.MODE_PRIVATE), clientFactory = tmdbClient,
        providers = catalog.providers.map { list -> list.mapTo(HashSet()) { it.id } },
    )
    val settings = AppSettings(context)
    /** TMDB genres of the catalogue's titles: with a key, after each update and at start-up. */
    val genres = GenreIndexer(database.genreDao(), tmdbKey, appScope, clientFactory = tmdbClient)
    /** Actors of a title and the titles of an actor (TMDB). */
    val cast = CastRepository(database.castDao(), database.catalogDao(), tmdbKey, tmdbClient)
    /** New episodes of the series being followed: checked after each update. */
    val newEpisodes = io.tv2026.android.core.data.NewEpisodes(
        database.newEpisodesDao(), database.progressDao(), catalog::seriesInfo,
        lastPlayed = { ids -> titleChoices.of(io.tv2026.android.core.db.CatalogKind.SERIES, ids)?.let { it.copyId to it.updatedAt } },
        log = { Log.i("tv2026.episodes", it) },
    )
    init {
        // Unchanged series aren't asked again: only after an upgrade that reset them (see
        // MIGRATION_12_13) does this ask the provider, so new episodes are right at once.
        appScope.launch {
            // Once after the language rule changed (the copy watched last): what the old one
            // stored is checked again, even with nothing new at the provider.
            val meta = context.getSharedPreferences("new_episodes", Context.MODE_PRIVATE)
            // 3: also moves a card the old rule left on another language's copy.
            val recheck = meta.getInt("rule", 1) < 3
            // Only once every series answered: offline at this start, it is due again at the next.
            runCatching { newEpisodes.check(recheck) }.onSuccess { complete -> if (recheck && complete) meta.edit().putInt("rule", 3).apply() }
        }
    }
    /** Direct's programme guide (XMLTV), per provider. */
    val guideReader = io.tv2026.android.core.epg.GuideReader(database.guideDao(), channels = { p, ids -> catalog.channelsForGuide(p, ids) })
    /** Programme reminders; their alarms follow the table (local changes and synced ones). */
    val reminders = io.tv2026.android.core.reminder.Reminders(
        database.reminderDao(), io.tv2026.android.core.reminder.AndroidAlarms(context), now = { System.currentTimeMillis() / 1000 },
        fired = io.tv2026.android.core.reminder.PrefsStringSet(context.getSharedPreferences("reminders", android.content.Context.MODE_PRIVATE), "fired"),
    )
    /** A reminder due while the app is on a TV screen: shown as a banner (see ReminderReceiver). */
    val reminderAlert = kotlinx.coroutines.flow.MutableStateFlow<io.tv2026.android.core.reminder.ReminderEntity?>(null)
    /** One of the app's screens is visible (kept by Tv2026App). */
    @Volatile var onScreen = false
    init {
        appScope.launch { reminders.all.collect { runCatching { reminders.reconcile() } } }
    }
    val guide = io.tv2026.android.core.epg.GuideRefresher(
        importer = io.tv2026.android.core.epg.GuideImporter(database.guideDao()),
        prefs = context.getSharedPreferences("guide_meta", Context.MODE_PRIVATE),
        providers = { catalog.providers.value.map { it.id } },
        channels = catalog::guideChannels,
        source = catalog::openGuide,
        log = { Log.i("tv2026.guide", it) },
        // A guide can weigh 100 MB or more: on Wi-Fi only, unless the user allowed mobile data.
        allowed = { network.downloadsAllowed.value },
        ifKept = catalog::writeIfKept,
    )
    val updater = CatalogUpdater(
        catalog, context.getSharedPreferences("catalog_meta", Context.MODE_PRIVATE), appScope,
        afterUpdate = {
            // Due ones only (over 20 h old): updates run twice a day, a guide can weigh 100 MB.
            appScope.launch { runCatching { guide.refresh(force = false) } }
            cast.clearCaches()
            appScope.launch { runCatching { myList.refreshGroups() } }
            genres.start()
            // Also the series the provider reports unchanged: some add an episode without saying so.
            appScope.launch { runCatching { newEpisodes.check(afterUpdate = true) } }
        },
    )
    /** The app's own updates, from the published versions (Réglages › Mises à jour). */
    val appUpdater = io.tv2026.android.core.update.androidAppUpdater(context.applicationContext, appScope)
    val network = NetworkMonitor(context, settings.wifiOnly, appScope)
    /** The household's devices kept in step (Réglages › Appareils de la maison). */
    val sync = io.tv2026.android.core.sync.SyncManager(
        context, appScope, database, io.tv2026.android.core.sync.SyncPrefs(context),
        catalog, providerStore, settings, tmdbKey, updater = { updater }, myList = { myList }, titleChoices = { titleChoices },
        localNetwork = network.local,
    )

    /** Downloads land in app-specific storage (no permission; removed with the app). */
    val downloadRoot: File =
        context.getExternalFilesDir(Environment.DIRECTORY_MOVIES) ?: File(context.filesDir, "downloads")

    val downloads = DownloadManager(
        dao = database.downloadDao(),
        locks = connectionLocks,
        downloader = BlockDownloader(downloadHttp()),
        urlFor = catalog::downloadUrl,
        root = { downloadRoot },
        networkAllowed = network.downloadsAllowed,
        scope = appScope,
        log = { Log.i("tv2026.dl", it) },
    )

    init {
        // A provider removed (here, or on another device of the household): its unfinished
        // downloads, genre lookups of titles gone, and the matches kept in memory go too.
        appScope.launch {
            // Not by the readable list: a password that can't be opened just now is no removal.
            var known = catalog.registered.value
            catalog.registered.collect { now ->
                val gone = known - now
                known = now
                if (gone.isEmpty()) return@collect
                for (p in gone) runCatching { downloads.dropProvider(p) }
                cast.clearCaches()
                runCatching { database.genreDao().prune() }
            }
        }
        appScope.launch { tmdbKey.changes.collect { cast.clearCaches() } }
    }

    private fun downloadHttp(): OkHttpClient =
        OkHttpClient.Builder()
            .connectTimeout(20, TimeUnit.SECONDS)
            .readTimeout(60, TimeUnit.SECONDS)
            .retryOnConnectionFailure(false) // one request in flight, never a silent second one
            .build()
}
