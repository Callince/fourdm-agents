import "server-only";
import { tx } from "@/server/db";
import { currencyOf } from "@/server/campaigns";
import { addDays, daysIn, ratio, type LensRow } from "@/lib/measure";
import { money, num } from "@/lib/utils";
import { platformLabel } from "@/components/measure/perf/shared";
import type { CardDetail, DetailGroup, DetailPoint, DetailRow, DetailTable, DetailUnit } from "@/components/measure/detail-types";
import type { Scope } from "./period";
import { IN_SIDES, SIDE, sides } from "./site/common";

/**
 * The figures behind one headline card: how it is worked out, day by day where that is honest, and what it is made of.
 * Every builder reads the same module result the card itself reads (cached where the module caches), so the two agree.
 * Nothing is computed by Python here beyond what the card's own page already runs.
 */
type Part = Pick<CardDetail, "how" | "href" | "series" | "tables"> & { currency?: string; gaps?: string[] };
const TOP = 10;
/** The largest rows first (missing last), cut to TOP; `more` says how many were left out. */
function top(t: Omit<DetailTable, "more">, by: (r: DetailRow) => number | null = (r) => r.now): DetailTable {
  const rows = [...t.rows].sort((a, b) => (by(b) ?? -Infinity) - (by(a) ?? -Infinity));
  return { ...t, rows: rows.slice(0, TOP), more: Math.max(0, rows.length - TOP) };
}
const table = (title: string, unit: DetailUnit, good: DetailTable["good"], rows: DetailRow[], note?: string): DetailTable => ({ title, unit, good, rows, note });

// ───────────── campaigns & spend ─────────────
const PERF: Record<string, { unit: DetailUnit; good: DetailTable["good"]; how: string }> = {
  spend: { unit: "money", good: "none", how: "The sum of what each ad platform charged on every day of the period, in the brief's currency." },
  impressions: { unit: "int", good: "up", how: "How many times the ads were shown, added up from the platforms' daily rows." },
  clicks: { unit: "int", good: "up", how: "Clicks the platforms counted on the ads, added up from their daily rows." },
  ctr: { unit: "pct", good: "up", how: "Clicks ÷ impressions." },
  conversions: { unit: "int", good: "up", how: "Conversions as each platform reports them, added up from its daily rows." },
  cpa: { unit: "money", good: "down", how: "Spend ÷ conversions." },
  roas: { unit: "x", good: "up", how: "Revenue the platforms report ÷ spend." },
};
async function perf(s: Scope, name: string): Promise<Part> {
  if (name === "reach") return perfReach(s);
  const { lensRows } = await import("./perf/lens");
  const { dailySeries } = await import("./perf/summary");
  const m = PERF[name], cur = currencyOf(s.campaign), k = name as keyof LensRow;
  const additive = m.unit !== "pct" && name !== "cpa" && name !== "roas";
  const cut = async (lens: "platform" | "campaign" | "funnel_stage", title: string) => {
    const [a, b] = await Promise.all([lensRows(s, { lens, limit: 2000 }), s.compare ? lensRows(s, { lens, period: s.compare, limit: 2000 }) : null]);
    const was = new Map((b?.rows ?? []).map((r) => [r.key, r]));
    const compared = !!b && b.coverage.days_with_data > 0;
    const spend = new Map<DetailRow, number>();
    const rows = a.rows.map((r) => {
      const p = was.get(r.key);
      const row: DetailRow = {
        label: r.label, now: r[k] as number | null, before: !compared ? null : p ? (p[k] as number | null) : additive ? 0 : null,
        sub: [lens === "campaign" ? platformLabel(r.key.split("::")[0]) : "", additive ? "" : `${money(r.spend, cur, true)} spent`].filter(Boolean).join(" · ") || undefined,
      };
      spend.set(row, r.spend);
      return row;
    });
    // A ratio is listed by money behind it: the best CTR on ₹200 of spend says nothing.
    return top(table(title, m.unit, m.good, rows, additive ? undefined : "Largest spend first."), additive ? undefined : (r) => spend.get(r) ?? 0);
  };
  const [platform, campaign, stage, days, prev] = await Promise.all([
    cut("platform", "By platform"), cut("campaign", "By campaign"), cut("funnel_stage", "By funnel stage"),
    name === "roas" ? null : dailySeries(s, s.period), name === "roas" || !s.compare ? null : dailySeries(s, s.compare),
  ]);
  type Day = NonNullable<typeof days>["days"][number];
  const at = (d: Day | undefined) => (!d ? null : name === "ctr" ? ratio(d.clicks, d.impressions) : name === "cpa" ? ratio(d.spend, d.conversions) : d[name as "spend"]);
  return {
    how: m.how, href: "/performance", tables: [platform, campaign, stage],
    series: days ? { title: "Day by day", unit: m.unit, points: days.days.map((d, i) => ({ date: d.date, now: at(d), prev: at(prev?.days[i]) })) } : null,
  };
}
async function perfReach(s: Scope): Promise<Part> {
  const { reachFor } = await import("./perf/reach");
  const [r, rows] = await Promise.all([reachFor(s, s.period), tx([s.tenantId], (q) => q.q<{ platform: string; now: number | null; a: string; b: string }>(
    `select distinct on (r.platform) r.platform, r.reach::float8 "now", to_char(r.period_start, 'YYYY-MM-DD') a, to_char(r.period_end, 'YYYY-MM-DD') b from ad_reach r
      where r.tenant_id = $1 and r.level = 'account' and r.reach > 0 and r.period_start >= $2::date and r.period_end <= $3::date
        and r.platform in (select distinct platform from dim_entity where campaign_id = $4 and level = 'campaign')
      order by r.platform, (r.period_start = $2::date and r.period_end = $3::date) desc, r.reach desc`, [s.tenantId, s.period.from, s.period.to, s.campaignId]))]);
  return {
    how: `Different people who saw an ad. ${r.note ?? "The platform reported it for exactly these dates."}`, href: "/performance", series: null,
    tables: [top(table("Largest reach each platform reported", "int", "up", rows.map((x) => ({ label: platformLabel(x.platform), sub: `${x.a} to ${x.b}`, now: x.now })), "People on two platforms cannot be told apart, so these rows do not add up."))],
  };
}

// ───────────── funnel fill ─────────────
async function funnel(s: Scope, name: string): Promise<Part> {
  const f = await (await import("./funnel")).funnelDetail(s);
  const seg = (title: string, unit: DetailUnit, good: DetailTable["good"], now: (x: (typeof f.segments)[number]) => number | null, before?: (x: (typeof f.segments)[number]) => number | null) =>
    top(table(title, unit, good, f.segments.map((x) => ({ label: x.name, sub: [platformLabel(x.platform), f.stages.find((y) => y.stage === x.funnel_stage)?.label].filter(Boolean).join(" · "), now: now(x), before: before?.(x) }))));
  const stages = (unit: DetailUnit, now: (x: (typeof f.stages)[number]) => number | null): DetailTable =>
    table("By funnel stage", unit, "up", f.stages.map((x) => ({ label: x.label, now: now(x) })));
  const base = { href: "/funnel", series: null };
  switch (name) {
    case "reach": return { ...base, how: "Different people reached in the planned segments. Reach is never added up, so a figure marked ≥ or Estimated is a floor.", tables: [seg("By planned segment", "int", "up", (x) => x.reached.value, (x) => x.before?.reached.value ?? null), stages("int", (x) => x.reached.value)] };
    case "available": return { ...base, how: "How many people exist in the audiences the plan targets, as entered in the plan.", tables: [seg("By planned segment", "int", "none", (x) => x.available.value), stages("int", (x) => x.available)] };
    case "fill": return { ...base, how: "People reached ÷ the audience available in the plan.", tables: [seg("By planned segment", "pct", "up", (x) => x.fill, (x) => x.before?.fill ?? null), stages("pct", (x) => x.fill)] };
    case "frequency": return { ...base, how: "Impressions ÷ people reached. Where reach is a floor, this is at most.", tables: [seg("By planned segment", "num", "none", (x) => x.frequency), stages("num", (x) => x.frequency)] };
    case "cpr": return { ...base, how: "Spend ÷ people reached × 1,000. Where reach is a floor, this is at most.", tables: [seg("By planned segment", "money", "down", (x) => x.cost_per_1000_reached)] };
    default: return { ...base, how: "Spend on campaigns that match none of the plan's segments ÷ all spend.", tables: [top(table("Campaigns outside the plan", "money", "none", f.unplanned.rows.map((x) => ({ label: x.campaign, sub: platformLabel(x.platform), now: x.spend })))) ] };
  }
}

// ───────────── narratives ─────────────
async function narratives(s: Scope, name: string): Promise<Part> {
  const b = await (await import("./narratives")).narrativeBoard(s);
  const { VERDICTS } = await import("@/lib/measure");
  const base = { href: "/narratives", series: null };
  const spend = top(table("Spend by narrative", "money", "none", b.themes.map((t) => ({ label: t.label, sub: `${VERDICTS[t.verdict].label} · ${t.ads} ${t.ads === 1 ? "ad" : "ads"}`, now: t.spend }))));
  if (name === "in_play") return { ...base, how: "How many different messages the ads that ran in the period were built on.", tables: [spend] };
  if (name === "working") return { ...base, how: "The share of spend behind narratives that beat the others on the same platform and funnel stage.", tables: [spend] };
  if (name === "best_lift") return {
    ...base, how: "How far each narrative sits above or below the other narratives on the same platform, on the measure that decides for its funnel stage.",
    tables: [top(table("Against the rest of the platform", "pct", "none", b.themes.flatMap((t) => t.platforms.filter((c) => c.lead?.delta != null).map((c) => ({ label: t.label, sub: `${platformLabel(c.platform)} · ${c.lead!.label} · ${VERDICTS[c.verdict].label}`, now: c.lead!.delta })))))],
  };
  const F = { fatiguing: "Wearing out", steady: "Steady", improving: "Improving", thin: "Too little data" };
  return {
    ...base, how: "A narrative is wearing out when its weekly click-through rate keeps falling over the period.",
    tables: [table("Change in weekly CTR over the period", "pct", "up", b.themes.filter((t) => t.fatigue).map((t) => ({ label: t.label, sub: F[t.fatigue!.status], now: t.fatigue!.change })).sort((x, y) => (x.now ?? Infinity) - (y.now ?? Infinity)))],
  };
}

// ───────────── website ─────────────
type G = { sessions: number; engaged: number; key_events: number; views: number; users: number; secs: number };
const SUMS = "sum(sessions)::float8 sessions, sum(engaged_sessions)::float8 engaged, sum(key_events)::float8 key_events, sum(views)::float8 views, sum(users)::float8 users, sum(engagement_seconds)::float8 secs";
const SITE: Record<string, { unit: DetailUnit; how: string; f: (g: G) => number | null }> = {
  sessions: { unit: "int", how: "Visits to the site, as GA4 counts them.", f: (g) => g.sessions },
  users: { unit: "int", how: "GA4's daily users added up. Someone who came on two days counts twice, so this is a ceiling.", f: (g) => g.users },
  engaged: { unit: "pct", how: "Engaged sessions ÷ sessions. GA4 calls a session engaged when it lasts over 10 seconds, has a key event or sees two pages.", f: (g) => ratio(g.engaged, g.sessions) },
  key: { unit: "pct", how: "Key events ÷ sessions.", f: (g) => ratio(g.key_events, g.sessions) },
  pps: { unit: "num", how: "Page views ÷ sessions.", f: (g) => ratio(g.views, g.sessions) },
  engagement_time: { unit: "secs", how: "Time the page was in front of the visitor ÷ sessions.", f: (g) => ratio(g.secs, g.sessions) },
};
async function site(s: Scope, name: string): Promise<Part> {
  if (name === "returning") return returning(s);
  const m = SITE[name], additive = m.unit === "int";
  const by = (col: "channel" | "device" | "landing_page") => tx([s.tenantId], (q) => q.q<G & { side: string; k: string }>(
    `select ${SIDE} side, coalesce(${col}, '') k, ${SUMS} from ga4_rows where tenant_id = $1 and ${IN_SIDES} group by 1, 2`, sides(s)));
  const [channel, device, page, days] = await Promise.all([by("channel"), by("device"), by("landing_page"), tx([s.tenantId], (q) => q.q<G & { d: string }>(
    `select to_char(date, 'YYYY-MM-DD') d, ${SUMS} from ga4_rows where tenant_id = $1 and ${IN_SIDES} group by 1`, sides(s)))]);
  const cut = (title: string, rows: (G & { side: string; k: string })[]) => {
    const was = new Map(rows.filter((r) => r.side === "before").map((r) => [r.k, r])), n = new Map<DetailRow, number>();
    const out = rows.filter((r) => r.side === "now").map((r) => {
      const p = was.get(r.k);
      const row: DetailRow = { label: r.k || "Not set", now: m.f(r), before: !was.size ? null : p ? m.f(p) : additive ? 0 : null, sub: additive ? undefined : `${num(r.sessions, "int", { short: true })} sessions` };
      n.set(row, r.sessions);
      return row;
    });
    return top(table(title, m.unit, "up", out, additive ? undefined : "Most sessions first."), additive ? undefined : (r) => n.get(r) ?? 0);
  };
  const on = new Map(days.map((d) => [d.d, m.f(d)]));
  const points: DetailPoint[] = Array.from({ length: daysIn(s.period) }, (_, i) => {
    const date = addDays(s.period.from, i);
    return { date, now: on.get(date) ?? null, prev: s.compare ? on.get(addDays(s.compare.from, i)) ?? null : null };
  });
  return { how: m.how, href: "/journeys", series: { title: "Day by day", unit: m.unit, points }, tables: [cut("By channel", channel), cut("By landing page", page), cut("By device", device)] };
}
async function returning(s: Scope): Promise<Part> {
  const b = await (await import("./site/behaviour")).behaviour(s);
  return {
    how: "Sessions from people who had been on the site before ÷ all sessions. GA4 gives this by calendar month.", href: "/journeys", series: null,
    tables: [
      table("New and returning visitors", "int", "none", b.by_new_returning.map((r) => ({ label: r.label, now: r.sessions, sub: r.share == null ? undefined : `${num(r.share, "pct")} of sessions` }))),
      table("Do they engage?", "pct", "up", b.by_new_returning.map((r) => ({ label: r.label, sub: "engaged sessions", now: r.engaged_rate.value }))),
    ],
  };
}

// ───────────── segments ─────────────
async function segments(s: Scope, name: string): Promise<Part> {
  const r = (await (await import("./segments")).storedFit(s))?.result;
  const base = { href: "/segments", series: null };
  if (!r?.fitted) return { ...base, how: "Segments group visits by behaviour.", tables: [], gaps: ["Segments have not been fitted for this period yet."] };
  const tier = name === "high_intent_share" ? "high_intent" : name === "cold_share" ? "cold" : null;
  const list = r.segments.filter((g) => !tier || g.tier === tier);
  const of = `${r.overall?.size_unit ?? "sessions"}`;
  const share = top(table(`Share of ${of}`, "pct", tier === "cold" ? "down" : "none", list.map((g) => ({ label: g.name, sub: `${num(g.size, "int", { short: true })} ${of}`, now: g.share, before: g.trend?.share_before }))));
  const rate = top(table("Key-event rate by segment", "pct", "up", list.map((g) => ({ label: g.name, sub: `${num(g.size, "int", { short: true })} ${of}`, now: g.key_event_rate, before: g.trend?.rate_before }))));
  if (name === "stability") return { ...base, how: "How often the same visits land in the same segment when the data is resampled: 1 is always.", tables: [top(table("Stability by segment", "num", "none", list.map((g) => ({ label: g.name, sub: g.stability_verdict, now: g.stability }))))] };
  if (name === "key_event_rate" || name === "best_segment_rate") return { ...base, how: "Visits with a key event ÷ all visits, in each segment.", tables: [rate, share] };
  return { ...base, how: tier ? "The segments in this group, added together." : "Groups of visits that behave alike, found in the period's website data.", tables: [share, rate] };
}

// ───────────── brand connect ─────────────
async function brand(s: Scope, name: string): Promise<Part> {
  const [b, h] = await Promise.all([(await import("./brand")).brandScore(s), (await import("./brand/history")).brandHistory(s).catch(() => null)]);
  const whole = name === "brand_connect";
  const pick = (p: NonNullable<typeof h>["points"][number]) => (whole ? p.score : p.pillars[name] ?? null);
  const points = (h?.points ?? []).filter((p) => p.to >= s.period.from && p.to <= s.period.to).map((p) => ({ date: p.to, now: pick(p) })).filter((p) => p.now != null);
  const series = points.length > 1 ? { title: "Score over time (28 days ending each date)", unit: "score" as const, points } : null;
  const was = new Map((b.compare?.pillars ?? []).map((p) => [p.key, p]));
  if (whole) return {
    how: "The weighted average of the pillars below, each scored from 0 to 100. A pillar that could not be measured is left out, never scored as zero.", href: "/brand", series,
    tables: [
      table("Pillars", "score", "up", b.period.pillars.map((p) => ({ label: p.label, sub: p.score == null ? p.reason ?? "Not measured" : `${num(p.weight, "pct")} of the score`, now: p.score, before: was.get(p.key)?.score }))),
      ...(b.moved ? [table("What moved the score", "score", "none", b.moved.steps.map((x) => ({ label: x.label, now: x.contribution, text: `${x.contribution > 0 ? "+" : ""}${num(x.contribution, "score")} points` })))] : []),
    ],
  };
  const p = b.period.pillars.find((x) => x.key === name), old = new Map((was.get(name)?.signals ?? []).map((x) => [x.key, x]));
  return {
    how: "The signals below, each scored from 0 to 100 against set limits and the brand's own history.", href: "/brand", series,
    tables: p ? [table("Signals", "score", "up", p.signals.map((x) => ({ label: x.label, sub: x.value == null ? x.note || "Not measured" : `measured ${x.display}`, now: x.score, before: old.get(x.key)?.score })))] : [],
    gaps: p?.reason ? [p.reason] : [],
  };
}

// ───────────── organic search ─────────────
async function seo(s: Scope, name: string): Promise<Part> {
  const { brandPattern, demoFilter, seoAchievements } = await import("./seo");
  const a = await seoAchievements(s);
  const V = a.visibility, R = a.rankings, T = a.traffic_value, U = a.authority, base = { href: "/seo", series: null as Part["series"] };
  const gsc = (col: "query" | "page", metric: "clicks" | "impressions", nonBrand: boolean) => tx([s.tenantId], (q) => q.q<{ k: string; now: number; before: number }>(
    `select ${col} k, coalesce(sum(${metric}) filter (where date between $2::date and $3::date), 0)::float8 "now", coalesce(sum(${metric}) filter (where date between $4::date and $5::date), 0)::float8 "before"
       from gsc_rows where tenant_id = $1 and ${demoFilter(s.campaign)} and search_type = 'web' and ${col} <> '' and ${IN_SIDES} ${nonBrand ? "and query <> '' and lower(query) !~ $6" : ""}
      group by 1 having sum(${metric}) filter (where date between $2::date and $3::date) > 0 order by 2 desc limit ${TOP}`, nonBrand ? [...sides(s), brandPattern(s.campaign)] : sides(s)));
  const rows = (x: { k: string; now: number; before: number }[]): DetailRow[] => {
    const compared = !!s.compare && x.some((r) => r.before > 0);
    return x.map((r) => ({ label: r.k.replace(/^https?:\/\/[^/]+/i, "") || "/", now: r.now, before: compared ? r.before : null }));
  };
  const RARE = "Google hides rare searches, so these rows add up to less than the card.";
  if (name === "nb_clicks" || name === "impr") {
    const nb = name === "nb_clicks", metric = nb ? "clicks" : "impressions";
    const [q, p] = await Promise.all([gsc("query", metric, nb), gsc("page", metric, nb)]);
    return {
      ...base, how: nb ? "Clicks from Google searches that do not contain the brand's name." : "How many times the site appeared in Google's results.",
      series: V.series.length ? { title: "Day by day", unit: "int", points: V.series.map((d) => ({ date: d.date, now: nb ? d.non_brand_clicks : d.impressions, prev: nb ? d.cmp_non_brand_clicks : d.cmp_impressions })) } : null,
      tables: [table("Top searches", "int", "up", rows(q), RARE), table("Top pages", "int", "up", rows(p), nb ? RARE : undefined)],
    };
  }
  if (name === "page1") {
    const on = R.available ? R.rows.filter((r) => r.after != null && r.after <= 10).sort((x, y) => x.after! - y.after!) : [];
    return {
      ...base, how: `${R.implicit ? "Top Search Console queries" : "Tracked keywords"} in positions 1 to 10 at the end of the period, against its start.`,
      tables: [
        { ...table("Position at the end of the period", "score", "down", on.slice(0, TOP * 2).map((r) => ({ label: r.keyword, sub: r.cluster || undefined, now: r.after, before: r.before })), "1 is the top result."), more: Math.max(0, on.length - TOP * 2) },
        top(table("On page one, by topic", "int", "up", (R.clusters ?? []).map((c) => ({ label: c.cluster, sub: `${c.keywords} keywords`, now: c.top10_end, before: c.top10_start })))),
      ],
    };
  }
  if (name === "org_key") {
    const p = await tx([s.tenantId], (q) => q.q<{ k: string; now: number; before: number }>(
      `select coalesce(nullif(landing_page, ''), 'Not set') k, coalesce(sum(key_events) filter (where date between $2::date and $3::date), 0)::float8 "now", coalesce(sum(key_events) filter (where date between $4::date and $5::date), 0)::float8 "before"
         from ga4_rows where tenant_id = $1 and ${demoFilter(s.campaign)} and channel = 'Organic Search' and ${IN_SIDES} group by 1 having sum(key_events) filter (where date between $2::date and $3::date) > 0 order by 2 desc limit ${TOP}`, sides(s)));
    return { ...base, how: "Key events GA4 recorded in sessions that came from organic search.", series: T.series.length ? { title: "Day by day", unit: "int", points: T.series.map((d) => ({ date: d.date, now: d.key_events })) } : null, tables: [table("By landing page", "int", "up", rows(p))] };
  }
  if (name === "media") return {
    ...base, currency: T.media_value.currency, how: "What the non-brand clicks would have cost as Google Ads clicks, at the prices the brand itself paid. An estimate.",
    tables: [table("Most valuable searches", "money", "up", (T.media_value.top ?? []).map((x) => ({ label: x.query, sub: `${num(x.clicks, "int", { short: true })} clicks at ${money(x.cpc, T.media_value.currency)}`, now: x.value })))], gaps: T.media_value.gap ? [T.media_value.gap] : [],
  };
  return {
    ...base, how: "Websites that link to the brand's site, from a third-party link index: the count at the end of the period minus the start.",
    series: U.series?.length > 1 ? { title: "Referring domains", unit: "int", points: U.series.map((x) => ({ date: x.date, now: x.ref_domains })) } : null,
    tables: U.available ? [table("Links", "int", "up", [{ label: "Referring domains", now: U.ref_domains.now, before: U.ref_domains.before }, { label: "Backlinks", now: U.backlinks.now, before: U.backlinks.before }])] : [], gaps: U.available ? [] : U.gaps.slice(0, 1),
  };
}

const BUILD: Record<DetailGroup, (s: Scope, name: string) => Promise<Part>> = { perf, funnel, narratives, site, segments, brand, seo };

export async function cardDetail(s: Scope, group: DetailGroup, name: string): Promise<CardDetail> {
  const p = await BUILD[group](s, name);
  return {
    key: `${group}.${name}`, currency: currencyOf(s.campaign), gaps: [], ...p, period: s.period, compare: s.compare,
    // a series with nothing in it is not a chart; a row that was not measured says so in the table
    series: p.series?.points.some((x) => x.now != null) ? p.series : null, tables: p.tables.filter((t) => t.rows.length > 0),
  };
}
