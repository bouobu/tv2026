<div align="center">

<img src="docs/brand/social-preview.png" alt="Zapp — Open-source cross-platform IPTV & media player" width="840" />

<br />

[![Latest Release](https://img.shields.io/github/v/release/charles331/zapp?color=ff7a59&label=Release&logo=github)](https://github.com/charles331/zapp/releases/latest)
[![CI](https://img.shields.io/github/actions/workflow/status/charles331/zapp/ci.yml?branch=main&label=CI&logo=githubactions&logoColor=white)](https://github.com/charles331/zapp/actions/workflows/ci.yml)
[![Android Build](https://img.shields.io/github/actions/workflow/status/charles331/zapp/android.yml?branch=main&label=Android&logo=android&logoColor=white)](https://github.com/charles331/zapp/actions/workflows/android.yml)
[![CodeQL](https://img.shields.io/github/actions/workflow/status/charles331/zapp/codeql.yml?branch=main&label=CodeQL&logo=github)](https://github.com/charles331/zapp/actions/workflows/codeql.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-3dd6c3.svg)](LICENSE)

**Open-source, privacy-first IPTV & local media player for Xtream Codes & M3U.**<br />
Desktop (Windows & Linux), Android / Android TV / Fire TV Stick, Samsung Tizen, LG webOS & iPhone/Android PWA remote — with offline downloads, NAS library, and encrypted LAN household sync.

[Download Latest Release](https://github.com/charles331/zapp/releases/latest) · [🇫🇷 Lire en français](README.fr.md) · [Discussions](https://github.com/charles331/zapp/discussions) · [Android Docs](android/README.md) · [Privacy](PRIVACY.md)

</div>

---

> **Bring your own source.** Zapp is a generic open-source media player — it does **not** include, host, or provide any streams, channels, or subscriptions. Zero telemetry, zero cloud account. See [Disclaimer & Legal Notice](#disclaimer--legal-notice).

## Why Zapp?

Most IPTV players lock you into one device, blast your provider with parallel connections, or phone home to closed servers. **Zapp** is built as one cohesive, local-first home ecosystem:

- **Respects single-connection accounts automatically** — sequential downloads pause the instant you start streaming and resume automatically when playback stops (local / NAS files never consume a provider slot).
- **One household, zero cloud** — pair Android phones, Android TV boxes, and Fire TV Sticks over your home Wi-Fi with a 6-digit PIN (`Appareils de la maison`) to sync providers, resume points, watched status, watchlist, favorite channels, and reminders with end-to-end LAN encryption.
- **Native TV & Phone experiences** — control your Samsung TV or PC from your iPhone/Android browser (PWA remote + HLS player), or run standalone on Android TV, Fire TV Stick, Samsung Tizen, and LG webOS even when the PC is turned off.
- **Local & NAS Library** — add read-only SMB/NAS `Films` & `Séries` folders alongside offline downloads, with automatic movie/episode matching, audio/subtitle track probing, and optional TMDB posters via `{imdb-tt…}` tags.
- **Multi-provider & version grouping** — configure multiple Xtream Codes / M3U accounts, filter by audio/subtitle language, and keep credentials encrypted in the OS keychain (`safeStorage` / Android Keystore).

---

## Supported Platforms

| Platform | Playback Engine | Highlights | Install |
|---|---|---|---|
| **Windows (x64)** | `mpv` + `FFmpeg` (bundled) | Full catalog, EPG, offline downloads, NAS library, remote server & auto-updates | [`TV2026-*-x64.exe`](https://github.com/charles331/zapp/releases/latest) |
| **Linux (Ubuntu / Debian / AppImage)** | System `mpv` | Same desktop experience, GNOME Keyring / KWallet encryption, auto-updates | [`.deb` / `.AppImage`](https://github.com/charles331/zapp/releases/latest) |
| **Android & Android TV / Fire TV Stick** | `libVLC` & `ExoPlayer` (switchable) | Standalone, version grouping, live EPG + replay + reminders, voice search, encrypted LAN household sync, in-app signed APK updates | [`Zapp-Android-*.apk`](https://github.com/charles331/zapp/releases/latest) |
| **Phone Web Remote & Player (PWA)** | Safari HLS / Chrome + VLC fallback | Served by the PC over LAN, QR/PIN pairing, D-pad remote, catalog, EPG search, play on TV / PC / phone | Built into PC app |
| **Samsung TV (Tizen 5.0+)** | Native `webapis.avplay` (4K HDR) | Hybrid PC + standalone mode (IndexedDB cache), live audio resync, DTS/TrueHD remux via PC, OTA updates from PC | [Tizen guide](docs/samsung-tizen-install.md) |
| **LG TV (webOS)** | Native webOS player | Same Zapp TV interface, paired with the PC | [`webos-app/`](webos-app/) |

---

## Key Features

- **Xtream Codes & M3U / XMLTV**: multi-source support with encrypted credentials stored locally.
- **Movies & Series**: categories, tolerant accent-free search, sorting, local taste-based recommendations (*Pour toi*), optional TMDB ratings / cast / IMDb links (bring your own free TMDB API key).
- **Live TV & EPG**: category browsing, live program guide, full-text EPG search, catch-up/replay, reminders, and scheduled recordings (PC).
- **Offline Downloads & Local Library**: resumable block download engine, local NAS folders (`Films` / `Séries`), background audio/subtitle detection, and resume progress across devices.
- **Security & Privacy**: zero analytics, strict CSP, LAN-only remote server with bearer tokens, signed Android releases verified by SHA-256 + signing certificate before install, continuous CodeQL static analysis. See [`PRIVACY.md`](PRIVACY.md) and [`SECURITY.md`](SECURITY.md).

---

## Installation

### Windows
1. Open **[GitHub Releases](https://github.com/charles331/zapp/releases/latest)** and download **`TV2026-<version>-x64.exe`** (or the portable `.exe`, without auto-updates).
2. Run the installer *(Windows SmartScreen may warn on unsigned open-source binaries → **More info** → **Run anyway**)*.
3. Open **Settings**, enter your Xtream Codes or M3U source, test the connection, and click **Update all**.

### Linux (Ubuntu / Debian / AppImage)
```bash
sudo apt install ./tv2026_<version>_amd64.deb   # installs mpv automatically
```
Or download the **AppImage**, ensure `mpv` and `libfuse2` are installed, then run `chmod +x TV2026-*.AppImage && ./TV2026-*.AppImage`.

### Android, Android TV & Fire TV Stick
Download the signed APK matching your device from **[Releases](https://github.com/charles331/zapp/releases/latest)**:
- **`Zapp-Android-<version>-arm64-v8a.apk`** — modern Android phones & 64-bit TV boxes
- **`Zapp-Android-<version>-armeabi-v7a.apk`** — Fire TV Stick & 32-bit Android TV boxes
- **`Zapp-Android-<version>-universal.apk`** — works on any Android device

Once installed, future updates are checked and verified directly in **Settings → Updates** (*Réglages › Mises à jour*) using `SHA256SUMS.txt` and signing certificate verification (also compatible with **Obtainium**). See [`android/README.md`](android/README.md) for details.

### Samsung TV (Tizen 5.0+)
See the step-by-step sideloading guide in [`docs/samsung-tizen-install.md`](docs/samsung-tizen-install.md).

---

## Building from Source

> Note: Internal package identifiers (`tv2026`, `io.github.charles331.tv2026`, `io.tv2026.android`, `TV2026App0`) are deliberately preserved so existing users keep their local data and seamless in-place updates.

### Desktop (Node.js 22 & pnpm 9)
```bash
pnpm install
pnpm run dev          # development mode (under WSL2: DISPLAY=:0 pnpm run dev)
pnpm run typecheck    # TypeScript checks
pnpm run lint         # ESLint
pnpm test             # Vitest unit & integration suite
pnpm run test:phone   # Playwright phone PWA end-to-end suite
```

Package installers:
- **Windows**: `pnpm run build && pnpm run package`
- **Linux**: `pnpm run package:linux`

### Android (JDK 17)
```bash
cd android
./gradlew testDebugUnitTest lintDebug assembleDebug
```

See [`ARCHITECTURE.md`](ARCHITECTURE.md) and [`CONTRIBUTING.md`](CONTRIBUTING.md) for architecture details, Conventional Commits release automation, and contribution guidelines.

---

## Tech Stack

| Layer | Technology |
|---|---|
| Desktop shell | Electron + electron-vite + electron-builder |
| Desktop & Phone UI | React + TypeScript + Tailwind CSS |
| Local storage | SQLite (`better-sqlite3`) / Room (Android) |
| Native Android / TV | Kotlin + Jetpack Compose + libVLC + Media3 ExoPlayer |
| Smart TV | Samsung Tizen (`webapis.avplay`) & LG webOS |
| Desktop media | `mpv` + `FFmpeg` + `undici` |

---

## Contributors

A huge thank-you to the contributors who helped build and shape Zapp:

- **[@bouobu](https://github.com/bouobu)** — Native Android, Android TV & Fire TV app (Live TV, EPG, replay, reminders, encrypted LAN household sync, version grouping, signed Releases & in-app updater)
- **[@Kruril](https://github.com/Kruril)** — Samsung Tizen & Android TV experience (standalone offline cache, PC ↔ TV history & favorites sync, live A/V resync, D-pad navigation & Zapp TV polish)
- **[@Lyssaen](https://github.com/Lyssaen)** — Zapp brand & UI redesign across PC (*Ciné-club de nuit*), Smart TV (`tizen-app` / `webos-app`), and the React phone PWA remote (`src/phone/`)

Want to help? Check out [`CONTRIBUTING.md`](CONTRIBUTING.md) or join [GitHub Discussions](https://github.com/charles331/zapp/discussions).

---

## Disclaimer & Legal Notice

- **Provided "AS IS"**, without warranty of any kind, under the [MIT License](LICENSE).
- **Zapp is a generic media player only.** It does not host, provide, sell, distribute, or recommend any video content, streams, playlists, or subscriptions.
- **Users are solely responsible** for ensuring they hold valid, legal access rights to any content they stream or download, and for complying with applicable local laws and provider terms.
- **No affiliation** with any IPTV provider, Xtream Codes, mpv, VLC, TMDB, or Electron.
- *Optional TMDB integration*: This product uses the TMDB API but is not endorsed or certified by TMDB.

## License

Code is licensed under the **[MIT License](LICENSE)**. Third-party bundled binaries (such as `mpv` and `FFmpeg` in Windows releases) remain under their respective licenses — see [`THIRD-PARTY.md`](THIRD-PARTY.md).
