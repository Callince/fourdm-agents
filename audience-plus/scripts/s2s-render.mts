/**
 * UI smoke render of the flagship sections against a real payload (no Next server).
 *   S2S_PAYLOAD_OUT=/tmp/p.json AUDIENCE_DATA_DIR=… node --conditions=react-server --import tsx scripts/s2s-test.mts
 *   OUT=/tmp/p.json node --import tsx scripts/s2s-render.mts
 */
import fs from "node:fs";
import React from "react";
import { renderToString } from "react-dom/server";
const d = JSON.parse(fs.readFileSync(process.env.OUT!, "utf8"));
const { TooltipProvider } = await import("../src/components/ui/tooltip");
const { Hero } = await import("../src/app/(app)/search-to-sale/_components/hero");
const { Chain } = await import("../src/app/(app)/search-to-sale/_components/chain");
const { Explore } = await import("../src/app/(app)/search-to-sale/_components/explore");
const { RegionGrid, TopicTable, CellHeatmap } = await import("../src/app/(app)/search-to-sale/_components/geo");
const { Maturity, Sources, Method } = await import("../src/app/(app)/search-to-sale/_components/panels");
const h = React.createElement;
const scopes = [{ topic: "", region: "" }, { topic: "range", region: "" }, { topic: "", region: "Karnataka" }, { topic: "range", region: "Karnataka" }, { topic: "", region: "Rajasthan" }];
for (const [name, el] of [
  ["Hero", h(Hero, { d })], ["Chain", h(Chain, { d })],
  ...scopes.map((s) => [`Explore ${JSON.stringify(s)}`, h(Explore, { d, scope: s, setScope: () => {} })]),
  ["RegionGrid", h(RegionGrid, { d, scope: scopes[0], pick: () => {} })], ["TopicTable", h(TopicTable, { d, scope: scopes[0], pick: () => {} })],
  ["CellHeatmap", h(CellHeatmap, { d, pick: () => {} })], ["Maturity", h(Maturity, { d })], ["Sources", h(Sources, { d })], ["Method", h(Method, { d })],
] as [string, React.ReactElement][]) {
  const html = renderToString(h(TooltipProvider, null, el));
  console.log(name.padEnd(40), html.length, "chars", /NaN|undefined|\[object Object\]/.test(html.replace(/<[^>]+>/g, " ")) ? "!! suspicious text" : "ok");
}
// Also a first-party-only / withheld variant
const fp = { ...d, driver: "first_party", demo: false, headline: { ...d.headline, index: null, status: "insufficient", sentence: "Not enough outcome history yet" }, overall: { ...d.overall, status: "insufficient", index: null, lags: [], needs: { weeks: 3, deals: 4 } } };
console.log("Hero (withheld)".padEnd(40), renderToString(h(TooltipProvider, null, h(Hero, { d: fp }))).length, "ok");
console.log("Explore (withheld)".padEnd(40), renderToString(h(TooltipProvider, null, h(Explore, { d: fp, scope: scopes[0], setScope: () => {} }))).length, "ok");
process.exit(0);
