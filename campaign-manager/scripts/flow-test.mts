// Audience flow: segments from the plan → designed journey → site audit (Scrapy map + Selenium walk) → live
// comparison with GA4. Scratch DB, demo brand, no model.
//   PCM_DATA_DIR=<scratch> PCM_LLM=off node --conditions=react-server --import tsx scripts/flow-test.mts
import assert from "node:assert/strict";
import { fixture } from "./_fixture.mts";
import { tx } from "@/server/db";
import { runAgent } from "@/server/agents/pipeline";
import { codeFindings, readiness, runFlow, segmentsFromPlan, type Finding, type SegmentFlow } from "@/server/flow";
import { seedDemo as seedAds } from "@/server/pastdata/demo";
import { seedDemoRows } from "@/server/firstparty/demo";
import { ensureIndex, search } from "@/server/aiq/index";
import { getCampaign } from "@/server/campaigns";

let n = 0;
const ok = (m: string) => { n++; console.log("  ✓", m); };

// ── pure: segments ──
const L = (platform: string, medium: string, stage: string, rt = false, name = `${medium} ${stage}`) => ({ campaign_name: name, platform, medium, campaign_type: medium, funnel_stage: stage, audience: `aud ${name}`, narrative: "n", kpi: "CPL", budget: 100, is_retargeting: rt, funnel_outcome: "" });
const segs = segmentsFromPlan([L("Meta", "Instagram Reels", "Consideration"), L("Meta", "Facebook Feed", "Consideration"), L("Meta", "Lead forms", "Conversion"), L("Meta", "Retargeting", "Conversion", true), L("Google", "Search", "Conversion"), L("Google", "Performance Max", "Conversion"), L("Programmatic", "CTV / OTT", "Awareness")]);
assert.equal(segs.length, 6, "two Meta consideration lines are one segment");
assert.deepEqual(segs.find((s) => s.family === "google_search")!.channels, ["paid search"]);
assert.ok(segs.find((s) => s.retargeting)!.name.includes("retargeting"));
assert.equal(segs[0].utm.length, 2);
assert.match(segs[0].utm[0].utm_campaign, /^instagram_reels_consideration$/);
ok(`segments: 7 plan lines → ${segs.length} audience segments, each with its analytics match and campaign tagging`);

// ── pure: measured checks ──
const page = (o: Record<string, unknown> = {}) => ({ url: "https://x.test/lp", step: 1, title: "t", h1: ["h"], cta_above_fold: ["Book"], sticky_cta: true, forms: [], lead_form: null, timing: { load_ms: 900, dom_ready_ms: 300 }, tracking_tags: ["ga4", "meta_pixel", "gtm"], globals: {}, viewport_meta: true, overflow_x: false, small_tap_targets: 0, tel_links: 1, whatsapp_links: 1, has_proof: true, has_price: true, has_offer: true, privacy_link: true, console_errors: 0, screens_long: 2, first_screen_text: "x", ...o });
const flow = (name: string, family = "meta", stage = "Conversion"): SegmentFlow => ({ ...segs[0], name, family, stage, mindset: "", entry_url: "https://x.test/lp", entry_page: "lp", entry_reason: "", new_page_needed: false, steps: [], conversion_action: "lead", goal_words: "book", fallback: "", friction_to_remove: [], measurement: [] });
const form = (k: number, o = {}) => ({ fields: Array.from({ length: k }, (_, i) => ({ name: `f${i}`, type: i ? "text" : "tel", required: true })), submit: "Go", consent: true, hidden_utm: true, above: true, ...o });
const good = codeFindings([{ entry: "https://x.test/lp", segments: ["A"], steps: [page({ forms: [form(4)], lead_form: form(4) })], reached_form: true, steps_to_form: 1, notes: [], call_or_whatsapp_only: false }] as never, [flow("A")], { has_thank_you_page: true });
assert.equal(good.length, 0, JSON.stringify(good));
assert.equal(readiness(good).verdict, "Ready to start");
const bad = codeFindings([{ entry: "https://x.test/lp", segments: ["A"], steps: [page({ tracking_tags: [], cta_above_fold: [], viewport_meta: false, timing: { load_ms: 7200, dom_ready_ms: 1 }, privacy_link: false })], reached_form: false, steps_to_form: null, notes: [], call_or_whatsapp_only: false }] as never, [flow("A")], { has_thank_you_page: false });
const has = (f: Finding[], rx: RegExp, sev: string) => f.some((x) => rx.test(x.issue) && x.severity === sev);
assert.ok(has(bad, /No lead form could be reached/, "blocker") && has(bad, /No Meta pixel/, "blocker") && has(bad, /No call to action on the first screen/, "high") && has(bad, /not set up for phones/, "high") && has(bad, /7\.2 s to load/, "high") && has(bad, /thank-you/, "medium"));
assert.ok(!bad.some((x) => /Google tag/.test(x.issue)), "no Google requirement for a Meta-only plan");
assert.match(readiness(bad).verdict, /Not ready/);
assert.ok(has(codeFindings([{ entry: "e", segments: ["A"], steps: [page({ forms: [form(9, { consent: false, hidden_utm: false })], lead_form: form(9, { consent: false, hidden_utm: false }) })], reached_form: true, steps_to_form: 3, notes: [], call_or_whatsapp_only: false }] as never, [flow("A")], { has_thank_you_page: true }), /asks for 9 fields/, "high"));
ok("measured checks: a sound page raises nothing; a broken one raises the right blockers, graded by severity");

// ── end to end on the demo brand ──
const f = await fixture();
await seedAds(f.tenantId, f.campaignId);
await seedDemoRows(f.tenantId, f.campaignId);
for (const a of ["past", "objective", "budget", "algorithms", "benchmarks", "architect"] as const) await runAgent(f.tenantId, f.campaignId, a);
const doc = async (kind: string) => (await tx([f.tenantId], (q) => q.one<{ status: string; output: any; markdown: string; mode: string; error: string | null; log: { msg: string }[] }>(`select status, output, markdown, mode, error, log from flow_docs where campaign_id = $1 and kind = $2`, [f.campaignId, kind])))!;

assert.ok(!(await runFlow(f.tenantId, f.campaignId, "audit")), "the audit refuses to run before the design");
assert.match((await doc("audit")).error!, /Design the audience flow first/);
ok("order is enforced: no audit before the design");

assert.ok(await runFlow(f.tenantId, f.campaignId, "design"));
const d = await doc("design");
assert.equal(d.mode, "rules");
assert.ok(d.output.segments.length >= 4 && d.output.segments.every((s: SegmentFlow) => s.steps.length >= 2 && s.entry_url));
assert.ok(d.output.utm_plan.length >= d.output.segments.length);
assert.match(d.markdown, /Baseline flow/);
ok(`design: ${d.output.segments.length} segments, each with an entry page and ${d.output.segments[0].steps.length}-step journey; ${d.output.utm_plan.length} lines tagged; ${d.output.site_pages} site pages mapped`);

assert.ok(await runFlow(f.tenantId, f.campaignId, "audit"), (await doc("audit")).error ?? "");
const a = await doc("audit");
assert.ok(a.output.browser.ok, `browser: ${a.output.browser.error}`);
assert.ok(a.output.journeys.length >= 1 && a.output.journeys.every((j: any) => j.steps.length >= 1));
const ride = a.output.journeys.find((j: any) => /test-ride/.test(j.entry));
assert.ok(ride?.reached_form && ride.steps_to_form === 1 && ride.steps[0].lead_form.fields.length >= 5);
assert.ok(a.output.findings.length >= 2 && a.output.findings.every((x: Finding) => x.fix && x.segments.length));
assert.ok(a.output.findings.some((x: Finding) => /fields/.test(x.issue)), "the long demo form is caught");
assert.ok(!a.output.findings.some((x: Finding) => /No Meta pixel|No Google tag/.test(x.issue)), "tags present on the demo site are not reported missing");
assert.equal(a.output.readiness.score, readiness(a.output.findings).score);
ok(`audit: ${a.output.journeys.length} journeys walked in a phone browser; readiness ${a.output.readiness.score}/100 (${a.output.readiness.blockers} blockers, ${a.output.readiness.high} high, ${a.output.readiness.medium} medium, ${a.output.readiness.low} low)`);
for (const x of a.output.findings.slice(0, 4)) console.log(`     ↳ [${x.severity}] ${x.issue} — ${x.page}`);

assert.ok(await runFlow(f.tenantId, f.campaignId, "live"), (await doc("live")).error ?? "");
const l = await doc("live");
assert.ok(l.output.has_data && l.output.segments.length === d.output.segments.length);
const withTraffic = l.output.segments.filter((s: any) => s.status !== "no_traffic");
assert.ok(withTraffic.length >= 2);
for (const s of withTraffic) {
  assert.ok(s.on_flow_share >= 0 && s.on_flow_share <= 1);
  const tot = s.entry_pages.reduce((t: number, p: any) => t + p.share, 0);
  assert.ok(tot > 0.9 && tot < 1.0001, `entry-page shares of ${s.name} sum to ${tot}`);
  assert.equal(s.status === "on_flow", s.on_flow_share >= 0.5 && !s.deviations.length);
}
const dev = l.output.segments.filter((s: any) => s.status === "deviating");
assert.equal(l.output.quick_builds.length >= dev.reduce((t: number, s: any) => t + s.deviations.length, 0), true);
assert.match(l.markdown, /Designed flow against what is happening/);
ok(`live: ${withTraffic.length} segments with traffic — ${withTraffic.length - dev.length} on the designed flow, ${dev.length} deviating; ${l.output.quick_builds.length} quick builds; ${l.output.indistinguishable.length} group(s) analytics cannot tell apart`);
for (const s of withTraffic.slice(0, 3)) console.log(`     ↳ ${s.name}: ${(s.on_flow_share * 100).toFixed(0)}% enter on the designed page — ${s.reading}`);

// A failed refresh keeps the last good document.
await tx([f.tenantId], (q) => q.q(`delete from flow_docs where campaign_id = $1 and kind = 'design'`, [f.campaignId]));
assert.ok(!(await runFlow(f.tenantId, f.campaignId, "live")));
const l2 = await doc("live");
assert.ok(l2.output.has_data && l2.status === "done" && /Design the audience flow first/.test(l2.error!));
ok("a failed refresh keeps the last good document and records why");

// AIQ can answer from it.
await runFlow(f.tenantId, f.campaignId, "design");
const c = await getCampaign(f.tenantId, f.campaignId);
await ensureIndex(f.tenantId, c);
const hits = await search(f.tenantId, c.id, ["what is missing on the website before the campaign starts lead form fields"]);
assert.ok(hits.some((h) => h.source === "flow:audit"), hits.map((h) => h.source).join(","));
ok("the flow documents are in AIQ's knowledge base");

console.log(`\nFLOW OK — ${n} checks`);
process.exit(0);
