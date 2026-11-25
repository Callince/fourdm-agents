// S2 view render test: the four agent views must render on full, no-data, partial, wrong-typed and empty output.
// Run after scripts/s2-test.mts with the same SCM_DATA_DIR, and WITHOUT --conditions=react-server:
//   SCM_DATA_DIR=<same dir> node --import tsx scripts/s2-views.mts
import fs from "node:fs";
import path from "node:path";
import React from "react";
import { renderToString } from "react-dom/server";

const file = path.join(process.env.SCM_DATA_DIR ?? "", "s2-outputs.json");
if (!fs.existsSync(file)) throw new Error(`${file} not found — run scripts/s2-test.mts first with the same SCM_DATA_DIR.`);
const dump = JSON.parse(fs.readFileSync(file, "utf8")) as Record<string, { full: Record<string, unknown>; none: Record<string, unknown> }>;
let failed = 0;
for (const [a, { full, none }] of Object.entries(dump)) {
  try {
    const View = (await import(`../src/components/agents/${a}.tsx`)).default as React.ComponentType<{ output: Record<string, unknown>; campaignId: string }>;
    const partial = Object.fromEntries(Object.entries(full).filter((_, i) => i % 2 === 0));
    const other = Object.fromEntries(Object.entries(full).filter((_, i) => i % 2 === 1));
    const junk = Object.fromEntries(Object.keys(full).map((k, i) => [k, i % 3 === 0 ? "text" : i % 3 === 1 ? 7 : null]));
    const sizes = [full, none, partial, other, junk, {}].map((o) => renderToString(React.createElement(View, { output: o, campaignId: "test" })).length);
    const good = sizes.every((n) => n > 200) && sizes[0] > 3000;
    if (!good) failed++;
    console.log(`  ${good ? "ok  " : "FAIL"} ${a} view: full / no-data / even keys / odd keys / wrong-typed / empty → ${sizes.join(", ")} chars of HTML`);
  } catch (e) {
    failed++;
    console.log(`  FAIL ${a} view threw: ${(e as Error).stack?.split("\n").slice(0, 3).join(" | ")}`);
  }
}
console.log(failed ? `${failed} view check(s) FAILED` : "All S2 views render");
process.exit(failed ? 1 : 0);
