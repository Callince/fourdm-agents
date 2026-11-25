import type { AgentCtx, AgentResult } from "../types";
import { asNum, mdTable } from "../shared";
import { tx } from "../../db";
import { actionsMd, fitDoc, opt, builders, coverage, entities, narrate, narrativeMd, numS, pctS, planOf, short, type Narrative, type Rec } from "../../authority/common";
import { campaignMonths } from "@/lib/seo";

/**
 * Agent 17 — Image, video, Discover and news. First-party traffic by Search Console search type, image SEO from
 * the crawl's image fields, video results on the target keywords from the stored results pages.
 */

type Surface = { surface: string; clicks: number; impressions: number; share: number | null; ctr: number | null; present: boolean; trend_pct?: number | null };
type Top = { item: string; clicks: number; impressions: number; ctr: number | null };
type Out = {
  has_gsc: boolean; surfaces: Surface[]; monthly: Rec[]; top: Record<string, Record<string, Top[]>>;
  image: Rec & { measured: boolean; images?: number; missing_alt?: number; missing_alt_share?: number | null; formats?: { format: string; images: number; share: number | null }[]; modern_format_share?: number | null; worst_pages?: { url: string; images: number; missing_alt: number }[]; generic_alt?: number; samples?: number; pages_with_images?: number; note: string };
  video: Rec & { measured: boolean; keywords_checked: number | null; keywords_with_video: number; share_with_video: number | null; brand_present: number; list: { keyword: string; volume: number | null; videos: number; top_video_domain: string | null; brand_has_video: boolean; youtube: boolean }[]; video_schema_pages: number | null; note: string };
  discover: Rec & { measured: boolean; clicks: number | null; impressions: number | null; present: boolean; eligibility: string[]; top_pages: Top[]; article_pages?: number | null };
  news: Rec & { measured: boolean; clicks: number | null; impressions: number | null; present: boolean; eligibility: string[]; top_pages: Top[] };
};

export async function run(ctx: AgentCtx): Promise<AgentResult> {
  const c = ctx.campaign, t = ctx.tenantId;
  const cov = coverage();
  const B = builders("ME");
  const { brand } = entities(ctx, 0);
  const months = campaignMonths(c);
  const scope = new Set<string>(c.scope ?? []);

  // ── 1. Search Console by search type ──
  const gsc = await ctx.csv(`select search_type, to_char(date, 'YYYY-MM') "month", sum(clicks)::float8 clicks, sum(impressions)::float8 impressions from gsc_rows where tenant_id = $1 group by 1, 2`, [t]);
  if (!gsc.rows) cov.gap("Search Console is not connected (no stored rows), so traffic from image, video, news and Discover is not known — this section is empty.");
  else cov.source("Search Console by search type (web, image, video, news, discover)");
  const top = await ctx.csv(
    `select * from (
       select search_type, 'query' kind, query item, sum(clicks)::float8 clicks, sum(impressions)::float8 impressions, row_number() over (partition by search_type order by sum(clicks) desc, sum(impressions) desc) rn
       from gsc_rows where tenant_id = $1 and search_type <> 'web' and query <> '' and date >= current_date - 180 group by 1, 3
       union all
       select search_type, 'page' kind, page item, sum(clicks)::float8, sum(impressions)::float8, row_number() over (partition by search_type order by sum(clicks) desc, sum(impressions) desc)
       from gsc_rows where tenant_id = $1 and search_type <> 'web' and page <> '' and date >= current_date - 180 group by 1, 3) x where rn <= 10`, [t]);

  // ── 2. image fields from the crawl ──
  const pages = await ctx.csv(`select url, page_type, images, images_missing_alt, image_samples::text image_samples, schema_types::text schema_types from crawl_pages where campaign_id = $1 and is_own and coalesce(status, 200) = 200 limit 5000`, [c.id]);
  if (!pages.rows) cov.gap("The site crawl has not run (Technical SEO agent), so image SEO — alt text, formats — and video markup are not measured.");
  else cov.source(`site crawl image fields (${pages.rows} pages)`);

  // ── 3. video results on the target keywords ──
  const video = await tx([t], (q) => q.q<Rec>(`select keyword, domain, rank, url, title from serp_rows where campaign_id = $1 and kind = 'video' order by keyword, rank limit 1500`, [c.id]));
  const checked = (await tx([t], (q) => q.one<{ n: number }>(`select count(distinct keyword)::int n from serp_rows where campaign_id = $1`, [c.id])))?.n ?? 0;
  if (!checked) cov.gap("No results pages are stored for the target keywords (Keyword / SERP agents with DataForSEO), so which keywords show video results is not measured.");
  else cov.source(`stored results pages (${checked} keywords)`);
  const vols = await tx([t], (q) => q.q<{ keyword: string; volume: number | null }>(`select keyword, max(volume)::float8 volume from kw_metrics where tenant_id = $1 and keyword = any($2::text[]) group by 1`, [t, [...new Set(video.map((v) => String(v.keyword)))]]));
  cov.gap("What competitors earn from image, video, Discover and news is not available from any connected source (Search Console is first-party only).");
  cov.gap("YouTube channel data (titles, descriptions, chapters, transcripts) is not read; the video plan is based on which target keywords show video results.");

  const a = await ctx.py<Out>("media_analyse", { gsc_path: gsc.path, top_path: top.path, pages_path: pages.path, video_rows: video, keywords_checked: checked || null, volumes: Object.fromEntries(vols.map((v) => [v.keyword, v.volume])), brand_domain: brand.domain });
  const S = (name: string) => a.surfaces.find((s) => s.surface === name);
  const img = a.image, vid = a.video;

  // ── 4. actions ──
  const eGsc = a.has_gsc ? B.ev("gsc", "gsc_rows grouped by search_type", a.surfaces.map((s) => `${s.surface}: ${numS(s.clicks)} clicks`).join("; ")) : null;
  const eCrawl = img.measured ? B.ev("crawl", "crawl_pages (own site): images, images_missing_alt, image_samples", `${numS(img.images)} images on ${numS(img.pages_with_images)} pages; ${numS(img.missing_alt)} without alt text`) : null;
  const eVid = vid.measured ? B.ev("serp", "serp_rows where kind = 'video'", `${vid.keywords_with_video} of ${vid.keywords_checked} target keywords show video results; the brand has a video on ${vid.brand_present}`) : null;
  const evs = (...ids: (string | null)[]) => ids.filter((x): x is string => !!x);
  if (img.measured && (img.missing_alt ?? 0) > 0)
    B.act({
      title: `Write alt text for ${numS(img.missing_alt)} images, starting with the ${img.worst_pages?.length ?? 0} worst pages`,
      detail: `${numS(img.missing_alt)} of ${numS(img.images)} images (${pctS(img.missing_alt_share, 0)}) have no alt text${img.generic_alt ? `, and ${img.generic_alt} sampled images carry a generic one (“image”, “banner”)` : ""}. Image search${S("image") ? ` brought ${numS(S("image")!.clicks)} clicks in the stored period` : " traffic is not known"}.`,
      how_to: [
        `Start with these pages:\n${(img.worst_pages ?? []).slice(0, 10).map((p) => `   - ${p.url} — ${p.missing_alt} of ${p.images} images`).join("\n")}`,
        "For each image write what it shows in 6–12 words, naming the product and the detail visible (“Voltra S2 instrument cluster showing range estimate”), not a keyword list.",
        "Leave alt empty (alt=\"\") only for purely decorative images.",
        "The On-page agent's alt-text table has ready-written alt text for the sampled images; paste those first.",
        "Fix it in the CMS image field so the template outputs it everywhere the image is used.",
      ],
      workstream: "content", owner: "writer", page: img.worst_pages?.[0]?.url, effort_hours: Math.max(2, Math.ceil((img.missing_alt ?? 0) / 40)), priority: 2,
      impact: { metric: "images without alt text", value: img.missing_alt ?? null, basis: "observed" }, evidence_ids: evs(eCrawl, eGsc),
    });
  if (img.measured && img.modern_format_share != null && img.modern_format_share < 0.6 && (img.samples ?? 0) > 0)
    B.act({
      title: "Serve images in WebP or AVIF with correct dimensions",
      detail: `${pctS(img.modern_format_share, 0)} of the ${numS(img.samples)} sampled images are WebP or AVIF (${(img.formats ?? []).slice(0, 4).map((f) => `${f.format} ${pctS(f.share, 0)}`).join(", ")}). Lighter images improve LCP and are preferred for large previews.`,
      how_to: ["Enable automatic format conversion at the image CDN or in the framework's image component (for Next.js: next/image with formats ['image/avif','image/webp']).", "Output responsive sizes with srcset and explicit width and height on every <img>.", "Keep hero and article images at least 1200 px wide and allow large previews: <meta name=\"robots\" content=\"max-image-preview:large\">.", "Use descriptive file names (voltra-s2-red-side.webp, not IMG_0042.jpg) for new uploads."],
      workstream: "technical", owner: "developer", effort_hours: 8, priority: 3, impact: { metric: "share of images in a modern format", value: img.modern_format_share, basis: "observed" }, evidence_ids: evs(eCrawl),
    });
  const need = vid.list.filter((v) => !v.brand_has_video).slice(0, 8);
  if (vid.measured && need.length)
    B.act({
      title: `Produce videos for ${need.length} target keyword(s) that show video results`,
      detail: `${vid.keywords_with_video} of ${vid.keywords_checked} target keywords show video results and the brand has a video on ${vid.brand_present} of them. Largest by estimated volume: ${need.slice(0, 4).map((v) => `${v.keyword}${v.volume ? ` (${numS(v.volume)}/month, estimate)` : ""}`).join(", ")}.`,
      how_to: [
        `One video per keyword, in this order:\n${need.map((v) => `   - ${v.keyword}${v.top_video_domain ? ` — top video now: ${v.top_video_domain}` : ""}`).join("\n")}`,
        "Title: the keyword phrased as the viewer would say it, then the brand. Description: a 2–3 sentence answer first, then chapters with timestamps and a link to the matching page.",
        "Upload a corrected transcript / captions file — do not rely on auto-captions.",
        "Embed the video near the top of the matching page on the site and add VideoObject markup (name, description, thumbnailUrl, uploadDate, duration, contentUrl or embedUrl).",
        "Add a video sitemap entry or include the video in the page's sitemap entry.",
      ],
      workstream: "content", owner: "designer", keywords: need.map((v) => v.keyword), effort_hours: need.length * 8, priority: 2,
      impact: { metric: "monthly searches on keywords that show video results (estimate)", value: need.reduce((s, v) => s + (v.volume ?? 0), 0) || null, basis: "estimated" }, evidence_ids: evs(eVid),
    });
  if (pages.rows && (vid.video_schema_pages ?? 0) === 0)
    B.act({
      title: "Add VideoObject markup wherever a video is embedded",
      detail: "No page in the crawl carries VideoObject markup, so embedded videos are not eligible for video results on the brand's own pages.",
      how_to: ["List the pages that embed a video (product pages, guides, test-ride page).", "Add VideoObject JSON-LD per video: name, description, thumbnailUrl, uploadDate, duration (ISO 8601) and embedUrl.", "Validate with the Rich Results Test and watch Search Console → Video indexing."],
      workstream: "technical", owner: "developer", effort_hours: 4, priority: 3, impact: { metric: "pages with VideoObject markup", value: 0, basis: "observed" }, evidence_ids: evs(eCrawl),
    });
  if (scope.has("news") || a.discover.present || a.discover.article_pages)
    B.act({
      title: a.discover.present ? "Grow Discover traffic with dated, image-led articles" : "Make the articles eligible for Discover",
      detail: a.has_gsc ? (a.discover.present ? `Discover brought ${numS(a.discover.clicks)} clicks from ${numS(a.discover.impressions)} impressions in the stored period.` : "Search Console records no Discover traffic in the stored period.") + ` ${a.discover.article_pages != null ? `${a.discover.article_pages} article page(s) in the crawl.` : ""}` : "Discover traffic is not known (Search Console not connected).",
      how_to: ["Give every article a compelling original image at least 1200 px wide and set max-image-preview:large.", "Use honest, specific titles — Discover demotes clickbait and withheld information.", "Show the author, the publish date and the update date; add Article markup with the same values.", "Publish on topics with ongoing interest (prices, policy changes, new models) on a regular rhythm; Discover favours fresh and evergreen-updated pieces.", "Track the Discover report in Search Console monthly; there is no query targeting, so judge by pages."],
      workstream: "content", owner: "writer", effort_hours: 6, priority: 3, impact: { metric: "Discover clicks in the stored period", value: a.discover.clicks, basis: "observed" }, evidence_ids: evs(eGsc, eCrawl),
    });
  if (!B.actions.length)
    B.act({ title: "Connect Search Console and run the site crawl so these surfaces can be measured", detail: "Neither Search Console search-type data nor the crawl's image fields are available, so nothing on image, video, Discover or news can be recommended from evidence.", how_to: ["Open Connect and link Search Console for the brand's property.", "Run the Technical SEO agent so the crawl stores image and markup fields.", "Run this agent again."], workstream: "tracking", owner: "seo", effort_hours: 1, priority: 2, impact: null, evidence_ids: [] });

  // ── 5. the reading + document ──
  const nonWeb = a.surfaces.filter((s) => s.surface !== "web" && s.present);
  const rulesN: Narrative = {
    summary: a.has_gsc
      ? `Web search brings ${pctS(S("web")?.share, 1)} of the brand's Search Console clicks; ${nonWeb.length ? nonWeb.map((s) => `${s.surface} ${numS(s.clicks)} clicks (${pctS(s.share, 1)})`).join(", ") : "no clicks are recorded from image, video, news or Discover"} over the stored period. ` +
        (img.measured ? `${pctS(img.missing_alt_share, 0)} of ${numS(img.images)} images lack alt text. ` : "Image SEO is not measured (no crawl). ") + (vid.measured ? `${vid.keywords_with_video} of ${vid.keywords_checked} target keywords show video results; the brand has a video on ${vid.brand_present}.` : "Video results on the target keywords are not measured.")
      : `Search Console is not connected, so traffic from image, video, news and Discover is not known. ${img.measured ? `From the crawl: ${pctS(img.missing_alt_share, 0)} of ${numS(img.images)} images lack alt text.` : "The crawl has not run either, so image SEO is not measured."}`,
    insights: [
      ...a.surfaces.filter((s) => s.present).map((s) => `${s.surface}: ${numS(s.clicks)} clicks, ${numS(s.impressions)} impressions, CTR ${pctS(s.ctr, 1)}${s.trend_pct != null ? `, last three months ${s.trend_pct > 0 ? "+" : ""}${pctS(s.trend_pct, 0)} against the three before` : ""}.`),
      ...(img.measured ? [`Image formats in the sample: ${(img.formats ?? []).slice(0, 4).map((f) => `${f.format} ${pctS(f.share, 0)}`).join(", ") || "none sampled"}; modern formats ${pctS(img.modern_format_share, 0)}.`] : []),
      ...(vid.measured && vid.list.length ? [`Keywords showing video: ${vid.list.slice(0, 4).map((v) => v.keyword).join(", ")}; YouTube supplies ${pctS(asNum(vid.youtube_share), 0)} of them.`] : []),
      ...(a.discover.eligibility ?? []).slice(1),
    ],
    risks: ["Search Console counts image, video, news and Discover separately from web; totals here are not added to web clicks elsewhere in the plan."],
    next: B.actions.map((x) => x.title),
  };
  const llm = a.has_gsc || img.measured ? await narrate(ctx, "You are the specialist for search surfaces beyond the ten blue links: image, video, Discover and news.", {
    search_console_by_surface: a.surfaces, image_seo: { ...img, worst_pages: (img.worst_pages ?? []).slice(0, 8) }, video: { ...vid, list: vid.list.slice(0, 15) }, discover: a.discover, news: a.news, scope_selected: c.scope,
  }) : null;
  const n = llm ?? rulesN;
  const output = { has_gsc: a.has_gsc, surfaces: a.surfaces, monthly: a.monthly, top: a.top, image: img, video: vid, discover: a.discover, news: a.news, narrative: n, plan: planOf(B.actions, months), actions: B.actions, evidence: B.evidence, coverage: cov.out() };
  const topT = (st: string, kind: string, label: string) => { const r = a.top[st]?.[kind] ?? []; return r.length ? `**Top ${label}**\n\n${mdTable([label === "pages" ? "Page" : "Query", "Clicks", "Impressions", "CTR"], r.slice(0, 5).map((x) => [short(x.item, 70), numS(x.clicks), numS(x.impressions), pctS(x.ctr, 1)]))}` : ""; };
  const md = fitDoc([
    `# Image, video, Discover and news — ${c.brand}`,
    narrativeMd(n),
    `## Traffic by search surface (Search Console)\n\n${a.has_gsc ? mdTable(["Surface", "Clicks", "Impressions", "CTR", "Share of clicks", "Last 3 months vs previous 3"], a.surfaces.map((s) => [s.surface, s.present ? numS(s.clicks) : "none recorded", s.present ? numS(s.impressions) : "—", pctS(s.ctr, 1), pctS(s.share, 1), s.trend_pct == null ? "—" : `${s.trend_pct > 0 ? "+" : ""}${pctS(s.trend_pct, 0)}`])) + "\nFirst-party figures for the whole stored period. Competitors' traffic on these surfaces is not available from any connected source." : "Search Console is not connected — this section is empty."}`,
    `## Image SEO\n\n${img.measured ? mdTable(["Measure", "Value"], [["Images found", numS(img.images)], ["Pages with images", numS(img.pages_with_images)], ["Images without alt text", `${numS(img.missing_alt)} (${pctS(img.missing_alt_share, 0)})`], ["Sampled images with a generic alt", numS(img.generic_alt)], ["Sampled images in WebP / AVIF", pctS(img.modern_format_share, 0)], ["Image sitemap", "not checked"]]) + (img.worst_pages?.length ? `\n${mdTable(["Page", "Images", "Without alt"], img.worst_pages.slice(0, 6).map((p) => [short(p.url, 80), p.images, p.missing_alt]))}` : "") : img.note}`,
    opt([topT("image", "query", "image queries"), topT("image", "page", "pages")].filter(Boolean).join("\n\n"), 3),
    `## Video\n\n${vid.measured ? `${vid.keywords_with_video} of ${vid.keywords_checked} target keywords show video results (${pctS(vid.share_with_video, 0)}); ${c.brand} has a video on ${vid.brand_present}. Pages with VideoObject markup: ${vid.video_schema_pages ?? "not measured"}.` + (vid.list.length ? `\n\n${mdTable(["Keyword", "Volume (estimate)", "Videos shown", "Top video from", "Brand video"], vid.list.slice(0, 8).map((v) => [v.keyword, numS(v.volume), v.videos, v.top_video_domain ?? "—", v.brand_has_video ? "yes" : "no"]))}` : "") : vid.note}`,
    opt(topT("video", "page", "pages"), 4),
    opt(`## Discover\n\n${a.discover.measured ? (a.discover.present ? `${numS(a.discover.clicks)} clicks from ${numS(a.discover.impressions)} impressions.` : "No Discover traffic is recorded.") : "Not measured — Search Console is not connected."}\n\n${(a.discover.eligibility ?? []).map((x) => `- ${x}`).join("\n")}\n\n${topT("discover", "page", "pages")}`, 1),
    opt(`## News\n\n${a.news.measured ? (a.news.present ? `${numS(a.news.clicks)} clicks from ${numS(a.news.impressions)} impressions on the News tab.` : "No News traffic is recorded.") : "Not measured — Search Console is not connected."}\n\n${(a.news.eligibility ?? []).map((x) => `- ${x}`).join("\n")}${scope.has("news") ? "" : "\n- News is outside the scope selected in the brief; it is reported for completeness."}`, 2),
    `## What to do\n\n${actionsMd(B.actions, 110)}`,
    `## Not measured\n\n${cov.out().gaps.map((x) => `- ${x}`).join("\n")}`,
  ]);
  return { output, markdown: md, mode: llm ? "llm" : "rules" };
}
