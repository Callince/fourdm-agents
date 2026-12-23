/* eslint-disable @typescript-eslint/no-explicit-any -- a test reads stage output of any shape */
// Slice C test — S7 audience & funnel, against a SCRATCH database, models and paid services off.
//   PAM_DATA_DIR=$(mktemp -d) PAM_LLM=off PAM_PROVIDERS=off PAM_AUTO_PULL=off PAM_SCHEDULER=off node --conditions=react-server --import tsx scripts/c-test.mts
// It first tries the real path (slice A's seedDemo → slice B's `features` stage). When that does not yet fill
// fact_ga4_daily it loads a small synthetic fixture of its own (same campaign names and designed characters as the demo
// world) and says so — a run on the fixture does NOT verify the stage against the real demo seed.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fixture } from "./_fixture.mts";
import { tx } from "@/server/db";
import { runAgent } from "@/server/agents/pipeline";
import { getCampaign } from "@/server/campaigns";
import { fillCells, getCells } from "@/server/cells";
import { funnelFor, segmentsFor, combineFunnels } from "@/server/audience";
import { buildSankey, MAX_LINKS } from "@/server/audience/paths";
import { runPy } from "@/server/py";

let failed = 0;
const ok = (cond: unknown, what: string, extra = "") => { if (cond) console.log(`  ok   ${what}${extra ? ` — ${extra}` : ""}`); else { failed++; console.log(`  FAIL ${what}${extra ? ` — ${extra}` : ""}`); } };
const section = (s: string) => console.log(`\n${s}`);

const { tenantId, campaignId } = await fixture();
const campaign = await getCampaign(tenantId, campaignId);
const count = (table: string, where = "campaign_id = $1") => tx([tenantId], (q) => q.one<{ n: number }>(`select count(*)::int n from ${table} where ${where}`, [where.startsWith("tenant_id") ? tenantId : campaignId])).then((r) => r?.n ?? 0);

// ───────────── 1. the real path, if the other slices' code is there ─────────────
section("Real demo path (seedDemo → features)");
let real = false;
try {
  const t = Date.now();
  await (await import("@/server/connect/demo")).seedDemo(tenantId, campaignId);
  console.log(`  seedDemo ran in ${((Date.now() - t) / 1000).toFixed(1)}s`);
  const done = await runAgent(tenantId, campaignId, "features");
  const n = await count("fact_ga4_daily");
  real = done === true && n > 0;
  console.log(`  features stage: ${done === true ? "done" : done === "gate" ? "stopped at its gate" : "failed"}; fact_ga4_daily rows: ${n}`);
} catch (e) {
  console.log(`  not available yet: ${(e as Error).message.split("\n")[0].slice(0, 200)}`);
}

// ───────────── 2. otherwise: a synthetic fixture with the demo's designed characters ─────────────
const REELS = "VM_MOFU_Engagement_Reels_Students_KOC", RANGE = "VM_MOFU_Traffic_S2-Range_Interest-EV_BLR-CHN", LAL = "VM_BOFU_Leads_TestRide_LAL-1pc_BLR";
if (!real) {
  section("Synthetic fixture (the run below is NOT a run on the real demo seed)");
  const from = campaign.start_date!, to = campaign.end_date!;
  // platform, campaign, funnel, audience, impressions, clicks, link_clicks, thruplays, spend, sessions, engaged, users, new_users, seconds per engaged session, key events, evaluation views, form starts, has GA4
  const C: [string, string, string, string, number, number, number, number, number, number, number, number, number, number, number, number, number, boolean][] = [
    ["meta", REELS, "consideration", "interest", 40000, 950, 900, 0, 2500, 300, 45, 290, 285, 9, 1, 10, 0, true],
    ["meta", RANGE, "consideration", "interest", 20000, 420, 400, 0, 4000, 360, 290, 300, 200, 85, 14, 520, 0, true],
    ["meta", LAL, "conversion", "lookalike", 15000, 260, 250, 0, 6000, 230, 150, 210, 160, 60, 35, 200, 60, true],
    ["google_ads", "VM_Search_Brand_Exact_IN", "conversion", "keyword", 3000, 500, 0, 0, 1500, 480, 380, 400, 150, 70, 55, 400, 90, true],
    ["meta", "VM_TOFU_Awareness_S2-Launch-Video_Broad_IN-5Cities", "awareness", "broad", 100000, 320, 300, 9000, 5000, 200, 80, 195, 190, 20, 1, 30, 0, true],
    ["meta", "VM_BOFU_Leads_Exchange-Offer_Broad_HYD-PUN", "conversion", "broad", 30000, 310, 300, 0, 3500, 0, 0, 0, 0, 0, 0, 0, 0, false],   // untagged: spend, no GA4 sessions
  ];
  const spec = JSON.stringify(C.map(([platform, campaign, funnel_stage, audience_type, impressions, clicks, link_clicks, thruplays, spend, sessions, engaged, users, new_users, secs, key_events, evals, starts, ga4]) =>
    ({ platform, campaign, funnel_stage, audience_type, impressions, clicks, link_clicks, thruplays, spend, sessions, engaged, users, new_users, secs, key_events, evals, starts, ga4 })));
  const rec = `jsonb_to_recordset($3::jsonb) as c(platform text, campaign text, funnel_stage text, audience_type text, impressions float8, clicks float8, link_clicks float8, thruplays float8, spend float8, sessions float8, engaged float8, users float8, new_users float8, secs float8, key_events float8, evals float8, starts float8, ga4 boolean)`;
  // every metric of a day moves by the same factor, so each campaign keeps its ratios and the cut-offs can be checked by hand
  const days = `(select d::date d, (d::date >= $4::date) w, 1 + 0.15 * sin(extract(doy from d)::float8) f from generate_series($4::date - 180, $5::date, interval '1 day') d) g`;
  await tx([tenantId], async (q) => {
    for (const t of ["dim_entity", "fact_daily", "fact_ga4_daily"]) await q.q(`delete from ${t} where campaign_id = $1`, [campaignId]);
    for (const t of ["ga4_events", "ga4_paths", "ga4_users", "crm_leads"]) await q.q(`delete from ${t} where tenant_id = $1`, [tenantId]);
    await q.q(`insert into dim_entity (tenant_id, campaign_id, platform, campaign, level, entity_key, funnel_stage, audience_type, parse_method)
               select $1, $2, c.platform, c.campaign, 'campaign', lower(c.platform || '|' || c.campaign), c.funnel_stage, c.audience_type, 'convention' from ${rec}`, [tenantId, campaignId, spec]);
    await q.q(`insert into fact_daily (tenant_id, campaign_id, date, platform, campaign, in_window, spend, impressions, clicks, link_clicks, thruplays)
               select $1, $2, g.d, c.platform, c.campaign, g.w, c.spend * g.f, c.impressions * g.f, c.clicks * g.f, c.link_clicks * g.f, c.thruplays * g.f from ${rec}, ${days}`, [tenantId, campaignId, spec, from, to]);
    // in the history before the window the key-event rate was half again as high: the funnel's designed leak
    await q.q(`insert into fact_ga4_daily (tenant_id, campaign_id, date, platform, campaign, ga4_campaign, match, in_window, sessions, engaged_sessions, users, new_users, views, engagement_seconds, key_events, leads)
               select $1, $2, g.d, c.platform, c.campaign, c.campaign, 'exact', g.w, c.sessions * g.f, c.engaged * g.f, c.users * g.f, c.new_users * g.f, c.sessions * 2 * g.f, c.engaged * c.secs * g.f,
                      c.key_events * g.f * (case when g.w then 1 else 1.5 end), c.key_events * g.f from ${rec}, ${days} where c.ga4`, [tenantId, campaignId, spec, from, to]);
    await q.q(`insert into ga4_events (tenant_id, source, date, channel, campaign, event_name, page_path, is_key_event, count)
               select $1, 'demo', g.d, 'Paid Social', c.campaign, e.name, e.page, e.key, (case e.name when 'page_view' then c.evals when 'form_start' then c.starts else c.key_events end) * g.f
                 from ${rec}, ${days}, (values ('page_view', '/s2/price', false), ('form_start', '/s2/test-ride', false), ('generate_lead', '/s2/test-ride', true)) e(name, page, key)
                where c.ga4 and $2::uuid is not null`, [tenantId, campaignId, spec, from, to]);
    await q.q(`insert into crm_leads (tenant_id, campaign_id, source, lead_date, platform, utm_campaign, qualified, won, value)
               select $1, $2, 'demo', g.d, x.platform, x.campaign, i <= x.q, i <= x.w, case when i <= x.w then 90000 end
                 from (values ('meta', $3::text, 30, 18, 4), ('meta', $4::text, 2, 0, 0), ('google_ads', 'VM_Search_Brand_Exact_IN', 40, 20, 5)) x(platform, campaign, n, q, w),
                      (select d::date d from generate_series($5::date - 180, $6::date, interval '1 day') d) g, generate_series(1, 40) i where i <= x.n`, [tenantId, campaignId, LAL, REELS, from, to]);
    await q.q(`insert into ga4_paths (tenant_id, source, from_date, to_date, channel, campaign, landing_page, step, from_page, to_page, sessions, conversions)
               select $1::uuid, 'bigquery', $2::date, $3::date, 'Paid Social', $4::text, '/s2', p.step, p.a, p.b, p.s, p.c
                 from (values (1, '/s2', '/s2/price', 4000, 300), (1, '/s2', '(exit)', 9000, 0), (2, '/s2/price', '/s2/test-ride', 1500, 280), (2, '/s2/price', '/compare', 900, 20), (2, '/s2/price', '(exit)', 1600, 0), (3, '/s2/test-ride', '/thank-you', 280, 280), (3, '/s2/test-ride', '(exit)', 1220, 0)) p(step, a, b, s, c)`, [tenantId, from, to, RANGE]);
  });
  console.log(`  loaded: ${await count("fact_daily")} ad campaign-days, ${await count("fact_ga4_daily")} GA4 campaign-days, ${await count("crm_leads", "tenant_id = $1")} leads`);
}

// ───────────── 3. the stage ─────────────
type Out = Record<string, any>;
async function runStage(): Promise<{ out: Out; markdown: string; gate: Out; mode: string; status: string; ms: number }> {
  const res = await runAgent(tenantId, campaignId, "audience");
  const row = await tx([tenantId], (q) => q.one<{ output: Out; markdown: string; gate: Out; mode: string; status: string; ms: number; error: string | null; log: { msg: string }[] }>(
    `select output, markdown, gate, mode, status, ms, error, log from agent_runs where campaign_id = $1 and agent = 'audience'`, [campaignId]));
  if (res !== true) console.log(`  stage did not finish: ${row?.error}\n${(row?.log ?? []).slice(-12).map((l) => "    " + l.msg).join("\n")}`);
  return { out: row?.output ?? {}, markdown: row?.markdown ?? "", gate: row?.gate ?? {}, mode: row?.mode ?? "", status: row?.status ?? "missing", ms: row?.ms ?? 0 };
}
section("S7 audience — aggregate depth");
let r = await runStage();
let o = r.out;
ok(r.status === "done", "stage finished", `${(r.ms / 1000).toFixed(1)}s, mode ${r.mode}`);
ok(r.mode === "rules", "models off → written from the computed numbers");
for (const k of ["depth", "tiers", "funnel", "paths", "segments", "overlap", "attribution", "lookalike", "reading", "actions", "evidence", "coverage"]) ok(k in o, `output.${k}`);
for (const k of ["method", "cutoffs", "overall", "by_campaign", "by_platform"]) ok(o.tiers && k in o.tiers, `output.tiers.${k}`);
for (const k of ["stages", "worst_stage", "leak_index", "by_platform", "by_campaign"]) ok(o.funnel && k in o.funnel, `output.funnel.${k}`);
ok(o.depth === "aggregate" || o.depth === "user_level", "depth is stated", o.depth);
if (!real) ok(o.depth === "aggregate" && o.tiers.basis === "derived from aggregates", "no user rows → aggregate, tiers labelled derived from aggregates");
ok(typeof o.tiers?.method === "string" && o.tiers.method.length > 100, "the tier method is documented");
ok(Object.keys(o.tiers?.cutoffs ?? {}).length > 0, "cut-offs reported", Object.entries(o.tiers?.cutoffs ?? {}).map(([k, v]: [string, any]) => `${k} q25=${v.q25?.toFixed?.(3)} q75=${v.q75?.toFixed?.(3)}`).join("; "));
const tierOf = (re: RegExp) => (o.tiers?.by_campaign ?? []).find((x: Out) => re.test(x.campaign));
const dom = (x: Out | undefined) => (x ? ["bounced", "browsing", "evaluating", "high_intent"].reduce((a, b) => (x[b] > x[a] ? b : a)) : "none");
const share = (x: Out | undefined) => (x ? `bounced ${(x.bounced * 100).toFixed(0)}% · browsing ${(x.browsing * 100).toFixed(0)}% · evaluating ${(x.evaluating * 100).toFixed(0)}% · high intent ${(x.high_intent * 100).toFixed(0)}%` : "campaign not in the tier table");
const reels = tierOf(/reels/i), range = tierOf(/range/i);
ok(dom(reels) === "bounced" && reels.bounced > o.tiers.overall.bounced, "students Reels campaign is bounce-heavy", share(reels));
ok(dom(range) === "evaluating", "range / interest campaign is mostly evaluating", share(range));
for (const x of o.tiers?.by_campaign ?? []) if (Math.abs(x.bounced + x.browsing + x.evaluating + x.high_intent - 1) > 1e-6) ok(false, `tier shares add to 1 for ${x.campaign}`);
ok((o.findings ?? []).some((f: Out) => f.code === "CHEAP_CLICKS" && /reels/i.test(f.text)), "templated finding: cheap clicks on the Reels campaign");
const st = new Map<string, Out>((o.funnel?.stages ?? []).map((s: Out) => [s.stage, s]));
ok((o.funnel?.stages ?? []).map((s: Out) => s.stage).join(",") === "impressions,link_clicks,sessions,engaged_sessions,evaluation,key_events,qualified", "funnel has the seven stages in order");
ok(st.get("link_clicks")?.rate_from_prev > 0 && st.get("sessions")?.benchmark_own != null, "rates carry the brand's own history", `sessions/click ${(st.get("sessions")?.rate_from_prev * 100).toFixed(1)}% vs own ${(st.get("sessions")?.benchmark_own * 100).toFixed(1)}%`);
ok(o.funnel?.category && (o.funnel.category.available || /no category benchmark/i.test(o.funnel.category.note)), "category benchmark is used or stated as not available", o.funnel?.category?.note);
for (const s of o.funnel?.stages ?? []) if (s.value == null) ok(typeof s.missing === "string" && s.missing.length > 10, `missing stage '${s.stage}' names its source`, s.missing);
if (!real) {
  ok(o.funnel.worst_stage === "key_events", "worst stage found (key-event rate was 1.5× higher in the history)", `leak index ${o.funnel.leak_index?.toFixed(1)}`);
  ok(Math.abs(st.get("key_events")!.benchmark_own / st.get("key_events")!.rate_from_prev - 1.5) < 0.01 && st.get("key_events")!.significant === true, "the gap has an interval and is significant");
  ok(st.get("qualified")!.value > 0 && st.get("qualified")!.missing == null, "qualified leads come from crm_leads", `${Math.round(st.get("qualified")!.value)} qualified`);
  ok((o.tiers.unmatched_campaigns ?? []).some((u: Out) => /Exchange-Offer/.test(u.campaign)), "a campaign with spend and no GA4 sessions is listed, not dropped");
  const un = (o.funnel.by_campaign ?? []).find((c: Out) => /Exchange-Offer/.test(c.campaign));
  ok(un && un.stages.find((s: Out) => s.stage === "sessions").value == null && /untagged|UTM/.test(un.stages.find((s: Out) => s.stage === "sessions").missing), "its GA4 stages are empty and say why");
  ok(o.paths.source === "bigquery" && o.paths.links.length === 7 && o.paths.nodes.length >= 6, "paths from ga4_paths, source stated", `${o.paths.nodes.length} nodes, ${o.paths.links.length} links`);
}
ok(["bigquery", "reconstructed", "none"].includes(o.paths?.source) && typeof o.paths?.note === "string", "paths state their source", o.paths?.source);
ok((o.paths?.links ?? []).length <= MAX_LINKS, "paths capped to a readable size");
ok((o.segments ?? []).map((s: Out) => s.key).join(",") === "hot_abandoners,evaluators,engaged_video_viewers,converters,high_value_seed,cold_bouncers", "the six segments of the product document");
for (const s of o.segments ?? []) if (!(s.ga4_definition?.include?.length && s.size_basis && s.recency_days && s.destination && s.use_next)) ok(false, `segment ${s.key} is complete`);
ok((o.overlap ?? []).every((p: Out) => p.pct == null || p.pct <= 10 || p.rule), "every pair above 10% carries an exclusion rule", `${(o.overlap ?? []).filter((p: Out) => p.rule).length} rules`);
if (o.depth === "aggregate") {
  ok(/estimate/i.test(o.overlap_basis), "aggregate depth: overlap labelled an estimate");
  ok(o.attribution.available === false && /BigQuery/.test(o.attribution.reason), "attribution not available — needs the GA4 BigQuery export");
  ok(o.lookalike.status === "not_available" && o.lookalike.auc == null, "conversion-driver model not run at aggregate depth");
}
ok(r.gate.hard === false && Array.isArray(r.gate.checks) && r.gate.checks.length >= 2, "soft gate with its checks", r.gate.passed ? "passed" : `flag: ${r.gate.reason}`);
ok(Array.isArray(o.actions) && o.actions.length > 0 && o.actions.every((a: Out) => a.id && a.title && a.how_to && a.kind && a.when && Array.isArray(a.evidence_ids)), "actions in the Action shape", `${o.actions?.length}`);
ok(Array.isArray(o.coverage?.sources) && Array.isArray(o.coverage?.gaps), "coverage lists sources and gaps", `${o.coverage?.gaps?.length} gaps`);

section("Numbers register");
const cells = await getCells(tenantId, campaignId, "S7");
const map = new Map(cells.map((c) => [c.cell_id, c]));
ok(cells.length > 30, "figures registered under S7", `${cells.length}`);
const narrative = [o.reading, ...(o.findings ?? []).map((f: Out) => f.text), ...(o.actions ?? []).map((a: Out) => a.detail)].join(" ");
ok(fillCells(narrative, map).missing.length === 0, "every token in the reading, findings and actions is a registered cell", `${(narrative.match(/\{\{/g) ?? []).length} tokens`);
ok(!/\{\{/.test(r.markdown) && r.markdown.split(/\s+/).length >= 400, "document written, figures filled", `${r.markdown.split(/\s+/).length} words`);
ok(o.reading.length > 80 && !/(?<![A-Za-z0-9_\-])\d[\d,.]*%?(?![A-Za-z0-9_\-])/.test(o.reading.replace(/\{\{[^{}]*\}\}/g, "")), "the reading carries no figure outside a token");

section("funnelFor / segmentsFor (what the dashboard calls)");
const fAll = await funnelFor(tenantId, campaignId);
ok(fAll.available && fAll.scope === "overall" && fAll.stages.length === 7, "funnelFor() → overall");
const plat = o.funnel.by_platform[0]?.platform;
const fPlat = await funnelFor(tenantId, campaignId, { platform: plat });
ok(fPlat.available && fPlat.scope === "platform" && (fPlat.stages[0].value ?? 0) <= (fAll.stages[0].value ?? 0), `funnelFor({platform: ${plat}})`);
const fCamp = await funnelFor(tenantId, campaignId, { entity_key: reels?.entity_key });
ok(fCamp.available && fCamp.scope === "campaign" && /reels/i.test(fCamp.campaign ?? ""), "funnelFor({entity_key})", fCamp.campaign ?? "");
const aud = (o.tiers.by_campaign ?? []).find((x: Out) => x.audience_type)?.audience_type;
if (aud) {
  const fAud = await funnelFor(tenantId, campaignId, { audience_type: aud });
  ok(fAud.available && fAud.scope === "audience" && fAud.stages.length === 7, `funnelFor({audience_type: ${aud}})`, `sessions ${Math.round(fAud.stages[2].value ?? 0)}`);
}
ok((await funnelFor(tenantId, campaignId, { entity_key: "nope|nope" })).available === false, "an unknown campaign → available: false with the reason");
const one = combineFunnels([o.funnel.by_campaign[0]]);
ok(one.stages.every((s, i) => (s.rate_from_prev == null) === (o.funnel.by_campaign[0].stages[i].rate_from_prev == null) && (s.rate_from_prev == null || Math.abs(s.rate_from_prev - o.funnel.by_campaign[0].stages[i].rate_from_prev) < 1e-9)), "combining one funnel reproduces its rates");
const segs = await segmentsFor(tenantId, campaignId);
ok(segs.length === 6 && segs.every((s) => s.ga4_definition && Array.isArray(s.overlap)), "segmentsFor() → six rows from the segments table");
const models = await tx([tenantId], (q) => q.q<{ kind: string; status: string }>(`select kind, status from ml_models where campaign_id = $1 order by kind`, [campaignId]));
ok(models.map((m) => m.kind).join(",") === "attribution,lookalike", "model registry rows written", models.map((m) => `${m.kind}=${m.status}`).join(", "));

section("Paths cap and the segment workbook");
const many = Array.from({ length: 200 }, (_, i) => ({ source: "bigquery", step: 1 + (i % 6), from_page: `/p${i % 17}`, to_page: i % 5 ? `/q${i % 23}` : "", sessions: 1000 - i, conversions: i % 7 }));
const sk = buildSankey(many);
ok(sk.links.length === MAX_LINKS && sk.links.every((l) => sk.nodes[l.target].step === sk.nodes[l.source].step + 1) && sk.nodes.every((n) => n.step <= 5) && sk.shown_share! < 1, "200 path rows → capped, acyclic (each link goes one step forward)", `${sk.nodes.length} nodes`);
const xl = path.join(os.tmpdir(), `pam-c-test-${process.pid}.xlsx`);
await runPy("audience_segments_xlsx", { segments: o.segments, overlap: o.overlap, out_path: xl, brand: campaign.brand, depth: o.depth });
ok(fs.existsSync(xl) && fs.statSync(xl).size > 4000, "segment list exported as .xlsx", `${fs.statSync(xl).size} bytes`);
fs.rmSync(xl, { force: true });

// ───────────── 4. user level (only on the fixture: the user rows are synthetic) ─────────────
if (!real) {
  section("S7 audience — user level (synthetic ga4_users)");
  await tx([tenantId], (q) => q.q(
    `insert into ga4_users (tenant_id, user_key, first_source_medium, first_campaign, device, city, sessions, engaged_sessions, engagement_seconds, pages, days_active, key_events, converted, value, touchpoints)
     select $1, 'u' || i, case when i % 2 = 0 then 'facebook / paid' else 'google / cpc' end, case when i % 4 = 0 then $2 when i % 4 = 1 then $3 else $4 end, case when i % 3 = 0 then 'desktop' else 'mobile' end, 'Bengaluru',
            1 + i % 4, case when i % 4 = 0 and i % 5 <> 0 then 0 else 1 + i % 3 end, case when i % 4 = 0 and i % 5 <> 0 then 0 else 30 + (i % 11) * 25 + (case when i % 4 = 2 and i % 3 <> 0 then 200 else 0 end) end,
            1 + i % 9, case when i % 4 = 2 and i % 3 <> 0 then 3 + i % 3 else 1 + (i % 7) / 5 end, case when i % 4 = 2 and i % 3 <> 0 then 1 else 0 end, (i % 4 = 2 and i % 3 <> 0), case when i % 4 = 2 and i % 3 <> 0 then 50000 + (i % 13) * 9000 else 0 end,
            case when i % 4 = 2 then '["Paid Social","Paid Search"]'::jsonb when i % 4 = 0 then '["Paid Social"]'::jsonb else '["Paid Search"]'::jsonb end
       from generate_series(1, 8000) i`, [tenantId, REELS, RANGE, LAL]));
  r = await runStage();
  o = r.out;
  ok(r.status === "done" && o.depth === "user_level", "user rows present → user level", `${(r.ms / 1000).toFixed(1)}s`);
  ok(o.tiers.unit === "users" && o.tiers.basis === "scored per user" && o.tiers.cutoffs.ids_median_engaged_no_key_event?.q50 != null, "users scored on the Intent Depth Score, cut at the brand's own median");
  ok(dom(tierOf(/reels/i)) === "bounced", "Reels users are bounce-heavy at user level too", share(tierOf(/reels/i)));
  ok(o.attribution.available === true && o.attribution.channels.length === 2 && o.attribution.channels.every((c: Out) => c.removal_effect > 0), "Markov removal effect per channel, beside GA4's share", o.attribution.channels.map((c: Out) => `${c.channel} ${(c.removal_effect * 100).toFixed(0)}%`).join(", "));
  ok(o.lookalike.status === "ready" && o.lookalike.auc > 0.7 && /permutation/.test(o.lookalike.method), "conversion-driver model fitted above the minimum", `${o.lookalike.converters} converters, AUC ${o.lookalike.auc?.toFixed(3)}, top driver ${o.lookalike.drivers[0]?.feature}`);
  ok(/observed/.test(o.overlap_basis) && (o.overlap ?? []).every((p: Out) => p.pct == null || p.pct <= 10 || p.rule), "overlap observed from membership; rules set");
  // below the minimum: fewer than 1,000 converters → no model, the count is reported
  await tx([tenantId], (q) => q.q(`delete from ga4_users where tenant_id = $1 and converted and user_key not in (select user_key from ga4_users where tenant_id = $1 and converted order by id limit 400)`, [tenantId]));
  r = await runStage();
  o = r.out;
  ok(o.lookalike.status === "below_minimum" && o.lookalike.converters === 400 && o.lookalike.auc == null, "below 1,000 converters → below_minimum with the count", `${o.lookalike.converters} converters`);
  const m2 = await tx([tenantId], (q) => q.one<{ status: string }>(`select status from ml_models where campaign_id = $1 and kind = 'lookalike'`, [campaignId]));
  ok(m2?.status === "below_minimum", "model registry says below_minimum");
}

console.log(`\n${real ? "Ran on the real demo seed + features stage." : "Ran on the SYNTHETIC fixture — the real demo seed path is unverified."}`);
console.log(failed ? `${failed} FAILED` : "ALL PASSED");
process.exit(failed ? 1 : 0);
