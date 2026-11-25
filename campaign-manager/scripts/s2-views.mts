/**
 * S2 view smoke test: server-renders the three agent views on real, empty, stub and malformed output.
 * No database, no model.   node --import tsx scripts/s2-views.mts <dir with past.out.json, budget.out.json, benchmarks.out.json>
 * (the JSON files are optional — without them only the degenerate cases are rendered)
 */
import fs from "node:fs";
import path from "node:path";
import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import Past from "@/components/agents/past";
import Budget from "@/components/agents/budget";
import Benchmarks from "@/components/agents/benchmarks";

const dir = process.argv[2];
const load = (n: string) => (dir && fs.existsSync(path.join(dir, `${n}.out.json`)) ? JSON.parse(fs.readFileSync(path.join(dir, `${n}.out.json`), "utf8")) : null);
type V = React.ComponentType<{ output: Record<string, unknown>; campaignId: string }>;
const pick = (m: unknown): V => ((m as { default?: V }).default ?? (m as V)); // tsx may hand back the module object for a default import
const views = { past: pick(Past), budget: pick(Budget), benchmarks: pick(Benchmarks) } as const;
const junk = { has_data: true, totals: "x", campaigns: [1, null, { verdict: 5 }], by_platform: [{ platform: null, amount: "9" }], by_medium: {}, by_month: [{ month: 7 }], benchmarks: [{ range: 3, basis: [] }], least_cost_path: [null], forecast: 4, monthly: [{}], final_table: [{}], seasonality: [{ window_start: "nope" }], period: { start: "bad", end: "worse" }, funnel: [{}], optimisations: [3, "ok"] };
let n = 0;
for (const [name, View] of Object.entries(views)) {
  const real = load(name);
  const cases: [string, Record<string, unknown>][] = [["empty", {}], ["stub", { stub: true }], ["malformed", junk], ["no data", { has_data: false, message: "No rows." }]];
  if (real) {
    cases.push(["real", real]);
    // partial: drop each top-level key in turn
    for (const k of Object.keys(real)) cases.push([`without ${k}`, Object.fromEntries(Object.entries(real).filter(([x]) => x !== k))]);
  }
  for (const [label, output] of cases) {
    try {
      const html = renderToStaticMarkup(React.createElement(View, { output, campaignId: "00000000-0000-0000-0000-000000000000" }));
      n++;
      if (label === "real") console.log(`${name}: real output renders ${Math.round(html.length / 1024)} KB of markup · NaN/undefined/[object in text: ${(html.replace(/<[^>]+>/g, " ").match(/NaN|undefined|\[object/g) ?? []).length}`);
    } catch (e) {
      console.error(`${name} [${label}] threw: ${(e as Error).message}`);
      process.exit(1);
    }
  }
}
console.log(`S2 views OK — ${n} renders without a throw`);
