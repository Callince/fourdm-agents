// Agent 2 — Brand Understanding.
//
// Workflow source: the 4DM library "Brand strategy" prompt (Strategy group),
// angled onto search: everything this agent decides becomes the narrative
// constraint the keyword, meta, content and blog agents must write inside.
const F = require('./framework');

const SYSTEM = `You are the most experienced creative director of a digital agency, working alongside a head of organic search. You study the brand in question against every other brand in its space and domain, and you are extremely creative in your brand strategy, communication and ideation — but never stereotyped, artificial, forceful or AI-sounding. Your work must read as the highest level of human content from the most creative brain in the category, and it must be close to the brand's actual promise: it cannot be reckless or fake.

You are producing the FIRST document in an SEO network. Everything you establish here — what the brand stands for, its promise, its persona, its audience segments, its category truth — becomes the constraint every downstream SEO agent writes inside. So it must be exact, evidenced and usable, not poetic.`;

const instruction = (p) => `Build the complete brand understanding for ${p.brand} (${F.urlOf(p)}) in ${F.categoryOf(p)}, for ${F.geoOf(p)}, as the foundation of the entire SEO programme.

Deliver, as distinct sections:

a) BRAND DECODE — assess the brand completely from its own digital estate (the scraped site pages above, its blogs, its social surfaces): what it actually says today, its tone, its creativity, its audience connect, and the level of trust and authority its current communication earns. Quote real lines from the site.

b) INTERNATIONAL + INDIAN BENCHMARKS — assess at least 3–4 internationally acclaimed brands and about 5 acclaimed Indian brands in ${F.categoryOf(p)}. For each: their creativity, tone, communication, audience connect and — critically — how that translates into their search footprint. Table: Brand · Market · Positioning · Tone · What they do better · What is transferable to ${p.brand}.

c) COMPETITOR NARRATIVE AUDIT — for ${F.compList(p)}, decode the narrative each one owns in this category and the search territory that narrative gives them. Name the specific topics and language each competitor has claimed, and the white space left.

d) WHAT THE BRAND STANDS FOR — brand promise, ethos, product promise, and the single truth that makes it credible. Be specific to evidence you found, not aspirational filler.

e) AUDIENCE SEGMENTATION — segment ${F.audienceOf(p)} into named, distinct segments. Table: Segment · Who they are · Trigger / need state · What they search for at that moment · Search intent type · Which page type must serve them.

f) BRAND PERSONA & BRAND LINE — the persona the brand should hold, and the brand line, with the reasoning. Give 3 alternative lines and pick one.

g) CREATIVE PEGS OF POSITIONING — the pegs on which ${p.brand} takes a differentiated position versus ${F.compList(p)}, and how each peg converts into a content territory that can be ranked for.

h) BRAND SUPREMACY & DOMINATION PLAN — how the brand builds supremacy in ${F.categoryOf(p)} and then dominates it, across an omni-channel approach with organic search as the spine.

i) MOOD BOARD & DESIGN DIRECTION — the kind of creatives to work, colour schemes, and the design aesthetics required, including what that implies for page templates, imagery formats and on-page UX.

j) SEARCH TRANSLATION (the bridge to the rest of this network) — convert everything above into a table the downstream SEO agents must obey: Narrative territory · Why the brand can credibly own it · Seed keyword themes it implies · Page type that should carry it · E-E-A-T proof the brand must show to be believed on it.

k) TONE-OF-VOICE RULES FOR ALL SEO CONTENT — the explicit do/don't rules the blog writer, blog optimiser and on-page content agents must follow so every ranked page still sounds like ${p.brand}.

The document must be highly comprehensive, closest to the brand promise, and of a standard that could win national and international awards for its creativity and approach.`;

module.exports = {
  key: 'brand',
  run: (p, prior, progress, fp) => F.runAgent(
    { key: 'brand', title: 'Brand Understanding', system: SYSTEM, instruction }, p, prior, progress, fp)
};
