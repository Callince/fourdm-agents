// The ad-account pull reads the AUDIT BRIEF's dates, to the day.
//   BMM_DATA_DIR=$(mktemp -d) BMM_LLM=off BMM_PROVIDERS=off BMM_AUTO_PULL=off BMM_SCHEDULER=off node --conditions=react-server --import tsx scripts/a-span-test.mts
import assert from "node:assert/strict";
import { fixture } from "./_fixture.mts";
import { sys } from "@/server/db";
import { adsSpan, monthWindows, setAdsScope } from "@/server/connect/ads";
import { windows } from "@/server/connect/pull";

const { tenantId, campaignId } = await fixture();
const day = (n: number) => new Date(Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth(), new Date().getUTCDate()) - n * 864e5).toISOString().slice(0, 10);
const set = (from: string, to: string) => sys(`update campaigns set start_date = $2, end_date = $3 where id = $1`, [campaignId, from, to]);

// A brief that ended two weeks ago: nothing after its end date is read, however new the account data is.
await set("2026-09-15", "2026-11-11");
let s = await adsSpan(tenantId);
assert.deepEqual([s.start, s.end, s.scope], ["2026-09-15", "2026-11-11", "brief"], "with no choice made, the brief's dates only");
setAdsScope(tenantId, "brief_history");
s = await adsSpan(tenantId);
assert.deepEqual([s.start, s.end, s.brief, s.full], ["2026-03-15", "2026-11-11", true, true], "brief dates + the six months before, to the day");
assert.deepEqual(s.window, { from: "2026-09-15", to: "2026-11-11" });
setAdsScope(tenantId, "brief");
s = await adsSpan(tenantId);
assert.deepEqual([s.start, s.end], ["2026-09-15", "2026-11-11"], "brief dates only");
const w = windows(s.start, s.end, 14);
assert.equal(w[0].to, "2026-11-11"); assert.equal(w[w.length - 1].from, "2026-09-15");
assert.deepEqual(monthWindows(s.start, s.end, true).reverse(), [{ from: "2026-09-15", to: "2026-09-30" }, { from: "2026-10-01", to: "2026-10-31" }, { from: "2026-11-01", to: "2026-11-11" }], "monthly reports are cut to the brief's days");
// A top-up long after the brief ended has nothing to read.
s = await adsSpan(tenantId, 14);
if ("2026-11-11" < day(14)) assert.ok(s.start > s.end, "top-up after the brief's end reads nothing");
// A brief still running: the pull stops at yesterday, and a top-up reads only its last days.
await set(day(40), day(-20));
s = await adsSpan(tenantId);
assert.deepEqual([s.start, s.end], [day(40), day(1)]);
s = await adsSpan(tenantId, 14);
assert.deepEqual([s.start, s.end, s.full], [day(14), day(1), false]);
// No dates in the brief yet: the old span.
await sys(`update campaigns set start_date = null, end_date = null where tenant_id = $1`, [tenantId]);
s = await adsSpan(tenantId);
assert.equal(s.brief, false); assert.equal(s.end, day(1));
console.log("THE AD PULL FOLLOWS THE BRIEF'S DATES");
process.exit(0);
