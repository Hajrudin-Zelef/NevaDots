# Déployer avec Docker

NevaDots fournit une image multi-étapes et deux fichiers Compose : un pour l'application (avec un navigateur optionnel), un pour les ordinateurs par Dot. Ce chapitre décrit ce que fait réellement chaque fichier, les volumes à monter, le proxy à placer devant, et les limites qu'il faut connaître avant de choisir Docker plutôt que systemd.

Deux avertissements d'entrée, tous deux vérifiés dans le dépôt :

1. `compose.yml` **ne passe pas** `ADMIN_MASTER_PASSWORD` ni `SECRETS_KEY` : tel quel, le conteneur applicatif refuse de démarrer. Il faut un override.
2. `compose.yml` exige `OWNER_TOKEN` (`compose.yml:9`) — une variable qui n'authentifie plus rien. Elle satisfait l'interpolation Compose, pas la sécurité.

Les deux sont traités plus bas.

---

## Ce que contient l'image

`Dockerfile` définit trois étapes, toutes basées sur le même digest Debian 12 épinglé (`Dockerfile:4,11,27`) :

| Étape | Rôle | Points notables |
| --- | --- | --- |
| `build` | `npm ci` + `npm run build` | Produit `dist/client` et `dist/server` |
| `app` | Runtime applicatif | `npm ci --omit=dev`, `USER node`, `EXPOSE 4310`, `HEALTHCHECK` sur `/health` |
| `browser` | Microservice navigateur | `npm ci --omit=dev` + `npx playwright install --with-deps chromium` |

L'étape `app` fixe l'environnement (`Dockerfile:12`) :

```
NODE_ENV=production  HOST=0.0.0.0  PORT=4310  DATABASE_PATH=/data/opendots.sqlite
```

`HOST=0.0.0.0` est nécessaire à l'intérieur du conteneur ; l'exposition reste contrôlée par le mapping de ports (`127.0.0.1:4310:4310`, `compose.yml:7`).

Deux choix assumés :

- **Les binaires PDF ne sont pas installés** (`Dockerfile:13-16`). `read_pdf`, `pdf_edit` et `pdf_ocr` ne s'enregistrent pas : dégradation propre, pas de plantage. Si vous en avez besoin, il faut une image dérivée.
- **Le conteneur tourne en `node`**, pas en root (`Dockerfile:21`). Conséquence directe sur les volumes, voir plus bas.

Le `HEALTHCHECK` interroge `/health` toutes les 30 s (`Dockerfile:23-24`), route qui touche réellement SQLite (`app.ts:1108-1116`).

---

## Anatomie de `compose.yml`

```sh
docker compose up --build -d                 # app seule
docker compose --profile browser up --build -d   # app + navigateur
```

| Service | Publication | Réseaux | Particularités |
| --- | --- | --- | --- |
| `app` | `127.0.0.1:4310` | `browser-link`, `app-egress` | `init: true`, `cap_drop: ALL`, `no-new-privileges`, volume `opendots-data:/data`, `restart: unless-stopped` |
| `browser` | aucun port | `browser-link`, `browser-egress` | profil `browser`, rootfs `read_only`, `tmpfs /tmp:256m`, `shm_size: 256mb`, `cap_drop: ALL` |

Détails qui comptent :

- **`browser-link` est `internal: true`** (`compose.yml:66-68`) : l'app joint le navigateur par le nom de service `http://browser:4311` (`compose.yml:33`), et ce réseau n'a **aucune** sortie. Le navigateur sort par `browser-egress`, l'app par `app-egress`. La séparation est nette : un navigateur compromis ne voit pas la base, et l'app ne peut pas atteindre le navigateur depuis Internet.
- **`read_only: true` + `tmpfs`** sur le navigateur : Chromium écrit ses profils dans `/tmp`, jeté à l'arrêt. `shm_size: 256mb` évite les crashs de rendu ; l'app passe déjà `--disable-dev-shm-usage` (`src/browser/index.ts:53`).
- **`init: true`** : un init minimal transmet `SIGTERM` à Node, ce qui déclenche l'arrêt ordonné (8 s de budget, `shutdown.ts:24-30`).
- **`restart: unless-stopped`** : redémarre après plantage, mais respecte un arrêt manuel.

---

## Le trou de configuration à combler

`compose.yml:8-34` transmet beaucoup de variables — dont les `INTELLIGENCE_*`, inertes — mais **pas** les deux variables sans lesquelles rien ne fonctionne :

- `ADMIN_MASTER_PASSWORD` : sans elle, le serveur lève au démarrage (`auth-store.ts:84-90`, `index.ts:32`). Le conteneur s'arrête, `restart: unless-stopped` le relance, boucle.
- `SECRETS_KEY` : sans elle, le serveur démarre mais refuse d'enregistrer la moindre clé de provider (`index.ts:61-71`).

`compose.yml:9` exige par ailleurs `OWNER_TOKEN` (`${OWNER_TOKEN:?Set a 24+ character OWNER_TOKEN in .env}`) : Compose échoue si elle manque, alors que le code ne l'utilise plus que pour relire d'anciens secrets (`secrets.ts:135-144`).

### Override recommandé

Créez `compose.override.yml` (chargé automatiquement par `docker compose up` **sans** `-f`) ou un fichier explicite :

```yaml
# compose.override.yml — non versionné
services:
  app:
    env_file:
      - .env
    environment:
      ADMIN_MASTER_PASSWORD: ${ADMIN_MASTER_PASSWORD:?definir ADMIN_MASTER_PASSWORD}
      SECRETS_KEY: ${SECRETS_KEY:?definir SECRETS_KEY}
      APP_ORIGIN: ${APP_ORIGIN:?definir APP_ORIGIN}
      TRUST_PROXY: 'true'
      ATTACHMENTS_DIR: /data/attachments
      SESSION_BRAIN_DIR: /data/session-brains
      DATABASE_PATH: /data/opendots.sqlite
```

`env_file: .env` fait entrer **toutes** les variables du fichier, sans avoir à les énumérer. `.env` est exclu du contexte de build (`.dockerignore:4-5`) : il n'est jamais copié dans l'image, seulement injecté à l'exécution. C'est le bon comportement.

Gardez `OWNER_TOKEN` vide ou définissez-le à une valeur aléatoire uniquement pour satisfaire l'interpolation : sur une installation neuve, il ne protège rien.

---

## Volumes et persistance

Le volume `opendots-data` est monté sur `/data` (`compose.yml:35-36`). Une seule chose y est écrite **par défaut** : la base SQLite, via `DATABASE_PATH=/data/opendots.sqlite` (`Dockerfile:12`).

Tout le reste a un défaut **relatif au dossier de travail**, donc dans `/app` :

| Chemin | Variable | Défaut | Problème |
| --- | --- | --- | --- |
| Base | `DATABASE_PATH` | `/data/opendots.sqlite` | Correct (absolu) |
| Pièces jointes | `ATTACHMENTS_DIR` | `data/attachments` (`attachment-routes.ts:10-11`) | → `/app/data/attachments` |
| Cerveaux de session | `SESSION_BRAIN_DIR` | `data/session-brains` (`session-brain.ts:100`) | → `/app/data/session-brains` |
| Skills | `SKILLS_DIR` | `data/skills` (`skills-library.ts:266`) | → `/app/data/skills` |

Or `/app` appartient à root (les `COPY` sont faits en root) et le processus tourne en `node` (`Dockerfile:21`) : ces dossiers ne sont **ni persistés ni inscriptibles**. Les pièces jointes uploadées disparaissent au recréation du conteneur, et l'écriture échoue faute de permission.

**Correctif** : redirigez-les vers `/data`, comme dans l'override ci-dessus. Alternative : monter un volume sur `/app/data`.

```yaml
    volumes:
      - opendots-data:/data
      # variante : - opendots-appdata:/app/data
```

### Ce qu'il faut sauvegarder

Un seul volume suffit si vous suivez le correctif :

- `/data/opendots.sqlite` (+ `-wal`, `-shm`) — conversations, comptes, réglages, usage ;
- `/data/attachments` — pièces jointes et fichiers générés ;
- `/data/session-brains` — notes par conversation ;
- **`SECRETS_KEY`**, hors volume : sans elle, les secrets stockés en base sont illisibles.

```sh
docker run --rm -v opendots-data:/data -v "$PWD":/backup alpine \
  tar czf /backup/nevadots-$(date +%F).tar.gz -C /data .
```

Arrêtez l'app avant une sauvegarde à chaud de SQLite, ou utilisez l'API de sauvegarde SQLite : copier un fichier WAL en cours d'écriture peut produire une base incohérente.

### SQLite et systèmes de fichiers

Le volume local Docker convient. **Évitez NFS, SMB ou tout montage réseau** pour `DATABASE_PATH` : le mode WAL de SQLite suppose des verrous et des `mmap` locaux fiables. (Recommandation d'exploitation, non vérifiée dans le dépôt.)

---

## Ordinateurs par Dot

`compose.computers.yml` construit et lance les services OpenBot, épinglés à une révision Git précise (`compose.computers.yml:9,28`).

| Service | Rôle | Exposition |
| --- | --- | --- |
| `computer-image` | Image de base OpenBot (profil `build-computers`) | — |
| `computer-image-dev` | Base + chaîne d'outils (git, python3, ripgrep, jq…) | — |
| `computer-supervisor` | Crée/arrête/liste un conteneur par Dot | `127.0.0.1:4312` → `4300` |

```sh
# 1. construire les deux images, dans cet ordre (l'image dev dérive de la base)
docker compose -f compose.computers.yml build computer-image computer-image-dev

# 2. lancer le superviseur
docker compose -f compose.computers.yml up -d computer-supervisor
```

Puis, côté app hôte : `COMPUTER_SUPERVISOR_URL=http://127.0.0.1:4312`, plus `COMPUTER_SUPERVISOR_TOKEN` et `COMPUTER_TOKEN` identiques à ceux du superviseur.

Ce que fait le superviseur patché (`deployment/computers/README.md:5-11`) :

- **jeton dérivé par Dot** : `HMAC-SHA256(COMPUTER_TOKEN, "opendots-computer:" + dotId)`. Aucun jeton maître, aucune clé de modèle n'entre dans un computer ;
- **plafond CPU** `COMPUTER_CPUS` (2 par défaut) appliqué strictement, refus de démarrer si la valeur est invalide ;
- **plafond RAM** `COMPUTER_MEMORY_BYTES` (2 GiB par défaut) ;
- **logs bornés** à 30 Mo par conteneur (`json-file`, 10m × 3) — sans rotation, un Bot bavard remplit le disque, et overlayfs n'offre pas de quota par conteneur.

### App conteneurisée

Si l'app tourne elle aussi dans Compose, utilisez l'overlay :

```sh
docker compose -f compose.yml -f compose.computers.yml -f compose.computers-app.yml up -d
```

`compose.computers-app.yml` bascule l'app sur le DNS de service (`http://computer-supervisor:4300`), supprime la publication du port superviseur (`ports: !reset []`) et crée un réseau `computers` nommé `<COMPUTER_NAMESPACE>-computers` (`compose.computers-app.yml:3-22`). Résultat : plus aucun port superviseur sur l'hôte, ce qui est préférable.

**Ordre de build impératif** : l'image dev résout son `FROM` depuis les images locales. Construire `computer-image-dev` avant `computer-image` échoue.

Pour recréer un computer après un changement d'image : `docker rm -f opendots-computer-<id>` puis redémarrer le computer depuis l'interface. **Ne supprimez pas les volumes** de profil ou de workspace : ils contiennent les fichiers du Dot.

---

## Reverse proxy

Ne publiez jamais 4310 sur Internet. Le proxy doit gérer quatre choses précises.

```nginx
server {
    listen 443 ssl http2;
    server_name <votre-domaine>;

    ssl_certificate     /etc/letsencrypt/live/<votre-domaine>/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/<votre-domaine>/privkey.pem;

    # Pièces jointes : 50 Mo par fichier, marge incluse.
    client_max_body_size 60m;

    location / {
        proxy_pass http://127.0.0.1:4310;
        proxy_http_version 1.1;
        proxy_set_header Host              $host;
        proxy_set_header X-Forwarded-For   $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;

        # WebSocket du screencast computer.
        proxy_set_header Upgrade    $http_upgrade;
        proxy_set_header Connection "upgrade";

        # SSE : pas de buffer, sinon les tokens arrivent par paquets.
        proxy_buffering off;
        proxy_cache off;
        proxy_read_timeout 3600s;
        proxy_send_timeout 3600s;
    }
}
```

Justifications :

- **`proxy_buffering off`** : les réponses de l'agent arrivent en SSE sur `/api/copilotkit`. Un proxy qui bufferise casse le streaming (l'interface paraît figée puis affiche tout d'un coup).
- **`proxy_read_timeout 3600s`** : un tour peut durer jusqu'à 60 min par défaut (`AGENT_TURN_TIMEOUT_MS`, `dot-agent.ts:98`). Un timeout de 60 s coupe les tâches longues en plein milieu.
- **`Upgrade`/`Connection`** : le screencast du computer est un WebSocket authentifié par ticket (`attachComputerStream`, `index.ts:288-293`).
- **`client_max_body_size`** : les pièces jointes montent à 50 Mo (`docs/Nevadots/SETUP.md:65`).

Côté `.env` :

```ini
APP_ORIGIN=https://<votre-domaine>
OAUTH_PUBLIC_ORIGIN=https://<votre-domaine>
TRUST_PROXY=true
```

Sans `APP_ORIGIN`, les contrôles d'origine refusent les requêtes du domaine public. Sans `TRUST_PROXY=true`, toutes les requêtes partagent la clé de rate-limit du proxy (le socket local) : un utilisateur peut saturer le quota de tous. Sans `OAUTH_PUBLIC_ORIGIN`, le callback OAuth ne correspond jamais à l'URL vue par le provider (`redirect_uri_mismatch`).

Note : le port publié est `127.0.0.1:4310`. Si votre proxy tourne dans un autre conteneur, faites-le rejoindre le réseau de l'app plutôt que de publier sur `0.0.0.0`.

---

## Limites connues

| Limite | Réalité | Atténuation |
| --- | --- | --- |
| `docker.sock` monté dans le superviseur | Équivaut à root sur l'hôte : quiconque atteint le superviseur contrôle Docker | Loopback ou réseau interne uniquement ; `COMPUTER_RUNTIME=runsc` si disponible ; hôte dédié |
| Pas de quota disque par computer | Les logs sont bornés à 30 Mo, le workspace ne l'est pas | Surveillez l'usage disque de `/var/lib/docker` |
| Binaires PDF absents de l'image | `read_pdf`/`pdf_edit`/`pdf_ocr` non enregistrés | Image dérivée, ou déploiement systemd |
| Une seule instance | SQLite, un écrivain | Pas de scale horizontal ; un conteneur |
| Sortie réseau obligatoire | Providers, OAuth, npm | `app-egress` ; pas de mode totalement hors ligne pour les modèles distants |
| `OWNER_TOKEN` exigé par `compose.yml` | Vestige | Définir une valeur aléatoire ou retirer la ligne dans un override |

Le point le plus sérieux est le premier. Monter `docker.sock` donne au superviseur le pouvoir de lancer n'importe quel conteneur privilégié. C'est le prix des ordinateurs par Dot. Si vous n'en avez pas besoin, ne lancez pas `compose.computers.yml` du tout : l'app fonctionne sans.

---

## systemd ou Docker ?

| Critère | systemd | Docker |
| --- | --- | --- |
| Simplicité | Une unité, un `node` | Image + Compose + volumes |
| Outils PDF | Disponibles (binaires hôte) | Absents de l'image |
| Isolation | Processus + durcissement systemd | Conteneur, `cap_drop: ALL`, rootfs read-only |
| Ordinateurs par Dot | Possible (superviseur en Compose) | Natif, avec overlay |
| Mise à jour | `git pull` + build + restart | `docker compose build` + `up -d` |
| Débogage | `journalctl`, accès direct aux fichiers | `docker logs`, `docker exec` |
| Sauvegarde | Chemins classiques | Volume nommé à exporter |

Règle pratique : **systemd** si vous voulez les outils PDF, un accès direct aux données et le minimum de pièces mobiles. **Docker** si vous voulez l'isolation du navigateur, les ordinateurs par Dot sans installer Docker « à moitié », et des mises à jour reproductibles. Les deux se combinent : app sous systemd, ordinateurs sous Compose.

---

## Checklist de déploiement

- [ ] `compose.override.yml` fournit `ADMIN_MASTER_PASSWORD`, `SECRETS_KEY`, `APP_ORIGIN`, `TRUST_PROXY`.
- [ ] `ATTACHMENTS_DIR=/data/attachments` et `SESSION_BRAIN_DIR=/data/session-brains`.
- [ ] `OWNER_TOKEN` défini (interpolation) mais traité comme inerte.
- [ ] Volume `opendots-data` sauvegardé, `SECRETS_KEY` sauvegardée séparément.
- [ ] Port 4310 publié en loopback seulement ; proxy TLS devant.
- [ ] Proxy : buffering off, timeouts longs, Upgrade pour le WebSocket, 60 Mo de corps.
- [ ] `docker compose ps` montre `app` en `healthy`.
- [ ] `curl -s http://127.0.0.1:4310/health` → `{"status":"ok"}`.
- [ ] Si computers : superviseur non exposé, images construites dans le bon ordre.
- [ ] Télémétrie désactivée si non souhaitée.

## À retenir

- `compose.yml` **ne suffit pas** : sans override fournissant `ADMIN_MASTER_PASSWORD` et `SECRETS_KEY`, le conteneur boucle en échec de démarrage.
- `OWNER_TOKEN` reste **exigé par Compose** alors qu'il n'authentifie plus rien : définissez-le pour l'interpolation, pas pour la sécurité.
- Seul `/data` est persisté : redirigez `ATTACHMENTS_DIR` et `SESSION_BRAIN_DIR` vers `/data`, sinon pièces jointes et notes de session sont perdus (et `/app` n'est pas inscriptible par `node`).
- Le proxy doit désactiver le buffering (SSE), autoriser les WebSockets (screencast) et tolérer des tours d'une heure.
- Monter `docker.sock` dans le superviseur équivaut à donner root sur l'hôte : loopback ou réseau interne, jamais d'exposition publique.
- L'image n'embarque pas les binaires PDF : c'est un choix assumé, pas un bug.
