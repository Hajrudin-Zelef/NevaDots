# Dots et Espaces

Un **Dot** est un spécialiste : ses instructions, ses permissions, son modèle, son avatar et son réglage de contexte. Un **Espace** est une bibliothèque de pages Markdown où le Dot écrit. Un Dot appartient à un compte, pas à un Espace : l'Espace est sa destination par défaut, pas son propriétaire.

Tout passe par `/api/...` avec le jeton du compte (`src/server/workspace-routes.ts`). L'interface correspondante est le volet Réglages → « Dots & Espaces » (`src/client/WorkspaceDialog.tsx`).

## Anatomie d'un Dot

Le type est dans `src/shared/types.ts` (`interface Dot`, l. 183-248) et le schéma d'écriture dans `src/server/workspace-routes.ts` (`dotSchema`, l. 20-34).

| Champ                                         | Rôle                                                                                                                                          | Contrainte vérifiée                                                                     |
| --------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| `name`                                        | Nom affiché, sert aussi de nom dans le prompt système                                                                                         | 1-40 caractères                                                                         |
| `instructions`                                | Rôle / persona du Dot                                                                                                                         | 3-2000 caractères                                                                       |
| `researchAllowed`                             | Autorise la recherche sur pages publiques                                                                                                     | booléen obligatoire                                                                     |
| `memoryAllowed`                               | Autorise ce Dot à utiliser/apprendre la mémoire du compte (en plus des réglages du compte)                                                    | booléen obligatoire                                                                     |
| `projectMemoryAllowed`                        | Autorise ce Dot à utiliser/apprendre la mémoire de son Espace explicitement actif ou de son propre scope Dot (permission distincte du compte) | booléen, défaut `true`                                                                  |
| `spaceId`                                     | Espace de destination par défaut des pages enregistrées                                                                                       | doit figurer dans `spaceIds`                                                            |
| `spaceIds`                                    | Espaces que le Dot peut lire et modifier                                                                                                      | 1 à 100                                                                                 |
| `toolsEnabled`                                | Interrupteur « outils de coding » (voir plus bas)                                                                                             | absent = actif                                                                          |
| `skillsEnabled`                               | Bibliothèque de skills locale                                                                                                                 | désactivé par défaut                                                                    |
| `documentsEnabled`                            | Corpus documentaire (RAG)                                                                                                                     | désactivé par défaut                                                                    |
| `provider` / `model`                          | Modèle propre au Dot                                                                                                                          | `null` = défaut du serveur                                                              |
| `reasoningEffort`                             | Niveau de réflexion                                                                                                                           | `none/low/medium/high/max/auto/null`                                                    |
| `contextBudget`                               | Fenêtre de contexte visée                                                                                                                     | `32768/65536/131072/null`                                                               |
| `compactionStrategy`                          | Stratégie de compaction                                                                                                                       | `native` (défaut) ou `magic-compact`                                                    |
| `auxModel`                                    | Modèle des appels annexes                                                                                                                     | `null` = réglage du serveur (défaut), `'off'` ou `{ provider, model, reasoningEffort }` |
| `avatar`                                      | Avatar animé                                                                                                                                  | un des `AVATAR_IDS` ou `null`                                                           |
| `skillDeliveryEnabled`, `learningContainerId` | Livraison de skills / conteneur d'apprentissage                                                                                               | validés ensemble                                                                        |

Les instructions ne sont pas un simple champ décoratif : elles sont insérées telles quelles en tête du prompt système, dans `You are <nom>, a specialist Dot in NevaDots. Role instructions: <instructions>` (`src/server/agent-prompt.ts`, l. 231). Le reste du prompt (persona mentor, flux plan → exécution → auto-audit, consignes de style et de langue) est commun à tous les Dots et n'est pas modifiable par le Dot.

## Créer et modifier un Dot

```
POST /api/dots      → création (201)
PUT  /api/dots/:id  → mise à jour complète
```

La création exige `spaceId` en plus du schéma. En cas d'échec, le serveur répond `Provide a name, role instructions, and explicit tool permissions.` (400) — c'est-à-dire : nom, instructions et les deux booléens de permission.

Le schéma est `.strict()` : un champ inconnu fait échouer la requête. Si vous ajoutez un champ côté client, ajoutez-le d'abord dans `dotSchema`.

**Il n'existe pas de route de suppression de Dot.** Le code ne déclare que création, mise à jour, duplication et réglages unitaires (`workspace-routes.ts`). Un Dot se désactive ou se renomme, il ne se supprime pas depuis l'API.

### Dupliquer

```
POST /api/dots/:id/duplicate → 201
```

`duplicateDot` (`src/server/workspace.ts`, l. 752-779) copie instructions, permissions, espaces, modèle, avatar, `skillsEnabled`, `documentsEnabled`, puis rejoue `contextBudget`, `compactionStrategy`, `auxModel` et `toolsEnabled: false` si le Dot d'origine l'avait désactivé. Le nom devient `<nom> (copie)` tronqué à 40 caractères. C'est la façon la plus sûre de décliner un spécialiste sans repartir de zéro.

### Réglages unitaires

Chaque réglage a sa route dédiée, ce qui évite de renvoyer tout le Dot pour un simple changement :

```
PUT /api/dots/:id/model              { provider, model }
PUT /api/dots/:id/reasoning          { effort }
PUT /api/dots/:id/context-budget     { budget }
PUT /api/dots/:id/compaction-strategy{ strategy }
PUT /api/dots/:id/aux-model          { auxModel }
PUT /api/dots/:id/avatar             { avatar }
PUT /api/dots/:id/research           { allowed }
PUT /api/dots/:id/tools              { allowed }
```

`PUT /model` valide le couple contre le registre de providers : un provider inconnu renvoie `Unknown provider.`, un modèle hors liste `Unknown model.`. Vider `model` remet aussi le provider à `null` (retour au défaut) — l'inverse n'est pas vrai.

## Choisir provider et modèle

Le Dot peut porter son propre couple `provider::model`. Tant qu'il est `null`, il hérite du défaut global. Le sélecteur du composer écrit sur cette route (`src/client/useDotModelControls.ts` pour la logique partagée accueil/session).

Le catalogue affiché vient de `GET /api/models`, qui expose providers configurés et modèle par défaut. Un provider sans clé apparaît comme « clé absente » : le Dot ne peut pas l'utiliser avant configuration.

## Niveau de raisonnement

Six valeurs, et un seul champ transmis au modèle : `reasoning_effort` (`src/server/dot-agent.ts`, l. 1635-1638).

| Libellé (liste du composer / infobulle) | Valeur          | Effet                               |
| --------------------------------------- | --------------- | ----------------------------------- |
| Auto / standard                         | `null` / `auto` | heuristique locale, voir ci-dessous |
| Aucune / désactivée                     | `none`          | pas de réflexion facturée           |
| Basse                                   | `low`           | réflexion courte                    |
| Moyenne                                 | `medium`        | réflexion standard                  |
| Haute                                   | `high`          | réflexion étendue                   |
| Max                                     | `max`           | réflexion maximale                  |

Depuis le 2026-12-19, le composer n'a plus qu'un contrôle de réflexion (icône + liste Auto, Aucune, Basse, Moyenne, Haute, Max). Les libellés de l'infobulle et du rail viennent de `reasoningEffortLabel` (`src/client/useDotModelControls.ts`, l. 36-53).

**Standard n'est pas « aucun réglage »** : quand `reasoningEffort` vaut `null` ou `auto`, le serveur applique `pickAutoReasoningEffort` (`src/server/reasoning-effort.ts`) sur le texte du tour — salutation → `none`, question courte → `low`, code, message de plus de 1500 caractères, tâche lourde (refactor, architecture, audit, migration…) ou demande explicite (« réfléchis bien », « en profondeur ») → `high`, mot-clé de diagnostic courant (erreur, bug, SQL, plan d'action…) → `high` à partir de 300 caractères et `medium` en dessous, très long chantier code/architecture → `max`, sinon `medium`. Aucun appel modèle supplémentaire n'est fait pour décider.

Les niveaux **natifs** du modèle sont affichés séparément : `GET /api/reasoning-levels?provider=&model=` interroge le catalogue public d'OpenRouter et renvoie `known` (liste de niveaux), `pending` (provider sans source fiable, rien n'est inventé) ou `unknown` (échec réseau → tout reste affiché). Un niveau non natif est grisé dans le sélecteur et n'est jamais envoyé (`src/server/reasoning-levels.ts`). Seul `openrouter` a une source live : les autres providers restent en `pending`.

## Budget de contexte et compaction

Deux réglages distincts, souvent confondus.

**Budget** (`contextBudget`) : `32768`, `65536`, `131072` ou `null`. `null` signifie « Max » — comportement agentique, fenêtre de 256K, ou la valeur de `OPENAI_CONTEXT_WINDOW` si elle est définie (elle borne aussi les budgets explicites, `compactionWindow`). L'interface affiche 32K / 64K / 128K / Max (`src/client/ComposerMenu.tsx`, l. 101-124) ; la valeur stockée pour « 128K » est `131072`. Les anciennes valeurs `8192`/`16384` sont migrées vers `32768` au démarrage (`src/server/workspace.ts`, l. 115-117).

**Compaction** (`compactionStrategy`) : `native` par défaut, ou `magic-compact`. Les deux partagent les mêmes budgets calculés dans `src/server/context-compaction.ts` :

- déclenchement à 50 % de l'espace utilisable (`TRIGGER_FRAC = 0.5`) ;
- conservation de la queue récente à 20 % (`KEEP_TAIL_FRAC = 0.2`) ;
- plancher de 2000 jetons pour ne pas compacter un petit transcript (`MIN_COMPACT_TRIGGER_TOKENS`).

D'où les indications du menu (« compaction ~13K » pour 32K) : c'est le seuil, pas le budget total. L'estimation est volontairement prudente — elle sert à compacter plus tôt, pas à garantir que l'appel tient exactement dans la fenêtre.

Depuis le 2026-12-19, la compaction est **sans perte de lecture** et **réutilisée** : tout le milieu est résumé par morceaux de 64 000 caractères (rien n'est sauté), un résumé déjà fait pour le même début de conversation est rendu à l'identique sans nouvel appel, puis seulement prolongé ; en `magic-compact`, chaque tour assistant n'est résumé qu'une fois. Les résumés vides ou tronqués (`finish_reason=length`) sont rejetés sans être appliqués ni mémorisés (l'usage API reste compté) ; un modèle annexe sans réflexion évite ce cas. Les résumés passent par le modèle des appels annexes (section suivante) et leur coût est compté dans l'usage.

Le budget et la stratégie se règlent aussi depuis le menu « + » du composer, sous « Contexte » et « Compaction » : le réglage est bien persistant par Dot, pas une préférence de session.

## Appels annexes

Les résumés des notes de session, de la compaction (native et magic), les questions de suivi et l'extraction automatique de mémoire (compte et projet) passent par le « modèle des appels annexes » (`src/server/aux-model.ts`). Les trois réglages du compte (mémoire activée, extraction automatique, injection dans les conversations) se gèrent dans le volet **Mémoire** ; `MEMORY_EXTRACTION_ENABLED` reste un interrupteur administrateur du serveur. Réglage par Dot, onglet **Automatisation** → « Appels annexes » :

- **Réglage du serveur** (défaut, `auxModel = null`) : suit `AGENT_AUX_*` ; sans ces variables, modèle de la conversation, comme avant.
- **Désactivé pour ce Dot** (`'off'`) : modèle de la conversation, même si l'env définit un modèle annexe.
- **Modèle dédié** : fournisseur (seuls ceux avec une clé), modèle de sa liste, réflexion (`none/minimal/low/medium/high`, ou non envoyée).

Le réglage du serveur affiché dans l'onglet vient de `GET /api/aux-model` (identifiants seulement, aucune clé). Le choix du Dot gagne sur l'env. `PUT /api/dots/:id/aux-model` refuse un fournisseur inconnu ou sans clé, un modèle hors de sa liste, et (403) un fournisseur ou modèle non autorisé pour le compte. Si les limites du compte changent après coup, le tour retombe sur le modèle de la conversation. Comme les autres réglages du Dot, seul son propriétaire le modifie ; `GET /api/aux-model` montre le réglage serveur (ids seulement). Un refus du modèle dédié relance l'appel une fois sur le modèle de la conversation.

Activer un modèle dédié envoie au fournisseur choisi des extraits des conversations, sorties d'outils, questions de suivi et faits extraits pour la mémoire compris : à éviter sur un Dot qui manipule des secrets ou des données clients. L'interrupteur global `FOLLOWUPS_ENABLED` (défaut activé) coupe séparément la génération des questions de suivi, et `MEMORY_EXTRACTION_ENABLED` (défaut activé) coupe l'extraction automatique de mémoire, sans toucher aux notes ni à la compaction. Chaque fait mémorisé (saisie manuelle, déclaration « retiens que… » ou extraction de tour) est conservé avec sa provenance (type, date, fil, message) ; un doublon normalisé est mis à jour, jamais dupliqué, et un secret est refusé. Pour la mémoire de projet, l'extraction suit des conditions propres (scope activé + extraction automatique + `projectMemoryAllowed`) et n'écrit que dans `project_memories` ; un même tour peut produire une extraction compte et une extraction projet, avec des logs distincts.

## Les drapeaux par Dot

Six interrupteurs changent réellement ce que le modèle voit :

- **Recherche web** (`researchAllowed`) — autorise l'outil de recherche et la lecture de pages publiques. Le réglage global des Réglages reste prioritaire : si la recherche est coupée au niveau du compte, le flag du Dot ne la rouvre pas.
- **Mémoires** (`memoryAllowed`) — autorise ce Dot à utiliser et apprendre la mémoire du compte, dans les limites des trois réglages du compte (maître, extraction, injection). Changer ce flag arrête le travail en cours (l'UI le signale).
- **Mémoire de projet** (`projectMemoryAllowed`, défaut `true`) — autorise ce Dot à utiliser et apprendre la mémoire de l'Espace explicitement actif (page liée) ou sa propre mémoire de Dot. Distincte de la mémoire du compte ; chaque scope projet reste désactivé par défaut. Changer ce flag arrête le travail en cours.
- **Skills** (`skillsEnabled`, désactivé par défaut) — ajoute `search_skills` / `load_skill` / `read_skill_file`. La politique admin (kill switch + allowlist) s'applique en plus, en fail-closed.
- **Documents** (`documentsEnabled`, désactivé par défaut) — active la pré-recherche sur le corpus documentaire. Sans service configuré, le Dot répond simplement avec sa connaissance propre.
- **Outils de coding** (`toolsEnabled`, actif par défaut) — voir ci-dessous.

### L'interrupteur « outils de coding »

C'est la séparation chat général / coding, tenue par la clé `Wrench` du composer. Elle n'a pas d'équivalent dans la boîte de dialogue du Dot : elle se règle au moment de l'usage, et la valeur est persistée sur le Dot.

- **ON** : outils exposés au modèle, groupes paresseux chargeables, prompt avec la section `TOOLS`.
- **OFF** : aucun outil dans le schéma, `toolsAvailable: false` dans le prompt, pas de `load_tools`, pas de groupes. Le prompt est plus léger et le modèle répond uniquement depuis le contexte.

Les Dots historiques sans champ `toolsEnabled` sont considérés comme ON (`dot.toolsEnabled !== false` dans `src/server/dot-agent.ts`, l. 1369). C'est un choix fail-open assumé pour ne pas casser les Dots existants.

## Avatars

`AVATAR_IDS` (`src/shared/avatars.ts`, l. 19-26) contient `sam`, `aline`, `leo`, `mint`, `orange`, `purple`. `PUT /api/dots/:id/avatar` accepte un de ces identifiants ou `null` (avatar dérivé de l'identité du Dot).

Dans la boîte de dialogue, cliquer sur un avatar le choisit, recliquer dessus revient au défaut. Certains avatars sont marqués protégés (`isProtectedAvatar`) : le clic droit et le glisser sont neutralisés pour eux.

### Animations Raven 2026

Les avatars animés (`leo` bleu, `sam` vert, `aline` rose) utilisent les clips MP4 Raven 2026 servis tels quels (480×480, 24 fps, 5 s, lecture automatique en boucle, sans son) et l'image fixe `avatar.webp` comme poster/portrait :

| Clip                        | Quand il s'affiche                                                   |
| --------------------------- | -------------------------------------------------------------------- |
| `avatar.webp`               | Image fixe : portrait, sélecteur, attente                            |
| `idle.mp4`                  | Le Dot ne fait rien, il attend                                       |
| `waking.mp4`                | Il se réveille / démarre (démarrage de l'app)                        |
| `connecting.mp4`            | Il se connecte au modèle au début d'un tour                          |
| `working.mp4`               | Il travaille sur la demande (réflexion, réponse, outils)             |
| `making_something.mp4`      | Il crée quelque chose : fichier, image, archive, page, PDF           |
| `waiting_for_subagents.mp4` | Il attend un travail lancé en arrière-plan (réservé : volet à venir) |
| `milestone_level_up.mp4`    | Une tâche est réussie / terminée, petite célébration                 |

Le clip `waiting_for_subagents.mp4` est déjà fourni et prévu, mais il n'est pas encore déclenché : le travail en arrière-plan/sous-agents sera développé plus tard. Un appel vocal actif reste sur `idle.mp4` (pas de clip `listening`).

## Les Espaces

Un Espace porte un nom (60 caractères max) et une description (500 max). `GET /api/workspace` renvoie `pageCount` par Espace, ce qui alimente la liste des Réglages.

```
POST   /api/spaces                      → création
PUT    /api/spaces/:id                  → nom + description
GET    /api/spaces/:spaceId/pages       → liste
POST   /api/spaces/:spaceId/pages       → création (titre ≤160, Markdown ≤100 000)
PATCH  /api/spaces/:spaceId/pages/:id   → mise à jour avec révision attendue
DELETE /api/spaces/:spaceId/pages/:id   → suppression
```

Les pages sont du Markdown, éditées avec une révision attendue (`expectedRevision`) : une écriture concurrente échoue au lieu d'écraser silencieusement.

### Un Espace est une destination, pas un cloisonnement

Le Dot lit et écrit les Espaces listés dans `spaceIds`, et enregistre par défaut dans `spaceId`. La validation impose que la destination par défaut figure dans la liste autorisée (`validateSpaceAccess`). Le prompt système rappelle cette destination à chaque tour : `Default destination: <spaceId>; specify spaceId outside current page/destination.`

Conséquence pratique : donner accès à un Espace, c'est donner accès en lecture **et** en écriture. Il n'y a pas de mode lecture seule par Espace.

### Écriture de page : deux chemins

Un Dot peut écrire une page de deux façons.

**Directement**, avec `create_space_page` / `edit_space_page`. L'outil de création le dit sans détour : « Create a Markdown page in this Space when the user requests a document. » L'édition exige la `expectedRevision` courante, relue au préalable, et un conflit impose de relire la nouvelle version.

**Avec validation humaine**, via `review_space_page` : le Dot soumet un brouillon Markdown (titre ≤160, contenu ≤20 000, Espace), l'utilisateur approuve ou refuse, et le résultat approuvé contient l'URL de la page enregistrée (`src/shared/page-review.ts`). C'est ce chemin qui affiche « En attente d'approbation » sous la réponse.

Le prompt rappelle la conséquence pratique : `After approval, link saved pages with Markdown, not raw URLs` — un lien Markdown vers la page, jamais une URL brute.

Une page peut aussi ouvrir sa propre conversation : `POST /api/spaces/:spaceId/pages/:id/conversation` avec un `dotId` crée la discussion attachée à cette page.

## Dans l'interface

Réglages → « Dots & Espaces » liste chaque Dot avec son modèle effectif, son budget (`32K` / `64K` / `128K` / `Max`), sa compaction, son nombre de conversations et son coût estimé sur 7 jours avec le pourcentage de cache. Deux boutons par ligne : **Modifier** et **Dupliquer**.

La boîte de dialogue d'un Dot a trois onglets :

- **Général** — nom, instructions, avatar ;
- **Accès & mémoire** — Espaces autorisés, destination par défaut, recherche publique, mémoires du compte, mémoire de projet ;
- **Automatisation** — skills locaux, corpus documentaire, appels annexes, connexions MCP du Dot.

Les libellés de cette boîte ont été traduits en français le 2026-12-19 (« Accès aux espaces », « Recherche sur pages publiques », « Utiliser la mémoire »…). Il reste au moins l'étiquette « Role instructions » au-dessus du champ d'instructions, et « What belongs here? » pour un Espace : c'est un état de fait du code, pas une consigne.

## À retenir

- Un Dot = instructions (≤2000 car.) + permissions explicites + modèle + réglage de contexte ; le persona commun n'est pas modifiable.
- Auto (standard) n'envoie pas « rien » : une heuristique locale choisit `none/low/medium/high/max` selon le texte du tour.
- Budget (32K/64K/128K/Max) et compaction (native / magic-compact) sont deux réglages distincts, tous deux persistés par Dot ; `OPENAI_CONTEXT_WINDOW` borne la fenêtre de tous les Dots.
- « Appels annexes » (Automatisation) choisit le modèle des résumés, des questions de suivi et de l'extraction de mémoire (compte et projet) : réglage du serveur, désactivé ou modèle dédié ; le Dot passe devant l'env ; `FOLLOWUPS_ENABLED=0` coupe globalement les questions de suivi et `MEMORY_EXTRACTION_ENABLED=0` l'extraction de mémoire.
- `toolsEnabled` (le Wrench) est le seul interrupteur qui retire réellement les outils du schéma ; absent = actif.
- Un Espace donne lecture **et** écriture ; la destination par défaut doit faire partie des Espaces autorisés.
- La mémoire de projet (Espace ou Dot) est stockée séparément de la mémoire du compte, désactivée par défaut par scope ; hors Espace explicitement actif, aucune mémoire d'Espace n'est injectée ni extraite.
- Il n'y a pas de suppression de Dot dans l'API : duplication, renommage et désactivation seulement.
