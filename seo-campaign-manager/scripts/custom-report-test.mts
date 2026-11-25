/* eslint-disable @typescript-eslint/no-explicit-any */
// Custom reports — on a SCRATCH database (never ./data), with models switched off:
//   bash scripts/fixer-test.sh scripts/custom-report-test.mts
// The campaign's finished agent runs come from the plan slice's fixture (python/tests/test_s6_fixture.py); the
// forecast and architect then run for real so there is a work plan. The model is never called: the model path is
// driven by a stand-in function that returns fixed replies, and everything else runs as it does for the owner.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fixture } from "./_fixture.mts";
import { tx } from "@/server/db";
import { getCampaign } from "@/server/campaigns";
import { runAgent } from "@/server/agents/pipeline";
import { pythonBin, PY_DIR } from "@/server/py";
import { TASKS, type LLMResult } from "@/server/llm";
import { composeReport, deleteCustomReport, exportCustomReport, FORMATS, getCustomReport, listCustomReports, startCustomReport, type FormatKey, type Llm } from "@/server/reports/custom";

let passed = 0;
const ok = (name: string, cond: unknown, detail = "") => { assert.ok(cond, `${name}${detail ? ` — ${detail}` : ""}`); passed++; console.log(`  ✓ ${name}${detail ? ` (${detail})` : ""}`); };

const { tenantId, campaignId } = await fixture();
const fxFile = path.join(os.tmpdir(), `scm-custom-fx-${process.pid}.json`);
execFileSync(pythonBin(), ["-m", "tests.test_s6_fixture", fxFile], { cwd: PY_DIR, stdio: "inherit" });
const fx = JSON.parse(fs.readFileSync(fxFile, "utf8"));
fs.rmSync(fxFile, { force: true });
const bulk = async (sql: string, rows: unknown[]) => { for (let i = 0; i < rows.length; i += 2000) await tx([tenantId], (q) => q.q(sql, [tenantId, campaignId, JSON.stringify(rows.slice(i, i + 2000))])); };
await bulk(`insert into gsc_rows (tenant_id, source, site, date, query, page, clicks, impressions, position) select $1, 'demo', 'voltramotors.example', x.date, x.query, x.page, x.clicks, x.impressions, x.position from jsonb_to_recordset($3::jsonb) as x(date date, query text, page text, clicks float8, impressions float8, position float8) where $2::uuid is not null`, fx.gsc);
await bulk(`insert into ga4_rows (tenant_id, source, date, channel, landing_page, sessions, engaged_sessions, key_events) select $1, 'demo', x.date, 'Organic Search', x.landing_page, x.sessions, x.engaged_sessions, x.key_events from jsonb_to_recordset($3::jsonb) as x(date date, landing_page text, sessions float8, engaged_sessions float8, key_events float8) where $2::uuid is not null`, fx.ga4);
await tx([tenantId], async (q) => {
  for (const [agent, r] of Object.entries(fx.agents as Record<string, { output: unknown; markdown: string }>))
    await q.q(`insert into agent_runs (tenant_id, campaign_id, agent, status, started_at, finished_at, mode, output, markdown) values ($1,$2,$3,'done',now(),now(),'rules',$4::jsonb,$5)`, [tenantId, campaignId, agent, JSON.stringify(r.output), r.markdown]);
  for (const agent of fx.skipped as string[]) await q.q(`insert into agent_runs (tenant_id, campaign_id, agent, status) values ($1,$2,$3,'skipped')`, [tenantId, campaignId, agent]);
});
await runAgent(tenantId, campaignId, "forecast");
await runAgent(tenantId, campaignId, "architect");
const c = await getCampaign(tenantId, campaignId);
const items = await tx([tenantId], (q) => q.q<{ n: number }>(`select count(*)::int n from work_items where campaign_id = $1`, [campaignId]));
console.log(`fixture: ${Object.keys(fx.agents).length} finished agents, ${items[0].n} work items, brand ${c.brand}`);

console.log("\nSettings");
ok("model task 'custom_report' exists and is an Anthropic model by default", TASKS.custom_report?.provider === "anthropic" && TASKS.custom_report.model.startsWith("claude-"), TASKS.custom_report.model);

console.log("\nNo model (written from the computed figures)");
const wins = await composeReport(tenantId, c, { prompt: "Only mention all the plus points that have happened to the brand", focus: [], audience: "leadership", length: "brief" });
ok("'only the plus points' is read as wins, not as a full report", wins.plan.focus.includes("wins") && !wins.plan.focus.includes("actions") && !wins.plan.focus.includes("risks"), wins.plan.focus.join(", "));
ok("rules report: mode 'rules', no model named, has the wins section with figures", wins.mode === "rules" && wins.model === null && /## Wins & positives/.test(wins.markdown) && /\|/.test(wins.markdown), `${wins.markdown.length} chars`);
ok("rules report: every figure traces to stored data", !!wins.checks && wins.checks.numbers_checked > 0 && wins.checks.untraceable_total === 0, wins.checks ? `${wins.checks.numbers_checked} checked, ${wins.checks.untraceable_total} not traced${wins.checks.untraceable_total ? ": " + wins.checks.untraceable.slice(0, 3).map((u) => u.text + " in " + u.line).join(" | ") : ""}` : "no check");
const acts = await composeReport(tenantId, c, { prompt: "Pull out a report only on what course of action needs to be taken", focus: [], audience: "team", length: "standard" });
ok("'only the course of action' is read as actions, and lists work-plan items by priority", acts.plan.focus.join() === "actions" && /## Course of action/.test(acts.markdown) && /\| P1 \|/.test(acts.markdown), acts.plan.focus.join(", "));
const mix = await composeReport(tenantId, c, { prompt: "and how we compare with competitors", focus: ["wins", "risks"], audience: "client", length: "detailed" });
ok("a combination: ticked topics plus the words of the request", ["wins", "risks", "competitors"].every((f) => mix.plan.focus.includes(f as any)) && ["## Wins & positives", "## Risks & declines", "## Competitor watch"].every((h) => mix.markdown.includes(h)), mix.plan.focus.join(", "));

console.log("\nWith a model (a stand-in returns fixed replies — nothing is sent anywhere)");
const calls: { system: string; prompt: string; json?: boolean }[] = [];
let realNumber = "";
const fake: Llm = async (o) => {
  calls.push(o);
  const base = { provider: "anthropic" as const, model: "claude-opus-5-5", tokensIn: 1000, tokensOut: 500, costUsd: 0.05, ms: 10 };
  if (o.json) return { ...base, text: "{}", json: { title: "Voltra Motors — wins and next steps", understood_as: "The good news first, then the actions for next month.", focus: ["wins", "bogus"], sources: ["past", "analyser", "not-a-source", "plan"], sections: [{ heading: "What went well", purpose: "wins" }, { heading: "What to do next", purpose: "actions" }], out_of_scope: ["Revenue by store — no sales data"] } } as LLMResult;
  const m = /"(?:clicks|impressions|sessions)":(\d{3,})/.exec(o.prompt);
  realNumber = m ? Number(m[1]).toLocaleString("en-IN") : "";
  return { ...base, text: `# Voltra Motors — wins and next steps\n\nThe brand is ahead where it matters.\n\n## What went well\n\n- Clicks reached ${realNumber} [Past organic performance].\n- Revenue rose to ₹987,654 last month.\n\n## What to do next\n\n- Fix the priority-one items in the work plan first [Work plan].\n` } as LLMResult;
};
const llm = await composeReport(tenantId, c, { prompt: "Only the wins, then what to do next", focus: ["actions"], audience: "leadership", length: "brief" }, fake);
ok("two model calls: read the request (JSON), then write", calls.length === 2 && calls[0].json === true && !calls[1].json);
ok("the request, the ticked topics, the brief and the audience reach the model", calls[0].prompt.includes("Only the wins") && calls[0].prompt.includes("Course of action") && calls[0].prompt.includes(c.brand) && /senior decision-makers/.test(calls[1].system));
ok("the model's choice of data is checked: unknown sources dropped, ticked topics bring their own data", !llm.plan.sources.includes("not-a-source" as any) && ["past", "analyser", "plan"].every((s) => llm.plan.sources.includes(s as any)) && llm.plan.sources.includes("architect"), llm.plan.sources.join(", "));
ok("only the chosen data is sent to be written from", calls[1].prompt.includes("### Work plan (plan)") && calls[1].prompt.includes("(analyser)") && !calls[1].prompt.includes("(international)") && !calls[1].prompt.includes("(media)"), `${calls[1].prompt.length} chars`);
ok("the written report is kept with the model named and its cost", llm.mode === "llm" && llm.model === "Claude Opus 5.5" && llm.title === "Voltra Motors — wins and next steps" && llm.cost_usd === 0.1 && llm.plan.out_of_scope.length === 1);
ok("a figure from the data traces; an invented one is caught", !!realNumber && !!llm.checks && llm.checks.untraceable.some((u) => u.text.includes("987,654")) && !llm.checks.untraceable.some((u) => u.text === realNumber), `real ${realNumber}; not traced: ${llm.checks?.untraceable.map((u) => u.text).join(", ")}`);
const failing: Llm = async () => null;
const fb = await composeReport(tenantId, c, { prompt: "what needs to be done", focus: [], audience: "team", length: "brief" }, failing);
ok("when the model cannot be reached the report is still written from the figures", fb.mode === "rules" && /## Course of action/.test(fb.markdown));

console.log("\nStored, in the background, and downloaded");
const { id } = await startCustomReport(tenantId, c, { prompt: "Only the plus points, and the next steps", focus: ["wins"], audience: "marketing", length: "standard" });
let list = await listCustomReports(tenantId, campaignId);
ok("the request is stored at once as 'writing'", list.some((r) => r.id === id && (r.status === "writing" || r.status === "done")));
for (let i = 0; i < 120 && (await getCustomReport(tenantId, campaignId, id))?.status === "writing"; i++) await new Promise((r) => setTimeout(r, 500));
const row = (await getCustomReport(tenantId, campaignId, id))!;
ok("it finishes as 'done' with its text, sources and number check", row.status === "done" && (row.markdown ?? "").length > 200 && row.sources.length > 0 && !!row.checks, row.error ?? `${row.sources.length} sources`);
const outDir = fs.mkdtempSync(path.join(os.tmpdir(), "scm-custom-out-"));
const files: Record<string, string> = {};
for (const f of Object.keys(FORMATS) as FormatKey[]) {
  const r = (await exportCustomReport(tenantId, c, id, f))!;
  assert.ok(r.bytes.length > 3000 && r.filename.endsWith(`.${f}`) && r.contentType === FORMATS[f].type, `${f}: bad file`);
  files[f] = path.join(outDir, `report.${f}`);
  fs.writeFileSync(files[f], r.bytes);
}
const check = `
import json, sys, openpyxl, docx, pptx, pypdf
f = json.loads(sys.argv[1]); out = {}
d = docx.Document(f["docx"]); out["docx"] = " ".join(p.text for p in d.paragraphs) + " ".join(c.text for t in d.tables for r in t.rows for c in r.cells)
out["pptx"] = len(pptx.Presentation(f["pptx"]).slides)
r = pypdf.PdfReader(f["pdf"]); out["pdf"] = {"pages": len(r.pages), "text": r.pages[0].extract_text()[:2000]}
wb = openpyxl.load_workbook(f["xlsx"]); out["xlsx"] = {"sheets": wb.sheetnames, "rows": wb["Report"].max_row}
print(json.dumps(out))`;
const opened = JSON.parse(execFileSync(pythonBin(), ["-c", check, JSON.stringify(files)], { cwd: PY_DIR, maxBuffer: 64e6 }).toString());
fs.rmSync(outDir, { recursive: true, force: true });
ok(".docx opens with the request, how it was read, and the wins section", opened.docx.includes("Only the plus points") && opened.docx.includes("How the request was read") && opened.docx.includes("Wins & positives"));
ok(".pdf opens with the brand and the request", opened.pdf.pages >= 1 && opened.pdf.text.includes(c.brand) && /What was asked/.test(opened.pdf.text), `${opened.pdf.pages} page(s)`);
ok(".pptx opens with a title, the request and a slide per section", opened.pptx >= 4, `${opened.pptx} slides`);
ok(".xlsx opens with the report and the accuracy sheet", opened.xlsx.sheets.includes("Report") && opened.xlsx.sheets.includes("Accuracy check") && opened.xlsx.rows > 2, opened.xlsx.sheets.join(", "));

await tx([tenantId], (q) => q.q(`insert into custom_reports (tenant_id, campaign_id, request, status, title) values ($1,$2,'{}'::jsonb,'writing','cut off')`, [tenantId, campaignId]));
list = await listCustomReports(tenantId, campaignId);
ok("a report cut off by a restart is shown as failed with a reason, not left spinning", list.some((r) => r.title === "cut off" && r.status === "failed" && /restarted/.test(r.error ?? "")));
ok("a finished report can be removed", (await deleteCustomReport(tenantId, campaignId, id)) && !(await getCustomReport(tenantId, campaignId, id)));

const empty = (await tx([tenantId], (q) => q.one<{ id: string }>(`insert into campaigns (tenant_id, name, brand) values ($1,'Empty','Empty brand') returning id`, [tenantId])))!.id;
await assert.rejects(startCustomReport(tenantId, await getCampaign(tenantId, empty), { prompt: "wins", focus: [], audience: "marketing", length: "brief" }), /nothing to report on/i);
ok("a campaign with no finished agents is told to run the builder first", true);

console.log(`\n${passed} checks passed`);
process.exit(0);
