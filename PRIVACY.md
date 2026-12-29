# Politique de confidentialité — TV2026

**TV2026** est un lecteur multimédia local et open source. **Aucune donnée personnelle ni télémétrie n’est collectée, vendue ou transmise à l’auteur ou à des tiers.**

---

## 1. Données stockées localement uniquement

Toutes vos données restent exclusivement sur vos propres appareils :

- **Sur PC (Windows / Linux)** :
  - Vos identifiants Xtream Codes ou URL M3U et votre éventuelle clé API TMDB sont chiffrés à l’aide du trousseau du système d’exploitation (`Electron safeStorage` : DPAPI sous Windows, GNOME Keyring / KWallet sous Linux).
  - Le catalogue, le guide TV (EPG), les favoris, l’historique de reprise et les préférences sont stockés dans une base SQLite locale dans votre dossier utilisateur.
  - Les journaux techniques locaux masquent automatiquement les mots de passe, jetons et URLs de flux.
- **Sur TV Samsung (Tizen)** :
  - Le jeton d’appairage LAN et, en mode autonome, vos accès Xtream sont stockés localement sur la TV (chiffrés en AES-256-GCM via WebCrypto). Vous pouvez les effacer à tout moment dans `⚙ Connexion`. La TV garde aussi une copie de l’historique de reprise et des favoris, échangée uniquement avec votre PC sur le réseau local.
- **Sur Android / Android TV (application native)** :
  - Les mots de passe des fournisseurs et l’éventuelle clé TMDB sont chiffrés avec le **Keystore Android** ; le catalogue, la reprise, « Vu », « Ma liste » et les préférences sont dans une base locale de l’application.
  - Les journaux techniques masquent les identifiants et les URLs de flux.
  - **Appareils de la maison** (désactivé tant que vous n’appairez pas deux appareils) : les appareils appairés par code à 6 chiffres échangent fournisseurs (mots de passe compris), reprise, « Vu », « Ma liste » et réglages **uniquement sur votre réseau local**, chiffrés de bout en bout avec une clé propre à votre foyer. Aucun serveur, aucun compte, rien ne passe par Internet. « Quitter » dans les Réglages efface la clé du foyer.
  - **Recherche vocale sur TV** : l’autorisation micro est demandée au premier usage ; l’app n’écoute que pendant la fenêtre « Je vous écoute… », via le service de reconnaissance vocale du système (Google sur Android TV), et n’enregistre rien.
- **Sur téléphone (PWA / Safari)** :
  - Un cookie de session `HttpOnly; SameSite=Strict` propre à votre réseau local mémorise l’appairage avec votre PC.

## 2. Connexions réseau effectuées par l’application

TV2026 ne contacte **que** les services suivants :

1. **Votre propre fournisseur IPTV** (Xtream Codes ou playlist M3U/XMLTV) configuré par vos soins.
2. **Votre réseau local (LAN)** uniquement si vous activez volontairement l’option *Télécommande sur téléphone / TV Samsung* (désactivée par défaut), ou, sur Android, si vous appairez des *Appareils de la maison*.
3. **TMDB** (`api.themoviedb.org`) uniquement si vous choisissez de saisir votre propre clé API TMDB dans les Réglages. Sur Android, les titres et années du catalogue lui sont alors envoyés pour trouver genres, distribution et titres similaires.
4. **Le service de reconnaissance vocale de l’appareil** (Android TV) uniquement quand vous utilisez le bouton micro de la recherche.
5. **GitHub Releases** (`github.com`, `api.github.com` et le serveur de fichiers de GitHub `release-assets.githubusercontent.com`) pour vérifier la disponibilité des mises à jour de TV2026, y compris de l’application Android (une fois par jour et à la demande dans les Réglages), et les télécharger (aucune donnée utilisateur n’est envoyée).

## 3. Contenu & responsabilité

TV2026 est un **lecteur multimédia vide** : il ne fournit, n’héberge ni ne recommande aucun flux, chaîne ou contenu audiovisuel.
