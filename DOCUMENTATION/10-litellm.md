# LiteLLM comme passerelle

LiteLLM est un proxy OpenAI-compatible : une **clé maître** côté NevaDots, plusieurs **clés amont** côté passerelle (cloud et llama.cpp local). NevaDots ne voit qu'un endpoint et un catalogue de `model_name`. Ce chapitre montre un montage générique, comment le sécuriser, et les pièges qui coûtent une heure de diagnostic.

---

## Rôle exact

```text
NevaDots ──(1 clé maître)──▶ LiteLLM :4000 ──┬──▶ DeepSeek
                                             ├──▶ OpenRouter
                                             ├──▶ OpenCode / autre API
                                             └──▶ llama-server :8080 (local)
```

- NevaDots connaît le provider `litellm` (`src/server/providers.ts`) : base `http://127.0.0.1:4000/v1`, clé `LITELLM_API_KEY`, modèles `LITELLM_MODELS`.
- LiteLLM détient les vraies clés amont ; NevaDots ne stocke que la clé maître.
- Le catalogue visible par le sélecteur, ce sont les `model_name` du `config.yaml` — pas les noms internes des fournisseurs.

L'intérêt : un seul point à configurer, une rotation de clé amont qui ne touche pas l'application, et un modèle local exposé comme les autres. Le coût : un processus de plus, une version à suivre, et des erreurs d'amont parfois opaques.

---

## Un `config.yaml` générique

Exemple minimal, **entièrement à placeholders** :

```yaml
model_list:
  # Cloud « classique » : clé lue dans l'environnement du conteneur
  - model_name: deepseek-chat
    litellm_params:
      model: deepseek/deepseek-chat
      api_key: os.environ/DEEPSEEK_UPSTREAM_KEY

  - model_name: openrouter-deepseek
    litellm_params:
      model: openrouter/deepseek/deepseek-chat
      api_key: os.environ/OPENROUTER_UPSTREAM_KEY

  # Second amont OpenAI-compatible (routeur, offre groupée, etc.)
  - model_name: opencode-go
    litellm_params:
      model: openai/<modele-servi>
      api_base: https://<hote-amont>/v1
      api_key: os.environ/OPENCODE_UPSTREAM_KEY

  # llama.cpp local : nom STABLE, le GGUF branché peut changer
  - model_name: local-test
    litellm_params:
      model: openai/<alias-servi-par-llama-server>
      api_base: http://127.0.0.1:8080/v1
      api_key: os.environ/LLAMACPP_UPSTREAM_KEY

general_settings:
  master_key: os.environ/LITELLM_MASTER_KEY
```

Règles :

- `model_name` est l'identifiant que NevaDots affiche et envoie. Choisissez-le **identique** à ce que vous mettrez dans `LITELLM_MODELS`.
- `litellm_params.model` est la route amont réelle (`provider/modele`).
- `os.environ/<VAR>` évite d'écrire une clé dans le YAML.
- Un `model_name` stable (`local-test`) est préférable à un nom qui suit le GGUF : llama-server ignore le nom demandé, donc renommer l'entrée à chaque bascule ne fait que casser la configuration NevaDots.

### Pourquoi un nom stable pour le local

`llama-server` sert **le GGUF chargé**, quel que soit le `model` demandé (commentaire explicite dans `PROVIDER_DEFS`). Si vous déclarez deux entrées pointant vers le même serveur, l'une des deux mentirait sur ce qui est réellement servi. Une seule entrée, un seul alias logique.

---

## Le conteneur

```yaml
services:
  litellm:
    image: berriai/litellm:main-stable   # épingler un tag en production
    ports:
      - "127.0.0.1:4000:4000"   # loopback uniquement
    volumes:
      - ./config.yaml:/app/config.yaml:ro
    env_file:
      - ./.env
    command: ["--config", "/app/config.yaml"]
    restart: unless-stopped
```

Points importants :

- **`127.0.0.1:4000:4000`** : le port n'est pas exposé au réseau. Si NevaDots tourne dans un autre conteneur, adaptez le réseau, mais ne publiez pas `4000` sur `0.0.0.0` sans pare-feu.
- **`env_file`** : les clés amont et la clé maître vivent dans un fichier hors dépôt, permissions `600`.
- **`config.yaml` monté en lecture seule** : une erreur de l'application ne peut pas réécrire la configuration.
- La version d'image doit être **épinglée** en production (`main-stable` bouge). Notez le tag utilisé et testez avant de monter.

Certains déploiements utilisent `network_mode: host` : c'est valide, mais alors le port est réellement sur l'hôte — la boucle locale reste la seule barrière.

---

## Sécurité

1. **Clé maître longue et aléatoire** (`LITELLM_MASTER_KEY`), générée comme un secret, jamais commitée.
2. **Bind loopback** ou réseau Docker privé ; jamais d'exposition publique directe.
3. **TLS devant** si l'accès est distant (reverse proxy), avec authentification.
4. **Clés amont uniquement dans l'environnement de la passerelle** ; NevaDots n'en stocke aucune.
5. **Rotation** : changer la clé maître est une opération de la passerelle ; NevaDots doit être mis à jour en même temps (nouvelle `LITELLM_API_KEY`).
6. Les logs LiteLLM peuvent contenir des prompts : traitez-les comme des données sensibles.

---

## Mapping côté NevaDots

| Élément NevaDots | Correspondance LiteLLM |
| --- | --- |
| provider `litellm`, base `:4000/v1` | endpoint du proxy |
| `LITELLM_API_KEY` | `general_settings.master_key` |
| `LITELLM_MODELS` | liste de `model_name` à exposer dans le sélecteur |
| repli de `providers.ts` | liste de secours si `LITELLM_MODELS` est vide |
| `provider::model` | `litellm::<model_name>` |
| sonde d'outils | `GET :4000/model/info` (base sans `/v1`) |

`LITELLM_MODELS` doit rester **synchrone** avec le `config.yaml`. Ajouter un modèle dans LiteLLM sans l'ajouter côté NevaDots le rend invisible ; l'ajouter côté NevaDots sans l'ajouter dans LiteLLM produit un 404 à l'usage.

Le repli codé dans `providers.ts` sert de filet, pas de source de vérité. Il cite des noms historiques (`local-qwen`, par exemple) : si votre passerelle ne les sert plus, retirez-les ou laissez `LITELLM_MODELS` les remplacer.

---

## Rotation d'une clé amont

C'est **le** piège opérationnel :

```bash
# 1. éditer le fichier d'environnement de la passerelle (hors dépôt)
# 2. RECRÉER le conteneur — un restart ne suffit pas
docker compose up -d --force-recreate
```

`docker restart` ne recharge **pas** `env_file` : les variables sont figées à la création du conteneur. Une ancienne clé reste active et les erreurs continuent, ce qui donne l'impression que la nouvelle clé est mauvaise.

- **Changement de `config.yaml` seul** → `docker restart` suffit (le fichier est relu).
- **Changement de clé amont / `env_file`** → `--force-recreate`.
- **Changement de `LITELLM_MODELS` côté NevaDots** → redémarrage de NevaDots (env lu au boot).
- **Changement de clé maître** → les deux côtés.

---

## Sonde de capacité d'outils

Pour le provider `litellm` uniquement, NevaDots interroge `GET {baseUrl sans /v1}/model/info` (`src/server/model-capabilities.ts`) :

- `supports_function_calling: false` → outils désactivés pour ce modèle, prompt `toolsAvailable: false` ;
- champ absent, endpoint absent, 404, erreur réseau ou timeout 1,5 s → **fail-open** (outils conservés) ;
- cache 5 min (booléen), 60 s (inconnu) ; requêtes concurrentes dédoublonnées.

Si votre version de LiteLLM n'expose pas `/model/info`, rien ne casse : la sonde échoue en silence et les outils restent disponibles. C'est un enrichissement, pas une dépendance.

---

## Pièges et messages

| Symptôme | Cause | Correctif |
| --- | --- | --- |
| « Modèle introuvable chez le fournisseur » | `model_name` absent du `config.yaml`, ou faute de casse | aligner `LITELLM_MODELS` et `model_name` |
| « La conversation dépasse la fenêtre de contexte » | modèle amont à contexte court, ou `--ctx-size` local trop petit | réduire/compacter, ou changer de modèle |
| Coût affiché « ~ » | `model_name` absent de `MODEL_PRICES_USD_PER_M` | ajouter le prix, ou accepter l'inconnu (`null`, jamais 0) |
| 401 | clé maître différente entre NevaDots et la passerelle | réaligner `LITELLM_API_KEY` |
| 429 | quota amont atteint | attendre, changer de clé/modèle |
| 5xx | amont indisponible, ou passerelle en cours de démarrage | vérifier les logs LiteLLM |
| 429/5xx jamais relancés | passerelle en loopback : NevaDots ne relance pas une cible locale | régler les relances côté LiteLLM (`num_retries`) |
| Le modèle local répond avec le mauvais nom | deux entrées pointent le même serveur | une seule entrée stable |
| Ancienne clé toujours utilisée | conteneur non recréé | `up -d --force-recreate` |

Le message final vient de `src/server/model-errors.ts` : la passerelle remonte le statut et un corps tronqué, NevaDots traduit en français.

---

## Diagnostic

```bash
# La passerelle répond-elle, et avec quels modèles ?
curl -s http://127.0.0.1:4000/v1/models \
  -H "Authorization: Bearer <clé-maître>"

# Un appel réel (streaming désactivé pour lire le JSON)
curl -s http://127.0.0.1:4000/v1/chat/completions \
  -H "Authorization: Bearer <clé-maître>" \
  -H "Content-Type: application/json" \
  -d '{"model":"<model_name>","messages":[{"role":"user","content":"2+2"}],"max_tokens":16}'

# Les capacités déclarées (outils)
curl -s http://127.0.0.1:4000/model/info \
  -H "Authorization: Bearer <clé-maître>"
```

Toujours tester avec **le même `model_name`** que celui configuré dans NevaDots. Un test qui marche avec un alias différent ne prouve rien.

---

## Limites assumées

- **Point unique de panne** : si LiteLLM tombe, tous les modèles qu'il sert tombent. Le direct `llamacpp` existe justement pour s'en passer.
- **Latence ajoutée** : faible à cache chaud (relevé : un appel identique passe en ~2,4 s des deux côtés), mais réelle sur les petits prompts.
- **Questions de suivi** : avec le réglage par défaut (pas de modèle annexe distinct), la génération des questions de suivi ajoute un appel chat-completions via la passerelle après chaque tour éligible ; `FOLLOWUPS_ENABLED=0` le coupe, ou choisissez un modèle annexe dédié plus léger dans le Dot.
- **Prix** : la passerelle ne transmet pas toujours l'usage exact de l'amont. NevaDots estime à partir de `MODEL_PRICES_USD_PER_M` ; un modèle non tarifé reste « inconnu », jamais « gratuit ».
- **Version** : les endpoints `/model/info` et les champs de capacité varient selon les versions. Ce qui est fail-open aujourd'hui peut devenir un champ ignoré demain — vérifier après mise à jour.

---

## À retenir

- LiteLLM agrège plusieurs amonts derrière **une clé maître** ; NevaDots ne connaît que `:4000/v1` et des `model_name`.
- `model_name` = identifiant NevaDots : garder `LITELLM_MODELS` et le `config.yaml` synchrones.
- Une clé amont changée exige `docker compose up -d --force-recreate` ; `docker restart` ne recharge pas `env_file`.
- Exposer la passerelle en **loopback**, clé maître longue, fichier d'environnement en `600`, TLS devant tout accès distant.
- Le modèle local doit avoir **un seul nom stable** : llama-server ignore le nom demandé.
- La sonde d'outils `/model/info` est fail-open et propre à `litellm` ; son absence ne casse rien.
