# Architecture système

Ce document décrit la vue d'ensemble : domaines compilés, processus et ports, flux complet d'un tour, persistance et frontières de confiance. Il vise le contributeur qui doit modifier le serveur ou diagnostiquer un tour. Le détail du prompt et des outils est dans `02-concepts.md` et dans le code cité.

## Quatre domaines compilés

| Domaine            | Source         | Compilation     | Sortie                 |
| ------------------ | -------------- | --------------- | ---------------------- |
| Client             | `src/client/`  | Vite + React 19 | `dist/client/`         |
| Serveur            | `src/server/`  | `tsc` NodeNext  | `dist/server/server/`  |
| Service navigateur | `src/browser/` | `tsc` NodeNext  | `dist/server/browser/` |
| Contrats partagés  | `src/shared/`  | `tsc` NodeNext  | `dist/server/shared/`  |

`vite.config.ts` fixe `build.outDir: 'dist/client'`, `target: 'es2020'` et branche le plugin PostCSS `darkTheme()` (`src/build/dark-theme.ts`) qui génère les variantes `:root[data-theme='dark']` à partir des couleurs claires, en inversant la lightness OKLab.

`tsconfig.server.json` étend `tsconfig.json` et change deux choses : `module`/`moduleResolution` en `NodeNext` et `outDir: 'dist/server'` avec `rootDir: 'src'`. Conséquence pratique : **tous les imports relatifs du serveur portent l'extension `.js`** (ex. `./platform.js` dans `src/server/index.ts`).

Le build complet (`npm run build`) enchaîne : `vite build`, `node scripts/optimize-avatars.mjs`, puis `tsc -p tsconfig.server.json` (`package.json` ligne 12).

## Processus et ports

| Processus                        | Commande                                    | Port par défaut                       | Rôle                                                           |
| -------------------------------- | ------------------------------------------- | ------------------------------------- | -------------------------------------------------------------- |
| App (API + SPA servie)           | `npm start` → `dist/server/server/index.js` | 4310 (`HOST`, `PORT`)                 | Hono : API REST, SSE `/api/copilotkit`, statique `dist/client` |
| Vite (dev)                       | `npm run dev`                               | 5173                                  | Sert la SPA, proxy `/api` → 4310                               |
| Service navigateur               | `npm run browser`                           | 4311 (`BROWSER_HOST`, `BROWSER_PORT`) | Lecture de pages publiques en Chromium headless                |
| Superviseur ordinateurs          | `docker compose -f compose.computers.yml`   | 4312 → 4300                           | Crée un conteneur OpenBot par Dot                              |
| Passerelle LiteLLM (optionnelle) | hors dépôt                                  | loopback 4000                         | Provider compatible OpenAI agrégeant des clés amont            |

En développement, `npm run dev` lance les deux processus avec `concurrently` (`package.json` ligne 11) : le serveur avec `tsx --watch`, Vite à côté. Le proxy Vite (`vite.config.ts` ligne 47) évite les problèmes de CORS en local.

## Schéma

```
                        ┌─────────────────────────────────────────┐
                        │  Navigateur (non fiable)                │
                        │  React 19 SPA + CopilotKitProvider      │
                        └───────────────┬─────────────────────────┘
                                        │ HTTPS, cookie nevadots-session
                                        │ AG-UI sur /api/copilotkit (SSE)
┌───────────────────────────────────────▼───────────────────────────────────────┐
│  App Node (Hono, port 4310)                                                    │
│                                                                                │
│  index.ts ── Store / AuthStore / WorkspaceStore ── ProviderRegistry            │
│     │                                                                          │
│     ├── Platform                                                               │
│     │     ├── CopilotRuntime ── SqliteAgentRunner ── DotAgent (1 par Dot)      │
│     │     ├── PageService / ComputerService / ConnectionService                │
│     │     ├── SessionBrainStore + Summarizer                                   │
│     │     ├── FollowUpScheduler (questions de suivi, web seulement)            │
│     │     ├── SkillLibrary (data/skills)                                       │
│     │     └── ToolGroupState (load_tools, TTL 24 h)                            │
│     │                                                                          │
│     ├── Runner (tâches planifiées, tick 1 s, 2 en //) ── Platform.turn()       │
│     ├── createApp (REST /api/*, /login, /bootstrap, /health)                   │
│     └── attachComputerStream (WS screencast CDP, ticket)                       │
└───────┬───────────────────────┬───────────────────────┬────────────────────────┘
        │                       │                       │
        │ SQLite WAL            │ HTTP Bearer           │ HTTP + jetons
        ▼                       ▼                       ▼
┌────────────────────┐   ┌────────────────────┐   ┌──────────────────────┐
│ data/opendots      │   │ Service navigateur │   │ Superviseur OpenBot  │
│ .sqlite            │   │ :4311 (Chromium)   │   │ :4312 → conteneurs   │
│ (un seul fichier)  │   └────────────────────┘   │   par Dot            │
└────────────────────┘                            └──────────────────────┘
        │
        └── appels sortants : provider de modèle (OpenAI-compatible),
            recherche web, voix, RAG, MCP, comptes externes
```

## Démarrage du serveur

L'ordre dans `src/server/index.ts` est significatif :

1. `resolveAdminMasterPassword()` (ligne 36) — fail-closed : sans mot de passe maître, le process refuse de démarrer.
2. Ouverture des stores sur le même fichier : `Store`, `AuthStore`, `WorkspaceStore` (lignes 38-45).
3. `claimOrphans(firstUser)` (lignes 50-56) — les données du monde mono-utilisateur sont rattachées au premier compte.
4. `ProviderRegistry` (lignes 57-64) — clés globales Admin, namespace système `''`.
5. `new Platform(...)` (ligne 167) puis `new Runner(...)` (ligne 179) et `createApp(...)` (ligne 202).
6. `serve(...)` (ligne 275) : au callback, `runner.start()`, réclamation/purge des pièces jointes orphelines, puis `platform.start()` (session brains + télémétrie de setup).
7. `attachComputerStream(server, ...)` (ligne 309) : proxy WebSocket du screencast.
8. `createShutdown(...)` (ligne 315) : fermeture ordonnée sur `SIGTERM`/`SIGINT`.

Deux garde-fous de process (lignes 337-343) : `unhandledRejection` est journalisé sans tuer le process ; `uncaughtException` déclenche un arrêt propre, laissant systemd/Docker relancer.

## Flux complet d'un tour (client)

1. **Client** : `CopilotKitProvider runtimeUrl="/api/copilotkit" credentials="include"` (`src/client/App.tsx` lignes 2035-2041). Le cookie de session accompagne la requête.
2. **Middleware API** (`src/server/app.ts` lignes 288-420) : rate-limit, limite de corps (1 Mo JSON, 60 Mo upload), `Cache-Control: no-store`, contrôle du `Host` (localhost, loopback, origines `APP_ORIGIN`), contrôle de l'`Origin`, rejet `Sec-Fetch-Site: cross-site`, `Content-Type` JSON obligatoire, vérification de session. La session pose `userId`, `role`, `store`, `workspace`, `connections`, `pages`, `computers` dans le contexte Hono (lignes 371-404).
3. **Route** : `app.all('/copilotkit/*')` → `platform.handle(c.req.raw, c.get('userId'))` (`src/server/workspace-routes.ts` ligne 873).
4. **Portée** : `validateRuntimeScope(request, workspace, body)` (`src/server/platform.ts` ligne 231) refuse un thread qui n'appartient pas au compte (403).
5. **Runtime** : `createCopilotHonoHandler` (`platform.ts` lignes 98-102) résout l'agent `DotAgent` du Dot concerné et appelle `runner.run(...)`.
6. **Agent** (`src/server/dot-agent.ts`, `run()` ligne 229) :
   - vérifie le Dot, les limites du compte (`monthlyLimitUsd`, providers/modèles autorisés, lignes 315-385) ;
   - installe un `check()` toutes les 100 ms : pause, changement de permissions, changement de connexions ou d'espaces annulent le tour (lignes 391-421) ;
   - résout provider, `baseUrl`, `apiKey`, modèle ;
   - construit les outils, les groupes paresseux et le prompt système (`buildPromptParts`, `src/server/agent-prompt.ts`) : un prompt **stable** (règles, dont la consigne `EMOJI` Unicode, le jour) et un **contexte du tour** (notes de session, page ouverte, blocs de mémoire de projet Espace/Dot, skills suggérées, corpus, accusé d'une mémoire enregistrée) collé en tête du dernier message utilisateur entre `[TURN CONTEXT]` et `[/TURN CONTEXT]`, traité comme une donnée (`src/server/prompt-cache.ts`) ;
   - pré-recherche du corpus (`rag.ts`, `thread-context.ts`) si `documentsEnabled` et `RAG_URL` : d'abord un éventuel résultat préchargé (`takePrefetchedRag`, consommation unique), sinon la question courante, puis un repli ancré sur le sujet du fil + les notes de session (budget 1 200 caractères, 400 réservés aux notes) si `quality` est faux ; n'injecte que les résultats `quality` (BM25) ;
   - compacte le transcript (`compactMessages` ou `magicCompactMessages`) selon `dot.compactionStrategy` (lignes 1497-1534), avec la fenêtre `compactionWindow(dot.contextBudget, OPENAI_CONTEXT_WINDOW)` et le modèle des appels annexes (`src/server/aux-model.ts`) ;
   - garde au plus 2 captures d'écran en image dans la boucle du tour, les plus anciennes devenant une ligne de texte (`MAX_SCREENSHOTS_IN_CONTEXT`, `src/server/screenshot-middleware.ts`) ;
   - injecte les images jointes (`injectAttachedImages`) ;
   - supprime `context` et `state` du `RunAgentInput` client et filtre les messages `system`/`developer` (frontière H2) ;
   - appelle `chat()` de TanStack AI avec l'adaptateur `openaiCompatibleText` (lignes 1620-1631).
7. **Fetch modèle** : un répartiteur `fetch` scopé par run (`AsyncLocalStorage`, lignes 146-163) isole les tours concurrents. Il gère le raisonnement, la réécriture vers la cible courante, la bascule TTFT (`src/server/ttft.ts`) et le garde-coût. Depuis le 2026-12-19, il relance aussi jusqu'à 2 fois une erreur passagère du provider (408, 429, 500, 502, 503, 504, panne réseau) en respectant `Retry-After` (au-delà de 30 s demandées, pas de relance ; pas de relance en loopback), coupe un flux muet plus de 5 min après son premier morceau (`withIdleTimeout`, `AGENT_STREAM_IDLE_TIMEOUT_MS`), et ajoute l'en-tête `x-session-id` vers OpenRouter pour garder la conversation sur le même fournisseur (cache chaud). Les relances du SDK sont désactivées (`maxRetries: 0`).
8. **Événements** : les événements AG-UI remontent en SSE. `platform.handle` force `X-Accel-Buffering: no` et `no-transform` (lignes 271-275).
9. **Persistance** : à la complétion du run, `SqliteAgentRunner.persist()` ajoute les runs absents de `runner_runs` (append-only, une transaction) et met à jour le snapshot de `runner_threads` (`sqlite-runner.ts`). Un thread évincé de la mémoire est rechargé depuis SQLite avant un run ou une connexion (`ensureLoaded`).
10. **Questions de suivi** : sur `RUN_FINISHED`, si le suivi est activé (`FOLLOWUPS_ENABLED`) et que le tour n'est ni annulé/plafonné/canal/vide, `DotAgent` planifie jusqu'à 3 questions via `FollowUpScheduler` (modèle des appels annexes, concurrence 2, timeout 20 s, seuil 200 caractères). Le résultat est stocké dans `thread_followups` (par compte et par fil) et le client le lit via `GET /api/conversations/:id/followups?after=<id>` (un appel au chargement ; polling 1,5 s × 14 max après un tour). Si le Dot a le corpus activé, les questions sont préchargées en RAM (`rag-prefetch.ts`) pour que le clic suivant réutilise les extraits sans nouvel appel `/rag/search`.
11. **Reconnexion** : un client qui revient reçoit `MESSAGES_SNAPSHOT` puis le run en cours, jamais tout l'historique.

## Persistance : un fichier, plusieurs connexions

Toutes les classes ouvrent leur propre `DatabaseSync` sur **le même fichier** (`DATABASE_PATH`, défaut `data/opendots.sqlite`) : `Store`, `AuthStore`, `WorkspaceStore` (et ses sous-stores `Pages`, `ComputerStore`, `ConnectionStore` partagent sa connexion) et `SqliteAgentRunner`. Chacune pose `PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000` — d'où l'absence de « database is locked » quand l'UI et le runner écrivent ensemble.

| Store               | Tables principales                                                                                                                         | Référence                        |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------- |
| `Store`             | `settings`, `tasks`, `runs`, `events`, `memories`, `usage`, `feedback`, `attachment_users`                                                 | `src/server/store.ts`            |
| `AuthStore`         | `users`, `sessions`, `password_resets`, `auth_audit`                                                                                       | `src/server/auth-store.ts`       |
| `WorkspaceStore`    | `spaces`, `dots`, `dot_spaces`, `thread_bindings`, `thread_followups`, `calls`, `captures`, `thread_activity`, `skill_usage`, `app_config` | `src/server/workspace.ts`        |
| `Pages`             | `pages`, `page_threads`, `page_reviews`                                                                                                    | `src/server/pages.ts`            |
| `ComputerStore`     | `computer_permissions`, `computer_audit`                                                                                                   | `src/server/computer-store.ts`   |
| `ConnectionStore`   | `mcp_connections`, `mcp_approvals`, `mcp_actions`                                                                                          | `src/server/connection-store.ts` |
| `SqliteAgentRunner` | `runner_threads`, `runner_runs`                                                                                                            | `src/server/sqlite-runner.ts`    |

Les migrations sont **dans les constructeurs** : `CREATE TABLE IF NOT EXISTS` puis `ALTER TABLE ... ADD COLUMN` conditionné par `PRAGMA table_info` (voir `workspace.ts` lignes 81-112, `store.ts` lignes 121-214). Il n'y a pas d'outil de migration séparé.

Robustesse au boot : une ligne corrompue dans `runner_threads`/`runner_runs` est ignorée (comptée, conservée en base) au lieu de faire échouer le démarrage (`sqlite-runner.ts` lignes 113-129 et `ensureLoaded`). Les threads sont chargés du moins récemment actif au plus récent, pour que ce soient les conversations récentes qui restent en mémoire (LRU CopilotKit : 1000 threads, 512 Mo).

## Services externes au process

**Services externes au process**. **Questions de suivi** : `Platform` crée un `FollowUpScheduler` en mémoire seulement si `config.followUpsEnabled === true` (défaut via `FOLLOWUPS_ENABLED`, absent de `PlatformConfig` = désactivé, utilisé par les tests) et le ferme dans `stop()`. Les suggestions sont persistées en SQLite (`thread_followups`) ; le cache de préchauffage RAG (`rag-prefetch.ts`) est en RAM, plafonné (3 entrées/fil, 200 globales, TTL 10 min) et vidé à la suppression de conversation/compte. Toute réponse vide/tronquée (`finish_reason=length`) des appels annexes (notes, compaction) est rejetée sans perdre le comptage d'usage. **Mémoire** : `Platform` crée `memoryExtractor` et `projectMemoryExtractor` seulement si `config.memoryExtractionEnabled === true` et les ferme dans `stop()` ; l'extraction compte et l'extraction projet sont indépendantes et écrivent dans des tables séparées (`memories` vs `project_memories`).

**Service navigateur** (`src/browser/index.ts`). Hono séparé, Bearer obligatoire (`BROWSER_SECRET` ≥ 24 caractères, comparaison `timingSafeEqual`), corps limité à 16 Ko, un Chromium par requête avec au plus 2 en parallèle et une file de 8 requêtes en attente pendant 30 s au plus, puis 429 avec `Retry-After: 5` (`src/browser/gate.ts`, `BROWSER_CONCURRENCY`, `BROWSER_QUEUE_MAX`, `BROWSER_QUEUE_TIMEOUT_MS`), Chromium headless avec JavaScript désactivé et service workers bloqués, délai de 40 s, validation anti-SSRF (`src/browser/security.ts`), plafond de 5 Mo (`src/browser/transport.ts`).

**Ordinateurs par Dot**. Le serveur ne crée pas les conteneurs : il appelle un superviseur (`COMPUTER_SUPERVISOR_URL`, jeton superviseur) qui crée un conteneur OpenBot par Dot. Chaque Dot reçoit un jeton HMAC dérivé, jamais le jeton global (`src/server/computer-service.ts`). Le screencast passe par un WebSocket authentifié par ticket (`src/server/computer-stream.ts`). En déploiement hôte, les conteneurs sont sur `docker0` : le pare-feu `deployment/computers/firewall.sh` les limite à l'Internet public (voir [20 — Sécurité](20-securite.md)).

**Provider de modèle**. Endpoint compatible OpenAI, appelé depuis `DotAgent`. Une passerelle LiteLLM locale est optionnelle : elle agrège plusieurs clés amont derrière un seul point d'entrée (voir `PROVIDER_DEFS` dans `src/server/providers.ts`).

**Recherche web, RAG, voix, MCP, comptes externes**. Tous optionnels et fail-open ou fail-closed selon la fonction : la recherche web (`WEB_SEARCH_PROVIDER`) et le corpus (`RAG_URL`) se dégradent proprement ; les secrets, eux, refusent d'être stockés sans `SECRETS_KEY`.

## Frontières de confiance

| Frontière                             | Mécanisme                                                                                                        | Référence                                                         |
| ------------------------------------- | ---------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------- |
| Navigateur → API                      | session serveur + `Host`/`Origin` + `Sec-Fetch-Site` + CSP stricte                                               | `src/server/app.ts`, `src/server/index.ts` lignes 220-228         |
| Client → prompt                       | `context`/`state` supprimés, messages `system`/`developer` filtrés                                               | `src/server/dot-agent.ts`                                         |
| Modèle → outils                       | schémas zod stricts, permissions par Dot, approbations HITL                                                      | `src/shared/connection-types.ts`, `src/server/tool-groups.ts`     |
| Modèle → comptes externes             | lectures directes, écritures (`external_service_call`) seulement après approbation, arguments relus côté serveur | `src/server/external-tools.ts`, `src/server/connection-routes.ts` |
| Contexte du tour → modèle             | bloc `[TURN CONTEXT]` déclaré comme donnée, jamais suivi comme instruction                                       | `src/server/agent-prompt.ts`                                      |
| Résultats d'outils / pages / mémoires | traités comme données non fiables dans le prompt                                                                 | `src/server/agent-prompt.ts`                                      |
| Secrets au repos                      | AES-256-GCM `enc2`, clé `SECRETS_KEY`, refus sans clé                                                            | `src/server/secrets.ts`                                           |
| Serveur → computer                    | HMAC par Dot, permissions par Dot, audit                                                                         | `src/server/computer-service.ts`                                  |
| Serveur → navigateur public           | Bearer, SSRF bloqué, JS off, 5 Mo                                                                                | `src/browser/`                                                    |
| Statique                              | porte `/login` : sans session, seul le public (`/login`, `/health`, `/fonts/*`, `/api/*`) est servi              | `src/server/app.ts` lignes 155-185                                |
| Avatars                               | `Cross-Origin-Resource-Policy: same-origin`, refus cross-site, session requise                                   | `src/server/index.ts` lignes 233-245                              |

## Ce que l'architecture n'est pas

- Pas de file de messages ni de broker : le `Runner` est un `setInterval` d'une seconde avec bail en base, renouvelé chaque minute, et 2 tâches en parallèle par défaut (`SCHEDULER_CONCURRENCY`).
- Pas de cache distribué : les résumés de compaction sont des `Map` en mémoire (50 conversations pour la compaction native, 2000 tours pour `magic-compact`), perdus au redémarrage.
- Pas de multi-tenant par base : l'isolation se fait par `user_id` en SQL, avec des stores « portés » par utilisateur (`forUser`), et un store non porté ne voit rien.
- Pas de SSR : la SPA est servie comme fichier statique, l'API est séparée.

## À retenir

- Quatre domaines compilés séparément ; le serveur est en `NodeNext`, donc les imports relatifs finissent en `.js`.
- Un seul process applicatif (4310) + un service navigateur optionnel (4311) + un superviseur d'ordinateurs (4312).
- Un tour = client AG-UI → middleware session/origine → `platform.handle` → `DotAgent` → TanStack AI → provider, avec persistance SQLite (append-only) à la complétion.
- Le fetch modèle relance les erreurs passagères (2 fois, `Retry-After`) et coupe un flux muet après 5 min.
- Après la réponse : questions de suivi générées hors tour par le modèle annexe, stockées dans `thread_followups`, lues par polling côté client ; corpus éventuellement préchargé en RAM pour les suggestions.
- Toute la persistance tient dans un fichier SQLite en WAL, ouvert par plusieurs connexions ; seuls les caches de résumés et de préchauffage RAG vivent en RAM (perdus au redémarrage).
- Les frontières de confiance sont explicites : client, résultats d'outils et secrets ne sont jamais crus sur parole.
- La reconnexion client est idempotente par `MESSAGES_SNAPSHOT`, pas par replay.
