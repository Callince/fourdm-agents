// Social universe model. The posts we can collect are a small sample of the
// public conversation on each platform, so every figure shown in the pulse is
// modelled up to the platform's universe for the story window, with a 95%
// interval and a measured back-test accuracy. Everything is computed in code.
//
// 1. Universe size per platform, from the anchors each API actually reports:
//    - YouTube: each found video's own comment count (videos.list statistics)
//      is the known total under it; videos the routes did not find are estimated
//      by capture–recapture between the two independent routes (search and the
//      watched channels' uploads), Chapman's estimator, with its variance.
//    - Bluesky: searchPosts' hitsTotal times the share of hits that are about
//      the story (Beta posterior on what we read).
//    - Newest-first sources (Mastodon timelines, Bluesky without hitsTotal,
//      Facebook latest, Instagram, Reddit with a date filter): a sample that
//      reaches back only part of the window is scaled by the story's own time
//      profile, not a flat rate, because conversation decays after a story
//      breaks. The profile is the publication times of every news report and
//      post on the story; f = the share of it that falls inside the span the
//      sample covers (Beta posterior), and the universe is n / f with Poisson
//      noise on n (Gamma). A search that ran out before its cap is the whole
//      visible universe.
// 2. Weights: each post stands for its share of its platform's universe
//    (post-stratification by platform; inside YouTube, Horvitz–Thompson by the
//    video it sits under: comment count / comments read). Weights are trimmed at
//    five times the median and re-normalised.
// 3. Shares (tone, stance, emotion, comment type, who is talking, language) are
//    weighted, then shrunk toward the pooled shares of every other story with a
//    Dirichlet prior whose strength is chosen by split-half likelihood.
// 4. Intervals: 400 cluster-bootstrap replicates (clusters = the video a comment
//    sits under, else the author), each with a fresh draw of the universe sizes.
// 5. Accuracy: 40 split-half back-tests. The modelled shares from one half are
//    compared with the other half; total-variation distance between two halves
//    is about twice the full sample's error, so accuracy = 1 − TVD/2. The
//    "outcome" check is how often both halves agree on the leading category and
//    the direction of tone. The model also says how many more posts would take
//    it past 90% (error falls as 1/√n).
// What it cannot see: platforms not covered, and private or deleted posts. The
// universe is "public posts on the covered platforms in the story window".
import { q, now, getSetting, setSetting } from './db.js';
import { windowOf, inWindow } from './window.js';

const AUTOMATED = new Set(['news account', 'repeat poster', 'web page']);
const TARGET = 0.9;
const DIMS = {
  tone: { keys: ['positive', 'neutral', 'negative'], of: (x) => (x.sentiment > 0.15 ? 'positive' : x.sentiment < -0.15 ? 'negative' : 'neutral'), people: true, scored: true },
  stance: { keys: ['supports', 'disputes', 'questions', 'discusses'], of: (x) => x.stance || 'discusses', people: true, scored: true },
  emotion: { keys: ['anger', 'fear', 'sadness', 'joy', 'hope', 'humour', 'disgust', 'neutral'], of: (x) => x.emotion || 'neutral', people: true, scored: true },
  type: { keys: ['opinion', 'demand', 'blame', 'question', 'support', 'joke or sarcasm', 'misinformation flag', 'personal experience', 'news share'], of: (x) => (x.ctype && x.ctype !== 'off-topic' ? x.ctype : null), people: true, scored: true },
  source: { keys: ['broadcaster', 'influencer', 'creator', 'public', 'audience', 'web post', 'web page', 'news account', 'repeat poster'], of: (x) => x.source_type || 'audience', people: false },
  language: { keys: null, of: (x) => x.lang || 'unknown', people: false },
};
const BACKTEST_DIMS = ['tone', 'stance', 'emotion', 'type'];

// ---------- random numbers (seeded, so the same data gives the same figures)
function rng(seed) { let a = seed >>> 0; return () => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
const normal = (r) => Math.sqrt(-2 * Math.log(r() || 1e-12)) * Math.cos(2 * Math.PI * r());
function gamma(r, k) { // Marsaglia–Tsang
  if (k < 1) return gamma(r, k + 1) * Math.pow(r() || 1e-12, 1 / k);
  const d = k - 1 / 3, c = 1 / Math.sqrt(9 * d);
  for (;;) { let x, v; do { x = normal(r); v = 1 + c * x; } while (v <= 0); v = v * v * v; const u = r(); if (u < 1 - 0.0331 * x ** 4 || Math.log(u) < 0.5 * x * x + d * (1 - v + Math.log(v))) return d * v; }
}
const beta = (r, a, b) => { const x = gamma(r, a), y = gamma(r, b); return x / (x + y); };
const quantile = (s, p) => (s.length ? s[Math.min(s.length - 1, Math.max(0, Math.floor(p * (s.length - 1))))] : 0);
const band = (arr) => { const s = [...arr].sort((a, b) => a - b); return { lo: quantile(s, 0.025), hi: quantile(s, 0.975), mid: quantile(s, 0.5) }; };
const DRAWS = 2000;

// ---------- 1. universe size per platform
function universe(storyId, items, r, Wn = windowOf({})) {
  const stats = new Map(q('SELECT platform, meta, collected FROM story_source_stats WHERE story_id=?').all(storyId).map((x) => { let m = {}; try { m = JSON.parse(x.meta || '{}'); } catch {} return [x.platform, m]; }));
  const byPlat = {}; for (const it of items) (byPlat[it.platform] ||= []).push(it);
  // The story's time profile: ages of every dated news report and post (Google results carry no
  // reliable date, so they are left out of it).
  const t0 = Wn.end;
  const profile = [...q('SELECT d.published t FROM story_documents sd JOIN documents d ON d.id=sd.document_id WHERE sd.story_id=? AND d.published IS NOT NULL').all(storyId).map((x) => x.t), ...items.filter((x) => x.platform !== 'google').map((x) => x.posted)]
    .filter((t) => t && t <= t0).map((t) => t0 - t);
  const out = {};
  for (const [p, allIts] of Object.entries(byPlat)) {
    // Facebook and Instagram carry posts and the comments under them: the posts are scaled to the
    // platform's universe of posts, and the comments by each post's own comment count (below).
    const m = stats.get(p) || {}; const comm = p === 'youtube' ? [] : allIts.filter((x) => x.parent);
    const its = comm.length && allIts.length > comm.length ? allIts.filter((x) => !x.parent) : allIts; const n = its.length, nAll = allIts.length;
    const W = Math.max(86400e3, Wn.set ? Wn.end - Wn.from : now() - (m.since || now() - 7 * 86400e3));
    let draws, method, basis, exact = false;
    if (p === 'youtube') {
      const vids = q("SELECT id, total_comments, engagement, sample FROM social_items WHERE story_id=? AND id LIKE 'ytv:%' AND COALESCE(relevant,1)=1").all(storyId);
      const read = {}; for (const it of its) if (it.parent) read[it.parent] = (read[it.parent] || 0) + 1;
      const C = vids.map((v) => Math.max(v.total_comments ?? 0, read[v.id] || 0)).filter((c) => c > 0);
      // Comments whose video is no longer in the on-story set still happened: they count as observed.
      const vidIds = new Set(vids.map((v) => v.id)); const orphans = its.filter((x) => !x.parent || !vidIds.has(x.parent)).length;
      const known = Math.max(n, C.reduce((a, c) => a + c, 0) + orphans);
      const route = (v) => String(v.sample || '').replace('video:', '');
      const n1 = vids.filter((v) => ['search', 'both'].includes(route(v))).length, n2 = vids.filter((v) => ['uploads', 'both'].includes(route(v))).length, mm = vids.filter((v) => route(v) === 'both').length;
      let F = { mu: 0, sd: 0, how: 'videos found only; unseen videos not estimated (lower bound)' };
      if (m.searched && n1 >= 3 && n2 >= 3 && mm >= 1) {
        const N = ((n1 + 1) * (n2 + 1)) / (mm + 1) - 1; const v = ((n1 + 1) * (n2 + 1) * (n1 - mm) * (n2 - mm)) / ((mm + 1) ** 2 * (mm + 2));
        const ratio = Math.max(1, N / Math.max(1, vids.length)); const sdLog = Math.min(1, Math.sqrt(v) / Math.max(1, N));
        F = { mu: Math.log(ratio), sd: sdLog, how: `capture–recapture between search (${n1} videos) and channel uploads (${n2}), ${mm} found by both: about ${Math.round(N)} videos in all (Chapman)` };
        const hist = getSetting('yt_capture_hist', []); setSetting('yt_capture_hist', [...hist.filter((h) => h.s !== storyId), { s: storyId, ratio }].slice(-40));
      } else {
        const hist = getSetting('yt_capture_hist', []).filter((h) => h.s !== storyId).map((h) => Math.log(h.ratio));
        if (hist.length >= 3) { const mu = hist.reduce((a, b) => a + b, 0) / hist.length; const sd = Math.sqrt(hist.reduce((a, b) => a + (b - mu) ** 2, 0) / (hist.length - 1)) + 0.15; F = { mu, sd, how: `unseen videos scaled by the capture–recapture ratio of ${hist.length} other stories (×${Math.exp(mu).toFixed(2)})` }; }
      }
      // Comments under found videos are known exactly; only videos not yet found add uncertainty
      // (how many: the capture factor; how many comments each: resampled from the found videos).
      draws = Array.from({ length: DRAWS }, () => { const extra = Math.max(0, C.length * (Math.exp(F.mu + F.sd * normal(r)) - 1)); let s = 0; const m2 = Math.round(extra); for (let i = 0; i < m2; i++) s += C[Math.floor(r() * C.length)]; return Math.max(known, known + s); });
      method = 'YouTube comment counts';
      basis = `${C.length} videos carry ${known.toLocaleString('en-IN')} comments by YouTube's own count, of which ${n} were read; ${F.how}`;
      if (!C.length) { draws = draws.map(() => n); method = 'observed'; basis = 'no video comment counts yet'; exact = true; }
    } else if (p === 'google') {
      // Google's "about N results" is a rough estimate and can run to millions; Google serves at most
      // about 300 results for a query, so that is the reachable universe of web pages for the story.
      const H = Math.max(n, Math.min(m.hitsTotal ?? n, 300)); const kept = Math.min(n, m.raw || n);
      draws = Array.from({ length: DRAWS }, () => Math.max(n, H * beta(r, kept + 1, Math.max(0, (m.raw || n) - kept) + 1)));
      method = 'Google results (capped at what Google serves)';
      basis = `Google reports about ${(m.hitsTotal ?? n).toLocaleString('en-IN')} results; it serves at most about 300 for a query, and ${kept} of the ${m.raw || n} read were about the story`;
    } else if (m.source === 'google-site') {
      // Found through Google: Google's count for the platform, capped at the ~300 results it serves,
      // times the share of what was read that is about the subject.
      const H = Math.max(n, Math.min(m.hitsTotal ?? n, 300)); const kept = Math.min(n, m.raw || n);
      draws = Array.from({ length: DRAWS }, () => Math.max(n, H * beta(r, kept + 1, Math.max(0, (m.raw || n) - kept) + 1)));
      method = 'Google count for the platform'; basis = `Google reports about ${(m.hitsTotal ?? n).toLocaleString('en-IN')} matching ${p} pages (it serves at most about 300), and ${kept} of the ${m.raw || n} read were about the subject`;
    } else if (m.hitsTotal != null && m.raw) {
      const kept = Math.min(n, m.raw);
      draws = Array.from({ length: DRAWS }, () => Math.max(n, m.hitsTotal * beta(r, kept + 1, Math.max(0, m.raw - kept) + 1)));
      method = 'search hit count';
      basis = `the search reports ${m.hitsTotal.toLocaleString('en-IN')} matching posts; ${kept} of the ${m.raw} read were about the story`;
    } else if (m.exhausted) {
      draws = Array.from({ length: DRAWS }, () => n); exact = true;
      method = 'complete'; basis = 'the search returned everything it could see before reaching its limit';
    } else {
      const ts = its.map((x) => x.posted).filter(Boolean).sort((a, b) => a - b);
      const span = Math.max(3600e3, t0 - (ts[Math.floor(ts.length * 0.02)] || t0 - W));
      // Share of the story's activity inside the span this sample covers.
      const inWin = profile.filter((a) => a <= W); const k = inWin.filter((a) => a <= span).length;
      const full = span >= W * 0.97 || !inWin.length;
      draws = Array.from({ length: DRAWS }, () => { const f = full ? 1 : Math.max(1 / 30, beta(r, k + 0.5, inWin.length - k + 0.5)); return Math.max(n, gamma(r, n + 0.5) / f); });
      method = m.sort === 'relevance' ? 'time profile (approximate: results ordered by relevance)' : 'time profile';
      basis = full ? `${n} posts already span the whole ${(W / 86400e3).toFixed(0)}-day window` : `${n} posts cover the last ${(span / 3600e3).toFixed(0)} hours; ${Math.round((100 * k) / inWin.length)}% of the story's ${inWin.length} dated reports and posts fall in that span, so the rest of the window is scaled from it`;
    }
    let fc = p === 'youtube' ? 1 : 0; let anchors = null;
    if (comm.length && its !== allIts) {
      const read = {}; for (const c of comm) read[c.parent] = (read[c.parent] || 0) + 1;
      const postIds = new Set(its.map((x) => x.id));
      const Ck = its.reduce((a, x) => a + Math.max(x.own || 0, read[x.id] || 0), 0) + comm.filter((c) => !postIds.has(c.parent)).length;
      // Posts not found carry comments too: the comment total scales with the posts' universe.
      const cd = draws.map((d) => (Ck * d) / Math.max(1, n));
      draws = draws.map((d, i) => d + cd[i]); fc = band(cd).mid / Math.max(1, band(draws).mid); exact = false;
      method += ' + comment counts';
      anchors = its.filter((x) => x.own).sort((a, b) => b.own - a.own).slice(0, 3).map((x) => ({ text: x.text, comments: x.own, read: read[x.id] || 0, share: Ck ? x.own / Ck : 0 }));
      basis += `; ${comm.length} comments read under ${Object.keys(read).length} posts, which carry ${Ck.toLocaleString('en-IN')} comments by the platform's own count`;
    }
    draws = draws.map((d) => Math.max(nAll, d)); // a universe is never smaller than what was seen
    out[p] = { key: p, observed: nAll, posts: p === 'youtube' ? 0 : n, comments: p === 'youtube' ? nAll : comm.length, fc, anchors, draws, method, basis, exact, ...band(draws) };
  }
  return out;
}

// ---------- 2. weights
// Each platform's universe is spread over its posts and comments: posts share the posts' part
// equally; comments share the comments' part by Horvitz–Thompson (the post or video's comment
// count over the comments read under it). Weights are trimmed at five times the median.
// equal = true gives every platform the same total, for the platform-balanced view.
function weights(items, U, k, equal = false) {
  const at = (p) => (k < 0 ? U[p].mid : U[p].draws[k % U[p].draws.length]);
  const byPlat = {}; for (const it of items) (byPlat[it.platform] ||= []).push(it);
  const P = Object.keys(byPlat); const tot = P.reduce((a, p) => a + at(p), 0);
  const Up = (p) => (equal ? tot / Math.max(1, P.length) : at(p));
  const w = new Map();
  const spread = (arr, total, rawOf) => {
    if (!arr.length) return; const raw = arr.map(rawOf);
    const med = [...raw].sort((a, b) => a - b)[Math.floor(raw.length / 2)] || 1;
    const t = raw.map((x) => Math.min(x, 5 * med)); const sum = t.reduce((a, b) => a + b, 0) || 1;
    arr.forEach((it, i) => w.set(it, (t[i] / sum) * total));
  };
  for (const [p, its] of Object.entries(byPlat)) {
    const comments = its.filter((x) => x.parent), posts = its.filter((x) => !x.parent);
    const fc = !posts.length ? 1 : !comments.length ? 0 : U[p].fc ?? 0.5;
    const read = {}; for (const c of comments) read[c.parent] = (read[c.parent] || 0) + 1;
    spread(comments, Up(p) * fc, (it) => (it.total ? it.total / Math.max(1, read[it.parent]) : 1));
    spread(posts, Up(p) * (1 - fc), () => 1);
  }
  return w;
}

function shares(items, w, dim) {
  const D = DIMS[dim]; const m = {}; let tot = 0, sq = 0;
  for (const it of items) { if (D.people && AUTOMATED.has(it.source_type)) continue; if (D.scored && !it.scored) continue; const c = D.of(it); if (c == null) continue; const x = w.get(it) || 0; m[c] = (m[c] || 0) + x; tot += x; sq += x * x; }
  const p = {}; for (const [k, v] of Object.entries(m)) p[k] = tot ? v / tot : 0;
  return { p, neff: sq ? (tot * tot) / sq : 0, total: tot };
}
const shrink = (p, neff, prior, kappa, keys) => { const out = {}; const ks = keys || [...new Set([...Object.keys(p), ...Object.keys(prior)])]; const den = neff + kappa; for (const k of ks) out[k] = den ? ((p[k] || 0) * neff + kappa * (prior[k] || 0)) / den : 0; const s = Object.values(out).reduce((a, b) => a + b, 0) || 1; for (const k of ks) out[k] /= s; return out; };
const tvd = (a, b) => { const ks = new Set([...Object.keys(a), ...Object.keys(b)]); let s = 0; for (const k of ks) s += Math.abs((a[k] || 0) - (b[k] || 0)); return s / 2; };
const top = (p) => Object.entries(p).sort((a, b) => b[1] - a[1])[0]?.[0] || null;

// ---------- 3. pooled prior from every other story
function corpusPrior(storyId) {
  const rows = q(`SELECT sentiment, stance, emotion, ctype, source_type, lang, scored FROM social_items WHERE story_id<>? AND COALESCE(relevant,1)=1 AND dup_of IS NULL AND id NOT LIKE 'ytv:%' LIMIT 40000`).all(storyId);
  const prior = {};
  for (const dim of Object.keys(DIMS)) {
    const D = DIMS[dim]; const m = {}; let t = 0;
    for (const x of rows) { if (D.people && AUTOMATED.has(x.source_type)) continue; if (D.scored && !x.scored) continue; const c = D.of(x); if (c == null) continue; m[c] = (m[c] || 0) + 1; t++; }
    const keys = D.keys || Object.keys(m); prior[dim] = Object.fromEntries(keys.map((k) => [k, ((m[k] || 0) + 0.5) / (t + 0.5 * keys.length)]));
  }
  return { prior, n: rows.length };
}

// ---------- clusters and splits
const clusterOf = (it) => it.parent || it.author || it.id;
function splitHalves(items, r) { const cl = [...new Set(items.map(clusterOf))]; const side = new Map(cl.map((c) => [c, r() < 0.5])); return [items.filter((x) => side.get(clusterOf(x))), items.filter((x) => !side.get(clusterOf(x)))]; }
function chooseKappa(items, U, prior, r) {
  const grid = [0, 2, 5, 10, 20, 50, 100]; const ll = grid.map(() => 0);
  for (let rep = 0; rep < 12; rep++) {
    const [A, B] = splitHalves(items, r); if (!A.length || !B.length) continue;
    const wA = weights(A, U, -1), wB = weights(B, U, -1);
    for (const dim of BACKTEST_DIMS) {
      const a = shares(A, wA, dim), b = shares(B, wB, dim); if (!b.neff || !a.neff) continue;
      grid.forEach((k, i) => { const est = shrink(a.p, a.neff, prior[dim], k, DIMS[dim].keys); for (const [c, pb] of Object.entries(b.p)) ll[i] += b.neff * pb * Math.log(Math.max(1e-6, est[c] || 0)); });
    }
  }
  return grid[ll.indexOf(Math.max(...ll))];
}

// ---------- 5. back-test: 40 split-half replicates by cluster
function validate(items, U, prior, kappa, r, eq, point) {
  const acc = {}; for (const dim of BACKTEST_DIMS) acc[dim] = { tvd: [], agree: 0, n: 0 };
  for (let rep = 0; rep < 40; rep++) {
    const [A, B] = splitHalves(items, r); if (A.length < 5 || B.length < 5) continue;
    const wA = weights(A, U, -1, eq), wB = weights(B, U, -1, eq);
    for (const dim of BACKTEST_DIMS) {
      const a = shares(A, wA, dim), b = shares(B, wB, dim); if (a.neff < 3 || b.neff < 3) continue;
      const est = shrink(a.p, a.neff, prior[dim], kappa, DIMS[dim].keys);
      acc[dim].tvd.push(tvd(est, b.p));
      const agree = dim === 'tone' ? Math.sign((est.positive || 0) - (est.negative || 0)) === Math.sign((b.p.positive || 0) - (b.p.negative || 0)) : top(est) === top(b.p);
      acc[dim].agree += agree ? 1 : 0; acc[dim].n++;
    }
  }
  const dimAcc = {}; let needed = 0;
  for (const dim of BACKTEST_DIMS) {
    const d = acc[dim]; if (!d.tvd.length) continue;
    const err = d.tvd.reduce((a, b) => a + b, 0) / d.tvd.length / 2; const neff = Math.max(1, point[dim].neff);
    dimAcc[dim] = { accuracy: 1 - err, outcome: d.n ? d.agree / d.n : null, neff: Math.round(neff) };
    // Error falls as 1/√n: the effective sample that would bring this dimension to 90%.
    if (err > 1 - TARGET) needed = Math.max(needed, Math.ceil(neff * (err / (1 - TARGET)) ** 2));
  }
  const vals = Object.values(dimAcc);
  const accuracy = vals.length ? vals.reduce((a, d) => a + d.accuracy, 0) / vals.length : null;
  const oc = vals.filter((d) => d.outcome != null); const outcome = oc.length ? oc.reduce((a, d) => a + d.outcome, 0) / oc.length : null;
  const people = items.filter((x) => !AUTOMATED.has(x.source_type) && x.scored).length;
  const neffMean = vals.length ? vals.reduce((a, d) => a + d.neff, 0) / vals.length : 0;
  const morePosts = needed ? Math.max(0, Math.ceil((needed - neffMean) * (people / Math.max(1, neffMean)))) : 0;
  return { accuracy, outcome, dimAcc, dims: dimAcc, morePosts };
}

// ---------- the model
const cache = new Map();
export function modelSocial(storyId) {
  let items = q(`SELECT i.id, i.platform, i.author, substr(i.text,1,140) text, i.posted, i.sentiment, i.stance, i.emotion, i.ctype, i.source_type, i.lang, COALESCE(i.scored,0) scored, i.parent, v.total_comments total, i.total_comments own
    FROM social_items i LEFT JOIN social_items v ON v.id = i.parent AND v.story_id = i.story_id
    WHERE i.story_id=? AND COALESCE(i.relevant,1)=1 AND i.dup_of IS NULL AND i.id NOT LIKE 'ytv:%' AND COALESCE(i.sample,'') != 'about'`).all(storyId);
  // Posts found on purpose as talk about the subject itself (sample 'about') are not a random sample of the
  // conversation, so the universe model leaves them out; the scorecard reads them.
  // The universe is the story's window: posts outside it are not part of what is modelled.
  let plan = {}; try { plan = JSON.parse(q('SELECT plan FROM stories WHERE id=?').get(storyId)?.plan || '{}'); } catch {}
  const Wn = windowOf(plan); if (Wn.set) items = items.filter((x) => x.platform === 'google' || inWindow(x.posted, Wn));
  const metaSig = q('SELECT GROUP_CONCAT(meta) m FROM story_source_stats WHERE story_id=?').get(storyId)?.m || '';
  const sig = `${items.length}:${items.reduce((a, x) => a + x.scored, 0)}:${metaSig.length}`;
  const hit = cache.get(storyId); if (hit && hit.sig === sig && now() - hit.at < 30 * 60e3) return hit.model;
  const model = build(storyId, items, Wn); cache.set(storyId, { sig, at: now(), model }); return model;
}

function build(storyId, items, Wn = windowOf({})) {
  if (items.length < 10) return { ok: false, reason: `Only ${items.length} on-topic posts so far; the model needs at least 10.`, observed: items.length };
  const r = rng(items.length * 7919 + storyId.split('').reduce((a, c) => a + c.charCodeAt(0), 0));
  const U = universe(storyId, items, r, Wn);
  const plats = Object.keys(U);
  const totalDraws = Array.from({ length: DRAWS }, (_, k) => plats.reduce((a, p) => a + U[p].draws[k], 0));
  const { prior, n: priorN } = corpusPrior(storyId);
  const kappa = chooseKappa(items, U, prior, r);

  // Point estimates and bootstrap intervals, for both views: weighted by conversation size, and
  // with every platform weighted equally. Per-platform tone and stance come from the same replicates.
  const VIEWS = { size: false, equal: true };
  const clusters = new Map(); for (const it of items) (clusters.get(clusterOf(it)) || clusters.set(clusterOf(it), []).get(clusterOf(it))).push(it);
  const cl = [...clusters.values()];
  const byP = {}; for (const it of items) (byP[it.platform] ||= []).push(it);
  const PLAT_DIMS = ['tone', 'stance'];
  const pBoots = Object.fromEntries(plats.map((p) => [p, Object.fromEntries(PLAT_DIMS.map((d) => [d, []]))]));
  const views = {};
  for (const [view, eq] of Object.entries(VIEWS)) {
    const w0 = weights(items, U, -1, eq);
    const point = {}; for (const dim of Object.keys(DIMS)) { const s = shares(items, w0, dim); point[dim] = { ...s, est: shrink(s.p, s.neff, prior[dim], kappa, DIMS[dim].keys) }; }
    const boots = Object.fromEntries(Object.keys(DIMS).map((d) => [d, []]));
    for (let b = 0; b < 400; b++) {
      const sample = []; for (let i = 0; i < cl.length; i++) sample.push(...cl[Math.floor(r() * cl.length)]);
      const w = weights(sample, U, Math.floor(r() * DRAWS), eq);
      for (const dim of Object.keys(DIMS)) { const s = shares(sample, w, dim); boots[dim].push(shrink(s.p, s.neff, prior[dim], kappa, DIMS[dim].keys)); }
      if (!eq) for (const p of plats) { const sub = sample.filter((x) => x.platform === p); for (const d of PLAT_DIMS) { const s = shares(sub, w, d); if (s.neff) pBoots[p][d].push(shrink(s.p, s.neff, prior[d], kappa, DIMS[d].keys)); } }
    }
    const dims = {};
    for (const dim of Object.keys(DIMS)) {
      const keys = Object.keys(point[dim].est).filter((k) => point[dim].est[k] > 0.004 || (point[dim].p[k] || 0) > 0);
      dims[dim] = { neff: Math.round(point[dim].neff), rows: keys.map((k) => ({ key: k, est: point[dim].est[k], observed: point[dim].p[k] || 0, volume: point[dim].est[k] * band(totalDraws).mid, ...(() => { const b = band(boots[dim].map((x) => x[k] || 0)); return { lo: b.lo, hi: b.hi }; })() })).sort((a, b) => b.est - a.est) };
    }
    views[view] = { dims, point, validation: validate(items, U, prior, kappa, r, eq, point) };
  }
  const w0 = weights(items, U, -1);
  const byPlatform = plats.map((p) => {
    const its = byP[p] || []; const out = { key: p, observed: its.length, people: its.filter((x) => !AUTOMATED.has(x.source_type) && x.scored).length };
    for (const d of PLAT_DIMS) {
      const s0 = shares(its, w0, d); if (!s0.neff) continue;
      const est = shrink(s0.p, s0.neff, prior[d], kappa, DIMS[d].keys);
      out[d] = Object.keys(est).map((k) => { const b = band(pBoots[p][d].map((x) => x[k] || 0)); return { key: k, est: est[k], lo: b.lo, hi: b.hi }; }).filter((x) => x.est > 0.004).sort((a, b) => b.est - a.est);
    }
    return out;
  }).filter((x) => x.people >= 5);
  const dims = views.size.dims; const V = views.size.validation;
  const { accuracy, outcome, dimAcc, morePosts } = V;
  const people = items.filter((x) => !AUTOMATED.has(x.source_type) && x.scored).length;

  // Modelled volume over time: each platform's hourly posts scaled to its universe, back from the window's end.
  const t = Wn.end; const series = [];
  for (let h = 47; h >= 0; h--) { const end = t - h * 3600e3, start = end - 3600e3; const by = {}; for (const p of plats) by[p] = Math.round(items.filter((x) => x.platform === p && x.posted > start && x.posted <= end).length * (U[p].mid / Math.max(1, U[p].observed))); series.push({ t: start, by }); }

  const total = band(totalDraws);
  const platforms = plats.map((p) => ({ key: p, observed: U[p].observed, posts: U[p].posts, comments: U[p].comments, anchors: U[p].anchors, est: U[p].mid, lo: U[p].lo, hi: U[p].hi, share: total.mid ? U[p].mid / total.mid : 0, method: U[p].method, basis: U[p].basis, exact: U[p].exact })).sort((a, b) => b.est - a.est);
  return {
    ok: true, window: { fromDate: Wn.fromDate, toDate: Wn.toDate, set: Wn.set }, observed: items.length, people, universe: { est: total.mid, lo: total.lo, hi: total.hi }, platforms, dims, series, byPlatform,
    equal: { dims: views.equal.dims, validation: { ...views.equal.validation, met: views.equal.validation.accuracy != null && views.equal.validation.accuracy >= TARGET } },
    validation: { accuracy, outcome, met: accuracy != null && accuracy >= TARGET, target: TARGET, dims: dimAcc, reps: 40, boot: 400, kappa, priorPosts: priorN, morePosts },
  };
}

// Sentences for the readout, each carrying its modelled figure and interval.
export function modelReadout(m0, balance = 'size') {
  if (!m0?.ok) return [];
  // With balanced collection the shares lead with every platform weighted equally.
  const m = balance === 'equal' && m0.equal ? { ...m0, dims: m0.equal.dims, validation: { ...m0.validation, ...m0.equal.validation } } : m0;
  const N = (x) => Math.round(x).toLocaleString('en-IN'); const P = (x) => Math.round(100 * x) + '%';
  const row = (dim, k) => m.dims[dim]?.rows.find((r) => r.key === k);
  const out = [`About ${N(m.universe.est)} public posts and comments on the covered platforms (95% interval ${N(m.universe.lo)}–${N(m.universe.hi)}), modelled from ${N(m.observed)} collected${m !== m0 ? '; shares below weight every platform equally' : ''}.`];
  const neg = row('tone', 'negative'), pos = row('tone', 'positive');
  if (neg && pos) out.push(`Modelled tone: ${P(neg.est)} negative (${P(neg.lo)}–${P(neg.hi)}) and ${P(pos.est)} positive (${P(pos.lo)}–${P(pos.hi)}).`);
  const st = m.dims.stance?.rows[0]; if (st) out.push(`The largest stance is ${({ supports: 'support', disputes: 'dispute', questions: 'questioning', discusses: 'neutral discussion' })[st.key] || st.key}, at ${P(st.est)} (${P(st.lo)}–${P(st.hi)}).`);
  const em = m.dims.emotion?.rows.find((r) => r.key !== 'neutral'); if (em) out.push(`${em.key[0].toUpperCase() + em.key.slice(1)} is the strongest emotion, in about ${P(em.est)} of the conversation.`);
  const v = m.validation; if (v.accuracy != null) out.push(v.met ? `The model is ${P(v.accuracy)} accurate in the back-test and agrees on the leading outcome ${P(v.outcome || 0)} of the time.` : `The model is ${P(v.accuracy)} accurate in the back-test, below the 90% target; about ${N(v.morePosts)} more posts would reach it, so read these as indicative.`);
  return out;
}
