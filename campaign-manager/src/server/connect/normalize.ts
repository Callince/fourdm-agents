/**
 * Pure row normalisers: source rows (Windsor field names — the direct/OAuth clients emit the same
 * shape) → the three warehouse tables. No I/O here, so the test script exercises it directly.
 *
 * Every function drops rows whose account is not one the brand selected (defence in depth on top
 * of the server-side `select_accounts` scoping) and reports how many it dropped.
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
const has = (r: Raw, k: string) => r[k] !== undefined && r[k] !== null && r[k] !== "";

/** "2026-11-12", "20261112", "2026-11-12T00:00:00" → "2026-11-12"; anything else → null. */
export function isoDate(v: unknown): string | null {
  const t = s(v, 40);
  let m = t.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!m) m = t.match(/^(\d{4})(\d{2})(\d{2})/);
  return m ? `${m[1]}-${m[2]}-${m[3]}` : null;
}

export type AdRow = {
  platform: string; medium: string; account_id: string; campaign: string; campaign_objective: string; adset: string; audience: string; ad: string;
  narrative: string; date: string; spend: number; impressions: number; reach: number; clicks: number; /** Every click the platform counts (Meta "Clicks (all)"); `clicks` is link clicks. */ clicks_all: number; leads: number; conversions: number; revenue: number; video_views: number;
};
export type Ga4Row = {
  property_id: string; date: string; hour: number | null; channel: string; source_medium: string; campaign: string; landing_page: string; device: string; city: string;
  sessions: number; engaged_sessions: number; users: number; new_users: number; views: number; key_events: number; leads: number; purchases: number; revenue: number;
};
export type GscRow = { site: string; date: string; query: string; page: string; clicks: number; impressions: number; position: number };
export type SocialRow = { platform: string; account_id: string; account_name: string; date: string; reach: number | null; impressions: number | null; engagements: number | null; followers: number | null; new_followers: number | null; profile_views: number | null };
export type Normalised<T> = { rows: T[]; dropped: number; skipped: number };

const ADDITIVE_AD = ["spend", "impressions", "reach", "clicks", "clicks_all", "leads", "conversions", "revenue", "video_views"] as const;

function scope<T extends Raw>(rows: T[], accounts: string[]) {
  const want = new Set(accounts.map(normAccount));
  const kept = rows.filter((r) => want.has(normAccount(r.account_id)));
  return { kept, dropped: rows.length - kept.length };
}

function sumAds(rows: AdRow[]): AdRow[] {
  const by = new Map<string, AdRow>();
  for (const r of rows) {
    const k = [r.platform, r.medium, r.account_id, r.campaign, r.adset, r.ad, r.date].join("\u0001");
    const a = by.get(k);
    if (!a) by.set(k, { ...r });
    else {
      for (const f of ADDITIVE_AD) a[f] += r[f];
      if (!a.narrative) a.narrative = r.narrative;
      if (!a.audience) a.audience = r.audience;
      if (!a.campaign_objective) a.campaign_objective = r.campaign_objective;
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
 * Meta lead count — measured, not assumed (5 ad accounts, 7 days, 2026-11-14):
 *  - `actions_lead` is Meta's TOTAL and already contains both website-pixel leads
 *    (`actions_offsite_conversion_fb_pixel_lead`) and on-Facebook form leads
 *    (`actions_onsite_conversion_lead_grouped`): lead == pixel + onsite in 42 of 42 campaigns that had
 *    any. Adding the three together would have doubled one account's 11,257 leads to 22,514.
 *    So standard leads = max(actions_lead, pixel + onsite) — the max covers a source that returns
 *    only the parts.
 *  - `actions_offsite_conversion_fb_pixel_custom` is a separate count. Custom conversions can be
 *    anything, so they are NOT added on top of standard leads; but a leads-objective campaign that
 *    reports no standard lead at all is optimising for a custom conversion (seen on a real account:
 *    OUTCOME_LEADS, ₹1.4 lakh spend, actions_lead = 0, 1,921 custom conversions) — for those
 *    campaigns the custom conversions ARE the leads.
 */
export const META_LEAD_FIELDS = ["actions_lead", "actions_offsite_conversion_fb_pixel_lead", "actions_offsite_conversion_fb_pixel_custom", "actions_onsite_conversion_lead_grouped"] as const;
export const metaStandardLeads = (r: Raw) => Math.max(n(r.actions_lead), n(r.actions_offsite_conversion_fb_pixel_lead) + n(r.actions_onsite_conversion_lead_grouped));
const isLeadObjective = (o: unknown) => /lead/i.test(s(o));
const campKey = (r: Raw) => `${normAccount(r.account_id)}\u0001${s(r.campaign)}`;

/**
 * Campaigns whose leads are their custom conversions: leads objective, custom conversions > 0 and
 * no standard lead anywhere in `rows` (nor in `knownStandard`, campaigns already seen with standard
 * leads earlier in the same pull — it is added to as a side effect).
 */
export function metaCustomLeadCampaigns(rows: Raw[], knownStandard: Set<string> = new Set()): Set<string> {
  const custom = new Map<string, number>();
  for (const r of rows) {
    const k = campKey(r);
    if (metaStandardLeads(r) > 0) knownStandard.add(k);
    if (isLeadObjective(r.campaign_objective ?? r.objective)) custom.set(k, (custom.get(k) ?? 0) + n(r.actions_offsite_conversion_fb_pixel_custom));
  }
  return new Set([...custom].filter(([k, v]) => v > 0 && !knownStandard.has(k)).map(([k]) => k));
}

export type CreativeLookup = Map<string, { narrative: string; audience: string }>;
const adKey = (account: unknown, campaign: unknown, adset: unknown, ad: unknown) => [normAccount(account), s(campaign), s(adset), s(ad)].join("\u0001");

/** Creative copy + targeting per ad (a no-date pull): the "narrative" and "audience" of each ad. */
export function metaCreativeLookup(rows: Raw[], accounts: string[]): CreativeLookup {
  const m: CreativeLookup = new Map();
  for (const r of scope(rows, accounts).kept) {
    const head = s(r.title, 200);
    const body = s(r.body, 400).replace(/\s+/g, " ");
    const narrative = [head, body].filter(Boolean).join(" — ").slice(0, 500);
    const audience = describeTargeting(r.adset_targeting);
    const k = adKey(r.account_id, r.campaign, r.adset_name, r.ad_name);
    const cur = m.get(k);
    if (!cur || (!cur.narrative && narrative)) m.set(k, { narrative, audience: audience || cur?.audience || "" });
  }
  return m;
}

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
    const purchases = n(r.actions_offsite_conversion_fb_pixel_purchase);
    out.push({
      platform: "meta",
      medium: metaMedium(r.publisher_platform, r.platform_position),
      account_id: s(r.account_id, 80),
      campaign: s(r.campaign) || "(no campaign name)",
      campaign_objective: s(r.campaign_objective ?? r.objective, 80),
      adset: s(r.adset_name),
      audience: c?.audience ?? describeTargeting(r.adset_targeting),
      ad: s(r.ad_name),
      narrative: c?.narrative ?? [s(r.title, 200), s(r.body, 400)].filter(Boolean).join(" — "),
      date,
      spend: n(r.spend),
      impressions: n(r.impressions),
      // Stored per row as the platform reported it. Reach is NOT additive across days or placements.
      reach: n(r.reach),
      // Link clicks are what a CPC is quoted on; "clicks (all)" also counts likes and expands. When the
      // response has no link_clicks field at all (a source that doesn't expose it) all clicks are used.
      clicks: "link_clicks" in r ? n(r.link_clicks) : n(r.clicks),
      clicks_all: n(r.clicks),
      leads,
      conversions: leads + purchases,
      revenue: n(r.action_values_purchase ?? r.action_values_omni_purchase),
      video_views: n(r.actions_video_view),
    });
  }
  return { rows: sumAds(out), dropped, skipped, customLeadCampaigns: customIsLead.size };
}

// ───────────── Google Ads ─────────────

const GOOGLE_CHANNEL: Record<string, string> = {
  SEARCH: "Search", PERFORMANCE_MAX: "Performance Max", DISPLAY: "Display", VIDEO: "YouTube", DEMAND_GEN: "Demand Gen", DISCOVERY: "Demand Gen", SHOPPING: "Shopping",
  MULTI_CHANNEL: "App", LOCAL: "Local", SMART: "Smart", HOTEL: "Hotel", LOCAL_SERVICES: "Local Services", TRAVEL: "Travel",
};
export const googleMedium = (channel: unknown) => {
  const c = s(channel).toUpperCase();
  return c ? (GOOGLE_CHANNEL[c] ?? title(c.toLowerCase())) : "Google Ads";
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
 * Google Ads: ad-group rows where they exist; campaign-level rows for campaigns that have no ad
 * groups (Performance Max reports through asset groups, so an ad-group query returns nothing for it).
 * Google exposes "conversions", not "leads" — they are stored in both columns and the pull message says so.
 */
export function normalizeGoogleAds(adGroupRows: Raw[], campaignRows: Raw[], accounts: string[], headlines: HeadlineLookup = new Map()): Normalised<AdRow> {
  const a = scope(adGroupRows, accounts);
  const c = scope(campaignRows, accounts);
  const channelOf = new Map<string, string>();
  for (const r of [...c.kept, ...a.kept]) {
    const ch = s(r.advertising_channel_type ?? r.campaign_type);
    if (ch) channelOf.set(`${normAccount(r.account_id)}\u0001${s(r.campaign)}`, ch);
  }
  const covered = new Set(a.kept.map((r) => `${normAccount(r.account_id)}\u0001${s(r.campaign)}`));
  const out: AdRow[] = [];
  let skipped = 0;
  const push = (r: Raw, adset: string) => {
    const date = isoDate(r.date);
    if (!date) return void skipped++;
    const ck = `${normAccount(r.account_id)}\u0001${s(r.campaign)}`;
    const conv = n(r.conversions);
    out.push({
      platform: "google_ads", medium: googleMedium(channelOf.get(ck)), account_id: s(r.account_id, 80), campaign: s(r.campaign) || "(no campaign name)",
      campaign_objective: "", adset, audience: "", ad: s(r.ad_name), narrative: adset ? (headlines.get(`${ck}\u0001${adset}`) ?? "") : "", date,
      spend: n(r.spend ?? r.cost), impressions: n(r.impressions), reach: 0, clicks: n(r.clicks), clicks_all: n(r.clicks), leads: conv, conversions: conv,
      revenue: n(r.conversion_value ?? r.conversions_value), video_views: n(r.video_views),
    });
  };
  for (const r of a.kept) push(r, s(r.ad_group_name));
  for (const r of c.kept) if (!covered.has(`${normAccount(r.account_id)}\u0001${s(r.campaign)}`)) push(r, "");
  return { rows: sumAds(out), dropped: a.dropped + c.dropped, skipped };
}

/** Any other paid connector: campaign × day on Windsor's cross-connector basic fields. */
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
    out.push({
      platform, medium: label, account_id: s(r.account_id, 80), campaign: s(r.campaign) || "(no campaign name)", campaign_objective: s(r.objective ?? r.campaign_objective, 80),
      adset: s(r.adset_name ?? r.ad_group_name ?? r.adgroup_name), audience: "", ad: s(r.ad_name), narrative: "", date,
      spend: n(r.spend), impressions: n(r.impressions), reach: n(r.reach), clicks: n(r.clicks), clicks_all: n(r.clicks), leads: has(r, "leads") ? n(r.leads) : conv, conversions: conv, revenue: n(r.conversion_value ?? r.revenue), video_views: n(r.video_views),
    });
  }
  return { rows: sumAds(out), dropped, skipped };
}

// ───────────── GA4 ─────────────

const GA4_ADDITIVE = ["sessions", "engaged_sessions", "users", "new_users", "views", "key_events", "leads", "purchases", "revenue"] as const;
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

/**
 * GA4 traffic rows. `users` is stored per row as GA4 reported it for that row's dimension
 * combination — it is not additive across rows (sessions, views and events are).
 * `leadRows` are rows of lead events (event_count per dimension combination); they become extra
 * rows that carry only `leads`, so sums by any stored dimension stay exact without guessing how
 * events split across the dimensions the event pull did not ask for.
 */
export function normalizeGa4(rows: Raw[], accounts: string[], opts: { hourly?: boolean; leadRows?: Raw[]; leadEvents?: string[] } = {}): Normalised<Ga4Row> {
  const { kept, dropped } = scope(rows, accounts);
  const out: Ga4Row[] = [];
  let skipped = 0;
  const dims = (r: Raw, date: string): Pick<Ga4Row, "property_id" | "date" | "hour" | "channel" | "source_medium" | "campaign" | "landing_page" | "device" | "city"> => ({
    property_id: s(r.account_id, 80), date, hour: opts.hourly ? hourOf(r.hour) : null,
    channel: s(r.session_default_channel_group ?? r.default_channel_group, 120), source_medium: s(r.session_source_medium ?? r.source_medium, 200),
    // Windsor's `device` is the handset MODEL (measured: 'Galaxy M16 5G'); the category is `devicecategory`.
    campaign: s(r.campaign ?? r.session_campaign_name, 300), landing_page: s(r.landing_page, 500), device: s(r.devicecategory ?? r.device_category, 40).toLowerCase(), city: s(r.city, 120),
  });
  for (const r of kept) {
    const date = isoDate(r.date);
    if (!date || (opts.hourly && hourOf(r.hour) == null)) {
      skipped++;
      continue;
    }
    out.push({
      ...dims(r, date), sessions: n(r.sessions), engaged_sessions: n(r.engaged_sessions), users: n(r.totalusers ?? r.users), new_users: n(r.newusers), views: n(r.screen_page_views),
      key_events: n(r.conversions ?? r.key_events), leads: 0, purchases: n(r.ecommerce_purchases ?? r.transactions), revenue: n(r.purchase_revenue),
    });
  }
  let d2 = 0;
  if (opts.leadRows?.length) {
    const want = new Set((opts.leadEvents ?? DEFAULT_LEAD_EVENTS).map((e) => e.toLowerCase()));
    const l = scope(opts.leadRows, accounts);
    d2 = l.dropped;
    for (const r of l.kept) {
      if (!want.has(s(r.event_name).toLowerCase())) continue;
      const date = isoDate(r.date);
      const count = n(r.event_count);
      if (!date || !count || (opts.hourly && hourOf(r.hour) == null)) continue;
      out.push({ ...dims(r, date), sessions: 0, engaged_sessions: 0, users: 0, new_users: 0, views: 0, key_events: 0, leads: count, purchases: 0, revenue: 0 });
    }
  }
  return { rows: sumGa4(out), dropped: dropped + d2, skipped };
}

/** GA4's recommended lead event. A brand can add its own event names on the GA4 card. */
export const DEFAULT_LEAD_EVENTS = ["generate_lead"];

/**
 * Last resort after the field-by-field folds below: those only help when ONE field is driving the
 * row count on its own. A brand whose traffic is spread across city AND source AND page AND campaign
 * all at once keeps just as many rows even after every single field is folded, because the rows still
 * differ by some OTHER field. This guarantees the cap regardless of which field(s) it is: keep the
 * highest-volume rows, and collapse every other field on the rest — leaving only property, date, hour,
 * channel and device, which are few enough on any property that the result can never be over cap.
 */
function foldGa4Rest(cur: Ga4Row[], cap: number): Ga4Row[] {
  if (cur.length <= cap) return cur;
  const top = new Set([...cur].sort((a, b) => b.sessions + b.leads - (a.sessions + a.leads)).slice(0, Math.max(0, cap - 1)));
  return sumGa4(cur.map((r) => (top.has(r) ? r : { ...r, city: "(other)", campaign: "(other)", landing_page: "(other)", source_medium: "(other)" })));
}

/**
 * Bound a GA4 chunk without losing a single session: when there are more rows than `cap`, the long
 * tail of sources, cities, campaigns and landing pages is relabelled "(other)" and re-summed, then
 * (if that still isn't enough — traffic spread across several fields at once) the remaining long tail
 * is collapsed on every field together. Totals are unchanged.
 */
export function foldGa4(rows: Ga4Row[], cap: number): { rows: Ga4Row[]; folded: string[] } {
  const folded: string[] = [];
  let cur = rows;
  const fold = (field: "city" | "landing_page" | "campaign" | "source_medium", keep: number) => {
    const vol = new Map<string, number>();
    for (const r of cur) vol.set(r[field], (vol.get(r[field]) ?? 0) + r.sessions + r.leads);
    if (vol.size <= keep) return;
    const top = new Set([...vol].sort((a, b) => b[1] - a[1]).slice(0, keep).map((x) => x[0]));
    cur = sumGa4(cur.map((r) => (top.has(r[field]) ? r : { ...r, [field]: "(other)" })));
    const label = field === "city" ? "cities" : field === "landing_page" ? "landing pages" : field === "campaign" ? "campaigns" : "sources";
    folded.push(`${label} beyond the top ${keep}`);
  };
  if (cur.length > cap) fold("source_medium", 80);
  if (cur.length > cap) fold("city", 60);
  if (cur.length > cap) fold("campaign", 40);
  if (cur.length > cap) fold("landing_page", 300);
  if (cur.length > cap) fold("source_medium", 20);
  if (cur.length > cap) fold("city", 15);
  if (cur.length > cap) fold("landing_page", 80);
  if (cur.length > cap) {
    cur = foldGa4Rest(cur, cap);
    folded.push("the long tail (several fields at once)");
  }
  return { rows: cur, folded: [...new Set(folded)] };
}

// ───────────── Search Console ─────────────

const unweight = (r: GscRow & { w: number }): GscRow => ({ site: r.site, date: r.date, query: r.query, page: r.page, clicks: r.clicks, impressions: r.impressions, position: r.position });

export function normalizeGsc(rows: Raw[], accounts: string[]): Normalised<GscRow> {
  const { kept, dropped } = scope(rows, accounts);
  const by = new Map<string, GscRow & { w: number }>();
  let skipped = 0;
  for (const r of kept) {
    const date = isoDate(r.date);
    if (!date) {
      skipped++;
      continue;
    }
    const g = { site: s(r.account_id, 300), date, query: s(r.query, 500), page: s(r.page, 800), clicks: n(r.clicks), impressions: n(r.impressions), position: n(r.position) };
    const k = [g.site, g.date, g.query, g.page].join("\u0001");
    const a = by.get(k);
    if (!a) by.set(k, { ...g, w: g.position * g.impressions });
    else {
      a.clicks += g.clicks;
      a.w += g.position * g.impressions;
      a.impressions += g.impressions;
      a.position = a.impressions ? a.w / a.impressions : a.position; // impression-weighted
    }
  }
  return { rows: [...by.values()].map(unweight), dropped, skipped };
}

/**
 * Bound a Search Console chunk: beyond `cap` rows the lowest-impression rows are folded into one
 * "(long tail)" row per site and day (clicks and impressions summed, position impression-weighted),
 * so daily totals stay exact while the table stays loadable.
 */
export function foldGsc(rows: GscRow[], cap: number): { rows: GscRow[]; folded: number } {
  if (rows.length <= cap) return { rows, folded: 0 };
  const sorted = [...rows].sort((a, b) => b.clicks - a.clicks || b.impressions - a.impressions);
  const keep = sorted.slice(0, cap);
  const tail = new Map<string, GscRow & { w: number }>();
  for (const r of sorted.slice(cap)) {
    const k = `${r.site}\u0001${r.date}`;
    const a = tail.get(k) ?? { site: r.site, date: r.date, query: "(long tail)", page: "(long tail)", clicks: 0, impressions: 0, position: 0, w: 0 };
    a.clicks += r.clicks;
    a.impressions += r.impressions;
    a.w += r.position * r.impressions;
    a.position = a.impressions ? a.w / a.impressions : 0;
    tail.set(k, a);
  }
  return { rows: [...keep, ...[...tail.values()].map(unweight)], folded: rows.length - cap };
}

// ───────────── organic social ─────────────

const nn = (v: unknown): number | null => (v == null || v === "" ? null : n(v));

/**
 * Daily organic rows for a Facebook Page or an Instagram profile. A metric the source did not
 * return stays null (unknown), never 0. Field names measured on Windsor 2026-11-14:
 *  facebook_organic: page_impressions_unique, page_impressions, page_post_engagements, page_follows, page_views_total
 *  instagram: reach, views, total_interactions, follower_count_1d (new followers that day); followers_count and
 *  profile_views came back null in a dated pull.
 */
export function normalizeSocial(platform: "facebook" | "instagram", rows: Raw[], accounts: string[]): Normalised<SocialRow> {
  const { kept, dropped } = scope(rows, accounts);
  const out: SocialRow[] = [];
  let skipped = 0;
  for (const r of kept) {
    const date = isoDate(r.date);
    if (!date) {
      skipped++;
      continue;
    }
    const base = { platform, account_id: s(r.account_id, 80), account_name: s(r.account_name, 200), date };
    out.push(
      platform === "facebook"
        ? { ...base, reach: nn(r.page_impressions_unique), impressions: nn(r.page_impressions), engagements: nn(r.page_post_engagements), followers: nn(r.page_follows ?? r.page_fans), new_followers: nn(r.page_daily_follows), profile_views: nn(r.page_views_total) }
        : { ...base, reach: nn(r.reach), impressions: nn(r.views ?? r.impressions), engagements: nn(r.total_interactions), followers: nn(r.followers_count), new_followers: nn(r.follower_count_1d), profile_views: nn(r.profile_views) },
    );
  }
  return { rows: out, dropped, skipped };
}
