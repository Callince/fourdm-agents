import "server-only";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Campaign } from "../campaigns";
import { asArr, obj } from "../agents/shared";
import { AGENT_META, AGENT_ORDER, type AgentKey } from "../agents/types";
import { unprocessable } from "../http";
import { agentOutputs, capacityOf, changeDocument, planMonths, workItems } from "../plan";
import { rollup, type PlanItem } from "../plan/sequence";
import { runPy } from "../py";

/**
 * Downloads. Each file is generated on request from what is stored (agent documents + computed outputs, the audit
 * verdicts, the work plan, the change list) by python/scm/{planxlsx,reports}, read back and streamed; nothing is cached
 * and nothing is recomputed differently for a file.
 */
export const REPORTS = {
  "changes.docx": { label: "Change document (.docx)", group: "Change document", py: "reports_build", kind: "changes_docx", type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", name: "change-document" },
  "changes.xlsx": { label: "Change document (.xlsx)", group: "Change document", py: "planxlsx_build", kind: "changes", type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", name: "change-document" },
  "strategy.docx": { label: "Full SEO campaign strategy (.docx)", group: "Strategy", py: "reports_build", kind: "strategy_docx", type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", name: "seo-campaign-strategy" },
  "strategy.pdf": { label: "Full SEO campaign strategy (.pdf)", group: "Strategy", py: "reports_build", kind: "strategy_pdf", type: "application/pdf", name: "seo-campaign-strategy" },
  "presentation.pptx": { label: "Presentation (.pptx)", group: "Strategy", py: "reports_build", kind: "pptx", type: "application/vnd.openxmlformats-officedocument.presentationml.presentation", name: "seo-campaign-presentation" },
  "workplan.xlsx": { label: "Work plan (.xlsx)", group: "Workbooks", py: "planxlsx_build", kind: "workplan", type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", name: "work-plan" },
  "keywords.xlsx": { label: "Keyword portfolio (.xlsx)", group: "Workbooks", py: "planxlsx_build", kind: "keywords", type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", name: "keyword-portfolio" },
  "issues.xlsx": { label: "Technical issue register (.xlsx)", group: "Workbooks", py: "planxlsx_build", kind: "issues", type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", name: "technical-issue-register" },
  "backlinks.xlsx": { label: "Backlink target list (.xlsx)", group: "Workbooks", py: "planxlsx_build", kind: "backlinks", type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", name: "backlink-targets" },
  "conversion.xlsx": { label: "SEO to Conversion table (.xlsx)", group: "Workbooks", py: "planxlsx_build", kind: "conversion", type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", name: "seo-to-conversion" },
} as const;
export type ReportKey = keyof typeof REPORTS;
export const isReportKey = (k: string): k is ReportKey => k in REPORTS;

/** Which agent a workbook needs before it has anything to show. */
const NEEDS: Partial<Record<ReportKey, AgentKey>> = { "workplan.xlsx": "architect", "keywords.xlsx": "keywords", "issues.xlsx": "technical", "backlinks.xlsx": "backlinks", "conversion.xlsx": "sales" };

export async function reportCatalog(tenantId: string, c: Campaign) {
  const runs = await agentOutputs(tenantId, c.id);
  const done = new Set(runs.filter((r) => r.status === "done").map((r) => r.agent));
  return (Object.keys(REPORTS) as ReportKey[]).map((k) => {
    const need = NEEDS[k];
    const ready = need ? done.has(need) : done.size > 0;
    return { key: k, label: REPORTS[k].label, group: REPORTS[k].group, ready, why: ready ? null : need ? `Needs a finished ${AGENT_META[need].label} run.` : "No agent has finished yet — run the campaign builder." };
  });
}

export async function exportReport(tenantId: string, c: Campaign, key: ReportKey): Promise<{ bytes: Buffer; filename: string; contentType: string; info: Record<string, unknown> }> {
  const def = REPORTS[key];
  const [items, runs, changes] = await Promise.all([workItems(tenantId, c.id), agentOutputs(tenantId, c.id), changeDocument(tenantId, c)]);
  const done = runs.filter((r) => r.status === "done");
  const need = NEEDS[key];
  if (need ? !done.some((r) => r.agent === need) : !done.length)
    throw unprocessable(`${def.label} has nothing to show yet`, need ? `Run the campaign builder through to ${AGENT_META[need].label} first.` : "Run the campaign builder first.");
  const arch = obj(done.find((r) => r.agent === "architect")?.output);
  const audit = obj(done.find((r) => r.agent === "auditor")?.output);
  const { months } = planMonths(c);
  const live = items.filter((i) => i.status !== "dropped");
  const roll = rollup(live.map((i) => ({ ...i, effort_hours: i.effort_hours ?? 0, start_month: i.start_month ?? "", end_month: i.end_month ?? "", workstream: i.workstream as PlanItem["workstream"] })), months, capacityOf(c));
  const agents = Object.fromEntries(done.map((r) => [r.agent, { label: AGENT_META[r.agent]?.label ?? r.agent, group: AGENT_META[r.agent]?.group, blurb: AGENT_META[r.agent]?.blurb, markdown: r.markdown ?? "", output: r.output ?? {}, mode: r.mode, model: r.model, finished_at: r.finished_at }]));
  const payload = {
    generated_at: new Date().toISOString(),
    campaign: { id: c.id, name: c.name, brand: c.brand, category: c.category, brand_url: c.brand_url, start_date: c.start_date, end_date: c.end_date, geography: c.geography, objective: c.objective, targets: c.targets, platform: c.platform, is_demo: c.is_demo },
    order: AGENT_ORDER.filter((a) => agents[a]), agents,
    not_run: AGENT_ORDER.filter((a) => !agents[a]).map((a) => ({ agent: a, label: AGENT_META[a].label, status: runs.find((r) => r.agent === a)?.status === "skipped" ? "out of scope for this brief" : runs.find((r) => r.agent === a)?.status ?? "not run" })),
    audit: Object.fromEntries(asArr(audit.reports).map(obj).map((r) => [String(r.agent), { verdict: r.verdict, checks: r.checks, failed: r.failed, flagged: asArr(r.flagged).slice(0, 10), corrected: asArr(r.corrected).slice(0, 6) }])),
    audit_totals: audit.totals ?? null,
    items: live, plan: { ...roll, measurement: arch.measurement ?? [], risks: arch.risks ?? [], strategy: arch.strategy ?? "" },
    changes,
  };
  const id = crypto.randomUUID();
  const payloadPath = path.join(os.tmpdir(), `scm-report-${id}.json`), out = path.join(os.tmpdir(), `scm-report-${id}.${key.split(".").pop()}`);
  fs.writeFileSync(payloadPath, JSON.stringify(payload));
  try {
    const info = await runPy<Record<string, unknown>>(def.py, { payload_path: payloadPath, out, kind: def.kind }, { timeoutMs: 240_000 });
    const bytes = fs.readFileSync(out);
    const slug = c.brand.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "brand";
    return { bytes, filename: `${slug}-${def.name}-${new Date().toISOString().slice(0, 10)}.${key.split(".").pop()}`, contentType: def.type, info };
  } finally {
    fs.rmSync(payloadPath, { force: true });
    fs.rmSync(out, { force: true });
  }
}
