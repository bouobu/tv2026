# Composants tiers / Third-party notices

TV2026 est distribué sous licence **MIT** (voir [`LICENSE`](LICENSE)). Les
**Releases** (installeur Windows) embarquent toutefois des composants tiers sous
leurs propres licences, listés ci-dessous.

---

## mpv (lecteur vidéo) — GPLv2+/LGPL

L'installeur embarque le lecteur **mpv** (`mpv.exe` et ses DLLs) pour la lecture
vidéo. **mpv n'est PAS couvert par la licence MIT de TV2026** : il est distribué
**tel quel, comme exécutable séparé** (TV2026 ne fait que l'invoquer au runtime,
sans liaison statique), sous licence **GNU GPLv2-or-later** (avec des parties en
**LGPL**).

- Site / sources : <https://mpv.io> — code source : <https://github.com/mpv-player/mpv>
- Le binaire Windows embarqué provient des builds **zhongfly/mpv-winbuild** :
  <https://github.com/zhongfly/mpv-winbuild> (qui publient le build **et** les
  sources correspondantes). La version exacte utilisée est celle récupérée par le
  workflow de release au moment du build.
- Les textes de licence de mpv (et de ses bibliothèques, dont FFmpeg) sont
  inclus dans l'installeur, dans le dossier `resources/bin/` aux côtés du binaire.

Conformément à la GPL/LGPL, le code source de mpv correspondant au binaire
distribué est disponible aux liens ci-dessus.

> Si vous compilez TV2026 vous-même sans déposer de binaire mpv, l'application
> n'embarque alors aucun composant GPL (elle utilisera un `mpv` présent sur le
> PATH système, le cas échéant).

---

## FFmpeg & ffprobe (remux HLS / conversion audio) — GPLv3

L’installeur Windows embarque **FFmpeg** (`ffmpeg.exe` et `ffprobe.exe`) pour
l’analyse des pistes audio (détection DTS/TrueHD sur TV Samsung) et le remuxage
HLS à la volée (lecture sur Safari iPhone et conversion audio TV). **FFmpeg n’est
PAS couvert par la licence MIT de TV2026** : il est distribué **tel quel, comme
exécutable séparé** invoqué en sous-processus au runtime (aucune liaison
statique ou dynamique), sous licence **GNU GPLv3**.

- Site / sources FFmpeg : <https://ffmpeg.org> — code source : <https://github.com/FFmpeg/FFmpeg>
- Les binaires Windows embarqués (`ffmpeg-n8.1.4-...-win64-gpl-8.1.zip`, vérifiés
  par SHA-256 dans les workflows CI/Release) proviennent des builds officiels
  **FFmpeg-Builds** : <https://github.com/FFmpeg-Builds/FFmpeg-Builds> (qui
  publient les scripts de build et les sources correspondantes).
- Le texte de licence (`FFMPEG-LICENSE.txt`) est inclus dans l’installeur Windows
  dans `resources/bin/` aux côtés des binaires.
- Sous Linux (`.deb`), `ffmpeg` n’est pas embarqué : il est installé séparément
  par le gestionnaire de paquets (`Recommends: mpv, ffmpeg`).

Conformément à la GPLv3, le code source correspondant aux binaires distribués
est disponible aux liens ci-dessus.

---

## TMDB (notes des films) — attribution requise

La fonctionnalité de note communautaire utilise l'API de **The Movie Database
(TMDB)**, avec **la clé API de l'utilisateur** (saisie dans les Réglages, stockée
chiffrée localement). TV2026 n'inclut aucune donnée TMDB ; elle est récupérée à
la demande.

> **This product uses the TMDB API but is not endorsed or certified by TMDB.**

Voir les conditions d'utilisation de TMDB : <https://www.themoviedb.org/api-terms-of-use>

---

## Dépendances applicatives (npm)

Les bibliothèques runtime principales sont distribuées sous des licences
permissives (essentiellement **MIT**) :

| Composant | Licence | Rôle |
|---|---|---|
| Electron | MIT | shell de bureau |
| React / React-DOM | MIT | interface |
| better-sqlite3 | MIT | cache local |
| undici | MIT | client HTTP |
| electron-updater | MIT | mises à jour auto |
| bonjour-service (avec multicast-dns, dns-packet, thunky, @leichtgewicht/ip-codec, fast-deep-equal) | MIT | recherche des appareils de la maison sur le réseau local |

La liste complète et exacte est dans `package.json` / `pnpm-lock.yaml`.

---

## Polices — SIL Open Font License 1.1

**Bricolage Grotesque** (titres) et **Inter** (texte), embarquées dans l'application de bureau (`src/renderer/src/assets/fonts/`, licences à côté des fichiers) et, en sous-ensemble latin, dans l'application TV Samsung / LG (`tizen-app/css/app.css`) et dans l'application Android (`android/app/src/main/res/font/`, licences dans `assets/licenses/`).

---

## Client Android (`android/`)

L’APK Android embarque :

| Composant | Licence | Rôle |
|---|---|---|
| libVLC (VideoLAN, `libvlc-all`) | LGPL 2.1+ | lecteur vidéo |
| Media3 ExoPlayer (AndroidX) | Apache 2.0 | lecteur vidéo (décodeurs de l’appareil) |
| AndroidX, Jetpack Compose, Room, Paging | Apache 2.0 | interface, base locale |
| OkHttp | Apache 2.0 | client HTTP |
| kotlinx.coroutines, kotlinx.serialization | Apache 2.0 | asynchrone, JSON |
| Coil | Apache 2.0 | images |

**libVLC n’est PAS couvert par la licence MIT de TV2026** : il est utilisé tel
quel, en bibliothèque dynamique (`.so`) chargée au runtime, sous **LGPL 2.1 ou
ultérieure**. Code source : <https://code.videolan.org/videolan/vlc-android>.
La liste exacte des versions est dans `android/gradle/libs.versions.toml`.

---

## Marques

TV2026 n'est lié, parrainé ni approuvé par aucun fournisseur IPTV, ni par les
projets Xtream Codes, mpv, VLC, Electron, Android ou TMDB. Toutes les marques appartiennent à
leurs détenteurs respectifs.
