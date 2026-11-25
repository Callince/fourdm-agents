// Runs one agent: evidence → prompt → model → verification → stored result.
'use strict';
const E = require('./evidence');
const { byKey } = require('./agents');
const models = require('./models');
const catalogue = require('./catalogue');
const llm = require('./llm');
const config = require('./config');
const cancel = require('./cancel');

const BUILDERS = {
  architecture: E.architecture, code: E.code, speed: E.speed, vitals: E.vitals, images: E.images, videos: E.videos,
  clickflow: E.clickflow, buttons: E.buttons, spell: E.spell, grammar: E.grammar, links: E.links, css: E.css,
  fonts: E.fonts, sections: E.sections, forms: E.forms, headerfooter: E.headerFooter, responsive: E.responsive
};

const RULES = `
EVIDENCE RULES — these are enforced by the system after you answer:
• Every finding must cite at least one evidence id (E1, E2 …) from the EVIDENCE list that supports it, in "evidence_refs". A finding that cites no valid id is automatically moved out of the report as "unverified".
• Use the measured numbers exactly as given. Never invent pages, URLs, elements, file names, figures, competitors or quotations. If you need a measurement that is not in the evidence, say so in "data_gaps" instead of estimating it as fact.
• The score is computed by WebTester+ from the measurements. Explain it; do not change it.

HOW TO JUDGE
• Weigh every issue from Google's angle (Search Essentials, Core Web Vitals, crawlability, page experience) AND the user's angle (clarity, speed, trust, effort to act). When they conflict, say so and choose the option that serves both.
• Severity: critical = broken, blocks users or indexing, or fails a Core Web Vital badly; high = measurable loss of traffic or conversions; medium = clear improvement; low = polish.
• Fixes must be specific enough for a developer to act on without asking: name the page, element/selector/file, and the exact change (attribute, value, rule, copy). Mark builder_ready: true when the fix is a code change the Builder can write.
• Write in clear, professional English. Be direct. No filler, no generic best-practice lists that the evidence does not support.`;

const SCHEMA = extra => `
OUTPUT — reply with ONE JSON object and nothing else (no markdown fences, no prose outside it):
{
  "headline": "one sentence a CMO can read in five seconds",
  "summary": "4–7 sentences: the state of this area, the biggest problems, the biggest opportunity, and how the brand compares with its competitors",
  "score_commentary": "why the measured score is what it is",
  "google_view": "2–4 sentences from Google's angle",
  "user_view": "2–4 sentences from the user's angle",
  "strengths": ["what the site already does well in this area"],
  "findings": [
    { "id": "F1", "severity": "critical|high|medium|low", "title": "short", "pages": ["/path"], "element": "selector, file, or copy",
      "evidence_refs": ["E3"], "detail": "what is wrong, with the measured numbers", "google_impact": "", "user_impact": "",
      "fix": "exactly what to change", "effort": "S|M|L", "builder_ready": true }
  ],
  "competitor_comparison": { "columns": ["Measure", "Brand", "competitor-host", "…"], "rows": [["…", "…", "…"]], "verdict": "where the brand stands" },
  "action_items": [
    { "priority": 1, "task": "", "owner": "developer|designer|content|seo|devops", "finding_ids": ["F1"], "acceptance_criteria": "how a tester confirms it is done", "builder_ready": true }
  ],
  "data_gaps": ["what could not be measured and why"]${extra ? ',\n  ' + extra : ''}
}
Up to 25 findings, most important first. Up to 12 action items, in priority order.`;

function brief(site) {
  const c = site.client, b = site.brand || {};
  const stack = (((b.pages || [])[0] || {}).collect || {}).stack || {};
  return [
    `Brand: ${c.brand}`, `Category: ${c.category || '(not given)'}`, `Website: ${c.url}`,
    `Competitors: ${(c.competitors || []).join(', ') || '(none given)'}`,
    `Audit date: ${new Date().toISOString().slice(0, 10)}`,
    `Measured: ${(b.pages || []).length} pages deep-tested in desktop Chrome, ${(b.mobile || []).length} on a throttled phone profile, ${((site.inventory || {}).pages || []).length} URLs inventoried`,
    `Language variant: ${(site.language || {}).variant || 'en-US'}`,
    `Stack detected: ${(stack.detected || []).join(', ') || 'unknown'}`
  ].join('\n');
}

// Fast mode asks for a tighter deliverable: the most important findings, stated
// briefly. Generation time is output length, so this is most of the speed-up
// in the analysis phase — and it keeps reasoning models inside their budget.
const BRIEF = `
FAST-MODE LIMITS (strict): at most 8 findings and 6 action items, the most important first; "detail", "fix", "google_impact" and "user_impact" one or two sentences each; competitor_comparison at most 6 rows; lists such as "corrections" at most 15 entries; the whole JSON under 1,800 words. Think briefly, then answer.`;

function buildPrompt(agent, site, ev) {
  const fast = (site.options || {}).speed !== 'thorough';
  const system = [
    agent.role, '',
    `OBJECTIVE: ${agent.objective}`, '',
    'WORKFLOW — follow these steps in order:',
    ...agent.workflow.map((s, i) => `${i + 1}. ${s}`),
    RULES,
    SCHEMA(agent.extraSchema),
    fast ? BRIEF : ''
  ].join('\n');
  const parts = [
    'CLIENT BRIEF', brief(site), '',
    (agent.key === 'spell' || agent.key === 'grammar')
      ? `SCORE for ${agent.name}: computed by WebTester+ AFTER your answer, from the number of corrections you list that are confirmed on the site, per 10 KB of copy. Do not state a number in score_commentary — describe what drives the score.`
      : `MEASURED SCORE for ${agent.name}: ${ev.score == null ? 'not scored (' + ev.scoreNote + ')' : ev.score + '/100'} — formula: ${ev.scoreNote}`, ''
  ];
  if (ev.diagram) parts.push('STARTING DIAGRAM built from the crawl (Mermaid) — correct and extend it:', ev.diagram, '');
  parts.push(`EVIDENCE — ${ev.facts.list.length} measured facts. Cite these ids:`, ev.facts.render(70000), '', 'Now produce the JSON object.');
  return { system, user: parts.join('\n') };
}

// ---------------------------------------------------------- verification --
const normText = s => String(s || '').toLowerCase().replace(/[’‘`]/g, "'").replace(/[“”]/g, '"').replace(/\s+/g, ' ').trim();
function corpusOf(site) {
  const chunks = [];
  for (const p of (site.brand && site.brand.pages) || []) for (const b of ((p.collect || {}).text) || []) chunks.push(b.t);
  for (const o of site.ocr || []) if (o.text) chunks.push(o.text);
  for (const m of ((site.language || {}).lt || {}).matches || []) chunks.push(m.block, m.sentence);
  return normText(chunks.join(' \n '));
}
const SEV = ['critical', 'high', 'medium', 'low'];

function verify(agentKey, out, ev, site) {
  const ids = ev.facts.ids;
  const refsOf = x => (Array.isArray(x) ? x : [x]).map(r => String(r || '').trim().toUpperCase().replace(/^\[|\]$/g, '')).filter(r => ids.has(r));
  const kept = [], dropped = [];
  (Array.isArray(out.findings) ? out.findings : []).forEach((f, i) => {
    if (!f || typeof f !== 'object') return;
    f.id = f.id || `F${i + 1}`;
    f.severity = SEV.includes(String(f.severity).toLowerCase()) ? String(f.severity).toLowerCase() : 'medium';
    f.evidence_refs = refsOf(f.evidence_refs);
    (f.evidence_refs.length ? kept : dropped).push(f);
  });
  kept.sort((a, b) => SEV.indexOf(a.severity) - SEV.indexOf(b.severity));
  out.findings = kept;
  out.unverified = dropped.map(f => ({ ...f, reason: 'cited no evidence id that exists' }));
  // Proof-reading claims are checked against the site's actual text: a
  // "correction" of a sentence that is not on the site is a hallucination.
  if ((agentKey === 'spell' || agentKey === 'grammar') && Array.isArray(out.corrections)) {
    const corpus = corpusOf(site);
    const good = [], bad = [];
    // Second, looser pass ignores punctuation and separators, so a word the OCR
    // read across a line break ("GRAP / HICS") still matches its quotation.
    const loose = s => s.replace(/[^a-z0-9' ]+/g, ' ').replace(/\s+/g, ' ').trim();
    const corpusLoose = loose(corpus);
    for (const c of out.corrections) {
      const o = normText(c && c.original).replace(/^[."'…]+|[."'…]+$/g, '');
      if (o && (corpus.includes(o) || (loose(o).length > 3 && corpusLoose.includes(loose(o))))) good.push(c);
      else bad.push({ ...c, reason: 'the quoted text was not found on the site' });
    }
    out.corrections = good;
    out.unverified.push(...bad);
  }
  if (agentKey === 'sections' && Array.isArray(out.section_scores)) {
    out.section_scores = out.section_scores.filter(s => s && typeof s === 'object').map(s => {
      const nums = ['clarity', 'relevance', 'hierarchy', 'persuasion', 'cta'].map(k => Math.max(0, Math.min(10, Number(s[k]) || 0)));
      return { ...s, clarity: nums[0], relevance: nums[1], hierarchy: nums[2], persuasion: nums[3], cta: nums[4], total: nums.reduce((a, b) => a + b, 0), evidence_refs: refsOf(s.evidence_refs) };
    });
  }
  const findingIds = new Set(kept.map(f => f.id));
  out.action_items = (Array.isArray(out.action_items) ? out.action_items : []).filter(a => a && a.task)
    .map((a, i) => ({ ...a, priority: Number(a.priority) || i + 1, finding_ids: (a.finding_ids || []).filter(x => findingIds.has(x)) }))
    .sort((a, b) => a.priority - b.priority);
  if (!out.action_items.length && kept.length) out.action_items = kept.slice(0, 10).map((f, i) => ({ priority: i + 1, task: f.fix || f.title, owner: 'developer', finding_ids: [f.id], acceptance_criteria: '', builder_ready: !!f.builder_ready }));
  const okMermaid = s => typeof s === 'string' && /^\s*(flowchart|graph)\s+(LR|RL|TB|TD|BT)/.test(s);
  // Mermaid reads a URL inside a label as a markdown link it cannot render.
  const tidy = s => (typeof s === 'string' ? s.replace(/https?:\/\//g, '').replace(/```(mermaid)?/g, '').trim() : s);
  if (out.diagrams) { out.diagrams.as_is_mermaid = tidy(out.diagrams.as_is_mermaid); out.diagrams.to_be_mermaid = tidy(out.diagrams.to_be_mermaid); }
  if (out.diagrams) {
    if (!okMermaid(out.diagrams.as_is_mermaid)) out.diagrams.as_is_mermaid = ev.diagram || '';
    if (!okMermaid(out.diagrams.to_be_mermaid)) out.diagrams.to_be_mermaid = '';
  } else if (ev.diagram) out.diagrams = { as_is_mermaid: ev.diagram, to_be_mermaid: '', explanation: '' };
  return out;
}

// -------------------------------------------------------------------- run --
async function runAgent(site, key, { onLog = () => {} } = {}) {
  const agent = byKey(key);
  const ev = BUILDERS[key](site);
  const base = {
    agent: key, n: agent.n, name: agent.name, score: ev.score, scoreNote: ev.scoreNote, tables: ev.tables || [], shots: ev.shots || null,
    devices: ev.devices || null, loadAnalytics: ev.loadAnalytics || null,
    facts: ev.facts.list, evidenceCount: ev.facts.list.length
  };
  if (!config.get('openrouter_key')) {
    onLog(`${agent.name}: measured only — no OpenRouter key, AI analysis skipped`);
    return { ...base, mode: 'measured-only', headline: 'Measured results only — add an OpenRouter key in Settings for the AI analysis.',
      summary: `WebTester+ measured this area (${ev.facts.list.length} facts, score ${ev.score ?? 'n/a'}). The ${agent.name} agent's written analysis, competitor verdict and developer action items need an OpenRouter API key.`,
      findings: [], action_items: [], diagrams: ev.diagram ? { as_is_mermaid: ev.diagram } : null };
  }
  const fast = (site.options || {}).speed !== 'thorough';
  const model = models.modelFor(key, (site.options || {}).speed);
  const profile = catalogue.PROFILES[agent.profile] || {};
  // Fast mode keeps reasoning short on the measurement-heavy agents (the facts
  // are already computed) and medium on the design agents that must reason.
  const effort = fast ? (agent.profile === 'synthesis' || agent.profile === 'code' ? 'medium' : 'low') : (profile.effort || 'medium');
  const { system, user } = buildPrompt(agent, site, ev);
  onLog(`${agent.name}: ${ev.facts.list.length} evidence facts → ${models.nameOf(model)} (~${llm.tokensOf(system + user).toLocaleString()} tokens in)`);
  let lastTick = 0;
  // Reasoning models spend part of max_tokens thinking before they answer, so
  // the ceiling is generous; the fast-mode LIMITS keep the answer itself short.
  const call = (m, signal, budgetMs) => llm.chat({
    model: m, system, user, maxTokens: fast ? 7000 : (key === 'architecture' || key === 'sections' ? 20000 : 14000), effort, temperature: 0.25,
    budgetMs, signal,
    onStream: n => { if (Date.now() - lastTick > 20000) { lastTick = Date.now(); onLog(`${agent.name}: writing… ${Math.round(n / 5.5).toLocaleString()} words so far`); } },
    onRetry: (i, msg) => onLog(`${agent.name}: retry ${i} after "${msg.slice(0, 80)}"`)
  });
  const hollow = o => !o || ((!Array.isArray(o.findings) || !o.findings.length) && !(o.summary && o.summary.length > 80)) || /^no analysis/i.test(String(o.headline || ''));
  const used = catalogue.byId(model) || { vendor: '' };
  const alt = models.rosterFor(key).find(m => m.id !== model && m.vendor !== used.vendor && (!fast || m.runUsd <= 0.05))
    || models.rosterFor(key).find(m => m.id !== model && m.vendor !== used.vendor);
  /* Tail latency. Most agents answer in under two minutes; the odd one lands
     on a congested provider and streams a few words a second for ten minutes.
     In fast mode a HEDGE starts after 60s on a model from a different lab; the
     first valid answer wins and the other request is cancelled. Every call
     also has a ceiling (4 min in fast mode) after which whatever has been
     written is kept and repaired rather than waited on. */
  const budget = fast ? 240000 : config.num('agent_budget_minutes') * 60000;
  const ctlA = new AbortController(), ctlB = new AbortController();
  let finished = false;
  const attempt = async (m, ctl, b) => {
    const res = await call(m, ctl.signal, b);
    const o = llm.parseJSON(res.text);
    if (hollow(o)) throw Object.assign(new Error(`${models.nameOf(m)} returned an empty analysis`), { hollowRes: res });
    return { res, out: o, model: m };
  };
  const racers = [attempt(model, ctlA, budget)];
  if (fast && alt) racers.push(new Promise((resolve, reject) => {
    const t = setTimeout(() => {
      if (finished) return reject(new Error('not needed'));
      onLog(`${agent.name}: ${models.nameOf(model)} still writing after 45s — hedging on ${alt.name}`);
      attempt(alt.id, ctlB, budget - 45000).then(resolve, reject);
    }, 45000);
    racers[0].then(() => { clearTimeout(t); reject(new Error('not needed')); }, () => {});
  }));
  let r, out, winner = model;
  try {
    const w = await Promise.any(racers);
    finished = true;
    r = w.res; out = w.out; winner = w.model;
  } catch (agg) {
    finished = true;
    // Neither produced a usable answer inside the race. Salvage the primary's
    // text if there was any; otherwise one sequential retry on the alternate.
    const errs = (agg.errors || [agg]);
    if (errs.some(e => e && e.cancelled)) throw errs.find(e => e && e.cancelled);
    const hr = errs.find(e => e && e.hollowRes);
    r = hr ? hr.hollowRes : null; out = r ? llm.parseJSON(r.text) : null;
    if (hollow(out) && alt && !fast) {
      onLog(`${agent.name}: ${models.nameOf(model)} returned an empty analysis — retrying on ${alt.name}`);
      try { const w = await attempt(alt.id, ctlB, budget); r = w.res; out = w.out; winner = alt.id; } catch (e) { if (e.cancelled) throw e; if (e.hollowRes) { r = e.hollowRes; out = llm.parseJSON(r.text); } }
    }
    if (!r) throw errs.find(e => e && !/not needed/.test(e.message)) || new Error('No model produced an answer');
  } finally {
    ctlA.abort(); ctlB.abort();          // stop the loser (a no-op for the finished one)
  }
  cancel.throwIfCancelled(agent.name);
  if (winner !== model) onLog(`${agent.name}: answered by ${models.nameOf(winner)}`);
  r.model = winner;
  if (!out) {
    onLog(`${agent.name}: the model's reply was not valid JSON — asking it to re-emit`);
    const r2 = await llm.chat({ model, system: 'You convert text into the exact JSON object requested. Output only JSON.', user: `Convert this analysis into ONE valid JSON object with the keys headline, summary, score_commentary, google_view, user_view, strengths, findings, competitor_comparison, action_items, data_gaps (keep every evidence id exactly as written):\n\n${r.text.slice(0, 60000)}`, maxTokens: 12000, effort: 'low', budgetMs: 5 * 60000 });
    out = llm.parseJSON(r2.text);
    r.usage.cost += (r2.usage && r2.usage.cost) || 0;
    if (!out) throw new Error('The model did not return a usable analysis (invalid JSON twice)');
  }
  out = verify(key, out, ev, site);
  const extras = {};
  for (const k of ['device_matrix', 'journeys', 'budget', 'vitals_table', 'savings_estimate', 'video_inventory', 'design_consistency', 'corrections', 'cleared_words', 'variant_recommendation',
    'style_notes', 'redirect_map', 'critical_css_plan', 'type_scale', 'section_scores', 'missing_sections', 'form_scorecard', 'recommended_header', 'recommended_footer', 'stack_assessment']) if (out[k] != null) extras[k] = out[k];
  onLog(`${agent.name}: ${out.findings.length} verified findings${out.unverified.length ? `, ${out.unverified.length} set aside as unverified` : ''}${out.__repaired ? ' (reply was cut short and repaired)' : ''}`);
  // Proof-reading scores are computed from what survived verification — the
  // corrections whose quoted text really is on the site — per 10 KB of copy, so
  // a long blog is not punished for its length and names cleared by the agent
  // do not count as errors. Falls back to the measured formula if the agent
  // produced no corrections list at all.
  let score = ev.score, scoreNote = ev.scoreNote;
  if ((key === 'spell' || key === 'grammar') && Array.isArray(extras.corrections)) {
    const kb = Math.max(5, (((site.language || {}).lt || {}).checkedBytes || 20000) / 1024);
    const n = extras.corrections.length, img = extras.corrections.filter(c => /image|banner|video/i.test(c.source || '')).length;
    score = Math.max(0, Math.min(100, Math.round(100 - (n / (kb / 10)) * (key === 'spell' ? 9 : 6) - img * 4)));
    scoreNote = `${n} verified ${key === 'spell' ? 'misspelling' : 'grammar error'}${n === 1 ? '' : 's'} (quoted text confirmed on the site) in ${Math.round(kb)} KB of copy — −${key === 'spell' ? 9 : 6} per error per 10 KB, −4 more for each inside an image or video`;
  }
  const finalModel = r.model || model;
  return {
    ...base, score, scoreNote, mode: 'analysed', model: finalModel, modelName: models.nameOf(finalModel),
    headline: out.headline || '', summary: out.summary || '', score_commentary: out.score_commentary || '', google_view: out.google_view || '', user_view: out.user_view || '',
    strengths: out.strengths || [], findings: out.findings, unverified: out.unverified, competitor_comparison: out.competitor_comparison || null,
    action_items: out.action_items, data_gaps: out.data_gaps || [], diagrams: out.diagrams || null, extras,
    repaired: !!out.__repaired, usage: r.usage, ms: r.ms
  };
}

module.exports = { runAgent, buildPrompt, BUILDERS, verify };
