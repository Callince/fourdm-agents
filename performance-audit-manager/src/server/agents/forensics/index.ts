import "server-only";
import { tx } from "../../db";
import { displayOf, fillCells, type Cell } from "../../cells";
import { VERDICTS, type Verdict } from "@/lib/audit";
import { fragmentUnit, periods, withCleanup } from "../../features/fx";
import { indexTable } from "../../indices";
import { asArr, asStr, briefBlock, bullets, clip, idGen, mdTable, obj, STYLE } from "../shared";
import { AGENT_META, type Action, type AgentCtx, type AgentResult, type Evidence, type Gate } from "../types";

/**
 * S6 · Campaign forensics. Python (pam.forensics) judges every campaign from explicit rules over the S5 indices,
 * splits its cost-per-result change into CPM, CTR and conversion-rate effects with a bootstrap interval, names the
 * lever that cost the most and what repairing it would have saved, and writes a templated finding for EVERY campaign.
 * A model then rewrites the finding only for the top and bottom campaigns by score and those an index flags — at most
 * `ctx.caps.forensic_writeups` — and each reply is checked: every figure must be a registered cell token.
 */
type Decomp = { metric: "cpa" | "cpc"; cpm_pts: number | null; ctr_pts: number | null; cvr_pts: number | null; total_pct: number; ci_low: number | null; ci_high: number | null; significant: boolean | null;
  period: { a: { from: string; to: string; label: string }; b: { from: string; to: string; label: string } }; rates_a: Record<string, number | null>; rates_b: Record<string, number | null> };
export type ForensicCampaign = {
  entity_key: string; platform: string; campaign: string; funnel_stage: string; verdict: Verdict; verdict_rule: string; confidence: "high" | "medium" | "low"; score: number | null; rank: number;
  spend: number; results: number; cpa: number | null; cpa_prev: number | null; cpa_change_pct: number | null; decomposition: Decomp | null;
  drivers: { flag: string; index_key: string; text: string }[]; flags: string[]; lever: "cpm" | "ctr" | "cvr" | null; could_save: number | null; could_save_cell: string | null; could_save_basis: string | null;
  why: string; better: string; written: boolean; days: number; cost_ratio: number | null; headroom: "open" | "limited"; cells: Record<string, string>;
};
type Computed = {
  campaigns: ForensicCampaign[]; ranked: string[]; strengths: Finding[]; weaknesses: Finding[];
  anomalies: { date: string; platform: string; campaign: string; metric: string; z: number; value: number; expected: number | null; note: string }[];
  side_by_side: Record<string, unknown> & { note: string }; cells: Cell[];
  models: { kind: string; status: string; method: string; minimum_rule: string; fallback: string | null; metrics: Record<string, unknown> }[]; conv_cpa: number | null; conv_cpql: number | null;
};
type Finding = { area: string; index_key: string; label: string; cell_id: string; score: number | null; text: string };

const FIX: Record<string, { title: (n: string) => string; how: (platform: string) => string; kind: Action["kind"]; effort: Action["effort"] }> = {
  fragmentation: { title: (n) => `Consolidate the ad sets of "${n}"`, kind: "structure", effort: "hours",
    how: () => "In Ads Manager, merge ad sets that target overlapping audiences into the two or three largest, move the budget to campaign level (Advantage campaign budget), and leave them unedited for a week so each can gather enough results to leave the learning phase." },
  search_waste: { title: (n) => `Cut the off-target search terms in "${n}"`, kind: "search_terms", effort: "hours",
    how: () => "Open the search-terms report for the window, sort by cost with conversions at zero, and add the off-target queries as negative keywords (phrase match) at campaign level. Move broad-match keywords that drive them to phrase or exact." },
  fatigue: { title: (n) => `Replace the worn-out creative in "${n}"`, kind: "creative", effort: "days",
    how: () => "Pause the ads whose click-through rate has fallen from its peak and launch new creative on the same audience; cap frequency for retargeting audiences and rotate creative before the point where click-through broke." },
  rank_loss: { title: (n) => `Win back the impression share "${n}" loses to rank`, kind: "search_terms", effort: "days",
    how: () => "Raise ad rank before budget: tighten ad groups so each ad matches its keywords, improve the landing page for those keywords, then review bids or the target CPA." },
  quality_score: { title: (n) => `Raise Quality Score in "${n}"`, kind: "search_terms", effort: "days",
    how: () => "For keywords scored below five, rewrite the responsive search ads to carry the keyword in the headlines, send them to a page that answers the query, and pause keywords the page cannot serve." },
  traffic_integrity: { title: (n) => `Find where the clicks of "${n}" are going`, kind: "tracking", effort: "hours",
    how: (p) => p === "meta" ? "Break the campaign down by placement in Ads Manager and exclude the placements with clicks and no landing-page views (Audience Network and in-app placements are the usual cause); check that every ad URL carries the utm tags and that the page loads on mobile data." : "Check the final URLs and tracking template, exclude placements with clicks and no sessions, and confirm the GA4 tag fires on the landing page." },
  lead_quality: { title: (n) => `Tighten who "${n}" collects leads from`, kind: "audience", effort: "hours",
    how: () => "Add a qualifying question to the lead form (higher-intent form type), narrow the audience to the segments whose leads qualify, and optimise for a qualified-lead event from the CRM instead of every form fill." },
  untracked: { title: (n) => `Tag "${n}" so GA4 can see it`, kind: "tracking", effort: "minutes",
    how: () => "Set utm_source, utm_medium and utm_campaign on every ad URL — utm_campaign must be the campaign's exact name — or switch on auto-tagging and link the ad account to the GA4 property." },
};
const FIX_ORDER = ["fragmentation", "search_waste", "fatigue", "rank_loss", "quality_score", "traffic_integrity", "lead_quality", "untracked"];

/** A model's sentence is kept only if every {{token}} is one of the campaign's cells and no figure is written by hand. */
export function checkWritten(text: string, cells: Map<string, { display: string }>, names: string[]): { ok: boolean; why?: string } {
  const t = text.trim();
  if (t.length < 40 || t.length > 1200) return { ok: false, why: "length" };
  if (fillCells(t, cells).missing.length) return { ok: false, why: "unknown cell token" };
  let bare = t.replace(/\{\{[^{}]+\}\}/g, " ").replace(/\bGA4\b/g, " ");          // "GA4" is a name, not a figure
  for (const n of names.filter(Boolean).sort((a, b) => b.length - a.length)) bare = bare.split(n).join(" ");
  if (/\d/.test(bare)) return { ok: false, why: "a figure written by hand" };
  return { ok: true };
}

export async function run(ctx: AgentCtx): Promise<AgentResult> {
  const { tenantId, campaign: c, currency } = ctx;
  const cid = c.id, gateName = AGENT_META.forensics.gate;
  const p = periods(c);
  const s5 = ctx.prior.indices?.output;
  const s5camps = asArr(s5?.campaigns).map(obj).filter((k) => k.entity_key);
  if (!p || !s5camps.length) {
    const reason = "S5 (Measurement indices) has no campaign results for this audit, so there is nothing to judge. Run S4 and S5, then run this stage again.";
    return { output: { campaigns: [], ranked: [], strengths: [], weaknesses: [], anomalies: [], side_by_side: { platform_conversions: null, ga4_key_events: null, crm_leads: null, note: reason }, actions: [], evidence: [], coverage: { sources: [], gaps: [reason] } },
      markdown: reason, mode: "rules", gate: { name: gateName, passed: false, hard: false, reason, checks: [{ check: "S5 campaign results present", passed: false, value: 0 }] } };
  }
  const { window: win, history: hist } = p;

  const [facts, ga4, crm, idx] = [
    await ctx.csv(`select to_char(date,'YYYY-MM-DD') date, platform, campaign, in_window, sum(spend)::float8 spend, sum(impressions)::float8 impressions, sum(clicks)::float8 clicks, sum(link_clicks)::float8 link_clicks,
                          sum(conversions)::float8 conversions, sum(leads)::float8 leads, sum(purchases)::float8 purchases, sum(installs)::float8 installs, sum(revenue)::float8 revenue
                     from fact_daily where campaign_id = $1 group by date, platform, campaign, in_window`, [cid]),
    await ctx.csv(`select platform, sum(key_events)::float8 key_events, sum(sessions)::float8 sessions from fact_ga4_daily where campaign_id = $1 and in_window group by platform`, [cid]),
    await ctx.csv(`select d.platform, count(*)::float8 n, count(*) filter (where l.qualified)::float8 qualified
                     from crm_leads l left join lateral (select case when l.platform <> '' then l.platform when l.utm_source ~* '(facebook|instagram|meta|^fb$|^ig$)' then 'meta' when l.utm_source ~* '(google|youtube|adwords)' then 'google_ads' else 'other' end platform) d on true
                    where l.tenant_id = (select tenant_id from campaigns where id = $1) and l.lead_date between $2::date and $3::date group by d.platform`, [cid, win.from, win.to]),
    (await indexTable(tenantId, cid)).filter((r) => r.level === "account" || r.level === "campaign"),
  ];
  const unit = fragmentUnit(currency);
  // What kind of campaign each is (S4): one that collects its results on the platform is not judged on website visits.
  const kind = new Map((await tx([tenantId], (q) => q.q<{ entity_key: string; campaign_type: string; objective: string }>(`select entity_key, campaign_type, objective from dim_entity where campaign_id = $1 and level = 'campaign'`, [cid]))).map((r) => [r.entity_key, { campaign_type: r.campaign_type, objective: r.objective }]));
  const res = await withCleanup([facts.path, ga4.path, crm.path], () => ctx.py<Computed>("forensics_compute", {
    window: win, history: hist, currency, objective_type: c.objective_type, facts_csv: facts.path, ga4_csv: ga4.path, crm_csv: crm.path,
    campaigns: s5camps.map((k) => ({ ...k, ...(kind.get(String(k.entity_key)) ?? {}) })), index_rows: idx.map((r) => ({ index_key: r.index_key, level: r.level, entity_key: r.entity_key, value: r.value, score: r.score, status: r.status, reason_na: r.reason_na, detail: r.detail, cell_id: r.cell_id, label: r.label })),
    n_campaigns: Number(obj(s5?.campaigns_all).count) || s5camps.length, totals: obj(s5?.totals), result_name: asStr(s5?.result_name), lqi_target: obj(s5?.lqi_target), fragment_unit_label: unit.label,
  }, 240_000));

  const totalSave = res.campaigns.reduce((s, k) => s + (k.could_save ?? 0), 0);
  res.cells.push({ id: "S6.could_save.account", label: "What repairing each campaign's costliest lever would have saved, all campaigns", value: totalSave || null, text: totalSave ? null : "nothing quantified", unit: "currency", basis: "modelled", source: "fact_daily + index_values" });
  await ctx.cells(res.cells);
  const display = new Map<string, { display: string }>(res.cells.map((x) => [x.id, { display: x.display ?? displayOf(x, currency) }]));
  for (const r of idx) if (r.cell_id && r.display) display.set(r.cell_id, { display: r.display });

  // ── model write-ups: top and bottom by score, then the flagged ones — capped, validated, templated otherwise ──
  const cap = Math.max(0, ctx.caps.forensic_writeups | 0);
  const judged = res.campaigns.filter((k) => k.verdict !== "insufficient");
  const pick: ForensicCampaign[] = [];
  const add = (k?: ForensicCampaign) => { if (k && !pick.includes(k) && pick.length < cap) pick.push(k); };
  for (let i = 0; i < 3; i++) { add(judged[i]); add(judged[judged.length - 1 - i]); }
  for (const k of [...judged].sort((a, b) => (b.could_save ?? 0) - (a.could_save ?? 0))) if (k.flags.length) add(k);
  let mode: "llm" | "rules" = "rules";
  let rejected = 0, modelGone = !pick.length;
  if (pick.length) ctx.log(`Writing up ${pick.length} of ${res.campaigns.length} campaign(s) with a model (the cap is ${cap}); the rest keep their templated finding.`);
  else if (cap === 0) ctx.log("This run buys no model write-ups (depth or cost cap): every campaign keeps its templated finding.");
  for (let i = 0; i < pick.length && !modelGone; i += 3) {
    if (ctx.stopped()) break;
    await Promise.all(pick.slice(i, i + 3).map(async (k) => {
      const mine = new Map([...display].filter(([id]) => id.endsWith(`.${k.entity_key}`) || id === "S5.score.account" || id.startsWith("S6.sbs.")));
      const r = await ctx.llm({
        task: "forensics", json: true,
        system: `${STYLE}\nYou explain one ad campaign's result to the client. Return JSON only: {"why":"…","better":"…"}. "why": two to four sentences on why it performed as it did — the mechanism, not a list of metrics. "better": one to three sentences on what would have made it better. Keep the verdict you are given. Every figure must be a cell token like {{S6.cpa.x}} copied exactly from the cells map; write no digits yourself.`,
        prompt: clip({ brief: briefBlock(c), campaign: { name: k.campaign, platform: k.platform, funnel_stage: k.funnel_stage, verdict: k.verdict, verdict_rule: k.verdict_rule, confidence: k.confidence, flags: k.flags, lever: k.lever, could_save_basis: k.could_save_basis,
          decomposition_period: k.decomposition?.period, change_significant: k.decomposition?.significant ?? null }, draft_from_the_rules: { why: k.why, better: k.better }, cells: Object.fromEntries([...mine].map(([id, v]) => [id, v.display])) }, 12000, 60),
      });
      if (!r) { modelGone = true; return; }
      const j = obj(r.json);
      const names = [k.campaign, c.brand, ...c.brand_terms];
      let used = false;
      for (const f of ["why", "better"] as const) {
        const text = asStr(j[f], 1400);
        const chk = checkWritten(text, mine, names);
        if (chk.ok) { k[f] = text; used = true; } else rejected++;
      }
      if (used) { k.written = true; mode = "llm"; }
    }));
  }
  if (rejected) ctx.log(`${rejected} model sentence(s) were rejected (an unknown cell token or a figure written by hand) — the templated text is used for those.`);

  await tx([tenantId], async (q) => {
    await q.q(`delete from ml_models where campaign_id = $1 and kind = any($2::text[])`, [cid, res.models.map((m) => m.kind)]);
    for (const m of res.models) await q.q(`insert into ml_models (tenant_id, campaign_id, kind, status, method, minimum_rule, fallback, metrics) values ($1,$2,$3,$4,$5,$6,$7,$8::jsonb)`, [tenantId, cid, m.kind, m.status, m.method, m.minimum_rule, m.fallback, JSON.stringify(m.metrics ?? {})]);
  });

  // ── course corrections to make now ──
  const next = idGen("F");
  const evidence: Evidence[] = [
    { id: "E-001", kind: "computed", ref: "index_values (campaign level)", note: `verdict rules over the S5 indices for ${res.campaigns.length} campaign(s)` },
    { id: "E-002", kind: "ads", ref: "fact_daily", note: `daily delivery ${hist.from} to ${win.to}: CPA decomposition with a bootstrap interval over days` },
  ];
  const actions: Action[] = [];
  const scale = res.campaigns.filter((k) => k.verdict === "scale");
  for (const k of [...res.campaigns].sort((a, b) => (b.could_save ?? 0) - (a.could_save ?? 0) || b.spend - a.spend)) {
    if (k.verdict === "stop")
      actions.push({ id: next(), title: `Pause "${k.campaign}" and move its budget`, detail: `${k.why} It spent {{S6.spend.${k.entity_key}}} in the window.`,
        how_to: `Pause the campaign in ${k.platform === "meta" ? "Ads Manager" : "Google Ads"}. ${scale.length ? `Move its daily budget to ${scale.slice(0, 2).map((x) => `"${x.campaign}"`).join(" and ")}, in steps of a fifth, watching cost per result after each step.` : "Hold the budget until a campaign earns it."}`,
        kind: "budget", platform: k.platform, entity_key: k.entity_key, when: "now", effort: "minutes", impact: { metric: "spend in the window at this campaign", value: k.spend, unit: currency, basis: "observed", cell_id: `S6.spend.${k.entity_key}` }, priority: 1, evidence_ids: ["E-001"] });
    else if (k.verdict === "fix" || k.flags.includes("untracked")) {
      let first = true;
      for (const f of FIX_ORDER.filter((x) => k.flags.includes(x))) {
        const d = k.drivers.find((x) => x.flag === f);
        actions.push({ id: next(), title: FIX[f].title(k.campaign), detail: d?.text ?? k.why, how_to: FIX[f].how(k.platform), kind: FIX[f].kind, platform: k.platform, entity_key: k.entity_key, when: "now", effort: FIX[f].effort,
          impact: first && k.could_save && k.could_save_cell ? { metric: "what it would have saved in the window", value: k.could_save, unit: currency, basis: "modelled", cell_id: k.could_save_cell } : null,
          priority: first && (k.could_save ?? 0) > 0 ? 1 : 2, evidence_ids: ["E-001", "E-002"] });
        first = false;
      }
      if (first && k.verdict === "fix" && k.lever && k.could_save_cell)
        actions.push({ id: next(), title: `Bring ${k.lever === "cpm" ? "the cost of media" : k.lever === "ctr" ? "click-through rate" : "conversion rate"} back on "${k.campaign}"`, detail: k.why,
          how_to: k.lever === "cpm" ? "Check what changed when CPM rose — audience size, placements, bid strategy, competing ad sets in the same auction — and widen the audience or remove the overlap." : k.lever === "ctr" ? "Refresh the creative and check the audience has not been exhausted." : "Check the landing page and the lead form for what changed between the two periods.",
          kind: "course_correction", platform: k.platform, entity_key: k.entity_key, when: "now", effort: "hours", impact: { metric: "what it would have saved in the window", value: k.could_save, unit: currency, basis: "modelled", cell_id: k.could_save_cell }, priority: 2, evidence_ids: ["E-002"] });
    } else if (k.verdict === "scale")
      actions.push({ id: next(), title: k.headroom === "limited" ? `Keep "${k.campaign}" fully funded` : `Give "${k.campaign}" more budget`, detail: k.why,
        how_to: k.headroom === "limited" ? `${k.better} Do not let it run out of budget; raise it only while it still finds new people or impressions.` : `${k.better} Raise its daily budget by a fifth at a time and wait three to four days between steps; stop raising when cost per result climbs past the conversion-stage level.`,
        kind: "budget", platform: k.platform, entity_key: k.entity_key, when: "now", effort: "minutes", impact: null, priority: 3, evidence_ids: ["E-001"] });
  }

  // ── output ──
  const n = (v: Verdict) => res.campaigns.filter((k) => k.verdict === v).length;
  const noLabel = res.campaigns.filter((k) => !k.confidence);
  const noInterval = res.campaigns.filter((k) => k.verdict !== "insufficient" && (!k.decomposition || k.decomposition.ci_low == null));
  const gaps: string[] = [];
  if (noInterval.length) gaps.push(`${noInterval.length} campaign(s) ran too briefly to split their cost change or to put an interval on it: ${noInterval.slice(0, 6).map((k) => k.campaign).join("; ")}.`);
  if (!res.side_by_side.ga4_key_events) gaps.push("GA4 is not connected: platform conversions have no second count.");
  if (!res.side_by_side.crm_leads) gaps.push("No CRM or lead sheet: lead quality has no source of truth and verdicts on conversion campaigns rest on platform cost per result alone.");
  for (const m of res.models) if (m.status === "below_minimum") gaps.push(`Anomaly scan below its minimum data rule (${m.minimum_rule}): ${m.fallback}.`);
  if (cap > 0 && modelGone && pick.length && mode === "rules") gaps.push("The model was not available for the written forensics: every finding is the templated one, written from the computed figures.");
  const gate: Gate = {
    name: gateName, hard: false, passed: noLabel.length === 0 && noInterval.length === 0,
    reason: noLabel.length ? `${noLabel.length} verdict(s) carry no confidence label.` : noInterval.length ? `${noInterval.length} verdict(s) carry no interval because the campaign ran too briefly to split its cost change: ${noInterval.slice(0, 5).map((k) => k.campaign).join("; ")}.` : "",
    checks: [
      { check: "Every verdict carries a confidence label", passed: noLabel.length === 0, value: `${res.campaigns.length - noLabel.length} of ${res.campaigns.length}` },
      { check: "Every judged campaign's cost change carries a bootstrap interval", passed: noInterval.length === 0, value: `${judged.length - noInterval.length} of ${judged.length}` },
      { check: "Changes whose interval includes zero are labelled not significant", passed: true, value: `${res.campaigns.filter((k) => k.decomposition?.significant === false).length} not significant` },
    ],
  };
  const output = {
    campaigns: res.campaigns, ranked: res.ranked, strengths: res.strengths, weaknesses: res.weaknesses, anomalies: res.anomalies, side_by_side: res.side_by_side,
    counts: { scale: n("scale"), fix: n("fix"), stop: n("stop"), insufficient: n("insufficient") }, could_save_total: { value: totalSave, cell_id: "S6.could_save.account" }, currency, benchmarks: { conv_cpa: res.conv_cpa, conv_cpql: res.conv_cpql }, writeups: { cap, written: res.campaigns.filter((k) => k.written).length, rejected },
    display: Object.fromEntries([...display].filter(([id]) => id.startsWith("S6.") || res.strengths.concat(res.weaknesses).some((f) => f.cell_id === id)).map(([id, v]) => [id, v.display])),
    models: res.models, window: win, actions, evidence,
    coverage: { sources: ["fact_daily", "index_values", ...(res.side_by_side.ga4_key_events ? ["fact_ga4_daily"] : []), ...(res.side_by_side.crm_leads ? ["crm_leads"] : [])], gaps },
  };

  const d = (v: number | null | undefined, unit: Cell["unit"]) => displayOf({ value: v ?? null, unit }, currency);
  const judgedList = res.campaigns.filter((k) => k.verdict !== "insufficient");
  const judgedSpend = judgedList.reduce((x, k) => x + k.spend, 0);
  const detailed = [...judgedList].sort((x, y) => y.spend - x.spend).slice(0, 40).sort((x, y) => x.rank - y.rank);
  const small = res.campaigns.filter((k) => k.verdict === "insufficient").sort((a, b) => b.spend - a.spend);
  const smallSpend = small.reduce((s, k) => s + k.spend, 0);
  const all = obj(s5?.campaigns_all);
  const leftOut = Math.max(0, (Number(all.count) || 0) - (Number(all.listed) || 0));
  const coverageNote = leftOut ? ` The account ran ${Number(all.count)} campaigns in the window; the ${Number(all.listed)} largest by spend (${d(Number(all.spend) ? (Number(all.listed_spend) / Number(all.spend)) * 100 : null, "pct")} of spend) are looked at one by one, and the ${leftOut} smallest are counted in the account totals only.` : "";
  const lv = (l: string | null) => (l === "cpm" ? "CPM" : l === "ctr" ? "Click-through rate" : l === "cvr" ? "Conversion rate" : "—");
  const markdown = [
    `## Which campaigns worked`,
    `${res.campaigns.length} campaigns were judged on the objective-weighted score from S5 and a fixed set of rules: ${n("scale")} to scale, ${n("fix")} to fix, ${n("stop")} to stop${n("insufficient") ? `, ${n("insufficient")} with too little delivery to judge` : ""}.${coverageNote} Conversion-stage campaigns are compared on cost per ${res.conv_cpql ? "qualified lead (the lead sheet is the source of truth)" : "result"}; upper-funnel campaigns on the price of media and the quality of the traffic they sent.`,
    mdTable(["#", "Campaign", "Platform", "Stage", "Verdict", "Confidence", "Score", "Spend", "Results", "Cost per result"], judgedList.map((k) => [k.rank, k.campaign, k.platform, k.funnel_stage || "—", VERDICTS[k.verdict].label, k.confidence, d(k.score, "score"), d(k.spend, "currency"), d(k.results, "count"), d(k.cpa, "currency")])),
    `## What could have been better`,
    `For each campaign the change in cost per result between two periods is split into the part due to the price of media (CPM), click-through rate and conversion rate. The interval comes from resampling days; a change whose interval includes zero is not significant and no saving is claimed from it. "Could have saved" is what the costliest lever cost: the same results at that lever's earlier level, or the spend on search terms that never converted.`,
    mdTable(["Campaign", "Change", "Interval", "CPM effect", "CTR effect", "CVR effect", "Lever", "Could have saved"], res.campaigns.filter((k) => k.decomposition).map((k) => { const x = k.decomposition!; return [k.campaign, d(x.total_pct, "pct"), x.ci_low == null ? "—" : `${d(x.ci_low, "pct")} to ${d(x.ci_high, "pct")}${x.significant ? "" : " (not significant)"}`,
      d(x.cpm_pts, "pct"), d(x.ctr_pts, "pct"), x.cvr_pts == null ? "—" : d(x.cvr_pts, "pct"), lv(k.lever), k.could_save ? d(k.could_save, "currency") : "—"]; })),
    `## Campaign by campaign`,
    judgedList.length > detailed.length ? `The ${detailed.length} largest judged campaigns by spend are written out here (${d(judgedSpend ? (detailed.reduce((x, k) => x + k.spend, 0) / judgedSpend) * 100 : null, "pct")} of the judged spend). Every other campaign's finding is on the Campaign forensics page and in the data workbook.` : "",
    ...detailed.map((k) => `**${k.rank}. ${k.campaign}** — ${VERDICTS[k.verdict].label}, ${k.confidence} confidence\n\n${k.why}\n\n_What would have made it better:_ ${k.better || "Nothing specific stands out in the indices."}`),
    small.length ? `## Campaigns too small to judge\n${small.length} campaign${small.length === 1 ? "" : "s"} delivered too little in the window for a verdict (${d(smallSpend, "currency")} between them). ${small.length > 25 ? "The 25 largest:" : ""}\n\n${mdTable(["Campaign", "Platform", "Spend", "Results", "Days"], small.slice(0, 25).map((k) => [k.campaign, k.platform, d(k.spend, "currency"), d(k.results, "count"), k.days]))}` : "",
    `## Strengths and weaknesses of the account`,
    res.strengths.length ? `**Strengths**\n${bullets(res.strengths.map((f) => `${f.text} (${f.area})`))}` : "No index at account level is in the good band.",
    res.weaknesses.length ? `**Weaknesses**\n${bullets(res.weaknesses.map((f) => `${f.text} (${f.area})`))}` : "No index at account level is in the poor band.",
    `## Platform, GA4 and CRM side by side`,
    res.side_by_side.note,
    res.anomalies.length ? `## Days that do not fit the pattern\nEach daily series was split into trend and weekday pattern (a moving-average decomposition, STL-like) and the leftover scored with a robust z (median and MAD). The largest:\n\n${mdTable(["Date", "Campaign", "Metric", "Robust z", "What"], res.anomalies.slice(0, 12).map((a) => [a.date, a.campaign, a.metric.toUpperCase(), a.z.toFixed(1), a.note]))}` : `## Days that do not fit the pattern\nNo day stands out from its campaign's own trend and weekday pattern${res.models.some((m) => m.status === "below_minimum") ? " — and no campaign has the four weeks of daily data the scan needs" : ""}.`,
    `## Course corrections to make now`,
    actions.length ? bullets(actions.filter((a) => a.priority <= 2).slice(0, 14).map((a) => `**${a.title}.** ${a.how_to}`)) : "None.",
    gaps.length ? `## What this cannot tell us\n${bullets(gaps)}` : "",
  ].filter(Boolean).join("\n\n");

  return { output, markdown, mode, gate };
}
