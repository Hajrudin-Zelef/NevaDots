# Astuces de performance

Un tour d'agent se décompose en deux temps très différents : le **pré-remplissage** (lire tout le prompt) et le **décodage** (écrire la réponse). Confondre les deux mène aux mauvais diagnostics. Ce chapitre donne des ordres de grandeur, les leviers réels, et ce que l'interface fait déjà pour vous.

Les chiffres cités sont des **relevés sur un i5-12500, CPU only**, avec un petit modèle quantifié. Ce ne sont pas des garanties : à re-mesurer sur votre matériel, votre modèle et votre contexte.

---

## Deux phases, deux vitesses

**Pré-remplissage (prefill)** : le modèle lit le prompt système, les schémas d'outils, la mémoire, les notes de session et l'historique. Le coût est **proportionnel à la taille du prompt**, pas à la longueur de la réponse. C'est là que partent les grosses attentes sur CPU.

**Décodage (decode)** : le modèle génère les tokens de réponse un par un. Le débit dépend du modèle, de la quantification, des threads et de la mémoire.

Conséquence : un gros prompt peut coûter plusieurs dizaines de secondes avant le **premier** token, puis la réponse sortir à 14 tok/s. Les deux nombres ne se comparent pas.

---

## Ce que ça donne sur CPU

| Mesure                               | Ordre de grandeur (i5-12500, CPU only)      |
| ------------------------------------ | ------------------------------------------- |
| Prompt système + outils d'un tour    | **≈ 8 400 tokens**                          |
| Pré-remplissage                      | **36–47 tok/s** selon la version du binaire |
| Décodage                             | **12–14 tok/s**                             |
| Gros prompt (~24 Ko), cache froid    | **~59 s** avant le premier token            |
| Même prompt, cache chaud             | **~0,5 s**                                  |
| TTFT après warmup du préfixe système | **~0,5 s** (contre **~18 s** à froid)       |
| Hit de cache observé en chat         | **~85 %** des tokens d'entrée               |

Ces relevés proviennent de sessions et de prompts différents : ne les combinez pas arithmétiquement (chargement du modèle, taille réelle du prompt et état du cache varient). Ils varient aussi fortement avec le modèle (un 1,7B n'est pas un 7B), la quantification (Q4/Q5/Q8) et le contexte. Ils servent à **situer** un comportement, pas à benchmarker.

---

## Le détour réseau n'est pas le problème

Quand le modèle est local, la requête fait `NevaDots → 127.0.0.1 → llama-server`. Ajouter LiteLLM au milieu ajoute un proxy fin, pas un aller-retour Internet.

Relevé : un appel identique à cache chaud passe en **~2,4 s des deux côtés**. La lenteur vient du calcul (pré-remplissage CPU + décodage), pas de la passerelle. Chercher à « raccourcir le chemin réseau » est une fausse piste ; réduire le prompt ou chauffer le cache est la vraie.

---

## Le cache KV et le préfixe stable

Le cache KV conserve l'état calculé pour un préfixe de conversation. Tant que le début est **identique**, le serveur le réutilise et ne recalcule que la suite.

NevaDots est conçu pour ça (`src/server/agent-prompt.ts`) :

- la date est injectée **au jour près** (`nowDay` + `nowIso`), jamais à l'heure ;
- le prompt interdit explicitement de citer l'heure ;
- le prompt système (persona, flow, sécurité, règles) est stable d'un tour à l'autre ;
- depuis le 2026-12-19, les blocs variables d'un tour (page ouverte, notes de session, blocs de mémoire de projet, skills suggérées, corpus, accusé d'une mémoire enregistrée) ne sont plus dans le prompt système ; les préférences du compte y restent, car elles changent rarement : ils partent dans un bloc `[TURN CONTEXT]` en tête du **dernier** message utilisateur, donc **après** l'historique (`src/server/prompt-cache.ts`). Avant, un changement de note ou de page invalidait tout l'historique qui suivait le prompt système ; désormais l'historique reste servi depuis le cache au premier appel de chaque tour ;
- vers OpenRouter, l'en-tête `x-session-id` garde la conversation sur le même fournisseur (cache chaud).

Résultat mesuré : ~85 % de hit en chat, et un deuxième tour quasi instantané sur le même prompt.

### Ce qui casse le cache

- changer la date (minuit) ;
- changer les outils disponibles (toggle, groupe chargé, capacité du modèle) ;
- réordonner les messages ou réécrire l'historique ;
- redémarrer ou rebrancher le modèle (cache vidé) ;
- changer le modèle ou la quantification ;
- une compaction qui prolonge son résumé (le résumé déjà fait, lui, est rendu à l'identique tant que le début de la conversation ne change pas).

Un « premier tour lent » après un redémarrage est donc **normal**. Un dixième tour lent sur le même prompt mérite une enquête.

---

## Warmup après (re)branchement

Après un `llama-use`, un redémarrage ou un changement de GGUF, le cache est froid. On peut rejouer le **préfixe système exact** une fois :

```bash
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

Gain relevé : **TTFT ~18 s → ~0,5 s** sur le même prompt. Le préfixe doit être le vrai, avec la bonne date et les mêmes outils ; sinon le warmup ne réutilise rien. Depuis que le contexte du tour est sorti du prompt système (2026-12-19), ce préfixe ne dépend plus des notes ni de la page : un warmup reste valable toute la journée pour un même Dot, tant que ses réglages, ses outils et les préférences du compte ne changent pas.

Un warmup hooké au script de branchement, en best-effort, évite le « premier message qui pend » après chaque bascule. Voir [09 — LLM local](09-llama-local.md).

---

## Ne jamais juger sur le premier message

C'est la règle la plus utile :

- le premier tour paie le pré-remplissage complet ;
- les suivants réutilisent le cache ;
- le **tok/s affiché** mélangeait autrefois pré-remplissage et décodage, ce qui donnait des chiffres absurdes (5 tok/s perçus pour 14 réels).

L'interface corrige déjà cela (`src/client/RunClock.tsx`, minuteur isolé du transcript depuis le 2026-12-19 : il se met à jour chaque seconde sans redessiner tout le fil) :

- `firstTokOffset` mémorise l'instant du premier **texte de réponse** (pas la réflexion) ;
- `decodeSecs = max(1, elapsed − firstTokOffset)` ;
- le débit affiché ne compte que la phase de décodage ;
- les tokens de sortie sont estimés à `caractères / 4`.

Pour comparer deux réglages, utilisez toujours **le même prompt, à cache chaud, plusieurs fois**.

---

## Réduire le prompt

Le pré-remplissage est proportionnel au prompt : chaque token économisé se paie en temps (et en argent sur le cloud).

### Le toggle « outils »

Le composer a un interrupteur d'outils (le « Wrench »). Côté serveur (`src/server/dot-agent.ts`) :

```ts
const codingActive = dot.toolsEnabled !== false;
const effectiveTools = codingActive && toolsAllowed;
```

Quand il est **off** :

- aucun outil n'est exposé au modèle ;
- le prompt bascule sur `toolsAvailable: false` ;
- les schémas d'outils disparaissent et les consignes se réduisent.

Relevé : le prompt d'un chat général sans outils est **environ deux fois plus petit**. C'est le levier le plus rentable pour une conversation simple.

### Les budgets de contexte

`src/server/agent-prompt.ts` borne les blocs variables :

| Bloc                           | Budget                                              |
| ------------------------------ | --------------------------------------------------- |
| Mémoires du compte             | 2 000 caractères                                    |
| Mémoires de projet (par scope) | 2 000 caractères par bloc (`PROJECT_MEMORY_BUDGET`) |
| Contenu de page                | 3 000 caractères                                    |
| Extraits de corpus             | 6 000 caractères (5 extraits max)                   |
| Notes de session               | ~2 KiB (`SESSION_BRAIN_PROMPT_BYTES`)               |

Ce ne sont pas des détails : sans bornes, un `JSON.stringify` de mémoires ou une page entière font exploser l'entrée. Le contenu complet reste accessible par outil (`read_space_page`, `session_brain_read`).

### Le budget par Dot

Chaque Dot peut avoir un `contextBudget` : `32768`, `65536`, `131072`, ou `null` (Max). Un petit budget force la compaction plus tôt et réduit le pré-remplissage maximal ; `null` vaut 256K. Définissez `OPENAI_CONTEXT_WINDOW` à la vraie fenêtre de votre modèle : elle borne la fenêtre de compaction de tous les Dots, pour qu'un modèle à 128K ne soit pas traité comme un 256K (`compactionWindow`, `src/server/context-compaction.ts`).

### Ce que NevaDots économise sans perte

Le lot « tokens » du 2026-12-19 réduit l'entrée sans rien jeter que le modèle ne puisse relire :

| Mesure                              | Effet                                                                                                                                                                                                                | Source                                                           |
| ----------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------- |
| Contexte du tour après l'historique | l'historique reste en cache d'un tour à l'autre                                                                                                                                                                      | `prompt-cache.ts`                                                |
| Captures d'écran                    | 2 gardées en image dans la boucle d'un tour ; les plus anciennes deviennent une ligne de texte                                                                                                                       | `screenshot-middleware.ts` (`MAX_SCREENSHOTS_IN_CONTEXT`)        |
| Sorties de commande                 | bornées à 8 000 caractères côté service (30 % / 70 %) puis à 6 000 côté entrée modèle avec archivage/`recall`, en gardant début et fin                                                                               | `computer-service.ts`, `clipHeadTail`, `dot-agent.ts`            |
| Compaction                          | tout le milieu est lu par morceaux de 64 000 caractères ; un résumé fait n'est jamais refait ; une réponse vide/tronquée est rejetée                                                                                 | `context-compaction.ts`, `magic-compaction.ts`                   |
| Appels annexes                      | notes de session, résumés et questions de suivi peuvent passer par un modèle léger, sans réflexion ; les questions de suivi sont coupées par `FOLLOWUPS_ENABLED=0`                                                   | `aux-model.ts`, `follow-ups.ts`, `AGENT_AUX_*` ou réglage du Dot |
| Réflexion auto                      | une question courte avec un mot comme « erreur » ou « bug » passe en `medium` au lieu de `high`                                                                                                                      | `reasoning-effort.ts`                                            |
| Préchargement RAG                   | après un tour avec corpus, les questions de suivi candidates sont préchargées en RAM (TTL 10 min) pour éviter un nouvel appel `/rag/search` au clic ; le gain réel dépend du taux de clic et du temps de préparation | `rag-prefetch.ts`                                                |

Les appels de résumé et de questions de suivi sont comptés dans l'usage : vous voyez ce qu'ils coûtent dans le panneau de consommation. Le préchauffage RAG ne consomme pas de modèle (uniquement le service corpus), mais peut ajouter des requêtes ; il reste fail-open et silencieux dans les logs.

### Les groupes d'outils paresseux

Les outils sont chargés par groupes (`load_tools`). Ne charger que ce dont la tâche a besoin réduit les schémas présents dans le prompt. Un Dot « chat » n'a pas besoin du groupe computer ou PDF.

---

## Régler llama.cpp

Ordre de priorité :

1. **Contexte** : `--ctx-size 16384` minimum pour NevaDots (le prompt système + outils pèse déjà ~8 400 tokens). Plus grand = plus de RAM KV.
2. **Threads** : `--threads` pour le décodage, `--threads-batch` pour le pré-remplissage. Relevé : `6 / 12` bat `6 / 6` (décodage ~14 vs ~12 tok/s).
3. **Flash attention** : `--flash-attn on` (`-fa`) sur les builds récents.
4. **Batch/ubatch** : à ajuster selon la RAM et le CPU ; à re-mesurer, pas à copier.
5. **Parallélisme** : `--parallel 1` si un seul tour à la fois ; augmenter si plusieurs Dots travaillent en parallèle, au prix de la RAM KV.
6. **Clé** : `--api-key-file` plutôt qu'une clé en ligne de commande visible dans `ps`.

Ne jamais éditer l'unité systemd pour un test : lancer une instance éphémère sur un autre port, mesurer, puis décider. Attention aux `pkill -f` qui peuvent tuer leur propre shell si le motif se matche.

---

## Disque, mémoire, modèle

- Le chargement initial lit le GGUF : un **SSD local** vaut mieux qu'un partage réseau.
- `--mlock` empêche le modèle d'être chassé de la RAM, au prix de la mémoire verrouillée.
- Une quantification plus basse (Q4) réduit la RAM et accélère un peu, au prix de la qualité.
- Un contexte très grand réserve beaucoup de KV : sur une petite machine, 16384 est souvent le bon compromis.

---

## Quand un GPU change tout

Sur CPU, le pré-remplissage et le décodage sont limités par la bande passante mémoire et le nombre de cœurs. Un GPU déplace les deux d'**un ordre de grandeur ou plus** sur les modèles qui tiennent dans sa VRAM. L'ordre de grandeur dépend du couple GPU/modèle : à chiffrer chez vous, ne pas recopier un chiffre de benchmark.

Le calcul reste le même : un prompt de 8 000 tokens coûte toujours un pré-remplissage, simplement beaucoup plus rapide. Le cache KV et le warmup restent utiles.

---

## La notice de pré-remplissage côté client

Elle est déterministe (`src/client/turn-status.ts`) :

```ts
if (!running || !providerLocal) return false;
if (elapsed < 8) return false;
if (firstTokOffset !== null) return false;
if (reasoningCount > runStartReasoningCount) return false;
return true;
```

Autrement dit : backend **loopback**, plus de **8 s** sans texte ni réflexion, et toujours en cours. Le message affiché :

> « Pré-remplissage du modèle local en cours… Premier tour plus long (cache froid), les suivants sont instantanés. »

Elle disparaît dès le premier token ou la première réflexion, et ne sort **jamais** sur un backend distant. C'est une explication, pas un spinner de plus.

---

## Checklist de mesure

1. Même prompt, même modèle, même contexte.
2. Cache chaud (deuxième tour), sinon vous mesurez le pré-remplissage.
3. Regarder séparément le TTFT et le débit de décodage.
4. Changer **un** réglage à la fois (threads, batch, contexte).
5. Noter la version du binaire et la quantification.
6. Re-mesurer après chaque mise à jour : les débits bougent.

---

## À retenir

- Pré-remplissage ∝ taille du prompt ; décodage ∝ longueur de la réponse. Ne pas mélanger les deux.
- Ordres de grandeur sur i5-12500 CPU only : ~36–47 tok/s de pré-remplissage, ~12–14 tok/s de décodage, ~8 400 tokens de prompt système + outils.
- Le cache KV fait tout le ressenti : ~59 s à froid contre ~0,5 s à chaud sur un gros prompt ; garder le préfixe stable (date au jour près, pas d'heure).
- Le warmup après (re)branchement ramène le TTFT de ~18 s à ~0,5 s — à re-mesurer chez vous.
- Le toggle d'outils réduit le prompt d'environ moitié : le meilleur levier pour un chat simple.
- Le contexte du tour vit après l'historique : notes de session, page et corpus ne cassent plus le cache de la conversation.
- Captures (2 max), sorties de commande (début + fin) et résumés réutilisés limitent l'entrée sans perte d'information.
- Ne jamais conclure sur le premier message ; l'interface exclut déjà le pré-remplissage du tok/s affiché.
