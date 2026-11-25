// Consensus reading: each mention read twice in different batches; a third reading settles disagreements by
// majority, and three different tones count as neutral. Readers are mocked.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.NARRATIVE_DB = join(tmpdir(), `narrative-cons-${process.pid}.sqlite`);
process.env.OPENROUTER_KEY = 'test';
const { tag } = await import('../lib/scorecard.js');

// Per pass, the tone each mention gets: m0 always positive; m1 positive, negative, positive (settled positive);
// m2 negative, neutral, positive (three different: neutral); m3 positive then off-topic twice (dropped).
const plan = { m0: [2, 2], m1: [2, -2, 2], m2: [-2, 0, 2], m3: [2, 'off', 'off'] };
const seen = {};
globalThis.fetch = async (url, opts) => {
  const b = JSON.parse(opts.body); const sys = b.messages[0].content; const lines = b.messages[1].content.split('\n');
  let json;
  if (sys.startsWith('You read')) json = { items: lines.map((l, i) => { const id = l.match(/item (m\d)/)[1]; const k = (seen[id] = (seen[id] ?? -1) + 1); const v = plan[id][k];
    return { i, tone: v === 'off' ? 0 : v, stance: 'neutral', emotion: 'neutral', narrative: 'none', frame: 'f' + k, mentioned: v !== 'off' }; }) };
  else if (sys.startsWith('You check')) json = { items: lines.map((l, i) => ({ i, target: 'subject', tone: -2 })) };
  else if (sys.startsWith('For each')) json = { about: [...lines.keys()] };
  else json = { items: lines.map((l, i) => ({ i, narrative: 'none' })) };
  return { ok: true, json: async () => ({ choices: [{ message: { content: JSON.stringify(json) } }], usage: {} }) };
};

test('two readings in different batches, a third on disagreement, settled by majority', async () => {
  const ms = ['m0', 'm1', 'm2', 'm3'].map((id) => ({ id, channel: 'social', text: `Jawa item ${id} text`, tagged: 0 }));
  let st = null;
  await tag({ id: 'x', entity: 'Jawa', type: 'brand', depth: 'light', context: '', story_id: null }, ms, [], (k, v) => { if (v.consensus) st = v; }, { discover: false });
  const [m0, m1, m2, m3] = ms;
  assert.equal(m0.sentiment, 1); assert.equal(m0.extra.consensus.reads, 2);
  assert.equal(m1.sentiment, 1); assert.equal(m1.extra.consensus.reads, 3);
  assert.equal(m2.sentiment, 0); assert.equal(m2.stance, 'mixed');
  assert.equal(m3.offtopic, true);
  assert.deepEqual(st.consensus, { n: 4, agreed: 1, settled: 2, split: 1, single: 0 });
  assert.match(st.note, /agreed on 1 of 4 \(25%\); a third reading settled 2, and 1 with three different tones count as neutral/);
});
