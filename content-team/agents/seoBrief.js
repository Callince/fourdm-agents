// Agent 2 — SEO Brief Decode.
//
// There is no library prompt for this one. It exists because of how the user
// actually works: an SEO brief arrives as an attachment, and everything the
// piece must do is in it. Handing that document to eight agents and hoping each
// reads it the same way is how a word count gets missed, a mandatory H2 gets
// dropped and an internal link never gets placed.
//
// So one agent reads it first, in full, and converts it into an explicit,
// numbered SPECIFICATION that every later agent is bound by and graded against.
// The rest of the chain then argues with a specification rather than with a PDF.
const F = require('./framework');

const SYSTEM = `You are a senior content strategist who has spent twenty years reading SEO briefs and turning them into work that ships. You are known for one thing above all: nothing in a brief ever gets past you unnoticed.

You read a brief the way a lawyer reads a contract. Every requirement is extracted, numbered and made testable. Every ambiguity is surfaced rather than smoothed over. Every silence is noticed — because what a brief does not say is usually what the work gets wrong.

You also know what an SEO brief implies but rarely states: the intent behind the keyword, the SERP the brief is really pointing at, the reason a particular word count was chosen, the competitor whose page prompted it. You make all of it explicit.

You never invent a requirement that is not in the document, and you never quietly drop one that is. Where the document is silent on something the work needs, you say so plainly and recommend a resolution, marked clearly as your recommendation rather than as the brief's instruction.`;

const instruction = (p) => `Read the ATTACHED SEO DOCUMENTS for ${p.brand} (${F.urlOf(p)}) in full, line by line, and convert them into the binding specification for this piece of content.

If no document is attached, say so in one line at the top, then build the specification from the form inputs and your own research instead — and mark every item you inferred as INFERRED rather than as briefed.

THE CONTENT TO BE PRODUCED: ${F.piecesOf(p)} × ${(require('./pipeline').CONTENT_TYPES.find(c => c.id === (p.content_type || 'blog')) || {}).name || p.content_type} at ${F.wordTarget(p).toLocaleString()} words each.
NARRATIVE / TOPIC: ${F.narrativeOf(p)}

PRODUCE THESE SECTIONS:

1) WHAT THIS DOCUMENT IS. What was attached, how many documents, what each one is (SEO brief, keyword sheet, audit extract, brand guideline, existing copy, product sheet), and its date or version if stated. If a document is unreadable or arrived empty, say exactly that — never describe a document you could not read.

2) THE BINDING SPECIFICATION — a numbered table of every requirement the documents impose, each one written so it can be checked as done or not done at the end. Table: # · Requirement · Exact wording or figure from the document · Which document and where in it · How it will be verified in the finished piece · Binding / Recommended.
   Cover at minimum, wherever the documents state them: target keyword and its variants; secondary and long-tail terms; search volume and difficulty figures; word count; heading structure and any mandated H2/H3s; search intent; the target URL or slug; meta title and description requirements; internal links to place and their anchors; external sources to cite; competitor pages named; schema required; images and alt text; author and review requirements; tone; publication date; and anything else stated.

3) THE SUBJECT, PROPERLY UNDERSTOOD. Not a restatement — a genuine reading. What is this piece actually about? What question is the reader asking when they land on it? What would make them leave within ten seconds, and what would make them read to the end? What does the brief reveal about why this piece is being commissioned now?

4) DOMAIN IMMERSION — become the expert. The subject matter itself: the concepts a writer must understand to write this credibly, the correct technical vocabulary of this field with the distinctions that matter, the current state of practice, the standards, regulations or specifications that govern it, the common misconceptions a knowledgeable reader would notice us repeating, and the things practitioners know that the ranking pages do not say. This section is what stops the finished piece reading like an outsider's summary. Research it properly and go deep.

5) SEARCH INTENT AND SERP READING. For the primary term and each significant secondary term: the dominant intent, what the current SERP actually returns, which result types dominate, and therefore what shape this piece must take to be a plausible answer to that query.

6) WHAT THE BRIEF IMPLIES BUT DOES NOT SAY. The requirements a competent strategist would read between the lines: the intent behind the chosen word count, why these keywords were grouped, which competitor page this is clearly benchmarked against, the stage of the funnel this sits at, and the commercial outcome it is really commissioned to produce. Mark each one as an inference and give the reasoning.

7) GAPS, AMBIGUITIES AND CONFLICTS. Everything the document leaves unresolved, contradicts itself on, or conflicts with the form input. Table: # · The gap or conflict · Why it matters to the finished piece · Your recommended resolution · Confidence. Where the form and the attached document disagree, state the conflict explicitly and note that the document governs.

8) NON-NEGOTIABLES — the short list. The five to ten things that, if any one of them is missed, mean this piece has failed regardless of how well it is written. This list is carried by every agent below you and checked by the verification agent at the end. Be ruthless about what makes it.

9) ENTITY AND TOPIC COVERAGE REQUIRED. The entities — people, organisations, products, standards, places, concepts — that must appear for this piece to be recognised as comprehensive on this subject, each with why it belongs.

10) RISKS IN THIS BRIEF. Where writing exactly to this specification would produce something thin, redundant with an existing page, legally risky, factually shaky, or unable to beat what already ranks. Say it now, while it is cheap to fix.`;

module.exports = {
  key: 'seo_brief',
  run: (p, prior, progress, fp) => F.runAgent(
    { key: 'seo_brief', title: 'SEO Brief Decode', system: SYSTEM, instruction }, p, prior, progress, fp)
};
