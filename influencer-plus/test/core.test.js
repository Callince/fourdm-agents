// Offline tests: no network, no paid API (IP_OFFLINE=1). Synthetic creators
// exercise metrics → tiers → fees → scan verification → optimiser → dashboard
// → the four report formats through the real Python renderer.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const db = require('../db');
const M = require('../lib/metrics');
const S = require('../lib/scan');
const O = require('../lib/optimise');
const D = require('../lib/discover');
const A = require('../lib/agents');

const DAY = 864e5;
function creator(platform, handle, followers, { views, likes, comments, bio = '', loc = null, caption = 'leg day training dubai gym', n = 12, verified = false, sponsor = null, rising = false } = {}) {
  return { id: `${platform}:${handle}`, platform, handle, name: handle.replace(/_/g, ' '), url: `https://example.com/${handle}`, bio, followers, following: Math.round(followers / 20), verified,
    posts: Array.from({ length: n }, (_, i) => ({ id: `${handle}${i}`, url: `https://example.com/${handle}/p/${i}`, caption: i === 2 && sponsor ? `New drop #ad @${sponsor}` : caption, hashtags: ['fitness', 'dubai'], mentions: i === 2 && sponsor ? [sponsor] : [],
      likes: Math.round((likes ?? followers * 0.03) * (rising && i < 4 ? 3 : 1)), comments: comments ?? Math.round(followers * 0.001), views: views != null ? Math.round(views * (rising && i < 4 ? 3 : 1)) : null,
      timestamp: new Date(Date.now() - (i * 3 + 1) * DAY).toISOString(), location: i < 3 ? loc : null })),
    sources: [{ kind: 'hashtag', q: '#dubaifitness', market: 'United Arab Emirates' }], data_source: 'test', measured_at: new Date().toISOString() };
}
const brief = { brand: 'Gymshark', category: 'fitness apparel', geos: ['United Arab Emirates'], platforms: ['instagram', 'tiktok', 'youtube'], competitors: [{ name: 'Nike', handle: 'nike' }],
  tiers: { celebrity: 1, macro: 1, micro: 2, nano: 2, emerging: 1 }, objective: 'engagement', budget: 150000, currency: 'AED', ctx: { themes: ['training', 'gym'] } };

const profiles = [
  creator('instagram', 'big_star', 3_000_000, { verified: true, bio: 'Dubai', loc: 'Dubai Marina' }),
  creator('instagram', 'macro_coach', 350_000, { bio: 'Coach in Abu Dhabi', loc: 'Abu Dhabi' }),
  creator('instagram', 'micro_lifter', 42_000, { bio: 'Dubai gym', sponsor: 'nike', loc: 'Dubai' }),
  creator('instagram', 'micro_two', 25_000, { bio: 'UAE fitness', loc: 'Dubai' }),
  creator('instagram', 'nano_one', 4_000, { bio: 'dubai', likes: 300 }),
  creator('instagram', 'nano_two', 7_500, { bio: 'dubai trainer', loc: 'Dubai' }),
  creator('instagram', 'london_guy', 80_000, { bio: 'London', loc: 'London' }),
  creator('tiktok', 'tt_rising', 18_000, { views: 60_000, rising: true, bio: 'dubai gym' }),
  creator('tiktok', 'tt_macro', 600_000, { views: 220_000, bio: 'UAE' }),
  creator('youtube', 'yt_micro', 60_000, { views: 9_000, likes: 400, comments: 40, bio: 'Training videos from Dubai' })
];

test('handles are extracted from files and URLs', () => {
  const h = A.handlesIn('Creators on Instagram: @fit_ani and @run.dxb\nhttps://www.tiktok.com/@gymbro_uae\nhttps://youtube.com/@coachsam');
  const ids = h.map(x => `${x.platform}:${x.handle.toLowerCase()}`).sort();
  assert.deepStrictEqual(ids, ['instagram:fit_ani', 'instagram:run.dxb', 'tiktok:gymbro_uae', 'youtube:coachsam']);
  assert.deepStrictEqual(D.handleFromUrl('https://www.instagram.com/p/abc/'), null);
});

let rows;
test('metrics, tiers, geography, sponsorship and fees are computed in code', () => {
  const r = M.classify(profiles, brief);
  rows = r.rows;
  const by = h => rows.find(x => x.handle === h);
  assert.strictEqual(by('big_star').tier, 'celebrity');
  assert.strictEqual(by('macro_coach').tier, 'macro');
  assert.strictEqual(by('nano_two').tier, 'nano');
  assert.strictEqual(by('tt_rising').tier, 'emerging', by('tt_rising').tier_reason);
  assert.strictEqual(by('london_guy').geo.match, 'outside');   // London in bio + post locations: evidence for another country
  assert.strictEqual(by('macro_coach').geo.match, 'confirmed');
  const ml = by('micro_lifter');
  assert.strictEqual(ml.metrics.sponsored_posts, 1);
  assert.strictEqual(ml.metrics.competitor_mentions[0].competitor, 'Nike');
  assert.ok(ml.fee.low > 0 && ml.fee.high >= ml.fee.low);
  assert.ok(by('tt_macro').er > 0 && by('tt_macro').median_views === 220000);
  for (const x of rows) assert.ok(x.tier_reason && x.popularity >= 0 && x.popularity <= 100);
});

test('scan verification drops brands not in the posts and counts sentiment', () => {
  const c = rows.find(x => x.handle === 'micro_lifter');
  const v = S.verify(c, { synopsis: 'A Dubai lifter with 42,000 followers and 999,999 fans.', brands_endorsed: [{ brand: 'Nike', post: 2, type: 'paid' }, { brand: 'Adidas', post: 1, type: 'paid' }], comment_labels: 'PPPNU', brand_fit: { score: 140 }, content_quality: { score: 70 } }, JSON.stringify({ followers: 42000 }), ['a', 'b', 'c', 'd', 'e']);
  assert.deepStrictEqual(v.brands.map(b => b.brand), ['Nike']);
  assert.strictEqual(v.brands_dropped, 1);
  assert.strictEqual(v.sentiment.positive, 60); assert.strictEqual(v.sentiment.negative, 20);
  assert.strictEqual(v.brand_fit, 100);
  assert.ok(!/999,999/.test(v.synopsis));
});

test('optimiser fills the tier quotas within the budget', () => {
  for (const c of rows) { c.scan = { brand_fit: 70, quality: 70, sentiment: { score: 70 }, safety: [], page_class: 'Expert / educational', audience: {} }; c.correlation = S.correlation(c); }
  const budget = 40000;
  const s = O.solve(rows, brief.tiers, budget, 'engagement', 2, {}, { platforms: brief.platforms });
  const cost = s.sel.reduce((a, x) => a + x.cost, 0);
  assert.ok(cost <= budget, `cost ${cost} > ${budget}`);
  assert.ok(s.sel.length >= 1);
  const tiny = O.solve(rows, brief.tiers, 500, 'engagement', 2, {});
  assert.ok(tiny.sel.reduce((a, x) => a + x.cost, 0) <= 500);
  assert.ok(tiny.notes.some(n => /budget too small/.test(n)));
  const v = O.voice(rows, brief, 100000);
  assert.strictEqual(v.now.find(x => x.brand === 'Nike').posts, 1);
  assert.ok(v.projected[0].sov > (v.now[0].sov || 0));
});

test('dashboard and the four report formats render from one model', async () => {
  const pipeline = require('../lib/pipeline');
  const report = require('../lib/report');
  const project = db.saveProject({ ...brief });
  const run = db.createRun(project.id, { depth: 'fast' }, { ...brief, id: project.id });
  db.saveInfluencers(run.id, rows.map(r => ({ ...r, status: 'shortlisted' })));
  db.saveStage(run.id, 'context', { summary: 'Launch of the training range in the UAE', themes: ['training'], files: [] });
  db.saveStage(run.id, 'plan', { depth: 'fast', markets: [{ market: 'United Arab Emirates', hashtags: ['dubaifitness'], searches: ['gym dubai'] }], estimate: { usd: 1 } });
  db.saveStage(run.id, 'discover', { candidates: profiles.map(p => ({ id: p.id, platform: p.platform, handle: p.handle, sources: p.sources })), stats: { queries: { 'instagram hashtag posts': 50 }, errors: [] } });
  db.saveStage(run.id, 'enrich', { count: profiles.length, attempted: { instagram: 7 }, cross: { checked: 2, agree: 2, rows: [] } });
  const cls = M.classify(profiles, brief);
  db.saveStage(run.id, 'classify', { count: rows.length, grid: { instagram: { macro: 1 } }, bench: cls.bench, bands: cls.bands, geo: { confirmed: 3 } });
  db.saveStage(run.id, 'scan', { scanned: rows.length, comments: 0, models: ['test'], cost_usd: 0 });
  const r = await O.run(db.influencerRows(run.id), brief, { summary: 'x' }, { runId: run.id, say: () => {}, budgetUSD: 40000, posts: 2 });
  db.saveStage(run.id, 'optimise', { ...r, fx: { currency: 'AED', rate: 3.67 } });
  const d = pipeline.buildDashboard(run.id);
  db.saveStage(run.id, 'dashboard', d);
  db.updateRun(run.id, { status: 'done' });
  assert.ok(d.funnel.length === 3 && d.stats.selected === r.selected.length);
  process.env.IP_REPORTS_TEST = '1';
  db.setSetting('reports_dir', path.join(db.DATA_DIR, 'reports'));
  for (const f of ['xlsx', 'docx', 'pptx', 'pdf']) {
    const x = await report.exportRun(run.id, f);
    assert.ok(fs.existsSync(x.file) && x.bytes > 3000, `${f} too small (${x.bytes})`);
  }
});
