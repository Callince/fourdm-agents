import "server-only";
import crypto from "node:crypto";
import type { SocialKey } from "@/lib/strategy";
import { latestCampaign } from "../campaigns";
import { listConnections } from "../connect";
import { MAIN, windsorKeyring } from "../connect/keys";
import type { Row } from "./apify";

/**
 * The brand's OWN social accounts through Windsor.ai — tried before the Apify crawler for the brand (never for
 * competitors: Windsor only sees accounts the agency has connected). Field names were checked against the Windsor
 * field catalogue and a live read on 2026-12-05:
 *   instagram         username, followers_count, follows_count, media_count, biography (profile);
 *                     media_id, media_permalink, media_caption, timestamp, media_like_count, media_comments_count, media_type
 *   youtube           channel_title, subscriber_count (profile); video, video_title, published_at, views, likes, comments, shares
 *   facebook_organic  page_name, page_fans, page_follows (profile); post_id, post_message, post_created_time,
 *                     post_reactions_like_total, post_comments_total, post_activity_by_action_type_share, post_video_views
 * Per-connector endpoint with select_accounts (bare ids) — never /all. The page chosen for this client on the First-party
 * data page is used first (through the Windsor.ai account it was chosen on); otherwise the brand's page is looked for by
 * handle or name on every Windsor.ai account. When none is found, or any call fails, the caller falls back to Apify
 * and logs why.
 */
const BASE = "https://connectors.windsor.ai";
const CONNECTOR: Partial<Record<SocialKey, string>> = { instagram: "instagram", facebook: "facebook_organic", youtube: "youtube" };
/** The First-party data source each platform's page is chosen on (catalog.ts). */
const SOURCE_KEY: Partial<Record<SocialKey, string>> = { instagram: "instagram", facebook: "facebook_pages", youtube: "youtube" };
const LIST_METRIC: Record<string, string> = { instagram: "followers_count", facebook_organic: "page_fans", youtube: "subscriber_count" };

export const windsorPlatforms = (p: SocialKey) => !!CONNECTOR[p];

type WResult = { ok: true; rows: Row[] } | { ok: false; code: string; error: string };

async function wget(key: string, connector: string, fields: string[], q: Record<string, string>): Promise<WResult> {
  const params = new URLSearchParams({ api_key: key, fields: fields.join(","), ...q });
  try {
    const r = await fetch(`${BASE}/${connector}?${params}`, { signal: AbortSignal.timeout(60000) });
    const j = (await r.json().catch(() => null)) as unknown;
    if (Array.isArray(j)) return { ok: true, rows: j as Row[] };
    const o = (j ?? {}) as { data?: Row[]; error?: string; code?: string };
    if (Array.isArray(o.data)) return { ok: true, rows: o.data };
    return { ok: false, code: o.code ?? `http_${r.status}`, error: String(o.error ?? `HTTP ${r.status}`).slice(0, 240) };
  } catch (e) {
    return { ok: false, code: "network", error: (e as Error).message };
  }
}

const ymd = (d: Date) => d.toISOString().slice(0, 10);
const norm = (s: unknown) => String(s ?? "").toLowerCase().replace(/^@/, "").replace(/[^a-z0-9]+/g, "");

// The connected accounts on each connector, per Windsor.ai key — 10 minutes is plenty; an account is connected once and kept.
const lists = new Map<string, { at: number; r: { ok: true; accounts: { id: string; name: string }[] } | { ok: false; code: string; error: string } }>();
async function windsorAccounts(key: string, connector: string) {
  const cacheKey = `${crypto.createHash("sha256").update(key).digest("hex").slice(0, 16)}|${connector}`;
  const hit = lists.get(cacheKey);
  if (hit && Date.now() - hit.at < 10 * 60e3) return hit.r;
  const to = new Date(), from = new Date(Date.now() - 7 * 86400e3);
  const r = await wget(key, connector, ["account_id", "account_name", LIST_METRIC[connector]], { date_from: ymd(from), date_to: ymd(to) });
  const out = r.ok
    ? { ok: true as const, accounts: [...new Map(r.rows.map((x) => [String(x.account_id ?? ""), { id: String(x.account_id ?? ""), name: String(x.account_name ?? x.account_id ?? "") }])).values()].filter((a) => a.id) }
    : { ok: false as const, code: r.code, error: r.error };
  lists.set(cacheKey, { at: Date.now(), r: out });
  return out;
}

/** The brand's page: the one chosen for this client first, then a handle / name match on every Windsor.ai account. */
async function findAccount(tenantId: string, platform: SocialKey, connector: string, brand: string, handle: string):
  Promise<{ ok: true; key: string; acct: { id: string; name: string }; chosen: boolean } | { ok: false; reason: string }> {
  const ring = await windsorKeyring(tenantId);
  if (!ring.length) return { ok: false, reason: "no Windsor.ai key" };
  const h = norm(handle), b = norm(brand);
  const exact = (a: { id: string; name: string }) => !!h && (norm(a.name) === h || norm(a.id) === h);
  const loose = (a: { id: string; name: string }) => b.length >= 4 && norm(a.name).includes(b);
  const chosen = (await listConnections(tenantId).catch(() => [])).find((c) => c.key === SOURCE_KEY[platform])?.accounts ?? [];
  // One page chosen for a single-brand brief is that brand's page, whatever it is called.
  const single = chosen.length === 1 && !(await latestCampaign(tenantId).catch(() => null))?.is_group;
  const pick = chosen.find(exact) ?? chosen.find(loose) ?? (single ? chosen[0] : undefined);
  const pickKey = pick && ring.find((w) => w.id === (pick.via || MAIN))?.key;
  if (pick && pickKey) return { ok: true, key: pickKey, acct: { id: pick.id, name: pick.name }, chosen: true };
  const lists = await Promise.all(ring.map(async (w) => ({ key: w.key, L: await windsorAccounts(w.key, connector) })));
  for (const match of [exact, loose]) for (const { key, L } of lists) {
    const acct = L.ok ? L.accounts.find(match) : undefined;
    if (acct) return { ok: true, key, acct, chosen: false };
  }
  const listed = lists.reduce((n, { L }) => n + (L.ok ? L.accounts.length : 0), 0);
  const failed = lists.map(({ L }) => L).find((L) => !L.ok && L.code !== "no_accounts_configured");
  if (!listed && failed && !failed.ok) return { ok: false, reason: `Windsor ${connector}: ${failed.error}` };
  if (!listed) return { ok: false, reason: `${connector} not connected in Windsor.ai` };
  return { ok: false, reason: `Windsor.ai has ${listed} ${connector} account(s)${ring.length > 1 ? ` across ${ring.length} Windsor.ai accounts` : ""}, none is ${handle || brand}${chosen.length ? " (nor is the page chosen on the First-party data page)" : ""}` };
}

/** Read the brand's own account on one platform. `handle` is the brand's profile handle from the brief. */
export async function windsorOwned(tenantId: string, platform: SocialKey, brand: string, handle: string, limit: number):
  Promise<{ ok: true; account: string; profile: Row; items: Row[] } | { ok: false; reason: string }> {
  const connector = CONNECTOR[platform];
  if (!connector) return { ok: false, reason: "no Windsor connector for this platform" };
  const found = await findAccount(tenantId, platform, connector, brand, handle);
  if (!found.ok) return { ok: false, reason: found.reason };
  const { key, acct } = found;
  const to = new Date(), from = new Date(Date.now() - 90 * 86400e3);
  const q = { date_from: ymd(from), date_to: ymd(to), select_accounts: acct.id };
  const num = (v: unknown) => (v == null || v === "" ? null : Number(v));
  let profile: Row = {}, items: Row[] = [];
  if (connector === "instagram") {
    const [p, m] = await Promise.all([
      wget(key, connector, ["account_id", "username", "name", "followers_count", "follows_count", "media_count", "biography"], q),
      wget(key, connector, ["account_id", "media_id", "media_permalink", "media_caption", "timestamp", "media_like_count", "media_comments_count", "media_type"], q),
    ]);
    if (!p.ok) return { ok: false, reason: `Windsor instagram: ${p.error}` };
    const r = p.rows[0] ?? {};
    profile = { name: r.name ?? acct.name, handle: r.username ?? acct.name, followers: num(r.followers_count), following: num(r.follows_count), posts_count: num(r.media_count), bio: r.biography ?? null, url: `https://www.instagram.com/${r.username ?? acct.name}/` };
    if (m.ok) items = m.rows.map((x) => ({ id: x.media_id, url: x.media_permalink, text: x.media_caption, date: x.timestamp, likes: num(x.media_like_count), comments: num(x.media_comments_count), shares: null, views: null, type: String(x.media_type ?? "").toLowerCase() }));
  } else if (connector === "youtube") {
    const [p, v] = await Promise.all([
      wget(key, connector, ["account_id", "channel_title", "subscriber_count"], q),
      wget(key, connector, ["account_id", "video", "video_title", "published_at", "views", "likes", "comments", "shares"], q),
    ]);
    if (!p.ok) return { ok: false, reason: `Windsor youtube: ${p.error}` };
    const r = p.rows[0] ?? {};
    profile = { name: r.channel_title ?? acct.name, handle: acct.name, followers: num(r.subscriber_count), url: `https://www.youtube.com/channel/${acct.id}` };
    if (v.ok) items = v.rows.filter((x) => x.video).map((x) => ({ id: x.video, url: `https://www.youtube.com/watch?v=${x.video}`, text: x.video_title, date: x.published_at, likes: num(x.likes), comments: num(x.comments), shares: num(x.shares), views: num(x.views), type: "video" }));
  } else {
    const [p, posts] = await Promise.all([
      wget(key, connector, ["account_id", "page_name", "page_fans", "page_follows"], q),
      wget(key, connector, ["account_id", "post_id", "post_message", "post_created_time", "post_reactions_like_total", "post_comments_total", "post_activity_by_action_type_share", "post_video_views"], q),
    ]);
    if (!p.ok) return { ok: false, reason: `Windsor facebook_organic: ${p.error}` };
    const last = p.rows[p.rows.length - 1] ?? {};
    profile = { name: last.page_name ?? acct.name, handle: acct.name, followers: num(last.page_follows) ?? num(last.page_fans), url: `https://www.facebook.com/${acct.id}` };
    if (posts.ok) items = posts.rows.filter((x) => x.post_id).map((x) => ({ id: x.post_id, url: `https://www.facebook.com/${x.post_id}`, text: x.post_message, date: x.post_created_time, likes: num(x.post_reactions_like_total), comments: num(x.post_comments_total), shares: num(x.post_activity_by_action_type_share), views: num(x.post_video_views), type: "post" }));
  }
  items.sort((a, b) => String(b.date ?? "").localeCompare(String(a.date ?? "")));
  return { ok: true, account: `${acct.name} (${acct.id})`, profile, items: items.slice(0, limit) };
}
