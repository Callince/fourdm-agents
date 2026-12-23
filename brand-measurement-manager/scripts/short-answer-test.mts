// A pull must not replace good stored ad rows with a short answer (Levista, 23 Dec 2026: Windsor answered 37 Meta rows
// for 3–16 Dec and none for 17–21 Dec, the pull stored that, and the pages lost Meta's December spend).
//   BMM_DATA_DIR=$(mktemp -d) BMM_LLM=off BMM_PROVIDERS=off BMM_AUTO_PULL=off BMM_SCHEDULER=off node --conditions=react-server --import tsx scripts/short-answer-test.mts
import assert from "node:assert/strict";
import { fixture } from "./_fixture.mts";
import { sys, tx } from "@/server/db";
import { createTenant } from "@/server/tenants";
import * as S from "@/server/connect/adstore";
import { eachChunk, type Ledger } from "@/server/connect/pull";

const { agencyId } = await fixture();
const t = await createTenant(agencyId, { name: "Short Answer Brand", domain: "short-answer.example", industry: "Test", isDemo: false });
const id = t.id;
const any = (o: Record<string, unknown>) => o as never;
const base = { platform: "meta", medium: "Paid Social", campaign: "C1", campaign_objective: "", adset: "S1", audience: "", ad: "A1", narrative: "", impressions: 1000, reach: 0, clicks: 50, leads: 0, conversions: 1, revenue: 0, video_views: 0,
  currency: "INR", campaign_ext_id: "1", adset_ext_id: "2", ad_ext_id: "3", campaign_type: "", format: "image", placement: "feed", device: "mobile", landing_url: "", link_clicks: 40, engagements: 0, thruplays: 0, purchases: 0, installs: 0, creative_url: "" };
const row = (account_id: string, date: string, spend: number) => any({ ...base, account_id, date, spend });
const FROM = "2026-12-03", TO = "2026-12-16";
const ACCOUNTS = ["act_111", "act_222"];
const spend = async () => (await tx([id], (q) => q.one<{ s: number; n: number }>(`select coalesce(sum(spend),0)::float8 s, count(*)::int n from ad_rows where tenant_id = $1 and platform = 'meta'`, [id])))!;
const good = [row("111", "2026-12-05", 100), row("111", "2026-12-06", 100), row("222", "2026-12-05", 400), row("222", "2026-12-06", 400)];

await S.replaceAdRows(id, "windsor", "meta", FROM, TO, good, ACCOUNTS);
assert.deepEqual(await spend(), { s: 1000, n: 4 }, "first answer stored");

// One of the two ad accounts comes back with nothing: the stored rows stay.
await assert.rejects(S.replaceAdRows(id, "windsor", "meta", FROM, TO, [row("111", "2026-12-05", 100), row("111", "2026-12-06", 100)], ACCOUNTS), /kept/);
assert.deepEqual(await spend(), { s: 1000, n: 4 }, "an account that went missing does not wipe its stored rows");

// An empty answer: the stored rows stay.
await assert.rejects(S.replaceAdRows(id, "windsor", "meta", FROM, TO, [], ACCOUNTS), /kept/);
assert.deepEqual(await spend(), { s: 1000, n: 4 }, "an empty answer does not wipe the stored rows");

// Both accounts answer, but with less than half the stored spend: the stored rows stay.
await assert.rejects(S.replaceAdRows(id, "windsor", "meta", FROM, TO, [row("111", "2026-12-05", 40), row("222", "2026-12-05", 100)], ACCOUNTS), /kept/);
assert.deepEqual(await spend(), { s: 1000, n: 4 }, "a much smaller answer does not replace the stored rows");

// A normal revision (spend a little lower, a row more) is stored as before.
await S.replaceAdRows(id, "windsor", "meta", FROM, TO, [...good.slice(0, 3), row("222", "2026-12-06", 380), row("222", "2026-12-07", 10)], ACCOUNTS);
assert.deepEqual(await spend(), { s: 990, n: 5 }, "a normal answer replaces the stored rows");

// An account the brand no longer selects does not count: dropping it from the brand is not a short answer.
await S.replaceAdRows(id, "windsor", "meta", FROM, TO, [row("111", "2026-12-05", 100)], ["act_111"]);
assert.deepEqual(await spend(), { s: 100, n: 1 }, "rows of an account no longer selected are replaced as before");

// Inside a pull, a held period is kept as owed and fetched again later, like a period that failed.
const led: Ledger = { done: new Map(), gaps: new Map(), resumed: 0, owed: 0, save: async () => {} };
const lines: string[] = [];
const r = await eachChunk("ads:meta", [{ from: FROM, to: TO }], "Meta Ads", (l) => lines.push(l), async (c) => {
  await S.replaceAdRows(id, "windsor", "meta", c.from, c.to, [], ["act_111"]);
  return 0;
}, 1, led);
assert.equal(r.failures.length, 1, "the held period is reported");
assert.equal(led.gaps.size, 1, `the held period is owed (log: ${lines.join(" | ")})`);
assert.deepEqual(await spend(), { s: 100, n: 1 }, "the pull kept the stored rows");

// Reach: an empty answer for a period that has stored reach keeps it.
const reach = (account_id: string) => any({ platform: "meta", account_id, level: "campaign", campaign: "M1", adset: "", ad: "", period_start: "2026-12-10", period_end: "2026-12-16", reach: 900, frequency: 1.4, impressions: 1260, spend: 80 });
const reachN = async () => (await tx([id], (q) => q.one<{ n: number }>(`select count(*)::int n from ad_reach where tenant_id = $1`, [id])))!.n;
await S.replaceReach(id, "windsor", "meta", "campaign", "2026-12-10", "2026-12-16", [reach("111")], ["act_111"]);
await assert.rejects(S.replaceReach(id, "windsor", "meta", "campaign", "2026-12-10", "2026-12-16", [], ["act_111"]), /kept/);
assert.equal(await reachN(), 1, "an empty reach answer does not wipe stored reach");
await S.replaceReach(id, "windsor", "meta", "campaign", "2026-12-10", "2026-12-16", [], ["act_999"]);
assert.equal(await reachN(), 0, "reach of an account no longer selected is replaced as before");

await sys(`delete from tenants where id = $1`, [id]);
console.log("A SHORT ANSWER KEEPS THE STORED ROWS AND IS FETCHED AGAIN");
process.exit(0);
