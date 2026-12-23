// Slice E test fixture: canonical facts plus finished upstream stages (S0–S8) in the shape CONTRACT.md lists, so that
// S9 `strategy` and S10 `report` can run before the other slices' stages exist. Deterministic. Scratch database only.
import { tx } from "@/server/db";
import { putCells, type Cell } from "@/server/cells";
import { getCampaign } from "@/server/campaigns";

function rng(seed: number) { let s = seed >>> 0; return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296); }
const iso = (d: Date) => d.toISOString().slice(0, 10);
const CAMPS = [
  { platform: "meta", campaign: "VM_BOFU_Leads_TestRide_LAL-1pc_BLR", stage: "conversion", daily: 9000, vmax: 34, k: 9000, cpm: 240, ctr: 0.019, verdict: "scale" },
  { platform: "meta", campaign: "VM_BOFU_Leads_Exchange-Offer_Broad_HYD-PUN", stage: "conversion", daily: 6000, vmax: 9, k: 7000, cpm: 310, ctr: 0.011, verdict: "fix" },
  { platform: "meta", campaign: "VM_MOFU_Engagement_Reels_Students_KOC", stage: "consideration", daily: 2500, vmax: 1.2, k: 4000, cpm: 90, ctr: 0.03, verdict: "stop" },
  { platform: "meta", campaign: "VM_TOFU_Awareness_S2-Launch-Video_Broad_IN-5Cities", stage: "awareness", daily: 5000, vmax: 0, k: 1, cpm: 70, ctr: 0.004, verdict: "insufficient" },
  { platform: "google_ads", campaign: "VM_Search_NonBrand_EV-Scooter_IN-5Cities", stage: "conversion", daily: 7000, vmax: 16, k: 8000, cpm: 900, ctr: 0.045, verdict: "fix" },
  { platform: "google_ads", campaign: "VM_Search_Brand_Exact_IN", stage: "conversion", daily: 1800, vmax: 12, k: 1500, cpm: 1400, ctr: 0.21, verdict: "scale" },
] as const;
const key = (c: (typeof CAMPS)[number]) => `${c.platform}|${c.campaign.toLowerCase()}`;

export async function seedUpstream(tenantId: string, campaignId: string, opts: { plantBadSentence?: boolean } = {}) {
  const c = await getCampaign(tenantId, campaignId);
  const start = new Date(c.start_date + "T00:00:00Z"), end = new Date(c.end_date + "T00:00:00Z");
  const first = new Date(+start - 20 * 7 * 864e5);
  const r = rng(42);
  const facts: Record<string, unknown>[] = [], ga4: Record<string, unknown>[] = [], gsc: Record<string, unknown>[] = [];
  const totals = new Map<string, { spend: number; impressions: number; clicks: number; leads: number; h1s: number; h1l: number; h2s: number; h2l: number }>();
  const mid = new Date((+start + +end) / 2);
  const awOn = (d: Date) => d >= new Date(+start + 6 * 7 * 864e5) && d < new Date(+start + 16 * 7 * 864e5);
  let weekMul: Record<string, number> = {};
  for (let d = new Date(first), i = 0; d <= end; d = new Date(+d + 864e5), i++) {
    if (i % 7 === 0) weekMul = Object.fromEntries(CAMPS.map((k) => [k.campaign, 0.35 + 1.5 * r()]));
    const inW = d >= start;
    for (const k of CAMPS) {
      const on = k.stage === "awareness" ? awOn(d) : true;
      const spend = on ? k.daily * weekMul[k.campaign] * (0.9 + 0.2 * r()) : 0;
      const cpm = k.cpm * (k.verdict === "fix" && d >= mid ? 1.3 : 1);
      const impressions = spend / cpm * 1000, clicks = impressions * k.ctr * (0.9 + 0.2 * r());
      const leads = k.vmax ? (k.vmax * spend) / (k.k + spend) * (0.92 + 0.16 * r()) : 0;
      for (const [ad, share] of [["Ad-Video-Range", 0.6], ["Ad-Image-Offer", 0.4]] as const)
        facts.push({ date: iso(d), platform: k.platform, campaign: k.campaign, adset: "AS-1", ad, in_window: inW, spend: spend * share, impressions: impressions * share, clicks: clicks * share, link_clicks: clicks * share * 0.9, conversions: leads * share * (ad.includes("Video") ? 1.15 : 0.78), leads: leads * share * (ad.includes("Video") ? 1.15 : 0.78) });
      if (clicks > 0) ga4.push({ date: iso(d), platform: k.platform, campaign: k.campaign, ga4_campaign: k.campaign, match: "exact", in_window: inW, sessions: clicks * 0.72, engaged_sessions: clicks * 0.4, users: clicks * 0.6, key_events: leads * 1.6 + clicks * 0.01, leads });
      if (inW) {
        const t = totals.get(k.campaign) ?? { spend: 0, impressions: 0, clicks: 0, leads: 0, h1s: 0, h1l: 0, h2s: 0, h2l: 0 };
        t.spend += spend; t.impressions += impressions; t.clicks += clicks; t.leads += leads;
        if (d < mid) { t.h1s += spend; t.h1l += leads; } else { t.h2s += spend; t.h2l += leads; }
        totals.set(k.campaign, t);
      }
    }
    const nonBrand = 900 + 120 * Math.sin(i / 9) + 60 * r();
    gsc.push({ date: iso(d), query: "voltra s2 price", clicks: (0.22 * nonBrand + 10 * r()) * (awOn(d) ? 1.3 : 1), impressions: 4000 }, { date: iso(d), query: "best electric scooter", clicks: nonBrand, impressions: 30000 });
  }
  const leadRows: Record<string, unknown>[] = [];
  for (let i = 0; i < 600; i++) { const k = CAMPS[i % 3 === 0 ? 0 : i % 3 === 1 ? 4 : 1]; leadRows.push({ lead_date: iso(new Date(+start + (i % 180) * 864e5)), platform: k.platform, utm_campaign: k.campaign, qualified: r() < (k.verdict === "scale" ? 0.55 : 0.3), won: r() < 0.05 }); }

  await tx([tenantId], async (q) => {
    for (const t of ["fact_daily", "fact_ga4_daily", "dim_entity", "segments", "index_values", "cells"]) await q.q(`delete from ${t} where campaign_id = $1`, [campaignId]);
    await q.q(`delete from gsc_rows where tenant_id = $1`, [tenantId]);
    await q.q(`delete from crm_leads where tenant_id = $1`, [tenantId]);
    for (let i = 0; i < facts.length; i += 2000)
      await q.q(`insert into fact_daily (tenant_id, campaign_id, date, platform, campaign, adset, ad, in_window, spend, impressions, clicks, link_clicks, conversions, leads)
                 select $1, $2, x.date::date, x.platform, x.campaign, x.adset, x.ad, x.in_window, x.spend, x.impressions, x.clicks, x.link_clicks, x.conversions, x.leads
                   from jsonb_to_recordset($3::jsonb) as x(date text, platform text, campaign text, adset text, ad text, in_window boolean, spend float8, impressions float8, clicks float8, link_clicks float8, conversions float8, leads float8)`, [tenantId, campaignId, JSON.stringify(facts.slice(i, i + 2000))]);
    await q.q(`insert into fact_ga4_daily (tenant_id, campaign_id, date, platform, campaign, ga4_campaign, match, in_window, sessions, engaged_sessions, users, key_events, leads)
               select $1, $2, x.date::date, x.platform, x.campaign, x.ga4_campaign, x.match, x.in_window, x.sessions, x.engaged_sessions, x.users, x.key_events, x.leads
                 from jsonb_to_recordset($3::jsonb) as x(date text, platform text, campaign text, ga4_campaign text, match text, in_window boolean, sessions float8, engaged_sessions float8, users float8, key_events float8, leads float8)`, [tenantId, campaignId, JSON.stringify(ga4)]);
    await q.q(`insert into gsc_rows (tenant_id, source, date, query, clicks, impressions) select $1, 'fixture', x.date::date, x.query, x.clicks, x.impressions from jsonb_to_recordset($2::jsonb) as x(date text, query text, clicks float8, impressions float8)`, [tenantId, JSON.stringify(gsc)]);
    await q.q(`insert into crm_leads (tenant_id, campaign_id, lead_date, platform, utm_campaign, qualified, won) select $1, $2, x.lead_date::date, x.platform, x.utm_campaign, x.qualified, x.won from jsonb_to_recordset($3::jsonb) as x(lead_date text, platform text, utm_campaign text, qualified boolean, won boolean)`, [tenantId, campaignId, JSON.stringify(leadRows)]);
    for (const k of CAMPS) {
      await q.q(`insert into dim_entity (tenant_id, campaign_id, platform, campaign, level, entity_key, funnel_stage, audience_type, parse_method) values ($1,$2,$3,$4,'campaign',$5,$6,$7,'convention')`, [tenantId, campaignId, k.platform, k.campaign, key(k), k.stage, k.campaign.includes("LAL") ? "lookalike" : k.platform === "google_ads" ? "keyword" : "broad"]);
      for (const [ad, format] of [["Ad-Video-Range", "video"], ["Ad-Image-Offer", "image"]])
        await q.q(`insert into dim_entity (tenant_id, campaign_id, platform, campaign, adset, ad, level, entity_key, funnel_stage, format, parse_method) values ($1,$2,$3,$4,'AS-1',$5,'ad',$6,$7,$8,'convention')`, [tenantId, campaignId, k.platform, k.campaign, ad, `${key(k)}|as-1|${ad.toLowerCase()}`, k.stage, format]);
    }
    for (const [k, name, size, dest, use] of [["high_intent_30d", "High intent, last 30 days", 4200, "Meta custom audience + Google Ads", "Retarget first with the test-ride offer"], ["evaluating_30d", "Evaluating, last 30 days", 38000, "Meta custom audience", "Retarget with range and price proof"], ["leads_submitted", "Leads submitted", 9100, "Meta + Google Ads", "Exclude from prospecting; seed lookalikes"]] as const)
      await q.q(`insert into segments (tenant_id, campaign_id, key, name, definition, size, size_basis, recency_days, destination, use_next) values ($1,$2,$3,$4,$5,$6,'observed',30,$7,$8)`, [tenantId, campaignId, k, name, `GA4 audience: ${name.toLowerCase()}`, size, dest, use]);
    await q.q(`analyze fact_daily`);
  });

  // ── cells the upstream stages would have registered ──
  const cells: Record<string, Cell[]> = { S5: [], S6: [], S7: [], S8: [] };
  const T = (c2: (typeof CAMPS)[number]) => totals.get(c2.campaign)!;
  const sumSpend = [...totals.values()].reduce((s, t) => s + t.spend, 0), sumLeads = [...totals.values()].reduce((s, t) => s + t.leads, 0);
  cells.S5.push({ id: "S5.score.account", label: "Audit score", value: 58, unit: "score" }, { id: "S5.mei.account", label: "Media Efficiency Index", value: 0.84, unit: "ratio" }, { id: "S5.search_waste.account", label: "Search Waste %", value: 24, unit: "pct" },
    { id: "S5.fatigue.account", label: "Creative Fatigue Index", value: 0.62, unit: "ratio" }, { id: "S5.freq_sat.account", label: "Frequency Saturation Point", value: 3.4, unit: "x" }, { id: "S5.learning.account", label: "Learning Health", text: "5 of 14 ad sets", display: "5 of 14 ad sets" });
  const ranked = [...CAMPS].sort((a, b) => (a.verdict === "scale" ? 0 : a.verdict === "fix" ? 1 : a.verdict === "stop" ? 2 : 3) - (b.verdict === "scale" ? 0 : b.verdict === "fix" ? 1 : b.verdict === "stop" ? 2 : 3) || T(b).leads - T(a).leads);
  const fcamps = ranked.map((k, i) => {
    const t = T(k), ek = key(k);
    const cpa = t.leads > 0 ? t.spend / t.leads : null, prev = t.h1l > 0 ? t.h1s / t.h1l : null, later = t.h2l > 0 ? t.h2s / t.h2l : null;
    const change = prev && later ? (later / prev - 1) * 100 : null;
    const save = k.verdict === "fix" && cpa ? t.spend * 0.18 : null;
    const score = { scale: 82 - i * 3, fix: 54 - i, stop: 22, insufficient: 35 }[k.verdict];
    cells.S6.push({ id: `S6.score.${ek}`, label: `Score — ${k.campaign}`, value: score, unit: "score" }, { id: `S6.spend.${ek}`, label: `Spend — ${k.campaign}`, value: t.spend, unit: "currency" }, { id: `S6.results.${ek}`, label: `Leads — ${k.campaign}`, value: t.leads, unit: "count" });
    if (cpa) cells.S6.push({ id: `S6.cpa.${ek}`, label: `CPL — ${k.campaign}`, value: cpa, unit: "currency" });
    if (prev) cells.S6.push({ id: `S6.cpa_prev.${ek}`, label: `CPL earlier — ${k.campaign}`, value: prev, unit: "currency" });
    if (change != null) cells.S6.push({ id: `S6.cpa_change.${ek}`, label: `CPL change — ${k.campaign}`, value: change, unit: "pct" });
    if (save) cells.S6.push({ id: `S6.could_save.${ek}`, label: `Could have saved — ${k.campaign}`, value: save, unit: "currency", basis: "modelled", low: save * 0.7, high: save * 1.3 });
    const cm: Record<string, string> = { score: `S6.score.${ek}`, spend: `S6.spend.${ek}`, results: `S6.results.${ek}`, ...(cpa ? { cpa: `S6.cpa.${ek}` } : {}), ...(prev ? { cpa_prev: `S6.cpa_prev.${ek}` } : {}), ...(change != null ? { cpa_change_pct: `S6.cpa_change.${ek}` } : {}) };
    return { entity_key: ek, platform: k.platform, campaign: k.campaign, funnel_stage: k.stage, verdict: k.verdict, confidence: k.verdict === "insufficient" ? "low" : i < 2 ? "high" : "medium", score, rank: i + 1, spend: t.spend, results: t.leads, cpa, cpa_prev: prev, cpa_change_pct: change,
      decomposition: change != null ? { cpm_pts: k.verdict === "fix" ? 24 : 2, ctr_pts: -3, cvr_pts: change - (k.verdict === "fix" ? 21 : -1), total_pct: change, ci_low: change - 9, ci_high: change + 9, significant: Math.abs(change) > 9, period: { a: { from: c.start_date, to: iso(mid) }, b: { from: iso(mid), to: c.end_date } } } : null,
      drivers: [], lever: k.verdict === "fix" ? "cpm" : null, could_save: save, could_save_cell: save ? `S6.could_save.${ek}` : null,
      why: cpa ? `Its cost per lead of {{S6.cpa.${ek}}} sits ${k.verdict === "scale" ? "well below" : "above"} the account's, on {{S6.spend.${ek}}} of spend.` : "It ran for awareness and recorded no leads of its own, so cost per lead cannot judge it.",
      better: k.verdict === "fix" ? (opts.plantBadSentence && i === 2 ? "Fourteen ad sets shared the budget and CPM rose 31% after week 9, costing roughly ₹2,22,222." : "Too many ad sets shared a small budget, so most never left the learning phase; consolidating them would have kept CPM down.") : "", written: false, cells: cm };
  });
  const tiersRow = (name: string, b: number, br: number, e: number, h: number) => ({ campaign: name, bounced: b, browsing: br, evaluating: e, high_intent: h });
  const ses = (k: (typeof CAMPS)[number]) => T(k).clicks * 0.72;
  const totClicks = [...totals.values()].reduce((s, t) => s + t.clicks, 0), totImp = [...totals.values()].reduce((s, t) => s + t.impressions, 0);
  cells.S7.push({ id: "S7.tier.bounced", label: "Bounced share", value: 41, unit: "pct" }, { id: "S7.tier.browsing", label: "Browsing share", value: 27, unit: "pct" }, { id: "S7.tier.evaluating", label: "Evaluating share", value: 23, unit: "pct" }, { id: "S7.tier.high_intent", label: "High-intent share", value: 9, unit: "pct" });
  cells.S8.push({ id: "S8.spend.ather-energy.low", label: "Ather spend, low", value: 1800000, unit: "currency", basis: "modelled" }, { id: "S8.spend.ather-energy.high", label: "Ather spend, high", value: 2600000, unit: "currency", basis: "modelled" });
  const comp = (name: string, k: string, active: number, themes: [string, number][], shown: boolean) => ({ name, key: k, domain: k, meta: { active_ads: active, total_ads: active * 3, new_per_week: active / 12, run_days_median: 21, formats: { video: 0.6, image: 0.4 }, placements: {} }, google: { active_ads: Math.round(active / 4), formats: {} },
    organic: { platforms: [{ platform: "instagram", posts: 40, engagement_rate: 0.021, followers: 250000 }] }, themes: themes.map(([theme, share]) => ({ theme, share })), offers: ["Exchange bonus on old scooters"], hooks: ["Range you can trust"], tone: "Confident",
    spend: shown ? { low: 1800000, high: 2600000, basis: "modelled", shown: true } : { low: null, high: null, basis: "modelled", shown: false, why_not: "too few ads seen to place it in a band" }, rank: { value: 1, shown }, traffic: { low: 120000, high: 190000, basis: "modelled" }, completeness: "complete" });
  const outputs: Record<string, { output: Record<string, unknown>; markdown: string; gate?: Record<string, unknown> }> = {
    brief: { markdown: "## Brief", output: { intake: { brand: c.brand, category: c.category, geography: c.geography, objective_type: c.objective_type, objective: c.objective, window: { start: c.start_date, end: c.end_date, days: 184 }, budget: c.budget, competitors: c.competitors, kpis_promised: c.kpis_promised, audit_question: c.audit_question },
      understanding: { product_truth: "A city scooter with honest range", price_tier: "mid", audience: "urban commuters", tension: "range anxiety against running cost", category_dynamics: [], basis: "brief" }, missing: [], questions: [], actions: [], evidence: [], coverage: { sources: ["The brief"], gaps: [] } } },
    algorithms: { markdown: "## Rules", output: { rules: [{ rule_key: "meta.learning.50", platform: "meta", area: "delivery", title: "About 50 optimisation events a week to leave the learning phase", statement: "An ad set needs about 50 optimisation events in a week.", check_def: null, source_title: "Meta Business Help Centre — About the learning phase", source_url: "https://www.facebook.com/business/help/112167992830700", as_of: "2026-11-02", age_days: 24, stale: false, basis: "documented" },
        { rule_key: "google.qs", platform: "google_ads", area: "quality", title: "Quality Score reflects expected CTR, ad relevance and landing page experience", statement: "Three components.", check_def: null, source_title: "Google Ads Help — About Quality Score", source_url: "https://support.google.com/google-ads/answer/6167118", as_of: "2026-07-01", age_days: 148, stale: true, basis: "documented" }],
      stale_count: 1, platforms: ["meta", "google_ads"], checks_for_s5: [], kb_version: 3, last_refresh: "2026-11-02", actions: [], evidence: [], coverage: { sources: ["Rule base"], gaps: [] } }, gate: { name: "Rules older than 90 days are flagged in the report", passed: false, hard: false, reason: "One rule is past its freshness limit.", checks: [] } },
    ingest: { markdown: "## Ingest", output: { sources: [{ key: "meta", label: "Meta Ads", platform: "meta", status: "ready", route: "demo", accounts: ["act_1"], rows: 1000, from: iso(first), to: c.end_date, note: "" }], window: { from: c.start_date, to: c.end_date }, history_from: iso(first), currency: "INR", reconciliation: [], ga4_vs_clicks: [], ga4_depth: "aggregate", crm: { rows: 600, source: "upload" }, missing_sources: [], modelled_needed: [], attribution_sources: { platform: true, ga4: true, crm: true }, actions: [], evidence: [], coverage: { sources: ["Meta Ads", "Google Ads", "GA4", "Search Console", "Lead sheet"], gaps: [] } } },
    market: { markdown: "## Market", output: { pulls: [{ competitor: "Ather Energy", key: "atherenergy.com", kind: "meta_ads", items: 150, cached: false, cost_usd: 0, ok: true, note: "", source: "demo" }], brand_footprint: { meta_ads: 40, google_ads: 12, source: "demo" }, cache_hits: 0, partial: false, canary: { ok: true, note: "" }, seo: { domains: 6, source: "demo" }, serp: { keywords: 20, date: "2026-11-20" }, actions: [], evidence: [], coverage: { sources: ["Ad libraries (demo data)"], gaps: [] } } },
    features: { markdown: "## Features", output: { entities: { campaigns: 6, adsets: 6, ads: 12 }, platforms: [], parse: { by_method: { convention: 6 }, classified_spend_share: 1, unsure: [] }, currency: { audit: "INR", converted: [] }, timezone: "Asia/Kolkata", attribution: { note: "", windows: {} }, ga4_match: { matched_spend_share: 1, by_match: {} }, window: { from: c.start_date, to: c.end_date, days: 184 }, history: { from: iso(first), to: c.start_date, days: 140 }, totals: { spend: sumSpend, impressions: totImp, clicks: totClicks, results: sumLeads, result_name: "leads" }, actions: [], evidence: [], coverage: { sources: ["ad_rows", "ga4_rows"], gaps: [] } } },
    indices: { markdown: "## Indices", output: { score: { value: 58, objective_type: "leads", cell_id: "S5.score.account", pillars: [{ pillar: "efficiency", label: "Media efficiency", score: 66, weight: 0.22, indices: ["mei"] }, { pillar: "search", label: "Paid search", score: 38, weight: 0.08, indices: ["search_waste"] }, { pillar: "creative", label: "Creative", score: 52, weight: 0.08, indices: ["fatigue"] }, { pillar: "lead_quality", label: "Lead quality", score: 61, weight: 0.18, indices: ["lqi"] }] },
      account: [{ index_key: "mei", label: "Media Efficiency Index", value: 0.84, unit: "ratio", display: "0.84", benchmark_own: 0.9, benchmark_category: null, score: 66, status: "watch", cell_id: "S5.mei.account", basis: "observed", tells: "Whether the money bought media at a fair price" },
        { index_key: "search_waste", label: "Search Waste %", value: 24, unit: "pct", display: "24%", benchmark_own: 15, benchmark_category: null, score: 30, status: "poor", cell_id: "S5.search_waste.account", basis: "observed", tells: "Money lost on bad queries" },
        { index_key: "fatigue", label: "Creative Fatigue Index", value: 0.62, unit: "ratio", display: "0.62", benchmark_own: 0.7, benchmark_category: null, score: 52, status: "watch", cell_id: "S5.fatigue.account", basis: "observed", tells: "When a creative wore out" },
        { index_key: "freq_sat", label: "Frequency Saturation Point", value: 3.4, unit: "x", display: "3.40x", benchmark_own: null, benchmark_category: null, score: 60, status: "good", cell_id: "S5.freq_sat.account", basis: "observed", tells: "Where reach stopped being worth buying" },
        { index_key: "lp_health", label: "Landing Page Health", value: null, unit: "score", display: "—", status: "na", reason_na: "PageSpeed was not reachable in demo mode", tells: "Whether the page cost conversions" }],
      by_platform: [], campaigns: [], na: [{ index_key: "lp_health", label: "Landing Page Health", reason: "PageSpeed was not reachable in demo mode" }], benchmarks: { own: { from: iso(first), to: c.start_date }, category: { available: false, brands: 1, note: "No category benchmark yet: fewer than three brands in this category." } }, recipes: [], actions: [], evidence: [], coverage: { sources: ["fact_daily"], gaps: ["Landing Page Health not computed"] } } },
    forensics: { markdown: "## Forensics", output: { campaigns: fcamps, ranked: fcamps.map((f) => f.entity_key), strengths: ["Brand search converts efficiently and holds its impression share.", `The lookalike lead campaign delivers the lowest cost per lead in the account at {{S6.cpa.${key(CAMPS[0])}}}.`], weaknesses: ["Search Waste stands at {{S5.search_waste.account}} of non-brand spend.", "The exchange-offer campaign is split across too many ad sets to leave the learning phase."],
      anomalies: [], side_by_side: { platform_conversions: sumLeads, ga4_key_events: sumLeads * 1.4, crm_leads: 600, note: "" },
      actions: [{ id: "F-001", title: "Add negative keywords for the zero-conversion search terms", detail: "Search Waste is {{S5.search_waste.account}} of non-brand spend.", how_to: "Google Ads → Search terms → select the zero-conversion terms → Add as negative keyword at campaign level.", kind: "search_terms", platform: "google_ads", entity_key: key(CAMPS[4]), when: "now", effort: "hours", impact: { metric: "Spend saved", value: 120000, unit: "currency", basis: "modelled" }, priority: 1, evidence_ids: [] },
        { id: "F-002", title: "Consolidate the exchange-offer ad sets", detail: "Most ad sets never left the learning phase.", how_to: "Meta Ads Manager → merge the ad sets into three by city; keep the best creatives.", kind: "structure", platform: "meta", entity_key: key(CAMPS[1]), when: "now", effort: "hours", impact: null, priority: 2, evidence_ids: [] }],
      evidence: [], coverage: { sources: ["index_values", "fact_daily"], gaps: [] } } },
    audience: { markdown: "## Audience", output: { depth: "aggregate", tiers: { method: "quartiles of the brand's own engagement distribution", cutoffs: {}, overall: { bounced: 0.41, browsing: 0.27, evaluating: 0.23, high_intent: 0.09, ids: { bounced: "S7.tier.bounced", browsing: "S7.tier.browsing", evaluating: "S7.tier.evaluating", high_intent: "S7.tier.high_intent" } },
        by_campaign: CAMPS.map((k, i) => ({ entity_key: key(k), platform: k.platform, sessions: ses(k), ...tiersRow(k.campaign, k.verdict === "stop" ? 0.7 : 0.35 + i * 0.02, 0.25, k.verdict === "stop" ? 0.04 : 0.28, k.verdict === "stop" ? 0.01 : 0.1), ids: {} })), by_platform: [] },
      funnel: { stages: [{ stage: "impressions", label: "Impressions", value: totImp, rate_from_prev: null }, { stage: "clicks", label: "Clicks", value: totClicks, rate_from_prev: totClicks / totImp, benchmark_own: 0.02, benchmark_category: null, gap_pts: 0.1 }, { stage: "sessions", label: "Sessions", value: totClicks * 0.72, rate_from_prev: 0.72, benchmark_own: 0.8, benchmark_category: null, gap_pts: -8 },
          { stage: "form_start", label: "Form start", value: sumLeads * 2.4, rate_from_prev: (sumLeads * 2.4) / (totClicks * 0.72), benchmark_own: 0.09, benchmark_category: null, gap_pts: -2.1 }, { stage: "lead", label: "Lead", value: sumLeads, rate_from_prev: 1 / 2.4, benchmark_own: 0.5, benchmark_category: null, gap_pts: -8.3 }], worst_stage: "lead", leak_index: 0.31, by_platform: [], by_campaign: [] },
      paths: { source: "reconstructed", nodes: [{ name: "Landing: /s2" }, { name: "/s2/test-ride" }, { name: "(exit)" }, { name: "Lead" }], links: [{ source: 0, target: 1, value: 5200 }, { source: 0, target: 2, value: 9100 }, { source: 1, target: 3, value: 1900 }, { source: 1, target: 2, value: 3300 }], note: "Reconstructed from GA4 aggregates." },
      segments: [{ key: "high_intent_30d", name: "High intent, last 30 days", definition: "Started the test-ride form, did not submit", size: 4200, size_basis: "observed", recency_days: 30, destination: "Meta custom audience + Google Ads", use_next: "Retarget first with the test-ride offer" },
        { key: "evaluating_30d", name: "Evaluating, last 30 days", definition: "Viewed price or range pages twice", size: 38000, size_basis: "modelled", recency_days: 30, destination: "Meta custom audience", use_next: "Retarget with range and price proof" },
        { key: "leads_submitted", name: "Leads submitted", definition: "Submitted the test-ride form", size: 9100, size_basis: "observed", recency_days: 180, destination: "Meta + Google Ads", use_next: "Exclude from prospecting; seed lookalikes" }],
      overlap: [{ a: "high_intent_30d", b: "evaluating_30d", pct: 22, rule: "Exclude High intent from Evaluating" }], attribution: { available: false, method: "", channels: [], note: "Needs the GA4 BigQuery export." }, lookalike: { status: "below_minimum", auc: null, drivers: [], note: "" },
      reading: "Paid traffic is mostly casual: {{S7.tier.bounced}} bounced and only {{S7.tier.high_intent}} showed high intent. The form is where serious visitors are lost.", actions: [], evidence: [], coverage: { sources: ["fact_ga4_daily"], gaps: ["User-level paths need the BigQuery export"] } } },
    competitors: { markdown: "## Competitors", output: { competitors: [comp("Ather Energy", "atherenergy.com", 140, [["Range and reliability", 0.42], ["Price and offers", 0.3], ["Charging network", 0.18]], true), comp("Ola Electric", "olaelectric.com", 210, [["Price and offers", 0.55], ["Range and reliability", 0.25]], true), comp("TVS iQube", "tvsmotor.com", 60, [["Trust and service", 0.5], ["Price and offers", 0.3]], false)],
      brand: { name: c.brand, key: "voltramotors.example", themes: [{ theme: "Range and reliability", share: 0.5 }, { theme: "Price and offers", share: 0.35 }] },
      sov: { ad: [{ name: "Ola Electric", share: 0.44, is_brand: false }, { name: "Ather Energy", share: 0.3, is_brand: false }, { name: "TVS iQube", share: 0.13, is_brand: false }, { name: c.brand, share: 0.13, is_brand: true }], search: [{ name: "Ola Electric", share: 0.4, is_brand: false }, { name: c.brand, share: 0.08, is_brand: true }], social: [] },
      accuracy: { activity: { target: 0.9, measured: 0.94, label: "validated" }, spend_band: { target: 0.7, measured: 0.74, label: "range" }, traffic: { target: 0.6, measured: 0.48, label: "directional" } },
      model: { status: "ready", n_brands: 14, method: "Gradient-boosted quantile regression on public footprint", validation: "leave-one-brand-out", pairwise_accuracy: 0.81, band_coverage: 0.74, mape: 0.38 }, partial: false, notice: "Competitor figures are modelled from public footprints; spend is a range, never a single figure.",
      actions: [], evidence: [{ id: "E-001", kind: "market", ref: "market_ads", note: "Ather Energy ads in the Meta Ad Library", url: "https://www.facebook.com/ads/library/?q=Ather%20Energy", pulled: "2026-11-20" }, { id: "E-002", kind: "web", ref: "press", note: "A rival's price cut reported in the trade press" }], coverage: { sources: ["market_ads"], gaps: [] } } },
  };
  for (const [stage, list] of Object.entries(cells)) await putCells(tenantId, campaignId, stage, list, "INR");
  await tx([tenantId], async (q) => {
    for (const [agent, v] of Object.entries(outputs))
      await q.q(`insert into agent_runs (tenant_id, campaign_id, agent, status, started_at, finished_at, output, markdown, mode, gate) values ($1,$2,$3,'done',now(),now(),$4::jsonb,$5,'rules',$6::jsonb)
                 on conflict (campaign_id, agent) do update set status = 'done', output = excluded.output, markdown = excluded.markdown, mode = 'rules', gate = excluded.gate, finished_at = now(), error = null`,
        [tenantId, campaignId, agent, JSON.stringify(v.output), v.markdown, JSON.stringify(v.gate ?? { name: "fixture", passed: true, hard: false, reason: "", checks: [] })]);
  });
  return { campaigns: CAMPS.length, facts: facts.length };
}
