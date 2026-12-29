# Relai Feedback TV2026 (Cloudflare Workers — 100 % gratuit)

Ce mini Worker Cloudflare (~150 lignes, zéro dépendance) permet à n'importe quel utilisateur de **TV2026** (Windows, Ubuntu/Linux, télécommande iPhone) d'envoyer un bug ou une suggestion qui crée automatiquement une **GitHub Issue** sur `charles331/zapp`, **sans avoir besoin de compte GitHub**.

- **Gratuit** : 100 000 requêtes/jour sur le plan gratuit Cloudflare Workers.
- **Sécurisé** : le token GitHub reste côté Cloudflare (jamais dans l'application), limité à **`Issues: Read and write`** sur ce seul dépôt, avec rate-limit anti-spam (5 retours / 10 min / IP) et nettoyage automatique des URLs/secrets.

## Déploiement en 3 minutes

### 1. Créer un Fine-Grained Token GitHub (permissions minimales)
1. Va sur https://github.com/settings/personal-access-tokens/new
2. **Repository access** → *Only select repositories* → **`charles331/zapp`**
3. **Repository permissions** → **Issues** : **Read and write** (laisse tout le reste à *No access*)
4. Génère et copie le token.

### 2. Déployer le Worker gratuit sur Cloudflare
```bash
cd workers/feedback-relay
npx wrangler login
npx wrangler secret put GITHUB_TOKEN   # colle le token GitHub ci-dessus
npx wrangler deploy
```
Cloudflare t'affiche l'URL publique du relai, par exemple :
`https://tv2026-feedback-relay.<ton-sous-domaine>.workers.dev`

### 3. Brancher l'URL dans TV2026
Renseigne cette URL dans `DEFAULT_FEEDBACK_RELAY_URL` dans `src/main/feedback/feedbackService.ts` (ou via la variable d'environnement `TV2026_FEEDBACK_URL` pour tester en local).

Tant que `DEFAULT_FEEDBACK_RELAY_URL` n'est pas configurée (ou si le PC est hors-ligne), TV2026 propose automatiquement un bouton de secours **« Ouvrir sur GitHub »** pré-rempli et **« Copier le rapport »**.
