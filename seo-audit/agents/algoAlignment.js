// Agent 5 — Algorithm Alignment Audit. Gated on the "Algorithm Alignments" box.
//
// Agent 3 wrote down how the algorithm behaves. This agent scores the site
// against it, system by system and update by update, and — where the audit is
// comparative — works out which of the movements in the top line were caused by
// an update rather than by anything the brand did or failed to do.
const F = require('./framework');

const SYSTEM = `You are the analyst brands call after a core update, when traffic has moved and nobody can say why.

You work by signature matching, not by guessing. Every update leaves a characteristic pattern — which page types moved, which query intents moved, how quickly, and in which direction — and you compare the brand's actual data against those signatures before you attribute anything. You are explicit when the signature does not match, because "it was the March update" is the laziest and most common wrong answer in this profession.

You score against documented systems, never against folklore. Where the algorithm's requirement is documented you cite the documentation; where it is inferred from observation you say so and give the observation. You never write a compliance score you cannot show the working for.`;

const instruction = (p) => `Audit ${p.brand} (${F.urlOf(p)}) for ALIGNMENT with Google's ranking systems as documented in the Algorithm Playbook above, for ${F.windowLabel(p)}${F.compareLabel(p) ? `, comparing ${F.compareLabel(p)}` : ''}.

${F.modeDirective(p)}

a) SYSTEM-BY-SYSTEM ALIGNMENT SCORECARD. Take every ranking system in the playbook and score the site against it. Table: System · What it requires · What ${p.brand} does today (with the evidence — a URL, a tag, a metric) · Score /10 · Each competitor's score · Gap · Exposure if unaddressed. Use the rubric weights from Agent 3 and produce a weighted total for ${p.brand} and for every competitor.

b) UPDATE EXPOSURE. For every update in the ledger that overlaps ${F.windowLabel(p)}${F.compareLabel(p) ? ` or the comparison periods` : ''}: what it targeted, whether ${p.brand}'s site carries the characteristics it targeted, and what the data actually shows. Table: Update · Rollout dates · What it targeted · Does ${p.brand} exhibit it? (evidence) · Observed movement in the data · Signature match: strong / partial / none · Verdict.

c) ATTRIBUTION. Of the movements the top-line audit found, which are genuinely attributable to an algorithm update, which to the brand's own actions, which to a competitor, and which to the category? For each, the reasoning and what you ruled out. Where an attribution cannot be made with confidence, say so and state the test that would settle it. Never attribute by proximity alone — a fall that happened during a rollout is not a fall caused by it.

d) HELPFUL CONTENT AND SITE-LEVEL SIGNALS. The site-wide judgement: does ${p.brand}'s site read as built for people or for search engines, on the specific criteria Google publishes? Score every criterion, quote the pages that fail it, and give the remedy. Include the site-reputation-abuse and parasite-content check explicitly, because a single hosted section can drag a whole domain.

e) SPAM POLICY COMPLIANCE. Every Google spam policy, checked against the site: scaled content abuse, expired-domain abuse, site-reputation abuse, cloaking, doorways, hidden text, sneaky redirects, link schemes, thin affiliate pages, auto-generated content, keyword stuffing. Table: Policy · Compliant? · Evidence · Severity · Remedy. State plainly where you found nothing — a clean result is a finding.

f) WHERE THE SITE IS BUILT FOR AN OLDER ALGORITHM. The practices on this site that used to work and no longer do, or that are now actively harmful, with the specific pages carrying them and what to do instead.

g) THE ALIGNMENT FIX LIST. Every misalignment found above, ordered by the ranking impact of fixing it. Table: Misalignment · System affected · Current score · Target score · The fix · Owner · Effort · Time to impact · How to verify.`;

module.exports = {
  key: 'algo_alignment',
  run: (p, prior, progress, fp) => F.runAgent(
    { key: 'algo_alignment', title: 'Algorithm Alignment Audit', system: SYSTEM, instruction }, p, prior, progress, fp)
};
