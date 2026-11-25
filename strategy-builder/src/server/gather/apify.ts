import "server-only";
import catalogue from "../providers/actors.json";
import { apifyRun, ProviderUnavailable } from "../providers";
import { reserve, settle } from "../providers/budget";
import { learn, lesson, num } from "../lessons";

/**
 * The platform-specific crawlers. Every job runs the actor named in providers/actors.json — a catalogue checked
 * against each actor's published input and output schema — fills its input template, and maps the actor's own field
 * names onto one canonical shape, so the pandas side never needs to know which actor produced a row.
 *
 * Cost control: each call is priced before it is sent (items asked for × the actor's per-item price) and reserved
 * against the run's paid-data budget; an answer is cached for seven days, so a re-run does not pay again.
 */
export type Job =
  | "instagram_profile" | "instagram_posts" | "facebook_page" | "facebook_posts" | "youtube_channel" | "linkedin_company_posts" | "x_posts" | "tiktok_profile"
  | "pinterest_profile" | "threads_profile" | "reddit_search" | "quora_search" | "meta_ad_library" | "google_ads_transparency" | "google_maps_reviews"
  | "amazon_search" | "flipkart_search" | "google_play_app" | "app_store_app" | "trustpilot_reviews" | "google_news" | "google_search";

type Spec = { actor: string; input: unknown; items_are: string; posts_path: string | null; output: { profile: Record<string, unknown> | null; item: Record<string, unknown> } };
const JOBS = (catalogue as unknown as { jobs: Record<string, Spec | null> }).jobs;

/** Assumed list price per item, USD (from each actor's pricing card; used only to cap spend before a call). */
const PRICE: Record<Job, { per: number; start?: number }> = {
  instagram_profile: { per: 0.0026 }, instagram_posts: { per: 0.0027 }, facebook_page: { per: 0.012 }, facebook_posts: { per: 0.005, start: 0.001 }, youtube_channel: { per: 0.004 },
  linkedin_company_posts: { per: 0.002 }, x_posts: { per: 0.0004 }, tiktok_profile: { per: 0.0037, start: 0.001 }, pinterest_profile: { per: 0.004 }, threads_profile: { per: 0.005 },
  reddit_search: { per: 0.002, start: 0.02 }, quora_search: { per: 0.001 }, meta_ad_library: { per: 0.0058 }, google_ads_transparency: { per: 0.0019 }, google_maps_reviews: { per: 0.0006, start: 0.004 },
  amazon_search: { per: 0.005 }, flipkart_search: { per: 0.0015, start: 0.005 }, google_play_app: { per: 0.00015 }, app_store_app: { per: 0.0001 }, trustpilot_reviews: { per: 0.0006, start: 0.005 },
  google_news: { per: 0.001, start: 0.005 }, google_search: { per: 0.0045 },
};
const LOWER_COUNTRY: Job[] = ["google_maps_reviews", "google_search", "app_store_app"];
const SINGLE_ITEM: Job[] = ["instagram_profile", "facebook_page", "threads_profile"];

export type Vars = { handle?: string; url?: string; query?: string; limit?: number; country?: string; domain?: string };
export type Row = Record<string, unknown>;
export type JobResult = { job: Job; actor: string; ok: boolean; profile: Row | null; items: Row[]; cached: boolean; est_usd: number; error?: string; reason?: string };

const isRec = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

/** Read "a.b.0.c" or "list[].name" from an item. Missing → undefined. */
export function pick(item: unknown, path: unknown): unknown {
  if (typeof path !== "string" || !path) return undefined;
  let cur: unknown[] = [item];
  let many = false;
  for (const raw of path.split(".")) {
    const arr = raw.endsWith("[]");
    const key = arr ? raw.slice(0, -2) : raw;
    cur = cur.map((c) => (Array.isArray(c) && /^\d+$/.test(key) ? c[Number(key)] : isRec(c) ? c[key] : undefined));
    if (arr) {
      many = true;
      cur = cur.flatMap((c) => (Array.isArray(c) ? c : c == null ? [] : [c]));
    }
  }
  const vals = cur.filter((c) => c !== undefined && c !== null);
  return many ? vals : vals[0];
}

function fill(tpl: unknown, v: Record<string, string | number>): unknown {
  if (typeof tpl === "string") {
    const whole = tpl.match(/^\{\{(\w+)\}\}$/);
    if (whole) return v[whole[1]] ?? "";
    return tpl.replace(/\{\{(\w+)\}\}/g, (_m, k: string) => String(v[k] ?? ""));
  }
  if (Array.isArray(tpl)) return tpl.map((x) => fill(x, v));
  if (isRec(tpl)) return Object.fromEntries(Object.entries(tpl).map(([k, x]) => [k, fill(x, v)]));
  return tpl;
}

function mapRow(src: unknown, map: Record<string, unknown> | null): Row {
  const out: Row = {};
  if (!map) return out;
  for (const [k, p] of Object.entries(map)) {
    if (k === "extra") {
      if (isRec(p)) for (const [ek, ep] of Object.entries(p)) { const x = pick(src, ep); if (x !== undefined) out[ek] = x; }
      continue;
    }
    const x = pick(src, p);
    if (x !== undefined) out[k] = x;
  }
  return out;
}

/** "12,345 followers", "1.2M", 4500 → a number (null when it is not one). */
export function toCount(v: unknown): number | null {
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  if (typeof v !== "string") return null;
  const m = v.replace(/,/g, "").match(/(\d+(?:\.\d+)?)\s*([kmb]|lakh|crore)?/i);
  if (!m) return null;
  const mult: Record<string, number> = { k: 1e3, m: 1e6, b: 1e9, lakh: 1e5, crore: 1e7 };
  return Math.round(Number(m[1]) * (m[2] ? mult[m[2].toLowerCase()] : 1));
}

/** Any date the actors return (ISO string, unix seconds, unix milliseconds) → ISO string, or null. */
export function toIso(v: unknown): string | null {
  if (v == null || v === "") return null;
  if (typeof v === "number" || (typeof v === "string" && /^\d{9,13}$/.test(v))) {
    const n = Number(v);
    const d = new Date(n < 1e11 ? n * 1000 : n);
    return isNaN(+d) ? null : d.toISOString();
  }
  const d = new Date(String(v));
  return isNaN(+d) ? null : d.toISOString();
}

const THREADS_TYPE: Record<string, string> = { "1": "image", "2": "video", "8": "carousel", "19": "text" };
function postType(job: Job, raw: Row): string {
  const t = raw.type;
  if (job === "facebook_posts") return t === true ? "video" : "post";
  if (job === "tiktok_profile") return t === true ? "photo carousel" : "video";
  if (job === "threads_profile") return THREADS_TYPE[String(t)] ?? "post";
  if (job === "x_posts") return raw.is_retweet ? "repost" : raw.is_reply ? "reply" : raw.is_quote ? "quote" : "post";
  if (job === "youtube_channel") return /short/i.test(String(t ?? "")) || /\/shorts\//.test(String(raw.url ?? "")) ? "short" : "video";
  const s = String(t ?? "post").toLowerCase();
  return s === "sidecar" ? "carousel" : s === "graphimage" ? "image" : s === "graphvideo" ? "video" : s || "post";
}

/** One canonical post / review / product / ad row. */
function canon(job: Job, raw: Row): Row {
  const r: Row = { ...raw };
  for (const k of ["likes", "comments", "shares", "views", "rating", "reviews_count", "price"]) if (k in r) r[k] = toCount(r[k]) ?? (typeof r[k] === "number" ? r[k] : null);
  if ("rating" in raw && typeof raw.rating === "number") r.rating = raw.rating; // ratings keep their decimals
  if ("price" in raw && typeof raw.price === "number") r.price = raw.price;
  for (const k of ["date", "start_date"]) if (k in r) r[k] = toIso(r[k]);
  if ("type" in raw || job === "x_posts" || job === "youtube_channel") r.type = postType(job, raw);
  if (typeof r.text === "string") r.text = r.text.slice(0, 2200);
  if (Array.isArray(r.hashtags)) r.hashtags = (r.hashtags as unknown[]).map((h) => String(h)).slice(0, 30);
  if (job === "threads_profile" && !r.url && raw.code) r.url = `https://www.threads.net/post/${String(raw.code)}`;
  return r;
}

export function jobAvailable(job: Job) {
  return !!JOBS[job];
}

/**
 * Run one catalogue job. Never throws: a refused, failed or over-budget call comes back `ok: false` with the reason,
 * and the caller records it as a coverage gap.
 */
export async function runJob(tenantId: string, job: Job, vars: Vars, opts: { maxItems?: number; ttlHours?: number; timeoutSecs?: number } = {}): Promise<JobResult> {
  const spec = JOBS[job];
  const base = { job, actor: spec?.actor ?? "", profile: null, items: [] as Row[], cached: false, est_usd: 0 };
  if (!spec) return { ...base, ok: false, error: "No suitable crawler exists for this platform.", reason: "none" };
  // A crawler that failed on its own account three runs in a row is rested for twelve hours instead of being paid for again.
  const health = await lesson(`job:${job}`);
  if (num(health.skip_until) > Date.now()) return { ...base, ok: false, reason: "rested", error: `This crawler failed repeatedly (${String(health.reason ?? "error")}) and is being rested until ${new Date(num(health.skip_until)).toISOString().slice(0, 16).replace("T", " ")} UTC.` };
  const limit = Math.max(1, Math.round(vars.limit ?? opts.maxItems ?? 20));
  const country = (vars.country ?? "IN")[LOWER_COUNTRY.includes(job) ? "toLowerCase" : "toUpperCase"]();
  const input = fill(spec.input, { handle: vars.handle ?? "", url: vars.url ?? "", query: job === "amazon_search" ? encodeURIComponent(vars.query ?? "").replace(/%20/g, "+") : vars.query ?? "", limit, country, domain: vars.domain ?? "amazon.in" }) as Record<string, unknown>;
  const price = PRICE[job];
  const est = (price.start ?? 0) + price.per * (SINGLE_ITEM.includes(job) ? 1 : limit);
  const hold = reserve(tenantId, est);
  if (!("runId" in hold)) {
    return { ...base, ok: false, reason: "budget", error: `Skipped to stay inside the run's paid-data limit ($${hold.budget.toFixed(2)}; $${hold.runSpent.toFixed(2)} already used).` };
  }
  try {
    const cap = SINGLE_ITEM.includes(job) ? 3 : job === "google_search" ? 3 : limit;
    const r = await apifyRun<Row>(tenantId, spec.actor, input, { maxItems: cap, ttlHours: opts.ttlHours, timeoutSecs: opts.timeoutSecs ?? 240 });
    const real = r.cached ? 0 : (price.start ?? 0) + price.per * Math.max(1, r.items.length);
    settle(tenantId, hold, spec.actor, real, false, "apify");
    const rows = r.items.filter((x) => isRec(x) && !x.noResults && !x.error && !x["#error"]);
    let profile: Row | null = null;
    let items: unknown[] = rows;
    if (spec.posts_path) {
      profile = rows[0] ? mapRow(rows[0], spec.output.profile) : null;
      items = rows.flatMap((x) => { const v = pick(x, spec.posts_path!); return Array.isArray(v) ? v : []; });
    } else if (spec.output.profile && rows[0]) profile = mapRow(rows[0], spec.output.profile);
    if (spec.items_are === "profiles") items = [];
    if (profile) for (const k of ["followers", "following", "posts_count"]) if (k in profile) profile[k] = toCount(profile[k]);
    const mapped = items.map((x) => canon(job, mapRow(x, spec.output.item)));
    // The crawler answered, but none of the fields this app reads are in its rows: its output format has changed.
    const drift = mapped.length >= 3 && mapped.every((m) => Object.values(m).filter((v) => v !== null && v !== undefined && v !== "").length <= 1);
    if (drift) {
      void learn(`job:${job}`, { drift_at: Date.now(), reason: "output fields changed" }, `rows returned by ${spec.actor} carry none of the expected fields`);
      return { ...base, ok: false, reason: "drift", cached: r.cached, est_usd: real, error: `The ${spec.actor} crawler returned ${mapped.length} rows, but not in the format this app reads (its output has changed). The rows were not used.` };
    }
    if (num(health.fails) > 0) void learn(`job:${job}`, { fails: 0, skip_until: 0 }, "recovered");
    return { ...base, ok: true, profile, items: mapped.slice(0, Math.max(limit, 1)), cached: r.cached, est_usd: real };
  } catch (e) {
    settle(tenantId, hold, spec.actor, 0, true, "apify");
    const pu = e instanceof ProviderUnavailable ? e : null;
    // Only the crawler's own failures count against it — a missing key, no credit or the spend limit are not its fault.
    if (!pu || pu.reason === "error" || pu.reason === "plan") {
      const fails = num(health.fails) + 1;
      void learn(`job:${job}`, { fails, reason: pu?.reason ?? "error", ...(fails >= 3 ? { skip_until: Date.now() + 12 * 3600_000 } : {}) }, (e as Error).message);
    }
    return { ...base, ok: false, reason: pu?.reason ?? "error", error: `${(e as Error).message}${pu?.hint ? ` ${pu.hint}` : ""}`.slice(0, 400) };
  }
}

/** "instagram.com/brand/" → "brand"; "@brand" → "brand". */
export function handleOf(url: string): string {
  const u = url.trim().replace(/[?#].*$/, "").replace(/\/+$/, "");
  const seg = u.split("/").filter(Boolean).pop() ?? "";
  return seg.replace(/^@/, "");
}
