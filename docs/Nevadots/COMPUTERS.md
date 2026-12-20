# Un ordinateur par Dot

NevaDots connecte chaque spécialiste à son propre conteneur via le service computer/supervisor d'[OpenBot](https://github.com/CopilotKit/OpenBot). L'identifiant du Dot détermine son conteneur et ses volumes persistants. Fichiers et profils navigateur survivent au stop/start ; ils sont séparés des pages d'espaces et de l'historique de conversation.

Les outils computer exposés au même agent que le chat web, les tâches planifiées et la délégation de calcul vocale obéissent à des permissions **par Dot** (navigateur, fichiers, terminal), sauvegardées côté serveur et vérifiées par le serveur. Elles démarrent désactivées. Aucune action ne retombe sur l'hôte applicatif quand le service computer est indisponible.

## Démarrage en développement local

Docker Engine + Compose v2 + BuildKit requis. Application sur Node.js 24 (voir [SETUP.md](SETUP.md)). Deux secrets aléatoires distincts (24+ caractères) dans `.env` :

```dotenv
COMPUTER_SUPERVISOR_URL=http://127.0.0.1:4312
COMPUTER_SUPERVISOR_TOKEN=REMPLACER_PAR_UN_SECRET_ALÉATOIRE
COMPUTER_TOKEN=REMPLACER_PAR_UN_AUTRE_SECRET_ALÉATOIRE
COMPUTER_NAMESPACE=nevadots
```

Le token superviseur autorise les requêtes de cycle de vie. Le token computer est une clé maîtresse dont un credential **par Dot** est dérivé (HMAC) — la maîtresse reste dans l'app et le superviseur ; aucun conteneur ne la reçoit.

```sh
docker compose -f compose.computers.yml build computer-image computer-image-dev computer-supervisor
docker compose -f compose.computers.yml up -d computer-supervisor
npm run dev
```

Le service `computer-image` (et sa variante `computer-image-dev` utilisée par le superviseur) est une cible de build, pas un conteneur à faire tourner. Le superviseur crée le conteneur d'un Dot au démarrage de son ordinateur. L'overlay `compose.computers-app.yml` relie une app conteneurisée au réseau du superviseur ; seul le superviseur monte le socket Docker.

## Utiliser l'ordinateur

- **Navigateur** : navigation et inspection de la page courante (captures, snapshots d'éléments). Les profils gardent cookies et connexions.
- **Contrôle** : pausez l'agent pour cliquer, taper, scroller ; l'agent reprend avec un snapshot frais.
- **Fichiers** : navigateur de lignes cliquables (`..`, tri), lecture/écriture dans le workspace, accusé + `append` + confirmation d'écrasement. Chemins relatifs au workspace uniquement. Distinct des pièces jointes du chat.
- **Terminal** : commandes bornées (plafond 10 min) dans le conteneur, flux d'activité exec en direct. La sortie n'exécute jamais sur l'hôte applicatif.
- **Activité** : noms d'actions, demandeur, succès/échec — les valeurs saisies, contenus de fichiers et commandes complètes en sont délibérément exclus.

## Bornes

- **CPU 2 cœurs / RAM 2 GiB** par conteneur par défaut (2 147 483 648 octets, configurable via `COMPUTER_CPUS` / `COMPUTER_MEMORY_BYTES`).
- **Disque** : pas de quota dur ; les logs sont bornés (30 Mo) et l'usage disque est visible dans l'onglet Fichiers.
- **Clone git** : hôte public validé, `--depth 1 --single-branch`, transfert borné (500 Mo, kill du groupe au dépassement), `.git/config` neutralisé après usage.
- **Isolation** : isolation Docker standard (noyau partagé). `COMPUTER_RUNTIME=runsc` sélectionne un runtime gVisor — voir « Durcir avec gVisor (runsc) » ci-dessous. Accès shell = programmes et réseau dans le conteneur ; c'est le niveau de confiance à accepter.

### Durcir avec gVisor (runsc)

Par défaut, les conteneurs des Dots tournent avec le runtime Docker standard (`runc`, noyau partagé avec l'hôte). `COMPUTER_RUNTIME=runsc` les fait tourner sous gVisor : un noyau virtuel qui intercepte les appels système du conteneur et réduit la surface d'évasion vers l'hôte. C'est la voie d'attaque la plus probable qui est durcie (un Dot qui s'échappe de son conteneur). runsc ne protège pas le superviseur lui-même (il tourne toujours sous `runc`) et ne remplace pas le proxy socket (voir « Risque accepté ») — le montage du socket reste en place.

**Installer (Debian/Ubuntu, méthode recommandée, paquet apt).** D'après la [doc d'installation gVisor](https://gvisor.dev/docs/user_guide/install/) :

```sh
curl -fsSL https://gvisor.dev/archive.key | sudo gpg --dearmor -o /usr/share/keyrings/gvisor-archive-keyring.gpg
echo "deb [arch=$(dpkg --print-architecture) signed-by=/usr/share/keyrings/gvisor-archive-keyring.gpg] https://storage.googleapis.com/gvisor/releases release main" | sudo tee /etc/apt/sources.list.d/gvisor.list > /dev/null
sudo apt-get update && sudo apt-get install -y runsc
```

Le paquet configure Docker automatiquement quand Docker est installé. Vérifier : `runsc --version`, puis `docker info` doit lister `runsc` parmi les runtimes, et `docker run --rm --runtime=runsc hello-world` doit réussir.

**Activer.** Dans `.env` : `COMPUTER_RUNTIME=runsc`, puis redémarrer le superviseur (`docker compose -f compose.computers.yml up -d computer-supervisor`). Les conteneurs déjà créés gardent leur runtime ; seuls les nouveaux conteneurs (ou recréés) tournent sous runsc.

**Vérifier.** Démarrer l'ordinateur d'un Dot, puis inspecter son conteneur : `docker inspect <conteneur>` doit afficher `"Runtime": "runsc"` sous `HostConfig`. Si ce n'est pas le cas, le superviseur n'a pas pris la variable (vérifier le `.env` et le redémarrage du superviseur).

gVisor peut refuser certains appels système exotiques et ralentir les charges lourdes — si un Dot se comporte bizarrement sous runsc, tester sans pour isoler.

## Réseau et pare-feu des ordinateurs

En déploiement hôte (app systemd), les ordinateurs des Dots tournent sur le **bridge Docker par défaut `docker0`** (`172.17.0.0/16`) et `COMPUTER_NETWORK` doit rester **vide** dans `compose.computers.yml`. Avec un réseau dédié, le superviseur OpenBot ne publie plus les ports des ordinateurs (`127.0.0.1:<port>`) et l'app hôte — qui ne résout pas `<conteneur>:4100` — perd l'écran, le terminal et le navigateur des Dots.

Sans filtrage, un conteneur Dot peut joindre le LAN (`<réseau-lan>` : NevaDots, RAG, autres machines, routeur), l'hôte (`<ip-hôte>:4310`, SSH…) et les autres réseaux Docker. Le script `deployment/computers/firewall.sh` (à lancer en **root sur l'hôte**) restreint les ordinateurs des Dots à l'**Internet public uniquement** :

- chaîne `NEVADOTS-COMPUTERS-FWD` en tête de `DOCKER-USER` : DROP des connexions **NEW** depuis le sous-réseau des Dots vers toutes les plages non-publiques (miroir de `isPublicAddress` : `10/8`, `172.16/12`, `192.168/16`, `100.64/10`, `169.254/16`, `127/8`, `224/4`, `240/4`, plages de test, etc.) ;
- chaîne `NEVADOTS-COMPUTERS-IN` en tête d'`INPUT` : DROP des connexions NEW des Dots vers l'hôte (l'app garde son écoute : pas besoin de la lier à loopback) ;
- seules les connexions **NEW** sont coupées : les réponses des conteneurs (ESTABLISHED/RELATED) vers l'app et le superviseur passent toujours.

### Prérequis : `docker0` dédié aux ordinateurs des Dots

Le filtrage s'applique à **tout** le sous-réseau `docker0` : il ne doit contenir que des conteneurs `opendots-computer-*`. Le script refuse de s'appliquer si un autre conteneur est attaché au bridge (`COMPUTER_ALLOW_SHARED_BRIDGE=1` pour l'assumer, ces conteneurs seraient alors filtrés aussi). Vérifier avant :

```sh
docker network inspect bridge --format '{{range .Containers}}{{.Name}} {{.IPv4Address}}{{"\n"}}{{end}}'
```

Si un service non-Dot partage `docker0`, le déplacer sur un autre réseau (ou accepter qu'il soit restreint à l'Internet public lui aussi).

### DNS

Sur le bridge par défaut, il n'y a pas de DNS interne Docker (`127.0.0.11`) : le conteneur interroge directement les `nameserver` de l'hôte. Le script lit `/etc/resolv.conf` (ou `COMPUTER_DNS_SERVERS`) et place un **ACCEPT UDP/TCP 53** vers ces résolveurs IPv4 avant les DROP — indispensable si le résolveur est dans `10.0.0.0/8` (sinon toute la navigation casse). Alternative : fixer des DNS publics dans `/etc/docker/daemon.json` (`{"dns": ["1.1.1.1", "9.9.9.9"]}`) puis recréer les conteneurs Dots.

### Installation (root sur l'hôte)

```sh
sudo install -m 755 deployment/computers/firewall.sh /usr/local/sbin/opendots-computers-firewall
sudo install -m 644 deployment/computers/opendots-computers-firewall.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now opendots-computers-firewall.service
```

Le script est idempotent (`apply|remove|status`) ; la unité est `PartOf=docker.service` et réapplique les règles à chaque redémarrage de Docker (elle attend la chaîne `DOCKER-USER`). Contrôle : `systemctl status opendots-computers-firewall`, `sudo iptables -S NEVADOTS-COMPUTERS-FWD`, `sudo iptables -S NEVADOTS-COMPUTERS-IN`.

### Vérifier depuis un vrai conteneur Dot

```sh
DOT=$(docker ps --filter name=opendots-computer- --format '{{.Names}}' | head -1)
# Bloqués (timeout / refus) :
docker exec "$DOT" curl -m 3 -sS http://<ip-service-lan>:<port>/health
docker exec "$DOT" curl -m 3 -sS http://<ip-hôte>:4310/health
docker exec "$DOT" curl -m 3 -sS http://<ip-routeur>/
# Autorisés :
docker exec "$DOT" getent hosts example.com     # DNS
docker exec "$DOT" curl -m 5 -sS -o /dev/null -w '%{http_code}\n' https://example.com
docker exec "$DOT" git clone --depth 1 https://github.com/octocat/Hello-World.git /tmp/hw
```

Vérifier aussi dans l'app : écran, terminal et navigateur d'un Dot toujours fonctionnels, puis après `sudo systemctl restart docker` que les règles sont toujours là. Limite : filtrage IPv4 seulement (le bridge par défaut de Docker est sans IPv6 sauf configuration explicite).

Un conteneur lancé hors Compose (`docker run`) atterrit sur `docker0` : le script refuse alors de s'appliquer. Déplacez-le sur un réseau à lui (`docker network create <réseau>`, `docker network connect <réseau> <conteneur>`, `docker network disconnect bridge <conteneur>`). Si vous changez `COMPUTER_NAMESPACE`, adaptez aussi `Environment=COMPUTER_NAMESPACE=...` dans l'unité systemd (la valeur fournie est `opendots`, alors que l'exemple `.env` ci-dessus utilise `nevadots` : gardez le même namespace des deux côtés). La ligne `Documentation=` de l'unité fournie pointe un chemin propre à la machine de l'auteur : adaptez-la à votre installation (ou retirez-la).

## Risque accepté : socket Docker du superviseur

Le superviseur monte le socket Docker de l'hôte (`compose.computers.yml:52` : `${ENGINE_SOCKET:-/var/run/docker.sock}:/var/run/docker.sock`). C'est volontaire — c'est comme ça qu'il crée les conteneurs des Dots — mais c'est le plus gros risque unitaire du système.

**Blast radius.** Le socket Docker est la télécommande de Docker : qui le contrôle peut créer n'importe quel conteneur, y compris privilégié, et monter n'importe quel dossier de l'hôte. Une compromission du superviseur = root sur la machine hôte. Les conteneurs des Dots, eux, ne montent pas le socket : un Dot qui s'échappe de son conteneur n'obtient pas le socket.

**Ce qui est trusted (et pourquoi le risque est accepté pour l'instant).** Le port du superviseur n'écoute qu'en loopback ; les requêtes de cycle de vie exigent le token superviseur ; les conteneurs des Dots sont non privilégiés, bornés (2 CPU / 2 GiB par défaut), et peuvent tourner sous gVisor (voir ci-dessus). Les comptes multi-utilisateurs sont implémentés côté application, mais chaque compte reste un utilisateur de la même instance et de la même machine hôte : l'isolation entre comptes n'atténue pas une compromission du superviseur. Le vrai correctif — un proxy socket qui ne laisserait passer que les appels de cycle de vie nécessaires et refuserait les montages de chemins hôte — est un chantier à part, différé (un composant de plus à maintenir, du coût opérationnel).

**Ce qui changerait la décision.** Superviseur exposé au-delà du loopback, ou compromission avérée du superviseur (ou besoin d'isoler des comptes au niveau machine) → le proxy socket devient obligatoire, et le montage direct du socket doit être retiré.

## Vérifier

Deux Dots, capacités testées : fichier écrit par le premier invisible pour le second ; persistance stop/start ; session navigateur après redémarrage ; prise/reprise de contrôle ; permissions désactivées ; comportement en pause. Un statut « indisponible » peut signifier daemon Docker arrêté, image non buildée, credentials divergents ou adresse computer injoignable — ce n'est jamais un prétexte à retomber sur l'hôte.

Changement de token maîtresse ou d'image : le superviseur remplace les conteneurs qu'il possède à leur prochaine requête ensure (volumes profil/workspace conservés, activité en cours terminée) — coordinatez avec le travail actif.
