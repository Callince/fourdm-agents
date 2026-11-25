/**
 * The standard catalogue of paid mediums. The medium-suggestion model works FROM this list (so it
 * cannot forget a platform) and may add options; without a model key the catalogue itself is shown.
 */
export type MediumOption = { sub: string; what: string; goals: ("leads" | "sales" | "awareness" | "traffic" | "app" | "local")[] };
export type MediumGroup = { platform: string; options: MediumOption[] };

export const MEDIUM_CATALOG: MediumGroup[] = [
  { platform: "Meta", options: [
    { sub: "Facebook Feed", what: "Image, video and carousel ads in the Facebook feed", goals: ["leads", "sales", "awareness", "traffic"] },
    { sub: "Instagram Feed", what: "Image, video and carousel ads in the Instagram feed", goals: ["leads", "sales", "awareness"] },
    { sub: "Instagram Reels", what: "Full-screen vertical video", goals: ["awareness", "leads", "sales"] },
    { sub: "Stories (Facebook & Instagram)", what: "Full-screen vertical placements between stories", goals: ["awareness", "traffic", "sales"] },
    { sub: "Lead forms (Instant Forms)", what: "In-app lead capture without leaving Meta", goals: ["leads"] },
    { sub: "Advantage+ sales / catalogue", what: "Automated shopping and dynamic product ads", goals: ["sales"] },
    { sub: "Messenger & Instagram Direct", what: "Click-to-message campaigns", goals: ["leads", "sales"] },
    { sub: "Audience Network", what: "Meta's placements in third-party apps", goals: ["traffic", "app"] },
    { sub: "Retargeting (website & engagement audiences)", what: "Custom audiences from pixel, video viewers and engagers", goals: ["leads", "sales"] },
  ] },
  { platform: "Google", options: [
    { sub: "Search", what: "Text ads on Google Search — brand, generic and competitor keywords", goals: ["leads", "sales", "traffic"] },
    { sub: "Performance Max", what: "One goal-based campaign across Search, YouTube, Display, Discover, Gmail and Maps", goals: ["leads", "sales", "local"] },
    { sub: "YouTube (Demand Gen)", what: "Video and image ads on YouTube, Shorts, Discover and Gmail", goals: ["awareness", "leads", "sales"] },
    { sub: "YouTube (in-stream / Shorts reach)", what: "Skippable, non-skippable and bumper video for reach", goals: ["awareness"] },
    { sub: "Display (GDN)", what: "Banner inventory across the Google Display Network", goals: ["awareness", "traffic"] },
    { sub: "Display remarketing", what: "Banners to past visitors and customer lists", goals: ["leads", "sales"] },
    { sub: "Shopping / Merchant Center", what: "Product listing ads", goals: ["sales"] },
    { sub: "Maps / Local", what: "Local search ads and promoted pins on Maps", goals: ["local", "leads"] },
    { sub: "Google Business Profile (GMB)", what: "Profile-driven calls, directions and local actions", goals: ["local"] },
    { sub: "Location-based (radius / store visits)", what: "Geo-targeted campaigns around outlets", goals: ["local", "leads"] },
    { sub: "Discover & Gmail", what: "Native placements in Discover and Gmail", goals: ["awareness", "traffic"] },
    { sub: "App campaigns", what: "Installs and in-app actions across Google inventory", goals: ["app"] },
    { sub: "Call-only / call assets", what: "Ads that drive phone calls", goals: ["leads", "local"] },
  ] },
  { platform: "Programmatic", options: [
    { sub: "CTV / OTT", what: "Connected-TV and streaming video (JioHotstar, Zee5, SonyLIV, YouTube on TV…)", goals: ["awareness"] },
    { sub: "Programmatic display & video (DV360 / DSP)", what: "Open-exchange and PMP banner and video", goals: ["awareness", "traffic"] },
    { sub: "Digital out-of-home (DOOH)", what: "Programmatic screens in malls, airports, transit", goals: ["awareness", "local"] },
    { sub: "In-app", what: "Banner, interstitial and rewarded inventory in apps", goals: ["awareness", "app"] },
    { sub: "In-game", what: "Ads inside mobile and console games", goals: ["awareness"] },
    { sub: "Audio & podcasts", what: "Spotify, JioSaavn, Gaana and podcast inventory", goals: ["awareness"] },
    { sub: "Programmatic retargeting", what: "Cross-site retargeting through a DSP", goals: ["leads", "sales"] },
  ] },
  { platform: "Other social", options: [
    { sub: "LinkedIn Ads", what: "Sponsored content, lead gen forms and message ads for B2B", goals: ["leads", "awareness"] },
    { sub: "X (Twitter) Ads", what: "Promoted posts and video", goals: ["awareness", "traffic"] },
    { sub: "Snapchat Ads", what: "Vertical video and lenses for younger audiences", goals: ["awareness", "app"] },
    { sub: "Pinterest Ads", what: "Promoted pins for discovery-led categories", goals: ["traffic", "sales"] },
    { sub: "Reddit Ads", what: "Community-targeted promoted posts", goals: ["awareness", "traffic"] },
    { sub: "Quora Ads", what: "Question- and topic-targeted ads", goals: ["leads", "traffic"] },
    { sub: "ShareChat / Moj", what: "Regional-language social and short video", goals: ["awareness"] },
  ] },
  { platform: "WhatsApp & chatbot", options: [
    { sub: "Click-to-WhatsApp ads", what: "Meta ads that open a WhatsApp conversation", goals: ["leads", "sales"] },
    { sub: "WhatsApp Business broadcasts", what: "Template messages to opted-in contacts", goals: ["sales", "leads"] },
    { sub: "Chatbot lead qualification", what: "Automated conversation flows that qualify and route leads", goals: ["leads"] },
  ] },
  { platform: "Apps marketing", options: [
    { sub: "Apple Search Ads", what: "App Store search placements", goals: ["app"] },
    { sub: "Meta app campaigns", what: "App installs and events on Meta", goals: ["app"] },
    { sub: "OEM & affiliate app inventory", what: "Xiaomi, Samsung, Glance and affiliate networks", goals: ["app", "awareness"] },
  ] },
  { platform: "Yahoo & Bing", options: [
    { sub: "Microsoft Search (Bing)", what: "Search ads on Bing, Yahoo and DuckDuckGo", goals: ["leads", "sales", "traffic"] },
    { sub: "Microsoft Audience Network", what: "Native placements on MSN, Outlook and Edge", goals: ["awareness", "traffic"] },
    { sub: "Yahoo native & display", what: "Yahoo DSP display and native", goals: ["awareness"] },
  ] },
  { platform: "Native advertising", options: [
    { sub: "Taboola", what: "Content recommendation on publisher sites", goals: ["traffic", "leads"] },
    { sub: "Outbrain", what: "Content recommendation on premium publishers", goals: ["traffic", "leads"] },
    { sub: "Publisher direct / sponsored content", what: "Branded content with news and vertical publishers", goals: ["awareness"] },
  ] },
  { platform: "Marketplaces & commerce", options: [
    { sub: "Amazon Ads", what: "Sponsored products, brands and display", goals: ["sales"] },
    { sub: "Flipkart Ads", what: "Product listing and brand ads", goals: ["sales"] },
    { sub: "Quick-commerce ads (Blinkit, Zepto, Instamart)", what: "Sponsored listings in quick-commerce apps", goals: ["sales"] },
  ] },
  { platform: "Influencer & affiliate", options: [
    { sub: "Creator partnership ads (whitelisting)", what: "Paid amplification of creator content", goals: ["awareness", "sales"] },
    { sub: "Affiliate / CPA networks", what: "Pay-per-lead or per-sale partners", goals: ["leads", "sales"] },
  ] },
];

export function goalsFromObjective(objective: string): MediumOption["goals"] {
  const o = objective.toLowerCase();
  const g: MediumOption["goals"] = [];
  if (/lead|enquir|inquir|test.?ride|booking|sign.?up|registration|form|demo|appointment/.test(o)) g.push("leads");
  if (/sale|revenue|purchase|order|roas|transaction|e-?com/.test(o)) g.push("sales");
  if (/aware|reach|recall|brand lift|consideration|branded search|views/.test(o)) g.push("awareness");
  if (/traffic|visit|session|click/.test(o)) g.push("traffic");
  if (/install|app /.test(o)) g.push("app");
  if (/store|footfall|walk.?in|dealer|outlet|local|showroom/.test(o)) g.push("local");
  return g.length ? g : ["leads", "awareness"];
}
