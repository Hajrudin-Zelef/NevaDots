# Connexions

Les connexions donnent à un Dot des outils de serveurs [MCP](https://modelcontextprotocol.io) distants : email, agendas, suivi de tickets, notes, ou vos propres services. Chaque connexion appartient à un seul Dot.

## Ajouter une connexion

1. Ouvrez les réglages d'un Dot (**Modifier le spécialiste**).
2. Sous **Connexions**, saisissez un nom, l'endpoint Streamable HTTP du serveur (par ex. `https://exemple.com/mcp`) et un token bearer optionnel.
3. Sélectionnez **Connecter**. NevaDots liste les outils du serveur et les enregistre.

Utilisez **Rafraîchir** après ajout ou changement d'outils côté serveur. Vos choix sur les outils existants sont conservés.

## Approbations

Chaque outil démarre activé. Le serveur enregistre l'indication `readOnlyHint` du serveur MCP, mais elle est **informative seulement** : tout nouvel outil démarre avec **Demander d'abord** activé (`requiresApproval: prior?.requiresApproval ?? true`). À vous de désactiver cette barrière outil par outil dans les réglages du Dot si vous jugez un outil sûr.

Quand un Dot appelle un outil **Demander d'abord**, l'outil ne s'exécute pas : le serveur enregistre la connexion, l'outil et les arguments exacts, et le chat affiche une carte d'approbation résumée. L'action ne tourne qu'au clic sur **Approuver et exécuter**, via une route serveur réservée au propriétaire — cette route rejoue la requête **enregistrée** (jamais des arguments envoyés avec l'approbation), uniquement si le Dot de la conversation a encore cet outil activé. Les demandes expirent après **une heure** ; chaque approbation s'exécute **au plus une fois**. Une décline (`refuser`) sur une demande déjà en attente de reçu ne déclenche jamais d'approbation. Rouvrir la conversation montre le résultat enregistré, ou continue de suivre l'action en cours.

L'indice de lecture seule vient du serveur : ce n'est qu'un indice. Laissez **Demander d'abord** activé pour tout outil auquel vous ne faites pas confiance, et désactivez les outils dont le Dot n'a pas besoin.

Les cartes d'approbation n'apparaissent que dans l'app web ; via les tâches planifiées, un outil **Demander d'abord** invite à continuer dans le web.

La modification des connexions ou des permissions d'outil d'un Dot arrête son tour actif.

## Notes de sécurité

- Les tokens sont chiffrés au repos dans la base SQLite du serveur (jamais en clair, jamais envoyés au navigateur). Protégez `DATABASE_PATH` comme vous protégez `.env` — protégé aussi par `SECRETS_KEY` (voir [SETUP.md](SETUP.md)).
- Les résultats d'outils et les arguments MCP sont traités comme **données non fiables** dans le prompt (marquage explicite) : le serveur distant peut tenter d'injection — le modèle ne doit pas y obéir aveuglément.
- Les endpoints doivent utiliser `http`/`https` sans credentials dans l'URL. Le loopback (serveurs MCP locaux) est réservé aux comptes **Admin** ; un compte Utilisateur ne peut viser qu'une adresse publique. Les redirections sont suivies 3 fois au plus et revalidées à chaque saut, et le token bearer n'est jamais renvoyé vers une autre origine. N'ajoutez que des serveurs de confiance.
- Les **comptes externes** (Slack, GitHub, Stripe, Notion…), qui ne passent pas par MCP, suivent la même règle depuis le 2026-12-19 : lectures directes, toute écriture enregistrée côté serveur puis exécutée seulement après **Approuver**. Ils supportent aussi l'**OAuth managé** (Gmail/Drive, OneDrive/Outlook, Dropbox) avec bouton « Connecter », renouvellement automatique et callback `/api/external-accounts/callback` (variables `*_CLIENT_ID/SECRET` et `OAUTH_PUBLIC_ORIGIN`, voir [SETUP.md](SETUP.md#comptes-externes--oauth-managé)) ; les jetons restent chiffrés par `SECRETS_KEY`.
- Les serveurs **MCP** OAuth seul ne sont pas encore supportés : bearer token ou proxy devant le serveur (l'OAuth managé ci-dessus concerne les comptes externes, pas les connexions MCP).
