// What the final review found: clients see set-up copy, staff reasons in Overview notes, a donut total that drops refunds,
// and white text on primary fills below AA in dark mode.
//   node --import tsx scripts/review-fixes-check.mts
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ClientCtx, EmptyState } from "@/components/ui/states";
import { NoCampaign } from "@/lib/campaign";
import { groupNote } from "@/components/measure/scorecard";
import { donutParts } from "@/components/ui/charts";
import { showPacing } from "@/components/measure/perf/ui";

const h = React.createElement;
const asClient = (el: React.ReactElement) => renderToStaticMarkup(h(ClientCtx.Provider, { value: true }, el));
const CALM = "Nothing to show for this period yet.";

// 1. An empty state shows a client the calm line, never its set-up body or its button.
const empty = h(EmptyState, { title: "No Search Console queries", body: "Connect Search Console for this site.", action: h("a", { href: "/connect" }, "Connect accounts") });
const c1 = asClient(empty);
assert.ok(c1.includes(CALM), c1);
assert.ok(!c1.includes("Connect") && !c1.includes("/connect"), c1);
// …staff and anything outside the shell keep it as written
assert.ok(renderToStaticMarkup(empty).includes("Connect accounts"));
// …and an empty state the client caused with a filter keeps its own words
const filtered = asClient(h(EmptyState, { title: "No campaign matches", body: "Clear the search or the platform filter.", forClients: true }));
assert.ok(filtered.includes("No campaign matches") && !filtered.includes(CALM), filtered);
// …which covers "Start with a measurement brief" on every client page
const nc = asClient(h(NoCampaign, { what: "SEO achievements" }));
assert.ok(nc.includes(CALM) && !nc.includes("/brief"), nc);

// 1b. Budget pacing with no budget or window in the brief is a staff note and a link to the brief: a client gets no card.
assert.equal(showPacing({ planned: null, pct: null }, true), false);
assert.equal(showPacing({ planned: 500000, pct: null }, true), false);
assert.equal(showPacing({ planned: null, pct: null }, false), true);
assert.equal(showPacing({ planned: 500000, pct: 0 }, true), true);

// 2. An Overview group's note: a client reads only the band's read, never the staff reason; staff never read a reason twice.
const reason = "No available audience size has been entered, so the fill is not computed. Add the platform's audience estimate in the plan.";
assert.equal(groupNote({ band: null, note: reason }, true, []), null);
assert.equal(groupNote({ band: { read: "Fill is on pace." }, note: reason }, true, []), "Fill is on pace.");
assert.equal(groupNote({ band: null, note: reason }, false, [reason]), null);
assert.equal(groupNote({ band: null, note: "Most common way in: organic search." }, false, ["Not measured for this period"]), "Most common way in: organic search.");

// 3. The donut's total is the whole figure, refunds included; only positive slices are drawn.
const parts = donutParts([{ label: "Meta Ads", value: 5000 }, { label: "Google Ads", value: 3000 }, { label: "LinkedIn", value: -400 }, { label: "X", value: 0 }]);
assert.equal(parts.total, 7600);
assert.deepEqual(parts.slices.map((s) => s.label), ["Meta Ads", "Google Ads"]);

// 4. White text on a primary fill passes AA in dark mode, wherever bg-primary is used (buttons, links, chat bubbles),
//    and primary text on the dark card still passes.
const css = readFileSync(new URL("../src/app/globals.css", import.meta.url), "utf8");
const dark = css.slice(css.indexOf(".dark {"));
const hex = (name: string, block: string) => block.match(new RegExp(`--${name}:\\s*(#[0-9a-f]{6})`, "i"))?.[1];
const primary = hex("primary", dark)!, card = hex("card", dark)!;
const fill = css.match(/\.dark \.bg-primary\s*\{[^}]*color-mix\(in oklab, var\(--primary\) (\d+)%, black\)/);
assert.ok(fill, "a dark-mode rule darkens every bg-primary fill");
const lin = (v: number) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
const toLin = (x: string) => [1, 3, 5].map((i) => lin(parseInt(x.slice(i, i + 2), 16) / 255));
const Y = ([r, g, b]: number[]) => 0.2126 * r + 0.7152 * g + 0.0722 * b;
const okMixBlack = (x: string, p: number) => {
  const [r, g, b] = toLin(x);
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b), m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b), s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  const [L, A, B] = [0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s, 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s, 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s].map((v) => v * p);
  const l2 = (L + 0.3963377774 * A + 0.2158037573 * B) ** 3, m2 = (L - 0.1055613458 * A - 0.0638541728 * B) ** 3, s2 = (L - 0.0894841775 * A - 1.291485548 * B) ** 3;
  return [4.0767416621 * l2 - 3.3077115913 * m2 + 0.2309699292 * s2, -1.2684380046 * l2 + 2.6097574011 * m2 - 0.3413193965 * s2, -0.0041960863 * l2 - 0.7034186147 * m2 + 1.707614701 * s2].map((v) => Math.min(1, Math.max(0, v)));
};
const ratio = (a: number, b: number) => (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
const onFill = ratio(1, Y(okMixBlack(primary, +fill![1] / 100)));
const asText = ratio(Y(toLin(primary)), Y(toLin(card)));
assert.ok(onFill >= 4.5, `white on the dark primary fill: ${onFill.toFixed(2)}:1`);
assert.ok(asText >= 4.5, `primary text on the dark card: ${asText.toFixed(2)}:1`);

console.log("CLIENTS SEE CALM LINES, NOTES SAY THINGS ONCE, TOTALS ARE WHOLE, PRIMARY FILLS PASS AA");
