# Mettre à jour NevaDots

Une mise à jour NevaDots se fait en quatre temps : récupérer le code, installer les dépendances exactes, construire, redémarrer. Les migrations SQLite s'appliquent **au démarrage** du serveur, pas pendant le build. Comprendre cette distinction évite les deux erreurs classiques : croire qu'un `npm run build` déploie, et croire qu'un `git pull` suffit.

Références : `package.json` (scripts, moteur Node), `src/server/index.ts` (démarrage), `src/server/store.ts` et `src/server/workspace.ts` (migrations), `src/server/sqlite-runner.ts`, `src/server/auth-store.ts`, `.github/workflows/ci.yml` (pipeline de référence).

Version de référence : ce document décrit le dépôt au commit sur lequel il a été rédigé. Avant une mise à jour, relevez le vôtre (`git log -1 --oneline`) : en cas de doute, le code fait foi.

## 1. Le modèle de déploiement

```
src/  ──vite build──►  dist/client/      (SPA)
src/  ──tsc -p tsconfig.server.json──►  dist/server/  (serveur, browser, shared)
                                          └─ point d'entrée : dist/server/server/index.js
```

- `npm run build` = `vite build` + `node scripts/optimize-avatars.mjs` + `tsc -p tsconfig.server.json` (`package.json:12`).
- `npm start` exécute **le JavaScript compilé** : `node --env-file-if-exists=.env dist/server/server/index.js` (`package.json:14`).
- `npm run dev` exécute TypeScript via `tsx --watch` et Vite en parallèle (`package.json:11`).

Conséquences :

1. **Le code serveur n'est rechargé qu'au redémarrage.** Un build à chaud remplace les fichiers de `dist/`, mais le process Node en cours garde l'ancien code en mémoire. Il faut `systemctl restart` (ou, en Docker, reconstruire l'image puis `docker compose up -d`, §7).
2. **`.env` n'est lu qu'au démarrage** (`--env-file-if-exists`). Changer une variable sans redémarrer ne fait rien.
3. **`git pull` ne déploie rien** : ni build, ni restart.
4. **`npm run build` seul ne déploie rien** : le process tourne toujours sur l'ancien bundle.

## 2. Procédure standard

### 2.1 Se placer sur la bonne version

```sh
cd <APP_DIR>
git status                       # doit être propre ; sinon stash ou commit
git fetch --all --tags
git log --oneline -5             # noter le commit actuel pour le rollback
git checkout <tag-ou-branche>
```

Notez le commit de départ : c'est votre point de retour (§6).

### 2.2 Installer les dépendances exactes

```sh
npm ci
```

`npm ci` (et non `npm install`) installe strictement le `package-lock.json` : pas de résolution opportuniste, pas de dérive de version. Node **≥ 24** est requis (`engines`, `package.json:87-89`) — `node:sqlite` n'existe pas avant.

### 2.3 Vérifier avant de construire

Reproduisez le pipeline CI (`.github/workflows/ci.yml`) :

```sh
npm run check-format
npm run lint
npm run typecheck
npm test
npm run build
```

Pourquoi cet ordre : `check-format` et `lint` échouent vite sur une erreur de style, `typecheck` attrape les contrats cassés, `npm test` couvre l'ensemble des suites Vitest (179 fichiers de test au 2026-12-20), `build` est le dernier verrou (il inclut un `tsc` séparé pour le serveur, avec un `rootDir` différent — une erreur qui passe en `tsc --noEmit` peut échouer ici).

Un raccourci `npm run build:fast` existe (sans l'optimisation des avatars) : utile en dev, pas pour une mise en production.

### 2.4 Construire

```sh
npm run build
```

Vérifiez que la sortie contient bien `dist/client/index.html` et `dist/server/server/index.js`.

### 2.5 Redémarrer

```sh
sudo systemctl restart <service>          # déploiement systemd
# ou
docker compose up -d --build app          # déploiement Docker
```

Le redémarrage est le moment où les migrations s'exécutent. Surveillez les premières lignes du journal :

```sh
journalctl -u <service> -n 60 --no-pager
```

Vous devez voir la ligne d'écoute (`NevaDots template listening on …`). Toute exception avant cette ligne signifie un échec de migration ou de configuration (§3).

### 2.6 Vérifier après mise à jour

```sh
curl -fsS http://127.0.0.1:4310/health     # {"status":"ok"}
```

Puis, dans l'app :

1. **Connexion** avec un compte existant (vérifie la table `users` et les sessions) ;
2. **Une conversation ancienne** s'ouvre avec son historique (vérifie `runner_threads`) ;
3. **Un tour de chat** aboutit (vérifie les clés providers et `SECRETS_KEY`) ;
4. **Une pièce jointe** se télécharge (vérifie `data/attachments` et `attachment_users`) ;
5. **Une tâche planifiée** affiche un `nextRunAt` (vérifie les colonnes `cron`/`timezone`) ;
6. **Un compte externe** n'est pas marqué « Reconnecter » (vérifie les tokens chiffrés) ;
7. **Le journal de démarrage** ne contient pas `telemetry enabled` si vous avez coupé la télémétrie, affiche `[followups] activé|désactivé` et `[model] appels annexes : …` si vous avez réglé `AGENT_AUX_*` ;
8. **Un Dot avec ordinateur** affiche encore écran, terminal et navigateur (vérifie `COMPUTER_NETWORK` vide et le pare-feu en déploiement hôte) ;
9. **Questions de suivi** : après une réponse texte assez longue, le journal affiche `[followups] <Dot>: N suggestion(s)` ou `aucune` quand `FOLLOWUPS_ENABLED` est actif ; `FOLLOWUPS_ENABLED=0` doit afficher `[followups] désactivé` et la route `GET /api/conversations/<id>/followups` renvoyer `enabled:false`.

Si un de ces points échoue, traitez-le comme un échec de mise à jour, pas comme un bug isolé.

## 3. Migrations SQLite : comment elles s'appliquent

Il n'y a **pas de dossier de migrations versionnées** ni d'outil type Prisma. Chaque store migre son schéma dans son constructeur, au démarrage :

| Store | Fichier | Ce qu'il fait |
| --- | --- | --- |
| `Store` | `store.ts:85-214` | tables `settings`, `tasks`, `runs`, `events`, `memories`, `usage`, `feedback`… puis colonnes ajoutées |
| `WorkspaceStore` | `workspace.ts:58-171` | `spaces`, `dots`, `thread_bindings`, `calls`, `captures`, `app_config`, `dot_spaces`… |
| `AuthStore` | `auth-store.ts:133-160` | `users`, `sessions`, `password_resets`, `auth_audit`, colonnes de limites |
| `SqliteAgentRunner` | `sqlite-runner.ts:56-96` | `runner_runs`, `runner_threads` |

Les patterns employés :

- `CREATE TABLE IF NOT EXISTS` — idempotent par nature.
- `ALTER TABLE … ADD COLUMN` gardé par `PRAGMA table_info` — ajouté une seule fois.
- Quelques `ALTER TABLE … ADD COLUMN` dans un `try/catch` qui ignore « colonne déjà présente » (`store.ts:122-151`).
- **Reconstructions transactionnelles** quand la clé primaire change : `settings` singleton → une ligne par compte (`store.ts:168-180`), `app_config` `(key)` → `(user_id, key)` (`workspace.ts:117-131`), `dot_spaces` créée depuis `dots` (`workspace.ts:132-144`). Chacune est en `BEGIN … COMMIT` et **copie** les données avant de renommer — jamais de `DROP` sec.
- **Réécritures de données** : `UPDATE dots SET contextBudget=32768 WHERE contextBudget IN (8192,16384)` (`workspace.ts:114-116`) — les anciens paliers ne sont plus proposés.

Migrations ajoutées le 2026-12-19 et le 2026-12-20 :

- `dots.auxModel` (`TEXT`, `workspace.ts:95`) : réglage « Appels annexes » du Dot. Ajout de colonne seulement : un rollback de code reste possible, la colonne est ignorée par l'ancien code.
- `thread_followups` (`workspace.ts:80`) : table des suggestions de suivi, clé primaire composite `(threadId, user_id)`, créée avec `CREATE TABLE IF NOT EXISTS` (aucune reprise de données ; un code antérieur ignore simplement cette table).
- Aucun changement de schéma pour le runner : seule la façon d'écrire change (append-only). Un rollback vers un code antérieur au 2026-12-19 refait l'ancienne réécriture complète depuis la mémoire au premier run d'une conversation, et peut alors perdre les runs anciens d'une longue conversation. Sauvegardez la base avant un tel rollback.

### Ce qui se passe si une migration échoue

Le constructeur du store s'exécute dans `index.ts` sans `try/catch` (`index.ts:35-42`). Une exception — disque plein, base verrouillée au-delà de `busy_timeout`, schéma inattendu — **fait sortir le process**. Sous systemd, il redémarre en boucle ; sous Docker, le conteneur reste en `restarting`. Le journal montre l'erreur SQL.

Cas particulier, volontairement fail-closed : si des secrets au format legacy existent et que `SECRETS_KEY` est absente, la migration des tokens MCP jette (`ConnectionStore.migrateTokens`, `connection-store.ts:175-193`). Le serveur refuse de démarrer tant que la clé n'est pas fournie.

**Règle** : sauvegardez la base **avant** chaque mise à jour qui touche au schéma. Voir [21 — Sauvegarde](21-sauvegarde.md).

## 4. Points d'attention selon la version

- **Ajout de colonnes** : rétro-compatible (l'ancien code ignore les colonnes inconnues), mais le nouveau code exige les siennes — ne restez pas sur un binaire ancien avec une base migrée.
- **Reconstruction de `settings`/`app_config`** : non rétro-compatible. Un rollback de code après cette migration exige une restauration de base.
- **`contextBudget` 8K/16K → 32K** : irréversible (l'information d'origine n'est pas conservée). Impact : les Dots concernés consomment plus de contexte.
- **`SECRETS_KEY`** : si elle est ajoutée pour la première fois lors de cette mise à jour, les anciens secrets `enc1:` sont re-scellés en `enc2` au boot. Faites-le avec la base sauvegardée.
- **Node** : une montée de version majeure de Node (ex. 24 → 26) doit être testée ; `node:sqlite` évolue.

## 5. Vérification complète (rappel)

Le dépôt définit la vérité dans `package.json` :

| Commande | Rôle |
| --- | --- |
| `npm run check-format` | Prettier en mode vérification (singleQuote, trailingComma all) |
| `npm run lint` | ESLint sur `src`, `tests`, `vite.config.ts` |
| `npm run typecheck` | `tsc --noEmit` (client + serveur + tests) |
| `npm test` | Vitest, `DO_NOT_TRACK=1` forcé |
| `npm run build` | Vite + avatars + `tsc -p tsconfig.server.json` |

La CI exécute exactement ces cinq commandes sur Node 24 (`.github/workflows/ci.yml`). Si l'une échoue en local, elle échouera en CI : ne déployez pas « en espérant ».

Note : `npm run lint` peut signaler des erreurs pré-existantes hors de votre périmètre. Vérifiez si l'erreur vient de votre changement avant de bloquer la mise à jour.

## 6. Rollback

### 6.1 Rollback code seul (rapide)

```sh
git checkout <commit-précédent>
npm ci
npm run build
sudo systemctl restart <service>
```

Fonctionne si la mise à jour n'a fait qu'**ajouter** des colonnes/tables. Le schéma plus récent est toléré par l'ancien code.

### 6.2 Rollback code + base (sûr)

Obligatoire si la mise à jour a reconstruit `settings`, `app_config` ou `dot_spaces`, ou si vous constatez des données incohérentes.

```sh
sudo systemctl stop <service>
cp -a data data.rollback-backup          # état courant, pour analyse
rm -f data/opendots.sqlite data/opendots.sqlite-wal data/opendots.sqlite-shm
cp -a <sauvegarde-avant-MA>/opendots.sqlite data/opendots.sqlite
rsync -a <sauvegarde-avant-MA>/attachments/ data/attachments/
git checkout <commit-précédent>
npm ci && npm run build
sudo systemctl start <service>
curl -fsS http://127.0.0.1:4310/health
```

### 6.3 Tableau de décision

| Situation | Rollback code | Restauration base |
| --- | --- | --- |
| Erreur de build / typecheck | oui | non |
| Régression fonctionnelle sans migration | oui | non |
| Migration ajout de colonnes seulement | oui | non (mais possible) |
| Migration reconstructrice (`settings`, `app_config`) | oui | **oui** |
| Données corrompues après MA | oui | **oui** |
| Migration échouée au boot (process en boucle) | oui | oui si la base est touchée |

## 7. Cas Docker

L'image embarque le build : il faut **reconstruire l'image**, pas seulement redémarrer le conteneur.

```sh
git checkout <tag>
docker compose build app
docker compose up -d app
docker compose logs -f app | head -40
```

Le volume `opendots-data` (monté sur `/data`, `DATABASE_PATH=/data/opendots.sqlite` par le `Dockerfile:12`) survit à la reconstruction. Depuis le 2026-12-19, le `compose.yml` du dépôt transmet `ADMIN_MASTER_PASSWORD` (et fait échouer `docker compose up` si elle manque dans `.env`) ainsi que `SECRETS_KEY` ; `OWNER_TOKEN` n'est plus exigé. Si vous aviez un override qui les ajoutait, il reste compatible. Le service navigateur reçoit aussi `BROWSER_CONCURRENCY`, `BROWSER_QUEUE_MAX` et `BROWSER_QUEUE_TIMEOUT_MS` (voir [20 — Sécurité](20-securite.md) et [24 — Docker](24-deploiement-docker.md)).

Rappel : l'image **n'embarque pas** les binaires PDF (`pdfcraft-cli`, `ocrmypdf`). En Docker, `read_pdf`, `pdf_edit` et `pdf_ocr` ne se branchent pas — dégradation propre, pas de crash.

## 8. Cas développement

```sh
npm run dev
```

- Vite sert le client sur 5173 et proxy `/api` vers 4310.
- Le serveur tourne via `tsx --watch` : il redémarre à chaque modification de fichier serveur.
- Les migrations s'exécutent à chaque redémarrage du watcher — elles sont idempotentes, c'est sans risque.
- `npm run browser` lance le service de lecture web séparé (port 4311).

Ne testez pas une migration destructive en développement sur la base de production : utilisez `DATABASE_PATH=/tmp/nevadots-dev.sqlite`.

## 9. Journal des vérifications post-MA

Gardez une trace datée de chaque mise à jour :

```
Date :
Commit avant / après :
npm ci : ok
check-format / lint / typecheck / test / build : ok
Redémarrage : ok (heure)
/health : ok
Connexion : ok
Tour de chat : ok
Pièce jointe : ok
Tâche planifiée : ok
Compte externe : ok
Télémétrie coupée (journal) : ok
Ordinateur d'un Dot (écran, terminal) : ok
Sauvegarde prise avant MA : <chemin>
```

C'est ce qui permet, six mois plus tard, de savoir quelle version a introduit une régression — et de restaurer la bonne sauvegarde.

## À retenir

- `git pull` + `npm run build` ne déploient rien : le serveur tourne sur le code chargé au dernier **redémarrage**, et `.env` n'est lu qu'au démarrage.
- Toujours `npm ci`, jamais `npm install` en production ; Node ≥ 24 obligatoire.
- Les migrations s'exécutent dans les constructeurs de stores au boot ; une migration qui échoue empêche le démarrage (boucle de restart), d'où la sauvegarde préalable.
- Pipeline de vérité : `check-format`, `lint`, `typecheck`, `test`, `build` — les cinq, comme la CI.
- Rollback : code seul si seules des colonnes ont été ajoutées ; code + restauration de base si `settings`, `app_config` ou `dot_spaces` ont été reconstruits.
- En Docker, reconstruire l'image ; `compose.yml` exige `ADMIN_MASTER_PASSWORD` et transmet `SECRETS_KEY` depuis `.env`.
- Mise à jour vers le code du 2026-12-19 : colonne `dots.auxModel` ajoutée au boot ; en déploiement hôte, installer aussi le pare-feu des ordinateurs ([23 — systemd](23-deploiement-systemd.md), [20 — Sécurité](20-securite.md)).
