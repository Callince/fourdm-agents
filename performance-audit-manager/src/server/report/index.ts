import "server-only";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DATA_DIR, tx } from "../db";
import { currencyOf, getCampaign, type Campaign } from "../campaigns";
import { clearCells, getCells, putCells } from "../cells";
import { runPy } from "../py";
import { AGENT_META, type AgentCtx, type AgentKey, type AgentResult, type Gate, type GateCheck, type Prior } from "../agents/types";
import { asArr, asStr, briefBlock, bullets, clip, mdTable, obj, STYLE, strList } from "../agents/shared";
import { buildModel, type Block, type Extra, type FactRow, type IndexRow, type ModelRow, type PullRow, type ReportModel, type RunRow } from "./model";
import { competitorKey } from "../campaigns";

/**
 * S10 · Report & QA, and re-export from the page. One model (model.ts) → the QA gate → the three files, all from the
 * same computed data. `produce` is used by the stage (with a model for the summary and the verifier) and by
 * `buildExports` (no model call: the stored summary is reused).
 */

export type ExportKind = "docx" | "pptx" | "xlsx";
export const KINDS: ExportKind[] = ["docx", "pptx", "xlsx"];
export type ExportFile = { id: string; kind: ExportKind; filename: string; size: number; created_at?: string };
export type Qa = {
  passed: boolean; numbers_checked: number; narratives_checked?: number; cells?: number; checked?: string[];
  mismatches: { where: string; figure: string; sentence?: string }[]; unsourced: { where: string; claim: string; missing?: string }[]; tone: { where: string; issue: string }[];
  charts: { name: string; ok: boolean; issue: string | null }[]; modelled_unlabelled: { where: string; cell?: string; issue: string }[];
  layout?: { slide: number; title_pt: number; body_pt: number | null; ok: boolean }[]; files_read_back?: number;
  replaced?: { where: string; why: string }[]; dropped?: { where: string; why: string; text: string }[];
  verifier?: { ran: boolean; note: string; findings: { where: string; issue: string }[] }; overridden?: boolean; at?: string;
};

const TONE = path.join(/*turbopackIgnore: true*/ process.cwd(), "tone.md");
const fileSlug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || "brand";
export const exportDir = (tenantId: string) => path.join(DATA_DIR, "exports", tenantId);

export async function loadPrior(tenantId: string, campaignId: string): Promise<{ prior: Prior; runs: RunRow[] }> {
  const rows = await tx([tenantId], (q) => q.q<{ agent: AgentKey; status: string; output: Record<string, unknown> | null; markdown: string | null; mode: string | null; gate: Gate | null; finished_at: string | null }>(
    `select agent, status, output, markdown, mode, gate, to_char(finished_at,'YYYY-MM-DD') finished_at from agent_runs where campaign_id = $1`, [campaignId]));
  const prior: Prior = {};
  for (const r of rows) if (r.status === "done" && r.output) prior[r.agent] = { output: r.output, markdown: r.markdown ?? "", mode: r.mode, gate: r.gate };
  return { prior, runs: rows.map((r) => ({ agent: r.agent, status: r.status, mode: r.mode, gate: r.gate, finished_at: r.finished_at })) };
}

async function loadExtra(tenantId: string, c: Campaign, runs: RunRow[]): Promise<Extra> {
  const keys = c.competitors.map((k) => competitorKey(k));
  const [models, indexRows, facts, pulls] = await Promise.all([
    tx([tenantId], (q) => q.q<ModelRow>(`select kind, status, method, minimum_rule, fallback from ml_models where campaign_id = $1 order by created_at`, [c.id])).catch(() => []),
    tx([tenantId], (q) => q.q<IndexRow>(`select index_key, level, entity_key, platform, value, unit, benchmark_own, benchmark_category, benchmark_note, score, status, ci_low, ci_high, significant, basis, reason_na
       from index_values where campaign_id = $1 order by case level when 'account' then 0 when 'platform' then 1 when 'campaign' then 2 when 'adset' then 3 else 4 end, index_key, entity_key limit 20000`, [c.id])).catch(() => []),
    tx([tenantId], (q) => q.q<FactRow>(`select f.platform, f.campaign, coalesce(max(d.funnel_stage),'') funnel_stage, sum(f.spend)::float8 spend, sum(f.impressions)::float8 impressions, sum(f.clicks)::float8 clicks, sum(f.leads)::float8 leads,
              sum(f.conversions)::float8 conversions, sum(f.purchases)::float8 purchases, sum(f.installs)::float8 installs, sum(f.revenue)::float8 revenue, count(distinct f.date)::int days
         from fact_daily f left join dim_entity d on d.campaign_id = f.campaign_id and d.level = 'campaign' and d.platform = f.platform and d.campaign = f.campaign
        where f.campaign_id = $1 and f.in_window group by 1, 2 order by 4 desc`, [c.id])).catch(() => []),
    keys.length ? tx([tenantId], (q) => q.q<PullRow>(`select distinct on (competitor_key, kind) competitor_key, kind, to_char(pulled_at,'YYYY-MM-DD') pulled, items, source, ok from market_pulls where competitor_key = any($1::text[]) and ok order by competitor_key, kind, pulled_at desc`, [keys])).catch(() => []) : Promise.resolve([] as PullRow[]),
  ]);
  return { runs, models, indexRows, facts, pulls };
}

const blockMd = (b: Block): string =>
  b.t === "p" ? b.text : b.t === "h" ? `#### ${b.text}` : b.t === "bullets" ? bullets(b.items) : b.t === "callout" ? `> ${b.text}` : b.t === "chart" ? (b.caption ? `_Chart in the report: ${b.caption}._` : "")
    : `${b.title ? `**${b.title}**\n\n` : ""}${mdTable(b.headers, b.rows.slice(0, 30))}${b.note ? `\n_${b.note}_` : ""}`;

type Deps = {
  tenantId: string; campaign: Campaign; kinds: ExportKind[]; log: (m: string) => void;
  py: <T>(command: string, input: unknown, timeoutMs?: number) => Promise<T>;
  llm?: AgentCtx["llm"]; override?: boolean; createdBy?: string | null; storedSummary?: Extra["summary"]; prior?: Prior; runs?: RunRow[];
};
export type Produced = { model: ReportModel; qa: Qa; files: ExportFile[]; blocked: boolean; mode: "llm" | "rules" };

export async function produce(d: Deps): Promise<Produced> {
  const { tenantId, campaign: c } = d;
  const currency = currencyOf(c);
  const loaded = d.prior && d.runs ? { prior: d.prior, runs: d.runs } : await loadPrior(tenantId, c.id);
  const [stored, extraBase] = await Promise.all([getCells(tenantId, c.id), loadExtra(tenantId, c, loaded.runs)]);
  const extra: Extra = { ...extraBase, summary: d.storedSummary ?? null };
  let model = buildModel(c, currency, loaded.prior, stored, extra);
  let mode: "llm" | "rules" = model.summary.mode;

  // The executive summary: a model over the registered cells (first-party → Anthropic only), validated field by field.
  if (d.llm) {
    const r = await d.llm({ task: "report", json: true,
      system: `${STYLE}\nWrite the executive summary of a performance audit for the client's marketing head. Return JSON only: {"headline": string (one sentence, the single most important finding), "paragraphs": string[] (3 to 5 short paragraphs: which campaigns worked and why, what it cost, where the funnel leaks, the competitors in one line, the plan), "actions": string[] (3 to 4 things to do first)}. Use {{cell_id}} tokens for every figure — never type a number. A modelled figure must be called modelled and given with its range. Sentences under 30 words. No exclamation marks.`,
      prompt: clip({ brief: briefBlock(c), facts: model.summary_facts, templated_summary: model.summary_template, lessons: model.lessons.slice(0, 8), corrections: model.corrections.slice(0, 8), cells: Object.fromEntries(model.cells.filter((k) => /^(S5\.score|S9\.(base|next|target|plan)\.|S10\.(total|count|could_save|score|sov))/.test(k.cell_id)).slice(0, 120).map((k) => [k.cell_id, k.display])) }, 18000, 40) });
    const j = obj(r?.json);
    if (r && (asStr(j.headline) || asArr(j.paragraphs).length)) {
      const withModel = buildModel(c, currency, loaded.prior, stored, { ...extra, summary: { headline: asStr(j.headline, 600), paragraphs: strList(j.paragraphs, 6, 1200), actions: strList(j.actions, 5, 400), mode: "llm" } });
      if (withModel.summary.mode === "llm") { model = withModel; mode = "llm"; }
      else d.log("The model's summary carried a figure that is not in the numbers register — the templated summary is used instead.");
    }
  }
  if (model.dropped.length) d.log(`${model.dropped.length} templated sentence(s) were left out because a figure in them is not in the register: ${model.dropped.slice(0, 3).map((x) => x.where).join(", ")}.`);
  if (model.replaced.length) d.log(`${model.replaced.length} sentence(s) written by earlier stages carried a figure that is not in the register and were left out of the report.`);

  // Register this stage's own cells, so the register in the workbook and the one the QA gate reads are the same.
  await clearCells(tenantId, c.id, "S10").catch(() => {});
  await putCells(tenantId, c.id, "S10", model.own, currency);

  // QA gate → files. The payload is written once and read by Python; nothing is recomputed there.
  const dir = exportDir(tenantId);
  const stem = `${fileSlug(c.brand)}-${c.end_date ?? "audit"}-${c.id.slice(0, 6)}`;
  const names: Record<ExportKind, string> = { docx: `${stem}-audit-report.docx`, pptx: `${stem}-board-deck.pptx`, xlsx: `${stem}-data-workbook.xlsx` };
  const payloadPath = path.join(os.tmpdir(), `pam-report-${crypto.randomUUID()}.json`);
  const { own: _own, summary_facts: _sf, summary_template: _st, ...payload } = model;
  void _own; void _sf; void _st;
  fs.writeFileSync(payloadPath, JSON.stringify(payload));
  let res: { qa: Qa; files: { kind: ExportKind; path: string; filename: string; size: number }[]; blocked: boolean };
  try {
    res = await d.py("report_run", { payload_path: payloadPath, out_dir: dir, kinds: d.kinds, tone_path: TONE, names, override: !!d.override }, 300_000);
  } finally {
    try { fs.unlinkSync(payloadPath); } catch {}
  }
  const qa: Qa = { ...res.qa, replaced: model.replaced.slice(0, 100), dropped: model.dropped.slice(0, 100), overridden: !!d.override && !res.qa.passed, at: new Date().toISOString() };

  // Optional second opinion from a model of another lab: it sees the narrative and the cells map only, and can add findings — never clear one.
  if (d.llm) {
    const used = new Set(model.narratives.flatMap((n) => n.cells_used));
    const v = await d.llm({ task: "verifier", json: true, firstParty: false,
      system: `You verify an audit narrative against its numbers register. You receive sentences and a map of cell id → the exact printed value. Report only real problems: a figure in a sentence that is not one of the registered values, a claim the figures contradict, a modelled figure presented as fact. Return JSON only: {"findings": [{"where": string, "issue": string}]} — an empty list when there is nothing.`,
      prompt: clip({ narrative: model.narratives.slice(0, 90).map((n) => ({ where: n.where, text: n.text })), cells: Object.fromEntries(model.cells.filter((k) => used.has(k.cell_id)).slice(0, 260).map((k) => [k.cell_id, `${k.display}${k.basis === "modelled" ? " (modelled)" : ""}`])) }, 26000, 90) });
    const fnd = asArr(obj(v?.json).findings).map(obj).map((f) => ({ where: asStr(f.where, 120), issue: asStr(f.issue, 400) })).filter((f) => f.issue).slice(0, 30);
    qa.verifier = v ? { ran: true, note: `Checked by ${v.model}. Its findings are advisory: a number the code check failed stays failed.`, findings: fnd } : { ran: false, note: "The cross-model verifier did not run (no key, models off, or the cost cap was reached). The code checks above are complete without it.", findings: [] };
  } else qa.verifier = { ran: false, note: "The cross-model verifier runs with the audit, not on a re-export.", findings: [] };

  // Store the files (or clear them: a blocked export leaves nothing downloadable).
  const files: ExportFile[] = [];
  await tx([tenantId], async (q) => {
    const old = await q.q<{ id: string; kind: string; path: string }>(`select id, kind, path from exports where campaign_id = $1`, [c.id]);
    const built = new Set(res.files.map((f) => f.kind as string));
    for (const o of old) if (res.blocked || built.has(o.kind)) {
      await q.q(`delete from exports where id = $1`, [o.id]);
      if (!res.files.some((f) => f.path === o.path)) { try { fs.unlinkSync(o.path); } catch {} }
    }
    for (const f of res.files) {
      const row = await q.one<{ id: string; created_at: string }>(`insert into exports (tenant_id, campaign_id, kind, filename, path, size, qa, created_by) values ($1,$2,$3,$4,$5,$6,$7::jsonb,$8) returning id, created_at`,
        [tenantId, c.id, f.kind, f.filename, f.path, f.size, JSON.stringify({ passed: qa.passed, overridden: qa.overridden, numbers_checked: qa.numbers_checked, mismatches: qa.mismatches.length, unsourced: qa.unsourced.length, tone: qa.tone.length, charts_failed: qa.charts.filter((k) => !k.ok).length, modelled_unlabelled: qa.modelled_unlabelled.length, at: qa.at }), d.createdBy ?? null]);
      files.push({ id: row!.id, kind: f.kind, filename: f.filename, size: f.size, created_at: row!.created_at });
    }
  });
  return { model, qa, files, blocked: res.blocked, mode };
}

/** The S10 stage. */
export async function runReport(ctx: AgentCtx): Promise<AgentResult> {
  const c = ctx.campaign;
  const gateName = AGENT_META.report.gate;
  const { prior, runs } = await loadPrior(ctx.tenantId, c.id);
  ctx.log("Assembling the report model from the stored stage outputs and the numbers register.");
  const out = await produce({ tenantId: ctx.tenantId, campaign: c, kinds: KINDS, log: ctx.log, py: ctx.py, llm: ctx.llm, prior: { ...prior, ...ctx.prior }, runs });
  const { model, qa, files } = out;
  ctx.log(qa.passed ? `QA gate passed: ${qa.numbers_checked} figures in ${qa.narratives_checked ?? model.narratives.length} narrative lines all match a registered cell.` : `QA gate failed: ${qa.mismatches.length} figure(s) match no registered cell — nothing was exported.`);

  // Lessons written back, so the next audit of this brand starts from them.
  await tx([ctx.tenantId], async (q) => {
    await q.q(`delete from audit_history where campaign_id = $1`, [c.id]);
    await q.q(`insert into audit_history (tenant_id, campaign_id, window_start, window_end, score, pillars, lessons, corrections, kpis) values ($1,$2,$3::date,$4::date,$5,$6::jsonb,$7::jsonb,$8::jsonb,$9::jsonb)`,
      [ctx.tenantId, c.id, c.start_date, c.end_date, model.score, JSON.stringify(model.pillars), JSON.stringify(model.lessons), JSON.stringify(model.corrections), JSON.stringify(model.kpis)]);
  });

  const soft = qa.unsourced.length + qa.tone.length + qa.modelled_unlabelled.length + qa.charts.filter((k) => !k.ok && !/empty series/.test(k.issue ?? "")).length;
  const checks: GateCheck[] = [
    { check: "Every figure in the narrative matches a registered cell", passed: qa.passed, value: qa.numbers_checked - qa.mismatches.length, limit: qa.numbers_checked, note: qa.mismatches.slice(0, 5).map((m) => `${m.figure} (${m.where})`).join("; ") || undefined },
    { check: "Every external claim carries a source and the date pulled", passed: qa.unsourced.length === 0, value: qa.unsourced.length, limit: 0 },
    { check: "Modelled figures carry the label and their range", passed: qa.modelled_unlabelled.length === 0, value: qa.modelled_unlabelled.length, limit: 0 },
    { check: "Tone lint against tone.md", passed: qa.tone.length === 0, value: qa.tone.length, limit: 0 },
    { check: "Charts rendered without clipped labels", passed: qa.charts.every((k) => k.ok || /empty series/.test(k.issue ?? "")), value: qa.charts.filter((k) => k.ok).length, limit: qa.charts.length, note: qa.charts.filter((k) => !k.ok).map((k) => `${k.name}: ${k.issue}`).join("; ") || undefined },
    { check: "The three files were built and read back", passed: files.length === KINDS.length, value: files.length, limit: KINDS.length },
  ];
  const gate: Gate = qa.passed
    ? { name: gateName, passed: soft === 0 && files.length === KINDS.length, hard: false, reason: soft ? `${soft} soft flag(s) travel with the report: see the QA result (unsourced claims, labels, tone or charts).` : "", checks }
    : { name: gateName, passed: false, hard: true, checks,
        reason: `${qa.mismatches.length} figure(s) in the report's narrative match no registered cell, so nothing was exported. The sentences are listed in the QA result on this stage (first: "${(qa.mismatches[0]?.sentence ?? qa.mismatches[0]?.figure ?? "").slice(0, 160)}"). Run the stage that produced the figure again and then S10, or override the gate to export with the mismatch recorded in the report.` };

  const sections = model.sections.map((s) => ({ id: s.id, title: `${s.n}. ${s.title}`, markdown: s.blocks.map(blockMd).filter(Boolean).join("\n\n") }));
  const md = [
    `## Report & QA`, `**${model.summary.headline}**`, ...model.summary.paragraphs,
    model.summary.actions.length ? `**What to do first**\n${bullets(model.summary.actions)}` : "",
    `### QA gate — ${qa.passed ? "passed" : "failed: export blocked"}`,
    mdTable(["Check", "Result"], checks.map((k) => [k.check, `${k.passed ? "Passed" : "Flag"}${k.note ? ` — ${k.note}` : ""}`])),
    qa.mismatches.length ? `**Figures that match no registered cell**\n${bullets(qa.mismatches.slice(0, 20).map((m) => `${m.figure} — ${m.where}: “${(m.sentence ?? "").slice(0, 200)}”`))}` : "",
    qa.verifier ? `Cross-model verifier: ${qa.verifier.note}${qa.verifier.findings.length ? `\n${bullets(qa.verifier.findings.map((f) => `${f.where}: ${f.issue}`))}` : ""}` : "",
    `### Files`,
    files.length ? mdTable(["File", "For", "Size"], files.map((f) => [f.filename, f.kind === "docx" ? "Client marketing team — the audit report" : f.kind === "pptx" ? "Client leadership — the board deck" : "Analysts — the data workbook", `${Math.max(1, Math.round(f.size / 1024))} KB`])) + "\nDownload them from Next campaign & reports." : "No file was exported.",
    model.overridden_gates.length ? `### Overridden gates\n${bullets(model.overridden_gates.map((g) => `${g.stage} — ${g.gate} (by ${g.by}, ${g.at})`))}` : "",
    model.stale_rules.length ? `### Stale platform rules\n${bullets(model.stale_rules.map((r) => `${asStr(r.platform)}: ${asStr(r.title)} (last confirmed ${asStr(r.as_of)})`))}` : "",
    `### What the report answers`, bullets(model.sections.map((s) => `**${s.n}. ${s.title}** — ${s.lead}`)),
  ].filter(Boolean).join("\n\n");

  const output = {
    files: files.map((f) => ({ id: f.id, kind: f.kind, filename: f.filename, size: f.size })), qa,
    summary: [model.summary.headline, ...model.summary.paragraphs].join("\n\n"), summary_parts: model.summary, sections,
    overridden_gates: model.overridden_gates, stale_rules: model.stale_rules, sources: model.sources, glance: model.glance, score: model.score, pillars: model.pillars,
    actions: [], evidence: [{ id: "E-001", kind: "computed", ref: "cells (numbers register)", note: `${model.cells.length} registered figures; ${qa.numbers_checked} checked in the narrative` }],
    coverage: { sources: [`Stage outputs: ${Object.keys(prior).length} of 10 upstream stages`, `Numbers register: ${model.cells.length} cells`, `${model.sources.length} external sources listed`],
      gaps: [...(["brief", "algorithms", "ingest", "market", "features", "indices", "forensics", "audience", "competitors", "strategy"] as AgentKey[]).filter((a) => !prior[a] && !ctx.prior[a]).map((a) => `${AGENT_META[a].code} ${AGENT_META[a].label} has no finished result — its section says so`),
        ...(model.replaced.length ? [`${model.replaced.length} sentence(s) from earlier stages were left out: a figure in them is not in the register`] : []), ...(qa.verifier?.ran ? [] : ["The cross-model verifier did not run"])] },
  };
  return { output, markdown: md, mode: out.mode, gate };
}

/** Re-export from the page: rebuild the chosen files from the stored results (no model call; the stored summary is reused). */
export async function buildExports(tenantId: string, campaignId: string, kinds: ExportKind[] = KINDS, opts: { createdBy?: string | null } = {}): Promise<{ files: ExportFile[]; qa: Qa; blocked: boolean }> {
  const c = await getCampaign(tenantId, campaignId);
  const { prior, runs } = await loadPrior(tenantId, campaignId);
  const rep = runs.find((r) => r.agent === "report");
  const sp = obj(obj(prior.report?.output).summary_parts);
  const storedSummary = asStr(sp.headline) ? { headline: asStr(sp.headline, 600), paragraphs: strList(sp.paragraphs, 6, 1200), actions: strList(sp.actions, 5, 400), mode: asStr(sp.mode) || "rules" } : null;
  const want = KINDS.filter((k) => kinds.includes(k));
  const out = await produce({ tenantId, campaign: c, kinds: want.length ? want : KINDS, log: (m) => console.log(`[export] ${m}`), py: (cmd, input, t) => runPy(cmd, input, { timeoutMs: t }), override: !!rep?.gate?.overridden, createdBy: opts.createdBy ?? null, storedSummary, prior, runs });
  return { files: out.files, qa: out.qa, blocked: out.blocked };
}

export const listExports = (tenantId: string, campaignId: string) => tx([tenantId], (q) => q.q<ExportFile & { qa: Record<string, unknown> | null }>(
  `select id, kind, filename, size, qa, created_at from exports where campaign_id = $1 order by case kind when 'docx' then 0 when 'pptx' then 1 else 2 end`, [campaignId]));

/** A stored export, only if it belongs to this brand and sits inside its export folder. */
export async function exportFile(tenantId: string, id: string): Promise<{ filename: string; path: string; kind: string } | null> {
  if (!/^[0-9a-f-]{36}$/i.test(id)) return null;
  const r = await tx([tenantId], (q) => q.one<{ filename: string; path: string; kind: string }>(`select filename, path, kind from exports where id = $1`, [id]));
  if (!r) return null;
  const dir = path.resolve(exportDir(tenantId)) + path.sep;
  return path.resolve(r.path).startsWith(dir) && fs.existsSync(r.path) ? r : null;
}
