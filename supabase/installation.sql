begin;
-- CJLE BÉNIN - ÉVALUATION EN LIGNE : structure de la base de données
create table settings (key text primary key, value jsonb not null);

create table admin (
  id int primary key default 1 check (id = 1),
  username text not null, pass_hash text not null,
  created_at timestamptz not null default now());
create table admin_sessions (token_hash text primary key, expires_at timestamptz not null);

create table codes (
  id serial primary key,
  code text not null unique,
  nom text, prenom text, nom_norm text, prenom_norm text,
  bound_at timestamptz,
  created_at timestamptz not null default now());
create table learner_sessions (
  token_hash text primary key,
  code_id int not null references codes(id) on delete cascade,
  created_at timestamptz not null default now());

create table questions (
  id serial primary key,
  bloc text not null check (bloc in ('vf','qcm','court')),
  theme text not null default 'Généralités',
  texte text not null,
  options jsonb not null default '[]',
  reponse jsonb not null,
  points numeric(5,2) not null check (points > 0 and points <= 20),
  explication text not null default '',
  active boolean not null default false,
  position int not null default 0);

create table exams (
  id serial primary key,
  published_at timestamptz not null default now(),
  questions jsonb not null,
  is_current boolean not null default true);

create table attempts (
  id serial primary key,
  code_id int not null unique references codes(id),   -- une seule tentative par code
  exam_id int not null references exams(id),
  status text not null default 'en_cours'
    check (status in ('en_cours','soumis_normal','soumis_abandon','soumis_temps')),
  started_at timestamptz not null default now(),
  deadline timestamptz not null,
  submitted_at timestamptz,
  instance_id text,          -- page d'examen ouverte
  device_hash text,          -- appareil autorisé
  hidden_since timestamptz,  -- page passée en arrière-plan
  score numeric(5,2),
  bloc_scores jsonb,
  provisional boolean not null default false,
  observation text not null default '',
  reason text not null default '');

create table answers (
  attempt_id int not null references attempts(id) on delete cascade,
  question_id int not null,
  response text,
  points numeric(5,2),
  needs_review boolean not null default false,
  updated_at timestamptz not null default now(),
  primary key (attempt_id, question_id));

create table complaints (
  id serial primary key,
  attempt_id int not null references attempts(id) on delete cascade,
  question_id int not null,
  contested text not null default '',
  motif text not null,
  created_at timestamptz not null default now(),
  status text not null default 'ouverte' check (status in ('ouverte','acceptee','rejetee')),
  reply text not null default '',
  replied_at timestamptz);

create table audit (
  id serial primary key,
  at timestamptz not null default now(),
  actor text not null, action text not null,
  details jsonb not null default '{}');

create table login_failures (ip text not null, at timestamptz not null default now());
create index on login_failures (ip, at);

-- Protection : une réponse validée ne peut plus changer
create function protect_answers() returns trigger language plpgsql as $$
declare s text;
begin
  select status into s from attempts where id = new.attempt_id;
  if s <> 'en_cours' and (tg_op = 'INSERT' or new.response is distinct from old.response) then
    raise exception 'Réponses verrouillées : évaluation terminée';
  end if;
  return new;
end $$;
create trigger answers_locked before insert or update on answers
  for each row execute function protect_answers();

-- Protection : une session terminée ne redevient active que par intervention du formateur
create function protect_attempts() returns trigger language plpgsql as $$
begin
  if old.status <> 'en_cours' and new.status is distinct from old.status
     and coalesce(current_setting('app.intervention', true), '') <> 'oui' then
    raise exception 'Statut verrouillé : évaluation terminée';
  end if;
  return new;
end $$;
create trigger attempts_locked before update on attempts
  for each row execute function protect_attempts();

-- Aucun accès public direct : RLS activée sans aucune politique.
-- Seul le serveur de l'application (connexion privée) lit et écrit.
do $$
declare t text;
begin
  foreach t in array array['settings','admin','admin_sessions','codes','learner_sessions','questions',
    'exams','attempts','answers','complaints','audit','login_failures'] loop
    execute format('alter table %I enable row level security', t);
    if exists (select 1 from pg_roles where rolname = 'anon') then
      execute format('revoke all on %I from anon, authenticated', t);
    end if;
  end loop;
end $$;

insert into settings values
  ('duration_min', '45'),
  ('away_tolerance_s', '5'),
  ('correction_mode', '"immediat"'),
  ('correction_released', 'false');

-- Banque de questions
insert into questions (bloc,theme,texte,options,reponse,points,explication,active,position) values
('vf','Généralités','L''informatique est la science du traitement automatique de l''information.','[]','{"value":true}',0.5,'Le mot vient de « information » et « automatique ».',true,1),
('vf','Généralités','Un ordinateur peut recevoir, traiter, conserver et restituer des informations.','[]','{"value":true}',0.5,'Ce sont ses quatre fonctions principales.',true,2),
('vf','Généralités','Le clavier est un périphérique de sortie.','[]','{"value":false}',0.5,'Le clavier est un périphérique d''entrée : il envoie des informations à l''ordinateur.',true,3),
('vf','Généralités','L''écran (moniteur) ordinaire, non tactile, est un périphérique de sortie.','[]','{"value":true}',0.5,'Il affiche les résultats.',false,4),
('vf','Généralités','La souris est un périphérique d''entrée.','[]','{"value":true}',0.5,'Elle sert à envoyer des commandes à l''ordinateur.',false,5),
('vf','Généralités','L''imprimante est un périphérique d''entrée.','[]','{"value":false}',0.5,'L''imprimante est un périphérique de sortie.',false,6),
('vf','Généralités','Un logiciel est un élément de l''ordinateur que l''on peut toucher avec la main.','[]','{"value":false}',0.5,'Ce que l''on peut toucher est le matériel ; le logiciel est un programme.',false,7),
('vf','Généralités','Windows est un système d''exploitation.','[]','{"value":true}',0.5,'Il gère le matériel et permet d''utiliser les autres logiciels.',false,8),
('vf','Généralités','Le processeur exécute les instructions des programmes.','[]','{"value":true}',0.5,'On le considère comme le cerveau de l''ordinateur.',false,9),
('vf','Généralités','Le contenu de la mémoire vive (RAM) est conservé quand on éteint l''ordinateur.','[]','{"value":false}',0.5,'La RAM est une mémoire temporaire : elle se vide à l''extinction.',false,10),
('vf','Généralités','Un disque dur permet de conserver des fichiers de façon durable.','[]','{"value":true}',0.5,'C''est un support de stockage.',false,11),
('vf','Généralités','Un dossier peut contenir des fichiers et d''autres dossiers.','[]','{"value":true}',0.5,'Les dossiers servent à organiser les fichiers.',false,12),
('vf','Word','Microsoft Word est un logiciel de traitement de texte.','[]','{"value":true}',0.5,'Il sert à saisir et mettre en forme des documents.',true,13),
('vf','Word','Le raccourci Ctrl + S permet d''enregistrer un document.','[]','{"value":true}',0.5,'S vient de l''anglais « Save ».',true,14),
('vf','Word','Dans Word, il est impossible d''insérer une image dans un document.','[]','{"value":false}',0.5,'L''onglet Insertion permet d''ajouter des images.',true,15),
('vf','Word','Dans Word, on peut changer la couleur du texte sélectionné.','[]','{"value":true}',0.5,'On utilise l''outil Couleur de police.',false,16),
('vf','Word','L''interligne désigne l''espace entre les lignes d''un texte.','[]','{"value":true}',0.5,'Il se règle dans les options de paragraphe.',false,17),
('vf','Word','L''orientation Paysage place la feuille dans le sens de la hauteur.','[]','{"value":false}',0.5,'Paysage = sens de la largeur ; Portrait = sens de la hauteur.',false,18),
('vf','Word','Dans Word, on peut insérer un tableau avec des lignes et des colonnes.','[]','{"value":true}',0.5,'Onglet Insertion, puis Tableau.',false,19),
('vf','Excel','Microsoft Excel est un tableur.','[]','{"value":true}',0.5,'Il sert à faire des tableaux et des calculs.',true,20),
('vf','Excel','Dans Excel, une cellule est l''intersection d''une ligne et d''une colonne.','[]','{"value":true}',0.5,'Exemple : B3 est dans la colonne B, ligne 3.',true,21),
('vf','Excel','Dans Excel, les colonnes sont habituellement repérées par des lettres.','[]','{"value":true}',0.5,'Les lignes sont repérées par des chiffres.',false,22),
('vf','Excel','Dans Excel, une formule commence par le signe =.','[]','{"value":true}',0.5,'Exemple : =A1+A2.',false,23),
('vf','Excel','La formule =A1-A2 additionne les cellules A1 et A2.','[]','{"value":false}',0.5,'Elle soustrait A2 de A1.',false,24),
('vf','Excel','La fonction MOYENNE calcule la somme de plusieurs nombres sans la diviser.','[]','{"value":false}',0.5,'Elle calcule la somme puis divise par le nombre de valeurs.',false,25),
('vf','Excel','Excel permet de créer des graphiques à partir de données.','[]','{"value":true}',0.5,'Onglet Insertion, groupe Graphiques.',false,26),
('vf','Excel','Un classeur Excel peut contenir plusieurs feuilles de calcul.','[]','{"value":true}',0.5,'Les feuilles apparaissent en onglets en bas de la fenêtre.',false,27),
('vf','PowerPoint','PowerPoint sert à créer des présentations sous forme de diapositives.','[]','{"value":true}',0.5,'C''est un logiciel de présentation.',true,28),
('vf','PowerPoint','On peut insérer des images et du texte dans une diapositive.','[]','{"value":true}',0.5,'Par les zones de texte et l''onglet Insertion.',true,29),
('vf','PowerPoint','Une transition est l''effet visuel appliqué au passage d''une diapositive à une autre.','[]','{"value":true}',0.5,'Elle se règle dans l''onglet Transitions.',false,30),
('vf','PowerPoint','Une animation s''applique à un objet d''une diapositive, comme un texte ou une image.','[]','{"value":true}',0.5,'Elle se règle dans l''onglet Animations.',false,31),
('vf','PowerPoint','Dans PowerPoint, la touche F5 lance le diaporama depuis la première diapositive.','[]','{"value":true}',0.5,'Sur certains ordinateurs portables, il faut aussi appuyer sur Fn.',false,32),
('vf','PowerPoint','Une présentation PowerPoint ne peut contenir qu''une seule diapositive.','[]','{"value":false}',0.5,'Elle peut en contenir autant que nécessaire.',false,33),
('qcm','Généralités','Lequel de ces éléments est un périphérique d''entrée ?','["L''imprimante","Le clavier","Le haut-parleur","Le vidéoprojecteur"]','{"index":1}',1,'Le clavier envoie des données à l''ordinateur.',true,34),
('qcm','Généralités','Lequel de ces éléments est un périphérique de sortie ?','["L''imprimante","La souris","Le microphone","Le scanner"]','{"index":0}',1,'L''imprimante restitue l''information sur papier.',true,35),
('qcm','Généralités','Quel composant est souvent appelé le « cerveau » de l''ordinateur ?','["Le disque dur","L''écran","Le clavier","Le processeur"]','{"index":3}',1,'Le processeur exécute les calculs et les instructions.',true,36),
('qcm','Généralités','Lequel de ces éléments est un logiciel ?','["La souris","Le disque dur","Microsoft Word","L''écran"]','{"index":2}',1,'Word est un programme.',false,37),
('qcm','Généralités','Quel est le rôle principal d''un système d''exploitation ?','["Imprimer uniquement des documents","Gérer le matériel et permettre l''utilisation des logiciels","Fournir l''électricité à l''ordinateur","Nettoyer l''écran"]','{"index":1}',1,'Exemples : Windows, Linux, macOS.',false,38),
('qcm','Généralités','Quelle mémoire perd son contenu à l''extinction de l''ordinateur ?','["La mémoire vive (RAM)","Le disque dur","La clé USB","La carte mémoire"]','{"index":0}',1,'La RAM est temporaire.',false,39),
('qcm','Généralités','Lequel de ces supports permet de transporter facilement des fichiers ?','["Le processeur","La mémoire vive","Le ventilateur","La clé USB"]','{"index":3}',1,'La clé USB est un stockage amovible.',false,40),
('qcm','Généralités','Quelle unité sert à mesurer la capacité de stockage ?','["Le kilogramme (kg)","Le mètre (m)","Le gigaoctet (Go)","Le volt (V)"]','{"index":2}',1,'On parle d''octets, Ko, Mo, Go, To.',false,41),
('qcm','Généralités','Quel raccourci permet de copier un élément sélectionné ?','["Ctrl + V","Ctrl + C","Ctrl + P","Ctrl + Z"]','{"index":1}',1,'Ctrl + V colle, Ctrl + P imprime, Ctrl + Z annule.',false,42),
('qcm','Généralités','Quel raccourci permet de coller un élément copié ?','["Ctrl + V","Ctrl + C","Ctrl + X","Ctrl + A"]','{"index":0}',1,'Ctrl + V colle le contenu du presse-papiers.',false,43),
('qcm','Généralités','Où va généralement un fichier supprimé du disque dur sous Windows ?','["Dans l''imprimante","Dans le clavier","Dans le Panneau de configuration","Dans la Corbeille"]','{"index":3}',1,'On peut le restaurer tant que la Corbeille n''est pas vidée.',false,44),
('qcm','Word','À quoi sert principalement Microsoft Word ?','["Retoucher des vidéos","Naviguer sur Internet","Rédiger et mettre en forme des documents","Protéger contre les virus"]','{"index":2}',1,'Word est un traitement de texte.',true,45),
('qcm','Word','Quel bouton met le texte sélectionné en gras ?','["I (Italique)","G (Gras)","S (Souligné)","Le pinceau (Reproduire la mise en forme)"]','{"index":1}',1,'En français, le bouton Gras porte la lettre G.',true,46),
('qcm','Word','Quel alignement répartit le texte entre les marges de gauche et de droite ?','["Justifié","Aligné à gauche","Centré","Aligné à droite"]','{"index":0}',1,'La justification aligne les deux bords.',true,47),
('qcm','Word','Dans quel onglet trouve-t-on les commandes pour insérer une image ?','["Affichage","Révision","Références","Insertion"]','{"index":3}',1,'Insertion > Images.',false,48),
('qcm','Word','Quel raccourci ouvre la fenêtre d''impression ?','["Ctrl + S","Ctrl + N","Ctrl + P","Ctrl + O"]','{"index":2}',1,'P vient de « Print ».',false,49),
('qcm','Word','Que permet de modifier la « police » ?','["La taille de la feuille","La forme des caractères","Le nom du fichier","La vitesse de l''ordinateur"]','{"index":1}',1,'Exemples : Arial, Calibri.',false,50),
('qcm','Word','Quel raccourci crée un nouveau document ?','["Ctrl + N","Ctrl + D","Ctrl + P","Ctrl + F"]','{"index":0}',1,'N vient de « New ».',false,51),
('qcm','Word','Où règle-t-on les marges et l''orientation de la page ?','["Dans la vérification orthographique","Dans le presse-papiers","Dans les commentaires","Dans la mise en page"]','{"index":3}',1,'Onglet Mise en page (ou Disposition).',false,52),
('qcm','Excel','À quoi sert principalement Excel ?','["Écouter de la musique","Retoucher des photos","Organiser des données et faire des calculs","Envoyer des SMS"]','{"index":2}',1,'Excel est un tableur.',true,53),
('qcm','Excel','Comment nomme-t-on la cellule située dans la colonne C, à la ligne 5 ?','["5C","C5","C-L5","L5C"]','{"index":1}',1,'On écrit la lettre de la colonne puis le numéro de ligne.',true,54),
('qcm','Excel','Quelle formule additionne les cellules A1 à A10 ?','["=SOMME(A1:A10)","=MOYENNE(A1:A10)","SOMME(A1+A10)","=A1:A10"]','{"index":0}',1,'Les deux-points désignent une plage.',false,55),
('qcm','Excel','Quelle fonction calcule la moyenne d''une série de notes ?','["SOMME","MAX","NB","MOYENNE"]','{"index":3}',1,'Exemple : =MOYENNE(B2:B20).',false,56),
('qcm','Excel','Si A1 contient 8 et A2 contient 3, que donne =A1-A2 ?','["11","24","5","-5"]','{"index":2}',1,'8 - 3 = 5.',false,57),
('qcm','Excel','Si B1, B2 et B3 contiennent 10, 12 et 14, que donne =MOYENNE(B1:B3) ?','["36","12","14","3"]','{"index":1}',1,'(10 + 12 + 14) / 3 = 12.',false,58),
('qcm','Excel','Quel signe utilise-t-on pour la multiplication dans Excel ?','["*","x","#","&"]','{"index":0}',1,'Exemple : =A1*B1.',false,59),
('qcm','Excel','Que permet un graphique dans Excel ?','["Corriger l''orthographe","Enregistrer le son","Créer un mot de passe Windows","Représenter visuellement des données"]','{"index":3}',1,'Histogramme, courbe, secteurs…',false,60),
('qcm','PowerPoint','À quoi sert principalement PowerPoint ?','["Gérer les fichiers du disque","Calculer des salaires uniquement","Créer des présentations","Naviguer sur Internet"]','{"index":2}',1,'PowerPoint crée des diapositives.',true,61),
('qcm','PowerPoint','Comment appelle-t-on une page d''une présentation PowerPoint ?','["Une cellule","Une diapositive","Un classeur","Un paragraphe"]','{"index":1}',1,'On dit aussi « diapo ».',true,62),
('qcm','PowerPoint','Quel onglet permet de définir l''effet de passage entre deux diapositives ?','["Transitions","Animations","Révision","Affichage"]','{"index":0}',1,'Les animations concernent les objets.',false,63),
('qcm','PowerPoint','Quel onglet permet de faire apparaître un texte avec un effet ?','["Transitions","Fichier","Révision","Animations"]','{"index":3}',1,'L''animation s''applique à l''objet sélectionné.',false,64),
('qcm','PowerPoint','Quelle touche permet de quitter un diaporama en cours ?','["Entrée","Tabulation","Échap","Verr. Maj"]','{"index":2}',1,'Échap termine le diaporama.',false,65),
('qcm','PowerPoint','Quelle commande ajoute une page à la présentation ?','["Nouvelle feuille de calcul","Nouvelle diapositive","Saut de cellule","Nouveau paragraphe Excel"]','{"index":1}',1,'Onglet Accueil > Nouvelle diapositive.',false,66),
('court','Généralités','Qu''est-ce que l''informatique ?','[]','{"reference":"La science du traitement automatique de l''information.","accepted":[],"keywords":[["traitement","traiter","traite"],["information","informations","données"],["automatique","automatiquement","ordinateur","machine"]],"criteria":""}',1,'Traitement automatique de l''information au moyen d''ordinateurs.',true,67),
('court','Généralités','Citez un périphérique d''entrée d''un ordinateur.','[]','{"reference":"Le clavier (ou la souris, le scanner, le microphone…)","accepted":["clavier","souris","scanner","microphone","micro","webcam","caméra","pavé tactile","manette"],"keywords":[["clavier","souris","scanner","scanneur","microphone","micro","webcam","caméra","pavé tactile","manette"]],"criteria":""}',1,'Un périphérique d''entrée envoie des données à l''ordinateur.',true,68),
('court','Généralités','Citez un périphérique de sortie d''un ordinateur.','[]','{"reference":"L''écran (ou l''imprimante, le haut-parleur, le vidéoprojecteur…)","accepted":["écran","moniteur","imprimante","haut-parleur","vidéoprojecteur","projecteur","casque","écouteurs","enceinte"],"keywords":[["écran","moniteur","imprimante","haut parleur","baffle","vidéoprojecteur","projecteur","casque","écouteurs","enceinte"]],"criteria":""}',1,'Un périphérique de sortie restitue les résultats.',false,69),
('court','Généralités','Donnez un exemple de système d''exploitation.','[]','{"reference":"Windows (ou Linux, macOS, Android, iOS)","accepted":["windows","linux","macos","mac os","android","ios","ubuntu"],"keywords":[["windows","linux","macos","mac os","android","ios","ubuntu"]],"criteria":""}',1,'Le système d''exploitation fait fonctionner l''appareil.',false,70),
('court','Généralités','Quelle est la différence entre le matériel et le logiciel ?','[]','{"reference":"Le matériel est la partie physique que l''on peut toucher ; le logiciel est un programme.","accepted":[],"keywords":[["toucher","touche","physique","physiques","palpable","tangible","visible"],["programme","programmes","application","applications","instructions","immatériel","virtuel"]],"criteria":""}',1,'Matériel = physique ; logiciel = programmes.',false,71),
('court','Généralités','À quoi sert un dossier sur un ordinateur ?','[]','{"reference":"À classer et organiser des fichiers.","accepted":[],"keywords":[["classer","ranger","organiser","regrouper","contenir","conserver","stocker","garder"],["fichier","fichiers","document","documents","données"]],"criteria":""}',1,'Un dossier range les fichiers.',false,72),
('court','Word','Quel logiciel de Microsoft utilise-t-on pour rédiger une lettre ?','[]','{"reference":"Microsoft Word","accepted":["word","microsoft word","ms word"],"keywords":[["word"]],"criteria":""}',1,'Word est le traitement de texte de Microsoft.',true,73),
('court','Word','Quel raccourci clavier permet d''enregistrer un document ?','[]','{"reference":"Ctrl + S","accepted":["ctrl s","ctrl+s","control s","contrôle s"],"keywords":[["ctrl s","control s","controle s","ctrls"]],"criteria":""}',1,'Ctrl + S enregistre.',false,74),
('court','Word','Citez les quatre alignements de paragraphe proposés par Word (au moins deux).','[]','{"reference":"À gauche, centré, à droite, justifié.","accepted":[],"keywords":[["gauche"],["droite","droit","centre","centré","justifié"]],"criteria":""}',1,'Les quatre : gauche, centré, droite, justifié.',false,75),
('court','Excel','Quelle fonction Excel permet d''additionner une plage de cellules ?','[]','{"reference":"SOMME","accepted":["somme","la somme","fonction somme","somme()","=somme"],"keywords":[["somme","sum"]],"criteria":""}',1,'Exemple : =SOMME(A1:A5).',true,76),
('court','Excel','Écrivez la formule qui additionne les cellules A1 et B1.','[]','{"reference":"=A1+B1","accepted":["=a1+b1","=b1+a1","=somme(a1:b1)","=somme(a1;b1)"],"keywords":[],"criteria":""}',1,'Une formule commence par =.',false,77),
('court','Excel','Quelle fonction Excel permet de calculer une moyenne ?','[]','{"reference":"MOYENNE","accepted":["moyenne","la moyenne","fonction moyenne","=moyenne"],"keywords":[["moyenne","average"]],"criteria":""}',1,'Exemple : =MOYENNE(A1:A5).',false,78),
('court','Excel','Comment appelle-t-on l''intersection d''une ligne et d''une colonne dans Excel ?','[]','{"reference":"Une cellule","accepted":["cellule","une cellule","la cellule"],"keywords":[["cellule","cellules"]],"criteria":""}',1,'Chaque cellule a une adresse, par exemple A1.',false,79),
('court','PowerPoint','Quel logiciel de Microsoft permet de créer des diapositives ?','[]','{"reference":"Microsoft PowerPoint","accepted":["powerpoint","power point","microsoft powerpoint"],"keywords":[["powerpoint","power point"]],"criteria":""}',1,'PowerPoint est le logiciel de présentation.',true,80),
('court','PowerPoint','Comment appelle-t-on l''effet visuel entre deux diapositives ?','[]','{"reference":"Une transition","accepted":["transition","une transition","la transition"],"keywords":[["transition","transitions"]],"criteria":""}',1,'Onglet Transitions.',false,81),
('court','PowerPoint','Quelle touche du clavier lance le diaporama depuis le début ?','[]','{"reference":"F5","accepted":["f5","la touche f5","fn f5","fn+f5"],"keywords":[["f5"]],"criteria":""}',1,'F5 lance le diaporama.',false,82);
commit;
