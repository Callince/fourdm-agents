// Social depth: levels, budgets and cost estimates.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.NARRATIVE_DB = join(tmpdir(), `narrative-depth-${process.pid}.sqlite`);
const { q, now } = await import('../lib/db.js');
const { DEPTHS, depthOf, estimateDepth } = await import('../lib/depth.js');
const { budgetFor } = await import('../lib/apify.js');

test('Standard is the default and costs 10 cents or less; deeper levels cost more and stay within budget', () => {
  assert.equal(depthOf({}).id, 'standard');
  const std = estimateDepth(depthOf({ depth: 'standard' }));
  assert.ok(std.expected <= 0.10 && std.budget <= 0.10);
  let prev = 0;
  for (const d of DEPTHS) { const e = estimateDepth(d); assert.ok(e.expected <= d.budget + 1e-9, d.id); assert.ok(e.expected >= prev, d.id); prev = e.expected; }
});

test('a story\'s budget follows the depth it was built at', () => {
  const ins = q('INSERT INTO stories(id,question,title,status,plan,created,refreshed,tier,mode,data) VALUES(?,?,?,?,?,?,?,?,?,?)');
  ins.run('sdeep', 'q', null, 'ready', JSON.stringify({ depth: 'deep' }), now(), now(), 'T2', 'base', '{}');
  ins.run('sstd', 'q', null, 'ready', JSON.stringify({}), now(), now(), 'T2', 'base', '{}');
  assert.equal(budgetFor('sdeep'), 1.00);
  assert.equal(budgetFor('sstd'), 0.10);
});
