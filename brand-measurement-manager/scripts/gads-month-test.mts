// Google Ads month-grain reports (keywords and Quality Score, search terms): a month Windsor cannot answer in time is
// read as two halves and saved ONCE with every row; the generic splitter never saves half a month over the other half.
// No network: the Windsor answers are stand-ins.
//   bash scripts/fixer-test.sh scripts/gads-month-test.mts
import { readMonth } from "@/server/connect/ads";
import { normalizeKeywords } from "@/server/connect/adnorm";
import { ConnectError } from "@/server/connect/google";
import { eachChunk } from "@/server/connect/pull";
let failed = 0;
const ok = (c: unknown, what: string, detail = "") => { if (!c) failed++; console.log(`${c ? "  ok  " : " FAIL "} ${what}${detail ? ` — ${detail}` : ""}`); };
const quiet = () => {};
const slow = () => new ConnectError("Google Ads: Windsor.ai did not finish answering within 900s", "Windsor was slow", 504);
type W = { from: string; to: string };
const span = (w: W) => `${w.from}..${w.to}`;
const kw = (spend: number) => ({ account_id: "132-388-4709", campaign: "WT-Search", ad_group_name: "Coffee", keyword_text: "coorg coffee", keyword_match_type: "PHRASE", quality_score: 7, spend, impressions: 100, clicks: 5, conversions: 1 });
const dec: W = { from: "2026-12-01", to: "2026-12-13" };
const whole = (w: W) => w.from === dec.from && w.to === dec.to;

// 1. Windsor answers the whole month: one call, rows as given.
let asked: W[] = [];
let rows = await readMonth(dec, async (w) => { asked.push(w); return [kw(50)]; }, quiet, "t");
ok(asked.length === 1 && rows.length === 1, "a month Windsor answers is read in one call");

// 2. The whole month times out, its halves answer: both halves' rows come back, joined, for ONE save.
asked = [];
rows = await readMonth(dec, async (w) => { asked.push(w); if (whole(w)) throw slow(); return [kw(w.from === dec.from ? 30 : 20)]; }, quiet, "t");
ok(asked.length === 3 && span(asked[1]) === "2026-12-08..2026-12-13" && span(asked[2]) === "2026-12-01..2026-12-07", "a month that times out is asked as its two halves, covering every day once", asked.map(span).join(" "));
const n = normalizeKeywords(rows, ["132-388-4709"], "2026-12-01");
ok(n.rows.length === 1 && n.rows[0].spend === 50 && n.rows[0].clicks === 10 && n.rows[0].quality_score === 7, "the two halves add up to the month's totals for the keyword, with its Quality Score", `spend ${n.rows[0]?.spend}, clicks ${n.rows[0]?.clicks}`);

// 3. Through the chunk runner as the pull uses it: the month is saved once, with all its rows.
const saves: { w: W; n: number }[] = [];
let r = await eachChunk(null, [dec], "Google Ads (keywords and Quality Score)", quiet, async (c) => {
  const got = await readMonth(c, async (w) => { if (whole(w)) throw slow(); return [kw(10)]; }, quiet, "t");
  saves.push({ w: c, n: got.length });
  return got.length;
}, 2, undefined, false);
ok(saves.length === 1 && whole(saves[0].w) && saves[0].n === 2 && !r.failures.length, "the month is saved once, for the whole month, holding both halves", saves.map((s) => `${span(s.w)}:${s.n}`).join(" "));

// 4. A half that also times out: the month fails (the pull keeps it as owed), nothing is saved, no endless splitting.
saves.length = 0;
let calls = 0;
r = await eachChunk(null, [dec], "Google Ads (keywords and Quality Score)", quiet, async (c) => {
  const got = await readMonth(c, async () => { calls++; throw slow(); }, quiet, "t");
  saves.push({ w: c, n: got.length });
  return got.length;
}, 2, undefined, false);
ok(r.failures.length === 1 && !saves.length && calls === 2, "a month Windsor cannot answer even in halves is reported as failed and saved nowhere, after 2 calls", `${calls} calls; ${r.failures[0]}`);

// 5. A failure that is not slowness (e.g. a rejected key) is not split at all.
calls = 0;
await readMonth(dec, async () => { calls++; throw new ConnectError("Windsor.ai rejected the API key", undefined, 401); }, quiet, "t").catch(() => {});
ok(calls === 1, "a rejected key is not retried as halves");

// 6. Every other source keeps the generic splitter (the default): a timing-out window is still cut in two.
const seen: W[] = [];
r = await eachChunk(null, [{ from: "2026-12-01", to: "2026-12-07" }], "daily", quiet, async (c) => { seen.push(c); if (span(c) === "2026-12-01..2026-12-07") throw slow(); return 1; }, 1);
ok(seen.length === 3 && r.rows === 2 && !r.failures.length, "daily sources still split a slow window as before", seen.map(span).join(" "));

console.log(failed ? `\n${failed} check(s) FAILED` : "\nAll Google Ads month checks passed");
process.exit(failed ? 1 : 0);
