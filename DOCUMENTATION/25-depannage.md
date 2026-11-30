# Dépannage

Ce document part du symptôme. Chaque entrée donne la cause probable, le correctif et une commande de diagnostic. Les messages cités sont ceux du code, en français ou en anglais selon la source. Si un symptôme n'est pas listé, la table de correspondance des erreurs modèle (`src/server/model-errors.ts`) et le journal serveur sont les deux premiers endroits à consulter.

Conventions : `<service>` = nom de votre unité systemd (ou `app` pour Compose) ; `<APP_DIR>` = dossier d'installation ; `<DB>` = `$DATABASE_PATH` (défaut `data/opendots.sqlite`).

## Tableau de correspondance rapide

| Symptôme | Cause probable | Correctif | Commande |
| --- | --- | --- | --- |
| Le serveur ne démarre pas | `ADMIN_MASTER_PASSWORD` absent | Renseigner `.env`, redémarrer | `journalctl -u <service> -n 40` |
| Le serveur boucle au restart | Migration en échec / `SECRETS_KEY` absente avec secrets legacy | Restaurer la base, fournir la clé | `journalctl -u <service> -n 80` |
| 401 « Authentication required » partout | Session expirée (24 h) ou cookie non envoyé | Se reconnecter ; vérifier origine/TLS | `curl -i http://127.0.0.1:4310/api/state` |
| Redirection infinie vers `/login` | `APP_ORIGIN` faux ou cookie `Secure` sur HTTP | Corriger l'origine, servir en HTTPS | `curl -I -H 'Origin: https://<domaine>' …` |
| 403 « Unrecognized host » | `Host` non autorisé | Ajouter l'hôte à `APP_ORIGIN` | idem |
| 403 « Cross-origin requests are not allowed » | Origine absente de `APP_ORIGIN` | Compléter `APP_ORIGIN` | `journalctl -u <service> \| grep '\[origin\]'` |
| 429 « Too many requests » | Rate-limit API ou bucket auth (5/min) | Attendre, ajuster `RATE_LIMIT_PER_MIN` | `grep 429` dans le journal |
| 413 à l'envoi d'un fichier | > 50 Mo, > 20 fichiers ou corps > 60 Mo | Réduire la taille | — |
| Le tour n'aboutit jamais | Contexte dépassé, plafond de tours/coût/temps | Compacter, augmenter le plafond, découper | journal + panneau raisonnement |
| « Thread already running » | Deux runs simultanés sur la même conversation | Attendre, recharger, redémarrer | — |
| Modèle local 503 / 404 / muet | Serveur arrêté, modèle en chargement, alias inconnu | Démarrer le serveur, vérifier l'alias | `curl -s http://127.0.0.1:8080/v1/models` |
| 401/403 provider | Clé invalide, crédit épuisé, quota | Corriger la clé ou changer de modèle | Réglages → API et Modèles |
| « Coût inconnu » (`~`) | Modèle absent de la table de prix | Ajouter le tarif dans `pricing.ts` | `src/shared/pricing.ts` |
| Contexte plein | Fenêtre du modèle atteinte | Compacter, réduire les outils, monter `contextBudget` | — |
| Page blanche / assets 401 | Sans session, le statique est bloqué | Se connecter ; vérifier le cookie | `curl -I /assets/…` |
| Voix muette | Pas de clé/modèle voix, HTTP provider, micro refusé | Configurer la voix, HTTPS, autoriser le micro | journal |
| Tâche planifiée qui ne part pas | Compte en pause, recherche coupée, cron invalide | Réactiver, vérifier `nextRunAt` | `sqlite3 <DB> "SELECT …"` |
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

Un tour peut se terminer par un `RUN_ERROR` explicite ; il ne doit plus rester bloqué sur « Travail en cours ». Trois plafonds produisent un message dédié (`dot-agent.ts:262-282`) :

| Message | Plafond | Réglage |
| --- | --- | --- |
| « Ce tour a atteint la limite de temps (…) » | 60 min par défaut | `AGENT_TURN_TIMEOUT_MS` |
| « Ce tour a dépassé la limite de coût (…) » | 1 $ par défaut | `AGENT_MAX_TURN_COST_USD` |
| « Ce tour a atteint la limite de tours de modèle » | 200 itérations | `AGENT_MAX_ITERATIONS` |

Correctifs :

- **Temps** : découper la demande ; un modèle local lent sur CPU atteint facilement 60 min sur une grosse tâche.
- **Coût** : passer à `10.00` pour une heure de travail agentique sur un modèle bon marché (le plafond de 1 $ est atteint après ~50-80 tours d'outils sur un contexte 32-64K, `.env.example:29-32`). Attention : ce plafond protège votre portefeuille, ne le montez pas sans raison.
- **Tours** : le modèle boucle (outil qui échoue et se répète). Regardez les étapes dans le fil ; corrigez l'outil ou le prompt du Dot.

Diagnostic :

```sh
journalctl -u <service> -n 200 | grep -E 'turn cost limit|iteration|timeout'
```

### 2.1 « Le modèle n'a produit aucune réponse »

Message de `EMPTY_RESPONSE_MESSAGE` (`model-errors.ts:7-8`). Le provider a répondu 200 avec un contenu vide. Causes : modèle qui ne sait pas produire de texte sans appel d'outil, réponse coupée par un proxy, mauvais modèle dans le sélecteur. Correctif : changer de modèle, réessayer, vérifier les logs du provider.

### 2.2 « Thread already running »

Vient du runner CopilotKit (`InMemoryAgentRunner`, dont hérite `SqliteAgentRunner`) : un second run démarre sur un thread dont le run précédent est encore marqué actif, et la politique par défaut est de lever (`node_modules/@copilotkit/runtime/.../in-memory.mjs` : `onConcurrentRun ?? "throw"`). NevaDots ne surcharge pas cette politique (`sqlite-runner.ts:56-57` : `super()` sans options).

Déclencheurs : double envoi, deux onglets sur la même conversation, run bloqué côté fournisseur.

Correctifs, dans l'ordre :

1. attendre la fin du run visible (ou cliquer « Arrêter ») ;
2. recharger la page (le client se reconnecte et reçoit un `MESSAGES_SNAPSHOT`) ;
3. si le run est réellement zombie, redémarrer le serveur : l'état `isRunning` est en mémoire, un restart le réinitialise et les conversations sont rechargées depuis SQLite.

```sh
sudo systemctl restart <service>
```

Ne lancez pas deux tours sur la même conversation depuis deux appareils : c'est le cas d'usage qui produit cette erreur.

## 3. Modèle local : 503, 404, ou aucune réponse

NevaDots ne diagnostique le local que si la cible est un loopback littéral (`localhost`, `127.0.0.1`, `::1` — `dot-agent.ts:937-946`). Une `baseUrl` en IP LAN (`192.168.x.x`) ne bénéficie pas de ces messages.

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

Points connus : **pas de bascule TTFT vers un modèle de repli pour un backend local** (`dot-agent.ts:1039-1047`) — un pré-remplissage CPU lent est normal et un modèle cloud de repli n'existe pas sur llama.cpp (404 garanti) ; le **nom du modèle est déclaratif** côté llama.cpp (le serveur sert le GGUF branché quel que soit le nom, `providers.ts:126-138`), donc un alias faux « marche » jusqu'à ce qu'un routeur le refuse ; les **outils** ne sont restreints que si LiteLLM annonce explicitement l'absence de `supports_function_calling` (`model-capabilities.ts:1-6`), sinon un llama.cpp basique répond sans outils.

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

Le mécanisme de compaction existe pourtant : déclenchement à 50 % de l'espace utilisable, conservation des 20 % récents, archivage du « torse » et résumé (`context-compaction.ts:39-46`). Il ne se déclenche pas si :

- le Dot a un `contextBudget` trop petit pour la réserve prompt + outils (`compactionBudgets` retourne `null` si `usable <= 0`) ;
- le transcript est sous le plancher de 2 000 tokens (`MIN_COMPACT_TRIGGER_TOKENS`) ;
- la stratégie du Dot est `native` et le provider ne compacte pas.

Correctifs, par ordre d'efficacité : passer le Dot à `contextBudget` 32 768 (les paliers 8K/16K ne sont plus proposés, `workspace.ts:107-109`) ; désactiver les outils du Dot (chaque schéma coûte ~120 tokens de réserve, `TOOL_SCHEMA_OVERHEAD_TOKENS`) ; démarrer une nouvelle conversation ; relire un contenu archivé avec `read_omitted_content` au lieu de le réinjecter.

## 7. Page blanche, assets 401, boucle de connexion

Sans session valide, le serveur ne sert **que** `/login`, `/reset`, `/bootstrap`, `/health`, le logo, les polices et l'API (`createStaticGate`, `app.ts:155-185`). Une navigation sans session est redirigée vers `/login` ; une sous-ressource reçoit 401.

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

Le runner interroge la base **toutes les secondes** (`runner.ts:29-33`). Une tâche due est ignorée si : le compte est en pause (`settings.paused`) ; la recherche est coupée pour ce compte (`!settings.researchAllowed`, `store.ts:605-617`) ; le cron est invalide (400 à la planification) ; l'intervalle est < 60 s (`app.ts:31`) ; la tâche est `interrupted` (jamais rejouée) ; un backoff est actif (2^n minutes après le 2e échec, plafond 24 h, `store.ts:699-720`).

Diagnostic :

```sh
sqlite3 <DB> "SELECT id, status, intervalSeconds, cron, timezone, nextRunAt, lastStatus, lastError, failCount FROM tasks ORDER BY createdAt DESC LIMIT 10;"
```

À connaître : un retard > 10 min s'exécute quand même avec `lastStatus = 'late'` (`store.ts:619-636`) ; le bail est de 180 s, donc un process mort laisse la tâche `interrupted` au tick suivant ; une one-shot en échec passe à `failed`, une récurrente reste `completed` avec un `nextRunAt` futur. « Resume schedule » recalcule l'échéance sans lancer de run.

## 10. OAuth en échec

Voir le tableau complet dans [18 — Comptes et OAuth](18-comptes-oauth.md). Les trois causes les plus fréquentes : `OAUTH_PUBLIC_ORIGIN` absent derrière un proxy → `redirect_uri_mismatch` ; variables `*_CLIENT_ID`/`*_CLIENT_SECRET` absentes → le bouton « Connecter » n'apparaît pas ; autorisation révoquée chez le fournisseur → `needsReauth`, bouton « Reconnecter ».

## 11. Disque plein et RAM saturée

### 11.1 Disque

```sh
du -sh data/* | sort -h
df -h .
```

Ce qui grossit : `data/attachments/` (fichiers et fichiers générés ; les orphelins > 7 jours sont purgés au démarrage, `index.ts:268-274`, mais un fichier rattaché ne l'est jamais) ; `data/opendots.sqlite-wal` (gros si le checkpoint ne passe pas, résorbé par un redémarrage propre) ; `data/session-brains/` (plafond disque 5 GiB par défaut, `SESSION_BRAIN_DISK_BYTES`, éviction des plus anciens, `session-brain.ts:466-494`) ; `data/skills/`.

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

Chaque store ouvre la base avec `PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000;` (`store.ts:94`, `sqlite-runner.ts:64`) : une écriture concurrente attend 5 s puis échoue. Causes : `sqlite3` en écriture lancé à la main pendant que le service tourne, sauvegarde qui copie le fichier sans l'API de backup, disque lent/NFS.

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

La valeur n'est pas perdue : elle est copiée dans `settings_quarantine` (append-only, avec date et raison), puis les réglages repartent des défauts (`store.ts:300-358`). Récupération :

```sh
sqlite3 <DB> "SELECT id, datetime(quarantinedAt/1000,'unixepoch'), reason, substr(value,1,200) FROM settings_quarantine ORDER BY id DESC;"
```

Corrigez le JSON à la main puis réinjectez-le dans `settings` pour le compte concerné, service arrêté.

### 12.3 Conversations ignorées au boot

`SqliteAgentRunner` journalise `N ligne(s) corrompue(s) ignorée(s) au boot (conservées en DB pour restauration manuelle)` (`sqlite-runner.ts:150-153`). Les lignes ne sont pas supprimées : inspectez `runner_threads.messages` et `runner_runs.events` (JSON) pour réparer ou exporter.

### 12.4 Tous les secrets illisibles

Symptôme : providers « non configuré », comptes externes en `needsReauth`, tokens MCP disparus — après un redémarrage ou une restauration. Cause : `SECRETS_KEY` différente de celle qui a scellé les valeurs ; `decryptSecret` jette et les stores renvoient `undefined`. Correctif : remettre la clé d'origine ; si elle est perdue, ressaisir les secrets. Aucune récupération possible.

## 13. Pièces jointes : 404 et uploads

- **404 au téléchargement** : la pièce existe sur disque sans ligne `attachment_users` pour votre compte, ou l'inverse. Restaurez base et fichiers **ensemble** ([21](21-sauvegarde.md)).
- **413** : > 50 Mo par fichier, > 20 fichiers, ou corps > 60 Mo (`attachment-routes.ts:12-14`, `app.ts:264-276`).
- **Type dégradé** : magic bytes incohérents → catégorie `other` (`magic-bytes.ts`) ; un faux `.pdf` n'est pas traité par les outils PDF.
- **Outils PDF absents** : `pdfcraft-cli` / `ocrmypdf` non installés → les outils ne se branchent pas, sans crash (`which pdfcraft-cli ocrmypdf`).

## 14. Journal : quoi regarder

```sh
journalctl -u <service> -f
journalctl -u <service> --since '30 min ago' | grep -iE 'error|warn|origin|quarantine|corrompue|model'
```

Au démarrage : `NevaDots template listening on …` (le serveur écoute), `[corpus] RAG configuré/désactivé`, `[model] bascule TTFT …`, `SECRETS_KEY is not set: …`, `Attachments: N fichier(s) orphelin(s) …`. Ne copiez jamais de secret dans un ticket de debug.

## À retenir

- Le serveur refuse de démarrer sans `ADMIN_MASTER_PASSWORD` ; une migration en échec ou une `SECRETS_KEY` absente avec des secrets legacy provoquent une boucle de restart.
- « Thread already running » = deux runs sur le même thread ; rechargez, puis redémarrez si le run est zombie.
- Les messages du modèle sont classés par statut HTTP : 402/403 = crédit, 401 = clé, 404 = modèle, 429 = débit, timeout/réseau = transport.
- Le local n'est diagnostiqué que sur un loopback littéral ; pas de bascule TTFT pour un backend local.
- Une tâche planifiée silencieuse : vérifier `paused`, `researchAllowed`, `nextRunAt`, `failCount` (backoff) et le bail de 180 s.
- Base et pièces jointes forment un couple ; `SECRETS_KEY` perdue = secrets à ressaisir, sans exception.
