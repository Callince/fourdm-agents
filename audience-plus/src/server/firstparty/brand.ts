import "server-only";

/**
 * Is a search query the brand's own name, or unbranded market demand?
 *
 * WHY NOT USE WINDSOR'S FLAG
 *   Windsor exposes `branded_vs_nonbranded`, documented as "branded if the domain name is included in
 *   the search query". For komaki.in that tests for the string "komaki.in", so the query "komaki" —
 *   55,000 clicks, unambiguously the brand — comes back NON-branded, and so does every other brand
 *   query. Measured on Komaki's 90 days: Windsor called 1,827 impressions branded out of 4.27m. The
 *   number is not slightly off, it is the wrong number, so the split is classified here instead.
 *
 * THE DISTINCTION MATTERS COMMERCIALLY
 *   Non-brand search is demand the brand can win from competitors. Brand search is demand it already
 *   owns. Counting them together hides which of the two is actually moving, which is the whole
 *   question when judging whether brand spend did anything.
 */

/** Words too generic to identify a brand, even when they appear in its name or domain. */
const STOPWORDS = new Set([
  "the", "and", "for", "india", "indian", "electric", "motors", "motor", "auto", "autos", "vehicles",
  "vehicle", "scooter", "scooters", "bike", "bikes", "company", "ltd", "limited", "pvt", "private",
  "industries", "group", "online", "shop", "store", "official", "buy", "price", "near", "me", "best",
  "new", "com", "co", "in", "net", "org", "www",
]);

/**
 * Brand tokens for a tenant: the registrable label of its domain plus the distinctive words of its
 * name, with generic words removed. "Komaki Electric" on komaki.in yields ["komaki"] — "electric"
 * is dropped, because "electric scooter" is market demand, not brand demand.
 */
export function brandTerms(opts: { name?: string | null; domain?: string | null; extra?: string[] | null }): string[] {
  const out = new Set<string>();
  const add = (w: string) => {
    const t = w.toLowerCase().replace(/[^a-z0-9]/g, "");
    if (t.length >= 3 && !STOPWORDS.has(t)) out.add(t);
  };
  const host = (opts.domain ?? "").toLowerCase().replace(/^https?:\/\//, "").replace(/^sc-domain:/, "").replace(/^www\./, "").split("/")[0];
  // The registrable label: "shop.komaki.in" -> "komaki", "komaki.co.uk" -> "komaki".
  const labels = host.split(".").filter(Boolean);
  const cctld = labels.length >= 3 && ["co", "com", "net", "org", "gov", "ac"].includes(labels[labels.length - 2]);
  if (labels.length >= 2) add(labels[labels.length - (cctld ? 3 : 2)]);
  for (const w of (opts.name ?? "").split(/\s+/)) add(w);
  for (const w of opts.extra ?? []) add(w);
  return [...out];
}

/**
 * Branded when any brand token appears in the query. Substring, not whole-word: Indian search
 * carries heavy misspelling and concatenation ("komakiscooter", "komaki's"), and a whole-word test
 * misses those while a substring test on a 5+ character brand token almost never false-positives.
 */
export function isBranded(query: string, terms: string[]): boolean {
  if (!terms.length) return false;
  const q = query.toLowerCase().replace(/[^a-z0-9]/g, "");
  return terms.some((t) => q.includes(t));
}
