# Sauvegarde et restauration

NevaDots tient dans un fichier SQLite plus quelques dossiers. Bien sauvegardé, il se restaure en dix minutes ; mal sauvegardé (base seule, sans pièces jointes, sans `SECRETS_KEY`), il se restaure en apparence puis casse silencieusement. Ce document donne l'inventaire exact, la procédure à chaud, la fréquence, le chiffrement et la restauration pas à pas.

Références : `src/server/index.ts` (chemins, arrêt propre), `src/server/store.ts` et `src/server/workspace.ts` (schéma et migrations), `src/server/attachment-routes.ts` (stockage des pièces jointes), `.env.example` (`DATABASE_PATH`, `ATTACHMENTS_DIR`).

## 1. Ce qu'il faut sauvegarder

| Chemin                                        | Contenu                                                                                                                                                                                                                                                                                                      | Critique                                      |
| --------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------- |
| `data/opendots.sqlite` (ou `$DATABASE_PATH`)  | comptes, sessions, audit, espaces, Dots, conversations (`runner_threads`, `runner_runs`), suggestions de suivi (`thread_followups`), pages, mémoires du compte et de projet, tâches planifiées, consommation, avis, connexions MCP, config par compte (dont credentials chiffrés), ordinateurs (métadonnées) | **oui**                                       |
| `data/opendots.sqlite-wal` et `-shm`          | journal WAL et index partagé                                                                                                                                                                                                                                                                                 | **oui si copie à chaud**                      |
| `data/attachments/` (`$ATTACHMENTS_DIR`)      | pièces jointes et fichiers générés : `<uuid>/file` + `<uuid>/meta.json`                                                                                                                                                                                                                                      | **oui**                                       |
| `data/session-brains/` (`$SESSION_BRAIN_DIR`) | notes par conversation (Brotli)                                                                                                                                                                                                                                                                              | oui, pour ne pas perdre la mémoire de session |
| `data/skills/` (`$SKILLS_DIR`)                | bibliothèque locale de skills                                                                                                                                                                                                                                                                                | oui si vous l'avez enrichie                   |
| `.env`                                        | `SECRETS_KEY`, `ADMIN_MASTER_PASSWORD`, clés providers, clients OAuth, tokens superviseur                                                                                                                                                                                                                    | **oui, chiffré**                              |
| `public/dots/`                                | avatars animés (Raven 2026 suivi et poussé ; anciens dossiers `leo/sam/aline` locaux déconnectés)                                                                                                                                                                                                            | oui si vous tenez à vos avatars               |
| volumes Docker des ordinateurs                | workspace et profils navigateur par Dot                                                                                                                                                                                                                                                                      | selon usage                                   |

Le fichier SQLite contient **tout le contenu applicatif** : conversations, pages, comptes. Il n'est pas chiffré. Voir §5.

Depuis le 2026-12-19, la persistance des conversations est **append-only** : un run terminé est ajouté à `runner_runs`, jamais réécrit. Une longue conversation garde donc tous ses runs en base, même ceux que la mémoire du serveur ne garde plus (100 runs par thread) ; la base grossit en conséquence. Les réglages du modèle annexe d'un Dot sont dans la colonne `dots.auxModel`.

## 2. Ce qui n'est pas dans `data/`

- **Les conteneurs des Dots** : leurs fichiers et profils navigateur vivent dans des volumes Docker nommés, créés par le superviseur OpenBot. Une sauvegarde de `data/` ne les couvre pas. Pour les préserver : `docker volume ls` puis sauvegarde du volume, ou export du workspace depuis l'onglet Fichiers du Dot.
- **Les binaires PDF** (`pdfcraft-cli`, `ocrmypdf`) : installés sur l'hôte, réinstallables.
- **Le pare-feu des ordinateurs** (`/usr/local/sbin/opendots-computers-firewall` et l'unité `opendots-computers-firewall.service`) : copies de `deployment/computers/`, réinstallables depuis le dépôt. Si vous avez adapté l'unité (`COMPUTER_DNS_SERVERS`, `COMPUTER_ALLOW_SHARED_BRIDGE`), sauvegardez votre version ou notez vos valeurs.
- **Le fichier `.env`** : il porte `SECRETS_KEY`, `ADMIN_MASTER_PASSWORD` et vos réglages (télémétrie coupée, `AGENT_AUX_*`, `FOLLOWUPS_ENABLED`…) ; sauvegardez-le à part, chiffré.
- **Les dépendances** (`node_modules`) : `npm ci` les reconstruit.
- **Les builds** (`dist/`) : `npm run build` les reconstruit.

## 3. Sauvegarder à chaud sans corrompre

SQLite en mode WAL : copier uniquement le `.sqlite` pendant que le serveur écrit donne une base **incohérente** (les dernières transactions sont dans le WAL). Trois méthodes correctes, de la plus simple à la plus fine.

### Méthode A — arrêt propre (la plus sûre)

```sh
sudo systemctl stop <service>          # ou docker compose stop app
cp -a data/opendots.sqlite data/opendots.sqlite.bak
cp -a data/opendots.sqlite-wal data/opendots.sqlite-wal.bak 2>/dev/null || true
sudo systemctl start <service>
```

Le `SIGTERM` déclenche l'arrêt propre (`shutdown.ts`) : le runner s'arrête, le serveur ferme, les stores ferment leurs connexions SQLite (SQLite checkpointe alors le WAL). Quelques secondes d'indisponibilité, aucune ambiguïté.

### Méthode B — `sqlite3 .backup` (si le paquet `sqlite3` est installé)

```sh
sqlite3 "file:data/opendots.sqlite?mode=ro" ".backup 'backup/opendots-$(date +%F).sqlite'"
```

`.backup` utilise l'API de sauvegarde en ligne de SQLite : la copie est cohérente même avec des écritures concurrentes. Non vérifié sur votre machine : testez que `sqlite3` est présent et que le fichier produit s'ouvre.

### Méthode C — `VACUUM INTO` via Node

```js
// backup.mjs — copie cohérente sans arrêter le service.
// Usage : node backup.mjs <source.sqlite> <destination.sqlite>
import { DatabaseSync } from 'node:sqlite';
const [source, destination] = process.argv.slice(2);
const db = new DatabaseSync(source, { readOnly: true });
db.exec(`VACUUM INTO '${destination.replaceAll("'", "''")}'`);
db.close();
```

`VACUUM INTO` produit un fichier compacté et cohérent (SQLite ≥ 3.27). Node 24 embarque une version récente, mais **vérifiez sur votre installation** : `node -e "const {DatabaseSync}=require('node:sqlite');console.log(new DatabaseSync(':memory:').prepare('select sqlite_version() v').get())"`.

Les pièces jointes, elles, ne sont pas transactionnelles : sauvegardez `data/attachments` avec `rsync` juste après la copie de la base. Une pièce ajoutée entre les deux copies peut manquer ; une pièce ancienne n'est jamais réécrite (chaque fichier vit dans son dossier UUID, `attachment-routes.ts:150-171`).

## 4. Fréquence recommandée

| Donnée           | Fréquence                      | Rétention                        |
| ---------------- | ------------------------------ | -------------------------------- |
| Base SQLite      | quotidienne                    | 7 quotidiennes + 4 hebdomadaires |
| Pièces jointes   | quotidienne (incrémentale)     | 30 jours                         |
| `session-brains` | hebdomadaire                   | 4                                |
| `.env` et clés   | à chaque changement, hors site | versionné chiffré                |
| Avatars, skills  | à chaque changement            | 2                                |

Une sauvegarde non testée n'est pas une sauvegarde : restaurez-la sur une machine de test au moins une fois par trimestre.

## 5. Chiffrer les sauvegardes

La base contient les conversations **en clair**. Une sauvegarde non chiffrée qui traîne sur un NAS ou un cloud est une fuite de l'intégralité des échanges. Chiffrez le fichier produit, pas le dossier de travail :

```sh
# age (recommandé, clé publique)
age -r <clé-publique-age> -o backup/opendots-$(date +%F).sqlite.age backup/opendots-$(date +%F).sqlite

# ou GPG symétrique
gpg --symmetric --cipher-algo AES256 -o backup/opendots-$(date +%F).sqlite.gpg backup/opendots-$(date +%F).sqlite

# ou OpenSSL
openssl enc -aes-256-cbc -pbkdf2 -salt -in backup/opendots-$(date +%F).sqlite -out backup/opendots-$(date +%F).sqlite.enc
```

Conservez la clé de déchiffrement **ailleurs** que sur le serveur sauvegardé : sinon un vol de machine donne la sauvegarde et la clé.

## 6. Restauration pas à pas

### 6.1 Préparer

```sh
sudo systemctl stop <service>        # ou docker compose stop app
cp -a data data.before-restore       # filet de sécurité
```

### 6.2 Restaurer la base

```sh
rm -f data/opendots.sqlite data/opendots.sqlite-wal data/opendots.sqlite-shm
cp -a /chemin/backup/opendots-<date>.sqlite data/opendots.sqlite
```

Supprimer `-wal` et `-shm` est essentiel : un WAL orphelin appliqué à une base restaurée peut la corrompre ou ressusciter des transactions non voulues.

### 6.3 Restaurer les dossiers

```sh
rsync -a /chemin/backup/attachments/ data/attachments/
rsync -a /chemin/backup/session-brains/ data/session-brains/
rsync -a /chemin/backup/skills/ data/skills/
```

Base et pièces jointes doivent venir **de la même sauvegarde** : la propriété des fichiers est dans la table `attachment_users` (`store.ts:112`), un `file` sans ligne en base répond 404.

### 6.4 Restaurer `.env`

Remettez la **même** `SECRETS_KEY` que celle utilisée lors de la sauvegarde. Une clé différente rend les tokens stockés illisibles (clés providers, MCP, OAuth) : le serveur démarre, mais les comptes externes passent en `needsReauth` et les providers perdent leur clé.

### 6.5 Vérifier

```sh
sudo systemctl start <service>
curl -fsS http://127.0.0.1:4310/health      # {"status":"ok"}
```

Puis, dans l'ordre :

1. connexion avec un compte existant ;
2. ouverture d'une conversation ancienne (les messages doivent être là) ;
3. téléchargement d'une pièce jointe (vérifie la cohérence base ↔ fichiers) ;
4. un tour de chat avec un modèle (vérifie les clés providers) ;
5. un compte externe (vérifie `SECRETS_KEY` et les refresh tokens) ;
6. une tâche planifiée (`nextRunAt` visible, prochain déclenchement).

## 7. Ce qui est irrécupérable

| Perte                                   | Conséquence                                                                                                                                                                                   |
| --------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `SECRETS_KEY`                           | Tous les secrets stockés sont illisibles : ressaisir les clés providers, reconnecter les comptes externes, recréer les tokens MCP. Aucune récupération possible.                              |
| Base sans pièces jointes (ou l'inverse) | Fichiers orphelins ou références mortes ; les conversations restent lisibles, les pièces jointes non.                                                                                         |
| Base seule, sans `.env`                 | Démarrage impossible sans `ADMIN_MASTER_PASSWORD` ; recréez-en un et réinitialisez les comptes en base.                                                                                       |
| `session-brains`                        | Les conversations restent, la mémoire de session est perdue.                                                                                                                                  |
| Volumes Docker des ordinateurs          | Fichiers et sessions navigateur des Dots perdus ; les conversations ne sont pas affectées.                                                                                                    |
| Compte supprimé                         | `platform.deleteUserData` efface Dots, conversations, mémoire, fichiers, ordinateurs, consommation — irréversible, même avec une sauvegarde antérieure si vous ne la restaurez pas en entier. |

## 8. Script d'exemple générique

```sh
#!/usr/bin/env bash
# backup-nevadots.sh — sauvegarde cohérente + chiffrement.
# Placeholders : <APP_DIR>, <DB_PATH>, <BACKUP_DIR>, <AGE_RECIPIENT>.
set -euo pipefail

APP_DIR="<APP_DIR>"                  # ex. /opt/nevadots
DB_PATH="$APP_DIR/<DB_PATH>"         # ex. data/opendots.sqlite
BACKUP_DIR="<BACKUP_DIR>"            # ex. /var/backups/nevadots
STAMP="$(date +%F-%H%M)"
mkdir -p "$BACKUP_DIR"

# 1) Copie cohérente de la base (VACUUM INTO, service en marche)
node "$APP_DIR/backup.mjs" "$DB_PATH" "$BACKUP_DIR/opendots-$STAMP.sqlite"

# 2) Pièces jointes (incrémental, liens durs pour économiser l'espace)
rsync -a --link-dest="$BACKUP_DIR/attachments-latest" \
  "$APP_DIR/data/attachments/" "$BACKUP_DIR/attachments-$STAMP/"
ln -sfn "attachments-$STAMP" "$BACKUP_DIR/attachments-latest"

# 3) Chiffrement du SQLite, suppression du clair
age -r "<AGE_RECIPIENT>" -o "$BACKUP_DIR/opendots-$STAMP.sqlite.age" \
  "$BACKUP_DIR/opendots-$STAMP.sqlite"
shred -u "$BACKUP_DIR/opendots-$STAMP.sqlite" 2>/dev/null || rm -f "$BACKUP_DIR/opendots-$STAMP.sqlite"

# 4) Rotation : garder 14 jours
find "$BACKUP_DIR" -maxdepth 1 -name 'opendots-*.sqlite.age' -mtime +14 -delete
```

Ajoutez la copie hors site (`rclone`, `restic`, `borg`) après l'étape 3. Ne sauvegardez jamais le dossier `data/` **entier** pendant que le serveur tourne : vous y prendriez le WAL dans un état incohérent.

## 9. Tester la restauration

La seule preuve qu'une sauvegarde vaut quelque chose est une restauration réussie. Procédure minimale, une fois par trimestre :

```sh
# Sur une machine de test, pas sur la production
mkdir -p /tmp/restore-test && cd /tmp/restore-test
age -d -i <clé-privée> -o opendots.sqlite /chemin/opendots-<date>.sqlite.age
DATABASE_PATH=/tmp/restore-test/opendots.sqlite \
ADMIN_MASTER_PASSWORD=<temporaire> \
SECRETS_KEY=<celle-de-la-sauvegarde> \
PORT=4399 HOST=127.0.0.1 npm start
curl -fsS http://127.0.0.1:4399/health
```

Connectez-vous, ouvrez une conversation, téléchargez une pièce jointe, puis arrêtez. Si l'un de ces trois points échoue, votre sauvegarde est incomplète : corrigez le script avant la prochaine panne.

## À retenir

- À sauvegarder ensemble : `data/opendots.sqlite` (+ WAL si copie à chaud), `data/attachments`, `data/session-brains`, `data/skills`, `.env` — et les volumes Docker des ordinateurs si vous y tenez.
- À chaud, ne copiez jamais le `.sqlite` seul : arrêt propre, `sqlite3 .backup` ou `VACUUM INTO`. Supprimez `-wal`/`-shm` avant de restaurer.
- Base et pièces jointes forment un couple : la propriété des fichiers est en base (`attachment_users`), une restauration partielle donne des 404.
- `SECRETS_KEY` perdue = secrets irrécupérables. Sauvegardez-la hors du serveur, séparément de la base.
- Chiffrez les sauvegardes : les conversations sont en clair dans SQLite.
- Une sauvegarde non restaurée au moins une fois n'est pas une sauvegarde.
