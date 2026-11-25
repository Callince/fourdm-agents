// Background work runs only while the app is open (lib/presence.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.NARRATIVE_DB = join(tmpdir(), `narrative-presence-${process.pid}.sqlite`);
const P = await import('../lib/presence.js');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

test('nothing runs with no tab open; opening the app runs what is due; closing stops it', async () => {
  P._resetPresence();
  let n = 0; const tick = P.schedule('test job', async () => { n++; }, 60e3);
  await tick(); assert.equal(n, 0, 'closed: the job does not run');
  assert.equal(P.isLive(), false);
  P.heartbeat('tabA'); await wait(20);
  assert.equal(n, 1, 'opening the app runs the due job at once');
  await tick(); assert.equal(n, 1, 'not again before its interval');
  P.heartbeat('tabB'); P.heartbeat('tabA', { closing: true });
  assert.equal(P.isLive(), true, 'another tab still has it open');
  P.heartbeat('tabB', { closing: true });
  assert.equal(P.isLive(), false, 'the last tab closing stops background work');
  const v = P.presenceView(); assert.equal(v.live, false); assert.equal(v.jobs.find((j) => j.name === 'test job').everyMin, 1);
});

test('a job that throws is recorded, and the next beat while open does not re-run it early', async () => {
  P._resetPresence();
  let n = 0; const tick = P.schedule('failing job', async () => { n++; throw new Error('feed down'); }, 60e3);
  P.heartbeat('t1'); await wait(20);
  assert.equal(n, 1); assert.equal(P.presenceView().jobs.find((j) => j.name === 'failing job').error, 'feed down');
  P.heartbeat('t1'); await tick(); assert.equal(n, 1);
});

test('after opening, a job with a delay waits for it even when the half-minute check comes first', async () => {
  P._resetPresence();
  let n = 0; const tick = P.schedule('delayed job', async () => { n++; }, 60e3, { delay: 200 });
  P.heartbeat('t9'); await tick(); assert.equal(n, 0, 'not before its delay');
  await wait(260); assert.equal(n, 1, 'runs once its delay has passed');
});
