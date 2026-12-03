// Correction automatique et mentions
export type Question = {
  id: number; bloc: 'vf' | 'qcm' | 'court'; theme: string; texte: string;
  options: string[]; reponse: any; points: number; explication: string;
};

const norm = (s: string) =>
  String(s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
    .replace(/[^a-z0-9=+*/():;]+/g, ' ').trim();
const words = (s: string) => norm(s).replace(/[^a-z0-9]+/g, ' ').trim();
const compact = (s: string) => norm(s).replace(/\s+/g, '');

function distance(a: string, b: string) {
  const d = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let prev = d[0]; d[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const t = d[j];
      d[j] = Math.min(d[j] + 1, d[j - 1] + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1));
      prev = t;
    }
  }
  return d[b.length];
}

// Présence d'un mot ou d'une expression (pluriel et petite faute de frappe tolérés)
function contains(answer: string, kw: string) {
  const a = words(answer), k = words(kw);
  if (!k) return false;
  if (` ${a} `.includes(` ${k} `) || ` ${a} `.includes(` ${k}s `)) return true;
  if (!k.includes(' ') && k.length >= 6) return a.split(' ').some((w) => distance(w, k) <= 1);
  return false;
}

export function correct(q: Question, response: string | null | undefined): { points: number; needsReview: boolean } {
  const r = (response ?? '').trim();
  if (!r) return { points: 0, needsReview: false };
  if (q.bloc === 'vf') return { points: r === (q.reponse.value ? 'vrai' : 'faux') ? q.points : 0, needsReview: false };
  if (q.bloc === 'qcm') return { points: r === String(q.reponse.index) ? q.points : 0, needsReview: false };

  const accepted: string[] = q.reponse.accepted || [];
  if ([q.reponse.reference || '', ...accepted].some((a) => a && compact(a) === compact(r))) return { points: q.points, needsReview: false };

  const groups: string[][] = (q.reponse.keywords || []).filter((g: string[]) => g.length);
  const found = groups.filter((g) => g.some((k) => contains(r, k))).length;
  const negation = /\b(pas|non|jamais|aucun|aucune|ni)\b/.test(words(r));
  const ratio = groups.length ? found / groups.length : 0;
  const proposed = Math.round(q.points * ratio * 100) / 100;
  // Note définitive seulement quand tous les mots-clés sont là, sans négation, dans une réponse brève ou rédigée
  if (groups.length && ratio === 1 && !negation && (groups.length > 1 || words(r).split(' ').length <= 8))
    return { points: q.points, needsReview: false };
  // Sinon : proposition provisoire, à confirmer par le formateur (une autre formulation peut être juste)
  return { points: proposed, needsReview: true };
}

export function mention(score: number) {
  if (score >= 18) return 'Excellent';
  if (score >= 16) return 'Très bien';
  if (score >= 14) return 'Bien';
  if (score >= 12) return 'Assez bien';
  if (score >= 10) return 'Passable';
  return 'Insuffisant';
}

export const round2 = (n: number) => Math.round(n * 100) / 100;

export function totals(questions: Question[]) {
  const t = { vf: 0, qcm: 0, court: 0 };
  const n = { vf: 0, qcm: 0, court: 0 };
  for (const q of questions) { t[q.bloc] = round2(t[q.bloc] + Number(q.points)); n[q.bloc]++; }
  return { points: t, nombre: n, total: round2(t.vf + t.qcm + t.court) };
}
