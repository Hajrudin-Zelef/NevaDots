# Dépannage

Ce document part du symptôme. Chaque entrée donne la cause probable, le correctif et une commande de diagnostic. Les messages cités sont ceux du code, en français ou en anglais selon la source. Si un symptôme n'est pas listé, la table de correspondance des erreurs modèle (`src/server/model-errors.ts`) et le journal serveur sont les deux premiers endroits à consulter.

Conventions : `<service>` = nom de votre unité systemd (ou `app` pour Compose) ; `<APP_DIR>` = dossier d'installation ; `<DB>` = `$DATABASE_PATH` (défaut `data/opendots.sqlite`).

## Tableau de correspondance rapide

| Symptôme | Cause probable | Correctif | Commande |
| --- | --- | --- | --- |
| Le serveur ne démarre pas | `ADMIN_MASTER_PASSWORD` absent | Renseigner `.env`, redémarrer | `journalctl -u <service> -n 40` |
| `docker compose up` : « Set ADMIN_MASTER_PASSWORD in .env » | Variable absente de `.env` (exigée par `compose.yml` depuis le 2026-12-19) | L'ajouter dans `.env` | `grep -c ADMIN_MASTER_PASSWORD .env` |
| Le serveur boucle au restart | Migration en échec / `SECRETS_KEY` absente avec secrets legacy | Restaurer la base, fournir la clé | `journalctl -u <service> -n 80` |
| 401 « Authentication required » partout | Session expirée (24 h) ou cookie non envoyé | Se reconnecter ; vérifier origine/TLS | `curl -i http://127.0.0.1:4310/api/state` |
| Redirection infinie vers `/login` | `APP_ORIGIN` faux ou cookie `Secure` sur HTTP | Corriger l'origine, servir en HTTPS | `curl -I -H 'Origin: https://<domaine>' …` |
| 403 « Unrecognized host » | `Host` non autorisé | Ajouter l'hôte à `APP_ORIGIN` | idem |
| 403 « Cross-origin requests are not allowed » | Origine absente de `APP_ORIGIN` | Compléter `APP_ORIGIN` | `journalctl -u <service> \| grep '\[origin\]'` |
| 429 « Too many requests » | Rate-limit API ou bucket auth (5/min) | Attendre, ajuster `RATE_LIMIT_PER_MIN` | `grep 429` dans le journal |
| 413 à l'envoi d'un fichier | > 50 Mo, > 20 fichiers ou corps > 60 Mo | Réduire la taille | — |
| Le tour n'aboutit jamais | Contexte dépassé, plafond de tours/coût/temps | Compacter, augmenter le plafond, découper | journal + panneau raisonnement |
| « Thread already running » | Deux runs simultanés sur la même conversation | Attendre, recharger, redémarrer | — |
| « Le modèle n'envoie plus rien depuis 300 s : flux coupé » | Provider figé en plein flux | Dire « continue » ; changer de modèle si ça se répète | `journalctl -u <service> \| grep -i 'flux'` |
| `[model] HTTP 429 — relance 1/2 …` dans le journal | Erreur passagère du provider, relancée automatiquement | Rien si le tour aboutit ; sinon attendre ou changer de modèle | `journalctl -u <service> \| grep relance` |
| « Browser is busy (too many pages being read at once) » | File du service navigateur pleine | Réessayer ; monter `BROWSER_CONCURRENCY` si fréquent | `curl -s http://127.0.0.1:4311/health` (avec le Bearer) |
| Le Dot demande une validation pour un envoi Slack, un paiement… | Écriture sur un compte externe : approbation obligatoire depuis le 2026-12-19 | Approuver ou refuser la carte dans le fil | — |
| Ordinateur d'un Dot : LAN ou hôte injoignable | Pare-feu des ordinateurs actif (voulu) | Rien : seul l'Internet public est autorisé | `sudo iptables -S NEVADOTS-COMPUTERS-FWD` |
| Ordinateur d'un Dot : plus d'écran ni de terminal | `COMPUTER_NETWORK` non vide avec l'app sur l'hôte | Remettre `COMPUTER_NETWORK: ''`, recréer le superviseur | `docker compose -f compose.computers.yml config \| grep COMPUTER_NETWORK` |
| Pare-feu des ordinateurs qui refuse de s'appliquer | Conteneur non-Dot sur `docker0` | Le déplacer sur un autre réseau Docker | `systemctl status opendots-computers-firewall` |
| Modèle local 503 / 404 / muet | Serveur arrêté, modèle en chargement, alias inconnu | Démarrer le serveur, vérifier l'alias | `curl -s http://127.0.0.1:8080/v1/models` |
| 401/403 provider | Clé invalide, crédit épuisé, quota | Corriger la clé ou changer de modèle | Réglages → API et Modèles |
| « Coût inconnu » (`~`) | Modèle absent de la table de prix | Ajouter le tarif dans `pricing.ts` | `src/shared/pricing.ts` |
| Aucune question de suivi après une réponse | Suivi coupé (`FOLLOWUPS_ENABLED=0`), tour trop court (< 200 car.), annulé/plafonné, réponse sans texte, ou modèle annexe qui tronque sa sortie | Vérifier `[followups]` dans le journal ; activer `FOLLOWUPS_ENABLED=1` ; modèle annexe sans réflexion (`AGENT_AUX_REASONING_EFFORT=none` ou modèle dédié) | `journalctl -u <service> \| grep '\[followups\]'` |
| Notes de session ou compaction qui ne se mettent pas à jour | Résumé vide ou tronqué (`finish_reason=length`) rejeté ; modèle annexe qui réfléchit trop | Utiliser un modèle annexe sans réflexion ou augmenter sa marge ; vérifier l'usage compté | `journalctl -u <service> \| grep -i 'annexe\|compaction'` |
| Contexte plein | Fenêtre du modèle atteinte | Compacter, réduire les outils, monter `contextBudget` | — |
| Page blanche / assets 401 | Sans session, le statique est bloqué | Se connecter ; vérifier le cookie | `curl -I /assets/…` |
| Voix muette | Pas de clé/modèle voix, HTTP provider, micro refusé | Configurer la voix, HTTPS, autoriser le micro | journal |
| Tâche planifiée qui ne part pas | Compte en pause, recherche coupée, cron invalide, places prises (`SCHEDULER_CONCURRENCY`) | Réactiver, vérifier `nextRunAt` | `sqlite3 <DB> "SELECT …"` |
| OAuth en échec | `redirect_uri_mismatch`, état expiré, `needsReauth` | Voir [18](18-comptes-oauth.md) | — |
| Disque plein | Pièces jointes, WAL, session-brains | Purger, compacter, agrandir | `du -sh data/*` |
| RAM saturée | Chromium résident, session-brains, modèles locaux | Borner, activer le sweep | `free -h`, `docker stats` |
| « database is locked » | Écriture concurrente hors app, transaction longue | Arrêter le service, ne pas écrire en parallèle | `PRAGMA busy_timeout` |

## 1. Le serveur ne démarre pas

### 1.1 `ADMIN_MASTER_PASSWORD` manquant (fail-closed)

Message exact (`auth-store.ts:84-91`) :

```
ADMIN_MASTER_PASSWORD is required: set a strong master password, used to bootstrap
the first admin account and to create/delete accounts.
```

Correctif : ajouter la variable dans `.env` (ou l'environnement du conteneur), puis redémarrer. C'est volontaire : aucun serveur non configuré ne doit tourner.

```sh
grep -c ADMIN_MASTER_PASSWORD .env      # doit renvoyer 1
sudo systemctl restart <service>
```

### 1.2 `SECRETS_KEY` manquante avec des secrets legacy

Si la base contient des tokens MCP au format `enc1:` et qu'aucune `SECRETS_KEY` n'est fournie, `ConnectionStore.migrateTokens` jette au boot (`connection-store.ts:175-193`) : le serveur refuse de démarrer plutôt que de laisser des secrets non migrés.

Correctif : fournir la `SECRETS_KEY` d'origine. Si elle est perdue, les secrets sont irrécupérables — et tant qu'une ligne `mcp_connections.token` au format `enc1:` subsiste, le serveur refuse de démarrer. Neutralisez ces tokens puis ressaisissez-les :

```sh
sudo systemctl stop <service>
sqlite3 <DB> "UPDATE mcp_connections SET token=NULL WHERE token LIKE 'enc1:%';"
sudo systemctl start <service>
```

Voir [21 — Sauvegarde](21-sauvegarde.md) §7 pour l'inventaire de ce qui est perdu.

### 1.3 Port occupé / Node trop ancien

```sh
ss -ltnp | grep 4310
node --version        # doit être >= 24
```

Node < 24 n'est pas supporté (`engines` du `package.json`) : `node:sqlite` y est absent ou expérimental selon la version, et l'import échoue (`Cannot find module 'node:sqlite'` sur les versions sans le module).

## 2. Le tour n'aboutit jamais

Un tour peut se terminer par un `RUN_ERROR` explicite ; il ne doit plus rester bloqué sur « Travail en cours ». Quatre plafonds produisent un message dédié (`dot-agent.ts`) :

| Message | Plafond | Réglage |
| --- | --- | --- |
| « Ce tour a atteint la limite de temps (…) » | 60 min par défaut | `AGENT_TURN_TIMEOUT_MS` |
| « Ce tour a dépassé la limite de coût (…) » | 1 $ par défaut | `AGENT_MAX_TURN_COST_USD` |
| « Ce tour a atteint la limite de tours de modèle » | 200 itérations | `AGENT_MAX_ITERATIONS` |
| « Le modèle n'envoie plus rien depuis … s : flux coupé. Dis « continue » pour reprendre. » | 5 min sans rien après le premier morceau | `AGENT_STREAM_IDLE_TIMEOUT_MS` (`0` = désactivé) |

Depuis le 2026-12-19, un provider figé **en plein flux** ne bloque plus le tour jusqu'à la limite de 60 min : il est coupé après 5 min de silence. Le pré-remplissage avant le premier morceau n'est pas concerné (c'est le rôle de la bascule TTFT et de la limite de tour).

Correctifs :

- **Temps** : découper la demande ; un modèle local lent sur CPU atteint facilement 60 min sur une grosse tâche.
- **Coût** : passer à `10.00` pour une heure de travail agentique sur un modèle bon marché (le plafond de 1 $ est atteint après ~50-80 tours d'outils sur un contexte 32-64K, `.env.example:32-35`). Attention : ce plafond protège votre portefeuille, ne le montez pas sans raison.
- **Tours** : le modèle boucle (outil qui échoue et se répète). Regardez les étapes dans le fil ; corrigez l'outil ou le prompt du Dot.

Diagnostic :

```sh
journalctl -u <service> -n 200 | grep -E 'turn cost limit|iteration|timeout'
```

### 2.1 « Le modèle n'a produit aucune réponse »

Message de `EMPTY_RESPONSE_MESSAGE` (`model-errors.ts:7-8`). Le provider a répondu 200 avec un contenu vide. Causes : modèle qui ne sait pas produire de texte sans appel d'outil, réponse coupée par un proxy, mauvais modèle dans le sélecteur. Correctif : changer de modèle, réessayer, vérifier les logs du provider.

### 2.2 « Thread already running »

Vient du runner CopilotKit (`InMemoryAgentRunner`, dont hérite `SqliteAgentRunner`) : un second run démarre sur un thread dont le run précédent est encore marqué actif, et la politique par défaut est de lever (`node_modules/@copilotkit/runtime/.../in-memory.mjs` : `onConcurrentRun ?? "throw"`). NevaDots ne surcharge pas cette politique (`sqlite-runner.ts:56-57` : `super()` sans options).

Déclencheurs : double envoi, deux onglets sur la même conversation, run bloqué côté fournisseur. Les **tâches planifiées** ne le provoquent plus : depuis le 2026-12-19, un tour planifié attend que la conversation soit libre (`waitForIdleThread`) au lieu d'échouer. En revanche, un message que vous envoyez pendant qu'une tâche tourne dans la même conversation peut encore recevoir cette erreur : attendez la fin du run de la tâche.

Correctifs, dans l'ordre :

1. attendre la fin du run visible (ou cliquer « Arrêter ») ;
2. recharger la page (le client se reconnecte et reçoit un `MESSAGES_SNAPSHOT`) ;
3. si le run est réellement zombie, redémarrer le serveur : l'état `isRunning` est en mémoire, un restart le réinitialise et les conversations sont rechargées depuis SQLite.

```sh
sudo systemctl restart <service>
```

Ne lancez pas deux tours sur la même conversation depuis deux appareils : c'est le cas d'usage qui produit cette erreur.

### 2.3 Aucune question de suivi après une réponse

Points à vérifier dans l'ordre :

1. **Interrupteur global** : le journal du démarrage affiche `[followups] activé` seulement si `FOLLOWUPS_ENABLED` n'est pas `0`/`false`/`off` (défaut activé). S'il affiche `désactivé`, corriger `.env` et redémarrer ; la route `GET /api/conversations/<id>/followups?after=<messageId>` répond alors `{ suggestions: [], enabled: false }` et l'interface s'arrête sans polling.
2. **Journal de génération** : après une réponse, `[followups] <Dot>: 3 suggestion(s)` (ou `aucune`) apparaît. Aucune ligne n'est écrite si le tour n'était pas éligible : moins de 200 caractères cumulés question + réponse, tour annulé, en erreur, en timeout, plafond de coût/tours atteint, mode canal/Slack, ou réponse sans texte. En mode web normal, l'interface interroge le serveur toutes les 1,5 s au plus 14 fois (~20 s) ; un modèle lent peut donc laisser un délai avant l'affichage.
3. **Réponse tronquée** : la génération est fail-open. Si le modèle annexe réfléchit trop et coupe sa sortie (`finish_reason=length`), `generateFollowUps` renvoie `[]` et le journal affiche `aucune`. Réglez l'effort annexe sur `none` (`AGENT_AUX_REASONING_EFFORT=none`) ou choisissez un modèle dédié sans réflexion dans le Dot (Automatisation → Appels annexes), puis retestez.
4. **Filtrage** : les suggestions trop courtes (< 8 car.), trop longues (> 160), avec URL, code, commande ou chemin sont écartées ; une réponse qui ne produit que des candidats filtrés donne `aucune`.
5. **Route et compte** : la lecture est limitée au compte propriétaire de la conversation (404 sinon) et utilise `after=<id du dernier message assistant texte>` ; recharger la page affiche les suggestions stockées si elles existent.

```sh
journalctl -u <service> -n 150 | grep -E '\[followups\]|\[model\] appels annexes'
```

### 2.4 Notes de session ou résumés de compaction absents

Depuis le 2026-12-19 (`380d14f`), une réponse de résumé **vide ou tronquée** (`finish_reason === 'length'`) est rejetée : aucune note partielle n'est écrite, aucun marqueur de compaction partiel n'est conservé. L'usage API de l'appel reste compté (il a été facturé). Cause fréquente : un modèle annexe avec réflexion consomme ses tokens de sortie (ex. 300 pour les notes) avant le contenu exploitable. Correctifs : `AGENT_AUX_REASONING_EFFORT=none`, modèle dédié sans réflexion via « Appels annexes », ou modèle plus rapide. Sur un Dot avec corpus, les notes servent aussi de repli à la recherche RAG (`ragQueriesForTurn`) : des notes bloquées dégradent la continuité.

## 3. Modèle local : 503, 404, ou aucune réponse

NevaDots ne diagnostique le local que si la cible est un loopback littéral (`localhost`, `127.0.0.1`, `::1` — `dot-agent.ts:982-991`). Une `baseUrl` en IP LAN (`192.168.x.x`) ne bénéficie pas de ces messages.

| Message | Sens | Correctif |
| --- | --- | --- |
| « Le modèle local charge encore (changement de modèle ou redémarrage en cours ?) » (503) | Le serveur local recharge un GGUF | Attendre 1-2 min, réessayer |
| « Modèle inconnu du serveur local : vérifiez l'alias branché et le modèle du Dot. » (404) | L'alias demandé n'est pas servi | Aligner `*_MODELS` sur `GET /v1/models` |
| « Le modèle local ne répond pas (éteint ou en redémarrage ?) » (autre) | Rien n'écoute | Démarrer le serveur llama.cpp |

```sh
curl -s http://127.0.0.1:8080/v1/models | head -40     # alias réellement servis
curl -s http://127.0.0.1:4000/v1/models | head -40     # si vous passez par LiteLLM
ss -ltnp | grep -E '8080|8015|4000'
```

Points connus : **pas de bascule TTFT vers un modèle de repli pour un backend local** (`dot-agent.ts:1133-1141`) — un pré-remplissage CPU lent est normal et un modèle cloud de repli n'existe pas sur llama.cpp (404 garanti) ; le **nom du modèle est déclaratif** côté llama.cpp (le serveur sert le GGUF branché quel que soit le nom, `providers.ts:126-138`), donc un alias faux « marche » jusqu'à ce qu'un routeur le refuse ; les **outils** ne sont restreints que si LiteLLM annonce explicitement l'absence de `supports_function_calling` (`model-capabilities.ts:1-6`), sinon un llama.cpp basique répond sans outils.

## 4. Erreurs provider 401 / 402 / 403 / 429

`classifyModelError` (`model-errors.ts:13-60`) transforme le statut en message actionnable :

| Statut | Message | Action |
| --- | --- | --- |
| 402 / 403, « quota », « credit », « billing » | « Ce modèle n'a pas de crédit disponible chez son fournisseur. » | Recharger le compte, ou changer de modèle |
| 401, « invalid api key » | « La clé d'API du modèle est invalide ou expirée. » | Corriger la clé (Réglages → API et Modèles) |
| 404, « model not found » | « Modèle introuvable chez le fournisseur. » | Choisir un autre modèle |
| 429 | « Le fournisseur a limité le débit. » | Attendre, changer de modèle |
| timeout / aborted | « Le modèle n'a pas répondu à temps. » | Réessayer, modèle plus rapide |
| ECONNREFUSED / ENOTFOUND | « Impossible de joindre le fournisseur. » | Vérifier réseau/proxy du serveur |

Avant d'arriver à ce message, un `408`, `429`, `500`, `502`, `503`, `504` ou une panne réseau est **relancé jusqu'à 2 fois** sur le même modèle, en respectant `Retry-After` (le journal affiche `[model] HTTP <statut> — relance n/2 dans <délai> ms`). Si le provider demande d'attendre plus de 30 s, l'erreur est rendue tout de suite. Pas de relance vers un backend loopback.

Attention à l'ordre du classifieur : un 403 est traité comme un problème de crédit **avant** d'être vu comme un refus d'autorisation. Si votre provider renvoie 403 pour une clé révoquée, le message vous orientera vers le crédit — vérifiez la clé manuellement.

Vérifier qu'une clé est bien enregistrée et déchiffrable :

```sh
# La clé n'est jamais renvoyée au client : on ne peut vérifier que "configured"
curl -s -b cookies.txt http://127.0.0.1:4310/api/providers | head -c 600
```

Si toutes les clés disparaissent après un redémarrage : `SECRETS_KEY` a changé. Voir §12.

## 5. « Coût inconnu » (affiché `~`)

Le panneau de raisonnement affiche `~` avec l'infobulle « Modèle non tarifé : coût réel inconnu » quand `costUsd` est `null` (`ReasoningPanel.tsx:127-130`). `estimateCostUsd` renvoie `null` si les tokens sont absents **ou** si le modèle n'est pas dans la table (`pricing.ts:141-149`).

Correctif : ajouter une entrée dans `MODEL_PRICES_USD_PER_M` (`src/shared/pricing.ts`), en USD par million de tokens `[entrée, sortie]`. Les modèles locaux sont tarifés `[0, 0]` pour être vus par les quotas. La recherche est insensible à la casse et accepte un suffixe (`priceForModel`, `pricing.ts:98-107`).

Conséquence secondaire : un modèle non tarifé n'alimente ni le plafond de coût du tour ni la limite mensuelle. C'est une limite de la table, pas un bug.

## 6. Contexte plein

Message : « La conversation dépasse la fenêtre de contexte du modèle. Réduis ou compacte la conversation, puis réessaie. » (`model-errors.ts:33-37`).

Le mécanisme de compaction existe pourtant : déclenchement à 50 % de l'espace utilisable, conservation des 20 % récents, archivage du « torse » et résumé (`context-compaction.ts:42-48`). Il ne se déclenche pas si :

- le Dot a un `contextBudget` trop petit pour la réserve prompt + outils (`compactionBudgets` retourne `null` si `usable <= 0`) ;
- le transcript est sous le plancher de 2 000 tokens (`MIN_COMPACT_TRIGGER_TOKENS`) ;
- la stratégie du Dot est `native` et le provider ne compacte pas.

Correctifs, par ordre d'efficacité : passer le Dot à `contextBudget` 32 768 (les paliers 8K/16K ne sont plus proposés, `workspace.ts:114-116`) ; désactiver les outils du Dot (chaque schéma coûte ~120 tokens de réserve, `TOOL_SCHEMA_OVERHEAD_TOKENS`) ; démarrer une nouvelle conversation ; relire un contenu archivé avec `read_omitted_content` au lieu de le réinjecter.

## 7. Page blanche, assets 401, boucle de connexion

Sans session valide, le serveur ne sert **que** `/login`, `/reset`, `/bootstrap`, `/health`, le logo, les favicons, le manifeste, les polices et l'API (`createStaticGate`, `app.ts:155-190`). Une navigation sans session est redirigée vers `/login` ; une sous-ressource reçoit 401.

| Symptôme | Cause | Correctif |
| --- | --- | --- |
| Boucle `/login` | Cookie non envoyé (domaine, `SameSite`, HTTP sans `Secure`) | Servir le même domaine, en HTTPS |
| 403 « Unrecognized host » | `Host` hors liste | Ajouter l'hôte à `APP_ORIGIN` |
| 403 « Cross-origin requests are not allowed » | `Origin` hors liste | Compléter `APP_ORIGIN` |
| 403 « Cross-site requests are not allowed » | `Sec-Fetch-Site: cross-site` | Ne pas iframer l'app ; utiliser son domaine |
| Avatars 401 | `/dots/*` exige la session | Normal hors connexion |
| CSS/JS 401 | Sous-ressource demandée avant connexion | Se connecter d'abord |

Diagnostic :

```sh
curl -i -H 'Origin: https://<votre-domaine>' https://<votre-domaine>/api/state | head -20
journalctl -u <service> -n 100 | grep '\[origin\] rejected'
```

Le log `[origin] rejected Origin …` donne l'origine refusée et les en-têtes Fetch Metadata : c'est la ligne à lire en premier.

Derrière un proxy : `TRUST_PROXY=true` **seulement** si le proxy est de confiance, sinon les IP client sont fausses (rate-limit partagé) — et ne l'activez pas si le port est joignable directement.

## 8. Voix muette

Séparer deux choses : la **lecture vocale** des réponses (`/api/tts`, moteur navigateur ou neuronal) et l'**appel vocal temps réel** (WebRTC).

| Symptôme | Cause | Correctif |
| --- | --- | --- |
| « Voice setup required: VOICE_API_KEY and VOICE_MODEL. » | Variables absentes | Renseigner les deux, redémarrer |
| « Voice provider returned HTTP 401/403… » | Clé voix invalide ou quota | Corriger la clé |
| Micro refusé / pas de son | Le navigateur exige HTTPS pour `getUserMedia` | Servir en HTTPS |
| « End the current call before starting another. » | Appel déjà en cours | Raccrocher |

Les erreurs d'appel sont écrites dans `workspace.setCall(...)` avec le statut `failed` (`voice.ts:168-178`) : l'historique de l'appel garde le message exact. La lecture vocale (`/api/tts`) ne dépend pas de `VOICE_API_KEY` si vous utilisez le moteur navigateur.

## 9. Tâche planifiée qui ne part pas

Le runner interroge la base **toutes les secondes** (`runner.ts:40-44`). Une tâche due est ignorée si : le compte est en pause (`settings.paused`) ; la recherche est coupée pour ce compte (`!settings.researchAllowed`, `store.ts:607-619`) ; le cron est invalide (400 à la planification) ; l'intervalle est < 60 s (`app.ts:31`) ; la tâche est `interrupted` (jamais rejouée) ; un backoff est actif (2^n minutes après le 2e échec, plafond 24 h, `store.ts:714-735`).

Diagnostic :

```sh
sqlite3 <DB> "SELECT id, status, intervalSeconds, cron, timezone, nextRunAt, lastStatus, lastError, failCount FROM tasks ORDER BY createdAt DESC LIMIT 10;"
```

Depuis le 2026-12-19, jusqu'à `SCHEDULER_CONCURRENCY` tâches (2 par défaut) tournent en parallèle : une tâche due attend qu'une place se libère, et un tour planifié attend aussi que sa conversation soit libre.

À connaître : un retard > 10 min s'exécute quand même avec `lastStatus = 'late'` (`store.ts:621-638`) ; le bail est de 180 s, donc un process mort laisse la tâche `interrupted` au tick suivant ; une one-shot en échec passe à `failed`, une récurrente reste `completed` avec un `nextRunAt` futur. « Resume schedule » recalcule l'échéance sans lancer de run.

## 10. OAuth en échec

Voir le tableau complet dans [18 — Comptes et OAuth](18-comptes-oauth.md). Les trois causes les plus fréquentes : `OAUTH_PUBLIC_ORIGIN` absent derrière un proxy → `redirect_uri_mismatch` ; variables `*_CLIENT_ID`/`*_CLIENT_SECRET` absentes → le bouton « Connecter » n'apparaît pas ; autorisation révoquée chez le fournisseur → `needsReauth`, bouton « Reconnecter ».

## 11. Disque plein et RAM saturée

### 11.1 Disque

```sh
du -sh data/* | sort -h
df -h .
```

Ce qui grossit : `data/attachments/` (fichiers et fichiers générés ; les orphelins > 7 jours sont purgés au démarrage, `index.ts:284-290`, mais un fichier rattaché ne l'est jamais) ; `data/opendots.sqlite-wal` (gros si le checkpoint ne passe pas, résorbé par un redémarrage propre) ; `data/session-brains/` (plafond disque 5 GiB par défaut, `SESSION_BRAIN_DISK_BYTES`, éviction des plus anciens, `session-brain.ts:466-494`) ; `data/skills/`.

Correctifs : purger les vieilles pièces jointes non rattachées, réduire `SESSION_BRAIN_DISK_BYTES`, archiver les conversations anciennes, agrandir le volume. Un disque plein fait échouer les écritures SQLite et peut bloquer le boot (migration) : traitez-le avant le restart.

### 11.2 RAM

```sh
free -h
docker stats --no-stream
ps -o pid,rss,cmd -C node
```

Postes consommateurs : session-brains (cache RAM 1 GiB, `SESSION_BRAIN_RAM_BYTES`) ; ordinateurs (2 GiB par Dot, `COMPUTER_MEMORY_BYTES`) plus Chromium ; Chromium résident si `COMPUTER_BROWSER_IDLE_MS=0` (mettre `21600000` pour fermer après 6 h d'inactivité) ; modèles locaux, hors process NevaDots.

Correctifs : borner `COMPUTER_MEMORY_BYTES`, activer le sweep navigateur, réduire `SESSION_BRAIN_RAM_BYTES`, limiter les Dots avec ordinateur. Le CPU est plafonné à 2 cœurs par Dot (`COMPUTER_CPUS`).

## 12. SQLite verrouillé, quarantaine, secrets illisibles

### 12.1 « database is locked »

Chaque store ouvre la base avec `PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000;` (`store.ts:96`, `sqlite-runner.ts:64`) : une écriture concurrente attend 5 s puis échoue. Causes : `sqlite3` en écriture lancé à la main pendant que le service tourne, sauvegarde qui copie le fichier sans l'API de backup, disque lent/NFS.

```sh
sudo systemctl stop <service>
sqlite3 <DB> "PRAGMA integrity_check;"      # doit renvoyer "ok"
sudo systemctl start <service>
```

Ne mettez jamais `DATABASE_PATH` sur un montage réseau : WAL et verrous ne s'y comportent pas comme sur un disque local.

### 12.2 Réglages réinitialisés (quarantaine)

Message au boot :

```
Store: ligne settings illisible, défauts appliqués (original mis de côté dans settings_quarantine pour restauration manuelle).
```

La valeur n'est pas perdue : elle est copiée dans `settings_quarantine` (append-only, avec date et raison), puis les réglages repartent des défauts (`store.ts:302-360`). Récupération :

```sh
sqlite3 <DB> "SELECT id, datetime(quarantinedAt/1000,'unixepoch'), reason, substr(value,1,200) FROM settings_quarantine ORDER BY id DESC;"
```

Corrigez le JSON à la main puis réinjectez-le dans `settings` pour le compte concerné, service arrêté.

### 12.3 Conversations ignorées au boot

`SqliteAgentRunner` journalise `N ligne(s) corrompue(s) ignorée(s) au boot (conservées en DB pour restauration manuelle)` (`sqlite-runner.ts:125-128`). Les lignes ne sont pas supprimées : inspectez `runner_threads.messages` et `runner_runs.events` (JSON) pour réparer ou exporter.

### 12.3 bis Ancienne conversation vide ou historique perdu

Corrigé le 2026-12-19. Avant, une conversation évincée de la mémoire (au-delà de 1000 conversations ou 512 Mo chargés) s'affichait vide, et le run suivant écrasait son historique en base ; une longue conversation perdait aussi ses plus anciens runs (la mémoire n'en garde que 100). Désormais la conversation est rechargée depuis SQLite à la demande et la persistance est append-only. Une erreur d'écriture est journalisée sans arrêter le serveur :

```
SqliteAgentRunner: persistance du thread <id> échouée (réessayée au prochain run).
```

Si ce message revient, vérifiez le disque et le verrouillage de la base (§11.1, §12.1). Un historique déjà perdu avant la mise à jour ne revient pas : restaurez une sauvegarde si besoin.

### 12.4 Tous les secrets illisibles

Symptôme : providers « non configuré », comptes externes en `needsReauth`, tokens MCP disparus — après un redémarrage ou une restauration. Cause : `SECRETS_KEY` différente de celle qui a scellé les valeurs ; `decryptSecret` jette et les stores renvoient `undefined`. Correctif : remettre la clé d'origine ; si elle est perdue, ressaisir les secrets. Aucune récupération possible.

## 13. Pièces jointes : 404 et uploads

- **404 au téléchargement** : la pièce existe sur disque sans ligne `attachment_users` pour votre compte, ou l'inverse. Restaurez base et fichiers **ensemble** ([21](21-sauvegarde.md)).
- **413** : > 50 Mo par fichier, > 20 fichiers, ou corps > 60 Mo (`attachment-routes.ts:12-14`, `app.ts:275-287`).
- **Type dégradé** : magic bytes incohérents → catégorie `other` (`magic-bytes.ts`) ; un faux `.pdf` n'est pas traité par les outils PDF.
- **Outils PDF absents** : `pdfcraft-cli` / `ocrmypdf` non installés, ou `pdfcraft-cli` hors du `PATH` du service et de `~/.local/bin` (un dernier recours hérité existe dans le code mais ne concerne pas une installation neuve) → les outils ne se branchent pas, sans crash (`which pdfcraft-cli ocrmypdf` ; sous systemd avec `ProtectHome=true`, installez-le dans `/usr/local/bin` ou définissez `PDFCRAFT_CLI_PATH`).
- **« Pièce jointe introuvable » sur un PDF existant** : le PDF appartient à un autre compte ; les outils PDF refusent depuis le 2026-12-19 les pièces d'un autre compte.

## 14. Ordinateurs des Dots : réseau, écran, pare-feu

- **Le Dot ne joint pas une machine du LAN, l'hôte ou un autre conteneur** : comportement voulu si le pare-feu `opendots-computers-firewall.service` est actif. Seul l'Internet public est autorisé. Pour un besoin réel (dépôt git interne…), passez par une adresse publique ou faites le travail côté hôte.
- **Plus de résolution DNS dans les Dots** : le résolveur de l'hôte n'est pas autorisé. Vérifiez `/etc/resolv.conf` de l'hôte, ou fixez `COMPUTER_DNS_SERVERS` dans l'unité, puis `sudo systemctl restart opendots-computers-firewall`.
- **Règles absentes après un redémarrage de Docker** : `systemctl status opendots-computers-firewall` ; l'unité est `PartOf=docker.service` et doit les réappliquer. Si ce n'est pas le cas, `sudo systemctl restart opendots-computers-firewall` et signalez-le.
- **Écran, terminal ou navigateur du Dot perdus** : `COMPUTER_NETWORK` doit rester vide quand l'app tourne sur l'hôte.
- **Écran du navigateur qui saccade ou se fige** : depuis le 2026-12-19, les images sont décodées hors du fil principal et seule la plus récente est affichée ; une coupure du flux est suivie de reconnexions automatiques espacées de 1 s, 2 s, 4 s… jusqu'à 15 s. Si l'écran reste noir, vérifiez que l'ordinateur du Dot est démarré.

Procédure de test complète : `docs/Nevadots/COMPUTERS.md`.

## 15. Journal : quoi regarder

```sh
journalctl -u <service> -f
journalctl -u <service> --since '30 min ago' | grep -iE 'error|warn|origin|quarantine|corrompue|model'
```

Au démarrage : `NevaDots template listening on …` (le serveur écoute), `[corpus] RAG configuré/désactivé`, `[model] appels annexes : …` (si `AGENT_AUX_*`), `[followups] activé|désactivé`, `[model] bascule TTFT …`, `SECRETS_KEY is not set: …`, `Attachments: N fichier(s) orphelin(s) …`, et `[CopilotKit Runtime] telemetry enabled` tant que la télémétrie n'est pas coupée. En fonctionnement : `[model] HTTP <statut> — relance n/2 …`, `[followups] <Dot>: N suggestion(s)|aucune` (sans texte), `[corpus] …` (dont `prefetch hit`), `SqliteAgentRunner: persistance du thread … échouée`. Ne copiez jamais de secret dans un ticket de debug.

## À retenir

- Le serveur refuse de démarrer sans `ADMIN_MASTER_PASSWORD` ; une migration en échec ou une `SECRETS_KEY` absente avec des secrets legacy provoquent une boucle de restart.
- « Thread already running » = deux runs sur le même thread ; rechargez, puis redémarrez si le run est zombie. Les tâches planifiées attendent désormais que la conversation soit libre.
- 429/5xx passagers relancés 2 fois automatiquement ; un flux muet 5 min est coupé (« continue » pour reprendre).
- Ordinateurs des Dots : LAN injoignable = pare-feu voulu ; écran perdu = `COMPUTER_NETWORK` non vide.
- Les messages du modèle sont classés par statut HTTP : 402/403 = crédit, 401 = clé, 404 = modèle, 429 = débit, timeout/réseau = transport.
- Le local n'est diagnostiqué que sur un loopback littéral ; pas de bascule TTFT pour un backend local.
- Une tâche planifiée silencieuse : vérifier `paused`, `researchAllowed`, `nextRunAt`, `failCount` (backoff) et le bail de 180 s.
- Aucune suggestion : vérifier `FOLLOWUPS_ENABLED`, `[followups]` dans le journal, la longueur du tour (≥ 200 car.) et un modèle annexe sans réflexion (sortie tronquée = aucune suggestion).
- Base et pièces jointes forment un couple ; `SECRETS_KEY` perdue = secrets à ressaisir, sans exception.
