import "server-only";
import { sys } from "../db";
import type { Campaign } from "../campaigns";
import type { Geo } from "../geo";
import { BRAND_GOOGLE_ADS, BRAND_META_ADS, UNIT, type RunCaps } from "../providers/plan";
import { apifyRun, dfs, ProviderUnavailable } from "../providers";
import { ADS_READ, freshPulls, type Fresh } from "./cache";
import { day, dfsHistory, dfsRanked, fbComment, fbPost, googleAd, metaAd, normalisedShare } from "./normalise";
import { closeMissing, recordPull, replaceSerp, upsertAds, upsertComments, upsertPosts, upsertSeo, type AdRow, type PostRow } from "./store";
import { daysAgo, entitiesFor, isoDay, KIND_LABEL, type Entity, type PullKind } from "./util";
import { steadyFetch } from "../steady";

/**
 * S3 procurement for a REAL brand (SPEC "Data procurement"). Routes, exactly:
 *   competitor Meta ads      Apify automation-lab/facebook-ads-library   (fallback apify/facebook-ads-scraper)
 *   competitor Google ads    Apify silva95gustavo/google-ads-scraper      (fallback scrapesage/google-ads-transparency-scraper)
 *   Facebook posts, comments Apify apify/facebook-posts-scraper, apify/facebook-comments-scraper — Deep runs only
 *   Instagram, YouTube       Instagram Business Discovery, YouTube Data API (free; through the provider functions)
 *   search presence          DataForSEO Labs
 * Rules that keep the spend near zero: a competitor fresh in the shared 7-day cache is not pulled again (for any
 * brand); only active ads, newest first, capped per competitor; ALL stale competitors go into ONE actor run per job at
 * the lowest memory setting; a fallback actor runs only when the canary on the primary fails.
 *
 * NOT exercised against the live services in this build (no paid call was allowed). Actor inputs follow the public
 * input schemas read on 26 Nov 2026; answers are read by the defensive normalisers in ./normalise.
 */
export type PullLine = { competitor: string; key: string; kind: PullKind; items: number; cached: boolean; cost_usd: number | null; ok: boolean; note: string; source: string };
export type Procured = {
  pulls: PullLine[]; brand_footprint: { meta_ads: number; google_ads: number; source: string }; cache_hits: number; partial: boolean;
  canary: { ok: boolean; note: string }; seo: { domains: number; source: string }; serp: { keywords: number; date: string | null }; gaps: string[]; sources: string[];
};
export type ProcureCtx = { tenantId: string; campaign: Campaign; caps: RunCaps; geo: Geo; log: (m: string) => void; stopped?: () => boolean };

const ACTORS = {
  meta: { primary: "automation-lab/facebook-ads-library", fallback: "apify/facebook-ads-scraper" },
  google: { primary: "silva95gustavo/google-ads-scraper", fallback: "scrapesage/google-ads-transparency-scraper" },
  fb_posts: "apify/facebook-posts-scraper", fb_comments: "apify/facebook-comments-scraper",
} as const;
/** The lowest memory the ad-library actors are run at (they are HTTP scrapers). One knob, in case an actor needs more. */
const MEMORY_MB = Math.max(128, Number(process.env.PAM_APIFY_MEMORY_MB) || 256);

type RunOpts = { ttlHours?: number; maxItems?: number; timeoutSecs?: number; line?: string; estUsd?: number; memoryMbytes?: number };
/** `apifyRun` as the contract defines it (metered: `line` + `estUsd`; reports `costUsd`). */
const run = apifyRun as unknown as (tenantId: string, actor: string, input: Record<string, unknown>, opts: RunOpts) => Promise<{ items: unknown[]; cached: boolean; costUsd?: number | null }>;

const why = (e: unknown) => (e instanceof ProviderUnavailable ? `${e.message}${e.hint ? ` — ${e.hint}` : ""}` : (e as Error).message);

/**
 * The canary: a free, unauthenticated read of the actor's public record. It fails when the actor is gone, deprecated,
 * or failing most public runs in the last 30 days. If the record cannot be read at all the primary is still used —
 * a costlier fallback is never chosen on a network blip.
 */
export async function canary(actor: string): Promise<{ ok: boolean; note: string }> {
  if (process.env.PAM_PROVIDERS === "off") return { ok: true, note: "canary not run: paid-tool calls are switched off" };
  try {
    const r = await fetch(`https://api.apify.com/v2/acts/${actor.replace("/", "~")}`, { signal: AbortSignal.timeout(15_000), headers: { accept: "application/json" } });
    if (r.status === 404) return { ok: false, note: `${actor} is no longer in the Apify Store` };
    if (!r.ok) return { ok: true, note: `canary could not be read (HTTP ${r.status}); the primary actor is used` };
    const d = ((await r.json()) as { data?: Record<string, unknown> }).data ?? {};
    if (d.isDeprecated === true) return { ok: false, note: `${actor} is marked deprecated` };
    const s = ((d.stats as Record<string, unknown> | undefined)?.publicActorRunStats30Days ?? {}) as Record<string, number>;
    const okRuns = Number(s.SUCCEEDED ?? 0), bad = Number(s.FAILED ?? 0) + Number(s["TIMED-OUT"] ?? 0) + Number(s.ABORTED ?? 0);
    if (okRuns + bad >= 20 && okRuns / (okRuns + bad) < 0.8) return { ok: false, note: `${actor} succeeded in only ${Math.round((okRuns / (okRuns + bad)) * 100)}% of its public runs in the last 30 days` };
    return { ok: true, note: okRuns + bad >= 20 ? `${actor}: ${Math.round((okRuns / (okRuns + bad)) * 100)}% of public runs succeeded in the last 30 days` : `${actor} is live` };
  } catch {
    return { ok: true, note: "canary could not be read; the primary actor is used" };
  }
}

/** The Ad Library reader stops at this many ads for one search or one Page. */
const META_TASK_MAX = 500;
/** How many Pages of one brand are read in full (its own first, then the busiest dealer / regional pages). */
const PAGES_EACH = 3;

function metaInput(actor: string, ents: Entity[], country: string, cap: number, since: string, until: string | null = null): Record<string, unknown> {
  if (actor === ACTORS.meta.primary)
    // Every ad that was live in the period (running or ended), most-seen first — not only what is live today.
    return { searchQueries: ents.map((e) => e.name), searchType: "keyword_exact_phrase", country, activeStatus: "all", mediaType: "all", sortBy: "impressions", onlyAdsNewerThan: since, ...(until ? { onlyAdsOlderThan: until } : {}), maxAds: Math.min(cap, META_TASK_MAX), includeAdDetails: false };
  // apify/facebook-ads-scraper takes Ad Library search URLs.
  const url = (e: Entity) => `https://www.facebook.com/ads/library/?active_status=active&ad_type=all&country=${country}&q=${encodeURIComponent(`"${e.name}"`)}&search_type=keyword_exact_phrase&media_type=all`;
  return { startUrls: ents.map((e) => ({ url: url(e) })), resultsLimit: cap, activeStatus: "active", onlyAdsNewerThan: since, isDetailsPerAd: false, includeAboutPage: false, onlyTotal: false };
}
function googleInput(actor: string, ents: Entity[], region: string, cap: number, since: string): Record<string, unknown> {
  const domains = ents.filter((e) => e.domain).map((e) => e.domain), queries = ents.filter((e) => !e.domain).map((e) => e.name);
  if (actor === ACTORS.google.primary)
    return { ...(domains.length ? { domains } : {}), ...(queries.length ? { queries } : {}), resultsLimit: cap, maxAdvertisersPerQuery: 1, region, startDate: since, skipDetails: false, shouldDownloadAssets: false, shouldDownloadPreviews: false, ocr: false };
  return { ...(domains.length ? { domains } : {}), ...(queries.length ? { queries } : {}), resultType: "ads", region, startDate: since, maxAdsPerSearch: cap, maxAdvertisersPerQuery: 1, includeDetails: false, includeAdText: true };
}

/** One ad-library job: every stale brand in ONE run; the fallback only if the canary (before) or the shape check (after) fails. */
async function adJob(c: ProcureCtx, o: { platform: "meta" | "google"; kind: "meta_ads" | "google_ads"; ents: Entity[]; all: Entity[]; cap: number; line: string; unit: number; runFee: number; fresh: Fresh; out: Procured }) {
  const { platform, kind, ents, cap, out } = o;
  if (!ents.length || cap <= 0) return;
  const country = c.geo.primary.code, today = isoDay(new Date());
  // Incremental: ads active since the oldest earlier pull of these brands; the first pull covers the last six months.
  const prior = await sys<{ since: string | null }>(`select to_char(min(last), 'YYYY-MM-DD') since from (select max(pulled_at) last from market_pulls where competitor_key = any($1::text[]) and kind = $2 and ok and source not like 'demo%' group by competitor_key having count(*) > 0) x`, [ents.map((e) => e.key), kind]);
  const everPulled = await sys<{ n: number }>(`select count(distinct competitor_key)::int n from market_pulls where competitor_key = any($1::text[]) and kind = $2 and ok and source not like 'demo%'`, [ents.map((e) => e.key), kind]);
  // Meta is read for the audit's own period (the brief's dates), every time: an "only what is new since the last pull"
  // read cannot answer how many ads ran in the period. Google keeps the incremental read.
  const briefStart = c.campaign.start_date ?? null, briefEnd = c.campaign.end_date ?? null;
  const until = platform === "meta" && briefEnd && briefEnd < today ? briefEnd : null;
  const since = platform === "meta" ? (briefStart && briefStart <= today ? briefStart : daysAgo(183)) : everPulled[0]?.n === ents.length && prior[0]?.since ? prior[0].since : daysAgo(183);
  const can = await canary(ACTORS[platform].primary);
  if (!out.canary.note || !can.ok) out.canary = { ok: out.canary.ok && can.ok, note: [out.canary.note, can.note].filter(Boolean).join("; ") };
  const order = can.ok ? [ACTORS[platform].primary, ACTORS[platform].fallback] : [ACTORS[platform].fallback];
  const est = ents.length * cap * o.unit + o.runFee;
  let rows: AdRow[] = [], used = "", cost: number | null = null, cached = false, failure = "";
  for (const actor of order) {
    try {
      c.log(`${KIND_LABEL[kind]}: one run of ${actor} for ${ents.length} brand(s), up to ${cap} active ads each, newest first${actor !== ACTORS[platform].primary ? " (fallback actor — the canary on the primary failed)" : ""}.`);
      const r = await run(c.tenantId, actor, platform === "meta" ? metaInput(actor, ents, country, cap, since, until) : googleInput(actor, ents, country, cap, since),
        { line: o.line, estUsd: actor === ACTORS[platform].primary ? est : est * 2, maxItems: ents.length * cap, memoryMbytes: MEMORY_MB, timeoutSecs: 600, ttlHours: 24 * 7 });
      const share = normalisedShare(r.items, platform === "meta" ? ["adArchiveId", "adArchiveID", "ad_archive_id", "adId", "id"] : ["creativeId", "creative_id", "adId", "id"]);
      if (share != null && share < 0.5 && actor === ACTORS[platform].primary) {
        // The run answered, but not in a shape this code can read: that is a failed canary, not an empty library.
        failure = `${actor} returned ${r.items.length} item(s) of which only ${Math.round(share * 100)}% could be read`;
        out.canary = { ok: false, note: [out.canary.note, failure].filter(Boolean).join("; ") };
        c.log(`${failure} — trying the fallback actor once.`);
        continue;
      }
      rows = r.items.map((x) => (platform === "meta" ? metaAd(x, o.all, today) : googleAd(x, o.all, today))).filter((x): x is AdRow & { page_url: string } => !!x);
      used = actor; cost = r.costUsd ?? null; cached = r.cached; failure = "";
      const dropped = r.items.length - rows.length;
      if (dropped > 0) c.log(`${dropped} returned ad(s) were left out: pages that only mention a brand (resellers, publishers), or a maker's ads for other models.`);
      break;
    } catch (e) {
      failure = why(e);
      const budget = e instanceof ProviderUnavailable && (e.reason === "budget" || e.reason === "off" || e.reason === "no_key" || e.reason === "demo" || e.reason === "no_credit" || e.reason === "rejected");
      c.log(`${KIND_LABEL[kind]} could not be pulled with ${actor}: ${failure}`);
      if (budget) break; // a second actor would be refused for the same reason
    }
  }
  if (!used) {
    out.partial = true;
    out.gaps.push(`${KIND_LABEL[kind]} for ${ents.map((e) => e.name).join(", ")}: ${failure || "the pull failed"}`);
    for (const e of ents) {
      await recordPull({ competitor_key: e.key, kind, geo: country, items: 0, cost_usd: null, source: order[0], ok: false, note: failure, by_tenant: c.tenantId });
      out.pulls.push({ competitor: e.name, key: e.key, kind, items: 0, cached: false, cost_usd: null, ok: false, note: failure, source: order[0] });
    }
    return;
  }
  // Meta, second pass: the keyword search told us which Pages each brand advertises from — read those Pages in full.
  let pass: PagePass | null = null;
  if (platform === "meta" && used === ACTORS.meta.primary && !c.stopped?.()) {
    pass = await metaPagePass(c, { ents, all: o.all, line: o.line, unit: o.unit, runFee: o.runFee, cap }, rows as (AdRow & { page_url: string })[], country, since, until, today);
    const have = new Set(pass.rows.map((r) => `${r.competitor_key}|${r.ad_id}`));
    rows = [...pass.rows, ...rows.filter((r) => !have.has(`${r.competitor_key}|${r.ad_id}`))];
    if (pass.cost != null) cost = (cost ?? 0) + pass.cost;
    if (pass.failure) { out.partial = true; out.gaps.push(`${KIND_LABEL[kind]}: the Page-by-Page read failed (${pass.failure}) — counts rest on the keyword search alone and are a floor.`); }
  }
  const source = `apify:${used}#${ADS_READ}`;
  await upsertAds(rows, source, false);
  out.sources.push(`${KIND_LABEL[kind]} — ${used}${pass?.pages ? ` (keyword search, then ${pass.pages} advertiser Page(s) read in full)` : ""}`);
  for (const e of ents) {
    const mine = rows.filter((r) => r.competitor_key === e.key);
    const pg = pass?.byEntity.get(e.key);
    const capped = pg ? pg.capped : mine.length >= Math.min(cap, platform === "meta" ? META_TASK_MAX : cap);
    // A past period is not "what runs today": ads missing from it are not ended ads.
    if (!capped && !until) await closeMissing(e.key, platform, mine.map((r) => r.ad_id), false);
    const share = rows.length ? mine.length / rows.length : 0;
    const where = platform === "meta" ? ` live between ${since} and ${until ?? today}` : "";
    const note = !mine.length ? `No ads${where} were found for this brand in this library (a keyword search can miss a brand that advertises under another page name).`
      : [pg?.note ?? "", capped ? `The read reached its limit of ${Math.min(cap, META_TASK_MAX)} ads for a search or a Page — the count is a floor.` : ""].filter(Boolean).join(" ");
    const costShare = cached ? 0 : cost != null ? Math.round(cost * share * 10000) / 10000 : null;
    await recordPull({ competitor_key: e.key, kind, geo: country, items: mine.length, cost_usd: costShare, source, ok: true, note, by_tenant: c.tenantId });
    out.pulls.push({ competitor: e.name, key: e.key, kind, items: mine.length, cached: false, cost_usd: costShare, ok: true, note, source });
    if (e.is_brand) out.brand_footprint = { ...out.brand_footprint, [kind]: mine.length, source: "apify" };
  }
}

type PagePass = { rows: (AdRow & { page_url: string })[]; cost: number | null; pages: number; failure: string; byEntity: Map<string, { capped: boolean; note: string }> };

/**
 * A keyword search of the Ad Library returns whatever mentions the name, a few hundred at most, and is no count of a
 * brand's advertising. An advertiser's own Page, read as that advertiser, is: so the Pages each brand was seen on
 * (its own first, then its busiest dealer / regional pages) are read in full for the same period, with Meta's ad
 * details (which carry the advertiser's Instagram name). A Page that fills the reader's 500-ad limit is read again
 * split into video and image ads. One Apify run for all Pages; the split is a second run for the full Pages only.
 */
async function metaPagePass(c: ProcureCtx, o: { ents: Entity[]; all: Entity[]; line: string; unit: number; runFee: number; cap: number }, seen: (AdRow & { page_url: string })[], country: string, since: string, until: string | null, today: string): Promise<PagePass> {
  const byEntity = new Map<string, { capped: boolean; note: string }>();
  const per = Math.min(META_TASK_MAX, Math.max(1, o.cap));
  const clean = (u: string) => u.replace(/[?#].*$/, "").replace(/\/+$/, "");
  // entity → its pages, own page first, then by how many of its ads the keyword search showed
  const chosen: { e: Entity; url: string; name: string; own: boolean }[] = [];
  for (const e of o.ents) {
    const pages = new Map<string, { n: number; name: string; own: boolean }>();
    for (const r of seen) {
      if (r.competitor_key !== e.key || !r.page_url) continue;
      const u = clean(r.page_url), raw = (r.raw ?? {}) as Record<string, unknown>;
      const cur = pages.get(u) ?? { n: 0, name: String(raw.page_name ?? ""), own: raw.page_role === "own" };
      cur.n++;
      pages.set(u, cur);
    }
    const top = [...pages.entries()].sort((a, b) => Number(b[1].own) - Number(a[1].own) || b[1].n - a[1].n).slice(0, PAGES_EACH);
    for (const [url, v] of top) chosen.push({ e, url, name: v.name, own: v.own });
    if (!top.length) byEntity.set(e.key, { capped: false, note: "No advertiser Page could be identified for this brand from the keyword search, so there was no Page to read in full." });
  }
  const tasks = chosen.slice(0, 20); // the reader takes at most 20 searches / Pages in one run
  if (!tasks.length) return { rows: [], cost: null, pages: 0, failure: "", byEntity };
  const base = { country, activeStatus: "all", sortBy: "impressions", onlyAdsNewerThan: since, ...(until ? { onlyAdsOlderThan: until } : {}), maxAds: per, includeAdDetails: true };
  const out = new Map<string, AdRow & { page_url: string }>();
  let cost: number | null = null, failure = "";
  const read = async (urls: string[], mediaType: "all" | "video" | "image_and_meme") => {
    const r = await run(c.tenantId, ACTORS.meta.primary, { ...base, pageUrls: urls, mediaType },
      { line: o.line, estUsd: urls.length * per * o.unit + o.runFee, maxItems: urls.length * per, memoryMbytes: MEMORY_MB, timeoutSecs: 900, ttlHours: 24 * 7 });
    if (r.costUsd != null && !r.cached) cost = (cost ?? 0) + r.costUsd;
    const n = new Map<string, number>();
    for (const x of r.items) {
      const row = metaAd(x, o.all, today);
      if (!row) continue;
      out.set(`${row.competitor_key}|${row.ad_id}`, row);
      n.set(clean(row.page_url), (n.get(clean(row.page_url)) ?? 0) + 1);
    }
    return n;
  };
  let counts = new Map<string, number>();
  const full = new Set<string>();
  try {
    c.log(`Meta ads (Ad Library): reading ${tasks.length} advertiser Page(s) in full for ${since} → ${until ?? today}, up to ${per} ads each.`);
    counts = await read(tasks.map((t) => t.url), "all");
    for (const t of tasks) if ((counts.get(t.url) ?? 0) >= per) full.add(t.url);
    if (full.size && !c.stopped?.()) {
      c.log(`${full.size} Page(s) filled the ${per}-ad limit — reading them again split into video and image ads.`);
      const still = new Set<string>();
      for (const media of ["video", "image_and_meme"] as const) {
        const more = await read([...full], media);
        for (const u of full) if ((more.get(u) ?? 0) >= per) still.add(u); // a half that also fills the limit: still more than was read
      }
      full.clear();
      for (const u of still) full.add(u);
    }
  } catch (e) {
    failure = why(e);
    c.log(`The Page-by-Page read of the Ad Library stopped: ${failure}`);
  }
  const rows = [...out.values()];
  for (const e of o.ents) {
    const mine = tasks.filter((t) => t.e.key === e.key);
    if (!mine.length) continue;
    const per_page = mine.map((t) => { const k = rows.filter((r) => r.competitor_key === e.key && clean(r.page_url) === t.url).length; return `${t.name || t.url.split("/").pop()}${t.own ? "" : " (dealer / regional page)"}: ${k}`; });
    byEntity.set(e.key, { capped: mine.some((t) => full.has(t.url)), note: `Read by advertiser Page — ${per_page.join("; ")}.` });
  }
  return { rows, cost, pages: tasks.length, failure, byEntity };
}

/** The Facebook page each brand advertises from, read off its stored Meta ads (most frequent page). */
async function pagesOf(keys: string[]): Promise<Map<string, string>> {
  const rows = await sys<{ competitor_key: string; page_url: string }>(
    `select distinct on (competitor_key) competitor_key, page_url from (select competitor_key, raw->>'page_url' page_url, count(*) n from market_ads where competitor_key = any($1::text[]) and platform = 'meta' and not is_demo and coalesce(raw->>'page_url','') <> '' group by 1,2) x order by competitor_key, n desc`, [keys]);
  return new Map(rows.map((r) => [r.competitor_key, r.page_url.replace(/\/+$/, "")]));
}

function cachedLines(out: Procured, kind: PullKind, ents: Entity[], fresh: Fresh) {
  for (const e of ents) {
    const f = fresh.get(kind)?.get(e.key);
    if (!f) continue;
    out.cache_hits++;
    out.pulls.push({ competitor: e.name, key: e.key, kind, items: f.items, cached: true, cost_usd: 0, ok: true, note: `Fresh in the shared cache (pulled ${f.pulled_at.slice(0, 10)})${f.note ? ` · ${f.note}` : ""}`, source: f.source });
  }
}

export async function procureLive(c: ProcureCtx): Promise<Procured> {
  const { brand, competitors } = entitiesFor(c.campaign, c.caps.competitors);
  const all = [brand, ...competitors];
  const out: Procured = { pulls: [], brand_footprint: { meta_ads: 0, google_ads: 0, source: "" }, cache_hits: 0, partial: false, canary: { ok: true, note: "" }, seo: { domains: 0, source: "" }, serp: { keywords: 0, date: null }, gaps: [], sources: [] };
  const fresh = await freshPulls(all.map((e) => e.key), false);
  const stale = (kind: PullKind, ents: Entity[]) => ents.filter((e) => !fresh.get(kind)?.has(e.key));
  const country = c.geo.primary.code;
  if (!competitors.length) out.gaps.push("The brief names no competitors — only the brand's own public footprint is pulled.");

  // ── competitor ad libraries: one run per job ──
  for (const [platform, kind, cap, unit, fee] of [["meta", "meta_ads", c.caps.meta_ads_each, UNIT.meta_ad, UNIT.meta_run], ["google", "google_ads", c.caps.google_ads_each, UNIT.google_ad, 0]] as const) {
    cachedLines(out, kind, competitors, fresh);
    if (c.stopped?.()) return out;
    await adJob(c, { platform, kind, ents: stale(kind, competitors), all, cap, line: `apify:${kind}`, unit, runFee: fee, fresh, out });
  }
  // ── the brand's own public footprint (small fixed caps; its own budget line) ──
  for (const [platform, kind, cap, unit] of [["meta", "meta_ads", BRAND_META_ADS, UNIT.meta_ad], ["google", "google_ads", BRAND_GOOGLE_ADS, UNIT.google_ad]] as const) {
    const f = fresh.get(kind)?.get(brand.key);
    if (f) { cachedLines(out, kind, [brand], fresh); out.brand_footprint = { ...out.brand_footprint, [kind]: f.items, source: "shared cache" }; continue; }
    if (c.stopped?.()) return out;
    await adJob(c, { platform, kind, ents: [brand], all, cap, line: "apify:brand_footprint", unit, runFee: 0, fresh, out });
  }

  // ── Deep only: Facebook page posts, then comment text ──
  if (c.caps.fb_posts_each > 0 && competitors.length) {
    cachedLines(out, "fb_posts", competitors, fresh);
    const need = stale("fb_posts", competitors);
    const pages = await pagesOf(need.map((e) => e.key));
    const withPage = need.filter((e) => pages.has(e.key));
    for (const e of need.filter((x) => !pages.has(x.key))) {
      out.gaps.push(`Facebook posts for ${e.name}: its Facebook page is not known (no Meta ads were found for it to read the page from).`);
      out.pulls.push({ competitor: e.name, key: e.key, kind: "fb_posts", items: 0, cached: false, cost_usd: null, ok: false, note: "Facebook page not known", source: ACTORS.fb_posts });
      out.partial = true;
    }
    if (withPage.length) {
      try {
        const byPage = new Map(withPage.map((e) => [pages.get(e.key)!.toLowerCase(), e]));
        const r = await run(c.tenantId, ACTORS.fb_posts, { startUrls: withPage.map((e) => ({ url: pages.get(e.key)! })), resultsLimit: c.caps.fb_posts_each, onlyPostsNewerThan: daysAgo(183), captionText: false },
          { line: "apify:fb_posts", estUsd: withPage.length * c.caps.fb_posts_each * UNIT.fb_post, maxItems: withPage.length * c.caps.fb_posts_each, memoryMbytes: MEMORY_MB, timeoutSecs: 280 });
        const rows = r.items.map((x) => fbPost(x, byPage)).filter((x): x is PostRow => !!x);
        await upsertPosts(rows, `apify:${ACTORS.fb_posts}`, false);
        out.sources.push(`Facebook page posts — ${ACTORS.fb_posts}`);
        for (const e of withPage) {
          const n = rows.filter((x) => x.competitor_key === e.key).length;
          const cost = r.cached ? 0 : r.costUsd != null && rows.length ? Math.round(((r.costUsd * n) / rows.length) * 10000) / 10000 : null;
          await recordPull({ competitor_key: e.key, kind: "fb_posts", geo: country, items: n, cost_usd: cost, source: `apify:${ACTORS.fb_posts}`, ok: true, by_tenant: c.tenantId });
          out.pulls.push({ competitor: e.name, key: e.key, kind: "fb_posts", items: n, cached: false, cost_usd: cost, ok: true, note: "", source: `apify:${ACTORS.fb_posts}` });
        }
      } catch (e) {
        out.partial = true;
        out.gaps.push(`Facebook page posts: ${why(e)}`);
        c.log(`Facebook page posts could not be pulled: ${why(e)}`);
      }
    }
  }
  if (c.caps.comments > 0 && competitors.length) {
    cachedLines(out, "fb_comments", competitors, fresh);
    const need = stale("fb_comments", competitors);
    // The most-commented recent posts of each brand, sharing the run's comment allowance.
    const posts = need.length ? await sys<{ competitor_key: string; post_id: string; url: string }>(
      `select competitor_key, post_id, url from (select competitor_key, post_id, url, row_number() over (partition by competitor_key order by comments desc nulls last, date desc) rn from market_posts where competitor_key = any($1::text[]) and platform = 'facebook' and not is_demo and url <> '') x where rn <= 2`, [need.map((e) => e.key)]) : [];
    if (need.length && !posts.length) out.gaps.push("Comment text: no stored Facebook posts to read comments from.");
    if (posts.length) {
      try {
        const per = Math.max(1, Math.floor(c.caps.comments / posts.length));
        const byUrl = new Map(posts.map((p) => [p.url.replace(/\?.*$/, ""), { key: p.competitor_key, post_id: p.post_id }]));
        const r = await run(c.tenantId, ACTORS.fb_comments, { startUrls: posts.map((p) => ({ url: p.url })), resultsLimit: per, includeNestedComments: false, viewOption: "RANKED_UNFILTERED" },
          { line: "apify:fb_comments", estUsd: c.caps.comments * UNIT.fb_comment, maxItems: c.caps.comments, memoryMbytes: MEMORY_MB, timeoutSecs: 280 });
        const rows = r.items.map((x) => fbComment(x, byUrl)).filter((x): x is NonNullable<ReturnType<typeof fbComment>> => !!x);
        await upsertComments(rows, false);
        out.sources.push(`Comment text — ${ACTORS.fb_comments}`);
        for (const e of need) {
          const n = rows.filter((x) => x.competitor_key === e.key).length;
          if (!posts.some((p) => p.competitor_key === e.key)) continue;
          const cost = r.cached ? 0 : r.costUsd != null && rows.length ? Math.round(((r.costUsd * n) / rows.length) * 10000) / 10000 : null;
          await recordPull({ competitor_key: e.key, kind: "fb_comments", geo: country, items: n, cost_usd: cost, source: `apify:${ACTORS.fb_comments}`, ok: true, by_tenant: c.tenantId });
          out.pulls.push({ competitor: e.name, key: e.key, kind: "fb_comments", items: n, cached: false, cost_usd: cost, ok: true, note: "", source: `apify:${ACTORS.fb_comments}` });
        }
      } catch (e) {
        out.partial = true;
        out.gaps.push(`Comment text: ${why(e)}`);
        c.log(`Comment text could not be pulled: ${why(e)}`);
      }
    }
  }

  if (c.stopped?.()) return out;
  await organicFree(c, competitors, fresh, out);
  await searchPresence(c, all, fresh, out);
  return out;
}

/** The Instagram name Meta itself lists for each brand's advertiser Page (from the ad details of its stored ads). */
async function instagramOf(keys: string[]): Promise<Map<string, string>> {
  const rows = await sys<{ competitor_key: string; ig: string }>(
    `select distinct on (competitor_key) competitor_key, ig from (select competitor_key, raw->>'instagram' ig, count(*) n from market_ads where competitor_key = any($1::text[]) and platform = 'meta' and not is_demo and coalesce(raw->>'instagram','') <> '' and coalesce(raw->>'page_role','own') = 'own' group by 1, 2) t order by competitor_key, n desc`, [keys]).catch(() => []);
  return new Map(rows.map((r) => [r.competitor_key, r.ig]));
}

/** The Instagram and YouTube links a brand puts on its own home page. Free; one small read; never throws. */
export function socialLinks(html: string): { instagram: string; youtube: string } {
  const pick = (re: RegExp, bad: RegExp) => { const n = new Map<string, number>(); for (const m of html.matchAll(re)) { const h = m[1]; if (h && !bad.test(h)) n.set(h, (n.get(h) ?? 0) + 1); } return [...n.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? ""; };
  return {
    instagram: pick(/instagram\.com\/([A-Za-z0-9._]{2,30})(?=[\/"'?\s<]|$)/g, /^(p|reel|reels|explore|accounts|stories|tv|share|developer|about|legal)$/i),
    youtube: pick(/youtube\.com\/(@[A-Za-z0-9._-]{3,40}|(?:c|user)\/[A-Za-z0-9._-]{3,40})(?=[\/"'?\s<]|$)/g, /^@?(watch|embed|playlist|results|feed|shorts)$/i),
  };
}
async function siteSocial(e: Entity): Promise<{ instagram: string; youtube: string }> {
  const url = e.url || (e.domain ? `https://${e.domain}` : "");
  if (!url || process.env.PAM_PROVIDERS === "off") return { instagram: "", youtube: "" };
  try {
    const r = await steadyFetch("Competitor websites", /^https?:\/\//i.test(url) ? url : `https://${url}`, { headers: { "user-agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126 Safari/537.36", accept: "text/html" } }, { timeoutMs: 15_000, tries: 2, urgent: true });
    return r.ok ? socialLinks((await r.text()).slice(0, 1_500_000)) : { instagram: "", youtube: "" };
  } catch {
    return { instagram: "", youtube: "" };
  }
}

/** Instagram Business Discovery and the YouTube Data API: free, through the provider functions slice A exposes. */
async function organicFree(c: ProcureCtx, competitors: Entity[], fresh: Fresh, out: Procured) {
  const P = (await import("../providers")) as unknown as Record<string, unknown>;
  const ig = P.igBusinessDiscovery as undefined | ((t: string, username: string, o?: { limit?: number }) => Promise<{ profile: { followers: number | null; media_count: number | null }; media: Record<string, unknown>[]; cached: boolean }>);
  const yt = P.youtubeChannelVideos as undefined | ((t: string, handle: string, o?: { limit?: number }) => Promise<{ channel: { subscribers: number | null }; videos: Record<string, unknown>[]; cached: boolean }>);
  const pages = await pagesOf(competitors.map((e) => e.key));
  const igs = await instagramOf(competitors.map((e) => e.key));
  const site = new Map<string, { instagram: string; youtube: string }>();
  const country = c.geo.primary.code;
  for (const [kind, fn, label] of [["ig_posts", ig, "Instagram posts"], ["youtube", yt, "YouTube videos"]] as const) {
    cachedLines(out, kind, competitors, fresh);
    const need = competitors.filter((e) => !fresh.get(kind)?.has(e.key));
    if (!need.length) continue;
    if (typeof fn !== "function") { out.gaps.push(`${label}: this route is not available in this build yet.`); out.partial = true; continue; }
    let stop = "";
    for (const e of need) {
      if (stop) break;
      // The handle is not in the brief. It is taken from the brand's Facebook page alias, else from its domain — a guess, and it is recorded as one.
      const alias = (pages.get(e.key) ?? "").split("/").filter(Boolean).pop() ?? "";
      const guess = (/^[A-Za-z0-9._]{3,30}$/.test(alias) && !/^\d+$/.test(alias) ? alias : e.domain ? e.domain.split(".")[0] : e.name.replace(/[^A-Za-z0-9]/g, "")).toLowerCase();
      // Known beats guessed: the Instagram name Meta lists for the advertiser, then the links on the brand's own site.
      if (!site.has(e.key)) site.set(e.key, await siteSocial(e));
      const known = kind === "ig_posts" ? igs.get(e.key) || site.get(e.key)!.instagram : site.get(e.key)!.youtube.replace(/^(?:c|user)\//, "@");
      const from = kind === "ig_posts" && igs.get(e.key) ? "Meta's ad details for its Page" : known ? "the links on its own website" : alias && guess === alias.toLowerCase() ? "its Facebook page name (a guess)" : "its domain (a guess)";
      const handle = (known || guess).replace(/^@/, "").toLowerCase();
      const note = `Handle “${handle}” was taken from ${from}${known ? "" : ", not confirmed by a person"}.`;
      try {
        let rows: PostRow[] = [];
        if (kind === "ig_posts") {
          const r = await ig!(c.tenantId, handle, { limit: 30 });
          rows = r.media.map((m) => ({ competitor_key: e.key, competitor: e.name, platform: "instagram" as const, post_id: String(m.id ?? ""), date: day(m.timestamp), post_type: String(m.media_type ?? "").toLowerCase(), text: String(m.caption ?? ""),
            url: String(m.permalink ?? ""), likes: typeof m.like_count === "number" ? m.like_count : null, comments: typeof m.comments_count === "number" ? m.comments_count : null, shares: null, views: null, followers: r.profile.followers, raw: null }));
        } else {
          const r = await yt!(c.tenantId, handle.startsWith("@") ? handle : `@${handle}`, { limit: 30 });
          rows = r.videos.map((v) => ({ competitor_key: e.key, competitor: e.name, platform: "youtube" as const, post_id: String(v.id ?? ""), date: day(v.published_at), post_type: "video", text: String(v.title ?? ""), url: v.id ? `https://www.youtube.com/watch?v=${v.id}` : "",
            likes: typeof v.likes === "number" ? v.likes : null, comments: typeof v.comments === "number" ? v.comments : null, shares: null, views: typeof v.views === "number" ? v.views : null, followers: r.channel.subscribers, raw: null }));
        }
        const source = kind === "ig_posts" ? "instagram_business_discovery" : "youtube_data_api";
        await upsertPosts(rows, source, false);
        await recordPull({ competitor_key: e.key, kind, geo: country, items: rows.length, cost_usd: 0, source, ok: true, note, by_tenant: c.tenantId });
        out.pulls.push({ competitor: e.name, key: e.key, kind, items: rows.length, cached: false, cost_usd: 0, ok: true, note, source });
        if (!out.sources.includes(label)) out.sources.push(label);
      } catch (err) {
        out.partial = true;
        const msg = why(err);
        out.pulls.push({ competitor: e.name, key: e.key, kind, items: 0, cached: false, cost_usd: null, ok: false, note: msg, source: kind });
        // No key / switched off is the same answer for every competitor: say it once and stop asking.
        if (err instanceof ProviderUnavailable && ["off", "no_key", "demo", "rejected", "budget"].includes(err.reason)) { stop = msg; out.gaps.push(`${label}: ${msg}`); c.log(`${label} could not be read: ${msg}`); }
        else out.gaps.push(`${label} for ${e.name}: ${msg}`);
      }
    }
  }
}

/** DataForSEO Labs: six months of estimated organic traffic per domain, then the keywords each domain ranks for. */
async function searchPresence(c: ProcureCtx, all: Entity[], fresh: Fresh, out: Procured) {
  const withDomain = all.filter((e) => e.domain);
  for (const e of all.filter((x) => !x.domain && !x.is_brand)) out.gaps.push(`Search presence for ${e.name}: no website is known for it.`);
  cachedLines(out, "seo", withDomain.filter((e) => !e.is_brand), fresh);
  const need = withDomain.filter((e) => !fresh.get("seo")?.has(e.key));
  const loc = { location_code: c.geo.primary.dfs_location_code, language_code: c.geo.primary.language_code }, country = c.geo.primary.code;
  const today = isoDay(new Date());
  let stop = "", done = 0, kw = 0;
  for (const e of need) {
    if (stop || c.stopped?.()) break;
    try {
      const r = await dfs(c.tenantId, "/v3/dataforseo_labs/google/historical_rank_overview/live", { target: e.domain, ...loc, date_from: daysAgo(200).slice(0, 8) + "01", limit: 12 });
      const rows = dfsHistory(r.result as unknown[], e, country);
      await upsertSeo(rows, false);
      await recordPull({ competitor_key: e.key, kind: "seo", geo: country, items: rows.length, cost_usd: r.cached ? 0 : r.costUsd, source: "dataforseo_labs", ok: true, note: rows.length ? "" : "DataForSEO holds no ranking history for this domain in this country.", by_tenant: c.tenantId });
      out.pulls.push({ competitor: e.name, key: e.key, kind: "seo", items: rows.length, cached: false, cost_usd: r.cached ? 0 : r.costUsd, ok: true, note: rows.length ? "" : "no ranking history", source: "dataforseo_labs" });
      done++;
    } catch (err) {
      out.partial = true;
      const msg = why(err);
      out.pulls.push({ competitor: e.name, key: e.key, kind: "seo", items: 0, cached: false, cost_usd: null, ok: false, note: msg, source: "dataforseo_labs" });
      if (err instanceof ProviderUnavailable && err.reason !== "error") { stop = msg; out.gaps.push(`Search presence (DataForSEO Labs): ${msg}`); c.log(`Search presence could not be pulled: ${msg}`); }
      else out.gaps.push(`Search presence for ${e.name}: ${msg}`);
    }
  }
  // Keyword-level presence comes second, so that when the DataForSEO allowance runs out the traffic history is already in.
  const limit = c.caps.depth === "lite" ? 20 : 50;
  for (const e of stop ? [] : need) {
    if (stop || c.stopped?.()) break;
    try {
      const r = await dfs(c.tenantId, "/v3/dataforseo_labs/google/ranked_keywords/live", { target: e.domain, ...loc, limit, order_by: ["keyword_data.keyword_info.search_volume,desc"], filters: [["ranked_serp_element.serp_item.rank_absolute", "<=", 20]] });
      const rows = dfsRanked(r.result as unknown[], e, country, today);
      kw += await replaceSerp(rows, false);
      await recordPull({ competitor_key: e.key, kind: "serp", geo: country, items: rows.length, cost_usd: r.cached ? 0 : r.costUsd, source: "dataforseo_labs", ok: true, by_tenant: c.tenantId });
    } catch (err) {
      const msg = why(err);
      if (err instanceof ProviderUnavailable && err.reason !== "error") { stop = msg; out.gaps.push(`Keyword-level search presence stops here: ${msg}`); out.partial = true; }
      else out.gaps.push(`Keyword-level search presence for ${e.name}: ${msg}`);
    }
  }
  const have = await sys<{ domains: number; keywords: number; date: string | null }>(
    `select (select count(distinct competitor_key)::int from market_seo where competitor_key = any($1::text[]) and not is_demo) domains,
            (select count(distinct keyword)::int from market_serp where domain = any($2::text[]) and not is_demo) keywords,
            (select to_char(max(date),'YYYY-MM-DD') from market_serp where domain = any($2::text[]) and not is_demo) date`, [all.map((e) => e.key), withDomain.map((e) => e.domain)]);
  out.seo = { domains: have[0]?.domains ?? done, source: "DataForSEO Labs" };
  out.serp = { keywords: have[0]?.keywords ?? kw, date: have[0]?.date ?? null };
  if (done) out.sources.push("Search presence — DataForSEO Labs (historical rank overview, ranked keywords)");
}
