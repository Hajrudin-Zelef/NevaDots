# Providers LLM

NevaDots ne parle qu'à des API **compatibles OpenAI** (`POST /chat/completions`). Un provider n'est donc qu'un trio base URL + clé + liste de modèles ; le même adaptateur sert pour tous. Ce chapitre décrit le registre intégré, la résolution du modèle d'un Dot, le stockage des clés et la procédure exacte pour ajouter un provider.

---

## Le contrat commun

Toutes les entrées du registre sont des endpoints OpenAI-compatibles. Le code ne connaît pas les particularités de chaque fournisseur : il envoie un corps `chat/completions` standard et lit un flux SSE. Les différences réelles (catalogue, tarifs, support des outils) sont traitées par des mécanismes séparés, décrits plus bas.

Source : `src/server/providers.ts` (interface `ProviderConfig` : `id`, `label`, `baseUrl`, `apiKey?`, `models`, `keyUrl?`).

---

## Le registre `PROVIDER_DEFS`

`PROVIDER_DEFS` est un tableau figé dans `src/server/providers.ts`. **L'ordre du tableau est l'ordre affiché dans Réglages** et le premier provider trouvé sert de repli ultime.

| id           | libellé            | baseUrl par défaut              | variables d'env                                                      | notes                                                                                                                                                                                          |
| ------------ | ------------------ | ------------------------------- | -------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `opencode`   | OpenCode           | `https://opencode.ai/zen/v1`    | `OPENAI_API_KEY`, `OPENAI_BASE_URL`, `OPENAI_MODELS`, `OPENAI_MODEL` | **provider par défaut** (`DEFAULT_PROVIDER_ID`) ; c'est le slot « OpenAI-compatible générique », souvent pointé vers une passerelle locale                                                     |
| `litellm`    | LiteLLM            | `http://127.0.0.1:4000/v1`      | `LITELLM_API_KEY`, `LITELLM_BASE_URL`, `LITELLM_MODELS`              | passerelle locale agrégatrice (voir [10 — LiteLLM](10-litellm.md))                                                                                                                             |
| `openrouter` | OpenRouter         | `https://openrouter.ai/api/v1`  | `OPENROUTER_API_KEY`, `OPENROUTER_BASE_URL`, `OPENROUTER_MODELS`     | catalogue public enrichi (prix, contexte, modalités) ; seule source live des niveaux de raisonnement                                                                                           |
| `deepseek`   | DeepSeek           | `https://api.deepseek.com`      | `DEEPSEEK_API_KEY`, `DEEPSEEK_BASE_URL`, `DEEPSEEK_MODELS`           | API directe                                                                                                                                                                                    |
| `freellmapi` | FreeLLMAPI         | hôte du service + `/v1`         | `FREELLMAPI_API_KEY`, `FREELLMAPI_BASE_URL`, `FREELLMAPI_MODELS`     | passerelle compatible OpenAI ; la valeur exacte est dans `providers.ts`                                                                                                                        |
| `cetas`      | FreeLLMAPI Premium | hôte du service + `/v1/byok`    | `CETAS_API_KEY`, `CETAS_BASE_URL`, `CETAS_MODELS`                    | clé d'application : politique, budget et quotas portés par la clé                                                                                                                              |
| `freeai`     | FreeAI             | `https://www.freeai.com/api/v1` | `FREEAI_API_KEY`, `FREEAI_BASE_URL`, `FREEAI_MODELS`                 | API compatible OpenAI ; routes `auto/coding:free`, `auto/chat:free`, `auto/reasoning:free` ; catalogue `/models` live avec clé ; le `model` réellement servi est conservé dans `resolvedModel` |
| `llamacpp`   | llama.cpp local    | `http://127.0.0.1:8080/v1`      | `LLAMACPP_API_KEY`, `LLAMACPP_BASE_URL`, `LLAMACPP_MODELS`           | llama-server en direct, sans passerelle (voir [09 — LLM local](09-llama-local.md))                                                                                                             |
| `olala`      | Olala local        | `http://127.0.0.1:8015/v1`      | `OLALA_API_KEY`, `OLALA_BASE_URL`, `OLALA_MODELS`                    | second serveur local dédié (fork llama.cpp) ; sans clé réelle, le placeholder satisfait le garde `apiKey`                                                                                      |

Deux entrées n'ont **aucun modèle de repli** (`fallback: []`) : `opencode` et `freellmapi`. Sans variable d'environnement ni configuration en UI, elles apparaissent dans le sélecteur mais sans modèle sélectionnable. C'est volontaire : on ne devine pas un nom de modèle chez un tiers.

### Les champs d'une définition

```ts
interface ProviderDef {
  id: string;
  label: string;
  baseUrl: string;
  keyUrl?: string; // portail où créer une clé (facultatif)
  envKey: string; // ex. OPENROUTER_API_KEY
  envBaseUrl: string; // ex. OPENROUTER_BASE_URL
  envModels: string; // ex. OPENROUTER_MODELS (liste séparée par virgules)
  envModel?: string; // variante mono-modèle (seul opencode : OPENAI_MODEL)
  fallback: string[]; // modèles proposés si rien n'est configuré
}
```

`buildProviders(env)` applique une priorité stricte (même fichier) :

1. `envModels` s'il est non vide (liste séparée par virgules, espaces nettoyés) ;
2. sinon `envModel` (une seule valeur) ;
3. sinon `fallback`.

`keyUrl` est optionnel : une passerelle locale n'a pas de portail d'inscription, et le champ disparaît simplement de l'UI.

---

## Résolution du provider et du modèle d'un Dot

Un Dot peut fixer `provider` et `model` (`src/shared/types.ts`, interface `Dot`). La résolution se fait dans `src/server/dot-agent.ts` :

**Provider**

1. `dot.provider` s'il désigne un provider connu ;
2. sinon le défaut effectif du registre (`ProviderRegistry.effectiveDefault()`) ;
3. sinon `defaultProvider()` → `opencode` ;
4. en dernier recours, le premier provider du tableau.

**Modèle**

1. `dot.model` s'il est défini ;
2. si le Dot a un provider explicite : le **premier modèle** de ce provider ;
3. sinon le modèle du défaut stocké ;
4. sinon `OPENAI_MODEL` (env) ;
5. sinon le premier modèle du provider.

`effectiveDefault()` (`providers.ts`) suit la même logique côté registre : défaut stocké (`config` clé `model_default`) → modèle d'env (`OPENAI_MODEL`) → premier modèle du provider par défaut.

Conséquence pratique : changer le défaut global ne change **pas** un Dot qui a un modèle explicite. Pour un Dot neuf, le défaut suffit ; pour un Dot « épinglé », il faut changer son modèle.

### Côté client

Le sélecteur encode une paire en `provider::model` (`modelKey` / `parseModelKey`, `src/shared/models.ts`). Un `PUT /dots/:id/model` avec `{ provider, model }` ou `{ model: null }` remet le Dot sur le défaut (`src/client/ModelSelector.tsx`).

Le menu :

- groupe par provider, avec un point de couleur ;
- affiche « non configuré » quand aucune clé n'est présente (`configured: false`) ;
- filtre par nom de modèle (insensible à la casse) ;
- propose une entrée « Défaut · <modèle> » qui envoie `model: null`.

Le serveur n'expose **jamais** les clés dans cette vue : `providersView` ne renvoie que `id`, `label`, `configured`, `local`, `models` et `keyUrl`.

---

## Clés : env ou interface, chiffrées au repos

Deux chemins, un seul état en mémoire :

1. **Seed par l'environnement** au démarrage (`buildProviders`) ;
2. **Saisie dans Réglages → API et Modèles**, qui écrit dans le registre mutable.

Les clés saisies en UI sont marquées `explicitKeys` et persistées **chiffrées** sous la clé de configuration `provider:<id>`. Le chiffrement est AES-256-GCM avec sel aléatoire par valeur, format versionné `enc2:` (`src/server/secrets.ts`). Sans `SECRETS_KEY`, le scellement est **refusé** : jamais de clair en base.

- `SECRETS_KEY` est la clé de scellement. `OWNER_TOKEN` n'est accepté qu'en **lecture legacy** des valeurs scellées avant la séparation des rôles ; il ne scelle jamais.
- Une clé fournie par l'environnement n'est **pas** recopiée en base (test explicite dans `tests/models.test.ts`).
- Les mutations (`PUT/DELETE /providers/:id`, `PUT /catalog/:id`, `PUT /model-default`) sont réservées Admin ; les lectures `GET /providers` et `GET /catalog/:id` restent accessibles aux comptes connectés, filtrées par les limites du compte (`src/server/provider-routes.ts`).

---

## Sonde de capacité d'outils

Un modèle peut ne pas savoir appeler des outils. NevaDots le vérifie **uniquement pour `litellm`**, via `GET {baseUrl sans /v1}/model/info` (`src/server/model-capabilities.ts`) :

- lecture de `data[].model_info.supports_function_calling` ;
- correspondance sur `model_name` exact, puis `litellm_params.model` exact, puis suffixe `/<modèle>` ;
- `false` **explicite** → aucun outil envoyé et prompt `toolsAvailable: false` ;
- champ absent, endpoint absent, 404, erreur réseau, timeout (1,5 s) → **fail-open** : les outils restent disponibles ;
- cache 5 min pour un booléen, 60 s pour l'inconnu ; appels concurrents dédoublonnés.

Aucune autre sonde n'existe : pour les autres providers, les outils sont supposés disponibles. Le toggle « outils » du composer reste un choix utilisateur distinct (voir [27 — Performances](27-astuces-perf.md)).

---

## Niveaux de raisonnement

`src/server/reasoning-levels.ts` interroge le catalogue public OpenRouter (`reasoning.supported_efforts`) et renvoie :

- `known` avec `levels`, `defaultEffort`, `mandatory` ;
- `pending` pour tout provider autre qu'OpenRouter (aucune source fiable, rien d'inventé) ;
- `unknown` en cas d'échec réseau ou de modèle inconnu (fail-open : tout est affiché).

Un niveau absent du natif est grisé dans l'UI, jamais envoyé. Le mode « auto » est une heuristique déterministe, sans appel modèle (`src/server/reasoning-effort.ts`) : salutation/trivial → `none`, question courte (< 120 car., ou < 300 finissant par `?`) → `low`, code, tâche lourde, message > 1 500 caractères ou demande explicite de réflexion → `high`, mot-clé de diagnostic courant (erreur, bug, SQL…) → `high` dès 300 caractères et `medium` en dessous, > 4 000 caractères avec code/architecture/audit/migration/refactor → `max`, sinon `medium`. La valeur part telle quelle en `reasoning_effort` ; la passerelle la transmet ou l'ignore selon le modèle.

---

## Erreurs typiques et messages français

`src/server/model-errors.ts` traduit les échecs opaques en messages courts. Correspondances réelles :

| Cause                                                   | Détection                                                      | Message affiché                                                  |
| ------------------------------------------------------- | -------------------------------------------------------------- | ---------------------------------------------------------------- |
| Crédit/quota épuisé, 402/403, `insufficient`, `billing` | motifs texte                                                   | « Ce modèle n'a pas de crédit disponible chez son fournisseur… » |
| 401, `invalid api key`, `unauthorized`                  | motifs texte                                                   | « La clé d'API du modèle est invalide ou expirée… »              |
| 404, `model not found`, `unknown model`                 | motifs texte                                                   | « Modèle introuvable chez le fournisseur… »                      |
| 429, `rate limit`, `too many requests`                  | motifs texte                                                   | « Le fournisseur a limité le débit… »                            |
| Contexte dépassé                                        | `context length`, `maximum context`, `context_length_exceeded` | « La conversation dépasse la fenêtre de contexte… »              |
| Timeout                                                 | `timeout`, `timed out`, `aborted`                              | « Le modèle n'a pas répondu à temps… »                           |
| Réseau                                                  | `econnrefused`, `enotfound`, `fetch failed`, `network`         | « Impossible de joindre le fournisseur du modèle… »              |
| Flux coupé                                              | `econnreset`, `premature close`, `stream`                      | « La connexion au modèle a été coupée en cours de réponse. »     |

Détails d'implémentation :

- Le corps d'erreur HTTP est tronqué à 600 caractères avant d'être remonté (`dot-agent.ts`, `failureText`).
- **Relances des erreurs passagères** (depuis le 2026-12-19) : `408`, `429`, `500`, `502`, `503`, `504` et les pannes réseau sont relancés jusqu'à 2 fois sur le **même** modèle, en respectant `Retry-After` (secondes ou date HTTP), sinon après 1 s puis 2 s. Si le provider demande plus de 30 s, la réponse d'erreur est rendue tout de suite (quota épuisé). Pas de relance en loopback, ni si le Dot a changé de modèle pendant le tour. Les relances internes du SDK sont coupées (`maxRetries: 0`) : il relançait aussi les 400/401/403 sans attendre `Retry-After` (`model-failover.ts`, `isTransientStatus`, `retryDelayMs` ; `dot-agent.ts`, `fetchModelWithRetry`).
- **Flux muet** : un flux qui ne renvoie plus rien pendant 5 min après son premier morceau est coupé avec « Le modèle n'envoie plus rien depuis 300 s : flux coupé. Dis « continue » pour reprendre. » (`AGENT_STREAM_IDLE_TIMEOUT_MS`, `0` = désactivé ; `ttft.ts`, `StreamIdleError`). Avant, un provider figé en plein flux bloquait le tour jusqu'à sa limite de 60 min.
- Les statuts `400, 401, 403, 404, 408, 409, 422, 429, ≥500` déclenchent un **rejeu unique** vers le modèle courant du Dot s'il a changé pendant le tour (`src/server/model-failover.ts`, `shouldFailover`).
- Un **5xx** sans motif reconnu n'a pas de traduction dédiée : après l'éventuel rejeu, le message devient `Le modèle a échoué : <extrait tronqué>`. C'est volontaire — on n'invente pas une cause.
- Sur un backend **loopback** (llama.cpp, LiteLLM local), un 503 et un 404 ont des messages dédiés : « le modèle local charge encore » / « modèle inconnu du serveur local » (`dot-agent.ts`, `localDownError`).
- La bascule automatique sur premier token trop lent (`AGENT_TTFT_TIMEOUT_MS` + `AGENT_FALLBACK_MODEL`) est **désactivée pour les backends locaux** : un pré-remplissage CPU lent est normal, et un modèle cloud de repli n'existe pas sur le serveur local (404 garanti).

---

## Cache des fournisseurs et appels annexes

Les fournisseurs (DeepSeek, OpenRouter, llama.cpp…) ne réutilisent leur cache que si le **début** de la requête est identique octet pour octet. Depuis le 2026-12-19 (`src/server/prompt-cache.ts`) :

- le prompt système ne contient que des règles stables (Dot, réglages, jour, consigne **EMOJI** Unicode) ; ce qui change à chaque tour part dans un bloc `[TURN CONTEXT]` en tête du dernier message utilisateur, après l'historique ;
- vers OpenRouter, l'en-tête `x-session-id` (identifiant de la conversation) garde la conversation sur le même fournisseur, donc sur un cache chaud. C'est un en-tête et non un champ du corps, pour qu'une bascule vers un autre provider ne reçoive pas de champ inconnu ;
- les résumés de compaction sont réutilisés à l'identique tant que le début de la conversation ne change pas.

Les tokens relus depuis le cache apparaissent dans l'usage (`cachedTokens`, voir [19 — Coûts et observabilité](19-couts-observabilite.md)).

Les **appels annexes** (résumé des notes de session, résumés de compaction, génération des questions de suivi) peuvent passer par un modèle plus léger : variables `AGENT_AUX_MODEL`, `AGENT_AUX_PROVIDER`, `AGENT_AUX_REASONING_EFFORT` ([07 — Configuration](07-configuration.md#budgets-dexécution-de-lagent)), ou réglage par Dot ([11 — Dots et Espaces](11-dots-espaces.md#appels-annexes)). Le modèle annexe doit exister chez son provider ; s'il est refusé, l'appel est relancé une fois sur le modèle de la conversation, sans effort ajouté. Les questions de suivi sont globalement coupées par `FOLLOWUPS_ENABLED=0` et une réponse vide/tronquée (`finish_reason=length`) est rejetée sans suggestion ni résumé partiel.

---

## Ajouter un provider : la procédure exacte

1. **Déclarer l'entrée** dans `PROVIDER_DEFS` (`src/server/providers.ts`), à la position d'affichage voulue :

   ```ts
   {
     id: 'monprovider',
     label: 'Mon Provider',
     baseUrl: 'https://api.exemple.com/v1',
     keyUrl: 'https://api.exemple.com/keys',
     envKey: 'MONPROVIDER_API_KEY',
     envBaseUrl: 'MONPROVIDER_BASE_URL',
     envModels: 'MONPROVIDER_MODELS',
     fallback: ['modele-a', 'modele-b'],
   }
   ```

   Convention de nommage : `<ID>_API_KEY`, `<ID>_BASE_URL`, `<ID>_MODELS`. Le provider est « configuré » dès qu'une clé existe (env ou UI).

2. **Documenter les variables** dans `.env.example`, en commentaire, avec un placeholder vide :

   ```bash
   # MONPROVIDER_API_KEY=
   # MONPROVIDER_BASE_URL=https://api.exemple.com/v1
   # MONPROVIDER_MODELS=modele-a,modele-b
   ```

3. **Mettre à jour `tests/models.test.ts`** :
   - ajouter l'id au tableau d'ordre attendu ;
   - vérifier `baseUrl`, `apiKey`, `models` quand les variables sont fournies ;
   - vérifier le repli quand rien n'est fourni ;
   - si l'URL est loopback, vérifier `local: true` dans la vue.

4. **Vérifier le pipeline** : `npm run check-format && npm run lint && npm run typecheck && npm test && npm run build`.

5. **Redémarrer le serveur** : les variables d'environnement sont lues au boot. Un simple rebuild ne recharge pas `process.env` (voir [22 — Mise à jour](22-mise-a-jour.md)).

6. **Configurer en UI** si besoin : la clé et la liste de modèles sont modifiables sans redémarrage (registre mutable), mais une clé d'environnement déjà présente ne sera pas recopiée en base.

### Points de vigilance

- **`envModels` est lu au boot.** Ajouter un modèle dans `.env` sans redémarrer ne l'affiche pas ; ajouter via l'UI, si.
- **Synchronisation LiteLLM** : les modèles de repli de `litellm` dans `providers.ts` doivent rester alignés sur les `model_name` du `config.yaml` de la passerelle. Un modèle absent du catalogue produit une erreur traduite en « Modèle introuvable ».
- **Catalogues immenses** : certains services exposent des centaines de modèles. Ne pas tous les injecter ; `*_MODELS` ou l'UI servent de liste blanche.
- **Un provider n'est pas une intégration** : sans endpoint réel derrière, il ne faut pas l'annoncer comme fonctionnel.

---

## À retenir

- Tout provider est un endpoint OpenAI-compatible : base URL, clé, liste de modèles — rien d'autre n'est codé en dur.
- L'ordre de `PROVIDER_DEFS` est l'ordre de l'UI ; `opencode` est le défaut, et son repli ultime est le premier provider du tableau.
- Un Dot explicite (`provider`/`model`) gagne toujours ; sinon défaut stocké → env → premier modèle.
- Les clés saisies en UI sont chiffrées AES-256-GCM (`enc2:`) ; sans `SECRETS_KEY`, aucun scellement, donc aucun secret en clair.
- La capacité d'outils n'est sondée que pour LiteLLM (`/model/info`), en fail-open ; les erreurs provider sont traduites en français par `model-errors.ts`.
- Les erreurs passagères (408, 429, 5xx, réseau) sont relancées 2 fois avec `Retry-After` ; un flux muet 5 min après son début est coupé.
- Le prompt est construit pour le cache des fournisseurs : préfixe stable, contexte du tour après l'historique, `x-session-id` vers OpenRouter.
- Ajouter un provider = une entrée `PROVIDER_DEFS`, des variables dans `.env.example`, des tests dans `models.test.ts`, puis build et redémarrage.
