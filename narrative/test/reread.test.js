// "Read again with current rules": every mention is read again, its earlier second check is dropped and
// redone, and a mention past the depth's limit keeps its earlier reading. The model calls are mocked.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.NARRATIVE_DB = join(tmpdir(), `narrative-reread-${process.pid}.sqlite`);
process.env.OPENROUTER_KEY = 'test';
const { tag } = await import('../lib/scorecard.js');

const calls = [];
globalThis.fetch = async (url, opts) => {
  const b = JSON.parse(opts.body); const sys = b.messages[0].content; const n = b.messages[1].content.split('\n').length;
  calls.push(sys.startsWith('You check') ? 'second' : sys.startsWith('For each') ? 'relevance' : 'first');
  const items = Array.from({ length: n }, (_, i) => sys.startsWith('You check') ? { i, target: 'subject', tone: -2 } : { i, tone: -2, stance: 'critical', emotion: 'anger', narrative: 'none', frame: 'now read', mentioned: true });
  const json = sys.startsWith('For each') ? { about: [...Array(n).keys()] } : { items };
  return { ok: true, json: async () => ({ choices: [{ message: { content: JSON.stringify(json) } }], usage: {} }) };
};

const sc = { id: 'x', entity: 'Jawa', type: 'brand', depth: 'light', context: '', story_id: null };
const old = (i) => ({ id: 'm' + i, channel: 'social', text: 'Jawa post ' + i, tagged: 1, sentiment: 0.5, stance: 'favourable', emotion: 'joy', frame: 'old', extra: { second: { agreed: true } } });

test('a refresh leaves earlier readings alone', async () => {
  calls.length = 0; const ms = [old(1), old(2)];
  await tag(sc, ms, [], () => {});
  assert.equal(calls.length, 0); assert.equal(ms[0].frame, 'old');
});

test('reading again re-reads earlier readings with the current rules and redoes the second check', async () => {
  calls.length = 0; const ms = [old(1), old(2), { id: 'n', channel: 'social', text: 'Jawa new', tagged: 0 }];
  const checks = await tag(sc, ms, [], () => {}, { reread: true });
  assert.ok(ms.every((m) => m.frame === 'now read' && m.tagged === 1));
  assert.equal(checks.n, 3); assert.ok(ms.every((m) => m.extra.second.agreed));
});

test('past the depth’s limit, a mention keeps its earlier reading', async () => {
  const ms = Array.from({ length: 160 }, (_, i) => old(i)); // light reads 150
  await tag(sc, ms, [], () => {}, { reread: true });
  assert.equal(ms.filter((m) => m.frame === 'now read').length, 150);
  assert.equal(ms.filter((m) => m.frame === 'old').length, 10);
});
