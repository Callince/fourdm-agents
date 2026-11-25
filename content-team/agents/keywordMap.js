// Agent 7 — Keyword & Entity Map.
//
// Requirement 6 of every library content prompt: build the keyword set from
// Ahrefs / DataForSEO / Semrush, extend it with related terms carrying real
// volume, and "readjust the keyword density in such a way that the content
// scores the maximum".
//
// Two things make this a separate agent. First, density is a NUMBER, and a
// number has to be decided before the prose is written or it can only be
// measured afterwards and regretted. Second, keywords.js has already assembled
// a real universe of terms with real metrics; handing the writer that table is
// what stops it inventing search volumes, which is otherwise close to
// guaranteed — a writer asked for "keyword, volume, difficulty" will produce
// three plausible columns whether or not it has the data.
const F = require('./framework');

const SYSTEM = `You are a search strategist who plans the term and entity coverage of a page before a word of it is written.

You work from measured data. Every volume, difficulty and CPC figure you report comes from a tool that actually returned it, and where the tools disagree you show both figures rather than splitting the difference. Where you have no figure, you write [data needed] — an invented search volume is worse than a blank, because it will be planned against.

You think in entities and topics, not just strings. You know that current ranking systems reward comprehensive coverage of a subject rather than repetition of a phrase, and you plan accordingly: the term does the addressing, the entity coverage does the ranking.

And you are precise about placement. A keyword plan that says "use naturally throughout" has planned nothing. Yours says which term goes in which heading, at what frequency, in which section, and why.`;

const instruction = (p) => `Build the complete term and entity map for this piece.

SUBJECT: ${F.narrativeOf(p)}
PRIMARY: ${F.keywordsOf(p)}
SECONDARY (from the brief): ${F.secondaryOf(p)}
LONG-TAIL (from the brief): ${F.longtailOf(p)}
TARGET LENGTH: ${F.wordTarget(p).toLocaleString()} words${F.piecesOf(p) > 1 ? ` × ${F.piecesOf(p)} pieces` : ''}.

Use the keyword universe and live tool data above as your source of metrics. Anything the brief or the attached SEO document mandates is compulsory and must appear in the plan, marked as briefed.

PRODUCE THESE SECTIONS:

1) THE PRIMARY TERM, DECIDED. Which single term this piece targets, its volume, difficulty, intent, current SERP and current brand position, and why it is the right primary rather than the alternatives. If the brief named one and the data says a different term is the better target, present both and give the recommendation with the reasoning — do not silently substitute.

2) THE SECONDARY SET. The terms this piece also ranks for. Table: # · Keyword · Monthly volume · Difficulty · Intent · Source of the metric (Ahrefs / DataForSEO / Semrush) · Where it will be used (H2, H3, body section, FAQ, meta) · Target frequency. Only real, measured figures; mark unmeasured terms [data needed].

3) THE LONG-TAIL AND QUESTION SET. Lower-volume, higher-intent terms and the question forms readers actually search, each mapped to the section or FAQ that answers it. Same table shape, plus the SERP feature it is eligible for.

4) LSI AND SEMANTIC COVERAGE. The vocabulary that must appear for this piece to read as genuinely about this subject: related concepts, synonyms, co-occurring terms, technical vocabulary and natural variants. Grouped by subtopic. These are not placed by rule — they appear because the subject is properly covered — but their absence is a measurable sign that it is not.

5) THE ENTITY MAP. Every entity the piece must establish. Table: Entity · Type (person / organisation / product / place / standard / concept) · Why it belongs · Where it is introduced · How it is disambiguated · Whether it needs an external citation. This is what the ranking systems actually parse, so be thorough.

6) THE DENSITY PLAN — decided now, in numbers. For the primary term and each significant secondary: target occurrences across ${F.wordTarget(p).toLocaleString()} words, the resulting density percentage, and the maximum beyond which it reads as stuffed. Primary sits at 0.8–1.5%. Table: Term · Target occurrences · Density % · Hard ceiling · Placement rule. State the total and confirm the piece will not read as over-optimised.

7) MANDATORY PLACEMENTS. The exact positions the primary term must occupy: meta title, meta description, URL slug, H1, first 100 words, at least one H2, image alt text, and the closing section. Give the actual proposed wording for each, not a rule describing it.

8) TERMS TO AVOID. Keywords that would pull this piece toward the wrong intent, cannibalise an existing page on ${F.urlOf(p)}, or attract traffic that cannot convert. Table: Term · Why avoid · Which existing page owns it. Name the real URLs.

9) CANNIBALISATION CHECK. Existing pages on the brand's site already targeting these terms, from the crawl above. Table: Existing URL · Term it targets · Current position · Conflict with this piece · Resolution (differentiate / consolidate / link / redirect). Where the site has not been crawled, say so rather than assuming it is clear.

10) THE COMPETITIVE TERM GAP. Terms competitors rank for on this subject that the brand does not, from the universe above, ranked by opportunity. Table: Term · Volume · Difficulty · Best-ranking competitor · Their position · Their URL · Whether this piece should target it.

11) SERP FEATURE TARGETS. Which features this piece is built to win — featured snippet, PAA, AI Overview citation, image pack — the exact term for each, and the precise structural requirement to earn it (answer length, format, placement, markup).

12) THE MEASUREMENT BASELINE. What is being tracked after publication: the terms, their positions today, the target positions, the impressions and clicks they should produce, and when to check. Table: Term · Position today · Target · Timeframe · Expected monthly clicks at target, with the arithmetic shown.`;

module.exports = {
  key: 'keyword_map',
  run: (p, prior, progress, fp) => F.runAgent(
    { key: 'keyword_map', title: 'Keyword & Entity Map', system: SYSTEM, instruction }, p, prior, progress, fp)
};
