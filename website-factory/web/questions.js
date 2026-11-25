import { h, icon, toast, frame } from './dom.js';

// A design saved from Figma (.fig), uploaded once and read from the file itself.
export async function uploadFig(file) {
  const body = new FormData();
  body.append('file', file);
  const r = await fetch('/api/figma/file', { method: 'POST', body });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(data.detail || 'That file could not be uploaded.');
  return data;
}

/** One question card. Every kind has a recommended answer, except the legal ones. */
export function question(q, ctx) {
  const s = q.spec, kind = KINDS[s.kind] || KINDS.text;
  const part = kind(s, ctx);
  const go = h('button', { class: 'btn', type: 'submit' }, part.label || 'Continue', icon('arrow'));
  const clock = h('span', { class: 'clock' });
  let held = false, off = false, autoAt = ctx.autoAt;
  const timed = s.auto && s.recommended !== null && s.recommended !== undefined;
  const card = h('form', { class: 'ask', novalidate: true, onsubmit: async e => {
    e.preventDefault();
    const value = part.read();
    if (value === undefined) return;
    go.disabled = true;
    try { await ctx.done(value); } catch (x) { toast(x.message); go.disabled = false; }
  } }, h('h2', {}, s.title), s.body ? h('p', {}, s.body) : null, part.el, s.why ? h('p', { class: 'why' }, s.why) : null, h('div', { class: 'foot' }, clock, go));
  const stop = () => { if (!held && timed) { held = true; clock.replaceChildren('Autopilot is waiting for you'); ctx.hold(); } };
  card.addEventListener('input', stop);
  card.addEventListener('pointerdown', e => { if (e.target.closest('input, textarea, select, label, .board')) stop(); });
  if (timed) {
    const wait = s.seconds || ctx.cfg.settings.autopilot_seconds;
    let total = Math.max(1, (autoAt || Date.now() / 1000 + wait) - Date.now() / 1000);
    const ring = h('svg:circle', { cx: 12, cy: 12, r: 10 });
    const text = document.createTextNode('');
    clock.append(h('svg:svg', { viewBox: '0 0 24 24', 'aria-hidden': 'true' }, h('svg:circle', { cx: 12, cy: 12, r: 10 }), ring), text);
    const tick = setInterval(() => {
      if (!card.isConnected || held) return clearInterval(tick);
      if (!ctx.auto()) { off = true; ring.style.strokeDashoffset = '0'; text.textContent = 'Autopilot is off'; return undefined; }
      if (off || !autoAt) { off = false; total = wait; autoAt = Date.now() / 1000 + wait; }
      const left = Math.max(0, autoAt - Date.now() / 1000);
      ring.style.strokeDashoffset = String(63 * (1 - left / total));
      text.textContent = `Autopilot picks the suggestion in ${Math.ceil(left)}s`;
    }, 1000);
  } else if (s.legal) clock.append('This one needs you');
  card.pick = part.pick;
  return card;
}

const radio = (name, o, rec) => h('label', { class: 'opt', 'data-lock': Boolean(o.locked) }, h('input', { type: 'radio', name, value: o.value, checked: o.value === rec, disabled: Boolean(o.locked) }), h('b', {}, o.label, o.value === rec ? ' (suggested)' : ''), o.locked || o.note ? h('small', {}, o.locked || o.note) : null);
const field = (f, cls = '') => h('label', { class: `field ${f.wide ? 'wide' : ''} ${cls}` }, h('span', {}, f.label), h('input', { class: 'in', name: f.key, value: f.value || '', required: f.required }));

const KIND_OF = name => (/\.svg$/i.test(name) ? ['logo'] : /\.(json|html?)$/i.test(name) ? ['design'] : ['logo', 'photo']);

const KINDS = {
  form(s) {
    const el = h('div', { class: 'opts' }, s.fields.map(f => field(f)));
    return { el, label: 'Looks right', read: () => {
      const bad = [...el.querySelectorAll('[required]')].find(i => !i.value.trim());
      if (bad) { bad.focus(); return undefined; }
      return Object.fromEntries([...el.querySelectorAll('input')].map(i => [i.name, i.value.trim()]));
    } };
  },
  choice(s) {
    const el = h('fieldset', { class: 'opts' }, h('legend', { class: 'skip' }, s.title), s.options.map(o => radio('choice', o, s.recommended)));
    return { el, read: () => el.querySelector(':checked')?.value };
  },
  multi(s) {
    const el = h('fieldset', { class: 'opts' }, h('legend', { class: 'skip' }, s.title), s.options.map(o => h('label', { class: 'tick' }, h('input', { type: 'checkbox', value: o.value, checked: s.recommended?.includes(o.value) }), h('span', {}, h('b', {}, o.label), o.note ? h('small', {}, o.note) : null))));
    return { el, read: () => [...el.querySelectorAll(':checked')].map(i => i.value) };
  },
  text(s) {
    const input = h('textarea', { class: 'in', placeholder: s.placeholder || '', 'aria-label': s.title, rows: 2 });
    if (s.upload !== 'fig') return { el: input, label: 'Continue', read: () => input.value };
    // The design itself, saved from Figma: read from the file, so no Figma limit applies.
    let fig = '';
    const note = h('small', { class: 'mut' }, 'Or upload the design itself: in Figma choose File, then Save local copy.');
    const picker = h('input', { type: 'file', accept: '.fig', hidden: true, onchange: async e => {
      const file = e.target.files[0];
      if (!file) return;
      note.textContent = `Uploading ${file.name}…`;
      try {
        const got = await uploadFig(file);
        fig = got.fig;
        note.textContent = `${got.name}.fig ready (${got.mb} MB). Press Continue.`;
      } catch (x) { note.textContent = x.message; }
    } });
    const pick = h('button', { type: 'button', class: 'btn lite small', onclick: () => picker.click() }, 'Upload the .fig file');
    return { el: h('div', { class: 'stack' }, input, h('div', { class: 'row' }, pick, note), picker), label: 'Continue', read: () => (fig ? `fig:${fig}` : input.value) };
  },
  shelf(s, ctx) {
    const el = h('fieldset', { class: 'shelfpick' }, h('legend', { class: 'skip' }, s.title), s.options.map(o => h('label', { title: o.note }, h('input', { type: 'checkbox', value: o.value, checked: s.recommended?.includes(o.value) }), h('img', { src: `/files/${ctx.id}/library/${o.file}`, alt: o.label, loading: 'lazy' }), h('small', {}, o.note || o.label))));
    const none = h('button', { type: 'button', class: 'btn lite small', onclick: () => el.querySelectorAll('input').forEach(i => { i.checked = !i.checked; }) }, 'Flip all');
    return { el: h('div', { class: 'opts' }, none, el), label: 'Keep these', read: () => [...el.querySelectorAll(':checked')].map(i => Number(i.value)) };
  },
  catalogue(s, ctx) {
    const files = [], list = h('ul', { class: 'files' }), rights = h('input', { type: 'checkbox' });
    const draw = () => list.replaceChildren(...files.map((f, n) => h('li', {}, h('span', {}, f.name), h('button', { type: 'button', class: 'btn lite small', onclick: () => { files.splice(n, 1); draw(); } }, 'Remove'))));
    const add = async picked => {
      for (const file of picked) {
        const body = new FormData();
        body.append('file', file);
        try {
          const r = await fetch(`/api/jobs/${ctx.id}/upload`, { method: 'POST', body });
          const d = await r.json().catch(() => ({}));
          if (r.ok && d.kind === 'list') files.push(d); else toast(d.detail || `${file.name} is not a product file (.csv or .xlsx)`);
        } catch { toast(`${file.name} could not be sent. Please try again.`); }
      }
      draw();
    };
    const drop = h('label', { class: 'drop' }, 'Add a product file (.csv or .xlsx)', h('input', { type: 'file', multiple: true, accept: '.csv,.xlsx', onchange: e => add([...e.target.files]) }));
    const found = s.options.length ? h('fieldset', { class: 'goods' }, h('legend', {}, `${s.options.length} found on your website`), s.options.map(o => h('label', { class: 'tick' }, h('input', { type: 'checkbox', value: o.value }), h('span', {}, h('b', {}, o.label), h('small', {}, o.note))))) : null;
    const el = h('div', { class: 'opts' }, drop, list, found, h('label', { class: 'tick' }, rights, h('span', {}, 'These are our products and the prices are right')));
    return { el, label: 'Continue', read: () => {
      const keep = [...el.querySelectorAll('.goods :checked')].map(i => Number(i.value));
      if ((files.length || keep.length) && !rights.checked) { toast('Please confirm these are your products and the prices are right.'); rights.focus(); return undefined; }
      return { files: files.map(f => f.id), keep, rights: rights.checked };
    } };
  },
  fonts(s, ctx) {
    const files = [];
    const list = h('ul', { class: 'files' });
    const draw = () => list.replaceChildren(...files.map((f, n) => h('li', {}, h('span', {}, f.name), h('button', { type: 'button', class: 'btn lite small', onclick: () => { files.splice(n, 1); draw(); } }, 'Remove'))));
    const rights = h('input', { type: 'checkbox' });
    const pick = h('input', { type: 'file', multiple: true, accept: '.ttf,.otf,.woff,.woff2', onchange: async e => {
      for (const file of e.target.files) {
        const body = new FormData();
        body.append('file', file);
        try { const r = await fetch(`/api/jobs/${ctx.id}/upload`, { method: 'POST', body }); const d = await r.json().catch(() => ({})); if (r.ok) files.push(d); else toast(d.detail || `${file.name} was not accepted`); } catch { toast(`${file.name} could not be sent.`); }
      }
      draw();
      el.dispatchEvent(new Event('input', { bubbles: true }));
    } });
    const el = h('div', { class: 'opts' }, h('label', { class: 'drop' }, pick, h('b', {}, `Add the ${s.families.join(' and ')} files`), h('br'), h('span', { class: 'mut' }, s.families.map(f => `${f}: ${(s.weights?.[f] || []).join(', ')}`).join(' · '))), list, h('label', { class: 'tick' }, rights, h('span', {}, 'Our licence for these fonts covers use on a website')));
    return { el, label: 'Continue', read: () => {
      if (files.length && !rights.checked) { toast('Please confirm your licence covers the web.'); rights.focus(); return undefined; }
      return { files: files.map(f => f.id), rights: rights.checked };
    } };
  },
  final(s) {
    const note = h('textarea', { class: 'in', rows: 2, placeholder: 'What should change?', 'aria-label': 'What should change', hidden: true });
    const el = h('fieldset', { class: 'opts' }, h('legend', { class: 'skip' }, s.title), s.options.map(o => h('label', { class: `opt big ${o.value}` }, h('input', { type: 'radio', name: 'final', value: o.value, onchange: () => { note.hidden = o.value !== 'change' || s.exact; } }), h('b', {}, o.label))), note);
    return { el, label: 'Confirm', read: () => {
      const choice = el.querySelector(':checked')?.value;
      if (!choice) { toast('Please choose one.'); return undefined; }
      if (choice === 'change' && !s.exact && !note.value.trim()) { note.focus(); return undefined; }
      return { choice, note: note.value.trim() };
    } };
  },
  facts(s) {
    const grid = h('div', { class: 'two' }, s.fields.map(f => field(f)));
    const ticks = s.candidates.map(c => h('label', { class: 'tick' }, h('input', { type: 'checkbox', value: c }), h('span', {}, c)));
    const more = h('textarea', { class: 'in', rows: 3, placeholder: 'Anything else you can prove, one per line. For example: Founded in 2011.', 'aria-label': 'More facts' });
    return { el: h('div', { class: 'opts' }, grid, ticks.length ? h('p', {}, h('b', {}, 'I found these. Tick only what is true.')) : null, ticks, more), label: 'These are true',
      read: () => ({ ...Object.fromEntries([...grid.querySelectorAll('input')].map(i => [i.name, i.value.trim()])), proof: [...ticks.map(t => t.firstChild).filter(i => i.checked).map(i => i.value), ...more.value.split('\n').map(x => x.trim()).filter(Boolean)] }) };
  },
  assets(s, ctx) {
    const files = [];
    const list = h('ul', { class: 'files' });
    const draw = () => list.replaceChildren(...files.map((f, n) => h('li', {}, h('span', {}, f.name), h('select', { 'aria-label': `Use ${f.name} as`, onchange: e => { f.kind = e.target.value; } }, KIND_OF(f.name).map(k => h('option', { value: k, selected: k === f.kind }, k))),
      h('button', { type: 'button', class: 'btn lite small', onclick: () => { files.splice(n, 1); draw(); } }, 'Remove'))));
    const add = async picked => {
      for (const file of picked) {
        const body = new FormData();
        body.append('file', file);
        try {
          const r = await fetch(`/api/jobs/${ctx.id}/upload`, { method: 'POST', body });
          const d = await r.json().catch(() => ({}));
          if (r.ok) files.push(d); else toast(d.detail || `${file.name} was not accepted`);
        } catch { toast(`${file.name} could not be sent. Please try again.`); }
      }
      draw();
      card.dispatchEvent(new Event('input', { bubbles: true }));
    };
    const pick = h('input', { type: 'file', multiple: true, accept: 'image/*,.svg,.json,.html', onchange: e => add([...e.target.files]) });
    const drop = h('label', { class: 'drop', ondragover: e => { e.preventDefault(); drop.classList.add('over'); }, ondragleave: () => drop.classList.remove('over'), ondrop: e => { e.preventDefault(); drop.classList.remove('over'); add([...e.dataTransfer.files]); } }, pick, h('b', {}, 'Drop files here, or choose them'), h('br'), h('span', { class: 'mut' }, 'Logo, photos, design tokens (JSON) or an HTML design'));
    const figma = h('input', { class: 'in', placeholder: 'Figma link (optional)', 'aria-label': 'Figma link' });
    const own = h('input', { type: 'checkbox' });
    const rights = h('input', { type: 'checkbox' });
    const card = h('div', { class: 'opts' }, drop, list, figma,
      s.own_images?.length ? [h('label', { class: 'tick' }, own, h('span', {}, h('b', {}, 'Reuse pictures from my current site'), h('small', {}, `${s.own_images.length} found`)))] : null,
      h('label', { class: 'tick' }, rights, h('span', {}, 'I own these or have permission to use them on this website')));
    return { el: card, label: 'Continue', read: () => {
      if ((files.length || own.checked) && !rights.checked) { toast('Please confirm you have the right to use these.'); rights.focus(); return undefined; }
      return { files: files.map(f => ({ id: f.id, kind: f.kind })), use_own: own.checked, own_images: own.checked ? s.own_images : [], figma: figma.value.trim(), rights: rights.checked };
    } };
  },
  boards(s) {
    const el = h('fieldset', { class: 'opts' }, h('legend', { class: 'skip' }, s.title), s.options.map(o => radio('board', { ...o, note: o.idea }, s.recommended)));
    const note = h('input', { class: 'in', placeholder: 'Anything to nudge? (optional)', 'aria-label': 'Note on the direction' });
    return { el: h('div', { class: 'opts' }, el, note), label: 'Build this one', pick: v => { el.querySelector(`[value="${v}"]`).checked = true; },
      read: () => ({ index: Number(el.querySelector(':checked')?.value ?? s.recommended), note: note.value.trim() }) };
  },
  shots(s, ctx) {
    const el = h('fieldset', { class: 'opts' }, h('legend', { class: 'skip' }, s.title), s.options.map(o => h('label', { class: 'opt' }, h('input', { type: 'radio', name: 'shot', value: o.value, checked: o.value === s.recommended }), h('img', { src: `/files/${ctx.id}/${o.shot}`, alt: o.label, style: 'border-radius:10px' }), h('b', {}, o.label, o.value === s.recommended ? ' (suggested)' : ''))));
    return { el, read: () => Number(el.querySelector(':checked')?.value ?? s.recommended) };
  },
  signoff(s) {
    const ticks = s.options.map(o => h('label', { class: 'tick' }, h('input', { type: 'checkbox', value: o.value }), h('span', {}, o.label)));
    const name = h('input', { class: 'in', placeholder: 'Your name', 'aria-label': 'Your name', autocomplete: 'name' });
    return { el: h('div', { class: 'opts' }, ticks, s.green ? name : null), label: s.green ? 'Sign off' : 'Keep as draft',
      read: () => {
        const checked = ticks.map(t => t.firstChild).filter(i => i.checked).map(i => i.value);
        if (s.green && checked.length === ticks.length && !name.value.trim()) { name.focus(); return undefined; }
        if (s.green && checked.length < ticks.length && !confirm('Some items are not ticked, so the site stays a draft. Continue?')) return undefined;
        return { checked, name: name.value.trim() };
      } };
  },
};
export { frame };
