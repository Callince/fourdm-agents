import "server-only";
import { ConnectError } from "./google";
import { steadyFetch } from "../steady";

/**
 * Meta, without Windsor: the Graph / Marketing API with a token the marketer pastes (a Business
 * system-user token — the direct route) or one from "Continue with Facebook" (OAuth, last resort).
 * Read-only: only GET requests to list and insights endpoints.
 *
 * Rows come back in the SAME shape as Windsor's `facebook` connector (campaign, adset_name, ad_name,
 * publisher_platform, platform_position, actions_lead, …) so one normaliser serves every route.
 *
 * NOT exercised against live Meta in this build (no token was available); shapes follow the
 * published Marketing API insights reference and are unit-tested against mocked responses.
 * Graph calls are unversioned on purpose — Meta resolves them to the app's current default
 * version, so the code does not rot when a version is retired. PCM_META_GRAPH_VERSION pins one.
 */

const GRAPH = () => `https://graph.facebook.com${process.env.PCM_META_GRAPH_VERSION ? `/${process.env.PCM_META_GRAPH_VERSION}` : ""}`;

type J = Record<string, unknown>;

async function graph(token: string, path: string, params: Record<string, string> = {}, timeoutMs = 120_000): Promise<J> {
  const url = path.startsWith("https://") ? path : `${GRAPH()}/${path.replace(/^\//, "")}?${new URLSearchParams(params)}`;
  let r: Response;
  try {
    // The token travels in a header, never in the URL, so it cannot end up in a log line.
    r = await steadyFetch("Meta", url, { headers: { authorization: `Bearer ${token}` } }, { timeoutMs });
  } catch (e) {
    throw new ConnectError((e as Error).name === "TimeoutError" ? "Meta did not answer in time" : "Couldn't reach Meta", "Check the connection and try again.");
  }
  let j: J | null = null;
  try {
    j = (await r.json()) as J;
  } catch {}
  const err = j?.error as J | undefined;
  if (!r.ok || err) {
    const code = Number(err?.code);
    const msg = String(err?.message ?? `HTTP ${r.status}`).split(token).join("•••").slice(0, 300);
    if (code === 190) throw new ConnectError("Meta says this access token is invalid or has expired", "Generate a new system-user token in Business settings → Users → System users (or sign in again), then check again.", 401);
    if (code === 200 || code === 10 || code === 294) throw new ConnectError(`Meta refused: ${msg}`, "The token is missing a permission or the asset isn't assigned to it. It needs ads_read for ad accounts and pages_read_engagement + read_insights for Pages.", 403);
    if (code === 17 || code === 4 || code === 80000 || code === 80004) throw new ConnectError("Meta is rate-limiting this ad account", "Wait a few minutes and check again.", 429);
    throw new ConnectError(`Meta: ${msg}`, undefined, r.status);
  }
  return j ?? {};
}

async function paged(token: string, path: string, params: Record<string, string>, maxPages = 200): Promise<{ rows: J[]; truncated: boolean }> {
  const rows: J[] = [];
  let next: string | null = null;
  for (let i = 0; i < maxPages; i++) {
    const j: J = next ? await graph(token, next) : await graph(token, path, params);
    rows.push(...((j.data as J[] | undefined) ?? []));
    next = ((j.paging as J | undefined)?.next as string | undefined) ?? null;
    if (!next) return { rows, truncated: false };
  }
  return { rows, truncated: true };
}

export type MAccount = { id: string; name: string; connector?: string; status?: string; currency?: string };

/** Who the token is — also the cheapest validity check. */
export async function metaWhoAmI(token: string): Promise<{ id: string; name: string }> {
  const j = await graph(token, "me", { fields: "id,name" }, 30_000);
  return { id: String(j.id ?? ""), name: String(j.name ?? "") };
}

export async function metaListAdAccounts(token: string): Promise<MAccount[]> {
  const { rows } = await paged(token, "me/adaccounts", { fields: "account_id,name,account_status,currency", limit: "200" }, 10);
  return rows.map((a) => ({ id: String(a.account_id ?? String(a.id ?? "").replace(/^act_/, "")), name: String(a.name ?? a.account_id ?? ""), status: Number(a.account_status) === 1 ? "active" : "inactive", currency: String(a.currency ?? "") })).filter((a) => a.id);
}

/** Pages the token manages, plus the Instagram professional account linked to each. */
export async function metaListPages(token: string): Promise<MAccount[]> {
  const { rows } = await paged(token, "me/accounts", { fields: "id,name,instagram_business_account{id,username}", limit: "200" }, 10);
  const out: MAccount[] = [];
  for (const p of rows) {
    out.push({ id: String(p.id), name: String(p.name ?? p.id), connector: "facebook_organic" });
    const ig = p.instagram_business_account as J | undefined;
    if (ig?.id) out.push({ id: String(ig.id), name: `@${String(ig.username ?? ig.id)}`, connector: "instagram" });
  }
  return out;
}

/** Flatten Meta's `actions` / `action_values` arrays into Windsor-style columns. */
export function flattenActions(row: J): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [src, prefix] of [["actions", "actions_"], ["action_values", "action_values_"]] as const)
    for (const a of (row[src] as J[] | undefined) ?? []) {
      const k = prefix + String(a.action_type ?? "").replace(/[^a-z0-9]+/gi, "_").toLowerCase();
      out[k] = (Number(out[k]) || 0) + (Number(a.value) || 0);
    }
  return out;
}

export type InsightOpts = { from: string; to: string; level?: "ad" | "campaign"; placements?: boolean; light?: boolean };

/** Daily insights for one ad account, Windsor-shaped. */
export async function metaInsights(token: string, accountId: string, o: InsightOpts): Promise<{ rows: Record<string, unknown>[]; truncated: boolean }> {
  const level = o.level ?? "ad";
  const fields = o.light
    ? ["campaign_name", "spend", "impressions", "clicks"]
    : ["campaign_name", "objective", ...(level === "ad" ? ["adset_name", "ad_name"] : []), "spend", "impressions", "reach", "clicks", "inline_link_clicks", "actions", "action_values"];
  const params: Record<string, string> = {
    level, fields: fields.join(","), time_range: JSON.stringify({ since: o.from, until: o.to }), time_increment: "1", limit: "500",
  };
  if (o.placements) params.breakdowns = "publisher_platform,platform_position";
  const { rows, truncated } = await paged(token, `act_${accountId.replace(/^act_/, "")}/insights`, params, 400);
  return {
    truncated,
    rows: rows.map((r) => {
      const a = flattenActions(r);
      return {
        account_id: accountId.replace(/^act_/, ""), campaign: r.campaign_name, campaign_objective: r.objective, adset_name: r.adset_name, ad_name: r.ad_name,
        publisher_platform: r.publisher_platform, platform_position: r.platform_position, date: r.date_start,
        spend: Number(r.spend ?? 0), impressions: Number(r.impressions ?? 0), reach: Number(r.reach ?? 0), clicks: Number(r.clicks ?? 0),
        ...(o.light ? {} : { link_clicks: Number(r.inline_link_clicks ?? 0) }),
        ...a,
      };
    }),
  };
}

/** Creative copy + ad set targeting per ad (for the narrative and audience columns). */
export async function metaCreatives(token: string, accountId: string): Promise<Record<string, unknown>[]> {
  const { rows } = await paged(token, `act_${accountId.replace(/^act_/, "")}/ads`, { fields: "name,campaign{name},adset{name,targeting},creative{title,body}", limit: "200" }, 40);
  return rows.map((r) => ({
    account_id: accountId.replace(/^act_/, ""), campaign: (r.campaign as J | undefined)?.name, adset_name: (r.adset as J | undefined)?.name, ad_name: r.name,
    title: (r.creative as J | undefined)?.title, body: (r.creative as J | undefined)?.body, adset_targeting: (r.adset as J | undefined)?.targeting,
  }));
}

/** Daily organic numbers for a Page or an Instagram account, in the Windsor field names. */
export async function metaOrganic(token: string, account: MAccount, from: string, to: string): Promise<Record<string, unknown>[]> {
  const since = String(Math.floor(new Date(`${from}T00:00:00Z`).getTime() / 1000));
  const until = String(Math.floor(new Date(`${to}T00:00:00Z`).getTime() / 1000) + 86400);
  const byDate = new Map<string, Record<string, unknown>>();
  const put = (date: string, k: string, v: unknown) => {
    const row = byDate.get(date) ?? { account_id: account.id, account_name: account.name, date };
    row[k] = Number(v) || 0;
    byDate.set(date, row);
  };
  if (account.connector === "instagram") {
    const j = await graph(token, `${account.id}/insights`, { metric: "reach,follower_count", period: "day", since, until });
    for (const m of (j.data as J[] | undefined) ?? [])
      for (const v of (m.values as J[] | undefined) ?? []) put(String(v.end_time ?? "").slice(0, 10), m.name === "follower_count" ? "follower_count_1d" : "reach", v.value);
    return [...byDate.values()];
  }
  // Page insights need the Page's own token.
  const page = await graph(token, account.id, { fields: "access_token" }, 30_000);
  const pt = typeof page.access_token === "string" ? page.access_token : token;
  const j = await graph(pt, `${account.id}/insights`, { metric: "page_impressions_unique,page_post_engagements,page_views_total,page_follows", period: "day", since, until });
  for (const m of (j.data as J[] | undefined) ?? [])
    for (const v of (m.values as J[] | undefined) ?? []) put(String(v.end_time ?? "").slice(0, 10), String(m.name), v.value);
  return [...byDate.values()];
}
