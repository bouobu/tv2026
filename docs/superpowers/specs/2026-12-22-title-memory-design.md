# Remember the version and subtitles per title — design

## Intent
Pick the version ("Version : FR · 4K ▾") and the subtitles once per film or series, then never
again: every episode, and every return to the title, uses them. Shared by the household's devices.

## Goals
- A film or series page opens on the version last **watched** (played) of that title.
- The player re-applies that title's subtitles (a language, or off) and the audio language if
  one was picked by hand. For a series: on every episode.
- Choosing differently replaces the memory. Synced like "Ma liste".

## Non-goals
- No general habit across titles (user chose "per title"): a title never watched starts as today
  (copy tapped, subtitles off, French audio preferred).
- Player settings (format, engine, sync delay) stay as they are.

## Anti-goals
- Never pick a wrong subtitle language because track numbers differ between files.
- Never lose the memory when a series is removed from "Séries en cours".

## Approaches (user picked 1)
1. **Per-title record, synced** — new table and sync type. Survives tidying "en cours", follows
   across devices. Costs a DB migration and a sync type.
2. Derive from viewing history (copy watched last + language on the progress row) — least new
   code, but removing from "en cours" forgets, and an unstarted film remembers nothing.
3. Per-device preferences — simplest, but the TV and the phone disagree.

## Design
- **Record** (Room table `title_choices`, DB v19): the copy (kind MOVIE/SERIES + its global id),
  `subtitle` (language code, `"off"`, or null = never chosen), `audio` (language or null),
  `updated_at`. One row per copy played; the title's memory is its copies' latest row.
- **Version**: written when playback of a copy starts (film, or an episode → its series copy).
  The detail page's version picker starts on the copy with the latest row among the title's
  copies, else the tapped copy as today.
- **Tracks**: `Track` gets the track's language (ExoPlayer `Format.language`, VLC track
  language). Picking subtitles/audio in the player writes the language (`"off"` for
  Désactivés) on the current title's record. When a video's tracks are first listed, the
  record's choice is applied: the first track whose language matches (normalised: fr/fre/fra →
  fr); no match → subtitles off / default audio. A track without a language matches by its
  shown name.
- **Sync**: type `titlechoice`, key `M|<identity>|<remote>` or `S|<identity>|<remote>` as
  "Ma liste"; value = subtitle, audio, at. Added to `SyncTypes.ALL` (the others resend once) and
  to the tables whose changes are sent at once.

## Left to the builder
Language normalisation table; where in each engine the "tracks first listed" moment is; tests
(pure matching function, source round-trip, migration 18→19 with data).
