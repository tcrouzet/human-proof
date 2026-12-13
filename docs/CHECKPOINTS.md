# Jalons d’écriture

Ouvre **Human Proof → Jalons d’écriture** depuis la palette de commandes pour afficher les jalons du coffre, ou depuis le menu d’une note pour afficher ceux de cette note. Chaque ligne affiche la période couverte et l’état de la preuve Bitcoin. Une fois la preuve vérifiée, la ligne indique aussi la date attestée et le numéro du bloc, avec un lien vers Blockstream.

En mode manuel, le bouton **Envoyer un jalon** s’active quand le journal contient une nouvelle modification et que le jalon précédent, s’il existe, a reçu sa confirmation Bitcoin. Human Proof termine les écritures déjà en attente, fige l’état que Replay reconstruit depuis le journal et envoie une empreinte du manifeste à OpenTimestamps. Un envoi exige une modification du texte depuis le dernier envoi réussi. Une modification suivie d’une annulation compte dans l’historique d’écriture.

Le premier manifeste v2 porte une empreinte de bloc précédent nulle si la note commence son historique de jalons. Pour chaque envoi suivant, Human Proof inscrit dans `previousBlockHash` le hash du bloc Bitcoin qui confirme le reçu du jalon précédent, y compris si celui-ci est au format v1. Le plugin vérifie ce reçu contre le bloc avant l’envoi. Tant que la confirmation manque, l’écriture continue et les modifications s’accumulent dans le journal. En mode automatique, la prochaine tentative reprend le journal courant à la fréquence réglée. À la réouverture du coffre, Human Proof repère aussi les notes suivies dont le journal a grandi depuis leur dernier jalon confirmé.

Lors de la confirmation du nouveau jalon, Human Proof vérifie à nouveau le reçu du prédécesseur et exige que le bloc du nouveau reçu soit de hauteur strictement supérieure. Ces deux blocs bornent la constitution du manifeste. Les heures de frappe restent celles de l’appareil. Les manifestes v1 gardent leur preuve d’origine.

Chaque jalon couvre les entrées du journal entre deux soumissions réussies. Le premier couvre les entrées depuis le début du journal. Après un échec, la tentative suivante repart du dernier état soumis avec succès et prend un nouvel instantané du journal courant.

Dans **Réglages → Human Proof → Horodatage**, choisis **Manuel** ou **Automatique**. Le mode manuel est activé par défaut. En mode automatique, Human Proof envoie un jalon par note suivie modifiée pendant la période, y compris si tu as changé de note. L’intervalle proposé est de 15 minutes. Si la connexion est indisponible, l’envoi est reporté au prochain intervalle dans la même session d’Obsidian.

Les manifestes numérotés sont rangés sous `.humanproof/.humanproof/checkpoints/`, dans un dossier au chemin de la note. Le manifeste contient le SHA-256 et la taille en octets du préfixe cumulatif du journal, l’empreinte du texte reconstruit en UTF-8 et l’empreinte du dernier manifeste soumis avec succès. À chaque nouveau jalon, Human Proof vérifie que l’ancien journal forme toujours le même préfixe du journal courant. L’heure du manifeste provient de l’appareil.

## Horodatage indépendant

L’envoi nécessite Internet. Le client embarqué ajoute une valeur aléatoire à l’empreinte du manifeste et transmet uniquement le hachage résultant aux serveurs OpenTimestamps. Human Proof enregistre le manifeste et le reçu `.ots` après la réponse d’OpenTimestamps. La liste affiche les jalons accompagnés d’un reçu. En cas d’échec, **Envoyer un jalon** permet de réessayer. En mode automatique, Human Proof réessaie au prochain intervalle de la session.

Le reçu initial indique qu’OpenTimestamps a reçu l’empreinte. Les serveurs regroupent les empreintes et ancrent leur engagement commun dans une transaction Bitcoin. Le texte et l’empreinte individuelle du manifeste restent hors de la blockchain.

Human Proof vérifie automatiquement les reçus à l’ouverture du coffre, après un envoi et au retour de la connexion. Tant qu’une preuve manque, il réessaie en arrière-plan toutes les 30 minutes pendant qu’Obsidian est ouvert. Le mode d’envoi choisi dans les réglages s’applique à la soumission des jalons.

Lorsque l’attestation est disponible, Human Proof vérifie le lien entre le manifeste et l’en-tête du bloc obtenu auprès de Blockstream. Il vérifie aussi que le journal, le texte reconstitué et le lien avec le jalon précédent correspondent au manifeste. La liste se met à jour après ces contrôles. Le numéro du bloc, sa date et le reçu complété sont conservés avec le jalon. Seuls le numéro et le hash du bloc sont demandés à Blockstream.

Un reçu confirmé établit l’existence du contenu lié au manifeste au plus tard à la date attestée. Plusieurs reçus et des préfixes compatibles permettent de vérifier la continuité des étapes. L’attribution d’auteur reste distincte de l’horodatage, et la date déclarée par l’appareil reste distincte de la date attestée.

## Vérification d’un export

Le fichier JSON `.humanproof` au format `human-proof-export-v1` contient le chemin déclaré de la note, le journal intégral en texte UTF-8, son SHA-256 et la liste chronologique des jalons soumis. Chaque élément conserve le texte exact du manifeste et le reçu OpenTimestamps en base64, dans sa version confirmée lorsqu’elle est disponible. Les changements de nom entre deux jalons restent possibles.

Le vérificateur reconstruit le journal, contrôle chaque préfixe et son texte, vérifie les liens entre les manifestes et recherche les en-têtes Bitcoin sur Blockstream. Il calcule la couverture à partir des reçus fournis. Le nom de la note et les heures de frappe restent déclaratifs. Un destinataire ne peut pas savoir si l’expéditeur a omis la fin d’un autre enregistrement plus long. Une incohérence d’intégrité interrompt l’ouverture. Une confirmation absente ou inaccessible laisse l’analyse et le Replay disponibles.

Depuis les sources, après `npm ci`, la commande `node scripts/verify-checkpoint.cjs "/chemin/article.humanproof"` effectue les mêmes vérifications. Le code de sortie vaut 0 si le journal fourni est entièrement couvert, 2 si une partie reste sans attestation vérifiée, et 1 si la lecture ou la vérification échoue.
