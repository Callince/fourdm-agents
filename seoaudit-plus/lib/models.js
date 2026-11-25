// The capability registry (plan v4, section 9): which engine runs which agent.
//
// SEOAudit++ keeps SEO++'s agents, prompts and profiles one for one. What
// changes is where they run:
//   • the open-weight agents SEO++ sent to OpenRouter run on the private AI
//     engine (lib/engine.js), each on a ROLE — fast / analyst / strategist;
//   • the report designer stays on Claude (as in SEO++), and so do the
//     client-facing synthesis capabilities when a Claude key is present
//     (strategy narrative, final content) — plan §9: "Claude writes the final
//     strategy and client-ready narrative";
//   • every capability stores engine, role, prompt version and fallback in the
//     settings table, so an admin can swap them without a code change.
// The UI only ever sees the role's NAME ("Analyst model"), never a model tag.
const { getSetting, setSetting } = require('../db');
const keys = require('./keys');
const engine = require('./engine');

// SEO++'s agents, with the profile each had there and the engine role it maps to.
// `seopp` = the model SEO++ runs the agent on (OpenRouter, Oct 2026) — the quality
// bar the parity gate measures against. The role decides the GPU tier: in the
// recommended layout the FAST tier serves Qwen3.8-27B (the exact model SEO++ uses
// for schema) and the LARGE tier serves GLM-5.3-Flash (the exact model SEO++ uses
// for the technical and backlink audits; the same family as its GLM-5.3 agents).
const AGENTS = {
  resolve: { label: 'Brief & domain resolver', profile: 'intake', role: 'fast', seopp: 'GLM 5.3' },
  technical: { label: 'Technical SEO auditor', profile: 'code', role: 'analyst', seopp: 'GLM 5.3 Flash' },
  meta: { label: 'Meta data auditor', profile: 'structured', role: 'analyst', seopp: 'DeepSeek V4 Flash' },
  backend: { label: 'Website back-end auditor', profile: 'code', role: 'analyst', seopp: 'Kimi K3' },
  schema: { label: 'Schema auditor', profile: 'code', role: 'fast', seopp: 'Qwen3.8 27B' },
  onpage: { label: 'On-page auditor', profile: 'structured', role: 'analyst', seopp: 'GLM 5.3' },
  backlinks: { label: 'Backlink auditor', profile: 'research', role: 'analyst', seopp: 'GLM 5.3 Flash' },
  code: { label: 'Code auditor', profile: 'code', role: 'analyst', seopp: 'DeepSeek V4 Pro' },
  local: { label: 'Google Business listings auditor', profile: 'research', role: 'analyst', seopp: '(new in SEOAudit++)' },
  merchant: { label: 'Merchant Center / Shopping auditor', profile: 'research', role: 'analyst', seopp: '(new in SEOAudit++)' },
  keywords: { label: 'Keyword & share-of-voice analyst', profile: 'synthesis', role: 'analyst', seopp: 'GLM 5.3' },
  strategy: { label: 'Keyword strategist (target + timeframe)', profile: 'synthesis', role: 'strategist', claude: true, seopp: 'GLM 5.3' },
  workplan: { label: 'SEO work-plan planner', profile: 'structured', role: 'analyst', seopp: 'DeepSeek V4 Flash' },
  intel: { label: 'SEO news analyst', profile: 'structured', role: 'fast', seopp: 'DeepSeek V4.1 Flash' },
  intent: { label: 'Intent & entity classifier', profile: 'intake', role: 'fast' },
  explain: { label: 'Audit & alert explainer', profile: 'structured', role: 'analyst' },
  aiparse: { label: 'AI-answer parser', profile: 'intake', role: 'fast' },
  drafts: { label: 'Briefs & first drafts', profile: 'synthesis', role: 'strategist' },
  final: { label: 'Final content & client narrative', profile: 'synthesis', role: 'strategist', claude: true },
  designer: { label: 'Report designer', profile: 'design', role: 'strategist', anthropic: true, seopp: 'Claude Sonnet 5.5' }
};
const PROMPT_VERSION = 'v1';

const claudeKey = () => keys.has('anthropic_key');
const SONNET = 'claude-sonnet-5-5';

// One assignment per agent: {provider: 'engine'|'anthropic'|'none', id, role, name, source}
function one(key) {
  const a = AGENTS[key]; if (!a) return null;
  const ov = getSetting(`cap_${key}`); // 'engine:<role>' | 'claude' | ''
  const toEngine = role => ({ provider: 'engine', id: engine.roleModel(role), role, name: engine.roleName(role), tier: engine.tierOf(role), seopp: a.seopp, source: ov ? 'your choice' : 'default', prompt_version: PROMPT_VERSION, fallback: a.claude || a.anthropic ? 'claude' : 'engine retry' });
  const toClaude = why => ({ provider: 'anthropic', id: getSetting(`cap_${key}_claude`) || SONNET, role: 'claude', name: 'Claude Sonnet 5.5', source: why, prompt_version: PROMPT_VERSION, fallback: 'engine' });
  if (ov === 'claude' && claudeKey()) return toClaude('your choice');
  // Parity gate: an agent whose engine output measured below SEO++ runs on Claude
  // until it passes again (a re-test on a new model or prompt clears it).
  const role = ov && ov.startsWith('engine:') && engine.ROLES[ov.slice(7)] ? ov.slice(7) : a.role;
  if (!a.anthropic && !a.claude && getSetting('parity_enforce') !== 'off' && claudeKey()) {
    try { const par = require('./parity').verdict(key, pipelineOf({ provider: 'engine', role })); if (par && !par.passed) return toClaude(`below SEO++ in the parity test (${par.score_pct}%) — runs on Claude until it passes`); } catch { /* no parity data */ }
  }
  if (ov && ov.startsWith('engine:') && engine.ROLES[ov.slice(7)]) return toEngine(ov.slice(7));
  if ((a.anthropic || a.claude) && claudeKey()) return toClaude(a.anthropic ? 'report designer runs on Claude' : 'client-facing synthesis runs on Claude');
  if (a.anthropic && !claudeKey()) return { provider: 'none', id: '', role: '', name: 'built-in design system', source: 'no Claude key', prompt_version: PROMPT_VERSION };
  return toEngine(a.role);
}
function assignment() { return Object.fromEntries(Object.keys(AGENTS).map(k => [k, one(k)])); }

// Write → check → correct: the WRITER is the strongest model available for client-facing
// prose (Claude; setting writer_model picks Sonnet or Opus); the CHECKER is a different
// family — the AI engine's role for this agent. Without a Claude key the engine writes
// and there is no second family; that is reported on the output.
function writer(agentKey, assignment) {
  if (claudeKey()) { const id = getSetting('writer_model') || SONNET; return { provider: 'anthropic', id, role: 'claude', name: /opus/.test(id) ? 'Claude Opus 5.5' : 'Claude Sonnet 5.5', source: 'writer' }; }
  return assignment;
}
function checker(writerAssignment, agentAssignment) {
  if (getSetting('review_mode') === 'off') return null;
  if (writerAssignment && writerAssignment.provider === 'anthropic') {
    const role = agentAssignment && agentAssignment.provider === 'engine' ? (agentAssignment.role || 'analyst') : 'analyst';
    return { provider: 'engine', id: engine.roleModel(role), role, name: engine.roleName(role), source: 'independent checker' };
  }
  return verifier(writerAssignment);
}
// When the GPU checker cannot answer in time: a Claude model OTHER than the writer.
function backupChecker(writerAssignment) {
  if (!claudeKey()) return null;
  const id = writerAssignment && /opus/.test(writerAssignment.id) ? SONNET : 'claude-opus-5-5';
  return { provider: 'anthropic', id, role: 'claude', name: /opus/.test(id) ? 'Claude Opus 5.5' : 'Claude Sonnet 5.5', source: 'backup checker' };
}
// The independent reviewer for a draft: always a DIFFERENT model family than the
// drafter. Engine drafts are reviewed by Claude; Claude drafts by the AI engine's
// strongest role. Setting review_mode = 'off' disables it (not recommended).
function verifier(draftAssignment) {
  if (getSetting('review_mode') === 'off' || !draftAssignment) return null;
  if (draftAssignment.provider === 'engine' && claudeKey()) { const id = getSetting('review_model') || SONNET; return { provider: 'anthropic', id, role: 'claude', name: /opus/.test(id) ? 'Claude Opus 5.5' : 'Claude Sonnet 5.5', source: 'independent reviewer' }; }
  if (draftAssignment.provider === 'anthropic') return { provider: 'engine', id: engine.roleModel('strategist'), role: 'strategist', name: engine.roleName('strategist'), source: 'independent reviewer' };
  return null;
}
// The pipeline an agent runs on — part of the parity key, so a verdict about one
// pipeline never gates another.
const pipelineOf = a => `${getSetting('pipeline_mode') || 'write-check-correct'}|${claudeKey() ? (getSetting('writer_model') || SONNET) : ''}|${a && a.provider === 'engine' ? engine.roleModel(a.role || 'analyst') : (a && a.id) || ''}${getSetting('review_mode') === 'off' ? '|single' : ''}`;

// What an admin can pick per agent.
function options(agentKey) {
  const out = Object.keys(engine.ROLES).filter(r => r !== 'embed').map(r => ({ id: `engine:${r}`, name: engine.roleName(r) }));
  if (claudeKey()) out.push({ id: 'claude', name: 'Claude Sonnet 5.5' });
  return out;
}
function choose(agentKey, id) {
  if (!AGENTS[agentKey]) throw new Error('unknown agent');
  if (id && !options(agentKey).some(o => o.id === id)) throw new Error(`${id} is not an option for ${agentKey}`);
  setSetting(`cap_${agentKey}`, id || '');
}

// SEO++ API kept: a failover target for a failed engine call (Claude, if the key exists).
function ranked() { return claudeKey() ? [{ model: { id: SONNET, vendor: 'anthropic', name: 'Claude Sonnet 5.5' }, score: 1, provider: 'anthropic' }] : []; }
const priceOf = id => (/sonnet/.test(id) ? [3, 15] : /opus/.test(id) ? [5, 25] : [0, 0]);
const anthropicSonnet = () => ({ direct: SONNET, openrouter: null });
async function refresh() { return { ok: true, engine: true }; }
const roster = () => [];
const byId = () => null;

module.exports = { writer, checker, backupChecker, verifier, pipelineOf, refresh, roster, byId, AGENTS, assignment, one, options, choose, priceOf, ranked, anthropicSonnet, PROMPT_VERSION };
