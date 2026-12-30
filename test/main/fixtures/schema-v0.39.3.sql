-- The database of the published version 0.39.3 (schema 15), written by running the migrations
-- of the tag v0.39.3 and reading the result. What users have: never edited, never made from
-- this branch's own list of migrations. Read by migrateReleased.test.ts.

CREATE TABLE download_history (
        id           INTEGER PRIMARY KEY AUTOINCREMENT,
        stream_id    INTEGER NOT NULL,
        name         TEXT NOT NULL,
        file_name    TEXT NOT NULL,
        dest_path    TEXT NOT NULL,
        total_bytes  INTEGER,
        status       TEXT NOT NULL,
        completed_at INTEGER NOT NULL
      , kind TEXT NOT NULL DEFAULT 'movie', source_id TEXT NOT NULL DEFAULT 'default');
CREATE TABLE download_queue (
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
      , kind TEXT NOT NULL DEFAULT 'movie', image TEXT, series_id INTEGER, series_name TEXT, season INTEGER, episode_num INTEGER, source_id TEXT NOT NULL DEFAULT 'default');
CREATE VIRTUAL TABLE epg_fts USING fts5(
        title, description,
        content='epg_programmes', content_rowid='id',
        tokenize='unicode61 remove_diacritics 2'
      );
CREATE TABLE "epg_meta" (
        source_id TEXT NOT NULL DEFAULT 'default',
        key       TEXT NOT NULL,
        value     TEXT NOT NULL,
        PRIMARY KEY (source_id, key)
      );
CREATE TABLE epg_programmes (
        id              INTEGER PRIMARY KEY,
        epg_channel_id  TEXT NOT NULL,    -- matches live_streams.epg_channel_id
        start_secs      INTEGER NOT NULL,
        end_secs        INTEGER NOT NULL,
        title           TEXT NOT NULL,
        description     TEXT
      , source_id TEXT NOT NULL DEFAULT 'default');
CREATE TABLE "favorites" (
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
CREATE TABLE library_items (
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
      , source_id TEXT NOT NULL DEFAULT 'default', tracks_json    TEXT, probe_audio    TEXT, probe_subfr    INTEGER, probed_at      INTEGER, probe_attempts INTEGER NOT NULL DEFAULT 0);
CREATE TABLE library_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE "live_categories" (
        source_id     TEXT NOT NULL DEFAULT 'default',
        category_id   TEXT NOT NULL,
        category_name TEXT NOT NULL,
        parent_id     INTEGER NOT NULL DEFAULT 0,
        updated_at    INTEGER NOT NULL,
        PRIMARY KEY (source_id, category_id)
      );
CREATE TABLE "live_streams" (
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
CREATE TABLE "m3u_meta" (
        source_id TEXT NOT NULL DEFAULT 'default',
        key       TEXT NOT NULL,
        value     TEXT NOT NULL,
        PRIMARY KEY (source_id, key)
      );
CREATE TABLE "m3u_stream_urls" (
        source_id  TEXT NOT NULL DEFAULT 'default',
        kind       TEXT NOT NULL,
        item_id    INTEGER NOT NULL,
        url        TEXT NOT NULL,
        user_agent TEXT,
        referrer   TEXT,
        PRIMARY KEY (source_id, kind, item_id)
      );
CREATE TABLE programme_reminders (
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
      , source_id TEXT NOT NULL DEFAULT 'default');
CREATE TABLE reco_dismissed (
        source_id    TEXT NOT NULL DEFAULT 'default',
        kind         TEXT NOT NULL,      -- 'movie' | 'series'
        item_id      INTEGER NOT NULL,   -- stream_id / series_id
        dismissed_at INTEGER NOT NULL,   -- epoch ms
        PRIMARY KEY (source_id, kind, item_id)
      );
CREATE TABLE "series" (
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
        updated_at    INTEGER NOT NULL, lang_audio TEXT, lang_subfr INTEGER NOT NULL DEFAULT 0, lang_v     INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (source_id, series_id),
        FOREIGN KEY (source_id, category_id) REFERENCES series_categories(source_id, category_id) ON DELETE SET NULL
      );
CREATE TABLE "series_categories" (
        source_id     TEXT NOT NULL DEFAULT 'default',
        category_id   TEXT NOT NULL,
        category_name TEXT NOT NULL,
        parent_id     INTEGER NOT NULL DEFAULT 0,
        updated_at    INTEGER NOT NULL,
        PRIMARY KEY (source_id, category_id)
      );
CREATE TABLE "series_info_cache" (
        source_id  TEXT NOT NULL DEFAULT 'default',
        series_id  INTEGER NOT NULL,
        info_json  TEXT NOT NULL,
        fetched_at INTEGER NOT NULL,
        PRIMARY KEY (source_id, series_id),
        FOREIGN KEY (source_id, series_id) REFERENCES series(source_id, series_id) ON DELETE CASCADE
      );
CREATE TABLE settings (
        key   TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );
CREATE TABLE "vod_categories" (
        source_id     TEXT NOT NULL DEFAULT 'default',
        category_id   TEXT NOT NULL,
        category_name TEXT NOT NULL,
        parent_id     INTEGER NOT NULL DEFAULT 0,
        updated_at    INTEGER NOT NULL,
        PRIMARY KEY (source_id, category_id)
      );
CREATE TABLE "vod_file_check" (
        source_id     TEXT NOT NULL DEFAULT 'default',
        stream_id     INTEGER NOT NULL,
        size_bytes    INTEGER NOT NULL,
        duration_secs INTEGER,
        checked_at    INTEGER NOT NULL,
        width         INTEGER,
        height        INTEGER,
        video_codec   TEXT, tracks_json TEXT, probe_audio TEXT, probe_subfr INTEGER,
        PRIMARY KEY (source_id, stream_id)
      );
CREATE TABLE "vod_info_cache" (
        source_id  TEXT NOT NULL DEFAULT 'default',
        stream_id  INTEGER NOT NULL,
        info_json  TEXT NOT NULL,
        fetched_at INTEGER NOT NULL,
        PRIMARY KEY (source_id, stream_id),
        FOREIGN KEY (source_id, stream_id) REFERENCES vod_streams(source_id, stream_id) ON DELETE CASCADE
      );
CREATE TABLE "vod_streams" (
        source_id            TEXT NOT NULL DEFAULT 'default',
        stream_id            INTEGER NOT NULL,
        name                 TEXT NOT NULL,
        stream_icon          TEXT,
        rating               REAL,
        container_extension  TEXT NOT NULL DEFAULT 'mkv',
        category_id          TEXT,
        year                 INTEGER,
        added_at             INTEGER,
        updated_at           INTEGER NOT NULL, lang_audio TEXT, lang_subfr INTEGER NOT NULL DEFAULT 0, lang_v     INTEGER NOT NULL DEFAULT 0, lang_probed INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (source_id, stream_id),
        FOREIGN KEY (source_id, category_id) REFERENCES vod_categories(source_id, category_id) ON DELETE SET NULL
      );
CREATE TABLE "watch_progress" (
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
CREATE INDEX idx_dlh_stream ON download_history(stream_id);
CREATE INDEX idx_dlq_position ON download_queue(queue_position);
CREATE INDEX idx_dlq_status   ON download_queue(status);
CREATE INDEX idx_epg_channel ON epg_programmes(epg_channel_id);
CREATE INDEX idx_epg_end     ON epg_programmes(end_secs);
CREATE INDEX idx_epg_source_channel ON epg_programmes(source_id, epg_channel_id);
CREATE INDEX idx_fav_kind ON favorites(kind, added_at);
CREATE INDEX idx_library_added ON library_items(added_at);
CREATE INDEX idx_library_probed ON library_items(probed_at);
CREATE INDEX idx_live_category ON live_streams(source_id, category_id);
CREATE INDEX idx_live_name     ON live_streams(source_id, name COLLATE NOCASE);
CREATE INDEX idx_live_number   ON live_streams(source_id, number);
CREATE UNIQUE INDEX idx_reminders_natural
        ON programme_reminders(stream_id, start_secs, title);
CREATE INDEX idx_reminders_start  ON programme_reminders(start_secs);
CREATE INDEX idx_reminders_status ON programme_reminders(status);
CREATE INDEX idx_series_category ON series(source_id, category_id);
CREATE INDEX idx_series_lang ON series(source_id, lang_audio, lang_subfr);
CREATE INDEX idx_series_modified ON series(source_id, last_modified);
CREATE INDEX idx_series_name     ON series(source_id, name COLLATE NOCASE);
CREATE INDEX idx_series_reco
        ON series(source_id, category_id, rating DESC, last_modified DESC);
CREATE INDEX idx_vod_streams_added    ON vod_streams(source_id, added_at);
CREATE INDEX idx_vod_streams_category ON vod_streams(source_id, category_id);
CREATE INDEX idx_vod_streams_lang ON vod_streams(source_id, lang_audio, lang_subfr);
CREATE INDEX idx_vod_streams_name     ON vod_streams(source_id, name COLLATE NOCASE);
CREATE INDEX idx_vod_streams_reco
        ON vod_streams(source_id, category_id, rating DESC, added_at DESC);
CREATE INDEX idx_watch_progress_updated ON watch_progress(updated_at);
PRAGMA user_version = 15;
