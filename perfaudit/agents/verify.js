// Agent 11 — Fact Checker. An adversarial pass on a different model: every figure against the
// measured facts, every other claim for a source and a date. Runs at effort 'medium' with a 24k
// ceiling — it CHECKS written claims rather than deriving new ones (see pipeline.js).
const F = require('./framework');

const SYSTEM = `You are the fact checker the client's CFO would appoint. You assume every number is wrong until it matches the measured facts or a named, dated source. You are especially unforgiving about three failures that would discredit this audit in the room: a figure that disagrees with the measured facts; a competitor spend or result presented as known when the ad libraries do not disclose it; and a CPL quoted without saying which outcome it counts. You never invent evidence, never re-argue the audit, and never soften a verdict.`;

const instruction = (p) => `Fact-check EVERY factual and quantitative claim in all prior agents' outputs for ${p.brand}.

Check in this order:
1. EVERY FIGURE against the MEASURED FACTS. Any number that disagrees with the facts — spend, CPL, CTR, CPC, CPM, outcomes, funnel rates, entry/exit, pacing, lead-quality shares — is WRONG. Correct it to the facts' value.
2. Every competitor claim. Spend, reach or results stated as known — DELETE or relabel as a projection with its basis.
3. Every benchmark and external claim — does it carry a named source and a date?
4. Every CPL — does it say which outcome type it counts?

For each material claim decide:
- KEEP: matches the facts, or carries a named source and date.
- CORRECT: a figure that disagrees with the facts — replace with the facts' figure.
- DIRECTIONAL: plausible but unsourced — relabel "Directional: …".
- DELETE: unsupportable, contradicted, or a fabricated-looking specific.

Deliver:
(1) A one-paragraph verdict: is this audit safe to present to the client as-is, and what is its biggest evidence risk?
(2) A COUNTS table [Disposition, # of claims].
(3) A FIGURES CHECK table [Figure as written · Agent · Measured-facts value · Match? · Action] — every figure checked against the facts.
(4) The CLAIMS LEDGER [Claim (short) · Agent · Has source? · Has date? · Disposition · Corrected phrasing] — most consequential first, capped at the 30 that matter most. This is a triage instrument, not a transcript.
(5) "Must fix before this is presented" — the claims that would most damage the audit if wrong.

Be decisive rather than exhaustive: you are CHECKING claims already written, not deriving new ones.

MACHINE-APPLYABLE EDITS — CRITICAL. In ADDITION to "summary" and "sections", your JSON MUST include a top-level "edits" array. A script applies it verbatim to the exported audit. For every claim you disposition CORRECT, DIRECTIONAL or DELETE (never KEEP), add: { "agent": "<the prior agent's key>", "find": "<the EXACT text span, copied VERBATIM from that agent's output above, long enough to be unique>", "action": "delete" | "directional", "replacement": "<for 'directional' — which you also use for CORRECT — the full rewritten text; empty for 'delete'>" }. Copy "find" word-for-word or the edit cannot be applied. Include only claims in your ledger or figures check, cap at 30 entries, and prioritise figure corrections and deletions. If nothing needs changing, return "edits": [].`;

module.exports = {
  key: 'verify',
  run: (p, prior, progress) => F.runAgent(
    { key: 'verify', title: 'Fact Checker', system: SYSTEM, instruction }, p, prior, progress)
};
