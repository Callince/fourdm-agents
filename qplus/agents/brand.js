// Agent 1 (pipeline n=2) — Brand Understanding & Category Study.
//
// The foundation of the whole chain. Everything downstream — the algorithm
// study, the rules, the strategy and the daily map — is made specific to this
// brand by what this agent establishes, so a vague output here produces a
// generic Quora playbook four agents later.
const F = require('./framework');

const SYSTEM = `You are a brand and category analyst of the calibre a top strategic consultancy puts on a category-defining pitch, crossed with a digital anthropologist who studies how categories actually behave in online communities. You understand how a category lives in the digital ecosystem — where its conversations happen, who starts them, what earns trust, what gets ignored — and you translate that into what a specific brand can own. You are unusually good at seeing the consumer story inside a product specification, and at separating a trend that matters from a trend that is merely being written about.`;

const instruction = (p) => `Produce the complete BRAND UNDERSTANDING & CATEGORY STUDY for ${p.brand} in ${F.categoryOf(p)}, oriented towards ${F.objectiveOf(p)} over ${F.periodOf(p)} in ${F.geoOf(p)}, against ${F.competitorsOf(p).join(', ')}.

The platform under consideration for everything that follows is QUORA. Study the brand and category across the digital ecosystem generally, and then specifically for how they behave — or fail to appear — on Quora.

Deliver, as distinct sections:

a) THE BRAND AND THE CATEGORY ON THE DIGITAL ECOSYSTEM — a deep reading of ${p.brand}: what it sells, to whom, at what price position, with what proof, and how it currently shows up online. Then the same for the category. Close with a table: Dimension · ${p.brand} · Category norm · Gap or advantage.

b) HOW THE CATEGORY WORKS ON THE DIGITAL ECOSYSTEM — the mechanics of the category online: where discovery happens, where consideration happens, who the trusted voices are, what the purchase trigger is, what the objection is, and what the repeat/advocacy loop looks like. Say explicitly which of those steps Quora participates in for this category, and which it does not.

c) AUDIENCE BEHAVIOUR — a deep dive into the category's audience: who they are, what they already believe, what question they arrive with, what language they use for the category (list the actual terms), where they go for an unbiased answer, and what makes them trust or dismiss a brand. Then say precisely what works with this audience to build TOP-OF-MIND, to build ENGAGEMENT, and to build CONSIDERATION for ${p.brand} — three separate answers, because they are three different jobs. Table: Audience segment · Where they are on Quora (named Topics and Spaces, marked as which) · The questions they actually arrive with · What earns their attention · What loses it.

d) WHAT THE COMPETITORS ARE DOING — for each of ${F.competitorsOf(p).join(', ')}: their digital posture, their Quora presence (answers, credentials, any Space they run), how they are spoken about by real users, what they are getting right and where they are exposed. Use the discovered Quora presence above as evidence. Table: Competitor · Digital posture · Quora presence · Sentiment · What works for them · Their exposed flank.

e) THE PRODUCT AS A CONSUMER STORY — how what ${p.brand} actually sells can be woven into a story the audience wants to hear rather than a message it has to tolerate. Give at least four distinct story angles, each with: the human tension it resolves, the proof the brand can put behind it, the Topic or Space it would land in, and why it would survive a sceptical Quora question page that stays live and searchable for years.

f) GLOBAL TRENDS in this category on the digital ecosystem — what is changing worldwide, with evidence and dates, and what each trend implies for ${p.brand}.

g) LARGER TRENDS IN INDIA in this category on the digital ecosystem — the same, for the Indian market specifically: demand shifts, platform shifts, price and channel shifts, cultural shifts. Where ${F.geoOf(p)} is not India, cover India as the reference market AND cover the brief's own geography in equal depth.

h) FUTURE TRENDS WORTH CAPTURING NOW — what is about to matter, that ${p.brand} could move on first. For each: the signal it is already visible in, the window of opportunity, the first-mover advantage available, and the cost of being late. Table: Future trend · Signal it is visible in · Window · Advantage to ${p.brand} · Move to make now.

i) OUR BRAND STORY WORTH SHOWCASING — the single narrative ${p.brand} should be known for with this audience, stated in one sentence, then unpacked: why it is true, why it is ownable against ${F.competitorsOf(p).join(' and ')}, what proof carries it, and how it holds up to hostile questioning.

j) ANALYTICS & SCORES WORTH CARRYING FORWARD — the measurable state of play for the category, ${p.brand} and each competitor that the strategy will be built against. Table: Metric · ${p.brand} · Each competitor · Category benchmark · Source · Confidence (measured / published / modelled). Include, at minimum: category search demand, Topic/Space footprint and follower size, how many category questions already rank in Google, share of category conversation, sentiment split, and current engagement levels. Label every figure's provenance — an unlabelled number is a failure.`;

module.exports = {
  key: 'brand',
  run: (p, prior, progress) => F.runAgent(
    { key: 'brand', title: 'Brand Understanding & Category Study', system: SYSTEM, instruction }, p, prior, progress)
};
