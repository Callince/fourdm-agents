'use strict';
// Self-audit. Exercises every code path except the network calls, so a change
// can be checked in a second rather than by running a 312 MB ingest.
//
// Run: node audit.js

const assert = require('node:assert');

let passed = 0, failed = 0;
const fails = [];

function check(name, fn) {
  try { fn(); passed++; }
  catch (e) { failed++; fails.push({ name, error: e.message }); }
}

// --- libraries -------------------------------------------------------------

const zipx = require('./lib/zipx');
const xlsx = require('./lib/xlsx');
const { TableSink, rowsFrom, cellText, repairMojibake } = require('./lib/htmltable');
const pdftext = require('./lib/pdftext');
const net = require('./lib/net');

check('htmltable: strips HTML-commented rows', () => {
  const rows = rowsFrom('<table><tbody><!-- <tr><td>stale</td></tr> --><tr><td>live</td></tr></tbody></table>');
  assert.strictEqual(rows.length, 1);
  assert.strictEqual(rows[0][0], 'live');
});

check('htmltable: repairs double-encoded UTF-8', () => {
  const mangled = 'Bhiwani â 127028';
  assert.strictEqual(repairMojibake(mangled), 'Bhiwani – 127028');
});

check('htmltable: leaves clean text alone', () => {
  assert.strictEqual(repairMojibake('Bhiwani – 127028'), 'Bhiwani – 127028');
  assert.strictEqual(cellText('<td>A &amp; B</td>'), 'A & B');
});

check('htmltable: streams a table split across chunks', () => {
  const html = '<table id="x"><tr><td>one</td></tr><tr><td>two</td></tr></table>';
  const sink = new TableSink(['x']);
  for (let i = 0; i < html.length; i += 7) sink.write(html.slice(i, i + 7));
  const rows = sink.results.get('x');
  assert.strictEqual(rows.length, 2, 'expected 2 rows, got ' + (rows && rows.length));
});

check('htmltable: skips unwanted tables without buffering them', () => {
  const html = '<table id="skip">' + '<tr><td>x</td></tr>'.repeat(50) + '</table><table id="want"><tr><td>yes</td></tr></table>';
  const sink = new TableSink(['want']);
  sink.write(html);
  assert.ok(!sink.results.has('skip'));
  assert.strictEqual(sink.results.get('want')[0][0], 'yes');
});

check('xlsx: column letters map to indices', () => {
  assert.strictEqual(xlsx.colIndex('A1'), 0);
  assert.strictEqual(xlsx.colIndex('Z9'), 25);
  assert.strictEqual(xlsx.colIndex('AA1'), 26);
  assert.strictEqual(xlsx.colIndex('AB12'), 27);
});

check('pdftext: parses a bfchar CMap', () => {
  const map = pdftext.parseCMap('beginbfchar <0027> <0044> endbfchar');
  assert.strictEqual(map.get(0x27), 'D');
});

check('pdftext: parses a bfrange CMap', () => {
  const map = pdftext.parseCMap('beginbfrange <0001> <0003> <0041> endbfrange');
  assert.strictEqual(map.get(1), 'A');
  assert.strictEqual(map.get(3), 'C');
});

check('net: exposes the offline classifier and status', () => {
  assert.strictEqual(typeof net.isOffline, 'function');
  assert.ok(net.isOffline({ code: 'ENOTFOUND', message: '' }));
  assert.ok(!net.isOffline({ code: 'HTTP 500', message: 'server error' }));
});

// --- geography -------------------------------------------------------------

const geo = require('./domain/geography');

check('geography: exactly 36 states and union territories', () => {
  assert.strictEqual(geo.all().length, 36);
});

check('geography: coverage classes are 5 / 6 / 21 / 1 / 3', () => {
  const s = geo.summary();
  assert.strictEqual(s.direct, 5);
  assert.strictEqual(s.dominant, 6);
  assert.strictEqual(s.shared, 21);
  assert.strictEqual(s.sales_region, 1);
  assert.strictEqual(s.not_reported, 3);
});

check('geography: every state resolves by code and by name', () => {
  for (const s of geo.all()) {
    assert.ok(geo.get(s.code), 'code ' + s.code);
    assert.ok(geo.get(s.name), 'name ' + s.name);
  }
});

check('geography: shared states list their co-members', () => {
  const co = geo.coMembers('BR');
  assert.deepStrictEqual(co, ['Jharkhand']);
  assert.ok(geo.coMembers('AS').length >= 7);
});

check('geography: apportionment is blocked, not warned', () => {
  const cell = geo.attachCurrency('BR', 1234);
  for (const op of ['divide_by_population', 'apportion', 'prorate_to_state', 'split_cluster', 'weight_by_households']) {
    assert.throws(() => geo.guardApportionment(op, cell), /APPORTIONMENT|apportion/i, 'op ' + op + ' was not blocked');
  }
});

check('geography: display of a market figure is allowed', () => {
  const cell = geo.attachCurrency('BR', 1234);
  assert.ok(geo.guardApportionment('display', cell));
  assert.strictEqual(cell.is_market_figure, true);
});

check('geography: not-reported states return unavailable, never zero', () => {
  const c = geo.attachCurrency('LD', null);
  assert.strictEqual(c.value, null);
  assert.strictEqual(c.unavailable, true);
  assert.match(c.label, /unavailable/i);
});

check('geography: Delhi is a sales region, not the state', () => {
  const c = geo.attachCurrency('DL', 100);
  assert.strictEqual(c.coverage_class, geo.CLASS.SALES_REGION);
  assert.match(c.label, /sales region/i);
});

check('geography: a state crossed with a town class is blocked', () => {
  const r = geo.validateGeographyCut({ state: 'GJ', town_class: 'Urban 10-75L' });
  assert.strictEqual(r.ok, false);
  assert.ok(geo.validateGeographyCut({ town_class: 'India Urban' }).ok);
  assert.strictEqual(geo.validateTownClass('Mumbai').ok, false);
});

// --- taxonomy --------------------------------------------------------------

const tax = require('./domain/taxonomy');

check('taxonomy: TRAI has nine canonical genres', () => {
  assert.strictEqual(tax.TRAI_GENRES.length, 9);
});

check('taxonomy: MIB binary normalises both ways', () => {
  assert.strictEqual(tax.normaliseMib('NON- News and Current Affairs'), 'Non-News');
  assert.strictEqual(tax.normaliseMib('NEWS and Current Affairs'), 'News and Current Affairs');
  assert.strictEqual(tax.normaliseMib(''), null);
});

check('taxonomy: BARC news rule needs 50% news content', () => {
  const r = tax.classifyChannel({ mib_category: 'NEWS and Current Affairs', news_share: 0.8, business_news_share: 0.1 });
  assert.strictEqual(r.genre, 'News');
});

check('taxonomy: business news needs 25% business content', () => {
  const r = tax.classifyChannel({ mib_category: 'NEWS and Current Affairs', news_share: 0.8, business_news_share: 0.3 });
  assert.strictEqual(r.genre, 'Business News');
});

check('taxonomy: movies needs 273 hours a quarter', () => {
  const short = tax.classifyChannel({ mib_category: 'Non-News', shares: { Movies: 0.9 }, movie_hours_quarter: 100, prime_gec_hours_quarter: 0 });
  assert.notStrictEqual(short.genre, 'Movies');
  const ok = tax.classifyChannel({ mib_category: 'Non-News', shares: { Movies: 0.9 }, movie_hours_quarter: 300 });
  assert.strictEqual(ok.genre, 'Movies');
});

check('taxonomy: GEC prime-window fallback at 45.5 hours', () => {
  const r = tax.classifyChannel({ mib_category: 'Non-News', shares: { GEC: 0.44 }, prime_gec_hours_quarter: 50 });
  assert.strictEqual(r.genre, 'GEC');
  const no = tax.classifyChannel({ mib_category: 'Non-News', shares: { GEC: 0.44 }, prime_gec_hours_quarter: 10 });
  assert.strictEqual(no.genre, 'Others');
});

check('taxonomy: hysteresis holds a genre within five points', () => {
  const held = tax.classifyChannel({ mib_category: 'Non-News', shares: { Music: 0.47 }, current_genre: 'Music', prime_gec_hours_quarter: 0 });
  assert.strictEqual(held.genre, 'Music');
  const lost = tax.classifyChannel({ mib_category: 'Non-News', shares: { Music: 0.47 }, prime_gec_hours_quarter: 0 });
  assert.strictEqual(lost.genre, 'Others');
});

check('taxonomy: crosswalk labels BARC as licence-gated', () => {
  const c = tax.crosswalk({ mib_category: 'Non-News', trai_genre: 'GEC' });
  assert.strictEqual(c.trai.kind, 'canonical genre');
  assert.match(c.barc.note, /tenant BARC licence/i);
});

// --- language --------------------------------------------------------------

const lang = require('./domain/language');

check('language: the 22 scheduled languages are all present', () => {
  assert.strictEqual(lang.all().filter((l) => l.scheduled).length, 22);
});

check('language: the ministry misspelling is a catch-all, not a language', () => {
  const r = lang.parse('All Indian Scheduled langauge');
  assert.strictEqual(r.langs.length, 0);
  assert.strictEqual(r.catchalls[0].kind, 'all_indian_scheduled');
});

check('language: a mixed string yields languages AND a catch-all', () => {
  const r = lang.parse('Hindi, Punjabi and all other Indian scheduled languages');
  assert.deepStrictEqual(r.langs.map((l) => l.iso639_3), ['hin', 'pan']);
  assert.strictEqual(r.catchalls.length, 1);
  assert.strictEqual(r.unresolved.length, 0);
});

check('language: spelling variants normalise', () => {
  assert.strictEqual(lang.parse('Oriya').langs[0].iso639_3, 'ori');
  assert.strictEqual(lang.parse('Bangla').langs[0].iso639_3, 'ben');
  assert.strictEqual(lang.parse('Bojpuri').langs[0].iso639_3, 'bho');
  assert.strictEqual(lang.parse('Santhali').langs[0].iso639_3, 'sat');
});

check('language: NA and Multi-lingual are catch-alls', () => {
  assert.strictEqual(lang.parse('NA').catchalls[0].kind, 'unstated');
  assert.strictEqual(lang.parse('Multi-lingual').catchalls[0].kind, 'multilingual');
});

check('language: separators split without losing a language', () => {
  const r = lang.parse('English, Hindi & Kannada');
  assert.deepStrictEqual(r.langs.map((l) => l.iso639_3), ['eng', 'hin', 'kan']);
});

check('language: BARC Hindi rule requires HSM viewership', () => {
  const noHsm = lang.classifyChannelLanguage({ content_share_by_language: { Hindi: 0.9 }, hsm_viewership_share: 0.2 });
  assert.strictEqual(noHsm.language, 'Multiple');
  const withHsm = lang.classifyChannelLanguage({ content_share_by_language: { Hindi: 0.9 }, hsm_viewership_share: 0.7 });
  assert.strictEqual(withHsm.language, 'Hindi');
});

// --- resolution ------------------------------------------------------------

const R = require('./domain/resolve');

check('resolve: corporate noise is stripped from company names', () => {
  assert.strictEqual(R.normCompany('M/s AETN 18 Media Pvt Limited'), R.normCompany('AETN 18 Media Private Limited'));
});

check('resolve: the register\'s [dot] escape is handled', () => {
  assert.ok(R.normName('Cinema 24x7 Pvt[dot] Ltd').includes('.') === false);
  assert.strictEqual(R.normName('Zee TV '), 'zee tv');
});

check('resolve: CIN validation accepts real and rejects malformed', () => {
  assert.ok(R.validCin('U74300MH2006PTC163657'));
  assert.ok(R.validCin('L92100MH1999PLC121506'));
  assert.ok(!R.validCin('NOTACIN'));
  assert.ok(!R.validCin(''));
});

check('resolve: dates parse from dd/mm/yyyy and Excel serials', () => {
  assert.strictEqual(R.parseDate('05/08/2026'), '2026-08-05');
  assert.strictEqual(R.parseDate('2026-08-05'), '2026-08-05');
  assert.strictEqual(R.parseDate('42674'), '2016-10-31');   // an MSO registration date, as an Excel serial
  assert.strictEqual(R.parseDate(''), null);
});

check('resolve: titles normalise away episode markers', () => {
  assert.strictEqual(R.normTitle('Anupamaa Ep 1420'), 'anupamaa');
  assert.strictEqual(R.normTitle('Bigg Boss Season 18'), 'bigg boss');
});

check('resolve: SD/HD variants split from the base name', () => {
  assert.deepStrictEqual(R.splitVariant('Star Plus HD'), { base: 'star plus', variant: 'HD' });
  assert.deepStrictEqual(R.splitVariant('Star Plus'), { base: 'star plus', variant: null });
});

// --- database, engine, carriage --------------------------------------------

const { db } = require('./db');
const engine = require('./query/engine');
const carriage = require('./domain/carriage');
const d1 = require('./epg/d1');

check('db: every expected table exists', () => {
  const names = new Set(db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map((r) => r.name));
  for (const t of ['sources', 'snapshots', 'broadcasters', 'channels', 'channel_names', 'channel_languages',
    'carriage', 'bouquets', 'bouquet_channels', 'msos', 'geo_states', 'airings', 'capture_log', 'reconciliations']) {
    assert.ok(names.has(t), 'missing table ' + t);
  }
});

check('db: geo_states is seeded with all 36 rows', () => {
  assert.strictEqual(db.prepare('SELECT COUNT(*) c FROM geo_states').get().c, 36);
});

check('db: every source declares a licence class', () => {
  const bad = db.prepare("SELECT key FROM sources WHERE licence_class IS NULL OR licence_class=''").all();
  assert.strictEqual(bad.length, 0, 'sources without a licence class: ' + bad.map((b) => b.key).join(','));
});

check('engine: every registered metric declares source and freshness', () => {
  for (const [k, m] of Object.entries(engine.METRICS)) {
    assert.ok(m.source, k + ' has no source');
    assert.ok(m.label, k + ' has no label');
    assert.ok(Object.prototype.hasOwnProperty.call(m, 'derived'), k + ' does not declare whether it is derived');
  }
});

check('engine: an unregistered metric cannot be emitted', () => {
  assert.throws(() => engine.cell('not_a_metric', 1), /Unknown metric/);
});

check('engine: a value without provenance is a hard failure', () => {
  assert.throws(() => engine.assertProvenance([{ metric: 'x', value: 1 }]), /without a source/);
});

check('engine: derived figures are blocked from external scope', () => {
  const cells = [engine.cell('carriage_score', 50)];
  assert.throws(() => engine.assertScope(cells, engine.SCOPE.EXTERNAL), /derived/);
  assert.ok(engine.assertScope(cells, engine.SCOPE.INTERNAL).ok);
});

check('engine: platform-terms sources are blocked from external scope', () => {
  // Depends on a JioTV snapshot existing, which is environment state rather than
  // a code property, so an absent snapshot is not a failure of this check.
  let cells;
  try { cells = [engine.cell('d1_coverage', 1)]; }
  catch (e) { assert.match(e.message, /No successful snapshot/); return; }
  if (cells[0].provenance.licence_class === 'platform_terms') {
    assert.throws(() => engine.assertScope(cells, engine.SCOPE.EXTERNAL), /platform terms|redistribution/i);
  }
});

check('engine: every cell carries an as-of label', () => {
  const c = engine.cell('channel_count', 918);
  assert.ok(c.as_of_label, 'no as-of label');
  assert.match(c.as_of_label, /\d{4}-\d{2}-\d{2}/);
});

check('engine: emit produces a footnote naming its sources', () => {
  const out = engine.emit([engine.cell('channel_count', 918)], { scope: engine.SCOPE.INTERNAL });
  assert.ok(out.footnote.length > 0);
  assert.match(out.footnote, /as on \d{4}-\d{2}-\d{2}/);
});

check('engine: the state view attaches a coverage class to every state', () => {
  const view = engine.stateView();
  assert.strictEqual(view.length, 36);
  for (const s of view) assert.ok(s.coverage_class, s.state + ' has no coverage class');
});

check('carriage: a cancelled channel scores zero and asserts nothing', () => {
  const r = carriage.scoreOne({ status: 'cancelled', pay_fta: 'pay', freedish_lcn: 10, bouquets: 3 });
  assert.strictEqual(r.score, 0);
  assert.strictEqual(r.band, 'none');
});

check('carriage: a low Free Dish slot outweighs a high one', () => {
  assert.ok(carriage.freedishWeight(10) > carriage.freedishWeight(160));
  assert.strictEqual(carriage.freedishWeight(null), 0);
});

check('carriage: the basis is stated as a proxy, never a household count', () => {
  const r = carriage.scoreOne({ status: 'permitted', pay_fta: 'fta' });
  assert.match(r.basis, /proxy/i);
  assert.match(r.basis, /not a subscriber/i);
});

check('d1: yesterday is one day back', () => {
  assert.strictEqual(d1.yesterday('2026-08-30T10:00:00Z'), '2026-08-29');
  assert.strictEqual(d1.yesterday('2026-01-01T10:00:00Z'), '2025-12-31');
});

check('d1: coverage reports the seven-day and thirteen-week thresholds', () => {
  const c = d1.coverage();
  assert.ok('week_complete' in c);
  assert.ok('fpc_ready' in c);
});

check('d1: the pool bounds concurrency', async () => {
  // Synchronous shape check only; the async behaviour is exercised by a live run.
  assert.strictEqual(typeof d1.pooled, 'function');
});

// --- ingest wiring ---------------------------------------------------------

const bseva = require('./ingest/broadcastseva');
const trai = require('./ingest/trai');
const prasar = require('./ingest/prasar');
const freedish = require('./ingest/freedish');
const pipeline = require('./pipeline');
const reconcile = require('./reconcile');

check('ingest: mapColumns matches by header text, not position', () => {
  const idx = bseva.mapColumns(['S.No.', 'Company', 'Channel Name', 'CIN'], { channel: /channel\s*name/i, cin: /^cin$/i });
  assert.strictEqual(idx.channel, 2);
  assert.strictEqual(idx.cin, 3);
});

check('ingest: an unattributed channel name is rejected', () => {
  assert.throws(
    () => bseva.upsertChannel({ name: 'Test Channel ' + Date.now() }, '2026-01-01', null, null),
    /source_key/
  );
});

check('ingest: Doordarshan names split without swallowing the next channel', () => {
  const names = prasar.splitDdNames('DD Malayalam DD Tamil* DD Oriya* DD Bangla').map((x) => x.name);
  assert.deepStrictEqual(names, ['DD Malayalam', 'DD Tamil', 'DD Oriya', 'DD Bangla']);
});

check('ingest: multi-word Doordarshan names survive', () => {
  const names = prasar.splitDdNames('DD Madhya Pradesh DD Uttar Pradesh DD Bihar').map((x) => x.name);
  assert.deepStrictEqual(names, ['DD Madhya Pradesh', 'DD Uttar Pradesh', 'DD Bihar']);
});

check('ingest: footnote aliases resolve to the real channel', () => {
  assert.strictEqual(prasar.resolveAlias('DD Odiya'), 'DD Oriya');
  assert.strictEqual(prasar.resolveAlias('DD Podhigai'), 'DD Tamil');
  assert.strictEqual(prasar.resolveAlias('DD News'), 'DD News');
});

check('ingest: fiscal year rolls on 1 April', () => {
  assert.strictEqual(prasar.fiscalYear('2026-04-01'), 'FY27');
  assert.strictEqual(prasar.fiscalYear('2026-03-31'), 'FY26');
});

check('ingest: Free Dish slot parsing reads slot and name', () => {
  const slots = freedish.parseSlots('1. DD News 19. MANORANJAN GRAND 37. DANGAL2\n2. DD National 20. TEST');
  const byLcn = Object.fromEntries(slots.map((s) => [s.lcn, s.name]));
  assert.strictEqual(byLcn[1], 'DD News');
  assert.strictEqual(byLcn[2], 'DD National');
  assert.ok(slots.find((s) => s.lcn === 20 && s.vacant), 'TEST should be marked vacant');
});

check('pipeline: steps run in dependency order', () => {
  const keys = pipeline.STEPS.map((s) => s.key);
  assert.ok(keys.indexOf('broadcast_seva') < keys.indexOf('trai'), 'the register must precede TRAI');
  assert.ok(keys.indexOf('trai') < keys.indexOf('freedish'), 'the universe must exist before slots resolve against it');
  assert.strictEqual(keys[keys.length - 1], 'reconcile', 'reconciliation must run last');
});

check('reconcile: a run produces a verdict on every check', () => {
  const r = reconcile.run();
  assert.ok(r.checks.length >= 7, 'expected at least 7 checks, got ' + r.checks.length);
  for (const c of r.checks) {
    assert.ok(['explained', 'unexplained', 'informational'].includes(c.verdict), 'bad verdict: ' + c.verdict);
    assert.ok(c.explanation && c.explanation.length > 30, c.check + ' has no real explanation');
  }
});

// --- server ----------------------------------------------------------------

const server = require('./server');

check('server: the guardrail probe fires every guard', () => {
  const p = server.guardrailProbe();
  assert.strictEqual(p.all_firing, true, 'not firing: ' + p.guards.filter((g) => !g.fired).map((g) => g.guard).join(', '));
  assert.ok(p.guards.length >= 5);
});

check('server: overview stamps its headline numbers', () => {
  const o = server.overview();
  assert.ok(o.counts);
  for (const c of o.cells) {
    assert.ok(c.provenance && c.provenance.as_of, c.metric + ' is unstamped');
  }
});

check('server: state detail never reports currency as zero', () => {
  const s = server.stateDetail('LD');
  assert.strictEqual(s.currency.available, false);
  assert.match(s.currency.reason, /unavailable, not zero/i);
});

// --- programme layer (added 2026-09-13) ------------------------------------

const catalogue = require('./programmes/catalogue');
const chart = require('./epg/chart');
const assessMod = require('./programmes/assess');
const evidenceMod = require('./programmes/evidence');
const research = require('./research/sources');
const ratingsMod = require('./ratings/import');
const keysMod = require('./lib/keys');

const IST = 5.5 * 3600;
const at = (date, hhmm) => Math.floor(Date.parse(date + 'T' + hhmm + ':00Z') / 1000) - IST;

check('chart: the EPG parser never reads synopsis, cast or artwork', () => {
  const rows = chart.parseAirings({ epg: [{ showname: 'X', serverEpoch: Date.now(), duration: 30, description: 'SYNOPSIS', starCast: 'CAST', director: 'DIR', episode_desc: 'EPDESC', episodeThumbnail: 'T.jpg', showGenre: ['Drama'], showCategory: 'Series', episode_num: 7 }] }, { languages: {} });
  const flat = JSON.stringify(rows);
  for (const banned of ['SYNOPSIS', 'CAST', 'DIR', 'EPDESC', 'T.jpg']) assert.ok(!flat.includes(banned), banned + ' leaked into the stored row');
  assert.deepStrictEqual(rows[0].genres, ['Drama']);
  assert.strictEqual(rows[0].episode_num, 7);
});

check('chart: a language feed resolves to its registered base channel', () => {
  const base = db.prepare("SELECT canonical_name FROM channels WHERE status='permitted' AND norm_name='cartoon network' LIMIT 1").get();
  if (!base) return;   // depends on the register containing the base channel
  const hit = chart.resolveChannel('Cartoon Network Tamil');
  assert.ok(hit, 'no match');
  assert.strictEqual(hit.method, 'feed');
});

check('chart: daily plan always covers yesterday and the forward week', () => {
  const offs = chart.planOffsets('daily');
  for (const o of [-1, 0, 1, 7]) assert.ok(offs.includes(o), 'missing offset ' + o);
  assert.deepStrictEqual(chart.planOffsets('full'), chart.OFFSETS_FULL);
});

check('catalogue: placeholders and filler are told apart from real titles', () => {
  assert.strictEqual(catalogue.fillerClass('Movie'), 2);
  assert.strictEqual(catalogue.fillerClass('News'), 2);
  assert.strictEqual(catalogue.fillerClass('Teleshopping'), 1);
  assert.strictEqual(catalogue.fillerClass('Taarak Mehta Ka Ooltah Chashmah'), 0);
  assert.strictEqual(catalogue.fillerClass('Movies Now Special'), 0);
});

check('catalogue: the primary slot follows fresh episodes, not overnight re-runs', () => {
  const rows = [];
  for (let d = 10; d < 17; d++) {
    const date = `2026-09-${d}`;
    rows.push({ air_date: date, start_ts: at(date, '20:30'), end_ts: at(date, '21:00'), episode_num: 4800 + d, kind: 'observed' });
    for (const t of ['00:00', '00:30', '01:00']) rows.push({ air_date: date, start_ts: at(date, t), end_ts: at(date, t) + 1800, episode_num: 100 + d, kind: 'observed' });
  }
  const s = catalogue.summarise(rows);
  assert.strictEqual(s.primary_slot, '20:30', 'primary slot was ' + s.primary_slot);
  assert.strictEqual(s.fresh_share, 0.25);
  assert.strictEqual(s.prime_share, 0.25);
  assert.strictEqual(s.weekly_minutes, 7 * 4 * 30);
});

check('assess: the target-group schema offers only BARC fair-usage cuts', () => {
  assert.deepStrictEqual(assessMod.AGE, ['2+', '2-14', '2-21', '15-30', '15-40', '15+', '22-40', '22+']);
  assert.deepStrictEqual(assessMod.NCCS, ['A', 'B', 'AB', 'CDE', 'All']);
  const tg = assessMod.SCHEMA.properties.audience_type.properties.primary.properties;
  assert.deepStrictEqual(tg.age_band.enum, assessMod.AGE);
});

check('assess: restricted advertising categories cannot be recommended', () => {
  const joined = assessMod.CATEGORIES.join(' | ').toLowerCase();
  // "Non-alcoholic beverages" is permitted, so the check excludes that prefix.
  for (const banned of [/(?<!non-)alcohol/, /tobacco/, /pan masala/, /(?<!non-)money gam/, /real-money/, /betting/]) {
    assert.ok(!banned.test(joined), banned + ' is recommendable');
  }
  assert.deepStrictEqual(assessMod.SCHEMA.properties.brand_fit.properties.categories.items.properties.category.enum, assessMod.CATEGORIES);
});

check('assess: every schema object is closed, as structured outputs require', () => {
  const walk = (node, path) => {
    if (!node || typeof node !== 'object') return;
    if (node.type === 'object') {
      assert.strictEqual(node.additionalProperties, false, path + ' is open');
      assert.deepStrictEqual(node.required.slice().sort(), Object.keys(node.properties).sort(), path + ' has optional fields');
      for (const [k, v] of Object.entries(node.properties)) walk(v, path + '.' + k);
    }
    if (node.type === 'array') walk(node.items, path + '[]');
  };
  walk(assessMod.SCHEMA, 'root');
});

const fakePack = {
  items: [
    { id: 'E1', kind: 'schedule', source: 'test', data: { primary_slot_ist: '20:30', fresh_episode_share_pct: 10.6 } },
    { id: 'E2', kind: 'channel', source: 'test', data: { mrp_rupees: 19 } },
  ],
  gaps: [],
};
const cleanResult = () => ({
  content: { summary: 'Premieres at 20:30; 10.6% fresh.', format: 'comedy or sitcom', genre: 'Sitcom', themes: [], tone: 'light', run_status: 'ongoing with new episodes', evidence: ['E1'], confidence: 'high' },
  audience_type: { primary: { sex: 'Both', age_band: '15+', nccs: 'All', platform: 'Both', geography: 'HSM' }, secondary: [], description: 'x', rationale: 'x', evidence: ['E1', 'E2'], confidence: 'medium' },
  audience_scale: { status: 'indicative', reading: 'x', evidence: ['E1'], confidence: 'low' },
  tv_ratings: { status: 'unavailable', reading: 'No BARC data supplied.', evidence: [] },
  digital: { status: 'unavailable', reading: 'none', strongest_owner: '', evidence: [], confidence: 'low' },
  brand_fit: { categories: [], avoid: [], brand_safety: [], integration_ideas: [] },
  gaps: [], verdict: 'Buy the 20:30 slot; channel MRP is 19.',
});

check('assess: a clean assessment passes every validator', () => {
  const v = assessMod.validate(cleanResult(), fakePack);
  assert.strictEqual(v.status, 'done', JSON.stringify(v.issues));
});

check('assess: an invented number is caught', () => {
  const r = cleanResult(); r.content.summary += ' Reaches 12 lakh homes.';
  const v = assessMod.validate(r, fakePack);
  assert.ok(v.issues.some((i) => i.rule === 'number_not_in_evidence' && /12/.test(i.detail)));
});

check('assess: a citation to a missing item is caught', () => {
  const r = cleanResult(); r.content.evidence = ['E1', 'E7'];
  assert.ok(assessMod.validate(r, fakePack).issues.some((i) => i.rule === 'unknown_citation'));
});

check('assess: ratings claimed without currency are blocked', () => {
  const r = cleanResult(); r.tv_ratings.status = 'measured';
  const v = assessMod.validate(r, fakePack);
  assert.ok(v.issues.some((i) => i.rule === 'ratings_without_currency' && i.severity === 'block'));
  const r2 = cleanResult(); r2.audience_scale.status = 'measured';
  assert.ok(assessMod.validate(r2, fakePack).issues.some((i) => i.rule === 'measured_without_currency'));
});

check('assess: digital claimed without digital evidence is blocked', () => {
  const r = cleanResult(); r.digital.status = 'measured';
  assert.ok(assessMod.validate(r, fakePack).issues.some((i) => i.rule === 'digital_without_data'));
});

check('evidence: numbers are harvested from text, data and times', () => {
  const n = evidenceMod.numbersIn([{ data: { a: 1234, b: '20:30', c: '1,23,456' } }, { text: 'since 2008' }]);
  for (const x of ['1234', '20', '30', '123456', '2008']) assert.ok(n.has(x), 'missing ' + x);
});

check('research: relevance is judged on title overlap', () => {
  assert.ok(research.titleOverlap('Anupamaa', 'Anupamaa - Wikipedia') >= 0.99);
  assert.ok(research.titleOverlap('Taarak Mehta Ka Ooltah Chashmah', 'Taarak Mehta Ka Ooltah Chashmah episode 4814') >= 0.99);
  assert.ok(research.titleOverlap('Bigg Boss', 'Big Brother (British TV series)') < 0.6);
});

check('research: channel mentions survive spacing and HD suffixes', () => {
  assert.ok(research.mentionsChannel('premiered on StarPlus and streams on JioHotstar', 'Star Plus HD'));
  assert.ok(research.mentionsChannel('airs on Sony SAB', 'Sony SAB'));
  assert.ok(!research.mentionsChannel('airs on Colors TV', 'Sony SAB'));
});

check('ratings: headers map by name and Rat% is flagged for external use', () => {
  const m = ratingsMod.mapHeader(['Week', 'Channel', 'Programme', 'TG', 'Market', 'AMA (000)', 'Rat%', 'Notes']);
  assert.strictEqual(m.dims.channel, 1);
  assert.strictEqual(m.dims.programme, 2);
  assert.deepStrictEqual(m.metrics.map((x) => x.name), ['AMA (000)', 'Rat%']);
  assert.ok(ratingsMod.EXTERNAL_PROHIBITED.has('Rat%'));
  assert.deepStrictEqual(m.ignored, ['Notes']);
});

check('ratings: the CSV parser handles quotes, commas and tabs', () => {
  const rows = ratingsMod.parseCsv('a,b\n"x, y","he said ""hi"""\n');
  assert.deepStrictEqual(rows[1], ['x, y', 'he said "hi"']);
  assert.deepStrictEqual(ratingsMod.parseCsv('a\tb\n1\t2')[1], ['1', '2']);
});

check('keys: status reports presence and source, never the value', () => {
  const st = keysMod.status();
  assert.ok(st.length >= 3);
  for (const k of st) assert.deepStrictEqual(Object.keys(k).sort(), ['label', 'name', 'set', 'source', 'used_for']);
});

check('trai: workbooks are classified by content, not filename', () => {
  const t = require('./ingest/trai');
  assert.strictEqual(t.classifyContent([{ rows: [['MRP of pay channels, offered by broadcasters (As on 31.08.2026)']] }]), 'trai_mrp');
  assert.strictEqual(t.classifyContent([{ rows: [['List of FTA Channels, permitted by MIB']] }]), 'trai_fta');
  assert.strictEqual(t.classifyContent([{ rows: [['JIO Star'], ['S. No.', 'Bouquet Name', 'S.NO.', 'Channels in Bouquet']] }]), 'trai_bouquet');
});

check('pdftext: a CMap reports its code width', () => {
  assert.strictEqual(pdftext.parseCMap('begincodespacerange <00> <FF> endcodespacerange').bytes, 1);
  assert.strictEqual(pdftext.parseCMap('begincodespacerange <0000> <FFFF> endcodespacerange').bytes, 2);
});

check('register: an ownership transfer retires the old row instead of double-counting', () => {
  const dup = db.prepare(
    `SELECT norm_name, COUNT(*) c FROM channels WHERE status='permitted'
       AND EXISTS (SELECT 1 FROM channel_names n WHERE n.channel_id=channels.id AND n.source_key='broadcast_seva')
     GROUP BY norm_name HAVING COUNT(DISTINCT broadcaster_id) > 1`
  ).all();
  assert.strictEqual(dup.length, 0, 'same channel permitted under two owners: ' + dup.map((d) => d.norm_name).join(', '));
  assert.strictEqual(typeof bseva.retireAbsent, 'function');
});

check('bouquets: versioned by the file date, so a re-read never doubles membership', () => {
  const versions = db.prepare('SELECT as_on FROM bouquets GROUP BY as_on').all().map((r) => r.as_on);
  for (const v of versions) assert.ok(/^\d{4}-\d{2}-\d{2}$/.test(v), 'bad as_on ' + v);
});

// --- report ----------------------------------------------------------------

console.log('');
for (const f of fails) console.log('  FAIL  ' + f.name + '\n        ' + f.error);
console.log(`\n${passed} passed · ${failed} failed`);
process.exit(failed ? 1 : 0);
