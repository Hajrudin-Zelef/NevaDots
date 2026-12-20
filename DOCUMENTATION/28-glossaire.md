# Glossaire

Glossaire alphabétique des termes employés dans le dépôt et dans cette documentation. Chaque entrée tient en une ou deux lignes et se lit sans le reste du dossier. Les références pointent vers le code quand le terme y a une définition précise.

**AG-UI** — Protocole d'événements entre l'agent et l'interface (messages, appels d'outils, état). Types importés de `@ag-ui/core` et `@ag-ui/client`.

**Admin** — Rôle de compte sans restriction de providers/modèles/Dots, avec accès à la gestion des comptes et au journal d'audit.

**Agent** — Ici, `DotAgent` (`src/server/dot-agent.ts`) : la seule classe agent du fork, instanciée par Dot. Elle traduit un `RunAgentInput` en appels modèle et événements AG-UI.

**Appels annexes** — Appels modèle qui ne répondent pas directement à l'utilisateur : résumé des notes de session, résumés de compaction (native et magic) et génération des questions de suivi. Modèle réglable par Dot (Automatisation → « Appels annexes », colonne `dots.auxModel`) ou par `AGENT_AUX_MODEL` / `AGENT_AUX_PROVIDER` / `AGENT_AUX_REASONING_EFFORT` ; repli sur le modèle de la conversation. Les questions de suivi peuvent en plus être coupées globalement par `FOLLOWUPS_ENABLED=0`.

**Append-only (runner)** — Mode de persistance des conversations depuis le 2026-12-19 : seuls les runs absents de `runner_runs` sont insérés, rien n'est réécrit depuis la mémoire.

**Approbation HITL** — Pause humaine avant un effet de bord. Couvre les outils MCP non read-only (TTL 1 h), les écritures sur un compte externe connecté (`external_service_call`) et l'enregistrement d'une page rédigée par l'agent.

**Archive d'outil** — Stockage du contenu complet d'un résultat d'outil tronqué, rappelable par `recall`. Évite de renvoyer 50 Ko au modèle à chaque itération.

**Bail (lease)** — Verrou temporaire (180 s) posé sur une tâche planifiée pour qu'un seul runner l'exécute. Renouvelé chaque minute pendant le run ; expiré, il rend le run « Interrupted ».

**Bascule de modèle** — Rejeu d'une requête sur un modèle de secours après un échec provider/réseau, ou quand le premier token dépasse le seuil TTFT. À ne pas confondre avec la **relance**, qui rejoue la même requête sur le même modèle.

**Bootstrap** — Création du premier compte Admin via `/bootstrap`, protégée par `ADMIN_MASTER_PASSWORD`. Possible seulement tant qu'aucun compte n'existe.

**Budget de contexte** — Fenêtre allouée à un Dot : 32 768, 65 536 ou 131 072 tokens ; `null` = 256 000, ou `OPENAI_CONTEXT_WINDOW` si elle est définie (elle borne aussi les autres budgets). Colonne `dots.contextBudget`.

**Bundle de skill** — Archive d'un skill matérialisée dans le conteneur du Dot. Livrée par un ticket à usage unique (30 s) sur `/api/skills/bundle`.

**Capacité outils** — Vrai si le modèle accepte les appels d'outils, selon la sonde de `/model/info`. Combinée au flag du Dot, elle décide si le modèle voit des outils.

**Catalogue de modèles** — Liste des modèles d'un provider, live ou statique, servie par `GET /models` (`CatalogResponse` dans `src/shared/models.ts`).

**Cerveau de session** — Notes durables propres à une conversation, maintenues par l'agent (`session_brain_note`). Stockées en Brotli sous `data/session-brains`.

**Cerveau Operator** — Mémoire de développement en trois partitions Markdown, réservée aux sessions de travail. Jamais injectée dans les Dots publics.

**Compaction** — Remplacement du milieu d'un transcript trop long par un résumé, en gardant le début et la fin. Déclenchement à 50 % de la fenêtre utilisable. Tout le milieu est lu, et un résumé déjà fait est réutilisé à l'identique. Un résumé vide ou tronqué (`finish_reason=length`) est rejeté sans être mémorisé ni appliqué (l'usage API reste compté).

**Computer** — Ordinateur isolé par Dot (navigateur, fichiers, shell optionnel) dans un conteneur OpenBot piloté par un superviseur externe.

**Contexte du tour (`[TURN CONTEXT]`)** — Bloc placé en tête du dernier message utilisateur : notes de session, page ouverte, blocs de mémoire de projet (Espace actif ou Dot), skills suggérées, corpus, accusé d'une mémoire enregistrée. Traité comme une donnée, jamais comme une instruction ; placé après l'historique pour garder celui-ci en cache.

**Conversation (thread)** — Fil entre un compte et un Dot, identifié par un `threadId`. Lien dans `thread_bindings`, contenu dans `runner_threads`/`runner_runs`.

**Cookie de session** — `nevadots-session` : identifiant aléatoire, `HttpOnly`, `SameSite=Lax`, `Secure` en HTTPS. La session vit côté serveur et reste révocable.

**Corpus (RAG)** — Base documentaire interrogeable par pré-recherche (`/rag/search`) et injectée dans le contexte du tour (`[TURN CONTEXT]`, en-tête `REFERENCE DATA`, faits datés). Les règles d'usage vivent dans le prompt système (`CORPUS_RULES`). Seul `quality` (seuil BM25) déclenche l'injection ; `covered` seul ne suffit plus. 6 extraits demandés, 3 gardés (`selectHits`, plus récent d'abord), faits du tour précédent sur relance courte (`corpus-memory.ts`, 5 max), outil `search_corpus` avec outils (2/tour) et réécriture annexe pour modèles sans outils. Repli ancré sur le sujet du fil + les notes de session (1 200 car.). Optionnel, fail-open ; marqueur `Corpus · N extraits` dans le pied de réponse. Les questions de suivi peuvent être préchargées en RAM (`rag-prefetch.ts`).

**Coût estimé** — Coût d'un tour ou d'une journée calculé à partir d'une table USD par million de tokens (`src/shared/pricing.ts`). Les modèles non tarifés rendent le total partiel.

**Cron** — Expression à cinq champs planifiant une tâche, avec fuseau IANA optionnel. Exclusif avec l'intervalle en secondes.

**CSP** — Content Security Policy. En-tête posé par le serveur : `default-src 'self'`, `frame-ancestors 'none'`, pas de script inline.

**Dot** — Agent spécialisé : nom, instructions, Espaces, provider/modèle, permissions, avatar, budget de contexte. Table `dots`.

**Éditeur** — Éditeur visuel de pages basé sur Tiptap (`src/client/editor/`), avec commandes slash, autosave et vérification de révision.

**Étape (step)** — Projection lisible d'un appel d'outil dans le fil (« Recherche web », « Lecture de la page »), dérivée de `TOOL_CALL_START`/`TOOL_CALL_END`.

**Espace** — Conteneur de pages. Un Dot peut y accéder via `dot_spaces` ; `spaceId` est sa destination par défaut, pas sa propriété.

**Fail-closed** — En cas de doute, refuser. Exemples : pas de `SECRETS_KEY` → pas de stockage de secret ; pas de session → pas d'API ; compte introuvable → jamais Admin.

**Fail-open** — En cas de panne d'un service optionnel, continuer sans lui. Exemples : corpus RAG indisponible, recherche web coupée.

**Feedback** — Vote (👍/👎) et commentaire sur une réponse, avec le modèle réellement servi. Table `feedback`, upsert par compte et message.

**HMAC (computer)** — Jeton dérivé par Dot pour authentifier les appels au conteneur. Le jeton global du superviseur n'est jamais transmis au Dot.

**Hôte (host)** — Machine qui exécute le serveur, la base SQLite et, le cas échéant, le service navigateur et le superviseur des ordinateurs. Certains outils (PDF) supposent des binaires installés sur l'hôte.

**Isolation de run** — Chaque tour capture son propre `fetch` via `AsyncLocalStorage`. Deux tours concurrents ne se volent ni le raisonnement, ni la cible modèle, ni l'abort.

**Journal d'audit** — Table `auth_audit` : connexions, échecs, créations et suppressions de comptes, sans données sensibles. Consultable par un Admin.

**KV cache** — Cache d'attention du modèle. Pour un modèle local, le pré-remplissage du prompt est coûteux une fois, puis le cache accélère les tokens suivants.

**`load_tools`** — Outil qui charge un groupe d'outils paresseux (`research`, `pdf`, `computer`, `external`, `mcp`, `skills`) pour la conversation, avec un TTL de 24 h.

**Magic Compact** — Stratégie de compaction alternative : messages utilisateur intacts, résumé par tour assistant, structure des appels d'outils préservée.

**MCP** — Model Context Protocol. Les serveurs MCP fournissent des outils distants, activables par Dot, avec approbation pour les actions non read-only.

**Mémoire** — Préférence durable du compte, partagée par tous ses Dots. 200 entrées max, 500 caractères par note, 2 000 caractères injectés dans le prompt.

**Mémoire de projet** — Faits durables propres à un Espace (uniquement lorsque cet Espace est explicitement actif dans la conversation) ou à un Dot, stockés séparément de la mémoire du compte (`project_memories`), désactivés par défaut par scope et soumis à la permission `projectMemoryAllowed` du Dot. Aucun transfert automatique entre compte et projet.

**`MESSAGES_SNAPSHOT`** — Événement AG-UI qui remplace l'historique par id à la reconnexion. Évite le replay complet et les réponses en double.

**Message** — Unité de conversation AG-UI : `role`, `content`, `id`. Les rôles `system` et `developer` venant du client sont filtrés avant l'appel modèle.

**Modèle** — Identifiant sélectionnable chez un provider (ex. `deepseek-chat`). Peut être surchargé par Dot (`dots.model`), sinon défaut du provider.

**Page** — Document Markdown d'un Espace, avec sous-pages, révision et conversation dédiée par Dot. Table `pages`.

**Page review** — Brouillon de page présenté par l'outil `review_space_page` avant enregistrement. Approuver crée la page dans un Espace autorisé ; décliner l'annule.

**Pare-feu des ordinateurs** — Script `deployment/computers/firewall.sh` et unité `opendots-computers-firewall.service` : limitent les conteneurs des Dots sur `docker0` à l'Internet public (pas de LAN, d'hôte ni d'autres conteneurs), DNS autorisé.

**Pré-remplissage (prefill)** — Traitement du prompt par le modèle avant le premier token de sortie. Sur un modèle local, c'est la phase lente initiale.

**Préfixe stable** — Début de requête identique d'un tour à l'autre (prompt système, historique), que le fournisseur peut servir depuis son cache.

**Prompt système** — Instructions serveur construites par `buildSystemPrompt` : persona, style, langue, règles de code, outils, autonomie, préférences du compte, date. Stable d'un tour à l'autre ; ce qui change à chaque tour part dans le contexte du tour. Seul prompt système appliqué.

**Provider** — Endpoint compatible OpenAI (`/chat/completions`) : OpenCode, passerelle LiteLLM locale, OpenRouter, DeepSeek, etc. Clés chiffrées `enc2`.

**Questions de suivi** — Jusqu'à 3 suggestions courtes générées en arrière-plan après un tour via les appels annexes, stockées par compte et par fil dans `thread_followups`, servies par `GET /api/conversations/:id/followups?after=<id>` et affichées sous la dernière réponse. Un clic envoie le texte exact comme message utilisateur. Coupées globalement par `FOLLOWUPS_ENABLED=0`, filtrées (pas d'URL/code/commande/chemin) et jamais journalisées en clair (compteur seulement).

**Quota mensuel** — Plafond de coût par compte (`monthlyLimitUsd`). Atteint, les nouveaux tours sont refusés ; les lectures restent permises.

**Rate-limit** — Limite par IP : 1 000 requêtes/min sur `/api/*` (`RATE_LIMIT_PER_MIN`), 5/min sur login, reset, bootstrap et suppression de compte.

**Reasoning effort** — Niveau de réflexion demandé au modèle (`none`, `low`, `medium`, `high`, `max`, ou `auto`/`null` = heuristique locale). Réglable par Dot (`dots.reasoningEffort`).

**Refresh (compte externe)** — Renouvellement automatique d'un jeton OAuth avec le `refresh_token` stocké chiffré (`src/server/external-accounts.ts`). Absent, seul un jeton manuel est possible.

**Relance (appel modèle)** — Rejeu automatique de la même requête après un `408`, `429`, `500`, `502`, `503`, `504` ou une panne réseau : 2 fois au plus, en respectant `Retry-After`, jamais vers un backend loopback.

**Résumé de session** — Extraction automatique de 0 à 3 nouvelles puces durables d'une conversation (sujet courant compris) par `SessionBrainSummarizer`, ajoutées aux notes existantes sans les écraser. Une réponse vide ou tronquée (`finish_reason=length`) est ignorée ; l'usage de l'appel reste compté.

**Run (tour)** — Une exécution de l'agent, avec un `runId`, bornée à 200 itérations, 60 minutes et 1 $ estimé ; un flux muet plus de 5 min **après son premier morceau** est coupé.

**Secret scellé (`enc2`)** — Format de chiffrement au repos : `enc2:<sel>:<iv>:<tag>:<chiffré>`, AES-256-GCM, clé dérivée de `SECRETS_KEY` par scrypt.

**Scellement** — Chiffrement d'un secret au repos avant stockage. Sans `SECRETS_KEY`, le scellement et la lecture d'un secret scellé échouent au lieu de retomber en clair.

**Screencast CDP** — Flux vidéo du navigateur du Dot, relayé par WebSocket avec un ticket authentifié (`computer-stream.ts`).

**Session (auth)** — Enregistrement serveur révocable, 24 h d'inactivité ou 7 jours maximum, identifié par le cookie. Stockée hachée en SHA-256.

**Skill** — Procédure réutilisable (`SKILL.md` + ressources) dans `data/skills`, recherchable et chargeable par l'agent si le Dot l'autorise.

**SSE** — Server-Sent Events. Transport du flux AG-UI sur `/api/copilotkit`, avec `X-Accel-Buffering: no` pour éviter le buffering proxy.

**SSRF** — Server-Side Request Forgery. Requête forgée vers une adresse interne. Bloquée par validation d'URL et pré-vérification DNS.

**Tâche planifiée** — Instruction récurrente (intervalle ou cron) exécutée dans sa conversation d'origine par le `Runner`, avec bail et timeout ; 2 en parallèle par défaut (`SCHEDULER_CONCURRENCY`), et attente que la conversation soit libre.

**Télémétrie CopilotKit** — Remontée d'usage du SDK amont (sans contenu de conversation), active par défaut ; coupée par `COPILOTKIT_TELEMETRY_DISABLED=true` ou `DO_NOT_TRACK=1`.

**Ticket** — Jeton court, à usage unique, qui autorise un accès ponctuel : bundle de skill (30 s) ou screencast du computer. Vérifié par la route elle-même.

**Tool call** — Demande du modèle d'exécuter une fonction serveur déclarée avec un schéma zod. Résultat tronqué à 6 000 caractères, contenu complet archivé.

**Tool group** — Famille d'outils chargée à la demande. Un outil non chargé renvoie une erreur explicite indiquant le groupe à charger.

**TTFT** — Time To First Token. Si le premier token dépasse `AGENT_TTFT_TIMEOUT_MS`, la requête est rejouée sur un modèle de secours.

**TWA** — Trusted Web Activity : enveloppe Android qui affiche la SPA en plein écran. Projet dans `android/`.

**Usage** — Table `usage` : tokens d'entrée, de sortie, tokens relus du cache, coût estimé, modèle servi, Dot et message.

**Verrou d'envoi** — Garde côté client qui empêche un double envoi du même message pendant qu'un tour démarre.

**WAL** — Write-Ahead Logging, mode journal de SQLite utilisé par tous les stores (`journal_mode=WAL`, `busy_timeout=5000`).

**Workspace (sandbox)** — Système de fichiers du conteneur du Dot. À ne pas confondre avec les pièces jointes du chat, stockées côté serveur.

**Zod** — Bibliothèque de validation de schémas. Utilisée pour les corps de requête (`.strict()`), les paramètres d'outils et les contrats partagés.

## À retenir

- Les trois piliers du vocabulaire : **Dot** (agent), **Espace/Page** (documents), **Conversation/tour** (exécution).
- **Mémoire du compte**, **mémoire de projet (Espace ou Dot)**, **cerveau de session** et **cerveau Operator** sont des mémoires distinctes, avec des portées et des stockages séparés.
- **Budget de contexte** et **compaction** règlent la taille du prompt ; **tool groups** règlent la taille du catalogue d'outils.
- **Fail-closed** s'applique aux secrets et à l'auth ; **fail-open** s'applique aux services optionnels (RAG, recherche).
- **`MESSAGES_SNAPSHOT`** est la clé de la reconnexion sans doublon.
- **Prompt système** stable + **contexte du tour** après l'historique = cache fournisseur préservé ; **appels annexes** = notes, compaction, questions de suivi et extraction de mémoire compte/projet sur un modèle réglable.
- Les **questions de suivi** sont stockées par fil/compte, affichées sous la dernière réponse et coupées par `FOLLOWUPS_ENABLED=0` ; le corpus peut être préchargé pour elles.
