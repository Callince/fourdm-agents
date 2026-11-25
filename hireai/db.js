// HireAI — SQLite persistence layer (built-in node:sqlite, zero dependencies).
// Node 22.5+ (uses DatabaseSync).
//
// The database is the backbone of the whole network. Every Agent 1 submission is
// stored as a reusable "mandate" keyed by hiring company + role, and EVERY agent
// output is recorded against that mandate with an input fingerprint. A run is
// never repeated for the same mandate + same inputs unless the user explicitly
// asks for a re-run — the stored output is served back instead (no model call,
// no tokens, no crawl spend).
//
// On top of that sits the CANDIDATE LEDGER: the Talent Churner writes candidates
// into it, the Social Validator enriches them, Competitor's Eye benchmarks them
// and the Scorer scores them. One row per person per mandate, so the shortlist
// is a real object the UI can rank, filter and export — not prose buried in a
// model answer.
const { DatabaseSync } = require('node:sqlite');
const path = require('path');
const fs = require('fs');

// HIREAI_DATA_DIR lets a test run use a throwaway database. A second node process
// opening the LIVE database can delete the running server's -wal/-shm files on
// exit, so nothing that is not the service should ever touch data/.
const DATA_DIR = process.env.HIREAI_DATA_DIR || path.join(__dirname, 'data');
try { fs.mkdirSync(DATA_DIR, { recursive: true }); } catch { /* exists */ }

const db = new DatabaseSync(path.join(DATA_DIR, 'hireai.sqlite'));

db.exec(`
  PRAGMA journal_mode = WAL;

  CREATE TABLE IF NOT EXISTS settings (
    key   TEXT PRIMARY KEY,
    value TEXT
  );

  -- One row per Agent 1 submission (a "mandate" — one role to hire for).
  -- Auto-fill pulls the most recent mandate for a given company.
  CREATE TABLE IF NOT EXISTS mandates (
    id                   INTEGER PRIMARY KEY AUTOINCREMENT,
    company              TEXT NOT NULL,                 -- mandatory: the hiring company
    role_title           TEXT NOT NULL DEFAULT '',      -- mandatory: the role being hired for
    job_domain           TEXT DEFAULT '',               -- the domain of the job (Engineering, Sales, Finance…)
    seniority            TEXT DEFAULT '',               -- IC / Manager / Director / VP / CXO …
    url                  TEXT DEFAULT '',               -- company website
    careers_url          TEXT DEFAULT '',               -- careers / jobs page
    industry             TEXT DEFAULT '',               -- category the company plays in
    company_size         TEXT DEFAULT '',               -- headcount band
    company_stage        TEXT DEFAULT '',               -- startup / growth / listed / MNC
    competitors          TEXT DEFAULT '[]',             -- JSON array — talent competitors
    locations            TEXT DEFAULT '[]',             -- JSON array — hiring geographies
    work_model           TEXT DEFAULT '',               -- onsite / hybrid / remote
    openings             TEXT DEFAULT '',               -- number of positions
    experience_min       TEXT DEFAULT '',
    experience_max       TEXT DEFAULT '',
    education            TEXT DEFAULT '',               -- required / preferred education
    must_have_skills     TEXT DEFAULT '[]',             -- JSON array — non-negotiable
    good_to_have_skills  TEXT DEFAULT '[]',             -- JSON array — desirable
    responsibilities     TEXT DEFAULT '',               -- what the person will actually own
    success_metrics      TEXT DEFAULT '',               -- how success is measured in 6/12 months
    reporting_to         TEXT DEFAULT '',
    team_context         TEXT DEFAULT '',               -- team shape, peers, stakeholders
    culture_notes        TEXT DEFAULT '',               -- culture / values fit signals
    comp_currency        TEXT DEFAULT '',
    comp_range           TEXT DEFAULT '',               -- budgeted CTC band
    comp_structure       TEXT DEFAULT '',               -- fixed / variable / ESOP / bonus
    notice_period        TEXT DEFAULT '',               -- acceptable notice / joining window
    timeline             TEXT DEFAULT '',               -- when the role must close
    diversity_goals      TEXT DEFAULT '',               -- DEI targets for this mandate
    deal_breakers        TEXT DEFAULT '',               -- hard exclusions
    sourcing_channels    TEXT DEFAULT '{}',             -- JSON: which talent sources to use
    portal_access        TEXT DEFAULT '{}',             -- JSON: { naukri: true, monster: false, … }
    shortlist_size       TEXT DEFAULT '25',             -- how many candidates the Churner must return
    enrich_contacts      INTEGER DEFAULT 0,             -- opt-in: attempt email/phone lookup (billable)
    pdl_enabled          INTEGER DEFAULT 0,             -- opt-in: use the People Data Labs path for phone
    accept_pattern_emails INTEGER DEFAULT 0,            -- opt-in: accept pattern-derived (lower confidence) emails
    scorecard_weights    TEXT DEFAULT '{}',             -- JSON: { skills:30, experience:25, … }
    output_format        TEXT DEFAULT 'pptx',           -- pptx|docx|xlsx|pdf
    skills               TEXT DEFAULT '[]',             -- JSON array of selected skill ids
    company_handles      TEXT DEFAULT '{}',             -- JSON map { platform: handle|url }, auto-discovered
    competitor_handles   TEXT DEFAULT '{}',             -- JSON { competitor: { platform: handle } }, auto-discovered
    stage                TEXT DEFAULT 'mandate',
    status               TEXT DEFAULT 'active',         -- active | completed
    completed_at         TEXT,                          -- set when the deliverable is generated
    created_at           TEXT DEFAULT (datetime('now')),
    updated_at           TEXT DEFAULT (datetime('now'))
  );

  -- Every agent execution against a mandate. data = JSON output blob for that
  -- agent, so each run is independently retrievable and updatable. cache_key is
  -- the input fingerprint that makes re-runs unnecessary.
  CREATE TABLE IF NOT EXISTS runs (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    mandate_id  INTEGER NOT NULL REFERENCES mandates(id),
    company     TEXT DEFAULT '',                        -- denormalised for company-level lookup
    role_title  TEXT DEFAULT '',
    agent       TEXT NOT NULL,                          -- agent key: background_research|super_chro|…
    model       TEXT DEFAULT '',                        -- resolved model id used for the run
    status      TEXT DEFAULT 'pending',                 -- pending|running|done|error
    mode        TEXT DEFAULT '',                        -- live|cached
    summary     TEXT DEFAULT '',
    data        TEXT DEFAULT '{}',                      -- JSON output
    cache_key   TEXT DEFAULT '',
    error       TEXT,
    -- Timing and the work actually done, so a run can be accounted for after the
    -- fact and the next one can be estimated before it starts.
    started_at  TEXT,
    finished_at TEXT,
    duration_ms INTEGER,
    activity    TEXT DEFAULT '{}',                      -- JSON: counters + phase timings
    created_at  TEXT DEFAULT (datetime('now')),
    updated_at  TEXT DEFAULT (datetime('now'))
  );

  -- THE CANDIDATE LEDGER. One row per person per mandate. The Talent Churner
  -- creates rows; the Social Validator, Competitor's Eye and the Scorer update
  -- the row they matched rather than emitting a parallel list — so the shortlist
  -- stays one object all the way to the export.
  CREATE TABLE IF NOT EXISTS candidates (
    id                INTEGER PRIMARY KEY AUTOINCREMENT,
    mandate_id        INTEGER NOT NULL REFERENCES mandates(id),
    ident             TEXT NOT NULL,                    -- stable identity key (profile url or normalised name+company)
    name              TEXT DEFAULT '',
    headline          TEXT DEFAULT '',
    current_title     TEXT DEFAULT '',
    current_company   TEXT DEFAULT '',
    location          TEXT DEFAULT '',
    profile_url       TEXT DEFAULT '',
    other_profiles    TEXT DEFAULT '{}',                -- JSON { github, x, personal, … }
    source            TEXT DEFAULT '',                  -- linkedin|naukri|github|referral|open web
    source_detail     TEXT DEFAULT '',
    experience_years  TEXT DEFAULT '',
    education         TEXT DEFAULT '',
    skills            TEXT DEFAULT '[]',                -- JSON array
    career_track      TEXT DEFAULT '',                  -- the trajectory in one line
    fit_notes         TEXT DEFAULT '',                  -- why the Churner surfaced them
    is_competitor     INTEGER DEFAULT 0,                -- currently at a named talent competitor
    est_comp          TEXT DEFAULT '',                  -- modelled current compensation
    -- Contact details. NEVER model-generated: these are written only by the
    -- enrichment layer from a real source, and carry that source with them.
    email             TEXT DEFAULT '',
    phone             TEXT DEFAULT '',
    contact_source    TEXT DEFAULT '',                  -- which actor/source produced it
    contact_status    TEXT DEFAULT 'not_attempted',     -- not_attempted|found|partial|not_found
    contact_confidence TEXT DEFAULT '',                 -- verified|accepted|pattern — never blank when an email exists
    social            TEXT DEFAULT '{}',                -- JSON — Social Validator output
    social_scores     TEXT DEFAULT '{}',                -- JSON {sentiment, intelligence, professional_knowledge}
    beyond_resume     TEXT DEFAULT '',                  -- the "beyond the CV" read
    competitor_fit    REAL,                             -- 1-5 fit vs the competitor bench (Competitor's Eye)
    competitor_notes  TEXT DEFAULT '',
    flags             TEXT DEFAULT '[]',                -- JSON array of risks / watch-outs
    score             REAL,                             -- final balanced-scorecard total
    band              TEXT DEFAULT '',                  -- e.g. A / B / C or Strong / Possible / No
    rank              INTEGER,
    scorecard         TEXT DEFAULT '[]',                -- JSON [{criterion, weight, score, evidence}]
    rationale         TEXT DEFAULT '',                  -- why they scored what they scored
    evidence          TEXT DEFAULT '[]',                -- JSON array of cited sources
    stage             TEXT DEFAULT 'sourced',           -- sourced|validated|benchmarked|scored
    created_at        TEXT DEFAULT (datetime('now')),
    updated_at        TEXT DEFAULT (datetime('now')),
    UNIQUE(mandate_id, ident)
  );

  -- THE BALANCED SCORECARD. Proposed by The Super CHRO against category norms,
  -- then editable by the user. Weights live here, NOT inside a model answer, so
  -- changing one re-scores the whole shortlist by arithmetic — no model call.
  CREATE TABLE IF NOT EXISTS scorecard_criteria (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    mandate_id   INTEGER NOT NULL REFERENCES mandates(id),
    name         TEXT NOT NULL,
    description  TEXT DEFAULT '',
    weight       REAL DEFAULT 0,
    anchor_1     TEXT DEFAULT '',                       -- what a score of 1 looks like
    anchor_3     TEXT DEFAULT '',                       -- what a score of 3 looks like
    anchor_5     TEXT DEFAULT '',                       -- what a score of 5 looks like
    evidence     TEXT DEFAULT '',                       -- what evidence is admissible
    category_norm TEXT DEFAULT '',                      -- how the category typically weights this
    owner        TEXT DEFAULT 'chro',                   -- chro|user|competitors_eye
    position     INTEGER DEFAULT 0,
    created_at   TEXT DEFAULT (datetime('now')),
    UNIQUE(mandate_id, name)
  );

  -- The Job Description document produced by The Super CHRO — a first-class
  -- deliverable, editable and exportable on its own.
  CREATE TABLE IF NOT EXISTS job_descriptions (
    mandate_id   INTEGER PRIMARY KEY REFERENCES mandates(id),
    data         TEXT DEFAULT '{}',                     -- JSON: the full JD document
    updated_at   TEXT DEFAULT (datetime('now'))
  );

  -- Category + competitor benchmark data from Competitor's Eye, kept structured
  -- so the dashboard can chart it and the Scorer can reconcile against it.
  CREATE TABLE IF NOT EXISTS market_benchmarks (
    mandate_id   INTEGER PRIMARY KEY REFERENCES mandates(id),
    category     TEXT DEFAULT '{}',                     -- JSON: demand, usage, avg headcount, salary, education
    competitors  TEXT DEFAULT '[]',                     -- JSON array: one entry per competitor incumbent
    updated_at   TEXT DEFAULT (datetime('now'))
  );

  -- THE SOURCED POOL — every profile the crawler actually scraped, before any
  -- judgement is applied. The Talent Churner's shortlist is a SELECTION from
  -- this, and the user needs to see both: the raw pool tells them how deep the
  -- market really is, and which people the agent chose to leave out.
  CREATE TABLE IF NOT EXISTS sourced_profiles (
    id               INTEGER PRIMARY KEY AUTOINCREMENT,
    mandate_id       INTEGER NOT NULL REFERENCES mandates(id),
    ident            TEXT NOT NULL,                     -- same identity key as the ledger
    name             TEXT DEFAULT '',
    headline         TEXT DEFAULT '',
    current_title    TEXT DEFAULT '',
    current_company  TEXT DEFAULT '',
    location         TEXT DEFAULT '',
    profile_url      TEXT DEFAULT '',
    experience_years TEXT DEFAULT '',
    education        TEXT DEFAULT '',
    skills           TEXT DEFAULT '[]',
    experience       TEXT DEFAULT '[]',
    open_to_work     INTEGER DEFAULT 0,
    search_pass      TEXT DEFAULT '',                   -- which search surfaced them
    source           TEXT DEFAULT 'linkedin',
    shortlisted      INTEGER DEFAULT 0,                 -- did the Churner put them forward?
    reconstructed    INTEGER DEFAULT 0,                 -- 1 = rebuilt from the shortlist, not a real crawl record
    created_at       TEXT DEFAULT (datetime('now')),
    UNIQUE(mandate_id, ident)
  );

  -- BRIEF vs REALITY. Every agent that finds a gap between what the mandate asks
  -- for and what the market actually supplies records it here as a proposed
  -- change. The user accepts or rejects; an accepted change is written back to
  -- the mandate, so every agent that runs afterwards works from the corrected
  -- brief rather than repeating the same finding.
  CREATE TABLE IF NOT EXISTS brief_adjustments (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    mandate_id    INTEGER NOT NULL REFERENCES mandates(id),
    agent         TEXT NOT NULL,                        -- which agent raised it
    field         TEXT NOT NULL,                        -- the mandate field it targets
    label         TEXT DEFAULT '',                      -- human name for that field
    current_value TEXT DEFAULT '',
    proposed_value TEXT DEFAULT '',
    reason        TEXT DEFAULT '',                      -- why the market says so
    evidence      TEXT DEFAULT '',                      -- what backs it
    impact        TEXT DEFAULT '',                      -- what changes if accepted
    severity      TEXT DEFAULT 'medium',                -- blocking|high|medium|low
    status        TEXT DEFAULT 'pending',               -- pending|accepted|rejected
    applied_value TEXT DEFAULT '',                      -- what was actually written (user may edit)
    created_at    TEXT DEFAULT (datetime('now')),
    resolved_at   TEXT,
    UNIQUE(mandate_id, agent, field, proposed_value)
  );

  -- Generated deliverables.
  CREATE TABLE IF NOT EXISTS outputs (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    mandate_id   INTEGER NOT NULL REFERENCES mandates(id),
    agent        TEXT NOT NULL,
    title        TEXT NOT NULL,
    format       TEXT NOT NULL,                         -- pptx|docx|xlsx|pdf
    filename     TEXT NOT NULL,
    summary      TEXT,
    created_at   TEXT DEFAULT (datetime('now'))
  );

  -- Per-mandate context files (any extension). Raw bytes live on disk under
  -- data/context/<mandate_id>/; extracted text (capped) is stored here for
  -- injection into agent prompts — JDs, org charts, comp bands, past scorecards.
  CREATE TABLE IF NOT EXISTS context_files (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    project_id  INTEGER NOT NULL REFERENCES mandates(id),
    filename    TEXT NOT NULL,
    ext         TEXT DEFAULT '',
    kind        TEXT DEFAULT 'binary',                  -- text|office|pdf|binary
    bytes       INTEGER DEFAULT 0,
    chars       INTEGER DEFAULT 0,
    text        TEXT DEFAULT '',                        -- extracted text (capped)
    created_at  TEXT DEFAULT (datetime('now'))
  );

  CREATE INDEX IF NOT EXISTS idx_ctx_project      ON context_files(project_id);
  CREATE INDEX IF NOT EXISTS idx_mandates_company ON mandates(company);
  CREATE INDEX IF NOT EXISTS idx_runs_mandate     ON runs(mandate_id);
  CREATE INDEX IF NOT EXISTS idx_runs_company     ON runs(company);
  CREATE INDEX IF NOT EXISTS idx_runs_cache       ON runs(cache_key);
  CREATE INDEX IF NOT EXISTS idx_cand_mandate     ON candidates(mandate_id);
  CREATE INDEX IF NOT EXISTS idx_cand_score       ON candidates(mandate_id, score DESC);
  CREATE INDEX IF NOT EXISTS idx_outputs_mandate  ON outputs(mandate_id);
  CREATE INDEX IF NOT EXISTS idx_crit_mandate     ON scorecard_criteria(mandate_id, position);
  CREATE INDEX IF NOT EXISTS idx_pool_mandate     ON sourced_profiles(mandate_id, shortlisted);
  CREATE INDEX IF NOT EXISTS idx_adj_mandate      ON brief_adjustments(mandate_id, status);
`);

// --- migrations (add columns to already-created DBs; ignored if present) -----
for (const [table, col, def] of [
  ['mandates',  'portal_access',     "TEXT DEFAULT '{}'"],
  ['mandates',  'scorecard_weights', "TEXT DEFAULT '{}'"],
  ['mandates',  'careers_url',       "TEXT DEFAULT ''"],
  ['runs',      'role_title',        "TEXT DEFAULT ''"],
  ['candidates','other_profiles',    "TEXT DEFAULT '{}'"],
  ['candidates','beyond_resume',     "TEXT DEFAULT ''"],
  ['candidates','email',             "TEXT DEFAULT ''"],
  ['candidates','phone',             "TEXT DEFAULT ''"],
  ['candidates','contact_source',    "TEXT DEFAULT ''"],
  ['candidates','contact_status',    "TEXT DEFAULT 'not_attempted'"],
  ['candidates','social_scores',     "TEXT DEFAULT '{}'"],
  ['candidates','competitor_fit',    "REAL"],
  ['candidates','competitor_notes',  "TEXT DEFAULT ''"],
  ['mandates',  'enrich_contacts',   "INTEGER DEFAULT 0"],
  ['mandates',  'pdl_enabled',       "INTEGER DEFAULT 0"],
  ['mandates',  'accept_pattern_emails', "INTEGER DEFAULT 0"],
  ['candidates','contact_confidence', "TEXT DEFAULT ''"],
  ['sourced_profiles','reconstructed', "INTEGER DEFAULT 0"],
  ['mandates',  'status',            "TEXT DEFAULT 'active'"],
  ['mandates',  'completed_at',      "TEXT"],
  ['runs',      'started_at',        "TEXT"],
  ['runs',      'finished_at',       "TEXT"],
  ['runs',      'duration_ms',       "INTEGER"],
  ['runs',      'activity',          "TEXT DEFAULT '{}'"],
  // Movement intent — how likely a shortlisted person is to entertain a move.
  ['candidates','intent',            "TEXT DEFAULT '{}'"],
  ['candidates','intent_score',      "REAL"],
  ['candidates','intent_band',       "TEXT DEFAULT ''"],
  ['candidates','intent_at',         "TEXT"]
]) {
  try { db.exec(`ALTER TABLE ${table} ADD COLUMN ${col} ${def}`); } catch { /* column exists */ }
}

// JD publishing tracker + cached employer news. Additive tables only.
//  - jd_postings: WHAT THE USER REPORTS about each board. HireAI never posts on
//    the user's behalf, so every value here was typed in by a person.
//  - employer_signals: dated, sourced news about a company (layoffs, funding
//    stress…), cached per company so two mandates never pay for the same lookup.
db.exec(`
  CREATE TABLE IF NOT EXISTS jd_postings (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    mandate_id   INTEGER NOT NULL REFERENCES mandates(id),
    platform     TEXT NOT NULL,
    status       TEXT DEFAULT 'draft',                  -- draft|posted|live|paused|closed
    posting_url  TEXT DEFAULT '',
    applicants   INTEGER,
    notes        TEXT DEFAULT '',
    posted_at    TEXT,
    updated_at   TEXT DEFAULT (datetime('now')),
    UNIQUE(mandate_id, platform)
  );
  CREATE TABLE IF NOT EXISTS employer_signals (
    company_key  TEXT PRIMARY KEY,
    company      TEXT DEFAULT '',
    data         TEXT DEFAULT '{}',
    checked_at   TEXT DEFAULT (datetime('now'))
  );
`);

function getSetting(key) {
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key);
  return row ? row.value : null;
}
function setSetting(key, value) {
  db.prepare('INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value')
    .run(key, String(value ?? ''));
}

module.exports = { db, getSetting, setSetting };
