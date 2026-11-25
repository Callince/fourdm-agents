// Connected accounts (lib/connect.js, lib/owned.js): sign-in, collection and how items become
// scorecard mentions, against mocked platform APIs (nothing leaves the machine, nothing is billed).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { generateKeyPairSync, verify } from 'node:crypto';

process.env.NARRATIVE_DB = join(tmpdir(), `narrative-owned-${process.pid}.sqlite`);
const { q, setSetting } = await import('../lib/db.js');
const C = await import('../lib/connect.js');
const O = await import('../lib/owned.js');

const realFetch = globalThis.fetch;
function mock(routes) {
  const calls = [];
  globalThis.fetch = async (url) => {
    const u = String(url); calls.push(u);
    const hit = routes.find(([m]) => (typeof m === 'string' ? u.includes(m) : m.test(u)));
    if (!hit) return new Response(JSON.stringify({ error: { message: 'unmocked ' + u } }), { status: 404 });
    const body = typeof hit[1] === 'function' ? hit[1](u) : hit[1];
    return new Response(JSON.stringify(body), { status: hit[2] || 200, headers: { 'Content-Type': 'application/json' } });
  };
  return calls;
}
const restore = () => { globalThis.fetch = realFetch; };
const iso = (daysAgo) => new Date(Date.now() - daysAgo * 86400e3).toISOString();

test('Meta sign-in keeps the grant and opens each Page and its Instagram account', async () => {
  setSetting('cred:meta_app_id', '123'); setSetting('cred:meta_app_secret', 'shh');
  const url = new URL(C.startUrl('meta', 5040, { messages: true }));
  assert.equal(url.hostname, 'www.facebook.com');
  assert.match(url.searchParams.get('scope'), /pages_messaging/);
  assert.equal(url.searchParams.get('redirect_uri'), 'http://localhost:5040/oauth/meta/callback');
  const state = url.searchParams.get('state'); assert.ok(C.isConnectState(state));
  mock([
    ['grant_type=fb_exchange_token', { access_token: 'LONG', expires_in: 5184000 }],
    ['/oauth/access_token', { access_token: 'SHORT' }],
    ['/me/accounts', { data: [{ id: 'P1', name: 'Casagrand', access_token: 'PAGE', instagram_business_account: { id: 'IG1', username: 'casagrand' } }] }],
    ['/me?', { id: 'U1', name: 'Asha' }],
  ]);
  try {
    const r = await C.finishSignIn(new URLSearchParams({ state, code: 'abc' }));
    assert.equal(r.added.length, 2);
    const rows = q('SELECT kind, name, brand, token, options FROM connections ORDER BY kind').all();
    assert.deepEqual(rows.map((x) => x.kind), ['facebook', 'instagram']);
    assert.equal(rows[1].brand, 'Casagrand', 'the Instagram account takes its Page’s name as its brand');
    assert.ok(rows.every((x) => x.token === 'PAGE'));
    assert.equal(JSON.parse(rows[0].options).messages, true);
    assert.ok(!C.isConnectState(state), 'a state is used once');
  } finally { restore(); }
});

test('a Facebook Page yields posts, comments, tags, recommendations and customers’ messages, with names hashed', async () => {
  const fb = q("SELECT id FROM connections WHERE kind='facebook'").get().id;
  mock([
    ['/P1/posts', { data: [{ id: 'P1_1', message: 'New Casagrand launch in Chennai', created_time: iso(2), permalink_url: 'https://fb.com/1', reactions: { summary: { total_count: 40 } }, comments: { summary: { total_count: 2 }, data: [
      { id: 'c1', message: 'Possession is late again', created_time: iso(1), like_count: 3, from: { id: 'person9', name: 'Ravi Kumar' } },
      { id: 'c2', message: 'Thanks for asking, we will call you', created_time: iso(1), from: { id: 'P1' } }] } }] }],
    ['/P1/tagged', { data: [{ id: 't1', message: 'Visited the Casagrand site today', created_time: iso(3), from: { id: 'person2' } }] }],
    ['/P1/ratings', { data: [{ created_time: iso(4), recommendation_type: 'negative', review_text: 'Builder never answers calls', open_graph_story: { id: 'r1' } }] }],
    ['/P1/conversations', { data: [{ id: 'cv1', updated_time: iso(1), messages: { data: [{ id: 'm1', message: 'When will my flat be handed over?', created_time: iso(1), from: { id: 'person9' } }, { id: 'm2', message: 'Next month', created_time: iso(1), from: { id: 'P1' } }] } }] }],
  ]);
  try {
    const r = await O.syncConnection(fb);
    assert.equal(r.added, 5, 'the Page’s own reply and its own message are not counted as voices');
    const items = q('SELECT kind, author, text, rating FROM owned_items WHERE connection_id=? ORDER BY kind').all(fb);
    assert.deepEqual(items.map((x) => x.kind).sort(), ['comment', 'dm', 'mention', 'post', 'review']);
    assert.ok(!items.some((x) => /Ravi/.test(x.author || '')), 'no names are stored');
    assert.equal(items.find((x) => x.kind === 'review').rating, 1);
  } finally { restore(); }
});

test('collected items become scorecard mentions by what they are', () => {
  const fb = q("SELECT id FROM connections WHERE kind='facebook'").get().id;
  const W = { from: Date.now() - 10 * 86400e3, to: Date.now() };
  const M = O.ownedMentions([fb], W);
  const by = Object.fromEntries(M.map((m) => [m.id.split(':')[1], m]));
  assert.equal(by.fb.channel, 'owned social'); assert.equal(by.fb.media, 'owned');
  assert.equal(by.fbc.channel, 'comments'); assert.match(by.fbc.under, /launch/);
  assert.equal(by.fbr.channel, 'reviews'); assert.equal(by.fbr.sentiment, -1);
  assert.equal(by.fbm.channel, 'messages'); assert.equal(by.fbm.extra.private, true);
  assert.equal(by.fbt.channel, 'social');
});

test('a scorecard reads the accounts labelled with its subject’s name, or the ones picked for it', () => {
  const ids = O.connectionsFor({ data: {} }, ['Casagrand', 'Casagrand Builder']);
  assert.equal(ids.length, 2);
  assert.deepEqual(O.connectionsFor({ data: {} }, ['Prestige']), []);
  assert.deepEqual(O.connectionsFor({ data: { connections: ['x1'] } }, ['Casagrand']), ['x1']);
});

test('Business Profile reviews keep their stars and the location’s town', async () => {
  q("INSERT INTO grants(id,provider,label,token,expires,scopes,status,created) VALUES('gG','google','a@b.c','TOK',?,'https://www.googleapis.com/auth/business.manage','active',0)").run(Date.now() + 3600e3);
  const id = C.saveConnection({ provider: 'google', kind: 'gbp', grant: 'gG', account: 'accounts/1/locations/9', name: 'Casagrand, Chennai', options: { place: 'Chennai' } });
  mock([['/reviews', { reviews: [{ reviewId: 'g1', reviewer: { displayName: 'Meena' }, starRating: 'FIVE', comment: 'Lovely sales team', createTime: iso(1), updateTime: iso(1) }, { reviewId: 'g2', starRating: 'TWO', comment: 'Slow', createTime: iso(2), reviewReply: { comment: 'Sorry' } }] }]]);
  try {
    await O.syncConnection(id);
    const r = q("SELECT rating, place, author, extra FROM owned_items WHERE connection_id=? ORDER BY rating").all(id);
    assert.deepEqual(r.map((x) => x.rating), [2, 5]); assert.equal(r[0].place, 'Chennai'); assert.ok(r[1].author.startsWith('user:'));
    assert.equal(JSON.parse(r[0].extra).replied, true);
    const rt = O.ratingsFor([id], { from: 0, to: Date.now() + 1000 });
    assert.equal(rt[0].platform, 'Google reviews'); assert.equal(rt[0].avg, 3.5);
  } finally { restore(); }
});

test('the App Store Connect token is an ES256 JWT that verifies against the key, even pasted on one line', () => {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const pem = privateKey.export({ type: 'pkcs8', format: 'pem' });
  setSetting('cred:asc_issuer_id', 'iss-1'); setSetting('cred:asc_key_id', 'KEY1'); setSetting('cred:asc_private_key', pem.replace(/\n/g, ' '));
  const [h, b, s] = C.ascToken().split('.');
  assert.deepEqual(JSON.parse(Buffer.from(h, 'base64url')), { alg: 'ES256', kid: 'KEY1', typ: 'JWT' });
  const body = JSON.parse(Buffer.from(b, 'base64url')); assert.equal(body.aud, 'appstoreconnect-v1'); assert.ok(body.exp - body.iat <= 1200);
  assert.ok(verify('sha256', Buffer.from(h + '.' + b), { key: publicKey, dsaEncoding: 'ieee-p1363' }, Buffer.from(s, 'base64url')));
});

test('marketplace reviews are read whatever the collector calls its fields', () => {
  const a = O.reviewFromItem('amazon', { reviewId: 'R1', title: 'Good mixer', text: 'Works well', rating: '4.0 out of 5 stars', date: 'Reviewed in India on 1 November 2026', userName: 'Anil', verified: true });
  assert.equal(a.rating, 4); assert.equal(new Date(a.posted).getUTCMonth(), 10); assert.equal(a.extra.verified, true); assert.ok(!a.author.includes('Anil'));
  assert.equal(O.reviewFromItem('nykaa', { name: 'Kajal', price: 299, mrp: 350, rating: 4.3 }), null, 'a product row is not a review');
  const n = O.reviewFromItem('nykaa', { reviewId: 'n1', reviewText: 'Smudges by noon', rating: 2, createdAt: '2026-11-02T10:00:00Z', price: 299 });
  assert.equal(n.rating, 2);
  assert.equal(O.parseWhen('3 days ago') < Date.now(), true);
  assert.equal(C.asinOf('https://www.amazon.in/Some-Thing/dp/B0ABCDEF12?ref=x'), 'B0ABCDEF12');
});

test('listings are checked before anything is bought', async () => {
  await assert.rejects(C.addManual({ kind: 'flipkart', value: 'https://example.com/x' }), /Not a Flipkart product/);
  const id = await C.addManual({ kind: 'amazon', value: 'B0ABCDEF12\nhttps://www.amazon.in/dp/B0ZZZZZZZ9', brand: 'Casagrand', options: { max: 50 } });
  const c = q('SELECT options FROM connections WHERE id=?').get(id); const o = JSON.parse(c.options);
  assert.equal(o.products.length, 2); assert.equal(o.auto, false, 'paid collection is never automatic unless asked');
});
