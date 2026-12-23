import "server-only";
import { apifyRun, ProviderUnavailable } from "../providers";
import type { AgentCtx } from "./types";
import { asNum, asStr } from "./shared";

export type PastPost = { platform: string; text: string; likes: number | null; comments: number | null; shares: number | null; date: string | null; url: string | null; type: string | null };

type Rec = Record<string, unknown>;
const first = (r: Rec, keys: string[]) => {
  for (const k of keys) if (r[k] != null && r[k] !== "") return r[k];
  return null;
};

/** Which platform a handle or profile URL belongs to, and the profile URL an actor takes. */
export function parseHandle(raw: string): { platform: string; url: string; handle: string } | null {
  const s = raw.trim();
  if (!s) return null;
  const m = s.match(/(instagram\.com|facebook\.com|fb\.com|linkedin\.com|twitter\.com|x\.com|youtube\.com|threads\.net|pinterest\.[a-z.]+)\/(.+)/i);
  if (m) {
    const host = m[1].toLowerCase();
    const platform = host.includes("instagram") ? "instagram" : host.includes("facebook") || host.includes("fb.com") ? "facebook" : host.includes("linkedin") ? "linkedin" : host.includes("twitter") || host === "x.com" ? "x" : host.includes("youtube") ? "youtube" : host.includes("threads") ? "threads" : "pinterest";
    const handle = m[2].replace(/^(company|in|school|@)\//, "").replace(/^@/, "").split(/[/?#]/)[0];
    return { platform, url: /^https?:/i.test(s) ? s : `https://${s}`, handle };
  }
  const pm = s.match(/^(instagram|facebook|linkedin|x|twitter|youtube|threads|pinterest)\s*[:=]\s*@?([\w.\-]+)$/i);
  if (pm) {
    const platform = pm[1].toLowerCase() === "twitter" ? "x" : pm[1].toLowerCase();
    const handle = pm[2];
    const url = platform === "instagram" ? `https://www.instagram.com/${handle}/` : platform === "facebook" ? `https://www.facebook.com/${handle}` : platform === "linkedin" ? `https://www.linkedin.com/company/${handle}/` : platform === "x" ? `https://x.com/${handle}` : `https://${platform}.com/${handle}`;
    return { platform, url, handle };
  }
  return null;
}

/**
 * The brand's own recent posts on the platforms the brief names, read through Apify. Every failure is a gap with its
 * reason — a platform that could not be read is never filled in.
 */
export async function readPastPosts(ctx: AgentCtx, handles: string[], perProfile = 20): Promise<{ posts: PastPost[]; read: { platform: string; handle: string; posts: number }[]; gaps: string[] }> {
  const posts: PastPost[] = [], read: { platform: string; handle: string; posts: number }[] = [], gaps: string[] = [];
  const parsed = handles.map(parseHandle).filter((x): x is NonNullable<ReturnType<typeof parseHandle>> => !!x).slice(0, 6);
  if (handles.length && !parsed.length) gaps.push("The social handles in the brief could not be recognised. Give full profile URLs (https://www.instagram.com/brand/) or `instagram: brand`.");
  for (const h of parsed) {
    if (ctx.stopped()) break;
    try {
      let items: Rec[] = [];
      if (h.platform === "instagram")
        items = (await apifyRun<Rec>(ctx.tenantId, "apify/instagram-scraper", { directUrls: [h.url], resultsType: "posts", resultsLimit: perProfile, addParentData: false }, { ttlHours: 24, maxItems: perProfile, timeoutSecs: 180 })).items;
      else if (h.platform === "facebook")
        items = (await apifyRun<Rec>(ctx.tenantId, "apify/facebook-posts-scraper", { startUrls: [{ url: h.url }], resultsLimit: perProfile }, { ttlHours: 24, maxItems: perProfile, timeoutSecs: 180 })).items;
      else if (h.platform === "x")
        items = (await apifyRun<Rec>(ctx.tenantId, "apidojo/tweet-scraper", { twitterHandles: [h.handle], maxItems: perProfile, sort: "Latest" }, { ttlHours: 24, maxItems: perProfile, timeoutSecs: 180 })).items;
      else if (h.platform === "linkedin")
        items = (await apifyRun<Rec>(ctx.tenantId, "apimaestro/linkedin-company-posts", { company_name: h.handle, limit: perProfile, sort: "recent" }, { ttlHours: 24, maxItems: perProfile, timeoutSecs: 180 })).items;
      else {
        gaps.push(`${h.platform}: past posts are not read for this platform.`);
        continue;
      }
      let n = 0;
      for (const r of items) {
        const stats = (r.stats && typeof r.stats === "object" ? r.stats : {}) as Rec;
        const text = asStr(first(r, ["caption", "text", "full_text", "fullText", "postText", "description", "commentary"]), 4000);
        if (!text || text.length < 15) continue;
        posts.push({
          platform: h.platform, text,
          likes: asNum(first(r, ["likesCount", "likes", "likeCount", "favorite_count"]) ?? first(stats, ["total_reactions", "like", "likes"])),
          comments: asNum(first(r, ["commentsCount", "comments", "replyCount", "reply_count"]) ?? first(stats, ["comments"])),
          shares: asNum(first(r, ["sharesCount", "shares", "retweetCount", "retweet_count"]) ?? first(stats, ["reposts", "shares"])),
          date: asStr(first(r, ["timestamp", "time", "createdAt", "created_at", "posted_at", "date"]), 40) || null,
          url: asStr(first(r, ["url", "postUrl", "post_url", "twitterUrl"]), 400) || null,
          type: asStr(first(r, ["type", "productType", "post_type"]), 40) || null,
        });
        n++;
      }
      read.push({ platform: h.platform, handle: h.handle, posts: n });
      ctx.log(`${h.platform} @${h.handle}: ${n} past post${n === 1 ? "" : "s"} read`);
      if (!n) gaps.push(`${h.platform} @${h.handle}: the profile was reached but no post text came back.`);
    } catch (e) {
      if (ctx.stopped()) throw e;
      const why = e instanceof ProviderUnavailable ? e.message : (e as Error).message;
      gaps.push(`${h.platform} @${h.handle}: past posts could not be read (${why.slice(0, 200)}).`);
      ctx.log(`${h.platform} @${h.handle}: past posts could not be read — ${why.slice(0, 200)}`);
    }
  }
  return { posts, read, gaps };
}

/** Engagement per post, highest first — a post with no engagement figure sorts last, never as zero. */
export function topPosts(posts: PastPost[], n = 8) {
  const eng = (p: PastPost) => (p.likes == null && p.comments == null && p.shares == null ? null : (p.likes ?? 0) + 2 * (p.comments ?? 0) + 3 * (p.shares ?? 0));
  return [...posts].sort((a, b) => (eng(b) ?? -1) - (eng(a) ?? -1)).slice(0, n).map((p) => ({ platform: p.platform, text: p.text.slice(0, 700), likes: p.likes, comments: p.comments, shares: p.shares, date: p.date }));
}
