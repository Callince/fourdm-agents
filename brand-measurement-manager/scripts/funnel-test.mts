// Funnel fill test (slice B2): scratch database, demo brand, three stages, then the demo plan and the module.
//   BMM_DATA_DIR=$(mktemp -d) BMM_LLM=off BMM_PROVIDERS=off BMM_AUTO_PULL=off BMM_SCHEDULER=off node --conditions=react-server --import tsx scripts/funnel-test.mts
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { tx } from "@/server/db";
import { guardText } from "@/server/qa/guard";
import { checker, scopeFor, setup } from "./funnel-setup.mts";
import { funnelDetail, funnelFill, summary } from "@/server/measure/funnel";
import { funnelFacts } from "@/server/measure/funnel/facts";
import { seedFunnelDemo } from "@/server/measure/funnel/demo";
import { addSegments, deleteSegment, importPlan, listPlan, reorderPlan, suggestPlan, updateSegment } from "@/server/measure/funnel/plan";

const { ok, failed } = checker();
const t0 = Date.now();
const { tenantId, campaignId } = await setup();
const near = (a: number, b: number, tol = 0.01) => Math.abs(a - b) <= tol * Math.max(1, Math.abs(b));

// 0. no plan yet: an honest empty result
let s = await scopeFor(tenantId, campaignId);
await tx([tenantId], (q) => q.q(`delete from audience_plan where campaign_id = $1`, [campaignId]));
const empty = await funnelDetail(s, { fresh: true });
ok(!empty.has_plan && empty.segments.length === 0 && empty.total.fill == null && empty.gaps.some((g) => /No audience plan/.test(g)), "no plan → no fill, and a gap that says so");
ok(near(empty.unplanned.spend, empty.all_delivery.spend), "no plan → all delivery is unplanned");

// 1. the demo plan
await seedFunnelDemo(tenantId, campaignId);
await seedFunnelDemo(tenantId, campaignId);
const plan = await listPlan(tenantId, campaignId);
ok(plan.length >= 6 && plan.length <= 9, "seedFunnelDemo writes 6–9 segments, and is idempotent", `${plan.length} segments`);
s = await scopeFor(tenantId, campaignId);
const f = await funnelDetail(s);
const typed = await funnelFill(s);
ok(typed.segments.length === plan.length && typed.stages.length === 4, "funnelFill(s) returns every segment and the four stages", `${s.period.from} → ${s.period.to}`);

// 2. the reach rule
const obs = f.segments.filter((x) => x.reached.basis === "observed" && x.reached.value != null);
const est = f.segments.filter((x) => x.reached.basis === "estimated" && x.reached.value != null);
ok(obs.length > 0, "segments with one exact reach row are observed", obs.map((x) => `${x.name}: ${Math.round(x.reached.value!)}`).join(" · "));
const exact = await tx([tenantId], (q) => q.one<{ reach: number }>(
  `select reach::float8 reach from ad_reach where tenant_id = $1 and level = 'campaign' and lower(campaign) like '%s2-range%' and period_start = $2 and period_end = $3`, [tenantId, s.period.from, s.period.to]));
const range = f.segments.find((x) => /EV-interest/.test(x.name))!;
ok(exact && range.reached.basis === "observed" && range.reached.value === exact.reach, "an observed figure equals the platform's ad_reach row for the period", `${range.reached.value} = ${exact?.reach}`);
ok(est.length > 0 && est.every((x) => x.reached.low! <= x.reached.value! && x.reached.value! <= x.reached.high! && (x.available.value == null || x.reached.high! <= x.available.value || x.reached.low! > x.available.value)),
  "without one: estimated, low ≤ value ≤ high ≤ available", est.map((x) => `${x.name}: ${Math.round(x.reached.low!)}–${Math.round(x.reached.high!)} of ${x.available.value ?? "?"}`).join(" · "));
const noSize = f.segments.filter((x) => x.available.value == null);
ok(noSize.length === 1 && noSize[0].fill == null && noSize[0].reached.value != null, "fill is null when the available audience is null (the honest gap)", noSize.map((x) => x.name).join());
const fills = f.segments.filter((x) => x.fill != null).map((x) => x.fill!);
ok(fills.some((v) => v >= 0.8) && fills.some((v) => v < 0.15), "the demo shows one segment nearly filled and one barely touched", f.segments.map((x) => `${x.name.slice(0, 22)} ${x.fill == null ? "–" : (x.fill * 100).toFixed(0) + "%"}`).join(" · "));
ok(f.stages.some((x) => x.available_overlap), "one stage has its overlap flagged", f.stages.filter((x) => x.available_overlap).map((x) => x.label).join());

// 3. totals reconcile with fact_daily
const tot = (await tx([tenantId], (q) => q.one<{ spend: number; impressions: number }>(
  `select sum(spend)::float8 spend, sum(impressions)::float8 impressions from fact_daily where campaign_id = $1 and date between $2 and $3`, [campaignId, s.period.from, s.period.to])))!;
const matched = f.segments.reduce((a, x) => a + x.spend, 0), matchedImp = f.segments.reduce((a, x) => a + x.impressions, 0);
ok(near(f.all_delivery.spend, tot.spend, 1e-6) && near(f.all_delivery.impressions, tot.impressions, 1e-9), "total spend and impressions equal the fact_daily sums", `${tot.spend.toFixed(2)} · ${tot.impressions}`);
ok(Math.abs(f.unplanned.spend - (tot.spend - matched)) < 0.01 && Math.abs(f.unplanned.impressions - (tot.impressions - matchedImp)) < 0.5 && f.unplanned.spend > 0, "unplanned = total − matched, exactly", `${f.unplanned.spend.toFixed(2)} on ${f.unplanned.entities} entities (${f.unplanned.rows.map((r) => r.campaign).join(", ")})`);
ok(near(f.stages.reduce((a, x) => a + x.spend, 0), matched, 1e-6) && near(f.total.spend, matched, 1e-6), "stage spend adds up to segment spend");

// 4. a period with no exact row, the flight to date, the curve and the pace
const oct = await scopeFor(tenantId, campaignId, { from: "2026-10-05", to: "2026-10-25" });
const fo = await funnelDetail(oct);
const withR = fo.segments.filter((x) => x.reached.value != null);
const estO = withR.filter((x) => x.reached.basis === "estimated");
ok(estO.length >= 4 && estO.every((x) => x.reached.low! <= x.reached.high!) && fo.segments.find((x) => /EV-interest/.test(x.name))!.reached.basis === "estimated",
  "three weeks inside the flight have no single row: reach becomes an estimate with a range", `${estO.length} estimated; observed only where delivery fits one weekly row: ${withR.filter((x) => x.reached.basis === "observed").map((x) => x.name).join(", ") || "none"}`);
ok(fo.segments.every((x) => x.to_date != null) && fo.to_date_period?.from === s.period.from && fo.headline.to_date != null, "achievement to date runs from the brief start to the period end", `${fo.to_date_period?.from} → ${fo.to_date_period?.to}`);
const curved = f.segments.filter((x) => x.curve);
ok(curved.length > 0 && curved.every((x) => x.curve!.points.every((p, i, a) => i === 0 || p.value >= a[i - 1].value - 1e-6)), "cumulative curves never fall", `${curved.length} curves, ${curved[0]?.curve?.points.length} weekly points`);
ok(curved.filter((x) => x.reached.basis === "observed").every((x) => near(x.curve!.points.at(-1)!.value, x.reached.value!, 0.001)), "a curve ends on the period's reported reach");
const paced = f.segments.filter((x) => x.pace);
ok(paced.length > 0 && paced.every((x) => x.pace!.targets.length === 2 && /saturation|linear/.test(x.pace!.method)), "pace to 50% and 80% names its method", paced.map((x) => `${x.name.slice(0, 16)}: ${x.pace!.kind} ${x.pace!.targets.map((t) => t.status).join("/")}`).join(" · "));
ok(f.headline.reach_delta.before != null || f.gaps.some((g) => /comparison period/.test(g)), "headline deltas compare with the previous period, or say why not");
const sm = await summary(s);
ok(sm.segments === plan.length && sm.fill.now === f.headline.fill.now, "summary(s) returns the headline deltas", `fill ${(100 * (sm.fill.now ?? 0)).toFixed(1)}% · reach ${Math.round(sm.reach.now ?? 0)}`);

// 5. plan CRUD, suggest, import
const [added] = (await addSegments(tenantId, campaignId, [{ name: "Test segment", funnel_stage: "retention", platform: "Meta", available_size: 1000, size_basis: "estimated", match: { campaign_like: ["nothing-matches-this"] } }])).slice(-1);
ok(added.name === "Test segment" && added.funnel_stage === "retargeting" && added.platform === "meta" && added.sort === plan.length, "add: stage and platform are normalised, the segment goes last");
const upd = await updateSegment(tenantId, campaignId, added.id, { available_size: 2500, name: "Renamed" });
ok(upd.available_size === 2500 && upd.name === "Renamed" && upd.match.campaign_like?.[0] === "nothing-matches-this", "update keeps what was not sent");
const after = await funnelDetail(await scopeFor(tenantId, campaignId));
ok(after.segments.length === plan.length + 1 && after.segments.at(-1)!.impressions === 0, "the cached result is recomputed after a plan edit");
const order = [added.id, ...plan.map((p) => p.id)];
ok((await reorderPlan(tenantId, campaignId, order))[0].id === added.id, "reorder");
ok((await deleteSegment(tenantId, campaignId, added.id)).deleted === 1 && (await listPlan(tenantId, campaignId)).length === plan.length, "delete");
ok((await funnelDetail(await scopeFor(tenantId, campaignId))).segments.length === plan.length, "the cached result is recomputed after a delete");
await reorderPlan(tenantId, campaignId, plan.map((p) => p.id));

const sug = await suggestPlan(s);
ok(sug.segments.length >= 6 && sug.segments.every((x) => x.spend > 0 && x.available_size == null), "suggest: one segment per platform × stage × audience type that spent", `${sug.segments.length} suggestions`);
ok(near(sug.segments.reduce((a, x) => a + x.spend, 0), tot.spend, 1e-6), "suggested segments cover all delivery between them");

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bmm-funnel-test-"));
const csv = path.join(dir, "plan.csv");
fs.writeFileSync(csv, ["Name,Stage,Platform,Available audience,Planned reach,Budget,Campaign contains",
  ...plan.map((p) => [`"${p.name}"`, p.funnel_stage, p.platform, p.available_size ?? "", p.planned_reach ?? "", p.planned_budget ?? "", (p.match.campaign_like ?? []).join("; ")].join(","))].join("\n"));
const imp = await importPlan({ path: csv, filename: "plan.csv" });
ok(imp.segments.length === plan.length && imp.segments.every((x, i) => x.name === plan[i].name && (x.available_size ?? null) === plan[i].available_size && (x.planned_reach ?? null) === plan[i].planned_reach && normEq(x.funnel_stage, plan[i].funnel_stage)),
  "import: a CSV of the plan reads back the same names, stages, sizes and planned reach", `${imp.segments.length} rows · ${imp.warnings.length} notes`);
function normEq(a: string | undefined, b: string) { return (a ?? "") === b; }
const saved = await addSegments(tenantId, campaignId, imp.segments, { replace: true });
ok(saved.length === plan.length && saved.every((x) => x.origin === "import"), "import round-trip: the imported plan saves");
const bad = await importPlan({ path: path.join(dir, "missing.csv"), filename: "missing.csv" }).then(() => null, (e: Error) => e);
ok(bad && (bad as { status?: number }).status === 422, "import: an unreadable file is a 422, not a crash", bad?.message);
fs.rmSync(dir, { recursive: true, force: true });
await seedFunnelDemo(tenantId, campaignId);

// 6. exact reach from the connector: absent or present, the call is handled
const { exactReach } = await import("@/server/measure/funnel/reach");
const er = await exactReach(tenantId, s.period);
ok(typeof er.available === "boolean" && typeof er.message === "string" && er.message.length > 0, "pullExactReach absence (or presence) is handled", `${er.available ? "available" : "not available"}: ${er.message}`);

// 7. the fact pack
const pack = await funnelFacts(await scopeFor(tenantId, campaignId));
const ids = pack.facts.map((x) => x.id);
ok(pack.facts.length >= 25 && new Set(ids).size === ids.length && ids.every((i) => i.startsWith("fun.")), "≥ 25 facts, unique ids, all fun.*", `${pack.facts.length} facts`);
const cells = new Map(pack.facts.map((x) => [x.id, { display: x.display }]));
const problems = [pack.rules.headline, ...pack.rules.findings.flatMap((x) => [x.title, x.body, x.action ?? ""])].flatMap((t) => guardText(t, cells, { allow: pack.allow }).problems);
ok(pack.rules.findings.length >= 3 && problems.length === 0, "every figure in the rules findings is a fact (guardText)", problems.length ? problems.map((p) => `${p.figure} in “${p.sentence.slice(0, 80)}”`).join(" | ") : `${pack.rules.findings.length} findings`);
ok(pack.rules.findings.every((x) => x.evidence.length > 0 && x.evidence.every((e) => cells.has(e))), "every finding cites facts that exist");

console.log(failed() ? `\n${failed()} check(s) FAILED` : `\nAll funnel checks passed in ${((Date.now() - t0) / 1000).toFixed(1)} s`);
process.exit(failed() ? 1 : 0);
