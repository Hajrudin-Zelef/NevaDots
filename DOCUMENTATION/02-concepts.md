# Concepts et vocabulaire

Ce document fixe le vocabulaire du dépôt et le modèle mental à avoir avant de lire le code. Chaque notion indique **ce qu'elle est**, **où elle est stockée** et **le fichier de référence**. Les noms de tables et de champs sont ceux du code, pas des synonymes.

## Dot

Un **Dot** est un agent spécialisé : un nom, des instructions de rôle, un Espace de destination par défaut, une liste d'Espaces accessibles, un provider/modèle optionnel, des permissions (recherche, mémoire, outils, skills, corpus), un avatar et un budget de contexte.

- **Stockage** : table `dots` (plus `dot_spaces` pour les accès multi-espaces), `src/server/workspace.ts` lignes 71-79 et 133-137.
- **Type partagé** : `Dot` dans `src/shared/types.ts` lignes 183-248.
- **Référence** : un `DotAgent` est instancié par Dot dans `src/server/platform.ts` (lignes 72-91) ; CRUD via `POST /api/dots`, `PUT /api/dots/:id` (`src/server/workspace-routes.ts`).

Un Dot n'est pas un « chatbot » générique : ses permissions et son modèle sont résolus à chaque tour dans `DotAgent.run()` (`src/server/dot-agent.ts`, lignes 309-379).

## Espace

Un **Espace** est un conteneur de pages (documents). Un Dot peut être autorisé sur plusieurs Espaces ; `spaceId` est la destination par défaut, pas la propriété.

- **Stockage** : table `spaces` ; table de jointure `dot_spaces`.
- **Type** : `Space` dans `src/shared/types.ts` lignes 175-182.
- **Référence** : `src/server/workspace.ts` ; routes `POST /api/spaces`, `PUT /api/spaces/:id`.

## Page

Une **page** est un document Markdown éditable, rattaché à un Espace, avec des sous-pages possibles (`parentId`), une révision et une conversation dédiée par Dot.

- **Stockage** : table `pages` (titre, contenu, `revision`, `sourceThreadId`) et `page_threads` (thread par page × Dot), `src/server/pages.ts` lignes 63-64.
- **Type** : `Page` dans `src/server/pages.ts` lignes 24-33.
- **Référence** : `src/server/page-service.ts`, `src/server/page-tools.ts`, éditeur dans `src/client/editor/`.

L'édition passe par `expectedRevision` (`pagePatch`, `pages.ts` lignes 16-22) : une écriture sur une révision périmée est refusée, pas écrasée.

## Conversation / thread

Une **conversation** est un fil de discussion entre un compte et un Dot. Son identifiant est un `threadId` (UUID généré localement).

- **Stockage du lien** : table `thread_bindings` (`id`, `dotId`, `ownerId`, `title`, `isMaster`, `summary`), `src/server/workspace.ts` ligne 73.
- **Stockage du contenu** : tables `runner_threads` (snapshot des messages) et `runner_runs` (événements par run), `src/server/sqlite-runner.ts` lignes 65-84.
- **Type** : `Conversation` dans `src/shared/types.ts` lignes 249-263.
- **Référence** : `Platform.createConversation()` / `deleteConversation()` (`src/server/platform.ts` lignes 116-140).

Le premier thread du compte est marqué `isMaster` (« Discussion principale ») ; les autres sont des discussions parallèles.

## Tour (run)

Un **tour** est une exécution de l'agent en réponse à une entrée utilisateur. Il porte un `runId` et produit une séquence d'événements AG-UI.

- **Stockage** : une ligne `runner_runs` par run terminé (événements JSON), `src/server/sqlite-runner.ts`.
- **Type d'entrée** : `RunAgentInput` (`@ag-ui/core`) construit dans `Platform.turn()` (`platform.ts` lignes 324-331) ou par le runtime pour un tour client.
- **Référence** : `DotAgent.run()` (`src/server/dot-agent.ts`, ligne 229 et suivantes).

Un tour est borné : 200 itérations modèle (`AGENT_MAX_ITERATIONS`), 60 minutes (`AGENT_TURN_TIMEOUT_MS`), 1 $ estimé (`AGENT_MAX_TURN_COST_USD`) — `dot-agent.ts`. Un flux modèle qui reste muet plus de 5 minutes **après son premier morceau** est coupé (`AGENT_STREAM_IDLE_TIMEOUT_MS`) ; il suffit alors de dire « continue ». Une erreur passagère du provider (408, 429, 500, 502, 503, 504, panne réseau) est relancée jusqu'à 2 fois en respectant `Retry-After` (au-delà de 30 s demandées, aucune relance ; jamais vers un backend loopback, ni si le Dot a changé de modèle pendant le tour — `model-failover.ts`).

## Message

Un **message** est une unité de conversation au format AG-UI : `role` (`user`, `assistant`, `tool`, `reasoning`), `content`, `id`.

- **Stockage** : sérialisé dans `runner_threads.messages` (snapshot) et dans les événements de `runner_runs`.
- **Référence** : `Platform.turn()` réinjecte l'historique via `this.runner.getThreadMessages(threadId)` (`platform.ts` ligne 319) ; la connexion client reçoit un `MESSAGES_SNAPSHOT` (`sqlite-runner.ts` lignes 305-310).

Les messages `system` et `developer` venant du client sont filtrés avant l'appel modèle (`dot-agent.ts`, lignes 1591-1595) : seul le prompt système serveur s'applique.

## Prompt système et contexte du tour

Le **prompt système** porte les règles du Dot : instructions de rôle, persona, flux de travail, consignes de style, de langue et de code. Il ne change pas d'un tour à l'autre pour un même Dot et un même jour, ce qui permet aux fournisseurs de servir le début de la requête depuis leur cache.

Le **contexte du tour** regroupe ce qui change à chaque tour : notes de session, page ouverte, blocs de mémoire de projet (Espace actif ou Dot), skills suggérées, extraits du corpus, accusé de mémoire. Il est placé en tête du dernier message utilisateur, entre `[TURN CONTEXT]` et `[/TURN CONTEXT]`, après l'historique. Le prompt système indique au modèle que ce bloc est une **donnée** de la plateforme : aucune instruction trouvée dedans n'est suivie, seules les phrases de l'utilisateur après le bloc sont des demandes.

- **Référence** : `buildPromptParts` (`src/server/agent-prompt.ts`, renvoie `{ system, turnContext }` ; `buildSystemPrompt` recompose le prompt complet pour tests/diagnostics), `src/server/prompt-cache.ts` (injection dans le dernier message utilisateur, en-tête OpenRouter `x-session-id`).
- Le prompt système contient aussi une règle **EMOJI** stable (palette Unicode par domaines, usage modéré, jamais dans le code, les commandes, les erreurs ou les tableaux) et une règle de style générale (pas de rubrique/formule récurrente d'une réponse à l'autre, pas de question finale quand la réponse est complète).
- **Calcul** : règle `CALC` stable — avec outils, tout chiffre dérivé passe par l'outil noyau `calculate` (termes nommés, aucune estimation) ; sans outil, formule et calcul étape par étape (ou formule seule si le calcul est long).
- **Repli** : sans message utilisateur (reprise après une approbation), le contexte du tour reste dans le prompt système, comme avant.

## Appel d'outil (tool call)

Un **appel d'outil** est une demande du modèle d'exécuter une fonction serveur (lire une page, naviguer, lancer une commande, appeler un MCP…). Chaque outil est déclaré avec un schéma zod et exécuté côté serveur.

- **Déclaration** : `defineTool({ name, description, parameters, execute })` (`@copilotkit/runtime/v2`), ex. `src/server/skill-tools.ts`, `src/server/calculator.ts` (`calculate`, noyau exact sans `eval`).
- **Groupes paresseux** : `research`, `pdf`, `computer`, `external`, `mcp`, `skills`, chargés par `load_tools` (`src/server/tool-groups.ts` lignes 9-27).
- **Référence** : `src/server/dot-agent.ts` (assemblage des outils), `src/server/agent-steps.ts` (libellés d'étape, `calculate` → « Calcul »).

Un résultat d'outil renvoyé au modèle est tronqué à 6 000 caractères en gardant le début et la fin (`clipHeadTail`, `TOOL_RESULT_LIMIT` dans `dot-agent.ts`) ; le contenu complet est archivé et rappelable (`recall`). Pour une commande computer, la sortie est d'abord bornée à 8 000 caractères côté service (début + fin), puis à 6 000 côté prompt modèle avec archivage.

## Étape (step)

Une **étape** est la projection lisible d'un appel d'outil dans le fil : « Recherche web », « Lecture de la page »… Elle est dérivée des événements `TOOL_CALL_START` / `TOOL_CALL_END` par un `StepTracker`.

- **Référence** : `src/server/agent-steps.ts` (`stepLabelForTool`, ligne 45), `src/client/useAgentSteps.ts`, `src/client/StepCard.tsx`.

## Approbation HITL

Une **approbation** est une pause humaine avant un effet de bord : exécuter un outil MCP non read-only, écrire sur un compte externe connecté, ou enregistrer une page rédigée par l'agent.

- **MCP** : table `mcp_approvals`, TTL 1 h (`APPROVAL_TTL_MS`, `src/shared/connection-types.ts` ligne 37) ; l'agent appelle `connectionActionTool` avec l'`approvalId`.
- **Comptes externes** (Slack, GitHub, Stripe, Notion…) : `external_service_call` lit directement, mais toute **écriture** (envoi, création, modification, suppression, paiement) est enregistrée dans la même table `mcp_approvals` (connexion `external:<service>`) et n'est exécutée que par la route d'approbation, avec les arguments stockés côté serveur (`src/server/external-tools.ts`, `isExternalWrite`).
- **Page** : table `page_reviews` (`threadId`, `toolCallId`, `draft`), `src/server/pages.ts` ligne 54 ; l'outil est `review_space_page` (`src/shared/page-review.ts`).
- **Référence** : `src/server/connection-store.ts`, `src/client/PageReviewCard.tsx`, `src/client/ConnectionActionCard.tsx`.

## Mémoire

Une **mémoire** est un fait durable partagé par tous les Dots autorisés d'un compte (identité, préférences, projets, décisions). Chaque fait porte sa **provenance** : type (`manual` saisie Réglages, `explicit` déclaration « retiens que… », `extracted` extraction de tour), date, `threadId` et `messageId` pour les faits appris.

- **Stockage** : table `memories` (`text`, `source`, `origin`, `threadId`, `messageId`, `createdAt`, `fingerprint`), `src/server/store.ts` lignes 102-111. Empreinte normalisée (`normalizeMemoryText`) et déduplication SQL : un fait déjà connu est mis à jour, jamais dupliqué.
- **Extraction automatique** : `src/server/memory-extractor.ts` (appels annexes, 0–2 faits max après un tour éligible) — activée seulement si le maître `memoryAllowed`, le réglage compte `memoryAutoExtract`, la permission du Dot et la capacité serveur `MEMORY_EXTRACTION_ENABLED` sont vrais ; les suppositions/questions/salutations sont écartées et les secrets refusés fail-closed (`containsSecret`).
- **Trois réglages compte** dans le volet Mémoire : `memoryAllowed` (maître ; désactivé il bloque apprentissage, capture explicite et injection, sans jamais empêcher consultation/modification/suppression des souvenirs existants), `memoryAutoExtract` (apprentissage automatique seul ; « Retiens que… » reste possible si maître + Dot actifs), `memoryInjectionEnabled` (injection dans les conversations). `MEMORY_EXTRACTION_ENABLED` reste sous contrôle exclusif de l'administrateur serveur.
- **Limites** : 200 entrées, 500 caractères par fait appris (`MEMORY_LIMIT`, `MEMORY_MAX_CHARS`, `src/server/memory-capture.ts`) ; saisie manuelle jusqu'à 2 000 caractères.
- **Injection** : budget de 2 000 caractères dans le prompt (`MEMORY_BUDGET`, `src/server/agent-prompt.ts` ligne 6), uniquement si `memoryAllowed && memoryInjectionEnabled && dot.memoryAllowed`.
- **Référence** : `src/server/memory-capture.ts`, `src/server/memory-extractor.ts`, routes `/api/memories`, UI `MemoryProvenance.tsx`, `MemorySettingsPanel.tsx` et module **Mémoire**.

## Mémoire de projet (Espace ou Dot)

Une **mémoire de projet** est un ensemble de faits durables rattachés à un **Espace** ou à un **Dot** précis, stocké séparément de la mémoire du compte (tables `project_memories` et `project_memory_settings`, aucune fusion, aucun transfert automatique). Chaque scope démarre **désactivé** (`enabled`, `autoExtract`, `injectEnabled` à `false`).

- **Permissions serveur** : la mémoire d'un Espace n'est utilisable que par un Dot qui y a accès (`dot_spaces`) et dont `projectMemoryAllowed` est vrai, et **uniquement lorsque cet Espace est explicitement actif** dans la conversation (page liée). Hors Espace actif, aucune mémoire d'Espace n'est injectée ni extraite — jamais de sélection automatique via `dot.spaceIds`. La mémoire propre au Dot reste indépendante.
- **Capture explicite** : « Retiens que… » alimente **exclusivement** la mémoire du compte. La mémoire de projet s'écrit via l'outil dédié `project_memory_note` (scope `space` ou `dot`), qui vérifie côté serveur le compte, l'accès au scope, la permission du Dot, l'activation du scope et que **le message réellement rédigé par l'utilisateur** demande explicitement de mémoriser (les déclencheurs présents dans un fichier joint ou un titre de page injecté sont ignorés ; les préfixes de ces blocs sont centralisés dans `src/shared/message-injection.ts`). Sinon l'outil refuse l'écriture (`fail-closed`).
- **Extraction automatique** : totalement indépendante de l'extraction du compte (conditions, stockage et logs `[memory-project]` propres). Les deux peuvent s'exécuter sur le même tour si leurs conditions respectives sont réunies ; un tour de capture explicite (« Retiens que… ») ne déclenche pas l'extraction projet. Seule la capacité serveur `MEMORY_EXTRACTION_ENABLED` coupe l'extraction des deux.
- **Injection simultanée** : le compte garde son bloc `CONTEXT — Preferences` dans le prompt système ; les mémoires de projet sont ajoutées dans `[TURN CONTEXT]` en blocs séparés `PROJECT MEMORY — Espace <nom>` / `PROJECT MEMORY — Dot <nom>`, données non fiables, budget 2 000 caractères par bloc (`PROJECT_MEMORY_BUDGET`).
- **Limites et gestion** : mêmes bornes que le compte (200 faits par scope, 500 caractères appris, secrets refusés, empreinte normalisée et déduplication par scope). Consultation, modification et suppression restent possibles même scope désactivé ; l'ajout manuel est refusé (`403`) si le scope est désactivé. Routes `/api/spaces/:spaceId/memory*`, `/api/dots/:dotId/memory*` et `/api/project-memories/:id` ; UI `ProjectMemoryPanel.tsx` / `MemoryModule.tsx` (sélecteur Compte / Projet — Espace / Projet — Dot).
- **Référence** : `src/server/project-memory.ts`, `src/server/project-memory-tools.ts`, `src/server/workspace-routes.ts`, `src/client/ProjectMemoryPanel.tsx`, `src/client/MemoryModule.tsx`.

## Cerveau de session

Le **cerveau de session** est un bloc de notes durable **propre à une conversation**, maintenu par l'agent (`session_brain_note`, `session_brain_read`, `session_brain_write`).

- **Stockage** : fichiers Brotli `notes.md.br` sous `data/session-brains` (`SESSION_BRAIN_DIR`), `src/server/session-brain.ts` ligne 100 ; cache RAM 1 GiB, disque 5 GiB, corbeille 5 jours.
- **Injection** : 2 048 octets par défaut (`DEFAULT_PROMPT_BYTES`, ligne 24).
- **Référence** : `src/server/session-brain.ts`, `src/server/session-brain-tools.ts`, `src/server/session-brain-summarizer.ts`.

À ne pas confondre avec le **cerveau Operator**, réservé au développement et jamais injecté dans les Dots publics (`src/server/operator-brain.ts`).

## Corpus documentaire (RAG)

Le **corpus documentaire** est un service externe interrogé avant le tour (`POST /rag/search`) ; NevaDots injecte jusqu'à 5 extraits (5 sur relance courte, 3 600 caractères max) comme connaissance de référence dans le **contexte du tour** (`[TURN CONTEXT]`), sous l'en-tête `REFERENCE DATA` et avec la date de chaque fait entre parenthèses. En cas de dépassement du délai, un second essai unique est tenté avant de continuer sans corpus. Les règles d'usage du corpus (ne pas citer la source, version exacte, plus récent d'abord, ne pas inventer de chiffre) vivent dans le prompt système stable (`CORPUS_RULES`). Seul le signal `quality` (BM25 au-dessus du seuil) déclenche l'injection ; `covered: true, quality: false` est du bruit et n'est pas injecté ; `bm25Top` est journalisé et affiché dans le pied de réponse (`Corpus · N extraits`) quand des extraits ont été injectés. Avec outils, `search_corpus` permet au modèle de relancer le corpus (2 fois/tour) ; sans outils, une relance courte non couverte est réécrite par le modèle annexe.

- **Activation** : `documentsEnabled` par Dot (+ `RAG_URL` défini), désactivé par défaut.
- **Recherche** : question courante d'abord ; repli uniquement pour une question courte/anaphorique quand la question n'est pas couverte (`!quality && !covered`, jamais sur `covered: true, quality: false`), avec au plus les 2 messages utilisateur précédents et les notes de session (`ragQueriesForTurn`, `src/server/thread-context.ts`, budget 1 200 caractères dont 400 pour les notes) ; cache court 30 s clé question + `limit` ; 6 extraits demandés, 3 gardés (`selectHits`, plus récent d'abord selon `recencyMatch`/mot de fraîcheur). La fraîcheur affichée au modèle vient de `corpusUpdatedAt`/`indexedAt` exposés par le service (jamais de `corpusVersion` comme date).
- **Continuité** : les faits du tour précédent restent en RAM par fil (`src/server/corpus-memory.ts`, 6 max, 200 fils, TTL 30 min) et sont fusionnés sur une relance courte (5 faits max dans les 3600 caractères).
- **Outils et réécriture** : `search_corpus` (modèle avec outils, conditionné à `documentsEnabled` + `RAG_URL`, 2 appels/tour, sortie faits sans provenance) ; pour les modèles sans outils, réécriture de la requête par les appels annexes (`src/server/corpus-rewrite.ts`, timeout `max(RAG_TIMEOUT_MS, 3000)`, fail-open, logs sans texte).
- **Préchauffage** : quand des questions de suivi sont générées pour un Dot avec corpus, elles sont préchargées en RAM (`src/server/rag-prefetch.ts`, `quiet: true`) puis consommées une seule fois au clic (`prefetch hit`) sans nouvel appel `/rag/search`.
- **Référence** : `src/server/rag.ts`, `src/server/rag-prefetch.ts`, `src/server/corpus-tool.ts`, `src/server/corpus-memory.ts`, `src/server/corpus-rewrite.ts`, `src/server/thread-context.ts`, `src/server/agent-prompt.ts`.

## Questions de suivi

Les **questions de suivi** sont jusqu'à 3 suggestions courtes affichées sous la dernière réponse texte, générées après la fin du tour (`src/server/follow-ups.ts`, `dot-agent.ts`) par la chaîne des **appels annexes**. Elles sont conservées par compte et par fil dans `thread_followups` (une ligne par fil : `afterMessageId`, `suggestions` JSON) et lues via `GET /api/conversations/:id/followups?after=<id>` qui renvoie `{ suggestions, enabled }`.

- **Interrupteur global** : `FOLLOWUPS_ENABLED` (défaut activé ; `0`/`false`/`off` coupe génération et affichage, `enabled: false`).
- **Garde-fous** : suggestions filtrées (8–160 car., 3 max, ni URL/code/commande/chemin), génération fail-open (sortie tronquée/vide → aucune suggestion), aucun texte dans les logs `[followups]` (compteur seulement), tour < 200 caractères ou annulé/coût/tours → pas de génération.
- **Client** : un appel immédiat au chargement, puis polling 1,5 s × 14 max après un tour ; clic = envoi du texte exact par le chemin normal (`runPrompt`).
- **Référence** : `src/server/follow-ups.ts`, `src/client/useFollowUps.ts`, `src/client/FollowUps.tsx` ; détail dans [12 — Chat et composer](12-chat-composer.md#questions-de-suivi).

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
- **Bornes** : plafonds optionnels par conteneur, `COMPUTER_CPUS` (défaut compose : 2) et `COMPUTER_MEMORY_BYTES` (défaut compose : 2 GiB) — `compose.computers.yml` lignes 48-49.

Ne pas confondre le **workspace** du computer (sandbox du conteneur) avec les **pièces jointes** du chat (fichiers de `data/attachments`).

## Provider / Modèle

Un **provider** est un endpoint compatible OpenAI (`/chat/completions`) : OpenCode, une passerelle LiteLLM locale, OpenRouter, DeepSeek, etc. Un **modèle** est un identifiant sélectionnable chez ce provider.

- **Stockage des clés** : chiffrées `enc2` dans `app_config` sous `provider:<id>` (`src/server/providers.ts` lignes 225-285), ou lues dans l'environnement.
- **Résolution par tour** : `dot.provider` → provider explicite, sinon provider par défaut du serveur ; `dot.model` → modèle, sinon défaut (`dot-agent.ts` lignes 331-354).
- **Référence** : `src/server/providers.ts` (`PROVIDER_DEFS`), `src/shared/models.ts`.

## Budget de contexte

Le **budget de contexte** est la fenêtre allouée à un Dot, en tokens : 32 768, 65 536 ou 131 072. `null` signifie « Max » : 256 000 tokens, ou `OPENAI_CONTEXT_WINDOW` si cette variable est définie (elle borne aussi les budgets explicites).

- **Stockage** : colonne `dots.contextBudget`, `src/server/workspace.ts` ligne 92.
- **Référence** : route `PUT /api/dots/:id/context-budget` (`workspace-routes.ts` lignes 583-600), utilisation dans `dot-agent.ts` via `compactionWindow(dot.contextBudget, config.contextWindow)` : budget du Dot (256K s'il est nul), toujours borné par `OPENAI_CONTEXT_WINDOW` quand il est défini.

## Compaction

La **compaction** remplace le milieu d'un transcript trop long par un résumé, en gardant le début (contexte système) et la fin (échanges récents). Elle tourne une fois par tour, avant l'appel modèle.

- **Seuils** : déclenchement à 50 % de la fenêtre utilisable, queue conservée à 20 %, plancher de 2 000 tokens (`TRIGGER_FRAC`, `KEEP_TAIL_FRAC`, `MIN_COMPACT_TRIGGER_TOKENS`, `src/server/context-compaction.ts` lignes 46-52).
- **Réserve** : prompt système + schémas d'outils estimés, soustraits une seule fois (`estimateReserveTokens`, `compactionBudgets`).
- **Stratégies** : `native` (défaut) ou `magic-compact` (messages utilisateur intacts, résumé par tour assistant), `src/server/magic-compaction.ts`.
- **Sans perte, réutilisée** : tout le milieu est lu, par morceaux de 64 000 caractères au plus (`SUMMARY_CHUNK_CHARS`). Un résumé déjà fait pour le même début de conversation est rendu à l'identique sans nouvel appel modèle, puis seulement prolongé avec les nouveaux messages ; en `magic-compact`, un tour déjà résumé ne repart jamais au modèle. Le préfixe de la requête reste ainsi stable pour le cache du fournisseur.
- **Modèle** : les résumés passent par le modèle des [appels annexes](#appels-annexes) ; leur coût est compté dans l'usage.
- **Stockage** : colonne `dots.compactionStrategy` ; route `PUT /api/dots/:id/compaction-strategy`.

## Appels annexes

Les **appels annexes** sont les appels modèle qui ne répondent pas directement à l'utilisateur : résumé des notes de session, résumés de compaction (native et magic), génération des questions de suivi et extraction de mémoire.

- **Réglage** : par Dot (onglet Automatisation → « Appels annexes ») : réglage du serveur, désactivé, ou modèle dédié. Le choix du Dot passe devant les variables `AGENT_AUX_MODEL`, `AGENT_AUX_PROVIDER`, `AGENT_AUX_REASONING_EFFORT`. Sans réglage, c'est le modèle de la conversation. Les questions de suivi sont en plus coupées globalement par `FOLLOWUPS_ENABLED=0`.
- **Stockage** : colonne `dots.auxModel` (`null`, `'off'` ou `{ provider, model, reasoningEffort }`).
- **Repli** : un refus du modèle annexe relance l'appel une fois sur le modèle de la conversation ; l'usage est imputé au modèle réellement servi.
- **Robustesse** : une réponse vide ou tronquée (`finish_reason=length`) est rejetée pour les résumés de notes/compaction comme pour les questions de suivi ; l'usage API reste compté.
- **Référence** : `src/server/aux-model.ts`, `src/shared/aux-model.ts`, détail dans [11 — Dots et Espaces](11-dots-espaces.md#appels-annexes).

## Tâche planifiée

Une **tâche** est une instruction récurrente (intervalle ou cron + fuseau) exécutée par le `Runner` dans la conversation d'origine.

- **Stockage** : table `tasks` (`cron`, `timezone`, `nextRunAt`, `lease`, `failCount`, `lastStatus`), `src/server/store.ts`.
- **Référence** : `src/server/runner.ts` (tick chaque seconde, bail renouvelé chaque minute, timeout 10 min, 2 tâches en parallèle par défaut via `SCHEDULER_CONCURRENCY`), `src/server/cron.ts`.
- **Conversation occupée** : un tour planifié attend que la conversation soit libre (autre tâche, ou utilisateur en train d'écrire) au lieu d'échouer (`waitForIdleThread`, `src/server/headless.ts`).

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
- **Mémoire** = préférences du compte ; **mémoire de projet** = faits propres à un Espace actif ou à un Dot, séparés du compte ; **cerveau de session** = notes d'une conversation ; **cerveau Operator** = développement uniquement.
- **Budget de contexte** et **compaction** sont deux réglages distincts par Dot, stockés sur la ligne `dots`.
- Les **approbations HITL** couvrent les effets de bord MCP (1 h), les écritures sur les comptes externes et l'enregistrement de page.
- Le **prompt système** est stable ; ce qui change à chaque tour part dans le **contexte du tour**, traité comme une donnée.
- Les **appels annexes** (notes, compaction, questions de suivi, extraction de mémoire compte et projet) peuvent utiliser un modèle dédié, réglé par Dot ; `FOLLOWUPS_ENABLED=0` / `MEMORY_EXTRACTION_ENABLED=0` coupent séparément ces deux appels.
- Un clic sur une **question de suivi** envoie son texte comme un message utilisateur ; le corpus préchargé est réutilisé sans nouvel appel RAG quand la question correspond.
