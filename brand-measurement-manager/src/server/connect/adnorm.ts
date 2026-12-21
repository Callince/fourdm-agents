/**
 * Pure row normalisers for paid media and organic social: source rows (Windsor field names) → ad_rows, ad_reach,
 * ad_search_terms, ad_keywords, ad_impression_share, ad_account_totals, social_rows, social_posts.
 * No I/O here, so the tests exercise it directly. Ported from the sibling Campaign Manager (whose Meta, Google Ads,
 * Facebook Page and Instagram field names were measured on the live API) and extended for the brief's tables.
 *
 * Rules: every function drops rows whose account is not one the brand selected (defence in depth on top of the
 * server-side `select_accounts` scoping) and reports how many. Nothing is invented: an additive count the source
 * did not send is 0 (that is what "no rows" means); a rate, a score or a state it did not send is null.
 * Each normaliser reads a field under every name it is known by, so a renamed field does not silently become 0.
 */

import { isoDate } from "./normalize";
import { normAccount } from "./windsor";

type Raw = Record<string, unknown>;
const n = (v: unknown) => {
  if (typeof v === "number") return Number.isFinite(v) ? v : 0;
  if (v == null || v === "") return 0;
  const x = Number(String(v).replace(/[,%\s]/g, ""));
  return Number.isFinite(x) ? x : 0;
};
const nn = (v: unknown): number | null => (v == null || v === "" || (typeof v === "number" && !Number.isFinite(v)) ? null : Number.isFinite(Number(String(v).replace(/[,%\s]/g, ""))) ? Number(String(v).replace(/[,%\s]/g, "")) : null);
const s = (v: unknown, max = 500) => (v == null ? "" : String(v).trim().slice(0, max));
const pick = (r: Raw, ...keys: string[]): unknown => {
  for (const k of keys) if (r[k] !== undefined && r[k] !== null && r[k] !== "") return r[k];
  return undefined;
};
const has = (r: Raw, ...keys: string[]) => pick(r, ...keys) !== undefined;
const monthOf = (date: string) => `${date.slice(0, 7)}-01`;

export type AdRow = {
  platform: string; medium: string; account_id: string; campaign: string; campaign_objective: string; adset: string; audience: string; ad: string; narrative: string; date: string;
  spend: number; impressions: number; reach: number; clicks: number; leads: number; conversions: number; revenue: number; video_views: number;
  currency: string; campaign_ext_id: string; adset_ext_id: string; ad_ext_id: string; campaign_type: string; format: string; placement: string; device: string; landing_url: string;
  link_clicks: number; engagements: number; thruplays: number; purchases: number; installs: number; creative_url: string;
};
export type ReachRow = { platform: string; account_id: string; level: string; campaign: string; adset: string; ad: string; period_start: string; period_end: string; reach: number | null; frequency: number | null; impressions: number | null; spend: number | null };
export type SearchTermRow = { platform: string; account_id: string; campaign: string; adgroup: string; search_term: string; match_type: string; month: string; spend: number; impressions: number; clicks: number; conversions: number; revenue: number };
export type KeywordRow = { platform: string; account_id: string; campaign: string; adgroup: string; keyword: string; match_type: string; month: string; quality_score: number | null; expected_ctr: string | null; ad_relevance: string | null; landing_page_experience: string | null; spend: number; impressions: number; clicks: number; conversions: number };
export type ImpressionShareRow = { platform: string; account_id: string; campaign: string; date: string; impression_share: number | null; lost_budget: number | null; lost_rank: number | null; top_share: number | null; abs_top_share: number | null; impressions: number; spend: number };
export type AccountTotalRow = { platform: string; account_id: string; currency: string; month: string; spend: number; impressions: number; clicks: number };
export type SocialRow = { platform: string; account_id: string; account_name: string; date: string; reach: number | null; impressions: number | null; engagements: number | null; followers: number | null; new_followers: number | null; profile_views: number | null; video_views: number | null };
export type SocialPostRow = { platform: string; account_id: string; post_id: string; date: string; post_type: string; text: string; url: string; reach: number | null; impressions: number | null; likes: number | null; comments: number | null; shares: number | null; saves: number | null; video_views: number | null };
export type Normalised<T> = { rows: T[]; dropped: number; skipped: number };

const ADDITIVE = ["spend", "impressions", "reach", "clicks", "leads", "conversions", "revenue", "video_views", "link_clicks", "engagements", "thruplays", "purchases", "installs"] as const;
const TEXT_FILL = ["narrative", "audience", "campaign_objective", "currency", "campaign_ext_id", "adset_ext_id", "ad_ext_id", "campaign_type", "format", "landing_url", "creative_url"] as const;

function scope<T extends Raw>(rows: T[], accounts: string[]) {
  const want = new Set(accounts.map(normAccount));
  const kept = rows.filter((r) => want.has(normAccount(r.account_id)));
  return { kept, dropped: rows.length - kept.length };
}

/** One row per platform × account × campaign × ad set × ad × placement × device × day. */
export function sumAds(rows: AdRow[]): AdRow[] {
  const by = new Map<string, AdRow>();
  for (const r of rows) {
    const k = [r.platform, r.account_id, r.campaign, r.adset, r.ad, r.medium, r.placement, r.device, r.date].join("\u0001");
    const a = by.get(k);
    if (!a) by.set(k, { ...r });
    else {
      for (const f of ADDITIVE) a[f] += r[f];
      for (const f of TEXT_FILL) if (!a[f]) a[f] = r[f];
    }
  }
  return [...by.values()];
}

// ───────────── Meta ─────────────

const title = (t: string) => t.replace(/_/g, " ").replace(/\b[a-z]/g, (c) => c.toUpperCase());
const META_PLATFORM: Record<string, string> = { facebook: "Facebook", instagram: "Instagram", audience_network: "Audience Network", messenger: "Messenger", threads: "Threads", whatsapp: "WhatsApp" };
const META_POSITION: Record<string, string> = {
  feed: "Feed", facebook_reels: "Reels", instagram_reels: "Reels", facebook_stories: "Stories", instagram_stories: "Stories", instream_video: "In-stream video",
  instagram_explore: "Explore", instagram_explore_grid_home: "Explore home", marketplace: "Marketplace", video_feeds: "Video feeds", right_hand_column: "Right column",
  search: "Search results", facebook_profile_feed: "Profile feed", instagram_profile_feed: "Profile feed", facebook_reels_overlay: "Reels overlay",
  an_classic: "Native, banner & interstitial", rewarded_video: "Rewarded video", messenger_inbox: "Inbox", messenger_stories: "Stories", facebook_notification: "Notification",
  instagram_profile_reels: "Profile reels", threads_feed: "Feed", biz_disco_feed: "Business explore",
};
/** ("instagram", "instagram_reels") → "Instagram Reels". Without a placement breakdown → "Meta". */
export function metaMedium(publisher: unknown, position: unknown): string {
  const p = s(publisher).toLowerCase();
  const pos = s(position).toLowerCase();
  if (!p && !pos) return "Meta";
  if (!p || p === "unknown") return pos && pos !== "unknown" ? `Meta ${META_POSITION[pos] ?? title(pos)}` : "Meta (placement not reported)";
  const pl = META_PLATFORM[p] ?? title(p);
  if (!pos || pos === "unknown") return pl;
  return `${pl} ${META_POSITION[pos] ?? title(pos.replace(new RegExp(`^${p}_`), ""))}`;
}

/** Ad set targeting JSON → one readable line (what the platform exposes; nothing inferred). */
export function describeTargeting(raw: unknown): string {
  let t: Record<string, unknown> | null = null;
  if (raw && typeof raw === "object") t = raw as Record<string, unknown>;
  else if (typeof raw === "string" && raw.trim().startsWith("{")) {
    try {
      t = JSON.parse(raw);
    } catch {}
  }
  if (!t) return "";
  const out: string[] = [];
  const names = (v: unknown, max = 3) => {
    const a = Array.isArray(v) ? v.map((x) => s((x as Raw)?.name ?? (typeof x === "string" ? x : ""), 60)).filter(Boolean) : [];
    return a.length > max ? `${a.slice(0, max).join(", ")} +${a.length - max}` : a.join(", ");
  };
  if (t.age_min || t.age_max) out.push(`Age ${t.age_min ?? 18}–${t.age_max ?? "65+"}`);
  const g = Array.isArray(t.genders) ? (t.genders as unknown[]).map(Number) : [];
  out.push(g.length === 1 ? (g[0] === 1 ? "Men" : g[0] === 2 ? "Women" : "All genders") : "All genders");
  const geo = (t.geo_locations ?? {}) as Raw;
  const places = [Array.isArray(geo.countries) ? (geo.countries as unknown[]).map((c) => s(c, 8)).join(", ") : "", names(geo.regions), names(geo.cities), Array.isArray(geo.custom_locations) && geo.custom_locations.length ? `${geo.custom_locations.length} pin location(s)` : ""].filter(Boolean);
  if (places.length) out.push(places.join("; "));
  const interests = Array.isArray(t.flexible_spec) ? (t.flexible_spec as Raw[]).flatMap((f) => [...(Array.isArray(f.interests) ? f.interests : []), ...(Array.isArray(f.behaviors) ? f.behaviors : [])]) : [];
  if (interests.length) out.push(`Interests: ${names(interests, 5)}`);
  if (Array.isArray(t.custom_audiences) && t.custom_audiences.length) out.push(`Custom audiences: ${names(t.custom_audiences) || t.custom_audiences.length}`);
  if (Array.isArray(t.excluded_custom_audiences) && t.excluded_custom_audiences.length) out.push(`Excludes ${t.excluded_custom_audiences.length} audience(s)`);
  if (Number((t.targeting_automation as Raw | undefined)?.advantage_audience) === 1) out.push("Advantage+ audience");
  return out.join(" · ").slice(0, 400);
}

/**
 * Meta lead count — measured by the sibling app, not assumed (5 ad accounts, 7 days, 2026-11-14):
 *  - `actions_lead` is Meta's TOTAL and already contains website-pixel leads and on-Facebook form leads; adding the
 *    parts on top would double it. Standard leads = max(actions_lead, pixel + onsite) — the max covers a source that
 *    returns only the parts.
 *  - custom conversions are a separate count and are NOT added on top; but a leads-objective campaign that reports no
 *    standard lead at all is optimising for a custom conversion — for those campaigns the custom conversions ARE the leads.
 */
export const metaStandardLeads = (r: Raw) => Math.max(n(r.actions_lead), n(r.actions_offsite_conversion_fb_pixel_lead) + n(r.actions_onsite_conversion_lead_grouped));
const isLeadObjective = (o: unknown) => /lead/i.test(s(o));
const campKey = (r: Raw) => `${normAccount(r.account_id)}\u0001${s(r.campaign)}`;
export function metaCustomLeadCampaigns(rows: Raw[], knownStandard: Set<string> = new Set()): Set<string> {
  const custom = new Map<string, number>();
  for (const r of rows) {
    const k = campKey(r);
    if (metaStandardLeads(r) > 0) knownStandard.add(k);
    if (isLeadObjective(r.campaign_objective ?? r.objective)) custom.set(k, (custom.get(k) ?? 0) + n(r.actions_offsite_conversion_fb_pixel_custom));
  }
  return new Set([...custom].filter(([k, v]) => v > 0 && !knownStandard.has(k)).map(([k]) => k));
}

export type CreativeLookup = Map<string, { narrative: string; audience: string; format: string; landing_url: string; creative_url: string }>;
const adKey = (account: unknown, campaign: unknown, adset: unknown, ad: unknown) => [normAccount(account), s(campaign), s(adset), s(ad)].join("\u0001");
/** What kind of creative an ad is, from what the platform says about it. '' when it does not say. */
export function metaFormat(r: Raw): string {
  const t = s(pick(r, "object_type", "creative_object_type", "ad_format", "format"), 60).toLowerCase();
  if (/video/.test(t) || has(r, "video_id")) return "video";
  if (/carousel|multi_share/.test(t)) return "carousel";
  if (/collection|instant/.test(t)) return "collection";
  if (/photo|image|share|status|link/.test(t)) return "image";
  return "";
}

/** Creative copy, targeting, format and link per ad (a no-date pull). */
export function metaCreativeLookup(rows: Raw[], accounts: string[]): CreativeLookup {
  const m: CreativeLookup = new Map();
  for (const r of scope(rows, accounts).kept) {
    const narrative = [s(r.title, 200), s(r.body, 400).replace(/\s+/g, " ")].filter(Boolean).join(" — ").slice(0, 500);
    const k = adKey(r.account_id, r.campaign, r.adset_name, r.ad_name);
    const cur = m.get(k);
    const next = { narrative, audience: describeTargeting(r.adset_targeting), format: metaFormat(r), landing_url: s(pick(r, "website_destination_url", "link_url", "object_url", "destination_url"), 800), creative_url: s(pick(r, "thumbnail_url", "image_url"), 800) };
    if (!cur) m.set(k, next);
    else m.set(k, { narrative: cur.narrative || next.narrative, audience: cur.audience || next.audience, format: cur.format || next.format, landing_url: cur.landing_url || next.landing_url, creative_url: cur.creative_url || next.creative_url });
  }
  return m;
}

const META_TYPE = (objective: string) => (/lead/i.test(objective) ? "lead_form" : /app/i.test(objective) ? "app" : /sales|conversion|catalog/i.test(objective) ? "sales" : "social");

export function normalizeMetaAds(rows: Raw[], accounts: string[], creatives: CreativeLookup = new Map(), knownStandard: Set<string> = new Set()): Normalised<AdRow> & { customLeadCampaigns: number } {
  const { kept, dropped } = scope(rows, accounts);
  const customIsLead = metaCustomLeadCampaigns(kept, knownStandard);
  const out: AdRow[] = [];
  let skipped = 0;
  for (const r of kept) {
    const date = isoDate(r.date);
    if (!date) {
      skipped++;
      continue;
    }
    const c = creatives.get(adKey(r.account_id, r.campaign, r.adset_name, r.ad_name));
    const leads = customIsLead.has(campKey(r)) ? n(r.actions_offsite_conversion_fb_pixel_custom) : metaStandardLeads(r);
    const purchases = n(pick(r, "actions_offsite_conversion_fb_pixel_purchase", "actions_purchase", "actions_omni_purchase"));
    const installs = n(pick(r, "actions_mobile_app_install", "actions_app_install", "actions_omni_app_install"));
    const objective = s(r.campaign_objective ?? r.objective, 80);
    const clicks = n(r.clicks);
    const medium = metaMedium(r.publisher_platform, r.platform_position);
    out.push({
      platform: "meta", medium, account_id: s(r.account_id, 80), campaign: s(r.campaign) || "(no campaign name)", campaign_objective: objective,
      adset: s(r.adset_name), audience: c?.audience ?? describeTargeting(r.adset_targeting), ad: s(r.ad_name),
      narrative: c?.narrative ?? [s(r.title, 200), s(r.body, 400)].filter(Boolean).join(" — "), date,
      spend: n(r.spend), impressions: n(r.impressions),
      // Stored per row as the platform reported it. Reach is NOT additive across days or placements (see ad_reach).
      reach: n(r.reach),
      // `clicks` is "clicks (all)" — it also counts likes and expands; `link_clicks` is what a CPC is quoted on and
      // what should arrive on the site. Where the source has no link-click field, all clicks stand in for it.
      clicks, link_clicks: has(r, "link_clicks", "inline_link_clicks", "actions_link_click") ? n(pick(r, "link_clicks", "inline_link_clicks", "actions_link_click")) : clicks,
      leads, conversions: leads + purchases + installs, revenue: n(pick(r, "action_values_purchase", "action_values_omni_purchase", "action_values_offsite_conversion_fb_pixel_purchase")),
      video_views: n(pick(r, "actions_video_view", "video_views")), thruplays: n(pick(r, "video_thruplay_watched_actions_video_view", "video_thruplay_watched_actions", "thruplays")),
      engagements: n(pick(r, "actions_post_engagement", "post_engagement", "inline_post_engagement")), purchases, installs,
      currency: s(pick(r, "account_currency", "currency"), 8).toUpperCase(), campaign_ext_id: s(r.campaign_id, 80), adset_ext_id: s(pick(r, "adset_id"), 80), ad_ext_id: s(pick(r, "ad_id"), 80),
      campaign_type: META_TYPE(objective), format: c?.format || metaFormat(r), placement: medium === "Meta" ? "" : medium, device: s(pick(r, "impression_device", "device_platform"), 40).toLowerCase(),
      landing_url: c?.landing_url ?? "", creative_url: c?.creative_url ?? "",
    });
  }
  return { rows: sumAds(out), dropped, skipped, customLeadCampaigns: customIsLead.size };
}

// ───────────── Google Ads ─────────────

const GOOGLE_CHANNEL: Record<string, [string, string]> = {
  SEARCH: ["Search", "search"], PERFORMANCE_MAX: ["Performance Max", "pmax"], DISPLAY: ["Display", "display"], VIDEO: ["YouTube", "video"], DEMAND_GEN: ["Demand Gen", "demand_gen"],
  DISCOVERY: ["Demand Gen", "demand_gen"], SHOPPING: ["Shopping", "shopping"], MULTI_CHANNEL: ["App", "app"], LOCAL: ["Local", "local"], SMART: ["Smart", "smart"],
};
export const googleMedium = (channel: unknown) => {
  const c = s(channel).toUpperCase();
  return c ? (GOOGLE_CHANNEL[c]?.[0] ?? title(c.toLowerCase())) : "Google Ads";
};
export const googleType = (channel: unknown) => GOOGLE_CHANNEL[s(channel).toUpperCase()]?.[1] ?? s(channel).toLowerCase();
const googleDevice = (v: unknown) => {
  const d = s(v, 40).toLowerCase();
  return /mobile/.test(d) ? "mobile" : /tablet/.test(d) ? "tablet" : /desktop|computer/.test(d) ? "desktop" : /tv|connected/.test(d) ? "tv" : d === "other" || d === "unknown" || d === "unspecified" ? "" : d;
};

/** Responsive-search-ad headline assets → "Headline one | Headline two | Headline three". */
export function headlineText(v: unknown): string {
  if (v == null || v === "") return "";
  let x: unknown = v;
  if (typeof v === "string" && /^[\[{]/.test(v.trim())) {
    try {
      x = JSON.parse(v);
    } catch {
      // Python-repr style list from the connector: pull the quoted texts out.
      const m = [...v.matchAll(/['"]text['"]\s*:\s*['"]([^'"]+)['"]/g)].map((y) => y[1]);
      if (m.length) return m.slice(0, 3).join(" | ").slice(0, 300);
    }
  }
  if (Array.isArray(x)) return x.map((h) => (typeof h === "string" ? h : s((h as Raw)?.text ?? (h as Raw)?.asset_text ?? ""))).filter(Boolean).slice(0, 3).join(" | ").slice(0, 300);
  return s(x, 300);
}
export type HeadlineLookup = Map<string, string>;
export function googleHeadlineLookup(rows: Raw[], accounts: string[]): HeadlineLookup {
  const best = new Map<string, { text: string; spend: number }>();
  for (const r of scope(rows, accounts).kept) {
    const text = headlineText(r.ad_group_ad_ad_responsive_search_ad_headlines ?? r.headline);
    if (!text) continue;
    const k = [normAccount(r.account_id), s(r.campaign), s(r.ad_group_name)].join("\u0001");
    const cur = best.get(k);
    if (!cur || n(r.spend) > cur.spend) best.set(k, { text, spend: n(r.spend) }); // the ad group's highest-spend ad speaks for it
  }
  return new Map([...best].map(([k, v]) => [k, v.text]));
}

/**
 * Google's audience view → what each ad group is aimed at, in words the campaign reader understands. The leading
 * word is the audience type (the heaviest criterion type by impressions); the segment names follow. Google reports
 * no targeting for Search ad groups without audiences (keywords) or for Performance Max (its own automation).
 */
const GOOGLE_CRITERION: Record<string, [string, string]> = {
  USER_LIST: ["retargeting", "Remarketing"], USER_INTEREST: ["interest", "Interest"], CUSTOM_AFFINITY: ["interest", "Interest"], CUSTOM_INTENT: ["interest", "Interest"],
  CUSTOM_AUDIENCE: ["interest", "Interest"], COMBINED_AUDIENCE: ["interest", "Interest"], LIFE_EVENT: ["interest", "Interest"], DETAILED_DEMOGRAPHIC: ["interest", "Interest"],
  AUDIENCE: ["interest", "Interest"], KEYWORD: ["keyword", "Keyword"], TOPIC: ["interest", "Interest"], PLACEMENT: ["interest", "Interest"],
};
export type AudienceLookup = Map<string, string>;
export function googleAudienceLookup(rows: Raw[], accounts: string[]): AudienceLookup {
  const by = new Map<string, { types: Map<string, number>; names: Map<string, number> }>();
  for (const r of scope(rows, accounts).kept) {
    const t = GOOGLE_CRITERION[s(r.ad_group_criterion_type).toUpperCase()];
    const group = s(r.ad_group_name);
    if (!t || !group) continue;
    const k = `${campKey(r)}\u0001${group}`;
    const cur = by.get(k) ?? { types: new Map(), names: new Map() };
    const w = n(r.impressions) + 1;                       // +1: a criterion with no impressions is still targeted
    cur.types.set(t[1], (cur.types.get(t[1]) ?? 0) + w);
    const name = s(r.ad_group_criterion_display_name, 80);
    if (name && !/::/.test(name) && !/^none$/i.test(name)) cur.names.set(name, (cur.names.get(name) ?? 0) + w);   // "uservertical::90800" is an unresolved id, not a name
    by.set(k, cur);
  }
  const top = (m: Map<string, number>, k: number) => [...m].sort((a, b) => b[1] - a[1]).slice(0, k).map(([x]) => x);
  return new Map([...by].map(([k, v]) => [k, [top(v.types, 1)[0], ...top(v.names, 4)].join(" · ").slice(0, 200)]));
}

/**
 * Google Ads: ad-group rows where they exist; campaign-level rows for campaigns that have no ad groups (Performance
 * Max reports through asset groups, so an ad-group query returns nothing for it). Google exposes "conversions", not
 * "leads" — they are stored in both columns and the pull message says so.
 */
export function normalizeGoogleAds(adGroupRows: Raw[], campaignRows: Raw[], accounts: string[], headlines: HeadlineLookup = new Map(), audiences: AudienceLookup = new Map()): Normalised<AdRow> {
  const a = scope(adGroupRows, accounts);
  const c = scope(campaignRows, accounts);
  const channelOf = new Map<string, string>();
  for (const r of [...c.kept, ...a.kept]) {
    const ch = s(r.advertising_channel_type ?? r.campaign_type);
    if (ch) channelOf.set(campKey(r), ch);
  }
  const covered = new Set(a.kept.map(campKey));
  const out: AdRow[] = [];
  let skipped = 0;
  const push = (r: Raw, adset: string) => {
    const date = isoDate(r.date);
    if (!date) return void skipped++;
    const ck = campKey(r);
    const conv = n(r.conversions);
    const clicks = n(r.clicks);
    const ch = channelOf.get(ck);
    out.push({
      platform: "google_ads", medium: googleMedium(ch), account_id: s(r.account_id, 80), campaign: s(r.campaign) || "(no campaign name)", campaign_objective: s(pick(r, "bidding_strategy_type", "campaign_objective"), 80),
      adset, audience: (adset ? audiences.get(`${ck}\u0001${adset}`) : "") || (/^PERFORMANCE_MAX$/i.test(ch ?? "") ? "Automated · Google chooses who sees Performance Max" : /^SEARCH$/i.test(ch ?? "") && adset ? "Keyword" : ""),
      ad: s(r.ad_name), narrative: adset ? (headlines.get(`${ck}\u0001${adset}`) ?? "") : "", date,
      spend: n(r.spend ?? r.cost), impressions: n(r.impressions), reach: 0, clicks, link_clicks: clicks, leads: conv, conversions: conv,
      revenue: n(r.conversion_value ?? r.conversions_value), video_views: n(r.video_views), thruplays: 0, engagements: n(pick(r, "engagements", "interactions")), purchases: 0, installs: 0,
      currency: s(pick(r, "currency_code", "customer_currency_code", "account_currency_code", "currency"), 8).toUpperCase(), campaign_ext_id: s(r.campaign_id, 80), adset_ext_id: s(pick(r, "ad_group_id"), 80), ad_ext_id: s(pick(r, "ad_id"), 80),
      campaign_type: googleType(ch), format: /^SEARCH$/i.test(ch ?? "") ? "text" : /VIDEO/i.test(ch ?? "") ? "video" : /PERFORMANCE_MAX|DISPLAY|DEMAND/i.test(ch ?? "") ? "responsive" : "", placement: "", device: googleDevice(r.device), landing_url: s(pick(r, "final_urls", "final_url"), 800).replace(/^\[['"]?|['"]?\]$/g, ""), creative_url: "",
    });
  };
  for (const r of a.kept) push(r, s(r.ad_group_name));
  for (const r of c.kept) if (!covered.has(campKey(r))) push(r, "");
  return { rows: sumAds(out), dropped: a.dropped + c.dropped, skipped };
}

/** Any other paid connector (LinkedIn): campaign × day on Windsor's cross-connector basic fields. */
export function normalizeGenericAds(platform: string, label: string, rows: Raw[], accounts: string[]): Normalised<AdRow> {
  const { kept, dropped } = scope(rows, accounts);
  const out: AdRow[] = [];
  let skipped = 0;
  for (const r of kept) {
    const date = isoDate(r.date);
    if (!date) {
      skipped++;
      continue;
    }
    const conv = n(r.conversions);
    const clicks = n(r.clicks);
    out.push({
      platform, medium: label, account_id: s(r.account_id, 80), campaign: s(r.campaign) || "(no campaign name)", campaign_objective: s(r.objective ?? r.campaign_objective, 80),
      adset: s(pick(r, "adset_name", "ad_group_name", "adgroup_name", "campaign_group_name")), audience: "", ad: s(pick(r, "ad_name", "creative_name")), narrative: "", date,
      spend: n(r.spend), impressions: n(r.impressions), reach: n(r.reach), clicks, link_clicks: has(r, "link_clicks", "landing_page_clicks") ? n(pick(r, "link_clicks", "landing_page_clicks")) : clicks,
      leads: has(r, "leads", "one_click_leads") ? n(pick(r, "leads", "one_click_leads")) : conv, conversions: conv, revenue: n(r.conversion_value ?? r.revenue), video_views: n(r.video_views), thruplays: 0,
      engagements: n(pick(r, "engagements", "total_engagements")), purchases: 0, installs: 0, currency: s(pick(r, "currency", "account_currency"), 8).toUpperCase(),
      campaign_ext_id: s(r.campaign_id, 80), adset_ext_id: "", ad_ext_id: "", campaign_type: "social", format: "", placement: "", device: "", landing_url: "", creative_url: "",
    });
  }
  return { rows: sumAds(out), dropped, skipped };
}

// ───────────── reach, search terms, keywords, impression share, account totals ─────────────

/** Reach and frequency for ONE period, as the platform reports them for it (a no-date pull over that period). */
export function normalizeReach(platform: string, rows: Raw[], accounts: string[], period: { from: string; to: string }, level: "account" | "campaign" | "adset"): Normalised<ReachRow> {
  const { kept, dropped } = scope(rows, accounts);
  const by = new Map<string, ReachRow>();
  for (const r of kept) {
    const row: ReachRow = { platform, account_id: s(r.account_id, 80), level, campaign: level === "account" ? "" : s(r.campaign), adset: level === "adset" ? s(r.adset_name) : "", ad: "", period_start: period.from, period_end: period.to,
      reach: nn(pick(r, "reach", "unique_users")), frequency: nn(pick(r, "frequency", "average_impression_frequency_per_user")), impressions: nn(r.impressions), spend: nn(r.spend) };
    if (row.reach == null && row.impressions == null) continue;
    // Frequency is impressions ÷ reach; where the source sent no frequency it is derived, never guessed.
    if (row.frequency == null && row.reach && row.impressions != null) row.frequency = row.impressions / row.reach;
    const k = [row.account_id, row.campaign, row.adset].join("\u0001");
    // One row per entity and period: a second row for the same entity means the source split it further (a breakdown
    // crept in) — reach cannot be summed, so the row with the larger reach is kept.
    const cur = by.get(k);
    if (!cur || (row.reach ?? 0) > (cur.reach ?? 0)) by.set(k, row);
  }
  return { rows: [...by.values()], dropped, skipped: 0 };
}

export function normalizeSearchTerms(rows: Raw[], accounts: string[], month: string): Normalised<SearchTermRow> {
  const { kept, dropped } = scope(rows, accounts);
  const by = new Map<string, SearchTermRow>();
  let skipped = 0;
  for (const r of kept) {
    const term = s(pick(r, "search_term", "search_term_view_search_term", "query"), 400);
    if (!term) {
      skipped++;
      continue;
    }
    const row: SearchTermRow = { platform: "google_ads", account_id: s(r.account_id, 80), campaign: s(r.campaign), adgroup: s(pick(r, "ad_group_name", "adgroup_name")), search_term: term, match_type: s(pick(r, "search_term_match_type", "match_type", "keyword_match_type"), 40).toUpperCase(),
      month, spend: n(r.spend ?? r.cost), impressions: n(r.impressions), clicks: n(r.clicks), conversions: n(r.conversions), revenue: n(r.conversion_value ?? r.conversions_value) };
    const k = [row.account_id, row.campaign, row.adgroup, row.search_term, row.match_type].join("\u0001");
    const a = by.get(k);
    if (!a) by.set(k, row);
    else { a.spend += row.spend; a.impressions += row.impressions; a.clicks += row.clicks; a.conversions += row.conversions; a.revenue += row.revenue; }
  }
  return { rows: [...by.values()], dropped, skipped };
}

const QS_WORD = (v: unknown): string | null => {
  const t = s(v, 40).toUpperCase().replace(/[\s-]+/g, "_");
  return /ABOVE/.test(t) ? "ABOVE_AVERAGE" : /BELOW/.test(t) ? "BELOW_AVERAGE" : /AVERAGE/.test(t) ? "AVERAGE" : null;
};
export function normalizeKeywords(rows: Raw[], accounts: string[], month: string): Normalised<KeywordRow> {
  const { kept, dropped } = scope(rows, accounts);
  const by = new Map<string, KeywordRow>();
  let skipped = 0;
  for (const r of kept) {
    const kw = s(pick(r, "keyword_text", "keyword", "ad_group_criterion_keyword_text"), 300);
    if (!kw) {
      skipped++;
      continue;
    }
    const qs = nn(pick(r, "quality_score", "historical_quality_score", "ad_group_criterion_quality_info_quality_score"));
    const row: KeywordRow = { platform: "google_ads", account_id: s(r.account_id, 80), campaign: s(r.campaign), adgroup: s(pick(r, "ad_group_name", "adgroup_name")), keyword: kw, match_type: s(pick(r, "keyword_match_type", "match_type", "ad_group_criterion_keyword_match_type"), 40).toUpperCase(), month,
      // Google reports no score for a keyword with too few impressions: that is "not rated" (null), never 0.
      quality_score: qs != null && qs >= 1 && qs <= 10 ? qs : null,
      expected_ctr: QS_WORD(pick(r, "search_predicted_ctr", "expected_ctr", "historical_search_predicted_ctr")), ad_relevance: QS_WORD(pick(r, "creative_quality_score", "ad_relevance", "historical_creative_quality_score")),
      landing_page_experience: QS_WORD(pick(r, "post_click_quality_score", "landing_page_experience", "historical_landing_page_quality_score")),
      spend: n(r.spend ?? r.cost), impressions: n(r.impressions), clicks: n(r.clicks), conversions: n(r.conversions) };
    const k = [row.account_id, row.campaign, row.adgroup, row.keyword, row.match_type].join("\u0001");
    const a = by.get(k);
    if (!a) by.set(k, row);
    else { a.spend += row.spend; a.impressions += row.impressions; a.clicks += row.clicks; a.conversions += row.conversions; a.quality_score ??= row.quality_score; a.expected_ctr ??= row.expected_ctr; a.ad_relevance ??= row.ad_relevance; a.landing_page_experience ??= row.landing_page_experience; }
  }
  return { rows: [...by.values()], dropped, skipped };
}

/** An impression-share value → a fraction 0–1. "< 10%", "--" and blanks are null (Google hides small shares); 45.2 and "45.2%" are 0.452. */
export function shareOf(v: unknown): number | null {
  if (v == null || v === "") return null;
  const t = String(v).trim();
  if (/[<>]|--|n\/a/i.test(t)) return null;
  const x = Number(t.replace(/[%,\s]/g, ""));
  if (!Number.isFinite(x) || x < 0) return null;
  return /%/.test(t) || x > 1 ? Math.min(1, x / 100) : x;
}
export function normalizeImpressionShare(rows: Raw[], accounts: string[]): Normalised<ImpressionShareRow> {
  const { kept, dropped } = scope(rows, accounts);
  const out: ImpressionShareRow[] = [];
  let skipped = 0;
  for (const r of kept) {
    const date = isoDate(r.date);
    if (!date) {
      skipped++;
      continue;
    }
    const row: ImpressionShareRow = { platform: "google_ads", account_id: s(r.account_id, 80), campaign: s(r.campaign), date, impression_share: shareOf(pick(r, "search_impression_share", "impression_share")),
      lost_budget: shareOf(pick(r, "search_budget_lost_impression_share", "search_lost_is_budget")), lost_rank: shareOf(pick(r, "search_rank_lost_impression_share", "search_lost_is_rank")),
      top_share: shareOf(pick(r, "search_top_impression_share", "top_impression_share")), abs_top_share: shareOf(pick(r, "search_absolute_top_impression_share", "absolute_top_impression_share")), impressions: n(r.impressions), spend: n(r.spend ?? r.cost) };
    // A campaign that is not a Search campaign has no search impression share at all: no row, rather than a row of nulls.
    if (row.impression_share == null && row.lost_budget == null && row.lost_rank == null) continue;
    out.push(row);
  }
  return { rows: out, dropped, skipped };
}

/** Account-level daily rows (pulled separately from the detail) → one total per account and month. */
export function normalizeAccountTotals(platform: string, rows: Raw[], accounts: string[]): Normalised<AccountTotalRow> {
  const { kept, dropped } = scope(rows, accounts);
  const by = new Map<string, AccountTotalRow>();
  let skipped = 0;
  for (const r of kept) {
    const date = isoDate(r.date);
    if (!date) {
      skipped++;
      continue;
    }
    const k = `${normAccount(r.account_id)}\u0001${monthOf(date)}`;
    const a = by.get(k) ?? { platform, account_id: s(r.account_id, 80), currency: "", month: monthOf(date), spend: 0, impressions: 0, clicks: 0 };
    a.spend += n(r.spend ?? r.cost); a.impressions += n(r.impressions); a.clicks += n(r.clicks);
    a.currency ||= s(pick(r, "account_currency", "currency_code", "customer_currency_code", "currency"), 8).toUpperCase();
    by.set(k, a);
  }
  return { rows: [...by.values()], dropped, skipped };
}

// ───────────── organic social ─────────────

/**
 * Daily organic rows. A metric the source did not return stays null (unknown), never 0. Facebook Page and Instagram
 * field names were measured by the sibling app on Windsor (2026-11-14); YouTube and LinkedIn Page names are read
 * under every name they are known by and have not been pulled live.
 */
export function normalizeSocial(platform: "facebook" | "instagram" | "youtube" | "linkedin", rows: Raw[], accounts: string[]): Normalised<SocialRow> {
  const { kept, dropped } = scope(rows, accounts);
  const out: SocialRow[] = [];
  let skipped = 0;
  const sum = (...v: (number | null)[]) => (v.every((x) => x == null) ? null : v.reduce<number>((t, x) => t + (x ?? 0), 0));
  for (const r of kept) {
    const date = isoDate(r.date);
    if (!date) {
      skipped++;
      continue;
    }
    const base = { platform, account_id: s(r.account_id, 80), account_name: s(r.account_name, 200), date };
    const g = (...k: string[]) => nn(pick(r, ...k));
    out.push(
      platform === "facebook" ? { ...base, reach: g("page_impressions_unique"), impressions: g("page_impressions"), engagements: g("page_post_engagements"), followers: g("page_follows", "page_fans"), new_followers: g("page_daily_follows", "page_fan_adds"), profile_views: g("page_views_total"), video_views: g("page_video_views") }
      : platform === "instagram" ? { ...base, reach: g("reach"), impressions: g("views", "impressions"), engagements: g("total_interactions"), followers: g("followers_count"), new_followers: g("follower_count_1d"), profile_views: g("profile_views"), video_views: null }
      : platform === "youtube" ? { ...base, reach: null, impressions: g("impressions"), engagements: sum(g("likes"), g("comments"), g("shares")), followers: g("subscriber_count", "subscribers"), new_followers: g("subscribers_gained"), profile_views: null, video_views: g("views") }
      : { ...base, reach: g("unique_impressions", "unique_impressions_count"), impressions: g("impressions", "impression_count"), engagements: sum(g("likes", "like_count"), g("comments", "comment_count"), g("shares", "share_count"), g("clicks", "click_count")), followers: g("followers", "follower_count", "total_followers"), new_followers: g("followers_gained", "organic_follower_gain"), profile_views: g("page_views", "all_page_views"), video_views: null },
    );
  }
  return { rows: out, dropped, skipped };
}

/** The brand's own posts (Instagram media, Facebook Page posts, YouTube videos). Read under every name a field is known by. */
export function normalizeSocialPosts(platform: "facebook" | "instagram" | "youtube" | "linkedin", rows: Raw[], accounts: string[]): Normalised<SocialPostRow> {
  const { kept, dropped } = scope(rows, accounts);
  const by = new Map<string, SocialPostRow>();
  let skipped = 0;
  for (const r of kept) {
    const id = s(pick(r, "media_id", "post_id", "video_id", "share_id", "id"), 120);
    const date = isoDate(pick(r, "timestamp", "media_timestamp", "post_created_time", "created_time", "video_published_at", "published_at", "date"));
    if (!id || !date) {
      skipped++;
      continue;
    }
    const g = (...k: string[]) => nn(pick(r, ...k));
    const row: SocialPostRow = {
      platform, account_id: s(r.account_id, 80), post_id: id, date,
      post_type: s(pick(r, "media_product_type", "media_type", "post_type", "status_type", "video_type"), 40).toLowerCase(),
      text: s(pick(r, "media_caption", "caption", "post_message", "message", "video_title", "title", "text"), 2000), url: s(pick(r, "media_permalink", "permalink", "post_permalink_url", "permalink_url", "video_url", "url"), 800),
      reach: g("media_reach", "post_impressions_unique", "reach"), impressions: g("media_views", "media_impressions", "post_impressions", "impressions"), likes: g("media_like_count", "like_count", "post_reactions_like_total", "likes"),
      comments: g("media_comments_count", "comments_count", "post_comments", "comments"), shares: g("media_shares", "post_shares", "shares"), saves: g("media_saved", "saved"), video_views: g("media_video_views", "post_video_views", "video_views", "views"),
    };
    // A dated pull returns one row per post and day: keep the row with the most reach / likes (the cumulative figures).
    const cur = by.get(id);
    if (!cur || (row.reach ?? 0) + (row.likes ?? 0) >= (cur.reach ?? 0) + (cur.likes ?? 0)) by.set(id, row);
  }
  return { rows: [...by.values()], dropped, skipped };
}
