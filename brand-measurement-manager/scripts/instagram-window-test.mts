// Instagram's daily new followers (follower_count_1d) are served for the last 30 days only, and a request that carries
// that field and starts earlier is refused whole. The organic pull must cut the period at that edge and ask for the
// older days without it — and such a refusal is never retried nor kept as owed.
// A local server stands in for Windsor: nothing reaches the real API and no real key is used.
//   bash scripts/fixer-test.sh scripts/instagram-window-test.mts
import assert from "node:assert/strict";
import http from "node:http";

const DAY = 864e5;
const today = Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth(), new Date().getUTCDate());
const day = (n: number) => new Date(today - n * DAY).toISOString().slice(0, 10);
const ACC = "17841406509050337";
const asked: { from: string; to: string; fields: string[] }[] = [];
// Like Meta through Windsor: follower_count_1d with a date_from more than 30 days back → the whole request is refused.
const server = http.createServer((req, res) => {
  const u = new URL(req.url!, "http://x");
  const fields = u.searchParams.get("fields")!.split(",");
  const from = u.searchParams.get("date_from")!, to = u.searchParams.get("date_to")!;
  asked.push({ from, to, fields });
  if (fields.includes("follower_count_1d") && from < day(30)) {
    res.writeHead(400, { "content-type": "application/json" });
    return res.end(JSON.stringify({ error: `(follower_count_1d) supports the last 30 days only. Use date_preset=last_30d, or a date_from within the last 30 days. To get other fields for a longer range, request them in a separate query without these fields. [Error pulling data for account ${ACC}]`, code: "error" }));
  }
  const data: Record<string, unknown>[] = [];
  if (!fields.includes("media_id")) for (let t = Date.parse(`${from}T00:00:00Z`); t <= Date.parse(`${to}T00:00:00Z`); t += DAY) {
    const r: Record<string, unknown> = { account_id: ACC, account_name: "brand", date: new Date(t).toISOString().slice(0, 10), reach: 100, views: 150, total_interactions: 12 };
    if (fields.includes("follower_count_1d")) r.follower_count_1d = 3;
    data.push(r);
  }
  res.writeHead(200, { "content-type": "application/json" });
  res.end(JSON.stringify({ data }));
});
await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
process.env.BMM_WINDSOR_BASE = `http://127.0.0.1:${(server.address() as { port: number }).port}`;

const { fixture } = await import("./_fixture.mts");
const { sys, tx } = await import("@/server/db");
const { pullSocial, recentCut, W_RECENT_ONLY } = await import("@/server/connect/ads");
const { eachChunk } = await import("@/server/connect/pull");
const { catalogItem } = await import("@/server/connect/catalog");
const { ConnectError } = await import("@/server/connect/google");
const { tenantId, campaignId } = await fixture();

// The cut itself: a window across the edge becomes two; others are left alone; no edge leaves the list unchanged.
const ws = [{ from: "2026-11-13", to: "2026-12-12" }, { from: "2026-11-01", to: "2026-11-12" }];
assert.deepEqual(recentCut(ws, "2026-11-15"), [{ from: "2026-11-15", to: "2026-12-12" }, { from: "2026-11-13", to: "2026-11-14" }, { from: "2026-11-01", to: "2026-11-12" }]);
assert.deepEqual(recentCut(ws, "2026-11-13"), ws, "a window that starts on the edge is not cut");
assert.deepEqual(recentCut(ws, ""), ws);
assert.ok(W_RECENT_ONLY.instagram.days <= 30);

// The owner's case: a brief from 42 days ago to yesterday, one Instagram profile selected.
await sys(`update campaigns set start_date = $2, end_date = $3 where id = $1`, [campaignId, day(42), day(1)]);
const item = catalogItem("organic_social")!;
const conn = { key: "organic_social", route: "windsor", accounts: [{ id: ACC, name: "brand", connector: "instagram" }], status: "ready", check_result: null, config: {}, updated_at: "" } as never;
const lines: string[] = [];
const out = await pullSocial(tenantId, conn, item, { route: "windsor", key: "KEY" }, undefined, (l) => lines.push(l));
assert.deepEqual(out.failures, [], `no part fails:\n${lines.join("\n")}`);
assert.equal(out.counts.social, 42, "every day of the brief is stored");
const daily = asked.filter((a) => !a.fields.includes("media_id"));
assert.ok(daily.every((a) => !a.fields.includes("follower_count_1d") || a.from >= day(30)), "new followers are only asked for within the last 30 days");
assert.ok(daily.some((a) => a.fields.includes("follower_count_1d")), "the recent days still ask for new followers");
assert.ok(daily.some((a) => !a.fields.includes("follower_count_1d") && a.fields.includes("reach")), "the older days ask for the other figures");
assert.ok(out.notes.some((n) => /last 30 days only/.test(n) && /missing, not zero/.test(n)), "the pull says the older new-follower figures are missing");
const got = await tx([tenantId], (q) => q.q<{ old: number; old_nf: number; recent_nf: number }>(
  `select count(*) filter (where date < $2::date)::int old, count(new_followers) filter (where date < $2::date)::int old_nf, count(new_followers) filter (where date >= $2::date)::int recent_nf
     from social_rows where tenant_id = $1 and platform = 'instagram'`, [tenantId, day(W_RECENT_ONLY.instagram.days)]));
assert.ok(got[0].old > 0, "older days are stored");
assert.equal(got[0].old_nf, 0, "older days have new followers blank, not zero");
assert.ok(got[0].recent_nf > 0, "recent days keep new followers");

// Should the refusal come back anyway, it is not retried and not counted as something to fetch again.
let calls = 0;
const r = await eachChunk(null, [{ from: day(42), to: day(31) }], "Instagram (organic)", () => {}, async () => {
  calls++;
  throw new ConnectError(`Organic social: (follower_count_1d) supports the last 30 days only. [Error pulling data for account ${ACC}]`);
});
assert.equal(calls, 1, "asked once, not retried");
assert.equal(r.failures.length, 1);

server.close();
console.log("INSTAGRAM'S OLDER DAYS ARE PULLED WITHOUT THE 30-DAY-ONLY FIELD");
process.exit(0);
