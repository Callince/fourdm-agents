import "server-only";
import { tx } from "@/server/db";
import { rng } from "./stats";
import { effectiveConfig } from "./config";
import { loadInputs } from "./data";
import { attributionWeights } from "./engine";
import { addWeeks, weekAxis } from "./visibility";

/**
 * Demo visibility (source = 'demo', always badged "Demo visibility data (synthetic)").
 *
 * For the demo brand only: 52 weeks × tracked topics × demo regions of a synthetic market-visibility series with a
 * PLANTED, noisy relationship to the brand's actual weekly closed deals: visibility in week w carries the
 * (standardised) closed deals of week w + lag, plus a festive-season swell, a slow drift and Gaussian noise.
 * The strength varies by region and topic (some cells carry no signal) so the heatmap and region grid are
 * informative — and so the engine has something real to recover. Nothing here is presented as market data.
 */

export const DEMO_LAG_WEEKS = 5;

export async function seedDemoVisibility(tenantId: string, opts: { lag?: number; seed?: number; weeks?: number } = {}) {
  const lag = opts.lag ?? DEMO_LAG_WEEKS;
  const nWeeks = opts.weeks ?? 52;
  const rand = rng(opts.seed ?? 4242);
  const gauss = () => {
    const u = Math.max(1e-12, rand()), v = rand();
    return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
  };

  const { cfg, inputs } = await tx([tenantId], async (q) => {
    const cfg = await effectiveConfig(q, tenantId);
    if (!cfg.isDemo) throw new Error("Synthetic visibility can only be written to the demo brand");
    return { cfg, inputs: await loadInputs(q, tenantId, cfg) };
  });

  const topics = Object.keys(cfg.topics);
  const regions = cfg.regions;
  const lastWeek = addWeeks(inputs.currentWeek, -1);
  const weeks = weekAxis(addWeeks(inputs.currentWeek, -(nWeeks - 1)), inputs.currentWeek);
  const wi = new Map(weeks.map((w, i) => [w, i]));
  const norm = (s: string) => s.trim().toLowerCase();

  // Actual closed deals per topic × region × close week (same attribution as the engine).
  const y = new Map<string, number[]>();
  for (const t of topics) for (const r of regions) y.set(`${t}|${norm(r)}`, new Array(weeks.length).fill(0));
  let firstOutcome: string | null = null;
  for (const b of inputs.buyers) {
    if (b.closeWeek && b.closeWeek <= lastWeek && (!firstOutcome || b.closeWeek < firstOutcome)) firstOutcome = b.closeWeek;
    if (b.converted !== true || !b.closeWeek || b.closeWeek > lastWeek) continue;
    const i = wi.get(b.closeWeek);
    if (i == null) continue;
    for (const [t, w] of attributionWeights(b, topics)) {
      const arr = y.get(`${t}|${norm(b.region)}`);
      if (arr) arr[i] += w;
    }
  }
  const yFrom = firstOutcome && wi.has(firstOutcome) ? wi.get(firstOutcome)! : 0;
  const yTo = wi.get(lastWeek) ?? weeks.length - 2;

  // Signal strength by position in the config: most regions/topics strong, a few weak, the last ones none.
  const regionStrength = (i: number) => (i < Math.ceil(regions.length * 0.6) ? 1 : i < regions.length - 2 ? 0.55 : 0);
  const topicStrength = (i: number) => [1, 0.9, 0.8, 0.7, 0.6, 0.2, 0.75, 0][i % 8];

  const rows: { source: string; topic: string; keyword: string; region: string; week: string; position: number; visibility: number; interest: number; search_volume: null }[] = [];
  const national = new Map<string, number[]>();
  topics.forEach((t, ti) => {
    const kw = (cfg.topics[t]?.[0] ?? t).toLowerCase();
    const topicBase = 30 + ((ti * 7) % 25);
    regions.forEach((r, ri) => {
      const arr = y.get(`${t}|${norm(r)}`)!;
      const win = arr.slice(yFrom, yTo + 1);
      const m = win.reduce((s, v) => s + v, 0) / Math.max(1, win.length);
      const sd = Math.sqrt(win.reduce((s, v) => s + (v - m) ** 2, 0) / Math.max(1, win.length - 1));
      const strength = regionStrength(ri) * topicStrength(ti);
      const base = topicBase + ((ri * 5) % 18);
      const drift = (rand() - 0.5) * 0.2;
      weeks.forEach((w, i) => {
        const month = Number(w.slice(5, 7));
        const festive = month === 10 || month === 11 ? 6 : month === 9 || month === 12 ? 3 : 0; // Navratri–Diwali swell
        const j = i + lag;
        const signal = sd > 0 && j >= yFrom && j <= yTo ? (7 * strength * (arr[j] - m)) / sd : 0;
        const vis = Math.max(0, Math.min(100, base + festive + drift * i + signal + 6 * gauss()));
        const v = Math.round(vis * 10) / 10;
        const nat = national.get(`${t}|${w}`) ?? [];
        nat.push(v);
        national.set(`${t}|${w}`, nat);
        rows.push({ source: "demo", topic: t, keyword: kw, region: r, week: w, position: Math.max(1, Math.min(30, Math.round(24 - v / 4 + gauss()))), visibility: v, interest: Math.round(Math.min(100, v * 1.4) * 10) / 10, search_volume: null });
      });
    });
    for (const w of weeks) {
      const arr = national.get(`${t}|${w}`) ?? [];
      const v = Math.round((arr.reduce((s, x) => s + x, 0) / Math.max(1, arr.length)) * 10) / 10;
      rows.push({ source: "demo", topic: t, keyword: kw, region: "IN", week: w, position: Math.max(1, Math.round(24 - v / 4)), visibility: v, interest: Math.round(Math.min(100, v * 1.4) * 10) / 10, search_volume: null });
    }
  });

  await tx([tenantId], async (q) => {
    await q.q(`delete from search_visibility where tenant_id = $1 and source = 'demo'`, [tenantId]);
    for (let i = 0; i < rows.length; i += 3000) {
      await q.q(
        `insert into search_visibility (tenant_id, source, topic, keyword, region, week, position, visibility, interest, search_volume)
         select $1::uuid, source, topic, keyword, region, week, position, visibility, interest, search_volume
           from jsonb_to_recordset($2::jsonb) as x(source text, topic text, keyword text, region text, week date, position float8, visibility float8, interest float8, search_volume float8)
         on conflict (tenant_id, source, keyword, region, week) do update set topic = excluded.topic, position = excluded.position,
            visibility = excluded.visibility, interest = excluded.interest, fetched_at = now()`,
        [tenantId, JSON.stringify(rows.slice(i, i + 3000))],
      );
    }
  });
  return { rows: rows.length, weeks: weeks.length, topics: topics.length, regions: regions.length, plantedLagWeeks: lag };
}
