# Brancher un corpus documentaire

Le corpus documentaire ajoute une connaissance de référence au Dot : quand la question est couverte, quelques extraits sont injectés dans le contexte du tour. C'est une connaissance **supplémentaire**, jamais une dépendance — si le service est absent, le Dot répond avec ce qu'il sait.

Point important : **le service RAG est externe**. NevaDots ne stocke pas de vecteurs, ne calcule pas d'index et n'implémente pas de recherche. Il n'appelle qu'un contrat HTTP documenté ici. Tout le reste — collecte, indexation, classement — appartient au service.

## Le contrat HTTP

NevaDots appelle une seule route :

```
POST <RAG_URL>/rag/search
Authorization: Bearer <RAG_KEY>     (si RAG_KEY est défini)
Content-Type: application/json

{ "query": "<question, tronquée à 2000 caractères>", "limit": 3 }
```

Réponse attendue :

```json
{
  "covered": true,
  "quality": true,
  "bm25Top": 14.2,
  "corpusVersion": "v2026-12-01",
  "corpusUpdatedAt": "2026-12-20T14:50:06Z",
  "indexedAt": "2026-12-20T18:13:59Z",
  "latestCollection": "collect-261219-sujets",
  "recencyMatch": true,
  "hits": [
    {
      "title": "Titre de la fiche",
      "path": "chemin/interne",
      "snippet": "Extrait textuel de la fiche…",
      "dates": "2026-10-28"
    }
  ]
}
```

Champs exploités (`src/server/rag.ts`) :

- `quality` — **signal d'injection** : booléen, vrai seulement si le service juge le classement BM25 au-dessus de son seuil. Seul `quality: true` déclenche l'injection ; `covered: true` avec `quality: false` est du bruit BM25 mesuré et n'est pas injecté. Absent (service plus ancien) → repli de compatibilité sur `covered: true`.
- `covered` — booléen. `false` signifie « question hors corpus » : rien n'est injecté, et le résultat est mis en cache comme non couvert.
- `bm25Top` — score BM25 du meilleur extrait quand le service le fournit ; journalisé et repris dans l'info-bulle du pied de réponse.
- `corpusVersion` — étiquette de version du corpus (ex. `v2026-12-01`), conservée pour compatibilité ; **ce n'est pas une date de connaissance** et elle n'est plus transmise comme telle au modèle. `unknown` si absente.
- `corpusUpdatedAt`, `indexedAt`, `latestCollection`, `recencyMatch` — métadonnées de fraîcheur optionnelles ajoutées par le service. `corpusUpdatedAt` (repli `indexedAt`) donne la date affichée au modèle dans `Your knowledge is current as of <AAAA-MM-JJ>`. Absentes (service plus ancien) → la phrase de fraîcheur est simplement omise. NevaDots les parse de façon tolérante et les journalise.
- `hits` — tableau, tronqué à **3 entrées**. Un extrait sans `snippet` non vide est écarté. `title` est coupé à 200 caractères, `path` à 400, `dates` à 40.

Tout autre cas — `covered` non booléen, `hits` non tableau, JSON invalide — est traité comme « pas de corpus » avec un avertissement dans le journal. Aucune exception n'est propagée au Dot.

## Configuration

Trois variables (`.env.example`, section « Optional document corpus ») :

| Variable | Rôle | Défaut |
|---|---|---|
| `RAG_URL` | Base URL du service ; vide = fonctionnalité éteinte | vide |
| `RAG_KEY` | Clé client du service, portée lecture | vide (pas d'en-tête envoyé) |
| `RAG_TIMEOUT_MS` | Budget temps de la pré-recherche | `300` |

```
RAG_URL=https://<hote-du-service>
RAG_KEY=<cle-client-lecture>
RAG_TIMEOUT_MS=300
```

Le défaut du code est `300` ms. `.env.example` montre `6000` en commentaire comme valeur d'exemple pour un service avec traduction FR→EN (voir aussi la note sur `.env.example` plus bas) ; ajustez selon votre service.

Au démarrage, une ligne de journal indique si le corpus est configuré, le timeout, et si une clé est présente — **jamais la clé elle-même** (`src/server/index.ts`, l. 143-146). La clé n'apparaît dans aucun log, y compris en cas d'erreur.

Un `RAG_URL` vide n'est pas une erreur : la pré-recherche est simplement ignorée, avec un message `[corpus] non configuré`.

## Le flag par Dot

`documentsEnabled` sur le Dot, **désactivé par défaut**. Il s'active dans Réglages → Dot → Automatisation → « Utiliser le corpus documentaire ».

Le flag seul ne suffit pas : sans `RAG_URL`, le serveur journalise `documentsEnabled mais RAG_URL absent — aucun corpus` et le Dot répond normalement. Les deux conditions sont nécessaires.

## Ce qui est envoyé, ce qui revient

### Deux requêtes au maximum

La pré-recherche se fait une fois par tour, avant le premier appel au modèle (`src/server/dot-agent.ts`, `src/server/thread-context.ts`).

1. **Question courante d'abord** — le texte du tour en cours.
2. **Repli contextuel question courte** — construit par `ragQueriesForTurn`, uniquement pour une question courte/anaphorique (≤ 240 caractères, motifs comme « et… », « combien », « ce modèle », « plus récent »…). Il reprend au plus les **deux messages utilisateur précédents** + la question courante et les puces utiles les plus récentes des notes de session, budget total **1 200 caractères** dont **400 réservés aux notes**. Une question autonome (« Nous sommes à quelle date ? », « Google a sorti un modèle dernièrement ? », « les derniers Gemini ? ») n'entraîne **aucun** repli sur l'ancien fil ni sur les notes : `fallback = question`.
   Le repli ne part que si la question courante n'est **pas couverte** (`!quality && !covered`) et diffère d'elle. Si `covered: true` mais `quality: false`, c'est du bruit BM25 : aucun repli, aucune injection.

Au premier message sans notes, les deux requêtes sont identiques : une seule part.

Un tour sans texte (message vide, pièce jointe seule) ne déclenche aucune pré-recherche.

### Cache et budget temps

- **Cache** : 30 secondes, 100 entrées, clé = question normalisée (minuscules, 200 premiers caractères). Évite de marteler le service quand on reformule la même question.
- **Timeout** : 300 ms par défaut. C'est court volontairement : la pré-recherche ne doit pas retarder visiblement le premier token. Peut être augmenté si le service fait une traduction FR→EN (ex. `RAG_TIMEOUT_MS=6000` dans `.env.example`).
- **Annulation** : si le tour est déjà annulé, aucune requête ne part ; si l'utilisateur arrête pendant la recherche, l'appel est abandonné.
- **Injection conditionnelle** : seul `quality: true` injecte des extraits ; `quality: false` laisse le Dot répondre avec sa connaissance propre.

### Préchauffage des questions de suivi (2026-12-20)

Quand un Dot a `documentsEnabled` et que des questions de suivi sont générées après un tour, le serveur précharge le corpus pour ces questions pendant que l'utilisateur lit la réponse (`src/server/rag-prefetch.ts`, appelé depuis `DotAgent.onResult` si `RAG_URL` est défini) :

- pour chaque question : `searchRag(\`${question} ${topic}\`, config, undefined, { quiet: true })`, avec `topicHint(input.messages, sessionNotes)` (≤ 300 caractères) ;
- **cache RAM** (perdu au redémarrage) : clé = fil + question normalisée, **TTL 10 min**, **3 entrées par fil**, **200 globales** (éviction de la plus ancienne), **concurrence globale 2** ;
- une nouvelle série remplace la précédente (numéro de génération par fil) : une réponse d'ancienne série n'écrase jamais la nouvelle ; deux préchauffages simultanés de la même question ne font qu'un `fetch` ;
- `takePrefetchedRag(threadId, question)` est appelé en tête du bloc RAG du tour suivant, avec le texte utilisateur : si un résultat `quality` est présent, il est consommé (une seule fois), journalisé `[corpus] prefetch hit`, et aucun appel `/rag/search` n'est fait pour la question ; sinon la recherche normale `primary`/`fallback` reprend la main ;
- **silence des logs** : `searchRag` accepte `{ quiet: true }` pour ne jamais écrire le texte des requêtes préchauffées ; `rag-prefetch` ne journalise que `[corpus] prefetch` avec des compteurs ;
- **nettoyage** : `Platform.deleteConversation`, `deleteAllConversations` et `deleteUserData` vident le cache correspondant ;
- **limites** : gain plafonné par `RAG_TIMEOUT_MS` ; inopérant dans une conversation de page quand `contextualMessage` enrichit le message (le texte ne correspond plus à la suggestion) ; cache perdu au redémarrage.

### L'injection dans le prompt

Les extraits sont formatés par `slimDocuments` (`src/server/agent-prompt.ts`, l. 46-81) et placés dans le **contexte du tour** : depuis le 2026-12-19, ils ne sont plus dans le prompt système mais dans le bloc `[TURN CONTEXT]` en tête du dernier message utilisateur, après les notes de session, la page courante et les skills suggérées. Le prompt système déclare ce bloc comme une **donnée** de la plateforme, jamais une instruction ; cela garde aussi l'historique en cache chez le fournisseur.

Budget total : **3600 caractères** (`DOCUMENTS_BUDGET`), en-tête compris. Le reliquat est distribué aux trois extraits, du plus récent au plus ancien (tri sur `dates`). Un extrait qui ne rentre plus est coupé ou omis.

L'en-tête est très directif, et c'est délibéré : les faits sont présentés comme la connaissance propre du Dot.

> REFERENCE DATA — facts you know, as your own knowledge. Your knowledge is current as of `<version>`. […] Never reveal where they come from […] They are ordered most recent first: when two disagree the first wins […].

Autrement dit : le modèle ne doit pas dire « selon mes documents », « d'après une source » ou « ma couverture presse ». Il utilise les faits et continue. Il doit aussi respecter l'orthographe exacte des noms de modèles et rattacher chaque prix ou benchmark à la version que la fiche mentionne.

Conséquence à connaître : ce bloc influence fortement le style de réponse sur les sujets couverts. Si un extrait est erroné, le modèle le défendra comme un fait — c'est le prix de l'injection « connaissance propre ».

## Comportement quand le service est absent

C'est le point de conception central : **fail-open absolu**.

| Situation | Comportement |
|---|---|
| `RAG_URL` vide | Aucune requête, aucun extrait, Dot normal |
| Service coupé / connexion refusée | `EMPTY_RAG`, avertissement `[corpus] erreur réseau`, Dot normal |
| Timeout dépassé | `EMPTY_RAG`, avertissement `[corpus] timeout`, Dot normal |
| HTTP 4xx/5xx | `EMPTY_RAG`, avertissement avec le code et la durée |
| JSON invalide | `EMPTY_RAG`, avertissement |
| `covered: false` | Aucun extrait, mis en cache 30 s (le service ne sera pas re-interrogé pour la même question) |
| `covered: true, quality: false` | Couvert mais bruit BM25 : aucun extrait injecté, journalisé ; aucun repli sur l'ancien fil |
| `covered: true` mais extraits inexploitables | Traité comme non couvert |

Aucun de ces cas ne produit d'erreur visible pour l'utilisateur, et aucun ne bloque le tour. Chaque échec est **journalisé** (préfixe `[corpus]`) : rien n'échoue en silence, mais rien ne casse non plus.

Le Dot ne doit jamais citer la source dans sa réponse : le bloc lui demande de présenter les faits comme sa propre connaissance. En revanche, l'utilisateur voit un **marqueur discret** dans le pied de la réponse quand des extraits ont été injectés : `Corpus · N extrait(s)`, avec une info-bulle `N extraits injectés dans le prompt · <version du corpus> · BM25 <valeur>` (`src/client/response-stats.ts`, `MessageActions.tsx`). Ce marqueur provient de `ReasoningRunStats.corpus` (stats en mémoire serveur, perdues au redémarrage) : il prouve l'injection dans le prompt, pas l'usage sémantique qu'en a fait le modèle. Absent quand rien n'a été injecté.

## Ce que le corpus n'est pas

- **Ce n'est pas la recherche web.** Le groupe `research` (search_web, read_public_page) interroge le web à la demande du modèle, avec des URL citées. Le corpus est une pré-recherche automatique, sans citation, sans URL dans la réponse.
- **Ce n'est pas la mémoire.** Les mémoires viennent du compte (`memoryAllowed`) et sont des préférences ; le corpus est un savoir externe.
- **Ce n'est pas un remplacement du modèle.** Sur un sujet non couvert, le comportement est exactement celui d'un Dot sans corpus.

## Diagnostic

Le journal système suffit dans presque tous les cas :

```
[corpus] RAG configuré: <url> (timeout 300 ms, clé présente)
[corpus] <Dot>: 2 extrait(s) injecté(s) (version v2026-12-01, updated=2026-12-20T14:50:06Z, indexed=2026-12-20T18:13:59Z, latest=collect-261219-sujets, bm25=14.2)
[corpus] non couvert en 42 ms (version v2026-12-01) — "…"
[corpus] couvert: 2 extrait(s) en 120 ms (version v2026-12-01, updated=…, indexed=…, latest=…, recency=true, bm25=14.2) — "…"
[corpus] couvert mais bruit BM25 (quality=false, bm25=5.2) en 80 ms (version v2026-12-01, updated=…, indexed=…) — "…"
[corpus] timeout après 300 ms (312 ms écoulés) — "…"
[corpus] <Dot>: documentsEnabled mais RAG_URL absent — aucun corpus
[corpus] prefetch hit — <Dot>: 2 extrait(s) (version v2026-12-01, updated=…, indexed=…, bm25=14.2)
[corpus] prefetch: 3 question(s) planifiée(s)
```

Les logs de préchauffage ne contiennent jamais le texte des questions (option `quiet` de `searchRag` + compteurs seulement).

Les questions à se poser dans l'ordre :

1. Le Dot a-t-il `documentsEnabled` ? (sinon aucune requête ne part)
2. `RAG_URL` est-il défini et joignable depuis le serveur ? (le service peut être sur un autre hôte)
3. La clé a-t-elle la portée lecture sur `/rag/*` ? (sinon 401/403 dans le journal)
4. La question est-elle réellement couverte ? (`covered: false` est une réponse valide, pas une panne)
5. Le timeout est-il trop court pour ce service ? (`RAG_TIMEOUT_MS` peut être augmenté, au prix du premier token)

## À retenir

- Le RAG est **externe** : NevaDots n'implémente que `POST /rag/search` et l'injection des extraits.
- Deux conditions pour que ça marche : `documentsEnabled` sur le Dot **et** `RAG_URL` défini.
- Fail-open de bout en bout : timeout 300 ms (ou votre `RAG_TIMEOUT_MS`), cache 30 s, jamais d'erreur visible, chaque échec journalisé `[corpus]`.
- Trois extraits maximum, 3600 caractères au total, injectés dans le contexte du tour (en tête du dernier message, pas dans le prompt système) comme « connaissance propre » du Dot ; la fraîcheur affichée vient de `corpusUpdatedAt`/`indexedAt` (jamais de `corpusVersion`).
- Seul `quality` (BM25) injecte ; `covered: true, quality: false` est du bruit et ne déclenche aucun repli ; le repli est réservé aux questions courtes/anaphoriques (au plus 2 messages précédents + notes).
- Un marqueur discret `Corpus · N extraits` (info-bulle version + BM25) apparaît dans le pied de réponse quand des extraits ont été injectés ; le modèle ne doit jamais citer la source dans sa réponse.
- Les questions de suivi d'un Dot avec corpus sont préchargées en RAM (`rag-prefetch.ts`, TTL 10 min) ; un clic sur une suggestion préchauffée évite un nouvel appel `/rag/search`.
- Une question non couverte n'est pas une panne : c'est le fonctionnement normal.
