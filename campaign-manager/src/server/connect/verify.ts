import "server-only";
import { catalogItem, type CatalogItem } from "./catalog";
import { resolveAccess, type Access } from "./creds";
import { ConnectError, ga4Daily, ga4EventList, gscDaily } from "./google";
import { isoDate } from "./normalize";
import { rawGa4, rawGsc, rawMetaAds, rawSocial, rawWindsorAds, windsorFail, W_GA4_EVENTS_LIGHT, W_GENERIC_ADS } from "./sources";
import { getConnection, isDemoTenant, setStatus, type Account, type CheckResult, type Connection } from "./store";
import { scopeRows, windsorGet } from "./windsor";

/**
 * The access check. A connection is only "ready" when a scoped pull of a small recent window
 * actually returned the brand's rows:
 *
 *   pending ──verify──▶ checking ──rows > 0──────────────────▶ ready
 *                           │──reached, but no rows (even over 90 days)──▶ error  (access: true)
 *                           └──credential / permission / upstream failure──▶ error  (access: false)
 *
 * Changing the route or the selected accounts puts it back to pending (store.saveConnection).
 * The check never stores source rows in the warehouse tables — only a small sample of the
 * brand's own rows inside `check_result`.
 */

const day = (offset: number, base = new Date()) => new Date(Date.UTC(base.getUTCFullYear(), base.getUTCMonth(), base.getUTCDate()) - offset * 864e5).toISOString().slice(0, 10);
export const windowOf = (days: number, lag = 1) => ({ from: day(lag + days - 1), to: day(lag) });

/** Recent window per kind of source. Search Console data lags ~3 days (measured), so it looks further back. */
const WINDOW: Record<string, { days: number; lag: number }> = { ads: { days: 7, lag: 1 }, ga4: { days: 3, lag: 1 }, gsc: { days: 7, lag: 3 }, social: { days: 7, lag: 1 }, none: { days: 7, lag: 1 } };

type Raw = Record<string, unknown>;
const num = (v: unknown) => (typeof v === "number" ? v : Number(v) || 0);
const total = (rows: Raw[], f: string) => rows.reduce((t, r) => t + num(r[f]), 0);
const round = (x: number, d = 2) => Math.round(x * 10 ** d) / 10 ** d;
const plural = (n: number, w: string) => `${n.toLocaleString("en-IN")} ${w}${n === 1 ? "" : "s"}`;

type Probe = { rows: Raw[]; sample: unknown; summary: string };

function byDate(rows: Raw[], fields: string[]) {
  const m = new Map<string, Record<string, number>>();
  for (const r of rows) {
    const d = isoDate(r.date);
    if (!d) continue;
    const a = m.get(d) ?? Object.fromEntries(fields.map((f) => [f, 0]));
    for (const f of fields) a[f] += num(r[f]);
    m.set(d, a);
  }
  return [...m].sort((a, b) => (a[0] < b[0] ? -1 : 1)).map(([date, v]) => ({ date, ...Object.fromEntries(Object.entries(v).map(([k, x]) => [k, round(x)])) }));
}

async function probe(item: CatalogItem, access: Access, accounts: Account[], from: string, to: string): Promise<Probe> {
  const sel = accounts.map((a) => a.id);
  if (item.feeds === "ads") {
    const r = item.key === "meta_ads" ? await rawMetaAds(access, accounts, from, to, true) : await rawWindsorAds(access, item.windsor[0], item.label, W_GENERIC_ADS.filter((f) => f !== "conversions"), accounts, from, to, 120_000);
    const rows = scopeRows(r.rows, sel).rows;
    const camp = new Map<string, { campaign: string; spend: number; impressions: number; clicks: number }>();
    for (const x of rows) {
      const k = String(x.campaign ?? "");
      const a = camp.get(k) ?? { campaign: k, spend: 0, impressions: 0, clicks: 0 };
      a.spend += num(x.spend);
      a.impressions += num(x.impressions);
      a.clicks += num(x.clicks);
      camp.set(k, a);
    }
    const top = [...camp.values()].sort((a, b) => b.spend - a.spend).slice(0, 5).map((c) => ({ ...c, spend: round(c.spend) }));
    const spend = round(total(rows, "spend"));
    return { rows, sample: { totals: { spend, impressions: total(rows, "impressions"), clicks: total(rows, "clicks"), campaigns: camp.size }, campaigns: top }, summary: `${plural(camp.size, "campaign")}, spend ${spend.toLocaleString("en-IN")} (account currency)` };
  }
  if (item.feeds === "ga4") {
    let rows: Raw[];
    let events: Raw[] = [];
    if (access.route === "windsor") {
      rows = scopeRows((await rawGa4(access, accounts, from, to, { light: true })).rows, sel).rows;
      // Event names over the same window — lets the brand say which events are leads. Not fatal if it fails.
      const e = await windsorGet(access.key, "googleanalytics4", W_GA4_EVENTS_LIGHT, { from, to, accounts: sel, timeoutMs: 120_000 });
      if (e.ok) events = scopeRows(e.rows, sel).rows;
    } else {
      rows = [];
      for (const a of accounts) {
        rows.push(...(await ga4Daily(access.token, a.id, from, to, access.serviceEmail)));
        events.push(...(await ga4EventList(access.token, a.id, from, to, access.serviceEmail).catch(() => [])));
      }
    }
    const ev = new Map<string, { name: string; count: number; key_events: number }>();
    for (const x of events) {
      const name = String(x.event_name ?? "");
      if (!name) continue;
      const a = ev.get(name) ?? { name, count: 0, key_events: 0 };
      a.count += num(x.event_count);
      a.key_events += num(x.conversions);
      ev.set(name, a);
    }
    const sessions = total(rows, "sessions");
    return {
      rows,
      sample: { totals: { sessions, key_events: total(rows, "conversions") }, daily: byDate(rows, ["sessions", "conversions"]), events: [...ev.values()].sort((a, b) => b.count - a.count).slice(0, 40) },
      summary: `${sessions.toLocaleString("en-IN")} sessions, ${total(rows, "conversions").toLocaleString("en-IN")} key events`,
    };
  }
  if (item.feeds === "gsc") {
    let rows: Raw[] = [];
    if (access.route === "windsor") rows = scopeRows((await rawGsc(access, accounts, from, to, true)).rows, sel).rows;
    else for (const a of accounts) rows.push(...(await gscDaily(access.token, a.id, from, to, access.serviceEmail)));
    const clicks = total(rows, "clicks");
    return { rows, sample: { totals: { clicks, impressions: total(rows, "impressions") }, daily: byDate(rows, ["clicks", "impressions"]) }, summary: `${clicks.toLocaleString("en-IN")} clicks, ${total(rows, "impressions").toLocaleString("en-IN")} impressions` };
  }
  if (item.feeds === "social") {
    const fb = scopeRows((await rawSocial(access, "facebook_organic", accounts, from, to)).rows, sel).rows;
    const ig = scopeRows((await rawSocial(access, "instagram", accounts, from, to)).rows, sel).rows;
    const parts = [fb.length ? `Facebook Page: reach ${total(fb, "page_impressions_unique").toLocaleString("en-IN")}` : "", ig.length ? `Instagram: reach ${total(ig, "reach").toLocaleString("en-IN")}` : ""].filter(Boolean);
    return {
      rows: [...fb, ...ig],
      sample: { facebook: byDate(fb, ["page_impressions_unique", "page_post_engagements"]), instagram: byDate(ig, ["reach", "total_interactions"]) },
      summary: parts.join(" · ") || "no organic rows",
    };
  }
  // Sources the builder does not read yet: prove the workspace can reach the selected account.
  if (access.route !== "windsor") throw new ConnectError(`${item.label} is only available through Windsor.ai`);
  const r = await windsorGet(access.key, item.windsor[0], ["account_id", "account_name", "date"], { from, to, accounts: sel, timeoutMs: 120_000 });
  if (!r.ok) windsorFail(r, item.windsor[0], item.label);
  // Row account ids on some connectors differ from the selectable id (YouTube: channel id vs login id — measured),
  // so rows are counted as returned; the request itself was scoped to the selected account server-side.
  return { rows: r.rows, sample: null, summary: "account reachable" };
}

/** Run the check and return the result without touching the database (used by tests and by verifyConnection). */
export async function runCheck(tenantId: string, conn: Pick<Connection, "key" | "route" | "accounts">): Promise<CheckResult> {
  const item = catalogItem(conn.key);
  const at = new Date().toISOString();
  const w = WINDOW[item?.feeds ?? "none"];
  const { from, to } = windowOf(w.days, w.lag);
  const fail = (message: string, next?: string, extra: Partial<CheckResult> = {}): CheckResult => ({ at, ok: false, rows: 0, from, to, message, next, access: false, ...extra });
  if (!item) return fail(`Unknown connection "${conn.key}"`);
  if (!conn.accounts.length) return fail(`No ${item.accountNoun} is selected`, `Pick the brand's ${item.accountNoun} and save.`);
  try {
    const access = await resolveAccess(tenantId, item, conn.route);
    let p = await probe(item, access, conn.accounts, from, to);
    let range = { from, to };
    if (!p.rows.length && item.feeds !== "none") {
      // Nothing recent. Look back 90 days before calling it empty — a paused account is still a valid source of history.
      const wide = windowOf(90, w.lag);
      const q = await probe(item, access, conn.accounts, wide.from, wide.to);
      if (!q.rows.length)
        return { at, ok: false, access: true, rows: 0, from: wide.from, to: wide.to, message: `Access works, but ${item.label} returned no data for the last 90 days.`, next: `Check that the right ${item.accountNoun} is selected — there is nothing here to analyse.` };
      p = q;
      range = wide;
    }
    const who = conn.accounts.length === 1 ? conn.accounts[0].name : plural(conn.accounts.length, item.accountNoun);
    const widened = range.from !== from ? " (nothing in the last few days, so the check looked back 90 days)" : "";
    const unused = item.feeds === "none" ? " This source is listed for completeness; the builder does not read it yet." : "";
    return { at, ok: true, access: true, rows: p.rows.length, from: range.from, to: range.to, message: `${who}: ${plural(p.rows.length, "row")} retrieved — ${p.summary}${widened}.${unused}`, sample: p.sample };
  } catch (e) {
    if (e instanceof ConnectError) return fail(e.message, e.hint, { connectUrl: (e as ConnectError & { connectUrl?: string }).connectUrl ?? null });
    console.error("[connect] check failed:", (e as Error).message);
    return fail("The check failed unexpectedly", "Try again. If it keeps happening, look at the server log.");
  }
}

const g = globalThis as unknown as { __pcmVerifying?: Map<string, Promise<Connection>> };
const inflight = (g.__pcmVerifying ??= new Map<string, Promise<Connection>>());

/** pending|ready|error → checking → ready|error. Concurrent calls for the same connection share one check. */
export async function verifyConnection(tenantId: string, key: string): Promise<Connection> {
  const id = `${tenantId}:${key}`;
  const running = inflight.get(id);
  if (running) return running;
  const job = (async () => {
    const conn = await getConnection(tenantId, key);
    if (!conn) throw new ConnectError("That connection hasn't been saved yet");
    if (await isDemoTenant(tenantId)) {
      await setStatus(tenantId, key, "error", { at: new Date().toISOString(), ok: false, rows: 0, from: "", to: "", message: "This is the demo brand — it runs on bundled demo data and does not pull from real accounts.", access: false });
      return (await getConnection(tenantId, key))!;
    }
    await setStatus(tenantId, key, "checking");
    const check = await runCheck(tenantId, conn);
    await setStatus(tenantId, key, check.ok ? "ready" : "error", check);
    return (await getConnection(tenantId, key))!;
  })().finally(() => inflight.delete(id));
  inflight.set(id, job);
  return job;
}
