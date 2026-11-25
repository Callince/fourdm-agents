// Render both S1 views to static HTML (no browser, no server) on full, empty and partial outputs — they must never throw.
//   node --import tsx scripts/s1-render.mts <dir with brand.json + competitors.json from s1-dump.mts>
import fs from "node:fs";
import path from "node:path";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import * as BrandMod from "@/components/agents/brand";
import * as CompetitorsMod from "@/components/agents/competitors";

type V = React.ComponentType<{ output: Record<string, unknown>; campaignId: string }>;
const pick = (m: unknown): V => { let v = m as { default?: unknown }; while (v && typeof v !== "function" && v.default) v = v.default as { default?: unknown }; return v as unknown as V; };
const BrandView = pick(BrandMod), CompetitorsView = pick(CompetitorsMod);

const dir = process.argv[2];
const load = (f: string) => (dir && fs.existsSync(path.join(dir, f)) ? JSON.parse(fs.readFileSync(path.join(dir, f), "utf8")) : null);
const brand = load("brand.json"), comp = load("competitors.json");
const cases: [string, V, Record<string, unknown>][] = [
  ["brand: stub", BrandView, { stub: true }], ["brand: empty", BrandView, {}],
  ["brand: no site", BrandView, { summary: "x", site: { pages_crawled: 0, method: "none", tracking: {}, landing_page: { found: false, issues: ["not read"] } }, category: {}, gaps: ["blocked"] }],
  ["brand: wrong shapes", BrandView, { summary: 5, site: "nope", category: [], products: "x", usps: [1, null, {}], audiences: [null, { name: 3 }], gaps: {} }],
  ["competitors: stub", CompetitorsView, { stub: true }], ["competitors: empty", CompetitorsView, {}],
  ["competitors: no ads", CompetitorsView, { competitors: [], by_medium: [], final_table: [], learnings: [], coverage: { sources: [], gaps: ["none named"] }, totals: { ads: 0 } }],
  ["competitors: wrong shapes", CompetitorsView, { competitors: [null, { name: 1, formats: "x", est_monthly_spend: null }], by_medium: "x", final_table: [{}], coverage: { gaps: [3] }, totals: { ads: 2 }, timeline: [{}], themes: [{}] }],
];
if (brand) cases.push(["brand: demo output", BrandView, brand]);
if (comp) cases.push(["competitors: demo output", CompetitorsView, comp]);
let bad = 0;
for (const [name, V, output] of cases) {
  try {
    const html = renderToStaticMarkup(React.createElement(V, { output, campaignId: "x" }));
    console.log(`ok   ${name.padEnd(28)} ${html.length} chars${/NaN|undefined|\[object Object\]/.test(html.replace(/<[^>]+>/g, " ")) ? "  ← contains NaN/undefined/[object Object] in text" : ""}`);
    if (/NaN|undefined|\[object Object\]/.test(html.replace(/<[^>]+>/g, " "))) bad++;
  } catch (e) {
    bad++;
    console.log(`FAIL ${name}: ${(e as Error).message}`);
  }
}
process.exit(bad ? 1 : 0);
