import { h, icon, svgNode, frame } from './dom.js';

const put = (pane, ...kids) => pane.replaceChildren(h('div', { class: 'scene' }, ...kids));
const keep = (pane, key, make) => {
  if (pane.dataset.scene !== key) { pane.dataset.scene = key; make(); }
  return pane.firstElementChild;
};
const GATES = ['Build', 'Technical SEO', 'Media', 'Security', 'Privacy', 'Content and claims', 'Statements', 'Licences', 'Code weight', 'Responsive', 'Accessibility', 'Text over pictures', 'Seen as a visitor', 'Human touch', 'Brand rules', 'What you asked for', 'Shopify store', 'User flows', 'Calls to action', 'Originality', 'Cross-browser', 'Performance (lab)'];

export const scenes = {
  site(pane, S, e) {
    keep(pane, 'site', () => put(pane, h('h2', {}, 'Reading the current website'), h('ul', { class: 'bits' })));
    pane.querySelector('.bits').append(h('li', {}, e.title || e.url));
  },
  brief(pane, S, { brief: b }) {
    pane.dataset.scene = 'brief';
    put(pane, h('h2', {}, b.brand), h('p', { style: 'font-size:1.2rem;max-width:56ch' }, b.summary), h('ul', { class: 'bits' }, (b.offer || []).map(o => h('li', {}, o))),
      h('div', { class: 'dials' }, Object.entries(b.personality || {}).map(([k, v]) => h('div', { class: 'dial' }, h('span', {}, k), h('div', {}, h('i', { style: `width:${v}%` }))))),
      h('div', { class: 'cols' }, h('div', {}, h('h3', {}, 'Who it is for'), h('ul', {}, (b.audience || []).map(a => h('li', {}, h('b', {}, a.name), `. ${a.needs}`)))), h('div', {}, h('h3', {}, 'Buyers expect'), h('ul', {}, (b.conventions || []).map(x => h('li', {}, x)))), h('div', {}, h('h3', {}, 'Tired in this category'), h('ul', {}, (b.stale || []).map(x => h('li', {}, x))))));
  },
  corpus(pane, S, e) { S.total = e.total; },
  ref(pane, S, e) {
    S.refs = S.refs || new Map();
    S.refs.set(e.host, e);
    if (pane.dataset.scene === 'brief' || pane.dataset.scene === 'site') return;
    scenes.wall(pane, S, e);
  },
  wall(pane, S, e) {
    keep(pane, 'wall', () => {
      put(pane, h('h2', {}, 'Studying the best work out there'), h('p', { class: 'mut count' }), h('div', { class: 'wall' }));
      for (const r of S.refs.values()) scenes.tile(pane, S, r);
    });
    scenes.tile(pane, S, e);
    pane.querySelector('.count').textContent = `${[...S.refs.values()].filter(r => !r.skipped).length} studied for technique, ${[...S.refs.values()].filter(r => r.skipped).length} skipped by the rules. Patterns only, nothing is copied.`;
  },
  tile(pane, S, r) {
    const wall = pane.querySelector('.wall'), old = wall.querySelector(`[data-h="${CSS.escape(r.host)}"]`);
    const el = h('div', { class: 'ref', 'data-h': r.host, 'data-skip': Boolean(r.skipped) }, h('div', { class: `im ${r.shot ? 'has' : ''}`, style: r.shot ? `background-image:url(/ref/${encodeURIComponent(r.host)}.jpg)` : '' }, (r.colors || []).map(c => h('i', { style: `background:${c}` }))),
      h('div', {}, h('b', {}, r.host), h('span', { class: 'mut' }, r.skipped ? r.skipped : `${r.score}, ${r.families?.[0] || r.group}`)));
    old ? old.replaceWith(el) : wall.append(el);
  },
  digest(pane, S, { digest: d }) {
    if (S.refs?.size) { pane.dataset.scene = ''; scenes.wall(pane, S, [...S.refs.values()][0]); } else put(pane);
    const top = rows => rows.slice(0, 8).map(([k, n]) => h('li', {}, `${k} (${n})`));
    pane.firstElementChild.prepend(h('div', { class: 'cols' }, h('div', {}, h('h3', {}, 'Techniques in use'), h('ul', {}, top(d.techniques))), h('div', {}, h('h3', {}, 'Typefaces seen'), h('ul', {}, top(d.families))),
      h('div', {}, h('h3', {}, 'Average scores'), h('div', { class: 'dials' }, Object.entries(d.average || {}).map(([k, v]) => h('div', { class: 'dial' }, h('span', {}, k), h('div', {}, h('i', { style: `width:${v}%` }))))))));
  },
  dossier(pane, S, e) {
    pane.dataset.scene = 'dossier';
    const list = (t, rows) => rows?.length ? h('div', {}, h('h3', {}, t), h('ul', {}, rows.map(r => h('li', {}, r)))) : null;
    put(pane, h('h2', {}, 'What the category does, and what is left to own'), e.rivals?.length ? h('p', { class: 'mut' }, 'Studied: ', e.rivals.join(', ')) : null,
      h('div', { class: 'cols' }, list('Everyone does this', e.conventions), list('Nobody does this well', e.whitespace), list('Only this brand could own', e.own)), e.bar ? h('p', { class: 'big' }, e.bar) : null);
  },
  boards() {},
  boardsPick(pane, S, q, card) {
    pane.dataset.scene = 'boards';
    const boards = q.spec.options.map(o => h('button', { class: 'board', type: 'button', 'aria-pressed': String(o.value === q.spec.recommended), onclick: e => { card.pick(o.value); boards.forEach(b => b.setAttribute('aria-pressed', String(b === e.currentTarget))); card.dispatchEvent(new Event('input')); } },
      h('div', { class: 'fr' }, frame(`/site/${S.id}/${o.board}/`, o.label)), h('div', { class: 'tx' }, o.value === q.spec.recommended ? h('span', { class: 'rec' }, 'Suggested') : null, h('h3', {}, o.label), h('div', { class: 'sw' }, Object.values(o.palette).map(c => h('i', { style: `background:${c}` }))),
        h('p', {}, o.idea), o.story ? h('p', { class: 'mut' }, o.story) : null, o.principles?.length ? h('ul', { class: 'bits' }, o.principles.map(x => h('li', {}, x))) : null, o.beats?.length ? h('p', { class: 'mut' }, 'Beats: ', o.beats.join(' · ')) : null, h('p', { class: 'mut' }, `${o.fonts.display} with ${o.fonts.text}. ${(o.feel || []).join(', ')}.`), o.refs?.length ? h('p', { class: 'mut' }, 'Learns from ', o.refs.map(r => `${r.site} (${r.pattern})`).join('; ')) : null)));
    put(pane, h('h2', {}, 'Three ways this could look'), h('div', { class: 'boards' }, boards));
    card.addEventListener('change', e => { if (e.target.name === 'board') boards.forEach((b, n) => b.setAttribute('aria-pressed', String(String(q.spec.options[n].value) === e.target.value))); });
  },
  sitemap(pane, S, e) {
    pane.dataset.scene = 'sitemap';
    put(pane, h('h2', {}, 'The shape of the site'), h('div', { class: 'map' }, svgNode(e.svg)), h('div', { class: 'cols' }, (e.journeys || []).map(j => h('div', {}, h('h3', {}, j.segment), h('p', {}, `${j.entry} to ${(j.path || []).join(' to ')}`), h('p', { class: 'mut' }, `Risk: ${j.risk}. Answer: ${j.answer}`)))));
  },
  style(pane, S, e) {
    pane.dataset.scene = 'style';
    put(pane, h('h2', {}, 'A style language of its own'), h('div', { class: 'tones' }, Object.entries(e.tones).map(([k, t]) => h('div', { style: `background:${t.bg};color:${t.fg}` }, h('b', {}, k), h('span', {}, t.bg, h('br'), `${e.ratios[k]} to 1`)))),
      h('div', { class: 'type' }, h('b', {}, e.fonts.display), h('span', { class: 'mut' }, `Headlines in ${e.fonts.display}, reading text in ${e.fonts.text}. Both open licence and self-hosted.`)), h('div', { class: 'arts' }, e.art.map(a => svgNode(a))));
  },
  readiness(pane, S, e) {
    pane.dataset.scene = 'ready';
    put(pane, h('h2', {}, 'Ready to build'), h('ul', { class: 'bits' }, h('li', {}, `Design file: ${e.design}`), h('li', {}, `${e.photos} pictures from you`), h('li', {}, e.logo ? 'Logo ready' : 'Name set in type')), h('ul', {}, (e.gaps || []).map(g => h('li', { class: 'mut' }, g))));
  },
  copy(pane, S, e) {
    S.copy = [...(S.copy || []).filter(c => c.page !== e.page), e];
    if (['boards', 'style', 'sitemap'].includes(pane.dataset.scene)) return;
    pane.dataset.scene = 'copy';
    put(pane, h('h2', {}, 'Words going down'), h('div', { class: 'lines' }, S.copy.map(c => h('div', {}, h('b', {}, `${c.page}: ${c.title}`), c.lines.map(l => h('p', {}, l.replaceAll('*', '')))))));
  },
  sir(pane, S, e) {
    pane.dataset.scene = 'sir';
    put(pane, h('h2', {}, 'One document describes the whole site'), h('ul', { class: 'bits' }, h('li', {}, `${e.pages} pages`), h('li', {}, `${e.sections} sections`), h('li', {}, `${e.assets} pictures planned`), h('li', {}, `Version ${e.version}`)));
  },
  pictures(pane, S, e) {
    keep(pane, 'pics', () => put(pane, h('h2', {}, 'Pictures arriving'), h('p', { class: 'mut count' }), h('div', { class: 'pics' })));
    pane.querySelector('h2').textContent = e.ready >= e.total ? `All ${e.total} pictures made` : `Making pictures: ${e.ready} of ${e.total} ready`;
    pane.querySelector('.count').textContent = e.tried >= e.total ? (e.tried > e.ready ? `${e.tried - e.ready} became original artwork instead.` : '') : `Each has its own time limit, and the whole set stops after ${Math.round(e.budget / 60 * 10) / 10} min, so pictures never hold the build up.`;
  },
  picture(pane, S, e) {
    keep(pane, 'pics', () => put(pane, h('h2', {}, 'Pictures arriving'), h('p', { class: 'mut count' }), h('div', { class: 'pics' })));
    pane.querySelector('.pics').append(h('figure', {}, e.file ? h('img', { src: `/files/${S.id}/media/${e.file}.webp`, alt: e.alt, loading: 'lazy' }) : null, h('figcaption', {}, { generated: 'AI-made', cc0: 'Open licence', upload: 'Yours', 'own-site': 'Yours' }[e.origin] || 'Artwork')));
  },
  variants(pane, S, e) {
    pane.dataset.scene = 'variants';
    put(pane, h('h2', {}, 'Openings compared side by side'), h('p', {}, e.why), h('div', { class: 'boards' }, e.names.map((n, i) => h('figure', { class: 'board', 'aria-pressed': String(i === e.best) }, h('img', { src: `/files/${S.id}/variants/${n}.jpg`, alt: `Opening ${i + 1}` })))));
  },
  critique(pane, S, e) {
    pane.dataset.scene = 'critique';
    put(pane, h('h2', {}, 'A second pair of eyes'), h('p', { style: 'max-width:60ch' }, e.verdict), h('div', { class: 'dials' }, Object.entries(e.scores || {}).map(([k, v]) => h('div', { class: 'dial' }, h('span', {}, k.replace('_', ' ')), h('div', {}, h('i', { style: `width:${v}%` }))))), h('ul', { class: 'bits' }, (e.applied || []).map(a => h('li', {}, a))));
  },
  gates(pane, S, e) {
    put(pane, h('h2', {}, e.attempt > 1 ? `Checking everything again, round ${e.attempt}` : 'Checking everything'), h('p', { class: 'mut' }, `Nothing is released on a single failed check. Up to ${e.of} rounds.`),
      h('div', { class: 'gates' }, GATES.map(g => h('div', { class: 'gate', 'data-s': 'wait', 'data-g': g }, h('b', {}, g), h('small', {}, 'Waiting')))));
  },
  gate(pane, S, { gate: g }) {
    const old = pane.querySelector(`[data-g="${CSS.escape(g.name)}"]`);
    const el = h('div', { class: 'gate', 'data-s': g.status, 'data-g': g.name }, h('b', {}, g.name), h('div', {}, h('span', { class: 'tag' }, icon({ pass: 'check', fail: 'x' }[g.status] || 'warn'), { pass: 'Passed', fail: `${g.failures.length} to fix`, warn: 'Note' }[g.status]), h('small', { style: 'display:block' }, g.detail)),
      g.failures.length ? h('ul', {}, g.failures.slice(0, 3).map(f => h('li', {}, `${f.page || ''} ${f.msg}`.slice(0, 130)))) : null);
    old ? old.replaceWith(el) : pane.querySelector('.gates')?.append(el);
  },
  repair(pane, S, e) { pane.querySelector('h2').textContent = `Repairing ${e.count} findings`; },
  report(pane, S, e) {
    pane.dataset.scene = 'report';
    put(pane, h('h2', {}, e.green ? 'Every check is green' : 'Some checks need a decision'), h('div', { class: 'gates' }, e.gates.map(g => h('div', { class: 'gate', 'data-s': g.status }, h('b', {}, g.name), h('small', {}, g.detail)))), h('a', { class: 'btn', href: `/api/jobs/${S.id}/report`, target: '_blank', rel: 'noopener', style: 'justify-self:start' }, 'Open the release report'));
  },
  library(pane, S, e) {
    pane.dataset.scene = 'library';
    put(pane, h('h2', {}, 'Every part is in your library'), h('div', { class: 'chipsets' }, e.colors.map(c => h('span', { class: 'sw' }, h('i', { style: `background:${c.value}` }), c.value))), h('p', { class: 'mut' }, e.families.join(', ')), h('ol', { class: 'path' }, e.pages.map(p => h('li', {}, p))), h('p', {}, `${e.lines} lines of copy and ${e.art} drawings stored.`));
  },
  concept(pane, S, e) {
    pane.dataset.scene = 'concept';
    put(pane, h('h2', {}, 'The idea for this page'), h('p', { class: 'big' }, e.idea), e.device ? h('p', { class: 'mut' }, e.device) : null, h('ol', { class: 'path' }, e.sections.map(s => h('li', {}, s.composition))));
  },
  jury(pane, S, e) {
    pane.dataset.scene = 'jury';
    put(pane, h('h2', {}, `Jury round ${e.round}`), h('div', { class: 'gates' }, h('div', { class: 'gate', 'data-s': e.human >= 80 ? 'pass' : 'warn' }, h('b', {}, `${e.human} of 100`), h('small', {}, 'made by a person')), h('div', { class: 'gate', 'data-s': e.craft >= 80 ? 'pass' : 'warn' }, h('b', {}, `${e.craft} of 100`), h('small', {}, 'craft'))), h('p', {}, e.verdict), e.tells.length ? h('p', { class: 'mut' }, `Being fixed: ${e.tells.join('; ')}.`) : null);
  },
  guidelines(pane, S, e) {
    pane.dataset.scene = 'guidelines';
    const g = e.guide;
    put(pane, h('h2', {}, g.brand), h('p', {}, g.summary), g.aesthetic?.length ? h('div', { class: 'bits' }, g.aesthetic.map(t => h('span', { class: 'chip' }, t))) : null, h('ol', { class: 'path' }, (g.flow || []).map(f => h('li', {}, h('b', {}, f.page), f.purpose ? ` ${f.purpose}` : ''))));
  },
  flow(pane, S, e) {
    pane.dataset.scene = 'flow';
    put(pane, h('h2', {}, `${e.linked} links mapped`), h('ol', { class: 'path' }, e.pages.map(p => h('li', {}, h('b', {}, p.label), ` ${p.path}, ${p.links} links`))));
  },
  match(pane, S, e) {
    if (pane.dataset.scene !== 'match') { pane.dataset.scene = 'match'; put(pane, h('h2', {}, 'Laying each page over your Figma'), h('div', { class: 'gates', id: 'matches' })); }
    document.getElementById('matches')?.append(h('div', { class: 'gate', 'data-s': e.score >= 95 ? 'pass' : 'fail' }, h('b', {}, e.page), h('small', {}, `${e.score}% match`)));
  },
  released(pane, S) { pane.dataset.scene = 'released'; put(pane, h('h2', {}, 'Signed off and ready to go live')); },
  kept(pane) { pane.dataset.scene = 'kept'; put(pane, h('h2', {}, 'Kept as a draft'), h('p', { class: 'mut' }, 'Ask for changes in the Website tab, then run the checks again from Download.')); },
  confetti() {
    const box = h('div', { class: 'confetti', 'aria-hidden': 'true' }, Array.from({ length: 70 }, (_, i) => h('i', { style: `left:${Math.random() * 100}%;background:${['#ffcf33', '#ff6a93', '#3d6bff', '#15122e'][i % 4]};border-radius:${i % 3 ? 0 : 50}%;animation-delay:${Math.random() * 1.2}s` })));
    document.body.append(box);
    setTimeout(() => box.remove(), 5200);
  },
  answerText(key, v) {
    if (key === 'direction') return `Direction ${Number(v?.index ?? v) + 1}${v?.note ? `, with a note: ${v.note}` : ''}`;
    if (key === 'facts') return `${(v?.proof || []).length} facts confirmed`;
    if (key === 'assets') return v?.files?.length ? `${v.files.length} files added` : 'Nothing supplied';
    if (key === 'signoff') return `${(v?.checked || []).length} items ticked`;
    if (key === 'clarify') return Object.values(v || {}).filter(Boolean).join('. ') || 'Nothing to add';
    if (key === 'catalogue') return (v?.files?.length || v?.keep?.length) ? `${(v.files || []).length} files, ${(v.keep || []).length} products from the website` : 'Add products later in Shopify';
    if (key === 'shelf') return `${(v || []).length} assets kept`;
    if (key === 'own_site') return v === 'yes' ? 'Yes, it is our website' : 'Not our website';
    if (key === 'final') return { yes: 'Yes, it is final and good', change: `Not yet${v?.note ? `: ${v.note}` : ''}`, draft: 'Keep as a draft' }[v?.choice] || 'Answered';
    if (key === 'fonts') return v?.files?.length ? `${v.files.length} font files added` : 'No font files';
    if (key.startsWith('claims')) return `${(v || []).length} confirmed`;
    if (key === 'pages') return `${(v || []).length} pages`;
    if (key === 'hero') return `Opening ${Number(v) + 1}`;
    if (Array.isArray(v)) return v.length ? v.join(', ') : 'None';
    if (v && typeof v === 'object') return Object.values(v).filter(Boolean).join(', ');
    return v ? String(v) : 'Skipped';
  },
};
