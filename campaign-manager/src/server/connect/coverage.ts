import "server-only";
import fs from "node:fs";
import path from "node:path";
import { DATA_DIR, sys, tx } from "../db";
import { NOT_BROKEN_DOWN } from "./reconcile";
import { listConnections } from "./store";

/**
 * The data check: what is stored for a brand, platform by platform, and how far it can be trusted to match the
 * platform's own console — the totals to compare, the share that arrived only as a platform total ("not broken
 * down"), the days inside the stored range that hold nothing, and the periods still owed.
 *
 * Shown in the past-campaign document, and written to data/coverage.json after every pull so it can be read
 * without opening the database.
 */
export type AdCheck = {
  platform: string; from: string | null; to: string | null; days: number; empty_days: number;
  spend: number; impressions: number; clicks: number; clicks_all: number; leads: number;
  /** Share of each total that the platform reported only at campaign level (0–1). */
  not_broken_down: { spend: number; impressions: number; clicks: number; leads: number };
  reconciled_days: number;
};
export type DataCheck = { ads: AdCheck[]; owed: { source: string; periods: number; oldest: string; newest: string; why: string }[]; unreconciled: string[]; monthly: { platform: string; month: string; spend: number; impressions: number; clicks: number; clicks_all: number; leads: number }[] };

const share = (part: number, whole: number) => (whole > 0 ? Math.min(1, Math.max(0, part / whole)) : 0);

export async function dataCheck(tenantId: string, includeDemo = false): Promise<DataCheck> {
  const filter = includeDemo ? "" : `and source <> 'demo'`;
  const { ads, monthly } = await tx([tenantId], async (q) => {
    const ads = await q.q<Record<string, string | number | null>>(
      `select platform, to_char(min(date),'YYYY-MM-DD') "from", to_char(max(date),'YYYY-MM-DD') "to", count(distinct date)::int days, (max(date) - min(date) + 1)::int span,
              sum(spend)::float8 spend, sum(impressions)::float8 impressions, sum(clicks)::float8 clicks, sum(greatest(clicks_all, clicks))::float8 clicks_all, sum(leads)::float8 leads,
              coalesce(sum(spend) filter (where ad = $2), 0)::float8 nb_spend, coalesce(sum(impressions) filter (where ad = $2), 0)::float8 nb_impressions,
              coalesce(sum(clicks) filter (where ad = $2), 0)::float8 nb_clicks, coalesce(sum(leads) filter (where ad = $2), 0)::float8 nb_leads
         from ad_rows where tenant_id = $1 ${filter} group by 1 order by 6 desc`, [tenantId, NOT_BROKEN_DOWN]);
    const monthly = await q.q<DataCheck["monthly"][number]>(
      `select platform, to_char(date_trunc('month', date),'YYYY-MM') "month", sum(spend)::float8 spend, sum(impressions)::float8 impressions, sum(clicks)::float8 clicks,
              sum(greatest(clicks_all, clicks))::float8 clicks_all, sum(leads)::float8 leads
         from ad_rows where tenant_id = $1 ${filter} group by 1, 2 order by 1, 2`, [tenantId]);
    return { ads, monthly };
  });
  const conns = await listConnections(tenantId).catch(() => []);
  const owed: DataCheck["owed"] = [];
  const unreconciled: string[] = [];
  const reconDays = new Map<string, number>();
  for (const c of conns) {
    const gaps = c.config?.gaps ?? [];
    if (gaps.length) owed.push({ source: c.key, periods: gaps.length, oldest: gaps.map((g) => g.from).sort()[0], newest: gaps.map((g) => g.to).sort().reverse()[0], why: gaps[0].why });
    const kinds = c.config?.covered?.kinds ?? {};
    if (c.status === "ready" && !Object.keys(kinds).length) unreconciled.push(c.key);
    for (const [k, spans] of Object.entries(kinds)) {
      const d = (spans ?? []).reduce((n, s) => n + Math.round((Date.parse(s[1]) - Date.parse(s[0])) / 864e5) + 1, 0);
      const plat = k === "ads:meta" ? "meta" : k === "ads:google" ? "google_ads" : k.startsWith("ads:") ? k.slice(4) : k;
      reconDays.set(plat, (reconDays.get(plat) ?? 0) + d);
    }
  }
  return {
    ads: ads.map((r) => ({
      platform: String(r.platform), from: r.from as string | null, to: r.to as string | null, days: Number(r.days), empty_days: Math.max(0, Number(r.span) - Number(r.days)),
      spend: Number(r.spend), impressions: Number(r.impressions), clicks: Number(r.clicks), clicks_all: Number(r.clicks_all), leads: Number(r.leads),
      not_broken_down: { spend: share(Number(r.nb_spend), Number(r.spend)), impressions: share(Number(r.nb_impressions), Number(r.impressions)), clicks: share(Number(r.nb_clicks), Number(r.clicks)), leads: share(Number(r.nb_leads), Number(r.leads)) },
      reconciled_days: reconDays.get(String(r.platform)) ?? 0,
    })),
    owed, unreconciled, monthly,
  };
}

/** Every real brand's data check in one file: data/coverage.json. Never throws. */
export async function writeCoverage(): Promise<void> {
  try {
    const tenants = await sys<{ id: string; name: string }>(`select id, name from tenants where not is_demo`);
    const out: Record<string, unknown> = { at: new Date().toISOString() };
    for (const t of tenants) {
      const conns = await listConnections(t.id).catch(() => []);
      out[t.id.slice(0, 8)] = {
        brand: t.name, check: await dataCheck(t.id),
        connections: conns.map((c) => ({ key: c.key, route: c.route, status: c.status, accounts: c.accounts.length, last_pull: c.config?.last_pull ? { at: c.config.last_pull.at, ok: c.config.last_pull.ok, rows: c.config.last_pull.rows, from: c.config.last_pull.from, to: c.config.last_pull.to } : null, owed: c.config?.gaps ?? [], covered: c.config?.covered ?? null, recon: c.config?.recon ?? null })),
      };
    }
    fs.writeFileSync(path.join(DATA_DIR, "coverage.json.tmp"), JSON.stringify(out, null, 1));
    fs.renameSync(path.join(DATA_DIR, "coverage.json.tmp"), path.join(DATA_DIR, "coverage.json"));
  } catch (e) {
    console.error("[connect] coverage file:", (e as Error).message);
  }
}
