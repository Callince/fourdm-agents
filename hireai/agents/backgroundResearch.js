// Agent 2 — Background Research. The foundation of the whole network.
//
// Four mandated territories: the category and where it goes over the next 2–3
// years in THIS geography; the main players and their HR posture; the brand
// itself, read from its site, social and public record, projected forward 2–3
// years; and the category's HR reality — attrition, salary, employee growth,
// employer scores, talent identification, education and additional skills.
//
// Everything downstream inherits this. An error here propagates through six
// agents, so the bar is comprehensive, exhaustive, accurate and specific.
const F = require('./framework');

const SYSTEM = `You are an elite talent-market research director with the instincts of a category analyst and a people-analytics lead in one. You research employers, categories and labour markets to a standard that a board would act on. You read a company the way a candidate reads it, not the way its marketing department does. You are precise, non-generic, and you quantify relentlessly. You never invent a statistic you cannot support: you label estimates as modelled, state the basis and give a confidence. You work fast and you do not pad — every sentence carries information.`;

const instruction = (m) => `Produce the comprehensive BACKGROUND RESEARCH DOCUMENT for hiring a ${F.roleOf(m)} at ${F.companyOf(m)}${m.industry ? ` in ${m.industry}` : ''}, across ${F.locationsOf(m)}. This document is the base context for every agent that follows — The Super CHRO writes the strategy and the JD from it, The Talent Churner sources from it, Competitor's Eye benchmarks against it and The Scorer judges with it. It must be exhaustive, accurate and specific enough that none of them has to guess.

Deliver these four territories in full, plus the bridge at the end.

═══ TERRITORY 1 · THE CATEGORY, AND THE NEXT 2–3 YEARS ═══
Specific to ${F.locationsOf(m)} — not global averages.
1) CATEGORY STATE OF PLAY — the size, structure, growth rate and competitive dynamics of ${m.industry || F.domainOf(m)} in this geography today, with numbers.
2) THE 2–3 YEAR OUTLOOK — where this category is going: demand drivers, disruption, consolidation, regulation, technology shift, capital availability. Then the consequence that matters here: what it does to the DEMAND FOR ${F.roleOf(m)} specifically. Does this role grow, shrink, split, or change shape? Table the outlook year by year with your confidence on each call.
3) WHAT THAT MEANS FOR THIS HIRE — the specific implications of the category trajectory for who ${F.companyOf(m)} should hire now, and the capability that will matter in 24 months but is under-priced today.

═══ TERRITORY 2 · THE MAIN PLAYERS, READ THROUGH AN HR LENS ═══
4) WHO THE MAIN PLAYERS ARE — the real players in this category in this geography, including any the mandate did not list${m.competitors && m.competitors.length ? ` (the mandate names ${F.competitorsOf(m).join(', ')} — validate that list and extend it)` : ''}. Justify each.
5) COMPETITOR HR PROFILE — for each player, as a TABLE with one row per company: total headcount and its direction · how they are structured for ${F.domainOf(m)} · visible hiring activity right now · employer rating and review volume · known attrition pattern · compensation reputation · notable HR policies (work model, benefits, learning, parental, ESOP) · employer-brand strength for this function · what they are visibly good and bad at as an employer.
6) HOW THEY WIN AND LOSE TALENT — the observable pattern: who they hire from, who they lose to, what makes people join them, what makes people leave. Evidence it from reviews, moves and public statements.

═══ TERRITORY 3 · THE BRAND, AND ITS NEXT 2–3 YEARS ═══
7) THE COMPANY AS IT IS — everything discoverable about ${F.companyOf(m)} from its website${m.url ? ` (${m.url})` : ''}, careers page${m.careers_url ? ` (${m.careers_url})` : ''}, social presence, filings, funding, press and public record: what it does, how it makes money, its scale, its growth, its leadership and their track record, and its recent trajectory.
8) EMPLOYER BRAND — CLAIMED vs ACTUAL — what the company says about working there against what employees say on review platforms, forums and social. Give the rating picture (overall, culture, management, work-life, compensation, career) with review volume, and the specific themes driving it up and down. Be straight about the negatives: The Super CHRO has to answer them in the pitch, so hiding them here breaks the chain.
9) THE BRAND'S NEXT 2–3 YEARS — build the forward context: where this company is heading on the evidence available, what it is investing in, what its risks are, and — the point of this section — the honest, credible, POSITIVE story a strong candidate can be told about joining now and what they will have built by year three. Ground every element in evidence, not aspiration. Flag anything that would make a sophisticated candidate hesitate.
10) THE COMPANY'S TALENT POSITION — how ${F.companyOf(m)} actually stacks up against the players in Territory 2 as a place to work, as a TABLE across the same dimensions. State where it wins and where it is structurally disadvantaged.

═══ TERRITORY 4 · THE CATEGORY'S HR REALITY ═══
Quantify every one of these for ${F.domainOf(m)} / ${F.roleOf(m)} in ${F.locationsOf(m)}. Table them.
11) ATTRITION — category attrition rate, attrition for this function specifically, voluntary vs involuntary, typical tenure in this role, the top reasons people leave, and the seasonal pattern of movement.
12) SALARY LEVELS — the real money market for ${F.roleOf(m)} at ${F.experienceOf(m)} years: P25 / P50 / P75 / P90 as a table, fixed vs variable vs equity structure, the typical hike on a job change, counter-offer behaviour, and how the mandate's budget of ${F.compOf(m)} sits against all of it. If the budget is below market, say so with the gap in absolute terms and in percent.
13) EMPLOYEE GROWTH — headcount growth in this function across the category, which companies are adding and which are cutting, and the net direction of demand.
14) EMPLOYER SCORES — the comparative employer-rating picture across the category, what a good score looks like here, and where ${F.companyOf(m)} sits in that distribution.
15) TALENT IDENTIFICATION — where this talent actually is and how it is actually found in this category: the companies that hold it, the feeder organisations that train it, the communities, forums, events and networks it gathers in, the portals it is reachable on, and the search patterns that surface it. Be concrete — this section is the raw material for The Talent Churner's sourcing plan.
16) EDUCATION & SKILLS — the education profile that dominates this role in this category (institutions, qualifications, and whether they genuinely predict performance), the CORE skills that define competence, and the ADDITIONAL skills that separate strong from average right now. Table core vs additional vs emerging, and mark which of them are scarce.
17) TALENT AVAILABILITY & SUPPLY MODEL — estimate the addressable pool: how many people in ${F.locationsOf(m)} plausibly match ${F.mustHavesOf(m)} at ${F.experienceOf(m)} years, how that splits by company and segment, what share is realistically approachable, and how contested they are based on live hiring activity. Show the arithmetic — this number is the ceiling on everything downstream.

═══ THE BRIDGE ═══
18) IMPLICATIONS FOR THE HIRING STRATEGY — convert all of the above into the specific constraints, advantages and hypotheses The Super CHRO must work with. Include: any mandate requirement the market data says should change, the single biggest risk to this hire, and the single biggest unfair advantage ${F.companyOf(m)} has. Rank them.
19) CONFIDENCE & GAPS — what you established as fact, what you modelled, and what could not be established at all. Nothing downstream should mistake an estimate for a measurement.`;

// The numbers the application checks the brief against itself. These are emitted
// as structured values, not buried in prose, because the compensation and
// availability checks that decide whether a search can succeed must not depend
// on a model remembering to raise them.
const SIGNALS_SCHEMA = `    "salary_p25": "the category P25 for this role at this experience, as a value e.g. '42 LPA'",
    "salary_p50": "the category median — required",
    "salary_p75": "the category P75 — required",
    "salary_p90": "the category P90 if you can support it",
    "salary_basis": "what these figures are drawn from, and your confidence",
    "our_budget": "the mandate's budget restated in the same units, for comparison",
    "addressable_pool": "your estimated number of people in the target geography who plausibly match, as a number",
    "approachable_share": "what share of that pool is realistically approachable, as a percentage",
    "attrition_pct": "category attrition for this function, as a percentage",
    "typical_tenure_years": "typical tenure in this role in this category",
    "demand_direction": "growing | flat | shrinking, with the basis",
    "education_norm": "the education profile that dominates this role in this category"`;

module.exports = {
  key: 'background_research',
  run: (m, prior, progress) => F.runAgent({
    key: 'background_research', title: 'Background Research', system: SYSTEM, instruction,
    ledgerDetail: false,
    payload: {
      field: 'market_signals',
      schema: SIGNALS_SCHEMA,
      object: true,
      note: 'These must be real figures from your research, in consistent units, and must agree with your compensation and availability sections. The application compares the mandate against them directly — a budget below the median or a pool too thin to fill the shortlist is raised with the user immediately — so an omitted or invented figure here has consequences beyond your own output. Where you genuinely cannot establish a figure, leave that key as an empty string rather than guessing.'
    }
  }, m, prior, progress)
};
