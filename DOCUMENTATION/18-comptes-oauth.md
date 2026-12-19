# Comptes multi-utilisateurs et OAuth managé

NevaDots n'a pas d'inscription publique : le premier compte Admin est créé par un bootstrap protégé par un mot de passe maître, les suivants par un Admin. Chaque compte est un monde étanche (espaces, Dots, conversations, mémoire, pièces jointes). Les comptes externes (Gmail, Drive, OneDrive, Dropbox…) se connectent soit par token collé, soit par un flux OAuth en deux temps dont les tokens restent chiffrés côté serveur.

Tout ce qui suit est vérifié dans `src/server/auth-store.ts`, `src/server/app.ts`, `src/server/external-accounts.ts` et `src/client/ExternalAccountsSection.tsx`.

## Vocabulaire et fichiers

| Élément | Fichier |
| --- | --- |
| Comptes, sessions, codes reset, audit | `src/server/auth-store.ts` |
| Routes `/api/auth/*`, cookie, gardes | `src/server/app.ts` |
| Comptes externes, OAuth, refresh | `src/server/external-accounts.ts` |
| Appels de service côté agent | `src/server/external-tools.ts` |
| UI comptes / connecteurs | `src/client/AccountsPanel.tsx`, `src/client/ExternalAccountsSection.tsx` |

## Bootstrap du premier Admin

1. Le serveur exige `ADMIN_MASTER_PASSWORD` **au démarrage** : `resolveAdminMasterPassword()` jette si la variable est absente (`auth-store.ts:84-91`, appelée dans `index.ts:33`). Sans elle, le process refuse de démarrer — c'est volontaire.
2. `GET /bootstrap` n'est accessible que si `auth.countUsers() === 0`, sinon redirection vers `/login` (`app.ts:844-849`).
3. `POST /api/auth/bootstrap` compare le mot de passe maître en temps constant (`timingSafeEqual`, `app.ts:590-603`). Un mauvais mot de passe donne 401 **quel que soit** l'état du bootstrap : pas d'énumération.
4. Si un compte existe déjà, la route répond 409 (`app.ts:604-607`).
5. À la création, le premier Admin **réclame les données orphelines** du monde mono-utilisateur : `store.claimOrphans`, `workspace.claimOrphans`, `ensureSeed`, puis `claimOrphanAttachments` (`app.ts:614-622`).

Conséquence pratique : après une migration depuis une install mono-utilisateur, ne créez pas de compte à la main en SQLite avant d'avoir tenté le bootstrap, sinon les données restent orphelines.

## Connexion et mots de passe

- **Pas d'inscription libre.** Les seules routes de création sont le bootstrap et `POST /api/auth/users` (Admin). Il n'existe aucune route « sign up » publique.
- **Hash** : argon2id via `hash-wasm`, sel de 16 octets, `m = 64 MiB`, `t = 3`, `p = 1`, sortie 32 octets (`auth-store.ts:20-26`). Le hash encodé est stocké dans `users.passwordHash`.
- **Longueur** : 12 à 256 caractères (`PASSWORD_MIN_LENGTH = 12`, `auth-store.ts:12`).
- **Anti-énumération** : si l'utilisateur n'existe pas, le serveur vérifie quand même un hash factice (`verifyPasswordOrDummy`, `auth-store.ts:111-125`) ; le message d'échec est identique pour compte inexistant, mot de passe faux et compte désactivé (`app.ts:451-461`).
- **Compte désactivé** : `users.disabled = 1` bloque la connexion, sans message distinct (`app.ts:458`). Limites réelles, à connaître : **aucune route ni aucun écran ne pose ce champ** (`setUserDisabled` existe dans `auth-store.ts` mais n'est appelé nulle part), et le passer à 1 en base **ne révoque pas** les sessions déjà ouvertes, qui restent valides jusqu'à leur expiration. Pour couper un accès tout de suite, supprimez le compte ou changez son mot de passe (ce qui révoque ses sessions). Sans conséquence sur une instance à un seul propriétaire ; à compléter avant d'ouvrir NevaDots à d'autres comptes.
- **Rate-limit dédié** : 5 tentatives/minute/IP sur `login`, `reset`, `bootstrap` et `DELETE /api/auth/users/:id` (`AUTH_RATE_LIMIT_PER_MIN`, `app.ts:232`). Ce bucket reste actif même si `RATE_LIMIT_PER_MIN=0`. Derrière un proxy (`TRUST_PROXY=true`), l'IP est l'entrée la plus à **droite** de `X-Forwarded-For`, celle que votre proxy ajoute : depuis le 2026-12-19, changer l'en-tête à chaque essai ne contourne plus ce bucket.
- **Journal d'audit** : table `auth_audit` (`login_ok`, `login_failed`, `bootstrap_ok`, `password_reset`, `user_created`, `user_deleted`…), lisible par un Admin via `GET /api/auth/audit` (100 derniers). Aucune donnée sensible (`auth-store.ts:537-548`).

Il n'y a **pas** de verrouillage de compte après N échecs : seul le rate-limit IP ralentit une attaque en ligne.

## Session

- Cookie `nevadots-session`, `Path=/`, `HttpOnly`, **`SameSite=Lax`**, `Secure` ajouté si la requête est HTTPS (`sessionCookie`, `app.ts:48-60`).
- Le cookie ne contient qu'un identifiant aléatoire de 32 octets ; la session vit côté serveur et l'id est stocké **haché en SHA-256** (`auth-store.ts:129-131`, `445-469`). Une fuite de la base ne donne pas de session utilisable.
- Durées : **24 h d'inactivité** (`SESSION_IDLE_MS`) et **7 jours maximum** (`SESSION_MAX_MS`) (`auth-store.ts:15-17`). Une session expirée est supprimée à la lecture.
- Révocation : `POST /api/auth/logout`, changement de mot de passe par un Admin, reset de mot de passe → toutes les sessions du compte sont supprimées (`app.ts:474-481`, `733-755`, `auth-store.ts:494-496`).
- Purge horaire des sessions et codes expirés (`setInterval` 1 h, `index.ts:205-214`).

**Pourquoi Lax et non Strict** : au retour d'une danse OAuth (navigation top-level depuis le fournisseur d'identité vers NevaDots), un cookie `Strict` n'est pas envoyé et l'utilisateur revient « déconnecté » (`app.ts:41-47`). Le CSRF reste couvert par les gardes `Origin` + `Sec-Fetch-Site`.

> Écart de documentation à connaître : `docs/Nevadots/ACCOUNTS.md` annonce `SameSite=Strict`. Le code dit `Lax`. C'est le code qui fait foi.

## Rôles et portée des données

- Rôles : `admin` et `user` (`UserRole`, `auth-store.ts:28`). Le rôle est posé à chaque requête depuis la table comptes, **fail-closed** : un `userId` introuvable n'est jamais Admin (`app.ts:378-382`).
- Le middleware remplace les singletons par des stores **portés par la session** : `store.forUser`, `workspace.forUser`, `pages.forUser`, `computers.forUser` (`app.ts:383-403`). Un store non porté ne voit rien et refuse d'écrire (`workspace.ts:20-39`).
- Une ressource d'autrui répond **404**, pas 403 : l'existence n'est pas révélée.
- Limites par compte (Phase E) : `allowedProviders`, `allowedModels`, `monthlyLimitUsd`, `maxDots` (`auth-store.ts:36-44`). Un Admin est toujours sans restriction (listes forcées à `NULL`, `auth-store.ts:247-259`), mais une limite mensuelle explicite s'applique quand même.
- Suppression d'un compte : mot de passe maître + `confirm: true`, jamais soi-même, jamais le dernier Admin, données effacées par `platform.deleteUserData` avant `auth.deleteUser` (`app.ts:780-817`). Le journal d'audit est conservé.
- **Dernier Admin protégé** : rétrograder le dernier compte Admin en Utilisateur est refusé (`Cannot demote the last admin account.`, 400, `app.ts:729-735`), comme sa suppression. Sans Admin, la gestion des comptes deviendrait inaccessible.
- **Isolation du runtime** : `GET /api/copilotkit/info` ne liste que les Dots du compte appelant (le runtime connaît ceux de tous les comptes) ; un serveur MCP local (loopback) n'est accessible qu'à un Admin ; les outils PDF refusent une pièce jointe d'un autre compte.

## Mot de passe oublié : la limite réelle

Le flux `/reset` existe (formulaire sans JS, `app.ts:486-528`) et consomme un **code à usage unique** (256 bits, stocké haché, TTL 1 h, `auth-store.ts:504-535`).

Mais : **aucune route HTTP ne génère ce code**. `createPasswordReset` n'est appelé que par les tests (`grep` sur `src/` : seul `auth-store.ts` le définit). L'UI Admin ne propose pas de bouton « générer un code ». En pratique, deux options :

1. **Réinitialiser directement en base**, procédure décrite dans `docs/Nevadots/ACCOUNTS.md` (script Node avec `node:sqlite` + `hash-wasm`, service arrêté, base sauvegardée). C'est la voie réellement utilisable.
2. Écrire un petit script qui instancie `AuthStore` et appelle `createPasswordReset(userId)` pour obtenir le jeton brut, puis le transmettre hors ligne. Non vérifié en production : ce n'est pas exposé par l'app.

Ne comptez donc pas sur un « mot de passe oublié » en libre-service.

## Comptes externes : deux modes

Un compte externe est un connecteur (`CONNECTOR_DEFS`, `external-accounts.ts:126-530`) : GitHub, GitLab, Slack, Discord, Notion, Linear, Stripe, Dropbox, Trello, Hugging Face, Gmail, Google Drive, OneDrive, MEGA, SFTP, plus des connecteurs manuels libres.

- **Mode manuel** : l'utilisateur colle un token ; il est validé en direct (`def.validate`), puis chiffré. C'est le comportement historique, toujours disponible.
- **Mode OAuth managé** : disponible seulement pour `gmail`, `drive`, `onedrive` et `dropbox`, et seulement si les variables d'environnement du client OAuth sont renseignées (`oauthAvailable`, `external-accounts.ts:791-799`). Sinon le connecteur retombe en manuel avec un message explicite : « OAuth non configuré (`GOOGLE_CLIENT_ID` manquant). Collez un token manuel en attendant. »

Un connecteur n'est appelable par l'agent que s'il expose une API HTTP (`apiBase` non vide) et s'il est connecté (`callableServices`, `external-accounts.ts:760-764`). MEGA et SFTP ne le sont pas.

## Flux OAuth en deux temps

Le callback OAuth est une **navigation cross-site** : il ne peut pas dépendre d'un cookie de session. D'où le découpage :

```
1. GET /api/external-accounts/:id/authorize        (authentifié)
   → état aléatoire (24 octets hex), lié au userId, TTL 10 min
   → réponse { url } ; le client fait window.location.href = url

2. Navigation chez le fournisseur (consentement)

3. GET /api/external-accounts/callback?code&state   (ANONYME)
   → vérifie l'état, échange le code, valide le token
   → stocke l'octroi CHIFFRÉ en attente (map en mémoire, TTL 10 min)
   → 302 /?oauth_pending=<state>   ou   /?oauth_error=<id>

4. POST /api/external-accounts/complete { state }   (authentifié)
   → vérifie que l'état appartient bien au compte appelant
   → écrit le compte (authMode: 'oauth')
   → carte « Connecté »
```

Points vérifiés :

- L'état est à usage unique et supprimé dès l'échange (`oauthStates.delete(state)`, `external-accounts.ts:854`).
- Le callback est exempté de la garde `Sec-Fetch-Site: cross-site` **uniquement** pour ce `GET` précis (`app.ts:344-354`) ; il n'attache rien tout seul.
- `completeOAuth` refuse un état créé par un autre compte (« Cet état OAuth appartient à un autre compte. ») : c'est l'anti-fixation inter-comptes (`external-accounts.ts:929-948`).
- Les maps d'états et d'octrois en attente sont **en mémoire du process** (plafonnées à 1000 entrées chacune, `external-accounts.ts:562-608`). Conséquence : le flux ne survit pas à un redémarrage entre l'étape 1 et l'étape 4, et ne fonctionne pas si vous lancez plusieurs process Node derrière un load balancer.
- En cas d'échec, la redirection est `/?oauth_error=…` ; le client affiche « Autorisation OAuth refusée ou expirée » (`ExternalAccountsSection.tsx:262-296`).

## `redirect_uri` figé par l'origine publique

`oauthCallbackUrl()` construit toujours `<origine>/api/external-accounts/callback` (`external-accounts.ts:619-633`) :

1. `OAUTH_PUBLIC_ORIGIN` si défini (sans slash final) ;
2. sinon l'origine de la requête.

Derrière un reverse-proxy, l'origine vue par Node est interne (`http://127.0.0.1:4310`) alors que l'URL déclarée chez le fournisseur est publique en HTTPS → `redirect_uri_mismatch` systématique. **Définissez `OAUTH_PUBLIC_ORIGIN`** et utilisez exactement la même valeur dans la console du fournisseur. Le même helper sert à `/authorize` et `/callback`, ce qui garantit l'identité des deux valeurs.

## Refresh automatique et `needsReauth`

- `validCredentials()` renouvelle le token si l'échéance est à moins de **2 minutes** (`OAUTH_REFRESH_MARGIN_MS`, `external-accounts.ts:558-559`), uniquement en mode `oauth` avec un refresh stocké. Les tokens manuels ne sont jamais rafraîchis.
- Le refresh est **single-flight global** : les instances sont recréées à chaque requête, une map d'instance serait inopérante (`external-accounts.ts:610-611`, `976-993`).
- Diagnostic des échecs :
  - HTTP 400 (`invalid_grant`, autorisation révoquée) → `needsReauth = true`, l'UI propose « Reconnecter ».
  - Réseau, 429, 5xx → exception franche, le compte n'est **pas** marqué : le token est peut-être encore valide.
  - `expires_in` absent → échéance par défaut à 1 h (`external-accounts.ts:1061-1066`), pour éviter un refresh à chaque appel.
  - Le refresh token tourné est réécrit chiffré s'il est renvoyé ; sinon l'ancien est conservé (`external-accounts.ts:1056-1060`).
- Côté agent, `external_service_call` fait **un seul** réessai après rotation forcée sur 401/403, puis renvoie un diagnostic « reconnectez » sans transmettre le corps de la réponse au modèle (`external-tools.ts:253-290`).

## Écritures sur un compte connecté : toujours approuvées

Depuis le 2026-12-19, un Dot **lit** directement un compte connecté, mais ne peut **écrire** (envoyer un message, créer, modifier, supprimer, payer) qu'après votre accord. L'appel exact est enregistré côté serveur dans `mcp_approvals` (connexion `external:<service>`), une carte de validation l'affiche (service, méthode, chemin, arguments), et seule la route d'approbation l'exécute, avec les arguments relus en base. Avant l'exécution, le serveur vérifie que le compte est encore connecté pour ce propriétaire et que le Dot existe ; chaque approbation ne sert qu'une fois. Détail de la frontière lecture/écriture : [13 — Outils de l'agent](13-outils-agent.md#comptes-externes-et-approbations).

Conséquence : un mail ou une page lus par le Dot ne peuvent plus, à eux seuls, provoquer un envoi Slack ou un paiement Stripe. Les tâches planifiées, sans navigateur, ne peuvent pas faire d'écriture sur un compte externe.

## Où vivent les tokens

- Table `app_config`, clé `external:<id>`, **une ligne par compte** (`configGet`/`configSet` filtrent sur `user_id`, `workspace.ts:369-381`).
- Valeur = JSON `{ fieldsCipher, login, customName?, refreshCipher?, expiresAt?, authMode?, needsReauth? }` (`StoredAccount`, `external-accounts.ts:546-556`).
- `fieldsCipher` contient le JSON des champs (dont `token`), `refreshCipher` le refresh token. Les deux passent par `encryptSecret` : AES-256-GCM, sel aléatoire par valeur, clé dérivée par scrypt depuis **`SECRETS_KEY`** (`src/server/secrets.ts:8-68`). Format `enc2:<salt>:<iv>:<tag>:<cipher>`.
- Sans `SECRETS_KEY`, sceller **jette** : le compte ne peut pas être enregistré (jamais de repli en clair).
- Le client ne reçoit **jamais** les tokens : `list()` renvoie `connected`, `login`, `authMode`, `needsReauth`, `oauthAvailable` (`external-accounts.ts:692-732`).

## Configurer un fournisseur OAuth (procédure générique)

1. **Créer une application** dans la console développeur du fournisseur (Google Cloud Console, Microsoft Entra, Dropbox App Console…).
2. **Déclarer le callback** : `<votre-origine-publique>/api/external-accounts/callback`. Doit correspondre au caractère près à `OAUTH_PUBLIC_ORIGIN`.
3. **Récupérer** `client_id` et `client_secret`.
4. **Renseigner `.env`** puis redémarrer le serveur (l'environnement n'est lu qu'au démarrage) :

```dotenv
# Google (Gmail + Drive)
GOOGLE_CLIENT_ID=<client-id>
GOOGLE_CLIENT_SECRET=<client-secret>

# Microsoft (OneDrive)
MICROSOFT_CLIENT_ID=<client-id>
MICROSOFT_CLIENT_SECRET=<client-secret>

# Dropbox
DROPBOX_CLIENT_ID=<client-id>
DROPBOX_CLIENT_SECRET=<client-secret>

# Origine publique, sans slash final (obligatoire derrière un proxy)
OAUTH_PUBLIC_ORIGIN=https://<votre-domaine>
```

5. **Vérifier** : dans les réglages du Dot, le connecteur affiche le bouton « Connecter » au lieu du seul formulaire de token. S'il n'apparaît pas, c'est que `oauthAvailable()` est faux : une des deux variables manque.
6. **Scopes demandés** (vérifiés dans le code) :
   - Gmail : `https://www.googleapis.com/auth/gmail.modify` + `access_type=offline`, `prompt=consent` ;
   - Drive : `https://www.googleapis.com/auth/drive.readonly` ;
   - OneDrive : `https://graph.microsoft.com/Files.Read` + `offline_access` ;
   - Dropbox : aucun scope explicite, `token_access_type=offline`.

Un scope plus large que nécessaire est un choix du code, pas une contrainte du fournisseur. Si vous voulez du lecture seule partout, il faut modifier `ConnectorOAuth.scopes` dans `external-accounts.ts`.

## Diagnostic des échecs OAuth

| Symptôme | Cause | Correctif |
| --- | --- | --- |
| `redirect_uri_mismatch` chez le fournisseur | Origine vue par le serveur ≠ URL déclarée | Définir `OAUTH_PUBLIC_ORIGIN`, redémarrer, recopier le callback exact |
| « OAuth non configuré (… manquant) » | `*_CLIENT_ID`/`*_CLIENT_SECRET` absents | Renseigner `.env`, redémarrer |
| `/?oauth_error=1` | État inconnu/expiré, ou code absent | Relancer le flux depuis « Connecter » (TTL 10 min) |
| `/?oauth_error=<id>` | Échange du code refusé (secret faux, code déjà utilisé) | Vérifier le secret, relancer |
| « Cet état OAuth appartient à un autre compte » | Fixation inter-comptes | Relancer depuis le bon compte |
| Compte marqué « Reconnecter » | `invalid_grant` (autorisation révoquée) | Reconnecter ; vérifier que l'app n'a pas été supprimée chez le fournisseur |
| 401 après quelques minutes | Token expiré et refresh en panne réseau | Réessayer ; le compte n'est pas marqué si l'échec est transitoire |

## À retenir

- Pas d'inscription publique : bootstrap Admin avec `ADMIN_MASTER_PASSWORD` (fail-closed au boot), puis création par un Admin. Aucune route « sign up ».
- Session = cookie `HttpOnly`, `SameSite=Lax`, `Secure` en HTTPS ; id haché en base ; 24 h d'inactivité / 7 jours max. `ACCOUNTS.md` dit `Strict` : c'est faux, le code dit `Lax`.
- OAuth en deux temps parce que le callback est anonyme : `authorize` → callback (échange sans écrire) → `complete` authentifié qui vérifie le propriétaire de l'état.
- `OAUTH_PUBLIC_ORIGIN` est la cause n°1 des `redirect_uri_mismatch` derrière un proxy ; les maps d'états sont en mémoire (mono-processus, TTL 10 min).
- Tokens chiffrés `enc2` dans `app_config` (clé `external:<id>`), jamais renvoyés au client ; sans `SECRETS_KEY`, impossible d'enregistrer un compte.
- Un Dot lit un compte connecté directement mais n'y écrit qu'après approbation ; le dernier Admin ne peut être ni supprimé ni rétrogradé.
- `users.disabled` bloque la connexion mais n'a ni route ni écran, et ne révoque pas les sessions ouvertes.
- Le « mot de passe oublié » n'a pas de génération de code exposée : passez par la réinitialisation directe en base décrite dans `ACCOUNTS.md`.
