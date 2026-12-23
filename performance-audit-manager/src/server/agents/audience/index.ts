import "server-only";
import { tx } from "../../db";
import { displayOf, fillCells, type Cell } from "../../cells";
import { pathsFor, type Paths } from "../../audience/paths";
import type { FunnelCore } from "../../audience";
import { TIERS, type Tier } from "@/lib/audit";
import { AGENT_META, type Action, type AgentCtx, type AgentResult, type Evidence, type Gate, type GateCheck } from "../types";
import { STYLE, briefBlock, bullets, idGen, mdTable, obj } from "../shared";

/**
 * S7 — Audience & funnel. Three questions per campaign: how serious the traffic was (intent tiers), where the funnel lost
 * it, and which segments to build next. Every figure is computed in python/pam/audience (pandas / numpy / scikit-learn)
 * from the canonical S4 tables; this file gathers the rows, registers the figures and writes the document.
 *
 * Two data depths, always stated: "aggregate" (GA4 aggregates — tiers are DERIVED from aggregates) and "user_level"
 * (ga4_users rows from the GA4 BigQuery export — users are scored one by one, and Markov attribution and the
 * conversion-driver model become possible). Recommend-only: segments are written to `segments`, never pushed anywhere.
 */

const EVAL_PAGES = "(price|pricing|spec|feature|compare|comparison|-vs-|product|model|range|battery|test-?ride|book|emi|finance|variant|review|dealer|locator|plans?|demo)";
const EVAL_EVENTS = "^(view_item|view_item_list|select_item|view_promotion|scroll|file_download|video_start|video_progress|video_complete|view_search_results|select_content)$";
const START_EVENTS = "^(form_start|begin_checkout|add_to_cart|lead_form_open|start_test_ride_booking)$";
const DONE_EVENTS = "^(generate_lead|purchase|form_submit|submit_lead_form|sign_up|book_test_ride|test_ride_booked)$";
const TIER_KEYS = Object.keys(TIERS) as Tier[];
const PLATFORM_LABEL: Record<string, string> = { meta: "Meta Ads", google_ads: "Google Ads", linkedin: "LinkedIn Ads", youtube: "YouTube", tiktok: "TikTok Ads", bing: "Microsoft Ads" };

type TierRow = { sessions: number; users?: number; counts: Record<Tier, number>; ids: number | null; entity_key?: string; platform?: string; campaign?: string; funnel_stage?: string; audience_type?: string;
  spend?: number | null; link_clicks?: number | null; cpc?: number | null; sessions_per_click?: number | null; cost_per_interested_session?: number | null } & Record<Tier, number | null>;
type Seg = { key: string; name: string; definition: string; ga4_definition: Record<string, unknown>; size: number | null; size_basis: string; recency_days: number; destination: string; use_next: string; exclusions: string[]; overlap: { with: string; pct: number | null; rule: string | null }[] };
type Pair = { a: string; b: string; pct: number | null; basis: string; rule: string | null; exclude_from: string | null; excluded: string | null };
type Py = {
  depth: "aggregate" | "user_level";
  tiers: { basis: string; method: string; unit: "sessions" | "users"; cutoffs: Record<string, { q25?: number | null; q75?: number | null; q50?: number | null; n: number; label: string }>; signals_used: string[]; signals_missing: string[]; split_available: boolean;
    eval_source: string; overall: TierRow; by_campaign: TierRow[]; by_platform: TierRow[]; unmatched_campaigns: { platform: string; campaign: string; entity_key: string; spend: number; link_clicks: number }[]; ids_note: string; overall_scope?: string };
  funnel: FunnelCore & { by_platform: (FunnelCore & { platform: string; click_basis?: string | null })[]; by_campaign: (FunnelCore & { platform: string; campaign: string; entity_key: string })[]; click_basis: Record<string, string>; labels: Record<string, string>; evaluation_basis: string | null };
  segments: Seg[]; overlap: Pair[]; overlap_threshold_pct: number; overlap_basis: string;
  attribution: { available: boolean; method: string; channels: { channel: string; removal_effect: number | null; markov_share?: number | null; ga4_share: number | null }[]; note: string; reason?: string; converting_paths?: number };
  lookalike: { status: "ready" | "below_minimum" | "not_available"; auc: number | null; drivers: { feature: string; direction: string; importance: number }[]; note: string; converters: number | null; method: string; minimum_rule: string; reason?: string; fallback?: string | null };
  totals: { sessions: number; users: number; unattributed_sessions: number; crm: { rows: number; graded: number; mapped_share: number | null }; users_per_session: number | null };
  gaps: string[]; sources: string[];
};

const pctv = (x: number | null | undefined) => (x == null || !isFinite(x) ? null : x * 100);
const safeId = (s: string) => s.replace(/[{}]/g, "").slice(0, 200);

export async function run(ctx: AgentCtx): Promise<AgentResult> {
  const { tenantId, campaign } = ctx;
  const cid = campaign.id;

  // ── 1. what exists (one short read) ──
  const pre = await tx([tenantId], async (q) => {
    const span = await q.one<{ w_from: string | null; w_to: string | null; h_from: string | null; ads: number; ga4: number }>(
      `select to_char(min(date) filter (where in_window),'YYYY-MM-DD') w_from, to_char(max(date) filter (where in_window),'YYYY-MM-DD') w_to, to_char(min(date),'YYYY-MM-DD') h_from,
              (select count(*)::int from fact_daily where campaign_id = $1) ads, count(*)::int ga4 from fact_ga4_daily where campaign_id = $1`, [cid]);
    const adSpan = await q.one<{ w_from: string | null; w_to: string | null; h_from: string | null }>(
      `select to_char(min(date) filter (where in_window),'YYYY-MM-DD') w_from, to_char(max(date) filter (where in_window),'YYYY-MM-DD') w_to, to_char(min(date),'YYYY-MM-DD') h_from from fact_daily where campaign_id = $1`, [cid]);
    const entities = await q.q<{ entity_key: string; platform: string; campaign: string; funnel_stage: string; audience_type: string }>(
      `select entity_key, platform, campaign, funnel_stage, audience_type from dim_entity where campaign_id = $1 and level = 'campaign'`, [cid]);
    const mapping = await q.q<{ ga4_campaign: string; platform: string; campaign: string }>(
      `select distinct on (ga4_campaign) ga4_campaign, platform, campaign from (select ga4_campaign, platform, campaign, sum(sessions) s from fact_ga4_daily where campaign_id = $1 and ga4_campaign <> '' group by 1,2,3) z order by ga4_campaign, s desc`, [cid]);
    const users = (await q.one<{ n: number }>(`select count(*)::int n from ga4_users where tenant_id = $1`, [tenantId]))?.n ?? 0;
    const crm = (await q.one<{ n: number }>(`select count(*)::int n from crm_leads where tenant_id = $1 and (campaign_id = $2 or campaign_id is null) and lead_date is not null`, [tenantId, cid]))?.n ?? 0;
    const matches = await q.q<{ match: string; sessions: number }>(`select match, sum(sessions)::float8 sessions from fact_ga4_daily where campaign_id = $1 and in_window group by 1`, [cid]);
    return { span, adSpan, entities, mapping, users, crm, matches };
  });
  const from = campaign.start_date ?? pre.span?.w_from ?? pre.adSpan?.w_from;
  const to = campaign.end_date ?? pre.span?.w_to ?? pre.adSpan?.w_to;
  const histFrom = [pre.span?.h_from, pre.adSpan?.h_from].filter(Boolean).sort()[0] ?? from;
  const gateName = AGENT_META.audience.gate;

  if (!from || !to || (!(pre.span?.ads ?? 0) && !(pre.span?.ga4 ?? 0))) {
    const why = !from || !to ? "The audit window is not set in the brief." : "The canonical tables are empty for this audit (fact_daily and fact_ga4_daily) — stage S4 has not written them, or no ad or GA4 account is connected.";
    ctx.log(`Nothing to analyse: ${why}`);
    const output = {
      depth: "aggregate" as const, tiers: { method: "", basis: "not available", unit: "sessions", cutoffs: {}, overall: null, by_campaign: [], by_platform: [] },
      funnel: { stages: [], worst_stage: null, worst_basis: null, leak_index: null, by_platform: [], by_campaign: [] }, paths: { source: "none", nodes: [], links: [], note: why },
      segments: [], overlap: [], attribution: { available: false, method: "", channels: [], note: "needs the GA4 BigQuery export" }, lookalike: { status: "not_available", auc: null, drivers: [], note: "needs the GA4 BigQuery export" },
      reading: "", findings: [], cell_display: {}, actions: [], evidence: [], coverage: { sources: [], gaps: [why] },
    };
    const gate: Gate = { name: gateName, passed: false, hard: false, reason: `${why} The audience and funnel section of the report will say it is not available. Run Normalise & build features (S4) after connecting the ad accounts and GA4, then run this stage again.`,
      checks: [{ check: "Ad or GA4 rows exist for this audit", passed: false, value: 0 }] };
    return { output, markdown: `## Audience & funnel\n\nNot available. ${why}\n`, mode: "rules", gate };
  }

  // ── 2. rows → temp CSVs (aggregated in SQL), category benchmarks ──
  ctx.log(`Reading the canonical tables for ${from} → ${to} (history from ${histFrom}).`);
  const keyEvent = (await tx([tenantId], (q) => q.one<{ event_name: string }>(
    `select event_name from ga4_events where tenant_id = $1 and is_key_event and date between $2::date and $3::date and event_name !~* $4 group by 1 order by sum(count) desc limit 1`, [tenantId, from, to, START_EVENTS])))?.event_name ?? null;
  const doneRe = keyEvent ? `${DONE_EVENTS.slice(0, -2)}|${keyEvent.replace(/[^a-zA-Z0-9_]/g, "")})$` : DONE_EVENTS;
  const ads = await ctx.csv(
    `select to_char(date,'YYYY-MM-DD') date, platform, campaign, in_window, sum(impressions)::float8 impressions, sum(clicks)::float8 clicks, sum(link_clicks)::float8 link_clicks,
            sum(thruplays)::float8 thruplays, sum(video_views)::float8 video_views, sum(spend)::float8 spend, sum(leads)::float8 leads, sum(purchases)::float8 purchases
       from fact_daily where campaign_id = $1 group by 1,2,3,4`, [cid]);
  const ga4 = await ctx.csv(
    `select to_char(date,'YYYY-MM-DD') date, platform, campaign, in_window, sum(sessions)::float8 sessions, sum(engaged_sessions)::float8 engaged_sessions, sum(users)::float8 users, sum(new_users)::float8 new_users,
            sum(views)::float8 views, sum(engagement_seconds)::float8 engagement_seconds, sum(key_events)::float8 key_events, sum(leads)::float8 leads, sum(purchases)::float8 purchases
       from fact_ga4_daily where campaign_id = $1 group by 1,2,3,4`, [cid]);
  const ev = pre.mapping.length ? await ctx.csv(
    `with m as (select distinct on (ga4_campaign) ga4_campaign, platform, campaign from (select ga4_campaign, platform, campaign, sum(sessions) s from fact_ga4_daily where campaign_id = $1 and ga4_campaign <> '' group by 1,2,3) z order by ga4_campaign, s desc),
          ev as (select e.date, m.platform, m.campaign,
                        sum(case when not e.is_key_event and (e.event_name ~* $5 or (e.event_name = 'page_view' and e.page_path ~* $6)) then e.count else 0 end)::float8 eval_events,
                        sum(case when e.event_name ~* $7 then e.count else 0 end)::float8 start_events,
                        sum(case when e.event_name ~* $8 then e.count else 0 end)::float8 complete_events
                   from ga4_events e join m on m.ga4_campaign = e.campaign where e.tenant_id = $2 and e.date between $3::date and $4::date group by 1,2,3),
          lp as (select r.date, m.platform, m.campaign, sum(case when r.landing_page ~* $6 then r.sessions else 0 end)::float8 eval_landings
                   from ga4_rows r join m on m.ga4_campaign = r.campaign where r.tenant_id = $2 and r.date between $3::date and $4::date group by 1,2,3)
     select to_char(coalesce(ev.date, lp.date),'YYYY-MM-DD') date, coalesce(ev.platform, lp.platform) platform, coalesce(ev.campaign, lp.campaign) campaign,
            coalesce(ev.eval_events, 0) eval_events, coalesce(lp.eval_landings, 0) eval_landings, coalesce(ev.start_events, 0) start_events, coalesce(ev.complete_events, 0) complete_events
       from ev full outer join lp on lp.date = ev.date and lp.platform = ev.platform and lp.campaign = ev.campaign`,
    [cid, tenantId, histFrom, to, EVAL_EVENTS, EVAL_PAGES, START_EVENTS, doneRe]) : null;
  const crm = pre.crm ? await ctx.csv(
    `select to_char(lead_date,'YYYY-MM-DD') date, platform, utm_source, utm_campaign, count(*)::float8 leads, (count(*) filter (where qualified))::float8 qualified, (count(*) filter (where won))::float8 won,
            (count(*) filter (where qualified is not null))::float8 graded, coalesce(sum(value) filter (where won), 0)::float8 value
       from crm_leads where tenant_id = $1 and (campaign_id = $2 or campaign_id is null) and lead_date between $3::date and $4::date group by 1,2,3,4`, [tenantId, cid, histFrom, to]) : null;
  const users = pre.users ? await ctx.csv(
    `select user_key, first_source_medium, first_campaign, device, city, sessions, engaged_sessions, engagement_seconds, pages, days_active, key_events, converted, value, touchpoints from ga4_users where tenant_id = $1 order by id limit 550000`, [tenantId]) : null;
  const ga4Channels = pre.users ? await tx([tenantId], (q) => q.q<{ channel: string; key_events: number }>(
    `select channel, sum(key_events)::float8 key_events from ga4_rows where tenant_id = $1 and date between $2::date and $3::date group by 1`, [tenantId, from, to])) : [];
  if (pre.users > 550000) ctx.log(`The user-level table holds ${pre.users.toLocaleString("en-IN")} users; the first 550,000 are used.`);

  const platforms = [...new Set(pre.entities.map((e) => e.platform))];
  const cat = await categoryCtr(campaign.category, campaign.geography, platforms);
  ctx.log(cat.note);

  // ── 3. compute ──
  if (ctx.stopped()) throw new Error("stopped");
  const py = await ctx.py<Py>("audience_run", {
    window: { from, to }, objective_type: campaign.objective_type, key_event: keyEvent, eval_regex: EVAL_PAGES,
    ads_csv: ads.path, ga4_csv: ga4.path, eval_csv: ev?.path ?? null, crm_csv: crm?.path ?? null, users_csv: users?.path ?? null,
    entities: pre.entities, mapping: pre.mapping, ga4_channels: ga4Channels, category: cat.map,
  }, 240_000);
  const paths: Paths = await pathsFor(tenantId, cid, { from, to });
  ctx.log(`Data depth: ${py.depth === "user_level" ? "user level (GA4 BigQuery export)" : "aggregate (GA4 aggregates — tiers are derived, not scored session by session)"}. Paths: ${paths.source}.`);

  // ── 4. the numbers register ──
  const cells: Cell[] = [];
  const disp = new Map<string, { display: string }>();
  const reg = (id: string, label: string, value: number | null | undefined, unit: Cell["unit"], extra: Partial<Cell> = {}): string | null => {
    if (value == null || !isFinite(value)) return null;
    const c: Cell = { id: safeId(id), label, value, unit, source: "S7 audience", as_of: to, ...extra };
    cells.push(c);
    disp.set(c.id, { display: c.display ?? displayOf(c, ctx.currency) });
    return c.id;
  };
  const d = (id: string | null) => (id ? disp.get(id)?.display ?? "—" : "—");
  const tok = (id: string | null) => (id ? `{{${id}}}` : "not available");
  const pts = (v: number) => `${v > 0 ? "+" : v < 0 ? "−" : ""}${displayOf({ value: Math.abs(v), unit: "" }, ctx.currency)} pts`;
  const unitWord = py.tiers.unit;

  const T = py.tiers;
  const tierCells = (row: TierRow | null, suffix: string, name: string) => {
    const out: Partial<Record<Tier | "sessions" | "ids" | "spc" | "cpis", string | null>> = {};
    if (!row) return out;
    for (const k of TIER_KEYS) out[k] = reg(`S7.tier.${k}.${suffix}`, `${TIERS[k].label} share of ${unitWord} — ${name}`, pctv(row[k]), "pct", { basis: py.depth === "aggregate" ? "modelled" : "observed" });
    out.sessions = reg(`S7.sessions.${suffix}`, `GA4 sessions — ${name}`, row.sessions, "count");
    out.ids = reg(`S7.ids.${suffix}`, `Intent Depth Score (tier-weighted) — ${name}`, row.ids, "score", { basis: py.depth === "aggregate" ? "modelled" : "observed" });
    out.spc = reg(`S7.spc.${suffix}`, `GA4 sessions per link click — ${name}`, row.sessions_per_click, "ratio");
    out.cpis = reg(`S7.cpis.${suffix}`, `Cost per evaluating or high-intent session — ${name}`, row.cost_per_interested_session, "currency", { basis: py.depth === "aggregate" ? "modelled" : "observed" });
    return out;
  };
  const oc = tierCells(T.overall, "overall", "all paid traffic");
  const cc = new Map(T.by_campaign.map((r) => [r.entity_key!, tierCells(r, r.entity_key!, r.campaign!)]));
  T.by_platform.forEach((r) => tierCells(r, `platform.${r.platform}`, PLATFORM_LABEL[r.platform!] ?? r.platform!));
  for (const [sig, c] of Object.entries(T.cutoffs)) {
    const unit: Cell["unit"] = sig === "return_rate" ? "pct" : sig === "engaged_seconds" ? "" : sig.startsWith("ids") ? "score" : "ratio";
    const v = (x: number | null | undefined) => (sig === "return_rate" ? pctv(x) : x);
    reg(`S7.cutoff.${sig}.q25`, `Brand's own lower quartile — ${c.label}`, v(c.q25), unit);
    reg(`S7.cutoff.${sig}.q75`, `Brand's own upper quartile — ${c.label}`, v(c.q75), unit);
    reg(`S7.cutoff.${sig}.q50`, `Brand's own median — ${c.label}`, v(c.q50), unit);
  }
  const fcell = (f: FunnelCore, suffix: string, name: string) => {
    const m = new Map<string, { value: string | null; rate: string | null; own: string | null; cat: string | null; gap: string | null }>();
    for (const s of f.stages) {
      const sfx = suffix ? `.${suffix}` : "";
      m.set(s.stage, {
        value: reg(`S7.funnel.${s.stage}.value${sfx}`, `${s.label} — ${name}`, s.value, "count", { basis: s.stage === "evaluation" && py.depth === "aggregate" ? "modelled" : "observed" }),
        rate: reg(`S7.funnel.${s.stage}.rate${sfx}`, `${s.label} as a share of the stage before — ${name}`, pctv(s.rate_from_prev), "pct"),
        own: reg(`S7.funnel.${s.stage}.own${sfx}`, `${s.label} rate in the brand's own history — ${name}`, pctv(s.benchmark_own), "pct"),
        cat: reg(`S7.funnel.${s.stage}.category${sfx}`, `${s.label} rate, category median — ${name}`, pctv(s.benchmark_category), "pct"),
        gap: s.gap_pts == null ? null : reg(`S7.funnel.${s.stage}.gap${sfx}`, `${s.label} rate against the brand's own history, percentage points — ${name}`, s.gap_pts, "", { display: pts(s.gap_pts), low: s.ci_low, high: s.ci_high }),
      });
    }
    return m;
  };
  const F = py.funnel;
  const fo = fcell(F, "", "all paid traffic");
  const leakCell = reg("S7.leak_index", "Funnel leak index — share of final outcomes lost against the brand's own stage rates", F.leak_index, "pct");
  const fp = new Map(F.by_platform.map((p) => [p.platform, fcell(p, `platform.${p.platform}`, PLATFORM_LABEL[p.platform] ?? p.platform)]));
  F.by_platform.forEach((p) => reg(`S7.leak_index.platform.${p.platform}`, `Funnel leak index — ${PLATFORM_LABEL[p.platform] ?? p.platform}`, p.leak_index, "pct"));
  F.by_campaign.forEach((c) => fcell(c, c.entity_key, c.campaign));
  const segCell = new Map(py.segments.map((s) => [s.key, reg(`S7.segment.${s.key}.size`, `Estimated size — ${s.name}`, s.size, "count", { basis: py.depth === "aggregate" ? "modelled" : "observed" })]));
  const ovCell = new Map(py.overlap.map((o) => [`${o.a}|${o.b}`, reg(`S7.overlap.${o.a}.${o.b}`, `Overlap of ${o.a} and ${o.b}, share of the smaller segment`, o.pct, "pct", { basis: py.depth === "aggregate" ? "modelled" : "observed" })]));
  const threshold = reg("S7.overlap.threshold", "Overlap above which an exclusion rule is set", py.overlap_threshold_pct, "pct", { basis: "assumed" });
  const rulesN = py.overlap.filter((o) => o.rule).length;
  const rulesCell = reg("S7.overlap.rules", "Segment pairs given an exclusion rule", rulesN, "count");
  const attrCells = new Map(py.attribution.channels.map((c) => [c.channel, { re: reg(`S7.attr.${c.channel}.removal`, `Markov removal effect — ${c.channel}`, pctv(c.removal_effect), "pct", { basis: "modelled" }), ga4: reg(`S7.attr.${c.channel}.ga4`, `GA4 share of key events — ${c.channel}`, pctv(c.ga4_share), "pct") }]));
  const aucCell = reg("S7.lookalike.auc", "Conversion-driver model, hold-out AUC", py.lookalike.auc, "ratio", { basis: "modelled" });
  const convCell = reg("S7.lookalike.converters", "Converting users in the user-level data", py.lookalike.converters, "count");
  const pathShare = reg("S7.paths.shown_share", "Share of the session flow shown in the path chart", pctv(paths.shown_share), "pct");
  reg("S7.sessions.unattributed", "Paid GA4 sessions not tied to a campaign", py.totals.unattributed_sessions, "count");
  await ctx.cells(cells);

  // ── 5. templated findings (by code), actions, evidence ──
  const label = (k: string) => F.labels[k] ?? k;
  const stageOf = (f: FunnelCore, k: string | null) => (k ? f.stages.find((s) => s.stage === k) ?? null : null);
  const findings: { code: string; severity: "info" | "good" | "watch" | "poor"; text: string; entity_key?: string }[] = [];
  findings.push({ code: "DEPTH", severity: "info", text: py.depth === "user_level"
    ? "This audit ran at user level: the GA4 BigQuery export is loaded, so users are scored one by one and tiers count users."
    : "This audit ran at aggregate depth: GA4 aggregates only. The tier mix is derived from aggregates, segment sizes and overlaps are estimates, and Markov attribution and the conversion-driver model are not available without the GA4 BigQuery export." });
  const dominant = (r: TierRow): Tier | null => (r.bounced == null ? null : TIER_KEYS.reduce((a, b) => ((r[b] ?? 0) > (r[a] ?? 0) ? b : a)));
  const bounceHeavy = T.by_campaign.filter((r) => dominant(r) === "bounced" && T.overall?.bounced != null && (r.bounced ?? 0) > T.overall.bounced!);
  const interest = T.by_campaign.filter((r) => r.bounced != null && T.overall?.bounced != null && (r.evaluating ?? 0) + (r.high_intent ?? 0) > (r.bounced ?? 0) + (r.browsing ?? 0) && (r.evaluating ?? 0) + (r.high_intent ?? 0) > (T.overall.evaluating ?? 0) + (T.overall.high_intent ?? 0));
  if (T.overall?.bounced != null)
    findings.push({ code: "TIER_MIX", severity: "info", text: `Across ${tok(oc.sessions ?? null)} paid ${unitWord === "users" ? "sessions (tiers count users)" : "sessions"}: ${tok(oc.bounced ?? null)} bounced, ${tok(oc.browsing ?? null)} browsing, ${tok(oc.evaluating ?? null)} evaluating and ${tok(oc.high_intent ?? null)} high intent.` });
  for (const r of bounceHeavy.slice(0, 6)) {
    const c = cc.get(r.entity_key!)!;
    findings.push({ code: "CHEAP_CLICKS", severity: "poor", entity_key: r.entity_key, text: `${r.campaign} bought cheap clicks: ${tok(c.bounced ?? null)} of its ${unitWord} bounced against ${tok(oc.bounced ?? null)} for the brand` +
      (c.spc ? `, and only ${tok(c.spc)} GA4 sessions arrived per link click` : "") + (c.cpis ? `; each evaluating or high-intent session cost ${tok(c.cpis)}` : "") + "." });
  }
  for (const r of interest.slice(0, 6)) {
    const c = cc.get(r.entity_key!)!;
    const dom = dominant(r)!;
    findings.push({ code: "BOUGHT_INTEREST", severity: "good", entity_key: r.entity_key, text: `${r.campaign} bought interest: ${tok(c[dom] ?? null)} of its ${unitWord} were ${TIERS[dom].label.toLowerCase()}` + (dom !== "high_intent" && c.high_intent ? ` and ${tok(c.high_intent)} high intent` : "") + (c.cpis ? `, at ${tok(c.cpis)} per evaluating or high-intent session` : "") + "." });
  }
  const worst = stageOf(F, F.worst_stage);
  if (worst) {
    const w = fo.get(worst.stage)!;
    findings.push({ code: "WORST_STAGE", severity: worst.benchmark_own != null ? "poor" : "watch", text: worst.benchmark_own != null
      ? `The funnel leaks most at ${worst.label.toLowerCase()}: ${tok(w.rate)} of ${label(worst.from ?? "").toLowerCase()} against ${tok(w.own)} in the brand's own history (${tok(w.gap)}, ${worst.significant == null ? "interval not available" : worst.significant ? "outside the noise" : "not significant"})` + (leakCell ? `. Leak index ${tok(leakCell)}.` : ".")
      : `With no history to compare, the weakest post-click step is ${worst.label.toLowerCase()} at ${tok(w.rate)} of ${label(worst.from ?? "").toLowerCase()}.` });
  } else if (F.stages.some((s) => s.benchmark_own != null))
    findings.push({ code: "NO_LEAK", severity: "good", text: "No funnel stage converts below the brand's own history." });
  for (const s of F.stages.filter((x) => x.missing)) findings.push({ code: "STAGE_MISSING", severity: "watch", text: `${s.label} is not in the funnel: ${s.missing}.` });
  if (rulesN) findings.push({ code: "OVERLAP_RULES", severity: "watch", text: `${tok(rulesCell)} segment pair(s) overlap above ${tok(threshold)} (${py.depth === "aggregate" ? "estimated" : "observed"}) and carry an exclusion rule, so no person is addressed through two segments.` });
  if (py.attribution.available && py.attribution.channels[0]) {
    const a = py.attribution.channels[0], c = attrCells.get(a.channel)!;
    findings.push({ code: "ATTRIBUTION", severity: "info", text: `Markov attribution: removing ${a.channel} would lose ${tok(c.re)} of conversions` + (c.ga4 ? `; GA4 credits it with ${tok(c.ga4)} of key events.` : ".") });
  }
  if (py.lookalike.status === "ready") findings.push({ code: "DRIVERS", severity: "info", text: `The conversion-driver model separates converters with a hold-out AUC of ${tok(aucCell)}; its strongest driver is ${py.lookalike.drivers[0]?.feature.replace(/_/g, " ") ?? "not available"} (permutation importance, not SHAP).` });
  else if (py.lookalike.status === "below_minimum") findings.push({ code: "DRIVERS_BELOW_MINIMUM", severity: "watch", text: `The conversion-driver model was not fitted: ${tok(convCell)} converting users, below the minimum of about one thousand.` });

  const eid = idGen("E"), aid = idGen("A");
  const evidence: Evidence[] = [];
  const E = (kind: Evidence["kind"], ref: string, note: string) => { const id = eid(); evidence.push({ id, kind, ref, note }); return id; };
  const eGa4 = E("ga4", "fact_ga4_daily", `GA4 sessions matched to campaigns by S4, ${histFrom} → ${to}; ${pre.matches.map((m) => `${m.match || "unlabelled"}: ${Math.round(m.sessions).toLocaleString("en-IN")} sessions`).join(", ") || "no rows"}`);
  const eAds = E("ads", "fact_daily", `Ad delivery (impressions, link clicks, spend) by campaign and day, ${histFrom} → ${to}`);
  E("ga4", T.eval_source === "none" ? "ga4_events / ga4_rows" : T.eval_source, T.eval_source === "none" ? "No evaluation signal found for paid campaigns" : `Evaluation signal for the tier split; evaluation pages match ${EVAL_PAGES}`);
  const eCrm = pre.crm ? E("crm", "crm_leads", `${pre.crm.toLocaleString("en-IN")} lead rows; ${Math.round(py.totals.crm.graded).toLocaleString("en-IN")} carry a qualified flag`) : null;
  const ePaths = paths.source !== "none" ? E("ga4", `ga4_paths (${paths.source})`, paths.note) : null;
  const eModel = E("computed", "python/pam/audience", `Tier method: ${T.basis}. Overlap: ${py.overlap_basis}.`);
  if (py.depth === "user_level") E("model", "ga4_users", `${py.attribution.method || "Markov attribution not run"}; ${py.lookalike.method}`);

  const actions: Action[] = [];
  const segName = new Map(py.segments.map((s) => [s.key, s.name]));
  for (const r of bounceHeavy.slice(0, 4)) {
    const c = cc.get(r.entity_key!)!;
    actions.push({ id: aid(), title: `Stop paying for bounced clicks on ${r.campaign}`, kind: "audience", platform: r.platform, entity_key: r.entity_key, when: "now", effort: "hours", priority: 2,
      detail: `${tok(c.bounced ?? null)} of this campaign's ${unitWord} bounced against ${tok(oc.bounced ?? null)} for the brand` + (c.spc ? `; ${tok(c.spc)} GA4 sessions per link click` : "") + ". The clicks are cheap but they are not interest.",
      how_to: "In the ad account, open the campaign's placement and audience breakdowns for the audit window. Remove the placements that produce clicks without engaged sessions (Audience Network, in-app and rewarded inventory are the usual cause), check that the landing page matches the ad's promise and loads on mobile data, and optimise for landing-page views or a key event instead of link clicks. Recommend-only — a person makes the change.",
      impact: c.bounced ? { metric: "bounced share of sessions", value: pctv(r.bounced), unit: "pct", basis: py.depth === "aggregate" ? "modelled" : "observed", cell_id: c.bounced } : null, evidence_ids: [eGa4, eAds] });
  }
  if (worst && worst.benchmark_own != null) {
    const w = fo.get(worst.stage)!;
    const landing = worst.stage === "sessions" || worst.stage === "engaged_sessions";
    actions.push({ id: aid(), title: `Repair the funnel at ${worst.label.toLowerCase()}`, kind: landing ? "landing_page" : worst.stage === "qualified" ? "audience" : "tracking", when: "now", effort: "days", priority: 1,
      detail: `${worst.label} is ${tok(w.rate)} of ${label(worst.from ?? "").toLowerCase()} against ${tok(w.own)} in the brand's own history (${tok(w.gap)}).`,
      how_to: worst.stage === "sessions" ? "Compare link clicks with GA4 sessions by campaign and placement: check that every ad URL carries utm parameters, that the GA4 tag fires before consent or redirects drop the session, and measure mobile load time on the landing pages."
        : worst.stage === "engaged_sessions" ? "Review the landing pages the campaigns send people to: the first screen must repeat the ad's promise, load fast on mobile and show the next step without scrolling."
        : worst.stage === "evaluation" ? "Give engaged visitors a path into the product: link the landing page to price, specifications, comparison and booking pages above the fold, and check that those pages are tagged."
        : worst.stage === "key_events" ? "Check the form or checkout itself: number of fields, errors on mobile, whether the key event still fires. Compare the key-event rate by landing page to find the page that broke."
        : "Compare qualified rate by campaign and audience in the lead sheet; move budget to the audiences whose leads qualify and tighten the form (a qualifying question) on the ones that do not.",
      impact: { metric: `${worst.label} rate`, value: pctv(worst.rate_from_prev), unit: "pct", basis: "observed", cell_id: w.rate ?? undefined }, evidence_ids: [eGa4, eAds, ...(eCrm ? [eCrm] : [])] });
  }
  const sized = py.segments.filter((s) => s.size != null && s.size > 0);
  if (py.segments.length)
    actions.push({ id: aid(), title: "Build the six audiences for the next campaign", kind: "audience", when: "next_campaign", effort: "hours", priority: 2,
      detail: `Segments with a size estimate: ${sized.map((s) => `${s.name} ${tok(segCell.get(s.key) ?? null)}`).join(", ") || "none"}. ${py.depth === "aggregate" ? "Sizes are estimates from aggregates." : "Sizes are observed users."}`,
      how_to: "In GA4 → Admin → Audiences create each audience from the structured definition on the Audience & funnel page (copy the definition), link GA4 to Google Ads so they publish there, and build the same audiences in Meta from the pixel events. The video-viewer audience is built inside Meta and YouTube. The app does not push audiences — a person creates them.",
      impact: null, evidence_ids: [eModel, eGa4] });
  if (rulesN)
    actions.push({ id: aid(), title: "Apply the exclusion rules so no person sits in two segments", kind: "audience", when: "next_campaign", effort: "minutes", priority: 3,
      detail: `${tok(rulesCell)} pair(s) overlap above ${tok(threshold)}: ${py.overlap.filter((o) => o.rule && o.excluded !== "targeting").map((o) => `exclude ${segName.get(o.excluded!) ?? o.excluded} from ${segName.get(o.exclude_from!) ?? o.exclude_from}`).join("; ") || "the lookalike seed is a source list only"}.`,
      how_to: "When each ad set or ad group is built, add the excluded audience under Exclusions. Converters are excluded from every acquisition and retargeting ad set.", impact: null, evidence_ids: [eModel] });
  if (py.depth === "aggregate")
    actions.push({ id: aid(), title: "Switch on the GA4 BigQuery export", kind: "tracking", when: "now", effort: "hours", priority: 3,
      detail: "At aggregate depth the tier mix is derived, segment overlap is an estimate, and path-based attribution and the conversion-driver model cannot run.",
      how_to: "GA4 → Admin → Product links → BigQuery links → Link, choose daily export, then connect the BigQuery project on the Connect page. User-level results appear in the audit that follows once data has accumulated.", impact: null, evidence_ids: [eModel] });
  const qMissing = F.stages.find((s) => s.stage === "qualified")?.missing;
  if (qMissing && campaign.objective_type !== "sales")
    actions.push({ id: aid(), title: "Load the lead sheet so the funnel reaches qualified leads", kind: "tracking", when: "now", effort: "hours", priority: 2,
      detail: `The last funnel stage is empty: ${qMissing}.`, how_to: "Export leads from the CRM with the lead date, utm_campaign, a qualified flag and, where known, won and value; upload it on the audit brief (Lead sheet) and run the audit again.", impact: null, evidence_ids: [eGa4] });

  // ── 6. the document ──
  const fmtCount = (v: number | null | undefined) => (v == null ? "—" : displayOf({ value: v, unit: "count" }, ctx.currency));
  const filled = (s: string) => fillCells(s, disp).text;
  const cutRows = Object.entries(T.cutoffs).map(([sig, c]) => [c.label, c.q50 != null ? "—" : d(`S7.cutoff.${sig}.q25`), c.q50 != null ? d(`S7.cutoff.${sig}.q50`) : "—", c.q50 != null ? "—" : d(`S7.cutoff.${sig}.q75`), fmtCount(c.n)]);
  const tierRows = T.by_campaign.slice(0, 20).map((r) => { const c = cc.get(r.entity_key!)!; return [r.campaign, PLATFORM_LABEL[r.platform!] ?? r.platform, d(c.sessions ?? null), d(c.bounced ?? null), d(c.browsing ?? null), d(c.evaluating ?? null), d(c.high_intent ?? null), d(c.spc ?? null), d(c.cpis ?? null)]; });
  const funnelRows = (f: FunnelCore, m: ReturnType<typeof fcell>) => f.stages.map((s) => { const c = m.get(s.stage)!; return [s.label + (s.stage === F.worst_stage && f === F ? " ◀ worst" : ""), s.missing ? `not available — ${s.missing}` : d(c.value), d(c.rate), d(c.own), s.benchmark_category != null ? d(c.cat) : "—", s.gap_pts != null ? `${d(c.gap)}${s.significant === false ? " (not significant)" : ""}` : "—"]; });
  const md: string[] = [];
  md.push(`## Audience & funnel\n`);
  md.push(`**Data depth: ${py.depth === "user_level" ? "user level" : "aggregate"}.** ${filled(findings[0].text)}\n`);
  md.push(`### How serious the traffic was\n`);
  md.push(`${T.method}\n`);
  if (cutRows.length) md.push(`The cut-offs, from this brand's own distribution (${fmtCount(Object.values(T.cutoffs)[0]?.n)} ${py.depth === "aggregate" ? "campaign-days" : "users"}):\n\n${mdTable(["Signal", "Lower quartile", "Median", "Upper quartile", "Observations"], cutRows)}`);
  if (!T.split_available && py.depth === "aggregate") md.push(`GA4 carries no evaluation signal for these campaigns, so Browsing and Evaluating cannot be told apart; the engaged remainder is shown as Browsing.\n`);
  if (tierRows.length) md.push(`Tier mix by campaign (${T.basis}; shares of ${unitWord}):\n\n${mdTable(["Campaign", "Platform", "Sessions", "Bounced", "Browsing", "Evaluating", "High intent", "Sessions per click", "Cost per interested session"], tierRows)}`);
  else md.push(`No campaign has GA4 sessions matched to it, so there is no tier mix.\n`);
  const tierFind = findings.filter((f) => ["TIER_MIX", "CHEAP_CLICKS", "BOUGHT_INTEREST"].includes(f.code));
  if (tierFind.length) md.push(bullets(tierFind.map((f) => filled(f.text))) + "\n");
  if (T.unmatched_campaigns.length) md.push(`Campaigns with spend but no GA4 sessions matched to them (no tier mix; check their UTM tagging): ${T.unmatched_campaigns.map((u) => u.campaign).join("; ")}.\n`);
  md.push(`### Where the funnel lost it\n`);
  md.push(`Each rate is the stage as a share of the stage before it, beside the same rate in the brand's own history (the months before the audit window) and the category median. ${cat.available ? "" : "No category benchmark is available yet. "}${F.evaluation_basis ? `Evaluation sessions are ${F.evaluation_basis}.` : ""}\n\n${mdTable(["Stage", "Volume", "Rate from previous", "Own history", "Category", "Gap"], funnelRows(F, fo))}`);
  const funnelFind = findings.filter((f) => ["WORST_STAGE", "NO_LEAK", "STAGE_MISSING"].includes(f.code));
  if (funnelFind.length) md.push(bullets(funnelFind.map((f) => filled(f.text))) + "\n");
  if (F.by_platform.length > 1) md.push(`By platform:\n\n${mdTable(["Platform", ...F.stages.slice(1).map((s) => `${s.label} rate`), "Worst stage"], F.by_platform.map((p) => [PLATFORM_LABEL[p.platform] ?? p.platform, ...p.stages.slice(1).map((s) => d(fp.get(p.platform)!.get(s.stage)!.rate)), p.worst_stage ? label(p.worst_stage) : "—"]))}`);
  md.push(`### Paths\n`);
  md.push(paths.source === "none" ? `${paths.note}\n` : `${paths.note} Shown: ${d(pathShare)} of the flow.\n\n${mdTable(["Step", "From", "To", "Sessions", "Conversions"], paths.top.slice(0, 8).map((p) => [fmtCount(p.step), p.from, p.to, fmtCount(p.sessions), fmtCount(p.conversions)]))}`);
  md.push(`### Segments to build next\n`);
  md.push(`Recommend-only: nothing is pushed to GA4 or to an ad platform. ${py.depth === "aggregate" ? "Sizes are estimates from aggregates; each states its basis." : "Sizes are observed users in the user-level data."}\n\n${mdTable(["Segment", "Definition", "Size", "Recency", "Destination", "Use next"], py.segments.map((s) => [s.name, s.definition, s.size == null ? "not available" : d(segCell.get(s.key) ?? null), `${s.recency_days} days`, s.destination, s.use_next]))}`);
  const ovRows = py.overlap.filter((o) => o.rule).map((o) => [`${segName.get(o.a)} × ${segName.get(o.b)}`, d(ovCell.get(`${o.a}|${o.b}`) ?? null), o.rule]);
  md.push(ovRows.length ? `Overlap check (${py.overlap_basis}). Pairs above ${d(threshold)}:\n\n${mdTable(["Pair", "Overlap", "Rule"], ovRows)}` : `Overlap check (${py.overlap_basis}): no pair is above ${d(threshold)}.\n`);
  md.push(`### Attribution and conversion drivers\n`);
  md.push(py.attribution.available
    ? `${py.attribution.method}. ${py.attribution.note}\n\n${mdTable(["Channel", "Removal effect", "GA4 share of key events"], py.attribution.channels.slice(0, 10).map((c) => [c.channel, d(attrCells.get(c.channel)!.re), d(attrCells.get(c.channel)!.ga4)]))}`
    : `Markov attribution: not available — ${py.attribution.reason ?? "no user-level paths"}. ${py.attribution.note}\n`);
  md.push(py.lookalike.status === "ready"
    ? `Conversion drivers (${py.lookalike.method}): hold-out AUC ${d(aucCell)} on ${d(convCell)} converting users. ${py.lookalike.note}\n\n${mdTable(["Feature", "Direction"], py.lookalike.drivers.slice(0, 8).map((x) => [x.feature.replace(/_/g, " "), x.direction]))}`
    : `Conversion-driver model: ${py.lookalike.status === "below_minimum" ? "below the minimum data rule" : "not available"}. ${py.lookalike.note}\n`);
  const gaps = [...py.gaps, ...(cat.available ? [] : [cat.note]), ...(paths.source === "none" ? [paths.note] : [])];
  md.push(`### What this cannot tell us\n`);
  md.push(bullets(gaps.length ? gaps : ["Nothing was missing for this stage."]) + "\n");

  // ── 7. the reading: one model paragraph over the registered cells, validated; templated fallback ──
  const templated = findings.filter((f) => f.code !== "DEPTH" && f.code !== "STAGE_MISSING").slice(0, 5).map((f) => f.text).join(" ");
  let reading = templated, mode: "llm" | "rules" = "rules";
  const promptCells: Record<string, string> = {};
  for (const c of cells) if (!/^S7\.(funnel\..*\.(value|category)\.|cutoff|tier\..*\.platform|sessions\.platform|ids\.platform)/.test(c.id) && Object.keys(promptCells).length < 120) promptCells[c.id] = `${disp.get(c.id)!.display} — ${c.label}`;
  const r = await ctx.llm({
    task: "audience", firstParty: true, json: true,
    system: `${STYLE} You are given the audience and funnel findings of a performance audit, already computed. Write ONE paragraph (90–150 words) that says what the tier mix and the funnel leak mean for the next campaign: which campaigns bought cheap clicks, which bought interest, where the funnel loses people, and which segments matter most. Every figure must be a {{cell_id}} token from "cells" — write no digits of your own. State the data depth. Reply as JSON: {"reading": "..."}.`,
    prompt: JSON.stringify({ brief: briefBlock(campaign), depth: py.depth, findings: findings.map((f) => ({ code: f.code, text: f.text })), segments: py.segments.map((s) => ({ name: s.name, use_next: s.use_next, size_cell: segCell.get(s.key) })), cells: promptCells }).slice(0, 60000),
  });
  if (r) {
    const text = typeof obj(r.json).reading === "string" ? String(obj(r.json).reading).trim() : "";
    const check = guard(text, disp);
    if (text.length >= 80 && check.ok) { reading = text; mode = "llm"; }
    else ctx.log(`The model's paragraph was not used (${text.length < 80 ? "too short or the wrong shape" : check.problems.slice(0, 3).join("; ")}) — the templated reading stands.`);
  }
  md.push(`### Reading\n\n${filled(reading)}\n`);

  // ── 8. persist: segments, model registry ──
  await tx([tenantId], async (q) => {
    await q.q(`delete from segments where campaign_id = $1`, [cid]);
    if (py.segments.length)
      await q.q(
        `insert into segments (tenant_id, campaign_id, key, name, definition, ga4_definition, size, size_basis, recency_days, destination, use_next, overlap)
         select $1, $2, x.key, x.name, x.definition, x.ga4_definition, x.size, x.size_basis, x.recency_days, x.destination, x.use_next, x.overlap
           from jsonb_to_recordset($3::jsonb) as x(key text, name text, definition text, ga4_definition jsonb, size float8, size_basis text, recency_days int, destination text, use_next text, overlap jsonb)`,
        [tenantId, cid, JSON.stringify(py.segments.map((s) => ({ ...s, ga4_definition: { ...s.ga4_definition, exclusions: s.exclusions } })))]);
    await q.q(`delete from ml_models where campaign_id = $1 and kind in ('lookalike','attribution')`, [cid]);
    await q.q(`insert into ml_models (tenant_id, campaign_id, kind, status, method, minimum_rule, fallback, metrics, features) values ($1,$2,'lookalike',$3,$4,$5,$6,$7::jsonb,$8::jsonb)`,
      [tenantId, cid, py.lookalike.status === "ready" ? "ready" : "below_minimum", py.lookalike.method, py.lookalike.status === "not_available" ? "GA4 BigQuery export (user-level rows) and about 1,000 converting users" : py.lookalike.minimum_rule,
        py.lookalike.status === "ready" ? null : "No model: the tier mix and the segment sizes, computed directly, are used instead.", JSON.stringify({ auc: py.lookalike.auc, converters: py.lookalike.converters, note: py.lookalike.note }), JSON.stringify(py.lookalike.drivers)]);
    await q.q(`insert into ml_models (tenant_id, campaign_id, kind, status, method, minimum_rule, fallback, metrics, features) values ($1,$2,'attribution',$3,$4,$5,$6,$7::jsonb,$8::jsonb)`,
      [tenantId, cid, py.attribution.available ? "ready" : "below_minimum", py.attribution.method || "First-order Markov chain, removal effect (numpy)", "GA4 BigQuery export with touchpoint paths and at least 30 converting paths",
        py.attribution.available ? null : "GA4's own channel report stands; no path-based attribution is shown.", JSON.stringify({ note: py.attribution.note, reason: py.attribution.reason ?? null }), JSON.stringify(py.attribution.channels)]);
  });

  // ── 9. gate (soft) and output ──
  const unruled = py.overlap.filter((o) => o.pct != null && o.pct > py.overlap_threshold_pct && !o.rule);
  const checks: GateCheck[] = [
    { check: "The data depth the audit ran at is stated", passed: py.depth === "aggregate" || py.depth === "user_level", value: py.depth },
    { check: "Every segment pair overlapping above the threshold carries an exclusion rule", passed: unruled.length === 0, value: rulesN, limit: `${py.overlap_threshold_pct}%`, note: py.overlap_basis },
    { check: "Intent tiers could be computed", passed: T.overall?.bounced != null, value: T.basis, note: T.split_available ? "" : "Browsing and Evaluating could not be separated" },
    { check: "Every funnel stage has a source", passed: !F.stages.some((s) => s.missing), value: F.stages.filter((s) => s.missing).map((s) => s.label).join(", ") || "all present" },
  ];
  const flags = checks.filter((c) => !c.passed).map((c) => c.check.toLowerCase());
  const gate: Gate = { name: gateName, hard: false, passed: checks[0].passed && checks[1].passed,
    reason: flags.length ? `Flagged for the report: ${flags.join("; ")}. ${py.depth === "aggregate" ? "The audit ran at aggregate depth." : ""}`.trim() : "", checks };

  const cellDisplay: Record<string, string> = {};
  const used = [reading, ...findings.map((f) => f.text), ...actions.map((a) => a.detail)].join(" ");
  for (const m of used.matchAll(/\{\{\s*([^{}]+?)\s*\}\}/g)) { const v = disp.get(m[1].trim()); if (v) cellDisplay[m[1].trim()] = v.display; }
  const ids = (row: TierRow | null, c: ReturnType<typeof tierCells>) => (row ? { ...row, cells: c } : null);
  const output = {
    depth: py.depth,
    depth_note: findings[0].text,
    window: { from, to, history_from: histFrom },
    tiers: { method: T.method, basis: T.basis, unit: T.unit, cutoffs: T.cutoffs, signals_used: T.signals_used, signals_missing: T.signals_missing, split_available: T.split_available, eval_source: T.eval_source, ids_note: T.ids_note,
      overall: ids(T.overall, oc), by_campaign: T.by_campaign.map((r) => ids(r, cc.get(r.entity_key!)!)), by_platform: T.by_platform, unmatched_campaigns: T.unmatched_campaigns },
    funnel: { stages: F.stages, worst_stage: F.worst_stage, worst_basis: F.worst_basis, leak_index: F.leak_index, leak_index_cell: leakCell, by_platform: F.by_platform, by_campaign: F.by_campaign, labels: F.labels, click_basis: F.click_basis,
      evaluation_basis: F.evaluation_basis, category: { available: cat.available, note: cat.note } },
    paths: { source: paths.source, nodes: paths.nodes, links: paths.links, note: paths.note, scope: paths.scope, shown_share: paths.shown_share, total_sessions: paths.total_sessions, top: paths.top },
    segments: py.segments.map((s) => ({ ...s, size_cell: segCell.get(s.key) ?? null })),
    overlap: py.overlap, overlap_basis: py.overlap_basis, overlap_threshold_pct: py.overlap_threshold_pct,
    attribution: py.attribution, lookalike: py.lookalike,
    reading, findings, cell_display: cellDisplay, totals: py.totals,
    actions, evidence,
    coverage: { sources: [...py.sources, ...(ePaths ? [`ga4_paths (${paths.source})`] : [])], gaps },
  };
  ctx.log(`Tiers for ${T.by_campaign.length} campaigns, ${py.segments.length} segments, ${rulesN} exclusion rule(s); ${cells.length} figures registered.`);
  return { output, markdown: md.join("\n"), mode, gate };
}

/** A model reply is used only when every token is a registered cell and it carries no figure of its own. */
function guard(text: string, cells: Map<string, { display: string }>): { ok: boolean; problems: string[] } {
  const problems: string[] = [];
  const { missing } = fillCells(text, cells);
  if (missing.length) problems.push(`unknown figure token ${missing[0]}`);
  const bare = text.replace(/\{\{[^{}]*\}\}/g, " ").match(/(?<![A-Za-z0-9_\-])\d[\d,.]*%?(?![A-Za-z0-9_\-])/g);
  if (bare?.length) problems.push(`a figure written without a token (${bare[0]})`);
  return { ok: !problems.length, problems };
}

/**
 * The category median for the one funnel rate the client-base benchmarks cover (click-through rate → the link-click stage),
 * through slice B's `categoryBenchmark`. When that is not there, or fewer than three brands back it, the answer is
 * "no category benchmark yet" — never a stand-in number.
 */
async function categoryCtr(category: string, geography: string, platforms: string[]): Promise<{ available: boolean; note: string; map: Record<string, Record<string, { median: number; brands: number }>> }> {
  const none = (why: string) => ({ available: false, note: `No category benchmark yet — ${why}.`, map: {} });
  type Bench = { median: number | null; p25?: number | null; p75?: number | null; brands: number } | null;
  let fn: ((category: string, geo: string, platform: string, funnel_stage: string, metric: string) => Promise<Bench> | Bench) | undefined;
  try {
    const mod = (await import("../../benchmarks")) as Record<string, unknown>;
    fn = typeof mod.categoryBenchmark === "function" ? (mod.categoryBenchmark as typeof fn) : undefined;
  } catch {
    fn = undefined;
  }
  if (!fn) return none("the category benchmark store is not available in this build");
  const map: Record<string, Record<string, { median: number; brands: number }>> = {};
  try {
    for (const p of ["", ...platforms]) {
      const b = await fn(category, geography, p, "", "ctr");
      // a click-through rate is a fraction of impressions; anything else is not a rate this funnel can sit beside
      if (b && b.median != null && b.brands >= 3 && b.median > 0 && b.median < 1) map[p] = { link_clicks: { median: b.median, brands: b.brands } };
    }
  } catch (e) {
    return none(`the category benchmark could not be read (${(e as Error).message.slice(0, 120)})`);
  }
  return Object.keys(map).length ? { available: true, note: "Category benchmark: click-through rate from the client base (three or more brands); the other funnel stages have no category benchmark.", map }
    : none("fewer than three brands in this category have data, so no median is shown");
}
