// Folding accepted brief changes back into an agent's output.
//
// Accepting "the budget is 27% below market, raise it to 72–88 LPA" fixes the
// mandate. It does not fix the document the agent already wrote, which still
// reasons from 45–60 LPA throughout — and that document is what every agent
// below it reads. Correcting the brief while leaving the output stale is the
// worst of both: the chain inherits a corrected input and a contradictory
// analysis of it.
//
// So an accepted change triggers a REVISION of the run that raised it. This is
// deliberately not a re-run: the research is already done and the crawl already
// paid for. It is a focused pass over the existing output with the corrections
// in hand — no crawling, no web search, a fraction of the time and cost — that
// rewrites what the correction invalidates and leaves the rest alone.
const llm = require('./llm');
const { byKey } = require('./pipeline');
const modelinfo = require('./modelinfo');
const cancel = require('./cancel');

const SYSTEM = `You are revising a document you wrote earlier, because the brief it was based on has been corrected by the hiring team. This is a surgical revision, not a rewrite.

Your discipline here:
- KEEP everything the correction does not touch. Research you did, evidence you gathered, tables that are still accurate, reasoning that still holds — all of it stays, word for word where it can.
- CHANGE what the correction invalidates. Every figure, band, estimate, recommendation and conclusion that was derived from the old value must now be derived from the new one, and the arithmetic must actually be redone rather than nudged.
- FOLLOW THROUGH. A corrected number usually has consequences several sections away — a raised budget changes the addressable pool, the offer-accept estimate, the competitive position and the risks. Find those and update them too. A half-applied correction is worse than none, because it leaves the document internally contradictory.
- NEVER invent new research to justify the change. You are re-deriving from evidence you already have. Where the correction means you no longer have the evidence to support a claim, say so and mark it as needing fresh research rather than fabricating support.
- Be honest about what you could not fully revise.`;

// The previous output rendered back into readable text. Same shape the chain
// uses downstream, so the model sees its own work the way the next agent would.
const TABLE_ROW_CAP = 40;
function renderSections(data, budgetChars) {
  const lines = [];
  if (data.summary) lines.push(`SUMMARY: ${data.summary}`);
  for (const s of (data.sections || [])) {
    lines.push(`\n## ${s.heading || ''}`);
    if (s.bullets) for (const b of s.bullets) lines.push(`  • ${b}`);
    else if (s.text) lines.push(`  ${s.text}`);
    else if (s.table) {
      const cols = s.table.columns || [], rows = s.table.rows || [];
      lines.push(`  | ${cols.join(' | ')} |`);
      for (const r of rows.slice(0, TABLE_ROW_CAP)) lines.push(`  | ${(r || []).join(' | ')} |`);
      if (rows.length > TABLE_ROW_CAP) lines.push(`  …and ${rows.length - TABLE_ROW_CAP} further rows (preserve them)`);
    }
  }
  const text = lines.join('\n');
  return text.length > budgetChars ? `${text.slice(0, budgetChars)}\n…[truncated for this revision pass]` : text;
}

const changeBlock = accepted => accepted.map(a => [
  `— ${a.label} (${a.field})`,
  `   WAS: ${a.current_value || '(empty)'}`,
  `   NOW: ${a.applied_value || a.proposed_value}`,
  a.reason ? `   why: ${a.reason}` : '',
  a.evidence ? `   evidence: ${a.evidence}` : '',
  a.impact ? `   expected effect: ${a.impact}` : ''
].filter(Boolean).join('\n')).join('\n\n');

// Revise one stored run against a set of accepted corrections.
// Returns { data, summary, changed } or null when there is nothing to do.
async function reviseRun({ mandate, agentKey, data, accepted }, progress = () => {}) {
  if (!accepted || !accepted.length) return null;
  const blocked = llm.blockedReason(agentKey);
  if (blocked) throw new Error(blocked);

  const agent = byKey[agentKey] || {};
  const model = llm.modelFor(agentKey);
  const limits = await llm.limitsFor ? await llm.limits(agentKey) : { context: 64000, maxOutput: 16000 };

  progress(20, `Folding ${accepted.length} accepted change(s) into ${agent.name || agentKey}…`);

  const changes = changeBlock(accepted);
  const header = `You previously produced the output below as "${agent.name || agentKey}" for the ${mandate.role_title} mandate at ${mandate.company}.

THE HIRING TEAM HAS ACCEPTED THESE CORRECTIONS TO THE BRIEF. They are now the truth, and the mandate has already been updated:

${changes}

`;
  const tail = `

REVISE THE DOCUMENT ABOVE so that it is fully consistent with the corrected brief.

Return the SAME JSON shape you produced before:
{ "summary": "…", "sections": [ { "heading": "…", "bullets": [...] } | { "heading": "…", "text": "…" } | { "heading": "…", "table": { "columns": [...], "rows": [[...]] } } ] }

Requirements:
- Return the COMPLETE document, not a diff and not only the changed parts. Sections you did not need to change must come back unchanged.
- Redo every calculation that depended on a corrected value, and follow the consequences through every section they reach.
- Add ONE new section, first in the list, titled "Corrections applied" — a table with columns ["What changed", "From", "To", "What it changes in this document"], one row per correction, naming the sections you revised as a result.
- Do not add a "brief_adjustments" array. These corrections are settled; raising them again would loop.`;

  // Budget the previous document against this model's real context window.
  const fixed = modelinfo.tokensOf(SYSTEM) + modelinfo.tokensOf(header) + modelinfo.tokensOf(tail);
  const want = Math.min(32000, limits.maxOutput);
  const room = Math.max(4000, limits.context - want - 2000 - fixed);
  const prev = renderSections(data, modelinfo.charsFor(room));

  cancel.throwIfAborted();
  progress(45, `Revising ${agent.name || agentKey} (${model})…`);

  // No web search: the research is done, this is a re-derivation.
  const res = await llm.deep(agentKey, SYSTEM, `${header}THE DOCUMENT AS IT STANDS:\n\n${prev}${tail}`,
    { web: false, maxTokens: want, effort: 'high' });

  let raw = res.text || '';
  if (raw && res.truncated) {
    progress(70, 'Revision hit the token ceiling — continuing it…');
    const cont = await llm.continueFrom(agentKey, SYSTEM, header + tail, raw);
    raw = cont.text;
  }
  const json = raw ? llm.parseJSON(raw) : null;
  if (!json || !Array.isArray(json.sections) || !json.sections.length) {
    throw new Error(llm.getLastError() || 'The revision pass did not return a usable document. The original output is unchanged — ReRun this agent to regenerate it against the corrected brief.');
  }

  // Carry forward any typed payload the original produced (market_signals, jd,
  // candidates…) unless the revision replaced it. Losing the structured payload
  // would silently break the dashboard and the detectors.
  for (const k of Object.keys(data)) {
    if (k === 'summary' || k === 'sections' || k === 'brief_adjustments') continue;
    if (json[k] === undefined) json[k] = data[k];
  }

  // Some payload fields are not independent research — they just restate a
  // mandate value back for comparison (e.g. market_signals.our_budget mirrors
  // comp_range). The revision prompt never asks the model to touch the payload,
  // so a carried-forward or even a freshly-returned one can quietly keep citing
  // the pre-correction number while every sentence around it has moved on. Those
  // specific fields are resynced here from the mandate that is now authoritative,
  // rather than trusted from either the old or the new payload.
  if (json.market_signals && typeof json.market_signals === 'object') {
    const budget = [mandate.comp_currency, mandate.comp_range].filter(Boolean).join(' ').trim();
    if (budget) json.market_signals.our_budget = budget;
  }
  json.sections.push({
    heading: 'Revision note',
    text: `This document was revised after the hiring team accepted ${accepted.length} correction${accepted.length === 1 ? '' : 's'} to the brief (${accepted.map(a => a.label).join(', ')}). The research behind it was not re-run — the analysis was re-derived from the evidence already gathered, against the corrected inputs. Every agent below this one reads this revised version.`
  });

  progress(95, 'Storing the revised output…');
  return { data: json, summary: json.summary || data.summary, changed: accepted.length, model };
}

module.exports = { reviseRun, renderSections, changeBlock };
