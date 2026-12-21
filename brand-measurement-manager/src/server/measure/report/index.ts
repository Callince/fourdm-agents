import "server-only";
import fs from "node:fs";
import path from "node:path";
import { runPy } from "@/server/py";
import { currencyOf } from "@/server/campaigns";
import { displayOf } from "@/server/cells";
import { exportDir, saveExport, type ExportFile } from "@/server/exports";
import { latestRun } from "@/server/council";
import { COUNCIL_SECTIONS, SCORE_BANDS, iso, type CouncilRun, type CouncilSection, type Fact } from "@/lib/measure";
import { jobKey, latestJob, startJob, type Job } from "../cache";
import { factsFor } from "../registry";
import type { Scope } from "../period";
import { groups, type ScoreGroup, type ScoreTile } from "@/app/api/measure/overview/route";

/**
 * The brand measurement report: the scorecard, every module's fact pack and the council reads that exist for exactly this
 * period, handed to Python (`report_build`), which writes the document, the deck and the workbook. Nothing is computed
 * here beyond formatting the scorecard's stored values for print; a module that fails is listed as a gap and the report
 * still builds.
 */
export const REPORT_FORMATS = ["docx", "pptx", "xlsx"] as const;
export type ReportFormat = (typeof REPORT_FORMATS)[number];
export const FORMAT_LABEL: Record<ReportFormat, string> = { docx: "Document (.docx)", pptx: "Deck (.pptx)", xlsx: "Workbook (.xlsx)" };

/** Report section → the part of the report it sits in and the scorecard group that carries its headline tiles. */
export const REPORT_SECTIONS: { key: Exclude<CouncilSection, "overview" | "custom">; part: 1 | 2 | 3; group: string }[] = [
  { key: "performance", part: 1, group: "perf" }, { key: "funnel", part: 1, group: "funnel" }, { key: "narratives", part: 1, group: "narratives" },
  { key: "website", part: 2, group: "site" }, { key: "audience", part: 2, group: "segments" }, { key: "brand", part: 2, group: "brand" },
  { key: "seo", part: 3, group: "seo" },
];
const titleOf = (key: string) => COUNCIL_SECTIONS.find((s) => s.key === key)?.label ?? key;

export type ReportRead = "council" | "rules";
export type ReportQa = { report: true; from: string; to: string; compare: { from: string; to: string } | null; read: ReportRead; council_sections: string[]; charts: number; slides: number | null; sheets: number | null; failed: string[] };
export type ReportResult = { files: (ExportFile & { qa: ReportQa })[]; read: ReportRead; council_sections: string[]; charts: number; slides: number | null; gaps: number; failed: string[] };

const safe = (s: string) => s.replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60) || "brand";
const day = (s: string) => new Date(`${s}T00:00:00`).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" });
const isCouncil = (r: CouncilRun | null | undefined): r is CouncilRun & { synthesis: NonNullable<CouncilRun["synthesis"]> } => !!r && r.mode === "council" && !!r.synthesis?.headline;
const who = (r: CouncilRun) => {
  const a = r.panel.filter((p) => p.seat !== "Chair" && p.seat !== "Verifier");
  return { analysts: a.filter((p) => p.ok).length, analysts_of: a.length, read_at: iso(new Date(r.created_at)) };
};

/** A scorecard tile as printed. The stored values go through the app's one number formatter; nothing is recalculated. */
function printTile(t: ScoreTile, currency: string) {
  const show = (v: number | null) => {
    if (v == null || !isFinite(v)) return "—";
    switch (t.unit) {
      case "money": return displayOf({ value: v, unit: "currency" }, currency);
      case "int": return displayOf({ value: Math.round(v), unit: "count" }, currency);
      case "pct": return displayOf({ value: v * 100, unit: "pct" }, currency);
      case "score": return displayOf({ value: v, unit: "score" }, currency);
      case "x": return displayOf({ value: v, unit: "x" }, currency);
      default: return displayOf({ value: v, unit: "" }, currency);
    }
  };
  const c = t.delta.change;
  const up = c != null && c > 0.0005, down = c != null && c < -0.0005;
  return {
    label: t.label, now: show(t.delta.now), before: show(t.delta.before),
    change: c == null || !isFinite(c) ? "—" : `${c > 0 ? "+" : ""}${displayOf({ value: c * 100, unit: "pct" }, currency)}`,
    basis: t.basis ?? "observed", note: t.note ?? "",
    tone: t.good === "none" || (!up && !down) ? "flat" : (t.good === "up") === up ? "good" : "bad",
    now_value: t.delta.now, before_value: t.delta.before, change_value: c,
  };
}

/** Which read the report would carry for this period, without building anything (the page shows it before the button is pressed). */
export async function reportReads(s: Scope): Promise<{ overview: ReportRead; overview_read_at: string | null; council_sections: string[]; rules_sections: string[] }> {
  const keys = ["overview", ...REPORT_SECTIONS.map((x) => x.key)];
  const runs = await Promise.all(keys.map((k) => latestRun(s.tenantId, s.campaignId, k, s.period).catch(() => null)));
  const council = keys.filter((_, i) => isCouncil(runs[i]));
  return {
    overview: isCouncil(runs[0]) ? "council" : "rules", overview_read_at: isCouncil(runs[0]) ? who(runs[0]).read_at : null,
    council_sections: council.filter((k) => k !== "overview").map(titleOf), rules_sections: keys.filter((k) => k !== "overview" && !council.includes(k)).map(titleOf),
  };
}

/** The one JSON document Python turns into files. Exported so a test can look at exactly what was handed over. */
export async function reportDocument(s: Scope, log: (line: string) => void = () => {}) {
  const currency = currencyOf(s.campaign);
  log("Reading the scorecard");
  const card: ScoreGroup[] = await groups(s).catch((e) => { log(`The scorecard could not be read: ${e instanceof Error ? e.message : String(e)}`); return []; });
  const gaps: string[] = [];
  const failed: string[] = [];
  const seenFact = new Set<string>(), seenFinding = new Set<string>(), seenGap = new Set<string>();
  const sections = [];
  const rulesHeadlines: string[] = [];
  // One section after another: sections share modules (website and audience both read the site), so the second read is served from the cache.
  for (const def of REPORT_SECTIONS) {
    const title = titleOf(def.key);
    log(`Measuring ${title}`);
    let pack: Awaited<ReturnType<typeof factsFor>> | null = null, error: string | undefined;
    try { pack = await factsFor(s, def.key, log); }
    catch (e) { error = (e instanceof Error ? e.message : String(e)).slice(0, 300); }
    const bad = pack?.areas.filter((a) => !a.ok) ?? [];
    for (const a of bad) if (!failed.includes(a.label)) failed.push(a.label);
    if (pack && pack.areas.length > 0 && bad.length === pack.areas.length) error = bad.map((a) => `${a.label}: ${a.error ?? "no result"}`).join("; ").slice(0, 300);
    if (error && !pack) { failed.push(title); }
    const run = await latestRun(s.tenantId, s.campaignId, def.key, s.period).catch(() => null);
    const council = isCouncil(run);
    // A fact, a finding or a gap is printed once, in the first section that carries it.
    const facts: Fact[] = (pack?.facts ?? []).filter((f) => f?.id && !seenFact.has(f.id) && !!seenFact.add(f.id));
    const source = council ? run.synthesis.findings : pack?.rules.findings ?? [];
    const findings = source.filter((f) => f?.title && !seenFinding.has(f.title) && !!seenFinding.add(f.title));
    const sectionGaps = (pack?.gaps ?? []).filter((g) => g && !seenGap.has(g) && !!seenGap.add(g));
    if (pack?.rules.headline) rulesHeadlines.push(pack.rules.headline);
    sections.push({
      key: def.key, group: def.group, part: def.part, title, source: council ? "council" : "rules", ...(council ? who(run) : {}),
      headline: council ? run.synthesis.headline : pack?.rules.headline ?? "", findings, facts, gaps: sectionGaps, ...(error ? { error } : {}),
    });
    if (council) log(`${title}: the council read of ${who(run).read_at} is used`);
  }
  const ov = await latestRun(s.tenantId, s.campaignId, "overview", s.period).catch(() => null);
  const overview = isCouncil(ov)
    ? { source: "council" as const, headline: ov.synthesis.headline, summary_md: ov.synthesis.summary_md ?? "", decisions: ov.synthesis.decisions ?? [], watchouts: ov.synthesis.watchouts ?? [], ...who(ov),
        verification: ov.verification ? { checked: ov.verification.checked, rejected: ov.verification.rejected.length } : null }
    : { source: "rules" as const, headline: [...new Set(rulesHeadlines)].slice(0, 3).join(" "), summary_md: "", decisions: [], watchouts: [] };
  log(overview.source === "council" ? "The executive summary carries the council read of the whole picture" : "No council read of the whole picture exists for this period: the executive summary carries the rules read");
  for (const g of card) if (g.error && !failed.includes(g.title)) gaps.push(`The headline figures of ${g.title} could not be read: ${g.error}`);
  const generated = iso(new Date());
  return {
    doc: {
      brand: s.campaign.brand || s.campaign.name, brief_name: s.campaign.name, currency, is_demo: !!s.campaign.is_demo, generated, generated_label: day(generated),
      period: s.period, compare: s.compare, period_label: `${day(s.period.from)} to ${day(s.period.to)}`, compare_label: s.compare ? `${day(s.compare.from)} to ${day(s.compare.to)}` : null,
      overview, scorecard: card.map((g) => ({ key: g.key, part: g.part, title: g.title, tiles: g.tiles.map((t) => printTile(t, currency)), note: g.note ?? "", band: g.band ? { label: g.band.label, read: g.band.read } : null, error: g.error ?? "" })),
      sections, gaps, score_bands: SCORE_BANDS.map((b) => ({ min: b.min, label: b.label, read: b.read })),
    },
    failed,
  };
}

/** Build the report for a scope in the formats asked for, store each file as an export of the brief and return the rows. */
export async function buildReport(s: Scope, opts: { formats: ReportFormat[]; userId?: string | null }, log: (line: string) => void = () => {}): Promise<ReportResult> {
  const formats = REPORT_FORMATS.filter((f) => opts.formats.includes(f));
  if (!formats.length) throw new Error("Choose at least one format: document, deck or workbook.");
  const { doc, failed } = await reportDocument(s, log);
  const measured = doc.sections.reduce((n, x) => n + x.facts.length, 0);
  if (!measured && !doc.scorecard.some((g) => g.tiles.length)) throw new Error(doc.sections.flatMap((x) => x.gaps)[0] ?? "Nothing is measured for this period yet. Refresh the data, or pick another period.");
  log(`${measured} measured figures and ${doc.sections.reduce((n, x) => n + x.findings.length, 0)} findings go into the report`);
  const dir = exportDir(s.tenantId);
  await fs.promises.mkdir(dir, { recursive: true });
  const basename = `${safe(doc.brand)}-brand-measurement-report-${s.period.from}-to-${s.period.to}`;
  const r = await runPy<{ files: { format: ReportFormat; path: string; size: number }[]; charts: number; slides?: number; sheets?: string[] }>(
    "report_build", { ...doc, out_dir: dir, basename, formats }, { timeoutMs: 240_000, onLog: log });
  const council_sections = doc.sections.filter((x) => x.source === "council").map((x) => x.title);
  const qa: ReportQa = { report: true, from: s.period.from, to: s.period.to, compare: s.compare, read: doc.overview.source, council_sections, charts: r.charts, slides: r.slides ?? null, sheets: r.sheets?.length ?? null, failed };
  const files: ReportResult["files"] = [];
  for (const f of r.files) {
    const row = await saveExport(s.tenantId, s.campaignId, { kind: f.format, filename: path.basename(f.path), path: f.path, qa, createdBy: opts.userId ?? null });
    files.push({ ...row, qa });
    log(`${FORMAT_LABEL[f.format]} stored: ${row.filename} (${Math.round(row.size / 1024)} KB)`);
  }
  return { files, read: doc.overview.source, council_sections, charts: r.charts, slides: r.slides ?? null, gaps: doc.gaps.length + doc.sections.reduce((n, x) => n + x.gaps.length, 0), failed };
}

/** The report as a background job (kind `report`): one job per brief and period, whatever the formats. */
export const REPORT_JOB = "report";
export const reportJobKey = (s: Scope) => jobKey(s, s.compareMode);
export const latestReportJob = (s: Scope) => latestJob<ReportResult>(s, REPORT_JOB, reportJobKey(s));
export const startReportJob = (s: Scope, opts: { formats: ReportFormat[]; userId?: string | null }): Promise<Job<ReportResult>> =>
  startJob<ReportResult>(s, REPORT_JOB, reportJobKey(s), (log) => buildReport(s, opts, log));
