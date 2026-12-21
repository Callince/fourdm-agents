import "server-only";
import { latestCampaign } from "../campaigns";
import { estimateBuildCost, providerDetail } from "../providers";
import { catalogItem, isProviderKey, type CatalogItem, type ProviderKey } from "./catalog";
import { probeAds } from "./ads";
import { CONNECTOR_LABEL } from "./catalog";
import { googleTokens, resolveAccess, type Access } from "./creds";
import { listBigQueryLinks } from "./bigquery";
import { BIGQUERY_SCOPE, ConnectError, GOOGLE_READ_SCOPES, parseServiceAccountKey, serviceAccountToken } from "./google";
import { isoDate } from "./normalize";
import { rawGa4, rawGsc } from "./sources";
import { getConnection, isDemoTenant, setStatus, upsertSystemConnection, type Account, type CheckResult, type Connection, type Fact } from "./store";
import { normAccount, scopeRows } from "./windsor";

/**
 * The access check. Logging in is not enough: a connection is "ready" only when a scoped pull of a
 * small recent window returned the brand's own rows AND the account is the right one for the brief.
 *
 *   pending ──verify──▶ checking ──rows > 0, right property──────────────▶ ready            (connected and ready)
 *                           │──works, with a stated restriction───────────▶ ready + limits   (connected with limits)
 *                           │──reached, but empty / the wrong property────▶ error            (failed: reason + fix)
 *                           └──credential / permission / upstream failure─▶ error            (failed: reason + fix)
 *
 * Beyond the login it establishes, per source:
 *   Search Console  the property matches the brand URL (a domain property is preferred over a
 *                   URL-prefix one); months of history; a test pull returns rows; the window's totals
 *                   are stated with their dates so they can be compared with Search Console itself.
 *   GA4             the property receives sessions for the brand's domain; months of history; a test
 *                   pull returns rows; whether any key event is recorded.
 *   Ad accounts     a scoped test pull returns the account's own spend rows; how much was spent in the window.
 *   Organic social  each selected page or profile returns its own daily rows.
 *   Tool keys       the key is accepted; for paid tools what is left, and whether that covers the estimated run.
 * The check never stores source rows in the warehouse tables — only a small sample in `check_result`.
 */

const DAY = 864e5;
const day = (offset: number, base = new Date()) => new Date(Date.UTC(base.getUTCFullYear(), base.getUTCMonth(), base.getUTCDate()) - offset * DAY).toISOString().slice(0, 10);
export const windowOf = (days: number, lag = 1) => ({ from: day(lag + days - 1), to: day(lag) });
/** Search Console keeps 16 months. */
export const HISTORY_DAYS = 486;

/** Recent window per kind of source. Search Console data lags ~3 days, so it looks further back. */
const WINDOW: Record<string, { days: number; lag: number }> = { ga4: { days: 3, lag: 1 }, gsc: { days: 7, lag: 3 }, ads: { days: 7, lag: 1 }, social: { days: 14, lag: 1 }, none: { days: 7, lag: 1 } };

type Raw = Record<string, unknown>;
const num = (v: unknown) => (typeof v === "number" ? v : Number(v) || 0);
const total = (rows: Raw[], f: string) => rows.reduce((t, r) => t + num(r[f]), 0);
const round = (x: number, d = 2) => Math.round(x * 10 ** d) / 10 ** d;
const fmt = (n: number) => n.toLocaleString("en-IN");
const plural = (n: number, w: string) => `${fmt(n)} ${n === 1 ? w : w.endsWith("y") ? `${w.slice(0, -1)}ies` : `${w}s`}`;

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

// ───────────── pure checks (exported for the tests) ─────────────

const hostOf = (v: string) => {
  try {
    return new URL(/^https?:\/\//i.test(v) ? v : `https://${v}`).hostname.replace(/^www\./, "").toLowerCase();
  } catch {
    return "";
  }
};

export type PropertyMatch = { kind: "domain" | "url_prefix"; match: "full" | "partial" | "none"; note: string };
/**
 * Does a Search Console property cover the brand's site?
 *   sc-domain:example.com  — a domain property: every protocol and subdomain. Preferred.
 *   https://www.example.com/ — a URL-prefix property: only that protocol + host (+ path).
 */
export function propertyMatch(site: string, brandUrl: string): PropertyMatch {
  const brand = hostOf(brandUrl);
  const raw = String(site).trim();
  const isDomain = /^sc-domain:/i.test(raw) || !/^https?:\/\//i.test(raw);
  const host = isDomain ? raw.replace(/^sc-domain:/i, "").replace(/^www\./, "").replace(/\/.*$/, "").toLowerCase() : hostOf(raw);
  if (!brand || !host) return { kind: isDomain ? "domain" : "url_prefix", match: "none", note: "The property or the brand URL could not be read as a web address." };
  if (isDomain) {
    if (brand === host || brand.endsWith(`.${host}`)) return { kind: "domain", match: "full", note: `Domain property for ${host} — covers every protocol and subdomain of the brand's site.` };
    if (host.endsWith(`.${brand}`)) return { kind: "domain", match: "partial", note: `Domain property for ${host}, which is one subdomain of ${brand} — the rest of the site is not in it.` };
    return { kind: "domain", match: "none", note: `This property is for ${host}; the brief's site is ${brand}.` };
  }
  let path = "/";
  try {
    path = new URL(raw).pathname || "/";
  } catch {}
  const proto = raw.slice(0, raw.indexOf(":"));
  if (host === brand) {
    return {
      kind: "url_prefix", match: "partial",
      note: `URL-prefix property (${raw}) — it only counts ${proto}:// pages ${path !== "/" ? `under ${path} ` : ""}on this exact host; other subdomains${proto === "https" ? "" : " and https pages"} are left out. A domain property (sc-domain:${brand}) is preferred.`,
    };
  }
  if (host.endsWith(`.${brand}`) || brand.endsWith(`.${host}`)) return { kind: "url_prefix", match: "partial", note: `URL-prefix property for ${host}; the brief's site is ${brand} — only part of the site is covered.` };
  return { kind: "url_prefix", match: "none", note: `This property is for ${host}; the brief's site is ${brand}.` };
}

/** Share of sessions recorded on the brand's own domain (including its subdomains). null when there are no sessions. */
export function hostShare(rows: { hostname: string; sessions: number }[], brandUrl: string): { share: number | null; onBrand: number; total: number; top: { hostname: string; sessions: number }[] } {
  const brand = hostOf(brandUrl);
  const clean = rows.map((r) => ({ hostname: String(r.hostname ?? "").replace(/^www\./, "").toLowerCase(), sessions: num(r.sessions) })).filter((r) => r.sessions > 0);
  const all = clean.reduce((t, r) => t + r.sessions, 0);
  const on = clean.filter((r) => brand && (r.hostname === brand || r.hostname.endsWith(`.${brand}`))).reduce((t, r) => t + r.sessions, 0);
  const by = new Map<string, number>();
  for (const r of clean) by.set(r.hostname, (by.get(r.hostname) ?? 0) + r.sessions);
  return { share: all > 0 ? round(on / all, 4) : null, onBrand: on, total: all, top: [...by].sort((a, b) => b[1] - a[1]).slice(0, 5).map(([hostname, sessions]) => ({ hostname, sessions })) };
}

/** Months between the first day that has data and the last, from daily totals. null when nothing has data. */
export function historyMonths(rows: Raw[], metric: string): { months: number | null; first: string | null; last: string | null } {
  const days = rows.filter((r) => num(r[metric]) > 0).map((r) => isoDate(r.date)).filter((d): d is string => !!d).sort();
  if (!days.length) return { months: null, first: null, last: null };
  const first = days[0], last = days[days.length - 1];
  return { months: round((new Date(last).getTime() - new Date(first).getTime() + DAY) / DAY / 30.44, 1), first, last };
}

// ───────────── the checks ─────────────

type Outcome = Omit<CheckResult, "at">;
const failed = (from: string, to: string, message: string, next?: string, extra: Partial<CheckResult> = {}): Outcome => ({ ok: false, rows: 0, from, to, message, next, access: false, ...extra });

async function gscLight(access: Access, accounts: Account[], from: string, to: string) {
  return scopeRows((await rawGsc(access, accounts, from, to, "light")).rows, accounts.map((a) => a.id)).rows;
}

async function checkGsc(access: Access, accounts: Account[], brandUrl: string | null): Promise<Outcome> {
  const w = WINDOW.gsc;
  let { from, to } = windowOf(w.days, w.lag);
  const facts: Fact[] = [];
  const limits: string[] = [];

  // 1. The property is the brand's.
  const matches = accounts.map((a) => ({ a, m: brandUrl ? propertyMatch(a.id, brandUrl) : null }));
  if (!brandUrl) {
    facts.push({ label: "Property matches the brand URL", value: "Not checked", ok: null, note: "The brief has no brand URL to compare with." });
    limits.push("The property could not be compared with the brand URL because the brief has none.");
  } else {
    const wrong = matches.filter((x) => x.m!.match === "none");
    if (wrong.length === accounts.length)
      return failed(from, to, `The selected Search Console ${accounts.length === 1 ? "property is" : "properties are"} not for this brand's site. ${wrong[0].m!.note}`, `Pick the property for ${hostOf(brandUrl)} — or correct the brand URL in the brief if that is what is wrong.`, { access: true, facts: [{ label: "Property matches the brand URL", value: "No", ok: false, note: wrong[0].m!.note }] });
    const best = matches.find((x) => x.m!.match === "full") ?? matches.find((x) => x.m!.match === "partial")!;
    facts.push({ label: "Property matches the brand URL", value: best.m!.match === "full" ? "Yes — domain property" : best.m!.kind === "domain" ? "Partly" : "Yes — URL-prefix property", ok: best.m!.match === "full" ? true : null, note: best.m!.note });
    if (best.m!.match !== "full") limits.push(best.m!.note);
    if (wrong.length) limits.push(`${wrong.length} of the selected properties ${wrong.length === 1 ? "is" : "are"} for another site (${wrong.map((x) => x.a.name).join(", ")}) — remove ${wrong.length === 1 ? "it" : "them"} so no other site's data is mixed in.`);
  }

  // 2. A test pull returns rows.
  let rows = await gscLight(access, accounts, from, to);
  if (!rows.length) {
    const wide = windowOf(90, w.lag);
    rows = await gscLight(access, accounts, wide.from, wide.to);
    if (!rows.length) return { ok: false, access: true, rows: 0, from: wide.from, to: wide.to, facts, message: "Access works, but Search Console returned no data for the last 90 days.", next: "Check that the right property is selected — a property that was verified only recently has nothing to analyse yet." };
    ({ from, to } = wide);
    limits.push("Nothing was recorded in the last few days, so the check looked back 90 days.");
  }
  const clicks = total(rows, "clicks"), impressions = total(rows, "impressions");
  facts.push({ label: "Test pull", value: `${fmt(clicks)} clicks · ${fmt(impressions)} impressions`, ok: true, note: `Web search, ${from} to ${to}. Open Search Console → Performance for the same dates: the totals should be the same.` });

  // 3. How much history there is (Search Console keeps 16 months).
  let months: number | null = null;
  try {
    const hist = windowOf(HISTORY_DAYS, w.lag);
    const h = historyMonths(await gscLight(access, accounts, hist.from, hist.to), "impressions");
    months = h.months;
    if (h.months != null) {
      facts.push({ label: "History available", value: `${h.months >= 15.5 ? "16" : h.months} months`, ok: h.months >= 3, note: h.months >= 15.5 ? "The full 16 months Search Console keeps. Every pull is stored, so history beyond 16 months builds up from now on." : `Data starts on ${h.first} — the property was created or verified then. Every pull is stored, so the history grows from here.` });
      if (h.months < 3) limits.push(`Only ${h.months} months of Search Console history exist — trends, seasonality and year-on-year comparisons will be thin.`);
    }
  } catch (e) {
    facts.push({ label: "History available", value: "Not measured", ok: null, note: e instanceof ConnectError ? e.message : "The 16-month probe failed; the pull will show how far back the data goes." });
  }
  facts.push({ label: "Data delay", value: "2–3 days", ok: null, note: "Search Console publishes late, so the newest days are always empty. Some rare queries are withheld for privacy; their share is measured on every pull." });
  const who = accounts.length === 1 ? accounts[0].name : plural(accounts.length, "property");
  return { ok: true, access: true, rows: rows.length, from, to, limits, facts, historyMonths: months, sample: { totals: { clicks, impressions }, daily: byDate(rows, ["clicks", "impressions"]) }, message: `${who}: ${fmt(clicks)} clicks and ${fmt(impressions)} impressions retrieved for ${from} to ${to}.` };
}

async function checkGa4(access: Access, accounts: Account[], brandUrl: string | null): Promise<Outcome> {
  const w = WINDOW.ga4;
  let { from, to } = windowOf(w.days, w.lag);
  const sel = accounts.map((a) => a.id);
  const facts: Fact[] = [];
  const limits: string[] = [];
  const daily = async (f: string, t: string) => scopeRows((await rawGa4(access, accounts, f, t, "daily")).rows, sel).rows;

  // 1. A test pull returns rows.
  let rows = await daily(from, to);
  if (!rows.length || total(rows, "sessions") === 0) {
    const wide = windowOf(90, w.lag);
    rows = await daily(wide.from, wide.to);
    if (!rows.length || total(rows, "sessions") === 0) return { ok: false, access: true, rows: 0, from: wide.from, to: wide.to, message: "Access works, but this GA4 property recorded no sessions in the last 90 days.", next: "Check that the right property is selected and that the GA4 tag is live on the site." };
    ({ from, to } = wide);
    limits.push("No sessions in the last few days, so the check looked back 90 days.");
  }
  const sessions = total(rows, "sessions"), keyEvents = total(rows, "conversions");
  facts.push({ label: "Test pull", value: `${fmt(sessions)} sessions · ${fmt(keyEvents)} key events`, ok: true, note: `All channels, ${from} to ${to}. Open GA4 → Reports → Acquisition for the same dates to compare (GA4 may round or threshold small numbers).` });

  // 2. The property receives data for the brand's domain.
  const host = windowOf(28, w.lag);
  try {
    const h = await rawGa4(access, accounts, host.from, host.to, "hosts");
    const hostRows = scopeRows(h.rows, sel).rows.map((r) => ({ hostname: String(r.hostname ?? ""), sessions: num(r.sessions) }));
    const known = hostRows.some((r) => r.hostname);
    if (!brandUrl) {
      facts.push({ label: "Receives data for the brand's domain", value: "Not checked", ok: null, note: "The brief has no brand URL to compare with." });
      limits.push("The property could not be compared with the brand URL because the brief has none.");
    } else if (!known) {
      facts.push({ label: "Receives data for the brand's domain", value: "Not checked", ok: null, note: "The source did not return the hostname, so this could not be verified." });
      limits.push("Whether this GA4 property belongs to the brand's domain could not be verified (no hostname in the data).");
    } else {
      const s = hostShare(hostRows, brandUrl);
      const brand = hostOf(brandUrl);
      const seen = s.top.map((t) => `${t.hostname} (${fmt(t.sessions)})`).join(", ");
      if (s.share === 0 || s.share == null)
        return failed(from, to, `This GA4 property recorded no sessions on ${brand} in the last 28 days — it is collecting data for ${seen || "another site"}.`, `Pick the GA4 property whose tag is on ${brand}, or correct the brand URL in the brief.`, { access: true, facts: [...facts, { label: "Receives data for the brand's domain", value: "No", ok: false, note: `Hostnames seen: ${seen || "none"}.` }] });
      facts.push({ label: "Receives data for the brand's domain", value: `Yes — ${Math.round(s.share * 100)}% of sessions`, ok: s.share >= 0.5 ? true : null, note: `${fmt(s.onBrand)} of ${fmt(s.total)} sessions in the last 28 days were on ${brand}. Hostnames seen: ${seen}.` });
      if (s.share < 0.5) limits.push(`Only ${Math.round(s.share * 100)}% of this property's sessions are on ${brand}; the rest are on ${s.top.filter((t) => t.hostname !== brand && !t.hostname.endsWith(`.${brand}`)).map((t) => t.hostname).slice(0, 3).join(", ")} and will be counted too unless a different property is picked.`);
    }
  } catch (e) {
    facts.push({ label: "Receives data for the brand's domain", value: "Not checked", ok: null, note: e instanceof ConnectError ? e.message : "The hostname check failed." });
    limits.push("Whether this GA4 property belongs to the brand's domain could not be verified.");
  }

  // 3. History.
  let months: number | null = null;
  try {
    const hist = windowOf(HISTORY_DAYS, w.lag);
    const h = historyMonths(await daily(hist.from, hist.to), "sessions");
    months = h.months;
    if (h.months != null) {
      facts.push({ label: "History available", value: `${h.months >= 15.5 ? "16+" : h.months} months`, ok: h.months >= 3, note: h.months >= 15.5 ? "At least the 16 months this build reads. (GA4's retention setting limits explorations, not these standard reports.)" : `Data starts on ${h.first} — the property began collecting then.` });
      if (h.months < 3) limits.push(`Only ${h.months} months of GA4 history exist — trends and year-on-year comparisons will be thin.`);
    }
  } catch (e) {
    facts.push({ label: "History available", value: "Not measured", ok: null, note: e instanceof ConnectError ? e.message : "The history probe failed." });
  }

  // 4. Key events.
  if (keyEvents === 0) {
    facts.push({ label: "Key events", value: "None recorded", ok: null, note: `No key event fired between ${from} and ${to}.` });
    limits.push("No key event is recorded in this property, so organic conversions and conversion rates will be empty — mark the enquiry / purchase event as a key event in GA4 → Admin → Events.");
  } else facts.push({ label: "Key events", value: `${fmt(keyEvents)} in the window`, ok: true });
  facts.push({ label: "Audience flow", value: "BigQuery export when reachable", ok: null, note: "The reporting API gives aggregates only. The property's BigQuery export is looked for automatically; without it the flow is reconstructed and labelled." });

  const who = accounts.length === 1 ? accounts[0].name : plural(accounts.length, "property");
  return { ok: true, access: true, rows: rows.length, from, to, limits, facts, historyMonths: months, sample: { totals: { sessions, key_events: keyEvents }, daily: byDate(rows, ["sessions", "conversions"]) }, message: `${who}: ${fmt(sessions)} sessions and ${fmt(keyEvents)} key events retrieved for ${from} to ${to}.` };
}

/** Ad accounts: a scoped pull of the last days returns the account's own campaign rows. Nothing is stored. */
async function checkAds(item: CatalogItem, access: Access, accounts: Account[]): Promise<Outcome> {
  const w = WINDOW.ads;
  let { from, to } = windowOf(w.days, w.lag);
  const sel = accounts.map((a) => a.id);
  const facts: Fact[] = [];
  const limits: string[] = [];
  const pull = async (f: string, t: string) => {
    const got = await probeAds(item, access, accounts, f, t);
    return { rows: scopeRows(got.flatMap((g) => g.rows), sel).rows, notes: got.flatMap((g) => g.notes) };
  };
  let r = await pull(from, to);
  if (!r.rows.length || total(r.rows, "impressions") === 0) {
    const wide = windowOf(400, w.lag);
    r = await pull(wide.from, wide.to);
    if (!r.rows.length) return { ok: false, access: true, rows: 0, from: wide.from, to: wide.to, message: `Access works, but the selected ${item.accountNoun} returned no campaign data for the last 13 months.`, next: `Check that the right ${item.accountNoun} is selected — the one the audited campaigns ran in.` };
    ({ from, to } = wide);
    limits.push("Nothing ran in the last week, so the check looked back 13 months. The brief reads its own window whatever today's delivery is.");
  }
  const spend = total(r.rows, "spend"), clicks = total(r.rows, "clicks"), impressions = total(r.rows, "impressions");
  const campaigns = new Set(r.rows.map((x) => String(x.campaign ?? "")).filter(Boolean)).size;
  facts.push({ label: "Test pull", value: `${plural(campaigns, "campaign")} · ${fmt(Math.round(spend))} spent · ${fmt(clicks)} clicks`, ok: true, note: `${from} to ${to}, in the account's own currency. Open the ad account for the same dates: the totals should be the same.` });
  facts.push({ label: "Reconciliation", value: "Checked on every data refresh", ok: null, note: "The account's monthly totals are pulled separately from the detail rows; the brief stops if the two differ by more than 1%." });
  for (const n of new Set(r.notes)) limits.push(n);
  const who = accounts.length === 1 ? accounts[0].name : plural(accounts.length, item.accountNoun);
  return { ok: true, access: true, rows: r.rows.length, from, to, limits, facts, sample: { totals: { spend: round(spend), clicks, impressions }, daily: byDate(r.rows, ["spend", "clicks", "impressions"]) }, message: `${who}: ${plural(campaigns, "campaign")}, ${fmt(Math.round(spend))} spent and ${fmt(clicks)} clicks retrieved for ${from} to ${to}.` };
}

/** Organic social: every selected page or profile answers with its own daily rows. */
async function checkSocial(item: CatalogItem, access: Access, accounts: Account[]): Promise<Outcome> {
  const { from, to } = windowOf(WINDOW.social.days, WINDOW.social.lag);
  const got = await probeAds(item, access, accounts, from, to);
  const facts: Fact[] = [];
  const limits: string[] = [];
  let rows = 0;
  for (const g of got) {
    rows += g.rows.length;
    facts.push({ label: CONNECTOR_LABEL[g.connector] ?? g.connector, value: g.rows.length ? `${fmt(g.rows.length)} daily rows` : "No rows", ok: g.rows.length > 0 ? true : null });
    if (!g.rows.length) limits.push(`${CONNECTOR_LABEL[g.connector] ?? g.connector}: reachable, but nothing was returned for ${from} to ${to}.`);
    for (const n of new Set(g.notes)) limits.push(n);
  }
  if (!rows) return { ok: false, access: true, rows: 0, from, to, facts, message: "Access works, but none of the selected pages or profiles returned data for the last two weeks.", next: "Check that the brand's own page or profile is selected, and that the login used in Windsor.ai has insights access to it." };
  return { ok: true, access: true, rows, from, to, limits, facts, message: `${plural(accounts.length, "page or profile")}: ${fmt(rows)} daily rows retrieved for ${from} to ${to}.` };
}

/** Run the check and return the result without touching the database (used by tests and by verifyConnection). */
export async function runCheck(tenantId: string, conn: Pick<Connection, "key" | "route" | "accounts">): Promise<CheckResult> {
  const item = catalogItem(conn.key);
  const at = new Date().toISOString();
  const w = WINDOW[item?.feeds ?? "none"];
  const { from, to } = windowOf(w.days, w.lag);
  if (!item) return { at, ...failed(from, to, `Unknown connection "${conn.key}"`) };
  if (!conn.accounts.length) return { at, ...failed(from, to, `No ${item.accountNoun} is selected`, `Pick the brand's ${item.accountNoun} and save.`) };
  try {
    const access = await resolveAccess(tenantId, item, conn.route);
    const campaign = await latestCampaign(tenantId).catch(() => null);
    const brandUrl = campaign?.brand_url?.trim() ? campaign.brand_url : null;
    const out = item.feeds === "gsc" ? await checkGsc(access, conn.accounts, brandUrl) : item.feeds === "ga4" ? await checkGa4(access, conn.accounts, brandUrl)
      : item.feeds === "ads" ? await checkAds(item, access, conn.accounts) : item.feeds === "social" ? await checkSocial(item, access, conn.accounts)
      : failed(from, to, `${item.label} is not checked from here`);
    return { at, ...out };
  } catch (e) {
    if (e instanceof ConnectError) return { at, ...failed(from, to, e.message, e.hint, { connectUrl: (e as ConnectError & { connectUrl?: string }).connectUrl ?? null }) };
    console.error("[connect] check failed:", (e as Error).message);
    return { at, ...failed(from, to, "The check failed unexpectedly", "Try again. If it keeps happening, look at the server log.") };
  }
}

// ───────────── paid tools ─────────────

const TOOL: Record<ProviderKey, string> = { dataforseo: "DataForSEO", apify: "Apify", instagram: "Instagram API", youtube: "YouTube Data API" };
const PAID = (k: ProviderKey) => k === "dataforseo" || k === "apify";
const REASON_TEXT: Record<string, string> = {
  off: "Provider calls are switched off on this server (BMM_PROVIDERS=off), so the key was not checked.",
  demo: "This is the demo brand — it runs on bundled demo data and no live source is called for it.",
  no_key: "No key is saved.",
  rejected: "The key was rejected.",
  no_credit: "The key works but there is no credit left on it.",
  plan: "The key works but the plan does not include what the build needs.",
  error: "The check could not be completed.",
};

/** Key accepted? What is left? Does it cover the estimated build? Stored as a connection so every screen reads one status. */
export async function verifyProvider(tenantId: string, key: ProviderKey, fresh = true): Promise<Connection> {
  const at = new Date().toISOString();
  const d = await providerDetail(tenantId, key, fresh);
  const facts: Fact[] = [];
  const limits = [...d.limits];
  let check: CheckResult;
  if (!d.ok) {
    check = { at, ok: false, rows: 0, from: "", to: "", access: d.reason === "no_credit" || d.reason === "plan", message: `${TOOL[key]}: ${REASON_TEXT[d.reason ?? "error"] ?? REASON_TEXT.error}`, next: d.note, balance: d.balance ?? null, unit: d.unit, facts: [{ label: "Key accepted", value: d.reason === "no_credit" || d.reason === "plan" ? "Yes" : d.reason === "rejected" ? "No" : "Not checked", ok: d.reason === "rejected" ? false : null }] };
  } else {
    facts.push({ label: "Key accepted", value: d.account ? `Yes — ${d.account}` : "Yes", ok: true });
    if (PAID(key)) {
      facts.push({ label: key === "apify" ? "Monthly usage remaining" : "Credit remaining", value: d.balance == null ? "Not reported" : `$${d.balance.toFixed(2)}`, ok: d.balance == null ? null : true });
      const campaign = await latestCampaign(tenantId).catch(() => null);
      const plan = campaign ? await estimateBuildCost(tenantId, campaign.id).catch(() => null) : null;
      if (plan) {
        // The cost governor's own plan: what this tool may spend in one data refresh at the brief's depth and cap.
        const need = plan.lines.filter((l) => l.provider === key).reduce((t, l) => t + l.usd, 0);
        const enough = d.balance == null ? null : d.balance >= need;
        facts.push({ label: "Estimated use by one data refresh", value: `about $${need.toFixed(2)}`, ok: enough, note: `From the run plan for a ${plan.depth} data refresh under a $${plan.cap_usd.toFixed(2)} cap. Competitors already fresh in the shared cache cost nothing.` });
        if (enough === false) limits.push(`What is left ($${d.balance!.toFixed(2)}) is below the estimated $${need.toFixed(2)} for one run — the run stops using ${TOOL[key]} when it runs out and says so.`);
      } else facts.push({ label: "Estimated use by one data refresh", value: "No brief yet", ok: null, note: "The estimate needs the measurement brief (depth and competitors)." });
    } else facts.push({ label: "Cost", value: "Free", ok: true, note: key === "youtube" ? "Within Google's daily quota." : "Meta's Instagram API is free; calls count against the account's own rate limit." });
    check = { at, ok: true, rows: 0, from: "", to: "", access: true, message: `${TOOL[key]}: key accepted${d.note ? ` — ${d.note}` : ""}.`, limits, facts, balance: d.balance ?? null, unit: d.unit };
  }
  // "No key" is not a connection: nothing is stored, the card simply reads "not connected".
  if (d.reason === "no_key") {
    await tenantDelete(tenantId, key);
    return { key, route: "direct", accounts: [], status: "pending", check_result: check, config: {}, updated_at: at };
  }
  await upsertSystemConnection(tenantId, key, "direct", d.account ? [{ id: d.account, name: d.account }] : [], check.ok ? "ready" : "error", check);
  return (await getConnection(tenantId, key))!;
}
async function tenantDelete(tenantId: string, key: string) {
  const { deleteConnection } = await import("./store");
  await deleteConnection(tenantId, key).catch(() => {});
}

// ───────────── BigQuery (automatic) ─────────────

/**
 * Look for the GA4 property's BigQuery link with whatever Google access the brand has, and record
 * what was found on the `bigquery` connection. Discovery only — the paths query runs with the pull.
 * Never throws.
 */
export async function refreshBigQueryStatus(tenantId: string): Promise<void> {
  const at = new Date().toISOString();
  const put = (ok: boolean, message: string, next?: string, accounts: Account[] = [], route: "oauth" | "direct" = "oauth", limits: string[] = []) =>
    upsertSystemConnection(tenantId, "bigquery", route, accounts, ok ? "ready" : "error", { at, ok, rows: 0, from: "", to: "", access: ok, message, next, limits }).catch(() => {});
  try {
    if (await isDemoTenant(tenantId)) return;
    const ga4 = await getConnection(tenantId, "ga4");
    const property = ga4?.accounts?.[0]?.id ? normAccount(ga4.accounts[0].id) : "";
    if (!ga4 || ga4.status !== "ready" || !property) return void (await put(false, "Not used yet: GA4 is not connected, so there is no property to look up.", "Connect GA4 first. Nothing else is needed — the export is then looked for automatically."));
    const tokens = await googleTokens(tenantId);
    const tries: { via: "oauth" | "direct"; token: () => Promise<string> }[] = [];
    if (tokens.oauth) tries.push({ via: "oauth", token: tokens.oauth });
    if (tokens.serviceAccountJson) tries.push({ via: "direct", token: () => serviceAccountToken(parseServiceAccountKey(tokens.serviceAccountJson!), [...GOOGLE_READ_SCOPES, BIGQUERY_SCOPE]) });
    if (!tries.length)
      return void (await put(false, "Not used: there is no Google sign-in or service-account key for this brand, and Windsor.ai does not expose the BigQuery export. Audience flow is reconstructed from GA4 aggregates and labelled as a reconstruction.", "Nothing is required. For exact paths, add Google access on the GA4 card (OAuth sign-in or a service-account key) — the export is then found and used by itself."));
    let why = "";
    for (const t of tries) {
      try {
        const links = await listBigQueryLinks(await t.token(), property);
        if (links.length) {
          const l = links.find((x) => x.daily) ?? links[0];
          return void (await put(true, `Found: GA4 property ${property} exports to ${l.project}.${l.dataset}${l.location ? ` (${l.location})` : ""}. It is queried for session paths on every pull.`, undefined, [{ id: `${l.project}.${l.dataset}`, name: `${l.project}.${l.dataset}` }], t.via, l.daily ? [] : ["Only the streaming (intraday) export is switched on — daily tables may be missing."]));
        }
        why = `GA4 property ${property} has no BigQuery link — the export is not switched on in GA4 (Admin → Product links → BigQuery links).`;
      } catch (e) {
        why = e instanceof ConnectError ? `The BigQuery link could not be read: ${e.message}.` : "The BigQuery link lookup failed unexpectedly.";
      }
    }
    await put(false, `Not used: ${why} Audience flow is reconstructed from GA4 aggregates and labelled as a reconstruction.`, "Nothing is required. If the export is switched on in GA4 it is picked up on the next pull.");
  } catch (e) {
    console.error("[connect] BigQuery lookup:", (e as Error).message);
  }
}

// ───────────── orchestration ─────────────

const g = globalThis as unknown as { __bmmVerifying?: Map<string, Promise<Connection>> };
const inflight = (g.__bmmVerifying ??= new Map<string, Promise<Connection>>());

/** pending|ready|error → checking → ready|error. Concurrent calls for the same connection share one check. */
export async function verifyConnection(tenantId: string, key: string): Promise<Connection> {
  const id = `${tenantId}:${key}`;
  const running = inflight.get(id);
  if (running) return running;
  const job = (async () => {
    if (isProviderKey(key)) return verifyProvider(tenantId, key);
    const conn = await getConnection(tenantId, key);
    if (!conn) throw new ConnectError("That connection hasn't been saved yet");
    if (await isDemoTenant(tenantId)) {
      await setStatus(tenantId, key, "error", { at: new Date().toISOString(), ok: false, rows: 0, from: "", to: "", message: REASON_TEXT.demo, access: false });
      return (await getConnection(tenantId, key))!;
    }
    await setStatus(tenantId, key, "checking");
    const check = await runCheck(tenantId, conn);
    await setStatus(tenantId, key, check.ok ? "ready" : "error", check);
    if (key === "ga4") await refreshBigQueryStatus(tenantId);
    return (await getConnection(tenantId, key))!;
  })().finally(() => inflight.delete(id));
  inflight.set(id, job);
  return job;
}
