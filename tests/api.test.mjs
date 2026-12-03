// Tests de bout en bout contre l'application démarrée et une vraie base PostgreSQL
import assert from 'node:assert/strict';
import postgres from 'postgres';

const BASE = process.env.BASE || 'http://localhost:3100';
const sql = postgres(process.env.DATABASE_URL, { onnotice: () => {} });
let passed = 0, failed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log('  OK   ' + name); }
  catch (e) { failed++; console.log('  ÉCHEC ' + name + '\n        ' + e.message); }
}
let ipn = 0;
function client() {
  const jar = {};
  const ip = `10.0.${(ipn >> 8) & 255}.${ipn++ & 255}`;
  return async (path, body, headers = {}) => {
    const res = await fetch(BASE + '/api/' + path, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { cookie: Object.entries(jar).map(([k, v]) => `${k}=${v}`).join('; '), 'x-forwarded-for': ip, ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    for (const c of res.headers.getSetCookie()) { const [k, v] = c.split(';')[0].split('='); jar[k] = v; }
    const text = await res.text();
    let data = text; try { data = JSON.parse(text); } catch {}
    return { status: res.status, data };
  };
}
const admin = client();
let codes = [];
let next = 0;
const take = () => codes[next++];
async function learner(code = take(), nom = 'Test' + next, prenom = 'Apprenant') {
  const c = client();
  const r = await c('login', { nom, prenom, code });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  c.id = { code, nom, prenom };
  return c;
}
async function started() {
  const c = await learner();
  const r = await c('start', {});
  assert.equal(r.status, 200, JSON.stringify(r.data));
  c.exam = r.data;
  return c;
}
const attemptOf = async (code) => (await sql`select a.* from attempts a join codes c on c.id = a.code_id where c.code = ${code}`)[0];
// Réponses justes pour toutes les questions
async function perfect(exam) {
  const qs = await sql`select * from questions`;
  return Object.fromEntries(exam.questions.map((q) => {
    const full = qs.find((x) => x.id === q.id);
    return [q.id, q.bloc === 'vf' ? (full.reponse.value ? 'vrai' : 'faux') : q.bloc === 'qcm' ? String(full.reponse.index) : full.reponse.reference];
  }));
}

console.log('\nEspace formateur');
await test('première configuration : mauvaise clé refusée', async () => {
  assert.equal((await admin('admin/setup', { setupKey: 'faux', username: 'samuel', password: 'MotDePasse123' })).status, 403);
});
await test('accès formateur refusé sans connexion', async () => {
  for (const p of ['admin/overview', 'admin/questions', 'admin/export?type=codes']) assert.equal((await client()(p)).status, 401, p);
});
await test('création du compte et génération de 100 codes uniques', async () => {
  const r = await admin('admin/setup', { setupKey: process.env.SETUP_KEY, username: 'samuel', password: 'MotDePasse123' });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  codes = (await admin('admin/overview')).data.rows.map((x) => x.code);
  assert.equal(codes.length, 100); assert.equal(new Set(codes).size, 100);
  assert.match(codes[0], /^CJLE-[A-Z2-9]{4}-[A-Z2-9]{4}$/);
});
await test('second compte formateur impossible', async () => {
  const r = await client()('admin/setup', { setupKey: process.env.SETUP_KEY, username: 'intrus', password: 'MotDePasse123' });
  assert.equal(r.status, 409);
});
await test('démarrage impossible avant publication', async () => {
  const c = await learner(codes[99], 'Avant', 'Publication');
  assert.equal((await c('start', {})).status, 409);
});
await test('publication refusée si le total diffère de 20', async () => {
  const q = (await admin('admin/questions')).data.find((x) => x.active);
  await admin('admin/question-toggle', { id: q.id, active: false });
  const r = await admin('admin/publish', {});
  assert.equal(r.status, 400); assert.match(r.data.error, /20/);
  await admin('admin/question-toggle', { id: q.id, active: true });
});
await test('composition automatique puis publication à 20 points', async () => {
  let r = await admin('admin/compose', { nombre: { vf: 10, qcm: 10, court: 5 }, points: { vf: 5, qcm: 10, court: 5 } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  r = await admin('admin/publish', {});
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const p = (await client()('public')).data.bareme;
  assert.deepEqual([p.points.vf, p.points.qcm, p.points.court, p.total], [5, 10, 5, 20]);
});
await test('ajout, modification, déplacement et suppression d’une question', async () => {
  const base = { bloc: 'qcm', theme: 'Word', texte: 'Question temporaire', options: ['a', 'b'], reponse: { index: 1 }, points: 1, active: false };
  assert.equal((await admin('admin/question', base)).status, 200);
  const q = (await admin('admin/questions')).data.find((x) => x.texte === 'Question temporaire');
  assert.equal((await admin('admin/question', { ...base, id: q.id, texte: 'Question modifiée' })).status, 200);
  assert.equal((await admin('admin/question-move', { id: q.id, dir: -1 })).status, 200);
  assert.equal((await admin('admin/question-delete', { id: q.id })).status, 200);
  assert.ok(!(await admin('admin/questions')).data.some((x) => x.id === q.id));
});

console.log('\nConnexion et identité');
await test('code inconnu refusé', async () => {
  assert.equal((await client()('login', { nom: 'A', prenom: 'B', code: 'CJLE-AAAA-AAAA' })).status, 403);
});
await test('le code reste lié à la première identité (accents et casse tolérés)', async () => {
  const code = take();
  await learner(code, 'Hounkpè', 'Jean-Marie');
  assert.equal((await client()('login', { nom: 'HOUNKPE', prenom: 'jean marie', code: code.toLowerCase().replace(/-/g, '') })).status, 200);
  assert.equal((await client()('login', { nom: 'Dossou', prenom: 'Paul', code })).status, 403);
});
await test('les bonnes réponses ne sont jamais envoyées pendant l’examen', async () => {
  const c = await started();
  assert.equal(c.exam.questions.length, 25);
  const txt = JSON.stringify(c.exam);
  assert.ok(!/reponse|explication|accepted|keywords/.test(txt));
  assert.ok(c.exam.remaining > 2690 && c.exam.remaining <= 2700);
  assert.equal((await c('results')).status, 403);
});
await test('double connexion : un second appareil est refusé', async () => {
  const c = await started();
  const r = await client()('login', c.id);
  assert.equal(r.status, 403); assert.match(r.data.error, /déjà en cours/);
  assert.equal((await attemptOf(c.id.code)).status, 'en_cours');
});
await test('deux appareils identifiés avant le début : un seul peut démarrer', async () => {
  const code = take();
  const a = await learner(code, 'Double', 'Depart'), b = await learner(code, 'Double', 'Depart');
  const r = await Promise.all([a('start', {}), b('start', {})]);
  assert.deepEqual(r.map((x) => x.status).sort(), [200, 409]);
});

console.log('\nChronomètre, sauvegarde et réseau');
await test('réponses sauvegardées sur le serveur', async () => {
  const c = await started();
  const q = c.exam.questions[0];
  await c('exam/save', { instance: c.exam.instance, answers: { [q.id]: 'vrai' }, visible: true });
  const [r] = await sql`select response from answers where attempt_id = ${(await attemptOf(c.id.code)).id} and question_id = ${q.id}`;
  assert.equal(r.response, 'vrai');
});
await test('perte de réseau (silence) : la session reste en cours', async () => {
  const c = await started();
  await sql`update attempts set started_at = now() - interval '20 minutes', deadline = now() + interval '25 minutes' where id = ${(await attemptOf(c.id.code)).id}`;
  await admin('admin/overview');
  assert.equal((await attemptOf(c.id.code)).status, 'en_cours');
  const r = await c('exam/save', { instance: c.exam.instance, answers: {}, visible: true });
  assert.equal(r.data.status, 'en_cours');
  assert.ok(r.data.remaining <= 1500 && r.data.remaining > 1480, 'temps calculé par le serveur');
});
await test('temps écoulé : soumission automatique sans l’apprenant, réponses tardives ignorées', async () => {
  const c = await started();
  const [q1, q2] = c.exam.questions;
  const good = await perfect(c.exam);
  await c('exam/save', { instance: c.exam.instance, answers: { [q1.id]: good[q1.id] } });
  await sql`update attempts set deadline = now() - interval '1 minute' where id = ${(await attemptOf(c.id.code)).id}`;
  await admin('admin/overview');
  const a = await attemptOf(c.id.code);
  assert.equal(a.status, 'soumis_temps'); assert.equal(Number(a.score), 0.5);
  await c('exam/save', { instance: c.exam.instance, answers: { [q2.id]: good[q2.id] } });
  assert.equal(Number((await attemptOf(c.id.code)).score), 0.5);
});

console.log('\nAnti-abandon');
await test('abandon signalé (fermeture) : réponses conservées, session close', async () => {
  const c = await started();
  const good = await perfect(c.exam);
  const q = c.exam.questions.find((x) => x.bloc === 'qcm');
  const r = await c('exam/abandon', { instance: c.exam.instance, answers: { [q.id]: good[q.id] } });
  assert.equal(r.data.status, 'soumis_abandon');
  assert.equal(Number((await attemptOf(c.id.code)).score), 1);
  assert.equal((await c('start', {})).status, 409);
});
await test('page rechargée sans signal préalable : abandon constaté par le serveur', async () => {
  const c = await started();
  assert.equal((await c('boot', {})).data.phase, 'termine');
  assert.equal((await attemptOf(c.id.code)).status, 'soumis_abandon');
});
await test('autre téléphone après abandon : résultats visibles, aucune nouvelle tentative', async () => {
  const c = await started();
  await c('exam/abandon', { instance: c.exam.instance });
  const other = client();
  assert.equal((await other('login', c.id)).status, 200);
  assert.equal((await other('boot', {})).data.phase, 'termine');
  assert.equal((await other('start', {})).status, 409);
});
await test('retour rapide à l’écran toléré', async () => {
  const c = await started();
  await c('exam/hidden', { instance: c.exam.instance });
  const r = await c('exam/visible', { instance: c.exam.instance, awayMs: 2000 });
  assert.equal(r.data.status, 'en_cours');
});
await test('absence au-delà de la tolérance : abandon', async () => {
  const c = await started();
  await c('exam/hidden', { instance: c.exam.instance });
  const r = await c('exam/visible', { instance: c.exam.instance, awayMs: 30000 });
  assert.equal(r.data.status, 'soumis_abandon');
});
await test('page cachée sans jamais revenir : clôturée par le serveur', async () => {
  const c = await started();
  await c('exam/hidden', { instance: c.exam.instance });
  await sql`update attempts set hidden_since = now() - interval '5 minutes' where id = ${(await attemptOf(c.id.code)).id}`;
  await admin('admin/overview');
  assert.equal((await attemptOf(c.id.code)).status, 'soumis_abandon');
});
await test('une page non autorisée ne peut pas écrire', async () => {
  const c = await started();
  assert.equal((await c('exam/save', { instance: 'autre', answers: {} })).status, 409);
});
await test('requête venant d’un autre site refusée', async () => {
  const c = await started();
  const r = await c('exam/abandon', { instance: c.exam.instance }, { origin: 'https://exemple.test' });
  assert.equal(r.status, 403);
});

console.log('\nSoumission, correction, résultats');
let top;
await test('copie parfaite : 20/20, Excellent, une seule soumission', async () => {
  top = await started();
  const body = { instance: top.exam.instance, answers: await perfect(top.exam) };
  const both = await Promise.all([top('exam/submit', body), top('exam/submit', body)]);
  assert.ok(both.every((r) => r.data.status === 'soumis_normal'));
  const r = (await top('results')).data;
  assert.equal(r.score, 20); assert.equal(r.mention, 'Excellent'); assert.equal(r.provisional, false);
  assert.deepEqual([r.blocs.vf, r.blocs.qcm, r.blocs.court], [5, 10, 5]);
  assert.equal(r.corrige.length, 25);
  const [n] = await sql`select count(*)::int as n from audit where action = 'soumission' and details->>'attempt' = ${String((await attemptOf(top.id.code)).id)}`;
  assert.equal(n.n, 1);
});
await test('après soumission, ni les réponses ni le statut ne changent', async () => {
  const q = top.exam.questions[0];
  await top('exam/save', { instance: top.exam.instance, answers: { [q.id]: 'x' } });
  assert.equal((await top('results')).data.score, 20);
  const a = await attemptOf(top.id.code);
  await assert.rejects(sql`update answers set response = 'x' where attempt_id = ${a.id}`, /verrouillées/);
  await assert.rejects(sql`update attempts set status = 'en_cours' where id = ${a.id}`, /verrouillé/);
});
await test('l’accès public à la base (rôle anon) est interdit', async () => {
  const anon = postgres(process.env.DATABASE_URL.replace('postgres@', 'anon@'));
  for (const t of ['attempts', 'answers', 'codes', 'questions', 'admin'])
    await assert.rejects(anon.unsafe('select * from ' + t), /permission denied/, t);
  await anon.end();
});
let weak, weakAttempt, openQ;
await test('réponse courte reformulée : résultat provisoire, pas de zéro définitif', async () => {
  weak = await started();
  openQ = weak.exam.questions.find((q) => q.bloc === 'court');
  await weak('exam/submit', { instance: weak.exam.instance, answers: { [openQ.id]: 'une formulation tout à fait différente' } });
  const r = (await weak('results')).data;
  assert.equal(r.provisional, true); assert.equal(r.mention, 'Insuffisant'); assert.equal(r.admis, false);
  weakAttempt = (await attemptOf(weak.id.code)).id;
});
await test('correction manuelle : note recalculée et historisée', async () => {
  const r = await admin('admin/grade', { attemptId: weakAttempt, questionId: openQ.id, points: 1, motif: 'Réponse acceptable' });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const res = (await weak('results')).data;
  assert.equal(res.score, 1); assert.equal(res.provisional, false);
  const d = (await admin('admin/attempt?id=' + weakAttempt)).data;
  assert.ok(d.history.some((h) => h.action === 'note modifiée' && h.details.noteApres === 1));
  assert.equal((await admin('admin/grade', { attemptId: weakAttempt, questionId: openQ.id, points: 9 })).status, 400);
  assert.equal((await weak('admin/grade', { attemptId: weakAttempt, questionId: openQ.id, points: 1 })).status, 401);
});
await test('réclamation enregistrée puis traitée', async () => {
  assert.equal((await weak('complaint', { questionId: openQ.id, motif: 'Ma réponse est juste' })).status, 200);
  assert.equal((await weak('complaint', { questionId: openQ.id, motif: 'Encore une fois' })).status, 409);
  const [c] = (await admin('admin/complaints')).data;
  assert.equal(c.code, weak.id.code); assert.ok(c.question && c.contested && c.created_at);
  await admin('admin/complaint', { id: c.id, status: 'acceptee', reply: 'Corrigé.' });
  assert.equal((await weak('results')).data.complaints[0].reply, 'Corrigé.');
});
await test('corrigé masqué jusqu’à la clôture si le formateur le choisit', async () => {
  const s = { duration_min: 45, away_tolerance_s: 5, correction_mode: 'apres_cloture', correction_released: false };
  await admin('admin/settings', s);
  assert.equal((await top('results')).data.corrige.length, 0);
  await admin('admin/settings', { ...s, correction_released: true });
  assert.equal((await top('results')).data.corrige.length, 25);
  await admin('admin/settings', { ...s, correction_mode: 'immediat' });
});

console.log('\nInterventions et exports');
await test('changement d’appareil autorisé par le formateur (pas de nouvelle tentative)', async () => {
  const c = await started();
  const [row] = (await admin('admin/overview')).data.rows.filter((r) => r.code === c.id.code);
  assert.equal((await admin('admin/intervene', { codeId: row.code_id, kind: 'release', motif: '' })).status, 400);
  await admin('admin/intervene', { codeId: row.code_id, kind: 'release', motif: 'Téléphone déchargé' });
  const other = client();
  await other('login', c.id);
  assert.equal((await other('boot', {})).data.resume, true);
  const r = await other('start', {});
  assert.equal(r.status, 200); assert.ok(r.data.remaining < c.exam.remaining);
  assert.equal((await c('exam/save', { instance: c.exam.instance, answers: {} })).status, 401);
});
await test('réouverture après abandon, puis réinitialisation tracée', async () => {
  const c = await started();
  await c('exam/abandon', { instance: c.exam.instance });
  const row = (await admin('admin/overview')).data.rows.find((r) => r.code === c.id.code);
  let r = await admin('admin/intervene', { codeId: row.code_id, kind: 'reopen', motif: 'Appel entrant', minutes: 10 });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal((await attemptOf(c.id.code)).status, 'en_cours');
  r = await admin('admin/intervene', { codeId: row.code_id, kind: 'reset', motif: 'Code remis à zéro' });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(await attemptOf(c.id.code), undefined);
  assert.equal((await client()('login', { nom: 'Nouveau', prenom: 'Titulaire', code: c.id.code })).status, 200);
  assert.ok((await admin('admin/history')).data.some((h) => h.action === 'intervention : reset'));
});
await test('exports CSV et protection contre les formules Excel', async () => {
  await learner(take(), '=HYPERLINK("x")', 'Test');
  const csv = (await admin('admin/export?type=resultats')).data;
  assert.ok(csv.includes('Soumis automatiquement pour abandon') && csv.includes('"20"') && csv.includes(`"'=HYPERLINK`));
  assert.equal((await admin('admin/export?type=codes')).data.trim().split('\r\n').length, 101);
});
await test('logo téléversé et servi', async () => {
  assert.equal((await admin('admin/logo', { data: 'data:text/html;base64,AAAA' })).status, 400);
  assert.equal((await admin('admin/logo', { data: 'data:image/png;base64,iVBORw0KGgo=' })).status, 200);
  assert.equal((await client()('logo')).status, 200);
  await sql`delete from settings where key = 'logo'`;
});

console.log('\nCharge : 100 apprenants simultanés');
await test('100 connexions, démarrages, sauvegardes et soumissions en même temps', async () => {
  await sql`select set_config('app.intervention','oui',false)`;
  await sql`delete from attempts`; await sql`delete from learner_sessions`;
  await sql`update codes set nom=null, prenom=null, nom_norm=null, prenom_norm=null, bound_at=null`;
  const t0 = Date.now();
  const all = await Promise.all(codes.map(async (code, i) => {
    const c = await learner(code, 'Charge' + i, 'Test');
    const s = await c('start', {});
    assert.equal(s.status, 200, JSON.stringify(s.data));
    c.exam = s.data; return c;
  }));
  const good = await perfect(all[0].exam);
  for (const q of all[0].exam.questions.slice(0, 5)) {
    const r = await Promise.all(all.map((c) => c('exam/save', { instance: c.exam.instance, answers: { [q.id]: good[q.id] }, visible: true })));
    assert.ok(r.every((x) => x.status === 200));
  }
  const r = await Promise.all(all.map((c) => c('exam/submit', { instance: c.exam.instance, answers: good })));
  assert.ok(r.every((x) => x.data.status === 'soumis_normal'));
  const s = (await admin('admin/overview')).data.stats;
  assert.deepEqual([s.termines, s.admis, s.moyenne, s.meilleure], [100, 100, 20, 20]);
  console.log(`        (durée totale : ${((Date.now() - t0) / 1000).toFixed(1)} s)`);
});

console.log(`\n${passed} réussis, ${failed} échoués`);
await sql.end();
process.exit(failed ? 1 : 0);
