import "server-only";
import fs from "node:fs";
import path from "node:path";
import { DATA_DIR } from "../db";
import { latestCampaign } from "../campaigns";
import { SOCIAL_PLATFORM, type CatalogItem } from "./catalog";
import type { Access } from "./creds";
import { ConnectError } from "./google";
import {
  googleAudienceLookup, googleHeadlineLookup, metaCreativeLookup, normalizeAccountTotals, normalizeGenericAds, normalizeGoogleAds, normalizeImpressionShare, normalizeKeywords, normalizeMetaAds, normalizeReach,
  normalizeSearchTerms, normalizeSocial, normalizeSocialPosts, type AdRow, type CreativeLookup, type HeadlineLookup,
} from "./adnorm";
import { replaceAccountTotals, replaceAdRows, replaceImpressionShare, replaceKeywords, replaceReach, replaceSearchTerms, replaceSocial, replaceSocialPosts, withStoredDetail } from "./adstore";
import { eachChunk, windows, type Ledger, type PullLog } from "./pull";
import { windsorFail, type Fetched } from "./sources";
import { mergeConfig, type Account, type Connection } from "./store";
import { windsorGet, type WOpts } from "./windsor";

/**
 * Paid media and organic social through Windsor.ai (stage S1). Windsor only; EVERY call carries the brand's selected
 * accounts of that connector — a call with no account selected is refused before it is sent.
 *
 * What is pulled, and at what grain:
 *   Meta Ads      ad × placement × day (ad_rows) · creative copy, targeting and link per ad · weekly reach and frequency
 *                 per campaign and ad set, and for the whole measurement window (ad_reach) · account totals by month
 *   Google Ads    ad group × device × day, campaign level for Performance Max (ad_rows) · search terms and keywords
 *                 with Quality Score by month · search impression share by campaign and day · account totals by month
 *   LinkedIn Ads  campaign × day · account totals by month
 *   Organic       Facebook Page, Instagram, YouTube, LinkedIn Page: account-day totals (social_rows) and posts (social_posts)
 *
 * Account totals are pulled SEPARATELY from the detail rows, at account level, for whole months: stage S1 compares
 * the two and stops the brief when they differ by more than 1% — so the detail window always starts on the first of
 * a month. The robustness of pull.ts applies unchanged: fixed calendar chunks, a chunk that times out is halved,
 * a passing failure is retried and then kept as owed, a full pull resumes from the chunks already stored.
 *
 * FIELD NAMES. Measured on the live API by the sibling Campaign Manager (2026-11-14): W_META_ADS, W_META_CREATIVE,
 * W_GADS_ADGROUP, W_GADS_CAMPAIGN, W_GADS_HEADLINES, W_FB_PAGE, W_INSTAGRAM. ASSUMED from Windsor's naming (not pulled
 * live from this app — no outward call was allowed in the build): everything in the *_EXTRA lists, W_GADS_TERMS,
 * W_GADS_KEYWORDS, W_GADS_SHARE, W_YOUTUBE, W_LINKEDIN_PAGE and the post lists. A field Windsor does not recognise is
 * renamed when Windsor names the one replacement, otherwise left out, reported in the pull's messages, and not asked
 * for again — that part of the data is then missing (and S1 says so), never zero.
 */

type Raw = Record<string, unknown>;
type Win = { from: string; to: string };

export const W_META_ADS = [
  "account_id", "campaign", "campaign_objective", "adset_name", "ad_name", "publisher_platform", "platform_position", "date",
  "spend", "impressions", "reach", "clicks", "link_clicks",
  "actions_lead", "actions_offsite_conversion_fb_pixel_lead", "actions_offsite_conversion_fb_pixel_custom", "actions_onsite_conversion_lead_grouped",
  "actions_offsite_conversion_fb_pixel_purchase", "action_values_purchase", "actions_video_view",
];
/** The first day Meta still serves reach with breakdowns (13 months back, plus a week's margin). */
const metaReachCutoff = () => { const d = new Date(); d.setUTCMonth(d.getUTCMonth() - 13); d.setUTCDate(d.getUTCDate() + 7); return d.toISOString().slice(0, 10); };
/** The same cutoff for the month-grain breakdowns of connect/extra. */
export const metaReachFloor = () => metaReachCutoff();
export const W_META_ADS_EXTRA = ["campaign_id", "adset_id", "ad_id", "account_currency", "actions_post_engagement", "video_thruplay_watched_actions_video_view", "actions_mobile_app_install"];
/** Creative copy + targeting per ad, no date dimension. `adset_targeting` arrives as a JSON string. */
export const W_META_CREATIVE = ["account_id", "campaign", "adset_name", "ad_name", "title", "body", "adset_targeting", "spend"];
export const W_META_CREATIVE_EXTRA = ["object_type", "thumbnail_url", "website_destination_url"];
/** No date dimension: reach and frequency are then the platform's own figures for the requested period. */
export const W_META_REACH = { account: ["account_id", "reach", "frequency", "impressions", "spend"], campaign: ["account_id", "campaign", "reach", "frequency", "impressions", "spend"], adset: ["account_id", "campaign", "adset_name", "reach", "frequency", "impressions", "spend"] };
/** Account × day, nothing else — the platform's own totals. */
export const W_TOTALS = ["account_id", "date", "spend", "impressions", "clicks"];
export const W_TOTALS_EXTRA: Record<string, string[]> = { facebook: ["account_currency"], google_ads: ["currency_code"], linkedin: [] };

/** Google Ads. An ad-group query returns nothing for Performance Max, hence the second, campaign-level list. */
export const W_GADS_ADGROUP = ["account_id", "campaign", "advertising_channel_type", "ad_group_name", "date", "spend", "impressions", "clicks", "conversions", "conversion_value", "video_views"];
export const W_GADS_CAMPAIGN = ["account_id", "campaign", "advertising_channel_type", "date", "spend", "impressions", "clicks", "conversions", "conversion_value", "video_views"];
export const W_GADS_EXTRA = ["campaign_id", "device", "currency_code", "bidding_strategy_type"];
/** The audience view: one row per ad group and audience segment. Asked on its own — it shares no report with the delivery rows. */
export const W_GADS_AUDIENCE = ["account_id", "campaign", "ad_group_name", "ad_group_audience_view_resource_name", "ad_group_criterion_type", "ad_group_criterion_display_name", "impressions"];
/** Unique users, with no date dimension: Google's own de-duplicated figure for the requested period (it serves at most 92 days, and never by ad group). */
export const W_GADS_REACH = { account: ["account_id", "unique_users", "average_impression_frequency_per_user", "impressions", "spend"], campaign: ["account_id", "campaign", "unique_users", "average_impression_frequency_per_user", "impressions", "spend"] };
export const W_GADS_HEADLINES = ["account_id", "campaign", "ad_group_name", "ad_group_ad_ad_responsive_search_ad_headlines", "spend"];
export const W_GADS_TERMS = ["account_id", "campaign", "ad_group_name", "search_term", "search_term_match_type", "spend", "impressions", "clicks", "conversions", "conversion_value"];
export const W_GADS_KEYWORDS = ["account_id", "campaign", "ad_group_name", "keyword_text", "keyword_match_type", "quality_score", "search_predicted_ctr", "creative_quality_score", "post_click_quality_score", "spend", "impressions", "clicks", "conversions"];
export const W_GADS_SHARE = ["account_id", "campaign", "date", "search_impression_share", "search_budget_lost_impression_share", "search_rank_lost_impression_share", "search_top_impression_share", "search_absolute_top_impression_share", "impressions", "spend"];
export const W_GENERIC_ADS = ["account_id", "campaign", "date", "spend", "impressions", "clicks", "conversions"];

export const W_FB_PAGE = ["account_id", "account_name", "date", "page_impressions_unique", "page_impressions", "page_post_engagements", "page_follows", "page_views_total"];
export const W_INSTAGRAM = ["account_id", "account_name", "date", "reach", "views", "total_interactions", "follower_count_1d"];
export const W_YOUTUBE = ["account_id", "account_name", "date", "views", "likes", "comments", "shares", "subscribers_gained"];
export const W_LINKEDIN_PAGE = ["account_id", "account_name", "date", "impressions", "unique_impressions", "clicks", "likes", "comments", "shares"];
export const W_SOCIAL: Record<string, string[]> = { facebook_organic: W_FB_PAGE, instagram: W_INSTAGRAM, youtube: W_YOUTUBE, linkedin_organic: W_LINKEDIN_PAGE };
/**
 * Fields the platform serves for its last `days` days only. A request that carries one and starts earlier is refused
 * whole (Meta: "(follower_count_1d) supports the last 30 days only"), so older days are asked for without them.
 * `days` keeps two days' margin for the account's time zone.
 */
export const W_RECENT_ONLY: Record<string, { fields: string[]; days: number }> = { instagram: { fields: ["follower_count_1d"], days: 28 } };
export const W_POSTS: Record<string, string[]> = {
  instagram: ["account_id", "media_id", "media_caption", "media_type", "media_permalink", "timestamp", "media_like_count", "media_comments_count", "media_reach", "media_saved", "media_shares"],
  facebook_organic: ["account_id", "post_id", "post_message", "post_created_time", "post_permalink_url", "post_impressions", "post_impressions_unique", "post_reactions_like_total", "post_comments", "post_shares"],
  youtube: ["account_id", "video_id", "video_title", "video_published_at", "views", "likes", "comments"],
};

// ───────────── the one door to Windsor for this file ─────────────

/** Fields Windsor answered it does not know, per connector: asked once, then left out for the life of the process. */
const g = globalThis as unknown as { __bmmBadFields?: Map<string, Set<string>> };
const badFields = (g.__bmmBadFields ??= new Map<string, Set<string>>());

/** Has Windsor already said it does not know this field of this connector? (connect/extra asks before sending a best-effort breakdown.) */
export const isBadField = (connector: string, field: string) => !!badFields.get(connector)?.has(field);

const mine = (accounts: Account[], connector: string, single: boolean) => accounts.filter((a) => single || !a.connector || a.connector === connector).map((a) => a.id);

/** One scoped Windsor call. Refuses when no account of this connector is selected — there is no unscoped pull. */
export async function wAds(access: Access, item: CatalogItem, connector: string, fields: string[], accounts: Account[], opts: WOpts): Promise<Fetched> {
  const label = item.label;
  if (access.route !== "windsor") throw new ConnectError(`${label} is only available through Windsor.ai`);
  const ids = mine(accounts, connector, item.windsor.length === 1);
  if (!ids.length) throw new ConnectError(`No ${label} account is selected for this brand`);
  const bad = badFields.get(connector);
  const ask = bad ? fields.filter((f) => !bad.has(f)) : fields;
  const r = await windsorGet(access.key, connector, ask, { ...opts, accounts: ids });
  if (!r.ok) windsorFail(r, connector, label);
  const notes: string[] = [];
  for (const [from, to] of Object.entries(r.renamed)) notes.push(`Windsor renamed field ${from} → ${to}`);
  if (r.dropped.length) {
    const set = badFields.get(connector) ?? new Set<string>();
    r.dropped.forEach((f) => set.add(f));
    badFields.set(connector, set);
  }
  const missing = fields.filter((f) => badFields.get(connector)?.has(f));
  if (missing.length) notes.push(`Windsor did not recognise: ${missing.join(", ")} — left out, so that part of the data is missing (not zero)`);
  return { rows: r.rows, notes };
}

// ───────────── dates ─────────────

const DAY = 864e5;
const iso = (t: number) => new Date(t).toISOString().slice(0, 10);
const ms = (d: string) => new Date(`${d}T00:00:00Z`).getTime();
const today = () => Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth(), new Date().getUTCDate());
export const monthStart = (d: string) => `${d.slice(0, 7)}-01`;
export const monthEnd = (d: string) => iso(Date.UTC(Number(d.slice(0, 4)), Number(d.slice(5, 7)), 0));
/** Calendar months covering start..end, newest first; the last one is cut at `end` and, with `exact`, the first at `start`. */
export function monthWindows(start: string, end: string, exact = false): Win[] {
  const out: Win[] = [];
  for (let m = monthStart(start); m <= end; m = iso(ms(monthEnd(m)) + DAY)) out.push({ from: exact && m < start ? start : m, to: monthEnd(m) < end ? monthEnd(m) : end });
  return out.reverse();
}
/** Windows (newest first) with any window that straddles `edge` cut in two at it: [edge, to] then [from, edge − 1]. No edge: unchanged. */
export const recentCut = (list: Win[], edge: string): Win[] =>
  edge ? list.flatMap((c) => (c.from < edge && c.to >= edge ? [{ from: edge, to: c.to }, { from: c.from, to: iso(ms(edge) - DAY) }] : [c])) : list;
/** Meta keeps 37 months of insights. */
export const ADS_MAX_DAYS = 1120;
export const ADS_DEFAULT_DAYS = 400;

/** What an ad pull covers besides the brief's own dates: the six months before them (the brand's own benchmark), or nothing. */
export type AdsScope = "brief_history" | "brief";
const gs = globalThis as unknown as { __bmmAdsScope?: Map<string, AdsScope> };
const scopes = (gs.__bmmAdsScope ??= new Map<string, AdsScope>());
/** Set for the pull that is about to start (the Pull data button); every other pull uses the default. */
const scopeFile = () => path.join(DATA_DIR, "ads-scope.json");
const savedScopes = (): Record<string, AdsScope> => { try { return JSON.parse(fs.readFileSync(scopeFile(), "utf8")); } catch { return {}; } };
/** The choice made on the Pull data panel. It is kept (across restarts too) until it is changed there. */
export const setAdsScope = (tenantId: string, scope: AdsScope) => {
  scopes.set(tenantId, scope);
  try { fs.writeFileSync(scopeFile(), JSON.stringify({ ...savedScopes(), [tenantId]: scope })); } catch {}
};
export const adsScope = (tenantId: string): AdsScope => {
  const v = scopes.get(tenantId) ?? savedScopes()[tenantId];
  return v === "brief" || v === "brief_history" ? v : process.env.BMM_ADS_SCOPE === "brief_history" ? "brief_history" : "brief";
};

/**
 * The dates an ad-account pull reads. They come from the AUDIT BRIEF, to the day:
 *   · the brief period is the brief's start date to its end date — never a day after the end date, even when the
 *     accounts hold newer data, and never "the last N days";
 *   · scope "brief" (the default, the user's decision of 2026-11-26) reads the brief's dates and nothing else; scope
 *     "brief_history" adds the comparison period in front: the six months before the start date, to the day — the
 *     period S2 and S5 read as the brand's own benchmark, which is otherwise reported as "no history";
 *   · a top-up of `days` re-reads only the part of that span inside the last `days` days; when the brief's period
 *     ended before that there is nothing to read (start > end).
 * Only a brand whose brief has no dates yet falls back to the old span (13 months to yesterday).
 */
export async function adsSpan(tenantId: string, days?: number): Promise<{ start: string; end: string; window: Win | null; full: boolean; brief: boolean; scope?: AdsScope }> {
  const end = iso(today() - DAY);
  const c = await latestCampaign(tenantId).catch(() => null);
  const window = c?.start_date && c?.end_date ? { from: c.start_date, to: c.end_date < end ? c.end_date : end } : null;
  if (window && c?.start_date) {
    const scope = adsScope(tenantId);
    const s = new Date(`${c.start_date}T00:00:00Z`);
    const hist = iso(Date.UTC(s.getUTCFullYear(), s.getUTCMonth() - 6, s.getUTCDate()));
    const floor = iso(today() - ADS_MAX_DAYS * DAY);
    let start = scope === "brief" ? c.start_date : hist;
    if (start < floor) start = floor;
    const topUp = !!days && days > 0 && days < ADS_DEFAULT_DAYS;
    if (topUp && iso(today() - days! * DAY) > start) start = iso(today() - days! * DAY);
    return { start, end: window.to, window, full: !topUp, brief: true, scope };
  }
  return legacySpan(end, window, days);
}
function legacySpan(end: string, window: Win | null, days?: number): { start: string; end: string; window: Win | null; full: boolean; brief: boolean } {
  if (days && days > 0 && days < ADS_DEFAULT_DAYS) return { start: iso(today() - days * DAY), end, window, full: false, brief: false };
  const start = iso(today() - ADS_DEFAULT_DAYS * DAY);
  const floor = iso(today() - ADS_MAX_DAYS * DAY);
  return { start: monthStart(start < floor ? floor : start), end, window, full: true, brief: false };
}

// ───────────── pullers ─────────────

export type AdsRows = { ads: number; reach: number; search_terms: number; keywords: number; impression_share: number; totals: number; social: number; posts: number };
export const noAdsRows = (): AdsRows => ({ ads: 0, reach: 0, search_terms: 0, keywords: 0, impression_share: 0, totals: 0, social: 0, posts: 0 });
export type AdsOutcome = { ok: boolean; rows: number; counts: AdsRows; from: string; to: string; notes: string[]; failures: string[] };
const why = (e: unknown) => (e instanceof ConnectError ? e.message : `unexpected error (${(e as Error).message?.slice(0, 120)})`);
const isAuth = (f: string) => /rejected|no access|isn't attached|no longer has/i.test(f);

/**
 * Read one month of a month-grain report (keywords, search terms). The month is stored as one total per row, so all
 * of its rows must be in hand before it is saved: a month Windsor cannot answer in time is asked for as its two
 * halves and their rows are joined (the normalisers add up repeated rows) — never saved half by half, where the
 * second half would replace the first. A half that also times out fails the month, which is then kept as owed.
 */
export async function readMonth(c: Win, get: (c: Win) => Promise<Raw[]>, log: PullLog, label: string): Promise<Raw[]> {
  try {
    return await get(c);
  } catch (e) {
    if (!(e instanceof ConnectError && e.status === 504) || c.from === c.to) throw e;
    const cut = iso(ms(c.from) + Math.floor((ms(c.to) - ms(c.from)) / DAY / 2) * DAY);
    log(`${label}: ${c.from} → ${c.to} — ${e.message}; asking for its two halves and joining them`);
    return [...(await get({ from: iso(ms(cut) + DAY), to: c.to })), ...(await get({ from: c.from, to: cut }))];
  }
}

/** A part that adds detail but is not the spend itself: its failure is a stated gap, never a failed pull. */
async function soft(notes: Set<string>, what: string, fn: () => Promise<void>) {
  try {
    await fn();
  } catch (e) {
    notes.add(`${what} could not be read (${why(e)}) — it is missing, not zero`);
  }
}

/** Account totals by month, pulled at account level for whole months and stored beside the detail rows. */
async function pullTotals(tenantId: string, conn: Connection, item: CatalogItem, access: Access, connector: string, platform: string, span: { start: string; end: string; brief?: boolean }, notes: Set<string>): Promise<number> {
  // With a brief, the totals are asked for the brief's dates to the day, so a month the brief only partly covers is
  // compared with the same days of the detail rows (whole-month totals against part-month rows was a false alarm).
  const from = span.brief ? span.start : monthStart(span.start);
  if (from > span.end) return 0;
  const r = await wAds(access, item, connector, [...W_TOTALS, ...(W_TOTALS_EXTRA[connector] ?? [])], conn.accounts, { from, to: span.end, timeoutMs: 300_000 });
  r.notes.forEach((x) => notes.add(x));
  const t = normalizeAccountTotals(platform, r.rows, conn.accounts.map((a) => a.id));
  await replaceAccountTotals(tenantId, conn.route, platform, monthStart(from), monthStart(span.end), t.rows);
  // The exact days these totals cover, so S1 compares them with the same days of the detail rows.
  await mergeConfig(tenantId, conn.key, { totals_span: { from, to: span.end } }).catch(() => {});
  return t.rows.length;
}

export async function pullAds(tenantId: string, conn: Connection, item: CatalogItem, access: Access, days: number | undefined, log: PullLog, led?: Ledger): Promise<AdsOutcome> {
  const span = await adsSpan(tenantId, days);
  const sel = conn.accounts.map((a) => a.id);
  const notes = new Set<string>();
  const failures: string[] = [];
  const counts = noAdsRows();
  const connector = item.windsor[0];
  const platform = item.platform ?? connector;
  const take = (r: { rows: number; failures: string[] }) => { failures.push(...r.failures); return r.rows; };
  const out = (): AdsOutcome => ({ ok: !failures.length, rows: counts.ads, counts, from: span.start, to: span.end, notes: [...notes], failures });
  if (span.brief) log(`${item.label}: reading ${span.start} to ${span.end} — ${span.scope === "brief" ? "the measurement brief's dates" : span.window && span.start < span.window.from ? `the measurement brief's dates (${span.window.from} to ${span.window.to}) and the six months before them` : "the part of the measurement brief's dates this top-up covers"}`);
  if (span.start > span.end) {
    notes.add(`nothing to read: the measurement brief's period ended on ${span.end} and is already stored`);
    return out();
  }

  if (platform === "meta") {
    // Creative copy, targeting, format and link per ad: one pull without a date. A failure costs the narrative, not the numbers.
    let creatives: CreativeLookup = new Map();
    await soft(notes, "Creative copy and targeting", async () => {
      const r = await wAds(access, item, connector, [...W_META_CREATIVE, ...W_META_CREATIVE_EXTRA], conn.accounts, { from: span.start, to: span.end, timeoutMs: 600_000 });
      r.notes.forEach((x) => notes.add(x));
      creatives = metaCreativeLookup(r.rows, sel);
      log(`${item.label}: creative copy for ${creatives.size.toLocaleString("en-IN")} ads`);
    });
    const standard = new Set<string>();
    let custom = 0;
    // Meta through Windsor is slow at ad × placement grain (the sibling measured ~70 s for 2 days of a large account): short chunks.
    counts.ads = take(await eachChunk("ads:meta", windows(span.start, span.end, 14), item.label, log, async (c) => {
      // Meta returns no reach with placement breakdowns for a period starting more than 13 months back, and rejects the
      // whole request ("Invalid date range"). ad_rows.reach is informational only (reach is read from ad_reach), so such
      // a chunk is asked without it rather than failing — and being owed — for ever.
      const old = c.from < metaReachCutoff();
      if (old) notes.add("Meta does not report reach with placement breakdowns more than 13 months back: ad-level rows for those weeks carry no reach (reach comes from the weekly reach pulls)");
      const fields = [...W_META_ADS, ...W_META_ADS_EXTRA].filter((f) => !(old && f === "reach"));
      const raw = await wAds(access, item, connector, fields, conn.accounts, { from: c.from, to: c.to, timeoutMs: 600_000 });
      raw.notes.forEach((x) => notes.add(x));
      const nrm = normalizeMetaAds(raw.rows, sel, creatives, standard);
      if (nrm.dropped) notes.add("Rows for ad accounts this brand did not select were discarded");
      custom = Math.max(custom, nrm.customLeadCampaigns);
      await replaceAdRows(tenantId, conn.route, platform, c.from, c.to, nrm.rows, sel);
      return nrm.rows.length;
    }, 2, led));
    if (custom) notes.add(`${custom} leads-objective campaign(s) report no standard lead — their custom conversions are counted as their leads`);
    if (failures.some(isAuth)) return out();
    await soft(notes, "The account's own monthly totals (the reconciliation check has nothing to compare with)", async () => { counts.totals = await pullTotals(tenantId, conn, item, access, connector, platform, span, notes); });
    // Reach and frequency are not additive over days: asked per period. Weeks per campaign over the whole span, per ad
    // set inside the measurement window, and the whole measurement window in one figure per campaign and for the account.
    const reach = (level: "account" | "campaign" | "adset") => async (c: Win) => {
      const raw = await wAds(access, item, connector, W_META_REACH[level], conn.accounts, { from: c.from, to: c.to, timeoutMs: 240_000 });
      const nrm = normalizeReach(platform, raw.rows, sel, c, level);
      await replaceReach(tenantId, conn.route, platform, level, c.from, c.to, nrm.rows, sel);
      return nrm.rows.length;
    };
    const w = span.window && span.window.from <= span.window.to ? span.window : null;
    const gaps: string[] = [];
    const add = (r: { rows: number; failures: string[] }) => { counts.reach += r.rows; gaps.push(...r.failures); };
    add(await eachChunk("ads:meta:reach:campaign", windows(span.start, span.end, 7), `${item.label} (weekly reach)`, log, reach("campaign"), 3, led));
    if (w && span.full) {
      add(await eachChunk("ads:meta:reach:adset", windows(w.from, w.to, 7), `${item.label} (weekly reach by ad set)`, log, reach("adset"), 3, led));
      add(await eachChunk("ads:meta:reach:flight", [w], `${item.label} (reach over the measurement window)`, log, reach("campaign"), 1, led));
      add(await eachChunk("ads:meta:reach:account", [w, ...monthWindows(w.from, w.to)], `${item.label} (account reach)`, log, reach("account"), 2, led));
    }
    if (gaps.length) notes.add(`Reach and frequency could not be read for ${gaps.length} period(s) (${gaps[0].split(": ").slice(1).join(": ")}) — frequency saturation is measured on the periods that were read, and the rest is fetched again with the next pull`);
    return out();
  }

  if (platform === "google_ads") {
    let headlines: HeadlineLookup = new Map();
    await soft(notes, "Ad headlines", async () => {
      const h = await wAds(access, item, connector, W_GADS_HEADLINES, conn.accounts, { from: span.start, to: span.end, timeoutMs: 420_000 });
      headlines = googleHeadlineLookup(h.rows, sel);
    });
    counts.ads = take(await eachChunk("ads:google", windows(span.start, span.end, 31), item.label, log, async (c) => {
      const [a, k] = await Promise.all([
        wAds(access, item, connector, [...W_GADS_ADGROUP, ...W_GADS_EXTRA], conn.accounts, { from: c.from, to: c.to, timeoutMs: 420_000 }),
        wAds(access, item, connector, [...W_GADS_CAMPAIGN, ...W_GADS_EXTRA], conn.accounts, { from: c.from, to: c.to, timeoutMs: 420_000 }),
      ]);
      [...a.notes, ...k.notes].forEach((x) => notes.add(x));
      let audiences = new Map<string, string>();
      await soft(notes, "Audience targeting of the Google ad groups", async () => {
        const v = await wAds(access, item, connector, W_GADS_AUDIENCE, conn.accounts, { from: c.from, to: c.to, timeoutMs: 420_000 });
        audiences = googleAudienceLookup(v.rows, sel);
      });
      const nrm = normalizeGoogleAds(a.rows, k.rows, sel, headlines, audiences);
      if (nrm.dropped) notes.add("Rows for accounts this brand did not select were discarded");
      await replaceAdRows(tenantId, conn.route, platform, c.from, c.to, nrm.rows, sel);
      return nrm.rows.length;
    }, 2, led));
    notes.add("Google Ads reports conversions, not leads: they are stored as both, and the brief names them as the account's conversion actions");
    if (failures.some(isAuth)) return out();
    await soft(notes, "The account's own monthly totals (the reconciliation check has nothing to compare with)", async () => { counts.totals = await pullTotals(tenantId, conn, item, access, connector, platform, span, notes); });
    // Unique users are not additive over days: asked per period, as for Meta. Weeks per campaign over the whole span;
    // whole months and the measurement window per campaign and for the account. Google serves 92 days at most, so a
    // longer window is read from its months (a floor and a ceiling, labelled as an estimate downstream).
    {
      const reach = (level: "account" | "campaign") => async (c: Win) => {
        const raw = await wAds(access, item, connector, W_GADS_REACH[level], conn.accounts, { from: c.from, to: c.to, timeoutMs: 240_000 });
        const nrm = normalizeReach(platform, raw.rows, sel, c, level);
        await replaceReach(tenantId, conn.route, platform, level, c.from, c.to, nrm.rows, sel);
        return nrm.rows.filter((r) => r.reach != null).length;
      };
      const w = span.window && span.window.from <= span.window.to ? span.window : null;
      const gaps: string[] = [];
      const add = (r: { rows: number; failures: string[] }) => { counts.reach += r.rows; gaps.push(...r.failures); };
      add(await eachChunk("ads:google:reach:campaign", windows(span.start, span.end, 7), `${item.label} (weekly reach)`, log, reach("campaign"), 3, led));
      if (w && span.full) {
        const days = (Date.parse(w.to) - Date.parse(w.from)) / 86_400_000 + 1;
        const whole = days <= 92 ? [w] : [];
        if (!whole.length) notes.add("Google reports unique users for 92 days at most: reach over the whole measurement window is estimated from its months, not read as one figure");
        add(await eachChunk("ads:google:reach:flight", [...whole, ...monthWindows(w.from, w.to)], `${item.label} (reach by month and over the measurement window)`, log, reach("campaign"), 2, led));
        add(await eachChunk("ads:google:reach:account", [...whole, ...monthWindows(w.from, w.to)], `${item.label} (account reach)`, log, reach("account"), 2, led));
      }
      if (gaps.length) notes.add(`Google reach could not be read for ${gaps.length} period(s) (${gaps[0].split(": ").slice(1).join(": ")}) — those periods show impressions only, and are fetched again with the next pull`);
    }
    // Month-grain detail is always asked for whole months, so a top-up never leaves a month holding only its last days.
    const months = monthWindows(span.start, span.end, span.brief);
    // Windsor can need 5–7 minutes for one of these (see windsor.ts), so the limit leaves room above that.
    const byMonth = async (kind: string, what: string, fields: string[], save: (c: Win, rows: Raw[]) => Promise<number>, missing: string) => {
      const r = await eachChunk(kind, months, `${item.label} (${what})`, log, async (c) => save(c, await readMonth(c, async (h) => {
        const raw = await wAds(access, item, connector, fields, conn.accounts, { from: h.from, to: h.to, timeoutMs: 900_000 });
        raw.notes.forEach((x) => notes.add(x));
        return raw.rows;
      }, log, `${item.label} (${what})`)), 2, led, false);
      if (r.failures.length) notes.add(`${what[0].toUpperCase()}${what.slice(1)} could not be read for ${r.failures.length} month(s) (${r.failures[0].split(": ").slice(1).join(": ")}) — ${missing}`);
      return r.rows;
    };
    counts.search_terms = await byMonth("ads:google:terms", "search terms", W_GADS_TERMS, async (c, rows) => {
      const nrm = normalizeSearchTerms(rows, sel, monthStart(c.from));
      await replaceSearchTerms(tenantId, conn.route, monthStart(c.from), nrm.rows);
      return nrm.rows.length;
    }, "search waste is measured on the months that were read");
    counts.keywords = await byMonth("ads:google:keywords", "keywords and Quality Score", W_GADS_KEYWORDS, async (c, rows) => {
      const nrm = normalizeKeywords(rows, sel, monthStart(c.from));
      await replaceKeywords(tenantId, conn.route, monthStart(c.from), nrm.rows);
      return nrm.rows.length;
    }, "the Quality Score mix is measured on the months that were read");
    const sh = await eachChunk("ads:google:share", windows(span.start, span.end, 31), `${item.label} (impression share)`, log, async (c) => {
      const raw = await wAds(access, item, connector, W_GADS_SHARE, conn.accounts, { from: c.from, to: c.to, timeoutMs: 300_000 });
      raw.notes.forEach((x) => notes.add(x));
      const nrm = normalizeImpressionShare(raw.rows, sel);
      await replaceImpressionShare(tenantId, conn.route, c.from, c.to, nrm.rows);
      return nrm.rows.length;
    }, 2, led);
    counts.impression_share = sh.rows;
    if (sh.failures.length) notes.add(`Search impression share could not be read for ${sh.failures.length} period(s) — impression-share loss is measured on the periods that were read`);
    return out();
  }

  // LinkedIn (and any other paid connector): campaign × day on Windsor's cross-connector fields.
  counts.ads = take(await eachChunk(`ads:${platform}`, windows(span.start, span.end, 31), item.label, log, async (c) => {
    const raw = await wAds(access, item, connector, W_GENERIC_ADS, conn.accounts, { from: c.from, to: c.to, timeoutMs: 300_000 });
    raw.notes.forEach((x) => notes.add(x));
    const nrm = normalizeGenericAds(platform, item.label, raw.rows, sel);
    await replaceAdRows(tenantId, conn.route, platform, c.from, c.to, nrm.rows, sel);
    return nrm.rows.length;
  }, 2, led));
  if (!failures.some(isAuth)) await soft(notes, "The account's own monthly totals", async () => { counts.totals = await pullTotals(tenantId, conn, item, access, connector, platform, span, notes); });
  return out();
}

/**
 * The five-minute refresh of one ad connection: the daily ad rows of `win` (yesterday and today), one request a day so
 * the short-answer check in replaceAdRows guards each day. Nothing else — copy, reach, totals and breakdowns stay in
 * the nightly pull; the copy is kept from the stored rows (withStoredDetail).
 */
export async function pullAdsLive(tenantId: string, conn: Connection, item: CatalogItem, access: Access, win: Win, log: PullLog): Promise<AdsOutcome> {
  const sel = conn.accounts.map((a) => a.id);
  const connector = item.windsor[0];
  const platform = item.platform ?? connector;
  const counts = noAdsRows();
  const since = iso(Date.parse(`${win.from}T00:00:00Z`) - 60 * DAY);
  const r = await eachChunk(null, windows(win.from, win.to, 1), item.label, log, async (c) => {
    const o = { from: c.from, to: c.to, timeoutMs: 120_000 };
    let rows: AdRow[];
    if (platform === "meta") rows = normalizeMetaAds((await wAds(access, item, connector, [...W_META_ADS, ...W_META_ADS_EXTRA], conn.accounts, o)).rows, sel).rows;
    else if (platform === "google_ads") {
      const [a, k] = await Promise.all([wAds(access, item, connector, [...W_GADS_ADGROUP, ...W_GADS_EXTRA], conn.accounts, o), wAds(access, item, connector, [...W_GADS_CAMPAIGN, ...W_GADS_EXTRA], conn.accounts, o)]);
      rows = normalizeGoogleAds(a.rows, k.rows, sel).rows;
    } else rows = normalizeGenericAds(platform, item.label, (await wAds(access, item, connector, W_GENERIC_ADS, conn.accounts, o)).rows, sel).rows;
    await replaceAdRows(tenantId, conn.route, platform, c.from, c.to, await withStoredDetail(tenantId, platform, since, rows), sel);
    return rows.length;
  }, 2);
  counts.ads = r.rows;
  return { ok: !r.failures.length, rows: r.rows, counts, from: win.from, to: win.to, notes: [], failures: r.failures };
}

/** The brand's own pages and profiles: account-day totals and posts, one connector at a time. A connector with no account selected is skipped. */
export async function pullSocial(tenantId: string, conn: Connection, item: CatalogItem, access: Access, days: number | undefined, log: PullLog, led?: Ledger): Promise<AdsOutcome> {
  const span = await adsSpan(tenantId, days);
  const notes = new Set<string>();
  const failures: string[] = [];
  const counts = noAdsRows();
  for (const connector of item.windsor) {
    const accounts = conn.accounts.filter((a) => a.connector === connector);
    if (!accounts.length) continue;
    const platform = SOCIAL_PLATFORM[connector] as "facebook" | "instagram" | "youtube" | "linkedin";
    const sel = accounts.map((a) => a.id);
    const name = platform[0].toUpperCase() + platform.slice(1);
    // Fields served for recent days only: the period is cut at that edge and the older part is asked for without them.
    const recent = W_RECENT_ONLY[connector];
    const edge = recent ? iso(today() - recent.days * DAY) : "";
    const r = await eachChunk(`social:${platform}`, recentCut(windows(span.start, span.end, 31), edge), `${name} (organic)`, log, async (c) => {
      const older = !!recent && c.from < edge;
      if (older) notes.add(`${name} gives daily new followers for its last 30 days only — before ${edge} that figure is missing, not zero`);
      const raw = await wAds(access, item, connector, older ? W_SOCIAL[connector].filter((f) => !recent.fields.includes(f)) : W_SOCIAL[connector], accounts, { from: c.from, to: c.to, timeoutMs: 180_000 });
      raw.notes.forEach((x) => notes.add(x));
      const nrm = normalizeSocial(platform, raw.rows, sel);
      await replaceSocial(tenantId, conn.route, platform, c.from, c.to, nrm.rows);
      return nrm.rows.length;
    }, 2, led);
    counts.social += r.rows;
    failures.push(...r.failures);
    if (W_POSTS[connector] && !r.failures.some(isAuth)) {
      const p = await eachChunk(`social:${platform}:posts`, windows(span.start, span.end, 92), `${name} (posts)`, log, async (c) => {
        const raw = await wAds(access, item, connector, W_POSTS[connector], accounts, { from: c.from, to: c.to, timeoutMs: 240_000 });
        raw.notes.forEach((x) => notes.add(x));
        const nrm = normalizeSocialPosts(platform, raw.rows, sel);
        await replaceSocialPosts(tenantId, conn.route, platform, c.from, c.to, nrm.rows);
        return nrm.rows.length;
      }, 1, led);
      counts.posts += p.rows;
      if (p.failures.length) notes.add(`${name} posts could not be read for ${p.failures.length} period(s) (${p.failures[0].split(": ").slice(1).join(": ")}) — they are missing, not zero`);
    }
  }
  return { ok: !failures.length, rows: counts.social + counts.posts, counts, from: span.start, to: span.end, notes: [...notes], failures };
}

/** A small scoped pull that proves an ads or social connection reaches the brand's own account (used by the access check). */
export async function probeAds(item: CatalogItem, access: Access, accounts: Account[], from: string, to: string): Promise<{ connector: string; rows: Raw[]; notes: string[] }[]> {
  const out: { connector: string; rows: Raw[]; notes: string[] }[] = [];
  for (const connector of item.windsor) {
    const some = accounts.filter((a) => item.windsor.length === 1 || a.connector === connector);
    if (!some.length) continue;
    const fields = item.feeds === "social" ? W_SOCIAL[connector] : ["account_id", "campaign", "date", "spend", "impressions", "clicks"];
    const r = await wAds(access, item, connector, fields, some, { from, to, timeoutMs: 120_000 });
    out.push({ connector, rows: r.rows, notes: r.notes });
  }
  return out;
}
