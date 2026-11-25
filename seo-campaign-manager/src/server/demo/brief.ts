/** The demo brief (synthetic brand). Used by the demo seeder and by every test fixture. */
export const DEMO_BRAND = "Voltra Motors";
export const DEMO_DOMAIN = "voltramotors.example";
export function demoBrief(today = new Date()) {
  const iso = (d: Date) => d.toISOString().slice(0, 10);
  const start = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), 1));
  const end = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth() + 6, 0));
  return {
    name: "Voltra — organic growth, 6 months",
    brand: DEMO_BRAND,
    category: "Electric two-wheelers (scooters)",
    brand_url: `https://${DEMO_DOMAIN}`,
    site_scope: "domain" as const,
    priority_pages: [`https://${DEMO_DOMAIN}/s2`, `https://${DEMO_DOMAIN}/s2/test-ride`, `https://${DEMO_DOMAIN}/dealers`],
    start_date: iso(start),
    end_date: iso(end),
    geography: "India — Bengaluru, Chennai, Hyderabad, Pune, Kochi",
    languages: "English",
    competitors: [
      { name: "Ather Energy", url: "https://www.atherenergy.com" },
      { name: "Ola Electric", url: "https://www.olaelectric.com" },
      { name: "TVS iQube", url: "https://www.tvsmotor.com" },
      { name: "Bajaj Chetak", url: "https://www.chetak.com" },
    ],
    objective: "Grow non-brand organic clicks by 60% and organic test-ride enquiries by 40% in six months, and enter the top 3 for electric-scooter buying keywords in our five cities.",
    targets: { non_brand_clicks: 64000, leads: 2100, sov_pct: 12, named_keywords: ["electric scooter", "best electric scooter in india", "electric scooter price"] },
    business_value: { currency: "INR", lead_value: 1800, lead_to_sale_pct: 6, aov: 125000 },
    platform: { cms: "Headless (Next.js / Nuxt / other)", who_can_change: "In-house developer (part time) and one content writer", content_per_month: 12, dev_hours_per_month: 40 },
    seed_keywords: ["electric scooter", "e scooter", "electric scooter price", "electric scooter range", "electric scooter subsidy", "ev scooter charging", "electric scooter showroom near me"],
    brand_terms: ["Voltra", "Voltra Motors", "Voltra S2", "Voltra S1"],
    negative_terms: ["fire", "recall"],
    scope: ["onpage", "technical", "backlinks", "ai", "local", "media"] as const,
    depth: "standard" as const,
  };
}
