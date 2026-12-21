import "server-only";
import { tx } from "../../db";
import { displayOf, type Cell } from "../../cells";
import { CATALOG, catalogItem, PAID_SOURCES } from "../../connect/catalog";
import { normAccount } from "../../connect/windsor";
import { AGENT_META, type AgentCtx, type AgentResult, type Evidence, type Gate, type GateCheck } from "../types";
import { bullets, mdTable } from "../shared";

/**
 * S1 · First-party ingest. No model call — this stage reads what the pullers stored (or, for the demo brand, what the
 * demo seeder generated from bmm.demoworld) and decides whether the brief may stand on it:
 *
 *   HARD  at least one paid platform has spend rows inside the measurement window;
 *   HARD  for every account-month where the platform's own total is known, |detail − total| ≤ 1%;
 *   soft  GA4 paid sessions are set beside platform clicks, per platform (a low ratio is a tagging or click-quality flag);
 *   soft  every source that is missing is listed with what the brief loses without it.
 *
 * Every figure is a SQL aggregate over the stored rows, registered in the numbers register. Nothing is filled in:
 * a source with no rows is "missing" or "empty", and a ratio with no clicks under it is absent, never 0.
 */

const RECON_LIMIT_PCT = 1;
// Every paid platform in the catalog. Meta and Google Ads are always listed; the others when connected, holding rows, or named in the brief.
const PAID_PLATFORMS: string[] = PAID_SOURCES.map((p) => p.platform);
const REQUIRED_PAID = new Set(PAID_SOURCES.filter((p) => p.required).map((p) => p.platform));
const PLATFORM_LABEL: Record<string, string> = Object.fromEntries(PAID_SOURCES.map((p) => [p.platform, p.label]));
const PLATFORM_KEY: Record<string, string> = Object.fromEntries(PAID_SOURCES.map((p) => [p.platform, p.key]));
/** How a GA4 source / medium is tied to an ad platform for the clicks-vs-sessions comparison (the exact campaign join is S2's). */
const GA4_PAID = `(source_medium ~* '(cpc|ppc|paid|paidsocial|paid_social|display|cpm|video)' or channel in ('Paid Search','Paid Social','Display','Paid Video','Cross-network','Paid Shopping'))`;
const GA4_PLATFORM = `case when source_medium ~* '(facebook|instagram|meta|^fb|^ig)' then 'meta' when source_medium ~* 'linkedin' then 'linkedin' when source_medium ~* 'tiktok' then 'tiktok' when source_medium ~* '(bing|microsoft)' then 'bing' when source_medium ~* 'snapchat' then 'snapchat' when source_medium ~* 'pinterest' then 'pinterest' when source_medium ~* '(twitter|^x\\.com|^x /|^t\\.co)' then 'x' when source_medium ~* 'reddit' then 'reddit' when source_medium ~* 'amazon' then 'amazon_ads' when source_medium ~* '(google|youtube|adwords|gads|dv360)' or channel in ('Paid Search','Cross-network','Paid Shopping') then 'google_ads' else 'other' end`;

export type IngestSource = { key: string; label: string; platform: string; status: "ready" | "missing" | "empty" | "error"; route: string; accounts: string[]; rows: number; from: string | null; to: string | null; note: string };
export type Recon = { platform: string; account_id: string; month: string; detail_spend: number; platform_total: number; diff_pct: number | null; passed: boolean };
type Span = { rows: number; from: string | null; to: string | null };
const iso = (d: Date) => d.toISOString().slice(0, 10);
const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
const fmtInt = (n: number) => Math.round(n).toLocaleString("en-IN");

export async function run(ctx: AgentCtx): Promise<AgentResult> {
  const c = ctx.campaign;
  const cur = ctx.currency;
  const today = iso(new Date());
  const from = c.start_date, to = c.end_date;
  const gateName = AGENT_META.ingest.gate;
  if (!from || !to) {
    const reason = "The measurement window is not set, so there is no period to read the accounts for. Set the start and end dates on the measurement brief, then run again.";
    return { output: { sources: [], window: { from, to }, history_from: null, currency: cur, reconciliation: [], ga4_vs_clicks: [], ga4_depth: "none", crm: { rows: 0, source: "none" }, missing_sources: [], modelled_needed: [], attribution_sources: { platform: false, ga4: false, crm: false }, actions: [], evidence: [], coverage: { sources: [], gaps: [reason] } },
      markdown: `## First-party ingest\n\n${reason}\n`, mode: "rules", gate: { name: gateName, passed: false, hard: true, reason, checks: [{ check: "The measurement window is set", passed: false }] } };
  }
  const s0 = new Date(`${from}T00:00:00Z`);
  let historyFrom = iso(new Date(Date.UTC(s0.getUTCFullYear(), s0.getUTCMonth() - 6, 1)));

  // The demo brand has no accounts to pull: its rows come from the demo seeder. If they are not there yet, generate them now.
  if (c.is_demo) {
    const have = await tx([ctx.tenantId], (q) => q.one<{ n: number }>(`select count(*)::int n from ad_rows where tenant_id = $1 and source = 'demo' and date between $2 and $3`, [ctx.tenantId, from, to]));
    if (!have?.n) {
      ctx.log("Demo brand: generating its first-party data from the demo world (no real account is read)…");
      try {
        const { seedDemo } = await import("../../connect/demo");
        const r = await seedDemo(ctx.tenantId, c.id);
        ctx.log(`Demo brand: ${fmtInt(Object.values(r.counts).reduce((a, b) => a + b, 0))} synthetic rows loaded for ${r.from} to ${r.to}`);
      } catch (e) {
        ctx.log(`Demo data could not be generated: ${(e as Error).message}`);
      }
    } else ctx.log("Demo brand: reading the synthetic first-party data generated from the demo world — no real account is connected.");
  }
  // A lead sheet uploaded with the brief is read into crm_leads here (columns matched by name). Never fatal.
  let leadLoad: Awaited<ReturnType<typeof import("../../connect/leads").loadLeadSheet>> | null = null;
  try {
    leadLoad = await (await import("../../connect/leads")).loadLeadSheet(ctx.tenantId, c.id);
    if (leadLoad.source === "upload") ctx.log(`Lead sheet "${leadLoad.filename}": ${fmtInt(leadLoad.rows)} leads loaded${leadLoad.unmapped.length ? ` · columns not used: ${leadLoad.unmapped.slice(0, 6).join(", ")}` : ""}`);
    for (const n of leadLoad.notes.slice(0, 4)) if (leadLoad.source !== "demo") ctx.log(`Lead sheet: ${n}`);
  } catch (e) {
    ctx.log(`The lead sheet could not be read (${(e as Error).message}) — the brief runs without lead quality.`);
  }

  // ── one read of everything this stage reports ──
  const T = ctx.tenantId;
  // The platform totals are pulled for exact days (see connect/ads.ts pullTotals); the detail rows are summed over the
  // same days, so a month the brief only partly covers is never compared with a whole month.
  const connList = c.is_demo ? [] : await (await import("../../connect/store")).listConnections(T).catch(() => []);
  // THE AUDIT READS THE BRIEF'S DATES AND NOTHING ELSE. Whatever is stored outside them (earlier pulls read 16 months)
  // is removed here, before anything is counted, so no later stage can read it; with the "six months before" choice
  // the kept period starts six months earlier. Each source is then checked: was it last read for exactly these dates?
  const briefSpan = c.is_demo ? null : await (await import("../../connect/ads")).adsSpan(T).catch(() => null);
  const briefOnly = !!briefSpan?.brief && briefSpan.scope === "brief";
  if (briefOnly) historyFrom = from;
  let notExact: string[] = [];
  if (briefSpan?.brief) {
    try {
      const t = await (await import("../../connect/trim")).trimToBrief(T, (l) => ctx.log(l));
      ctx.log(t.total ? t.message : `Stored data lies inside the measurement brief's dates (${briefSpan.start} → ${briefSpan.end}) — nothing outside them to remove.`);
    } catch (e) {
      ctx.log(`Rows outside the measurement brief's dates could not be removed (${(e as Error).message?.slice(0, 140)}).`);
    }
    notExact = connList.filter((x) => x.status === "ready" && catalogItem(x.key) && catalogItem(x.key)!.feeds !== "none")
      .filter((x) => { const b = (x.config as { brief_span?: { from: string; to: string; ok: boolean } } | null)?.brief_span; return !(b?.ok && b.from === briefSpan.start && b.to === briefSpan.end); })
      .map((x) => catalogItem(x.key)!.label);
    if (notExact.length) ctx.log(`Not yet read for exactly ${briefSpan.start} → ${briefSpan.end}: ${notExact.join(", ")} — press Pull data on Connect accounts.`);
  }
  const totalSpans = connList
    .map((x) => (x.config as { totals_span?: { from?: string; to?: string } } | null)?.totals_span).filter((x): x is { from: string; to: string } => !!x?.from && !!x?.to);
  const reconFrom = totalSpans.length ? totalSpans.map((x) => x.from).sort().pop()! : historyFrom;
  const reconTo = totalSpans.length ? [to, ...totalSpans.map((x) => x.to)].sort()[0] : to;
  const d = await tx([T], async (q) => {
    const span = async (table: string, col = "date", where = "", colTo = col): Promise<Span> =>
      (await q.one<Span>(`select count(*)::int rows, to_char(min(${col}),'YYYY-MM-DD') "from", to_char(max(${colTo}),'YYYY-MM-DD') "to" from ${table} where tenant_id = $1 and ${col} <= $3::date and ${colTo} >= $2::date ${where}`, [T, historyFrom, to])) ?? { rows: 0, from: null, to: null };
    return {
      conns: await q.q<{ key: string; route: string; status: string; accounts: { id: string; name: string }[]; message: string | null }>(`select key, route, status, accounts, check_result->>'message' message from connections where tenant_id = $1`, [T]),
      ads: await q.q<{ platform: string; rows: number; from: string | null; to: string | null; spend_window: number; spend_history: number; rows_window: number; clicks: number; link_clicks: number; conversions: number; campaigns: number; accounts: string[]; currencies: string[] }>(
        `select platform, count(*)::int rows, to_char(min(date),'YYYY-MM-DD') "from", to_char(max(date),'YYYY-MM-DD') "to",
                coalesce(sum(spend) filter (where date between $3 and $4),0)::float8 spend_window, coalesce(sum(spend) filter (where date < $3),0)::float8 spend_history,
                (count(*) filter (where date between $3 and $4 and spend > 0))::int rows_window,
                coalesce(sum(clicks) filter (where date between $3 and $4),0)::float8 clicks, coalesce(sum(link_clicks) filter (where date between $3 and $4),0)::float8 link_clicks,
                coalesce(sum(conversions) filter (where date between $3 and $4),0)::float8 conversions,
                (count(distinct campaign) filter (where date between $3 and $4))::int campaigns,
                array_agg(distinct account_id) accounts, array_remove(array_agg(distinct nullif(currency,'')), null) currencies
           from ad_rows where tenant_id = $1 and date between $2 and $4 group by platform`, [T, historyFrom, from, to]),
      detail: await q.q<{ platform: string; account_id: string; month: string; spend: number }>(
        `select platform, account_id, to_char(date_trunc('month', date),'YYYY-MM-DD') "month", sum(spend)::float8 spend from ad_rows where tenant_id = $1 and date between $2 and $3 group by 1,2,3`, [T, reconFrom, reconTo]),
      totals: await q.q<{ platform: string; account_id: string; month: string; spend: number; currency: string }>(
        `select platform, account_id, to_char(month,'YYYY-MM-DD') "month", sum(spend)::float8 spend, max(currency) currency from ad_account_totals where tenant_id = $1 and month between date_trunc('month', $2::date) and $3::date group by 1,2,3`, [T, reconFrom, reconTo]),
      ga4: await span("ga4_rows"),
      ga4Paid: await q.q<{ platform: string; sessions: number; key_events: number }>(
        `select ${GA4_PLATFORM} platform, sum(sessions)::float8 sessions, sum(key_events)::float8 key_events from ga4_rows where tenant_id = $1 and date between $2 and $3 and ${GA4_PAID} group by 1`, [T, from, to]),
      ga4Window: await q.one<{ sessions: number; key_events: number }>(`select coalesce(sum(sessions),0)::float8 sessions, coalesce(sum(key_events),0)::float8 key_events from ga4_rows where tenant_id = $1 and date between $2 and $3`, [T, from, to]),
      ga4Users: await q.one<{ n: number }>(`select count(*)::int n from ga4_users where tenant_id = $1`, [T]),
      paths: await q.one<{ n: number; source: string | null }>(`select count(*)::int n, max(source) source from ga4_paths where tenant_id = $1`, [T]),
      gsc: await span("gsc_rows"),
      social: await span("social_rows"), posts: await span("social_posts"),
      terms: await span("ad_search_terms", "month"), keywords: await span("ad_keywords", "month"), share: await span("ad_impression_share"), reach: await span("ad_reach", "period_start", "", "period_end"),
      crm: await q.one<{ rows: number; from: string | null; to: string | null; source: string | null; in_window: number; qualified_known: number; with_campaign: number }>(
        `select count(*)::int rows, to_char(min(lead_date),'YYYY-MM-DD') "from", to_char(max(lead_date),'YYYY-MM-DD') "to", max(source) source,
                (count(*) filter (where lead_date between $3 and $4))::int in_window, count(qualified)::int qualified_known, (count(*) filter (where utm_campaign <> ''))::int with_campaign
           from crm_leads where tenant_id = $1 and (campaign_id = $2 or campaign_id is null)`, [T, c.id, from, to]),
    };
  });
  const conn = new Map(d.conns.map((x) => [x.key, x]));
  const adsBy = new Map(d.ads.map((a) => [a.platform, a]));

  // ── sources ──
  const sources: IngestSource[] = [];
  const add = (key: string, label: string, platform: string, sp: Span, ready: boolean, note: string, connKey = key) => {
    const cn = conn.get(connKey);
    const status: IngestSource["status"] = ready ? "ready" : cn?.status === "error" ? "error" : cn ? "empty" : "missing";
    sources.push({ key, label, platform, status, route: cn?.route ?? (c.is_demo && ready ? "demo" : ""), accounts: (cn?.accounts ?? []).map((a) => a.name || a.id), rows: sp.rows, from: sp.from, to: sp.to,
      note: note || (status === "error" ? (cn?.message ?? "The connection's last check failed.") : status === "empty" ? "Connected, but no rows are stored for the measurement window or the six months before it — pull data on Connect accounts." : status === "missing" ? "Not connected." : "") });
  };
  const scope = new Set(c.platforms ?? []);
  for (const p of PAID_PLATFORMS) {
    const a = adsBy.get(p);
    const key = PLATFORM_KEY[p];
    // LinkedIn is listed only when it is connected, has rows, or the brief names it.
    if (!REQUIRED_PAID.has(p) && !a && !conn.get(key) && !scope.has(p)) continue;
    const inWin = (a?.spend_window ?? 0) > 0;
    add(key, PLATFORM_LABEL[p], p, { rows: a?.rows ?? 0, from: a?.from ?? null, to: a?.to ?? null }, inWin,
      a && !inWin ? `Rows exist (${a.from} to ${a.to}) but none carry spend inside the measurement window ${from} to ${to}.` : a ? `${a.campaigns} campaign(s) with spend in the window${a.spend_history > 0 ? "; history before the window is stored for the brand's own benchmark" : "; no history before the window — the own-history benchmark will be empty"}.` : "");
  }
  const ga4Ready = d.ga4.rows > 0 && (d.ga4Window?.sessions ?? 0) > 0;
  add("ga4", "Google Analytics 4", "ga4", d.ga4, ga4Ready, d.ga4.rows > 0 && !ga4Ready ? "Rows exist, but none with sessions inside the measurement window." : "");
  add("gsc", "Google Search Console", "search", d.gsc, d.gsc.rows > 0, "");
  add("organic_social", "Organic social", "organic_social", { rows: d.social.rows + d.posts.rows, from: d.social.from ?? d.posts.from, to: d.social.to ?? d.posts.to }, d.social.rows + d.posts.rows > 0, d.social.rows ? `${fmtInt(d.social.rows)} account-days and ${fmtInt(d.posts.rows)} posts.` : "");
  const crmRows = d.crm?.rows ?? 0;
  add("lead_sheet", "Lead sheet / CRM", "crm", { rows: crmRows, from: d.crm?.from ?? null, to: d.crm?.to ?? null }, crmRows > 0,
    crmRows ? `${fmtInt(d.crm!.in_window)} leads dated inside the window; ${fmtInt(d.crm!.qualified_known)} carry a qualified / not-qualified outcome; ${fmtInt(d.crm!.with_campaign)} carry a campaign.` : (leadLoad?.notes[0] ?? ""));
  const depth: "aggregate" | "user_level" | "none" = (d.ga4Users?.n ?? 0) > 0 ? "user_level" : d.ga4.rows > 0 ? "aggregate" : "none";
  add("bigquery", "GA4 BigQuery export (user level)", "ga4", { rows: d.ga4Users?.n ?? 0, from: null, to: null }, depth === "user_level", depth === "user_level" ? "User-level rows are available." : `Not available — the audience stage runs at aggregate depth${(d.paths?.n ?? 0) > 0 ? ` and page paths are ${d.paths?.source === "bigquery" ? "from the export" : "reconstructed from aggregates"}` : ""}.`);
  // Detail tables of Google Ads and Meta: each feeds named indices, so each is reported on its own.
  const g = adsBy.get("google_ads"), m = adsBy.get("meta");
  const detail: { key: string; label: string; sp: Span; need: boolean; impact: string }[] = [
    { key: "google_ads.search_terms", label: "Google Ads search terms", sp: d.terms, need: !!g, impact: "Search Waste % cannot be measured: there are no search terms to judge for relevance." },
    { key: "google_ads.keywords", label: "Google Ads keywords and Quality Score", sp: d.keywords, need: !!g, impact: "The Quality Score Mix cannot be measured." },
    { key: "google_ads.impression_share", label: "Google Ads search impression share", sp: d.share, need: !!g, impact: "Impression Share Loss (budget against rank) cannot be measured." },
    { key: "meta_ads.reach", label: "Meta reach and frequency by period", sp: d.reach, need: !!m, impact: "The Frequency Saturation Point cannot be measured: reach is not additive over days and no per-period reach was stored." },
  ];
  for (const x of detail) if (x.need) sources.push({ key: x.key, label: x.label, platform: x.key.split(".")[0] === "meta_ads" ? "meta" : "google_ads", status: x.sp.rows > 0 ? "ready" : "empty", route: conn.get(x.key.split(".")[0])?.route ?? (c.is_demo ? "demo" : ""), accounts: [], rows: x.sp.rows, from: x.sp.from, to: x.sp.to, note: x.sp.rows > 0 ? "" : "No rows stored — the source did not return this detail, or it has not been pulled yet." });

  // ── reconciliation: detail rows against the platform's own monthly totals ──
  const detailBy = new Map(d.detail.map((x) => [`${x.platform}|${normAccount(x.account_id)}|${x.month}`, x.spend]));
  const reconciliation: Recon[] = d.totals.map((t) => {
    const det = detailBy.get(`${t.platform}|${normAccount(t.account_id)}|${t.month}`) ?? 0;
    const diff = t.spend > 0 ? (Math.abs(det - t.spend) / t.spend) * 100 : det > 0 ? 100 : 0;
    return { platform: t.platform, account_id: t.account_id, month: t.month.slice(0, 7), detail_spend: det, platform_total: t.spend, diff_pct: Math.round(diff * 1000) / 1000, passed: diff <= RECON_LIMIT_PCT + 1e-9 };
  }).sort((a, b) => a.platform.localeCompare(b.platform) || a.account_id.localeCompare(b.account_id) || a.month.localeCompare(b.month));
  const reconFailed = reconciliation.filter((r) => !r.passed);
  const worst = reconciliation.reduce<Recon | null>((w, r) => (!w || (r.diff_pct ?? 0) > (w.diff_pct ?? 0) ? r : w), null);
  const platformsWithTotals = new Set(reconciliation.map((r) => r.platform));
  const noTotals = d.ads.filter((a) => a.spend_window > 0 && !platformsWithTotals.has(a.platform)).map((a) => PLATFORM_LABEL[a.platform] ?? a.platform);

  // ── GA4 paid sessions beside platform clicks (in the window) ──
  const sessionsBy = new Map(d.ga4Paid.map((x) => [x.platform, x]));
  const ga4VsClicks = d.ads.filter((a) => a.spend_window > 0).map((a) => {
    // Meta's "clicks (all)" includes likes and expands: link clicks are what should arrive on the site.
    const clicks = a.platform === "meta" ? a.link_clicks : a.clicks;
    const sessions = ga4Ready ? (sessionsBy.get(a.platform)?.sessions ?? 0) : null;
    return { platform: a.platform, clicks, ga4_sessions: sessions, ratio: sessions != null && clicks > 0 ? Math.round((sessions / clicks) * 1000) / 1000 : null };
  });
  const ratioFlags = ga4VsClicks.filter((x) => x.ratio != null && (x.ratio < 0.5 || x.ratio > 1.3));

  // ── what is missing, and what it costs the brief ──
  const missing: { key: string; label: string; impact: string }[] = [];
  for (const s of sources) {
    if (s.status === "ready") continue;
    const item = catalogItem(s.key);
    if (item) {
      if (item.need === "optional" && s.status === "missing") continue;
      missing.push({ key: s.key, label: s.label, impact: s.status === "error" ? `${item.impact} (The connection's last check failed: ${s.note})` : item.impact });
    } else {
      const x = detail.find((y) => y.key === s.key);
      if (x) missing.push({ key: s.key, label: s.label, impact: x.impact });
    }
  }
  for (const p of noTotals) missing.push({ key: `${slug(p)}.totals`, label: `${p} account totals`, impact: `The reconciliation check has nothing to compare ${p}'s detail rows with, so a part of the period missing from the pull would go unnoticed.` });
  // A platform the brief names (or a required one) with no first-party rows in the window: its figures can only be modelled from public data — if the brief allows it.
  const wanted = PAID_PLATFORMS.filter((p) => (scope.size ? scope.has(p) : REQUIRED_PAID.has(p)));
  const modelledNeeded = wanted.filter((p) => !((adsBy.get(p)?.spend_window ?? 0) > 0)).map((p) => PLATFORM_KEY[p]);
  const totalConv = d.ads.reduce((t, a) => t + a.conversions, 0);
  const attribution = { platform: totalConv > 0, ga4: (d.ga4Window?.key_events ?? 0) > 0, crm: (d.crm?.in_window ?? 0) > 0 };

  // ── currencies ──
  const accountCurrencies = d.ads.flatMap((a) => a.currencies.map((x) => ({ platform: a.platform, currency: x })));
  const foreign = [...new Set(accountCurrencies.map((x) => x.currency).filter((x) => x && x !== cur))];

  // ── the numbers register ──
  const paid = d.ads.filter((a) => a.spend_window > 0);
  const spendWindow = paid.reduce((t, a) => t + a.spend_window, 0);
  const singleCurrency = !foreign.length;
  const src = c.is_demo ? "demo data (bmm.demoworld)" : "stored first-party rows";
  const cells: Cell[] = [
    { id: "S1.window.days", label: "Days in the measurement window", value: Math.round((+new Date(`${to}T00:00:00Z`) - +s0) / 864e5) + 1, unit: "count", source: "measurement brief", as_of: today },
    { id: "S1.sources.ready", label: "Sources with data", value: sources.filter((s) => s.status === "ready").length, unit: "count", source: src, as_of: today },
    { id: "S1.sources.missing", label: "Sources missing or empty", value: missing.length, unit: "count", source: src, as_of: today },
    { id: "S1.recon.checked", label: "Account-months reconciled", value: reconciliation.length, unit: "count", source: "ad_account_totals vs ad_rows", as_of: today },
    { id: "S1.recon.failed", label: "Account-months outside 1%", value: reconFailed.length, unit: "count", source: "ad_account_totals vs ad_rows", as_of: today },
    { id: "S1.recon.max_diff", label: "Largest difference between detail rows and the platform total", value: worst?.diff_pct ?? null, text: worst ? null : "not available", unit: "pct", source: "ad_account_totals vs ad_rows", as_of: today },
    { id: "S1.leads.crm", label: "Leads in the lead sheet inside the window", value: d.crm?.in_window ?? 0, unit: "count", source: "crm_leads", as_of: today },
    { id: "S1.ga4.sessions", label: "GA4 sessions in the window", value: d.ga4Window?.sessions ?? 0, unit: "count", source: "ga4_rows", as_of: today },
  ];
  // A total across platforms is only a number when they share one currency (S2 aligns currencies; S1 reports each account's own).
  if (singleCurrency) cells.push({ id: "S1.spend.window", label: "Ad spend in the measurement window, all platforms", value: spendWindow, unit: "currency", source: "ad_rows", as_of: today });
  for (const a of d.ads) {
    const own = a.currencies.length === 1 ? a.currencies[0] : cur;
    cells.push({ id: `S1.spend.${a.platform}`, label: `${PLATFORM_LABEL[a.platform] ?? a.platform} spend in the measurement window`, value: a.spend_window, unit: "currency", display: displayOf({ value: a.spend_window, unit: "currency" }, own), source: "ad_rows", as_of: today });
    cells.push({ id: `S1.campaigns.${a.platform}`, label: `${PLATFORM_LABEL[a.platform] ?? a.platform} campaigns with spend in the window`, value: a.campaigns, unit: "count", source: "ad_rows", as_of: today });
  }
  for (const x of ga4VsClicks) {
    cells.push({ id: `S1.clicks.${x.platform}`, label: `${PLATFORM_LABEL[x.platform] ?? x.platform} ${x.platform === "meta" ? "link clicks" : "clicks"} in the window`, value: x.clicks, unit: "count", source: "ad_rows", as_of: today });
    if (x.ga4_sessions != null) cells.push({ id: `S1.sessions.${x.platform}`, label: `GA4 paid sessions attributed to ${PLATFORM_LABEL[x.platform] ?? x.platform}`, value: x.ga4_sessions, unit: "count", source: "ga4_rows", as_of: today });
    if (x.ratio != null) cells.push({ id: `S1.ga4_ratio.${x.platform}`, label: `GA4 paid sessions per ${PLATFORM_LABEL[x.platform] ?? x.platform} click`, value: x.ratio * 100, unit: "pct", source: "ga4_rows ÷ ad_rows", as_of: today });
  }
  try {
    await ctx.cells(cells);
  } catch (e) {
    ctx.log(`The figures could not be written to the numbers register: ${(e as Error).message}`);
  }
  const has = new Set(cells.map((x) => x.id));
  const tok = (id: string, fallback = "not available") => (has.has(id) ? `{{${id}}}` : fallback);

  // ── gates ──
  const checks: GateCheck[] = [];
  const hasSpend = paid.length > 0;
  checks.push({ check: "At least one paid platform has spend rows inside the measurement window", passed: hasSpend, value: paid.map((a) => PLATFORM_LABEL[a.platform] ?? a.platform).join(", ") || "none", limit: "≥ 1 platform", note: `${from} to ${to}` });
  checks.push({ check: "Detail rows match the platform's own monthly totals within 1%", passed: !reconFailed.length, value: worst ? `${worst.diff_pct}% at most (${reconciliation.length} account-month${reconciliation.length === 1 ? "" : "s"})` : "no platform totals stored", limit: "≤ 1%",
    note: !reconciliation.length ? "Nothing to compare with — reported as a gap, not as a pass." : reconFailed.length ? `${reconFailed.length} account-month(s) outside the limit` : "" });
  checks.push({ check: "GA4 paid sessions set beside platform clicks", passed: ga4Ready && !ratioFlags.length, value: ga4VsClicks.map((x) => `${PLATFORM_LABEL[x.platform] ?? x.platform} ${x.ratio == null ? "—" : `${Math.round(x.ratio * 100)}%`}`).join(" · ") || "—", limit: "50%–130% of clicks",
    note: !ga4Ready ? "GA4 has no sessions in the window, so the comparison could not be made." : ratioFlags.length ? "A ratio outside the range is a tagging, consent or click-quality question for S5 (Click-to-Session Integrity)." : "" });
  checks.push({ check: "Missing sources are listed with what each costs the brief", passed: !missing.length, value: missing.length ? `${missing.length} missing or empty` : "none missing", note: missing.map((x) => x.label).join(", ") });

  if (briefSpan?.brief) checks.push({ check: "Every source was last read for exactly the measurement brief's dates", passed: !notExact.length, value: notExact.length ? `${notExact.length} not yet` : "all", limit: `${briefSpan.start} to ${briefSpan.end}`, note: notExact.join(", ") });

  let gate: Gate;
  if (!hasSpend) {
    const any = d.ads.filter((a) => a.rows > 0);
    gate = { name: gateName, passed: false, hard: true, checks,
      reason: any.length
        ? `No connected ad account has spend inside the measurement window ${from} to ${to} — the stored rows run ${any.map((a) => `${PLATFORM_LABEL[a.platform] ?? a.platform} ${a.from} to ${a.to}`).join("; ")}. Either correct the window on the measurement brief, or pull data for that period on Connect accounts, then press Resume.`
        : `No ad data is stored for this brand: neither Meta Ads nor Google Ads has rows for ${from} to ${to}. Connect at least one ad account on Connect accounts, wait for the pull to finish, then press Resume.` };
  } else if (reconFailed.length) {
    const f = reconFailed[0];
    const own = d.totals.find((t) => t.platform === f.platform && t.account_id === f.account_id)?.currency || cur;
    gate = { name: gateName, passed: false, hard: true, checks,
      reason: `${PLATFORM_LABEL[f.platform] ?? f.platform} account ${f.account_id}, ${f.month}: the pulled rows add up to ${displayOf({ value: f.detail_spend, unit: "currency" }, own)} but the platform reports ${displayOf({ value: f.platform_total, unit: "currency" }, own)} — ${f.diff_pct}% apart, and the limit is 1%${reconFailed.length > 1 ? ` (${reconFailed.length - 1} more account-month(s) are also outside it)` : ""}. Part of that month is probably missing from the pull: run "Pull data" on Connect accounts and press Resume. Override carries the difference into the report, where it is printed.` };
  } else {
    const flags: string[] = [];
    if (!reconciliation.length) flags.push("no platform totals are stored, so spend could not be reconciled");
    else if (noTotals.length) flags.push(`no platform totals for ${noTotals.join(" and ")}, so its spend could not be reconciled`);
    if (!ga4Ready) flags.push("GA4 has no sessions in the window — paid sessions could not be compared with clicks");
    for (const x of ratioFlags) flags.push(`${PLATFORM_LABEL[x.platform] ?? x.platform}: GA4 shows ${Math.round(x.ratio! * 100)} paid sessions per 100 clicks`);
    if (notExact.length) flags.push(`${notExact.join(", ")} ${notExact.length === 1 ? "has" : "have"} not been read in full for exactly ${briefSpan!.start} to ${briefSpan!.end} since the brief's dates were set — rows outside those dates were removed, but press Pull data on Connect accounts so monthly figures (search terms, keywords, reach) cover exactly these days`);
    if (missing.length) flags.push(`${missing.length} source(s) missing or empty: ${missing.map((x) => x.label).join(", ")}`);
    gate = { name: gateName, passed: !flags.length, hard: false, checks, reason: flags.length ? `${flags.join("; ")}.` : "" };
  }
  for (const s of sources) ctx.log(`${s.label}: ${s.status}${s.rows ? ` · ${fmtInt(s.rows)} rows${s.from ? ` · ${s.from} to ${s.to}` : ""}` : ""}`);
  if (reconciliation.length) ctx.log(`Reconciliation: ${reconciliation.length} account-month(s) compared, largest difference ${worst?.diff_pct}% (limit 1%)${reconFailed.length ? ` — ${reconFailed.length} outside the limit` : ""}`);

  // ── evidence, coverage, document ──
  const evidence: Evidence[] = [
    { id: "E-001", kind: "ads", ref: `ad_rows ${historyFrom}..${to}`, note: `${fmtInt(d.ads.reduce((t, a) => t + a.rows, 0))} ad rows at ad × placement × day across ${d.ads.length} platform(s)` },
    { id: "E-002", kind: "computed", ref: "ad_account_totals vs ad_rows by account and month", note: reconciliation.length ? `${reconciliation.length} account-months compared; largest difference ${worst?.diff_pct}%` : "no platform totals stored" },
    { id: "E-003", kind: "ga4", ref: `ga4_rows ${from}..${to}`, note: ga4Ready ? `${fmtInt(d.ga4Window?.sessions ?? 0)} sessions in the window; paid sessions by source / medium` : "no GA4 sessions in the window" },
    ...(crmRows ? [{ id: "E-004", kind: "crm" as const, ref: "crm_leads", note: `${fmtInt(crmRows)} leads (${d.crm?.source ?? "upload"})` }] : []),
  ];
  const gaps = [
    ...missing.map((x) => `${x.label}: ${x.impact}`),
    ...(foreign.length ? [`Account currency ${foreign.join(", ")} differs from the brief's ${cur}: S1 reports each platform in its own currency and S2 converts before anything is added together.`] : []),
    ...(!briefOnly && d.ads.some((a) => a.spend_window > 0 && a.spend_history <= 0) ? ["No ad history before the window for at least one platform — its own-history benchmark will be empty."] : []),
    ...(c.is_demo ? ["Demo brand: every row is synthetic, generated from the demo world — no real account was read."] : []),
  ];
  const statusWord: Record<string, string> = { ready: "Ready", missing: "Not connected", empty: "No rows", error: "Check failed" };
  const md = [
    `## First-party ingest`,
    `The measurement window is **${from} to ${to}** (${tok("S1.window.days")} days); ${briefOnly ? "only these dates are read from every source — nothing before the start date and nothing after the end date" : `the six months before it, from ${historyFrom}, are read as the brand's own benchmark`}. ${tok("S1.sources.ready")} sources hold data${missing.length ? ` and ${tok("S1.sources.missing")} are missing or empty` : ""}.${c.is_demo ? " This is the demo brand: the rows are synthetic and no real account was read." : ""}`,
    `### What was read`,
    mdTable(["Source", "Status", "Route", "Rows", "From", "To", "Note"], sources.map((s) => [s.label, statusWord[s.status], s.route || "—", s.rows ? fmtInt(s.rows) : "—", s.from, s.to, s.note])),
    paid.length ? `### Spend in the window\n${mdTable(["Platform", "Spend", "Campaigns", "Account"], paid.map((a) => [PLATFORM_LABEL[a.platform] ?? a.platform, tok(`S1.spend.${a.platform}`), tok(`S1.campaigns.${a.platform}`), a.accounts.join(", ")]))}${singleCurrency && paid.length > 1 ? `\nAcross platforms: ${tok("S1.spend.window")}.` : ""}` : "",
    `### Reconciliation with the platforms' own totals`,
    reconciliation.length
      ? `Each account's monthly total was pulled separately from the detail rows and the two were compared: ${tok("S1.recon.checked")} account-months, the largest difference ${tok("S1.recon.max_diff")} against a limit of 1%. ${reconFailed.length ? `**${tok("S1.recon.failed")} are outside the limit** — the run stops here until the data is pulled again or the gate is overridden.` : "All are inside the limit."}\n\n${mdTable(["Platform", "Account", "Month", "Detail rows", "Platform total", "Difference", ""], reconciliation.slice(0, 40).map((r) => { const own = d.totals.find((t) => t.platform === r.platform && t.account_id === r.account_id)?.currency || cur; return [PLATFORM_LABEL[r.platform] ?? r.platform, r.account_id, r.month, displayOf({ value: r.detail_spend, unit: "currency" }, own), displayOf({ value: r.platform_total, unit: "currency" }, own), `${displayOf({ value: r.diff_pct, unit: "pct" })}`, r.passed ? "within 1%" : "OUTSIDE 1%"]; }))}`
      : `No account totals are stored, so the detail rows could not be reconciled against the platforms' own figures. This is reported as a gap: the spend figures of this brief rest on the detail rows alone.`,
    `### GA4 paid sessions beside platform clicks`,
    ga4VsClicks.length && ga4Ready
      ? `${mdTable(["Platform", "Clicks", "GA4 paid sessions", "Sessions per 100 clicks"], ga4VsClicks.map((x) => [PLATFORM_LABEL[x.platform] ?? x.platform, tok(`S1.clicks.${x.platform}`), tok(`S1.sessions.${x.platform}`, "—"), tok(`S1.ga4_ratio.${x.platform}`, "—")]))}\nMeta is counted on link clicks. Sessions are tied to a platform by GA4's source / medium; the campaign-level join is made once, in S2. ${ratioFlags.length ? `A ratio far from 100% — ${ratioFlags.map((x) => `${PLATFORM_LABEL[x.platform] ?? x.platform} at ${tok(`S1.ga4_ratio.${x.platform}`)}`).join(", ")} — points to untagged ads, consent loss, slow landing pages or low-quality clicks; S5 measures it per campaign.` : "No platform is far from parity."}`
      : `GA4 holds no sessions inside the window, so paid sessions could not be set beside platform clicks.`,
    `### Attribution sources available`,
    bullets([`Platform-reported conversions: ${attribution.platform ? "yes" : "none in the window"}`, `GA4 key events: ${attribution.ga4 ? "yes" : "none in the window"}`, `Lead sheet / CRM outcomes: ${attribution.crm ? `yes — ${tok("S1.leads.crm")} leads in the window` : "not available"}`, `GA4 depth: ${depth === "user_level" ? "user level (BigQuery export)" : depth === "aggregate" ? "aggregate (reporting API)" : "none"}`]),
    missing.length ? `### What is missing, and what it costs the brief\n${bullets(missing.map((x) => `**${x.label}** — ${x.impact}`))}` : "",
    modelledNeeded.length ? `### Platforms without first-party data\n${modelledNeeded.map((k) => catalogItem(k)?.label ?? k).join(", ")} ${modelledNeeded.length === 1 ? "has" : "have"} no spend rows in the window. ${c.modelled_ok === true ? "The brief allows modelled public data to stand in; anything modelled is labelled as modelled and shown as a range." : c.modelled_ok === false ? "The brief does not allow modelled data to stand in, so these platforms are left out." : "The brief does not yet say whether modelled public data may stand in; until it does they are left out."}` : "",
  ].filter(Boolean).join("\n\n");

  return {
    output: {
      sources, window: { from, to }, history_from: historyFrom, currency: cur, account_currencies: accountCurrencies,
      reconciliation, reconciliation_limit_pct: RECON_LIMIT_PCT, ga4_vs_clicks: ga4VsClicks, ga4_depth: depth, paths_source: (d.paths?.n ?? 0) > 0 ? d.paths?.source ?? "none" : "none",
      crm: { rows: crmRows, source: crmRows ? (d.crm?.source ?? "upload") : "none", in_window: d.crm?.in_window ?? 0, columns_mapped: leadLoad?.columns_mapped ?? {}, unmapped: leadLoad?.unmapped ?? [], notes: leadLoad?.notes ?? [] },
      missing_sources: missing, modelled_needed: modelledNeeded, modelled_ok: c.modelled_ok, attribution_sources: attribution,
      spend: { window: singleCurrency ? spendWindow : null, by_platform: d.ads.map((a) => ({ platform: a.platform, spend: a.spend_window, history_spend: a.spend_history, campaigns: a.campaigns, currency: a.currencies[0] ?? cur, cell_id: `S1.spend.${a.platform}` })) },
      is_demo: c.is_demo, catalogue: CATALOG.length,
      actions: [], evidence, coverage: { sources: sources.filter((s) => s.status === "ready").map((s) => s.label), gaps },
    },
    markdown: md, mode: "rules", gate,
  };
}
