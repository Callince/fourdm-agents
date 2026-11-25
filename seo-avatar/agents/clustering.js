// AI Agent 3 — Keyword Clustering.
// Groups the selected keywords into strategically ownable topic clusters using
// token-overlap semantic grouping seeded by high-volume head terms, then computes
// per-cluster consolidated volume, estimated traffic capture, and the SOV target
// (traffic required to own the cluster). Claude refines cluster naming/logic
// when a key is configured.
const claude = require('./claude');

const STOP = new Set(['the','a','an','and','or','of','for','in','on','to','with','is','are','best','top','how','what','why','when','where','which','who','do','does','i','my','your','near','me','vs','2026','buy','online','guide','can','should']);

// CTR curve for position-1..10 (industry composite); cluster traffic estimates
// assume ownership means avg position ~2 across the cluster.
const CTR = [0.32, 0.15, 0.10, 0.073, 0.053, 0.04, 0.031, 0.025, 0.021, 0.018];
const OWN_CTR = 0.28;   // blended CTR when a brand owns a cluster (avg pos 1-2 + AI citations)

function tokens(kw) {
  return kw.split(/\s+/).filter(t => t.length > 2 && !STOP.has(t));
}

function overlap(a, b) {
  const B = new Set(b);
  let n = 0; for (const t of a) if (B.has(t)) n++;
  return n / Math.max(1, Math.min(a.length, b.length));
}

function clusterName(members) {
  const freq = {};
  for (const m of members) for (const t of tokens(m.keyword)) freq[t] = (freq[t] || 0) + 1 + m.search_volume / 50000;
  const top = Object.entries(freq).sort((a, b) => b[1] - a[1]).slice(0, 2).map(e => e[0]);
  return top.map(t => t[0].toUpperCase() + t.slice(1)).join(' & ');
}

async function run(project, keywords, progress) {
  progress(10, 'Clustering agent analyzing semantic relationships across the selected portfolio…');
  const kws = keywords.map(k => ({ ...k, toks: tokens(k.keyword) }))
                      .sort((a, b) => b.search_volume - a.search_volume);

  // Greedy seeded clustering: highest-volume unassigned keyword seeds a cluster,
  // pulls in everything with sufficient token overlap.
  const clusters = [];
  const assigned = new Set();
  for (const seed of kws) {
    if (assigned.has(seed.id)) continue;
    const members = [seed]; assigned.add(seed.id);
    for (const kw of kws) {
      if (assigned.has(kw.id)) continue;
      if (overlap(seed.toks, kw.toks) >= 0.5) { members.push(kw); assigned.add(kw.id); }
    }
    clusters.push(members);
  }
  progress(40, `Formed ${clusters.length} raw clusters — merging small groups and computing SOV economics…`);

  // Merge tiny clusters into the nearest large one; cap at 12 strategic clusters.
  clusters.sort((a, b) => b.reduce((s, k) => s + k.search_volume, 0) - a.reduce((s, k) => s + k.search_volume, 0));
  const major = clusters.slice(0, 11);
  const misc = clusters.slice(11).flat();
  for (const kw of misc) {
    let best = major[0], bestScore = -1;
    for (const c of major) {
      const s = overlap(kw.toks, c[0].toks);
      if (s > bestScore) { bestScore = s; best = c; }
    }
    if (bestScore >= 0.3) best.push(kw);
  }
  const leftovers = misc.filter(kw => !major.some(c => c.includes(kw)));
  if (leftovers.length) major.push(leftovers);

  progress(65, 'Deriving cluster logic, estimated traffic capture and SOV targets…');
  const out = major.filter(c => c.length).map(members => {
    const total = members.reduce((s, k) => s + k.search_volume, 0);
    const avgKd = Math.round(members.reduce((s, k) => s + k.difficulty, 0) / members.length);
    const intents = {};
    members.forEach(k => intents[k.intent] = (intents[k.intent] || 0) + 1);
    const domIntent = Object.entries(intents).sort((a, b) => b[1] - a[1])[0][0];
    const estTraffic = Math.round(total * CTR[2]);              // realistic capture at avg pos ~3
    const sovTarget = Math.round(total * OWN_CTR);              // traffic needed to own the cluster
    const name = clusterName(members);
    return {
      name,
      members,
      total_volume: total,
      est_traffic: estTraffic,
      sov_target_traffic: sovTarget,
      logic: `Grouped by shared semantic core "${name.toLowerCase()}" with ≥50% token overlap; dominant ${domIntent} intent (avg KD ${avgKd}) means one pillar page + supporting cluster content can rank for all ${members.length} keywords, consolidating internal-link equity instead of splitting it across pages.`,
      reasoning: `Owning this cluster means holding avg position 1–2 across its ${members.length} keywords (${total.toLocaleString()} monthly searches). At an owned blended CTR of ~28% that is ~${sovTarget.toLocaleString()} visits/month — the SOV ceiling. Realistic first-phase capture at position ~3 is ~${estTraffic.toLocaleString()} visits/month. Clustering concentrates topical authority signals, so each new ranking member lifts the others — the compounding route to highest share of voice.`,
      sov_plan: `Target ${sovTarget.toLocaleString()} visits/mo (100% SOV benchmark). Phase 1: capture ${estTraffic.toLocaleString()} (pos ~3 avg). Phase 2: push the ${members.filter(m => m.brand_rank && m.brand_rank <= 30).length} striking-distance keywords into top 3 to close the gap.`
    };
  });

  // Optional Claude refinement of names & strategy notes.
  if (claude.hasKey()) {
    progress(80, 'Claude strategy agent refining cluster narratives and SOV logic…');
    const brief = out.map((c, i) => ({ i, name: c.name, volume: c.total_volume, sample: c.members.slice(0, 8).map(m => m.keyword) }));
    const text = await claude.ask(
      'You are a senior SEO strategist. Improve cluster names and one-line strategic logic. Return JSON [{"i":n,"name":"…","logic":"…"}].',
      `Objective: ${project.objective}\nBrand: ${project.brand}\nClusters: ${JSON.stringify(brief).slice(0, 40000)}`
      + await claude.brainBlock(project.id, 6000)
    );
    const adj = claude.parseJSON(text);
    if (Array.isArray(adj)) for (const a of adj) {
      if (out[a.i]) { if (a.name) out[a.i].name = a.name; if (a.logic) out[a.i].logic = a.logic; }
    }
  }
  progress(95, 'Clusters finalized.');
  return out.sort((a, b) => b.total_volume - a.total_volume);
}

module.exports = { run };
