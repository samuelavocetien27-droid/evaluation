// Règles communes : finalisation, notes, balayage des sessions expirées
import { db, setting, log } from './db';
import { correct, round2, Question } from './grading';

export const GRACE_S = 5; // marge réseau après la fin du temps

export async function recompute(tx: any, attemptId: number) {
  const [a] = await tx`select e.questions from attempts a join exams e on e.id = a.exam_id where a.id = ${attemptId}`;
  const rows = await tx`select question_id, points, needs_review from answers where attempt_id = ${attemptId}`;
  const byId = new Map<number, any>(rows.map((r: any) => [r.question_id, r]));
  const blocs: any = { vf: 0, qcm: 0, court: 0 };
  let provisional = false;
  for (const q of a.questions as Question[]) {
    const r = byId.get(q.id);
    blocs[q.bloc] = round2(blocs[q.bloc] + Number(r?.points || 0));
    if (r?.needs_review) provisional = true;
  }
  const score = round2(blocs.vf + blocs.qcm + blocs.court);
  await tx`update attempts set score = ${score}, bloc_scores = ${tx.json(blocs)}, provisional = ${provisional} where id = ${attemptId}`;
}

// À appeler dans une transaction avec la ligne "attempts" verrouillée. Sans effet si déjà soumise.
export async function finalize(tx: any, attempt: any, status: string, reason: string) {
  if (attempt.status !== 'en_cours') return false;
  const [e] = await tx`select questions from exams where id = ${attempt.exam_id}`;
  const rows = await tx`select question_id, response from answers where attempt_id = ${attempt.id}`;
  const given = new Map<number, string>(rows.map((r: any) => [r.question_id, r.response]));
  const graded = (e.questions as Question[]).map((q) => {
    const response = given.get(q.id) ?? null;
    const c = correct(q, response);
    return { attempt_id: attempt.id, question_id: q.id, response, points: c.points, needs_review: c.needsReview };
  });
  await tx`insert into answers ${tx(graded)}
    on conflict (attempt_id, question_id) do update set points = excluded.points, needs_review = excluded.needs_review`;
  await tx`update attempts set status = ${status}, reason = ${reason}, hidden_since = null,
    submitted_at = least(now(), deadline) where id = ${attempt.id}`;
  await recompute(tx, attempt.id);
  attempt.status = status;
  await log(tx, 'système', 'soumission', { attempt: attempt.id, status, reason });
  return true;
}

// Clôt les sessions dont le temps est écoulé ou restées hors écran sans retour
export async function sweep() {
  const sql = db();
  const tolerance = Number(await setting(sql, 'away_tolerance_s'));
  const due = await sql`select id from attempts where status = 'en_cours' and (
      now() > deadline + make_interval(secs => ${GRACE_S})
      or hidden_since < now() - make_interval(secs => ${tolerance + 60}))`;
  for (const { id } of due) {
    await sql.begin(async (tx: any) => {
      const [a] = await tx`select *, now() > deadline as expired from attempts where id = ${id} for update`;
      if (a) await closeIfDue(tx, a, tolerance);
    });
  }
}

export async function closeIfDue(tx: any, a: any, tolerance: number) {
  if (a.status !== 'en_cours') return;
  const [t] = await tx`select now() > deadline + make_interval(secs => ${GRACE_S}) as expired,
    coalesce(hidden_since < now() - make_interval(secs => ${tolerance + 60}), false) as gone,
    coalesce(hidden_since < deadline, false) as left_before_end from attempts where id = ${a.id}`;
  if (t.gone && t.left_before_end) await finalize(tx, a, 'soumis_abandon', 'Évaluation quittée sans retour');
  else if (t.expired) await finalize(tx, a, 'soumis_temps', 'Temps écoulé');
}
