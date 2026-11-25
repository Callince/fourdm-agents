// The bulk loader's day runs: every day of the window is in exactly one run, no row is lost, and a large window is cut up.
//   SCM_DATA_DIR=$(mktemp -d) SCM_LLM=off SCM_PROVIDERS=off SCM_AUTO_PULL=off SCM_SCHEDULER=off node --conditions=react-server --import tsx scripts/store-spans-test.mts
import assert from "node:assert/strict";
import { daySpans } from "@/server/connect/store";

const rows: { date: string; n: number }[] = [];
for (let d = 1; d <= 7; d++) for (let i = 0; i < 5000; i++) rows.push({ date: `2026-11-0${d}`, n: i });
rows.push({ date: "2026-10-31", n: 0 }, { date: "2026-11-09", n: 0 }); // outside the window: never written
const s = daySpans(rows, "2026-11-01", "2026-11-08", 12_000);
assert.equal(s[0].from, "2026-11-01");
assert.equal(s[s.length - 1].to, "2026-11-08");
for (let i = 1; i < s.length; i++) assert.equal(Date.parse(s[i].from) - Date.parse(s[i - 1].to), 86400_000, "runs are contiguous");
assert.equal(s.reduce((a, x) => a + x.rows.length, 0), 35_000);
assert.ok(s.length >= 3 && s.every((x) => x.rows.every((r) => r.date >= x.from && r.date <= x.to)));
assert.deepEqual(daySpans([], "2026-11-01", "2026-11-08"), [{ from: "2026-11-01", to: "2026-11-08", rows: [] }]);
console.log(`store spans: ${s.length} runs, all checks passed`);
process.exit(0);
