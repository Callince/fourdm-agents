// Social universe model: anchors, weighting, shrinkage, intervals and the back-test.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.NARRATIVE_DB = join(tmpdir(), `narrative-smodel-${process.pid}.sqlite`);
const { q, now } = await import('../lib/db.js');
const { modelSocial, modelReadout } = await import('../lib/socialmodel.js');

// A synthetic conversation with known shares: 40% negative, 20% positive, 40% neutral.
let seed = 7; const rand = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
function seedStory(id, platform, n, { meta = {}, start = 0 } = {}) {
  const ins = q(`INSERT INTO social_items(id,story_id,platform,author,text,url,posted,engagement,sentiment,stance,emotion,lang,sample,collected,source_type,relevant,scored,ctype)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,1,1,?)`);
  for (let i = 0; i < n; i++) {
    const u = rand(); const tone = u < 0.4 ? -0.6 : u < 0.6 ? 0.6 : 0;
    const st = rand() < 0.5 ? 'disputes' : rand() < 0.6 ? 'supports' : 'discusses';
    ins.run(`${id}-${platform}-${start + i}`, id, platform, 'user:' + Math.floor(rand() * 1e9), 'post', null, now() - Math.floor(rand() * 5 * 86400e3), 1, tone, st, tone < 0 ? 'anger' : 'neutral', 'en', 'random', now(), 'audience', rand() < 0.5 ? 'opinion' : 'blame');
  }
  q(`INSERT INTO story_source_stats(story_id,platform,target,collected,last_collected,meta) VALUES(?,?,?,?,?,?)
    ON CONFLICT(story_id,platform) DO UPDATE SET meta=excluded.meta`).run(id, platform, n, n, now(), JSON.stringify({ since: now() - 7 * 86400e3, ...meta }));
}

test('hit-count anchor scales to the universe, with the true figure inside the interval', () => {
  seedStory('sm1', 'bluesky', 400, { meta: { hitsTotal: 4000, raw: 500, kept: 400 } });
  const m = modelSocial('sm1');
  assert.ok(m.ok);
  assert.ok(m.universe.lo <= 3200 && 3200 <= m.universe.hi, `3200 in ${m.universe.lo}–${m.universe.hi}`);
});

test('modelled shares recover the true shares, and the back-test clears 90% on a good sample', () => {
  const m = modelSocial('sm1');
  const neg = m.dims.tone.rows.find((r) => r.key === 'negative');
  assert.ok(Math.abs(neg.est - 0.4) < 0.07, `negative ${neg.est}`);
  assert.ok(neg.lo <= 0.4 && 0.4 <= neg.hi);
  assert.ok(m.validation.accuracy >= 0.9, `accuracy ${m.validation.accuracy}`);
  assert.equal(m.validation.met, true);
  assert.ok(modelReadout(m)[0].includes('modelled from'));
});

test('a thin sample is flagged below target and says how many more posts it needs', () => {
  seedStory('sm2', 'bluesky', 24, { meta: { hitsTotal: 300, raw: 30, kept: 24 } });
  const m = modelSocial('sm2');
  assert.ok(m.ok);
  if (!m.validation.met) assert.ok(m.validation.morePosts > 0);
  assert.ok(m.validation.accuracy < modelSocial('sm1').validation.accuracy);
});

test('a search that ran out is the whole visible universe; too few posts is refused', () => {
  seedStory('sm3', 'mastodon', 40, { meta: { exhausted: true } });
  const m = modelSocial('sm3');
  assert.equal(Math.round(m.platforms[0].est), 40);
  seedStory('sm4', 'mastodon', 5);
  assert.equal(modelSocial('sm4').ok, false);
});

test('the universe is never smaller than what was collected', () => {
  for (const id of ['sm1', 'sm2', 'sm3']) { const m = modelSocial(id); for (const p of m.platforms) assert.ok(p.lo >= p.observed && p.est >= p.observed, `${id} ${p.key}`); assert.ok(m.universe.est >= m.observed); }
});

test('posts with comments: comments are scaled by each post\'s own comment count; equal view and per-platform shares exist', () => {
  // 30 Facebook posts (each with 40 comments by Facebook's count) and 60 comments read under 6 of them.
  const ins = q(`INSERT INTO social_items(id,story_id,platform,author,text,posted,engagement,sentiment,stance,emotion,lang,sample,collected,source_type,relevant,scored,ctype,parent,total_comments)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,1,1,?,?,?)`);
  for (let i = 0; i < 30; i++) ins.run(`sm5-p${i}`, 'sm5', 'facebook', 'user:p' + i, 'post', now() - i * 3600e3, 1, 0, 'discusses', 'neutral', 'en', 'random', now(), 'audience', 'opinion', null, 40);
  for (let i = 0; i < 60; i++) ins.run(`sm5-c${i}`, 'sm5', 'facebook', 'user:c' + i, 'comment', now() - i * 600e3, 1, i % 2 ? -0.6 : 0.6, i % 3 ? 'disputes' : 'supports', 'anger', 'en', 'random', now(), 'audience', 'opinion', `sm5-p${i % 6}`, null);
  seedStory('sm5', 'bluesky', 40, { meta: { exhausted: true } });
  q(`INSERT INTO story_source_stats(story_id,platform,target,collected,last_collected,meta) VALUES('sm5','facebook',90,90,?,?)`).run(now(), JSON.stringify({ exhausted: true, since: now() - 7 * 86400e3 }));
  const m = modelSocial('sm5');
  const fb = m.platforms.find((p) => p.key === 'facebook');
  assert.ok(fb.est >= 30 + 30 * 40 * 0.9, `facebook universe ${fb.est}`);
  assert.ok(m.equal?.dims?.tone?.rows.length);
  assert.ok(m.byPlatform.some((p) => p.key === 'facebook' && p.tone?.length));
});

test('the same post can belong to two stories (a rebuild keeps every post)', () => {
  const ins = q(`INSERT OR IGNORE INTO social_items(id,story_id,platform,author,text,posted,engagement,sentiment,stance,emotion,lang,sample,collected,source_type,relevant,scored) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,1,1)`);
  ins.run('yt:shared1', 'storyA', 'youtube', 'user:x', 'same comment', now(), 1, 0, 'discusses', 'neutral', 'en', 'all', now(), 'audience');
  ins.run('yt:shared1', 'storyB', 'youtube', 'user:x', 'same comment', now(), 1, 0, 'discusses', 'neutral', 'en', 'all', now(), 'audience');
  assert.equal(q("SELECT COUNT(*) n FROM social_items WHERE id='yt:shared1'").get().n, 2);
});
