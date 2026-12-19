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
  "corpusVersion": "2026-11-01",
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

- `covered` — booléen. `false` signifie « question hors corpus » : rien n'est injecté, et le résultat est mis en cache comme non couvert.
- `corpusVersion` — version/date d'indexation, transmise au modèle comme date de connaissance. `unknown` si absente.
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

Au démarrage, une ligne de journal indique si le corpus est configuré, le timeout, et si une clé est présente — **jamais la clé elle-même** (`src/server/index.ts`, l. 143-146). La clé n'apparaît dans aucun log, y compris en cas d'erreur.

Un `RAG_URL` vide n'est pas une erreur : la pré-recherche est simplement ignorée, avec un message `[corpus] non configuré`.

## Le flag par Dot

`documentsEnabled` sur le Dot, **désactivé par défaut**. Il s'active dans Réglages → Dot → Automatisation → « Utiliser le corpus documentaire ».

Le flag seul ne suffit pas : sans `RAG_URL`, le serveur journalise `documentsEnabled mais RAG_URL absent — aucun corpus` et le Dot répond normalement. Les deux conditions sont nécessaires.

## Ce qui est envoyé, ce qui revient

### Deux requêtes au maximum

La pré-recherche se fait une fois par tour, avant le premier appel au modèle (`src/server/dot-agent.ts`, l. 1382-1448).

1. **Question courante d'abord** — le texte du tour en cours.
2. **Repli** — si la question courante n'est pas couverte, et que le contexte assemblé (ancre + trois derniers messages) diffère, une seconde requête part avec ce contexte. Utile quand le sujet dérive et que le classement BM25 du service s'accroche à l'ancien thème.

Au premier message, les deux requêtes sont identiques : une seule part.

Un tour sans texte (message vide, pièce jointe seule) ne déclenche aucune pré-recherche.

### Cache et budget temps

- **Cache** : 30 secondes, 100 entrées, clé = question normalisée (minuscules, 200 premiers caractères). Évite de marteler le service quand on reformule la même question.
- **Timeout** : 300 ms par défaut. C'est court volontairement : la pré-recherche ne doit pas retarder visiblement le premier token.
- **Annulation** : si le tour est déjà annulé, aucune requête ne part ; si l'utilisateur arrête pendant la recherche, l'appel est abandonné.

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
| Timeout 300 ms dépassé | `EMPTY_RAG`, avertissement `[corpus] timeout`, Dot normal |
| HTTP 4xx/5xx | `EMPTY_RAG`, avertissement avec le code et la durée |
| JSON invalide | `EMPTY_RAG`, avertissement |
| `covered: false` | Aucun extrait, mis en cache 30 s (le service ne sera pas re-interrogé pour la même question) |
| `covered: true` mais extraits inexploitables | Traité comme non couvert |

Aucun de ces cas ne produit d'erreur visible pour l'utilisateur, et aucun ne bloque le tour. Chaque échec est **journalisé** (préfixe `[corpus]`) : rien n'échoue en silence, mais rien ne casse non plus.

Le Dot ne sait pas qu'il a interrogé un corpus, et l'utilisateur ne voit pas d'indicateur « recherche documentaire ». C'est un comportement silencieux par construction.

## Ce que le corpus n'est pas

- **Ce n'est pas la recherche web.** Le groupe `research` (search_web, read_public_page) interroge le web à la demande du modèle, avec des URL citées. Le corpus est une pré-recherche automatique, sans citation, sans URL dans la réponse.
- **Ce n'est pas la mémoire.** Les mémoires viennent du compte (`memoryAllowed`) et sont des préférences ; le corpus est un savoir externe.
- **Ce n'est pas un remplacement du modèle.** Sur un sujet non couvert, le comportement est exactement celui d'un Dot sans corpus.

## Diagnostic

Le journal système suffit dans presque tous les cas :

```
[corpus] RAG configuré: <url> (timeout 300 ms, clé présente)
[corpus] <Dot>: 2 extrait(s) injecté(s) (version 2026-11-01)
[corpus] non couvert en 42 ms (version 2026-11-01) — "…"
[corpus] timeout après 300 ms (312 ms écoulés) — "…"
[corpus] <Dot>: documentsEnabled mais RAG_URL absent — aucun corpus
```

Les questions à se poser dans l'ordre :

1. Le Dot a-t-il `documentsEnabled` ? (sinon aucune requête ne part)
2. `RAG_URL` est-il défini et joignable depuis le serveur ? (le service peut être sur un autre hôte)
3. La clé a-t-elle la portée lecture sur `/rag/*` ? (sinon 401/403 dans le journal)
4. La question est-elle réellement couverte ? (`covered: false` est une réponse valide, pas une panne)
5. Le timeout est-il trop court pour ce service ? (`RAG_TIMEOUT_MS` peut être augmenté, au prix du premier token)

## À retenir

- Le RAG est **externe** : NevaDots n'implémente que `POST /rag/search` et l'injection des extraits.
- Deux conditions pour que ça marche : `documentsEnabled` sur le Dot **et** `RAG_URL` défini.
- Fail-open de bout en bout : timeout 300 ms, cache 30 s, jamais d'erreur visible, chaque échec journalisé `[corpus]`.
- Trois extraits maximum, 3600 caractères au total, injectés dans le contexte du tour (en tête du dernier message, pas dans le prompt système) comme « connaissance propre » du Dot.
- Le modèle ne doit jamais citer la source : la réponse doit lire comme un savoir, pas comme une synthèse documentaire.
- Une question non couverte n'est pas une panne : c'est le fonctionnement normal.
