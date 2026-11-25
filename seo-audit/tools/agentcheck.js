// Smoke-test every agent's full run path with the network stubbed.
//
//   node tools/agentcheck.js
//
// Catches the class of bug that keeps costing real runs: a bad field reference,
// a malformed prior output, a broken crawl plan — anything that throws before
// the model is even called. Runs in seconds and spends nothing.
const path = require('path').join(__dirname, '..');
process.chdir(path);

const { db } = require(`${path}/db`);
const llm = require(`${path}/agents/llm`);
const data = require(`${path}/agents/data`);
const crawlers = require(`${path}/agents/crawlers`);
const memory = require(`${path}/agents/memory`);

const FAKE = {
  summary: 'Stub summary for the harness.',
  sections: Array.from({ length: 14 }, (_, i) => ({ heading: `Section ${i + 1}`, bullets: ['a', 'b'] }))
};
llm.deep = async () => ({ text: JSON.stringify(FAKE), truncated: false });
llm.continueFrom = async (k, s, u, partial) => ({ text: partial, complete: true });
llm.complete = async () => JSON.stringify(FAKE);
llm.askModel = async () => '- stub point';
llm.getBrain = () => '';
data.gatherContext = async () => ({ text: 'KEYWORD UNIVERSE — 700 keywords', sources: ['stub'], live: true });
crawlers.crawlForAgent = async () => ({ text: 'stub crawl', sources: ['stub crawl'] });
crawlers.enabled = () => true;
memory.recall = async () => ({ text: '', hits: 0, sources: [] });
memory.remember = async () => ({ stored: 0 });
memory.exactRecall = async () => null;

const MODULES = {
  brand: 'brand', algorithm: 'algorithm', audit_deck: 'auditDeck',
  keyword_planner: 'keywordPlanner', meta_optimiser: 'metaOptimiser',
  technical_audit: 'technicalAudit', wordpress_audit: 'wordpressAudit',
  schema_audit: 'schemaAudit', onpage_audit: 'onpageAudit',
  offpage_audit: 'offpageAudit', execution: 'execution',
  blog_writer: 'blogWriter', blog_optimiser: 'blogOptimiser'
};

function project(id) {
  const p = db.prepare('SELECT * FROM projects WHERE id = ?').get(id)
    || db.prepare('SELECT * FROM projects ORDER BY id DESC LIMIT 1').get();
  for (const k of ['competitors', 'skills', 'scope', 'seo_accounts', 'competitor_handles']) {
    try { p[k] = JSON.parse(p[k]); } catch { /* leave */ }
  }
  return p;
}
const minimal = { id: 999, brand: 'Bare Brand', url: '', category: '', competitors: [], geography: '',
  audience: '', objective: '', period: '', primary_keywords: '', target_keywords: '', narrative: '',
  blog_keywords: '', word_count: '', content_outputs: '', blog_url: '', output_format: 'docx',
  skills: [], scope: {}, seo_accounts: {}, competitor_handles: {} };

const realPriors = pid => db.prepare(
  `SELECT r.agent, r.summary, r.data FROM runs r
   JOIN (SELECT agent, MAX(id) AS mid FROM runs WHERE project_id = ? AND status='done' GROUP BY agent) l
     ON l.mid = r.id`).all(pid);

// Regression guard for the 2026-08-22 crash: one malformed table in a stored run
// broke agents that never touched it, because every agent reads every prior.
const poison = [{ agent: 'technical_audit', summary: 'poisoned', data: JSON.stringify({ summary: 'x', sections: [
  { heading: 'rows as strings', table: { columns: ['a', 'b'], rows: ['one', 'two'] } },
  { heading: 'rows as objects', table: { columns: ['a'], rows: [{ a: 1, b: 2 }] } },
  { heading: 'rows not array',  table: { columns: ['a'], rows: 'nope' } },
  { heading: 'null row',        table: { columns: ['a'], rows: [null, ['b']] } },
  { heading: 'bullets wrong',   bullets: 'not an array' },
  { heading: 'no body' }
] }) }];

(async () => {
  const p = project(Number(process.argv[2]) || 0);
  const cases = [
    [`full brief (#${p.id}) + REAL priors`, p, realPriors(p.id)],
    ['MALFORMED prior (regression guard)', p, poison],
    ['minimal brief', minimal, []],
    // A partial selection: the whole point of optional agents is that a
    // downstream agent must cope when an upstream one was never run.
    ['PARTIAL selection (core only)', p, realPriors(p.id).filter(r =>
      ['brand', 'algorithm', 'audit_deck', 'keyword_planner'].includes(r.agent))]
  ];
  let failures = 0;
  for (const [label, proj, prior] of cases) {
    console.log(`\n=== ${label} ===`);
    for (const [key, file] of Object.entries(MODULES)) {
      try {
        crawlers.planFor(key, proj);
        const out = await require(`${path}/agents/${file}`).run(proj, prior, () => {}, 'fp');
        const ok = out && out.data && Array.isArray(out.data.sections) && out.data.sections.length;
        console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${key.padEnd(17)} sections=${out.data.sections.length}`);
        if (!ok) failures++;
      } catch (e) { failures++; console.log(`  FAIL  ${key.padEnd(17)} ${e.constructor.name}: ${e.message}`); }
    }
  }
  console.log(`\n${failures ? `${failures} FAILURE(S)` : 'ALL AGENTS PASS'}`);
  process.exit(failures ? 1 : 0);
})();
