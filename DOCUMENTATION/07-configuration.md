# Référence de configuration

Toutes les variables de `.env.example` — lues par le code ou explicitement inertes — groupées par domaine, avec leur défaut réel et leur effet quand elles manquent. La source de vérité est `.env.example` ; chaque défaut indiqué ici a été vérifié dans le code.

Aucune valeur réelle n'apparaît : les secrets sont notés `<...>`.

---

## Comment la configuration est lue

Trois couches, dans cet ordre de priorité :

1. **Base SQLite** — les clés de providers et les listes de modèles saisies dans **Réglages → API et Modèles** sont stockées chiffrées et **écrasent** les valeurs d'environnement (`src/server/providers.ts:220-261`). Elles prennent effet sans redémarrage.
2. **Environnement du processus** — chargé par `--env-file-if-exists=.env` (`package.json:14`), puis lu par `process.env`.
3. **Défauts du code** — appliqués quand ni la base ni l'environnement ne fournissent de valeur.

Conséquence : **toute variable autre qu'une clé de provider exige un redémarrage**. Le serveur ne relit pas `.env` à chaud.

Le chargement du fichier est optionnel (`--env-file-if-exists`) : sans `.env`, le serveur démarre puis échoue sur `ADMIN_MASTER_PASSWORD` (`auth-store.ts:84-90`).

---

## Serveur et réseau

| Variable                     | Défaut                 | Rôle / effet si absente                                                                                                                                                                                                                                                                                                                                                                                        |
| ---------------------------- | ---------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `HOST`                       | `127.0.0.1`            | Interface d'écoute (`index.ts:23`). Laisser en loopback et mettre un proxy devant.                                                                                                                                                                                                                                                                                                                             |
| `PORT`                       | `4310`                 | Port HTTP (`index.ts:24`).                                                                                                                                                                                                                                                                                                                                                                                     |
| `DATABASE_PATH`              | `data/opendots.sqlite` | Fichier SQLite unique : conversations, pages, comptes, réglages, usage (`index.ts:34`). Relatif au dossier de travail.                                                                                                                                                                                                                                                                                         |
| `ATTACHMENTS_DIR`            | `data/attachments`     | Pièces jointes et fichiers générés (`attachment-routes.ts:10-11`). À pointer vers un volume en production.                                                                                                                                                                                                                                                                                                     |
| `SESSION_BRAIN_DIR`          | `data/session-brains`  | Notes par conversation (`session-brain.ts:100`).                                                                                                                                                                                                                                                                                                                                                               |
| `SESSION_BRAIN_RAM_BYTES`    | `1073741824` (1 GiB)   | Plafond du cache chaud (`session-brain.ts:20`).                                                                                                                                                                                                                                                                                                                                                                |
| `SESSION_BRAIN_DISK_BYTES`   | `5368709120` (5 GiB)   | Plafond du cache froid (`session-brain.ts:21`).                                                                                                                                                                                                                                                                                                                                                                |
| `SESSION_BRAIN_RETENTION_MS` | `432000000` (5 j)      | Durée de rétention en corbeille (`session-brain.ts:22`).                                                                                                                                                                                                                                                                                                                                                       |
| `SESSION_BRAIN_MAX_BYTES`    | `32768`                | Taille max des notes utiles par session (`session-brain.ts:23`).                                                                                                                                                                                                                                                                                                                                               |
| `SESSION_BRAIN_PROMPT_BYTES` | `2048`                 | Part injectée dans le prompt (`session-brain.ts:24`).                                                                                                                                                                                                                                                                                                                                                          |
| `APP_ORIGIN`                 | vide                   | Origines navigateur autorisées, séparées par virgules, scheme+host+port exacts, sans slash final (`app-origin.ts:1-13`). Vide hors dev ⇒ l'origine de la requête fait foi. **Obligatoire derrière un proxy.**                                                                                                                                                                                                  |
| `TRUST_PROXY`                | `false`                | `true` ⇒ la clé de rate-limit lit `X-Forwarded-For` (`app.ts:198-212`), en prenant l'entrée la plus à **droite** (celle ajoutée par votre proxy, `$proxy_add_x_forwarded_for` chez nginx) : depuis le 2026-12-19, un client ne peut plus contourner l'anti-brute-force de `/api/auth/login` en changeant l'en-tête. À n'activer **que** derrière un proxy de confiance, qui doit être le seul à joindre l'app. |
| `RATE_LIMIT_PER_MIN`         | `1000`                 | Limite par IP sur `/api/*` ; `0` désactive (`app.ts:223-227`). Un bucket séparé limite login/reset/bootstrap à 5/min (`app.ts:232`).                                                                                                                                                                                                                                                                           |
| `OWNER_ID`                   | `opendots-owner`       | Vestige mono-utilisateur : **aucune occurrence dans `src/`**, inerte. Conservé dans `.env.example` pour compatibilité.                                                                                                                                                                                                                                                                                         |

---

## Sécurité

| Variable                | Défaut | Rôle / effet si absente                                                                                                                                                                                                                                                                      |
| ----------------------- | ------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `SECRETS_KEY`           | vide   | **Seule** clé de scellement des secrets au repos (AES-256-GCM, scrypt, sel par valeur). Absente ⇒ stocker une clé de provider, un token MCP ou un credential est **refusé** (jamais de repli en clair) et un avertissement s'affiche au boot (`index.ts:65-75`, `secrets.ts:43-50,125-133`). |
| `OWNER_TOKEN`           | vide   | **Plus une authentification.** Sert uniquement de secours en lecture pour déchiffrer des secrets scellés avant `SECRETS_KEY` (`secrets.ts:135-144`). Sur une installation neuve : inutile.                                                                                                   |
| `ADMIN_MASTER_PASSWORD` | —      | **Obligatoire.** Sans elle, le serveur refuse de démarrer. Sert au bootstrap du premier compte Admin et à la création/suppression de comptes (`auth-store.ts:84-90`, `index.ts:36`).                                                                                                         |

### `SECRETS_KEY` vs `OWNER_TOKEN` vs `ADMIN_MASTER_PASSWORD`

Ces trois variables sont souvent confondues ; elles n'ont aucun rôle commun.

- `SECRETS_KEY` **chiffre** des données au repos. Elle ne quitte jamais le serveur, n'est jamais stockée en base, et sa rotation rend les secrets existants illisibles. C'est une clé cryptographique, pas un mot de passe.
- `OWNER_TOKEN` était un jeton d'API. Depuis le passage aux comptes (session nom + mot de passe), il n'authentifie plus rien : le code ne l'accepte qu'en déchiffrement legacy. Le garder ne protège rien ; le supprimer ne casse rien sur une installation neuve.
- `ADMIN_MASTER_PASSWORD` est un **mot de passe d'administration**. Il est comparé en temps constant au moment du bootstrap (`app.ts:590-603`) et lors des opérations de gestion de comptes. Il n'est jamais stocké : conservez-le hors de la machine.

### `REQUIRE_OWNER_TOKEN` n'existe plus

`REQUIRE_OWNER_TOKEN` a été retiré de `docs/Nevadots/SETUP.md` (2026-12-19). Cette variable n'est plus lue par le code (recherche `REQUIRE_OWNER_TOKEN` : aucune occurrence dans `src/`). L'authentification est assurée par la session, et le fail-closed par `ADMIN_MASTER_PASSWORD`.

---

## Budgets d'exécution de l'agent

Un tour s'arrête naturellement quand le modèle rend une réponse finale. Les variables suivantes sont des **plafonds de sécurité**, pas des cibles.

| Variable                       | Défaut             | Rôle / effet si absente                                                                                                                                                                                                                                                                                                                                                                                                           |
| ------------------------------ | ------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `AGENT_MAX_ITERATIONS`         | `200`              | Nombre max d'allers-retours modèle/outil par message (`dot-agent.ts:132`).                                                                                                                                                                                                                                                                                                                                                        |
| `AGENT_TURN_TIMEOUT_MS`        | `3600000` (60 min) | Plafond horloge d'un tour (`dot-agent.ts:122`).                                                                                                                                                                                                                                                                                                                                                                                   |
| `AGENT_MAX_TURN_COST_USD`      | `1`                | Plafond de coût estimé d'un tour (`dot-agent.ts:134`). Atteint après ~50-80 tours d'outils sur un contexte 32-64K ; montez-le pour du travail agentique long.                                                                                                                                                                                                                                                                     |
| `RESEARCH_TIMEOUT_MS`          | `600000` (10 min)  | Plafond d'un run de tâche planifiée (`runner.ts:6`).                                                                                                                                                                                                                                                                                                                                                                              |
| `AGENT_STREAM_IDLE_TIMEOUT_MS` | `300000` (5 min)   | Coupe un flux modèle resté muet aussi longtemps **après** son premier morceau ; le tour s'arrête avec « Le modèle n'envoie plus rien depuis … s : flux coupé. Dis « continue » pour reprendre. » `0` désactive. Le premier morceau n'est pas concerné (c'est le rôle du TTFT et de la limite de tour) (`ttft.ts`, `withIdleTimeout`).                                                                                             |
| `SCHEDULER_CONCURRENCY`        | `2`                | Tâches planifiées exécutées en parallèle (`index.ts:196`, `runner.ts`). Une tâche longue ne bloque plus les autres.                                                                                                                                                                                                                                                                                                               |
| `AGENT_TTFT_TIMEOUT_MS`        | désactivé          | Si défini et si `AGENT_FALLBACK_MODEL` existe : bascule vers le modèle de repli quand le premier token tarde (`index.ts:160-166`).                                                                                                                                                                                                                                                                                                |
| `AGENT_FALLBACK_MODEL`         | vide               | Modèle de repli. Doit exister chez le provider ciblé.                                                                                                                                                                                                                                                                                                                                                                             |
| `AGENT_FALLBACK_PROVIDER`      | provider courant   | Provider du modèle de repli.                                                                                                                                                                                                                                                                                                                                                                                                      |
| `AGENT_AUX_MODEL`              | modèle du tour     | Modèle des appels annexes : résumé des notes de session, résumés de compaction, questions de suivi et extraction de mémoire (`aux-model.ts`). Refusé → une relance sur le modèle du tour. Le réglage « Appels annexes » d'un Dot (Automatisation) passe devant ces trois variables ; voir [11 — Dots et Espaces](11-dots-espaces.md#appels-annexes). Au démarrage, une ligne `[model] appels annexes : …` confirme le réglage lu. |
| `AGENT_AUX_PROVIDER`           | provider du tour   | Provider du modèle annexe (id). Inconnu → provider du tour.                                                                                                                                                                                                                                                                                                                                                                       |
| `AGENT_AUX_REASONING_EFFORT`   | non envoyé         | `none`, `minimal`, `low`, `medium` ou `high`, envoyé en `reasoning_effort` sur les appels annexes seulement. Valeur inconnue ignorée (avertissement au démarrage).                                                                                                                                                                                                                                                                |

Sans variable à régler : un appel modèle qui reçoit `408`, `429`, `500`, `502`, `503` ou `504`, ou qui échoue sur le réseau, est relancé **jusqu'à 2 fois** (attente `Retry-After` si le provider la donne, sinon 1 s puis 2 s). Si le provider demande d'attendre plus de 30 s (quota épuisé), l'erreur est rendue tout de suite. Pas de relance vers un backend loopback, ni quand le Dot a changé de modèle pendant le tour (la bascule prend le relais). Le journal affiche `[model] HTTP <statut> — relance n/2 dans <délai> ms`.

> **Données envoyées par les appels annexes.** Un modèle annexe reçoit des extraits des conversations, sorties d'outils, questions de suivi et faits extraits pour la mémoire. Ne le pointez pas vers un fournisseur que vous n'utiliseriez pas pour les conversations elles-mêmes, surtout pour un Dot qui manipule des secrets ou des données clients.

### Mémoire partagée du compte

| Variable                    | Défaut       | Rôle / effet si absente                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| --------------------------- | ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `MEMORY_EXTRACTION_ENABLED` | `1` (activé) | **Interrupteur global administrateur** : `0`, `false` ou `off` rend l'extraction automatique indisponible pour tous les comptes (aucun extracteur créé, `GET /api/state` renvoie `memoryExtractionAvailable: false`, l'UI l'affiche comme indisponible côté serveur). Les comptes disposent en plus de trois réglages indépendants dans le volet **Mémoire** : `memoryAllowed` (maître), `memoryAutoExtract` (extraction) et `memoryInjectionEnabled` (injection). Chaque fait stocke sa provenance (`threadId`, `messageId`, date, type : saisie manuelle, déclaration utilisateur ou extraction de tour) ; secrets, suppositions et doublons normalisés sont refusés/dédupliqués en SQL. Aucun contenu de mémoire n'est journalisé (`[memory]` ne donne qu'un compteur). La **mémoire de projet** (Espace ou Dot) utilise les mêmes règles de provenance/secrets/déduplication dans un stockage séparé (`project_memories`, `project_memory_settings`), désactivée par défaut pour chaque scope ; la mémoire d'un Espace n'est injectée ou apprise que lorsque cet Espace est explicitement actif, et via la permission distincte `projectMemoryAllowed` du Dot. `MEMORY_EXTRACTION_ENABLED` coupe l'extraction automatique des deux mémoires ; les logs projet sont `[memory-project]` (compteurs sans contenu). |

### Questions de suivi

| Variable            | Défaut       | Rôle / effet si absente                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| ------------------- | ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `FOLLOWUPS_ENABLED` | `1` (activé) | Génération asynchrone de jusqu'à 3 questions de suivi après chaque réponse texte. `0`, `false` ou `off` coupe la génération (aucun appel modèle supplémentaire) et `GET /api/conversations/:id/followups` répond `{ suggestions: [], enabled: false }`. Au démarrage : `[followups] activé` ou `[followups] désactivé`. Les suggestions passent par la chaîne des appels annexes ; un tour de moins de 200 caractères (question + réponse) n'en déclenche pas. Voir [12 — Chat et composer](12-chat-composer.md#questions-de-suivi) et [19 — Coûts et observabilité](19-couts-observabilite.md). |

---

## Providers de modèles

Chaque provider suit le même schéma : `_API_KEY`, `_BASE_URL`, `_MODELS`. `_MODELS` est une **liste séparée par virgules** proposée dans le sélecteur du Dot. Vide, le code utilise une liste de repli interne (`buildProviders`, `providers.ts:162-179`).

| Provider (id)                      | Variables                                                            | Remarques                                                                                                                                         |
| ---------------------------------- | -------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| OpenCode (`opencode`) — **défaut** | `OPENAI_API_KEY`, `OPENAI_BASE_URL`, `OPENAI_MODEL`, `OPENAI_MODELS` | Endpoint compatible OpenAI (`providers.ts:42-52`). `OPENAI_MODEL` sert de modèle initial unique ; `OPENAI_MODELS` remplit la liste.               |
| OpenRouter (`openrouter`)          | `OPENROUTER_API_KEY`, `OPENROUTER_BASE_URL`, `OPENROUTER_MODELS`     | Sert aussi au bouton « Traduire » du panneau de raisonnement (`workspace-routes.ts:251-252`).                                                     |
| DeepSeek (`deepseek`)              | `DEEPSEEK_API_KEY`, `DEEPSEEK_BASE_URL`, `DEEPSEEK_MODELS`           | Repli `deepseek-chat,deepseek-reasoner` (`providers.ts:99`).                                                                                      |
| FreeLLMAPI (`freellmapi`)          | `FREELLMAPI_API_KEY`, `FREELLMAPI_BASE_URL`, `FREELLMAPI_MODELS`     | Passerelle compatible OpenAI ; l'URL par défaut figure dans `.env.example`.                                                                       |
| Cetas (`cetas`)                    | `CETAS_API_KEY`, `CETAS_BASE_URL`, `CETAS_MODELS`                    | Clé applicative portant sa propre politique (scope, budget, limites) ; surface « premium » de la même passerelle (`providers.ts:111-124`).        |
| LiteLLM (`litellm`)                | `LITELLM_API_KEY`, `LITELLM_BASE_URL`, `LITELLM_MODELS`              | Passerelle locale agrégeant plusieurs amonts derrière une clé maître (`providers.ts:53-80`).                                                      |
| llama.cpp (`llamacpp`)             | `LLAMACPP_API_KEY`, `LLAMACPP_BASE_URL`, `LLAMACPP_MODELS`           | Serveur local direct. Le nom de modèle est **déclaratif** : llama.cpp sert le GGUF chargé quel que soit le nom demandé (`providers.ts:125-138`).  |
| Olala (`olala`)                    | `OLALA_API_KEY`, `OLALA_BASE_URL`, `OLALA_MODELS`                    | Fork local dédié ; le placeholder de clé satisfait le garde `apiKey` côté tour (`providers.ts:139-151`).                                          |
| FreeAI (`freeai`)                  | `FREEAI_API_KEY`, `FREEAI_BASE_URL`, `FREEAI_MODELS`                 | API compatible OpenAI ; clé serveur uniquement ; repli `auto/coding:free,auto/chat:free,auto/reasoning:free` ; catalogue `/models` live avec clé. |

Complément :

| Variable                | Défaut                                   | Rôle                                                                                                                                                                              |
| ----------------------- | ---------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `TRANSLATE_MODEL`       | `nvidia/nemotron-3-super-120b-a12b:free` | Modèle du bouton « Traduire » (`workspace-routes.ts:249-250`).                                                                                                                    |
| `MAX_COMPLETION_TOKENS` | `8192`                                   | Plafond de tokens de sortie (`platform-config.ts:18`).                                                                                                                            |
| `OPENAI_CONTEXT_WINDOW` | non défini                               | Vraie fenêtre du modèle. Borne la fenêtre de compaction de tous les Dots, plus petite comme plus grande que 256K ; sans elle, 256K (`compactionWindow`, `context-compaction.ts`). |

**Priorité** : une clé saisie dans l'interface écrase la variable d'environnement, et une liste de modèles enregistrée en base écrase `*_MODELS` (`providers.ts:239-260`). En cas de comportement inattendu, vérifiez d'abord Réglages avant de douter du `.env`.

Détails par provider : [08 — Providers LLM](08-providers-llm.md), [09 — LLM local](09-llama-local.md), [10 — LiteLLM](10-litellm.md).

---

## Recherche web

| Variable              | Défaut     | Rôle / effet si absente                                                                                      |
| --------------------- | ---------- | ------------------------------------------------------------------------------------------------------------ |
| `WEB_SEARCH_PROVIDER` | `parallel` | `parallel`, `browser` ou `disabled`. Toute autre valeur fait **échouer le démarrage** (`parallel.ts:14-23`). |
| `PARALLEL_API_KEY`    | vide       | Clé optionnelle pour des quotas plus élevés ; l'usage anonyme reste possible.                                |

`parallel` envoie requêtes et URLs sélectionnées à un service tiers. `browser` reste local mais exige le microservice navigateur. `disabled` coupe les outils de recherche.

## Microservice navigateur

| Variable                   | Défaut                  | Rôle / effet si absente                                                                                                           |
| -------------------------- | ----------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| `BROWSER_URL`              | `http://127.0.0.1:4311` | Adresse du service, côté app (`index.ts:115`).                                                                                    |
| `BROWSER_SECRET`           | vide                    | Secret partagé app ↔ navigateur, **≥ 24 caractères**. Absent côté service : il refuse de démarrer (`src/browser/index.ts:11-13`). |
| `BROWSER_HOST`             | `127.0.0.1`             | Interface d'écoute du service (`browser/index.ts:148`).                                                                           |
| `BROWSER_PORT`             | `4311`                  | Port du service (`browser/index.ts:149`).                                                                                         |
| `BROWSER_CONCURRENCY`      | `2`                     | Chromium lancés en parallèle (1-16). Au-delà, la requête attend son tour (`src/browser/gate.ts`).                                 |
| `BROWSER_QUEUE_MAX`        | `8`                     | Requêtes en attente au maximum ; au-delà, réponse 429 immédiate.                                                                  |
| `BROWSER_QUEUE_TIMEOUT_MS` | `30000`                 | Attente max dans la file avant un 429 (`Retry-After: 5`).                                                                         |

---

## Ordinateurs par Dot

| Variable                    | Défaut                     | Rôle / effet si absente                                                                                                                                                                                                                                                                                                                             |
| --------------------------- | -------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `COMPUTER_SUPERVISOR_URL`   | vide                       | URL du superviseur. Vide ⇒ panneau computer inactif. Côté hôte : `http://127.0.0.1:4312`.                                                                                                                                                                                                                                                           |
| `COMPUTER_SUPERVISOR_TOKEN` | vide                       | Jeton d'appel au superviseur. Doit correspondre à celui du conteneur.                                                                                                                                                                                                                                                                               |
| `COMPUTER_TOKEN`            | vide                       | Jeton maître des computers ; le superviseur en dérive un HMAC par Dot (`deployment/computers/README.md:7`).                                                                                                                                                                                                                                         |
| `COMPUTER_NAMESPACE`        | `opendots`                 | Préfixe des conteneurs et volumes (`computer-service.ts:369`). **À garder stable** : le changer orpheline les conteneurs existants.                                                                                                                                                                                                                 |
| `COMPUTER_MEMORY_BYTES`     | `2147483648` (2 GiB)       | Plafond RAM par computer (`compose.computers.yml:48`).                                                                                                                                                                                                                                                                                              |
| `COMPUTER_CPUS`             | `2`                        | Plafond CPU par computer (`compose.computers.yml:49`) ; une valeur invalide empêche le superviseur de démarrer plutôt que de tourner sans plafond.                                                                                                                                                                                                  |
| `COMPUTER_RUNTIME`          | vide                       | Runtime Docker (ex. `runsc`). Vide ⇒ runtime par défaut.                                                                                                                                                                                                                                                                                            |
| `ENGINE_SOCKET`             | `/var/run/docker.sock`     | Socket Docker monté dans le superviseur (`compose.computers.yml:52`).                                                                                                                                                                                                                                                                               |
| `COMPUTER_BROWSER_IDLE_MS`  | `0`                        | `0` garde Chromium résident ; une valeur libère la mémoire après inactivité (`compose.computers.yml:39-41`).                                                                                                                                                                                                                                        |
| `COMPUTER_NETWORK`          | `''` (vide)                | Réseau Docker des ordinateurs, dans `compose.computers.yml`. **À garder vide** quand l'app tourne sur l'hôte (systemd) : avec un réseau dédié, le superviseur ne publie plus les ports des ordinateurs sur `127.0.0.1` et l'app perd écran, terminal et navigateur. Les ordinateurs restent alors sur `docker0`, filtré par le pare-feu ci-dessous. |
| `COMPUTER_HOST_URL`         | `http://172.17.0.1:<PORT>` | Adresse par laquelle les conteneurs joignent l'app (`index.ts:112`). À ajuster si votre bridge Docker n'est pas le réseau par défaut.                                                                                                                                                                                                               |

### Pare-feu des ordinateurs (script hôte)

Lues par `deployment/computers/firewall.sh` (unité `opendots-computers-firewall.service`), pas par l'app :

| Variable                       | Défaut                                | Rôle                                                                                                                      |
| ------------------------------ | ------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| `COMPUTER_SUBNET`              | `172.17.0.0/16`                       | Sous-réseau des ordinateurs (bridge `docker0`).                                                                           |
| `COMPUTER_NAMESPACE`           | `opendots`                            | Préfixe des conteneurs Dots ; sert à vérifier que le bridge ne contient qu'eux.                                           |
| `COMPUTER_DNS_SERVERS`         | résolveurs IPv4 de `/etc/resolv.conf` | Résolveurs autorisés en UDP/TCP 53 avant les blocages. À fixer (ex. `1.1.1.1 8.8.8.8`) si Docker a une config DNS dédiée. |
| `COMPUTER_ALLOW_SHARED_BRIDGE` | non défini                            | `1` accepte qu'un conteneur non-Dot partage `docker0` (il sera filtré lui aussi). Sinon le script refuse de s'appliquer.  |

Procédure complète : [20 — Sécurité](20-securite.md#6-bornes-dexécution-sandbox-fichiers-pdf) et `docs/Nevadots/COMPUTERS.md`.

## Corpus documentaire (RAG)

| Variable         | Défaut | Rôle / effet si absente                                                                                                                                                                                                                                 |
| ---------------- | ------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `RAG_URL`        | vide   | Base du service de retrieval. Vide ⇒ fonction désactivée, journalisée au boot (`index.ts:147-152`).                                                                                                                                                     |
| `RAG_KEY`        | vide   | Clé client avec le scope `read` ; sans elle le service répond `401`.                                                                                                                                                                                    |
| `RAG_TIMEOUT_MS` | `300`  | Timeout de la pré-recherche (`rag.ts:118`). Fail-open : coupé, lent ou en erreur ⇒ le Dot répond sans corpus. `.env.example` montre `6000` en exemple pour un service avec traduction FR→EN ; le défaut du code reste `300` si la variable est absente. |

L'activation est **par Dot** (`documentsEnabled`, OFF par défaut). Seul le signal `quality` (BM25 au-dessus du seuil) déclenche l'injection ; un `covered: true, quality: false` est du bruit. Le repli est ancré sur le sujet du fil + les notes de session (1 200 car., 400 pour les notes) ; les questions de suivi peuvent être préchargées en RAM (`rag-prefetch.ts`, `quiet: true`). Voir [15 — Corpus RAG](15-rag-corpus.md).

## Voix

| Variable        | Défaut  | Rôle / effet si absente                                   |
| --------------- | ------- | --------------------------------------------------------- |
| `VOICE_API_KEY` | vide    | Clé de l'adaptateur temps réel. Vide ⇒ pas d'appel vocal. |
| `VOICE_MODEL`   | vide    | Modèle vocal.                                             |
| `VOICE_NAME`    | `marin` | Voix par défaut (`index.ts:137`).                         |

La lecture vocale des réponses (TTS navigateur) fonctionne sans ces variables ; seul l'**appel** temps réel les exige. Voir [16 — Voix](16-voix.md).

## OAuth des comptes externes

| Variable                                          | Défaut | Rôle / effet si absente                                                                                                                                 |
| ------------------------------------------------- | ------ | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET`       | vide   | Bouton « Connecter » Google (Gmail/Drive). Absents ⇒ mode manuel (token collé).                                                                         |
| `MICROSOFT_CLIENT_ID` / `MICROSOFT_CLIENT_SECRET` | vide   | Idem Microsoft (OneDrive/Outlook).                                                                                                                      |
| `DROPBOX_CLIENT_ID` / `DROPBOX_CLIENT_SECRET`     | vide   | Idem Dropbox.                                                                                                                                           |
| `OAUTH_PUBLIC_ORIGIN`                             | vide   | Origine publique figée pour le callback. **Obligatoire derrière un proxy**, sinon le provider renvoie `redirect_uri_mismatch` (`.env.example:199-202`). |

Le callback à déclarer chez chaque provider est `https://<votre-domaine>/api/external-accounts/callback` (`.env.example:188-192`).

## Slack

`SLACK_CHANNEL_NAME`, `SLACK_TEAM_ID`, `SLACK_USER_IDS`, `SLACK_DOT_ID` sont présentes dans `.env.example` pour référence. Le module Slack amont (`@copilotkit/channels`) est **dormant** dans ce fork : ces variables ne câblent rien (`docs/Nevadots/SETUP.md` § Slack).

## Télémétrie

| Variable                           | Défaut  | Rôle                                                                                                                           |
| ---------------------------------- | ------- | ------------------------------------------------------------------------------------------------------------------------------ |
| `CPK_TELEMETRY_ID`                 | vide    | Identifiant de projet du SDK ; à conserver avec sa clé associée si utilisé.                                                    |
| `COPILOTKIT_TELEMETRY_SAMPLE_RATE` | `1`     | Échantillonnage de la télémétrie d'usage.                                                                                      |
| `COPILOTKIT_TELEMETRY_DISABLED`    | `false` | `true` coupe la télémétrie. Tant qu'elle est active, le journal affiche `[CopilotKit Runtime] telemetry enabled` au démarrage. |
| `DO_NOT_TRACK`                     | vide    | `1` coupe aussi la télémétrie (mécanisme standard).                                                                            |

Recommandation pour un hébergement privé : couper (`COPILOTKIT_TELEMETRY_DISABLED=true` dans `.env`, puis redémarrer). Pour vérifier qu'elle est lue avec le même chargement que le service : `node --env-file-if-exists=.env -e 'console.log(process.env.COPILOTKIT_TELEMETRY_DISABLED)'` doit afficher `true`, et le journal du démarrage ne doit plus contenir `telemetry enabled`. Voir [20 — Sécurité](20-securite.md).

## Variables complémentaires (commentées en fin de `.env.example`)

| Variable            | Défaut                                                       | Rôle                                                                               |
| ------------------- | ------------------------------------------------------------ | ---------------------------------------------------------------------------------- |
| `SKILLS_DIR`        | `data/skills`                                                | Bibliothèque de skills (`index.ts:111`, `skills-library.ts:266`).                  |
| `PDFCRAFT_CLI_PATH` | recherche `pdfcraft-cli` dans le `PATH`, puis `~/.local/bin` | Binaire d'édition PDF (`pdf-tools.ts`). Introuvable : les outils PDF sont masqués. |
| `OCRMYPDF_PATH`     | `/usr/bin/ocrmypdf`                                          | Binaire d'OCR (`pdf-write-tools.ts:30`).                                           |

Sans ces binaires, `read_pdf`/`pdf_edit`/`pdf_ocr` ne s'enregistrent simplement pas. L'ancien défaut de `PDFCRAFT_CLI_PATH`, un chemin propre à la machine de l'auteur du fork, n'est plus qu'un dernier recours pour les installations existantes.

## Variables héritées, sans effet

`INTELLIGENCE_API_KEY`, `INTELLIGENCE_API_URL`, `INTELLIGENCE_GATEWAY_WS_URL`, `INTELLIGENCE_WS_URL` : reliques du runtime hébergé CopilotKit. Le fork les ignore (`.env.example:57-62`). `compose.yml:19-24` les transmet encore par inertie ; elles ne font rien.

---

## Configuration minimale de production

```ini
HOST=127.0.0.1
PORT=4310
NODE_ENV=production
DATABASE_PATH=<chemin-absolu>/opendots.sqlite
ATTACHMENTS_DIR=<chemin-absolu>/attachments
SECRETS_KEY=<openssl rand -base64 32>
ADMIN_MASTER_PASSWORD=<mot-de-passe-long>
APP_ORIGIN=https://<votre-domaine>
TRUST_PROXY=true
OPENAI_API_KEY=<clé>
OPENAI_MODEL=<modèle>
OPENAI_MODELS=<modèle-1>,<modèle-2>
COPILOTKIT_TELEMETRY_DISABLED=true
```

Tout le reste est optionnel et se dégrade proprement.

## À retenir

- **Trois secrets, trois rôles** : `SECRETS_KEY` chiffre au repos, `ADMIN_MASTER_PASSWORD` administre les comptes, `OWNER_TOKEN` ne sert plus qu'à relire d'anciens secrets.
- `ADMIN_MASTER_PASSWORD` est **obligatoire au démarrage** ; `SECRETS_KEY` est obligatoire pour **stocker** la moindre clé.
- La base **écrase** l'environnement pour les clés et modèles de providers : vérifiez Réglages avant de suspecter le `.env`.
- `APP_ORIGIN` et `OAUTH_PUBLIC_ORIGIN` sont les deux variables qu'on oublie derrière un reverse proxy — d'où les `403` et `redirect_uri_mismatch`.
- `TRUST_PROXY=true` n'est correct que derrière un proxy de confiance ; ailleurs, il ouvre le rate-limit à la falsification.
- Tout changement d'environnement, hors clés de provider, exige un **redémarrage** du serveur.
