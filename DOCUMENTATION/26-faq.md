# FAQ

Trente-deux questions fréquentes, réponses courtes et factuelles. Quand une réponse dépend de votre configuration, c'est dit. Quand le dépôt ne permet pas de répondre, c'est dit aussi. Les renvois pointent vers le document détaillé ou le fichier source.

## Matériel et performance

### 1. Est-ce que ça marche sans GPU ?

Oui. NevaDots est un orchestrateur : le modèle peut être un service cloud (OpenAI-compatible), une passerelle locale (LiteLLM) ou un serveur llama.cpp sur CPU. Sans GPU, un petit modèle GGUF peut tourner, lentement : le pré-remplissage d'un gros prompt système avec outils est le poste dominant, et la vitesse réelle dépend du matériel (non mesurée ici). C'est pour ça que NevaDots ne bascule pas un backend local vers un modèle de repli (`src/server/dot-agent.ts:1133-1141`).

### 2. Pourquoi le premier message est-il lent ?

Trois causes cumulables : le prompt système et les schémas d'outils sont volumineux (des milliers de tokens à pré-remplir), le provider n'a pas encore de cache de préfixe chaud, et un modèle local doit charger ses poids au premier appel. Les messages suivants réutilisent le préfixe et vont plus vite. Sur llama.cpp, un rechargement de GGUF donne un 503 « le modèle local charge encore » pendant une à deux minutes.

### 3. Cetas est plus rapide, pourquoi ?

Non vérifié : le dépôt ne contient aucune mesure de latence par provider. Ce qui est vérifiable, c'est que Cetas est une **passerelle à clé d'application** avec un modèle `auto` qui route vers un modèle payant (`src/server/providers.ts:111-124`) : la latence dépend du modèle réellement choisi par la passerelle, pas de NevaDots. Comparez à modèle égal avant de conclure.

### 4. Combien ça coûte ?

Le logiciel est gratuit (MIT). Le coût vient des modèles : un modèle local coûte 0, un modèle cloud coûte ce que facture son provider. NevaDots estime le coût par tour à partir d'une table de prix locale (`src/shared/pricing.ts`) et applique un plafond de **1 $ par tour** par défaut (`AGENT_MAX_TURN_COST_USD`) et une limite mensuelle optionnelle par compte. Les modèles absents de la table affichent `~` : coût réel inconnu, et ils échappent au plafond. Pour réduire la facture des longues conversations : la part relue en cache est plus élevée depuis le 2026-12-19 (préfixe stable), et les résumés (notes, compaction) ainsi que les questions de suivi peuvent passer par un modèle léger, réglable par Dot (« Appels annexes », voir [19](19-couts-observabilite.md), ou `AGENT_AUX_*`). Les questions de suivi ajoutent un appel annexe par tour éligible (~2–3 k tokens d'entrée, ≤ 600 de sortie) ; `FOLLOWUPS_ENABLED=0` le coupe.

### 5. Un VPS à 2 Go suffit-il ?

Pour le chat avec des modèles cloud : probablement, mais non mesuré ici. Le process Node, SQLite et le client tiennent dans peu de mémoire. En revanche, oubliez les modèles locaux (le GGUF ne rentre pas), les ordinateurs par Dot (2 GiB par conteneur par défaut) et Chromium. Prévoyez au moins 4 Go si vous voulez les outils computer, 8+ pour du confort.

## Données et vie privée

### 6. Mes données partent-elles quelque part ?

Les conversations, pages et mémoires restent dans votre fichier SQLite. Ce qui sort, selon votre configuration :

- **le prompt** part chez le provider du modèle choisi (c'est le principe d'un LLM distant) ;
- **les appels annexes** (résumé des notes, compaction, questions de suivi) envoient des extraits de conversation au modèle annexe configuré (`AGENT_AUX_*` ou réglage « Appels annexes » du Dot) — modèle de la conversation par défaut ;
- **les questions de suivi** envoient la dernière question, la réponse assistant et les notes de session au modèle annexe, sauf si `FOLLOWUPS_ENABLED=0` ;
- **les requêtes de recherche web** partent chez Parallel si `WEB_SEARCH_PROVIDER=parallel` (défaut) ;
- **les questions RAG** partent vers le service configuré dans `RAG_URL` ;
- **la télémétrie du SDK** (étapes de configuration, création de runtime) part vers le transport amont, sauf si vous la coupez (`COPILOTKIT_TELEMETRY_DISABLED=true`).

Aucun contenu de conversation ne transite par la télémétrie (`docs/Nevadots/TELEMETRY.md`).

### 7. Mes conversations sont-elles chiffrées ?

Non, pas au repos. Elles sont en clair dans le fichier SQLite (tables `runner_threads`, `runner_runs`, `pages`). Ce qui est chiffré, ce sont les **secrets** : clés de providers, tokens MCP, credentials de comptes externes, refresh tokens OAuth (AES-256-GCM, `src/server/secrets.ts`). La protection des conversations repose donc sur : permissions du fichier (`600`), disque chiffré si vous en avez un, et sauvegardes chiffrées. Ne laissez pas traîner une copie de `data/` sur un partage.

### 8. Que se passe-t-il si je perds `SECRETS_KEY` ?

Tous les secrets stockés deviennent illisibles : clés de providers, tokens MCP, credentials et refresh tokens des comptes externes. Si aucun token MCP legacy `enc1:` ne subsiste, le serveur démarre quand même et vous devez tout ressaisir ; sinon il refuse de démarrer tant que ces lignes ne sont pas neutralisées (voir [25 — Dépannage](25-depannage.md) §1.2). Aucune récupération possible. Sauvegardez la clé hors du serveur, séparément de la base. Détails : [21 — Sauvegarde](21-sauvegarde.md).

### 9. Comment sauvegarder ?

Base SQLite + `data/attachments` + `data/session-brains` + `.env`, ensemble et chiffrés. À chaud, jamais une simple copie du `.sqlite` seul (WAL incohérent) : arrêt propre, `sqlite3 .backup` ou `VACUUM INTO`. Procédure et script : [21 — Sauvegarde](21-sauvegarde.md).

### 10. Que devient une pièce jointe envoyée ?

Elle est uploadée immédiatement dans `data/attachments/<uuid>/` (`file` + `meta.json`), rattachée à votre compte (`attachment_users`), et son type réel est vérifié par magic bytes. Le texte est injecté dans le message, les images partent en parties multimodales, les PDF passent par les outils agent (`read_pdf`, `pdf_edit`, `pdf_ocr`). Un fichier jamais rattaché est purgé après 7 jours ; un fichier rattaché ne l'est jamais.

## Modèles

### 11. Puis-je utiliser un modèle local ?

Oui, de trois façons : llama.cpp en direct (`LLAMACPP_*`), le fork Olala (`OLALA_*`), ou via LiteLLM (`LITELLM_*`). Le nom du modèle est déclaratif côté llama.cpp : le serveur sert le GGUF branché quel que soit l'alias demandé (`src/server/providers.ts:126-138`). Vérifiez les alias réellement servis avec `curl http://127.0.0.1:8080/v1/models`.

### 12. Un modèle sans support des outils, ça donne quoi ?

Le Dot répond, mais sans outils : pas de recherche web, pas de lecture de page, pas de computer. LiteLLM peut l'annoncer via `/model/info` (`supports_function_calling: false`), auquel cas NevaDots restreint les outils (`src/server/model-capabilities.ts`). La sonde est fail-open : une erreur réseau laisse les outils disponibles, et le modèle échouera peut-être à les appeler.

### 13. Différence entre chat général et coding ?

C'est un interrupteur par Dot : `toolsEnabled`. Activé (défaut), le Dot expose les outils, les groupes paresseux et le prompt agentique. Désactivé, aucun outil n'est exposé, le prompt passe en `toolsAvailable: false` et le Dot répond comme un chat classique (`src/server/dot-agent.ts`). L'usage typique : un Dot « rédaction » sans outils, un Dot « code » avec computer et git.

### 14. Pourquoi mon modèle local renvoie 404 « modèle inconnu » ?

L'alias demandé n'est pas celui que sert le serveur. Alignez `LLAMACPP_MODELS` / `OLALA_MODELS` / `LITELLM_MODELS` sur la sortie de `GET /v1/models`. Cas classique : un modèle de repli cloud configuré sur un serveur llama.cpp, qui ne connaît que son GGUF.

### 15. Changer de modèle en cours de conversation, ça marche ?

Oui. Le sélecteur n'est jamais bloqué : la requête chat-completions est réécrite vers la cible courante du Dot, et un échec provider/réseau déclenche **un seul** rejeu de la même requête sur le nouveau modèle (`src/server/dot-agent.ts:1088-1126`). Le transcript reste idempotent : un identifiant de message = une bulle, la connexion réinitialise avant de rejouer. Un message optimiste sans réponse est retiré.

### 16. Le contexte est-il limité à 32K ?

Par Dot, le budget de contexte est réglable : 32K, 64K, 128K ou « Max » (`null` : 256K, ou `OPENAI_CONTEXT_WINDOW` si vous l'avez définie à la vraie fenêtre de votre modèle) — voir `src/client/ComposerMenu.tsx:104-108`. Les anciens paliers 8K/16K ont été retirés et migrés vers 32K (`src/server/workspace.ts:114-116`). Au-delà de 50 % de l'espace utilisable, la compaction archive le milieu de la conversation et le remplace par un résumé (`src/server/context-compaction.ts`). Un budget serré n'est pas un bug : c'est ce qui évite d'envoyer 100 000 tokens à chaque tour.

## Comptes et accès

### 17. Comment ajouter plusieurs utilisateurs ?

Un Admin crée les comptes dans Réglages → Comptes : nom, mot de passe (12+), rôle, providers/modèles autorisés, limite mensuelle, nombre max de Dots. Chaque compte a son monde étanche ; une ressource d'autrui répond 404. Détails : [18 — Comptes et OAuth](18-comptes-oauth.md).

### 18. Y a-t-il une inscription publique ?

Non. Seul le bootstrap du premier Admin est public, et il exige `ADMIN_MASTER_PASSWORD`. Ensuite, seules les routes Admin créent des comptes (`src/server/app.ts:657-712`). Aucune route « sign up ».

### 19. J'ai oublié mon mot de passe, que faire ?

Le formulaire `/reset` existe mais **aucune route ne génère le code** de réinitialisation : `createPasswordReset` n'est appelé que par les tests. En pratique, réinitialisez directement en base avec la procédure de `docs/Nevadots/ACCOUNTS.md` (service arrêté, base sauvegardée). Ce n'est pas un libre-service.

### 20. Puis-je appeler NevaDots depuis un script ?

Pas d'API à token dédiée : toutes les routes `/api/*` exigent le cookie de session (`nevadots-session`). Un script doit donc se connecter via `POST /api/auth/login` et conserver le cookie. Il n'existe pas de clé d'API documentée pour l'intégration tierce.

### 21. Ça marche sur mobile ?

L'app est une SPA responsive ; le dépôt contient une configuration TWA Android (`docs/Nevadots/ANDROID.md`, workflow `android.yml`). Le service worker/PWA n'est pas le cœur du produit : attendez-vous au comportement d'un site web, pas d'une app native.

## Fonctionnalités

### 22. Les ordinateurs par Dot sont-ils sûrs ?

Ils sont isolés dans un conteneur Docker non privilégié, bornés (2 cœurs, 2 GiB par défaut), sans accès au socket Docker. Le risque principal n'est pas le conteneur du Dot mais le **superviseur**, qui monte le socket Docker de l'hôte : sa compromission vaut root. `COMPUTER_RUNTIME=runsc` (gVisor) réduit la surface d'évasion du conteneur, pas celle du superviseur. Côté réseau, en déploiement hôte, installez le pare-feu `opendots-computers-firewall.service` : sans lui, un Dot joint votre LAN et l'hôte ; avec lui, seulement l'Internet public. Détails : `docs/Nevadots/COMPUTERS.md` et [20 — Sécurité](20-securite.md).

### 22 bis. Un Dot peut-il envoyer un message ou payer à ma place ?

Pas sans votre accord. Il peut **lire** un compte connecté (Slack, GitHub, Stripe…) directement, mais toute **écriture** (envoi, création, modification, suppression, paiement) passe depuis le 2026-12-19 par une carte de validation dans le fil, avec les arguments exacts. Une page ou un mail piégés ne peuvent donc pas déclencher seuls un envoi. Les actions MCP qui modifient quelque chose suivaient déjà ce chemin. Une tâche planifiée, sans navigateur, ne peut pas faire ces écritures.

### 23. Les skills, c'est quoi ?

Une bibliothèque locale de procédures (`data/skills`) que le Dot peut rechercher et charger à la demande : le serveur scanne les `SKILL.md` au démarrage pour reconstruire l'index en mémoire (pas de fichier d'index YAML à maintenir). Ce sont des **instructions**, pas du code exécuté : le contenu est traité comme une donnée non fiable. Un bundle peut être matérialisé dans l'ordinateur du Dot pour y déposer scripts et assets.

### 24. Le corpus RAG, comment ça marche ?

NevaDots fait une pré-recherche optionnelle vers un service de retrieval (`RAG_URL`) et injecte les extraits dans le contexte du tour (en tête du dernier message, traité comme une donnée). C'est activable **par Dot** (`documentsEnabled`, OFF par défaut). Seul `quality` (seuil BM25) déclenche l'injection : `covered: true` avec `quality: false` est du bruit ; sans `quality`, le code retombe sur `covered`. La question courante est cherchée d'abord ; si elle n'a pas de qualité, un repli ancré sur le sujet du fil et les notes de session est tenté (1 200 car., 400 réservés aux notes). Fail-open : service coupé ou question non couverte → le Dot répond avec sa connaissance propre. Quand des extraits sont injectés, le pied de réponse affiche un marqueur discret `Corpus · N extraits` (info-bulle version + BM25). Les questions de suivi d'un Dot avec corpus sont préchargées en RAM (`rag-prefetch.ts`) pour éviter un nouvel appel `/rag/search` au clic.

### 24 bis. D'où viennent les questions de suivi et comment les couper ?

Après une réponse texte, jusqu'à 3 questions cliquables sont générées en arrière-plan par la chaîne des appels annexes (`src/server/follow-ups.ts`, seuil de 200 caractères cumulés), stockées par compte et par fil (`thread_followups`), puis affichées sous la dernière réponse. Un clic envoie le texte exact comme un message utilisateur. `FOLLOWUPS_ENABLED=0` (ou `false`/`off`) coupe la génération et l'affichage ; le réglage « Appels annexes » du Dot choisit le modèle qui les produit. Les suggestions sont filtrées (pas d'URL, code, commande ni chemin) et jamais journalisées en clair (`[followups]` ne montre qu'un compteur).

### 25. La voix fonctionne sans clé ?

La **lecture** des réponses peut utiliser le moteur du navigateur, gratuit et sans clé. L'**appel vocal temps réel** exige `VOICE_API_KEY` et `VOICE_MODEL`, et HTTPS pour que le navigateur autorise le micro. Une clé configurée ne prouve pas un appel réussi : testez micro, lecture, interruption, raccroché.

### 26. Les tâches planifiées sont-elles fiables ?

Elles sont durables (SQLite) et reprennent après redémarrage ; depuis le 2026-12-19, deux tournent en parallèle (`SCHEDULER_CONCURRENCY`) et une tâche attend que sa conversation soit libre au lieu d'échouer. Ce n'est pas un cron d'entreprise pour autant : une tâche en retard de plus de 10 minutes s'exécute quand même (`lastStatus = 'late'`), un run interrompu n'est **jamais** rejoué, et un échec récurrent applique un backoff exponentiel plafonné à 24 h. Si le serveur est éteint, rien ne tourne.

### 27. Pourquoi Slack ne marche pas ?

Le module Slack amont (`@copilotkit/channels`) est **dormant** dans ce fork : les variables `SLACK_*` existent dans `.env.example` pour référence, mais le canal n'est pas câblé (`docs/Nevadots/SETUP.md`).

## Exploitation

### 28. Comment mettre à jour ?

`git checkout <tag>` → `npm ci` → les cinq vérifications (`check-format`, `lint`, `typecheck`, `test`, `build`) → `npm run build` → redémarrage. Les migrations s'appliquent au boot ; une migration en échec empêche le démarrage. Un `build` seul ne déploie rien : le serveur garde le code chargé au dernier restart. Détails : [22 — Mise à jour](22-mise-a-jour.md).

### 29. Où sont les logs, et que puis-je y trouver ?

Avec systemd : `journalctl -u <service>`. Les logs contiennent l'état de démarrage (dont `[followups] activé|désactivé`, `[model] appels annexes`, `[corpus]`), les origines rejetées, les quarantaines SQLite, les plafonds de tour atteints, les relances d'appels modèle (`[model] HTTP … — relance`), les compteurs `[followups] <Dot>: N suggestion(s)|aucune` et, tant qu'elle n'est pas coupée, la ligne `telemetry enabled` du SDK CopilotKit. Ils ne contiennent **pas** les tokens, mais peuvent contenir des URLs, des noms de comptes et des messages d'erreur provider. Ne les collez pas dans un ticket sans les relire.

### 30. Puis-je faire tourner plusieurs instances sur la même base ?

Non, ce n'est pas supporté. Le serveur suppose un seul process : les états OAuth en attente vivent en mémoire (`src/server/external-accounts.ts:562-608`), le runner recharge les conversations en mémoire au boot et le scheduler réclame les tâches depuis ce process. Deux instances sur le même fichier SQLite se marcheraient dessus de façon difficile à diagnostiquer. Pour de la haute disponibilité, il faudrait un autre design.

### 31. Faut-il Docker ?

Non. Node ≥ 24 + `npm ci` + `npm run build` + `npm start` suffit, et c'est la voie recommandée si vous voulez les outils PDF (les binaires ne sont pas dans l'image). Docker sert surtout aux ordinateurs par Dot (superviseur + conteneurs) et à un déploiement reproductible. Voir [23 — Déploiement systemd](23-deploiement-systemd.md) et [24 — Déploiement Docker](24-deploiement-docker.md).

## À retenir

- Sans GPU, oui — avec un modèle cloud, ou un petit modèle local lent. Le premier message est toujours le plus lent.
- Les conversations restent locales mais **en clair** ; seuls les secrets sont chiffrés. Perdre `SECRETS_KEY` = tout ressaisir.
- Pas d'inscription publique, pas d'API à token, pas de « mot de passe oublié » en libre-service : ce sont des choix du code, pas des bugs.
- Les coûts sont estimés par une table locale ; un modèle non tarifé affiche `~` et échappe aux plafonds.
- Un Dot n'écrit sur un compte connecté qu'après votre validation ; ses ordinateurs ne joignent que l'Internet public si le pare-feu est installé.
- Les fonctions lourdes (ordinateurs, modèles locaux, Chromium) sont ce qui coûte de la RAM ; le chat cloud tient sur une petite machine.
- Sauvegarde et mise à jour ont chacune un piège : la copie du `.sqlite` seul, et le `build` sans restart.
