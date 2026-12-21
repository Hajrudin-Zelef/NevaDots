# Coûts et observabilité

NevaDots estime le coût de chaque appel modèle, l'enregistre par Dot et applique deux garde-fous : un plafond par tour et, si l'admin en a fixé un, un plafond mensuel par compte. Ce chapitre explique la table de prix, le calcul avec cache, ce qui est réellement mesuré — et ce qui ne l'est pas.

---

## La table de prix

`MODEL_PRICES_USD_PER_M` (`src/shared/pricing.ts`) associe un identifiant de modèle à `[prix entrée, prix sortie]` en **USD par million de tokens**.

Caractéristiques vérifiées :

- la recherche est **insensible à la casse** ;
- une correspondance exacte est tentée d'abord, puis un **suffixe** (`openrouter/deepseek/...` trouve `deepseek/...`) ;
- les modèles locaux valent `[0, 0]` : un coût **nul avéré**, pas une absence de donnée ;
- les routes gratuites valent aussi `[0, 0]` ;
- un modèle absent renvoie `undefined`, et l'estimation devient `null` — **jamais 0 par défaut**.

La distinction 0/null est structurante :

- `0` = on sait que c'est gratuit (local, route gratuite) ;
- `null` = on ne sait pas (modèle non tarifé), donc le total affiché est **partiel**, signalé par `~`.

Un prix erroné fausse le plafond de coût : mieux vaut `null` qu'un chiffre inventé.

---

## Le calcul avec cache

`estimateCostUsd(modelId, promptTokens, completionTokens, cachedTokens?)` :

```text
cached    = clamp(cachedTokens, 0, promptTokens)
cachePerM = prix cache exact du modèle
            sinon prix entrée × facteur de cache

coût = ((prompt − cached) × prix_entrée
        + cached × cachePerM
        + completion × prix_sortie) / 1_000_000
```

Détails :

- si `promptTokens` ou `completionTokens` est `null` → `null` (rien à facturer, pas zéro) ;
- sans prix connu → `null` ;
- **facteur par défaut 0,1×** (lecture cache à 10 % du prix d'entrée, convention OpenAI/Anthropic) ;
- **cas DeepSeek** : le hit est facturé 0,07 $/1M contre 0,27 $ en miss, soit ≈ **0,26×** — pas 0,1×. Le facteur est donc spécifique (`cacheHitFactorForModel`) ;
- certains modèles ont un **prix cache exact** dans `CACHE_READ_USD_PER_M` (familles `deepseek-flash`, `deepseek-v4.1-flash`, `mimo-v2.6-flash`), qui prime sur le facteur générique.

Le cache est plafonné aux tokens d'entrée : un provider ne peut pas relire plus de tokens qu'il n'en a reçus.

---

## Enregistrement d'usage

Chaque appel modèle écrit une ligne dans la table SQLite `usage` (`src/server/store.ts`, `recordUsage`). Colonnes utiles :

| Colonne            | Contenu                                                                                                                     |
| ------------------ | --------------------------------------------------------------------------------------------------------------------------- |
| `ts`               | horodatage                                                                                                                  |
| `dotId`            | Dot responsable (null pour TTS/traduction)                                                                                  |
| `model`            | modèle **demandé** (alias) pour le chat ; pour les appels annexes, modèle réellement servi (cible annexe ou modèle du tour) |
| `resolvedModel`    | modèle réellement servi par un routeur, si différent de l'alias (chat)                                                      |
| `messageId`        | message assistant servi (vote → vrai modèle)                                                                                |
| `promptTokens`     | tokens d'entrée                                                                                                             |
| `completionTokens` | tokens de sortie                                                                                                            |
| `cachedTokens`     | tokens d'entrée relus depuis le cache                                                                                       |
| `costUsd`          | estimation, ou `null`                                                                                                       |
| `user_id`          | compte propriétaire                                                                                                         |

Points importants :

- une ligne **par appel modèle**, y compris quand il n'y a pas de raisonnement ;
- l'écriture est **best-effort** : elle est entourée d'un `try/catch` et ne casse jamais un tour ;
- le coût est calculé sur le modèle **servi** quand il est connu, sinon sur l'alias demandé ;
- `resolvedModel` n'est rempli que s'il diffère de l'alias — c'est ce qui permet de savoir qu'un `auto` a routé vers autre chose.

### Les autres écritures

`usage` n'est pas réservé au chat :

- **synthèse vocale** (`src/server/tts-routes.ts`) : une ligne avec `dotId: null`, tokens et coût `null` — l'appel est **tracé**, pas tarifé ;
- **traduction** (`src/server/workspace-routes.ts`) : tokens réels si le provider les renvoie, sinon approximation `caractères / 4`, pour que le quota mensuel voie la dépense ;
- **résumé automatique de session** : les tokens du résumeur sont comptés sur le Dot courant ; une réponse vide ou tronquée (`finish_reason=length`) est rejetée sans note, mais l'usage de l'appel reste compté ;
- **résumés de compaction** (native et `magic-compact`) : comptés depuis le 2026-12-19, une ligne par appel de résumé, sur le Dot courant, avec le modèle réellement servi ; un résumé vide/tronqué est rejeté et l'usage reste compté ;
- **questions de suivi** (depuis le 2026-12-20) : un appel annexe supplémentaire après un tour éligible (≈ 2–3 k tokens d'entrée, ≤ 600 tokens de sortie), compté sur le Dot courant avec le modèle réellement servi, même quand aucune suggestion n'est retenue ; coupé globalement par `FOLLOWUPS_ENABLED=0` ;
- **extraction de mémoire du compte** : un appel annexe supplémentaire après un tour éligible (0–2 faits, sortie ≤ 400 tokens), compté sur le Dot courant au modèle servi, même si aucun fait n'est retenu ; nécessite la capacité serveur `MEMORY_EXTRACTION_ENABLED`, le maître `memoryAllowed`, l'extraction automatique du compte et la permission `dot.memoryAllowed` ;
- **extraction de mémoire de projet** : un appel annexe par scope projet éligible (Espace explicitement actif et/ou Dot), indépendant de l'extraction du compte (conditions, stockage et logs `[memory-project]` propres), compté sur le Dot courant au modèle servi même sans fait retenu ; nécessite `MEMORY_EXTRACTION_ENABLED`, `dot.projectMemoryAllowed`, le scope activé avec extraction automatique, et — pour un Espace — la page/conversation liée à cet Espace. Un même tour peut donc déclencher une extraction compte et une ou deux extractions projet.

Ces appels passent par le modèle des **appels annexes** : si vous en réglez un (variables `AGENT_AUX_*` ou réglage « Appels annexes » du Dot, voir [11 — Dots et Espaces](11-dots-espaces.md#appels-annexes)), leur coût est calculé avec le prix de ce modèle. C'est le levier pour faire baisser le coût des longues conversations sans toucher au modèle qui répond.

Conséquence : le nombre d'« appels » du panneau Usage n'est pas le nombre de messages de chat.

---

## Ce qui fait baisser la facture sans réglage

Le lot « tokens » du 2026-12-19 réduit l'entrée envoyée au modèle, donc le coût, sans rien perdre :

- **préfixe stable** : ce qui change à chaque tour est placé après l'historique, qui reste ainsi relu depuis le cache du fournisseur (`cachedTokens` plus élevé, facturé 0,1× à 0,26×) ;
- **OpenRouter** : l'en-tête `x-session-id` garde la conversation sur le même fournisseur, donc sur un cache chaud ;
- **résumés réutilisés** : un résumé de compaction déjà fait n'est jamais refait ;
- **captures bornées** : 2 captures d'écran au plus en image dans la boucle d'un tour ;
- **sorties de commande** : 8 000 caractères au plus, début + fin ;
- **réflexion auto** : une question courte avec un mot comme « erreur » passe en `medium` plutôt qu'en `high`.

Pour vérifier l'effet : le pourcentage « en cache » du panneau Usage et le `⇅ cached` de la barre de tokens doivent monter sur une conversation longue.

---

## Plafond par tour

Chaque tour cumule `promptTokens`, `completionTokens`, `cachedTokens` sur l'ensemble de ses appels, puis estime le coût cumulé. Si le total dépasse le plafond :

- le tour est interrompu (`abortRun`) ;
- un `RUN_ERROR` explicite est émis ;
- le message affiché est : « Ce tour a dépassé la limite de coût (X $) après … et a été arrêté. Dis « continue » pour reprendre, ou augmente AGENT_MAX_TURN_COST_USD. »

Réglage :

- défaut **1,00 $** (`DEFAULT_MAX_TURN_COST_USD`, `src/server/dot-agent.ts`) ;
- variable `AGENT_MAX_TURN_COST_USD` (`src/server/platform-config.ts`) ;
- `.env.example` conseille `10.00` pour une heure de travail agentique sur un modèle bon marché.

Limite honnête : **un modèle non tarifé ne peut pas être plafonné**. `estimateCostUsd` renvoie `null`, la comparaison est ignorée, et le tour peut continuer indéfiniment côté coût. Le plafond de tours (200 par défaut) et le plafond de temps (60 min) restent les garde-fous.

---

## Plafond mensuel par compte

Indépendamment du tour, un compte peut avoir une limite mensuelle (`monthlyLimitUsd`, réglée par l'admin). Elle est vérifiée **au démarrage du tour** :

- si `monthCostUsd() >= monthlyLimitUsd`, le tour est refusé avec `Monthly usage limit reached.` ;
- la même limite s'applique à la synthèse vocale et à la traduction ;
- elle se calcule sur le mois calendaire **UTC** en cours.

C'est une limite **dure** : elle ne se contourne pas en changeant de modèle dans le tour, puisque le contrôle est en amont.

---

## Le panneau Usage

`GET /api/usage` renvoie un `UsageReport` (`src/shared/types.ts`) :

```ts
{
  today: UsageSummary,   // depuis minuit local
  week: UsageSummary,    // 7 derniers jours
  byDot: DotUsage[]      // sur 7 jours, trié par coût décroissant
}
```

Chaque `UsageSummary` contient `costUsd`, `promptTokens`, `cachedTokens`, `completionTokens`, `runs`, `unknownCost`.

Dans Réglages (`src/client/WorkspaceDialog.tsx`) :

- deux lignes « Aujourd'hui » et « 7 derniers jours » : coût, total de jetons, nombre d'appels ;
- un suffixe « X % en cache » dès qu'il y a des hits ;
- `~` quand le coût est totalement inconnu, `$… (~)` quand il est partiel ;
- par Dot, le coût sur 7 jours et le taux de cache.

Le panneau est en lecture seule : il n'édite ni prix ni budget.

---

## La barre de tokens du chat

Pendant et après un tour, le composer affiche (`src/client/RunClock.tsx` pour le minuteur et le débit, isolés du transcript depuis le 2026-12-19 ; `src/client/Chat.tsx` pour les cumuls) :

- le temps écoulé, et la part de **pré-remplissage** quand elle est connue ;
- les tokens de sortie estimés en direct (`caractères / 4`) et le **débit de décodage** ;
- les cumuls de session : `↑ input`, `↓ output`, `⇅ cached`, avec le pourcentage de cache ;
- le coût estimé de la session, avec `~` si un modèle non tarifé est intervenu.

Le débit affiché exclut volontairement le temps de pré-remplissage : sinon un tour local paraîtrait à 5 tok/s alors que le décodage tourne à 14. Voir [27 — Performances](27-astuces-perf.md).

---

## Observabilité complète

- **`GET /health`** : sonde non authentifiée, volontairement bon marché. Elle touche la base (`setupTelemetryState`) ; succès → `{ status: "ok" }`, échec → `503`. Chaque contrôle met à jour `health_checks_total`/`health_status` et trace l’échec.
- **Logs structurés** : `src/server/logger.ts` écrit des lignes **JSON** sur `stdout`/`stderr`, récupérées par systemd/journald en déploiement systemd. Champs : `ts`, `service`, `level`, `component`, `event`, `outcome`, `requestId`, identifiants opaques (`userId`, `dotId`, `threadId`, `taskId`, `runId`), `durationMs`, `error` (nom/code/message expurgé), `meta`. **Jamais de prompts, contenu de message, corps de requête, arguments d’outil, clé API, Bearer, cookie ni secret.** `redactLogText`/`sanitizeLogValue` expurgent les motifs `sk-`, `fai_`, `ws_`, `Bearer`, query tokens, affectations de secrets et retours ligne.
- **Aucune erreur silencieuse** : les `catch` de `src/server` appellent `observeCaught`/`observeError`/`recordEvent` ou propagent l’erreur ; `tests/observability-guard.test.ts` échoue si un `catch` ou `.catch(() => {})` muet réapparaît. `onError` HTTP, `/health`, `error-response.ts`, `metrics.ts`, `runner.ts` et les erreurs process sont tracés et comptés.
- **Tracing HTTP** : chaque requête `/api/*` reçoit ou transmet `x-request-id`, puis produit un événement `http_request` + compteurs/histogrammes (`http_requests_total`, `http_request_errors_total`, `http_request_duration_seconds`) avec route normalisée (identifiants remplacés par `:id`).
- **Métriques applicatives** : compteurs/gauges/histogrammes pour HTTP, tours agent (`agent_runs_total`), providers (`provider_requests_total`, retries, fallback TTFT), corpus (`rag_requests_total`, cache, retries/timeouts, extraits injectés, outil `search_corpus`), tâches (`task_runs_total`, `tasks_active`), santé, événements et erreurs. Également exposés : uptime, PID, version Node, commit éventuel (`NEVADOTS_COMMIT`/`GIT_COMMIT`), mémoire process, métriques système hôte (`/proc`, disque).
- **Événements/erreurs** : ring mémoire borné (1 000 événements) + table SQLite `observability_events` persistée (même base, purge par `OBSERVABILITY_RETENTION_DAYS`, défaut 7 jours, plafond `OBSERVABILITY_MAX_EVENTS`, défaut 5 000). Le journald garde l’historique complet des lignes structurées ; l’API machine sert les événements/erreurs récents expurgés.
- **Ancien `GET /api/metrics`** : conservé pour l’UI avec session ; il expose les mesures d’hôte best-effort (CPU, mémoire, réseau, disque). Son échec `/proc` est désormais tracé (`metrics`), pas silencieux.

### API machine NevaEye

Routes en **lecture seule**, sans session ni cookie :

| Route                            | Contenu                                                                                                         |
| -------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| `GET /api/observability/metrics` | JSON stable : `generatedAt`, `uptimeSeconds`, `runtime`, `health`, `counters`, `gauges`, `histograms`, `system` |
| `GET /api/observability/errors`  | erreurs/événements portant une erreur, filtres `since`, `component`, `limit`                                    |
| `GET /api/observability/events`  | événements récents, filtres `since`, `level`, `component`, `limit` (max 500)                                    |
| `GET /metrics`                   | mêmes compteurs/gauges/histogrammes au format **Prometheus/OpenMetrics** texte                                  |

Sécurité : `Authorization: Bearer <NEVAEYE_TOKEN>` obligatoire, comparaison à temps constant, **fail-closed** (sans jeton configuré : `404`), allowlist IP optionnelle `NEVAEYE_ALLOWED_IPS`, rate-limit dédié `NEVAEYE_RATE_LIMIT_PER_MIN` (défaut 240/min), aucune écriture, aucune donnée sensible (pas de secret, prompt, message, argument d’outil ni chemin privé). Les labels Prometheus sont bornés (routes normalisées, pas d’identifiants utilisateur/thread).

```dotenv
NEVAEYE_TOKEN=<jeton aléatoire long>
NEVAEYE_ALLOWED_IPS=203.0.113.7
NEVAEYE_RATE_LIMIT_PER_MIN=240
OBSERVABILITY_RETENTION_DAYS=7
OBSERVABILITY_MAX_EVENTS=5000
```

- **Journald** : `journalctl -u <service> -f` (le nom de l’unité dépend de votre déploiement ; voir [23 — Déploiement systemd](23-deploiement-systemd.md)).
- **Service navigateur** : son `GET /health` renvoie aussi `running` (Chromium en cours) et `queued` (requêtes en attente), utile pour dimensionner `BROWSER_CONCURRENCY`.

> **Télémétrie CopilotKit ≠ observabilité.** Le SDK CopilotKit envoie par défaut une télémétrie d'usage vers son éditeur (`[CopilotKit Runtime] telemetry enabled` au démarrage). Elle ne vous sert à rien sur une instance privée : coupez-la avec `COPILOTKIT_TELEMETRY_DISABLED=true` (voir [20 — Sécurité](20-securite.md)).

---

## Ce qui n'est PAS mesuré

Pour éviter les fausses conclusions :

- **coût réel de la synthèse vocale** : tokens et coût `null`, seule la trace existe ;
- **coût de la génération d'images/vidéos** : aucune ligne `usage` n'est écrite par ces chemins dans le code actuel ;
- **temps par outil**, temps réseau, temps de pré-remplissage par appel : non stockés ;
- **stockage**, CPU/RAM consommés par un tour : visibles seulement via les métriques d'hôte ;
- **tokens d'embedding** : aucun usage d'embedding dans le chat ;
- **précision des prix** : la table est « best-effort », pas un tarif contractuel ;
- **coût des modèles non tarifés** : inconnu par construction, jamais deviné.

---

## À retenir

- `MODEL_PRICES_USD_PER_M` est une table best-effort : local et routes gratuites à `[0, 0]`, modèle absent → `null`, jamais 0 inventé.
- Le cache est facturé 0,1× par défaut, ≈0,26× pour DeepSeek, avec des prix exacts pour certaines familles.
- Une ligne `usage` par appel modèle, en best-effort ; TTS et traduction écrivent aussi, avec des coûts souvent `null` ou approximés ; les résumés (notes, compaction), les questions de suivi et l'extraction de mémoire (compte et projet) sont comptés, au prix du modèle annexe s'il y en a un ; les résumés tronqués rejetés restent comptés.
- `FOLLOWUPS_ENABLED=0` supprime l'appel annexe de questions de suivi et `MEMORY_EXTRACTION_ENABLED=0` celui d'extraction de mémoire compte et projet (un appel de moins par tour éligible et par scope).
- Préfixe stable, `x-session-id` OpenRouter, résumés réutilisés et captures bornées augmentent la part relue en cache.
- Observabilité : logs JSON expurgés + `requestId`, aucun `catch` muet, métriques JSON et Prometheus pour NevaEye derrière `NEVAEYE_TOKEN` (fail-closed, lecture seule, sans contenu sensible).
- Plafond par tour : **1 $** par défaut (`AGENT_MAX_TURN_COST_USD`) ; un modèle non tarifé échappe au plafond.
- Limite mensuelle par compte : contrôle dur au démarrage du tour, aussi appliqué à la voix et à la traduction.
- `/health` prouve la base ; le panneau Usage et la barre de tokens affichent `~` dès que le coût est inconnu.
