# Les outils de l'agent

Un Dot sans outils répond avec ce qu'il sait. Un Dot avec outils peut lire des pages, manipuler des fichiers, piloter un navigateur, lancer des commandes, appeler des services connectés. La différence est un interrupteur (`toolsEnabled`), et l'organisation interne est un chargement **paresseux par groupes**.

Ce document décrit ce que le modèle voit réellement et comment chaque outil est exposé.

## Le schéma, pas la liste

Un outil n'existe pour le modèle que s'il figure dans le schéma de la requête. Chaque outil est déclaré avec `defineTool` (nom, description, paramètres zod) puis converti en schéma JSON (`src/server/tanstack-tools.ts`). Le modèle reçoit un nom, une description et un schéma de paramètres — rien de plus.

Deux conditions décident de ce qui est envoyé :

1. **`toolsEnabled` du Dot** — OFF retire tout, sans exception ;
2. **la capacité du modèle** à appeler des outils, sondée côté provider.

Le résultat est un ET : `effectiveTools = codingActive && toolsAllowed` (`src/server/dot-agent.ts`, l. 1369-1370). Un modèle incapable d'appels d'outils reçoit `toolsAvailable: false` et un prompt qui l'annonce explicitement.

## Le noyau stable

Toujours présent quand les outils sont actifs. C'est ce qui fait fonctionner le Dot au quotidien :

| Outil                    | Rôle                                                                                                                                                       |
| ------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `list_authorized_spaces` | Espaces accessibles au Dot                                                                                                                                 |
| `list_space_pages`       | Pages d'un Espace                                                                                                                                          |
| `read_space_page`        | Lire une page (à relire avant édition)                                                                                                                     |
| `create_space_page`      | Créer une page                                                                                                                                             |
| `edit_space_page`        | Modifier une page                                                                                                                                          |
| `session_brain_note`     | Écrire une note durable de session                                                                                                                         |
| `session_brain_read`     | Relire les notes de session                                                                                                                                |
| `session_brain_write`    | Réécrire/compacter les notes                                                                                                                               |
| `generate_file`          | Produire un fichier téléchargeable                                                                                                                         |
| `generate_archive`       | Regrouper plusieurs fichiers texte écrits par l'agent en une archive `.tar.gz` téléchargeable (200 fichiers max, chemins relatifs de 255 octets max)       |
| `calculate`              | Calculer exactement tout chiffre dérivé (sommes, produits, pourcentages, seuils, conversions, cellules de tableau) — jamais de calcul de tête ni de script |

Déclarations : `src/server/page-tools.ts`, `src/server/session-brain-tools.ts`, `src/server/generate-file.ts`, `src/server/calculator.ts`.

Le chat affiche la carte du fichier produit d'après le **résultat** de l'outil : le modèle n'a pas à recopier de lien. Pour une archive, il nomme l'archive et donne la commande d'extraction, sans recoller le contenu.

`calculate` accepte jusqu'à 20 lignes arithmétiques (variables nommées, `+ - * / ^`, parenthèses, `%` postfixe, fonctions `round/ceil/floor/abs/min/max/sqrt`) et renvoie chaque valeur exacte avec son affichage. La règle système `CALC` impose son usage avec les outils ; sans outil, le modèle doit écrire la formule et calculer étape par étape (ou ne donner que la formule si le calcul est long).

Trois outils apparaissent **conditionnellement** dans le noyau :

- `search_corpus` — seulement si le Dot a `documentsEnabled`, `RAG_URL` est défini et les outils sont actifs ; il permet de reformuler une requête autonome et de relancer le corpus (2 appels/tour max, faits sans titre/chemin/URL), c'est un outil du noyau, jamais d'un groupe paresseux.
- `recall`, `recall_search` et `read_omitted_content` — seulement si un résultat d'outil a déjà été archivé dans la conversation (`hasArchives`). Ils ne coûtent donc aucun jeton de schéma sur un fil neuf. `read_omitted_content` est l'alias utilisé par la compaction Magic Compact.
- `review_space_page` et `request_connection_action` — outils de validation humaine, ajoutés seulement quand le client les propose (`src/server/dot-agent.ts`, l. 653-661). Les tours sans navigateur (canal, exécution de fond) ne les reçoivent pas : personne ne pourrait approuver.

## Les groupes paresseux

Six groupes, déclarés dans `src/server/tool-groups.ts` :

| Groupe     | Contenu                                                          | Libellé du prompt                           |
| ---------- | ---------------------------------------------------------------- | ------------------------------------------- |
| `research` | `search_web`, `read_public_page`, `read_page_slice`, `grep_page` | web research and public page reading        |
| `pdf`      | `read_pdf`, `pdf_edit`, `pdf_ocr`                                | read, edit and OCR PDF attachments          |
| `computer` | navigateur, fichiers, shell du Dot                               | this Dot computer: browser, files and shell |
| `external` | `external_service_call`                                          | configured external accounts                |
| `mcp`      | outils des connexions MCP                                        | connected MCP tools                         |
| `skills`   | `search_skills`, `load_skill`, `read_skill_file`                 | local skills library                        |

Ces outils ne sont **pas** dans le schéma initial. Le modèle doit appeler `load_tools({ groups: [...] })` d'abord.

### Ce qui se passe exactement

1. `load_tools` enregistre les groupes pour ce fil et répond : « The tools are available in the next iteration. Load only the groups the task needs. »
2. À l'itération suivante, un middleware ajoute les outils des groupes chargés au schéma (`onConfig`).
3. L'état est conservé **24 heures** par fil, purgé à l'accès, nettoyé à la suppression de la conversation.
4. Appeler un outil non chargé ne « marche pas par hasard » : l'appel est intercepté et renvoyé avec l'erreur exacte `Tool "<nom>" is not loaded. Call load_tools with {"groups":["<groupe>"]} first.`
5. Le même message est réécrit dans les erreurs `Unknown tool:` déjà présentes dans le transcript, pour que le modèle comprenne son erreur au lieu de boucler.

Un chargement implicite existe pour les PDF : si le texte du tour contient `[PDF joint`, le groupe `pdf` est chargé d'office (`dot-agent.ts`, l. 1343-1348). C'est le seul cas où le serveur décide à la place du modèle.

Un groupe peut aussi ne pas exister du tout : le groupe `research` n'est rempli que si la recherche est autorisée **au niveau du Dot et du compte**. Groupes vides retirés, la liste passée à `load_tools` est donc le reflet exact de ce qui est réellement disponible.

Avec `WEB_SEARCH_PROVIDER=browser`, `read_public_page` passe par le service navigateur, qui lance au plus 2 Chromium en parallèle et fait patienter les suivants (file de 8, 30 s). Si la file est pleine, l'outil renvoie au modèle « Browser is busy (too many pages being read at once). Retry this URL in a few seconds. » plutôt qu'une erreur opaque.

### Collisions

Les noms du noyau gagnent toujours. Si un outil de groupe porte le même nom qu'un outil du noyau ou d'un groupe déjà vu, il est écarté avec un avertissement serveur (`filterToolCollisions`). Un groupe entièrement filtré disparaît de la liste des groupes disponibles.

## Le Computer par Dot

Chaque Dot peut avoir son ordinateur sandbox. Les outils sont générés dynamiquement : un outil par action, nommé `computer_<action>` (`src/server/computer-tools.ts`).

Actions principales :

- **Navigateur** — `navigate`, `read`, `snapshot`, `screenshot`, `click`, `type`, `key`, `scroll` ;
- **Fichiers** — `files_list`, `files_read`, `files_write`, `files_edit`, `files_search`, `files_send`, `preview_file` ;
- **Shell** — `exec` (commande ≤8000 caractères, timeout ≤600 000 ms). Le résultat est d'abord borné à **8 000 caractères côté service** (début 30 % / fin 70 %, `computer-service.ts`), puis l'entrée réellement envoyée au modèle est tronquée à **6 000 caractères** (`clipHeadTail`, `dot-agent.ts`), avec archivage du contenu complet et rappel possible par `recall`. L'interface et l'API gardent la borne 8 000 ;
- **Git** — `git` avec opérations `status`, `diff`, `log`, `commit`, `add`, `branches`, `checkout`, `init`, `clone`. Jamais `push`/`pull`/`fetch` : aucune credential dans le sandbox.

Les actions `human_*` existent dans le schéma partagé mais sont **exclues** des outils de l'agent : elles servent à la prise de contrôle humaine.

Les captures (`computer_screenshot`) sont envoyées au modèle en image, mais au plus **2** restent en image dans la boucle d'un tour : quand une nouvelle arrive, les plus anciennes sont remplacées par une ligne de texte (`MAX_SCREENSHOTS_IN_CONTEXT`, `src/server/screenshot-middleware.ts`).

Côté réseau, l'ordinateur d'un Dot ne doit joindre que l'Internet public : en déploiement hôte, le pare-feu `deployment/computers/firewall.sh` coupe le LAN, l'hôte et les autres conteneurs (voir [20 — Sécurité](20-securite.md)). Un `git clone` ou un `curl` vers une adresse privée échoue donc par conception.

### Permissions

Quatre booléens : `enabled`, `browser`, `files`, `shell`. Certains outils sont conditionnés par une permission (`GATED_BY_PERMISSION`) :

- `files_search`, `files_edit`, `files_send`, `preview_file` → permission `files` ;
- `git` → permission `shell`.

Un outil sans permission n'est pas seulement refusé à l'exécution : il n'est pas proposé. `computer_snapshot` doit précéder toute référence d'élément du navigateur, et les résultats sont traités comme des données non fiables.

Les chemins sont confinés : relatifs, sans `..`, sans antislash, sans NUL. `files_edit` accepte une empreinte `expectedSha` d'une lecture précédente pour refuser d'écrire si le fichier a changé entre-temps (atténuation TOCTOU, pas un CAS atomique).

Le panneau (pause/reprise, terminal, fichiers, permissions) est décrit ailleurs ; ici seul compte ce que l'agent peut faire.

## MCP et approbations

Une connexion MCP expose des outils tiers. Le serveur les récupère, les filtre, et les ajoute au groupe `mcp`.

Depuis le 2026-12-19 : seul un compte **Admin** peut viser un serveur MCP local (loopback) ; pour un compte Utilisateur, ce serait un accès aux services de l'hôte. Les redirections d'un serveur MCP sont suivies 3 fois au plus et **revalidées à chaque saut**, et le jeton `Authorization` n'est jamais renvoyé vers une autre origine (`guardedMcpFetch`, `src/server/net-security.ts`).

Le point important : **une action qui modifie quelque chose n'est pas exécutée directement**. L'outil renvoie `approval_required` avec un identifiant, et le modèle doit appeler `request_connection_action` avec :

- `approvalId` (≤64 caractères) ;
- `summary` — une phrase décrivant l'effet (≤500 caractères).

Puis il attend. L'utilisateur voit la demande, approuve ou refuse, et la réponse de l'outil contient le résultat du service si approuvé.

La demande expire au bout d'**une heure** (`APPROVAL_TTL_MS = 60 * 60_000`, `src/shared/connection-types.ts`). Passé ce délai, l'identifiant n'est plus valide.

Le prompt l'énonce sans ambiguïté : appeler l'outil d'approbation **une fois**, avec un résumé d'une phrase, puis attendre. Jamais d'envoi, de publication ou de dépense sans autorisation explicite du propriétaire.

## Comptes externes et approbations

Le groupe `external` expose `external_service_call`, qui appelle l'API d'un compte connecté (Slack, GitHub, Stripe, Notion, Linear, Dropbox, Google, Microsoft…) avec les identifiants stockés.

Depuis le 2026-12-19, l'outil distingue **lecture** et **écriture** (`isExternalWrite`, `src/server/external-tools.ts`) :

- une **lecture** s'exécute directement : `GET`, les méthodes Slack de lecture (`conversations.history`, `users.info`, `search.messages`…), les recherches Notion (`/search`, `/databases/<id>/query`, `/data_sources/<id>/query`), les listes Dropbox, et une requête GraphQL Linear sans `mutation` ;
- tout le reste est une **écriture** (envoi, création, modification, suppression, paiement) : l'appel exact est validé, **enregistré côté serveur**, et l'outil renvoie `approval_required`. Le modèle appelle alors `request_connection_action` avec l'identifiant et un résumé d'une phrase, puis attend. La carte montre le service, la méthode, le chemin et les arguments ; seule la route d'approbation exécute l'appel, avec les arguments relus en base — jamais ceux renvoyés par le navigateur.

En cas de doute, l'appel est classé écriture : une lecture mal classée coûte un clic, l'inverse agirait sans accord. Une page ou un mail lu par le Dot ne peut donc plus déclencher un envoi ou un paiement à lui seul. Sans interface capable d'afficher la carte (tâche planifiée, voix), une écriture répond `unavailable` et demande de continuer dans l'application web.

## PDF

Trois outils, dans le groupe `pdf` :

- `read_pdf` — extraction du texte d'une pièce jointe PDF ;
- `pdf_edit` — édition structurelle, avec `replace_text` ;
- `pdf_ocr` — OCR pour les scans, orienté français.

Ils travaillent sur les PDF joints à la conversation. Un PDF produit (`pdf_edit`, `pdf_ocr`) est immédiatement rattaché au compte, sinon le lien de téléchargement répondrait 404. Depuis le 2026-12-19, ils refusent une pièce jointe d'un autre compte, avec le même message que pour une pièce introuvable (`assertOwnedAttachment`, `src/server/pdf-tools.ts`).

## Le flux de validation humaine

Deux outils bloquent le tour en attendant une personne. Le statut affiché sous la réponse le dit (`src/client/turn-status.ts`) :

- `review_space_page` → « En attente d'approbation ». Le modèle soumet un brouillon Markdown (`title` ≤160, `content` ≤20 000, `spaceId`), l'utilisateur approuve ou refuse. Le résultat approuvé **contient l'URL de la page enregistrée** : le modèle n'a pas à créer la page ensuite.
- `request_connection_action` → « En attente de votre réponse ». Sert aux actions MCP **et** aux écritures sur les comptes externes.

Dans les deux cas, la consigne est d'appeler une fois puis d'attendre. Un appel répété crée des demandes en double.

## Voir ce que l'agent fait

Chaque appel d'outil devient une étape visible : `STEP_STARTED` puis `STEP_FINISHED`, avec un libellé français (`src/server/agent-steps.ts`). Exemples : « Recherche web », « Lecture d'une page », « Ordinateur : git », « Chargement d'outils », « OCR d'un PDF ».

Les outils `computer_*` affichent leur action ; le repli humanise le nom technique. Côté client, `useAgentSteps` reconstruit les étapes depuis les événements et les résultats d'outils (`src/client/useAgentSteps.ts`), et `StepCard` affiche la carte live puis l'historique.

Chaque étape porte un résumé sûr (chemin, requête tronquée, compteur), jamais les arguments bruts ; les détails complets sont bornés et sans secret. Un bouton « Ouvrir » apparaît quand la cible est un fichier du workspace ou une page d'Espace.

## Chat général contre coding

Résumé de ce qui change quand le Wrench est OFF :

|                           | Coding (ON)                     | Chat général (OFF)                        |
| ------------------------- | ------------------------------- | ----------------------------------------- |
| Schéma d'outils           | noyau + groupes chargés         | vide                                      |
| `load_tools`              | présent                         | absent                                    |
| Section `TOOLS` du prompt | détaillée                       | « No tools are available for this model » |
| Section `TOOL GROUPS`     | présente si groupes disponibles | absente                                   |
| Notes de session          | lecture + écriture              | lecture seule                             |
| Coût d'entrée             | plus élevé (schémas)            | plus faible                               |

La ligne « Notes are read-only for this model because no tools are available » est écrite explicitement dans le prompt de session : un modèle sans outils ne doit pas prétendre avoir enregistré une note.

## À retenir

- Un outil n'existe que dans le schéma : `toolsEnabled` OFF le retire réellement, ce n'est pas un filtre d'exécution.
- `calculate` (noyau) est obligatoire pour tout chiffre dérivé quand les outils sont actifs ; il refuse le code et le calcul de tête. Sans outils, règle de repli : formule + calcul étape par étape.
- Les six groupes (research, pdf, computer, external, mcp, skills) se chargent via `load_tools`, valables 24 h par conversation.
- Appeler un outil non chargé renvoie une erreur explicite avec le groupe à charger — le modèle est corrigé, pas bloqué.
- Le Computer expose une action par outil (`computer_<action>`), filtrée par permission ; git ne pousse jamais.
- Les actions qui modifient un service connecté (MCP **ou** compte externe) passent par une approbation qui expire en une heure ; les lectures restent directes.
- `generate_archive` livre plusieurs fichiers en un `.tar.gz` ; la carte de fichier vient du résultat de l'outil.
- Sorties shell bornées début + fin, 2 captures max en image par tour.
- `review_space_page` renvoie l'URL de la page approuvée : le modèle ne recrée pas la page après coup.
