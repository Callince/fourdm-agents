import "server-only";
import crypto from "node:crypto";
import { ensurePartitions, sys, tx } from "./db";
import { defaultCategories, generateNotice, hashString } from "@/lib/taxonomy";
import { daysToNextPurchaseEvent, eventsOn } from "@/lib/calendar-reference";
import { runRollup } from "./rollup";

/**
 * Demo brand generator. Everything it writes belongs to a tenant flagged is_demo, and the UI
 * labels that tenant "Demo data" everywhere. It goes through the same tables, the same
 * Rollup Engine and the same scoring as live traffic — only the events are synthetic.
 */

const rnd = mulberry32(20260919);
function mulberry32(a: number) {
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const pick = <T,>(a: T[]) => a[Math.floor(rnd() * a.length)];
function weighted<T>(pairs: [T, number][]): T {
  const total = pairs.reduce((s, p) => s + p[1], 0);
  let r = rnd() * total;
  for (const [v, w] of pairs) if ((r -= w) <= 0) return v;
  return pairs[pairs.length - 1][0];
}
const uuid = () => crypto.randomUUID();
const chance = (p: number) => rnd() < p;

export const DEMO = {
  products: ["Voltra S1", "Voltra S1 Pro", "Voltra X3", "Voltra Cargo C"],
  topics: ["range", "charging", "pricing", "subsidy", "safety", "battery", "service", "test-ride"],
  cities: [
    ["Bengaluru", "Karnataka"], ["Mysuru", "Karnataka"], ["Pune", "Maharashtra"], ["Mumbai", "Maharashtra"], ["Nagpur", "Maharashtra"],
    ["Chennai", "Tamil Nadu"], ["Coimbatore", "Tamil Nadu"], ["Hyderabad", "Telangana"], ["Delhi", "Delhi"], ["Jaipur", "Rajasthan"],
    ["Ahmedabad", "Gujarat"], ["Surat", "Gujarat"], ["Kochi", "Kerala"], ["Lucknow", "Uttar Pradesh"], ["Kolkata", "West Bengal"], ["Indore", "Madhya Pradesh"],
  ] as [string, string][],
  // Brand-uplift test: the range-anxiety video ran only in exposed regions between day 25 and day 40 ago.
  upliftExposed: ["Karnataka", "Maharashtra"],
  upliftHoldout: ["Tamil Nadu", "Telangana"],
};

const FIRST = ["Aarav", "Vihaan", "Aditya", "Arjun", "Sai", "Reyansh", "Ishaan", "Kabir", "Ananya", "Diya", "Priya", "Aadhya", "Meera", "Saanvi", "Kavya", "Rohan", "Nikhil", "Pooja", "Sneha", "Rahul", "Farhan", "Zoya", "Harpreet", "Lakshmi", "Venkat", "Deepa", "Tanvi", "Manish", "Ritu", "Gaurav"];
const LAST = ["Sharma", "Iyer", "Reddy", "Patel", "Nair", "Gupta", "Kulkarni", "Menon", "Singh", "Khan", "Das", "Joshi", "Rao", "Pillai", "Verma", "Chatterjee", "Shah", "Deshmukh", "Naidu", "Bose"];
const SEARCH = [["range", "range"], ["on road price bangalore", "pricing"], ["fame subsidy", "subsidy"], ["charging time", "charging"], ["battery warranty", "battery"], ["s1 pro vs x3", "range"], ["emi", "pricing"], ["service center near me", "service"], ["test ride", "test-ride"], ["home charger cost", "charging"], ["top speed", "range"], ["exchange offer petrol scooter", "pricing"]];
const ZERO = ["hydrogen scooter", "android auto", "cng", "rental"];
const SOURCES: [{ s: string; m: string; c?: string }, number][] = [
  [{ s: "google", m: "cpc", c: "brand_search" }, 14],
  [{ s: "google", m: "cpc", c: "generic_ev_scooter" }, 10],
  [{ s: "meta", m: "paid_social", c: "s1pro_launch" }, 12],
  [{ s: "meta", m: "paid_social", c: "retarget_calculator" }, 6],
  [{ s: "youtube", m: "video", c: "range_anxiety_video" }, 6],
  [{ s: "google", m: "organic" }, 20],
  [{ s: "direct", m: "none" }, 16],
  [{ s: "whatsapp", m: "social" }, 5],
  [{ s: "instagram", m: "social" }, 7],
  [{ s: "bikewale.com", m: "referral" }, 4],
];
const LOST = ["Price too high", "Bought competitor", "Range concerns", "Financing rejected", "No response", "Delayed purchase"];

type Archetype = "bouncer" | "browser" | "researcher" | "comparer" | "deal_seeker" | "ready";

export async function seedDemoTenant(agencyId: string, opts: { days?: number; visitors?: number } = {}) {
  const days = opts.days ?? 365;
  const nVisitors = opts.visitors ?? 12000;
  // Regional seasonality from the reference calendar: demand builds in the ~3 weeks before a
  // purchase-auspicious festival where it is celebrated, and wedding seasons lift the regions they cover.
  const isoDay = (ms: number) => new Date(ms).toISOString().slice(0, 10);
  const festNear = (ms: number, region: string) => {
    const nx = daysToNextPurchaseEvent(isoDay(ms), region);
    return nx && nx.days <= 21 ? { near: 1 - nx.days / 21, days: nx.days, event: nx.event } : null;
  };
  const wedding = (ms: number, region: string) => eventsOn(isoDay(ms), region).some((e) => e.kind === "wedding_season");
  const dayWeight = (ms: number, region: string) => {
    const f = festNear(ms, region);
    return (1 + (f ? 1.1 * f.near : 0)) * (wedding(ms, region) ? 1.25 : 1);
  };
  const now = Date.now();
  const tenantId = uuid();
  const slug = `voltra-demo-${tenantId.slice(0, 6)}`;
  const enabled = defaultCategories(false).concat("social").filter((v, i, a) => a.indexOf(v) === i);
  const notice = generateNotice("Voltra Motors", enabled, [], { contact: "privacy@voltra.example" });

  await sys(
    `insert into tenants (id, agency_id, name, slug, domain, cname_host, cname_status, cname_checked_at, cname_detail, public_key, webhook_secret, settings, setup_step, is_demo)
     values ($1,$2,'Voltra Motors',$3,'voltra.example','id.voltra.example','verified',now(),'Demo tenant — DNS check skipped',$4,$5,$6,7,true)`,
    [
      tenantId, agencyId, slug, `pk_${crypto.randomBytes(12).toString("hex")}`, crypto.randomBytes(24).toString("hex"),
      JSON.stringify({ industry: "Automotive — EV two-wheelers", currency: "INR", timezone: "Asia/Kolkata", country: "IN" }),
    ],
  );

  await tx([tenantId], async (q) => {
    await q.q(
      `insert into tenant_event_config (tenant_id, enabled_categories, notice_version, notice_hash, banner) values ($1,$2,1,$3,$4)`,
      [tenantId, enabled, hashString(notice.text), JSON.stringify({ position: "bottom", accent: "#7c3aed", contact: "privacy@voltra.example" })],
    );
    await q.q(`insert into consent_notices (tenant_id, version, categories, notice, notice_hash) values ($1,1,$2,$3,$4)`, [
      tenantId, enabled, JSON.stringify(notice), hashString(notice.text),
    ]);
    for (const [cat, d] of [["event_raw", 395], ["session_rollup", 395], ["leads", 1095], ["identity", 1095], ["consent_records", 2555], ["research_jobs", 365]] as [string, number][]) {
      await q.q(`insert into retention_policies (tenant_id, data_category, days) values ($1,$2,$3)`, [tenantId, cat, d]);
    }
  });

  // Dealers — two per major city.
  const dealerRows: { id: string; city: string; region: string; sla: number }[] = [];
  await tx([tenantId], async (q) => {
    for (const [city, region] of DEMO.cities) {
      const n = ["Bengaluru", "Pune", "Mumbai", "Delhi", "Hyderabad", "Chennai"].includes(city) ? 2 : 1;
      for (let i = 0; i < n; i++) {
        const id = uuid();
        const name = `${pick(["Green", "Urban", "Spark", "Volt", "Metro", "Prime"])} Voltra ${city}${n > 1 ? ` ${["North", "South"][i]}` : ""}`;
        const sla = pick([15, 30, 30, 45]);
        await q.q(
          `insert into dealers (id, tenant_id, name, city, region, pincode, phone, email, capacity_per_day, sla_minutes) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
          [id, tenantId, name, city, region, String(400000 + Math.floor(rnd() * 199999)), `+91 80${Math.floor(10000000 + rnd() * 89999999)}`,
            `${city.toLowerCase().replace(/\s/g, "")}${i + 1}@dealers.voltra.example`, 8 + Math.floor(rnd() * 16), sla],
        );
        dealerRows.push({ id, city, region, sla });
      }
    }
  });

  await ensurePartitions(new Date(now - (days + 2) * 864e5), new Date(now + 31 * 864e5));

  type Ev = { event_id: string; tenant_id: string; anon_id: string; session_id: string; event_type: string; category: string; url: string; payload: Record<string, unknown>; ts: string; received_at: string };
  const events: Ev[] = [];
  const consents: unknown[][] = [];
  const leadsOut: { anon: string; ts: number; city: string; region: string; product: string; engaged: number; archetype: Archetype; source: string; campaign?: string }[] = [];

  const catOf = (t: string) =>
    ({ page_view: "navigation", scroll_depth: "navigation", time_on_page: "navigation", exit_intent: "navigation", session_start: "session",
      video_play: "media", video_progress: "media", video_complete: "media", brochure_download: "downloads", material_download_complete: "downloads",
      search_query: "search", zero_result_search: "search", search_result_click: "search", filter_applied: "search",
      product_view: "product", spec_sheet_view: "product", comparison_added: "product", comparison_view: "product", price_calculator_use: "product", view_360_rotate: "product",
      form_view: "forms", field_focus: "forms", field_complete: "forms", field_error: "forms", form_abandon: "forms", form_submit: "forms",
      dealer_locator_used: "dealer", dealer_selected: "dealer", get_directions_click: "dealer",
      whatsapp_click_to_chat: "communication", tel_link_click: "communication", callback_request: "communication",
      button_click: "cta", repeated_click: "cta", share_click: "social", menu_click: "structure" } as Record<string, string>)[t] ?? "navigation";

  for (let v = 0; v < nVisitors; v++) {
    const anon = `a_${crypto.randomBytes(10).toString("hex")}`;
    const [city, region] = weighted(DEMO.cities.map((c, i) => [c, i < 9 ? 3 : 1.4] as [[string, string], number]));
    const device = weighted([["mobile", 71], ["desktop", 24], ["tablet", 5]]);
    const browser = device === "mobile" ? weighted([["Chrome", 78], ["Safari", 15], ["Samsung Internet", 7]]) : weighted([["Chrome", 70], ["Edge", 14], ["Safari", 12], ["Firefox", 4]]);
    const archetype = weighted<Archetype>([["bouncer", 30], ["browser", 26], ["researcher", 18], ["comparer", 11], ["deal_seeker", 9], ["ready", 6]]);
    const src = weighted(SOURCES);
    // Rejection-sample the first-visit day by the region's seasonal weight (max weight ≈ 2.6).
    let firstDay = Math.floor(rnd() * days);
    for (let tries = 0; tries < 20 && rnd() * 2.6 > dayWeight(now - (days - firstDay) * 864e5, region); tries++) firstDay = Math.floor(rnd() * days);
    const firstTs = now - (days - firstDay) * 864e5 + Math.floor(rnd() * 864e5 * 0.9);
    // Only consented visitors are tracked at all. Marketing consent is a separate, narrower grant.
    const analyticsOk = chance(0.84);
    if (!analyticsOk) continue;
    const marketingOk = chance(0.63);
    consents.push([uuid(), tenantId, anon, "analytics", true, 1, new Date(firstTs).toISOString()]);
    consents.push([uuid(), tenantId, anon, "marketing", marketingOk, 1, new Date(firstTs).toISOString()]);
    consents.push([uuid(), tenantId, anon, "lead_followup", true, 1, new Date(firstTs).toISOString()]);

    const exposedWindow = (t: number) => t > now - 40 * 864e5 && t < now - 25 * 864e5;
    const upliftBoost = DEMO.upliftExposed.includes(region) ? 1 : 0;
    const nSessions = { bouncer: 1, browser: 1 + Math.floor(rnd() * 2), researcher: 2 + Math.floor(rnd() * 4), comparer: 2 + Math.floor(rnd() * 3), deal_seeker: 2 + Math.floor(rnd() * 3), ready: 1 + Math.floor(rnd() * 3) }[archetype];
    let t = firstTs;
    let engaged = 0;
    let submitted = false;
    const favProduct = weighted([[DEMO.products[0], 30], [DEMO.products[1], 34], [DEMO.products[2], 24], [DEMO.products[3], 12]]);
    const favTopic = pick(DEMO.topics);
    const evening = device === "mobile" ? 0.62 : 0.3;

    for (let s = 0; s < nSessions && t < now; s++) {
      const sid = `s_${crypto.randomBytes(8).toString("hex")}`;
      // shift into IST-shaped hours: mobile skews evening, desktop skews office hours
      const d = new Date(t);
      const hour = chance(evening) ? 13 + Math.floor(rnd() * 5) : 3 + Math.floor(rnd() * 9); // UTC hours ≈ IST 18–23 vs 08–17
      d.setUTCHours(hour, Math.floor(rnd() * 60), Math.floor(rnd() * 60));
      t = Math.min(d.getTime(), now - 60000);
      let ts = t;
      const push = (type: string, payload: Record<string, unknown>, gap = 5 + rnd() * 40) => {
        ts += gap * 1000;
        if (ts > now) return;
        const path = (payload.path as string) || "/";
        events.push({ event_id: uuid(), tenant_id: tenantId, anon_id: anon, session_id: sid, event_type: type, category: catOf(type),
          url: `https://voltra.example${path}`, payload, ts: new Date(ts).toISOString(), received_at: new Date(ts + 2000).toISOString() });
      };
      const inTest = exposedWindow(t) && upliftBoost === 1 && chance(0.35);
      const source = s === 0 ? src : inTest ? { s: "youtube", m: "video", c: "range_anxiety_video" } : weighted<{ s: string; m: string; c?: string }>([[{ s: "direct", m: "none" }, 50], [src, 30], [{ s: "google", m: "organic" }, 20]]);
      const landing = source.c === "s1pro_launch" ? "/models/s1-pro" : source.c === "range_anxiety_video" ? "/stories/range" : source.m === "organic" ? pick(["/", "/models/s1", "/blog/subsidy-guide", "/models/x3"]) : "/";
      push("session_start", { device, browser, geo_city: city, geo_region: region, utm_source: source.s === "direct" ? null : source.s, utm_medium: source.m, utm_campaign: source.c ?? null,
        referrer: source.s === "direct" ? "" : source.m === "organic" ? "https://www.google.com/" : `https://${source.s}.com/`, landing_page: landing, is_new: s === 0 }, 0);
      push("page_view", { path: landing, topic: landing.includes("range") ? "range" : landing.includes("subsidy") ? "subsidy" : undefined, product: landing.includes("s1-pro") ? "Voltra S1 Pro" : landing.includes("x3") ? "Voltra X3" : undefined }, 0.2);
      if (archetype === "bouncer" && chance(0.8)) { push("scroll_depth", { path: landing, depth: 25 }); continue; }

      const depth = { bouncer: 1, browser: 2 + Math.floor(rnd() * 3), researcher: 4 + Math.floor(rnd() * 6), comparer: 4 + Math.floor(rnd() * 5), deal_seeker: 3 + Math.floor(rnd() * 5), ready: 3 + Math.floor(rnd() * 4) }[archetype];
      for (let p = 0; p < depth; p++) {
        const r = rnd();
        if (r < 0.34) {
          const prod = chance(0.6) ? favProduct : pick(DEMO.products);
          const path = `/models/${prod.toLowerCase().replace("voltra ", "").replace(/\s+/g, "-")}`;
          push("page_view", { path, product: prod, topic: "range" });
          push("product_view", { path, product: prod });
          if (chance(0.5)) push("scroll_depth", { path, depth: weighted([[50, 3], [75, 3], [100, 2]]) });
          if (chance(0.25)) push("view_360_rotate", { path, product: prod });
          if (chance(0.22)) push("spec_sheet_view", { path, product: prod });
          engaged += 1;
        } else if (r < 0.5) {
          const topic = chance(0.55) ? favTopic : pick(DEMO.topics);
          const path = `/${topic === "test-ride" ? "book-test-ride" : `learn/${topic}`}`;
          push("page_view", { path, topic });
          push("scroll_depth", { path, depth: weighted([[25, 2], [50, 3], [75, 3], [100, 2]]) });
          push("time_on_page", { path, seconds: 20 + Math.floor(rnd() * 160) });
          engaged += 0.6;
        } else if (r < 0.6) {
          const vid = pick(["range_real_world", "charging_explained", "s1pro_launch_film"]);
          push("video_play", { path: "/stories/range", video_id: vid, topic: "range" });
          const watch = weighted([[25, 3], [50, 3], [75, 2], [100, inTest ? 5 : 2]]);
          for (const pct of [25, 50, 75, 100].filter((x) => x <= watch)) push("video_progress", { path: "/stories/range", video_id: vid, percent: pct }, 15);
          if (watch === 100) push("video_complete", { path: "/stories/range", video_id: vid });
          engaged += watch / 100;
        } else if (r < 0.7) {
          const [term, topic] = pick(SEARCH);
          push("search_query", { path: "/search", term, topic, results: 6 + Math.floor(rnd() * 20) });
          if (chance(0.6)) push("search_result_click", { path: "/search", term });
          if (chance(0.07)) push("zero_result_search", { path: "/search", term: pick(ZERO) });
        } else if (r < 0.78 && ["comparer", "researcher", "ready"].includes(archetype)) {
          const pair = [favProduct, pick(DEMO.products.filter((x) => x !== favProduct))];
          push("comparison_added", { path: "/compare", product: pair[0] });
          push("comparison_added", { path: "/compare", product: pair[1] });
          push("comparison_view", { path: "/compare", products: pair });
          engaged += 1.2;
        } else if (r < 0.86) {
          push("brochure_download", { path: "/downloads", download_type: weighted([["brochure", 5], ["spec-sheet", 3], ["price-list", 3], ["warranty-doc", 1]]), product: favProduct });
          engaged += 1;
        } else if (r < 0.93 && ["deal_seeker", "ready", "comparer"].includes(archetype)) {
          push("page_view", { path: "/emi-calculator", topic: "pricing" });
          push("price_calculator_use", { path: "/emi-calculator", product: favProduct, tenure: pick([12, 24, 36]) });
          engaged += 1.5;
        } else {
          push("button_click", { path: "/", button_id: "cta_offers", label: pick(["View offers", "Book a test ride", "Check subsidy", "Find a dealer"]) });
          if (chance(0.04)) push("repeated_click", { path: "/book-test-ride", button_id: "cta_submit", label: "Book a test ride" });
        }
      }

      const season = (1 + 0.8 * (festNear(t, region)?.near ?? 0)) * (wedding(t, region) ? 1.2 : 1);
      const intentP = Math.min(0.9, { bouncer: 0, browser: 0.03, researcher: 0.14, comparer: 0.22, deal_seeker: 0.3, ready: 0.55 }[archetype] * (1 + (inTest ? 0.8 : 0)) * season);
      if (chance(intentP)) {
        push("dealer_locator_used", { path: "/dealers", query: city });
        if (chance(0.7)) push("dealer_selected", { path: "/dealers", city });
        if (chance(0.3)) push("get_directions_click", { path: "/dealers", city });
        engaged += 2;
      }
      if (chance(intentP * 0.5)) { push("whatsapp_click_to_chat", { path: "/" }); engaged += 1.5; }

      // Test-ride form: the phone field is the real friction point in this demo brand.
      const formP = Math.min(0.9, { bouncer: 0, browser: 0.02, researcher: 0.1, comparer: 0.16, deal_seeker: 0.22, ready: 0.62 }[archetype] * (1 + (inTest ? 0.9 : 0)) * season);
      if (!submitted && chance(formP)) {
        const form = "test_ride";
        push("page_view", { path: "/book-test-ride", topic: "test-ride" });
        push("form_view", { path: "/book-test-ride", form_id: form });
        const fields = ["name", "phone", "city", "model", "preferred_date"];
        let reached = "";
        let abandoned = false;
        for (const f of fields) {
          push("field_focus", { path: "/book-test-ride", form_id: form, field: f }, 3 + rnd() * 8);
          reached = f;
          const quit = f === "phone" ? 0.2 : f === "preferred_date" ? 0.08 : 0.03;
          if (f === "phone" && chance(0.18)) push("field_error", { path: "/book-test-ride", form_id: form, field: f });
          if (chance(quit)) { abandoned = true; break; }
          push("field_complete", { path: "/book-test-ride", form_id: form, field: f }, 2 + rnd() * 6);
        }
        if (abandoned) push("form_abandon", { path: "/book-test-ride", form_id: form, last_field: reached });
        else {
          push("form_submit", { path: "/book-test-ride", form_id: form, product: favProduct });
          submitted = true;
          leadsOut.push({ anon, ts: Math.min(ts, now - 60000), city, region, product: favProduct, engaged, archetype, source: source.s, campaign: source.c });
        }
      }
      if (chance(0.25)) push("exit_intent", { path: "/" });
      t += (1 + rnd() * 9) * 864e5;
    }
  }

  // Bulk insert events (chunked JSON → recordset: one round trip per 4k rows).
  for (let i = 0; i < events.length; i += 4000) {
    const chunk = events.slice(i, i + 4000);
    await tx([tenantId], (q) =>
      q.q(
        `insert into event_raw (event_id, tenant_id, anon_id, session_id, event_type, category, url, payload, ts, received_at)
         select event_id, tenant_id, anon_id, session_id, event_type, category, url, payload, ts, received_at
           from jsonb_to_recordset($1::jsonb) as x(event_id uuid, tenant_id uuid, anon_id text, session_id text, event_type text, category text, url text, payload jsonb, ts timestamptz, received_at timestamptz)
         on conflict do nothing`,
        [JSON.stringify(chunk)],
      ),
    );
  }
  await tx([tenantId], async (q) => {
    for (let i = 0; i < consents.length; i += 3000) {
      const rows = consents.slice(i, i + 3000).map(([id, tid, anon, cat, granted, ver, at]) => ({ id, tenant_id: tid, anon_id: anon, category: cat, granted, notice_version: ver, granted_at: at }));
      await q.q(
        `insert into consent_records (id, tenant_id, anon_id, category, granted, notice_version, granted_at)
         select * from jsonb_to_recordset($1::jsonb) as x(id uuid, tenant_id uuid, anon_id text, category text, granted boolean, notice_version int, granted_at timestamptz)`,
        [JSON.stringify(rows)],
      );
    }
    await q.q(
      `insert into visitors (tenant_id, anon_id, first_seen, last_seen)
       select tenant_id, anon_id, min(ts), max(ts) from event_raw where tenant_id = $1 group by 1, 2 on conflict do nothing`,
      [tenantId],
    );
  });

  // Leads + identities + outcomes. Outcomes correlate with pre-form engagement (that is the
  // signal the Post-Conversion Correlation and lead scoring are meant to find).
  const leadIds: string[] = [];
  await tx([tenantId], async (q) => {
    for (const l of leadsOut) {
      const name = `${pick(FIRST)} ${pick(LAST)}`;
      const phone = `+9199${String(Math.floor(rnd() * 1e8)).padStart(8, "0")}`;
      const email = chance(0.6) ? `${name.toLowerCase().replace(/\s/g, ".")}.${phone.slice(-5)}@example.com` : null;
      const idn = await q.one<{ id: string }>(
        `insert into identities (tenant_id, phone, email, phone_sha256, email_sha256) values ($1,$2,$3,$4,$5)
         on conflict (tenant_id, phone) where phone is not null do update set phone = excluded.phone returning id`,
        [tenantId, phone, email, sha(phone), email ? sha(email) : null],
      );
      await q.q(`insert into identity_links (tenant_id, identity_id, anon_id, source, linked_at) values ($1,$2,$3,'web_form',$4) on conflict do nothing`, [tenantId, idn!.id, l.anon, new Date(l.ts).toISOString()]);
      await q.q(`update visitors set identity_id = $3 where tenant_id = $1 and anon_id = $2`, [tenantId, l.anon, idn!.id]);
      const msg = weighted([
        [`Want a test ride of the ${l.product} this weekend. Planning to buy within a month, budget around 1.4 lakh.`, 2],
        [`What is the on-road price of ${l.product} in ${l.city}? Is subsidy available?`, 3],
        [`Interested in ${l.product}. Please call after 6 pm.`, 3],
        [`Need EMI options for ${l.product}, looking to buy before Diwali.`, 2],
        [`Just checking the range. Maybe next year.`, 1.5],
        [``, 2],
      ]);
      const dealer = dealerRows.find((d) => d.city === l.city) ?? dealerRows.find((d) => d.region === l.region) ?? pick(dealerRows);
      const age = (now - l.ts) / 864e5;
      const fest = festNear(l.ts, l.region);
      const p = Math.min(0.66, 0.05 + l.engaged * 0.035 + (l.archetype === "ready" ? 0.18 : 0) + (fest ? 0.08 * fest.near : 0) + (DEMO.upliftExposed.includes(l.region) && l.ts > now - 40 * 864e5 && l.ts < now - 25 * 864e5 ? 0.06 : 0));
      let status = "new";
      let outcome: null | { converted: boolean; price?: string; ttc: number; lost?: string } = null;
      if (age > 12) {
        const conv = chance(p);
        status = conv ? "won" : "lost";
        outcome = { converted: conv, price: conv ? weighted([["₹1.0–1.2L", 3], ["₹1.2–1.5L", 4], ["₹1.5L+", 2]]) : undefined, ttc: conv && fest ? Math.max(1, Math.min(Math.round(3 + rnd() * 18), fest.days - Math.floor(rnd() * 2))) : Math.round(3 + rnd() * 18), lost: conv ? undefined : weighted(LOST.map((x, i) => [x, [4, 3, 2, 1, 3, 2][i]] as [string, number])) };
        // A close-out can't be dated in the future: those deals are still being negotiated.
        if (l.ts + outcome.ttc * 864e5 > now - 3600e3) {
          outcome = null;
          status = "negotiation";
        }
      } else if (age > 0.3) status = weighted([["contacted", 3], ["visit_scheduled", 3], ["negotiation", 2]]);
      else status = chance(0.5) ? "assigned" : "new";
      const assignedAt = status === "new" ? null : new Date(l.ts + 60000);
      const firstContact = ["new", "assigned"].includes(status) ? null : new Date(l.ts + 60000 + (chance(0.72) ? rnd() * dealer.sla : dealer.sla + rnd() * 90) * 60000);
      const lead = await q.one<{ id: string }>(
        `insert into leads (tenant_id, anon_id, identity_id, name, phone, email, city, region, product_interest, message, source, utm, status,
            dealer_id, assigned_at, first_contact_at, sla_due_at, created_at, updated_at)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'web_form',$11,$12,$13,$14,$15,$16,$17,$17) returning id`,
        [tenantId, l.anon, idn!.id, name, phone, email, l.city, l.region, l.product, msg || null, JSON.stringify({ utm_source: l.source, utm_campaign: l.campaign ?? null }),
          status, status === "new" ? null : dealer.id, assignedAt?.toISOString() ?? null, firstContact?.toISOString() ?? null,
          new Date(l.ts + 60000 + dealer.sla * 60000).toISOString(), new Date(l.ts).toISOString()],
      );
      leadIds.push(lead!.id);
      await q.q(`insert into lead_events (tenant_id, lead_id, kind, detail, actor, created_at) values ($1,$2,'created',$3,'system',$4)`, [tenantId, lead!.id, JSON.stringify({ source: "web_form" }), new Date(l.ts).toISOString()]);
      if (outcome) {
        await q.q(
          `insert into deal_outcomes (lead_id, tenant_id, converted, price_band, time_to_close_days, lost_reason, recorded_by, recorded_at) values ($1,$2,$3,$4,$5,$6,'dealer',$7)`,
          [lead!.id, tenantId, outcome.converted, outcome.price ?? null, outcome.ttc, outcome.lost ?? null, new Date(l.ts + outcome.ttc * 864e5).toISOString()],
        );
      }
    }
  });

  await runRollup(tenantId, "manual", { full: true });

  // Score every lead with the same engine live leads use (rule path; no model call during seeding).
  try {
    const { scoreLead } = await import("./leads/qualify");
    for (const id of leadIds) await scoreLead(tenantId, id, { allowLLM: false });
    // Train the tenant's scoring model on the demo outcomes, exactly as the nightly job would.
    const { retrainModel } = await import("./leads/outcomes");
    await retrainModel(tenantId, "seed");
  } catch (e) {
    console.warn("[seed] lead scoring skipped:", (e as Error).message);
  }

  // Cross-domain demo inputs (all labelled synthetic in the UI) — each step is independent.
  await sys(`analyze`).catch(() => {});
  const steps: [string, () => Promise<unknown>][] = [
    ["search visibility", async () => (await import("./s2s/demo")).seedDemoVisibility(tenantId)],
    ["brand mentions", async () => (await import("./sentiment/demo")).seedDemoMentions(tenantId)],
    ["benchmarks", async () => (await import("./benchmarks/jobs")).enableDemoBenchmarks(tenantId, "auto_2w_ev")],
  ];
  for (const [name, fn] of steps) {
    try {
      await fn();
    } catch (e) {
      console.warn(`[seed] demo ${name} skipped:`, (e as Error).message);
    }
  }

  return { tenantId, slug, events: events.length, leads: leadIds.length, visitors: nVisitors };
}

const sha = (s: string) => crypto.createHash("sha256").update(s.trim().toLowerCase()).digest("hex");
