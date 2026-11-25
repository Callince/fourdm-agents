// Contact extraction from what creators publish, and the run cost log. Offline.
const test = require('node:test');
const assert = require('node:assert');
const CT = require('../lib/contacts');
const db = require('../db');
const meter = require('../lib/meter');
const { costLog } = require('../lib/costs');

test('e-mails, phones, WhatsApp and managers come out of bios as written', () => {
  const c = CT.fromProfile({ platform: 'instagram', bio: '☕ Coffee lover | Bengaluru\n📩 collab: priya.brews [at] gmail [dot] com\nWhatsApp: +91 98450 12345\nManaged by @talentcafe.in\nhttps://priyabrews.com', posts: [{ caption: 'For collabs mail hello@priyabrews.com' }] });
  assert.deepStrictEqual(c.emails.map(x => x.value).sort(), ['hello@priyabrews.com', 'priya.brews@gmail.com']);
  assert.deepStrictEqual(c.whatsapp.map(x => x.value), ['+919845012345']);
  assert.deepStrictEqual(c.managers.map(x => x.value), ['@talentcafe.in']);
  assert.ok(c.links.some(l => l.value === 'https://priyabrews.com'));
  assert.strictEqual(CT.best(c).email, 'hello@priyabrews.com');      // business-looking address first
  assert.match(CT.line(c), /hello@priyabrews\.com.*WhatsApp \+919845012345.*manager @talentcafe\.in/);
  const none = CT.fromProfile({ platform: 'tiktok', bio: 'just vibes ✨ follow for more', posts: [] });
  assert.strictEqual(CT.has(none), false);
  assert.strictEqual(CT.fromProfile({ platform: 'youtube', bio: 'logo@2x.png sentry@abc.ingest.io' }).emails.length, 0);
});

test('the cost log sums metered calls by stage and source', async () => {
  const p = db.saveProject({ brand: 'C', currency: 'INR' });
  const run = db.createRun(p.id, {}, { brand: 'C', currency: 'INR' });
  await meter.run({ runId: run.id, stage: 'discover' }, async () => { meter.log({ source: 'apify', what: 'Instagram hashtags', model: 'apify/instagram-hashtag-scraper', usd: 1.25, items: 500, kind: 'data' }); });
  await meter.run({ runId: run.id, stage: 'scan' }, async () => { meter.log({ source: 'openrouter', what: 'scan_instagram', model: 'z-ai/glm-5.3', usd: 0.02, kind: 'ai' }); meter.log({ source: 'openrouter', what: 'scan_instagram (reused)', usd: 0, kind: 'ai', reused: true }); });
  db.saveStage(run.id, 'optimise', { fx: { currency: 'INR', rate: 84 } });
  const c = costLog(run.id);
  assert.strictEqual(c.total_usd, 1.27); assert.strictEqual(c.data_usd, 1.25); assert.strictEqual(c.ai_usd, 0.02);
  assert.strictEqual(c.total_local, 106.68); assert.strictEqual(c.currency, 'INR');
  assert.deepStrictEqual(c.by_stage.map(x => x.stage), ['discover', 'scan']);
  assert.ok(c.notes.some(n => /reused/.test(n)));
});
