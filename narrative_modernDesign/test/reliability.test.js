// Run-to-run reliability: a sample read twice from scratch; the two readings compared with each other and the
// stored one. The readers are mocked: the second check run reads every fifth mention differently, both times.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.NARRATIVE_DB = join(tmpdir(), `narrative-rel-${process.pid}.sqlite`);
process.env.OPENROUTER_KEY = 'test';
const { reliabilityCheck } = await import('../lib/scorecard.js');
const { q } = await import('../lib/db.js');

let run = 0;
globalThis.fetch = async (url, opts) => {
  const b = JSON.parse(opts.body); const sys = b.messages[0].content; const lines = b.messages[1].content.split('\n');
  let json;
  if (sys.startsWith('You read')) { run += lines.length; json = { items: lines.map((l, i) => { const k = +l.match(/post (\d+)/)[1]; const flip = run > 80 && k % 5 === 0; return { i, tone: flip ? 0 : 2, stance: 'favourable', emotion: 'joy', narrative: 'none', frame: 'f', mentioned: true }; }) }; }
  else if (sys.startsWith('For each')) json = { about: [...lines.keys()] };
  else json = { items: lines.map((l, i) => ({ i, narrative: 'none' })) };
  return { ok: true, json: async () => ({ choices: [{ message: { content: JSON.stringify(json) } }], usage: {} }) };
};

test('two readings of the same mentions: agreement, kappa and the score swing are reported', async () => {
  q("INSERT INTO scorecards(id,entity,type,context,story_id,status,depth,created,updated,data) VALUES('r1','Jawa','brand','',NULL,'ready','light',0,0,'{}')").run();
  const ins = q('INSERT INTO score_mentions(scorecard_id,id,channel,text,sentiment) VALUES(?,?,?,?,?)');
  for (let i = 0; i < 40; i++) ins.run('r1', 'm' + i, 'comments', `Jawa post ${i} is a lovely bike`, 1);
  const r = await reliabilityCheck('r1', { n: 40 });
  assert.equal(r.n, 40);
  assert.equal(r.tone.agree.value, 0.8);                       // 8 of 40 read neutral the second time
  assert.equal(r.relevance.agree.value, 1); assert.equal(r.narrative.agree.value, 1);
  assert.equal(r.sentiment_part.swing, 10);                     // 100 vs 90
  assert.match(r.statement, /agree on tone for 80%/);
  assert.equal(JSON.parse(q("SELECT data FROM scorecards WHERE id='r1'").get().data).reliability.n, 40);
});
