// Slice D: rule base, the shared market stores and their 7-day cache, and stages S0, S1, S3, S8 through runAgent — models and providers OFF.
//   PAM_DATA_DIR=$(mktemp -d) PAM_LLM=off PAM_PROVIDERS=off PAM_AUTO_PULL=off PAM_SCHEDULER=off node --conditions=react-server --import tsx scripts/d-test.mts
/* eslint-disable @typescript-eslint/no-explicit-any -- stage outputs are read as loose JSON here, exactly as downstream stages receive them */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fixture } from "./_fixture.mts";
import { sys, sysOne, tx } from "@/server/db";
import { getCampaign } from "@/server/campaigns";
import { createTenant } from "@/server/tenants";
import { demoBrief } from "@/server/demo/brief";
import { runAgent } from "@/server/agents/pipeline";
import { ensureRules, refreshRules, rulesFor } from "@/server/algo";
import { RULES, SHIPPED_AS_OF as RULES_AS_OF } from "@/server/algo/rules";
import { cacheState } from "@/server/market/cache";
import { seedDemo } from "@/server/market/demo";
import { marketFor } from "@/server/market";
import { recalibrate } from "@/server/market/calibrate";
import { googleAd, matchEntity, metaAd } from "@/server/market/normalise";
import { getCells, fillCells } from "@/server/cells";
import type { Gate } from "@/server/agents/types";

assert.equal(process.env.PAM_PROVIDERS, "off", "run with PAM_PROVIDERS=off");
const { agencyId, tenantId, campaignId } = await fixture();
type Run = { status: string; output: Record<string, any>; markdown: string; mode: string; gate: Gate; error: string | null; log: { msg: string }[] };
const runOf = async (t: string, cid: string, agent: string) => (await tx([t], (q) => q.one<Run>(`select status, output, markdown, mode, gate, error, log from agent_runs where campaign_id = $1 and agent = $2`, [cid, agent])))!;
const keysOf = (o: object, keys: string[], what: string) => { for (const k of keys) assert.ok(k in o, `${what}: output.${k} is missing`); };
const COMMON = ["actions", "evidence", "coverage"];

// ── S1 rule base ──
const seeded = await ensureRules();
assert.equal(seeded.rules, RULES.length);
assert.ok(RULES.length >= 40 && RULES.length <= 60, `${RULES.length} rules shipped`);
assert.equal((await ensureRules()).rules, RULES.length, "seeding twice changes nothing");
assert.ok(RULES.every((r) => /^https:\/\//.test(r.source_url) && r.source_title && r.confirm.length), "every rule names its source page");
const metaRules = await rulesFor(["meta"]);
assert.ok(metaRules.length >= 8 && metaRules.every((r) => r.platform === "meta"));
const learn = metaRules.find((r) => r.rule_key === "meta.learning.50_results")!;
assert.deepEqual([learn.check_def?.metric, learn.check_def?.threshold, learn.check_def?.window_days, learn.basis], ["results_per_adset_7d", 50, 7, "documented"]);
assert.equal(metaRules.find((r) => r.rule_key === "meta.learning.budget_change_20pct")!.basis, "observed", "practice is marked as practice");
// A rule refreshed after it was shipped keeps its newer date when a new version of the file is seeded.
await sys(`update algo_rules set as_of = $1::date + 10, version = 0, statement = 'old wording' where rule_key = 'meta.auction.total_value'`, [RULES_AS_OF]);
g_reset();
await ensureRules();
const kept = (await sysOne<{ d: number; statement: string }>(`select (as_of - $1::date)::int d, statement from algo_rules where rule_key = 'meta.auction.total_value'`, [RULES_AS_OF]))!;
assert.equal(kept.d, 10, "a re-seed never moves a refreshed date backwards");
assert.notEqual(kept.statement, "old wording", "…but a newer version of the rule replaces its wording");
await sys(`update algo_rules set as_of = $1::date where rule_key = 'meta.auction.total_value'`, [RULES_AS_OF]);
assert.deepEqual(await refreshRules(), { checked: 0, updated: 0, stale: 0 }, "with providers off the refresh reads nothing");
console.log(`  ✓ rule base: ${RULES.length} rules seeded idempotently, each with a source page; checks and practice/documented basis are stored`);
function g_reset() { (globalThis as unknown as { __pamRulesSeeded?: number }).__pamRulesSeeded = undefined; }

// ── normalisers (pure) ──
const ents = [{ name: "Ather Energy", key: "atherenergy.com", domain: "atherenergy.com", url: "", is_brand: false }, { name: "Ola Electric", key: "olaelectric.com", domain: "olaelectric.com", url: "", is_brand: false }];
const m = metaAd({ adArchiveId: "123", pageName: "Ather Energy", pageUrl: "https://www.facebook.com/atherenergy/", isActive: true, startDate: "2026-10-01", endDate: null, platforms: ["facebook", "instagram"], bodyText: "Book a test ride", title: "450X", ctaText: "Book Now", linkUrl: "https://www.atherenergy.com/450x", displayFormat: "VIDEO", imageUrls: [], videoUrls: ["https://v"] }, ents, "2026-11-26")!;
assert.deepEqual([m.competitor_key, m.ad_id, m.active, m.first_seen, m.last_seen, m.format, m.placements.length], ["atherenergy.com", "123", true, "2026-10-01", "2026-11-26", "video", 2]);
const m2 = metaAd({ ad_archive_id: "9", page_name: "Ola Electric", is_active: false, start_date: 1759276800, end_date: 1761868800, publisher_platform: ["FACEBOOK"], snapshot: { title: "S1 Pro", body: { text: "₹10,000 off" }, cta_text: "Shop now", link_url: "https://olaelectric.com/s1", display_format: "IMAGE", images: [{ original_image_url: "https://i" }] } }, ents, "2026-11-26")!;
assert.deepEqual([m2.competitor_key, m2.active, m2.first_seen, m2.format, m2.body], ["olaelectric.com", false, "2025-10-01", "image", "₹10,000 off"]);
assert.equal(metaAd({ adArchiveId: "5", pageName: "Sri Balaji EV Dealers", bodyText: "Ather Energy scooters here", linkUrl: "https://balaji.example" }, ents, "2026-11-26"), null, "a dealer that only mentions the brand is not the brand");
const gA = googleAd({ creativeId: "CR1", advertiserName: "Ather Energy Limited", firstShown: "2026-08-01", lastShown: "2026-11-25", format: "TEXT", startUrl: "https://adstransparency.google.com/?region=IN&domain=atherenergy.com", regionStats: [{ regionCode: "IN", surfaceServingStats: [{ surfaceCode: "SEARCH" }] }] }, ents, "2026-11-26")!;
assert.deepEqual([gA.competitor_key, gA.active, gA.format, gA.placements, gA.regions], ["atherenergy.com", true, "text", ["search"], ["IN"]]);
assert.equal(matchEntity({ names: ["Random Page"], urls: [] }, ents), null);
console.log("  ✓ normalisers: both Meta actor shapes and the Google shape map to store rows; pages that only mention a brand are dropped");

// ── S3 shared stores, demo seed, 7-day cache ──
const campaign = await getCampaign(tenantId, campaignId);
assert.deepEqual(await cacheState(campaign), { meta_ads: 0, google_ads: 0, fb_posts: 0, fb_comments: 0, seo: 0, brand: false }, "nothing is cached before the first pull");
const seed = await seedDemo(tenantId, campaignId);
assert.ok(seed.counts.market_ads > 400 && seed.counts.market_posts > 200 && seed.counts.calibration_points === 252, JSON.stringify(seed.counts));
const again = await seedDemo(tenantId, campaignId);
assert.deepEqual(again.counts, seed.counts, "seeding the demo market twice gives the same rows");
assert.equal((await sysOne<{ n: number }>(`select count(*)::int n from market_ads`))!.n, seed.counts.market_ads);
assert.equal((await sysOne<{ n: number }>(`select count(*)::int n from market_ads where not is_demo`))!.n, 0);
assert.equal((await sysOne<{ n: number }>(`select count(distinct brand_key)::int n from calibration_points where is_demo and platform = 'meta'`))!.n, 14, "a calibration panel of 14 synthetic client brands");
const cs = await cacheState(campaign);
assert.deepEqual([cs.meta_ads, cs.google_ads, cs.seo, cs.brand], [5, 5, 5, true], "after the pull every competitor is fresh in the shared cache");
const mk = await marketFor(campaign);
assert.equal(mk.entities.length, 6);
assert.ok(mk.ads.length > 300 && mk.posts.every((p) => p.platform !== "facebook"), "Facebook posts are a Deep-run extra");
console.log(`  ✓ demo market: ${seed.counts.market_ads} ads, ${seed.counts.market_posts} posts, ${seed.counts.calibration_points} calibration points; idempotent; cacheState sees all 5 competitors fresh`);

// ── the four stages, in dependency order ──
for (const a of ["brief", "algorithms", "market", "competitors"] as const) {
  const ok = await runAgent(tenantId, campaignId, a);
  const r = await runOf(tenantId, campaignId, a);
  assert.equal(ok, true, `${a} did not finish: ${r.error ?? r.log.slice(-3).map((l) => l.msg).join(" | ")}`);
  assert.equal(r.status, "done");
  assert.equal(r.mode, "rules", `${a}: with models off the stage writes from the computed numbers`);
  keysOf(r.output, COMMON, a);
  assert.ok(Array.isArray(r.gate.checks) && r.gate.checks.length > 0, `${a}: the gate lists its checks`);
  assert.ok(r.markdown.split(/\s+/).length > 150, `${a}: document is ${r.markdown.split(/\s+/).length} words`);
  // every token in the document resolves to a registered cell
  const cells = new Map((await getCells(tenantId, campaignId)).map((c) => [c.cell_id, { display: c.display }]));
  assert.deepEqual(fillCells(r.markdown, cells).missing, [], `${a}: unregistered tokens in the document`);
}
const S0 = await runOf(tenantId, campaignId, "brief");
keysOf(S0.output, ["intake", "understanding", "missing", "questions"], "brief");
keysOf(S0.output.intake, ["brand", "category", "geography", "objective_type", "objective", "window", "budget", "competitors", "kpis_promised", "audit_question"], "brief.intake");
keysOf(S0.output.understanding, ["product_truth", "price_tier", "audience", "tension", "category_dynamics", "basis"], "brief.understanding");
assert.equal(S0.output.understanding.basis, "brief", "no model → a brief-only reading that says so");
assert.ok(S0.gate.hard && S0.gate.passed && S0.output.intake.window.days >= 14);
assert.ok(S0.output.missing.some((x: string) => /lead or CRM sheet/.test(x)), "what the brief is missing is listed with what it costs");
console.log(`  ✓ S0 brief: hard gate passed (${S0.output.intake.window.days}-day window), brief-only reading, ${S0.output.missing.length} gap(s) listed`);

const S1 = await runOf(tenantId, campaignId, "algorithms");
keysOf(S1.output, ["rules", "stale_count", "platforms", "checks_for_s5", "kb_version", "last_refresh"], "algorithms");
keysOf(S1.output.rules[0], ["rule_key", "platform", "area", "title", "statement", "check_def", "source_title", "source_url", "as_of", "age_days", "stale", "basis"], "algorithms.rules[]");
keysOf(S1.output.checks_for_s5[0], ["rule_key", "platform", "metric", "level", "op", "threshold", "window_days"], "algorithms.checks_for_s5[]");
assert.ok(S1.output.platforms.includes("meta") && S1.output.platforms.includes("google_ads") && S1.output.platforms.includes("google_search"));
assert.ok(S1.output.checks_for_s5.some((k: any) => k.rule_key === "meta.learning.50_results" && k.threshold === 50) && S1.output.checks_for_s5.some((k: any) => k.rule_key === "google.tcpa.evaluate_30" && k.threshold === 30));
assert.equal(S1.gate.hard, false);
assert.equal(S1.output.stale_count, S1.output.rules.filter((r: any) => r.stale).length);
console.log(`  ✓ S1 algorithms: ${S1.output.rules.length} rules for ${S1.output.platforms.length} platforms, ${S1.output.checks_for_s5.length} checks for S5, ${S1.output.stale_count} stale`);

const S3 = await runOf(tenantId, campaignId, "market");
keysOf(S3.output, ["pulls", "brand_footprint", "cache_hits", "partial", "canary", "seo", "serp"], "market");
keysOf(S3.output.pulls[0], ["competitor", "key", "kind", "items", "cached", "cost_usd", "ok", "note", "source"], "market.pulls[]");
assert.equal(S3.output.partial, false);
assert.ok(S3.gate.passed && !S3.gate.hard);
assert.equal(S3.output.pulls.filter((p: any) => p.kind === "meta_ads").length, 5);
assert.ok(S3.output.pulls.every((p: any) => p.cached && p.cost_usd === 0), "a competitor already in the shared store is not pulled again");
assert.equal(S3.output.cache_hits, S3.output.pulls.length);
assert.ok(S3.output.brand_footprint.meta_ads > 0 && S3.output.seo.domains === 6 && S3.output.serp.keywords > 10);
assert.ok(!S3.output.pulls.some((p: any) => p.kind === "fb_posts"), "standard depth pulls no Facebook posts");
console.log(`  ✓ S3 market: ${S3.output.pulls.length} pulls, all ${S3.output.cache_hits} served from the shared 7-day cache at $0`);

const S8 = await runOf(tenantId, campaignId, "competitors");
keysOf(S8.output, ["competitors", "brand", "sov", "accuracy", "model", "partial", "notice"], "competitors");
const c0 = S8.output.competitors[0];
keysOf(c0, ["name", "key", "domain", "meta", "google", "organic", "themes", "offers", "hooks", "tone", "spend", "rank", "traffic", "completeness"], "competitors[]");
keysOf(c0.meta, ["active_ads", "total_ads", "new_per_week", "run_days_median", "formats", "placements"], "competitors[].meta");
keysOf(S8.output.sov, ["ad", "search", "social"], "sov");
keysOf(S8.output.accuracy, ["activity", "themes", "pairwise", "spend_band", "traffic"], "accuracy");
keysOf(S8.output.model, ["status", "n_brands", "method", "validation", "pairwise_accuracy", "band_coverage", "mape"], "model");
assert.equal(S8.output.competitors.length, 5);
assert.equal(S8.output.model.status, "ready");
assert.equal(S8.output.model.n_brands, 14);
assert.equal(S8.output.model.validation, "leave-one-brand-out");
assert.ok(/BayesianRidge/.test(S8.output.model.method), "the method actually used is named");
for (const x of S8.output.competitors) {
  assert.equal(x.spend.basis, "modelled");
  assert.ok(x.spend.shown && x.spend.low > 0 && x.spend.high > x.spend.low, `${x.name}: spend is a low–high range`);
  assert.ok(!("value" in x.spend) && !("mid" in x.spend), "never a point");
  assert.ok(x.themes.length && Math.abs(x.themes.reduce((s: number, t: any) => s + t.share, 0) - 1) < 0.02);
  assert.equal(x.rank.shown, S8.output.model.pairwise_accuracy >= 0.9, "rank shown only when pairwise accuracy ≥ 90%");
}
assert.equal(S8.output.brand.spend.basis === "observed" || S8.output.brand.spend.shown === false, true, "the brand's own spend is first-party or absent — never modelled");
for (const k of ["ad", "search", "social"]) { const tot = S8.output.sov[k].reduce((s: number, x: any) => s + (x.share ?? 0), 0); assert.ok(Math.abs(tot - 1) < 1e-6 || tot === 0, `sov.${k} sums to ${tot}`); }
assert.equal(S8.output.sov.ad.filter((x: any) => x.is_brand).length, 1);
assert.equal(S8.output.accuracy.pairwise.label, S8.output.model.pairwise_accuracy >= 0.9 ? "validated" : "directional");
assert.equal(S8.output.accuracy.spend_band.label, S8.output.model.band_coverage >= 0.8 ? "range" : "directional");
const s8cells = await getCells(tenantId, campaignId, "S8");
const ola = S8.output.competitors.find((x: any) => /Ola/.test(x.name));
const lowCell = s8cells.find((c) => c.cell_id === `S8.spend.${ola.cell}.low`)!;
assert.ok(lowCell && lowCell.basis === "modelled" && lowCell.high === ola.spend.high, "modelled cells carry their basis and band");
assert.ok(!s8cells.some((c) => /^S8\.spend\.[^.]+$/.test(c.cell_id) && c.basis === "modelled"), "no modelled point figure is registered");
assert.ok(/modelled/.test(S8.markdown) && S8.markdown.includes(`{{S8.spend.${ola.cell}.low}} – {{S8.spend.${ola.cell}.high}}`));
const tagged = (await sysOne<{ n: number; m: number }>(`select count(*) filter (where theme is not null)::int n, count(*) filter (where tag_method is not null and tag_confidence is not null)::int m from market_ads where is_demo`))!;
assert.ok(tagged.n > 400 && tagged.n === tagged.m, "the ladder wrote theme, tag_method and tag_confidence back to the shared store");
assert.equal((await tx([tenantId], (q) => q.one<{ n: number }>(`select count(*)::int n from ml_models where campaign_id = $1 and kind = 'spend_model'`, [campaignId])))!.n, 1);
console.log(`  ✓ S8 competitors: 5 competitors, model ready on ${S8.output.model.n_brands} brands — pairwise ${(S8.output.model.pairwise_accuracy * 100).toFixed(1)}%, band coverage ${(S8.output.model.band_coverage * 100).toFixed(1)}%; spend only as ranges; ${tagged.n} ads tagged`);

const viewOutputs: Record<string, unknown[]> = { brief: [S0.output], algorithms: [S1.output], market: [S3.output], competitors: [S8.output] };

// ── second S8 run: nothing is tagged again ──
assert.equal(await runAgent(tenantId, campaignId, "competitors"), true);
assert.equal((await runOf(tenantId, campaignId, "competitors")).output.tagging.new_items, 0, "a tagged creative is never tagged twice");

// ── ask before modelled ──
await tx([tenantId], (q) => q.q(`update campaigns set modelled_ok = null where id = $1`, [campaignId]));
assert.equal(await runAgent(tenantId, campaignId, "competitors"), true);
const hidden = await runOf(tenantId, campaignId, "competitors");
assert.ok(hidden.output.competitors.every((x: any) => !x.spend.shown && /confirmed/.test(x.spend.why_not) && !x.rank.shown && !x.traffic.shown), "modelled figures are computed but not shown, with the reason");
assert.ok(hidden.output.competitors.every((x: any) => x.spend.low > 0), "…they are still computed");
assert.ok(!(await getCells(tenantId, campaignId, "S8")).some((c) => /^S8\.(spend|traffic|rank)\..*\.(low|high)$/.test(c.cell_id)), "…and cannot be printed: no cell is registered");
assert.ok(!hidden.gate.passed && !hidden.gate.hard);
viewOutputs.competitors.push(hidden.output);
await tx([tenantId], (q) => q.q(`update campaigns set modelled_ok = true where id = $1`, [campaignId]));
console.log("  ✓ ask-before-modelled: without the brief's yes, ranges are computed, hidden with the reason, and not registered");

// ── drift pauses a metric ──
await sys(`insert into market_models (kind, is_demo, truth_unit, status, n_brands, n_points, pairwise_accuracy, band_coverage) values ('spend_model', true, 'INR', 'ready', 14, 168, 0.99, 0.99)`);
assert.equal(await runAgent(tenantId, campaignId, "competitors"), true);
const drift = await runOf(tenantId, campaignId, "competitors");
assert.equal(drift.output.model.status, "paused");
assert.ok(drift.output.model.paused.includes("spend_band") && drift.output.competitors.every((x: any) => !x.spend.shown && /Paused/.test(x.spend.why_not)));
await sys(`delete from market_models where pairwise_accuracy = 0.99`);
console.log("  ✓ drift of more than 10 points against the last calibration pauses the metric");

// ── S0 hard gate ──
await tx([tenantId], (q) => q.q(`update campaigns set end_date = current_date + 30 where id = $1`, [campaignId]));
assert.equal(await runAgent(tenantId, campaignId, "brief"), "gate");
const blocked = await runOf(tenantId, campaignId, "brief");
assert.ok(blocked.gate.hard && !blocked.gate.passed && /in the future/.test(blocked.gate.reason));
await tx([tenantId], (q) => q.q(`update campaigns set end_date = start_date + 6 where id = $1`, [campaignId]));
assert.equal(await runAgent(tenantId, campaignId, "brief"), "gate");
assert.match((await runOf(tenantId, campaignId, "brief")).gate.reason, /at least 14 days/);
await tx([tenantId], (q) => q.q(`update campaigns set end_date = $2::date where id = $1`, [campaignId, campaign.end_date]));
console.log("  ✓ S0 hard gate: a window in the future, or shorter than 14 days, stops the run with the reason");

// ── a REAL brand with the same competitors: providers off, demo rows invisible, model not calibrated ──
const real = await createTenant(agencyId, { name: "Real Scooters", domain: "realscooters.example" });
const b = demoBrief();
const realId = (await tx([real.id], (q) => q.one<{ id: string }>(
  `insert into campaigns (tenant_id, name, brand, category, brand_url, start_date, end_date, geography, competitors, objective, objective_type, platforms, depth, cost_cap_usd, modelled_ok, status, is_demo)
   values ($1,'Real audit','Real Scooters',$2,'https://realscooters.example',$3,$4,$5,$6::jsonb,'Leads','leads',$7::jsonb,'standard',2.5,true,'connected',false) returning id`,
  [real.id, b.category, b.start_date, b.end_date, b.geography, JSON.stringify(b.competitors), JSON.stringify(b.platforms)])))!.id;
const realCampaign = await getCampaign(real.id, realId);
assert.deepEqual([(await cacheState(realCampaign)).meta_ads, (await cacheState(realCampaign)).brand], [0, false], "demo pulls never count as cache for a real brand");
assert.equal((await marketFor(realCampaign)).ads.length, 0, "a real brand never reads a demo row");
for (const a of ["brief", "algorithms", "market", "competitors"] as const) assert.equal(await runAgent(real.id, realId, a), true, `real brand: ${a} — ${(await runOf(real.id, realId, a)).error}`);
const R3 = await runOf(real.id, realId, "market");
assert.ok(R3.output.partial && !R3.gate.passed && !R3.gate.hard, "providers off → the pillar is partial and the run goes on");
assert.ok(R3.output.pulls.every((p: any) => !p.ok) && R3.output.coverage.gaps.some((x: string) => /switched off/.test(x)));
const R8 = await runOf(real.id, realId, "competitors");
assert.equal(R8.output.model.status, "not_calibrated");
assert.equal(R8.output.model.n_brands, 0, "demo calibration points never calibrate a real brand's model");
assert.ok(R8.output.competitors.every((x: any) => x.spend.low === null && x.spend.high === null && !x.spend.shown && /at least 8/.test(x.spend.why_not)), "not calibrated → no spend range at all");
assert.equal(R8.output.accuracy.pairwise.label, "not_calibrated");
assert.ok(R8.output.partial && /No competitor spend is shown/.test(R8.output.notice));
assert.equal((await sysOne<{ n: number }>(`select count(*)::int n from market_ads where not is_demo`))!.n, 0);
assert.deepEqual(await recalibrate(), { brands: 0, points: 0, paused: [] }, "nothing to calibrate from: no real footprint and no true spend");
console.log("  ✓ real brand, providers off: S3 partial with the reason, S8 not calibrated — no spend range, no demo row used");

viewOutputs.market.push(R3.output);
viewOutputs.competitors.push(R8.output);

// ── the four stage views render from these outputs (a separate process: React's server renderer does not load under the react-server condition) ──
const file = path.join(os.tmpdir(), `pam-d-views-${process.pid}.json`);
fs.writeFileSync(file, JSON.stringify(viewOutputs));
try {
  process.stdout.write(execFileSync(process.execPath, ["--import", "tsx", "scripts/d-views.mts", file], { encoding: "utf8", env: { ...process.env, NODE_OPTIONS: "" } }));
} finally { fs.rmSync(file, { force: true }); }

console.log("\nslice D: all checks passed");
process.exit(0);
