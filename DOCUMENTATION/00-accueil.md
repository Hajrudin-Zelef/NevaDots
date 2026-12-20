# Documentation NevaDots

NevaDots est un agent personnel **auto-hébergé** : un fork d'OpenDots qui remplace le runtime hébergé de CopilotKit par un moteur SSE + SQLite tournant sur votre serveur. Vous gardez vos conversations, vos clés et vos modèles.

Cette documentation décrit **NevaDots tel qu'il fonctionne réellement**, pas l'amont. Chaque affirmation technique est vérifiée dans le code du dépôt.

---

## Par où commencer

| Vous êtes… | Lisez |
| --- | --- |
| Curieux, vous voulez comprendre le projet | [Genèse](01-genese.md) → [Concepts](02-concepts.md) |
| Pressé de l'installer | [Prérequis](05-prerequis.md) → [Installation](06-installation.md) |
| En train de le déployer en prod | [Configuration](07-configuration.md) → [systemd](23-deploiement-systemd.md) ou [Docker](24-deploiement-docker.md) |
| Dev qui reprend le code | [Architecture](03-architecture.md) → [Tour du dépôt](04-tour-du-repo.md) |
| En panne | [Dépannage](25-depannage.md) → [FAQ](26-faq.md) |

---

## Sommaire complet

### Comprendre

- [01 — Genèse](01-genese.md) — pourquoi NevaDots existe, ce qui a été remplacé.
- [02 — Concepts](02-concepts.md) — Dot, Espace, tour, outil, approbation, mémoire.
- [03 — Architecture](03-architecture.md) — les quatre domaines, le flux d'un tour, la persistance.
- [04 — Tour du dépôt](04-tour-du-repo.md) — arborescence et « où toucher quoi ».
- [28 — Glossaire](28-glossaire.md) — tous les termes, utilisable seul.

### Installer et configurer

- [05 — Prérequis](05-prerequis.md) — matériel, OS, Node, ports, réseau.
- [06 — Installation](06-installation.md) — de zéro au premier message.
- [07 — Configuration](07-configuration.md) — toutes les variables d'environnement.
- [08 — Providers LLM](08-providers-llm.md) — cloud, registre, ajout d'un provider.
- [09 — LLM local](09-llama-local.md) — llama.cpp, slot, contexte, warmup.
- [10 — LiteLLM](10-litellm.md) — passerelle d'agrégation des modèles.

### Utiliser

- [11 — Dots et Espaces](11-dots-espaces.md) — personas, modèles, budgets, appels annexes, drapeaux.
- [12 — Chat et composer](12-chat-composer.md) — boutons, lecture des réponses, pièces jointes, raccourcis.
- [13 — Outils de l'agent](13-outils-agent.md) — groupes, computer, MCP, comptes externes, approbations.
- [14 — Skills](14-skills.md) — bibliothèque locale de procédures.
- [15 — Corpus RAG](15-rag-corpus.md) — injecter de la connaissance documentaire.
- [16 — Voix](16-voix.md) — lecture des réponses et appel vocal.
- [17 — Tâches planifiées](17-taches-planifiees.md) — cron, reprise, statuts.

### Exploiter

- [18 — Comptes et OAuth](18-comptes-oauth.md) — multi-utilisateurs, comptes externes.
- [19 — Coûts et observabilité](19-couts-observabilite.md) — prix, plafonds, panneau usage.
- [20 — Sécurité](20-securite.md) — auth, chiffrement, SSRF, pare-feu des ordinateurs, durcissement.
- [21 — Sauvegarde](21-sauvegarde.md) — quoi sauvegarder, comment restaurer.
- [22 — Mise à jour](22-mise-a-jour.md) — migrations, build, restart, rollback.
- [23 — Déploiement systemd](23-deploiement-systemd.md) — unités, journald, restart.
- [24 — Déploiement Docker](24-deploiement-docker.md) — compose, volumes, proxy.

### S'en sortir

- [25 — Dépannage](25-depannage.md) — symptôme → cause → correctif.
- [26 — FAQ](26-faq.md) — questions fréquentes, réponses honnêtes.
- [27 — Astuces de performance](27-astuces-perf.md) — pré-remplissage, cache, matériel.

---

## Conventions de cette documentation

- **Aucun secret.** Les valeurs sensibles sont toujours notées `<...>`. Les chemins cités sont ceux du dépôt, pas ceux d'une machine particulière.
- **Vérifié, pas supposé.** Les affirmations renvoient au fichier source. Les mesures sont annoncées comme telles, avec le matériel utilisé.
- **Version.** Cette documentation décrit le dépôt tel qu'il est au moment de sa rédaction ; dernière mise à jour complète le 2026-12-20, sur le commit `59c90af` de la branche `Dots-V4` (questions de suivi, préchauffage RAG, ancrage fil+notes, règles d'émojis, rejet des résumés tronqués, appels annexes étendus, documentation re-vérifiée contre le code). Les mentions datées signalent les changements correspondants. Avant une mise à jour, relevez votre commit (`git log -1 --oneline`) : en cas de doute, le code fait foi.

## Licence

NevaDots est distribué sous licence MIT, comme OpenDots. Voir `LICENSE` à la racine du dépôt.

## À retenir

- 29 chapitres, de la genèse au dépannage, tous vérifiés contre le code.
- Trois chemins de lecture : comprendre, installer, exploiter.
- Aucune valeur sensible : tout est en `<placeholder>`.
- Le code fait foi en cas de divergence avec cette documentation.
- Les écarts constatés dans la documentation d'origine sont signalés dans les chapitres concernés.
