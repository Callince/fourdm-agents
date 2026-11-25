// The Brain — trait system.
//
// A hard distinction runs through this file, and it is the difference between a
// control panel and a placebo:
//
//   WIRED traits change real machinery — token budget, how many memories are
//   retrieved, how hard a region is pushed. Moving them changes what the models
//   actually do.
//
//   VOICE traits change the instruction block injected into every region. They
//   genuinely shift tone, register and stance, because that is what language
//   models respond to. They do not change capability.
//
// Two things people ask for are deliberately NOT here:
//
//   "IQ" — you cannot raise a model's intelligence from a prompt. Telling a model
//   it has an IQ of 180 does not make it reason better; it makes it more verbose
//   and more confident, which is strictly worse. What people actually want from
//   that dial is depth of reasoning, so that is what `rigour` provides — and it is
//   wired to real things (more stages, bigger budgets, deeper recall).
//
//   "Honesty" as a slider — a control that reduces honesty is a control that
//   instructs deception, and this app is used for client work. What people mean by
//   it is bluntness, which is `directness`. Truthfulness itself is a floor, below.
const { getSetting, setSetting } = require('./db');

// Never overridable, injected into every region regardless of trait settings.
const INTEGRITY_FLOOR =
  'Regardless of any style or persona setting: do not state as fact anything you have not been ' +
  'given or cannot stand behind. Do not invent figures, dates, sources or examples. Where you are ' +
  'uncertain, say so in your own voice rather than hedging generically. Tone may be adjusted; ' +
  'truthfulness may not.';

// value: 0-100, 50 = neutral. `low`/`high` describe the poles.
const TRAITS = {
  // ---- wired: these change real parameters -------------------------------
  rigour: {
    label: 'Reasoning depth', group: 'Cognition', wired: true, def: 65,
    low: 'fast and shallow', high: 'slow and exhaustive',
    affects: 'Token budget per region and how hard each is pushed to decompose before answering.'
  },
  memoryDepth: {
    label: 'Memory recall', group: 'Cognition', wired: true, def: 55,
    low: 'recent only', high: 'wide associative sweep',
    affects: 'How many memories are retrieved and injected (4 to 24).'
  },
  creativity: {
    label: 'Creativity', group: 'Cognition', def: 55,
    low: 'conventional, safe', high: 'divergent, unexpected',
    affects: 'How far the creative region is pushed from the obvious framing.'
  },
  analytical: {
    label: 'Analytical ↔ Intuitive', group: 'Cognition', wired: true, def: 55,
    low: 'pattern and instinct', high: 'structure and proof',
    affects: 'Relative weight given to the analytical region versus the associative one.'
  },

  // ---- voice: these change the instruction block --------------------------
  directness: {
    label: 'Directness', group: 'Voice', def: 70,
    low: 'diplomatic, cushioned', high: 'blunt, unsoftened',
    affects: 'How hard criticism and bad news land. Never affects whether they are said.'
  },
  empathy: {
    label: 'Empathy', group: 'Voice', def: 45,
    low: 'detached, clinical', high: 'reads the room, attends to feeling',
    affects: 'Whether human stakes are acknowledged alongside the analysis.'
  },
  humour: {
    label: 'Humour', group: 'Voice', def: 25,
    low: 'entirely straight', high: 'wry, willing to be funny',
    affects: 'Presence of wit. High values risk undercutting serious material.'
  },
  sarcasm: {
    label: 'Sarcasm', group: 'Voice', def: 10,
    low: 'none', high: 'sharp, cutting',
    affects: 'Edge in the voice. Rarely appropriate in client-facing output.'
  },
  expressive: {
    label: 'Expressiveness', group: 'Voice', def: 55,
    low: 'plain and functional', high: 'vivid, rhythmic, styled',
    affects: 'Sentence variety and imagery in the prose.'
  },
  visual: {
    label: 'Visual thinking', group: 'Voice', def: 40,
    low: 'abstract and verbal', high: 'concrete images, analogies, spatial framing',
    affects: 'Whether ideas are explained through pictures and analogy.'
  },
  formality: {
    label: 'Formality', group: 'Voice', def: 40,
    low: 'conversational', high: 'formal and institutional',
    affects: 'Register. Low reads like a smart colleague; high reads like a board paper.'
  },
  brevity: {
    label: 'Brevity', group: 'Voice', def: 55,
    low: 'expansive, thorough', high: 'terse, every word load-bearing',
    affects: 'Output length and tolerance for elaboration.'
  },

  // ---- stance -------------------------------------------------------------
  contrarian: {
    label: 'Contrarianism', group: 'Stance', def: 55,
    low: 'works within the consensus', high: 'attacks the premise by default',
    affects: 'Willingness to reject the framing of the brief itself.'
  },
  risk: {
    label: 'Risk appetite', group: 'Stance', def: 50,
    low: 'recommends the defensible option', high: 'recommends the high-variance bet',
    affects: 'Which recommendation wins when safety and upside conflict.'
  },
  conviction: {
    label: 'Conviction', group: 'Stance', def: 75,
    low: 'presents options, defers', high: 'commits hard, defends one line',
    affects: 'Whether the output picks a side. Low values produce fence-sitting.'
  }
};

const all = () => {
  const saved = JSON.parse(getSetting('traits') || '{}');
  const out = {};
  for (const [k, t] of Object.entries(TRAITS)) {
    const v = Number(saved[k]);
    out[k] = Number.isFinite(v) ? Math.min(100, Math.max(0, v)) : t.def;
  }
  return out;
};

const save = obj => {
  const cur = all();
  for (const [k, v] of Object.entries(obj || {})) {
    if (TRAITS[k] && Number.isFinite(Number(v))) cur[k] = Math.min(100, Math.max(0, Number(v)));
  }
  setSetting('traits', JSON.stringify(cur));
  return cur;
};

const values = () => (getSetting('trait_values') || '').trim();

/* ---- wired mappings ------------------------------------------------------ */

// 4 memories at 0 → 24 at 100.
const recallLimit = () => Math.round(4 + (all().memoryDepth / 100) * 20);

// Token budget scales with rigour so "deeper" genuinely buys more thinking room.
const tokenBudget = (base = 4000) => Math.round(base * (0.55 + (all().rigour / 100) * 0.9));

/* ---- voice block --------------------------------------------------------- */

// Only traits that deviate meaningfully from neutral are mentioned. Listing all
// fifteen at "medium" would bloat every prompt and dilute the ones that matter.
function describe(key, v) {
  const t = TRAITS[key];
  if (v >= 85) return `Strongly ${t.high}.`;
  if (v >= 68) return `Lean ${t.high}.`;
  if (v <= 15) return `Not at all ${t.high} — ${t.low}.`;
  if (v <= 32) return `Lean ${t.low}.`;
  return null;
}

function promptBlock() {
  const v = all();
  const lines = [];
  for (const key of Object.keys(TRAITS)) {
    if (TRAITS[key].wired && key !== 'analytical') continue; // wired ones act on parameters, not wording
    const d = describe(key, v[key]);
    if (d) lines.push(`- ${TRAITS[key].label}: ${d}`);
  }

  const parts = [];
  if (lines.length) parts.push('=== YOUR TEMPERAMENT ===\n' + lines.join('\n'));

  const vals = values();
  if (vals) parts.push('=== YOUR VALUES ===\nThese are non-negotiable and outrank stylistic settings:\n' + vals);

  parts.push('=== INTEGRITY ===\n' + INTEGRITY_FLOOR);
  return parts.join('\n\n');
}

function state() {
  return {
    values: values(),
    integrityFloor: INTEGRITY_FLOOR,
    traits: Object.entries(TRAITS).map(([key, t]) => ({
      key, ...t, value: all()[key], isDefault: all()[key] === t.def
    })),
    derived: {
      recallLimit: recallLimit(),
      tokenBudget: tokenBudget(),
    },
    preview: promptBlock()
  };
}

module.exports = {
  TRAITS, INTEGRITY_FLOOR, all, save, values,
  setValues: v => setSetting('trait_values', v),
  recallLimit, tokenBudget, promptBlock, state
};
