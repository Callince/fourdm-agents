import "server-only";
import { sys, tx } from "../db";

/**
 * Synthetic first-party data for the demo brand (source = 'demo'; never read for a real brand).
 * ~120 days of GA4 rows — hourly for the last 14 days, daily before — and Search Console rows that stop two
 * days before today, as the real export does. Every cell is generated from a seed derived from its own
 * date/hour, so re-seeding or topping up produces the same numbers for the same hour.
 * Built-in story, so the dashboard has something true to find: paid channels step up at the campaign start,
 * desktop converts better than mobile, Kochi and Bengaluru out-convert, the blog page under-converts, brand
 * search lifts after launch, and the mobile test-ride form starts failing 30 hours before the seed day.
 */

const IST_MS = 5.5 * 3600_000;
const DAYS = 120;
const HOURLY_DAYS = 14;
const DAY = 86400_000;

// ── deterministic randomness ──
function hash(s: string) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
}
function rng(seed: string) {
  let a = hash(seed) || 1;
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
type R = () => number;
const gauss = (r: R) => Math.sqrt(-2 * Math.log(Math.max(r(), 1e-12))) * Math.cos(2 * Math.PI * r());
function poisson(r: R, mean: number) {
  if (mean <= 0) return 0;
  if (mean > 40) return Math.max(0, Math.round(mean + Math.sqrt(mean) * gauss(r)));
  const L = Math.exp(-mean);
  let k = 0, p = 1;
  do { k++; p *= r(); } while (p > L);
  return k - 1;
}
function binom(r: R, n: number, p: number) {
  if (n <= 0 || p <= 0) return 0;
  if (p >= 1) return n;
  if (n > 60) return Math.min(n, Math.max(0, Math.round(n * p + Math.sqrt(n * p * (1 - p)) * gauss(r))));
  let k = 0;
  for (let i = 0; i < n; i++) if (r() < p) k++;
  return k;
}
function pick<T>(r: R, items: [T, number][]): T {
  const tot = items.reduce((s, [, w]) => s + w, 0);
  let x = r() * tot;
  for (const [v, w] of items) if ((x -= w) <= 0) return v;
  return items[items.length - 1][0];
}

// ── the synthetic brand's traffic model ──
const LP = { ride: "/s2/test-ride", s2: "/s2", home: "/", dealers: "/dealers", offer: "/offers/festive-exchange", blog: "/blog/electric-scooter-range-guide" } as const;
const LP_LEAD: Record<string, number> = { [LP.ride]: 1.9, [LP.s2]: 1.0, [LP.home]: 0.6, [LP.dealers]: 1.35, [LP.offer]: 1.15, [LP.blog]: 0.18 };
const LP_ENG: Record<string, number> = { [LP.ride]: 1.05, [LP.s2]: 1.1, [LP.home]: 0.95, [LP.dealers]: 1.0, [LP.offer]: 0.9, [LP.blog]: 1.15 };
type Ch = { name: string; sm: string; campaign: string; share: number; eng: number; lead: number; newShare: number; paid: boolean; lps: [string, number][] };
const CHANNELS: Ch[] = [
  { name: "Paid Social", sm: "meta / paid_social", campaign: "S2_Launch_Prospecting", share: 0.27, eng: 0.41, lead: 0.011, newShare: 0.86, paid: true, lps: [[LP.ride, 5], [LP.offer, 3], [LP.s2, 2]] },
  { name: "Paid Search", sm: "google / cpc", campaign: "S2_Search_NonBrand", share: 0.17, eng: 0.63, lead: 0.03, newShare: 0.72, paid: true, lps: [[LP.ride, 6], [LP.s2, 2], [LP.dealers, 2]] },
  { name: "Organic Search", sm: "google / organic", campaign: "(organic)", share: 0.23, eng: 0.64, lead: 0.022, newShare: 0.66, paid: false, lps: [[LP.home, 3], [LP.s2, 3], [LP.blog, 3], [LP.dealers, 1]] },
  { name: "Direct", sm: "(direct) / (none)", campaign: "(direct)", share: 0.14, eng: 0.56, lead: 0.02, newShare: 0.48, paid: false, lps: [[LP.home, 6], [LP.dealers, 2], [LP.s2, 2]] },
  { name: "Organic Social", sm: "instagram / social", campaign: "(organic)", share: 0.08, eng: 0.37, lead: 0.006, newShare: 0.7, paid: false, lps: [[LP.s2, 5], [LP.home, 3], [LP.blog, 2]] },
  { name: "Referral", sm: "bikedekho.com / referral", campaign: "(referral)", share: 0.06, eng: 0.59, lead: 0.019, newShare: 0.78, paid: false, lps: [[LP.s2, 6], [LP.dealers, 3], [LP.home, 1]] },
  { name: "Display", sm: "google / display", campaign: "S2_Display_Awareness", share: 0.05, eng: 0.24, lead: 0.003, newShare: 0.92, paid: true, lps: [[LP.offer, 6], [LP.s2, 4]] },
];
const DEVICES: [string, number, number][] = [["mobile", 0.72, 0.84], ["desktop", 0.24, 1.5], ["tablet", 0.04, 0.9]];
const CITIES: [string, number, number][] = [["Bengaluru", 0.3, 1.18], ["Hyderabad", 0.22, 0.92], ["Chennai", 0.2, 0.98], ["Pune", 0.16, 1.04], ["Kochi", 0.12, 1.34]];
const HOUR_W = [0.35, 0.22, 0.15, 0.12, 0.12, 0.2, 0.45, 0.8, 1.05, 1.25, 1.4, 1.5, 1.45, 1.35, 1.25, 1.2, 1.2, 1.25, 1.4, 1.6, 1.75, 1.7, 1.25, 0.75];
const HOUR_SUM = HOUR_W.reduce((s, v) => s + v, 0);
/** Evening sessions convert a little better (people fill the form after work). */
const HOUR_LEAD = (h: number) => (h >= 19 && h <= 22 ? 1.22 : h >= 0 && h <= 5 ? 0.7 : 1);

const iso = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const dayMs = (isoDate: string) => Date.parse(isoDate + "T00:00:00Z");

type Row = {
  date: string; hour: number | null; channel: string; source_medium: string; campaign: string; landing_page: string; device: string; city: string;
  sessions: number; engaged_sessions: number; users: number; new_users: number; views: number; key_events: number; leads: number; purchases: number; revenue: number;
};

/** Mean sessions for one channel on one day (before hour / device / city split). */
function dayMean(ch: Ch, date: string, seedDay: string, campaignStart: string) {
  const age = (dayMs(seedDay) - dayMs(date)) / DAY; // 0 = seed day
  const growth = 2500 + (DAYS - age) * 6; // slow organic growth
  const dow = new Date(dayMs(date)).getUTCDay();
  const weekend = dow === 0 || dow === 6 ? 1.14 : 1;
  const live = date >= campaignStart;
  const paidLift = ch.paid ? (live ? 1.75 : 0.55) : live && ch.name === "Direct" ? 1.12 : 1;
  const wobble = 1 + 0.07 * Math.sin(dayMs(date) / DAY / 3.1) + 0.05 * gauss(rng(`w|${date}|${ch.name}`));
  return growth * ch.share * weekend * paidLift * Math.max(0.6, wobble);
}

function cell(r: R, base: Omit<Row, "sessions" | "engaged_sessions" | "users" | "new_users" | "views" | "key_events" | "leads" | "purchases" | "revenue">, ch: Ch, mean: number, leadMult: number): Row | null {
  const sessions = poisson(r, mean);
  if (!sessions) return null;
  const engaged = binom(r, sessions, Math.min(0.95, ch.eng * (LP_ENG[base.landing_page] ?? 1)));
  const leads = binom(r, engaged, Math.min(0.6, (ch.lead * leadMult) / Math.max(0.05, ch.eng)));
  const other = poisson(r, engaged * 0.19); // brochure downloads, configurator, dealer-locator clicks
  const purchases = binom(r, leads, 0.055); // online bookings
  const users = Math.max(1, Math.min(sessions, Math.round(sessions * (0.82 + 0.1 * r()))));
  return {
    ...base, sessions, engaged_sessions: engaged, users, new_users: Math.min(users, binom(r, users, ch.newShare)),
    views: sessions + poisson(r, sessions * 1.7), key_events: leads + other, leads, purchases, revenue: purchases * 2999,
  };
}

/** The mobile test-ride form starts failing 30 hours before the seed day begins (an alert the hourly tick should catch). */
const formBroken = (date: string, hour: number, seedDay: string) => {
  const start = dayMs(seedDay) - 30 * 3600_000;
  return dayMs(date) + hour * 3600_000 >= start;
};

function hourRows(date: string, hour: number, seedDay: string, campaignStart: string): Row[] {
  const out: Row[] = [];
  for (const ch of CHANNELS) {
    const dm = dayMean(ch, date, seedDay, campaignStart);
    for (const [device, dShare, dLead] of DEVICES)
      for (const [city, cShare, cLead] of CITIES) {
        const r = rng(`h|${date}|${hour}|${ch.name}|${device}|${city}`);
        const lp = pick(r, ch.lps);
        let lm = dLead * cLead * (LP_LEAD[lp] ?? 1) * HOUR_LEAD(hour) * 0.82;
        if (device === "mobile" && lp === LP.ride && formBroken(date, hour, seedDay)) lm *= 0.06;
        const row = cell(r, { date, hour, channel: ch.name, source_medium: ch.sm, campaign: ch.campaign, landing_page: lp, device, city }, ch, (dm * HOUR_W[hour] / HOUR_SUM) * dShare * cShare, lm);
        if (row) out.push(row);
      }
  }
  return out;
}

function dayRows(date: string, seedDay: string, campaignStart: string): Row[] {
  const out: Row[] = [];
  for (const ch of CHANNELS) {
    const dm = dayMean(ch, date, seedDay, campaignStart);
    const lpTot = ch.lps.reduce((s, [, w]) => s + w, 0);
    for (const [device, dShare, dLead] of DEVICES)
      for (const [city, cShare, cLead] of CITIES)
        for (const [lp, w] of ch.lps) {
          const r = rng(`d|${date}|${ch.name}|${device}|${city}|${lp}`);
          const row = cell(r, { date, hour: null, channel: ch.name, source_medium: ch.sm, campaign: ch.campaign, landing_page: lp, device, city }, ch, dm * dShare * cShare * (w / lpTot), dLead * cLead * (LP_LEAD[lp] ?? 1) * 0.82);
          if (row) out.push(row);
        }
  }
  return out;
}

// ── Search Console ──
const Q: [string, boolean, number, number, string][] = [
  // query, brand?, daily impressions, average position, page
  ["voltra s2", true, 520, 1.2, LP.s2], ["voltra motors", true, 310, 1.1, LP.home], ["voltra s2 price", true, 280, 1.4, LP.s2], ["voltra scooter", true, 240, 1.3, LP.home],
  ["voltra s2 on road price bangalore", true, 120, 1.8, LP.dealers], ["voltra showroom near me", true, 140, 1.5, LP.dealers], ["voltra s2 range", true, 110, 1.6, LP.s2],
  ["voltra test ride", true, 90, 1.2, LP.ride], ["voltra s2 review", true, 130, 2.4, LP.s2], ["voltra s2 vs ather 450x", true, 95, 3.1, LP.s2], ["voltra electric scooter emi", true, 60, 2.0, LP.offer],
  ["electric scooter", false, 5200, 14.5, LP.home], ["best electric scooter in india", false, 3100, 11.2, LP.blog], ["electric scooter price", false, 2600, 12.8, LP.s2],
  ["electric scooter under 1 lakh", false, 1500, 9.6, LP.offer], ["electric scooter range 150 km", false, 900, 6.4, LP.blog], ["ather 450x vs ola s1", false, 1100, 17.5, LP.blog],
  ["electric scooter subsidy karnataka", false, 620, 5.2, LP.offer], ["how to charge electric scooter at home", false, 780, 4.1, LP.blog], ["electric scooter showroom near me", false, 1300, 8.7, LP.dealers],
  ["electric scooter emi", false, 540, 7.9, LP.offer], ["ev scooter test ride", false, 260, 4.6, LP.ride], ["electric scooter battery life", false, 690, 5.8, LP.blog],
  ["best electric scooter for long range", false, 840, 10.4, LP.blog], ["electric scooter exchange offer", false, 430, 6.7, LP.offer], ["electric two wheeler price in hyderabad", false, 380, 9.1, LP.dealers],
  ["electric scooter in pune", false, 350, 8.2, LP.dealers], ["electric scooter kochi", false, 210, 5.5, LP.dealers], ["is electric scooter worth buying", false, 470, 7.3, LP.blog],
  ["electric scooter mileage per charge", false, 610, 6.1, LP.blog], ["electric scooter with removable battery", false, 330, 12.9, LP.s2], ["ola s1 pro price", false, 1900, 28.0, LP.blog],
];
const ctrAt = (pos: number, brand: boolean) => (brand ? 0.42 : 0.3) * Math.pow(pos, brand ? -0.9 : -1.25);

function gscRows(date: string, seedDay: string, campaignStart: string) {
  const age = (dayMs(seedDay) - dayMs(date)) / DAY;
  const live = date >= campaignStart;
  const dow = new Date(dayMs(date)).getUTCDay();
  return Q.map(([query, brand, imp, pos, page]) => {
    const r = rng(`g|${date}|${query}`);
    const trend = brand ? (0.72 + (DAYS - age) * 0.0012) * (live ? 1.34 : 1) : 0.9 + (DAYS - age) * 0.0009;
    const impressions = poisson(r, imp * trend * (dow === 0 || dow === 6 ? 1.08 : 1) * (0.92 + 0.16 * r()));
    const position = Math.max(1, pos * (0.94 + 0.12 * r()) * (live && !brand ? 0.97 : 1));
    return { date, query, page: `https://voltramotors.example${page}`, impressions, clicks: binom(r, impressions, Math.min(0.75, ctrAt(position, brand))), position: Math.round(position * 10) / 10 };
  }).filter((x) => x.impressions > 0);
}

async function insertGa(tenantId: string, rows: Row[]) {
  for (let i = 0; i < rows.length; i += 2000)
    await tx([tenantId], (q) => q.q(
      `insert into ga4_rows (tenant_id, source, property_id, date, hour, channel, source_medium, campaign, landing_page, device, city, sessions, engaged_sessions, users, new_users, views, key_events, leads, purchases, revenue)
       select $1, 'demo', 'demo-property', x.date, x.hour, x.channel, x.source_medium, x.campaign, x.landing_page, x.device, x.city, x.sessions, x.engaged_sessions, x.users, x.new_users, x.views, x.key_events, x.leads, x.purchases, x.revenue
       from jsonb_to_recordset($2::jsonb) as x(date date, hour int, channel text, source_medium text, campaign text, landing_page text, device text, city text, sessions float8, engaged_sessions float8,
         users float8, new_users float8, views float8, key_events float8, leads float8, purchases float8, revenue float8)`, [tenantId, JSON.stringify(rows.slice(i, i + 2000))]));
}

/** Write the synthetic rows only (no snapshots). `now` is injectable so tests are reproducible. */
export async function seedDemoRows(tenantId: string, campaignId: string, now = new Date()): Promise<{ ga4: number; gsc: number; seedDay: string }> {
  const t = await sys<{ is_demo: boolean }>(`select is_demo from tenants where id = $1`, [tenantId]);
  if (!t[0]?.is_demo) throw new Error("Refusing to seed synthetic first-party rows into a brand that is not the demo brand.");
  const c = await tx([tenantId], (q) => q.one<{ start_date: string | null }>(`select to_char(start_date,'YYYY-MM-DD') start_date from campaigns where id = $1`, [campaignId]));
  const ist = new Date(now.getTime() + IST_MS);
  const seedDay = ist.toISOString().slice(0, 10);
  const hourNow = ist.getUTCHours();
  const campaignStart = c?.start_date ?? iso(dayMs(seedDay) - 13 * DAY);
  const ga: Row[] = [];
  for (let age = DAYS - 1; age >= 0; age--) {
    const date = iso(dayMs(seedDay) - age * DAY);
    if (age >= HOURLY_DAYS) ga.push(...dayRows(date, seedDay, campaignStart));
    else for (let h = 0; h < (age === 0 ? hourNow : 24); h++) ga.push(...hourRows(date, h, seedDay, campaignStart));
  }
  const gsc: ReturnType<typeof gscRows> = [];
  for (let age = DAYS - 1; age >= 2; age--) gsc.push(...gscRows(iso(dayMs(seedDay) - age * DAY), seedDay, campaignStart));
  await tx([tenantId], async (q) => {
    await q.q(`delete from ga4_rows where tenant_id = $1 and source = 'demo'`, [tenantId]);
    await q.q(`delete from gsc_rows where tenant_id = $1 and source = 'demo'`, [tenantId]);
  });
  await insertGa(tenantId, ga);
  for (let i = 0; i < gsc.length; i += 2000)
    await tx([tenantId], (q) => q.q(
      `insert into gsc_rows (tenant_id, source, site, date, query, page, clicks, impressions, position)
       select $1, 'demo', 'https://voltramotors.example/', x.date, x.query, x.page, x.clicks, x.impressions, x.position
       from jsonb_to_recordset($2::jsonb) as x(date date, query text, page text, clicks float8, impressions float8, position float8)`, [tenantId, JSON.stringify(gsc.slice(i, i + 2000))]));
  await sys(`analyze ga4_rows`);
  await sys(`analyze gsc_rows`);
  return { ga4: ga.length, gsc: gsc.length, seedDay };
}

/** Demo only: add the hours that have passed since the last stored hour, so the demo funnel keeps filling like a live one. */
export async function topUpDemo(tenantId: string, now = new Date()): Promise<number> {
  const s = await tx([tenantId], (q) => q.one<{ first: string | null; last_date: string | null; last_hour: number | null; start: string | null }>(
    `select to_char(min(date) filter (where hour is not null),'YYYY-MM-DD') first, to_char(max(date),'YYYY-MM-DD') last_date,
            (select max(hour) from ga4_rows where tenant_id = $1 and source = 'demo' and date = (select max(date) from ga4_rows where tenant_id = $1 and source = 'demo')) last_hour,
            (select to_char(start_date,'YYYY-MM-DD') from campaigns where tenant_id = $1 and is_demo order by created_at limit 1) start
     from ga4_rows where tenant_id = $1 and source = 'demo'`, [tenantId]));
  if (!s?.first || !s.last_date) return 0;
  const seedDay = iso(dayMs(s.first) + (HOURLY_DAYS - 1) * DAY);
  const campaignStart = s.start ?? iso(dayMs(seedDay) - 13 * DAY);
  const ist = new Date(now.getTime() + IST_MS);
  const end = dayMs(ist.toISOString().slice(0, 10)) + ist.getUTCHours() * 3600_000; // exclusive: the current hour is still open
  let t = dayMs(s.last_date) + ((s.last_hour ?? 23) + 1) * 3600_000;
  if (end - t > 3 * DAY) t = end - 3 * DAY; // long gap (app was off): fill the last 3 days only — the gap stays a visible gap
  const rows: Row[] = [];
  for (; t < end; t += 3600_000) rows.push(...hourRows(iso(t), new Date(t).getUTCHours(), seedDay, campaignStart));
  if (rows.length) await insertGa(tenantId, rows);
  return rows.length;
}

/** Cross-slice interface: synthetic GA4 + Search Console rows, then one snapshot of each kind. */
export async function seedDemo(tenantId: string, campaignId: string): Promise<void> {
  await seedDemoRows(tenantId, campaignId);
  const { runFunnel } = await import("./index");
  await runFunnel(tenantId, campaignId, { kind: "hourly" });
  await runFunnel(tenantId, campaignId, { kind: "report", withNarrative: true });
}
