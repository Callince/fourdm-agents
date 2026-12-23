/**
 * First-party sources a brand can connect for the strategy build, and what each one feeds.
 *
 * Every source is reached through Windsor.ai with the brand's selected account(s) only — never a password, never an
 * unscoped call. GA4 and Search Console field names are the ones the SEO Campaign Manager reads live; the ad-account
 * fields are Windsor's common cross-connector fields. A field Windsor does not recognise is renamed when Windsor names
 * one clear replacement, otherwise left out and reported as missing — never guessed (see windsor.ts).
 *
 * No server-only imports here: the First-party data page imports the types.
 */

export type SourceKind = "analytics" | "search" | "ads" | "social";

export type Source = {
  key: string;
  label: string;
  kind: SourceKind;
  /** Windsor connector id. */
  connector: string;
  accountNoun: string;
  /** What the strategy uses it for — shown on the card. */
  use: string;
};

export const SOURCES: Source[] = [
  { key: "ga4", label: "Google Analytics 4", kind: "analytics", connector: "googleanalytics4", accountNoun: "property",
    use: "Website sessions, users, engagement, key events and revenue — by month, by channel, by device and by landing page. Feeds the brand, technical, SEO, content and overall strategies with what visitors actually do." },
  { key: "gsc", label: "Google Search Console", kind: "search", connector: "searchconsole", accountNoun: "property",
    use: "Search clicks, impressions, click-through and position by month, the top queries and pages, and how much search traffic comes from the brand's own name. Feeds the SEO, content and narrative strategies." },
  { key: "meta_ads", label: "Meta Ads (Facebook & Instagram)", kind: "ads", connector: "facebook", accountNoun: "ad account",
    use: "Spend, impressions, clicks, click-through, cost per click and conversions by month and by campaign. Feeds the social, creative and overall strategies with what paid media has delivered so far." },
  { key: "google_ads", label: "Google Ads", kind: "ads", connector: "google_ads", accountNoun: "ad account",
    use: "Spend, impressions, clicks, click-through, cost per click and conversions by month and by campaign. Feeds the SEO (paid vs organic), creative and overall strategies." },
  { key: "linkedin_ads", label: "LinkedIn Ads", kind: "ads", connector: "linkedin", accountNoun: "ad account",
    use: "Spend, impressions, clicks and conversions by month and by campaign — for B2B and employer-brand briefs." },
  // The brand's own social pages (field names in summary.ts SOCIAL, checked against Windsor's catalogue — see gather/windsor.ts).
  { key: "instagram", label: "Instagram", kind: "social", connector: "instagram", accountNoun: "account",
    use: "Followers, posts, likes and comments by month, and the best-performing posts of the last 90 days. Feeds the social, content, creative and overall strategies; Brand understanding reads this account instead of crawling it." },
  { key: "facebook_pages", label: "Facebook Pages", kind: "social", connector: "facebook_organic", accountNoun: "page",
    use: "Page followers, posts, reactions, comments, shares and video views by month, and the best-performing posts of the last 90 days. Feeds the social, content and overall strategies; Brand understanding reads this page instead of crawling it." },
  { key: "youtube", label: "YouTube", kind: "social", connector: "youtube", accountNoun: "channel",
    use: "Subscribers, videos, views, likes and comments by month, and the best-performing videos of the last 90 days. Feeds the social, content and creative strategies; Brand understanding reads this channel instead of crawling it." },
];

export const sourceOf = (key: string) => SOURCES.find((s) => s.key === key) ?? null;
export const windsorConnectUrl = (connector: string) => `https://onboard.windsor.ai?datasource=${encodeURIComponent(connector)}`;

/** A stored, pulled summary of one connection — what the page shows and what the agents read. */
export type FirstPartySummary = {
  key: string;
  label: string;
  kind: SourceKind;
  accounts: string[];
  pulled_at: string;
  /** "YYYY-MM-DD → YYYY-MM-DD" */
  trend_period: string;
  recent_period: string;
  /** Totals over the recent period (the last 90 days). null = the source did not supply that metric (missing, not zero). */
  recent: Record<string, number | null>;
  /** One row per calendar month: {month: "2026-01", metric: value, …}. The newest month is usually partial. */
  months: Record<string, string | number | null>[];
  tables: { title: string; columns: string[]; rows: (string | number | null)[][] }[];
  notes: string[];
};
