// Term matching shared by the desk, the social pulse, insights and the home page.
// A text matches when it carries two independent signals (names, hashtags,
// keywords), or one brand term; a hashtag and its word count once.
import { keyset, stem } from './text.js';

const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const phrase = (t) => (/[^\x00-\x7f]/.test(t) ? new RegExp(esc(t), 'i') : new RegExp(`(?<![\\p{L}\\p{N}])${esc(t)}(?![\\p{L}\\p{N}])`, 'iu'));
// A mention needs two independent signals (names, hashtags, keywords), or one brand term.
export function matcher(terms) {
  const strong = terms.filter((t) => ['entity', 'brand', 'native', 'emerging', 'hashtag'].includes(t.kind)).map((t) => ({ t, re: phrase(t.term) }));
  const kws = [...new Set(terms.filter((t) => t.kind === 'keyword').map((t) => stem(t.term.toLowerCase())))];
  return (text) => {
    const hits = strong.filter((s) => s.re.test(text)).map((s) => s.t);
    const k = keyset(text); const kh = kws.filter((x) => k.has(x));
    const brand = hits.some((h) => h.kind === 'brand');
    // A hashtag and its word are one signal, not two (#metro and metro).
    const signals = new Set([...hits.map((h) => stem(h.term.toLowerCase().replace(/^#/, ''))), ...kh]).size;
    const enough = signals >= 2 && (hits.length >= 1 || kh.length >= Math.max(2, Math.ceil(kws.length * 0.5)));
    if (!enough && !brand) return null;
    return { matched: [...hits.map((h) => h.term), ...kh], brand, brandOnly: brand && !enough };
  };
}
export function ftsQueryFor(terms) {
  const parts = terms.filter((t) => t.kind !== 'hashtag').map((t) => t.term.replace(/["*^:()]/g, '').trim()).filter((t) => t.length > 1);
  return [...new Set(parts)].map((t) => `"${t}"`).join(' OR ');
}


// The story plan as terms.
export function termsFromPlan(plan = {}) {
  return [...(plan.entities || []).map((t) => ({ term: t, kind: 'entity' })), ...(plan.keywords || []).map((t) => ({ term: t, kind: 'keyword' })),
    ...(plan.indic || []).map((t) => ({ term: t, kind: 'native' })), ...(plan.hashtags || []).map((t) => ({ term: '#' + String(t).replace(/^#/, ''), kind: 'hashtag' }))];
}

// Anchored subjects (a company, person, project): a text belongs to the subject when it carries a
// distinct spelling of its name ("Casagrand"), or an ambiguous one ("Casa Grande", also a town in
// Arizona and Spanish for "big house") together with a context word for the subject ("Chennai",
// "apartments", "builder"). Returns null for broad topics without anchors.
const reOf = (list) => (list.length ? new RegExp(list.map((a) => a.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '[\\s\\-_]*')).join('|'), 'i') : null);
export function anchorMatcher(plan = {}) {
  const all = plan.anchors || []; if (!all.length) return null;
  // Safeguard on top of the planner's judgement: a spelling of several words ("Casa Grande") can
  // collide with places and ordinary phrases, so it always needs context; one-word brand spellings
  // ("Casagrand") stand alone unless the planner marked them ambiguous.
  const marked = new Set((plan.anchorAmbiguous || []).map((a) => a.toLowerCase()));
  const isAmb = (a) => marked.has(a.toLowerCase()) || /\s/.test(a.trim());
  const ctxWords = [...new Set((plan.anchorContext || []).flatMap((c) => [c, ...c.split(/\s+/).filter((w) => w.length >= 5)]))];
  const distinct = reOf(all.filter((a) => !isAmb(a)));
  const ambiguous = reOf(all.filter(isAmb));
  const context = reOf(ctxWords);
  return (text) => { const t = String(text || ''); if (distinct && distinct.test(t)) return true; return !!(ambiguous && ambiguous.test(t) && context && context.test(t)); };
}
