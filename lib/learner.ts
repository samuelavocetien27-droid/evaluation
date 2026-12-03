import { db, setting, log } from './db';
import { finalize, closeIfDue, GRACE_S } from './exam';
import { mention, totals, Question } from './grading';
import { Refus, token, sha, normName } from './util';

export async function throttle(ip: string, max: number) {
  const sql = db();
  const [r] = await sql`select count(*)::int as n from login_failures where ip = ${ip} and at > now() - interval '10 minutes'`;
  if (r.n >= max) throw new Refus('Trop de tentatives. Patientez 10 minutes.', 429);
}
export const failure = (ip: string) => db()`insert into login_failures (ip) values (${ip})`;

export async function login(body: any, ip: string) {
  const sql = db();
  const nom = String(body.nom || '').trim().slice(0, 60);
  const prenom = String(body.prenom || '').trim().slice(0, 80);
  const code = String(body.code || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (!normName(nom) || !normName(prenom) || !code) throw new Refus('Renseignez le nom, le prénom et le code.');
  await throttle('app:' + ip, 60); // large : toute une salle peut partager la même adresse
  const t = token();
  const result = await sql.begin(async (tx: any) => {
    const [c] = await tx`select * from codes where replace(code, '-', '') = ${code} for update`;
    if (!c) return { error: 'Code d’accès inconnu.', count: true };
    if (c.nom_norm && (c.nom_norm !== normName(nom) || c.prenom_norm !== normName(prenom)))
      return { error: 'Ce code est attribué à une autre identité. Vérifiez votre nom et votre prénom.', count: true };
    const [a] = await tx`select * from attempts where code_id = ${c.id} for update`;
    if (a) await closeIfDue(tx, a, Number(await setting(tx, 'away_tolerance_s')));
    if (a && a.status === 'en_cours' && a.device_hash) {
      await log(tx, 'système', 'connexion refusée (session active)', { code: c.code });
      return { error: 'Une évaluation est déjà en cours avec ce code sur un autre appareil ou une autre page. Contactez votre formateur.' };
    }
    if (!c.nom_norm)
      await tx`update codes set nom = ${nom.toUpperCase()}, prenom = ${prenom}, nom_norm = ${normName(nom)},
        prenom_norm = ${normName(prenom)}, bound_at = now() where id = ${c.id}`;
    else if (!c.bound_at) await tx`update codes set bound_at = now() where id = ${c.id}`;
    await tx`insert into learner_sessions (token_hash, code_id) values (${sha(t)}, ${c.id})`;
    return { ok: true };
  });
  if ((result as any).error) {
    if ((result as any).count) await failure('app:' + ip);
    throw new Refus((result as any).error, 403);
  }
  return t;
}

async function who(sql: any, t: string | undefined) {
  if (!t) throw new Refus('Veuillez vous identifier.', 401);
  const [c] = await sql`select c.*, s.token_hash from learner_sessions s join codes c on c.id = s.code_id where s.token_hash = ${sha(t)}`;
  if (!c) throw new Refus('Veuillez vous identifier.', 401);
  return c;
}

// Ouvre une transaction avec la tentative verrouillée
async function locked<T>(t: string | undefined, fn: (tx: any, c: any, a: any) => Promise<T>): Promise<T> {
  const sql = db();
  const c = await who(sql, t);
  return sql.begin(async (tx: any) => {
    // verrou sur le code : sérialise deux démarrages simultanés (la tentative n'existe pas encore)
    await tx`select id from codes where id = ${c.id} for update`;
    const [a] = await tx`select * from attempts where code_id = ${c.id} for update`;
    if (a) await closeIfDue(tx, a, Number(await setting(tx, 'away_tolerance_s')));
    return fn(tx, c, a);
  });
}

const publicQuestion = (q: Question) => ({ id: q.id, bloc: q.bloc, texte: q.texte, options: q.options, points: q.points });
const identity = (c: any) => ({ nom: c.nom, prenom: c.prenom });

async function examView(tx: any, c: any, a: any) {
  const [e] = await tx`select questions from exams where id = ${a.exam_id}`;
  const rows = await tx`select question_id, response from answers where attempt_id = ${a.id}`;
  const [t] = await tx`select greatest(0, extract(epoch from deadline - now()))::float as remaining from attempts where id = ${a.id}`;
  return {
    phase: 'examen', ...identity(c), instance: a.instance_id, remaining: t.remaining,
    tolerance: Number(await setting(tx, 'away_tolerance_s')),
    questions: e.questions.map(publicQuestion),
    answers: Object.fromEntries(rows.map((r: any) => [r.question_id, r.response])),
  };
}

async function briefing(tx: any, c: any, resume: boolean) {
  const [e] = await tx`select questions from exams where is_current order by id desc limit 1`;
  return {
    phase: 'consignes', ...identity(c), resume,
    duration: Number(await setting(tx, 'duration_min')),
    tolerance: Number(await setting(tx, 'away_tolerance_s')),
    bareme: e ? totals(e.questions) : null,
  };
}

// Appelé à chaque chargement de la page : une page rouverte pendant l'examen vaut abandon
export async function boot(t: string | undefined) {
  return locked(t, async (tx, c, a) => {
    if (!a) return briefing(tx, c, false);
    if (a.status === 'en_cours') {
      if (!a.device_hash) return briefing(tx, c, true); // reprise autorisée par le formateur
      if (a.device_hash !== c.token_hash) return { phase: 'bloque' };
      await finalize(tx, a, 'soumis_abandon', 'Page actualisée, fermée puis rouverte');
    }
    return { phase: 'termine' };
  });
}

export async function start(t: string | undefined) {
  return locked(t, async (tx, c, a) => {
    const instance = token();
    if (!a) {
      const [e] = await tx`select id from exams where is_current order by id desc limit 1`;
      if (!e) throw new Refus('Aucune évaluation n’est publiée pour le moment.', 409);
      const minutes = Number(await setting(tx, 'duration_min'));
      [a] = await tx`insert into attempts (code_id, exam_id, deadline, instance_id, device_hash)
        values (${c.id}, ${e.id}, now() + make_interval(mins => ${minutes}), ${instance}, ${c.token_hash}) returning *`;
      await log(tx, 'système', 'début', { code: c.code });
    } else if (a.status === 'en_cours' && !a.device_hash) {
      [a] = await tx`update attempts set instance_id = ${instance}, device_hash = ${c.token_hash}, hidden_since = null
        where id = ${a.id} returning *`;
    } else throw new Refus('Ce code a déjà été utilisé. Aucune nouvelle tentative n’est possible.', 409);
    return examView(tx, c, a);
  });
}

async function store(tx: any, a: any, answers: any) {
  if (!answers || typeof answers !== 'object') return;
  const [t] = await tx`select now() <= deadline + make_interval(secs => ${GRACE_S}) as open from attempts where id = ${a.id}`;
  if (!t.open) return;
  const [e] = await tx`select questions from exams where id = ${a.exam_id}`;
  const ids = new Set(e.questions.map((q: Question) => q.id));
  const rows = Object.entries(answers)
    .filter(([id]) => ids.has(Number(id)))
    .map(([id, r]) => ({ attempt_id: a.id, question_id: Number(id), response: String(r ?? '').slice(0, 600) }));
  if (rows.length)
    await tx`insert into answers ${tx(rows)}
      on conflict (attempt_id, question_id) do update set response = excluded.response, updated_at = now()`;
}

export type Action = 'save' | 'hidden' | 'visible' | 'abandon' | 'submit';

export async function act(t: string | undefined, action: Action, body: any) {
  return locked(t, async (tx, c, a) => {
    if (!a) throw new Refus('Évaluation non commencée.', 409);
    if (a.status !== 'en_cours') return { status: a.status };
    if (!body.instance || a.instance_id !== body.instance || a.device_hash !== c.token_hash)
      throw new Refus('Cette page n’est plus autorisée pour cette évaluation.', 409);
    await store(tx, a, body.answers);
    // une page visible qui communique annule un signal "hors écran" arrivé en retard
    if (action === 'save' && body.visible === true) await tx`update attempts set hidden_since = null where id = ${a.id}`;
    if (action === 'hidden') await tx`update attempts set hidden_since = coalesce(hidden_since, now()) where id = ${a.id}`;
    if (action === 'visible') {
      const tolerance = Number(await setting(tx, 'away_tolerance_s'));
      if (Number(body.awayMs) > tolerance * 1000) await finalize(tx, a, 'soumis_abandon', 'Sortie de l’écran d’évaluation');
      else await tx`update attempts set hidden_since = null where id = ${a.id}`;
    }
    if (action === 'abandon') await finalize(tx, a, 'soumis_abandon', String(body.motif || 'Sortie de l’évaluation').slice(0, 120));
    if (action === 'submit') {
      const [x] = await tx`select now() >= deadline - interval '1 second' as over from attempts where id = ${a.id}`;
      await finalize(tx, a, x.over ? 'soumis_temps' : 'soumis_normal', x.over ? 'Temps écoulé' : '');
    }
    const [r] = await tx`select greatest(0, extract(epoch from deadline - now()))::float as remaining from attempts where id = ${a.id}`;
    return { status: a.status, remaining: r.remaining };
  });
}

export function answerLabel(q: Question, r: string | null) {
  if (r === null || r === undefined || r === '') return '';
  if (q.bloc === 'vf') return r === 'vrai' ? 'Vrai' : 'Faux';
  if (q.bloc === 'qcm') return q.options[Number(r)] ?? '';
  return r;
}
export function goodAnswer(q: Question) {
  if (q.bloc === 'vf') return q.reponse.value ? 'Vrai' : 'Faux';
  if (q.bloc === 'qcm') return q.options[q.reponse.index];
  return q.reponse.reference;
}

export async function results(t: string | undefined) {
  return locked(t, async (tx, c, a) => {
    if (!a || a.status === 'en_cours') throw new Refus('Résultats disponibles après la soumission.', 403);
    const [e] = await tx`select questions from exams where id = ${a.exam_id}`;
    const rows = await tx`select * from answers where attempt_id = ${a.id}`;
    const byId = new Map<number, any>(rows.map((r: any) => [r.question_id, r]));
    const visible = (await setting(tx, 'correction_mode')) === 'immediat' || (await setting(tx, 'correction_released'));
    const complaints = await tx`select question_id, motif, status, reply from complaints where attempt_id = ${a.id} order by id`;
    return {
      ...identity(c), status: a.status, reason: a.reason, startedAt: a.started_at,
      usedSeconds: Math.max(0, Math.round((a.submitted_at - a.started_at) / 1000)),
      score: a.score, mention: mention(a.score), admis: a.score >= 10, provisional: a.provisional,
      blocs: a.bloc_scores, max: totals(e.questions).points, observation: a.observation,
      complaints, correctionVisible: !!visible,
      corrige: !visible ? [] : e.questions.map((q: Question) => {
        const r = byId.get(q.id);
        return {
          id: q.id, bloc: q.bloc, texte: q.texte, reponse: answerLabel(q, r?.response), bonne: goodAnswer(q),
          gagnes: Number(r?.points || 0), possibles: q.points, aVerifier: !!r?.needs_review, explication: q.explication,
        };
      }),
    };
  });
}

export async function complain(t: string | undefined, body: any) {
  const motif = String(body.motif || '').trim().slice(0, 1000);
  if (motif.length < 5) throw new Refus('Expliquez le motif de votre réclamation.');
  return locked(t, async (tx, c, a) => {
    if (!a || a.status === 'en_cours') throw new Refus('Réclamation possible après la soumission.', 403);
    const qid = Number(body.questionId) || 0; // 0 = réclamation générale
    const [e] = await tx`select questions from exams where id = ${a.exam_id}`;
    const q = e.questions.find((x: Question) => x.id === qid);
    if (qid && !q) throw new Refus('Question inconnue.');
    const [dup] = await tx`select 1 from complaints where attempt_id = ${a.id} and question_id = ${qid} and status = 'ouverte'`;
    if (dup) throw new Refus('Une réclamation est déjà en attente pour cette question.', 409);
    const [r] = qid ? await tx`select response from answers where attempt_id = ${a.id} and question_id = ${qid}` : [null];
    await tx`insert into complaints (attempt_id, question_id, contested, motif)
      values (${a.id}, ${qid}, ${q ? answerLabel(q, r?.response ?? null) : ''}, ${motif})`;
    return { ok: true };
  });
}
