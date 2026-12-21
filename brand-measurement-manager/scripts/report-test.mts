// Reports slice: the report document, the three files, the stored exports and the background job — against a scratch
// database holding the demo brand (pipeline + every module's demo seeder). No model, no provider, no network.
//   BMM_DATA_DIR=$(mktemp -d) BMM_LLM=off BMM_PROVIDERS=off BMM_AUTO_PULL=off BMM_SCHEDULER=off PATH=$HOME/.local/node/bin:$PATH node --conditions=react-server --import tsx scripts/report-test.mts
// REPORT_KEEP=<dir> copies the three files there for a look.
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fixture } from "./_fixture.mts";
import { scopeFor } from "./funnel-setup.mts";
import { tx } from "@/server/db";
import { pythonBin, PY_DIR } from "@/server/py";
import { exportDir, exportFile, listExports } from "@/server/exports";
import { REPORT_SECTIONS, buildReport, latestReportJob, reportDocument, reportReads, startReportJob } from "@/server/measure/report";

let failed = 0;
const ok = (cond: unknown, what: string, detail = "") => { if (!cond) failed++; console.log(`${cond ? "  ok  " : " FAIL "} ${what}${detail ? ` — ${detail}` : ""}`); };
const T0 = Date.now();

/** Text of an Office file, read back with the library that wrote it. */
const READ = `
import sys, json
p = sys.argv[1]
out = {"text": "", "pictures": 0, "slides": 0, "sheets": []}
if p.endswith(".docx"):
    import zipfile
    from docx import Document
    d = Document(p)
    parts = [x.text for x in d.paragraphs]
    for t in d.tables:
        for r in t.rows:
            parts += [c.text for c in r.cells]
    out["text"] = "\\n".join(parts)
    out["pictures"] = len([n for n in zipfile.ZipFile(p).namelist() if n.startswith("word/media/")])
elif p.endswith(".pptx"):
    from pptx import Presentation
    from pptx.enum.shapes import MSO_SHAPE_TYPE
    prs = Presentation(p)
    out["slides"] = len(prs.slides)
    parts = []
    for s in prs.slides:
        for sh in s.shapes:
            if sh.has_text_frame: parts.append(sh.text_frame.text)
            if sh.shape_type == MSO_SHAPE_TYPE.PICTURE: out["pictures"] += 1
    out["text"] = "\\n".join(parts)
else:
    from openpyxl import load_workbook
    wb = load_workbook(p, read_only=True)
    out["sheets"] = wb.sheetnames
    out["rows"] = {ws.title: ws.max_row for ws in wb.worksheets}
    parts = []
    for ws in wb.worksheets:
        for r in ws.iter_rows(values_only=True):
            parts += [str(v) for v in r if v is not None]
    out["text"] = "\\n".join(parts)
print(json.dumps(out))
`;
const read = (p: string) => JSON.parse(execFileSync(pythonBin(), ["-c", READ, p], { cwd: PY_DIR, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 })) as { text: string; pictures: number; slides: number; sheets: string[]; rows?: Record<string, number> };

// 1. the demo brand, through the same set-up the app uses
const { agencyId } = await fixture();
const { tenantId, campaignId } = await (await import("@/server/demo")).seedDemo(agencyId);
const n = await tx([tenantId], (q) => q.one<{ n: number }>(`select count(*)::int n from fact_daily where campaign_id = $1`, [campaignId]));
ok((n?.n ?? 0) > 0, "the demo brand is seeded and the pipeline ran", `fact_daily ${n?.n} rows · ${((Date.now() - T0) / 1000).toFixed(0)} s`);
const S = await scopeFor(tenantId, campaignId);

// 2. the document handed to Python
const lines: string[] = [];
const { doc, failed: bad } = await reportDocument(S, (l) => lines.push(l));
ok(doc.sections.length === 7 && doc.sections.map((x) => x.key).join() === REPORT_SECTIONS.map((x) => x.key).join(), "seven sections in report order", doc.sections.map((x) => `${x.key}:${x.facts.length}f/${x.findings.length}n/${x.gaps.length}g`).join(" "));
ok(bad.length === 0, "no module failed on the demo brand", bad.join(", "));
ok(doc.sections.every((x) => x.source === "rules") && doc.overview.source === "rules", "with no council read every section carries the rules read");
ok(doc.overview.headline.length > 20, "the rules headline is written", doc.overview.headline.slice(0, 120));
const ids = doc.sections.flatMap((x) => x.facts.map((f) => f.id));
ok(ids.length > 150 && new Set(ids).size === ids.length, "each fact is printed once across the sections", `${ids.length} facts`);
ok(doc.sections.filter((x) => x.facts.length >= 10).length >= 6, "at least six sections carry ten or more facts");
ok(doc.scorecard.length === 7 && doc.scorecard.filter((g) => g.tiles.length >= 3).length >= 6, "the scorecard has seven groups with tiles", doc.scorecard.map((g) => `${g.key}:${g.tiles.length}${g.error ? "!" : ""}`).join(" "));
const spend = doc.sections[0].facts.find((f) => f.id === "perf.spend");
ok(spend && /^₹[\d,]+/.test(spend.display), "perf.spend is a rupee figure with its display string", spend?.display);
const tile = doc.scorecard[0].tiles[0];
ok(tile && tile.now !== "—" && typeof tile.now_value === "number", "a scorecard tile is printed from its stored value", `${tile?.label}: ${tile?.now} (${tile?.change})`);
const reads0 = await reportReads(S);
ok(reads0.overview === "rules" && reads0.council_sections.length === 0 && reads0.rules_sections.length === 7, "reportReads says rules before any council read");

// 3. the three files
const log: string[] = [];
const t1 = Date.now();
const R = await buildReport(S, { formats: ["docx", "pptx", "xlsx"] }, (l) => log.push(l));
console.log(`       built in ${((Date.now() - t1) / 1000).toFixed(1)} s · ${R.charts} charts · ${R.slides} slides · ${R.gaps} gaps`);
ok(R.files.length === 3 && R.files.map((f) => f.kind).join() === "docx,pptx,xlsx", "three export rows come back");
const dir = path.resolve(exportDir(tenantId));
const paths: Record<string, string> = {};
for (const f of R.files) {
  const p = path.join(dir, f.filename);
  paths[f.kind] = p;
  const min = f.kind === "xlsx" ? 15_000 : 40_000;
  ok(fs.existsSync(p) && fs.statSync(p).size === f.size && f.size > min, `${f.kind} exists and is non-trivial`, `${f.filename} · ${Math.round(f.size / 1024)} KB`);
  const served = await exportFile(tenantId, f.id);
  ok(served?.path === p && served.kind === f.kind, `${f.kind} is served by the exports download route's lookup`);
}
const listed = await listExports(tenantId, campaignId);
ok(R.files.every((f) => listed.some((l) => l.id === f.id && (l.qa as { report?: boolean; from?: string } | null)?.report === true && (l.qa as { from?: string }).from === S.period.from)), "listExports lists the three files with the period", `${listed.length} exports`);
ok(R.charts >= 8, "charts were drawn for most sections", `${R.charts} charts`);
ok(R.slides != null && R.slides >= 12 && R.slides <= 18, "the deck has 12 to 18 slides", String(R.slides));
ok(log.some((l) => /charts drawn/.test(l)) && log.some((l) => /stored/.test(l)), "the work log carries Python's lines and the stored files", `${log.length} lines`);

const D = read(paths.docx), P = read(paths.pptx), X = read(paths.xlsx);
const brand = doc.brand;
ok(D.text.includes("Brand measurement report") && D.text.includes(brand) && D.text.includes(doc.overview.headline), "the document has the cover and the headline");
ok(D.text.includes("Rules read") && D.text.includes("Part 1") && D.text.includes("Part 2") && D.text.includes("Part 3") && D.text.includes("What could not be measured") && D.text.includes("Method note"), "the document has the three parts, the gaps and the method note, and labels the read");
ok(spend && D.text.includes(spend.display) && P.text.includes(doc.scorecard[0].tiles[0].now) && X.text.includes(spend.display), "a known figure is printed in all three files", spend?.display);
ok(D.pictures === R.charts, "every chart is embedded in the document", `${D.pictures} pictures`);
ok(P.slides === R.slides && P.pictures >= 6, "the deck opens and carries charts", `${P.slides} slides · ${P.pictures} pictures`);
ok(P.text.includes(doc.overview.headline.slice(0, 60)) && P.text.includes("What could not be measured") && P.text.includes("Decisions for the team"), "the deck has the headline, the decisions and the gaps");
const firstGap = doc.sections.flatMap((x) => x.gaps)[0];
ok(firstGap ? D.text.includes(firstGap) && X.text.includes(firstGap) : true, "a gap of the demo world is listed in the document and the workbook", (firstGap ?? "no gap").slice(0, 100));
ok(D.text.includes("Demo brand") && D.text.includes("How to read the score"), "the document marks the demo brand and explains the brand score");
const titles = ["About", "Scorecard", "Campaigns & spend", "Funnel fill", "Narratives", "Website movement", "Audience", "Brand connect", "SEO achievements", "Findings", "Gaps"];
ok(titles.every((t) => X.sheets.includes(t)), "the workbook has a sheet per section plus scorecard, findings and gaps", X.sheets.join(" | "));
ok(X.rows && X.rows["Campaigns & spend"] === doc.sections[0].facts.length + 1 && X.rows["Findings"] === doc.sections.reduce((a, x) => a + x.findings.length, 0) + 1, "the workbook lists every fact and every finding");
const f1 = doc.sections[0].findings[0];
ok(f1 && D.text.includes(f1.title) && X.text.includes(f1.title), "a finding is printed in the document and the workbook", f1?.title);
if (process.env.REPORT_KEEP) { fs.mkdirSync(process.env.REPORT_KEEP, { recursive: true }); for (const p of Object.values(paths)) fs.copyFileSync(p, path.join(process.env.REPORT_KEEP, path.basename(p))); }

// 4. a council read for exactly this period is carried and labelled
const HEAD = "The council agrees that search did the heavy lifting this period.";
const synthesis = { headline: HEAD, summary_md: "Paid reach held.\n\n- **Search** grew\n- Meta was steady", decisions: ["Keep the search budget where it is."], watchouts: ["Reach is a floor, not a count."],
  findings: [{ title: "Council finding on the whole picture", body: "The figures point one way.", evidence: ["perf.spend"], agree: 3, of: 4, confidence: "high", kind: "win", action: "Hold the plan.", horizon: "now" }] };
const panel = [1, 2, 3, 4].map((i) => ({ seat: `Analyst ${i}`, provider: "test", model: "test/model", ok: i < 4, ms: 1, cost_usd: null, findings: 1 })).concat([{ seat: "Chair", provider: "test", model: "test/model", ok: true, ms: 1, cost_usd: null, findings: 1 }]);
for (const section of ["overview", "seo"]) await tx([tenantId], (q) => q.q(
  `insert into insight_runs (tenant_id, campaign_id, section, from_date, to_date, question, mode, facts, panel, synthesis, verification) values ($1,$2,$3,$4,$5,'','council','[]'::jsonb,$6::jsonb,$7::jsonb,$8::jsonb)`,
  [tenantId, campaignId, section, S.period.from, S.period.to, JSON.stringify(panel), JSON.stringify(synthesis), JSON.stringify({ checked: 1, rejected: [], by: null })]));
const reads1 = await reportReads(S);
ok(reads1.overview === "council" && reads1.council_sections.join() === "SEO achievements" && reads1.rules_sections.length === 6, "reportReads sees the council reads");
const before = (await listExports(tenantId, campaignId)).length;
const R2 = await buildReport(S, { formats: ["docx"] });
const D2 = read(path.join(dir, R2.files[0].filename));
ok(R2.read === "council" && R2.council_sections.join() === "SEO achievements", "the build reports which sections carry a council read");
ok(D2.text.includes(HEAD) && D2.text.includes("Insight council read of the whole picture") && D2.text.includes("3 of 4 analysts answered") && D2.text.includes("Keep the search budget where it is.") && D2.text.includes("3 of 4 analysts agree"), "the document carries the council headline, decisions and agreement, labelled as a council read");
ok(D2.text.includes("Rules read"), "sections without a council read stay labelled as rules reads");
const after = await listExports(tenantId, campaignId);
ok(after.length === before && after.filter((x) => x.kind === "docx").length === 1 && after.find((x) => x.kind === "docx")!.id !== R.files[0].id, "building again replaces the file of the same kind");

// 5. a period with no data fails with a plain reason, and the job wrapper records it
const EMPTY = await scopeFor(tenantId, campaignId, { from: "2019-01-01", to: "2019-01-31" });
const job0 = await startReportJob(EMPTY, { formats: ["xlsx"] });
let j = await latestReportJob(EMPTY);
for (let i = 0; i < 600 && j?.status === "running"; i++) { await new Promise((r) => setTimeout(r, 500)); j = await latestReportJob(EMPTY); }
ok(job0.status === "running" && j && j.status !== "running", "the job for an empty period ends", `${j?.status}: ${(j?.error ?? `${j?.result?.files.length} file(s), ${j?.result?.gaps} gaps`).slice(0, 160)}`);
ok(j?.status === "failed" ? !!j.error && j.error.length > 10 : (j?.result?.gaps ?? 0) > 0, "an empty period gives a plain reason or a report made of gaps, never placeholder figures");

// 6. the job wrapper on the real period
const job = await startReportJob(S, { formats: ["xlsx", "pptx"] });
ok(job.status === "running" && job.kind === "report", "startReportJob returns a running job of kind report");
let jj = await latestReportJob(S);
for (let i = 0; i < 600 && jj?.status === "running"; i++) { await new Promise((r) => setTimeout(r, 500)); jj = await latestReportJob(S); }
ok(jj?.status === "done" && jj.result?.files.length === 2 && jj.log.length > 5, "the job finishes with two files and a work log", `${jj?.status} · ${jj?.log.length} log lines${jj?.error ? ` · ${jj.error}` : ""}`);
let threw = "";
try { await buildReport(S, { formats: [] }); } catch (e) { threw = (e as Error).message; }
ok(/at least one format/.test(threw), "no format is refused in words");

console.log(`\n${failed ? `${failed} FAILED` : "all passed"} in ${((Date.now() - T0) / 1000).toFixed(0)} s`);
process.exit(failed ? 1 : 0);
