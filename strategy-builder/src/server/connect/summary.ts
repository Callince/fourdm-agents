import type { Block } from "@/lib/strategy";
import type { FirstPartySummary, Source, SourceKind } from "./catalog";

/**
 * Pure: the Windsor requests each kind of source makes, and how their rows become the stored summary the agents read.
 * No network and no database here, so every number can be checked from fixed rows.
 *
 * Two windows: the TREND (from the first day of the month a year before the latest day, by month) and the RECENT
 * period (the last 90 days). Recent totals are summed from the same daily rows as the trend, so the two always agree.
 * A metric Windsor did not supply is null — missing, never zero.
 */

export type Row = Record<string, unknown>;
export type Win = { from: string; to: string };
export type Part = { name: string; fields: string[]; window: "trend" | "recent" };
export type Fetched = Record<string, { rows: Row[]; missing: string[] }>;

export const PARTS: Record<Exclude<SourceKind, "social">, Part[]> = {
  analytics: [
    { name: "months", window: "trend", fields: ["account_id", "date", "sessions", "totalusers", "engaged_sessions", "conversions", "purchase_revenue"] },
    { name: "channels", window: "recent", fields: ["account_id", "session_default_channel_group", "sessions", "engaged_sessions", "conversions", "purchase_revenue"] },
    { name: "pages", window: "recent", fields: ["account_id", "landing_page", "sessions", "engaged_sessions", "conversions"] },
    { name: "devices", window: "recent", fields: ["account_id", "devicecategory", "sessions", "conversions"] },
  ],
  search: [
    { name: "months", window: "trend", fields: ["account_id", "date", "clicks", "impressions", "position"] },
    { name: "queries", window: "recent", fields: ["account_id", "query", "clicks", "impressions", "position"] },
    { name: "pages", window: "recent", fields: ["account_id", "page", "clicks", "impressions", "position"] },
  ],
  ads: [
    { name: "months", window: "trend", fields: ["account_id", "date", "spend", "impressions", "clicks", "conversions"] },
    { name: "campaigns", window: "recent", fields: ["account_id", "campaign", "spend", "impressions", "clicks", "conversions"] },
  ],
};

/**
 * The brand's own social pages, per Windsor connector (fields as in gather/windsor.ts, checked against Windsor's
 * catalogue and a live read). `posts` carries each post's lifetime counts as Windsor reports them at the pull; the post
 * is counted in the month it was published. `profile` is read by day and the newest day's follower count is kept.
 * A metric the connector does not offer is left out of the summary — not shown as missing.
 */
type SocialMetric = "likes" | "comments" | "shares" | "views";
export type SocialSpec = { posts: string[]; profile: string[]; followers: string[]; id: string; date: string; text: string; type: string | null; url: (r: Row) => string; metrics: Partial<Record<SocialMetric, string>> };
export const SOCIAL: Record<string, SocialSpec> = {
  instagram: { id: "media_id", date: "timestamp", text: "media_caption", type: "media_type", url: (r) => String(r.media_permalink ?? ""),
    posts: ["account_id", "media_id", "media_permalink", "media_caption", "timestamp", "media_like_count", "media_comments_count", "media_type"],
    profile: ["account_id", "date", "username", "followers_count", "media_count"], followers: ["followers_count"],
    metrics: { likes: "media_like_count", comments: "media_comments_count" } },
  facebook_organic: { id: "post_id", date: "post_created_time", text: "post_message", type: null, url: (r) => `https://www.facebook.com/${String(r.post_id ?? "")}`,
    posts: ["account_id", "post_id", "post_message", "post_created_time", "post_reactions_like_total", "post_comments_total", "post_activity_by_action_type_share", "post_video_views"],
    profile: ["account_id", "date", "page_name", "page_fans", "page_follows"], followers: ["page_follows", "page_fans"],
    metrics: { likes: "post_reactions_like_total", comments: "post_comments_total", shares: "post_activity_by_action_type_share", views: "post_video_views" } },
  youtube: { id: "video", date: "published_at", text: "video_title", type: null, url: (r) => `https://www.youtube.com/watch?v=${String(r.video ?? "")}`,
    posts: ["account_id", "video", "video_title", "published_at", "views", "likes", "comments", "shares"],
    profile: ["account_id", "date", "channel_title", "subscriber_count"], followers: ["subscriber_count"],
    metrics: { likes: "likes", comments: "comments", shares: "shares", views: "views" } },
};

/** The requests one source makes. The first part is the one a summary cannot be made without. */
export function partsFor(s: Source): Part[] {
  if (s.kind !== "social") return PARTS[s.kind];
  const x = SOCIAL[s.connector];
  return [{ name: "posts", window: "trend", fields: x.posts }, { name: "profile", window: "recent", fields: x.profile }];
}

/** Raw post rows → one row per post {account_id, date, id, url, text, type, likes, …}, published inside the window. */
function socialPosts(x: SocialSpec, p: { rows: Row[]; missing: string[] }, w: Win): { rows: Row[]; missing: string[]; offered: SocialMetric[] } {
  const offered = Object.keys(x.metrics) as SocialMetric[];
  const by = new Map<string, Row>();
  for (const r of p.rows) {
    const id = String(r[x.id] ?? "").trim(), date = String(r[x.date] ?? "").slice(0, 10);
    if (!id || !/^\d{4}-\d{2}-\d{2}$/.test(date) || date < w.from || date > w.to) continue;
    const row: Row = { account_id: r.account_id, date, id, url: x.url(r), text: String(r[x.text] ?? "").replace(/\s+/g, " ").trim(), type: x.type ? String(r[x.type] ?? "").toLowerCase() || null : null };
    for (const m of offered) row[m] = r[x.metrics[m]!];
    // The same post on several rows (one per day of the window): keep its highest reading.
    const prev = by.get(id);
    if (prev) for (const m of offered) row[m] = Math.max(num(prev[m]), num(row[m]));
    by.set(id, row);
  }
  return { rows: [...by.values()], missing: offered.filter((m) => p.missing.includes(x.metrics[m]!)), offered };
}

const DAY = 864e5;
const iso = (t: number) => new Date(t).toISOString().slice(0, 10);
export const RECENT_DAYS = 90;

/** The two windows, ending on `end` (yesterday when pulled). */
export function windowsFor(end: string): { trend: Win; recent: Win } {
  const e = new Date(`${end}T00:00:00Z`);
  const trendFrom = new Date(Date.UTC(e.getUTCFullYear() - 1, e.getUTCMonth(), 1));
  return { trend: { from: iso(+trendFrom), to: end }, recent: { from: iso(+e - (RECENT_DAYS - 1) * DAY), to: end } };
}

const num = (v: unknown) => { const n = typeof v === "number" ? v : Number(String(v ?? "").replace(/,/g, "")); return isFinite(n) ? n : 0; };
const r2 = (n: number) => Math.round(n * 100) / 100;
const r4 = (n: number) => Math.round(n * 10000) / 10000;
const div = (a: number | null, b: number | null) => (a == null || b == null || !b ? null : a / b);
/** Did the source supply this field? (No rows at all means nothing happened, which is zero — not missing.) */
const has = (rows: Row[], f: string, missing: string[]) => !missing.includes(f) && (!rows.length || rows.some((r) => r[f] != null && r[f] !== ""));
const sum = (rows: Row[], f: string, missing: string[]) => (has(rows, f, missing) ? rows.reduce((s, r) => s + num(r[f]), 0) : null);
const pctS = (v: number | null) => (v == null ? null : `${(v * 100).toFixed(1)}%`);
const intOf = (v: number | null) => (v == null ? null : Math.round(v));
const dateOf = (r: Row) => String(r.date ?? "").slice(0, 10);

/** Group rows by a dimension and sum the listed metrics (position is carried impression-weighted, in `_wpos`). */
function groupBy(rows: Row[], dim: (r: Row) => string, metrics: string[]): Map<string, Record<string, number>> {
  const out = new Map<string, Record<string, number>>();
  const weighted = metrics.includes("position") && metrics.includes("impressions");
  for (const r of rows) {
    const k = dim(r);
    const g = out.get(k) ?? Object.fromEntries(metrics.map((m) => [m, 0]));
    for (const m of metrics) if (m !== "position") g[m] += num(r[m]);
    if (weighted) g._wpos = (g._wpos ?? 0) + num(r.position) * num(r.impressions);
    out.set(k, g);
  }
  return out;
}
/** Impression-weighted average position of a group. */
const posOf = (g: Record<string, number>) => (g.impressions ? r2((g._wpos ?? 0) / g.impressions) : null);

/** Recent-period totals and the derived ratios, from daily rows. */
function totals(kind: SourceKind, rows: Row[], missing: string[], offered: string[] = []): Record<string, number | null> {
  if (kind === "social") {
    const t: Record<string, number | null> = { posts: rows.length };
    for (const m of offered) t[m] = intOf(sum(rows, m, missing));
    const inter = ["likes", "comments", "shares"].filter((m) => offered.includes(m) && t[m] != null);
    t.interactions_per_post = inter.length ? nr2(div(inter.reduce((s, m) => s + (t[m] ?? 0), 0), rows.length)) : null;
    return t;
  }
  if (kind === "analytics") {
    const sessions = sum(rows, "sessions", missing), engaged = sum(rows, "engaged_sessions", missing), conv = sum(rows, "conversions", missing);
    return { sessions: intOf(sessions), users: intOf(sum(rows, "totalusers", missing)), engaged_sessions: intOf(engaged), engagement_rate: nr4(div(engaged, sessions)),
      conversions: intOf(conv), conversion_rate: nr4(div(conv, sessions)), revenue: nr2(sum(rows, "purchase_revenue", missing)) };
  }
  if (kind === "search") {
    const clicks = sum(rows, "clicks", missing), impr = sum(rows, "impressions", missing);
    const wpos = has(rows, "position", missing) ? rows.reduce((s, r) => s + num(r.position) * num(r.impressions), 0) : null;
    return { clicks: intOf(clicks), impressions: intOf(impr), ctr: nr4(div(clicks, impr)), position: nr2(div(wpos, impr)) };
  }
  const spend = sum(rows, "spend", missing), impr = sum(rows, "impressions", missing), clicks = sum(rows, "clicks", missing), conv = sum(rows, "conversions", missing);
  return { spend: nr2(spend), impressions: intOf(impr), clicks: intOf(clicks), ctr: nr4(div(clicks, impr)), cpc: nr2(div(spend, clicks)), cpm: nr2(div(spend == null ? null : spend * 1000, impr)),
    conversions: conv == null ? null : r2(conv), cost_per_conversion: nr2(div(spend, conv)) };
}
const nr2 = (v: number | null) => (v == null ? null : r2(v));
const nr4 = (v: number | null) => (v == null ? null : r4(v));

/** The brand's own name in a query: any brief brand name of three letters or more, with or without its spaces. */
export function isBrandQuery(q: string, terms: string[]): boolean {
  const s = q.toLowerCase(), squashed = s.replace(/\s+/g, "");
  return terms.some((t) => t.length >= 3 && (s.includes(t) || squashed.includes(t.replace(/\s+/g, ""))));
}

export type SummaryInput = { source: Source; fetched: Fetched; accounts: { id: string; name: string }[]; trend: Win; recent: Win; brandTerms: string[]; pulledAt: string; notes?: string[] };

export function summarise(i: SummaryInput): FirstPartySummary {
  const { source: s, fetched: f } = i;
  const notes = [...(i.notes ?? [])];
  const part = (name: string) => f[name] ?? { rows: [], missing: [] };
  const social = s.kind === "social" ? socialPosts(SOCIAL[s.connector], part("posts"), i.trend) : null;
  const months = social ?? part("months");
  const tot = (rows: Row[]) => totals(s.kind, rows, months.missing, social?.offered);
  const daily = months.rows.filter((r) => dateOf(r));
  const inRecent = daily.filter((r) => dateOf(r) >= i.recent.from && dateOf(r) <= i.recent.to);
  const nameOf = (id: unknown) => i.accounts.find((a) => a.id === String(id ?? "") || a.id.toLowerCase().replace(/^sc-domain:|^properties\//, "") === String(id ?? "").toLowerCase())?.name ?? String(id ?? "");
  // Social: the newest follower count of each account (followers are a level, never a sum over days).
  const followers = new Map<string, number>();
  if (social) {
    const x = SOCIAL[s.connector], newest = new Map<string, string>();
    for (const r of part("profile").rows) {
      const v = x.followers.map((f) => r[f]).find((y) => y != null && y !== "");
      if (v == null) continue;
      const k = nameOf(r.account_id), d = dateOf(r);
      if (!newest.has(k) || d >= newest.get(k)!) { newest.set(k, d); followers.set(k, num(v)); }
    }
  }
  const recent = social ? { followers: followers.size ? [...followers.values()].reduce((a, b) => a + b, 0) : null, ...tot(inRecent) } : tot(inRecent);
  const byMonth = new Map<string, Row[]>();
  // Social: a month without a post is a month of zero posts, so every month of the window is listed.
  if (social) for (let d = new Date(`${i.trend.from.slice(0, 7)}-01T00:00:00Z`); iso(+d) <= i.trend.to; d = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1))) byMonth.set(iso(+d).slice(0, 7), []);
  for (const r of daily) { const m = dateOf(r).slice(0, 7); byMonth.set(m, [...(byMonth.get(m) ?? []), r]); }
  const monthRows = [...byMonth.keys()].sort().map((m) => ({ month: m, ...tot(byMonth.get(m)!) }));
  const lastMonth = i.trend.to.slice(0, 7);
  if (byMonth.has(lastMonth)) notes.push(`The newest month (${lastMonth}) is partial: it runs to ${i.trend.to}.`);
  const tables: FirstPartySummary["tables"] = [];

  if (s.kind === "analytics") {
    const ch = part("channels");
    const g = groupBy(ch.rows, (r) => String(r.session_default_channel_group || "(not set)"), ["sessions", "engaged_sessions", "conversions", "purchase_revenue"]);
    const total = [...g.values()].reduce((t, x) => t + x.sessions, 0);
    const miss = (fld: string) => !has(ch.rows, fld, ch.missing);
    tables.push({ title: `Sessions by channel, ${i.recent.from} → ${i.recent.to}`, columns: ["Channel", "Sessions", "Share of sessions", "Engagement rate", "Key events", "Key-event rate", "Revenue"],
      rows: [...g.entries()].sort((a, b) => b[1].sessions - a[1].sessions).slice(0, 12).map(([k, x]) => [k, Math.round(x.sessions), pctS(div(x.sessions, total)), miss("engaged_sessions") ? null : pctS(div(x.engaged_sessions, x.sessions)),
        miss("conversions") ? null : Math.round(x.conversions), miss("conversions") ? null : pctS(div(x.conversions, x.sessions)), miss("purchase_revenue") ? null : r2(x.purchase_revenue)]) });
    const pg = part("pages");
    const gp = groupBy(pg.rows, (r) => String(r.landing_page || "(not set)"), ["sessions", "engaged_sessions", "conversions"]);
    if (gp.size) tables.push({ title: `Top landing pages by sessions, ${i.recent.from} → ${i.recent.to}`, columns: ["Landing page", "Sessions", "Engagement rate", "Key events"],
      rows: [...gp.entries()].sort((a, b) => b[1].sessions - a[1].sessions).slice(0, 20).map(([k, x]) => [k.slice(0, 160), Math.round(x.sessions), has(pg.rows, "engaged_sessions", pg.missing) ? pctS(div(x.engaged_sessions, x.sessions)) : null, has(pg.rows, "conversions", pg.missing) ? Math.round(x.conversions) : null]) });
    const dv = part("devices");
    const gd = groupBy(dv.rows, (r) => String(r.devicecategory || "(not set)"), ["sessions", "conversions"]);
    const dt = [...gd.values()].reduce((t, x) => t + x.sessions, 0);
    if (gd.size) tables.push({ title: `Sessions by device, ${i.recent.from} → ${i.recent.to}`, columns: ["Device", "Sessions", "Share", "Key events"],
      rows: [...gd.entries()].sort((a, b) => b[1].sessions - a[1].sessions).map(([k, x]) => [k, Math.round(x.sessions), pctS(div(x.sessions, dt)), has(dv.rows, "conversions", dv.missing) ? Math.round(x.conversions) : null]) });
  } else if (s.kind === "search") {
    const q = part("queries");
    const gq = groupBy(q.rows, (r) => String(r.query ?? ""), ["clicks", "impressions", "position"]);
    gq.delete("");
    const qClicks = [...gq.values()].reduce((t, x) => t + x.clicks, 0);
    const brandClicks = [...gq.entries()].filter(([k]) => isBrandQuery(k, i.brandTerms)).reduce((t, [, x]) => t + x.clicks, 0);
    if (gq.size && i.brandTerms.length) recent.brand_click_share = nr4(div(brandClicks, qClicks));
    if (gq.size && recent.clicks) notes.push(`Query-level clicks add up to ${pctS(qClicks / recent.clicks)} of all search clicks — Google hides rare queries for privacy, so the query tables cover that share only.`);
    if (gq.size) tables.push({ title: `Top search queries by clicks, ${i.recent.from} → ${i.recent.to}`, columns: ["Query", "Clicks", "Impressions", "Click-through", "Avg position", "Brand name"],
      rows: [...gq.entries()].sort((a, b) => b[1].clicks - a[1].clicks || b[1].impressions - a[1].impressions).slice(0, 30).map(([k, x]) => [k.slice(0, 120), Math.round(x.clicks), Math.round(x.impressions), pctS(div(x.clicks, x.impressions)), posOf(x), isBrandQuery(k, i.brandTerms) ? "yes" : "no"]) });
    const nb = [...gq.entries()].filter(([k]) => !isBrandQuery(k, i.brandTerms) && k);
    const near = nb.map(([k, x]) => ({ k, x, p: posOf(x) ?? 0 })).filter((y) => y.p > 3 && y.p <= 20).sort((a, b) => b.x.impressions - a.x.impressions).slice(0, 15);
    if (near.length) tables.push({ title: "Non-brand queries ranking 4–20 with the most impressions (the nearest wins)", columns: ["Query", "Impressions", "Clicks", "Avg position"], rows: near.map((y) => [y.k.slice(0, 120), Math.round(y.x.impressions), Math.round(y.x.clicks), y.p]) });
    const pg = part("pages");
    const gp = groupBy(pg.rows, (r) => String(r.page ?? ""), ["clicks", "impressions", "position"]);
    gp.delete("");
    if (gp.size) tables.push({ title: `Top pages in search by clicks, ${i.recent.from} → ${i.recent.to}`, columns: ["Page", "Clicks", "Impressions", "Click-through", "Avg position"],
      rows: [...gp.entries()].sort((a, b) => b[1].clicks - a[1].clicks).slice(0, 20).map(([k, x]) => [k.slice(0, 160), Math.round(x.clicks), Math.round(x.impressions), pctS(div(x.clicks, x.impressions)), posOf(x)]) });
    notes.push("Search Console publishes with a delay of 2–3 days, so the newest days are empty.");
  } else if (social) {
    const m = social.offered, typed = social.rows.some((r) => r.type);
    const inter = (r: Row) => m.filter((k) => k !== "views").reduce((t, k) => t + num(r[k]), 0);
    const top = [...inRecent].sort((a, b) => inter(b) - inter(a) || num(b.views) - num(a.views)).slice(0, 15);
    if (top.length) tables.push({ title: `Best-performing posts by interactions, ${i.recent.from} → ${i.recent.to}`, columns: ["Date", "Post", ...(typed ? ["Format"] : []), ...m.map((k) => LABEL[k]), "Link"],
      rows: top.map((r) => [dateOf(r), String(r.text || "(no text)").slice(0, 140), ...(typed ? [r.type == null ? null : String(r.type)] : []), ...m.map((k) => (social.missing.includes(k) ? null : Math.round(num(r[k])))), String(r.url ?? "")]) });
    const formats = [...new Set(inRecent.map((r) => r.type).filter(Boolean).map(String))];
    if (formats.length > 1) tables.push({ title: `Posts by format, ${i.recent.from} → ${i.recent.to}`, columns: ["Format", "Posts", "Interactions per post"],
      rows: formats.map((f) => { const rows = inRecent.filter((r) => r.type === f); return [f, rows.length, r2(rows.reduce((t, r) => t + inter(r), 0) / rows.length)]; }).sort((a, b) => Number(b[1]) - Number(a[1])) });
    notes.push("Likes, comments, shares and views are each post's totals as Windsor.ai reported them on the day of the pull, counted in the month the post was published. Followers is the newest count Windsor.ai reported.");
  } else {
    const c = part("campaigns");
    const gc = groupBy(c.rows, (r) => String(r.campaign || "(no campaign name)"), ["spend", "impressions", "clicks", "conversions"]);
    const conv = has(c.rows, "conversions", c.missing);
    if (gc.size) tables.push({ title: `Campaigns by spend, ${i.recent.from} → ${i.recent.to}`, columns: ["Campaign", "Spend", "Impressions", "Clicks", "Click-through", "Cost per click", "Conversions", "Cost per conversion"],
      rows: [...gc.entries()].sort((a, b) => b[1].spend - a[1].spend).slice(0, 15).map(([k, x]) => [k.slice(0, 120), r2(x.spend), Math.round(x.impressions), Math.round(x.clicks), pctS(div(x.clicks, x.impressions)), nr2(div(x.spend, x.clicks)), conv ? r2(x.conversions) : null, conv ? nr2(div(x.spend, x.conversions)) : null]) });
    notes.push("Spend is in each ad account's own currency, as Windsor.ai reports it.");
  }

  // More than one account selected (a group brief): the recent totals of each, so the brands can be told apart.
  if (i.accounts.length > 1) {
    const byAcct = new Map<string, Row[]>();
    for (const r of inRecent) { const k = nameOf(r.account_id); byAcct.set(k, [...(byAcct.get(k) ?? []), r]); }
    const keys = Object.keys(recent).filter((k) => recent[k] != null && k !== "brand_click_share");
    if (social) for (const k of followers.keys()) if (!byAcct.has(k)) byAcct.set(k, []);
    if (byAcct.size) tables.push({ title: `By account, ${i.recent.from} → ${i.recent.to}`, columns: ["Account", ...keys.map((k) => LABEL[k] ?? k)],
      rows: [...byAcct.entries()].map(([k, rows]) => { const t: Record<string, number | null> = { ...tot(rows), ...(social ? { followers: followers.get(k) ?? null } : {}) }; return [k, ...keys.map((m) => fmtMetric(m, t[m]))]; }) });
  }
  for (const [name, p] of Object.entries(f)) if (p.missing.length) notes.push(`Windsor.ai did not supply ${p.missing.join(", ")} (${name}) — shown as missing, not zero.`);
  return { key: s.key, label: s.label, kind: s.kind, accounts: i.accounts.map((a) => a.name || a.id), pulled_at: i.pulledAt, trend_period: `${i.trend.from} → ${i.trend.to}`, recent_period: `${i.recent.from} → ${i.recent.to}`,
    recent, months: monthRows, tables, notes: [...new Set(notes)] };
}

export const LABEL: Record<string, string> = {
  sessions: "Sessions", users: "Users", engaged_sessions: "Engaged sessions", engagement_rate: "Engagement rate", conversions: "Conversions", conversion_rate: "Key-event rate", revenue: "Revenue",
  clicks: "Clicks", impressions: "Impressions", ctr: "Click-through", position: "Avg position", brand_click_share: "Brand-name share of query clicks",
  spend: "Spend", cpc: "Cost per click", cpm: "Cost per 1,000 impressions", cost_per_conversion: "Cost per conversion",
  followers: "Followers", posts: "Posts", likes: "Likes", comments: "Comments", shares: "Shares", views: "Views", interactions_per_post: "Interactions per post",
};
const RATIO = new Set(["engagement_rate", "conversion_rate", "ctr", "brand_click_share"]);
const nf = new Intl.NumberFormat("en-IN", { maximumFractionDigits: 2 });
export function fmtMetric(k: string, v: number | null | undefined): string | null {
  if (v == null) return null;
  if (RATIO.has(k)) return `${(v * 100).toFixed(1)}%`;
  if (k === "position") return v.toFixed(1);
  return nf.format(v);
}
const MAIN: Record<SourceKind, string[]> = { analytics: ["sessions", "conversions"], search: ["clicks"], ads: ["spend"], social: ["posts", "interactions_per_post"] };

/** How a pulled summary is shown: headline numbers, the monthly trend, then the tables. */
export function summaryBlocks(s: FirstPartySummary): Block[] {
  const label = (k: string) => (s.kind === "analytics" && k === "conversions" ? "Key events" : LABEL[k] ?? k);
  const out: Block[] = [{ type: "kpis", items: Object.entries(s.recent).map(([k, v]) => ({ label: label(k), value: fmtMetric(k, v) ?? "missing", sub: `last 90 days${v == null ? " — not supplied" : ""}`, tone: v == null ? ("warn" as const) : undefined })) }];
  const series = MAIN[s.kind].filter((k) => s.months.some((m) => m[k] != null));
  if (s.months.length > 1 && series.length) out.push({ type: "chart", title: `${s.label} — by month`, note: `${s.trend_period}. ${s.accounts.join(", ")}.`, spec: { type: "line", data: s.months, x: "month", series: series.map((k) => ({ key: k, label: label(k) })) } });
  if (s.months.length) {
    const keys = Object.keys(s.months[0]).filter((k) => k !== "month" && s.months.some((m) => m[k] != null));
    out.push({ type: "table", title: "By month", columns: ["Month", ...keys.map(label)], rows: s.months.map((m) => [String(m.month), ...keys.map((k) => fmtMetric(k, m[k] as number | null))]) });
  }
  for (const t of s.tables) out.push({ type: "table", title: t.title, columns: t.columns, rows: t.rows });
  if (s.notes.length) out.push({ type: "note", tone: "info", text: s.notes.join(" ") });
  return out;
}
