// Narratives test (slice B2): scratch database, demo brand, three stages, then classification, the board and the facts.
//   BMM_DATA_DIR=$(mktemp -d) BMM_LLM=off BMM_PROVIDERS=off BMM_AUTO_PULL=off BMM_SCHEDULER=off node --conditions=react-server --import tsx scripts/narr-test.mts
import { tx } from "@/server/db";
import { runPy } from "@/server/py";
import { guardText } from "@/server/qa/guard";
import { NARRATIVE_THEMES } from "@/lib/measure";
import { checker, scopeFor, setup } from "./funnel-setup.mts";
import { narrativeBoard, summary } from "@/server/measure/narratives";
import { narrativeFacts } from "@/server/measure/narratives/facts";
import { seedNarrativeDemo } from "@/server/measure/narratives/demo";
import { classifyJob, classifyNarratives, correctNarrative, startClassify } from "@/server/measure/narratives/classify";
import type { Cell } from "@/server/measure/narratives/types";

const { ok, failed } = checker();
const t0 = Date.now();
const { tenantId, campaignId } = await setup();
const KEYS = new Set<string>(NARRATIVE_THEMES.map((t) => t.key));
const near = (a: number, b: number, tol = 1e-6) => Math.abs(a - b) <= tol * Math.max(1, Math.abs(b));
type MapRow = { entity_key: string; narrative_text: string; theme: string; method: string; confidence: number | null; hook: string; tone: string };
const readMap = () => tx([tenantId], (q) => q.q<MapRow>(`select entity_key, narrative_text, theme, method, confidence, hook, tone from narrative_map where campaign_id = $1 order by entity_key`, [campaignId]));

// 1. the demo classification (rules only, deterministic)
await tx([tenantId], (q) => q.q(`delete from narrative_map where campaign_id = $1`, [campaignId]));
await seedNarrativeDemo(tenantId, campaignId);
const first = await readMap();
await seedNarrativeDemo(tenantId, campaignId);
const map = await readMap();
ok(map.length > 0 && JSON.stringify(first) === JSON.stringify(map), "seedNarrativeDemo classifies the demo ads, the same way on every run", `${map.length} ads, ${new Set(map.map((m) => m.narrative_text)).size} distinct messages`);
const spenders = await tx([tenantId], (q) => q.q<{ k: string }>(`select lower(concat_ws('|', platform, campaign, adset, ad)) k from fact_daily where campaign_id = $1 group by 1 having sum(spend) > 0`, [campaignId]));
const mapped = new Set(map.map((m) => m.entity_key));
ok(spenders.length > 0 && spenders.every((x) => mapped.has(x.k)), "every ad entity with spend is in narrative_map", `${spenders.length} entities`);
ok(map.every((m) => KEYS.has(m.theme)), "every theme is a NARRATIVE_THEMES key", [...new Set(map.map((m) => m.theme))].join(", "));
ok(map.every((m) => ["rules", "cluster", "model", "manual"].includes(m.method) && m.hook && m.tone), "every row carries a method, a hook and a tone", Object.entries(map.reduce<Record<string, number>>((a, m) => ((a[m.method] = (a[m.method] ?? 0) + 1), a), {})).map(([k, v]) => `${k} ${v}`).join(", "));
const byText = new Map<string, Set<string>>();
for (const m of map) byText.set(m.narrative_text, (byText.get(m.narrative_text) ?? new Set()).add(m.theme));
ok([...byText.values()].every((x) => x.size === 1), "one decision per distinct message");

// 2. the board
const s = await scopeFor(tenantId, campaignId);
const b = await narrativeBoard(s, { fresh: true });
const tot = (await tx([tenantId], (q) => q.one<{ spend: number }>(`select sum(spend)::float8 spend from fact_daily where campaign_id = $1 and date between $2 and $3`, [campaignId, s.period.from, s.period.to])))!.spend;
const cells = b.matrix.rows.flatMap((r) => Object.values(r.cells).filter((c): c is Cell => !!c));
ok(near(cells.reduce((a, c) => a + c.totals.spend, 0), tot) && near(b.themes.reduce((a, t) => a + t.spend, 0), tot) && near(b.total_spend, tot), "matrix spend sums to the period's total spend", `${tot.toFixed(2)} over ${cells.length} cells`);
ok(cells.every((c) => ["working", "mixed", "not_working", "thin"].includes(c.verdict)) && cells.filter((c) => c.verdict !== "thin").every((c) => c.lead && c.lead.low != null && c.lead.high != null && c.lead.sample),
  "every verdict carries its interval and its sample", cells.map((c) => `${c.key}@${c.platform}:${c.verdict}`).join(" "));
for (const [kind, rows] of [["hooks", b.hooks], ["offers", b.offers], ["tones", b.tones]] as const) ok(rows.length > 0 && near(rows.reduce((a, r) => a + r.spend, 0), tot), `${kind} cover all spend`, rows.map((r) => r.key).slice(0, 6).join(", "));
ok(b.themes.every((t) => t.top_creatives.length > 0 && t.top_creatives.every((c) => c.text)) && b.themes.some((t) => t.top_creatives.some((c) => c.creative_url)), "themes list their top creatives with copy and a thumbnail");
ok(b.themes.some((t) => t.fatigue && t.fatigue.weeks.length >= 6 && t.fatigue.status !== "thin"), "fatigue is read from the weekly click-through rate", b.themes.map((t) => `${t.key}:${t.fatigue?.status}`).join(" "));
const check = await runPy<{ ok: boolean; key: string; working_on: string[]; not_working_on: string[] }>("narratives_demo_check", { cells: cells.map((c) => ({ key: c.key, platform: c.platform, verdict: c.verdict })) });
ok(check.ok, "the demo shows a narrative working on one platform and not on another", `${check.key}: working on ${check.working_on.join()}, not on ${check.not_working_on.join()}`);
const sm = await summary(s);
ok(sm.in_play.now === b.tiles.in_play.now && sm.working_spend_share.now != null, "summary(s) returns the headline deltas", `${sm.in_play.now} themes, ${(100 * (sm.working_spend_share.now ?? 0)).toFixed(0)}% of spend on working narratives`);

// 3. the verdict command on constructed rows
type Row = { theme: string; platform: string; stage: string; date: string; spend: number; impressions: number; clicks: number; conversions: number };
const days = Array.from({ length: 30 }, (_, i) => `2026-09-${String(i + 1).padStart(2, "0")}`);
const mk = (theme: string, rate: number, clicks = 400, imp = 20000): Row[] => days.map((date, i) => ({ theme, platform: "meta", stage: "conversion", date, spend: 5000, impressions: imp, clicks, conversions: Math.round(clicks * rate * (1 + ((i % 5) - 2) * 0.04)) }));
const verdictOf = async (rows: Row[], key = "a") => (await runPy<{ theme: { cells: Cell[] } }>("narratives_verdicts", { rows, dims: ["theme"], fatigue: false })).theme.cells.find((c) => c.key === key)!;
const better = await verdictOf([...mk("a", 0.08), ...mk("b", 0.04)]), worse = await verdictOf([...mk("a", 0.02), ...mk("b", 0.04)]);
ok(better.verdict === "working" && worse.verdict === "not_working", "the verdict flips with a clearly better and a clearly worse row", `better: ${better.verdict} (${(100 * better.lead!.delta!).toFixed(0)}%, ${(100 * better.lead!.low!).toFixed(0)} to ${(100 * better.lead!.high!).toFixed(0)}) · worse: ${worse.verdict} (${(100 * worse.lead!.delta!).toFixed(0)}%)`);
const same = await verdictOf([...mk("a", 0.04), ...mk("b", 0.04)]);
ok(same.verdict === "mixed", "no real difference is not called a win", same.verdict);
const thin = await verdictOf([...days.slice(0, 5).map((date) => ({ theme: "a", platform: "meta", stage: "conversion", date, spend: 50, impressions: 300, clicks: 6, conversions: 1 })), ...mk("b", 0.04)]);
ok(thin.verdict === "thin" && !!thin.reason, "a cell under the minimums is thin, with the reason", thin.reason);
const alone = await verdictOf(mk("a", 0.08));
ok(alone.verdict === "thin" && /No other narrative/.test(alone.reason), "a narrative with nothing to compare with is thin", alone.reason);
const empty = await narrativeBoard(await scopeFor(tenantId, campaignId, { from: "2001-01-01", to: "2001-01-31" }), { fresh: true }).catch((e: Error) => e);
ok(!(empty instanceof Error) && empty.themes.length === 0 && empty.gaps.some((g) => /No paid delivery is stored/.test(g)), "a period with no delivery gives an empty board with the reason, not an error", empty instanceof Error ? empty.message : empty.gaps[0]);

// 4. no model available: the rules results stand; a manual correction survives a re-classification
const before = await readMap();
const lines: string[] = [];
const res = await classifyNarratives(s, (l) => lines.push(l), { force: true });
const afterRun = await readMap();
ok(process.env.BMM_LLM !== "off" || (res.low_confidence === 0 ? res.model === "not_needed" : res.model === "unavailable"), "LLMUnavailable is caught", `model: ${res.model}${res.model_note ? ` — ${res.model_note}` : ""}`);
ok(JSON.stringify(before) === JSON.stringify(afterRun) && lines.some((l) => /No model is available|settled without a model/.test(l)), "the rules results are intact after the model step could not run", lines.at(-1));
const target = afterRun.find((m) => m.theme !== "trust_proof")!;
const fixed = await correctNarrative(s, target.entity_key, { theme: "trust_proof" });
const sameText = afterRun.filter((m) => m.narrative_text === target.narrative_text).length;
ok(fixed.updated === sameText, "a correction applies to every ad with the same message", `${fixed.updated} ads`);
const job = await startClassify(s, { force: true });
let j = await classifyJob(s);
for (let i = 0; i < 240 && j?.status === "running"; i++) { await new Promise((r) => setTimeout(r, 250)); j = await classifyJob(s); }
ok(job.status === "running" && j?.status === "done" && (j.log?.length ?? 0) > 0, "re-classify runs as a background job with a live log", `${j?.status} · ${j?.log?.length} log lines`);
const kept = (await readMap()).filter((m) => m.narrative_text === target.narrative_text);
ok(kept.length === sameText && kept.every((m) => m.theme === "trust_proof" && m.method === "manual"), "a manual correction survives a re-classification");
const b2 = await narrativeBoard(s);
ok(b2.themes.some((t) => t.key === "trust_proof") && b2.classified.by_method.manual === 1, "the board is recomputed after a correction");
await tx([tenantId], (q) => q.q(`delete from narrative_map where campaign_id = $1`, [campaignId]));
await seedNarrativeDemo(tenantId, campaignId);

// 5. the fact pack
const pack = await narrativeFacts(await scopeFor(tenantId, campaignId));
const ids = pack.facts.map((x) => x.id);
ok(pack.facts.length >= 25 && new Set(ids).size === ids.length && ids.every((i) => i.startsWith("nar.")), "≥ 25 facts, unique ids, all nar.*", `${pack.facts.length} facts`);
const fc = new Map(pack.facts.map((x) => [x.id, { display: x.display }]));
const problems = [pack.rules.headline, ...pack.rules.findings.flatMap((x) => [x.title, x.body, x.action ?? ""])].flatMap((t) => guardText(t, fc, { allow: pack.allow }).problems);
ok(pack.rules.findings.length >= 3 && problems.length === 0, "every figure in the rules findings is a fact (guardText)", problems.length ? problems.map((p) => `${p.figure} in “${p.sentence.slice(0, 80)}”`).join(" | ") : `${pack.rules.findings.length} findings: ${pack.rules.headline}`);
ok(pack.rules.findings.every((x) => x.evidence.length > 0 && x.evidence.every((e) => fc.has(e))), "every finding cites facts that exist");

console.log(failed() ? `\n${failed()} check(s) FAILED` : `\nAll narrative checks passed in ${((Date.now() - t0) / 1000).toFixed(1)} s`);
process.exit(failed() ? 1 : 0);
