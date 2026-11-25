import "server-only";
import { sys, tx } from "../db";

/**
 * Synthetic ad history for the DEMO brand only (source = 'demo'): 300 days, three platforms, 15 campaigns with ad
 * sets, audiences and creative narratives. It is generated from stated unit economics (CPM, CTR, click→lead rate per
 * campaign × audience × narrative) plus daily noise, a weekday pattern, a festive window, one fatiguing campaign and
 * one campaign too thin to judge — so the real pandas pipeline has clear winners, losers and "insufficient data" to find.
 * Deterministic (seeded): the demo reads the same on every install. Never called for a real brand.
 */

type Cell = { adset: string; audience: string; share: number; ctr: number; cvr: number; cpm: number };
type Ad = { ad: string; narrative: string; share: number; ctr: number; cvr: number };
type Camp = {
  platform: string; medium: string; campaign: string; objective: string;
  daily: number; cpm: number; ctr: number; cvr: number;
  /** active window as fractions of the history (0 = first day, 1 = last day) */
  from?: number; to?: number; festiveOnly?: boolean; fatigue?: boolean;
  adsets: Cell[]; ads: Ad[];
};

const N = {
  fuel: "Save ₹4,000 a month on fuel",
  home: "Free test ride at your doorstep",
  emi: "0% EMI from ₹2,999 a month",
  range: "151 km true range",
  tough: "Built for Indian roads",
  founder: "Founder story: why we built Voltra",
  festive: "Festive exchange bonus ₹10,000",
  film: "S1 launch film (30s)",
  brand: "Voltra S1 — official site",
  compare: "Voltra vs petrol scooter: 5-year cost",
};
const ad = (narrative: string, share: number, ctr: number, cvr: number, fmt = "Static"): Ad => ({ ad: `${fmt} — ${narrative}`, narrative, share, ctr, cvr });
const as = (adset: string, audience: string, share: number, ctr = 1, cvr = 1, cpm = 1): Cell => ({ adset, audience, share, ctr, cvr, cpm });

const CAMPAIGNS: Camp[] = [
  // ───────────── Meta ─────────────
  { platform: "meta", medium: "Lead forms (Instant Forms)", campaign: "S1 Test Ride — Instant Forms", objective: "Leads", daily: 15000, cpm: 262, ctr: 0.0112, cvr: 0.056,
    adsets: [as("Commuters 25-40 — 5 metros", "Interest: daily commuters, two-wheeler owners 25-40, Bengaluru/Chennai/Hyderabad/Pune/Kochi", 0.45, 1.05, 1.1),
      as("LAL 1% — test-ride leads", "Lookalike 1% of past test-ride leads", 0.35, 1.1, 1.3, 1.08),
      as("Broad 22-45", "Broad, age 22-45, five cities (Advantage+ audience)", 0.2, 0.9, 0.72, 0.9)],
    ads: [ad(N.home, 0.4, 1.12, 1.35, "Carousel"), ad(N.fuel, 0.35, 1.15, 1.15, "Video 15s"), ad(N.tough, 0.25, 0.8, 0.68)] },
  { platform: "meta", medium: "Facebook Feed", campaign: "S1 Launch — Website Leads", objective: "Leads (website conversions)", daily: 11000, cpm: 212, ctr: 0.0091, cvr: 0.026,
    adsets: [as("EV intenders", "Interest: electric vehicles, Ather, Ola Electric, EV charging", 0.5, 1.1, 1.15),
      as("Petrol scooter owners", "Behaviour: scooter owners 3+ years, fuel-price content engagers", 0.5, 0.95, 0.9)],
    ads: [ad(N.fuel, 0.4, 1.15, 1.2), ad(N.emi, 0.3, 1.05, 1.1, "Carousel"), ad(N.range, 0.3, 0.92, 0.85, "Video 15s")] },
  { platform: "meta", medium: "Instagram Reels", campaign: "Reels — Range Anxiety Myth-busters", objective: "Leads (website conversions)", daily: 7500, cpm: 152, ctr: 0.0055, cvr: 0.019,
    adsets: [as("Gen-Z riders 18-27", "Age 18-27, interests: biking reels, college, first vehicle", 0.6, 1.1, 0.75),
      as("Young professionals 25-34", "Age 25-34, tech and startup employees", 0.4, 0.95, 1.3)],
    ads: [ad(N.range, 0.5, 1.0, 0.95, "Reel"), ad(N.founder, 0.3, 0.72, 0.5, "Reel"), ad(N.compare, 0.2, 1.1, 1.25, "Reel")] },
  { platform: "meta", medium: "Facebook Feed", campaign: "Retargeting — Site Visitors 30d", objective: "Leads", daily: 3200, cpm: 325, ctr: 0.019, cvr: 0.061,
    adsets: [as("Visited S1 page, no lead", "Website custom audience: S1 product page 30 days, excluding leads", 0.6, 1.05, 1.1),
      as("Started test-ride form", "Website custom audience: test-ride form opened, not submitted, 14 days", 0.4, 1.1, 1.5, 1.15)],
    ads: [ad(N.home, 0.55, 1.1, 1.25), ad(N.emi, 0.45, 1.0, 1.0, "Carousel")] },
  { platform: "meta", medium: "Lead forms (Instant Forms)", campaign: "Festive Exchange Offer — Instant Forms", objective: "Leads", daily: 16000, cpm: 300, ctr: 0.015, cvr: 0.064, festiveOnly: true,
    adsets: [as("Scooter owners 5y+", "Behaviour: owns a scooter older than 5 years; five cities", 0.6, 1.05, 1.1), as("Broad festive shoppers", "Broad 25-50, festive-sale engagers", 0.4, 0.95, 0.85)],
    ads: [ad(N.festive, 0.65, 1.2, 1.15, "Carousel"), ad(N.emi, 0.35, 1.0, 1.0)] },
  { platform: "meta", medium: "Instagram Reels", campaign: "Brand Film — Reach", objective: "Awareness (reach)", daily: 5000, cpm: 96, ctr: 0.0024, cvr: 0.002, from: 0.05, to: 0.6,
    adsets: [as("Metro 18-45 reach", "Broad 18-45, five cities, reach and frequency 2/week", 1)],
    ads: [ad(N.film, 0.7, 1.0, 1.0, "Reel"), ad(N.founder, 0.3, 0.8, 0.8, "Reel")] },
  { platform: "meta", medium: "Facebook Feed", campaign: "LAL 5% Expansion Test", objective: "Leads", daily: 4000, cpm: 190, ctr: 0.008, cvr: 0.02, from: 0.52, to: 0.535,
    adsets: [as("LAL 5% — purchasers", "Lookalike 5% of S1 buyers", 1)], ads: [ad(N.fuel, 1, 1, 1)] },
  // ───────────── Google Ads ─────────────
  { platform: "google_ads", medium: "Search", campaign: "Search — Brand", objective: "Leads (Search)", daily: 2200, cpm: 1420, ctr: 0.142, cvr: 0.11,
    adsets: [as("Brand exact", "Keywords: voltra, voltra s1, voltra scooter (exact)", 0.7, 1.05, 1.05), as("Brand + price / showroom", "Keywords: voltra s1 price, voltra showroom near me (phrase)", 0.3, 0.9, 1.2)],
    ads: [ad(N.brand, 0.6, 1.0, 1.0, "RSA"), ad(N.home, 0.4, 1.05, 1.2, "RSA")] },
  { platform: "google_ads", medium: "Search", campaign: "Search — Generic EV Scooter", objective: "Leads (Search)", daily: 12000, cpm: 1110, ctr: 0.052, cvr: 0.042,
    adsets: [as("Best electric scooter", "Keywords: best electric scooter, electric scooter under 1.5 lakh (phrase)", 0.45, 1.0, 1.0),
      as("EV scooter price / EMI", "Keywords: electric scooter price, ev scooter emi (phrase)", 0.35, 1.05, 1.25),
      as("Range / charging queries", "Keywords: electric scooter range, charging time (broad)", 0.2, 0.9, 0.55)],
    ads: [ad(N.emi, 0.4, 1.05, 1.15, "RSA"), ad(N.range, 0.3, 1.0, 0.9, "RSA"), ad(N.compare, 0.3, 0.95, 1.05, "RSA")] },
  { platform: "google_ads", medium: "Search", campaign: "Search — Competitor Conquest", objective: "Leads (Search)", daily: 6500, cpm: 1310, ctr: 0.031, cvr: 0.016,
    adsets: [as("Ather / Ola terms", "Keywords: ather 450x price, ola s1 pro (phrase)", 0.6, 1.0, 0.95), as("iQube / Chetak terms", "Keywords: tvs iqube on road price, bajaj chetak electric (phrase)", 0.4, 1.0, 1.1)],
    ads: [ad(N.compare, 0.6, 1.05, 1.1, "RSA"), ad(N.range, 0.4, 0.92, 0.85, "RSA")] },
  { platform: "google_ads", medium: "Performance Max", campaign: "PMax — Test Ride Leads", objective: "Leads (Performance Max)", daily: 10000, cpm: 240, ctr: 0.0125, cvr: 0.032, fatigue: true,
    adsets: [as("Asset group — Commuter savings", "Signals: in-market two-wheelers, custom intent 'electric scooter'", 0.6, 1.05, 1.1), as("Asset group — Tech & range", "Signals: tech enthusiasts, EV researchers", 0.4, 0.95, 0.85)],
    ads: [ad(N.fuel, 0.5, 1.1, 1.15, "Asset set"), ad(N.range, 0.5, 0.92, 0.85, "Asset set")] },
  { platform: "google_ads", medium: "YouTube (Demand Gen)", campaign: "Demand Gen — In-market Auto", objective: "Leads (Demand Gen)", daily: 6000, cpm: 182, ctr: 0.006, cvr: 0.014, from: 0.25,
    adsets: [as("In-market: motorcycles & scooters", "Google in-market: motorcycles and scooters; five cities", 0.6), as("Custom intent: competitor watchers", "Custom segment: watched Ather / Ola review videos", 0.4, 1.1, 1.2)],
    ads: [ad(N.film, 0.5, 0.9, 0.8, "Video 30s"), ad(N.fuel, 0.5, 1.1, 1.2, "Video 15s")] },
  { platform: "google_ads", medium: "YouTube (Demand Gen)", campaign: "YouTube — S1 Launch Film", objective: "Video views (awareness)", daily: 4500, cpm: 138, ctr: 0.004, cvr: 0.004, from: 0.0, to: 0.45,
    adsets: [as("Affinity: auto enthusiasts", "Google affinity: auto enthusiasts, green living; five cities", 1)], ads: [ad(N.film, 1, 1, 1, "Video 30s")] },
  // ───────────── DV360 ─────────────
  { platform: "dv360", medium: "CTV / OTT", campaign: "CTV — Festive Launch", objective: "Awareness (CTV reach)", daily: 9000, cpm: 470, ctr: 0.0005, cvr: 0, festiveOnly: true,
    adsets: [as("Premium OTT — metros", "Connected-TV households, five metros, sports and entertainment", 1)], ads: [ad(N.film, 0.6, 1, 1, "CTV 30s"), ad(N.festive, 0.4, 1.1, 1, "CTV 20s")] },
  { platform: "dv360", medium: "Display", campaign: "Programmatic Display — Auto Intenders", objective: "Traffic", daily: 3500, cpm: 86, ctr: 0.0036, cvr: 0.004, from: 0.1,
    adsets: [as("3P auto-intender segment", "Third-party segment: two-wheeler intenders (data partner)", 0.6, 1.0, 1.1), as("Contextual: auto news", "Contextual: auto and EV news sites", 0.4, 1.05, 0.9)],
    ads: [ad(N.emi, 0.5, 1.05, 1.1, "Banner"), ad(N.range, 0.5, 0.95, 0.9, "Banner")] },
];

function rng(seed: number) {
  let a = seed >>> 0;
  const u = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const normal = () => Math.sqrt(-2 * Math.log(Math.max(1e-12, u()))) * Math.cos(2 * Math.PI * u());
  const poisson = (lambda: number) => {
    if (lambda <= 0) return 0;
    if (lambda > 40) return Math.max(0, Math.round(lambda + Math.sqrt(lambda) * normal()));
    const L = Math.exp(-lambda);
    let k = 0, p = 1;
    do { k++; p *= u(); } while (p > L);
    return k - 1;
  };
  return { u, normal, poisson };
}

const DAYS = 300;
const iso = (d: Date) => d.toISOString().slice(0, 10);

/** Build the rows (pure — exported for the test script). `today` only anchors the window. */
export function buildDemoRows(today = new Date()) {
  const r = rng(20261108);
  const end = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate() - 1));
  const start = new Date(end.getTime() - (DAYS - 1) * 86400000);
  // The festive window is Navratri → Diwali 2026 when the history covers it; otherwise a 5-week window ending 10 days before the last day.
  let fs = Date.UTC(2026, 9, 4), fe = Date.UTC(2026, 10, 10);
  if (!(fs >= start.getTime() && fe <= end.getTime())) {
    fe = end.getTime() - 10 * 86400000;
    fs = fe - 36 * 86400000;
  }
  const rows: Record<string, unknown>[] = [];
  for (const c of CAMPAIGNS) {
    for (let i = 0; i < DAYS; i++) {
      const t = start.getTime() + i * 86400000;
      const frac = i / (DAYS - 1);
      const festive = t >= fs && t <= fe;
      if (c.festiveOnly ? !festive : frac < (c.from ?? 0) || frac > (c.to ?? 1)) continue;
      const date = new Date(t);
      const dow = date.getUTCDay(); // 0 Sun … 6 Sat
      const weekend = dow === 0 || dow === 6;
      const leadish = /lead/i.test(c.objective);
      let spendDay = c.daily * (1 + 0.1 * r.normal()) * (festive && !c.festiveOnly ? 1.7 : 1) * (weekend ? 1.08 : 1);
      spendDay = Math.max(c.daily * 0.3, spendDay);
      const inflation = 1 + 0.08 * frac; // auctions drift up ~8% over the window
      let cpmK = inflation * (festive ? 1.22 : 1) * (weekend ? 0.96 : 1);
      let ctrK = 1, cvrK = (festive ? 1.12 : 1) * (leadish ? (weekend ? 1.12 : dow === 1 ? 0.88 : 1) : 1);
      if (c.fatigue) {
        // creative never refreshed: from 60% of the window CTR and conversion rate decay week on week
        const wk = Math.max(0, (frac - 0.6) * DAYS / 7);
        ctrK *= Math.max(0.45, 1 - 0.045 * wk);
        cvrK *= Math.max(0.5, 1 - 0.035 * wk);
        cpmK *= 1 + 0.012 * wk;
      }
      for (const a of c.adsets) {
        for (const d of c.ads) {
          const spend = spendDay * a.share * d.share * (1 + 0.06 * r.normal());
          if (spend <= 1) continue;
          const cpm = c.cpm * a.cpm * cpmK * (1 + 0.05 * r.normal());
          const impressions = Math.max(1, Math.round((spend / cpm) * 1000));
          const clicks = Math.min(impressions, r.poisson(impressions * c.ctr * a.ctr * d.ctr * ctrK));
          const leads = c.cvr > 0 ? Math.min(clicks, r.poisson(clicks * c.cvr * a.cvr * d.cvr * cvrK)) : 0;
          const video = /reel|video|ctv|youtube/i.test(`${c.medium} ${d.ad}`) ? Math.round(impressions * (0.18 + 0.1 * r.u())) : 0;
          rows.push({
            platform: c.platform, medium: c.medium, account_id: `demo-${c.platform}`, campaign: c.campaign, campaign_objective: c.objective,
            adset: a.adset, audience: a.audience, ad: d.ad, narrative: d.narrative, date: iso(date),
            spend: Math.round(spend * 100) / 100, impressions, reach: Math.round(impressions * 0.72), clicks, leads,
            conversions: leads, revenue: 0, video_views: video,
          });
        }
      }
    }
  }
  return rows;
}

export async function seedDemo(tenantId: string, _campaignId: string): Promise<void> {
  void _campaignId; // ad history belongs to the brand, not to one campaign
  const demo = await tx([tenantId], (q) => q.one<{ is_demo: boolean }>(`select is_demo from tenants where id = $1`, [tenantId])).catch(() => null);
  if (demo && demo.is_demo === false) throw new Error("Demo ad history is only ever seeded for the demo brand.");
  const rows = buildDemoRows();
  await tx([tenantId], async (q) => {
    await q.q(`delete from ad_rows where tenant_id = $1 and source = 'demo'`, [tenantId]);
    for (let i = 0; i < rows.length; i += 2000) {
      await q.q(
        `insert into ad_rows (tenant_id, source, platform, medium, account_id, campaign, campaign_objective, adset, audience, ad, narrative, date, spend, impressions, reach, clicks, leads, conversions, revenue, video_views)
         select $1, 'demo', x.platform, x.medium, x.account_id, x.campaign, x.campaign_objective, x.adset, x.audience, x.ad, x.narrative, x.date, x.spend, x.impressions, x.reach, x.clicks, x.leads, x.conversions, x.revenue, x.video_views
         from jsonb_to_recordset($2::jsonb) as x(platform text, medium text, account_id text, campaign text, campaign_objective text, adset text, audience text, ad text, narrative text, date date,
           spend float8, impressions float8, reach float8, clicks float8, leads float8, conversions float8, revenue float8, video_views float8)`,
        [tenantId, JSON.stringify(rows.slice(i, i + 2000))],
      );
    }
  });
  await sys(`analyze ad_rows`).catch(() => {});
}
