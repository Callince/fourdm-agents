// S5 — renders the six agent views to HTML without a browser, on (1) the demo output, (2) the real-brand / no-data
// output and (3) an empty and a deliberately malformed output, to prove each view renders safely on any output.
//   S5_DUMP=<dir written by s5-test.mts> node --import tsx scripts/s5-views.mts
// (No --conditions=react-server here: react-dom/server is a client-side renderer.)
import assert from "node:assert/strict";
import fs from "node:fs";
import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";

const dir = process.env.S5_DUMP;
const KEYS = ["algorithms", "backlinks", "ai", "local", "eeat", "media"];
const read = (f: string): Record<string, unknown> | null => (dir && fs.existsSync(`${dir}/${f}.json`) ? JSON.parse(fs.readFileSync(`${dir}/${f}.json`, "utf8")) : null);
// every key present but with the wrong type — what a half-finished or corrupted run could store
const garbage = (o: Record<string, unknown> | null) => Object.fromEntries(Object.keys(o ?? { engines: 1, brand: 1, locations: 1, scorecard: 1, surfaces: 1 }).map((k, i) => [k, [null, "x", 7, [null, 3, "y"], { a: null }][i % 5]]));
let failed = 0;
for (const k of KEYS) {
  const View = (await import(`../src/components/agents/${k}.tsx`)).default as React.ComponentType<{ output: Record<string, unknown>; campaignId: string }>;
  const cases: [string, Record<string, unknown> | null][] = [["demo output", read(k)], ["real brand, nothing connected", read(`real-${k}`)], ["empty output", {}], ["malformed output", garbage(read(k))]];
  for (const [label, output] of cases) {
    if (!output) { console.log(`  skip ${k}: ${label} (no dump — run s5-test.mts with S5_DUMP first)`); continue; }
    try {
      const html = renderToStaticMarkup(React.createElement(View, { output, campaignId: "00000000-0000-0000-0000-000000000000" }));
      assert.ok(html.length > 40, "rendered nothing");
      assert.ok(!/\bNaN\b|undefined|\[object Object\]/.test(html.replace(/<[^>]+>/g, " ")), `renders NaN / undefined / [object Object]: …${html.replace(/<[^>]+>/g, " ").match(/.{0,60}(\bNaN\b|undefined|\[object Object\]).{0,40}/)?.[0]}…`);
      console.log(`  ok   ${k}: ${label} (${Math.round(html.length / 1024)} KB of HTML)`);
    } catch (e) {
      failed++;
      console.log(`  FAIL ${k}: ${label}: ${(e as Error).message.split("\n")[0]}`);
    }
  }
}
console.log(failed ? `\n${failed} view check(s) FAILED` : "\nAll S5 views render");
process.exit(failed ? 1 : 0);
