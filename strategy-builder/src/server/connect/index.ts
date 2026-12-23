import "server-only";
import { tx } from "../db";
import { latestCampaign } from "../campaigns";
import { SOURCES, sourceOf, windsorConnectUrl, type FirstPartySummary, type Source } from "./catalog";
import { SOCIAL, partsFor, summarise, summaryBlocks, windowsFor, fmtMetric, LABEL, type Fetched } from "./summary";
import { scopeRows, windsorAccounts, windsorGet, type WOpts, type WResult } from "./windsor";
import { MAIN, windsorKeyring, type KeyedAccount } from "./keys";

/**
 * First-party data (the brand's own accounts) — public surface.
 *
 *   overview(tenantId)                    → everything the First-party data page shows (no secret)
 *   listSourceAccounts(tenantId, key)     → the accounts attached for one source on every Windsor.ai account (for the picker)
 *   saveConnection(tenantId, key, accts)  → keep the brand's selection, then a scoped live check decides ready / failed
 *   pullFirstParty(tenantId, {onlyStale, only}) → read every ready connection (or the named ones) and store its summary
 *                                           (single-flight per brand)
 *   firstPartyData(tenantId)              → the stored summaries the agents read, and what is connected but not usable
 *
 * The builder calls pullFirstParty({onlyStale: true}) before the first agent starts, so a run always works from data
 * pulled in the last PULL_FRESH_MS — or from the selection the user has just changed.
 *
 * Several Windsor.ai accounts can be added (keys.ts). Each selected account carries `via`, the Windsor.ai account it was
 * listed on, and every read for it goes through that account's key only.
 */

export type Account = { id: string; name: string; via?: string };
type Check = { at: string; ok: boolean; message: string; connect_url?: string | null };
type Pull = { at: string; ok: boolean; message: string; accounts: string; summary: FirstPartySummary | null; last_ok_at: string | null };
export type Connection = { key: string; route: string; accounts: Account[]; status: "pending" | "checking" | "ready" | "error"; check_result: Check | null; pull: Pull | null; updated_at: string };

export const PULL_FRESH_MS = 12 * 3600e3;
const RETRY_FAILED_MS = 30 * 60e3;
const DAY = 864e5;
const iso = (t: number) => new Date(t).toISOString().slice(0, 10);
const viaOf = (a: Account) => a.via || MAIN;
// "main" is left out so selections saved before there could be several Windsor.ai accounts keep their pulls.
const sig = (accounts: Account[]) => accounts.map((a) => (viaOf(a) === MAIN ? a.id : `${a.id}@${a.via}`)).sort().join(",");
const providersOff = () => process.env.SB_PROVIDERS === "off";

export async function listConnections(tenantId: string): Promise<Connection[]> {
  return tx([tenantId], (q) => q.q<Connection>(`select key, route, accounts, status, check_result, pull, updated_at from connections where tenant_id = $1`, [tenantId]));
}

/** A failed Windsor call, said so the user knows what to do. `via` names the Windsor.ai account when there are several. */
function failure(r: WResult, s: Source, via?: KeyedAccount | null, several = false): { message: string; connect_url: string | null } {
  const connect_url = r.connectUrl ?? windsorConnectUrl(s.connector);
  if (r.code === "no_windsor_account") return { message: `${r.error} Add that Windsor.ai account again at the top of the First-party data page, or choose the ${s.accountNoun} again.`, connect_url: null };
  if (r.code === "bad_key" && via && !via.main) return { message: `Windsor.ai rejected the API key of the account “${via.label}”. Remove it on the First-party data page and add it again with a current key (windsor.ai → Account → API key).`, connect_url: null };
  const f = failureText(r, s, connect_url);
  return several && via && r.code !== "bad_key" ? { ...f, message: `${f.message} (Windsor.ai account “${via.label}”)` } : f;
}
function failureText(r: WResult, s: Source, connect_url: string): { message: string; connect_url: string | null } {
  if (r.code === "no_accounts_configured") return { message: `${s.label} isn't attached to Windsor.ai yet. Open the Windsor link, sign in to ${s.label} there and tick the brand's ${s.accountNoun}, then pick it here.`, connect_url };
  if (r.code === "account_not_available") return { message: `Windsor.ai no longer has the selected ${s.label} ${s.accountNoun} — it was removed from the Windsor workspace or renamed. Re-attach it in Windsor, or pick it again here.`, connect_url };
  if (r.code === "bad_key") return { message: "Windsor.ai rejected the API key. Paste a current key in Settings (windsor.ai → Account → API key).", connect_url: null };
  if (r.code === "unknown_connector") return { message: `Windsor.ai does not offer the “${s.connector}” connector on this workspace's plan.`, connect_url: null };
  if (r.code === "timeout" || r.code === "network" || r.code === "busy" || r.code === "bad_response") return { message: `${s.label}: ${r.error} — try again in a few minutes.`, connect_url: null };
  return { message: `${s.label}: ${r.error ?? "Windsor.ai returned an error"}${/permission|administrative|access/i.test(r.error ?? "") ? " — the login used in Windsor.ai lacks permission on this account; reconnect it in Windsor with a login that has access." : ""}`, connect_url: null };
}

export type Listed = Account & { via: string; via_label: string };
export type ListGroup = { via: string; label: string; connected: boolean; count: number; error?: string; connectUrl: string };

/** Every account attached for one source on every Windsor.ai account (asked in parallel), each tagged with the Windsor.ai account it is on. */
export async function listSourceAccounts(tenantId: string, key: string): Promise<{ connected: boolean; accounts: Listed[]; groups: ListGroup[]; error?: string; connectUrl: string }> {
  const s = sourceOf(key);
  if (!s) throw new Error(`Unknown source ${key}`);
  const connectUrl = windsorConnectUrl(s.connector);
  if (providersOff()) return { connected: false, accounts: [], groups: [], error: "Data-tool calls are switched off on this server (SB_PROVIDERS=off).", connectUrl };
  const ring = await windsorKeyring(tenantId);
  if (!ring.length) return { connected: false, accounts: [], groups: [], error: "No Windsor.ai account is added — add one at the top of this page (or the key in Settings) first.", connectUrl };
  const lists = await Promise.all(ring.map(async (w) => ({ w, l: await windsorAccounts(w.key, s.connector) })));
  const groups: ListGroup[] = lists.map(({ w, l }) => ({ via: w.id, label: w.label, connected: l.connected, count: l.accounts.length, connectUrl: l.connectUrl,
    error: l.connected ? undefined : l.code === "no_accounts_configured" ? `Nothing is attached for ${s.label} on this Windsor.ai account.` : failure({ ok: false, rows: [], code: l.code, error: l.error, renamed: {}, dropped: [] }, s, w).message }));
  const accounts = lists.flatMap(({ w, l }) => l.accounts.sort((a, b) => a.name.localeCompare(b.name)).map((a) => ({ ...a, via: w.id, via_label: w.label })));
  const connected = groups.some((g) => g.connected);
  const error = connected ? undefined : ring.length === 1 ? groups[0].error : `Nothing is attached for ${s.label} on any of the ${ring.length} Windsor.ai accounts.`;
  return { connected, accounts, groups, error, connectUrl };
}

/**
 * One Windsor read for a selection that may come through several Windsor.ai accounts: each account's ids go through its
 * own key only, the rows are joined, and the first failure is returned with the account it came through.
 */
async function readVia(ring: KeyedAccount[], s: Source, accounts: Account[], fields: string[], opts: WOpts): Promise<{ r: WResult; via: KeyedAccount | null }> {
  const groups = new Map<string, Account[]>();
  for (const a of accounts) groups.set(viaOf(a), [...(groups.get(viaOf(a)) ?? []), a]);
  const parts = await Promise.all([...groups].map(async ([via, accts]) => {
    const w = ring.find((x) => x.id === via) ?? null;
    if (!w) return { via: null, r: { ok: false, rows: [], code: "no_windsor_account", error: `The Windsor.ai account ${accts.map((a) => a.name).join(", ")} ${accts.length === 1 ? "was" : "were"} chosen through has been removed from this app.`, renamed: {}, dropped: [] } as WResult };
    return { via: w, r: await windsorGet(w.key, s.connector, fields, { ...opts, accounts: accts.map((a) => a.id) }) };
  }));
  const bad = parts.find((p) => !p.r.ok);
  if (bad) return bad;
  return { via: null, r: { ok: true, rows: parts.flatMap((p) => p.r.rows), renamed: Object.assign({}, ...parts.map((p) => p.r.renamed)), dropped: [...new Set(parts.flatMap((p) => p.r.dropped))] } };
}

/** Keep the brand's selection, then prove it with one small scoped read of the last 30 days. An empty selection removes the connection. */
export async function saveConnection(tenantId: string, key: string, accounts: Account[]): Promise<Connection | null> {
  const s = sourceOf(key);
  if (!s) throw new Error(`Unknown source ${key}`);
  const clean = [...new Map(accounts.filter((a) => a.id.trim()).map((a) => [`${viaOf(a)}|${a.id.trim()}`, { id: a.id.trim(), name: (a.name || a.id).trim().slice(0, 200), via: viaOf(a) }])).values()].slice(0, 10);
  if (!clean.length) {
    await removeConnection(tenantId, key);
    return null;
  }
  await tx([tenantId], (q) => q.q(
    `insert into connections (tenant_id, key, route, accounts, status, check_result, updated_at) values ($1,$2,'windsor',$3::jsonb,'checking',null,now())
     on conflict (tenant_id, key) do update set route = 'windsor', accounts = excluded.accounts, status = 'checking', check_result = null, updated_at = now()`, [tenantId, key, JSON.stringify(clean)]));
  const check = await checkSource(tenantId, s, clean);
  await tx([tenantId], (q) => q.q(`update connections set status = $3, check_result = $4::jsonb, updated_at = now() where tenant_id = $1 and key = $2`, [tenantId, key, check.ok ? "ready" : "error", JSON.stringify(check)]));
  return (await listConnections(tenantId)).find((c) => c.key === key) ?? null;
}

const CHECK_METRIC: Record<Exclude<Source["kind"], "social">, string> = { analytics: "sessions", search: "clicks", ads: "impressions" };

async function checkSource(tenantId: string, s: Source, accounts: Account[]): Promise<Check> {
  const at = new Date().toISOString();
  if (providersOff()) return { at, ok: false, message: "Not checked — data-tool calls are switched off on this server (SB_PROVIDERS=off)." };
  const ring = await windsorKeyring(tenantId);
  if (!ring.length) return { at, ok: false, message: "No Windsor.ai account is added — add one on the First-party data page (or the key in Settings), then check again." };
  const to = iso(Date.now() - DAY), from = iso(Date.now() - 30 * DAY);
  const names = accounts.map((a) => a.name).join(", ");
  if (s.kind === "social") {
    // A page is proven by its follower count — the same daily profile read the pull makes.
    const { r, via } = await readVia(ring, s, accounts, SOCIAL[s.connector].profile, { from, to, timeoutMs: 120_000 });
    if (!r.ok) return { at, ok: false, ...failure(r, s, via, ring.length > 1) };
    const rows = scopeRows(r.rows, accounts.map((a) => a.id)).rows;
    const f = summarise({ source: s, fetched: { profile: { rows, missing: r.dropped } }, accounts, ...windowsFor(to), brandTerms: [], pulledAt: at }).recent.followers;
    return { at, ok: true, message: f != null ? `Windsor.ai read ${names}: ${Math.round(f).toLocaleString("en-IN")} followers.` : `Windsor.ai can reach ${names}, but it reported no follower count in the last 30 days — the pull will say so.` };
  }
  const metric = CHECK_METRIC[s.kind];
  const { r, via } = await readVia(ring, s, accounts, ["account_id", "date", metric], { from, to, timeoutMs: 120_000 });
  if (!r.ok) return { at, ok: false, ...failure(r, s, via, ring.length > 1) };
  const rows = scopeRows(r.rows, accounts.map((a) => a.id)).rows;
  const days = new Set(rows.map((x) => String(x.date ?? "").slice(0, 10)).filter(Boolean)).size;
  const total = rows.reduce((t, x) => t + (Number(x[metric]) || 0), 0);
  return { at, ok: true, message: days ? `Windsor.ai read ${names}: ${days} day(s) with data in the last 30 days, ${Math.round(total).toLocaleString("en-IN")} ${LABEL[metric]?.toLowerCase() ?? metric}.` : `Windsor.ai can reach ${names}, but it has no ${LABEL[metric]?.toLowerCase() ?? metric} in the last 30 days — the pull will say so.` };
}

export async function removeConnection(tenantId: string, key: string) {
  await tx([tenantId], (q) => q.q(`delete from connections where tenant_id = $1 and key = $2`, [tenantId, key]));
}

// ───────────── the pull ─────────────

export type PullResult = { ok: boolean; skipped?: string; pulled: { key: string; label: string; ok: boolean; message: string }[] };
type Running = { promise: Promise<PullResult>; started_at: string; log: string[] };
const g = globalThis as unknown as { __sbFirstParty?: Map<string, Running> };
const running = (g.__sbFirstParty ??= new Map());

export function pullState(tenantId: string): { running: boolean; started_at: string | null; log: string[] } {
  const r = running.get(tenantId);
  return { running: !!r, started_at: r?.started_at ?? null, log: r?.log.slice(-40) ?? [] };
}

/** Is this connection due a pull? (never pulled, the selection changed, the last pull is old, or it failed a while ago) */
export function isStale(c: Pick<Connection, "accounts" | "pull">, now = Date.now()): boolean {
  if (!c.pull || c.pull.accounts !== sig(c.accounts)) return true;
  const age = now - +new Date(c.pull.at);
  return c.pull.ok ? age > PULL_FRESH_MS : age > RETRY_FAILED_MS;
}

/** Pull every ready connection (or only the stale ones, or only the named sources). One pull per brand at a time; a second caller waits for the first. */
export function pullFirstParty(tenantId: string, opts: { onlyStale?: boolean; only?: string[]; log?: (m: string) => void } = {}): Promise<PullResult> {
  const cur = running.get(tenantId);
  if (cur) return cur.promise;
  if (providersOff()) return Promise.resolve({ ok: true, skipped: "Data-tool calls are switched off on this server (SB_PROVIDERS=off) — first-party data was not pulled.", pulled: [] });
  const state: Running = { promise: Promise.resolve({ ok: true, pulled: [] }), started_at: new Date().toISOString(), log: [] };
  const log = (m: string) => { state.log.push(`${new Date().toISOString().slice(11, 19)} ${m}`); opts.log?.(m); };
  state.promise = pullSources(tenantId, log, !!opts.onlyStale, opts.only).finally(() => running.delete(tenantId));
  running.set(tenantId, state);
  return state.promise;
}

/** The pull itself (no switch-off check — the tests call it with fetch stubbed). Never throws for a source; each says what happened. */
export async function pullSources(tenantId: string, log: (m: string) => void, onlyStale = false, only?: string[]): Promise<PullResult> {
  const all = (await listConnections(tenantId)).filter((c) => c.status === "ready" && sourceOf(c.key) && (!only?.length || only.includes(c.key)));
  const due = onlyStale ? all.filter((c) => isStale(c)) : all;
  if (!due.length) return { ok: true, skipped: all.length ? "Every connected source was pulled recently — nothing to pull." : only?.length ? `${only.map((k) => sourceOf(k)?.label ?? k).join(", ")}: no account is chosen and checked yet — nothing to pull.` : "No first-party account is connected — nothing to pull.", pulled: [] };
  const ring = await windsorKeyring(tenantId);
  if (!ring.length) return { ok: false, skipped: "No Windsor.ai account is added — first-party data was not pulled. Add one on the First-party data page (or the key in Settings).", pulled: [] };
  const campaign = await latestCampaign(tenantId).catch(() => null);
  const brandTerms = [...new Set([campaign?.brand ?? "", ...(campaign?.brands ?? []).map((b) => b.name)].map((x) => x.trim().toLowerCase()).filter((x) => x.length >= 3))];
  const { trend, recent } = windowsFor(iso(Date.now() - DAY));
  log(`First-party data: pulling ${due.map((c) => sourceOf(c.key)!.label).join(", ")} through Windsor.ai (${trend.from} → ${trend.to})`);
  const pulled = await Promise.all(due.map(async (c) => {
    const s = sourceOf(c.key)!;
    const ids = c.accounts.map((a) => a.id);
    const at = new Date().toISOString();
    const notes: string[] = [];
    const fetched: Fetched = {};
    const out = { fail: null as string | null };
    const parts = partsFor(s);
    await Promise.all(parts.map(async (p) => {
      const w = p.window === "trend" ? trend : recent;
      const { r, via } = await readVia(ring, s, c.accounts, p.fields, { from: w.from, to: w.to, timeoutMs: 240_000 });
      if (!r.ok) {
        // Without the first part (the daily rows, or a page's posts) there is no summary; another part missing is a stated gap in it.
        if (p === parts[0]) out.fail = failure(r, s, via, ring.length > 1).message;
        else notes.push(`The ${p.name} breakdown could not be read (${failure(r, s, via, ring.length > 1).message}) — it is missing, not empty.`);
        return;
      }
      const scoped = scopeRows(r.rows, ids);
      if (scoped.dropped) notes.push(`${scoped.dropped} row(s) for accounts this brand did not select were discarded.`);
      for (const [from, to] of Object.entries(r.renamed)) notes.push(`Windsor.ai field ${from} was read as ${to}.`);
      fetched[p.name] = { rows: scoped.rows, missing: r.dropped };
    }));
    let pull: Pull;
    const fail = out.fail;
    if (fail) {
      const keep = c.pull && c.pull.accounts === sig(c.accounts) ? c.pull.summary : null;
      pull = { at, ok: false, message: `${fail}${keep ? ` The strategy uses the previous pull of ${keep.pulled_at.slice(0, 10)}.` : ""}`, accounts: sig(c.accounts), summary: keep, last_ok_at: keep ? c.pull?.last_ok_at ?? null : null };
      log(`${s.label}: FAILED — ${fail}`);
    } else {
      const summary = summarise({ source: s, fetched, accounts: c.accounts, trend, recent, brandTerms, pulledAt: at, notes });
      const main = { analytics: "sessions", search: "clicks", ads: "spend", social: "posts" }[s.kind];
      const lead = s.kind === "social" ? (summary.recent.followers != null ? `${fmtMetric("followers", summary.recent.followers)} followers, ` : "no follower count, ") : "";
      const message = `${s.label}: ${lead}${fmtMetric(main, summary.recent[main]) ?? "no"} ${LABEL[main].toLowerCase()} in the last 90 days, ${summary.months.length} month(s) of trend, ${summary.tables.length} breakdown table(s) — ${summary.accounts.join(", ")}`;
      pull = { at, ok: true, message, accounts: sig(c.accounts), summary, last_ok_at: at };
      log(message);
    }
    await tx([tenantId], (q) => q.q(`update connections set pull = $3::jsonb where tenant_id = $1 and key = $2`, [tenantId, c.key, JSON.stringify(pull)]));
    return { key: c.key, label: s.label, ok: pull.ok, message: pull.message };
  }));
  return { ok: pulled.every((p) => p.ok), pulled };
}

// ───────────── what the agents read ─────────────

/** Stored summaries for the current selections (in catalogue order), and a line for each source that is connected but not usable. */
export async function firstPartyData(tenantId: string): Promise<{ summaries: FirstPartySummary[]; gaps: string[] }> {
  const conns = await listConnections(tenantId).catch(() => [] as Connection[]);
  const summaries: FirstPartySummary[] = [];
  const gaps: string[] = [];
  for (const s of SOURCES) {
    const c = conns.find((x) => x.key === s.key);
    if (!c) continue;
    if (c.status !== "ready") { gaps.push(`${s.label}: connected, but its check failed — ${c.check_result?.message ?? "not checked"}`); continue; }
    if (c.pull?.summary && c.pull.accounts === sig(c.accounts)) {
      summaries.push(c.pull.summary);
      if (!c.pull.ok) gaps.push(`${s.label}: the latest pull failed (${c.pull.message}) — the figures are from ${c.pull.summary.pulled_at.slice(0, 10)}`);
    } else gaps.push(`${s.label}: connected, but not pulled yet${c.pull && !c.pull.ok ? ` — ${c.pull.message}` : ""}`);
  }
  return { summaries, gaps };
}

// ───────────── what the page shows ─────────────

export async function overview(tenantId: string) {
  const [conns, ring] = await Promise.all([listConnections(tenantId), windsorKeyring(tenantId).catch(() => [] as KeyedAccount[])]);
  const viaLabel = (a: Account) => ring.find((w) => w.id === viaOf(a))?.label ?? "a Windsor.ai account that has been removed";
  const sources = SOURCES.map((s) => {
    const c = conns.find((x) => x.key === s.key) ?? null;
    // A check that never finished (the server restarted mid-check) must not look like it is still running.
    if (c && c.status === "checking" && Date.now() - new Date(c.updated_at).getTime() > 5 * 60_000) c.status = "pending";
    const summary = c?.pull?.summary && c.pull.accounts === sig(c.accounts) ? c.pull.summary : null;
    return { ...s, connectUrl: windsorConnectUrl(s.connector), connection: c ? { accounts: c.accounts.map((a) => ({ ...a, via: viaOf(a), via_label: viaLabel(a) })), status: c.status, check: c.check_result, pull: c.pull ? { at: c.pull.at, ok: c.pull.ok, message: c.pull.message, stale: isStale(c) } : null } : null, blocks: summary ? summaryBlocks(summary) : [] };
  });
  // Names only — a key never leaves the server.
  const windsorAccounts = ring.map(({ id, label, main, added_at }) => ({ id, label, main, added_at }));
  return { windsor: ring.length > 0, windsorAccounts, providersOff: providersOff(), freshHours: PULL_FRESH_MS / 3600e3, pulling: pullState(tenantId), sources };
}
export type Overview = Awaited<ReturnType<typeof overview>>;
