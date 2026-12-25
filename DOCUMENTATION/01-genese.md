# Genèse — pourquoi NevaDots existe

Ce document s'adresse à qui veut comprendre **pourquoi** ce dépôt est un fork et ce qui a été remplacé dans le socle. Il ne décrit pas l'installation (voir `docs/Nevadots/SETUP.md`) ni le détail du runtime (voir `03-architecture.md`). Toutes les affirmations renvoient au code, pas au README marketing.

## OpenDots, le point de départ

OpenDots est un template d'application fourni par CopilotKit : une SPA React pour un espace de travail personnel (Espaces, pages, « Specialist Dots »), un serveur Node/Hono, et un agent conversationnel branché sur le protocole **AG-UI**. Le template est conçu pour être cloné et personnalisé, pas hébergé tel quel comme produit.

Dans l'amont, la pièce qui fait tourner l'agent est **CopilotKit Intelligence** : un runtime hébergé par CopilotKit, consommé avec une clé API. Le template fonctionne, mais le cœur de l'agent dépend d'un service tiers payant, et l'historique des conversations vit de son côté.

`README.md` (lignes 19 et 163) le dit explicitement pour ce fork : « no hosted Intelligence, no third-party service ».

## La limite : CopilotKit Intelligence

Trois conséquences concrètes ont motivé le fork :

1. **Dépendance externe pour le cœur.** Sans le service hébergé et sa clé, il n'y a plus d'agent : le template ne sait pas exécuter un tour en local.
2. **Transcrits hors du contrôle de l'hôte.** L'historique conversationnel et les événements de run sont gérés par le runtime hébergé, pas par la base locale.
3. **Surface d'audit réduite.** On ne peut pas inspecter ni rejouer ce que fait la boucle agent, ni vérifier ce qui est réellement persisté.

Le fork répond à ces trois points sans réécrire l'interface.

## Ce que le fork a remplacé

### 1. Un AgentRunner durable en SQLite

`src/server/sqlite-runner.ts` définit `SqliteAgentRunner extends InMemoryAgentRunner`. L'idée est volontairement minimaliste :

- il **réutilise** la machinerie en mémoire de CopilotKit (un unique `ɵGLOBAL_STORE`, ligne 45) au lieu de la réimplémenter ;
- il **ajoute** chaque run terminé dans SQLite (tables `runner_runs` et `runner_threads`, lignes 65-84), en **append-only** : seuls les runs absents de la base sont insérés, en une transaction (`persist()`, lignes 233-294) ;
- il **rehydrate** ce store en mémoire au démarrage (lignes 113-195), du thread le moins récemment actif au plus récent, donc les transcrits survivent à un redémarrage ;
- il **recharge à la demande** un thread évincé du store mémoire (LRU borné à 1000 threads / 512 Mo par CopilotKit) avant de l'afficher ou d'y lancer un run (`ensureLoaded`) ;
- il partage le même fichier que le reste de l'application (`config.databasePath`, `src/server/platform.ts` ligne 62), avec `PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000` (ligne 64).

Le mécanisme de persistance est un miroir : `run()` délègue à `super.run()` puis `persist()` à la complétion (lignes 322-327). Rien n'est envoyé à un service distant. Depuis le 2026-12-19, l'écriture n'efface plus rien : l'ancienne version réécrivait la base depuis la mémoire, bornée à 100 runs par thread, et perdait ainsi les plus anciens runs d'une longue conversation. Une erreur d'écriture est journalisée et la persistance est retentée au run suivant, sans arrêter le serveur.

### 2. Une connexion idempotente (`MESSAGES_SNAPSHOT`)

La bibliothèque CopilotKit rejoue par défaut **tous** les événements passés quand un client se reconnecte à un thread. Sur un long historique, c'est coûteux et non idempotent : les deltas de texte s'ajoutent aux messages déjà présents et la réponse apparaît en double.

`SqliteAgentRunner.connect()` (lignes 305-320) remplace ce replay par un unique événement `MESSAGES_SNAPSHOT` (remplacement par id), puis relaie le run en cours s'il y en a un. C'est ce qui rend la reconnexion après coupure réseau ou changement d'onglet sûre.

### 3. Un runtime monté localement

`src/server/platform.ts` construit un `CopilotRuntime` avec `runner: this.runner` et une fabrique d'agents qui instancie un `DotAgent` par Dot (lignes 72-97). Le handler Hono est créé avec `basePath: '/api/copilotkit'` et `cors: { origin: [] }` (lignes 98-102).

La route qui expose ce handler est dans `src/server/workspace-routes.ts` (ligne 873) :

```ts
app.all('/copilotkit/*', (c) => platform.handle(c.req.raw, c.get('userId')));
```

`Platform.handle()` (`platform.ts`, lignes 214-283) valide la portée du thread, répond `204` aux sondes d'inspector que ce fork ne sert pas, et force `X-Accel-Buffering: no` sur les réponses SSE pour éviter le buffering des reverse-proxys.

### 4. Des tours headless réutilisant le même agent

Les tâches planifiées et le calcul de voix n'ont pas de navigateur ouvert. `Platform.turn()` (`platform.ts`, lignes 288-371) exécute un tour entièrement en process via le même `runner`, en réinjectant l'historique du thread et en persistant l'activité pour le rail. Le `Runner` de tâches planifiées l'appelle dans `src/server/index.ts` (lignes 179-197).

### 5. Des comptes locaux à la place du jeton unique

Le fork a ajouté un modèle multi-utilisateurs : comptes, rôles Admin/Utilisateur, sessions révocables côté serveur, limites par compte. La source de vérité est `src/server/auth-store.ts` (argon2id, sessions 24 h d'inactivité / 7 j max) et `src/server/app.ts` (cookie `nevadots-session`, routes `/api/auth/*`).

Conséquence importante : **`OWNER_TOKEN` n'est plus une authentification** dans le code actuel. `src/server/index.ts` (lignes 28-35) et `app.ts` (lignes 355-359) le disent : il ne sert plus qu'au fallback legacy de lecture des secrets scellés avant `SECRETS_KEY`. Le README (ligne 155) et `docs/Nevadots/SETUP.md` ont été alignés sur ce modèle (2026-12-19).

Le démarrage est fail-closed sur `ADMIN_MASTER_PASSWORD` (`index.ts` ligne 36) : sans ce mot de passe maître, le serveur refuse de démarrer, car il sert au bootstrap du premier Admin.

## Ce qui est resté

Le fork ne remplace pas l'interface ni le protocole. Il garde :

- **AG-UI** comme format d'événements (`EventType`, `BaseEvent`, `RunAgentInput` dans `src/server/dot-agent.ts`) ;
- **CopilotKit côté client** : `CopilotKitProvider` avec `runtimeUrl="/api/copilotkit"` et `credentials="include"` (`src/client/App.tsx`, lignes 2035-2041) ;
- **le paquet `@copilotkit/runtime`** pour le handler et les abstractions d'agent ;
- **TanStack AI** pour le streaming et l'exécution des outils serveur (`chat()`, `openaiCompatibleText`, `maxIterations` — `dot-agent.ts` lignes 1230, 1620-1631) ;
- **OpenBot** pour les ordinateurs par Dot (conteneurs épinglés dans `compose.computers.yml`) ;
- **Tiptap** pour l'éditeur de pages (`src/client/editor/`).

## NevaDots vs OpenDots

| Brique              | OpenDots amont                            | NevaDots                                            |
| ------------------- | ----------------------------------------- | --------------------------------------------------- |
| Runtime agent       | CopilotKit Intelligence hébergé (clé API) | `SqliteAgentRunner` local, SSE                      |
| Transcrits          | Côté service hébergé                      | SQLite local (`runner_threads`, `runner_runs`)      |
| Authentification    | Jeton propriétaire (`OWNER_TOKEN`)        | Comptes + sessions serveur (`nevadots-session`)     |
| Secrets au repos    | Selon le service                          | AES-256-GCM local, clé `SECRETS_KEY`, format `enc2` |
| Apprentissage auto  | Intelligence                              | Non utilisé (le fork tourne sans)                   |
| Slack               | Module Channels                           | Dormant, non câblé                                  |
| Protocole UI        | AG-UI                                     | AG-UI (inchangé)                                    |
| Composants chat     | CopilotKit React SDK                      | CopilotKit React SDK (inchangé)                     |
| Streaming modèle    | Intelligence                              | TanStack AI vers un endpoint compatible OpenAI      |
| Ordinateurs par Dot | OpenBot                                   | OpenBot, épinglé et durci (`deployment/computers/`) |

## Philosophie

**Self-hosted.** Tout ce qui compte tourne sur la machine de l'hôte : le serveur, l'agent, la base, les fichiers. Les seuls appels sortants sont ceux que l'hôte configure (provider de modèle, recherche web, voix, MCP).

**Inspectable.** Un seul fichier SQLite (`data/opendots.sqlite` par défaut, `DATABASE_PATH`) contient pages, espaces, Dots, conversations, suggestions de suivi (`thread_followups`), tâches, mémoires, usage, retours. On peut l'ouvrir, le sauvegarder, le requêter.

**Sans dépendance tierce pour le cœur.** Le fork peut perdre la recherche web, la voix, les ordinateurs ou le RAG : le chat continue de fonctionner avec un provider de modèle. C'est un choix de dégradation, pas un accident.

**Fail-closed sur les secrets.** Sans `SECRETS_KEY`, stocker une clé de provider, un token MCP ou un identifiant de connecteur est **refusé** (`src/server/secrets.ts`, lignes 1-30). Aucun repli en clair, aucune clé générée à côté de son chiffré.

## Décisions structurantes

| Décision                           | Pourquoi                                                                              | Où c'est visible                                                            |
| ---------------------------------- | ------------------------------------------------------------------------------------- | --------------------------------------------------------------------------- |
| Pas d'ORM, `node:sqlite` direct    | une seule dépendance runtime, un fichier inspectable, pas de couche de mapping        | `new DatabaseSync(...)` dans `store.ts`, `workspace.ts`, `sqlite-runner.ts` |
| Node ≥ 24 imposé                   | `node:sqlite` n'existe pas avant                                                      | `package.json` (`engines.node`)                                             |
| Runner en miroir, pas réécrit      | garder la compatibilité AG-UI/CopilotKit sans héberger de runtime                     | `SqliteAgentRunner extends InMemoryAgentRunner`                             |
| Persistance append-only            | la mémoire est bornée (100 runs/thread, LRU) : ne jamais réécrire la base depuis elle | `SqliteAgentRunner.persist()`, `ensureLoaded()`                             |
| `MESSAGES_SNAPSHOT` à la connexion | le replay d'événements est coûteux et non idempotent                                  | `sqlite-runner.ts` lignes 296-320                                           |
| Isolation par `user_id` en SQL     | multi-comptes sans multi-base ni schéma par tenant                                    | stores « portés » par `forUser`                                             |
| Sessions serveur plutôt que jeton  | révocation immédiate, pas de secret longue durée dans le navigateur                   | `auth-store.ts`, cookie `HttpOnly`                                          |
| Secrets scellés `enc2`             | un secret ne doit jamais être stocké à côté de sa clé                                 | `secrets.ts`                                                                |
| Fail-closed au démarrage           | une instance sans mot de passe maître ne doit pas servir l'API                        | `index.ts` ligne 36                                                         |
| Compaction avant l'appel modèle    | borner le prompt sans perdre les échanges récents                                     | `context-compaction.ts`                                                     |
| Outils paresseux                   | un catalogue complet par tour coûte cher en tokens et en erreurs                      | `tool-groups.ts`                                                            |

Ces choix se tiennent entre eux : SQLite direct rend le miroir du runner trivial ; les sessions serveur rendent la révocation possible sans table de jetons ; le scellement `enc2` rend une fuite de fichier inexploitable sans `SECRETS_KEY`.

## Conséquences visibles

- **Aucune page de connexion par jeton.** Le serveur sert `/login`, `/reset` et `/bootstrap` ; le reste du statique est derrière une session (`createStaticGate`, `app.ts` lignes 151-185).
- **Les avatars sont protégés.** `/dots/*` exige une session, refuse le cross-site et interdit le hotlink (`index.ts` lignes 233-245), y compris pour les Raven 2026 suivis dans Git.
- **Le premier compte récupère l'existant.** Au bootstrap, les données orphelines (monde, conversations, pièces jointes, ordinateurs) sont rattachées au premier Admin (`claimOrphans`).
- **Un service optionnel en panne ne casse pas le chat.** Recherche web, RAG, voix et ordinateurs se dégradent ; seul le provider de modèle est indispensable.
- **Le coût est visible.** Chaque appel écrit une ligne `usage` avec tokens et coût estimé, et un tour peut être arrêté au plafond (`AGENT_MAX_TURN_COST_USD`).

## Questions fréquentes

**Pourquoi ne pas avoir simplement gardé Intelligence ?** Parce que le cœur de l'agent serait resté chez un tiers : sans clé ni service, plus de tours ; et les transcrits ne seraient pas dans la base locale. Le fork préfère un runner local imparfait mais inspectable.

**Peut-on brancher OpenAI directement ?** Oui. Tout endpoint compatible OpenAI convient : `OPENAI_BASE_URL`, `OPENAI_API_KEY`, `OPENAI_MODEL` (`src/server/index.ts` lignes 88-94), ou un provider saisi dans Réglages → API et Modèles.

**Où sont les conversations ?** Dans le fichier SQLite (`DATABASE_PATH`) : le lien conversation↔Dot dans `thread_bindings`, les messages et événements dans `runner_threads` et `runner_runs`, et les suggestions de suivi dans `thread_followups`.

**Que se passe-t-il si le serveur redémarre pendant un tour ?** Le runner ne miroite que les runs complétés : un tour client coupé n'est pas persisté. Un run planifié en cours est marqué « Interrupted » et attend un retry explicite (`src/server/runner.ts` lignes 46-58 ; `README.md` ligne 187).

## Dette assumée

- Slack reste dormant (`README.md` ligne 111 ; `SLACK_*` dans `.env.example` pour référence).
- « Automatic Learning » n'est pas branché (pas d'Intelligence hôte).
- Le déploiement reste une instance unique ; les comptes (Admin/Utilisateur) sont gérés localement dans la même base.

## À retenir

- NevaDots = fork self-hosted d'OpenDots ; le cœur agent ne dépend d'aucun service hébergé.
- `SqliteAgentRunner` réutilise la machinerie mémoire de CopilotKit et la miroite dans SQLite (append-only) ; il rehydrate au boot et recharge à la demande un thread évincé de la mémoire.
- La reconnexion d'un client passe par `MESSAGES_SNAPSHOT`, pas par un replay d'événements.
- AG-UI, CopilotKit UI et TanStack AI sont conservés : le fork remplace le runtime, pas le protocole.
- L'authentification actuelle est un compte + session serveur ; `OWNER_TOKEN` n'est plus une auth.
- `SECRETS_KEY` est la seule clé de scellement ; sans elle, aucun secret n'est stocké.
