import "server-only";
import { tx } from "@/server/db";
import { currencyOf } from "@/server/campaigns";
import { delta, ratio, themeOf, type LensRow } from "@/lib/measure";
import { KEY_SEP, campaignKey, type CampaignDetail } from "@/components/measure/perf/shared";
import type { Scope } from "../period";
import { emptyRow, lensRows } from "./lens";
import { reachFor, reachRows } from "./reach";
import { dailySeries } from "./summary";

/** Everything about one ad campaign in the period: what it is, how it ran, its ad sets and creatives, who it reached, what its visitors did. */
export async function campaignDetail(s: Scope, platform: string, campaign: string): Promise<CampaignDetail> {
  const currency = currencyOf(s.campaign);
  const key = campaignKey(platform, campaign);
  const f = { campaign: [key] };
  const only = { platform, campaign };
  const [tot, prev, adsets, ads, mediums, series, reach, rrows, meta] = await Promise.all([
    lensRows(s, { lens: "campaign", filters: f }),
    s.compare ? lensRows(s, { lens: "campaign", filters: f, period: s.compare }) : null,
    lensRows(s, { lens: "adset", filters: f }),
    lensRows(s, { lens: "ad", filters: f }),
    lensRows(s, { lens: "medium", filters: f }),
    dailySeries(s, s.period, only),
    reachFor(s, s.period, only),
    reachRows(s, s.period, platform, campaign),
    tx([s.tenantId], async (q) => {
      const attributes = await q.one<NonNullable<CampaignDetail["attributes"]>>(
        `select campaign_type, objective, funnel_stage, audience, audience_type, geo, theme, parse_method, to_char(first_date, 'YYYY-MM-DD') first_date, to_char(last_date, 'YYYY-MM-DD') last_date
           from dim_entity where campaign_id = $1 and level = 'campaign' and platform = $2 and campaign = $3`, [s.campaignId, platform, campaign]);
      const ents = await q.q<{ level: string; adset: string; ad: string; audience: string; audience_type: string; format: string; theme: string; n_text: string | null; n_theme: string | null }>(
        `select e.level, e.adset, e.ad, e.audience, e.audience_type, e.format, e.theme, n.narrative_text n_text, n.theme n_theme
           from dim_entity e left join narrative_map n on n.campaign_id = e.campaign_id and n.entity_key = e.entity_key
          where e.campaign_id = $1 and e.platform = $2 and e.campaign = $3 and e.level in ('adset', 'ad')`, [s.campaignId, platform, campaign]);
      const creative = await q.q<{ adset: string; ad: string; narrative: string; creative_url: string; landing_url: string; audience: string }>(
        `select adset, ad, max(narrative) narrative, max(creative_url) creative_url, max(landing_url) landing_url, max(audience) audience
           from ad_rows where tenant_id = $1 and platform = $2 and campaign = $3 and date between $4::date and $5::date group by 1, 2`, [s.tenantId, platform, campaign, s.period.from, s.period.to]);
      const ga4 = await q.q<{ ga4_campaign: string; match: string; sessions: number; engaged_sessions: number; key_events: number; users: number; engagement_seconds: number }>(
        `select ga4_campaign, match, sum(sessions)::float8 sessions, sum(engaged_sessions)::float8 engaged_sessions, sum(key_events)::float8 key_events, sum(users)::float8 users, sum(engagement_seconds)::float8 engagement_seconds
           from fact_ga4_daily where campaign_id = $1 and platform = $2 and campaign = $3 and date between $4::date and $5::date group by 1, 2 order by 3 desc`, [s.campaignId, platform, campaign, s.period.from, s.period.to]);
      const names = ga4.map((g) => g.ga4_campaign).filter(Boolean);
      const pages = names.length ? await q.q<{ landing_page: string; sessions: number; engaged_sessions: number; key_events: number }>(
        `select landing_page, sum(sessions)::float8 sessions, sum(engaged_sessions)::float8 engaged_sessions, sum(key_events)::float8 key_events
           from ga4_rows where tenant_id = $1 and campaign = any($2::text[]) and date between $3::date and $4::date group by 1 having sum(sessions) > 0 order by 2 desc limit 12`, [s.tenantId, names, s.period.from, s.period.to]) : [];
      return { attributes, ents, creative, ga4, pages };
    }),
  ]);
  const total: LensRow = tot.rows[0] ?? emptyRow(key, campaign);
  const before = prev && prev.coverage.days_with_data > 0 ? prev.rows[0] ?? null : null;
  const hasCmp = !!prev && prev.coverage.days_with_data > 0;
  const z = (x: number | undefined) => (hasCmp ? x ?? 0 : null);
  const gaps = [...tot.gaps.filter((g) => !g.includes("more campaign rows")), ...mediums.gaps.filter((g) => g.startsWith("Rows billed"))];

  const entAd = new Map(meta.ents.filter((e) => e.level === "ad").map((e) => [`${e.adset}${KEY_SEP}${e.ad}`, e]));
  const entSet = new Map(meta.ents.filter((e) => e.level === "adset").map((e) => [e.adset, e]));
  const cr = new Map(meta.creative.map((c) => [`${c.adset}${KEY_SEP}${c.ad}`, c]));
  const classified = meta.ents.some((e) => e.n_theme);
  const tail = (k: string, n: number) => k.split(KEY_SEP).slice(2, 2 + n);
  const audiences = [...new Set([...meta.ents.map((e) => e.audience), ...meta.creative.map((c) => c.audience), meta.attributes?.audience ?? ""].filter(Boolean))];
  if (!meta.attributes) gaps.push("This campaign is not in the brief's campaign list — it may have been renamed. Run Refresh data.");
  if (!classified && ads.rows.length) gaps.push("Narratives have not been classified yet — the copy shown is what the platform exposes for each ad. Open Narratives to classify them.");

  const g = meta.ga4;
  const sum = (kk: "sessions" | "engaged_sessions" | "key_events" | "users" | "engagement_seconds") => g.reduce((t, r) => t + (r[kk] ?? 0), 0);
  const matched = g.length > 0 && sum("sessions") > 0;
  if (!matched) gaps.push("No GA4 sessions could be tied to this campaign in the period — check that its links carry the campaign name in utm_campaign.");
  if (reach.value == null) gaps.push(`Reach: ${reach.note ?? "not reported for this campaign."}`);

  return {
    platform, campaign, currency, found: !!meta.attributes || tot.rows.length > 0, attributes: meta.attributes, total,
    delta: {
      spend: delta(total.spend, z(before?.spend)), impressions: delta(total.impressions, z(before?.impressions)), clicks: delta(total.clicks, z(before?.clicks)), ctr: delta(total.ctr, before?.ctr ?? null),
      conversions: delta(total.conversions, z(before?.conversions)), cpa: delta(total.cpa, before?.cpa ?? null), cpm: delta(total.cpm, before?.cpm ?? null),
    },
    daily: series.days,
    adsets: adsets.rows.map((r) => { const [adset] = tail(r.key, 1); const e = entSet.get(adset ?? ""); return { ...r, audience: e?.audience ?? "", audience_type: e?.audience_type ?? "" }; }),
    ads: ads.rows.map((r) => {
      const [adset = "", ad = ""] = tail(r.key, 2);
      const e = entAd.get(`${adset}${KEY_SEP}${ad}`), c = cr.get(`${adset}${KEY_SEP}${ad}`);
      const theme = e?.n_theme ?? "";
      return { ...r, adset, ad, narrative: e?.n_text || c?.narrative || e?.theme || "", format: e?.format ?? "", creative_url: /^https?:\/\//i.test(c?.creative_url ?? "") ? c!.creative_url : "", landing_url: c?.landing_url ?? "", theme, theme_label: theme ? themeOf(theme).label : "" };
    }),
    audience_line: audiences.slice(0, 8).join(" · "),
    mediums: mediums.rows,
    reach: { measured: { ...reach }, rows: rrows },
    ga4: {
      matched, ga4_campaigns: g.map((r) => ({ name: r.ga4_campaign, match: r.match })),
      sessions: matched ? sum("sessions") : null, engaged_sessions: matched ? sum("engaged_sessions") : null, engaged_rate: matched ? ratio(sum("engaged_sessions"), sum("sessions")) : null,
      key_events: matched ? sum("key_events") : null, users: matched ? sum("users") : null, avg_engagement_seconds: matched ? ratio(sum("engagement_seconds"), sum("sessions")) : null,
      landing_pages: meta.pages.map((p) => ({ landing_page: p.landing_page || "(not set)", sessions: p.sessions, engaged_rate: ratio(p.engaged_sessions, p.sessions), key_events: p.key_events, key_event_rate: ratio(p.key_events, p.sessions) })),
    },
    gaps: [...new Set(gaps)],
  };
}
