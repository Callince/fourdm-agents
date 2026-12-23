// Windsor requests that survive slow, dropped and overloaded answers. A local server stands in for Windsor:
// nothing reaches the real API and no real key is used.
//   node --conditions=react-server --import tsx scripts/windsor-robust-test.mts
import assert from "node:assert/strict";
import http from "node:http";
import zlib from "node:zlib";

type Mode = "ok" | "gzip" | "drop" | "502-then-ok" | "always-502" | "slow" | "drop-long";
let mode: Mode = "ok";
let hits = 0;
const rowsFor = (from: string, to: string) => {
  const out = [];
  for (let t = Date.parse(from); t <= Date.parse(to); t += 864e5) out.push({ account_id: "act_1", date: new Date(t).toISOString().slice(0, 10), spend: 10 });
  return out;
};
const server = http.createServer((req, res) => {
  hits++;
  const u = new URL(req.url!, "http://x");
  const from = u.searchParams.get("date_from") ?? "2026-11-01", to = u.searchParams.get("date_to") ?? "2026-11-01";
  const body = JSON.stringify({ data: rowsFor(from, to) });
  const days = Math.round((Date.parse(to) - Date.parse(from)) / 864e5) + 1;
  if (mode === "slow") return; // never answers
  if (mode === "drop" || (mode === "drop-long" && days > 4)) {
    res.writeHead(200, { "content-type": "application/json", "content-length": String(body.length + 5000) });
    res.write(body.slice(0, 20));
    return void setTimeout(() => res.destroy(), 20);
  }
  if (mode === "always-502" || (mode === "502-then-ok" && hits < 3)) return void res.writeHead(502).end("<html>Bad gateway</html>");
  if (mode === "gzip") return void res.writeHead(200, { "content-type": "application/json", "content-encoding": "gzip" }).end(zlib.gzipSync(body));
  res.writeHead(200, { "content-type": "application/json" }).end(body);
});
await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
process.env.PCM_WINDSOR_BASE = `http://127.0.0.1:${(server.address() as { port: number }).port}`;

const { windsorGet } = await import("@/server/connect/windsor");
const { windsorFail } = await import("@/server/connect/sources");
const { eachChunk, chunks } = await import("@/server/connect/pull");

let n = 0;
const ok = (m: string) => { n++; console.log("  ✓", m); };
const go = (from = "2026-11-01", to = "2026-11-03", timeoutMs = 5000) => windsorGet("test-key", "facebook", ["account_id", "date", "spend"], { from, to, accounts: ["1"], timeoutMs });

mode = "ok"; hits = 0;
let r = await go();
assert.ok(r.ok && r.rows.length === 3 && hits === 1);
mode = "gzip";
r = await go();
assert.ok(r.ok && r.rows.length === 3);
ok("a normal answer and a compressed answer are both read");

mode = "502-then-ok"; hits = 0;
r = await go();
assert.ok(r.ok && r.rows.length === 3);
assert.equal(hits, 3);
ok("an overloaded gateway (HTTP 502) is tried again and the third attempt succeeds");

mode = "always-502"; hits = 0;
r = await go();
assert.equal(r.code, "gateway");
assert.equal(hits, 3);
ok("a gateway that stays down is reported as that after three attempts, not as an unreadable answer");

mode = "drop"; hits = 0;
r = await go();
assert.equal(r.code, "dropped");
assert.match(r.error!, /closed the connection before the data arrived/);
assert.equal(hits, 3);
assert.ok(!r.error!.includes("test-key"));
ok("a connection cut off mid-answer is named as such (it used to surface as \"terminated\"), after three attempts");

mode = "slow"; hits = 0;
const t0 = Date.now();
r = await go("2026-11-01", "2026-11-03", 700);
assert.equal(r.code, "timeout");
assert.equal(hits, 1);
assert.ok(Date.now() - t0 < 2500);
ok("a request that gets no answer stops at the limit the caller set and is not repeated as-is");

// The computer sleeps while a request is open: the request is asked again instead of being reported as a failure.
const { noteWake } = await import("@/server/connect/windsor");
mode = "slow"; hits = 0;
setTimeout(() => { mode = "ok"; noteWake(); }, 300);
r = await go("2026-11-01", "2026-11-03", 700);
assert.ok(r.ok && r.rows.length === 3, `after sleep: ${r.code} ${r.error}`);
assert.equal(hits, 2);
ok("a request that was open while the computer slept is asked again after it wakes, and succeeds");

server.close(); server.closeAllConnections();
r = await go();
assert.equal(r.code, "network");
assert.match(r.error!, /Couldn't reach Windsor\.ai \(ECONNREFUSED\)/);
ok("an unreachable server is reported with the reason (ECONNREFUSED)");

for (const code of ["timeout", "dropped", "gateway"]) {
  try { windsorFail({ ok: false, rows: [], code, error: "x", fields: [], renamed: {}, dropped: [], ms: 0 }, "facebook", "Meta Ads"); } catch (e) { assert.equal((e as { shorter?: boolean }).shorter, true, code); }
}
try { windsorFail({ ok: false, rows: [], code: "bad_key", error: "x", fields: [], renamed: {}, dropped: [], ms: 0 }, "facebook", "Meta Ads"); } catch (e) { assert.equal((e as { shorter?: boolean }).shorter, undefined); }

// The pull: 56 days in 14-day periods; anything longer than 4 days does not arrive.
const shorter = () => Object.assign(new Error("did not arrive"), { shorter: true });
const got = new Map<string, number>();
const log: string[] = [];
const list = chunks(56, 14, Date.parse("2026-11-19"));
let calls = 0;
let out = await eachChunk(list, "Meta Ad accounts", (l) => log.push(l), async (c) => {
  calls++;
  const days = Math.round((Date.parse(c.to) - Date.parse(c.from)) / 864e5) + 1;
  if (days > 4) throw shorter();
  for (const row of rowsFor(c.from, c.to)) got.set(row.date, (got.get(row.date) ?? 0) + 1);
  return days;
}, 3);
assert.equal(out.failures.length, 0);
assert.equal(out.rows, 56);
assert.equal(got.size, 56);
assert.ok([...got.values()].every((v) => v === 1));
assert.equal(log.filter((l) => /rows \(\d\/4\)$/.test(l)).length, 4);
ok(`4 fortnights that would not arrive whole were read in ${calls - 12} shorter periods: all 56 days stored once, no failure`);

calls = 0;
out = await eachChunk(list, "Meta Ad accounts", () => {}, async () => { calls++; throw shorter(); }, 1);
assert.equal(out.rows, 0);
assert.ok(out.failures.length >= 4 && calls < 30, `calls ${calls}`);
ok(`when even single days fail the splitting stops (${calls} requests instead of 56+) and every period is reported failed`);

calls = 0;
out = await eachChunk(list, "Meta Ad accounts", () => {}, async () => { calls++; throw new Error("rejected"); }, 1);
assert.equal(calls, 4);
ok("a failure that a shorter period cannot fix is not split");

// Owed periods: what fails for a passing reason is kept, rides along with the next (small) pull, and is cleared once stored.
{
  type G = { kind: string; from: string; to: string; why: string; tries: number };
  const gaps = new Map<string, G>();
  let saves = 0;
  const led = { gaps, covered: new Map<string, [string, string][]>(), save: async () => void saves++ };
  const down = new Set(["2026-11-10", "2026-11-11"]);
  const days = (c: { from: string; to: string }) => { const o: string[] = []; for (let t = Date.parse(c.from); t <= Date.parse(c.to); t += 864e5) o.push(new Date(t).toISOString().slice(0, 10)); return o; };
  const fn = async (c: { from: string; to: string }) => { if (days(c).some((d) => down.has(d))) throw shorter(); return days(c).length; };
  let r = await eachChunk(chunks(28, 14, Date.parse("2026-11-19")), "GSC", () => {}, fn, 1, led, "gsc");
  assert.ok(r.failures.length >= 1);
  assert.ok(gaps.size >= 1 && [...gaps.values()].every((x) => x.kind === "gsc"));
  const owedDays = new Set([...gaps.values()].flatMap(days));
  assert.ok(down.has("2026-11-10") && owedDays.has("2026-11-10") && owedDays.has("2026-11-11"));
  assert.ok(r.rows >= 28 - owedDays.size, "everything outside the owed periods was stored");
  ok(`a period that would not arrive is kept as owed (${gaps.size} period(s), ${owedDays.size} day(s)) while the rest is stored`);
  // Still down: the next one-day pull tries the owed periods again and they stay owed, with the try counted.
  r = await eachChunk(chunks(1, 14, Date.parse("2026-11-20")), "GSC", () => {}, fn, 1, led, "gsc");
  assert.ok(gaps.size >= 1 && [...gaps.values()].some((x) => x.tries >= 2));
  // Back up: the one-day pull fetches them and nothing is owed.
  down.clear();
  const seen: string[] = [];
  r = await eachChunk(chunks(1, 14, Date.parse("2026-11-21")), "GSC", (l) => seen.push(l), fn, 1, led, "gsc");
  assert.equal(gaps.size, 0);
  assert.equal(r.failures.length, 0);
  assert.ok(seen.some((l) => /failed on an earlier pull/.test(l)));
  assert.ok(saves > 0);
  ok("once the source answers, a one-day pull fetches the owed periods and nothing is owed any more");
  // A rejected key is a person's job, not an owed period.
  await eachChunk(chunks(14, 14, Date.parse("2026-11-19")), "GSC", () => {}, async () => { throw Object.assign(new (await import("../src/server/connect/google")).ConnectError("Windsor.ai rejected the API key"), {}); }, 1, led, "gsc");
  assert.equal(gaps.size, 0);
  ok("a rejected key is not kept as owed");
}

console.log(`\nWINDSOR ROBUST OK — ${n} checks`);
process.exit(0);
