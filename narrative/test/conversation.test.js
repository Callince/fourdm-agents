// Narratives found in the conversation itself: proposed from unassigned mentions, kept only with real
// examples, enough mentions and more than one source. Model calls are mocked.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.NARRATIVE_DB = join(tmpdir(), `narrative-conv-${process.pid}.sqlite`);
process.env.OPENROUTER_KEY = 'test';
const { tag } = await import('../lib/scorecard.js');

const service = (i) => ({ id: 'soc:s' + i, channel: 'comments', url: 'https://yt/' + i, text: `Jawa service centre took ${i + 2} weeks for spare parts`, tagged: 0, reach: 10 });
const looks = (i) => ({ id: 'soc:l' + i, channel: 'comments', url: 'https://yt/l', text: `Bobber looks stunning in black colour ${i}`, tagged: 0, reach: 5 });
globalThis.fetch = async (url, opts) => {
  const b = JSON.parse(opts.body); const sys = b.messages[0].content; const n = b.messages[1].content.split('\n').length;
  let json;
  if (sys.startsWith('Below are numbered')) json = { narratives: [
    { label: 'Spare parts take weeks at service centres', thesis: 'Owners wait weeks.', stance: 'critical', examples: [0, 1, 2] },
    { label: 'Invented narrative', thesis: 'x', stance: 'mixed', examples: [500, 501, 502] },            // examples that are not items
    { label: 'Bobber looks', thesis: 'The design is admired.', stance: 'favourable', examples: [20, 21, 22] } ] };
  else if (sys.startsWith('Each numbered')) { const lines = b.messages[1].content.split('\n'); json = { items: lines.map((l, i) => ({ i, narrative: /spare parts/.test(l) ? 'c1' : 'none' })) }; }
  else if (sys.startsWith('For each')) json = { about: [...Array(n).keys()] };
  else json = { items: Array.from({ length: n }, (_, i) => ({ i, tone: 0, stance: 'neutral', emotion: 'neutral', narrative: 'none', frame: 'f', mentioned: true })) };
  return { ok: true, json: async () => ({ choices: [{ message: { content: JSON.stringify(json) } }], usage: {} }) };
};

test('narratives are found in what people say; invented ones and ones too few sources share are removed', async () => {
  const ms = [...Array.from({ length: 20 }, (_, i) => service(i)), ...Array.from({ length: 6 }, (_, i) => looks(i))];
  const narratives = [{ id: 'n1', label: 'Launch of the 2026 range', source: 'story' }];
  let note = null;
  await tag({ id: 'x', entity: 'Jawa', type: 'brand', depth: 'light', context: '', story_id: null }, ms, narratives, (k, v) => { if (v.note) note = v.note; });
  const conv = narratives.filter((n) => n.source === 'conversation');
  assert.deepEqual(conv.map((n) => n.label), ['Spare parts take weeks at service centres']);  // the invented one never got in; "looks" has one source
  assert.equal(ms.filter((m) => m.narrative === conv[0].id).length, 20);
  assert.ok(ms.filter((m) => m.id.startsWith('soc:l')).every((m) => !m.narrative));
  assert.match(note, /proposed from the conversation itself; 1 held/);
});

test('too little unassigned talk: nothing is proposed', async () => {
  const ms = Array.from({ length: 10 }, (_, i) => service(i));
  const narratives = [];
  await tag({ id: 'y', entity: 'Jawa', type: 'brand', depth: 'light', context: '', story_id: null }, ms, narratives, () => {});
  assert.equal(narratives.length, 0);
});
