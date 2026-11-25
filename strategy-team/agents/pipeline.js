// Pipeline registry — the single source of truth for the Strategy Team network.
// Each agent's `key` matches the model override setting in llm.js, the
// `runs.agent` column in db.js, and the module registered in server.js.
//
// The order below IS the process flow the network executes, top to bottom:
//
//   1  Form / brief                  (+ the attached SEO workflow doc & keyword sheet)
//   2  Brief & Document Decode       — read the attachments, become the domain expert
//   3  Brand & Communication Decode  — what the brand is, how it speaks, what it can claim
//   4  Algorithm & Platform Standard — Google Mar 2025 → Mar 2026 + every social algorithm
//   5  Deep Research Dossier         — every fact the strategy stands on, with sources
//   6  Benchmark Study               — the acclaimed brands this work is measured against
//
//   7  COMPETITOR STRATEGY           — library prompt `strategy-competitor`
//   8  BRAND STRATEGY                — library prompt `strategy-brand`
//   9  DIGITAL STRATEGY              — library prompt `strategy-digital`
//
//  10  Human Voice & Language Edit   — de-AI pass + grammar/dictionary/thesaurus
//  11  Fact & Standards Verification — a REPORT, never a rewrite
//  12  Final Strategy Pack           — applies the verification and ships
//
// THE THREE STRATEGIES ARE SELECTABLE, AND THEY COMPOSE.
//
// A brief ticks any combination of the three. Whatever is ticked runs, in
// dependency order; whatever is not is skipped entirely — not run, not shown as
// pending, not exported.
//
// They are not variants in the Content network's sense (there, eight writers are
// mutually exclusive ways to produce ONE thing). These are three different
// deliverables that happen to inform each other, so the ordering matters when
// more than one is selected: competitor research, then brand positioning, then
// the digital plan that executes both.
//
// THE PART THAT NEEDS CARE. The library's digital prompt requires the plan to be
// aligned "largely based on the communication message of the competitors", and
// the brand prompt assumes somebody has looked at what the competition owns. If
// those are simply absent because the user did not tick them, an agent will
// either invent the missing input or quietly skip the requirement.
//
// So a selected strategy's dependency on a SIBLING is conditional: present when
// the sibling is selected, and otherwise replaced by an explicit instruction to
// derive that input from the shared context agents (the brand decode, the
// benchmark study and the competitor footprint they already produce) and to say
// in the output that it did so. Each of the three is therefore genuinely
// standalone, and strictly better when run with the others.
//
// EVERY agent runs at the deep-research bar on the same roster of models
// (see models.js), with live web research where the agent's job is to find out
// what is currently true — see GENERATION_PROFILE in models.js.

const AGENTS = [
  {
    n: 1, key: 'form', name: 'Form Creation',
    status: 'live',
    role: 'Collect and persist the strategy brief and the attached documents — the SEO workflow deck and keyword sheet the competitor track is built from; auto-fill known brands; feed every downstream prompt in the chain.',
    consumes: [], produces: 'brief'
  },
  {
    n: 2, key: 'doc_decode', name: 'Brief & Document Decode',
    status: 'live',
    role: 'Read every attached document line by line — the SEO workflow strategy deck, the keyword sheet, any audit or brand material — and convert it into the binding specification for this engagement: the competitive tasks due in the weeks requested, the keyword set, the constraints, and everything the brief implies but does not say.',
    consumes: ['brief'], produces: 'doc_spec'
  },
  {
    n: 3, key: 'brand', name: 'Brand & Communication Decode',
    status: 'live',
    role: 'What the brand stands for, what it actually sells, who it talks to, the proof it can legitimately claim, and how it currently communicates — tone, creativity, audience connect — across its website, blogs and every social platform.',
    consumes: ['brief', 'doc_spec'], produces: 'brand_decode'
  },
  {
    n: 4, key: 'algorithm', name: 'Algorithm & Platform Standard',
    status: 'live',
    role: 'Decode how the ranking and distribution systems currently behave — Google from Mar 2025 to Mar 2026, and the Facebook, Instagram, YouTube, LinkedIn, Pinterest, X, Reddit and Quora algorithms over the last two years — and convert it into the standard every strategy below is written against and graded on.',
    consumes: ['brief', 'doc_spec'], produces: 'platform_standard'
  },
  {
    n: 5, key: 'research', name: 'Deep Research Dossier',
    status: 'live',
    role: 'Every fact, figure, market size, category trend, regulation and expert position the strategy will stand on — each one sourced to a named, checkable, current citation. This is the anti-hallucination layer: nothing may be asserted downstream that is not in here or in the live data.',
    consumes: ['brief', 'doc_spec', 'brand_decode'], produces: 'research_dossier'
  },
  {
    n: 6, key: 'benchmark', name: 'Benchmark Study',
    status: 'live',
    role: 'The acclaimed brands this work is measured against — 3–4 international and about 5 Indian in the same category — dissected for creativity, tone, communication and audience connect, plus the live social and web footprint of the brand and every listed competitor.',
    consumes: ['brief', 'brand_decode', 'platform_standard'], produces: 'benchmark'
  },

  // ---- the three library strategy prompts, in dependency order ------------
  {
    n: 7, key: 'competitor_strategy', name: 'Competitor Strategy',
    status: 'live', slug: 'strategy-competitor', optional: 'competitor',
    role: 'The competitive-research track from the attached SEO workflow, broken down for the weeks requested: competitor matrix, SERP scrape of the priority set, schema coverage audit, Share-of-Voice tracker, content-velocity benchmark, first-strike queries, backlink delta and the GMB competitive benchmark.',
    consumes: ['brief', 'doc_spec', 'brand_decode', 'platform_standard', 'research_dossier', 'benchmark'],
    produces: 'competitor_strategy'
  },
  {
    n: 8, key: 'brand_strategy', name: 'Brand Strategy',
    status: 'live', slug: 'strategy-brand', optional: 'brand',
    role: 'The award-grade brand strategy: what the brand stands for, its promise and ethos, audience segmentation, persona, brand line, the creative pegs of its positioning, how it builds supremacy and domination — with mood boards, colour, design aesthetic and an omnichannel approach.',
    consumes: ['brief', 'doc_spec', 'brand_decode', 'platform_standard', 'research_dossier', 'benchmark', 'competitor_strategy'],
    produces: 'brand_strategy'
  },
  {
    n: 9, key: 'digital_strategy', name: 'Digital Strategy',
    status: 'live', slug: 'strategy-digital', optional: 'digital',
    role: 'The full-year awareness → engagement → conversion strategy across SEO and social: the customer journey mapped end to end, the three-stage social audit and way-forward plan, platform-level strategy for every network, the search strategy for Google, Bing and Yahoo, and a quarter-wise roadmap.',
    consumes: ['brief', 'doc_spec', 'brand_decode', 'platform_standard', 'research_dossier', 'benchmark', 'competitor_strategy', 'brand_strategy'],
    produces: 'digital_strategy'
  },

  // ---- QA: one rewrite, one report, one ship ------------------------------
  {
    n: 10, key: 'humanise', name: 'Human Voice & Language Edit',
    status: 'live',
    role: 'The de-AI pass. The brand-strategy prompt demands creativity that is "not stereotyped, artificial, forceful, AI written" — this is where that is enforced. Removes every machine tell, runs the grammar, dictionary and thesaurus check, and returns the complete corrected text. The ONLY agent permitted to rewrite prose after the strategists.',
    // The three strategy products are optional: deps.js drops any the brief did
    // not select, so this never blocks on work nobody asked for.
    consumes: ['brief', 'brand_decode', 'competitor_strategy', 'brand_strategy', 'digital_strategy'],
    produces: 'humanised_draft'
  },
  {
    n: 11, key: 'verify', name: 'Fact & Standards Verification',
    status: 'live',
    role: 'Audits the edited strategy against the research dossier, the platform standard and the attached brief, and reports every unsupported claim, invented metric, missing deliverable and internal contradiction as a numbered fix list. It reports; it never rewrites.',
    consumes: ['brief', 'platform_standard', 'research_dossier', 'humanised_draft'],
    produces: 'verification'
  },
  {
    n: 12, key: 'final', name: 'Final Strategy Pack',
    status: 'live',
    role: 'Applies every accepted fix from the verification and ships the board-ready pack: the three strategies in full, the execution roadmap, the measurement framework, the creative and mood-board direction, and the quarter-wise plan.',
    consumes: ['brief', 'brand_strategy', 'digital_strategy', 'competitor_strategy', 'humanised_draft', 'verification'],
    produces: 'final_strategy'
  }
];

const byKey = Object.fromEntries(AGENTS.map(a => [a.key, a]));

/* The three library prompts, for the UI. Unlike the Content network these are
   not variants — all three run — so this list drives display and per-prompt
   form fields only, never selection. */
const STRATEGY_PROMPTS = [
  { id: 'competitor', agent: 'competitor_strategy', slug: 'strategy-competitor',
    name: 'Competitor strategy — weekly workflow',
    note: 'The competitive-research track: competitor matrix, SERP scrape, schema coverage, SOV tracker, content velocity, backlink delta, GMB benchmark.',
    fields: [
      { name: 'weeks_required', label: 'Weeks required', type: 'text', default: '4',
        hint: 'The workflow is broken down for today + this many weeks.' }
    ] },
  { id: 'brand', agent: 'brand_strategy', slug: 'strategy-brand',
    name: 'Brand strategy (award-grade)',
    note: 'Positioning, promise, persona, brand line, creative pegs, mood boards and an omnichannel approach, benchmarked against acclaimed brands.',
    fields: [] },
  { id: 'digital', agent: 'digital_strategy', slug: 'strategy-digital',
    name: 'Digital marketing strategy (1 year)',
    note: 'A full-year awareness → engagement → conversion plan across SEO and social, with the customer journey, platform plans and a phased roadmap.',
    fields: [] }
];

// The brand block every prompt in this grouping shares.
const SHARED_FORM = [
  { name: 'brand',       label: 'Brand name', type: 'text', required: true },
  { name: 'url',         label: 'Brand URL', type: 'text', placeholder: 'https://…' },
  { name: 'category',    label: 'Brand category', type: 'text' },
  { name: 'geography',   label: 'Geography', type: 'textarea' },
  { name: 'competitors', label: 'Competitors (up to 6)', type: 'competitors' },
  { name: 'audience',    label: 'Audience segments', type: 'textarea',
    placeholder: 'e.g. Millennials, Tier-1 cities…' }
];

// Everything the three prompts add on top of the shared block.
const PROMPT_FIELDS = STRATEGY_PROMPTS.flatMap(p => p.fields);

/* ---- selection -------------------------------------------------------------

   Which of the three a brief has ticked. Everything downstream resolves through
   this, so there is exactly one place that decides what "selected" means.

   An empty or unrecognised selection falls back to ALL THREE rather than to
   nothing: a brief that produced no strategy at all would be a silent no-op, and
   a brief saved before this field existed must still run. */
const OPTIONAL_IDS = ['competitor', 'brand', 'digital'];
const AGENT_FOR_ID = { competitor: 'competitor_strategy', brand: 'brand_strategy', digital: 'digital_strategy' };
const ID_FOR_AGENT = { competitor_strategy: 'competitor', brand_strategy: 'brand', digital_strategy: 'digital' };

function selectedIds(ctx = {}) {
  const raw = Array.isArray(ctx.strategies) ? ctx.strategies
    : String(ctx.strategies || '').split(/[\s,]+/);
  const picked = raw.map(x => String(x || '').trim().toLowerCase()).filter(x => OPTIONAL_IDS.includes(x));
  return picked.length ? [...new Set(picked)] : [...OPTIONAL_IDS];
}

// The strategy AGENT keys this brief runs, in pipeline order.
const selectedAgents = (ctx = {}) => {
  const ids = selectedIds(ctx);
  return OPTIONAL_IDS.filter(id => ids.includes(id)).map(id => AGENT_FOR_ID[id]);
};

// Is this agent part of the brief's chain? Non-optional agents always are.
function isActive(agentKey, ctx = {}) {
  const a = byKey[agentKey];
  if (!a || !a.optional) return true;
  return selectedIds(ctx).includes(a.optional);
}

/* The chain this brief runs: every agent except the form, minus any strategy it
   did not select. */
const chainFor = (ctx = {}) =>
  AGENTS.filter(a => a.key !== 'form' && isActive(a.key, ctx)).map(a => a.key);

module.exports = {
  AGENTS, byKey, STRATEGY_PROMPTS, SHARED_FORM, PROMPT_FIELDS, chainFor,
  OPTIONAL_IDS, AGENT_FOR_ID, ID_FOR_AGENT, selectedIds, selectedAgents, isActive
};
