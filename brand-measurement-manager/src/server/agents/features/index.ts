import "server-only";
import { refreshStats, STAT_TABLES, tx } from "../../db";
import { displayOf } from "../../cells";
import { FUNNEL_STAGES } from "@/lib/audit";
import { GA4_PAID, fx, periods, usdPerOf, withCleanup } from "../../features/fx";
import { asArr, asNum, asStr, briefBlock, bullets, clip, mdTable, obj, STYLE } from "../shared";
import { AGENT_META, type Action, type AgentCtx, type AgentResult, type Evidence, type Gate, type GateCheck } from "../types";

/**
 * S2 · Normalise and build features. Builds the canonical layer every later stage reads:
 *   dim_entity      what each campaign / ad set / ad name and its settings say (funnel stage, audience, geography, theme)
 *   fact_daily      daily facts in the brief's currency for the window and the six months before it (`in_window`)
 *   fact_ga4_daily  GA4 paid behaviour tied ONCE to a platform campaign (exact → normalised → id → fuzzy → unmatched)
 * The heavy lifting is SQL (insert … select … group by); Python only reads the distinct names. A model sees only the
 * names the rules could not place, and at most MAX_MODEL_NAMES of them.
 */
const MAX_MODEL_NAMES = 40;
const OBJECTIVES = ["awareness", "reach", "video_views", "traffic", "engagement", "leads", "sales", "app_installs", "messages"];
const AUDIENCE_TYPES = ["broad", "interest", "lookalike", "retargeting", "custom", "keyword"];
const MATCH_ORDER = ["exact", "normalised", "id", "fuzzy"];

type Entity = {
  platform: string; account_id: string; campaign: string; adset: string; ad: string; level: string; entity_key: string; campaign_type: string; objective: string; funnel_stage: string;
  audience: string; audience_type: string; geo: string; format: string; creative_id: string; theme: string; parse_method: string; parse_confidence: number | null;
  first_date: string | null; last_date: string | null; spend: number;
};
type Parsed = {
  entities: Entity[]; unsure: { entity_key: string; platform: string; campaign: string; spend: number; why: string }[]; by_method: Record<string, number>;
  rates: { currency: string; rate: number | null; basis: string; spend_native: number }[];
  ga4_map: { source_medium: string; ga4_campaign: string; platform: string; campaign: string; match: string; sessions: number }[];
  convention: { delim: string; slots: string[] } | null;
};

export async function run(ctx: AgentCtx): Promise<AgentResult> {
  const { tenantId, campaign: c, currency } = ctx;
  const cid = c.id;
  const p = periods(c);
  const gateName = AGENT_META.features.gate;
  if (!p) {
    const reason = "The measurement window is not set in the brief, so there is no period to build the daily facts for. Set the start and end dates in the brief and run again.";
    return { output: { actions: [], evidence: [], coverage: { sources: [], gaps: [reason] } }, markdown: reason, mode: "rules", gate: { name: gateName, passed: false, hard: true, reason, checks: [{ check: "Measurement window set", passed: false }] } };
  }
  const { window: win, history: hist } = p;

  // Which ad platforms are in scope: the brief's list when it names any platform that has rows, else everything connected.
  const have = await tx([tenantId], (q) => q.q<{ platform: string }>(`select distinct platform from ad_rows where tenant_id = $1 and date between $2::date and $3::date`, [tenantId, hist.from, win.to]));
  const scoped = have.map((r) => r.platform).filter((x) => c.platforms.includes(x));
  const platforms = scoped.length ? scoped : have.map((r) => r.platform);
  if (!platforms.length) {
    await clear(tenantId, cid);
    const reason = `No ad rows were found between ${hist.from} and ${win.to}. Connect a paid platform (Meta Ads, Google Ads) on the Connect page and pull its data, then run again.`;
    return { output: { actions: [], evidence: [], coverage: { sources: [], gaps: [reason] } }, markdown: reason, mode: "rules", gate: { name: gateName, passed: false, hard: true, reason, checks: [{ check: "Ad rows in the window or the six months before", passed: false, value: 0 }] } };
  }
  const left = have.map((r) => r.platform).filter((x) => !platforms.includes(x));

  ctx.log(`Reading the distinct campaigns, ad sets and ads for ${platforms.join(", ")} (${hist.from} to ${win.to})…`);
  const ent = await ctx.csv(
    `select platform, max(account_id) account_id, campaign, adset, ad, max(campaign_ext_id) campaign_ext_id, max(ad_ext_id) ad_ext_id, max(campaign_type) campaign_type,
            max(campaign_objective) campaign_objective, max(audience) audience, max(format) format, max(left(narrative, 200)) narrative,
            to_char(min(date),'YYYY-MM-DD') first_date, to_char(max(date),'YYYY-MM-DD') last_date,
            sum(case when date >= $3::date then spend else 0 end)::float8 spend, max(upper(currency)) currency
       from ad_rows where tenant_id = $1 and date between $2::date and $4::date and platform = any($5::text[])
      group by platform, campaign, adset, ad`, [tenantId, hist.from, win.from, win.to, platforms]);
  const ga4 = await ctx.csv(
    `select source_medium, max(channel) channel, campaign ga4_campaign, sum(sessions)::float8 sessions
       from ga4_rows where tenant_id = $1 and date between $2::date and $3::date and ${GA4_PAID}
      group by source_medium, campaign`, [tenantId, hist.from, win.to]);
  const rates = await fx();
  const parsed = await withCleanup([ent.path, ga4.path], () => ctx.py<Parsed>("features_parse", {
    entities_csv: ent.path, ga4_csv: ga4.rows ? ga4.path : null, naming_hint: c.naming_hint, currency, fx: usdPerOf(rates), fx_basis: rates.basis,
    geo_words: [...ctx.geo.cities, ...ctx.geo.countries.map((x) => x.name)],
  }, 120_000));

  // ── a model for the names still unsure (capped; first-party → Anthropic only) ──
  const camps = parsed.entities.filter((e) => e.level === "campaign");
  let mode: "llm" | "rules" = "rules";
  const stillUnsure = new Map(parsed.unsure.map((u) => [u.entity_key, u]));
  if (parsed.unsure.length) {
    const ask = parsed.unsure.slice(0, MAX_MODEL_NAMES);
    ctx.log(`${parsed.unsure.length} campaign name(s) could not be placed by the convention or the rules — asking a model about ${ask.length}.`);
    const r = await ctx.llm({
      task: "features", json: true,
      system: `${STYLE}\nYou read ad-campaign names and say what each one is. Return JSON only: {"campaigns":[{"entity_key":"…","funnel_stage":"awareness|consideration|conversion|retargeting|unknown","objective":"${OBJECTIVES.join("|")}|unknown","audience_type":"${AUDIENCE_TYPES.join("|")}|unknown","geo":"…","theme":"…","confidence":0.0}]}. Use "unknown" when the name does not say — never guess. confidence is 0 to 1.`,
      prompt: clip({ brief: briefBlock(c), naming_convention: c.naming_hint || "not given", campaigns: ask.map((u) => ({ entity_key: u.entity_key, platform: u.platform, name: u.campaign })) }, 14000, MAX_MODEL_NAMES),
    });
    if (r) {
      for (const raw of asArr(obj(r.json).campaigns)) {
        const m = obj(raw);
        const key = asStr(m.entity_key, 400), stage = asStr(m.funnel_stage, 30).toLowerCase();
        const e = camps.find((x) => x.entity_key === key);
        if (!e || !stillUnsure.has(key) || !(FUNNEL_STAGES as readonly string[]).includes(stage)) continue;   // a wrong shape or "unknown" leaves the name unsure
        const conf = Math.min(0.7, Math.max(0, asNum(m.confidence) ?? 0.5));
        const objective = asStr(m.objective, 30).toLowerCase(), aud = asStr(m.audience_type, 30).toLowerCase();
        const patch = { funnel_stage: stage, objective: OBJECTIVES.includes(objective) ? objective : e.objective, audience_type: AUDIENCE_TYPES.includes(aud) ? aud : e.audience_type,
          geo: e.geo || asStr(m.geo, 80), theme: e.theme || asStr(m.theme, 120), parse_method: "model", parse_confidence: conf };
        for (const x of parsed.entities) if (x.platform === e.platform && x.campaign === e.campaign) Object.assign(x, { ...patch, theme: x.level === "ad" ? x.theme : patch.theme, audience_type: x.level === "campaign" ? patch.audience_type : x.audience_type || patch.audience_type });
        stillUnsure.delete(key);
        mode = "llm";
      }
    }
  }
  // A name no rule places and no model placed this time (none was asked, or none answered) keeps the place an earlier
  // run gave it, rather than dropping back to unclassified.
  if (stillUnsure.size) {
    const prior = await tx([tenantId], (q) => q.q<{ entity_key: string; funnel_stage: string; objective: string; audience_type: string; parse_method: string; parse_confidence: number | null }>(
      `select entity_key, funnel_stage, objective, audience_type, parse_method, parse_confidence from dim_entity
        where campaign_id = $1 and level = 'campaign' and coalesce(funnel_stage, '') <> '' and entity_key = any($2::text[])`, [cid, [...stillUnsure.keys()]]));
    for (const p of prior) {
      const e = camps.find((x) => x.entity_key === p.entity_key);
      if (!e) continue;
      const patch = { funnel_stage: p.funnel_stage, objective: p.objective || e.objective, parse_method: p.parse_method, parse_confidence: p.parse_confidence ?? e.parse_confidence };
      for (const x of parsed.entities) if (x.platform === e.platform && x.campaign === e.campaign)
        Object.assign(x, { ...patch, audience_type: x.level === "campaign" ? p.audience_type || e.audience_type : x.audience_type || p.audience_type });
      stillUnsure.delete(p.entity_key);
    }
  }
  const byMethod: Record<string, number> = { convention: 0, rules: 0, model: 0, settings: 0 };
  for (const e of camps) if (e.funnel_stage) byMethod[e.parse_method] = (byMethod[e.parse_method] ?? 0) + 1;

  // ── currency: one brief currency; a different account currency is converted at a stated rate or left out ──
  const usable = parsed.rates.filter((r) => r.rate != null);
  const noRate = parsed.rates.filter((r) => r.rate == null);
  const converted = parsed.rates.filter((r) => r.currency !== currency && r.rate != null).map((r) => ({ from: r.currency, rate: r.rate as number, basis: rates.basis }));

  // ── write the canonical layer ──
  ctx.log(`Writing ${parsed.entities.length.toLocaleString("en-IN")} entities and the daily facts…`);
  await clear(tenantId, cid);
  for (let i = 0; i < parsed.entities.length; i += 2000)
    await tx([tenantId], (q) => q.q(
      `insert into dim_entity (tenant_id, campaign_id, platform, account_id, campaign, adset, ad, level, entity_key, campaign_type, objective, funnel_stage, audience, audience_type, geo, format, creative_id, theme, parse_method, parse_confidence, first_date, last_date)
       select $1, $2, x.platform, x.account_id, x.campaign, x.adset, x.ad, x.level, x.entity_key, x.campaign_type, x.objective, x.funnel_stage, x.audience, x.audience_type, x.geo, x.format, x.creative_id, x.theme, x.parse_method, x.parse_confidence, x.first_date::date, x.last_date::date
         from jsonb_to_recordset($3::jsonb) as x(platform text, account_id text, campaign text, adset text, ad text, level text, entity_key text, campaign_type text, objective text, funnel_stage text, audience text,
              audience_type text, geo text, format text, creative_id text, theme text, parse_method text, parse_confidence float8, first_date text, last_date text)
       on conflict (campaign_id, entity_key) do nothing`,
      [tenantId, cid, JSON.stringify(parsed.entities.slice(i, i + 2000))]));
  const factRows = (await tx([tenantId], (q) => q.q<{ n: number }>(
    `with ins as (
       insert into fact_daily (tenant_id, campaign_id, date, platform, campaign, adset, ad, in_window, spend, impressions, clicks, link_clicks, conversions, leads, purchases, installs, revenue, video_views, thruplays, engagements)
       select $1, $2, a.date, a.platform, a.campaign, a.adset, a.ad, a.date >= $3::date,
              sum(a.spend * r.rate), sum(a.impressions), sum(a.clicks), sum(a.link_clicks), sum(a.conversions), sum(a.leads), sum(a.purchases), sum(a.installs), sum(a.revenue * r.rate), sum(a.video_views), sum(a.thruplays), sum(a.engagements)
         from ad_rows a join jsonb_to_recordset($6::jsonb) as r(currency text, rate float8) on r.currency = case when a.currency = '' then $7 else upper(a.currency) end
        where a.tenant_id = $1 and a.date between $4::date and $5::date and a.platform = any($8::text[])
        group by a.date, a.platform, a.campaign, a.adset, a.ad
       returning 1)
     select count(*)::int n from ins`,
    [tenantId, cid, win.from, hist.from, win.to, JSON.stringify(usable.map((r) => ({ currency: r.currency, rate: r.rate }))), currency, platforms])))[0]?.n ?? 0;
  let ga4Rows = 0;
  if (parsed.ga4_map.length)
    ga4Rows = (await tx([tenantId], (q) => q.q<{ n: number }>(
      `with ins as (
         insert into fact_ga4_daily (tenant_id, campaign_id, date, platform, campaign, ga4_campaign, match, in_window, sessions, engaged_sessions, users, new_users, views, engagement_seconds, key_events, leads, purchases, revenue)
         select $1, $2, g.date, m.platform, m.campaign, g.campaign, m.match, g.date >= $3::date,
                sum(g.sessions), sum(g.engaged_sessions), sum(g.users), sum(g.new_users), sum(g.views), sum(g.engagement_seconds), sum(g.key_events), sum(g.leads), sum(g.purchases), sum(g.revenue)
           from ga4_rows g join jsonb_to_recordset($6::jsonb) as m(source_medium text, ga4_campaign text, platform text, campaign text, match text) on m.source_medium = g.source_medium and m.ga4_campaign = g.campaign
          where g.tenant_id = $1 and g.date between $4::date and $5::date and ${GA4_PAID.replace(/source_medium/g, "g.source_medium").replace(/channel/g, "g.channel")}
          group by g.date, m.platform, m.campaign, g.campaign, m.match
         returning 1)
       select count(*)::int n from ins`,
      [tenantId, cid, win.from, hist.from, win.to, JSON.stringify(parsed.ga4_map.map(({ source_medium, ga4_campaign, platform, campaign, match }) => ({ source_medium, ga4_campaign, platform, campaign, match })))])))[0]?.n ?? 0;
  // Fresh statistics, or the planner still believes these tables hold a few hundred rows and joins them row by row.
  // (Run as the database owner: the tenant role may not analyse a table, and the failure used to pass silently.)
  await refreshStats(STAT_TABLES.canonical, (m) => ctx.log(m));

  // ── what was built ──
  const totals = await tx([tenantId], (q) => q.one<{ spend: number; impressions: number; clicks: number; leads: number; conversions: number; purchases: number; installs: number; days: number }>(
    `select coalesce(sum(spend),0)::float8 spend, coalesce(sum(impressions),0)::float8 impressions, coalesce(sum(clicks),0)::float8 clicks, coalesce(sum(leads),0)::float8 leads, coalesce(sum(conversions),0)::float8 conversions,
            coalesce(sum(purchases),0)::float8 purchases, coalesce(sum(installs),0)::float8 installs, count(distinct date)::int days
       from fact_daily where campaign_id = $1 and in_window`, [cid]));
  const histDays = (await tx([tenantId], (q) => q.one<{ days: number }>(`select count(distinct date)::int days from fact_daily where campaign_id = $1 and not in_window`, [cid])))?.days ?? 0;
  const t = totals ?? { spend: 0, impressions: 0, clicks: 0, leads: 0, conversions: 0, purchases: 0, installs: 0, days: 0 };
  const pick = ({ leads: "leads", sales: "purchases", app_installs: "installs" } as Record<string, "leads" | "purchases" | "installs">)[c.objective_type];
  const resultName = pick && t[pick] > 0 ? pick : t.conversions > 0 ? "conversions" : "none";
  const results = resultName === "none" ? 0 : t[resultName as "leads" | "purchases" | "installs" | "conversions"];

  const spendOf = (e: Entity) => e.spend;
  const total = camps.reduce((s, e) => s + spendOf(e), 0);
  const classified = camps.filter((e) => e.funnel_stage).reduce((s, e) => s + spendOf(e), 0);
  const classifiedShare = total > 0 ? classified / total : null;
  const best = new Map<string, string>();
  for (const m of parsed.ga4_map) {
    if (m.match === "unmatched" || !m.campaign) continue;
    const k = `${m.platform}|${m.campaign}`.toLowerCase(), cur = best.get(k);
    if (!cur || MATCH_ORDER.indexOf(m.match) < MATCH_ORDER.indexOf(cur)) best.set(k, m.match);
  }
  const byMatch: Record<string, number> = {};
  for (const e of camps) { const m = best.get(e.entity_key) ?? "unmatched"; byMatch[m] = (byMatch[m] ?? 0) + (total > 0 ? spendOf(e) / total : 0); }
  const matchedShare = total > 0 ? 1 - (byMatch.unmatched ?? 0) : null;
  const byPlatform = platforms.map((pl) => ({ platform: pl, campaigns: camps.filter((e) => e.platform === pl).length, spend: camps.filter((e) => e.platform === pl).reduce((s, e) => s + spendOf(e), 0) })).sort((a, b) => b.spend - a.spend);
  const unsure = camps.filter((e) => !e.funnel_stage).sort((a, b) => b.spend - a.spend).map((e) => ({ entity_key: e.entity_key, campaign: e.campaign, why: stillUnsure.get(e.entity_key)?.why ?? "no funnel stage could be read from the name or the platform settings" }));
  const unsureSpend = total - classified;

  const pctCell = (v: number | null) => (v == null ? null : v * 100);
  await ctx.cells([
    { id: "S2.spend.account", label: "Spend in the measurement window", value: t.spend, unit: "currency", source: "fact_daily" },
    { id: "S2.results.account", label: `Results in the measurement window (${resultName})`, value: results, unit: "count", source: "fact_daily" },
    { id: "S2.campaigns", label: "Campaigns with delivery in the window or the six months before", value: camps.length, unit: "count", source: "dim_entity" },
    { id: "S2.adsets", label: "Ad sets", value: parsed.entities.filter((e) => e.level === "adset").length, unit: "count", source: "dim_entity" },
    { id: "S2.ads", label: "Ads", value: parsed.entities.filter((e) => e.level === "ad").length, unit: "count", source: "dim_entity" },
    { id: "S2.classified_share", label: "Share of in-window spend on campaigns with a funnel stage", value: pctCell(classifiedShare), unit: "pct", source: "dim_entity + fact_daily" },
    { id: "S2.unclassified_spend", label: "In-window spend on campaigns with no funnel stage", value: unsureSpend, unit: "currency", source: "dim_entity + fact_daily" },
    { id: "S2.ga4_match_share", label: "Share of in-window spend on campaigns tied to GA4 sessions", value: pctCell(matchedShare), unit: "pct", source: "fact_ga4_daily" },
    { id: "S2.window_days", label: "Days with delivery in the measurement window", value: t.days, unit: "count", source: "fact_daily" },
    { id: "S2.history_days", label: "Days with delivery in the six months before the window", value: histDays, unit: "count", source: "fact_daily" },
    ...byPlatform.map((b) => ({ id: `S2.spend.${b.platform}`, label: `Spend in the measurement window — ${b.platform}`, value: b.spend, unit: "currency" as const, source: "fact_daily" })),
  ]);

  // ── gate ──
  // With "measurement brief dates only" (the default) no history is read on purpose, so its absence is not a fault.
  const briefOnly = !c.is_demo && (await (await import("../../connect/ads")).adsSpan(tenantId).then((s) => s.brief && s.scope === "brief").catch(() => false));
  const checks: GateCheck[] = [
    { check: "At least 90% of in-window spend sits on campaigns with a funnel stage", passed: classifiedShare != null && classifiedShare >= 0.9, value: classifiedShare == null ? null : `${(classifiedShare * 100).toFixed(1)}%`, limit: "90%" },
    { check: "Every account currency could be aligned to the brief currency", passed: noRate.length === 0, value: noRate.length ? noRate.map((r) => r.currency).join(", ") : currency, note: noRate.length ? "rows in these currencies were left out — no reference rate" : converted.length ? "converted at a stated reference rate" : "one currency" },
    { check: "GA4 paid sessions tied to platform campaigns", passed: matchedShare != null && matchedShare >= 0.7, value: matchedShare == null ? "no GA4 paid rows" : `${(matchedShare * 100).toFixed(1)}% of spend`, limit: "70%" },
    ...(briefOnly ? [] : [{ check: "Six months of history before the window (the brand's own benchmark)", passed: histDays >= 60, value: `${histDays} days`, limit: "60 days" }]),
  ];
  const hardFail = classifiedShare == null || classifiedShare < 0.9;
  const gate: Gate = {
    name: gateName, hard: hardFail, passed: !hardFail && checks.every((x) => x.passed),
    reason: hardFail
      ? total <= 0
        ? `No spend was found inside the measurement window (${win.from} to ${win.to}) on ${platforms.join(", ")}. Check the window in the brief and that the ad accounts were pulled for it, then run again.`
        : `Only ${((classifiedShare ?? 0) * 100).toFixed(1)}% of the spend in the window sits on campaigns whose funnel stage could be read (90% is needed). ${unsure.length} campaign(s) could not be placed — the largest is "${unsure[0]?.campaign}". Add the account's naming convention to the brief (naming hint), or rename the campaigns, then resume; or override to carry them as unclassified.`
      : checks.filter((x) => !x.passed).map((x) => `${x.check}: ${x.value ?? "no"}`).join("; "),
    checks,
  };

  const attr = obj(ctx.prior.ingest?.output?.attribution_sources);
  const attribution = {
    note: "Conversions are kept exactly as each source attributes them — nothing is re-attributed here. Platform figures follow each ad account's own attribution setting; GA4 key events follow the property's attribution model; CRM leads are counted on the lead date with the utm_campaign on the lead. The three are shown side by side in S6 and are not added together.",
    windows: { platform: asStr(attr.platform) || "as set in each ad account (Meta's default is 7-day click and 1-day view; Google Ads uses the conversion action's own window)", ga4: asStr(attr.ga4) || "the GA4 property's attribution model", crm: asStr(attr.crm) || "lead date and the lead's utm_campaign" },
  };
  const timezone = "Dates are kept as each source reports them: ad rows in the ad account's time zone, GA4 rows in the property's time zone. No shift is applied, so a day's clicks and sessions can fall on different dates near midnight when the two zones differ — rates that compare the two are read over weeks, not single days.";
  const gaps: string[] = [];
  if (noRate.length) gaps.push(`Rows billed in ${noRate.map((r) => r.currency).join(", ")} were left out of the daily facts: the app holds no reference rate to convert them to ${currency}.`);
  if (!parsed.ga4_map.length) gaps.push("GA4 holds no paid sessions for this period, so no campaign could be tied to on-site behaviour.");
  if (unsure.length) gaps.push(`${unsure.length} campaign(s) carry no funnel stage (${displayOf({ value: unsureSpend, unit: "currency" }, currency)} of spend in the window).`);
  if (left.length) gaps.push(`Platforms with rows that are outside the brief's scope and were not built: ${left.join(", ")}.`);
  if (briefOnly) gaps.push("Only the measurement brief's dates are read, by choice, so there is no own-history benchmark: cost changes are read within the window (first half against second half).");
  else if (histDays < 60) gaps.push(`Only ${histDays} day(s) of delivery exist in the six months before the window, so the brand's own benchmark is thin.`);
  if (parsed.unsure.length > MAX_MODEL_NAMES) gaps.push(`${parsed.unsure.length - MAX_MODEL_NAMES} unsure campaign name(s) were not sent to a model (the cap is ${MAX_MODEL_NAMES}).`);

  const actions: Action[] = [];
  const evidence: Evidence[] = [
    { id: "E-001", kind: "ads", ref: "ad_rows → dim_entity, fact_daily", note: `${parsed.entities.length} entities and ${factRows} daily fact rows for ${hist.from} to ${win.to}` },
    { id: "E-002", kind: "ga4", ref: "ga4_rows → fact_ga4_daily", note: `${ga4Rows} rows; ${parsed.ga4_map.filter((m) => m.match !== "unmatched").length} of ${parsed.ga4_map.length} GA4 campaign strings tied to a platform campaign` },
  ];
  if (unsure.length)
    actions.push({ id: "N-001", title: "Name the unclassified campaigns to the account's convention", detail: `{{S2.unclassified_spend}} of spend in the window sits on ${unsure.length} campaign(s) whose funnel stage cannot be read from the name or the platform's objective.`,
      how_to: `Rename each campaign to the convention (${c.naming_hint || "funnel stage, objective, theme, audience, geography"}), or add the convention to the brief's naming hint and run this stage again.`, kind: "structure", when: "now", effort: "minutes",
      impact: { metric: "spend classified", value: unsureSpend, unit: currency, basis: "observed", cell_id: "S2.unclassified_spend" }, priority: 2, evidence_ids: ["E-001"] });
  const untied = camps.filter((e) => e.spend > 0 && !best.has(e.entity_key));
  if (parsed.ga4_map.length && untied.length)
    actions.push({ id: "N-002", title: "Tag the campaigns GA4 cannot see", detail: `${untied.length} campaign(s) with spend in the window have no GA4 sessions tied to them: ${untied.slice(0, 5).map((e) => e.campaign).join("; ")}.`,
      how_to: "Set utm_campaign on every ad's URL to the campaign's exact name (or switch on auto-tagging and link the ad account to GA4). Until then their traffic quality and funnel cannot be read.", kind: "tracking", when: "now", effort: "hours", impact: null, priority: 2, evidence_ids: ["E-002"] });

  const output = {
    entities: { campaigns: camps.length, adsets: parsed.entities.filter((e) => e.level === "adset").length, ads: parsed.entities.filter((e) => e.level === "ad").length },
    platforms: byPlatform,
    parse: { by_method: byMethod, classified_spend_share: classifiedShare, unsure, convention: parsed.convention, model_cap: MAX_MODEL_NAMES },
    currency: { audit: currency, converted, unconverted: noRate.map((r) => ({ currency: r.currency, spend_native: r.spend_native })), assumed_blank: "rows with no currency are taken to be in the brief currency" },
    timezone, attribution,
    ga4_match: { matched_spend_share: matchedShare, by_match: byMatch, strings: parsed.ga4_map.length, unmatched_strings: parsed.ga4_map.filter((m) => m.match === "unmatched").sort((a, b) => b.sessions - a.sessions).slice(0, 12).map((m) => ({ platform: m.platform, ga4_campaign: m.ga4_campaign, sessions: m.sessions })) },
    window: win, history: { ...hist, days_with_data: histDays },
    totals: { spend: t.spend, impressions: t.impressions, clicks: t.clicks, results, result_name: resultName },
    campaigns: camps.sort((a, b) => b.spend - a.spend).slice(0, 200).map((e) => ({ entity_key: e.entity_key, platform: e.platform, campaign: e.campaign, funnel_stage: e.funnel_stage, objective: e.objective, audience_type: e.audience_type, geo: e.geo, theme: e.theme, campaign_type: e.campaign_type,
      parse_method: e.parse_method, parse_confidence: e.parse_confidence, spend: e.spend, ga4_match: best.get(e.entity_key) ?? "unmatched" })),
    rows: { dim_entity: parsed.entities.length, fact_daily: factRows, fact_ga4_daily: ga4Rows },
    actions, evidence,
    coverage: { sources: ["ad_rows", ...(parsed.ga4_map.length ? ["ga4_rows"] : [])], gaps },
  };

  const d = (v: number | null, unit: "currency" | "pct" | "count") => displayOf({ value: v, unit }, currency);
  const markdown = [
    `## What was built`,
    `The canonical layer now holds {{S2.campaigns}} campaigns, {{S2.adsets}} ad sets and {{S2.ads}} ads across ${platforms.join(" and ")}, with daily facts for the measurement window (${win.from} to ${win.to}, {{S2.window_days}} days with delivery) and for the six months before it (${hist.from} to ${hist.to}, {{S2.history_days}} days with delivery) — the brand's own benchmark. Spend in the window is {{S2.spend.account}}, with {{S2.results.account}} ${resultName === "none" ? "results (the platforms report none)" : resultName}.`,
    mdTable(["Platform", "Campaigns", "Spend in the window"], byPlatform.map((b) => [b.platform, b.campaigns, d(b.spend, "currency")])),
    `## How the campaign names were read`,
    parsed.convention ? `The brief's naming convention has ${parsed.convention.slots.length} parts separated by "${parsed.convention.delim}". A name with the same shape is read part by part; every other name goes through the word rules (funnel words, objective words, campaign types, audiences, places), then the platform's own objective and campaign type${mode === "llm" ? ", and the few still unsure were put to a model" : ""}.` : `The brief gives no naming convention, so every name went through the word rules (funnel words, objective words, campaign types, audiences, places) and then the platform's own objective and campaign type${mode === "llm" ? "; the few still unsure were put to a model" : ""}.`,
    mdTable(["Read by", "Campaigns"], [["Naming convention", byMethod.convention], ["Word rules", byMethod.rules], ["Platform settings", byMethod.settings], ["Model", byMethod.model], ["Not classified", unsure.length]]),
    `{{S2.classified_share}} of the spend in the window sits on campaigns with a funnel stage (the gate needs 90%).${unsure.length ? ` Not classified: ${unsure.slice(0, 6).map((u) => `"${u.campaign}"`).join(", ")}.` : ""}`,
    mdTable(["Campaign", "Platform", "Funnel stage", "Audience", "Geography", "Read by", "Spend"], camps.slice(0, 25).map((e) => [e.campaign, e.platform, e.funnel_stage || "not classified", e.audience_type || "—", e.geo || "—", e.parse_method, d(e.spend, "currency")])),
    `## Currency, time zone and attribution`,
    converted.length ? `The brief is in ${currency}. ${converted.map((x) => `Rows billed in ${x.from} were converted at ${x.rate.toFixed(4)} ${currency} per ${x.from} — an ${x.basis}.`).join(" ")}` : `Every account bills in ${currency}, the brief's currency; nothing was converted.`,
    noRate.length ? `Rows billed in ${noRate.map((r) => r.currency).join(", ")} were left out: there is no reference rate for them, and currencies are never mixed.` : "",
    timezone,
    attribution.note,
    bullets([`Platform conversions: ${attribution.windows.platform}`, `GA4: ${attribution.windows.ga4}`, `CRM: ${attribution.windows.crm}`]),
    `## GA4 tied to the campaigns`,
    parsed.ga4_map.length ? `GA4's paid traffic was tied to the platform campaigns once, here, so every later stage reads the same join. A GA4 campaign string is matched exactly first, then with punctuation and case removed, then by campaign id, then by close spelling; what cannot be tied stays under its platform with no campaign. {{S2.ga4_match_share}} of the spend in the window sits on campaigns that GA4 can see.` : `GA4 holds no paid sessions for this period, so no campaign is tied to on-site behaviour. The traffic-quality and funnel indices will say "data needed".`,
    mdTable(["Tied by", "Share of spend"], [...MATCH_ORDER, "unmatched"].filter((m) => byMatch[m] != null).map((m) => [m, d((byMatch[m] ?? 0) * 100, "pct")])),
    untied.length && parsed.ga4_map.length ? `Campaigns with spend and no GA4 sessions: ${untied.slice(0, 8).map((e) => `"${e.campaign}"`).join(", ")}.` : "",
    gaps.length ? `## What could not be done\n${bullets(gaps)}` : "",
  ].filter(Boolean).join("\n\n");

  return { output, markdown, mode, gate };
}

async function clear(tenantId: string, cid: string) {
  await tx([tenantId], async (q) => {
    await q.q(`delete from fact_daily where campaign_id = $1`, [cid]);
    await q.q(`delete from fact_ga4_daily where campaign_id = $1`, [cid]);
    await q.q(`delete from dim_entity where campaign_id = $1`, [cid]);
  });
}
