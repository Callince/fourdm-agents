import { h, icon, api, toast } from './dom.js';
import { question } from './questions.js';
import { scenes } from './scenes.js';

const TRACKS = { understand: 'Understand', design: 'Design', build: 'Build', release: 'Release' };
const WORDS = { running: 'Building', paused: 'Paused', released: 'Released', draft: 'Draft', done: 'Done', error: 'Stopped', refused: 'Refused' };

export async function studio(root, id, openSettings, current = () => true) {
  const [cfg, first] = await Promise.all([api('/api/config'), api(`/api/jobs/${id}`)]);
  if (!current()) return null;
  const S = { id, cfg, job: first.job, spent: first.spent, pages: first.site?.pages || [], build: first.job.state.build || 0, device: 'desktop', page: '/', tab: 'scene', live: false, opened: Date.now(), worked: first.job.state.worked || 0, limit: first.limit, mode: first.mode, stages: first.stages, match: first.match || [], pack: first.job.state.package };

  // ---- frame
  const rail = h('ol', { class: 'rail', 'aria-label': 'Stages' }, S.stages.map(([track, title], n) => h('li', { 'data-s': n < S.job.stage ? 'done' : '', title: `${n + 1}. ${title}` })));
  const stageName = h('span', {}, ''), trackName = h('span', {}, '');
  const money = h('b', {}, `$${S.spent.toFixed(2)}`), clock = h('small', {}, '');
  const name = h('b', {}, S.job.name);
  const autopilot = h('input', { type: 'checkbox', role: 'switch', checked: S.job.autopilot, onchange: async e => { const on = e.target.checked; try { await api(`/api/jobs/${id}/control`, { action: 'autopilot', on }); } catch (x) { e.target.checked = !on; toast(x.message); } } });
  const pause = h('button', { class: 'icon', 'aria-label': 'Pause', onclick: () => control(S.job.status === 'running' ? 'pause' : 'resume') }, icon('pause'));
  const log = h('div', { class: 'log', role: 'log', 'aria-label': 'What the agents are doing', tabindex: '0' });
  const asks = h('div', { 'aria-live': 'polite' });
  const now = h('div', { class: 'now', role: 'status', hidden: true });
  const thought = h('input', { class: 'in', placeholder: 'Tell me anything, any time', 'aria-label': 'Tell me anything, any time', maxlength: 4000 });
  const tell = h('form', { class: 'tell', onsubmit: async e => {
    e.preventDefault();
    const text = thought.value.trim();
    if (!text) return;
    try {
      await api(`/api/jobs/${id}/mind`, { text });
      line('me', 'You said', text);
      thought.value = '';
      if (S.tab === 'mind') mind();
    } catch (x) { toast(x.message); }
  } }, thought, h('button', { class: 'btn small', type: 'submit' }, 'Tell'));
  const panes = {
    scene: h('div', { class: 'pane', role: 'tabpanel' }, idle('Warming up the presses')),
    preview: h('div', { class: 'pane prev', role: 'tabpanel', hidden: true }),
    compare: h('div', { class: 'pane', role: 'tabpanel', hidden: true }),
    mind: h('div', { class: 'pane', role: 'tabpanel', hidden: true }),
    library: h('div', { class: 'pane', role: 'tabpanel', hidden: true }),
    checks: h('div', { class: 'pane', role: 'tabpanel', hidden: true }, idle('Checks run after the build')),
    files: h('div', { class: 'pane', role: 'tabpanel', hidden: true }),
  };
  const labels = { scene: 'Live', mind: 'Understood', preview: 'Website', ...(S.mode === 'design' ? { compare: 'Compare' } : {}), library: 'Library', checks: 'Checks', files: 'Download' };
  const tabs = Object.fromEntries(Object.entries(labels).map(([k, v]) => [k, h('button', { role: 'tab', 'aria-selected': String(k === S.tab), onclick: () => show(k) }, v)]));
  const view = h('section', { class: 'view', 'aria-label': 'Stage' }, h('div', { class: 'tabs', role: 'tablist' }, Object.values(tabs), h('span', { class: 'sp' }),
    h('button', { class: 'icon', 'aria-label': 'Settings', onclick: openSettings }, icon('gear')), h('button', { class: 'icon', 'aria-label': 'Delete project', onclick: remove }, icon('bin'))), Object.values(panes));
  root.replaceChildren(h('div', { class: 'studio' },
    h('header', { class: 'bar' }, h('a', { class: 'who', href: '#/', 'aria-label': 'All projects' }, h('img', { src: '/web/mark.svg', alt: '' }), name), h('div', { class: 'mid' }, rail, h('p', { class: 'stagename' }, stageName, trackName)),
      h('div', { class: 'tools' }, h('label', { class: 'switch' }, autopilot, 'Auto'), pause, h('div', { class: 'meter', title: 'Spent on this project' }, money, clock))),
    h('main', { class: 'floor' }, h('div', { class: 'talk' }, now, log, asks, tell), view)));

  const timer = setInterval(() => {
    const waiting = S.job.status === 'running' && Boolean(asks.firstElementChild);
    if (S.job.status === 'running' && !waiting) S.worked += 1;
    if (waiting !== S.waiting) { S.waiting = waiting; trackName.textContent = waiting ? 'Waiting for you' : WORDS[S.job.status] || ''; }
    const t = Math.round(S.worked);
    clock.textContent = `${Math.floor(t / 60)}:${String(t % 60).padStart(2, '0')} of ${S.limit} min`;
    clock.title = 'Working time. It stops at the limit, and waiting for you is not counted.';
    alive();
  }, 1000);

  // ---- a sign of life, every second: who is working, for how long, and whether anything is moving
  const mmss = t => `${Math.floor(t / 60)}:${String(Math.round(t) % 60).padStart(2, '0')}`;
  function alive() {
    if (S.job.status !== 'running') { now.hidden = true; return; }
    now.hidden = false;
    const p = S.pulse, since = S.pulseAt ? (Date.now() - S.pulseAt) / 1000 : null;
    let state = 'ok', head = 'Starting up', sub = 'Waiting for the first sign of life';
    if (asks.firstElementChild && (since === null || p.waiting)) {
      state = 'wait'; head = 'Waiting for your answer'; sub = 'Nothing is spent or timed while you decide.';
    } else if (since === null) {
      if ((Date.now() - S.opened) / 1000 > 20) { now.hidden = true; return; }  // an app that sends no heartbeat is not a stopped app
    } else if (since > 25) {
      state = 'lost'; head = `No word from the app for ${mmss(since)}`;
      sub = 'The connection may have dropped. Reload this page; if it stays like this, press pause and then play. Finished work is kept.';
    } else if (p.waiting || asks.firstElementChild) {
      state = 'wait'; head = 'Waiting for your answer'; sub = 'Nothing is spent or timed while you decide.';
    } else {
      const quiet = p.quiet + since, a = p.active || [];
      const who = a.length ? a.slice(-2).reverse().map(x => `${x.agent}${x.doing ? `: ${x.doing}` : ''} (${mmss(x.secs + since)})`).join(' · ') : 'Between steps';
      head = who + (a.length > 2 ? ` and ${a.length - 2} more` : '');
      const left = Math.max(0, p.limit - p.worked - since);
      if (quiet < 60) sub = `Working. Last activity ${Math.round(quiet)} s ago. About ${mmss(left)} of working time left.`;
      else if (quiet < 180) { state = 'slow'; sub = `Quiet for ${mmss(quiet)}. Still working: a model or service is taking its time. Every step has its own time limit and moves on by itself.`; }
      else { state = 'stuck'; sub = `No progress for ${mmss(quiet)}. This step should stop itself soon. If it does not, press pause and then play: finished work is kept.`; }
    }
    now.dataset.s = state;
    now.replaceChildren(h('i', { 'aria-hidden': 'true' }), h('b', {}, head), h('small', {}, sub));
  }

  function idle(text) {
    return h('div', { class: 'idle' }, h('div', { class: 'press', 'aria-hidden': 'true' }, h('i'), h('i'), h('i'), h('i')), h('h2', {}, text));
  }
  function show(key) {
    S.tab = key;
    Object.entries(panes).forEach(([k, p]) => { p.hidden = k !== key; });
    Object.entries(tabs).forEach(([k, t]) => t.setAttribute('aria-selected', String(k === key)));
    if (key === 'preview') preview();
    if (key === 'files') files();
    if (key === 'library') library();
    if (key === 'mind') mind();
    if (key === 'compare') compare();
  }
  async function control(action) {
    try { await api(`/api/jobs/${id}/control`, { action }); return true; } catch (e) { toast(e.message); return false; }
  }
  async function remove() {
    if (!confirm('Delete this project and all its files? This cannot be undone.')) return;
    if (await control('delete')) location.hash = '#/';
  }

  new ResizeObserver(() => { log.scrollTop = log.scrollHeight; }).observe(log);

  // ---- activity
  const lines = new Map();
  function line(state, who, text, key) {
    let el = key && lines.get(key);
    const dot = h('span', { class: 'dot' }, state === 'start' ? null : icon({ warn: 'warn', fallback: 'warn', me: 'user' }[state] || 'check'));
    const body = h('div', {}, h('b', {}, who), text ? h('span', {}, text) : null);
    if (el) { el.dataset.s = state; el.replaceChildren(dot, body); }
    else { el = h('div', { class: 'ln', 'data-s': state }, dot, body); log.append(el); if (key) lines.set(key, el); }
    requestAnimationFrame(() => { log.scrollTop = log.scrollHeight; });
  }
  function status(value, text) {
    S.job.status = value;
    pause.replaceChildren(icon(value === 'running' ? 'pause' : 'play'));
    pause.setAttribute('aria-label', value === 'running' ? 'Pause' : 'Resume');
    pause.hidden = !['running', 'paused', 'error'].includes(value);
    trackName.textContent = WORDS[value] || value;
    if (value === 'error' || value === 'refused') line('warn', value === 'refused' ? 'This cannot be built' : 'The build stopped', text);
  }

  // ---- preview
  const frameEl = h('iframe', { title: 'Website preview', sandbox: 'allow-scripts allow-forms' });
  const screen = h('div', { class: 'screen' }, frameEl);
  const pageSel = h('select', { 'aria-label': 'Page', onchange: e => { S.page = e.target.value; load(true); } });
  const sizes = { desktop: 1440, tablet: 820, mobile: 390 };
  const seg = h('div', { class: 'seg', role: 'group', 'aria-label': 'Screen size' }, Object.keys(sizes).map(d => h('button', { 'aria-pressed': String(d === S.device), onclick: e => { S.device = d; seg.querySelectorAll('button').forEach(b => b.setAttribute('aria-pressed', String(b === e.target))); fit(); } }, d[0].toUpperCase() + d.slice(1))));
  const label = h('span', { class: 'mut' });
  const input = h('input', { class: 'in', placeholder: 'Ask for any change, for example: make the headline bolder', 'aria-label': 'Ask for a change' });
  const send = h('button', { class: 'btn' }, 'Change');
  const editBar = h('div', { class: 'edit' }, h('form', { onsubmit: e => { e.preventDefault(); change(input.value); } }, input, send), h('button', { class: 'btn lite', onclick: async () => { try { await api(`/api/jobs/${id}/undo`, {}); toast('Went back one version'); } catch (e) { toast(e.message); } } }, icon('undo'), 'Undo'),
    h('div', { class: 'chips' }, ['Make the colours braver', 'Use a calmer layout rhythm', 'Try a different headline typeface', 'Shorten the copy on the home page'].map(t => h('button', { class: 'chip', onclick: () => change(t) }, t))));
  if (S.mode === 'design') editBar.replaceChildren(h('p', { class: 'mut' }, 'Built exactly from your Figma, so the design is locked here. Change it in Figma, then choose "read it again".'));
  panes.preview.append(h('div', { class: 'ctl' }, pageSel, seg, label, h('span', { style: 'flex:1' }), h('button', { class: 'btn lite small', onclick: () => window.open(`/site/${id}/${S.build}/`, '_blank', 'noopener') }, icon('out'), 'Open')), screen, editBar);
  function fit() {
    const w = sizes[S.device], box = screen.getBoundingClientRect();
    if (!box.width) return;
    const k = Math.min(1, box.width / w);
    Object.assign(frameEl.style, { width: `${w}px`, height: `${box.height / k}px`, transform: `scale(${k})`, left: `${Math.max(0, (box.width - w * k) / 2)}px` });
  }
  new ResizeObserver(fit).observe(screen);
  function load(force) {
    if (!S.build) return;
    const src = `/site/${id}/${S.build}${S.page}`;
    if (force || frameEl.dataset.src !== src) { frameEl.dataset.src = src; frameEl.src = src; }
  }
  function preview() {
    pageSel.replaceChildren(...(S.pages.length ? S.pages : [{ path: '/', label: 'Home' }]).map(p => h('option', { value: p.path }, p.label)));
    pageSel.value = S.page;
    load();
    fit();
  }
  async function change(text) {
    if (!text.trim()) return;
    send.disabled = true;
    line('me', 'You', text);
    try {
      const r = await api(`/api/jobs/${id}/edit`, { text });
      line(r.done.length ? 'good' : 'warn', r.reply || 'Done', r.done.join(', '));
      input.value = '';
    } catch (e) { toast(e.message); } finally { send.disabled = false; }
  }

  // ---- what was understood from everything you said
  async function mind() {
    let d;
    try { d = await api(`/api/jobs/${id}/mind`); } catch (e) { toast(e.message); return; }
    const act = async (b, action, text = '') => {
      try { await api(`/api/jobs/${id}/mind`, { belief: b.id, action, text }); mind(); } catch (e) { toast(e.message); }
    };
    const how = { stated: 'You said it', implied: 'Read between the lines', guessed: 'A hunch' };
    const result = { kept: 'Kept on the site', partly: 'Partly on the site', missed: 'Not on the site yet', outside: 'Not something a page can show', undone: 'You undid this' };
    const card = b => {
      const fix = h('input', { class: 'in', value: b.text, 'aria-label': 'What you meant' });
      const edit = h('form', { class: 'row', hidden: true, onsubmit: e => { e.preventDefault(); act(b, 'change', fix.value); } }, fix, h('button', { class: 'btn small', type: 'submit' }, 'Save'));
      return h('article', { class: 'belief', 'data-b': b.basis }, h('p', {}, b.text), b.quote && b.quote.toLowerCase() !== b.text.toLowerCase() ? h('q', {}, b.quote) : null,
        h('meter', { min: 0, max: 1, value: b.weight, title: 'How much it seems to matter to you' }),
        h('small', { class: 'mut' }, [how[b.basis], b.agents.length ? `Used by ${b.agents.slice(-4).join(', ')}` : '', result[b.outcome] || ''].filter(Boolean).join('. ')), edit,
        h('div', { class: 'row' }, b.basis !== 'stated' ? h('button', { class: 'btn lite small', type: 'button', onclick: () => act(b, 'right') }, 'That is right') : null,
          h('button', { class: 'btn lite small', type: 'button', onclick: () => { edit.hidden = !edit.hidden; fix.focus(); } }, 'Not quite'), h('button', { class: 'btn lite small', type: 'button', onclick: () => act(b, 'forget') }, 'Forget it')));
    };
    const live = d.beliefs.filter(b => b.status === 'live');
    const groups = Object.entries(d.kinds).map(([k, title]) => [title, live.filter(b => b.kind === k)]).filter(([, rows]) => rows.length);
    panes.mind.replaceChildren(h('div', { class: 'scene' }, h('h2', {}, live.length ? 'What I understand about you' : 'Nothing understood yet'),
      h('p', { class: d.gist ? 'big' : 'mut' }, d.gist || 'Everything you write, choose, change or add is thought about and kept here. It guides every agent. Put right anything that is off.'),
      groups.map(([title, rows]) => h('section', { class: 'lib' }, h('h3', {}, title), h('div', { class: 'beliefs' }, rows.map(card)))),
      d.heard.length ? h('details', {}, h('summary', {}, `Your own words, kept exactly (${d.heard.length})`), h('ul', {}, d.heard.map(x => h('li', {}, x.by === 'person' ? '' : '(autopilot) ', x.raw.slice(0, 300))))) : null));
  }

  // ---- the Source Library: everything read from the supplied material
  async function library() {
    let d;
    try { d = await api(`/api/jobs/${id}/library`); } catch (e) { toast(e.message); return; }
    const file = p => (p.file.startsWith('media/') ? `/files/${id}/${p.file}` : `/files/${id}/library/${p.file}`);
    const of = k => d.parts.filter(p => p.kind === k);
    const ask = h('input', { class: 'in', type: 'search', placeholder: 'Search the library: hands pouring ghee, logo on green, tone of voice', 'aria-label': 'Search the library' });
    const hits = h('div', { class: 'thumbs' });
    ask.addEventListener('change', async () => { const r = await api(`/api/jobs/${id}/library?find=${encodeURIComponent(ask.value)}`); hits.replaceChildren(...(r.parts.length ? r.parts.map(p => h('figure', {}, p.file ? h('img', { src: file(p), alt: p.name }) : null, h('figcaption', {}, `${p.kind}: ${p.name.slice(0, 80)}`))) : [h('p', { class: 'mut' }, 'Nothing matches that.')])); });
    const law = of('rule');
    const block = (title, body) => (body ? h('section', { class: 'lib' }, h('h3', {}, title), body) : null);
    const pics = [...of('logo'), ...of('product'), ...of('people'), ...of('place'), ...of('picture'), ...of('texture'), ...of('pattern'), ...of('page')].filter(p => p.file).slice(0, 48);
    const g = d.guide;
    panes.library.replaceChildren(h('div', { class: 'scene' }, h('h2', {}, d.sources.length ? 'Your Source Library' : 'Nothing in the library yet'),
      h('p', { class: 'mut' }, d.sources.length ? d.sources.map(s => `${s.name}: ${Object.values(s.parts).reduce((a, b) => a + b, 0)} parts`).join(' · ') : 'Designs and files you supply are studied and kept here. Every agent builds from them.'),
      g ? block('Brand guidelines read from the design', h('div', { class: 'guide' }, h('p', {}, h('b', {}, g.brand), ` ${g.summary || ''}`), ...[['Look', g.aesthetic], ['Voice', g.voice], ['Type', g.typography], ['Motifs', g.motifs], ['Components', g.components]].filter(([, v]) => v?.length).map(([k, v]) => h('p', {}, h('b', {}, k), ' ', v.join('; '))), g.imagery ? h('p', {}, h('b', {}, 'Imagery'), ' ', g.imagery) : null)) : null,
      d.sources.length ? h('div', { class: 'stack' }, ask, hits) : null,
      law.length ? block('Brand rules in force', h('div', { class: 'guide' }, law.flatMap(r => Object.entries(r.value).filter(([, v]) => Array.isArray(v) && v.length && typeof v[0] === 'string').map(([k, v]) => h('p', {}, h('b', {}, k.replaceAll('_', ' ')), ' ', v.join('; ')))))) : null,
      block('Official places', of('link').length ? h('p', {}, of('link').slice(0, 24).map(p => p.value.platform || p.name).join(' · ')) : null),
      block('Products and services', of('offer').length ? h('p', {}, of('offer').slice(0, 40).map(p => p.name).join(' · ')) : null),
      block('Colours', of('color').length ? h('div', { class: 'chipsets' }, of('color').slice(0, 24).map(p => h('span', { class: 'sw' }, h('i', { style: `background:${p.name}` }), p.name))) : null),
      block('Type', of('type').length ? h('p', { class: 'mut' }, of('type').slice(0, 14).map(p => p.name).join(' · ')) : null),
      block('Pages and flow', of('page').filter(p => p.value.bands).length ? h('ol', { class: 'path' }, of('page').filter(p => p.value.bands).map(p => h('li', {}, p.name, h('small', { class: 'mut' }, ` ${p.value.bands.length} sections`)))) : null),
      block('Pictures and logos', pics.length ? h('div', { class: 'thumbs' }, pics.map(p => h('figure', {}, h('img', { src: file(p), alt: p.name, loading: 'lazy' }), h('figcaption', {}, p.name.slice(0, 28))))) : null),
      block('Words', of('copy').length ? h('details', {}, h('summary', {}, `${of('copy').length} lines`), h('ul', {}, of('copy').slice(0, 120).map(p => h('li', {}, p.name)))) : null),
      block('Contacts', of('contact').length ? h('p', {}, of('contact').map(p => p.name).join(' · ')) : null)));
  }

  // ---- the design beside the build
  function compare() {
    if (!S.match.length) { panes.compare.replaceChildren(idle('The comparison appears after the build')); return; }
    let now = S.match[0];
    const top = h('img', { alt: 'Figma' }), under = h('img', { alt: 'Built website' }), heat = h('img', { alt: 'Differences', hidden: true });
    const clip = h('div', { class: 'clip' }, top);
    const slide = h('input', { type: 'range', min: 0, max: 100, value: 50, 'aria-label': 'Slide between Figma and the website', oninput: e => { clip.style.clipPath = `inset(0 ${100 - e.target.value}% 0 0)`; line.style.left = `${e.target.value}%`; } });
    const line = h('i', { class: 'seam' });
    const score = h('b', {});
    const load = () => { const v = Date.now(); top.src = `/files/${id}/match/${now.slug}-figma.jpg?${v}`; under.src = `/files/${id}/match/${now.slug}-ours.jpg?${v}`; heat.src = `/files/${id}/match/${now.slug}-heat.jpg?${v}`; score.textContent = `${now.score}% match`; };
    const sel = h('select', { 'aria-label': 'Page', onchange: e => { now = S.match.find(m => m.slug === e.target.value); load(); } }, S.match.map(m => h('option', { value: m.slug }, `${m.page} ${m.score}%`)));
    const diff = h('label', { class: 'switch' }, h('input', { type: 'checkbox', role: 'switch', onchange: e => { heat.hidden = !e.target.checked; } }), 'Show differences');
    clip.style.clipPath = 'inset(0 50% 0 0)';
    panes.compare.replaceChildren(h('div', { class: 'cmp' }, h('div', { class: 'ctl' }, sel, score, h('span', { class: 'mut' }, 'Left: your Figma. Right: the website.'), h('span', { style: 'flex:1' }), diff), slide, h('div', { class: 'cmpbox' }, under, clip, heat, line)));
    load();
  }

  // ---- downloads
  function files() {
    const ready = S.build && S.job.stage >= 8;
    const pk = S.pack;
    panes.files.replaceChildren(h('div', { class: 'scene' }, pk ? h('section', { class: `final ${pk.approved ? 'ok' : ''}` }, h('div', {}, h('h2', {}, pk.approved ? 'Final and approved' : 'Packed as a draft'), h('p', {}, `The complete folder for your developer and hosting team: ${pk.files} files, ${pk.mb} MB, for ${cfg.adapters.find(a => a.key === pk.platform)?.label || pk.platform}. It holds the site, setup and hosting guides, server settings, the brand library, licences and the release report.`)), h('a', { class: 'btn huge', href: `/api/jobs/${id}/package`, download: pk.file }, icon('dl'), 'Download the final folder')) : h('section', { class: 'final' }, h('div', {}, h('h2', {}, 'The final folder comes after your yes'), h('p', {}, 'Look at the website, answer "Is it final and good?", sign off, and the zip for your developer and host is packed here.'))), h('h2', {}, S.job.status === 'released' ? 'Other formats' : 'Take a working copy'),
      h('p', { class: 'mut' }, ready ? 'Each download includes the site, the architecture pack, design tokens, licence record and release report.' : 'Downloads open once the site is built.'),
      ready ? h('div', { class: 'dl' }, cfg.adapters.map(a => (a.locked ? h('div', {}, h('b', {}, a.label), h('span', {}, a.locked)) : h('a', { href: `/api/jobs/${id}/download/${a.key}`, onclick: e => { e.preventDefault(); download(a.key, e.currentTarget); } }, h('b', {}, a.label), h('span', { class: 'mut' }, a.note)))),
        h('a', { href: `/api/jobs/${id}/report`, target: '_blank', rel: 'noopener' }, h('b', {}, 'Release report'), h('span', { class: 'mut' }, 'What was verified, assumed and left for you.')),
        h('a', { href: `/api/jobs/${id}/build-document`, target: '_blank', rel: 'noopener' }, h('b', {}, 'Build document'), h('span', { class: 'mut' }, 'Platform, brand, colours, type, content, CMS and search readiness.'))) : null,
      ready ? h('div', { class: 'bits' }, h('button', { class: 'btn lite', onclick: () => control('reverify') }, 'Run every check again'), S.mode === 'design' ? h('button', { class: 'btn lite', onclick: () => confirm('Read the Figma file again and rebuild every page?') && control('redirect') }, 'Read the Figma again') : h('button', { class: 'btn lite', onclick: () => confirm('Keep this direction and write the site again? Pages, words and pictures are redone.') && control('rebuild') }, 'Rebuild with this direction'), S.mode === 'design' ? null : h('button', { class: 'btn lite', onclick: () => confirm('Go back to choosing a direction? The current design is rebuilt.') && control('redirect') }, 'Choose another direction')) : null,
      ready ? monitor() : null));
  }
  async function download(key, link) {
    if (link.getAttribute('aria-busy')) return;
    link.setAttribute('aria-busy', 'true');
    toast('Packing your files');
    try {
      const r = await fetch(`/api/jobs/${id}/download/${key}`);
      if (!r.ok) throw new Error((await r.json().catch(() => ({}))).detail || `The download failed (${r.status}).`);
      const name = /filename="?([^";]+)/.exec(r.headers.get('content-disposition') || '')?.[1] || `${key}.zip`;
      const url = URL.createObjectURL(await r.blob());
      h('a', { href: url, download: name }).click();
      setTimeout(() => URL.revokeObjectURL(url), 60000);
    } catch (e) { toast(e.message); } finally { link.removeAttribute('aria-busy'); }
  }
  function monitor() {
    const url = h('input', { class: 'in', placeholder: 'https://your-live-site.com', value: S.job.state.monitor?.url || '', 'aria-label': 'Live address' }), out = h('p', { class: 'mut' });
    return h('form', { class: 'card', style: 'background:var(--soft);display:grid;gap:.7rem', onsubmit: async e => {
      e.preventDefault();
      try { const r = await api(`/api/jobs/${id}/monitor`, { url: url.value }); out.textContent = r.check ? `${r.check.ok ? 'Live and healthy' : 'Problem found'}: ${r.check.note}, ${r.check.secs ?? '?'} s. Checked every four hours.` : 'Watching stopped.'; } catch (x) { out.textContent = x.message; }
    } }, h('h3', {}, 'After launch'), h('p', { class: 'mut' }, 'Paste the live address and I will check it every four hours while this app is running.'), url, h('button', { class: 'btn small', style: 'justify-self:start' }, 'Watch it'), out);
  }

  // ---- questions
  function ask(q, autoAt) {
    document.getElementById(`q-${q.key}`)?.remove();  // a re-asked question replaces its old card
    const card = question(q, { id, cfg, autoAt, auto: () => autopilot.checked, done: value => submit(q.key, value), hold: () => api(`/api/jobs/${id}/hold`, { key: q.key }).catch(() => {}) });
    card.id = `q-${q.key}`;
    asks.append(card);
    if (S.live) card.querySelector('input:not([type=checkbox]):not([type=radio]), button')?.focus({ preventScroll: true });
    if (q.spec.kind === 'boards') { scenes.boardsPick(panes.scene, S, q, card); show('scene'); }
    if (['signoff', 'final'].includes(q.spec.kind)) show('preview');
  }
  async function submit(key, value) {
    await api(`/api/jobs/${id}/answer`, { key, value });
  }

  // ---- events
  const run = {
    stage(e) {
      const li = rail.children[e.n];
      if (e.state === 'start') {
        [...rail.children].forEach((x, n) => { x.dataset.s = n < e.n ? 'done' : n === e.n ? 'on' : ''; });
        document.body.dataset.track = e.track;
        stageName.textContent = `${e.n + 1}. ${e.title}`;
        trackName.textContent = TRACKS[e.track];
        S.job.stage = e.n;
      } else { li.dataset.s = 'done'; S.job.stage = e.n + 1; }
    },
    withdrawn(e) {
      for (const key of e.keys) {
        S.settled.delete(key);
        document.querySelectorAll('[id^="q-"]').forEach(c => { if (c.id === `q-${key}` || c.id.startsWith(`q-${key}:`)) c.remove(); });
      }
    },
    status(e) { status(e.status, e.text); if (S.live && S.tab === 'files') files(); if (e.status !== 'running') document.querySelectorAll('.ln[data-s=start]').forEach(l => { l.dataset.s = 'done'; l.firstChild.replaceChildren(icon('check')); }); },
    agent(e) { line(e.state, e.agent, e.note ? `${e.title}. ${e.note[0].toUpperCase()}${e.note.slice(1)}` : e.title, `${e.agent}:${e.title}`); },
    mind(e) { if (S.tab === 'mind') mind(); if (e.gist && S.live) line('done', 'Mind', e.gist); },
    note(e) { line(e.level === 'info' ? 'done' : e.level, e.text); },
    pulse(e) { S.pulse = e; S.pulseAt = Date.now(); alive(); },
    spend(e) { S.spent = e.total; money.textContent = `$${e.total.toFixed(2)}`; },
    preview(e) {
      S.build = e.build;
      S.page = e.paths?.includes(S.page) ? S.page : '/';
      label.textContent = e.label;
      S.pages = (e.paths || ['/']).map(p => ({ path: p, label: p === '/' ? 'Home' : p.replaceAll('/', ' ').trim().replace(/^./, c => c.toUpperCase()) }));
      if (S.live) preview();
      if (S.live && S.tab === 'scene') show('preview');
      if (S.live && S.tab === 'files') files();
    },
    question(e) {
      if (S.settled?.has(e.key)) return;
      ask({ key: e.key, spec: e.spec }, e.auto_at);
    },
    answered(e) {
      document.getElementById(`q-${e.key}`)?.remove();
      line(e.by === 'person' ? 'me' : 'done', e.by === 'person' ? 'You answered' : 'Autopilot answered', scenes.answerText(e.key, e.value));
    },
    scene(e) {
      if (e.scene === 'match') { S.match = [...S.match.filter(m => m.slug !== e.slug), { page: e.page, slug: e.slug, score: e.score }]; if (S.tab === 'compare') compare(); }
      if (['released', 'kept'].includes(e.scene) && S.live) api(`/api/jobs/${id}`).then(d => { S.pack = d.job.state.package; if (S.tab === 'files') files(); }).catch(() => {});
      const pane = ['gates', 'gate', 'repair'].includes(e.scene) ? panes.checks : panes.scene;
      if (!scenes[e.scene]) return;
      scenes[e.scene](pane, S, e);
      if (S.live && e.scene === 'gates') show('checks');
      else if (S.live && pane === panes.scene && S.tab !== 'scene' && !['copy', 'picture', 'pictures', 'critique', 'sir', 'site', 'ref'].includes(e.scene)) show('scene');
      if (e.scene === 'report' && S.live) show('preview');
      if (e.scene === 'released' && S.live) { scenes.confetti(); show('files'); }
    },
  };
  S.settled = new Set(first.questions.filter(q => q.answered).map(q => q.key));
  status(S.job.status);
  const source = new EventSource(`/api/jobs/${id}/events`);
  let quiet = setTimeout(() => { S.live = true; preview(); }, 900);
  source.onmessage = m => {
    const e = JSON.parse(m.data);
    if (e.kind === 'pulse') { run.pulse(e); return; }
    if (Date.now() / 1000 - e.at < 4) S.live = true;
    S.lastAt = e.at;
    run[e.kind]?.(e);
    if (e.kind === 'answered') S.settled.delete(e.key);
  };
  source.onerror = () => { if (source.readyState === EventSource.CLOSED) toast('Connection lost. Reload to continue.'); };
  if (['released', 'draft', 'done'].includes(S.job.status)) setTimeout(() => show('preview'), 950);
  return () => { source.close(); clearInterval(timer); clearTimeout(quiet); };
}
