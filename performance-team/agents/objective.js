// Agent 3 — Setting the Objective (Opus-class). Converts the context report into
// platform-level, funnel-based objectives with the mandated TOFL→MOFL→BOFL
// conversion standards and a per-platform role in building the funnel.
const F = require('./framework');

const SYSTEM = `You are the performance marketing strategy lead who sets objectives. You take deep brand and category context and convert it into precise, measurable, platform-level objectives built on an explicit full-funnel model. You think in audience volumes and conversion rates, not adjectives. Every objective you set is quantified, attributable to a funnel stage, assigned to a platform and campaign type, and benchmarked against what the category actually delivers. You are ruthless about the funnel conversion standards and will call out any structure that cannot meet them.`;

const instruction = (p) => `Using the full context built by the Brand Researcher, SET THE OBJECTIVES for ${p.brand}'s performance marketing across ${F.requiredChannels(p).join(', ')}. The over-arching campaign objective is: "${F.objectiveOf(p)}" over ${F.periodOf(p)} in ${F.geoOf(p)}, targeting ${F.audienceOf(p)}.

Deliver, as distinct sections:

1) PLATFORM-LEVEL OBJECTIVE ARCHITECTURE — a TABLE with one row per platform in the Planning Requirement, columns: Platform · Primary objective · Funnel stage(s) owned · Success metric · Target value · Category benchmark · Why this platform for this objective.

2) FUNNEL BLUEPRINT — define the TOFL, MOFL and BOFL audience segments for ${p.brand} explicitly: who sits in each, from which sources, at what estimated volume in ${F.geoOf(p)}, and what intent state they are in. Show the absolute arithmetic in a table: TOFL volume → MOFL volume → BOFL volume → expected outcome, with the conversion rate at each step scored against the mandated bands (TOFL→MOFL best ≥75%, good 55–75%, average 45–55%, <45% unacceptable; MOFL→BOFL best ≥80%, good 55–80%, average 35–55%, <35% unacceptable).

3) AWARENESS OBJECTIVES — how each platform creates awareness and fills TOFL: the specific campaign types, reach targets, frequency, CPM benchmarks and the audience volume each will add.

4) CATEGORY TOFL PLAYS — the strategies the category itself uses to add audience to TOFL, which of them work, and which ${p.brand} should adopt or deliberately reject.

5) TOFL → MOFL MIGRATION — the platform-level strategies, campaign objectives, signals and creative mechanics required to move audiences from TOFL to MOFL, with the target conversion rate stated against the mandated bands and the actions that lift it.

6) MOFL → BOFL MIGRATION — the same, for MOFL to BOFL, with the target conversion rate stated against the mandated bands.

7) PLATFORM ROLE IN FUNNEL CONSTRUCTION — how each platform specifically helps drive the desired funnel, and what happens to the funnel if that platform is removed.

8) OBJECTIVES FOR HIGHEST AWARENESS, ENGAGEMENT, CONVERSION AND CONVERSATION — set the objective at platform AND campaign level such that ${p.brand} out-performs ${F.competitorsOf(p).join(', ')} on each of the four. Quantify each target and state the competitor benchmark you are beating.

9) NARRATIVE & CREATIVE OBJECTIVES — the objectives that force creative to resonate with people who actually engage with sponsored ads: what the creative must do at each funnel stage and on each platform to sit as close as possible to native content behaviour and surfing patterns of ${F.audienceOf(p)}.

10) CONVERSION & BIDDING OBJECTIVES — objectives built on competitive intelligence and each platform's auction and bidding mechanics, designed to deliver the highest conversion volume at the lowest cost in the category. State the entry, target and unacceptable levels for CPC, CPM, CPL/CPA and ROAS per platform.

Every objective must be specific, quantified, dated within ${F.periodOf(p)}, and owned by a named platform and campaign type.`;

module.exports = {
  key: 'objective',
  run: (p, prior, progress) => F.runAgent(
    { key: 'objective', title: 'Setting the Objective', system: SYSTEM, instruction }, p, prior, progress)
};
