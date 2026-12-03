# CJLE BÉNIN – Évaluation en ligne : guide

## Partie 1. Mettre en ligne (une seule fois, environ 30 minutes)

Il faut trois comptes gratuits : **Supabase** (base de données), **GitHub** (stockage du code) et **Netlify** (hébergement). Décompressez d'abord le fichier ZIP sur un ordinateur.

### Étape 1. La base de données (Supabase)
1. Sur supabase.com, créez un projet. **Région : East US (Ohio)**, la même que celle des serveurs Netlify gratuits.
2. Choisissez un mot de passe de base de données long, **avec des lettres et des chiffres seulement**, et notez-le.
3. Ouvrez **SQL Editor**, collez tout le contenu du fichier `supabase/installation.sql`, puis **Run**. À faire une seule fois.
4. Cliquez sur **Connect** et copiez la chaîne **Transaction pooler** (port 6543). Remplacez `[YOUR-PASSWORD]` par votre mot de passe.

### Étape 2. Le code (GitHub)
1. Sur github.com, créez un dépôt **privé** (le code contient la banque de questions et les réponses).
2. « uploading an existing file » : glissez **le contenu** du dossier `cjle-evaluation` (fichiers et sous-dossiers), puis **Commit changes**.

### Étape 3. L'hébergement (Netlify)
1. Sur netlify.com : **Add new project** > **Import an existing project** > GitHub > votre dépôt.
2. Avant de déployer, ajoutez deux variables d'environnement :
   - `DATABASE_URL` : la chaîne copiée à l'étape 1 ;
   - `SETUP_KEY` : une phrase secrète de 12 caractères au moins, que vous inventez.
3. Cliquez sur **Deploy**. Netlify vous donne le lien public, par exemple `https://cjle-evaluation.netlify.app`.

### Étape 4. Votre compte formateur
1. Ouvrez **votre-lien/formateur**.
2. Saisissez la clé d'installation (`SETUP_KEY`), puis choisissez votre identifiant et votre mot de passe.
3. Les 100 codes sont créés automatiquement.

Faites-le **immédiatement** après le déploiement.

## Partie 2. Préparer l'évaluation
1. **Paramètres** : téléversez le logo officiel du CJLE.
2. **Questions** : une sélection de 25 questions sur 20 points est déjà cochée (10 Vrai/Faux à 0,5 ; 10 QCM à 1 ; 5 réponses courtes à 1). La banque en contient 82. Cochez, modifiez, ajoutez, ou utilisez « Composition automatique ».
3. **Aperçu**, puis **Publier**. La publication est refusée si le total n'est pas 20. **Après toute modification, publiez à nouveau.**
4. **Paramètres** : conseil, choisissez « corrigé après clôture ». Sinon un apprenant qui finit tôt peut transmettre les réponses aux autres. Quand tous ont terminé, cochez « Évaluation clôturée ».
5. **Codes** : téléchargez ou imprimez la liste. Remettez à chacun son code, en privé. « Attribuer » permet d'inscrire à l'avance le nom du titulaire (recommandé).

## Partie 3. Consignes à lire aux apprenants
- Un seul code, une seule tentative, 45 minutes.
- Charger le téléphone, activer « Ne pas déranger » (un appel peut provoquer un abandon), allonger la mise en veille de l'écran à 5 minutes ou plus.
- Ne pas actualiser, fermer, revenir en arrière, ouvrir un autre onglet ou une autre application.
- Internet coupé : **rester sur la page**. Ne surtout pas actualiser.
- Utiliser Chrome, pas le navigateur intégré à WhatsApp ou Facebook.

## Partie 4. Le jour de l'évaluation
- **Tableau de bord** et **Suivi** s'actualisent seuls toutes les 6 secondes. Les abandons sont en rouge.
- **Changer d'appareil** : téléphone en panne pendant l'épreuve. Le chronomètre continue.
- **Rouvrir** : abandon injustifié (appel, batterie). Vous accordez de 1 à 45 minutes.
- **Réinitialiser** (onglet Codes) : efface l'identité et la tentative. Une copie reste dans l'historique.
- Chaque intervention exige un motif et est enregistrée.

## Partie 5. Après l'évaluation
1. **Suivi** > « Voir » : validez les réponses courtes marquées « À vérifier ». Tant qu'il en reste, le résultat est « provisoire ».
2. **Réclamations** : répondez, et modifiez la note si c'est justifié.
3. **Exporter CSV** (s'ouvre dans Excel) et **Imprimer**.

## Ce que la protection anti-fraude fait, et ne fait pas

| Situation | Effet |
|---|---|
| Actualiser, fermer l'onglet ou le navigateur, aller sur une autre page | Soumission pour abandon. Si le signal ne part pas, l'abandon est constaté à la réouverture |
| Bouton retour | Confirmation, puis abandon s'il quitte |
| Autre onglet, autre application, écran éteint plus de 5 s (réglable) | Abandon |
| Internet coupé, page restée ouverte | Pas d'abandon, le temps continue |
| Même code sur un deuxième appareil | Refusé |

**Limites à connaître. Aucun site web ne peut les supprimer :**
- un **deuxième téléphone**, un livre ou une autre personne ne sont pas détectables ;
- l'écran partagé et les fenêtres flottantes d'Android peuvent ne pas être détectés ;
- un utilisateur très technique peut bloquer les signaux envoyés par son navigateur ;
- un appel, une batterie vide ou un téléphone qui recharge la page seul peuvent produire un abandon involontaire (d'où « Rouvrir ») ;
- si le réseau tombe exactement au moment d'une brève sortie d'écran, le serveur peut conclure à un abandon après un peu plus d'une minute ;
- des réponses données hors connexion et **non synchronisées avant la fin du temps** sont perdues.

Pour une épreuve à enjeu, ajoutez une surveillance en salle ou en visioconférence.

## Coûts et précautions
- **Netlify gratuit** : 300 crédits par mois, partagés entre tous vos sites ; chaque mise à jour en production en consomme 15. Une session de 100 apprenants en utiliserait de l'ordre de 30 à 50 (estimation). Si les crédits sont épuisés, **tous vos sites sont suspendus** : vérifiez le solde la veille.
- **Supabase gratuit** : un projet inactif environ 7 jours est mis en pause. Quelques jours avant l'examen, ouvrez le tableau de bord Supabase et la plateforme.
- Après chaque session, exportez les résultats (gardez votre propre sauvegarde).
- Données personnelles : informez les apprenants de ce qui est enregistré, et supprimez les données devenues inutiles.

## Test obligatoire avant le jour J
Sur le lien public, avec 3 ou 4 vrais téléphones Android : parcours complet, actualisation, bouton retour, passage sur WhatsApp, mode avion puis retour, même code sur deux téléphones. Ensuite, réinitialisez les codes utilisés.

## Maintenance (SQL Editor de Supabase)
Mot de passe formateur oublié (puis retournez sur /formateur) :

```sql
delete from admin_sessions; delete from admin;
```

Nouvelle promotion, **après avoir exporté les résultats** (efface apprenants, copies et codes ; les questions restent). Ensuite : onglet Codes > « Générer les 100 codes ».

```sql
delete from attempts; delete from learner_sessions; delete from codes; delete from exams;
```

## Pour un développeur
`sh tests/start-local.sh` prépare une base PostgreSQL jetable ; `npm run build`, puis démarrez l'application sur le port 3100 avec `DATABASE_URL` et `SETUP_KEY` ; lancez `npm test`. Sur une base neuve, `python3 tests/navigateur.py` teste les écrans (nécessite Playwright).
