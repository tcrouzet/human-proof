# Consignes du projet

Ce projet est le plugin Obsidian Human Proof.

Les sources du plugin sont dans `plugin/`. Les tests et outils sont dans `scripts/`. Le dossier `_doc/` reste local et ne doit pas être publié.

Obsidian Toolbox a une source unique dans `/Users/tcrouzet/Documents/python/obsidian-toolbox`, remplaçable par la variable `OBSIDIAN_TOOLBOX`. `npm run build` et `npm run dev` lancent `scripts/toolbox.cjs` pour copier les modules utilisés, leurs dépendances et leur licence dans `plugin/obsidian-toolbox/`, avec l’inventaire `scripts/toolbox.json`. Ces fichiers générés sont versionnés. Sans le dépôt source, notamment en CI, le build vérifie et utilise la copie embarquée.

Ne jamais modifier manuellement `plugin/obsidian-toolbox/` ni son inventaire. Une évolution générique doit être faite dans le dépôt source Toolbox, puis synchronisée et compilée. Ne pas modifier ce dépôt externe sans instruction explicite de l’utilisateur ; les adaptations propres à Human Proof restent dans ses sources. Le sélecteur de dossier partagé est réutilisé sans modification.

Avant de modifier une intégration Toolbox, lire l’API réelle du composant et les appels des plugins existants, puis vérifier les paramètres transmis. Ne jamais contourner un comportement Toolbox par une surcharge de son rendu, une manipulation du DOM, du CSS ou une copie locale de son implémentation. Si les paramètres disponibles ne couvrent pas le besoin, proposer une correction du composant dans le dépôt source partagé, puis synchroniser et compiler après autorisation. Si la source est inaccessible en écriture, signaler le blocage sans ajouter de contournement dans Human Proof. Une compilation réussie ne prouve pas qu’une interaction fonctionne dans Obsidian ; indiquer explicitement ce qui reste à vérifier dans l’application.

L’enregistrement utilise les transactions publiques CodeMirror et le `DataAdapter` d’Obsidian. Aucune écriture disque, conversion du document entier, sérialisation JSON ou requête réseau dans le traitement normal d’une frappe. Les notes et leur frontmatter ne doivent jamais être modifiés par l’enregistreur. Le format de capture et ses limites sont décrits dans `docs/FORMAT.md` ; tout changement du format doit conserver les historiques existants. Les journaux contiennent aussi les textes effacés et ne sont jamais publiés automatiquement.

Après toute génération ou modification du code, exécuter `./build.sh` avant de terminer. Si la compilation échoue, corriger le problème ou signaler précisément le blocage ; ne pas annoncer la tâche terminée sans compilation réussie.
