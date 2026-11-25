// Quality Evaluator + Sharpener — the second stage after the verifier.
//
// The verifier guarantees the output is TRUE. This stage drives it to be GREAT.
// An INDEPENDENT judge (a different model from the generator) scores the output on
// 11 parameters; a bounded open-model rewrite loop then lifts the weak dimensions
// toward a target "Anthropic bar" (set by one-time Claude calibration, or a
// sensible default). Truth is a gate the score can never buy past: accuracy and
// real-data can NEVER drop during sharpening — an iteration that trades a fact for
// flair is rejected. This keeps the whole thing open-source and cost-bounded while
// closing the open-vs-Claude quality gap on depth, creativity, human voice,
// strategic edge, path/clutter-breaking and uniqueness to the brief.

const DEFAULT_BAR = 8.5;
const MAX_ITER = 3;

// The 11 evaluation parameters the user specified. accuracy + real_data are the
// two TRUTH gates (owned by the verifier upstream); the rest are quality axes.
const RUBRIC = [
  ['accuracy',         'Every claim is correct and precise; nothing overstated'],
  ['depth',            'Goes deep — mechanisms, second-order effects, not surface-level'],
  ['creative',         'Genuinely original and inventive; surprising, not templated'],
  ['human',            'Reads as written by a feeling human, not a machine'],
  ['real_data',        'Grounded in real, sourced data — figures carry a source; no hand-waving'],
  ['human_traits',     'Empathy, point of view, conviction, a distinct voice'],
  ['relevance',        'Directly serves the brief and its stated objective'],
  ['strategic',        'Sharp strategic thinking, not description or restatement'],
  ['path_breaking',    'Bold and category-shifting; takes a real creative risk'],
  ['clutter_breaking', 'Cuts through — memorable, distinctive, impossible to scroll past'],
  ['unique',           'Unique to THIS brand and brief — could not be pasted onto a competitor']
];
const GATES = ['accuracy', 'real_data'];
const rubricText = () => RUBRIC.map(([k, d], i) => `${i + 1}. ${k} — ${d}`).join('\n');
const composite = scores => {
  const v = RUBRIC.map(([k]) => Number(scores && scores[k]) || 0);
  return v.reduce((a, b) => a + b, 0) / v.length;
};
const scoresZero = () => `{${RUBRIC.map(([k]) => `"${k}":0`).join(',')}}`;

// Independent judge — scores an output on the 11 params and lists specific,
// actionable gaps. Runs on the caller-supplied judge model key (a DIFFERENT model
// from the generator, so it does not agree with itself).
async function judge(llm, judgeKey, briefText, title, data) {
  const outText = JSON.stringify(data).slice(0, 24000);
  const system = `You are an exacting, independent quality examiner for strategic marketing deliverables — the kind of reviewer who has seen the best work in the world and grades against it. Score ruthlessly and honestly: 10 is genuinely world-class and category-defining, 8 is strong senior work, 6 is competent, 4 is generic AI filler. You never inflate a score to be kind. Return ONLY valid JSON, no prose.`;
  const user = `BRIEF (the objective this must serve):\n${briefText}\n\nOUTPUT to score — "${title}":\n${outText}\n\nScore each parameter 0–10, and for EVERY parameter below 8 give one specific, actionable gap naming exactly what is weak and how to raise it:\n${rubricText()}\n\nReturn ONLY:\n{"scores":${scoresZero()},"gaps":["<param>: <what is weak and exactly how to fix it>"]}`;
  const r = await llm.deep(judgeKey, system, user, { maxTokens: 4000, web: false });
  const j = llm.parseJSON(r && r.text);
  if (!j || !j.scores) return null;
  return { scores: j.scores, gaps: Array.isArray(j.gaps) ? j.gaps : [], composite: composite(j.scores) };
}

// One sharpening pass — hands the generator its own draft plus the examiner's gap
// list and asks for a braver, deeper, more original version that adds NO new facts.
async function sharpenOnce(llm, agentKey, briefText, title, data, gaps, bar, SCHEMA) {
  const system = `You are the original author's sharper, braver, more brilliant twin. You are handed your own draft and an examiner's gap list, and your job is to make it world-class — deeper, more creative, more human, more strategic, more path-breaking and more unique to THIS brief — WITHOUT inventing a single new fact. This is the hard constraint: keep every factual claim exactly as written (same numbers, same named sources, same "Directional:" labels, delete nothing that was verified). You may re-frame, deepen the reasoning, sharpen the language, and add original strategic and creative thinking AROUND the existing facts — never new data. A version that sounds more impressive by adding an unsourced number is a failure. Return ONLY the improved output, in the same JSON shape.`;
  const user = `BRIEF:\n${briefText}\n\nYOUR DRAFT — "${title}":\n${JSON.stringify(data).slice(0, 24000)}\n\nEXAMINER GAPS — fix every one, targeting ≥ ${bar}/10 on every parameter:\n${(gaps || []).map(g => `- ${g}`).join('\n')}\n\nEVALUATION PARAMETERS:\n${rubricText()}\n\n${SCHEMA}`;
  const r = await llm.deep(agentKey, system, user, { maxTokens: 32000, web: false });
  let j = (r && !r.truncated) ? llm.parseJSON(r.text) : null;
  if (!j || !Array.isArray(j.sections) || !j.sections.length) {
    const t = await llm.complete(agentKey, system, user, { perCall: 16000, maxCont: 8 });
    j = llm.parseJSON(t);
  }
  return (j && Array.isArray(j.sections) && j.sections.length) ? j : null;
}

// The bounded refine loop: judge → (below bar?) sharpen → re-judge → keep the best
// version whose TRUTH did not drop. Stops at the bar, at no-improvement, or at
// MAX_ITER. Returns the best output plus before/after scores.
async function sharpenToBar(llm, keys, briefText, title, data, bar, SCHEMA, maxIter = MAX_ITER) {
  const before = await judge(llm, keys.judge, briefText, title, data);
  if (!before) return { output: data, before: null, after: null, iterations: 0, met: false, judged: false };
  let best = data, bestJ = before, iterations = 0;
  while (bestJ.composite < bar && iterations < maxIter) {
    iterations++;
    const cand = await sharpenOnce(llm, keys.agent, briefText, title, best, bestJ.gaps, bar, SCHEMA);
    if (!cand) break;
    const candJ = await judge(llm, keys.judge, briefText, title, cand);
    if (!candJ) break;
    // Truth gate — never accept a version that lowers accuracy or real-data.
    const truthKept = GATES.every(g => (Number(candJ.scores[g]) || 0) >= (Number(bestJ.scores[g]) || 0) - 0.001);
    if (!truthKept) break;                          // drift toward flair — stop, keep the truthful best
    if (candJ.composite > bestJ.composite + 0.05) { best = cand; bestJ = candJ; }
    else break;                                     // no meaningful improvement — stop
  }
  return {
    output: best, before, after: bestJ, iterations,
    met: bestJ.composite >= bar, judged: true,
    improved: bestJ.composite > before.composite + 0.05
  };
}

module.exports = { RUBRIC, GATES, DEFAULT_BAR, MAX_ITER, rubricText, composite, judge, sharpenOnce, sharpenToBar };
