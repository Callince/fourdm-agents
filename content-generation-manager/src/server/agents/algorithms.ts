import "server-only";
import fs from "node:fs";
import path from "node:path";
import { kindOf } from "@/lib/content";
import type { AgentCtx, AgentResult } from "./types";
import { askJson, asStr, briefBlock, bullets, clip, mdTable, obj, objList, STYLE, strList, tryPy } from "./shared";

/**
 * What each platform has said in public about how its feed ranks, as it stood on the date below. This is the fallback
 * the agent labels "baseline" — the live read of the platform's own page, when it succeeds, is passed to the model with it.
 */
export const PLATFORM_AS_OF = "2026-06-01";
export const PLATFORM_BASELINE: Record<string, { label: string; sources: string[]; signals: string[]; writing: string[]; limits: Record<string, number | string> }> = {
  instagram: {
    label: "Instagram",
    sources: ["https://transparency.meta.com/features/explaining-ranking/ig-feed/", "https://about.instagram.com/blog/announcements/instagram-ranking-explained"],
    signals: ["Feed, Reels, Stories and Explore are each ranked by their own system", "Signals named by Instagram: how likely you are to spend time on, like, comment on, share and save a post, and your history with the account", "Sends (shares in DMs) and watch time are named as strong signals for reach to non-followers on Reels", "Original content is favoured over re-posted content in recommendations"],
    writing: ["The first line of the caption is what shows before 'more' — it must carry the post", "Captions can be long, but the point belongs in the first 125 characters", "3–5 specific hashtags; hashtag walls add nothing", "Write the caption to be saved or sent, not just liked"],
    limits: { caption_chars: 2200, visible_before_more: 125, hashtags_max: 30, hashtags_suggested: "3-5" },
  },
  facebook: {
    label: "Facebook",
    sources: ["https://transparency.meta.com/features/explaining-ranking/fb-feed/"],
    signals: ["Feed ranks by predicted likelihood of engaging (comment, share, react, time spent) and by who posted", "Meaningful interactions between people weigh more than passive views", "Engagement bait (asking for likes, tags, shares) is demoted", "Links to low-quality pages are demoted; native video and photos travel further than bare links"],
    writing: ["Lead with the story, not the link", "Never ask for likes, shares or tags in the copy", "Short posts (under 80 words) for feed; longer only when the story holds"],
    limits: { visible_before_more: 480, suggested_words: "40-80" },
  },
  linkedin: {
    label: "LinkedIn",
    sources: ["https://www.linkedin.com/help/linkedin/answer/a1339724"],
    signals: ["The feed favours posts that share knowledge and advice relevant to the reader's profession", "Meaningful comments weigh more than reactions", "Dwell time (how long people stay on the post) is used as a quality signal", "Engagement-bait and click-bait formats are demoted; links in the post body can reduce reach"],
    writing: ["The first two lines show before 'see more' — make them a specific observation, not a teaser", "Write from experience: what was done, what happened, what was learned", "Paragraphs, not one-sentence-per-line stacks", "At most 3 hashtags, specific to the subject"],
    limits: { post_chars: 3000, visible_before_more: 210, hashtags_suggested: "0-3" },
  },
  x: {
    label: "X (Twitter)",
    sources: ["https://help.x.com/en/using-x/x-timeline"],
    signals: ["The For You timeline ranks by predicted engagement: replies, reposts, likes, time on post, profile visits", "Replies that the author engages with weigh heavily", "Recency matters more than on other platforms"],
    writing: ["One idea per post; the first seven words decide it", "Plain statements beat teasers; threads only when each post stands alone", "0–1 hashtags"],
    limits: { post_chars: 280, hashtags_suggested: "0-1" },
  },
  youtube: {
    label: "YouTube",
    sources: ["https://www.youtube.com/howyoutubeworks/product-features/recommendations/", "https://www.youtube.com/howyoutubeworks/product-features/search/"],
    signals: ["Recommendations use watch history, watch time, satisfaction surveys, likes and 'not interested'", "Search ranks by relevance of title, description and content to the query, then engagement and quality", "The title and thumbnail decide the click; the first 30 seconds decide the watch"],
    writing: ["Title under 60 characters with the searched phrase near the start", "First two lines of the description carry the summary and the keyword; the rest is detail and chapters", "Scripts: open on the payoff, no long intros"],
    limits: { title_chars: 100, title_suggested: 60, description_chars: 5000, visible_description: 150 },
  },
  threads: {
    label: "Threads",
    sources: ["https://transparency.meta.com/features/explaining-ranking/threads-feed/"],
    signals: ["Ranks by predicted likes, replies, reposts and follows, and by your history with the author", "Conversation (replies) is the main signal Meta names"],
    writing: ["Conversational, one thought, invites a reply without asking for one", "No hashtag walls — one topic tag at most"],
    limits: { post_chars: 500 },
  },
  pinterest: {
    label: "Pinterest",
    sources: ["https://help.pinterest.com/en/business/article/pinterest-seo"],
    signals: ["Pinterest works as a visual search engine: pin title, description and board relevance to the searched phrase", "Fresh pins and saves are engagement signals"],
    writing: ["Title with the searched phrase, description in plain sentences with the keyword once or twice", "Say what the pin helps the person do"],
    limits: { title_chars: 100, description_chars: 500 },
  },
};

type Cached = { pages?: { url: string; title?: string; text?: string }[] };

export async function run(ctx: AgentCtx): Promise<AgentResult> {
  const c = ctx.campaign;
  const kind = kindOf(c.content_kind);
  const gaps: string[] = [];
  const isSocial = ["social", "linkedin", "calendar"].includes(kind.key);
  const platforms = kind.key === "linkedin" ? ["linkedin"] : isSocial ? (c.content_spec?.platforms?.length ? c.content_spec.platforms : ["instagram"]) : [];

  // Search engines: the bundled baseline plus the engines' own status and blog feeds, read now.
  const baseline = await tryPy<Record<string, unknown>>(ctx, "algo_baseline", {}, 30_000);
  let updates: Record<string, unknown>[] = [];
  let sources: Record<string, unknown>[] = [];
  if (kind.seo || !isSocial) {
    ctx.log("Reading the search engines' own update feeds");
    const f = await tryPy<{ items: Record<string, unknown>[]; sources: Record<string, unknown>[] }>(ctx, "algo_fetch", { trackers: false, timeout: 15 }, 90_000);
    updates = (f?.items ?? []).filter((u) => u.date).sort((a, b) => String(b.date).localeCompare(String(a.date))).slice(0, 25);
    sources = f?.sources ?? [];
    if (!f) gaps.push("The search engines' update feeds could not be read just now; the bundled baseline (dated) is used alone.");
    else if (!updates.length) gaps.push("The update feeds were reached but returned no dated items.");
  }

  // Social platforms: read each platform's own explanation of its ranking, live, and keep the dated baseline beside it.
  const live: { platform: string; url: string; title: string; excerpt: string }[] = [];
  for (const p of platforms) {
    const b = PLATFORM_BASELINE[p];
    if (!b) { gaps.push(`${p}: no platform reference is bundled.`); continue; }
    const key = `algo-${p}`;
    const r = await tryPy<{ pages: number }>(ctx, "site_fetch_urls", { key, label: `${b.label} — ranking explained`, urls: b.sources, cache_dir: ctx.cacheDir }, 90_000);
    let got = 0;
    if (r?.pages) {
      try {
        const j = JSON.parse(fs.readFileSync(path.join(ctx.cacheDir, `${key}.json`), "utf8")) as Cached;
        for (const pg of j.pages ?? []) if ((pg.text ?? "").length > 400) { live.push({ platform: p, url: pg.url, title: pg.title ?? "", excerpt: (pg.text ?? "").slice(0, 3500) }); got++; }
      } catch {}
    }
    if (got) ctx.log(`${b.label}: its own ranking page was read (${got} page${got === 1 ? "" : "s"})`);
    else gaps.push(`${b.label}: its own ranking page could not be read just now, so the bundled reference dated ${PLATFORM_AS_OF} is used.`);
  }

  const dir = obj(baseline?.directives);
  const baseDirectives = { content: objList(dir.content, 12), keywords: objList(dir.keywords, 8), eeat: objList(dir.eeat, 8), ai: objList(dir.ai, 6) };
  const read = await askJson(ctx, {
    maxTokens: 7000,
    system: STYLE + "You turn what search engines and social platforms have themselves said about ranking into directives for writers. Mark each directive 'confirmed' only when the supplied source states it; otherwise 'inferred'. Reply with JSON only.",
    prompt: `Brief: ${clip(briefBlock(c), 2500)}
Kind of content: ${kind.label}${platforms.length ? ` on ${platforms.join(", ")}` : ""}
Search baseline (dated ${asStr(baseline?.as_of)}), directives for content, keywords, E-E-A-T and AI search: ${clip(baseDirectives, 7000, 12)}
Recent updates from the engines' own feeds: ${clip(updates.map((u) => ({ date: u.date, engine: u.engine, title: u.title, kind: u.kind, topics: u.topics })), 3500, 20)}
Platform references (bundled, dated ${PLATFORM_AS_OF}): ${clip(Object.fromEntries(platforms.map((p) => [p, PLATFORM_BASELINE[p]])), 5000)}
Platform pages read live just now: ${clip(live, 9000, 8)}

Return JSON:
{"summary": "what matters most for this kind of content right now, in four sentences",
 "content_directives": [{"directive": "what the writer must do", "why": "the ranking reason", "status": "confirmed|inferred", "source": "url or 'bundled baseline'"}],
 "seo_directives": [{"directive": "", "why": "", "status": "", "source": ""}],
 "platform_directives": [{"platform": "", "directive": "", "why": "", "status": "", "source": ""}],
 "recent_changes": [{"date": "", "what": "", "so_what": "what it means for this content"}],
 "avoid": ["things the engines or platforms demote that a writer might do by habit"]}
Give 6-10 content directives. Leave seo_directives empty for social-only work and platform_directives empty when no platform is in scope.`,
  });
  if (!read) gaps.push("No model was available, so the directives below are the bundled references as they stand, not tailored to this brief.");

  const content = read ? objList(read.content_directives, 12) : baseDirectives.content.map((d) => ({ directive: d.text, why: "", status: d.status, source: d.source }));
  const seo = read ? objList(read.seo_directives, 12) : kind.seo ? [...baseDirectives.keywords, ...baseDirectives.eeat].map((d) => ({ directive: d.text, why: "", status: d.status, source: d.source })) : [];
  const plat = read ? objList(read.platform_directives, 30) : platforms.flatMap((p) => [...(PLATFORM_BASELINE[p]?.signals ?? []), ...(PLATFORM_BASELINE[p]?.writing ?? [])].map((t) => ({ platform: p, directive: t, why: "", status: "inferred", source: `bundled reference, ${PLATFORM_AS_OF}` })));
  const row = (d: Record<string, unknown>) => [asStr(d.directive, 400), asStr(d.why, 300), asStr(d.status, 20), asStr(d.source, 120)];
  const md = [
    `## Algorithm intelligence`,
    read ? asStr(read.summary, 1500) : "",
    content.length ? `### For the content\n${mdTable(["Directive", "Why", "Status", "Source"], content.map(row))}` : "",
    seo.length ? `### For SEO\n${mdTable(["Directive", "Why", "Status", "Source"], seo.map(row))}` : "",
    plat.length ? `### By platform\n${mdTable(["Platform", "Directive", "Why", "Status"], plat.map((d) => [asStr(d.platform), asStr(d.directive, 400), asStr(d.why, 300), asStr(d.status, 20)]))}` : "",
    read && objList(read.recent_changes).length ? `### Recent changes\n${mdTable(["Date", "What changed", "So what"], objList(read.recent_changes, 10).map((r) => [asStr(r.date, 20), asStr(r.what, 300), asStr(r.so_what, 300)]))}` : "",
    read && strList(read.avoid).length ? `### Avoid\n${bullets(strList(read.avoid))}` : "",
    gaps.length ? `### Not available\n${bullets(gaps)}` : "",
  ].filter(Boolean).join("\n\n");

  return {
    mode: read ? "llm" : "rules",
    markdown: md,
    output: {
      summary: read ? asStr(read.summary, 1500) : "", content_directives: content, seo_directives: seo, platform_directives: plat,
      recent_changes: read ? objList(read.recent_changes, 10) : [], avoid: read ? strList(read.avoid) : [],
      platforms, platform_limits: Object.fromEntries(platforms.map((p) => [p, PLATFORM_BASELINE[p]?.limits ?? {}])),
      baseline_as_of: asStr(baseline?.as_of), platform_as_of: PLATFORM_AS_OF, updates, sources, live_pages: live.map((l) => ({ platform: l.platform, url: l.url, title: l.title })), gaps,
    },
  };
}
