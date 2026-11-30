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

| Colonne | Contenu |
| --- | --- |
| `ts` | horodatage |
| `dotId` | Dot responsable (null pour TTS/traduction) |
| `model` | modèle **demandé** (alias) |
| `resolvedModel` | modèle réellement servi, si un routeur en a choisi un autre |
| `messageId` | message assistant servi (vote → vrai modèle) |
| `promptTokens` | tokens d'entrée |
| `completionTokens` | tokens de sortie |
| `cachedTokens` | tokens d'entrée relus depuis le cache |
| `costUsd` | estimation, ou `null` |
| `user_id` | compte propriétaire |

Points importants :

- une ligne **par appel modèle**, y compris quand il n'y a pas de raisonnement ;
- l'écriture est **best-effort** : elle est entourée d'un `try/catch` et ne casse jamais un tour ;
- le coût est calculé sur le modèle **servi** quand il est connu, sinon sur l'alias demandé ;
- `resolvedModel` n'est rempli que s'il diffère de l'alias — c'est ce qui permet de savoir qu'un `auto` a routé vers autre chose.

### Les autres écritures

`usage` n'est pas réservé au chat :

- **synthèse vocale** (`src/server/tts-routes.ts`) : une ligne avec `dotId: null`, tokens et coût `null` — l'appel est **tracé**, pas tarifé ;
- **traduction** (`src/server/workspace-routes.ts`) : tokens réels si le provider les renvoie, sinon approximation `caractères / 4`, pour que le quota mensuel voie la dépense ;
- **résumé automatique de session** : les tokens du résumeur sont comptés sur le Dot courant.

Conséquence : le nombre d'« appels » du panneau Usage n'est pas le nombre de messages de chat.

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

Pendant et après un tour, le composer affiche (`src/client/Chat.tsx`) :

- le temps écoulé, et la part de **pré-remplissage** quand elle est connue ;
- les tokens de sortie estimés en direct (`caractères / 4`) et le **débit de décodage** ;
- les cumuls de session : `↑ input`, `↓ output`, `⇅ cached`, avec le pourcentage de cache ;
- le coût estimé de la session, avec `~` si un modèle non tarifé est intervenu.

Le débit affiché exclut volontairement le temps de pré-remplissage : sinon un tour local paraîtrait à 5 tok/s alors que le décodage tourne à 14. Voir [27 — Performances](27-astuces-perf.md).

---

## Observabilité minimale

- **`GET /health`** : sonde non authentifiée, volontairement bon marché. Elle touche la base (`setupTelemetryState`) ; succès → `{ status: "ok" }`, échec → `503`. C'est le test « le process et SQLite répondent ».
- **Logs** : le serveur écrit sur `stdout`/`stderr`, récupérés par systemd/journald en déploiement systemd. Messages utiles :
  - `[agent] turn cost limit reached ($… > $…) for dot …` ;
  - `[model] premier token > … ms — bascule vers …` ;
  - `[corpus] … extrait(s) injecté(s)` ;
  - `[agent]` et erreurs API génériques.
- **Journald** : `journalctl -u <service> -f` (le nom de l'unité dépend de votre déploiement ; voir [23 — Déploiement systemd](23-deploiement-systemd.md)).
- **Métriques système** : `GET /api/metrics` expose des mesures d'hôte best-effort (CPU, mémoire, réseau, disque) lues dans `/proc` (`src/server/metrics.ts`). Ce n'est pas un backend de métriques applicatives.

Il n'y a **pas** d'endpoint Prometheus/OpenTelemetry dans le code. L'observabilité se limite à SQLite (`usage`), `/health`, `/api/metrics` (hôte) et les logs.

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
- Une ligne `usage` par appel modèle, en best-effort ; TTS et traduction écrivent aussi, avec des coûts souvent `null` ou approximés.
- Plafond par tour : **1 $** par défaut (`AGENT_MAX_TURN_COST_USD`) ; un modèle non tarifé échappe au plafond.
- Limite mensuelle par compte : contrôle dur au démarrage du tour, aussi appliqué à la voix et à la traduction.
- `/health` prouve la base ; le panneau Usage et la barre de tokens affichent `~` dès que le coût est inconnu.
