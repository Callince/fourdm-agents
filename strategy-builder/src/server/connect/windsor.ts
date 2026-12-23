import "server-only";

/**
 * Windsor.ai client for the first-party pull (read-only — there is no write call). Ported from the SEO Campaign
 * Manager's client; the behaviour below was measured there against the live API:
 *  - per-connector endpoint connectors.windsor.ai/<connector>, never /all;
 *  - `select_accounts` takes BARE ids, comma-separated, and is honoured server-side;
 *  - asking for an account id that is not attached answers code `account_not_available` with
 *    `details.configured: [{id, name}]` — the complete list of accounts on the workspace. The account picker uses it;
 *  - nothing attached answers `no_accounts_configured` + `details.connect_url` — NOT CONNECTED, never zero;
 *  - unknown fields answer "Unexpected field(s): {'a','b'}. Did you mean: a -> x, y; b -> z" (older wording: code
 *    `unknown_field`, "a -> x"). Applied once, then retried;
 *  - the response body is `{data: [...]}` (older: a bare array);
 *  - leaving `date` out of the fields returns the window summed per remaining dimension;
 *  - a workspace holds every client's accounts, so every data call REQUIRES an account list and the caller filters
 *    the returned rows again (scopeRows) before using them.
 */

const BASE = "https://connectors.windsor.ai";

export type WRow = Record<string, unknown>;
export type WAccount = { id: string; name: string };
export type WResult = {
  ok: boolean;
  rows: WRow[];
  code?: string;
  error?: string;
  connectUrl?: string | null;
  /** Accounts attached to the workspace, when Windsor volunteered them (account_not_available). */
  configured?: WAccount[];
  /** requested → replacement Windsor suggested (only unambiguous suggestions are applied). */
  renamed: Record<string, string>;
  /** Requested fields Windsor did not recognise and that had no single clear replacement. */
  dropped: string[];
};

/**
 * Parse Windsor's unknown-field message (both wordings). A field with exactly one suggestion is renamed; a field with
 * several is ambiguous and dropped — guessing between two conversion fields would mislabel data.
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

export type WOpts = { from?: string; to?: string; preset?: string; accounts?: string[]; timeoutMs?: number };

/** One GET. Never throws; never puts the key in a message. */
export async function windsorGet(key: string, connector: string, fields: string[], opts: WOpts = {}, _prior?: { renamed: Record<string, string>; dropped: string[] }): Promise<WResult> {
  const base = { renamed: _prior?.renamed ?? {}, dropped: _prior?.dropped ?? [] };
  const q = new URLSearchParams({ api_key: key, fields: fields.join(",") });
  if (opts.from && opts.to) {
    q.set("date_from", opts.from);
    q.set("date_to", opts.to);
  } else q.set("date_preset", opts.preset ?? "last_7d");
  if (opts.accounts?.length) q.set("select_accounts", opts.accounts.join(","));
  const ms = opts.timeoutMs ?? 180_000;
  let res: Response;
  let text: string;
  try {
    res = await fetch(`${BASE}/${encodeURIComponent(connector)}?${q}`, { signal: AbortSignal.timeout(ms) });
    text = await res.text();
  } catch (e) {
    const timeout = (e as Error).name === "TimeoutError" || (e as Error).name === "AbortError";
    return { ...base, ok: false, rows: [], code: timeout ? "timeout" : "network", error: timeout ? `Windsor.ai did not answer within ${Math.round(ms / 1000)}s` : "Couldn't reach Windsor.ai" };
  }
  type Envelope = { error?: unknown; code?: string; data?: unknown; details?: { connect_url?: string; configured?: { id?: unknown; name?: unknown }[] } } | unknown[] | null;
  let j: Envelope = null;
  try {
    j = JSON.parse(text) as Envelope;
  } catch {
    j = null;
  }
  // Anything that is not a complete JSON object or list — a gateway's error page, a body cut short — is a failed call, never "no rows".
  if (!j || typeof j !== "object") return { ...base, ok: false, rows: [], code: res.status >= 500 || res.status === 429 ? "busy" : "bad_response", error: `Windsor.ai answered HTTP ${res.status} with an incomplete or unreadable body` };
  if (!res.ok && (Array.isArray(j) || !j.error)) return { ...base, ok: false, rows: [], code: res.status >= 500 || res.status === 429 ? "busy" : "bad_response", error: `Windsor.ai answered HTTP ${res.status}` };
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
        return r;
      }
    }
    const code = isBadKey(res.status, msg) ? "bad_key" : /don't have this connector/i.test(msg) ? "unknown_connector" : (j.code ?? (/no .* accounts are configured/i.test(msg) ? "no_accounts_configured" : "error"));
    const configured = Array.isArray(j.details?.configured)
      ? j.details!.configured!.map((a) => ({ id: String(a.id ?? "").trim(), name: String(a.name ?? a.id ?? "").trim() })).filter((a) => a.id)
      : undefined;
    return { ...base, ok: false, rows: [], code, error: msg.slice(0, 400), connectUrl: j.details?.connect_url ?? null, configured };
  }
  const rows = Array.isArray(j) ? j : Array.isArray(j.data) ? j.data : [];
  return { ...base, ok: true, rows: rows as WRow[] };
}

/** Compare a selected account id with the `account_id` on a returned row. */
export function normAccount(id: unknown): string {
  let s = String(id ?? "").trim().toLowerCase();
  // Search Console domain properties: selected as "sc-domain:example.com", rows carry "example.com" (measured).
  s = s.replace(/^sc-domain:/, "").replace(/^properties\//, "");
  if (/^https?:\/\//.test(s)) s = s.replace(/\/+$/, "");
  return s;
}
/** Defence in depth: keep only rows whose account is one the brand selected. */
export function scopeRows(rows: WRow[], selected: string[]): { rows: WRow[]; dropped: number } {
  const want = new Set(selected.map(normAccount));
  const kept = rows.filter((r) => want.has(normAccount(r.account_id)));
  return { rows: kept, dropped: rows.length - kept.length };
}

export type WListing = { connected: boolean; accounts: WAccount[]; code?: string; error?: string; connectUrl: string };
const PROBE_ACCOUNT = "__sb_account_probe__";

/**
 * Accounts attached to the Windsor workspace for one connector — for the picker only; nothing is pulled. Uses the
 * `account_not_available` answer; falls back to the distinct accounts of a 30-day id/name listing.
 */
export async function windsorAccounts(key: string, connector: string): Promise<WListing> {
  const connectUrl = `https://onboard.windsor.ai?datasource=${encodeURIComponent(connector)}`;
  const probe = await windsorGet(key, connector, ["account_id", "account_name"], { preset: "last_7d", accounts: [PROBE_ACCOUNT], timeoutMs: 60_000 });
  if (probe.configured?.length) return { connected: true, accounts: probe.configured, connectUrl: probe.connectUrl ?? connectUrl };
  if (probe.code === "no_accounts_configured") return { connected: false, accounts: [], code: probe.code, error: "Nothing is attached to Windsor.ai for this source yet.", connectUrl: probe.connectUrl ?? connectUrl };
  if (probe.code === "bad_key" || probe.code === "unknown_connector" || probe.code === "network" || probe.code === "timeout")
    return { connected: false, accounts: [], code: probe.code, error: probe.error, connectUrl };
  const list = await windsorGet(key, connector, ["account_id", "account_name"], { preset: "last_30d", timeoutMs: 90_000 });
  if (!list.ok) return { connected: false, accounts: [], code: list.code, error: list.error, connectUrl: list.connectUrl ?? connectUrl };
  const by = new Map<string, WAccount>();
  for (const r of list.rows) {
    const id = String(r.account_id ?? "").trim();
    if (id && !by.has(id)) by.set(id, { id, name: String(r.account_name ?? id) });
  }
  return { connected: true, accounts: [...by.values()], connectUrl };
}

/** Is the key itself accepted? Uses the cheapest call there is (the account probe on Search Console). */
export async function testWindsorKey(key: string): Promise<{ ok: boolean; message: string }> {
  const r = await windsorGet(key, "searchconsole", ["account_id"], { preset: "last_7d", accounts: [PROBE_ACCOUNT], timeoutMs: 30_000 });
  if (r.code === "account_not_available" || r.code === "no_accounts_configured" || r.ok) return { ok: true, message: "Windsor.ai accepted the key." };
  if (r.code === "bad_key") return { ok: false, message: "Windsor.ai rejected this API key." };
  return { ok: false, message: r.error ?? "Windsor.ai could not be reached." };
}
