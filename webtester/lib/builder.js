// The Builder — writes the code for a finding, in the site's own style, with
// exact integration instructions, then machine-checks what it wrote.
//
// What it reads before writing a line:
//   • the finding / action item and the evidence facts it cites
//   • the platform fingerprint and a measured style profile (platform.js)
//   • the live HTML around the affected element and the CSS rules that style it
//   • any source files the developer pasted or uploaded — the ground truth,
//     because a live site usually serves compiled output
// What it checks after:
//   • syntax/structure of every code block (validate.js)
//   • that every "find this snippet" anchor really exists in the code it points
//     at — an instruction to paste "after line X" is useless if X is not there
// One automatic repair round is allowed when a check fails; whatever is still
// failing after that is shown to the developer, never hidden.
'use strict';
const { request } = require('./net');
const llm = require('./llm');
const models = require('./models');
const catalogue = require('./catalogue');
const platform = require('./platform');
const validate = require('./validate');
const { byKey } = require('./agents');
const config = require('./config');

const SYSTEM = `You are a senior full-stack developer who has just joined this website's team. Your changes must read exactly as if the site's original developer wrote them.

RULES
• Match the STYLE PROFILE exactly: indentation, quote style, semicolons, class-naming convention, units, colour notation, custom properties, file organisation. Follow the PLATFORM CONVENTIONS given.
• Change only what the task requires. Never reformat or "tidy" surrounding code.
• Write complete, working code — no "..." placeholders, no pseudo-code, no TODOs. Short comments only where the reason is not obvious.
• Every "anchor" must be copied EXACTLY from the SOURCE material provided (the system checks this). If the real source file was not provided and the live site is compiled (hashed class names, minified bundles), say so in assumptions, write against the source-level equivalent, and give an anchor the developer can search for.
• Prefer the smallest correct change. If the platform makes a direct code change the wrong approach (e.g. a page builder, a hosted CMS), say so and give the correct procedure instead.
• Never state a file path as certain unless it appears in the source material; otherwise label it "likely" and list it in assumptions.
• Integration steps must be precise enough for a junior developer: which file, how to find the spot, what to paste, then save/build/deploy/clear-cache steps for this platform.

OUTPUT — ONE JSON object, nothing else:
{
  "summary": "what this change does, in two sentences",
  "platform": "what the site is built with, from the evidence",
  "assumptions": ["things the developer must confirm"],
  "changes": [
    { "file": "path to edit or create", "language": "html|css|scss|js|jsx|tsx|php|liquid|twig|json-ld|htaccess|nginx|text",
      "action": "modify|create", "locate": "where in the file, in plain English",
      "anchor": "exact existing snippet that marks the spot (empty for a new file)",
      "position": "replace|insert_before|insert_after|append|new_file",
      "before": "the exact existing code being replaced (only for replace)",
      "after": "the complete new code to paste",
      "why": "what it does and why it is written this way" }
  ],
  "integration_steps": ["1. …"],
  "testing_steps": ["how to verify — including which WebTester+ check should now pass"],
  "rollback": ["how to undo it"],
  "risks": ["what could go wrong and how to avoid it"]
}`;

function selectorTokens(sel) {
  return String(sel || '').split(/[\s>+~]+/).flatMap(p => (p.match(/[#.][A-Za-z_][\w-]*/g) || [])).map(t => t.slice(1)).filter(t => t.length > 2).slice(0, 8);
}
function snippetAround(html, needles, span = 2500) {
  for (const n of needles) {
    if (!n) continue;
    const i = html.indexOf(n);
    if (i >= 0) return html.slice(Math.max(0, i - span), i + span);
  }
  return '';
}
function cssRulesFor(css, tokens, max = 5000) {
  let out = '';
  for (const t of tokens) {
    const re = new RegExp(`[^{}]*[.#]${t.replace(/[-/\\^$*+?.()|[\]{}]/g, '\\$&')}\\b[^{}]*\\{[^{}]*\\}`, 'g');
    for (const m of css.matchAll(re)) { if (out.length > max) break; out += m[0].trim() + '\n'; }
  }
  return out;
}

async function gather(site, { finding, targetUrl, userFiles }) {
  const pages = (site.brand && site.brand.pages) || [];
  const page = pages.find(p => p.url === targetUrl || p.finalUrl === targetUrl) || pages.find(p => (finding && (finding.pages || []).some(x => p.url.endsWith(x)))) || pages[0];
  const url = targetUrl || (page && (page.finalUrl || page.url)) || site.client.url;
  const sources = userFiles.map(f => ({ name: f.name, content: String(f.content || '').slice(0, 120000) }));
  let html = '';
  try { html = (await request(url, { timeout: 20000, maxBytes: 3e6 })).body || ''; } catch { /* unreachable — noted below */ }
  if (html) sources.push({ name: `live HTML of ${url}`, content: html });
  const tokens = selectorTokens(finding && finding.element);
  const cssFiles = ((site.assets && site.assets.files) || []).filter(a => a.type === 'css').slice(0, 4);
  let cssText = '';
  for (const f of cssFiles) {
    try { const r = await request(f.url, { timeout: 20000, maxBytes: 2e6 }); sources.push({ name: `live CSS ${f.url}`, content: r.body || '' }); cssText += '\n' + (r.body || ''); } catch { /* skip */ }
  }
  const needles = [...tokens, ...(finding && finding.element ? [String(finding.element).slice(0, 60)] : [])];
  return {
    url, sources,
    htmlExcerpt: snippetAround(html, needles) || html.slice(0, 5000),
    cssExcerpt: cssRulesFor(cssText, tokens),
    profile: platform.profile(site.brand, (site.assets && site.assets.files) || [], userFiles)
  };
}

function prompt(site, ctx, { agentKey, finding, action, request: ask }) {
  const agent = agentKey ? byKey(agentKey) : null;
  const facts = finding ? ((site.__facts || {})[agentKey] || []).filter(f => (finding.evidence_refs || []).includes(f.id)) : [];
  const P = ctx.profile;
  const parts = [
    `WEBSITE: ${site.client.brand} — ${site.client.url}`,
    `PAGE: ${ctx.url}`, '',
    'TASK',
    ask ? ask : '',
    finding ? `Finding from the ${agent ? agent.name : ''} agent — [${finding.severity}] ${finding.title}\nDetail: ${finding.detail || ''}\nElement: ${finding.element || ''}\nRecommended fix: ${finding.fix || ''}\nPages: ${(finding.pages || []).join(', ')}` : '',
    action ? `Action item: ${action.task}\nAcceptance criteria: ${action.acceptance_criteria || ''}` : '',
    agent && agent.builderHint ? `Typical code for this area: ${agent.builderHint}` : '',
    facts.length ? `\nMEASURED EVIDENCE:\n${facts.map(f => `${f.id} | ${f.page} | ${f.text}`).join('\n')}` : '',
    '', 'PLATFORM & STYLE PROFILE (measured from the site)',
    `Platform fingerprint: ${P.platform.join(', ') || 'unknown'}${P.generator ? ` | generator: ${P.generator}` : ''}${P.server ? ` | server: ${P.server}` : ''}${P.poweredBy ? ` | x-powered-by: ${P.poweredBy}` : ''}`,
    `Style measured from: ${P.sourceOfStyle}`,
    P.html ? `HTML: indent ${P.html.indent || '?'}` : '',
    P.js ? `JavaScript: indent ${P.js.indent || '?'}, ${P.js.quotes} quotes, semicolons ${P.js.semicolons}, ${P.js.declarations || '?'}${P.js.arrows ? ', arrow functions' : ''}${P.js.jquery ? ', uses jQuery' : ''}${P.js.modules ? ', ES modules' : ''}` : '',
    `CSS: ${P.css.indent ? 'indent ' + P.css.indent + ', ' : ''}${P.css.naming}; units ${P.css.units}; colours as ${P.css.colours}; ${P.css.customProperties} custom properties seen`,
    P.conventions.length ? `Platform conventions:\n- ${P.conventions.join('\n- ')}` : '',
    '', 'SOURCE MATERIAL',
    ...ctx.sources.filter(s => !/^live /.test(s.name)).map(s => `--- FILE (provided by the developer): ${s.name} ---\n${s.content}`),
    ctx.htmlExcerpt ? `--- LIVE HTML around the affected element (${ctx.url}) ---\n${ctx.htmlExcerpt}` : '--- live HTML could not be fetched ---',
    ctx.cssExcerpt ? `--- LIVE CSS rules for the affected selectors ---\n${ctx.cssExcerpt}` : '',
    '', 'Write the change now as the JSON object.'
  ];
  return parts.filter(x => x !== '').join('\n');
}

/* An anchor can only be checked against code we actually have. A file the
   developer provided is checked directly. Markup and stylesheets can be checked
   against the live HTML/CSS, because what they contain is served publicly.
   Server config, build config and scripts that never reach the browser as
   written (next.config.js, .htaccess, functions.php, a React component's
   source) cannot be — that is "unverifiable, paste the file", not "wrong". */
const baseName = f => String(f || '').split(/\s/)[0].split(/[\/\\]/).pop().toLowerCase();
function check(out, sources) {
  const report = [];
  const provided = sources.filter(s => !/^live /.test(s.name));
  const live = sources.filter(s => /^live /.test(s.name));
  for (const c of out.changes || []) {
    const v = validate.check(c.after, c.language, c.file);
    let anchor;
    if (c.position === 'new_file' || c.action === 'create') anchor = { found: null, note: 'new file' };
    else {
      const mine = provided.filter(s => baseName(s.name) === baseName(c.file));
      const lang = validate.langOf(c.language, c.file);
      const pool = mine.length ? mine : ['html', 'css', 'liquid', 'twig'].includes(lang) ? live : null;
      anchor = pool && pool.length ? validate.anchorFound(c.anchor || c.before, pool)
        : { found: null, note: `${c.file} is not publicly served — paste or upload it to verify the anchor` };
    }
    report.push({ file: c.file, syntax: v, anchor });
  }
  return report;
}

async function build(site, opts, onLog = () => {}) {
  if (!config.get('openrouter_key')) throw new Error('The Builder needs an OpenRouter API key — add it in Settings.');
  const model = models.modelFor('builder');
  onLog(`Builder: reading the site's code and style (${models.nameOf(model)})`);
  const ctx = await gather(site, { finding: opts.finding, targetUrl: opts.targetUrl, userFiles: opts.userFiles || [] });
  const user = prompt(site, ctx, opts);
  const effort = (catalogue.PROFILES.code || {}).effort || 'high';
  let r = await llm.chat({ model, system: SYSTEM, user, maxTokens: 16000, effort, temperature: 0.15, budgetMs: 10 * 60000,
    onStream: n => onLog(`Builder: writing… ${n.toLocaleString()} characters`) });
  let cost = (r.usage && r.usage.cost) || 0;
  let out = llm.parseJSON(r.text);
  if (!out || !Array.isArray(out.changes)) throw new Error('The Builder model did not return a usable change set');
  let report = check(out, ctx.sources);
  const failing = report.filter(x => (x.syntax && !x.syntax.ok) || x.anchor.found === false);
  if (failing.length) {
    onLog(`Builder: ${failing.length} check(s) failed — asking the model to correct them`);
    const fix = failing.map(x => `• ${x.file}: ${x.syntax && !x.syntax.ok ? `code does not pass ${x.syntax.level} check — ${x.syntax.error}` : ''}${x.anchor.found === false ? ' anchor snippet NOT FOUND in the source material — copy an exact snippet from it' : ''}`).join('\n');
    const r2 = await llm.chat({ model, system: SYSTEM, user: `${user}\n\nYOUR PREVIOUS ANSWER:\n${JSON.stringify(out).slice(0, 50000)}\n\nAUTOMATED CHECKS FAILED:\n${fix}\n\nReturn the corrected, complete JSON object.`, maxTokens: 16000, effort, temperature: 0.1, budgetMs: 8 * 60000 });
    cost += (r2.usage && r2.usage.cost) || 0;
    const o2 = llm.parseJSON(r2.text);
    if (o2 && Array.isArray(o2.changes)) { out = o2; report = check(out, ctx.sources); }
  }
  out.validation = report;
  out.validated = report.every(x => (!x.syntax || x.syntax.ok) && x.anchor.found !== false);
  out.profile = ctx.profile;
  out.pageUrl = ctx.url;
  out.sourcesUsed = ctx.sources.map(s => s.name);
  out.model = model; out.modelName = models.nameOf(model);
  onLog(`Builder: ${out.changes.length} change(s) written — ${out.validated ? 'all checks passed' : 'some checks still fail (shown in the result)'}`);
  return { out, cost };
}

module.exports = { build, selectorTokens };
