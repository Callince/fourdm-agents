// Pipeline registry — the single source of truth for the HireAI network.
// Each agent's `key` matches the AGENT_MODELS map in llm.js, the `runs.agent`
// column in db.js, and the module registered in server.js.
//
// EVERY agent runs at the deep-research bar on the same roster of five
// open-weight models (see models.js), with extended reasoning and live web
// research on every run. There is no lighter tier.
//
// The chain is strictly linear. Each agent inherits the complete finished output
// of every agent above it, so the network compounds: research → strategy →
// talent → validation → competitive benchmark → score.

const AGENTS = [
  {
    n: 1, key: 'form', name: 'Mandate Creation',
    status: 'live',
    role: 'Capture and persist the hiring mandate — role, domain, company, competitors, skills, comp, timeline — and feed every downstream prompt.',
    consumes: [], produces: 'mandate'
  },
  {
    n: 2, key: 'background_research', name: 'Background Research',
    status: 'live',
    role: 'Deep research on the hiring brand as an employer, its talent competitors, the category, HR and reward trends, employee-level data and talent availability in the target geographies.',
    consumes: ['mandate'], produces: 'context_report'
  },
  {
    n: 3, key: 'super_chro', name: 'The Super CHRO',
    status: 'live',
    role: 'A master CHRO: reads the research and devises the hiring strategy for this role — EVP, target-persona definition, sourcing thesis, channel plan, comp position, process design, risk plan and the success bar.',
    consumes: ['mandate', 'context_report'], produces: 'hiring_strategy'
  },
  {
    n: 4, key: 'talent_churner', name: 'The Talent Churner',
    status: 'live',
    role: 'Talent identification expert. Churns the pool — LinkedIn first, plus the wider digital ecosystem and any job portals the user has access to — and returns a named, evidenced, ranked long-list mapped to the strategy.',
    consumes: ['mandate', 'context_report', 'hiring_strategy'], produces: 'talent_pool'
  },
  {
    n: 5, key: 'social_validator', name: 'The Social Validator',
    status: 'live',
    role: 'Beyond-the-resume read on each shortlisted candidate from public professional signal: verifiable achievements, knowledge communities, speaking and writing, content preferences and what it implies on the job. Never a lifestyle audit.',
    consumes: ['talent_pool'], produces: 'social_validation'
  },
  {
    n: 6, key: 'competitors_eye', name: "Competitor's Eye",
    status: 'live',
    role: 'Maps the talent competitors, profiles who actually holds this role at each of them — education, designation, calibre, tenure, experience — and estimates their salary structures, so the shortlist is judged against the real market.',
    consumes: ['mandate', 'context_report', 'hiring_strategy', 'talent_pool', 'social_validation'], produces: 'competitor_map'
  },
  {
    n: 7, key: 'scorer', name: 'The Scorer',
    status: 'live',
    role: 'Replicates the leadership panel: a weighted balanced scorecard per shortlisted candidate across every prior agent\'s evidence, with a final score, a band, a rank and the explicit reasoning behind each.',
    consumes: ['context_report', 'hiring_strategy', 'talent_pool', 'social_validation', 'competitor_map'], produces: 'scorecard'
  },
  {
    n: 8, key: 'fact_reconciler', name: 'The Fact Reconciler',
    status: 'live',
    role: 'Independent verification pass on a different model: reconciles every asserted candidate fact (title, employer, tenure, education, skills) to a specific source using the VERIFIED / CORROBORATED / INFERRED / UNVERIFIED grammar, and flags the unbacked ones on the shortlist before outreach.',
    consumes: ['context_report', 'hiring_strategy', 'talent_pool', 'social_validation', 'competitor_map', 'scorecard'], produces: 'fact_provenance'
  }
];

const byKey = Object.fromEntries(AGENTS.map(a => [a.key, a]));

module.exports = { AGENTS, byKey };
