# Title memory (version + subtitles per title) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Each film/series remembers the version last played and its subtitle/audio language; pages and the player re-apply them; synced across the household.

**Architecture:** A pure `TrackChoice` matcher (languages → track ids); a Room table `title_choices` (one row per copy played) behind a small `TitleChoices` repository and a `TitleChoiceSource` sync source; `PlaybackController` records the copy on open, applies the choice when tracks are first listed, and records manual picks; detail pages start on the remembered copy.

**Tech Stack:** Kotlin, Room (v18 → v19, KSP schemas in `android/app/schemas`), coroutines, ExoPlayer (media3) and libVLC, JUnit.

**Spec:** `docs/superpowers/specs/2026-12-22-title-memory-design.md`

## Global Constraints
- Per title only: a title never played behaves exactly as today (tapped copy, subtitles off, French audio preferred).
- Subtitles stored as a language code, `"off"`, or null (never chosen); audio as a language or null (never picked by hand).
- Matching is by language, never by track number; no match → subtitles off / engine default audio.
- Sync type `"titlechoice"`, keys `M|<identity>|<remote>` / `S|<identity>|<remote>` (as "Ma liste"); in `SyncTypes.ALL` and `CHANGE_TABLES`.
- Commits: explicit paths (`git add -- android/app/src android/app/schemas`), never `tizen-app/icon.png`; `./gradlew --no-daemon`.

## Review Focus
- An episode file whose subtitle tracks have no language tag: match by the shown track name containing the language name (e.g. "Français"); else off. (Task 1 test `noLanguageTag_matchesByName`.)
- Language spelled `fre`/`fra`/`fr-FR`/`French` across files: all one language. (Task 1 test `languageVariants_sameLanguage`.)
- A remembered copy no longer in the catalogue (provider removed it): the page falls back to the tapped copy. (Task 2 test `latestOf_ignoresCopiesNotListed`.)
- Choice made on one device for a provider not set up on another: kept pending, no crash. (Task 2 test `source_unknownProvider_notApplied`.)
- The automatic re-apply must not be recorded as a new manual choice (it would overwrite the audio "null = not picked by hand"). (Task 3 test `autoApply_doesNotRecord`.)

---

### Task 1: TrackChoice matcher + track languages

**Files:**
- Modify: `android/app/src/main/java/io/tv2026/android/core/player/PlayerEngine.kt` (`Track`)
- Create: `android/app/src/main/java/io/tv2026/android/core/player/TrackChoice.kt`
- Modify: `ExoPlayerEngine.kt`, `VlcPlayerEngine.kt` (fill `lang`)
- Test: `android/app/src/test/java/io/tv2026/android/core/player/TrackChoiceTest.kt`

**Interfaces:**
- Produces: `data class Track(val id: Int, val name: String, val lang: String? = null)`;
  `object TrackChoice { const val OFF = "off"; fun norm(lang: String?): String?; fun pick(tracks: List<Track>, choice: String?): Int? }` — `pick` returns the track id to select, `-1` for off, or null = leave as is (choice null).
  `fun langOf(track: Track): String?` = `norm(track.lang)` else a language found in `track.name`.

- [ ] **Step 1: Write the failing tests**
```kotlin
@Test fun languageVariants_sameLanguage() {
    for (l in listOf("fr", "fre", "fra", "fr-FR", "French", "Français")) assertEquals(l, "fr", TrackChoice.norm(l))
    assertEquals("en", TrackChoice.norm("eng"))
}
@Test fun pick_firstTrackOfTheLanguage() {
    val t = listOf(Track(3, "English", "eng"), Track(5, "Français · forcés", "fre"), Track(6, "Français", "fre"))
    assertEquals(5, TrackChoice.pick(t, "fr"))
}
@Test fun pick_offAndMissing() {
    val t = listOf(Track(3, "English", "eng"))
    assertEquals(-1, TrackChoice.pick(t, TrackChoice.OFF))
    assertEquals(-1, TrackChoice.pick(t, "fr"))   // language absent: off
    assertNull(TrackChoice.pick(t, null))         // never chosen: untouched
}
@Test fun noLanguageTag_matchesByName() {
    assertEquals(4, TrackChoice.pick(listOf(Track(2, "Piste 1"), Track(4, "Français")), "fr"))
}
```
- [ ] **Step 2: Run** `./gradlew --no-daemon testDebugUnitTest --tests '*TrackChoiceTest*'` — Expected: FAIL (unresolved `TrackChoice`).
- [ ] **Step 3: Implement** `Track.lang`, `TrackChoice` (table of ISO 639-1/639-2 codes and French/English names for at least fr, en, nl, de, es, it, pt, ar, tr; strip region `-XX`). Audio uses the same `pick` (no match → null for audio is decided by the caller: Task 3). Fill `lang` from `Format.language` (Exo) and the VLC track's `language`.
- [ ] **Step 4: Run** the same command — Expected: PASS; then full `testDebugUnitTest` green.
- [ ] **Step 5: Commit** `feat(android): langue des pistes et correspondance par langue`.

### Task 2: Storage, repository, sync

**Files:**
- Create: `android/app/src/main/java/io/tv2026/android/core/data/TitleChoices.kt` (entity, DAO, repository)
- Modify: `core/db/AppDatabase.kt` (entity, version 19, `MIGRATION_18_19`), `core/db/Migrations.kt`
- Modify: `core/sync/SyncEngine.kt` (`SyncTypes.TITLE_CHOICE = "titlechoice"`, in `ALL`), `core/sync/SyncManager.kt` (source registration, `CHANGE_TABLES` + `"title_choices"`), `core/sync/SyncSources.kt` (`TitleChoiceSource`)
- Test: `test/.../core/sync/TitleChoiceSourceTest.kt`, `test/.../core/data/TitleChoicesTest.kt`, `androidTest/.../MigrationTest.kt` (18→19 with data)

**Interfaces:**
- Produces: `enum class TitleKind { MOVIE, SERIES }`;
  `@Entity(tableName = "title_choices", primaryKeys = ["kind","copy_id"]) data class TitleChoiceEntity(kind: String, copyId: Long, subtitle: String?, audio: String?, updatedAt: Long)`;
  `class TitleChoices(dao, clock)` with `suspend fun played(kind: TitleKind, copyId: Long)` (upsert, keeps languages, bumps `updatedAt`), `suspend fun setSubtitle(kind, copyId, lang: String)`, `suspend fun setAudio(kind, copyId, lang: String)`, `suspend fun of(kind, copyIds: List<Long>): TitleChoiceEntity?` (latest among the copies), `suspend fun latestOf(kind, copyIds: List<Long>): Long?`.
  `setSubtitle`/`setAudio` also copy the languages onto the title's other rows? **No** — the title's memory is its latest row; `played` on a new copy carries over the languages of `of(kind, copies)` (caller passes the copies).

- [ ] **Step 1: Failing tests** — `TitleChoicesTest` (in-memory fake DAO as in existing repository tests):
  `played_thenSubtitle_remembered` (`of` returns subtitle "fr"); `latestOf_newestCopy` (two copies played, later wins); `latestOf_ignoresCopiesNotListed`; `played_newCopy_keepsLanguages` (switching version keeps "fr").
  `TitleChoiceSourceTest`: round-trip phone→TV ids as `RemotePlayTest` (`M|acc|712` → global(1,712), value subtitle/audio/at); `source_unknownProvider_notApplied` (`apply` returns false).
- [ ] **Step 2: Run** `--tests '*TitleChoice*'` — Expected: FAIL (unresolved).
- [ ] **Step 3: Implement** entity/DAO/repository, `MIGRATION_18_19` (`CREATE TABLE title_choices (kind TEXT NOT NULL, copy_id INTEGER NOT NULL, subtitle TEXT, audio TEXT, updated_at INTEGER NOT NULL, PRIMARY KEY(kind, copy_id))`), source, registration; expose `container.titleChoices`.
- [ ] **Step 4: Run** unit suite (all green, `SyncTypesTest` covers `ALL`); build `assembleFast` (exports schema 19.json); `connectedDebugAndroidTest --tests '*MigrationTest*'` on the emulator — Expected: PASS (then re-run the demo setup script: device tests uninstall the app).
- [ ] **Step 5: Commit** `feat(android): mémoire par titre — stockage et synchronisation` (include `android/app/schemas`).

### Task 3: Player — record and re-apply

**Files:**
- Modify: `core/player/PlaybackController.kt`, `ui/player/PlayerScreen.kt` (picks go through the controller), `ui/player/PlayerActivity.kt` (pass `titleChoices`, copies lookup)
- Create: `core/player/TitleTracks.kt` (pure: what to apply)
- Test: `test/.../core/player/TitleTracksTest.kt`

**Interfaces:**
- Consumes: Task 1 `TrackChoice`, Task 2 `TitleChoices`.
- Produces: `fun PlayRequest.titleCopy(): Pair<TitleKind, Long>?` (MOVIE → id; EPISODE → parentId as SERIES; LIVE/REPLAY → null);
  `object TitleTracks { data class Apply(val subtitle: Int?, val audio: Int?); fun apply(snapshot: EngineSnapshot, choice: TitleChoiceEntity?): Apply }` — audio: `pick` result, but "no match" → null (keep engine default);
  controller: `fun chooseSubtitle(trackId: Int)`, `fun chooseAudio(trackId: Int)` (select + record language; `-1` → `"off"`).

- [ ] **Step 1: Failing tests** `TitleTracksTest`: `subtitleRemembered_applied`, `audioNeverPicked_untouched` (choice.audio null → `Apply.audio == null`), `audioMissingLanguage_untouched`, `autoApply_doesNotRecord` (controller test with a fake engine and fake `TitleChoices`: tracks listed → engine got the selection, repository received no `setSubtitle`), `titleCopy_episodeIsItsSeries`.
- [ ] **Step 2: Run** `--tests '*TitleTracks*'` — Expected: FAIL.
- [ ] **Step 3: Implement**: on `open`, `titleChoices.played(copy)`; collect the snapshot until the first non-empty track lists of this video, then apply once; picks from `PlayerScreen` call `controller.chooseSubtitle/chooseAudio`.
- [ ] **Step 4: Run** unit suite green; `assembleFast`.
- [ ] **Step 5: Commit** `feat(android): le lecteur remet les sous-titres et l'audio du titre`.

### Task 4: Detail pages start on the remembered version

**Files:**
- Modify: `ui/catalog/DetailScreens.kt` (film page `selected` at line ~158, series page at ~328), `android/README.md`

**Interfaces:**
- Consumes: Task 2 `TitleChoices.latestOf(kind, copyIds)`.

- [ ] **Step 1:** The behaviour is the repository's `latestOf` (tested in Task 2); here only wiring: when `versions` first loads, if the user hasn't picked on this page yet, `selected = latestOf(kind, versions ids) ?: selected`.
- [ ] **Step 2: Verify on the emulator** (fake server: Big Buck Bunny, 3 versions): play version 2 with subtitles chosen, leave, reopen the page → "Version :" shows version 2; play → the same subtitles are on.
- [ ] **Step 3:** README Detail pages row: "remembers the version and subtitles/audio last used per title (synced)". Unit suite, lint alone — 0 errors.
- [ ] **Step 4: Commit** `feat(android): la page d'un titre s'ouvre sur la version regardée`.
