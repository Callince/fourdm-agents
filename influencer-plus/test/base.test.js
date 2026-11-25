// The influencer base: merge rules, imports parsed in code, filtered exports. Offline.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const db = require('../db');
const B = require('../lib/base');
const IM = require('../lib/importer');
const probe = require('../lib/probe');

test('measured numbers beat imported ones; empty values never overwrite', () => {
  B.upsertMany([{ platform: 'instagram', handle: '@Fit_Ani', followers: 50000, email: 'ani@x.com', categories: ['Fitness'] }], { source: 'import:list.xlsx' });
  B.upsertMany([{ platform: 'instagram', handle: 'fit_ani', followers: 61234, measured: true, er: 0.031, markets: ['United Arab Emirates'] }], { source: 'discovery', runId: 7, brief: 'Gymshark · fitness' });
  B.upsertMany([{ platform: 'instagram', handle: 'fit_ani', followers: 40000, email: '' }], { source: 'import:old.csv' });
  const r = B.get('instagram:fit_ani');
  assert.strictEqual(r.followers, 61234);
  assert.match(r.followers_src, /^measured/);
  assert.strictEqual(r.email, 'ani@x.com');
  assert.deepStrictEqual(r.markets, ['United Arab Emirates']);
  assert.deepStrictEqual(r.sources.sort(), ['discovery', 'import:list.xlsx', 'import:old.csv']);
  assert.strictEqual(r.tier, 'micro');
  const yt = B.upsertMany([{ platform: 'youtube', handle: 'UCG7J20LhUeLl6y_Emi7OJrA' }], { source: 'x' });
  assert.strictEqual(yt.added, 1); assert.ok(B.get('youtube:UCG7J20LhUeLl6y_Emi7OJrA'));
  const s = B.search({ q: 'fitness', market: 'UAE' });
  assert.strictEqual(s.total, 1);
  assert.strictEqual(B.search({ contact: '1' }).total, 1);
  assert.strictEqual(B.search({ min: 70000 }).total, 0);
});

test('numbers in any notation', () => {
  assert.strictEqual(IM.num('1.2M'), 1200000); assert.strictEqual(IM.num('12,5k'), 12500); assert.strictEqual(IM.num('12,500'), 12500);
  assert.strictEqual(IM.num('3 lakh'), 300000); assert.strictEqual(IM.num('850', 1000), 850000); assert.strictEqual(IM.num('n/a'), null);
  assert.strictEqual(IM.pct('3.4%'), 0.034); assert.strictEqual(IM.pct('0.05'), 0.05);
});

test('a mapped table becomes one record per platform per row', () => {
  const t = { name: 'Sheet1', columns: ['Creator', 'IG', 'IG Followers', 'YouTube', 'Niche', 'Mail'], rows: [
    ['Ani K', 'https://instagram.com/fit_ani2/', '52K', 'https://www.youtube.com/@aniTrains', 'fitness / yoga', 'a@b.co'],
    ['No Handle', '', '', '', 'food', ''],
    ['Sam', '@sam.runs', '1.1M', '', 'running', '']] };
  const m = { fields: { Creator: 'name', IG: 'instagram_url', 'IG Followers': 'instagram_followers', YouTube: 'youtube_url', Niche: 'category', Mail: 'email' }, mult: 1 };
  const { recs, issues } = IM.applyMapping(t, m);
  assert.deepStrictEqual(recs.map(r => `${r.platform}:${r.handle}`), ['instagram:fit_ani2', 'youtube:aniTrains', 'instagram:sam.runs']);
  assert.strictEqual(recs[0].followers, 52000); assert.strictEqual(recs[2].followers, 1100000);
  assert.deepStrictEqual(recs[0].categories, ['fitness', 'yoga']);
  assert.ok(/1 row/.test(issues[0]));
});

test('table reader finds the header row in a CSV', async () => {
  const f = path.join(db.DATA_DIR, 'list.csv');
  fs.writeFileSync(f, 'Influencer list Q3\n\nName;Instagram;Followers\nAni;@fit_ani;12k\nSam;@sam.runs;1.1M\n');
  await probe.run('table.py', ['--file', f, '--out', f + '.json']);
  const t = probe.readJSON(f + '.json');
  assert.deepStrictEqual(t.tables[0].columns, ['Name', 'Instagram', 'Followers']);
  assert.strictEqual(t.tables[0].total, 2);
});

test('the filtered base downloads as Excel, PDF and Word', async () => {
  const report = require('../lib/report');
  db.setSetting('reports_dir', path.join(db.DATA_DIR, 'reports'));
  for (const f of ['xlsx', 'pdf', 'docx']) {
    const r = await report.exportBase({ platform: 'instagram' }, f);
    assert.ok(fs.existsSync(r.file) && r.bytes > 3000, `${f} ${r.bytes}`);
    assert.strictEqual(r.total, 1);
  }
  assert.match(B.csv({}), /fit_ani/);
});
