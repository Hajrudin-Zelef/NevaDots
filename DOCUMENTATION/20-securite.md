# Sécurité : posture réelle et durcissement

NevaDots est une application personnelle auto-hébergée : la surface d'attaque n'est pas celle d'un SaaS multi-tenant, mais elle reste réelle dès que le port est exposé. Ce document décrit les mécanismes **tels qu'ils sont codés**, ce que l'opérateur doit faire de son côté, et se termine par une checklist avant exposition publique.

Références principales : `src/server/app.ts`, `src/server/secrets.ts`, `src/server/net-security.ts`, `src/server/store.ts`, `src/server/computer-service.ts`, `src/browser/transport.ts`, `src/server/index.ts`.

## 1. Authentification

### Ce qui est codé

- **Une seule authentification : le cookie de session.** L'auth par `Authorization: Bearer <OWNER_TOKEN>` a été retirée du middleware (`app.ts:344-348`). `OWNER_TOKEN` ne sert plus qu'au déchiffrement legacy de secrets (voir §4).
- Cookie `nevadots-session` : `HttpOnly`, `SameSite=Lax`, `Secure` si HTTPS, id aléatoire haché SHA-256 côté base (`app.ts:48-60`, `auth-store.ts:129-131`).
- Mot de passe : argon2id (64 MiB, t=3, p=1), 12 caractères minimum, et vérification d'un hash factice quand le compte n'existe pas, pour ne pas révéler son existence par le temps de réponse (`auth-store.ts:20-26`, `111-125`).
- **Fail-closed au boot** : sans `ADMIN_MASTER_PASSWORD`, le process refuse de démarrer (`index.ts:32`). C'est le contrôle qui garantit qu'un serveur sans configuration d'administration ne tourne pas.
- Rate-limit anti-brute-force dédié : 5/minute/IP sur login, reset, bootstrap et suppression de compte, **toujours actif** même si le rate-limit général est à 0 (`app.ts:238-261`).
- Journal `auth_audit` : connexions réussies/échouées, bootstrap, créations/suppressions, resets (`auth-store.ts:537-548`).

### Ce que l'opérateur doit faire

- Choisir un `ADMIN_MASTER_PASSWORD` long et unique. Il sert au bootstrap **et** à la suppression de compte : sa compromission permet de créer ou détruire des comptes.
- Ne pas réutiliser ce mot de passe comme mot de passe de compte.
- Ne pas exposer `/bootstrap` après création du premier compte : la route répond 409, mais autant ne pas publier l'URL.

## 2. Gardes de requête (host, origine, CSRF, type, taille)

Tout passe par un middleware unique sur `/api/*` (`app.ts:277-407`) :

1. **Host autorisé** : `localhost`, `127.0.0.1`, `[::1]` et les hôtes de `APP_ORIGIN`. Sinon 403 « Unrecognized host » (`app.ts:304-311`).
2. **Origine** : si l'en-tête `Origin` est présent et différent de `null`, il doit figurer dans `APP_ORIGIN` (ou l'origine de la requête). Sinon 403 (`app.ts:312-332`). `Origin: null` est toléré mais reste bloqué par la garde suivante.
3. **Fetch Metadata** : `Sec-Fetch-Site: cross-site` → 403, sauf le `GET /api/external-accounts/callback` (navigation OAuth légitime, sans session) (`app.ts:333-343`).
4. **Session** : toutes les routes `/api/*` sauf `/api/auth/{login,logout,reset,bootstrap}` et le callback exigent une session valide → 401 (`app.ts:349-363`). Une exception : `GET /api/skills/bundle` sort du middleware **avant** les gardes host/origin/session, parce que le conteneur du Dot l'appelle sans cookie — l'authentification est alors le ticket à usage unique vérifié par la route elle-même (`app.ts:280-286`, `skill-routes.ts:16-21`).
5. **Content-Type** : hors `GET/HEAD`, seuls `application/json`, `multipart/form-data` et les formulaires `/api/auth/*` sont acceptés → 415 (`app.ts:392-405`).
6. **Taille** : corps JSON ≤ 1 Mo, upload ≤ 60 Mo (`bodyLimit`, `app.ts:264-276`) → 413.

Autres en-têtes globaux : `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, CSP stricte `default-src 'self'`, `frame-ancestors 'none'` (`index.ts:199-207`). Les pages `/login`, `/reset`, `/bootstrap` ont leur propre CSP encore plus fermée (`app.ts:79-88`).

Les avatars (`/dots/*`) sont protégés : refus des embeds cross-site, `Cross-Origin-Resource-Policy: same-origin`, `Referer` vérifié, session exigée (`index.ts:209-224`).

### Côté opérateur

- **Définir `APP_ORIGIN`** avec l'origine publique exacte (schéma + hôte + port, sans slash). C'est ce qui autorise votre domaine et rejette les autres.
- **`TRUST_PROXY=true` uniquement derrière un reverse-proxy de confiance.** Sans proxy, l'adresse du socket est utilisée ; avec le flag, le premier `X-Forwarded-For` est lu. Mal configuré, n'importe qui peut forger XFF et faire tourner les buckets de rate-limit (`rateLimitKey`, `app.ts:187-201`).
- **TLS obligatoire** en exposition publique : sans HTTPS, le cookie n'a pas `Secure` et le mot de passe circule en clair.

## 3. Validation des entrées

- Les corps sont validés par **zod en mode `.strict()`** : un champ inconnu fait échouer la requête. Exemples : `PUT /api/external-accounts/:id`, `POST /api/external-accounts/complete`, `POST /api/auth/login`, `POST /api/auth/users` (`app.ts:422-432`, `644-657` ; `external-accounts.ts:1113-1119`).
- Les erreurs de validation renvoient un message fixe, jamais le détail zod : `errorResponse` mappe `ZodError` → 400 générique et ne renvoie `error.message` que pour des erreurs explicitement classées sûres (`src/server/error-response.ts`).
- Les identifiants de chemin (`:id`) sont validés quand ils servent à construire un chemin de fichier (UUID strict pour les pièces jointes, `pdf-tools.ts:73`).

**Action opérateur** : rien à faire, mais ne jamais ajouter une route sans schéma zod strict ni sans passer par `errorResponse` — c'est la convention du dépôt.

## 4. Secrets au repos

### Mécanisme

`src/server/secrets.ts` :

- AES-256-GCM, clé dérivée par **scrypt** depuis une clé unique.
- Format versionné : `enc2:<salt b64>:<iv b64>:<tag b64>:<cipher b64>` — **sel aléatoire par valeur**.
- Ancien format `enc1:` (sel fixe) encore lisible, re-scellé en `enc2` au boot quand possible.
- **La clé de scellage est `SECRETS_KEY` et rien d'autre** (`resolveSecretKey`). `OWNER_TOKEN` n'est accepté qu'en **lecture legacy** (`resolveLegacySecretKey`), jamais pour sceller.
- **Fail-closed** : sans `SECRETS_KEY`, `encryptSecret` jette. Les stores refusent d'enregistrer une clé de provider, un token MCP ou un credential de connecteur. Jamais de repli en clair.
- Au boot, si des secrets legacy existent sans `SECRETS_KEY`, la migration (`ConnectionStore.migrateTokens`) jette → le serveur ne démarre pas. C'est voulu (`connection-store.ts:175-193`).

Ce qui est chiffré : clés de providers (saisies dans Réglages ou via `.env` puis persistées), tokens MCP, credentials de comptes externes, refresh tokens OAuth.

**Ce qui n'est PAS chiffré** : les conversations, messages, pages, mémoires, réglages, consommation. Ils sont en clair dans le fichier SQLite. Protégez le fichier (permissions, disque chiffré, sauvegardes chiffrées — voir [21 — Sauvegarde](21-sauvegarde.md)).

### Action opérateur

- Générer `SECRETS_KEY` avec un générateur cryptographique (`openssl rand -base64 32`), la stocker dans `.env` avec des permissions `600`, et **la sauvegarder hors du serveur**.
- Ne **jamais** faire tourner `SECRETS_KEY` sans plan : tous les secrets stockés deviennent illisibles, il faut les ressaisir.
- Ne pas mettre `SECRETS_KEY` dans un fichier versionné, une image Docker ou un gestionnaire de secrets accessible au conteneur des Dots.

## 5. Anti-SSRF

`src/server/net-security.ts` est la source unique (le service browser ré-exporte une version stricte) :

- `validateUrl` : HTTP/HTTPS uniquement, pas de credentials dans l'URL, ports 80/443 par défaut, refus de `localhost`, `.local`, et de toute adresse non publique après résolution DNS.
- `isPublicAddress` bloque : `0.0.0.0/8`, `10/8`, `100.64/10`, `127/8`, `169.254/16`, `172.16/12`, `192.168/16`, `224/4`, les plages de test, `2001:db8::/32`, `2002::/16`, etc.
- `validateMcpUrl` réserve le loopback au compte **Admin** (serveur MCP local, n'importe quel port) ; un compte Utilisateur ne peut viser que le public, et les redirections MCP sont revalidées à chaque saut (max 3, `Authorization` retiré en changement d'origine).
- Le service browser **épingle la résolution DNS** et refuse tout redirect avant que Playwright ne voie le `Location` (`src/browser/transport.ts:4-41`), avec un plafond de 5 Mo et un timeout de 10 s.

Résidus assumés : la vérification DNS et le fetch sont deux moments distincts (TOCTOU). Pour MCP, le SDK re-résout à chaque appel ; pour le navigateur, le fetch se fait dans le conteneur et n'est pas épinglable. Ce n'est pas une garantie absolue, c'est une réduction de surface.

**Action opérateur** : ne pas exposer de services sensibles sur le loopback de la machine qui héberge NevaDots. Le loopback est explicitement autorisé pour MCP : un Dot compromis peut atteindre ce qui écoute en local.

## 6. Bornes d'exécution (sandbox, fichiers, PDF)

| Borne                      | Valeur                                                                            | Source                                               |
| -------------------------- | --------------------------------------------------------------------------------- | ---------------------------------------------------- |
| Commande shell (`exec`)    | 600 s                                                                             | `computer-service.ts:101`                            |
| Action navigateur/fichiers | 45 s                                                                              | `computer-service.ts:96`                             |
| Clone git                  | `--depth 1 --single-branch`, 500 Mo, kill du groupe au dépassement                | `computer-service.ts:114`, `computer-service.ts:975` |
| `.git/config`              | neutralisé après clone, échec = clone supprimé + erreur                           | `computer-service.ts:990-1020`                       |
| Upload                     | 20 fichiers max, 50 Mo/fichier, 60 Mo agrégat                                     | `attachment-routes.ts:12-14`                         |
| Type réel du fichier       | magic bytes (PDF, PNG, JPEG, GIF, WebP, BMP, TIFF, ICO) ; mismatch → type `other` | `magic-bytes.ts`                                     |
| Rendu PDF                  | PNG ≤ 8 Mo/page, page signalée au-delà                                            | `pdf-tools.ts:24`                                    |
| Spec de pages PDF          | ≤ 64 caractères, cap vérifié **avant** expansion                                  | `pdf-tools.ts:54`                                    |
| Capture d'écran            | file bornée à 8 par Dot                                                           | `computer-screenshots.ts:8`                          |
| CPU / RAM ordinateur       | 2 cœurs, 2 GiB par défaut (`COMPUTER_CPUS`, `COMPUTER_MEMORY_BYTES`)              | `compose.computers.yml:43-44`                        |
| Sortie live terminal       | 200 000 octets, tail 9 000                                                        | `computer-service.ts:121-122`                        |

Attention : `docs/Nevadots/COMPUTERS.md` annonce « RAM 4 GiB ». Le défaut du template est **2 GiB** ; 4 GiB est une surcharge d'exploitation. Vérifiez votre `COMPUTER_MEMORY_BYTES`.

**Action opérateur** : activer `COMPUTER_RUNTIME=runsc` (gVisor) si vous acceptez la complexité ; le superviseur garde le socket Docker, ce qui reste le plus gros risque unitaire (documenté dans `COMPUTERS.md`). Ne pas exposer le port du superviseur au-delà du loopback.

**Action opérateur — réseau des ordinateurs** : en déploiement hôte, les conteneurs des Dots sont sur `docker0` et peuvent, sans filtrage, joindre le LAN, l'hôte et les autres conteneurs. Appliquer le pare-feu `deployment/computers/firewall.sh` (unité `opendots-computers-firewall.service`) : les Dots n'atteignent plus que l'Internet public (blocage des NEW vers les plages non-publiques, DROP `INPUT` depuis le sous-réseau, DNS autorisé, réponses établies préservées). Prérequis : `docker0` ne contient que des `opendots-computer-*` ; procédure et tests dans `docs/Nevadots/COMPUTERS.md`.

## 7. Rate limiting, santé, quarantaine

- **Rate-limit API** : fenêtre fixe de 60 s par IP, `RATE_LIMIT_PER_MIN` (défaut 1000, `0` désactive). Purge des buckets expirés au-delà de 10 000 entrées (`app.ts:223-237`).
- **`/health`** : non authentifié, 200 si la base répond, 503 sinon (`app.ts:1109-1116`). Utilisé par le `HEALTHCHECK` Docker.
- **Quarantaine SQLite** : une valeur `settings` illisible n'est pas perdue — elle est copiée dans `settings_quarantine` (append-only, avec date et raison) puis les réglages repartent des défauts (`store.ts:300-358`). Le runner ignore au boot les lignes JSON corrompues sans les supprimer (`sqlite-runner.ts:107-153`).
- **Shutdown propre** : `SIGTERM`/`SIGINT` → arrêt du runner, fermeture du serveur, fermeture des stores, délai de 8 s (`shutdown.ts`). `unhandledRejection` est journalisé sans tuer le process ; `uncaughtException` déclenche un arrêt propre (`index.ts:316-322`).

**Action opérateur** : laisser `RATE_LIMIT_PER_MIN` à sa valeur par défaut derrière un proxy ; le baisser seulement si vous constatez un abus, car l'UI fait du polling.

## 8. Télémétrie

Le fork n'utilise pas CopilotKit Intelligence : les conversations restent dans SQLite. Il reste le transport de télémétrie du SDK amont (`docs/Nevadots/TELEMETRY.md`) : étapes de configuration et création de runtime, avec un `installation_id` aléatoire. Aucun contenu de message, clé, URL, chemin, modèle ou email.

**Désactivation (recommandée)** :

```dotenv
COPILOTKIT_TELEMETRY_DISABLED=true
# ou
DO_NOT_TRACK=1
```

`npm test` force déjà `DO_NOT_TRACK=1`. La désactivation purge la file locale sans toucher aux données.

## 9. « Les secrets ne partent jamais au client »

- Les clés de providers sont chiffrées et jamais renvoyées : l'UI ne reçoit qu'un booléen `configured` (`providersView`, `providers.ts:208-217`).
- Les comptes externes n'exposent que `login`, `authMode`, `needsReauth` (`external-accounts.ts:692-732`).
- Les tokens MCP n'exposent qu'un `hasToken` (`connection-store.ts:203-215`).
- Les pièces jointes sont servies derrière la session et un contrôle de propriétaire (404 sinon).
- Les erreurs renvoyées au client sont filtrées : pas de `error.message` brut d'une exception non classée (`error-response.ts`).

## 10. Checklist de durcissement avant exposition publique

À faire dans l'ordre. Chaque point est vérifiable.

1. **TLS terminé** par un reverse-proxy (Caddy, nginx, Traefik) et **redirection HTTP → HTTPS**. Sans TLS, le cookie n'est pas `Secure`.
2. **`APP_ORIGIN=https://<votre-domaine>`** exact, sans slash final. Tester : une requête `Origin: https://evil.example` doit répondre 403.
3. **`TRUST_PROXY=true`** seulement si le proxy est le seul à pouvoir joindre l'app (bind loopback, pare-feu).
4. **`HOST=127.0.0.1`** et publication du port par le proxy uniquement. Ne pas exposer 4310 directement.
5. **`ADMIN_MASTER_PASSWORD`** fort, unique, stocké hors du dépôt. Vérifier que le serveur démarre (sinon il refuse).
6. **`SECRETS_KEY`** générée, permissions `600`, sauvegardée hors serveur. Vérifier qu'un redémarrage ne casse pas les clés de providers.
7. **`DATABASE_PATH` et `data/`** sur un disque aux permissions restreintes (`700` sur le dossier, `600` sur la base et le WAL). La base contient les conversations en clair.
8. **Comptes** : un compte par personne, pas de partage. Admin réservé à l'administration. Limites mensuelles posées pour les comptes non-admin.
9. **Rate-limit** : `RATE_LIMIT_PER_MIN` non nul ; vérifier le 429 sur une rafale de `/api/auth/login`.
10. **Télémétrie** coupée (`COPILOTKIT_TELEMETRY_DISABLED=true`).
11. **Ordinateurs** : `COMPUTER_SUPERVISOR_URL` en loopback, `COMPUTER_CPUS`/`COMPUTER_MEMORY_BYTES` bornés, `COMPUTER_RUNTIME=runsc` si possible. Ne pas monter le socket Docker ailleurs que sur le superviseur.
12. **Recherche web** : si `WEB_SEARCH_PROVIDER=parallel`, accepter que les requêtes et URLs choisies partent chez un tiers ; sinon `browser` (service isolé) ou `disabled`.
13. **Sauvegardes** chiffrées et testées (voir [21](21-sauvegarde.md)) — une base non sauvegardée est la panne la plus probable.
14. **`/health`** supervisé par votre outil de monitoring ; alerter sur 503.
15. **Journaux** : vérifier qu'aucun secret n'y apparaît (`journalctl -u <service> | grep -i "secret\|token"` doit être vide hors messages d'erreur génériques).

### Pièges de configuration constatés dans le dépôt

- `compose.yml` (déploiement Docker amont) exige `ADMIN_MASTER_PASSWORD` dès `docker compose up` (fail-fast) ; `SECRETS_KEY` est transmis mais optionnel au démarrage (sans lui, aucun secret ne peut être stocké). `OWNER_TOKEN` n'y est plus requis (legacy lecture seule, 2026-12-19).
- `docs/Nevadots/ACCOUNTS.md` annonce `SameSite=Strict` : le code utilise `Lax` (nécessaire au retour OAuth).

## À retenir

- Une seule auth : cookie de session `HttpOnly` + `SameSite=Lax` + `Secure` en HTTPS ; `Bearer`/`OWNER_TOKEN` n'authentifient plus rien.
- Fail-closed partout : pas de `ADMIN_MASTER_PASSWORD` → pas de démarrage ; pas de `SECRETS_KEY` → pas de stockage de secret, jamais en clair.
- Les gardes host/origin/`Sec-Fetch-Site`, le Content-Type et les limites de taille sont dans un middleware unique (`app.ts`) — c'est là qu'ajouter une route.
- SSRF : liste de plages bloquées centralisée, DNS vérifié avant fetch, loopback autorisé **pour MCP uniquement** ; le résidu TOCTOU est documenté.
- Ce qui est chiffré : secrets (clés, tokens). Ce qui ne l'est pas : conversations et pages — la protection passe par les permissions disque et le chiffrement des sauvegardes.
- Avant d'exposer : TLS, `APP_ORIGIN` exact, `TRUST_PROXY` seulement derrière un proxy, `SECRETS_KEY` sauvegardée, télémétrie coupée, et vérification que `compose.yml` passe bien les deux variables critiques.
