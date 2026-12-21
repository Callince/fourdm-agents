import "server-only";
import http from "node:http";
import https from "node:https";
import type { Readable } from "node:stream";
import zlib from "node:zlib";
import { lane, reachable, through } from "../steady";
import { mark, pace } from "../lag";
import { RowStream } from "./rowstream";

/**
 * Windsor.ai client (read-only — this module has no write/action call).
 *
 * Behaviour measured against the live API (2026-09-14 in Performance Audit+, re-measured 2026-11-14):
 *  - per-connector endpoint connectors.windsor.ai/<connector>, never /all;
 *  - `select_accounts` takes BARE ids, comma-separated, and is honoured server-side;
 *  - asking for an account id that is not attached answers code `account_not_available` with
 *    `details.configured: [{id, name}]` in ~0.6 s — the complete list of accounts on the workspace,
 *    including ones with no recent data. That is what the account picker uses (a metrics listing
 *    only returns accounts that had data in the window);
 *  - nothing attached answers `no_accounts_configured` + `details.connect_url` — NOT CONNECTED, never zero;
 *  - unknown fields answer "Unexpected field(s): {'a','b'}. Did you mean: a -> x, y; b -> z" (older
 *    wording: code `unknown_field`, "a -> x"). Applied once, then retried;
 *  - the response body is `{data: [...]}` (older: a bare array);
 *  - a workspace holds every client's accounts, so every data call here REQUIRES an account list and
 *    the callers filter returned rows again (sameAccount) before storing anything.
 */

// Tests point this at a local server; anything that is not this machine is ignored, so the key can only ever go to Windsor.
const LOCAL = process.env.BMM_WINDSOR_BASE && /^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(process.env.BMM_WINDSOR_BASE) ? process.env.BMM_WINDSOR_BASE : null;
const BASE = LOCAL ?? "https://connectors.windsor.ai";

/**
 * Open one GET with a single clock: `timeoutMs` from the first byte sent to the last byte received. The body is
 * handed back as a stream, so it can still be parsed as it arrives.
 *
 * This deliberately does not use fetch. Measured 2026-11-20 (Performance Campaign Manager): Node's fetch gives up
 * by itself after 300 s without response headers, and again after 300 s of a quiet body, whatever timeout the
 * caller set — so a request Windsor needs 5–7 minutes for was reported as unreachable although Windsor was still
 * working on it. The socket is also kept alive so a router does not drop the idle connection during the wait.
 */
type Opened = { status: number; ok: boolean; body: Readable; done: () => void };
function open(url: string, timeoutMs: number): Promise<Opened> {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    let body: Readable | null = null;
    const timer = setTimeout(() => {
      const late = Object.assign(new Error("timeout"), { name: "TimeoutError" });
      body?.destroy(late);
      req.destroy(late);
      reject(late);
    }, timeoutMs);
    const req = (u.protocol === "http:" ? http : https).get(u, { headers: { accept: "application/json", "accept-encoding": "gzip" } }, (res) => {
      const out: Readable = res.headers["content-encoding"] === "gzip" ? res.pipe(zlib.createGunzip()) : res;
      body = out;
      if (out !== res) res.on("error", (e) => out.destroy(e));
      res.on("aborted", () => out.destroy(new Error("connection closed")));
      const status = res.statusCode ?? 0;
      resolve({ status, ok: status >= 200 && status < 300, body: out, done: () => clearTimeout(timer) });
    });
    req.on("socket", (sock) => sock.setKeepAlive(true, 30_000));
    req.on("error", (e) => {
      clearTimeout(timer);
      reject(e);
    });
  });
}

/**
 * Every Windsor request goes through one lane (see steady.ts): a few at a time, fewer when Windsor is slow or busy,
 * and none while it cannot be reached — those wait until it answers again instead of failing. Small calls a person
 * is waiting on (the account picker, the key check) do not queue behind the heavy data requests.
 */
const windsorLane = () => lane("Windsor.ai", { start: 3, max: 5, probe: () => (LOCAL ? Promise.resolve(true) : reachable("connectors.windsor.ai")) });
const NO_ROUTE = /ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ENETUNREACH|EHOSTUNREACH|ENETDOWN|EADDRNOTAVAIL/;
/** How Windsor is doing right now, as the lane sees it. */
export const windsorHealth = () => {
  const l = windsorLane();
  return { state: l.holding ? ("unreachable" as const) : l.limit < l.max ? ("slow" as const) : ("ok" as const), atOnce: l.limit, running: l.active, queued: l.queue.length, ...l.stats };
};

export type WRow = Record<string, unknown>;
export type WAccount = { id: string; name: string; connector?: string; /** Which of the brand's Windsor accounts holds it (0 = the first). */ via?: number };
export type WResult = {
  ok: boolean;
  rows: WRow[];
  code?: string;
  error?: string;
  connectUrl?: string | null;
  /** Accounts attached to the workspace, when Windsor volunteered them (account_not_available). */
  configured?: WAccount[];
  /** Fields actually sent on the final request. */
  fields: string[];
  /** requested → replacement Windsor suggested (only unambiguous suggestions are applied). */
  renamed: Record<string, string>;
  /** Requested fields Windsor did not recognise and that had no single clear replacement. */
  dropped: string[];
  ms: number;
};

/**
 * Parse Windsor's unknown-field message. Handles both wordings:
 *   "Unexpected field(s): {'a', 'b'}. Did you mean: a -> x, y, z; b -> p. Please check…"
 *   "unknown field: landingpage -> landing_page, keyevents -> conversions"
 * A field with exactly one suggestion is renamed; a field with several is ambiguous and dropped
 * (guessing between `conversions_close_convert_lead` and `conversions_purchase` would mislabel data).
 */
export function parseCorrections(msg: string): { rename: Record<string, string>; ambiguous: string[]; unknown: string[] } {
  const rename: Record<string, string> = {};
  const ambiguous: string[] = [];
  const unknown = new Set<string>();
  const set = msg.match(/field\(?s?\)?:?\s*\{([^}]*)\}/i);
  if (set) for (const m of set[1].matchAll(/[a-z0-9_]+/gi)) unknown.add(m[0]);
  const plain = msg.match(/unknown field[s]?:?\s*([a-z0-9_,\s]+?)(?:\.|$|->)/i);
  const pairs = [...msg.matchAll(/([a-z0-9_]+)\s*->\s*([a-z0-9_]+)/gi)];
  if (plain && !pairs.length) for (const f of plain[1].split(/[,\s]+/).filter(Boolean)) unknown.add(f);
  pairs.forEach((m, i) => {
    const end = (m.index ?? 0) + m[0].length;
    const next = pairs[i + 1]?.index ?? msg.length;
    let tail = msg.slice(end, next);
    const stop = tail.search(/\.\s|\.$/);
    if (stop >= 0) tail = tail.slice(0, stop);
    const extra = tail.split(/[,;]/).map((s) => s.trim()).filter((s) => /^[a-z0-9_]+$/i.test(s));
    unknown.add(m[1]);
    if (extra.length) ambiguous.push(m[1]);
    else rename[m[1]] = m[2];
  });
  return { rename, ambiguous, unknown: [...unknown] };
}

const isUnknownField = (code: string | undefined, msg: string) => code === "unknown_field" || /unexpected field|unknown field/i.test(msg);
const isBadKey = (status: number, msg: string) => status === 401 || /check the api.?key|invalid api.?key|unauthori[sz]ed/i.test(msg);

export type WOpts = { from?: string; to?: string; preset?: string; accounts?: string[]; timeoutMs?: number; filter?: unknown };

/**
 * Several Windsor.ai accounts. A brand can hold more than one Windsor API key (one per Windsor login / workspace);
 * they travel as ONE value, comma-separated, so every caller keeps passing "the key". Here it is split again:
 *  - the account picker lists every key's accounts together;
 *  - a data call sends each selected account to the Windsor account that holds it, and the answers are joined.
 */
export const splitWindsorKeys = (key: string | null | undefined): string[] => [...new Set(String(key ?? "").split(/[,\n]+/).map((k) => k.trim()).filter(Boolean))];
export const joinWindsorKeys = (keys: string[]): string => [...new Set(keys.map((k) => k.trim()).filter(Boolean))].join(",");

const OWNER_TTL = 15 * 60_000;
const go = globalThis as unknown as { __bmmWindsorOwners?: Map<string, { at: number; ids: Set<string> }> };
const owners = (go.__bmmWindsorOwners ??= new Map());
const remember = (key: string, connector: string, accounts: { id: string }[]) => owners.set(`${key}|${connector}`, { at: Date.now(), ids: new Set(accounts.map((a) => normAccount(a.id))) });

/** The accounts one key holds for a connector (remembered for 15 minutes). A WResult when that cannot be established. */
async function heldBy(key: string, connector: string, maxAge = OWNER_TTL): Promise<Set<string> | WResult> {
  const hit = owners.get(`${key}|${connector}`);
  if (hit && Date.now() - hit.at < maxAge) return hit.ids;
  const probe = await getOne(key, connector, ["account_id", "account_name"], { preset: "last_7d", accounts: [PROBE_ACCOUNT], timeoutMs: 60_000 });
  if (probe.configured) remember(key, connector, probe.configured);
  else if (probe.code === "no_accounts_configured" || probe.code === "unknown_connector") remember(key, connector, []);
  else if (probe.ok) return hit?.ids ?? new Set<string>(); // Windsor stopped volunteering the list: unknown, not empty
  else return hit?.ids ?? probe;
  return owners.get(`${key}|${connector}`)!.ids;
}

function joinResults(parts: WResult[]): WResult {
  const bad = parts.find((r) => !r.ok);
  if (bad) return bad;
  return { ok: true, rows: parts.flatMap((r) => r.rows), fields: parts[0].fields, renamed: Object.assign({}, ...parts.map((r) => r.renamed)), dropped: [...new Set(parts.flatMap((r) => r.dropped))], ms: Math.max(...parts.map((r) => r.ms)) };
}

/** One GET per Windsor account involved, through the Windsor lane. Never throws; never puts a key in a message. */
export async function windsorGet(key: string, connector: string, fields: string[], opts: WOpts = {}): Promise<WResult> {
  const keys = splitWindsorKeys(key);
  if (keys.length <= 1) return getOne(keys[0] ?? "", connector, fields, opts);
  if (!opts.accounts?.length) return joinResults(await Promise.all(keys.map((k) => getOne(k, connector, fields, opts))));
  const route = async (maxAge: number) => {
    const groups = new Map<string, string[]>();
    const lost: string[] = [];
    const held: (Set<string> | WResult)[] = [];
    for (const k of keys) held.push(await heldBy(k, connector, maxAge));
    for (const id of opts.accounts!) {
      const i = held.findIndex((h) => h instanceof Set && h.has(normAccount(id)));
      if (i < 0) lost.push(id);
      else groups.set(keys[i], [...(groups.get(keys[i]) ?? []), id]);
    }
    return { groups, lost, failed: held.find((h): h is WResult => !(h instanceof Set)) };
  };
  let r = await route(OWNER_TTL);
  if (r.lost.length && !r.failed) r = await route(60_000); // attached a moment ago: look once more
  // An account no reachable Windsor account lists: if one of them could not be asked, that is the reason; otherwise
  // the first one is asked, and answers "account not available" as it always did.
  if (r.lost.length && r.failed) return r.failed;
  if (r.lost.length) r.groups.set(keys[0], [...(r.groups.get(keys[0]) ?? []), ...r.lost]);
  return joinResults(await Promise.all([...r.groups].map(([k, ids]) => getOne(k, connector, fields, { ...opts, accounts: ids }))));
}

function getOne(key: string, connector: string, fields: string[], opts: WOpts = {}): Promise<WResult> {
  return through(windsorLane(), () => ask(key, connector, fields, opts), (r) =>
    !r ? { v: "busy" }
    : r.ok ? { v: "ok" }
    : r.code === "timeout" ? { v: "slow", why: "no answer in time" }
    : r.code === "busy" ? { v: "busy", why: r.error }
    : r.code === "network" ? { v: NO_ROUTE.test(r.error ?? "") ? "down" : "busy", why: r.error }
    : { v: "fail" }, { urgent: (opts.timeoutMs ?? 180_000) <= 90_000 });
}

async function ask(key: string, connector: string, fields: string[], opts: WOpts = {}, _prior?: { renamed: Record<string, string>; dropped: string[] }): Promise<WResult> {
  const t0 = Date.now();
  const base = { fields, renamed: _prior?.renamed ?? {}, dropped: _prior?.dropped ?? [] };
  const q = new URLSearchParams({ api_key: key, fields: fields.join(",") });
  if (opts.from && opts.to) {
    q.set("date_from", opts.from);
    q.set("date_to", opts.to);
  } else q.set("date_preset", opts.preset ?? "last_7d");
  if (opts.accounts?.length) q.set("select_accounts", opts.accounts.join(","));
  if (opts.filter) q.set("filter", JSON.stringify(opts.filter));
  let res: Opened;
  try {
    res = await open(`${BASE}/${encodeURIComponent(connector)}?${q}`, opts.timeoutMs ?? 180_000);
  } catch (e) {
    const timeout = (e as Error).name === "TimeoutError" || (e as Error).name === "AbortError";
    const errno = String((e as NodeJS.ErrnoException).code ?? "").replace(/[^A-Z_]/g, "");
    return { ...base, ok: false, rows: [], code: timeout ? "timeout" : "network", error: timeout ? `Windsor.ai did not answer within ${Math.round((opts.timeoutMs ?? 180_000) / 1000)}s` : `Couldn't reach Windsor.ai${errno ? ` (${errno})` : ""}`, ms: Date.now() - t0 };
  }
  // The body is read as it arrives and its rows are parsed a few hundred at a time (see rowstream.ts): a week of
  // Search Console is ~200 MB, and parsing that in one call stops the server answering for several seconds.
  type Envelope = { error?: unknown; code?: string; data?: unknown; details?: { connect_url?: string; configured?: { id?: unknown; name?: unknown }[] } } | unknown[] | null;
  const rs = new RowStream();
  let j: Envelope = null;
  try {
    mark("read the answer from Windsor");
    const dec = new TextDecoder();
    let since = Date.now();
    for await (const value of res.body) {
      rs.push(dec.decode(value as Buffer, { stream: true }));
      since = await pace(since);
    }
    rs.push(dec.decode());
    res.done();
    j = rs.end() as Envelope;
    mark("between statements");
  } catch (e) {
    res.done();
    res.body.destroy();
    const timeout = (e as Error).name === "TimeoutError" || (e as Error).name === "AbortError";
    return { ...base, ok: false, rows: [], code: timeout ? "timeout" : "network", error: timeout ? `Windsor.ai did not finish answering within ${Math.round((opts.timeoutMs ?? 180_000) / 1000)}s` : "The answer from Windsor.ai was cut off part-way", ms: Date.now() - t0 };
  }
  // Anything that is not a complete JSON object or list — a gateway's error page, a body cut short — is a failed call, never "no rows".
  if (!j || typeof j !== "object") return { ...base, ok: false, rows: [], code: res.status >= 500 || res.status === 429 ? "busy" : "bad_response", error: `Windsor.ai answered HTTP ${res.status} with an incomplete or unreadable body`, ms: Date.now() - t0 };
  if (!res.ok && (Array.isArray(j) || !j.error)) return { ...base, ok: false, rows: [], code: res.status >= 500 || res.status === 429 ? "busy" : "bad_response", error: `Windsor.ai answered HTTP ${res.status}`, ms: Date.now() - t0 };
  if (!Array.isArray(j) && j.error) {
    const msg = String(j.error).split(key).join("•••");
    if (isUnknownField(j.code, msg) && !_prior) {
      const c = parseCorrections(msg);
      const bad = new Set(c.unknown);
      const renamed: Record<string, string> = {};
      const dropped: string[] = [];
      const next: string[] = [];
      for (const f of fields) {
        if (c.rename[f] && !fields.includes(c.rename[f])) {
          renamed[f] = c.rename[f];
          next.push(c.rename[f]);
        } else if (bad.has(f) || c.rename[f]) dropped.push(f);
        else next.push(f);
      }
      const uniq = [...new Set(next)];
      if (uniq.length && uniq.join() !== fields.join()) {
        const r = await ask(key, connector, uniq, opts, { renamed, dropped });
        // Give corrected fields back under the name the caller asked for.
        if (r.ok) for (const row of r.rows) for (const [from, to] of Object.entries(renamed)) if (row[from] === undefined) row[from] = row[to];
        return { ...r, ms: Date.now() - t0 };
      }
    }
    // Measured: a wrong key answers HTTP 400, code "user_error", "Please check the API key used: <key>".
    const code = isBadKey(res.status, msg) ? "bad_key" : /don't have this connector/i.test(msg) ? "unknown_connector" : (j.code ?? (/no .* accounts are configured/i.test(msg) ? "no_accounts_configured" : "error"));
    const configured = Array.isArray(j.details?.configured)
      ? j.details!.configured!.map((a) => ({ id: String(a.id ?? "").trim(), name: String(a.name ?? a.id ?? "").trim() })).filter((a) => a.id)
      : undefined;
    return { ...base, ok: false, rows: [], code, error: msg.slice(0, 400), connectUrl: j.details?.connect_url ?? null, configured, ms: Date.now() - t0 };
  }
  return { ...base, ok: true, rows: rs.rows as WRow[], ms: Date.now() - t0 };
}

/** Compare a selected account id with the `account_id` on a returned row. */
export function normAccount(id: unknown): string {
  let s = String(id ?? "").trim().toLowerCase();
  // Search Console domain properties: selected as "sc-domain:example.com", rows carry "example.com" (measured).
  s = s.replace(/^sc-domain:/, "");
  s = s.replace(/^properties\//, "");
  s = s.replace(/^act_/, ""); // Meta ad accounts: selected as "act_123", rows carry "123"
  if (/^\d[\d-]+\d$/.test(s) && s.includes("-")) s = s.replace(/-/g, ""); // Google Ads 123-456-7890
  if (/^https?:\/\//.test(s)) s = s.replace(/\/+$/, "");
  return s;
}
export function sameAccount(selected: string[], rowAccountId: unknown): boolean {
  const r = normAccount(rowAccountId);
  return !!r && selected.some((s) => normAccount(s) === r);
}
/** Defence in depth: keep only rows whose account is one the brand selected. */
export function scopeRows(rows: WRow[], selected: string[]): { rows: WRow[]; dropped: number } {
  const want = new Set(selected.map(normAccount));
  const kept = rows.filter((r) => want.has(normAccount(r.account_id)));
  return { rows: kept, dropped: rows.length - kept.length };
}

// ───────────── Account names ─────────────
// Some connectors list account ids with no name; a data call that includes a metric returns
// `account_name`. Names are looked up once per id with one small scoped call and remembered.
const NAME_METRIC: Record<string, string[]> = { searchconsole: ["clicks"], googleanalytics4: ["sessions"] };
const gn = globalThis as unknown as { __bmmAcctNames?: Map<string, string> };
const nameCache = (gn.__bmmAcctNames ??= new Map<string, string>());
export const isNameless = (a: { id: string; name?: string | null }) => !a.name || !String(a.name).trim() || String(a.name).trim() === String(a.id).trim() || /^(none|null|undefined)$/i.test(String(a.name).trim());

/** id → real name for the ids that have none. Never throws; an id that cannot be named is simply absent. */
export async function windsorAccountNames(key: string, connector: string, ids: string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const todo: string[] = [];
  for (const id of new Set(ids.map((i) => String(i).trim()).filter(Boolean))) {
    const hit = nameCache.get(`${connector}|${id}`);
    if (hit) out.set(id, hit);
    else todo.push(id);
  }
  const fields = ["account_id", "account_name", "date", ...(NAME_METRIC[connector] ?? [])];
  const take = (rows: WRow[], wanted: string[]) => {
    for (const row of rows) {
      const id = String(row.account_id ?? "").trim();
      const name = String(row.account_name ?? "").trim();
      const want = wanted.find((x) => normAccount(x) === normAccount(id));
      if (want && name && name !== id && !/^(none|null)$/i.test(name)) {
        out.set(want, name);
        nameCache.set(`${connector}|${want}`, name);
      }
    }
  };
  const one = async (id: string) => {
    for (const preset of ["last_7d", "last_30d"]) {
      const r = await windsorGet(key, connector, fields, { preset, accounts: [id], timeoutMs: 45_000 }).catch(() => null);
      if (!r?.ok) return; // e.g. the Windsor login lacks permission on this Page — it stays unnamed
      take(r.rows, [id]);
      if (out.has(id)) return;
    }
  };
  for (let i = 0; i < todo.length; i += 15) {
    const chunk = todo.slice(i, i + 15);
    // One call for the whole chunk when possible. Measured: a single Page the Windsor login cannot
    // administer fails the WHOLE call ("#200 … insufficient administrative permission"), so on any
    // failure fall back to one call per id, four at a time.
    const r = await windsorGet(key, connector, fields, { preset: "last_7d", accounts: chunk, timeoutMs: 60_000 }).catch(() => null);
    if (r?.ok) take(r.rows, chunk);
    const left = chunk.filter((id) => !out.has(id));
    for (let k = 0; k < left.length; k += 4) await Promise.all(left.slice(k, k + 4).map(one));
  }
  return out;
}

/** Fill in the names the account list left out. */
async function withNames(key: string, connector: string, accounts: WAccount[]): Promise<WAccount[]> {
  const missing = accounts.filter(isNameless);
  if (!missing.length) return accounts;
  const names = await windsorAccountNames(key, connector, missing.map((a) => a.id));
  return accounts.map((a) => (isNameless(a) && names.get(a.id) ? { ...a, name: names.get(a.id)! } : a));
}

export type WListing = { connector: string; connected: boolean; accounts: WAccount[]; code?: string; error?: string; connectUrl: string };

const PROBE_ACCOUNT = "__bmm_account_probe__";

/**
 * Accounts attached to the Windsor workspace for one connector — for the picker only; nothing is
 * pulled. Uses the `account_not_available` answer (see header). If Windsor ever stops volunteering
 * the list, falls back to the distinct accounts of a 30-day id/name listing.
 */
export async function windsorAccounts(key: string, connector: string): Promise<WListing> {
  const keys = splitWindsorKeys(key);
  if (keys.length <= 1) return accountsOne(keys[0] ?? "", connector);
  const lists = await Promise.all(keys.map((k) => accountsOne(k, connector)));
  const by = new Map<string, WAccount>();
  lists.forEach((l, via) => { for (const a of l.accounts) if (!by.has(normAccount(a.id))) by.set(normAccount(a.id), { ...a, via }); });
  const up = lists.filter((l) => l.connected);
  const down = lists.map((l, i) => ({ l, i })).filter((x) => !x.l.connected && x.l.code !== "no_accounts_configured");
  const first = up[0] ?? lists[0];
  return {
    connector, connected: up.length > 0, accounts: [...by.values()], connectUrl: first.connectUrl,
    code: up.length ? undefined : lists[0].code,
    // Complete or say so: an account list that leaves one Windsor account out must not look whole.
    error: down.length ? `Windsor account ${down.map((x) => x.i + 1).join(", ")} of ${keys.length} could not be read (${down[0].l.error ?? "no answer"}) — its accounts are missing from this list.` : up.length ? undefined : lists[0].error,
  };
}

async function accountsOne(key: string, connector: string): Promise<WListing> {
  const connectUrl = `https://onboard.windsor.ai?datasource=${encodeURIComponent(connector)}`;
  const probe = await getOne(key, connector, ["account_id", "account_name"], { preset: "last_7d", accounts: [PROBE_ACCOUNT], timeoutMs: 60_000 });
  if (probe.configured) remember(key, connector, probe.configured);
  if (probe.configured?.length) return { connector, connected: true, accounts: await withNames(key, connector, probe.configured.map((a) => ({ ...a, connector }))), connectUrl: probe.connectUrl ?? connectUrl };
  if (probe.code === "no_accounts_configured") return { connector, connected: false, accounts: [], code: probe.code, error: `Nothing is attached to Windsor.ai for this source yet.`, connectUrl: probe.connectUrl ?? connectUrl };
  if (probe.code === "bad_key" || probe.code === "unknown_connector" || probe.code === "network" || probe.code === "timeout")
    return { connector, connected: false, accounts: [], code: probe.code, error: probe.error, connectUrl };
  const list = await getOne(key, connector, ["account_id", "account_name"], { preset: "last_30d", timeoutMs: 90_000 });
  if (!list.ok) return { connector, connected: false, accounts: [], code: list.code, error: list.error, connectUrl: list.connectUrl ?? connectUrl };
  const by = new Map<string, WAccount>();
  for (const r of list.rows) {
    const id = String(r.account_id ?? "").trim();
    if (id && !by.has(id)) by.set(id, { id, name: String(r.account_name ?? id), connector });
  }
  return { connector, connected: true, accounts: await withNames(key, connector, [...by.values()]), connectUrl };
}

/** Is the key itself accepted? Uses the cheapest call there is (the account probe on Search Console). */
export async function testWindsorKey(key: string): Promise<{ ok: boolean; message: string }> {
  const keys = splitWindsorKeys(key);
  if (keys.length <= 1) return testOne(keys[0] ?? "");
  const all = await Promise.all(keys.map(testOne));
  const bad = all.map((t, i) => ({ t, i })).filter((x) => !x.t.ok);
  return bad.length ? { ok: false, message: `Windsor account ${bad.map((x) => x.i + 1).join(", ")} of ${keys.length}: ${bad[0].t.message}` } : { ok: true, message: `Windsor.ai accepted all ${keys.length} keys.` };
}
async function testOne(key: string): Promise<{ ok: boolean; message: string }> {
  const r = await getOne(key, "searchconsole", ["account_id"], { preset: "last_7d", accounts: [PROBE_ACCOUNT], timeoutMs: 30_000 });
  if (r.code === "account_not_available" || r.code === "no_accounts_configured" || r.ok) return { ok: true, message: "Windsor.ai accepted the key." };
  if (r.code === "bad_key") return { ok: false, message: "Windsor.ai rejected this API key." };
  return { ok: false, message: r.error ?? "Windsor.ai could not be reached." };
}
