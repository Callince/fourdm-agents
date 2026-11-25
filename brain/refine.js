// The Brain — input standardisation (System-1 pre-processing on an OSS utility model).
//
// The working-memory constraint, made real. A brain does not hold all retrieved
// context raw — it compresses to a few manipulable chunks before reasoning over
// them. Here a small, fast, open-source utility model distils the assembled context
// (recalled memory + research brief + applied lessons) into a dense, standard
// briefing before the heavyweight region models ever see it. Two wins at once:
// the regions reason over high-signal input instead of a wall of raw recall
// (quality), and a smaller prompt is faster to infer (latency).
//
// It is gated by size — short context passes through untouched, so routine work
// pays nothing — and it never touches attached files or live evidence, whose
// specifics must reach the regions verbatim.
'use strict';
const cortex = require('./cortex');

const COMPRESS_MIN = 4000;   // below this there is no bulk worth a utility call

async function standardize(context, question, { onProgress = () => {}, budget = null } = {}) {
  const raw = String(context || '');
  if (raw.length < COMPRESS_MIN) return { context: raw, compressed: false };

  // Scale the output budget with the input: a 5KB context distils fine into ~1.2K
  // tokens, but crushing a 130KB research dump into the same space loses figures
  // that matter. Bounded so it never itself becomes the wall it is meant to remove.
  const outBudget = budget || Math.min(4000, Math.max(1200, Math.round(raw.length / 40)));

  onProgress(30, 'Standardising input on the utility model');
  const out = await cortex.fireUtility(
    `A reasoning system is about to answer the QUESTION using the CONTEXT below (recalled memory, ` +
    `research, prior decisions). Distil the CONTEXT into the tightest briefing that keeps everything ` +
    `load-bearing for THIS question and drops the rest.\n\n` +
    `Rules:\n` +
    `- Keep every concrete fact, figure, name, date, constraint and standing rule that bears on the ` +
    `question. Never invent, round or alter a figure.\n` +
    `- Cut redundancy, restatement and anything irrelevant to the question.\n` +
    `- Group into short labelled sections — FACTS, CONSTRAINTS, PRIOR DECISIONS, OPEN GAPS — omitting ` +
    `any that would be empty. Terse scaffolding, not prose.\n\n` +
    `QUESTION:\n${String(question).slice(0, 1500)}\n\nCONTEXT:\n${raw.slice(0, 40000)}`,
    { maxTokens: outBudget }
  );
  if (!out.text || out.error) return { context: raw, compressed: false, error: out.error };

  return {
    context: `=== STANDARDISED BRIEFING ===\n${out.text}`,
    compressed: true, from: raw.length, to: out.text.length, model: out.model, ms: out.ms
  };
}

module.exports = { standardize, COMPRESS_MIN };
