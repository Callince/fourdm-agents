import "server-only";
import { displayOf } from "@/server/cells";
import type { Basis, CouncilFinding, Delta, Fact, FactPack } from "@/lib/measure";
import type { Scope } from "../period";
import { seoAchievements } from "./index";
import type { Sig, Two } from "@/components/measure/seo/types";

type Finding = Omit<CouncilFinding, "agree" | "of">;
type Unit = "currency" | "pct" | "count" | "index" | "signed" | "points";

/**
 * The facts the insight council may cite about SEO achievements (ids `seo.*`), and what the numbers alone say.
 * Every display string comes from a stored figure; rule bodies cite facts by token, so no sentence carries a number
 * that is not in the table. Third-party and modelled figures carry their basis.
 */
export async function seoFacts(s: Scope): Promise<FactPack> {
  const a = await seoAchievements(s);
  const cur = a.currency;
  const facts: Fact[] = [];
  const findings: Finding[] = [];
  const shown = (v: number, unit: Unit) =>
    unit === "signed" ? `${v > 0 ? "+" : ""}${displayOf({ value: v * 100, unit: "pct" }, cur)}`
      : unit === "points" ? `${v > 0 ? "+" : ""}${displayOf({ value: v, unit: "index" }, cur)} points`
        : displayOf({ value: unit === "pct" ? v * 100 : v, unit: unit === "currency" ? "currency" : unit }, cur);
  /** Register a measured fact and return its token, or "" when it was not measured. */
  const F = (id: string, label: string, value: number | null | undefined, unit: Unit, group: string, extra: Partial<Fact> = {}): string => {
    if (value == null || !isFinite(value)) return "";
    if (!facts.some((f) => f.id === id))
      facts.push({ id, label, display: shown(value, unit), value, unit: unit === "signed" ? "pct" : unit === "points" ? "index" : unit, basis: "observed", source: "seo", group, ...extra });
    return `{{${id}}}`;
  };
  const T = (id: string, label: string, text: string | null | undefined, group: string, extra: Partial<Fact> = {}): string => {
    if (!text) return "";
    if (!facts.some((f) => f.id === id)) facts.push({ id, label, display: text, value: null, basis: "observed", source: "seo", group, ...extra });
    return `{{${id}}}`;
  };
  /** now / comparison / change / baseline / change against the baseline for one metric. */
  const D = (id: string, label: string, two: Two | undefined | null, unit: Unit, group: string, extra: Partial<Fact> = {}) => {
    const c: Delta | undefined = two?.vs_compare, b: Delta | undefined = two?.vs_baseline;
    return {
      now: F(id, `${label}, this period`, c?.now, unit, group, extra),
      prev: a.compare ? F(`${id}.prev`, `${label}, comparison period`, c?.before, unit, group, extra) : "",
      change: a.compare ? F(`${id}.change`, `${label}, change against the comparison period`, c?.change, "signed", group, extra) : "",
      base: a.baseline ? F(`${id}.baseline`, `${label}, pre-campaign baseline`, b?.before, unit, group, extra) : "",
      vsBase: a.baseline ? F(`${id}.vs_baseline`, `${label}, change against the pre-campaign baseline`, b?.change, "signed", group, extra) : "",
    };
  };
  const verdict = (id: string, label: string, sg: Sig | null | undefined, group: string) => {
    if (!sg) return "";
    F(`${id}.ci_low`, `${label}: low end of the 95% interval of the change`, sg.low, "signed", group);
    F(`${id}.ci_high`, `${label}: high end of the 95% interval of the change`, sg.high, "signed", group);
    return T(`${id}.verdict`, `${label}: is the change significant`, sg.verdict === "up" ? "a significant rise" : sg.verdict === "down" ? "a significant fall" : sg.verdict, group);
  };

  const V = a.visibility, R = a.rankings, TV = a.traffic_value, AU = a.authority, AI = a.ai, BI = a.brand_impact, AT = a.attribution, MS = a.milestones, PG = a.pages;
  const gsc = { source: V.source === "site_totals" ? "seo_site_daily" : "gsc_rows" };
  if (!V.available && !R.available && !TV.available)
    return { facts: [], rules: { headline: "No organic search data is stored for this period, so there is no SEO achievement to read yet.", findings: [] }, allow: [], gaps: a.gaps };

  // ── visibility ──
  const g1 = "Organic visibility";
  const clicks = D("seo.clicks", "Organic clicks", V.totals?.clicks, "count", g1, gsc);
  const impr = D("seo.impressions", "Organic impressions", V.totals?.impressions, "count", g1, gsc);
  D("seo.ctr", "Organic CTR", V.totals?.ctr, "pct", g1, gsc);
  F("seo.position", "Average position in Search Console (an average over searches shown, not a rank)", V.totals?.position.vs_compare.now, "index", g1, gsc);
  F("seo.position.prev", "Average position in Search Console, comparison period", V.totals?.position.vs_compare.before, "index", g1, gsc);
  const nb = D("seo.non_brand.clicks", "Non-brand organic clicks", V.non_brand?.clicks, "count", g1, gsc);
  D("seo.non_brand.impressions", "Non-brand organic impressions", V.non_brand?.impressions, "count", g1, gsc);
  F("seo.non_brand.share", "Share of organic clicks from non-brand searches", V.non_brand?.share_of_clicks, "pct", g1, gsc);
  const br = D("seo.brand.clicks", "Brand organic clicks", V.brand?.clicks, "count", "Brand impact", gsc);
  const brI = D("seo.brand.impressions", "Brand search impressions", V.brand?.impressions, "count", "Brand impact", gsc);
  const sigClicks = verdict("seo.clicks", "Organic clicks", V.significance.clicks, g1);
  const sigNb = verdict("seo.non_brand.clicks", "Non-brand organic clicks", V.significance.non_brand_clicks, g1);
  const sigBrI = verdict("seo.brand.impressions", "Brand search impressions", V.significance.brand_impressions, "Brand impact");
  T("seo.source", "Where clicks and impressions are read from", V.source_label, g1);
  if (V.yoy) {
    F("seo.clicks.yoy", "Organic clicks, change against the same dates last year", V.yoy.clicks.change, "signed", g1, gsc);
    F("seo.non_brand.clicks.yoy", "Non-brand organic clicks, change against the same dates last year", V.yoy.non_brand_clicks.change, "signed", g1, gsc);
  }
  for (const d of V.by_device.slice(0, 3)) {
    F(`seo.device.${d.key}.clicks`, `Organic clicks on ${d.key} (from query rows)`, d.clicks.now, "count", g1, { source: "gsc_rows" });
    F(`seo.device.${d.key}.change`, `Organic clicks on ${d.key}, change against the comparison period`, d.clicks.change, "signed", g1, { source: "gsc_rows" });
  }

  // ── rankings ──
  const g2 = "Rankings";
  const rk = { source: "seo_rank_history" };
  const tracked = F("seo.keywords.tracked", R.implicit ? "Top Search Console queries read (no keywords are tracked)" : "Tracked keywords", R.tracked || null, "count", g2, rk);
  const p1 = F("seo.page_one.end", "Tracked keywords on page one at the end of the period", R.available ? R.page_one.now : null, "count", g2, rk);
  const p1s = F("seo.page_one.start", "Tracked keywords on page one at the start of the period", R.available ? R.page_one.before : null, "count", g2, rk);
  const t3 = F("seo.top3.end", "Tracked keywords in the top 3 at the end of the period", R.available ? R.top3.now : null, "count", g2, rk);
  const t3s = F("seo.top3.start", "Tracked keywords in the top 3 at the start of the period", R.available ? R.top3.before : null, "count", g2, rk);
  for (const b of R.available ? R.bands : []) {
    F(`seo.band.${b.band}.start`, `Keywords in ${b.label} at the start of the period`, b.start, "count", g2, rk);
    F(`seo.band.${b.band}.end`, `Keywords in ${b.label} at the end of the period`, b.end, "count", g2, rk);
  }
  const C = R.counts ?? {};
  const improved = F("seo.keywords.improved", "Tracked keywords that moved up", C.improved, "count", g2, rk);
  const declined = F("seo.keywords.declined", "Tracked keywords that moved down", C.declined, "count", g2, rk);
  const enteredP1 = F("seo.keywords.entered_page_one", "Tracked keywords that entered page one", C.entered_top10, "count", g2, rk);
  F("seo.keywords.entered_top3", "Tracked keywords that entered the top 3", C.entered_top3, "count", g2, rk);
  F("seo.keywords.new_rankings", "Tracked keywords that started ranking in the period", C.new_rankings, "count", g2, rk);
  const leftP1 = F("seo.keywords.left_page_one", "Tracked keywords that left page one", C.left_top10, "count", g2, rk);
  F("seo.keywords.lost_ranking", "Tracked keywords that stopped ranking", C.lost_ranking, "count", g2, rk);
  const won = (R.clusters ?? []).filter((c) => c.won);
  const wonN = F("seo.clusters.won", "Keyword clusters won (more than half of the cluster on page one at the end, not at the start)", R.available && R.clusters.length ? won.length : null, "count", g2, rk);
  const wonNames = T("seo.clusters.won.names", "Clusters won", won.map((c) => c.cluster).slice(0, 6).join(", "), g2, rk);
  (R.clusters ?? []).slice(0, 8).forEach((c, i) => {
    T(`seo.cluster.${i + 1}.name`, `Cluster ${i + 1}`, c.cluster, g2, rk);
    F(`seo.cluster.${i + 1}.page_one.start`, `Keywords of “${c.cluster}” on page one at the start`, c.top10_start, "count", g2, rk);
    F(`seo.cluster.${i + 1}.page_one.end`, `Keywords of “${c.cluster}” on page one at the end`, c.top10_end, "count", g2, rk);
  });
  (R.movers?.climbers ?? []).slice(0, 5).forEach((m, i) => {
    T(`seo.climber.${i + 1}.keyword`, `Biggest climber ${i + 1}`, `“${m.keyword}”`, g2, rk);
    F(`seo.climber.${i + 1}.before`, `Position of “${m.keyword}” at the start`, m.before, "index", g2, rk);
    F(`seo.climber.${i + 1}.after`, `Position of “${m.keyword}” at the end`, m.after, "index", g2, rk);
  });
  (R.movers?.fell ?? []).slice(0, 3).forEach((m, i) => {
    T(`seo.faller.${i + 1}.keyword`, `Keyword that fell back ${i + 1}`, `“${m.keyword}”`, g2, rk);
    F(`seo.faller.${i + 1}.before`, `Position of “${m.keyword}” at the start`, m.before, "index", g2, rk);
    F(`seo.faller.${i + 1}.after`, `Position of “${m.keyword}” at the end`, m.after, "index", g2, rk);
  });
  const est = R.est_clicks;
  const estClicks = F("seo.rank_gain.clicks", "Clicks the ranking gains are estimated to have added", est?.value, "count", g2, { basis: "estimated" as Basis, source: "the brand's own CTR curve" });
  F("seo.rank_gain.clicks.low", "Clicks added by ranking gains, low end", est?.low, "count", g2, { basis: "estimated" as Basis });
  F("seo.rank_gain.clicks.high", "Clicks added by ranking gains, high end", est?.high, "count", g2, { basis: "estimated" as Basis });

  // ── pages ──
  const g3 = "Pages that won";
  PG.gainers.filter((p) => (p.gain ?? 0) > 0).slice(0, 5).forEach((p, i) => {
    T(`seo.page.${i + 1}.url`, `Page with the ${i === 0 ? "largest" : `number ${i + 1}`} click gain`, p.page.replace(/^https?:\/\/[^/]+/i, "") || "/", g3, { source: "gsc_page_totals" });
    F(`seo.page.${i + 1}.gain`, `Clicks gained by that page`, p.gain, "count", g3, { source: "gsc_page_totals" });
    F(`seo.page.${i + 1}.change`, `Change in that page's clicks`, p.clicks.change, "signed", g3, { source: "gsc_page_totals" });
  });
  F("seo.pages.new", "New pages that earned their first click in the period", PG.available ? PG.new_pages.length : null, "count", g3, { source: "gsc_page_totals" });
  F("seo.pages.with_clicks", "Pages that earned clicks", PG.pages_with_clicks?.now, "count", g3, { source: "gsc_page_totals" });

  // ── business outcome ──
  const g4 = "Business outcome";
  const ga = { source: "ga4_rows" };
  const sess = D("seo.sessions", "Organic sessions", TV.organic?.sessions, "count", g4, ga);
  const ke = D("seo.key_events", "Organic key events", TV.organic?.key_events, "count", g4, ga);
  D("seo.leads", "Organic leads", TV.organic?.leads, "count", g4, ga);
  if ((TV.organic?.revenue.vs_compare.now ?? 0) > 0) D("seo.revenue", "Revenue on organic sessions", TV.organic?.revenue, "currency", g4, ga);
  F("seo.engaged_rate", "Engaged-session rate of organic sessions", TV.organic?.engaged_rate.vs_compare.now, "pct", g4, ga);
  const shareS = F("seo.share.sessions", "Organic share of all sessions", TV.share?.sessions.vs_compare.now, "pct", g4, ga);
  F("seo.share.sessions.prev", "Organic share of all sessions, comparison period", TV.share?.sessions.vs_compare.before, "pct", g4, ga);
  const shareK = F("seo.share.key_events", "Organic share of all key events", TV.share?.key_events.vs_compare.now, "pct", g4, ga);
  const sigKe = verdict("seo.key_events", "Organic key events", TV.significance.key_events, g4);
  const mv = TV.media_value;
  const est2 = { basis: "estimated" as Basis, source: "organic clicks × the brand's own Google Ads CPC" };
  const media = F("seo.media_value", "Equivalent media value of non-brand organic clicks", mv.value, "currency", g4, est2);
  const mLow = F("seo.media_value.low", "Equivalent media value, low end", mv.low, "currency", g4, est2);
  const mHigh = F("seo.media_value.high", "Equivalent media value, high end", mv.high, "currency", g4, est2);
  F("seo.media_value.prev", "Equivalent media value, comparison period", mv.before, "currency", g4, est2);
  F("seo.media_value.change", "Equivalent media value, change against the comparison period", mv.change, "signed", g4, est2);
  F("seo.media_value.exact_share", "Share of valued clicks priced at the exact query's CPC", mv.coverage?.exact_share, "pct", g4, est2);

  // ── authority ──
  const g5 = "Authority";
  const tp = { basis: "estimated" as Basis, source: `third-party link index (${AU.source ?? "not connected"})` };
  const rdNet = F("seo.ref_domains.net", "Referring domains gained, net", AU.available ? AU.net : null, "count", g5, tp);
  const rdNow = F("seo.ref_domains", "Referring domains at the end of the period", AU.available ? AU.ref_domains.now : null, "count", g5, tp);
  F("seo.ref_domains.start", "Referring domains at the start of the period", AU.available ? AU.ref_domains.before : null, "count", g5, tp);
  F("seo.ref_domains.gained", "Referring domains gained", AU.gained, "count", g5, tp);
  F("seo.ref_domains.lost", "Referring domains lost", AU.lost, "count", g5, tp);
  F("seo.backlinks", "Backlinks at the end of the period", AU.available ? AU.backlinks.now : null, "count", g5, tp);

  // ── AI answers ──
  const g6 = "AI answers";
  const aiS = { basis: "estimated" as Basis, source: "AI engine probes" };
  const O = AI.overall;
  const aiN = F("seo.ai.answers", "AI answers read (all engines, all runs)", O?.n, "count", g6, aiS);
  const aiM = F("seo.ai.mention_rate", "Share of AI answers that mention the brand", O?.mention_rate, "pct", g6, aiS);
  const aiC = F("seo.ai.citation_rate", "Share of AI answers that cite the brand's site", O?.citation_rate, "pct", g6, aiS);
  F("seo.ai.mention_rate.first", "Mention rate in the first run", O?.first?.mention_rate, "pct", g6, aiS);
  F("seo.ai.mention_rate.last", "Mention rate in the latest run", O?.last?.mention_rate, "pct", g6, aiS);
  const aiCh = F("seo.ai.mention_change", "Mention rate, first run to latest run", O?.change_points, "points", g6, aiS);
  const aiV = T("seo.ai.verdict", "Is the change in mention rate detectable", O?.verdict, g6, aiS);
  for (const e of AI.engines) {
    F(`seo.ai.${e.engine}.answers`, `${e.label}: answers read`, e.n, "count", g6, aiS);
    F(`seo.ai.${e.engine}.mention_rate`, `${e.label}: share of answers that mention the brand`, e.mention_rate, "pct", g6, aiS);
    F(`seo.ai.${e.engine}.citation_rate`, `${e.label}: share of answers that cite the brand's site`, e.citation_rate, "pct", g6, aiS);
  }

  F("seo.ai.share_of_voice", "Share of voice in AI answers against the named competitors", AI.sov?.brand_sov, "pct", g6, aiS);
  T("seo.ai.leader", "Most-named brand in the AI answers", AI.sov?.leader, g6, aiS);
  const aiLost = F("seo.ai.lost_questions", "Questions where a competitor is named and the brand is not", AI.available ? AI.lost_questions.length : null, "count", g6, aiS);
  F("seo.ai.questions", "Buyer questions asked", AI.available ? AI.questions_asked : null, "count", g6, aiS);
  for (const s of AI.by_stage ?? []) F(`seo.ai.stage.${s.stage.replace(/\s+/g, "_")}.mention_rate`, `Mention rate on ${s.stage} questions (n = ${s.n})`, s.mention_rate, "pct", g6, aiS);
  F("seo.ai.referral_sessions", "GA4 sessions referred by AI engines", AI.referrals?.sessions.now, "count", g6, { source: "ga4_rows" });
  const blocked = AI.readiness?.bots.filter((b) => b.allowed === false).map((b) => b.bot) ?? [];
  if (AI.readiness) T("seo.ai.crawlers_blocked", "AI crawlers blocked by robots.txt", blocked.length ? blocked.join(", ") : "none", g6, { source: "robots.txt" });

  // ── keywords won / retained / lost, narratives, scores ──
  const KS = a.keyword_status, NR = a.narratives, SC = a.scores;
  const g6b = "Keywords won, retained and lost";
  const kwWon = F("seo.keywords.won", "Keywords won", KS?.available ? KS.counts.won : null, "count", g6b, rk);
  const kwKept = F("seo.keywords.retained", "Keywords retained", KS?.available ? KS.counts.retained : null, "count", g6b, rk);
  const kwLost = F("seo.keywords.lost", "Keywords lost", KS?.available ? KS.counts.lost : null, "count", g6b, rk);
  F("seo.keywords.won.clicks", "Clicks from keywords won", KS?.clicks.won, "count", g6b, { source: "gsc_rows" });
  F("seo.keywords.lost.clicks_before", "Clicks lost keywords brought in the comparison period", KS?.clicks.lost_before, "count", g6b, { source: "gsc_rows" });
  F("seo.keywords.clicks_lost", "Clicks no longer coming from lost keywords", KS?.clicks_lost, "count", g6b, { source: "gsc_rows" });
  const g6c = "Winning narratives";
  const themeTxt = new Map<string, { won: string; lost: string }>();
  for (const n of (NR?.items ?? []).slice(0, 8)) {
    const id = `seo.theme.${n.theme.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "")}`;
    T(`${id}.verdict`, `Theme "${n.theme}": verdict`, n.verdict, g6c, rk);
    F(`${id}.clicks`, `Theme "${n.theme}": clicks`, n.clicks.now, "count", g6c, { source: "gsc_rows" });
    F(`${id}.clicks.change`, `Theme "${n.theme}": clicks against the comparison period`, n.clicks.change, "pct", g6c, { source: "gsc_rows" });
    themeTxt.set(n.theme, { won: F(`${id}.won`, `Theme "${n.theme}": keywords won`, n.won, "count", g6c, rk), lost: F(`${id}.lost`, `Theme "${n.theme}": keywords lost`, n.lost, "count", g6c, rk) });
  }
  const g6d = "SEO scores";
  const scS = { basis: "estimated" as Basis, source: "computed from the figures on the SEO page" };
  const scIdx = F("seo.score.index", `SEO achievement index (0–100, ${SC?.measured ?? 0} of ${SC?.total ?? 0} aspects measured)`, SC?.index, "count", g6d, scS);
  F("seo.score.index.before", "SEO achievement index before", SC?.index_before, "count", g6d, scS);
  for (const p of SC?.pillars ?? []) F(`seo.score.${p.key}`, `Score: ${p.label} (0–100)`, p.score, "count", g6d, scS);

  // ── brand impact ──
  const g7 = "Brand impact";
  const nu = D("seo.new_users", "New users from organic search", BI.new_users?.organic, "count", g7, ga);
  F("seo.new_users.share", "Organic share of all new users", BI.new_users?.share.vs_compare.now, "pct", g7, ga);
  F("seo.brand.share", "Share of organic clicks from brand searches", BI.branded_demand?.share_of_clicks, "pct", g7, gsc);
  const sos = BI.share_of_search.available ? F("seo.share_of_search", "Search share of voice against the named competitors (estimated clicks over every keyword each site ranks for)", BI.share_of_search.brand_share, "pct", g7, { basis: "estimated", source: "market_seo" }) : "";
  const asst = BI.assisted.available ? F("seo.assisted.share", "Share of converting paths with an organic visit", BI.assisted.share, "pct", g7, { source: "ga4_users" }) : "";
  if (BI.assisted.available) F("seo.assisted.paths", "Converting paths read", BI.assisted.converting_paths, "count", g7, { source: "ga4_users" });
  const halo = BI.halo.shown && BI.halo.best ? F("seo.halo.r", "Correlation between non-brand clicks and later brand searches (week on week)", BI.halo.best.r, "index", g7, { source: "seo_site_daily" }) : "";

  // ── work shipped and milestones ──
  const g8 = "Work shipped";
  const reads = AT.items.filter((i) => i.status === "read" && i.clicks?.change != null);
  const shipped = F("seo.work.shipped", "SEO work items shipped in the period", AT.available ? AT.items.filter((i) => i.in_period).length : null, "count", g8, { source: "seo_work_log" });
  F("seo.work.readable", "Work items with enough data for a before-and-after read", AT.available ? AT.readable : null, "count", g8, { source: "seo_work_log" });
  const rose = F("seo.work.rose", "Work items whose page gained clicks faster than the rest of the site", reads.length ? reads.filter((i) => (i.clicks!.change ?? 0) > (i.site?.change ?? 0)).length : null, "count", g8, { source: "seo_work_log" });
  [...reads].sort((x, y) => (y.clicks!.change ?? 0) - (x.clicks!.change ?? 0)).slice(0, 4).forEach((w, i) => {
    T(`seo.work.${i + 1}.title`, `Shipped work ${i + 1}`, w.title, g8, { source: "seo_work_log" });
    F(`seo.work.${i + 1}.page_change`, `Change in that page's clicks, the four weeks after against the four weeks before`, w.clicks!.change, "signed", g8, { source: "gsc_page_totals" });
    F(`seo.work.${i + 1}.site_change`, `Change in the rest of the site's clicks over the same weeks`, w.site?.change, "signed", g8, { source: "seo_site_daily" });
  });
  const msN = F("seo.milestones", "Milestones reached in the period", MS.available ? MS.items.length : null, "count", "Milestones", { source: "seo_rank_history" });
  [...MS.items].sort((x, y) => y.weight - x.weight).slice(0, 4).forEach((m, i) => T(`seo.milestone.${i + 1}`, `Milestone ${i + 1}`, m.title, "Milestones", { source: "seo" }));

  // ── what the numbers alone say ──
  const sentence = (...parts: string[]) => parts.filter(Boolean).join(" ");
  const vsC = a.compare ? "against the comparison period" : "";
  let headline = "";
  if (nb.now) {
    headline = nb.change ? `Non-brand organic clicks were ${nb.now}, ${nb.change} ${vsC}.` : `Non-brand organic clicks were ${nb.now} in the period.`;
    findings.push({
      title: "Non-brand search is where SEO earned new attention", kind: "win", confidence: sigNb ? "high" : "medium", action: "", horizon: "now",
      body: sentence(headline, sigNb ? `The change reads as ${sigNb}.` : "", nb.vsBase ? `Against the pre-campaign baseline the change is ${nb.vsBase}.` : "", "These are people who did not search for the brand and still arrived."),
      evidence: ["seo.non_brand.clicks", "seo.non_brand.clicks.change", "seo.non_brand.clicks.verdict", "seo.non_brand.clicks.vs_baseline"].filter((id) => facts.some((f) => f.id === id)),
    });
  } else if (clicks.now) headline = `Organic clicks were ${clicks.now} in the period${clicks.change ? `, ${clicks.change} ${vsC}` : ""}.`;
  if (clicks.now && impr.now)
    findings.push({
      title: "Organic visibility in the period", kind: "win", confidence: sigClicks ? "high" : "medium", action: "", horizon: "now",
      body: sentence(`Organic search brought ${clicks.now} clicks from ${impr.now} impressions.`, clicks.change ? `Clicks changed by ${clicks.change} ${vsC}${sigClicks ? `, ${sigClicks}` : ""}.` : ""),
      evidence: ["seo.clicks", "seo.impressions", "seo.clicks.change", "seo.clicks.verdict"].filter((id) => facts.some((f) => f.id === id)),
    });
  if (p1 && p1s)
    findings.push({
      title: "More keywords on page one", kind: "win", confidence: R.implicit ? "low" : "medium", action: "", horizon: "now",
      body: sentence(`Of ${tracked} keywords read, ${p1} were on page one at the end of the period against ${p1s} at the start.`, t3 && t3s ? `The top 3 holds ${t3}, against ${t3s}.` : "",
        improved && declined ? `${improved} keywords moved up and ${declined} moved down.` : "", leftP1 ? `${leftP1} left page one, and they are listed with the rest.` : "",
        wonN && wonNames ? `Clusters won: ${wonNames}.` : ""),
      evidence: ["seo.keywords.tracked", "seo.page_one.end", "seo.page_one.start", "seo.top3.end", "seo.top3.start", "seo.keywords.improved", "seo.keywords.declined", "seo.keywords.left_page_one", "seo.clusters.won", "seo.clusters.won.names"].filter((id) => facts.some((f) => f.id === id)),
    });
  if (estClicks && enteredP1)
    findings.push({
      title: "What the ranking gains were worth in clicks", kind: "win", confidence: "low", action: "", horizon: "now",
      body: `${enteredP1} keywords entered page one. Priced on the brand's own CTR curve, the ranking moves added an estimated ${estClicks} clicks. This is an estimate with a range, not a count.`,
      evidence: ["seo.keywords.entered_page_one", "seo.rank_gain.clicks"],
    });
  if (ke.now)
    findings.push({
      title: "Organic search and the business", kind: "win", confidence: sigKe ? "high" : "medium", action: "", horizon: "now",
      body: sentence(`Organic sessions were ${sess.now} and produced ${ke.now} key events${ke.change ? `, ${ke.change} ${vsC}` : ""}.`, sigKe ? `The change in key events reads as ${sigKe}.` : "",
        shareS && shareK ? `Organic search is ${shareS} of all sessions and ${shareK} of all key events.` : ""),
      evidence: ["seo.sessions", "seo.key_events", "seo.key_events.change", "seo.key_events.verdict", "seo.share.sessions", "seo.share.key_events"].filter((id) => facts.some((f) => f.id === id)),
    });
  if (media)
    findings.push({
      title: "Equivalent media value", kind: "win", confidence: "low", action: "", horizon: "now",
      body: sentence(`The non-brand organic clicks would have cost an estimated ${media} at the CPC the brand pays in its own Google Ads${mLow && mHigh ? ` (range ${mLow} to ${mHigh})` : ""}.`, "It is a yardstick for scale, not money earned or saved."),
      evidence: ["seo.media_value", "seo.media_value.low", "seo.media_value.high"].filter((id) => facts.some((f) => f.id === id)),
    });
  if (brI.now)
    findings.push({
      title: "Brand demand in search", kind: "learning", confidence: sigBrI ? "high" : "medium", action: "", horizon: "now",
      body: sentence(`Searches for the brand by name showed the site ${brI.now} times${brI.change ? `, ${brI.change} ${vsC}` : ""}, and brought ${br.now} clicks.`, sigBrI ? `The change in brand impressions reads as ${sigBrI}.` : "",
        "More people searching for the brand is brand demand; organic search captures it rather than creates it.",
        halo ? `Week on week, non-brand clicks and later brand searches moved together (correlation ${halo}). That is a correlation, not proof of cause.` : ""),
      evidence: ["seo.brand.impressions", "seo.brand.impressions.change", "seo.brand.clicks", "seo.brand.impressions.verdict", "seo.halo.r"].filter((id) => facts.some((f) => f.id === id)),
    });
  if (nu.now)
    findings.push({
      title: "New people reached through search", kind: "learning", confidence: "medium", action: "", horizon: "now",
      body: sentence(`Organic search brought ${nu.now} new users${nu.change ? `, ${nu.change} ${vsC}` : ""}.`, sos ? `Share of search against the named competitors is ${sos}, an estimate.` : "", asst ? `An organic visit is part of ${asst} of converting paths.` : ""),
      evidence: ["seo.new_users", "seo.new_users.change", "seo.share_of_search", "seo.assisted.share"].filter((id) => facts.some((f) => f.id === id)),
    });
  if (aiN && aiM)
    findings.push({
      title: "Presence in AI answers", kind: "learning", confidence: "low", action: "", horizon: "now",
      body: sentence(`Across ${aiN} AI answers read, ${aiM} mention the brand${aiC ? ` and ${aiC} cite its site` : ""}.`, aiCh && aiV ? `From the first run to the latest the mention rate moved by ${aiCh}: ${aiV}.` : "", "Rates from a small sample are indicative."),
      evidence: ["seo.ai.answers", "seo.ai.mention_rate", "seo.ai.citation_rate", "seo.ai.mention_change", "seo.ai.verdict"].filter((id) => facts.some((f) => f.id === id)),
    });
  if (kwWon && kwKept && kwLost)
    findings.push({
      title: "Keywords won, retained and lost", kind: "learning", confidence: "medium", action: "", horizon: "now",
      body: sentence(`Of the keywords with a position reading, ${kwWon} were won, ${kwKept} retained and ${kwLost} lost.`, scIdx ? `The SEO achievement index stands at ${scIdx} on a hundred-point scale, over the aspects that were measured.` : ""),
      evidence: ["seo.keywords.won", "seo.keywords.retained", "seo.keywords.lost", "seo.score.index"].filter((id) => facts.some((f) => f.id === id)),
    });
  const topTheme = NR?.items.find((n) => n.verdict === "winning");
  if (topTheme) {
    const id = `seo.theme.${topTheme.theme.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "")}`;
    const ev = [`${id}.clicks`, `${id}.clicks.change`, `${id}.won`, `${id}.lost`].filter((x) => facts.some((f) => f.id === x));
    if (ev.length >= 2)
      findings.push({
        title: `Winning narrative: ${topTheme.theme}`, kind: "win", confidence: "medium", action: "", horizon: "now",
        body: `The "${topTheme.theme}" theme is winning: ${themeTxt.get(topTheme.theme)?.won || "none"} of its keywords were won and ${themeTxt.get(topTheme.theme)?.lost || "none"} lost${topTheme.drivers[0] ? `, led by "${topTheme.drivers[0].keyword}"` : ""}.`,
        evidence: ev,
      });
  }
  if (aiLost && AI.lost_questions.length > 0)
    findings.push({
      title: "AI answers lost to competitors", kind: "risk", confidence: "low", action: "", horizon: "next",
      body: `On ${aiLost} buyer questions the AI engines name a competitor in at least half the answers and the brand in under a fifth.`,
      evidence: ["seo.ai.lost_questions"],
    });
  if (rdNet && rdNow)
    findings.push({
      title: "Authority gained", kind: "win", confidence: "low", action: "", horizon: "now",
      body: `The site ended the period with ${rdNow} referring domains, a net gain of ${rdNet}. These are a third-party index's estimates.`,
      evidence: ["seo.ref_domains", "seo.ref_domains.net"],
    });
  if (shipped && rose)
    findings.push({
      title: "Work shipped and what followed", kind: "win", confidence: "low", action: "", horizon: "now",
      body: sentence(`${shipped} SEO work items shipped in the period.`, `${rose} of the items with enough data saw their page gain clicks faster than the rest of the site in the four weeks after.`, "The timing fits; it does not prove the work caused the gain."),
      evidence: ["seo.work.shipped", "seo.work.rose"],
    });
  if (msN && !findings.length) headline = headline || `The period holds ${msN} dated milestones.`;

  return { facts, rules: { headline: headline || "Organic search data is stored for this period, but too little to state a headline.", findings }, allow: [], gaps: a.gaps };
}
