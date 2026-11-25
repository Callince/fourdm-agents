import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { tx } from "../../db";
import { asArr, asNum, asStr, bullets, clip, mdTable, obj, STYLE, strList } from "../shared";
import { AGENT_META, AGENT_ORDER, type Action, type AgentCtx, type AgentKey, type AgentResult, type Evidence } from "../types";
import { REQUIRED } from "./required";

/**
 * Agent 22 — Evidence and accuracy auditor. The checks are CODE (python/scm/audit): every number in every report traced
 * to that agent's computed output, every action's evidence ids resolved, required keys, and the cross-checks between
 * agents. A second-lab model may add a reading of the flagged claims when one is available — it can never clear a flag.
 */
type Report = { agent: string; verdict: "passed" | "corrected" | "flagged"; checks: number; failed: number; flagged: { kind: string; claim: string; why: string }[]; flagged_total: number; corrected: { kind: string; claim: string; to: string }[]; corrected_total: number; numbers_checked: number; small_numbers_not_checked: number; words: number; actions: number };
type Cross = { check: string; status: "pass" | "fail" | "n/a"; note: string; items: unknown[] };
type PyOut = { reports: Report[]; cross_checks: Cross[]; totals: Record<string, number>; method: Record<string, string> };

export async function run(ctx: AgentCtx): Promise<AgentResult> {
  const c = ctx.campaign;
  const { runs, tracked, work } = await tx([ctx.tenantId], async (q) => ({
    runs: await q.q<{ agent: AgentKey; status: string }>(`select agent, status from agent_runs where campaign_id = $1`, [c.id]),
    tracked: await q.q<{ keyword: string; target_url: string }>(`select keyword, target_url from tracked_keywords where campaign_id = $1`, [c.id]),
    work: await q.q<{ agent: string; action_id: string; priority: number }>(`select agent, action_id, priority from work_items where campaign_id = $1`, [c.id]),
  }));
  const audited = AGENT_ORDER.filter((a) => a !== "auditor" && ctx.prior[a]);
  const notRun = AGENT_ORDER.filter((a) => a !== "auditor" && !ctx.prior[a]).map((a) => ({ agent: a, label: AGENT_META[a].label, status: runs.find((r) => r.agent === a)?.status ?? "not run" }));
  ctx.log(`Auditing ${audited.length} finished report(s); ${notRun.length} agent(s) have no finished run (${notRun.filter((n) => n.status === "skipped").length} out of scope)`);

  const t = c.targets ?? {};
  const briefNumbers = [t.organic_sessions, t.non_brand_clicks, t.leads, t.sales, t.revenue, t.sov_pct, c.platform?.content_per_month, c.platform?.dev_hours_per_month, c.tracked_keywords, c.business_value?.aov, c.business_value?.lead_value, c.business_value?.lead_to_sale_pct,
    c.competitors.length, c.seed_keywords.length, c.priority_pages.length, 30, 60, 100].filter((x): x is number => typeof x === "number");
  // The reports can be several megabytes together — they go to Python as a file, never on stdin.
  const file = path.join(os.tmpdir(), `scm-audit-${crypto.randomUUID()}.json`);
  fs.writeFileSync(file, JSON.stringify({
    reports: audited.map((a) => ({ agent: a, output: ctx.prior[a]!.output, markdown: ctx.prior[a]!.markdown })), required: REQUIRED,
    tracked: tracked.map((k) => k.keyword), tracked_rows: tracked.filter((k) => k.target_url), tracked_count: tracked.length, work_items: work, work_items_count: work.length,
    merged: asArr(obj(ctx.prior.architect?.output).merged), brief_numbers: briefNumbers,
  }));
  let out: PyOut;
  try {
    out = await ctx.py<PyOut>("audit_run", { payload_path: file }, 180_000);
  } finally {
    fs.rmSync(file, { force: true });
  }
  const label = (a: string) => AGENT_META[a as AgentKey]?.label ?? a;
  const flaggedReports = out.reports.filter((r) => r.verdict === "flagged");

  // ── optional second-lab reading of the flagged claims (never overrides the code verdicts) ──
  const sample = flaggedReports.flatMap((r) => r.flagged.slice(0, 6).map((f) => ({ report: r.agent, kind: f.kind, claim: f.claim.slice(0, 260), why: f.why })) ).slice(0, 40);
  let second: { report: string; note: string }[] = [], secondModel: string | null = null;
  if (sample.length) {
    const llm = await ctx.llm({
      system: `${STYLE}\nYou are an independent reviewer from a second lab. Code has flagged the claims below because it could not trace them to the report's computed data. For each REPORT give one short note: which flags look like genuine untraceable figures a reader must not rely on, and which look like derived arithmetic (a sum or difference of stored figures) that should be added to the stored output. You cannot clear a flag. Reply with JSON: {"notes": [{"report": string, "note": string}]}.`,
      prompt: `Flagged claims:\n${clip(sample, 12000, 40)}`, json: true,
    });
    if (llm) {
      try {
        second = asArr(obj(JSON.parse(llm.text.replace(/^```(?:json)?|```$/g, "").trim())).notes).map(obj).map((n) => ({ report: asStr(n.report, 40), note: asStr(n.note, 600) })).filter((n) => n.report && n.note).slice(0, 22);
        secondModel = llm.model;
      } catch {
        ctx.log("The reviewing model's reply was not usable JSON — the audit stands on the code checks alone.");
      }
    }
  }
  const mode: "llm" | "rules" = second.length ? "llm" : "rules";

  const evidence: Evidence[] = [
    { id: "QE-001", kind: "computed", ref: "agent_runs.output + agent_runs.markdown of every finished agent", note: `${audited.length} report(s), ${out.totals.checks ?? 0} check(s), ${out.totals.numbers_checked ?? 0} quoted number(s) traced` },
    { id: "QE-002", kind: "keyword", ref: "tracked_keywords, work_items", note: `${tracked.length} tracked keyword(s), ${work.length} work item(s) used in the cross-checks` },
  ];
  const actions: Action[] = [];
  let n = 0;
  const id = () => `Q-${String(++n).padStart(3, "0")}`;
  for (const r of flaggedReports.slice(0, 12))
    actions.push({ id: id(), title: `Re-run or correct the ${label(r.agent)} report before it is shared`, detail: `${r.flagged_total} claim(s) in this report could not be verified against its own computed data (${[...new Set(r.flagged.map((f) => f.kind.replace(/_/g, " ")))].join(", ")}).`,
      how_to: `Open Campaign builder → ${label(r.agent)} → the audit panel lists each flagged claim. Re-run the agent; if the same claims are flagged again, do not quote those figures to the client — use the tables in the report (they come straight from the computed output) and report the flag to whoever maintains the agent.`,
      workstream: "tracking", owner: "seo", effort_hours: 0.5, impact: null, priority: 2, journey_stage: "retention", evidence_ids: ["QE-001"] });
  for (const x of out.cross_checks.filter((x) => x.status === "fail"))
    actions.push({ id: id(), title: `Resolve the inconsistency: ${x.check.toLowerCase()}`, detail: x.note, how_to: `See the listed items in the auditor's report. Decide which report is right (the keyword portfolio is the source of truth for target pages; Search Console / GA4 for first-party totals), re-run the agent that disagrees, then re-run the Campaign architect so the work plan carries the corrected value.`,
      workstream: "tracking", owner: "seo", effort_hours: 1, impact: null, priority: 2, journey_stage: "retention", evidence_ids: ["QE-001", "QE-002"] });

  const output = {
    reports: out.reports.map((r) => ({ ...r, label: label(r.agent), second_opinion: second.find((s) => s.report === r.agent)?.note ?? null })), cross_checks: out.cross_checks, totals: out.totals,
    not_audited: notRun, method: out.method, second_lab: { used: second.length > 0, model: secondModel, note: second.length ? "A second model read the flagged claims. Its notes are commentary; the verdicts are the code checks." : sample.length ? "No second-lab model was available — the verdicts are the code checks alone." : "Nothing was flagged, so no second reading was needed." },
    actions, evidence, coverage: { sources: [`${audited.length} agent report(s)`, "tracked_keywords", "work_items"], gaps: notRun.map((x) => `${x.label}: ${x.status === "skipped" ? "out of scope for this brief — nothing to audit" : `no finished run (${x.status}) — not audited`}`) },
  };

  const T = out.totals;
  const md = [
    `# Evidence and accuracy audit — ${c.brand}`,
    `${T.reports ?? 0} report(s) were checked by code before being shown: **${T.passed ?? 0} passed, ${T.corrected ?? 0} corrected, ${T.flagged ?? 0} flagged**. ${T.checks ?? 0} check(s) were run, ${T.numbers_checked ?? 0} of them quoted figures traced back to the agent's own computed output; ${T.failed ?? 0} did not pass. ` +
      `Of the ${T.cross_checks ?? 0} consistency check(s) between reports, ${T.cross_passed ?? 0} passed and ${T.cross_failed ?? 0} failed.`,
    `## Verdict per report`,
    mdTable(["Report", "Verdict", "Checks", "Did not pass", "Figures traced", "Actions"], out.reports.map((r) => [label(r.agent), r.verdict, r.checks, r.failed, r.numbers_checked, r.actions])),
    `## How the audit works\n${bullets([out.method.numbers, out.method.not_checked, out.method.corrected, out.method.flagged].filter(Boolean))}`,
    `## Consistency between reports`,
    mdTable(["Check", "Result", "Finding"], out.cross_checks.map((x) => [x.check, x.status, x.note])),
    ...out.cross_checks.filter((x) => x.status === "fail" && x.items.length).map((x) => `### ${x.check}\n${bullets(x.items.slice(0, 12).map((i) => clip(i, 300)))}`),
    flaggedReports.length ? `## What was flagged` : "",
    ...flaggedReports.map((r) => `### ${label(r.agent)} — ${r.flagged_total} flagged\n${bullets(r.flagged.slice(0, 10).map((f) => `${f.claim.slice(0, 240)} — ${f.why}`))}${r.flagged_total > 10 ? `\n\n…and ${r.flagged_total - 10} more, listed in the report's audit panel.` : ""}${second.find((s) => s.report === r.agent) ? `\n\n_Second reading (${secondModel}):_ ${second.find((s) => s.report === r.agent)!.note}` : ""}`),
    out.reports.some((r) => r.corrected_total) ? `## What was corrected\n${bullets(out.reports.filter((r) => r.corrected_total).flatMap((r) => r.corrected.slice(0, 5).map((x) => `**${label(r.agent)}** — ${x.claim.slice(0, 200)} → ${x.to}`)))}` : "",
    notRun.length ? `## Not audited\n${bullets(notRun.map((x) => `${x.label} — ${x.status === "skipped" ? "out of scope for this brief" : `no finished run (${x.status})`}`))}` : "",
    `A flag means a figure in the written report could not be matched to stored data — it does not by itself mean the figure is wrong, but it must not be relied on until it is traced. The tables in every report are drawn from the computed output directly.`,
  ].filter(Boolean).join("\n\n");
  void strList; void asNum;
  return { output, markdown: md, mode };
}
