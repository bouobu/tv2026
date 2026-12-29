<div align="center">

<img src="docs/brand/social-preview.png" alt="Zapp — Lecteur multimédia et IPTV open-source multi-plateformes" width="840" />

<br />

[![Dernière Release](https://img.shields.io/github/v/release/charles331/zapp?color=ff7a59&label=Release&logo=github)](https://github.com/charles331/zapp/releases/latest)
[![CI](https://img.shields.io/github/actions/workflow/status/charles331/zapp/ci.yml?branch=main&label=CI&logo=githubactions&logoColor=white)](https://github.com/charles331/zapp/actions/workflows/ci.yml)
[![Build Android](https://img.shields.io/github/actions/workflow/status/charles331/zapp/android.yml?branch=main&label=Android&logo=android&logoColor=white)](https://github.com/charles331/zapp/actions/workflows/android.yml)
[![CodeQL](https://img.shields.io/github/actions/workflow/status/charles331/zapp/codeql.yml?branch=main&label=CodeQL&logo=github)](https://github.com/charles331/zapp/actions/workflows/codeql.yml)
[![Licence MIT](https://img.shields.io/badge/Licence-MIT-3dd6c3.svg)](LICENSE)

**Lecteur multimédia et gestionnaire hors-ligne open-source pour Xtream Codes & M3U.**<br />
PC (Windows & Linux), Android / Android TV / Fire TV Stick, TV Samsung Tizen, LG webOS et télécommande PWA iPhone/Android.

[Télécharger la dernière version](https://github.com/charles331/zapp/releases/latest) · [🇬🇧 English README](README.md) · [Discussions](https://github.com/charles331/zapp/discussions) · [Doc Android](android/README.md) · [Confidentialité](PRIVACY.md)

</div>

---

> *Anciennement TV2026 — les identifiants internes (`tv2026`, `io.github.charles331.tv2026`, `io.tv2026.android`, `TV2026App0`) restent volontairement inchangés afin de préserver vos données locales et les mises à jour automatiques.*

> **Client générique uniquement.** Zapp ne fournit, n'héberge et n'inclut **aucun flux, chaîne ni abonnement**. Zéro télémétrie, zéro compte cloud. Voir [Avertissement & responsabilité](#avertissement--responsabilité).

## Plateformes supportées

| Plateforme | Lecteur | Points forts | Installation |
|---|---|---|---|
| **Windows (x64)** | `mpv` + `FFmpeg` (embarqués) | Catalogue, Guide TV, téléchargements hors-ligne, bibliothèque NAS, serveur télécommande & mises à jour intégrées | [`TV2026-*-x64.exe`](https://github.com/charles331/zapp/releases/latest) |
| **Linux (Ubuntu / Debian / AppImage)** | `mpv` système | Même app desktop, trousseau GNOME Keyring / KWallet, mises à jour intégrées | [`.deb` / `.AppImage`](https://github.com/charles331/zapp/releases/latest) |
| **Android, Android TV & Fire TV Stick** | `libVLC` & `ExoPlayer` (au choix) | Autonome sans PC, versions regroupées, Direct/Guide/Replay/Rappels, recherche vocale, synchro LAN chiffrée (« Appareils de la maison »), mises à jour signées dans l'app | [`Zapp-Android-*.apk`](https://github.com/charles331/zapp/releases/latest) |
| **Télécommande & lecteur téléphone (PWA)** | Safari HLS / Chrome + repli VLC | Servie par le PC sur le réseau local, appairage QR/PIN, pavé télécommande, catalogue, recherche Guide TV, lancement sur TV / PC / téléphone | Intégrée à l'app PC |
| **TV Samsung (Tizen 5.0+)** | `webapis.avplay` natif (4K HDR) | Mode hybride PC + autonome (cache IndexedDB), resynchro audio Direct, conversion DTS/TrueHD via le PC, MAJ OTA depuis le PC | [Guide Tizen](docs/samsung-tizen-install.md) |
| **TV LG (webOS)** | Lecteur natif webOS | Même interface TV Zapp, couplée au PC | [`webos-app/`](webos-app/) |

---

## Fonctionnalités

- 🔐 **Xtream Codes & Playlists M3U** : sources multiples, identifiants **chiffrés** localement via le trousseau OS (`safeStorage` / Android Keystore), jamais stockés en clair.
- 🎬 **Films (VOD) & Séries** : catégories, recherche tolérante sans accents, tri, recommandations locales (« Pour toi »), fiches détaillées (synopsis, casting, bande-annonce, note TMDB & lien IMDb optionnels avec votre propre clé API TMDB).
- 📡 **Direct (TV) & Guide TV (EPG)** : chaînes par catégories, programme en cours / à suivre, recherche plein texte dans le Guide TV, replay, rappels et enregistrements programmés (PC).
- ⬇️ **Téléchargement hors-ligne & Bibliothèque NAS** : file séquentielle avec reprise après coupure, dossiers locaux/NAS en lecture seule (`Films` / `Séries`), détection automatique des pistes audio/sous-titres et récupération d'affiches TMDB via `{imdb-tt…}`.
- 🏠 **Appareils de la maison (Android / TV)** : synchronisation chiffrée sur le Wi-Fi local par code à 6 chiffres (fournisseurs, reprises, « Vu », Ma liste, chaînes favorites, rappels) et lancement « Sur la TV » depuis le téléphone.
- 🔄 **Mises à jour intégrées** : via GitHub Releases (vérification SHA-256 + certificat signataire sur Android).

> ℹ️ **Gestion de la connexion unique** : la plupart des abonnements n'autorisent qu'une seule connexion simultanée. Zapp met automatiquement les téléchargements en pause pendant une lecture en streaming, puis les reprend ensuite (la lecture d'un fichier déjà sur le PC ou le NAS n'utilise aucune connexion).

---

## Installation (utilisateur)

### Windows
1. Ouvrez la page **[Releases](https://github.com/charles331/zapp/releases/latest)** et téléchargez **`TV2026-<version>-x64.exe`** (ou la version portable `...-portable.exe`, sans mise à jour automatique).
2. Lancez l'installeur *(Windows SmartScreen peut afficher un avertissement → **Informations complémentaires** → **Exécuter quand même**)*.
3. Au premier lancement : *Réglages* → saisissez l'URL et les identifiants de votre fournisseur → *Tester la connexion* → **Tout mettre à jour**.

### Ubuntu / Debian / Linux
```bash
sudo apt install ./tv2026_<version>_amd64.deb   # installe aussi mpv
```
Autre distribution : téléchargez l'**AppImage** (`TV2026-<version>-x86_64.AppImage`), installez `mpv` et `libfuse2`, puis `chmod +x TV2026-*.AppImage && ./TV2026-*.AppImage`.

> Les identifiants sont chiffrés via le **trousseau du système** (GNOME Keyring / KWallet), présent dans une session de bureau normale.

### Android, Android TV & Fire TV Stick
Téléchargez l'APK signé adapté depuis **[Releases](https://github.com/charles331/zapp/releases/latest)** :
- **`Zapp-Android-<version>-arm64-v8a.apk`** — téléphones Android récents et box 64 bits
- **`Zapp-Android-<version>-armeabi-v7a.apk`** — **Fire TV Stick** et box Android TV 32 bits
- **`Zapp-Android-<version>-universal.apk`** — tous appareils

Les mises à jour suivantes se font ensuite directement dans **Réglages › Mises à jour** (ou via **Obtainium**). Voir [`android/README.md`](android/README.md).

### TV Samsung (Tizen 5.0+)
Installation par sideload développeur : voir [`docs/samsung-tizen-install.md`](docs/samsung-tizen-install.md).

---

## Compilation & développement

Les Releases sont automatisées par [`.github/workflows/release.yml`](.github/workflows/release.yml) (Conventional Commits via `semantic-release` : Windows `.exe`, Linux `.deb`/`.AppImage`, et APK Android signés).

```bash
pnpm install
DISPLAY=:0 pnpm run dev   # mode dev (GUI via WSLg sous WSL2)
pnpm run typecheck        # vérification TypeScript
pnpm run lint             # ESLint
pnpm test                 # tests unitaires et d'intégration
pnpm run test:phone       # tests E2E Playwright de la page téléphone
```

Packaging local :
- **Windows** (Node.js 22 + pnpm 9) : `pnpm run build && pnpm run package`
- **Linux / WSL2** : `pnpm run package:linux`
- **Android** (JDK 17) : `cd android && ./gradlew testDebugUnitTest lintDebug assembleDebug`

> En mode dev sous WSL2 (sans trousseau système), les identifiants peuvent venir d'un fichier `.env` ignoré par git (`XTREAM_URL`, `XTREAM_USER`, `XTREAM_PASS`).

Voir aussi [`ARCHITECTURE.md`](ARCHITECTURE.md), [`CONTRIBUTING.md`](CONTRIBUTING.md), [`PRIVACY.md`](PRIVACY.md) et [`SECURITY.md`](SECURITY.md).

---

## Contributeurs

Un grand merci aux contributeurs qui font avancer Zapp :

- **[@bouobu](https://github.com/bouobu)** — Application native Android, Android TV & Fire TV (Direct, Guide TV, replay, rappels, synchronisation LAN chiffrée « Appareils de la maison », regroupement de versions, APK signés & mises à jour intégrées)
- **[@Kruril](https://github.com/Kruril)** — Expérience TV Samsung Tizen & Android TV (cache autonome hors-ligne, synchro historique & favoris PC ↔ TV, resynchro audio Direct, navigation télécommande & finition Zapp TV)
- **[@Lyssaen](https://github.com/Lyssaen)** — Identité visuelle et refonte Zapp sur PC (*Ciné-club de nuit*), TV (`tizen-app` / `webos-app`) et nouvelle app web téléphone en React (`src/phone/`)

Envie de contribuer ? Consultez [`CONTRIBUTING.md`](CONTRIBUTING.md) ou rejoignez les [Discussions GitHub](https://github.com/charles331/zapp/discussions).

---

## Avertissement & responsabilité

- **Logiciel fourni « EN L'ÉTAT », sans aucune garantie**, conformément à la [licence MIT](LICENSE). L'auteur décline toute responsabilité quant à l'utilisation qui en est faite.
- **Zapp est un simple client générique.** Il n'héberge, ne fournit, ne distribue et n'inclut aucun contenu vidéo, aucun flux, aucun identifiant et aucun abonnement.
- **L'utilisateur est seul responsable** de disposer d'un abonnement valide et légal et de tous les droits nécessaires sur les contenus consultés ou téléchargés, dans un cadre strictement personnel et privé.
- **Aucune affiliation** avec un fournisseur IPTV, Xtream Codes, mpv, VLC, TMDB ou Electron.
- *Notes et fiches TMDB optionnelles* : *This product uses the TMDB API but is not endorsed or certified by TMDB.*

## Licence

Le code est distribué sous licence **[MIT](LICENSE)**. Les composants tiers embarqués dans les Releases (ex. `mpv` et `FFmpeg` sous Windows) restent sous leurs licences respectives — voir [`THIRD-PARTY.md`](THIRD-PARTY.md).
