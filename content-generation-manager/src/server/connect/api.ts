import "server-only";
import { sys, sysOne, tx } from "../db";
import { keepAwake } from "../awake";
import { ApiError, unprocessable } from "../http";
import { catalogItem } from "./catalog";
import { ConnectError } from "./google";
import { pullAll, type PullResult } from "./pull";
import { isDemoTenant, listConnections } from "./store";
import { propertyMatch } from "./verify";

/** A ConnectError is the user's to fix (bad key, missing permission…): surface it as a 422 with its hint. */
export async function guard<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (e) {
    if (e instanceof ApiError) throw e;
    if (e instanceof ConnectError) throw unprocessable(e.message, e.hint);
    throw e;
  }
}

/**
 * The data pull. One job per brand at a time, started four ways:
 *   manual   — the "Pull data" button
 *   connect  — an account has just passed its check, so its history is fetched straight away
 *   builder  — the campaign builder is starting and the stored data is more than a day old
 *   daily    — the scheduler, once a day for every brand with ready accounts
 * Every run is written to pull_runs, so the page can show what was pulled, when and why — across restarts.
 */
export type PullTrigger = "manual" | "connect" | "builder" | "daily";
export type PullJob = { state: "running" | "done" | "error"; trigger: PullTrigger; startedAt: string; finishedAt: string | null; days: number | null; log: string[]; result: PullResult | null; error: string | null };
const g = globalThis as unknown as { __cgmPullJobs?: Map<string, PullJob>; __cgmPullWait?: Map<string, Promise<void>>; __cgmPullAgain?: Map<string, PullTrigger> };
const jobs = (g.__cgmPullJobs ??= new Map<string, PullJob>());
const waits = (g.__cgmPullWait ??= new Map<string, Promise<void>>());
const again = (g.__cgmPullAgain ??= new Map<string, PullTrigger>());

export const pullJob = (tenantId: string) => jobs.get(tenantId) ?? null;

// A run is written the moment it starts and completed when it ends, so a pull cut short by a restart leaves a trace.
const recordStart = (tenantId: string, job: PullJob) =>
  tx([tenantId], (q) => q.q(`insert into pull_runs (tenant_id, trigger, days, started_at) values ($1,$2,$3,$4)`, [tenantId, job.trigger, job.days, job.startedAt])).catch((e) => console.error("[connect] could not record the pull:", (e as Error).message));
const record = (tenantId: string, job: PullJob) =>
  tx([tenantId], (q) => q.q(
    `update pull_runs set finished_at = $3, ok = $4, rows = $5::jsonb, messages = $6::jsonb, error = $7 where tenant_id = $1 and started_at = $2`,
    [tenantId, job.startedAt, job.finishedAt, !!job.result?.ok, JSON.stringify(job.result?.rows ?? {}), JSON.stringify(job.result?.messages ?? []), job.error])).catch((e) => console.error("[connect] could not record the pull:", (e as Error).message));

/** At boot: pulls that were running when the server stopped are closed as interrupted, and returned so they can be run again. */
export async function reapInterruptedPulls(): Promise<string[]> {
  const rows = await sys<{ tenant_id: string }>(
    `update pull_runs set finished_at = now(), ok = false, error = 'Interrupted by a server restart — carried on automatically from the parts already stored.' where finished_at is null returning tenant_id`).catch(() => []);
  return [...new Set(rows.map((r) => r.tenant_id))];
}

export const pullHistory = (tenantId: string, limit = 8) =>
  tx([tenantId], (q) => q.q<{ id: string; trigger: PullTrigger; days: number | null; started_at: string; finished_at: string | null; ok: boolean; rows: { ga4?: number; gsc?: number; pages?: number; paths?: number; events?: number }; messages: string[]; error: string | null }>(
    `select id, trigger, days, started_at, finished_at, ok, rows, messages, error from pull_runs where tenant_id = $1 order by started_at desc limit $2`, [tenantId, limit]));

export function startPull(tenantId: string, days?: number, trigger: PullTrigger = "manual"): PullJob {
  const cur = jobs.get(tenantId);
  if (cur?.state === "running") {
    // An account connected while a pull is running is not in that pull: run once more when it ends.
    if (trigger === "connect") again.set(tenantId, trigger);
    return cur;
  }
  const job: PullJob = { state: "running", trigger, startedAt: new Date().toISOString(), finishedAt: null, days: days ?? null, log: [], result: null, error: null };
  jobs.set(tenantId, job);
  void recordStart(tenantId, job);
  // The log names the brand, so it is plain whose accounts a long pull is reading.
  let tag = `${trigger} · ${tenantId.slice(0, 8)}`;
  const release = keepAwake(`data pull (${trigger})`);
  const named = sysOne<{ name: string }>(`select name from tenants where id = $1`, [tenantId]).then((t) => { if (t?.name) tag = `${trigger} · ${t.name}`; }).catch(() => {});
  const p = named
    .then(() => {
      console.log(`[pull ${tag}] started${days ? ` (last ${days} days)` : " (full 16 months)"}`);
      return pullAll(tenantId, { days, onLog: (line) => { job.log.push(line); if (job.log.length > 400) job.log.splice(0, job.log.length - 400); console.log(`[pull ${tag}] ${line}`); } });
    })
    .then((r) => { job.result = r; job.state = "done"; console.log(`[pull ${tag}] finished ok=${r.ok} rows=${JSON.stringify(r.rows)}`); })
    .catch((e) => { job.state = "error"; job.error = "The pull stopped unexpectedly."; console.error("[connect] pull failed:", (e as Error).message); })
    .then(async () => {
      release();
      job.finishedAt = new Date().toISOString();
      await record(tenantId, job);
      waits.delete(tenantId);
      const next = again.get(tenantId);
      again.delete(tenantId);
      if (next) startPull(tenantId, undefined, next);
    });
  waits.set(tenantId, p);
  return job;
}

/** Ready Search Console / GA4 connections of a real (non-demo) brand, and when each was last pulled. */
async function pullable(tenantId: string) {
  if (await isDemoTenant(tenantId)) return [];
  return (await listConnections(tenantId)).filter((c) => c.status === "ready" && catalogItem(c.key) && catalogItem(c.key)!.feeds !== "none");
}

/**
 * Start a pull when the stored data is older than `maxAgeHours` (or was never pulled). A brand with
 * history gets a top-up of the last `topUpDays`; a connection that has never been pulled gets the full
 * default period. Returns the job when one was started or is already running, else null.
 */
export async function pullIfStale(tenantId: string, maxAgeHours: number, trigger: PullTrigger, topUpDays = 14): Promise<PullJob | null> {
  const running = jobs.get(tenantId);
  if (running?.state === "running") return running;
  const conns = await pullable(tenantId);
  if (!conns.length) return null;
  const never = conns.some((c) => !c.config?.last_pull?.at);
  const oldest = Math.min(...conns.map((c) => (c.config?.last_pull?.at ? +new Date(c.config.last_pull.at) : 0)));
  if (!never && Date.now() - oldest < maxAgeHours * 3600e3) return null;
  return startPull(tenantId, never ? undefined : topUpDays, trigger);
}

/** Wait for the brand's running pull (if any), at most `maxMs`. Never throws. */
export async function waitForPull(tenantId: string, maxMs = 10 * 60e3): Promise<void> {
  const p = waits.get(tenantId);
  if (p) await Promise.race([p, new Promise<void>((r) => setTimeout(r, maxMs))]).catch(() => {});
}

/** The scheduler's daily pass: every brand whose data is more than a day old gets a pull, one brand at a time. */
export async function dailyPulls(): Promise<{ brands: number; started: number }> {
  const tenants = await sys<{ id: string }>(`select id from tenants where not is_demo`);
  let started = 0;
  for (const t of tenants) {
    try {
      const job = await pullIfStale(t.id, 24, "daily");
      if (job?.trigger === "daily") { started++; await waitForPull(t.id, 20 * 60e3); }
      // The brand's own social accounts (Windsor.ai only), once a day.
      const last = keep.socialAt.get(t.id) ?? 0;
      if (Date.now() - last > 23 * 3600e3) {
        keep.socialAt.set(t.id, Date.now());
        const { pullSocial } = await import("./social");
        const s = await pullSocial(t.id, last ? 7 : 400);
        for (const m of s.messages) console.log(`[connect] social: ${m}`);
      }
    } catch (e) {
      console.error("[connect] daily pull:", (e as Error).message);
    }
  }
  return { brands: tenants.length, started };
}

// ───────────── staying connected ─────────────

const gk = globalThis as unknown as { __cgmKeep?: { windsor: Map<string, "ok" | "rejected" | "unreachable">; lastRetry: Map<string, number>; socialAt: Map<string, number> } };
const keep = (gk.__cgmKeep ??= { windsor: new Map(), lastRetry: new Map(), socialAt: new Map() });
keep.socialAt ??= new Map();

/**
 * Periods a pull could not fetch are owed (see pull.ts). This pass, run by the scheduler every ten minutes, starts a
 * small pull for each brand that owes something — the owed periods ride along with it — and keeps doing so, further
 * apart each time (30 min, 1 h, 2 h … at most every 6 h), until nothing is owed. One brand at a time.
 */
export async function retryOwed(): Promise<{ brands: number; started: number }> {
  const tenants = await sys<{ id: string }>(`select id from tenants where not is_demo`);
  let brands = 0, started = 0;
  for (const t of tenants) {
    try {
      if (jobs.get(t.id)?.state === "running") continue;
      const owed = (await pullable(t.id)).flatMap((c) => c.config?.gaps ?? []);
      if (!owed.length) continue;
      brands++;
      const tries = Math.max(...owed.map((x) => x.tries || 1));
      const waitMs = Math.min(30 * 2 ** (tries - 1), 360) * 60e3;
      const last = Math.max(keep.lastRetry.get(t.id) ?? 0, +new Date(jobs.get(t.id)?.finishedAt ?? 0) || 0);
      if (Date.now() - last < waitMs) continue;
      keep.lastRetry.set(t.id, Date.now());
      console.log(`[pull daily] ${owed.length} owed period(s) for brand ${t.id.slice(0, 8)} — fetching them again`);
      startPull(t.id, 1, "daily");
      started++;
      await waitForPull(t.id, 30 * 60e3);
    } catch (e) {
      console.error("[connect] owed periods:", (e as Error).message);
    }
  }
  return { brands, started };
}

/**
 * Windsor.ai is a request-and-answer service — there is no line to hold open — so "connected" means: the key is
 * accepted and the service answers. This asks Windsor's cheapest question for every key in use and says so, once,
 * when that changes: a rejected key lands in the error inbox as a key problem, an unreachable Windsor is logged
 * (the lane in steady.ts is already holding the calls), and the moment it answers again owed periods are retried.
 */
export async function windsorHeartbeat(): Promise<{ keys: number; ok: number }> {
  const { serviceKey } = await import("../llm");
  const { testWindsorKey } = await import("./windsor");
  const { recordError } = await import("../fixer/store");
  const tenants = await sys<{ id: string }>(`select id from tenants where not is_demo`);
  const seen = new Set<string>();
  let ok = 0, back = false;
  for (const t of tenants) {
    const uses = (await pullable(t.id).catch(() => [])).some((c) => c.route === "windsor");
    const key = uses ? await serviceKey(t.id, "windsor").catch(() => null) : null;
    if (!key || seen.has(key)) continue;
    seen.add(key);
    const r = await testWindsorKey(key);
    const now = r.ok ? "ok" : /rejected/i.test(r.message) ? "rejected" : "unreachable";
    const was = keep.windsor.get(key);
    keep.windsor.set(key, now);
    if (now === "ok") ok++;
    if (now === was) continue;
    if (now === "ok" && was) { back = true; console.log("[connect] Windsor.ai answers again"); }
    if (now === "rejected") recordError({ source: "data", where: "Windsor.ai connection check", message: "Windsor.ai rejected the API key — no account data can be pulled until a current key is saved (invalid api key)", stack: null });
    if (now === "unreachable") console.log(`[connect] Windsor.ai is not answering (${r.message}) — pulls wait for it and failed periods are kept as owed`);
  }
  if (back) for (const t of tenants) keep.lastRetry.delete(t.id);
  return { keys: seen.size, ok };
}

/**
 * Every site is connected through Windsor.ai. Search Console properties carry the site's address in their id, so a
 * brand that has no Search Console connection yet is wired by itself to every Windsor property that covers its site
 * (a domain property for the site or a subdomain, or a URL-prefix property on its host), then checked like a
 * connection the user made. GA4 properties carry only a name, so they are never picked for the user — the Connect
 * step lists them to choose from. A brand the user has already connected (any route) is left as it is.
 */
export function windsorSuggestions(accounts: { id: string; name?: string }[], brandUrl: string): { id: string; name: string; match: "full" | "partial"; note: string }[] {
  const out: { id: string; name: string; match: "full" | "partial"; note: string }[] = [];
  for (const a of accounts) {
    const m = propertyMatch(a.id, brandUrl);
    if (m.match !== "none") out.push({ id: a.id, name: a.name && a.name !== a.id ? a.name : a.id, match: m.match, note: m.note });
  }
  return out.sort((x, y) => (x.match === y.match ? x.id.localeCompare(y.id) : x.match === "full" ? -1 : 1));
}

/**
 * GA4 properties the user has chosen for a site (by the site's host). GA4 properties carry no address, so a choice is
 * only ever applied from here, never guessed. Applied when the brand has no GA4 connection yet and Windsor lists the
 * property.
 *   komaki.in — decided 2026-12-05: 510373318 "Komaki Traffic". Komaki's three main properties (476881259,
 *   508385140, 510373318) all tag komaki.in (0.80–0.86 M sessions each, last 30 days) and two tag connect.komaki.in
 *   (0.21 M each): they measure the same visits, so summing them would count them two or three times. 510373318 alone
 *   covers both hosts; mixing properties per host would splice differently configured tags into one series.
 */
export const GA4_CHOICES: Record<string, { id: string; name: string }[]> = {
  "komaki.in": [{ id: "510373318", name: "Komaki Traffic" }],
};
/**
 * The brand's own social accounts at Windsor.ai, as the user named them (social account names are not addresses, so
 * they are never guessed). connection key → accounts, by the brand's host.
 *   komaki.in — 2026-12-05: Facebook Pages "Komaki Electric Scooter" and "Komaki Electric Vehicles"; no Instagram,
 *   YouTube or LinkedIn account is attached at Windsor yet.
 */
export const SOCIAL_CHOICES: Record<string, Record<string, { id: string; name: string }[]>> = {
  "komaki.in": { facebook_organic: [{ id: "100112918110587", name: "Komaki Electric Scooter" }, { id: "280313828488066", name: "Komaki Electric Vehicles" }] },
};

export async function autoMapWindsor(): Promise<{ brands: number; mapped: { tenant: string; accounts: string[] }[] }> {
  const { serviceKey } = await import("../llm");
  const { windsorAccounts } = await import("./windsor");
  const { getConnection, saveConnection, mergeConfig } = await import("./store");
  const { verifyConnection } = await import("./verify");
  const brands = await sys<{ id: string; brand_url: string }>(
    `select t.id, (select c.brand_url from campaigns c where c.tenant_id = t.id and c.brand_url <> '' order by c.created_at limit 1) brand_url
       from tenants t where not t.is_demo`);
  const lists = new Map<string, Awaited<ReturnType<typeof windsorAccounts>>>();
  const mapped: { tenant: string; accounts: string[] }[] = [];
  for (const b of brands) {
    if (!b.brand_url) continue;
    const key = await serviceKey(b.id, "windsor").catch(() => null);
    if (!key) continue;
    await mapChosenGa4(b.id, b.brand_url, key).catch((e) => console.error("[connect] chosen GA4 property:", (e as Error).message));
    await mapChosenSocial(b.id, b.brand_url, key).catch((e) => console.error("[connect] chosen social accounts:", (e as Error).message));
    const have = await getConnection(b.id, "gsc").catch(() => null);
    if (have && have.accounts?.length) continue;
    if (!lists.has(key)) lists.set(key, await windsorAccounts(key, "searchconsole"));
    const l = lists.get(key)!;
    if (!l.connected) continue;
    const pick = windsorSuggestions(l.accounts, b.brand_url);
    if (!pick.length) continue;
    await saveConnection(b.id, "gsc", "windsor", pick.map((p) => ({ id: p.id, name: p.name, connector: "searchconsole" })));
    await mergeConfig(b.id, "gsc", { auto_mapped: { at: new Date().toISOString(), from: "windsor", accounts: pick.map((p) => p.id) } });
    const checked = await verifyConnection(b.id, "gsc").catch((e) => { console.error("[connect] auto-mapped Search Console check:", (e as Error).message); return null; });
    const hist = checked?.check_result?.facts?.find((f) => f.label === "History available")?.value;
    console.log(`[connect] Search Console wired through Windsor.ai for ${b.brand_url}: ${pick.map((p) => p.id).join(", ")} — check ${checked?.status ?? "not run"}${hist ? `, history ${hist}` : ""}`);
    mapped.push({ tenant: b.id, accounts: pick.map((p) => p.id) });
  }
  return { brands: brands.length, mapped };
}

const hostOfUrl = (u: string) => { try { return new URL(/^https?:\/\//i.test(u) ? u : `https://${u}`).hostname.replace(/^www\./, "").toLowerCase(); } catch { return ""; } };

async function mapChosenSocial(tenantId: string, brandUrl: string, key: string) {
  const host = hostOfUrl(brandUrl);
  const choices = SOCIAL_CHOICES[host];
  if (!choices) return;
  const { getConnection, saveConnection, mergeConfig } = await import("./store");
  const { windsorAccounts } = await import("./windsor");
  const { verifyConnection } = await import("./verify");
  for (const [conn, want] of Object.entries(choices)) {
    const have = await getConnection(tenantId, conn).catch(() => null);
    if (have && have.accounts?.length) continue;
    const l = await windsorAccounts(key, conn);
    const listed = new Set(l.accounts.map((a) => a.id));
    const pick = want.filter((w) => listed.has(w.id));
    if (!pick.length) continue;
    await saveConnection(tenantId, conn, "windsor", pick.map((p) => ({ ...p, connector: conn })));
    await mergeConfig(tenantId, conn, { auto_mapped: { at: new Date().toISOString(), from: "windsor", accounts: pick.map((p) => p.id) } });
    const checked = await verifyConnection(tenantId, conn).catch(() => null);
    console.log(`[connect] ${conn} wired through Windsor.ai for ${host}: ${pick.map((p) => p.name).join(", ")} — check ${checked?.status ?? "not run"}`);
  }
}

async function mapChosenGa4(tenantId: string, brandUrl: string, key: string) {
  const host = hostOfUrl(brandUrl);
  const want = GA4_CHOICES[host];
  if (!want) return;
  const { getConnection, saveConnection, mergeConfig } = await import("./store");
  const have = await getConnection(tenantId, "ga4").catch(() => null);
  // The user's recorded choice for this brand wins over whatever was connected before (logged with the old ids).
  const haveIds = (have?.accounts ?? []).map((a) => a.id).sort().join(",");
  if (haveIds && haveIds === want.map((w) => w.id).sort().join(",")) return;
  const { windsorAccounts } = await import("./windsor");
  const l = await windsorAccounts(key, "googleanalytics4");
  const listed = new Set(l.accounts.map((a) => a.id));
  const pick = want.filter((w) => listed.has(w.id));
  if (!pick.length) return;
  await saveConnection(tenantId, "ga4", "windsor", pick.map((p) => ({ ...p, connector: "googleanalytics4" })));
  await mergeConfig(tenantId, "ga4", { auto_mapped: { at: new Date().toISOString(), from: "windsor", accounts: pick.map((p) => p.id) } });
  const { verifyConnection } = await import("./verify");
  const checked = await verifyConnection(tenantId, "ga4").catch(() => null);
  console.log(`[connect] GA4 wired through Windsor.ai for ${host}: ${pick.map((p) => p.id).join(", ")}${haveIds ? ` (was ${haveIds})` : ""} — check ${checked?.status ?? "not run"}`);
  // A different property replaces the old one: re-pull the full history so no stored GA4 day still comes from it.
  if (haveIds && checked?.status === "ready") startPull(tenantId, undefined, "connect");
}
