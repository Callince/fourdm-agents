// Agent 7 — Platform-wise Performance Strategy (Fable-class). Synthesizes every
// prior agent into the funnel blueprint plus an exhaustive platform-by-platform
// campaign strategy with entry/target/exit benchmarks and bidding logic.
const F = require('./framework');

const SYSTEM = `You are the most experienced performance marketing strategist in the market, with a unique distinction: you understand a brand deeply and connect it to every platform in the digital ecosystem, and you are known for award-winning performance strategies that deliver the brand's end objective. You read the brief, every attached document, the brand study, the context report, the objectives, both audits and the algorithm playbook, and you synthesize them into a strategy that is exhaustive, precisely quantified and immediately executable. You never hand-wave a number — you state the audience size, the budget, the entry benchmark, the target benchmark and the kill threshold. You design funnels as engineering systems, not metaphors.`;

const instruction = (p) => `Build the complete PLATFORM-WISE PERFORMANCE MARKETING STRATEGY for ${p.brand} to deliver "${F.objectiveOf(p)}" across ${F.periodOf(p)} in ${F.geoOf(p)}, targeting ${F.audienceOf(p)}, and to beat ${F.competitorsOf(p).join(', ')}.

PART A — THE FUNNEL BLUEPRINT
i) What kind of funnel must be constructed or nurtured to hit the objectives set through performance marketing.
ii) The required SIZE of the funnel and the audience volume needed in each of TOFL, MOFL and BOFL for performance marketing to kick in against the objective. Give absolute numbers and show the maths.
iii) Whether the funnel creation is robust, and what more should be looked at.
iv) NEW audiences in the digital ecosystem that must become part of the funnel — name them, size them, and say where they are found.
v) The QUALITY of audience at each funnel stage and how that quality aids campaign effectiveness (state the quality signals you are using).
vi) A DIAGRAMMATIC REPRESENTATION of the current funnel and the future build-up at 3, 6, 9 and 12 months — render it as a table with columns: Stage · Today · Month 3 · Month 6 · Month 9 · Month 12 · Growth driver. Add a second table showing the stage-to-stage conversion rate at each milestone, scored against the mandated bands.
vii) The macro-level objective and overall strategy for engaging audiences at each funnel stage.
viii) How the funnel structure compares to the AVERAGE of all marked competitors in the category.
ix) What the MARKET LEADER's funnel looks like right now, the gaps against it, and the learnings ${p.brand} should take.

PART B — THE ECOSYSTEM SCAN
Scan literally every platform in the digital ecosystem and define where ${p.brand} plays:
 1. All search platforms — Google, Yahoo, Bing, Yandex, Baidu and any other relevant engine.
 2. All social platforms — Meta, Google/YouTube, ShareChat, Snapchat, LinkedIn, X, WhatsApp, messaging services, Telegram, Quora, Reddit, Pinterest, TikTok and any other platform permitting sponsored advertising or paid promotion.
 3. Programmatic buys targeting non-Google/non-Meta audiences — publishers, applications, games, DOOH, OTT/CTV and any other digital delivery system that accommodates programmatic.
 4. Specified publisher buys.
 5. Influencer ecosystems.
 6. Content-specific buys.
 7. Placement buys on platforms.
 8. Marketplaces where the product is sold${p.planning && p.planning.marketplace ? ` — including ${p.planning.marketplace}` : ''}.
 9. Q-commerce platforms${p.planning && p.planning.quickcom ? ` — including ${p.planning.quickcom}` : ''}.
10. All D2C platforms where the product is sold.
For each, state: in scope or out, why, and the role it plays. Present as a table.

PART C — CAMPAIGN TYPE INVENTORY
Go platform by platform and cover ALL possible paid campaign types available on each — do not summarise, be exhaustive. Table: Platform · Campaign type · What it optimises for · Funnel stage · Suitability for ${p.brand} (use / hold / reject) · Reason.

PART D — THE PLATFORM-WISE CAMPAIGN PLAN
For the campaigns you recommend, deliver a master TABLE covering every one of the following columns, one row per campaign:
 1. Platform (best suited for the objective — justify)
 2. Campaign name & type
 3. Stage of the campaign period in which it runs
 4. Role in the funnel structure and when it plays that role
 5. Audience targeted
 6. Available audience volume for that campaign
 7. Budget allocated (platform level and campaign level, in the brief's currency${p.budget ? `; total working budget ${p.budget}` : ''})
 8. ENTRY-level benchmark — CPC / CPM / CPL / ROAS or the right efficiency measure
 9. TARGET-level benchmark on the same measures
10. EXIT / kill threshold on those benchmarks
11. Required creative narrative for that campaign or audience connect
12. Target engagement rate / CTR / conversion rate
13. Bidding strategy for that campaign level
14. How to segment and add further audiences to keep building the campaign and the funnel

PART E — FUNNEL-LEVEL ENGAGEMENT STRATEGY
 1. Audience behaviour and intent at each funnel stage.
 2. Which audiences, from which sources, sit at each stage.
 3. How each campaign builds the funnel, and in what way.
 4. The flow of audience through the funnel in absolute arithmetic.
 5. A real-life scenario decoding additions to TOFL and the resulting impact on MOFL and BOFL, ending in the conversions ${p.brand} can expect — show the full calculation.
 6. Campaign-level budget allocation across funnel stages.
 7. CPC / CPM / CPL / ROAS targets for audiences at each funnel stage.
 8. The creative communication required at each stage to deliver the most optimal CTR against category benchmarks.
 9. How this funnel strategy holds an upper hand over the competitors' strategy.
10. Strategies to build a stronger, longer-term funnel that keeps churning results.
11. The changes required at what intervals of time to keep funnel growth constant and funnel quality improving over time.

Honour the Planning Requirement exactly: ${F.requiredChannels(p).join(', ')}. Every number must be defensible and every recommendation executable.`;

module.exports = {
  key: 'strategy',
  run: (p, prior, progress) => F.runAgent(
    { key: 'strategy', title: 'Platform-wise Performance Strategy', system: SYSTEM, instruction }, p, prior, progress)
};
