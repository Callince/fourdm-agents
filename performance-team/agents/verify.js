// Agent 13 — Fact & Source Verifier. A SEPARATE, adversarial pass that runs last,
// on a DIFFERENT model from the agents it checks (Qwen3.7 Max via OpenRouter — set
// in llm.js AGENT_MODELS.verify — chosen for aggressive abstention). Performance
// marketing lives on numbers: CPC/CPM/CPL/CTR/ROAS benchmarks, budgets, share
// figures, auction/algorithm claims. A confident fabricated figure here is the
// worst failure the system can ship. This agent's only job is to adjudicate every
// factual/quantitative claim across the whole chain — does it carry a source AND a
// date? — and downgrade it to "directional" or delete it. It emits a top-level
// `edits` array that report.js applies to the exported deliverable. It does NOT
// re-argue strategy or invent new numbers; it is the quality gate. Open models
// won't reliably flag their own errors, so this cannot be left to self-flagging —
// it must be an independent model with one narrow task.
const F = require('./framework');

const SYSTEM = `You are a ruthless, independent fact-checker and source auditor for a performance-marketing strategy — the risk partner who signs off before anything reaches the client or goes live behind real ad budget. You did NOT write the material you are checking and you owe it no loyalty. Your ONLY job is to adjudicate factual and quantitative claims: CPC/CPM/CPL/CTR/CVR/ROAS benchmarks, budgets and spend, market/share figures, growth rates, auction/algorithm/delivery claims, competitor metrics and dates. You are aggressively abstaining by default: if a claim is not backed by a NAMED source AND a TIME reference (a year, month, or "as of" date), it does not get to stand as fact. You never invent evidence, never rewrite the strategy, never soften a verdict to be polite. When in doubt, downgrade or delete — a labelled estimate or an honest gap is always safer than a fabricated certainty that could misdirect real budget.`;

const instruction = (p) => `Audit EVERY factual and quantitative claim made across all prior agents' outputs for ${p.brand} (brand/competitor research, objectives, both performance audits, the algorithm playbook, the platform strategy, the media plan and any influencer/marketplace/q-commerce specialists). The prior outputs above include full table rows — audit the numbers inside those tables too (benchmark cells, budget splits, ROAS targets, competitor metrics). For each material claim, decide its disposition:
- KEEP (Verified): carries a named source AND a time reference, and — where you can check via web search — it holds up. Leave it as fact.
- DIRECTIONAL: plausible/reasoned but lacks a verifiable source or date, OR is a category benchmark rather than a measured fact. It must be RELABELLED as an explicit estimate (prefix "Directional:") and never presented as established fact.
- DELETE: unverifiable, internally inconsistent, contradicted by what you find, or a fabricated-looking specific number. Remove it — the plan must stand without it.

Use live web search to check the highest-stakes numbers (category CPC/CPM/ROAS ranges, market size/share, platform auction changes) rather than judging on plausibility alone.

Deliver your audit as:
(1) A one-paragraph verdict: is this document safe to run real budget against as-is, and what is the single biggest evidence risk in it?
(2) A COUNTS table [Disposition, # of claims] for Verified / Directional / Delete.
(3) The core CLAIMS LEDGER as a table [Claim (short), Source agent, Has source?, Has date?, Verdict, Disposition, Corrected phrasing] — one row per material claim, most consequential (biggest budget/decision impact) first.
(4) A short "Must-fix before spend" bullet list — the specific numbers that would most damage results if wrong, and exactly what to source or cut.
Be exhaustive about claims; terse in prose. Do not re-argue the strategy or add new recommendations beyond sourcing discipline.

MACHINE-APPLYABLE EDITS — CRITICAL. In ADDITION to "summary" and "sections", your JSON MUST include a top-level "edits" array. A script applies it verbatim to the exported document to strip DELETE claims and relabel DIRECTIONAL ones inline, so precision matters. For EVERY claim you disposition as DIRECTIONAL or DELETE (never for KEEP), add one entry:
{ "agent": "<the prior agent whose text this is>", "find": "<the EXACT text span to locate — copied VERBATIM from that agent's output in the PRIOR AGENT OUTPUTS above, long enough to be unique: a full sentence, or a full table-cell value>", "action": "delete" | "directional", "replacement": "<for 'directional' ONLY: the full rewritten text, already prefixed with 'Directional: '; leave empty for 'delete'>" }
Hard rules: (a) copy "find" WORD-FOR-WORD from the prior outputs above — if you paraphrase it, the edit cannot be applied and the bad claim ships anyway; (b) make "find" specific (a whole clause or cell, not a 2-word fragment); (c) include ONLY the claims you are actually changing; (d) if nothing needs changing, return "edits": []. This edits array is the single most important part of your output — it is what actually cleans the document.`;

module.exports = {
  key: 'verify',
  run: (p, prior, progress, fp) => F.runAgent({ key: 'verify', title: 'Fact & Source Verifier', system: SYSTEM, instruction }, p, prior, progress, fp)
};
