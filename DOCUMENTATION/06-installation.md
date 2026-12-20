# Installation pas à pas

De la machine nue au premier message envoyé, sans Docker ni base de données externe. Comptez quinze minutes, dont l'essentiel à attendre `npm ci` et le build.

Chaque commande est celle du dépôt (`package.json:10-23`). Les valeurs sensibles sont notées `<...>` : n'en copiez aucune depuis cette page.

---

## Vue d'ensemble

```sh
git clone <URL-du-dépôt> nevadots && cd nevadots
npm ci
cp .env.example .env        # puis éditer .env (2 variables à ajouter)
npm run build
npm start
```

Puis, dans le navigateur : `http://127.0.0.1:4310/bootstrap` pour créer le premier compte, `/login` ensuite, et un provider de modèle configuré pour obtenir une réponse.

Le détail de chaque étape, et les pièges, suivent.

---

## 1. Récupérer le code

```sh
git clone <URL-du-dépôt> nevadots
cd nevadots
```

Placez le dépôt dans un dossier stable (`/opt/nevadots` par exemple) : les chemins `data/`, `dist/` et `.env` sont relatifs au dossier de travail. Un déplacement ultérieur casse l'unité systemd et le service navigateur.

## 2. Installer les dépendances

```sh
npm ci
```

`npm ci` (et non `npm install`) installe exactement le `package-lock.json` : c'est ce que fait l'image Docker (`Dockerfile:7`) et c'est reproductible. Comptez ~1,1 Go de `node_modules` en développement.

Si `npm ci` échoue sur un module natif (`re2`), vérifiez d'abord votre version de Node — la cause la plus fréquente est un Node 22 ou antérieur.

## 3. Créer le fichier d'environnement

```sh
cp .env.example .env
chmod 600 .env
```

`.env` n'est jamais versionné (`.dockerignore:4-5`) et ne doit jamais l'être. Il contient des secrets en clair.

### Ce que `cp` ne suffit pas à faire

`.env.example` est un **modèle commenté**. Deux variables indispensables y sont volontairement commentées. Après la copie, ajoutez-les à la main :

| Variable | Pourquoi elle est obligatoire | Preuve |
| --- | --- | --- |
| `ADMIN_MASTER_PASSWORD` | Le serveur **refuse de démarrer** sans elle | `src/server/auth-store.ts:84-90`, appelé par `index.ts:36` |
| `SECRETS_KEY` | Sans elle, **stocker** une clé de provider est refusé | `src/server/secrets.ts:125-133`, `index.ts:65-75` |

Sans `ADMIN_MASTER_PASSWORD`, le démarrage lève :

```
ADMIN_MASTER_PASSWORD is required: set a strong master password, used to
bootstrap the first admin account and to create/delete accounts.
```

Sans `SECRETS_KEY`, le serveur démarre quand même mais affiche un avertissement et **refuse d'enregistrer** toute clé saisie dans l'interface. Ce n'est pas un mode dégradé acceptable en production.

### Générer `SECRETS_KEY`

```sh
openssl rand -base64 32
```

Collez la sortie dans `.env` :

```ini
SECRETS_KEY=<la-valeur-générée>
ADMIN_MASTER_PASSWORD=<un-mot-de-passe-long-et-unique>
```

### Pourquoi `SECRETS_KEY` est vitale

`SECRETS_KEY` chiffre **au repos** les clés de providers, les tokens MCP et les identifiants de comptes externes (`src/server/secrets.ts:8-22`) :

- AES-256-GCM, clé dérivée par `scrypt`, **sel aléatoire par valeur** (`encryptSecret`, `secrets.ts:52-68`) ;
- format versionné `enc2:<sel>:<iv>:<tag>:<chiffré>` (`secrets.ts:19-21`) ;
- **fail-closed** : sans clé, le scellement lève au lieu d'écrire en clair (`requireSecret`, `secrets.ts:43-50`).

Trois conséquences opérationnelles :

1. **Sauvegardez-la** avec la base SQLite. Une base sans sa clé contient des secrets illisibles.
2. **Ne la faites pas tourner** à la légère : changer `SECRETS_KEY` rend tous les secrets déjà stockés indéchiffrables. Il faut ensuite les ressaisir un par un.
3. **Elle n'a rien à voir avec `OWNER_TOKEN`.** Ce dernier n'est plus une authentification ; il ne sert qu'à relire d'anciens secrets scellés avant l'introduction de `SECRETS_KEY` (`secrets.ts:135-144`). Sur une installation neuve, laissez-le vide ou supprimez-le.

`ADMIN_MASTER_PASSWORD` n'est pas stocké en base : il sert à créer le premier compte Admin et à créer/supprimer des comptes (`auth-store.ts:84-90`). Conservez-le dans un gestionnaire de mots de passe ; sa perte ne bloque pas les comptes existants mais empêche toute administration.

### Le reste de `.env`

Pour un premier démarrage, trois lignes actives suffisent en plus des deux ci-dessus :

```ini
HOST=127.0.0.1
PORT=4310
DATABASE_PATH=data/opendots.sqlite
```

Elles sont déjà présentes et correctes dans `.env.example` (`:2-4`). Les valeurs par défaut du code sont identiques (`index.ts:23-24,34`). La référence complète est dans [07 — Configuration](07-configuration.md).

Pour un hébergement privé, ajoutez aussi :

```ini
COPILOTKIT_TELEMETRY_DISABLED=true
```

Sans elle, le SDK CopilotKit garde sa télémétrie d'usage active (le journal affiche `[CopilotKit Runtime] telemetry enabled` au démarrage). Aucun contenu de conversation n'y passe, mais rien ne justifie de la laisser sur une instance personnelle. Voir [20 — Sécurité](20-securite.md).

## 4. Compiler

```sh
npm run build
```

Ce que fait exactement le script (`package.json:12`) :

1. `vite build` → `dist/client` (SPA, `vite.config.ts:21`) ;
2. `node scripts/optimize-avatars.mjs` → dérivés d'avatars dans `dist/client/dots` ; le script **sort en 0** si `ffmpeg` manque, les originaux sont conservés (`scripts/optimize-avatars.mjs:14-16`) ;
3. `tsc -p tsconfig.server.json` → `dist/server` (serveur, browser, shared).

**Piège classique** : lancer `vite build` seul produit `dist/client` mais **pas** `dist/server`. `npm start` échoue alors avec `Cannot find module .../dist/server/server/index.js`. Utilisez `npm run build`, ou `npm run build:fast` (mêmes étapes sans l'optimisation d'avatars, `package.json:13`).

Le build doit être relancé après **toute** modification de code, y compris une simple variable lue côté serveur : le serveur tourne sur le JavaScript compilé, pas sur les sources TypeScript.

## 5. Démarrer

```sh
npm start
```

`npm start` exécute (`package.json:14`) :

```sh
node --env-file-if-exists=.env dist/server/server/index.js
```

`--env-file-if-exists` charge `.env` s'il existe, sans échouer sinon. En production, ajoutez `NODE_ENV=production` (l'unité systemd et l'image Docker le font) : c'est ce qui distingue les origines de dev (`app-origin.ts:10-12`).

Sortie attendue :

```
NevaDots template listening on http://127.0.0.1:4310
[corpus] RAG désactivé (RAG_URL vide)
[followups] activé
[model] bascule TTFT désactivée
```

Les lignes `[corpus]`, `[followups]` et `[model] bascule TTFT` confirment que les fonctions optionnelles sont bien éteintes ou activées comme prévu, pas cassées (`index.ts`). `[followups] activé` est le défaut (`FOLLOWUPS_ENABLED=0` affiche `désactivé`). Un avertissement `SECRETS_KEY is not set` signifie que l'étape 3 est incomplète. Si vous avez défini `AGENT_AUX_MODEL` ou `AGENT_AUX_REASONING_EFFORT`, une ligne `[model] appels annexes : …` indique le modèle retenu pour les notes, la compaction et les questions de suivi. La présence de `[CopilotKit Runtime] telemetry enabled` signifie que `COPILOTKIT_TELEMETRY_DISABLED=true` n'est pas lu.

Laissez le processus tourner : les tâches planifiées (`Runner`) démarrent avec le serveur (`index.ts:277`). Un `Ctrl-C` déclenche l'arrêt propre (SIGINT → `createShutdown`, `index.ts:331-332`).

## 6. Créer le premier compte

Ouvrez `http://127.0.0.1:4310/bootstrap`.

La page demande trois choses :

- le **mot de passe maître** — exactement `ADMIN_MASTER_PASSWORD` ;
- un **nom d'utilisateur** (1 à 64 caractères) ;
- un **mot de passe de compte** (12 caractères minimum, `auth-store.ts:12`).

Le premier compte créé est **Admin** (`app.ts:608-612`). Il réclame au passage les données orphelines d'une éventuelle installation mono-utilisateur et reçoit un espace de départ avec un Dot (`app.ts:614-620`). Si un compte existe déjà, la route répond `409` : le bootstrap n'est utilisable qu'une fois (`app.ts:604-607`).

Ensuite, connectez-vous sur `http://127.0.0.1:4310/login`. Toutes les autres routes redirigent vers `/login` sans session (`createStaticGate`, `app.ts:155-185`).

> **Note sur la documentation.** `docs/Nevadots/SETUP.md` a été aligné sur ce modèle (2026-12-19) : `OWNER_TOKEN` n'y est plus décrit comme une authentification et `REQUIRE_OWNER_TOKEN` n'est plus mentionné. En cas de doute, le code fait foi.

## 7. Vérifier que ça tourne

```sh
curl -s http://127.0.0.1:4310/health
# {"status":"ok"}

curl -s -o /dev/null -w '%{http_code}\n' http://127.0.0.1:4310/login
# 200

curl -s -o /dev/null -w '%{http_code}\n' http://127.0.0.1:4310/api/usage
# 401
```

`/health` est la seule sonde de vivacité publique et sans authentification : elle touche la base et renvoie `503` si SQLite ne répond plus (`app.ts:1130-1138`). C'est la sonde à câbler dans votre supervision.

Un `401` sur `/api/*` sans cookie de session est le comportement attendu, pas une panne.

## 8. Premier tour de chat

Il manque un modèle. Deux chemins.

### Provider cloud (le plus simple)

Renseignez dans `.env`, puis redémarrez :

```ini
OPENAI_API_KEY=<votre-clé>
OPENAI_BASE_URL=https://api.openai.com/v1
OPENAI_MODEL=<identifiant-du-modèle>
OPENAI_MODELS=<modèle-1>,<modèle-2>
```

`OPENAI_*` alimente le provider par défaut, compatible OpenAI (`providers.ts:42-52`). `OPENAI_MODELS` remplit le sélecteur du Dot (`.env.example:70-71`).

Alternative sans redémarrage : **Réglages → API et Modèles**, où les clés sont chiffrées en base via `SECRETS_KEY` (`docs/Nevadots/SETUP.md:59`). C'est la voie recommandée en production : les clés ne traînent pas dans un fichier.

Puis : ouvrez un Dot, choisissez le modèle dans le sélecteur, envoyez un message. La réponse arrive en streaming SSE sur `/api/copilotkit` (`index.ts:145`).

### Modèle local

Trois options documentées dans `.env.example` :

- `LITELLM_*` — passerelle locale compatible OpenAI sur `:4000`, qui agrège plusieurs amonts (`.env.example:91-96`) ;
- `LLAMACPP_*` — llama.cpp en direct sur `:8080` (`.env.example:176-180`) ;
- `OLALA_*` — serveur local dédié sur `:8015` (`.env.example:182-186`).

Détails et réglages de contexte : [09 — LLM local](09-llama-local.md) et [10 — LiteLLM](10-litellm.md).

### Recherche web

Par défaut `WEB_SEARCH_PROVIDER=parallel` (`.env.example:164`) : les requêtes partent vers un service tiers. Sans `PARALLEL_API_KEY`, l'usage anonyme reste limité. Pour rester local, montez le microservice navigateur (`npm run browser`) et passez à `browser` — il exige `BROWSER_SECRET` d'au moins 24 caractères, sinon il refuse de démarrer (`src/browser/index.ts:11-13`).

---

## Mode développement

```sh
npm run dev
```

Lance en parallèle le serveur en `tsx --watch` et Vite (`package.json:11`). L'UI est sur `http://127.0.0.1:5173`, qui proxifie `/api` vers 4310 (`vite.config.ts:44-47`). `NODE_ENV=development` autorise automatiquement ces deux origines (`app-origin.ts:10-12`).

En dev, le bootstrap et le login fonctionnent de la même façon. Ne confondez pas les deux ports : une requête directe sur 4310 depuis `localhost:5173` est une requête cross-origin, filtrée par les contrôles d'origine.

---

## Pièges connus

| Symptôme | Cause | Correctif |
| --- | --- | --- |
| `Cannot find module ... dist/server/server/index.js` | Build partiel (Vite seul) | `npm run build` (inclut `tsc -p tsconfig.server.json`) |
| Démarrage refusé, message `ADMIN_MASTER_PASSWORD is required` | Variable absente de `.env` | L'ajouter (étape 3) |
| « storing provider keys … is disabled » dans les logs | `SECRETS_KEY` absente | Générer et ajouter la clé |
| Outils PDF absents (`read_pdf`, `pdf_edit`) | `pdfcraft-cli` introuvable dans le `PATH` du service ni dans `~/.local/bin` | L'installer dans un dossier du `PATH` ou définir `PDFCRAFT_CLI_PATH` |
| `ERR_UNKNOWN_BUILTIN_MODULE: node:sqlite` | Node < 24 | Installer Node 24 |
| UI figée sur l'écran de configuration | Aucun provider avec clé + modèle | Configurer `OPENAI_*` ou Réglages |
| `403` sur une requête API depuis un domaine | Origine non déclarée | `APP_ORIGIN=https://<votre-domaine>` |
| Avatars en `403` derrière un proxy | Referer non reconnu | Même correctif : déclarer `APP_ORIGIN` (`app-origin.ts:22-33`) |
| Pièces jointes perdues après redémarrage Docker | `ATTACHMENTS_DIR` hors volume | Voir [24 — Docker](24-deploiement-docker.md#volumes-et-persistance) |
| `401` en boucle après login | Cookie de session refusé (proxy, domaine) | TLS + `APP_ORIGIN` cohérents |

Deux pièges moins visibles :

- **`npm start` sans `NODE_ENV=production`** : le serveur démarre, mais les bibliothèques qui adaptent leur comportement à l'environnement restent en mode dev. systemd et Docker le positionnent (`Dockerfile:12`).
- **Build puis oubli du redémarrage** : `npm run build` remplace `dist/` sur disque, mais le processus en mémoire continue d'exécuter l'ancien code serveur. Voir [23 — systemd](23-deploiement-systemd.md#pourquoi-un-build-ne-suffit-pas).

---

## Récapitulatif des commandes

```sh
node -v                                   # v24.x
git clone <URL-du-dépôt> nevadots && cd nevadots
npm ci
cp .env.example .env && chmod 600 .env
openssl rand -base64 32                   # -> SECRETS_KEY
# éditer .env : SECRETS_KEY, ADMIN_MASTER_PASSWORD, OPENAI_*
npm run build
npm start
curl -s http://127.0.0.1:4310/health      # {"status":"ok"}
```

Suite : [07 — Configuration](07-configuration.md) pour la référence des variables, puis [23 — systemd](23-deploiement-systemd.md) ou [24 — Docker](24-deploiement-docker.md) pour la mise en production.

## À retenir

- `cp .env.example .env` **ne suffit pas** : `ADMIN_MASTER_PASSWORD` est obligatoire au démarrage et `SECRETS_KEY` est obligatoire pour stocker la moindre clé.
- `SECRETS_KEY` (AES-256-GCM + scrypt, sel par valeur) ne se **fait pas tourner** : la changer rend les secrets stockés illisibles. Sauvegardez-la avec la base.
- `OWNER_TOKEN` n'authentifie plus rien : c'est un simple secours de lecture pour d'anciens secrets scellés.
- `npm run build` doit inclure `tsc -p tsconfig.server.json` ; un `vite build` seul ne produit pas de serveur exécutable.
- Le premier compte créé sur `/bootstrap` est **Admin**, et il n'y a qu'une seule fois : ensuite la route répond `409`.
- `/health` est public et touche la base : c'est la sonde de supervision à utiliser.
