# Tour du dépôt

Ce document est la carte de navigation du dépôt : arborescence commentée, « où toucher quoi » pour les modifications courantes, et conventions de code réellement appliquées. Il complète `03-architecture.md` (le pourquoi) par le concret (le où).

## Arborescence (2 niveaux)

```
.
├── src/
│   ├── client/              SPA React 19 (Vite)
│   │   └── editor/          Éditeur de pages Tiptap
│   ├── server/              API Hono + runtime agent
│   ├── browser/             Microservice de lecture web (Playwright)
│   ├── shared/              Types + schémas zod partagés client↔serveur
│   └── build/               Plugin PostCSS du thème sombre
├── tests/                   Suites Vitest (un fichier par module)
│   ├── fixtures/            Flux SSE, zip de skills synthétiques
│   └── golden/              Corpus des questions d'or
├── docs/
│   ├── Nevadots/            Doc du fork (FR)
│   └── Opendots/            Doc amont (EN), déplacée telle quelle
├── deployment/computers/    Dockerfile superviseur, durcissement, pare-feu docker0
├── public/                  Statique servi par le serveur
│   ├── dots/                Avatars animés par Dot
│   └── fonts/               Police Geist auto-hébergée
├── scripts/                 Outils de build (optimisation avatars)
├── android/                 Projet TWA (Trusted Web Activity)
├── data/                    Runtime local (gitignoré)
│   ├── attachments/         Pièces jointes du chat
│   ├── session-brains/      Notes de session (Brotli)
│   └── skills/              Bibliothèque de skills hôte
├── compose.yml              App + navigateur (profils)
├── compose.computers.yml    Superviseur OpenBot épinglé
├── vite.config.ts           Build client + config Vitest
├── tsconfig.json            Typecheck global (client, tests)
└── tsconfig.server.json     Build serveur (NodeNext)
```

Fichiers racine notables : `package.json` (scripts et dépendances), `index.html` (shell SPA), `.env.example` (liste des variables, jamais de valeurs), `CONTRIBUTING.md`, `SECURITY.md`, `Dockerfile`, `renovate.json`.

## `src/server/` — le cœur

| Fichier                                                      | Rôle                                                                                                                                                       |
| ------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `index.ts`                                                   | Point d'entrée : config, stores, `Platform`, `Runner`, `createApp`, `serve`, shutdown                                                                      |
| `app.ts`                                                     | Routes noyau : auth, `/api/state`, tâches, réglages, mémoires, usage, feedback, `/health`                                                                  |
| `workspace-routes.ts`                                        | Routes `/api/workspace`, Dots, Espaces, conversations, voix, `/copilotkit/*`                                                                               |
| `platform.ts`                                                | Possède le `CopilotRuntime`, le `SqliteAgentRunner`, les services métier                                                                                   |
| `dot-agent.ts`                                               | La seule classe agent : boucle, outils, prompt, compaction, bascule modèle                                                                                 |
| `agent-prompt.ts`                                            | Construction du prompt système stable (persona, règles, outils, code) et du contexte du tour                                                               |
| `prompt-cache.ts`                                            | Contexte du tour collé au dernier message utilisateur, `x-session-id` OpenRouter, copies sans mutation                                                     |
| `aux-model.ts`                                               | Modèle des appels annexes (notes de session, compaction, questions de suivi) : env `AGENT_AUX_*` ou réglage du Dot, repli sur le modèle du tour            |
| `platform-config.ts`                                         | Résolution des variables d'environnement (`PlatformConfig`, `AGENT_AUX_*`, `FOLLOWUPS_ENABLED`, limites, voix, etc.)                                       |
| `follow-ups.ts`                                              | Questions de suivi : prompt, parsing, filtre de sécurité, génération et `FollowUpScheduler` (concurrence 2, timeout 20 s, seuil 200 car.)                  |
| `thread-context.ts`                                          | Ancrage des requêtes RAG sur le fil + notes (`ragQueriesForTurn`) et indice de sujet (`topicHint`)                                                         |
| `rag.ts` / `rag-prefetch.ts`                                 | Client corpus fail-open (`quality`/BM25, cache 30 s, option `quiet`) et cache RAM de préchauffage des questions de suivi (TTL 10 min, 3/fil, 200 globales) |
| `reasoning-effort.ts`                                        | Choix automatique du niveau de réflexion par tour                                                                                                          |
| `screenshot-middleware.ts`                                   | Captures d'écran dans la boucle du tour (2 gardées en image au plus)                                                                                       |
| `generate-file.ts`                                           | Outils `generate_file` et `generate_archive` (fichiers produits pour le chat)                                                                              |
| `tool-groups.ts`                                             | Groupes d'outils paresseux + outil `load_tools`                                                                                                            |
| `sqlite-runner.ts`                                           | Runner durable (miroir SQLite, `MESSAGES_SNAPSHOT`)                                                                                                        |
| `store.ts`                                                   | Tâches, mémoires, usage, feedback, pièces jointes                                                                                                          |
| `workspace.ts`                                               | Espaces, Dots, conversations, activité, skills, `thread_followups`                                                                                         |
| `pages.ts` / `page-service.ts` / `page-tools.ts`             | Pages, éditeur, outils de page                                                                                                                             |
| `computer-*.ts`                                              | Service, routes, outils, store et flux du computer                                                                                                         |
| `connection-*.ts` / `connections.ts`                         | Connexions MCP et approbations (y compris les écritures des comptes externes)                                                                              |
| `external-accounts.ts` / `external-tools.ts`                 | Comptes externes OAuth/API, outil `external_service_call` (lectures directes, écritures approuvées)                                                        |
| `net-security.ts`                                            | Anti-SSRF : plages bloquées, validation des URLs MCP, redirections MCP revalidées                                                                          |
| `providers.ts`                                               | Registre de providers et stockage chiffré des clés                                                                                                         |
| `context-compaction.ts` / `magic-compaction.ts`              | Les deux stratégies de compaction                                                                                                                          |
| `agent-steps.ts`                                             | Dérivation des étapes depuis les appels d'outils                                                                                                           |
| `skills-library.ts` / `skill-tools.ts` / `skills-routing.ts` | Bibliothèque, outils et routeur de skills                                                                                                                  |
| `session-brain*.ts`                                          | Notes de session, résumé, outils                                                                                                                           |
| `operator-brain.ts` / `brain-tools.ts`                       | Cerveau Operator, réservé au développement                                                                                                                 |
| `secrets.ts`                                                 | Chiffrement au repos `enc2`                                                                                                                                |
| `auth-store.ts`                                              | Comptes, sessions, codes de reset, audit                                                                                                                   |
| `research.ts` / `parallel.ts`                                | Recherche web (provider Parallel ou navigateur)                                                                                                            |
| `rag.ts` / `rag-prefetch.ts`                                 | Pré-recherche du corpus documentaire et préchauffage RAM des questions de suivi                                                                            |
| `thread-context.ts`                                          | Requêtes RAG ancrées fil + notes et `topicHint`                                                                                                            |
| `ttft.ts` / `model-failover.ts` / `model-errors.ts`          | Robustesse des appels modèle (bascule TTFT, relances 429/5xx avec `Retry-After`, coupure des flux muets)                                                   |
| `cron.ts` / `runner.ts`                                      | Tâches planifiées (cron, bail renouvelé, timeout, exécution en parallèle)                                                                                  |
| `headless.ts`                                                | Tour sans navigateur (tâches, voix) : texte du tour, attente d'une conversation libre                                                                      |
| `shutdown.ts`                                                | Arrêt ordonné idempotent                                                                                                                                   |

## `src/client/` — l'interface

`App.tsx` est le hub d'état : il charge `/api/state` et `/api/workspace`, rafraîchit toutes les 3 s quand l'onglet est visible (lignes 508-514), et distribue aux panneaux. `Chat.tsx` porte le fil et la connexion AG-UI. `Composer.tsx` est le champ d'envoi partagé accueil/session.

Panneaux et vues notables : `ComputerPanel.tsx`, `ActivityPanel.tsx`, `ReasoningPanel.tsx`, `SpaceWorkspace.tsx`, `WorkspaceDialog.tsx` (Réglages), `AccountsPanel.tsx`, `VoicePanel.tsx`, `SkillsAdminPanel.tsx`, `FeedbackPanel.tsx`.

Composants du fil ajoutés le 2026-12-19 : `FoldedOutput.tsx` (sorties d'outils repliées à 20 lignes), `CodeBlock.tsx` (code coloré, copier, télécharger, plein écran), `ProducedFiles.tsx` (cartes des fichiers produits), `RunClock.tsx` (minuteur du tour et notice de pré-remplissage local, isolés du transcript), `BrowserScreen.tsx` (écran du navigateur du Dot), `AuxModelSection.tsx` (réglage « Appels annexes », avertissement étendu aux questions de suivi). **Questions de suivi (2026-12-20)** : `FollowUps.tsx` (groupe accessible, boutons) et `useFollowUps.ts` (appel immédiat, polling 1,5 s × 14 max, annulation), branchés dans `Chat.tsx`/`ChatTranscript.tsx`.

Modules sans JSX : `api.ts` (fetch + redirection `/login` sur 401), `session-model.ts` / `run-status-model.ts` (état partagé), `useAgentSteps.ts`, `useAttachments.ts`, `useVoice.ts`, `useHeldMascotState.ts`, `useEventCallback.ts`, `useFollowUps.ts`, `speech-engine.ts`, `page-context.ts`, `thinking-words.ts` (mots du spinner), `produced-files.ts` (fichiers lus dans les résultats d'outils), `streaming-markdown.ts` (Markdown progressif), `response-stats.ts` (pied de réponse, dont preuve corpus), `browser-frames.ts` et `browser-frame.worker.ts` (décodage de l'écran navigateur hors fil principal).

CSS : `main.tsx` importe dans un ordre précis — `fonts.css`, `style.css`, `editor.css`, `tokens.css`, `refonte.css`, `refonte-ocean.css`, `motion.css`, `premium.css`, puis `responsive.css` **en dernier**. Toute règle desktop doit donc vivre dans une media query `min-width: 761px` pour ne pas être écrasée par la couche responsive. `responsive.css` ne se modifie pas : une nouvelle règle va en fin de `refonte.css`. Le 2026-12-19, les règles écrasées et les classes inutilisées ont été retirées (CSS compilé d'environ 635 Ko à 536 Ko, `responsive.css` intact) ; avant d'ajouter une classe, vérifier qu'elle n'existe pas déjà sous un autre nom.

## `src/shared/` — le contrat

Tout type ou schéma utilisé des deux côtés du réseau vit ici : `types.ts` (Dot, Space, Conversation, Task, Memory, Settings), `models.ts` (catalogue de providers), `connection-types.ts`, `page-review.ts`, `computer-types.ts`, `pricing.ts`, `activity.ts` (dont l'affichage des sorties d'outils), `aux-model.ts` (réglage « Appels annexes »), `avatars.ts`, `skill-types.ts`.

Modifier un fichier de `src/shared/` impacte **client et serveur** : il faut vérifier les deux côtés et les tests.

## Où toucher quoi

| Besoin                        | Fichier(s)                                              | Remarque                                                     |
| ----------------------------- | ------------------------------------------------------- | ------------------------------------------------------------ |
| Ajouter une route REST métier | `src/server/workspace-routes.ts`                        | Montée sur `/api` dans `app.ts` ligne 856                    |
| Ajouter une route noyau       | `src/server/app.ts`                                     | Auth, état, tâches, réglages                                 |
| Ajouter un outil agent        | un fichier `*-tools.ts`, puis `src/server/dot-agent.ts` | Déclarer avec `defineTool` + schéma zod                      |
| Rendre un outil paresseux     | `src/server/tool-groups.ts`                             | Ajouter le groupe dans `TOOL_GROUPS` et le prompt            |
| Changer le prompt système     | `src/server/agent-prompt.ts`                            | Budgets : `MEMORY_BUDGET`, `PAGE_BUDGET`, `DOCUMENTS_BUDGET` |
| Ajouter un provider           | `src/server/providers.ts` (`PROVIDER_DEFS`)             | `baseUrl`, `envKey`, modèles de repli                        |
| Ajouter une migration         | constructeur du store concerné                          | `workspace.ts`, `store.ts`, `pages.ts`, `auth-store.ts`      |
| Ajouter un champ de Dot       | `src/shared/types.ts` + `workspace.ts` + route + client | Migration `ALTER TABLE dots`                                 |
| Ajouter un panneau client     | `src/client/*.tsx`, câblage dans `App.tsx`/`Chat.tsx`   | Réutiliser les classes `.p-*`                                |
| Ajouter une variable d'env    | `src/server/index.ts` (`config`) + `.env.example` + doc | Jamais de valeur par défaut secrète                          |
| Ajouter un test               | `tests/<module>.test.ts`                                | Un fichier par module testé                                  |

## Conventions

**Formatage.** Prettier avec `{ "singleQuote": true, "trailingComma": "all" }` (`.prettierrc.json`). `npm run format` réécrit, `npm run check-format` vérifie (utilisé par la CI).

**Lint.** `eslint.config.js` : `@eslint/js` recommandé + `typescript-eslint` recommandé, plus une règle `no-unused-vars` qui ignore les paramètres préfixés `_`.

**TypeScript.** `strict: true`, `noEmit: true` pour le typecheck global. Le client est en `moduleResolution: "Bundler"` ; le serveur est compilé à part en `NodeNext`, ce qui impose les extensions `.js` dans les imports relatifs du serveur.

**Validation.** Les entrées de route sont validées avec zod, en `.strict()` (un champ inconnu est refusé). Exemple : `PUT /dots/:id/context-budget` accepte uniquement `32768`, `65536`, `131072` ou `null` (`workspace-routes.ts` lignes 583-600).

**Tests.** Vitest, sans config dédiée (la config de test est dans `vite.config.ts`, qui exclut `data/**` et `OffLineFork/**`). `npm test` lance `DO_NOT_TRACK=1 vitest run`. Les tests UI utilisent `react-test-renderer`, pas jsdom. Les fixtures vivent dans `tests/fixtures/`. Le corpus « golden » est lancé par `npm run golden`.

**Node.** `engines.node >= 24` : le serveur utilise `node:sqlite` (`DatabaseSync`), indisponible avant.

**Pipeline avant de conclure** (`docs/Nevadots/SETUP.md` § Vérifications) :

```sh
npm run check-format
npm run lint
npm run typecheck
npm test
npm run build
```

**Commits.** L'historique observé suit les commits conventionnels (`feat(dots-v4): ...`, `style(dots-v4): ...`). Les messages sont en français ou en anglais selon la zone touchée, mais restent descriptifs du comportement.

## Lire le code dans le bon ordre

Pour prendre le dépôt en main sans se perdre :

1. `src/shared/types.ts` — le vocabulaire de données (Dot, Space, Conversation, Task, Memory, Settings).
2. `src/server/index.ts` — le câblage : stores, `Platform`, `Runner`, `createApp`, `serve`.
3. `src/server/platform.ts` — qui possède quoi (runtime, runner, pages, computers, skills).
4. `src/server/dot-agent.ts` — la boucle : permissions, provider, outils, prompt, compaction, appel modèle.
5. `src/server/agent-prompt.ts` — ce que le modèle voit réellement.
6. `src/server/app.ts` et `workspace-routes.ts` — les routes et leurs garde-fous.
7. `src/client/App.tsx` puis `Chat.tsx` — l'état client et le fil.

## Tests : où regarder

Les tests portent le nom du module testé (`tests/dot-tools.test.ts`, `tests/context-compaction.test.ts`, `tests/workspace.test.ts`). Pour une régression, chercher d'abord la suite du module modifié, puis les suites transverses : `app.test.ts` (middleware et auth), `client-safety.test.tsx` (XSS/URL), `chat-connect-replay.test.ts` (idempotence de connexion), `computer-stream-ticket.test.ts` (tickets WebSocket).

## Ce qui est gitignoré

`.env`, `data/` (base, pièces jointes, cerveaux, skills), `dist/`, `node_modules/`, `OffLineFork/` (bureau de planification du fork), `docs/FORKoffLine/` (artefacts historiques), `docs/Opendots/` (doc amont conservée localement, non suivie par git). Les avatars **Raven 2026** (`public/dots/raven-2026/**`) sont suivis et poussés (décision 2026-12-25) ; les anciens dossiers `public/dots/leo/**` (ignoré), `sam/**` et `aline/**` restent locaux/déconnectés et ne sont plus servis.

## À retenir

- `src/server/` est le cœur : `platform.ts` possède les services, `dot-agent.ts` possède la boucle.
- Une route métier va dans `workspace-routes.ts` ; une route noyau dans `app.ts` ; les deux sont montées sur `/api`.
- Un outil s'ajoute dans un `*-tools.ts` puis se branche dans `dot-agent.ts` ; les groupes paresseux se déclarent dans `tool-groups.ts`.
- Les migrations sont dans les constructeurs de stores, pas dans un dossier dédié.
- `src/shared/` est un contrat bidirectionnel : toute modification se vérifie côté client **et** serveur.
- Avant de livrer : `check-format`, `lint`, `typecheck`, `test`, `build` — le même pipeline que la CI.
