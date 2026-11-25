// OpenRouter layer. The models READ pictures and DECIDE placement; they never draw.
// Every number they return is clamped and sanity-checked in code before the
// compositor uses it, and a code-only default placement is used when there is no
// key or the model fails, so a grab is never left without a composite.
const fs = require('fs');
const path = require('path');

const DEFAULT_MODELS = {
  vision: 'qwen/qwen3.5-397b-a17b',      // open-weight VL, strong at locating things in a frame
  vision_fallback: 'google/gemini-3.5-flash', // different lab, used when the first fails
};

let cfg = { key: () => '', model: k => DEFAULT_MODELS[k], onUsage: () => {} };
function configure(c) { cfg = { ...cfg, ...c }; }
function hasKey() { return !!cfg.key(); }

async function chat({ model, system, content, maxTokens = 1500, temperature = 0.1, timeoutMs = 90000, reasoning = { enabled: false } }) {
  const key = cfg.key();
  if (!key) throw new Error('No OpenRouter key — add one in Settings.');
  const messages = [...(system ? [{ role: 'system', content: system }] : []), { role: 'user', content }];
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), timeoutMs);
  const t0 = Date.now();
  try {
    const r = await fetch('https://openrouter.ai/api/v1/chat/completions', {
      method: 'POST', signal: ctl.signal,
      headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json', 'HTTP-Referer': 'http://localhost:4980', 'X-Title': 'tvgrab+' },
      // Perception calls run with reasoning OFF: reasoning models otherwise spend
      // the whole budget thinking and return nothing (measured in Golu).
      body: JSON.stringify({ model, messages, max_tokens: maxTokens, temperature, reasoning, usage: { include: true }, provider: { sort: 'throughput' } }),
    });
    const body = await r.json().catch(() => ({}));
    const msg = (body.error && body.error.message) || '';
    if (/reasoning is mandatory/i.test(msg) && reasoning && reasoning.enabled === false) {
      clearTimeout(t);
      return chat({ model, system, content, maxTokens: Math.max(maxTokens, 6000), temperature, timeoutMs, reasoning: { effort: 'low' } });
    }
    if (!r.ok || body.error) throw new Error(`${model}: ${msg || 'HTTP ' + r.status}`);
    const choice = body.choices?.[0] || {};
    const out = choice.message?.content || '';
    if (!out.trim() && choice.finish_reason === 'length') throw new Error(`${model} used its whole ${maxTokens}-token budget thinking`);
    cfg.onUsage({ model, cost: body.usage?.cost || 0, tokens_in: body.usage?.prompt_tokens || 0, tokens_out: body.usage?.completion_tokens || 0, ms: Date.now() - t0 });
    return parseJSON(out, model);
  } finally { clearTimeout(t); }
}

function parseJSON(s, model) {
  const t = String(s).replace(/^```(?:json)?/m, '').replace(/```\s*$/m, '');
  const a = t.indexOf('{'), b = t.lastIndexOf('}');
  if (a < 0 || b < a) throw new Error(`${model} returned no JSON`);
  return JSON.parse(t.slice(a, b + 1));
}

// Try the primary model, then the fallback from another lab.
async function look(args) {
  try { return { ...(await chat({ ...args, model: cfg.model('vision') })), _model: cfg.model('vision') }; }
  catch (e1) {
    try { return { ...(await chat({ ...args, model: cfg.model('vision_fallback') })), _model: cfg.model('vision_fallback'), _fallback: e1.message }; }
    catch (e2) { throw new Error(`${e1.message} | ${e2.message}`); }
  }
}

const dataUrl = p => `data:image/${/\.png$/i.test(p) ? 'png' : 'jpeg'};base64,${fs.readFileSync(p).toString('base64')}`;
const img = p => ({ type: 'image_url', image_url: { url: dataUrl(p) } });
const txt = text => ({ type: 'text', text });

const EYE = 'You are a broadcast graphics operator at an Indian TV channel. You look at frames exactly as aired and report only what is visible. Coordinates are fractions of the frame: x from 0 (left) to 1 (right), y from 0 (top) to 1 (bottom). Reply with JSON only.';

// ---- a creative, once, when uploaded ---------------------------------------
async function describeCreative(kind, file, needWindow) {
  const ask = kind === 'lband'
    ? `This is an L-band (squeeze-back) advertising creative for TV: artwork that wraps around a reduced TV picture.
${needWindow ? 'Find the rectangle where the TV programme picture is meant to go (the empty, plain, placeholder or transparent area — usually top-left or top-right, roughly 16:9).' : 'The video window is already known.'}
Return JSON: {"brand": string, "message": main message in under 12 words, "theme": 3-6 words (e.g. "festive sale, gold, family"), "colours": [up to 3 hex], ${needWindow ? '"window": {"x":0-1,"y":0-1,"w":0-1,"h":0-1}, "window_confidence": 0-1, ' : ''}"fits": what kind of programme it suits in under 10 words}`
    : `This is an Aston band (lower-third strip) advertising creative for TV, laid over the programme picture.
Return JSON: {"brand": string, "message": main message in under 12 words, "theme": 3-6 words, "colours": [up to 3 hex], "fits": what kind of programme it suits in under 10 words}`;
  return look({ system: EYE, content: [img(file), txt(ask)], maxTokens: 900 });
}

// ---- a grab: what is on screen, and where can a creative go -----------------
async function planPlacement(preview, kinds, creatives) {
  const list = c => c.map(x => `- id ${x.id}: ${x.describe ? `${x.describe.message || ''} (${x.describe.theme || ''}; suits ${x.describe.fits || 'anything'})` : x.name}`).join('\n') || '- (none)';
  const lb = creatives.filter(c => c.kind === 'lband'), as = creatives.filter(c => c.kind === 'aston');
  const ask = `This frame was just captured off-air from a TV channel. A brand creative will be placed on it as: ${kinds.join(' and ')}.
Read the frame like a graphics operator:
1. What is on screen, and what kind of content it is.
2. The channel's OWN on-screen graphics: bottom ticker/scroll (top edge y), any lower-third name strap or headline band (top and bottom y), and the corner holding the channel logo.
3. The main subject (faces, the speaker, the ball, the key action) as a box.
${kinds.includes('aston') ? `4. ASTON: where a horizontal strip can sit WITHOUT covering faces, the main subject, the channel's headline text, or its ticker. Normally it sits just above the channel's own ticker/headline band, in the lower third. Give the strip's TOP edge y, its alignment and its width as a fraction of the frame (0.45-0.95).` : ''}
${kinds.includes('lband') ? `5. L-BAND: the picture will be squeezed into a window; if any cropping is needed, which point must stay in view (the subject's centre).` : ''}
6. Is this a good moment for an ad at all? Not good: black or blank frame, a transition, a channel promo/ad break already running, breaking-news alert full screen.
Creatives available:
L-band:
${list(lb)}
Aston:
${list(as)}
Pick the creative id that best fits this content for each kind (or null if none uploaded).
Return JSON: {"scene": one sentence, "content_type": "news|debate|sports|entertainment|music|kids|devotional|ad_break|other",
"graphics": {"ticker": {"present": bool, "top": y}, "lower_third": {"present": bool, "top": y, "bottom": y}, "logo_corner": "tl|tr|bl|br|none"},
"subject": {"x0":0-1,"y0":0-1,"x1":0-1,"y1":0-1},
"aston": {"top": y, "align": "left|center|right", "width": 0.45-0.95, "why": short},
"lband_focus": {"x": 0-1, "y": 0-1},
"on_air_ok": bool, "why_not": "" or short reason,
"pick": {"lband": id or null, "aston": id or null}, "pick_why": short}`;
  return look({ system: EYE, content: [img(preview), txt(ask)], maxTokens: 1400 });
}

// ---- code-side guards ---------------------------------------------------------
const clamp = (v, lo, hi, d) => { const n = Number(v); return Number.isFinite(n) ? Math.max(lo, Math.min(hi, n)) : d; };

// Turn the model's read into a safe Aston box. stripH = strip height as a frame
// fraction at the chosen width. The strip must not cover the channel's ticker or
// headline band, and must not sit on the subject's face area if it can avoid it.
function astonBox(plan, stripAspect) {
  const p = plan || {};
  const a = p.aston || {};
  const w = clamp(a.width, 0.45, 0.95, 0.9);
  const h = Math.min(0.4, (w * 1920 / stripAspect) / 1080);
  let y = clamp(a.top, 0.03, 0.97 - h, 0.97 - h - 0.1);
  const g = p.graphics || {};
  const floor = Math.min(
    g.ticker?.present ? clamp(g.ticker.top, 0.5, 1, 1) : 1,
    g.lower_third?.present ? clamp(g.lower_third.top, 0.4, 1, 1) : 1,
  ) - 0.012;
  const notes = [];
  if (y + h > floor && floor - h >= 0.4) { y = floor - h; notes.push('raised above the channel graphics'); }
  const s = p.subject;
  if (s && Number.isFinite(+s.y0) && Number.isFinite(+s.y1)) {
    const face = { y0: +s.y0, y1: +s.y0 + (+s.y1 - +s.y0) * 0.45 }; // the upper part of the subject is the face/head
    const overlap = Math.max(0, Math.min(y + h, face.y1) - Math.max(y, face.y0));
    if (overlap > 0.02 && face.y1 + 0.01 + h <= floor) { y = face.y1 + 0.01; notes.push('moved off the subject\'s face'); }
  }
  y = Math.max(0.03, Math.min(0.97 - h, y));
  const align = ['left', 'center', 'right'].includes(a.align) ? a.align : 'center';
  return { y, w, align, notes };
}

function lbandFocus(plan) {
  const f = (plan && plan.lband_focus) || {};
  return { x: clamp(f.x, 0, 1, 0.5), y: clamp(f.y, 0, 1, 0.4) };
}

function sanitiseWindow(w) {
  if (!w) return null;
  const x = clamp(w.x, 0, 0.9, null), y = clamp(w.y, 0, 0.9, null), ww = clamp(w.w, 0.2, 1, null), hh = clamp(w.h, 0.2, 1, null);
  if ([x, y, ww, hh].some(v => v == null)) return null;
  return { x, y, w: Math.min(ww, 1 - x), h: Math.min(hh, 1 - y) };
}

module.exports = { DEFAULT_MODELS, configure, hasKey, chat, describeCreative, planPlacement, astonBox, lbandFocus, sanitiseWindow };
