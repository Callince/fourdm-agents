import "server-only";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DISCIPLINES } from "@/lib/strategy";
import type { Campaign } from "../campaigns";
import { tx } from "../db";
import { unprocessable } from "../http";
import { runPy } from "../py";
import { asArr, asNum, asStr, obj } from "../agents/shared";
import { AGENT_META, AGENT_ORDER, type Action, type AgentKey } from "../agents/types";

export const REPORTS = {
  "strategy.docx": { label: "Full strategy (.docx)", what: "The overall strategy, every strategy builder's document and the research appendix", kind: "docx", type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", name: "strategy", scope: "all" },
  "overall.docx": { label: "Overall strategy only (.docx)", what: "The consolidated strategy on its own", kind: "docx", type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", name: "overall-strategy", scope: "overall" },
  "presentation.pptx": { label: "Presentation (.pptx)", what: "The overall strategy and the strategy builders as slides", kind: "pptx", type: "application/vnd.openxmlformats-officedocument.presentationml.presentation", name: "strategy-presentation", scope: "strategy" },
  "actions.xlsx": { label: "Action plan and data (.xlsx)", what: "Every action by discipline, brand scores, the social league and the competitive set", kind: "xlsx", type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", name: "strategy-action-plan", scope: "all" },
} as const;
export type ReportKey = keyof typeof REPORTS;
export const isReportKey = (k: string): k is ReportKey => k in REPORTS;

type Row = { agent: AgentKey; status: string; markdown: string | null; output: Record<string, unknown> | null; mode: string | null; model: string | null; finished_at: string | null; cost_usd: number | null; ms: number | null };
export const agentDocs = (tenantId: string, campaignId: string) =>
  tx([tenantId], (q) => q.q<Row>(`select agent, status, markdown, output, mode, model, finished_at, cost_usd, ms from agent_runs where campaign_id = $1`, [campaignId]));

const ORDER_FOR_REPORT: AgentKey[] = ["overall", "s_winner", "s_brand", "s_narrative", "s_creative", "s_social", "s_content", "s_seo", "s_pr", "s_design", "s_technical", "brand", "audit", "competitors", "category", "algorithms"];

/** Every action from every strategy builder, with its discipline's name. */
export function allActions(rows: Row[]): (Action & { discipline_label: string })[] {
  const label = new Map<string, string>([...DISCIPLINES.map((d) => [d.key, d.label] as [string, string]), ["overall", "Overall strategy"]]);
  return AGENT_ORDER.filter((k) => k.startsWith("s_") || k === "overall").flatMap((k) => (asArr(rows.find((r) => r.agent === k && r.status === "done")?.output?.actions) as Action[]).map((a) => ({ ...a, discipline_label: label.get(a.discipline) ?? a.discipline })));
}

export async function exportReport(tenantId: string, c: Campaign, key: ReportKey): Promise<{ bytes: Buffer; filename: string; contentType: string }> {
  const def = REPORTS[key];
  const rows = (await agentDocs(tenantId, c.id)).filter((r) => r.status === "done");
  if (!rows.length) throw unprocessable("There is nothing to export yet", "Run the strategy builder first.");
  const pick = (k: AgentKey) => (def.scope === "overall" ? k === "overall" : def.scope === "strategy" ? k === "overall" || k.startsWith("s_") : k !== "algorithms" || def.kind === "docx");
  const docs = ORDER_FOR_REPORT.filter(pick).map((k) => rows.find((r) => r.agent === k)).filter((r): r is Row => !!r?.markdown?.trim())
    // the algorithm pointers run to hundreds of lines: the Word file carries the summary, the app carries the rest
    .map((r) => ({ key: r.agent, label: AGENT_META[r.agent].label, group: AGENT_META[r.agent].group, markdown: r.agent === "algorithms" ? r.markdown!.split("\n## ")[0] : r.markdown! }));
  if (def.scope === "overall" && !rows.some((r) => r.agent === "overall" && r.mode === "llm")) throw unprocessable("The overall strategy has not been written yet", "Run the builder through to the end with a model key in Settings.");
  if (def.kind !== "xlsx" && !docs.length) throw unprocessable(`${def.label} has nothing to show yet`, def.scope === "overall" ? "The overall strategy has not been written — run the builder through to the end." : "Run the strategy builder first.");
  const comp = obj(rows.find((r) => r.agent === "competitors")?.output), aud = obj(rows.find((r) => r.agent === "audit")?.output), brand = obj(rows.find((r) => r.agent === "brand")?.output);
  const scores: Record<string, unknown>[] = asArr(comp.scores).length ? asArr(comp.scores).map(obj) : asArr(aud.brands).map((b) => ({ ...obj(obj(b).score), tier: "brand", is_brand: true }));
  const accounts = [...asArr(brand.brands).flatMap((b) => asArr(obj(obj(b).social).accounts)), ...asArr(comp.competitors).flatMap((x) => asArr(obj(x).accounts))].map(obj);
  const tables = [
    { sheet: "Brand scores", columns: ["Rank", "Brand", "Tier", "The brief's brand", "Score /100", "Measured share of weight", "Strongest", "Weakest"],
      rows: [...scores].sort((a, b) => (asNum(b.score) ?? -1) - (asNum(a.score) ?? -1)).map((s) => [asNum(s.rank), asStr(s.name), asStr(s.tier), s.is_brand ? "yes" : "", asNum(s.score), asNum(s.coverage), asArr(s.strongest).join(", "), asArr(s.weakest).join(", ")]) },
    { sheet: "Score detail", columns: ["Brand", "Dimension", "Weight", "Score", "Metric", "Value", "Metric score", "Basis"],
      rows: scores.flatMap((s) => asArr(s.dimensions).map(obj).flatMap((d) => (asArr(d.metrics).length ? asArr(d.metrics).map(obj).map((m) => [asStr(s.name), asStr(d.dimension), asNum(d.weight), asNum(d.score), asStr(m.metric), asNum(m.value), asNum(m.score), asStr(m.basis)]) : [[asStr(s.name), asStr(d.dimension), asNum(d.weight), null, "not measured", null, null, ""]]))) },
    { sheet: "Social accounts", columns: ["Brand", "The brief's brand", "Platform", "Followers", "Posts read", "Posts per week", "Median interactions", "Engagement rate", "Avg views", "Last post", "Profile"],
      rows: accounts.map((a) => [asStr(a.brand), a.is_brand ? "yes" : "", asStr(a.platform), asNum(a.followers), asNum(a.posts_sampled), asNum(a.posts_per_week), asNum(a.median_interactions), asNum(a.engagement_rate), asNum(a.avg_views), asStr(a.last_post), asStr(a.url)]) },
    { sheet: "Competitive set", columns: ["Competitor", "Tier", "Source", "Competes with", "Website", "Pages read", "Score", "Positioning", "Worth learning"],
      rows: asArr(comp.competitors).map(obj).map((x) => [asStr(x.name), asStr(x.tier), x.basis === "found" ? "found and verified" : "brief", asStr(x.for_brand), asStr(x.url), asNum(obj(x.scan).pages_crawled), asNum(obj(x.score).score), asStr(obj(x.reading).positioning, 800), asStr(obj(x.reading).learn, 500)]) },
  ];
  const out = path.join(os.tmpdir(), `sb-report-${crypto.randomUUID()}.${def.kind}`);
  try {
    await runPy("sb_report", { kind: def.kind, out, title: c.is_group ? "Group strategy" : "Brand strategy", client: c.brand, period: c.start_date && c.end_date ? `${c.start_date} to ${c.end_date}` : "", read_on: asStr(brand.read_on),
      docs, actions: allActions(rows), tables }, { timeoutMs: 240_000 });
    const bytes = fs.readFileSync(out);
    const slug = c.brand.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "client";
    return { bytes, filename: `${slug}-${def.name}.${def.kind}`, contentType: def.type };
  } finally {
    fs.rmSync(out, { force: true });
  }
}
