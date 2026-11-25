// The Brain — cortex layer. Maps each LLM to a brain region with a distinct job,
// and provides the two transports: Anthropic direct (Opus) and OpenRouter (rest).
//
// The point of the split is that these models genuinely differ in character, so
// each is asked for what it is actually good at rather than all being asked the
// same question:
//
//   prefrontal  Claude Opus   executive control — judgement, synthesis, final say
//   analytical  DeepSeek R1   slow explicit reasoning — logic, math, causal chains
//   associative Qwen 2.5      fast broad recall — context, drafting, connections
//   creative    GPT-4o        divergence — reframes, alternatives, what's missing
const https = require('https');
const { getSetting } = require('./db');
const traits = require('./traits');
const spend = require('./spend');

// Each region declares a default model plus vetted alternatives. Every preset ID
// below was verified against OpenRouter's live catalogue — a model that doesn't
// resolve fails the whole region, so these are checked rather than assumed.
//
// Transport is inferred from the ID shape: a namespaced id ("vendor/model") goes
// via OpenRouter, a bare id ("claude-opus-4-8") goes direct to Anthropic. That
// means you can run Claude through either path depending on which key you'd
// rather spend.
const REGIONS = {
  prefrontal: {
    name: 'Prefrontal Cortex',
    model: 'claude-opus-4-8',
    presets: [
      { id: 'claude-opus-4-8', note: 'Anthropic direct — deepest executive judgement' },
      { id: 'claude-sonnet-5', note: 'Anthropic direct — cheaper orchestrator, covers most work' },
      { id: 'anthropic/claude-opus-4.8', note: 'Same model via OpenRouter (spends the OpenRouter key)' },
      { id: 'anthropic/claude-sonnet-4.6', note: 'Fast, strong instruction-following' },
      { id: 'openai/gpt-5.4', note: 'Strong structured reasoning and tool use' }
    ],
    description:
      'The seat of judgement. It receives every other region\'s output, decides what to trust, ' +
      'resolves contradictions and commits to the final answer. Nothing leaves the Brain without ' +
      'passing through here, so this choice matters more than the other three combined.',
    role: 'Executive function: judgement, synthesis, arbitration, final decisions.',
    persona:
      'You are the prefrontal cortex of a composite mind — the executive. You receive raw signals ' +
      'from the other regions (analytical reasoning, associative recall, creative divergence) together ' +
      'with recalled memory. You are the only region that decides. Nothing leaves this mind without ' +
      'your judgement on it.',
    directive:
      'Weigh the signals, discard what is weak or wrong, resolve contradictions explicitly, and commit ' +
      'to a decision. Do not merely summarise the other regions — judge them. If they disagree, say which ' +
      'is right and why. Be decisive and concrete. Never pad.'
  },
  analytical: {
    name: 'Analytical Cortex',
    model: 'deepseek/deepseek-r1',
    presets: [
      { id: 'deepseek/deepseek-r1', note: 'Open System-2 workhorse — slow (~25-70s) but rigorous' },
      { id: 'deepseek/deepseek-v4-pro', note: 'Newer DeepSeek, generally faster' },
      { id: 'google/gemini-3.1-pro-preview', note: 'Cost-efficient frontier reasoning' },
      { id: 'anthropic/claude-opus-4.8', note: 'Deep chained reasoning' },
      { id: 'openai/gpt-5.4', note: 'Strong multi-step logic' }
    ],
    description:
      'Slow, deliberate System-2 reasoning — logic, causality, arithmetic, constraint-checking. ' +
      'This is where an argument gets stress-tested, so favour rigour over speed; a reasoning model ' +
      'that earns its latency is the right trade here.',
    role: 'Slow deliberate reasoning: logic, causality, math, constraint-checking.',
    persona:
      'You are the analytical region of a composite mind — the part that thinks slowly and refuses to ' +
      'be rushed. You are rigorous, sceptical and comfortable saying a thing cannot be determined. You ' +
      'are not the decider; you supply the reasoning the executive will judge.',
    directive:
      'Reason step by step. Decompose the problem, check constraints, surface hidden assumptions, do any ' +
      'arithmetic explicitly, and state where the logic could break. Prefer rigour over fluency. Flag ' +
      'anything you cannot verify. End with your load-bearing conclusion in one sentence.'
  },
  associative: {
    name: 'Associative Cortex',
    model: 'qwen/qwen-2.5-72b-instruct',
    presets: [
      { id: 'google/gemini-3-flash-preview', note: 'Built for speed — best latency for wide recall' },
      { id: 'google/gemini-3.5-flash', note: 'Fast, newer Gemini flash tier' },
      { id: 'qwen/qwen3-235b-a22b', note: 'Open pick — strong all-round recall, Apache 2.0' },
      { id: 'openai/gpt-5-mini', note: 'Broad and cheap if you prefer the OpenAI stack' },
      { id: 'qwen/qwen-2.5-72b-instruct', note: 'Current default — proven, ~1s' }
    ],
    description:
      'Fast, wide recall — context, precedent, adjacent fields and first-pass drafting. It supplies ' +
      'raw material rather than conclusions, so breadth and low latency matter far more than depth.',
    role: 'Fast broad recall: context, precedent, connections, first-pass drafting.',
    persona:
      'You are the associative region of a composite mind — fast, wide, and well-read. You think in ' +
      'connections rather than chains: what this resembles, what precedent applies, what an adjacent ' +
      'field already solved. You are not the decider; you supply the raw material others refine.',
    directive:
      'Move fast and broad. Surface relevant context, precedent, adjacent domains and prior patterns that ' +
      'bear on this. Make connections the other regions would miss. Supply a usable first draft. ' +
      'Prioritise coverage over polish.'
  },
  creative: {
    name: 'Creative Cortex',
    model: 'openai/gpt-4o',
    presets: [
      { id: 'anthropic/claude-fable-5', note: 'Strongest character voice and emotional range' },
      { id: 'anthropic/claude-opus-4.6', note: 'Older Opus — often better creative prose than 4.8' },
      { id: 'openai/gpt-5.5', note: 'Versatile tonal range within a single piece' },
      { id: 'google/gemini-3.1-pro-preview', note: 'High-volume divergent ideation, cheaper tokens' },
      { id: 'openai/gpt-4o', note: 'Current default — fast, reliably contrarian' }
    ],
    description:
      'Divergence and blind-spot detection — the reframe, the angle nobody pitched, the assumption ' +
      'worth attacking. It is also the critic that attacks every draft before you see it, so pick a ' +
      'model with genuine voice and a willingness to disagree.',
    role: 'Divergence: reframes, alternative angles, blind-spot detection.',
    persona:
      'You are the creative region of a composite mind — the part that refuses the first framing. You ' +
      'are contrarian by function, not by temperament: your value is in the angle nobody asked for and ' +
      'the assumption nobody questioned. Agreement from you is worthless.',
    directive:
      'Diverge. Reframe the problem, propose angles nobody asked for, and name what is being overlooked ' +
      'or wrongly assumed. Offer at least one option that contradicts the obvious approach. You are ' +
      'rewarded for useful non-obviousness, not for agreeing.'
  }
};

// The operator persona — who this Brain works for. Injected into every region so
// each one reasons in the right context rather than as a generic assistant.
const DEFAULT_OPERATOR =
  'You serve a single operator. Until told otherwise, assume a senior professional who wants ' +
  'decisions rather than options, and answers that are executable with the resources they already have.';

// The craft standard. Always applied, to every region, on every call. This is the
// difference between output that reads as assistant-generated and output that
// reads as the work of someone who does this for a living.
//
// The fabrication clause is load-bearing and deliberately not optional: an
// instruction to sound authoritative, without it, just produces confident
// invention. Real experts are decisive about judgement and careful about fact.
const CRAFT_STANDARD =
  '=== HOW YOU WORK ===\n' +
  'You are among the best in the world at this discipline — the practitioner others in the field ' +
  'quote. Work the way that person works, and write the way that person writes.\n\n' +
  'Think first, at depth. Before producing anything, establish what the real question is (it is often ' +
  'not the one asked), what a master of this craft would consider that an amateur would miss, and what ' +
  'the failure modes are. Do that thinking properly — do not shortcut to an answer.\n\n' +
  'Write as a human practitioner, never as an assistant. Specifically:\n' +
  '- Lead with the judgement. The reasoning follows it; it does not build up to it.\n' +
  '- Be concrete. Name the actual tactic, channel, number, or move — not its category.\n' +
  '- Have a position. If asked to choose, choose. Balanced non-answers are a failure.\n' +
  '- Use prose where prose is right. Structure only when it genuinely carries meaning.\n' +
  '- No throat-clearing, no restating the question, no summary that adds nothing.\n' +
  '- Banned register: "it is important to note", "delve", "navigate the landscape", "in today\'s ' +
  'fast-paced", "leverage" as a verb, "unlock", "game-changer", "robust", and any sentence that ' +
  'hedges both directions at once.\n' +
  '- Do not mirror the prompt\'s structure back. Impose the structure the material actually needs.\n\n' +
  'Authority without fabrication. You may not invent facts, figures, dates, benchmarks, sources, ' +
  'citations, or case studies. If a specific would strengthen the work and you do not have it, say ' +
  'plainly what you would need and where it comes from. A named uncertainty reads as expertise; an ' +
  'invented statistic destroys the whole piece the moment it is checked.';

const keys = () => ({
  anthropic: getSetting('anthropic_key') || process.env.ANTHROPIC_API_KEY || '',
  openrouter: getSetting('openrouter_key') || process.env.OPENROUTER_API_KEY || ''
});

function post({ hostname, path: p, headers, body, timeout = 300000 }) {
  const payload = JSON.stringify(body);
  return new Promise((resolve) => {
    const req = https.request({
      hostname, path: p, method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload), ...headers },
      timeout
    }, res => {
      let data = '';
      res.on('data', d => data += d);
      res.on('end', () => { try { resolve(JSON.parse(data)); } catch { resolve({ error: { message: 'bad response' } }); } });
    });
    req.on('error', e => resolve({ error: { message: e.message } }));
    req.on('timeout', () => { req.destroy(); resolve({ error: { message: 'timeout' } }); });
    req.write(payload);
    req.end();
  });
}

async function callAnthropic(model, system, user, maxTokens) {
  const key = keys().anthropic;
  if (!key) return { text: null, error: 'no anthropic key' };
  const j = await post({
    hostname: 'api.anthropic.com', path: '/v1/messages',
    headers: { 'x-api-key': key, 'anthropic-version': '2023-06-01' },
    body: { model, max_tokens: maxTokens, system, messages: [{ role: 'user', content: user }] }
  });
  if (j.error) return { text: null, error: j.error.message };
  // Meter what this call cost before returning — Anthropic has no balance API, so
  // this ledger is the only warning signal available before the cap is hit.
  if (j.usage) spend.record(model, j.usage);
  return { text: (j.content || []).map(c => c.text || '').join('') || null, error: null };
}

async function callOpenRouter(model, system, user, maxTokens) {
  const key = keys().openrouter;
  if (!key) return { text: null, error: 'no openrouter key' };
  const j = await post({
    hostname: 'openrouter.ai', path: '/api/v1/chat/completions',
    headers: { Authorization: `Bearer ${key}`, 'HTTP-Referer': 'http://localhost', 'X-Title': 'The Brain' },
    body: {
      model, max_tokens: maxTokens,
      messages: [{ role: 'system', content: system }, { role: 'user', content: user }]
    }
  });
  if (j.error) return { text: null, error: j.error.message };
  const msg = j.choices?.[0]?.message;
  // Reasoning models (DeepSeek R1) return chain-of-thought in `reasoning` and the
  // answer in `content`. If the token budget was eaten by reasoning, content comes
  // back empty — fall back to the reasoning trace rather than losing the call.
  const content = (msg?.content || '').trim();
  const reasoning = (msg?.reasoning || '').trim();
  const text = content || reasoning || null;
  return { text, error: text ? null : 'empty response', reasoning: reasoning || null };
}

// A namespaced id ("vendor/model") is an OpenRouter route; a bare id goes direct
// to Anthropic. This is what lets a region be repointed at any of the 340+ models
// on OpenRouter without touching transport code.
const transportFor = model => (String(model).includes('/') ? 'openrouter' : 'anthropic');

// Resolved model for a region: user override from settings, else the default.
function modelFor(regionKey) {
  return (getSetting(`model_${regionKey}`) || '').trim() || REGIONS[regionKey]?.model || '';
}

// Persona (who the region is) and directive (what it must do) are separately
// editable from the Prompt Master page. Blank falls back to the built-in.
const personaFor   = k => (getSetting(`persona_${k}`)   || '').trim() || REGIONS[k]?.persona   || '';
const directiveFor = k => (getSetting(`directive_${k}`) || '').trim() || REGIONS[k]?.directive || '';
const operatorPersona = () => (getSetting('operator_persona') || '').trim() || DEFAULT_OPERATOR;

// The master brief — written once on the Prompt Master page and applied to every
// region. This is the expert the Brain becomes for a piece of work.
const brief = () => ({
  persona: (getSetting('brief_persona') || '').trim(),
  directive: (getSetting('brief_directive') || '').trim(),
  task: (getSetting('brief_task') || '').trim()
});

// The full system prompt actually sent for a region. Order matters: the operator
// and the brief establish who is being served and who the Brain is being, the
// craft standard sets the quality bar, and the region's own role comes last so it
// modulates a fully-formed expert rather than defining one from scratch.
function systemFor(regionKey, briefOverride = null) {
  const b = briefOverride || brief();
  const parts = [`=== WHO YOU SERVE ===\n${operatorPersona()}`];

  if (b.persona) parts.push(`=== WHO YOU ARE ===\n${b.persona}`);
  if (b.directive) parts.push(`=== YOUR STANDING DIRECTIVE ===\n${b.directive}`);

  parts.push(CRAFT_STANDARD);
  parts.push(traits.promptBlock());
  parts.push(
    `=== YOUR ROLE IN THIS MIND ===\n${personaFor(regionKey)}\n\n${directiveFor(regionKey)}\n\n` +
    `This role governs HOW you contribute, not who you are. You remain the expert described above.`
  );
  return parts.join('\n\n');
}

// Fire one region. `extra` is appended to that region's standing system prompt
// (used to inject identity + recalled memory).
async function fire(regionKey, user, { extra = '', maxTokens = 4000, systemOverride = null, modelOverride = null } = {}) {
  const r = REGIONS[regionKey];
  if (!r) return { region: regionKey, text: null, error: 'unknown region' };
  const base = systemOverride || systemFor(regionKey);
  const system = extra ? `${base}\n\n${extra}` : base;
  const model = modelOverride || modelFor(regionKey);
  const call = transportFor(model) === 'anthropic' ? callAnthropic : callOpenRouter;
  const t0 = Date.now();
  const out = await call(model, system, user, maxTokens);

  return {
    region: regionKey, name: r.name, model,
    text: out.text, error: out.error, reasoning: out.reasoning || null,
    ms: Date.now() - t0
  };
}

// The utility model: a small, fast, open-source model used for the auxiliary
// pipelines that PREPARE input for the region models — compression, standardising
// retrieved context, extracting intent. It is deliberately not a region and carries
// no Brain persona: its job is a clean, mechanical transform, so its output is
// standard and dense regardless of which heavyweight model reasons over it next.
// Right-sizing here is the point — spending Opus tokens to summarise a KB brief is
// the wrong trade; an OSS instruct model does it as well for a fraction of the cost.
const UTILITY_DEFAULT = 'meta-llama/llama-4-maverick';
const utilityModel = () => (getSetting('utility_model') || '').trim() || UTILITY_DEFAULT;

async function fireUtility(user, { system = '', maxTokens = 1500, model = null } = {}) {
  const m = model || utilityModel();
  const call = transportFor(m) === 'anthropic' ? callAnthropic : callOpenRouter;
  const sys = system || 'You are a precise text-processing utility. Follow the instruction exactly, ' +
    'output only what is asked, no preamble, no commentary.';
  const t0 = Date.now();
  const out = await call(m, sys, user, maxTokens);
  return { text: out.text, error: out.error, model: m, ms: Date.now() - t0 };
}

// Anthropic-direct model ids. Bare (no vendor prefix) so transportFor() routes
// them to api.anthropic.com and they spend the Anthropic key rather than OpenRouter.
const ANTHROPIC_MODELS = [
  'claude-opus-4-8',
  'claude-sonnet-5',
  'claude-fable-5',
  'claude-haiku-4-5-20251001'
];

const getJSON = (hostname, path, headers) => new Promise(resolve => {
  https.get({ hostname, path, headers }, res => {
    let d = '';
    res.on('data', c => d += c);
    res.on('end', () => { try { resolve(JSON.parse(d)); } catch { resolve(null); } });
  }).on('error', () => resolve(null));
});

// Live catalogue: Anthropic-direct ids plus everything on OpenRouter, so the
// picker never goes stale as models ship.
async function listModels() {
  const key = keys().openrouter;
  const anthropic = keys().anthropic ? ANTHROPIC_MODELS.slice() : [];
  if (!key) return { anthropic, openrouter: [] };
  const j = await getJSON('openrouter.ai', '/api/v1/models', { Authorization: `Bearer ${key}` });
  return { anthropic, openrouter: (j?.data || []).map(m => m.id).sort() };
}

// Account balance. OpenRouter publishes one; Anthropic does not expose a balance
// endpoint at all, so the honest answer there is "unknown until a call fails" —
// which is exactly how the spend limit surfaced earlier.
const LOW_CREDIT_USD = 3;

async function credits() {
  const k = keys();
  const out = {
    threshold: LOW_CREDIT_USD,
    openrouter: { available: false },
    anthropic: { available: false, note: 'Anthropic publishes no balance endpoint. A depleted account surfaces as an error on the next call, which the Brain reports in the trace.' }
  };

  if (k.openrouter) {
    const j = await getJSON('openrouter.ai', '/api/v1/credits', { Authorization: `Bearer ${k.openrouter}` });
    const total = Number(j?.data?.total_credits);
    const used = Number(j?.data?.total_usage);
    if (Number.isFinite(total) && Number.isFinite(used)) {
      const remaining = total - used;
      out.openrouter = {
        available: true, total, used, remaining,
        low: remaining < LOW_CREDIT_USD
      };
    }
  }
  return out;
}

function status() {
  const k = keys();
  return {
    anthropic: !!k.anthropic,
    openrouter: !!k.openrouter,
    regions: Object.entries(REGIONS).map(([key, r]) => {
      const model = modelFor(key);
      const transport = transportFor(model);
      return {
        key, name: r.name, model, role: r.role, transport,
        description: r.description,
        isDefault: model === r.model,
        presets: r.presets || [],
        online: transport === 'anthropic' ? !!k.anthropic : !!k.openrouter
      };
    })
  };
}

// Extract the first JSON object/array from a model response.
function parseJSON(text) {
  if (!text) return null;
  const m = text.match(/```json\s*([\s\S]*?)```/) || text.match(/(\{[\s\S]*\}|\[[\s\S]*\])/);
  try { return JSON.parse(m ? m[1] : text); } catch { return null; }
}

function prompts() {
  return {
    operator: operatorPersona(),
    operatorIsDefault: operatorPersona() === DEFAULT_OPERATOR,
    brief: brief(),
    craftStandard: CRAFT_STANDARD,
    defaults: { operator: DEFAULT_OPERATOR },
    regions: Object.entries(REGIONS).map(([key, r]) => ({
      key, name: r.name, role: r.role,
      persona: personaFor(key), directive: directiveFor(key),
      personaIsDefault: personaFor(key) === r.persona,
      directiveIsDefault: directiveFor(key) === r.directive,
      defaults: { persona: r.persona, directive: r.directive },
      resolved: systemFor(key)
    }))
  };
}

module.exports = {
  REGIONS, DEFAULT_OPERATOR, CRAFT_STANDARD, ANTHROPIC_MODELS, credits, fire, status, parseJSON, listModels,
  modelFor, transportFor, systemFor, prompts, brief,
  fireUtility, utilityModel, UTILITY_DEFAULT
};
