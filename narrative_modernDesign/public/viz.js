// Narrative — chart kit. Zero dependencies: every chart is a string of SVG or
// HTML, coloured by CSS roles (--c1..--c8 categorical, --pos/--neg/--mid for
// tone, the status tokens for verification), so light and dark both work and
// identity is never colour alone (legends and direct labels throughout).
// One delegated hover layer serves every mark that carries data-tip.

const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const f1 = (n) => (Math.round(n * 10) / 10).toString();
const num = (n) => { if (n == null || !isFinite(n)) return '–'; if (n >= 1e7) return (n / 1e7).toFixed(1).replace(/\.0$/, '') + ' cr'; if (n >= 1e5) return (n / 1e5).toFixed(1).replace(/\.0$/, '') + ' L'; const s = Math.round(n).toString(); return s.length <= 3 ? s : s.slice(0, -3).replace(/\B(?=(\d{2})+(?!\d))/g, ',') + ',' + s.slice(-3); };
const tip = (t) => `data-tip="${esc(t)}"`;
let uid = 0;

// Categorical slots in fixed order (see app.css: --c1..--c8, validated light and dark).
export const C = (i) => `var(--c${(i % 8) + 1})`;
// Categorical slots in fixed order; X (rarely on) is neutral grey so Quora can take slot 8.
export const PLAT = { youtube: 0, bluesky: 2, mastodon: 6, instagram: 4, facebook: 1, reddit: 3, google: 5, quora: 7 };
export const platColor = (p) => (p in PLAT ? C(PLAT[p]) : 'var(--mid)');
export const STATUS = { confirmed: 'var(--confirmed)', disputed: 'var(--disputed)', 'single source': 'var(--single)', reported: 'var(--c1)', conversation: 'var(--c7)' };

const legend = (items) => `<ul class="vleg">${items.map((x) => `<li><i style="background:${x.color}"></i><span>${esc(x.label)}</span>${x.value != null ? `<b>${esc(x.value)}</b>` : ''}</li>`).join('')}</ul>`;
const fig = (cls, body, caption = '') => `<figure class="viz ${cls}">${body}${caption ? `<figcaption class="meta">${caption}</figcaption>` : ''}</figure>`;

// ---------- Donut: shares of a whole. Centre carries the headline.
export function donut(segs, { center = '', sub = '', size = 168, thick = 24, title = '', showLegend = true, fmt = (v, s) => `${Math.round(100 * s)}%` } = {}) {
  segs = segs.filter((s) => s.value > 0);
  const total = segs.reduce((a, s) => a + s.value, 0);
  if (!total) return '';
  const r = size / 2 - thick / 2 - 2, cx = size / 2, cy = size / 2, L = 2 * Math.PI * r;
  const gap = segs.length > 1 ? 2.5 : 0; let off = 0;
  const arcs = segs.map((s, i) => {
    const len = (s.value / total) * L; const dash = Math.max(0.01, len - gap);
    const a = `<circle class="arc" r="${r}" cx="${cx}" cy="${cy}" fill="none" stroke="${s.color || C(i)}" stroke-width="${thick}" stroke-dasharray="${dash} ${L - dash}" stroke-dashoffset="${-off}" transform="rotate(-90 ${cx} ${cy})" ${tip(`${s.label}\n${num(s.value)} · ${Math.round((100 * s.value) / total)}%`)} tabindex="0" style="--d:${i * 70}ms"/>`;
    off += len; return a;
  }).join('');
  const svg = `<svg viewBox="0 0 ${size} ${size}" width="${size}" height="${size}" role="img" aria-label="${esc(title || 'Share chart')}: ${esc(segs.map((s) => `${s.label} ${Math.round((100 * s.value) / total)}%`).join(', '))}">
    <circle r="${r}" cx="${cx}" cy="${cy}" fill="none" stroke="var(--track)" stroke-width="${thick}"/>${arcs}
    ${center ? `<text x="${cx}" y="${cy + (sub ? 2 : 8)}" text-anchor="middle" class="dc">${esc(center)}</text>` : ''}${sub ? `<text x="${cx}" y="${cy + 22}" text-anchor="middle" class="ds">${esc(sub)}</text>` : ''}</svg>`;
  return fig('donut', `${title ? `<div class="label vt">${esc(title)}</div>` : ''}<div class="dwrap">${svg}${showLegend ? legend(segs.map((s, i) => ({ label: s.label, color: s.color || C(i), value: fmt(s.value, s.value / total) }))) : ''}</div>`);
}

// ---------- 100% bar: a split in one line, labelled under each segment.
export function split(segs, { title = '', h = 14 } = {}) {
  segs = segs.filter((s) => s.value > 0); const total = segs.reduce((a, s) => a + s.value, 0);
  if (!total) return '';
  return fig('split', `${title ? `<div class="label vt">${esc(title)}</div>` : ''}<div class="sbar" style="height:${h}px">${segs.map((s, i) => `<i style="flex:${s.value};background:${s.color || C(i)}" ${tip(`${s.label}: ${num(s.value)} (${Math.round((100 * s.value) / total)}%)`)}></i>`).join('')}</div>
    ${legend(segs.map((s, i) => ({ label: s.label, color: s.color || C(i), value: Math.round((100 * s.value) / total) + '%' })))}`);
}

// ---------- Ring gauge: one share against its target.
export function gauge(v, { label = '', sub = '', size = 120, color = 'var(--c1)', target = null } = {}) {
  v = Math.max(0, Math.min(1, v || 0));
  const r = size / 2 - 10, c = size / 2, L = 2 * Math.PI * r;
  const t = target != null ? `<line x1="${c}" y1="${c - r - 9}" x2="${c}" y2="${c - r + 9}" stroke="var(--ink)" stroke-width="2" transform="rotate(${360 * target} ${c} ${c})"/>` : '';
  return `<figure class="viz gauge" ${tip(`${label}: ${Math.round(100 * v)}%${target != null ? `, target ${Math.round(100 * target)}%` : ''}`)}><svg viewBox="0 0 ${size} ${size}" width="${size}" height="${size}" role="img" aria-label="${esc(label)} ${Math.round(100 * v)}%">
    <circle r="${r}" cx="${c}" cy="${c}" fill="none" stroke="var(--track)" stroke-width="12"/>
    <circle class="arc" r="${r}" cx="${c}" cy="${c}" fill="none" stroke="${color}" stroke-width="12" stroke-linecap="round" stroke-dasharray="${Math.max(0.01, v * L)} ${L}" transform="rotate(-90 ${c} ${c})"/>${t}
    <text x="${c}" y="${c + 8}" text-anchor="middle" class="dc">${Math.round(100 * v)}%</text></svg><figcaption><span class="label">${esc(label)}</span>${sub ? `<span class="meta">${esc(sub)}</span>` : ''}</figcaption></figure>`;
}

// ---------- Stacked columns over time, one hover target per column (crosshair).
export function columns(buckets, keys, { h = 150, colors = {}, names = {}, title = '', unit = 'posts', fmtT = (t) => new Date(t).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric' }) } = {}) {
  if (!buckets?.length) return '';
  const W = 640, pad = { l: 34, r: 6, t: 10, b: 22 }, iw = W - pad.l - pad.r, ih = h - pad.t - pad.b;
  const tot = (b) => keys.reduce((a, k) => a + (b.by?.[k] || 0), 0);
  const max = Math.max(1, ...buckets.map(tot)); const nice = niceMax(max);
  const bw = iw / buckets.length, gap = Math.min(2, bw * 0.2);
  const grid = [0, 0.5, 1].map((f) => `<line class="grid" x1="${pad.l}" x2="${W - pad.r}" y1="${pad.t + ih * (1 - f)}" y2="${pad.t + ih * (1 - f)}"/>`).join('');
  const yl = [0, 0.5, 1].map((f) => axY(num(nice * f), (pad.t + ih * (1 - f)) / h)).join('');
  const cols = buckets.map((b, i) => {
    let y = pad.t + ih; const x = pad.l + i * bw;
    const segs = keys.map((k) => { const v = b.by?.[k] || 0; if (!v) return ''; const hh = (v / nice) * ih; y -= hh; return `<rect x="${x + gap / 2}" y="${y}" width="${Math.max(0.5, bw - gap)}" height="${Math.max(0, hh - (y > pad.t ? 1 : 0))}" rx="${Math.min(3, bw / 3)}" fill="${colors[k] || C(keys.indexOf(k))}"/>`; }).join('');
    const t = `${fmtT(b.t)}\n${num(tot(b))} ${unit}${keys.length > 1 ? '\n' + keys.filter((k) => b.by?.[k]).map((k) => `${names[k] || k}: ${num(b.by[k])}`).join('\n') : ''}`;
    return `<g class="col" style="--d:${Math.min(i, 60) * 8}ms">${segs}<rect class="hit" x="${x}" y="${pad.t}" width="${bw}" height="${ih}" ${tip(t)}/></g>`;
  }).join('');
  const ticks = [0, Math.floor(buckets.length / 2), buckets.length - 1].map((i, j) => axX(fmtT(buckets[i].t), (pad.l + (i + 0.5) * bw) / W, ['start', 'middle', 'end'][j])).join('');
  const svg = `<div class="plot"><svg class="cols" viewBox="0 0 ${W} ${h}" preserveAspectRatio="none" role="img" aria-label="${esc(title || unit + ' over time')}">${grid}<line class="base" x1="${pad.l}" x2="${W - pad.r}" y1="${pad.t + ih}" y2="${pad.t + ih}"/>${cols}</svg>${yl}${ticks}</div>`;
  return fig('columns', `${title ? `<div class="label vt">${esc(title)}</div>` : ''}${svg}${keys.length > 1 ? legend(keys.map((k, i) => ({ label: names[k] || k, color: colors[k] || C(i) }))) : ''}`);
}

// ---------- Cumulative area: how coverage built up over time, with crosshair.
export function area(points, { h = 150, title = '', unit = 'reports', color = 'var(--c1)', fmtT = (t) => new Date(t).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric' }) } = {}) {
  points = (points || []).filter((p) => p[0]).sort((a, b) => a[0] - b[0]);
  if (points.length < 2) return '';
  const W = 640, pad = { l: 34, r: 8, t: 12, b: 22 }, iw = W - pad.l - pad.r, ih = h - pad.t - pad.b;
  // Trim the oldest 3% so one stray archive link does not flatten the curve.
  const lo = points[Math.floor(points.length * 0.03)][0], hi = points[points.length - 1][0];
  let n = points.filter((p) => p[0] < lo).length; const cum = [];
  for (const p of points) { if (p[0] < lo) continue; n++; cum.push([p[0], n]); }
  const max = niceMax(n), X = (t) => pad.l + ((t - lo) / Math.max(1, hi - lo)) * iw, Y = (v) => pad.t + ih * (1 - v / max);
  const d = cum.map((p, i) => `${i ? 'L' : 'M'}${f1(X(p[0]))} ${f1(Y(p[1]))}`).join(' ');
  const id = 'ag' + ++uid;
  const B = 48; const hits = Array.from({ length: B }, (_, i) => { const t = lo + ((i + 0.5) / B) * (hi - lo); const k = cum.filter((p) => p[0] <= t).length ? cum.filter((p) => p[0] <= t).at(-1)[1] : 0; return `<rect class="hit" x="${pad.l + (i * iw) / B}" y="${pad.t}" width="${iw / B}" height="${ih}" ${tip(`${fmtT(t)}\n${num(k)} ${unit} so far`)}/>`; }).join('');
  const grid = [0, 0.5, 1].map((f) => `<line class="grid" x1="${pad.l}" x2="${W - pad.r}" y1="${Y(max * f)}" y2="${Y(max * f)}"/>`).join('');
  const lab = [0, 0.5, 1].map((f) => axY(num(max * f), Y(max * f) / h)).join('') + axX(fmtT(lo), pad.l / W, 'start') + axX(fmtT(hi), (W - pad.r) / W, 'end');
  return fig('area', `${title ? `<div class="label vt">${esc(title)}</div>` : ''}<div class="plot"><svg viewBox="0 0 ${W} ${h}" preserveAspectRatio="none" role="img" aria-label="${esc(title)}: ${num(n)} ${unit}">
    <defs><linearGradient id="${id}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${color}" stop-opacity=".35"/><stop offset="1" stop-color="${color}" stop-opacity="0"/></linearGradient></defs>
    ${grid}<path d="${d} L${f1(X(hi))} ${pad.t + ih} L${pad.l} ${pad.t + ih} Z" fill="url(#${id})"/><path class="line" d="${d}" fill="none" stroke="${color}" stroke-width="2" vector-effect="non-scaling-stroke"/>
    ${hits}</svg>${lab}</div>`);
}

// ---------- Radar: several 0–1 scores for one subject.
export function radar(axes, { size = 300, title = '', color = 'var(--c1)' } = {}) {
  if (!axes?.length || axes.length < 3) return '';
  const c = size / 2, R = size / 2 - 58, n = axes.length;
  const pt = (i, v) => { const a = -Math.PI / 2 + (2 * Math.PI * i) / n; return [c + Math.cos(a) * R * v, c + Math.sin(a) * R * v]; };
  const rings = [0.25, 0.5, 0.75, 1].map((f) => `<polygon class="grid" points="${axes.map((_, i) => pt(i, f).map(f1).join(',')).join(' ')}" fill="none"/>`).join('');
  const spokes = axes.map((_, i) => { const [x, y] = pt(i, 1); return `<line class="grid" x1="${c}" y1="${c}" x2="${f1(x)}" y2="${f1(y)}"/>`; }).join('');
  const poly = axes.map((a, i) => pt(i, Math.max(0.02, a.v)).map(f1).join(',')).join(' ');
  const dots = axes.map((a, i) => { const [x, y] = pt(i, Math.max(0.02, a.v)); return `<circle cx="${f1(x)}" cy="${f1(y)}" r="5" fill="${color}" stroke="var(--surface)" stroke-width="2" ${tip(`${a.label}: ${Math.round(100 * a.v)} of 100${a.tip ? '\n' + a.tip : ''}`)} tabindex="0"/>`; }).join('');
  const labels = axes.map((a, i) => { const [x, y] = pt(i, 1.16); const anchor = Math.abs(x - c) < 8 ? 'middle' : x > c ? 'start' : 'end'; return `<text class="rl" x="${f1(x)}" y="${f1(y + 4)}" text-anchor="${anchor}">${esc(a.label.length > 22 ? a.label.slice(0, 21) + '…' : a.label)}</text>`; }).join('');
  return fig('radar', `${title ? `<div class="label vt">${esc(title)}</div>` : ''}<svg viewBox="-90 0 ${size + 180} ${size}" role="img" aria-label="${esc(title)}: ${esc(axes.map((a) => `${a.label} ${Math.round(100 * a.v)}`).join(', '))}">${rings}${spokes}<polygon class="shape" points="${poly}" fill="${color}" fill-opacity=".18" stroke="${color}" stroke-width="2"/>${dots}${labels}</svg>`);
}

// ---------- Scatter with quadrants: x and y on −1..1 (tone), r by weight.
export function quadrant(points, { size = 360, title = '', xLabel = '', yLabel = '', quads = [] } = {}) {
  if (!points?.length) return '';
  const W = size * 1.5, H = size, pad = 34, iw = W - 2 * pad, ih = H - 2 * pad;
  const X = (v) => pad + ((Math.max(-1, Math.min(1, v)) + 1) / 2) * iw, Y = (v) => pad + (1 - (Math.max(-1, Math.min(1, v)) + 1) / 2) * ih;
  const rmax = Math.max(...points.map((p) => p.w || 0), 0.0001);
  const q = quads.length === 4 ? [[W - pad - 6, pad + 14, 'end', 0], [pad + 6, pad + 14, 'start', 1], [pad + 6, H - pad - 8, 'start', 2], [W - pad - 6, H - pad - 8, 'end', 3]].map(([x, y, a, i]) => `<text class="ql" x="${x}" y="${y}" text-anchor="${a}">${esc(quads[i])}</text>`).join('') : '';
  const placed = [];
  const pts = points.slice().sort((a, b) => (b.w || 0) - (a.w || 0)).map((p, i) => {
    const r = 6 + 16 * Math.sqrt((p.w || 0) / rmax); const x = X(p.x), y = Y(p.y ?? 0);
    // Label only where it will not sit on another label; the tooltip names the rest.
    const free = i < 10 && !placed.some(([px, py]) => Math.abs(px - x) < 90 && Math.abs(py - y) < 16); if (free) placed.push([x, y]);
    return `<g class="qp" style="--d:${i * 40}ms"><circle cx="${f1(x)}" cy="${f1(y)}" r="${f1(r)}" fill="${p.color || C(0)}" fill-opacity=".78" stroke="var(--surface)" stroke-width="2" ${tip(p.tip || p.label)} tabindex="0"/>${free ? `<text class="pl" x="${f1(x + r + 4)}" y="${f1(y + 4)}">${esc(p.label.length > 20 ? p.label.slice(0, 19) + '…' : p.label)}</text>` : ''}</g>`;
  }).join('');
  return fig('quadrant', `${title ? `<div class="label vt">${esc(title)}</div>` : ''}<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(title)}">
    <rect x="${pad}" y="${pad}" width="${iw}" height="${ih}" rx="12" class="qbg"/><rect x="${W / 2}" y="${pad}" width="${iw / 2}" height="${ih / 2}" class="qpos" rx="12"/><rect x="${pad}" y="${H / 2}" width="${iw / 2}" height="${ih / 2}" class="qneg" rx="12"/>
    <line class="base" x1="${pad}" x2="${W - pad}" y1="${H / 2}" y2="${H / 2}"/><line class="base" y1="${pad}" y2="${H - pad}" x1="${W / 2}" x2="${W / 2}"/>${q}
    <text class="ax" x="${W - pad}" y="${H - 10}" text-anchor="end">${esc(xLabel)} →</text><text class="ax" x="${pad}" y="${H - 10}">← negative</text><text class="ax" x="12" y="${H / 2}" transform="rotate(-90 12 ${H / 2})" text-anchor="middle">${esc(yLabel)}</text>${pts}</svg>`);
}

// ---------- Diverging bars around zero (tone −1..1), labelled values.
export function diverge(rows, { title = '' } = {}) {
  if (!rows?.length) return '';
  return fig('diverge', `${title ? `<div class="label vt">${esc(title)}</div>` : ''}<div class="dv">${rows.map((r, i) => { const v = Math.max(-1, Math.min(1, r.v)); return `<div class="dvr" ${tip(r.tip || `${r.label}: ${v.toFixed(2)}`)}><span class="dl">${esc(r.label)}</span><span class="db"><span class="neg">${v < 0 ? `<i style="width:${Math.abs(v) * 100}%;--d:${i * 40}ms"></i>` : ''}</span><span class="pos">${v > 0 ? `<i style="width:${v * 100}%;--d:${i * 40}ms"></i>` : ''}</span></span><span class="dvv ${v > 0.12 ? 'p' : v < -0.12 ? 'n' : ''}">${v > 0 ? '+' : ''}${v.toFixed(2)}</span></div>`; }).join('')}</div>
    <div class="dvax meta"><span>← hurts</span><span>0</span><span>helps →</span></div>`);
}

// ---------- Treemap (squarified): sizes of parts, each a link or a tooltip.
export function treemap(items, { w = 640, h = 280, title = '' } = {}) {
  items = items.filter((x) => x.value > 0).sort((a, b) => b.value - a.value);
  if (!items.length) return '';
  const total = items.reduce((a, x) => a + x.value, 0); const rects = [];
  const sq = (list, x, y, ww, hh) => {
    if (!list.length) return;
    if (list.length === 1) { rects.push({ ...list[0], x, y, w: ww, h: hh }); return; }
    const sum = list.reduce((a, t) => a + t.value, 0); const short = Math.min(ww, hh); let row = [], best = Infinity, i = 0;
    const worst = (r) => { const s = r.reduce((a, t) => a + t.value, 0); const side = (s / sum) * (ww * hh) / short; return Math.max(...r.map((t) => { const l = ((t.value / sum) * ww * hh) / side; return Math.max(side / l, l / side); })); };
    for (; i < list.length; i++) { const nr = [...row, list[i]]; const wv = worst(nr); if (wv > best && row.length) break; row = nr; best = wv; }
    const s = row.reduce((a, t) => a + t.value, 0); const frac = s / sum;
    if (ww >= hh) { const cw = ww * frac; let yy = y; for (const t of row) { const th = hh * (t.value / s); rects.push({ ...t, x, y: yy, w: cw, h: th }); yy += th; } sq(list.slice(i), x + cw, y, ww - cw, hh); }
    else { const ch = hh * frac; let xx = x; for (const t of row) { const tw = ww * (t.value / s); rects.push({ ...t, x: xx, y, w: tw, h: ch }); xx += tw; } sq(list.slice(i), x, y + ch, ww, hh - ch); }
  };
  sq(items, 0, 0, w, h);
  const cells = rects.map((r, i) => `<div class="tm ${r.cls || 'c' + (i % 8)}" style="left:${(100 * r.x) / w}%;top:${(100 * r.y) / h}%;width:${(100 * r.w) / w}%;height:${(100 * r.h) / h}%;--d:${i * 50}ms" ${tip(r.tip || `${r.label}: ${num(r.value)}`)}>${r.href ? `<a href="${esc(r.href)}">` : ''}${r.w > 70 && r.h > 34 ? `<b>${esc(r.label)}</b>${r.h > 56 ? `<span>${esc(r.sub || `${Math.round((100 * r.value) / total)}%`)}</span>` : ''}` : ''}${r.href ? '</a>' : ''}</div>`).join('');
  return fig('treemap', `${title ? `<div class="label vt">${esc(title)}</div>` : ''}<div class="tmw" style="aspect-ratio:${w}/${h}" role="img" aria-label="${esc(title)}: ${esc(items.slice(0, 8).map((x) => x.label).join(', '))}">${cells}</div>`);
}

// ---------- Flowchart: a left-to-right pipeline of steps; wraps to a column on phones.
export function flow(steps, { title = '', cls = '' } = {}) {
  if (!steps?.length) return '';
  return fig('flow ' + cls, `${title ? `<div class="label vt">${esc(title)}</div>` : ''}<ol class="fl">${steps.map((s, i) => `<li class="fs c${(s.c ?? i) % 8}${s.on ? ' on' : ''}${s.done ? ' done' : ''}" style="--d:${i * 90}ms" ${s.tip ? tip(s.tip) : ''} ${s.key ? `data-s="${esc(s.key)}"` : ''}>${s.href ? `<a href="${esc(s.href)}">` : s.jump ? `<button type="button" data-jump="${esc(s.jump)}">` : ''}
    <span class="fn">${s.icon ? esc(s.icon) : String(i + 1).padStart(2, '0')}</span><span class="fl-t">${esc(s.label)}</span>${s.value != null ? `<span class="fv num" ${typeof s.value === 'number' ? `data-count="${s.value}"` : ''}>${typeof s.value === 'number' ? num(s.value) : esc(s.value)}</span>` : ''}${s.sub ? `<span class="meta">${esc(s.sub)}</span>` : ''}
    ${s.href ? '</a>' : s.jump ? '</button>' : ''}</li>`).join('')}</ol>`);
}

// ---------- Funnel: what was found, what was removed and why, what is shown.
export function funnel(steps, { title = '' } = {}) {
  if (!steps?.length) return '';
  const max = Math.max(1, ...steps.map((s) => s.value));
  return fig('funnel', `${title ? `<div class="label vt">${esc(title)}</div>` : ''}${steps.map((s, i) => `<div class="fu" ${tip(`${s.label}: ${num(s.value)}${s.note ? '\n' + s.note : ''}`)}><span class="fu-l">${esc(s.label)}</span><span class="fu-b"><i class="c${(s.c ?? i) % 8}" style="width:${Math.max(2, (100 * s.value) / max)}%;--d:${i * 80}ms"></i></span><b class="num">${num(s.value)}</b></div>`).join('')}`);
}

// ---------- Radial spread graph: origin at the centre, each ring one step out.
export function radialSpread(s, { size = 640, limit = 140 } = {}) {
  if (!s?.nodes?.length) return '';
  const byId = new Map(s.nodes.map((n) => [n.id, n])); const kids = new Map();
  for (const e of s.edges) { if (!byId.has(e.to)) continue; (kids.get(e.from) || kids.set(e.from, []).get(e.from)).push(e); }
  // Breadth-first from the root, capped, so the busiest branches show first.
  const keep = new Set([s.root]); const q = [s.root]; const depth = new Map([[s.root, 0]]); const parent = new Map();
  while (q.length && keep.size < limit) { const id = q.shift(); for (const e of (kids.get(id) || []).sort((a, b) => (kids.get(b.to)?.length || 0) - (kids.get(a.to)?.length || 0))) { if (keep.has(e.to) || keep.size >= limit) continue; keep.add(e.to); depth.set(e.to, depth.get(id) + 1); parent.set(e.to, e); q.push(e.to); } }
  const ch = (id) => (kids.get(id) || []).filter((e) => parent.get(e.to) === e).map((e) => e.to);
  const leaves = new Map(); const count = (id) => { const c = ch(id); const n = c.length ? c.reduce((a, k) => a + count(k), 0) : 1; leaves.set(id, n); return n; }; count(s.root);
  const maxD = Math.max(1, ...depth.values()); const c0 = size / 2, R = size / 2 - 30;
  // The first ring sits well out from the origin, so its many direct pick-ups have room.
  const ringR = (d) => (d <= 0 ? 0 : maxD === 1 ? R : R * (0.36 + (0.64 * (d - 1)) / (maxD - 1)));
  const pos = new Map([[s.root, { x: c0, y: c0, a: 0 }]]);
  const place = (id, a0, a1) => { let a = a0; for (const k of ch(id)) { const span = ((a1 - a0) * leaves.get(k)) / leaves.get(id); const ang = a + span / 2; const r = ringR(depth.get(k)); pos.set(k, { x: c0 + Math.cos(ang) * r, y: c0 + Math.sin(ang) * r, a: ang }); place(k, a, a + span); a += span; } };
  place(s.root, -Math.PI / 2, Math.PI * 1.5);
  const kind = (n) => (n.id === s.root ? 'origin' : n.kind === 'primary' ? 'primary' : n.kind === 'wire' ? 'wire' : 'report');
  const col = { origin: 'var(--c2)', primary: 'var(--c3)', wire: 'var(--c7)', report: 'var(--c1)' };
  const rings = Array.from({ length: maxD }, (_, i) => `<circle class="ring" cx="${c0}" cy="${c0}" r="${f1(ringR(i + 1))}"/>`).join('');
  const links = [...parent.entries()].map(([to, e]) => { const a = pos.get(e.from), b = pos.get(to); if (!a || !b) return ''; const mx = c0 + ((a.x + b.x) / 2 - c0) * 0.9, my = c0 + ((a.y + b.y) / 2 - c0) * 0.9; return `<path class="lk ${e.inferred ? 'inf' : ''}" data-to="${esc(to)}" d="M${f1(a.x)} ${f1(a.y)} Q${f1(mx)} ${f1(my)} ${f1(b.x)} ${f1(b.y)}"/>`; }).join('');
  const fmt = (t) => (t ? new Date(t).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }) : '');
  const nodes = [...keep].map((id, i) => { const n = byId.get(id), p = pos.get(id); if (!n || !p) return ''; const k = kind(n); const r = id === s.root ? 13 : 4 + Math.min(7, Math.sqrt(ch(id).length) * 2.4); const e = parent.get(id);
    return `<a class="nd k-${k}" ${n.url ? `href="${esc(n.url)}" target="_blank" rel="noopener"` : ''} data-id="${esc(id)}" ${tip(`${n.label}${k === 'origin' ? ' · origin' : ''}${n.title ? '\n' + n.title : ''}${n.published ? '\n' + fmt(n.published) : ''}${e ? '\n' + e.why + (e.inferred ? ' (inferred)' : '') : ''}${ch(id).length ? `\n${ch(id).length} picked it up from here` : ''}`)} style="--d:${Math.min(i, 80) * 12}ms"><circle cx="${f1(p.x)}" cy="${f1(p.y)}" r="${f1(r)}" fill="${col[k]}"/></a>`; }).join('');
  const lab = [...keep].filter((id) => id === s.root || ch(id).length >= 3).sort((a, b) => ch(b).length - ch(a).length).slice(0, 8).map((id) => { const p = pos.get(id), n = byId.get(id); const right = p.x >= c0; return `<text class="nl" x="${f1(p.x + (right ? 10 : -10))}" y="${f1(p.y - 8)}" text-anchor="${right ? 'start' : 'end'}">${esc(n.label.length > 22 ? n.label.slice(0, 21) + '…' : n.label)}</text>`; }).join('');
  const parents = Object.fromEntries([...parent.entries()].map(([k, e]) => [k, e.from]));
  return fig('radial', `<svg viewBox="0 0 ${size} ${size}" class="rsvg" data-parents="${esc(JSON.stringify(parents))}" role="img" aria-label="Spread graph: ${keep.size} reports in ${maxD} steps from the origin">${rings}<g class="lks">${links}</g><g>${nodes}</g>${lab}</svg>
    ${legend([{ label: 'Origin', color: col.origin }, { label: 'Primary document', color: col.primary }, { label: 'Wire copy', color: col.wire }, { label: 'Report', color: col.report }])}`,
    `Each ring is one step from the origin. Hover a report to light its path back; click to open it. Dashed links are inferred from similar wording.${s.nodes.length > keep.size ? ` Showing the ${keep.size} reports nearest the origin of ${s.nodes.length}.` : ''}`);
}

// ---------- Dot timeline: reports by outlet over time, one row per outlet.
export function dotline(items, { rows = 8, title = '', fmtT = (t) => new Date(t).toLocaleString('en-IN', { day: 'numeric', month: 'short' }) } = {}) {
  items = (items || []).filter((x) => x.t);
  if (items.length < 3) return '';
  const counts = {}; for (const x of items) counts[x.row] = (counts[x.row] || 0) + 1;
  const top = Object.entries(counts).sort((a, b) => b[1] - a[1]).slice(0, rows).map(([k]) => k);
  const ts = items.map((x) => x.t).sort((a, b) => a - b); const lo = ts[Math.floor(ts.length * 0.05)], hi = ts[ts.length - 1];
  const W = 640, lw = 150, rh = 26, H = top.length * rh + (counts && Object.keys(counts).length > rows ? rh : 0) + 24, iw = W - lw - 14;
  const rowsAll = [...top, ...(Object.keys(counts).length > rows ? ['Other outlets'] : [])];
  const X = (t) => lw + ((Math.max(lo, t) - lo) / Math.max(1, hi - lo)) * iw;
  const dots = items.map((x, i) => { const r = rowsAll.indexOf(top.includes(x.row) ? x.row : 'Other outlets'); if (r < 0) return ''; return `<circle cx="${f1(X(x.t))}" cy="${r * rh + rh / 2}" r="5" fill="${x.color || C(r)}" fill-opacity=".8" stroke="var(--surface)" stroke-width="1.5" ${tip(x.tip)} style="--d:${Math.min(i, 100) * 6}ms"/>`; }).join('');
  const labels = rowsAll.map((r, i) => `<line class="grid" x1="${lw}" x2="${W - 6}" y1="${i * rh + rh / 2}" y2="${i * rh + rh / 2}"/><text class="rl" x="${lw - 10}" y="${i * rh + rh / 2 + 4}" text-anchor="end">${esc(r.length > 20 ? r.slice(0, 19) + '…' : r)} · ${r === 'Other outlets' ? items.length - top.reduce((a, k) => a + counts[k], 0) : counts[r]}</text>`).join('');
  return fig('dotline', `${title ? `<div class="label vt">${esc(title)}</div>` : ''}<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(title)}">${labels}${dots}<text class="ax" x="${lw}" y="${H - 4}">${esc(fmtT(lo))}</text><text class="ax" x="${W - 6}" y="${H - 4}" text-anchor="end">${esc(fmtT(hi))}</text></svg>`);
}

// ---------- Bubble field: stories by time (x) and independent origins (y), sized by outlets.
export function bubbles(items, { h = 300, title = '' } = {}) {
  items = (items || []).filter((x) => x.t);
  if (items.length < 2) return '';
  const W = 640, pad = { l: 36, r: 20, t: 20, b: 26 }, iw = W - pad.l - pad.r, ih = h - pad.t - pad.b;
  const ts = items.map((x) => x.t), lo = Math.min(...ts), hi = Math.max(...ts), ymax = niceMax(Math.max(...items.map((x) => x.y)) * 1.15), wmax = Math.max(...items.map((x) => x.w), 1);
  const X = (t) => pad.l + ((t - lo) / Math.max(1, hi - lo)) * iw, Y = (v) => pad.t + ih * (1 - v / ymax);
  const grid = [0, 0.5, 1].map((f) => `<line class="grid" x1="${pad.l}" x2="${W - pad.r}" y1="${Y(ymax * f)}" y2="${Y(ymax * f)}"/><text class="ax" x="${pad.l - 6}" y="${Y(ymax * f) + 4}" text-anchor="end">${num(ymax * f)}</text>`).join('');
  const b = items.slice().sort((a, b) => b.w - a.w).map((x, i) => { const r = 7 + 22 * Math.sqrt(x.w / wmax); return `<g class="bb" style="--d:${i * 50}ms" ${x.q ? `data-q="${esc(x.q)}"` : ''} role="button" tabindex="0" ${tip(x.tip)}><circle cx="${f1(X(x.t))}" cy="${f1(Y(x.y))}" r="${f1(r)}" fill="${x.color}" fill-opacity=".75" stroke="var(--surface)" stroke-width="2"/></g>`; }).join('');
  return fig('bubbles', `${title ? `<div class="label vt">${esc(title)}</div>` : ''}<svg viewBox="0 0 ${W} ${h}" role="img" aria-label="${esc(title)}">${grid}<text class="ax" x="${pad.l}" y="${h - 6}">earlier</text><text class="ax" x="${W - pad.r}" y="${h - 6}" text-anchor="end">latest report →</text><text class="ax" x="${pad.l + 4}" y="${pad.t - 6}">independent origins ↑</text>${b}</svg>`);
}

// Axis labels for stretched plots sit in HTML over the SVG, so text never distorts.
const axY = (t, fy) => `<span class="axl y" style="top:${(100 * fy).toFixed(2)}%">${esc(t)}</span>`;
const axX = (t, fx, a = 'middle') => `<span class="axl x ${a}" style="left:${(100 * fx).toFixed(2)}%">${esc(t)}</span>`;
const niceMax = (v) => { if (v <= 5) return Math.max(1, Math.ceil(v)); const p = Math.pow(10, Math.floor(Math.log10(v))); const m = v / p; return (m <= 1 ? 1 : m <= 2 ? 2 : m <= 2.5 ? 2.5 : m <= 5 ? 5 : 10) * p; };

// ---------- Behaviour: one tooltip, count-ups, reveal-on-scroll, spread path highlight.
let tipEl = null;
const showTip = (el, x, y) => {
  const t = el.getAttribute('data-tip'); if (!t) return;
  tipEl ||= Object.assign(document.body.appendChild(document.createElement('div')), { className: 'vtip', role: 'tooltip' });
  const [h, ...rest] = t.split('\n'); tipEl.innerHTML = `<b>${esc(h)}</b>${rest.map((r) => `<span>${esc(r)}</span>`).join('')}`;
  tipEl.classList.add('on');
  const w = tipEl.offsetWidth, hh = tipEl.offsetHeight; let L = x + 14, T = y - hh - 12;
  if (L + w > innerWidth - 8) L = x - w - 14; if (L < 8) L = 8; if (T < 8) T = y + 18;
  tipEl.style.transform = `translate(${L}px, ${T}px)`;
};
const hideTip = () => tipEl?.classList.remove('on');
export function installViz() {
  document.addEventListener('pointermove', (e) => { const el = e.target.closest?.('[data-tip]'); if (el) showTip(el, e.clientX, e.clientY); else hideTip(); }, { passive: true });
  document.addEventListener('pointerout', (e) => { if (!e.relatedTarget?.closest?.('[data-tip]')) hideTip(); }, { passive: true });
  document.addEventListener('scroll', hideTip, { passive: true, capture: true });
  document.addEventListener('focusin', (e) => { const el = e.target.closest?.('[data-tip]'); if (el) { const r = el.getBoundingClientRect(); showTip(el, r.left + r.width / 2, r.top); } });
  document.addEventListener('focusout', hideTip);
  // Spread graph: hover a node, light the path back to the origin.
  document.addEventListener('pointerover', (e) => {
    const nd = e.target.closest?.('.rsvg .nd'); const svg = e.target.closest?.('.rsvg'); if (!svg) return;
    svg.querySelectorAll('.lit').forEach((x) => x.classList.remove('lit')); svg.classList.toggle('focus', !!nd); if (!nd) return;
    const parents = svg._p ||= JSON.parse(svg.dataset.parents || '{}'); let id = nd.dataset.id; nd.classList.add('lit');
    while (parents[id]) { svg.querySelector(`.lk[data-to="${CSS.escape(id)}"]`)?.classList.add('lit'); id = parents[id]; svg.querySelector(`.nd[data-id="${CSS.escape(id)}"]`)?.classList.add('lit'); }
  });
}
// Called after each render: numbers count up and charts draw in as they scroll into view.
const reduce = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
let io = null;
export function animate(root = document) {
  const figs = root.querySelectorAll('.viz:not(.in), [data-count]:not(.counted)');
  if (!('IntersectionObserver' in window) || reduce()) { figs.forEach((f) => f.classList.add('in', 'counted')); return; }
  io ||= new IntersectionObserver((ents) => ents.forEach((en) => { if (!en.isIntersecting) return; const el = en.target; io.unobserve(el);
    if (el.matches('[data-count]')) countUp(el); else el.classList.add('in'); }), { rootMargin: '0px 0px -8% 0px' });
  figs.forEach((f) => io.observe(f));
}
function countUp(el) {
  el.classList.add('counted'); const to = +el.dataset.count; if (!isFinite(to) || to < 10) return;
  const t0 = performance.now(), D = 900; const step = (t) => { const k = Math.min(1, (t - t0) / D); el.textContent = num(Math.round(to * (1 - Math.pow(1 - k, 3)))); if (k < 1) requestAnimationFrame(step); }; requestAnimationFrame(step);
}
