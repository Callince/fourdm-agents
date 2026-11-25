// The LLM agents. Each one receives ONLY measured evidence, must answer in a
// fixed JSON schema, and is verified in code afterwards:
//   • a remedy must reference a finding id that exists — others are dropped;
//   • a keyword pick must be one of the scored candidates — others are dropped;
//   • every number ≥ 10 in prose is checked against the evidence it was given;
//     unmatched numbers are listed as `unverified_numbers` on the output.
// Models explain and prescribe. They never set a count, a score or a target.
const llm = require('./llm');
const models = require('./models');

const DOCTRINE = `You are part of SEOAudit++, an evidence-bound SEO audit and remedy network.
Rules that override everything else:
1. Use ONLY the evidence in the user message. Never invent a number, URL, keyword, tool reading or competitor fact.
2. When you cite a number, copy it exactly from the evidence. If something was not measured, write "not measured".
3. Refer to findings by their id (e.g. "technical.T04"). Do not add findings that are not in the list.
4. "recent_search_changes" lists the latest confirmed updates and findings from the SEO news feed; where one bears on a finding, say so and cite its date and source.
5. Remedies must be specific to THIS site and its detected stack: real URLs from the evidence, real file/setting names for the stack, ready-to-paste code where code is the fix.
6. Output a single JSON object matching the schema. No markdown fences, no commentary outside the JSON.`;

// Recent confirmed Google/Bing changes and high-impact industry findings from
// the SEO intelligence feed — so remedies reflect search as it is now.
function recentChanges() { try { return require('./intel').recentForAgents(10); } catch { return []; } }
const clip = (o, n) => { const s = JSON.stringify(o); return s.length > n ? s.slice(0, n) + '…' : s; };
// Shrink evidence structurally (arrays → first 10, strings → 300 chars) so it stays valid JSON.
function trim(o, d = 0) {
  if (Array.isArray(o)) return o.slice(0, d ? 6 : 10).map(x => trim(x, d + 1));
  if (o && typeof o === 'object') return Object.fromEntries(Object.entries(o).slice(0, 25).map(([k, v]) => [k, trim(v, d + 1)]));
  if (typeof o === 'string') return o.length > 300 ? o.slice(0, 300) + '…' : o;
  return o;
}
function compactFinding(f) {
  return { id: f.id, severity: f.severity, title: f.title, affected: f.affected, total: f.total, owner: f.owner, effort_h: f.effort_h,
    sample_urls: (f.urls || []).slice(0, 6), evidence: trim(f.evidence || {}), default_fix: f.fix,
    impact: f.impact ? { clicks_per_month: f.impact.clicks_high == null ? 'not quantified' : [f.impact.clicks_low, f.impact.clicks_high], clicks_are: f.impact.estimated ? 'third-party estimate, not the brand\'s real traffic' : 'from Search Console', score_gain: f.impact.score_gain } : null };
}
function safeCompact(f) { try { return compactFinding(f); } catch { return { id: f.id, severity: f.severity, title: f.title, affected: f.affected, sample_urls: (f.urls || []).slice(0, 6), default_fix: f.fix }; } }

function numbersGuard(text, evidenceStr) {
  const nums = String(text || '').match(/\d[\d,]*\.?\d*/g) || [];
  const ev = evidenceStr.replace(/,/g, '');
  return [...new Set(nums.map(n => n.replace(/,/g, '').replace(/\.$/, '')).filter(n => Number(n) >= 10 && !/^20\d\d$/.test(n) && !ev.includes(n)))].slice(0, 20);
}

// No single model is trusted with a client-facing write-up. Pipeline (opts.verify =
// the output schema), default mode "write → check → correct":
//   1. WRITE   — the strongest writer (Claude) drafts from the evidence;
//   2. CHECK   — a model from a DIFFERENT family (the AI engine on the GPU) checks the
//                draft against the same evidence and returns a short list of problems
//                (unsupported claims, wrong numbers or URLs, missing items, weak fixes);
//   3. CORRECT — the writer fixes only what was flagged, returning just the changed
//                parts, which code merges by id;
//   4. code checks (numbers, URLs, finding ids) run on the result in each agent.
// The GPU only ever produces short checks, so its burst is brief. Mode "engine-writes"
// (setting pipeline_mode) reverses the roles: the GPU drafts, Claude reviews in full.
const CHECK_SYSTEM = `${DOCTRINE}
You are the INDEPENDENT CHECKER from a different AI model family. Compare the DRAFT with the EVIDENCE, item by item.
Report ONLY real problems: a statement the evidence does not support, a number or URL that is not in the evidence or is copied wrong, a finding id with no remedy, a fix that is generic instead of specific to this site, code that would not work for the detected stack.
Return {"issues":[{"where":"finding id, or 'summary' / a field name","problem":"what is wrong, citing the evidence","fix":"what it should say or do"}],"missing":["finding ids or schema items with nothing written"],"agreement":"high|medium|low"}. Return an empty issues list if the draft is correct.`;
const CORRECT_SYSTEM = `${DOCTRINE}
You wrote the DRAFT. An independent checker from another model family listed problems with it. Verify each problem against the EVIDENCE: fix the real ones, ignore any that the evidence shows are wrong. Return ONLY what changed, in the same schema: for remedies, one object per remedy you changed or added with its "finding" id and ONLY the fields you changed (a remedy you add must be complete); for other fields, only the fields you changed. Add "review":{"accepted":<number of issues fixed>,"rejected":<number rejected>}.`;
const VERIFY_SYSTEM = `${DOCTRINE}
You are the INDEPENDENT REVIEWER. A different AI model wrote the DRAFT below from the same evidence. Check every statement, number, URL and code line against the EVIDENCE; correct what is wrong; delete what the evidence does not support; keep what is correct; make every remedy specific to THIS site; make sure every item the schema asks for is present. Return the corrected JSON in the same schema plus "review": {"changes": n, "removed": ["short reasons"], "agreement": "high|medium|low"}.`;
function mergePatch(draft, patch) {
  const out = { ...draft };
  for (const [k, v] of Object.entries(patch || {})) {
    if (k === 'review') continue;
    if (k === 'remedies' && Array.isArray(v) && Array.isArray(draft.remedies)) {
      const by = new Map(draft.remedies.map(r => [r.finding, r]));
      for (const r of v) if (r && r.finding) by.set(r.finding, { ...(by.get(r.finding) || {}), ...r });
      out.remedies = [...by.values()];
    } else if (Array.isArray(v) && Array.isArray(draft[k]) && v.length && typeof v[0] === 'object' && (v[0].n != null || v[0].cluster || v[0].role)) {
      const key = v[0].n != null ? 'n' : v[0].cluster ? 'cluster' : 'role';
      const by = new Map(draft[k].map(x => [x[key], x])); for (const x of v) by.set(x[key], { ...(by.get(x[key]) || {}), ...x }); out[k] = [...by.values()];
    } else out[k] = v;
  }
  return out;
}
const sumUsage = (...rs) => ({ prompt_tokens: rs.reduce((a, r) => a + ((r && r.usage) ? (r.usage.prompt_tokens || r.usage.input_tokens || 0) : 0), 0), completion_tokens: rs.reduce((a, r) => a + ((r && r.usage) ? (r.usage.completion_tokens || r.usage.output_tokens || 0) : 0), 0) });
async function call(agentKey, assignment, system, user, opts = {}) {
  const sys = `${DOCTRINE}\n\n${system}`;
  if (!opts.verify) return llm.runAgent(agentKey, assignment, sys, user, opts);
  const mode = require('../db').getSetting('pipeline_mode') || 'write-check-correct';
  if (mode === 'engine-writes') {
    const r = await llm.runAgent(agentKey, assignment, sys, user, opts);
    const rv = models.verifier(assignment); if (!rv || !r.data) return r;
    try {
      const v = await llm.runAgent(agentKey, rv, VERIFY_SYSTEM, `${user}\n\nREQUIRED SCHEMA:\n${opts.verify}\n\nDRAFT (written by another model):\n${JSON.stringify(r.data)}`, { ...opts, maxTokens: Math.max(opts.maxTokens || 4000, 6000), temperature: 0 });
      const review = (v.data || {}).review || {}; if (v.data) delete v.data.review;
      return { ...v, cost: (r.cost || 0) + (v.cost || 0), model: `${r.model} → reviewed by ${v.model}`, usage: sumUsage(r, v), review: { ...review, drafted_by: r.model, reviewed_by: v.model } };
    } catch (e) { return { ...r, review: { skipped: `reviewer failed: ${String(e.message).slice(0, 120)}` } }; }
  }
  // write → check → correct
  const writer = models.writer(agentKey, assignment), checker = models.checker(writer, assignment);
  const w = await llm.runAgent(agentKey, writer, sys, user, opts);
  if (!w || !w.data || !checker) return { ...w, review: { skipped: checker ? 'no draft' : 'no second model available' } };
  let c = null, fixed = null;
  const checkPrompt = `${user}\n\nREQUIRED SCHEMA:\n${opts.verify}\n\nDRAFT (written by another model — check it, do not trust it):\n${JSON.stringify(w.data)}`;
  const limit = Number(require('../db').getSetting('check_timeout_s') || 240) * 1000;
  let checkNote = null;
  try {
    c = await llm.runAgent(agentKey, checker, CHECK_SYSTEM, checkPrompt, { maxTokens: 1500, temperature: 0, timeoutMs: limit });
  } catch (e) {
    // The GPU checker did not answer in time (cold start, outage): the check goes to a
    // DIFFERENT Claude model than the writer, so the draft is still never checked by
    // the model that wrote it.
    const alt = models.backupChecker(writer);
    checkNote = `GPU checker unavailable (${String(e.message).slice(0, 80)}) — checked by ${alt ? alt.name : 'nobody'}`;
    if (!alt) return { ...w, review: { written_by: w.model, check: checkNote } };
    try { c = await llm.runAgent(agentKey, alt, CHECK_SYSTEM, checkPrompt, { maxTokens: 1500, temperature: 0, timeoutMs: 300000 }); }
    catch (e2) { return { ...w, review: { written_by: w.model, check: `${checkNote}; backup checker failed too` } }; }
  }
  const issues = ((c && c.data && c.data.issues) || []).filter(x => x && (x.problem || x.fix)).slice(0, 40);
  const missing = ((c && c.data && c.data.missing) || []).slice(0, 40);
  let data = w.data, review = { written_by: w.model, checked_by: c.model, issues: issues.length, missing: missing.length, agreement: (c.data || {}).agreement || null, ...(checkNote ? { note: checkNote } : {}) };
  if (issues.length || missing.length) {
    try {
      fixed = await llm.runAgent(agentKey, writer, CORRECT_SYSTEM, `${user}\n\nREQUIRED SCHEMA:\n${opts.verify}\n\nYOUR DRAFT:\n${JSON.stringify(w.data)}\n\nCHECKER'S PROBLEMS:\n${JSON.stringify({ issues, missing })}`, { ...opts, maxTokens: Math.min(opts.maxTokens || 6000, 12000), temperature: 0 });
      if (fixed && fixed.data) { data = mergePatch(w.data, fixed.data); review = { ...review, ...((fixed.data || {}).review || {}), corrected_by: fixed.model }; }
    } catch (e) { review.correct = `correction failed: ${String(e.message).slice(0, 120)}`; }
  }
  return { ...w, data, cost: (w.cost || 0) + (c.cost || 0) + ((fixed && fixed.cost) || 0), model: `${w.model} → checked by ${c.model}`, usage: sumUsage(w, c, fixed), review };
}

/* ---- audit agents ------------------------------------------------------------------ */
const AUDIT_BRIEF = {
  technical: 'You are the Technical SEO auditor. Cover crawlability, indexation, status codes, redirects, canonicals, sitemaps, robots, HTTPS, duplication, mobile, Core Web Vitals and JavaScript rendering.',
  meta: 'You are the Meta Data auditor. Cover titles, meta descriptions, headings, Open Graph and the Search Console CTR evidence. Where you rewrite a title or description, write the actual replacement text for the sample URLs (titles ≤60 chars, descriptions 140–160).',
  backend: 'You are the Website Back-end auditor. The site may run on ANY stack — use the detected stack to write the exact server/CDN/CMS configuration (nginx, Apache .htaccess, Cloudflare rules, Vercel/Next.js config, WordPress hooks, Shopify Liquid, etc.).',
  schema: 'You are the Schema auditor. Write complete, valid JSON-LD for each recommended type using the brand\'s real name, URL and pages from the evidence. Never mark up content that is not on the page.',
  onpage: 'You are the On-page auditor. Cover content depth, headings, images, internal linking, keyword targeting and cannibalisation. Name the target URL for each keyword issue.',
  backlinks: 'You are the Backlink auditor. Compare the brand against each competitor using the measured referring domains / DR, and turn the link-gap list into a prioritised outreach plan.',
  local: 'You are the Google Business listings auditor. Compare the brand with EACH competitor using the comparison table in the evidence (listing found per city, claimed, rating, reviews, categories, local-pack share) and the live Google Maps check. Prescribe exact Business Profile actions (category names, fields to complete, review programme, location verification) and the LocalBusiness JSON-LD for the site\'s dealer/store pages.',
  merchant: 'You are the Google Merchant Center / Shopping auditor. Compare the brand with EACH competitor on Google Shopping using the evidence (own-store vs third-party sellers, product-carousel share, Merchant Center item issues with Google\'s own resolutions, product-page markup completeness). Prescribe exact feed attributes, Merchant Center settings and Product/Offer JSON-LD (ready to paste) for the brand\'s product pages.',
  code: 'You are the Code auditor. Cover render-blocking resources, unused JS/CSS, JavaScript weight, errors, DOM size and markup quality. Give concrete code/config changes for the detected stack.'
};
const AUDIT_SCHEMA = `{
  "summary": "4-6 sentence diagnosis of this audit area, citing finding ids and measured numbers",
  "priorities": ["finding id in the order the team should fix them"],
  "remedies": [{
    "finding": "finding id",
    "diagnosis": "what is wrong on THIS site and why it matters, with the evidence",
    "steps": ["ordered, concrete steps"],
    "code": {"language": "html|json|nginx|apache|js|css|php|liquid|yaml|text", "snippet": "ready-to-paste code or config, or empty"},
    "owner": "Dev|SEO|Content",
    "effort_hours": 0,
    "validation": "how to confirm it is fixed (tool + expected result)",
    "expected_outcome": "what improves once fixed"
  }],
  "quick_wins": ["finding ids fixable in under 2 hours with visible impact"],
  "risks": ["what could go wrong while fixing, and how to avoid it"]
}`;

async function auditAgent(key, ctx, assignment) {
  const fs = ctx.findings.filter(f => f.audit === key && f.severity !== 'info');
  const info = ctx.findings.filter(f => f.audit === key && f.severity === 'info');
  const evidence = {
    brand: ctx.project.brand, domain: ctx.domain, category: ctx.project.category, stack: ctx.stack,
    audit_score: ctx.scores[key], score_formula: '100 − Σ severity weight × (0.35 + 0.65 × share of pages affected)',
    crawl: ctx.stats ? { pages_crawled: ctx.stats.crawled, html_pages: ctx.stats.html, indexable: ctx.stats.indexable, status_mix: ctx.stats.status } : {},
    findings: fs.map(safeCompact), informational: info.map(f => ({ id: f.id, title: f.title })),
    data_basis: ctx.trafficBasis ? { traffic: ctx.trafficBasis.source, rule: ctx.trafficBasis.kind === 'measured' ? 'real Search Console data' : 'Search Console is NOT connected: never call any click or traffic number actual; write "estimated", and say what cannot be known without it.', backlinks: 'refdomains_clean excludes spam (score 30 or more). Judge authority on clean counts, never the raw refdomains.' } : undefined,
    recent_search_changes: recentChanges()
  };
  if (key === 'backlinks' && ctx.links) evidence.backlink_table = { brand: ctx.links.brand, competitors: ctx.links.competitors, link_gap_top: (ctx.links.linkGap || []).slice(0, 40) };
  if (key === 'schema') evidence.schema_types_on_site = ctx.stats && ctx.stats.schema_types;
  const user = `EVIDENCE (measured by SEOAudit++):\n${JSON.stringify(evidence)}\n\nReturn JSON with this schema:\n${AUDIT_SCHEMA}\nWrite a remedy for EVERY finding in "findings" (${fs.length} of them).`;
  if (!fs.length) return { output: { summary: 'No defects measured in this area.', priorities: [], remedies: [], quick_wins: [], risks: [] }, skipped: true };
  // A local model has a small reading window: on the AI engine the findings go in
  // chunks (most severe first), each with the same evidence frame, and the
  // remedies are merged. The summary comes from the chunk with the worst findings.
  const onMac = assignment && assignment.provider === 'engine' && require('./engine').endpointForRole(assignment.role || 'analyst').provider === 'local';
  // Large audits are written in parts that run IN PARALLEL (3 findings each on Claude/GPU,
  // 4 on this Mac). Every part sees the titles of all findings and the first writes the
  // summary of the whole area; each part's independent check then covers only its own
  // remedies and evidence, so the checker's reading window is never exceeded.
  // Part size sets the length of the critical path: each part is write → check → correct
  // in sequence, and every step's time grows with the part's output. 3 findings per part
  // (~4–6k tokens of write-up) keeps each step around a minute; all parts run at once.
  // Every part still sees every finding title, and the first writes the area summary.
  const split = Number(require('../db').getSetting('audit_split_over') || 4);
  const per = onMac ? Math.max(1, Number(require('../db').getSetting('engine_audit_chunk') || 4)) : (fs.length > split ? Number(require('../db').getSetting('audit_part_size') || 3) : fs.length);
  let r, out;
  if (fs.length <= per) {
    const once = () => call(key, assignment, AUDIT_BRIEF[key], user, { maxTokens: Math.min(30000, 4000 + fs.length * 1400), verify: AUDIT_SCHEMA });
    r = await once().catch(() => once()).catch(e => ({ data: { summary: '', remedies: [] }, cost: 0, review: { failed: String(e.message).slice(0, 120) } }));
    out = r.data || {};
  } else {
    const SEV = { critical: 0, high: 1, medium: 2, low: 3 };
    const sorted = [...fs].sort((a, b) => (SEV[a.severity] ?? 4) - (SEV[b.severity] ?? 4) || (b.affected || 0) - (a.affected || 0));
    out = { summary: '', priorities: [], remedies: [], quick_wins: [], risks: [] };
    const parts = [];
    for (let i = 0; i < sorted.length; i += per) parts.push({ i, part: sorted.slice(i, i + per) });
    const allTitles = sorted.map(f => ({ id: f.id, severity: f.severity, title: f.title, affected: f.affected }));
    const results = await Promise.all(parts.map(({ i, part }) => {
      const ev = { ...evidence, findings: part.map(safeCompact), all_findings_in_this_area: allTitles, informational: i ? [] : evidence.informational, recent_search_changes: i ? [] : evidence.recent_search_changes,
        note: `Part ${i / per + 1} of ${parts.length} — this audit has ${fs.length} findings in total (all listed in all_findings_in_this_area); ${i ? 'write remedies only for the findings in "findings"; leave summary empty.' : 'the summary must cover the audit area as a whole.'}` };
      const u = `EVIDENCE (measured by SEOAudit++):\n${JSON.stringify(ev)}\n\nReturn JSON with this schema:\n${AUDIT_SCHEMA}\nWrite a remedy for EVERY finding in "findings" (${part.length} of them).`;
      const once = () => call(key, assignment, AUDIT_BRIEF[key], u, { maxTokens: 2500 + part.length * 2200, verify: AUDIT_SCHEMA });
      // A part that fails is retried once; if it fails again its findings get the built-in,
      // rule-based fixes (marked "defaulted") — an audit never ends with a failed output.
      return once().catch(() => once()).then(ri => ({ i, ri }), e => ({ i, ri: { data: { remedies: [] }, cost: 0, review: { failed_part: String(e.message).slice(0, 120) } } }));
    }));
    const reviews = [];
    for (const { i, ri } of results.sort((a, b) => a.i - b.i)) {
      const d = ri.data || {};
      if (!r) { r = { ...ri }; out.summary = d.summary || ''; } else r.cost = (r.cost || 0) + (ri.cost || 0);
      out.priorities.push(...(d.priorities || [])); out.remedies.push(...(d.remedies || [])); out.quick_wins.push(...(d.quick_wins || []));
      for (const x of d.risks || []) if (!out.risks.includes(x)) out.risks.push(x);
      if (ri.review) reviews.push(ri.review);
    }
    if (r) r.review = { parts: reviews.length, issues: reviews.reduce((a, x) => a + (x.issues || 0), 0), missing: reviews.reduce((a, x) => a + (x.missing || 0), 0), accepted: reviews.reduce((a, x) => a + (x.accepted || 0), 0), rejected: reviews.reduce((a, x) => a + (x.rejected || 0), 0), written_by: (reviews[0] || {}).written_by, checked_by: (reviews[0] || {}).checked_by, by_part: reviews };
    out.chunks = Math.ceil(sorted.length / per);
  }
  const ids = new Set(fs.map(f => f.id));
  out.remedies = (out.remedies || []).filter(x => ids.has(x.finding)).map(x => ({ ...x, effort_hours: Math.max(0.25, Math.min(200, Number(x.effort_hours) || 1)) }));
  const covered = new Set(out.remedies.map(x => x.finding));
  for (const f of fs) if (!covered.has(f.id)) out.remedies.push({ finding: f.id, diagnosis: f.title, steps: [f.fix], code: { language: 'text', snippet: '' }, owner: f.owner, effort_hours: f.effort_h, validation: 'Re-run SEOAudit++ and confirm the finding is gone.', expected_outcome: '', defaulted: true });
  out.priorities = (out.priorities || []).filter(id => ids.has(id));
  out.quick_wins = (out.quick_wins || []).filter(id => ids.has(id));
  // Code gate after BOTH models: a sentence in prose that states a number or a URL the
  // evidence does not contain is removed (code snippets are left intact; their example
  // paths are checked by the reviewer). What was removed is listed for transparency.
  const evStr = JSON.stringify(evidence).replace(/,/g, '');
  const known = new Set([...(evStr.match(/https?:\/\/[^\s"\\]+/g) || [])].map(u => u.replace(/[).,]+$/, '')));
  const gate = { removed_sentences: 0, examples: [] };
  const clean = txt => {
    if (typeof txt !== 'string' || !txt) return txt;
    return txt.split(/(?<=[.!?])\s+/).filter(sent => {
      const own = new Set([ctx.domain, ...(ctx.competitorDomains || [])].map(d => String(d).replace(/^www\./, '')));
      const hostOf = u => { try { return new URL(u).hostname.replace(/^www\./, ''); } catch { return ''; } };
      const STD = /\/(robots\.txt|sitemap[^/]*\.xml|llms\.txt|\.well-known\/[^\s]*|favicon\.ico|ads\.txt)$/i;
      const nums = numbersGuard(sent, evStr), urls = (sent.match(/https?:\/\/[^\s)"]+/g) || []).map(u => u.replace(/[).,]+$/, ''))
        .filter(u => own.has(hostOf(u)) && !STD.test(new URL(u).pathname) && !known.has(u) && ![...known].some(k => k.startsWith(u)) && !(ctx.pageUrls && ctx.pageUrls.has(u.replace(/\/$/, ''))));
      if (nums.length || urls.length) { gate.removed_sentences++; if (gate.examples.length < 8) gate.examples.push(sent.slice(0, 140)); return false; }
      return true;
    }).join(' ');
  };
  out.summary = clean(out.summary);
  // No summary survived — the part that writes it failed every attempt (both Claude models,
  // twice), or the code gate removed every sentence: it is built from the measured
  // findings (after the gate, so its own counts are not stripped) instead of left empty.
  if (!String(out.summary || '').trim()) {
    const SEVO = ['critical', 'high', 'medium', 'low'];
    const counts = SEVO.map(sv => [sv, fs.filter(f => f.severity === sv).length]).filter(([, n]) => n).map(([sv, n]) => `${n} ${sv}`).join(', ');
    const top = [...fs].sort((a, b) => SEVO.indexOf(a.severity) - SEVO.indexOf(b.severity) || (b.affected || 0) - (a.affected || 0)).slice(0, 3);
    out.summary = `This area has ${fs.length} measured findings (${counts}). The most severe: ${top.map(f => `${f.id} — ${f.title}`).join('; ')}. Fix them in the priority order listed; each remedy below states its steps and how to validate it.`;
    out.summary_defaulted = true;
  }
  for (const x of out.remedies) { x.diagnosis = clean(x.diagnosis); x.expected_outcome = clean(x.expected_outcome); x.steps = (x.steps || []).map(clean).filter(Boolean); }
  out.gate = gate;
  out.review = r && r.review;
  out.unverified_numbers = numbersGuard(`${out.summary_defaulted ? '' : out.summary} ${out.remedies.map(x => x.diagnosis).join(' ')}`, JSON.stringify(evidence));
  return { output: out, meta: r };
}

/* ---- keyword / SOV analyst ------------------------------------------------------------- */
async function keywordAgent(ctx, assignment) {
  const u = ctx.universe;
  const classes = {};
  for (const r of u.rows) for (const c of r.classes) (classes[c] = classes[c] || []).push(r);
  const top = (list, n) => list.sort((a, b) => (b.volume || 0) - (a.volume || 0)).slice(0, n).map(r => ({ k: r.keyword, v: r.volume, kd: r.kd, trend: r.trend, cluster: r.cluster }));
  const sovNarr = ctx.sovRows.filter(s => s.cluster === '__narrative__');
  const evidence = {
    brand: ctx.project.brand, domain: ctx.domain, narrative: ctx.project.narrative, seeds: u.seeds, competitors: ctx.competitorDomains,
    periods: ctx.periods.map(p => ({ key: p.key, label: p.label, live: p.live })),
    universe_size: u.rows.length, class_counts: Object.fromEntries(Object.entries(classes).map(([k, v]) => [k, v.length])),
    class_examples: Object.fromEntries(Object.entries(classes).map(([k, v]) => [k, top(v, 12)])),
    programmatic_templates: (u.templates || []).slice(0, 10).map(t => ({ template: t.template, members: t.members.length, volume: t.volume, examples: t.members.slice(0, 5) })),
    narrative_sov: sovNarr.filter(s => s.period === 'B').map(s => ({ domain: s.domain, sov_pct: s.sov, share_pct: s.share })),
    narrative_sov_note: 'Current share of voice. null = not measured, NOT zero. Do not compare it with any earlier figure: use like_for_like_sov for change.',
    like_for_like_sov: ctx.compTrend && ctx.compTrend.keywords ? { keywords: ctx.compTrend.keywords, of: ctx.compTrend.of, A: ctx.compTrend.A, B: ctx.compTrend.B, method: ctx.compTrend.method } : 'not available — make no claim about share-of-voice change',
    estimated_organic: Object.fromEntries(Object.entries(ctx.organic || {}).map(([d, o]) => [d, o && o.periods])),
    estimated_organic_note: 'DataForSEO monthly estimate, one method for all domains and periods; a third-party estimate, not real traffic.',
    market_leaders: ctx.leaders ? ctx.leaders.leaders.slice(0, 10) : undefined,
    market_leaders_note: 'Every site in the fetched Google results, named competitors or not. Name who really holds the demand.',
    brand_like_for_like_trend: ctx.brandTrend ? { source: ctx.brandTrend.source, A_sov_pct: ctx.brandTrend.A && ctx.brandTrend.A.sov, B_sov_pct: ctx.brandTrend.B && ctx.brandTrend.B.sov } : 'not available',
    clusters: ctx.clusterSov.slice(0, 18),
    movement: ctx.movementSummary
  };
  const schema = `{
  "narrative_summary": "5-7 sentences: who owns the narrative now, what changed and why, only where the evidence measures a change (with numbers from the evidence)",
  "class_insights": {"primary": "", "secondary": "", "long_tail": "", "question": "", "new": "", "emerging": "", "location": "", "merchant": "", "programmatic": ""},
  "cluster_insights": [{"cluster": "cluster name from evidence", "owner": "domain leading it", "insight": "", "opportunity": "high|medium|low"}],
  "threats": ["competitor moves visible in the data"],
  "opportunities": ["specific keyword groups to pursue, naming keywords from the evidence"]
}`;
  const r = await call('keywords', assignment, `You are the Keyword & Share-of-Voice analyst. Interpret the measured keyword universe, clusters and SOV. ${ctx.periods.length > 1 ? 'Explain ownership of the narrative and its movement between the two periods, using like_for_like_sov for any change.' : 'This is a health audit on one date: explain who owns the narrative now. Use estimated_organic for any change over the studied months; make no other claim about movement.'}`,
    `EVIDENCE:\n${JSON.stringify(evidence)}\n\nReturn JSON:\n${schema}`, { maxTokens: 9000, verify: schema });
  const out = r.data || {};
  out.review = r.review;
  const clusterNames = new Set(ctx.clusterSov.map(c => c.cluster));
  out.cluster_insights = (out.cluster_insights || []).filter(c => clusterNames.has(c.cluster));
  out.unverified_numbers = numbersGuard(out.narrative_summary, JSON.stringify(evidence));
  return { output: out, meta: r };
}

/* ---- strategist ------------------------------------------------------------------------- */
async function strategyAgent(ctx, assignment, cands, baseline) {
  const evidence = {
    brand: ctx.project.brand, domain: ctx.domain, category: ctx.project.category, narrative: ctx.project.narrative, geo: ctx.project.geo,
    authority: ctx.links ? { brand: ctx.links.brand && { dr: ctx.links.brand.dr, refdomains: ctx.links.brand.refdomains }, competitors: (ctx.links.competitors || []).map(c => ({ domain: c.domain, dr: c.dr, refdomains: c.refdomains })) } : 'not measured',
    sov_now: ctx.sovRows.filter(s => s.cluster === '__narrative__' && s.period === 'B').map(s => ({ domain: s.domain, sov_pct: s.sov })),
    candidates: cands.slice(0, 260).map(c => ({ k: c.keyword, cl: c.cluster, cls: c.classes.filter(x => x !== 'seed'), v: c.volume, kd: c.kd, cur: c.current, comp: c.best_competitor, tgt: c.target, gain: c.gain_clicks, m: c.months, needs_page: c.needs_page, url: c.url })),
    code_baseline: baseline.map(b => b.keyword).slice(0, 60),
    programmatic_templates: (ctx.universe.templates || []).slice(0, 8).map(t => ({ template: t.template, members: t.members.length, volume: t.volume })),
    recent_search_changes: recentChanges()
  };
  const schema = `{
  "portfolio": [{"keyword": "must be a candidate 'k'", "role": "primary|secondary|long_tail|question|location|merchant|programmatic|emerging", "target_position": 1, "page": "existing URL from 'url' or 'new: /suggested-slug'", "rationale": "one sentence, data-based"}],
  "horizon_months": 12,
  "themes": [{"name": "", "keywords": ["candidate keywords"], "angle": "content/positioning angle that wins this cluster"}],
  "content_plan": [{"page": "URL or new: /slug", "type": "landing|category|product|guide|comparison|location|programmatic-template|faq", "targets": ["keywords"], "brief": "what the page must contain to outrank the current top results"}],
  "link_plan": ["specific link-building moves tied to the clusters"],
  "rationale": "why this combination maximises the brand's share of voice for the narrative, versus the code baseline",
  "risks": [""]
}`;
  const r = await call('strategy', assignment, `You are the Keyword Strategist. Choose the COMBINATION of keywords (40–80) that gives the brand the largest achievable share of voice for the narrative within a realistic horizon. Balance quick wins (positions 4–20, low KD) with the head terms that define the narrative, cover every important cluster, include location / merchant / programmatic plays where the data supports them, and avoid cannibalising pages. ONE PAGE PER INTENT CLUSTER ('cl'): spelling, plural, word-order and synonym variants ("scooty price", "scooter price", "e scooter price") belong on the SAME page — never propose separate pages for them (that creates doorway pages and cannibalisation). Use the candidate metrics: v=volume, kd=difficulty, cur=brand position, comp=best competitor position, tgt=suggested target, gain=modelled monthly clicks gained, m=months to target.`,
    `EVIDENCE:\n${JSON.stringify(evidence)}\n\nReturn JSON:\n${schema}`, { maxTokens: 9000, noEngineFallback: true });
  const out = r.data || {};
  const byKw = new Map(cands.map(c => [c.keyword, c]));
  const picks = [];
  for (const p of out.portfolio || []) {
    const c = byKw.get(String(p.keyword || '').toLowerCase().trim());
    if (!c || picks.some(x => x.keyword === c.keyword)) continue;
    let tgt = Math.round(Number(p.target_position) || c.target);
    tgt = Math.max(1, Math.min(20, tgt));
    if (c.current != null && tgt > c.current) tgt = c.current;
    picks.push({ ...c, target: tgt, role: p.role || 'secondary', page: p.page || c.url || '', why: p.rationale || '' });
  }
  out.dropped = (out.portfolio || []).length - picks.length;
  // Code-enforced: one content-plan page per intent cluster. Entries whose
  // targets fall in a cluster already planned are merged into that page.
  const clusterOf = k => (byKw.get(String(k).toLowerCase().trim()) || {}).cluster || String(k).toLowerCase();
  const merged = new Map();
  for (const c of out.content_plan || []) {
    const cl = clusterOf((c.targets || [])[0] || c.page);
    const m = merged.get(cl);
    if (m) { m.targets = [...new Set([...(m.targets || []), ...(c.targets || [])])]; m.merged = (m.merged || 0) + 1; }
    else merged.set(cl, { ...c, cluster: cl, targets: [...(c.targets || [])] });
  }
  out.content_plan_merged = (out.content_plan || []).length - merged.size;
  out.content_plan = [...merged.values()];
  out.portfolio = picks;
  out.horizon_months = [6, 9, 12, 18].includes(Number(out.horizon_months)) ? Number(out.horizon_months) : 12;
  return { output: out, meta: r };
}

/* ---- work-plan narrative ----------------------------------------------------------------- */
async function workplanAgent(ctx, assignment, plan, target) {
  const sprints = plan.sprints.slice(0, 12).map(s => ({ n: s.n, start: s.start, end: s.end, tasks: s.tasks.map(t => `${t.id} [${t.owner} ${t.hours}h] ${t.title}`).slice(0, 25) }));
  const base = { brand: ctx.project.brand, target, totals: plan.totals, capacity_hours_per_sprint: plan.capacity, sprint_days: plan.sprint_days, sprints };
  const schema = `{
  "overview": "how the plan reaches the target, in 4-5 sentences",
  "sprints": [{"n": 1, "goal": "", "deliverables": [""], "kpi": "measurable check at sprint end"}],
  "team": [{"role": "Dev|SEO|Content", "responsibilities": ""}],
  "governance": ["reporting cadence, re-audit dates, decision points"],
  "dependencies": [""]
}`;
  const SYS = 'You are the SEO Work-plan Planner. The tasks and their sprint placement are already scheduled by capacity; write the goal, deliverables and KPI for each sprint and the governance around it. Do not move tasks between sprints.';
  // Written in parallel groups of 4 sprints (one long reply was the slowest step of a run).
  // Every group sees the WHOLE schedule, so goals and KPIs build on each other; the first
  // group also writes the overview, team, governance and dependencies. Sprints are merged by n.
  const size = Number(require('../db').getSetting('workplan_group') || 4);
  const groups = [];
  for (let i = 0; i < sprints.length; i += size) groups.push(sprints.slice(i, i + size).map(x => x.n));
  if (groups.length <= 1) {
    const r = await call('workplan', assignment, SYS, `EVIDENCE:\n${JSON.stringify(base)}\n\nReturn JSON:\n${schema}`, { maxTokens: 8000, verify: schema });
    return { output: { ...(r.data || {}), review: r.review }, meta: r };
  }
  const res = await Promise.all(groups.map((ns, gi) => {
    const note = gi === 0
      ? `Write "overview", "team", "governance" and "dependencies" for the WHOLE plan, and "sprints" entries ONLY for sprints ${ns.join(', ')} (the other sprints are written in parallel).`
      : `Write "sprints" entries ONLY for sprints ${ns.join(', ')} (the other sprints, the overview, team and governance are written in parallel); leave the other fields empty.`;
    const once = () => call('workplan', assignment, SYS, `EVIDENCE:\n${JSON.stringify({ ...base, write_now: note })}\n\nReturn JSON:\n${schema}\n${note}`, { maxTokens: gi === 0 ? 6000 : 4000, verify: schema });
    return once().catch(() => once()).then(r => ({ gi, ns, r }), e => ({ gi, ns, r: { data: {}, cost: 0, review: { failed_part: String(e.message).slice(0, 120) } } }));
  }));
  const out = { overview: '', sprints: [], team: [], governance: [], dependencies: [] };
  let meta = null;
  const reviews = [];
  for (const { gi, ns, r } of res.sort((a, b) => a.gi - b.gi)) {
    const d = r.data || {};
    if (gi === 0) { out.overview = d.overview || ''; out.team = d.team || []; out.governance = d.governance || []; out.dependencies = d.dependencies || []; }
    out.sprints.push(...(d.sprints || []).filter(x => ns.includes(Number(x.n))));
    if (!meta) meta = { ...r }; else { meta.cost = (meta.cost || 0) + (r.cost || 0); }
    if (r.review) reviews.push(r.review);
  }
  out.sprints.sort((a, b) => a.n - b.n);
  // A sprint that no group wrote (a part failed twice) gets its goal from its own tasks.
  for (const sp of sprints) if (!out.sprints.some(x => Number(x.n) === sp.n)) out.sprints.push({ n: sp.n, goal: `Deliver: ${sp.tasks.slice(0, 3).map(t => t.replace(/^\S+ \[[^\]]+\] /, '')).join('; ')}`, deliverables: sp.tasks.slice(0, 8), kpi: 'Tasks closed and re-verified by the next SEOAudit++ run', defaulted: true });
  out.sprints.sort((a, b) => a.n - b.n);
  out.review = { parts: reviews.length, issues: reviews.reduce((a, x) => a + (x.issues || 0), 0), accepted: reviews.reduce((a, x) => a + (x.accepted || 0), 0), rejected: reviews.reduce((a, x) => a + (x.rejected || 0), 0), written_by: (reviews[0] || {}).written_by, checked_by: (reviews[0] || {}).checked_by, by_part: reviews };
  return { output: out, meta };
}

/* ---- report designer (Anthropic Sonnet) ----------------------------------------------------- */
const DEFAULT_DESIGN = {
  theme: { primary: '#1F3A93', accent: '#F2994A', dark: '#14213D', light: '#F4F6FB', positive: '#2E9D6B', negative: '#D64545', neutral: '#8A94A6', font_heading: 'Calibri', font_body: 'Calibri' },
  cover: { title: 'SEOAudit++ Audit & Remedy Report', subtitle: '', tagline: 'Measured, prioritised, and planned to target' },
  executive_summary: [], headlines: {}, callouts: [], slide_order: ['cover', 'summary', 'scorecard', 'impact', 'sov', 'movement', 'keywords', 'strategy', 'targets', 'technical', 'meta', 'backend', 'schema', 'onpage', 'backlinks', 'code', 'local', 'merchant', 'workplan', 'appendix']
};
async function designerAgent(ctx, assignment, digest) {
  if (!assignment || assignment.provider === 'none') return { output: { ...DEFAULT_DESIGN, cover: { ...DEFAULT_DESIGN.cover, subtitle: `${ctx.project.brand} · ${ctx.domain}` }, source: 'built-in design (no model key)' } };
  const schema = `{
  "theme": {"primary": "#hex", "accent": "#hex", "dark": "#hex", "light": "#hex", "positive": "#hex", "negative": "#hex", "neutral": "#hex", "font_heading": "one of: Calibri, Aptos, Arial, Georgia, Cambria, Verdana, Trebuchet MS", "font_body": "same rule"},
  "cover": {"title": "", "subtitle": "", "tagline": ""},
  "executive_summary": ["3-5 short paragraphs for a CMO, numbers copied from the digest"],
  "headlines": {"scorecard": "insight-led headline", "impact": "", "sov": "", "movement": "", "keywords": "", "strategy": "", "targets": "", "technical": "", "meta": "", "backend": "", "schema": "", "onpage": "", "backlinks": "", "code": "", "local": "", "merchant": "", "workplan": ""},
  "callouts": [{"section": "section key", "text": "one-line takeaway with a number from the digest"}],
  "slide_order": ["cover","summary","scorecard","impact","sov","movement","keywords","strategy","targets","technical","meta","backend","schema","onpage","backlinks","code","local","merchant","workplan","appendix"],
  "chart_notes": {"section key": "which comparison the chart should emphasise"}
}`;
  const r = await call('designer', assignment, `You are the Report Designer. You art-direct the downloadable report (Word, PDF, Excel, PowerPoint) so it reads like a top-tier consultancy deliverable: a colour system with accessible contrast (text on primary ≥ 4.5:1), insight-led headlines (state the "so what", not the topic), a storyline that moves from health → impact → share of voice → strategy → plan. Choose a palette that suits the brand's category. Every number you write must appear in the digest.`,
    `DIGEST:\n${JSON.stringify(digest)}\n\nReturn JSON:\n${schema}`, { maxTokens: 6000, json: true });
  const out = { ...DEFAULT_DESIGN, ...(r.data || {}) };
  out.theme = { ...DEFAULT_DESIGN.theme, ...((r.data || {}).theme || {}) };
  for (const [k, v] of Object.entries(out.theme)) if (!/font/.test(k) && !/^#[0-9a-f]{6}$/i.test(String(v))) out.theme[k] = DEFAULT_DESIGN.theme[k];
  // Only fonts that ship with Office on BOTH Windows and macOS — "Segoe UI" is
  // Windows-only and falls back to a serif on a Mac.
  const SAFE = ['Calibri', 'Aptos', 'Arial', 'Georgia', 'Cambria', 'Verdana', 'Trebuchet MS'];
  for (const k of ['font_heading', 'font_body']) if (!SAFE.includes(out.theme[k])) out.theme[k] = k === 'font_heading' ? 'Aptos' : 'Calibri';
  out.unverified_numbers = numbersGuard(JSON.stringify([out.executive_summary, out.headlines, out.callouts]), JSON.stringify(digest));
  // A headline carrying a number the digest does not contain is replaced, not shipped.
  for (const [k, h] of Object.entries(out.headlines || {})) if (numbersGuard(h, JSON.stringify(digest)).length) out.headlines[k] = '';
  out.callouts = (out.callouts || []).filter(c => !numbersGuard(c.text, JSON.stringify(digest)).length);
  out.source = `${r.model} (${r.provider})`;
  return { output: out, meta: r };
}

module.exports = { auditAgent, keywordAgent, strategyAgent, workplanAgent, designerAgent, DEFAULT_DESIGN, numbersGuard, models };
