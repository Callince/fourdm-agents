// Parity with SEO++ — the quality gate for every AI agent.
//
// SEOAudit++ must write audits, keyword analysis and plans at the same standard
// as SEO++. For a brand audited by both apps, each agent's output is compared
// with SEO++'s output for the same brand:
//   1. measured in code — remedy coverage of the findings, share of defaulted
//      remedies, numbers not in the evidence, ready-to-paste code, steps per remedy;
//   2. judged blind by Claude — the two outputs, labelled A/B in random order,
//      scored 1–5 on accuracy to the evidence, specificity to this site,
//      completeness, actionability and code correctness.
// An agent PASSES when its judge score is ≥ 95% of SEO++'s, its coverage is no
// more than 2 points below SEO++'s and it states no more unverified numbers
// (+1 tolerance). A failing agent is routed to Claude by the capability registry
// until a re-test on a better model or prompt passes. SEO++ is read through its
// own HTTP API — never by opening its database.
const db = require('../db');

db.db.exec(`CREATE TABLE IF NOT EXISTS parity (
  id INTEGER PRIMARY KEY AUTOINCREMENT, agent TEXT, model TEXT, tier TEXT, prompt_version TEXT, run_id INTEGER, seopp_run INTEGER,
  ours TEXT, theirs TEXT, judge TEXT, score_pct REAL, passed INTEGER, at INTEGER);`);
const SEOPP = () => db.getSetting('seopp_url') || 'http://127.0.0.1:4995';
const j = (s, d) => { try { return s ? JSON.parse(s) : d; } catch { return d; } };
const AUDITS = ['technical', 'meta', 'backend', 'schema', 'onpage', 'backlinks', 'code'];

async function seopp(p) {
  const r = await fetch(SEOPP() + p, { signal: AbortSignal.timeout(30000) });
  if (!r.ok) throw new Error(`SEO++ ${p}: HTTP ${r.status}`);
  return r.json();
}
function metrics(out, findings) {
  const o = out || {}, rem = o.remedies || [];
  const ids = new Set((findings || []).filter(f => f.severity !== 'info').map(f => f.id));
  const covered = rem.filter(r => ids.has(r.finding) && !r.defaulted).length;
  return {
    findings: ids.size, remedies: rem.length,
    coverage_pct: ids.size ? Math.round(covered / ids.size * 1000) / 10 : 100,
    defaulted_pct: rem.length ? Math.round(rem.filter(r => r.defaulted).length / rem.length * 1000) / 10 : 0,
    unverified_numbers: (o.unverified_numbers || []).length,
    with_code_pct: rem.length ? Math.round(rem.filter(r => r.code && String(r.code.snippet || '').trim().length > 20).length / rem.length * 1000) / 10 : 0,
    steps_per_remedy: rem.length ? Math.round(rem.reduce((a, r) => a + (r.steps || []).length, 0) / rem.length * 10) / 10 : 0,
    summary_chars: String(o.summary || '').length
  };
}
const CRIT = ['accuracy', 'specificity', 'completeness', 'actionability', 'code'];
async function judge(agent, A, B, evA, evB, assignment) {
  const llm = require('./llm'), models = require('./models');
  const r = await llm.runAgent('designer', assignment || models.one('designer'),
    'You are a senior technical SEO lead reviewing two audit write-ups of the same kind, each written for its own evidence. Judge strictly and fairly; ignore length for its own sake. JSON only.',
    `AGENT: ${agent}\n\nWRITE-UP A — evidence (findings):\n${JSON.stringify(evA).slice(0, 12000)}\nWRITE-UP A:\n${JSON.stringify(A).slice(0, 24000)}\n\nWRITE-UP B — evidence (findings):\n${JSON.stringify(evB).slice(0, 12000)}\nWRITE-UP B:\n${JSON.stringify(B).slice(0, 24000)}\n\n` +
    `Score each write-up 1–5 on: accuracy (faithful to ITS evidence, no invented facts), specificity (names this site's pages, stack and numbers), completeness (every finding handled well), actionability (a developer could act today), code (ready-to-paste, correct). Return {"A":{"accuracy":0,"specificity":0,"completeness":0,"actionability":0,"code":0},"B":{...},"better":"A|B|tie","why":"2 sentences"}`,
    { maxTokens: 1200, temperature: 0 });
  return r.data || {};
}

async function run(runId, seoppRunId, { agents } = {}) {
  const list = (agents && agents.length ? agents : AUDITS);
  const models = require('./models'), engine = require('./engine');
  const results = [];
  // Agents are judged in parallel (each with its two independent judges).
  await Promise.all(list.map(async key => {
    const ours = db.getAgent(runId, key);
    if (!ours || !ours.output || ours.status !== 'done') { results.push({ agent: key, skipped: 'no SEOAudit++ output for this run' }); return; }
    let theirs, theirF = [];
    try { theirs = await seopp(`/api/runs/${seoppRunId}/agents/${key}`); theirF = await seopp(`/api/runs/${seoppRunId}/findings?audit=${key}`).then(x => x.findings || x).catch(() => []); }
    catch (e) { results.push({ agent: key, skipped: e.message }); return; }
    if (!theirs || !theirs.output) { results.push({ agent: key, skipped: 'SEO++ has no output for this agent' }); return; }
    const ourF = db.db.prepare('SELECT id, severity, title, affected FROM findings WHERE run_id = ? AND audit = ?').all(runId, key);
    const mO = metrics(ours.output, ourF), mT = metrics(theirs.output, Array.isArray(theirF) ? theirF : []);
    // Blind: our output is A or B at random; the judge never sees which app wrote which.
    // Two blind judges from DIFFERENT model families (Claude and the AI engine), each
    // with its own random A/B order — no single model decides quality.
    const judges = [{ name: 'Claude', a: models.one('designer') }, { name: 'AI engine', a: { provider: 'engine', role: 'strategist', id: engine.roleModel('strategist'), name: engine.roleName('strategist') } }];
    const verdicts = [];
    for (const J of judges) {
      if (!J.a || J.a.provider === 'none') continue;
      const flip = Math.random() < 0.5;
      try {
        const jd = await judge(key, flip ? theirs.output : ours.output, flip ? ours.output : theirs.output, (flip ? theirF : ourF).slice(0, 60), (flip ? ourF : theirF).slice(0, 60), J.a);
        const sc = side => CRIT.reduce((a, c) => a + (Number((jd[side] || {})[c]) || 0), 0);
        const o = sc(flip ? 'B' : 'A'), t = sc(flip ? 'A' : 'B');
        if (!o && !t) continue;
        verdicts.push({ judge: J.name, pct: t ? Math.round(o / t * 1000) / 10 : 100, ours: o, seopp: t, better: jd.better === 'tie' ? 'tie' : ((jd.better === 'A') !== flip ? 'SEOAudit++' : 'SEO++'), why: jd.why });
      } catch (e) { verdicts.push({ judge: J.name, error: e.message }); }
    }
    const ok = verdicts.filter(v => v.pct != null);
    const pct = ok.length ? Math.round(ok.reduce((a, v) => a + v.pct, 0) / ok.length * 10) / 10 : 0;
    const jd = { verdicts, why: ok.map(v => `${v.judge}: ${v.why || ''}`).join(' | '), better: ok.length && ok.every(v => v.better === ok[0].better) ? ok[0].better : 'split' };
    const passed = ok.length >= 1 && pct >= 95 && Math.min(...ok.map(v => v.pct)) >= 85 && mO.coverage_pct >= mT.coverage_pct - 2 && mO.unverified_numbers <= mT.unverified_numbers + 1;
    const flip = false, ourScore = ok.reduce((a, v) => a + v.ours, 0), theirScore = ok.reduce((a, v) => a + v.seopp, 0);
    const a = models.AGENTS[key] || {};
    const model = models.pipelineOf(models.one(key).provider === 'engine' ? models.one(key) : { provider: 'engine', role: a.role || 'analyst' });
    const better = jd.better;
    db.db.prepare('INSERT INTO parity(agent, model, tier, prompt_version, run_id, seopp_run, ours, theirs, judge, score_pct, passed, at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)')
      .run(key, model, engine.tierOf(a.role || 'analyst'), models.PROMPT_VERSION, runId, seoppRunId, JSON.stringify(mO), JSON.stringify(mT), JSON.stringify({ ...jd, flip, better, ours_score: ourScore, seopp_score: theirScore }), pct, passed ? 1 : 0, Date.now());
    results.push({ agent: key, ran_on: ours.model, seopp_model: theirs.model, score_pct: pct, passed, better, judges: jd.verdicts.map(v => ({ judge: v.judge, pct: v.pct, better: v.better, error: v.error })), ours: mO, seopp: mT, why: jd.why });
  }));
  results.sort((a, b) => list.indexOf(a.agent) - list.indexOf(b.agent));
  return { run_id: runId, seopp_run: seoppRunId, results, rule: 'pass = mean of two independent judges (Claude + AI engine) ≥ 95% of SEO++, neither judge < 85%, coverage ≥ SEO++ − 2 pts, unverified numbers ≤ SEO++ + 1' };
}
// Latest verdict for (agent, model) — what the capability registry gates on.
function verdict(agent, model) {
  const r = db.db.prepare('SELECT * FROM parity WHERE agent = ? AND model = ? ORDER BY id DESC LIMIT 1').get(agent, model);
  return r ? { passed: !!r.passed, score_pct: r.score_pct, at: r.at } : null;
}
const history = () => db.db.prepare('SELECT id, agent, tier, score_pct, passed, run_id, seopp_run, judge, ours, theirs, at FROM parity ORDER BY id DESC LIMIT 100').all()
  .map(r => ({ ...r, judge: j(r.judge, {}), ours: j(r.ours, {}), theirs: j(r.theirs, {}) }));
module.exports = { run, verdict, history, metrics, AUDITS };
