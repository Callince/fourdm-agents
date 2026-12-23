import "server-only";
import type { Block } from "@/lib/strategy";
import { pointersFor } from "../../algo";
import { AGENT_META, type Action, type AgentCtx, type AgentKey, type AgentModule, type AgentResult } from "../types";
import { asArr, asStr, fitMarkdown, obj, periodFacts, STYLE } from "../shared";
import { kpi, nf, socialBlocks, techBlocks } from "../kit";
import { scoreBlocks, type Scored } from "../metrics";
import { buildDossier } from "../dossier";
import { summaryBlocks } from "../../connect/summary";
import { DISCIPLINES, type Discipline } from "./config";

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

/** Which required sections a document carries (matched on its H2 headings, tolerant of numbering and small rewording). */
export function missingSections(md: string, sections: { h: string }[]): string[] {
  const heads = [...md.matchAll(/^##\s+(.+)$/gm)].map((m) => norm(m[1].replace(/^[\dA-Z]{1,2}[.)]\s+/, "")));
  return sections.filter((s) => {
    const want = norm(s.h), key = want.split(" ").filter((w) => w.length > 3).slice(0, 3);
    return !heads.some((h) => h.includes(want) || want.includes(h) || (key.length >= 2 && key.every((w) => h.includes(w))));
  }).map((s) => s.h);
}

/** The "Action plan" table → structured actions. */
export function parseActions(md: string, code: string, discipline: string): Action[] {
  const i = md.search(/^##\s+.*action plan.*$/im);
  if (i < 0) return [];
  const rows = md.slice(i).split("\n").slice(1).filter((l) => l.trim().startsWith("|"));
  const out: Action[] = [];
  let cols: string[] = [];
  for (const l of rows) {
    const cells = l.trim().replace(/^\||\|$/g, "").split("|").map((x) => x.trim());
    if (cells.every((x) => /^:?-{2,}:?$/.test(x))) continue;
    if (!cols.length) { cols = cells.map((x) => norm(x)); continue; }
    const get = (name: string) => { const k = cols.findIndex((x) => x.startsWith(name)); return k >= 0 ? (cells[k] ?? "").replace(/\*\*/g, "") : ""; };
    const title = get("action");
    if (!title) continue;
    const p = Number((get("priority").match(/[123]/) ?? ["2"])[0]) as 1 | 2 | 3;
    out.push({ id: `${code}-${String(out.length + 1).padStart(2, "0")}`, discipline, brand: get("brand"), title: title.slice(0, 400), detail: "", owner: get("owner").slice(0, 80), when: get("when").slice(0, 60), kpi: get("kpi").slice(0, 160), target: get("target").slice(0, 160), priority: p });
    if (out.length >= 40) break;
  }
  return out;
}

const words = (s: string) => (s.match(/\S+/g) ?? []).length;

function system(d: Discipline, ctx: AgentCtx): string {
  const c = ctx.campaign, p = periodFacts(c);
  return `${STYLE}

You are ${d.persona}. You are writing the ${d.title.toUpperCase()} for ${c.brand}${c.is_group ? ` — a group of ${c.brands.length} brands (${c.brands.map((b) => b.name).join(", ")}); each brand is treated as its own brand and then brought together at group level` : ""}, for ${c.geography || "the market in the brief"}, covering ${p.start ?? "the start"} to ${p.end ?? "the end"} of the strategy period.

The benchmark you are held to: a document a senior strategist at a leading agency would sign — comprehensive, specific to this brand, original, achievable, and written so that the client's board trusts it and a junior on the team can act on it without asking a question.

DEPTH CONTRACT
- Every section listed in the task must appear as its own "## " heading, with exactly the heading text given, in the order given. A section that does not apply is still present, with the reason.
- No recommendation without a handle: the specific action, who does it, the metric it moves, the target, and the month or quarter it lands in. Targets are your recommendations — set them from the measured baselines and say they are targets.
- Quantify from the dossier wherever a quantity exists. Where a figure is needed and is not there, write [data needed — the source that would supply it]. An invented figure fails the whole document.
- Tables for anything comparative. Sub-headings ("### ") inside long sections. No preamble before the first heading, no closing summary after the last.
- ${d.rules}
- Follow the platform rules supplied with the task: cite a rule's id in square brackets where a recommendation depends on it.
- The app only recommends; people carry the work out.`;
}

function task(d: Discipline, ctx: AgentCtx, pointers: { text: string; count: number }, earlier: string, only?: string[]): string {
  const secs = only ? d.sections.filter((s) => only.includes(s.h)) : d.sections;
  return `${earlier ? `EARLIER STRATEGY DOCUMENTS (decided — build on them, do not contradict them; say so where you depart and why):\n${earlier}\n\n` : ""}` +
    `${pointers.count ? `PLATFORM RULES for this discipline, from the algorithm knowledge base (${pointers.count} pointers; "inferred" = observed in practice, not stated by the platform):\n${pointers.text}\n\n` : ""}` +
    `TASK — write ${only ? `ONLY these sections of the ${d.title} (the rest is already written)` : `the ${d.title}`} in GitHub-flavoured markdown. Start directly with the first "## " heading.\n\nSECTIONS, in this order:\n` +
    secs.map((s, i) => `${i + 1}. ## ${s.h}\n   ${s.what}`).join("\n") +
    `\n\nLength: as long as the content needs — typically ${only ? "200–500 words per section" : "2,500–4,500 words in all"}. Write the final document, not notes about it.`;
}

/** The earlier strategy documents a builder reads: their decisions in short, not the whole text. */
function earlierDocs(ctx: AgentCtx, keys: AgentKey[], each: number): string {
  const out: string[] = [];
  for (const k of keys) {
    const md = ctx.prior[k]?.markdown;
    if (!md || ctx.prior[k]?.mode !== "llm") continue;
    const body = md.replace(/^# .*\n+/, "");
    out.push(`### ${AGENT_META[k].label}\n${fitMarkdown(body, each)}`);
  }
  return out.join("\n\n");
}

function dataBlocks(d: Discipline, ctx: AgentCtx, ds: ReturnType<typeof buildDossier>): Block[] {
  const out: Block[] = [];
  const scores = asArr(ctx.prior.competitors?.output?.scores) as Scored[];
  if (d.key === "s_brand") for (const b of ds.brands) {
    const s = scores.find((x) => x.name === b.name) ?? ds.audits.find((a) => a.name === b.name)?.score;
    if (s) out.push(...scoreBlocks(`${b.name} — current brand score`, s, scores.length ? "Scored against the competitive set." : "Scored against fixed reference ranges."));
  }
  if (d.key === "s_technical") {
    for (const b of ds.brands) out.push(...techBlocks(b.name, b.scan));
    const rows = [...ds.brands.map((b) => ({ name: `${b.name} ★`, tech: b.scan.tech?.score ?? null, speed: b.pagespeed?.mobile?.performance ?? null })), ...ds.rivals.map((r) => ({ name: r.name, tech: r.scan?.tech?.score ?? null, speed: r.pagespeed?.mobile?.performance ?? null }))].filter((r) => r.tech != null);
    if (rows.length > 1) out.push({ type: "chart", title: "Technical health — the brand against the set", note: "Share of crawl checks passed (a warning counts half).", spec: { type: "hbar", data: rows.sort((a, b) => (b.tech ?? 0) - (a.tech ?? 0)).map((r) => ({ name: r.name, score: r.tech })), x: "name", series: [{ key: "score", label: "Technical score /100" }] } });
  }
  if (d.key === "s_social") out.push(...socialBlocks("Social accounts read — the brand and its competitors", [...ds.brands.flatMap((b) => b.social.accounts), ...ds.rivals.flatMap((r) => r.accounts)].sort((a, b) => a.platform.localeCompare(b.platform) || (b.followers ?? 0) - (a.followers ?? 0))));
  if (d.key === "s_narrative" || d.key === "s_content") {
    const cloud = asArr(ctx.prior.category?.output?.cloud).map(obj).map((w) => ({ text: asStr(w.text), weight: Number(w.weight) || 0 })).filter((w) => w.text);
    if (cloud.length) out.push({ type: "cloud", title: "The category's vocabulary", words: cloud.slice(0, 50) });
    const dist = obj(ctx.prior.competitors?.output?.distinctive);
    const rows = Object.entries(dist).map(([k, v]) => [k, asArr(v).slice(0, 8).join(", ")] as (string | number | null)[]).filter((r) => r[1]);
    if (rows.length) out.push({ type: "table", title: "Words only each brand uses", note: "Terms most characteristic of each site's copy against the other sites read.", columns: ["Brand", "Distinctive terms"], rows });
  }
  if (d.key === "s_seo" || d.key === "s_social") for (const s of ds.firstParty.filter((x) => (d.key === "s_seo" ? x.kind === "search" || x.kind === "analytics" : x.kind === "social"))) {
    const [kpis, ...rest] = summaryBlocks(s);
    out.push({ type: "note", tone: "info", text: `${s.label} — the brand's own data (${s.accounts.join(", ")}), pulled ${s.pulled_at.slice(0, 10)}.` }, kpis, ...rest.filter((b) => b.type === "chart"), ...rest.filter((b) => b.type === "table").slice(1, 3));
  }
  if (d.key === "s_pr") {
    const v = asArr(obj(ctx.prior.category?.output?.news).brand_voice).map(obj).filter((x) => Number(x.articles_12m) > 0);
    if (v.length) out.push({ type: "chart", title: "Share of news voice — last 12 months", spec: { type: "hbar", data: v.map((x) => ({ name: asStr(x.brand), articles: Number(x.articles_12m) })), x: "name", series: [{ key: "articles", label: "Articles" }] } });
  }
  return out;
}

async function runDiscipline(d: Discipline, ctx: AgentCtx): Promise<AgentResult> {
  const c = ctx.campaign;
  const ds = buildDossier(ctx);
  if (!ds.has.brand) {
    // Never a failure: say plainly what is missing and what to do, so the rest of the run carries on.
    return { output: { discipline: d.key, title: d.title, sections: [], missing: d.sections.map((x) => x.h), actions: [], display: [{ type: "note", tone: "warn", text: "Brand understanding has not produced a result yet, so this strategy has nothing to be built on. Re-run Brand understanding, then this agent." }], coverage: { sources: [], gaps: ["Brand understanding has no result."] } },
      markdown: `# ${d.title} — ${c.brand}\n\n_Brand understanding has not produced a result yet, so this strategy has nothing to be built on. Re-run Brand understanding, then this agent._\n`, mode: "rules" };
  }
  const active = [...new Set(ds.brands.flatMap((b) => b.social.accounts.map((a) => a.platform)))];
  const pointers = await pointersFor(d.pointers.discipline, { assets: d.pointers.assets, platforms: active.map((p) => (p === "x" ? "x" : p)), max: d.pointers.max }).catch(() => ({ text: "", count: 0, platforms: [] as string[] }));
  ctx.log(`Research dossier: ${nf(Math.round(ds.text.length / 4))} tokens (shared by every strategy builder, cached after the first). Algorithm pointers for ${d.title.toLowerCase()}: ${pointers.count} from the database.`);
  ctx.log(ds.firstParty.length ? `First-party data in the dossier: ${ds.firstParty.map((s) => `${s.label} (pulled ${s.pulled_at.slice(0, 10)})`).join(", ")}.` : "No first-party data in the dossier — connect GA4, Search Console or ad accounts on the First-party data page to include it.");
  const earlier = earlierDocs(ctx, d.reads, d.key === "s_winner" ? 5500 : 9000);
  const blocks = dataBlocks(d, ctx, ds);
  const head = `# ${d.title} — ${c.brand}\n\n`;

  let r = await ctx.llm({ system: system(d, ctx), prompt: task(d, ctx, pointers, earlier), cache: ds.text });
  if (!r?.text) {
    const md = `${head}_No model was available for this step, so the strategy itself is not written. The measured inputs it would be built on are in the research agents' documents (brand understanding, audit, competitive track, category tracker). Add a model key in Settings and run this agent again._\n`;
    return { output: { discipline: d.key, title: d.title, sections: [], missing: d.sections.map((s) => s.h), actions: [], display: [{ type: "note", tone: "warn", text: "No model was available, so this strategy is not written. Add an Anthropic or OpenRouter key in Settings and run this agent again." }, ...blocks], coverage: { sources: [], gaps: ["No model key — strategy not written."] } }, markdown: md, mode: "rules" };
  }
  let md = r.text.replace(/^```(?:markdown)?\n|\n```\s*$/g, "").trim();
  // A reply that stopped early, or left a section out, is completed — only the missing sections are asked for.
  for (let pass = 0; pass < 2; pass++) {
    const missing = missingSections(md, d.sections);
    if (!missing.length) break;
    ctx.log(`${missing.length} section(s) missing from the draft (${missing.slice(0, 4).join("; ")}${missing.length > 4 ? "…" : ""}) — writing them`);
    if (r.truncated) md = md.replace(/\n[^\n]*$/, ""); // drop the line that was cut mid-way
    const more = await ctx.llm({ system: system(d, ctx), cache: ds.text, prompt: `${task(d, ctx, pointers, earlier, missing)}\n\nALREADY WRITTEN (for continuity — do not repeat it):\n${md.slice(-6000)}` });
    if (!more?.text) break;
    r = more;
    const add = more.text.replace(/^```(?:markdown)?\n|\n```\s*$/g, "").trim();
    // keep the document's order: the action plan stays last
    const ap = md.search(/^##\s+.*action plan.*$/im);
    md = ap >= 0 && !/^##\s+.*action plan/im.test(add) ? `${md.slice(0, ap).trim()}\n\n${add}\n\n${md.slice(ap)}` : `${md}\n\n${add}`;
  }
  const missing = missingSections(md, d.sections);
  const actions = parseActions(md, d.code, d.key);
  const secs = [...md.matchAll(/^##\s+(.+)$/gm)].map((m) => m[1].trim());
  const display: Block[] = [
    { type: "kpis", items: [kpi("Sections written", `${d.sections.length - missing.length} of ${d.sections.length}`, missing.length ? `missing: ${missing.join("; ")}` : "all required sections present", missing.length ? "warn" : "good"), kpi("Actions", String(actions.length), `${actions.filter((a) => a.priority === 1).length} priority 1`),
      kpi("Length", `${nf(words(md))} words`), kpi("Algorithm pointers applied", String(pointers.count), "read from the database"), kpi("Built on", d.reads.filter((k) => ctx.prior[k]?.mode === "llm").map((k) => AGENT_META[k].label).join(", ") || "the research dossier") ] },
    ...blocks,
  ];
  if (actions.length) display.push({ type: "table", title: "Action plan", columns: ["#", "Brand", "Action", "Owner", "When", "KPI", "Target", "Priority"], rows: actions.map((a) => [a.id, a.brand, a.title, a.owner, a.when, a.kpi, a.target, a.priority]) });
  if (missing.length) display.push({ type: "note", tone: "warn", text: `These required sections are missing from the document: ${missing.join("; ")}. Run this agent again to rewrite it.` });
  return { output: { discipline: d.key, title: d.title, sections: secs, missing, actions, words: words(md), pointers_applied: pointers.count, display,
    coverage: { sources: ["Research dossier (brand understanding, audit, competitive track, category tracker)", ...(ds.firstParty.length ? [`First-party data: ${ds.firstParty.map((s) => s.label).join(", ")}`] : []), `Algorithm knowledge base: ${pointers.count} pointers`], gaps: [...(ds.has.audit ? [] : ["The brand audit was not available."]), ...(ds.has.competitors ? [] : ["No competitor data was available."]), ...(ds.has.category ? [] : ["The category tracker was not available."])] } },
    markdown: head + md + "\n", mode: "llm" };
}

export function builder(key: string): AgentModule {
  const d = DISCIPLINES[key];
  if (!d) throw new Error(`Unknown strategy builder ${key}`);
  return { run: (ctx) => runDiscipline(d, ctx) };
}
