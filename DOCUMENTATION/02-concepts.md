# Concepts et vocabulaire

Ce document fixe le vocabulaire du dépôt et le modèle mental à avoir avant de lire le code. Chaque notion indique **ce qu'elle est**, **où elle est stockée** et **le fichier de référence**. Les noms de tables et de champs sont ceux du code, pas des synonymes.

## Dot

Un **Dot** est un agent spécialisé : un nom, des instructions de rôle, un Espace de destination par défaut, une liste d'Espaces accessibles, un provider/modèle optionnel, des permissions (recherche, mémoire, outils, skills, corpus), un avatar et un budget de contexte.

- **Stockage** : table `dots` (plus `dot_spaces` pour les accès multi-espaces), `src/server/workspace.ts` lignes 65-73 et 133-137.
- **Type partagé** : `Dot` dans `src/shared/types.ts` lignes 182-241.
- **Référence** : un `DotAgent` est instancié par Dot dans `src/server/platform.ts` (lignes 72-91) ; CRUD via `POST /api/dots`, `PUT /api/dots/:id` (`src/server/workspace-routes.ts`).

Un Dot n'est pas un « chatbot » générique : ses permissions et son modèle sont résolus à chaque tour dans `DotAgent.run()` (`src/server/dot-agent.ts`, lignes 287-357).

## Espace

Un **Espace** est un conteneur de pages (documents). Un Dot peut être autorisé sur plusieurs Espaces ; `spaceId` est la destination par défaut, pas la propriété.

- **Stockage** : table `spaces` ; table de jointure `dot_spaces`.
- **Type** : `Space` dans `src/shared/types.ts` lignes 174-181.
- **Référence** : `src/server/workspace.ts` ; routes `POST /api/spaces`, `PUT /api/spaces/:id`.

## Page

Une **page** est un document Markdown éditable, rattaché à un Espace, avec des sous-pages possibles (`parentId`), une révision et une conversation dédiée par Dot.

- **Stockage** : table `pages` (titre, contenu, `revision`, `sourceThreadId`) et `page_threads` (thread par page × Dot), `src/server/pages.ts` lignes 63-64.
- **Type** : `Page` dans `src/server/pages.ts` lignes 24-33.
- **Référence** : `src/server/page-service.ts`, `src/server/page-tools.ts`, éditeur dans `src/client/editor/`.

L'édition passe par `expectedRevision` (`pagePatch`, `pages.ts` lignes 16-22) : une écriture sur une révision périmée est refusée, pas écrasée.

## Conversation / thread

Une **conversation** est un fil de discussion entre un compte et un Dot. Son identifiant est un `threadId` (UUID généré localement).

- **Stockage du lien** : table `thread_bindings` (`id`, `dotId`, `ownerId`, `title`, `isMaster`, `summary`), `src/server/workspace.ts` ligne 67.
- **Stockage du contenu** : tables `runner_threads` (snapshot des messages) et `runner_runs` (événements par run), `src/server/sqlite-runner.ts` lignes 65-84.
- **Type** : `Conversation` dans `src/shared/types.ts` lignes 242-256.
- **Référence** : `Platform.createConversation()` / `deleteConversation()` (`src/server/platform.ts` lignes 116-140).

Le premier thread du compte est marqué `isMaster` (« Discussion principale ») ; les autres sont des discussions parallèles.

## Tour (run)

Un **tour** est une exécution de l'agent en réponse à une entrée utilisateur. Il porte un `runId` et produit une séquence d'événements AG-UI.

- **Stockage** : une ligne `runner_runs` par run terminé (événements JSON), `src/server/sqlite-runner.ts`.
- **Type d'entrée** : `RunAgentInput` (`@ag-ui/core`) construit dans `Platform.turn()` (`platform.ts` lignes 300-307) ou par le runtime pour un tour client.
- **Référence** : `DotAgent.run()` (`src/server/dot-agent.ts`, ligne 199 et suivantes).

Un tour est borné : 200 itérations modèle (`AGENT_MAX_ITERATIONS`), 60 minutes (`AGENT_TURN_TIMEOUT_MS`), 1 $ estimé (`AGENT_MAX_TURN_COST_USD`) — `dot-agent.ts` lignes 98-106.

## Message

Un **message** est une unité de conversation au format AG-UI : `role` (`user`, `assistant`, `tool`, `reasoning`), `content`, `id`.

- **Stockage** : sérialisé dans `runner_threads.messages` (snapshot) et dans les événements de `runner_runs`.
- **Référence** : `Platform.turn()` réinjecte l'historique via `this.runner.getThreadMessages(threadId)` (`platform.ts` ligne 289) ; la connexion client reçoit un `MESSAGES_SNAPSHOT` (`sqlite-runner.ts` lignes 226-231).

Les messages `system` et `developer` venant du client sont filtrés avant l'appel modèle (`dot-agent.ts`, lignes ~1380-1390) : seul le prompt système serveur s'applique.

## Appel d'outil (tool call)

Un **appel d'outil** est une demande du modèle d'exécuter une fonction serveur (lire une page, naviguer, lancer une commande, appeler un MCP…). Chaque outil est déclaré avec un schéma zod et exécuté côté serveur.

- **Déclaration** : `defineTool({ name, description, parameters, execute })` (`@copilotkit/runtime/v2`), ex. `src/server/skill-tools.ts`.
- **Groupes paresseux** : `research`, `pdf`, `computer`, `external`, `mcp`, `skills`, chargés par `load_tools` (`src/server/tool-groups.ts` lignes 9-27).
- **Référence** : `src/server/dot-agent.ts` (assemblage des outils), `src/server/agent-steps.ts` (libellés d'étape).

Un résultat d'outil renvoyé au modèle est tronqué à 6 000 caractères ; le contenu complet est archivé et rappelable (`TOOL_RESULT_LIMIT`, `dot-agent.ts` ligne 151).

## Étape (step)

Une **étape** est la projection lisible d'un appel d'outil dans le fil : « Recherche web », « Lecture de la page »… Elle est dérivée des événements `TOOL_CALL_START` / `TOOL_CALL_END` par un `StepTracker`.

- **Référence** : `src/server/agent-steps.ts` (`stepLabelForTool`, ligne 44), `src/client/useAgentSteps.ts`, `src/client/StepCard.tsx`.

## Approbation HITL

Une **approbation** est une pause humaine avant un effet de bord : exécuter un outil MCP non read-only, ou enregistrer une page rédigée par l'agent.

- **MCP** : table `mcp_approvals`, TTL 1 h (`APPROVAL_TTL_MS`, `src/shared/connection-types.ts` ligne 37) ; l'agent appelle `connectionActionTool` avec l'`approvalId`.
- **Page** : table `page_reviews` (`threadId`, `toolCallId`, `draft`), `src/server/pages.ts` ligne 54 ; l'outil est `review_space_page` (`src/shared/page-review.ts`).
- **Référence** : `src/server/connection-store.ts`, `src/client/PageReviewCard.tsx`, `src/client/ConnectionActionCard.tsx`.

## Mémoire

Une **mémoire** est une préférence durable, explicite, partagée par tous les Dots d'un compte.

- **Stockage** : table `memories` (`text`, `source` `manual`/`explicit`, `threadId`, `messageId`, `origin`), `src/server/store.ts` lignes 100-109.
- **Limites** : 200 entrées, 500 caractères par note (`MEMORY_LIMIT`, `MEMORY_MAX_CHARS`, `src/server/memory-capture.ts`).
- **Injection** : budget de 2 000 caractères dans le prompt (`MEMORY_BUDGET`, `src/server/agent-prompt.ts` ligne 6).
- **Référence** : `src/server/memory-capture.ts` (capture explicite), routes `/api/memories`.

## Cerveau de session

Le **cerveau de session** est un bloc de notes durable **propre à une conversation**, maintenu par l'agent (`session_brain_note`, `session_brain_read`, `session_brain_write`).

- **Stockage** : fichiers Brotli `notes.md.br` sous `data/session-brains` (`SESSION_BRAIN_DIR`), `src/server/session-brain.ts` ligne 100 ; cache RAM 1 GiB, disque 5 GiB, corbeille 5 jours.
- **Injection** : 2 048 octets par défaut (`DEFAULT_PROMPT_BYTES`, ligne 22).
- **Référence** : `src/server/session-brain.ts`, `src/server/session-brain-tools.ts`, `src/server/session-brain-summarizer.ts`.

À ne pas confondre avec le **cerveau Operator**, réservé au développement et jamais injecté dans les Dots publics (`src/server/operator-brain.ts`).

## Skill

Un **skill** est une procédure réutilisable (un dossier avec `SKILL.md` et des ressources) que l'agent peut rechercher et charger à la demande.

- **Stockage** : bibliothèque hôte `data/skills` (`SKILLS_DIR`), indexée au boot par `src/server/skills-library.ts` ; usage par compte/Dot dans `skill_usage`.
- **Outils** : `search_skills`, `load_skill`, `read_skill_file` (`src/server/skill-tools.ts`).
- **Activation** : flag `skillsEnabled` par Dot (OFF par défaut) + kill switch/allowlist du compte.
- **Référence** : `src/server/skills-library.ts`, `src/server/skills-routing.ts`.

## Computer

Le **computer** est un ordinateur isolé par Dot : navigateur, fichiers, terminal optionnel, dans un conteneur OpenBot piloté par un superviseur externe.

- **Stockage** : permissions `computer_permissions`, journal `computer_audit` (`src/server/computer-store.ts` lignes 24-25).
- **Référence** : `src/server/computer-service.ts` (client HTTP + HMAC par Dot), `src/server/computer-stream.ts` (screencast CDP), `src/server/computer-tools.ts`.
- **Bornes** : plafonds optionnels par conteneur, `COMPUTER_CPUS` (défaut compose : 2) et `COMPUTER_MEMORY_BYTES` (défaut compose : 2 GiB) — `compose.computers.yml` lignes 43-44.

Ne pas confondre le **workspace** du computer (sandbox du conteneur) avec les **pièces jointes** du chat (fichiers de `data/attachments`).

## Provider / Modèle

Un **provider** est un endpoint compatible OpenAI (`/chat/completions`) : OpenCode, une passerelle LiteLLM locale, OpenRouter, DeepSeek, etc. Un **modèle** est un identifiant sélectionnable chez ce provider.

- **Stockage des clés** : chiffrées `enc2` dans `app_config` sous `provider:<id>` (`src/server/providers.ts` lignes 220-285), ou lues dans l'environnement.
- **Résolution par tour** : `dot.provider` → provider explicite, sinon provider par défaut du serveur ; `dot.model` → modèle, sinon défaut (`dot-agent.ts` lignes 309-332).
- **Référence** : `src/server/providers.ts` (`PROVIDER_DEFS`), `src/shared/models.ts`.

## Budget de contexte

Le **budget de contexte** est la fenêtre allouée à un Dot, en tokens : 32 768, 65 536 ou 131 072. `null` signifie « Max » : le contexte natif du modèle, au moins 256 000.

- **Stockage** : colonne `dots.contextBudget`, `src/server/workspace.ts` ligne 85.
- **Référence** : route `PUT /api/dots/:id/context-budget` (`workspace-routes.ts` lignes 581-598), utilisation dans `dot-agent.ts` via `compactionWindow(dot.contextBudget, config.contextWindow)` : budget du Dot (256K s'il est nul), toujours borné par `OPENAI_CONTEXT_WINDOW` quand il est défini.

## Compaction

La **compaction** remplace le milieu d'un transcript trop long par un résumé, en gardant le début (contexte système) et la fin (échanges récents). Elle tourne une fois par tour, avant l'appel modèle.

- **Seuils** : déclenchement à 50 % de la fenêtre utilisable, queue conservée à 20 %, plancher de 2 000 tokens (`TRIGGER_FRAC`, `KEEP_TAIL_FRAC`, `MIN_COMPACT_TRIGGER_TOKENS`, `src/server/context-compaction.ts` lignes 39-46).
- **Réserve** : prompt système + schémas d'outils estimés, soustraits une seule fois (`estimateReserveTokens`, `compactionBudgets`).
- **Stratégies** : `native` (défaut) ou `magic-compact` (messages utilisateur intacts, résumé par tour assistant), `src/server/magic-compaction.ts`.
- **Stockage** : colonne `dots.compactionStrategy` ; route `PUT /api/dots/:id/compaction-strategy`.

## Tâche planifiée

Une **tâche** est une instruction récurrente (intervalle ou cron + fuseau) exécutée par le `Runner` dans la conversation d'origine.

- **Stockage** : table `tasks` (`cron`, `timezone`, `nextRunAt`, `lease`, `failCount`, `lastStatus`), `src/server/store.ts`.
- **Référence** : `src/server/runner.ts` (tick chaque seconde, bail, timeout 10 min), `src/server/cron.ts`.

## Usage et coût

L'**usage** agrège tokens d'entrée, de sortie, tokens relus depuis le cache provider et coût estimé, par appel et par Dot.

- **Stockage** : table `usage` (`dotId`, `model`, `resolvedModel`, `cachedTokens`, `costUsd`, `messageId`), `src/server/store.ts`.
- **Référence** : `GET /api/usage`, `estimateCostUsd` (`src/shared/pricing.ts`), panneau reasoning.

## Session (authentification)

Une **session** est un identifiant aléatoire stocké haché côté serveur, porté par le cookie `nevadots-session` (`HttpOnly`, `SameSite=Lax`, `Secure` en HTTPS).

- **Stockage** : tables `users` / `sessions` (`src/server/auth-store.ts`), base comptes dans le même fichier SQLite.
- **Référence** : `src/server/app.ts` lignes 41-54 et 344-391 ; `/api/auth/me` pour l'identité courante.

## À retenir

- Un **Dot** est la persona et sa configuration ; un **Espace** est un conteneur de pages ; une **conversation** est un `threadId` lié à un Dot.
- Le **transcrit** vit dans `runner_threads`/`runner_runs`, le **lien** conversation↔Dot dans `thread_bindings`.
- Un **tour** est borné (200 itérations, 60 min, 1 $) et produit des événements AG-UI.
- **Mémoire** = préférences du compte ; **cerveau de session** = notes d'une conversation ; **cerveau Operator** = développement uniquement.
- **Budget de contexte** et **compaction** sont deux réglages distincts par Dot, stockés sur la ligne `dots`.
- Les **approbations HITL** couvrent les effets de bord MCP (1 h) et l'enregistrement de page.
