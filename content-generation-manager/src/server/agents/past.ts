import "server-only";
import { tx } from "../db";
import type { AgentCtx, AgentResult } from "./types";
import { absUrl, askJson, asStr, briefBlock, bullets, clip, mdTable, num, obj, objList, prior, STYLE, strList, tryPy } from "./shared";
import { readPastPosts, topPosts } from "./socialdata";

type Site = { key: string; label: string; url: string; pages: number; words: number; method: string; gaps: string[] };

export async function run(ctx: AgentCtx): Promise<AgentResult> {
  const c = ctx.campaign;
  const gaps: string[] = [];

  // Competitors: read side by side into the site cache.
  const withUrl = c.competitors.filter((x) => x.url).slice(0, 8);
  const noUrl = c.competitors.filter((x) => !x.url).map((x) => x.name);
  if (noUrl.length) gaps.push(`No website is given for ${noUrl.join(", ")}, so ${noUrl.length === 1 ? "it was" : "they were"} not read.`);
  let sites: Site[] = [];
  if (withUrl.length) {
    ctx.log(`Reading ${withUrl.length} competitor site${withUrl.length === 1 ? "" : "s"}`);
    const r = await tryPy<{ sites: Site[] }>(ctx, "site_read_many", { sites: withUrl.map((x, i) => ({ key: `comp-${i}`, label: x.name, url: absUrl(x.url!) })), pages_each: c.depth === "deep" ? 14 : 8, cache_dir: ctx.cacheDir }, 300_000);
    sites = r?.sites ?? [];
    for (const s of sites) if (!s.pages) gaps.push(`${s.label}: no readable page came back${s.gaps?.[0] ? ` (${s.gaps[0]})` : ""}.`);
  } else gaps.push("The brief names no competitor with a website, so the category comparison has no competitor writing in it.");
  const competitorKeys = sites.filter((s) => s.pages > 0).map((s) => s.key);

  const compare = await tryPy<Record<string, unknown>>(ctx, "style_compare", { cache_dir: ctx.cacheDir, brand_key: "brand", competitor_keys: competitorKeys }, 240_000);
  if (!compare) gaps.push("The style comparison could not be computed.");

  // What already earns search traffic (when Search Console / GA4 are connected).
  const gsc = await tx([ctx.tenantId], (q) => q.q<{ page: string; clicks: number; impressions: number; position: number }>(
    `select page, sum(clicks)::float8 clicks, sum(impressions)::float8 impressions, (sum(position * impressions) / nullif(sum(impressions), 0))::float8 position
       from gsc_page_totals where tenant_id = $1 and date > current_date - 120 and page <> '' group by page order by 2 desc limit 25`, [ctx.tenantId])).catch(() => []);
  const ga4 = await tx([ctx.tenantId], (q) => q.q<{ page_path: string; views: number; sessions: number; engagement_seconds: number; key_events: number }>(
    `select page_path, sum(views)::float8 views, sum(sessions)::float8 sessions, (sum(engagement_seconds) / nullif(sum(sessions), 0))::float8 engagement_seconds, sum(key_events)::float8 key_events
       from ga4_pages where tenant_id = $1 and date > current_date - 120 and page_path <> '' group by page_path order by 2 desc limit 25`, [ctx.tenantId])).catch(() => []);
  if (gsc.length) ctx.log(`Search Console: ${gsc.length} pages with clicks in the last 120 days`);
  else gaps.push("Search Console is not connected (or has no page data), so which past pages earned search clicks is not known.");
  if (ga4.length) ctx.log(`GA4: ${ga4.length} pages with views in the last 120 days`);
  else gaps.push("GA4 is not connected (or has no page data), so which past pages held readers is not known.");

  // Past social posts, for social kinds or whenever handles are given.
  const handles = c.content_spec?.social_handles ?? [];
  let social: Awaited<ReturnType<typeof readPastPosts>> | null = null;
  let socialProfile: Record<string, unknown> | null = null;
  if (handles.length) {
    social = await readPastPosts(ctx, handles, c.depth === "deep" ? 40 : 20);
    gaps.push(...social.gaps);
    if (social.posts.length >= 3) socialProfile = await tryPy<Record<string, unknown>>(ctx, "style_profile", { label: `${c.brand} social posts`, texts: social.posts.map((p) => ({ text: p.text, source: p.platform })) }, 120_000);
  } else if (["social", "linkedin", "calendar"].includes(c.content_kind)) gaps.push("No social handle is in the brief, so the brand's own past posts were not read. Add profile URLs to the brief to have new posts follow what has worked.");

  const cmp = obj(compare);
  const brandProfile = obj(cmp.brand ?? prior(ctx, "brand").profile);
  const ai = obj(brandProfile.ai_likeness);
  const read = await askJson(ctx, {
    system: STYLE + "You are analysing past content — the brand's, its competitors' and the category's — so new content keeps what works and goes further. Reply with JSON only.",
    prompt: `Brief: ${clip(briefBlock(c), 3000)}
Brand vs category, measured in code (deltas, topics, depth, takeaways): ${clip({ deltas: cmp.deltas, topics: cmp.topics, depth: cmp.depth, freshness: cmp.freshness, takeaways: cmp.takeaways, category: cmp.category }, 8000, 25)}
Competitor profiles (summary): ${clip(objList(cmp.competitors, 8).map((x) => { const p = obj(x.profile); return { label: x.label, pages: p.pages, words: p.words, sentence_len_mean: p.sentence_len_mean, readability: p.readability, formality: p.formality, top_terms: p.top_terms, content_types: p.content_types, ai_likeness: obj(p.ai_likeness).score }; }), 5000, 12)}
Brand's own machine-likeness reading of its existing pages: ${clip(ai, 1200)}
Pages that earn search clicks (Search Console, last 120 days): ${clip(gsc, 2500, 15)}
Pages that hold readers (GA4, last 120 days): ${clip(ga4, 2500, 15)}
Brand's best-performing past social posts: ${clip(social ? topPosts(social.posts, 8) : null, 5000, 8)}
Measured style of the brand's social posts: ${clip(socialProfile ? { sentence_len_mean: socialProfile.sentence_len_mean, emoji_per_1k: socialProfile.emoji_per_1k, question_rate: socialProfile.question_rate, top_openers: socialProfile.top_openers, cta_phrases: socialProfile.cta_phrases } : null, 2000)}

Return JSON:
{"what_worked": ["past content that performed and the trait that explains it — cite the figure"],
 "what_to_keep": ["traits of the brand's writing to carry into new content"],
 "what_to_change": ["traits to drop or improve, with the measured reason"],
 "category_habits": ["how the category writes — the things every competitor does, which new content should not copy"],
 "depth_read": "how deep the brand and the category go (words per page) and what depth new content needs",
 "white_space": ["topics or angles nobody in the set covers well"],
 "classification": [{"type": "content type", "who": "brand | competitor name | category", "note": "what it is used for"}],
 "social_read": "what the brand's past posts show about hooks, length, formats and what drew engagement (or 'not available')",
 "human_grade_read": "how human or machine-like the brand's existing content reads, from the measured score and tells"}`,
  });
  if (!read) gaps.push("No model was available, so only the measured comparison is shown — no interpretation was written.");

  const takeaways = strList(cmp.takeaways, 12, 500);
  const deltas = objList(cmp.deltas, 14);
  const md = [
    `## Past content: ${c.brand} against its category`,
    takeaways.length ? bullets(takeaways) : "",
    deltas.length ? `### Measured differences\n${mdTable(["Measure", c.brand, "Category", "Note"], deltas.map((d) => [asStr(d.label ?? d.metric), typeof d.brand === "number" ? num(d.brand, 2) : "—", typeof d.category === "number" ? num(d.category, 2) : "—", asStr(d.note, 200)]))}` : "",
    read ? [
      strList(read.what_worked).length ? `### What has worked\n${bullets(strList(read.what_worked))}` : "",
      strList(read.what_to_keep).length ? `### Keep\n${bullets(strList(read.what_to_keep))}` : "",
      strList(read.what_to_change).length ? `### Change\n${bullets(strList(read.what_to_change))}` : "",
      strList(read.category_habits).length ? `### What the whole category does\n${bullets(strList(read.category_habits))}` : "",
      strList(read.white_space).length ? `### White space\n${bullets(strList(read.white_space))}` : "",
      read.depth_read ? `**Depth.** ${asStr(read.depth_read, 800)}` : "",
      read.social_read ? `**Social.** ${asStr(read.social_read, 900)}` : "",
      read.human_grade_read ? `**How human the existing content reads.** ${asStr(read.human_grade_read, 800)}` : "",
    ].filter(Boolean).join("\n\n") : "",
    gaps.length ? `### Not available\n${bullets(gaps)}` : "",
  ].filter(Boolean).join("\n\n");

  return {
    mode: read ? "llm" : "rules",
    markdown: md,
    output: {
      sites, competitor_keys: competitorKeys, compare, read, gsc_pages: gsc, ga4_pages: ga4,
      social: social ? { read: social.read, posts: social.posts.length, top: topPosts(social.posts, 8), profile: socialProfile } : null,
      social_voice: socialProfile ? obj(socialProfile).voice ?? null : null,
      gaps,
      evidence: [
        ...sites.map((s, i) => ({ id: `PA-${String(i + 1).padStart(3, "0")}`, kind: "crawl", ref: s.url, note: `${s.label}: ${s.pages} pages, ${s.words} words` })),
        ...(gsc.length ? [{ id: "PA-GSC", kind: "gsc", ref: "Search Console page totals, last 120 days", note: `${gsc.length} pages` }] : []),
        ...(ga4.length ? [{ id: "PA-GA4", kind: "ga4", ref: "GA4 pages, last 120 days", note: `${ga4.length} pages` }] : []),
        ...(social?.read ?? []).map((r) => ({ id: `PA-S-${r.platform}`, kind: "social", ref: `${r.platform} @${r.handle}`, note: `${r.posts} posts read through Apify` })),
      ],
    },
  };
}
