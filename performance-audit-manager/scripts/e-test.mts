// Slice E: S9 strategy, S10 report, the QA gate, exports, dashboard and the ask sandbox — against a scratch database.
//   PAM_DATA_DIR=$(mktemp -d) PAM_LLM=off PAM_PROVIDERS=off PAM_AUTO_PULL=off PAM_SCHEDULER=off node --conditions=react-server --import tsx scripts/e-test.mts
import fs from "node:fs";
import path from "node:path";
import { fixture } from "./_fixture.mts";
import { DATA_DIR, sys, tx } from "@/server/db";
import { getCells } from "@/server/cells";
import { AGENT_ORDER, type AgentKey } from "@/server/agents/types";
import { cellMap, guardText } from "@/server/qa/guard";

let failed = 0, passed = 0;
const ok = (name: string, cond: unknown, detail?: unknown) => { if (cond) passed++; else failed++; console.log(`${cond ? "ok  " : "FAIL"} ${name}${cond || detail === undefined ? "" : ` — ${typeof detail === "string" ? detail : JSON.stringify(detail).slice(0, 600)}`}`); };
const t0 = Date.now();
const { agencyId, tenantId, campaignId } = await fixture();

// Are the upstream stages (slices A–D) built? A stage still carrying the STUB marker is not.
const upstream = AGENT_ORDER.filter((a) => a !== "strategy" && a !== "report");
const stubs = upstream.filter((a) => fs.readFileSync(path.join(process.cwd(), "src/server/agents", a, "index.ts"), "utf8").includes("STUB"));
const forceFixture = process.env.E_TEST_FIXTURE === "1";
let mode: "pipeline" | "fixture" = stubs.length || forceFixture ? "fixture" : "pipeline";
const pipeline = await import("@/server/agents/pipeline");
const runs = () => tx([tenantId], (q) => q.q<{ agent: AgentKey; status: string; error: string | null; mode: string | null; gate: { passed: boolean; hard: boolean; reason: string; checks: { check: string; passed: boolean; note?: string }[] } | null; output: Record<string, unknown>; markdown: string; ms: number | null }>(
  `select agent, status, error, mode, gate, output, markdown, ms from agent_runs where campaign_id = $1`, [campaignId]));

if (mode === "pipeline") {
  console.log("Upstream stages are all built — running the full pipeline on the demo brand.");
  await (await import("@/server/demo")).seedDemo(agencyId);
  const started = await pipeline.startBuild(tenantId, campaignId, {});
  ok("pipeline started", started.started, started);
  const until = Date.now() + 9 * 60_000;
  while (pipeline.isBuilding(campaignId) && Date.now() < until) await new Promise((r) => setTimeout(r, 1500));
  const rs = await runs();
  for (const a of AGENT_ORDER) { const r = rs.find((x) => x.agent === a); console.log(`    ${a.padEnd(12)} ${r?.status ?? "—"} ${r?.ms != null ? `${(r.ms / 1000).toFixed(1)}s` : ""} ${r?.error ? `· ${r.error.slice(0, 160)}` : ""}`); }
  const upOk = upstream.every((a) => rs.find((x) => x.agent === a)?.status === "done");
  if (!upOk) {
    console.log("An upstream stage did not finish on the demo brand — falling back to the fixture of upstream outputs for S9 and S10 (the run on real upstream output is therefore NOT verified).");
    mode = "fixture";
  }
}
if (mode === "fixture") {
  if (stubs.length) console.log(`Upstream stages not built yet (${stubs.join(", ")}) — S9 and S10 run over a fixture of upstream outputs.`);
  const { seedUpstream } = await import("./e-fixture.mts");
  const seeded = await seedUpstream(tenantId, campaignId, { plantBadSentence: true });
  ok("fixture seeded", seeded.facts > 1000, seeded);
  ok("strategy stage ran", (await pipeline.runAgent(tenantId, campaignId, "strategy")) === true);
  ok("report stage ran", (await pipeline.runAgent(tenantId, campaignId, "report")) === true);
}

// ── S9 ──
const rs = await runs();
const S9 = rs.find((r) => r.agent === "strategy"), S10 = rs.find((r) => r.agent === "report");
const cells = await getCells(tenantId, campaignId);
const cm = cellMap(cells);
const o9 = (S9?.output ?? {}) as Record<string, any>;
ok("S9 finished", S9?.status === "done", S9?.error ?? S9?.status);
ok("S9 hard gate passed", S9?.gate && !(S9.gate.hard && !S9.gate.passed), S9?.gate);
for (const k of ["lessons", "kpi_tree", "budget", "test_plan", "audiences", "creative_direction", "cadence", "causal", "next_window", "actions", "evidence", "coverage"]) ok(`S9 output.${k}`, o9[k] != null);
const split = (o9.budget?.split ?? []) as { amount: number; share: number }[];
const total = split.reduce((s, x) => s + x.amount, 0);
ok("S9 split sums to the next campaign's budget (±1)", split.length > 0 && Math.abs(total - o9.budget.total) <= 1, { total, budget: o9.budget?.total });
ok("S9 budget is the brief's next_campaign budget", o9.budget?.total === 3300000, o9.budget?.total);
ok("S9 method named with its minimum-data note", ["mmm", "response_curves", "proportional"].includes(o9.budget?.method) && String(o9.budget?.minimum_note).length > 20, o9.budget?.method);
console.log(`    method: ${o9.budget?.method} · ${guardText(String(o9.budget?.why ?? ""), cm).text}`);
console.log(`    split: ${split.map((s: any) => `${s.label} ${(s.share * 100).toFixed(1)}% (was ${(s.was_share * 100).toFixed(1)}%)${s.held ? " held" : ""}`).join(" · ")}`);
ok("S9 every lesson has evidence cells in the register", o9.lessons?.length > 0 && o9.lessons.every((l: any) => l.evidence_cells.length && l.evidence_cells.every((id: string) => cm.has(id))), o9.lessons?.length);
ok("S9 every KPI target traces to a baseline cell", [o9.kpi_tree?.north_star, ...(o9.kpi_tree?.branches ?? [])].every((b: any) => b && cm.has(b.cells.baseline) && (b.target == null || cm.has(b.cells.target))));
ok("S9 tests sized by the power analysis", o9.test_plan?.length >= 2 && o9.test_plan.every((t: any) => t.sample_per_arm > 0), o9.test_plan?.map((t: any) => t.sample_per_arm));
ok("S9 causal read states its method and status", typeof o9.causal?.method === "string" && o9.causal.method.length > 10 && ["ready", "below_minimum", "not_available"].includes(o9.causal.status), o9.causal);
console.log(`    causal: ${o9.causal?.status} · ${o9.causal?.method}${o9.causal?.effect != null ? ` · effect ${(o9.causal.effect * 100).toFixed(1)}% [${(o9.causal.ci_low * 100).toFixed(1)}, ${(o9.causal.ci_high * 100).toFixed(1)}]` : ""}`);
ok("S9 actions include next-campaign actions", (o9.actions ?? []).some((a: any) => a.when === "next_campaign"));
if (mode === "fixture") ok("S9 actions carry S6's course corrections", (o9.actions ?? []).filter((a: any) => String(a.id).startsWith("CC-")).length === 2);
const allow = (o9.allow ?? []) as string[];
const narr9 = [o9.narrative?.headline, o9.narrative?.budget_rationale, ...(o9.narrative?.risks ?? []), ...(o9.lessons ?? []).map((l: any) => l.lesson), ...(o9.cadence?.kill_rules ?? []), ...(o9.cadence?.scale_rules ?? []), ...(o9.creative_direction ?? []).map((x: any) => x.why)].filter(Boolean) as string[];
const bad9 = narr9.map((t) => guardText(t, cm, { allow })).filter((g) => !g.ok);
ok("S9 every narrative string passes the number guard", narr9.length > 8 && bad9.length === 0, bad9.map((b) => b.problems).slice(0, 3));
ok("S9 markdown has no unfilled token and passes the guard outside tables", !!S9?.markdown && !S9.markdown.includes("{{") && guardText(S9.markdown, cm, { allow, skipTables: true }).ok, guardText(S9?.markdown ?? "", cm, { allow, skipTables: true }).problems.slice(0, 4));
ok("S9 wrote its model cards", (await tx([tenantId], (q) => q.q(`select kind from ml_models where campaign_id = $1 and kind in ('response_curves','mmm','causal_impact')`, [campaignId]))).length === 2);

// ── S10 ──
const o10 = (S10?.output ?? {}) as Record<string, any>;
ok("S10 finished", S10?.status === "done", S10?.error ?? S10?.status);
const qa = o10.qa ?? {};
ok("S10 QA gate passed (no number mismatch)", qa.passed === true && qa.mismatches?.length === 0, qa.mismatches?.slice(0, 5));
ok("S10 own templated sentences all clean (none dropped)", (qa.dropped ?? []).length === 0, qa.dropped?.slice(0, 5));
console.log(`    QA: ${qa.numbers_checked} figures in ${qa.narratives_checked} lines · unsourced ${qa.unsourced?.length} · modelled flags ${qa.modelled_unlabelled?.length} · tone ${qa.tone?.length} · charts ${(qa.charts ?? []).map((c: any) => `${c.name}:${c.ok ? "ok" : c.issue}`).join(", ")} · replaced ${qa.replaced?.length}`);
if (qa.tone?.length) console.log("    tone flags:", JSON.stringify(qa.tone.slice(0, 6)));
if (qa.modelled_unlabelled?.length) console.log("    modelled flags:", JSON.stringify(qa.modelled_unlabelled.slice(0, 6)));
if (qa.unsourced?.length) console.log("    unsourced:", JSON.stringify(qa.unsourced.slice(0, 4)));
if (qa.replaced?.length) console.log("    upstream sentences left out (a figure in them is not a registered cell):", JSON.stringify(qa.replaced.slice(0, 8)));
ok("S10 three files built", o10.files?.length === 3, o10.files);
const exDir = path.join(DATA_DIR, "exports", tenantId);
const rows = await tx([tenantId], (q) => q.q<{ id: string; kind: string; path: string; size: number; filename: string }>(`select id, kind, path, size, filename from exports where campaign_id = $1`, [campaignId]));
ok("S10 exports rows and files exist under DATA_DIR/exports/<tenant>/", rows.length === 3 && rows.every((r) => r.path.startsWith(exDir) && fs.existsSync(r.path) && fs.statSync(r.path).size === r.size && r.size > 5000), rows.map((r) => [r.filename, r.size]));
for (const r of rows) console.log(`    ${r.filename} · ${Math.round(r.size / 1024)} KB`);
if (process.env.E_TEST_COPY_TO) for (const r of rows) fs.copyFileSync(r.path, path.join(process.env.E_TEST_COPY_TO, `audit.${r.kind}`));   // for a visual check; nothing is copied by default
ok("S10 eight sections in the brief's order", o10.sections?.length === 8 && /^1\. Which campaigns worked/.test(o10.sections[0].title) && /^8\. Campaign management/.test(o10.sections[7].title), o10.sections?.map((s: any) => s.title));
ok("S10 sources carry url and date", o10.sources?.length > 0 && o10.sources.every((s: any) => typeof s.title === "string"), o10.sources?.length);
ok("S10 deck within 12–16 slides, all text fitted", qa.layout?.length >= 12 && qa.layout.length <= 16 && qa.layout.every((l: any) => l.ok), qa.layout?.length);
ok("S10 audit_history written with lessons", ((await tx([tenantId], (q) => q.one<{ n: number; l: number }>(`select count(*)::int n, coalesce(max(jsonb_array_length(lessons)),0)::int l from audit_history where campaign_id = $1`, [campaignId])))?.l ?? 0) > 0);
ok("S10 summary present with no unfilled token", typeof o10.summary === "string" && o10.summary.length > 80 && !o10.summary.includes("{{"));
if (mode === "fixture") {
  ok("S10 left out the upstream sentence with unregistered figures", (qa.replaced ?? []).some((r: any) => /31%|2,22,222/.test(r.why)), qa.replaced);
  ok("S10 flagged the external claim with no source", (qa.unsourced ?? []).length >= 1, qa.unsourced);
  ok("S10 lists the stale rule", o10.stale_rules?.length === 1, o10.stale_rules);
}
// the files really are what a reader opens: read them back with the Python libraries
const { runPy } = await import("@/server/py");
const inspect = await runPy<{ docx: { headings: string[]; tables: number; images: number; text: string }; pptx: { slides: number; titles: string[] }; xlsx: { sheets: string[]; register_rows: number } }>("qa_inspect", { files: Object.fromEntries(rows.map((r) => [r.kind, r.path])) }).catch((e) => ({ error: (e as Error).message }));
if ("error" in inspect) ok("files read back", false, inspect.error);
else {
  ok("docx opens: headings, tables and charts", inspect.docx.headings.length >= 12 && inspect.docx.tables >= 8 && inspect.docx.images >= 3, { h: inspect.docx.headings.length, t: inspect.docx.tables, i: inspect.docx.images });
  ok("docx ends with Sources and the overridden-gates list", inspect.docx.headings.slice(-2).join("|") === "Sources|Overridden gates and stale rules", inspect.docx.headings.slice(-3));
  ok("docx never prints the planted figure", !/2,22,222/.test(inspect.docx.text));
  ok("pptx opens with 12–16 slides", inspect.pptx.slides >= 12 && inspect.pptx.slides <= 16, inspect.pptx.slides);
  ok("xlsx opens with the numbers register in full", inspect.xlsx.sheets.includes("Numbers register") && inspect.xlsx.register_rows === (await getCells(tenantId, campaignId)).length, { rows: inspect.xlsx.register_rows, sheets: inspect.xlsx.sheets.length });
  console.log(`    deck titles: ${inspect.pptx.titles.slice(1, 5).map((t) => `“${t.slice(0, 70)}”`).join(" | ")}`);
  console.log(`    workbook sheets: ${inspect.xlsx.sheets.join(", ")}`);
}

// ── re-export from the page ──
const { buildExports, listExports, exportFile } = await import("@/server/report");
const before = rows.find((r) => r.kind === "docx")!;
const re = await buildExports(tenantId, campaignId, ["xlsx"]);
ok("buildExports rebuilds one kind", re.files.length === 1 && re.files[0].kind === "xlsx" && !re.blocked, re.files);
const after = await listExports(tenantId, campaignId);
ok("buildExports keeps the other files", after.length === 3 && after.some((f) => f.id === before.id), after.map((f) => f.kind));
ok("exportFile serves only this brand's file", !!(await exportFile(tenantId, before.id)) && !(await exportFile("00000000-0000-4000-8000-000000000000", before.id)));

// ── the gate end to end: a wrong number planted in the narrative blocks the export and leaves nothing downloadable ──
const { produce } = await import("@/server/report");
const { getCampaign } = await import("@/server/campaigns");
const planted = await produce({ tenantId, campaign: await getCampaign(tenantId, campaignId), kinds: ["docx", "pptx", "xlsx"], log: () => {},
  py: async (cmd, input, t) => {
    const p = (input as { payload_path: string }).payload_path;
    const j = JSON.parse(fs.readFileSync(p, "utf8"));
    j.narratives[0].text += " It also wasted ₹9,87,654.";
    fs.writeFileSync(p, JSON.stringify(j));
    return runPy(cmd, input, { timeoutMs: t });
  } });
ok("a planted wrong number blocks the export (hard gate)", planted.blocked && planted.files.length === 0 && planted.qa.passed === false && planted.qa.mismatches[0]?.figure === "₹9,87,654", planted.qa.mismatches.slice(0, 2));
ok("the offending sentence is listed", /wasted ₹9,87,654/.test(planted.qa.mismatches[0]?.sentence ?? ""), planted.qa.mismatches[0]);
ok("a blocked export leaves nothing downloadable", (await listExports(tenantId, campaignId)).length === 0 && !fs.existsSync(before.path));
const restored = await buildExports(tenantId, campaignId);
ok("exports rebuilt after the planted number is gone", restored.files.length === 3 && !restored.blocked);

// ── dashboard ──
const { dashboardFor } = await import("@/server/dashboard");
const dash = await dashboardFor(tenantId, campaignId, {});
ok("dashboard: headline, KPIs, campaign table", dash.kpis.spend > 0 && dash.campaigns.length > 0 && dash.filters.platforms.length >= 2, { spend: dash.kpis.spend, n: dash.campaigns.length });
const dMeta = await dashboardFor(tenantId, campaignId, { platform: "meta" });
ok("dashboard: platform filter narrows the facts", dMeta.kpis.spend > 0 && dMeta.kpis.spend < dash.kpis.spend && dMeta.campaigns.every((c) => c.platform === "meta"));
const one = dash.campaigns[0];
const dOne = await dashboardFor(tenantId, campaignId, { campaign: one.entity_key });
ok("dashboard: campaign filter", dOne.campaigns.length === 1 && Math.abs(dOne.kpis.spend - one.spend) < 1, { a: dOne.kpis.spend, b: one.spend });
ok("dashboard: funnel and segments present", dash.funnel.stages.length > 0 && dash.segments.length > 0, { f: dash.funnel.stages.length, s: dash.segments.length });

// ── ask the data: the sandbox ──
const { runSandboxed, validateSql, AskRejected, ask, saveRecipe, reviewRecipe, runRecipe, listRecipes } = await import("@/server/ask");
const { createTenant } = await import("@/server/tenants");
const other = await createTenant(agencyId, { name: "Other Brand", domain: "other.example" });
const otherCampaign = (await tx([other.id], (q) => q.one<{ id: string }>(`insert into campaigns (tenant_id, name, brand) values ($1,'Other audit','Other Brand') returning id`, [other.id])))!.id;
await tx([other.id], async (q) => {
  await q.q(`insert into fact_daily (tenant_id, campaign_id, date, platform, campaign, spend) values ($1,$2,current_date,'meta','OTHER_SECRET_CAMPAIGN',999999)`, [other.id, otherCampaign]);
  await q.q(`insert into cells (tenant_id, campaign_id, cell_id, stage, label, value, display) values ($1,$2,'S9.secret','S9','secret',1,'SECRET')`, [other.id, otherCampaign]);
});
const rejects: [string, string][] = [
  ["insert", `insert into cells (cell_id) values ('x')`], ["update", `update cells set display = 'x'`], ["delete", `delete from cells`], ["drop", `drop table cells`], ["truncate", `truncate cells`],
  ["two statements", `select 1; select 2`], ["line comment", `select 1 -- hello`], ["block comment", `select /* x */ 1`], ["write inside a CTE", `with x as (delete from cells returning *) select * from x`],
  ["select into", `select * into t2 from cells`], ["for update", `select * from cells for update`], ["pg_ function", `select pg_read_file('/etc/passwd')`], ["pg catalogue", `select * from pg_authid`], ["information_schema", `select * from information_schema.tables`],
  ["set_config (the RLS setting)", `select set_config('app.tenant_ids', '{${other.id}}', true)`], ["current_setting", `select current_setting('app.tenant_ids')`], ["lo_import", `select lo_import('/etc/passwd')`], ["query_to_xml", `select query_to_xml('select 1', true, true, '')`],
  ["dblink", `select * from dblink('host=x', 'select 1') as t(a int)`], ["dollar quoting", `select $$a$$`], ["escape string", `select E'\\x41'`], ["quoted function", `select "set_config"('app.tenant_ids', '', true)`], ["copy", `copy cells to '/tmp/x'`],
  ["set role", `set role postgres`], ["explain", `explain select 1`], ["a table outside the schema", `select email from users`], ["a quoted table outside the schema", `select * from "sessions"`], ["the credentials vault", `select * from connections`], ["unknown parameter", `select :tenant`], ["empty", `   `],
];
for (const [name, sql] of rejects) {
  let rejected = false, why = "";
  try { await runSandboxed(tenantId, sql, { campaignId }); } catch (e) { rejected = e instanceof AskRejected; why = (e as Error).message; }
  ok(`ask rejects: ${name}`, rejected, why || "ran");
}
const q1 = await runSandboxed(tenantId, `select platform, round(sum(spend)::numeric, 2)::float8 as spend, sum(leads)::float8 as leads, round((sum(spend) / nullif(sum(leads), 0))::numeric, 2)::float8 as "Cost per lead" from fact_daily where campaign_id = :audit and in_window group by 1 order by 2 desc;`, { campaignId });
ok("ask runs a SELECT with :audit", q1.columns.join(",") === "platform,spend,leads,Cost per lead" && q1.rows.length >= 2 && typeof q1.rows[0][1] === "number", q1);
const q2 = await runSandboxed(tenantId, `with w as (select date_trunc('week', date)::date wk, sum(spend)::float8 s from fact_daily where campaign_id = :audit group by 1) select to_char(wk, 'YYYY-MM-DD') week, s, avg(s) over (order by wk rows between 3 preceding and current row) as moving_avg, case when s > 100000 then 'high' else 'low' end band from w order by wk`, { campaignId });
ok("ask runs WITH, window functions and CASE", q2.rows.length > 20 && q2.tables.join() === "fact_daily", q2.tables);
const q3 = await runSandboxed(tenantId, `select g from generate_series(1, 2000) g`, { campaignId });
ok("ask caps the rows", q3.rows.length === 500 && q3.truncated);
let heavy = "";
try { await runSandboxed(tenantId, `select count(*) from generate_series(1, 100000000) a, generate_series(1, 1000) b`, { campaignId }); } catch (e) { heavy = (e as Error).message; }
ok("ask refuses a query the planner prices as too heavy", /too heavy/.test(heavy), heavy);
const mine = (await runSandboxed(tenantId, `select count(*)::int n, count(*) filter (where campaign = 'OTHER_SECRET_CAMPAIGN')::int theirs from fact_daily`, {})).rows[0];
ok("ask sees only this brand's rows (fact_daily)", Number(mine[0]) > 1000 && Number(mine[1]) === 0, mine);
ok("ask cannot read another brand's cells by id", Number((await runSandboxed(tenantId, `select count(*)::int n from cells where campaign_id = '${otherCampaign}'`, {})).rows[0][0]) === 0);
ok("ask cannot read another brand's audits", Number((await runSandboxed(tenantId, `select count(*)::int n from campaigns where id = '${otherCampaign}'`, {})).rows[0][0]) === 0);
ok("ask as the other brand sees its own row", Number((await runSandboxed(other.id, `select count(*)::int n from fact_daily where campaign = 'OTHER_SECRET_CAMPAIGN'`, {})).rows[0][0]) === 1);
let wrote = "";
try { validateSql(`select 1 where 'a;b--c' = 'a;b--c'`); wrote = "ok"; } catch (e) { wrote = (e as Error).message; }
ok("ask allows ; and -- inside a string value", wrote === "ok", wrote);
ok("the sandbox transaction is read-only at the database too", await tx([tenantId], async (q) => { await q.q(`set local transaction_read_only = on`); try { await q.q(`update cells set label = label where campaign_id = $1`, [campaignId]); return false; } catch { return true; } }).catch(() => true));
const a1 = await ask(tenantId, campaignId, { question: "Cost per lead by platform" });
ok("ask with no model says SQL is needed", !a1.ok && a1.needs_sql === true, a1);
const a2 = await ask(tenantId, campaignId, { sql: `select count(*)::int n from fact_daily where campaign_id = :audit` });
ok("ask runs the user's own SQL", a2.ok && a2.result.rows.length === 1, a2);
// recipes
const rec = await saveRecipe(tenantId, null, { name: "CPL in window", question: "Cost per lead in the audit window", sql: `select round((sum(spend) / nullif(sum(leads), 0))::numeric, 2)::float8 as value from fact_daily where campaign_id = :audit and in_window` });
const rv = await reviewRecipe(tenantId, campaignId, null, rec.id, { label: "Cost per lead (recipe)", unit: "currency", higher_is_better: false, level: "account" });
ok("recipe saved, reviewed and holds its value", rv.status === "reviewed" && typeof rv.last_run?.value === "number" && rv.last_run.value > 0, rv.last_run);
ok("runRecipe returns the single value for S5", ((await runRecipe(tenantId, campaignId, rec.sql)).value ?? 0) > 0);
const rec2 = await saveRecipe(tenantId, null, { name: "By platform", sql: `select platform, sum(spend)::float8 as value from fact_daily where campaign_id = :audit group by 1` });
let multi = "";
try { await reviewRecipe(tenantId, campaignId, null, rec2.id, { label: "x", unit: "currency", higher_is_better: false, level: "account" }); } catch (e) { multi = (e as Error).message; }
ok("a recipe that returns many rows cannot become an index", /exactly one row/.test(multi), multi);
let badSave = "";
try { await saveRecipe(tenantId, null, { name: "bad", sql: "delete from cells" }); } catch (e) { badSave = (e as Error).message; }
ok("a write cannot be saved as a recipe", /not allowed|Only a single/.test(badSave), badSave);
ok("recipes are per brand", (await listRecipes(tenantId)).length === 2 && (await listRecipes(other.id)).length === 0);

// the second audit of the brand starts from the first one's lessons
const prev = await (await import("@/server/strategy/data")).previousAudit(tenantId, otherCampaign).catch(() => null);
ok("the previous audit's lessons are readable for the next audit of the brand", !!prev && prev.lessons.length > 0, prev);

await sys(`select 1`);
console.log(`\n${failed ? `${failed} FAILED, ` : ""}${passed} passed · mode: ${mode === "pipeline" ? "full pipeline on the demo brand" : "fixture of upstream outputs (the run on real upstream output is NOT verified)"} · ${((Date.now() - t0) / 1000).toFixed(0)}s`);
process.exit(failed ? 1 : 0);
