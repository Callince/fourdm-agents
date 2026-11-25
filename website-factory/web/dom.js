// Tiny DOM helpers. Text always goes in as text, never as markup.
export function h(tag, props = {}, ...kids) {
  const el = tag.startsWith('svg:') ? document.createElementNS('http://www.w3.org/2000/svg', tag.slice(4)) : document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'class') el.setAttribute('class', v);
    else if (k === 'style') el.style.cssText = v;
    else if (k === 'value' && 'value' in el) el.value = v;
    else if (k === 'checked') el.checked = Boolean(v);
    else el.setAttribute(k, v === true ? '' : v);
  }
  el.append(...kids.flat(Infinity).filter(k => k !== null && k !== undefined && k !== false).map(k => (k instanceof Node ? k : String(k))));
  return el;
}

const PATHS = {
  check: 'M4 12l5 5L20 6', x: 'M6 6l12 12M18 6L6 18', warn: 'M12 5v9M12 18v1', arrow: 'M5 12h14M13 6l6 6-6 6', pause: 'M8 5v14M16 5v14', play: 'M7 5l12 7-12 7z', gear: 'M12 9a3 3 0 100 6 3 3 0 000-6zM12 2v4M12 18v4M2 12h4M18 12h4M5 5l3 3M16 16l3 3M19 5l-3 3M8 16l-3 3',
  user: 'M12 12a4 4 0 100-8 4 4 0 000 8zM4 21c1-5 5-6 8-6s7 1 8 6', undo: 'M9 7L4 12l5 5M4 12h10a6 6 0 016 6', dl: 'M12 4v11M7 11l5 5 5-5M5 20h14', bin: 'M5 7h14M9 7V4h6v3M7 7l1 13h8l1-13', out: 'M14 4h6v6M20 4l-9 9M18 14v6H4V6h6',
};
export const icon = name => h('svg:svg', { viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'stroke-width': '2.6', 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' }, h('svg:path', { d: PATHS[name] }));

export async function api(path, body) {
  const r = await fetch(path, body === undefined ? {} : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(data.detail || data.error || `Something went wrong (${r.status}).`);
  return data;
}

export function toast(text) {
  const el = h('div', {}, text);
  document.getElementById('toasts').append(el);
  setTimeout(() => el.remove(), 4500);
}

/** SVG from our own server, parsed as XML with active content dropped. */
export function svgNode(text) {
  const doc = new DOMParser().parseFromString(text, 'image/svg+xml');
  doc.querySelectorAll('script, foreignObject').forEach(n => n.remove());
  return document.importNode(doc.documentElement, true);
}

/** A page shown small: rendered wide, scaled to fit, sealed in a sandbox. */
export function frame(src, title, width = 1280) {
  const el = h('iframe', { src, title, sandbox: 'allow-scripts', loading: 'lazy', tabindex: '-1' });
  const fit = new ResizeObserver(([e]) => { el.style.transform = `scale(${e.contentRect.width / width})`; });
  queueMicrotask(() => el.parentElement && fit.observe(el.parentElement));
  return el;
}
