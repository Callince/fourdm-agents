/** Voltra Motors demo-site content. Fictional brand; figures are illustrative. */

export type Model = {
  slug: string;
  name: string;
  short: string;
  tagline: string;
  price: number;
  range: number;
  topSpeed: number;
  battery: number;
  accel: string;
  charge: string;
  weight: number;
  boot: number;
  hue: [string, string];
  colours: string[];
  blurb: string;
  highlights: string[];
};

export const MODELS: Model[] = [
  {
    slug: "s1", name: "Voltra S1", short: "S1", tagline: "The everyday electric.", price: 99_999, range: 151, topSpeed: 90, battery: 3.0,
    accel: "0–40 km/h in 3.3 s", charge: "0–80% in 4 h 30 min (home)", weight: 108, boot: 30, hue: ["#22d3ee", "#6366f1"],
    colours: ["Glacier White", "Midnight Blue", "Volt Lime"],
    blurb: "A light, nimble city scooter that makes the daily commute effortless — and costs about ₹0.25 a kilometre to run.",
    highlights: ["151 km certified range", "Portable 750 W charger in the box", "7-inch colour display", "Keyless start"],
  },
  {
    slug: "s1-pro", name: "Voltra S1 Pro", short: "S1 Pro", tagline: "More range. More everything.", price: 1_34_999, range: 195, topSpeed: 120, battery: 4.0,
    accel: "0–40 km/h in 2.6 s", charge: "0–80% in 50 min (Volt Fast)", weight: 116, boot: 34, hue: ["#a78bfa", "#ec4899"],
    colours: ["Porcelain", "Jet Black", "Coral Red", "Neon Mint"],
    blurb: "Our best-selling flagship: a 4 kWh pack, cruise control and fast charging for riders who want to go further without thinking about it.",
    highlights: ["195 km certified range", "Volt Fast charging — 50 min to 80%", "Cruise control + hill hold", "Dual-channel ABS"],
  },
  {
    slug: "x3", name: "Voltra X3", short: "X3", tagline: "Built for the long way home.", price: 1_49_999, range: 212, topSpeed: 125, battery: 4.5,
    accel: "0–40 km/h in 2.4 s", charge: "0–80% in 55 min (Volt Fast)", weight: 124, boot: 28, hue: ["#f59e0b", "#ef4444"],
    colours: ["Sandstorm", "Graphite", "Racing Orange"],
    blurb: "A touring scooter with a long-travel suspension, a bigger pack and a riding position made for highways and weekend breaks.",
    highlights: ["212 km certified range", "Long-travel suspension", "Turn-by-turn navigation", "Tyre-pressure monitoring"],
  },
  {
    slug: "cargo-c", name: "Voltra Cargo C", short: "Cargo C", tagline: "Earns its keep every kilometre.", price: 1_19_999, range: 140, topSpeed: 70, battery: 3.5,
    accel: "0–40 km/h in 4.1 s", charge: "Swappable pack — 2 min at Volt Swap", weight: 132, boot: 60, hue: ["#34d399", "#0ea5e9"],
    colours: ["Fleet White", "Signal Yellow"],
    blurb: "A commercial workhorse with a 150 kg payload, swappable batteries and fleet telematics for delivery businesses.",
    highlights: ["150 kg payload", "Battery swap in 2 minutes", "Fleet telematics dashboard", "Reinforced chassis"],
  },
];

export const modelBySlug = (s: string) => MODELS.find((m) => m.slug === s);

export const inr = (n: number) => `₹${Math.round(n).toLocaleString("en-IN")}`;

export type Article = { topic: string; title: string; dek: string; minutes: number; sections: { h: string; p: string[] }[]; related: string[] };

export const ARTICLES: Article[] = [
  {
    topic: "range", title: "How far will it really go?", dek: "Certified range, real-world range, and the five things that change it.", minutes: 5, related: ["s1-pro", "x3"],
    sections: [
      { h: "Certified vs real-world", p: ["Every Voltra is tested on the Indian Driving Cycle (IDC), which is how the 151, 195 and 212 km figures are measured. It is a standard cycle so you can compare scooters fairly — but it is gentler than a Bengaluru rush hour.", "In mixed city riding in Eco mode, owners typically see 80–85% of the certified number. Sport mode at highway speeds brings that closer to 65%."] },
      { h: "What changes your range", p: ["Speed matters most: air resistance grows with the square of speed. Then come rider and pillion weight, tyre pressure, gradient and temperature. A properly inflated tyre alone is worth 4–6%.", "Regenerative braking returns energy every time you slow down, which is why stop-go traffic is kinder to range than you might expect."] },
      { h: "Our honest estimate", p: ["For a 25 km daily commute, an S1 needs charging about twice a week; an S1 Pro, once. Use the range estimator on each model page to try your own route."] },
    ],
  },
  {
    topic: "charging", title: "Charging, made simple", dek: "Home, office and Volt Fast — what each costs and how long it takes.", minutes: 4, related: ["s1-pro", "s1"],
    sections: [
      { h: "At home", p: ["Every Voltra ships with a portable charger that works from a standard 5 A socket. Plug in when you get home; you wake up to a full battery. A full S1 charge uses about 3 units of electricity — roughly ₹25."] },
      { h: "Volt Fast network", p: ["S1 Pro and X3 support Volt Fast, which adds 50 km in about 15 minutes. There are 1,800+ Volt Fast points across 120 cities, shown live in the app."] },
      { h: "Looking after the battery", p: ["Daily charging to 80% and topping up to 100% before long rides is the sweet spot. The battery management system handles the rest."] },
    ],
  },
  {
    topic: "pricing", title: "What you'll actually pay", dek: "Ex-showroom vs on-road price, insurance, registration and financing.", minutes: 4, related: ["s1", "cargo-c"],
    sections: [
      { h: "Ex-showroom to on-road", p: ["The ex-showroom price includes GST. On-road adds registration (heavily discounted or waived for EVs in most states), insurance and the charger — which is already included with every Voltra."] },
      { h: "Financing", p: ["EMIs start at ₹2,499 a month on the S1 with 36-month tenure from our financing partners. Try the EMI calculator to see your number."] },
      { h: "Running cost", p: ["At ₹8 a unit, riding a Voltra costs about ₹0.20–0.25 per kilometre, against ₹2.2–2.5 for a 110 cc petrol scooter. Most owners recover the price difference within two years."] },
    ],
  },
  {
    topic: "subsidy", title: "The EV subsidy guide", dek: "Central and state incentives, who qualifies and how it is applied.", minutes: 3, related: ["s1", "s1-pro"],
    sections: [
      { h: "Central incentive", p: ["Under the current central scheme, eligible electric two-wheelers receive a demand incentive that is deducted directly from the ex-showroom price at the dealership. You do not need to apply separately."] },
      { h: "State benefits", p: ["Many states waive road tax and registration fees for EVs, and some add a purchase incentive. Your dealer will apply every benefit you are eligible for on the invoice."] },
    ],
  },
  {
    topic: "safety", title: "Designed to be safe", dek: "From cell chemistry to braking — how Voltra keeps you safe.", minutes: 4, related: ["s1-pro", "x3"],
    sections: [
      { h: "Battery safety", p: ["Every pack meets AIS-156 Phase 2, with cell-level fusing, thermal sensors on every module and an IP67 enclosure tested in a metre of water for 30 minutes."] },
      { h: "On the road", p: ["Combined braking comes standard; S1 Pro and X3 add dual-channel ABS. Fall detection and crash alerts notify your emergency contacts automatically."] },
    ],
  },
  {
    topic: "battery", title: "Inside the battery", dek: "Warranty, life expectancy and what happens after eight years.", minutes: 3, related: ["s1-pro"],
    sections: [
      { h: "Warranty", p: ["Every Voltra battery is covered for 8 years or 80,000 km, whichever comes first, with a guarantee of at least 70% capacity at the end of that period."] },
      { h: "Second life", p: ["Packs that retire from scooters go on to power solar storage systems, then are recycled — we recover more than 95% of the lithium, nickel and cobalt."] },
    ],
  },
  {
    topic: "service", title: "Service without the hassle", dek: "Fewer moving parts, fewer visits — and doorstep service in 40 cities.", minutes: 3, related: ["s1", "cargo-c"],
    sections: [
      { h: "How often", p: ["An electric scooter has no engine oil, spark plug or clutch. A Voltra needs a check-up every 10,000 km or once a year, and most visits take under an hour."] },
      { h: "Doorstep service", p: ["In 40 cities our technicians come to you. Book from the app; you can track the technician like a delivery."] },
    ],
  },
];

export const articleByTopic = (t: string) => ARTICLES.find((a) => a.topic === t);

export const DOWNLOADS = [
  { file: "voltra-range-brochure.pdf", title: "Voltra range brochure", type: "brochure", size: "Brochure · PDF" },
  { file: "voltra-s1-pro-spec-sheet.pdf", title: "S1 Pro spec sheet", type: "spec-sheet", size: "Spec sheet · PDF", product: "Voltra S1 Pro" },
  { file: "voltra-x3-spec-sheet.pdf", title: "X3 spec sheet", type: "spec-sheet", size: "Spec sheet · PDF", product: "Voltra X3" },
  { file: "voltra-price-list.pdf", title: "Price list — all models", type: "price-list", size: "Price list · PDF" },
  { file: "voltra-warranty.pdf", title: "Battery & vehicle warranty", type: "warranty-doc", size: "Warranty · PDF" },
  { file: "voltra-fleet-catalog.pdf", title: "Cargo C fleet catalog", type: "catalog", size: "Catalog · PDF", product: "Voltra Cargo C" },
];

export const WHATSAPP = "https://wa.me/918045678900?text=Hi%20Voltra%2C%20I%27d%20like%20to%20know%20more";
