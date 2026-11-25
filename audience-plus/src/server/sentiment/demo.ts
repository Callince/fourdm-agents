import "server-only";
import crypto from "node:crypto";
import { tx } from "@/server/db";
import { rng } from "@/server/assessments/stats";
import { DEALER_ACTIONS } from "./engine";
import { finishRun, insertSamples, startRun, upsertDaily, type DailyRow, type SampleIn } from "./store";

/**
 * Demo mentions (source = 'demo', badged "Demo mentions (synthetic)" in the UI).
 *
 * 52 weeks of synthetic daily mentions whose net sentiment is PLANTED to lead the tenant's ACTUAL daily
 * dealer-locator rate (event_rollup geo_action per 1,000 sessions) by 14 days, plus AR(1) noise and binomial
 * count noise so the link is real but imperfect. Days whose +14-day demand is unknown (before first-party
 * data, or the last two weeks) follow the same latent AR process without a demand anchor.
 * One negative spike (a range-complaint news cycle) is placed where actual demand then dips, and one
 * positive spike (launch coverage) where it then rises — consistent with the planted direction.
 */

const LEAD_DAYS = 14;
const DAY = 864e5;
const iso = (t: number) => new Date(t).toISOString().slice(0, 10);

function gauss(r: () => number) {
  return Math.sqrt(-2 * Math.log(Math.max(1e-12, r()))) * Math.cos(2 * Math.PI * r());
}

export async function seedDemoMentions(tenantId: string, opts: { days?: number; spikes?: boolean } = {}) {
  const days = opts.days ?? 364;
  const endDay = Math.floor(Date.now() / DAY) - 1;
  const startDay = endDay - days + 1;
  const seed = parseInt(crypto.createHash("sha256").update(tenantId).digest("hex").slice(0, 8), 16);
  const r = rng(seed);

  const { brand, sess, dl } = await tx([tenantId], async (q) => {
    const t = await q.one<{ name: string }>(`select name from tenants where id = $1`, [tenantId]);
    const s = await q.q<{ d: string; n: number }>(
      `select to_char(period_start at time zone 'UTC','YYYY-MM-DD') d, sum(value)::int n from event_rollup
        where tenant_id = $1 and period = 'day' and metric = 'sessions' and dim_key = '' and period_start >= $2::timestamptz group by 1`,
      [tenantId, iso(startDay * DAY)],
    );
    const a = await q.q<{ d: string; n: number }>(
      `select to_char(period_start at time zone 'UTC','YYYY-MM-DD') d, sum(value)::int n from event_rollup
        where tenant_id = $1 and period = 'day' and metric = 'geo_action' and dim_key = 'region_action'
          and split_part(dim_value,'|',2) = any($3::text[]) and period_start >= $2::timestamptz group by 1`,
      [tenantId, iso(startDay * DAY), DEALER_ACTIONS],
    );
    return { brand: t?.name ?? "the brand", sess: new Map(s.map((x) => [x.d, x.n])), dl: new Map(a.map((x) => [x.d, x.n])) };
  });

  // Actual daily dealer-locator rate (per 1,000 sessions), standardised.
  const rate = new Map<number, number>();
  for (let d = startDay; d <= endDay; d++) {
    const s = sess.get(iso(d * DAY)) ?? 0;
    if (s >= 20) rate.set(d, (1000 * (dl.get(iso(d * DAY)) ?? 0)) / s);
  }
  const vals = [...rate.values()];
  const mu = vals.reduce((s, v) => s + v, 0) / Math.max(1, vals.length);
  const sdv = Math.sqrt(vals.reduce((s, v) => s + (v - mu) ** 2, 0) / Math.max(1, vals.length - 1)) || 1;
  const zRate = (d: number) => (rate.has(d) ? Math.max(-3, Math.min(3, ((rate.get(d) as number) - mu) / sdv)) : null);

  // Pick spike days where actual demand two weeks later dips / rises most (needs a 28-day baseline + 3 follow-up weeks).
  const demandDays = [...rate.keys()].sort((a, b) => a - b);
  const firstDemand = demandDays[0] ?? endDay + 1;
  const winRate = (a: number, b: number) => {
    let x = 0, y = 0;
    for (let d = a; d <= b; d++) { x += dl.get(iso(d * DAY)) ?? 0; y += sess.get(iso(d * DAY)) ?? 0; }
    return y ? x / y : null;
  };
  const cands: { d: number; rel: number }[] = [];
  // Score = demand in the week the planted lag points at (days +14…+20) vs the 28 days before the spike.
  for (let d = firstDemand + 28; d + LEAD_DAYS + 6 <= endDay; d++) {
    const base = winRate(d - 28, d - 1), after = winRate(d + LEAD_DAYS, d + LEAD_DAYS + 6);
    if (base && after != null) cands.push({ d, rel: after / base - 1 });
  }
  let negDay: number, posDay: number;
  if (cands.length) {
    negDay = [...cands].sort((a, b) => a.rel - b.rel)[0].d;
    const pos = [...cands].sort((a, b) => b.rel - a.rel).find((c) => Math.abs(c.d - negDay) >= 10);
    posDay = pos ? pos.d : Math.max(startDay + 30, negDay - 120);
  } else {
    negDay = endDay - 90;
    posDay = endDay - 200;
  }

  // Latent AR(1) process + demand anchor.
  const rows: DailyRow[] = [];
  const samples: SampleIn[] = [];
  let ar = 0, latent = 0;
  // Spikes: mention volume jumps (clearly visible in daily negative / positive counts) while net sentiment shifts
  // by a size in line with the planted relationship, so a news cycle doesn't swamp the weekly signal.
  const spikeNeg = [3, 2.2, 1.5, 1.2], spikeNegShift = [-14, -10, -6, -3];
  const spikePos = [3, 2.2, 1.5], spikePosShift = [14, 10, 6];
  const THEMES = ["range", "charging", "pricing", "service", "battery", "design", "subsidy", "safety"];
  for (let d = startDay; d <= endDay; d++) {
    ar = 0.6 * ar + gauss(r) * 3.5;
    latent = 0.85 * latent + gauss(r) * 0.55;
    const z = zRate(d + LEAD_DAYS) ?? latent;
    let net = 22 + 9 * z + ar;
    const dow = new Date(d * DAY).getUTCDay();
    const trend = 1 + 0.25 * ((d - startDay) / days);
    let vol = 55 * trend * (dow === 0 || dow === 6 ? 0.75 : 1.06) * Math.exp(gauss(r) * 0.12);
    let themes = [THEMES[Math.floor(r() * 4)], THEMES[4 + Math.floor(r() * 4)]];
    const kn = opts.spikes === false ? -1 : d - negDay, kp = opts.spikes === false ? -1 : d - posDay;
    if (kn >= 0 && kn < spikeNeg.length) { vol *= spikeNeg[kn]; net += spikeNegShift[kn]; themes = ["range complaints", "battery", "service"]; }
    if (kp >= 0 && kp < spikePos.length) { vol *= spikePos[kp]; net += spikePosShift[kp]; themes = ["launch coverage", "reviews", "design"]; }
    const m = Math.max(1, Math.round(vol));
    const u = 0.32;
    net = Math.max(-(100 * (1 - u)) + 1, Math.min(100 * (1 - u) - 1, net));
    const pExp = (m * ((1 - u) + net / 100)) / 2, nExp = (m * ((1 - u) - net / 100)) / 2;
    const pos = Math.max(0, Math.round(pExp + gauss(r) * Math.sqrt(Math.max(1, pExp) * 0.5)));
    const neg = Math.max(0, Math.round(nExp + gauss(r) * Math.sqrt(Math.max(1, nExp) * 0.5)));
    const neu = Math.max(0, m - pos - neg);
    rows.push({ date: iso(d * DAY), source: "demo", region: "IN", positive: pos, neutral: neu, negative: neg, reach: Math.round(m * (900 + r() * 400)), themes: themes.map((t, i) => ({ label: t, count: Math.max(1, Math.round(m * (0.3 - i * 0.1))) })) });
    // A handful of synthetic snippets: every spike day, and roughly weekly otherwise.
    if ((kn >= 0 && kn < spikeNeg.length) || (kp >= 0 && kp < spikePos.length) || r() < 0.15) {
      const label = kn >= 0 && kn < spikeNeg.length ? "negative" : kp >= 0 && kp < spikePos.length ? "positive" : net > 30 ? "positive" : net < 5 ? "negative" : "neutral";
      samples.push({ date: iso(d * DAY), source: "demo", sentiment: label, text: snippet(brand, label, kn >= 0 && kn < spikeNeg.length ? "neg_spike" : kp >= 0 && kp < spikePos.length ? "pos_spike" : "normal", r), title: null, url: null });
    }
  }

  return tx([tenantId], async (q) => {
    const run = await startRun(q, tenantId, "demo", "demo", { leadDays: LEAD_DAYS });
    await q.q(`delete from brand_mentions_daily where tenant_id = $1 and source = 'demo'`, [tenantId]);
    await q.q(`delete from brand_mention_samples where tenant_id = $1 and source = 'demo'`, [tenantId]);
    const n = await upsertDaily(q, tenantId, rows);
    await insertSamples(q, tenantId, samples, 3);
    await q.q(`delete from sentiment_results where tenant_id = $1`, [tenantId]);
    await finishRun(q, run, { status: "ok", rows: n, notes: { negativeSpike: iso(negDay * DAY), positiveSpike: iso(posDay * DAY) } });
    return { days: n, mentions: rows.reduce((s, x) => s + x.positive + x.neutral + x.negative, 0), negativeSpike: iso(negDay * DAY), positiveSpike: iso(posDay * DAY), leadDays: LEAD_DAYS };
  });
}

function snippet(brand: string, label: "positive" | "neutral" | "negative", kind: "neg_spike" | "pos_spike" | "normal", r: () => number) {
  const pick = (a: string[]) => a[Math.floor(r() * a.length)];
  if (kind === "neg_spike")
    return pick([
      `Owners say the ${brand} scooter's real-world range falls far short of the claimed figure; several report range drop after the latest update. (synthetic demo text)`,
      `Range complaints pile up online: riders report the ${brand} battery draining faster in traffic and slow service responses. (synthetic demo text)`,
      `Forum thread: "range drop is real, service centre says wait two weeks" — ${brand} owners compare notes. (synthetic demo text)`,
    ]);
  if (kind === "pos_spike")
    return pick([
      `${brand} launch coverage: reviewers praise the new model's range and smooth ride; paisa vasool at the price. (synthetic demo text)`,
      `First rides of the new ${brand} scooter are overwhelmingly positive — reliable, quick charging, great value. (synthetic demo text)`,
    ]);
  if (label === "positive") return pick([`Six months with my ${brand}: smooth, reliable and cheap to run. (synthetic demo text)`, `${brand} service was quick and helpful this time — impressed. (synthetic demo text)`]);
  if (label === "negative") return pick([`Delayed delivery again from the ${brand} dealer, disappointing. (synthetic demo text)`, `Charging at home is slow on my ${brand}; expected better. (synthetic demo text)`]);
  return pick([`${brand} announces new dealer openings across more cities. (synthetic demo text)`, `Comparing ${brand} with rivals on price and range. (synthetic demo text)`]);
}
