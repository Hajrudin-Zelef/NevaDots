# Déployer avec Docker

NevaDots fournit une image multi-étapes et deux fichiers Compose : un pour l'application (avec un navigateur optionnel), un pour les ordinateurs par Dot. Ce chapitre décrit ce que fait réellement chaque fichier, les volumes à monter, le proxy à placer devant, et les limites qu'il faut connaître avant de choisir Docker plutôt que systemd.

Ce qui a changé le 2026-12-19, vérifié dans le dépôt :

1. `compose.yml` **transmet désormais** `ADMIN_MASTER_PASSWORD` et `SECRETS_KEY` (`compose.yml:14-18`). `ADMIN_MASTER_PASSWORD` est exigée par l'interpolation : `docker compose up` échoue tout de suite si elle manque dans `.env`, au lieu d'un conteneur qui boucle au démarrage. `SECRETS_KEY` reste optionnelle au démarrage, mais sans elle aucun secret ne peut être enregistré.
2. `OWNER_TOKEN` n'est **plus exigé** (`compose.yml:9-11`) : transmis s'il existe, inutile sur une installation neuve (simple lecture legacy de secrets scellés avant `SECRETS_KEY`).

Un override reste utile pour le reste de la configuration (`APP_ORIGIN`, `TRUST_PROXY`, chemins sous `/data`) : voir plus bas.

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

Le `HEALTHCHECK` interroge `/health` toutes les 30 s (`Dockerfile:23-24`), route qui touche réellement SQLite (`app.ts:1130-1138`).

---

## Anatomie de `compose.yml`

```sh
docker compose up --build -d                 # app seule
docker compose --profile browser up --build -d   # app + navigateur
```

| Service | Publication | Réseaux | Particularités |
| --- | --- | --- | --- |
| `app` | `127.0.0.1:4310` | `browser-link`, `app-egress` | `init: true`, `cap_drop: ALL`, `no-new-privileges`, volume `opendots-data:/data`, `restart: unless-stopped` |
| `browser` | aucun port | `browser-link`, `browser-egress` | profil `browser`, rootfs `read_only`, `tmpfs /tmp:256m`, `shm_size: 256mb`, `cap_drop: ALL` ; reçoit `BROWSER_CONCURRENCY` (2), `BROWSER_QUEUE_MAX` (8), `BROWSER_QUEUE_TIMEOUT_MS` (30000) |

Détails qui comptent :

- **`browser-link` est `internal: true`** (`compose.yml:76-78`) : l'app joint le navigateur par le nom de service `http://browser:4311` (`compose.yml:40`), et ce réseau n'a **aucune** sortie. Le navigateur sort par `browser-egress`, l'app par `app-egress`. La séparation est nette : un navigateur compromis ne voit pas la base, et l'app ne peut pas atteindre le navigateur depuis Internet.
- **`read_only: true` + `tmpfs`** sur le navigateur : Chromium écrit ses profils dans `/tmp`, jeté à l'arrêt. `shm_size: 256mb` évite les crashs de rendu ; l'app passe déjà `--disable-dev-shm-usage` (`src/browser/index.ts:66`).
- **`init: true`** : un init minimal transmet `SIGTERM` à Node, ce qui déclenche l'arrêt ordonné (8 s de budget, `shutdown.ts:24-30`).
- **`restart: unless-stopped`** : redémarre après plantage, mais respecte un arrêt manuel.

---

## Variables transmises et configuration à compléter

`compose.yml:8-41` transmet beaucoup de variables — dont les `INTELLIGENCE_*`, inertes — et, depuis le 2026-12-19, les deux sans lesquelles rien ne fonctionne :

- `ADMIN_MASTER_PASSWORD` (`${ADMIN_MASTER_PASSWORD:?Set ADMIN_MASTER_PASSWORD in .env}`) : sans elle, le serveur lèverait au démarrage (`auth-store.ts:84-90`, `index.ts:33`) ; Compose refuse désormais de lancer le conteneur, ce qui évite une boucle de redémarrages.
- `SECRETS_KEY` (`${SECRETS_KEY:-}`) : sans elle, le serveur démarre mais refuse d'enregistrer la moindre clé de provider (`index.ts:62-72`).

`OWNER_TOKEN` passe en `${OWNER_TOKEN:-}` : plus exigé, le code ne l'utilise que pour relire d'anciens secrets (`secrets.ts:135-144`).

Ce que `compose.yml` ne transmet pas et qu'il faut fournir pour une exposition réelle : `APP_ORIGIN` (il a une valeur par défaut `http://localhost:4310`), `TRUST_PROXY`, `FOLLOWUPS_ENABLED`, `AGENT_AUX_*`, `RAG_URL`/`RAG_KEY`/`RAG_TIMEOUT_MS`, `OPENAI_CONTEXT_WINDOW`, et les chemins `ATTACHMENTS_DIR` / `SESSION_BRAIN_DIR` sous `/data`. Un `FOLLOWUPS_ENABLED=0` placé dans `.env` n'atteint donc pas le conteneur sans override (`env_file: .env` ou variables ajoutées).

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

`OWNER_TOKEN` peut rester absent de `.env` : sur une installation neuve, il ne sert à rien. Ajoutez aussi `COPILOTKIT_TELEMETRY_DISABLED=true` dans `.env` pour couper la télémétrie du SDK (`compose.yml` la transmet).

---

## Volumes et persistance

Le volume `opendots-data` est monté sur `/data` (`compose.yml:42-43`). Une seule chose y est écrite **par défaut** : la base SQLite, via `DATABASE_PATH=/data/opendots.sqlite` (`Dockerfile:12`).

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

**App sur l'hôte (systemd) + superviseur dans Compose** : laissez `COMPUTER_NETWORK` vide (`compose.computers.yml:47`). Le superviseur publie alors chaque ordinateur sur `127.0.0.1:<port>`, ce dont l'app hôte a besoin ; avec un réseau dédié, elle ne joindrait plus `<conteneur>:4100` et perdrait écran, terminal et navigateur des Dots. Les ordinateurs partagent donc le bridge `docker0` : installez le pare-feu `deployment/computers/firewall.sh` pour les limiter à l'Internet public ([23 — systemd](23-deploiement-systemd.md#pare-feu-des-ordinateurs-des-dots-si-vous-utilisez-les-ordinateurs)). Un conteneur hors Compose lancé avec `docker run` atterrit aussi sur `docker0` : mettez-le sur un réseau Docker à lui, sinon le script refuse de s'appliquer.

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
- **`proxy_read_timeout 3600s`** : un tour peut durer jusqu'à 60 min par défaut (`AGENT_TURN_TIMEOUT_MS`, `dot-agent.ts:116`). Un timeout de 60 s coupe les tâches longues en plein milieu.
- **`Upgrade`/`Connection`** : le screencast du computer est un WebSocket authentifié par ticket (`attachComputerStream`, `index.ts:304-309`).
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
| Ordinateurs sur `docker0` quand l'app est sur l'hôte | Sans filtrage, un conteneur Dot joint le LAN et l'hôte | Pare-feu `deployment/computers/firewall.sh` (voir [23 — systemd](23-deploiement-systemd.md#pare-feu-des-ordinateurs-des-dots-si-vous-utilisez-les-ordinateurs)), `COMPUTER_NETWORK` vide |
| Navigateur limité à 2 Chromium en parallèle | Au-delà, file de 8 requêtes pendant 30 s, puis `429` | `BROWSER_CONCURRENCY` (1 à 16), à monter avec `tmpfs /tmp` et la RAM du conteneur |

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

- [ ] `.env` contient `ADMIN_MASTER_PASSWORD` (sinon `docker compose up` refuse) et `SECRETS_KEY` ; `compose.override.yml` fournit `APP_ORIGIN` et `TRUST_PROXY`.
- [ ] `ATTACHMENTS_DIR=/data/attachments` et `SESSION_BRAIN_DIR=/data/session-brains`.
- [ ] `OWNER_TOKEN` absent ou inerte (plus exigé depuis le 2026-12-19).
- [ ] Volume `opendots-data` sauvegardé, `SECRETS_KEY` sauvegardée séparément.
- [ ] Port 4310 publié en loopback seulement ; proxy TLS devant.
- [ ] Proxy : buffering off, timeouts longs, Upgrade pour le WebSocket, 60 Mo de corps.
- [ ] `docker compose ps` montre `app` en `healthy`.
- [ ] `curl -s http://127.0.0.1:4310/health` → `{"status":"ok"}`.
- [ ] Si computers : superviseur non exposé, images construites dans le bon ordre.
- [ ] Télémétrie désactivée (`COPILOTKIT_TELEMETRY_DISABLED=true` dans `.env`) ; `docker compose logs app | grep "telemetry enabled"` ne renvoie rien.

## À retenir

- `compose.yml` transmet `ADMIN_MASTER_PASSWORD` (obligatoire, échec immédiat sinon) et `SECRETS_KEY` depuis `.env` ; un override reste utile pour `APP_ORIGIN`, `TRUST_PROXY` et les chemins sous `/data`.
- `OWNER_TOKEN` n'est plus exigé par Compose : il n'authentifie plus rien.
- Seul `/data` est persisté : redirigez `ATTACHMENTS_DIR` et `SESSION_BRAIN_DIR` vers `/data`, sinon pièces jointes et notes de session sont perdus (et `/app` n'est pas inscriptible par `node`).
- Le proxy doit désactiver le buffering (SSE), autoriser les WebSockets (screencast) et tolérer des tours d'une heure.
- Monter `docker.sock` dans le superviseur équivaut à donner root sur l'hôte : loopback ou réseau interne, jamais d'exposition publique.
- L'image n'embarque pas les binaires PDF : c'est un choix assumé, pas un bug.
