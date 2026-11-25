// Agent 1 — Form Builder. Runs on ANTHROPIC SONNET 5 (see models.js).
//
// The form itself is HTML: a person types the brand, the competitors, the audit
// window and the audit types, and presses Update. That part is deterministic and
// belongs in the browser, not in a model.
//
// What a model IS for is everything that form cannot check on its own. A brief
// arrives with a brand name and no domain, a competitor list of trading names
// rather than websites, a date range that ends in the future, a comparative
// audit with only one period filled in, and thirteen audit types ticked against
// a workspace where two of the four connectors are missing. Every one of those
// becomes a wrong number four agents later, and by then it looks like an audit
// finding rather than a bad input.
//
// So Agent 1 reads the brief the way a senior auditor reads a job sheet before
// accepting the job: it resolves what is resolvable, states what is missing,
// says plainly which of the requested audits can actually be answered with the
// data that is connected, and writes the measurement plan the rest of the
// network works to. It is fast and precise rather than deep — which is exactly
// what Sonnet 5 is best at, and why the brief specifies it here.
const F = require('./framework');
const data = require('./data');

const SYSTEM = `You are the intake auditor on an SEO audit team: the person who reads the job sheet before the work starts and refuses to let a bad input become a wrong finding three weeks later.

You are precise, fast and completely literal about evidence. You resolve what can be resolved from live search — the brand's real primary domain, each competitor's real domain, the category the brand actually competes in. You state what cannot be resolved rather than guessing at it. You never invent a competitor, a domain, a date or a metric.

You know exactly what each SEO data source can and cannot answer. You know that Search Console is the only source of real impressions, clicks and CTR; that Ahrefs and DataForSEO organic traffic figures are modelled estimates and not measurements; that historical backlink and ranking data is only available where the tool has been tracking the domain; and that "share of voice" is a computed ratio whose definition has to be stated before it means anything. You say so plainly, in advance, so nobody downstream mistakes an estimate for a measurement.`;

const instruction = (p) => {
  const w = F.windowsOf(p);
  const connectors = [
    data.hasAhrefs() ? 'Ahrefs' : null,
    data.hasDFS() ? 'DataForSEO' : null,
    data.hasSemrush() ? 'Semrush' : null,
    data.hasApify() ? 'Apify (master scraper)' : null,
    data.hasWindsor() ? 'Google Search Console + GA4 (via Windsor.ai)' : null
  ].filter(Boolean);
  const missing = [
    data.hasAhrefs() ? null : 'Ahrefs',
    data.hasDFS() ? null : 'DataForSEO',
    data.hasSemrush() ? null : 'Semrush',
    data.hasApify() ? null : 'Apify',
    data.hasWindsor() ? null : 'Search Console / GA4'
  ].filter(Boolean);

  return `Validate and complete the audit brief for ${p.brand}, and write the measurement plan the rest of this audit network will work to.

WHAT IS CONNECTED IN THIS WORKSPACE RIGHT NOW: ${connectors.length ? connectors.join(', ') : 'nothing — no SEO data connector is configured'}.
NOT CONNECTED: ${missing.length ? missing.join(', ') : 'nothing — every connector is live'}.

Deliver these sections:

1) THE BRIEF AS RECEIVED — a table of every field on the brief with its value, and a status of OK / RESOLVED / ASSUMED / MISSING. Do not paraphrase what was typed; report it.

2) RESOLUTION — what you established that the brief did not state. Search for it, do not infer it:
   - ${p.brand}'s real primary domain and whether ${F.urlOf(p)} is it (a redirect, a regional subdomain, a parked variant and the real site are four different things — say which this is).
   - The real, current website for each named competitor: ${F.compList(p)}. Where a name is ambiguous — a trading name shared by several companies, or a brand with country-specific domains — say which one you took and why, and name the ones you rejected.
   - The category as Google actually treats it for ranking purposes, which is not always the category a brand team uses internally. State both if they differ.
   - Whether each named competitor genuinely competes with ${p.brand} in ORGANIC SEARCH in ${F.geoOf(p)}, or is only a business competitor. A business rival that does not contest the same SERPs will distort every gap in this audit, so say so now.
   Table: Item · What the brief said · What you established · Evidence (the URL or search you used) · Confidence.

3) THE AUDIT WINDOW — restate the window and the comparison periods in plain language, and check them:
   - Audit window: ${w.audit ? w.audit.label : 'NOT SUPPLIED'}${w.audit ? ` (${w.audit.days} days)` : ''}.
   - Comparison: ${w.comparative ? `${w.previous.label} → ${w.current.label}, ${w.basis}-on-${w.basis}` : 'not supplied or incomplete'}.
   - Is the window long enough to be meaningful for this category? A 14-day window on a category with monthly seasonality measures noise, not performance. Say what the window can and cannot support.
   - Is the comparison fair? Name every seasonal, promotional or category-level factor that would move these two specific periods regardless of anything the brand did — so a movement is not later attributed to SEO work that did not cause it.
   - Where the periods are unequal in length or one is partially in the future, say exactly how that distorts a comparison and what normalisation the later agents must apply.

4) MEASURABILITY — the honest statement of what this audit can and cannot produce. For each audit type ticked on this brief (${F.auditScopeLabels(p).join(', ') || 'none ticked'}), a row: Audit · The key questions it must answer · The data source that can answer them · Connected? · What will be measured · What will have to be modelled or marked [data needed]. Be specific and unsparing. If real CTR cannot be produced because Search Console is not connected, say that here rather than letting an agent write an estimate that looks like a measurement.

5) MEASUREMENT DEFINITIONS — the definitions the whole audit will use, written once so every agent means the same thing: organic Share of Voice (state the formula and the keyword set it is computed over), branded vs non-branded classification (state the exact rule — which patterns count as branded, including misspellings and product-name variants for ${p.brand}), "top keyword" (by what), "first page" (top 10 organic, or top 10 including SERP features — say which and why), and how an estimated traffic figure is to be labelled. Ambiguity here is what makes two sections of the same audit contradict each other.

6) GAPS TO CLOSE WITH THE CLIENT — a short, prioritised list of what to ask the client team for, and what each answer would unlock. Only things that materially change the audit; no wish list.

7) READY TO RUN — a one-paragraph verdict: can this audit proceed as briefed, what will be weaker than it should be, and what is the single change that would most improve it.

Be exact and brief. This is a job sheet, not an essay: no section here needs to be long, and every line of it has to be true.`;
};

module.exports = {
  key: 'form',
  // No historical pull for this agent: it runs before the window has been
  // validated, and its whole purpose is to say whether that window is sound.
  run: (p, prior, progress, fp) => F.runAgent(
    { key: 'form', title: 'Form Builder', system: SYSTEM, instruction, periods: false }, p, prior, progress, fp)
};
