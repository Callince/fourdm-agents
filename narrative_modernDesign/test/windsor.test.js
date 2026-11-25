// Windsor.ai (lib/windsor.js): account discovery, scoping, collection into owned_items and first-party
// numbers for a scorecard, against a mocked Windsor API (nothing leaves the machine).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.NARRATIVE_DB = join(tmpdir(), `narrative-windsor-${process.pid}.sqlite`);
const { q, setSetting } = await import('../lib/db.js');
const W = await import('../lib/windsor.js');
const C = await import('../lib/connect.js');
const O = await import('../lib/owned.js');

const realFetch = globalThis.fetch;
function mock(fn) {
  const calls = [];
  globalThis.fetch = async (url) => { const u = new URL(String(url)); calls.push(u); const body = fn(u); return new Response(JSON.stringify(body), { status: body?.code === 'unauthorized' ? 401 : 200, headers: { 'Content-Type': 'application/json' } }); };
  return calls;
}
const restore = () => { globalThis.fetch = realFetch; };
const iso = (d) => new Date(Date.now() - d * 86400e3).toISOString().replace(/\.\d+Z$/, '+0000');

test('without a key nothing is called, and the message says where the key goes', async () => {
  const calls = mock(() => []);
  try { await assert.rejects(W.windsorGet('searchconsole', ['date']), /Windsor.ai API key in Settings/); assert.equal(calls.length, 0); } finally { restore(); }
});

test('discovery lists accounts per connector and reports an unconnected one with its link, not as empty', async () => {
  setSetting('cred:windsor_api_key', 'k1');
  const calls = mock((u) => {
    const c = u.pathname.slice(1);
    if (c === 'google_my_business') return { error: 'No accounts', code: 'no_accounts_configured', details: { connect_url: 'https://onboard.windsor.ai/x' } };
    if (c === 'instagram') return [{ account_id: '178', account_name: 'sgr777food', name: 'SGR 777 Foods' }, { account_id: '178', account_name: 'sgr777food', name: 'SGR 777 Foods' }];
    if (c === 'searchconsole') return [{ account_id: 'https://komaki.in/', account_name: '' }];
    // Without a page metric Windsor returns no Facebook rows at all.
    if (c === 'facebook_organic') return u.searchParams.get('fields').includes('page_follows') ? [{ account_id: '100', account_name: 'Komaki Electric Scooter', page_follows: 52136 }] : [];
    return [];
  });
  try {
    const d = (await W.discoverWindsor({ force: true }))[0].connectors;
    const ig = d.find((x) => x.connector === 'instagram'); assert.equal(ig.accounts.length, 1); assert.equal(ig.accounts[0].name, 'SGR 777 Foods (sgr777food)');
    assert.equal(d.find((x) => x.connector === 'facebook_organic').accounts[0].name, 'Komaki Electric Scooter');
    const g = d.find((x) => x.connector === 'google_my_business'); assert.equal(g.connected, false); assert.match(g.connectUrl, /onboard/);
    assert.equal(d.find((x) => x.connector === 'searchconsole').accounts[0].name, 'https://komaki.in/');
    assert.ok(calls.every((u) => !u.pathname.includes('/all')), 'one connector at a time, never /all');
    assert.equal(W.brandGuess('SGR 777 Foods (sgr777food)'), 'SGR 777 Foods'); assert.equal(W.brandGuess('https://komaki.in/'), 'komaki'); assert.equal(W.brandGuess('Komaki Dealership - 2'), 'Komaki Dealership'); assert.equal(W.brandGuess('shop.komaki.in'), 'komaki');
  } finally { restore(); }
});

test('a wrong field name is corrected once from Windsor’s own suggestion', async () => {
  let n = 0;
  const calls = mock((u) => (n++ === 0 ? { error: 'Unknown field. Did you mean: sesions -> sessions', code: 'unknown_field' } : [{ date: '2026-11-01', sessions: 5 }]));
  try { const r = await W.windsorGet('googleanalytics4', ['date', 'sesions'], { accounts: ['1'] }); assert.equal(r[0].sessions, 5); assert.equal(calls[1].searchParams.get('fields'), 'date,sessions'); } finally { restore(); }
});

test('Instagram through Windsor: posts and comments land, the account’s own replies do not, names are hashed, and only that account is read', async () => {
  const [id] = C.importWindsor([{ connector: 'instagram', id: '178', name: 'SGR 777 Foods (sgr777food)', brand: 'SGR 777' }]);
  const calls = mock(() => [
    { account_name: 'sgr777food', media_id: 'm1', media_caption: 'Golu at House 1 #777Pandigai', timestamp: iso(2), media_permalink: 'https://instagram.com/p/1', media_like_count: 40, media_comments_count: 2, comment_id: 'c1', comment_text: 'Super, love 777 pickles', comment_timestamp: iso(1), comment_username: 'meena_k', comment_like_count: 3 },
    { account_name: 'sgr777food', media_id: 'm1', media_caption: 'Golu at House 1 #777Pandigai', timestamp: iso(2), media_permalink: 'https://instagram.com/p/1', comment_id: 'c2', comment_text: 'Thank you Meena!', comment_timestamp: iso(1), comment_username: 'sgr777food' },
  ]);
  try {
    const r = await O.syncConnection(id);
    assert.equal(r.added, 2);
    assert.equal(calls[0].searchParams.get('select_accounts'), '178');
    const items = q('SELECT kind, author, text FROM owned_items WHERE connection_id=? ORDER BY kind').all(id);
    assert.deepEqual(items.map((x) => x.kind), ['comment', 'post']); assert.ok(items[0].author.startsWith('user:') && !items[0].author.includes('meena'));
    const c = q('SELECT provider, brand FROM connections WHERE id=?').get(id); assert.equal(c.provider, 'windsor'); assert.equal(c.brand, 'SGR 777');
  } finally { restore(); }
});

test('Facebook through Windsor leaves out reply threads (where the Page answers) and Business Profile reviews keep their stars', async () => {
  const [fb, gb] = C.importWindsor([{ connector: 'facebook_organic', id: '333', name: 'SGR 777', brand: 'SGR 777' }, { connector: 'google_my_business', id: 'loc9', name: 'SGR 777 Chennai', brand: 'SGR 777' }]);
  W.forgetDiscovery();
  mock((u) => {
    const f = u.searchParams.get('fields');
    if (f.startsWith('account_id')) return { '/facebook_organic': [{ account_id: '333', account_name: 'SGR 777' }], '/google_my_business': [{ account_id: 'loc9', account_name: 'SGR 777 Chennai' }] }[u.pathname] || [];
    if (u.pathname === '/facebook_organic') return f.includes('comment_id')
      ? [{ post_id: 'p1', comment_id: 'k1', comment_text: 'Where can I buy this in Madurai?', comment_timestamp: iso(1) }, { post_id: 'p1', comment_id: 'k2', comment_parent_id: 'k1', comment_text: 'Available at all stores', comment_timestamp: iso(1) }]
      : [{ post_id: 'p1', post_message: 'New masala range', post_created_time: iso(2), permalink_url: 'https://fb.com/p1', post_reactions_like_total: 10, post_comments_total: 2 }];
    return [{ review_id: 'r1', review_comment: 'Fresh and tasty', review_star_rating: 'FIVE', review_create_time: iso(3), review_reviewer: 'Anil', location_title: 'SGR 777 Chennai', location_address_locality: 'Chennai' },
      { review_id: 'r2', review_comment: 'Late delivery', review_star_rating: 'TWO', review_create_time: iso(2), review_reviewer: 'Ravi', review_reply_comment: 'Sorry' }];
  });
  try {
    await O.syncConnection(fb); await O.syncConnection(gb);
    assert.deepEqual(q('SELECT id FROM owned_items WHERE connection_id=? ORDER BY id').all(fb).map((x) => x.id), ['wfb:p1', 'wfbc:k1']);
    const rv = q('SELECT rating, place, extra FROM owned_items WHERE connection_id=? ORDER BY rating').all(gb);
    assert.deepEqual(rv.map((x) => x.rating), [2, 5]); assert.equal(rv[1].place, 'Chennai'); assert.equal(JSON.parse(rv[0].extra).replied, true);
    const M = O.ownedMentions([fb, gb], { from: 0, to: Date.now() + 1000 });
    assert.equal(M.find((m) => m.id === 'own:wfbc:k1').under, 'New masala range');
  } finally { restore(); }
});

test('a scorecard picks accounts whose brand contains its name as whole words, and skips Search Console when syncing', async () => {
  const ids = C.importWindsor([{ connector: 'searchconsole', id: 'https://komaki.in/', name: 'https://komaki.in/', brand: 'komaki' }, { connector: 'googleanalytics4', id: '476881259', name: 'Komaki Dealership', brand: 'Komaki Dealership' }, { connector: 'googleanalytics4', id: '1', name: 'Komakix', brand: 'Komakix' }]);
  const got = O.connectionsFor({ data: {} }, ['Komaki']);
  assert.ok(got.includes(ids[0]) && got.includes(ids[1]) && !got.includes(ids[2]));
  assert.ok(O.labelMatches('SGR 777 Foods', ['SGR 777']) && !O.labelMatches('SGR 7770', ['SGR 777']));
  const calls = mock(() => []); const stages = [];
  try { await O.syncForScorecard([ids[0], ids[1]], { from: 0 }, (k, s) => stages.push(s)); assert.equal(calls.length, 0); assert.equal(stages.at(-1).state, 'skipped'); } finally { restore(); }
});

test('first-party numbers: brand searches filtered server-side and again here, sessions a day, referrals', async () => {
  W.forgetDiscovery();
  const calls = mock((u) => {
    const f = u.searchParams.get('fields');
    if (f.startsWith('account_id')) return { '/searchconsole': [{ account_id: 'https://komaki.in/' }], '/googleanalytics4': [{ account_id: '476881259', account_name: 'Komaki Dealership' }] }[u.pathname] || [];
    if (u.pathname === '/searchconsole') return f.includes('query')
      ? [{ date: '2026-11-01', query: 'komaki electric scooter', clicks: 100, impressions: 300 }, { date: '2026-11-02', query: 'Komaki XR7 price', clicks: 20, impressions: 90 }, { date: '2026-11-02', query: 'ola scooter', clicks: 9, impressions: 50 }]
      : [{ date: '2026-11-01', clicks: 400, impressions: 2000 }, { date: '2026-11-02', clicks: 200, impressions: 1000 }];
    if (f === 'date,sessions') return [{ date: '2026-11-01', sessions: 900 }, { date: '2026-11-02', sessions: 700 }];
    return [{ source: 'autocarindia.com', medium: 'referral', sessions: 120 }, { source: 'google', medium: 'organic', sessions: 1000 }, { source: 'www.zigwheels.com', medium: 'referral', sessions: 40 }];
  });
  try {
    const fp = await W.firstParty({ gsc: ['https://komaki.in/'], ga4: ['476881259'] }, { from: Date.parse('2026-11-01T00:00:00+05:30'), to: Date.parse('2026-11-02T23:59:59+05:30') }, ['Komaki']);
    const gq = calls.find((u) => u.pathname === '/searchconsole' && u.searchParams.get('fields').includes('query'));
    assert.deepEqual(JSON.parse(gq.searchParams.get('filter')), [['query', 'contains', 'komaki']]);
    assert.ok(calls.filter((u) => !u.searchParams.get('fields').startsWith('account_id')).every((u) => u.searchParams.get('select_accounts')), 'data is never read unscoped');
    assert.equal(fp.search.impressions, 390); assert.equal(fp.search.clicks, 120); assert.equal(fp.search.brandShareOfClicks, 0.2);
    assert.equal(fp.search.queries[0].query, 'komaki electric scooter');
    assert.equal(fp.traffic.sessions, 1600); assert.deepEqual(fp.traffic.referrals.map((r) => r.source), ['autocarindia.com', 'zigwheels.com']);
    assert.deepEqual(W.firstPartySeries(fp), [{ date: '2026-11-01', brand_searches: 300, sessions: 900 }, { date: '2026-11-02', brand_searches: 90, sessions: 700 }]);
  } finally { restore(); }
});

test('several Windsor keys: each client account is read through the key that holds it, and followed if it moves', async () => {
  const k2 = W.addWorkspace('Komaki’s own', 'k2');
  assert.deepEqual(W.workspaces().map((w) => [w.id, w.label]), [['main', 'Main Windsor account'], [k2, 'Komaki’s own']]);
  assert.throws(() => W.addWorkspace('dup', 'k2'), /already added/);
  // k1 holds SGR's GA4; k2 holds Komaki's. A Komaki property imported under k1 has moved to k2.
  const held = { k1: [{ account_id: '368', account_name: 'SGR 777 - GA4' }], k2: [{ account_id: '476', account_name: 'Komaki Dealership' }] };
  const calls = mock((u) => { const key = u.searchParams.get('api_key');
    if (u.searchParams.get('fields').startsWith('account_id')) return u.pathname === '/googleanalytics4' ? held[key] : [];
    return [{ date: '2026-11-01', sessions: key === 'k2' ? 700 : 900 }]; });
  try {
    W.forgetDiscovery();
    assert.equal(await W.resolveWs('googleanalytics4', '476', 'main'), k2);
    assert.equal(await W.resolveWs('googleanalytics4', '368', k2), 'main');
    await assert.rejects(W.resolveWs('googleanalytics4', '999', 'main'), /None of the Windsor accounts/);
    const fp = await W.firstParty({ ga4: [{ account: '476', ws: 'main' }, { account: '368', ws: 'main' }] }, { from: Date.parse('2026-11-01T00:00:00+05:30'), to: Date.parse('2026-11-01T23:59:59+05:30') }, ['Komaki']);
    assert.equal(fp.traffic.sessions, 1600, 'each key asked for its own accounts, then summed');
    const data = calls.filter((u) => u.searchParams.get('fields') === 'date,sessions');
    assert.deepEqual(data.map((u) => [u.searchParams.get('api_key'), u.searchParams.get('select_accounts')]).sort(), [['k1', '368'], ['k2', '476']]);
    // A collected account imported under the old key is moved to the key that holds it, and stays moved.
    const [id] = C.importWindsor([{ ws: 'main', connector: 'googleanalytics4', id: '476', name: 'Komaki Dealership', brand: 'Komaki' }]);
    const c = { ...q('SELECT * FROM connections WHERE id=?').get(id) }; c.options = JSON.parse(c.options);
    await W.windsorCollect({ ...c, kind: 'ga4' }, Date.now() - 86400e3);
    assert.equal(JSON.parse(q('SELECT options FROM connections WHERE id=?').get(id).options).ws, k2);
    W.removeWorkspace(k2); assert.equal(W.workspaces().length, 1);
  } finally { restore(); }
});
