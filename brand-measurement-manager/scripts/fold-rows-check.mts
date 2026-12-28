// The fold control under a list: zero rows tucked away behind "Show N with nothing recorded".
//   node --import tsx scripts/fold-rows-check.mts
import assert from "node:assert/strict";
import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { FoldRows } from "@/components/measure/perf/ui";

const rows = [{ k: "Search", v: 5 }, { k: "Display", v: 0 }, { k: "YouTube", v: 3 }, { k: "Audience Network", v: 0 }];
const html = renderToStaticMarkup(React.createElement(FoldRows<{ k: string; v: number }>, { rows, measure: (r) => r.v, children: (vis) => vis.map((r) => r.k).join("|") }));
assert.ok(html.startsWith("Search|YouTube"), html);
assert.ok(!html.includes("Display"), "zero rows stay folded until asked for");
assert.ok(html.includes("Show 2 with nothing recorded"), html);
const none = renderToStaticMarkup(React.createElement(FoldRows<{ k: string; v: number }>, { rows: rows.filter((r) => r.v), measure: (r) => r.v, children: (vis) => vis.length }));
assert.equal(none, "2", "no control when nothing folds");
console.log("ZERO ROWS FOLD");
