// Slice D: render the four stage views to static HTML from real stage outputs (and from empty / partial ones) to prove
// they never throw. Started by scripts/d-test.mts with the outputs file; needs no database and no Next.js runtime.
//   node --import tsx scripts/d-views.mts <outputs.json>
import assert from "node:assert/strict";
import fs from "node:fs";
import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import * as BriefM from "@/components/agents/brief";
import * as AlgorithmsM from "@/components/agents/algorithms";
import * as MarketM from "@/components/agents/market";
import * as CompetitorsM from "@/components/agents/competitors";

type ViewFn = React.ComponentType<{ output: Record<string, unknown>; campaignId: string }>;
// tsx loads a .tsx module through its CommonJS path, so the default export can arrive one level down.
const pick = (m: unknown): ViewFn => { const d = (m as { default: unknown }).default; return (typeof d === "function" ? d : (d as { default: unknown }).default) as ViewFn; };
const Brief = pick(BriefM), Algorithms = pick(AlgorithmsM), Market = pick(MarketM), Competitors = pick(CompetitorsM);

const outputs = JSON.parse(fs.readFileSync(process.argv[2], "utf8")) as Record<string, Record<string, unknown>[]>;
const views = { brief: Brief, algorithms: Algorithms, market: Market, competitors: Competitors } as const;
const html = (key: keyof typeof views, output: Record<string, unknown>) => renderToStaticMarkup(React.createElement(views[key], { output, campaignId: "00000000-0000-0000-0000-000000000000" }));
for (const key of Object.keys(views) as (keyof typeof views)[]) {
  for (const o of outputs[key] ?? []) assert.ok(html(key, o).length > 500, `${key}: the view rendered almost nothing from a real output`);
  // partial and hostile outputs must render (possibly to nothing), never throw
  for (const o of [{}, { stub: true }, { competitors: [], brand: null, rules: [], pulls: [], intake: {}, understanding: {} }, { competitors: [{ name: "X", key: "x" }], brand: { name: "B", key: "b" }, sov: {}, accuracy: { pairwise: { target: 0.9, measured: null, label: "not_calibrated" } }, model: {} },
    { rules: [{ rule_key: "a", platform: "meta", title: "t", statement: "s" }], pulls: [{ competitor: "X", key: "x", kind: "meta_ads", items: 0, cached: false, cost_usd: null, ok: false }], intake: { window: {} }, understanding: { category_dynamics: null } }])
    html(key, o as Record<string, unknown>);
}
const c = html("competitors", outputs.competitors[0]);
assert.ok(c.includes("modelled") && c.includes("Accuracy: target, measured, shown as") && c.includes("the brand"));
const hidden = html("competitors", outputs.competitors[1]);
assert.ok(hidden.includes("not shown") && !/₹[\d,]+ – ₹[\d,]+/.test(hidden), "a hidden spend range is not rendered");
assert.ok(/₹[\d,]+ – ₹[\d,]+/.test(c), "a shown spend range is rendered as low – high");
console.log(`  ✓ views: brief, algorithms, market and competitors render from real outputs (${c.length} chars for S8) and survive empty and partial ones`);
