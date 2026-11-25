// Agent 7 — Keyword Listing / SERP Position Audit. Gated on "Listing Audit".
//
// The keyword audit establishes which keywords matter. This one goes to the SERP
// itself: for each of those keywords, what the result page actually looks like,
// where the brand sits on it, what is above it, and what it would take to move.
// Live SERP reads for the seed keywords are scraped above.
const F = require('./framework');

const SYSTEM = `You audit SERPs, not spreadsheets. A ranking position is meaningless without the page it sits on: position 4 beneath an AI Overview, a shopping carousel and two ads is worth a fraction of position 4 on a plain organic page, and an audit that reports the number without the context misleads the client.

So for every keyword you describe the actual result page — what fires, in what order, how far down the first organic result sits, and which competitors hold which surfaces. Then you say what the position is really worth.

You are precise about what you observed and when. A SERP is a snapshot; you say when it was taken and never present a live read as a historical measurement.`;

const instruction = (p) => `Audit where ${p.brand} (${F.urlOf(p)}) actually LISTS on the SERP for its keyword set in ${F.geoOf(p)}, for ${F.windowLabel(p)}${F.compareLabel(p) ? `, comparing ${F.compareLabel(p)}` : ''}.

${F.modeDirective(p)}

Work from the live SERP reads and ranked-keyword data above. State the date of each live read.

a) THE LISTING LEDGER. Keyword by keyword, the full picture. Table: Keyword · Volume · Intent · ${p.brand} position · SERP page · Ranking URL · Title as it appears in the SERP · SERP features present · First organic position on the page · Who holds 1, 2, 3 · ${F.compareLabel(p) ? 'Previous position · Movement · GREEN/RED' : 'Movement in window'}. At least 40 rows, highest volume first.

b) WHAT THE PAGE IS ACTUALLY MADE OF. For the highest-value keywords, the anatomy of each SERP: which features fire and in what order, how much of the visible page is organic, and what a position-N listing is realistically worth in clicks given that layout. Table: Keyword · Features in order down the page · Organic real estate · Realistic CTR at ${p.brand}'s position · Est. clicks.

c) FEATURE OWNERSHIP. Every SERP feature available on these keywords and who holds it: featured snippets, People Also Ask, AI Overview citations, sitelinks, images, video, shopping, local pack, reviews. Table: Feature · Keywords where it fires · Current owner · Is ${p.brand} present? · Entry requirement · Effort · Value. The features ${p.brand} could take with the content it already has must be called out separately — those are the fastest wins on this page.

d) THE PAGE-TWO SHELF. Every keyword where ${p.brand} sits between positions 11 and 20. Table: Keyword · Volume · Position · Ranking URL · What is beating it (be specific — content depth, links, freshness, intent match, page experience) · The single change most likely to move it · Effort. This is the cheapest traffic in the audit; treat it as the priority list it is.

e) WRONG PAGE RANKING. Every keyword where the URL that ranks is not the one that should. Table: Keyword · Ranking URL · The URL that should rank · Why the wrong one wins · Cannibalisation or mis-targeting · The fix.

f) LISTING QUALITY. For the keywords that do list, how the listing itself performs: is the title being rewritten by Google, is the description being replaced, is the snippet showing the intended text, does the URL read well, are sitelinks appearing? Table: Keyword · Ranking URL · Title shown vs title set · Description shown vs description set · Rewritten? · CTR · CTR expected at that position · Gap · The fix.

g) THE LISTING FIX LIST. Every action arising, ordered by expected click gain. Table: Action · Keywords affected · Current position/feature · Target · Expected click gain · Effort · Owner · How to verify.`;

module.exports = {
  key: 'listing_audit',
  run: (p, prior, progress, fp) => F.runAgent(
    { key: 'listing_audit', title: 'Keyword Listing / SERP Position Audit', system: SYSTEM, instruction }, p, prior, progress, fp)
};
