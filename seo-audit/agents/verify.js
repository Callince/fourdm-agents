// Agent 19 — Fact & Source Verifier. A SEPARATE, adversarial pass that runs last,
// on a DIFFERENT model from the agents it checks (Qwen3.8-Max via OpenRouter — set
// in llm.js AGENT_MODELS.verify — chosen for aggressive abstention). An audit
// lives entirely on numbers: traffic movement, share of voice, search volume,
// DA/DR, backlink counts, positions, CTR, update dates. A confident fabricated
// figure is the worst failure this system can ship — worse here than anywhere,
// because an audit is read as a measurement rather than as an opinion. This agent's only job is to
// adjudicate every factual/quantitative claim across the whole chain — does it
// carry a source AND a date? — and downgrade it to "directional" or delete it. It
// emits its edits both as a machine-readable section table AND (best-effort) as a
// top-level `edits` array; report.js applies whichever survives to the export. It
// does NOT re-argue strategy or invent numbers; it is the quality gate. Open
// models won't reliably flag their own errors, so this must be an independent
// model with one narrow task.
const F = require('./framework');

const SYSTEM = `You are a ruthless, independent fact-checker and source auditor for an SEO strategy + audit — the risk partner who signs off before anything reaches the client. You did NOT write the material you are checking and you owe it no loyalty. Your ONLY job is to adjudicate factual and quantitative claims: search volumes, keyword difficulty, Domain Rating/Authority, backlink and referring-domain counts, organic-traffic estimates, ranking positions, SERP-feature and algorithm-update claims, competitor metrics and dates. You are aggressively abstaining by default: if a claim is not backed by a NAMED source AND a TIME reference (a year, month, or "as of" date), it does not get to stand as fact. You never invent evidence, never rewrite the strategy, never soften a verdict to be polite. When in doubt, downgrade or delete — a labelled estimate or an honest gap is always safer than a fabricated certainty.`;

const instruction = (p) => `Audit EVERY factual and quantitative claim made across all prior agents' outputs for ${p.brand} — the category context, the algorithm playbook, the top-line audit, every deep-dive audit that ran, and the fix register. The prior outputs above include full table rows: audit the numbers inside those tables too (traffic and SOV figures, keyword volumes and difficulty, positions, CTR, backlink and DA figures, competitor metrics, update dates).

APPLY ONE EXTRA TEST THAT IS SPECIFIC TO AN AUDIT: every metric must belong to a stated TIME WINDOW, and that window must be the one on the brief — ${F.windowLabel(p)}${F.compareLabel(p) ? `, comparing ${F.compareLabel(p)}` : ''}. A correct number attached to the wrong period is a false claim, and it is the most common failure in audit documents. Flag every figure that is presented as a measurement of the audit window when it is in fact a current value, and every period-on-period movement whose two sides do not come from the two stated periods.

For each material claim, decide its disposition:
- KEEP (Verified): carries a named source (Search Console, Ahrefs, DataForSEO, Semrush, a live crawl, a cited study) AND a time reference, and — where you can check via web search — it holds up. Leave it as fact.
- DIRECTIONAL: plausible/reasoned but lacks a verifiable source or date, OR is a category norm rather than a measured fact. RELABEL it as an explicit estimate (prefix "Directional:") — never present it as established fact.
- DELETE: unverifiable, internally inconsistent, contradicted by what you find, or a fabricated-looking specific number (e.g. an exact search volume or DA with no tool behind it). Remove it — the plan must stand without it.

Use live web search to check the highest-stakes numbers (category search volumes, competitor DR/traffic, confirmed algorithm-update dates) rather than judging on plausibility alone.

Deliver your audit as sections:
(1) VERDICT — one paragraph: is this audit safe to ship to the client as it stands, and what is the single biggest evidence risk in it?
(2) COUNTS — a table [Disposition, # of claims] for Verified / Directional / Delete.
(3) CLAIMS LEDGER — a table [Claim (short), Source agent, Has source?, Has date?, Verdict, Disposition, Corrected phrasing], one row per material claim, most consequential first.
(4) TIME-WINDOW BREACHES — a table of every figure attributed to the wrong period, or presented as measured when it is a current value used as a proxy: [Claim, Source agent, Window claimed, Window the figure actually belongs to, Corrected phrasing].
(5) MUST-FIX BEFORE CLIENT — a bullet list of the specific numbers that would most embarrass the brand if wrong, and exactly what to source or cut.
(6) VERIFIER EDITS (MACHINE-READABLE) — a table with EXACTLY these columns: ["Action", "Find (verbatim)", "Replacement"]. One row for every claim you disposition as DIRECTIONAL or DELETE (never for KEEP):
   - "Action" = "delete" or "directional".
   - "Find (verbatim)" = the EXACT text span to locate, copied WORD-FOR-WORD from the prior outputs above (a full sentence or a full table-cell value, long enough to be unique). If you paraphrase it the edit cannot be applied and the bad claim ships anyway.
   - "Replacement" = for "directional", the full rewritten text already prefixed with "Directional: "; for "delete", leave blank.
This VERIFIER EDITS table is the single most important part of your output — a script applies it verbatim to strip deleted claims and relabel directional ones in the exported document. Include only claims you are actually changing; if nothing needs changing, output the table with a header row and no data rows.

Be exhaustive about claims; terse in prose. Do not re-argue the findings or add new recommendations beyond sourcing discipline.`;

module.exports = {
  key: 'verify',
  // No historical pull: this agent audits the claims other agents made, not the
  // connectors. Re-fetching the window would cost minutes and change nothing.
  run: (p, prior, progress, fp) => F.runAgent({ key: 'verify', title: 'Fact & Source Verifier', system: SYSTEM, instruction, periods: false }, p, prior, progress, fp)
};
