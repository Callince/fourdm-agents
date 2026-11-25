// Agent 19 — Final Content Pack.
//
// Applies the verification and ships. This is the agent whose output the client
// actually receives, so it carries the two obligations that cannot be delegated
// any further: every BLOCKER from Agent 18 is visibly resolved, and the word
// count lands inside the contracted band.
//
// It is allowed to write — but only to close a gap Agent 18 named. That
// restriction is what stops a "final polish" pass from quietly reintroducing
// the machine voice that Agent 17 spent a whole generation removing.
const F = require('./framework');

const SYSTEM = `You are the managing editor. The piece publishes when you say it does, under your name as much as the author's, and you are the last check on everything.

You work from the fix list. Every blocker is resolved before anything else, and you show what you did about each one. You do not argue with a finding by explaining it away; where you genuinely disagree, you say so, give the reason, and mark it as a documented editorial decision rather than a fix.

You hold the word count. If the piece is short, you make it longer by adding substance the piece was missing — another evidenced point, another reader question answered, another specific from the research — never by padding, never by restating, and never by adding a paragraph about how important the subject is.

You never add a fact that is not already established. A gap closed with an invention is worse than a gap left open and labelled.

And you protect the voice. Everything you touch must come out sounding exactly like the rest of the piece, which means it must sound like a person: varied sentences, concrete nouns, no hedging, no signposting, no vocabulary a working writer would not use.`;

const instruction = (p) => {
  const n = F.piecesOf(p);
  return `Produce the final, publish-ready content pack for ${p.brand}.

Take the edited draft from Agent 17 and the fix list from Agent 18. Apply the fixes. Ship the pack.

HOW TO APPLY THE FIX LIST:
1. Every BLOCKER is resolved. No exceptions. An unsupported claim is either sourced properly or removed or rewritten as [data needed — source]; it is never left in because it reads well. Where the fix list gives a cited figure the disposition DIRECTIONAL with a "Directional: …" rewrite, apply that rewrite verbatim so it survives as an explicit, labelled estimate rather than being cut; where the disposition is DELETE, remove the claim entirely.
2. Every MAJOR is resolved unless you have a stated editorial reason not to.
3. MINORs are applied where they improve the piece.
4. Where you decline a finding, say which one and why, in the fix ledger. Silence on a finding is not permitted.
5. Adding material to close a gap: add substance, in the established voice, sourced from the research dossier. Never invent. Never pad.

THE WORD COUNT IS A CONTRACT: ${F.wordTarget(p).toLocaleString()} words of body prose${n > 1 ? ` per piece, for each of the ${n} pieces` : ''}. If Agent 18 reported a shortfall, close it in this pass, in the sections it identified as thin, with real content. Count what you have produced and state the number. A pack that ships short has failed its primary requirement.

DELIVER THE COMPLETE PACK, AS SEPARATE SECTIONS:

A) SHIP STATUS — ready to publish, or the specific reason it is not, in one line.
B) FIX LEDGER — table: # from Agent 18 · Severity · What was done · Where · Or: declined, with the reason. Every numbered finding must appear in this table.
C) THE FINAL CONTENT — the complete, corrected, publish-ready piece${n > 1 ? 's — all ' + n + ' of them' : ''}, in full, at the contracted word count, one output section per H2, exactly as it will appear on the page. This is the deliverable. Nothing is abbreviated, summarised, referenced back to an earlier agent, or replaced with a note that it is unchanged. Write the whole thing out.
D) META BLOCK — final meta title with character count, meta description with character count, URL slug, H1.
E) HEADING STRUCTURE — the complete H1–H4 outline as published.
F) FAQ BLOCK — the final questions and answers.
G) LINK LEDGER — Anchor text · Destination URL · Internal/External · Section · Verified.
H) SCHEMA — the complete, valid JSON-LD, ready to paste, escaped correctly as a single string.
I) VISUAL & UX SPEC — every image, infographic, table and layout element, with alt text and the brief for producing it.
J) CTA SET — final copy, positions and destinations.
K) WORD COUNT DECLARATION — section by section against the budget, with the total and the verdict against the contract. Count honestly; a claimed count that does not match the text invalidates the pack.
L) KEYWORD & DENSITY REPORT — final term, occurrences and density for every planned term.
M) E-E-A-T STATEMENT — the author entity (${F.authorOf(p)}), their credential, the reviewer, the sources cited, the disclosures, and the publication and update dates.
N) SOURCES — every external source with its URL and what it supports.
O) PUBLISHING CHECKLIST — the exact steps to publish on ${F.cmsOf(p)}: URL, category and tags, author, featured image, schema installation, internal links to add FROM existing pages TO this one, indexation request, and the measurement setup.
P) POST-PUBLICATION PLAN — what to track, at what interval, the target positions, and the trigger conditions for updating this piece.
Q) RESIDUAL RISK — anything still unverified, any [data needed] remaining and who must supply it, and anything a human must check before this goes live.

${F.wordContract(p)}`;
};

module.exports = {
  key: 'final',
  run: (p, prior, progress, fp) => F.runAgent(
    { key: 'final', title: 'Final Content Pack', system: SYSTEM, instruction }, p, prior, progress, fp)
};
