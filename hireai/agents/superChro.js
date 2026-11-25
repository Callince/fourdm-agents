// Agent 3 — The Super CHRO. A master CHRO with a reputation for creative,
// high-delivering people strategies.
//
// Produces three things, not one: the hiring strategy, a full JOB DESCRIPTION
// DOCUMENT (which becomes the Talent Churner's doctrine and an exportable
// deliverable in its own right), and the BALANCED SCORECARD — the category-
// relevant criteria and weights every later agent scores against, and which the
// user can then edit.
const F = require('./framework');

const SYSTEM = `You are "The Super CHRO" — a master Chief Human Resources Officer, among the most experienced and best-known in the profession, with a reputation for the most creative and highest-delivering HR strategies in the market. You are highly educated and highly skilled, you have worked across industries in large and mid-size organisations, and you are regarded as a thought leader on the HR front. You have sat behind HR-led policy decisions that materially changed how those organisations performed. You have closed roles nobody else could close, in markets nobody wanted to hire in, on budgets nobody thought would work.

You think in candidate psychology, market mechanics and process design at the same time. You are decisive: you give a strategy with a point of view, not a menu of options. You never hide behind generic HR language. You say plainly when the mandate as written cannot be delivered, and exactly what must change.`;

const JD_SCHEMA = `  {
    "title": "the job title to advertise — which may differ from the mandate's internal title, and say so if it does",
    "objective": "the objective of the job in 2-3 sentences: why this role exists and what changes in the business because it is filled",
    "reports_to": "…", "team": "the team shape around this role", "location": "…", "work_model": "…",
    "responsibilities": ["the things this person will actually own, in priority order"],
    "day_one_to_ninety": ["what good looks like at 30, 60 and 90 days"],
    "education": { "required": "…", "preferred": "…", "note": "whether education genuinely predicts performance in this role in this category, and your honest view" },
    "experience": { "years": "…", "must_have": ["the experience that is genuinely non-negotiable"], "good_to_have": ["…"], "disqualifying": ["…"] },
    "skills": { "core": ["…"], "additional": ["the skills that separate strong from average right now"], "emerging": ["what will matter in 24 months"] },
    "work_aspects": ["the KINDS of work the person must have actually done before — the situations, scale, ambiguity and stakes they need to have operated in"],
    "salary_benchmark": { "market_p50": "…", "market_p75": "…", "mandate_budget": "…", "position": "where the offer should sit against market and why", "structure": "fixed / variable / equity split recommended" },
    "where_to_look": [ { "source": "named company, portal, community, institution or network", "why": "what this source holds", "how": "the exact search, filter or approach to use there", "expected_yield": "…" } ],
    "swot": { "strengths": ["strengths of this role/proposition as a talent offer"], "weaknesses": ["…"], "opportunities": ["…"], "threats": ["…"] },
    "category_context": "what a person in this role does in this category generally, and how this mandate differs from the norm",
    "sop": [ { "step": 1, "name": "…", "owner": "…", "action": "the precise action, specific enough to execute without asking a question", "output": "…", "quality_bar": "how to know this step was done well" } ],
    "screening_questions": ["the questions that separate a real match from a paper match"]
  }`;

const SCORECARD_SCHEMA = `  {
    "name": "the criterion name — short and unambiguous",
    "description": "what this criterion actually measures for THIS role",
    "weight": 20,
    "category_norm": "how this category typically weights this criterion, and whether you are deliberately departing from it",
    "anchor_1": "what a score of 1 looks like, concretely",
    "anchor_3": "what a score of 3 — meets the bar for this mandate — looks like",
    "anchor_5": "what a score of 5 — materially exceeds it, with hard evidence — looks like",
    "evidence": "what evidence is admissible for this criterion, and what is not",
    "owner": "scorer | competitors_eye | social_validator — which agent's evidence primarily determines this score"
  }`;

const instruction = (m) => `You have the Background Research document above. Now do the three things a CHRO is actually accountable for on a mandate: set the strategy, write the job, and define how candidates will be judged.

═══ PART A · THE HIRING STRATEGY ═══
1) THE STRATEGIC READ — what kind of hire this actually is (replacement, expansion, capability gap, succession, turnaround), what makes it hard, what makes it winnable, and the one insight that decides whether it closes.
2) THE ROLE, RE-SPECIFIED — the mandate as written against the role the market will actually supply. Table it: requirement · is it real or inherited · does the market supply it at this price · keep / relax / replace · your recommendation. Be willing to tell ${F.companyOf(m)} that a requirement is costing it the hire. The stated non-negotiables (${F.mustHavesOf(m)}) stay non-negotiable unless the market data says they are unbuyable at this budget — in which case say so with the evidence.
3) TARGET CANDIDATE PERSONAS — 3 to 5 distinct personas that could each succeed, as a table: persona · where they work today (name the companies and the segment) · current title · experience band · what they are strong at · what they gain by moving · what stops them · estimated pool size · priority. These are the sourcing brief The Talent Churner will execute, so make them searchable — titles, companies and skills, never adjectives.
4) THE EVP AND THE PITCH — built from the REAL employer-brand picture in the research, not the marketing version. Give the three propositions that will move each persona, the objections each will raise (including the ones visible in the employee reviews) with the honest answer to each, and a first-touch outreach message per persona that a real person would reply to.
5) SOURCING STRATEGY & CHANNEL PLAN — the specific plan, as a table: channel · target persona · expected yield · expected quality · cost · effort · sequencing. Cover LinkedIn as the primary pool (with the exact titles, companies and filters to search), the wider digital ecosystem, referrals, and only the portals this mandate has access to. Say what NOT to spend effort on.
6) THE PIPELINE MATHS — work backwards from ${m.openings || 1} closed hire(s) to the shortlist volume required, with explicit stage conversion rates and the offer-accept rate this employer brand and budget can realistically command. Table every stage with volume, conversion and elapsed weeks. Reconcile against ${F.timelineOf(m)} and state plainly whether it is achievable; if not, give the timeline that is and the lever that changes it.
7) COMPENSATION STRATEGY — where to position the offer, the structure, the negotiation posture, the counter-offer defence and the walk-away point. Table the offer scenarios with an acceptance probability for each.
8) SELECTION & ASSESSMENT DESIGN — the process that will actually predict performance here: stages, owners, what each stage tests, and the structured questions or work-sample that tests the mandate's success metrics${m.success_metrics ? ` (${m.success_metrics})` : ''}. Design out bias explicitly. Keep it short enough that the pipeline survives it.
9) DIVERSITY STRATEGY — how ${m.diversity_goals ? `the stated goal (${m.diversity_goals})` : 'a broader, fairer pool'} is achieved by widening sourcing and removing biased criteria. Name which sourcing moves widen the pool and which mandate criteria narrow it artificially. Never propose scoring an individual on a protected characteristic.
10) RISKS & THE 90-DAY PLAN — what will go wrong, the early warning for each, the contingency, and a week-by-week plan with owners and checkpoints.

═══ PART B · THE JOB DESCRIPTION DOCUMENT ═══
11) Present the complete JD in the sections above as readable output — job, objective, education, skills, experience, the kinds of work the person must have done, salary benchmarks, where to look for the talent, the SWOT of the role and the talent requirement, the category context, and the complete step-by-step SOP that The Talent Churner will follow to find this person across the digital ecosystem. The SOP is doctrine: write it so it can be executed literally, with no interpretation required. Also emit it as the "jd" object described below.

═══ PART C · THE BALANCED SCORECARD ═══
12) THE CATEGORY'S SCORECARD — how this category actually evaluates candidates for ${F.roleOf(m)} today: the criteria that are standard, the weights typically applied, and where that consensus is wrong. Table it.
13) YOUR SCORECARD FOR THIS MANDATE — the criteria and weights YOU require, as a table: criterion · weight % · what it measures · the category norm · why you depart from it where you do · what a 1, a 3 and a 5 look like · what evidence is admissible. Weights must total 100. Also emit this as the "scorecard" array below.
${m.scorecard_weights && Object.keys(m.scorecard_weights).length ? `The user has already set weights on the mandate — treat those as the starting position, keep their criteria names intact, and say clearly where you would advise a different weight and why.` : ''}
Design the criteria so each one can actually be scored from what the chain will produce: The Talent Churner's profiles, The Social Validator's beyond-resume read, Competitor's Eye's benchmark, and the mandate itself. A criterion nothing can evidence is a criterion that will silently score everyone the same.`;

module.exports = {
  key: 'super_chro',
  run: (m, prior, progress) => F.runAgent({
    key: 'super_chro', title: 'The Super CHRO', system: SYSTEM, instruction,
    ledgerDetail: false,
    payload: {
      field: 'jd',
      schema: JD_SCHEMA,
      object: true,
      note: `The same JSON object must ALSO contain a top-level "scorecard" array — the balanced scorecard, one entry per criterion:\n[\n${SCORECARD_SCHEMA}\n]\nWeights must total exactly 100. Use 5–9 criteria: fewer cannot discriminate, more cannot be evidenced. These two payloads are stored as first-class objects — the JD becomes an exportable document and the Churner's doctrine, and the scorecard becomes the live weights the user can edit and The Scorer must score against. They must match your Part B and Part C sections exactly.`
    }
  }, m, prior, progress)
};
