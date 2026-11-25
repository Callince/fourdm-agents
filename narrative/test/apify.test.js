// Apify connector against mocked Apify responses: no run is started, nothing is charged.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.NARRATIVE_DB = join(tmpdir(), `narrative-apify-${process.pid}.sqlite`);
process.env.APIFY_TOKEN = 'test-token';
const { setSetting } = await import('../lib/db.js');
setSetting('cred:apify_token', 'test-token');
const A = await import('../lib/apify.js');

function mockApify(items) {
  const calls = [];
  globalThis.fetch = async (url, opts = {}) => {
    calls.push({ url: String(url), body: opts.body ? JSON.parse(opts.body) : null });
    const json = String(url).includes('/runs?') ? { data: { id: 'r1', status: 'SUCCEEDED', defaultDatasetId: 'd1' } } : String(url).includes('/datasets/') ? items : { data: { id: 'r1', status: 'SUCCEEDED', defaultDatasetId: 'd1' } };
    return { ok: true, status: 200, json: async () => json };
  };
  return calls;
}
const plan = { keywords: ['metro', 'fare', 'hike'], hashtags: ['nammametro'] };

test('Instagram: big accounts named, everyone else anonymised, links only for public figures', async () => {
  A.setApifyConfig({ enabled: { instagram: true }, monthlyCap: 10 });
  const calls = mockApify([
    { id: '1', shortCode: 'AbC', caption: 'Metro fare hike again #nammametro', likesCount: 12000, commentsCount: 300, ownerUsername: 'bigcreator', timestamp: '2026-11-06T10:00:00Z' },
    { id: '2', caption: 'paying more every day for the metro', likesCount: 12, ownerUsername: 'someone', timestamp: '2026-11-06T11:00:00Z' },
  ]);
  const r = await A.instagram(plan, 40);
  const big = r.items.find((x) => x.id === 'ig:1'), small = r.items.find((x) => x.id === 'ig:2');
  assert.equal(big.author, '@bigcreator'); assert.equal(big.public_figure, true); assert.match(big.url, /instagram\.com\/p\/AbC/);
  assert.match(small.author, /^user:[0-9a-f]{10}$/); assert.equal(small.url, null);
  const start = calls.find((c) => c.url.includes('/runs?'));
  assert.match(start.url, /maxTotalChargeUsd=/); assert.equal(start.body.keywordSearch, true);
  assert.ok(A.apifySpend() > 0, 'spend recorded');
});

test('Reddit: posts and comments, usernames always anonymised; monthly cap stops runs', async () => {
  A.setApifyConfig({ enabled: { reddit: true }, monthlyCap: 10 });
  mockApify([{ dataType: 'post', id: 'p1', title: 'Metro fares up 35%', body: 'thoughts?', url: 'https://reddit.com/r/bangalore/p1', username: 'u1', upVotes: 50, numberOfComments: 20, createdAt: '2026-11-06T09:00:00Z', parsedCommunityName: 'bangalore' },
    { dataType: 'community', id: 'x' }]);
  const r = await A.reddit(plan, 40);
  assert.equal(r.items.length, 1); assert.match(r.items[0].author, /^user:/); assert.equal(r.items[0].profile, 'bangalore');
  A.setApifyConfig({ monthlyCap: 0.0001 });
  // The identical request is served from the six-hour cache at no cost; a new one meets the cap.
  const again = await A.reddit(plan, 40); assert.equal(again.items.length, 1);
  await assert.rejects(A.reddit({ ...plan, keywords: ['different', 'query'] }, 40), /monthly Apify cap/);
});

test('run budget: a paid call inside a story shrinks to what is left, and stops when the budget is used', async () => {
  const { withCost, charge } = await import('../lib/ledger.js');
  setSetting('run_budget_usd', 0.10); A.setApifyConfig({ monthlyCap: null });
  const calls = mockApify([{ dataType: 'post', id: 'b1', title: 'Fare hike post', body: 'x', url: 'https://reddit.com/r/x/b1', username: 'u', createdAt: '2026-11-06T09:00:00Z' }]);
  await withCost({ story: 'budget1', stage: 'test' }, async () => {
    charge('model', 'test', { cost: 0.01 });                    // 1 cent already spent on this story
    await A.reddit({ keywords: ['budget', 'test', 'one'] }, 400);  // asks for 400 results
  });
  const started = calls.find((c) => c.url.includes('/runs?'));
  // left = 0.10 - 0.01 - 0.045 model reserve = 0.045; Reddit costs 0.02 a run + 0.0018 a result,
  // priced with a 15% margin: (0.045 - 0.023) / 0.00207 = 10 results.
  assert.equal(+new URL(started.url).searchParams.get('maxItems'), 10);
  assert.ok(+new URL(started.url).searchParams.get('maxTotalChargeUsd') <= 0.045 + 1e-9);
  await withCost({ story: 'budget2', stage: 'test' }, async () => {
    charge('model', 'test', { cost: 0.09 });
    await assert.rejects(A.reddit({ keywords: ['budget', 'test', 'two'] }, 40), /run budget/);
  });
  setSetting('run_budget_usd', null);
});

test('an Apify account at its monthly limit: runs are refused at once with the reason, and a 403 refusal is remembered', async () => {
  const calls = [];
  globalThis.fetch = async (url) => { calls.push(String(url)); return { ok: true, status: 200, json: async () => (String(url).includes('/users/me/limits') ? { data: { limits: { maxMonthlyUsageUsd: 200 }, current: { monthlyUsageUsd: 200.4 }, monthlyUsageCycle: { endAt: '2026-11-20T23:59:59Z' } } } : { data: {} }) }; };
  const ac = await A.apifyAccount({ fresh: true });
  assert.equal(ac.atLimit, true); assert.match(ac.reason, /monthly limit \(\$200\.40 of \$200; it resets 2026-11-20/);
  await assert.rejects(A.runActor('google', { queries: 'x' }, { maxItems: 1 }), /monthly limit/);
  assert.ok(!calls.some((u) => u.includes('/runs?')), 'no run is started');
  // Under the limit, but Apify refuses the run with the 403: the account is marked at its limit for the next calls.
  globalThis.fetch = async (url) => { calls.push(String(url)); if (String(url).includes('/users/me/limits')) return { ok: true, status: 200, json: async () => ({ data: { limits: { maxMonthlyUsageUsd: 300 }, current: { monthlyUsageUsd: 10 } } }) };
    return { ok: false, status: 403, json: async () => ({ error: { message: "You've reached your monthly usage limit of $200.00" } }) }; };
  assert.equal((await A.apifyAccount({ fresh: true })).atLimit, false);
  await assert.rejects(A.runActor('google', { queries: 'y' }, { maxItems: 1 }), /did not start \(403/);
  assert.equal((await A.apifyAccount()).atLimit, true);
  await A.apifyAccount({ fresh: true });   // leave the cache clean for other tests
});
