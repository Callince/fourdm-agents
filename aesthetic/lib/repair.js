// The build repairs what the quality gate finds.
//
// probe/audit.js reports every problem with the built pages and, where a
// problem has a concrete remedy, the remedy itself — aimed at the exact
// element. probe/fidelity.js reports every value that rendered differently from
// the specification. This module turns both into changes to the built files:
//
//   css/fixes.css   every stylesheet remedy, scoped to the page it is for and to
//                   the widths it was found at, each one commented with why
//   the .html       markup remedies (alt text, image dimensions, heading levels,
//                   ids, labels) applied by probe/patch.py with a real parser
//
// then the pages are audited again. Only what the browser confirms is reported
// as repaired; what has no mechanical remedy (a broken image, a missing
// landmark) is reported as remaining, plainly. Nothing is hidden: every repair
// is listed in the final specification with the rule, the element, the change
// and the widths.
'use strict';
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const fmt = require('./format');

const BUCKET = w => (w < 760 ? 'phone' : w < 1080 ? 'tablet' : 'desktop');
/* The media queries that cover exactly the widths a problem was found at. A
   phone-only overflow remedy must not reflow the desktop. */
function mediaFor(widths) {
  const b = new Set([...widths].map(BUCKET));
  if (!b.size || b.size === 3) return [''];
  const has = k => b.has(k);
  if (has('phone') && has('tablet')) return ['(max-width: 1079px)'];
  if (has('tablet') && has('desktop')) return ['(min-width: 760px)'];
  if (has('phone') && has('desktop')) return ['(max-width: 759px)', '(min-width: 1080px)'];
  if (has('phone')) return ['(max-width: 759px)'];
  if (has('tablet')) return ['(min-width: 760px) and (max-width: 1079px)'];
  return ['(min-width: 1080px)'];
}

/* Which widths a remedy applies at. A colour or a type size that fails is
   wrong at every width, so it is fixed everywhere; a layout remedy is limited
   to the widths the problem was seen at; a specification value applies at the
   breakpoint the specification states for it. */
const GLOBAL_RULES = new Set(['contrast', 'font-size']);
const AT_MEDIA = { all: [''], phone: ['(max-width: 759px)'], tablet: ['(min-width: 760px) and (max-width: 1079px)'],
  desktop: ['(min-width: 1080px)'], wide: ['(min-width: 760px)'] };
const mediaOf = e => e.kind === 'spec' ? (AT_MEDIA[e.at] || ['']) : GLOBAL_RULES.has(e.rule) ? [''] : mediaFor(e.widths);

function state() {
  return { css: new Map(), attrs: new Map(), rounds: [], missed: [] };
}

/* Fold one audit into the repair state. Returns how many remedies are new or
   changed — zero means another round would change nothing. */
function plan(audit, S, round) {
  let changed = 0;
  // Which pages this round's remedies touch, and whether any applies site-wide —
  // so the re-check can be limited to them.
  const touched = { global: false, pages: new Set() };
  S.lastTouched = touched;
  const pageOf = r => String(r.page || '');
  const putCss = (sel, prop, value, meta) => {
    if (!sel || !prop || value == null || value === '') return;
    const key = `${sel}|${prop}`;
    const have = S.css.get(key);
    const before = changed;
    if (!have) {
      S.css.set(key, { sel, prop, value: String(value), widths: new Set([meta.width]), pages: new Set([meta.page]), ...meta, round });
      changed++;
    } else {
      if (!have.widths.has(meta.width)) { have.widths.add(meta.width); changed++; }
      have.pages.add(meta.page);
      // A remedy that was applied and did not hold is recomputed against what
      // the page looks like now (a contrast colour measured on a new ground).
      if (have.value !== String(value) && round > have.round) { have.value = String(value); have.round = round; changed++; }
    }
    if (changed > before) {
      // A page-scoped selector touches its page; anything else touches every page.
      if (/^body\.page-/.test(sel)) touched.pages.add(meta.page); else touched.global = true;
    }
  };
  for (const r of (audit.results || [])) {
    const page = pageOf(r), width = r.width;
    for (const issue of (r.issues || [])) {
      for (const fix of (issue.fixes || [])) {
        if (!fix) continue;
        if (fix.css && fix.sel) {
          for (const [prop, value] of Object.entries(fix.css)) {
            putCss(fix.sel, prop, value, { width, page, rule: issue.rule, level: issue.level, detail: issue.detail, where: issue.where, kind: 'audit' });
          }
        }
        if (fix.attr && fix.xpath) {
          for (const [name, value] of Object.entries(fix.attr)) {
            if (value == null) continue;
            const key = `${page}|${fix.xpath}|${name}`;
            if (S.attrs.has(key)) continue;
            S.attrs.set(key, { page, xpath: fix.xpath, tag: fix.tag, name, value: String(value), rule: issue.rule,
              level: issue.level, detail: issue.detail, where: issue.where, width, round, applied: false });
            changed++;
            touched.pages.add(page);
          }
        }
      }
    }
    /* An overflow that survived a round of per-element remedies is contained
       at the page: nothing on a phone may scroll sideways. */
    if (round >= 2 && (r.issues || []).some(i => i.rule === 'horizontal-overflow')) {
      const key = page.replace(/\.html?$/, '');
      putCss(`body.page-${key}`, 'overflow-x', 'clip', { width, page, rule: 'horizontal-overflow', level: 'error',
        detail: 'the page still scrolled sideways after its widest elements were constrained', where: 'body', kind: 'audit' });
    }
    /* The specification, enforced: a value that rendered differently is
       written again, last in the cascade, at the widths it diverged at. */
    for (const d of ((r.fidelity || {}).divergences || [])) {
      if (!d.selector || !d.property || d.want == null) continue;
      putCss(d.at && d.at !== 'all' ? `${d.selector}|${d.at}` : d.selector, d.property, d.want, { width, page, rule: 'specification', level: 'error',
        detail: `specified ${d.want}, rendered ${d.got}`, where: d.path || d.selector, kind: 'spec', at: d.at || 'all', realSel: d.selector });
    }
  }
  return changed;
}

/* css/fixes.css from the whole state, grouped by media query and selector. */
function stylesheet(S, brand) {
  const groups = new Map();
  for (const e of S.css.values()) {
    for (const media of mediaOf(e)) {
      if (!groups.has(media)) groups.set(media, new Map());
      const bySel = groups.get(media);
      const sel = e.realSel || e.sel;
      if (!bySel.has(sel)) bySel.set(sel, []);
      bySel.get(sel).push(e);
    }
  }
  const rule = (sel, list, indent = '') => {
    const why = [...new Set(list.map(e => e.kind === 'spec' ? `specification: ${e.where}` : `${e.rule}: ${e.detail}`))].join('; ');
    return `${indent}/* ${why.replace(/\*\//g, '* /').replace(/[{}]/g, '').slice(0, 220)} */\n${indent}${sel} {\n${list.map(e => `${indent}  ${e.prop}: ${e.value};`).join('\n')}\n${indent}}`;
  };
  const blocks = [];
  for (const [media, bySel] of [...groups.entries()].sort(([a], [b]) => (a === '' ? -1 : b === '' ? 1 : a.localeCompare(b)))) {
    const body = [...bySel.entries()].map(([sel, list]) => rule(sel, list, media ? '  ' : '')).join('\n\n');
    blocks.push(media ? `@media ${media} {\n${body}\n}` : body);
  }
  const head = fmt.banner('fixes.css', `Repairs the build made after checking the pages in Chrome at 390, 768 and 1440px.\nEach rule says what it fixes. Loaded last, so it wins at equal specificity.\nThe final specification lists every one of these.`);
  return head + (blocks.length ? blocks.join('\n\n') + '\n' : `/* ${brand || 'This build'} needed no repairs. */\n`);
}

/* The markup remedies not yet applied, run through probe/patch.py. */
function patchMarkup(S, dir, python) {
  const pending = [...S.attrs.values()].filter(a => !a.applied);
  if (!pending.length) return Promise.resolve({ applied: 0, missed: [] });
  const byFile = new Map();
  for (const a of pending) {
    const file = path.join(dir, a.page);
    if (!byFile.has(file)) byFile.set(file, []);
    byFile.get(file).push({ xpath: a.xpath, tag: a.tag, attr: { [a.name]: a.value } });
  }
  const jobs = path.join(dir, 'patch-jobs.json'), out = path.join(dir, 'patch-result.json');
  fs.writeFileSync(jobs, JSON.stringify([...byFile.entries()].filter(([f]) => fs.existsSync(f)).map(([file, edits]) => ({ file, edits }))));
  try { fs.unlinkSync(out); } catch { /* none */ }
  return new Promise(resolve => {
    const child = spawn(python, [path.join(__dirname, '..', 'probe', 'patch.py'), '--jobs', jobs, '--out', out], { stdio: ['ignore', 'ignore', 'pipe'] });
    let err = '';
    child.stderr.on('data', d => { err += d; });
    const timer = setTimeout(() => { try { child.kill('SIGKILL'); } catch { /* gone */ } }, 120000);
    const done = r => { clearTimeout(timer); try { fs.unlinkSync(jobs); fs.unlinkSync(out); } catch { /* fine */ } resolve(r); };
    child.on('error', e => done({ applied: 0, missed: [], error: e.message }));
    child.on('close', () => {
      let r;
      try { r = JSON.parse(fs.readFileSync(out, 'utf8')); }
      catch { return done({ applied: 0, missed: [], error: `the markup could not be patched${err ? `: ${err.split('\n').slice(-2).join(' ').slice(0, 160)}` : ''}` }); }
      const missed = new Set((r.missed || []).map(m => `${path.basename(m.file)}|${m.xpath}`));
      for (const a of pending) {
        if (missed.has(`${a.page}|${a.xpath}`)) { a.missed = true; S.missed.push(a); }
        else a.applied = true;
      }
      // Tidy what the parser wrote, so the files read like the rest of the build.
      for (const file of byFile.keys()) {
        try { fs.writeFileSync(file, fmt.html(fs.readFileSync(file, 'utf8'))); } catch { /* left as written */ }
      }
      done(r);
    });
  });
}

/* What the build did, for the build record and the final specification. */
function summary(S) {
  const css = [...S.css.values()].map(e => ({ kind: e.kind, rule: e.rule, level: e.level, detail: e.detail, where: e.where,
    selector: e.realSel || e.sel, change: `${e.prop}: ${e.value}`, pages: [...e.pages].sort(), widths: [...e.widths].sort((a, b) => a - b), round: e.round }));
  const markup = [...S.attrs.values()].filter(a => a.applied).map(a => ({ kind: 'markup', rule: a.rule, level: a.level, detail: a.detail,
    where: a.where, selector: `${a.tag} at ${a.xpath.replace(/^\/html\[1\]\/body\[1\]\//, '')}`, change: `${a.name}="${a.value}"`,
    pages: [a.page], widths: [a.width], round: a.round }));
  const all = [...css, ...markup];
  const byRule = {};
  for (const x of all) byRule[x.rule] = (byRule[x.rule] || 0) + 1;
  return { count: all.length, byRule, rounds: S.rounds, items: all.slice(0, 400),
    missed: S.missed.map(a => ({ page: a.page, xpath: a.xpath, change: `${a.name}="${a.value}"`, rule: a.rule })) };
}

module.exports = { state, plan, stylesheet, patchMarkup, summary, mediaFor };
