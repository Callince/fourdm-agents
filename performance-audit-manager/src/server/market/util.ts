import { brandDomain, competitorKey, type Campaign } from "../campaigns";
import { DEPTHS } from "@/lib/audit";

/** Shared pieces of the market stores (slice D). No I/O here. */
export const FRESH_DAYS = 7;
export const PULL_KINDS = ["meta_ads", "google_ads", "fb_posts", "fb_comments", "ig_posts", "youtube", "seo", "serp"] as const;
export type PullKind = (typeof PULL_KINDS)[number];
export const KIND_LABEL: Record<PullKind, string> = { meta_ads: "Meta ads (Ad Library)", google_ads: "Google ads (Transparency Center)", fb_posts: "Facebook page posts", fb_comments: "Facebook comments", ig_posts: "Instagram posts", youtube: "YouTube videos", seo: "Search presence", serp: "Search results" };

export type Entity = { name: string; key: string; domain: string; url: string; is_brand: boolean };
export const slugOf = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
const hostOf = (u?: string | null) => { try { return u ? new URL(/^https?:\/\//i.test(u) ? u : `https://${u}`).hostname.replace(/^www\./, "").toLowerCase() : ""; } catch { return ""; } };

/** The brand and the competitors this run covers (the first `n` named in the brief; `n` defaults to the depth's allowance). */
export function entitiesFor(c: Campaign, n?: number): { brand: Entity; competitors: Entity[] } {
  const limit = Math.max(0, n ?? DEPTHS[c.depth]?.competitors ?? 5);
  const seen = new Set<string>();
  const competitors: Entity[] = [];
  for (const x of c.competitors ?? []) {
    if (!x?.name?.trim()) continue;
    const key = competitorKey(x);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    competitors.push({ name: x.name.trim(), key, domain: hostOf(x.url), url: x.url ?? "", is_brand: false });
    if (competitors.length >= limit) break;
  }
  const domain = brandDomain(c);
  return { brand: { name: c.brand, key: domain || slugOf(c.brand), domain, url: c.brand_url, is_brand: true }, competitors };
}

/** Category → the key calibration points and benchmarks are pooled by. Must match `pam.demomarket.category_key`. */
export function categoryKey(category: string): string {
  const t = (category || "").toLowerCase();
  if (/electric|\bev\b|scooter|two[- ]wheel/.test(t)) return "electric-two-wheelers";
  return slugOf(t.replace(/\(.*?\)/g, "")).slice(0, 60);
}

export const isoDay = (d: Date) => d.toISOString().slice(0, 10);
export const daysAgo = (n: number, from = new Date()) => isoDay(new Date(from.getTime() - n * 864e5));
/** The six calendar months ending with the month of `end` (YYYY-MM-01). */
export function monthsBack(end: string, n = 6): string[] {
  const e = new Date(end.slice(0, 10) + "T00:00:00Z");
  const out: string[] = [];
  for (let i = n - 1; i >= 0; i--) { const d = new Date(Date.UTC(e.getUTCFullYear(), e.getUTCMonth() - i, 1)); out.push(isoDay(d)); }
  return out;
}
/** Demo rows carry a source that starts with "demo" in market_pulls / market_seo (those tables' keys have no room for the flag). */
export const DEMO_SOURCE = "demo";
