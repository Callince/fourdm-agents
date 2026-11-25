// OBJECTIVE OPTIMISER — the mix of creators that gives the brand the most share
// of voice, reach or engagement (the objective chosen) for the budget, with the
// number of creators asked for in each tier.
//
// 1. Code solves it: a quota-constrained knapsack. Each creator has a value
//    (objective metric × quality multiplier from the correlation score and
//    authenticity) and a cost (quote, else fee benchmark × posts). For a price
//    of budget λ, each tier takes its top-k by value − λ·cost; λ is searched
//    until the mix fits the budget. Platform balance is enforced after.
// 2. The optimiser model (top-merit open-weight reasoning model) reads the
//    winning mix, the next-best alternatives and the brief, and may propose
//    swaps for reasons code cannot see (audience duplication, brand safety,
//    content variety). Code re-checks every swap (same tier, budget, counts)
//    and keeps it only if the objective value stays within 5%.
// 3. Projections are computed in code: impressions, unique reach (stated
//    frequency assumption), engagements, CPM, CPE, and share of voice against
//    the competitors' creator content MEASURED in this run.
const llm = require('./llm');
const models = require('./models');
const C = require('./connectors');
const { numbersGuard } = require('./scan');

const TIERS = ['celebrity', 'macro', 'micro', 'nano', 'emerging'];
const OBJ = {
  awareness: { label: 'Awareness / reach', w: { views: 1, eng: 0.15 } },
  sov: { label: 'Share of voice', w: { views: 1, eng: 0.25 } },
  engagement: { label: 'Engagement', w: { views: 0.15, eng: 1 } },
  consideration: { label: 'Consideration / traffic', w: { views: 0.5, eng: 0.7 } },
  conversion: { label: 'Conversions / sales', w: { views: 0.25, eng: 0.8, trust: 1 } },
  launch: { label: 'Product launch', w: { views: 0.8, eng: 0.5 } }
};

function unit(c, posts, quotes) {
  const q = quotes && quotes[c.id];
  const perPost = q != null ? Number(q) : (c.fee ? c.fee.mid : null);
  const views = (c.fee ? c.fee.expected_views : 0) * posts;
  const erv = c.metrics.er_views ?? (c.metrics.er_followers != null && c.followers && c.fee && c.fee.expected_views ? c.metrics.er_followers * c.followers / c.fee.expected_views : 0.02);
  const eng = views * Math.min(0.5, erv || 0.02);
  return { cost: perPost == null ? null : perPost * posts, views: Math.round(views), eng: Math.round(eng), quoted: q != null };
}
function value(c, u, objective) {
  const w = (OBJ[objective] || OBJ.awareness).w;
  const corr = (c.correlation ?? 50) / 100;
  const trust = w.trust ? (c.authenticity / 100) * (c.tier === 'nano' || c.tier === 'micro' || c.tier === 'emerging' ? 1.15 : 1) : 1;
  return (w.views * u.views + w.eng * u.eng * 8) * Math.pow(corr, 1.3) * (0.6 + 0.4 * c.authenticity / 100) * trust;
}

function solve(cands, quotas, budget, objective, posts, quotes, { platforms = [] } = {}) {
  const items = cands.map(c => { const u = unit(c, posts, quotes); return { c, ...u, v: value(c, u, objective) }; }).filter(x => x.cost != null && x.cost > 0 && x.v > 0);
  const byTier = Object.fromEntries(TIERS.map(t => [t, items.filter(x => x.c.tier === t)]));
  const want = Object.fromEntries(TIERS.map(t => [t, Math.min(quotas[t] || 0, byTier[t].length)]));
  const pick = lam => TIERS.flatMap(t => [...byTier[t]].sort((a, b) => (b.v - lam * b.cost) - (a.v - lam * a.cost)).slice(0, want[t]));
  const cost = s => s.reduce((a, x) => a + x.cost, 0);
  let sel = pick(0), lam = 0;
  const notes = [];
  for (const t of TIERS) if ((quotas[t] || 0) > byTier[t].length) notes.push(`${t}: ${quotas[t]} asked, only ${byTier[t].length} qualified creators found`);
  if (cost(sel) > budget) {
    let lo = 0, hi = 1; while (cost(pick(hi)) > budget && hi < 1e9) hi *= 4;
    for (let i = 0; i < 60; i++) { const mid = (lo + hi) / 2; if (cost(pick(mid)) > budget) lo = mid; else hi = mid; }
    lam = hi; sel = pick(hi);
    // Even the cheapest set does not fit: drop the creator with the worst value per cost, tier by tier, from the most expensive tier.
    while (cost(sel) > budget && sel.length) {
      const worst = [...sel].sort((a, b) => b.cost - a.cost)[0];
      sel = sel.filter(x => x !== worst); want[worst.c.tier]--;
      notes.push(`budget too small for every slot: dropped one ${worst.c.tier} slot (${worst.c.platform} @${worst.c.handle}, ${Math.round(worst.cost)} USD)`);
    }
  }
  // Platform balance: every platform asked for gets at least one creator if one qualifies.
  for (const p of platforms) {
    if (sel.some(x => x.c.platform === p)) continue;
    const alt = items.filter(x => x.c.platform === p && !sel.includes(x)).sort((a, b) => b.v / b.cost - a.v / a.cost);
    for (const a of alt) {
      const out = [...sel].filter(x => x.c.tier === a.c.tier && sel.filter(y => y.c.platform === x.c.platform).length > 1).sort((x, y) => x.v / x.cost - y.v / y.cost)[0];
      if (out && cost(sel) - out.cost + a.cost <= budget) { sel = sel.map(x => x === out ? a : x); notes.push(`platform balance: ${p} @${a.c.handle} replaces ${out.c.platform} @${out.c.handle}`); break; }
    }
  }
  return { sel, items, lambda: lam, notes, want };
}

/* Share of voice among the creator content measured in this run: impressions
   (views, else expected views) of posts that mention each brand, over the last
   90 days. To compare like with like, every brand's voice is turned into a
   DAILY rate and projected over the campaign period; the campaign's expected
   views are added to the brand's own rate over the same period. */
function voice(rows, brief, campaignViews) {
  const brands = [{ name: brief.brand, keys: [brief.brand, brief.brand_handle].filter(Boolean) }, ...(brief.competitors || []).map(c => ({ name: c.name, keys: [c.name, c.handle].filter(Boolean) }))];
  const norm = s => String(s || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
  const WINDOW = 90, since = Date.now() - WINDOW * 864e5;
  const tally = Object.fromEntries(brands.map(b => [b.name, { posts: 0, impressions: 0, creators: new Set() }]));
  let postsSeen = 0;
  for (const c of rows) for (const p of c.posts || []) {
    const t0 = Date.parse(p.timestamp || ''); if (!(t0 >= since)) continue;
    postsSeen++;
    const t = norm(`${p.caption} ${(p.mentions || []).join(' ')} ${(p.tagged || []).join(' ')} ${(p.hashtags || []).join(' ')}`);
    for (const b of brands) if (b.keys.some(k => norm(k).length >= 3 && t.includes(norm(k)))) { const x = tally[b.name]; x.posts++; x.impressions += p.views || (c.fee ? c.fee.expected_views : 0) || 0; x.creators.add(c.id); }
  }
  const per = brief.period || {};
  const days = per.from && per.to && Date.parse(per.to) > Date.parse(per.from) ? Math.round((Date.parse(per.to) - Date.parse(per.from)) / 864e5) + 1 : 42;
  const tot = Object.values(tally).reduce((a, x) => a + x.impressions, 0);
  const now = brands.map(b => ({ brand: b.name, posts: tally[b.name].posts, creators: tally[b.name].creators.size, impressions: Math.round(tally[b.name].impressions), sov: tot ? Math.round(1000 * tally[b.name].impressions / tot) / 10 : null }));
  const proj = brands.map(b => tally[b.name].impressions / WINDOW * days + (b.name === brief.brand ? campaignViews : 0));
  const ptot = proj.reduce((a, x) => a + x, 0);
  const projected = brands.map((b, i) => ({ brand: b.name, sov: ptot ? Math.round(1000 * proj[i] / ptot) / 10 : null, impressions: Math.round(proj[i]) }));
  return { now, projected, posts_measured: postsSeen, creators_measured: rows.length, window_days: WINDOW, campaign_days: days,
    basis: `share of impressions of the ${postsSeen.toLocaleString('en-US')} posts from the last ${WINDOW} days by the ${rows.length} creators measured for this brief that mention each brand (views where the platform reports them, else expected views). Projection: each brand's daily rate over the ${days}-day campaign, plus the campaign's expected views for ${brief.brand}. It covers the creators measured here, not the whole market` };
}

function project(sel, posts) {
  const by = (k) => { const o = {}; for (const x of sel) { const g = o[x.c[k]] || (o[x.c[k]] = { creators: 0, cost: 0, impressions: 0, engagements: 0 }); g.creators++; g.cost += x.cost; g.impressions += x.views; g.engagements += x.eng; } return o; };
  const plat = by('platform');
  // Unique reach: the same audience sees several creators on one platform. Stated
  // assumption: average frequency 1 + 0.08 per extra creator on that platform (max 2).
  let reach = 0;
  for (const [, g] of Object.entries(plat)) { const f = Math.min(2, 1 + 0.08 * (g.creators - 1)) * Math.max(1, posts * 0.85); g.frequency = Math.round(f * 100) / 100; g.reach = Math.round(g.impressions / f); reach += g.reach; }
  const cost = sel.reduce((a, x) => a + x.cost, 0), imp = sel.reduce((a, x) => a + x.views, 0), eng = sel.reduce((a, x) => a + x.eng, 0);
  return { creators: sel.length, cost: Math.round(cost), impressions: imp, unique_reach: reach, engagements: eng, cpm: imp ? Math.round(cost / imp * 1000 * 100) / 100 : null, cpe: eng ? Math.round(cost / eng * 100) / 100 : null,
    by_platform: plat, by_tier: by('tier'), frequency_basis: 'unique reach = impressions ÷ frequency; frequency = (1 + 0.08 per extra creator on the platform, max 2) × posts per creator × 0.85' };
}

async function run(rows, brief, ctx, { runId, say, budgetUSD, posts = 2, quotes = {} }) {
  // Influencers only: no brand or media pages, and never the brand's or a competitor's own account.
  const own = [brief.brand, brief.brand_handle, ...(brief.competitors || []).flatMap(c => [c.name, c.handle])].filter(Boolean).map(x => String(x).toLowerCase().replace(/[^a-z0-9]+/g, '')).filter(x => x.length >= 4);
  const isOwn = c => own.some(k => `${c.handle}${c.name || ''}`.toLowerCase().replace(/[^a-z0-9]+/g, '').includes(k));
  const cands = rows.filter(c => c.scan && c.tier !== 'below' && c.fee && c.status !== 'rejected' && !['Brand / business page', 'News / commentary'].includes(c.scan.page_class) && !isOwn(c) && require('./geogate').check(c, brief).ok);
  const objective = OBJ[brief.objective] ? brief.objective : 'awareness';
  const quotas = brief.tiers || {};
  const { sel, items, lambda, notes } = solve(cands, quotas, budgetUSD, objective, posts, quotes, { platforms: brief.platforms || [] });
  const base = { sel, value: sel.reduce((a, x) => a + x.v, 0) };
  say(`Optimiser (code): ${sel.length} creators chosen for ${Math.round(sel.reduce((a, x) => a + x.cost, 0)).toLocaleString('en-US')} USD of ${Math.round(budgetUSD).toLocaleString('en-US')} USD`);
  // Alternatives the model may swap in: next-best 3 per tier not selected.
  const alts = TIERS.flatMap(t => items.filter(x => x.c.tier === t && !sel.includes(x)).sort((a, b) => b.v / b.cost - a.v / a.cost).slice(0, 4));
  const card = x => ({ id: x.c.id, platform: x.c.platform, handle: x.c.handle, name: x.c.name, tier: x.c.tier, followers: x.c.followers, cost_usd: Math.round(x.cost), expected_views: x.views, expected_engagements: x.eng, correlation: x.c.correlation, authenticity: x.c.authenticity, class: x.c.scan.page_class, audience: (x.c.scan.audience || {}).profile, synopsis: x.c.scan.synopsis, risks: x.c.scan.risks, competitor_mentions: x.c.metrics.competitor_mentions.map(m => m.competitor) });
  let llmOut = null, accepted = [], rejected = [];
  let final = sel;
  if (C.available().openrouter || C.available().anthropic) {
    try {
      const assign = models.assignment().optimiser;
      const evid = { brand: brief.brand, category: brief.category, markets: brief.geos, objective: OBJ[objective].label, budget_usd: Math.round(budgetUSD), posts_per_creator: posts, period: brief.period, tiers_requested: quotas, platforms: brief.platforms,
        selected: sel.map(card), alternatives: alts.map(card), campaign: String(ctx.summary || brief.brief || '').slice(0, 1000), themes: ctx.themes || [] };
      const evText = JSON.stringify(evid);
      const r = await llm.runAgent('optimiser', assign,
        `You are the campaign optimiser for an influencer programme. Objective: ${OBJ[objective].label}. Code has already chosen the mix that maximises the objective for the budget. Your job: improve it only where the numbers cannot see — duplicated audiences, brand-safety risks, competitor exclusivity, too little content variety, a weak role for a tier — and plan how the mix works together. Use only the evidence; never invent numbers. JSON only.`,
        `EVIDENCE: ${evText}\n\nReturn {"swaps":[{"out":"<selected id>","in":"<alternative id of the SAME tier>","reason":"…"}] (0-6 swaps, only if clearly better),\n"rationale":"3-5 sentences: why this mix wins the objective for this budget",\n"tier_roles":{"celebrity":"…","macro":"…","micro":"…","nano":"…","emerging":"…"},\n"platform_plan":[{"platform":"instagram|youtube|tiktok|facebook","role":"…","formats":["…"],"content":"what to make"}],\n"flighting":[{"phase":"e.g. Week 1-2 · Tease","what":"…","tiers":["…"]}],\n"kpis":["measurable KPIs to track"],\n"risks":["…"],\n"briefing_notes":["what every creator brief must say"]}`,
        { maxTokens: 5000, effort: 'medium', timeoutMs: 240000, temperature: 0 });
      llmOut = r.data || {};
      llmOut.model = r.model;
      const pool = new Map(items.map(x => [x.c.id, x]));
      for (const s of (llmOut.swaps || []).slice(0, 6)) {
        const o = final.find(x => x.c.id === s.out), n = pool.get(s.in);
        if (!o || !n || final.includes(n) || n.c.tier !== o.c.tier) { rejected.push({ ...s, why: 'not a valid same-tier swap' }); continue; }
        const trial = final.map(x => x === o ? n : x);
        const tc = trial.reduce((a, x) => a + x.cost, 0), tv = trial.reduce((a, x) => a + x.v, 0);
        if (tc > budgetUSD) { rejected.push({ ...s, why: 'would exceed the budget' }); continue; }
        if (tv < base.value * 0.95) { rejected.push({ ...s, why: `objective value would fall ${Math.round(100 - 100 * tv / base.value)}% (limit 5%)` }); continue; }
        final = trial; accepted.push(s);
      }
      for (const k of ['rationale']) if (llmOut[k]) llmOut[k] = numbersGuard(llmOut[k], evText);
    } catch (e) { say(`⚠ Optimiser model unavailable (${e.message.slice(0, 120)}) — the code solution stands`); }
  }
  const proj = project(final, posts);
  const sov = voice(rows, brief, proj.impressions);
  const reserve = Math.round(budgetUSD - proj.cost);
  // Alternative mixes for comparison (same budget and quotas, other objectives).
  const compare = ['awareness', 'engagement', 'conversion'].filter(o => o !== objective).map(o => { const s = solve(cands, quotas, budgetUSD, o, posts, quotes, { platforms: brief.platforms || [] }); const p = project(s.sel, posts); return { objective: OBJ[o].label, creators: p.creators, cost: p.cost, impressions: p.impressions, unique_reach: p.unique_reach, engagements: p.engagements, cpm: p.cpm, cpe: p.cpe }; });
  return {
    objective, objective_label: OBJ[objective].label, budget_usd: Math.round(budgetUSD), posts_per_creator: posts, lambda,
    selected: final.map(x => ({ id: x.c.id, platform: x.c.platform, handle: x.c.handle, name: x.c.name, tier: x.c.tier, followers: x.c.followers, cost: Math.round(x.cost), quoted: x.quoted, views: x.views, engagements: x.eng, value: Math.round(x.v), correlation: x.c.correlation })),
    projection: proj, sov, unspent: reserve, notes, swaps: { accepted, rejected }, plan: llmOut, compare,
    method: 'value = (views weight × expected views + engagement weight × 8 × expected engagements) × (correlation/100)^1.3 × (0.6 + 0.4 × authenticity/100); for each tier the top-k by value − λ·cost, λ searched until the mix fits the budget; platform balance enforced; model swaps kept only within 5% of the optimum value'
  };
}

module.exports = { run, solve, project, voice, OBJ, TIERS, unit, value };
