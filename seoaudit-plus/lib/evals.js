// AI evaluation harness (plan v4 section 9, upgrade 12).
//
// Every AI capability that labels or parses data has a GOLD SET in test/gold/.
// Before a model, role or prompt change is accepted, the capability runs on its
// gold set and its accuracy is recorded against (capability, engine, model,
// prompt version). The registry refuses a change whose latest evaluation is
// below the capability's target (intent: 90%) unless an admin overrides it.
const fs = require('fs');
const path = require('path');
const db = require('../db');

db.db.exec(`CREATE TABLE IF NOT EXISTS ai_eval (id INTEGER PRIMARY KEY AUTOINCREMENT, capability TEXT, engine TEXT, model TEXT, prompt_version TEXT, n INTEGER, correct INTEGER, accuracy REAL, target REAL, passed INTEGER, confusion TEXT, ms INTEGER, at INTEGER);`);
const GOLD = path.join(__dirname, '..', 'test', 'gold');
const TARGET = { intent: 0.9, aiparse: 0.95 };

const INTENT_SYSTEM = `You label the search intent of keywords. Definitions:
- informational: the searcher wants to learn or understand (how, what, why, guides, problems, specs explained).
- commercial: the searcher is comparing or researching options before buying (best, top, vs, compare, reviews, ratings, which is better).
- transactional: the searcher is ready to act — any PRICE or COST query (price, on-road price, cost in a city), offers, discounts, sale, EMI, booking, buy, order, apply, and "showroom / dealer / store near me".
- navigational: the searcher wants one specific site or brand: the brand name alone, its login, app, website, customer care, contact or service centre, or a retailer/marketplace name with a product (the searcher wants that retailer's site).
Examples (other categories): "iphone 16 price" → transactional; "laptop reviews" → commercial; "samsung tv emi" → transactional; "bike showroom near me" → transactional;
"amazon fresh vegetables" → navigational; "how does a heat pump work" → informational; "honda vs hero bikes" → commercial; "zomato customer care" → navigational.
Return JSON only.`;
// Deterministic rules first (what code can decide, code decides); the model labels the rest.
const RULES = [
  [/\b(how|what|why|when|guide|meaning|explained|difference between)\b/, 'informational'],
  [/\b(price|prices|cost|on[- ]road|emi|offer|offers|discount|sale|deal|deals|buy|order|book|booking|apply)\b|\bnear me\b/, 'transactional'],
  [/\b(best|top|vs|versus|compare|comparison|review|reviews|rating|ratings|which is better)\b/, 'commercial'],
  [/\b(login|sign in|customer care|contact number|service cent(er|re)|official website|app)\b|^(amazon|flipkart|myntra|meesho)\b/, 'navigational']
];
const ruleIntent = k => { for (const [re, l] of RULES) if (re.test(k)) return l; return null; };
async function classifyIntent(keywords, assignment) {
  const llm = require('./llm'), models = require('./models');
  const a = assignment || models.one('intent');
  const out = {};
  for (const k of keywords) { const l = ruleIntent(String(k).toLowerCase()); if (l) out[String(k).toLowerCase()] = l; }
  const rest = keywords.filter(k => !out[String(k).toLowerCase()]);
  for (let i = 0; i < rest.length; i += 25) {
    const part = rest.slice(i, i + 25);
    const r = await llm.runAgent('intent', a, INTENT_SYSTEM, `Keywords: ${JSON.stringify(part)}\nReturn {"items":[{"keyword":"...","intent":"informational|commercial|transactional|navigational"}]}`, { maxTokens: 1500, temperature: 0 });
    for (const x of ((r.data || {}).items || [])) if (x && x.keyword) out[String(x.keyword).toLowerCase()] = String(x.intent || '').toLowerCase();
  }
  return out;
}
async function run(capability = 'intent') {
  const file = path.join(GOLD, `${capability}.json`);
  if (!fs.existsSync(file)) throw new Error(`no gold set for ${capability}`);
  const gold = JSON.parse(fs.readFileSync(file, 'utf8'));
  const models = require('./models');
  const a = models.one(capability);
  const t0 = Date.now();
  let pred = {};
  if (capability === 'intent') pred = await classifyIntent(gold.items.map(x => x[0]), a);
  else throw new Error(`no runner for ${capability}`);
  const confusion = {};
  let correct = 0;
  for (const [kw, label] of gold.items) { const p = pred[kw] || 'none'; if (p === label) correct++; const k = `${label}→${p}`; confusion[k] = (confusion[k] || 0) + 1; }
  const n = gold.items.length, acc = n ? correct / n : 0, target = TARGET[capability] || 0.9;
  const misses = gold.items.filter(([kw, l]) => pred[kw] !== l).slice(0, 30).map(([kw, l]) => ({ keyword: kw, gold: l, got: pred[kw] || null }));
  db.db.prepare('INSERT INTO ai_eval(capability, engine, model, prompt_version, n, correct, accuracy, target, passed, confusion, ms, at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)')
    .run(capability, a.provider, a.role || a.id, a.prompt_version_intent || 'intent-v2', n, correct, acc, target, acc >= target ? 1 : 0, JSON.stringify({ confusion, misses }), Date.now() - t0, Date.now());
  return { capability, engine: a.provider === 'engine' ? 'AI engine' : a.name, role: a.name, n, correct, accuracy: Math.round(acc * 1000) / 10, target: target * 100, passed: acc >= target, misses, ms: Date.now() - t0 };
}
const history = (capability) => db.db.prepare(`SELECT * FROM ai_eval ${capability ? 'WHERE capability = ?' : ''} ORDER BY id DESC LIMIT 50`).all(...(capability ? [capability] : []))
  .map(r => ({ ...r, confusion: JSON.parse(r.confusion || '{}') }));
const gated = () => Object.keys(TARGET);
module.exports = { run, history, classifyIntent, ruleIntent, gated, TARGET, INTENT_SYSTEM };
