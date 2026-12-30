# Zapp sur TV LG (webOS)

Ce dossier contient le portage LG webOS de l'application TV. **L'interface n'est pas dupliquée** : `build-ipk.mjs` assemble l'application à partir de `tizen-app/` (HTML, CSS, `app.js`, `api.js`, `xtream.js`, `loader.js`) et remplace uniquement le lecteur Samsung (`js/avplay.js`) par `js/player-webos.js` (élément HTML5 `<video>`, même interface `window.TV2026Player`).

| Fichier | Rôle |
| --- | --- |
| `appinfo.json` | Manifeste webOS (id `com.tv2026.app`, type `web`, 1920×1080, touche Retour gérée par l'app). |
| `js/player-webos.js` | Lecteur HTML5 : HLS `.m3u8`, MP4/MKV/TS selon le modèle, pistes audio/sous-titres via `audioTracks`/`textTracks`, bascule automatique vers la conversion HLS du PC (DTS/TrueHD) si le PC le signale, en cas d'erreur, ou si la TV lit l'image sans décoder le son. |
| `build-ipk.mjs` | Génère `webos-app/dist/app/` (dossier prêt à empaqueter), et le `.ipk` avec `--package`. |
| `webos-assembly.mjs` | Règles de dérivation LG (HTML, loader), partagées avec le paquet de mise à jour servi par le PC. |

Prérequis : TV LG **webOS 5 ou plus récent** (modèles 2020+ ; l'app utilise `async/await`), sur le même réseau que le PC où tourne Zapp.

## 1. Activer le mode développeur sur la TV

1. Créez un compte sur <https://webostv.developer.lge.com> (gratuit).
2. Sur la TV : LG Content Store → installez l'app **Developer Mode** → connectez-vous avec ce compte.
3. Activez **Dev Mode Status** puis **Key Server**, et redémarrez la TV si demandé. Notez l'**adresse IP** affichée et la **passphrase**.
4. La session développeur expire après 50 h : relancez l'app Developer Mode et cliquez sur **Extend** pour la prolonger.

## 2. Installer le CLI webOS sur le PC

Une seule fois (Node.js déjà présent pour Zapp) :

```bash
npm install -g @webos-tools/cli
ares --version
```

## 3. Déclarer la TV

```bash
ares-setup-device
```

Choisissez **add**, puis : nom `lgtv`, IP de la TV, port `9922`, utilisateur `prisoner`, pas de mot de passe. Récupérez ensuite la clé SSH de la TV avec la passphrase affichée dans Developer Mode :

```bash
ares-novacom --device lgtv --getkey
ares-setup-device --list
```

## 4. Construire, empaqueter, installer, lancer

Depuis la racine du dépôt :

```bash
node webos-app/build-ipk.mjs
ares-package webos-app/dist/app -o webos-app/dist
ares-install --device lgtv webos-app/dist/com.tv2026.app_1.0.0_all.ipk
ares-launch --device lgtv com.tv2026.app
```

(`node webos-app/build-ipk.mjs --package` enchaîne la construction et `ares-package`.)

Au premier lancement, saisissez l'IP du PC, le port `8765` et le code PIN (Zapp → Réglages → Application → Télécommande sur téléphone), comme sur Samsung.

## Utilisation et différences avec Samsung

- **Télécommande** : flèches, OK, Retour (code 461), touches médias et touches couleur (rouge = audio, vert = sous-titres).
- **Magic Remote** : le pointeur déplace le focus en survolant un élément ; un clic valide.
- **Quitter** : Retour depuis l'écran principal (`webOS.platformBack()` si disponible, sinon `window.close()`).
- **Mises à jour** : une fois l'app installée (étape 4, une seule fois), l'interface se met à jour automatiquement depuis le PC, comme sur Samsung : à chaque lancement, la TV récupère auprès du PC appairé la dernière version (signée, avec le lecteur LG) et l'applique. Il suffit de mettre à jour Zapp sur le PC. Réinstaller le `.ipk` n'est nécessaire que si `appinfo.json` ou `js/loader.js` changent.

## Dépannage

- `ares-install` échoue : vérifiez que Dev Mode est actif et non expiré, et que `ares-setup-device --list` montre la bonne IP.
- Journaux et console de l'app : `ares-inspect --device lgtv --app com.tv2026.app --open` (inspecteur Chrome).
- Désinstaller : `ares-install --device lgtv --remove com.tv2026.app`.
- Vidéo sans son (DTS/TrueHD) : la bascule vers la conversion audio du PC est automatique après quelques secondes ; le PC doit être allumé.
