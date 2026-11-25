/**
 * Reference calendar of Indian festivals and wedding seasons that move vehicle, gold and
 * durables demand — the default "calendar" data input for the Festival Timing analysis.
 *
 * IMPORTANT: lunar/solar festival dates shift every year and some vary by region or by the
 * almanac followed. These are reference dates (verified: false) — each brand can review, edit,
 * add its own events (sales, subsidy changes, launches) or import holidays from a calendar API.
 * `regions` uses Indian state names exactly as they appear in leads.region / geo_region;
 * "ALL" means a national event.
 */

export type CalEvent = {
  key: string;
  name: string;
  start: string; // YYYY-MM-DD
  end: string; // inclusive
  regions: string[];
  kind: "festival" | "wedding_season" | "sale" | "custom" | "launch" | "subsidy";
  purchase: boolean; // traditionally auspicious for purchases (vehicles, gold, durables)
  verified: boolean;
  note?: string;
};

const ALL = ["ALL"];
const NORTH = ["Delhi", "Uttar Pradesh", "Rajasthan", "Madhya Pradesh", "Haryana", "Punjab", "Bihar", "Gujarat", "Maharashtra"];
const SOUTH_TN = ["Tamil Nadu"];

const ev = (key: string, name: string, start: string, end: string, regions: string[], kind: CalEvent["kind"], purchase: boolean, note?: string): CalEvent => ({
  key, name, start, end, regions, kind, purchase, verified: false, note,
});

export const REFERENCE_EVENTS: CalEvent[] = [
  // ── 2025 ──
  ev("pongal-2025", "Pongal / Makar Sankranti", "2025-01-14", "2025-01-17", ["Tamil Nadu", "Karnataka", "Telangana", "Andhra Pradesh", "Gujarat", "Maharashtra"], "festival", true),
  ev("holi-2025", "Holi", "2025-03-14", "2025-03-14", ["Delhi", "Uttar Pradesh", "Rajasthan", "Madhya Pradesh", "Bihar", "Haryana", "Gujarat"], "festival", false),
  ev("ugadi-2025", "Gudi Padwa / Ugadi", "2025-03-30", "2025-03-30", ["Maharashtra", "Karnataka", "Telangana", "Andhra Pradesh"], "festival", true, "New-year; strong day for vehicle deliveries"),
  ev("eid-fitr-2025", "Eid al-Fitr", "2025-03-31", "2025-03-31", ALL, "festival", false),
  ev("vishu-bihu-baisakhi-2025", "Vishu / Bihu / Baisakhi / Tamil New Year", "2025-04-13", "2025-04-14", ["Kerala", "Assam", "Punjab", "Tamil Nadu"], "festival", true),
  ev("akshaya-tritiya-2025", "Akshaya Tritiya", "2025-04-30", "2025-04-30", ALL, "festival", true, "Auspicious purchase day nationally"),
  ev("ganesh-2025", "Ganesh Chaturthi", "2025-08-27", "2025-09-06", ["Maharashtra", "Karnataka", "Telangana", "Goa", "Gujarat"], "festival", true),
  ev("onam-2025", "Onam", "2025-08-26", "2025-09-05", ["Kerala"], "festival", true, "Thiruvonam on the last day"),
  ev("navratri-2025", "Navratri / Durga Puja", "2025-09-22", "2025-10-01", ["Gujarat", "West Bengal", "Maharashtra", "Delhi", "Uttar Pradesh", "Madhya Pradesh", "Rajasthan"], "festival", true),
  ev("dussehra-2025", "Dussehra / Vijayadashami", "2025-10-02", "2025-10-02", ALL, "festival", true, "Mysuru Dasara in Karnataka"),
  ev("dhanteras-2025", "Dhanteras", "2025-10-18", "2025-10-18", ALL, "festival", true, "Peak day for vehicle and gold purchases"),
  ev("diwali-2025", "Diwali", "2025-10-20", "2025-10-22", ALL, "festival", true),
  ev("chhath-2025", "Chhath Puja", "2025-10-27", "2025-10-28", ["Bihar", "Uttar Pradesh", "Delhi"], "festival", false),
  ev("christmas-2025", "Christmas", "2025-12-25", "2025-12-25", ["Kerala", "Goa"], "festival", false),
  // ── 2026 ──
  ev("pongal-2026", "Pongal / Makar Sankranti", "2026-01-14", "2026-01-17", ["Tamil Nadu", "Karnataka", "Telangana", "Andhra Pradesh", "Gujarat", "Maharashtra"], "festival", true),
  ev("holi-2026", "Holi", "2026-03-04", "2026-03-04", ["Delhi", "Uttar Pradesh", "Rajasthan", "Madhya Pradesh", "Bihar", "Haryana", "Gujarat"], "festival", false),
  ev("ugadi-2026", "Gudi Padwa / Ugadi", "2026-03-19", "2026-03-19", ["Maharashtra", "Karnataka", "Telangana", "Andhra Pradesh"], "festival", true, "New-year; strong day for vehicle deliveries"),
  ev("eid-fitr-2026", "Eid al-Fitr", "2026-03-20", "2026-03-20", ALL, "festival", false),
  ev("vishu-bihu-baisakhi-2026", "Vishu / Bihu / Baisakhi / Tamil New Year", "2026-04-14", "2026-04-15", ["Kerala", "Assam", "Punjab", "Tamil Nadu"], "festival", true),
  ev("akshaya-tritiya-2026", "Akshaya Tritiya", "2026-04-20", "2026-04-20", ALL, "festival", true, "Auspicious purchase day nationally"),
  ev("independence-sales-2026", "Independence Day sales", "2026-08-13", "2026-08-16", ALL, "sale", true),
  ev("onam-2026", "Onam", "2026-08-17", "2026-08-26", ["Kerala"], "festival", true, "Thiruvonam on the last day"),
  ev("raksha-bandhan-2026", "Raksha Bandhan", "2026-08-28", "2026-08-28", NORTH, "festival", false),
  ev("ganesh-2026", "Ganesh Chaturthi", "2026-09-14", "2026-09-24", ["Maharashtra", "Karnataka", "Telangana", "Goa", "Gujarat"], "festival", true),
  ev("navratri-2026", "Navratri / Durga Puja", "2026-10-11", "2026-10-19", ["Gujarat", "West Bengal", "Maharashtra", "Delhi", "Uttar Pradesh", "Madhya Pradesh", "Rajasthan"], "festival", true),
  ev("dussehra-2026", "Dussehra / Vijayadashami", "2026-10-20", "2026-10-20", ALL, "festival", true, "Mysuru Dasara in Karnataka"),
  ev("dhanteras-2026", "Dhanteras", "2026-11-06", "2026-11-06", ALL, "festival", true, "Peak day for vehicle and gold purchases"),
  ev("diwali-2026", "Diwali", "2026-11-08", "2026-11-10", ALL, "festival", true),
  ev("chhath-2026", "Chhath Puja", "2026-11-15", "2026-11-16", ["Bihar", "Uttar Pradesh", "Delhi"], "festival", false),
  ev("christmas-2026", "Christmas", "2026-12-25", "2026-12-25", ["Kerala", "Goa"], "festival", false),
  ev("pongal-2027", "Pongal / Makar Sankranti", "2027-01-14", "2027-01-17", ["Tamil Nadu", "Karnataka", "Telangana", "Andhra Pradesh", "Gujarat", "Maharashtra"], "festival", true),

  // ── Wedding seasons (coarse; muhurat dates vary by almanac and community) ──
  ev("wedding-north-2025a", "Wedding season (north & west)", "2025-01-15", "2025-03-13", NORTH, "wedding_season", true),
  ev("wedding-north-2025b", "Wedding season (north & west)", "2025-04-14", "2025-06-08", NORTH, "wedding_season", true),
  ev("wedding-north-2025c", "Wedding season (north & west)", "2025-11-02", "2025-12-14", NORTH, "wedding_season", true, "Opens after Dev Uthani Ekadashi"),
  ev("wedding-north-2026a", "Wedding season (north & west)", "2026-01-15", "2026-03-10", NORTH, "wedding_season", true),
  ev("wedding-north-2026b", "Wedding season (north & west)", "2026-04-21", "2026-06-15", NORTH, "wedding_season", true),
  ev("wedding-north-2026c", "Wedding season (north & west)", "2026-11-20", "2026-12-14", NORTH, "wedding_season", true, "Opens after Dev Uthani Ekadashi"),
  ev("wedding-tn-2025", "Wedding season (Thai & Chithirai–Vaikasi)", "2025-01-15", "2025-06-10", SOUTH_TN, "wedding_season", true),
  ev("wedding-tn-2025b", "Wedding season (Aavani)", "2025-08-18", "2025-09-16", SOUTH_TN, "wedding_season", true),
  ev("wedding-tn-2026", "Wedding season (Thai & Chithirai–Vaikasi)", "2026-01-15", "2026-06-10", SOUTH_TN, "wedding_season", true),
  ev("wedding-tn-2026b", "Wedding season (Aavani)", "2026-08-17", "2026-09-16", SOUTH_TN, "wedding_season", true),
];

/** Events touching a region on a date (inclusive), with "ALL" matching every region. */
export function eventsOn(dateIso: string, region: string | null, events: CalEvent[] = REFERENCE_EVENTS) {
  const d = dateIso.slice(0, 10);
  return events.filter((e) => d >= e.start && d <= e.end && (e.regions.includes("ALL") || (region != null && e.regions.includes(region))));
}

/** Days until the next purchase-auspicious event for a region (for pre-festival research windows). */
export function daysToNextPurchaseEvent(dateIso: string, region: string | null, events: CalEvent[] = REFERENCE_EVENTS) {
  const t = Date.parse(dateIso.slice(0, 10));
  let best: { days: number; event: CalEvent } | null = null;
  for (const e of events) {
    if (!e.purchase || e.kind === "wedding_season") continue;
    if (!(e.regions.includes("ALL") || (region != null && e.regions.includes(region)))) continue;
    const days = Math.round((Date.parse(e.start) - t) / 864e5);
    if (days >= 0 && (!best || days < best.days)) best = { days, event: e };
  }
  return best;
}
