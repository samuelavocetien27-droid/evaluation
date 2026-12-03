// Génère supabase/installation.sql (structure + banque de questions)
import fs from 'node:fs';
import { VF, QCM, COURT } from './questions.mjs';
const q = (s) => "'" + String(s).replace(/'/g, "''") + "'";
const rows = [];
let pos = 0;
const add = (bloc, theme, texte, options, reponse, points, explication, active) =>
  rows.push(`(${q(bloc)},${q(theme)},${q(texte)},${q(JSON.stringify(options))},${q(JSON.stringify(reponse))},${points},${q(explication)},${active},${++pos})`);
// Sélection initiale : 10 V/F x 0,5 ; 10 QCM x 1 ; 5 réponses courtes x 1 = 20 points, réparties entre les thèmes
function selection(list, n) {
  const byTheme = {};
  list.forEach((it, i) => (byTheme[it[0]] ||= []).push(i));
  const picked = new Set();
  for (let r = 0; picked.size < n; r++)
    for (const ids of Object.values(byTheme)) if (picked.size < n && ids[r] !== undefined) picked.add(ids[r]);
  return picked;
}
const sv = selection(VF, 10), sq = selection(QCM, 10), sc = selection(COURT, 5);
VF.forEach(([t, txt, val, exp], i) => add('vf', t, txt, [], { value: val }, 0.5, exp, sv.has(i)));
QCM.forEach(([t, txt, good, bad, exp], i) => {
  const at = (i * 3 + 1) % 4;
  const opts = [...bad]; opts.splice(at, 0, good);
  add('qcm', t, txt, opts, { index: at }, 1, exp, sq.has(i));
});
COURT.forEach(([t, txt, reference, accepted, keywords, exp], i) =>
  add('court', t, txt, [], { reference, accepted, keywords, criteria: '' }, 1, exp, sc.has(i)));
const sql = fs.readFileSync('supabase/schema.sql', 'utf8') +
  '\n-- Banque de questions\ninsert into questions (bloc,theme,texte,options,reponse,points,explication,active,position) values\n' +
  rows.join(',\n') + ';\n';
fs.writeFileSync('supabase/installation.sql', 'begin;\n' + sql + 'commit;\n');
console.log(`V/F ${VF.length}, QCM ${QCM.length}, courtes ${COURT.length}`);
