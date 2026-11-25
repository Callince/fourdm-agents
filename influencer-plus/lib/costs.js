// The cost log of a run: every metered call, grouped by stage and by source,
// in USD and in the campaign's currency. Apify amounts are what Apify billed
// for each actor run; model amounts are what OpenRouter / Anthropic reported
// for each call; reused answers and cached crawls are listed at $0. Runs made
// before per-call metering existed fall back to the agent records they have,
// and the log says so.
const db = require('../db');

const STAGE_LABEL = { context: 'Reading the brief & files', plan: 'Planning the discovery', discover: 'Discovering creators', enrich: 'Measuring profiles', classify: 'Classifying', scan: 'Content scanning', contacts: 'Finding contact details', optimise: 'Optimising the mix', dashboard: 'Dashboard', reports: 'Reports & exports', '': 'Other / not attributed' };
const ORDER = Object.keys(STAGE_LABEL);
const r4 = x => Math.round(x * 10000) / 10000;

function costLog(runId) {
  const run = db.getRun(runId);
  if (!run) return null;
  // Calls logged before stages were recorded: the stage follows from what the call was.
  const guess = w => /hashtag|search|google results|lists/i.test(w) ? 'discover' : /profiles|channels|facebook pages|facebook posts/i.test(w) ? 'enrich' : /comments/i.test(w) ? 'scan' : '';
  const rows = db.usageRows(runId).map(u => ({ ...u, stage: u.stage || guess(u.what || ''), kind: u.kind || (u.source === 'apify' || u.source === 'youtube-api' || u.source === 'dataforseo' ? 'data' : 'ai') }));
  const notes = [];
  // Runs before model calls were metered: add the per-agent costs that were recorded.
  if (!rows.some(u => u.kind === 'ai')) {
    const ag = db.db.prepare('SELECT agent, model, provider, cost_usd, ms FROM agent_runs WHERE run_id = ? AND cost_usd > 0').all(runId);
    for (const a of ag) rows.push({ source: a.provider || 'model', what: a.agent.replace(/_[^_]*$/, '').startsWith('scan') ? 'content analyst batch' : a.agent, model: a.model, usd: a.cost_usd, ms: a.ms, items: 0, stage: /^scan/.test(a.agent) ? 'scan' : a.agent === 'designer' ? 'reports' : '', kind: 'ai', reused: 0 });
    notes.push('This run was made before every model call was metered: the AI cost covers the content analysts and the report designer only (the brief reader, planner and optimiser add roughly $0.02–$0.10).');
  }
  const total = rows.reduce((a, u) => a + (u.usd || 0), 0);
  const sum = (f) => { const g = {}; for (const u of rows) { const k = f(u); const x = g[k] || (g[k] = { usd: 0, calls: 0, items: 0, reused: 0, ms: 0 }); x.usd += u.usd || 0; x.calls++; x.items += u.items || 0; x.reused += u.reused ? 1 : 0; x.ms += u.ms || 0; } return g; };
  const byStage = sum(u => u.stage || '');
  const bySource = sum(u => u.kind === 'ai' ? `AI · ${u.model || u.source}` : u.source === 'apify' ? `Crawler · ${String(u.model || u.what).replace(/^apify\//, '')}` : u.source === 'youtube-api' ? 'YouTube Data API (free quota)' : u.source);
  const plan = db.getStage(runId, 'plan') || {};
  const opt = db.getStage(runId, 'optimise') || {};
  const fx = opt.fx || { currency: (run.brief || {}).currency || 'USD', rate: 1 };
  const reusedCalls = rows.filter(u => u.reused).length;
  if (reusedCalls) notes.push(`${reusedCalls} call(s) reused data or answers already paid for (fetched within the last day, or an identical AI request) — listed at $0.`);
  notes.push('Our own crawlers (creator lists, contact pages, cross-checks) and the YouTube Data API quota cost nothing beyond this computer\'s time.');
  return {
    run_id: runId, approximate: true, total_usd: r4(total), total_local: fx.rate ? Math.round(total * fx.rate * 100) / 100 : null, currency: fx.currency,
    data_usd: r4(rows.filter(u => u.kind === 'data').reduce((a, u) => a + u.usd, 0)), ai_usd: r4(rows.filter(u => u.kind === 'ai').reduce((a, u) => a + u.usd, 0)),
    estimate_usd: plan.estimate ? plan.estimate.usd : null,
    by_stage: ORDER.filter(k => byStage[k]).map(k => ({ stage: k, label: STAGE_LABEL[k], ...byStage[k], usd: r4(byStage[k].usd) })),
    by_source: Object.entries(bySource).map(([k, v]) => ({ source: k, ...v, usd: r4(v.usd) })).sort((a, b) => b.usd - a.usd),
    calls: rows.map(u => ({ at: u.at || '', stage: STAGE_LABEL[u.stage || ''] || u.stage, kind: u.kind, source: u.source, what: u.what, model: u.model || '', items: u.items, usd: r4(u.usd || 0), seconds: Math.round((u.ms || 0) / 1000), reused: !!u.reused })),
    minutes: run.started_at && run.finished_at ? Math.round((Date.parse(run.finished_at) - Date.parse(run.started_at)) / 6000) / 10 : null, notes
  };
}

module.exports = { costLog, STAGE_LABEL };
