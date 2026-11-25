/**
 * The event tracking taxonomy (§4) — the single source of truth for:
 *   - what the SDK instruments,
 *   - what Settings lets a brand toggle,
 *   - and the itemized consent notice, which is GENERATED from the enabled set,
 *     so the legal text and the engineering can never drift apart.
 */

export type EventDef = { type: string; label: string };
export type Category = {
  key: string;
  name: string;
  purpose: string;
  defaultOn: boolean | "if_store";
  events: EventDef[];
};

export const CATEGORIES: Category[] = [
  {
    key: "navigation",
    name: "Navigation",
    purpose: "to understand which pages are useful and where visitors leave",
    defaultOn: true,
    events: [
      { type: "page_view", label: "pages you open" },
      { type: "scroll_depth", label: "how far you scroll (25/50/75/100%)" },
      { type: "time_on_page", label: "time spent on each page" },
      { type: "exit_intent", label: "when you move to leave a page" },
      { type: "back_button", label: "use of the back button" },
      { type: "page_load_time", label: "how fast pages load for you" },
    ],
  },
  {
    key: "media",
    name: "Media & content",
    purpose: "to learn which videos, images and documents help people decide",
    defaultOn: true,
    events: [
      { type: "video_play", label: "videos you start" },
      { type: "video_progress", label: "how much of a video you watch (25/50/75/100%)" },
      { type: "video_complete", label: "videos you finish" },
      { type: "video_pause", label: "when you pause a video" },
      { type: "audio_play", label: "audio you play" },
      { type: "image_gallery_view", label: "image galleries you open" },
      { type: "brochure_download", label: "brochures or PDFs you download" },
      { type: "carousel_swipe", label: "carousels you swipe" },
    ],
  },
  {
    key: "search",
    name: "On-site search",
    purpose: "to improve search results and spot what people can't find",
    defaultOn: true,
    events: [
      { type: "search_query", label: "what you search for on this site" },
      { type: "search_result_click", label: "which search result you open" },
      { type: "filter_applied", label: "filters you apply" },
      { type: "sort_applied", label: "sort orders you choose" },
      { type: "zero_result_search", label: "searches that return nothing" },
    ],
  },
  {
    key: "product",
    name: "Product & content interaction",
    purpose: "to understand which products and models interest you",
    defaultOn: true,
    events: [
      { type: "product_view", label: "products or models you view" },
      { type: "spec_sheet_view", label: "specification sheets you open" },
      { type: "comparison_added", label: "products you add to a comparison" },
      { type: "comparison_view", label: "comparisons you view" },
      { type: "wishlist_add", label: "items you save to a wishlist" },
      { type: "price_calculator_use", label: "use of the EMI or price calculator" },
      { type: "configurator_interaction", label: "choices you make in the configurator" },
      { type: "view_360_rotate", label: "use of 360° views" },
    ],
  },
  {
    key: "commerce",
    name: "Commerce",
    purpose: "to process and improve the checkout experience",
    defaultOn: "if_store",
    events: [
      { type: "add_to_cart", label: "items you add to your cart" },
      { type: "remove_from_cart", label: "items you remove from your cart" },
      { type: "checkout_start", label: "when you start checkout" },
      { type: "checkout_step_complete", label: "checkout steps you complete" },
      { type: "checkout_abandon", label: "when you leave checkout" },
      { type: "purchase", label: "purchases you complete" },
      { type: "coupon_applied", label: "coupons you apply" },
    ],
  },
  {
    key: "forms",
    name: "Forms & leads",
    purpose: "to make our forms easier to complete",
    defaultOn: true,
    events: [
      { type: "form_view", label: "forms you see" },
      { type: "field_focus", label: "which form fields you click into (not what you type, until you submit)" },
      { type: "field_error", label: "form fields that show an error" },
      { type: "field_complete", label: "form fields you fill in" },
      { type: "form_abandon", label: "forms you leave unfinished, and the last field reached" },
      { type: "form_submit", label: "forms you submit" },
      { type: "multi_step_progress", label: "your progress through multi-step forms" },
    ],
  },
  {
    key: "dealer",
    name: "Dealer & location",
    purpose: "to connect you with the right dealer near you",
    defaultOn: true,
    events: [
      { type: "dealer_locator_used", label: "use of the dealer locator" },
      { type: "dealer_selected", label: "the dealer you select" },
      { type: "dealer_profile_view", label: "dealer profiles you view" },
      { type: "get_directions_click", label: "requests for directions to a dealer" },
    ],
  },
  {
    key: "structure",
    name: "Site structure",
    purpose: "to improve how the site is organized",
    defaultOn: true,
    events: [
      { type: "menu_click", label: "menu items you click" },
      { type: "internal_link_click", label: "links you follow within this site" },
      { type: "external_link_click", label: "links you follow to other sites" },
      { type: "breadcrumb_click", label: "breadcrumb links you click" },
    ],
  },
  {
    key: "communication",
    name: "Communication",
    purpose: "to respond when you reach out to us",
    defaultOn: true,
    events: [
      { type: "whatsapp_click_to_chat", label: "when you start a WhatsApp chat" },
      { type: "chatbot_session_start", label: "when you open the chat assistant" },
      { type: "chatbot_message_sent", label: "messages you send to the chat assistant" },
      { type: "callback_request", label: "callback requests" },
      { type: "tel_link_click", label: "phone numbers you tap to call" },
      { type: "mailto_click", label: "email links you click" },
    ],
  },
  {
    key: "session",
    name: "Session & technical",
    purpose: "to keep the site working and understand how you arrived",
    defaultOn: true,
    events: [
      { type: "session_start", label: "when a visit starts" },
      { type: "session_end", label: "when a visit ends" },
      { type: "referrer_capture", label: "the website that referred you" },
      { type: "utm_capture", label: "the campaign link you arrived from" },
      { type: "device_type", label: "your device type (phone, tablet, desktop)" },
      { type: "browser_type", label: "your browser" },
      { type: "coarse_geo_ip", label: "your approximate city or region, from your IP address (the IP itself is not stored)" },
      { type: "new_vs_returning", label: "whether you have visited before" },
    ],
  },
  {
    key: "social",
    name: "Social",
    purpose: "to see which content people share",
    defaultOn: false,
    events: [
      { type: "share_click", label: "share buttons you click" },
      { type: "social_icon_click", label: "social media icons you click" },
    ],
  },
  {
    key: "downloads",
    name: "Downloads",
    purpose: "to know which documents are useful",
    defaultOn: true,
    events: [
      { type: "material_download_start", label: "downloads you start" },
      { type: "material_download_progress", label: "progress of large downloads" },
      { type: "material_download_complete", label: "downloads you complete" },
      { type: "download_type", label: "the kind of document (brochure, spec sheet, price list, warranty, catalog)" },
    ],
  },
  {
    key: "cta",
    name: "Button & CTA interaction",
    purpose: "to learn which buttons and calls to action are clear",
    defaultOn: true,
    events: [
      { type: "button_click", label: "buttons you click, each identified by its label" },
      { type: "button_viewport_impression", label: "buttons that appear on your screen" },
      { type: "repeated_click", label: "repeated rapid clicks that suggest frustration" },
      { type: "cta_hover", label: "calls to action you hover over" },
    ],
  },
  {
    // Experience analytics (Audience+ v2 behaviour layer). Off by default; it needs its own consent
    // purpose ("experience") on top of analytics, so a visitor can allow analytics but refuse recordings.
    key: "experience",
    name: "Experience analytics",
    purpose: "to find where pages confuse or slow people down, using heatmaps and, for a sample of visits, recordings with everything you type hidden",
    defaultOn: false,
    events: [
      { type: "bx_click", label: "where on a page you click or tap (the element, never what you type)" },
      { type: "bx_scroll", label: "how far down each page you scroll" },
      { type: "bx_attention", label: "how long each section of a page is on your screen" },
      { type: "bx_frustration", label: "repeated or unresponsive clicks, and quick returns to the previous page" },
      { type: "bx_form_timing", label: "time spent in each form field (never the values you enter)" },
      { type: "bx_vitals", label: "page speed and layout stability on your device" },
      { type: "bx_replay", label: "for a sample of visits, a recording of page layout and pointer movement, with typed text and personal details hidden" },
    ],
  },
];

export const CATEGORY_BY_KEY = Object.fromEntries(CATEGORIES.map((c) => [c.key, c]));

export const EVENT_CATEGORY: Record<string, string> = Object.fromEntries(
  CATEGORIES.flatMap((c) => c.events.map((e) => [e.type, c.key])),
);

/** Events that must always be accepted (strictly necessary for consent itself / session). */
export const ALWAYS_ALLOWED = new Set(["consent_update", "identify"]);

export function defaultCategories(storeDetected = false) {
  return CATEGORIES.filter((c) => c.defaultOn === true || (c.defaultOn === "if_store" && storeDetected)).map((c) => c.key);
}

export type CustomRule = {
  id: string;
  name: string;
  selector?: string;
  urlPattern?: string;
  trigger: "click" | "view" | "hover" | "form";
  description?: string;
};

/** Consent purposes a visitor can grant separately. */
export const PURPOSES = [
  { key: "analytics", name: "Analytics & site improvement", required: false },
  { key: "marketing", name: "Personalised advertising (matched, hashed audiences on Google and Meta)", required: false },
  { key: "lead_followup", name: "Dealer follow-up when you submit an enquiry", required: false },
  { key: "experience", name: "Experience analytics (heatmaps and sampled visit recordings, typed text hidden)", required: false },
] as const;

/** Purposes shown to visitors for a given enabled set: "experience" only when that category is on. */
export function purposesFor(enabled: string[]) {
  return PURPOSES.filter((p) => p.key !== "experience" || enabled.includes("experience"));
}

export type Notice = {
  brand: string;
  intro: string;
  sections: { key: string; title: string; purpose: string; items: string[] }[];
  purposes: { key: string; name: string; description: string }[];
  rights: string;
  text: string;
};

/** Build the itemized notice from exactly what is enabled. Overrides may reword intro/rights, never the item list. */
export function generateNotice(
  brand: string,
  enabled: string[],
  custom: CustomRule[],
  overrides: { intro?: string; rights?: string; contact?: string } = {},
): Notice {
  const sections = CATEGORIES.filter((c) => enabled.includes(c.key)).map((c) => ({
    key: c.key,
    title: c.name,
    purpose: c.purpose,
    items: c.events.map((e) => e.label),
  }));
  if (custom.length) {
    sections.push({
      key: "custom",
      title: "Other interactions",
      purpose: "to understand specific features of this site",
      items: custom.map((r) => r.description?.trim() || `${r.trigger === "view" ? "views of" : r.trigger === "hover" ? "hovers on" : r.trigger === "form" ? "use of" : "clicks on"} “${r.name}”`),
    });
  }
  const intro =
    overrides.intro?.trim() ||
    `${brand} would like to record how you use this website. We only collect the items listed below, and only after you agree. You can change your choice at any time from the “Privacy choices” link.`;
  const rights =
    overrides.rights?.trim() ||
    `You can withdraw consent, ask what we hold about you, or ask us to erase it${overrides.contact ? ` by writing to ${overrides.contact}` : ""}. Withdrawing is as easy as giving consent. We never sell your data, and advertising audiences are shared only as one-way hashed identifiers.`;
  const purposes = [
    { key: "analytics", name: "Analytics & site improvement", description: "Record the items below to improve this website." },
    { key: "marketing", name: "Personalised advertising", description: "If you share your phone or email, include a one-way hashed version in advertising audiences on Google and Meta." },
    { key: "lead_followup", name: "Dealer follow-up", description: "When you submit an enquiry, share it with the nearest authorised dealer so they can contact you." },
  ];
  if (enabled.includes("experience")) {
    purposes.push({
      key: "experience",
      name: "Experience analytics",
      description: "Heatmaps of where people click and scroll, and recordings of a sample of visits, to fix confusing pages. Everything you type is hidden. Needs analytics consent too.",
    });
  }
  const text = [
    intro,
    ...sections.map((s) => `${s.title} — ${s.purpose}: ${s.items.join("; ")}.`),
    ...purposes.map((p) => `${p.name}: ${p.description}`),
    rights,
  ].join("\n\n");
  return { brand, intro, sections, purposes, rights, text };
}

export function hashString(s: string) {
  // Small, dependency-free, deterministic hash (FNV-1a 32-bit) — used to detect notice drift.
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, "0");
}
