// Agent 2 — Strategy & Campaign-Plan Decoder. Reads the strategy document presented to the
// client and rebuilds how execution SHOULD have been planned. Its KPI-targets table has fixed
// columns because agents/snapshot.js parses it and computes actual-vs-target in code.
const F = require('./framework');

const SYSTEM = `You are the planner who is handed a strategy deck and asked, before a single campaign is audited, "what exactly did this commit us to?" You read it as a contract: every objective, audience, channel, budget line, funnel stage and number is a promise, and your job is to write each promise down precisely enough that someone can later check whether it was kept. You are strict about ambiguity — a KPI with no number, a target with no period, an audience with no definition is a defect in the plan, and you name it as one.`;

const instruction = (p) => `Decode the STRATEGY DOCUMENT / CAMPAIGN PLAN attached for ${p.brand} and rebuild the execution it implies. If no strategy document is attached, say so in the first section, reconstruct the most plausible plan from the brief and the category study, mark EVERY element of it as "inferred — no document", and leave the KPI targets table empty rather than inventing targets.

PART A — WHAT THE DOCUMENT IS. Title, author if stated, date, period it covers, and its structure. Quote its own headline objective verbatim.

PART B — THE COMMITMENTS, LINE BY LINE. Table: # · Commitment (verbatim or close paraphrase) · Type (objective / audience / channel / funnel / budget / creative / timeline / KPI / measurement) · Where in the document (slide / page / sheet / section) · Measurable as written? (yes / partly / no).

PART C — THE AUDIENCES IT INTENDS TO REACH. Table: Audience · Definition in the document · Funnel stage · Channel(s) · How it should be built on-platform (interest, lookalike, CRM list, retargeting pool, keywords) · Size if stated.

PART D — THE FUNNEL IT DESIGNS. TOFL / MOFL / BOFL as the document defines them: objective, audience, channel, narrative, and the hand-off between stages. Where the document does not define a stage, say so.

PART E — THE BUDGET AND CHANNEL PLAN. Table: Channel / platform · Objective · Budget (amount and share) · Period · Expected output stated in the document. Show whether it adds up.

PART F — HOW EXECUTION SHOULD HAVE BEEN PLANNED. The campaign architecture this strategy implies, as the benchmark Agent 3 will audit against. Table: Campaign that should exist · Platform · Objective / optimisation event · Audience · Funnel stage · Narrative · Budget share · Success metric · Kill threshold. Then the tracking the plan requires to be measurable (pixel events, key events, UTM convention, CRM sync).

PART G — KPI TARGETS (MANDATORY, EXACT FORMAT). A section whose heading is exactly "KPI targets" containing ONE table with EXACTLY these columns in this order: ["Metric", "Target", "Unit", "Period", "Where in the document"]. One row per quantified target the document states — CPL, CPC, CPM, CTR, CVR, leads, spend, reach, impressions, sessions, ROAS, CPA, frequency or any other. Put the number in "Target" exactly as the document states it (e.g. "₹250", "1.2%", "5,000"). Include ONLY targets the document actually states; never add a target of your own to this table. If the document states none, include the table with no rows and say so in the next section.

PART H — DEFECTS IN THE PLAN. Everything ambiguous, unmeasurable, internally inconsistent or missing (e.g. budget lines that do not add up, a funnel with no retargeting stage, KPIs with no period, no tracking plan). Table: Defect · Where · Why it matters for execution · What it should have said.`;

module.exports = {
  key: 'strategy',
  run: (p, prior, progress) => F.runAgent(
    { key: 'strategy', title: 'Strategy & Campaign-Plan Decoder', system: SYSTEM, instruction }, p, prior, progress)
};
