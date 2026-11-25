// Exercises every agent end to end except the model call: prompt assembly,
// payload schemas, context fitting, ledger sinks, detectors, exporters.
// Runs against a THROWAWAY database, never the live one: a second node process
// that opens the service's database can delete its -wal/-shm files on exit.
const os = require('os'), fsx = require('fs'), pathx = require('path');
process.env.HIREAI_DATA_DIR = fsx.mkdtempSync(pathx.join(os.tmpdir(), 'hireai-audit-'));
const path = __dirname;
const F = require(path + '/agents/framework');
const { AGENTS } = require(path + '/agents/pipeline');
const scorecard = require(path + '/agents/scorecard');
const reconcile = require(path + '/agents/reconcile');
const llm = require(path + '/agents/llm');
const modelinfo = require(path + '/agents/modelinfo');

const MODULES = {
  background_research: require(path + '/agents/backgroundResearch'),
  super_chro: require(path + '/agents/superChro'),
  talent_churner: require(path + '/agents/talentChurner'),
  social_validator: require(path + '/agents/socialValidator'),
  competitors_eye: require(path + '/agents/competitorsEye'),
  scorer: require(path + '/agents/scorer'),
  fact_reconciler: require(path + '/agents/factReconciler')
};

const M = {
  id: 1, company: 'Levista Coffee', role_title: 'Head of Digital Marketing', job_domain: 'Marketing',
  seniority: 'Senior Manager', openings: '1', work_model: 'Hybrid', locations: ['Bengaluru'],
  url: 'https://levista.in', careers_url: '', industry: 'Packaged coffee', company_size: '501-1000',
  company_stage: 'Profitable private', competitors: ['Bru', 'Nescafe', 'Continental Coffee'],
  experience_min: '4', experience_max: '7', education: 'MBA preferred',
  must_have_skills: ['Brand strategy', 'ATL planning'], good_to_have_skills: ['D2C growth'],
  responsibilities: 'Own digital revenue', success_metrics: '2x D2C in 12 months',
  reporting_to: 'CMO', team_context: 'Small team', culture_notes: 'Fast moving',
  comp_currency: 'INR', comp_range: '45-60 LPA', comp_structure: 'Fixed + variable',
  notice_period: '60 days', timeline: '8 weeks', diversity_goals: '', deal_breakers: 'No agency-only',
  shortlist_size: '30', portal_access: { naukri: true }, scorecard_weights: {}, skills: ['hireai:talent-mapping'],
  company_handles: {}, competitor_handles: {}, output_format: 'pptx', updated_at: '2026-08-24'
};

let pass = 0, fail = 0;
const ok = (label, cond, detail = '') => {
  if (cond) { pass++; console.log(`  ✓ ${label}${detail ? ` — ${detail}` : ''}`); }
  else { fail++; console.log(`  ✗ ${label}${detail ? ` — ${detail}` : ''}`); }
};

(async () => {
  console.log('\n── registry ──');
  ok('every pipeline agent has a module', AGENTS.filter(a => a.n >= 2).every(a => MODULES[a.key]),
     AGENTS.filter(a => a.n >= 2).map(a => a.key).join(', '));
  ok('every module key matches its registry key', Object.entries(MODULES).every(([k, m]) => m.key === k));
  ok('every module exposes run()', Object.values(MODULES).every(m => typeof m.run === 'function'));

  console.log('\n── prompt assembly (the real path, minus the model call) ──');
  scorecard.ensureCriteria(M.id, M);
  const specs = {};
  for (const [key, mod] of Object.entries(MODULES)) {
    // Re-derive the spec the module passes to runAgent by intercepting it.
    const orig = F.runAgent;
    let captured = null;
    F.runAgent = (spec) => { captured = spec; return Promise.resolve({ data: { summary: '', sections: [] }, mode: 'live' }); };
    await mod.run(M, [], () => {});
    F.runAgent = orig;
    specs[key] = captured;

    const sys = captured.system || '';
    const ins = typeof captured.instruction === 'function' ? captured.instruction(M) : '';
    ok(`${key}: builds a system + instruction`, sys.length > 200 && ins.length > 400,
       `${sys.length} + ${ins.length} chars`);
    ok(`${key}: instruction interpolates the mandate`, ins.includes(M.role_title) && ins.includes(M.company));
    if (captured.payload) {
      ok(`${key}: payload declares a field + schema`, !!captured.payload.field && !!captured.payload.schema,
         captured.payload.field);
    }
  }

  console.log('\n── payload schemas parse as the shapes the sinks expect ──');
  const shapes = {
    talent_churner: 'candidates', social_validator: 'validations',
    competitors_eye: 'benchmarks', scorer: 'scores', super_chro: 'jd', background_research: 'market_signals'
  };
  for (const [key, field] of Object.entries(shapes)) {
    ok(`${key} emits "${field}"`, specs[key] && specs[key].payload && specs[key].payload.field === field,
       specs[key] && specs[key].payload ? specs[key].payload.field : 'none');
  }

  console.log('\n── the assembled prompt fits every model in the roster ──');
  const blocks = [F.mandateBlock(M), F.chainDirective(M, []), F.SCHEMA_INSTRUCTION, reconcile.ADJUSTMENT_INSTRUCTION,
                  scorecard.criteriaBlock(M.id)].join('\n\n');
  for (const model of ['deepseek/deepseek-r1', 'moonshotai/kimi-k2', 'qwen/qwen3-235b-a22b', 'z-ai/glm-4.6', 'meta-llama/llama-4-maverick', 'claude-opus-5']) {
    const lim = modelinfo.limitsSync(model);
    const fixed = modelinfo.tokensOf(blocks) + modelinfo.tokensOf(specs.scorer.system);
    const room = lim.context - Math.min(32000, lim.maxOutput) - 2000 - fixed;
    ok(`${model}: room for context after the fixed prompt`, room > 4000,
       `${fixed} fixed, ${room} left of ${lim.context}`);
  }

  console.log('\n── scorecard arithmetic ──');
  // The throwaway database starts empty and foreign keys are enforced, so the
  // mandate must exist before anything can reference it.
  require(path + '/db').db.prepare('INSERT OR IGNORE INTO mandates(id, company, role_title) VALUES(?,?,?)').run(M.id, M.company, M.role_title);
  scorecard.ensureCriteria(M.id, M);
  const crit = scorecard.listCriteria(M.id);
  const card = crit.map(c => ({ criterion: c.name, score: 4 }));
  const r = scorecard.computeTotal(card, crit);
  ok('a straight 4/5 on every criterion scores 80', r.total === 80, `got ${r.total}`);
  ok('coverage is complete', r.coverage === 100, `${r.coverage}%`);
  const partial = scorecard.computeTotal([{ criterion: crit[0].name, score: 5 }], crit);
  ok('a partial card normalises rather than deflating', partial.total === 100, `got ${partial.total}`);
  ok('bands derive consistently', scorecard.bandFor(85).startsWith('A') && scorecard.bandFor(20).startsWith('D'));

  console.log('\n── reconciliation ──');
  ok('known fields resolve', reconcile.resolveField('salary') === 'comp_range' && reconcile.resolveField('experience') === 'experience_min');
  ok('unknown fields do not crash', reconcile.resolveField('something_odd') !== undefined);

  console.log('\n── detectors ──');
  const detect = require(path + '/agents/detect');
  ok('salary gap detected', detect.checkCompensation(M, { salary_p50: '72 LPA' }).severity === 'blocking');
  ok('healthy salary raises nothing', detect.checkCompensation(M, { salary_p50: '50 LPA' }) === null);
  ok('thin pool detected', detect.checkPoolDepth(M, { total: 9, passes: [] }).severity === 'blocking');
  ok('deep pool raises nothing', detect.checkPoolDepth(M, { total: 90, passes: [] }) === null);

  console.log('\n── network classification ──');
  const net = require(path + '/agents/net');
  for (const e of ['getaddrinfo ENOTFOUND openrouter.ai', 'connect ECONNREFUSED', 'EAI_AGAIN', 'network is unreachable']) {
    ok(`"${e.slice(0, 28)}" reads as offline`, net.isOfflineError(e));
  }
  for (const e of ['HTTP 429 rate limit', 'insufficient credits', 'HTTP 500 server error']) {
    ok(`"${e}" does NOT read as offline`, !net.isOfflineError(e));
  }
  ok('the message is exact', net.OFFLINE_MESSAGE === 'No Network Found. Connect to Wifi');

  console.log('\n── JD publishing kit ──');
  const pub = require(path + '/agents/publish');
  const JD = { title: 'Head of Digital Marketing', objective: 'Own D2C growth. We want young energetic male candidates.',
    responsibilities: ['Own paid growth'], experience: { years: '4–7 years', must_have: ['D2C'] }, skills: { core: ['GA4'] },
    salary_benchmark: { mandate_budget: 'SECRET-BUDGET' }, swot: { strengths: ['SECRET-SWOT'] }, sop: [{ step: 1, action: 'SECRET-SOP' }],
    where_to_look: [{ source: 'SECRET-SOURCE' }] };
  const kit = pub.buildKit(M, JD, {});
  ok('a version for every board', kit.platforms.length === pub.PLATFORMS.length && kit.platforms.every(p => p.body.length > 20));
  const blob = JSON.stringify(kit.platforms);
  ok('internal strategy never appears in a posting', !/SECRET|45-60 LPA/.test(blob));
  ok('salary only appears when switched on', !/45-60/.test(blob) && /45-60/.test(JSON.stringify(pub.buildKit(M, JD, { showSalary: true }).platforms)));
  ok('biased wording is flagged (age + gender)', kit.wording.some(w => w.category === 'Age') && kit.wording.some(w => w.category === 'Gender'));
  ok('clean wording is not flagged', pub.scanWording('Own the funnel. 5+ years in D2C. Strong analytical skills.').length === 0);
  ok('a posting with no title/company is blocked', pub.buildKit({}, null, {}).blocked === true);
  ok('careers page is HTML and escapes', pub.render('careers', pub.canonical({ ...M, role_title: '<b>x</b>' }, null)).body.includes('&lt;b&gt;'));
  ok('tracker refuses a non-http link', (() => { try { pub.setPosting(999001, 'naukri', { url: 'javascript:alert(1)' }); return false; } catch (e) { return /http/.test(e.message); } })());
  ok('tracker refuses an unknown board', (() => { try { pub.setPosting(999001, 'nope', {}); return false; } catch { return true; } })());
  ok('tracker refuses a bad status', (() => { try { pub.setPosting(999001, 'naukri', { status: 'winning' }); return false; } catch { return true; } })());

  console.log('\n── movement intent ──');
  const intent = require(path + '/agents/intent');
  const NOW = new Date('2026-09-20');
  ok('reads "5 yrs 3 mos"', intent.parseDurationMonths('Jan 2019 - Present · 5 yrs 3 mos', NOW) === 63);
  ok('reads a bare year range', intent.parseDurationMonths('2017 – 2020', NOW) === 36);
  ok('unreadable duration is null, not a guess', intent.parseDurationMonths('a while', NOW) === null);
  const roles = intent.parseExperience(['Editor — Beta Films — 2015 – 2017', 'Senior Editor — Acme Pvt Ltd — Jan 2019 - Present · 5 yrs'], NOW);
  ok('an en-dash date range survives parsing', roles[0].months === 24 && roles[0].company === 'Beta Films');
  const longStay = intent.tenureOf(intent.parseExperience(['Lead — Acme Media — 2024 – Present', 'Editor — Acme Media Pvt Ltd — 2019 – 2024'], NOW));
  ok('a promotion is not read as a fresh start', longStay.company > longStay.inTitle);
  const MI = { comp_range: 'INR 12 LPA - 16 LPA', comp_currency: 'INR', locations: ['Bengaluru'], work_model: 'Hybrid' };
  const strong = intent.evaluate({ cand: { current_company: 'Acme', location: 'Bangalore', est_comp: '₹8–10 LPA' },
    profile: { open_to_work: true, experience: ['Editor — Acme — Jan 2019 - Present · 6 yrs'] }, mandate: MI,
    employer: { news: [{ type: 'layoffs', summary: 'Cut 12% of staff', url: 'https://example.com/a' }] }, now: NOW });
  ok('open-to-work + long stall + pay gap + layoffs → Likely', strong.band === intent.BANDS.likely && strong.score >= 65);
  ok('every point carries evidence and a kind', strong.signals.every(s => s.evidence && s.kind));
  ok('"Bangalore" is not treated as a relocation for Bengaluru', !strong.signals.some(s => s.key === 'location'));
  const settled = intent.evaluate({ cand: { location: 'Pune', est_comp: '₹20 LPA' }, profile: { open_to_work: false,
    experience: ['Lead — Zed — 2026 - Present'] }, mandate: MI, employer: null, now: NOW });
  ok('just joined + budget below pay + relocation → Settled', settled.band === intent.BANDS.settled && settled.score < 45);
  ok('missing facts are listed as unknown, not scored', settled.unknown.some(u => u.key === 'employer'));
  ok('no data at all → "Not enough signal", low confidence', (r => r.band === intent.BANDS.unknown && r.confidence === 'low')(intent.evaluate({ now: NOW })));
  ok('thin evidence never says "Settled"', intent.evaluate({ cand: {}, profile: { open_to_work: false, experience: ['X — Y — 2026 - Present'] }, mandate: {}, now: NOW }).band === intent.BANDS.unknown);
  ok('employer news without a source URL is discarded', intent.sanitiseNews([{ type: 'layoffs', summary: 'x' }, { type: 'layoffs', summary: 'x', url: 'javascript:alert(1)' }]).length === 0);
  ok('unknown news types are discarded', intent.sanitiseNews([{ type: 'vibes', summary: 'x', url: 'https://a.com' }]).length === 0);
  ok('a currency mismatch is not compared', intent.evaluate({ cand: { est_comp: '$90k' }, profile: null, mandate: MI, now: NOW }).unknown.some(u => u.key === 'comp'));
  ok('pay commentary and percentiles are not read as money', (m => m && Math.round(m.min) === 4000000 && Math.round(m.max) === 5000000)(require(path + '/agents/detect').parseMoney(intent.normComp('₹40-50L (P75-90, insurance vertical - modelled)'))));
  ok('pay from the estimate is never called "high confidence" on its own', intent.evaluate({ cand: { est_comp: '₹8-10L' }, profile: { open_to_work: false, experience: ['E — X — 2020 – Present'] }, mandate: MI, now: NOW }).confidence !== 'high');
  ok('guidance always suggests a question', strong.probes.length >= 2 && strong.pitch.length >= 1);
  ok('the caveat travels with every score', /not a fact about this person/.test(strong.caveat));

  console.log('\n── exporters ──');
  const report = require(path + '/agents/report');
  for (const fmt of ['pptx', 'docx', 'xlsx', 'pdf']) {
    try {
      const out = report.buildReport(M, [{ agent: 'scorer', model: 'x', mode: 'live', summary: 's', data: { summary: 's', sections: [{ heading: 'H', bullets: ['a'] }] } }], fmt, '2026-08-24');
      ok(`${fmt} builds`, out.buffer.length > 1000, `${(out.buffer.length / 1024).toFixed(0)} KB`);
    } catch (e) { ok(`${fmt} builds`, false, e.message); }
  }

  console.log(`\n${'═'.repeat(52)}\n  ${pass} passed · ${fail} failed\n${'═'.repeat(52)}`);
  process.exit(fail ? 1 : 0);
})();
