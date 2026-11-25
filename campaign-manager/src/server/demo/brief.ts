/** The demo brief (synthetic brand). Used by the demo seeder and by every test fixture. */
export const DEMO_BRAND = "Voltra Motors";
export function demoBrief(today = new Date()) {
  const iso = (d: Date) => d.toISOString().slice(0, 10);
  const start = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), 1));
  const end = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth() + 3, 0));
  return {
    name: "Voltra S2 launch — lead generation",
    brand: DEMO_BRAND,
    category: "Electric two-wheelers (scooters)",
    brand_url: "https://voltramotors.example",
    landing_url: "https://voltramotors.example/s2/test-ride",
    start_date: iso(start),
    end_date: iso(end),
    geography: "India — Bengaluru, Chennai, Hyderabad, Pune, Kochi",
    competitors: [
      { name: "Ather Energy", url: "https://www.atherenergy.com" },
      { name: "Ola Electric", url: "https://www.olaelectric.com" },
      { name: "TVS iQube", url: "https://www.tvsmotor.com/electric-scooters/tvs-iqube" },
      { name: "Bajaj Chetak", url: "https://www.chetak.com" },
    ],
    budget_text: "Total 45 lakh\nMonth 1: 12 lakh\nMonth 2: 18 lakh\nMonth 3: 15 lakh",
    objective: "Generate 6,000 qualified test-ride leads for the Voltra S2 across five cities at a blended CPL under ₹750, and lift branded search by 25% over the quarter.",
    mediums: [
      { platform: "Meta", sub: "Facebook Feed" }, { platform: "Meta", sub: "Instagram Reels" }, { platform: "Meta", sub: "Lead forms (Instant Forms)" },
      { platform: "Google", sub: "Search" }, { platform: "Google", sub: "Performance Max" }, { platform: "Google", sub: "YouTube (Demand Gen)" },
      { platform: "Google", sub: "Maps / Local" }, { platform: "Programmatic", sub: "CTV / OTT" }, { platform: "WhatsApp", sub: "Click-to-WhatsApp ads" },
    ],
  };
}
