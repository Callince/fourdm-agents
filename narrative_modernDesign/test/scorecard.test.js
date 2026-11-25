// Scorecard analysis (tools/analyze.py through lib/scorecard.js): scores, filters, time handling and
// the statistics' own guards. Skipped where no Python with pandas and SciPy is installed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.NARRATIVE_DB = join(tmpdir(), `narrative-score-${process.pid}.sqlite`);
const { analyse, namesOf, nameMatcher, mergeOwned } = await import('../lib/scorecard.js');
const { unbackedFigures } = await import('../lib/explain.js');

// A seeded generator, so the data and the result are the same on every run.
let seed = 7; const rnd = () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646;
const pick = (a) => a[Math.floor(rnd() * a.length)];
const DAY = 86400e3, t0 = Date.parse('2026-10-10T06:00:00Z');
const mentions = Array.from({ length: 300 }, (_, i) => {
  const channel = pick(['news', 'social', 'reddit', 'video', 'comments', 'blogs']);
  return { id: 'm' + i, channel, media: channel === 'news' ? 'earned' : 'shared', platform: channel, outlet: pick(['@a', 'The Hindu', 'x.com']), posted: t0 + Math.floor(rnd() * 20) * DAY,
    text: pick(['great service #casagrand', 'terrible delay angry #fail', 'new launch in chennai', 'refund not given scam']), sentiment: Math.max(-1, Math.min(1, rnd() * 2 - 1 - (channel === 'reddit' ? 0.6 : 0))),
    stance: 'neutral', emotion: pick(['anger', 'joy', 'neutral']), narrative: pick(['n1', 'n2', null]), geo_about: pick(['Tamil Nadu', 'Karnataka', null]), lang: pick(['en', 'en-GB', 'ta']), segment: pick(['Public (people)', 'Journalists & media']), reach: Math.floor(rnd() * 5000), credibility: rnd(), dated: true };
});
// Undated items (AI answers) must stay out of the time series.
for (let i = 0; i < 12; i++) mentions.push({ id: 'ai:' + i, channel: 'ai', media: 'ai', platform: 'ChatGPT', posted: t0 + 19 * DAY, text: 'Casagrand is a developer', sentiment: 0.2, dated: false });

let ok = true;
const run = async (filters = {}) => { try { return await analyse({ type: 'brand', entity: 'Casagrand', mentions, narratives: [{ id: 'n1', label: 'Delays' }], ai: [], filters }); } catch (e) { if (/No Python/.test(e.message)) { ok = false; return null; } throw e; } };

test('a scorecard has a 0-100 score, its components and an interval', async (t) => {
  const A = await run(); if (!ok) return t.skip('no Python with pandas');
  assert.ok(A.score.value >= 0 && A.score.value <= 100);
  assert.ok(A.score.lo <= A.score.value + 1 && A.score.hi >= A.score.value - 1);
  assert.equal(A.score.components.length, 6);
  assert.ok(A.crosstabs.length >= 4); assert.ok(A.corr.daily_pearson.vars.length >= 4);
});

test('filters recompute everything on the subset', async (t) => {
  const A = await run({ channel: ['reddit'] }); if (!ok) return t.skip('no Python with pandas');
  assert.equal(A.n, mentions.filter((m) => m.channel === 'reddit').length);
  assert.ok(A.options.channel.length >= 6, 'options come from the whole set, so other values stay selectable');
});

test('undated items stay out of the series; language codes are normalised; emotion is not a driver', async (t) => {
  const A = await run(); if (!ok) return t.skip('no Python with pandas');
  const total = A.series.cols['All mentions'].reduce((a, b) => a + b, 0);
  assert.equal(total, 300);
  assert.ok(!A.options.lang.some((o) => o.value === 'en-GB'));
  assert.ok(!A.drivers.some((d) => d.dim === 'Emotion'));
  assert.ok(A.drivers[0].lift >= 1, 'the most negative group leads');
});

test('a scorecard can name several things, and a brand counts without its generic suffix', () => {
  const sc = { entity: 'Jawa Bikes, Jawa Bobber 42, Yezdi Bikes', type: 'brand' };
  assert.deepEqual(namesOf(sc), ['Jawa Bikes', 'Jawa', 'Jawa Bobber 42', 'Yezdi Bikes', 'Yezdi']);
  const m = nameMatcher(sc);
  assert.ok(m('jawa-bobber 42 review')); assert.ok(m('Jawa 42 launched')); assert.ok(m('Yezdi bike owners meet'));
  assert.ok(!m('Javanese food in Jawa Timur'), 'a shortened name needs context'); assert.ok(!m('Yezdikhast is a town'));
  // With the planner's judgement: Yezdi is distinctive and stands alone; Jawa is ambiguous and still needs context.
  const p = nameMatcher(sc, { anchors: ['Jawa', 'Yezdi', 'Jawa Motorcycles'], anchorAmbiguous: ['Jawa'], anchorContext: ['motorcycle'] });
  assert.ok(p('Just rode the new Yezdi Adventure')); assert.ok(!p('Jawa Timur floods')); assert.ok(p('Jawa motorcycle sales rise'));
});

test('a written reading may use only figures that are in the analysis', () => {
  const dg = { score: { value: 77, interval_90: [74, 80] }, channels: [{ name: 'reddit', negative: '36%', net_tone: -0.02, lift: 3.86 }], window: '2026-09-15 to 2026-11-08' };
  assert.deepEqual(unbackedFigures({ a: 'Reddit is 36% negative (lift 3.86), net tone -0.02; the score is 77 (74 to 80). Three narratives stand out.' }, dg), []);
  assert.deepEqual(unbackedFigures({ a: 'Reddit is 41% negative and the score rose 12.5 points.' }, dg), ['41%', '12.5']);
});

test('own Search Console and GA4 join the daily series, and a lead from mentions to brand searches is found', async (t) => {
  // Brand searches that follow mentions by one day; sessions that do not follow them at all.
  const per = new Map(); for (const m of mentions) if (m.dated !== false) { const d = new Date(m.posted + 5.5 * 3600e3).toISOString().slice(0, 10); per.set(d, (per.get(d) || 0) + 1); }
  const days = [...per.keys()].sort(); const shift = (d, k) => new Date(Date.parse(d + 'T12:00:00Z') + k * DAY).toISOString().slice(0, 10);
  const firstparty = days.map((d, i) => ({ date: shift(d, 1), brand_searches: 100 + 40 * per.get(d), sessions: 500 + (i % 3) * 7 }));
  let A; try { A = await analyse({ type: 'brand', entity: 'Casagrand', mentions, narratives: [], ai: [], firstparty, filters: {} }); } catch (e) { if (/No Python/.test(e.message)) return t.skip('no Python'); throw e; }
  assert.ok(A.series.cols['Brand searches'] && A.series.cols['Website sessions']);
  const s = A.demand.find((d) => d.series === 'Brand searches');
  assert.equal(s.lag, 1); assert.ok(s.r > 0.8 && s.p < 0.05);
  assert.ok(A.statements.some((x) => /followed by more searches for the name 1 day later/.test(x)));
});

test('public collection is the base and a connected account is layered on top: the same post or comment is one mention', () => {
  const pub = [
    { id: 'soc:1', channel: 'social', media: 'shared', platform: 'instagram', url: 'https://www.instagram.com/p/DeWZLbujhPv/', text: 'Every Golu brings a tradition to life #777Pandigai', reach: 12, extra: { by: 'hashtag' } },
    { id: 'soc:2', channel: 'comments', media: 'shared', platform: 'instagram', url: 'https://www.instagram.com/p/DeWZLbujhPv/', text: 'Super, love the 777 pickles!', reach: 1 },
    { id: 'soc:3', channel: 'social', media: 'shared', platform: 'facebook', url: 'https://www.facebook.com/komaki/posts/1234567890123', text: 'Visited a Komaki showroom', reach: 3 },
  ];
  const own = [
    { id: 'own:wig:m1', kind: 'post', via: 'windsor', channel: 'owned social', media: 'owned', platform: 'Instagram (own account)', url: 'https://www.instagram.com/reel/DeWZLbujhPv/', text: 'Every Golu brings a tradition to life #777Pandigai', reach: 340, extra: { account: 'sgr777food' } },
    { id: 'own:wigc:c1', kind: 'comment', via: 'windsor', channel: 'comments', media: 'shared', platform: 'Instagram', url: 'https://www.instagram.com/reel/DeWZLbujhPv/', text: 'Super, love the 777 pickles!', reach: 3, under: 'Every Golu brings a tradition' },
    { id: 'own:wigc:c2', kind: 'comment', via: 'windsor', channel: 'comments', media: 'shared', platform: 'Instagram', url: 'https://www.instagram.com/reel/DeWZLbujhPv/', text: 'Is this available in Delhi stores?', reach: 0 },
  ];
  const M = mergeOwned([...pub, ...own]);
  assert.deepEqual(M.map((m) => m.id), ['soc:1', 'soc:2', 'soc:3', 'own:wigc:c2']);
  const post = M[0]; assert.equal(post.channel, 'owned social'); assert.equal(post.reach, 340); assert.deepEqual(post.extra.sources, ['public collection', 'connected account']); assert.equal(post.extra.by, 'hashtag');
  assert.equal(M[1].under, 'Every Golu brings a tradition'); assert.equal(M[2].channel, 'social', 'a public post no account holds is untouched');
  assert.ok(M.every((m) => !('kind' in m) && !('via' in m)));
});

test('one fixed score formula: what could not be measured counts as neutral and is named; the subject’s own posts and ads stay out of tone', async (t) => {
  const others = mentions.filter((m) => m.dated !== false).map((m) => ({ ...m, narrative: null }));
  const own = Array.from({ length: 60 }, (_, i) => ({ id: 'own' + i, channel: i % 2 ? 'paid' : 'owned social', media: i % 2 ? 'paid' : 'owned', segment: 'Brand & PR', platform: 'Meta ads', outlet: 'Casagrand', posted: t0 + (i % 20) * DAY, text: 'Book now, best homes', sentiment: 1, stance: 'favourable', emotion: 'joy', reach: 500, credibility: 0.5 }));
  let A, B; try {
    A = await analyse({ type: 'brand', entity: 'Casagrand', mentions: others, narratives: [], ai: [], filters: {} });
    B = await analyse({ type: 'brand', entity: 'Casagrand', mentions: [...others, ...own], narratives: [], ai: [], filters: {} });
  } catch (e) { if (/No Python/.test(e.message)) return t.skip('no Python'); throw e; }
  // No narrative assigned and no AI answers: both are missing, named, and counted as 50 at their own weight.
  assert.ok(A.score.missing.includes('Narrative favourability') && A.score.missing.includes('AI answer standing'));
  assert.ok(A.score.measured < 0.75);
  const c = A.score.components; const expect = c.reduce((s, x) => s + (x.value ?? 50) * x.weight, 0) / c.reduce((s, x) => s + x.weight, 0);
  assert.ok(Math.abs(A.score.value - expect) < 1e-3, 'missing components are not reweighted away');   // outputs are rounded to 4 decimals
  assert.ok(A.statements.some((x) => /measures \d+% of its formula/.test(x)));
  // Sixty glowing own posts and ads do not move tone or the sentiment component.
  assert.equal(B.tone.own, 60); assert.ok(Math.abs(B.tone.net - A.tone.net) < 1e-9);
  assert.equal(B.score.components.find((x) => x.key === 'sentiment').value, A.score.components.find((x) => x.key === 'sentiment').value);
  assert.ok(B.statements.some((x) => /leave out the subject's own 60/.test(x)));
});

test('the core score uses only the parts every run measures, so it is the same whether or not the others were measured', async (t) => {
  const base = mentions.filter((m) => m.dated !== false);
  let A, B; try {
    A = await analyse({ type: 'brand', entity: 'Casagrand', mentions: base.map((m) => ({ ...m, narrative: null })), narratives: [], ai: [], filters: {} });
    B = await analyse({ type: 'brand', entity: 'Casagrand', mentions: base, narratives: [{ id: 'n1', label: 'Delays' }, { id: 'n2', label: 'Launch' }], ai: [], filters: {} });
  } catch (e) { if (/No Python/.test(e.message)) return t.skip('no Python'); throw e; }
  // No AI answers here, so the brand core (which needs them) is absent; a run with AI answers has one.
  assert.equal(A.score.core, null);
  const ai = [{ engine: 'x', prompt_kind: 'reputation', run: 1, mentioned: true, position: 1, sentiment: 0.2, framing: null, citations: [] }, { engine: 'y', prompt_kind: 'discovery', run: 1, mentioned: false, position: null, sentiment: null, framing: null, citations: [] }];
  const C = await analyse({ type: 'brand', entity: 'Casagrand', mentions: base.map((m) => ({ ...m, narrative: null })), narratives: [], ai, filters: {} });
  const D = await analyse({ type: 'brand', entity: 'Casagrand', mentions: base, narratives: [{ id: 'n1', label: 'Delays' }, { id: 'n2', label: 'Launch' }], ai, filters: {} });
  assert.ok(C.score.core && D.score.core);
  assert.ok(Math.abs(C.score.core.value - D.score.core.value) < 1e-6, 'narratives measured or not, the core is the same');
  assert.ok(D.statements.some((x) => /^Core score/.test(x)));
});
