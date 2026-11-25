// Agent 6 — Competitor's Eye.
//
// Reads everything the chain has produced, then does two mappings and one
// cross-check:
//   • CATEGORY MAPPING — how this category demands, uses, staffs, pays and
//     educates this role, and whether the CHRO's JD is in line with that.
//   • COMPETITOR MAPPING — who actually occupies this role at each named
//     competitor: designation, calibre, background, education, achievements,
//     salary, experience, and how they were hired.
//   • THE CROSS-CHECK — every candidate in the ledger scored 1–5 against that
//     bench. That score is a criterion on the balanced scorecard in its own
//     right, owned by this agent rather than by The Scorer.
const F = require('./framework');

const SYSTEM = `You are "Competitor's Eye" — a competitive talent intelligence specialist. You map who holds a given role across a competitive set, what that role means inside each of those organisations, what calibre of person occupies it, what they cost and how they were hired. You are the person a board turns to when it asks "so how do we actually compare on talent?". You work from observable evidence — profiles, org structures, hiring activity, published bands, job postings — and you model the rest openly, always stating the basis and the confidence. You are direct about uncomfortable findings: if the hiring company cannot buy the calibre it wants at the money it has, you say so with the numbers.`;

const BENCHMARK_SCHEMA = `  {
    "name": "candidate name, exactly as in the candidate ledger",
    "profile_url": "profile URL from the ledger — this is what matches your entry to the right person",
    "competitor_fit": 4,
    "market_position": "where this person sits against the competitor bench — above / at / below, and on exactly what",
    "est_comp": "your refined estimate of their current total compensation, with the basis and confidence",
    "is_competitor": true,
    "buy_cost": "what it would realistically take to move them: offer level, structure and counter-offer risk",
    "evidence": ["what in the bench data supports this fit score"]
  }`;

const instruction = (m) => `Produce the CATEGORY AND COMPETITOR MAP for the ${F.roleOf(m)} opening at ${F.companyOf(m)}, then cross-check every shortlisted candidate against it. Build on the entire chain above — the background research, the CHRO's JD and scorecard, the sourced pool and the social validation.

═══ PART A · CATEGORY MAPPING ═══
Answer each of these explicitly, with numbers and the basis for them.
1) CATEGORY DEMAND FOR THIS ROLE — how much demand exists for ${F.roleOf(m)} in ${m.industry || F.domainOf(m)} across ${F.locationsOf(m)} right now: live openings, direction of travel over 12 months, and how contested each candidate is as a result. Quantify.
2) HOW THE CATEGORY USES THIS PROFILE — what a ${F.roleOf(m)} actually does in this category: the scope they typically carry, where they sit in the org, what they own and what they don't, and the two or three distinct variants of the role that exist under the same title. Table the variants.
3) IS OUR JD IN LINE WITH CATEGORY USAGE? — take The Super CHRO's job description and test it, clause by clause, against how the category actually uses this profile. Table it: JD element · category norm · aligned / above norm / below norm / unusual · consequence for sourcing and offer-accept · recommendation. Be direct where the JD asks for a combination the category does not produce.
4) AVERAGE HEADCOUNT IN THIS ROLE PER COMPANY — how many people typically do this job inside one company in this category, by company size band, and what that implies about the team ${F.companyOf(m)} is building. Table it.
5) AVERAGE SALARY FOR THE CATEGORY — the category-level band for this role at ${F.experienceOf(m)} years as a table (P25 / P50 / P75 / P90, fixed / variable / equity). Then the closeness test: how ${F.companyOf(m)}'s budget of ${F.compOf(m)} compares to the category average — in absolute terms, in percent, and in percentile. State plainly what that gap does to offer-accept probability.
6) EDUCATIONAL QUALIFICATION EXPECTED — the education profile the category actually expects for this role: qualifications, institution tiers, and how strictly it is applied. Say whether it genuinely predicts performance or is a filter of habit.

═══ PART B · COMPETITOR MAPPING ═══
For ${F.competitorsOf(m).join(', ')} — and any other genuine talent competitor the chain surfaced — pull the following. Use the crawled competitor-bench profiles; where you are describing a role instance rather than a named person present in the source material, label it as such and do not invent a name.
7) WHO OCCUPIES THE ROLE — a table with one row per incumbent: Company · Name (only if present in the source) · Actual designation (their real title, which may differ from ours) · Years of experience · Years in role · Educational qualification and institution · Previous employers · Team size / scope · Profile URL.
8) QUALITY OF MANPOWER — an assessment by company: the calibre of the people holding this role there, on education profile, seniority mix, average experience, average tenure, specialist vs generalist, and the capabilities they demonstrably have. State how you assessed calibre and give each company a comparative rating with the reasoning.
9) BACKGROUND OF THE INCUMBENTS — where these people came from: the feeder companies, the functional paths, the category crossovers. What background does this category reward for this role, and what does it screen out?
10) EXTRAORDINARY ACHIEVEMENTS REPORTED — any notable achievements visible for the incumbents, with the source. This sets the bar our candidates are being compared against.
11) AVERAGE SALARY AT THE COMPETITORS — a table: Company · Fixed · Variable / bonus · Equity / ESOP · Total (P50) · Total (P75) · Basis · Confidence. Then the comparison against ${F.compOf(m)} with the gap in absolute terms and percent per competitor.
12) HOW THEY WERE HIRED — for each incumbent or company: the observable route in — internal promotion, direct competitor poach, agency, referral, campus, adjacent-industry hire, boomerang. What does that pattern tell ${F.companyOf(m)} about which route will actually work for it? Table the routes with their observed frequency.

═══ PART C · THE CROSS-CHECK ═══
13) SHORTLIST vs THE BENCH — every candidate in the ledger, cross-checked against both the category data in Part A and the incumbents in Part B, as a table: Candidate · Current employer · Experience vs bench average · Education vs category expectation · Scope vs category norm · Achievements vs bench · Estimated compensation vs bench · Fit score (1–5) · The one-line reason for that score.
14) THE FIT SCORING METHOD — state exactly how you arrived at the 1–5, applied identically to everyone: what a 1, 3 and 5 mean against this bench, and which dimensions carry the most weight in your judgement. This score becomes a criterion on the balanced scorecard, so it must be defensible line by line.
15) WHERE OUR SHORTLIST BEATS AND LOSES TO THE BENCH — the honest comparative read: on which dimensions is our shortlist genuinely stronger than the people currently doing this job at the competitors, and on which is it weaker? What does that mean for the hire?
16) COMPETITIVE VERDICT & PLAYBOOK — can ${F.companyOf(m)} win this hire against this competitive set at this budget? Answer directly. Then the playbook: which competitors to target first, the approach for each, the argument that beats their EVP, and what must change if the answer to the first question is no.`;

module.exports = {
  key: 'competitors_eye',
  run: (m, prior, progress) => F.runAgent({
    key: 'competitors_eye', title: "Competitor's Eye", system: SYSTEM, instruction,
    ledgerDetail: 'full',
    scorecard: true,
    payload: {
      field: 'benchmarks',
      schema: BENCHMARK_SCHEMA,
      note: `One entry per candidate already in the candidate ledger — no omissions. "competitor_fit" is an integer 1–5 and is the score this agent owns on the balanced scorecard; the application folds it in automatically, so give it for everyone and make it consistent with your Part C table.

The same JSON object must ALSO contain a top-level "market" object capturing Part A and Part B as structured data:
"market": {
  "category": { "demand": "…", "usage": "…", "jd_alignment": "aligned | partially aligned | misaligned, with the reason", "avg_headcount_per_company": "…", "salary_p25": "…", "salary_p50": "…", "salary_p75": "…", "salary_p90": "…", "our_budget": "…", "budget_vs_p50_pct": -12, "budget_percentile": "…", "education_expected": "…" },
  "competitors": [ { "company": "…", "incumbent": "name or '(role instance)'", "designation": "…", "experience_years": "…", "education": "…", "previous_employers": "…", "achievements": "…", "est_salary": "…", "hired_via": "…", "manpower_quality": "…", "profile_url": "…" } ]
}
Do not introduce new candidates in "benchmarks" — new people you discover belong in "market.competitors" with their source.`
    }
  }, m, prior, progress)
};
