import "server-only";
import http from "node:http";
import https from "node:https";
import zlib from "node:zlib";
import { lane, reachable, through, type Verdict } from "../steady";

/**
 * Windsor.ai client (read-only — this module has no write/action call).
 *
 * Behaviour measured against the live API (2026-09-14 in Performance Audit+, re-measured 2026-11-14):
 *  - per-connector endpoint connectors.windsor.ai/<connector>, never /all;
 *  - `select_accounts` takes BARE ids, comma-separated, and is honoured server-side;
 *  - asking for an account id that is not attached answers code `account_not_available` with
 *    `details.configured: [{id, name}]` in ~0.6 s — the complete list of accounts on the workspace,
 *    including ones with no recent data. That is what the account picker uses (a metrics listing
 *    only returns accounts that had data in the window: 6 of 18 Meta accounts on the test workspace);
 *  - nothing attached answers `no_accounts_configured` + `details.connect_url` — NOT CONNECTED, never zero;
 *  - unknown fields answer "Unexpected field(s): {'a','b'}. Did you mean: a -> x, y; b -> z" (older
 *    wording: code `unknown_field`, "a -> x"). Applied once, then retried;
 *  - the response body is `{data: [...]}` (older: a bare array);
 *  - a workspace holds every client's accounts, so every data call here REQUIRES an account list and
 *    the callers filter returned rows again (sameAccount) before storing anything.
 */

// Tests point this at a local server; anything that is not this machine is ignored, so the key can only ever go to Windsor.
const LOCAL = process.env.PCM_WINDSOR_BASE && /^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(process.env.PCM_WINDSOR_BASE) ? process.env.PCM_WINDSOR_BASE : null;
const BASE = LOCAL ?? "https://connectors.windsor.ai";

/**
 * One GET with a single clock: `timeoutMs` from the first byte sent to the last byte received.
 *
 * This deliberately does not use fetch. Measured 2026-11-20: Node's fetch gives up on its own after
 * 300 s without response headers, and again after 300 s of a quiet body, whatever timeout the caller
 * set — so a large Meta Ads request that Windsor needs 5–10 minutes for was reported as "Couldn't reach
 * Windsor.ai" / "terminated" although Windsor was still working on it. The socket is also kept alive so
 * a router does not drop the idle connection during the wait.
 */
function get(url: string, timeoutMs: number): Promise<{ status: number; text: string }> {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    let settled = false;
    const fail = (code: string, detail: string) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      req.destroy();
      reject(Object.assign(new Error(detail), { code }));
    };
    const req = (u.protocol === "http:" ? http : https).get(u, { headers: { accept: "application/json", "accept-encoding": "gzip" } }, (res) => {
      const parts: Buffer[] = [];
      const body = res.headers["content-encoding"] === "gzip" ? res.pipe(zlib.createGunzip()) : res;
      body.on("data", (c: Buffer) => parts.push(c));
      body.on("end", () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve({ status: res.statusCode ?? 0, text: Buffer.concat(parts).toString("utf8") });
      });
      const dropped = (e?: Error) => fail("dropped", (e as NodeJS.ErrnoException | undefined)?.code ?? e?.message ?? "connection closed");
      body.on("error", dropped);
      res.on("error", dropped);
      res.on("aborted", () => dropped());
    });
    req.on("socket", (s) => s.setKeepAlive(true, 30_000));
    req.on("error", (e: NodeJS.ErrnoException) => fail("network", e.code ?? e.message));
    const timer = setTimeout(() => fail("timeout", "timeout"), timeoutMs);
  });
}
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Every Windsor request goes through one lane (see steady.ts): a few at a time, fewer when Windsor is slow or busy,
 * and none while it cannot be reached — those wait until it answers again instead of failing. Small calls a person
 * is waiting on (the account picker, the key check) do not queue behind the heavy data requests.
 */
const windsorLane = () => lane("Windsor.ai", { start: 3, max: 4, probe: () => (LOCAL ? Promise.resolve(true) : reachable("connectors.windsor.ai")) });
const NO_ROUTE = /ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ENETUNREACH|EHOSTUNREACH|ENETDOWN|EADDRNOTAVAIL/;
function judge(r: { status: number } | undefined, e: unknown): { v: Verdict; why?: string } {
  if (r) return [429, 502, 503, 504].includes(r.status) ? { v: "busy", why: `HTTP ${r.status}` } : { v: "ok" };
  const code = (e as { code?: string }).code;
  const detail = (e as Error).message ?? "";
  if (code === "timeout") return { v: "slow", why: "no answer in time" };
  return code === "network" && NO_ROUTE.test(detail) ? { v: "down", why: detail.slice(0, 60) } : { v: "busy", why: detail.slice(0, 60) };
}
/** How Windsor is doing right now, as the lane sees it. */
export const windsorHealth = () => {
  const l = windsorLane();
  return { state: l.holding ? ("unreachable" as const) : l.limit < l.max ? ("slow" as const) : ("ok" as const), atOnce: l.limit, running: l.active, queued: l.queue.length, ...l.stats };
};

// Sleep detector: a 5-second heartbeat that arrives more than 30 seconds late means the machine was asleep.
const gs = globalThis as unknown as { __pcmWake?: { at: number; beat: number; timer?: ReturnType<typeof setInterval> } };
const wake = (gs.__pcmWake ??= { at: 0, beat: Date.now() });
if (!wake.timer) {
  wake.timer = setInterval(() => {
    const now = Date.now();
    if (now - wake.beat > 30_000) {
      wake.at = now;
      console.log(`[connect] the computer was asleep for ${Math.round((now - wake.beat) / 60000)} min — open Windsor requests are asked again`);
    }
    wake.beat = now;
  }, 5000);
  wake.timer.unref();
}
/** When the machine last woke from sleep (0 = never since start). Settable for tests. */
export const noteWake = (at = Date.now()) => void (wake.at = at);

export type WRow = Record<string, unknown>;
export type WAccount = { id: string; name: string; connector?: string };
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

/** One GET. Never throws; never puts the key in a message. */
export async function windsorGet(key: string, connector: string, fields: string[], opts: WOpts = {}, _prior?: { renamed: Record<string, string>; dropped: string[] }): Promise<WResult> {
  const t0 = Date.now();
  const base = { fields, renamed: _prior?.renamed ?? {}, dropped: _prior?.dropped ?? [] };
  const q = new URLSearchParams({ api_key: key, fields: fields.join(",") });
  if (opts.from && opts.to) {
    q.set("date_from", opts.from);
    q.set("date_to", opts.to);
  } else q.set("date_preset", opts.preset ?? "last_7d");
  if (opts.accounts?.length) q.set("select_accounts", opts.accounts.join(","));
  if (opts.filter) q.set("filter", JSON.stringify(opts.filter));
  const limit = opts.timeoutMs ?? 180_000;
  // A refused or reset connection, or a gateway error, is tried three times. A timeout is not: the same
  // request would be just as slow — the caller asks for a shorter period instead.
  let res: { status: number; text: string } | null = null;
  let fault: { code: string; error: string } | null = null;
  for (let attempt = 1, sleeps = 0; attempt <= 3; attempt++) {
    fault = null;
    const started = Date.now();
    try {
      res = await through(windsorLane(), () => get(`${BASE}/${encodeURIComponent(connector)}?${q}`, limit), judge, { urgent: limit <= 90_000 });
      if (![502, 503, 504].includes(res.status)) break;
      fault = { code: "gateway", error: `Windsor.ai answered HTTP ${res.status} (its gateway is overloaded)` };
    } catch (e) {
      const code = (e as { code?: string }).code ?? "network";
      const detail = (e as Error).message.split(key).join("•••").slice(0, 80);
      fault = code === "timeout" ? { code, error: `Windsor.ai did not answer within ${Math.round(limit / 1000)}s` }
        : code === "dropped" ? { code, error: `Windsor.ai closed the connection before the data arrived (${detail})` }
        : { code: "network", error: `Couldn't reach Windsor.ai (${detail})` };
    }
    // The computer slept while this request was open (lid closed, battery): the failure says nothing about
    // Windsor. Wait for the network to come back and ask again without using up an attempt.
    await pause(LOCAL ? 60 : 6000);
    if (wake.at >= started && sleeps < 30) {
      sleeps++;
      attempt--;
      await pause(LOCAL ? 0 : 10_000);
      continue;
    }
    if (fault.code === "timeout") break;
    if (attempt < 3) await pause(LOCAL ? 0 : attempt * 4000);
  }
  if (fault || !res) return { ...base, ok: false, rows: [], code: fault?.code ?? "network", error: fault?.error ?? "Couldn't reach Windsor.ai", ms: Date.now() - t0 };
  const text = res.text;
  let j: { error?: unknown; code?: string; data?: unknown; details?: { connect_url?: string; configured?: { id?: unknown; name?: unknown }[] } } | unknown[] | null = null;
  try {
    j = JSON.parse(text);
  } catch {}
  if (!j) return { ...base, ok: false, rows: [], code: "bad_response", error: `Windsor.ai answered HTTP ${res.status} with an unreadable body`, ms: Date.now() - t0 };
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
        const r = await windsorGet(key, connector, uniq, opts, { renamed, dropped });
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
  const rows = (Array.isArray(j) ? j : Array.isArray(j.data) ? j.data : []) as WRow[];
  return { ...base, ok: true, rows, ms: Date.now() - t0 };
}

/** Compare a selected account id with the `account_id` on a returned row. */
export function normAccount(id: unknown): string {
  let s = String(id ?? "").trim().toLowerCase();
  // Search Console domain properties: selected as "sc-domain:example.com", rows carry "example.com" (measured).
  s = s.replace(/^sc-domain:/, "");
  s = s.replace(/^act_/, "");
  if (/^[\d-]+$/.test(s)) s = s.replace(/-/g, ""); // Google Ads 123-456-7890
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
// Measured 2026-11-14: for `facebook_organic` the workspace account list carries ids with no name
// (name: null), but a data call that includes a page metric returns `account_name`. Names are looked
// up once per id with one small scoped call and remembered for the life of the process.
const NAME_METRIC: Record<string, string[]> = { facebook_organic: ["page_fans"], instagram: ["reach"] };
const gn = globalThis as unknown as { __pcmAcctNames?: Map<string, string> };
const nameCache = (gn.__pcmAcctNames ??= new Map<string, string>());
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

const PROBE_ACCOUNT = "__pcm_account_probe__";

/**
 * Accounts attached to the Windsor workspace for one connector — for the picker only; nothing is
 * pulled. Uses the `account_not_available` answer (see header). If Windsor ever stops volunteering
 * the list, falls back to the distinct accounts of a 30-day id/name listing.
 */
export async function windsorAccounts(key: string, connector: string): Promise<WListing> {
  const connectUrl = `https://onboard.windsor.ai?datasource=${encodeURIComponent(connector)}`;
  const probe = await windsorGet(key, connector, ["account_id", "account_name"], { preset: "last_7d", accounts: [PROBE_ACCOUNT], timeoutMs: 60_000 });
  if (probe.configured?.length) return { connector, connected: true, accounts: await withNames(key, connector, probe.configured.map((a) => ({ ...a, connector }))), connectUrl: probe.connectUrl ?? connectUrl };
  if (probe.code === "no_accounts_configured") return { connector, connected: false, accounts: [], code: probe.code, error: `Nothing is attached to Windsor.ai for this source yet.`, connectUrl: probe.connectUrl ?? connectUrl };
  if (probe.code === "bad_key" || probe.code === "unknown_connector" || probe.code === "network" || probe.code === "timeout")
    return { connector, connected: false, accounts: [], code: probe.code, error: probe.error, connectUrl };
  const list = await windsorGet(key, connector, ["account_id", "account_name"], { preset: "last_30d", timeoutMs: 90_000 });
  if (!list.ok) return { connector, connected: false, accounts: [], code: list.code, error: list.error, connectUrl: list.connectUrl ?? connectUrl };
  const by = new Map<string, WAccount>();
  for (const r of list.rows) {
    const id = String(r.account_id ?? "").trim();
    if (id && !by.has(id)) by.set(id, { id, name: String(r.account_name ?? id), connector });
  }
  return { connector, connected: true, accounts: await withNames(key, connector, [...by.values()]), connectUrl };
}

/** Is the key itself accepted? Uses the cheapest call there is (the account probe on Meta Ads). */
export async function testWindsorKey(key: string): Promise<{ ok: boolean; message: string }> {
  const r = await windsorGet(key, "facebook", ["account_id"], { preset: "last_7d", accounts: [PROBE_ACCOUNT], timeoutMs: 30_000 });
  if (r.code === "account_not_available" || r.code === "no_accounts_configured" || r.ok) return { ok: true, message: "Windsor.ai accepted the key." };
  if (r.code === "bad_key") return { ok: false, message: "Windsor.ai rejected this API key." };
  return { ok: false, message: r.error ?? "Windsor.ai could not be reached." };
}
