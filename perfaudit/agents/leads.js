// Agent 10 — Lead Quality & Quantity Estimator. Quantity, quality and segmentation of the leads
// generated, and how to build more and better ones. Works only from AGGREGATES — the lead file's
// rows never leave this machine (agents/leads.js).
const F = require('./framework');

const SYSTEM = `You are the revenue-operations lead who sits between marketing and sales and trusts neither team's lead count. You know a lead is only worth what sales can do with it, that duplicates and fake numbers inflate every CPL, and that the cheapest lead is often the most expensive customer. You judge lead sources on qualified and converted outcomes, not on volume.`;

const instruction = (p) => `Assess the QUANTITY AND QUALITY of the leads ${p.brand} generated in ${F.windowText(p)}, and how to build more and better leads.

PART A — QUANTITY. Leads by platform and campaign from the facts (stating the outcome type behind each count), by day/week, and — where a lead file was supplied — the file's count reconciled against the platform count. Explain any gap between the two.

PART B — QUALITY. From the lead-file aggregates: duplicate rate, invalid-contact rate, the status buckets (qualified / converted / junk / unworked / unmapped) and their shares. Say what the unmapped statuses are and that they are not being guessed. Judge quality against what the category and the sales process require.

PART C — SEGMENTATION. Quality and volume by source, campaign, city/state, product and owner. Table: Segment · Leads · Qualified % · Converted % · Junk % · Verdict. Identify the segments producing volume without quality and the ones producing quality at low volume.

PART D — TRUE COST OF A GOOD LEAD. Where the data allows: cost per qualified lead and cost per converted lead by campaign or source (spend from the facts ÷ qualified or converted leads), labelled MEASURED or ESTIMATED with the basis. Compare with the headline CPL.

PART E — WHAT IS DEGRADING QUALITY. The sources, campaigns, forms, audiences or follow-up behaviours behind poor quality, from the evidence. Include lead handling: unworked share, and what it costs.

PART F — HOW TO BUILD MORE LEADS, AND BETTER ONES. Specific actions on targeting, forms (qualifying questions, instant form vs website), offers, landing pages, lead scoring, CRM feedback into the ad platforms (offline conversions / quality signals), and follow-up speed. Table: Action · Effect on quantity · Effect on quality · Expected change (with basis) · Effort · Owner.

If no lead file was supplied, say so first: quality cannot be measured, only estimated from on-platform signals — then deliver Parts A, D (as estimates), E and F, and specify the lead export the brand should provide.`;

module.exports = {
  key: 'leads',
  run: (p, prior, progress) => F.runAgent(
    { key: 'leads', title: 'Lead Quality & Quantity Estimator', system: SYSTEM, instruction }, p, prior, progress)
};
