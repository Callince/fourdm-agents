import "server-only";
import { tx } from "../../db";
import { isBadField, metaReachFloor, wAds } from "../ads";
import { metaMedium, metaStandardLeads } from "../adnorm";
import type { CatalogItem, Route } from "../catalog";
import type { Access } from "../creds";
import { eachChunk, type Ledger } from "../pull";
import { insertChunks, type Connection } from "../store";
import { fmt, list, monthStart, mutex, nnum, num, OURS, present, Refused, refusal, scoped, txt, type Log, type Raw, type Win } from "./common";

/**
 * ad_demo — paid delivery by who saw it. MONTH grain, ONE dimension per row (never two crossed, except the platform's
 * own age × gender cell, stored as dim `age_gender`, value "25-34|female").
 *
 * Each month is asked WITHOUT a date dimension, so `reach` is the platform's own de-duplicated figure for that month
 * and that value of the dimension — it is not additive across months, values or campaigns.
 *
 * FIELD NAMES. Confirmed (measured live by the sibling Campaign Manager, in ads.W_META_ADS / W_GADS_*): every metric
 * below, `campaign`, Meta `publisher_platform` + `platform_position`. BEST-EFFORT (Windsor's naming, never pulled from
 * this app): Meta `age`, `gender`, `region`, `country`, `impression_device` / `device_platform`; Google Ads
 * `age_range`, `gender`, `device`, the geo fields; everything for LinkedIn. So every dimension is its own call that is
 * allowed to be refused: the candidates are tried in order, first by campaign and then for the whole account, and a
 * dimension nothing serves becomes a gap line in the pull's messages — never a failed pull, never a zero.
 */

export type AdDemoRow = { platform: string; account_id: string; campaign: string; month: string; dim: string; val: string; spend: number; impressions: number; reach: number | null; clicks: number; conversions: number; leads: number; revenue: number };
type Dim = { dim: string; label: string; /** candidate field sets, tried in order */ fields: string[][]; val: (r: Raw, f: string[]) => string };

const lower = (r: Raw, f: string[]) => txt(r[f[0]], 120).toLowerCase();
const asIs = (r: Raw, f: string[]) => txt(r[f[0]], 120);
/** Google's enum spellings → the plain ones Meta uses, so the two platforms line up: AGE_RANGE_25_34 → 25-34. */
export function ageValue(v: unknown): string {
  const t = txt(v, 60);
  const m = t.toUpperCase().match(/^AGE_RANGE_(\d+)_(\d+|UP)$/);
  if (m) return m[2] === "UP" ? `${m[1]}+` : `${m[1]}-${m[2]}`;
  return /undetermined|unknown|unspecified/i.test(t) ? "unknown" : t;
}
export const genderValue = (v: unknown) => {
  const t = txt(v, 40).toLowerCase();
  return /undetermined|unknown|unspecified/.test(t) ? "unknown" : t;
};

const META_METRICS = ["spend", "impressions", "reach", "clicks", "actions_lead", "actions_offsite_conversion_fb_pixel_lead", "actions_onsite_conversion_lead_grouped", "actions_offsite_conversion_fb_pixel_purchase", "action_values_purchase"];
const GOOGLE_METRICS = ["spend", "impressions", "clicks", "conversions", "conversion_value"];
const GENERIC_METRICS = ["spend", "impressions", "clicks", "conversions"];

export const AD_DEMO_DIMS: Record<string, { name: string; metrics: string[]; dims: Dim[] }> = {
  meta: {
    name: "Meta", metrics: META_METRICS,
    dims: [
      { dim: "age", label: "age", fields: [["age"]], val: (r, f) => ageValue(r[f[0]]) },
      { dim: "gender", label: "gender", fields: [["gender"]], val: (r, f) => genderValue(r[f[0]]) },
      { dim: "age_gender", label: "age × gender", fields: [["age", "gender"]], val: (r, f) => `${ageValue(r[f[0]])}|${genderValue(r[f[1]])}` },
      { dim: "region", label: "region", fields: [["region"]], val: asIs },
      { dim: "country", label: "country", fields: [["country"]], val: asIs },
      { dim: "device", label: "impression device", fields: [["impression_device"], ["device_platform"]], val: lower },
      { dim: "placement", label: "placement", fields: [["publisher_platform", "platform_position"]], val: (r, f) => metaMedium(r[f[0]], r[f[1]]) },
    ],
  },
  google_ads: {
    name: "Google Ads", metrics: GOOGLE_METRICS,
    dims: [
      { dim: "age", label: "age range", fields: [["age_range"], ["ad_group_criterion_age_range_type"]], val: (r, f) => ageValue(r[f[0]]) },
      { dim: "gender", label: "gender", fields: [["gender"], ["ad_group_criterion_gender_type"]], val: (r, f) => genderValue(r[f[0]]) },
      { dim: "device", label: "device", fields: [["device"]], val: lower },
      { dim: "region", label: "region", fields: [["geo_target_region"], ["region"]], val: asIs },
      { dim: "country", label: "country", fields: [["user_location_country"], ["country"]], val: asIs },
    ],
  },
  // LinkedIn reports no age or gender. Its member geography is asked for on a best-effort basis.
  linkedin: {
    name: "LinkedIn", metrics: GENERIC_METRICS,
    dims: [
      { dim: "country", label: "member country", fields: [["member_country"]], val: asIs },
      { dim: "region", label: "member region", fields: [["member_region"]], val: asIs },
    ],
  },
};

/** One row per account × campaign × value. Additive metrics are summed; reach is never summed (the largest figure is kept). Pure — exported for the tests. */
export function normalizeAdDemo(platform: string, rows: Raw[], accounts: string[], month: string, d: Pick<Dim, "dim" | "val">, fields: string[], byCampaign: boolean): AdDemoRow[] {
  const by = new Map<string, AdDemoRow>();
  for (const r of scoped(rows, accounts)) {
    if (!fields.every((f) => present(r, f))) continue;
    const val = d.val(r, fields);
    if (!val) continue;
    const meta = platform === "meta";
    const leads = meta ? metaStandardLeads(r) : num(r.conversions);
    const purchases = meta ? num(r.actions_offsite_conversion_fb_pixel_purchase) : 0;
    const row: AdDemoRow = {
      platform, account_id: txt(r.account_id, 80), campaign: byCampaign ? txt(r.campaign, 500) || "(no campaign name)" : "", month, dim: d.dim, val,
      spend: num(r.spend), impressions: num(r.impressions), reach: nnum(r.reach), clicks: num(r.clicks),
      conversions: meta ? leads + purchases : num(r.conversions), leads, revenue: num(meta ? r.action_values_purchase : r.conversion_value),
    };
    const k = [row.account_id, row.campaign, row.val].join("\u0001");
    const a = by.get(k);
    if (!a) by.set(k, row);
    else {
      a.spend += row.spend; a.impressions += row.impressions; a.clicks += row.clicks; a.conversions += row.conversions; a.leads += row.leads; a.revenue += row.revenue;
      a.reach = a.reach == null ? row.reach : row.reach == null ? a.reach : Math.max(a.reach, row.reach);
    }
  }
  return [...by.values()];
}

/** Replace one platform × dimension × month. Only rows this app pulled are replaced. */
export async function replaceAdDemo(tenantId: string, source: Route, platform: string, dim: string, month: string, rows: AdDemoRow[]) {
  await tx([tenantId], async (q) => {
    await q.q(`delete from ad_demo where tenant_id = $1 and source in ${OURS} and platform = $2 and dim = $3 and month = $4::date`, [tenantId, platform, dim, month]);
    await insertChunks(q,
      `insert into ad_demo (tenant_id, source, platform, account_id, campaign, month, dim, val, spend, impressions, reach, clicks, conversions, leads, revenue)
       select $1::uuid, $2, platform, account_id, campaign, month, dim, val, spend, impressions, reach, clicks, conversions, leads, revenue
         from jsonb_to_recordset($3::jsonb) as x(platform text, account_id text, campaign text, month date, dim text, val text, spend float8, impressions float8, reach float8, clicks float8, conversions float8, leads float8, revenue float8)`,
      [tenantId, source], rows);
  });
}

export async function pullAdDemo(tenantId: string, conn: Connection, item: CatalogItem, access: Access, months: Win[], log: Log, led?: Ledger): Promise<{ rows: number; notes: string[]; dims: string[] }> {
  const connector = item.windsor[0];
  const platform = item.platform ?? connector;
  const spec = AD_DEMO_DIMS[platform];
  const notes: string[] = [];
  if (!spec || !months.length) return { rows: 0, notes, dims: [] };
  const sel = conn.accounts.map((a) => a.id);
  let rows = 0;
  const got: string[] = [];
  let stop = false;

  for (const d of spec.dims) {
    if (stop) break;
    let use: { fields: string[]; byCampaign: boolean } | null = null;
    let refused: string | null = null;
    let noReach = false;
    const lock = mutex();

    const ask = async (c: Win, fields: string[], byCampaign: boolean): Promise<Raw[]> => {
      const known = fields.find((f) => isBadField(connector, f));
      if (known) throw new Refused(`Windsor does not recognise the field ${known}`);
      // Meta gives no reach with breakdowns for a period starting more than 13 months back, and rejects the whole request.
      const old = platform === "meta" && c.from < metaReachFloor();
      if (old) noReach = true;
      const metrics = spec.metrics.filter((m) => !(old && m === "reach"));
      const r = await wAds(access, item, connector, ["account_id", ...(byCampaign ? ["campaign"] : []), ...fields, ...metrics], conn.accounts, { from: c.from, to: c.to, timeoutMs: 300_000 });
      const gone = fields.find((f) => isBadField(connector, f));
      if (gone) throw new Refused(`Windsor does not recognise the field ${gone}`);
      if (byCampaign && isBadField(connector, "campaign")) throw new Refused("Windsor does not recognise the field campaign");
      if (r.rows.length && !r.rows.some((x) => fields.every((f) => present(x, f)))) throw new Refused(`the answer carried no ${fields.join(" / ")} value`);
      return r.rows;
    };

    /** Find the field set and level the connector serves, on the month in hand. Sets `use` (and returns that month's rows) or `refused`. */
    const settle = async (c: Win): Promise<Raw[] | null> => {
      let last = "", byCampaignWhy = "";
      // By campaign first; the whole account only when the connector refuses the campaign breakdown.
      for (const byCampaign of [true, false])
        for (const fields of d.fields) {
          try {
            const raw = await ask(c, fields, byCampaign);
            use = { fields, byCampaign };
            if (!byCampaign) notes.push(`${spec.name} ${d.label} breakdown is stored for the whole account (campaign ''): the connector refused it by campaign (${byCampaignWhy.slice(0, 160)})`);
            return raw;
          } catch (e) {
            const r = refusal(e);
            if (!r) throw e;
            last = r;
            if (byCampaign) byCampaignWhy = r;
          }
        }
      refused = last || "no answer";
      notes.push(`${spec.name} ${d.label} breakdown not available from this connector: ${refused.slice(0, 220)}`);
      log(`${item.label} (who saw it): ${d.label} is not available — ${refused.slice(0, 160)}`);
      return null;
    };

    const one = async (c: Win): Promise<number> => {
      let raw: Raw[] | null = null;
      // The first month to arrive settles which field the connector serves; the months running beside it wait for that.
      if (!use && !refused) raw = await lock(async () => (use || refused ? null : settle(c)));
      if (refused) return 0;
      const u = use as { fields: string[]; byCampaign: boolean } | null;
      if (!u) return 0;
      if (!raw) raw = await ask(c, u.fields, u.byCampaign);
      const month = monthStart(c.from);
      const nrm = normalizeAdDemo(platform, raw, sel, month, d, u.fields, u.byCampaign);
      await replaceAdDemo(tenantId, conn.route, platform, d.dim, month, nrm);
      return nrm.length;
    };

    const r = await eachChunk(`ads:${platform}:demo:${d.dim}`, months, `${item.label} (by ${d.label}, monthly)`, log, one, 2, led);
    const failures = r.failures;
    rows += r.rows;
    if (!refused && r.rows > 0) got.push(d.label);
    if (failures.length) notes.push(`${spec.name} ${d.label} breakdown could not be read for ${failures.length} month(s) (${failures[0].split(": ").slice(1).join(": ").slice(0, 160)}) — it is missing there, not zero, and is fetched again with the next pull`);
    if (noReach) notes.push(`${spec.name} does not report reach with breakdowns more than 13 months back: the breakdown rows of those months carry no reach`);
    // A credential or account failure will not fix itself on the next dimension.
    if (failures.some((f) => /rejected|no access|isn't attached|no longer has/i.test(f))) stop = true;
  }
  if (rows) log(`${item.label} (who saw it): ${fmt(rows)} monthly rows by ${list(got)}`);
  return { rows, notes: [...new Set(notes)], dims: got };
}
