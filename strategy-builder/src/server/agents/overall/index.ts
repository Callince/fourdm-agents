import "server-only";
import type { Block } from "@/lib/strategy";
import { DISCIPLINES as CATALOGUE } from "@/lib/strategy";
import { AGENT_META, type Action, type AgentCtx, type AgentKey, type AgentResult } from "../types";
import { asArr, fitMarkdown, mdTable, periodFacts, STYLE } from "../shared";
import { kpi, nf } from "../kit";
import { buildDossier } from "../dossier";
import { missingSections, parseActions } from "../strategy";

const SECTIONS = [
  { h: "Executive summary", what: "One page a chief executive reads and nothing else: where the brand stands (score, rank, the two facts that matter), the single strategic bet, the three things that will be different in twelve months, and what it takes." },
  { h: "Where we stand", what: "The situation in brief — brand, competition, category — with the measured figures. Per brand for a group brief, in a table: Brand · Score · Rank · Strongest · Weakest · The one-line diagnosis." },
  { h: "The strategic proposition", what: "What this period is for, in one paragraph, and the bet it makes. The position the brand takes and why it wins against the named competitors." },
  { h: "Audience and the customer journey", what: "The priority audience buckets, then the journey table: Stage · What the customer is doing and asking · Where they are · What we put in front of them · The asset required · The metric · The hand-off to the next stage. Be most specific at the joins between stages." },
  { h: "The strategy on one page", what: "Table with one row per discipline (brand, technical, SEO, social, content, narrative, PR, design, creative): The objective · The core move · The proof point at 90 days · The KPI and target. Then two paragraphs on how the disciplines reinforce each other." },
  { h: "Brand by brand", what: "For a group brief: one sub-section per brand with its role in the group, its position, its priority moves and its targets — each brand treated as its own business. For a single brand: by product line or priority market." },
  { h: "The group-level strategy", what: "For a group brief: the corporate story, how the brands are architected relative to each other (which leads, which flanks, where they must not overlap), shared platforms and capabilities, and what is done once at group level. For a single brand: the masterbrand logic and any sub-brand or range architecture." },
  { h: "The winning plays", what: "The few decisive plays, in priority order, with why each wins and its proof points." },
  { h: "The phased roadmap", what: "Quarter by quarter across the whole period. Table: Quarter · Objective · Workstreams · What is produced · Owner discipline · Depends on · Success metric with its target. Then the first 90 days week by week in a second table." },
  { h: "The measurement framework", what: "Table: Objective · Metric · Baseline today (measured, or [data needed — source]) · Target · Source of truth · Review cadence. Awareness, engagement, conversion and reputation measured separately, each with its leading indicator." },
  { h: "Resources and capability", what: "What the team must be able to do, what it cannot do today on the evidence, and what has to be hired, trained or outsourced. Effort by discipline in a table (people or days per month) — mark these as planning assumptions." },
  { h: "Risks and what would break this", what: "The three or four things that would derail the period, the early warning for each, and the contingency." },
  { h: "What we are not doing", what: "The channels, positions and tactics deliberately excluded, and why. A strategy with no exclusions has not been decided." },
  { h: "What we could not measure", what: "The gaps in the evidence (platforms not read, data not available) and what would close each — so the client knows exactly how far the evidence goes." },
  { h: "Action plan", what: "The 20–30 actions that matter most across every discipline, as ONE table and nothing else in this section, with exactly these columns: # | Brand | Action | Owner | When | KPI | Target | Priority." },
];

const SYS = (ctx: AgentCtx) => {
  const c = ctx.campaign, p = periodFacts(c);
  return `${STYLE}

You are the chief strategy officer bringing every strategy document for ${c.brand} into ONE consolidated strategy${c.is_group ? ` for a group of ${c.brands.length} brands (${c.brands.map((b) => b.name).join(", ")}) — each brand analysed as its own brand and then consolidated at group / corporate level` : ""}, for ${c.geography || "the market in the brief"}, ${p.start ?? ""} to ${p.end ?? ""}.
The strategy documents below are decided work by specialist strategists; the research dossier is the evidence. Your job is to make them one coherent, prioritised, board-ready strategy: resolve contradictions (say how you resolved them), cut what does not serve the central bet, and keep every number exactly as measured.
It must read as the best strategy document this client has received: comprehensive, accurate, original, achievable, and plainly written.

RULES
- Every section listed in the task appears as its own "## " heading with exactly the heading text given, in order.
- Use only figures from the dossier and the strategy documents. Where a figure is needed and missing, write [data needed — source]. Targets are recommendations and are called targets.
- No recommendation without owner, metric, target and timing. Tables for anything comparative. No preamble before the first heading and no closing summary after the last.`;
};

export async function run(ctx: AgentCtx): Promise<AgentResult> {
  const c = ctx.campaign;
  const ds = buildDossier(ctx);
  if (!ds.has.brand) {
    return { output: { sections: [], missing: SECTIONS.map((x) => x.h), actions: [], disciplines: [], display: [{ type: "note", tone: "warn", text: "Brand understanding has not produced a result yet, so there is nothing to consolidate. Re-run Brand understanding and the strategy builders first." }], coverage: { sources: [], gaps: ["Brand understanding has no result."] } },
      markdown: `# Overall strategy — ${c.brand}\n\n_Brand understanding has not produced a result yet, so there is nothing to consolidate._\n`, mode: "rules" };
  }
  const keys = (Object.keys(AGENT_META) as AgentKey[]).filter((k) => k.startsWith("s_"));
  const done = keys.filter((k) => ctx.prior[k]?.mode === "llm" && ctx.prior[k]?.markdown);
  const allActions = keys.flatMap((k) => asArr(ctx.prior[k]?.output?.actions) as Action[]);
  const head = `# Overall strategy — ${c.brand}\n\n`;
  if (!done.length) {
    return { output: { sections: [], missing: SECTIONS.map((s) => s.h), actions: allActions, disciplines: [], display: [{ type: "note", tone: "warn", text: "No strategy builder has produced a document (no model was available), so there is nothing to consolidate yet." }], coverage: { sources: [], gaps: ["No strategy documents to consolidate."] } },
      markdown: `${head}_No strategy builder has produced a document yet, so there is nothing to consolidate. Add a model key in Settings and run the builder again._\n`, mode: "rules" };
  }
  // Each document in a length that keeps the whole set inside one prompt: decisions and tables first.
  const each = Math.floor(120_000 / done.length);
  const docs = done.map((k) => { const body = ctx.prior[k]!.markdown.replace(/^# .*\n+/, ""); return `### ${AGENT_META[k].label.toUpperCase()}\n${fitMarkdown(body, each)}`; }).join("\n\n");
  const gaps = [...new Set(ds.brands.flatMap((b) => b.gaps).concat(asArr(ctx.prior.competitors?.output?.coverage && (ctx.prior.competitors.output.coverage as { gaps?: string[] }).gaps).map(String), asArr(ctx.prior.category?.output?.coverage && (ctx.prior.category.output.coverage as { gaps?: string[] }).gaps).map(String)))].slice(0, 25);
  const prompt = (only?: string[]) => `STRATEGY DOCUMENTS (${done.length} of ${keys.length} disciplines${done.length < keys.length ? `; not written: ${keys.filter((k) => !done.includes(k)).map((k) => AGENT_META[k].label).join(", ")}` : ""}):\n${docs}\n\n` +
    `EVIDENCE GAPS RECORDED BY THE RESEARCH AGENTS:\n${gaps.map((g) => `- ${g}`).join("\n") || "- none recorded"}\n\n` +
    `TASK — write ${only ? "ONLY these sections of the overall strategy (the rest is already written)" : "the overall strategy"} in GitHub-flavoured markdown. Start directly with the first "## " heading.\n\nSECTIONS, in this order:\n` +
    (only ? SECTIONS.filter((s) => only.includes(s.h)) : SECTIONS).map((s, i) => `${i + 1}. ## ${s.h}\n   ${s.what}`).join("\n") + `\n\nLength: ${only ? "200–600 words per section" : "4,000–6,500 words"}. Write the final document.`;
  ctx.log(`Consolidating ${done.length} strategy documents and ${allActions.length} actions into one strategy`);
  let r = await ctx.llm({ system: SYS(ctx), prompt: prompt(), cache: ds.text });
  if (!r?.text) {
    const md = `${head}_The consolidating model was not available. The ${done.length} strategy documents stand on their own; their combined action plan is below._\n\n## Action plan\n\n${mdTable(["#", "Brand", "Action", "Owner", "When", "KPI", "Target", "Priority"], allActions.filter((a) => a.priority === 1).slice(0, 40).map((a) => [a.id, a.brand, a.title, a.owner, a.when, a.kpi, a.target, a.priority]))}`;
    return { output: { sections: [], missing: SECTIONS.map((s) => s.h), actions: allActions, disciplines: done, display: [{ type: "note", tone: "warn", text: "The consolidating model was not available — the strategy documents stand on their own and their priority-1 actions are listed." }], coverage: { sources: done.map((k) => AGENT_META[k].label), gaps } }, markdown: md, mode: "rules" };
  }
  let md = r.text.replace(/^```(?:markdown)?\n|\n```\s*$/g, "").trim();
  for (let pass = 0; pass < 2; pass++) {
    const missing = missingSections(md, SECTIONS);
    if (!missing.length) break;
    ctx.log(`${missing.length} section(s) missing from the draft — writing them`);
    if (r.truncated) md = md.replace(/\n[^\n]*$/, "");
    const more = await ctx.llm({ system: SYS(ctx), cache: ds.text, prompt: `${prompt(missing)}\n\nALREADY WRITTEN (for continuity — do not repeat it):\n${md.slice(-7000)}` });
    if (!more?.text) break;
    r = more;
    const add = more.text.replace(/^```(?:markdown)?\n|\n```\s*$/g, "").trim();
    const ap = md.search(/^##\s+.*action plan.*$/im);
    md = ap >= 0 && !/^##\s+.*action plan/im.test(add) ? `${md.slice(0, ap).trim()}\n\n${add}\n\n${md.slice(ap)}` : `${md}\n\n${add}`;
  }
  const missing = missingSections(md, SECTIONS);
  const top = parseActions(md, "O", "overall");
  const byDisc = CATALOGUE.map((d) => ({ discipline: d.short, key: d.key, actions: allActions.filter((a) => a.discipline === d.key).length, p1: allActions.filter((a) => a.discipline === d.key && a.priority === 1).length, written: done.includes(d.key as AgentKey) }));
  const display: Block[] = [
    { type: "kpis", items: [kpi("Strategy documents consolidated", `${done.length} of ${keys.length}`, undefined, done.length === keys.length ? "good" : "warn"), kpi("Sections written", `${SECTIONS.length - missing.length} of ${SECTIONS.length}`, missing.length ? `missing: ${missing.join("; ")}` : "all present", missing.length ? "warn" : "good"),
      kpi("Priority actions in the plan", String(top.length)), kpi("Actions across all disciplines", String(allActions.length), `${allActions.filter((a) => a.priority === 1).length} priority 1`), kpi("Length", `${nf((md.match(/\S+/g) ?? []).length)} words`), kpi("Brands", String(c.brands.length), c.is_group ? "consolidated at group level" : undefined) ] },
    { type: "chart", title: "Actions by discipline", spec: { type: "bar", data: byDisc.filter((x) => x.actions).map((x) => ({ discipline: x.discipline, actions: x.actions, priority_1: x.p1 })), x: "discipline", series: [{ key: "actions", label: "Actions" }, { key: "priority_1", label: "Priority 1" }] } },
  ];
  if (top.length) display.push({ type: "table", title: "The consolidated action plan", columns: ["#", "Brand", "Action", "Owner", "When", "KPI", "Target", "Priority"], rows: top.map((a) => [a.id, a.brand, a.title, a.owner, a.when, a.kpi, a.target, a.priority]) });
  if (gaps.length) display.push({ type: "list", title: "What could not be measured", items: gaps.slice(0, 12), tone: "warn" });
  return { output: { sections: [...md.matchAll(/^##\s+(.+)$/gm)].map((m) => m[1].trim()), missing, actions: top, all_actions: allActions, disciplines: done, by_discipline: byDisc, display, coverage: { sources: [...done.map((k) => AGENT_META[k].label), ...(ds.firstParty.length ? [`First-party data: ${ds.firstParty.map((s) => s.label).join(", ")}`] : [])], gaps } }, markdown: head + md + "\n", mode: "llm" };
}
