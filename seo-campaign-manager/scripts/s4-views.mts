// S4 view smoke test — renders the four agent views to HTML (no browser, no server) with the real outputs written by
// scripts/s4-test.mts (S4_DUMP=<dir>) and with empty / partial outputs, to prove they render safely on anything.
//   S4_DUMP=<dir with s4-outputs.json> node --import tsx scripts/s4-views.mts
import fs from "node:fs";
import * as React from "react";
import { renderToString } from "react-dom/server";

const dir = process.env.S4_DUMP;
const real = dir && fs.existsSync(`${dir}/s4-outputs.json`) ? JSON.parse(fs.readFileSync(`${dir}/s4-outputs.json`, "utf8")) : null;
if (!real) console.log("(no S4_DUMP/s4-outputs.json — rendering empty and partial outputs only)");
let failed = 0;
for (const agent of ["technical", "onpage", "architecture", "international"]) {
  const View = (await import(`../src/components/agents/${agent}.tsx`)).default as React.ComponentType<{ output: Record<string, unknown>; campaignId: string }>;
  const full = real?.[agent] as Record<string, unknown> | undefined;
  const cases: [string, Record<string, unknown>][] = [["empty output", {}], ["coverage only", { coverage: { sources: [], gaps: ["The site could not be read."] } }]];
  if (full) {
    cases.push(["full output", full]);
    // every top-level key removed in turn, and every array emptied: a partial upstream result must never crash the view
    for (const k of Object.keys(full)) if (k !== "coverage") cases.push([`without ${k}`, Object.fromEntries(Object.entries(full).filter(([x]) => x !== k))]);
    cases.push(["wrong shapes", Object.fromEntries(Object.entries(full).map(([k, v]) => [k, k === "coverage" ? v : Array.isArray(v) ? "oops" : typeof v === "object" ? [1, null, "x"] : null]))]);
  }
  let ok = 0, size = 0;
  for (const [name, output] of cases) {
    try {
      const html = renderToString(React.createElement(View, { output, campaignId: "test" }));
      ok++;
      if (name === "full output") size = html.length;
    } catch (e) {
      failed++;
      console.log(`  FAIL ${agent} view — ${name}: ${(e as Error).message.split("\n")[0]}`);
    }
  }
  console.log(`  ${ok === cases.length ? "ok  " : "FAIL"} ${agent} view: ${ok}/${cases.length} cases rendered${size ? ` (full output → ${Math.round(size / 1024)} KB of HTML)` : ""}`);
}
console.log(failed ? `${failed} render(s) FAILED` : "all S4 views rendered");
process.exit(failed ? 1 : 0);
