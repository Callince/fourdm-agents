// Pipeline registry — the single source of truth for the R+ AI network.
//
// Each agent's `key` matches the module registered in server.js, the `runs.agent`
// column in db.js and the `model_<key>` setting the dropdown writes.
//
// EVERY agent runs at the deep-research bar on the same roster of five
// OpenRouter models (see models.js), with maximum reasoning effort and live web
// research on every run. There is no lighter tier.
//
// Three things live here that the sibling apps do not carry, because the R+
// specification asks for them explicitly:
//
//   `workflow`  — the agent's declared workflow, verbatim from the specification.
//                 It is rendered in the runner so the user can see what the agent
//                 is doing while it runs, and it is also injected into the
//                 agent's prompt, so the checklist on screen and the work being
//                 done are the same list rather than two descriptions of it.
//
//   `tokens`    — the measured prompt/completion shape of a run of THIS agent.
//                 models.js prices a model against it, which is where the
//                 "approximate cost" in the dropdown comes from.
//
//   `effort`    — reasoning effort for THIS agent. The five specified agents
//                 DERIVE things and stay at 'high'. The verifier ADJUDICATES
//                 claims that are already written, which is a checking task, not
//                 a deriving one — and measured on 2026-09-06 it was spending
//                 ~33k of its ~46k output tokens on reasoning and taking 27
//                 minutes, 4.5x its own estimate and 1.8x the slowest strategy
//                 agent. Checking "does this claim carry a named source and a
//                 date" 94 times does not need maximum reasoning effort.
//
//   `maxOut`     — output ceiling for THIS agent. A single 48k ceiling for every
//                 agent invites the verifier to fill it; its actual document is
//                 about 12k tokens.
//
//   `estMin`    — the typical wall-clock minutes for the agent. Used until the
//                 database has real elapsed times for that agent + model pair,
//                 at which point the UI shows the measured median instead.

const AGENTS = [
  {
    n: 1, key: 'form', name: 'The Brief', status: 'live',
    role: 'Collect and persist the human input — brand, category, URL, competitors, strategy period, objective and the in-organic budget — and feed every downstream prompt.',
    consumes: [], produces: 'brief',
    workflow: [
      'Capture the brand, category and URL.',
      'Capture the competitor set that the whole chain benchmarks against.',
      'Capture the strategy period as a start and end date, and derive its length.',
      'Capture the campaign objective and the budget available for the in-organic push.',
      'Attach any context files and store the brief against the brand for re-use.'
    ]
  },
  {
    n: 2, key: 'brand', name: 'Brand Understanding & Category Study',
    specN: 1, status: 'live',
    role: 'Deep study of the brand and its category across the digital ecosystem and specifically on Reddit — audience behaviour, competitor activity, the consumer story, global and Indian trends, future trends and the analytics worth carrying into the strategy.',
    consumes: ['brief'], produces: 'brand_study',
    tokens: { in: 60000, out: 26000 }, estMin: 7,
    workflow: [
      'Deep understanding of the brand and category, and of their presence on the digital ecosystem and specifically on the platform under consideration (Reddit).',
      'How the category works on the digital ecosystem.',
      'Audience behaviour for the category, and a deep dive into what works with that audience to build TOM, engagement and consideration for the brand.',
      'What the competitors are doing on the digital ecosystem.',
      'How the product we sell can be woven into a consumer story for the audience.',
      'Global trends in this category on the digital ecosystem.',
      'Larger trends in India in this category on the digital ecosystem.',
      'Future trends in the category worth capturing now, to exploit as an advantage for the brand.',
      'Our brand story that is worth showcasing to the audience at large.',
      'Analytics and scores on the digital ecosystem for the category, the brand and the competitors that are worth noting for the strategy build-up.'
    ]
  },
  {
    n: 3, key: 'algorithm', name: 'Reddit Algorithm — Deep Research',
    specN: 2, status: 'live',
    role: 'Mechanism-level decode of how Reddit ranks, distributes and suppresses content, the full documented and observed change history, and what all of that means specifically for this brand and category.',
    consumes: ['brand_study'], produces: 'algorithm_study',
    tokens: { in: 75000, out: 30000 }, estMin: 10,
    workflow: [
      'Read the previous agent\'s output in full to understand the brand, the category, the objective, the competitors, the challenges, the edge and the shortcomings.',
      'Go through every available resource on understanding Reddit as a platform.',
      'Go through all relevant documentation on what the Reddit algorithm is and how it is built, the objective of the platform, the do\'s and don\'ts, what is best to do and what must be avoided.',
      'Make the algorithm study highly specific to the brand and the category in question, on the basis of the brand and category study.',
      'Record every change the algorithm has gone through — publicly published or not — and ascertain the impact on the brand or category in question.',
      'Hold the study to the highest bar: comprehensive, factual, accurate, domain-expert, well researched and highly relevant, because the whole strategy depends on it.',
      'Write it so it is immediately understandable to the strategist who will build the next stage on this output.'
    ]
  },
  {
    n: 4, key: 'rules', name: 'Do\'s & Don\'ts on Reddit',
    specN: 3, status: 'live',
    role: 'Decode, under the rules of the algorithm, exactly what the brand may and may not do for organic and in-organic growth — and how a wrong move on the sponsored side turns against the brand.',
    consumes: ['brand_study', 'algorithm_study'], produces: 'rules_playbook',
    tokens: { in: 80000, out: 28000 }, estMin: 8,
    workflow: [
      'Absorb the whole of the algorithm agent\'s output at deep-research level.',
      'Decode in detail what is doable by the brand, under the rules of the algorithm, for ORGANIC growth and engagement on Reddit.',
      'Decode in detail what is doable by the brand, under the rules of the algorithm, for IN-ORGANIC growth and engagement on Reddit.',
      'Decode in detail what should NOT be done under the rules of the algorithm for organic growth — everything that can demote the brand or bring negatives against it.',
      'State which aspects of sponsored or in-organic activity, done wrongly, go against the brand under the platform algorithm — and how best to do each of them instead.'
    ]
  },
  {
    n: 5, key: 'strategy', name: 'Reach & Engagement Strategy',
    specN: 4, status: 'live',
    role: 'The strategy itself — reach, engagement, community, share of voice and sentiment on Reddit, split cleanly between organic growth and in-organic growth, built on the competitor gaps and aligned to the current algorithm.',
    consumes: ['brand_study', 'algorithm_study', 'rules_playbook'], produces: 'strategy',
    tokens: { in: 105000, out: 32000 }, estMin: 12,
    workflow: [
      'Crunch all the data and content of every previous agent and do a deep analysis of your own from a strategy point of view.',
      'Apply a validator, human-brain approach — debate what actually works best before drawing the strategy, so the output is human grade and not AI-led.',
      'Hold the strategy to the primary objective: reach on the platform, engagement, community around the brand at brand level and through non-brand groups, strong SOV in relevant conversations, and positive sentiment for the brand on the platform.',
      'Balance the strategy across listening, engaging, building, actively engaging, answering and clearing.',
      'Align the whole strategy to the CURRENT algorithm of the platform.',
      'Align to how competitors and the category have used and exploited the platform so far, and identify their gaps as our exploits.',
      'Split the strategy explicitly and completely between ORGANIC growth and IN-ORGANIC growth, with the in-organic side costed against the stated budget.',
      'Keep it 100% human grade, 100% factual, no made-up data, 100% relevant to the brand and category, 100% executable and within the rules of the platform.'
    ]
  },
  {
    n: 6, key: 'execution', name: 'Daily Workflow Execution Map',
    specN: 5, status: 'live',
    role: 'The strategy broken into a dated, daily execution chart across the brief\'s period — workflow line item, time frame, objective, frequency, content peg and KPI.',
    consumes: ['strategy', 'algorithm_study'], produces: 'execution_map',
    tokens: { in: 110000, out: 34000 }, estMin: 12,
    workflow: [
      'Understand the strategy output at length — its content and its context, at depth.',
      'Understand the strategy in alignment with the algorithm of the platform.',
      'With both documents well read, break the strategy down into a daily execution chart.',
      'Make the chart accurate, readable, human grade and highly executable.',
      'Carry, for every line: detailed workflow line item, time frame for execution, reach / engagement / community build-up as the objective, frequency of work, content peg or narrative, and the KPI.'
    ]
  },
  {
    // Not one of the specification's five agents — an extra quality gate that
    // runs after them — so it carries a badge rather than a number, and the
    // deliverable numbers the five agents 1-5 exactly as the brief does.
    n: 7, key: 'verify', name: 'Fact & Source Verifier', optional: true,
    badge: 'QA', status: 'live',
    role: 'Independent adversarial pass on a DIFFERENT model: audits every factual and quantitative claim for source and date, downgrades what cannot be verified to "directional", deletes what cannot be supported at all, and rewrites the deliverable accordingly.',
    consumes: ['brand_study', 'algorithm_study', 'rules_playbook', 'strategy', 'execution_map'],
    produces: 'verification',
    // Measured 2026-09-06 before tuning: 27.4 min, 45,794 output tokens. The
    // estimate below reflects the bounded configuration, not the old behaviour.
    tokens: { in: 100000, out: 14000 }, estMin: 9,
    effort: 'medium', maxOut: 24000,
    workflow: [
      'Read every agent\'s output as an adversary, not as an author.',
      'Extract every factual and quantitative claim — subscriber counts, engagement rates, algorithm behaviours, competitor metrics, budget figures.',
      'For each claim, establish whether it carries a verifiable source and a date.',
      'Relabel what is plausible but unsourced as "Directional", and delete what cannot be supported at all.',
      'Emit a machine-applyable edit ledger so the moderated version becomes the one shown and exported.'
    ]
  }
];

const byKey = Object.fromEntries(AGENTS.map(a => [a.key, a]));

// Agents the user may switch off for a brief. The five specified agents are
// compulsory — each one is the context the next reasons from, so switching one
// off would leave the rest working from a hole, which is precisely what the
// chain exists to prevent. Only the verifier is optional.
const OPTIONAL = AGENTS.filter(a => a.optional).map(a => a.key);
const isOptional = key => OPTIONAL.includes(key);

// The agents that actually run models (everything except the form).
const RUNNABLE = AGENTS.filter(a => a.key !== 'form').map(a => a.key);

// The workflow of one agent as a numbered block for its prompt. The list on
// screen and the list in the prompt are the same array, so they cannot drift.
function workflowText(key) {
  const a = byKey[key];
  if (!a || !a.workflow) return '';
  return a.workflow.map((w, i) => `${i + 1}. ${w}`).join('\n');
}

// The measured token shape of a run of this agent (used to price a model).
const tokensFor = key => (byKey[key] || {}).tokens || { in: 80000, out: 28000 };

// Reasoning effort and output ceiling, per agent. Everything defaults to the
// deep-research bar; only an agent that explicitly declares otherwise differs.
const effortFor = key => (byKey[key] || {}).effort || 'high';
const maxOutFor = key => (byKey[key] || {}).maxOut || 48000;
const estMinutesFor = key => (byKey[key] || {}).estMin || 8;

module.exports = { AGENTS, byKey, OPTIONAL, isOptional, RUNNABLE, workflowText, tokensFor, estMinutesFor, effortFor, maxOutFor };
