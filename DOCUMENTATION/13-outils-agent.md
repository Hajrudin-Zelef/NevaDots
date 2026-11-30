# Les outils de l'agent

Un Dot sans outils répond avec ce qu'il sait. Un Dot avec outils peut lire des pages, manipuler des fichiers, piloter un navigateur, lancer des commandes, appeler des services connectés. La différence est un interrupteur (`toolsEnabled`), et l'organisation interne est un chargement **paresseux par groupes**.

Ce document décrit ce que le modèle voit réellement et comment chaque outil est exposé.

## Le schéma, pas la liste

Un outil n'existe pour le modèle que s'il figure dans le schéma de la requête. Chaque outil est déclaré avec `defineTool` (nom, description, paramètres zod) puis converti en schéma JSON (`src/server/tanstack-tools.ts`). Le modèle reçoit un nom, une description et un schéma de paramètres — rien de plus.

Deux conditions décident de ce qui est envoyé :

1. **`toolsEnabled` du Dot** — OFF retire tout, sans exception ;
2. **la capacité du modèle** à appeler des outils, sondée côté provider.

Le résultat est un ET : `effectiveTools = codingActive && toolsAllowed` (`src/server/dot-agent.ts`, l. 1224-1227). Un modèle incapable d'appels d'outils reçoit `toolsAvailable: false` et un prompt qui l'annonce explicitement.

## Le noyau stable

Toujours présent quand les outils sont actifs. C'est ce qui fait fonctionner le Dot au quotidien :

| Outil | Rôle |
|---|---|
| `list_authorized_spaces` | Espaces accessibles au Dot |
| `list_space_pages` | Pages d'un Espace |
| `read_space_page` | Lire une page (à relire avant édition) |
| `create_space_page` | Créer une page |
| `edit_space_page` | Modifier une page |
| `session_brain_note` | Écrire une note durable de session |
| `session_brain_read` | Relire les notes de session |
| `session_brain_write` | Réécrire/compacter les notes |
| `generate_file` | Produire un fichier téléchargeable |

Déclarations : `src/server/page-tools.ts`, `src/server/session-brain-tools.ts`, `src/server/generate-file.ts`.

Trois outils apparaissent **conditionnellement** dans le noyau :

- `recall`, `recall_search` et `read_omitted_content` — seulement si un résultat d'outil a déjà été archivé dans la conversation (`hasArchives`). Ils ne coûtent donc aucun jeton de schéma sur un fil neuf. `read_omitted_content` est l'alias utilisé par la compaction Magic Compact.
- `review_space_page` et `request_connection_action` — outils de validation humaine, ajoutés seulement quand le client les propose (`src/server/dot-agent.ts`, l. 620-632). Les tours sans navigateur (canal, exécution de fond) ne les reçoivent pas : personne ne pourrait approuver.

## Les groupes paresseux

Six groupes, déclarés dans `src/server/tool-groups.ts` :

| Groupe | Contenu | Libellé du prompt |
|---|---|---|
| `research` | `search_web`, `read_public_page`, `read_page_slice`, `grep_page` | web research and public page reading |
| `pdf` | `read_pdf`, `pdf_edit`, `pdf_ocr` | read, edit and OCR PDF attachments |
| `computer` | navigateur, fichiers, shell du Dot | this Dot computer: browser, files and shell |
| `external` | `external_service_call` | configured external accounts |
| `mcp` | outils des connexions MCP | connected MCP tools |
| `skills` | `search_skills`, `load_skill`, `read_skill_file` | local skills library |

Ces outils ne sont **pas** dans le schéma initial. Le modèle doit appeler `load_tools({ groups: [...] })` d'abord.

### Ce qui se passe exactement

1. `load_tools` enregistre les groupes pour ce fil et répond : « The tools are available in the next iteration. Load only the groups the task needs. »
2. À l'itération suivante, un middleware ajoute les outils des groupes chargés au schéma (`onConfig`).
3. L'état est conservé **24 heures** par fil, purgé à l'accès, nettoyé à la suppression de la conversation.
4. Appeler un outil non chargé ne « marche pas par hasard » : l'appel est intercepté et renvoyé avec l'erreur exacte `Tool "<nom>" is not loaded. Call load_tools with {"groups":["<groupe>"]} first.`
5. Le même message est réécrit dans les erreurs `Unknown tool:` déjà présentes dans le transcript, pour que le modèle comprenne son erreur au lieu de boucler.

Un chargement implicite existe pour les PDF : si le texte du tour contient `[PDF joint`, le groupe `pdf` est chargé d'office (`dot-agent.ts`, l. 1195-1200). C'est le seul cas où le serveur décide à la place du modèle.

Un groupe peut aussi ne pas exister du tout : le groupe `research` n'est rempli que si la recherche est autorisée **au niveau du Dot et du compte**. Groupes vides retirés, la liste passée à `load_tools` est donc le reflet exact de ce qui est réellement disponible.

### Collisions

Les noms du noyau gagnent toujours. Si un outil de groupe porte le même nom qu'un outil du noyau ou d'un groupe déjà vu, il est écarté avec un avertissement serveur (`filterToolCollisions`). Un groupe entièrement filtré disparaît de la liste des groupes disponibles.

## Le Computer par Dot

Chaque Dot peut avoir son ordinateur sandbox. Les outils sont générés dynamiquement : un outil par action, nommé `computer_<action>` (`src/server/computer-tools.ts`).

Actions principales :

- **Navigateur** — `navigate`, `read`, `snapshot`, `screenshot`, `click`, `type`, `key`, `scroll` ;
- **Fichiers** — `files_list`, `files_read`, `files_write`, `files_edit`, `files_search`, `files_send`, `preview_file` ;
- **Shell** — `exec` (commande ≤8000 caractères, timeout ≤600 000 ms) ;
- **Git** — `git` avec opérations `status`, `diff`, `log`, `commit`, `add`, `branches`, `checkout`, `init`, `clone`. Jamais `push`/`pull`/`fetch` : aucune credential dans le sandbox.

Les actions `human_*` existent dans le schéma partagé mais sont **exclues** des outils de l'agent : elles servent à la prise de contrôle humaine.

### Permissions

Quatre booléens : `enabled`, `browser`, `files`, `shell`. Certains outils sont conditionnés par une permission (`GATED_BY_PERMISSION`) :

- `files_search`, `files_edit`, `files_send`, `preview_file` → permission `files` ;
- `git` → permission `shell`.

Un outil sans permission n'est pas seulement refusé à l'exécution : il n'est pas proposé. `computer_snapshot` doit précéder toute référence d'élément du navigateur, et les résultats sont traités comme des données non fiables.

Les chemins sont confinés : relatifs, sans `..`, sans antislash, sans NUL. `files_edit` accepte une empreinte `expectedSha` d'une lecture précédente pour refuser d'écrire si le fichier a changé entre-temps (atténuation TOCTOU, pas un CAS atomique).

Le panneau (pause/reprise, terminal, fichiers, permissions) est décrit ailleurs ; ici seul compte ce que l'agent peut faire.

## MCP et approbations

Une connexion MCP expose des outils tiers. Le serveur les récupère, les filtre, et les ajoute au groupe `mcp`.

Le point important : **une action qui modifie quelque chose n'est pas exécutée directement**. L'outil renvoie `approval_required` avec un identifiant, et le modèle doit appeler `request_connection_action` avec :

- `approvalId` (≤64 caractères) ;
- `summary` — une phrase décrivant l'effet (≤500 caractères).

Puis il attend. L'utilisateur voit la demande, approuve ou refuse, et la réponse de l'outil contient le résultat du service si approuvé.

La demande expire au bout d'**une heure** (`APPROVAL_TTL_MS = 60 * 60_000`, `src/shared/connection-types.ts`). Passé ce délai, l'identifiant n'est plus valide.

Le prompt l'énonce sans ambiguïté : appeler l'outil d'approbation **une fois**, avec un résumé d'une phrase, puis attendre. Jamais d'envoi, de publication ou de dépense sans autorisation explicite du propriétaire.

## PDF

Trois outils, dans le groupe `pdf` :

- `read_pdf` — extraction du texte d'une pièce jointe PDF ;
- `pdf_edit` — édition structurelle, avec `replace_text` ;
- `pdf_ocr` — OCR pour les scans, orienté français.

Ils travaillent sur les PDF joints à la conversation. Un PDF produit (`pdf_edit`, `pdf_ocr`) est immédiatement rattaché au compte, sinon le lien de téléchargement répondrait 404.

## Le flux de validation humaine

Deux outils bloquent le tour en attendant une personne. Le statut affiché sous la réponse le dit (`src/client/turn-status.ts`) :

- `review_space_page` → « En attente d'approbation ». Le modèle soumet un brouillon Markdown (`title` ≤160, `content` ≤20 000, `spaceId`), l'utilisateur approuve ou refuse. Le résultat approuvé **contient l'URL de la page enregistrée** : le modèle n'a pas à créer la page ensuite.
- `request_connection_action` → « En attente de votre réponse ».

Dans les deux cas, la consigne est d'appeler une fois puis d'attendre. Un appel répété crée des demandes en double.

## Voir ce que l'agent fait

Chaque appel d'outil devient une étape visible : `STEP_STARTED` puis `STEP_FINISHED`, avec un libellé français (`src/server/agent-steps.ts`). Exemples : « Recherche web », « Lecture d'une page », « Ordinateur : git », « Chargement d'outils », « OCR d'un PDF ».

Les outils `computer_*` affichent leur action ; le repli humanise le nom technique. Côté client, `useAgentSteps` reconstruit les étapes depuis les événements et les résultats d'outils (`src/client/useAgentSteps.ts`), et `StepCard` affiche la carte live puis l'historique.

Chaque étape porte un résumé sûr (chemin, requête tronquée, compteur), jamais les arguments bruts ; les détails complets sont bornés et sans secret. Un bouton « Ouvrir » apparaît quand la cible est un fichier du workspace ou une page d'Espace.

## Chat général contre coding

Résumé de ce qui change quand le Wrench est OFF :

| | Coding (ON) | Chat général (OFF) |
|---|---|---|
| Schéma d'outils | noyau + groupes chargés | vide |
| `load_tools` | présent | absent |
| Section `TOOLS` du prompt | détaillée | « No tools are available for this model » |
| Section `TOOL GROUPS` | présente si groupes disponibles | absente |
| Notes de session | lecture + écriture | lecture seule |
| Coût d'entrée | plus élevé (schémas) | plus faible |

La ligne « Notes are read-only for this model because no tools are available » est écrite explicitement dans le prompt de session : un modèle sans outils ne doit pas prétendre avoir enregistré une note.

## À retenir

- Un outil n'existe que dans le schéma : `toolsEnabled` OFF le retire réellement, ce n'est pas un filtre d'exécution.
- Les six groupes (research, pdf, computer, external, mcp, skills) se chargent via `load_tools`, valables 24 h par conversation.
- Appeler un outil non chargé renvoie une erreur explicite avec le groupe à charger — le modèle est corrigé, pas bloqué.
- Le Computer expose une action par outil (`computer_<action>`), filtrée par permission ; git ne pousse jamais.
- Les actions qui modifient un service connecté passent par une approbation qui expire en une heure.
- `review_space_page` renvoie l'URL de la page approuvée : le modèle ne recrée pas la page après coup.
