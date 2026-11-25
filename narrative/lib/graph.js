// Narrative graph (spec 7.2 layers 4–6): syndication, claim cards with exact
// spans, independent-corroboration scoring, contradictions, sub-narratives and
// the spread tree. Everything here is deterministic code.
import { createHash } from 'node:crypto';
import { sourceForHost, WIRES } from './sources.js';
import { sentences, numbers, quotes, speaker, hasAttribution, names, keyset, jaccard, overlap, shingleSim, tokens, stem, normNum } from './text.js';

const cid = (s) => 'c' + createHash('sha1').update(s).digest('hex').slice(0, 8);
const PRIMARY_HOST = /(\.gov\.in|\.nic\.in|pib\.gov\.in|sebi\.gov\.in|rbi\.org\.in|eci\.gov\.in|sci\.gov\.in|indiankanoon\.org|\.gov$|\.gov\.uk|who\.int|un\.org|imf\.org|worldbank\.org|bseindia\.com|nseindia\.com|data\.gov|\.ac\.in|\.edu$|europa\.eu)$/i;
export const isPrimaryUrl = (u) => { try { const x = new URL(u); return PRIMARY_HOST.test(x.hostname) || /\.pdf($|\?)/i.test(x.pathname); } catch { return false; } };
const DISPUTE = /\b(denied|denies|deny|refuted|refutes|refute|false|fake|misleading|baseless|untrue|no evidence|not true|disputed|disputes|contradicts?|rejected (?:the|these|those|such|its|their) (?:claims?|reports?|allegations?|findings?)|rejects? (?:the|these) (?:claims?|allegations?))\b/i;
const FORWARD = /\b(will|could|would|may|might|expected to|likely to|set to|plans? to|aims? to|is to|are to|proposed|upcoming|next (week|month|year)|forecast|projected|outlook)\b/i;
const EXPERT = /\b(professor|prof\.|analyst|economist|expert|researcher|scientist|strategist|chief economist|senior fellow|scholar|epidemiologist|engineer|historian|academic|think[- ]tank|policy researcher|legal expert|constitutional expert|senior advocate)\b/i;
const POLITICAL = /\b(rep\.|senator|mp|mla|minister|party|congress|bjp|republican|democrat|leader of|spokesperson|chief minister|president|governor|mayor|campaign)\b/i;
// Expert only when the descriptor sits next to the speaker's name, and the speaker is not a politician.
export function isExpert(text, speaker) {
  if (!speaker) return false;
  const i = text.indexOf(speaker); if (i < 0) return false;
  const win = text.slice(Math.max(0, i - 90), i + speaker.length + 90);
  return EXPERT.test(win) && !POLITICAL.test(win);
}
const OFFICIAL = /\b(minister|ministry|government|official|spokesperson|police|court|commission|department|authority|chief minister|cm|pm|prime minister|secretary|collector|bench|tribunal|regulator|rbi|sebi)\b/i;

// ---- Syndication: copies of the same text collapse to one origin.
export function syndicate(docs) {
  const sorted = [...docs].sort((a, b) => (a.published || 0) - (b.published || 0));
  const origin = new Map();
  for (let i = 0; i < sorted.length; i++) {
    const d = sorted[i]; const sh = JSON.parse(d.shingles || '[]');
    for (let j = 0; j < i; j++) {
      const e = sorted[j]; if (origin.get(e.id) !== e.id) continue;
      const sim = shingleSim(sh, JSON.parse(e.shingles || '[]'));
      if (sim > 0.55 && d.host !== e.host) { origin.set(d.id, e.id); d.syndicatedFrom = e.id; d.syndicationSim = sim; break; }
    }
    if (!origin.has(d.id)) origin.set(d.id, d.id);
  }
  return origin;
}

// Independence key: wire copy counts once per wire; outlets under one owner count once.
function independenceKey(d, origin) {
  if (d.wire_credit) return 'wire:' + d.wire_credit;
  const o = origin.get(d.id); if (o !== d.id) return 'syn:' + o;
  const src = sourceForHost(d.host);
  return 'own:' + (src?.owner || d.host);
}

// ---- Claim cards: informative sentences with exact spans into their document.
export function extractClaims(storyId, docs, { perDoc = 14 } = {}) {
  const origin = syndicate(docs);
  const raw = [];
  for (const d of docs) {
    const src = sourceForHost(d.host);
    const fields = d.full === 1 && d.body ? [['body', d.body]] : [['summary', d.summary || '']];
    // Headline card for framing and timeline lenses.
    raw.push({ doc: d, field: 'title', start: 0, end: d.title.length, text: d.title, kind: 'headline', src });
    for (const [field, text] of fields) {
      let n = 0;
      const opens = []; for (const m of text.matchAll(/[“”"]/g)) opens.push([m.index, m[0]]);
      const insideQuote = (pos) => { let depth = 0, straight = 0; for (const [i, ch] of opens) { if (i >= pos) break; if (ch === '“') depth++; else if (ch === '”') depth = Math.max(0, depth - 1); else straight ^= 1; } return depth > 0 || straight === 1; };
      for (const s0 of sentences(text)) {
        if (insideQuote(s0.start)) continue;   // a fragment of someone's quote, cut from its attribution
        if (/\b(I|I'm|I’m|I've|I’ve|We|we|We're|we're|We’re|we’re|My|my|Our|our|us)\b/.test(s0.text) && !/[“"]/.test(s0.text) && !hasAttribution(s0.text)) continue;   // unattributed first person
        // Questions are not claims; datelines ("NEW DELHI:", "Bengaluru:") are trimmed off the span.
        if (/\?["”’)]?$/.test(s0.text) && !/[“"]/.test(s0.text)) continue;
        const dl = s0.text.match(/^(?:[A-Z][A-Za-z.]+(?:\s[A-Z][A-Za-z.]+){0,2}|[A-Z .]{3,30})(?:\s*\([A-Za-z]+\))?\s*[:—–]\s+(?=[A-Z])/);
        const s = dl ? { text: s0.text.slice(dl[0].length), start: s0.start + (text.slice(s0.start).indexOf(s0.text)) + dl[0].length, end: s0.end } : s0;
        if (dl && text.slice(s.start, s.end).trim() !== s.text.trim()) continue;
        const nums = numbers(s.text), qs = quotes(s.text), who = speaker(s.text), attributed = hasAttribution(s.text);
        const ents = names(s.text);
        const informative = nums.length || qs.length || attributed || ents.length >= 2;
        if (!informative || /^(also read|read more|click here|follow us|subscribe|watch:|photo:|image:)/i.test(s.text)) continue;
        raw.push({ doc: d, field, start: s.start, end: s.end, text: s.text, kind: qs.length ? 'quote' : nums.length ? 'figure' : attributed ? 'statement' : 'fact', numbers: nums.map((x) => x.value), quote: qs[0]?.text || null, speaker: who, src, names: ents });
        if (++n >= perDoc) break;
      }
    }
  }
  // Merge near-duplicate statements across documents into one claim with many evidence spans.
  const claims = [];
  for (const r of raw) {
    r.keys = keyset(r.text);
    const numsKey = new Set((r.numbers || []).map(normNum));
    let target = null;
    if (r.kind !== 'headline') {
      for (const c of claims) {
        if (c.kind === 'headline') continue;
        const sim = jaccard(r.keys, c.keys);
        const numOk = !numsKey.size || [...numsKey].some((x) => c.numKey.has(x));
        if ((sim >= 0.5 && numOk) || (sim >= 0.38 && numsKey.size && [...numsKey].every((x) => c.numKey.has(x)))) { target = c; break; }
      }
    }
    if (target) {
      target.evidence.push({ doc: r.doc.id, field: r.field, start: r.start, end: r.end });
      target.indep.add(independenceKey(r.doc, origin));
      target.published = Math.min(target.published, r.doc.published || Infinity);
      if (r.text.length < target.text.length && r.text.length > 40) { /* keep the first wording: it is the one the span points at */ }
    } else {
      claims.push({
        id: cid(storyId + '|' + r.doc.id + '|' + r.field + '|' + r.start), story_id: storyId, text: r.text, kind: r.kind, speaker: r.speaker || null,
        numbers: r.numbers || [], numKey: numsKey, quote: r.quote || null, keys: r.keys, names: r.names || [],
        evidence: [{ doc: r.doc.id, field: r.field, start: r.start, end: r.end }], indep: new Set([independenceKey(r.doc, origin)]),
        published: r.doc.published || Date.now(), primary: isPrimaryUrl(r.doc.url) ? 1 : 0, host: r.doc.host, outlet: r.src?.name || r.doc.host,
      });
    }
  }
  for (const c of claims) {
    c.origins = c.indep.size;
    c.expert = isExpert(c.text, c.speaker);
    c.official = OFFICIAL.test(c.speaker || '') || OFFICIAL.test(c.text.slice(0, 120));
    c.forward = FORWARD.test(c.text);
    c.dispute = DISPUTE.test(c.text);
  }
  // Contradictions: a disputing claim about the same subject marks its target disputed.
  const facts = claims.filter((c) => c.kind !== 'headline');
  for (const c of facts) {
    if (!c.dispute) continue;
    for (const o of facts) if (o !== c && !o.dispute && overlap(c.keys, o.keys) >= 0.45) { o.disputedBy = (o.disputedBy || []).concat(c.id); c.contradicts = (c.contradicts || []).concat(o.id); }
  }
  for (const c of claims) {
    c.status = c.kind === 'headline' ? 'reported' : c.disputedBy?.length ? 'disputed' : c.primary || c.origins >= 2 ? 'confirmed' : 'single source';
    c.stance = c.dispute ? 'disputes' : c.forward ? 'anticipates' : 'reports';
  }
  return { claims, origin };
}

// ---- Sub-narratives: greedy agglomerative clustering of claim key-sets.
export function clusterNarratives(claims, plan) {
  const facts = claims.filter((c) => c.kind !== 'headline');
  const qk = new Set(plan.keywords.map((k) => stem(k.toLowerCase())));
  const clusters = [];
  for (const c of [...facts].sort((a, b) => b.origins - a.origins)) {
    let best = null, bs = 0;
    for (const k of clusters) { const s = jaccard(c.keys, k.keys); if (s > bs) { bs = s; best = k; } }
    if (best && bs >= 0.16) { best.claims.push(c); for (const x of c.keys) best.counts.set(x, (best.counts.get(x) || 0) + 1); best.keys = new Set([...best.counts].filter(([, n]) => n >= Math.max(1, best.claims.length * 0.25)).map(([k]) => k)); }
    else clusters.push({ claims: [c], keys: new Set(c.keys), counts: new Map([...c.keys].map((k) => [k, 1])) });
  }
  const out = clusters.filter((k) => k.claims.length >= 2 || k.claims[0].origins >= 2).map((k, i) => {
    const surface = new Map();
    for (const c of k.claims) for (const w of tokens(c.text)) { const st = stem(w); if (qk.has(st) || w.length < 4 || !k.counts.has(st)) continue; const e = surface.get(st) || { w, n: 0 }; e.n++; surface.set(st, e); }
    const terms = [...surface.values()].sort((a, b) => b.n - a.n).slice(0, 3).map((e) => e.w);
    const lead = [...k.claims].sort((a, b) => b.origins - a.origins || a.text.length - b.text.length)[0];
    const closeness = overlap(k.keys, qk);
    const disputed = k.claims.filter((c) => c.status === 'disputed' || c.dispute).length;
    const confirmed = k.claims.filter((c) => c.status === 'confirmed').length;
    const kind = disputed >= Math.max(1, k.claims.length * 0.3) ? 'contested' : closeness >= 0.25 && (i < 3 || confirmed >= 2) ? 'core' : k.claims.some((c) => /\b(reacted|reaction|slammed|hailed|criticised|criticized|welcomed|opposition|responded)\b/i.test(c.text)) ? 'reaction' : 'side';
    const id = 'n' + (i + 1);
    for (const c of k.claims) c.sub_narrative = id;
    return { id, label: terms.length ? terms.map((t, j) => (j ? t : t[0].toUpperCase() + t.slice(1))).join(', ') : lead.text.split(/\s+/).slice(0, 6).join(' '), lead: lead.id, leadText: lead.text, size: k.claims.length, confirmed, disputed, closeness, kind,
      outlets: [...new Set(k.claims.map((c) => c.outlet))], first: Math.min(...k.claims.map((c) => c.published)) };
  });
  const rank = { core: 0, contested: 1, reaction: 2, side: 3 };
  return out.sort((a, b) => rank[a.kind] - rank[b.kind] || b.confirmed - a.confirmed || b.size - a.size).slice(0, 12);
}

// ---- Spread tree: explicit evidence first (syndication, links, wire credit,
// "first reported by"), text similarity only when nothing explicit exists.
export function spreadTree(docs, origin) {
  const byId = new Map(docs.map((d) => [d.id, d]));
  const byUrl = new Map(docs.map((d) => [d.url.replace(/[?#].*$/, '').replace(/\/$/, ''), d]));
  const nodes = []; const edges = [];
  const wires = new Map();
  for (const d of docs) {
    const src = sourceForHost(d.host);
    nodes.push({ id: 'd' + d.id, doc: d.id, label: src?.name || d.host.replace(/^www\./, ''), title: d.title, url: d.url, published: d.published, primary: isPrimaryUrl(d.url), wire: d.wire_credit || null, kind: isPrimaryUrl(d.url) ? 'primary' : 'report' });
    if (d.wire_credit && !wires.has(d.wire_credit)) wires.set(d.wire_credit, { id: 'w:' + d.wire_credit, label: WIRES.find((w) => w.id === d.wire_credit)?.name || d.wire_credit, kind: 'wire', published: d.published });
    if (d.wire_credit) wires.get(d.wire_credit).published = Math.min(wires.get(d.wire_credit).published, d.published);
  }
  for (const w of wires.values()) nodes.push(w);
  const parent = new Map();
  for (const d of docs) {
    // 1. explicit link to another document in the set
    const links = JSON.parse(d.links || '[]');
    for (const l of links) { const t = byUrl.get(l.replace(/[?#].*$/, '').replace(/\/$/, '')); if (t && t.id !== d.id && (t.published || 0) <= (d.published || Infinity)) { parent.set(d.id, { to: 'd' + t.id, why: 'links to' }); break; } }
    if (parent.has(d.id)) continue;
    // 2. wire attribution
    if (d.wire_credit) { parent.set(d.id, { to: 'w:' + d.wire_credit, why: 'carries wire copy' }); continue; }
    // 3. syndication
    const o = origin.get(d.id); if (o && o !== d.id) { parent.set(d.id, { to: 'd' + o, why: 'republishes' }); continue; }
    // 4. "first reported by X"
    const m = (d.body || d.summary || '').match(/(?:first reported by|as reported by|according to a report (?:in|by)|citing a report (?:in|by))\s+(?:the\s+)?([A-Z][\w ]{2,30})/);
    if (m) { const t = docs.find((x) => x.id !== d.id && (sourceForHost(x.host)?.name || '').toLowerCase().startsWith(m[1].trim().toLowerCase().slice(0, 8))); if (t) { parent.set(d.id, { to: 'd' + t.id, why: 'credits' }); continue; } }
  }
  // Primary documents become the root when found.
  const primaries = docs.filter((d) => isPrimaryUrl(d.url)).sort((a, b) => (a.published || 0) - (b.published || 0));
  let root = primaries[0] ? 'd' + primaries[0].id : null;
  const earliest = [...docs].sort((a, b) => (a.published || 0) - (b.published || 0));
  if (!root) {
    const candidates = [...wires.values()].sort((a, b) => a.published - b.published);
    root = candidates[0] && (!earliest[0] || candidates[0].published <= earliest[0].published + 3600e3) ? candidates[0].id : earliest[0] ? 'd' + earliest[0].id : null;
  }
  // 5. similarity fallback: attach to the most similar earlier report.
  for (const d of earliest) {
    if (parent.has(d.id) || 'd' + d.id === root) continue;
    let best = null, bs = 0; const k = keyset(d.title + ' ' + (d.summary || ''));
    for (const e of earliest) { if (e === d || (e.published || 0) > (d.published || 0)) continue; const s = jaccard(k, keyset(e.title + ' ' + (e.summary || ''))); if (s > bs) { bs = s; best = e; } }
    parent.set(d.id, best && bs >= 0.18 ? { to: 'd' + best.id, why: 'similar to', inferred: true } : { to: root, why: 'same story', inferred: true });
  }
  for (const w of wires.values()) if (w.id !== root) edges.push({ from: root, to: w.id, why: 'wire picks up', inferred: true });
  for (const [id, p] of parent) if (p.to && p.to !== 'd' + id) edges.push({ from: p.to, to: 'd' + id, why: p.why, inferred: !!p.inferred });
  // Depth for layout.
  const kids = new Map(); for (const e of edges) { if (!kids.has(e.from)) kids.set(e.from, []); kids.get(e.from).push(e.to); }
  const depth = new Map([[root, 0]]); const queue = [root]; const seen = new Set([root]);
  while (queue.length) { const n = queue.shift(); for (const c of kids.get(n) || []) if (!seen.has(c)) { seen.add(c); depth.set(c, depth.get(n) + 1); queue.push(c); } }
  for (const n of nodes) n.depth = depth.get(n.id) ?? 1;
  return { root, nodes, edges, explicitShare: edges.length ? edges.filter((e) => !e.inferred).length / edges.length : 0 };
}

export function planFromQuestion(question) {
  const raw = question.trim();
  const tags = [...raw.matchAll(/#(\w+)/g)].map((m) => m[1]);
  const ents = names(raw.replace(/^(what|why|how|who|is|are|did|does|tell me)\b/i, ''));
  const kws = [...new Set(tokens(raw).filter((t) => !/^(what|why|how|who|whom|happened|happening|latest|story|news|explain|about|tell|me|going|on)$/.test(t)))];
  const lower = raw.toLowerCase();
  const windowDays = /\btoday\b/.test(lower) ? 1 : /\byesterday\b/.test(lower) ? 2 : /\b(this|past|last) week\b/.test(lower) ? 7 : /\b(this|past|last) month\b/.test(lower) ? 30 : 7;
  const hashtags = [...new Set([...tags, ...ents.filter((e) => e.split(' ').length <= 3).map((e) => e.replace(/[^\p{L}\p{N}]/gu, '')), ...kws.slice(0, 3)])].filter((h) => h.length > 2).slice(0, 6);
  return { question: raw, entities: ents, keywords: kws.slice(0, 10), hashtags, windowDays, regions: [], languages: ['en'] };
}
