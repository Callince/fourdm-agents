/**
 * Instagram Platform API — the brand's OWN Instagram professional account, read directly from Meta.
 *
 *   token      a long-lived access token pasted on Connect accounts (never an app login flow: Meta's documentation says an
 *              app that serves only accounts the agency owns or manages needs none). Two kinds are accepted:
 *                Instagram Login   "IG…"  → graph.instagram.com, the account is /me
 *                Facebook Login    "EA…"  → graph.facebook.com, the account is the one linked to a Page the user manages
 *   account    username, followers, media count
 *   by day     reach, views, interactions (GET /{id}/insights, period=day, metric_type=total_value, one day per call)
 *   by post    every post and reel published in the window with its own reach, views, likes, comments, shares, saves
 *
 * Stored in social_rows / social_posts (platform 'instagram', source 'direct'), the tables the measurement modules
 * already read. A figure Meta does not return is stored as null, never as 0.
 *
 * Reference (read 2026-12-13): developers.facebook.com/documentation/instagram-platform — API v27.0.
 * BMM_IG_API_BASE points both hosts at a stand-in server for the tests (…/ig and …/fb).
 */
import { steadyFetch } from "../steady";
import { tx } from "../db";
import { getCredential, putCredential } from "../vault";
import { serviceKey } from "../llm";
import type { SocialPostRow, SocialRow } from "./adnorm";
import { replaceSocial, replaceSocialPosts } from "./adstore";

export const IG_API_VERSION = "v27.0";
const base = () => (process.env.BMM_IG_API_BASE || "").replace(/\/$/, "");
const HOSTS = () => (base() ? { instagram: `${base()}/ig`, facebook: `${base()}/fb` } : { instagram: "https://graph.instagram.com", facebook: "https://graph.facebook.com" });

export type IgLogin = "instagram" | "facebook";
export type IgAccount = { login: IgLogin; id: string; username: string; name: string; followers: number | null; media_count: number | null; others: string[] };
export type IgReason = "rejected" | "permission" | "rate" | "no_account" | "error";

export class IgError extends Error {
  constructor(public reason: IgReason, message: string, public hint = "", public code: number | null = null) { super(message); }
}

type J = Record<string, unknown>;
const rec = (v: unknown): J => (v && typeof v === "object" && !Array.isArray(v) ? (v as J) : {});
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const num = (v: unknown): number | null => { const n = typeof v === "number" ? v : typeof v === "string" && v.trim() !== "" ? Number(v) : NaN; return Number.isFinite(n) ? n : null; };
const hide = (s: string, token: string) => s.split(token).join("•••");

const HINT: Record<IgReason, string> = {
  rejected: "Meta did not accept the token (expired, revoked or copied incompletely). Create a new long-lived token in the Meta App Dashboard and save it again.",
  permission: "The token lacks a permission. Instagram Login tokens need instagram_business_basic and instagram_business_manage_insights; Facebook Login tokens need instagram_basic, instagram_manage_insights, pages_show_list and pages_read_engagement.",
  rate: "Meta's rate limit for this account was reached. It frees up within the hour; the next pull continues.",
  no_account: "The token's user manages no Facebook Page with a linked Instagram professional account. Link the account to a Page, or use an Instagram Login token of the account itself.",
  error: "",
};

/** Meta's error object → what it means here. Pure; exported for the tests. */
export function igReason(status: number, error: unknown): IgReason | null {
  const e = rec(error);
  if (status >= 200 && status < 300 && !Object.keys(e).length) return null;
  const code = num(e.code), type = String(e.type ?? ""), msg = String(e.message ?? "");
  if (code === 190 || (type === "OAuthException" && /expired|invalid|session|access token/i.test(msg) && code !== 10 && !(code != null && code >= 200 && code < 300))) return "rejected";
  if (code === 4 || code === 17 || code === 32 || code === 613 || code === 80002 || status === 429) return "rate";
  if (code === 10 || code === 3 || (code != null && code >= 200 && code < 300) || status === 403) return "permission";
  return "error";
}

async function get(token: string, login: IgLogin, path: string, params: Record<string, string | number | undefined> = {}, versioned = true): Promise<J> {
  const u = new URL(`${HOSTS()[login]}${versioned ? `/${IG_API_VERSION}` : ""}/${path.replace(/^\//, "")}`);
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== "") u.searchParams.set(k, String(v));
  let r: Response;
  try {
    // The token travels in the Authorization header, so it is never part of a URL that could be logged.
    r = await steadyFetch("Instagram API", u.toString(), { headers: { authorization: `Bearer ${token}`, accept: "application/json" } }, { timeoutMs: 60_000, kind: "read" });
  } catch (e) {
    throw new IgError("error", `Instagram API could not be reached (${hide(String((e as Error).message ?? e), token).slice(0, 120)})`);
  }
  const json = rec(await r.json().catch(() => ({})));
  const reason = igReason(r.status, json.error);
  if (reason) {
    const err = rec(json.error);
    throw new IgError(reason, `Instagram API: ${hide(String(err.message ?? `HTTP ${r.status}`), token).slice(0, 220)}`, HINT[reason], num(err.code));
  }
  return json;
}

/** Which API a token belongs to. Meta's Instagram Login tokens start with "IG", Facebook Login tokens with "EA". */
export const loginOf = (token: string): IgLogin | null => (/^IG/.test(token) ? "instagram" : /^EA/.test(token) ? "facebook" : null);

type Listed = Omit<IgAccount, "others"> & { page: string };

/** Every Instagram professional account the token can read: one for an Instagram Login token, one per linked Page for a Facebook Login token. */
async function listVia(token: string, login: IgLogin): Promise<Listed[]> {
  if (login === "instagram") {
    const j = await get(token, "instagram", "me", { fields: "user_id,username,name,account_type,followers_count,media_count" });
    const m = rec(arr(j.data)[0] ?? j); // Meta's own example wraps the object in data[]; the live API returns it flat
    const id = String(m.user_id ?? m.id ?? "");
    if (!id) throw new IgError("no_account", "Instagram API: the token did not name an Instagram professional account", HINT.no_account);
    return [{ login, id, username: String(m.username ?? ""), name: String(m.name ?? ""), followers: num(m.followers_count), media_count: num(m.media_count), page: "" }];
  }
  const out: Listed[] = [];
  let after = "";
  for (let page = 0; page < 10; page++) {
    const j = await get(token, "facebook", "me/accounts", { fields: "name,instagram_business_account{id,username,name,followers_count,media_count}", limit: 100, after: after || undefined });
    for (const p of arr(j.data)) {
      const a = rec(rec(p).instagram_business_account);
      if (a.id && !out.some((o) => o.id === String(a.id)))
        out.push({ login, id: String(a.id), username: String(a.username ?? ""), name: String(a.name ?? ""), followers: num(a.followers_count), media_count: num(a.media_count), page: String(rec(p).name ?? "") });
    }
    const pg = rec(j.paging);
    after = pg.next ? String(rec(pg.cursors).after ?? "") : "";
    if (!after) break;
  }
  if (!out.length) throw new IgError("no_account", "Instagram API: the token's user manages no Page with a linked Instagram professional account", HINT.no_account);
  return out;
}

async function either<T>(token: string, f: (login: IgLogin) => Promise<T>): Promise<T> {
  const known = loginOf(token);
  if (known) return f(known);
  try { return await f("instagram"); } catch (e) {
    if (e instanceof IgError && e.reason !== "rejected" && e.reason !== "error") throw e;
    return f("facebook");
  }
}

/** The accounts a token can read, for the picker. */
export const igAccounts = (token: string): Promise<Listed[]> => either(token, (login) => listVia(token, login));

/** The Instagram professional account a token reads. `prefer` (an account id or a username) picks one when a Facebook token manages several; otherwise the first. */
export async function igAccount(token: string, prefer = ""): Promise<IgAccount> {
  const all = await igAccounts(token);
  const want = prefer.trim().replace(/^@/, "").toLowerCase();
  const pick = (want && all.find((a) => a.id === want || a.username.toLowerCase() === want)) || all[0];
  const { page: _page, ...acc } = pick;
  return { ...acc, others: all.filter((a) => a !== pick).map((a) => a.username || a.id) };
}

/** The account chosen for this brand on Connect accounts ("" = none chosen, the first is read). */
export async function chosenAccount(tenantId: string): Promise<string> {
  const r = await tx([tenantId], (q) => q.one<{ id: string | null }>(`select config -> 'ig_account' ->> 'id' id from connections where tenant_id = $1 and key = 'instagram'`, [tenantId])).catch(() => null);
  return r?.id ?? "";
}

/** Choose which account is read. The id must be one the token can read; returns the list with the choice applied. */
export async function chooseAccount(tenantId: string, id: string): Promise<{ accounts: Listed[]; selected: string }> {
  const token = await serviceKey(tenantId, "instagram");
  if (!token) throw new IgError("error", "No Instagram token is saved for this brand");
  const accounts = await igAccounts(token);
  const hit = accounts.find((a) => a.id === id);
  if (!hit) throw new IgError("no_account", "That Instagram account is not one this token can read");
  await tx([tenantId], (q) => q.q(`update connections set config = coalesce(config, '{}'::jsonb) || $2::jsonb where tenant_id = $1 and key = 'instagram'`, [tenantId, JSON.stringify({ ig_account: { id: hit.id, username: hit.username } })]));
  return { accounts, selected: hit.id };
}

// ───────────── by day ─────────────

const DAY = 864e5;
const iso = (t: number) => new Date(t).toISOString().slice(0, 10);
export const DAY_METRICS = ["reach", "views", "total_interactions", "accounts_engaged"] as const;
type DayMetric = (typeof DAY_METRICS)[number];
export type IgDay = { date: string } & Record<DayMetric, number | null>;

/** `total_value` answer → metric → value. A metric Meta left out (it returns an empty set, not 0) stays absent. Pure. */
export function parseTotals(json: unknown): Record<string, number> {
  const out: Record<string, number> = {};
  for (const x of arr(rec(json).data)) {
    const m = rec(x);
    const v = num(rec(m.total_value).value) ?? num(rec(arr(m.values).slice(-1)[0]).value);
    if (m.name && v != null) out[String(m.name)] = v;
  }
  return out;
}

async function dayTotals(token: string, acc: IgAccount, date: string, metrics: readonly string[]): Promise<Record<string, number>> {
  const since = Math.floor(Date.parse(`${date}T00:00:00Z`) / 1000);
  const ask = (m: string) => get(token, acc.login, `${acc.id}/insights`, { metric: m, period: "day", metric_type: "total_value", since, until: since + 86400 }).then(parseTotals);
  try { return await ask(metrics.join(",")); } catch (e) {
    // One metric the account cannot have (fewer than 100 followers, a metric still rolling out) fails the whole call
    // with "An unknown error has occurred" — ask for each by itself and keep what answers.
    if (!(e instanceof IgError) || e.reason !== "error" || metrics.length < 2) throw e;
    const out: Record<string, number> = {};
    for (const m of metrics) Object.assign(out, await ask(m).catch((x) => { if (x instanceof IgError && x.reason !== "error") throw x; return {}; }));
    return out;
  }
}

async function pool<T, R>(items: T[], n: number, fn: (x: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => { while (i < items.length) { const k = i++; out[k] = await fn(items[k]); } }));
  return out;
}

export async function igDaily(token: string, acc: IgAccount, from: string, to: string): Promise<IgDay[]> {
  const days: string[] = [];
  for (let t = Date.parse(from); t <= Date.parse(to); t += DAY) days.push(iso(t));
  return pool(days, 4, async (date) => {
    const v = await dayTotals(token, acc, date, DAY_METRICS);
    return { date, reach: v.reach ?? null, views: v.views ?? null, total_interactions: v.total_interactions ?? null, accounts_engaged: v.accounts_engaged ?? null };
  });
}

// ───────────── by post ─────────────

export type IgPost = { id: string; date: string; type: string; caption: string; url: string; reach: number | null; views: number | null; likes: number | null; comments: number | null; shares: number | null; saves: number | null };
const POST_METRICS = ["reach", "views", "likes", "comments", "shares", "saved"];
const MAX_POSTS = 2000;

/** Media list item → post (counts from the node; insights are added afterwards). Pure. */
export function parseMedia(x: unknown): IgPost | null {
  const m = rec(x);
  const ts = typeof m.timestamp === "string" ? Date.parse(m.timestamp.replace(/([+-]\d{2})(\d{2})$/, "$1:$2")) : NaN;
  if (!m.id || !Number.isFinite(ts)) return null;
  const product = String(m.media_product_type ?? "").toUpperCase(), kind = String(m.media_type ?? "").toUpperCase();
  const type = product === "REELS" ? "reel" : kind === "CAROUSEL_ALBUM" ? "carousel" : kind === "VIDEO" ? "video" : kind === "IMAGE" ? "image" : (product || kind).toLowerCase();
  return { id: String(m.id), date: iso(ts), type, caption: String(m.caption ?? "").slice(0, 2200), url: String(m.permalink ?? ""), reach: null, views: null, likes: num(m.like_count), comments: num(m.comments_count), shares: null, saves: null };
}

export async function igPosts(token: string, acc: IgAccount, from: string, to: string, note: (s: string) => void = () => {}): Promise<IgPost[]> {
  const since = Math.floor(Date.parse(`${from}T00:00:00Z`) / 1000), until = Math.floor(Date.parse(`${to}T00:00:00Z`) / 1000) + 86400;
  const posts: IgPost[] = [];
  let after: string | undefined;
  for (let page = 0; page < 40 && posts.length < MAX_POSTS; page++) {
    const j = await get(token, acc.login, `${acc.id}/media`, { fields: "id,caption,media_type,media_product_type,permalink,timestamp,like_count,comments_count", since, until, limit: 100, after });
    const got = arr(j.data).map(parseMedia).filter((p): p is IgPost => !!p);
    posts.push(...got.filter((p) => p.date >= from && p.date <= to));
    after = String(rec(rec(j.paging).cursors).after ?? "") || undefined;
    // Newest first: once a page is wholly older than the window there is nothing further to read.
    if (!after || !rec(j.paging).next || (got.length && got.every((p) => p.date < from))) break;
  }
  let without = 0;
  await pool(posts, 4, async (p) => {
    const read = (metrics: string[]) => get(token, acc.login, `${p.id}/insights`, { metric: metrics.join(",") }).then(parseTotals);
    let v: Record<string, number> = {};
    try { v = await read(POST_METRICS); } catch (e) {
      if (e instanceof IgError && (e.reason === "rejected" || e.reason === "rate")) throw e;
      // A post from before the account became professional, or a metric its format does not have.
      v = await read(["reach", "likes", "comments", "shares", "saved"]).catch(() => ({}));
    }
    if (!Object.keys(v).length) without++;
    p.reach = v.reach ?? null; p.views = v.views ?? null; p.shares = v.shares ?? null; p.saves = v.saved ?? null;
    p.likes = v.likes ?? p.likes; p.comments = v.comments ?? p.comments;
  });
  if (without) note(`${without} of ${posts.length} posts returned no insights from Meta (published before the account was professional, or too few viewers); their likes and comments are kept, reach and views are not available.`);
  return posts;
}

// ───────────── token upkeep ─────────────

/** An Instagram Login token lasts 60 days and can be renewed once it is a day old. Renewed weekly; a failure changes nothing. */
async function keepFresh(tenantId: string, token: string): Promise<string> {
  if (loginOf(token) !== "instagram") return token;
  const cur = await tx([tenantId], (q) => getCredential(q, tenantId, "instagram")).catch(() => null);
  if (!cur || (cur.secret.access_token ?? "") !== token) return token; // a workspace-wide or shared token is not ours to rewrite
  const last = Date.parse(String(cur.meta.refreshed_at ?? cur.meta.saved_at ?? "")) || 0;
  if (!last) { await tx([tenantId], (q) => q.q(`update credentials set meta = meta || $3::jsonb where tenant_id = $1 and kind = $2`, [tenantId, "instagram", JSON.stringify({ saved_at: new Date().toISOString() })])).catch(() => {}); return token; }
  if (Date.now() - last < 7 * DAY) return token;
  try {
    const j = await get(token, "instagram", "refresh_access_token", { grant_type: "ig_refresh_token", access_token: token }, false);
    const fresh = String(j.access_token ?? "");
    if (fresh.length < 40) return token;
    const expires = num(j.expires_in);
    await tx([tenantId], (q) => putCredential(q, tenantId, "instagram", { access_token: fresh }, { ...cur.meta, refreshed_at: new Date().toISOString(), expires_at: expires ? new Date(Date.now() + expires * 1000).toISOString() : null }));
    return fresh;
  } catch { return token; }
}

// ───────────── pull ─────────────

export type IgPull = { ok: boolean; skipped: boolean; social: number; posts: number; account: IgAccount | null; message: string };

/**
 * Read the brand's own Instagram account for [from, to] and replace what is stored for those days.
 * Never throws: a token problem is the message, and nothing already stored is touched.
 */
export async function pullInstagram(tenantId: string, from: string, to: string, log: (line: string) => void = () => {}, prefer = ""): Promise<IgPull> {
  const none = { ok: true, skipped: true, social: 0, posts: 0, account: null };
  let token = await serviceKey(tenantId, "instagram");
  if (!token) return { ...none, message: "" };
  if (process.env.BMM_PROVIDERS === "off" && !base()) return { ...none, message: "Instagram (direct): provider calls are switched off on this server, so the account was not read." };
  const end = to > iso(Date.now()) ? iso(Date.now()) : to;
  if (from > end) return { ...none, message: "Instagram (direct): the measurement brief's dates have not started yet — nothing to read." };
  try {
    token = await keepFresh(tenantId, token);
    const acc = await igAccount(token, prefer || (await chosenAccount(tenantId)));
    log(`Instagram (direct): reading @${acc.username || acc.id} for ${from} → ${end}…`);
    const notes: string[] = [];
    const days = await igDaily(token, acc, from, end);
    const today = iso(Date.now());
    const rows: SocialRow[] = days
      .map((d) => ({ platform: "instagram", account_id: acc.id, account_name: acc.username || acc.name, date: d.date, reach: d.reach, impressions: d.views, engagements: d.total_interactions,
        // Meta gives the follower total only as of now, so only today's row carries it.
        followers: d.date === today ? acc.followers : null, new_followers: null, profile_views: null, video_views: null }))
      .filter((r) => r.reach != null || r.impressions != null || r.engagements != null || r.followers != null);
    const posts = await igPosts(token, acc, from, end, (s) => notes.push(s));
    const postRows: SocialPostRow[] = posts.map((p) => ({ platform: "instagram", account_id: acc.id, post_id: p.id, date: p.date, post_type: p.type, text: p.caption, url: p.url, reach: p.reach, impressions: p.views,
      likes: p.likes, comments: p.comments, shares: p.shares, saves: p.saves, video_views: p.type === "reel" || p.type === "video" ? p.views : null }));
    if (!rows.length && !postRows.length)
      return { ok: true, skipped: false, social: 0, posts: 0, account: acc, message: `Instagram (direct): @${acc.username || acc.id} — Meta returned no figures and no posts for ${from} → ${end}, so nothing was stored and what was there before is unchanged.` };
    await replaceSocial(tenantId, "direct", "instagram", from, end, rows);
    await replaceSocialPosts(tenantId, "direct", "instagram", from, end, postRows);
    const empty = days.length - rows.length;
    if (empty) notes.push(`${empty} of ${days.length} days returned no figures from Meta and are stored as not available, not as zero.`);
    if (acc.others.length) notes.push(`The token also manages ${acc.others.slice(0, 5).map((u) => `@${u}`).join(", ")}; @${acc.username} was read. Another account can be chosen on Connect accounts.`);
    return { ok: true, skipped: false, social: rows.length, posts: postRows.length, account: acc,
      message: `Instagram (direct): @${acc.username || acc.id} — ${rows.length} days of reach, views and interactions and ${postRows.length} posts read from Meta's Instagram API for ${from} → ${end}.${notes.length ? ` ${notes.join(" ")}` : ""}` };
  } catch (e) {
    const x = e instanceof IgError ? e : null;
    return { ok: false, skipped: false, social: 0, posts: 0, account: null, message: `Instagram (direct): not read — ${x ? `${x.message.replace(/\.$/, "")}.${x.hint ? ` ${x.hint}` : ""}` : `unexpected error (${String((e as Error).message ?? e).slice(0, 140)}).`} What was stored before is unchanged.` };
  }
}
