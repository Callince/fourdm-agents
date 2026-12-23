/**
 * Reconciliation: make what is stored add up to what the platform itself reports.
 *
 * The pull stores DETAIL rows (ad × placement, ad group, landing page × source × device × city, query × page) because
 * the analysis needs that grain. But every platform withholds part of its numbers at detail grain:
 *   - Meta does not attribute every conversion to a placement, and an ad-level request can drop rows on a large account;
 *   - Google Ads reports some delivery only at campaign level (Performance Max assets, some video and Demand Gen);
 *   - GA4 applies thresholds and an "(other)" row when a report has many dimension combinations;
 *   - Search Console leaves anonymised queries out of any report that has the query dimension.
 * Summing the detail rows therefore comes out BELOW the figure in the platform's own console — measured at up to a
 * fifth on real accounts.
 *
 * So each period is fetched twice: the detail, and a CONTROL total at the grain the console uses (campaign × day,
 * property × day, site × day). Whatever the detail is short of the control is stored as one clearly-labelled
 * "not broken down" row per campaign (or property, or site) and day — for ads the marker is the `ad` column, and the
 * row has no ad set, so ad-set, audience and creative tables are unaffected while campaign and account totals are whole. Nothing is scaled, spread or invented: the
 * detail rows are untouched, and the extra row holds exactly the platform's own remainder. Every sum over the
 * table then equals the platform total, and the share that could not be broken down is reported.
 *
 * Pure functions, no I/O — exercised directly by the tests.
 */
import type { AdRow, Ga4Row, GscRow } from "./normalize";
import { normAccount } from "./windsor";

export const NOT_BROKEN_DOWN = "(not broken down)";
export const ANONYMISED = "(anonymised queries)";

/** One metric of one source: what the platform reports, what the detail rows held, what was added to close the gap. */
export type ReconLine = { platform: number; detail: number; added: number; over: number };
export type Recon = Record<string, ReconLine>;
export const emptyRecon = (): Recon => ({});
export function addRecon(into: Recon, from: Recon) {
  for (const [k, v] of Object.entries(from)) {
    const a = (into[k] ??= { platform: 0, detail: 0, added: 0, over: 0 });
    a.platform += v.platform;
    a.detail += v.detail;
    a.added += v.added;
    a.over += v.over;
  }
  return into;
}
/** "impressions 44.7%" — how far the detail rows add up ABOVE the platform total (kept as they are). */
export function overText(r: Recon, names: Record<string, string> = {}): string {
  return Object.entries(r)
    .filter(([, v]) => v.platform > 0 && v.over / v.platform >= 0.01)
    .map(([k, v]) => `${names[k] ?? k} ${(100 * v.over / v.platform).toFixed(1)}%`)
    .join(", ");
}
/** "spend 3.1%, leads 18.4%" — the share of each platform total that the detail rows did not carry. */
export function reconText(r: Recon, names: Record<string, string> = {}): string {
  return Object.entries(r)
    .filter(([, v]) => v.platform > 0 && v.added / v.platform >= 0.005)
    .map(([k, v]) => `${names[k] ?? k} ${(100 * v.added / v.platform).toFixed(1)}%`)
    .join(", ");
}

// A remainder smaller than this share of the control (and this absolute amount) is rounding, not a gap.
const REL = 0.002;
const worth = (control: number, rem: number, abs: number) => rem > abs && rem > control * REL;

const AD_METRICS = ["spend", "impressions", "clicks", "clicks_all", "leads", "conversions", "revenue", "video_views"] as const;
const AD_ABS: Record<(typeof AD_METRICS)[number], number> = { spend: 0.5, impressions: 2, clicks: 0.5, clicks_all: 0.5, leads: 0.5, conversions: 0.5, revenue: 0.5, video_views: 2 };

/**
 * `detail` and `control` cover the same accounts and dates; `control` is one row per account × campaign × day.
 * Returns the detail rows plus one remainder row for every campaign-day the detail is short on — including
 * campaign-days the detail request did not return at all.
 */
export function balanceAds(detail: AdRow[], control: AdRow[], label: { medium: (c: AdRow) => string }): { rows: AdRow[]; recon: Recon; added: number } {
  const key = (r: AdRow) => `${normAccount(r.account_id)}\u0001${r.campaign}\u0001${r.date}`;
  const have = new Map<string, Record<string, number>>();
  for (const r of detail) {
    const a = have.get(key(r)) ?? have.set(key(r), {}).get(key(r))!;
    for (const m of AD_METRICS) a[m] = (a[m] ?? 0) + (r[m] ?? 0);
  }
  const want = new Map<string, AdRow>();
  for (const r of control) {
    const a = want.get(key(r));
    if (!a) want.set(key(r), { ...r });
    else for (const m of AD_METRICS) a[m] = (a[m] ?? 0) + (r[m] ?? 0);
  }
  const recon: Recon = {};
  const line = (m: string) => (recon[m] ??= { platform: 0, detail: 0, added: 0, over: 0 });
  const extra: AdRow[] = [];
  for (const [k, c] of want) {
    const d = have.get(k) ?? {};
    const row: AdRow = { ...c, medium: label.medium(c), adset: "", audience: "", ad: NOT_BROKEN_DOWN, narrative: "", reach: 0, spend: 0, impressions: 0, clicks: 0, clicks_all: 0, leads: 0, conversions: 0, revenue: 0, video_views: 0 };
    let any = false;
    for (const m of AD_METRICS) {
      const cv = c[m] ?? 0, dv = d[m] ?? 0;
      const l = line(m);
      l.platform += cv;
      l.detail += dv;
      if (worth(cv, cv - dv, AD_ABS[m])) {
        row[m] = cv - dv;
        l.added += cv - dv;
        any = true;
      } else if (dv - cv > AD_ABS[m] && dv - cv > cv * REL) l.over += dv - cv;
    }
    if (any) extra.push(row);
  }
  // Campaign-days the detail has and the control does not: kept as they are, and counted on both sides.
  for (const [k, d] of have) if (!want.has(k)) for (const m of AD_METRICS) { line(m).platform += d[m] ?? 0; line(m).detail += d[m] ?? 0; }
  return { rows: extra.length ? [...detail, ...extra] : detail, recon, added: extra.length };
}

type Raw = Record<string, unknown>;
const num = (v: unknown) => { const x = typeof v === "number" ? v : Number(String(v ?? "").replace(/,/g, "")); return Number.isFinite(x) ? x : 0; };
const day = (v: unknown) => { const m = String(v ?? "").match(/^(\d{4})-?(\d{2})-?(\d{2})/); return m ? `${m[1]}-${m[2]}-${m[3]}` : null; };

const GA4_METRICS = ["sessions", "engaged_sessions", "views", "key_events", "leads", "purchases", "revenue"] as const;
/**
 * `control`: one row per property × day (Windsor field names: sessions, engaged_sessions, screen_page_views,
 * conversions, ecommerce_purchases, purchase_revenue). `leadControl`: property × day → count of the brand's lead
 * events. Users are never balanced — they are not additive, the property total is kept on the control only.
 */
export function balanceGa4(detail: Ga4Row[], control: Raw[], accounts: string[], leadControl: Map<string, number> | null = null): { rows: Ga4Row[]; recon: Recon; added: number } {
  const want = new Set(accounts.map(normAccount));
  const key = (prop: string, date: string) => `${normAccount(prop)}\u0001${date}`;
  const have = new Map<string, Record<string, number>>();
  for (const r of detail) {
    const a = have.get(key(r.property_id, r.date)) ?? have.set(key(r.property_id, r.date), {}).get(key(r.property_id, r.date))!;
    for (const m of GA4_METRICS) a[m] = (a[m] ?? 0) + r[m];
  }
  const recon: Recon = {};
  const line = (m: string) => (recon[m] ??= { platform: 0, detail: 0, added: 0, over: 0 });
  const extra: Ga4Row[] = [];
  const seen = new Set<string>();
  for (const c of control) {
    const date = day(c.date);
    const prop = String(c.account_id ?? "").trim();
    if (!date || !want.has(normAccount(prop)) || seen.has(key(prop, date))) continue;
    seen.add(key(prop, date));
    const d = have.get(key(prop, date)) ?? {};
    const cv: Record<string, number | null> = {
      sessions: num(c.sessions), engaged_sessions: "engaged_sessions" in c ? num(c.engaged_sessions) : null, views: "screen_page_views" in c ? num(c.screen_page_views) : null,
      key_events: "conversions" in c ? num(c.conversions) : null, leads: leadControl ? (leadControl.get(key(prop, date)) ?? 0) : null,
      purchases: "ecommerce_purchases" in c ? num(c.ecommerce_purchases) : null, revenue: "purchase_revenue" in c ? num(c.purchase_revenue) : null,
    };
    const row: Ga4Row = { property_id: prop, date, hour: null, channel: NOT_BROKEN_DOWN, source_medium: NOT_BROKEN_DOWN, campaign: "", landing_page: NOT_BROKEN_DOWN, device: "", city: "", sessions: 0, engaged_sessions: 0, users: 0, new_users: 0, views: 0, key_events: 0, leads: 0, purchases: 0, revenue: 0 };
    let any = false;
    for (const m of GA4_METRICS) {
      const c1 = cv[m];
      if (c1 == null) continue;
      const dv = d[m] ?? 0;
      const l = line(m);
      l.platform += c1;
      l.detail += dv;
      if (worth(c1, c1 - dv, 0.5)) {
        row[m] = c1 - dv;
        l.added += c1 - dv;
        any = true;
      } else if (dv - c1 > 0.5 && dv - c1 > c1 * REL) l.over += dv - c1;
    }
    if (any) extra.push(row);
  }
  return { rows: extra.length ? [...detail, ...extra] : detail, recon, added: extra.length };
}

/** Lead-event control rows (account_id, date, event_name, event_count) → property × day → count. */
export function leadControlOf(rows: Raw[], events: string[]): Map<string, number> {
  const want = new Set(events.map((e) => e.toLowerCase()));
  const out = new Map<string, number>();
  for (const r of rows) {
    const date = day(r.date);
    if (!date || !want.has(String(r.event_name ?? "").toLowerCase())) continue;
    const k = `${normAccount(r.account_id)}\u0001${date}`;
    out.set(k, (out.get(k) ?? 0) + num(r.event_count));
  }
  return out;
}

/**
 * `control`: one row per site × day (clicks, impressions, optionally position). The remainder — queries Google
 * anonymises, and any long tail the detail request did not return — becomes one row per site and day.
 */
export function balanceGsc(detail: GscRow[], control: Raw[], accounts: string[]): { rows: GscRow[]; recon: Recon; added: number } {
  const want = new Set(accounts.map(normAccount));
  const key = (site: string, date: string) => `${normAccount(site)}\u0001${date}`;
  const have = new Map<string, { clicks: number; impressions: number; w: number; site: string }>();
  for (const r of detail) {
    const a = have.get(key(r.site, r.date)) ?? have.set(key(r.site, r.date), { clicks: 0, impressions: 0, w: 0, site: r.site }).get(key(r.site, r.date))!;
    a.clicks += r.clicks;
    a.impressions += r.impressions;
    a.w += r.position * r.impressions;
  }
  const recon: Recon = { clicks: { platform: 0, detail: 0, added: 0, over: 0 }, impressions: { platform: 0, detail: 0, added: 0, over: 0 } };
  const extra: GscRow[] = [];
  const seen = new Set<string>();
  for (const c of control) {
    const date = day(c.date);
    const site = String(c.account_id ?? "").trim();
    if (!date || !want.has(normAccount(site)) || seen.has(key(site, date))) continue;
    seen.add(key(site, date));
    const d = have.get(key(site, date)) ?? { clicks: 0, impressions: 0, w: 0, site };
    const cc = num(c.clicks), ci = num(c.impressions);
    recon.clicks.platform += cc;
    recon.clicks.detail += d.clicks;
    recon.impressions.platform += ci;
    recon.impressions.detail += d.impressions;
    const rc = worth(cc, cc - d.clicks, 0.5) ? cc - d.clicks : 0;
    const ri = worth(ci, ci - d.impressions, 2) ? ci - d.impressions : 0;
    // Query × page rows count an impression once for every page shown; the site total counts it once. So the rows
    // can legitimately add up to MORE impressions than Search Console's own total — reported, never cut.
    if (d.impressions - ci > 2 && d.impressions - ci > ci * REL) recon.impressions.over += d.impressions - ci;
    if (d.clicks - cc > 0.5 && d.clicks - cc > cc * REL) recon.clicks.over += d.clicks - cc;
    if (!rc && !ri) continue;
    recon.clicks.added += rc;
    recon.impressions.added += ri;
    // The position that makes the day's impression-weighted average equal the platform's; without one, the day's own average.
    const cp = num(c.position);
    const dayAvg = d.impressions ? d.w / d.impressions : cp;
    const implied = cp > 0 && ri > 0 ? (cp * ci - d.w) / ri : dayAvg;
    extra.push({ site: d.site || site, date, query: ANONYMISED, page: NOT_BROKEN_DOWN, clicks: rc, impressions: ri, position: Math.min(100, Math.max(1, Number.isFinite(implied) && implied > 0 ? implied : dayAvg || 1)) });
  }
  return { rows: extra.length ? [...detail, ...extra] : detail, recon, added: extra.length };
}

// ───────────── coverage ─────────────

/** Sorted, merged [from, to] day intervals (ISO dates, inclusive). */
export type Spans = [string, string][];
const DAY = 864e5;
const t = (d: string) => Date.parse(`${d}T00:00:00Z`);
const iso = (ms: number) => new Date(ms).toISOString().slice(0, 10);

export function addSpan(spans: Spans, from: string, to: string): Spans {
  const all = [...spans, [from, to] as [string, string]].filter((s) => s[0] <= s[1]).sort((a, b) => a[0].localeCompare(b[0]));
  const out: Spans = [];
  for (const s of all) {
    const last = out[out.length - 1];
    if (last && t(s[0]) <= t(last[1]) + DAY) last[1] = s[1] > last[1] ? s[1] : last[1];
    else out.push([s[0], s[1]]);
  }
  return out;
}
/** The parts of [from, to] that no span covers, oldest first. */
export function missingSpans(spans: Spans, from: string, to: string): Spans {
  const out: Spans = [];
  let cur = from;
  for (const s of addSpan(spans, "9999-12-31", "0000-01-01")) {
    if (s[1] < cur) continue;
    if (s[0] > to) break;
    if (s[0] > cur) out.push([cur, iso(t(s[0]) - DAY)]);
    cur = iso(t(s[1]) + DAY);
    if (cur > to) break;
  }
  if (cur <= to) out.push([cur, to]);
  return out;
}
/** Cut spans into windows of at most `size` days, newest first. */
export function windowsOf(spans: Spans, size: number): { from: string; to: string }[] {
  const out: { from: string; to: string }[] = [];
  for (const [from, to] of spans) for (let hi = t(to); hi >= t(from); hi -= size * DAY) out.push({ from: iso(Math.max(t(from), hi - (size - 1) * DAY)), to: iso(hi) });
  return out.sort((a, b) => b.to.localeCompare(a.to));
}
