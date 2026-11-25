// Windsor requests in this app: the answer is read as a stream over a connection with one clock, through the lane.
// A local server stands in for Windsor: nothing reaches the real API and no real key is used.
//   STEADY_FAST=1 bash scripts/fixer-test.sh scripts/windsor-steady-test.mts
import assert from "node:assert/strict";
import http from "node:http";
import zlib from "node:zlib";
process.env.STEADY_FAST = "1";
let n = 0;
const ok = (m: string) => { n++; console.log(`  ✓ ${m}`); };
const big = JSON.stringify({ data: Array.from({ length: 30000 }, (_, i) => ({ account_id: "a1", date: "2026-11-01", query: `q ${i}`, clicks: i })) });
const hits: Record<string, number> = {};
const server = http.createServer((req, res) => {
  const u = new URL(req.url!, "http://x");
  const c = u.pathname.slice(1);
  hits[c] = (hits[c] ?? 0) + 1;
  if (c === "plain") { res.writeHead(200, { "content-type": "application/json" }); return res.end(big); }
  if (c === "gzip") { res.writeHead(200, { "content-type": "application/json", "content-encoding": "gzip" }); return res.end(zlib.gzipSync(big)); }
  if (c === "slowheaders") return void setTimeout(() => { res.writeHead(200); res.end("{\"data\":[]}"); }, 400);
  if (c === "stall") { res.writeHead(200); res.write(big.slice(0, 5000)); return; }
  if (c === "cut") { res.writeHead(200); res.write(big.slice(0, 5000)); return void setTimeout(() => res.destroy(), 30); }
  if (c === "gateway") { res.writeHead(502); return res.end("<html>Bad gateway</html>"); }
  if (c === "badkey") { res.writeHead(400); return res.end(JSON.stringify({ error: "Please check the API key used: KEY", code: "user_error" })); }
  if (c === "fields") {
    if (u.searchParams.get("fields")!.includes("landingpage")) { res.writeHead(400); return res.end(JSON.stringify({ error: "Unexpected field(s): {'landingpage'}. Did you mean: landingpage -> landing_page", code: "unknown_field" })); }
    res.writeHead(200); return res.end(JSON.stringify({ data: [{ account_id: "a1", landing_page: "/x" }] }));
  }
  res.writeHead(404); res.end("{}");
});
await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
process.env.SCM_WINDSOR_BASE = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
const { windsorGet, windsorHealth } = await import("../src/server/connect/windsor");
const o = { from: "2026-11-01", to: "2026-11-07", accounts: ["a1"] };

let r = await windsorGet("KEY", "plain", ["account_id"], o);
assert.ok(r.ok); assert.equal(r.rows.length, 30000); assert.equal(r.rows[29999].clicks, 29999);
r = await windsorGet("KEY", "gzip", ["account_id"], o);
assert.ok(r.ok); assert.equal(r.rows.length, 30000);
ok("a 30,000-row answer is read as a stream, plain and compressed, with every row intact");
r = await windsorGet("KEY", "slowheaders", ["account_id"], { ...o, timeoutMs: 2000 });
assert.ok(r.ok);
r = await windsorGet("KEY", "slowheaders", ["account_id"], { ...o, timeoutMs: 120 });
assert.equal(r.code, "timeout"); assert.match(r.error!, /did not answer within/);
ok("the caller's own time limit is the only clock: inside it a slow answer is waited for, past it the call is a timeout");
r = await windsorGet("KEY", "stall", ["account_id"], { ...o, timeoutMs: 200 });
assert.equal(r.code, "timeout"); assert.match(r.error!, /did not finish answering/);
ok("an answer that starts and then stalls is a timeout, not a hang");
r = await windsorGet("KEY", "cut", ["account_id"], { ...o, timeoutMs: 3000 });
assert.ok(!r.ok && (r.code === "network" || r.code === "bad_response"), r.code); assert.equal(r.rows.length, 0);
ok("an answer cut off part-way is a failed call — never a short list of rows");
r = await windsorGet("KEY", "gateway", ["account_id"], o);
assert.equal(r.code, "busy");
ok("a gateway error page is reported as busy");
r = await windsorGet("KEY", "badkey", ["account_id"], o);
assert.equal(r.code, "bad_key"); assert.ok(!r.error!.includes("KEY"));
ok("a rejected key is named, and the key is not in the message");
r = await windsorGet("KEY", "fields", ["account_id", "landingpage"], o);
assert.ok(r.ok); assert.equal(r.rows[0].landingpage, "/x"); assert.equal(hits.fields, 2);
ok("a renamed field is corrected and asked again inside the same turn in the lane (no deadlock)");
const h = windsorHealth();
assert.ok(h.atOnce >= 1 && h.slow >= 2 && h.running === 0 && h.queued === 0);
ok(`the lane slowed itself after the timeouts (${h.atOnce} at a time) and nothing is left running or queued`);
// Many at once while the lane is at its gentlest: all are served, in turn.
const many = await Promise.all(Array.from({ length: 6 }, () => windsorGet("KEY", "fields", ["account_id"], o)));
assert.ok(many.every((x) => x.ok));
ok("six requests queued behind a slowed lane are all answered");
server.close();
console.log(`\nWINDSOR STEADY OK — ${n} checks`);
process.exit(0);
