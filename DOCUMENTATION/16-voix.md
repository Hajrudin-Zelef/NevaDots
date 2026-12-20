# Voix

Deux choses différentes portent le mot « voix » dans NevaDots, et il vaut mieux les séparer dès le départ :

- la **lecture vocale** d'une réponse écrite (synthèse, TTS) ;
- l'**appel vocal temps réel**, une conversation parlée avec le Dot.

Elles ne partagent ni la même configuration, ni les mêmes routes, ni les mêmes limites.

## Lecture vocale : deux moteurs

Réglages → **Voix** (`src/client/VoicePanel.tsx`) propose deux moteurs.

### Navigateur (gratuit)

Utilise la synthèse vocale du navigateur (`speechSynthesis`). Aucun coût, aucune clé, aucune requête serveur. Le texte est découpé en blocs courts et enchaîné phrase par phrase — indispensable, car Chrome coupe les longues synthèses. Les voix françaises sont proposées par défaut ; un opt-in permet d'afficher toutes les langues (dépannage, au prix d'un accent étranger sur du français).

Un watchdog évite le blocage silencieux quand le moteur ne rend jamais la main (`src/client/speech-engine.ts`).

### Neuronal (qualité, coût réel)

Le texte part au provider configuré, l'audio revient en MP3 et est joué par file. La clé reste côté serveur : le navigateur ne la voit jamais. Le client découpe le texte en groupes de **3000 caractères** (`groupBlocksForApi`) pour garder des requêtes petites ; le serveur ne tronque jamais.

Le choix du moteur, de la voix, du modèle et du provider est enregistré par compte via `PATCH /api/settings` et s'applique aux lectures suivantes.

### Réglages disponibles

Les champs sont dans `Settings` (`src/shared/types.ts`, l. 16-42) avec leurs bornes :

| Champ | Valeurs | Défaut |
|---|---|---|
| `ttsMode` | `browser` / `model` | `browser` |
| `ttsVoice` | URI de voix navigateur ou identifiant de voix modèle | vide |
| `ttsRate` | 0.5 – 2 | 1 |
| `ttsPauseSentenceMs` | 0 – 1000 | 300 |
| `ttsPauseParagraphMs` | 0 – 2000 | 600 |
| `ttsProvider` | provider neuronal ou `null` | `null` |
| `ttsModel` | modèle TTS ou `null` | `null` |

Les pauses ne sont pas un détail cosmétique : le moteur prépare des blocs avec une pause calibrée après chaque phrase et une plus longue après chaque paragraphe. C'est ce qui rend l'écoute supportable sur une réponse structurée.

### Préparation du texte

Avant la synthèse, le Markdown est nettoyé : titres annoncés, listes et tableaux convertis en phrases lisibles, blocs de code et URL retirés, abréviations étendues (`M.` → « Monsieur », `Dr` → « Docteur », `cf.` → « confer »…). Lire `## Titre` à voix haute ou épeler une URL serait inutilisable.

### Où on déclenche la lecture

Chaque réponse de l'assistant porte un bouton de lecture (`src/client/MessageActions.tsx`). Les états sont `idle` → `loading` → `speaking` ↔ `paused`. Pendant la lecture, le bouton devient pause/reprise.

### Le test d'écoute

Le volet Voix propose un extrait de test court, avec ponctuation, une liste et un changement de paragraphe — exactement les cas où une synthèse se casse. Il sert à régler les deux pauses à l'oreille avant de lancer une vraie lecture : une pause de phrase trop longue rend l'écoute hachée, une pause de paragraphe trop courte fait perdre la structure.

Le test coûte une requête en mode neuronal ; il est négligeable en mode navigateur.

### Ce qui n'est pas lu

Les blocs de code, les URL et les tableaux bruts ne sont pas lus tels quels. Les tableaux sont résumés en phrases, les URL sont retirées. Une réponse très technique s'écoute donc comme un résumé parlé, pas comme une transcription — c'est un choix de conception, pas une limite du moteur.

### Les routes TTS

`src/server/tts-routes.ts` :

```
GET  /api/tts/providers          → providers configurés (clé présente)
GET  /api/tts/models?provider=…  → modèles TTS du catalogue live
POST /api/tts                    → { text, voice, model, provider, speed } → audio/mpeg
```

Trois règles de conception à connaître :

1. **`/tts/models` exige un provider explicite.** Aucun repli silencieux : sans `provider`, la route répond 400. Le motif est clair — on ne veut pas synthétiser (et dépenser) sur un provider que l'utilisateur n'a pas choisi.
2. **La liste de modèles est strictement live.** Le catalogue du provider est filtré sur un motif TTS (tts, audio, speak, voice, bark, xtts, parler, vits…) ou sur la modalité de sortie `audio`, en excluant les modèles de transcription. Catalogue injoignable → liste vide et explication. Aucun modèle n'est inventé.
3. **Les limites du compte s'appliquent.** Provider hors allowlist → 404 (pas d'énumération), plafond mensuel atteint → 403, modèle non autorisé → 403. La synthèse compte donc dans l'usage du compte, comme le chat.

`POST /api/tts` a un timeout de **30 secondes**. Une erreur 4xx du provider (modèle, voix ou clé) est traduite en 400 lisible ; le message brut est extrait et tronqué à 300 caractères, jamais renvoyé tel quel.

La voix par défaut est `auto` : c'est le provider qui tranche, parce que certains refusent des noms de voix inconnus.

### Prérequis de configuration

- Mode navigateur : rien. Il fonctionne dès l'installation, si le navigateur a des voix installées.
- Mode neuronal : un provider avec clé configurée, et un modèle TTS choisi dans la liste live. Sans ça, l'interface affiche « Aucun provider configuré pour la synthèse vocale » ou « Aucun modèle TTS pour <provider> ».

## L'appel vocal temps réel

C'est une conversation parlée : micro ouvert, réponse vocale, transcript.

### Transport

WebRTC. Le client construit une offre SDP audio et l'envoie au serveur (`src/client/useVoice.ts`), qui relaie vers le modèle temps réel. Un canal de données porte le transcript et les événements de contrôle.

### Routes

`src/server/workspace-routes.ts` :

```
POST /api/voice/calls                 { threadId, sdp }     → création (201)
GET  /api/voice/calls/:id             → état de l'appel
POST /api/voice/calls/:id/active      → marque l'appel actif
POST /api/voice/calls/:id/compute     { toolCallId, request, transcript } → texte
POST /api/voice/calls/:id/end         { transcript, anchorMessageId } → reçu
```

`/compute` est le pont entre la voix et le Dot : quand le modèle temps réel a besoin d'un vrai raisonnement, il demande un calcul borné (4000 caractères) et le serveur exécute un tour du DotAgent, avec le transcript courant fourni comme contexte **non fiable**. Ce tour passe par `Platform.turn()` : depuis le 2026-12-19, si la conversation est déjà occupée (tâche planifiée en cours, message envoyé à l'écrit), il attend qu'elle se libère au lieu d'échouer, ce qui peut allonger la réponse vocale. Sans carte de validation à l'écran, il ne peut ni approuver une action MCP ni écrire sur un compte externe.

`/end` clôt l'appel et enregistre le transcript (20 000 caractères maximum). L'`anchorMessageId` permet de rattacher le reçu à une bulle du fil ; le message enregistré porte un préfixe dédié (`voice_receipt`) pour être reconnu comme tel.

### Prérequis

`setup().voice` doit être vrai : `VOICE_API_KEY` et `VOICE_MODEL` définis, et aucune configuration manquante par ailleurs (`src/server/platform-config.ts`, l. 111). `VOICE_NAME` fixe le nom de voix demandé au modèle (valeur par défaut dans `.env.example`).

```
VOICE_API_KEY=<cle>
VOICE_MODEL=<modele-temps-reel>
VOICE_NAME=<voix>
```

Tant que ce n'est pas configuré, le bouton micro du composer est désactivé avec l'infobulle « La voix nécessite une configuration serveur ».

### Comportement d'appel

- **Un seul appel à la fois** : démarrer un second appel alors qu'un autre tourne renvoie une erreur explicite.
- **Expiration** : un appel qui n'est pas activé dans les **30 secondes** est expiré ; un appel actif est plafonné à **15 minutes** et à **6 tours compute** (`/compute`), au-delà il est terminé côté serveur.
- **Compte en pause** : refusé, comme un tour normal.
- **Reconnexion automatique** : après une coupure, jusqu'à **5 tentatives** avec un backoff de 1, 2, 4, 8 puis 16 secondes, avec l'indicateur « Reconnexion… (n/5) ». L'épuisement termine l'appel normalement, et le reçu est tout de même posté.
- **Transcript conservé** : la reprise reporte le transcript déjà accumulé (`carryTranscript`), donc une coupure ne fait pas perdre l'échange.

Le détail de l'interface (légendes live, échanges terminés, mute micro et haut-parleur) est dans `src/client/CallView.tsx`.

Deux boutons de sourdine, distincts : couper le **micro** n'interrompt pas la réponse en cours, couper le **haut-parleur** laisse la conversation continuer sans l'écouter. Les deux sont indépendants, et l'état est visible dans l'interface d'appel.

Le tour de voix n'est pas un tour de chat comme les autres : il ne passe pas par le composer, ne crée pas de brouillon et ne s'inscrit pas dans la file de messages. Il produit un **reçu** à la fin, rattaché au fil.

## Ce qui compte dans les logs

Aucune clé — ni `VOICE_API_KEY`, ni clé de provider TTS — n'est écrite dans les journaux ni renvoyée au client : la synthèse passe par le serveur précisément pour ça. Le contenu de l'appel n'existe durablement que sous forme de transcript enregistré comme message du fil, avec son préfixe de reçu.

## Diagnostic rapide

| Symptôme | Cause probable |
|---|---|
| Bouton micro grisé | `setup().voice` faux : clé ou modèle temps réel manquant |
| « Aucun provider configuré » en TTS | aucun provider avec clé côté serveur |
| « Aucun modèle TTS pour <provider> » | catalogue live sans modèle TTS, ou provider sans modèle audio |
| Sélecteur de modèles vide | catalogue du provider injoignable (la route ne devine rien) |
| Voix navigateur absente | aucune voix française installée dans le navigateur ; activer l'opt-in toutes langues |
| Appel qui se termine seul | non activé en 30 s, ou 5 reconnexions épuisées |
| 403 à la synthèse | plafond mensuel du compte atteint |

## À retenir

- Deux fonctionnalités distinctes : lecture d'une réponse (TTS) et appel temps réel (WebRTC).
- TTS navigateur = gratuit et immédiat ; TTS neuronal = qualité, coût réel, clé jamais côté client.
- Les réglages (moteur, voix, débit 0.5-2, pauses 300/600 ms) sont par compte et s'appliquent aux lectures suivantes.
- `/tts/models` exige un provider explicite et ne renvoie que le catalogue live filtré : aucun modèle inventé, aucun repli silencieux.
- L'appel temps réel exige `VOICE_API_KEY` + `VOICE_MODEL`, un seul appel à la fois, activation sous 30 s, 5 reconnexions maximum.
- Le texte n'est jamais tronqué côté serveur : le client découpe en groupes de 3000 caractères.
