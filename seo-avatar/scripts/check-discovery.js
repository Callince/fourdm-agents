// Regression checks for keyword-data integrity. No framework, no network: the
// DataForSEO client is stubbed via require.cache before discovery.js loads it.
//
//   node scripts/check-discovery.js
//
// The invariant these defend: fabricated keyword metrics must never reach the caller
// labelled as measured data.
const assert = require('assert');
const path = require('path');

const DFS_PATH = require.resolve('../agents/dataforseo');

// Swap the DataForSEO module for a stub, then load a fresh discovery.js against it.
function withStub(stub) {
  require.cache[DFS_PATH] = { id: DFS_PATH, filename: DFS_PATH, loaded: true, exports: stub };
  delete require.cache[require.resolve('../agents/discovery')];
  return require('../agents/discovery');
}

const PROJECT = {
  id: 1, brand: 'Fourdm', category: 'digital marketing', url: 'https://fourdm.com',
  competitors: JSON.stringify(['socialbeat.in']), country: 'India',
  keyword_target: 'digital marketing services, seo services', objective: 'grow organic traffic'
};
const noop = () => {};

// metricFor()'s tier table (discovery.js). Any volume landing inside one of these bands
// on a live row means the demo generator leaked back in.
const DEMO_BANDS = {
  primary: [4800, 95000], secondary: [900, 22000], related: [400, 12000],
  longtail: [40, 2400], competitor: [1200, 40000], ai: [90, 5200]
};

const tests = [];
const test = (name, fn) => tests.push({ name, fn });

// ---------------------------------------------------------------------------
// 1. Every request rejects (bad password) -> must throw, not fabricate.
test('all requests reject -> run() rejects', async () => {
  const boom = () => Promise.reject(new Error('DataForSEO: HTTP 401 — Authentication failed. (40100)'));
  const d = withStub({
    hasCredentials: () => true, locationCode: () => 2356,
    keywordIdeas: boom, keywordSuggestions: boom, relatedKeywords: boom,
    rankedKeywords: boom, domainIntersection: boom, bulkDifficulty: boom
  });
  await assert.rejects(() => d.run(PROJECT, noop), /all \d+ requests failed|Authentication failed/i);
});

// 2. Every request RESOLVES EMPTY (the task-level-failure shape: top-level 20000,
//    tasks[0].status_code 40210 insufficient funds -> result null -> []). Nothing
//    rejects, so error-collection alone would not catch this. It must still throw.
test('all requests resolve empty -> run() still rejects', async () => {
  const empty = () => Promise.resolve([]);
  const d = withStub({
    hasCredentials: () => true, locationCode: () => 2356,
    keywordIdeas: empty, keywordSuggestions: empty, relatedKeywords: empty,
    rankedKeywords: empty, domainIntersection: empty, bulkDifficulty: () => Promise.resolve({})
  });
  await assert.rejects(() => d.run(PROJECT, noop), /zero keywords/i);
});

// 3. Realistic low-volume India rows -> live data survives intact and unpolluted.
test('live rows -> mode:live, all source:dfs, no demo-band volumes, primary > 0', async () => {
  // Deliberately low: a real India B2B market, far under the old `>= 3000` primary gate.
  const rows = [
    { keyword: 'digital marketing agency', type: 'secondary', search_volume: 880, difficulty: 41, cpc: 1.2, intent: 'commercial', source: 'dfs' },
    { keyword: 'seo company chennai', type: 'secondary', search_volume: 320, difficulty: 33, cpc: 0.9, intent: 'commercial', source: 'dfs' },
    { keyword: 'performance marketing', type: 'secondary', search_volume: 210, difficulty: 28, cpc: 0.7, intent: 'informational', source: 'dfs' },
    { keyword: 'how to choose a digital marketing agency in india', type: 'longtail', search_volume: 70, difficulty: 12, cpc: 0.3, intent: 'informational', source: 'dfs' }
  ];
  const d = withStub({
    hasCredentials: () => true, locationCode: () => 2356,
    keywordIdeas: () => Promise.resolve(rows.map(r => ({ ...r }))),
    keywordSuggestions: () => Promise.resolve([]),
    relatedKeywords: () => Promise.resolve([]),
    // Now queried against the CLIENT's own domain, so target_rank is the client's rank.
    rankedKeywords: () => Promise.resolve([
      { keyword: 'digital marketing agency', type: 'competitor', search_volume: 880, difficulty: 41, cpc: 1.2, intent: 'commercial', target_rank: 7, source: 'dfs' }
    ]),
    domainIntersection: () => Promise.resolve([]),
    bulkDifficulty: () => Promise.resolve({})
  });
  const { rows: out, mode } = await d.run(PROJECT, noop);

  assert.strictEqual(mode, 'live');
  assert.ok(out.length, 'expected rows');

  for (const r of out)
    assert.ok(['dfs', 'dfs-unmeasured'].includes(r.source), `row "${r.keyword}" has source=${r.source}, expected dfs`);

  // The load-bearing assert: no live row may carry a volume from a demo tier band.
  for (const r of out) {
    const band = DEMO_BANDS[r.type];
    if (!band || !r.search_volume) continue;
    assert.ok(!(r.search_volume >= band[0] && r.search_volume <= band[1]),
      `"${r.keyword}" (${r.type}) volume ${r.search_volume} falls inside the demo band ${band} — the top-up is back`);
  }

  assert.ok(out.filter(r => r.type === 'primary').length > 0,
    'primary must be reachable at real India volumes (the old >=3000 gate made it unreachable)');

  // The brand's own target terms must appear in its own keyword universe.
  for (const seed of ['digital marketing services', 'seo services'])
    assert.ok(out.some(r => r.keyword === seed && r.type === 'primary'), `seed "${seed}" missing from output`);

  // dedupe must merge brand_rank in from the last-running source, not drop it.
  const merged = out.find(r => r.keyword === 'digital marketing agency');
  assert.strictEqual(merged.brand_rank, 7, 'brand_rank was lost by dedupe');
  assert.strictEqual(merged.optimization, 'Well optimized', 'optimization not derived from merged brand_rank');
});

// 4. brand_rank must be the CLIENT's position — never a competitor's.
//    This is the regression test for the bug where rankedKeywords() was only ever called
//    on competitors and wrote their SERP position straight into brand_rank, so the
//    Discovery "optimization" column reported a competitor as "Fully optimized".
test('brand_rank is the client\'s rank; competitor rank is kept separate', async () => {
  const calls = [];
  const d = withStub({
    hasCredentials: () => true, locationCode: () => 2356,
    keywordIdeas: () => Promise.resolve([]),
    keywordSuggestions: () => Promise.resolve([]),
    relatedKeywords: () => Promise.resolve([]),
    // The client ranks #4 for its own term.
    rankedKeywords: (domain) => {
      calls.push('ranked:' + domain);
      return Promise.resolve([{ keyword: 'seo services chennai', type: 'competitor', search_volume: 300,
        difficulty: 20, cpc: 1, intent: 'commercial', source: 'dfs', target_rank: 4 }]);
    },
    domainIntersection: (t1, t2, loc, o) => {
      calls.push(`intersect:${t1}|${t2}|both=${o.both}`);
      if (o.both) {
        // DEFEND: client #12, competitor #3
        return Promise.resolve([{ keyword: 'digital marketing agency', type: 'competitor', search_volume: 900,
          difficulty: 40, cpc: 2, intent: 'commercial', source: 'dfs', first_rank: 12, second_rank: 3 }]);
      }
      // ATTACK: competitor #2, client absent
      return Promise.resolve([{ keyword: 'performance marketing agency', type: 'competitor', search_volume: 400,
        difficulty: 35, cpc: 2, intent: 'commercial', source: 'dfs', first_rank: 2, second_rank: null }]);
    },
    bulkDifficulty: () => Promise.resolve({})
  });
  const { rows } = await d.run(PROJECT, noop);

  // The client's own domain must actually be asked about.
  assert.ok(calls.some(c => c.startsWith('ranked:') && c.includes('fourdm.com')),
    'the client domain was never queried — brand_rank cannot be real. calls: ' + calls.join(', '));

  const own = rows.find(r => r.keyword === 'seo services chennai');
  assert.strictEqual(own.brand_rank, 4, 'client rank not carried to brand_rank');
  assert.strictEqual(own.optimization, 'Well optimized', 'optimization must follow the CLIENT rank');

  const defend = rows.find(r => r.keyword === 'digital marketing agency');
  assert.strictEqual(defend.brand_rank, 12, 'defend: first_domain rank is the client');
  assert.strictEqual(defend.competitor_rank, 3, 'defend: second_domain rank is the competitor');
  assert.strictEqual(defend.battleground, 'defend');

  const attack = rows.find(r => r.keyword === 'performance marketing agency');
  assert.strictEqual(attack.brand_rank, null, 'attack: the client does not rank, brand_rank must be null');
  assert.strictEqual(attack.competitor_rank, 2, 'attack: the competitor rank must be preserved');
  assert.strictEqual(attack.battleground, 'attack');
  assert.strictEqual(attack.optimization, 'Not optimized',
    'a keyword the client does not rank for must never read as optimized');
});

// 5. Competitor queries must be relevance-gated at the API.
test('competitor queries carry a relevance filter built from the seeds', async () => {
  const seen = [];
  const d = withStub({
    hasCredentials: () => true, locationCode: () => 2356,
    keywordIdeas: () => Promise.resolve([{ keyword: 'seo services', type: 'secondary', search_volume: 100, difficulty: 1, cpc: 0, intent: 'commercial', source: 'dfs' }]),
    keywordSuggestions: () => Promise.resolve([]),
    relatedKeywords: () => Promise.resolve([]),
    rankedKeywords: () => Promise.resolve([]),
    domainIntersection: (t1, t2, loc, o) => { seen.push(o.tokens); return Promise.resolve([]); },
    bulkDifficulty: () => Promise.resolve({})
  });
  await d.run(PROJECT, noop);
  assert.ok(seen.length, 'no intersection calls made');
  for (const tokens of seen) {
    assert.ok(Array.isArray(tokens) && tokens.length, 'competitor query sent no relevance tokens');
    assert.ok(tokens.includes('marketing') || tokens.includes('digital'),
      'tokens should come from the seeds/category, got: ' + JSON.stringify(tokens));
    // Generic words match everything and would gate nothing.
    assert.ok(!tokens.includes('services'), '"services" is a stop word and must not gate relevance');
  }
});

// 6. A competitor's brand term must never lead the strategy.
test('navigational keywords are kept out of primary unless they are our own brand', async () => {
  const d = withStub({
    hasCredentials: () => true, locationCode: () => 2356,
    keywordIdeas: () => Promise.resolve([
      // The real offender: 450k/mo, 3 words, navigational — a US B2B brand. Under a pure
      // volume ranking this took the #1 primary slot for an Indian agency.
      { keyword: 'marketing leadership council', type: 'secondary', search_volume: 450000, difficulty: 5, cpc: 0, intent: 'navigational', source: 'dfs' },
      { keyword: 'digital marketing agency', type: 'secondary', search_volume: 49500, difficulty: 87, cpc: 2, intent: 'commercial', source: 'dfs' },
      // Our own brand IS navigational and must still be allowed through.
      { keyword: 'fourdm seo', type: 'secondary', search_volume: 90, difficulty: 3, cpc: 0, intent: 'navigational', source: 'dfs' }
    ]),
    keywordSuggestions: () => Promise.resolve([]),
    relatedKeywords: () => Promise.resolve([]),
    rankedKeywords: () => Promise.resolve([]),
    domainIntersection: () => Promise.resolve([]),
    bulkDifficulty: () => Promise.resolve({})
  });
  const { rows } = await d.run(PROJECT, noop);

  const council = rows.find(r => r.keyword === 'marketing leadership council');
  assert.ok(council, 'it should stay in the universe — it is a real keyword');
  assert.notStrictEqual(council.type, 'primary',
    "a competitor's navigational brand term must not be promoted to primary on volume alone");

  assert.strictEqual(rows.find(r => r.keyword === 'digital marketing agency').type, 'primary',
    'the genuine commercial head term should take the primary slot');
  assert.strictEqual(rows.find(r => r.keyword === 'fourdm seo').type, 'primary',
    "our own brand's navigational term must still be eligible for primary");
});

// 7. No credentials -> demo mode is still allowed, but must be labelled honestly.
test('no credentials -> mode:demo and every row tagged source:demo', async () => {
  const d = withStub({ hasCredentials: () => false, locationCode: () => 2356 });
  const { rows, mode } = await d.run(PROJECT, noop);
  assert.strictEqual(mode, 'demo');
  assert.ok(rows.length, 'demo engine produced nothing');
  for (const r of rows)
    assert.strictEqual(r.source, 'demo', `demo row "${r.keyword}" tagged ${r.source}`);
});

(async () => {
  let failed = 0;
  for (const t of tests) {
    try { await t.fn(); console.log(`  ok   ${t.name}`); }
    catch (e) { failed++; console.error(`  FAIL ${t.name}\n       ${e.message}`); }
  }
  console.log(failed ? `\n${failed}/${tests.length} failed` : `\n${tests.length}/${tests.length} passed`);
  process.exit(failed ? 1 : 0);
})();
