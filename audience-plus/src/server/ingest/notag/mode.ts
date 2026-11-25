import "server-only";
import { tx } from "@/server/db";

/**
 * Collection mode — a brand-level setting that decides how events reach Audience+, and therefore
 * which half of the product can honestly work.
 *
 *   "sdk"  the snippet is on the site (the default, and the only complete one)
 *   "gtm"  the snippet is delivered by Google Tag Manager — same data, no developer
 *   "none" nothing runs on the site: leads, outcomes and imported customers only
 *
 * It is stored in tenants.settings.collection_mode (no new table). Choosing "none" also switches on
 * the existing `test_mode` flag, because a brand that will never put a tag on the site will never
 * verify a tracking CNAME either — that is what stops the setup wizard asking for one forever.
 */

export const COLLECTION_MODES = ["sdk", "gtm", "none"] as const;
export type CollectionMode = (typeof COLLECTION_MODES)[number];

export const MODE_LABEL: Record<CollectionMode, string> = {
  sdk: "I can add a tag to the site",
  gtm: "I use Google Tag Manager",
  none: "I can't touch the site",
};

export const MODE_BODY: Record<CollectionMode, string> = {
  sdk: "Paste one script into the <head>. Everything in Audience+ works.",
  gtm: "Paste the same script into a GTM Custom HTML tag. No developer, no deploy — and everything works, as long as GTM itself is on every page.",
  none: "No on-site collection at all. Leads, dealer outcomes and imported customers still work; on-site behaviour does not.",
};

/** A capability the product offers, and whether it survives without anything on the site. */
export type Capability = {
  key: string;
  label: string;
  /** works when nothing at all runs on the brand's pages */
  taglessOk: boolean;
  /** what it runs on without a tag, or what exactly is missing */
  note: string;
  href: string;
};

export const CAPABILITIES: Capability[] = [
  { key: "lead_scoring", label: "Lead scoring & routing", taglessOk: true, note: "Explicit scoring reads the enquiry itself. Imported and webhook leads score and route normally; only the behavioural half of the score is missing, and first-time converters already use a neutral baseline.", href: "/leads" },
  { key: "sla", label: "Dealer SLA & escalation", taglessOk: true, note: "Runs entirely on lead timestamps and dealer response.", href: "/leads?tab=leaderboard" },
  { key: "outcomes", label: "Dealer outcomes & the learning loop", taglessOk: true, note: "Close-out links, DMS webhook and CSV import all arrive server-side.", href: "/leads?tab=outcomes" },
  { key: "benchmarks", label: "Benchmarks", taglessOk: true, note: "Lead-side and outcome-side benchmarks are computed from leads and deals.", href: "/benchmarks" },
  { key: "festivals", label: "Festival & wedding-season timing", taglessOk: true, note: "Timing is measured against leads and closed deals, which do not need a tag.", href: "/festivals" },
  { key: "sentiment_mentions", label: "Sentiment at the mention level", taglessOk: true, note: "Mentions are fetched from outside the site. Only the correlation to on-site demand needs events.", href: "/sentiment" },
  { key: "s2s_visibility", label: "Search-to-Sale — market visibility leg", taglessOk: true, note: "Search demand and ranking come from SERP data, not from your pages.", href: "/search-to-sale" },
  { key: "segments_imported", label: "Segmentation over imported customers", taglessOk: true, note: "Segments built on imported attributes and lead history; behavioural rules will match nothing.", href: "/audience" },
  { key: "activation", label: "Audience activation (file, Google, Meta)", taglessOk: true, note: "Hashed identifiers come from the identity layer. Only rows with marketing consent are ever uploaded.", href: "/campaigns" },
  { key: "behaviour", label: "On-site behaviour, per visitor (scroll, video, on-site search, form fields)", taglessOk: false, note: "Needs our tag: scroll depth, form-field analytics and on-site search are per-visitor events nothing else reports. The AGGREGATE picture does not need a tag — connect the brand's GA4 property and Insights → Site fills in with sessions, channels, landing pages and geography.", href: "/insights" },
  { key: "sessions", label: "Session rollups & engaged-session rate (our own)", taglessOk: false, note: "Our session rollups exist only if something on the page reports a session, so these need the tag. GA4 reports its OWN sessions, engaged sessions and session length for the same site through Windsor — that is the ga4_aggregate capability below, and it is enough for every brand-level read.", href: "/insights" },
  { key: "s2s_research", label: "Search-to-Sale — on-site research leg", taglessOk: false, note: "Following one person from search to research to enquiry needs the tag. Without it, GA4 still gives the organic-search leg in aggregate (sessions and landing pages by channel), so the index runs on visibility, aggregate research and sale, and says which legs are aggregate.", href: "/search-to-sale" },
  { key: "dealer_locator", label: "Dealer-locator demand as a behavioural signal", taglessOk: false, note: "Locator use is an on-page event. Dealer demand can still be read from leads by region.", href: "/audience" },
  { key: "consent_at_source", label: "Consent captured at the source", taglessOk: false, note: "No banner runs, so Audience+ never sees a visitor make the choice. Every imported row carries the lawful basis you declared instead — which you must be able to evidence.", href: "/compliance" },
  { key: "ga4_aggregate", label: "Aggregate site analytics (sessions, channels, landing pages, geography)", taglessOk: true, note: "Pulled from the brand's existing GA4 property through Windsor.ai. Nothing is added to their website, so this is the one route that never waits on a developer. It is aggregate by nature: it cannot identify a visitor or attach behaviour to a named lead.", href: "/insights" },
  { key: "search_demand", label: "Search demand, and brand pull vs market interest", taglessOk: true, note: "From the brand's own Search Console through Windsor. Brand and non-brand demand are separated by our own classifier, because Google's own branded flag tests for the domain string and misses nearly every real brand search.", href: "/insights" },
  { key: "market_only", label: "Brands we have no access to at all", taglessOk: true, note: "With neither a tag nor a Windsor connection, Audience+ works from outside the brand: SERP visibility and search volume, public mentions and sentiment, and category benchmarks. That supports a market and competitor read, and an estimated funnel with its assumptions stated — never a measured one. Deep Research is where that lives.", href: "/research" },
  { key: "implicit_score", label: "Behavioural (implicit) half of lead scoring", taglessOk: false, note: "Without sessions there is no browsing history to score; the combined score leans on the explicit half.", href: "/leads" },
];

export type ModeState = {
  mode: CollectionMode;
  /** true when the product must not nag about missing on-site events */
  tagless: boolean;
  works: Capability[];
  missing: Capability[];
  /** what the brand has actually loaded without a tag */
  imported: { customers: number; leads: number; events: number; lastImportAt: string | null };
  /** checks that should be stood down while in this mode (see the report for the two callers) */
  suppress: { cnameAlert: boolean; domainStep: boolean; firstEventNag: boolean; behaviouralReports: boolean };
};

type Row = { settings: { collection_mode?: unknown } | null };

export function parseMode(v: unknown): CollectionMode {
  return typeof v === "string" && (COLLECTION_MODES as readonly string[]).includes(v) ? (v as CollectionMode) : "sdk";
}

export async function getCollectionMode(tenantId: string): Promise<CollectionMode> {
  const r = await tx([tenantId], (q) => q.one<Row>(`select settings from tenants where id = $1`, [tenantId]));
  return parseMode(r?.settings?.collection_mode);
}

/**
 * Persist the mode. "none" additionally sets test_mode, which the setup wizard already honours as
 * "this brand will never verify a tracking CNAME" — so the domain step stops blocking. Moving back
 * to sdk/gtm clears it again, because then the CNAME does matter.
 */
export async function setCollectionMode(tenantId: string, mode: CollectionMode) {
  await tx([tenantId], (q) =>
    q.q(
      `update tenants set settings = case when $2 = 'none'
              then settings || jsonb_build_object('collection_mode', $2::text, 'test_mode', true)
              else (settings || jsonb_build_object('collection_mode', $2::text)) - 'test_mode' end
        where id = $1`,
      [tenantId, mode],
    ),
  );
  return mode;
}

export async function modeState(tenantId: string): Promise<ModeState> {
  const [mode, counts] = await Promise.all([
    getCollectionMode(tenantId),
    tx([tenantId], (q) =>
      q.one<{ customers: number; leads: number; events: number; last: Date | null }>(
        `select coalesce(sum((counts->>'imported')::int) filter (where kind = 'customers'), 0)::int customers,
                coalesce(sum((counts->>'imported')::int) filter (where kind = 'leads'), 0)::int leads,
                coalesce(sum((counts->>'imported')::int) filter (where kind = 'events'), 0)::int events,
                max(created_at) last
           from import_batches where tenant_id = $1`,
        [tenantId],
      ),
    ).catch(() => null),
  ]);
  const tagless = mode === "none";
  return {
    mode,
    tagless,
    works: CAPABILITIES.filter((c) => c.taglessOk),
    missing: CAPABILITIES.filter((c) => !c.taglessOk),
    imported: {
      customers: counts?.customers ?? 0,
      leads: counts?.leads ?? 0,
      events: counts?.events ?? 0,
      lastImportAt: counts?.last ? new Date(counts.last).toISOString() : null,
    },
    suppress: { cnameAlert: tagless, domainStep: tagless, firstEventNag: tagless, behaviouralReports: tagless },
  };
}
