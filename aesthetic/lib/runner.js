// Runs one agent: evidence → prompt → model → verification → stored result.
//
// The contract that makes this app useful rather than decorative is in here:
// an aspect agent must return OPTIONS, every option must cite the measurement
// of the brand's own site (an E-id) AND the reference it learned from (an
// R-id), and every option must be specified in numbers. Anything that fails
// those tests is moved to `unverified` rather than shown as a recommendation.
'use strict';
const path = require('path');
const fs = require('fs');
const E = require('./evidence');
const { byKey, ASPECT_KEYS, OPTION_RULES } = require('./agents');
const models = require('./models');
const catalogue = require('./catalogue');
const llm = require('./llm');
const config = require('./config');
const cancel = require('./cancel');

const BUILDERS = { type: E.type, rhythm: E.rhythm, cta: E.cta, transitions: E.transitions,
  buttons: E.buttons, aesthetics: E.aesthetics, brand: E.brand, reference: E.reference,
  artdirection: E.artdirection, critic: E.critic, architect: E.architect,
  visualdirector: E.visualdirector, visualcopy: E.visualcopy };

const RULES = `
EVIDENCE RULES — these are enforced by the system after you answer:
• Every design option must cite at least one E-id (a measurement of the brand's own site) AND at least one R-id (a measurement of, or a provenance record for, a reference site) in "evidence_refs". An option that cites nothing real is moved out of the report as "unverified".
• Use the measured numbers exactly as given. Never invent a page, a colour, a font, a competitor, a reference site or a figure. If you need a measurement that is not in the evidence, say so in "data_gaps" instead of estimating it as fact.
• The score is computed by Aesthetic+ from the measurements. Explain it; do not change it.
• Where the brand guideline document states a mandate, it is a HARD constraint. You may propose how to use the mandated typeface or colour brilliantly; you may not propose replacing it, unless you flag that explicitly as a guideline change and say what it costs.

HOW TO DESIGN
${OPTION_RULES.map(r => '• ' + r).join('\n')}
• Accessibility is not a section at the end: every option must already pass WCAG 2.2 AA on contrast (4.5:1 body, 3:1 large text and control boundaries) and target size, and must state what it does for prefers-reduced-motion.
• Performance is part of the design: say what each option costs in kilobytes and main-thread time, and never propose something whose cost you have not stated.
• Write in clear, professional English, as a senior designer briefing a client and a developer at the same time. No filler, no adjective stacks, no generic best-practice lists the evidence does not support.`;

const ASPECT_SCHEMA = (agent, n) => `
OUTPUT — reply with ONE JSON object and nothing else (no markdown fences, no prose outside it):
{
  "headline": "one sentence a CMO can read in five seconds",
  "current_state": "4-7 sentences on what the brand's site does today for this aspect, with the measured numbers, and what that makes the site feel like",
  "score_commentary": "why the measured score is what it is",
  "benchmark": "what the award-winning and category-leading references in the corpus do about this aspect — the patterns, with R-ids",
  "gap": "the honest distance between the two, and where the brand can win",
  "strengths": ["what the site already does well for this aspect — do not invent these"],
  "options": [
    {
      "ref": "O1",
      "name": "two or three words a client will remember",
      "one_liner": "the idea in one sentence",
      "mood": ["three", "adjectives", "max"],
      "suits": "the kind of brand this direction is right for",
      "why_it_fits_brand": "tied to the brand DNA, the guideline mandates and the category",
      "inspiration": [ { "ref": "R3", "site": "host", "take": "exactly what is being learned", "leave": "what is deliberately not being copied" } ],
      "evidence_refs": ["E2", "R3"],
      ${agent.specSchema},
      "tokens": [ { "name": "--token-name", "value": "", "note": "" } ],
      "code": { "css": "real, pasteable CSS — no placeholders", "html": "markup where the option needs it, else ''", "js": "only where it is genuinely required, else ''" },
      "preview": { "html": "a SELF-CONTAINED demonstration of this option — a short page of real markup (nav, a heading, a paragraph, the controls this option governs) using the brand's OWN headings, copy and button labels from the evidence, with the class names your CSS above targets. No <script>, no external images, no lorem ipsum. This is what the client will look at when choosing between your options, so make it show the idea at a glance.", "css": "any extra CSS the demonstration needs beyond code.css (layout for the demo itself), else ''", "note": "one line on what to look at in it" },
      "minute_details": [ "the small decisions that separate this from a generic version: optical corrections, edge cases, the value at 320px, the behaviour on a slow connection" ],
      "alternatives": [ { "when": "the condition", "instead": "what to do instead", "why": "" } ],
      "accessibility": "contrast figures, target sizes, focus behaviour, reduced-motion behaviour — as numbers",
      "performance_cost": "added KB and main-thread milliseconds, and the effect on LCP/INP/CLS",
      "risks": ["what could go wrong"],
      "effort": "S|M|L",
      "acceptance_criteria": ["how a tester confirms this was built correctly — each one measurable"]
    }
  ],
  "recommendation": { "option": "O2", "why": "", "runner_up": "O4", "runner_up_wins_when": "" },
  "implementation_order": ["what to build first, and why"],
  "data_gaps": ["what could not be measured and why"]
}
Produce exactly ${n} options, genuinely different from one another, best first.

LENGTH DISCIPLINE — you have a fixed output budget and being cut off mid-option loses that option entirely. Spend it evenly:
• Every option gets the same room. Do not write option 1 at three times the length of option ${n}.
• "code.css" at most 45 lines per option, and only the lines that carry the idea — the Implementation Engineer writes the full files later, on request.
• "preview.html" at most 60 lines — enough to show the idea, not a rebuild of the site.
• "code.html" and "code.js" only where the option cannot be expressed without them; otherwise "".
• "minute_details" at most 6 entries, "alternatives" at most 4, "acceptance_criteria" at most 6, "risks" at most 4, "tokens" at most 20.
• "specimen" and "specimens" are lists of VALUES, not prose: a hex, a keyword, a length, a line of CSS. No sentences in them, and at most 5 entries in "specimens".
• Prose fields ("one_liner", "why_it_fits_brand", "accessibility", "performance_cost") one to three sentences.
• Finish the JSON. A complete object with ${n} lean options is worth far more than an elegant one that stops halfway.`;

const SUPPORT_SCHEMA = extra => `
OUTPUT — reply with ONE JSON object and nothing else (no markdown fences, no prose outside it):
{
  "headline": "one sentence",
  "summary": "5-8 sentences",
  "findings": [ { "id": "F1", "title": "", "detail": "", "evidence_refs": ["E1"], "so_what": "what this means for the design work" } ],
  ${extra},
  "data_gaps": [""]
}`;

function brief(site) {
  const c = site.client, pages = E.pagesOf(site.brand), mob = E.mobileOf(site.brand);
  const stack = ((pages[0] || {}).collect || {}).stack || {};
  const disc = (site.refs && site.refs.discovery) || {};
  return [
    `Brand: ${c.brand}`,
    `Category: ${c.category || '(not given)'}`,
    `Website: ${c.url || 'none — the brand has no website yet, so this study designs the site it will have'}`,
    `Competitors given: ${(c.competitors || []).join(', ') || '(none)'}`,
    `Font family per the brand guidelines: ${c.font_family || '(none given)'}`,
    `Brand guideline document: ${(site.guideline && site.guideline.text) ? `uploaded (${site.guideline.filename || 'file'})` : 'not supplied'}`,
    `Date: ${new Date().toISOString().slice(0, 10)}`,
    `Measured: ${pages.length} pages in desktop Chrome at 1440x900, ${mob.length} at 390x844 on a phone profile`,
    `Reference corpus: ${disc.chosen || 0} sites (${Object.entries(disc.byClass || {}).filter(([, v]) => v).map(([k, v]) => `${v} ${k}`).join(', ')}), of which ${(site.refs && site.refs.measured || []).length} were opened and measured`,
    `Site is built with: ${(stack.detected || []).join(', ') || 'stack not detected'}`
  ].join('\n');
}

/* The brand brief, once it exists, is prepended to every aspect agent's prompt:
   six specialists designing against six different readings of the brand is how
   an incoherent site happens. */
function brandContext(site) {
  const b = site.brandResult;
  if (!b) return '';
  const dna = b.brand_dna || {};
  return ['BRAND BRIEF — established by the Brand & Guideline Study. Design against THIS:',
    `What it sells: ${dna.what_it_sells || '?'}`,
    `Audience: ${dna.audience || '?'}`,
    `Promise: ${dna.promise || '?'}`,
    `Tone: ${dna.tone || '?'}`,
    `Category conventions: ${(dna.category_conventions || []).join('; ')}`,
    `HARD constraints (may not be broken): ${((b.constraints || {}).hard || []).join(' | ') || 'none stated'}`,
    `SOFT constraints (the present implementation, changeable): ${((b.constraints || {}).soft || []).join(' | ') || 'none stated'}`,
    `Guideline mandates: ${(b.guideline_mandates || []).map(m => `${m.item}: ${m.mandate}${m.hard ? ' [HARD]' : ''}`).join(' | ') || 'none'}`,
    `Font reality: ${JSON.stringify(b.font_reality || {})}`,
    `The opportunity: ${b.opportunity || ''}`, ''].join('\n');
}
function referenceContext(site) {
  const r = site.referenceResult;
  if (!r) return '';
  return ['REFERENCE BRIEF — established by the Reference Corpus Assessment:',
    `Patterns that matter: ${(r.patterns || []).slice(0, 12).map(p => `[${p.aspect}] ${p.pattern} (${p.how_common}${p.transfers_to_brand === false ? ', does NOT transfer' : ''}) seen on ${(p.seen_on || []).join(',')}`).join(' | ')}`,
    `Top references to study: ${(r.top_references || []).slice(0, 8).map(t => `${t.ref} ${t.site}: take ${t.take}`).join(' | ')}`,
    `Wrong lessons for this brand: ${(r.wrong_lessons || []).map(w => `${w.ref}: ${w.why_not}`).join(' | ') || 'none flagged'}`, ''].join('\n');
}

function buildPrompt(agent, site, ev, opts = {}) {
  const isAspect = ASPECT_KEYS.includes(agent.key);
  const n = opts.optionCount || 6;
  const system = [
    agent.role, '',
    `OBJECTIVE: ${agent.objective}`, '',
    'WORKFLOW — follow these steps in order:',
    ...agent.workflow.map((s, i) => `${i + 1}. ${s}`),
    RULES,
    agent.stage === 'render' ? '\nDIRECTING A BUILD\n' + require('./agents').RENDER_RULES.map(r => '• ' + r).join('\n') : '',
    isAspect ? ASPECT_SCHEMA(agent, n) : SUPPORT_SCHEMA(agent.extraSchema)
  ].join('\n');

  const parts = ['CLIENT BRIEF', brief(site), ''];
  if (isAspect) { parts.push(brandContext(site)); parts.push(referenceContext(site)); }
  parts.push(ev.score == null
    ? `This agent is not scored.`
    : `MEASURED SCORE for ${agent.name}: ${ev.score}/100 — computed by Aesthetic+ in code from: ${ev.scoreNote}`, '');
  parts.push(E.noSite(site)
    ? `EVIDENCE — ${site.client.brand} has no website, so these ${ev.facts.list.length} facts are what the brand supplied (Form 1, its guideline, its competitors). They take the place of measurements: cite these E-ids:`
    : `EVIDENCE — ${ev.facts.list.length} measurements of ${site.client.brand}'s own site. Cite these E-ids:`,
    ev.facts.render(opts.factBudget || 52000), '');
  if (ev.refs && ev.refs.list.length) {
    parts.push(`REFERENCE CORPUS — ${ev.refs.list.length} records. Cite these R-ids:`,
      ev.refs.render(opts.refBudget || 34000), '');
  }
  if ((ev.images || []).length) parts.push(`SCREENSHOTS: ${ev.images.length} images of the brand's site are attached — ${ev.images.map(i => i.what).join('; ')}. Look at them: the measurements tell you the values, the pictures tell you what they add up to.`, '');
  parts.push('Now produce the JSON object.');
  return { system, user: parts.join('\n') };
}

// ---------------------------------------------------------- verification --
const SEV = ['critical', 'high', 'medium', 'low'];
const asArray = x => Array.isArray(x) ? x : (x == null ? [] : [x]);

function verify(agentKey, out, ev) {
  const eIds = ev.facts.ids;
  const rIds = ev.refs ? ev.refs.ids : new Set();
  const refsOf = x => asArray(x).map(r => String(r || '').trim().toUpperCase().replace(/^\[|\]$/g, ''));
  const kept = [], dropped = [];

  if (ASPECT_KEYS.includes(agentKey)) {
    asArray(out.options).forEach((o, i) => {
      if (!o || typeof o !== 'object') return;
      o.ref = o.ref || `O${i + 1}`;
      const refs = refsOf(o.evidence_refs);
      const insp = asArray(o.inspiration).flatMap(x => refsOf(x && x.ref));
      const e = refs.filter(r => eIds.has(r));
      const r = [...new Set([...refs, ...insp])].filter(x => rIds.has(x));
      o.evidence_refs = [...e, ...r];
      o.cited = { brand: e.length, reference: r.length };
      // An option is a recommendation only if it is anchored at both ends: to
      // what this site actually is, and to something that actually exists.
      const reasons = [];
      if (!e.length) reasons.push('cites no measurement of the brand\'s own site');
      if (!r.length) reasons.push('cites no reference site');
      if (!o.spec || (typeof o.spec === 'object' && !Object.keys(o.spec).length)) reasons.push('has no specification');
      if (reasons.length) dropped.push({ ...o, reason: reasons.join('; ') });
      else kept.push(o);
    });
    out.options = kept;
    out.unverified = dropped;
    // A recommendation pointing at a dropped option is not a recommendation —
    // and `recommendation` sits after `options` in the schema, so it is the
    // first thing a truncated reply loses. The options are ordered best-first,
    // so fall back to the first one and say that is what happened.
    const have = new Set(kept.map(o => o.ref));
    if (!out.recommendation || !out.recommendation.option) {
      if (kept.length) out.recommendation = { option: kept[0].ref,
        why: 'The agent did not state a recommendation (its reply was cut short). This is the option it placed first, which the brief asks it to order best-first.',
        runner_up: kept[1] ? kept[1].ref : null, inferred: true };
    } else if (!have.has(out.recommendation.option)) {
      out.recommendation = { ...out.recommendation, option: kept.length ? kept[0].ref : null,
        note: `the originally recommended option was not verified; showing ${kept.length ? kept[0].ref : 'nothing'}` };
    }
  }

  asArray(out.findings).forEach((f, i) => {
    if (!f || typeof f !== 'object') return;
    f.id = f.id || `F${i + 1}`;
    f.evidence_refs = refsOf(f.evidence_refs).filter(x => eIds.has(x) || rIds.has(x));
    if (f.severity) f.severity = SEV.includes(String(f.severity).toLowerCase()) ? String(f.severity).toLowerCase() : 'medium';
  });
  if (Array.isArray(out.findings)) {
    const good = out.findings.filter(f => (f.evidence_refs || []).length);
    out.unverifiedFindings = out.findings.filter(f => !(f.evidence_refs || []).length);
    out.findings = good;
  }
  return out;
}

// ---------------------------------------------------------------- images --
function loadImages(ev, dir, cap) {
  const out = [];
  for (const im of (ev.images || []).slice(0, cap)) {
    try {
      const file = path.join(dir, im.file);
      if (!fs.existsSync(file)) continue;
      const b = fs.readFileSync(file);
      if (b.length > 4.5e6) continue;                 // a 5 MB screenshot helps nobody
      out.push(`data:image/jpeg;base64,${b.toString('base64')}`);
    } catch { /* skip */ }
  }
  return out;
}

// ---------------------------------------------------------- continuation --
/* For every agent whose reply grows with the work — pages, sections, options,
   verdicts — where its list lives, how an item is identified, and what to ask
   for when the reply was cut off before the end. */
const at = (o, keys) => keys.reduce((x, k) => (x && typeof x === 'object' ? x[k] : undefined), o);
function fillMissing(into, from) {
  if (!into || !from || typeof into !== 'object' || typeof from !== 'object') return;
  for (const [k, v] of Object.entries(from)) {
    const have = into[k];
    if (have == null || have === '' || (Array.isArray(have) && !have.length && Array.isArray(v))) into[k] = v;
  }
}
function listShape(keys, label, id, ask) {
  return { label, id: x => { try { return id(x) || null; } catch { return null; } }, ask, container: keys.slice(0, -1),
    get: o => { const v = at(o, keys); return Array.isArray(v) ? v : []; },
    set: (o, list) => {
      let x = o;
      for (const k of keys.slice(0, -1)) { if (!x[k] || typeof x[k] !== 'object') x[k] = {}; x = x[k]; }
      x[keys[keys.length - 1]] = list;
    } };
}
const CONTINUE = {
  architect: listShape(['architecture', 'pages'], 'pages', p => p.key || p.name,
    () => 'Plan the REMAINING pages of the site — every page your plan would still have included, existing and new — each with all its sections; then the navigation and the flows if you had not given them yet.'),
  critic: listShape(['verdicts'], 'verdicts', v => (v.aspect && v.option ? `${v.aspect}:${v.option}` : null),
    () => 'Give verdicts on the REMAINING options — every option of every aspect you have not reviewed yet — then cross_cutting and biggest_implementation_risk if you had not reached them.'),
  artdirection: listShape(['directions'], 'directions', d => d.ref,
    () => 'Give the REMAINING directions, then the recommendation and the rollout if you had not reached them.'),
  visualdirector: listShape(['direction', 'pages'], 'pages', p => p.page,
    () => 'Direct the REMAINING pages of the build — every page in the evidence you have not directed yet, with every one of its sections.'),
  visualcopy: listShape(['copy', 'pages'], 'pages', p => p.page,
    () => 'Write the REMAINING pages — every page in the evidence you have not written yet, with every one of its sections.'),
  __aspect: listShape(['options'], 'options', o => o.ref,
    (out, done, n) => `Produce options O${done + 1} to O${Math.max(done + 1, n)} — ${Math.max(1, n - done)} more, each genuinely different from the ones already given — then the recommendation, implementation_order and data_gaps if you had not reached them.`)
};

// -------------------------------------------------------------------- run --
/* The Design Critic reviews every option of every aspect — 37 of them on a
   real study, which took fourteen minutes in one reply and still ran out of
   room. It is run in parts of two aspects each, at the same time, and the
   verdicts joined: faster, and no part is cut. */
async function runAgent(agentKey, site, dir, opts = {}) {
  const aspects = Object.keys(site.aspectResults || {});
  if (agentKey === 'critic' && !opts.whole && aspects.length > 2) {
    const { mapLimit } = require('./pool');
    const groups = [];
    for (let i = 0; i < aspects.length; i += 2) groups.push(aspects.slice(i, i + 2));
    (opts.onLog || (() => {}))(`Design Critic: reviewing ${aspects.length} aspects in ${groups.length} parts at once`);
    const parts = await mapLimit(groups, 3, g => runAgentOnce(agentKey,
      { ...site, aspectResults: Object.fromEntries(g.map(k => [k, site.aspectResults[k]])) }, dir, { ...opts, whole: true }));
    const out = { ...parts[0].out };
    const cat = k => parts.flatMap(p => (p.out || {})[k] || []);
    out.verdicts = cat('verdicts');
    out.cross_cutting = cat('cross_cutting');
    out.findings = cat('findings');
    out.unverified = cat('unverified');
    out.unverifiedFindings = cat('unverifiedFindings');
    out.biggest_implementation_risk = [...new Set(parts.map(p => (p.out || {}).biggest_implementation_risk).filter(Boolean))].join(' ');
    const usage = parts.reduce((u, p) => ({ in: u.in + ((p.usage || {}).in || 0), out: u.out + ((p.usage || {}).out || 0), cost: u.cost + (p.cost || 0) }), { in: 0, out: 0, cost: 0 });
    out.meta = { ...(parts[0].out.meta || {}), parts: parts.length, tokens: usage,
      truncated: parts.some(p => (p.out.meta || {}).truncated), ms: Math.max(...parts.map(p => (p.out.meta || {}).ms || 0)) };
    return { out, score: null, cost: usage.cost, usage, model: parts[0].model, provider: parts[0].provider };
  }
  return runAgentOnce(agentKey, site, dir, opts);
}

async function runAgentOnce(agentKey, site, dir, { onLog = () => {}, onStream = null, optionCount = 6, budgetMs, pageCount, sectionCount } = {}) {
  const agent = byKey(agentKey);
  if (!agent) throw new Error(`Unknown agent ${agentKey}`);
  const build = BUILDERS[agentKey];
  if (!build) throw new Error(`No evidence builder for ${agentKey}`);
  cancel.throwIfCancelled(agent.name);

  const t0 = Date.now();
  const ev = build(site, dir);
  const model = models.modelFor(agentKey);
  const provider = models.providerFor(agentKey);
  const vision = models.supportsVision(agentKey);
  const images = vision ? loadImages(ev, dir, 8) : [];
  const isAspect = ASPECT_KEYS.includes(agentKey);
  // An aspect agent writes ~3,500 tokens per option plus the framing. Ask for
  // what the job needs, bounded by what the model can actually emit and by a
  // ceiling that keeps one agent from costing more than the rest combined.
  // The Critic and the Art Direction Lock do not write options — they REVIEW
  // every option the six specialists produced, so their output scales with how
  // many there are. A flat 14k gave the Critic room for ONE verdict out of
  // nineteen, and the rest of its work was thrown away as truncation.
  const reviewing = Object.values(site.aspectResults || {}).reduce((n, x) => n + ((x.options || []).length), 0);
  const opts = { pageCount, sectionCount };
  const perOption = (agentKey === 'cta' || agentKey === 'buttons') ? 6400 : 5200;
  const want = isAspect ? Math.min(52000, 6000 + optionCount * perOption)
    : (agentKey === 'critic' || agentKey === 'artdirection') ? Math.min(46000, 12000 + reviewing * 1500)
    // The architecture is one page-and-section stack per page of the site. A
    // flat ceiling truncated it at the fourth page, so it scales with how many
    // pages the plan has to cover.
    : agentKey === 'architect' ? Math.min(60000, 14000 + (opts.pageCount || 8) * 2600)
    // The render agents answer once per SECTION of the whole build, so their
    // ceiling scales with how many sections were ticked, not with page count.
    : (agentKey === 'visualdirector' || agentKey === 'visualcopy')
      ? Math.min(60000, 6000 + (opts.sectionCount || 40) * 260)
    : 14000;

  onLog(`${agent.name}: ${ev.facts.list.length} measurements${ev.refs ? ` + ${ev.refs.list.length} reference records` : ''}${images.length ? ` + ${images.length} screenshots` : (vision ? '' : ' (this model cannot see images)')}${((agentKey === 'critic' || agentKey === 'artdirection') && reviewing) ? `, reviewing ${reviewing} options` : ''} → ${models.nameOf(model)} on ${provider}`);

  const { system, user } = buildPrompt(agent, site, ev, { optionCount });
  const r = await llm.chat({
    model, system, user, images,
    maxTokens: want,
    effort: (catalogue.PROFILES[agent.profile] || {}).effort || 'medium',
    temperature: isAspect ? 0.65 : 0.35,     // design work needs range; analysis does not
    budgetMs: budgetMs || config.num('agent_budget_minutes') * 60000,
    onStream,
    onRetry: (n, why) => onLog(`${agent.name}: retry ${n} — ${why}`, 'warn')
  });

  const keepRaw = (text, why) => {
    try { fs.writeFileSync(path.join(dir, `${agentKey}-reply-${Date.now()}.txt`), `# ${why}\n# model ${model} (${provider})\n\n${text || ''}`); }
    catch { /* disk */ }
  };
  const call = (user, extra = {}) => llm.chat({
    model, system, user, images, maxTokens: want,
    effort: (catalogue.PROFILES[agent.profile] || {}).effort || 'medium',
    temperature: isAspect ? 0.65 : 0.35,
    budgetMs: budgetMs || config.num('agent_budget_minutes') * 60000,
    onStream, onRetry: (n, why) => onLog(`${agent.name}: retry ${n} — ${why}`, 'warn'), ...extra
  });
  const addUsage = (a, b) => ({ in: ((a || {}).in || 0) + ((b || {}).in || 0), out: ((a || {}).out || 0) + ((b || {}).out || 0),
    cost: ((a || {}).cost || 0) + ((b || {}).cost || 0) });

  let out = llm.parseJSON(r.text);
  let usage = r.usage;
  let truncated = !!r.truncated;
  /* A reply that cannot be parsed at all is asked for again, in full — the
     same number of options, never fewer: asking for less is a cut too. */
  if (!out) {
    keepRaw(r.text, 'unparseable');
    onLog(`${agent.name}: the reply could not be parsed — asking again for the complete object`, 'warn');
    const r2 = await call(user + `\n\nIMPORTANT: your previous reply was not valid JSON${r.truncated ? ' (it ran out of room)' : ''}. Reply with ONE complete JSON object. Keep every prose field short so the whole object fits.`);
    usage = addUsage(usage, r2.usage);
    out = llm.parseJSON(r2.text);
    truncated = !!r2.truncated;
    if (!out) { keepRaw(r2.text, 'unparseable on the second attempt'); throw new Error(`${agent.name}: the model did not return usable JSON on either attempt (the raw replies are saved in the study folder)`); }
  }

  /* NOTHING IS LEFT CUT. When a reply ran out of room, the model is told which
     items it finished and asked for the rest — the last item, which the cut
     may have damaged, is redone — and the pieces are joined. Repeated until a
     reply arrives whole. */
  const shape = CONTINUE[agentKey] || (isAspect ? CONTINUE.__aspect : null);
  let rounds = 0;
  while (truncated && shape && rounds < 4) {
    rounds++;
    const list = shape.get(out);
    const done = list.slice(0, -1);
    const redo = list[list.length - 1];
    const ids = done.map(shape.id).filter(Boolean);
    onLog(`${agent.name}: the reply ran out of room after ${list.length} ${shape.label} — asking for the rest (part ${rounds + 1})`, 'warn');
    const more = await call(user + `\n\nCONTINUATION — your previous reply was cut off at the output limit. These ${shape.label} are COMPLETE and must NOT be repeated: ${ids.join(', ') || 'none'}.`
      + (redo ? ` The last one you started, ${shape.id(redo) || 'the final item'}, was cut off — write it again in full.` : '')
      + ` ${shape.ask(out, done.length, optionCount)} Reply with ONE JSON object of the SAME shape that contains only those, plus any top-level field you had not reached yet.`);
    usage = addUsage(usage, more.usage);
    const part = llm.parseJSON(more.text);
    if (!part) { keepRaw(more.text, 'continuation unparseable'); break; }
    shape.set(out, [...done, ...shape.get(part)].filter((x, i2, all) => !shape.id(x) || all.findIndex(y => shape.id(y) === shape.id(x)) === i2));
    // Fields the first part never reached (a recommendation, the navigation,
    // the voice note) are taken from the continuation, at both levels.
    fillMissing(out, part);
    if (shape.container.length) fillMissing(at(out, shape.container), at(part, shape.container));
    truncated = !!more.truncated;
    delete out.__repaired;
  }
  r.truncated = truncated;
  if (truncated) onLog(`${agent.name}: the reply was still incomplete after ${rounds + 1} parts — what arrived is kept`, 'warn');
  else if (rounds) onLog(`${agent.name}: complete in ${rounds + 1} parts`);
  if (out.__repaired && truncated) onLog(`${agent.name}: the reply was cut short and has been repaired — some items may be incomplete`, 'warn');

  out = verify(agentKey, out, ev);
  out.facts = ev.facts.list;
  out.refFacts = ev.refs ? ev.refs.list : [];
  out.refRows = ev.refRows || [];
  out.tables = ev.tables;
  out.scoreParts = ev.scoreParts;
  out.scoreNote = ev.scoreNote;
  out.screenshots = (ev.images || []).map(i => i.file);
  out.meta = { model, provider, modelName: models.nameOf(model), ms: Date.now() - t0, images: images.length,
    tokens: usage, truncated: !!r.truncated, repaired: !!out.__repaired, requested: optionCount };

  const n = (out.options || []).length, dropped = (out.unverified || []).length;
  if (ASPECT_KEYS.includes(agentKey)) {
    onLog(`${agent.name}: ${n} verified option${n === 1 ? '' : 's'} of ${optionCount} asked for${dropped ? `, ${dropped} unverified (${(out.unverified[0] || {}).reason})` : ''}, score ${ev.score ?? '—'}/100, ${Math.round((Date.now() - t0) / 1000)}s, $${((usage || {}).cost || 0).toFixed(4)}`);
  } else {
    onLog(`${agent.name}: done in ${Math.round((Date.now() - t0) / 1000)}s, $${((usage || {}).cost || 0).toFixed(4)}`);
  }
  return { out, score: ev.score, cost: (usage || {}).cost || 0, usage: usage || {}, model, provider };
}

module.exports = { runAgent, buildPrompt, verify, CONTINUE, fillMissing, BUILDERS, brief, brandContext, referenceContext, loadImages };
