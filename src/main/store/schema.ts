/**
 * SQLite schema + migrations. SOURCE OF TRUTH for the local store.
 *
 * Migrations are an ordered array; `user_version` PRAGMA tracks the applied
 * version. Add new migrations by appending — never edit an applied one.
 *
 * Tables:
 *  - settings          key/value app settings (non-secret only)
 *  - vod_categories    cached VOD categories
 *  - vod_streams       cached movie list rows (lightweight, ~26k rows)
 *  - vod_info_cache    cached get_vod_info detail blobs (JSON) per stream
 *  - download_queue    active/pending/paused/failed downloads (persistent)
 *  - download_history  completed/canceled downloads (audit + "downloaded?" flag)
 *  - vod_file_check    real movie file size from a 1-byte request (quality check)
 *  - epg_programmes    full programme guide (xmltv.php) + epg_fts full-text index
 *  - lang_* columns    audio language / French subtitles (tags + probe, v14)
 *
 * NOTE: Xtream credentials are NEVER stored here — they live encrypted via
 * Electron safeStorage (see src/main/secrets).
 */

export interface Migration {
  version: number
  description: string
  /** SQL executed in a single transaction. */
  up: string
}

export const MIGRATIONS: readonly Migration[] = [
  {
    version: 1,
    description: 'initial schema',
    up: /* sql */ `
      CREATE TABLE IF NOT EXISTS settings (
        key   TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS vod_categories (
        category_id   TEXT PRIMARY KEY,
        category_name TEXT NOT NULL,
        parent_id     INTEGER NOT NULL DEFAULT 0,
        updated_at    INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS vod_streams (
        stream_id            INTEGER PRIMARY KEY,
        name                 TEXT NOT NULL,
        stream_icon          TEXT,
        rating               REAL,
        container_extension  TEXT NOT NULL DEFAULT 'mkv',
        category_id          TEXT,
        year                 INTEGER,
        added_at             INTEGER,
        updated_at           INTEGER NOT NULL,
        FOREIGN KEY (category_id) REFERENCES vod_categories(category_id) ON DELETE SET NULL
      );
      CREATE INDEX IF NOT EXISTS idx_vod_streams_category ON vod_streams(category_id);
      CREATE INDEX IF NOT EXISTS idx_vod_streams_name     ON vod_streams(name COLLATE NOCASE);
      CREATE INDEX IF NOT EXISTS idx_vod_streams_added     ON vod_streams(added_at);

      CREATE TABLE IF NOT EXISTS vod_info_cache (
        stream_id  INTEGER PRIMARY KEY,
        info_json  TEXT NOT NULL,
        fetched_at INTEGER NOT NULL,
        FOREIGN KEY (stream_id) REFERENCES vod_streams(stream_id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS download_queue (
        id                   INTEGER PRIMARY KEY AUTOINCREMENT,
        stream_id            INTEGER NOT NULL,
        name                 TEXT NOT NULL,
        file_name            TEXT NOT NULL,
        dest_path            TEXT NOT NULL,
        container_extension  TEXT NOT NULL,
        status               TEXT NOT NULL DEFAULT 'queued',
        total_bytes          INTEGER,
        received_bytes       INTEGER NOT NULL DEFAULT 0,
        queue_position       INTEGER NOT NULL DEFAULT 0,
        error                TEXT,
        created_at           INTEGER NOT NULL,
        updated_at           INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_dlq_status   ON download_queue(status);
      CREATE INDEX IF NOT EXISTS idx_dlq_position ON download_queue(queue_position);

      CREATE TABLE IF NOT EXISTS download_history (
        id           INTEGER PRIMARY KEY AUTOINCREMENT,
        stream_id    INTEGER NOT NULL,
        name         TEXT NOT NULL,
        file_name    TEXT NOT NULL,
        dest_path    TEXT NOT NULL,
        total_bytes  INTEGER,
        status       TEXT NOT NULL,
        completed_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_dlh_stream ON download_history(stream_id);
    `
  },
  {
    version: 2,
    description: 'series cache + download kind (movie/series episode)',
    up: /* sql */ `
      CREATE TABLE IF NOT EXISTS series_categories (
        category_id   TEXT PRIMARY KEY,
        category_name TEXT NOT NULL,
        parent_id     INTEGER NOT NULL DEFAULT 0,
        updated_at    INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS series (
        series_id     INTEGER PRIMARY KEY,
        name          TEXT NOT NULL,
        cover         TEXT,
        rating        REAL,
        category_id   TEXT,
        year          INTEGER,
        last_modified INTEGER,
        plot          TEXT,
        genre         TEXT,
        updated_at    INTEGER NOT NULL,
        FOREIGN KEY (category_id) REFERENCES series_categories(category_id) ON DELETE SET NULL
      );
      CREATE INDEX IF NOT EXISTS idx_series_category ON series(category_id);
      CREATE INDEX IF NOT EXISTS idx_series_name     ON series(name COLLATE NOCASE);
      CREATE INDEX IF NOT EXISTS idx_series_modified  ON series(last_modified);

      CREATE TABLE IF NOT EXISTS series_info_cache (
        series_id  INTEGER PRIMARY KEY,
        info_json  TEXT NOT NULL,
        fetched_at INTEGER NOT NULL,
        FOREIGN KEY (series_id) REFERENCES series(series_id) ON DELETE CASCADE
      );

      -- Distinguish movie downloads from series episodes (different stream URL).
      ALTER TABLE download_queue   ADD COLUMN kind TEXT NOT NULL DEFAULT 'movie';
      ALTER TABLE download_history ADD COLUMN kind TEXT NOT NULL DEFAULT 'movie';
    `
  },
  {
    version: 3,
    description: 'live TV cache (channels + categories)',
    up: /* sql */ `
      CREATE TABLE IF NOT EXISTS live_categories (
        category_id   TEXT PRIMARY KEY,
        category_name TEXT NOT NULL,
        parent_id     INTEGER NOT NULL DEFAULT 0,
        updated_at    INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS live_streams (
        stream_id      INTEGER PRIMARY KEY,
        name           TEXT NOT NULL,
        icon           TEXT,
        number         INTEGER,
        epg_channel_id TEXT,
        category_id    TEXT,
        has_archive    INTEGER NOT NULL DEFAULT 0,
        updated_at     INTEGER NOT NULL,
        FOREIGN KEY (category_id) REFERENCES live_categories(category_id) ON DELETE SET NULL
      );
      CREATE INDEX IF NOT EXISTS idx_live_category ON live_streams(category_id);
      CREATE INDEX IF NOT EXISTS idx_live_name     ON live_streams(name COLLATE NOCASE);
      CREATE INDEX IF NOT EXISTS idx_live_number    ON live_streams(number);
    `
  },
  {
    version: 4,
    description: 'favorites (movies / series / live) with snapshot for offline display',
    up: /* sql */ `
      CREATE TABLE IF NOT EXISTS favorites (
        kind                TEXT NOT NULL,            -- 'movie' | 'series' | 'live'
        item_id             INTEGER NOT NULL,         -- stream_id (movie/live) or series_id
        name                TEXT NOT NULL,            -- snapshot (survives a catalog purge)
        image               TEXT,                     -- poster / cover / channel logo snapshot
        container_extension TEXT,                     -- snapshot (movie/live; for play/download)
        category_id         TEXT,                     -- snapshot
        added_at            INTEGER NOT NULL,
        PRIMARY KEY (kind, item_id)
      );
      CREATE INDEX IF NOT EXISTS idx_fav_kind ON favorites(kind, added_at);
    `
  },
  {
    version: 5,
    description: 'programme reminders & scheduled recordings (live TV)',
    up: /* sql */ `
      CREATE TABLE IF NOT EXISTS programme_reminders (
        id            INTEGER PRIMARY KEY AUTOINCREMENT,
        stream_id     INTEGER NOT NULL,          -- live channel stream id
        channel_name  TEXT NOT NULL,             -- snapshot for display
        channel_icon  TEXT,                      -- snapshot logo url
        epg_id        TEXT,                       -- provider id if present (unstable)
        title         TEXT NOT NULL,             -- programme title snapshot
        description   TEXT,                       -- programme description snapshot
        start_secs    INTEGER NOT NULL,          -- programme start (epoch seconds)
        end_secs      INTEGER NOT NULL,          -- programme end (epoch seconds)
        lead_secs     INTEGER NOT NULL,          -- notify this many seconds BEFORE start
        mode          TEXT NOT NULL,             -- 'notify' | 'record' | 'notify_record'
        status        TEXT NOT NULL DEFAULT 'scheduled',
        file_path     TEXT,                       -- recording file once it exists
        created_at    INTEGER NOT NULL,
        updated_at    INTEGER NOT NULL
      );
      -- Natural-key dedupe: one reminder per (channel, start, title).
      CREATE UNIQUE INDEX IF NOT EXISTS idx_reminders_natural
        ON programme_reminders(stream_id, start_secs, title);
      CREATE INDEX IF NOT EXISTS idx_reminders_status ON programme_reminders(status);
      CREATE INDEX IF NOT EXISTS idx_reminders_start  ON programme_reminders(start_secs);
    `
  },
  {
    version: 6,
    description: 'movie file checks (real size) + drop movie details cached with a wrong runtime',
    up: /* sql */ `
      CREATE TABLE IF NOT EXISTS vod_file_check (
        stream_id     INTEGER PRIMARY KEY,
        size_bytes    INTEGER NOT NULL,   -- from Content-Range of a 1-byte request
        duration_secs INTEGER,            -- runtime at check time (for the verdict)
        checked_at    INTEGER NOT NULL    -- epoch ms
      );
      -- Runtimes were read from duration_secs, which this provider fills with
      -- MINUTES; the parser now prefers "HH:MM:SS". The cache is refetched on demand.
      DELETE FROM vod_info_cache;
    `
  },
  {
    version: 7,
    description: 'full programme guide (xmltv.php) for searching inside live guides',
    up: /* sql */ `
      CREATE TABLE IF NOT EXISTS epg_programmes (
        id              INTEGER PRIMARY KEY,
        epg_channel_id  TEXT NOT NULL,    -- matches live_streams.epg_channel_id
        start_secs      INTEGER NOT NULL,
        end_secs        INTEGER NOT NULL,
        title           TEXT NOT NULL,
        description     TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_epg_channel ON epg_programmes(epg_channel_id);
      CREATE INDEX IF NOT EXISTS idx_epg_end     ON epg_programmes(end_secs);
      -- Full-text index on title + description; accents/case-insensitive.
      CREATE VIRTUAL TABLE IF NOT EXISTS epg_fts USING fts5(
        title, description,
        content='epg_programmes', content_rowid='id',
        tokenize='unicode61 remove_diacritics 2'
      );
      CREATE TABLE IF NOT EXISTS epg_meta (
        key   TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );
    `
  },
  {
    version: 8,
    description: 'movie file analysis: real resolution + codec (read by mpv)',
    up: /* sql */ `
      ALTER TABLE vod_file_check ADD COLUMN width INTEGER;
      ALTER TABLE vod_file_check ADD COLUMN height INTEGER;
      ALTER TABLE vod_file_check ADD COLUMN video_codec TEXT;
    `
  },
  {
    version: 9,
    description: 'watch progress: resume position / watched flag, recent live channels',
    up: /* sql */ `
      CREATE TABLE IF NOT EXISTS watch_progress (
        kind                TEXT NOT NULL,     -- 'movie' | 'series' (one episode) | 'live'
        item_id             INTEGER NOT NULL,  -- movie stream id / episode id / channel id
        position_secs       REAL NOT NULL DEFAULT 0,
        duration_secs       REAL,
        watched             INTEGER NOT NULL DEFAULT 0,
        updated_at          INTEGER NOT NULL,  -- epoch ms
        name                TEXT NOT NULL,     -- snapshot, like favorites
        image               TEXT,
        container_extension TEXT,
        series_id           INTEGER,           -- for an episode
        PRIMARY KEY (kind, item_id)
      );
      CREATE INDEX IF NOT EXISTS idx_watch_progress_updated ON watch_progress(updated_at);
    `
  },
  {
    version: 10,
    description:
      'Bibliothèque: files on disk (library_items) + poster/series kept with a queued download',
    up: /* sql */ `
      CREATE TABLE IF NOT EXISTS library_items (
        id                  INTEGER PRIMARY KEY AUTOINCREMENT,
        kind                TEXT NOT NULL,     -- 'movie' | 'episode' | 'recording' | 'file'
        source              TEXT NOT NULL,     -- 'download' | 'recording' | 'scan' | 'torrent'
        stream_id           INTEGER,           -- movie stream id / episode id
        series_id           INTEGER,
        series_name         TEXT,
        season              INTEGER,
        episode             INTEGER,
        title               TEXT NOT NULL,     -- raw name (shown through displayName)
        image               TEXT,
        file_path           TEXT NOT NULL UNIQUE,
        size_bytes          INTEGER,
        container_extension TEXT,
        added_at            INTEGER NOT NULL   -- epoch ms
      );
      CREATE INDEX IF NOT EXISTS idx_library_added ON library_items(added_at);
      CREATE TABLE IF NOT EXISTS library_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      ALTER TABLE download_queue ADD COLUMN image TEXT;
      ALTER TABLE download_queue ADD COLUMN series_id INTEGER;
      ALTER TABLE download_queue ADD COLUMN series_name TEXT;
      ALTER TABLE download_queue ADD COLUMN season INTEGER;
      ALTER TABLE download_queue ADD COLUMN episode_num INTEGER;
    `
  },
  {
    version: 11,
    description: 'M3U source stream URLs (encrypted at rest) and playlist metadata',
    up: /* sql */ `
      CREATE TABLE IF NOT EXISTS m3u_stream_urls (
        kind    TEXT NOT NULL,     -- 'live' | 'movie' | 'series' (episodeId)
        item_id INTEGER NOT NULL,
        url     TEXT NOT NULL,     -- AES-256-GCM encrypted when safeStorage is available
        PRIMARY KEY (kind, item_id)
      );
      CREATE TABLE IF NOT EXISTS m3u_meta (
        key   TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );
    `
  },
  {
    version: 12,
    description: 'M3U per-stream HTTP headers (#EXTVLCOPT:http-user-agent / http-referrer)',
    up: /* sql */ `
      ALTER TABLE m3u_stream_urls ADD COLUMN user_agent TEXT;
      ALTER TABLE m3u_stream_urls ADD COLUMN referrer   TEXT;
    `
  },
  {
    version: 13,
    description: 'Multi-IPTV connections (1 Master + 0..N Children): composite source_id keys',
    up: /* sql */ `
      -- 1. VOD tables
      CREATE TABLE vod_categories_v13 (
        source_id     TEXT NOT NULL DEFAULT 'default',
        category_id   TEXT NOT NULL,
        category_name TEXT NOT NULL,
        parent_id     INTEGER NOT NULL DEFAULT 0,
        updated_at    INTEGER NOT NULL,
        PRIMARY KEY (source_id, category_id)
      );
      INSERT INTO vod_categories_v13 (source_id, category_id, category_name, parent_id, updated_at)
        SELECT 'default', category_id, category_name, parent_id, updated_at FROM vod_categories;

      CREATE TABLE vod_streams_v13 (
        source_id            TEXT NOT NULL DEFAULT 'default',
        stream_id            INTEGER NOT NULL,
        name                 TEXT NOT NULL,
        stream_icon          TEXT,
        rating               REAL,
        container_extension  TEXT NOT NULL DEFAULT 'mkv',
        category_id          TEXT,
        year                 INTEGER,
        added_at             INTEGER,
        updated_at           INTEGER NOT NULL,
        PRIMARY KEY (source_id, stream_id),
        FOREIGN KEY (source_id, category_id) REFERENCES vod_categories(source_id, category_id) ON DELETE SET NULL
      );
      INSERT INTO vod_streams_v13 (source_id, stream_id, name, stream_icon, rating, container_extension, category_id, year, added_at, updated_at)
        SELECT 'default', stream_id, name, stream_icon, rating, container_extension, category_id, year, added_at, updated_at FROM vod_streams;

      CREATE TABLE vod_info_cache_v13 (
        source_id  TEXT NOT NULL DEFAULT 'default',
        stream_id  INTEGER NOT NULL,
        info_json  TEXT NOT NULL,
        fetched_at INTEGER NOT NULL,
        PRIMARY KEY (source_id, stream_id),
        FOREIGN KEY (source_id, stream_id) REFERENCES vod_streams(source_id, stream_id) ON DELETE CASCADE
      );
      INSERT INTO vod_info_cache_v13 (source_id, stream_id, info_json, fetched_at)
        SELECT 'default', stream_id, info_json, fetched_at FROM vod_info_cache;

      CREATE TABLE vod_file_check_v13 (
        source_id     TEXT NOT NULL DEFAULT 'default',
        stream_id     INTEGER NOT NULL,
        size_bytes    INTEGER NOT NULL,
        duration_secs INTEGER,
        checked_at    INTEGER NOT NULL,
        width         INTEGER,
        height        INTEGER,
        video_codec   TEXT,
        PRIMARY KEY (source_id, stream_id)
      );
      INSERT INTO vod_file_check_v13 (source_id, stream_id, size_bytes, duration_secs, checked_at, width, height, video_codec)
        SELECT 'default', stream_id, size_bytes, duration_secs, checked_at, width, height, video_codec FROM vod_file_check;

      DROP TABLE vod_info_cache;
      DROP TABLE vod_streams;
      DROP TABLE vod_categories;
      DROP TABLE vod_file_check;
      ALTER TABLE vod_categories_v13 RENAME TO vod_categories;
      ALTER TABLE vod_streams_v13 RENAME TO vod_streams;
      ALTER TABLE vod_info_cache_v13 RENAME TO vod_info_cache;
      ALTER TABLE vod_file_check_v13 RENAME TO vod_file_check;
      CREATE INDEX IF NOT EXISTS idx_vod_streams_category ON vod_streams(source_id, category_id);
      CREATE INDEX IF NOT EXISTS idx_vod_streams_name     ON vod_streams(source_id, name COLLATE NOCASE);
      CREATE INDEX IF NOT EXISTS idx_vod_streams_added    ON vod_streams(source_id, added_at);

      -- 2. Series tables
      CREATE TABLE series_categories_v13 (
        source_id     TEXT NOT NULL DEFAULT 'default',
        category_id   TEXT NOT NULL,
        category_name TEXT NOT NULL,
        parent_id     INTEGER NOT NULL DEFAULT 0,
        updated_at    INTEGER NOT NULL,
        PRIMARY KEY (source_id, category_id)
      );
      INSERT INTO series_categories_v13 (source_id, category_id, category_name, parent_id, updated_at)
        SELECT 'default', category_id, category_name, parent_id, updated_at FROM series_categories;

      CREATE TABLE series_v13 (
        source_id     TEXT NOT NULL DEFAULT 'default',
        series_id     INTEGER NOT NULL,
        name          TEXT NOT NULL,
        cover         TEXT,
        rating        REAL,
        category_id   TEXT,
        year          INTEGER,
        last_modified INTEGER,
        plot          TEXT,
        genre         TEXT,
        updated_at    INTEGER NOT NULL,
        PRIMARY KEY (source_id, series_id),
        FOREIGN KEY (source_id, category_id) REFERENCES series_categories(source_id, category_id) ON DELETE SET NULL
      );
      INSERT INTO series_v13 (source_id, series_id, name, cover, rating, category_id, year, last_modified, plot, genre, updated_at)
        SELECT 'default', series_id, name, cover, rating, category_id, year, last_modified, plot, genre, updated_at FROM series;

      CREATE TABLE series_info_cache_v13 (
        source_id  TEXT NOT NULL DEFAULT 'default',
        series_id  INTEGER NOT NULL,
        info_json  TEXT NOT NULL,
        fetched_at INTEGER NOT NULL,
        PRIMARY KEY (source_id, series_id),
        FOREIGN KEY (source_id, series_id) REFERENCES series(source_id, series_id) ON DELETE CASCADE
      );
      INSERT INTO series_info_cache_v13 (source_id, series_id, info_json, fetched_at)
        SELECT 'default', series_id, info_json, fetched_at FROM series_info_cache;

      DROP TABLE series_info_cache;
      DROP TABLE series;
      DROP TABLE series_categories;
      ALTER TABLE series_categories_v13 RENAME TO series_categories;
      ALTER TABLE series_v13 RENAME TO series;
      ALTER TABLE series_info_cache_v13 RENAME TO series_info_cache;
      CREATE INDEX IF NOT EXISTS idx_series_category ON series(source_id, category_id);
      CREATE INDEX IF NOT EXISTS idx_series_name     ON series(source_id, name COLLATE NOCASE);
      CREATE INDEX IF NOT EXISTS idx_series_modified ON series(source_id, last_modified);

      -- 3. Live tables
      CREATE TABLE live_categories_v13 (
        source_id     TEXT NOT NULL DEFAULT 'default',
        category_id   TEXT NOT NULL,
        category_name TEXT NOT NULL,
        parent_id     INTEGER NOT NULL DEFAULT 0,
        updated_at    INTEGER NOT NULL,
        PRIMARY KEY (source_id, category_id)
      );
      INSERT INTO live_categories_v13 (source_id, category_id, category_name, parent_id, updated_at)
        SELECT 'default', category_id, category_name, parent_id, updated_at FROM live_categories;

      CREATE TABLE live_streams_v13 (
        source_id      TEXT NOT NULL DEFAULT 'default',
        stream_id      INTEGER NOT NULL,
        name           TEXT NOT NULL,
        icon           TEXT,
        number         INTEGER,
        epg_channel_id TEXT,
        category_id    TEXT,
        has_archive    INTEGER NOT NULL DEFAULT 0,
        updated_at     INTEGER NOT NULL,
        PRIMARY KEY (source_id, stream_id),
        FOREIGN KEY (source_id, category_id) REFERENCES live_categories(source_id, category_id) ON DELETE SET NULL
      );
      INSERT INTO live_streams_v13 (source_id, stream_id, name, icon, number, epg_channel_id, category_id, has_archive, updated_at)
        SELECT 'default', stream_id, name, icon, number, epg_channel_id, category_id, has_archive, updated_at FROM live_streams;

      DROP TABLE live_streams;
      DROP TABLE live_categories;
      ALTER TABLE live_categories_v13 RENAME TO live_categories;
      ALTER TABLE live_streams_v13 RENAME TO live_streams;
      CREATE INDEX IF NOT EXISTS idx_live_category ON live_streams(source_id, category_id);
      CREATE INDEX IF NOT EXISTS idx_live_name     ON live_streams(source_id, name COLLATE NOCASE);
      CREATE INDEX IF NOT EXISTS idx_live_number   ON live_streams(source_id, number);

      -- 4. Favorites & Watch Progress
      CREATE TABLE favorites_v13 (
        source_id           TEXT NOT NULL DEFAULT 'default',
        kind                TEXT NOT NULL,
        item_id             INTEGER NOT NULL,
        name                TEXT NOT NULL,
        image               TEXT,
        container_extension TEXT,
        category_id         TEXT,
        added_at            INTEGER NOT NULL,
        PRIMARY KEY (source_id, kind, item_id)
      );
      INSERT INTO favorites_v13 (source_id, kind, item_id, name, image, container_extension, category_id, added_at)
        SELECT 'default', kind, item_id, name, image, container_extension, category_id, added_at FROM favorites;
      DROP TABLE favorites;
      ALTER TABLE favorites_v13 RENAME TO favorites;
      CREATE INDEX IF NOT EXISTS idx_fav_kind ON favorites(kind, added_at);

      CREATE TABLE watch_progress_v13 (
        source_id           TEXT NOT NULL DEFAULT 'default',
        kind                TEXT NOT NULL,
        item_id             INTEGER NOT NULL,
        position_secs       REAL NOT NULL DEFAULT 0,
        duration_secs       REAL,
        watched             INTEGER NOT NULL DEFAULT 0,
        updated_at          INTEGER NOT NULL,
        name                TEXT NOT NULL,
        image               TEXT,
        container_extension TEXT,
        series_id           INTEGER,
        PRIMARY KEY (source_id, kind, item_id)
      );
      INSERT INTO watch_progress_v13 (source_id, kind, item_id, position_secs, duration_secs, watched, updated_at, name, image, container_extension, series_id)
        SELECT 'default', kind, item_id, position_secs, duration_secs, watched, updated_at, name, image, container_extension, series_id FROM watch_progress;
      DROP TABLE watch_progress;
      ALTER TABLE watch_progress_v13 RENAME TO watch_progress;
      CREATE INDEX IF NOT EXISTS idx_watch_progress_updated ON watch_progress(updated_at);

      -- 5. M3U URLs & metadata
      CREATE TABLE m3u_stream_urls_v13 (
        source_id  TEXT NOT NULL DEFAULT 'default',
        kind       TEXT NOT NULL,
        item_id    INTEGER NOT NULL,
        url        TEXT NOT NULL,
        user_agent TEXT,
        referrer   TEXT,
        PRIMARY KEY (source_id, kind, item_id)
      );
      INSERT INTO m3u_stream_urls_v13 (source_id, kind, item_id, url, user_agent, referrer)
        SELECT 'default', kind, item_id, url, user_agent, referrer FROM m3u_stream_urls;
      DROP TABLE m3u_stream_urls;
      ALTER TABLE m3u_stream_urls_v13 RENAME TO m3u_stream_urls;

      CREATE TABLE m3u_meta_v13 (
        source_id TEXT NOT NULL DEFAULT 'default',
        key       TEXT NOT NULL,
        value     TEXT NOT NULL,
        PRIMARY KEY (source_id, key)
      );
      INSERT INTO m3u_meta_v13 (source_id, key, value)
        SELECT 'default', key, value FROM m3u_meta;
      DROP TABLE m3u_meta;
      ALTER TABLE m3u_meta_v13 RENAME TO m3u_meta;

      -- 6. EPG, Downloads, Reminders, Library
      ALTER TABLE epg_programmes ADD COLUMN source_id TEXT NOT NULL DEFAULT 'default';
      CREATE INDEX IF NOT EXISTS idx_epg_source_channel ON epg_programmes(source_id, epg_channel_id);

      CREATE TABLE epg_meta_v13 (
        source_id TEXT NOT NULL DEFAULT 'default',
        key       TEXT NOT NULL,
        value     TEXT NOT NULL,
        PRIMARY KEY (source_id, key)
      );
      INSERT INTO epg_meta_v13 (source_id, key, value)
        SELECT 'default', key, value FROM epg_meta;
      DROP TABLE epg_meta;
      ALTER TABLE epg_meta_v13 RENAME TO epg_meta;

      ALTER TABLE download_queue    ADD COLUMN source_id TEXT NOT NULL DEFAULT 'default';
      ALTER TABLE download_history  ADD COLUMN source_id TEXT NOT NULL DEFAULT 'default';
      ALTER TABLE programme_reminders ADD COLUMN source_id TEXT NOT NULL DEFAULT 'default';
      ALTER TABLE library_items     ADD COLUMN source_id TEXT NOT NULL DEFAULT 'default';
    `
  },
  {
    version: 14,
    description: 'recommendations: titles the user marked « Pas intéressé »',
    up: /* sql */ `
      CREATE TABLE IF NOT EXISTS reco_dismissed (
        source_id    TEXT NOT NULL DEFAULT 'default',
        kind         TEXT NOT NULL,      -- 'movie' | 'series'
        item_id      INTEGER NOT NULL,   -- stream_id / series_id
        dismissed_at INTEGER NOT NULL,   -- epoch ms
        PRIMARY KEY (source_id, kind, item_id)
      );
      -- Recommendation pools: best rated / latest first within a source+category.
      CREATE INDEX IF NOT EXISTS idx_vod_streams_reco
        ON vod_streams(source_id, category_id, rating DESC, added_at DESC);
      CREATE INDEX IF NOT EXISTS idx_series_reco
        ON series(source_id, category_id, rating DESC, last_modified DESC);
    `
  },
  {
    version: 15,
    description:
      'audio language / French subtitles: provider tags per movie & series, tracks read by « Analyser »',
    up: /* sql */ `
      -- Level 1: tags parsed from the name + category (see @shared/languages).
      -- lang_v = version of the tag rules that filled the row; 0 = not parsed
      -- yet, filled by backfillLanguageTags() right after the migrations.
      ALTER TABLE vod_streams ADD COLUMN lang_audio TEXT;              -- 'fr' | 'vo' | 'multi' | NULL
      ALTER TABLE vod_streams ADD COLUMN lang_subfr INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE vod_streams ADD COLUMN lang_v     INTEGER NOT NULL DEFAULT 0;
      -- 1 = lang_audio / lang_subfr come from the file's tracks (« Analyser »):
      -- kept by re-imports and the tag backfill, and read by the indexed filter.
      ALTER TABLE vod_streams ADD COLUMN lang_probed INTEGER NOT NULL DEFAULT 0;
      CREATE INDEX IF NOT EXISTS idx_vod_streams_lang ON vod_streams(source_id, lang_audio, lang_subfr);
      ALTER TABLE series ADD COLUMN lang_audio TEXT;
      ALTER TABLE series ADD COLUMN lang_subfr INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE series ADD COLUMN lang_v     INTEGER NOT NULL DEFAULT 0;
      CREATE INDEX IF NOT EXISTS idx_series_lang ON series(source_id, lang_audio, lang_subfr);
      -- Level 2: tracks read from the file; probe_* NULL = the file tells nothing.
      ALTER TABLE vod_file_check ADD COLUMN tracks_json TEXT;          -- MediaTracks JSON
      ALTER TABLE vod_file_check ADD COLUMN probe_audio TEXT;
      ALTER TABLE vod_file_check ADD COLUMN probe_subfr INTEGER;
      -- Bibliothèque: audio / subtitle tracks read from the files in the background.
      ALTER TABLE library_items ADD COLUMN tracks_json    TEXT;      -- MediaTracks JSON
      ALTER TABLE library_items ADD COLUMN probe_audio    TEXT;      -- 'fr' | 'vo' | 'multi' | NULL
      ALTER TABLE library_items ADD COLUMN probe_subfr    INTEGER;   -- 1 | 0 | NULL (no subtitle track)
      ALTER TABLE library_items ADD COLUMN probed_at      INTEGER;   -- epoch ms, NULL = to probe
      ALTER TABLE library_items ADD COLUMN probe_attempts INTEGER NOT NULL DEFAULT 0;
      CREATE INDEX IF NOT EXISTS idx_library_probed ON library_items(probed_at);
    `
  },
  {
    version: 16,
    description:
      "« Appareils de la maison »: the household's records held by this PC (never the ones carrying secrets)",
    up: /* sql */ `
      -- One row per synced fact (a resume point, a « Vu », a favourite…), as on Android.
      -- value NULL = removed. seq = order of arrival here: a device asks for what came
      -- after the last one it saw. pending = could not be applied here yet.
      -- Providers and settings (passwords, TMDB key) are NOT kept here: they live sealed
      -- with safeStorage in household.json (see src/main/household/state.ts).
      CREATE TABLE IF NOT EXISTS sync_records (
        type       TEXT NOT NULL,
        key        TEXT NOT NULL,
        value      TEXT,
        updated_at INTEGER NOT NULL,   -- epoch ms of the change
        origin     TEXT NOT NULL,      -- device the change was made on
        seq        INTEGER NOT NULL,
        pending    INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (type, key)
      );
      CREATE INDEX IF NOT EXISTS idx_sync_records_seq ON sync_records(seq);
    `
  },
  {
    version: 17,
    description:
      '« Appareils de la maison »: each resume point and « Vu » remembers the household record it stands for',
    up: /* sql */ `
      -- The Android app keeps a resume point and a « Vu » mark apart, with fields this
      -- table has no column for. Each row keeps the text of the record the household has
      -- for it (see src/main/household/media.ts):
      --   hh_progress     the resume point, as received or sent;
      --   hh_progress_fp  "position|duration" of the row when that text was taken: while
      --                   the row still stands there, the text is given back unchanged;
      --   hh_watched      the « Vu » mark; it outlives the row being watched again.
      -- All NULL for a PC that never joined a household.
      ALTER TABLE watch_progress ADD COLUMN hh_progress TEXT;
      ALTER TABLE watch_progress ADD COLUMN hh_progress_fp TEXT;
      ALTER TABLE watch_progress ADD COLUMN hh_watched TEXT;
    `
  },
  {
    version: 18,
    description:
      '« Appareils de la maison »: each film and episode remembers the provider account it was watched on',
    up: /* sql */ `
      -- A row belongs to a connection, and a connection can be given another provider: what
      -- was watched on the old one must not be told to the household under the new one.
      -- hh_identity is the household identity of the account the row was watched on, written
      -- when the player or a screen saves it (in a household or not). NULL for what was
      -- watched before this column existed: such a row takes the account its connection has
      -- the first time the household sync looks at it.
      ALTER TABLE watch_progress ADD COLUMN hh_identity TEXT;
    `
  },
  {
    version: 19,
    description:
      '« Appareils de la maison »: each favourite channel remembers the household record it stands for',
    up: /* sql */ `
      -- The Android app keeps its favourite channels in an order the person chose, which
      -- this table has no column for. A favourite channel keeps the text of the record the
      -- household has for it (see src/main/household/liveFavourites.ts), given back
      -- unchanged. NULL for films and series, and for a PC that never joined a household.
      ALTER TABLE favorites ADD COLUMN hh TEXT;
      -- The provider account a favourite channel was starred on, as the household knows it
      -- (as watch_progress.hh_identity): a connection given another provider must not tell
      -- the old one's channels as the new one's. NULL for what was starred before; the app
      -- notes it when it starts.
      ALTER TABLE favorites ADD COLUMN hh_identity TEXT;
    `
  },
  {
    version: 20,
    description:
      'copies of one film or series grouped under one title (as the Android app does), with a label per copy',
    up: /* sql */ `
      -- A catalogue lists the same film several times ("FR - Dune (2021) 4K", "MULTI - Dune
      -- (2021) FHD"…), and so do two providers. src/shared/versions.ts groups the copies;
      -- src/main/store/versionsRepo.ts fills these columns after each import, and once at
      -- start for a catalogue imported before they existed ('' = not grouped yet).
      --   tmdb_id        the provider's own TMDB id, when it gives one;
      --   group_key      same for every copy of a title ("tmdb:<id>", "<title>|<year>",
      --                  "id:<n>" for a title with one copy), over all the sources;
      --   display_name   the title without its tags, the same for every copy;
      --   version_label  what tells this copy apart ("FR · 4K · HDR");
      --   version_rank   the higher, the better the copy (French first, then the picture);
      --   version_count  copies of the title over all the sources;
      --   is_primary     1 on the copy preferred over all the sources.
      -- The grids count and choose among the sources they show (see catalogRepo.ts), so
      -- the last two are not what they read.
      ALTER TABLE vod_streams ADD COLUMN tmdb_id INTEGER;
      ALTER TABLE vod_streams ADD COLUMN group_key TEXT NOT NULL DEFAULT '';
      ALTER TABLE vod_streams ADD COLUMN display_name TEXT NOT NULL DEFAULT '';
      ALTER TABLE vod_streams ADD COLUMN version_label TEXT NOT NULL DEFAULT '';
      ALTER TABLE vod_streams ADD COLUMN version_rank INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE vod_streams ADD COLUMN version_count INTEGER NOT NULL DEFAULT 1;
      ALTER TABLE vod_streams ADD COLUMN is_primary INTEGER NOT NULL DEFAULT 1;
      CREATE INDEX IF NOT EXISTS idx_vod_streams_group ON vod_streams(group_key);
      ALTER TABLE series ADD COLUMN tmdb_id INTEGER;
      ALTER TABLE series ADD COLUMN group_key TEXT NOT NULL DEFAULT '';
      ALTER TABLE series ADD COLUMN display_name TEXT NOT NULL DEFAULT '';
      ALTER TABLE series ADD COLUMN version_label TEXT NOT NULL DEFAULT '';
      ALTER TABLE series ADD COLUMN version_rank INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE series ADD COLUMN version_count INTEGER NOT NULL DEFAULT 1;
      ALTER TABLE series ADD COLUMN is_primary INTEGER NOT NULL DEFAULT 1;
      CREATE INDEX IF NOT EXISTS idx_series_group ON series(group_key);
    `
  },
  {
    version: 21,
    description:
      'the version of a film or series last watched, one row per copy played (as the Android app keeps it)',
    up: /* sql */ `
      -- A title has several copies (migration 20); its page opens on the one watched last.
      -- One row per copy played: the title's version is the copy with the latest
      -- updated_at among its copies (see src/main/store/titleChoicesRepo.ts).
      --   kind         'movie' (item_id = stream_id) or 'series' (item_id = series_id);
      --   updated_at   when the copy was last started, in milliseconds;
      --   subtitle, audio, subtitle_at, audio_at
      --                the languages last chosen while watching it and when, as the Android
      --                app keeps them; this app does not fill them yet.
      CREATE TABLE IF NOT EXISTS title_choices (
        kind        TEXT    NOT NULL,
        source_id   TEXT    NOT NULL,
        item_id     INTEGER NOT NULL,
        subtitle    TEXT,
        audio       TEXT,
        updated_at  INTEGER NOT NULL,
        subtitle_at INTEGER NOT NULL DEFAULT 0,
        audio_at    INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (kind, source_id, item_id)
      );
    `
  },
  {
    version: 22,
    description: 'the provider account each title choice was made on',
    up: /* sql */ `
      -- As for the history and the favourites (migrations 18 and 19): a connection can be
      -- given another provider, whose title of the same number is another title. NULL until
      -- noted (a playlist, or a choice made before this column).
      ALTER TABLE title_choices ADD COLUMN hh_identity TEXT;
    `
  }
]

/** The schema version the running code expects (latest migration version). */
export const LATEST_VERSION = MIGRATIONS[MIGRATIONS.length - 1]!.version
