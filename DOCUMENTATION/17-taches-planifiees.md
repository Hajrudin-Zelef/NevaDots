# Tâches de fond

Une tâche planifiée est un prompt exécuté sans navigateur ouvert : le DotAgent tourne en arrière-plan, dans une conversation existante, et le résultat s'ajoute au fil. C'est le même agent que dans le chat — mêmes outils, mêmes permissions, même prompt — simplement déclenché par une horloge au lieu d'un clic.

## Créer une tâche

```
POST /api/tasks
```

Corps (`src/server/app.ts`, l. 873-922) :

| Champ             | Contrainte                             |
| ----------------- | -------------------------------------- |
| `prompt`          | 3 à 4000 caractères                    |
| `intervalSeconds` | 60 à 31 536 000 (un an), ou `null`     |
| `runAt`           | timestamp ms pour une exécution unique |
| `threadId`        | **obligatoire** avec le runtime local  |

Deux points qui surprennent souvent :

1. **`threadId` est obligatoire.** Une tâche tourne dans une conversation, elle n'en crée pas. Sans conversation, la requête répond `Select a conversation for this scheduled task.` — l'interface ajoute donc la tâche depuis un fil ouvert.
2. **La recherche doit être active.** Si `researchAllowed` est faux dans les Réglages du compte, la création répond 403 (`Research is disabled in Settings.`). La même règle s'applique au bouton « exécuter maintenant ».

Une tâche sans `intervalSeconds` ni `runAt` part immédiatement (mise en file).

### Récurrence : intervalle ou cron

```
PUT /api/tasks/:id/schedule
{ "intervalSeconds": 3600 }
{ "cron": "0 9 * * 1-5", "timezone": "Europe/Paris" }
```

Les deux modes sont **exclusifs** : poser l'un efface l'autre (`src/server/store.ts`, l. 557-577). Une requête qui envoie les deux est refusée.

Le cron est à **5 champs** et validé deux fois (`src/server/cron.ts`) :

- syntaxe : `*`, `*/n`, `v/n`, `a-b`, `a-b/n`, listes `a,b,…`, valeurs numériques, noms courts de mois (jan..dec) et de jours (sun..sat, 7 = dimanche) ;
- **existence d'une prochaine échéance** : un cron syntaxiquement valide mais impossible (`30 2 30 2 *`, 30 février) est refusé avec `Cron sans prochaine échéance`. Sans cette sonde, la tâche serait morte sans que personne ne le voie.

`timezone` est un fuseau IANA ; à défaut, celui du serveur. Limite assumée et documentée : une heure murale inexistante (saut DST de printemps) est approchée au plus proche au lieu d'être sautée.

### Actions

```
POST /api/tasks/:id/actions  { "action": "run" | "pause" | "cancel" | "resume" }
```

- `run` — remet en file pour une exécution immédiate ;
- `pause` — suspend sans perdre la configuration ;
- `cancel` — arrête la tâche ;
- `resume` — repart au **prochain créneau**, sans exécution immédiate. Sur une tâche récurrente, `failCount` est remis à zéro.

`resume` refuse d'agir sur un run en cours : invalider un bail actif créerait une course avec le contrôle de propriété du runner.

## Exécution headless

Le runner tourne dans le processus serveur (`src/server/runner.ts`) :

- tick toutes les **1000 ms** ;
- **plusieurs runs en parallèle** depuis le 2026-12-19 : chaque tick réclame des tâches tant qu'il reste des places, jusqu'à `SCHEDULER_CONCURRENCY` (défaut **2**). Une tâche longue ne bloque plus les autres ; les ticks suivants comblent les places libérées sans attendre la fin des runs longs ;
- bail (`lease`) de **180 secondes**, **renouvelé chaque minute** par le run actif (`renewLease`) : sans ce renouvellement, un run de plus de 3 min aurait pu être réclamé une seconde fois en parallèle ;
- contrôle de propriété toutes les **100 ms** : si le bail est révoqué (réglages changés, tâche annulée), le run est interrompu ;
- plafond mural de **10 minutes** par run (`RESEARCH_TIMEOUT_MS`, défaut), avec un message explicite en cas de dépassement.

L'exécution réutilise `Platform.turn(threadId, prompt, signal, { opendotsSource: 'scheduled_task' })` (`src/server/index.ts`, l. 174-187) : c'est le **même DotAgent**, construit avec le compte propriétaire de la tâche. Les messages produits portent le préfixe `opendots:scheduled_task:`, ce qui permet de les reconnaître dans le fil.

Avant d'écrire dans la conversation, le tour **attend qu'elle soit libre** : si une autre tâche y tourne, ou si vous êtes en train d'y discuter, il patiente (contrôle chaque seconde) au lieu d'échouer sur « Thread already running » (`waitForIdleThread`, `src/server/headless.ts`). Cette attente compte dans le plafond de 10 minutes du run.

Conséquences directes :

- les outils disponibles sont ceux du Dot, avec ses permissions ;
- une écriture sur un compte externe ou un outil MCP qui modifie quelque chose ne peut pas être approuvée sans navigateur : l'outil répond qu'il faut continuer dans l'application web ;
- les mémoires du compte sont injectées si `memoryAllowed` et `memoryInjectionEnabled` ; la mémoire de projet (Espace/Dot) n'est pas chargée par les tâches planifiées (pas de conversation/page active liée) ;
- un compte en pause ne fait pas tourner ses tâches ;
- une tâche dont le propriétaire a coupé la recherche n'est pas réclamée du tout.

Cette dernière règle mérite d'être connue : `claim()` **saute silencieusement** les tâches des comptes en pause ou sans recherche (`src/server/store.ts`, l. 613-618). La tâche reste due, mais rien ne s'exécute et rien ne le signale dans son historique. C'est la première chose à vérifier quand « une tâche ne part pas ».

## Reprise après redémarrage

Le bail est la clé.

- Au démarrage, les tâches restées `running` avec un bail expiré sont invalidées avec `lastStatus: 'interrupted'` et le message `Worker lease expired. Review completed effects before retrying.`
- Un run interrompu **n'est jamais rejoué automatiquement**. C'est délibéré : un run a pu produire des effets (fichier écrit, page créée) avant de mourir, et le rejouer aveuglément dupliquerait ces effets.
- Une tâche récurrente interrompue conserve sa prochaine échéance : elle repart au créneau suivant.
- Une tâche due pendant l'arrêt du serveur est réclamée au redémarrage. Si elle a plus de **10 minutes** de retard, elle s'exécute quand même mais son `lastStatus` vaut `late`, avec un événement `Run started late (scheduled for …)`.

En résumé : rien n'est perdu, mais rien n'est rejoué. C'est à l'utilisateur de relancer après un `interrupted`.

## Échec, backoff et récurrence

Sur échec (`fail()` dans `src/server/store.ts`, l. 701-745) :

- **tâche récurrente** — la récurrence **survit** à l'échec. `failCount` augmente, et dès le 2e échec consécutif un backoff exponentiel s'applique : `2^n` minutes, plafonné à **24 heures**. La prochaine échéance est `max(échéance naturelle, maintenant + backoff)`. `lastError` est conservé, `lastStatus` vaut `failed`. Un succès remet `failCount` à 0 et `lastStatus` à `ok`.
- **tâche unique** — statut `failed`, pas de reprise automatique. Il faut relancer explicitement.

Le backoff évite de marteler un provider en panne toutes les minutes. Contrepartie : après plusieurs échecs, la tâche peut sembler « arrêtée » alors qu'elle attend simplement son prochain créneau, parfois à 24 h.

## Lire l'état

```
GET /api/tasks/:id  → { task, events, runs }
```

`task` porte les champs de diagnostic (`src/shared/types.ts`, `interface Task`) :

| Champ                                   | Sens                                                                             |
| --------------------------------------- | -------------------------------------------------------------------------------- |
| `status`                                | `queued`, `running`, `paused`, `completed`, `failed`, `interrupted`, `cancelled` |
| `nextRunAt`                             | prochaine échéance (ms), `null` si aucune                                        |
| `lastStatus`                            | sort du **dernier** run : `ok`, `failed`, `late`, `interrupted`, `skipped_busy`  |
| `lastError`                             | dernière erreur, conservée même quand la récurrence continue                     |
| `failCount`                             | échecs consécutifs (pilote le backoff)                                           |
| `intervalSeconds` / `cron` / `timezone` | récurrence effective                                                             |

`skipped_busy` est déclaré dans le type mais **n'est pas émis par le store actuel** : quand toutes les places sont prises, le runner ne réclame simplement pas la tâche, sans la marquer. Ne l'attendez pas dans l'historique.

`events` est le journal lisible (« Task added to the queue. », « Run started. », « Run completed. », « Run failed (…). Next run scheduled. »). `runs` contient les résultats enregistrés.

### Dans l'interface

- La liste des tâches (`src/client/TaskPresentation.tsx`) affiche `Prochaine : <date> · <récurrence> · <dernière mise à jour>` (récurrence « Toutes les N min » ou « Toutes les N h ») et un statut en français : « Planifiée » pour une tâche terminée avec échéance, sinon En file, En cours, En pause, Terminée, Échouée, Interrompue ou Annulée. Les boutons sont traduits depuis le 2026-12-19 : Mettre en pause, Relancer, Relancer après vérification, Reprendre la tâche, Reprendre / Suspendre la planification, Modifier la planification ou Planifier, Annuler (`TaskActions.tsx`).
- Le détail affiche, en cas d'échec : `Dernier sort : échec — <message>` suivi de la prochaine exécution, ou de « (récurrence arrêtée) » si `nextRunAt` est nul (`src/client/App.tsx`, l. 1947-1957).
- Le rail d'activité montre aussi `nextRunAt` sous forme d'heure (`src/client/ActivityPanel.tsx`).

## Créer une tâche depuis l'interface

Le menu **+** du composer → « Planifier une tâche » ouvre une boîte avec trois choix de récurrence (`src/client/WorkspaceDialog.tsx`, l. 613-657) :

- **Une seule fois, à une heure précise** — champ date/heure locale, envoyé en `runAt` ;
- **Répéter** — « Chaque minute (test) », « Chaque heure », « Chaque jour », « Chaque semaine », envoyé en `intervalSeconds` (60 / 3600 / 86400 / 604800).

L'intervalle se compte **après une exécution réussie**, pas depuis l'heure de création : une tâche horaire qui met 3 minutes à tourner repartira 1 h après sa fin.

L'interface annonce « S'exécute sur le serveur dans cette conversation, même onglet fermé. Un échec attend une relance manuelle. » La seconde phrase vaut pour une tâche **unique** ; une tâche récurrente, elle, garde sa récurrence après un échec, avec backoff. C'est le comportement réel du store, plus permissif que le libellé.

Le cron à 5 champs n'est pas proposé dans cette boîte : il s'ajoute par `PUT /api/tasks/:id/schedule`, ou par le champ de récurrence du détail de tâche.

## Les plafonds en un tableau

| Plafond               | Valeur                           | Où                                            |
| --------------------- | -------------------------------- | --------------------------------------------- |
| Tick du runner        | 1 s                              | `src/server/runner.ts`                        |
| Runs simultanés       | 2 (`SCHEDULER_CONCURRENCY`)      | `src/server/runner.ts`, `src/server/index.ts` |
| Bail (lease)          | 180 s, renouvelé toutes les 60 s | `src/server/store.ts`, `src/server/runner.ts` |
| Contrôle de propriété | 100 ms                           | `src/server/runner.ts`                        |
| Durée d'un run        | 10 min (`RESEARCH_TIMEOUT_MS`)   | `src/server/runner.ts`                        |
| Retard signalé `late` | > 10 min                         | `src/server/store.ts`                         |
| Backoff               | `2^n` min, max 24 h              | `src/server/store.ts`                         |
| Intervalle            | 60 s – 1 an                      | `src/server/app.ts`                           |
| Prompt                | 3 – 4000 car.                    | `src/server/app.ts`                           |

## Diagnostiquer une tâche qui ne part pas

Dans cet ordre :

1. **Le compte est-il en pause ou sans recherche ?** `claim()` saute ces tâches sans rien écrire. C'est la cause la plus fréquente et la plus silencieuse.
2. **`nextRunAt` est-il dans le futur ?** Après plusieurs échecs, le backoff peut repousser de plusieurs heures. `failCount` et `lastError` le disent.
3. **La tâche a-t-elle un `threadId` ?** Une tâche héritée sans conversation échoue avec `This legacy task has no conversation.`
4. **Le cron a-t-il une prochaine échéance ?** Un cron impossible est refusé à la création, mais un changement de fuseau peut décaler l'heure attendue.
5. **Les places sont-elles prises ?** Au plus `SCHEDULER_CONCURRENCY` runs à la fois (2 par défaut) : une tâche due attend qu'une place se libère. Une tâche peut aussi attendre que sa **conversation** soit libre (autre tâche dans le même fil, ou discussion en cours).
6. **Le serveur a-t-il redémarré pendant le run ?** Le statut sera `interrupted` avec le message du bail expiré — il faut relancer.
7. **Le plafond de 10 minutes est-il atteint ?** Le run est arrêté avec un message de limite de temps, et la tâche échoue.

## À retenir

- Une tâche est un prompt exécuté par le **même DotAgent**, dans une conversation existante (`threadId` obligatoire).
- Récurrence : intervalle (60 s à 1 an) **ou** cron 5 champs + fuseau IANA, jamais les deux ; un cron sans échéance future est refusé.
- 2 runs en parallèle par défaut (`SCHEDULER_CONCURRENCY`), bail de 180 s renouvelé chaque minute, plafond de 10 min, contrôle de propriété toutes les 100 ms.
- Un tour planifié attend que sa conversation soit libre au lieu d'échouer.
- Après redémarrage, un run `running` devient `interrupted` et **n'est jamais rejoué** ; une tâche en retard s'exécute avec `lastStatus: 'late'`.
- Une récurrence survit à l'échec, avec un backoff `2^n` minutes plafonné à 24 h ; une tâche unique échouée s'arrête.
- Une tâche ne part pas ? Vérifier d'abord pause/recherche du compte, puis `nextRunAt`, `failCount` et `lastError`.
