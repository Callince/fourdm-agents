// Pipeline registry — the single source of truth for the 9-agent network.
// Same 9 agents, same roles, same dependency graph as Social Team. The only
// thing this build changes is WHICH provider/model each agent is assigned,
// per "Social Team — Agent Analysis & Open-Source LLM Feasibility Assessment"
// (6 Aug 2026): keep Claude where judgment/voice is the product, route to
// OpenRouter open-weight models where correctness/structure is the product.
// `model`/`provider` here are the SPEC defaults for display; the resolved,
// override-aware values always come from agents/llm.js's modelFor()/providerFor().

const AGENTS = [
  {
    n: 1, key: 'form', name: 'Form Creation', model: 'z-ai/glm-5.2', provider: 'openrouter',
    status: 'live',
    role: 'Collect and persist the strategy brief; auto-fill known brands; feed every downstream prompt.',
    consumes: [], produces: 'brief'
  },
  {
    n: 2, key: 'brand_research', name: 'Brand Researcher', model: 'deepseek/deepseek-v4-pro', provider: 'openrouter',
    status: 'live',
    role: 'Deep brand + competitor research: SOV, positioning, USP, perception, SWOT, category trends, engagement insights.',
    consumes: ['brief'], produces: 'context_report'
  },
  {
    n: 3, key: 'objective', name: 'Setting the Objective', model: 'z-ai/glm-5.2', provider: 'openrouter',
    status: 'live',
    role: 'Set platform-level objectives: awareness, engagement, conversation, virality, campaigns, conversions.',
    consumes: ['brief', 'context_report'], produces: 'objectives'
  },
  {
    n: 4, key: 'audit_brand', name: 'Social Media Audit — Brand', model: 'z-ai/glm-5.2', provider: 'openrouter',
    status: 'live',
    role: 'Audit the brand across platforms: setup gaps, metadata, posting cycles, content, aesthetics, awareness, engagement, sentiment, scorecards.',
    consumes: ['brief'], produces: 'brand_audit'
  },
  {
    n: 5, key: 'audit_comp', name: 'Social Media Audit — Competition', model: 'z-ai/glm-5.2', provider: 'openrouter',
    status: 'live',
    role: 'Same detailed audit applied to each listed competitor for head-to-head benchmarking.',
    consumes: ['brief'], produces: 'competitor_audit'
  },
  {
    n: 6, key: 'algorithm', name: 'Algorithm Understanding & Learning', model: 'z-ai/glm-5.2', provider: 'openrouter',
    status: 'live',
    role: 'Master each platform algorithm (2-year change history) and SOPs for awareness, engagement, virality, UGC, metadata alignment.',
    consumes: ['brief'], produces: 'algorithm_playbook'
  },
  {
    n: 7, key: 'strategy', name: 'Build Platform-wise Strategy', model: 'deepseek/deepseek-v4-pro', provider: 'openrouter',
    status: 'live',
    role: 'Synthesize all prior data into precise, exhaustive, executable per-platform strategies.',
    consumes: ['context_report', 'objectives', 'brand_audit', 'competitor_audit', 'algorithm_playbook'], produces: 'strategy'
  },
  {
    n: 8, key: 'big_ideas', name: 'Build Big Ideas', model: 'moonshotai/kimi-k3', provider: 'openrouter',
    status: 'live',
    role: '12 monthly big narrative ideas × 3 alternatives (36), interlinked as a long-term story, adaptable across platforms.',
    consumes: ['strategy'], produces: 'big_ideas'
  },
  {
    n: 9, key: 'small_ideas', name: 'Build Smaller Ideas', model: 'moonshotai/kimi-k3', provider: 'openrouter',
    status: 'live',
    role: '15 small ideas per big idea, content buckets, 4-week calendar, creative refs, hashtag strategy, posting times. Runs as 4 focused sub-calls to avoid output truncation.',
    consumes: ['big_ideas', 'strategy'], produces: 'calendar'
  },
  {
    n: 10, key: 'verify', name: 'Fact & Source Verifier', model: 'qwen/qwen3-max', provider: 'openrouter',
    status: 'live',
    role: 'Independent adversarial pass on a different model: audits every factual/quantitative claim for source + date, and downgrades to "directional" or deletes what cannot be verified.',
    consumes: ['context_report', 'objectives', 'brand_audit', 'competitor_audit', 'algorithm_playbook', 'strategy', 'big_ideas', 'calendar'], produces: 'verification'
  }
];

const byKey = Object.fromEntries(AGENTS.map(a => [a.key, a]));

module.exports = { AGENTS, byKey };
