# Faire tourner un LLM local

NevaDots peut travailler avec un modèle servi par **llama.cpp / `llama-server`**, en direct (`llamacpp`) ou derrière LiteLLM (`local-test`). Ce chapitre décrit le montage générique : un slot mono-modèle, les variables qui comptent, le script de bascule, le warmup du cache KV et les limites honnêtes d'un modèle local sur CPU.

---

## Pourquoi llama-server

`llama-server` expose une API OpenAI-compatible (`/v1/chat/completions`, `/v1/models`, `/health`). NevaDots n'a donc rien de spécifique à apprendre : il voit un provider ordinaire avec une base URL loopback et une clé locale.

Deux façons de le brancher :

- **direct** : provider `llamacpp`, base `http://127.0.0.1:8080/v1` (`src/server/providers.ts`) ;
- **via LiteLLM** : une entrée `model_name` stable (par exemple `local-test`) qui route vers le serveur local (voir [10 — LiteLLM](10-litellm.md)).

Le direct supprime un intermédiaire ; la passerelle apporte l'uniformité avec les autres modèles. Mesuré sur un même appel à cache chaud, la différence est négligeable (proxy fin) : la lenteur vient du calcul, pas du détour.

---

## Un slot, un seul GGUF

Un `llama-server` charge **un seul modèle à la fois**. Le slot est la combinaison :

- d'un fichier GGUF ;
- d'un alias de service ;
- d'un contexte (`--ctx-size`) ;
- d'un binaire éventuellement différent (fork).

Tous les GGUF restent sur le disque : on **débranche** un modèle, on ne le supprime pas. C'est ce qui permet de revenir en arrière en une commande.

Point contre-intuitif vérifié dans le code : **llama-server ignore le nom de modèle demandé** et sert le GGUF chargé. Le commentaire de `PROVIDER_DEFS` le dit explicitement : « Le nom du modèle est déclaratif — llama.cpp sert le GGUF branché quel qu'il soit ». Conséquence :

- côté NevaDots, l'alias (`LLAMACPP_MODELS`, ou `local-test` côté LiteLLM) doit rester **synchrone avec ce qui est réellement branché** ;
- ne jamais déclarer deux entrées pointant vers le même serveur : l'une mentirait sur le modèle servi ;
- le modèle réellement chargé se lit sur `GET http://127.0.0.1:8080/v1/models`.

---

## Les variables qui comptent

| Option | Rôle | Valeur de départ conseillée |
| --- | --- | --- |
| `--model <chemin-modele>` | GGUF à charger | votre fichier |
| `--alias <nom>` | nom affiché par `/v1/models` | identique à `*_MODELS` côté NevaDots |
| `--ctx-size <n>` | fenêtre de contexte | **≥ 16384** avec NevaDots (voir plus bas) |
| `--threads <n>` | threads de **décodage** | cœurs physiques, ex. 6 |
| `--threads-batch <n>` | threads de **pré-remplissage** | ~2× les threads de décodage, ex. 12 |
| `--flash-attn on` (`-fa`) | attention flash | `on` sur les builds récents |
| `--jinja` | applique le template de chat du GGUF | **obligatoire** pour les tool calls |
| `--reasoning on/off` | réflexion native du modèle (selon le build/le fork) | selon le modèle, voir compromis |
| `--reasoning-effort low/medium/high` | dosage de la réflexion (selon le build/le fork) | `medium` par défaut si disponible |
| `--cache-reuse <n>` | réutilise des morceaux de cache KV | activer si le préfixe est stable |
| `--parallel <n>` | slots de requêtes simultanées | 1 si un seul utilisateur à la fois |
| `--api-key-file <fichier>` | clé Bearer attendue | fichier lisible par le service uniquement |
| `--host 127.0.0.1 --port 8080` | écoute | loopback strict |

Les sémantiques de ces drapeaux sont celles de **llama.cpp** (documentation amont), pas du dépôt NevaDots. Les valeurs validées ici sont des relevés d'exploitation, pas des garanties universelles.

### Pourquoi `--jinja` est non négociable

Sans `--jinja`, le serveur ne peut pas appliquer le template de chat du GGUF ni sérialiser les appels d'outils. Le modèle répond en texte brut ; NevaDots ne reçoit jamais de `tool_calls` et l'agent ne peut rien exécuter. Sur un modèle sans support natif des outils, `/v1/models` peut d'ailleurs annoncer seulement `capabilities: ["completion"]`.

À l'inverse, un modèle destiné au chat général (sans outils) fonctionne très bien sans appels d'outils — mais alors il faut couper les outils côté NevaDots, sinon le prompt décrit des outils que le modèle ne peut pas appeler.

---

## Pourquoi un contexte ≥ 16384

Le prompt système de NevaDots n'est pas une phrase : il contient persona, flow, autonomie, règles de sécurité et de code, préférences du compte, consigne d'émojis et **schémas d'outils** ; notes de session, page ouverte, skills suggérées et corpus arrivent en plus dans le contexte du tour, en tête du dernier message. Le relevé d'exploitation donne environ **8 400 tokens** pour le seul prompt système + outils d'un tour (mesure antérieure à l'ajout de la règle `EMOJI` du 2026-12-20, non re-mesurée depuis), avant même l'historique de conversation.

Avec `--ctx-size 8192`, llama.cpp refuse la requête (`400`), LiteLLM remonte une erreur de fenêtre de contexte, et le tour n'aboutit jamais. Le symptôme côté chat est un tour qui « ne répond pas », pas un message clair.

Règles pratiques :

- **16384** est le plancher pour discuter avec outils ;
- **32768** ou plus si vous gardez de longues conversations ou un gros corpus injecté ;
- un contexte plus grand consomme plus de RAM pour le cache KV — ce n'est pas gratuit sur CPU ;
- vérifier après chaque changement que `/v1/models` répond et qu'un tour court passe.

---

## Le script de bascule (`llama-use`)

Un script d'exploitation — hors dépôt, fourni par l'installateur — rend le slot utilisable :

```text
llama-use              # affiche l'état : modèle, alias, contexte, port
llama-use <alias>      # branche un modèle connu par son alias
llama-use <chemin-modele.gguf> [ctx]   # branche un fichier, contexte optionnel
```

Le deuxième argument fixe le contexte du branchement (défaut souvent 8192 ; passer `16384` pour NevaDots) :

```bash
llama-use <chemin-modele.gguf> 16384
```

### Le patron d'implémentation

Un service systemd ne peut pas prendre une **variable** en position d'exécutable (`status=203/EXEC`). D'où le schéma suivant, générique :

1. le script écrit un fichier d'environnement, par exemple `/etc/llama-server/model.env`, contenant `LLAMA_MODEL`, `LLAMA_ALIAS`, `LLAMA_CTX` ;
2. l'unité systemd lit ce fichier (`EnvironmentFile=-/etc/llama-server/model.env`) ;
3. l'unité exécute un **lien stable** (`/etc/llama-server/current-bin`) vers le binaire voulu — pas `${LLAMA_BIN}` ;
4. le script repointe le lien si le binaire change, redémarre le service, puis attend `/health`.

Exemple d'unité (à adapter, pas à copier aveuglément) :

```ini
[Service]
EnvironmentFile=-/etc/llama-server/model.env
ExecStart=/etc/llama-server/current-bin \
  --model ${LLAMA_MODEL} \
  --alias ${LLAMA_ALIAS} \
  --ctx-size ${LLAMA_CTX} \
  --host 127.0.0.1 --port 8080 \
  --threads 6 --threads-batch 12 \
  --flash-attn on --jinja \
  --api-key-file /etc/llama-server.apikey
Restart=on-failure
```

Le script doit être **idempotent** : rebrancher le même modèle ne doit pas casser le service, et un échec de santé doit laisser l'ancien état identifiable.

---

## Warmup du cache KV

Le premier tour après un (re)branchement paie le **pré-remplissage complet** du prompt système. Le cache KV ne contient encore rien. Deux stratégies se complètent :

1. **laisser le cache vivre entre les tours** : tant que le préfixe est identique, il est réutilisé ;
2. **warmup explicite** : rejouer le préfixe système juste après le branchement.

### Mesure

Sur un petit modèle CPU, le même prompt système a donné :

- **TTFT ≈ 18 s à froid** ;
- **≈ 0,5 s après warmup** ;
- environ **85 %** de tokens relus depuis le cache sur les tours suivants du chat.

Ce sont des relevés sur une machine donnée (i5-12500, CPU only), pas une loi générale : à re-mesurer sur votre matériel et votre modèle.

### Procédure générique

```bash
# 1. Récupérer l'alias réellement servi
curl -s http://127.0.0.1:8080/v1/models \
  -H "Authorization: Bearer <clé-locale>"

# 2. Rejouer le préfixe exact (même texte, même date, mêmes outils)
curl -s http://127.0.0.1:8080/v1/chat/completions \
  -H "Authorization: Bearer <clé-locale>" \
  -H "Content-Type: application/json" \
  -d '{
    "model": "<alias>",
    "messages": [{"role":"system","content":"<préfixe-système-exact>"}],
    "max_tokens": 1,
    "stream": false
  }'
```

Le préfixe doit être **exactement** celui que NevaDots enverra : même persona, même date du jour, mêmes groupes d'outils, même consigne d'émojis. Les notes de session, la page et le corpus n'en font plus partie depuis le 2026-12-19 (ils sont dans le contexte du tour, après l'historique) : le préfixe d'un Dot ne change donc qu'avec la date, les réglages du Dot, les préférences du compte ou les outils. Une date différente ou un outil en plus invalide la réutilisation et le warmup ne sert à rien.

**Questions de suivi sur un modèle local** : activées par défaut (`FOLLOWUPS_ENABLED=1`), elles ajoutent après chaque réponse texte d'au moins 200 caractères un appel annexe vers le modèle du tour (ou le modèle dédié réglé) pour proposer jusqu'à 3 questions. Sur un serveur local mono-slot, cet appel peut retarder un tour lancé juste après ; coupez-le avec `FOLLOWUPS_ENABLED=0` ou choisissez un modèle annexe dédié, et un modèle qui réfléchit trop peut tronquer la sortie (aucune suggestion dans ce cas).

Le script de branchement peut appeler ce warmup en **best-effort** après `/health` : un échec ne doit pas empêcher le service de démarrer.

---

## Architectures non supportées : le fork

llama.cpp refuse de charger un GGUF dont l'architecture n'est pas reconnue par le binaire installé. L'erreur ressemble à :

```text
unknown model architecture: '<architecture>'
```

Trois issues :

1. **mettre à niveau le binaire** vers une release qui supporte l'architecture (souvent suffisant) ;
2. **recompiler avec un patch** sur un commit épinglé (fork du projet) ;
3. **renoncer** si le coût de maintenance dépasse le bénéfice.

Un fork, c'est un binaire à maintenir, à rebaser et à re-tester à chaque mise à jour. Pour un petit modèle qui n'apporte rien face à un modèle déjà servi, la bonne décision est souvent de ne pas le brancher. NevaDots garde d'ailleurs une entrée de provider dédiée (`olala`) pour un fork de ce type — l'entrée existe dans le registre, mais aucun serveur n'est supposé tourner derrière par défaut. Vérifier `general.architecture` dans les métadonnées du GGUF **avant** de promettre un « plug and play ».

---

## Chat vs coding : le compromis honnête

Un modèle local de quelques milliards de paramètres, quantifié Q4/Q5, est :

- **correct** pour du chat en français, des résumés, des reformulations, des réponses courtes ;
- **faible** pour du code réel : appels d'outils imprécis, arguments JSON tronqués, raisonnement multi-étapes fragile ;
- **lent** sur CPU dès que le prompt grossit (voir [27 — Performances](27-astuces-perf.md)).

Le mode raisonnement change le profil :

- `off` : réponses directes, plus rapides, mais respect des consignes parfois moins bon ;
- `low` : compromis, réponses parfois trop courtes ;
- `medium`/`high` : meilleures réponses, mais un tour peut durer une minute à froid.

Conclusion pratique : utiliser le local pour ce qu'il fait bien (chat privé, zéro coût, zéro réseau), et garder un modèle cloud pour le coding et les tâches agentiques longues.

---

## Brancher dans NevaDots

**En direct (`llamacpp`)**

```bash
# .env — valeurs locales, jamais commitées
LLAMACPP_API_KEY=<contenu-de-la-clé-llama-server>
LLAMACPP_MODELS=<alias-servi>
# LLAMACPP_BASE_URL=http://127.0.0.1:8080/v1
```

Puis, dans le sélecteur, choisir `llamacpp::<alias>` pour le Dot.

**Via LiteLLM**

```yaml
# config.yaml de la passerelle
model_list:
  - model_name: local-test
    litellm_params:
      model: openai/<alias>
      api_base: http://127.0.0.1:8080/v1
      api_key: os.environ/LLAMACPP_UPSTREAM_KEY
```

Le nom `local-test` reste **stable** même quand le GGUF change : côté NevaDots, l'entrée ne ment pas, puisque llama-server ignore le nom demandé.

Dans les deux cas, ajoutez une entrée `[0, 0]` dans `MODEL_PRICES_USD_PER_M` (`src/shared/pricing.ts`) pour votre alias : le coût affiché sera nul (gratuit avéré) au lieu d'inconnu. Et comme la base URL est loopback, le client affiche la notice de pré-remplissage au lieu de laisser croire à un blocage.

---

## Diagnostic rapide

| Symptôme | Cause probable | Vérification |
| --- | --- | --- |
| 503 pendant un tour | modèle en cours de chargement | attendre, puis `GET :8080/health` |
| 404 « modèle inconnu » | alias NevaDots ≠ alias servi | `GET /v1/models` |
| 400 contexte | `--ctx-size` trop petit | passer à 16384+ |
| Aucun appel d'outil | `--jinja` absent ou modèle sans outils | tester un appel simple |
| Premier tour très long | cache KV froid | warmup / attendre le 2e tour |
| 401 local | clé `--api-key-file` absente côté client | comparer le contenu |
| « Le modèle n'envoie plus rien depuis 300 s : flux coupé » | génération figée plus de 5 min **après** le premier morceau | vérifier le serveur ; au besoin monter `AGENT_STREAM_IDLE_TIMEOUT_MS` (le pré-remplissage avant le premier morceau n'est pas concerné) |

Un backend loopback n'a ni bascule TTFT ni relance automatique des 429/5xx : l'erreur remonte telle quelle, avec un message dédié pour le 503 (« le modèle local charge encore ») et le 404.

---

## À retenir

- Un `llama-server` = **un seul GGUF** ; on débranche, on ne supprime pas, et l'alias NevaDots doit refléter ce qui est réellement chargé.
- `--ctx-size` **≥ 16384** est un plancher : le prompt système + outils pèse déjà ~8 400 tokens.
- `--jinja` est obligatoire pour les tool calls ; sans lui, l'agent ne peut rien exécuter.
- `--threads` pilote le décodage, `--threads-batch` le pré-remplissage ; les deux se règlent et se mesurent séparément.
- Le premier tour paie le cache KV froid (relevé : ~18 s → ~0,5 s après warmup, sur i5-12500 CPU only) — ne jamais juger sur le premier message.
- Une architecture GGUF non supportée exige une mise à niveau ou un fork : à évaluer avant de promettre un branchement.
