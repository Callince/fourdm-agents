/**
 * Pure row normalisers: source rows (Windsor field names — the direct / OAuth clients emit the same
 * shape) → the first-party tables. No I/O here, so the test script exercises it directly.
 *
 * Every function drops rows whose account is not one the brand selected (defence in depth on top of
 * the server-side `select_accounts` scoping) and reports how many it dropped. Nothing is invented:
 * a metric the source did not send stays 0 only where 0 is what "no rows" means (additive counts).
 */

import { normAccount } from "./windsor";

type Raw = Record<string, unknown>;
const n = (v: unknown) => {
  if (typeof v === "number") return Number.isFinite(v) ? v : 0;
  if (v == null || v === "") return 0;
  const x = Number(String(v).replace(/,/g, ""));
  return Number.isFinite(x) ? x : 0;
};
const s = (v: unknown, max = 500) => (v == null ? "" : String(v).trim().slice(0, max));
const notSet = (v: string) => (/^\(not set\)$|^\(not provided\)$/i.test(v) ? "" : v);

/** "2026-11-12", "20261112", "2026-11-12T00:00:00" → "2026-11-12"; anything else → null. */
export function isoDate(v: unknown): string | null {
  const t = s(v, 40);
  let m = t.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!m) m = t.match(/^(\d{4})(\d{2})(\d{2})/);
  return m ? `${m[1]}-${m[2]}-${m[3]}` : null;
}

/** The Monday of the ISO week `date` falls in. */
export function weekStart(date: string): string {
  const d = new Date(`${date}T00:00:00Z`);
  const back = (d.getUTCDay() + 6) % 7;
  return new Date(d.getTime() - back * 864e5).toISOString().slice(0, 10);
}

export type SearchType = "web" | "image" | "video" | "news" | "discover";
export const SEARCH_TYPES: SearchType[] = ["web", "image", "video", "news", "discover"];

export type GscRow = { site: string; date: string; query: string; page: string; country: string; device: string; search_type: string; clicks: number; impressions: number; position: number };
export type GscPageRow = { site: string; date: string; page: string; search_type: string; clicks: number; impressions: number; position: number };
export type Ga4Row = {
  property_id: string; date: string; hour: number | null; channel: string; source_medium: string; campaign: string; landing_page: string; device: string; city: string;
  sessions: number; engaged_sessions: number; users: number; new_users: number; views: number; key_events: number; purchases: number; revenue: number; engagement_seconds: number;
};
export type Ga4PageRow = { date: string; channel: string; page_path: string; views: number; users: number; sessions: number; entrances: number; engagement_seconds: number; key_events: number };
export type Ga4EventRow = { date: string; channel: string; event_name: string; page_path: string; is_key_event: boolean; count: number };
export type Ga4PathRow = { from_date: string; to_date: string; channel: string; landing_page: string; step: number; from_page: string; to_page: string; sessions: number; conversions: number };
export type Normalised<T> = { rows: T[]; dropped: number; skipped: number };

function scope<T extends Raw>(rows: T[], accounts: string[]) {
  const want = new Set(accounts.map(normAccount));
  const kept = rows.filter((r) => want.has(normAccount(r.account_id)));
  return { kept, dropped: rows.length - kept.length };
}

// ───────────── Search Console ─────────────

const searchType = (v: unknown, fallback: string): string => {
  const t = s(v, 20).toLowerCase();
  return t === "googlenews" ? "news" : (SEARCH_TYPES as string[]).includes(t) ? t : fallback;
};
/** Search Console's API gives ISO alpha-3 codes ("ind"); a code is stored lower-case, a country name as it came. */
const country = (v: unknown) => {
  const t = s(v, 60);
  return /^[A-Za-z]{2,3}$/.test(t) ? t.toLowerCase() : t;
};

type W<T> = T & { w: number };
const posOf = <T extends { impressions: number; position: number }>(a: W<T>) => (a.impressions ? a.w / a.impressions : a.position);

function sumGsc(rows: GscRow[]): GscRow[] {
  const by = new Map<string, W<GscRow>>();
  for (const g of rows) {
    const k = [g.site, g.date, g.query, g.page, g.country, g.device, g.search_type].join("\u0001");
    const a = by.get(k);
    if (!a) by.set(k, { ...g, w: g.position * g.impressions });
    else {
      a.clicks += g.clicks;
      a.w += g.position * g.impressions;
      a.impressions += g.impressions;
      a.position = posOf(a); // impression-weighted
    }
  }
  return [...by.values()].map(({ w: _w, ...r }) => r);
}

/**
 * Search Console rows at date × query × page × country × device × search type.
 * `opts.searchType` labels rows the source did not label itself (a per-type request).
 * `opts.weekly` re-dates every row to the Monday of its week and sums — used for history older than
 * the daily window, where country and device are not requested.
 */
export function normalizeGsc(rows: Raw[], accounts: string[], opts: { searchType?: string; weekly?: boolean } = {}): Normalised<GscRow> {
  const { kept, dropped } = scope(rows, accounts);
  const out: GscRow[] = [];
  let skipped = 0;
  for (const r of kept) {
    const d = isoDate(r.date);
    if (!d) {
      skipped++;
      continue;
    }
    out.push({
      site: s(r.account_id, 300), date: opts.weekly ? weekStart(d) : d, query: s(r.query, 500), page: s(r.page, 800), country: country(r.country), device: s(r.device, 20).toLowerCase(),
      search_type: searchType(r.search_type, opts.searchType ?? "web"), clicks: n(r.clicks), impressions: n(r.impressions), position: n(r.position),
    });
  }
  return { rows: sumGsc(out), dropped, skipped };
}

/** Totals by page and day without the query dimension — the basis of the anonymised-click share. */
export function normalizeGscPages(rows: Raw[], accounts: string[], opts: { searchType?: string; weekly?: boolean } = {}): Normalised<GscPageRow> {
  const { kept, dropped } = scope(rows, accounts);
  const by = new Map<string, W<GscPageRow>>();
  let skipped = 0;
  for (const r of kept) {
    const d = isoDate(r.date);
    if (!d) {
      skipped++;
      continue;
    }
    const g: GscPageRow = { site: s(r.account_id, 300), date: opts.weekly ? weekStart(d) : d, page: s(r.page, 800), search_type: searchType(r.search_type, opts.searchType ?? "web"), clicks: n(r.clicks), impressions: n(r.impressions), position: n(r.position) };
    const k = [g.site, g.date, g.page, g.search_type].join("\u0001");
    const a = by.get(k);
    if (!a) by.set(k, { ...g, w: g.position * g.impressions });
    else {
      a.clicks += g.clicks;
      a.w += g.position * g.impressions;
      a.impressions += g.impressions;
      a.position = posOf(a);
    }
  }
  return { rows: [...by.values()].map(({ w: _w, ...r }) => r), dropped, skipped };
}

/**
 * Bound a Search Console chunk without losing a click or an impression, and keeping the query text
 * for as long as possible. Beyond `cap` rows, the rows outside the top 60% (by clicks, then
 * impressions) are simplified in stages, re-summing after each:
 *   1. their country and device are blanked            → query × page × day survives
 *   2. their page is blanked as well                   → query × day survives
 *   3. what is still over the cap becomes one "(long tail)" row per site, day and search type
 * Daily totals are identical before and after. `stages` says which stages were needed.
 */
/**
 * `keepQueryPage` (the detailed window): every query × page × day is kept whatever the count — only country and
 * device are dropped, and only on the low-volume rows beyond the cap. Without it (older history, other surfaces)
 * the page and then the query are grouped as well, so the result fits the cap.
 */
export function foldGsc(rows: GscRow[], cap: number, opts: { keepQueryPage?: boolean } = {}): { rows: GscRow[]; stages: string[] } {
  const stages: string[] = [];
  if (rows.length <= cap) return { rows, stages };
  const keep = Math.floor(cap * 0.6);
  const rank = (list: GscRow[]) => [...list].sort((a, b) => b.clicks - a.clicks || b.impressions - a.impressions);
  let cur = rank(rows);
  const stage = (label: string, f: (r: GscRow) => GscRow) => {
    if (cur.length <= cap) return;
    cur = rank(sumGsc([...cur.slice(0, keep), ...cur.slice(keep).map(f)]));
    stages.push(label);
  };
  stage("country and device blanked on low-volume rows", (r) => ({ ...r, country: "", device: "" }));
  if (opts.keepQueryPage) return { rows: cur, stages };
  stage("page blanked on low-volume queries", (r) => ({ ...r, country: "", device: "", page: "" }));
  if (cur.length > cap) {
    // One "(long tail)" row per site, day and search type: leave room for them inside the cap.
    const groups = new Set(cur.map((r) => `${r.site}|${r.date}|${r.search_type}`)).size;
    const head = Math.max(0, cap - groups);
    cur = sumGsc([...cur.slice(0, head), ...cur.slice(head).map((r) => ({ ...r, query: "(long tail)", page: "(long tail)", country: "", device: "" }))]);
    stages.push("the remaining low-volume rows grouped per day as “(long tail)”");
  }
  return { rows: cur, stages };
}

// ───────────── GA4 ─────────────

const GA4_ADDITIVE = ["sessions", "engaged_sessions", "users", "new_users", "views", "key_events", "purchases", "revenue", "engagement_seconds"] as const;
const ga4Key = (r: Ga4Row) => [r.property_id, r.date, r.hour ?? "", r.channel, r.source_medium, r.campaign, r.landing_page, r.device, r.city].join("\u0001");

function sumGa4(rows: Ga4Row[]): Ga4Row[] {
  const by = new Map<string, Ga4Row>();
  for (const r of rows) {
    const k = ga4Key(r);
    const a = by.get(k);
    if (!a) by.set(k, { ...r });
    else for (const f of GA4_ADDITIVE) a[f] += r[f];
  }
  return [...by.values()];
}

const hourOf = (v: unknown): number | null => {
  if (v == null || v === "") return null;
  const m = String(v).match(/^(\d{1,2})/);
  if (!m) return null;
  const h = Number(m[1]);
  return h >= 0 && h <= 23 ? h : null;
};
const channelOf = (r: Raw) => notSet(s(r.session_default_channel_group ?? r.default_channel_group, 120));

/**
 * GA4 session rows. `users` is stored per row as GA4 reported it for that row's dimension
 * combination — it is not additive across rows or days (sessions, views, key events and seconds are).
 * `opts.weekly` re-dates rows to the Monday of their week (older history).
 * `engagement_seconds` is GA4's userEngagementDuration (total foreground seconds).
 */
export function normalizeGa4(rows: Raw[], accounts: string[], opts: { hourly?: boolean; weekly?: boolean } = {}): Normalised<Ga4Row> {
  const { kept, dropped } = scope(rows, accounts);
  const out: Ga4Row[] = [];
  let skipped = 0;
  for (const r of kept) {
    const date = isoDate(r.date);
    if (!date || (opts.hourly && hourOf(r.hour) == null)) {
      skipped++;
      continue;
    }
    out.push({
      property_id: s(r.account_id, 80), date: opts.weekly ? weekStart(date) : date, hour: opts.hourly ? hourOf(r.hour) : null,
      channel: channelOf(r), source_medium: notSet(s(r.session_source_medium ?? r.source_medium, 200)), campaign: notSet(s(r.campaign ?? r.session_campaign_name, 300)),
      // Windsor's `device` is the handset MODEL; the category is `devicecategory`.
      landing_page: notSet(s(r.landing_page, 500)), device: s(r.devicecategory ?? r.device_category, 40).toLowerCase(), city: notSet(s(r.city, 120)),
      sessions: n(r.sessions), engaged_sessions: n(r.engaged_sessions), users: n(r.totalusers ?? r.users), new_users: n(r.newusers), views: n(r.screen_page_views),
      key_events: n(r.conversions ?? r.key_events), purchases: n(r.ecommerce_purchases ?? r.transactions), revenue: n(r.purchase_revenue), engagement_seconds: n(r.user_engagement_duration),
    });
  }
  return { rows: sumGa4(out), dropped, skipped };
}

/**
 * Bound a GA4 chunk without losing a single session: when there are more rows than `cap`, the long
 * tail of sources (then cities, then campaigns, then landing pages) is relabelled "(other)" and re-summed.
 * `source_medium` goes first: every distinct UTM tag or referrer is its own value, uncapped it is the
 * biggest multiplier of all on a brand with a lot of paid or affiliate traffic.
 */
const GA4_FOLDS: ["city" | "landing_page" | "campaign" | "source_medium", number, string][] = [
  ["source_medium", 80, "sources"], ["city", 60, "cities"], ["campaign", 40, "campaigns"], ["landing_page", 400, "landing pages"],
  ["source_medium", 20, "sources"], ["city", 15, "cities"], ["landing_page", 120, "landing pages"],
];
function foldGa4Step(cur: Ga4Row[], field: "city" | "landing_page" | "campaign" | "source_medium", keep: number): Ga4Row[] | null {
  const vol = new Map<string, number>();
  for (const r of cur) vol.set(r[field], (vol.get(r[field]) ?? 0) + r.sessions);
  if (vol.size <= keep) return null;
  const top = new Set([...vol].sort((a, b) => b[1] - a[1]).slice(0, keep).map((x) => x[0]));
  return sumGa4(cur.map((r) => (top.has(r[field]) ? r : { ...r, [field]: "(other)" })));
}
/**
 * Last resort after the field-by-field folds above: those only help when ONE field is driving the row
 * count on its own. A brand whose traffic is spread across city AND source AND page AND campaign all at
 * once keeps just as many rows even after every single field is folded, because the rows still differ by
 * some OTHER field. This guarantees the cap regardless of which field(s) it is: keep the highest-volume
 * rows, and collapse every other field on the rest — leaving only date, hour, channel and device, which
 * are few enough on any property that the result can never be over cap.
 */
function foldGa4Rest(cur: Ga4Row[], cap: number): Ga4Row[] {
  if (cur.length <= cap) return cur;
  const top = new Set([...cur].sort((a, b) => b.sessions - a.sessions).slice(0, Math.max(0, cap - 1)));
  return sumGa4(cur.map((r) => (top.has(r) ? r : { ...r, city: "(other)", campaign: "(other)", landing_page: "(other)", source_medium: "(other)" })));
}
export function foldGa4(rows: Ga4Row[], cap: number): { rows: Ga4Row[]; folded: string[] } {
  const folded: string[] = [];
  let cur = rows;
  for (const [field, keep, label] of GA4_FOLDS) {
    if (cur.length <= cap) break;
    const next = foldGa4Step(cur, field, keep);
    if (!next) continue;
    cur = next;
    folded.push(`${label} beyond the top ${keep}`);
  }
  if (cur.length > cap) {
    cur = foldGa4Rest(cur, cap);
    folded.push("the long tail (several fields at once)");
  }
  return { rows: cur, folded: [...new Set(folded)] };
}
/** foldGa4 with a pause between its passes (each pass re-sums every row), so a large chunk does not hold the thread. */
export async function foldGa4Paced(rows: Ga4Row[], cap: number, pause: () => Promise<void>): Promise<{ rows: Ga4Row[]; folded: string[] }> {
  const folded: string[] = [];
  let cur = rows;
  for (const [field, keep, label] of GA4_FOLDS) {
    if (cur.length <= cap) break;
    const next = foldGa4Step(cur, field, keep);
    await pause();
    if (!next) continue;
    cur = next;
    folded.push(`${label} beyond the top ${keep}`);
  }
  if (cur.length > cap) {
    cur = foldGa4Rest(cur, cap);
    await pause();
    folded.push("the long tail (several fields at once)");
  }
  return { rows: cur, folded: [...new Set(folded)] };
}

const pathOf = (v: unknown) => notSet(s(v, 500)) || "";

/**
 * GA4 by page and channel. GA4's reporting API has no "entrances" metric, so `entrances` is the number
 * of sessions that LANDED on the page (from the session rows of the same period) — passed in as
 * `landing` keyed by date|channel|page.
 */
export function normalizeGa4Pages(rows: Raw[], accounts: string[], landing: Map<string, number> = new Map(), opts: { weekly?: boolean; cap?: number } = {}): Normalised<Ga4PageRow> & { folded: boolean } {
  const { kept, dropped } = scope(rows, accounts);
  const by = new Map<string, Ga4PageRow>();
  let skipped = 0;
  for (const r of kept) {
    const d0 = isoDate(r.date);
    if (!d0) {
      skipped++;
      continue;
    }
    const date = opts.weekly ? weekStart(d0) : d0;
    const g: Ga4PageRow = { date, channel: channelOf(r), page_path: pathOf(r.page_path ?? r.unified_page_path_screen), views: n(r.screen_page_views), users: n(r.totalusers ?? r.users), sessions: n(r.sessions), entrances: 0, engagement_seconds: n(r.user_engagement_duration), key_events: n(r.conversions ?? r.key_events) };
    const k = `${g.date}|${g.channel}|${g.page_path}`;
    const a = by.get(k);
    if (!a) by.set(k, g);
    else {
      a.views += g.views; a.users += g.users; a.sessions += g.sessions; a.engagement_seconds += g.engagement_seconds; a.key_events += g.key_events;
    }
  }
  for (const [k, g] of by) g.entrances = landing.get(k) ?? 0;
  let out = [...by.values()];
  let folded = false;
  if (opts.cap && out.length > opts.cap) {
    // Keep the pages with the most views; the rest become "(other)" per day and channel. Totals are unchanged.
    const vol = new Map<string, number>();
    for (const g of out) vol.set(g.page_path, (vol.get(g.page_path) ?? 0) + g.views);
    const keep = new Set([...vol].sort((a, b) => b[1] - a[1]).slice(0, Math.max(50, Math.floor(opts.cap / 40))).map((x) => x[0]));
    const again = new Map<string, Ga4PageRow>();
    for (const g of out) {
      const p = keep.has(g.page_path) ? g.page_path : "(other)";
      const k = `${g.date}|${g.channel}|${p}`;
      const a = again.get(k);
      if (!a) again.set(k, { ...g, page_path: p });
      else {
        a.views += g.views; a.users += g.users; a.sessions += g.sessions; a.entrances += g.entrances; a.engagement_seconds += g.engagement_seconds; a.key_events += g.key_events;
      }
    }
    out = [...again.values()];
    folded = true;
  }
  return { rows: out, dropped, skipped, folded };
}
export const landingIndex = (rows: Ga4Row[]) => {
  const m = new Map<string, number>();
  for (const r of rows) {
    const k = `${r.date}|${r.channel}|${r.landing_page}`;
    m.set(k, (m.get(k) ?? 0) + r.sessions);
  }
  return m;
};

/** Events GA4 collects by itself on every page; their per-page split is in ga4_pages already, so they are stored without a page. */
export const AUTO_EVENTS = new Set(["page_view", "session_start", "first_visit", "user_engagement", "scroll"]);

/**
 * GA4 events by day × channel × event × page. An event is a key event when GA4 counted key events
 * for it in the period (the `conversions` metric on the row) or when it is in `keyEvents`.
 * Beyond `cap` rows, the page of low-count non-key events is relabelled "(other)".
 */
export function normalizeGa4Events(rows: Raw[], accounts: string[], opts: { keyEvents?: string[]; cap?: number; weekly?: boolean } = {}): Normalised<Ga4EventRow> & { keyEvents: string[]; folded: boolean } {
  const { kept, dropped } = scope(rows, accounts);
  const keyNames = new Set((opts.keyEvents ?? []).map((e) => e.toLowerCase()));
  for (const r of kept) if (n(r.conversions ?? r.key_events) > 0 && s(r.event_name)) keyNames.add(s(r.event_name).toLowerCase());
  const sum = (list: Ga4EventRow[]) => {
    const by = new Map<string, Ga4EventRow>();
    for (const g of list) {
      const k = `${g.date}|${g.channel}|${g.event_name}|${g.page_path}`;
      const a = by.get(k);
      if (!a) by.set(k, { ...g });
      else a.count += g.count;
    }
    return [...by.values()];
  };
  const out: Ga4EventRow[] = [];
  let skipped = 0;
  for (const r of kept) {
    const d0 = isoDate(r.date);
    const date = d0 && opts.weekly ? weekStart(d0) : d0;
    const name = s(r.event_name, 120);
    const count = n(r.event_count);
    if (!date || !name || !count) {
      skipped++;
      continue;
    }
    out.push({ date, channel: channelOf(r), event_name: name, page_path: AUTO_EVENTS.has(name) ? "" : pathOf(r.page_path ?? r.unified_page_path_screen), is_key_event: keyNames.has(name.toLowerCase()), count });
  }
  let cur = sum(out);
  let folded = false;
  const cap = opts.cap ?? Infinity;
  if (cur.length > cap) {
    const ranked = [...cur].sort((a, b) => Number(b.is_key_event) - Number(a.is_key_event) || b.count - a.count);
    cur = sum([...ranked.slice(0, Math.floor(cap * 0.7)), ...ranked.slice(Math.floor(cap * 0.7)).map((g) => (g.is_key_event ? g : { ...g, page_path: "(other)" }))]);
    folded = true;
  }
  return { rows: cur, dropped, skipped, keyEvents: [...keyNames], folded };
}
