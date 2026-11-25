// Pipeline registry — the single source of truth for the 9-agent network.
// The Agent 1 foundation (form + database) is live; agents 2–9 are registered
// here with their spec model + role so the UI can render the pipeline and future
// wiring reads assignments/roles from one place. Each agent's `key` matches the
// AGENT_MODELS map in claude.js and the `runs.agent` column in db.js.

const AGENTS = [
  {
    n: 1, key: 'form', name: 'Form Creation', model: 'claude-sonnet-5',
    status: 'live',
    role: 'Collect and persist the strategy brief; auto-fill known brands; feed every downstream prompt.',
    consumes: [], produces: 'brief'
  },
  {
    n: 2, key: 'brand_research', name: 'Brand Researcher', model: 'claude-opus-5',
    status: 'live',
    role: 'Deep brand + competitor research: SOV, positioning, USP, perception, SWOT, category trends, engagement insights.',
    consumes: ['brief'], produces: 'context_report'
  },
  {
    n: 3, key: 'objective', name: 'Setting the Objective', model: 'claude-sonnet-5',
    status: 'live',
    role: 'Set platform-level objectives: awareness, engagement, conversation, virality, campaigns, conversions.',
    consumes: ['brief', 'context_report'], produces: 'objectives'
  },
  {
    n: 4, key: 'audit_brand', name: 'Social Media Audit — Brand', model: 'claude-sonnet-5',
    status: 'live',
    role: 'Audit the brand across platforms: setup gaps, metadata, posting cycles, content, aesthetics, awareness, engagement, sentiment, scorecards.',
    consumes: ['brief'], produces: 'brand_audit'
  },
  {
    n: 5, key: 'audit_comp', name: 'Social Media Audit — Competition', model: 'claude-sonnet-5',
    status: 'live',
    role: 'Same detailed audit applied to each listed competitor for head-to-head benchmarking.',
    consumes: ['brief'], produces: 'competitor_audit'
  },
  {
    n: 6, key: 'algorithm', name: 'Algorithm Understanding & Learning', model: 'claude-opus-5',
    status: 'live',
    role: 'Master each platform algorithm (2-year change history) and SOPs for awareness, engagement, virality, UGC, metadata alignment.',
    consumes: ['brief'], produces: 'algorithm_playbook'
  },
  {
    n: 7, key: 'strategy', name: 'Build Platform-wise Strategy', model: 'claude-opus-5',
    status: 'live',
    role: 'Synthesize all prior data into precise, exhaustive, executable per-platform strategies.',
    consumes: ['context_report', 'objectives', 'brand_audit', 'competitor_audit', 'algorithm_playbook'], produces: 'strategy'
  },
  {
    n: 8, key: 'big_ideas', name: 'Build Big Ideas', model: 'claude-opus-5',
    status: 'live',
    role: '12 monthly big narrative ideas × 3 alternatives (36), interlinked as a long-term story, adaptable across platforms.',
    consumes: ['strategy'], produces: 'big_ideas'
  },
  {
    n: 9, key: 'small_ideas', name: 'Build Smaller Ideas', model: 'claude-opus-5',
    status: 'live',
    role: '15 small ideas per big idea, content buckets, 4-week calendar, creative refs, hashtag strategy, posting times.',
    consumes: ['big_ideas', 'strategy'], produces: 'calendar'
  }
];

const byKey = Object.fromEntries(AGENTS.map(a => [a.key, a]));

module.exports = { AGENTS, byKey };
