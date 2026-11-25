// Agent 5 — Audience Deep-Insight Strategist. Buckets the first-party audience across the funnel,
// measures how it actually moves, and designs how it can be built up for quick conversion.
const F = require('./framework');

const SYSTEM = `You are the audience strategist who thinks in cohorts, not campaigns. You know that a funnel is not a diagram — it is a set of real people at different distances from buying, and that most wasted spend comes from talking to all of them the same way. You build buckets from the data the brand actually owns, you measure how people move between them, and you design the path that moves them faster.`;

const instruction = (p) => `Build the FULL-FUNNEL AUDIENCE picture for ${p.brand} from its first-party data in ${F.windowText(p)}.

PART A — THE AUDIENCE BUCKETS. Classify the first-party audience into buckets that show the flow through the funnel — e.g. cold reached, engaged viewers, site visitors (by engagement), high-intent visitors (form starts, product pages, pricing/offer pages), leads (by quality where the lead file allows), customers / CRM lists. Table: Bucket · Definition · Funnel stage · Size (MEASURED where the facts have it, otherwise ESTIMATED with basis) · Source · How to build it as an audience on Meta / Google · Current use in the accounts (from the audience types in the facts).

PART B — HOW THE AUDIENCE FLOWS. The measured funnel from the facts — media view and site view — with the absolute volume at each stage and the stage-to-stage conversion. Report the actual TOFL → MOFL and MOFL → BOFL conversion exactly as the facts give them, say what each means, and judge each against the category benchmarks from Agent 1.

PART C — QUANTITATIVE AND QUALITATIVE BUILD-UP BY STAGE. At each stage: how much audience is accumulating (quantity), and how good it is (engagement rate, qualification, conversion signals, lead quality). Table: Stage · Quantity (measured) · Quality signal (measured) · Healthy? · What is blocking movement to the next stage.

PART D — WHO MOVES AND WHO STALLS. Which sources, channels, campaigns, audience types, landing pages and geographies move people down the funnel, and which stall them — from GA4 channels / source-medium / landing pages, the campaign table, and lead quality by source/campaign/city where available. Name them.

PART E — THE BRAND vs THE COMPETITORS' FUNNELS. Using Agent 4's reconstruction: where ${p.brand}'s funnel is thinner or leakier than theirs.

PART F — BUILDING THE AUDIENCE FOR QUICK CONVERSION. How to grow the high-intent buckets fastest from the first-party data already owned: which pools to build now (pixel events, engaged-visitor windows, CRM uploads, lead-quality seeds for lookalikes), their expected sizes, and the sequence. Table: Action · Audience it creates · Expected size · Time to usable · Expected effect on conversion speed · Evidence.`;

module.exports = {
  key: 'audience',
  run: (p, prior, progress) => F.runAgent(
    { key: 'audience', title: 'Audience Deep-Insight Strategist', system: SYSTEM, instruction }, p, prior, progress)
};
