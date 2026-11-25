'use strict';
// Schema. Two rules shape it and both come from the architecture:
//
// 1. Every ingested row names the snapshot it came from. Provenance is a foreign
//    key, not a comment, because the query engine has to be able to stamp source
//    and as-of date on every cell it returns and an auditor has to be able to
//    trace a number back to a file.
//
// 2. This file defines the COMMONS plane only — data the platform may lawfully
//    own and redistribute. No currency table lives here. Tenant vault tables
//    arrive in Stage 4 in their own per-tenant schema with their own keys.

const { DatabaseSync } = require('node:sqlite');
const fs = require('node:fs');
const path = require('node:path');

const DATA_DIR = path.join(__dirname, 'data');
if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });

const db = new DatabaseSync(path.join(DATA_DIR, 'commons.db'));
db.exec('PRAGMA journal_mode = WAL');
db.exec('PRAGMA foreign_keys = ON');

db.exec(`
-- Where data may come from, and under what licence it may be redistributed.
CREATE TABLE IF NOT EXISTS sources (
  key           TEXT PRIMARY KEY,
  name          TEXT NOT NULL,
  url           TEXT,
  class         TEXT NOT NULL,   -- government | regulator | broadcaster | platform | licensed
  licence_class TEXT NOT NULL,   -- public | platform_terms | licensed | tenant_vault
  cadence       TEXT,
  notes         TEXT
);

-- One fetch of one source. Every fact points at one of these.
CREATE TABLE IF NOT EXISTS snapshots (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  source_key  TEXT NOT NULL REFERENCES sources(key),
  fetched_at  TEXT NOT NULL,
  as_on       TEXT,              -- the date the SOURCE states, not the fetch date
  sha256      TEXT,
  bytes       INTEGER,
  row_count   INTEGER,
  status      TEXT NOT NULL,     -- ok | partial | failed
  note        TEXT,
  artefact    TEXT               -- path to the retained raw file, where kept
);
CREATE INDEX IF NOT EXISTS idx_snap_source ON snapshots(source_key, fetched_at DESC);

CREATE TABLE IF NOT EXISTS broadcasters (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  cin         TEXT UNIQUE,       -- populated on all 918 register rows; the best join key
  legal_name  TEXT NOT NULL,
  norm_name   TEXT NOT NULL,
  first_seen  TEXT NOT NULL,
  last_seen   TEXT NOT NULL,
  snapshot_id INTEGER REFERENCES snapshots(id)
);
CREATE INDEX IF NOT EXISTS idx_bc_norm ON broadcasters(norm_name);

CREATE TABLE IF NOT EXISTS channels (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  canonical_name  TEXT NOT NULL,
  norm_name       TEXT NOT NULL,
  broadcaster_id  INTEGER REFERENCES broadcasters(id),
  mib_category    TEXT,          -- regulatory flag, never a genre
  trai_genre      TEXT,          -- canonical genre; pay channels only
  permission_type TEXT,
  satellite       TEXT,
  satellite_type  TEXT,          -- Indian | Foreign
  pay_fta         TEXT,          -- pay | fta | unknown
  mrp             REAL,
  sd_hd           TEXT,
  lang_raw        TEXT,
  status          TEXT NOT NULL DEFAULT 'permitted',   -- permitted | cancelled
  cancelled_on    TEXT,
  cancel_reason   TEXT,
  first_seen      TEXT NOT NULL,
  last_seen       TEXT NOT NULL,
  UNIQUE(norm_name, broadcaster_id)
);
CREATE INDEX IF NOT EXISTS idx_ch_norm   ON channels(norm_name);
CREATE INDEX IF NOT EXISTS idx_ch_status ON channels(status);
CREATE INDEX IF NOT EXISTS idx_ch_genre  ON channels(trai_genre);

-- Names differ across every source. Keep them all and resolve to one canonical id.
CREATE TABLE IF NOT EXISTS channel_names (
  channel_id  INTEGER NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
  source_key  TEXT NOT NULL REFERENCES sources(key),
  name_raw    TEXT NOT NULL,
  snapshot_id INTEGER REFERENCES snapshots(id),
  PRIMARY KEY (channel_id, source_key, name_raw)
);

-- Language is multi-valued, so it is rows rather than a column. is_catchall marks
-- "All Indian Scheduled language" as the blanket permission it is, not a language.
CREATE TABLE IF NOT EXISTS channel_languages (
  channel_id  INTEGER NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
  iso639_3    TEXT,
  iso639_1    TEXT,
  name        TEXT,
  is_catchall INTEGER NOT NULL DEFAULT 0,
  catchall_kind TEXT,
  raw         TEXT,
  PRIMARY KEY (channel_id, iso639_3, catchall_kind)
);

-- Versioned by fiscal year, never a boolean: the FY27 cycle alone saw 14 channels
-- added, 29 removed and 7 LCN moves effective 1 April 2026.
CREATE TABLE IF NOT EXISTS carriage (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  channel_id     INTEGER NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
  platform       TEXT NOT NULL,     -- freedish | dth | mso | iptv
  lcn            INTEGER,
  pack           TEXT,
  fiscal_year    TEXT NOT NULL,     -- FY27
  freedish_bucket TEXT,
  snapshot_id    INTEGER REFERENCES snapshots(id),
  UNIQUE(channel_id, platform, fiscal_year, lcn)
);

CREATE TABLE IF NOT EXISTS bouquets (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  broadcaster  TEXT NOT NULL,
  name         TEXT NOT NULL,
  mrp          REAL,
  as_on        TEXT,
  snapshot_id  INTEGER REFERENCES snapshots(id),
  UNIQUE(broadcaster, name, as_on)
);

CREATE TABLE IF NOT EXISTS bouquet_channels (
  bouquet_id   INTEGER NOT NULL REFERENCES bouquets(id) ON DELETE CASCADE,
  channel_id   INTEGER REFERENCES channels(id),
  channel_raw  TEXT NOT NULL,
  alacarte_mrp REAL,
  PRIMARY KEY (bouquet_id, channel_raw)
);

CREATE TABLE IF NOT EXISTS msos (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  name          TEXT NOT NULL,
  norm_name     TEXT NOT NULL,
  state         TEXT,
  state_code    TEXT,
  entity_type   TEXT,
  registration_no TEXT,
  issued_on     TEXT,
  valid_upto    TEXT,
  snapshot_id   INTEGER REFERENCES snapshots(id),
  UNIQUE(norm_name, registration_no)
);
CREATE INDEX IF NOT EXISTS idx_mso_state ON msos(state_code);

CREATE TABLE IF NOT EXISTS geo_states (
  code           TEXT PRIMARY KEY,
  name           TEXT NOT NULL,
  barc_market    TEXT,
  coverage_class TEXT NOT NULL,
  note           TEXT
);

-- Observed schedule. Collection starts on day one of Stage 1 so that the Fixed
-- Point Chart in Stage 2 falls out of thirteen weeks of accumulation for free.
CREATE TABLE IF NOT EXISTS airings (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  channel_id   INTEGER REFERENCES channels(id),
  channel_ref  TEXT NOT NULL,      -- platform's own channel identifier
  platform     TEXT NOT NULL,      -- jiotv | airtel | tataplay | dishtv
  air_date     TEXT NOT NULL,      -- the D-1 date this row describes
  start_ts     INTEGER NOT NULL,   -- epoch seconds
  end_ts       INTEGER,
  title_raw    TEXT NOT NULL,
  title_norm   TEXT NOT NULL,
  captured_at  TEXT NOT NULL,
  snapshot_id  INTEGER REFERENCES snapshots(id),
  UNIQUE(platform, channel_ref, start_ts, title_norm)
);
CREATE INDEX IF NOT EXISTS idx_air_date ON airings(air_date);
CREATE INDEX IF NOT EXISTS idx_air_ch   ON airings(channel_id, air_date);

-- One row per calendar day per platform, so a gap in D-1 collection is visible
-- as a gap rather than inferred from an absence of rows.
CREATE TABLE IF NOT EXISTS capture_log (
  air_date    TEXT NOT NULL,
  platform    TEXT NOT NULL,
  status      TEXT NOT NULL,       -- ok | partial | failed | skipped
  channels    INTEGER DEFAULT 0,
  airings     INTEGER DEFAULT 0,
  note        TEXT,
  ran_at      TEXT NOT NULL,
  PRIMARY KEY (air_date, platform)
);

-- The verification gate: every discrepancy between sources is recorded and
-- explained rather than smoothed away.
CREATE TABLE IF NOT EXISTS reconciliations (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  ran_at     TEXT NOT NULL,
  check_key  TEXT NOT NULL,
  left_src   TEXT, left_value TEXT,
  right_src  TEXT, right_value TEXT,
  delta      TEXT,
  verdict    TEXT NOT NULL,        -- explained | unexplained | informational
  explanation TEXT
);
CREATE INDEX IF NOT EXISTS idx_rec_run ON reconciliations(ran_at DESC);

CREATE TABLE IF NOT EXISTS settings (
  key   TEXT PRIMARY KEY,
  value TEXT
);
`);

// ---------------------------------------------------------------------------
// Programme layer (Stage 2 slice), added 2026-09-13.
//
// JioTV serves SEVEN days back and SEVEN days forward, not the "1 to 2 days"
// the architecture document assumed, so a complete fifteen-day programme chart
// per channel is available immediately rather than after a week of D-1 capture.
// ---------------------------------------------------------------------------
db.exec(`
-- Every channel a platform lists, whether or not it resolves to the MIB
-- register. JioTV lists 1,190; the register permits 918 plus 35 Doordarshan.
CREATE TABLE IF NOT EXISTS platform_channels (
  platform      TEXT NOT NULL,
  ref           TEXT NOT NULL,
  name          TEXT NOT NULL,
  genre         TEXT,          -- the platform's own category, per-platform only
  language      TEXT,
  lcn           INTEGER,
  hd            INTEGER,
  channel_id    INTEGER REFERENCES channels(id),
  first_seen    TEXT NOT NULL,
  last_seen     TEXT NOT NULL,
  PRIMARY KEY (platform, ref)
);
CREATE INDEX IF NOT EXISTS idx_pc_name ON platform_channels(name);

-- One row per programme per channel. Built deterministically from airings.
CREATE TABLE IF NOT EXISTS programmes (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  platform      TEXT NOT NULL,
  channel_ref   TEXT NOT NULL,
  channel_id    INTEGER REFERENCES channels(id),
  title         TEXT NOT NULL,
  title_norm    TEXT NOT NULL,
  show_id       TEXT,
  genres        TEXT,          -- JSON array; classification is a fact, not expression
  category      TEXT,          -- Series | Movie | Event | ...
  language      TEXT,
  airings       INTEGER NOT NULL DEFAULT 0,
  observed      INTEGER NOT NULL DEFAULT 0,
  announced     INTEGER NOT NULL DEFAULT 0,
  days_seen     INTEGER NOT NULL DEFAULT 0,
  weekdays      TEXT,          -- JSON array of 0..6 (Sun..Sat), IST
  modal_start   TEXT,          -- HH:MM IST
  median_minutes INTEGER,
  prime_share   REAL,          -- share of airings starting 18:00-23:00 IST
  repeat_share  REAL,          -- share of airings that re-run an episode already aired
  episode_min   INTEGER,
  episode_max   INTEGER,
  first_air     TEXT,
  last_air      TEXT,
  weekly_minutes INTEGER,
  is_filler     INTEGER NOT NULL DEFAULT 0,
  updated_at    TEXT NOT NULL,
  UNIQUE(platform, channel_ref, title_norm)
);
CREATE INDEX IF NOT EXISTS idx_prog_channel ON programmes(platform, channel_ref);
CREATE INDEX IF NOT EXISTS idx_prog_title ON programmes(title_norm);

-- Digital observations. YouTube-derived rows carry a retention class and are
-- purged after 30 days, and they are partitioned by content owner: a figure is
-- never summed across owners, because the YouTube developer policies prohibit
-- combining data from different content owners.
CREATE TABLE IF NOT EXISTS digital_observations (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  programme_id  INTEGER NOT NULL REFERENCES programmes(id) ON DELETE CASCADE,
  platform      TEXT NOT NULL,          -- youtube
  source        TEXT NOT NULL,          -- youtube_api | apify_youtube
  owner_name    TEXT,
  owner_url     TEXT,
  owner_type    TEXT,                   -- broadcaster | other
  asset_url     TEXT NOT NULL,
  asset_title   TEXT,
  published_at  TEXT,
  views         INTEGER,
  likes         INTEGER,
  comments      INTEGER,
  duration_s    INTEGER,
  fetched_at    TEXT NOT NULL,
  retention_class TEXT NOT NULL DEFAULT 'youtube_30d',
  UNIQUE(programme_id, asset_url)
);

-- Tenant-supplied TV currency. The platform holds no central BARC corpus: these
-- rows exist only because the tenant uploaded their own licensed export, and they
-- are internal-scope by construction.
CREATE TABLE IF NOT EXISTS currency_observations (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  upload_id     INTEGER NOT NULL,
  channel_raw   TEXT NOT NULL,
  channel_id    INTEGER REFERENCES channels(id),
  programme_raw TEXT,
  programme_norm TEXT,
  period        TEXT,                   -- week label or date as written
  target_group  TEXT,
  market        TEXT,
  metric        TEXT NOT NULL,
  value         REAL,
  universe_version TEXT
);
CREATE INDEX IF NOT EXISTS idx_cur_prog ON currency_observations(programme_norm);

CREATE TABLE IF NOT EXISTS currency_uploads (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  filename      TEXT,
  uploaded_at   TEXT NOT NULL,
  rows          INTEGER,
  metrics       TEXT,
  columns_json  TEXT,
  note          TEXT
);

CREATE TABLE IF NOT EXISTS research_cache (
  key           TEXT PRIMARY KEY,
  source        TEXT NOT NULL,
  fetched_at    TEXT NOT NULL,
  payload       TEXT NOT NULL
);

-- One assessment per programme per evidence fingerprint. Re-running with the same
-- evidence returns the stored row instead of paying for the model again.
CREATE TABLE IF NOT EXISTS assessments (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  programme_id  INTEGER NOT NULL REFERENCES programmes(id) ON DELETE CASCADE,
  evidence_hash TEXT NOT NULL,
  model         TEXT,
  status        TEXT NOT NULL,          -- done | needs_review | failed
  result        TEXT,                   -- JSON assessment
  evidence      TEXT,                   -- JSON evidence pack the model saw
  validation    TEXT,                   -- JSON validator report
  input_tokens  INTEGER,
  output_tokens INTEGER,
  cost_usd      REAL,
  duration_ms   INTEGER,
  error         TEXT,
  created_at    TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_assess_prog ON assessments(programme_id, created_at DESC);
`);

// Additive migrations on airings. Columns added with ALTER TABLE so an existing
// commons.db keeps its captured history.
for (const [col, type] of [
  ['kind', "TEXT NOT NULL DEFAULT 'observed'"],   // observed | announced
  ['show_id', 'TEXT'], ['genres', 'TEXT'], ['category', 'TEXT'],
  ['episode_num', 'INTEGER'], ['language', 'TEXT'],
]) {
  try { db.exec(`ALTER TABLE airings ADD COLUMN ${col} ${type}`); } catch { /* already present */ }
}
db.exec('CREATE INDEX IF NOT EXISTS idx_air_ref_date ON airings(platform, channel_ref, air_date)');
try { db.exec('ALTER TABLE platform_channels ADD COLUMN match_method TEXT'); } catch { /* already present */ }
// Register churn: a permission can move to a new owner (status 'transferred') or
// drop out of the register without a cancellation record (status 'lapsed').
for (const [col, type] of [['transferred_to', 'INTEGER'], ['status_note', 'TEXT']]) {
  try { db.exec(`ALTER TABLE channels ADD COLUMN ${col} ${type}`); } catch { /* already present */ }
}
for (const [col, type] of [['primary_slot', 'TEXT'], ['slots', 'TEXT'], ['fresh_share', 'REAL']]) {
  try { db.exec(`ALTER TABLE programmes ADD COLUMN ${col} ${type}`); } catch { /* already present */ }
}

// Sources are reference data, so they are seeded rather than ingested.
const SOURCES = [
  ['broadcast_seva', 'MIB Broadcast Seva register', 'https://new.broadcastseva.gov.in/digigov-portal-web-app/webHP?requestType=ApplicationRH&actionVal=userInformationSystemCRS&screenId=2&serviceValue=1&serviceName=fetchTVI', 'government', 'public', 'event-driven', 'Single ~312 MB HTML page, no API. Permitted, cancelled, MSO, DSNG and teleport registers.'],
  ['trai_mrp', 'TRAI MRP list of pay channels', 'https://www.trai.gov.in/consumer-info/broadcasting/tariff-related-info', 'regulator', 'public', 'fortnightly to monthly', 'XLSX. Carries genre, language, MRP and SD/HD, which Broadcast Seva lacks.'],
  ['trai_fta', 'TRAI FTA channel list', 'https://www.trai.gov.in/consumer-info/broadcasting/tariff-related-info', 'regulator', 'public', 'fortnightly to monthly', 'XLSX.'],
  ['trai_bouquet', 'TRAI bouquet list', 'https://www.trai.gov.in/consumer-info/broadcasting/tariff-related-info', 'regulator', 'public', 'fortnightly to monthly', 'XLSX, one sheet per broadcaster.'],
  ['prasar_dd', 'Prasar Bharati Doordarshan channel list', 'https://prasarbharati.gov.in/doordarshan-channels/', 'government', 'public', 'irregular', 'HTML only. Doordarshan is structurally absent from the private register.'],
  ['freedish', 'DD Free Dish LCN lineup and auctions', 'https://ddfreedish.gov.in/', 'government', 'public', 'per auction cycle', 'PDF; auction notices are scanned images needing OCR.'],
  ['jiotv', 'JioTV channel and programme endpoints', 'https://jiotvapi.cdn.jio.com/', 'platform', 'platform_terms', 'daily', 'Undocumented internal app API. Titles and times only; descriptors are sourced separately. Prototyping and gap analysis, not the critical path of a shipped product.'],
  ['airtel', 'Airtel Xstream channel and programme endpoints', 'https://ottapi.airtel.tv/', 'platform', 'platform_terms', 'daily', 'Same legal position as JioTV. Carries LCN and ISO-639 language codes.'],
];

const upsertSource = db.prepare(
  `INSERT INTO sources (key,name,url,class,licence_class,cadence,notes) VALUES (?,?,?,?,?,?,?)
   ON CONFLICT(key) DO UPDATE SET name=excluded.name, url=excluded.url, class=excluded.class,
     licence_class=excluded.licence_class, cadence=excluded.cadence, notes=excluded.notes`
);
for (const s of SOURCES) upsertSource.run(...s);

// Geography is reference data too, and it is the same 36 rows the guard uses.
const geography = require('./domain/geography');
const upsertState = db.prepare(
  `INSERT INTO geo_states (code,name,barc_market,coverage_class,note) VALUES (?,?,?,?,?)
   ON CONFLICT(code) DO UPDATE SET name=excluded.name, barc_market=excluded.barc_market,
     coverage_class=excluded.coverage_class, note=excluded.note`
);
for (const s of geography.all()) upsertState.run(s.code, s.name, s.market, s.coverage_class, s.note || null);

function nowIso() { return new Date().toISOString(); }

function openSnapshot(sourceKey, note) {
  const r = db.prepare(
    'INSERT INTO snapshots (source_key, fetched_at, status, note) VALUES (?,?,?,?)'
  ).run(sourceKey, nowIso(), 'partial', note || null);
  return Number(r.lastInsertRowid);
}

function closeSnapshot(id, patch) {
  db.prepare(
    `UPDATE snapshots SET as_on=COALESCE(?,as_on), sha256=COALESCE(?,sha256), bytes=COALESCE(?,bytes),
       row_count=COALESCE(?,row_count), status=?, note=COALESCE(?,note), artefact=COALESCE(?,artefact) WHERE id=?`
  ).run(patch.as_on ?? null, patch.sha256 ?? null, patch.bytes ?? null, patch.row_count ?? null,
    patch.status || 'ok', patch.note ?? null, patch.artefact ?? null, id);
}

function setting(key, value) {
  if (value === undefined) {
    const r = db.prepare('SELECT value FROM settings WHERE key=?').get(key);
    return r ? r.value : null;
  }
  db.prepare('INSERT INTO settings (key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(key, String(value));
  return value;
}

module.exports = { db, DATA_DIR, nowIso, openSnapshot, closeSnapshot, setting, SOURCES };
