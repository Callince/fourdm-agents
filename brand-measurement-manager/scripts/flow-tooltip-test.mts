// The website-movement flow chart's hover popup. Recharts copies the Tooltip `content` element and overwrites
// `active`, `payload` and `label` with its own values; the popup must still name pages and not crash ("r is not a function").
// No database, model or network. A client component needs the browser build of React, so under react-server this re-runs itself without it.
//   bash scripts/fixer-test.sh scripts/flow-tooltip-test.mts
import { spawnSync } from "node:child_process";

if (process.execArgv.some((a) => a.includes("react-server"))) {
  const r = spawnSync(process.execPath, ["--import", "tsx", ...process.argv.slice(1)], { stdio: "inherit", env: process.env });
  process.exit(r.status ?? 1);
}

const React = await import("react");
const { renderToStaticMarkup } = await import("react-dom/server");
const { Tooltip } = await import("recharts");
const { FlowSankey } = await import("@/components/measure/site/ui");
type FlowView = import("@/components/measure/site/types").FlowView;

let failed = 0;
const ok = (cond: unknown, what: string, detail = "") => { if (!cond) failed++; console.log(`${cond ? "  ok  " : " FAIL "} ${what}${detail ? ` — ${detail}` : ""}`); };

const view = {
  nodes: [
    { id: "a", name: "/home", depth: 1, sessions: 100, conversions: 2, kind: "page" },
    { id: "b", name: "(exit)", depth: 2, sessions: 60, conversions: 0, kind: "exit" },
  ],
  links: [{ source: 0, target: 1, value: 60, conversions: 0 }],
} as unknown as FlowView;

// Find the <Tooltip content={…}/> that FlowSankey hands to Recharts.
type TipEl = React.ReactElement<{ content: React.ReactElement }>;
function findTooltip(node: unknown): TipEl | null {
  if (Array.isArray(node)) return node.map(findTooltip).find(Boolean) ?? null;
  if (!React.isValidElement(node)) return null;
  if (node.type === Tooltip) return node as TipEl;
  return findTooltip((node.props as { children?: unknown }).children);
}

// Draw the popup exactly as Recharts does: clone the content element with Recharts' own props on top.
function hover(payload: unknown[], label: unknown): string {
  function Probe() {
    const tree = (FlowSankey as (p: { view: FlowView; byType: boolean }) => React.ReactNode)({ view, byType: false });
    const tip = findTooltip(tree);
    if (!tip) throw new Error("FlowSankey has no Tooltip");
    return React.cloneElement(tip.props.content, { active: true, payload, label } as never);
  }
  return renderToStaticMarkup(React.createElement(Probe)).replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
}

const link = [{ name: "/home - (exit)", value: 60, payload: { source: { name: "/home" }, target: { name: "(exit)" } } }];
const node = [{ name: "(exit)", value: 60, payload: { name: "(exit)" } }];

for (const label of [undefined, "", "0"]) {
  let text = "", err = "";
  try { text = hover(link, label); } catch (e) { err = String((e as Error).message); }
  ok(!err && text.includes("/home → Exit") && text.includes("60 sessions"), `hovering a link (Recharts label ${JSON.stringify(label)}) names both ends`, err || text);
  text = ""; err = "";
  try { text = hover(node, label); } catch (e) { err = String((e as Error).message); }
  ok(!err && text.includes("Exit") && !text.includes("(exit)"), `hovering a page block (Recharts label ${JSON.stringify(label)}) shows the readable name`, err || text);
}

console.log(failed ? `\n${failed} check(s) failed` : "\nall checks passed");
process.exit(failed ? 1 : 0);
