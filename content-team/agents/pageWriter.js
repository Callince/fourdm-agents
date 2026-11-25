// The shared body of the four page-content workflows — category, product,
// landing/hub and informative (/prompts/content-category, -product, -landing,
// -informative).
//
// On the library these four pages are byte-identical apart from one word in the
// objective line and the page noun. Their forms are identical too: narrative,
// primary / secondary / long-tail keywords, word count (1500), number of pages.
//
// They remain four separate agents — four keys, four modules, four entries in
// the pipeline — because that is how the library models them and how the user
// picks them. What they share lives here so that improving the prompt improves
// all four, and so they cannot silently drift apart.
const F = require('./framework');
const W = require('./writerCore');

// `kind` is the noun as the library uses it: 'category page', 'product page',
// 'landing / hub page', 'informative page'.
// `focus` is the handful of extra requirements that genuinely belong to that
// page type — the library leaves these implicit, and leaving them implicit is
// how a product page comes back reading like a category page.
function makePageWriter({ key, title, kind, focus = [], deliverExtra = [], schema = 'WebPage' }) {
  const instruction = (p) => {
    const n = F.piecesOf(p);
    return `OBJECTIVE — write or rewrite ${n > 1 ? `${n} fresh ${kind}s` : `a fresh ${kind}`} for the specific product range or narrative given, so that the content scores the highest against Google's current standards under the latest algorithm, including every change from March 2025 to March 2026.

${W.inputs(p, [
  `Narrative: ${F.narrativeOf(p)}`,
  `Primary keywords targeted: ${F.keywordsOf(p)}`,
  `Secondary keywords: ${F.secondaryOf(p)}`,
  `Long-tail keywords: ${F.longtailOf(p)}`,
  `Number of pages required: ${n}`,
  `Page type: ${kind}`
])}

${W.KNOWLEDGE}

${W.requirements(p, 'Page', {
  keywordPoint: `Filter every keyword for this page using Ahrefs, DataForSEO and Semrush. Add the further relevant keywords matching the primary term that carry real search volume, and deploy the secondary and long-tail sets given above. Readjust the keyword density so the page scores maximum under the current ranking systems without reading as stuffed — the density plan from the Keyword & Entity Map above is binding, and you must state the density you landed on.`,
  headings: 'the most apt meta data for the page to gain the highest score on Google SEO, and the right H1, H2, H3 and H4 headers with the right content beneath each — built from the keyword list and from the Ahrefs research',
  extra: focus
})}

${W.writeDirective(p, kind)}

${W.deliverables(p, kind, { schema, extra: deliverExtra })}

${W.CLOSING(p)}`;
  };

  return {
    key,
    run: (p, prior, progress, fp) => F.runAgent(
      { key, title, system: W.SYSTEM, instruction }, p, prior, progress, fp)
  };
}

module.exports = { makePageWriter };
