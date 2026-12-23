/** The demo brief (synthetic brand). Used by the demo seeder and by every test fixture. */
export const DEMO_BRAND = "Voltra Motors";
export const DEMO_DOMAIN = "voltramotors.example";
export function demoBrief(today = new Date()) {
  const iso = (d: Date) => d.toISOString().slice(0, 10);
  // The audit window: the six full months that ended last month. The six months before it are the brand's own benchmark.
  const end = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), 0));
  const start = new Date(Date.UTC(end.getUTCFullYear(), end.getUTCMonth() - 5, 1));
  const nextStart = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth() + 1, 1));
  const nextEnd = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth() + 4, 0));
  return {
    name: "Voltra S2 — performance audit, last 6 months",
    brand: DEMO_BRAND,
    category: "Electric two-wheelers (scooters)",
    brand_url: `https://${DEMO_DOMAIN}`,
    landing_urls: [`https://${DEMO_DOMAIN}/s2`, `https://${DEMO_DOMAIN}/s2/test-ride`, `https://${DEMO_DOMAIN}/exchange-offer`],
    start_date: iso(start),
    end_date: iso(end),
    geography: "India — Bengaluru, Chennai, Hyderabad, Pune, Kochi",
    languages: "English",
    competitors: [
      { name: "Ather Energy", url: "https://www.atherenergy.com" },
      { name: "Ola Electric", url: "https://www.olaelectric.com" },
      { name: "TVS iQube", url: "https://www.tvsmotor.com" },
      { name: "Bajaj Chetak", url: "https://www.chetak.com" },
      { name: "Hero Vida", url: "https://www.vidaworld.com" },
    ],
    objective: "Generate qualified test-ride enquiries for the Voltra S2 in five cities at a cost per qualified lead under ₹1,400, while growing brand search.",
    objective_type: "leads" as const,
    kpis_promised: [{ kpi: "Test-ride leads", target: 9000, unit: "leads" }, { kpi: "Cost per lead", target: 650, unit: "INR" }, { kpi: "Qualified lead rate", target: 45, unit: "%" }],
    audit_question: "Which campaigns earned their budget, where did the funnel lose people, and how should the next quarter's budget be split?",
    budget_text: "₹60 lakh over six months across Meta and Google",
    budget: { currency: "INR", total: 6000000 },
    business_value: { currency: "INR", lead_value: 1800, lead_to_sale_pct: 6, aov: 125000 },
    brand_terms: ["Voltra", "Voltra Motors", "Voltra S2", "Voltra S1"],
    platforms: ["meta", "google_ads", "organic_social", "search"],
    next_campaign: { start_date: iso(nextStart), end_date: iso(nextEnd), budget: 3300000, notes: "Festive quarter. Same five cities; Coimbatore may be added." },
    naming_hint: "VM_<Funnel>_<Objective>_<Theme>_<Audience>_<Geo>, e.g. VM_BOFU_Leads_TestRide_LAL-1pc_BLR",
    depth: "standard" as const,
    cost_cap_usd: 2.5,
    modelled_ok: true,
  };
}
