import "server-only";
import { z } from "zod";
import type { Q } from "@/server/db";
import type { Label, MentionSource, SentimentConfig } from "./types";
import { contentHash, netOf, scrub } from "./lexicon";

/** Config (tenants.settings.sentiment), daily-row upserts, samples, and run bookkeeping. */

export const ConfigSchema = z.object({
  brandTerms: z.array(z.string().trim().min(2).max(60)).min(1, "Add at least one brand term").max(5),
  competitorTerms: z.array(z.string().trim().min(2).max(60)).max(8).default([]),
  excludeTerms: z.array(z.string().trim().min(2).max(60)).max(20).default([]),
  sources: z.object({ dataforseo: z.boolean(), apifyNews: z.boolean(), apifyReviews: z.boolean() }).default({ dataforseo: true, apifyNews: false, apifyReviews: false }),
  apify: z
    .object({
      newsActor: z.string().trim().max(120).regex(/^[\w.-]+[/~][\w.-]+$/, "Actor id like owner/actor-name").default(DEFAULT_APIFY().newsActor),
      reviewsActor: z.string().trim().max(120).regex(/^[\w.-]+[/~][\w.-]+$/, "Actor id like owner/actor-name").default(DEFAULT_APIFY().reviewsActor),
      reviewsQuery: z.string().trim().max(200).optional(),
      maxItems: z.number().int().min(10).max(500).default(100),
    })
    .default(DEFAULT_APIFY()),
  country: z.string().trim().length(2).default("IN"),
});
export type ConfigInput = z.infer<typeof ConfigSchema>;

function DEFAULT_APIFY() {
  return { newsActor: "lhotanova/google-news-scraper", reviewsActor: "compass/google-maps-reviews-scraper", maxItems: 100 };
}

type TenantRow = { name: string; is_demo: boolean; settings: Record<string, unknown> | null };

export async function getConfig(q: Q, tenantId: string): Promise<{ config: SentimentConfig; isDefault: boolean; brand: string; isDemo: boolean }> {
  const t = (await q.one<TenantRow>(`select name, is_demo, settings from tenants where id = $1`, [tenantId]))!;
  const saved = (t.settings?.sentiment ?? null) as Partial<SentimentConfig> | null;
  const parsed = saved ? ConfigSchema.safeParse(saved) : null;
  if (parsed?.success) return { config: parsed.data as SentimentConfig, isDefault: false, brand: t.name, isDemo: t.is_demo };
  const def = ConfigSchema.parse({ brandTerms: [t.name.slice(0, 60)] });
  return { config: def as SentimentConfig, isDefault: true, brand: t.name, isDemo: t.is_demo };
}

export async function saveConfig(q: Q, tenantId: string, cfg: ConfigInput) {
  await q.q(`update tenants set settings = jsonb_set(coalesce(settings, '{}'::jsonb), '{sentiment}', $2::jsonb, true) where id = $1`, [tenantId, JSON.stringify(cfg)]);
}

export type DailyRow = {
  date: string;
  source: MentionSource;
  region: string;
  positive: number;
  neutral: number;
  negative: number;
  reach?: number | null;
  themes?: { label: string; count: number }[];
};

/** Upsert daily aggregates (counts computed in code). mentions = pos + neu + neg. */
export async function upsertDaily(q: Q, tenantId: string, rows: DailyRow[]) {
  if (!rows.length) return 0;
  const recs = rows.map((r) => {
    const pos = Math.max(0, Math.round(r.positive)), neu = Math.max(0, Math.round(r.neutral)), neg = Math.max(0, Math.round(r.negative));
    const m = pos + neu + neg;
    return { d: r.date.slice(0, 10), s: r.source, g: r.region || "IN", m, p: pos, u: neu, n: neg, net: Math.round(netOf(pos, neg, m) * 100) / 100, reach: r.reach ?? null, th: r.themes ?? [] };
  });
  for (let i = 0; i < recs.length; i += 2000) {
    await q.q(
      `insert into brand_mentions_daily (tenant_id, date, source, region, mentions, positive, neutral, negative, net_sentiment, reach, top_themes, fetched_at)
       select $1, x.d, x.s, x.g, x.m, x.p, x.u, x.n, x.net, x.reach, coalesce(x.th, '[]'::jsonb), now()
         from jsonb_to_recordset($2::jsonb) as x(d date, s text, g text, m int, p int, u int, n int, net float8, reach float8, th jsonb)
       on conflict (tenant_id, source, region, date) do update set mentions = excluded.mentions, positive = excluded.positive, neutral = excluded.neutral,
         negative = excluded.negative, net_sentiment = excluded.net_sentiment, reach = excluded.reach, top_themes = excluded.top_themes, fetched_at = now()`,
      [tenantId, JSON.stringify(recs.slice(i, i + 2000))],
    );
  }
  return recs.length;
}

export type SampleIn = { date: string; source: MentionSource; region?: string; sentiment: Label; text: string; title?: string | null; url?: string | null };

/** Store a few scrubbed public snippets per day and sentiment (max `perDay` each). */
export async function insertSamples(q: Q, tenantId: string, samples: SampleIn[], perDay = 3) {
  const seen = new Map<string, number>();
  const recs: Record<string, unknown>[] = [];
  for (const s of samples) {
    if (!s.text?.trim()) continue;
    const key = `${s.date.slice(0, 10)}|${s.source}|${s.sentiment}`;
    if ((seen.get(key) ?? 0) >= perDay) continue;
    seen.set(key, (seen.get(key) ?? 0) + 1);
    let url: string | null = null, domain: string | null = null;
    if (s.url) {
      try {
        const u = new URL(s.url);
        if (u.protocol === "http:" || u.protocol === "https:") { url = u.toString().slice(0, 500); domain = u.hostname.replace(/^www\./, ""); }
      } catch {}
    }
    const text = scrub(s.text);
    recs.push({ d: s.date.slice(0, 10), s: s.source, g: s.region || "IN", l: s.sentiment, t: text, ti: s.title ? scrub(s.title, 160) : null, u: url, dm: domain, h: contentHash(`${url ?? ""}|${text}`) });
  }
  if (!recs.length) return 0;
  await q.q(
    `insert into brand_mention_samples (tenant_id, date, source, region, sentiment, text, title, url, domain, content_hash)
     select $1, x.d, x.s, x.g, x.l, x.t, x.ti, x.u, x.dm, x.h
       from jsonb_to_recordset($2::jsonb) as x(d date, s text, g text, l text, t text, ti text, u text, dm text, h text)
     on conflict (tenant_id, source, content_hash) do nothing`,
    [tenantId, JSON.stringify(recs)],
  );
  return recs.length;
}

export async function startRun(q: Q, tenantId: string, kind: "fetch" | "import" | "demo" | "recompute", source: string, notes: Record<string, unknown> = {}) {
  return (await q.one<{ id: string }>(`insert into sentiment_runs (tenant_id, kind, source, notes) values ($1,$2,$3,$4) returning id`, [tenantId, kind, source, JSON.stringify(notes)]))!.id;
}

export async function finishRun(q: Q, id: string, o: { status: "ok" | "partial" | "failed" | "skipped"; costUsd?: number; rows?: number; notes?: Record<string, unknown>; error?: string | null }) {
  await q.q(
    `update sentiment_runs set finished_at = now(), status = $2, cost_usd = $3, rows = $4, notes = notes || $5::jsonb, error = $6 where id = $1`,
    [id, o.status, o.costUsd ?? 0, o.rows ?? 0, JSON.stringify(o.notes ?? {}), o.error ?? null],
  );
}

/** Retention: samples follow the 'brand_mentions' policy if one exists, else 395 days. Aggregates are kept. */
export async function purgeSamples(q: Q, tenantId: string) {
  const p = await q.one<{ days: number }>(`select days from retention_policies where tenant_id = $1 and data_category = 'brand_mentions'`, [tenantId]);
  const days = p?.days ?? 395;
  const r = await q.q<{ n: number }>(`with d as (delete from brand_mention_samples where tenant_id = $1 and date < current_date - $2::int returning 1) select count(*)::int n from d`, [tenantId, days]);
  return { days, purged: r[0]?.n ?? 0 };
}
