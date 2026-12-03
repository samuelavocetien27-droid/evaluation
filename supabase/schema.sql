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
