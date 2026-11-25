// Agent 14 — Product Page.
// Workflow: the 4DM library prompt "Product page content"
// (/prompts/content-product), reproduced point for point.
const { makePageWriter } = require('./pageWriter');

module.exports = makePageWriter({
  key: 'product_writer',
  title: 'Product Page',
  kind: 'product page',
  schema: 'Product (with Offer and AggregateRating where genuinely available)',
  focus: [
    `SPECIFICATION TRUTH IS ABSOLUTE ON A PRODUCT PAGE. Every specification, dimension, material, capacity, compatibility, price, warranty term and certification must come from the brand's own published source and must be exactly right. A wrong specification here is a returned order and, in some categories, a regulatory problem. Where a specification is not published and cannot be verified, write [data needed — from the product datasheet] rather than a plausible figure. This overrides every stylistic consideration on this page.`,
    `Write benefits that are earned by the specifications rather than asserted alongside them: state the feature, then what it actually means for the person using it.`,
    `Answer the objections that stop this specific purchase — price against alternatives, compatibility, durability, support, what happens if it is wrong — honestly, in the copy, rather than leaving them to the FAQ alone.`,
    `Handle review and rating signals only where genuine published data exists. Never invent a rating, a review count or a testimonial; where none is available, say what should be collected instead.`
  ],
  deliverExtra: [
    `L2) SPECIFICATION TABLE — Attribute · Value · Source (the exact page or datasheet it came from) · Verified / [data needed].`,
    `L3) OBJECTION LEDGER — The objection · Where in the copy it is answered · The answer · The evidence behind it.`
  ]
});
