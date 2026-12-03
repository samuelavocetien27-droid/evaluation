import { db, setting, putSetting, log } from './db';
import { sweep, finalize, recompute } from './exam';
import { answerLabel, goodAnswer, throttle, failure } from './learner';
import { mention, totals, round2, Question } from './grading';
import { Refus, token, sha, hashPassword, checkPassword, newCode, normName } from './util';

const SESSION_H = 12;

async function openSession() {
  const t = token();
  await db()`insert into admin_sessions values (${sha(t)}, now() + make_interval(hours => ${SESSION_H}))`;
  return t;
}
export async function needsSetup() {
  const [r] = await db()`select 1 from admin`;
  return !r;
}
export async function setup(body: any, ip: string) {
  const key = process.env.SETUP_KEY || '';
  if (key.length < 12) throw new Refus('La variable SETUP_KEY (12 caractères minimum) n’est pas configurée sur l’hébergeur.', 500);
  await throttle('adm:' + ip, 10);
  if (sha(String(body.setupKey || '')) !== sha(key)) { await failure('adm:' + ip); throw new Refus('Clé d’installation incorrecte.', 403); }
  const username = String(body.username || '').trim();
  const password = String(body.password || '');
  if (username.length < 3 || password.length < 10) throw new Refus('Identifiant : 3 caractères minimum. Mot de passe : 10 caractères minimum.');
  const r = await db()`insert into admin (id, username, pass_hash) values (1, ${username}, ${hashPassword(password)}) on conflict do nothing returning id`;
  if (!r.length) throw new Refus('Le compte formateur existe déjà.', 409);
  await generateCodes();
  await log(db(), username, 'création du compte formateur');
  return openSession();
}
export async function adminLogin(body: any, ip: string) {
  await throttle('adm:' + ip, 10);
  const [a] = await db()`select * from admin`;
  if (!a || a.username !== String(body.username || '').trim() || !checkPassword(String(body.password || ''), a.pass_hash)) {
    await failure('adm:' + ip);
    throw new Refus('Identifiant ou mot de passe incorrect.', 403);
  }
  await log(db(), a.username, 'connexion formateur');
  return openSession();
}
export async function requireAdmin(t?: string) {
  const [r] = t ? await db()`select a.username from admin_sessions s, admin a where s.token_hash = ${sha(t)} and s.expires_at > now()` : [];
  if (!r) throw new Refus('Accès réservé au formateur.', 401);
  return r.username as string;
}
export const adminLogout = (t: string) => db()`delete from admin_sessions where token_hash = ${sha(t)}`;

export async function generateCodes() {
  const sql = db();
  await sql.begin(async (tx: any) => {
    await tx`select pg_advisory_xact_lock(4242)`;
    let [{ n }] = await tx`select count(*)::int as n from codes`;
    while (n < 100) {
      const r = await tx`insert into codes (code) values (${newCode()}) on conflict do nothing returning id`;
      n += r.length;
    }
  });
}

const listQuery = (sql: any) => sql`
  select c.id as code_id, c.code, c.nom, c.prenom, c.bound_at, a.id as attempt_id,
    coalesce(a.status, 'non_commence') as status, a.started_at, a.submitted_at, a.score, a.provisional, a.reason, a.observation,
    a.bloc_scores, a.device_hash is null and a.status = 'en_cours' as released,
    case when a.status = 'en_cours' then greatest(0, extract(epoch from a.deadline - now()))::float end as remaining
  from codes c left join attempts a on a.code_id = c.id order by c.id`;

export async function overview() {
  await sweep();
  const sql = db();
  const rows = (await listQuery(sql)).map((r: any) => ({ ...r, mention: r.score === null ? null : mention(r.score) }));
  const done = rows.filter((r: any) => r.status.startsWith('soumis'));
  const count = (s: string) => rows.filter((r: any) => r.status === s).length;
  const [cl] = await sql`select count(*)::int as n from complaints where status = 'ouverte'`;
  const [ex] = await sql`select id, published_at from exams where is_current order by id desc limit 1`;
  return {
    rows,
    stats: {
      prevus: rows.length, commences: rows.length - count('non_commence'), termines: done.length,
      enCours: count('en_cours'), nonCommences: count('non_commence'), abandons: count('soumis_abandon'),
      normaux: count('soumis_normal'), tempsEcoule: count('soumis_temps'),
      moyenne: done.length ? round2(done.reduce((s: number, r: any) => s + r.score, 0) / done.length) : null,
      meilleure: done.length ? Math.max(...done.map((r: any) => r.score)) : null,
      admis: done.filter((r: any) => r.score >= 10).length,
      nonAdmis: done.filter((r: any) => r.score < 10).length,
      provisoires: done.filter((r: any) => r.provisional).length,
      reclamations: cl.n,
    },
    published: ex || null,
  };
}

export async function detail(attemptId: number) {
  const sql = db();
  const [a] = await sql`select a.*, c.nom, c.prenom, c.code, e.questions from attempts a
    join codes c on c.id = a.code_id join exams e on e.id = a.exam_id where a.id = ${attemptId}`;
  if (!a) throw new Refus('Résultat introuvable.', 404);
  const rows = await sql`select * from answers where attempt_id = ${attemptId}`;
  const byId = new Map<number, any>(rows.map((r: any) => [r.question_id, r]));
  const history = await sql`select at, actor, action, details from audit where details->>'attempt' = ${String(attemptId)} order by id desc`;
  const { questions, device_hash, instance_id, ...rest } = a;
  return {
    ...rest, mention: a.score === null ? null : mention(a.score), history,
    questions: questions.map((q: Question) => {
      const r = byId.get(q.id);
      return {
        id: q.id, bloc: q.bloc, texte: q.texte, reponse: answerLabel(q, r?.response ?? null), bonne: goodAnswer(q),
        criteres: q.reponse.criteria || '', gagnes: r?.points ?? null, possibles: q.points, aVerifier: !!r?.needs_review,
      };
    }),
  };
}

export async function grade(actor: string, body: any) {
  const attemptId = Number(body.attemptId), questionId = Number(body.questionId), points = Number(body.points);
  await db().begin(async (tx: any) => {
    const [a] = await tx`select a.*, e.questions from attempts a join exams e on e.id = a.exam_id where a.id = ${attemptId} for update of a`;
    if (!a || a.status === 'en_cours') throw new Refus('La note se modifie après la soumission.');
    const q = a.questions.find((x: Question) => x.id === questionId);
    if (!q || !Number.isFinite(points) || points < 0 || points > q.points) throw new Refus('Nombre de points invalide.');
    const [old] = await tx`select points from answers where attempt_id = ${attemptId} and question_id = ${questionId}`;
    await tx`update answers set points = ${points}, needs_review = false where attempt_id = ${attemptId} and question_id = ${questionId}`;
    await recompute(tx, attemptId);
    const [n] = await tx`select score from attempts where id = ${attemptId}`;
    await log(tx, actor, 'note modifiée', { attempt: attemptId, question: q.texte, avant: old?.points, apres: points,
      noteAvant: a.score, noteApres: n.score, motif: String(body.motif || '') });
  });
}

export async function observe(actor: string, body: any) {
  const id = Number(body.attemptId), text = String(body.observation || '').slice(0, 1000);
  await db()`update attempts set observation = ${text} where id = ${id}`;
  await log(db(), actor, 'observation', { attempt: id, texte: text });
}

// Interventions exceptionnelles, toujours motivées et historisées
export async function intervene(actor: string, body: any) {
  const codeId = Number(body.codeId), kind = String(body.kind), motif = String(body.motif || '').trim();
  if (motif.length < 5) throw new Refus('Indiquez le motif de l’intervention (5 caractères minimum).');
  await db().begin(async (tx: any) => {
    await tx`select set_config('app.intervention', 'oui', true)`;
    const [c] = await tx`select * from codes where id = ${codeId} for update`;
    if (!c) throw new Refus('Code introuvable.', 404);
    const [a] = await tx`select * from attempts where code_id = ${codeId} for update`;
    const answers = a ? await tx`select question_id, response, points from answers where attempt_id = ${a.id}` : [];
    const trace = { code: c.code, nom: c.nom, prenom: c.prenom, motif, attempt: a?.id,
      avant: a ? { status: a.status, score: a.score, started_at: a.started_at, answers } : null };
    if (kind === 'reset') { // efface identité et tentative (archivées dans l'historique)
      if (a) await tx`delete from attempts where id = ${a.id}`;
      await tx`delete from learner_sessions where code_id = ${codeId}`;
      await tx`update codes set nom = null, prenom = null, nom_norm = null, prenom_norm = null, bound_at = null where id = ${codeId}`;
    } else if (kind === 'release') { // autoriser la poursuite sur un autre appareil
      if (a?.status !== 'en_cours') throw new Refus('Aucune session en cours.');
      await tx`update attempts set device_hash = null, instance_id = null, hidden_since = null where id = ${a.id}`;
      await tx`delete from learner_sessions where code_id = ${codeId}`;
    } else if (kind === 'reopen') { // reprise après un abandon injustifié
      const minutes = Math.round(Number(body.minutes));
      if (!a || a.status === 'en_cours') throw new Refus('Aucune session terminée à rouvrir.');
      if (!(minutes >= 1 && minutes <= 45)) throw new Refus('Durée accordée : de 1 à 45 minutes.');
      await tx`update attempts set status = 'en_cours', deadline = now() + make_interval(mins => ${minutes}), submitted_at = null,
        device_hash = null, instance_id = null, hidden_since = null, score = null, bloc_scores = null, provisional = false, reason = '' where id = ${a.id}`;
      await tx`delete from learner_sessions where code_id = ${codeId}`;
    } else if (kind === 'submit') {
      if (a?.status !== 'en_cours') throw new Refus('Aucune session en cours.');
      await finalize(tx, a, 'soumis_normal', 'Clôturée par le formateur');
    } else throw new Refus('Action inconnue.');
    await log(tx, actor, 'intervention : ' + kind, trace);
  });
}

export async function assign(actor: string, body: any) {
  const id = Number(body.codeId);
  const nom = String(body.nom || '').trim().slice(0, 60), prenom = String(body.prenom || '').trim().slice(0, 80);
  if (!!normName(nom) !== !!normName(prenom)) throw new Refus('Renseignez le nom et le prénom (ou videz les deux).');
  const r = await db()`update codes set nom = ${nom.toUpperCase() || null}, prenom = ${prenom || null},
    nom_norm = ${normName(nom) || null}, prenom_norm = ${normName(prenom) || null}
    where id = ${id} and bound_at is null returning code`;
  if (!r.length) throw new Refus('Code déjà activé par son titulaire : utilisez « Réinitialiser ».');
  await log(db(), actor, 'attribution de code', { code: r[0].code, nom, prenom });
}

function cleanQuestion(b: any) {
  const bloc = b.bloc, texte = String(b.texte || '').trim(), points = round2(Number(b.points));
  if (!['vf', 'qcm', 'court'].includes(bloc) || !texte) throw new Refus('Bloc et intitulé obligatoires.');
  if (!(points > 0 && points <= 20)) throw new Refus('Points invalides.');
  let options: string[] = [], reponse: any;
  if (bloc === 'vf') reponse = { value: !!b.reponse?.value };
  else if (bloc === 'qcm') {
    options = (b.options || []).map((o: any) => String(o).trim()).filter(Boolean);
    const index = Number(b.reponse?.index);
    if (options.length < 2 || !(index >= 0 && index < options.length)) throw new Refus('Au moins 2 propositions et une bonne réponse.');
    reponse = { index };
  } else {
    const list = (x: any) => (Array.isArray(x) ? x : []).map((s: any) => String(s).trim()).filter(Boolean);
    reponse = { reference: String(b.reponse?.reference || '').trim(), accepted: list(b.reponse?.accepted),
      keywords: (b.reponse?.keywords || []).map(list).filter((g: string[]) => g.length), criteria: String(b.reponse?.criteria || '') };
    if (!reponse.reference) throw new Refus('Indiquez la réponse de référence.');
  }
  return { bloc, theme: String(b.theme || 'Généralités'), texte, options, reponse, points, explication: String(b.explication || ''), active: !!b.active };
}

export const listQuestions = () => db()`select * from questions order by array_position(array['vf','qcm','court'], bloc), position, id`;

export async function saveQuestion(actor: string, body: any) {
  const q = cleanQuestion(body), sql = db();
  const v = { ...q, options: sql.json(q.options), reponse: sql.json(q.reponse) };
  if (body.id) await sql`update questions set ${sql(v)} where id = ${Number(body.id)}`;
  else {
    const [m] = await sql`select coalesce(max(position), 0)::int + 1 as p from questions`;
    await sql`insert into questions ${sql({ ...v, position: m.p })}`;
  }
  await log(sql, actor, body.id ? 'question modifiée' : 'question ajoutée', { texte: q.texte });
}
export async function deleteQuestion(actor: string, id: number) {
  const r = await db()`delete from questions where id = ${id} returning texte`;
  if (r.length) await log(db(), actor, 'question supprimée', { texte: r[0].texte });
}
export async function toggleQuestion(id: number, active: boolean) {
  await db()`update questions set active = ${active} where id = ${id}`;
}
export async function moveQuestion(id: number, dir: number) {
  await db().begin(async (tx: any) => {
    const [q] = await tx`select * from questions where id = ${id}`;
    if (!q) return;
    const [o] = dir < 0
      ? await tx`select * from questions where bloc = ${q.bloc} and position < ${q.position} order by position desc limit 1`
      : await tx`select * from questions where bloc = ${q.bloc} and position > ${q.position} order by position limit 1`;
    if (!o) return;
    await tx`update questions set position = ${o.position} where id = ${q.id}`;
    await tx`update questions set position = ${q.position} where id = ${o.id}`;
  });
}

// Tire au hasard N questions par bloc et répartit exactement les points
export async function autoCompose(actor: string, body: any) {
  const blocs = ['vf', 'qcm', 'court'];
  const n = blocs.map((b) => Math.round(Number(body.nombre?.[b])));
  const pts = blocs.map((b) => Math.round(Number(body.points?.[b]) * 100));
  if (pts.reduce((a, b) => a + b, 0) !== 2000) throw new Refus('Le total des trois blocs doit être égal à 20 points.');
  await db().begin(async (tx: any) => {
    await tx`update questions set active = false`;
    for (let i = 0; i < 3; i++) {
      if (!n[i] && !pts[i]) continue;
      if (!(n[i] > 0) || pts[i] < n[i]) throw new Refus('Nombre de questions ou points incohérents.');
      const ids = await tx`select id from questions where bloc = ${blocs[i]} order by random() limit ${n[i]}`;
      if (ids.length < n[i]) throw new Refus(`Pas assez de questions dans la banque (${blocs[i]} : ${ids.length}).`);
      // répartition au quart de point quand c'est possible, sinon au centième
      const step = pts[i] % 25 === 0 && pts[i] / 25 >= n[i] ? 25 : 1;
      const units = pts[i] / step, base = Math.floor(units / n[i]), extra = units - base * n[i];
      for (let k = 0; k < ids.length; k++)
        await tx`update questions set active = true, points = ${((base + (k < extra ? 1 : 0)) * step) / 100} where id = ${ids[k].id}`;
    }
  });
  await log(db(), actor, 'composition automatique', body);
}

export async function publish(actor: string) {
  await db().begin(async (tx: any) => {
    const qs = await tx`select id, bloc, theme, texte, options, reponse, points, explication from questions where active
      order by array_position(array['vf','qcm','court'], bloc), position, id`;
    const t = totals(qs);
    if (!qs.length || t.total !== 20) throw new Refus(`Publication impossible : le total est de ${t.total} points au lieu de 20.`);
    await tx`update exams set is_current = false`;
    await tx`insert into exams (questions) values (${tx.json([...qs])})`;
    await putSetting(tx, 'correction_released', false);
    await log(tx, actor, 'publication de l’évaluation', { questions: qs.length });
  });
}

export async function getSettings() {
  const sql = db();
  const o: any = {};
  for (const k of ['away_tolerance_s', 'correction_mode', 'correction_released', 'duration_min']) o[k] = await setting(sql, k);
  return o;
}
export async function saveSettings(actor: string, b: any) {
  const sql = db();
  const tol = Math.round(Number(b.away_tolerance_s)), dur = Math.round(Number(b.duration_min));
  if (!(tol >= 0 && tol <= 60) || !(dur >= 1 && dur <= 180)) throw new Refus('Valeurs hors limites.');
  await putSetting(sql, 'away_tolerance_s', tol);
  await putSetting(sql, 'duration_min', dur);
  await putSetting(sql, 'correction_mode', b.correction_mode === 'apres_cloture' ? 'apres_cloture' : 'immediat');
  await putSetting(sql, 'correction_released', !!b.correction_released);
  await log(sql, actor, 'paramètres modifiés', b);
}
export async function saveLogo(actor: string, dataUrl: string) {
  if (!/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(dataUrl || '') || dataUrl.length > 700_000)
    throw new Refus('Image PNG, JPG ou WebP de 500 Ko maximum.');
  await putSetting(db(), 'logo', dataUrl);
  await log(db(), actor, 'logo téléversé');
}

export const listComplaints = async () => {
  const rows = await db()`select r.*, c.nom, c.prenom, c.code, e.questions from complaints r
    join attempts a on a.id = r.attempt_id join codes c on c.id = a.code_id join exams e on e.id = a.exam_id order by r.id desc`;
  return rows.map(({ questions, ...r }: any) => ({
    ...r, question: questions.find((q: Question) => q.id === r.question_id)?.texte || 'Réclamation générale',
  }));
};
export async function replyComplaint(actor: string, b: any) {
  const status = b.status === 'acceptee' ? 'acceptee' : 'rejetee';
  const r = await db()`update complaints set status = ${status}, reply = ${String(b.reply || '').slice(0, 1000)}, replied_at = now()
    where id = ${Number(b.id)} returning attempt_id`;
  if (r.length) await log(db(), actor, 'réclamation ' + status, { attempt: r[0].attempt_id, reponse: b.reply });
}
export const history = () => db()`select at, actor, action, details - 'avant' as details from audit order by id desc limit 300`;

const LABELS: any = { non_commence: 'Non commencé', en_cours: 'En cours', soumis_normal: 'Soumis normalement',
  soumis_abandon: 'Soumis automatiquement pour abandon', soumis_temps: 'Soumis automatiquement pour temps écoulé' };

export async function exportCsv(kind: string) {
  await sweep();
  const rows = await listQuery(db());
  const cell = (v: any) => {
    let s = v === null || v === undefined ? '' : String(v);
    if (/^[=+\-@\t\r]/.test(s)) s = "'" + s; // évite l'exécution de formules dans Excel
    return `"${s.replace(/"/g, '""')}"`;
  };
  const num = (v: any) => (v === null || v === undefined ? '' : String(v).replace('.', ','));
  const date = (d: any) => (d ? new Date(d).toLocaleString('fr-FR', { timeZone: 'Africa/Porto-Novo' }) : '');
  const head = kind === 'codes'
    ? ['N°', 'Nom', 'Prénom', 'Code', 'Statut']
    : ['N°', 'Nom', 'Prénom', 'Code', 'Statut', 'Début', 'Soumission', 'Vrai/Faux', 'QCM', 'Réponses courtes', 'Note /20', 'Mention', 'Provisoire', 'Motif', 'Observation'];
  const body = rows.map((r: any, i: number) => kind === 'codes'
    ? [i + 1, r.nom, r.prenom, r.code, LABELS[r.status]]
    : [i + 1, r.nom, r.prenom, r.code, LABELS[r.status], date(r.started_at), date(r.submitted_at), num(r.bloc_scores?.vf),
      num(r.bloc_scores?.qcm), num(r.bloc_scores?.court), num(r.score), r.score === null ? '' : mention(r.score),
      r.provisional ? 'Oui' : '', r.reason, r.observation]);
  return '﻿' + [head, ...body].map((l) => l.map(cell).join(';')).join('\r\n');
}
