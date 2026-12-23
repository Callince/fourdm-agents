import "server-only";
import { kindOf } from "@/lib/content";
import { dfs, ProviderUnavailable } from "../providers";
import type { AgentCtx, AgentResult } from "./types";
import { askJson, asStr, briefBlock, bullets, clip, hostOf, mdTable, num, obj, objList, prior, STYLE, strList, tryPy } from "./shared";
import { itemsOf, matchItem } from "./items";

type SerpItem = { type?: string; rank_group?: number; url?: string; domain?: string; title?: string };

export async function run(ctx: AgentCtx): Promise<AgentResult> {
  const c = ctx.campaign;
  const k = kindOf(c.content_kind);
  const gaps: string[] = [];
  const items = itemsOf(ctx);
  const competitorKeys = strList(prior(ctx, "past").competitor_keys, 12);
  if (!competitorKeys.length) gaps.push("No competitor site was read by the past-content agent, so coverage is mapped against search results only (when available).");

  // The pages that hold the results for the primary keywords: what the content really competes with.
  let serpKey: string | undefined;
  const serpRows: { keyword: string; rank: number; url: string; domain: string; title: string }[] = [];
  const primaries = [...new Set(items.map((i) => i.primary).filter((x): x is string => !!x))].slice(0, c.depth === "deep" ? 6 : 3);
  if (k.seo && primaries.length) {
    const own = hostOf(c.brand_url);
    for (const kw of primaries) {
      if (ctx.stopped()) break;
      try {
        const r = await dfs<{ items?: SerpItem[] }>(ctx.tenantId, "/v3/serp/google/organic/live/regular", { keyword: kw, location_code: ctx.geo.primary.dfs_location_code, language_code: ctx.geo.primary.language_code, device: "mobile", depth: 10 }, { ttlHours: 72 });
        const org = (r.result[0]?.items ?? []).filter((x) => x.type === "organic" && x.url).slice(0, 8);
        for (const o of org) serpRows.push({ keyword: kw, rank: o.rank_group ?? 0, url: o.url!, domain: (o.domain ?? hostOf(o.url!)).replace(/^www\./, ""), title: o.title ?? "" });
        ctx.log(`Search results for "${kw}": ${org.length} pages${r.cached ? " (cached)" : ""}`);
      } catch (e) {
        if (ctx.stopped()) throw e;
        const why = e instanceof ProviderUnavailable ? e.message : (e as Error).message;
        gaps.push(`Search results for "${kw}" could not be read (${why.slice(0, 160)}).`);
        if (e instanceof ProviderUnavailable) break; // the same reason would repeat for every keyword
      }
    }
    const urls = [...new Set(serpRows.filter((r) => r.domain !== own && !/youtube\.com|wikipedia\.org|amazon\.|flipkart\.|facebook\.com|instagram\.com|reddit\.com|quora\.com/.test(r.domain)).map((r) => r.url))].slice(0, 14);
    if (urls.length) {
      const f = await tryPy<{ pages: number }>(ctx, "site_fetch_urls", { key: "serp", label: "Pages ranking for the primary keywords", urls, cache_dir: ctx.cacheDir }, 180_000);
      if (f?.pages) { serpKey = "serp"; ctx.log(`${f.pages} ranking page${f.pages === 1 ? "" : "s"} read`); }
      else gaps.push("The ranking pages were found but could not be read.");
    }
  } else if (k.seo) gaps.push("There is no primary keyword, so no search results were read.");

  const map = await tryPy<Record<string, unknown>>(ctx, "comp_map", { cache_dir: ctx.cacheDir, brand_key: "brand", competitor_keys: competitorKeys, serp_key: serpKey, items: items.map(matchItem), kind: k.key }, 240_000);
  if (!map) gaps.push("The coverage map could not be computed.");
  gaps.push(...strList(map?.gaps, 8, 300));
  const coverage = objList(map?.coverage, 60);

  const read = coverage.length ? await askJson(ctx, {
    maxTokens: 9000,
    system: STYLE + "You are briefing writers on how each planned piece beats what competitors have already published on it. Work only from the mapped pages. Reply with JSON only.",
    prompt: `Brief: ${clip(briefBlock(c), 2500)}
Planned outputs: ${clip(items.map((i) => ({ idx: i.idx, label: i.label, topic: i.topic, angle: i.angle, primary: i.primary })), 5000, 60)}
Coverage per output (best competing page per site, similarity, words, their headings, shared themes, terms nobody's headings use): ${clip(coverage, 14000, 60)}
Category patterns (titles and headings): ${clip(map?.category, 2000)}
What everybody says (terms most sites share): ${clip(map?.saturation, 1500, 25)}
White space from the past-content read: ${clip(obj(prior(ctx, "past").read).white_space, 1500)}

Return JSON:
{"summary": "what the competition looks like for this set, in four sentences",
 "items": [{"idx": 1, "competing": "who covers it best and how (cite words and headings)", "beat_it_with": "the angle, depth, proof or format that would beat it", "do_not_repeat": ["the points every competing page makes"], "include": ["points or proof the competing pages lack that the brand can honestly supply"], "depth_words": 0}],
 "category_cliches": ["phrases and framings the whole category repeats — writers must not use them"],
 "differentiators": ["what this brand can say that the competitors cannot, from the supplied material"]}
One entry per output. depth_words: copy the mapped depth_target_words, or 0 when it is not available.`,
  }) : null;
  if (coverage.length && !read) gaps.push("No model was available, so the map is shown without a how-to-beat-it brief.");

  const briefs = new Map(objList(read?.items, 60).map((x) => [Number(x.idx), x]));
  const md = [
    `## Competitive mapping`,
    read ? asStr(read.summary, 1500) : "",
    coverage.length ? mdTable(["#", "Output", "Strongest competing page", "Words", "Beat it with"], coverage.map((cv) => {
      const top = objList(cv.competitors, 1)[0];
      const it = items.find((i) => i.idx === Number(cv.idx));
      return [Number(cv.idx), it?.label ?? "", top ? `${asStr(top.label)} — ${asStr(top.title, 90)}` : "none found", top ? num(top.words) : "—", asStr(briefs.get(Number(cv.idx))?.beat_it_with, 260) || "—"];
    })) : "",
    read && strList(read.category_cliches).length ? `### Category clichés (not to be used)\n${bullets(strList(read.category_cliches, 14))}` : "",
    read && strList(read.differentiators).length ? `### What only this brand can say\n${bullets(strList(read.differentiators, 10))}` : "",
    serpRows.length ? `### Search results read\n${mdTable(["Keyword", "Rank", "Site", "Title"], serpRows.slice(0, 24).map((r) => [r.keyword, r.rank, r.domain, r.title.slice(0, 90)]))}` : "",
    gaps.length ? `### Not available\n${bullets(gaps)}` : "",
  ].filter(Boolean).join("\n\n");

  return {
    mode: read ? "llm" : "rules",
    markdown: md,
    output: { map, serp: serpRows, serp_key: serpKey ?? null, competitor_keys: competitorKeys, summary: read ? asStr(read.summary, 1500) : "", items: objList(read?.items, 60), category_cliches: read ? strList(read.category_cliches, 20) : [], differentiators: read ? strList(read.differentiators, 12) : [], gaps },
  };
}
