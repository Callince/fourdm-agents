import { h, icon, api, toast, frame } from './dom.js';
import { studio } from './studio.js';
import { uploadFig } from './questions.js';

const root = document.getElementById('app');
let config;
let draft = {};  // the brief being typed survives a visit to Settings

const IDEAS = [
  ['A clinic', 'A children\'s dental clinic in Coimbatore called Little Pearl. We want parents to feel calm and book a first visit.'],
  ['A maker', 'We make hand-block printed cotton bedding in Jaipur, sold online and to boutique hotels. The brand is called Neel House.'],
  ['A school', 'A residential school near Ooty with a forest campus. We want enquiries from parents of classes six to nine.'],
  ['A product', 'TideLog, software that helps small exporters track shipping documents. Our buyers are operations managers.'],
];

const ACCEPT = 'image/*,.svg,.json,.html,.htm,.css,.pdf,.ai,.psd,.psb,.xd,.idml,.ase,.aco,.pptx,.docx,.zip,.sketch,.ttf,.otf,.woff,.woff2';

/** Files to study before building. Kept in the browser until the project exists, then sent. */
function shelf(files) {
  const list = h('ul', { class: 'files' });
  const draw = () => list.replaceChildren(...files.map((f, n) => h('li', {}, h('span', {}, f.name), h('small', { class: 'mut' }, `${(f.size / 1e6).toFixed(1)} MB`), h('button', { type: 'button', class: 'btn lite small', onclick: () => { files.splice(n, 1); draw(); } }, 'Remove'))));
  const add = picked => { files.push(...picked); draw(); };
  const pick = h('input', { type: 'file', multiple: true, accept: ACCEPT, onchange: e => add([...e.target.files]) });
  const drop = h('label', { class: 'drop', ondragover: e => { e.preventDefault(); drop.classList.add('over'); }, ondragleave: () => drop.classList.remove('over'), ondrop: e => { e.preventDefault(); drop.classList.remove('over'); add([...e.dataTransfer.files]); } }, pick, h('b', {}, 'Add design files to study'), h('br'), h('span', { class: 'mut' }, 'JSON tokens, HTML, PDF, Illustrator, Photoshop, XD, IDML, PowerPoint, Word, swatches, logos, photos, fonts or a zip'));
  draw();
  return h('div', { class: 'opts' }, drop, list);
}

async function send(id, files) {
  for (const file of files) {
    const body = new FormData();
    body.append('file', file);
    const r = await fetch(`/api/jobs/${id}/upload`, { method: 'POST', body });
    if (!r.ok) toast(`${file.name}: ${(await r.json().catch(() => ({}))).detail || 'not accepted'}`);
  }
  await api(`/api/jobs/${id}/control`, { action: 'begin' });
}

async function home() {
  document.body.dataset.track = 'understand';
  document.title = 'Website Factory';
  config = await api('/api/config');
  const jobs = await api('/api/jobs');
  const text = h('textarea', { id: 'brief', placeholder: 'Tell me about the business in your own words, or paste its website address.', 'aria-label': 'About the business', rows: 3, value: draft.text || '', oninput: e => { draft.text = e.target.value; } });
  const err = h('p', { class: 'err', role: 'alert' });
  const ticks = config.attestations.map(([key, label]) => h('label', { class: 'tick' }, h('input', { type: 'checkbox', value: key, name: 'attest', checked: Boolean(draft.ticks?.includes(key)), onchange: keep }), h('span', {}, label)));
  function keep() { draft.ticks = ticks.map(t => t.firstChild).filter(i => i.checked).map(i => i.value); }
  const all = h('input', { type: 'checkbox', onchange: e => { ticks.forEach(t => { t.firstChild.checked = e.target.checked; }); keep(); } });
  const start = config.ready ? (draft.tier && draft.tier !== 'draft' ? draft.tier : 'signature') : 'draft';
  const tiers = h('fieldset', { class: 'tiers' }, h('legend', { class: 'mut', style: 'margin-bottom:.5rem' }, 'How far should I go?'),
    Object.entries(config.tiers).filter(([key]) => key !== 'exact').map(([key, t]) => h('label', { class: 'tier' }, h('input', { type: 'radio', name: 'tier', value: key, checked: key === start, onchange: () => { draft.tier = key; }, disabled: key !== 'draft' && !config.ready }),
      h('b', {}, t.label), h('small', {}, key === 'draft' ? 'No model calls. Free.' : `About ${t.estimate}`), h('small', {}, `${t.minutes} min, never over ${t.limit}. Up to ${t.pages} pages${t.corpus ? `, ${t.corpus} sites studied` : ''}`))));
  const auto = h('input', { type: 'checkbox', checked: true, role: 'switch' });
  const go = h('button', { class: 'btn', type: 'submit' }, 'Start building', icon('arrow'));
  draft.files ||= [];
  const mode = () => draft.mode || (config.keys.figma_token.set ? 'design' : 'brief');
  const link = h('input', { class: 'in big', id: 'figma', type: 'url', placeholder: 'https://www.figma.com/design/… or /proto/…', 'aria-label': 'Figma link', value: draft.figma || '', oninput: e => { draft.figma = e.target.value; } });
  const token = config.keys.figma_token.set ? h('p', { class: 'mut' }, 'Your Figma token is set. The file is read once, stored in your library, and built from there.') : h('p', { class: 'mut' }, 'Add a Figma access token in Settings, or open the design in the Figma desktop app with its desktop MCP server on (Dev Mode). ', h('button', { class: 'btn lite small', type: 'button', onclick: settings }, 'Open Settings'));
  const where = h('fieldset', { class: 'tiers' }, h('legend', { class: 'mut', style: 'margin-bottom:.5rem' }, 'Which platform should it be built on?'), config.adapters.filter(a => !a.locked).map((a, n) => h('label', { class: 'tier' }, h('input', { type: 'radio', name: 'platform', value: a.key, checked: (draft.platform || 'static') === a.key || (!draft.platform && n === 0), onchange: () => { draft.platform = a.key; } }), h('b', {}, a.label), h('small', {}, a.note))));
  const x = config.tiers.exact;
  const steps = h('ol', { class: 'path' }, ['Reads every layer, word, colour and link', 'Stores it all in your Source Library', 'Builds it to the pixel on your platform', 'Proves it against Figma, page by page', 'You approve, then download the final folder'].map(t => h('li', {}, t)));
  const figNote = h('small', { class: 'mut' }, draft.figName ? `${draft.figName}.fig ready. It is read from the file itself.` : 'No Figma limit applies: in Figma choose File, then Save local copy, and upload the .fig here.');
  const figPick = h('input', { type: 'file', accept: '.fig', hidden: true, onchange: async e => {
    const file = e.target.files[0];
    if (!file) return;
    figNote.textContent = `Uploading ${file.name}…`;
    try { const got = await uploadFig(file); draft.fig = got.fig; draft.figName = got.name; figNote.textContent = `${got.name}.fig ready (${got.mb} MB). It is read from the file itself, with no Figma API.`; }
    catch (x) { figNote.textContent = x.message; }
  } });
  const figRow = h('div', { class: 'row' }, h('button', { type: 'button', class: 'btn lite small', onclick: () => figPick.click() }, 'Or upload the saved .fig file'), figNote, figPick);
  const designPart = h('div', { class: 'stack' }, h('p', { class: 'mut' }, 'Paste the link of a finished design, or upload the design file itself. It is developed exactly as drawn: nothing is redesigned.'), link, figRow, token, steps, where, h('p', { class: 'mut' }, `About ${x.estimate} and ${x.minutes} minutes of work. It stops at ${x.limit} minutes whatever happens, not counting time it waits for you.`));
  const form = h('form', { class: 'launch', onsubmit: async e => {
    e.preventDefault();
    err.textContent = '';
    go.disabled = true;
    try {
      const design = mode() === 'design';
      if (design && !link.value.trim() && !draft.fig) throw new Error('Paste the Figma link or upload the .fig file first.');
      const { id } = await api('/api/jobs', { text: design ? '' : text.value, ...(!design && site.value.trim() ? { url: site.value.trim() } : {}), ...(!design && target.value ? { platform: target.value } : {}), ...(design ? { figma: link.value, ...(draft.fig ? { fig: draft.fig } : {}), platform: form.querySelector('[name=platform]:checked')?.value } : {}), defer: draft.files.length > 0, tier: form.querySelector('[name=tier]:checked')?.value, autopilot: auto.checked, attest: ticks.map(t => t.firstChild).filter(i => i.checked).map(i => i.value) });
      if (draft.files.length) { go.textContent = 'Sending your files'; await send(id, draft.files); }
      draft = {};
      location.hash = `#/p/${id}`;
    } catch (x) { err.textContent = x.message; details.open = true; go.disabled = false; }
  } });
  const details = h('details', { class: 'agree' }, h('summary', {}, 'Four things to confirm before we start'), h('label', { class: 'tick' }, all, h('b', {}, 'I confirm all four')), ticks,
    h('p', { class: 'mut', style: 'padding:.4rem 0 .7rem;font-size:.92rem' }, 'The factory refuses unlawful work, never invents facts about a business, and records a licence for every asset.'));
  const site = h('input', { class: 'in', type: 'url', placeholder: 'Your website, if you have one: its logo, pictures, colours and words are gathered', 'aria-label': 'Your website', value: draft.url || '', oninput: e => { draft.url = e.target.value; } });
  const target = h('select', { class: 'in', name: 'target', 'aria-label': 'Where it will be built', onchange: e => { draft.target = e.target.value; } }, h('option', { value: '' }, 'Where it will be built: ask me later'), config.adapters.filter(a => !a.locked).map(a => h('option', { value: a.key, selected: draft.target === a.key }, `${a.label}: ${a.note}`)));
  const briefPart = h('div', { class: 'stack' }, text, site, target, h('div', { class: 'ideas' }, IDEAS.map(([label, full]) => h('button', { class: 'chip', type: 'button', onclick: () => { text.value = draft.text = full; text.focus(); } }, label))),
    tiers, config.ready ? '' : h('p', { class: 'mut' }, 'Add a model key in Settings to unlock the full tiers. The free draft works without one.'));
  const tab = (key, label, note) => h('button', { type: 'button', role: 'tab', 'aria-selected': String(mode() === key), onclick: e => { draft.mode = key; swap(); e.currentTarget.focus(); } }, h('b', {}, label), h('small', {}, note));
  const tabsEl = h('div', { class: 'modes', role: 'tablist', 'aria-label': 'How do you want to start?' });
  const swap = () => {
    tabsEl.replaceChildren(tab('design', 'From a Figma design', 'Developed exactly as drawn'), tab('brief', 'From a brief', 'Designed for you'));
    designPart.hidden = mode() !== 'design';
    briefPart.hidden = mode() === 'design';
  };
  swap();
  form.append(tabsEl, designPart, briefPart, shelf(draft.files), details, err,
    h('div', { class: 'go' }, h('label', { class: 'switch' }, auto, 'Autopilot answers for me if I step away'), go));
  root.replaceChildren(h('div', { class: 'home' },
    h('div', { class: 'shapes', 'aria-hidden': 'true' }, h('i'), h('i'), h('i'), h('i')),
    h('header', { class: 'top' }, h('a', { class: 'logo', href: '#/' }, h('img', { src: '/web/mark.svg', alt: '' }), h('span', {}, 'Website Factory')), h('span', { class: 'sp' }), h('button', { class: 'btn small', onclick: settings }, icon('gear'), 'Settings')),
    h('main', {}, h('section', { class: 'hero' }, h('h1', {}, 'What shall we build today?'), form),
      jobs.length ? h('section', { class: 'works' }, h('h2', {}, 'Your projects'), h('div', { class: 'grid' }, jobs.map(work))) : null)));
  text.focus({ preventScroll: true });
}

const STATUS = { running: 'Building', paused: 'Paused', released: 'Released', draft: 'Draft, not released', done: 'Done', error: 'Needs attention', refused: 'Refused' };

function work(j) {
  const pv = h('div', { class: 'pv' }, j.build ? frame(`/site/${j.id}/${j.build}/`, '') : Object.values(j.palette || { a: '#ffcf33', b: '#ff6a93', c: '#3d6bff', d: '#19cf8f' }).map(c => h('i', { style: `background:${c}` })));
  return h('a', { class: 'work', href: `#/p/${j.id}` }, pv, h('div', { class: 'tx' }, h('b', {}, j.name), h('span', { class: 'state', 'data-s': j.waiting ? 'paused' : j.status }, j.waiting ? 'Waiting for you' : STATUS[j.status] || j.status), h('small', { class: 'mut' }, `${j.mode === 'design' ? 'From Figma. ' : ''}$${j.spent.toFixed(2)} spent`)));
}

async function settings() {
  const [c, m] = await Promise.all([api('/api/config'), api('/api/models').catch(() => ({ anthropic: [], openrouter: [] }))]);
  const keyField = (key, label, hint) => h('label', { class: 'field' }, h('span', {}, label), h('input', { class: 'in', type: 'password', name: key, autocomplete: 'off', placeholder: c.keys[key].set ? `Set, ends in ${c.keys[key].tail}${c.keys[key].source === 'shared' ? ' (shared with your other apps)' : ''}` : hint }));
  const list = h('datalist', { id: 'models' }, [...m.anthropic, ...m.openrouter].map(x => h('option', { value: x.id }, `$${x.in?.toFixed(2)} in, $${x.out?.toFixed(2)} out per million`)));
  const roles = { director: 'Strategy and art direction', maker: 'Writing and structure', bulk: 'Checks and quick edits', reviewer: 'Independent review' };
  const status = h('p', { class: 'mut', role: 'status' });
  const dlg = h('dialog', {}, h('form', { method: 'dialog', class: 'stack', onsubmit: async e => {
    e.preventDefault();
    const data = Object.fromEntries(new FormData(e.target));
    const body = { autopilot_seconds: data.autopilot_seconds, openrouter_fallback: Boolean(data.fallback), models: Object.fromEntries(Object.keys(roles).map(r => [r, data[`m_${r}`]])) };
    ['anthropic_key', 'openrouter_key', 'fal_key', 'figma_token'].forEach(k => { if (data[k]) body[k] = data[k]; });
    try { await api('/api/config', body); } catch (x) { status.textContent = x.message; return; }
    dlg.close();
    toast('Settings saved');
    if (!location.hash.startsWith('#/p/')) home();
  } }, h('h2', {}, 'Settings'), keyField('anthropic_key', 'Anthropic key', 'sk-ant-…'), keyField('openrouter_key', 'OpenRouter key (optional)', 'Used as a fallback, or for any other model'),
    keyField('fal_key', 'fal key for AI photography (optional)', 'fal.ai key'), keyField('figma_token', 'Figma access token (optional)', 'Read access, to open supplied designs'), desktopLine(),
    h('div', { class: 'two' }, Object.entries(roles).map(([r, label]) => h('label', { class: 'field' }, h('span', {}, label), h('input', { class: 'in', name: `m_${r}`, list: 'models', value: c.settings.models[r] })))), list,
    h('div', { class: 'two' }, h('label', { class: 'field' }, h('span', {}, 'Autopilot waits (seconds)'), h('input', { class: 'in', type: 'number', min: 10, max: 600, name: 'autopilot_seconds', value: c.settings.autopilot_seconds })),
      h('label', { class: 'switch' }, h('input', { type: 'checkbox', name: 'fallback', checked: c.settings.openrouter_fallback }), 'Fall back to OpenRouter')),
    status, h('div', { class: 'two' }, h('button', { class: 'btn lite', type: 'button', onclick: async () => {
      status.textContent = 'Checking keys. This is free.';
      let t;
      try { t = await api('/api/config/test', {}); } catch (x) { status.textContent = x.message; return; }
      status.textContent = `Anthropic: ${t.anthropic.ok ? 'working' : t.anthropic.error}. OpenRouter: ${t.openrouter.ok ? 'working' : t.openrouter.error}.`;
    } }, 'Check keys'), h('button', { class: 'btn' }, 'Save')),
    h('button', { class: 'btn line small', type: 'button', onclick: () => dlg.close() }, 'Close')));
  document.body.append(dlg);
  dlg.addEventListener('close', () => dlg.remove());
  dlg.showModal();
}

let leave = null, turn = 0;
// Whether the Figma desktop app is serving designs. It stands in when Figma's file API will not read a file.
function desktopLine() {
  const line = h('p', { class: 'mut', style: 'font-size:.9rem' }, 'Checking the Figma desktop app…');
  api('/api/figma/desktop').then(d => {
    line.textContent = d.ok
      ? `Figma desktop app connected. It is used when Figma's file API will not read a file. ${d.reads_left} desktop reads left today.`
      : 'Figma desktop app not connected. To use it when the file API is limited: open the design in the Figma desktop app, switch to Dev Mode, and turn on "Enable desktop MCP server". It needs a Dev or Full seat on the team that owns the file.';
  }).catch(() => { line.textContent = 'The Figma desktop app status could not be checked.'; });
  return line;
}

async function route() {
  const mine = ++turn;
  leave?.();
  leave = null;
  const m = location.hash.match(/^#\/p\/([0-9a-f]{12})$/);
  try {
    if (m) {
      const exit = await studio(root, m[1], settings, () => mine === turn);
      if (mine === turn) leave = exit;
      else { exit?.(); return; }
    }
    else await home();
  } catch (e) {
    root.replaceChildren(h('main', { class: 'idle', style: 'min-height:100dvh' }, h('h1', {}, 'That did not load'), h('p', {}, e.message), h('a', { class: 'btn', href: '#/' }, 'Back to projects')));
  }
  root.focus({ preventScroll: true });
}
addEventListener('hashchange', route);
route();
