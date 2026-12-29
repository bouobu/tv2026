# Zapp — Android

Native Android client (Kotlin + Jetpack Compose) of TV2026, shown to the user as **Zapp** like the Samsung / LG app, for phones and
Android TV boxes. It talks to the Xtream Codes providers directly; no PC is
needed. The interface is in French, like the desktop app.

## Features

| Area | What it does |
|---|---|
| Catalogue | Films, Séries, Direct; kept offline in Room; search (typed, voice, actors); sort; filter by TMDB genre or provider category (with a search box in the list); "Seulement en français" switch; automatic update (6 / 12 / 24 h) |
| Versions | Copies of a title (FR / VOSTFR / 4K…, several providers) grouped into one card with a version picker |
| Several providers | Listed in Réglages (subscription end shown, red two weeks before); one shared catalogue; Direct per provider; one connection limit per provider |
| Detail pages | Cast with photos (TMDB), actor pages, episode summaries, "Dans le même esprit" row, "Ma liste", "Sur la TV"; each film and series remembers the version and the subtitles/audio language last used (matched by language in every episode, synced) |
| Direct | Opens on Favoris (own order); Récentes; provider categories in a "Filtrer" list with a search box, as in Films and Séries; zapping with Up/Down (or a swipe) through the list the channel was opened from (favourites or the provider's channels when opened from elsewhere), "Chaîne précédente", star in the player, banner with the programme on now and next; the programme on now under each channel |
| Guide | The provider's XMLTV guide kept on the device (−2 h, or −7 days with replay, to +3 days), refreshed once a day while the app is open, on Wi-Fi only like downloads ("Charger le guide" any time); grid (channels × half-hours; TV: remote moves by programme, the selected one shown in full above; phone: swipe sideways), Guide/Liste icon in Direct; per-channel day list ("Replay" button on TV, ⓘ on phones); short programmes get their title on two lines; programme search ("Dans les programmes"), also by voice |
| Replay | "Revoir" an ended programme and "Depuis le début" for the one on now, on channels with replay (start time sent in the provider's time zone); resume per programme |
| Reminders | "Me rappeler" on an upcoming programme: a notification 2 minutes before (up to 12 if exact alarms aren't allowed), a banner instead when the TV app is open; "Mes rappels" in Direct; synced between the household's devices |
| Phone in landscape | Tabs on the side; Direct's chips beside the search field |
| Phone | Zapp's sections at the top (Accueil, Films, Séries, Direct, Mes titres), Réglages behind the gear; the search at the bottom, under the thumb: in Films, Séries and Direct their own field, elsewhere a page searching films, series and channels at once; main button of a detail page fixed at the bottom |
| Mes titres | Phone: "En cours", "Ma liste" and "Téléchargés" in one place |
| Accueil | Phone: the last title started, in one tap; TV: that title (else one of the best rated) over its artwork, then "Reprendre", "Chaînes récentes", "Ajoutés récemment", "Les mieux notés", "Séries"; both: "Ce soir à la TV" (favourite and recent channels; can be hidden in Réglages › Affichage), titles in progress (new episodes flagged, in the language of the copy watched last), TMDB trends limited to the catalogue |
| Player | libVLC (default on phones) or ExoPlayer (default on TV boxes), switchable during playback: French audio first, named tracks, outlined subtitles, Synchro, next episode, resume |
| Downloads | Block engine with resume, queue, Wi-Fi only by default, offline playback |
| Household | "Appareils de la maison": devices paired with a 6-digit code share providers, progress, "Vu", "Ma liste", favourite channels, reminders and three settings ("Seulement en français", TMDB key, main provider) over the home Wi-Fi; "Sur la TV" plays a title, a channel or a replay on the TV from the phone; a version that syncs something new asks the others for everything again |
| Android TV | Same layout as the Samsung / LG app (`tizen-app`): a menu of icons that opens with the names (Accueil, Films, Séries, Direct, Guide TV, Bibliothèque for the downloads, Ma liste, Recherche, Réglages); banner, remote navigation tuned for grids and rows, the app's own voice search (microphone permission asked on first use) |
| Updates | Réglages › Mises à jour: looks at the published versions once a day and on request, downloads the APK for the device's CPU, checks its SHA-256, then opens Android's installer |

Not done yet: recording.

## Layout

```
app/src/main/java/io/tv2026/android/
├── core/model        domain types (port of src/shared/types)
├── core/net          XtreamClient, TmdbClient
├── core/connection   ConnectionLocks — one connection per provider, playback > download
├── core/security     Keystore stores (providers, TMDB key), log scrubber
├── core/settings     preferences
├── core/player       PlayerEngine (libVLC and ExoPlayer), PlaybackController, track names
├── core/db           Room entities, DAO, migrations
├── core/data         catalogue, versions, progress, new episodes, Ma liste, cast, genres
├── core/download     block downloader, queue, foreground service
├── core/sync         household sync: pairing, records, encrypted sessions, DNS-SD
└── ui/               Compose screens (home, catalog, details, live, search, mine, player, downloads, settings);
                       ui/theme: Zapp's colours and fonts, the same as tailwind.config.cjs
```

Hard rules carried over from the desktop app (see `../ARCHITECTURE.md`):
one connection per provider at a time; credentials never in Room or logs; never
cache the redirected signed media URL; downloads must be resumable.

Database: Room schema v14, with migrations from v1 and every schema exported in
`app/schemas`. `app/src/androidTest/.../MigrationTest` takes a v7 database (the
first public version) to the latest one; it needs a device or emulator
(`./gradlew connectedDebugAndroidTest`), so CI doesn't run it.

## Household sync

Réglages › Appareils de la maison. One device shows a 6-digit code, the other
types it. No server, no account, nothing goes to the Internet.

- **Pairing:** SPAKE2 in the RFC 3526 2048-bit group. Watching it reveals
  nothing; taking part allows one code guess per attempt (5 attempts in all,
  counted even when tried at the same time, then the code is closed; codes last
  5 minutes and serve once). It hands over a random 32-byte household key.
- **Sessions:** each connection derives fresh keys from the household key and
  both sides' random numbers (AES-GCM, counter nonces): only household devices
  can talk, and old messages can't be replayed.
- **Records:** one per item (provider identity + the provider's own id, so local
  ids may differ), latest change wins. Passwords and the TMDB key stay encrypted
  at rest (AES key wrapped by the Keystore).
- **When:** only while the app is open. Changes go half a second after they
  happen (positions at most once a minute during playback), a device that
  appears is synced with at once, and a check runs every 5 minutes. Devices are
  found with DNS-SD (`_tv2026._tcp`), port 47820, and only on Wi-Fi or
  Ethernet: nothing is announced or accepted on a mobile network, and
  connections from outside the local network (non-private addresses) are
  refused.
- Downloads, player settings, recent channels and replay positions stay per
  device.
- **Removing a device** ("Oublier") only stops syncing with it here: it keeps
  the household key. To exclude a device for good, use "Quitter" on it.

## Build

Requires JDK 17 and the Android SDK (platform 36 — libVLC 3.7 needs compileSdk 36).

```bash
export JAVA_HOME=/path/to/jdk17 ANDROID_HOME=$HOME/Android/Sdk
./gradlew testDebugUnitTest      # unit tests
./gradlew assembleDebug          # → app/build/outputs/apk/debug/
./gradlew assembleFast           # like debug (same key, installs over it) but optimised
adb install -r app/build/outputs/apk/debug/app-universal-debug.apk
```

The build produces one APK per CPU type plus `app-universal-debug.apk`.
When unsure (and for TV boxes, which often run 32-bit Android), install the
universal one; `app-arm64-v8a-debug.apk` is the smaller choice for recent phones.

## Release

Each GitHub Release gets `Zapp-Android-<version>-<abi>.apk` (`arm64-v8a`,
`armeabi-v7a`, `universal`) and `SHA256SUMS.txt`, built by the `release-android`
job of `.github/workflows/release.yml` with the release's version
(`-PappVersion=0.40.0` → `versionName` 0.40.0, `versionCode` 40000). A build
without `-PappVersion` is 0.1.0 with `versionCode` 1, as it always was, so a
local build of one branch installs over a local build of another.

The job needs four repository secrets, and the key's fingerprint in
`release-cert-sha256.txt`; without `ANDROID_KEYSTORE_BASE64` it publishes
nothing and says so:

| Secret | Value |
|---|---|
| `ANDROID_KEYSTORE_BASE64` | the keystore file, base64 on one line (`base64 -w0 release.jks`) |
| `ANDROID_KEYSTORE_PASSWORD` | its password |
| `ANDROID_KEY_ALIAS` | the key's alias |
| `ANDROID_KEY_PASSWORD` | the key's password |

Create the key once and keep a copy somewhere safe: Android only installs an
update signed with the same key, so a lost key means every device has to
uninstall and start again. Make it **outside the project folder**: the
repository is public. The same goes for its base64 copy and any other form of
it (`*.jks`, `*.keystore`, `*.p12`, `*.pfx` and files named after them, like
`release.jks.b64`, are ignored by git, as a second guard only).

```bash
keytool -genkeypair -keystore release.jks -alias zapp -keyalg RSA -keysize 4096 -validity 10000
keytool -list -v -keystore release.jks -alias zapp     # the "SHA256:" line is the fingerprint
```

`keytool` makes a PKCS12 keystore, in which the key has the keystore's
password: give `ANDROID_KEY_PASSWORD` the same value as
`ANDROID_KEYSTORE_PASSWORD`. A secret can't be read back from GitHub, so keep
the file and its password elsewhere too.

Write the fingerprint (not a secret; keytool's line can be pasted whole, with
or without its `SHA256:` label) in `release-cert-sha256.txt` and commit it
before the first release with the secrets. The job compares it with the
certificate of each APK it built (`scripts/check-apk-signer.sh`) and publishes
nothing when they differ, or when the file has no fingerprint yet: in that case
its error gives the fingerprint of the key it was given (compare it with
`keytool`'s before writing it down). A wrong key in the
secrets would otherwise publish APKs that every device downloads and Android
then refuses.

The key can't be changed afterwards, even by Android's own key rotation: the
fingerprint pinned here and the app's check before the installer (below) both
require the same signer as before. A new key means a new fingerprint, and every
device uninstalling once.

The `Android` workflow builds the minified release variant (unsigned) on every
pull request. Nothing runs it: before the first release, and after a change to
the shrinker rules or a library, install a signed release build on a device
and use it.

To build a signed release locally, give the same values as
`TV2026_KEYSTORE_FILE`, `TV2026_KEYSTORE_PASSWORD`, `TV2026_KEY_ALIAS` and
`TV2026_KEY_PASSWORD` in the environment and run
`./gradlew assembleRelease -PappVersion=X.Y.Z`. Without them `assembleRelease`
gives unsigned APKs, as before.

**Updates in the app** (`core/update`): the list of releases is read from
GitHub's public API, anonymously. The app takes the latest version that has an
APK for the device's first CPU type (`Build.SUPPORTED_ABIS`), else the
universal one, and a line for it in `SHA256SUMS.txt`, so a release whose APKs
aren't uploaded yet is passed over. The download is checked against that
SHA-256, which proves the file is whole. Then the file itself is read: it must
be this app (same package name), a later version, and signed with the key of
the installed app; otherwise it is deleted and the reason is shown. Only then
is it handed to Android's installer through a `FileProvider`
(`REQUEST_INSTALL_PACKAGES`); the user confirms on screen each time.

Android 9 and 10, and the first releases of Android 13, don't give an
APK file's signers the way the other versions do, so the signers are asked for in
both ways. The app first reads its own installed APK file: the way that works
there is the one used for the download, and a download it can't read that way
is refused as unsigned. Only a device that can't read even its own file leaves
the key to Android, which refuses another one in any case. (Source: Android's
`getPackageArchiveInfo` in `platform/frameworks/base`; Android 11, 12 and later
13 releases fill `signingInfo` for a file. A maker's own Android, such as Fire
OS, may differ: Fire OS 7 is built on Android 9.)

None of this has run on a device yet. **Before the first release**, with builds
signed by the real key, on the Fire TV Stick first, then a recent phone and the
Android TV box, one device at a time:

1. Install the release build and use it (a film, a series, a channel, a
   download): it is the first time the minified build starts.
2. Update from Réglages › Mises à jour to a later version: offered, downloaded,
   "téléchargée et vérifiée", Installer, Android's confirmation, then the app
   starts again in the new version with its data.
3. On the Stick, watch for: "pas de signature lisible" on a good version (a
   wrong refusal: report it; installing the published APK by hand still works,
   without losing data); how long it stays at 100 % before "Installer" shows;
   and, the first time, that Android offers to let the app install apps.

Only the normal update can be tried this way. An APK signed with another key,
an unsigned one or one that isn't later can't be put in front of the app today:
it only downloads from this repository's Releases, where the release job
refuses the first two and builds each APK's version from the release's tag.
These cases are covered by the unit tests of the
rule and by reading Android's source, not by a device.

A debug or `fast` build is signed with the debug key: a published APK can't
install over it. Réglages says so instead of offering the download; uninstall
it once, then install the published APK. Uninstalling removes everything the
app keeps on the device (`allowBackup` is off); another paired device of the
household gives back what the household shares (not the downloads, nor the
settings that stay per device). **Do one device at a time**, and pair it again
before uninstalling the next, so that one device always holds the household's
data. On a Fire TV Stick, which has no browser, that first install goes through
`adb install` or a downloader app.

The other way round is the same: a device with the published app refuses a
debug or `fast` build (another key), and uninstalling to make room for it
removes the device's data.

## Player

Two engines behind `PlayerEngine`, switchable during playback without losing the
position:

- **libVLC** (3.7.x), the default on phones: hardware decoding when the device
  supports the codec, software otherwise, so MPEG-2, VC-1, Xvid, DTS, TrueHD,
  ASS subtitles, teletext… all play.
- **Media3 ExoPlayer**, the default on TV boxes: the device's decoders (HDR,
  Dolby Vision when the box supports it).

Both pick French audio when there are several tracks, name tracks the same way
("Français · 5.1 · AC3"), and draw subtitles white with a black outline.

Create `local.properties` with `sdk.dir=/path/to/Android/Sdk` if `ANDROID_HOME` is not set.

## Downloads

Port of the desktop engine (`src/main/downloads/`):

- **Block engine** (`core/download/BlockDownloader.kt`): sequential bounded `Range`
  requests of 2 MiB, each on a fresh connection (`Connection: close`), which keeps
  re-triggering the provider's initial burst. Integrity rules from the desktop:
  every block's `Content-Range` start must equal the `.part` size, the total is
  latched, and a `200` after a `206` is an error, never a restart from zero.
- **Queue** (`DownloadManager.kt`): one transfer at a time, holding its
  provider's `ConnectionLock` as DOWNLOAD (a download from another provider than
  the one playing keeps going). Starting playback preempts it: the item goes back
  to the queue with its `.part` kept and resumes once the player closes.
  Retries follow the desktop policy: progress resets the budget, and 8 attempts
  in a row without progress mark the item failed.
- **Android:** a `dataSync` foreground service with a progress notification
  (wake lock and Wi-Fi lock while transferring). "Wi-Fi uniquement" is on by default.
  On Android 15, when the daily background limit is reached, downloads pause until the
  app is opened again.
- Files go to app-specific storage (`Android/data/io.tv2026.android/files/Movies/Films|Séries`).
  They need no permission and are removed with the app. A finished download plays from
  disk, with no provider connection.
