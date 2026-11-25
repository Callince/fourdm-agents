// Agent 13 — Category Page.
// Workflow: the 4DM library prompt "Category page content"
// (/prompts/content-category), reproduced point for point.
const { makePageWriter } = require('./pageWriter');

module.exports = makePageWriter({
  key: 'category_writer',
  title: 'Category Page',
  kind: 'category page',
  schema: 'CollectionPage / BreadcrumbList / ItemList',
  focus: [
    `A category page sells a RANGE, not one item. Give the reader the frame they need to choose within the range: what distinguishes the options, which one suits which need, what the trade-offs actually are, and what a buyer at this stage still does not know. That buying guidance is the content; a list of products is not content.`,
    `Cover the full range on the site, from the crawl above, and link to each product within it with natural anchor text. Name real product URLs.`,
    `Answer the commercial questions that stop a purchase at category level: price bands and what drives them, sizing or specification choices, availability, delivery, warranty and returns — sourced, never assumed.`
  ],
  deliverExtra: [
    `L2) RANGE COVERAGE TABLE — Product or sub-category · Its URL · How this page introduces it · Anchor text used · What differentiates it within the range.`
  ]
});
