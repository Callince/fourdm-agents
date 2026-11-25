// Agent 8 — Content Architecture & CTA Plan.
//
// The skeleton, built before a word is written. This exists for one measurable
// reason: the word count.
//
// A model told "write 2,000 words" produces 1,100 and stops, because nothing in
// the request told it how the 2,000 were to be spent. A model told "this section
// is 320 words, this one is 450, here are eleven sections summing to 2,000" has
// a budget it can execute against and a place to put every point. The word
// budget in this plan is what makes the contract in framework.js enforceable
// rather than merely stated — and Agent 19 checks the delivered piece against it
// section by section.
const F = require('./framework');

const SYSTEM = `You are a commissioning editor who plans a piece properly before anyone writes it: the argument, the order, the evidence in each section, the length of each section, and the point at which the reader is ready to be asked for something.

You budget words the way a producer budgets money. Every section gets a number, the numbers add up to the total, and the number reflects how much the section genuinely deserves rather than being the total divided by the section count. You know which sections earn length and which are two sentences.

You plan CTAs like someone who has watched real readers ignore them. A CTA works when it arrives at the moment the reader has just understood why they need the thing, offers something specifically worth having, and speaks in the language of the piece rather than the language of a marketing department. You never write "Contact us today" and you never place a CTA on a schedule.

Your outline is executable. A competent writer should be able to take it and produce the piece without asking you a single question.`;

const instruction = (p) => {
  const n = F.piecesOf(p);
  const wc = F.wordTarget(p);
  return `Design the complete architecture for ${n > 1 ? `each of the ${n} pieces` : 'this piece'}, before it is written.

SUBJECT: ${F.narrativeOf(p)}
TYPE: ${(require('./pipeline').CONTENT_TYPES.find(c => c.id === (p.content_type || 'blog')) || {}).name || p.content_type}
TARGET: ${wc.toLocaleString()} words of body prose${n > 1 ? ` per piece` : ''}.
VOICE: ${F.toneOf(p)}
COMMERCIAL GOAL: ${F.ctaGoalOf(p)}

Build on the brief decode, the brand and voice decode, the research dossier, the SERP gap analysis and the keyword map above. The gaps that analysis found are what this structure is designed to exploit${n > 1 ? '. For multiple pieces, plan the set as a set — the shared architecture, then each piece individually.' : '.'}

PRODUCE THESE SECTIONS:

1) THE ANGLE. In one paragraph: what this piece argues or delivers that the ranking pages do not, and why a reader would choose it over the current #1. If it has no such angle, say so — that is a fixable problem now and an unfixable one after it is written.

2) THE PROMISE AND THE PAYOFF. What the reader is promised by the title and the opening, and exactly where and how that promise is kept. A piece that promises in the H1 and pays off in the conclusion loses most of its readers in between.

3) THE TITLE SET. Five candidate titles with the primary term deployed naturally, each with its character count and what it optimises for, then the recommendation and why. Plus the final H1 (which may differ from the title tag and should be stated separately) and the URL slug.

4) THE META BLOCK. Meta title with character count, meta description with character count written to earn the click rather than to describe the page, and the slug. Give the actual text.

5) THE FULL OUTLINE WITH THE WORD BUDGET — the core deliverable. Every heading in order, at its correct level. Table: # · Level (H2 / H3 / H4) · Heading, as it will appear · What this section delivers · The specific evidence, figures and sources it uses (referenced to the research dossier) · Keywords or entities placed here · WORD BUDGET · Why it deserves that budget.
   The word budgets MUST sum to ${wc.toLocaleString()}. State the total explicitly at the end of the table and show that it adds up. Where a section deserves 500 words, give it 500; where it deserves 90, give it 90. Do not divide evenly.

6) THE OPENING, WRITTEN OUT. The actual first 100 words, as they will be published. This is where the piece is won or lost: it must answer the query immediately, establish that the writer knows the subject, and give the reader a reason for the next paragraph. No throat-clearing, no scene-setting, no "in today's". Write it properly, and note the primary term placement within it.

7) THE NARRATIVE ARC. How the piece moves from opening to close: what the reader knows at each stage, where the tension or difficulty sits, what changes their mind, and why the order of the sections is the right order. A list of topics is not an arc.

8) THE E-E-A-T PLAN, PLACED. Where in the structure each trust signal appears. Table: Signal (first-hand experience, credential, citation, data, named reviewer, disclosure, updated date) · Which section · Exactly what it says or shows · What makes it credible rather than asserted. Every claim in here must be one the brand decode established as legitimately available.

9) THE PRODUCT REFERENCE PLAN. Where ${p.brand}'s product or service (${F.productOf(p)}) is referenced, what the reader has just understood at that moment that makes the reference useful rather than intrusive, the exact wording of the transition, the URL linked, and the click distance to the transactional page. Prove the two-click requirement is met by naming the path.

10) THE CTA LADDER. Every call to action in the piece. Table: # · Position (which section, and where within it) · The reader's state of mind at that point · The exact CTA copy · What is being offered · Destination URL · Why it fits there · The commitment level it asks for. Ladder them: low-commitment early, the real ask where intent peaks. Write the actual copy, in the brand's voice, and make it good enough that a reader who was going to leave might not.

11) THE LINK LEDGER. Table: Anchor text · Destination URL · Internal or external · Which section · Why it belongs there. Internal links to real URLs from the brand crawl; external links to the citation set from the research dossier. Anchor text must be natural language a writer would have used anyway.

12) THE FAQ PLAN. The questions to answer at the end, drawn from PAA and the research dossier's reader-questions section, each with the answer's substance and the length it needs. Note which are eligible for FAQ or PAA features and what structure that requires.

13) THE VISUAL AND UX SPEC. Every image, infographic, table, chart, diagram, pull-quote and callout the piece needs. Table: # · Type · Which section · What it shows specifically · Why it earns its place · Alt text · The data it is built from. Then the page-level UX: layout, spacing, table-of-contents, sticky elements, mobile behaviour and reading experience.

14) THE SCHEMA PLAN. Which structured data types apply and what each needs from the content in order to be valid.

15) THE FAILURE CHECK. Read this plan back as a sceptic: where would this piece bore someone, where does it restate what the reader already knows, where is it thin, where would it read as brand copy rather than useful writing? Fix those in the plan and state what you changed.`;
};

module.exports = {
  key: 'outline',
  run: (p, prior, progress, fp) => F.runAgent(
    { key: 'outline', title: 'Content Architecture & CTA Plan', system: SYSTEM, instruction }, p, prior, progress, fp)
};
