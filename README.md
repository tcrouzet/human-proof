# Human Proof pour Obsidian

Au premier jet, un article commence par une scène. À la relecture, l’auteur la déplace trois paragraphes plus bas, coupe une réplique et finit par supprimer la scène entière. Le lecteur de l’article publié n’en saura rien. Avec Human Proof, l’auteur peut rejouer cette séquence et, s’il a fait horodater son brouillon, montrer que cette scène figurait déjà dans une version antérieure.

Human Proof tient un journal d’écriture dans le coffre Obsidian. Tu choisis les notes à suivre. Tu peux ensuite remonter le fil des corrections, examiner la manière dont un passage a pris forme et faire dater des étapes de ce travail par le réseau Bitcoin.

## Suivre un premier brouillon

1. Dans l’explorateur de fichiers d’Obsidian, fais un clic droit sur une note Markdown et choisis **Human Proof → Suivre cette note**. Pour un projet entier, choisis **Suivre ce dossier**. Un point apparaît sur le dossier et le suivi s’étend à ses sous-dossiers. Les réglages permettent d’exclure des chemins ou des noms commençant par un préfixe, par exemple `_`.
2. Ouvre la note et écris. L’enregistrement commence à la première modification dans l’éditeur actif. Si tu reprends un brouillon déjà entamé, son contenu sert de point de départ. Le journal garde ensuite les insertions, suppressions, déplacements et annulations observés.
3. Fais un clic droit sur la note et ouvre **Human Proof → Replay**. Tu peux avancer pas à pas. Les passages qui seront effacés apparaissent barrés dès leur saisie. Si un outil remplace un mot, son texte de remplacement apparaît en rouge au moment de la correction. Lors d’une longue pause, un bouton rouge apparaît dans le texte à l’endroit de l’arrêt. Il indique la durée enregistrée. L’arrêt dure une seconde à 10× et varie en proportion inverse de la vitesse de lecture.
4. Ouvre **Human Proof → Analyse** pour lire la même séance autrement. Le graphique rapproche la longueur du brouillon et la cadence de frappe. Une chute du nombre de signes peut ainsi te ramener à la coupe d’une scène. L’analyse distingue aussi, quand le journal le permet, un passage déplacé à l’intérieur de la note d’un apport collé. Un titre d’ouvrage collé renseigne sur un geste d’édition. Son origine reste inconnue.

Le journal suit le chemin de la note dans le dossier caché `.humanproof/` à la racine du coffre. Par exemple, `Articles/Enquête.md` a pour journal `.humanproof/Articles/Enquête.jsonl`. Il conserve les formulations effacées, parfois plus sensibles que le texte publié. Après **Arrêter le suivi**, le symbole **Ⅱ** indique qu’un enregistrement est conservé. Pour un dossier, le symbole apparaît sur le dossier. Son menu **Human Proof** permet de choisir une note à exporter ou de **Reprendre le suivi**. [Détails du format de capture](docs/FORMAT.md)

## Faire dater une étape

Après une séance d’écriture, ouvre **Human Proof → Jalons d’écriture** depuis le menu de la note, puis clique sur **Envoyer un jalon**. C’est le fonctionnement manuel, activé par défaut. La ligne **En attente de Bitcoin** signifie qu’OpenTimestamps a renvoyé un reçu. Human Proof le vérifie automatiquement dès que l’attestation devient disponible. La colonne **Preuve Bitcoin** affiche alors **Vérifiée**, avec la date attestée et un lien vers le bloc public.

Pour laisser le plugin s’en charger, choisis **Automatique** dans **Réglages → Human Proof → Horodatage**. La fréquence proposée est de 15 minutes. Si tu travailles sur trois notes suivies pendant l’intervalle, chacune est prise en compte. Une note inchangée ne déclenche aucun envoi. L’enregistrement fonctionne hors ligne. L’horodatage exige une connexion.

Ces 15 minutes règlent la fréquence des tentatives. Pour une même note, le jalon suivant attend la confirmation Bitcoin du précédent. Tu peux continuer à écrire pendant ce délai. Les modifications seront incluses dans le prochain envoi réussi.

## Comment un bloc Bitcoin date un brouillon

Reprenons la scène coupée. Au premier jalon, Human Proof calcule une **empreinte** du texte et une autre du journal qui a permis de le reconstruire. Le petit fichier qui rassemble ces informations s’appelle le **manifeste**. Si quelqu’un efface du premier journal toute trace d’une réplique coupée, l’article final se lit encore mot pour mot de la même façon. Pourtant, l’empreinte du journal a changé. Le reçu d’origine permet de déceler cette réécriture du passé.

Seule une empreinte dérivée du manifeste quitte le coffre pour l’horodatage. OpenTimestamps la combine avec celles d’autres documents et inscrit le résultat commun dans une transaction Bitcoin. Le reçu conserve les opérations qui permettent de retrouver ce résultat à partir de ton manifeste. Voilà pourquoi une transaction peut dater de nombreux documents tout en gardant leur contenu privé. [Fonctionnement d’OpenTimestamps](https://opentimestamps.org/)

```mermaid
sequenceDiagram
    participant H as Human Proof
    participant O as OpenTimestamps
    participant B as Bitcoin
    H->>O: Empreinte du manifeste 1
    O->>B: Empreinte groupée inscrite dans le bloc A
    B-->>H: Empreinte publique du bloc A
    Note over H: Le manifeste 2 inclut cette empreinte
    B->>B: Chaque nouveau bloc référence le précédent
    H->>O: Empreinte du manifeste 2
    O->>B: Nouvelle empreinte groupée dans le bloc B
```

**Pourquoi faut-il deux blocs ?** Dans la blockchain Bitcoin, chaque bloc contient l’empreinte du précédent. Leur ordre est public, et l’empreinte d’un bloc est imprévisible avant sa production. Dans le schéma, Human Proof attend de vérifier le reçu du premier jalon dans le bloc A, puis inscrit l’empreinte de A dans le deuxième manifeste, avec celle du premier manifeste. Quand le reçu du deuxième jalon est vérifié dans un bloc B ultérieur, on dispose de deux bornes indépendantes de l’horloge de l’auteur. Le deuxième manifeste a pris sa forme définitive après la production de A et existait au plus tard lors de la production de B. D’autres blocs ont pu paraître entre les deux. [La chaîne de blocs Bitcoin](https://developer.bitcoin.org/devguide/block_chain.html)

**Que pourrait vérifier un lecteur ?** Avec le journal, les manifestes et leurs reçus, il pourrait reconstruire la version où figurait la scène, vérifier sa présence au premier jalon, puis retrouver sa suppression au second. Une personne qui aurait retranscrit un manuscrit papier produirait elle aussi une suite de frappes bien réelle. La chronologie permet d’étayer le récit d’une rédaction. L’identité de la personne au clavier, l’origine des idées et l’heure exacte de chaque geste restent des questions distinctes. [Vérification des jalons](docs/CHECKPOINTS.md)

## Partager un enregistrement et le vérifier

Dans le menu de la note, choisis **Human Proof → Exporter l’enregistrement**. Sur ordinateur, choisis le nom et le dossier du fichier `.humanproof`, y compris en dehors du coffre. Sur mobile, choisis une destination dans la feuille de partage du système lorsqu’elle est disponible. Transmets ce fichier au lecteur. Il contient aussi les phrases effacées et les chemins de notes inscrits dans les manifestes.

Dans son propre coffre, le lecteur fait un clic droit dans l’éditeur ou sur un élément de l’explorateur, choisit **Human Proof → Vérifier une preuve** et sélectionne le fichier `.humanproof` reçu. Sans note ouverte, il peut utiliser le bouclier du ruban ou la palette de commandes. Human Proof affiche les résultats de vérification du journal et des horodatages, puis l’analyse du processus d’écriture. Dans **Écriture**, les dates de début et de fin sont accompagnées du nombre de signes à chaque date. Le bouton **Rejouer l’écriture** démarre la lecture du journal reçu, même si la note d’origine est absente du coffre. Dans le lecteur, **Retour à l’analyse** rouvre le bilan de cette preuve.

La rubrique **Intégrité** affiche une coche verte lorsque l’horodatage Bitcoin couvre tout l’historique et une croix rouge si la vérification échoue. Si la confirmation est partielle, en attente ou indisponible, le bilan le précise. Les liens ouvrent les blocs Bitcoin correspondant aux jalons vérifiés. La consultation de ces blocs nécessite Internet.

## Installation et développement

Pour une installation manuelle, copie `main.js`, `manifest.json` et `styles.css` d’une même version dans le sous-dossier `plugins/human-proof/` du dossier de configuration de ton coffre (`.obsidian/` par défaut), puis active **Human Proof** dans les extensions communautaires d’Obsidian. L’interface suit la langue d’Obsidian et propose le français et l’anglais. [Versions publiées](https://github.com/tcrouzet/human-proof/releases)

Pour compiler depuis les sources, lance `npm ci`, puis `./build.sh`. Les sources sont dans `plugin/`, les outils dans `scripts/`. La compilation synchronise les modules partagés d’Obsidian Toolbox ou utilise leur copie embarquée si le dépôt source est absent. `npm test` lance les tests et `npm run dev` recompile pendant le développement.
