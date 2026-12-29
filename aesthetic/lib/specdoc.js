// The build specification, as a document.
//
// The same object the renderers execute, written out for the person who has to
// read it: what was chosen, what every value is, where the choice ran out, where
// two choices disagreed, the markup contract for every section pattern, the
// behaviour and its failure modes, the responsive rules, and the acceptance
// criteria the build is then measured against.
//
// It is deliberately a single self-contained page with no scripts: it gets
// emailed, printed and pasted into tickets.
'use strict';
const fmt = require('./format');

const esc = s => String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const arr = v => Array.isArray(v) ? v : (v && typeof v === 'object' ? Object.values(v) : []);
const rows = (head, body) => `<table><thead><tr>${head.map(h => `<th>${esc(h)}</th>`).join('')}</tr></thead>
  <tbody>${body.map(r => `<tr>${r.map(c => `<td>${c}</td>`).join('')}</tr>`).join('')}</tbody></table>`;
const swatch = v => /^#|^rgb|^hsl/.test(String(v).trim())
  ? `<span class="sw" style="background:${esc(v)}"></span><code>${esc(v)}</code>` : `<code>${esc(v)}</code>`;

function render(spec, doc) {
  const s = spec;
  const B = [];

  B.push(`<header>
    <p class="eyebrow">Build specification</p>
    <h1>${esc(s.brand.name)}</h1>
    <p class="lede">Everything the website is built from, resolved to final values.
      ${s.counts.chosen} of ${s.counts.values} values come from the options chosen in the Design Visualiser;
      ${s.counts.resolved} had to be resolved and every one is listed with its reason.</p>
    ${s.principle ? `<blockquote>${esc(s.principle)}</blockquote>` : ''}
    <p class="meta">Generated ${esc(s.generatedAt.slice(0, 16).replace('T', ' '))} · ${esc(s.brand.url || 'no website yet')}</p>
  </header>`);

  B.push(`<section><h2>1 · What was chosen</h2>
    ${rows(['Aspect', 'Option', 'In one line', 'Chosen by the user'],
      arr(s.chosen).map(c => [`<b>${esc(c.aspect)}</b>`, `${esc(c.ref)} ${esc(c.name)}`, esc(c.oneLiner || ''),
        c.chosen ? 'yes' : 'no — the agent’s own recommendation was used']))}
  </section>`);

  if (arr(s.conflicts).length) {
    B.push(`<section class="warn"><h2>2 · Where two choices disagreed</h2>
      <p>Both values were chosen. The one that is used, and why, is stated — nothing is picked silently.</p>
      ${arr(s.conflicts).map(c => `<div class="conflict">
        <h3>${esc(c.property)}</h3>
        ${rows(['Stated by', 'Value'], c.values.map(v => [esc(v.from), swatch(v.value)]))}
        <p><b>Used:</b> ${swatch(c.used)} — ${esc(c.why)}</p></div>`).join('')}
    </section>`);
  }

  const n = arr(s.conflicts).length ? 3 : 2;
  const t = s.system.type;
  B.push(`<section><h2>${n} · Typography</h2>
    <h3>Typefaces</h3>
    ${rows(['Role', 'Family', 'Weights', 'Source', 'How it loads'],
      arr(t.families).map(f => [esc(f.role), `<b>${esc(f.family)}</b>`, esc(f.weights.join(', ')), esc(f.source), esc(f.loading)]))}
    <h3>The ramp</h3>
    ${rows(['Step', 'Desktop', 'Phone', 'Weight', 'Line height', 'Tracking', 'Case', 'Used for'],
      arr(t.ramp).map(r => [`<code>${esc(r.token)}</code>`, `<code>${esc(r.desktop)}</code>`,
        r.mobile ? `<code>${esc(r.mobile)}</code>` : '—', esc(r.weight), esc(r.lineHeight || '—'),
        esc(r.tracking || '—'), esc(r.case || '—'), esc(r.use || '')]))}
    <h3>Which element wears which step</h3>
    ${rows(['Selector', 'Step', 'Size'], arr(t.bindings).map(b => [`<code>${esc(b.selector)}</code>`, `<code>${esc(b.token)}</code>`, `<code>${esc(b.size)}</code>`]))}
  </section>`);

  const c = s.system.colour;
  B.push(`<section><h2>${n + 1} · Colour</h2>
    <h3>Roles</h3>
    ${rows(['Token', 'Value', 'Used for', 'Measured contrast'],
      arr(c.roles).map(r => [`<code>--ap-${esc(r.token)}</code>`, swatch(r.value), esc(r.use || ''), r.ratio ? `${esc(r.ratio)}:1` : '—']))}
    <h3>Grounds</h3>
    <p>A section sits on one of these. Every kind of text takes its colour from the ground it is on — this
      table is the contract that stops a caption staying ink-coloured on a crimson band.</p>
    ${rows(['Ground', 'Background', 'Text', 'Secondary text', 'Rules', 'Action'],
      arr(c.grounds).map(g => [`<b>${esc(g.name)}</b>`, swatch(g.background), swatch(g.ink),
        `<code>${esc(g.muted)}</code>`, `<code>${esc(g.rule)}</code>`,
        `${swatch(g.action.fill)} on ${swatch(g.action.ink)}`]))}
  </section>`);

  const sp = s.system.space;
  B.push(`<section><h2>${n + 2} · Space and measure</h2>
    ${rows(['Property', 'Value'], [
      ['Spacing base', `<code>${esc(sp.base)}px</code>`],
      ['Scale', `<code>${arr(sp.steps).join(', ')}</code>`],
      ['Container', `<code>${esc(sp.container)}px</code>`],
      ['Gutter', `<code>${esc(sp.gutter)}px</code>`],
      ['Section padding', `<code>${esc(sp.section)}</code> (tight ×${sp.densities.tight}, generous ×${sp.densities.generous})`],
      ['Reading measure', `<code>${esc(sp.measure)}ch</code>${sp.measureMobile ? ` (phone <code>${esc(sp.measureMobile)}ch</code>)` : ''}`]
    ])}
    ${arr(sp.leading).length ? `<h3>Leading</h3>${rows(['Role', 'Line height', 'Why'],
      arr(sp.leading).map(l => [esc(l.role), `<code>${esc(l.value)}</code>`, esc(l.why || '')]))}` : ''}
  </section>`);

  const b = s.components.button;
  B.push(`<section><h2>${n + 3} · The button</h2>
    ${rows(['Property', 'Value'], [
      ['Height', `<code>${b.anatomy.height}px</code>`],
      ['Rendered minimum', `<code>${esc(b.anatomy.minBlockSize)}</code>${b.anatomy.note ? ` — ${esc(b.anatomy.note)}` : ''}`],
      ['Horizontal padding', `<code>${b.anatomy.padX}px</code>`],
      ['Corner radius', `<code>${b.anatomy.radius}px</code>`],
      ['Label', `<code>${b.anatomy.font}px / 600</code>`],
      ['Target minimum', `<code>${b.anatomy.tap}px</code>`]
    ])}
    <h3>Variants</h3>
    ${rows(['Class', 'Background', 'Label', 'Stroke', 'Radius', 'Used for'],
      arr(b.variants).map(v => [`<code>.btn--${esc(v.key)}</code>`, swatch(v.fill), swatch(v.ink),
        v.stroke ? `<code>${esc(v.stroke)}</code>` : '—', `<code>${esc(v.radius)}</code>`, esc(v.use || '')]))}
    <h3>States</h3>
    ${rows(['State', 'Change', 'Duration'],
      arr(b.states).map(st => [`<code>${esc(st.state)}</code>`, esc(st.change), st.ms ? `${st.ms}ms` : '—']))}
    <h3>Markup</h3>
    ${rows(['', ''], Object.entries(b.markup).map(([k, v]) => [`<b>${esc(k)}</b>`, esc(v)]))}
  </section>`);

  B.push(`<section><h2>${n + 4} · Section patterns</h2>
    <p>Every section the build produces is one of these. The contract is what the markup will be, before
      anyone opens a generated file.</p>
    ${Object.values(s.patterns).map(p => `<div class="pattern">
      <h3><code>${esc(p.kind)}</code> <span class="count">${p.count} on the site</span></h3>
      ${rows(['', ''], [
        ['Element', `<code>${esc(p.element)}</code>`],
        ['Heading', p.heading ? `<code>${esc(p.heading)}</code>` : 'none'],
        ['Structure', arr(p.children).map(x => `<code>${esc(x)}</code>`).join('<br>')],
        ['Grounds in use', arr(p.grounds).map(g => `<code>${esc(g)}</code>`).join(', ')],
        ...(p.note ? [['Note', esc(p.note)]] : [])
      ])}</div>`).join('')}
  </section>`);

  const be = s.behaviour;
  B.push(`<section><h2>${n + 5} · Behaviour</h2>
    <h3>Section reveal</h3>
    ${rows(['', ''], [
      ['Technique', esc(be.sectionReveal.technique)],
      ['Timing', `<code>${be.sectionReveal.ms}ms ${esc(be.sectionReveal.easing)}</code>, travelling <code>${be.sectionReveal.distance}px</code>`],
      ['Primary implementation', esc(be.sectionReveal.primary)],
      ['Fallback', esc(be.sectionReveal.fallback)],
      ['Without JavaScript', esc(be.sectionReveal.noJs)],
      ['Reduced motion', esc(be.reducedMotion)]
    ])}
    <h3>JavaScript</h3>
    ${arr(be.modules).map(m => `${rows(['', ''], [
      ['File', `<code>${esc(m.file)}</code>`],
      ['Size', esc(m.bytes)],
      ['Purpose', esc(m.purpose)],
      ['What it does', arr(m.api).map(x => esc(x)).join('<br>')],
      ['Events', arr(m.events).map(x => `<code>${esc(x)}</code>`).join(', ')],
      ['If it fails to load', esc(m.failureMode)]
    ])}`).join('')}
    <h3>Progressive enhancement</h3>
    <ul>${arr(be.progressive).map(x => `<li>${esc(x)}</li>`).join('')}</ul>
  </section>`);

  B.push(`<section><h2>${n + 6} · Responsive</h2>
    ${arr(s.breakpoints).map(bp => `<h3>${esc(bp.name)} <span class="count">${esc(bp.at)}</span></h3>
      <ul>${arr(bp.rules).map(r => `<li>${esc(r)}</li>`).join('')}</ul>`).join('')}
  </section>`);

  B.push(`<section><h2>${n + 7} · Acceptance criteria</h2>
    <p>Every build opens its own pages in Chrome at 390, 768 and 1440 and checks these.</p>
    ${rows(['Check', 'Expected', 'How it is measured'],
      arr(s.acceptance).map(a => [`<b>${esc(a.check)}</b>`, esc(a.expect), esc(a.how)]))}
  </section>`);

  if (arr(s.resolutions).length) {
    B.push(`<section class="warn"><h2>${n + 8} · Where the selection ran out</h2>
      <p>These values were not stated by any chosen option. Each one is a decision this build made, and
        changing the option that should own it will override it.</p>
      ${rows(['Value', 'Used', 'Why'], arr(s.resolutions).map(r => [`<code>${esc(r.path)}</code>`, swatch(r.value), esc(r.reason)]))}
    </section>`);
  } else {
    B.push(`<section class="good"><h2>${n + 8} · Where the selection ran out</h2>
      <p>Nowhere. Every one of the ${s.counts.values} values in this specification comes from an option that
        was chosen.</p></section>`);
  }

  return fmt.html(`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(s.brand.name)} — build specification</title>
<style>${STYLE}</style>
</head>
<body>${B.join('\n')}
<footer><p>Generated by Aesthetic+ from study #${esc(doc.runId)}. Every value above is executed by the
  renderer and then measured back out of the browser — see the fidelity report on the build.</p></footer>
</body>
</html>`);
}

const STYLE = `
:root { color-scheme: light dark;
  --ink:#15171c; --muted:#5b6370; --line:#e3e6ea; --bg:#fff; --soft:#f7f8fa; --accent:#1f5fd0;
  --warn:#8a5a00; --warn-bg:#fdf6e6; --good:#0f6b45; --good-bg:#eef8f3; }
@media (prefers-color-scheme: dark) { :root {
  --ink:#e9ecf1; --muted:#9aa3b2; --line:#2a2f38; --bg:#14161b; --soft:#1b1f26; --accent:#7aa9ff;
  --warn:#e3b23c; --warn-bg:#2a2313; --good:#5bc294; --good-bg:#12241c; } }
* { box-sizing: border-box; }
body { margin:0 auto; max-width:1040px; padding:48px 28px 96px; background:var(--bg); color:var(--ink);
  font:16px/1.65 -apple-system, BlinkMacSystemFont, "Segoe UI", Inter, Roboto, sans-serif; }
header { border-bottom:2px solid var(--ink); padding-bottom:28px; margin-bottom:12px; }
.eyebrow { font:600 12px/1 inherit; letter-spacing:.14em; text-transform:uppercase; color:var(--accent); margin:0 0 12px; }
h1 { font-size:clamp(32px,5vw,52px); line-height:1.08; letter-spacing:-.02em; margin:0 0 16px; }
h2 { font-size:22px; letter-spacing:-.01em; margin:48px 0 16px; padding-top:20px; border-top:1px solid var(--line); }
h3 { font-size:15px; letter-spacing:.02em; margin:28px 0 10px; }
.lede { font-size:18px; color:var(--muted); max-width:68ch; }
.meta { font-size:13px; color:var(--muted); }
blockquote { margin:20px 0; padding:14px 18px; border-left:3px solid var(--accent); background:var(--soft);
  font-size:17px; line-height:1.5; }
table { width:100%; border-collapse:collapse; margin:10px 0 18px; font-size:14px; }
th, td { text-align:left; padding:9px 12px; border-bottom:1px solid var(--line); vertical-align:top; }
th { font:600 11px/1.4 inherit; letter-spacing:.09em; text-transform:uppercase; color:var(--muted); }
code { font:13px/1.5 ui-monospace, SFMono-Regular, Menlo, monospace; background:var(--soft);
  padding:1px 5px; border-radius:4px; }
.sw { display:inline-block; width:13px; height:13px; border-radius:3px; border:1px solid var(--line);
  vertical-align:-2px; margin-right:7px; }
section.warn h2 { color:var(--warn); border-top-color:var(--warn); }
section.warn > p { background:var(--warn-bg); padding:12px 15px; border-radius:8px; font-size:14px; }
section.good h2 { color:var(--good); border-top-color:var(--good); }
section.good > p { background:var(--good-bg); padding:12px 15px; border-radius:8px; font-size:14px; }
.count { font:400 12px/1 inherit; color:var(--muted); letter-spacing:0; text-transform:none; }
.pattern, .conflict { margin:0 0 26px; }
ul { margin:8px 0 18px; padding-left:20px; }
li { margin-bottom:5px; }
footer { margin-top:64px; padding-top:20px; border-top:1px solid var(--line); font-size:13px; color:var(--muted); }
@media print { body { padding:0; max-width:none; } h2 { break-after:avoid; } table { break-inside:avoid; } }
`;

/* The FINAL specification: the build specification completed by the build —
   the pages and sections that were built (the user's own additions marked),
   every repair the quality gate made, and the result of the last check. This
   is the document handed over with the site and downloaded from the app. */
function renderFinal(spec, doc, qa) {
  const q = qa || {};
  const rep = q.repairs || { count: 0, items: [], rounds: [], byRule: {}, missed: [] };
  const fid = q.fidelity || null;
  const extra = [];

  extra.push(`<section><h2>12 · The pages and sections built <span class="count">${esc(doc.pages.length)} pages · ${esc(doc.pages.reduce((n, p) => n + p.sections.length, 0))} sections</span></h2>
    ${doc.pages.map(p => `<h3>${esc(p.name)}${p.status === 'new' ? ' <span class="count">new page</span>' : ''}</h3>
      ${rows(['#', 'Section', 'What it is for', 'Pattern', 'Source'], p.sections.slice().sort((a, b) => a.order - b.order).map((x, i) => [
        String(i + 1), `<b>${esc(x.name)}</b>`, esc(x.purpose || ''), esc(x.pattern || ''),
        x.source === 'user' ? 'added by you' : 'Site Architect']))}`).join('\n')}
  </section>`);

  const E = require('./designengine').summary(doc.engine || null);
  let n = 13;
  if (E) {
    const fails = E.pairs.filter(p => !p.wcagPass), soft = E.pairs.filter(p => p.wcagPass && !p.pass);
    extra.push(`<section class="${fails.length ? 'warn' : 'good'}"><h2>${n++} · Measured by the design engine</h2>
    <p>Before the pages were written, the design engine measured the design system instead of estimating it:
      every text/ground pair judged by WCAG 2 and by APCA (the perceptual model behind WCAG 3), every headline shaped with
      the real font at 390, 768 and 1440px, the hero composition solved on the grid and baseline, and an art-direction
      plate drawn for every section still waiting for photography.</p>
    <h3>Colour — ${esc(E.harmony || '')} palette</h3>
    ${rows(['Pair', 'Use', 'WCAG', 'APCA Lc', 'Verdict'], E.pairs.map(p => [esc(p.role), esc(p.use), esc(p.wcag + ':1'), esc(p.apca),
      p.pass ? 'passes both' : p.wcagPass ? 'WCAG pass · below APCA target' : '<b>fails WCAG</b>']))}
    ${E.fixes.length ? `<p>The nearest fix for each pair below target, changing only OKLCH lightness so the hue stays the brand's:</p>
      ${rows(['Pair', 'From', 'To', 'Result'], E.fixes.map(f => [esc(f.role), `<code>${esc(f.from)}</code>`, `<code>${esc(f.to)}</code>`,
        esc(`WCAG ${f.wcag}:1 · APCA ${f.apca}${f.severity === 'error' ? ' — needed' : ' — advisory'}`)]))}` : ''}
    ${soft.length && !fails.length ? '<p>Every pair passes WCAG AA; the APCA notes are advisory and do not block the build.</p>' : ''}
    ${E.photos.length ? `<h3>Photography against the palette</h3>${rows(['Picture', 'Dominant colours', 'Distance from the brand (ΔE OK)'],
      E.photos.map(p => [esc(p.file), p.top.map(h => `<code>${esc(h)}</code>`).join(' '), esc(p.brandFit == null ? '—' : p.brandFit)]))}` : ''}
    <h3>Type — ${esc(E.headlines)} headlines measured, ${esc(E.applied)} sized by measurement</h3>
    ${E.overflowed.length ? `<p>At the specified size these headlines would have run wider than their column; the measured size in <code>css/engine.css</code> prevents it:</p>
      ${rows(['Headline', 'Where', 'Overflow at the specified size'], E.overflowed.map(o => [esc(o.text), esc(o.id),
        esc(o.rows.map(r => `${r.vw}px: +${r.overflow_px}px`).join(', '))]))}` : '<p>No headline overflows its column at the specified sizes.</p>'}
    ${E.notes.length ? `<p class="count">${E.notes.map(esc).join(' · ')}</p>` : ''}
    <p class="count">${esc(E.plates)} plate(s) drawn · engine time ${esc(Math.round((E.ms || 0) / 100) / 10)}s</p>
  </section>`);
  }

  const rounds = rep.rounds || [];
  extra.push(`<section class="${rep.count ? '' : 'good'}"><h2>${n++} · Repairs made by the build <span class="count">${esc(rep.count)} repair${rep.count === 1 ? '' : 's'}</span></h2>
    ${rep.count ? `<p>The built pages were opened in Chrome at 390, 768 and 1440px. Every problem with a concrete remedy, and every value that
      rendered differently from this specification, was fixed in the built files — stylesheet repairs in <code>css/fixes.css</code>, scoped to
      the page and the widths they were found at, and markup repairs in the pages themselves — and the pages were checked again.</p>
      ${rounds.length ? rows(['Round', 'Changes', 'Errors', 'Warnings', 'Off the specification'], rounds.map(r => [
        String(r.round), String(r.remedies), `${r.errorsBefore} → ${r.errorsAfter}`, `${r.warningsBefore} → ${r.warningsAfter}`,
        `${r.divergedBefore} → ${r.divergedAfter}`])) : ''}
      ${rows(['Problem', 'Where', 'Repair', 'Pages', 'Widths'], (rep.items || []).map(x => [
        `<b>${esc(x.rule)}</b><br><span class="count">${esc(x.detail || '')}</span>`,
        `<code>${esc(String(x.selector).slice(0, 140))}</code>`, `<code>${esc(x.change)}</code>`,
        esc((x.pages || []).join(', ')), esc((x.widths || []).join(' / ') + 'px')]))}
      ${(rep.missed || []).length ? `<p>${esc(rep.missed.length)} markup repair(s) could not be placed and are listed under the final check.</p>` : ''}`
    : '<p>The pages were checked at 390, 768 and 1440px and nothing needed repairing.</p>'}
  </section>`);

  const issues = q.issues || [];
  const clean = !!q.clean;
  extra.push(`<section class="${clean && (!fid || fid.faithful) ? 'good' : 'warn'}"><h2>${n++} · The final check</h2>
    <p>${q.error ? `The final check did not complete: ${esc(q.error)}.`
      : clean ? `Clean: no errors and no warnings across ${esc(q.pages)} page(s) at ${esc((q.widths || []).join(', '))}px.`
      : `${esc(q.errors)} error(s) and ${esc(q.warnings)} warning(s) remain — listed below. They have no mechanical remedy and need a person.`}
      ${q.before ? ` Before repair the build had ${esc(q.before.errors)} error(s), ${esc(q.before.warnings)} warning(s) and ${esc(q.before.diverged)} value(s) off the specification.` : ''}</p>
    ${fid ? `<p>${fid.faithful
      ? `Fidelity: ${esc(fid.matched)} of ${esc(fid.checked)} specified values were read back out of the browser and every one matches${fid.unchecked ? `; ${esc(fid.unchecked)} are not comparable to a computed style` : ''}.`
      : `Fidelity: ${esc(fid.diverged)} value(s) still differ from the specification.`}</p>` : ''}
    ${issues.length ? rows(['Level', 'Problem', 'Where', 'Widths'], issues.map(i => [esc(i.level), `<b>${esc(i.rule)}</b> ${esc(i.detail)}`,
      esc(i.where || ''), esc((i.widths || []).join(' / ') + 'px')])) : ''}
    ${fid && !fid.faithful ? rows(['Selector', 'Property', 'Specified', 'Rendered'], (fid.divergences || []).map(d => [
      `<code>${esc(d.selector)}</code>`, esc(d.property), `<code>${esc(d.want)}</code>`, `<code>${esc(d.got)}</code>`])) : ''}
  </section>`);

  return render(spec, doc)
    .replace('<p class="eyebrow">Build specification</p>', '<p class="eyebrow">Final specification</p>')
    .replace(/<title>([^<]*)— build specification<\/title>/, '<title>$1— final specification</title>')
    .replace('<footer>', extra.join('\n') + '\n<footer>');
}

module.exports = { render, renderFinal };
