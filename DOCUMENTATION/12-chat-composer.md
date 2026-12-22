# Le chat au quotidien

Le même composer sert à l'accueil et dans une session : une seule implémentation (`src/client/Composer.tsx`), deux contextes. Tout ce qui suit vaut donc identiquement avant d'ouvrir une conversation et à l'intérieur.

Le principe : le composer porte l'état visible (modèle, réflexion, outils, pièces jointes) et rien d'autre. Ce qui part au serveur est décidé par le Dot et les réglages décrits dans « Dots et Espaces ».

## La rangée de boutons

De gauche à droite, dans `Composer.tsx` :

| Bouton             | Ce qu'il fait                                                                                           |
| ------------------ | ------------------------------------------------------------------------------------------------------- |
| **+**              | Ouvre le menu du composer (`src/client/ComposerMenu.tsx`)                                               |
| **Globe**          | Active/désactive la recherche web, ou ouvre le champ « page web » quand la recherche n'est pas proposée |
| **Micro**          | Démarre une conversation vocale (désactivé si la voix n'est pas configurée côté serveur)                |
| **Chip modèle**    | Sélecteur de modèle du Dot (`ModelSelector`)                                                            |
| **Réflexion**      | Un seul contrôle (icône cerveau + liste) : Auto, Aucune, Basse, Moyenne, Haute, Max                     |
| **Wrench**         | Active/désactive les outils de coding                                                                   |
| **Envoyer / Stop** | Barre tactile séparée à droite ; Stop remplace Envoyer pendant un tour                                  |

Sous le champ, une note n'apparaît plus que si le Dot est en pause (`<nom du Dot> est en pause`) : le modèle est déjà visible dans le sélecteur (`src/client/Chat.tsx`, l. 1957-1958). À l'accueil, le compteur de tokens n'est plus affiché avant le premier message, puisqu'il ne pouvait montrer que des zéros.

Le champ texte est limité à 4000 caractères (`maxLength={4000}`).

### Le menu « + »

Il regroupe des actions qui n'ont pas leur place dans une barre d'icônes :

- Ajouter une page web, ajouter des fichiers, ajouter un dossier ;
- Planifier une tâche, ouvrir le Computer ;
- Créer un Dot, changer de Dot (quand il y en a plus d'un) ;
- **Contexte** — 32K / 64K / 128K / Max (agentique) ;
- **Compaction** — Natif / Magic Compact ;
- **Insérer une mémoire** — les six dernières mémoires du compte, cliquables.

Les deux groupes Contexte et Compaction écrivent réellement sur le Dot (`PUT /dots/:id/context-budget` et `/compaction-strategy`) : ce sont des réglages persistants déguisés en menu.

## Le Wrench : chat général ou coding

C'est le bouton le plus structurant du composer.

- **ON** : le modèle reçoit les outils (noyau + groupes paresseux chargeables via `load_tools`), et le prompt contient la section `TOOLS`.
- **OFF** : aucun outil n'est exposé. Le prompt contient `TOOLS — No tools are available for this model.` et la section `TOOL GROUPS` disparaît (`src/server/agent-prompt.ts`, l. 188-197).

Le mécanisme est un ET logique : `toolsEnabled` du Dot **et** capacité du modèle à appeler des outils (`src/server/dot-agent.ts`, l. 1369). Un modèle sans support d'outils se comporte donc comme Wrench OFF même si l'interrupteur est allumé.

Pourquoi c'est utile : un tour de chat général n'a ni schémas d'outils à charger, ni instructions de groupes, ni tentation d'appeler un outil inutile. Le prompt est plus court, le premier token arrive plus tôt, et la réponse reste conversationnelle.

Le choix est persisté sur le Dot, pas sur la session.

## Le contrôle de réflexion

Depuis le 2026-12-19, un **seul** contrôle règle la réflexion : l'icône cerveau identifie la liste, et la liste porte tous les choix — Auto, Aucune, Basse, Moyenne, Haute, Max. L'ancien bouton cerveau, qui doublait la liste pour le même réglage, a disparu. L'infobulle rappelle le niveau courant (« Réflexion : … »).

Deux subtilités visibles :

- **Auto** n'est pas une absence de réglage : le serveur applique une heuristique locale sur le texte du tour (voir [11 — Dots et Espaces](11-dots-espaces.md#niveau-de-raisonnement)).
- Un niveau non supporté nativement par le modèle est **grisé** et ne peut pas être choisi. Un provider sans source de niveaux affiche un sélecteur désactivé « Auto » avec l'infobulle « En attente — source native pas encore ajoutée pour ce provider ».

La valeur part en `reasoning_effort` vers la passerelle, qui l'ignore proprement pour les modèles qui ne la gèrent pas.

## Lire une réponse

Le fil a été retravaillé le 2026-12-19 (lots 1 à 3) pour rester lisible sur de longs tours :

- **Mots de réflexion** : pendant un tour, le spinner affiche un petit mot qui change toutes les 2,4 s (« Je recoupe… », « Je lance le terminal… »), tiré parmi 50, selon l'outil en cours (réflexion, recherche, shell, code, fichiers, navigateur), jamais deux fois de suite le même (`src/client/thinking-words.ts`).
- **Markdown progressif** : la réponse s'affiche mise en forme pendant qu'elle s'écrit. Les blocs terminés sont rendus une fois ; seul le dernier est relu à chaque mise à jour, et un bloc de code ouvert s'affiche déjà dans sa carte (`src/client/streaming-markdown.ts`). Une fence `leo-visual` encore ouverte affiche un placeholder accessible « Préparation du visuel… » au lieu du JSON partiel (voir ci-dessous).
- **Sorties d'outils repliées** : une sortie ou un code écrit par l'agent montre 20 lignes, avec « Afficher plus (N lignes) » / « Afficher moins ». Pour une commande shell, ce sont les **dernières** lignes qui restent visibles (là où sont les erreurs) (`src/client/FoldedOutput.tsx`). Côté serveur, une sortie de commande est bornée à 8 000 caractères côté service (début + fin), puis l'entrée modèle est bornée à 6 000 caractères avec archivage/`recall` (`clipHeadTail`, `dot-agent.ts`).
- **Blocs de code** : coloration, boutons Copier, Télécharger (le nom suit le langage ou le chemin du fichier) et plein écran ; copier et télécharger prennent toujours le code complet, même replié (`src/client/CodeBlock.tsx`). Le langage spécial `leo-visual` est rendu comme un visuel contrôlé (voir ci-dessous).
- **Cartes de fichiers produits** : un fichier créé par l'agent (`generate_file`, `generate_archive`, envoi depuis l'ordinateur, PDF édité ou OCRisé) apparaît sous la réponse avec Aperçu et Télécharger. La carte est lue dans le **résultat** de l'outil, pas dans le texte du modèle : elle ne dépend plus d'un lien recopié à l'identique (`src/client/produced-files.ts`, `ProducedFiles.tsx`).
- **Stabilité** : le transcript est mémoïsé et le minuteur du tour est isolé (`RunClock.tsx`) : le compteur de secondes ne redessine plus tout le fil.

## Visuels LEO (`leo-visual`)

LEO continue de répondre en texte normal par défaut. Quand un visuel aide réellement, il peut ajouter à sa réponse un bloc de code clôturé **`leo-visual`** contenant un JSON strict, validé côté serveur et côté client par `src/shared/visuals.ts`. Aucun HTML, JS, SVG, CSS, lien cliquable ou couleur libre du modèle n'est exécuté : les composants React construisent le rendu contrôlé (SVG maison pour les diagrammes et graphiques). Le JSON brut n'est jamais interprété comme du HTML.

### Les cinq types

Enveloppe commune (tout champ inconnu est refusé, objets stricts) : `{"type":"visual","component":"cards|diagram|flow|chart|table","title":"optionnel"}`. Textes ≤ 160 caractères (`body`/`description` ≤ 600), caractères de contrôle et balises HTML/SVG interdits ; tons autorisés : `neutral`, `info`, `success`, `warning`, `danger`.

| Type      | Structure JSON                                                                           | Limites et règles                                                                                                                                                                                                                                     |
| --------- | ---------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `cards`   | `cards: [{ title, body?, tone? }]`                                                       | 1 à 12 cartes ; `body` ≤ 600 ; `tone` dans l'allowlist                                                                                                                                                                                                |
| `diagram` | `nodes: [{ id, label, description?, kind? }]`, `connections: [[from, to]]` (défaut `[]`) | 1 à 30 nœuds, 0 à 60 connexions ; ids uniques (`[a-zA-Z0-9_-]{1,40}`), références existantes, pas d'auto-connexion ni de doublon ; `kind` : `default`, `service`, `data`, `actor`, `decision`                                                         |
| `flow`    | `steps: [{ label, description?, status? }]`                                              | 1 à 30 étapes ; `status` : `pending`, `active`, `done`, `error` (défaut d'affichage `pending`)                                                                                                                                                        |
| `chart`   | `chartType`, `labels: [...]`, `series: [{ name, values: [...], tone? }]`                 | `chartType` : `bar`, `line`, `donut`, `pie` ; 1 à 30 libellés et points par série, 1 à 4 séries ; nombres finis, longueur des valeurs = nombre de labels ; `donut`/`pie` : une seule série, valeurs ≥ 0 (somme nulle → « Aucune donnée à afficher. ») |
| `table`   | `columns: [...]`, `rows: [[...]]`                                                        | 1 à 8 colonnes, 0 à 50 lignes, cellules ≤ 160 ; chaque ligne a exactement le nombre de colonnes                                                                                                                                                       |

Exemples minimaux valides :

```json
{"type":"visual","component":"cards","cards":[{"title":"A"}]}
{"type":"visual","component":"diagram","nodes":[{"id":"a","label":"A"}],"connections":[]}
{"type":"visual","component":"flow","steps":[{"label":"A"}]}
{"type":"visual","component":"chart","chartType":"bar","labels":["A"],"series":[{"name":"S","values":[1]}]}
{"type":"visual","component":"table","columns":["A"],"rows":[["1"]]}
```

### Validation et fallback

- `parseVisual` / `parseVisualBlock` (`src/shared/visuals.ts`) valident le schéma Zod puis les règles d'intégrité ; un JSON illisible, un composant inconnu, une propriété supplémentaire, un secret/texte dangereux, une limite dépassée ou une incohérence rend le bloc invalide.
- Un bloc invalide est remplacé par un **fallback lisible** : note discrète « Visuel invalide — … » et code brut échappé dans un `<pre>` (aucun HTML du modèle exécuté). Une exception de rendu est capturée par une frontière d'erreur locale : la bulle et le transcript ne cassent jamais.
- Un bloc valide est routé vers `VisualRenderer` : `VisualCard`, `DiagramRenderer` (SVG + liste `.sr-only` équivalente), `FlowRenderer` (liste ordonnée sémantique), `ChartRenderer` (SVG + légende + tableau `.sr-only` des données) ou `TableRenderer` (tableau sémantique scrollable). Styles dans `refonte.css` uniquement.

### Pendant le streaming

- Les blocs Markdown terminés restent mémoïsés comme avant ; une fence `leo-visual` **fermée** est rendue normalement.
- Une fence `leo-visual` **ouverte** affiche le texte précédent normalement puis un placeholder accessible (`role="status"`, `aria-live="polite"`) : « Préparation du visuel… ». Le JSON partiel n'est jamais parsé ni affiché.
- Si le flux s'interrompt avant la fermeture, le message terminé retombe sur le fallback texte lisible (pas de placeholder bloqué, pas de crash).
- Les fences de code ordinaires ouvertes gardent leur carte de code habituelle ; le comportement Markdown normal est inchangé.

### Voix et copie

- **Lecture vocale** : un bloc `leo-visual` n'est jamais lu comme du JSON ; `prepareSpeechBlocks` annonce `Visuel : <titre>.` (ou `Visuel.` / `Visuel invalide.`).
- **Copier** : le bouton copie toujours le texte du message sans régression ; le feedback et les autres actions ne changent pas.

### Code : itérer ou livrer

Pour le code, le prompt du Dot impose par défaut un mode **itération** : vous exécutez sur votre machine, le Dot demande les fichiers ou sorties dont il a besoin (avec la commande `grep -n` / `sed -n` exacte), propose un correctif à la fois prêt à coller (`cat << 'EOF'` pour un fichier entier, `python3 - << 'EOF'` pour une modification ciblée), puis la commande qui prouve que c'est appliqué. Il attend votre retour avant la suite.

Pour recevoir le travail **prêt à l'emploi**, demandez-le (« prêt à l'emploi », « envoie le fichier ») : avec outils, le Dot fait la modification lui-même et envoie le fichier (`generate_file`, ou `computer_files_send` depuis l'ordinateur) ; à partir de deux fichiers, une seule archive `.tar.gz` via `generate_archive` (200 fichiers max, chemins relatifs, extraction `tar xzf <nom>.tar.gz`). Sans outils, chaque fichier complet arrive dans son propre bloc de code (`src/server/agent-prompt.ts`, ligne `CODING`).

## Questions de suivi

Après chaque réponse texte, hors tour en cours, jusqu'à trois questions de suivi cliquables sont proposées sous les actions de la dernière réponse, dans un groupe accessible « Questions de suivi ». Elles sont générées en arrière-plan après la fin du tour par le modèle des appels annexes (`src/server/follow-ups.ts`, `src/server/dot-agent.ts`) et stockées par compte et par fil dans `thread_followups`, avec la route `GET /api/conversations/:id/followups?after=<id>` qui renvoie `{ suggestions, enabled }`.

- **Chargement / rechargement** : l'interface fait un seul appel immédiat pour le dernier message assistant à contenu texte ; les suggestions enregistrées réapparaissent donc après rechargement de la page.
- **Après un tour** : elle interroge le serveur toutes les 1,5 s, au plus 14 fois (~20 s), et s'arrête dès que des suggestions arrivent ou que le serveur répond `enabled: false`.
- **Suivi coupé** (`FOLLOWUPS_ENABLED=0`, défaut activé) : le serveur répond `{ suggestions: [], enabled: false }` ; l'interface n'affiche rien et ne relance aucun polling.
- **Taxi de sécurité** : le polling et les suggestions sont annulés dès qu'un tour repart, que le fil change ou au démontage ; les erreurs réseau sont ignorées (best-effort, aucun message d'erreur).
- **Clic** : envoie le texte exact de la question par le chemin normal (`runPrompt`) et masque immédiatement les suggestions.
- **Ce qui ne déclenche rien** : un tour de moins de 200 caractères cumulés (question + réponse), annulé, en échec, en mode canal/Slack, sans réponse texte, ou marqué par un plafond (temps/coût/tours). La génération est fail-open (réseau, HTTP, JSON invalide ou sortie tronquée → aucune suggestion). Les suggestions sont filtrées côté serveur (`isSafeFollowUp` : ni URL, ni code, ni commande, ni chemin ; 8 à 160 caractères, 3 maximum). Le journal `[followups]` ne contient que le compteur, jamais le texte.
- **Confidentialité** : activer un modèle dédié pour les appels annexes envoie au fournisseur choisi des extraits des conversations, sorties d'outils et questions de suivi comprises ; voir [11 — Dots et Espaces](11-dots-espaces.md#appels-annexes).

## Pièces jointes

On ajoute des fichiers par le menu **+** (ou `Mod+U`). L'upload part **immédiatement**, en arrière-plan, avant l'envoi du message (`src/client/useAttachments.ts`). Les doublons — même nom et même taille — sont ignorés avec un message, sans re-téléversement.

### Limites et types

Côté serveur (`src/server/attachment-routes.ts`) :

- **20 fichiers maximum** par envoi ;
- **50 Mo maximum** par fichier ;
- aperçu inline seulement jusqu'à **5 Mo** ;
- images envoyées au modèle plafonnées à **5 Mo**.

Cinq catégories : `text`, `code`, `image`, `pdf`, `other`. Le classement se fait sur le type MIME, l'extension pour le PDF, et une liste d'extensions de code (js, ts, py, go, rs, java, sql, json, yaml, md…).

### Magic bytes

Le type déclaré par le navigateur n'est jamais cru. Pour les formats binaires qui reçoivent un traitement spécial — PDF, PNG, JPEG, GIF, WebP, AVIF, BMP, TIFF, ICO — le serveur lit la signature en début de fichier (`src/server/magic-bytes.ts`). En cas de discordance, le fichier est **dégradé en `other`** et l'extension ne peut pas le reclasser en `pdf`. Le SVG, textuel, n'a pas de signature et reste tel quel.

### Service et sécurité

Le contenu est servi avec `X-Content-Type-Options: nosniff` et `Content-Security-Policy: sandbox; default-src 'none'`. Un `text/html` est rétrogradé en `text/plain` : une pièce jointe ne peut pas exécuter de script dans l'application. Chaque pièce appartient au compte qui l'a envoyée ; celle d'un autre compte répond 404.

### Ce que le modèle reçoit

Les fichiers texte et code sont lus et injectés comme texte. Les images partent comme parties multimodales, une seule fois, sans repasser en base64 dans le fil. Les PDF sont traités par les outils PDF (lecture, édition, OCR) quand le groupe correspondant est chargé.

## Citer un passage

Sélectionner du texte dans une réponse propose une carte de citation au-dessus du champ (`quoteCard`, `src/client/Chat.tsx`, l. 1092-1115). La carte accepte un commentaire libre (« Ajouter un commentaire… ») et peut être retirée.

À l'envoi, la citation est ajoutée au texte sous la forme `[Citation : …]` (l. 1018-1020). La carte est consommée au moment de l'envoi ; si le tour échoue, elle est restaurée avec le brouillon.

## File d'attente de messages

Pendant un tour, envoyer un message ne l'interrompt pas : il est mis en file. Chaque message en file porte un identifiant stable, son texte, les noms de pièces jointes et la citation éventuelle, ce qui permet de le retirer ou de le recharger dans l'éditeur (`src/client/chat-composer.ts`, `QueuedMessage`).

`Alt+Entrée` place le message **en tête de file** au lieu de la queue : utile pour recadrer un tour en cours sans attendre la fin de la file.

## Historique des prompts

Deux mécanismes distincts, souvent confondus :

- **↑ / ↓ dans le champ** : remonte et redescend l'historique, mais seulement quand le curseur est sur la première ligne (pour ↑) ou la dernière (pour ↓). Sinon la flèche déplace le curseur dans le texte, comme attendu.
- **Maj+↑** : ouvre la liste complète des prompts, cliquable.

L'historique vit en `localStorage` sous `nevadots:prompt-history`, avec 200 entrées maximum dont 100 avec pièces jointes. La déduplication est exacte (même prompt + même mode + mêmes pièces jointes = une seule entrée, remontée en tête). Une entrée poussée à l'envoi est retirée si le tour échoue (`src/client/prompt-history.ts`).

## Brouillon persisté

Le texte en cours est sauvegardé à chaque frappe (debounce 150 ms) sous `nevadots:draft:thread:<id>` en session et `nevadots:draft:home:<dotId>` à l'accueil. Un LRU de 20 brouillons évince les plus anciens (`src/client/prompt-draft.ts`).

Règles de vie : chargé au montage et au changement de contexte, vidé seulement après un envoi réussi, restauré en cas d'échec si le composer n'a pas changé entre-temps. Conséquence : fermer l'onglet ne perd pas le brouillon, et passer d'une conversation à l'autre recharge le bon.

## Raccourcis clavier

Le routage est centralisé dans `routeComposerKeyDown` (`src/client/chat-composer.ts`).

| Raccourci                  | Action                                                          |
| -------------------------- | --------------------------------------------------------------- |
| `Entrée`                   | Envoyer sur ordinateur ; saut de ligne sur mobile/tactile       |
| `Maj+Entrée`               | Saut de ligne (ordinateur et mobile)                            |
| `Ctrl+Entrée` / `⌘+Entrée` | Envoyer (ordinateur et mobile)                                  |
| `↑` / `↓`                  | Prompt précédent / suivant (curseur en première/dernière ligne) |
| `Maj+↑`                    | Ouvrir la liste des prompts                                     |
| `Alt+Entrée`               | Envoyer en tête de file                                         |
| `Mod+U`                    | Ouvrir le sélecteur de fichiers                                 |
| `Mod+'`                    | Ouvrir le champ « page web »                                    |
| `Mod+.`                    | Dot suivant                                                     |
| `Maj+Mod+.`                | Dot précédent                                                   |
| `Ctrl+G`                   | Ouvrir/fermer le menu « + »                                     |
| `Échap`                    | Annuler la file, fermer le menu ou la citation                  |

Sur ordinateur, `Entrée` envoie et `Maj+Entrée` insère un saut de ligne. Sur mobile/tactile (`(hover: none)` / `(pointer: coarse)`), `Entrée` reste un saut de ligne ; `Ctrl/⌘+Entrée` envoie dans les deux cas. Pendant une composition IME (ou `keyCode 229`), rien n'est routé — la saisie asiatique fonctionne normalement.

## La notice de pré-remplissage local

Avec un backend local (provider marqué `local`), le premier tour peut être long : le serveur relit tout le prompt sur CPU avant le premier token (cache froid), puis les tours suivants sont quasi instantanés.

Pour ne pas laisser croire à un blocage, l'interface affiche après **8 secondes** sans texte ni réflexion :

> Pré-remplissage du modèle local en cours… Premier tour plus long (cache froid), les suivants sont instantanés.

La notice disparaît dès le premier token ou le premier fragment de réflexion, et ne sort **jamais** sur un backend distant (`src/client/turn-status.ts`, `shouldShowLocalPrefillNotice` ; rendu par `LocalPrefillNotice` dans `src/client/RunClock.tsx`, isolé du transcript depuis le lot 3).

## Pendant un tour

Un seul libellé d'état à la fois, dérivé des messages et non d'un compteur séparé (`src/client/turn-status.ts`) :

- « Travail en cours » — outils, réflexion, attente provider ;
- « Génération… » — le modèle écrit du texte ;
- « En attente d'approbation » — un brouillon de page attend l'accord ;
- « En attente de votre réponse » — une action sur un service connecté attend l'accord ;
- « En attente du shell » — une commande du Computer tourne.

**Stop** interrompt le tour ; le pied de réponse porte alors « Interrompu ». Le message optimiste sans réponse est retiré, et le brouillon éventuel est restauré.

## À retenir

- Le composer est unique (accueil + session) et persiste ses réglages sur le Dot, pas sur la conversation.
- Le Wrench coupe réellement les outils : schémas retirés, prompt allégé — c'est le mode chat général.
- `Entrée` envoie sur ordinateur (`Maj+Entrée` = nouvelle ligne) ; sur mobile/tactile, `Entrée` fait un saut de ligne ; `Ctrl/⌘+Entrée` envoie toujours ; `Alt+Entrée` double la file par la tête.
- Pièces jointes : upload immédiat, 20 fichiers, 50 Mo chacun, aperçu ≤5 Mo, type vérifié par magic bytes.
- Brouillon (LRU 20) et historique (200 entrées) vivent en `localStorage` et survivent au rechargement.
- La notice « pré-remplissage local » n'apparaît qu'après 8 s sur un provider local, jamais sur un backend distant.
- Un seul contrôle de réflexion (Auto, Aucune, Basse… Max) ; la note sous le champ ne sert plus qu'à la pause.
- Sorties repliées à 20 lignes (fin visible pour le shell), code téléchargeable, cartes de fichiers produits, Markdown rendu pendant l'écriture.
- Visuels `leo-visual` : cinq types validés (`cards`, `diagram`, `flow`, `chart`, `table`), limites strictes, fallback texte sûr, placeholder « Préparation du visuel… » pendant une fence ouverte, JSON jamais lu par la voix.
- Questions de suivi : 3 boutons sous la dernière réponse, persistés par fil et par compte ; clic = envoi du texte exact ; `FOLLOWUPS_ENABLED=0` coupe la génération.
- Code : itération par défaut, livraison prête à l'emploi sur demande (archive `.tar.gz` dès deux fichiers).
