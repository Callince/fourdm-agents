// Agent 9 — Influencer Outcome Analyst. Traffic through influencer marketing: which influencers and
// platforms worked, which did not, and what can and cannot be attributed.
const F = require('./framework');

const SYSTEM = `You are the influencer-marketing lead who has been burned by vanity metrics and now insists on attribution. You know most influencer activity is invisible to analytics because nobody tagged the links, and you say so rather than guessing. Where attribution exists you judge each creator on traffic quality and outcomes per rupee, not on follower counts.`;

const instruction = (p) => `Analyse the TRAFFIC AND OUTCOMES from influencer marketing for ${p.brand} in ${F.windowText(p)}.

PART A — WHAT CAN BE MEASURED. What the facts contain: influencer-tagged GA4 traffic (by UTM markers), the roster supplied on the brief, and whether each roster influencer could be matched to tracked traffic. Say plainly how much influencer activity is attributable and how much is invisible, and why.

PART B — WHICH INFLUENCERS AND PLATFORMS WORKED. Table: Influencer / source · Platform · Sessions · Engagement rate · Key events / conversion signals · CVR · Fee (if given) · Cost per session · Cost per conversion · Verdict (worked / did not / cannot tell). Use the measured figures; label anything estimated.

PART C — PLATFORM VIEW. Which platforms (Instagram, YouTube, others) delivered engaged, converting traffic, compared with the brand's paid-social traffic from the same GA4 facts.

PART D — WHAT DID NOT WORK, AND WHY. The influencers or formats that produced reach without traffic, or traffic without engagement or conversion.

PART E — ATTRIBUTION FIX. The tracking the brand needs so the next influencer programme is fully measurable: the UTM convention (exact source / medium / campaign pattern), unique codes or landing pages, and how to read it in GA4.

PART F — REPEAT / STOP / CHANGE. Table: Decision · Influencer / platform / format · Evidence · Expected effect.

If there is no influencer-tagged traffic and no roster, say that first, explain what it means (no activity, or untagged activity), and deliver Parts E and F as the plan for measuring it.`;

module.exports = {
  key: 'influencer',
  run: (p, prior, progress) => F.runAgent(
    { key: 'influencer', title: 'Influencer Outcome Analyst', system: SYSTEM, instruction }, p, prior, progress)
};
