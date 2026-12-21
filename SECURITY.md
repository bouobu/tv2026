# Politique de sécurité

## Signaler une vulnérabilité

Merci de **ne pas** ouvrir d'issue publique pour une faille de sécurité.

Utilisez la fonction privée de GitHub : onglet **Security → Report a vulnerability**
(*Private vulnerability reporting*) sur le dépôt.

Merci d'inclure une description, les étapes de reproduction et l'impact estimé.
Une réponse vous sera apportée dès que possible.

## Périmètre

TV2026 est un client de bureau, accompagné de clients TV Samsung et Android.
Points d'attention particuliers :

- **Identifiants Xtream et clé TMDB** : chiffrés via `safeStorage` (clé de l'OS),
  stockés localement, jamais en clair en base ni dans les logs, jamais exposés au
  processus de rendu.
- **Client Android** : mots de passe et clé TMDB chiffrés par le Keystore
  Android ; journaux nettoyés des identifiants. La synchronisation *Appareils de
  la maison* s'appaire par SPAKE2 (code à 6 chiffres, 5 essais au total, 5 minutes, usage unique) puis
  chiffre chaque connexion en AES-GCM avec des clés de session dérivées de la clé
  du foyer ; elle ne fonctionne que sur le réseau local (Wi-Fi ou Ethernet, adresses privées
  seulement ; DNS-SD, port 47820) et seulement quand l'app est ouverte.
  « Oublier » un appareil ne lui retire pas la clé du foyer : pour l'exclure
  vraiment, utiliser « Quitter » sur cet appareil.
- **Mises à jour de l'application** : distribuées via GitHub Releases
  (`electron-updater`). L'app ne fait que **détecter** les nouvelles versions ;
  le téléchargement puis l'installation (installeur NSIS **visible**) ne sont
  déclenchés que sur **action explicite de l'utilisateur**.
- **Sécurité Electron** : `contextIsolation`, `sandbox`, `nodeIntegration: false`,
  CSP restrictive, navigation externe bloquée.

## Versions supportées

Seule la **dernière version** publiée reçoit des correctifs de sécurité.
