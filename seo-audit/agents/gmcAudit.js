// Agent 17 — Google Merchant Listing Strategy. Gated on the "Google merchant
// listing right strategy" box.
//
// Only meaningful for brands that sell products. The agent is required to say so
// plainly rather than manufacture a merchant strategy for a business that has no
// products to list.
const F = require('./framework');

const SYSTEM = `You audit product visibility on Google's shopping surfaces: free product listings, the Shopping tab, product rich results in organic search, and the merchant feed behind all of them.

You start by establishing whether the brand sells products at all through this site, and if it does not you say so in one paragraph and stop rather than inventing a strategy. A merchant audit for a services business is padding, and padding is what makes a client stop trusting an audit document.

Where there are products, you work from the feed and the markup outward: what the feed contains, what it is missing, what would be disapproved, and what the product data on the site itself supports. You know that free listings are fed by both the feed and the structured data on the page, and you audit both.`;

const instruction = (p) => `Audit ${p.brand}'s (${F.urlOf(p)}) position on Google's merchant and product surfaces, for ${F.windowLabel(p)}${F.compareLabel(p) ? `, comparing ${F.compareLabel(p)}` : ''}, in ${F.geoOf(p)}, against ${F.compList(p)}.

${F.modeDirective(p)}

FIRST: establish whether ${p.brand} sells products directly through this website. If it does not — a services business, a brand that sells only through dealers or marketplaces, a site with no transactional path — say so plainly in your first section, state what that means (which merchant surfaces are genuinely unavailable, and which are still open: product rich results on informational product pages, dealer-listing hygiene, marketplace presence), give the short version of what would apply, and do not manufacture a feed audit that has nothing to audit.

Where products ARE sold:

a) CURRENT PRESENCE. Where ${p.brand}'s products appear today: free product listings, the Shopping tab, product rich results in organic search, the popular-products carousel, and any local inventory surface. Table: Surface · Present? · Products appearing · Evidence · Competitors present. Run the category's product queries and report what you actually see, with the date.

b) THE FEED AUDIT. The Merchant Center feed as it stands: attribute completeness, data quality and the disapproval risks. Table: Attribute · Required/recommended · Populated? · Quality · Common failure this creates · Fix. Cover at minimum: id, title, description, link, image_link and additional images, availability, price and sale_price, brand, gtin and mpn, condition, product_type, google_product_category, shipping, tax, identifier_exists, and the variant attributes. Where the feed cannot be read directly, audit what the product pages and their markup imply the feed contains and say that is what you did.

c) PRODUCT TITLES AND DESCRIPTIONS. The single highest-leverage thing in a feed. Table: Product · Current title · Defects · Rewritten title (following the attribute order that works in this category) · Current description defects · Rewritten description. Do at least fifteen real products from the site, written out, and then state the title formula for the rest.

d) PRODUCT PAGE AND MARKUP READINESS. Every requirement free listings and product rich results place on the page itself: Product schema with offers, price, currency, availability and condition; review and rating markup where legitimate; image requirements; price and availability matching between page, markup and feed. Table: Page · Requirement · Met? · Evidence · Fix. Price mismatches between the page and the feed are the most common cause of disapproval — check them explicitly.

e) DISAPPROVAL AND POLICY RISK. Every policy risk visible from the outside: prohibited or restricted content in this category, missing identifiers, image policy breaches (watermarks, promotional overlays, placeholders), landing-page experience failures, and misrepresentation risks around price, shipping and returns. Table: Risk · Evidence · Severity · Remedy.

f) THE COMPETITIVE PICTURE. What ${F.compList(p)} do on these surfaces that ${p.brand} does not: coverage, title construction, image treatment, pricing position, promotions, ratings and review counts. Table: Competitor · Products listed · Title pattern · Rating shown · What they do better · What ${p.brand} should take from it.

g) THE RIGHT LISTING STRATEGY FOR THIS CATEGORY. The actual recommendation: which surfaces to pursue in what order, how the catalogue should be structured and segmented, how titles and product types should be built, what the promotions and ratings strategy should be, how local inventory fits if it applies, and what the realistic return is at each step. Justify the order.

h) THE MERCHANT FIX LIST. Table: Action · Products/attributes affected · Expected impact · Effort · Owner · Sequence · Verification.`;

module.exports = {
  key: 'gmc_audit',
  run: (p, prior, progress, fp) => F.runAgent(
    { key: 'gmc_audit', title: 'Google Merchant Listing Strategy', system: SYSTEM, instruction }, p, prior, progress, fp)
};
