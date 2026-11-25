// Agent 16 — Informative Page.
// Workflow: the 4DM library prompt "Informative page content"
// (/prompts/content-informative), reproduced point for point.
const { makePageWriter } = require('./pageWriter');

module.exports = makePageWriter({
  key: 'informative_writer',
  title: 'Informative Page',
  kind: 'informative page',
  schema: 'Article / WebPage (plus FAQPage, HowTo or Dataset where the content genuinely qualifies)',
  focus: [
    `This page's job is to become the reference the category cites. That is a higher bar than ranking: it must be more complete, more accurate and more usable than anything currently published on the subject, and it must be worth linking to. State explicitly what makes it citable.`,
    `Depth and accuracy outrank persuasion here. Cover the subject exhaustively — definitions, mechanism, variants, edge cases, standards, common errors — with every factual claim sourced to the research dossier and cited inline.`,
    `Build it to be extracted: self-contained passages, question-form headings, a direct answer in the first two sentences of each section, and real tables for anything comparative. This is what earns featured snippets, PAA placement and AI Overview citation.`,
    `Commercial restraint is the strategy on this page. The product reference must be genuinely useful at the point it appears and nowhere else. A reference page that reads as a sales page loses the links and citations that make it worth building.`
  ],
  deliverExtra: [
    `L2) CITABILITY ASSESSMENT — What this page offers that no current source does · Who would link to it and why · The specific passages built for extraction, and the feature each targets.`
  ]
});
