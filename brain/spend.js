// The Brain — Anthropic spend tracking.
//
// Anthropic publishes no balance endpoint, so the only honest way to warn before
// a spend cap is hit is to meter what this app itself spends: capture the token
// usage every Anthropic call returns, price it, and accumulate.
//
// LIMIT OF THIS APPROACH — say it plainly in the UI: this counts only calls made
// by the Brain. Anything else billing the same key (Claude Code, another app, a
// script) is invisible here, so the real account total is this number or higher,
// never lower. The console spend limit remains the only hard stop.
const { db, getSetting, setSetting } = require('./db');

// USD per million tokens, from the Anthropic pricing table.
const PRICING = {
  'claude-fable-5':            { in: 10.00, out: 50.00 },
  'claude-mythos-5':           { in: 10.00, out: 50.00 },
  'claude-opus-4-8':           { in: 5.00,  out: 25.00 },
  'claude-opus-4-7':           { in: 5.00,  out: 25.00 },
  'claude-opus-4-6':           { in: 5.00,  out: 25.00 },
  'claude-sonnet-5':           { in: 3.00,  out: 15.00 },
  'claude-sonnet-4-6':         { in: 3.00,  out: 15.00 },
  'claude-haiku-4-5':          { in: 1.00,  out: 5.00 },
  'claude-haiku-4-5-20251001': { in: 1.00,  out: 5.00 }
};

// Cache reads bill at ~0.1x input; cache writes at ~1.25x (5-minute TTL).
const CACHE_READ_MULT = 0.10;
const CACHE_WRITE_MULT = 1.25;

db.exec(`
  CREATE TABLE IF NOT EXISTS spend (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    model         TEXT NOT NULL,
    input_tokens  INTEGER DEFAULT 0,
    output_tokens INTEGER DEFAULT 0,
    cache_read    INTEGER DEFAULT 0,
    cache_write   INTEGER DEFAULT 0,
    cost_usd      REAL DEFAULT 0,
    created_at    TEXT DEFAULT (datetime('now'))
  );
  CREATE INDEX IF NOT EXISTS idx_spend_created ON spend(created_at);
`);

const DEFAULT_LIMIT = 50;
const DEFAULT_WARN = 40;

const limit = () => Number(getSetting('anthropic_spend_limit') ?? DEFAULT_LIMIT) || DEFAULT_LIMIT;
const warnAt = () => Number(getSetting('anthropic_spend_warn') ?? DEFAULT_WARN) || DEFAULT_WARN;

function priceFor(model) {
  if (PRICING[model]) return PRICING[model];
  // Unknown id — price it as Opus rather than as free, so an unrecognised model
  // never silently under-reports spend.
  return PRICING['claude-opus-4-8'];
}

function costOf(model, u = {}) {
  const p = priceFor(model);
  const inTok = Number(u.input_tokens) || 0;
  const outTok = Number(u.output_tokens) || 0;
  const cRead = Number(u.cache_read_input_tokens) || 0;
  const cWrite = Number(u.cache_creation_input_tokens) || 0;
  return (
    (inTok * p.in) +
    (outTok * p.out) +
    (cRead * p.in * CACHE_READ_MULT) +
    (cWrite * p.in * CACHE_WRITE_MULT)
  ) / 1_000_000;
}

// Called after every Anthropic-direct call that returns usage.
function record(model, usage) {
  if (!usage) return 0;
  const cost = costOf(model, usage);
  db.prepare(
    `INSERT INTO spend(model, input_tokens, output_tokens, cache_read, cache_write, cost_usd)
     VALUES(?,?,?,?,?,?)`
  ).run(
    model,
    Number(usage.input_tokens) || 0,
    Number(usage.output_tokens) || 0,
    Number(usage.cache_read_input_tokens) || 0,
    Number(usage.cache_creation_input_tokens) || 0,
    cost
  );
  return cost;
}

// Billing cycles are calendar-month on Anthropic, so that is the window that
// matters for a monthly cap.
function summary() {
  const monthStart = new Date();
  monthStart.setUTCDate(1);
  monthStart.setUTCHours(0, 0, 0, 0);
  const since = monthStart.toISOString().slice(0, 19).replace('T', ' ');

  const month = db.prepare(
    `SELECT COALESCE(SUM(cost_usd),0) c, COUNT(*) n FROM spend WHERE created_at >= ?`
  ).get(since);
  const all = db.prepare('SELECT COALESCE(SUM(cost_usd),0) c, COUNT(*) n FROM spend').get();

  const byModel = db.prepare(
    `SELECT model, COALESCE(SUM(cost_usd),0) c, COUNT(*) n
       FROM spend WHERE created_at >= ? GROUP BY model ORDER BY c DESC`
  ).all(since);

  const spent = month.c;
  const lim = limit();
  const warn = warnAt();

  return {
    monthSpend: spent,
    monthCalls: month.n,
    allTimeSpend: all.c,
    allTimeCalls: all.n,
    limit: lim,
    warnAt: warn,
    remaining: Math.max(0, lim - spent),
    percent: lim > 0 ? Math.min(100, (spent / lim) * 100) : 0,
    warning: spent >= warn,
    overLimit: spent >= lim,
    byModel: byModel.map(r => ({ model: r.model, cost: r.c, calls: r.n })),
    // The tracked-vs-actual caveat, carried with the data so the UI can't drop it.
    caveat: 'Counts only calls made by the Brain. Other apps billing the same Anthropic key are not included, so your real account total may be higher.'
  };
}

function setLimits({ limit: l, warnAt: w }) {
  if (Number.isFinite(Number(l)) && Number(l) > 0) setSetting('anthropic_spend_limit', String(Number(l)));
  if (Number.isFinite(Number(w)) && Number(w) > 0) setSetting('anthropic_spend_warn', String(Number(w)));
  return summary();
}

module.exports = { record, summary, setLimits, costOf, PRICING };
