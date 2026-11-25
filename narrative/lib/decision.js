// Can a brand decide on this scorecard? Pure functions over an analysis (tools/analyze.py) and the scorecard's
// own checks. Every scorecard gets a grade and the reasons for it:
//   Decision-grade  accuracy measured against the hand-labelled check set and good, readings consistent, and no
//                   other check failing: the findings and the score range can carry a decision.
//   Directional     everything but measured accuracy holds: findings show where to look and what to fix; the
//                   numbers are not yet for targets, budgets or a client headline.
//   Exploratory     something basic fails (too few mentions, no earned coverage, a score range too wide): use it
//                   to plan the next run, not to decide.
// And a change against the subject's previous scorecard counts only above the noise between runs (at least
// 5 points, more where the reliability check measured more).

export const MOVE_MIN = 5;          // points: below this, two runs of the same subject are not different
const ACC_TARGET = 200, ACC_MIN = 100, ACC_OK = 0.75;   // labels, and the lower bound of tone accuracy to pass
const AGREE_OK = 0.8;               // tone agreement between readings

const pct = (x) => `${Math.round(100 * x)}%`;
const LANG = { hi: 'Hindi', ta: 'Tamil', te: 'Telugu', kn: 'Kannada', ml: 'Malayalam', mr: 'Marathi', bn: 'Bengali', gu: 'Gujarati', pa: 'Punjabi', ur: 'Urdu', or: 'Odia', as: 'Assamese' };

export function readinessOf(sc, A) {
  const S = A.score || {}; const checks = [];
  const add = (key, name, state, detail, fix = null) => checks.push({ key, name, state, detail, fix });
  // 1. Measured accuracy (the check set).
  const ac = A.accuracy || {}; const tone = ac.tone?.accuracy;
  if ((ac.labelled || 0) >= ACC_TARGET && tone?.lo != null && tone.lo >= ACC_OK) add('accuracy', 'Measured accuracy', 'ok', `Tone right ${pct(tone.value)} (${pct(tone.lo)}–${pct(tone.hi)}) on ${ac.labelled} hand-labelled mentions.`);
  else if ((ac.labelled || 0) >= ACC_MIN && tone?.value != null) add('accuracy', 'Measured accuracy', tone.lo >= ACC_OK ? 'warn' : 'fail', `Tone right ${pct(tone.value)} (${pct(tone.lo)}–${pct(tone.hi)}) on ${ac.labelled} of the ${ACC_TARGET} labels the check set aims for.`, tone.lo >= ACC_OK ? `Label ${ACC_TARGET - ac.labelled} more to finish the check set.` : 'The readings are wrong too often on this subject: review the labelled disagreements before deciding.');
  // Without 100 hand labels, the independent audit measures it (lib/scorecard.js auditCheck): tone agreement on a
  // stratified sample, plus relevance. Hand labels replace it once there are enough.
  // From 10 audited mentions: the interval is wide on so few, and the state follows its lower bound.
  else if (A.audit?.tone?.n >= 10) {
    const t = A.audit.tone, r = A.audit.relevance; const lo = Math.min(t.lo ?? 0, r?.lo ?? 1);
    add('accuracy', 'Measured accuracy', lo >= ACC_OK ? 'ok' : t.value >= ACC_OK ? 'warn' : 'fail',
      `Independent audit of ${A.audit.n} mentions: tone agrees ${pct(t.value)} (${pct(t.lo)}–${pct(t.hi)}), about the subject or not ${pct(r.value)} (${pct(r.lo)}–${pct(r.hi)}).`,
      lo >= ACC_OK ? null : t.value >= ACC_OK ? 'The audit sample leaves a wide range: a larger depth or hand labels narrow it.' : 'Readings and the audit disagree too often: review the disagreements listed under accuracy before deciding.');
  }
  else add('accuracy', 'Measured accuracy', 'missing', A.audit?.error ? `The accuracy audit could not run: ${A.audit.error}` : A.audit ? `The audit found only ${A.audit.tone?.n || 0} mentions that it and the scorecard both count as about the subject (needs 10).` : 'The accuracy audit is still running.', A.audit ? 'Too few mentions by others: run at a larger depth or over a longer window.' : 'It runs at the end of every build; open the scorecard again in a minute.');
  // 2. Consistency of the readings: the reliability check if run, else the build's own two readings.
  const rl = A.reliability?.tone?.agree; const cons = sc.data?.stages?.tagging?.consensus;
  const agree = rl?.value ?? (cons?.n ? cons.agreed / cons.n : null);
  const how = rl?.value != null ? `two full readings agree on tone for ${pct(rl.value)}` : cons?.n ? `the build's two readings agreed on ${pct(agree)}; disagreements were settled by a third` : null;
  if (agree == null) add('consistency', 'Consistent readings', 'missing', 'Not checked.', 'Run the reliability check.');
  // The build's own two readings agree less than two full readings (each disputed item gets a third), so they pass
  // from 70%; below 50% the readers are not reading the same thing and the third reading is settling coin tosses.
  else { const okAt = rl ? AGREE_OK : 0.7; add('consistency', 'Consistent readings', agree >= okAt ? 'ok' : agree >= 0.5 ? 'warn' : 'fail', how[0].toUpperCase() + how.slice(1) + '.', agree >= okAt ? null : agree >= 0.5 ? 'Treat tone percentages within about 5 points as the same.' : 'The readers disagree on most mentions: check what counts as being about the subject before deciding.'); }
  // 3. Enough mentions by others.
  // How many is enough is computed, not fixed (tools/analyze.py sufficiency): enough for +-5 points on the sentiment
  // part under the reach weights, a score range within 10, and at least 100.
  const nv = (S.n || 0) - (S.own || 0); const SM = A.sample;
  if (SM) add('sample', 'Enough mentions', SM.met ? 'ok' : SM.n >= SM.needed * 0.6 ? 'warn' : 'fail', `${SM.n} mentions by others (${Math.round(SM.n_eff)} effective after reach weighting) put the sentiment part within about ±${Math.round(SM.half_width)} points; ±5 needs about ${SM.needed}.`,
    SM.met ? null : `${SM.deficit} more mentions by others are needed: builds collect more in rounds; a Deep run or a longer window reaches further.`);
  else add('sample', 'Enough mentions', nv >= 150 ? 'ok' : nv >= 60 ? 'warn' : 'fail', `${nv} mentions by others.`, nv >= 150 ? null : 'Run at a larger depth or over a longer window.');
  // 4. A narrow enough score range.
  const w = S.lo != null ? S.hi - S.lo : null;
  add('range', 'Narrow score range', w == null ? 'fail' : w <= 10 ? 'ok' : w <= 15 ? 'warn' : 'fail', w == null ? 'Too few mentions for an interval.' : `The 90% range is ${Math.round(S.lo)}–${Math.round(S.hi)} (${Math.round(w)} points wide).`, w != null && w <= 10 ? null : 'More mentions narrow it.');
  // 5. How much of the score formula was measured.
  add('formula', 'Score fully measured', S.measured >= 0.85 ? 'ok' : S.measured >= 0.7 ? 'warn' : 'fail', `${pct(S.measured || 0)} of the formula measured${S.missing?.length ? `; not measured: ${S.missing.join(', ').toLowerCase()}` : ''}.`, S.measured >= 0.85 ? null : 'The missing parts count as neutral; use the core score to compare runs.');
  // 6. Coverage by the press: news (trade press included), press releases and official sources; forums and other
  // websites are earned too, but are not reporting.
  // Press in the scorecard's mentions, or in the subject's press archive for the window (articles collected across
  // runs and read once), whichever is larger; the archive's background news-index sweep counts as that route running.
  const press = Math.max((A.by?.channel || []).filter((r) => ['news', 'pr', 'official'].includes(r.key)).reduce((t, r) => t + r.n, 0), A.press?.n || 0);
  // Too little press is either a collection failure (a route did not run) or a finding (every route ran and little
  // exists: a news channel is rarely written about by its rivals). Only the first fails the check.
  const gd = A.press?.gdelt;
  const routes = A.pressRoutes ? A.pressRoutes.map((r) => (/wider-web index/.test(r.name) && gd?.ok ? { ...r, ok: true, reason: null } : r)) : null;
  const broken = (routes || []).filter((r) => !r.ok);
  const searched = routes ? routes.map((r) => r.name).join(', ') : null;
  const arch = A.press?.archive ? ` The press archive holds ${A.press.found} articles in this window (${A.press.n} about the subject${A.press.unread ? `, ${A.press.unread} still to read` : ''}).` : '';
  if (press >= 10) add('coverage', 'News and press coverage', 'ok', `${press} news, trade-press, press-release and official mentions.${arch}`);
  else if (routes && !broken.length) add('coverage', 'News and press coverage', 'warn', `${press} news, trade-press, press-release and official mentions after searching ${searched}${arch}: every route ran, and little press coverage of this subject exists in this window. Earned-media quality counts as neutral; decisions rest on the conversation.`, press >= 3 ? null : 'A longer window finds more reporting, if any exists.');
  else add('coverage', 'News and press coverage', press >= 3 ? 'warn' : 'fail', `${press} news, trade-press, press-release and official mentions.${arch}${broken.length ? ` Not searched: ${broken.map((r) => `${r.name} (${r.reason || 'failed'})`).join('; ')}.` : ''}`, broken.length ? 'Rebuild the scorecard once those routes answer; the build retries each of them.' : 'Rebuild the scorecard: new builds record which press routes ran.');
  // 7. Collection spread across the window.
  const rc = A.recency;
  add('timing', 'Collection spread over the window', rc?.leaning ? 'warn' : 'ok', rc?.late_share != null ? `${pct(rc.late_share)} of dated mentions in the last third of the window.` : 'Too few dated mentions to check.', rc?.leaning ? 'Momentum and late spikes may be how posts were found; do not act on them alone.' : null);
  // 8. Narratives cover the talk.
  const nc = A.narrative_coverage;
  // As with the press: discovery that ran on all of the unassigned talk and found no further recurring claim is a
  // finding (the rest is one-off remarks), not a failure.
  const disc = sc.data?.stages?.tagging?.discovery;
  if (nc) {
    const few = (S.n || 0) - (S.own || 0) < 60;   // too few mentions by others for several people to share a claim
    const exhausted = (disc && (disc.rounds >= 1 || disc.skipped)) || few;
    add('narratives', 'Narratives cover the talk', nc.unassigned <= 0.4 ? 'ok' : nc.unassigned <= 0.6 || exhausted ? 'warn' : 'fail',
      `${pct(nc.unassigned)} of mentions in no narrative${few && nc.unassigned > 0.4 ? `; with only ${(S.n || 0) - (S.own || 0)} mentions by others, few claims recur often enough to form a narrative` : disc?.skipped && !disc.rounds && nc.unassigned > 0.4 ? `; narrative discovery had ${disc.skipped}, too little for a claim several people share` : exhausted && nc.unassigned > 0.4 ? `; narrative discovery ran ${disc.rounds} round${disc.rounds === 1 ? '' : 's'} on the unassigned talk and found no further claim that several people share, so the rest is one-off remarks` : ''}.`,
      nc.unassigned <= 0.4 ? null : exhausted ? 'Narrative shares describe the recurring part of the talk; read the rest through tone and drivers.' : 'Rebuild or read again: discovery runs on the unassigned talk in rounds.');
  }
  // 9. Places, for any city-level reading.
  const placed = (A.by?.geo || []).filter((r) => r.key && r.key !== 'Unknown').reduce((t, r) => t + r.n, 0);
  add('places', 'Places known (for city or state decisions)', placed / Math.max(1, A.n) >= 0.3 ? 'ok' : 'warn', `${pct(placed / Math.max(1, A.n))} of mentions have a place.`, placed / Math.max(1, A.n) >= 0.3 ? null : 'Do not make city or state decisions from this scorecard; dealer locations help.');

  // 10. The language the subject is talked about in (the subject profile) is in what was collected: a Tamil-first
  // channel read only through English posts describes its English-speaking audience, not its audience.
  const P = A.profile;
  if (P && P.primary_language && P.primary_language !== 'en') {
    const L = LANG[P.primary_language] || P.primary_language;
    const rows = A.by?.lang || []; const tot = rows.reduce((t, r) => t + r.n, 0) || 1;
    const got = rows.filter((r) => String(r.key).split('-')[0] === P.primary_language).reduce((t, r) => t + r.n, 0) / tot;
    const want = P.language_mix?.find((m) => m.lang === P.primary_language)?.share ?? 0.5;
    add('language', `Talk in ${L} collected`, got >= want * 0.5 ? 'ok' : got >= want * 0.2 ? 'warn' : 'fail', `${pct(got)} of mentions are in ${L} (in its script or typed in Latin letters); the subject is expected to be about ${pct(want)} ${L}.`,
      got >= want * 0.5 ? null : `Collection under-represents ${L}: rebuild the scorecard (builds search in ${L} with the name in ${L} script) or add ${L} sources.`);
  }
  // 11. A preliminary scorecard: social posts and comments are still being collected.
  if (sc.data?.preliminary) add('complete', 'Collection complete', 'warn', 'Preliminary: social posts and comments are still arriving; the scorecard updates itself when they land.', 'Wait for the update before deciding.');
  const st = (k) => checks.find((c) => c.key === k)?.state;
  const fails = checks.filter((c) => c.state === 'fail' && c.key !== 'accuracy' && c.key !== 'places');
  const grade = st('accuracy') === 'ok' && st('consistency') === 'ok' && !fails.length && !sc.data?.preliminary ? 'decision' : !fails.length && st('accuracy') !== 'fail' ? 'directional' : 'exploratory';
  const NAME = { decision: 'Decision-grade', directional: 'Directional', exploratory: 'Exploratory' };
  const USE = {
    decision: 'The findings and the score range can carry a decision. Compare runs on the core score, and treat changes under the movement threshold as no change.',
    directional: 'Act on where the trouble is and what people value (the findings below survive the correction for many tests). Do not set targets, budgets or a client headline on the score or exact percentages until accuracy is measured.',
    exploratory: 'Use this run to plan the next one; fix the failing checks before deciding anything on it.',
  };
  return { grade, name: NAME[grade], use: USE[grade], checks, statement: `Decision readiness: ${NAME[grade]}. ${USE[grade]}` };
}

// Change against the previous scorecard of the same subject: counted only above the noise.
export function movementOf(cur, prev, prevSc, reliability, rules = null) {
  if (!prev?.score?.value || !cur?.score?.value) return null;
  // Readings made under different rules are not comparable: a difference would mix a change in what people said
  // with a change in how it was read (a Tamil channel's core score "fell" 9 points when emoji praise for a minister
  // stopped counting as praise for the channel).
  if (rules && (!rules.now || !rules.before || rules.now !== rules.before)) {
    const when0 = prevSc ? `the ${prevSc.depth} run of ${new Date(prevSc.created).toISOString().slice(0, 10)}` : 'the previous run';
    return { previous: prevSc?.id || null, comparable: false, real: false, statement: `Not compared with ${when0}: the two were read under different reading rules, so a difference would mix a change in the talk with a change in how it was read. Read the earlier one again with current rules to compare.` };
  }
  const swing = Math.max(reliability?.sentiment_part?.swing ?? 0, reliability?.sentiment_part?.stored_swing ?? 0);
  // The reliability swing is on the sentiment part (30% of the score) of a sample; the threshold never drops below 5.
  const threshold = Math.max(MOVE_MIN, Math.round(swing));
  const pick = (A) => (A.score.core?.value != null ? { v: A.score.core.value, lo: A.score.core.lo, hi: A.score.core.hi, what: 'core score' } : { v: A.score.value, lo: A.score.lo, hi: A.score.hi, what: 'score' });
  const a = pick(cur), b = pick(prev);
  if (a.what !== b.what) return null;
  const d = a.v - b.v; const overlap = a.lo != null && b.lo != null && a.lo <= b.hi && b.lo <= a.hi;
  const real = Math.abs(d) >= threshold && !overlap;
  const when = prevSc ? `the ${prevSc.depth} run of ${new Date(prevSc.created).toISOString().slice(0, 10)} (${prevSc.from_date} to ${prevSc.to_date})` : 'the previous run';
  const statement = real
    ? `Against ${when}, the ${a.what} ${d > 0 ? 'rose' : 'fell'} by ${Math.abs(d).toFixed(1)} points (${b.v.toFixed(0)} to ${a.v.toFixed(0)}); that is above the ${threshold}-point noise between runs and the ranges do not overlap, so it is a real change.`
    : `Against ${when}, the ${a.what} is ${a.v.toFixed(0)} against ${b.v.toFixed(0)}: ${Math.abs(d) < threshold ? `a ${Math.abs(d).toFixed(1)}-point difference, under the ${threshold}-point noise between runs` : 'the ranges overlap'}, so there is no real change.`;
  return { previous: prevSc?.id || null, what: a.what, now: a.v, before: b.v, delta: d, threshold, overlap, real, statement };
}
