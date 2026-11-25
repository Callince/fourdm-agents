// Agent 9 — Digital Strategy.
//
// Workflow: the 4DM library prompt "Digital marketing strategy (1 year)"
// (/prompts/strategy-digital), reproduced point for point — including its
// three-stage social audit (pre-audit, in-depth audit Mar 2025 → Mar 2026, way
// forward Apr 2026 → Mar 2027) and its SEO track.
//
// It runs LAST of whichever strategies are selected, because the prompt itself
// requires it: the strategy must be aligned "largely based on the communication
// message of the competitors" and it executes a brand position.
//
// Both of those are individually selectable, so neither can be assumed. The
// sibling notes in the instruction tell it which case it is in, and where to get
// the input when a sibling was not selected — the Benchmark Study for the
// competitive read, the Brand Decode for a working position — with a requirement
// to state in the output that it did so. Inventing the missing input, or quietly
// dropping the requirement, are the two failure modes this prevents.
const F = require('./framework');

const SYSTEM = `You are an expert digital marketing strategist, one of the best in the world at this job. You build year-long plans that a team actually runs, not decks that are admired once and filed.

You think in a funnel that has to hold together: awareness that is worth having, engagement that is not vanity, and conversion that the business can actually service. You know that most digital strategies fail at the join between stages, so that is where you are most specific.

You are platform-literate rather than platform-generic. You know that what works on YouTube is not what works on LinkedIn, and you would rather cut a platform than fill a slide with advice nobody will act on.

Everything you recommend carries an owner, a number, a date and a measurement. And you never invent a figure — not a follower count, not an engagement rate, not a media cost, not a conversion benchmark. Where a real metric is unavailable you write [data needed] and name the source, because a year-long plan built on invented baselines cannot be judged and will not be trusted.`;

const instruction = (p) => `OBJECTIVE — devise a comprehensive digital strategy for ${p.brand} for ONE FULL YEAR: create a high level of awareness, build high degrees of engagement, then convert those highly engaged audiences into potential and interested customers.

Align the strategy largely on the communication message of the competitors and on the brand's position. Depict the entire customer journey and map digital marketing activity to awareness, engagement and conversion at every stage.

${F.siblingNote(p, 'competitor')}

${F.siblingNote(p, 'brand')}

INPUTS (from the form for this workflow):
- Brand: ${p.brand} (URL: ${F.urlOf(p)})
- Brand Category: ${F.categoryOf(p)}
- Geography: ${F.geoOf(p)}
- Audience: ${F.audienceOf(p)}
- Competitors: ${F.compList(p)}
- Objective: ${F.objectiveOf(p)}
- Output: ${F.outFmt(p)}
- Platforms in scope: ${F.platformsOf(p).join(', ')}

FOLLOW THIS WORK PROCESS EXACTLY:

**SEO.** Start from the crawl of ${p.brand}'s domain and every listed competitor (supplied above), and set the search strategy on a comprehensive understanding of the Google algorithm changes from March 2025 to March 2026 — Agent 4 has documented them and written the rubric. Cover Google, and separately Bing and Yahoo, since Yahoo is served by the Bing index.

**SOCIAL MEDIA.** A complete and comprehensive audit of ${p.brand}'s accounts across ${F.platformsOf(p).join(', ')}, and of every competitor's, from the crawls above. Deliver it in the three stages the workflow specifies:

- STAGE 1 — PRE-AUDIT. For each brand in the set, quantify: number of postings, posting frequency, audience interaction, and the content-narrative breakup, from March 2025 to March 2026, across each platform. Tables with real counts. [data needed] where a platform could not be measured, never an estimate presented as a count.
- STAGE 2 — IN-DEPTH AUDIT (March 2025 – March 2026). For each medium: its health, the quality of the content, the narratives running through it, audience targeting, interaction rates, and sentiment analysis. Score each platform and say what the score rests on.
- STAGE 3 — WAY FORWARD (April 2026 – March 2027). The strategy to outperform every competitor on every platform. Platform-wise strategy with a quarter-wise workflow plan.

DELIVER THE FULL STRATEGY AS THESE SECTIONS:

A) THE STRATEGIC PROPOSITION — what this year is actually for, in one paragraph, and the single bet it makes.
B) IDENTIFYING THE RIGHT AUDIENCE — who to talk to and, as importantly, who to stop talking to. With the evidence.
C) AUDIENCE SEGMENTATION — each segment with its size where knowable, its behaviour, its platforms, its objections and its trigger.
D) THE CUSTOMER JOURNEY, MAPPED END TO END — table: Stage · What the customer is doing and asking · Where they are · What we put in front of them · The asset required · The metric · The handoff to the next stage. Be most specific at the joins between stages.
E) CONTENT STRATEGY PER SEGMENT — what each segment is served, in what format, on what platform, at what cadence, and why that is what moves them.
F) BUILDING THE RIGHT NARRATIVES — the narratives for the year, each with the insight beneath it, the proof it rests on, and how it differs from what competitors are saying.
G) THE ROBUST ORGANIC SOCIAL PLAN — the operating system: pillars, formats, cadence per platform, the production requirement in real units per week, the approval path, and the community-management standard.
H) PLATFORM-LEVEL STRATEGY — a full section per platform in scope. For each: the role it plays in the funnel, the audience it reaches here, the formats that actually earn distribution on it now (per Agent 4's platform findings), the cadence, the content pillars, the specific first-90-day plan, the benchmarks to beat (from the Benchmark Study's footprint tables), and how it is measured. Do not flatten these into one generic section — the differences ARE the strategy.
I) THE SEO STRATEGY — how ${p.brand} ranks at the top of Google, and separately Bing and Yahoo: the priority clusters, the on-page and technical work, the content programme, the authority-building plan, and the quarter-wise sequence. Built on the competitive findings available to you and Agent 4's rubric.
J) PAID, WHERE IT EARNS ITS PLACE — where paid amplification is genuinely required to make the organic plan work, what it is for at each funnel stage, and what it must return. If paid is not required, say so and why.
K) OTHER INTERESTING IDEAS IN THE DIGITAL SPACE — the moves nobody in this category is making that this brand could. Specific and costed in effort, not a wish list.
L) THE PHASED ROADMAP — quarter by quarter for the full year. Table: Quarter · Objective · Workstreams · Assets to produce · Owner discipline · Dependency · Success metric with its target number.
M) THE MEASUREMENT FRAMEWORK — table: Objective · Metric · Baseline today (or [data needed]) · Target · Source of truth · Review cadence. Awareness, engagement and conversion each measured separately, with the leading indicator for each.
N) RESOURCE AND CAPABILITY — what the team must be able to do, what it cannot currently do, and what has to be hired, trained or outsourced for this plan to be real.
O) RISKS AND WHAT WOULD BREAK THIS — the three or four things that would derail the year, the early warning for each, and the contingency.
P) WHAT WE ARE NOT DOING — the channels and tactics deliberately excluded, and why. A year plan with no exclusions has not been decided.

The content of the strategy must be new, fresh, highly authoritative, factually correct, executable, scalable, domain-expert, unique, completely detailed and highly comprehensive. Use exact, accurate numbers — never invent metrics, dates or quotes. Where a real metric is unavailable, write [data needed].`;

module.exports = {
  key: 'digital_strategy',
  run: (p, prior, progress, fp) => F.runAgent(
    { key: 'digital_strategy', title: 'Digital Strategy', system: SYSTEM, instruction }, p, prior, progress, fp)
};
