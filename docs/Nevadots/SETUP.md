# Installation de NevaDots

NevaDots est un fork self-hosted d'OpenDots : une SPA React + un serveur Node (Hono). Les conversations sont persistées **localement** dans SQLite par un runtime SSE durable (`SqliteAgentRunner`) — aucune dépendance à un service hébergé tiers. Pages, configuration d'espaces/Dots et transcrits vivent dans le même fichier SQLite.

## Développement local

Prérequis : Node.js 24 (obligatoire — `node:sqlite`) et npm.

```sh
npm ci
cp .env.example .env
# renseigner au minimum ADMIN_MASTER_PASSWORD (obligatoire au démarrage)
# et OPENAI_API_KEY / OPENAI_MODEL pour discuter avec un modèle.
npm run dev
```

L'UI répond sur http://127.0.0.1:5173 ; l'API tourne sur le port 4310 (proxy Vite `/api`). Sans identifiants de modèles, l'app affiche son écran de configuration — elle ne simule jamais de réponses.

`APP_ORIGIN` remplace les origines de dev par défaut (une origine exacte ou une liste séparée par virgules, scheme+host+port exacts, sans chemin ni slash final). Hors dev, laisser `APP_ORIGIN` vide exige que l'origine du navigateur soit identique à l'origine de la requête — le blocage cross-site reste actif.

Pour une build locale :

```sh
npm run build
npm start
```

L'API répond alors sur http://127.0.0.1:4310. Gardez le serveur lancé pour les tâches planifiées.

## Configuration

Éditez `.env` puis **redémarrez le serveur** après tout changement :

| Variable                         | Rôle                                                                                                                          |
| -------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| `OPENAI_API_KEY`, `OPENAI_MODEL` | Credential et identifiant de modèle (provider par défaut)                                                                     |
| `OPENAI_BASE_URL`                | Endpoint compatible OpenAI (provider direct ou passerelle locale)                                                             |
| `OPENAI_MODELS`                  | Liste des modèles proposés au sélecteur (virgules)                                                                            |
| `OWNER_ID`                       | Vestige mono-utilisateur : plus lu par le code, sans effet                                                                    |
| `DATABASE_PATH`                  | Fichier SQLite (pages, espace, métadonnées, transcrits)                                                                       |
| `OWNER_TOKEN`                    | Legacy lecture seule (anciens secrets scellés) — plus une auth, optionnel                                                     |
| `ADMIN_MASTER_PASSWORD`          | **Obligatoire** : bootstrap du premier compte Admin et gestion des comptes                                                    |
| `APP_ORIGIN`                     | Origines navigateur exactes derrière un proxy ou domaine custom                                                               |
| `SECRETS_KEY`                    | Clé de chiffrement au repos des secrets (voir ci-dessous)                                                                     |
| `FOLLOWUPS_ENABLED`              | `1` par défaut ; `0`/`false`/`off` coupe les questions de suivi                                                               |
| `MEMORY_EXTRACTION_ENABLED`      | `1` par défaut ; interrupteur administrateur : `0`/`false`/`off` rend l'extraction mémoire indisponible pour tous les comptes |
| `COPILOTKIT_TELEMETRY_DISABLED`  | `true` recommandé : coupe la télémétrie du SDK (voir TELEMETRY.md)                                                            |
| `NEVAEYE_TOKEN`                  | Jeton Bearer lecture seule pour l'API machine d'observabilité (absent = routes 404 fail-closed)                               |
| `NEVAEYE_ALLOWED_IPS`            | Liste d'IP exactes autorisées pour l'API NevaEye (optionnel ; vide = toutes)                                                  |
| `OBSERVABILITY_RETENTION_DAYS`   | Rétention des événements/erreurs SQLite (défaut `7`)                                                                          |

Robustesse et coûts des tours (optionnels, défauts raisonnables) :

| Variable                                           | Défaut                  | Rôle                                                                             |
| -------------------------------------------------- | ----------------------- | -------------------------------------------------------------------------------- |
| `AGENT_MAX_ITERATIONS`                             | `200`                   | Nombre max de tours modèle par message                                           |
| `AGENT_TURN_TIMEOUT_MS`                            | `3600000`               | Plafond horloge d'un tour (60 min)                                               |
| `AGENT_MAX_TURN_COST_USD`                          | `1`                     | Plafond de coût estimé d'un tour (10 $ conseillé pour du travail long)           |
| `AGENT_STREAM_IDLE_TIMEOUT_MS`                     | `300000`                | Coupe un flux modèle muet après son premier morceau (`0` = désactivé)            |
| `RESEARCH_TIMEOUT_MS`                              | `600000`                | Timeout d'une tâche planifiée (10 min)                                           |
| `SCHEDULER_CONCURRENCY`                            | `2`                     | Tâches planifiées exécutées en parallèle                                         |
| `AGENT_TTFT_TIMEOUT_MS`                            | désactivé               | Bascule TTFT si le premier token dépasse ce seuil (avec `AGENT_FALLBACK_MODEL`)  |
| `AGENT_FALLBACK_MODEL` / `AGENT_FALLBACK_PROVIDER` | vide / provider courant | Modèle et provider de repli TTFT                                                 |
| `AGENT_AUX_MODEL`                                  | modèle du tour          | Modèle des appels annexes : notes, compaction et questions de suivi              |
| `AGENT_AUX_PROVIDER`                               | provider du tour        | Provider de ce modèle                                                            |
| `AGENT_AUX_REASONING_EFFORT`                       | non envoyé              | `none`/`minimal`/`low`/`medium`/`high` sur ces appels seulement                  |
| `FOLLOWUPS_ENABLED`                                | `1`                     | Questions de suivi après chaque réponse texte éligible ; `0`/`false`/`off` coupe |
| `OPENAI_CONTEXT_WINDOW`                            | non défini              | Vraie fenêtre du modèle ; borne la compaction de tous les Dots (256K sinon)      |
| `MAX_COMPLETION_TOKENS`                            | `8192`                  | Plafond de tokens de sortie du modèle                                            |

Le réglage « Appels annexes » d'un Dot (Réglages → Dot → Automatisation) passe devant les variables `AGENT_AUX_*`. Un modèle annexe reçoit des extraits des conversations, sorties d'outils, questions de suivi et faits extraits pour la mémoire compris : ne le pointez pas vers un fournisseur que vous n'utiliseriez pas pour les conversations elles-mêmes. Une réponse vide ou tronquée (`finish_reason=length`) des appels annexes est rejetée (notes, compaction, suggestions) ; l'usage API reste compté. Les questions de suivi ajoutent par défaut un appel modèle après chaque réponse d'au moins 200 caractères ; `FOLLOWUPS_ENABLED=0` le supprime. L'extraction de mémoire (`MEMORY_EXTRACTION_ENABLED`, interrupteur administrateur, défaut activé) ajoute elle aussi un appel annexe après un tour éligible pour proposer 0–2 faits durables ; chaque compte contrôle indépendamment mémoire activée, extraction automatique et injection dans le volet Mémoire. Elle est ignorée si la mémoire du compte, l'extraction automatique ou la permission du Dot sont désactivées, filtre secrets/suppositions, déduplique et conserve la provenance. Les mémoires restent en clair dans SQLite, isolées par compte, et ne sont jamais journalisées en clair. La **mémoire de projet** (par Espace ou par Dot) est stockée séparément (`project_memories`, `project_memory_settings`), désactivée par défaut pour chaque scope, et l'extraction projet est indépendante de celle du compte (mêmes garde-fous secrets/suppositions, logs `[memory-project]` sans contenu). Un Espace n'est utilisé que lorsqu'il est explicitement actif dans la conversation (page liée) ; la permission distincte `projectMemoryAllowed` du Dot est requise, et « Retiens que… » reste réservé à la mémoire du compte (la mémoire de projet s'écrit via l'outil `project_memory_note` ou l'UI).

Les clés de modèles peuvent aussi être saisies dans **Réglages → API et Modèles** : elles sont chiffrées au repos (AES-256-GCM, sel par valeur) et jamais renvoyées au navigateur.

### Authentification et comptes

- L'authentification est un **compte + session serveur** (`nevadots-session`), pas un jeton d'API.
- `ADMIN_MASTER_PASSWORD` est **obligatoire au démarrage** : il sert à créer le premier compte Admin et à créer/supprimer les comptes.
- `OWNER_TOKEN` **n'authentifie plus** : il n'est accepté qu'en lecture legacy pour les secrets scellés avant `SECRETS_KEY` (optionnel, inutile sur une installation neuve). `REQUIRE_OWNER_TOKEN` n'existe plus.

### Clé de chiffrement au repos

`SECRETS_KEY` est la **seule** clé de scellage des secrets au repos (clés de providers, tokens MCP, credentials de connecteurs) :

- Sans `SECRETS_KEY`, stocker un secret est **refusé** (jamais de repli en clair).
- `OWNER_TOKEN` n'est accepté qu'en **lecture legacy** pour les valeurs scellées avant cette règle — jamais pour en sceller de nouvelles.
- Faire tourner `SECRETS_KEY` rend les secrets stockés illisibles → ré-entrer les clés.

### Rate-limit

Limite par IP sur `/api/*` : `RATE_LIMIT_PER_MIN` (défaut 1000, `0` désactive). Derrière un reverse-proxy de confiance uniquement, `TRUST_PROXY=true` lit `X-Forwarded-For`, en prenant l'entrée la plus à **droite** (celle que le proxy ajoute) ; sinon l'adresse du socket est utilisée. Un client ne peut donc pas forger l'en-tête pour faire tourner les buckets, à condition que le proxy ajoute son entrée en fin d'en-tête et soit le seul à joindre l'app.

## Pièces jointes

Upload immédiat dès la sélection (50 Mo/fichier, aperçu ≤ 5 Mo), brouillon persistant, sweep des orphelines après 7 jours. Le texte est injecté dans le message, les images en parties multimodales, les PDF passent par les outils agent.

### Outils PDF (host-only)

`read_pdf`, `pdf_edit` et `pdf_ocr` s'appuient sur deux binaires externes installés **sur l'hôte** :

- `pdfcraft-cli` (extraction/édition) — chemin via `PDFCRAFT_CLI_PATH` ; sans elle, recherché dans le `PATH` du service puis dans `~/.local/bin` (un dernier recours hérité existe dans le code pour d'anciennes installations, sans effet sur une installation neuve) ;
- `ocrmypdf` + ghostscript + tesseract (OCR, langues `fra+eng`) — chemin via `OCRMYPDF_PATH`.

S'ils sont absents (par ex. image Docker sans ces binaires), les outils ne se branchent pas : dégradation propre, pas de crash. Les PDF restent lisibles par le modèle via leur texte natif.

## Recherche web

`WEB_SEARCH_PROVIDER=parallel` (défaut) envoie les requêtes/URLs à un service tiers (clé `PARALLEL_API_KEY` optionnelle pour plus de quota) ; `browser` utilise le lecteur de pages isolé (`BROWSER_URL` + `BROWSER_SECRET`, service séparé, navigation read-only sans JS ; 2 Chromium en parallèle par défaut, `BROWSER_CONCURRENCY`, file d'attente `BROWSER_QUEUE_MAX` / `BROWSER_QUEUE_TIMEOUT_MS`, puis 429) ; `disabled` coupe les outils de recherche.

## Corpus documentaire (RAG)

Service de retrieval séparé (`websearch_agent`, `/rag/search`). NevaDots ne fait que la **pré-recherche** et l'**injection** ; l'index et la couverture restent dans le service.

- `RAG_URL` : base du service (ex. `http://<hôte-rag>:<port>`). Vide = fonction désactivée.
- `RAG_KEY` : clé client `ws_…` avec le scope `read` (obligatoire côté service, 401 sinon).
- `RAG_TIMEOUT_MS` : timeout de la pré-recherche (défaut code `300` ms ; `.env.example` montre `6000` en exemple pour un service avec traduction FR→EN).
- Activation **par Dot** : `documentsEnabled` (Réglages → Dot → Automatisation), **OFF par défaut**.

Fail-open absolu : service coupé, lent, en erreur ou question non couverte → le Dot répond avec sa connaissance propre. Le corpus est une connaissance supplémentaire, jamais une dépendance ; il n'ampute pas la connaissance native du modèle. Seul le signal `quality` (BM25 au-dessus du seuil) déclenche l'injection (`covered: true, quality: false` est du bruit ; sans `quality`, repli sur `covered`). La question courante est cherchée d'abord, puis un repli ancré sur le sujet du fil et les notes de session (1 200 car., 400 réservés aux notes) ; cache court 30 s clé question + `limit` ; 6 extraits demandés, 3 gardés (`selectHits`, plus récent d'abord). Les règles d'usage sont dans le prompt système stable (`CORPUS_RULES`) ; les faits destinés au modèle sont injectés dans `[TURN CONTEXT]` sous `REFERENCE DATA` avec leur date entre parenthèses, présentés comme la connaissance propre du Dot. Avec outils, `search_corpus` permet une relance (2/tour) ; les faits du tour précédent restent en RAM pour une relance courte ; sans outils, une relance courte non couverte est réécrite par le modèle annexe (`corpus-rewrite.ts`, timeout `max(RAG_TIMEOUT_MS, 3000)`, fail-open). Quand des extraits ont été injectés, le pied de réponse affiche un marqueur discret `Corpus · N extraits` (info-bulle : version, BM25). Pour un Dot avec corpus, les questions de suivi sont préchargées en RAM (`rag-prefetch.ts`, TTL 10 min) afin qu'un clic sur une suggestion réutilise les extraits sans nouvel appel `/rag/search`.

## Ordinateurs persistants par Dot

Un conteneur par Dot avec navigateur, fichiers et shell optionnel : voir [COMPUTERS.md](COMPUTERS.md). En déploiement hôte, installez aussi le pare-feu des ordinateurs (`deployment/computers/firewall.sh`) qui les limite à l'Internet public.

## Connexions MCP

Outils distants (email, calendrier, GitHub…) avec approbation humaine : voir [CONNECTIONS.md](CONNECTIONS.md). Les comptes externes (Slack, GitHub, Stripe…) suivent la même règle pour toute écriture.

## Comptes externes : OAuth managé

En plus du mode manuel (token collé), les connecteurs Google (Gmail/Drive), Microsoft (OneDrive/Outlook) et Dropbox peuvent utiliser le bouton **Connecter** avec OAuth managé : le serveur échange le code, stocke les jetons chiffrés (`SECRETS_KEY`) et renouvelle automatiquement l'accès (`refresh_token`, statut `needsReauth` si révoqué).

- Déclarez une application OAuth chez chaque fournisseur et l'URL de callback `https://<votre-domaine>/api/external-accounts/callback`.
- Variables : `GOOGLE_CLIENT_ID`/`GOOGLE_CLIENT_SECRET`, `MICROSOFT_CLIENT_ID`/`MICROSOFT_CLIENT_SECRET`, `DROPBOX_CLIENT_ID`/`DROPBOX_CLIENT_SECRET`.
- Derrière un reverse proxy, définissez `OAUTH_PUBLIC_ORIGIN=https://<votre-domaine>` (sinon `redirect_uri_mismatch`).
- Sans ces clés, les connecteurs restent en mode manuel.

Les écritures sur un compte externe restent soumises à l'approbation du propriétaire, que l'accès soit manuel ou OAuth (voir [CONNECTIONS.md](CONNECTIONS.md)).

## Voix

Adaptateur Realtime (`VOICE_API_KEY`, `VOICE_MODEL`, `VOICE_NAME`). Appels via micro navigateur + WebRTC ; HTTPS requis en déploiement distant. Une clé configurée ne prouve pas un appel réussi — vérifiez micro, lecture, délégation, interruption, raccroché et reçu.

## Slack

Le module Slack amont (`@copilotkit/channels`) est **dormant dans ce fork** (pas câblé). Variables `SLACK_*` présentes dans `.env.example` pour référence uniquement.

## Conteneurs

```sh
docker compose up --build -d
```

L'API est exposée en loopback ; le service navigateur est optionnel (`--profile browser`). `compose.yml` exige `ADMIN_MASTER_PASSWORD` dans `.env` (échec immédiat de `docker compose up` sinon) et transmet `SECRETS_KEY` ; `OWNER_TOKEN` n'est plus requis. Les données vivent dans le volume `opendots-data`. **L'image app n'embarque pas les binaires PDF** (voir plus haut) — en Docker, `read_pdf`/`pdf_edit`/`pdf_ocr` sont absents.

## Sauvegarde

Sauvegardez le fichier SQLite (`DATABASE_PATH`) **et** les dossiers de pièces jointes (`ATTACHMENTS_DIR`, défaut `data/attachments`) et de notes de session (`SESSION_BRAIN_DIR`, défaut `data/session-brains`), ainsi que `.env` (chiffré) : le premier contient pages, espace, liens, transcrits et suggestions de suivi ; le deuxième les fichiers joints et générés ; le troisième les notes durables par conversation.

## Vérifications

```sh
npm run check-format
npm run lint
npm run typecheck
npm test
npm run build
```

Les tests automatisés utilisent des fixtures de service. La vérification live (modèle, computers, voix) exige vos propres services configurés.
