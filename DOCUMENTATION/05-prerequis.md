# Prérequis d'hébergement

NevaDots est un serveur Node unique (Hono + SQLite) doublé d'une SPA statique : rien à installer côté base de données, rien à louer côté runtime. Les prérequis réels sont donc peu nombreux — mais deux d'entre eux ne se négocient pas : **Node ≥ 24** et un **disque qui survit aux redémarrages**.

Ce chapitre décrit le minimum technique, puis une configuration confortable. Les chiffres mesurés sont signalés comme tels ; les estimations sont annoncées comme estimations.

---

## Résumé

| Ressource | Minimum | Confortable | Pourquoi |
| --- | --- | --- | --- |
| OS | Linux x86_64 ou arm64 | Debian 12 (bookworm) | Base de l'image officielle (`Dockerfile:4`) |
| Node.js | **24.0.0** | 24.x à jour | `engines` (`package.json:87-89`) + `node:sqlite` |
| CPU | 2 vCPU | 4 vCPU et plus | Un computer par Dot est plafonné à 2 CPU |
| RAM | 2 Go | 8 Go (16 Go et plus avec modèle local) | Serveur ~160 Mo mesurés, cache du cerveau 1 GiB |
| Disque | 10 Go | 40 Go et plus | `node_modules` 1,1 Go, `dist` 37 Mo, `data/` qui grossit |
| Réseau | sortie HTTPS | sortie HTTPS + proxy TLS entrant | Appels providers, OAuth, télémétrie |
| Droits | utilisateur non-root | non-root + `sudo` pour systemd | L'app n'a jamais besoin de root |

---

## Système d'exploitation

NevaDots ne compile rien qui dépende d'un noyau patché. L'image de référence s'appuie sur `node:24-bookworm-slim`, c'est-à-dire **Debian 12** (`Dockerfile:4,11,27`) : c'est la combinaison la mieux testée en amont.

- Distributions raisonnables : Debian 12, Ubuntu 24.04, dérivés récents. Une distribution avec glibc est préférable ; les environnements Alpine/musl ne sont pas la cible de l'image officielle.
- Architecture : x86_64 et arm64 fonctionnent. Le microservice navigateur télécharge un Chromium Playwright pour la plateforme courante.
- Pas de systemd obligatoire : systemd est décrit dans [23 — Déploiement systemd](23-deploiement-systemd.md), mais un superviseur quelconque fait l'affaire tant qu'il transmet `SIGTERM`.

### Dépendances natives

La plupart des paquets sont du JavaScript pur. Deux exceptions à connaître :

- `re2` (`package.json:55`) est un module natif, utilisé pour les regex linéaires du computer. Des binaires précompilés couvrent les versions courantes de Node ; sinon prévoyez `build-essential` et `python3` (non vérifié dans le dépôt — dépend des prebuilds publiés au moment de l'installation).
- `playwright` (`package.json:54`) n'est utile que pour le microservice navigateur, qui exige un Chromium installé via `npx playwright install --with-deps chromium` (`Dockerfile:31`).

---

## Node.js 24 : non négociable

`package.json:87-89` déclare :

```json
"engines": { "node": ">=24.0.0" }
```

Ce n'est pas une préférence de style. Toute la persistance repose sur le module intégré `node:sqlite` :

```
src/server/store.ts:1            import { DatabaseSync } from 'node:sqlite';
src/server/workspace.ts:6        import { DatabaseSync } from 'node:sqlite';
src/server/auth-store.ts:3       import { DatabaseSync } from 'node:sqlite';
src/server/sqlite-runner.ts:3    import { DatabaseSync } from 'node:sqlite';
```

Conséquences pratiques :

- Sous Node 22, `node:sqlite` existe mais derrière un drapeau expérimental et avec une API différente. Le serveur n'est pas testé dans cet état : **ne déployez pas sous Node 22**, même si npm se contente d'un avertissement (`engines` n'est pas bloquant par défaut).
- Sous Node 20 ou antérieur, l'import échoue au démarrage : le module n'existe pas.

### Vérifier avant d'installer

```sh
node -v                      # doit afficher v24.x (ou plus)
node -e "const {DatabaseSync}=require('node:sqlite'); const db=new DatabaseSync(':memory:'); db.exec('select 1'); console.log('sqlite ok')"
npm -v                       # npm 10+ attendu
```

Si la seconde commande échoue, inutile d'aller plus loin : l'installation échouera au premier `npm start`.

Pour installer Node 24 proprement sur Debian/Ubuntu, préférez le dépôt officiel NodeSource ou un binaire `nodejs.org` à un paquet de distribution souvent en retard. Ne mélangez pas deux installations (`nvm` + paquet système) sur la même machine : `systemd` n'hérite pas du `PATH` de votre shell.

---

## RAM : ce qui consomme quoi

### Mesures

Sur une installation réelle avec SQLite et quelques conversations, le processus serveur occupe **environ 160 Mo** (mesure `MemoryCurrent` ≈ 164 Mo, machine Linux, Node 24). C'est le plancher : pas de JVM, pas de pool de workers, pas de cache Redis.

### Budget par composant

| Composant | Consommation | Source |
| --- | --- | --- |
| Serveur app + SQLite | ~160 Mo mesurés, prévoir 512 Mo | mesure locale |
| Microservice navigateur | ~300 à 600 Mo par lecture en cours, jusqu'à 2 en parallèle par défaut | estimation (un Chromium headless par requête, `BROWSER_CONCURRENCY`) |
| Cache du cerveau de session | 1 GiB par défaut, réglable | `src/server/session-brain.ts:20` |
| Un computer par Dot | 2 GiB par défaut | `.env.example:153` |
| Modèle local (GGUF q5) | ≈ 0,7 Go par milliard de paramètres + cache KV | estimation |

Le cache du cerveau de session est une **limite**, pas une réservation : `SESSION_BRAIN_RAM_BYTES` plafonne les notes chaudes gardées en mémoire (`session-brain.ts:20,103-105`). Vous pouvez le descendre à 256 Mo sur une petite machine sans perdre de données — les notes froides sont écrites sur disque.

Les computers sont l'élément le plus gourmand : chaque Dot avec ordinateur actif démarre un conteneur plafonné à `COMPUTER_MEMORY_BYTES` (2 GiB par défaut, `.env.example:153`) et `COMPUTER_CPUS` (2 par défaut, `.env.example:155`). Cinq Dots avec ordinateur, c'est 10 GiB de plafond.

### Règle simple

- **2 Go** : serveur + navigateur, sans ordinateur par Dot, sans modèle local. Tient sur un VPS d'entrée de gamme.
- **8 Go** : usage réel confortable, un ou deux computers, cache cérébral par défaut.
- **16 Go et plus** : modèle local (7B quantifié) ou plusieurs Dots avec ordinateur.

Un modèle local ajoute sa taille de fichier **en RAM** (poids + cache KV + marge du serveur llama.cpp). Un 7B en q5_k_m demande typiquement 6 à 8 Go disponibles.

---

## Disque

| Élément | Taille | Remarque |
| --- | --- | --- |
| `node_modules` (dev complet) | 1,1 Go mesuré | Nécessaire pour builder |
| `node_modules` (prod, `--omit=dev`) | nettement moins | Ce que fait l'image Docker (`Dockerfile:19`) |
| `dist/` | 37 Mo mesuré | Client + serveur compilés |
| `data/opendots.sqlite` | quelques Mo, croît avec l'usage | Conversations, pages, comptes, réglages |
| `data/attachments/` | jusqu'à 50 Mo par fichier | Pièces jointes et fichiers générés |
| `data/session-brains/` | plafonné à 5 GiB par défaut | `session-brain.ts:21` |
| `data/skills/` | quelques Mo | Bibliothèque de skills, non versionnée |
| GGUF local (option) | 1 à 8 Go et plus | Un fichier par modèle servi |

**Minimum 10 Go**, **confortable 40 Go et plus**. Le vrai risque n'est pas le build mais `data/` : pièces jointes, cerveaux de session et base SQLite vivent dans le même dossier. Prévoyez de la marge et une sauvegarde (voir [21 — Sauvegarde](21-sauvegarde.md)).

Le build lui-même est gourmand en inodes et en espace temporaire (Vite + tsc). Sur un disque à 95 % plein, `npm run build` peut échouer sans message clair.

---

## Réseau et ports

| Port | Qui écoute | Usage | Exposition attendue |
| --- | --- | --- | --- |
| **4310** | app (`HOST`/`PORT`) | SPA, API REST, SSE `/api/copilotkit`, `/health` | loopback, derrière un reverse proxy |
| **5173** | Vite en dev | UI de développement, proxy `/api` → 4310 | loopback uniquement |
| **4311** | microservice navigateur (`BROWSER_PORT`) | lecture de pages pour `WEB_SEARCH_PROVIDER=browser` (2 Chromium en parallèle par défaut, file d'attente bornée) | loopback, ou réseau Docker interne |
| **4312** | superviseur computers (publie 4300) | création/supervision des conteneurs par Dot | **loopback uniquement** |
| 4100 | conteneur computer | API interne du computer | réseau Docker interne, jamais publié |
| 8099 | conteneur computer | aperçu de fichier | interne au conteneur |
| 4000 | LiteLLM (option) | passerelle de modèles | loopback |
| 8080 / 8015 | llama.cpp / Olala (option) | modèles locaux | loopback |

Sources : `src/server/index.ts:26-27` (4310), `vite.config.ts:44-47` (5173, `host: '127.0.0.1'`), `src/browser/index.ts:148-149` (4311), `compose.computers.yml:29-30` (4312 → 4300), `src/server/computer-service.ts:379` (4100), `computer-service.ts:64` (8099), `.env.example:91,178,182` (4000, 8080, 8015).

Trois règles :

1. **N'exposez jamais 4310 directement sur Internet.** Le serveur sert une SPA et une API ; mettez TLS et un proxy devant (voir [24 — Docker](24-deploiement-docker.md#reverse-proxy)).
2. **4312 ne sort jamais du loopback.** Le superviseur monte `docker.sock` : quiconque l'atteint contrôle Docker, donc la machine.
3. **5173 est un port de développement.** Il n'a rien à faire en production.
4. **Les ordinateurs des Dots ne joignent que l'Internet public.** En déploiement hôte, ils sont sur le bridge `docker0` ; appliquez le pare-feu `deployment/computers/firewall.sh` pour leur couper le LAN, l'hôte et les autres conteneurs (voir [20 — Sécurité](20-securite.md)).

En Docker, l'app publie `127.0.0.1:4310:4310` (`compose.yml:7`) et le navigateur n'a aucun port publié : il n'est joignable que par le réseau interne `browser-link` (`compose.yml:40,76-78`).

---

## Sortie réseau

NevaDots fonctionne hors ligne pour l'essentiel (SQLite, SPA, historique), mais plusieurs fonctions exigent du **HTTPS sortant** :

- **Providers de modèles** : `https://api.openai.com/v1` (`package.json`/`.env.example:68`), `https://openrouter.ai/api/v1` (`providers.ts:84`), `https://api.deepseek.com` (`providers.ts:94`), `https://opencode.ai/zen/v1` (`providers.ts:45`).
- **Recherche web** : `WEB_SEARCH_PROVIDER=parallel` (défaut, `.env.example:164`) envoie requêtes et URLs sélectionnées à un service tiers ; `browser` reste local mais lit des pages publiques.
- **OAuth des comptes externes** : Google, Microsoft, Dropbox (`providers` OAuth, `.env.example:193-198`).
- **Corpus RAG** (option) : un service de retrieval séparé, sur votre réseau.
- **Installation** : registre npm (`npm ci`) et CDN Playwright si vous installez Chromium.
- **Télémétrie** : le SDK CopilotKit est actif par défaut et peut remonter un identifiant d'usage ; au démarrage, le journal affiche alors `[CopilotKit Runtime] telemetry enabled`. Pour un hébergement privé, coupez-la avec `COPILOTKIT_TELEMETRY_DISABLED=true` (ou `DO_NOT_TRACK=1`) dans `.env`, puis redémarrez (`.env.example:110-112`). Voir [20 — Sécurité](20-securite.md).

Si votre hébergeur impose un proxy sortant, sachez que les clients HTTP de NevaDots ne lisent pas `HTTPS_PROXY` par défaut (non vérifié dans le dépôt) : prévoyez un routage réseau plutôt qu'une variable d'environnement.

---

## Droits et utilisateur système

L'application n'a **jamais** besoin de root. Elle écrit dans `data/` et lit `.env`. C'est tout.

- Créez un utilisateur dédié (par exemple `nevadots`), propriétaire du dossier d'installation et du dossier de données.
- `sudo` n'est requis que pour installer l'unité systemd, ouvrir un port privilégié (inutile ici) ou gérer Docker.
- **Le groupe `docker` équivaut à root** : monter `docker.sock` (ce que fait le superviseur computers, `compose.computers.yml:52`) donne un contrôle total sur l'hôte. Traitez cette décision comme telle (voir [24 — Docker](24-deploiement-docker.md#limites-connues)).

Permissions typiques :

```sh
sudo useradd --system --create-home --shell /usr/sbin/nologin nevadots
sudo chown -R nevadots:nevadots /opt/nevadots
sudo -u nevadots mkdir -p /var/lib/nevadots
```

Le dossier de données doit être accessible en écriture par cet utilisateur, et **pas** par tout le monde : la base SQLite contient vos conversations en clair.

---

## Outils optionnels

Rien de tout cela n'est requis pour un premier démarrage. Chaque absence dégrade proprement.

| Outil | Active | Comportement si absent |
| --- | --- | --- |
| `pdfcraft-cli` | `read_pdf`, `pdf_edit` | Outils non enregistrés |
| `ocrmypdf` + ghostscript + tesseract (`fra+eng`) | `pdf_ocr` | Outil non enregistré |
| Docker + `docker.sock` | ordinateurs par Dot | Panneau computer inactif |
| Chromium Playwright | `WEB_SEARCH_PROVIDER=browser` | Erreur au démarrage du service navigateur |
| llama.cpp / LiteLLM | modèles locaux | Sélecteur limité aux providers distants |

Les chemins des binaires PDF sont surchargeables : `PDFCRAFT_CLI_PATH` (`pdfcraftCliPath`, `src/server/pdf-tools.ts:33-46`) et `OCRMYPDF_PATH` (`src/server/pdf-write-tools.ts:30`). Sans `PDFCRAFT_CLI_PATH`, le serveur cherche `pdfcraft-cli` dans chaque dossier absolu du `PATH`, puis dans `~/.local/bin` de l'utilisateur du service (un dernier recours hérité existe dans le code pour d'anciennes installations, sans effet sur une installation neuve) ; s'il ne le trouve pas, les outils PDF sont simplement masqués. Sous systemd, le `PATH` du service est souvent réduit : installez le binaire dans un dossier standard ou définissez la variable.

À noter pour dimensionner l'hôte : par défaut, `FOLLOWUPS_ENABLED=1` ajoute un appel modèle annexe asynchrone après chaque réponse texte d'au moins 200 caractères (jusqu'à 3 suggestions, timeout 20 s, concurrence 2) ; `FOLLOWUPS_ENABLED=0` le coupe. Le corpus RAG (`RAG_TIMEOUT_MS`, défaut 300 ms, exemple 6000 ms dans `.env.example` pour un service avec traduction) reste fail-open et ne bloque jamais un tour.

L'image Docker officielle n'embarque volontairement pas ces binaires (`Dockerfile:13-16`) : en Docker, les outils PDF sont absents, et c'est assumé.

---

## Checklist avant de commencer

- [ ] `node -v` affiche `v24.x` ou plus, et le test `node:sqlite` passe.
- [ ] Un utilisateur non-root existe et possède le dossier d'installation.
- [ ] 2 Go de RAM libres (8 Go recommandés), 10 Go de disque (40 Go recommandés).
- [ ] Le port 4310 est libre et restera en loopback.
- [ ] La sortie HTTPS fonctionne vers au moins un provider de modèles.
- [ ] Une décision est prise sur la télémétrie (recommandé : `COPILOTKIT_TELEMETRY_DISABLED=true`).
- [ ] Si vous voulez des ordinateurs par Dot : Docker est installé et vous acceptez le risque `docker.sock`.

Suite : [06 — Installation](06-installation.md).

## À retenir

- **Node 24 est une obligation**, pas une recommandation : `node:sqlite` porte toute la persistance (`package.json:87-89`, `store.ts:1`).
- Le serveur consomme **~160 Mo** mesurés ; le poste de coût réel est le cache cérébral (1 GiB par défaut) et chaque computer (2 GiB).
- Comptez **10 Go de disque minimum**, 40 Go confortables : `data/` grossit avec les pièces jointes et les cerveaux de session.
- Seul le port **4310** doit être joignable (via un proxy TLS) ; **4312 reste en loopback** car il donne accès à Docker.
- Les binaires PDF et Chromium sont **optionnels** : leur absence désactive des outils, elle ne casse pas le serveur.
