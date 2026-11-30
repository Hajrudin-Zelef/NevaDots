# Architecture système

Ce document décrit la vue d'ensemble : domaines compilés, processus et ports, flux complet d'un tour, persistance et frontières de confiance. Il vise le contributeur qui doit modifier le serveur ou diagnostiquer un tour. Le détail du prompt et des outils est dans `02-concepts.md` et dans le code cité.

## Quatre domaines compilés

| Domaine | Source | Compilation | Sortie |
| --- | --- | --- | --- |
| Client | `src/client/` | Vite + React 19 | `dist/client/` |
| Serveur | `src/server/` | `tsc` NodeNext | `dist/server/server/` |
| Service navigateur | `src/browser/` | `tsc` NodeNext | `dist/server/browser/` |
| Contrats partagés | `src/shared/` | `tsc` NodeNext | `dist/server/shared/` |

`vite.config.ts` fixe `build.outDir: 'dist/client'`, `target: 'es2020'` et branche le plugin PostCSS `darkTheme()` (`src/build/dark-theme.ts`) qui génère les variantes `:root[data-theme='dark']` à partir des couleurs claires, en inversant la lightness OKLab.

`tsconfig.server.json` étend `tsconfig.json` et change deux choses : `module`/`moduleResolution` en `NodeNext` et `outDir: 'dist/server'` avec `rootDir: 'src'`. Conséquence pratique : **tous les imports relatifs du serveur portent l'extension `.js`** (ex. `./platform.js` dans `src/server/index.ts`).

Le build complet (`npm run build`) enchaîne : `vite build`, `node scripts/optimize-avatars.mjs`, puis `tsc -p tsconfig.server.json` (`package.json` ligne 12).

## Processus et ports

| Processus | Commande | Port par défaut | Rôle |
| --- | --- | --- | --- |
| App (API + SPA servie) | `npm start` → `dist/server/server/index.js` | 4310 (`HOST`, `PORT`) | Hono : API REST, SSE `/api/copilotkit`, statique `dist/client` |
| Vite (dev) | `npm run dev` | 5173 | Sert la SPA, proxy `/api` → 4310 |
| Service navigateur | `npm run browser` | 4311 (`BROWSER_HOST`, `BROWSER_PORT`) | Lecture de pages publiques en Chromium headless |
| Superviseur ordinateurs | `docker compose -f compose.computers.yml` | 4312 → 4300 | Crée un conteneur OpenBot par Dot |
| Passerelle LiteLLM (optionnelle) | hors dépôt | loopback 4000 | Provider compatible OpenAI agrégeant des clés amont |

En développement, `npm run dev` lance les deux processus avec `concurrently` (`package.json` ligne 11) : le serveur avec `tsx --watch`, Vite à côté. Le proxy Vite (`vite.config.ts` ligne 39) évite les problèmes de CORS en local.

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
│     │     ├── SkillLibrary (data/skills)                                       │
│     │     └── ToolGroupState (load_tools, TTL 24 h)                            │
│     │                                                                          │
│     ├── Runner (tâches planifiées, tick 1 s) ── Platform.turn()                │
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

1. `resolveAdminMasterPassword()` (ligne 32) — fail-closed : sans mot de passe maître, le process refuse de démarrer.
2. Ouverture des stores sur le même fichier : `Store`, `AuthStore`, `WorkspaceStore` (lignes 34-41).
3. `claimOrphans(firstUser)` (lignes 46-52) — les données du monde mono-utilisateur sont rattachées au premier compte.
4. `ProviderRegistry` (lignes 53-60) — clés globales Admin, namespace système `''`.
5. `new Platform(...)` (ligne 149) puis `new Runner(...)` (ligne 161) et `createApp(...)` (ligne 181).
6. `serve(...)` (ligne 254) : au callback, `runner.start()`, réclamation/purge des pièces jointes orphelines, puis `platform.start()` (session brains + télémétrie de setup).
7. `attachComputerStream(server, ...)` (ligne 288) : proxy WebSocket du screencast.
8. `createShutdown(...)` (ligne 294) : fermeture ordonnée sur `SIGTERM`/`SIGINT`.

Deux garde-fous de process (lignes 316-322) : `unhandledRejection` est journalisé sans tuer le process ; `uncaughtException` déclenche un arrêt propre, laissant systemd/Docker relancer.

## Flux complet d'un tour (client)

1. **Client** : `CopilotKitProvider runtimeUrl="/api/copilotkit" credentials="include"` (`src/client/App.tsx` lignes 2038-2044). Le cookie de session accompagne la requête.
2. **Middleware API** (`src/server/app.ts` lignes 277-407) : rate-limit, limite de corps (1 Mo JSON, 60 Mo upload), `Cache-Control: no-store`, contrôle du `Host` (localhost, loopback, origines `APP_ORIGIN`), contrôle de l'`Origin`, rejet `Sec-Fetch-Site: cross-site`, `Content-Type` JSON obligatoire, vérification de session. La session pose `userId`, `role`, `store`, `workspace`, `connections`, `pages`, `computers` dans le contexte Hono (lignes 360-391).
3. **Route** : `app.all('/copilotkit/*')` → `platform.handle(c.req.raw, c.get('userId'))` (`src/server/workspace-routes.ts` ligne 789).
4. **Portée** : `validateRuntimeScope(request, workspace, body)` (`src/server/platform.ts` ligne 225) refuse un thread qui n'appartient pas au compte (403).
5. **Runtime** : `createCopilotHonoHandler` (`platform.ts` lignes 93-97) résout l'agent `DotAgent` du Dot concerné et appelle `runner.run(...)`.
6. **Agent** (`src/server/dot-agent.ts`, `run()` ligne 199) :
   - vérifie le Dot, les limites du compte (`monthlyLimitUsd`, providers/modèles autorisés, lignes 287-348) ;
   - installe un `check()` toutes les 100 ms : pause, changement de permissions, changement de connexions ou d'espaces annulent le tour (lignes 358-393) ;
   - résout provider, `baseUrl`, `apiKey`, modèle (lignes 309-332) ;
   - construit les outils, les groupes paresseux et le prompt système (`buildSystemPrompt`, `src/server/agent-prompt.ts`) ;
   - compacte le transcript (`compactMessages` ou `magicCompactMessages`) selon `dot.compactionStrategy` (lignes 1330-1362) ;
   - injecte les images jointes (`injectAttachedImages`) ;
   - supprime `context` et `state` du `RunAgentInput` client et filtre les messages `system`/`developer` (frontière H2) ;
   - appelle `chat()` de TanStack AI avec l'adaptateur `openaiCompatibleText` (lignes 1418-1422).
7. **Fetch modèle** : un répartiteur `fetch` scopé par run (`AsyncLocalStorage`, lignes 118-135) isole les tours concurrents. Il gère le raisonnement, la réécriture vers la cible courante, la bascule TTFT (`src/server/ttft.ts`) et le garde-coût.
8. **Événements** : les événements AG-UI remontent en SSE. `platform.handle` force `X-Accel-Buffering: no` et `no-transform` (lignes 242-251).
9. **Persistance** : à la complétion du run, `SqliteAgentRunner.persist()` réécrit `runner_runs` et `runner_threads` (`sqlite-runner.ts` lignes 183-215).
10. **Reconnexion** : un client qui revient reçoit `MESSAGES_SNAPSHOT` puis le run en cours, jamais tout l'historique.

## Persistance : un fichier, plusieurs connexions

Toutes les classes ouvrent leur propre `DatabaseSync` sur **le même fichier** (`DATABASE_PATH`, défaut `data/opendots.sqlite`) : `Store`, `AuthStore`, `WorkspaceStore` (et ses sous-stores `Pages`, `ComputerStore`, `ConnectionStore` partagent sa connexion) et `SqliteAgentRunner`. Chacune pose `PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000` — d'où l'absence de « database is locked » quand l'UI et le runner écrivent ensemble.

| Store | Tables principales | Référence |
| --- | --- | --- |
| `Store` | `settings`, `tasks`, `runs`, `events`, `memories`, `usage`, `feedback`, `attachment_users` | `src/server/store.ts` |
| `AuthStore` | `users`, `sessions`, `password_resets`, `auth_audit` | `src/server/auth-store.ts` |
| `WorkspaceStore` | `spaces`, `dots`, `dot_spaces`, `thread_bindings`, `calls`, `captures`, `thread_activity`, `skill_usage`, `app_config` | `src/server/workspace.ts` |
| `Pages` | `pages`, `page_threads`, `page_reviews` | `src/server/pages.ts` |
| `ComputerStore` | `computer_permissions`, `computer_audit` | `src/server/computer-store.ts` |
| `ConnectionStore` | `mcp_connections`, `mcp_approvals`, `mcp_actions` | `src/server/connection-store.ts` |
| `SqliteAgentRunner` | `runner_threads`, `runner_runs` | `src/server/sqlite-runner.ts` |

Les migrations sont **dans les constructeurs** : `CREATE TABLE IF NOT EXISTS` puis `ALTER TABLE ... ADD COLUMN` conditionné par `PRAGMA table_info` (voir `workspace.ts` lignes 74-104, `store.ts` lignes 119-200). Il n'y a pas d'outil de migration séparé.

Robustesse au boot : une ligne corrompue dans `runner_threads`/`runner_runs` est ignorée (comptée, conservée en base) au lieu de faire échouer le démarrage (`sqlite-runner.ts` lignes 107-154).

## Services externes au process

**Service navigateur** (`src/browser/index.ts`). Hono séparé, Bearer obligatoire (`BROWSER_SECRET` ≥ 24 caractères, comparaison `timingSafeEqual`), corps limité à 16 Ko, une seule requête à la fois (`busy` → 429), Chromium headless avec JavaScript désactivé et service workers bloqués, délai de 40 s, validation anti-SSRF (`src/browser/security.ts`), plafond de 5 Mo (`src/browser/transport.ts`).

**Ordinateurs par Dot**. Le serveur ne crée pas les conteneurs : il appelle un superviseur (`COMPUTER_SUPERVISOR_URL`, jeton superviseur) qui crée un conteneur OpenBot par Dot. Chaque Dot reçoit un jeton HMAC dérivé, jamais le jeton global (`src/server/computer-service.ts`). Le screencast passe par un WebSocket authentifié par ticket (`src/server/computer-stream.ts`).

**Provider de modèle**. Endpoint compatible OpenAI, appelé depuis `DotAgent`. Une passerelle LiteLLM locale est optionnelle : elle agrège plusieurs clés amont derrière un seul point d'entrée (voir `PROVIDER_DEFS` dans `src/server/providers.ts`).

**Recherche web, RAG, voix, MCP, comptes externes**. Tous optionnels et fail-open ou fail-closed selon la fonction : la recherche web (`WEB_SEARCH_PROVIDER`) et le corpus (`RAG_URL`) se dégradent proprement ; les secrets, eux, refusent d'être stockés sans `SECRETS_KEY`.

## Frontières de confiance

| Frontière | Mécanisme | Référence |
| --- | --- | --- |
| Navigateur → API | session serveur + `Host`/`Origin` + `Sec-Fetch-Site` + CSP stricte | `src/server/app.ts`, `src/server/index.ts` lignes 199-207 |
| Client → prompt | `context`/`state` supprimés, messages `system`/`developer` filtrés | `src/server/dot-agent.ts` |
| Modèle → outils | schémas zod stricts, permissions par Dot, approbations HITL | `src/shared/connection-types.ts`, `src/server/tool-groups.ts` |
| Résultats d'outils / pages / mémoires | traités comme données non fiables dans le prompt | `src/server/agent-prompt.ts` |
| Secrets au repos | AES-256-GCM `enc2`, clé `SECRETS_KEY`, refus sans clé | `src/server/secrets.ts` |
| Serveur → computer | HMAC par Dot, permissions par Dot, audit | `src/server/computer-service.ts` |
| Serveur → navigateur public | Bearer, SSRF bloqué, JS off, 5 Mo | `src/browser/` |
| Statique | porte `/login` : sans session, seul le public (`/login`, `/health`, `/fonts/*`, `/api/*`) est servi | `src/server/app.ts` lignes 151-185 |
| Avatars | `Cross-Origin-Resource-Policy: same-origin`, refus cross-site, session requise | `src/server/index.ts` lignes 209-224 |

## Ce que l'architecture n'est pas

- Pas de file de messages ni de broker : le `Runner` est un `setInterval` d'une seconde avec bail en base.
- Pas de cache distribué : le cache de résumé de compaction est un `Map` en mémoire (50 entrées).
- Pas de multi-tenant par base : l'isolation se fait par `user_id` en SQL, avec des stores « portés » par utilisateur (`forUser`), et un store non porté ne voit rien.
- Pas de SSR : la SPA est servie comme fichier statique, l'API est séparée.

## À retenir

- Quatre domaines compilés séparément ; le serveur est en `NodeNext`, donc les imports relatifs finissent en `.js`.
- Un seul process applicatif (4310) + un service navigateur optionnel (4311) + un superviseur d'ordinateurs (4312).
- Un tour = client AG-UI → middleware session/origine → `platform.handle` → `DotAgent` → TanStack AI → provider, avec persistance SQLite à la complétion.
- Toute la persistance tient dans un fichier SQLite en WAL, ouvert par plusieurs connexions.
- Les frontières de confiance sont explicites : client, résultats d'outils et secrets ne sont jamais crus sur parole.
- La reconnexion client est idempotente par `MESSAGES_SNAPSHOT`, pas par replay.
