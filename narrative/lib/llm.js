// LLM gateway (spec 7.6, 7.10 stage 1). One door for every model call: routes to
// OpenRouter or Anthropic, pins providers, temperature 0, schema-locked JSON with
// one validation retry, logs tokens and cost per run, and enforces the per-run
// ceiling. With no key configured the engine runs in extractive mode and never
// calls a model.
import { charge } from './ledger.js';
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { getSetting, q, now } from './db.js';

export const MODELS = {
  writer:  { id: 'deepseek/deepseek-v4-flash', name: 'DeepSeek V4 Flash', via: 'openrouter', in: 0.14, out: 0.28 },
  checker: { id: 'openai/gpt-oss-120b', name: 'GPT-OSS 120B', via: 'openrouter', in: 0.05, out: 0.24, provider: { sort: 'throughput' }, reasoning: { effort: 'low' } },
  alt:     { id: 'google/gemini-2.5-flash-lite', name: 'Gemini 2.5 Flash-Lite', via: 'openrouter', in: 0.10, out: 0.40, anyQuant: true },
  // The accuracy auditor: a third model family, so it does not share the two readers' habits; reads Tamil, Hindi and the other Indian languages well.
  auditor: { id: 'google/gemini-2.5-flash', name: 'Gemini 2.5 Flash', via: 'openrouter', in: 0.30, out: 2.50, anyQuant: true },
  escalate:{ id: 'claude-haiku-4-5', name: 'Claude Haiku 4.5', via: 'anthropic', in: 1, out: 5 },
};
export const OPENROUTER_FEE = 0.055;
export const RUN_CEILING_USD = 0.005;

let shared = { at: 0, data: {} };
function sharedStore() {
  if (now() - shared.at > 60000) {
    try { shared = { at: now(), data: JSON.parse(readFileSync(homedir() + '/.config/fourdm/connectors.json', 'utf8')) }; }
    catch { shared = { at: now(), data: {} }; }
  }
  return shared.data;
}
// Precedence: this app's Settings → shared fourdm store → environment.
export function cred(name) {
  const local = getSetting('cred:' + name);
  if (local) return local;
  const s = sharedStore()[name]; if (s) return s;
  return process.env[name.toUpperCase()] || '';
}
export const hasLLM = () => !!(cred('openrouter_key') || cred('anthropic_key'));

const cost = (m, tin, tout) => ((tin * m.in + tout * m.out) / 1e6) * (m.via === 'openrouter' ? 1 + OPENROUTER_FEE : 1);

export function record(runId, m, tin, tout) {
  const c = cost(m, tin, tout);
  charge('model', m.name, { units: tin + tout, cost: c });
  if (runId) q('UPDATE runs SET cost=cost+?, tokens_in=tokens_in+?, tokens_out=tokens_out+?, model=? WHERE id=?').run(c, tin, tout, m.name, runId);
  return c;
}

async function callOpenRouter(m, messages, { schema, maxTokens = 900 }) {
  const key = cred('openrouter_key'); if (!key) throw new Error('OpenRouter key not set');
  const body = {
    model: m.id, messages, temperature: 0, max_tokens: maxTokens,
    // Any provider that supports the schema and serves fp8 or better; falling back between them keeps one provider's outage
    // (or a retired route, as 'exacto' was in November 2026) from silently switching a role off.
    // Open-weight models are pinned to full-precision hosts; Google's own endpoints list no quantization, so the pin would match none.
    provider: { ...(m.provider || {}), allow_fallbacks: true, require_parameters: true, ...(m.anyQuant ? {} : { quantizations: ['fp8', 'bf16', 'fp16'] }) },
  };
  if (m.reasoning) body.reasoning = m.reasoning;
  if (schema) body.response_format = { type: 'json_schema', json_schema: { name: 'out', strict: true, schema } };
  const r = await fetch('https://openrouter.ai/api/v1/chat/completions', {
    method: 'POST', headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json', 'X-Title': 'DigiMarks', 'HTTP-Referer': 'https://fourdm.com' },
    body: JSON.stringify(body), signal: AbortSignal.timeout(45000),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error?.message || 'OpenRouter HTTP ' + r.status);
  return { text: j.choices?.[0]?.message?.content || '', tin: j.usage?.prompt_tokens || 0, tout: j.usage?.completion_tokens || 0 };
}

async function callAnthropic(m, messages, { maxTokens = 900 }) {
  const key = cred('anthropic_key'); if (!key) throw new Error('Anthropic key not set');
  const system = messages.filter((x) => x.role === 'system').map((x) => x.content).join('\n\n');
  const r = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST', headers: { 'x-api-key': key, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
    body: JSON.stringify({ model: m.id, system, max_tokens: maxTokens, temperature: 0, messages: messages.filter((x) => x.role !== 'system') }),
    signal: AbortSignal.timeout(Math.max(45000, maxTokens * 25)),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error?.message || 'Anthropic HTTP ' + r.status);
  if (j.stop_reason === 'max_tokens') throw new Error('the answer was cut off at the token limit');
  return { text: j.content?.map((c) => c.text || '').join('') || '', tin: j.usage?.input_tokens || 0, tout: j.usage?.output_tokens || 0 };
}

function parseJSON(text) {
  const t = text.trim().replace(/^```(?:json)?\s*|\s*```$/g, '');
  try { return JSON.parse(t); } catch {}
  const m = t.match(/\{[\s\S]*\}/); if (m) return JSON.parse(m[0]);
  throw new Error('not JSON');
}

// role: 'writer' | 'checker' | 'escalate'. Falls back to Anthropic Haiku when only
// an Anthropic key exists, so one key is enough to run the model path.
export async function complete(role, messages, { schema, validate, maxTokens, runId, budget } = {}) {
  let m = MODELS[role];
  if (m.via === 'openrouter' && !cred('openrouter_key') && cred('anthropic_key')) m = MODELS.escalate;
  if (m.via === 'anthropic' && !cred('anthropic_key') && cred('openrouter_key')) m = MODELS.alt;
  const call = m.via === 'openrouter' ? callOpenRouter : callAnthropic;
  let spent = 0; let msgs = messages;
  for (let attempt = 0; attempt < 2; attempt++) {
    const r = await call(m, msgs, { schema, maxTokens });
    spent += record(runId, m, r.tin, r.tout);
    if (budget && spent > budget) throw new Error(`per-run ceiling reached ($${spent.toFixed(4)})`);
    if (!schema) return { text: r.text, cost: spent, model: m.name };
    try {
      const out = parseJSON(r.text); const err = validate ? validate(out) : null;
      if (!err) return { json: out, cost: spent, model: m.name };
      throw new Error(err);
    } catch (e) {
      msgs = [...messages, { role: 'assistant', content: r.text.slice(0, 4000) }, { role: 'user', content: `That output failed validation: ${e.message}. Return only valid JSON matching the schema.` }];
    }
  }
  throw new Error('schema validation failed twice');
}
