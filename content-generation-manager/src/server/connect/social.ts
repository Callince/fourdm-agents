import "server-only";
import { tx } from "../db";
import { listConnections } from "./store";
import { serviceKey } from "../llm";
import { windsorGet } from "./windsor";

/**
 * The brand's own social accounts, read through Windsor.ai only — the platform never scrapes a brand's own accounts
 * (Apify is used only for other people's public content). Field names were read from Windsor's public field lists
 * (connectors.windsor.ai/<connector>/fields) on 2026-12-05; a field Windsor no longer knows is dropped by windsorGet
 * and that metric stays null (not measured), never 0.
 */
export const SOCIAL: Record<string, { label: string; fields: Record<string, string> }> = {
  facebook_organic: { label: "Facebook", fields: { followers: "page_follows", impressions: "page_impressions", reach: "page_impressions_unique", impressions_organic: "page_impressions_organic", impressions_paid: "page_impressions_paid", reach_organic: "page_impressions_organic_unique", reach_paid: "page_impressions_paid_unique", engagements: "page_post_engagements", video_views: "page_video_views", profile_views: "page_views_total" } },
  instagram: { label: "Instagram", fields: { followers: "followers_count", reach: "reach", impressions: "views", engagements: "accounts_engaged", profile_views: "profile_views" } },
  youtube: { label: "YouTube", fields: { video_views: "views", watch_minutes: "estimated_minutes_watched", engagements: "likes", followers: "subscriber_count" } },
  linkedin_organic: { label: "LinkedIn", fields: { followers: "organization_follower_count", impressions: "account_analytics_impression_count", engagements: "account_analytics_total_engagements", profile_views: "all_page_views" } },
  tiktok_organic: { label: "TikTok", fields: { followers: "followers_count", video_views: "video_views", engagements: "likes", profile_views: "profile_views" } },
};
const METRICS = ["followers", "impressions", "reach", "impressions_organic", "impressions_paid", "reach_organic", "reach_paid", "engagements", "video_views", "profile_views", "watch_minutes"] as const;
const iso = (t: number) => new Date(t).toISOString().slice(0, 10);
const n = (v: unknown) => (v == null || v === "" ? null : Number.isFinite(Number(v)) ? Number(v) : null);

/** Normalise Windsor rows of one connector to social_daily rows (only the selected accounts are kept). */
export function normalizeSocial(platform: string, rows: Record<string, unknown>[], accounts: { id: string; name: string }[]) {
  const spec = SOCIAL[platform];
  const keep = new Map(accounts.map((a) => [String(a.id), a.name]));
  const out: Record<string, unknown>[] = [];
  for (const r of rows) {
    const id = String(r.account_id ?? r.channel_id ?? "").trim();
    const date = String(r.date ?? "").slice(0, 10);
    if (!keep.has(id) || !/^\d{4}-\d{2}-\d{2}$/.test(date)) continue;
    const row: Record<string, unknown> = { platform, account_id: id, account_name: String(r.account_name ?? r.page_name ?? r.channel_title ?? keep.get(id) ?? id).slice(0, 200), date };
    for (const m of METRICS) row[m] = spec.fields[m] ? n(r[spec.fields[m]]) : null;
    out.push(row);
  }
  return out;
}

/**
 * Pull every connected, ready social account of a brand for the last `days` days and upsert them. Network outside
 * the transaction; one Windsor call per platform. Returns what was stored and why anything was not.
 */
export async function pullSocial(tenantId: string, days = 90): Promise<{ rows: number; messages: string[] }> {
  const conns = (await listConnections(tenantId)).filter((c) => c.status === "ready" && c.key in SOCIAL && c.route === "windsor" && c.accounts?.length);
  if (!conns.length) return { rows: 0, messages: [] };
  const key = await serviceKey(tenantId, "windsor");
  if (!key) return { rows: 0, messages: ["No Windsor.ai key — the social accounts were not read."] };
  const to = iso(Date.now() - 864e5), from = iso(Date.now() - days * 864e5);
  let total = 0;
  const messages: string[] = [];
  for (const c of conns) {
    const spec = SOCIAL[c.key];
    const fields = ["account_id", "account_name", "date", ...new Set(Object.values(spec.fields))];
    const r = await windsorGet(key, c.key, fields, { from, to, accounts: c.accounts.map((a) => a.id), timeoutMs: 180_000 });
    if (!r.ok) { messages.push(`${spec.label}: not read — ${r.error ?? r.code ?? "Windsor.ai did not answer"}`); continue; }
    const rows = normalizeSocial(c.key, r.rows as Record<string, unknown>[], c.accounts.map((a) => ({ id: a.id, name: a.name })));
    await tx([tenantId], async (q) => {
      for (let i = 0; i < rows.length; i += 500)
        await q.q(`insert into social_daily (tenant_id, platform, account_id, account_name, date, followers, impressions, reach, impressions_organic, impressions_paid, reach_organic, reach_paid, engagements, video_views, profile_views, watch_minutes)
          select $1, x.platform, x.account_id, x.account_name, x.date, x.followers, x.impressions, x.reach, x.impressions_organic, x.impressions_paid, x.reach_organic, x.reach_paid, x.engagements, x.video_views, x.profile_views, x.watch_minutes
            from jsonb_to_recordset($2::jsonb) as x(platform text, account_id text, account_name text, date date, followers float8, impressions float8, reach float8, impressions_organic float8, impressions_paid float8, reach_organic float8, reach_paid float8, engagements float8, video_views float8, profile_views float8, watch_minutes float8)
          on conflict (tenant_id, platform, account_id, date) do update set account_name = excluded.account_name, followers = excluded.followers, impressions = excluded.impressions, reach = excluded.reach,
            impressions_organic = excluded.impressions_organic, impressions_paid = excluded.impressions_paid, reach_organic = excluded.reach_organic, reach_paid = excluded.reach_paid,
            engagements = excluded.engagements, video_views = excluded.video_views, profile_views = excluded.profile_views, watch_minutes = excluded.watch_minutes, pulled_at = now()`,
          [tenantId, JSON.stringify(rows.slice(i, i + 500))]);
    });
    total += rows.length;
    const dropped = r.dropped.length ? ` (Windsor did not recognise ${r.dropped.join(", ")} — those metrics are not measured)` : "";
    messages.push(`${spec.label}: ${rows.length} day-rows for ${c.accounts.map((a) => a.name).join(", ")}, ${from} → ${to}${dropped}`);
  }
  return { rows: total, messages };
}

/**
 * The brand's owned social presence for the agents: per platform and account, the latest follower figure, and
 * 30-day sums of reach, engagements and video views. Unreported metrics are null.
 *  - reach_30d is the SUM OF DAILY unique reach (people reached on several days count once per day), and it is the
 *    TOTAL including paid / boosted reach unless the organic split is reported.
 *  - impressions_organic_30d / impressions_paid_30d and paid_share_30d (paid ÷ (organic + paid) impressions) say how
 *    much of the reach was bought; null when the platform does not report the split.
 */
export async function socialSummary(tenantId: string) {
  return tx([tenantId], (q) => q.q<{ platform: string; account_id: string; account_name: string; days: number; last_date: string; followers: number | null; reach_30d: number | null; impressions_30d: number | null; engagements_30d: number | null; video_views_30d: number | null; watch_minutes_30d: number | null; impressions_organic_30d: number | null; impressions_paid_30d: number | null; reach_organic_30d: number | null; reach_paid_30d: number | null; paid_share_30d: number | null; reach_basis: string }>(
    `with m as (select platform, account_id, max(date) d from social_daily where tenant_id = $1 group by 1, 2)
     select s.platform, s.account_id, max(s.account_name) account_name, count(*)::int days, to_char(m.d, 'YYYY-MM-DD') last_date,
            (array_agg(s.followers order by s.date desc) filter (where s.followers is not null))[1] followers,
            sum(s.reach) filter (where s.date > m.d - 30) reach_30d, sum(s.impressions) filter (where s.date > m.d - 30) impressions_30d,
            sum(s.engagements) filter (where s.date > m.d - 30) engagements_30d, sum(s.video_views) filter (where s.date > m.d - 30) video_views_30d,
            sum(s.watch_minutes) filter (where s.date > m.d - 30) watch_minutes_30d,
            sum(s.impressions_organic) filter (where s.date > m.d - 30) impressions_organic_30d, sum(s.impressions_paid) filter (where s.date > m.d - 30) impressions_paid_30d,
            sum(s.reach_organic) filter (where s.date > m.d - 30) reach_organic_30d, sum(s.reach_paid) filter (where s.date > m.d - 30) reach_paid_30d,
            (sum(s.impressions_paid) filter (where s.date > m.d - 30)) / nullif(coalesce(sum(s.impressions_paid) filter (where s.date > m.d - 30), 0) + coalesce(sum(s.impressions_organic) filter (where s.date > m.d - 30), 0), 0) paid_share_30d,
            case when count(s.reach_organic) filter (where s.date > m.d - 30) > 0 then 'organic split reported; reach_30d is the total incl. paid, summed over days'
                 else 'total (incl. paid), summed daily unique reach — the organic / paid split is not reported' end reach_basis
       from social_daily s join m on m.platform = s.platform and m.account_id = s.account_id
      where s.tenant_id = $1 group by s.platform, s.account_id, m.d order by s.platform, s.account_id`, [tenantId]));
}
