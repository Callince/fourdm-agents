'use strict';
// The verification gate.
//
// Stage 1's exit criterion is not "the ingest ran". It is that every discrepancy
// between sources is explained rather than smoothed. The union of TRAI's FTA and
// pay lists does not equal the Broadcast Seva count, the Doordarshan page's own
// stated total may differ from what its table lists, and a bouquet names
// channels that resolve to nothing in the universe. Each of those is either
// explained by a known cause or it is an open item, and this file is what
// decides which.
//
// A check that comes back "unexplained" is not a bug in the checker. It is the
// product working: it is the platform telling you what it does not know.

const { db, nowIso } = require('./db');

function record(ranAt, key, left, leftVal, right, rightVal, delta, verdict, explanation) {
  db.prepare(
    `INSERT INTO reconciliations (ran_at,check_key,left_src,left_value,right_src,right_value,delta,verdict,explanation)
     VALUES (?,?,?,?,?,?,?,?,?)`
  ).run(ranAt, key, left, String(leftVal), right, String(rightVal), delta == null ? null : String(delta), verdict, explanation);
  return { check: key, left: { source: left, value: leftVal }, right: { source: right, value: rightVal }, delta, verdict, explanation };
}

function snap(sourceKey) {
  return db.prepare(
    `SELECT * FROM snapshots WHERE source_key=? AND status='ok' ORDER BY fetched_at DESC LIMIT 1`
  ).get(sourceKey);
}

function run() {
  const ranAt = nowIso();
  const out = [];
  const q = (sql, ...a) => db.prepare(sql).get(...a);

  // 1. Universe size: Broadcast Seva against the union of TRAI's two lists.
  const permitted = q("SELECT COUNT(*) c FROM channels WHERE status='permitted'").c;
  // Count PERMITTED register rows, not every row the register has ever named:
  // channel_names also carries the 471 cancelled channels, and counting those
  // turns a 7-channel snapshot lag into a 669-channel phantom gap.
  const bsPermitted = q(
    `SELECT COUNT(DISTINCT cn.channel_id) c FROM channel_names cn
       JOIN channels ch ON ch.id = cn.channel_id
      WHERE cn.source_key='broadcast_seva' AND ch.status='permitted'`
  ).c;
  const traiUnion = q(
    `SELECT COUNT(DISTINCT cn.channel_id) c FROM channel_names cn
       JOIN channels ch ON ch.id = cn.channel_id
      WHERE cn.source_key IN ('trai_mrp','trai_fta') AND ch.status='permitted'`
  ).c;
  const bsSnap = snap('broadcast_seva');
  const traiSnap = snap('trai_mrp');
  const gap = bsPermitted - traiUnion;
  // The gap has two components and they need different work, so both are named
  // rather than lumped into "snapshot lag". Unresolved names are curation work;
  // the snapshot lag is not work at all.
  const unresolved = q("SELECT COUNT(*) c FROM channels WHERE status='unverified'").c;
  const lagDays = traiSnap && traiSnap.as_on
    ? Math.round((Date.parse(bsSnap ? (bsSnap.as_on || bsSnap.fetched_at.slice(0, 10)) : nowIso().slice(0, 10)) - Date.parse(traiSnap.as_on)) / 86400000)
    : null;
  out.push(record(ranAt, 'universe_size',
    'broadcast_seva permitted', bsPermitted, 'named by a TRAI list', traiUnion, gap,
    unresolved === 0 ? 'explained' : 'unexplained',
    `Broadcast Seva is a live register read on ${bsSnap ? (bsSnap.as_on || bsSnap.fetched_at.slice(0, 10)) : 'an unknown date'}; ` +
    `TRAI's lists are a snapshot as on ${traiSnap ? traiSnap.as_on : 'an unknown date'}` +
    (lagDays != null ? `, a lag of ${lagDays} days` : '') + '. Two things make up the gap. ' +
    `First, permissions granted since TRAI's snapshot appear in the register and not in TRAI's lists, which is expected and needs no action. ` +
    `Second, ${unresolved} channels named by a TRAI list could not be matched to any register row and are held as 'unverified' rather than counted into the permitted universe. ` +
    (unresolved === 0
      ? 'Every TRAI name resolves to a register row.'
      : `Those ${unresolved} are name-normalisation misses — TRAI writes "Histroy TV 18 HD" where the register writes something else — and they are curation work, not missing data. ` +
        'They are excluded from the permitted count deliberately: inflating the universe with unmatched names is the failure mode this check exists to catch.')
  ));

  // 2. Pay/FTA split: does the sum reconcile against the permitted universe?
  const pay = q("SELECT COUNT(*) c FROM channels WHERE pay_fta='pay' AND status='permitted'").c;
  const fta = q("SELECT COUNT(*) c FROM channels WHERE pay_fta='fta' AND status='permitted'").c;
  const unknown = q("SELECT COUNT(*) c FROM channels WHERE (pay_fta IS NULL) AND status='permitted'").c;
  out.push(record(ranAt, 'pay_fta_split',
    'channels.pay_fta', `${pay} pay + ${fta} FTA + ${unknown} unclassified`, 'permitted total', permitted,
    pay + fta + unknown - permitted,
    unknown === 0 ? 'explained' : 'informational',
    unknown === 0
      ? 'Every permitted channel carries a pay or FTA status.'
      : `${unknown} permitted channels carry no TRAI pay/FTA status. TRAI's pay list covers only channels whose broadcasters report to it, and its FTA list is a periodic snapshot, so a channel permitted since that snapshot appears in neither. These are shown as unclassified rather than defaulted to FTA.`
  ));

  // 3. Doordarshan: the page's own stated count against what its table lists.
  const ddSnap = snap('prasar_dd');
  // Scope to channels the Doordarshan ingest itself named. A LIKE over the
  // broadcaster name also catches TRAI rows attributed to Prasar Bharati, which
  // made this check compare a number against itself and always pass.
  const ddCount = q(
    `SELECT COUNT(DISTINCT channel_id) c FROM channel_names WHERE source_key='prasar_dd'`
  ).c;
  if (ddSnap) {
    // The ingest stores the page's own stated total so this check compares two
    // independent numbers rather than restating one.
    const stated = Number(db.prepare("SELECT value FROM settings WHERE key='prasar_dd_stated_count'").get()?.value)
      || null;
    if (stated === null) {
      out.push(record(ranAt, 'doordarshan_universe', 'prasar_dd table', ddCount, 'prasar_dd stated total', 'not captured', null,
        'informational', 'The page did not state a total on this fetch, so the parsed count has nothing independent to check against.'));
    } else {
    out.push(record(ranAt, 'doordarshan_universe',
      'prasar_dd table', ddCount, 'prasar_dd stated total', stated, ddCount - stated,
      ddCount === stated ? 'explained' : 'unexplained',
      ddCount === stated
        ? `The parsed count matches the page's own stated total of ${stated} satellite channels, as on ${ddSnap.as_on}.`
        : `The parsed count differs from the page's stated total. The page's footnote names channels too — an HD availability list, a spelling variant and a former name — so a naive parse over-counts. Verify before relying on the Doordarshan universe.`
      ));
    }
  }

  // 4. Cancelled register: are dead channels actually being aged out?
  const cancelled = q("SELECT COUNT(*) c FROM channels WHERE status='cancelled'").c;
  const stillPermitted = q(
    `SELECT COUNT(*) c FROM channels WHERE status='permitted' AND cancelled_on IS NOT NULL`
  ).c;
  out.push(record(ranAt, 'cancellation_ageing',
    'cancelled register', cancelled, 'permitted rows carrying a cancellation date', stillPermitted, stillPermitted,
    stillPermitted === 0 ? 'explained' : 'unexplained',
    stillPermitted === 0
      ? 'No channel is simultaneously permitted and cancelled. Without the cancelled register the universe would silently inflate, so this check is the guard on that.'
      : `${stillPermitted} channels are marked permitted while carrying a cancellation date. A channel re-permitted after cancellation is legitimate, but it must be visible rather than assumed.`
  ));

  // 4b. Register churn: ownership transfers are explained, silent lapses are not.
  const transferred = db.prepare(
    `SELECT c.canonical_name, c.status_note FROM channels c WHERE c.status='transferred' ORDER BY c.canonical_name`
  ).all();
  const lapsed = q("SELECT COUNT(*) c FROM channels WHERE status='lapsed'").c;
  out.push(record(ranAt, 'register_churn',
    'ownership transfers', transferred.length, 'lapsed without cancellation', lapsed, null,
    lapsed === 0 ? (transferred.length ? 'explained' : 'informational') : 'unexplained',
    (transferred.length
      ? `${transferred.length} channels changed owner in the register and were moved to the new owner's record rather than counted twice — ${transferred.slice(0, 3).map((t) => t.canonical_name).join(', ')}${transferred.length > 3 ? ' and others' : ''}: ${transferred[0].status_note}. `
      : 'No ownership transfers between register snapshots. ') +
    (lapsed ? `${lapsed} channels disappeared from the permitted register with no cancellation record. Either the register dropped them silently or they were renamed; both need checking before the universe is relied on.` : 'No channel lapsed silently.')
  ));

  // 5. Bouquet membership: how much of it resolves to the universe?
  const latestBq = "JOIN bouquets bq ON bq.id=bouquet_channels.bouquet_id WHERE bq.as_on=(SELECT MAX(as_on) FROM bouquets)";
  const bqTotal = q(`SELECT COUNT(*) c FROM bouquet_channels ${latestBq}`).c;
  const bqResolved = q(`SELECT COUNT(*) c FROM bouquet_channels ${latestBq} AND bouquet_channels.channel_id IS NOT NULL`).c;
  const bqPct = bqTotal ? Math.round((bqResolved / bqTotal) * 100) : 0;
  out.push(record(ranAt, 'bouquet_resolution',
    'bouquet memberships', bqTotal, 'resolved to a channel', bqResolved, bqTotal - bqResolved,
    bqPct >= 90 ? 'explained' : 'unexplained',
    `${bqPct}% of bouquet memberships resolve to a channel in the universe. ` +
    (bqPct >= 90
      ? 'The residue is bouquet names written differently from the register, which is entity-resolution work rather than missing data.'
      : 'Resolution below 90% means the name normaliser is losing channels, and every carriage figure built on bouquet membership inherits that loss.')
  ));

  // 6. Free Dish staleness: is the carriage layer current enough to use?
  const fdSnap = snap('freedish');
  if (fdSnap) {
    const age = Math.round((Date.now() - Date.parse(fdSnap.as_on || fdSnap.fetched_at)) / 86400000);
    out.push(record(ranAt, 'freedish_freshness',
      'freedish lineup as on', fdSnap.as_on, 'today', nowIso().slice(0, 10), age + ' days',
      age <= 120 ? 'explained' : 'unexplained',
      age <= 120
        ? 'The published lineup is current enough for carriage weighting.'
        : `The published lineup is ${age} days old. Free Dish carriage changes every auction cycle — the FY27 cycle alone saw 14 channels added, 29 removed and 7 LCN moves — so a lineup this old must not be presented as current carriage. It is shown with its age attached and the auction notices that would refresh it are scanned images needing OCR.`
    ));
  }

  // 7. D-1 capture: is the rolling window actually accumulating?
  const cov = db.prepare(
    `SELECT COUNT(DISTINCT air_date) d FROM capture_log WHERE airings > 0`
  ).get().d;
  out.push(record(ranAt, 'd1_window',
    'days captured', cov, 'seven-day minimum useful unit', 7, cov - 7,
    cov >= 7 ? 'explained' : 'informational',
    cov >= 7
      ? `${cov} days captured. A complete week is held, so weekday and weekend grids are both represented.`
      : `${cov} day(s) captured. Yesterday alone is one weekday and tells you nothing about Saturday's grid, so the minimum useful unit is a rolling seven days and the Fixed Point Chart needs thirteen weeks. This is expected early and resolves by running the collector daily.`
  ));

  // 8. Language catch-alls: how much of the universe has no real language?
  const langChannels = q('SELECT COUNT(DISTINCT channel_id) c FROM channel_languages WHERE is_catchall=0').c;
  const catchallOnly = q(
    `SELECT COUNT(*) c FROM (
       SELECT channel_id FROM channel_languages GROUP BY channel_id
       HAVING SUM(CASE WHEN is_catchall=0 THEN 1 ELSE 0 END)=0)`
  ).c;
  out.push(record(ranAt, 'language_coverage',
    'channels with a real language', langChannels, 'channels with only a catch-all', catchallOnly, catchallOnly,
    'informational',
    `${catchallOnly} channels carry only a blanket permission string such as "All Indian Scheduled langauge" (the ministry's own spelling) and no specific language. ` +
    'These are recorded as catch-alls rather than counted as languages, because a blanket permission is not evidence that a channel broadcasts in Santali.'
  ));

  return { ran_at: ranAt, checks: out, unexplained: out.filter((c) => c.verdict === 'unexplained').length };
}

function latest() {
  const row = db.prepare('SELECT ran_at FROM reconciliations ORDER BY ran_at DESC LIMIT 1').get();
  if (!row) return null;
  const checks = db.prepare('SELECT * FROM reconciliations WHERE ran_at=? ORDER BY id').all(row.ran_at);
  return { ran_at: row.ran_at, checks, unexplained: checks.filter((c) => c.verdict === 'unexplained').length };
}

module.exports = { run, latest };
