import "server-only";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { tx } from "./db";
import { getCredential } from "./vault";
import { adsSettings } from "./oauth";

/**
 * Windsor.ai — optional second line to Google Ads and Meta.
 *
 *  READ: daily campaign spend / clicks / conversions for the brand's SELECTED accounts only
 *        (never the whole workspace — Windsor returns every client's accounts), stored in
 *        ad_performance and joined to first-party outcomes by campaign.
 *  WRITE: Google Customer Match actions (POST /{connector}/actions) — used only by the opt-in
 *        fallback in adsync/windsor-google.ts.
 *
 * Behaviour measured against the live API (see the Performance Audit+ client):
 *  - per-connector endpoint connectors.windsor.ai/<connector>, never /all;
 *  - select_accounts takes BARE ids, comma-separated, and is honoured server-side;
 *  - unknown fields return code 'unknown_field' with "x -> y" corrections — applied once;
 *  - 'no_accounts_configured' means NOT CONNECTED, never "zero spend".
 */

const BASE = "https://connectors.windsor.ai";
export type WConnector = "google_ads" | "facebook" | "googleanalytics4" | "searchconsole";
/** Ad connectors — spend/clicks/conversions, stored in ad_performance. */
export const W_AD = ["google_ads", "facebook"] as const;
/**
 * First-party connectors — the brand's OWN site and search data. These are the reason Audience+ can
 * measure on-site behaviour without a single line of code on the client's website: the brand already
 * has GA4 and Search Console, and Windsor already brokers both under the same API key.
 */
export const W_SITE = ["googleanalytics4", "searchconsole"] as const;
export const W_LABEL: Record<WConnector, string> = {
  google_ads: "Google Ads",
  facebook: "Meta Ads",
  googleanalytics4: "Google Analytics 4",
  searchconsole: "Search Console",
};
/** The field each connector is sized by in the account picker, and what that number means. */
const SIZE_FIELD: Record<WConnector, { field: string; unit: "spend" | "sessions" | "clicks" }> = {
  google_ads: { field: "spend", unit: "spend" },
  facebook: { field: "spend", unit: "spend" },
  googleanalytics4: { field: "sessions", unit: "sessions" },
  searchconsole: { field: "clicks", unit: "clicks" },
};

export async function windsorKey(tenantId: string): Promise<string | null> {
  const c = await tx([tenantId], (q) => getCredential(q, tenantId, "windsor")).catch(() => null);
  if (c?.secret?.api_key) return c.secret.api_key.trim();
  try {
    const shared = JSON.parse(fs.readFileSync(path.join(os.homedir(), ".config/fourdm/connectors.json"), "utf8"));
    if (typeof shared.windsor_api_key === "string" && shared.windsor_api_key.trim()) return shared.windsor_api_key.trim();
  } catch {}
  return process.env.WINDSOR_API_KEY?.trim() || null;
}

/**
 * WHERE the key came from. The UI must not ask someone to paste a key that already resolves: a
 * brand with no `credentials` row of its own still works from the shared agency store, and telling
 * that user "not set up" while real data flows is exactly the kind of lie this app must not tell.
 *   brand  — a per-brand credential in the vault
 *   shared — ~/.config/fourdm/connectors.json, shared across the fourdm apps
 *   env    — WINDSOR_API_KEY
 */
export type WindsorKeySource = "brand" | "shared" | "env" | null;

export async function windsorKeySource(tenantId: string): Promise<WindsorKeySource> {
  const c = await tx([tenantId], (q) => getCredential(q, tenantId, "windsor")).catch(() => null);
  if (c?.secret?.api_key?.trim()) return "brand";
  try {
    const shared = JSON.parse(fs.readFileSync(path.join(os.homedir(), ".config/fourdm/connectors.json"), "utf8"));
    if (typeof shared.windsor_api_key === "string" && shared.windsor_api_key.trim()) return "shared";
  } catch {}
  return process.env.WINDSOR_API_KEY?.trim() ? "env" : null;
}

type WResult = { ok: boolean; rows: Record<string, unknown>[]; code?: string; error?: string; connectUrl?: string | null };

function corrections(msg: string) {
  const out: Record<string, string> = {};
  for (const m of msg.matchAll(/([a-z0-9_]+)\s*->\s*([a-z0-9_]+)/gi)) out[m[1]] = m[2];
  return out;
}
function unknownFields(msg: string) {
  const m = msg.match(/unknown field[s]?:?\s*([a-z0-9_,\s]+)/i);
  return m ? m[1].split(/[,\s]+/).filter(Boolean) : [];
}

export async function windsorGet(key: string, connector: WConnector, fields: string[], opts: { from?: string; to?: string; preset?: string; accounts?: string[] } = {}, retried = false): Promise<WResult> {
  const q = new URLSearchParams({ api_key: key, fields: fields.join(",") });
  if (opts.from && opts.to) {
    q.set("date_from", opts.from);
    q.set("date_to", opts.to);
  } else q.set("date_preset", opts.preset ?? "last_90d");
  if (opts.accounts?.length) q.set("select_accounts", opts.accounts.join(","));
  let res: Response;
  try {
    res = await fetch(`${BASE}/${connector}?${q}`, { signal: AbortSignal.timeout(180_000) });
  } catch (e) {
    return { ok: false, rows: [], code: "network", error: `Couldn't reach Windsor.ai (${(e as Error).name === "TimeoutError" ? "timeout" : (e as Error).message})` };
  }
  const text = await res.text();
  let j: { error?: string; code?: string; data?: unknown[]; details?: { connect_url?: string } } | unknown[] | null = null;
  try {
    j = JSON.parse(text);
  } catch {}
  if (!j) return { ok: false, rows: [], code: "bad_response", error: `Windsor answered HTTP ${res.status} with an unreadable body` };
  if (!Array.isArray(j) && j.error) {
    if (j.code === "unknown_field" && !retried) {
      const fix = corrections(String(j.error));
      const bad = new Set(unknownFields(String(j.error)));
      const next = [...new Set(fields.map((f) => fix[f] ?? (bad.has(f) ? null : f)).filter(Boolean) as string[])];
      if (next.length && next.join() !== fields.join()) return windsorGet(key, connector, next, opts, true);
    }
    return { ok: false, rows: [], code: j.code ?? "error", error: String(j.error).slice(0, 400), connectUrl: j.details?.connect_url ?? null };
  }
  const rows = (Array.isArray(j) ? j : Array.isArray(j.data) ? j.data : []) as Record<string, unknown>[];
  return { ok: true, rows };
}

export type WAccount = {
  id: string;
  name: string;
  /** kept for the ads picker, which labels this column "90d" spend; 0 for non-ad connectors */
  spend90d: number;
  /** the 90-day size metric for THIS connector — spend, sessions or clicks */
  size90d: number;
  sizeUnit: "spend" | "sessions" | "clicks";
};

/** Accounts attached to the Windsor workspace, for every connector the brand can pick from. */
export async function windsorAccounts(tenantId: string) {
  const key = await windsorKey(tenantId);
  if (!key) return { configured: false as const };
  const all = [...W_AD, ...W_SITE] as WConnector[];
  const out = Object.fromEntries(all.map((c) => [c, { connected: false, accounts: [] as WAccount[] }])) as Record<
    WConnector,
    { connected: boolean; error?: string; connectUrl?: string | null; accounts: WAccount[] }
  >;
  await Promise.all(
    all.map(async (c) => {
      const { field, unit } = SIZE_FIELD[c];
      const r = await windsorGet(key, c, ["account_id", "account_name", field], { preset: "last_90d" });
      if (!r.ok) {
        out[c] = {
          connected: false,
          error: r.code === "no_accounts_configured" ? `No ${W_LABEL[c]} account is connected in Windsor.ai yet.` : r.error,
          connectUrl: r.connectUrl,
          accounts: [],
        };
        return;
      }
      const by = new Map<string, WAccount>();
      for (const row of r.rows) {
        const id = String(row.account_id ?? "").trim();
        if (!id) continue;
        // Search Console properties have no separate name — the property URL IS the name.
        const a = by.get(id) ?? { id, name: String(row.account_name ?? "").trim() || id, spend90d: 0, size90d: 0, sizeUnit: unit };
        a.size90d += Number(row[field]) || 0;
        if (unit === "spend") a.spend90d = a.size90d;
        by.set(id, a);
      }
      out[c] = { connected: true, accounts: [...by.values()].sort((x, y) => y.size90d - x.size90d) };
    }),
  );
  return { configured: true as const, ...out };
}

export async function testWindsor(tenantId: string) {
  const key = await windsorKey(tenantId);
  if (!key) return { ok: false, message: "No Windsor.ai API key saved." };
  const r = await windsorGet(key, "google_ads", ["account_id", "spend"], { preset: "last_7d" });
  if (r.ok) return { ok: true, message: `Key is valid · Google Ads connected with ${new Set(r.rows.map((x) => x.account_id)).size} account(s).` };
  if (r.code === "no_accounts_configured") return { ok: true, message: "Key is valid · no Google Ads account is connected in Windsor yet." };
  if (/api.?key|unauthori|forbidden|invalid/i.test(r.error ?? "")) return { ok: false, message: `Windsor rejected the key: ${r.error}` };
  return { ok: false, message: r.error ?? "Windsor test failed" };
}

const n = (v: unknown) => (typeof v === "number" ? v : Number(v) || 0);

/** Pull daily campaign performance for the brand's selected accounts (last 90 days, replacing that window). */
export async function pullAdPerformance(tenantId: string) {
  const key = await windsorKey(tenantId);
  const ads = await adsSettings(tenantId);
  const sel = ads.windsor ?? {};
  const result = { ok: true, rows: 0, messages: [] as string[] };
  if (!key) return { ok: false, rows: 0, messages: ["No Windsor.ai API key saved."] };
  const to = new Date();
  const from = new Date(to.getTime() - 90 * 864e5);
  const iso = (d: Date) => d.toISOString().slice(0, 10);
  for (const c of W_AD) {
    const accounts = sel[c] ?? [];
    if (!accounts.length) continue; // brand scoping: never pull unselected accounts
    const fields =
      c === "google_ads"
        ? ["account_id", "account_name", "campaign", "date", "spend", "impressions", "clicks", "conversions"]
        : ["account_id", "account_name", "campaign", "date", "spend", "impressions", "clicks", "actions_lead", "actions_offsite_conversion_fb_pixel_lead", "actions_offsite_conversion_fb_pixel_custom", "actions_onsite_conversion_lead_grouped"];
    const r = await windsorGet(key, c, fields, { from: iso(from), to: iso(to), accounts });
    if (!r.ok) {
      result.ok = false;
      result.messages.push(`${W_LABEL[c]}: ${r.error}`);
      continue;
    }
    // Aggregate to (account, campaign, date) — Windsor can return several rows per key.
    const agg = new Map<string, { account_id: string; account_name: string; campaign: string; date: string; spend: number; impressions: number; clicks: number; conversions: number }>();
    for (const row of r.rows) {
      const account_id = String(row.account_id ?? "");
      if (!accounts.includes(account_id)) continue; // defence in depth on scoping
      const k = `${account_id}|${row.campaign}|${row.date}`;
      const a = agg.get(k) ?? { account_id, account_name: String(row.account_name ?? account_id), campaign: String(row.campaign ?? "(unknown)"), date: String(row.date).slice(0, 10), spend: 0, impressions: 0, clicks: 0, conversions: 0 };
      a.spend += n(row.spend);
      a.impressions += n(row.impressions);
      a.clicks += n(row.clicks);
      // Meta: every lead-type action counts (Leads-objective campaigns often report via a custom pixel event).
      a.conversions += c === "google_ads" ? n(row.conversions) : n(row.actions_lead) + n(row.actions_offsite_conversion_fb_pixel_lead) + n(row.actions_offsite_conversion_fb_pixel_custom) + n(row.actions_onsite_conversion_lead_grouped);
      agg.set(k, a);
    }
    const platform = c === "google_ads" ? "google_ads" : "meta";
    const rows = [...agg.values()].filter((x) => /^\d{4}-\d{2}-\d{2}$/.test(x.date));
    await tx([tenantId], async (q) => {
      await q.q(`delete from ad_performance where tenant_id = $1 and platform = $2 and source = 'windsor' and date >= $3`, [tenantId, platform, iso(from)]);
      for (let i = 0; i < rows.length; i += 2000)
        await q.q(
          `insert into ad_performance (tenant_id, platform, account_id, account_name, campaign, date, spend, impressions, clicks, conversions, source)
           select $1::uuid, $2, account_id, account_name, campaign, date, spend, impressions, clicks, conversions, 'windsor'
             from jsonb_to_recordset($3::jsonb) as x(account_id text, account_name text, campaign text, date date, spend float8, impressions float8, clicks float8, conversions float8)
           on conflict (tenant_id, platform, account_id, campaign, date) do update set spend = excluded.spend, impressions = excluded.impressions,
             clicks = excluded.clicks, conversions = excluded.conversions, account_name = excluded.account_name, pulled_at = now()`,
          [tenantId, platform, JSON.stringify(rows.slice(i, i + 2000))],
        );
    });
    result.rows += rows.length;
    result.messages.push(`${W_LABEL[c]}: ${rows.length} campaign-days from ${accounts.length} account(s)`);
  }
  if (!(sel.google_ads?.length || sel.facebook?.length)) result.messages.push("No Windsor accounts selected for this brand.");
  await tx([tenantId], (q) =>
    q.q(`update tenants set settings = jsonb_set(settings, '{ads}', coalesce(settings->'ads','{}'::jsonb) || jsonb_build_object('windsor', coalesce(settings->'ads'->'windsor','{}'::jsonb) || jsonb_build_object('lastPull', $2::jsonb))) where id = $1`, [
      tenantId, JSON.stringify({ at: new Date().toISOString(), rows: result.rows, ok: result.ok, message: result.messages.join(" · ") }),
    ]),
  );
  return result;
}

/** Run a Windsor write action (REST). Returns the parsed `result`. */
export async function windsorAction(key: string, connector: WConnector, account: string, action: string, params: Record<string, unknown>) {
  let res: Response;
  try {
    res = await fetch(`${BASE}/${connector}/actions?api_key=${encodeURIComponent(key)}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ account, action, params }),
      signal: AbortSignal.timeout(180_000),
    });
  } catch (e) {
    return { ok: false as const, status: 0, error: `Couldn't reach Windsor.ai (${(e as Error).message})`, result: null };
  }
  const text = await res.text();
  let j: { result?: unknown; error?: string; detail?: unknown; message?: string } | null = null;
  try {
    j = JSON.parse(text);
  } catch {}
  if (!res.ok || !j || j.error) {
    const msg = j?.error ?? j?.message ?? (typeof j?.detail === "string" ? j.detail : null) ?? `HTTP ${res.status}`;
    return { ok: false as const, status: res.status, error: res.status === 403 ? `${msg} — enable write actions for your Windsor team.` : String(msg).slice(0, 500), result: null };
  }
  return { ok: true as const, status: res.status, error: null, result: j.result };
}
