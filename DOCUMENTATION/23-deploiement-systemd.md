# Déployer avec systemd

Systemd est le mode de déploiement le plus simple pour NevaDots : un processus Node, un fichier SQLite, aucun conteneur. Ce chapitre fournit des unités génériques, la procédure de mise à jour, et l'explication du piège le plus fréquent — un build qui ne recharge rien.

Les chemins sont des placeholders `<...>` : adaptez-les, ne les copiez pas tels quels.

---

## Modèle de déploiement

| Élément | Valeur type |
| --- | --- |
| Code | `/opt/nevadots` (dépôt cloné, `dist/` compilé sur place) |
| Utilisateur | `nevadots` (système, sans shell) |
| Données | `/var/lib/nevadots` (SQLite, pièces jointes, cerveaux) |
| Configuration | `/opt/nevadots/.env` (mode 600, propriétaire `nevadots`) |
| Service applicatif | `nevadots.service` |
| Service navigateur | `nevadots-browser.service` (optionnel) |

Séparer `dist/` (jetable, reconstructible) de `/var/lib/nevadots` (précieux, à sauvegarder) simplifie les sauvegardes et les mises à jour.

Préparation :

```sh
sudo useradd --system --create-home --shell /usr/sbin/nologin nevadots
sudo mkdir -p /opt/nevadots /var/lib/nevadots
sudo chown -R nevadots:nevadots /opt/nevadots /var/lib/nevadots
# puis, en tant que nevadots : clone, npm ci, .env, npm run build (voir 06 — Installation)
```

Le `.env` doit contenir au minimum `SECRETS_KEY`, `ADMIN_MASTER_PASSWORD`, un provider, et pointer les données hors du dépôt :

```ini
HOST=127.0.0.1
PORT=4310
DATABASE_PATH=/var/lib/nevadots/opendots.sqlite
ATTACHMENTS_DIR=/var/lib/nevadots/attachments
SESSION_BRAIN_DIR=/var/lib/nevadots/session-brains
APP_ORIGIN=https://<votre-domaine>
TRUST_PROXY=true
```

---

## Unité applicative

`/etc/systemd/system/nevadots.service` :

```ini
[Unit]
Description=NevaDots (agent personnel auto-heberge)
After=network-online.target
Wants=network-online.target
# Décommentez si le service navigateur est installé :
# After=nevadots-browser.service

[Service]
Type=simple
User=nevadots
Group=nevadots
WorkingDirectory=/opt/nevadots
Environment=NODE_ENV=production
ExecStart=/usr/bin/node --env-file-if-exists=.env dist/server/server/index.js
Restart=always
RestartSec=2
# L'arrêt propre a un budget de 8 s (shutdown.ts:29) ; laissez de la marge.
TimeoutStopSec=20
# Journalisation : tout part dans journald, pas de fichier local à faire tourner.
StandardOutput=journal
StandardError=journal
SyslogIdentifier=nevadots

# Durcissement — le serveur n'écrit que dans son dossier de données.
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=strict
ProtectHome=true
ReadWritePaths=/var/lib/nevadots
ProtectKernelTunables=true
ProtectKernelModules=true
ProtectControlGroups=true
RestrictSUIDSGID=true
LockPersonality=true

[Install]
WantedBy=multi-user.target
```

Points à comprendre avant d'adapter :

- **`ExecStart` pointe le JS compilé**, pas les sources (`package.json:14`). Il n'y a pas de `tsx` en production.
- **`--env-file-if-exists=.env`** charge le fichier relatif au `WorkingDirectory`. C'est volontairement tolérant : sans `.env`, le processus démarre puis échoue sur `ADMIN_MASTER_PASSWORD` avec un message explicite (`auth-store.ts:84-90`). Un échec visible vaut mieux qu'un service qui tourne sans configuration.
- **`Restart=always`** couvre les deux cas : plantage et arrêt volontaire. Le gestionnaire d'arrêt sort avec le code `1` si une étape échoue (`shutdown.ts:56`), ce qui déclenche aussi un redémarrage.
- **`TimeoutStopSec=20`** : `SIGTERM` lance un arrêt ordonné avec une échéance interne de 8 s (`shutdown.ts:24-30`). En dessous de 10 s, systemd risque de tuer le processus pendant la fermeture des stores SQLite.
- **`ProtectSystem=strict`** rend tout le système de fichiers en lecture seule, sauf `ReadWritePaths`. Le serveur lit `dist/`, `.env` et les binaires ; il n'écrit que dans `/var/lib/nevadots`. Si vous utilisez les outils PDF, ajoutez leur répertoire de travail temporaire si nécessaire — `PrivateTmp=true` fournit déjà un `/tmp` inscriptible.
- **Aucun `ExecReload`** : le serveur ne gère que `SIGTERM` et `SIGINT` (`index.ts:326-327`). Un `SIGHUP` n'est pas interprété. Recharger = redémarrer.
- **Outils PDF et `PATH`** : sans `PDFCRAFT_CLI_PATH`, le serveur cherche `pdfcraft-cli` dans le `PATH` du service puis dans `~/.local/bin` de son utilisateur (un dernier recours hérité existe dans le code pour d'anciennes installations). Avec `ProtectHome=true`, `~/.local/bin` est invisible : installez le binaire dans `/usr/local/bin` (présent dans le `PATH` par défaut de systemd) ou définissez `PDFCRAFT_CLI_PATH` dans `.env`. Introuvable, les outils PDF sont simplement absents.
- **Télémétrie** : ajoutez `COPILOTKIT_TELEMETRY_DISABLED=true` dans `.env` ; après redémarrage, `journalctl -u nevadots | grep "telemetry enabled"` ne doit plus rien renvoyer pour ce démarrage.

### Alternative : `EnvironmentFile`

Si vous préférez que systemd lise le fichier lui-même :

```ini
EnvironmentFile=/opt/nevadots/.env
```

C'est fonctionnel mais moins fidèle au comportement de `npm start` : systemd ne gère ni les guillemets complexes ni les commentaires en fin de ligne de la même façon que Node. Le `--env-file-if-exists` reste la voie recommandée, parce qu'elle exerce exactement le même chemin de code que le développement.

---

## Unité du microservice navigateur (optionnelle)

Nécessaire seulement si `WEB_SEARCH_PROVIDER=browser`.

Sur l'hôte, installez Chromium une fois, en tant que `nevadots` :

```sh
cd /opt/nevadots
npx playwright install --with-deps chromium
```

Puis `/etc/systemd/system/nevadots-browser.service` :

```ini
[Unit]
Description=NevaDots browser microservice (lecture de pages, read-only)
After=network-online.target

[Service]
Type=simple
User=nevadots
Group=nevadots
WorkingDirectory=/opt/nevadots
Environment=NODE_ENV=production
Environment=BROWSER_HOST=127.0.0.1
Environment=BROWSER_PORT=4311
ExecStart=/usr/bin/node --env-file-if-exists=.env dist/server/browser/index.js
Restart=always
RestartSec=3
TimeoutStopSec=10
SyslogIdentifier=nevadots-browser

NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=strict
ProtectHome=true
# Chromium écrit ses profils temporaires : PrivateTmp suffit.
ProtectKernelTunables=true

[Install]
WantedBy=multi-user.target
```

Différences avec l'unité applicative, toutes justifiées par le code :

- **Pas de `ReadWritePaths`** : le service ne persiste rien. Chaque requête lance son propre Chromium headless, lit une page, ferme (`src/browser/index.ts:35-73`). Depuis le 2026-12-19, au plus `BROWSER_CONCURRENCY` (défaut 2) tournent en même temps ; les suivantes attendent dans une file de `BROWSER_QUEUE_MAX` (8) pendant `BROWSER_QUEUE_TIMEOUT_MS` (30 s), puis reçoivent un `429` avec `Retry-After: 5` (`src/browser/gate.ts`). Comptez la RAM de deux Chromium. `GET /health` du service renvoie `running` et `queued`.
- **`BROWSER_SECRET` doit être présent dans `.env` et faire au moins 24 caractères**, sinon le service lève au démarrage (`browser/index.ts:11-13`) et `Restart=always` le fera boucler. Vérifiez les logs, pas seulement `systemctl status`.
- **`RestartSec=3`** plutôt que 2 : un lancement de Chromium raté mérite une pause.
- Chromium est lancé avec `--disable-dev-shm-usage` (`browser/index.ts:66`), ce qui évite le classique `/dev/shm` trop petit sur VPS. Vous n'avez pas à redimensionner `/dev/shm`.

Le service n'écoute que sur `127.0.0.1:4311` par défaut (`browser/index.ts:148-149`) : il n'a rien à faire sur Internet.

---

## Pare-feu des ordinateurs des Dots (si vous utilisez les ordinateurs)

Quand l'app tourne sur l'hôte et le superviseur OpenBot dans Docker, les conteneurs des Dots sont sur le bridge par défaut `docker0`. Sans filtrage, ils joignent votre LAN, l'hôte et les autres conteneurs. Le dépôt fournit un script et une unité oneshot qui les limitent à l'Internet public :

```sh
sudo install -m 755 deployment/computers/firewall.sh /usr/local/sbin/opendots-computers-firewall
sudo install -m 644 deployment/computers/opendots-computers-firewall.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now opendots-computers-firewall.service
```

- Le script est idempotent (`apply`, `remove`, `status`) et doit tourner en **root sur l'hôte**.
- L'unité est `PartOf=docker.service` : elle réapplique les règles quand Docker redémarre.
- Avant de l'activer, vérifiez que `docker0` ne contient que des conteneurs `opendots-computer-*` : `docker network inspect bridge --format '{{range .Containers}}{{.Name}} {{end}}'`. Sinon le script refuse de s'appliquer (déplacez les autres conteneurs sur un réseau à eux).
- Laissez `COMPUTER_NETWORK` **vide** dans `compose.computers.yml` : un réseau dédié couperait l'app de l'écran, du terminal et du navigateur des Dots.
- La ligne `Documentation=` de l'unité fournie pointe un chemin de la machine de l'auteur : adaptez-la à votre installation (ou retirez-la), elle n'a pas d'effet sur le fonctionnement.

Contrôle : `systemctl status opendots-computers-firewall`, `sudo iptables -S NEVADOTS-COMPUTERS-FWD`, `sudo iptables -S NEVADOTS-COMPUTERS-IN`. Réglages (`COMPUTER_DNS_SERVERS`, `COMPUTER_ALLOW_SHARED_BRIDGE`…) : [07 — Configuration](07-configuration.md#pare-feu-des-ordinateurs-script-hôte). Tests depuis un conteneur Dot : `docs/Nevadots/COMPUTERS.md`.

---

## Activer et démarrer

```sh
sudo systemctl daemon-reload
sudo systemctl enable --now nevadots.service
# si installé :
sudo systemctl enable --now nevadots-browser.service
```

Vérifications immédiates :

```sh
systemctl status nevadots --no-pager
journalctl -u nevadots -n 50 --no-pager
curl -s http://127.0.0.1:4310/health        # {"status":"ok"}
```

L'ordre de démarrage entre app et navigateur n'a pas d'importance : l'app ne contacte le navigateur qu'à la première recherche web, et une erreur à ce moment-là produit un échec d'outil, pas un crash.

---

## Journalisation

Par défaut, tout va dans journald. Rien à configurer côté application : elle écrit sur `stdout`/`stderr`, et les erreurs non rattrapées sont journalisées avant un arrêt propre (`index.ts:328-338`).

Consulter :

```sh
journalctl -u nevadots -f                       # suivi live
journalctl -u nevadots --since '30 min ago'
journalctl -u nevadots -p warning               # warnings et pires
journalctl -u nevadots-browser -n 100 --no-pager
```

Borner la taille, sinon journald peut remplir `/var` :

```ini
# /etc/systemd/journald.conf.d/nevadots.conf
[Journal]
SystemMaxUse=500M
SystemMaxFileSize=50M
MaxRetentionSec=2week
```

```sh
sudo systemctl restart systemd-journald
journalctl --disk-usage
sudo journalctl --vacuum-size=400M     # purge ponctuelle
```

Repères utiles dans les logs applicatifs :

| Message | Signification |
| --- | --- |
| `NevaDots template listening on http://...` | Démarrage réussi (`index.ts:271`) |
| `SECRETS_KEY is not set` | Stockage de secrets désactivé (`index.ts:62-72`) |
| `[corpus] RAG désactivé` | `RAG_URL` vide, comportement normal (`index.ts:148`) |
| `[auth] bootstrap attempt (...)` | Tentative de création du premier compte, avec diagnostics d'origine |
| `Shutdown deadline exceeded` | L'arrêt a dépassé 8 s : une opération bloque (`shutdown.ts:27`) |

---

## Pourquoi un build ne suffit pas

C'est l'erreur la plus fréquente, et elle est silencieuse.

`npm run build` réécrit `dist/` **sur disque** (`package.json:12`). Le processus Node déjà lancé, lui, a chargé son JavaScript **en mémoire** au démarrage. Remplacer les fichiers ne change rien à ce qu'il exécute : routes, prompts, correctifs, tout reste l'ancien code jusqu'au redémarrage.

Symptômes typiques :

- une variable ajoutée au `.env` « ne fait rien » ;
- une route modifiée renvoie l'ancienne réponse ;
- l'UI affiche une nouvelle version mais l'API se comporte comme avant (le client est statique, servi depuis `dist/client`, alors que le serveur tourne encore l'ancien code).

### Procédure de mise à jour

```sh
cd /opt/nevadots
git pull                                  # ou déploiement du nouveau code
npm ci                                    # si les dépendances ont changé
npm run build
sudo systemctl restart nevadots.service
```

Puis vérifier :

```sh
systemctl is-active nevadots
curl -s http://127.0.0.1:4310/health
journalctl -u nevadots -n 30 --no-pager
```

### La fenêtre entre build et restart

`vite build` **vide puis réécrit** `dist/client` (`vite.config.ts:20-21`). Pendant les quelques secondes du build, le serveur en cours d'exécution peut servir un `index.html` neuf pointant vers des assets pas encore écrits : quelques `404` transitoires côté navigateur, et un rechargement à faire.

Trois façons de la réduire :

1. **Build hors pointe** : c'est le plus simple et suffisant pour un usage personnel.
2. **Build dans un répertoire de release**, puis bascule atomique du lien symbolique et redémarrage. Plus propre, plus de pièces mobiles.
3. **Build puis restart immédiat**, en acceptant la fenêtre. Ne faites surtout pas l'inverse (restart puis build) : vous serviriez l'ancien `dist` avec le nouveau processus.

`index.html` est servi en `Cache-Control: no-store` (`index.ts:246-257`) précisément pour que les clients ne restent pas bloqués sur une coquille périmée après un déploiement.
### Rollback

```sh
cd /opt/nevadots
git checkout <commit-précédent>
npm ci
npm run build
sudo systemctl restart nevadots
```

La base SQLite n'est **pas** versionnée avec le code : un rollback de code ne défait pas les migrations de schéma. Sauvegardez la base avant toute mise à jour qui touche la persistance (voir [21 — Sauvegarde](21-sauvegarde.md)).

---

## Supervision

| Sonde | Commande | Attendu |
| --- | --- | --- |
| Processus | `systemctl is-active nevadots` | `active` |
| HTTP + base | `curl -fsS http://127.0.0.1:4310/health` | `{"status":"ok"}` |
| Port | `ss -ltnp \| grep 4310` | écoute sur `127.0.0.1:4310` |
| Redémarrages | `systemctl show nevadots -p NRestarts` | stable dans le temps |
| Pare-feu des Dots | `systemctl is-active opendots-computers-firewall` | `active` (si installé) |
| Relances provider | `journalctl -u nevadots \| grep -c "relance"` | rare ; une hausse signale un provider instable |

`/health` touche réellement SQLite (`app.ts:1130-1138`) : c'est une sonde de vivacité **et** de disponibilité de la base, pas un simple `200` statique. Un `503` signale un disque plein, des permissions cassées ou un fichier verrouillé.

**Ne lancez jamais deux instances applicatives sur le même `DATABASE_PATH`.** SQLite en WAL tolère des lecteurs concurrents, pas deux écrivains indépendants avec des vues divergentes. Une seule unité, un seul processus.

Un `uncaughtException` provoque un arrêt propre puis un redémarrage par systemd (`index.ts:335-338`) : c'est voulu. Une promesse rejetée, elle, est journalisée sans tuer le processus (`index.ts:332-334`), pour qu'un outil défaillant n'interrompe pas un tour en cours.

---

## Checklist de mise en production

- [ ] `nevadots` est un utilisateur système, propriétaire de `/opt/nevadots` et `/var/lib/nevadots`.
- [ ] `.env` est en mode 600 et contient `SECRETS_KEY`, `ADMIN_MASTER_PASSWORD`, `APP_ORIGIN`.
- [ ] `DATABASE_PATH`, `ATTACHMENTS_DIR`, `SESSION_BRAIN_DIR` pointent hors du dépôt.
- [ ] `npm run build` a été exécuté **avant** le premier démarrage.
- [ ] `NODE_ENV=production` est positionné dans l'unité.
- [ ] `TimeoutStopSec` ≥ 20 s.
- [ ] `journalctl` est borné (`SystemMaxUse`).
- [ ] `/health` répond `ok` et le port n'écoute qu'en loopback.
- [ ] Un reverse proxy termine le TLS devant 4310, avec `TRUST_PROXY=true`.
- [ ] La sauvegarde couvre la base **et** `SECRETS_KEY`.
- [ ] `COPILOTKIT_TELEMETRY_DISABLED=true` dans `.env` ; plus de `telemetry enabled` au démarrage.
- [ ] `pdfcraft-cli` installé dans un dossier du `PATH` du service (ou `PDFCRAFT_CLI_PATH`) si vous voulez les outils PDF.
- [ ] Avec des ordinateurs de Dots : `opendots-computers-firewall.service` actif, `COMPUTER_NETWORK` vide, règles présentes après un `sudo systemctl restart docker`.

Suite : [24 — Déploiement Docker](24-deploiement-docker.md) pour l'alternative conteneurisée.

## À retenir

- `npm run build` remplace `dist/` sur disque, mais **le processus en mémoire garde l'ancien code** : sans `systemctl restart`, rien ne change.
- L'unité lance `node --env-file-if-exists=.env dist/server/server/index.js`, jamais les sources TypeScript.
- L'arrêt propre a un budget de **8 s** : `TimeoutStopSec=20` évite un `SIGKILL` au milieu de la fermeture SQLite.
- Le service navigateur exige `BROWSER_SECRET` ≥ 24 caractères, sinon il boucle en échec de démarrage.
- `ProtectSystem=strict` + `ReadWritePaths=/var/lib/nevadots` donne un durcissement réel sans casser l'écriture des données.
- Une seule instance applicative par fichier SQLite.
- Avec des ordinateurs de Dots sur l'hôte : unité `opendots-computers-firewall.service` (Internet public seulement), `COMPUTER_NETWORK` vide.
