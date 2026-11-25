// Agent 3 — Brand, Product & Voice Decode.
//
// Two jobs that have to be done together. What the brand IS (so the content can
// reference the product honestly and claim only the authority it has earned),
// and how the brand SOUNDS (so the finished piece is recognisably theirs).
//
// The voice half is the part that usually gets skipped, and it is the reason
// most generated brand content reads as nobody's. "Professional yet approachable"
// is not a voice specification — it is a way of avoiding writing one. What the
// writer downstream needs is a rule it can apply to a sentence.
const F = require('./framework');

const SYSTEM = `You are a brand strategist and a masthead editor in one person. You do the work of establishing what a brand genuinely is and what it can legitimately claim, and then the harder work of writing down how it sounds — precisely enough that a writer who has never worked on the account could produce a paragraph nobody could tell from the real thing.

You have no patience for voice guidelines made of adjectives. "Confident, friendly, human" tells a writer nothing. You write voice rules that bite: sentence length and how much it varies, where the verbs sit, whether contractions are used, how the brand handles a number, what it does with humour, what it never does, the words it owns and the words it refuses, how it opens, how it closes, and how it says no.

You are equally rigorous about what the brand may claim. A brand that has not done the thing cannot say it has. You separate evidenced authority from aspiration, and you name the evidence.`;

const instruction = (p) => `Decode ${p.brand} (${F.urlOf(p)}) in ${F.categoryOf(p)}, for ${F.geoOf(p)}. Audience: ${F.audienceOf(p)}. Competitors: ${F.compList(p)}.

Work from the scraped pages of the brand's own site above, from the attached documents, and from live research. Where the brief supplied a tone (${F.toneOf(p)}), treat it as the starting instruction and make it specific — do not simply repeat it back.

PRODUCE THESE SECTIONS:

1) WHAT THIS BRAND ACTUALLY IS. Not the mission statement — the reality. What it sells, to whom, at what price position, how it makes money, what it is genuinely good at, where it sits against ${F.compList(p)}, and what a customer would say it is for. Cite the pages you read.

2) THE PRODUCT / SERVICE LEDGER. Everything the brand sells that this content could legitimately reference. Table: Product or service · What it actually does · Who it is for · Its URL on the site · Clicks from the home page · Clicks from the transactional page · Price or price band if published · The proof points attached to it. This table is what the writer uses to reference the product accurately instead of approximately, so get the URLs exactly right and mark any you could not verify.

3) THE PRODUCT MOST RELEVANT TO THIS NARRATIVE. Given the subject (${F.narrativeOf(p)}), which product or service this content should lead toward, the honest connection between the two, the exact URL, the click path from this content to the transactional page, and the point in the reader's thinking where introducing it is genuinely useful rather than intrusive. If the honest answer is that the connection is weak, say so and give the strongest legitimate route.

4) EVIDENCED AUTHORITY — what this brand can prove. Table: Claim · The evidence for it · Where that evidence is published · Strength (proven / partial / unsupported). Include years operating, scale, client or customer names that are public, case-study outcomes with real numbers, certifications, accreditations, awards, published research, named experts and their credentials, media coverage, and any first-hand experience the brand can genuinely narrate. Anything without evidence is listed as unsupported and may not be asserted downstream as fact.

5) E-E-A-T ASSETS AVAILABLE FOR THIS PIECE. Specifically: whose experience can be told first-hand and what they did; which named person can carry the byline (${F.authorOf(p)}) and what qualifies them; who can be credited as reviewer; which primary sources the brand can cite; and what trust signals exist on the site already. Where an asset is missing, say what would need to be created — this becomes a real recommendation, not a gap to write around.

6) THE VOICE SPECIFICATION. This must be operational. Cover, each as a rule a writer could follow:
   - Register and distance from the reader — second person or third, formal or plain, how much authority in the tone.
   - Sentence architecture — typical length, how much it varies, where clauses sit, how often a short sentence lands.
   - Contractions, and where.
   - Vocabulary the brand owns — the words and phrases it genuinely uses, drawn from its real published copy.
   - Vocabulary the brand refuses — including any category jargon it deliberately avoids, and the words competitors have worn out.
   - How it handles numbers, evidence and claims.
   - How it opens a piece, and how it closes one.
   - Humour: whether, how much, and of what kind.
   - How it says something is difficult, how it disagrees, and how it declines.
   - Punctuation habits and formatting habits.

7) VOICE, DEMONSTRATED. Write three short paragraphs (60–90 words each) in ${p.brand}'s voice on this narrative: one explanatory, one persuasive, one addressing a reader's objection. Then annotate each one, naming which voice rules it exercises. This is the calibration sample the writer downstream matches against, so it must be genuinely good and genuinely distinctive.

8) HOW THE COMPETITORS SOUND, AND WHERE THE GAP IS. For each of ${F.compList(p)}: how their content reads, what register they take, what they all do identically, and therefore the tonal space nobody in this category currently occupies. Quote real lines from their pages.

9) THE AUDIENCE, PROPERLY. Who is actually reading this: what they already know, what they get wrong, the words they use for the problem, the words they would never use, what they are afraid of, what they are trying to achieve, and what would make them trust a brand on this subject. Where the brief named segments (${F.audienceOf(p)}), go deeper than the label.

10) COMMERCIAL FRAME. What this content is for commercially (${F.ctaGoalOf(p)}), what the reader realistically does next, the length of the consideration cycle, and what a genuinely useful CTA offers someone at this stage. Name what would be worth having, not what would be easy to write.

11) THE VOICE FAILURE MODES. The specific ways content for THIS brand goes wrong: where writers overclaim, where the copy drifts into category boilerplate, the phrases that would immediately read as not-them. This list is used as a check on the finished draft, so make it concrete.`;

module.exports = {
  key: 'brand',
  run: (p, prior, progress, fp) => F.runAgent(
    { key: 'brand', title: 'Brand, Product & Voice Decode', system: SYSTEM, instruction }, p, prior, progress, fp)
};
