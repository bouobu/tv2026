# Zapp

> *Anciennement TV2026 — les identifiants internes (`tv2026`, `io.tv2026.android`, `TV2026App0`) restent inchangés afin de préserver les données locales et les mises à jour automatiques.*

Lecteur multimédia et gestionnaire de téléchargements hors-ligne (**Windows** et **Linux**)
pour sources **Xtream Codes** et **playlists M3U**, accompagné d’une **télécommande / lecteur PWA mobile (iPhone / Android)**, d’un **client TV Samsung (Tizen 5.0+)** et d’un **client natif Android / Android TV**.

> Construit avec Electron + React + TypeScript. Voir [`ARCHITECTURE.md`](ARCHITECTURE.md),
> [`PRIVACY.md`](PRIVACY.md) et [`THIRD-PARTY.md`](THIRD-PARTY.md).

---

## ⚠️ Avertissement & responsabilité

**À lire avant toute utilisation.**

- **Logiciel fourni « EN L'ÉTAT », sans aucune garantie**, conformément à la
  [licence MIT](LICENSE). L'auteur **décline toute responsabilité** quant à
  l'utilisation qui en est faite et aux éventuels dommages directs ou indirects.
- **TV2026 est un simple client générique.** Il n'héberge, ne fournit, ne distribue
  et n'inclut **aucun contenu vidéo**, **aucun flux**, **aucun identifiant** et
  **aucun abonnement**. C'est l'équivalent d'un lecteur multimédia : il se connecte
  à un service que **vous** fournissez et configurez vous-même.
- **L'utilisateur est seul et entièrement responsable** de son usage. Il lui
  appartient de disposer d'un **abonnement valide et légal** et de **tous les droits
  nécessaires** sur les contenus auxquels il accède, qu'il visionne ou qu'il
  télécharge.
- **Usage strictement personnel et privé.** L'utilisateur doit respecter les lois
  applicables dans sa juridiction, ainsi que le droit d'auteur et les conditions
  d'utilisation de son fournisseur.
- **Aucune affiliation.** Ce projet n'est lié, parrainé ni approuvé par aucun
  fournisseur IPTV, ni par les projets Xtream Codes, mpv ou Electron.

*Ce texte n'est pas un avis juridique. En cas de doute sur la légalité d'un usage,
consultez un professionnel du droit.*

---

## Fonctionnalités

- 🔐 **Xtream Codes & Playlists M3U** : identifiants **chiffrés** localement via le trousseau OS (`safeStorage`), jamais stockés en clair.
- 🎬 **Films (VOD)** : catégories, tri, recherche rapide, posters, fiches détaillées (synopsis, casting, bande-annonce, note TMDB & lien IMDb optionnels).
- 📺 **Séries** : saisons et épisodes, lecture et téléchargement par épisode ou par saison.
- 📡 **Direct (TV) & Guide TV (EPG)** : chaînes par catégories, programme en cours / à suivre et **recherche plein texte dans le guide TV**.
- ⬇️ **Téléchargement hors-ligne** : file d’attente séquentielle, reprise après coupure, gestion de la bibliothèque locale.
- 📱 **Zapp sur téléphone (page web iPhone / Android, télécommande et lecteur)** : catalogue, recherche et « Mes titres » avec le même style que l’app, appairage par QR code ou code PIN à 6 chiffres, lecteur Safari HLS intégré (avec repli VLC), recherche dans le Guide TV, lancement et pilotage direct sur la **TV**, le **PC** ou le **téléphone**.
- 📺 **Client TV Samsung (Tizen 5.0+)** : lecture 4K HDR native (`webapis.avplay`), conversion audio DTS/TrueHD automatique via le PC, mode hybride (PC + mode autonome PC éteint auto-configuré), mises à jour automatiques OTA depuis le PC. *(Installation par sideload développeur — voir [`docs/samsung-tizen-install.md`](docs/samsung-tizen-install.md).)*
- 🤖 **Client Android / Android TV** (natif, autonome, sans PC) : catalogue hors-ligne, plusieurs fournisseurs, versions regroupées, lecteurs VLC et ExoPlayer, téléchargements, « Ma liste », nouveaux épisodes, recherche vocale, et **synchronisation entre les appareils de la maison** (téléphone ↔ box, sur le Wi-Fi local) avec lancement « Sur la TV » depuis le téléphone. *(Voir [`android/README.md`](android/README.md).)*
- ▶️ **Lecture PC via mpv** et remux HLS / audio via **FFmpeg** (embarqués sous Windows, voir [`THIRD-PARTY.md`](THIRD-PARTY.md)).
- 🔄 **Mises à jour intégrées** de l’application (via GitHub Releases) sur demande de l’utilisateur.

> ℹ️ **Contrainte importante** : la plupart des abonnements n'autorisent
> **qu'une seule connexion simultanée**. L'app en tient compte : les
> téléchargements sont **séquentiels** et se **mettent en pause pendant la lecture
> en streaming** (la lecture d'un fichier déjà téléchargé, elle, n'utilise pas de
> connexion).

---

## Installation (utilisateur)

1. Ouvrez la page **[Releases](https://github.com/charles331/zapp/releases)** du dépôt.
2. Téléchargez l'installeur **`TV2026-<version>-x64.exe`**.
3. Lancez-le. Windows peut afficher un avertissement **SmartScreen** (l'application
   n'est pas signée) → **« Informations complémentaires »** puis
   **« Exécuter quand même »**.
4. Suivez l'installation (un raccourci bureau est créé).

> Une version **portable** (`...-portable.exe`) est aussi fournie : elle se lance
> sans installation, **mais ne bénéficie pas de la mise à jour automatique**.

### Ubuntu / Debian

Sur la même page **Releases**, téléchargez **`tv2026_<version>_amd64.deb`**, puis :

```bash
sudo apt install ./tv2026_<version>_amd64.deb   # installe aussi mpv (lecture vidéo)
```

L'application apparaît dans le menu sous **TV2026**. Désinstallation :
`sudo apt remove tv2026`.

Autre distribution : prenez l'**AppImage** (`TV2026-<version>-x86_64.AppImage`),
installez **mpv** et **libfuse2** avec votre gestionnaire de paquets, puis
`chmod +x TV2026-*.AppImage && ./TV2026-*.AppImage`.

> Les identifiants sont chiffrés via le **trousseau du système** (GNOME Keyring /
> KWallet), présent dans une session de bureau normale. Sans trousseau (ex. WSL),
> l'application ne peut pas les enregistrer.

**Premier lancement** : *Réglages* → saisir l'URL et les identifiants du fournisseur
→ *Tester la connexion* → *Rafraîchir le catalogue* (et *les séries* / *le direct*)
→ parcourir, lire et télécharger. Un bouton **« Tout mettre à jour »** (barre de
gauche) rafraîchit films + séries + direct en une fois.

> ⭐ **Notes TMDB / lien IMDb (optionnel)** : dans *Réglages → Notes des films
> (TMDB)*, collez une **clé API TMDB** (gratuite, *API Key v3* sur
> [themoviedb.org](https://www.themoviedb.org/settings/api)) pour afficher la note
> communautaire à jour et un lien IMDb sur les fiches films. La clé est stockée
> **chiffrée** localement.

### Mise à jour

Avec l'installeur Windows, le `.deb` ou l'AppImage, l'app **vérifie** au démarrage (et périodiquement) s'il existe
une version plus récente sur GitHub Releases et vous **en informe** — rien n'est
téléchargé ni installé sans votre accord. Dans *Réglages*, cliquez sur
**« Télécharger la mise à jour »** (progression affichée en direct), puis sur
**« Installer maintenant »** : l'application se ferme, l'installeur s'exécute
**de façon visible**, et l'application redémarre dans la nouvelle version.

---

## Compilation depuis les sources

> `better-sqlite3` est un module natif compilé pour chaque système : le `.exe` se
> construit **sous Windows**, le `.deb` / l'AppImage **sous Linux** (WSL2 compris).

### Option A — via GitHub Actions (recommandé, automatique)

Les Releases sont **entièrement automatisées** par
[`.github/workflows/release.yml`](.github/workflows/release.yml) (semantic-release).
À chaque **fusion sur `main`**, les messages de commit ([Conventional
Commits](https://www.conventionalcommits.org/)) déterminent la prochaine version
(semver), l'installeur Windows est construit, et une **Release GitHub publiée**
automatiquement (avec notes de version + `latest.yml` pour l'auto-MAJ). Un second
job (Ubuntu) y ajoute le `.deb`, l'AppImage et `latest-linux.yml`.

| Préfixe de commit | Effet sur la version |
|---|---|
| `fix:` / `perf:` / `revert:` | **patch** (0.1.1 → 0.1.2) |
| `feat:` | **minor** (0.1.1 → 0.2.0) |
| `feat!:` ou `BREAKING CHANGE:` | **major** (0.1.1 → 1.0.0) |
| `docs:` / `chore:` / `ci:` / `refactor:` / `test:` / `build:` / `style:` | **aucune release** |

> Aucun `git tag` ni bump manuel de `package.json` : tout est piloté par les commits.

> 🛡️ **Garde-fou.** [`pr-title.yml`](.github/workflows/pr-title.yml) valide que le
> **titre de chaque PR** respecte la convention. **Fusionnez en _squash_** : le
> titre de la PR devient alors le commit lu par semantic-release. Pour bloquer la
> fusion d'un titre non conforme, exigez ce check dans *Settings → Branches →
> Branch protection*.

Un build de test **sans publication** (artefact téléchargeable) reste possible via
[`build-windows.yml`](.github/workflows/build-windows.yml) → onglet
**Actions → Build Windows (manuel) → Run workflow** (et
[`build-linux.yml`](.github/workflows/build-linux.yml) pour Linux).

### Option B — sur une machine Windows

Prérequis : **Node.js 22** et **pnpm 9** (aucun compilateur : better-sqlite3 est
fourni précompilé).

```powershell
pnpm install
pnpm run build
pnpm run package      # produit release/TV2026-<version>-x64.exe
```

Pour la lecture vidéo, déposez un build **mpv Windows x64** (`mpv.exe` + DLL) dans
`resources/bin/win/` avant `pnpm run package` (le CI le fait automatiquement).

### Option C — sous Linux (ou WSL2)

```bash
pnpm install
pnpm run package:linux   # produit release/*.deb et release/*.AppImage
```

mpv n'est pas embarqué sous Linux : il vient de la distribution (`sudo apt install mpv`).

---

## Développement (sous WSL2)

```bash
pnpm install
DISPLAY=:0 pnpm run dev   # lance l'app en mode dev (GUI via WSLg)
pnpm run typecheck  # vérification TypeScript
pnpm run lint       # ESLint
pnpm run build:phone  # page Zapp du téléphone (src/phone → out/phone)
pnpm run test:phone   # la construit, puis l'essaie dans un navigateur masqué
```

> La page du téléphone est lue une fois, au démarrage : après `build:phone`,
> relancez TV2026. Sans elle, l'app répond 503 au téléphone et le dit.
>
> Il lui faut au moins **iOS / Safari 15.0** ou **Chrome 100**. Ce plancher est fixé
> dans `vite.phone.config.ts` et vérifié sur les fichiers construits par
> `test/phone/browserFloor.test.ts`. En dessous, ou si la page ne démarre pas,
> `src/phone/boot.js` le dit au lieu de laisser un écran vide.

> Quirk WSL2 : les scripts neutralisent `ELECTRON_RUN_AS_NODE` (`env -u`) pour
> qu'Electron démarre correctement. Si la fenêtre ne s'ouvre pas (« Missing X
> server or $DISPLAY »), exportez `DISPLAY=:0`.
>
> En mode dev uniquement, les identifiants peuvent venir d'un fichier `.env` à la
> racine (`XTREAM_URL`, `XTREAM_USER`, `XTREAM_PASS`), ignoré par git — utile sous
> WSL où le trousseau du système manque.

---

## Pile technique

| Couche | Technologie |
|---|---|
| Shell desktop | Electron + electron-vite |
| Interface | React + TypeScript + TailwindCSS |
| Données locales | SQLite (better-sqlite3) |
| Réseau | undici |
| Lecture vidéo | mpv |
| Packaging / MAJ | electron-builder + electron-updater |

Architecture détaillée : [`ARCHITECTURE.md`](ARCHITECTURE.md).

---

## Licence

Le **code** de TV2026 est distribué sous licence **MIT**. Voir [`LICENSE`](LICENSE).

### Composants tiers

Les **Releases** (installeur Windows) embarquent des composants sous leurs propres
licences — voir [`THIRD-PARTY.md`](THIRD-PARTY.md). En particulier :

- **mpv** (lecteur vidéo) est sous **GPLv2+/LGPL** et distribué **tel quel,
  comme exécutable séparé** (TV2026 ne fait que l'invoquer) ; son code source et
  sa licence sont référencés dans `THIRD-PARTY.md`.
- La fonction de note utilise l'**API TMDB** avec votre propre clé :
  *This product uses the TMDB API but is not endorsed or certified by TMDB.*

Voir aussi [`SECURITY.md`](SECURITY.md) et [`CONTRIBUTING.md`](CONTRIBUTING.md).
